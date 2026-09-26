import { createPublicKey, createVerify } from 'node:crypto';
import { gatewayError } from './types.ts';

/**
 * Google ID-token verification (GIS credential flow): RS256 signature against
 * Google's published JWKS, then iss/aud/exp/email checks. No client secret is
 * involved server-side — the audience claim is the check that ties tokens to
 * THIS app. `fetchCerts` is injectable so tests can supply their own keys.
 */

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const TRUSTED_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CERTS_CACHE_MS = 60 * 60 * 1000;

type Jwk = { kid: string; kty: string; alg?: string; use?: string; [key: string]: unknown };
type Jwks = { keys: Jwk[] };

let certsCache: { jwks: Jwks; fetchedAt: number } | null = null;

export async function defaultFetchCerts(): Promise<Jwks> {
  if (certsCache && Date.now() - certsCache.fetchedAt < CERTS_CACHE_MS) return certsCache.jwks;
  const response = await fetch(GOOGLE_CERTS_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw gatewayError(502, 'auth_provider_unreachable', 'Google certificate endpoint is unreachable.');
  const jwks = (await response.json()) as Jwks;
  certsCache = { jwks, fetchedAt: Date.now() };
  return jwks;
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

export function verifyGoogleJwtSignature(jwt: string, jwks: Jwks): void {
  const parts = String(jwt ?? '').split('.');
  if (parts.length !== 3) throw gatewayError(401, 'invalid_credential', 'Malformed ID token.');
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeSegment(headerB64) as { kid?: string; alg?: string };
  if (header.alg !== 'RS256') throw gatewayError(401, 'invalid_credential', 'Unexpected ID token algorithm.');
  const jwk = jwks.keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) throw gatewayError(401, 'invalid_credential', 'ID token key is not in the Google key set.');

  const publicKey = createPublicKey({ key: jwk as object, format: 'jwk' });
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  const ok = verifier.verify(publicKey, Buffer.from(signatureB64, 'base64url'));
  if (!ok) throw gatewayError(401, 'invalid_credential', 'ID token signature is not valid.');
}

export type IdTokenClaims = { sub: string; email: string; aud: string; iss: string; exp: number; email_verified?: boolean };

export async function verifyGoogleIdToken(options: {
  jwt: string;
  audience: string;
  allowedEmail: string;
  fetchCerts?: () => Promise<Jwks>;
  now?: number;
}): Promise<IdTokenClaims> {
  const fetchCerts = options.fetchCerts ?? defaultFetchCerts;
  const now = options.now ?? Date.now();
  const jwks = await fetchCerts();
  verifyGoogleJwtSignature(options.jwt, jwks);

  const claims = decodeSegment(options.jwt.split('.')[1]) as unknown as IdTokenClaims;
  if (!TRUSTED_ISSUERS.has(String(claims.iss))) throw gatewayError(401, 'invalid_credential', 'Untrusted token issuer.');
  if (String(claims.aud) !== options.audience) throw gatewayError(401, 'invalid_credential', 'Token audience does not match this app.');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw gatewayError(401, 'invalid_credential', 'ID token has expired.');
  const email = String(claims.email ?? '').toLowerCase();
  if (!email || email !== options.allowedEmail) throw gatewayError(403, 'forbidden', 'This Google account is not the configured owner.');
  if (claims.email_verified === undefined || claims.email_verified === false) {
    throw gatewayError(401, 'invalid_credential', 'Google account email is not verified.');
  }
  return claims;
}
