// Runs the CICE dashboard route against a real database with row-level security. Needs CICE_TEST_DATABASE_URL
// pointing at a DISPOSABLE database with migrations 0001 to 0017 applied: it empties schema cice first. Skipped
// without it. Run it on its own (not in parallel with the other CICE database tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = process.env.CICE_TEST_DATABASE_URL;
const skip = !url && 'CICE_TEST_DATABASE_URL is not set';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { withCiceMember } = await import('../cice.mjs');
const { handleCice } = await import('./api.mjs');

let pool;
const users = {};

async function call(who, method, path, body) {
  const request = new Request(`https://example.test/api/cice/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const route = path.split('?')[0];
  const session = { user: { id: users[who].id, email: users[who].email } };
  const response = await withCiceMember(session, (client, member) => handleCice(request, client, member, route, {}), pool);
  return { status: response.status, body: await response.json() };
}

// Invented survey and answers only.
const definition = {
  schema: 1,
  questions: [
    { id: 'branch', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }] },
    { id: 'sat', type: 'csat', text: 'How satisfied were you?', scale: 'standard' },
    { id: 'rec', type: 'nps', text: 'How likely are you to recommend us?' },
  ],
  rules: [], quotas: [], loops: [],
  consent: { text: 'Invented consent text for tests.', gps: false },
};

test('CICE dashboard against Postgres', { skip }, async t => {
  pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  await pool.query(`TRUNCATE cice.exports, cice.devices, cice.public_hits, cice.link_responses, cice.responses, cice.links,
    cice.audit, cice.versions, cice.team, cice.surveys, cice.members, cice.clients CASCADE`);
  for (const [key, role] of [['admin', 'admin'], ['researcher', 'researcher'], ['supervisor', 'supervisor'],
    ['otherSupervisor', 'supervisor'], ['ama', 'interviewer']]) {
    const row = await pool.query('INSERT INTO cice.members(email, name, role) VALUES ($1, $2, $3) RETURNING id',
      [`${key.toLowerCase()}@example.test`, `Test ${key}`, role]);
    users[key] = { id: `user-${key}`, email: `${key.toLowerCase()}@example.test`, memberId: row.rows[0].id };
  }
  const bank = (await call('admin', 'POST', 'clients', { name: 'Test Bank' })).body;
  const viewer = await pool.query(`INSERT INTO cice.members(email, name, role, client_id) VALUES ('viewer@example.test', 'Test viewer',
    'client_viewer', $1) RETURNING id`, [bank.id]);
  users.viewer = { id: 'user-viewer', email: 'viewer@example.test', memberId: viewer.rows[0].id };
  const survey = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1' })).body;
  const surveyId = survey.id;

  await t.test('a survey not launched yet has no dashboard', async () => {
    const response = await call('researcher', 'GET', `surveys/${surveyId}/dashboard`);
    assert.equal(response.status, 400);
  });

  let rowVersion = (await call('researcher', 'PUT', `surveys/${surveyId}/draft`, { rowVersion: survey.rowVersion, definition })).body.rowVersion;
  rowVersion = (await call('researcher', 'POST', `surveys/${surveyId}/launch`, { rowVersion })).body.rowVersion;
  await call('researcher', 'PUT', `surveys/${surveyId}/team`, { interviewers: [users.ama.memberId], supervisors: [users.supervisor.memberId] });

  // 30 complete interviews at Branch A, 29 at Branch B, and some that do not count.
  const add = (status, answers) => pool.query(`INSERT INTO cice.responses(id, survey_id, version, channel, interviewer_id, status,
      consent_at, started_at, ended_at, answers) VALUES ($1, $2, 1, 'tablet', $3, $4, now(), now(), now(), $5)`,
  [randomUUID(), surveyId, users.ama.memberId, status, { branch: status === 'complete' ? 1 : 2, sat: 1, rec: 0, ...answers }]);
  for (let i = 0; i < 30; i += 1) await add('complete', { branch: 1, sat: 5, rec: 10 });
  for (let i = 0; i < 29; i += 1) await add('complete', { branch: 2, sat: 4, rec: 7 });
  for (const status of ['screened_out', 'over_quota']) for (let i = 0; i < 5; i += 1) await add(status, {});

  await t.test('builders see scores for cuts of 30 or more, and only counts below', async () => {
    const response = await call('researcher', 'GET', `surveys/${surveyId}/dashboard?cut=branch`);
    assert.equal(response.status, 200);
    const { body } = response;
    assert.equal(body.version, 1);
    assert.equal(body.base, 59);
    assert.deepEqual(body.cuts.map(cut => cut.id), ['branch']);
    assert.deepEqual(body.cells[0].measures.csat, { n: 30, held: false, topTwo: 100, mean: 5 });
    assert.deepEqual(body.cells[1], { key: 2, label: 'Branch B', base: 29, held: true,
      measures: { csat: { n: 29, held: true }, loyalty: null, nps: { n: 29, held: true } } });
    assert.equal(body.total.measures.nps.score, 51);
    assert.equal((await call('admin', 'GET', `surveys/${surveyId}/dashboard`)).body.cells.length, 0);
  });

  await t.test('supervisors see the surveys they supervise; others and client viewers do not', async () => {
    assert.equal((await call('supervisor', 'GET', `surveys/${surveyId}/dashboard`)).body.base, 59);
    assert.equal((await call('otherSupervisor', 'GET', `surveys/${surveyId}/dashboard`)).status, 404);
    assert.equal((await call('ama', 'GET', `surveys/${surveyId}/dashboard`)).status, 403);
    assert.equal((await call('viewer', 'GET', `surveys/${surveyId}/dashboard`)).status, 403);
  });

  await t.test('a cut that is not a single-choice question is refused', async () => {
    assert.equal((await call('researcher', 'GET', `surveys/${surveyId}/dashboard?cut=sat`)).status, 400);
    assert.equal((await call('researcher', 'GET', `surveys/${surveyId}/dashboard?cut=nope`)).status, 400);
  });
});
