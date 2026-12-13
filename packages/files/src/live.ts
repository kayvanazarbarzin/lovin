// File services that follow the admin's settings (T-349): the active `files.storage` /
// `files.antivirus_endpoint` win over `.env`, which is used only while a setting is unset. The
// reading is cached for `ttlMs`; a changed store gets a new S3 client and its bucket is ensured once.
import type { FileConfig } from './config.ts';
import type { ClamdAddress, ClamdConfig } from './scan.ts';
import { objectStore, type ObjectStore, type ObjectStoreConfig } from './store.ts';

export interface FileEndpointsReading {
  store: ObjectStoreConfig | null;
  clamd: ClamdAddress | null;
}
export interface FileServices {
  store: ObjectStore;
  clamd: ClamdConfig | null;
}
export interface LiveFileInput {
  /** From `.env` (loadFileConfig); null when S3_* is unset. */
  boot: FileConfig | null;
  /** The active settings; a slot is null while its setting is unset. Absent: `.env` only. */
  read?: () => Promise<FileEndpointsReading>;
  ttlMs?: number;
}

/** Reads through `read` at most once per `ttlMs`; a failed read is not cached. */
function cached<T>(read: () => Promise<T>, ttlMs: number) {
  let entry: { at: number; value: Promise<T> } | null = null;
  return () => {
    if (entry && Date.now() - entry.at < ttlMs) return entry.value;
    const value = read();
    const current = { at: Date.now(), value };
    entry = current;
    value.catch(() => {
      if (entry === current) entry = null;
    });
    return value;
  };
}

/** An ObjectStore that resolves its endpoint before every call. */
export function liveObjectStore(current: () => Promise<ObjectStoreConfig | null>): ObjectStore {
  let built: { fingerprint: string; store: ObjectStore; ready: Promise<void> } | null = null;
  async function resolve() {
    const config = await current();
    if (!config) throw new Error('file storage is not configured');
    const fingerprint = JSON.stringify(config);
    if (built?.fingerprint !== fingerprint) {
      const store = objectStore(config);
      built = { fingerprint, store, ready: store.ensureBucket() };
    }
    const target = built;
    await target.ready.catch((error: unknown) => {
      if (built === target) built = null; // retry the bucket check on the next call
      throw error;
    });
    return target.store;
  }
  return {
    ensureBucket: async () => void (await resolve()),
    put: async (key, body, contentType) => (await resolve()).put(key, body, contentType),
    get: async (key) => (await resolve()).get(key),
    putStream: async (key, body, input) => (await resolve()).putStream(key, body, input),
    getStream: async (key) => (await resolve()).getStream(key),
    remove: async (key) => (await resolve()).remove(key),
    downloadUrl: async (key, input) => (await resolve()).downloadUrl(key, input),
  };
}

/**
 * Store and scanner for a process. Null while neither the setting nor `.env` names a store;
 * enabling storage or a scanner from nothing therefore needs a restart. The bucket is ensured on
 * first use of each endpoint.
 */
export async function liveFileServices(input: LiveFileInput): Promise<FileServices | null> {
  const { boot } = input;
  const reading = cached(async () => {
    const active = input.read ? await input.read() : { store: null, clamd: null };
    return {
      store: active.store ?? boot?.store ?? null,
      clamd: active.clamd ?? boot?.clamd ?? null,
    };
  }, input.ttlMs ?? 30_000);
  const first = await reading();
  if (!first.store) return null;
  const store = liveObjectStore(async () => (await reading()).store);
  if (!first.clamd) return { store, clamd: null };
  const current = async () => {
    const address = (await reading()).clamd;
    if (!address) throw new Error('antivirus endpoint is not configured');
    return { host: address.host, port: address.port };
  };
  const timeout = boot?.clamd?.timeoutMs ? { timeoutMs: boot.clamd.timeoutMs } : {};
  return { store, clamd: { host: first.clamd.host, port: first.clamd.port, ...timeout, current } };
}
