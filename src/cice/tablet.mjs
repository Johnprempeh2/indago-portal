// The field tablet's offline store and sync (contract "API shape" draft 3 on GRE-7883, section 6).
// Everything an interviewer needs offline sits in one record per member on the device:
//   { deviceId, assignments, interviews, current, lastSyncAt, synced }
// `assignments` is the last GET field/assignments; `interviews` are finished interviews not yet on the server
// (state 'pending', or 'rejected' with the server's reason); `current` is the interview on screen, so a reload
// or a flat battery mid-interview resumes it. Each interview keeps the uuid the tablet gave it, so a retried
// sync is a no-op on the server. The server re-runs the engine; nothing here is trusted by it.
import { quotaFor } from './logic.mjs';
import { startTest } from './testmode.mjs';

const KEY = 'cice.tablet.v1';
const DEVICE_KEY = 'cice.tablet.device';
const ME_KEY = 'cice.tablet.me';
export const BATCH_INTERVIEWS = 50;
// The server takes 1 MB per sync; stay under it with room for the envelope.
export const BATCH_BYTES = 900_000;

const parse = text => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

// Storage is anything with getItem/setItem/removeItem (localStorage on a tablet, a Map wrapper in tests).
export function memoryStorage() {
  const map = new Map();
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}

export function deviceIdOf(storage) {
  let id = storage.getItem(DEVICE_KEY);
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(id ?? '')) {
    id = `tab-${crypto.randomUUID()}`;
    storage.setItem(DEVICE_KEY, id);
  }
  return id;
}

const empty = deviceId => ({ deviceId, assignments: [], interviews: [], current: null, lastSyncAt: null, synced: 0 });

export function loadDevice(storage, memberId) {
  const deviceId = deviceIdOf(storage);
  const saved = parse(storage.getItem(`${KEY}:${memberId}`));
  return saved ? { ...empty(deviceId), ...saved, deviceId } : empty(deviceId);
}

// Throws when the device is full: the screen must say so, not lose the interview.
export function saveDevice(storage, memberId, device) {
  storage.setItem(`${KEY}:${memberId}`, JSON.stringify(device));
}

// The signed-in interviewer, kept so the tablet opens with no connection. Only the fields the shell reads.
export function rememberMe(storage, me) {
  if (!(me?.memberships ?? []).some(m => m.role === 'interviewer')) { storage.removeItem(ME_KEY); return; }
  storage.setItem(ME_KEY, JSON.stringify({ memberId: me.memberId, name: me.name, memberships: me.memberships.filter(m => m.role === 'interviewer') }));
}
export const rememberedMe = storage => parse(storage.getItem(ME_KEY));
export const forgetMe = storage => storage.removeItem(ME_KEY);

export const pendingOf = device => device.interviews.filter(item => item.state === 'pending');
export const rejectedOf = device => device.interviews.filter(item => item.state === 'rejected');

// Quota counts for a new interview: the server's last counts plus this tablet's own completes not yet sent.
export function localCounts(assignment, device) {
  const counts = { ...(assignment.quotaCounts ?? {}) };
  for (const item of pendingOf(device)) {
    if (item.surveyId !== assignment.surveyId || item.status !== 'complete') continue;
    for (const quota of item.quotas ?? []) counts[quota] = (counts[quota] ?? 0) + 1;
  }
  return counts;
}

export function isOpen(assignment, now = Date.now()) {
  return !assignment.closes || Date.parse(`${assignment.closes}T23:59:59Z`) >= now;
}

// New assignments replace the old list. An interview in progress keeps its own copy of the definition.
export const withAssignments = (device, assignments) => ({ ...device, assignments });

export function beginInterview(device, assignment, { gps = false, location = null, now = new Date() } = {}) {
  const definition = assignment.definition;
  const counts = localCounts(assignment, device);
  const test = startTest(definition, counts);
  return {
    ...device,
    current: {
      uuid: crypto.randomUUID(), surveyId: assignment.surveyId, surveyName: assignment.name, version: assignment.version,
      definition, counts, test, startedAt: now.toISOString(),
      consent: { given: true, at: now.toISOString(), ...(definition.consent?.gps ? { gps } : {}) },
      ...(gps && location ? { gps: location } : {}),
    },
  };
}

export const updateCurrent = (device, test) => ({ ...device, current: { ...device.current, test } });
export const abandonCurrent = device => ({ ...device, current: null });

