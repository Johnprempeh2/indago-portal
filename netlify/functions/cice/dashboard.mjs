import { choicesOf, loopFor, reportingOf, scaleFor } from '../../../src/cice/logic.mjs';
import { fail, json } from './http.mjs';

// The live dashboard (contract "API shape" on GRE-7883, section 7). Scores are worked out here, from complete
// responses, and the 30-interview hold is applied here too: a cut with fewer ratings than MIN_BASE gets its count and
// no score, so a held score never leaves the server.
//   CSAT: % in the top two points of its scale, and the mean. Loyalty: % in the top two points.
//   NPS: % scoring 9 or 10 minus % scoring 0 to 6.

export const MIN_BASE = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const notFound = () => fail(404, 'not_found', 'This was not found.');
const invalid = error => fail(400, 'invalid_request', error);

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const percent = (part, whole) => Math.round((part / whole) * 100);

// One rating per complete interview, or one per iteration when the measures repeat in a loop. `view` reads like the
// answers of a single pass: the interview's answers with that iteration's on top.
function ratingsOf(answers, loop) {
  if (!loop) return [{ view: answers, iteration: null }];
  const passes = isObject(answers[loop]) ? Object.entries(answers[loop]) : [];
  return passes.filter(([code, inner]) => /^-?\d{1,9}$/.test(code) && isObject(inner))
    .map(([code, inner]) => ({ view: { ...answers, ...inner }, iteration: Number(code) }));
}

const tally = () => ({ base: 0, csat: { n: 0, top: 0, sum: 0 }, loyalty: { n: 0, top: 0 }, nps: { n: 0, promoters: 0, detractors: 0 } });

function add(cell, values) {
  if (!Object.values(values).some(value => value !== null)) return;
  cell.base += 1;
  const { csat, loyalty, nps } = values;
  if (csat) { cell.csat.n += 1; cell.csat.sum += csat.value; if (csat.top) cell.csat.top += 1; }
  if (loyalty) { cell.loyalty.n += 1; if (loyalty.top) cell.loyalty.top += 1; }
  if (nps) {
    cell.nps.n += 1;
    if (nps.value >= 9) cell.nps.promoters += 1;
    else if (nps.value <= 6) cell.nps.detractors += 1;
  }
}

// A measure's score, or only its count when there are too few ratings to show one.
function scored(measure, counts) {
  if (counts.n < MIN_BASE) return { n: counts.n, held: true };
  if (measure === 'csat') return { n: counts.n, held: false, topTwo: percent(counts.top, counts.n), mean: Math.round((counts.sum / counts.n) * 100) / 100 };
  if (measure === 'loyalty') return { n: counts.n, held: false, topTwo: percent(counts.top, counts.n) };
  const promoters = percent(counts.promoters, counts.n);
  const detractors = percent(counts.detractors, counts.n);
  return { n: counts.n, held: false, score: promoters - detractors, promoters, passives: 100 - promoters - detractors, detractors };
}

// `hide` holds a cell, or single measures in it, on top of the 30-interview hold (complementary holds below).
function cellOut(key, label, counts, used, hide = {}) {
  const held = counts.base < MIN_BASE || Boolean(hide.all);
  const measures = {};
  for (const measure of ['csat', 'loyalty', 'nps']) {
    measures[measure] = !used[measure] ? null : held || hide[measure] ? { n: counts[measure].n, held: true }
      : scored(measure, counts[measure]);
  }
  return { key, label, base: counts.base, held, measures };
}

// One held group can be worked out as the total minus the groups shown. When exactly one hidden group has ratings
// (a held cell, or the ratings that fall in no cell because the cut was not answered) and it is under 30, the
// smallest shown cell is held too. Returns that cell's index, or -1.
function partnerFor(ns, hidden, rest) {
  const hiddenNs = [...ns.filter((n, index) => hidden[index] && n > 0), ...(rest > 0 ? [rest] : [])];
  if (hiddenNs.length !== 1 || hiddenNs[0] >= MIN_BASE) return -1;
  let pick = -1;
  ns.forEach((n, index) => { if (!hidden[index] && n > 0 && (pick < 0 || n < ns[pick])) pick = index; });
  return pick;
}

