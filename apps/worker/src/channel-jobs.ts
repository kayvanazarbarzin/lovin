// The worker's channel loops: account health checks (T-201), the stuck-send marker and inbound
// media downloads (T-204), Rubika polling (T-205), IMAP mailboxes (T-206) and the SMS inboxes of
// Kavenegar and admin-defined panels (T-531).
import {
  checkChannelHealth,
  fetchInboundMedia,
  markStuckSends,
  pollKavenegar,
  pollMailboxes,
  pollRubika,
  pollSmsHttp,
  type BotSendDeps,
  type MediaDeps,
} from '@lavin/channel-gateway';
import type { Running } from '@lavin/events';
import type { Health } from './health.ts';
import { startLoop } from './loop.ts';

const CHANNEL_HEALTH_MS = 60_000;
const CHANNEL_MEDIA_MS = 5_000;
/** SMS panels answer each inbox read with a page of SMS and publish no rate: one read per line
 * every 10 s, at once again while a read brought something new. */
const SMS_POLL_MS = 10_000;
const MEDIA_BATCH = 20;

interface Channels {
  bot: BotSendDeps;
  media: MediaDeps | null;
  imapPollMs: number;
}

/** PRD §8.1 `health()`: every active channel account, once a minute (T-201). */
export function channelHealth(channels: Channels | null, health: Health): Running | null {
  if (!channels) return null;
  return startLoop({
    step: async () => {
      await checkChannelHealth(channels.bot);
      return false;
    },
    idleMs: CHANNEL_HEALTH_MS,
    report: health.reporter('channel-health'),
  });
}

/** Inbound pollers: Rubika accounts in polling mode (T-205), IMAP of email accounts (T-206),
 * SMS lines (T-531). */
function inboundPollers(channels: Channels, health: Health): Running[] {
  const rubika = startLoop({
    step: async () => (await pollRubika(channels.bot)) > 0,
    idleMs: CHANNEL_MEDIA_MS,
    report: health.reporter('channel-rubika-poll'),
  });
  const imap = startLoop({
    step: async () => {
      await pollMailboxes(channels.bot.pool, channels.bot.kek);
      return false;
    },
    idleMs: channels.imapPollMs,
    report: health.reporter('channel-imap'),
  });
  const kavenegar = startLoop({
    step: async () => (await pollKavenegar(channels.bot)) > 0,
    idleMs: SMS_POLL_MS,
    report: health.reporter('channel-kavenegar-poll'),
  });
  const smsPanels = startLoop({
    step: async () => (await pollSmsHttp(channels.bot)) > 0,
    idleMs: SMS_POLL_MS,
    report: health.reporter('channel-sms-poll'),
  });
  return [rubika, imap, kavenegar, smsPanels];
}

/** T-204: inbound media downloads and the stuck-send marker (never a second automatic send). */
export function channelMaintenance(channels: Channels | null, health: Health): Running[] {
  if (!channels) return [];
  const { media } = channels;
  const stuck = startLoop({
    step: async () => {
      await markStuckSends(channels.bot.pool);
      return false;
    },
    idleMs: CHANNEL_HEALTH_MS,
    report: health.reporter('channel-stuck'),
  });
  const pollers = inboundPollers(channels, health);
  if (!media) return [stuck, ...pollers];
  const fetcher = startLoop({
    step: async () => (await fetchInboundMedia(media, MEDIA_BATCH)) === MEDIA_BATCH,
    idleMs: CHANNEL_MEDIA_MS,
    report: health.reporter('channel-media'),
  });
  return [stuck, ...pollers, fetcher];
}
