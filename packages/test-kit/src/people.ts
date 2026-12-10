// Test principals as the API sees a Keycloak user: an orgs.user_profile row, team memberships,
// one role binding and an RS256 access token from an in-memory issuer. Roles are the seeded
// templates of docs/security/permission-matrix.csv (run seedMatrix first).
import { randomUUID } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import type pg from 'pg';

type Database = Pick<pg.Pool, 'query'>;
type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

export interface TestIssuer {
  issuer: string;
  publicKey: KeyPair['publicKey'];
  /** Signs an access token for `lavin-api` with the given subject and extra claims. */
  token(subject: string, claims: Record<string, unknown>): Promise<string>;
}

export async function createTestIssuer(
  issuer = 'https://issuer.test/realms/lavin',
): Promise<TestIssuer> {
  const keys = await generateKeyPair('RS256');
  return {
    issuer,
    publicKey: keys.publicKey,
    token: (subject, claims) =>
      new SignJWT({ typ: 'Bearer', ...claims })
        .setProtectedHeader({ alg: 'RS256' })
        .setSubject(subject)
        .setIssuer(issuer)
        .setAudience('lavin-api')
        // Long enough for a whole file on a slow CI runner: tokens are minted once in beforeAll.
        .setExpirationTime('2h')
        .setIssuedAt()
        .sign(keys.privateKey),
  };
}

export interface PersonSpec {
  tenantId: string;
  /** Template role key, e.g. `sales_agent`. */
  role: string;
  /** Binding scope; default the whole tenant. */
  scope?: { type: 'team' | 'business_unit'; id: string };
  teams?: string[];
  businessUnitId?: string;
}

export interface TestPerson {
  id: string;
  subject: string;
  headers: { authorization: string };
}

export async function createPerson(
  db: Database,
  issuer: TestIssuer,
  spec: PersonSpec,
): Promise<TestPerson> {
  const subject = randomUUID();
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orgs.user_profile
       (tenant_id, keycloak_sub, username, display_name, source, business_unit_id)
     VALUES ($1, $2, $3, $3, 'local', $4) RETURNING id`,
    [spec.tenantId, subject, `${spec.role}-${subject.slice(0, 8)}`, spec.businessUnitId ?? null],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('profile not created');
  for (const team of spec.teams ?? []) {
    await db.query('INSERT INTO orgs.team_member (team_id, user_id) VALUES ($1, $2)', [team, id]);
  }
  const bound = await db.query(
    `INSERT INTO auth.role_binding
       (tenant_id, principal_type, principal_id, role_id, scope_type, scope_id)
     SELECT $1, 'user', $2, id, $4::auth.scope_type, $5 FROM auth.role
      WHERE tenant_id IS NULL AND key = $3`,
    [spec.tenantId, id, spec.role, spec.scope?.type ?? 'tenant', spec.scope?.id ?? null],
  );
  if (bound.rowCount !== 1) throw new Error(`template role ${spec.role} not seeded`);
  const token = await issuer.token(subject, { tenant_id: spec.tenantId });
  return { id, subject, headers: { authorization: 'Bearer ' + token } };
}
