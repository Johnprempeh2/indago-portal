// Results (admins, researchers and the survey's supervisors): the live dashboard of a launched survey, for the whole
// survey and cut by branch, region or any other single-choice question. Scores come from the server, from complete
// interviews only, with the 30-rating hold already applied. `?survey=<id>&cut=<id>` in the address opens one view.
// Under the scores: the survey's wave report, to review, sign off for the client and send the client's link.
import React, { useEffect, useMemo, useState } from 'react';
import { launchedSurveys, loadDashboard, readView, writeView } from '../dashboard.mjs';
import { DashboardBody } from './Dashboard.jsx';
import WaveReport from './WaveReport.jsx';
import { BASE, can } from '../nav.mjs';
import { PageHeader, messageFor, saveBlob } from './parts.jsx';

const timeText = date => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

// `saveFile` is only swapped by the tests.
export default function Results({ api, me, base = BASE, saveFile = saveBlob }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [choice, setChoice] = useState(() => readView());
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

  useEffect(() => {
    if (!surveyId) return undefined;
    let active = true;
    setView(current => ({ ...current, loading: true, error: null }));
    loadDashboard(api.dashboard, surveyId, choice.cut).then(data => {
      if (!active) return;
      setView({ data, error: null, loading: false, at: new Date() });
      writeView(surveyId, data.cut || '');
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

  const survey = list.surveys.find(item => item.id === surveyId);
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
    {survey && <WaveReport key={survey.id} api={api} survey={survey} canSign={can(me, 'signReport')} saveFile={saveFile}
      clientLink={`${location.origin}${base}/dashboard?survey=${encodeURIComponent(survey.id)}`} />}
  </>;
}
