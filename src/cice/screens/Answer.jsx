// One question's answer controls, shared by the builder's test mode and the field tablet, so a tester sees
// exactly what an interviewer sees. `shown` is the engine's render() of the question.
import React from 'react';
import { scalePoints } from '../testmode.mjs';

export default function Answer({ question, shown, value, name, onAnswer }) {
  const labelled = { 'aria-labelledby': `${name}-text` };
  const { type } = question;
  if (type === 'info') return null;
  if (type === 'single') {
    return <div className="cice-options" role="radiogroup" {...labelled}>{shown.choices.map(choice => <label key={choice.code} className="cice-option">
      <input type="radio" name={name} checked={value === choice.code} onChange={() => onAnswer(choice.code)} /><span>{choice.label}</span>
    </label>)}</div>;
  }
  if (type === 'multi') {
    const picked = new Set(Array.isArray(value) ? value : []);
    return <div className="cice-options" role="group" {...labelled}>{shown.choices.map(choice => <label key={choice.code} className="cice-option">
      <input type="checkbox" checked={picked.has(choice.code)} onChange={event => onAnswer(shown.choices.map(c => c.code)
        .filter(code => (code === choice.code ? event.target.checked : picked.has(code))))} /><span>{choice.label}</span>
    </label>)}</div>;
  }
  if (type === 'dropdown') {
    return <select className="cice-respondent__input" value={value ?? ''} {...labelled} onChange={event => onAnswer(event.target.value === '' ? undefined : Number(event.target.value))}>
      <option value="">Pick one</option>
      {shown.choices.map(choice => <option key={choice.code} value={choice.code}>{choice.label}</option>)}
    </select>;
  }
  if (type === 'grid') {
    const points = scalePoints(question);
    const given = value && typeof value === 'object' ? value : {};
    return <div className="cice-grid-answer" {...labelled} role="group">
      <p className="cice-scale-ends"><span>{points[0]} {shown.scale?.labels?.[0]}</span><span>{points.at(-1)} {shown.scale?.labels?.[1]}</span></p>
      {(question.rows ?? []).map(row => <div key={row.id} className="cice-grid-answer__row" role="radiogroup" aria-label={row.label}>
        <span className="cice-grid-answer__label">{row.label}</span>
        <Points points={points} name={`${name}-${row.id}`} value={given[row.id]} onPick={point => onAnswer({ ...given, [row.id]: point })} />
      </div>)}
    </div>;
  }
  if (shown.scale) {
    const points = scalePoints(question);
    return <div {...labelled} role="radiogroup">
      <Points points={points} name={name} value={value} onPick={onAnswer} />
      <p className="cice-scale-ends"><span>{points[0]} {shown.scale.labels?.[0]}</span><span>{points.at(-1)} {shown.scale.labels?.[1]}</span></p>
    </div>;
  }
  if (type === 'numeric') {
    return <input className="cice-respondent__input" type="number" {...labelled} value={value ?? ''} min={question.min} max={question.max}
      onChange={event => onAnswer(event.target.value === '' ? undefined : Number(event.target.value))} />;
  }
  if (type === 'comment') {
    return <textarea className="cice-respondent__input" rows={4} maxLength={5000} {...labelled} value={value ?? ''} onChange={event => onAnswer(event.target.value)} />;
  }
  return <input className="cice-respondent__input" maxLength={500} {...labelled} value={value ?? ''} onChange={event => onAnswer(event.target.value)} />;
}

function Points({ points, name, value, onPick }) {
  return <div className="cice-points">{points.map(point => <label key={point} className="cice-point">
    <input type="radio" name={name} checked={value === point} onChange={() => onPick(point)} /><span>{point}</span>
  </label>)}</div>;
}
