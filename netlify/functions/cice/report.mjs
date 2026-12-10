import { reportingOf } from '../../../src/cice/logic.mjs';
import { MIN_BASE, answerKeys, summarise } from './dashboard.mjs';
import { bodyOf, fail, json } from './http.mjs';
import { fileNameOf } from './exports.mjs';
import { toPdf } from './report-pdf.mjs';
import { formatValue, toPptx } from './report-pptx.mjs';

// The wave report (Release 2): the dashboard's numbers as a PowerPoint file with editable charts, or as a PDF. Built
// on the server from the same summarise() as the live dashboard, so the 30-interview hold (and, for client viewers,
// the complementary holds) apply to the file too. Every download is audited.
//   GET /surveys/:id/report?format=pptx|pdf          admins, researchers and the survey's supervisors (live numbers)
//   GET /surveys/:id/report/status                   the same people: { signedOff, latestVersion }
//   POST /surveys/:id/report/sign-off { version }    admins and researchers: freeze and sign the newest version's report
//   DELETE /surveys/:id/report/sign-off              admins and researchers: withdraw it
//   GET /client/surveys/:id/report?format=pptx|pdf   client viewers, their own client's surveys, signed report only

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

// The report's numbers from the staff view of the responses (row-level security decides whose are read).
async function staffModel(client, survey, { complementary, now }) {
  const reporting = reportingOf(survey.definition);
  const keys = answerKeys(reporting, reporting.cuts.map(cut => cut.id));
  const { rows } = await client.query(`SELECT (SELECT coalesce(jsonb_object_agg(k, r.answers -> k), '{}'::jsonb)
      FROM unnest($2::text[]) AS k WHERE r.answers ? k) AS answers
    FROM cice.responses r WHERE r.survey_id = $1 AND r.status = 'complete'`, [survey.id, keys]);
  return reportModel({ survey, version: survey.version, definition: survey.definition, rows: rows.map(row => row.answers), complementary, now });
}

async function fileAndAudit(client, member, survey, model, format) {
  const bytes = FORMATS[format].build(model);
  await client.query(`INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, 'report_download', $2, $3)`,
    [member.id, survey.id, { format, version: model.version }]);
  return fileResponse(bytes, format, reportName(survey, model.version, format));
}

const STAFF_SURVEY = `SELECT s.id, s.name, s.service, s.wave, v.number AS version, v.definition
  FROM cice.surveys s LEFT JOIN LATERAL (SELECT number, definition FROM cice.versions WHERE survey_id = s.id
    ORDER BY number DESC LIMIT 1) v ON true
  WHERE s.id = $1`;

// Staff route. Row-level security decides whose responses are read; a survey you cannot see is 404.
export async function handleReport(client, member, surveyId, url) {
  const format = formatOf(url);
  if (!format) return badFormat();
  const survey = (await client.query(STAFF_SURVEY, [surveyId])).rows[0];
  if (!survey) return notFound();
  if (!survey.definition) return fail(400, 'invalid_request', 'Launch this survey before you download its report.');
  return fileAndAudit(client, member, survey, await staffModel(client, survey, { complementary: false }), format);
}

async function signOffOf(client, surveyId) {
  const row = (await client.query(`SELECT r.version, r.signed_at, r.model -> 'base' AS base, m.name, m.email
    FROM cice.report_sign_offs r LEFT JOIN cice.members m ON m.id = r.signed_by WHERE r.survey_id = $1`, [surveyId])).rows[0];
  // `by` is null for supervisors: like a survey's owner, they cannot read the signer's member row.
  return row ? { version: row.version, by: row.name || row.email || null, at: row.signed_at, base: row.base } : null;
}

const statusOf = async (client, survey) => json({ signedOff: await signOffOf(client, survey.id), latestVersion: survey.version ?? null });

// Sign-off (GRE-8103): the report of the newest locked version is frozen as the client viewer would see it (with
// complementary holds) and signed. Client viewers get only that file, however many responses come in after. Signing
// again replaces it; withdrawing takes it away from clients. Both are audited. `canSign` is the caller's role check.
export async function handleSignOff(request, client, member, surveyId, action, canSign) {
  if (action === 'status' && request.method === 'GET') {
    const survey = (await client.query(STAFF_SURVEY, [surveyId])).rows[0];
    return survey ? statusOf(client, survey) : notFound();
  }
  if (action !== 'sign-off' || !['POST', 'DELETE'].includes(request.method)) return notFound();
  if (!canSign) return fail(403, 'forbidden', 'Your role cannot do this.');
  // Lock the survey so a launch cannot land between the version check and the sign-off. Closed surveys are signed too.
  if (!(await client.query('SELECT id FROM cice.surveys WHERE id = $1 FOR UPDATE', [surveyId])).rows.length) return notFound();
  const survey = (await client.query(STAFF_SURVEY, [surveyId])).rows[0];
  if (request.method === 'DELETE') {
    const removed = await client.query('DELETE FROM cice.report_sign_offs WHERE survey_id = $1 RETURNING version', [surveyId]);
    if (!removed.rowCount) return fail(404, 'not_signed_off', 'This report is not signed off.');
    await client.query(`INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, 'report_withdraw', $2, $3)`,
      [member.id, surveyId, { version: removed.rows[0].version }]);
    return statusOf(client, survey);
  }
  const body = await bodyOf(request, 1_000);
  if (!Number.isSafeInteger(body.version) || body.version < 1) return fail(400, 'invalid_request', 'Send the version you reviewed.');
  if (!survey.definition) return fail(400, 'invalid_request', 'Launch this survey before you sign off its report.');
  if (body.version !== survey.version) {
    return fail(409, 'stale', `Version ${survey.version} is the newest. Review its report, then sign it off.`, { latestVersion: survey.version });
  }
  const model = await staffModel(client, survey, { complementary: true });
  await client.query(`INSERT INTO cice.report_sign_offs(survey_id, version, model, signed_by, signed_at) VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (survey_id) DO UPDATE SET version = excluded.version, model = excluded.model, signed_by = excluded.signed_by,
      signed_at = excluded.signed_at`, [surveyId, survey.version, model, member.id]);
  await client.query(`INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, 'report_sign_off', $2, $3)`,
    [member.id, surveyId, { version: survey.version, base: model.base }]);
  return statusOf(client, survey);
}

// Client viewer route: through cice.client_surveys() and cice.client_reports() only. Serves the signed report as it
// was signed; 409 until a version is signed off.
export async function handleClientReport(client, member, surveyId, url) {
  const format = formatOf(url);
  if (!format) return badFormat();
  const survey = (await client.query('SELECT id, name, service, wave FROM cice.client_surveys() WHERE id = $1', [surveyId])).rows[0];
  if (!survey) return notFound();
  const signed = (await client.query('SELECT model FROM cice.client_reports() WHERE survey_id = $1', [surveyId])).rows[0];
  if (!signed) return fail(409, 'not_signed_off', 'This report is not ready yet. It opens here once it is signed off.');
  return fileAndAudit(client, member, survey, signed.model, format);
}