// Complementary holds for a cut, first on whole cells, then on each measure.
function complementaryHolds(total, cells, used) {
  const hides = cells.map(cell => ({ all: cell.base < MIN_BASE }));
  const sum = ns => ns.reduce((all, n) => all + n, 0);
  const bases = cells.map(cell => cell.base);
  const whole = partnerFor(bases, hides.map(hide => hide.all), total.base - sum(bases));
  if (whole >= 0) hides[whole].all = true;
  for (const measure of ['csat', 'loyalty', 'nps']) {
    if (!used[measure]) continue;
    const ns = cells.map(cell => cell[measure].n);
    const hidden = cells.map((cell, index) => hides[index].all || ns[index] < MIN_BASE);
    const partner = partnerFor(ns, hidden, total[measure].n - sum(ns));
    if (partner >= 0) hides[partner][measure] = true;
  }
  return hides;
}

// The dashboard for one survey. `def` is its newest locked version (ids and codes never change between versions);
// `rows` are the answers of its complete responses; `cut` is a cut id from `reportingOf(def).cuts`, or null.
// `complementary` adds the complementary holds (client viewers get them; staff see every cell of 30 or more).
export function summarise(def, rows, cut = null, { complementary = false } = {}) {
  const reporting = reportingOf(def);
  const { measures, loop } = reporting;
  const scales = Object.fromEntries(Object.entries(measures).map(([measure, id]) => [measure,
    id ? scaleFor((def.questions ?? []).find(question => question.id === id)) : null]));
  const groups = cut === null ? [] : cut === loop ? loopFor(def, measures.csat ?? measures.loyalty ?? measures.nps).iterations
    : choicesOf(def, cut);
  const cells = new Map(groups.map(group => [group.code, tally()]));
  const total = tally();

  for (const answers of rows) {
    if (!isObject(answers)) continue;
    for (const { view, iteration } of ratingsOf(answers, loop)) {
      const values = {};
      for (const [measure, id] of Object.entries(measures)) {
        const value = id ? view[id] : undefined;
        const scale = scales[measure];
        values[measure] = scale && typeof value === 'number' && Number.isInteger(value) && value >= scale.min && value <= scale.max
          ? { value, top: value >= scale.max - 1 } : null;
      }
      add(total, values);
      const group = cut === null ? undefined : cut === loop ? iteration : view[cut];
      if (cells.has(group)) add(cells.get(group), values);
    }
  }

  const used = Object.fromEntries(Object.entries(measures).map(([measure, id]) => [measure, Boolean(id)]));
  const labelOf = id => (def.questions ?? []).find(question => question.id === id)?.text ?? id;
  const counted = groups.map(group => cells.get(group.code));
  const hides = complementary ? complementaryHolds(total, counted, used) : counted.map(() => ({}));
  return {
    minBase: MIN_BASE,
    unit: loop ? 'iteration' : 'interview',
    loop,
    measures: Object.fromEntries(Object.entries(measures).map(([measure, id]) => [measure, id ? { question: id, label: labelOf(id) } : null])),
    cuts: reporting.cuts,
    cut,
    base: total.base,
    total: cellOut(null, 'All', total, used),
    cells: groups.map((group, index) => cellOut(group.code, group.label, counted[index], used, hides[index])),
  };
}

// The cut asked for, and the answer keys the dashboard reads for it. Returns { refused } for a bad cut.
function readPlan(definition, url) {
  const reporting = reportingOf(definition);
  const cut = url.searchParams.get('cut') || null;
  if (cut !== null && !reporting.cuts.some(item => item.id === cut)) {
    return { refused: invalid('This survey cannot be cut by that. Use one of the cuts the dashboard lists.') };
  }
  return { cut, keys: answerKeys(reporting, cut ? [cut] : []) };
}

