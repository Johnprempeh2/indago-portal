// The dashboard body shared by the staff "Results" screen and the client dashboard: headline scores for the whole
// survey, then one row per group of the chosen cut (a branch, a region, a loop pass). The server holds any group or
// score with fewer than 30 ratings and sends only its count, so a held score cannot be shown here by mistake.
import React from 'react';
import { MEASURES, heldCount, measuresOf, partnerHeld, scoreView, unitText } from '../dashboard.mjs';

function Bar({ view, label, measure }) {
  if (!view || view.held) return <span className="cice-bar cice-bar--held" aria-hidden="true" />;
  return <span className={measure === 'nps' ? 'cice-bar cice-bar--zero' : 'cice-bar'} aria-hidden="true" title={`${label}: ${view.text} (${view.n.toLocaleString('en-GB')} ratings)`}>
    <span className="cice-bar__fill" style={{ left: `${view.bar.from}%`, width: `${Math.max(view.bar.to - view.bar.from, 0.5)}%` }} />
  </span>;
}

function Headline({ measure, score, minBase }) {
  const view = scoreView(measure.id, score, minBase);
  return <section className="cice-panel cice-score" data-held={view.held ? 'true' : 'false'} aria-labelledby={`score-${measure.id}`}>
    <h3 id={`score-${measure.id}`} className="cice-score__label">{measure.label}</h3>
    <p className="cice-score__value">{view.held ? <span className="cice-chip cice-chip--hold">Held</span> : view.text}</p>
    <p className="cice-score__detail">{view.detail}</p>
    {!view.held && <Bar view={view} label={measure.short} measure={measure.id} />}
    {!view.held && <p className="cice-caption">{view.n.toLocaleString('en-GB')} ratings. {measure.how}.</p>}
  </section>;
}

export function DashboardBody({ data, cutLabel }) {
  const measures = measuresOf(data);
  if (!measures.length) {
    return <section className="cice-panel cice-empty"><h2>No scores in this survey</h2>
      <p>The dashboard shows satisfaction, NPS and loyalty questions. This survey has none of them.</p></section>;
  }
  const held = heldCount(data);
  return <>
    <h2 className="cice-section-title">Whole survey <span className="cice-muted">· {unitText(data, data.base)}</span></h2>
    <div className="cice-scores">
      {measures.map(measure => <Headline key={measure.id} measure={measure} score={data.total.measures[measure.id]} minBase={data.minBase} />)}
    </div>
    {data.cut && <section className="cice-panel cice-cut" aria-labelledby="cut-title">
      <p className="cice-eyebrow">Cut by</p>
      <h2 id="cut-title" className="cice-panel__title">{cutLabel || 'Group'}</h2>
      <table className="cice-table cice-cut__table">
        <thead><tr>
          <th scope="col">Group</th>
          <th scope="col" className="cice-num">Base</th>
          {measures.map(measure => <th key={measure.id} scope="col">{measure.short}</th>)}
        </tr></thead>
        <tbody>
          {data.cells.map(cell => <tr key={String(cell.key)} data-held={cell.held ? 'true' : 'false'}>
            <th scope="row">{cell.label}</th>
            <td className="cice-num" data-label="Base">{cell.base.toLocaleString('en-GB')}</td>
            {measures.map(measure => {
              const view = scoreView(measure.id, cell.measures[measure.id], data.minBase);
              return <td key={measure.id} data-label={measure.short} className="cice-cut__score">
                {view.held
                  ? <span className="cice-cut__held"><span className="cice-chip cice-chip--hold">Held</span> <small>{view.n.toLocaleString('en-GB')} ratings</small></span>
                  : <span className="cice-cut__value">{view.text}</span>}
                <Bar view={view} label={`${cell.label} ${measure.short}`} measure={measure.id} />
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
      <p className="cice-caption">
        {held ? `${held} ${held === 1 ? 'group is' : 'groups are'} held: fewer than ${data.minBase} ratings, so only the count is shown. ` : ''}
        {partnerHeld(data) ? `A larger group is held too, so a held group's score cannot be worked out from the total. ` : ''}
        Scores count complete interviews only. {MEASURES.filter(m => data.measures[m.id]).map(m => `${m.short}: ${m.how.toLowerCase()}`).join('. ')}.
      </p>
    </section>}
  </>;
}
