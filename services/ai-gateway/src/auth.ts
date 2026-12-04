// Service-token check (ADR-003 §7, same token rules as apps/api): RS256 only, exact issuer,
// aud lavin-api, typ Bearer, a tenant and `principal_type: service` with its client (azp). People
// never call the gateway directly; the API and worker call it on their behalf.
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export interface ServicePrincipal {
  clientId: string;
  tenantId: string;
}

export type ServiceVerification =
  | { ok: true; principal: ServicePrincipal }
  | { ok: false; reason: 'invalid' | 'forbidden' | 'unavailable' };

export interface TokenSettings {
  issuer: string;
  jwksUrl: string;
  audience?: string;
}

const claimsSchema = z.object({
  typ: z.literal('Bearer'),
  tenant_id: z.guid(),
  azp: z.string().min(1),
  principal_type: z.literal('service').optional(),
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

export function serviceTokenVerifier(settings: TokenSettings, keys?: JWTVerifyGetKey) {
  const jwks =
    keys ??
    createRemoteJWKSet(new URL(settings.jwksUrl), {
      timeoutDuration: 5_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  return async (header: string | undefined): Promise<ServiceVerification> => {
    const token = header?.match(/^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i)?.[1];
    if (!token) return { ok: false, reason: 'invalid' };
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: settings.issuer,
        audience: settings.audience ?? 'lavin-api',
        algorithms: ['RS256'],
        clockTolerance: 5,
        requiredClaims: ['exp'],
      });
      const claims = claimsSchema.safeParse(payload);
      if (!claims.success) return { ok: false, reason: 'invalid' };
      if (claims.data.principal_type !== 'service') return { ok: false, reason: 'forbidden' };
      return {
        ok: true,
        principal: { clientId: claims.data.azp, tenantId: claims.data.tenant_id },
      };
    } catch (error) {
      if (TOKEN_ERRORS.some((type) => error instanceof type))
        return { ok: false, reason: 'invalid' };
      return { ok: false, reason: 'unavailable' };
    }
  };
}

export type VerifyServiceToken = ReturnType<typeof serviceTokenVerifier>;
