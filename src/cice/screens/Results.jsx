// Results (admins, researchers and the survey's supervisors): the live dashboard of a launched survey, for the whole
// survey and cut by branch, region or any other single-choice question. Scores come from the server, from complete
// interviews only, with the 30-rating hold already applied. `?survey=<id>&cut=<id>` in the address opens one view.
import React, { useEffect, useMemo, useState } from 'react';
import { firstCut, launchedSurveys } from '../dashboard.mjs';
import { DashboardBody } from './Dashboard.jsx';
import { PageHeader, messageFor } from './parts.jsx';

const timeText = date => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function readAddress() {
  const params = new URLSearchParams(location.search);
  return { survey: params.get('survey') || '', cut: params.has('cut') ? params.get('cut') : undefined };
}
function writeAddress(survey, cut) {
  const params = new URLSearchParams(location.search);
  params.set('survey', survey);
  if (cut) params.set('cut', cut); else params.set('cut', '');
  history.replaceState(null, '', `${location.pathname}?${params}`);
}

export default function Results({ api }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [choice, setChoice] = useState(readAddress);
  const [view, setView] = useState({ data: null, error: null, loading: false, at: null });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([api.surveys(), api.clients()])
      .then(([surveys, clients]) => { if (active) setList({ surveys: launchedSurveys(surveys), clients }); })
      .catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api]);

  const surveyId = list && (list.surveys.some(s => s.id === choice.survey) ? choice.survey : list.surveys[0]?.id);

  // Load the dashboard. Without a cut in hand, the first answer names the survey's cuts; then ask for the first one.
  useEffect(() => {
    if (!surveyId) return undefined;
    let active = true;
    setView(current => ({ ...current, loading: true, error: null }));
    (async () => {
      let data = await api.dashboard(surveyId, choice.cut || undefined);
      const cut = firstCut(data.cuts, choice.cut);
      if (cut && cut !== data.cut) data = await api.dashboard(surveyId, cut);
      return data;
    })().then(data => {
      if (!active) return;
      setView({ data, error: null, loading: false, at: new Date() });
      writeAddress(surveyId, data.cut || '');
    }, e => { if (active) setView({ data: null, error: e, loading: false, at: null }); });
    return () => { active = false; };
  }, [api, surveyId, choice.cut, tick]);

  const groups = useMemo(() => {
    if (!list) return [];
    const byClient = new Map();
    for (const item of list.surveys) {
      const client = list.clients.find(entry => entry.id === item.clientId)?.name || 'Unknown client';
      byClient.set(client, [...(byClient.get(client) || []), item]);
    }
    return [...byClient.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [list]);

  const header = <PageHeader eyebrow="Results" title="Live dashboard"
    subtitle="Scores from complete interviews, as they sync. A group with fewer than 30 ratings shows its count only, never a score." />;
  if (error) return <>{header}<p className="cice-alert" role="alert">{messageFor(error)}</p></>;
  if (!list) return <>{header}<p className="cice-panel" aria-busy="true">Loading surveys…</p></>;
  if (!list.surveys.length) {
    return <>{header}<section className="cice-panel cice-empty"><h2>No results yet</h2>
      <p>Launch a survey first. Its scores appear here as interviews come in.</p></section></>;
  }

  const data = view.data && view.data.surveyId === surveyId ? view.data : null;
  const cuts = data?.cuts || [];
  const cutLabel = cuts.find(cut => cut.id === data?.cut)?.label;
  return <>
    {header}
    <div className="cice-panel cice-filters">
      <label className="cice-field cice-field--grow"><span>Survey</span>
        <select value={surveyId} onChange={event => setChoice({ survey: event.target.value, cut: undefined })}>
          {groups.map(([client, items]) => <optgroup key={client} label={client}>
            {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </optgroup>)}
        </select>
      </label>
      <label className="cice-field cice-field--grow"><span>Cut by</span>
        <select value={data?.cut || ''} disabled={!data} onChange={event => setChoice(current => ({ ...current, survey: surveyId, cut: event.target.value }))}>
          <option value="">Whole survey only</option>
          {cuts.map(cut => <option key={cut.id} value={cut.id}>{cut.label}</option>)}
        </select>
      </label>
      <div className="cice-filters__refresh">
        <button type="button" className="cice-btn cice-btn--quiet" disabled={view.loading} onClick={() => {
          setChoice({ survey: surveyId, cut: data?.cut ?? '' });
          setTick(n => n + 1);
        }}>
          {view.loading ? 'Loading…' : 'Refresh'}</button>
        <p className="cice-caption" role="status">{view.at && !view.loading ? `Updated ${timeText(view.at)}${data ? `, version ${data.version}` : ''}` : ''}</p>
      </div>
    </div>
    {view.error && <p className="cice-alert" role="alert">{messageFor(view.error)}</p>}
    {!data && !view.error && <p className="cice-panel" aria-busy="true">Loading scores…</p>}
    {data && <DashboardBody data={data} cutLabel={cutLabel} />}
  </>;
}
