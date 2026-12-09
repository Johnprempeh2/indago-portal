// Runs the CICE routes against a real database with row-level security. Needs CICE_TEST_DATABASE_URL pointing at a
// DISPOSABLE database with migrations 0001 to 0015 applied: it empties schema cice first. Skipped without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const url = process.env.CICE_TEST_DATABASE_URL;
const skip = !url && 'CICE_TEST_DATABASE_URL is not set';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { withCiceMember } = await import('../cice.mjs');
const { handleCice } = await import('./api.mjs');

let pool;
const invites = [];
const users = {};
const deps = { sendInvite: async email => { invites.push(email); return true; } };

async function call(who, method, path, body) {
  const request = new Request(`https://example.test/api/cice/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const session = { user: { id: users[who].id, email: users[who].email } };
  const response = await withCiceMember(session, (client, member) => handleCice(request, client, member, path.split('?')[0], deps), pool);
  return { status: response.status, body: await response.json() };
}

const definition = (extra = {}) => ({
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }] },
    { id: 'q2', type: 'nps', text: 'How likely are you to recommend us?' },
  ],
  rules: [], quotas: [], loops: [],
  consent: { text: 'Invented consent text for tests.', gps: false },
  ...extra,
});

test('CICE routes against Postgres', { skip }, async t => {
  pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  await pool.query('TRUNCATE cice.audit, cice.versions, cice.team, cice.surveys, cice.members, cice.clients CASCADE');
  const admin = await pool.query(`INSERT INTO cice.members(email, name, role) VALUES ('admin@example.test', 'Ama Admin', 'admin')
    RETURNING id`);
  users.admin = { id: 'user-admin', email: 'admin@example.test', memberId: admin.rows[0].id };
  users.stranger = { id: 'user-stranger', email: 'stranger@example.test' };

  await t.test('first sign-in binds the invitation and /me answers', async () => {
    const me = await call('admin', 'GET', 'me');
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, { userId: 'user-admin', memberId: users.admin.memberId, name: 'Ama Admin',
      email: 'admin@example.test', memberships: [{ role: 'admin', clientId: null }] });
    const stranger = await call('stranger', 'GET', 'me');
    assert.equal(stranger.status, 403);
    assert.equal(stranger.body.code, 'forbidden');
  });

  let bank, insurer;
  await t.test('admin adds clients; a duplicate name is refused', async () => {
    bank = (await call('admin', 'POST', 'clients', { name: 'Test Bank', accent: '#123456' })).body;
    insurer = (await call('admin', 'POST', 'clients', { name: 'Test Insurer' })).body;
    assert.deepEqual(bank.brand, { logoUrl: null, accent: '#123456' });
    assert.equal((await call('admin', 'POST', 'clients', { name: 'test bank' })).body.code, 'exists');
  });

  await t.test('admin invites members, after commit, and others cannot', async () => {
    for (const [key, role] of [['researcher', 'researcher'], ['supervisor', 'supervisor'], ['interviewer', 'interviewer'],
      ['interviewer2', 'interviewer']]) {
      const email = `${key}@example.test`;
      const res = await call('admin', 'POST', 'members', { email: email.toUpperCase(), name: `Test ${key}`, role });
      assert.equal(res.status, 201);
      assert.equal(res.body.email, email);
      assert.equal(res.body.inviteSent, true);
      users[key] = { id: `user-${key}`, email, memberId: res.body.id };
    }
    const viewer = await call('admin', 'POST', 'members', { email: 'viewer@example.test', name: 'Test viewer', role: 'client_viewer', clientId: bank.id });
    users.viewer = { id: 'user-viewer', email: 'viewer@example.test', memberId: viewer.body.id };
    assert.deepEqual(invites, ['researcher@example.test', 'supervisor@example.test', 'interviewer@example.test',
      'interviewer2@example.test', 'viewer@example.test']);
    assert.equal((await call('admin', 'POST', 'members', { email: 'x@example.test', name: 'X', role: 'client_viewer' })).status, 400);
    assert.equal((await call('admin', 'POST', 'members', { email: 'researcher@example.test', name: 'R', role: 'admin' })).body.code, 'exists');
    assert.equal((await call('researcher', 'POST', 'members', { email: 'y@example.test', name: 'Y', role: 'admin' })).status, 403);
    assert.equal((await call('researcher', 'GET', 'members')).status, 403);
    const list = await call('admin', 'GET', 'members');
    assert.equal(list.body.length, 6);
    assert.ok(list.body.find(m => m.email === 'researcher@example.test').signedInAt, 'researcher signed in during the call above');
  });

  await t.test('a client viewer sees only their own client and no surveys', async () => {
    const clients = await call('viewer', 'GET', 'clients');
    assert.deepEqual(clients.body.map(c => c.name), ['Test Bank']);
    assert.equal((await call('viewer', 'GET', 'surveys')).status, 403);
  });

  let survey;
  await t.test('researcher creates a survey with an empty draft', async () => {
    const res = await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1',
      target: 400, closes: '2027-01-31' });
    assert.equal(res.status, 201);
    survey = res.body;
    assert.equal(survey.status, 'draft');
    assert.equal(survey.closes, '2027-01-31');
    assert.equal(survey.owner, 'Test researcher');
    assert.equal(survey.currentVersion, null);
    const full = await call('researcher', 'GET', `surveys/${survey.id}`);
    assert.deepEqual(full.body.draft.definition.questions, []);
    assert.deepEqual(full.body.versions, []);
    assert.equal((await call('supervisor', 'POST', 'surveys', { clientId: bank.id, name: 'N', service: 'S', wave: 'W' })).status, 403);
    assert.equal((await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'N', service: 'S', wave: 'W', closes: '2027-02-30' })).status, 400);
  });

  await t.test('draft saves check rowVersion; launch refuses an invalid draft', async () => {
    const saved = await call('researcher', 'PUT', `surveys/${survey.id}/draft`, {
      rowVersion: survey.rowVersion, definition: definition({ consent: { text: '', gps: false } }) });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.rowVersion, survey.rowVersion + 1);
    const late = await call('admin', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: survey.rowVersion, definition: definition() });
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'stale');
    const refused = await call('researcher', 'POST', `surveys/${survey.id}/launch`, { rowVersion: saved.body.rowVersion });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'invalid_definition');
    assert.ok(refused.body.problems.some(p => p.path === 'consent.text'));
    const fixed = await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: saved.body.rowVersion, definition: definition() });
    survey.rowVersion = fixed.body.rowVersion;
    assert.equal((await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: 1, definition: { questions: [] } })).status, 400);
  });

  await t.test('launch locks version 1; relaunch checks the locked version', async () => {
    const launched = await call('researcher', 'POST', `surveys/${survey.id}/launch`, { rowVersion: survey.rowVersion });
    assert.equal(launched.status, 200);
    assert.equal(launched.body.version, 1);
    assert.match(launched.body.hash, /^[0-9a-f]{64}$/);
    survey.rowVersion = launched.body.rowVersion;
    const v1 = await call('supervisor', 'GET', `surveys/${survey.id}/versions/1`);
    assert.equal(v1.status, 404, 'a supervisor off the team cannot see the survey');
    const own = await call('researcher', 'GET', `surveys/${survey.id}/versions/1`);
    assert.equal(own.body.definition.questions.length, 2);
    assert.equal((await call('researcher', 'GET', `surveys/${survey.id}/versions/2`)).status, 404);

    // Removing a locked question is refused; adding one is fine and makes version 2.
    const removed = definition();
    removed.questions.pop();
    let res = await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: survey.rowVersion, definition: removed });
    res = await call('researcher', 'POST', `surveys/${survey.id}/launch`, { rowVersion: res.body.rowVersion });
    assert.equal(res.status, 422);
    const added = definition();
    added.questions.push({ id: 'q3', type: 'comment', text: 'Anything else?' });
    const draftRow = (await call('researcher', 'GET', `surveys/${survey.id}`)).body.rowVersion;
    res = await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: draftRow, definition: added });
    res = await call('researcher', 'POST', `surveys/${survey.id}/launch`, { rowVersion: res.body.rowVersion });
    assert.equal(res.body.version, 2);
    survey.rowVersion = res.body.rowVersion;
    const full = await call('researcher', 'GET', `surveys/${survey.id}`);
    assert.equal(full.body.status, 'live');
    assert.equal(full.body.currentVersion, 2);
    assert.deepEqual(full.body.versions.map(v => [v.number, v.lockedBy]), [[1, 'Test researcher'], [2, 'Test researcher']]);
  });

  await t.test('team: only matching active roles; team members then see the survey', async () => {
    const wrong = await call('researcher', 'PUT', `surveys/${survey.id}/team`, { interviewers: [users.supervisor.memberId], supervisors: [] });
    assert.equal(wrong.status, 400);
    const team = await call('researcher', 'PUT', `surveys/${survey.id}/team`, {
      interviewers: [users.interviewer.memberId], supervisors: [users.supervisor.memberId] });
    assert.equal(team.status, 200);
    assert.deepEqual(team.body.interviewers.map(m => m.email), ['interviewer@example.test']);
    const seen = await call('supervisor', 'GET', 'surveys');
    assert.deepEqual(seen.body.map(s => s.id), [survey.id]);
    assert.equal((await call('supervisor', 'GET', `surveys/${survey.id}/versions/2`)).status, 200);
    assert.equal((await call('supervisor', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: 1, definition: definition() })).status, 403);
    assert.equal((await call('supervisor', 'GET', `surveys/${survey.id}/team`)).status, 403);
    assert.equal((await call('interviewer', 'GET', 'surveys')).status, 403, 'interviewers use field/assignments (PR 4)');
  });

  await t.test('row-level security holds even if a route forgets a check', async () => {
    assert.equal((await call('interviewer2', 'GET', 'me')).status, 200);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE cice_app');
      await client.query("SELECT set_config('cice.user_id', 'user-interviewer2', true)");
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.surveys')).rows[0].n, 0, 'off-team interviewer');
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.versions')).rows[0].n, 0);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.members')).rows[0].n, 1, 'only their own row');
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.audit')).rows[0].n, 0);
      await assert.rejects(client.query(`UPDATE cice.surveys SET status = 'closed'`).then(r => {
        if (r.rowCount === 0) throw Object.assign(new Error('no rows'), { code: 'none' });
      }), err => err.code === 'none');
      await client.query('SAVEPOINT s');
      await assert.rejects(client.query(`INSERT INTO cice.clients(name) VALUES ('Sneaky')`), { code: '42501' });
      await client.query('ROLLBACK TO s');
      await client.query("SELECT set_config('cice.user_id', 'user-researcher', true)");
      await assert.rejects(client.query('DELETE FROM cice.versions'), { code: '42501' });
      await client.query('ROLLBACK TO s');
      // ROLLBACK TO also undoes set_config, so set the researcher again.
      await client.query("SELECT set_config('cice.user_id', 'user-researcher', true)");
      const promoted = await client.query(`UPDATE cice.members SET role = 'admin' WHERE email = 'researcher@example.test'`);
      assert.equal(promoted.rowCount, 0, 'a researcher cannot promote themselves');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // Even the table owner cannot change a locked version.
    await assert.rejects(pool.query(`UPDATE cice.versions SET hash = repeat('0', 64)`), { code: '23514' });
  });

  await t.test('a switched-off member is nobody; admins cannot switch themselves off', async () => {
    assert.equal((await call('admin', 'PATCH', `members/${users.admin.memberId}`, { active: false })).status, 400);
    const off = await call('admin', 'PATCH', `members/${users.interviewer2.memberId}`, { active: false });
    assert.equal(off.body.active, false);
    assert.equal((await call('interviewer2', 'GET', 'me')).status, 403);
    const moved = await call('admin', 'PATCH', `members/${users.viewer.memberId}`, { clientId: insurer.id });
    assert.equal(moved.body.clientId, insurer.id);
    assert.equal((await call('admin', 'PATCH', `members/${users.researcher.memberId}`, { clientId: bank.id })).status, 400);
  });

  await t.test('settings, close, and a new wave from a chosen version', async () => {
    let res = await call('researcher', 'PATCH', `surveys/${survey.id}`, { rowVersion: survey.rowVersion, target: 500, closes: null });
    assert.equal(res.status, 200);
    survey.rowVersion = res.body.rowVersion;
    assert.equal((await call('researcher', 'PATCH', `surveys/${survey.id}`, { rowVersion: survey.rowVersion, status: 'live' })).status, 400);
    res = await call('researcher', 'PATCH', `surveys/${survey.id}`, { rowVersion: survey.rowVersion, status: 'closed' });
    assert.equal(res.status, 200);
    const again = await call('researcher', 'PUT', `surveys/${survey.id}/draft`, { rowVersion: res.body.rowVersion, definition: definition() });
    assert.equal(again.body.code, 'survey_closed');

    assert.equal((await call('researcher', 'POST', `surveys/${survey.id}/waves`, { name: 'Branch CSAT', wave: 'Wave 2', fromVersion: 3 })).status, 400);
    const wave = await call('researcher', 'POST', `surveys/${survey.id}/waves`, { name: 'Branch CSAT', wave: 'Wave 2', fromVersion: 1 });
    assert.equal(wave.status, 201);
    assert.equal(wave.body.previousSurveyId, survey.id);
    assert.equal(wave.body.status, 'draft');
    assert.equal(wave.body.service, 'Retail');
    const copy = await call('researcher', 'GET', `surveys/${wave.body.id}`);
    assert.deepEqual(copy.body.draft.definition.questions.map(q => q.id), ['q1', 'q2']);

    const changes = await call('admin', 'GET', `surveys/${survey.id}/changes`);
    assert.deepEqual(changes.body.map(c => c.what).slice(0, 4), ['Closed the survey', 'Set the target to 500; Set the closing date to none',
      'Set the team: 1 interviewer, 1 supervisor', 'Launched and locked version 2']);
    assert.equal(changes.body.at(-1).what, 'Created the survey');
    assert.equal(changes.body.at(-1).who, 'Test researcher');
    assert.equal((await call('admin', 'GET', `surveys/${wave.body.id}/changes`)).body[0].what, 'Started this wave from version 1 of the previous wave');
    assert.equal((await call('supervisor', 'GET', `surveys/${survey.id}/changes`)).status, 403);
  });

  await t.test('ids outside your reach are 404, not 403', async () => {
    const other = await call('researcher', 'POST', 'surveys', { clientId: insurer.id, name: 'Claims', service: 'Claims', wave: 'Wave 1' });
    assert.equal((await call('supervisor', 'GET', `surveys/${other.body.id}`)).status, 404);
    assert.equal((await call('researcher', 'GET', 'surveys/00000000-0000-4000-8000-000000000000')).status, 404);
    const filtered = await call('researcher', 'GET', `surveys?clientId=${insurer.id}`);
    assert.deepEqual(filtered.body.map(s => s.name), ['Claims']);
  });
});
