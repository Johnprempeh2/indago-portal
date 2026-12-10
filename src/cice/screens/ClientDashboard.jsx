// Client dashboard (client viewers): their own client's launched surveys in their own brand, the same dashboard body
// as staff Results, and the wave report once Indago signs it off. The server sends only this client's surveys, adds
// complementary holds on top of the 30-rating hold, and never sends responses; there is no export here.
// `?survey=<id>&cut=<id>` in the address opens one view, so Indago can send a signed-in client a link to it.
import React, { useEffect, useState } from 'react';
import { loadDashboard, readView, writeView } from '../dashboard.mjs';
import { fileNameOf } from '../exports.mjs';
import { readableAccent } from '../weblink.mjs';
import { DashboardBody } from './Dashboard.jsx';
import { formatDate, messageFor, saveBlob } from './parts.jsx';

const timeText = date => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const REPORT_FORMATS = [{ id: 'pptx', label: 'PowerPoint' }, { id: 'pdf', label: 'PDF' }];

function Brand({ client }) {
  const logo = client?.brand?.logoUrl && /^https:\/\//.test(client.brand.logoUrl);
  return <header className="cice-client__brand">
    {logo ? <img src={client.brand.logoUrl} alt={client.name} className="cice-web__logo" referrerPolicy="no-referrer" />
      : <span className="cice-web__client">{client?.name || 'Your surveys'}</span>}
    <span className="cice-client__product">Customer experience dashboard</span>
  </header>;
}

function Report({ api, survey, saveFile }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { setError(null); }, [survey.id]);
  async function download(format) {
    setBusy(format); setError(null);
    try {
      const { blob, disposition } = await api.clientReport(survey.id, format);
      saveFile(fileNameOf(disposition, `${survey.name} ${survey.wave} report.${format}`), blob);
    } catch (e) { setError(e); } finally { setBusy(null); }
  }
  return <section className="cice-panel cice-client__report" aria-labelledby="report-title">
    <p className="cice-eyebrow">Wave report</p>
    <h2 id="report-title" className="cice-panel__title">{survey.wave} report</h2>
    {survey.report ? <>
      <p>Signed off by Indago on {formatDate(survey.report.signedAt)} (version {survey.report.version}). This is the report as signed; it does not change as more interviews come in.</p>
      <div className="cice-actions">
        {REPORT_FORMATS.map(format => <button key={format.id} type="button" className="cice-btn" disabled={Boolean(busy)} onClick={() => download(format.id)}>
          {busy === format.id ? 'Downloading…' : `Download ${format.label}`}</button>)}
      </div>
    </> : <p className="cice-muted">Indago is preparing this wave's report. It appears here once it is signed off.</p>}
    {error && <p className="cice-alert" role="alert">{error.code === 'not_signed_off' ? 'This report is no longer signed off. Refresh to see the latest.' : messageFor(error)}</p>}
  </section>;
}

// `saveFile` is only swapped by the tests.
export default function ClientDashboard({ api, saveFile = saveBlob }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [choice, setChoice] = useState(() => readView());
  const [view, setView] = useState({ data: null, error: null, loading: false, at: null });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([api.clientSurveys(), api.clients()])
      .then(([surveys, clients]) => { if (active) setList({ surveys, client: clients[0] || null }); })
      .catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api, tick]);

  const surveyId = list && (list.surveys.some(s => s.id === choice.survey) ? choice.survey : list.surveys[0]?.id);

  useEffect(() => {
    if (!surveyId) return undefined;
    let active = true;
    setView(current => ({ ...current, loading: true, error: null }));
    loadDashboard(api.clientDashboard, surveyId, choice.cut).then(data => {
      if (!active) return;
      setView({ data, error: null, loading: false, at: new Date() });
      writeView(surveyId, data.cut || '');
    }, e => { if (active) setView({ data: null, error: e, loading: false, at: null }); });
    return () => { active = false; };
  }, [api, surveyId, choice.cut, tick]);

  const accent = readableAccent(list?.client?.brand?.accent);
  const style = accent ? { '--brand': accent, '--brand-deep': accent, '--brand-hover': accent } : undefined;
  const wrap = body => <div className="cice-client" style={style}><Brand client={list?.client} />{body}</div>;

  if (error) return wrap(<p className="cice-alert" role="alert">{messageFor(error)}</p>);
  if (!list) return wrap(<p className="cice-panel" aria-busy="true">Loading your surveys…</p>);
  if (!list.surveys.length) {
    return wrap(<section className="cice-panel cice-empty"><h1 className="cice-title">No surveys yet</h1>
      <p>Your surveys appear here once Indago launches them.</p></section>);
  }

  const survey = list.surveys.find(s => s.id === surveyId);
  const data = view.data && view.data.surveyId === surveyId ? view.data : null;
  const cuts = data?.cuts || survey.cuts || [];
  const cutLabel = cuts.find(cut => cut.id === data?.cut)?.label;
  return wrap(<>
    <header className="cice-page-header">
      <div>
        <p className="cice-eyebrow">{survey.service}</p>
        <h1 className="cice-title">{survey.name}</h1>
        <p className="cice-subtitle">{survey.status === 'live' ? 'Fieldwork is running. Scores update as interviews come in.' : 'Fieldwork has closed.'} A group with too few ratings shows its count only, so no one can be identified.</p>
      </div>
    </header>
    <div className="cice-panel cice-filters">
      {list.surveys.length > 1 && <label className="cice-field cice-field--grow"><span>Survey</span>
        <select value={surveyId} onChange={event => setChoice({ survey: event.target.value, cut: undefined })}>
          {list.surveys.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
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
        <p className="cice-caption" role="status">{view.at && !view.loading ? `Updated ${timeText(view.at)}` : ''}</p>
      </div>
    </div>
    {view.error && <p className="cice-alert" role="alert">{messageFor(view.error)}</p>}
    {!data && !view.error && <p className="cice-panel" aria-busy="true">Loading scores…</p>}
    {data && <DashboardBody data={data} cutLabel={cutLabel} />}
    <Report api={api} survey={survey} saveFile={saveFile} />
  </>);
}
