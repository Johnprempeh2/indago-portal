// One survey: its settings and locked versions, the way into the builder, its web links and QR codes,
// and starting the next wave from a locked version.
import React, { useEffect, useState } from 'react';
import { can } from '../nav.mjs';
import Links from './Links.jsx';
import { Link, PageHeader, StatusChip, formatDate, progressText, messageFor } from './parts.jsx';

export default function SurveyDetail({ api, me, id, go, base }) {
  const [survey, setSurvey] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let active = true;
    setSurvey(null); setError(null);
    api.survey(id).then(result => { if (active) setSurvey(result); }).catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api, id]);

  const back = <Link to="" base={base} go={go} className="cice-back">All surveys</Link>;
  if (error) return <>{back}<p className="cice-alert" role="alert">{error.code === 'not_found' ? 'That survey was not found.' : messageFor(error)}</p></>;
  if (!survey) return <>{back}<p className="cice-panel" aria-busy="true">Loading the survey…</p></>;

  const builder = can(me, 'buildSurvey');
  const editable = builder && survey.status !== 'closed';
  const questions = survey.draft?.definition?.questions?.length || 0;
  return <>
    {back}
    <PageHeader eyebrow={`${survey.service}, ${survey.wave}`} title={survey.name} actions={<>
      <StatusChip status={survey.status} />
      <Link to={`/${id}/build`} base={base} go={go} className={`cice-btn${editable ? '' : ' cice-btn--quiet'}`}>{editable ? 'Open the builder' : 'Read the questions'}</Link>
    </>} />
    <div className="cice-grid">
      <section className="cice-panel" aria-labelledby="survey-settings">
        <h2 id="survey-settings" className="cice-panel__title">Settings</h2>
        <dl className="cice-kv">
          <dt>Interviews</dt><dd className="cice-mono">{progressText(survey)}</dd>
          <dt>Closes</dt><dd>{survey.closes ? formatDate(survey.closes) : 'Not set'}</dd>
          <dt>Draft</dt><dd>{questions} {questions === 1 ? 'question' : 'questions'}</dd>
          <dt>Owner</dt><dd>{survey.owner || 'Not recorded'}</dd>
        </dl>
      </section>
      <section className="cice-panel" aria-labelledby="survey-versions">
        <h2 id="survey-versions" className="cice-panel__title">Locked versions</h2>
        {survey.versions?.length
          ? <ol className="cice-versions">{survey.versions.map(version => <li key={version.number}>
              <span className="cice-mono">v{version.number}</span> locked {formatDate(version.lockedAt)} by {version.lockedBy}
            </li>)}</ol>
          : <p className="cice-muted">Nothing launched yet. Launching locks a version, and interviews always record the version they used.</p>}
      </section>
    </div>
    {can(me, 'manageLinks') && <Links api={api} survey={survey} />}
    {builder && survey.versions?.length > 0 && <NextWave api={api} survey={survey} go={go} />}
  </>;
}

export function checkNextWave(form) {
  const problems = {};
  if (!form.name.trim()) problems.name = 'Give the new wave a survey name.';
  if (!form.wave.trim()) problems.wave = 'Name the wave, for example Wave 4.';
  if (form.target !== '' && !(Number.isInteger(Number(form.target)) && Number(form.target) > 0)) problems.target = 'Use a whole number above 0, or leave it empty.';
  return problems;
}

// "Wave 3" becomes "Wave 4"; anything else is left for the researcher to name.
const followingWave = wave => {
  const match = /^(.*?)(\d+)\s*$/.exec(wave || '');
  return match ? `${match[1]}${Number(match[2]) + 1}` : '';
};

// "Branch experience, wave 2" becomes "Branch experience, wave 3", keeping the name's own capital or not.
const nextName = (name, wave, next) => {
  if (!next) return '';
  const at = name.toLowerCase().indexOf(wave.toLowerCase());
  if (at === -1) return '';
  const lower = name[at] !== name[at].toUpperCase();
  return name.slice(0, at) + (lower ? next[0].toLowerCase() + next.slice(1) : next) + name.slice(at + wave.length);
};

function NextWave({ api, survey, go }) {
  const wave = followingWave(survey.wave);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(() => ({
    name: nextName(survey.name, survey.wave, wave),
    wave, fromVersion: String(survey.currentVersion), target: survey.target ? String(survey.target) : '', closes: '',
  }));
  const [problems, setProblems] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const invalid = key => problems[key] ? { 'aria-invalid': true, 'aria-describedby': `wave-${key}-problem` } : {};
  const field = (key, label, input) => <label className="cice-field">
    <span>{label}</span>{input}
    {problems[key] && <small className="cice-problem" id={`wave-${key}-problem`}>{problems[key]}</small>}
  </label>;

  async function submit(event) {
    event.preventDefault();
    const found = checkNextWave(form);
    setProblems(found);
    if (Object.keys(found).length) return;
    setSaving(true); setError(null);
    try {
      const next = await api.newWave(survey.id, form);
      go(`/${next.id}/build`);
    } catch (e) { setError(e); setSaving(false); }
  }

  return <section className="cice-panel" aria-labelledby="next-wave">
    <h2 id="next-wave" className="cice-panel__title">Next wave</h2>
    {!open
      ? <>
          <p className="cice-muted">Start the next wave with the questions of a locked version. It opens as a new draft, so you can change it before launch, and its codes line up with this wave's.</p>
          <button type="button" className="cice-btn cice-btn--quiet" onClick={() => setOpen(true)}>Start the next wave</button>
        </>
      : <form className="cice-form" onSubmit={submit} noValidate>
          {error && <p className="cice-alert" role="alert">{messageFor(error)}</p>}
          {field('name', 'Survey name', <input value={form.name} onChange={set('name')} maxLength={120} {...invalid('name')} />)}
          <div className="cice-form__row">
            {field('wave', 'Wave', <input value={form.wave} onChange={set('wave')} maxLength={40} {...invalid('wave')} />)}
            {field('fromVersion', 'Copy the questions of', <select value={form.fromVersion} onChange={set('fromVersion')}>
              {survey.versions.map(v => <option key={v.number} value={String(v.number)}>Version {v.number}</option>).reverse()}
            </select>)}
          </div>
          <div className="cice-form__row">
            {field('target', 'Target interviews (optional)', <input inputMode="numeric" value={form.target} onChange={set('target')} {...invalid('target')} />)}
            {field('closes', 'Closes (optional)', <input type="date" value={form.closes} onChange={set('closes')} />)}
          </div>
          <div className="cice-form__actions">
            <button className="cice-btn" disabled={saving}>{saving ? 'Starting…' : 'Start the wave as a draft'}</button>
            <button type="button" className="cice-btn cice-btn--quiet" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
          </div>
        </form>}
  </section>;
}
