import test from 'node:test';
import assert from 'node:assert/strict';
import { definitionHash, describeChange, handleCice } from './api.mjs';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { default: handler, withCiceMember } = await import('../cice.mjs');

const noDatabase = { query() { throw Error('database should not be reached'); } };
const request = (method, path, body) => new Request(`https://example.test/api/cice/${path}`, {
  method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
});
const member = role => ({ id: '11111111-1111-4111-8111-111111111111', user_id: 'u1', email: 'a@example.test', name: 'A', role, client_id: null });

test('open access refuses every CICE route before any sign-in check', async () => {
  process.env.INDAGO_OPEN_ACCESS = 'true';
  try {
    for (const path of ['me', 'surveys', 'public/abc']) {
      const response = await handler(request('GET', path));
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { error: 'Invited sign-in is required.', code: 'open_access' });
    }
  } finally {
    delete process.env.INDAGO_OPEN_ACCESS;
  }
});

test('no session is 401 sign_in without opening the database', async () => {
  const pool = { connect() { throw Error('database should not be reached'); } };
  const response = await withCiceMember(null, () => {}, pool);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'sign_in');
});

test('roles are refused before SQL', async () => {
  const cases = [
    ['interviewer', 'GET', 'surveys'], ['client_viewer', 'GET', 'surveys'], ['supervisor', 'POST', 'surveys'],
    ['researcher', 'GET', 'members'], ['researcher', 'POST', 'clients'],
    ['supervisor', 'PUT', 'surveys/11111111-1111-4111-8111-111111111111/draft'],
    ['supervisor', 'GET', 'surveys/11111111-1111-4111-8111-111111111111/team'],
  ];
  for (const [role, method, path] of cases) {
    const response = await handleCice(request(method, path, method === 'GET' ? undefined : {}), noDatabase, member(role), path);
    assert.equal(response.status, 403, `${role} ${method} ${path}`);
    assert.equal((await response.json()).code, 'forbidden');
  }
});

test('bad bodies are 400 and oversized bodies 413, before SQL', async () => {
  const bad = await handleCice(request('POST', 'surveys', '{not json'), noDatabase, member('researcher'), 'surveys');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'invalid_request');
  const big = await handleCice(request('POST', 'surveys', { name: 'x'.repeat(20_000) }), noDatabase, member('researcher'), 'surveys');
  assert.equal(big.status, 413);
  const draft = await handleCice(request('PUT', 'surveys/11111111-1111-4111-8111-111111111111/draft', { rowVersion: 1, definition: { schema: 2, questions: [] } }),
    noDatabase, member('researcher'), 'surveys/11111111-1111-4111-8111-111111111111/draft');
  assert.equal(draft.status, 400);
  const unknown = await handleCice(request('GET', 'surveys/not-an-id'), noDatabase, member('admin'), 'surveys/not-an-id');
  assert.equal(unknown.status, 404);
});

test('the version hash ignores key order', () => {
  const a = definitionHash({ schema: 1, questions: [{ id: 'q1', type: 'info', text: 'Hi' }] });
  const b = definitionHash({ questions: [{ text: 'Hi', type: 'info', id: 'q1' }], schema: 1 });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('changes read as plain sentences', () => {
  assert.equal(describeChange('launch', { version: 3 }), 'Launched and locked version 3');
  assert.equal(describeChange('team', { interviewers: 1, supervisors: 2 }), 'Set the team: 1 interviewer, 2 supervisors');
  assert.equal(describeChange('settings', { target: 300 }), 'Set the target to 300');
});
