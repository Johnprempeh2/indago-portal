// Invented fixtures in the shapes of "API shape draft 3" (GRE-7883), and a fake fetch that answers
// /api/cice/* from them. Used by the tests and by /demo/surveys until each server route lands.
// Every client, person and number here is made up.
import { validate } from './logic.mjs';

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

export const FIXTURE_ROLES = ['admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer'];

export function fixtureMe(role = 'researcher') {
  return {
    userId: 'a1b2c3d4-0000-4000-8000-000000000001', memberId: 'a1b2c3d4-0000-4000-8000-0000000000aa',
    name: 'Demo Person', email: 'demo.person@example.test',
    memberships: [{ role, clientId: role === 'client_viewer' ? CLIENTS[0].id : null }],
  };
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
export function makeFixtureFetch({ role = 'researcher', fail: forced, calls = [], concurrent = false, offline = false } = {}) {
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
    const one = path.match(/^surveys\/([^/]+)(?:\/(draft|launch|waves|versions)(?:\/([^/]+))?)?$/);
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
