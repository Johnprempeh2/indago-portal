// The export screen's own logic (contract "API shape draft 3", GRE-7883, section 6): which surveys can be exported,
// the request it sends, how often it asks whether a file is ready, and the list it keeps while the tab is open.
// The server builds every file in the background and checks every permission; nothing here decides access.

export const FORMATS = {
  csv: { label: 'CSV', hint: 'Opens in Excel, Google Sheets or any analysis tool.' },
  sav: { label: 'SPSS (.sav)', hint: 'Question text and answer labels are kept inside the file.' },
};

// Only a launched survey has locked versions to export.
export function exportableSurveys(surveys) {
  return surveys.filter(survey => survey.status !== 'draft' && Number.isInteger(survey.currentVersion) && survey.currentVersion >= 1);
}

// The body for POST /surveys/:id/exports. A CSV can show codes or labels; an SPSS file always keeps codes with
// their labels, so it is sent as codes. `version` is left out for every version.
export function exportRequest(form) {
  const body = { format: form.format, labels: form.format === 'csv' ? form.labels : 'codes' };
  if (form.version) body.version = Number(form.version);
  return body;
}

export function checkExport(form, surveys) {
  const problems = {};
  const survey = surveys.find(item => item.id === form.surveyId);
  if (!survey) problems.surveyId = 'Choose a launched survey.';
  else if (form.version && !(Number(form.version) >= 1 && Number(form.version) <= survey.currentVersion)) problems.version = 'Choose one of this survey\'s versions.';
  if (!FORMATS[form.format]) problems.format = 'Choose CSV or SPSS.';
  if (form.format === 'csv' && !['codes', 'labels'].includes(form.labels)) problems.labels = 'Choose codes or labels.';
  return problems;
}

// Ask often at first (small exports are ready in seconds), then less often. The server reports a build that ran
// past its limit as failed, so polling always ends.
export function pollDelay(elapsedMs) {
  if (elapsedMs < 20_000) return 1_500;
  if (elapsedMs < 120_000) return 4_000;
  return 10_000;
}

// "Kept until 12 Jan 2027": the server deletes each file on that day (EXPORT_KEEP_DAYS after it was built).
export function keptUntilText(expiresAt) {
  const date = expiresAt ? new Date(expiresAt) : null;
  return date && !Number.isNaN(date.getTime())
    ? `Kept until ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '';
}

export function versionText(version) {
  return version ? `Version ${version}` : 'Every version';
}

// 'attachment; filename="branch-experience-wave-3-v2.csv"' gives the name. Anything odd falls back to a plain name.
export function fileNameOf(disposition, fallback) {
  const match = /filename="([^"\\/]+)"/.exec(disposition || '');
  return match ? match[1] : fallback;
}

// Exports started in this tab, newest first, so a reload keeps polling and can still download them. Only ids are
// kept (in sessionStorage, which ends with the tab): names and counts come back from the server.
const KEY = 'cice-exports';
const MAX_KEPT = 20;

export function keptExports(storage) {
  try {
    const list = JSON.parse(storage?.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter(item => typeof item?.id === 'string' && typeof item?.surveyId === 'string').slice(0, MAX_KEPT) : [];
  } catch {
    return [];
  }
}

export function keepExports(storage, list) {
  try {
    storage?.setItem(KEY, JSON.stringify(list.slice(0, MAX_KEPT).map(({ id, surveyId }) => ({ id, surveyId }))));
  } catch {
    // A browser that cannot store only loses the list on reload.
  }
}
