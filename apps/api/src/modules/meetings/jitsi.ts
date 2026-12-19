// Jitsi room tokens (ADR-007 §2): HS256, claims as Prosody's token auth expects them. A token opens
// only `room` and is valid from 15 minutes before the start until 30 minutes after the end.
import { readIntegrationEndpoints, readSecret, type Kek } from '@lavin/settings';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { z } from 'zod';

export const JITSI_SECRET = 'meet.jitsi_app_secret';
const EARLY_MS = 15 * 60_000;
/** Tokens stay valid this long after the end, so a meeting that runs over can still be joined. */
export const LATE_MS = 30 * 60_000;

export interface JitsiConfig {
  publicUrl: string;
  appId: string;
  /** XMPP domain of the deployment (token `sub`). */
  domain: string;
}

export interface Participant {
  id: string;
  name: string;
  email?: string | null | undefined;
  moderator: boolean;
  /** Wait in the lobby until a moderator admits them (T-526: invited customers). */
  lobby?: boolean | undefined;
  /** May start and stop a recording (T-543); everyone else's token says no. */
  recording?: boolean | undefined;
}

export interface RoomToken {
  url: string;
  token: string;
  expires_at: string;
}

export const tokenWindow = (meeting: { starts_at: Date; ends_at: Date }) => ({
  notBefore: new Date(meeting.starts_at.getTime() - EARLY_MS),
  expiresAt: new Date(meeting.ends_at.getTime() + LATE_MS),
});

/** True once tokens for the meeting would already be expired. */
export const hasEnded = (meeting: { starts_at: Date; ends_at: Date }) =>
  tokenWindow(meeting).expiresAt.getTime() < Date.now();

export const roomToken = z.object({
  url: z.string(),
  token: z.string(),
  expires_at: z.iso.datetime(),
});

export interface Minter {
  /** null when the tenant has no Jitsi secret stored. */
  mint(
    tenantId: string,
    meeting: { room_name: string; starts_at: Date; ends_at: Date },
    participant: Participant,
  ): Promise<RoomToken | null>;
}

/**
 * The token's user (T-526): prosody's `token_affiliation` makes `moderator: true` (affiliation
 * `owner`) the room's moderator and everyone else a member; `token_lobby_ondemand` holds a user
 * with `lobby: true` in the lobby until a moderator admits them.
 */
function claims(participant: Participant) {
  const { email, lobby, recording, ...user } = participant;
  return {
    ...user,
    affiliation: user.moderator ? 'owner' : 'member',
    ...(email ? { email } : {}),
    ...(lobby ? { lobby: true } : {}),
  };
}

/**
 * T-543: prosody's `filter_iq_jibri` allows a recording start or stop only when the token's
 * features say so (Jicofo also wants a moderator). Every token states both features, so the
 * filter never falls back to "any moderator may record".
 */
const features = (participant: Participant) => ({
  recording: participant.recording === true,
  livestreaming: false,
});

/** `config` is the `.env` default; the active `meet.jitsi` wins on every mint (T-350). */
export function jitsiMinter(options: { pool: Pool; kek: Kek; config: JitsiConfig }): Minter {
  return {
    async mint(tenantId, meeting, participant) {
      const address = { tenantId, name: JITSI_SECRET };
      const secret = await readSecret(options.pool, options.kek, address);
      if (!secret) return null;
      const config = (await readIntegrationEndpoints(options.pool)).jitsi ?? options.config;
      const { notBefore, expiresAt } = tokenWindow(meeting);
      const token = await new SignJWT({
        room: meeting.room_name,
        context: { user: claims(participant), features: features(participant) },
      })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(config.appId)
        .setAudience('jitsi')
        .setSubject(config.domain)
        .setNotBefore(Math.floor(notBefore.getTime() / 1000))
        .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
        .sign(new TextEncoder().encode(secret));
      const base = config.publicUrl.replace(/\/+$/u, '');
      const url = `${base}/${meeting.room_name}?jwt=${token}`;
      return { url, token, expires_at: expiresAt.toISOString() };
    },
  };
}
