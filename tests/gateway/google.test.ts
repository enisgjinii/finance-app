import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, createSign, generateKeyPairSync } from 'node:crypto';
import { verifyGoogleIdToken } from '../../api/_lib/google.ts';

const AUDIENCE = 'client-id.apps.googleusercontent.com';
const OWNER = 'owner@example.com';

type TestKey = { jwk: { kid: string; kty: string; [key: string]: unknown }; pemPrivateKey: string; kid: string };

const keypair = (kid: string): TestKey => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const jwkKey = createPublicKey(publicKey).export({ format: 'jwk' }) as Record<string, unknown>;
  return { jwk: { ...jwkKey, kid, kty: 'RSA', alg: 'RS256', use: 'sig' }, pemPrivateKey: privateKey, kid };
};

const b64url = (obj: object): string => Buffer.from(JSON.stringify(obj)).toString('base64url');

const makeJwt = (key: ReturnType<typeof keypair>, claims: Record<string, unknown>): string => {
  const header = b64url({ alg: 'RS256', typ: 'JWT', kid: key.kid });
  const payload = b64url(claims);
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  const signature = signer.sign(key.pemPrivateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
};

const validClaims = (over: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com',
  aud: AUDIENCE,
  sub: 'google-user-1',
  email: OWNER,
  email_verified: true,
  exp: Math.floor(Date.now() / 1000) + 3000,
  ...over,
});

const run = (jwt: string, jwk: TestKey['jwk'], over: { audience?: string; allowedEmail?: string; now?: number } = {}) =>
  verifyGoogleIdToken({
    jwt,
    audience: over.audience ?? AUDIENCE,
    allowedEmail: over.allowedEmail ?? OWNER,
    now: over.now,
    fetchCerts: async () => ({ keys: [jwk] }),
  });

test('valid RS256 Google-style ID token verifies', async () => {
  const key = keypair('k1');
  const claims = await run(makeJwt(key, validClaims()), key.jwk);
  assert.equal(claims.email, OWNER);
});

test('token signed by a different key is rejected', async () => {
  const signerKey = keypair('k1');
  // Same kid, different RSA material → must fail at signature verification.
  const trustKey = keypair('k1');
  await assert.rejects(run(makeJwt(signerKey, validClaims()), trustKey.jwk), /signature/);
});

test('wrong audience is rejected', async () => {
  const key = keypair('k1');
  await assert.rejects(run(makeJwt(key, validClaims()), key.jwk, { audience: 'other-client' }), /audience/);
});

test('expired token is rejected', async () => {
  const key = keypair('k1');
  const exp = Math.floor(Date.now() / 1000) + 100;
  await assert.rejects(run(makeJwt(key, validClaims({ exp })), key.jwk, { now: (exp + 50) * 1000 }), /expired/);
});

test('non-owner email → forbidden (403)', async () => {
  const key = keypair('k1');
  await assert.rejects(
    run(makeJwt(key, validClaims({ email: 'someone-else@example.com' })), key.jwk),
    (error: { status?: number; code?: string }) => error.status === 403 && error.code === 'forbidden',
  );
});

test('untrusted issuer is rejected', async () => {
  const key = keypair('k1');
  await assert.rejects(run(makeJwt(key, validClaims({ iss: 'https://evil.example' })), key.jwk), /issuer/);
});
