// Invented fixtures in the shapes of "API shape draft 3" (GRE-7883), and a fake fetch that answers
// /api/cice/* from them. Used by the tests and by /demo/surveys until each server route lands.
// Every client, person and number here is made up.
import { checkAnswers, flow, reportingOf, validate } from './logic.mjs';
import { summarise } from '../../netlify/functions/cice/dashboard.mjs';

const CLIENTS = [
  { id: '0b6f2d1e-1c3a-4e1f-9a71-6d2a0c1e7a01', name: 'Harbour Bank (invented)', brand: { logoUrl: null, accent: '#0F5C8C' } },
  { id: '0b6f2d1e-1c3a-4e1f-9a71-6d2a0c1e7a02', name: 'Meridian Insurance (invented)', brand: { logoUrl: null, accent: '#8C3B0F' } },
];

const SURVEYS = [
  {
    id: '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001', clientId: CLIENTS[0].id, name: 'Branch experience, wave 3', service: 'Branch experience',
    wave: 'Wave 3', status: 'live', closes: '2027-01-31', target: 600, achieved: 214,
    previousSurveyId: '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002', currentVersion: 2, rowVersion: 7, owner: 'Ama Researcher',
  },
  {
    id: '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002', clientId: CLIENTS[0].id, name: 'Branch experience, wave 2', service: 'Branch experience',
    wave: 'Wave 2', status: 'closed', closes: '2026-09-30', target: 600, achieved: 612,
    previousSurveyId: null, currentVersion: 1, rowVersion: 4, owner: 'Ama Researcher',
  },
  {
    id: '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0003', clientId: CLIENTS[0].id, name: 'Mobile app onboarding', service: 'Digital channels',
    wave: 'Wave 1', status: 'draft', closes: null, target: 300, achieved: 0,
    previousSurveyId: null, currentVersion: null, rowVersion: 2, owner: 'Kofi Researcher',
  },
  {
    id: '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0004', clientId: CLIENTS[1].id, name: 'Claims journey', service: 'Claims',
    wave: 'Wave 1', status: 'live', closes: '2027-02-15', target: 400, achieved: 37,
    previousSurveyId: null, currentVersion: 1, rowVersion: 3, owner: 'Kofi Researcher',
  },
];

// Invented questionnaires. Wave 3 v1 is wave 2's; v2 adds q7, which carries forward q2's answers.
const BRANCH_V1 = {
  schema: 1,
  consent: { text: 'We are asking about your visit to the branch today. Your answers are confidential and you can stop at any time. Do you agree to take part?', gps: false },
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit today?', required: true,
      choices: [{ code: 1, label: 'Harbour Road' }, { code: 2, label: 'Market Square' }, { code: 3, label: 'Airport City' }] },
    { id: 'q2', type: 'multi', text: 'What did you come in for?', required: true,
      choices: [{ code: 1, label: 'Cash or deposit' }, { code: 2, label: 'Account opening' }, { code: 3, label: 'Loan enquiry' }, { code: 4, label: 'Card issue' }] },
    { id: 'q3', type: 'csat', text: 'How satisfied are you with your visit today?', required: true },
    { id: 'q4', type: 'grid', text: 'How would you rate the branch on each of these?', required: true,
      rows: [{ id: 'wait', label: 'Waiting time' }, { id: 'staff', label: 'Staff courtesy' }, { id: 'clean', label: 'Cleanliness' }] },
    { id: 'q5', type: 'nps', text: 'How likely are you to recommend Harbour Bank to a friend?', required: true },
    { id: 'q6', type: 'comment', text: 'What is the main reason for your score of {{q5}}?', required: false },
  ],
  rules: [{ id: 'R1', kind: 'display', target: 'q6', when: { question: 'q5', op: 'lte', value: 6 } }],
  quotas: [{ id: 'Q1', label: 'Harbour Road', target: 200, onFull: 'end', when: { question: 'q1', op: 'is', value: 1 } }],
  loops: [],
};
const BRANCH_V2 = {
  ...BRANCH_V1,
  questions: [
    ...BRANCH_V1.questions.slice(0, 2),
    { id: 'q7', type: 'multi', text: 'Which of these were you able to finish today?', required: true, carryForward: { from: 'q2', keep: 'selected' } },
    ...BRANCH_V1.questions.slice(2),
  ],
};
// Wave 3's draft after v2: q8 is asked once for each reason picked at q2 (loop L1).
const BRANCH_DRAFT = {
  ...BRANCH_V2,
  questions: [
    ...BRANCH_V2.questions.slice(0, 3),
    { id: 'q8', type: 'scale', text: 'How well did we handle this part of your visit: {{loop}}?', required: true },
    ...BRANCH_V2.questions.slice(3),
  ],
  loops: [{ id: 'L1', label: 'Each reason for the visit', over: 'q2', questions: ['q8'] }],
};
const CLAIMS_V1 = {
  schema: 1,
  consent: { text: 'We are asking about your recent claim. Your answers are confidential. Do you agree to take part?', gps: false },
  questions: [
    { id: 'q1', type: 'dropdown', text: 'What kind of claim did you make?', required: true,
      choices: [{ code: 1, label: 'Motor' }, { code: 2, label: 'Home' }, { code: 3, label: 'Travel' }] },
    { id: 'q2', type: 'ces', text: 'How easy was it to make your claim?', required: true },
    { id: 'q3', type: 'loyalty', text: 'How likely are you to renew with us?', required: true },
  ],
  rules: [], quotas: [], loops: [],
};
// A draft still being written: it has problems to fix before launch.
const ONBOARDING_DRAFT = {
  schema: 1,
  consent: { text: '', gps: false },
  questions: [
    { id: 'q1', type: 'single', text: 'How did you first hear about the app?', required: true,
      choices: [{ code: 1, label: 'A friend' }, { code: 2, label: '' }] },
    { id: 'q2', type: 'scale', text: 'How easy was it to open an account in the app?', required: true, scale: { min: 1, max: 7, labels: ['Very hard', 'Very easy'] } },
    { id: 'q3', type: 'text', text: '', required: false },
  ],
  rules: [], quotas: [], loops: [],
};

