// Surveys: grouped by client, then service, then wave, as in the CICE demo (GRE-6641 F-A02).
// Every survey already knows its client, service and wave, so nobody files anything into folders.
import React, { useEffect, useState } from 'react';
import { can } from '../nav.mjs';
import { Link, PageHeader, StatusChip, formatDate, progressText, messageFor } from './parts.jsx';

export function groupSurveys(surveys, clients) {
  const clientName = id => clients.find(client => client.id === id)?.name || 'Unknown client';
  const tree = new Map();
  for (const survey of surveys) {
    const client = clientName(survey.clientId);
    if (!tree.has(client)) tree.set(client, new Map());
    const services = tree.get(client);
    services.set(survey.service, [...(services.get(survey.service) || []), survey]);
  }
  // Drafts first (no close date yet), then the latest close date first.
  const order = (a, b) => (b.closes || '9999').localeCompare(a.closes || '9999') || a.name.localeCompare(b.name);
  return [...tree.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([client, services]) => ({ client, services: [...services.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([service, waves]) => ({ service, waves: waves.sort(order) })) }));
}

export default function SurveyList({ api, me, go, base }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const [clientId, setClientId] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([api.surveys(), api.clients()])
      .then(([surveys, clients]) => { if (active) setData({ surveys, clients }); })
      .catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api]);

  const createButton = can(me, 'createSurvey')
    ? <Link to="/new" base={base} go={go} className="cice-btn">Create a survey</Link> : null;
  const header = <PageHeader eyebrow="Surveys" title="Surveys" actions={createButton}
    subtitle="Grouped by client, service and wave. Search by name, client, service or wave." />;

  if (error) return <>{header}<p className="cice-alert" role="alert">{messageFor(error)}</p></>;
  if (!data) return <>{header}<p className="cice-panel" aria-busy="true">Loading surveys…</p></>;

  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const clientName = id => data.clients.find(client => client.id === id)?.name || '';
  const rows = data.surveys.filter(survey => {
    const hay = [survey.name, survey.service, survey.wave, clientName(survey.clientId)].join(' ').toLowerCase();
    return words.every(word => hay.includes(word)) && (!clientId || survey.clientId === clientId) && (!status || survey.status === status);
  });
  const filtered = Boolean(text || clientId || status);
  const groups = groupSurveys(rows, data.clients);

  return <>
    {header}
    <section className="cice-panel cice-filters" aria-label="Filter surveys">
      <label className="cice-field cice-field--grow">
        <span>Search</span>
        <input type="search" value={text} onChange={event => setText(event.target.value)} placeholder="For example: branch wave 3" />
      </label>
      <label className="cice-field">
        <span>Client</span>
        <select value={clientId} onChange={event => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {data.clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select>
      </label>
      <label className="cice-field">
        <span>Status</span>
        <select value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">All</option><option value="draft">Draft</option><option value="live">Live</option><option value="closed">Closed</option>
        </select>
      </label>
      {filtered && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => { setText(''); setClientId(''); setStatus(''); }}>Clear</button>}
      <p className="cice-count" role="status">{rows.length} {rows.length === 1 ? 'survey' : 'surveys'}</p>
    </section>

    {data.surveys.length === 0 && <section className="cice-panel cice-empty">
      <h2>No surveys yet</h2>
      <p>{can(me, 'createSurvey') ? 'Create the first survey for a client. You can build its questions next.' : 'Surveys you are assigned to will appear here.'}</p>
    </section>}
    {data.surveys.length > 0 && rows.length === 0 && <section className="cice-panel cice-empty">
      <p>Nothing matches. Try fewer words, or clear the filters.</p>
    </section>}

    {groups.map((group, index) => <section key={group.client} className="cice-panel cice-group" aria-labelledby={`cice-client-${index}`}>
      <h2 id={`cice-client-${index}`} className="cice-group__client">{group.client}</h2>
      {group.services.map(service => <div key={service.service} className="cice-group__service">
        <p className="cice-label">{service.service} <span className="cice-muted">({service.waves.length} {service.waves.length === 1 ? 'wave' : 'waves'})</span></p>
        <ul className="cice-waves">
          {service.waves.map(survey => <li key={survey.id} className="cice-wave">
            <span className="cice-wave__name">
              <Link to={`/${survey.id}`} base={base} go={go} className="cice-wave__link">{survey.name}</Link>
              <span className="cice-caption">{survey.wave}{survey.closes ? `, closes ${formatDate(survey.closes)}` : ''}{survey.previousSurveyId ? ', trend linked to the last wave' : ''}</span>
            </span>
            <StatusChip status={survey.status} />
            <span className="cice-mono cice-caption">{progressText(survey)}</span>
          </li>)}
        </ul>
      </div>)}
    </section>)}
  </>;
}
