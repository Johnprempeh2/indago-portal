import assert from 'node:assert/strict';
import test from 'node:test';
import { ciceUsers } from './preview-login.mjs';
import { PREVIEW_CLIENT, cicePasswords, passwordKey, seedAllowed, seedCicePreview } from './preview-seed.mjs';

const token = 't'.repeat(40);
const env = { INDAGO_TEST_LOGIN: '1', INDAGO_TEST_LOGIN_HOST: 'greatstone-indago-preview.netlify.app', INDAGO_SEED_TOKEN: token };
const call = (host, auth, method = 'POST') => new Request(`${host}/api/preview-seed`,
  { method, headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
const preview = 'https://greatstone-indago-preview.netlify.app';

test('the seed route needs the preview host, preview login, POST and the exact one-time token', () => {
  assert.equal(seedAllowed(call(preview, token), env), true);
  assert.equal(seedAllowed(call(preview, token, 'GET'), env), false);
  assert.equal(seedAllowed(call(preview, `${token}x`), env), false);
  assert.equal(seedAllowed(call(preview), env), false);
  assert.equal(seedAllowed(call('https://greatstone-indago-portal.netlify.app', token), env), false);
  assert.equal(seedAllowed(call(preview, token), { ...env, INDAGO_TEST_LOGIN: '0' }), false);
  assert.equal(seedAllowed(call(preview, token), { ...env, INDAGO_SEED_TOKEN: undefined }), false);
  assert.equal(seedAllowed(call(preview, 'short'), { ...env, INDAGO_SEED_TOKEN: 'short' }), false);
});

test('passwords must be four distinct values of 16 or more characters', () => {
  const good = Object.fromEntries(Object.keys(ciceUsers).map((role, i) => [passwordKey(role), `${i}`.repeat(16)]));
  assert.equal(Object.keys(cicePasswords(good)).length, 4);
  assert.throws(() => cicePasswords({ ...good, [passwordKey('researcher')]: 'short' }));
  assert.throws(() => cicePasswords({ ...good, [passwordKey('researcher')]: good[passwordKey('supervisor')] }));
  assert.throws(() => cicePasswords({}));
});

test('seeding adds the invented client, four memberships and only the missing accounts', async () => {
  const queries = [];
  const pool = { query: async (sql, params) => { queries.push([sql, params]); return { rows: [{ id: 'client-1' }] }; } };
  const users = new Map([[ciceUsers.supervisor, { id: 'existing' }]]);
  const linked = [];
  const auth = { $context: Promise.resolve({
    password: { hash: async value => `hash:${value}` },
    internalAdapter: {
      findUserByEmail: async email => users.get(email) ?? null,
      createUser: async user => ({ id: `u-${user.email}`, ...user }),
      linkAccount: async account => { linked.push(account); },
    },
  }) };
  const passwords = Object.fromEntries(Object.keys(ciceUsers).map(role => [role, `${role}-password-1234`]));
  const result = await seedCicePreview(pool, auth, passwords);
  assert.deepEqual(result, { client: PREVIEW_CLIENT, created: ['researcher', 'interviewer', 'client_viewer'] });
  assert.equal(queries[0][1][0], PREVIEW_CLIENT);
  const members = queries.slice(1).map(([, params]) => params);
  assert.deepEqual(members.map(([email, , role, client]) => [email, role, client]), [
    [ciceUsers.researcher, 'researcher', null], [ciceUsers.supervisor, 'supervisor', null],
    [ciceUsers.interviewer, 'interviewer', null], [ciceUsers.client_viewer, 'client_viewer', 'client-1'],
  ]);
  assert.deepEqual(linked.map(account => [account.providerId, account.password]), [
    ['credential', 'hash:researcher-password-1234'], ['credential', 'hash:interviewer-password-1234'],
    ['credential', 'hash:client_viewer-password-1234'],
  ]);
});