const copy = value => JSON.parse(JSON.stringify(value));

// Invented answers for the dashboards, made the same way on every run (a small seeded random number generator).
// The fixture server scores them with the server's own code (dashboard.mjs), 30-rating hold included.
// Per survey: how many complete interviews each choice of the first question has, and how each one tends to score.
const RATINGS = {
  [SURVEYS[0].id]: [{ code: 1, n: 118, lift: 0.6 }, { code: 2, n: 71, lift: 0 }, { code: 3, n: 25, lift: -0.4 }],
  [SURVEYS[1].id]: [{ code: 1, n: 262, lift: 0.4 }, { code: 2, n: 238, lift: -0.2 }, { code: 3, n: 112, lift: 0.1 }],
  [SURVEYS[3].id]: [{ code: 1, n: 21, lift: 0.3 }, { code: 2, n: 12, lift: -0.3 }, { code: 3, n: 4, lift: 0 }],
};
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (random, min, max, lift) => Math.max(min, Math.min(max, Math.round(min + (max - min) * (0.62 + lift * 0.25 + (random() - 0.5) * 0.7))));
function fixtureRatings(survey, definition) {
  const random = seeded(survey.id.charCodeAt(35) * 7919);
  const [cut] = definition.questions;
  const rows = [];
  for (const group of RATINGS[survey.id] || []) {
    for (let i = 0; i < group.n; i++) {
      const answers = { [cut.id]: group.code };
      for (const question of definition.questions) {
        if (question.type === 'csat' || question.type === 'loyalty') answers[question.id] = pick(random, 1, 5, group.lift);
        if (question.type === 'nps') answers[question.id] = pick(random, 0, 10, group.lift);
      }
      rows.push(answers);
    }
  }
  return rows;
}
const lockedOn = (number, owner, definition) => ({
  number, hash: `demo${number}`.padEnd(12, '0'), lockedAt: `2026-11-${String(3 + number * 7).padStart(2, '0')}T09:00:00Z`, lockedBy: owner, definition,
});
// Draft and locked versions per survey id, in the order SURVEYS lists them.
// Interviews counted towards each quota so far: wave 3's Harbour Road quota is full.
const QUOTA_COUNTS = { [SURVEYS[0].id]: { Q1: 200 } };
const DEFINITIONS = [
  { draft: BRANCH_DRAFT, versions: [BRANCH_V1, BRANCH_V2] },
  { draft: BRANCH_V1, versions: [BRANCH_V1] },
  { draft: ONBOARDING_DRAFT, versions: [] },
  { draft: CLAIMS_V1, versions: [CLAIMS_V1] },
];

