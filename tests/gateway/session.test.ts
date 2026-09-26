import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionToken, parseCookie, sessionCookie, SESSION_COOKIE, verifySessionToken } from '../../api/_lib/session.ts';

const SECRET = 'test-secret';
const futureExp = () => Math.floor(Date.now() / 1000) + 3600;

test('session token round-trips payload', () => {
  const token = createSessionToken({ sub: '123', email: 'owner@example.com', exp: futureExp() }, SECRET);
  const payload = verifySessionToken(token, SECRET);
  assert.ok(payload);
  assert.equal(payload.email, 'owner@example.com');
  assert.equal(payload.sub, '123');
});

test('tampered token is rejected', () => {
  const token = createSessionToken({ sub: '123', email: 'owner@example.com', exp: futureExp() }, SECRET);
  const [body] = token.split('.');
  const evil = Buffer.from(JSON.stringify({ sub: '123', email: 'attacker@evil.com', exp: futureExp() })).toString('base64url');
  assert.equal(verifySessionToken(`${evil}.${token.split('.')[1]}`, SECRET), null);
  assert.notEqual(verifySessionToken(token, SECRET), null);
  assert.ok(body);
});

test('wrong secret cannot verify', () => {
  const token = createSessionToken({ sub: '1', email: 'a@b.c', exp: futureExp() }, SECRET);
  assert.equal(verifySessionToken(token, 'other-secret'), null);
});

test('expired token is rejected', () => {
  const token = createSessionToken({ sub: '1', email: 'a@b.c', exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
  assert.equal(verifySessionToken(token, SECRET), null);
});

test('cookie parsing and serialization', () => {
  const token = createSessionToken({ sub: '1', email: 'a@b.c', exp: futureExp() }, SECRET);
  const header = `other=xyz; ${SESSION_COOKIE}=${token}; third=1`;
  assert.equal(parseCookie(header, SESSION_COOKIE), token);
  assert.equal(parseCookie('a=b', SESSION_COOKIE), undefined);
  const cookie = sessionCookie(token, { secure: true });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Secure/);
});