// Moves the finished interview into the queue. `ended` is flow's result, so status is complete,
// screened_out or over_quota; only completes count towards quotas, as on the server.
export function finishCurrent(device, now = new Date()) {
  const { current } = device;
  if (!current?.test?.ended) return device;
  const status = current.test.ended.status;
  const interview = {
    uuid: current.uuid, surveyId: current.surveyId, surveyName: current.surveyName, version: current.version, status,
    startedAt: current.startedAt, endedAt: now.toISOString(), consent: current.consent, answers: current.test.answers,
    ...(current.gps ? { gps: current.gps } : {}),
    quotas: status === 'complete' ? quotaFor(current.definition, current.test.answers) : [],
    state: 'pending',
  };
  return { ...device, current: null, interviews: [...device.interviews, interview] };
}

// What goes to the server: only the fields of the contract.
const wire = ({ uuid, surveyId, version, status, startedAt, endedAt, consent, answers, gps }) =>
  ({ uuid, surveyId, version, status, startedAt, endedAt, consent, answers, ...(gps ? { gps } : {}) });

// Pending interviews in batches of at most 50 and under 1 MB, oldest first.
export function batchesOf(device) {
  const batches = [];
  let batch = [];
  let size = 0;
  for (const item of [...pendingOf(device)].sort((a, b) => a.endedAt.localeCompare(b.endedAt))) {
    const one = wire(item);
    const length = bytes(one);
    if (batch.length && (batch.length >= BATCH_INTERVIEWS || size + length > BATCH_BYTES)) { batches.push(batch); batch = []; size = 0; }
    batch.push(one);
    size += length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

// Applies one sync answer: accepted and duplicate interviews are on the server, so they leave the device;
// rejected ones stay, with the reason, until the interviewer sends them again or removes them.
export function applySync(device, response, now = new Date()) {
  const byUuid = new Map((response.results ?? []).map(result => [result.uuid, result]));
  let synced = device.synced ?? 0;
  const interviews = [];
  for (const item of device.interviews) {
    const result = byUuid.get(item.uuid);
    if (!result || item.state !== 'pending') { interviews.push(item); continue; }
    if (result.status === 'accepted' || result.status === 'duplicate') { synced += 1; continue; }
    interviews.push({ ...item, state: 'rejected', reason: result.reason, message: result.message, problems: result.problems ?? [] });
  }
  const counts = response.quotaCounts ?? {};
  const assignments = device.assignments.map(a => (counts[a.surveyId] ? { ...a, quotaCounts: counts[a.surveyId] } : a));
  return { ...device, interviews, assignments, synced, lastSyncAt: now.toISOString() };
}

export const retryRejected = (device, uuid) =>
  ({ ...device, interviews: device.interviews.map(item => (item.uuid === uuid ? { ...item, state: 'pending', reason: undefined, message: undefined, problems: undefined } : item)) });
export const removeInterview = (device, uuid) => ({ ...device, interviews: device.interviews.filter(item => item.uuid !== uuid) });

// Sends every pending interview, batch by batch. Each answer is applied to the device as it is then
// (`latest()`), so an interview finished while a sync runs is kept, and `persist` saves after every batch,
// so an answer already received is never lost if the next batch fails.
export async function syncAll(api, latest, persist) {
  const batches = batchesOf(latest());
  for (const batch of batches) {
    const response = await api.sync({ deviceId: latest().deviceId, pendingCount: pendingOf(latest()).length, interviews: batch });
    persist(applySync(latest(), response));
  }
  if (!batches.length) {
    // Nothing to send: still tell the server this device checked in, and take fresh quota counts.
    persist(applySync(latest(), await api.sync({ deviceId: latest().deviceId, pendingCount: 0, interviews: [] })));
  }
}

// Short words for the sync state strip.
export function syncState(device, { online, syncing, error }) {
  const pending = pendingOf(device).length;
  if (syncing) return { tone: 'neutral', text: `Sending ${pending} interview${pending === 1 ? '' : 's'}…` };
  if (error?.code === 'sign_in') return { tone: 'hold', text: 'Sign in again to send interviews. They are safe on this tablet.' };
  if (!online || error?.code === 'offline') return { tone: 'hold', text: pending ? `Offline. ${pending} waiting to send.` : 'Offline. You can still interview.' };
  if (error) return { tone: 'hold', text: `Not sent: ${error.message} ${pending} waiting.` };
  if (pending) return { tone: 'hold', text: `${pending} waiting to send.` };
  return { tone: 'good', text: 'Everything is sent.' };
}

