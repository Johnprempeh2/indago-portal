// Runs the CICE link and public web routes against a real database with row-level security. Needs
// CICE_TEST_DATABASE_URL pointing at a DISPOSABLE database with migrations 0001 to 0015 applied: it empties schema
// cice first. Skipped without it. Run it on its own (not in parallel with api.db.test.mjs): both empty the same tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const url = process.env.CICE_TEST_DATABASE_URL;
const skip = !url && 'CICE_TEST_DATABASE_URL is not set';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { withCiceMember, withPublicLink } = await import('../cice.mjs');
const { handleCice } = await import('./api.mjs');
const { handlePublic, LIMITS } = await import('./public.mjs');

let pool;
const users = {};

async function call(who, method, path, body) {
  const request = new Request(`https://example.test/api/cice/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const session = { user: { id: users[who].id, email: users[who].email } };
  const response = await withCiceMember(session, (client, member) => handleCice(request, client, member, path, {}), pool);
  return { status: response.status, body: await response.json() };
}

// A respondent's browser: keeps the resume cookie the server sets for each link.
function browser(ip = '192.0.2.10') {
  const jar = new Map();
  return async (method, token, action, body) => {
    const headers = jar.has(token) ? { cookie: jar.get(token) } : {};
    const request = new Request(`https://example.test/api/cice/public/${token}${action ? `/${action}` : ''}`, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await withPublicLink(token, ip, action, client => handlePublic(request, client, token, action), pool);
    const cookie = response.headers.get('set-cookie');
    if (cookie) jar.set(token, cookie.split(';')[0]);
    return { status: response.status, body: await response.json(), cookie };
  };
}

const definition = {
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }, { code: 3, label: 'Neither' }] },
    { id: 'q2', type: 'nps', text: 'How likely are you to recommend us?', required: true },
  ],
  rules: [{ id: 'R1', kind: 'end', after: 'q1', when: { question: 'q1', op: 'is', value: 3 }, status: 'screened_out' }],
  quotas: [{ id: 'Q1', label: 'Branch A', target: 1, when: { question: 'q1', op: 'is', value: 1 }, onFull: 'end' }],
  loops: [],
  consent: { text: 'Invented consent text for tests.', gps: false },
};

