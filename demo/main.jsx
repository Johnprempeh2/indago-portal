// Demo page: the screens on MADE-UP data, with no sign-in and no database.
// Add ?viewer to the address to see the read-only Viewer role, and ?facilitator
// to see the facilitator-only guidance (GRE-1942). /demo/surveys shows the CICE survey screens on
// invented fixtures; ?role=admin|researcher|supervisor|interviewer|client_viewer picks the role.
// /demo/s/<token> is a respondent's web link page, on the fixtures' invented links.
import React, { useMemo, useReducer, useState } from 'react';
import { createRoot } from 'react-dom/client';
import IndagoApp from '../src/indago/IndagoApp.jsx';
import { demoState } from '../src/indago/fixture/demo-state.mjs';
import { demoNorthStar as template } from '../src/indago/fixture/demo-north-star.mjs';
import { reduce, bindActions } from '../src/indago/model/local-store.mjs';
import Interview, { makePreviewInterviewApi } from '../src/indago/Interview.jsx';
import CiceApp from '../src/cice/CiceApp.jsx';
import WebSurvey from '../src/cice/screens/WebSurvey.jsx';
import { makeCiceApi, makePublicSurveyApi } from '../src/cice/api.mjs';
import { linkTokenOf } from '../src/cice/weblink.mjs';
import { FIXTURE_ROLES, makeFixtureFetch } from '../src/cice/fixtures.mjs';
import { ROLE_LABELS } from '../src/cice/nav.mjs';

const previewInterviewApi = makePreviewInterviewApi();

function Demo() {
  const sample = 'id,note\nDEMO-1,Invented sample\n';
  const [state, dispatch] = useReducer((s, a) => reduce(s, a), undefined, demoState);
  const [files, setFiles] = useState([{
    id: 'demo-file-1', work_package_id: '1.01', file_name: 'Demo access note.csv',
    byte_size: new TextEncoder().encode(sample).length, chunk_count: 1,
    uploaded_by: 'Demo Person', uploaded_at: '2026-10-20T09:00:00Z',
  }]);
  const [northStar, setNorthStar] = useState({ template, fields: {
    'draft.agreed': 'By 2031, a fictional research team will help clients make clearer decisions with evidence they can trust.',
    'approval.status': 'Draft',
    'question.0.verbatim': 'Invented workshop note: we want clients to make decisions with confidence.',
    'hypothesis.NS-H-01.fact': 'Invented hypothesis about client decision use cases.',
  } });
  // Invented change history, with one Greatstone note, so the client filter can be seen (GRE-1942).
  const [changes, setChanges] = useState([
    { id: 'demo-h-1', field_key: 'question.0.verbatim', old_value: '', new_value: 'Invented workshop note: we want clients to make decisions with confidence.', actor: 'Demo Client', changed_at: '2026-10-20T09:10:00Z' },
    { id: 'demo-h-2', field_key: 'question.0.interpretation', old_value: '', new_value: 'Invented Greatstone note: confidence matters more than speed.', actor: 'Demo Facilitator', changed_at: '2026-10-20T09:12:00Z' },
  ]);
  const actions = useMemo(() => bindActions(dispatch), []);
  const canEdit = !new URLSearchParams(location.search).has('viewer');
  const facilitator = new URLSearchParams(location.search).has('facilitator');
  const save = (name, data) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
    a.download = name; document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  const fileActions = {
    upload: async (id, file) => {
      if (file.size > 50 * 1024 * 1024) throw new Error('Choose a file under 50 MB.');
      setFiles(current => [...current, { id: crypto.randomUUID(), work_package_id: id,
        file_name: file.name, byte_size: file.size, chunk_count: 1,
        uploaded_by: 'Demo editor', uploaded_at: new Date().toISOString(), data: file }]);
    },
    remove: async id => setFiles(current => current.filter(file => file.id !== id)),
    download: async file => save(file.file_name, file.data || sample),
  };
  const northStarActions = {
    save: async (key, value) => {
      if (key === 'approval.status' && value.startsWith('Approved') && northStar.fields['convergence.6.answer'] !== 'Yes') {
        throw new Error('Record participant acceptance as Yes before approval.');
      }
      setChanges(current => [{ id: `demo-h-${Date.now()}`, field_key: key, old_value: northStar.fields[key] || '', new_value: value, actor: 'Demo Person', changed_at: new Date().toISOString() }, ...current]);
      setNorthStar(current => ({ ...current, fields: { ...current.fields, [key]: value } }));
    },
    addHypothesis: async () => {
      const numbers = Object.keys(northStar.fields).map(key => Number(key.match(/^hypothesis\.NS-H-(\d+)/)?.[1] || 0));
      const id = `NS-H-${String(Math.max(6, ...numbers) + 1).padStart(2, '0')}`;
      setNorthStar(current => ({ ...current, fields: { ...current.fields, [`hypothesis.${id}.created`]: '' } }));
      return { id };
    },
    sendHypothesis: async id => setNorthStar(current => ({ ...current, fields: { ...current.fields, [`hypothesis.${id}.request`]: 'DEMO-RQ-001' } })),
    history: async () => changes,
  };
  return <IndagoApp store={{ state, canEdit, facilitator, actions, files, fileActions, northStar, northStarActions }} status={<span className="badge">Demo data</span>} />;
}

function DemoSurveys() {
  const asked = new URLSearchParams(location.search).get('role');
  const role = FIXTURE_ROLES.includes(asked) ? asked : 'researcher';
  const api = useMemo(() => makeCiceApi(makeFixtureFetch({ role, linkBase: `${location.origin}/demo/s/` })), [role]);
  const roleSwitch = <label className="cice-role-switch">Preview as
    <select value={role} onChange={event => { location.search = `?role=${event.target.value}`; }}>
      {FIXTURE_ROLES.map(value => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
    </select>
  </label>;
  return <CiceApp api={api} base="/demo/surveys" preview roleSwitch={roleSwitch} />;
}

// The fixtures keep state in memory, so a respondent's answers here last until the page reloads.
const demoPublicApi = makePublicSurveyApi(makeFixtureFetch({ role: 'researcher' }));

const page = location.pathname;
const demoToken = linkTokenOf(page);
createRoot(document.getElementById('root')).render(demoToken ? <WebSurvey api={demoPublicApi} token={demoToken} storage={sessionStorage} preview />
  : page.includes('/interview')
  ? <Interview api={previewInterviewApi} preview onExit={() => { location.href = '/demo/'; }} />
  : page.startsWith('/demo/surveys') ? <DemoSurveys /> : <Demo />);