// Invented links. Tokens are made up and only open on the demo and in tests.
export const FIXTURE_TOKENS = {
  poster: 'demoQrPosterMarketSquare00000001',
  web: 'demoWebLinkBranchWave3000000002x',
  claims: 'demoWebLinkClaimsJourney0000003x',
  single: ['demoSingleUseEmailList0000000001', 'demoSingleUseEmailList0000000002', 'demoSingleUseEmailList0000000003'],
};
const LINKS = [
  { survey: 0, token: FIXTURE_TOKENS.poster, kind: 'open', channel: 'qr', label: 'Market Square lobby poster', responses: 41 },
  { survey: 0, token: FIXTURE_TOKENS.web, kind: 'open', channel: 'web', label: 'Branch receipt SMS', responses: 18, active: false },
  ...FIXTURE_TOKENS.single.map((token, i) => ({ survey: 0, token, kind: 'single_use', channel: 'web', label: 'Email list, November', responses: i === 0 ? 1 : 0 })),
  { survey: 3, token: FIXTURE_TOKENS.claims, kind: 'open', channel: 'web', label: 'Claims email footer', responses: 6 },
];

export const FIXTURE_ROLES = ['admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer'];

export function fixtureMe(role = 'researcher') {
  return {
    userId: 'a1b2c3d4-0000-4000-8000-000000000001', memberId: 'a1b2c3d4-0000-4000-8000-0000000000aa',
    name: 'Demo Person', email: 'demo.person@example.test',
    memberships: [{ role, clientId: role === 'client_viewer' ? CLIENTS[0].id : null }],
  };
}