test('CICE web links and public routes against Postgres', { skip }, async t => {
  pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  await pool.query(`TRUNCATE cice.public_hits, cice.link_responses, cice.responses, cice.links, cice.audit, cice.versions,
    cice.team, cice.surveys, cice.members, cice.clients CASCADE`);
  for (const [key, role] of [['admin', 'admin'], ['researcher', 'researcher'], ['supervisor', 'supervisor']]) {
    const row = await pool.query('INSERT INTO cice.members(email, name, role) VALUES ($1, $2, $3) RETURNING id',
      [`${key}@example.test`, `Test ${key}`, role]);
    users[key] = { id: `user-${key}`, email: `${key}@example.test`, memberId: row.rows[0].id };
  }
  const bank = (await call('admin', 'POST', 'clients', { name: 'Test Bank', accent: '#123456' })).body;
  let survey = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1' })).body;
  let rowVersion = (await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: survey.rowVersion, definition })).body.rowVersion;

  let open, single;
  await t.test('researchers make links; others cannot', async () => {
    const bad = await call('researcher', 'POST', `surveys/${survey.id}/links`, { kind: 'open', channel: 'web', label: 'Lobby', count: 3 });
    assert.equal(bad.status, 400);
    const made = await call('researcher', 'POST', `surveys/${survey.id}/links`, { kind: 'open', channel: 'qr', label: 'Lobby poster' });
    assert.equal(made.status, 201);
    assert.equal(made.body.length, 1);
    assert.match(made.body[0].token, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(made.body[0].url, `https://example.test/s/${made.body[0].token}`);
    open = made.body[0];
    const singles = await call('researcher', 'POST', `surveys/${survey.id}/links`, { kind: 'single_use', channel: 'web', label: 'Email list', count: 3 });
    assert.equal(singles.body.length, 3);
    assert.equal(new Set(singles.body.map(link => link.token)).size, 3);
    single = singles.body[0];
    assert.equal((await call('supervisor', 'POST', `surveys/${survey.id}/links`, { kind: 'open', channel: 'web', label: 'X' })).status, 403);
    assert.equal((await call('supervisor', 'GET', `surveys/${survey.id}/links`)).status, 404);
    const list = await call('admin', 'GET', `surveys/${survey.id}/links`);
    assert.deepEqual(list.body.map(link => [link.label, link.kind, link.channel, link.active, link.responses]).slice(0, 2),
      [['Lobby poster', 'open', 'qr', true, 0], ['Email list', 'single_use', 'web', true, 0]]);
  });

  await t.test('a link to a survey that is not launched is not found', async () => {
    const res = await browser()('GET', open.token);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'not_found');
    rowVersion = (await call('researcher', 'POST', `surveys/${survey.id}/launch`, { rowVersion })).body.rowVersion;
  });

  await t.test('GET gives the survey, brand, locked definition and quota counts, never staff data', async () => {
    const res = await browser()('GET', open.token);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.survey, { name: 'Branch CSAT', brand: { name: 'Test Bank', logoUrl: null, accent: '#123456' } });
    assert.equal(res.body.version, 1);
    assert.equal(res.body.definition.consent.text, 'Invented consent text for tests.');
    assert.deepEqual(res.body.quotaCounts, {});
    assert.equal((await browser()('GET', 'A'.repeat(32))).status, 404);
  });

  let first;
  await t.test('start needs consent, sets a resume cookie, and partial saves keep the response open', async () => {
    const respondent = browser();
    assert.equal((await respondent('POST', open.token, 'start', {})).status, 400);
    const started = await respondent('POST', open.token, 'start', { consent: true });
    assert.equal(started.status, 201);
    assert.match(started.cookie, new RegExp(`^cice_resume=[A-Za-z0-9_-]{43}; Path=/api/cice/public/${open.token};.*HttpOnly; Secure; SameSite=Lax`));
    first = { ...started.body, respondent };
    const again = await respondent('POST', open.token, 'start', { consent: true });
    assert.equal(again.status, 200, 'the same browser carries on with its own response');
    assert.equal(again.body.responseId, started.body.responseId);
    const partial = await respondent('POST', open.token, 'save', { responseId: first.responseId, resumeKey: first.resumeKey, answers: { q1: 1 } });
    assert.deepEqual(partial.body, { ok: true, status: 'partial' });
    const wrongKey = await respondent('POST', open.token, 'save', { responseId: first.responseId, resumeKey: 'x'.repeat(43), answers: {} });
    assert.equal(wrongKey.status, 404);
  });

  await t.test('finishing re-runs the engine; bad answers are refused; a finished browser cannot answer again', async () => {
    const refused = await first.respondent('POST', open.token, 'save', {
      responseId: first.responseId, resumeKey: first.resumeKey, answers: { q1: 9, q2: 4 }, done: true });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'invalid_answers');
    const unfinished = await first.respondent('POST', open.token, 'save', {
      responseId: first.responseId, resumeKey: first.resumeKey, answers: { q1: 1 }, done: true });
    assert.equal(unfinished.status, 422);
    const done = await first.respondent('POST', open.token, 'save', {
      responseId: first.responseId, resumeKey: first.resumeKey, answers: { q1: 1, q2: 9 }, done: true });
    assert.deepEqual(done.body, { ok: true, status: 'complete' });
    const twice = await first.respondent('POST', open.token, 'save', {
      responseId: first.responseId, resumeKey: first.resumeKey, answers: { q1: 2, q2: 1 }, done: true });
    assert.equal(twice.body.code, 'already_responded');
    assert.equal((await first.respondent('POST', open.token, 'start', { consent: true })).body.code, 'already_responded');
    assert.deepEqual((await browser()('GET', open.token)).body.quotaCounts, { Q1: 1 });
  });

  await t.test('the server ends a full quota as over_quota, and screen-outs count nowhere', async () => {
    const other = browser('192.0.2.11');
    const started = (await other('POST', open.token, 'start', { consent: true })).body;
    const over = await other('POST', open.token, 'save', { ...started, answers: { q1: 1 }, done: true });
    assert.deepEqual(over.body, { ok: true, status: 'over_quota' });
    const third = browser('192.0.2.12');
    const s3 = (await third('POST', open.token, 'start', { consent: true })).body;
    assert.deepEqual((await third('POST', open.token, 'save', { ...s3, answers: { q1: 3 }, done: true })).body, { ok: true, status: 'screened_out' });
    const rows = (await pool.query(`SELECT status, over_quota, quotas, channel FROM cice.responses WHERE link_id = $1 ORDER BY started_at`, [open.id])).rows;
    assert.deepEqual(rows.map(r => [r.status, r.over_quota, r.quotas, r.channel]),
      [['complete', false, ['Q1'], 'qr'], ['over_quota', true, [], 'qr'], ['screened_out', false, [], 'qr']]);
  });

  await t.test('a single-use link takes one response, from one browser only', async () => {
    const owner = browser('192.0.2.20');
    const started = await owner('POST', single.token, 'start', { consent: true });
    assert.equal(started.status, 201);
    const stranger = browser('192.0.2.21');
    assert.equal((await stranger('POST', single.token, 'start', { consent: true })).body.code, 'already_responded');
    // The resume key works without the cookie too (the screen keeps it).
    const fresh = browser('192.0.2.20');
    const resumed = await fresh('POST', single.token, 'start', { consent: true, resumeKey: started.body.resumeKey });
    assert.equal(resumed.body.responseId, started.body.responseId);
  });

  await t.test('cice_public sees only its own link, even if a route forgot a check', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE cice_public');
      await client.query("SELECT set_config('cice.link_token', $1, true)", [single.token]);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.links')).rows[0].n, 1);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.responses')).rows[0].n, 1, 'not the open link\'s responses');
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.surveys')).rows[0].n, 1);
      await client.query('SAVEPOINT s');
      await assert.rejects(client.query('SELECT answers FROM cice.responses'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query('SELECT token FROM cice.links'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query('SELECT draft FROM cice.surveys'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query('SELECT * FROM cice.members'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query('SELECT * FROM cice.audit'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query('UPDATE cice.links SET active = false'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await client.query("SELECT set_config('cice.link_token', '', true)");
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.versions')).rows[0].n, 0, 'no token, nothing');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await assert.rejects(pool.query(`UPDATE cice.responses SET answers = '{}' WHERE status = 'complete'`), { code: '23514' });
    await assert.rejects(pool.query('DELETE FROM cice.responses'), { code: '23514' });
  });

  await t.test('switching a link off hides it; closing the survey gives 410; the changes log has both', async () => {
    const off = await call('researcher', 'PATCH', `surveys/${survey.id}/links/${open.id}`, { active: false });
    assert.equal(off.body.active, false);
    assert.equal(off.body.responses, 3);
    assert.equal((await browser()('GET', open.token)).status, 404);
    await call('researcher', 'PATCH', `surveys/${survey.id}/links/${open.id}`, { active: true });
    await call('researcher', 'PATCH', `surveys/${survey.id}`, { rowVersion, status: 'closed' });
    const gone = await browser()('GET', open.token);
    assert.equal(gone.status, 410);
    assert.equal(gone.body.code, 'closed');
    assert.equal((await call('researcher', 'POST', `surveys/${survey.id}/links`, { kind: 'open', channel: 'web', label: 'Late' })).body.code, 'survey_closed');
    const changes = (await call('admin', 'GET', `surveys/${survey.id}/changes`)).body.map(c => c.what);
    assert.ok(changes.includes('Switched off the link Lobby poster'));
    assert.ok(changes.includes('Made 3 single-use web links: Email list'));
  });

  await t.test('the public routes are rate limited per connection, refused calls included', async () => {
    const flood = browser('198.51.100.7');
    let last;
    for (let i = 0; i <= LIMITS.any.hits; i++) last = await flood('GET', 'B'.repeat(32));
    assert.equal(last.status, 429);
    assert.equal(last.body.code, 'rate_limited');
    assert.equal((await browser('198.51.100.8')('GET', 'B'.repeat(32))).status, 404, 'another connection is not affected');
    const keys = (await pool.query('SELECT key FROM cice.public_hits')).rows.map(r => r.key);
    assert.ok(keys.every(key => !key.includes('198.51.100')), 'addresses are not stored');
  });
});
