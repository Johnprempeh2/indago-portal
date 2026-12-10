// Create a survey: client, name, service and wave, with an optional target and close date.
// The server creates it as a draft with an empty definition; the builder opens it next.
import React, { useEffect, useState } from 'react';
import { Link, PageHeader, messageFor } from './parts.jsx';

export function checkNewSurvey(form) {
  const problems = {};
  if (!form.clientId) problems.clientId = 'Choose the client.';
  if (!form.name.trim()) problems.name = 'Give the survey a name.';
  if (!form.service.trim()) problems.service = 'Say which service it measures.';
  if (!form.wave.trim()) problems.wave = 'Name the wave, for example Wave 1.';
  if (form.target !== '' && !(Number.isInteger(Number(form.target)) && Number(form.target) > 0)) problems.target = 'Use a whole number above 0, or leave it empty.';
  return problems;
}

export default function NewSurvey({ api, go, base }) {
  const [clients, setClients] = useState(null);
  const [form, setForm] = useState({ clientId: '', name: '', service: '', wave: 'Wave 1', target: '', closes: '' });
  const [problems, setProblems] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api.clients().then(list => { if (active) { setClients(list); if (list.length === 1) setForm(f => ({ ...f, clientId: list[0].id })); } })
      .catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api]);

  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  async function submit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const found = checkNewSurvey(form);
    setProblems(found);
    if (Object.keys(found).length) {
      setTimeout(() => formElement.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    setSaving(true); setError(null);
    try {
      const survey = await api.createSurvey(form);
      go(`/${survey.id}/build`);
    } catch (e) {
      setError(e); setSaving(false);
    }
  }
  const field = (key, label, input, hint) => <label className="cice-field">
    <span>{label}</span>
    {input}
    {hint && !problems[key] && <small className="cice-hint">{hint}</small>}
    {problems[key] && <small className="cice-problem" id={`${key}-problem`}>{problems[key]}</small>}
  </label>;
  const invalid = key => problems[key] ? { 'aria-invalid': true, 'aria-describedby': `${key}-problem` } : {};

  return <>
    <PageHeader eyebrow="Surveys" title="Create a survey" subtitle="It starts as a draft. You build the questions next, then launch and lock a version." />
    <form className="cice-panel cice-form" onSubmit={submit} noValidate>
      {error && <p className="cice-alert" role="alert">{messageFor(error)}</p>}
      {field('clientId', 'Client', <select value={form.clientId} onChange={set('clientId')} disabled={!clients} {...invalid('clientId')}>
        <option value="">{clients ? 'Choose a client' : 'Loading clients…'}</option>
        {(clients || []).map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
      </select>)}
      {field('name', 'Survey name', <input value={form.name} onChange={set('name')} maxLength={120} {...invalid('name')} />, 'For example: Branch experience, wave 3')}
      {field('service', 'Service', <input value={form.service} onChange={set('service')} maxLength={80} {...invalid('service')} />, 'The service it measures, for example Branch experience')}
      {field('wave', 'Wave', <input value={form.wave} onChange={set('wave')} maxLength={40} {...invalid('wave')} />)}
      <div className="cice-form__row">
        {field('target', 'Target interviews (optional)', <input inputMode="numeric" value={form.target} onChange={set('target')} {...invalid('target')} />)}
        {field('closes', 'Closes (optional)', <input type="date" value={form.closes} onChange={set('closes')} />)}
      </div>
      <div className="cice-form__actions">
        <button className="cice-btn" disabled={saving}>{saving ? 'Creating…' : 'Create the draft'}</button>
        <Link to="" base={base} go={go} className="cice-btn cice-btn--quiet">Cancel</Link>
      </div>
    </form>
  </>;
}
