// Bearer JWT validation against Keycloak (ADR-003 §7): signature via cached JWKS (refetched on an
// unknown kid, so key rotation works), iss, aud=lavin-api, exp, access-token type and tenant_id.
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export interface Principal {
  /** `service` only with the `principal_type` claim of Keycloak scope `lavin-service`. */
  kind: 'user' | 'service';
  subject: string;
  tenantId: string;
  /** Token `azp`: the client the token was issued to. */
  clientId?: string;
  displayName?: string;
  username?: string;
  email?: string;
  federationId?: string;
  groupDns?: string[];
  issuedAt: number;
  loginAt?: number;
  locale?: string;
  roles: string[];
  groups: string[];
}

export type Verification =
  { ok: true; principal: Principal } | { ok: false; reason: 'invalid' | 'unavailable' };

export type VerifyToken = (token: string) => Promise<Verification>;

export interface OidcSettings {
  issuer: string;
  audience: string;
  jwksUrl: string;
  /** Minimum gap between JWKS fetches for unknown key ids (jose default 30 s). */
  jwksCooldownMs?: number;
}

const claimsSchema = z
  .object({
    sub: z.string().min(1),
    typ: z.literal('Bearer'),
    tenant_id: z.guid(),
    azp: z.string().min(1).optional(),
    // `plugin` (T-545): a plugin's own client; the API treats it as a service principal, other
    // services accept only `service`.
    principal_type: z.enum(['service', 'plugin']).optional(),
    name: z.string().optional(),
    preferred_username: z.string().optional(),
    email: z.string().optional(),
    federation_id: z.string().min(1).optional(),
    directory_group_dns: z.array(z.string()).optional(),
    iat: z.int().nonnegative(),
    auth_time: z.int().nonnegative().optional(),
    locale: z.string().optional(),
    realm_access: z.object({ roles: z.array(z.string()) }).optional(),
    groups: z.array(z.string()).optional(),
  })
  .refine((claims) => claims.principal_type === undefined || Boolean(claims.azp), {
    message: 'service tokens must name their client (azp)',
  });

// Errors that mean "this token is not acceptable"; anything else (JWKS down) is our problem.
const TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

export function createTokenVerifier(settings: OidcSettings, keys?: JWTVerifyGetKey): VerifyToken {
  const jwks =
    keys ??
    createRemoteJWKSet(new URL(settings.jwksUrl), {
      timeoutDuration: 5_000,
      cooldownDuration: settings.jwksCooldownMs ?? 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: settings.issuer,
        audience: settings.audience,
        algorithms: ['RS256'],
        clockTolerance: 5,
        requiredClaims: ['exp'],
      });
      const claims = claimsSchema.safeParse(payload);
      return claims.success ? { ok: true, principal: toPrincipal(claims.data) } : invalid();
    } catch (error) {
      if (TOKEN_ERRORS.some((type) => error instanceof type)) return invalid();
      return { ok: false, reason: 'unavailable' };
    }
  };
}

/** Extracts the token from `Authorization: Bearer <token>`. */
export function bearerToken(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i);
  return match?.[1];
}

function invalid(): Verification {
  return { ok: false, reason: 'invalid' };
}

function toPrincipal(claims: z.infer<typeof claimsSchema>): Principal {
  const displayName = claims.name ?? claims.preferred_username;
  return {
    kind: claims.principal_type === undefined ? 'user' : 'service',
    subject: claims.sub,
    tenantId: claims.tenant_id,
    ...(claims.azp ? { clientId: claims.azp } : {}),
    ...(displayName ? { displayName } : {}),
    ...(claims.preferred_username ? { username: claims.preferred_username } : {}),
    ...(claims.email ? { email: claims.email } : {}),
    ...(claims.federation_id ? { federationId: claims.federation_id } : {}),
    ...(claims.federation_id && claims.directory_group_dns
      ? { groupDns: claims.directory_group_dns }
      : {}),
    issuedAt: claims.iat,
    ...(claims.auth_time !== undefined ? { loginAt: claims.auth_time } : {}),
    ...(claims.locale ? { locale: claims.locale } : {}),
    roles: claims.realm_access?.roles ?? [],
    groups: claims.groups ?? [],
  };
}
