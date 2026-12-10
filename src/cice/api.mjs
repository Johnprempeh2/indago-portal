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

export function makeCiceApi(fetcher = (...args) => fetch(...args)) {
  const call = async (method, path, body) => {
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
    // Field tablet (interviewers only).
    assignments: () => call('GET', 'field/assignments'),
    sync: ({ deviceId, pendingCount, interviews }) => call('POST', 'field/sync', { deviceId, pendingCount, interviews }),
  };
}
