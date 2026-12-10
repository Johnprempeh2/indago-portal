// Invented fixtures in the shapes of "API shape draft 3" (GRE-7883), and a fake fetch that answers
// /api/cice/* from them. Used by the tests and by /demo/surveys until each server route lands.
// Every client, person and number here is made up.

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

// options.role picks the signed-in member; options.status forces every call to fail with that
// status (401 sign_in, 403 open_access) so the tests can check the screens' error states.
export function makeFixtureFetch({ role = 'researcher', fail: forced, calls = [] } = {}) {
  const me = fixtureMe(role);
  const surveys = SURVEYS.map(survey => ({ ...survey }));
  const staff = ['admin', 'researcher', 'supervisor'].includes(role);
  const writer = ['admin', 'researcher'].includes(role);
  return async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const { pathname, searchParams } = new URL(url, 'https://example.test');
    const path = pathname.replace(/^\/api\/cice\//, '');
    calls.push({ method, path, body });
    if (forced === 401) return fail(401, 'sign_in', 'Sign in to continue.');
    if (forced === 403) return fail(403, 'open_access', 'Surveys need invited sign-in while open access is on.');
    if (forced === 500) return fail(500, 'server', 'Something went wrong on the server. Try again.');
    if (method === 'GET' && path === 'me') return json(200, me);
    if (method === 'GET' && path === 'clients') {
      return json(200, role === 'client_viewer' ? CLIENTS.filter(c => c.id === me.memberships[0].clientId) : CLIENTS);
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
      return json(201, { ...survey, draft: { definition: emptyDraft() }, versions: [], quotaCounts: {} });
    }
    const one = path.match(/^surveys\/([^/]+)$/);
    if (one && method === 'GET') {
      if (!staff) return fail(403, 'forbidden', 'Your role cannot open surveys.');
      const survey = surveys.find(s => s.id === one[1]);
      if (!survey) return fail(404, 'not_found', 'That survey was not found.');
      const versions = Array.from({ length: survey.currentVersion || 0 }, (_, i) => ({
        number: i + 1, hash: `demo${i + 1}`.padEnd(12, '0'), lockedAt: `2026-11-${String(10 + i * 7).padStart(2, '0')}T09:00:00Z`, lockedBy: survey.owner,
      }));
      return json(200, { ...survey, draft: { definition: emptyDraft() }, versions, quotaCounts: {} });
    }
    return fail(404, 'not_found', 'That route is not in this preview yet.');
  };
}
