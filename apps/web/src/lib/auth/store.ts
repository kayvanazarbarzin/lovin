// Server-side sessions in Valkey (ADR-003 §6). The browser holds only a random id; keys use its
// SHA-256 so a Valkey dump cannot be replayed as cookies. Tokens never leave the server.
import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface Session {
  subject: string;
  /** Keycloak session id (`sid`), used by back-channel logout. */
  sid: string | null;
  accessToken: string;
  refreshToken: string;
  idToken: string;
  /** Epoch ms. */
  accessExpiresAt: number;
  csrf: string;
}

export interface PendingLogin {
  verifier: string;
  state: string;
  nonce: string;
  returnTo: string;
}

const LOGIN_TTL_SECONDS = 600;
const digest = (id: string) => createHash('sha256').update(id).digest('base64url');
export const newId = () => randomBytes(32).toString('base64url');

export type SessionStore = ReturnType<typeof sessionStore>;
export type LoginStore = ReturnType<typeof loginStore>;

/** PKCE verifier, state and nonce between /auth/login and /auth/callback (10 minutes, one use). */
export function loginStore(redis: Redis) {
  return {
    async save(pending: PendingLogin): Promise<string> {
      const id = newId();
      await redis.set(`web:login:${digest(id)}`, JSON.stringify(pending), 'EX', LOGIN_TTL_SECONDS);
      return id;
    },
    async take(id: string): Promise<PendingLogin | null> {
      const value = await redis.getdel(`web:login:${digest(id)}`);
      return value ? (JSON.parse(value) as PendingLogin) : null;
    },
  };
}

export function sessionStore(redis: Redis) {
  const sessionKey = (id: string) => `web:session:${digest(id)}`;
  const sidKey = (sid: string) => `web:sid:${sid}`;
  return {
    async save(id: string, session: Session, ttlSeconds: number): Promise<void> {
      const multi = redis.multi().set(sessionKey(id), JSON.stringify(session), 'EX', ttlSeconds);
      if (session.sid) {
        multi.sadd(sidKey(session.sid), sessionKey(id)).expire(sidKey(session.sid), ttlSeconds);
      }
      await multi.exec();
    },
    async read(id: string): Promise<Session | null> {
      const value = await redis.get(sessionKey(id));
      return value ? (JSON.parse(value) as Session) : null;
    },
    async remove(id: string): Promise<void> {
      await redis.del(sessionKey(id));
    },
    /** Back-channel logout: drops every web session of one Keycloak session. */
    async removeBySid(sid: string): Promise<number> {
      const keys = await redis.smembers(sidKey(sid));
      await redis.del(...keys, sidKey(sid));
      return keys.length;
    },
    async lockRefresh(id: string): Promise<boolean> {
      return (await redis.set(`web:refresh:${digest(id)}`, '1', 'PX', 10_000, 'NX')) === 'OK';
    },
    async unlockRefresh(id: string): Promise<void> {
      await redis.del(`web:refresh:${digest(id)}`);
    },
  };
}
