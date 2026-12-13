import { exportLayout, toCsv, toSav } from './export-files.mjs';
import { bodyOf, fail, json } from './http.mjs';

// Exports (contract "API shape" draft 3 on GRE-7883, section 6, "Exports"). POST asks for a file and answers 202 at
// once; the cice-export-background function builds it as the member who asked, under the same row-level security,
// and keeps it in Netlify Blobs. The screen polls GET /exports/:id, then downloads through a signed-in route.
// Every request and every download is audited.

export const EXPORT_STORE = 'cice-exports';
export const MAX_ROWS = 100_000;
// John's decision on GRE-8088: export files are kept this many days after they are built, then deleted.
export const EXPORT_KEEP_DAYS = 30;
const DAY = 86_400_000;
// The daily expiry job deletes at most this many files per run; any more go the next day.
const EXPIRE_BATCH = 500;
const EXPIRED = `This export file was deleted after ${EXPORT_KEEP_DAYS} days. Run the export again.`;
// Not started this long after it was asked for: the background build never ran.
const START_WINDOW = 2 * 60_000;
// Background functions stop after 15 minutes.
const BUILD_WINDOW = 15 * 60_000;
const EXPORTERS = ['admin', 'researcher', 'supervisor'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTENT_TYPES = { csv: 'text/csv; charset=utf-8', sav: 'application/x-spss-sav' };
export const FORMAT_NAMES = { csv: 'CSV', sav: 'SPSS' };

const notFound = () => fail(404, 'not_found', 'This was not found.');
const forbidden = () => fail(403, 'forbidden', 'Your role cannot do this.');
const invalid = error => fail(400, 'invalid_request', error);

const audit = (client, member, action, surveyId, detail) => client.query(
  'INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, $2, $3, $4)', [member.id, action, surveyId, detail]);

export const expiresAtOf = finishedAt => new Date(new Date(finishedAt).getTime() + EXPORT_KEEP_DAYS * DAY);
// A file past its keep date is expired from that moment, even before the daily job deletes it.
const isExpired = (row, now) => Boolean(row.expired_at) || expiresAtOf(row.finished_at).getTime() <= now;

// What the screen sees. A build that never started, or ran past the background limit, reads as failed.
export function exportOut(row, now = Date.now()) {
  const out = { id: row.id, surveyId: row.survey_id, format: row.format, labels: row.labels, version: row.version,
    createdAt: row.created_at };
  if (row.status === 'ready') {
    const expiresAt = expiresAtOf(row.finished_at).toISOString();
    return isExpired(row, now)
      ? { ...out, status: 'expired', rows: row.rows, expiresAt, error: EXPIRED }
      : { ...out, status: 'ready', rows: row.rows, expiresAt, downloadUrl: `/api/cice/exports/${row.id}/file` };
  }
  const age = now - new Date(row.created_at).getTime();
  if (row.status === 'building' && (row.started_at || age <= START_WINDOW) && age <= BUILD_WINDOW) return { ...out, status: 'building' };
  return { ...out, status: 'failed', error: row.status === 'failed' && row.error ? row.error : 'The export stopped before it finished. Start it again.' };
}

// POST /surveys/:id/exports { format, labels?, version? }. Admins, researchers and the survey's supervisors.
export async function createExport(request, client, member, surveyId, deps) {
  if (!EXPORTERS.includes(member.role)) return forbidden();
  const body = await bodyOf(request, 2_000);
  const labels = body.labels ?? 'codes';
  if (Object.keys(body).some(key => !['format', 'labels', 'version'].includes(key)) || !['csv', 'sav'].includes(body.format) ||
      !['codes', 'labels'].includes(labels) || (body.version !== undefined && body.version !== null &&
        !(Number.isSafeInteger(body.version) && body.version >= 1))) {
    return invalid('Send format "csv" or "sav", labels "codes" or "labels", and a version number if you want one version.');
  }
  if (!(await client.query('SELECT 1 FROM cice.surveys WHERE id = $1', [surveyId])).rows.length) return notFound();
  const version = body.version ?? null;
  const locked = await client.query('SELECT 1 FROM cice.versions WHERE survey_id = $1 AND ($2::integer IS NULL OR number = $2) LIMIT 1',
    [surveyId, version]);
  if (!locked.rows.length) {
    return invalid(version === null ? 'Launch this survey before you export it.' : `Version ${version} is not a locked version of this survey.`);
  }
  const { rows } = await client.query(`INSERT INTO cice.exports(survey_id, format, labels, version, created_by)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`, [surveyId, body.format, labels, version, member.id]);
  const exportId = rows[0].id;
  await audit(client, member, 'export', surveyId, { exportId, format: body.format, labels, version });
  // The build starts after commit, so the background function can read the export row.
  return {
    afterCommit: async () => (await deps.startExport(exportId)
      ? json({ exportId }, 202)
      : fail(503, 'server_error', 'The export could not start. Try again.')),
  };
}

// GET /exports/:id and GET /exports/:id/file. Only the tests set deps.now.
export async function handleExports(request, client, member, parts, deps) {
  const now = deps.now?.() ?? Date.now();
  if (!EXPORTERS.includes(member.role)) return forbidden();
  const [, exportId, file] = parts;
  if (request.method !== 'GET' || !UUID.test(exportId ?? '') || parts.length > 3 || (parts.length === 3 && file !== 'file')) return notFound();
  const row = (await client.query(`SELECT id, survey_id, format, labels, version, status, blob_key, file_name, rows, error,
    created_at, started_at, finished_at, expired_at FROM cice.exports WHERE id = $1`, [exportId])).rows[0];
  if (!row) return notFound();
  if (parts.length === 2) return json(exportOut(row, now));

  if (row.status !== 'ready') return fail(409, 'not_ready', 'This export is not ready yet.');
  if (isExpired(row, now)) return fail(410, 'expired', EXPIRED);
  const blob = await deps.exportStore().get(row.blob_key, { type: 'stream' });
  if (!blob) return fail(410, 'gone', 'This export file is no longer kept. Start a new export.');
  await audit(client, member, 'export_download', row.survey_id, { exportId: row.id, format: row.format });
  return new Response(blob, {
    headers: {
      'Content-Type': CONTENT_TYPES[row.format], 'Content-Disposition': `attachment; filename="${row.file_name}"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    },
  });
}

const slug = value => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const fileNameOf = (survey, version, format) =>
  `${(slug(`${survey.name} ${survey.wave}`).slice(0, 80).replace(/-+$/, '') || 'survey')}-${version ? `v${version}` : 'all'}.${format}`;

// Reads one export's survey, definition and finished responses, under the caller's row-level security.
async function readExport(client, job) {
  const survey = (await client.query('SELECT name, wave FROM cice.surveys WHERE id = $1', [job.survey_id])).rows[0];
  const version = (await client.query(`SELECT number, definition FROM cice.versions WHERE survey_id = $1
    AND ($2::integer IS NULL OR number = $2) ORDER BY number DESC LIMIT 1`, [job.survey_id, job.version])).rows[0];
  if (!survey || !version) return null;
  const responses = await client.query(`SELECT r.id, r.channel, r.status, r.version, r.started_at, r.ended_at, r.gps, r.answers,
      m.name AS interviewer
    FROM cice.responses r LEFT JOIN cice.members m ON m.id = r.interviewer_id
    WHERE r.survey_id = $1 AND r.status <> 'partial' AND ($2::integer IS NULL OR r.version = $2)
    ORDER BY r.ended_at, r.id LIMIT $3`, [job.survey_id, job.version, MAX_ROWS + 1]);
  return { survey, definition: version.definition, rows: responses.rows };
}

class ExportProblem extends Error {}

// Runs in the background function. `transaction(work)` runs work(client) as the member who asked, in its own
// committed transaction; it throws if the database step fails. Returns 'ready', 'failed' or 'skipped'.
export async function buildExport(exportId, transaction, store) {
  let job;
  try {
    // Claim the export once, so a repeated call never builds it twice.
    job = await transaction(async client => (await client.query(`UPDATE cice.exports SET started_at = now()
      WHERE id = $1 AND created_by = cice.me() AND status = 'building' AND started_at IS NULL
      RETURNING id, survey_id, format, labels, version`, [exportId])).rows[0] ?? null);
  } catch (error) {
    console.error('CICE export could not start', error?.name);
    return 'failed';
  }
  if (!job) return 'skipped';
  try {
    const data = await transaction(client => readExport(client, job));
    if (!data) throw new ExportProblem('The survey or its version is no longer available to you.');
    if (data.rows.length > MAX_ROWS) {
      throw new ExportProblem(`This export has more than ${MAX_ROWS.toLocaleString('en-GB')} responses. Export one version at a time.`);
    }
    const layout = exportLayout(data.definition);
    const bytes = job.format === 'sav'
      ? toSav(layout, data.rows, { label: `${data.survey.name} ${data.survey.wave}` })
      : toCsv(layout, data.rows, { labels: job.labels === 'labels' });
    const key = `${job.survey_id}/${job.id}.${job.format}`;
    await store.set(key, bytes);
    await transaction(client => client.query(`UPDATE cice.exports SET status = 'ready', blob_key = $2, file_name = $3, bytes = $4,
      rows = $5, finished_at = now() WHERE id = $1 AND status = 'building'`,
    [job.id, key, fileNameOf(data.survey, job.version, job.format), bytes.length, data.rows.length]));
    return 'ready';
  } catch (error) {
    if (!(error instanceof ExportProblem)) console.error('CICE export failed', error?.code || error?.name);
    const message = error instanceof ExportProblem ? error.message : 'The export could not be built. Try again.';
    try {
      await transaction(client => client.query(`UPDATE cice.exports SET status = 'failed', error = $2, finished_at = now()
        WHERE id = $1 AND status = 'building'`, [job.id, message]));
    } catch {
      // The status read reports it as failed once the build window has passed.
    }
    return 'failed';
  }
}

// The daily cice-export-expiry function. Deletes the file of every ready export built more than EXPORT_KEEP_DAYS ago,
// then marks its row expired; the row stays as the record of who exported what. The file goes first, so a failed
// update is simply done again the next day. Safe to run twice: a deleted file is skipped by `expired_at IS NULL`, and
// deleting a missing blob does nothing. `client` runs as the database owner (no member); `now` is only set by tests.
export async function expireExports(client, store, now = Date.now()) {
  const cutoff = new Date(now - EXPORT_KEEP_DAYS * DAY);
  const { rows } = await client.query(`SELECT id, blob_key FROM cice.exports
    WHERE status = 'ready' AND expired_at IS NULL AND finished_at <= $1 ORDER BY finished_at LIMIT $2`, [cutoff, EXPIRE_BATCH]);
  let expired = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await store.delete(row.blob_key);
      expired += (await client.query('UPDATE cice.exports SET expired_at = now() WHERE id = $1 AND expired_at IS NULL', [row.id])).rowCount;
    } catch (error) {
      // One file that cannot go yet never holds up the rest; it is tried again the next day.
      failed += 1;
      console.error('CICE export file not expired', row.id, error?.code || error?.name);
    }
  }
  return { expired, failed };
}
