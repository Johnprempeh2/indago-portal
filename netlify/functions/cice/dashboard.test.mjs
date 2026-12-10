import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN_BASE, summarise } from './dashboard.mjs';
import { handleCice } from './api.mjs';
import { reportingOf, validate } from '../../../src/cice/logic.mjs';

// Invented survey and answers only.
const branchSurvey = {
  schema: 1,
  questions: [
    { id: 'branch', type: 'single', text: 'Which branch did you visit?', choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }] },
    { id: 'region', type: 'dropdown', text: 'Region', choices: [{ code: 1, label: 'North' }, { code: 2, label: 'South' }] },
    { id: 'sat', type: 'csat', text: 'How satisfied were you?', scale: 'standard' },
    { id: 'stay', type: 'loyalty', text: 'How likely are you to stay?', scale: 'standard' },
    { id: 'rec', type: 'nps', text: 'How likely are you to recommend us?' },
    { id: 'why', type: 'comment', text: 'Why?' },
  ],
  rules: [], quotas: [], loops: [],
  consent: { text: 'Invented consent text.', gps: false },
};

const many = (count, answers) => Array.from({ length: count }, () => ({ ...answers }));

test('a cut under 30 ratings is held: its count is shown, its scores never are', () => {
  const rows = [...many(MIN_BASE, { branch: 1, sat: 5, stay: 4, rec: 10 }), ...many(MIN_BASE - 1, { branch: 2, sat: 1, stay: 1, rec: 0 })];
  const out = summarise(branchSurvey, rows, 'branch');
  assert.equal(out.minBase, 30);
  assert.equal(out.base, 59);
  const [a, b] = out.cells;
  assert.deepEqual({ key: a.key, label: a.label, base: a.base, held: a.held }, { key: 1, label: 'Branch A', base: 30, held: false });
  assert.deepEqual(a.measures.csat, { n: 30, held: false, topTwo: 100, mean: 5 });
  assert.deepEqual(a.measures.loyalty, { n: 30, held: false, topTwo: 100 });
  assert.deepEqual(a.measures.nps, { n: 30, held: false, score: 100, promoters: 100, passives: 0, detractors: 0 });
  assert.deepEqual(b, { key: 2, label: 'Branch B', base: 29, held: true, measures: {
    csat: { n: 29, held: true }, loyalty: { n: 29, held: true }, nps: { n: 29, held: true } } });
  assert.equal(JSON.stringify(b).includes('topTwo'), false);
  assert.equal(out.total.held, false);
});

test('scores follow the demo: CSAT top two and mean, loyalty top two, NPS promoters minus detractors', () => {
  const rows = [
    ...many(10, { sat: 5, stay: 5, rec: 9 }), ...many(10, { sat: 4, stay: 3, rec: 7 }), ...many(20, { sat: 2, stay: 1, rec: 3 }),
  ];
  const { total } = summarise(branchSurvey, rows);
  assert.equal(total.base, 40);
  assert.deepEqual(total.measures.csat, { n: 40, held: false, topTwo: 50, mean: 3.25 });
  assert.deepEqual(total.measures.loyalty, { n: 40, held: false, topTwo: 25 });
  assert.deepEqual(total.measures.nps, { n: 40, held: false, score: -25, promoters: 25, passives: 25, detractors: 50 });
});

test('each measure is held on its own count too, and answers off the scale are not counted', () => {
  const rows = [...many(30, { sat: 4 }), ...many(5, { sat: 4, rec: 10 }), { sat: 9, rec: 11 }, { sat: '5' }];
  const { total } = summarise(branchSurvey, rows);
  assert.equal(total.base, 35);
  assert.equal(total.held, false);
  assert.deepEqual(total.measures.nps, { n: 5, held: true });
  assert.equal(total.measures.csat.n, 35);
});

test('a cut lists every choice, empty ones held at 0, and answers with no cut value count only in the total', () => {
  const rows = many(31, { sat: 5 });
  const out = summarise(branchSurvey, rows, 'region');
  assert.deepEqual(out.cells.map(cell => [cell.label, cell.base, cell.held]), [['North', 0, true], ['South', 0, true]]);
  assert.equal(out.total.base, 31);
});

