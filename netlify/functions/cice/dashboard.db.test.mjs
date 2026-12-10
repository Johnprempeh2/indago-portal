// Runs the CICE dashboard route against a real database with row-level security. Needs CICE_TEST_DATABASE_URL
// pointing at a DISPOSABLE database with migrations 0001 to 0020 applied: it empties schema cice first. Skipped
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

// A report download: its status and headers, and the body only when it is a file.
async function download(who, path) {
  const request = new Request(`https://example.test/api/cice/${path}`);
  const session = { user: { id: users[who].id, email: users[who].email } };
  const response = await withCiceMember(session, (client, member) => handleCice(request, client, member, path.split('?')[0], {}), pool);
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, type, name: response.headers.get('content-disposition'),
    bytes: type.startsWith('application/json') ? null : Buffer.from(await response.arrayBuffer()) };
}
const reportRows = async () => (await pool.query("SELECT a.actor, a.detail FROM cice.audit a WHERE a.action = 'report_download' ORDER BY a.id")).rows;

// Invented survey and answers only.
const definition = {
  schema: 1,
  questions: [
    { id: 'branch', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }] },
    { id: 'sat', type: 'csat', text: 'How satisfied were you?', scale: 'standard' },
    { id: 'rec', type: 'nps', text: 'How likely are you to recommend us?' },
    { id: 'why', type: 'comment', text: 'Why?' },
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
  [randomUUID(), surveyId, users.ama.memberId, status,
    { branch: status === 'complete' ? 1 : 2, sat: 1, rec: 0, why: 'Invented comment', ...answers }]);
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

  // A second client with its own viewer and survey, and a draft survey of the first client that viewers never see.
  const other = (await call('admin', 'POST', 'clients', { name: 'Other Test Bank' })).body;
  const otherViewer = await pool.query(`INSERT INTO cice.members(email, name, role, client_id) VALUES ('other@example.test',
    'Other viewer', 'client_viewer', $1) RETURNING id`, [other.id]);
  users.otherViewer = { id: 'user-other', email: 'other@example.test', memberId: otherViewer.rows[0].id };
  const otherSurvey = (await call('researcher', 'POST', 'surveys', { clientId: other.id, name: 'Other CSAT', service: 'Retail', wave: 'Wave 1' })).body;
  const otherVersion = (await call('researcher', 'PUT', `surveys/${otherSurvey.id}/draft`, { rowVersion: otherSurvey.rowVersion, definition })).body.rowVersion;
  await call('researcher', 'POST', `surveys/${otherSurvey.id}/launch`, { rowVersion: otherVersion });
  await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Draft only', service: 'Retail', wave: 'Wave 2' });

  await t.test('client viewers list only their own client\'s launched surveys', async () => {
    const response = await call('viewer', 'GET', 'client/surveys');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.map(item => [item.id, item.version, item.status]), [[surveyId, 1, 'live']]);
    assert.deepEqual(response.body[0].cuts.map(cut => cut.id), ['branch']);
    assert.equal(JSON.stringify(response.body).includes('definition'), false);
    assert.deepEqual((await call('otherViewer', 'GET', 'client/surveys')).body.map(item => item.id), [otherSurvey.id]);
    assert.equal((await call('researcher', 'GET', 'client/surveys')).status, 403);
  });

  await t.test('the client dashboard adds complementary holds, and every view is audited', async () => {
    const response = await call('viewer', 'GET', `client/surveys/${surveyId}/dashboard?cut=branch`);
    assert.equal(response.status, 200);
    assert.equal(response.body.base, 59);
    assert.deepEqual(response.body.cells.map(cell => [cell.base, cell.held]), [[30, true], [29, true]]);
    assert.equal(JSON.stringify(response.body.cells).includes('topTwo'), false);
    assert.equal(response.body.total.measures.nps.score, 51);
    assert.equal((await call('viewer', 'GET', `client/surveys/${surveyId}/dashboard`)).status, 200);
    assert.equal((await call('viewer', 'GET', `client/surveys/${surveyId}/dashboard?cut=why`)).status, 400);
    const changes = (await call('researcher', 'GET', `surveys/${surveyId}/changes`)).body;
    assert.deepEqual(changes.slice(0, 2).map(change => [change.who, change.what]),
      [['Test viewer', 'Viewed the client dashboard'], ['Test viewer', 'Viewed the client dashboard cut by branch']]);
  });

  await t.test('another client\'s viewer gets 404 and leaves no audit row; staff routes stay closed to viewers', async () => {
    const before = (await pool.query("SELECT count(*)::int AS n FROM cice.audit WHERE action = 'client_view'")).rows[0].n;
    assert.equal((await call('otherViewer', 'GET', `client/surveys/${surveyId}/dashboard`)).status, 404);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM cice.audit WHERE action = 'client_view'")).rows[0].n, before);
    for (const path of [`surveys/${surveyId}`, `surveys/${surveyId}/progress`, `surveys/${surveyId}/responses`, 'surveys']) {
      assert.equal((await call('viewer', 'GET', path)).status, 403, path);
    }
  });

  await t.test('in the database, viewers read no responses and the rating function never returns free text', async () => {
    const asViewer = (who, work) => withCiceMember({ user: { id: users[who].id, email: users[who].email } }, work, pool);
    const seen = await asViewer('viewer', async client => ({
      responses: (await client.query('SELECT count(*)::int AS n FROM cice.responses')).rows[0].n,
      surveys: (await client.query('SELECT count(*)::int AS n FROM cice.surveys')).rows[0].n,
      versions: (await client.query('SELECT count(*)::int AS n FROM cice.versions')).rows[0].n,
      ratings: (await client.query("SELECT r FROM cice.client_ratings($1, ARRAY['why', 'sat', 'branch']) AS r", [surveyId])).rows,
      other: (await client.query("SELECT r FROM cice.client_ratings($1, ARRAY['sat']) AS r", [otherSurvey.id])).rows.length,
    }));
    assert.deepEqual({ ...seen, ratings: seen.ratings.length }, { responses: 0, surveys: 0, versions: 0, ratings: 59, other: 0 });
    assert.deepEqual(Object.keys(seen.ratings[0].r).sort(), ['branch', 'sat']);
    const forged = await asViewer('viewer', client => client.query(`INSERT INTO cice.audit(actor, action, survey_id)
      VALUES (cice.me(), 'launch', $1)`, [surveyId]));
    assert.equal(forged.status, 403);
    const elsewhere = await asViewer('viewer', client => client.query(`INSERT INTO cice.audit(actor, action, survey_id)
      VALUES (cice.me(), 'client_view', $1)`, [otherSurvey.id]));
    assert.equal(elsewhere.status, 403);
  });

  await t.test('staff download the report as PowerPoint or PDF, and each download is audited', async () => {
    const pptx = await download('researcher', `surveys/${surveyId}/report?format=pptx`);
    assert.equal(pptx.status, 200);
    assert.equal(pptx.type, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    assert.equal(pptx.name, 'attachment; filename="branch-csat-wave-1-v1-report.pptx"');
    assert.equal(pptx.bytes.subarray(0, 2).toString(), 'PK');
    const pdf = await download('supervisor', `surveys/${surveyId}/report?format=pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    assert.deepEqual((await reportRows()).map(row => [row.actor, row.detail]),
      [[users.researcher.memberId, { format: 'pptx', version: 1 }], [users.supervisor.memberId, { format: 'pdf', version: 1 }]]);
    const changes = (await call('researcher', 'GET', `surveys/${surveyId}/changes`)).body;
    assert.deepEqual(changes[0], { at: changes[0].at, who: 'Test supervisor', what: 'Downloaded the PDF report of version 1' });
  });

  await t.test('other roles, another team\'s supervisor and a bad format get no report and leave no audit row', async () => {
    const before = (await reportRows()).length;
    assert.equal((await download('otherSupervisor', `surveys/${surveyId}/report?format=pdf`)).status, 404);
    assert.equal((await download('ama', `surveys/${surveyId}/report?format=pdf`)).status, 403);
    assert.equal((await download('viewer', `surveys/${surveyId}/report?format=pdf`)).status, 403);
    assert.equal((await download('researcher', `surveys/${surveyId}/report?format=xlsx`)).status, 400);
    assert.equal((await reportRows()).length, before);
  });

  const auditRows = async action => (await pool.query('SELECT a.actor, a.detail FROM cice.audit a WHERE a.action = $1 ORDER BY a.id',
    [action])).rows;

  await t.test('before sign-off, client viewers see report: null and get 409 for the file, with no audit row', async () => {
    const before = (await reportRows()).length;
    assert.equal((await call('viewer', 'GET', 'client/surveys')).body[0].report, null);
    const refused = await call('viewer', 'GET', `client/surveys/${surveyId}/report?format=pdf`);
    assert.deepEqual([refused.status, refused.body.code], [409, 'not_signed_off']);
    assert.equal((await download('otherViewer', `client/surveys/${surveyId}/report?format=pdf`)).status, 404);
    assert.equal((await reportRows()).length, before);
    assert.deepEqual((await call('supervisor', 'GET', `surveys/${surveyId}/report/status`)).body, { signedOff: null, latestVersion: 1 });
  });

  await t.test('only admins and researchers sign off, only the newest version, and it is audited', async () => {
    for (const who of ['supervisor', 'ama', 'viewer']) {
      assert.equal((await call(who, 'POST', `surveys/${surveyId}/report/sign-off`, { version: 1 })).status, 403, who);
    }
    assert.equal((await call('otherSupervisor', 'GET', `surveys/${surveyId}/report/status`)).status, 404);
    assert.equal((await call('researcher', 'POST', `surveys/${surveyId}/report/sign-off`, {})).status, 400);
    const stale = await call('researcher', 'POST', `surveys/${surveyId}/report/sign-off`, { version: 2 });
    assert.deepEqual([stale.status, stale.body.code, stale.body.latestVersion], [409, 'stale', 1]);
    assert.equal((await auditRows('report_sign_off')).length, 0);

    const signed = await call('researcher', 'POST', `surveys/${surveyId}/report/sign-off`, { version: 1 });
    assert.equal(signed.status, 200);
    assert.deepEqual({ ...signed.body.signedOff, at: typeof signed.body.signedOff.at },
      { version: 1, by: 'Test researcher', at: 'string', base: 59 });
    assert.deepEqual((await call('admin', 'GET', `surveys/${surveyId}/report/status`)).body, signed.body);
    const supervised = (await call('supervisor', 'GET', `surveys/${surveyId}/report/status`)).body;
    assert.deepEqual([supervised.signedOff.version, supervised.signedOff.by], [1, null]);
    assert.deepEqual((await auditRows('report_sign_off')).map(row => [row.actor, row.detail]),
      [[users.researcher.memberId, { version: 1, base: 59 }]]);
    const changes = (await call('researcher', 'GET', `surveys/${surveyId}/changes`)).body;
    assert.equal(changes[0].what, 'Signed off the report of version 1 (59 responses)');
  });

  await t.test('client viewers then download the signed report as signed, with complementary holds, audited', async () => {
    const list = (await call('viewer', 'GET', 'client/surveys')).body;
    assert.equal(list[0].report.version, 1);
    assert.equal(typeof list[0].report.signedAt, 'string');
    assert.equal(JSON.stringify(list).includes('Test researcher'), false);
    // A response that arrives after sign-off is in the staff report but not in the signed one.
    await add('complete', { branch: 1, sat: 5, rec: 10 });
    const before = (await reportRows()).length;
    const pdf = await download('viewer', `client/surveys/${surveyId}/report?format=pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    const pptx = await download('viewer', `client/surveys/${surveyId}/report?format=pptx`);
    assert.equal(pptx.status, 200);
    assert.equal(pptx.name, 'attachment; filename="branch-csat-wave-1-v1-report.pptx"');
    // Branch A had 30 and Branch B 29 when signed: both are held for clients, so no branch score is in the file.
    const { unzipSync } = await import('./report.test-helpers.mjs');
    const chart = unzipSync(pptx.bytes)['ppt/charts/chart2.xml'].toString();
    assert.match(chart, /Branch A \(n=30\), held/);
    assert.doesNotMatch(chart, /<c:v>-?\d+<\/c:v>/);
    const staff = unzipSync((await download('researcher', `surveys/${surveyId}/report?format=pptx`)).bytes)['ppt/charts/chart2.xml'].toString();
    assert.match(staff, /Branch A \(n=31\)/);
    assert.equal((await download('otherViewer', `client/surveys/${surveyId}/report?format=pdf`)).status, 404);
    const rows = await reportRows();
    assert.deepEqual(rows.slice(before).map(row => [row.actor, row.detail]),
      [[users.viewer.memberId, { format: 'pdf', version: 1 }], [users.viewer.memberId, { format: 'pptx', version: 1 }],
        [users.researcher.memberId, { format: 'pptx', version: 1 }]]);
  });

  await t.test('in the database, viewers read no sign-off rows and see only their own client\'s signed reports', async () => {
    const as = (who, work) => withCiceMember({ user: { id: users[who].id, email: users[who].email } }, work, pool);
    const seen = await as('viewer', async client => ({
      table: (await client.query('SELECT count(*)::int AS n FROM cice.report_sign_offs')).rows[0].n,
      reports: (await client.query('SELECT survey_id FROM cice.client_reports()')).rows.map(row => row.survey_id),
    }));
    assert.deepEqual(seen, { table: 0, reports: [surveyId] });
    assert.equal((await as('otherViewer', async client => (await client.query('SELECT * FROM cice.client_reports()')).rows.length)), 0);
    assert.equal((await as('researcher', async client => (await client.query('SELECT * FROM cice.client_reports()')).rows.length)), 0);
    const forged = await as('supervisor', client => client.query(`INSERT INTO cice.report_sign_offs(survey_id, version, model, signed_by)
      VALUES ($1, 1, '{}', cice.me())`, [otherSurvey.id]));
    assert.equal(forged.status, 403);
  });

  await t.test('withdrawing takes the report away from client viewers again, and is audited', async () => {
    assert.equal((await call('supervisor', 'DELETE', `surveys/${surveyId}/report/sign-off`)).status, 403);
    const withdrawn = await call('admin', 'DELETE', `surveys/${surveyId}/report/sign-off`);
    assert.deepEqual([withdrawn.status, withdrawn.body.signedOff], [200, null]);
    assert.equal((await call('admin', 'DELETE', `surveys/${surveyId}/report/sign-off`)).status, 404);
    assert.equal((await call('viewer', 'GET', 'client/surveys')).body[0].report, null);
    assert.equal((await call('viewer', 'GET', `client/surveys/${surveyId}/report?format=pdf`)).status, 409);
    assert.deepEqual((await auditRows('report_withdraw')).map(row => [row.actor, row.detail]), [[users.admin.memberId, { version: 1 }]]);
    const changes = (await call('researcher', 'GET', `surveys/${surveyId}/changes`)).body;
    assert.equal(changes[0].what, 'Withdrew the sign-off of the report of version 1');
    // Signed again, and a closed survey can still be signed off.
    const survey = (await call('researcher', 'GET', `surveys/${surveyId}`)).body;
    assert.equal((await call('researcher', 'PATCH', `surveys/${surveyId}`, { rowVersion: survey.rowVersion, status: 'closed' })).status, 200);
    const again = await call('admin', 'POST', `surveys/${surveyId}/report/sign-off`, { version: 1 });
    assert.deepEqual([again.status, again.body.signedOff.by, again.body.signedOff.base], [200, 'Test admin', 60]);
  });

  await t.test('the audit policy lets viewers and supervisors write report rows only for surveys they can see', async () => {
    const as = (who, work) => withCiceMember({ user: { id: users[who].id, email: users[who].email } }, work, pool);
    const insert = (who, id) => as(who, client => client.query(`INSERT INTO cice.audit(actor, action, survey_id)
      VALUES (cice.me(), 'report_download', $1)`, [id]));
    assert.equal((await insert('otherViewer', surveyId)).status, 403);
    assert.equal((await insert('otherSupervisor', surveyId)).status, 403);
    assert.equal((await insert('ama', surveyId)).status, 403);
    assert.equal((await as('viewer', client => client.query(`INSERT INTO cice.audit(actor, action, survey_id)
      VALUES ($1, 'report_download', $2)`, [users.researcher.memberId, surveyId]))).status, 403);
    assert.equal((await insert('viewer', surveyId)).rowCount, 1);
  });

  await t.test('inside a loop, the rating function keeps only the rating and cut keys of each pass', async () => {
    const looped = {
      schema: 1,
      questions: [
        { id: 'sectors', type: 'multi', text: 'Which sectors do you use?', choices: [{ code: 1, label: 'Banking' }, { code: 2, label: 'Insurance' }] },
        { id: 'company', type: 'single', text: 'Which company?', choices: [{ code: 1, label: 'Company One' }, { code: 2, label: 'Company Two' }] },
        { id: 'sat', type: 'csat', text: 'How satisfied are you?', scale: 'standard' },
        { id: 'note', type: 'comment', text: 'Anything to add?' },
      ],
      loops: [{ id: 'L1', label: 'Each sector', over: 'sectors', questions: ['company', 'sat', 'note'] }],
      rules: [], quotas: [],
      consent: { text: 'Invented consent text for tests.', gps: false },
    };
    const created = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Sectors', service: 'Retail', wave: 'Wave 1' })).body;
    const version = (await call('researcher', 'PUT', `surveys/${created.id}/draft`, { rowVersion: created.rowVersion, definition: looped })).body.rowVersion;
    assert.equal((await call('researcher', 'POST', `surveys/${created.id}/launch`, { rowVersion: version })).status, 200);
    await pool.query(`INSERT INTO cice.responses(id, survey_id, version, channel, interviewer_id, status, consent_at, started_at,
      ended_at, answers) VALUES ($1, $2, 1, 'tablet', $3, 'complete', now(), now(), now(), $4)`,
    [randomUUID(), created.id, users.ama.memberId, { sectors: [1, 2], L1: { 1: { company: 1, sat: 5, note: 'Invented' }, 2: { company: 2, sat: 2, note: 'Invented' } } }]);
    const rows = await withCiceMember({ user: { id: users.viewer.id, email: users.viewer.email } }, async client =>
      (await client.query("SELECT r FROM cice.client_ratings($1, ARRAY['L1', 'sat', 'note', 'sectors']) AS r", [created.id])).rows, pool);
    assert.deepEqual(rows.map(row => row.r), [{ L1: { 1: { sat: 5 }, 2: { sat: 2 } } }]);
    const dashboard = await call('viewer', 'GET', `client/surveys/${created.id}/dashboard?cut=L1`);
    assert.equal(dashboard.status, 200);
    assert.deepEqual([dashboard.body.unit, dashboard.body.base], ['iteration', 2]);
  });
});
