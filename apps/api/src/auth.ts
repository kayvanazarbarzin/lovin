// Bearer JWT validation against Keycloak (ADR-003 §7): signature via cached JWKS (refetched on an
// unknown kid, so key rotation works), iss, aud=lavin-api, exp, access-token type and tenant_id.
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export interface Principal {
  subject: string;
  tenantId: string;
  displayName?: string;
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

const claimsSchema = z.object({
  sub: z.string().min(1),
  typ: z.literal('Bearer'),
  tenant_id: z.guid(),
  name: z.string().optional(),
  preferred_username: z.string().optional(),
  locale: z.string().optional(),
  realm_access: z.object({ roles: z.array(z.string()) }).optional(),
  groups: z.array(z.string()).optional(),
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
    subject: claims.sub,
    tenantId: claims.tenant_id,
    ...(displayName ? { displayName } : {}),
    ...(claims.locale ? { locale: claims.locale } : {}),
    roles: claims.realm_access?.roles ?? [],
    groups: claims.groups ?? [],
  };
}