test('measures in a loop count one rating per iteration, and the loop is a cut', () => {
  const def = {
    schema: 1,
    questions: [
      { id: 'sectors', type: 'multi', text: 'Which sectors do you use?', choices: [{ code: 1, label: 'Banking' }, { code: 2, label: 'Insurance' }] },
      { id: 'company', type: 'single', text: 'Which company?', choices: [{ code: 1, label: 'Company One' }, { code: 2, label: 'Company Two' }] },
      { id: 'sat', type: 'csat', text: 'How satisfied are you with {{company}}?' },
      { id: 'rec', type: 'nps', text: 'Would you recommend {{company}}?' },
      { id: 'age', type: 'single', text: 'Age', choices: [{ code: 1, label: 'Under 40' }, { code: 2, label: '40 and over' }] },
    ],
    loops: [{ id: 'L1', label: 'Each sector', over: 'sectors', questions: ['company', 'sat', 'rec'] }],
    rules: [], quotas: [],
    consent: { text: 'Invented consent text.', gps: false },
  };
  assert.deepEqual(validate(def).filter(problem => problem.severity === 'error'), []);
  const reporting = reportingOf(def);
  assert.equal(reporting.loop, 'L1');
  assert.deepEqual(reporting.cuts.map(cut => cut.id), ['L1', 'company', 'age']);
  const rows = many(30, { sectors: [1, 2], age: 1, L1: { 1: { company: 1, sat: 5, rec: 10 }, 2: { company: 2, sat: 1, rec: 0 } } });
  const bySector = summarise(def, rows, 'L1');
  assert.equal(bySector.unit, 'iteration');
  assert.equal(bySector.base, 60);
  assert.deepEqual(bySector.cells.map(cell => [cell.label, cell.base, cell.measures.nps.score]), [['Banking', 30, 100], ['Insurance', 30, -100]]);
  assert.deepEqual(summarise(def, rows, 'age').cells.map(cell => cell.base), [60, 0]);
  assert.deepEqual(summarise(def, rows, 'company').cells.map(cell => cell.measures.csat.topTwo), [100, 0]);
  assert.equal(bySector.measures.loyalty, null);
  assert.equal(bySector.total.measures.loyalty, null);
});

test('reporting names the measure questions; without it a measure uses the only question of its type', () => {
  assert.deepEqual(reportingOf(branchSurvey).measures, { csat: 'sat', loyalty: 'stay', nps: 'rec' });
  const two = { ...branchSurvey, questions: [...branchSurvey.questions, { id: 'sat2', type: 'csat', text: 'And the app?' }] };
  assert.equal(reportingOf(two).measures.csat, null);
  assert.equal(reportingOf({ ...two, reporting: { csat: 'sat2' } }).measures.csat, 'sat2');
  assert.deepEqual(validate({ ...two, reporting: { csat: 'sat2' } }).filter(problem => problem.path.startsWith('reporting')), []);
  const paths = def => validate(def).filter(problem => problem.path.startsWith('reporting')).map(problem => problem.path);
  assert.deepEqual(paths({ ...two, reporting: { csat: 'rec', effort: 'sat' } }), ['reporting.csat', 'reporting.effort']);
  assert.deepEqual(paths({ ...two, reporting: 'sat' }), ['reporting']);
});

test('client viewers and interviewers are refused the staff dashboard before SQL; a bad cut is 400', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const path = `surveys/${id}/dashboard`;
  const member = role => ({ id: '11111111-1111-4111-8111-111111111111', user_id: 'u1', email: 'a@example.test', name: 'A', role, client_id: null });
  const noDatabase = { query() { throw Error('database should not be reached'); } };
  for (const role of ['interviewer', 'client_viewer']) {
    const response = await handleCice(new Request(`https://example.test/api/cice/${path}`), noDatabase, member(role), path);
    assert.equal(response.status, 403, role);
  }
  const database = { async query() { return { rows: [{ id, definition: branchSurvey, version: 1 }] }; } };
  const response = await handleCice(new Request(`https://example.test/api/cice/${path}?cut=why`), database, member('admin'), path);
  assert.equal(response.status, 400);
});

