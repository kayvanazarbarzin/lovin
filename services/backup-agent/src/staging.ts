// Working copies for the file snapshot (T-413). restic backs up files, so each run first brings a
// local mirror of the object store up to date (new or changed objects by ETag, deleted ones
// removed; file names are the URL-encoded keys, so no key can point outside the folder) and writes
// the realm export: Keycloak's partial export of groups and roles (T-414: without clients, which
// would need realm-management `view-clients` beyond the admin client's approved roles; clients
// are realm-as-code in git). Users, credentials and clients are in Keycloak's database, which the
// PostgreSQL backup holds.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listObjects, objectStore, type ObjectStoreConfig } from '@lavin/files';
import { serviceToken } from '@lavin/http';

async function readIndex(file: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Mirrors the bucket into `dir`; the ETag index lives beside it, outside the snapshot. */
export async function mirrorObjects(config: ObjectStoreConfig, dir: string) {
  await mkdir(dir, { recursive: true });
  const indexFile = `${dir}.index.json`;
  const previous = await readIndex(indexFile);
  const store = objectStore(config);
  const current: Record<string, string> = {};
  for await (const object of listObjects(config)) {
    const name = encodeURIComponent(object.key);
    if (name === '.' || name === '..') continue; // never written by Lavin; not a file name
    current[name] = object.etag;
    if (previous[name] !== object.etag)
      await writeFile(join(dir, name), await store.get(object.key));
  }
  for (const name of Object.keys(previous))
    if (!(name in current)) await rm(join(dir, name), { force: true });
  await writeFile(indexFile, JSON.stringify(current));
  return Object.keys(current).length;
}

export interface RealmAccess {
  /** e.g. http://keycloak:8080/realms/lavin */
  issuer: string;
  clientId: string;
  secret: string;
}

export async function exportRealm(realm: RealmAccess, file: string) {
  const match = /^(.*)\/realms\/([^/]+)$/.exec(realm.issuer);
  if (!match) throw new Error('OIDC_ISSUER is not a Keycloak realm URL');
  const tokenUrl = `${realm.issuer}/protocol/openid-connect/token`;
  const token = await serviceToken({ tokenUrl, clientId: realm.clientId, secret: realm.secret })();
  const query = 'exportClients=false&exportGroupsAndRoles=true';
  const response = await fetch(`${match[1]}/admin/realms/${match[2]}/partial-export?${query}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`realm export refused (${response.status})`);
  await writeFile(file, await response.text());
}
