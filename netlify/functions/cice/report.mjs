import { reportingOf } from '../../../src/cice/logic.mjs';
import { MIN_BASE, answerKeys, summarise } from './dashboard.mjs';
import { fail } from './http.mjs';
import { fileNameOf } from './exports.mjs';
import { toPdf } from './report-pdf.mjs';
import { formatValue, toPptx } from './report-pptx.mjs';

// The wave report (Release 2): the dashboard's numbers as a PowerPoint file with editable charts, or as a PDF. Built
// on the server from the same summarise() as the live dashboard, so the 30-interview hold (and, for client viewers,
// the complementary holds) apply to the file too. Every download is audited.
//   GET /surveys/:id/report?format=pptx|pdf          admins, researchers and the survey's supervisors
//   GET /client/surveys/:id/report?format=pptx|pdf   client viewers, their own client's launched surveys

const FORMATS = {
  pptx: { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', build: toPptx },
  pdf: { type: 'application/pdf', build: toPdf },
};
const MEASURE_NAMES = { csat: 'CSAT', loyalty: 'Loyalty', nps: 'NPS' };
const MEASURE_AXES = { csat: 'CSAT, % top two', loyalty: 'Loyalty, % top two', nps: 'NPS' };

const notFound = () => fail(404, 'not_found', 'This was not found.');

// The number a chart shows for a measure: % top two, or the NPS score. Null when held.
const valueOf = (measure, scored) => !scored || scored.held ? null : measure === 'nps' ? scored.score : scored.topTwo;

function detailOf(measure, scored) {
  if (!scored || scored.held) return null;
  if (measure === 'csat') return `Mean score ${scored.mean}`;
  if (measure === 'loyalty') return '% in the top two points';
  return `Promoters ${scored.promoters}%, passives ${scored.passives}%, detractors ${scored.detractors}%`;
}

const rowOf = (cell, measures) => ({
  label: cell.label, base: cell.base, held: cell.held || measures.every(m => cell.measures[m.key].held),
  values: Object.fromEntries(measures.map(m => [m.key, valueOf(m.key, cell.measures[m.key])])),
  ns: Object.fromEntries(measures.map(m => [m.key, cell.measures[m.key].n])),
});

// Everything the two file writers draw, worked out once. `rows` are the dashboard's answers of complete responses.
export function reportModel({ survey, version, definition, rows, complementary = false, now = new Date() }) {
  const whole = summarise(definition, rows, null, { complementary });
  const measures = Object.entries(whole.measures).filter(([, measure]) => measure)
    .map(([key, measure]) => ({ key, name: MEASURE_NAMES[key], axis: MEASURE_AXES[key], question: measure.label }));
  const nps = whole.total.measures.nps;
  return {
    title: survey.name,
    subtitle: [survey.service, survey.wave].filter(Boolean).join(' · '),
    version,
    date: now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
    minBase: MIN_BASE,
    unit: whole.unit,
    base: whole.base,
    measures,
    headline: measures.map(m => {
      const scored = whole.total.measures[m.key];
      const value = valueOf(m.key, scored);
      return { key: m.key, name: m.name, question: m.question, n: scored.n, held: value === null,
        value, text: formatValue(m.key, value), detail: detailOf(m.key, scored) };
    }),
    nps: nps && !nps.held ? { promoters: nps.promoters, passives: nps.passives, detractors: nps.detractors, n: nps.n } : null,
    sections: whole.cuts.map(cut => {
      const summary = summarise(definition, rows, cut.id, { complementary });
      return { id: cut.id, label: cut.label, rows: summary.cells.map(cell => rowOf(cell, measures)) };
    }),
  };
}

const reportName = (survey, version, format) => fileNameOf(survey, version, format).replace(/\.(pptx|pdf)$/, `-report.$1`);

function fileResponse(bytes, format, name) {
  return new Response(bytes, {
    headers: {
      'Content-Type': FORMATS[format].type, 'Content-Disposition': `attachment; filename="${name}"`,
      'Content-Length': String(bytes.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    },
  });
}

function formatOf(url) {
  const format = url.searchParams.get('format');
  return Object.hasOwn(FORMATS, format ?? '') ? format : null;
}
const badFormat = () => fail(400, 'invalid_request', 'Ask for format "pptx" (PowerPoint) or "pdf".');

async function buildAndAudit(client, member, survey, rowsSql, rowsArgs, { format, complementary }) {
  const reporting = reportingOf(survey.definition);
  const keys = answerKeys(reporting, reporting.cuts.map(cut => cut.id));
  const { rows } = await client.query(rowsSql, [...rowsArgs, keys]);
  const model = reportModel({ survey, version: survey.version, definition: survey.definition, rows: rows.map(row => row.answers), complementary });
  const bytes = FORMATS[format].build(model);
  await client.query(`INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, 'report_download', $2, $3)`,
    [member.id, survey.id, { format, version: survey.version }]);
  return fileResponse(bytes, format, reportName(survey, survey.version, format));
}

// Staff route. Row-level security decides whose responses are read; a survey you cannot see is 404.
export async function handleReport(client, member, surveyId, url) {
  const format = formatOf(url);
  if (!format) return badFormat();
  const survey = (await client.query(`SELECT s.id, s.name, s.service, s.wave, v.number AS version, v.definition
    FROM cice.surveys s LEFT JOIN LATERAL (SELECT number, definition FROM cice.versions WHERE survey_id = s.id
      ORDER BY number DESC LIMIT 1) v ON true
    WHERE s.id = $1`, [surveyId])).rows[0];
  if (!survey) return notFound();
  if (!survey.definition) return fail(400, 'invalid_request', 'Launch this survey before you download its report.');
  return buildAndAudit(client, member, survey, `SELECT (SELECT coalesce(jsonb_object_agg(k, r.answers -> k), '{}'::jsonb)
      FROM unnest($2::text[]) AS k WHERE r.answers ? k) AS answers
    FROM cice.responses r WHERE r.survey_id = $1 AND r.status = 'complete'`, [surveyId], { format, complementary: false });
}

// Client viewer route: through cice.client_surveys() and cice.client_ratings() only, with complementary holds.
export async function handleClientReport(client, member, surveyId, url) {
  const format = formatOf(url);
  if (!format) return badFormat();
  const survey = (await client.query('SELECT id, name, service, wave, version, definition FROM cice.client_surveys() WHERE id = $1',
    [surveyId])).rows[0];
  if (!survey) return notFound();
  return buildAndAudit(client, member, survey, 'SELECT answers FROM cice.client_ratings($1, $2::text[]) AS answers', [surveyId],
    { format, complementary: true });
}