// The answer keys the dashboard reads for these cuts. The measure keys are listed in a loop too:
// cice.client_ratings keeps only them inside each pass.
export const answerKeys = (reporting, cuts) => [...new Set([
  ...(reporting.loop ? [reporting.loop] : []), ...Object.values(reporting.measures).filter(Boolean),
  ...cuts.filter(cut => cut !== reporting.loop),
])];

// GET /surveys/:id/dashboard?cut= for admins, researchers and the survey's supervisors (row-level security decides
// whose responses are read; a survey you cannot see is 404).
export async function handleDashboard(client, surveyId, url) {
  const survey = (await client.query(`SELECT s.id,
      (SELECT v.definition FROM cice.versions v WHERE v.survey_id = s.id ORDER BY v.number DESC LIMIT 1) AS definition,
      (SELECT max(v.number) FROM cice.versions v WHERE v.survey_id = s.id) AS version
    FROM cice.surveys s WHERE s.id = $1`, [surveyId])).rows[0];
  if (!survey) return notFound();
  if (!survey.definition) return invalid('Launch this survey before you open its dashboard.');
  const { cut, keys, refused } = readPlan(survey.definition, url);
  if (refused) return refused;
  // Only the answers the dashboard reads leave the database.
  const { rows } = await client.query(`SELECT (SELECT coalesce(jsonb_object_agg(k, r.answers -> k), '{}'::jsonb)
      FROM unnest($2::text[]) AS k WHERE r.answers ? k) AS answers
    FROM cice.responses r WHERE r.survey_id = $1 AND r.status = 'complete'`, [surveyId, keys]);
  return json({ surveyId, version: survey.version, ...summarise(survey.definition, rows.map(row => row.answers), cut) });
}

const clientSurveyOut = row => ({
  id: row.id, name: row.name, service: row.service, wave: row.wave, status: row.status, closes: row.closes,
  version: row.version, cuts: reportingOf(row.definition).cuts,
  report: row.report_version ? { version: row.report_version, signedAt: row.signed_at } : null,
});

// Client viewers (Release 2): their own client's launched surveys, read through cice.client_surveys() and
// cice.client_ratings() only (migration 0018); they never read responses. Every dashboard view is audited.
//   GET /client/surveys                    → [{ id, name, service, wave, status, closes, version, cuts, report }]
//                                             report: { version, signedAt } of the signed report, or null
//   GET /client/surveys/:id/dashboard?cut= → the staff dashboard's shape, with complementary holds
//   GET /client/surveys/:id/report?format=  → the signed wave report file (report.mjs); 409 until one is signed
export async function handleClient(request, client, member, parts, url, { report } = {}) {
  if (member.role !== 'client_viewer') return fail(403, 'forbidden', 'Your role cannot do this.');
  if (request.method !== 'GET' || parts[1] !== 'surveys') return notFound();
  if (parts.length === 2) {
    const { rows } = await client.query(`SELECT c.id, c.name, c.service, c.wave, c.status, c.closes::text AS closes, c.version,
        c.definition, r.version AS report_version, r.signed_at
      FROM cice.client_surveys() c LEFT JOIN cice.client_reports() r ON r.survey_id = c.id ORDER BY c.name, c.wave`);
    return json(rows.map(clientSurveyOut));
  }
  const surveyId = parts[2];
  if (parts.length !== 4 || !['dashboard', 'report'].includes(parts[3]) || !UUID.test(surveyId)) return notFound();
  if (parts[3] === 'report') return report(client, member, surveyId, url);
  const survey = (await client.query('SELECT id, version, definition FROM cice.client_surveys() WHERE id = $1', [surveyId])).rows[0];
  if (!survey) return notFound();
  const { cut, keys, refused } = readPlan(survey.definition, url);
  if (refused) return refused;
  const { rows } = await client.query('SELECT answers FROM cice.client_ratings($1, $2::text[]) AS answers', [surveyId, keys]);
  await client.query(`INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, 'client_view', $2, $3)`,
    [member.id, surveyId, { cut, version: survey.version }]);
  return json({ surveyId, version: survey.version,
    ...summarise(survey.definition, rows.map(row => row.answers), cut, { complementary: true }) });
}