test('complementary holds: with one held group, the smallest shown cell is held too, so the total cannot give it away', () => {
  const rows = [...many(40, { branch: 1, sat: 5, rec: 10 }), ...many(29, { branch: 2, sat: 1, rec: 0 })];
  const staff = summarise(branchSurvey, rows, 'branch');
  assert.deepEqual(staff.cells.map(cell => cell.held), [false, true]);
  const client = summarise(branchSurvey, rows, 'branch', { complementary: true });
  assert.deepEqual(client.cells.map(cell => [cell.base, cell.held]), [[40, true], [29, true]]);
  assert.equal(JSON.stringify(client.cells).includes('topTwo'), false);
  assert.equal(client.total.measures.csat.topTwo, 58);

  // Two held groups already hide each other; nothing more is held.
  const three = { ...branchSurvey, questions: [{ ...branchSurvey.questions[0], choices: [...branchSurvey.questions[0].choices,
    { code: 3, label: 'Branch C' }] }, ...branchSurvey.questions.slice(1)] };
  const spread = [...rows, ...many(10, { branch: 3, sat: 3, rec: 5 })];
  assert.deepEqual(summarise(three, spread, 'branch', { complementary: true }).cells.map(cell => cell.held), [false, true, true]);
});

test('complementary holds count answers with no cut value as a hidden group, and work per measure', () => {
  // 31 with no branch answer: two hidden groups (Branch B and the unanswered), so Branch A stays shown.
  const rows = [...many(40, { branch: 1, sat: 5, rec: 10 }), ...many(10, { branch: 2, sat: 1 }), ...many(31, { sat: 4 })];
  assert.deepEqual(summarise(branchSurvey, rows, 'branch', { complementary: true }).cells.map(cell => cell.held), [false, true]);
  // Only the unanswered group is hidden, and it is under 30: the smallest cell is held.
  const unanswered = [...many(40, { branch: 1, sat: 5 }), ...many(35, { branch: 2, sat: 1 }), ...many(5, { sat: 4 })];
  assert.deepEqual(summarise(branchSurvey, unanswered, 'branch', { complementary: true }).cells.map(cell => cell.held), [false, true]);
  // Both cells shown, but NPS has 31 and 12 ratings: NPS is held in both, CSAT is not.
  const nps = [...many(31, { branch: 1, sat: 5, rec: 10 }), ...many(19, { branch: 1, sat: 5 }), ...many(12, { branch: 2, sat: 4, rec: 3 }),
    ...many(18, { branch: 2, sat: 4 })];
  const out = summarise(branchSurvey, nps, 'branch', { complementary: true });
  assert.deepEqual(out.cells.map(cell => [cell.held, cell.measures.csat.held, cell.measures.nps.held]), [[false, false, true], [false, false, true]]);
  assert.deepEqual(out.cells[0].measures.nps, { n: 31, held: true });
});

test('client routes are for client viewers only, and refused before SQL for anyone else', async () => {
  const member = role => ({ id: '11111111-1111-4111-8111-111111111111', user_id: 'u1', email: 'a@example.test', name: 'A', role, client_id: null });
  const noDatabase = { query() { throw Error('database should not be reached'); } };
  for (const role of ['admin', 'researcher', 'supervisor', 'interviewer']) {
    const response = await handleCice(new Request('https://example.test/api/cice/client/surveys'), noDatabase, member(role), 'client/surveys');
    assert.equal(response.status, 403, role);
  }
  const viewer = member('client_viewer');
  for (const path of ['client/surveys/not-a-uuid/dashboard', 'client', 'client/members']) {
    assert.equal((await handleCice(new Request(`https://example.test/api/cice/${path}`), noDatabase, viewer, path)).status, 404, path);
  }
  const post = new Request('https://example.test/api/cice/client/surveys', { method: 'POST', body: '{}' });
  assert.equal((await handleCice(post, noDatabase, viewer, 'client/surveys')).status, 404);
});
