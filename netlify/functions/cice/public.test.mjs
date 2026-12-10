import test from 'node:test';
import assert from 'node:assert/strict';
import { callerKey, cookieValue, resumeCookie } from './public.mjs';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { default: handler } = await import('../cice.mjs');

const token = 'abcdefghijklmnopqrstuvwxyzABCD-_';

test('a malformed public token or path is 404 without opening the database', async () => {
  for (const path of ['public', 'public/', 'public/short', `public/${token}/finish`, `public/${token}/start/x`]) {
    const response = await handler(new Request(`https://example.test/api/cice/${path}`), {});
    assert.equal(response.status, 404, path);
    assert.equal((await response.json()).code, 'not_found');
  }
});

test('the resume cookie is httpOnly, secure and scoped to its own link', () => {
  assert.equal(resumeCookie(token, 'k'),
    `cice_resume=k; Path=/api/cice/public/${token}; Max-Age=5184000; HttpOnly; Secure; SameSite=Lax`);
  const request = new Request('https://example.test/', { headers: { cookie: 'a=1; cice_resume=abc ; other=2' } });
  assert.equal(cookieValue(request), 'abc');
  assert.equal(cookieValue(new Request('https://example.test/')), null);
});

test('rate-limit keys do not keep the address and differ per scope', () => {
  const key = callerKey('any', '192.0.2.1');
  assert.match(key, /^any:[0-9a-f]{40}$/);
  assert.ok(!key.includes('192.0.2.1'));
  assert.notEqual(callerKey('start', '192.0.2.1'), key);
  assert.notEqual(callerKey('any', '192.0.2.2'), key);
});
