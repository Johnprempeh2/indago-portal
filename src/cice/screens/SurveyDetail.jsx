// One survey: its settings and locked versions. The builder, test mode and links join this page
// in the next pull requests.
import React, { useEffect, useState } from 'react';
import { Link, PageHeader, StatusChip, formatDate, progressText, messageFor } from './parts.jsx';

export default function SurveyDetail({ api, id, go, base }) {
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

  const questions = survey.draft?.definition?.questions?.length || 0;
  return <>
    {back}
    <PageHeader eyebrow={`${survey.service}, ${survey.wave}`} title={survey.name} actions={<StatusChip status={survey.status} />} />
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
    <p className="cice-muted cice-next">The question builder and test mode open from this page in the next update.</p>
  </>;
}