// Exports in the server's shapes (netlify/functions/cice/exports.mjs, exportOut). The fixture file is a short
// invented CSV; an SPSS request gets a note instead, because only the server writes .sav files.
const exportOut = job => {
  const out = { id: job.id, surveyId: job.surveyId, format: job.format, labels: job.labels, version: job.version, createdAt: job.createdAt };
  // The server keeps each file EXPORT_KEEP_DAYS (30) after it is built.
  const expiresAt = new Date(new Date(job.createdAt).getTime() + 30 * 86_400_000).toISOString();
  if (job.status === 'ready') return { ...out, status: 'ready', rows: job.rows, expiresAt, downloadUrl: `/api/cice/exports/${job.id}/file` };
  if (job.status === 'expired') return { ...out, status: 'expired', rows: job.rows, expiresAt, error: EXPORT_EXPIRED };
  if (job.status === 'failed') return { ...out, status: 'failed', error: job.error || 'The export could not be built. Try again.' };
  return { ...out, status: 'building' };
};
const EXPORT_EXPIRED = 'This export file was deleted after 30 days. Run the export again.';
function exportFile(job, survey, own) {
  const slug = `${survey.name} ${survey.wave}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const name = `${slug}-${job.version ? `v${job.version}` : 'all'}`;
  const definition = (job.version ? own.versions.find(v => v.number === job.version) : own.versions.at(-1)).definition;
  const columns = ['response_id', 'channel', 'status', 'version', ...definition.questions.map(q => q.id)];
  const text = job.format === 'sav'
    ? 'Preview only: invented data. On the portal the server builds the SPSS .sav file.\r\n'
    : `${[columns.join(','), ...['DEMO-1', 'DEMO-2', 'DEMO-3'].map((id, i) => [id, job.labels === 'labels' ? 'Tablet' : 1,
        job.labels === 'labels' ? 'Complete' : 1, job.version || own.versions.length, ...definition.questions.map(() => (i % 3) + 1)].join(','))].join('\r\n')}\r\n`;
  const fileName = job.format === 'sav' ? `${name}-preview-note.txt` : `${name}.csv`;
  return { ok: true, status: 200, headers: new Headers({ 'Content-Disposition': `attachment; filename="${fileName}"` }),
    blob: async () => new Blob([text], { type: 'text/plain' }), json: async () => ({}) };
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fail = (status, code, error) => json(status, { error, code });
const emptyDraft = () => ({ schema: 1, questions: [], rules: [], quotas: [], loops: [], consent: { text: '', gps: false } });

// The fixture server's field side: wave 3 (v2) and the claims survey are assigned to the interviewer.
const ASSIGNED = [0, 3];
const FINISHED = ['complete', 'screened_out', 'over_quota'];

// options.role picks the signed-in member; options.fail forces every call to fail with that
// status (401 sign_in, 403 open_access) so the tests can check the screens' error states.
// options.concurrent makes someone else save each survey just before you do, to show the stale-save answer.
// options.offline makes every call fail as a dropped connection does; it can be a function, read on each call.
// options.linkBase is where link URLs point (the demo's own /demo/s/ page there).
// options.exportProblem makes every export build fail with that message.
// options.exportsExpire makes each ready export's file expire before it is downloaded, as after 30 days.
export function makeFixtureFetch({ role = 'researcher', fail: forced, calls = [], concurrent = false, offline = false, linkBase = 'https://example.test/s/', exportProblem = null, exportsExpire = false } = {}) {
  const me = fixtureMe(role);
  const surveys = SURVEYS.map(survey => ({ ...survey }));
  const stored = new Map(SURVEYS.map((survey, i) => [survey.id, {
    draft: copy(DEFINITIONS[i].draft),
    versions: DEFINITIONS[i].versions.map((definition, n) => lockedOn(n + 1, survey.owner, copy(definition))),
  }]));
  const detail = survey => {
    const { draft, versions } = stored.get(survey.id);
    return { ...survey, draft: { definition: copy(draft) }, versions: versions.map(({ definition, ...meta }) => meta), quotaCounts: { ...QUOTA_COUNTS[survey.id] } };
  };
  const received = new Set();
  const links = LINKS.map((link, i) => ({
    id: `9d0c4f6a-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, surveyId: SURVEYS[link.survey].id, token: link.token,
    kind: link.kind, channel: link.channel, label: link.label, active: link.active ?? true, responses: link.responses,
    createdAt: '2026-11-20T09:00:00Z',
  }));
  const linkOut = ({ surveyId, ...link }) => ({ ...link, url: linkBase + link.token });
  // Respondents' responses by resume key: { linkId, status, version }.
  const respondents = new Map();
  const exports = new Map();
  // Signed wave reports by survey id (GRE-8103): wave 2's is signed; wave 3 has none yet.
  const baseOf = survey => {
    const newest = stored.get(survey.id).versions.at(-1);
    return summarise(newest.definition, fixtureRatings(survey, newest.definition), null).base;
  };
  const reports = new Map([[SURVEYS[1].id, { version: 1, signedAt: '2026-10-14T10:30:00Z', by: 'Ama Researcher', base: baseOf(surveys[1]) }]]);
  const reportStatus = survey => {
    const signed = reports.get(survey.id);
    return { signedOff: signed ? { version: signed.version, by: writer ? signed.by : null, at: signed.signedAt, base: signed.base } : null,
      latestVersion: stored.get(survey.id).versions.at(-1)?.number ?? null };
  };
  // The preview stands in a short note for the PowerPoint or PDF file the portal's server builds.
  const reportNote = (survey, format, version, signed) => {
    const slug = survey.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const text = `Preview only: invented data. On the portal this is the ${signed ? 'signed' : 'live'} ${format === 'pdf' ? 'PDF' : 'PowerPoint'} report, version ${version}.\r\n`;
    return { ok: true, status: 200, headers: new Headers({ 'Content-Disposition': `attachment; filename="${slug}-report-v${version}-preview-note.txt"` }),
      blob: async () => new Blob([text], { type: 'text/plain' }), json: async () => ({}) };
  };
  const staff = ['admin', 'researcher', 'supervisor'].includes(role);
  const writer = ['admin', 'researcher'].includes(role);
  return async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const { pathname, searchParams } = new URL(url, 'https://example.test');
    const path = pathname.replace(/^\/api\/cice\//, '');
    calls.push({ method, path, body });
    if (typeof offline === 'function' ? offline() : offline) throw new TypeError('Failed to fetch');
    if (forced === 401) return fail(401, 'sign_in', 'Sign in to continue.');
    if (forced === 403) return fail(403, 'open_access', 'Surveys need invited sign-in while open access is on.');
    if (forced === 500) return fail(500, 'server', 'Something went wrong on the server. Try again.');
    if (method === 'GET' && path === 'me') return json(200, me);
    if (method === 'GET' && path === 'clients') {
      return json(200, role === 'client_viewer' ? CLIENTS.filter(c => c.id === me.memberships[0].clientId) : CLIENTS);
    }
    const viewing = path.match(/^client\/surveys(?:\/([^/]+)\/(dashboard|report))?$/);
    if (viewing) {
      if (role !== 'client_viewer') return fail(403, 'forbidden', 'Your role cannot do this.');
      if (method !== 'GET') return fail(404, 'not_found', 'This was not found.');
      const mine = surveys.filter(s => s.clientId === me.memberships[0].clientId && stored.get(s.id).versions.length);
      const [, id, part] = viewing;
      if (!id) {
        return json(200, mine.map(s => {
          const newest = stored.get(s.id).versions.at(-1);
          return { id: s.id, name: s.name, service: s.service, wave: s.wave, status: s.status, closes: s.closes, version: newest.number,
            cuts: reportingOf(newest.definition).cuts,
            report: reports.get(s.id) ? { version: reports.get(s.id).version, signedAt: reports.get(s.id).signedAt } : null };
        }));
      }
      const survey = mine.find(s => s.id === id);
      if (!survey) return fail(404, 'not_found', 'This was not found.');
      const newest = stored.get(survey.id).versions.at(-1);
      if (part === 'report') {
        const signed = reports.get(survey.id);
        if (!signed) return fail(409, 'not_signed_off', 'The wave report is not signed off yet.');
        return reportNote(survey, searchParams.get('format') === 'pdf' ? 'pdf' : 'pptx', signed.version, true);
      }
      const cut = searchParams.get('cut') || null;
      if (cut !== null && !reportingOf(newest.definition).cuts.some(item => item.id === cut)) return fail(400, 'invalid_request', 'This survey cannot be cut by that. Use one of the cuts the dashboard lists.');
      return json(200, { surveyId: survey.id, version: newest.number,
        ...summarise(newest.definition, fixtureRatings(survey, newest.definition), cut, { complementary: true }) });
    }
    const open = path.match(/^public\/([^/]+)(?:\/(start|save))?$/);
    if (open) {
      const [, token, action] = open;
      const link = links.find(l => l.token === token && l.active);
      const survey = link && surveys.find(s => s.id === link.surveyId);
      if (!survey || survey.status === 'draft') return fail(404, 'not_found', 'This survey link is not available.');
      if (survey.status === 'closed') return fail(410, 'closed', 'This survey has closed. Thank you for your interest.');
      const newest = stored.get(survey.id).versions.at(-1);
      if (!action && method === 'GET') {
        const client = CLIENTS.find(c => c.id === survey.clientId);
        return json(200, { survey: { name: survey.name, brand: { name: client.name, ...client.brand } }, version: newest.number,
          definition: copy(newest.definition), quotaCounts: { ...QUOTA_COUNTS[survey.id] } });
      }
      const own = respondents.get(body?.resumeKey);
      if (action === 'start' && method === 'POST') {
        if (body?.consent !== true) return fail(400, 'invalid_request', 'Consent is needed to start the survey.');
        if (own && own.linkId === link.id) return own.status === 'partial' ? json(200, { responseId: own.id, resumeKey: body.resumeKey, version: own.version }) : fail(409, 'already_responded', 'You have already answered this survey. Thank you.');
        if (link.kind === 'single_use' && (link.responses > 0 || [...respondents.values()].some(r => r.linkId === link.id))) {
          return fail(409, 'already_responded', 'You have already answered this survey. Thank you.');
        }
        const resumeKey = `demo-resume-${crypto.randomUUID()}`.padEnd(43, 'x').slice(0, 43);
        const id = crypto.randomUUID();
        respondents.set(resumeKey, { id, linkId: link.id, status: 'partial', version: newest.number });
        return json(201, { responseId: id, resumeKey, version: newest.number });
      }
      if (action === 'save' && method === 'POST') {
        if (!own || own.id !== body.responseId || own.linkId !== link.id) return fail(404, 'not_found', 'This response was not found. Open the survey link again.');
        if (own.status !== 'partial') return fail(409, 'already_responded', 'You have already answered this survey. Thank you.');
        if (!body.done) return json(200, { ok: true, status: 'partial' });
        const def = stored.get(survey.id).versions.find(v => v.number === own.version).definition;
        const counts = { ...QUOTA_COUNTS[survey.id] };
        const run = flow(def, body.answers, counts, { done: true });
        const problems = checkAnswers(def, body.answers, run.status === 'over_quota' ? counts : undefined).filter(p => p.severity === 'error');
        if (run.status === 'in_progress') problems.push({ severity: 'error', path: 'answers', message: 'The survey is not finished yet.' });
        if (problems.length) return json(422, { error: 'Some answers need another look before you finish.', code: 'invalid_answers', problems });
        own.status = run.status;
        link.responses += 1;
        if (run.status === 'complete') survey.achieved += 1;
        return json(200, { ok: true, status: run.status });
      }
      return fail(404, 'not_found', 'This was not found.');
    }
    if (path.startsWith('field/')) {
      if (role !== 'interviewer') return fail(403, 'forbidden', 'Your role cannot do this.');
      const mine = ASSIGNED.map(i => surveys[i]).filter(s => s.status === 'live');
      if (method === 'GET' && path === 'field/assignments') {
        return json(200, mine.map(s => {
          const version = stored.get(s.id).versions.at(-1);
          return { surveyId: s.id, name: s.name, closes: s.closes, target: s.target, version: version.number, hash: version.hash,
            definition: copy(version.definition), quotaCounts: { ...QUOTA_COUNTS[s.id] } };
        }));
      }
      if (method === 'POST' && path === 'field/sync') {
        if (!Array.isArray(body?.interviews) || typeof body.deviceId !== 'string') return fail(400, 'invalid_request', 'Send deviceId, pendingCount and a list of interviews.');
        if (body.interviews.length > 50) return fail(413, 'too_large', 'Send at most 50 interviews at a time.');
        const results = body.interviews.map(item => {
          if (received.has(item.uuid)) return { uuid: item.uuid, status: 'duplicate' };
          if (!mine.some(s => s.id === item.surveyId)) return { uuid: item.uuid, status: 'rejected', reason: 'not_assigned', message: 'You are not an interviewer on this survey.' };
          if (!FINISHED.includes(item.status) || item.consent?.given !== true) return { uuid: item.uuid, status: 'rejected', reason: 'invalid_interview', message: 'Only finished interviews can be synced.' };
          received.add(item.uuid);
          surveys.find(s => s.id === item.surveyId).achieved += item.status === 'complete' ? 1 : 0;
          return { uuid: item.uuid, status: 'accepted', outcome: item.status };
        });
        return json(200, { results, quotaCounts: Object.fromEntries(mine.map(s => [s.id, { ...QUOTA_COUNTS[s.id] }])) });
      }
      return fail(404, 'not_found', 'This was not found.');
    }
    const exportRoute = path.match(/^exports\/([^/]+)(\/file)?$/);
    if (exportRoute) {
      if (!staff) return fail(403, 'forbidden', 'Your role cannot do this.');
      const job = exports.get(exportRoute[1]);
      if (!job || method !== 'GET') return fail(404, 'not_found', 'This was not found.');
      // Each status check moves the build on one step: building, then ready (or failed with exportProblem).
      if (!exportRoute[2]) {
        job.checks += 1;
        if (job.checks > 1) Object.assign(job, exportProblem ? { status: 'failed', error: exportProblem } : { status: 'ready' });
        return json(200, exportOut(job));
      }
      if (job.status === 'ready' && exportsExpire) job.status = 'expired';
      if (job.status === 'expired') return fail(410, 'expired', EXPORT_EXPIRED);
      if (job.status !== 'ready') return fail(409, 'not_ready', 'This export is not ready yet.');
      return exportFile(job, surveys.find(s => s.id === job.surveyId), stored.get(job.surveyId));
    }
    if (path === 'surveys' && method === 'GET') {
      if (!staff) return fail(403, 'forbidden', 'Your role cannot open the survey list.');
      const status = searchParams.get('status');
      const clientId = searchParams.get('clientId');
      return json(200, surveys.filter(s => (!status || s.status === status) && (!clientId || s.clientId === clientId)));
    }
    if (path === 'surveys' && method === 'POST') {
      if (!writer) return fail(403, 'forbidden', 'Only researchers and admins can create surveys.');
      if (!body?.clientId || !body?.name?.trim() || !body?.service?.trim() || !body?.wave?.trim()) {
        return fail(400, 'invalid_request', 'Client, name, service and wave are all needed.');
      }
      if (!CLIENTS.some(c => c.id === body.clientId)) return fail(404, 'not_found', 'That client was not found.');
      const survey = {
        id: crypto.randomUUID(), clientId: body.clientId, name: body.name.trim(), service: body.service.trim(), wave: body.wave.trim(),
        status: 'draft', closes: body.closes || null, target: body.target ?? null, achieved: 0,
        previousSurveyId: null, currentVersion: null, rowVersion: 1, owner: me.name,
      };
      surveys.unshift(survey);
      stored.set(survey.id, { draft: emptyDraft(), versions: [] });
      return json(201, survey);
    }
    const one = path.match(/^surveys\/([^/]+)(?:\/(draft|launch|waves|versions|links|exports|dashboard|report)(?:\/([^/]+))?)?$/);
    if (!one) return fail(404, 'not_found', 'That route is not in this preview yet.');
    if (!staff) return fail(403, 'forbidden', 'Your role cannot open surveys.');
    const survey = surveys.find(s => s.id === one[1]);
    if (!survey) return fail(404, 'not_found', 'That survey was not found.');
    const own = stored.get(survey.id);
    const [, , sub, subId] = one;
    if (!sub && method === 'GET') return json(200, detail(survey));
    if (sub === 'versions' && subId && method === 'GET') {
      const version = own.versions.find(v => String(v.number) === subId);
      return version ? json(200, copy(version)) : fail(404, 'not_found', 'This was not found.');
    }
    if (sub === 'dashboard' && !subId && method === 'GET') {
      const newest = own.versions.at(-1);
      if (!newest) return fail(400, 'invalid_request', 'Launch this survey before you open its dashboard.');
      const cut = searchParams.get('cut') || null;
      if (cut !== null && !reportingOf(newest.definition).cuts.some(item => item.id === cut)) return fail(400, 'invalid_request', 'This survey cannot be cut by that. Use one of the cuts the dashboard lists.');
      return json(200, { surveyId: survey.id, version: newest.number, ...summarise(newest.definition, fixtureRatings(survey, newest.definition), cut) });
    }
    if (sub === 'report') {
      const newest = own.versions.at(-1);
      if (!subId && method === 'GET') {
        if (!newest) return fail(400, 'invalid_request', 'Launch this survey before you download its report.');
        if (!['pptx', 'pdf'].includes(searchParams.get('format'))) return fail(400, 'invalid_request', 'Ask for format pptx or pdf.');
        return reportNote(survey, searchParams.get('format'), newest.number, false);
      }
      if (subId === 'status' && method === 'GET') return json(200, reportStatus(survey));
      if (subId !== 'sign-off' || !['POST', 'DELETE'].includes(method)) return fail(404, 'not_found', 'This was not found.');
      if (!writer) return fail(403, 'forbidden', 'Your role cannot do this.');
      if (method === 'DELETE') {
        if (!reports.delete(survey.id)) return fail(404, 'not_signed_off', 'This report is not signed off.');
        return json(200, reportStatus(survey));
      }
      if (!Number.isSafeInteger(body?.version) || body.version < 1) return fail(400, 'invalid_request', 'Send the version you reviewed.');
      if (!newest) return fail(400, 'invalid_request', 'Launch this survey before you sign off its report.');
      if (body.version !== newest.number) {
        return json(409, { error: `Version ${newest.number} is the newest. Review its report, then sign it off.`, code: 'stale', latestVersion: newest.number });
      }
      reports.set(survey.id, { version: newest.number, signedAt: new Date().toISOString(), by: me.name, base: baseOf(survey) });
      return json(200, reportStatus(survey));
    }
    if (sub === 'links') {
      // The server answers 404 to a supervisor's list and 403 to a supervisor's change.
      if (!writer) return method === 'GET' ? fail(404, 'not_found', 'This was not found.') : fail(403, 'forbidden', 'Your role cannot do this.');
      if (!subId && method === 'GET') return json(200, links.filter(l => l.surveyId === survey.id).map(linkOut));
      if (survey.status === 'closed') return fail(409, 'survey_closed', 'This survey is closed and cannot change.');
      if (!subId && method === 'POST') {
        const count = body?.count ?? 1;
        if (!['open', 'single_use'].includes(body?.kind) || !['web', 'qr'].includes(body?.channel) || !body?.label?.trim() ||
            !Number.isSafeInteger(count) || count < 1 || count > 500 || (body.kind === 'open' && count !== 1)) {
          return fail(400, 'invalid_request', 'Give kind "open" or "single_use", channel "web" or "qr" and a label. Only single-use links take a count, up to 500.');
        }
        const made = Array.from({ length: count }, () => {
          const token = crypto.randomUUID().replace(/-/g, '');
          const link = { id: crypto.randomUUID(), surveyId: survey.id, token, kind: body.kind, channel: body.channel, label: body.label.trim(),
            active: true, responses: 0, createdAt: new Date().toISOString() };
          links.push(link);
          return { id: link.id, token, url: linkBase + token };
        });
        return json(201, made);
      }
      const link = links.find(l => l.id === subId && l.surveyId === survey.id);
      if (subId && method === 'PATCH') {
        if (!link) return fail(404, 'not_found', 'This was not found.');
        if (typeof body?.active !== 'boolean') return fail(400, 'invalid_request', 'Send active: true or false.');
        link.active = body.active;
        return json(200, linkOut(link));
      }
      return fail(404, 'not_found', 'This was not found.');
    }
    if (sub === 'exports' && !subId && method === 'POST') {
      const keys = Object.keys(body || {});
      const version = body?.version ?? null;
      if (keys.some(key => !['format', 'labels', 'version'].includes(key)) || !['csv', 'sav'].includes(body?.format) ||
          !['codes', 'labels'].includes(body.labels ?? 'codes') || (version !== null && !(Number.isSafeInteger(version) && version >= 1))) {
        return fail(400, 'invalid_request', 'Send format "csv" or "sav", labels "codes" or "labels", and a version number if you want one version.');
      }
      if (!own.versions.some(v => version === null || v.number === version)) {
        return fail(400, 'invalid_request', version === null ? 'Launch this survey before you export it.' : `Version ${version} is not a locked version of this survey.`);
      }
      const id = crypto.randomUUID();
      exports.set(id, { id, surveyId: survey.id, format: body.format, labels: body.labels ?? 'codes', version, status: 'building', checks: 0,
        rows: version === null ? survey.achieved : Math.round(survey.achieved / 2), createdAt: new Date().toISOString() });
      return json(202, { exportId: id });
    }
    if (!writer) return fail(403, 'forbidden', 'Your role cannot do this.');
    if (sub === 'waves' && method === 'POST') {
      const from = body?.fromVersion ? own.versions.find(v => v.number === body.fromVersion) : own.versions.at(-1);
      if (!body?.name?.trim() || !body?.wave?.trim()) return fail(400, 'invalid_request', 'Give a name and a wave.');
      if (!from) return fail(400, 'invalid_request', 'Launch this survey before you start a new wave from it.');
      const next = {
        id: crypto.randomUUID(), clientId: survey.clientId, name: body.name.trim(), service: survey.service, wave: body.wave.trim(),
        status: 'draft', closes: body.closes || null, target: body.target ?? null, achieved: 0,
        previousSurveyId: survey.id, currentVersion: null, rowVersion: 1, owner: me.name,
      };
      surveys.unshift(next);
      stored.set(next.id, { draft: copy(from.definition), versions: [] });
      return json(201, next);
    }
    if (survey.status === 'closed') return fail(409, 'survey_closed', 'This survey is closed and cannot change.');
    if (concurrent && sub === 'draft') survey.rowVersion += 1;
    if (body?.rowVersion !== survey.rowVersion) return fail(409, 'stale', 'Someone saved this survey since you opened it. Reload to see their changes.');
    if (sub === 'draft' && method === 'PUT') {
      own.draft = copy(body.definition);
      survey.rowVersion += 1;
      return json(200, { rowVersion: survey.rowVersion });
    }
    if (sub === 'launch' && method === 'POST') {
      const problems = validate(own.draft, { locked: own.versions.at(-1)?.definition });
      if (problems.some(p => p.severity === 'error')) {
        return json(422, { error: 'Fix the problems in the survey before launch.', code: 'invalid_definition', problems });
      }
      const version = lockedOn(own.versions.length + 1, me.name, copy(own.draft));
      version.lockedAt = new Date().toISOString();
      own.versions.push(version);
      Object.assign(survey, { status: 'live', currentVersion: version.number, rowVersion: survey.rowVersion + 1 });
      return json(200, { version: version.number, hash: version.hash, rowVersion: survey.rowVersion });
    }
    return fail(404, 'not_found', 'That route is not in this preview yet.');
  };
}
