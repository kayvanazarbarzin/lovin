// The plugin's Keycloak client authenticates with a signed JWT (private_key_jwt, ES256), so Lavin
// stores only the public key: the private key is written once, for the plugin container alone.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
} from 'node:crypto';

/** Public EC P-256 JWK with `kid` (RFC 7638 thumbprint), `alg` ES256, `use` sig. */
export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid: string;
  alg: 'ES256';
  use: 'sig';
}

export interface ClientKey {
  privatePem: string;
  publicJwk: PublicJwk;
}

export function thumbprint(jwk: Pick<JsonWebKey, 'crv' | 'kty' | 'x' | 'y'>): string {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(canonical).digest('base64url');
}

/** The public JWK of a PEM private key (also used to keep an existing key on reinstall). */
export function publicJwk(privatePem: string): PublicJwk {
  const jwk = createPublicKey(createPrivateKey(privatePem)).export({ format: 'jwk' });
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y)
    throw new Error('the client key is not EC P-256');
  const { x, y } = jwk;
  return { kty: 'EC', crv: 'P-256', x, y, kid: thumbprint(jwk), alg: 'ES256', use: 'sig' };
}

export function newClientKey(): ClientKey {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { privatePem, publicJwk: publicJwk(privatePem) };
}
