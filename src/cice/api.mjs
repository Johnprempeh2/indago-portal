// Browser client for the CICE survey API at /api/cice (contract: "API shape draft 3", GRE-7883).
// Every error carries the server's `code`, so a screen can tell `stale` from `sign_in` without
// reading the sentence. The server enforces every permission; this file only calls it.

export class CiceError extends Error {
  constructor(message, status, code, problems) {
    super(message);
    this.status = status;
    this.code = code;
    this.problems = problems;
  }
}

function caller(fetcher) {
  return async (method, path, body) => {
    const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetcher(`/api/cice/${path}`, init);
    } catch {
      throw new CiceError('The survey service could not be reached. Check your connection and try again.', 0, 'offline');
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new CiceError(result.error || 'The survey service could not complete that request.', response.status, result.code || 'unknown', result.problems);
    }
    return result;
  };
}

export function makeCiceApi(fetcher = (...args) => fetch(...args)) {
  const call = caller(fetcher);
  // A file download: { blob, disposition }, or the server's error as a CiceError.
  const file = async path => {
    let response;
    try {
      response = await fetcher(`/api/cice/${path}`, { method: 'GET', credentials: 'same-origin' });
    } catch {
      throw new CiceError('The survey service could not be reached. Check your connection and try again.', 0, 'offline');
    }
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new CiceError(result.error || 'The file could not be downloaded.', response.status, result.code || 'unknown');
    }
    return { blob: await response.blob(), disposition: response.headers.get('Content-Disposition') };
  };
  const query = params => {
    const pairs = Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '');
    return pairs.length ? `?${new URLSearchParams(pairs)}` : '';
  };
  return {
    me: () => call('GET', 'me'),
    clients: () => call('GET', 'clients'),
    surveys: ({ clientId, status } = {}) => call('GET', `surveys${query({ clientId, status })}`),
    survey: id => call('GET', `surveys/${encodeURIComponent(id)}`),
    createSurvey: ({ clientId, name, service, wave, target, closes }) => call('POST', 'surveys', {
      clientId, name, service, wave,
      ...(target ? { target: Number(target) } : {}),
      ...(closes ? { closes } : {}),
    }),
    version: (id, number) => call('GET', `surveys/${encodeURIComponent(id)}/versions/${encodeURIComponent(number)}`),
    saveDraft: (id, { rowVersion, definition }) => call('PUT', `surveys/${encodeURIComponent(id)}/draft`, { rowVersion, definition }),
    launch: (id, rowVersion) => call('POST', `surveys/${encodeURIComponent(id)}/launch`, { rowVersion }),
    newWave: (id, { name, wave, fromVersion, target, closes }) => call('POST', `surveys/${encodeURIComponent(id)}/waves`, {
      name, wave,
      ...(fromVersion ? { fromVersion: Number(fromVersion) } : {}),
      ...(target ? { target: Number(target) } : {}),
      ...(closes ? { closes } : {}),
    }),
    // Web links and QR codes (admins and researchers).
    links: id => call('GET', `surveys/${encodeURIComponent(id)}/links`),
    makeLinks: (id, { kind, channel, label, count }) => call('POST', `surveys/${encodeURIComponent(id)}/links`, {
      kind, channel, label: label.trim(), ...(kind === 'single_use' ? { count: Number(count) } : {}),
    }),
    setLinkActive: (id, linkId, active) => call('PATCH', `surveys/${encodeURIComponent(id)}/links/${encodeURIComponent(linkId)}`, { active }),
    // Exports (admins, researchers and the survey's supervisors). The server builds the file in the background.
    startExport: (id, body) => call('POST', `surveys/${encodeURIComponent(id)}/exports`, body),
    exportStatus: exportId => call('GET', `exports/${encodeURIComponent(exportId)}`),
    exportFile: exportId => file(`exports/${encodeURIComponent(exportId)}/file`),
    // Live dashboard (admins, researchers and the survey's supervisors). The server applies the 30-rating hold.
    dashboard: (id, cut) => call('GET', `surveys/${encodeURIComponent(id)}/dashboard${query({ cut })}`),
    // Wave report (GRE-8103): the live report to review, and its sign-off. Signing freezes the newest version's report
    // as client viewers will see it; signing again replaces it; withdrawing takes it away from clients.
    report: (id, format) => file(`surveys/${encodeURIComponent(id)}/report${query({ format })}`),
    reportStatus: id => call('GET', `surveys/${encodeURIComponent(id)}/report/status`),
    signOff: (id, version) => call('POST', `surveys/${encodeURIComponent(id)}/report/sign-off`, { version }),
    withdrawSignOff: id => call('DELETE', `surveys/${encodeURIComponent(id)}/report/sign-off`),
    // Client viewers: their own client's launched surveys, the dashboard with complementary holds, and the signed
    // wave report only (409 not_signed_off until Indago signs one off). No response data and no exports.
    clientSurveys: () => call('GET', 'client/surveys'),
    clientDashboard: (id, cut) => call('GET', `client/surveys/${encodeURIComponent(id)}/dashboard${query({ cut })}`),
    clientReport: (id, format) => file(`client/surveys/${encodeURIComponent(id)}/report${query({ format })}`),
    // Field tablet (interviewers only).
    assignments: () => call('GET', 'field/assignments'),
    sync: ({ deviceId, pendingCount, interviews }) => call('POST', 'field/sync', { deviceId, pendingCount, interviews }),
  };
}

// The respondent's side of a web link or QR code: no sign-in. The server keeps a resume cookie for the link's own
// path, and checks consent, one response per browser (one in all for a single-use link) and every answer.
export function makePublicSurveyApi(fetcher = (...args) => fetch(...args)) {
  const call = caller(fetcher);
  const at = token => `public/${encodeURIComponent(token)}`;
  return {
    survey: token => call('GET', at(token)),
    start: (token, resumeKey) => call('POST', `${at(token)}/start`, { consent: true, ...(resumeKey ? { resumeKey } : {}) }),
    save: (token, { responseId, resumeKey, answers, done = false }) => call('POST', `${at(token)}/save`, { responseId, resumeKey, answers, done }),
  };
}
