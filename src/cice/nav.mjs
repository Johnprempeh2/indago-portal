// Role-based navigation for the CICE screens, built from GET /me.
// Hiding a link is never the control: the server refuses every route a role may not use.
// Item paths are relative to the screens' base path (BASE on the portal, /demo/surveys on the demo).
// `ready: false` marks a screen that a later pull request adds; the shell shows it as "Coming next".

export const BASE = '/portal/indago/surveys';

export const ROLE_LABELS = {
  admin: 'Admin',
  researcher: 'Researcher',
  supervisor: 'Field supervisor',
  interviewer: 'Interviewer',
  client_viewer: 'Client viewer',
};

const ITEMS = {
  surveys: { id: 'surveys', label: 'Surveys', path: '', ready: true },
  results: { id: 'results', label: 'Results', path: '/results', ready: true },
  fieldwork: { id: 'fieldwork', label: 'Fieldwork', path: '/fieldwork', ready: false },
  exports: { id: 'exports', label: 'Exports', path: '/exports', ready: true },
  tablet: { id: 'tablet', label: 'Field tablet', path: '/tablet', ready: true },
  members: { id: 'members', label: 'Members', path: '/members', ready: false },
  clients: { id: 'clients', label: 'Clients', path: '/clients', ready: false },
  dashboard: { id: 'dashboard', label: 'Dashboard', path: '/dashboard', ready: true },
};

const BY_ROLE = {
  admin: ['surveys', 'results', 'fieldwork', 'exports', 'members', 'clients'],
  researcher: ['surveys', 'results', 'fieldwork', 'exports'],
  supervisor: ['surveys', 'results', 'fieldwork', 'exports'],
  interviewer: ['tablet'],
  client_viewer: ['dashboard'],
};

// Most powerful first, so a member with two roles lands on the screen of the stronger one.
const ORDER = ['admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer'];

export function rolesOf(me) {
  const roles = new Set((me?.memberships || []).map(m => m.role).filter(role => ORDER.includes(role)));
  return ORDER.filter(role => roles.has(role));
}

export function navFor(me) {
  const ids = [];
  for (const role of rolesOf(me)) for (const id of BY_ROLE[role]) if (!ids.includes(id)) ids.push(id);
  return ids.map(id => ITEMS[id]);
}

export function can(me, action) {
  const roles = rolesOf(me);
  switch (action) {
    case 'createSurvey':
    case 'buildSurvey':
    case 'manageLinks':
    case 'signReport': return roles.includes('admin') || roles.includes('researcher');
    case 'readSurveys': return roles.some(role => ['admin', 'researcher', 'supervisor'].includes(role));
    default: return false;
  }
}

// Maps a path under BASE to a screen. Unknown paths fall back to the list.
export function routeOf(pathname, base = BASE) {
  const rest = pathname.startsWith(base) ? pathname.slice(base.length).replace(/\/+$/, '') : '';
  if (rest === '') return { screen: 'surveys' };
  if (rest === '/new') return { screen: 'new' };
  const item = Object.values(ITEMS).find(entry => entry.path === rest);
  if (item) return { screen: item.id };
  const survey = rest.match(/^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/build)?$/i);
  if (survey) return { screen: survey[2] ? 'build' : 'survey', id: survey[1].toLowerCase() };
  return { screen: 'surveys' };
}
