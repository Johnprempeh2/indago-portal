// Web link and QR self-completion: the parts with no screen, so they can be tested on their own.
// A respondent's place in the survey is kept on their device under the link's token, so they can close the page
// and carry on later from the same link. The server's resume cookie and its one-response checks decide the rest.

export const LINK_TOKEN = /^[A-Za-z0-9_-]{32}$/;
const PREFIX = 'cice-weblink:';

// The token of a respondent page (/s/<token>, or /demo/s/<token> on the demo), or null.
export function linkTokenOf(pathname) {
  const match = /^(?:\/demo)?\/s\/([^/]+)\/?$/.exec(pathname || '');
  return match && LINK_TOKEN.test(match[1]) ? match[1] : null;
}

// { responseId, resumeKey, version, test, finished } for this link on this device, or null.
export function loadResponse(storage, token) {
  try {
    const kept = JSON.parse(storage?.getItem(PREFIX + token) ?? 'null');
    return kept && typeof kept === 'object' && typeof kept.responseId === 'string' ? kept : null;
  } catch { return null; }
}

// Returns false when the device cannot keep it (private browsing, full storage); the survey still works,
// it just cannot be picked up again after the page closes.
export function saveResponse(storage, token, value) {
  if (!storage) return false;
  try { storage.setItem(PREFIX + token, JSON.stringify(value)); return true; } catch { return false; }
}

export function forgetResponse(storage, token) {
  try { storage?.removeItem(PREFIX + token); } catch { /* nothing kept */ }
}

// The client's accent only where white text on it stays readable (WCAG AA, 4.5:1); otherwise null and the
// page keeps Indago's own colour.
export function readableAccent(accent) {
  const hex = /^#([0-9a-f]{6})$/i.exec(accent || '');
  if (!hex) return null;
  const channel = i => {
    const c = parseInt(hex[1].slice(i * 2, i * 2 + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return 1.05 / (luminance + 0.05) >= 4.5 ? accent.toUpperCase() : null;
}

// What a respondent reads when the survey ends. No path is named: screened out and over quota both just thank them.
export const END_TEXT = {
  complete: 'Thank you. Your answers have been sent.',
  screened_out: 'Thank you for your time. We do not need more answers from you for this survey.',
  over_quota: 'Thank you for your time. We already have enough answers from people like you for this survey.',
};

// Links to the same survey made together (same label, kind and channel) are one batch on screen.
// Open links stand alone; single-use links are usually made for a list, so they group.
export function groupLinks(links) {
  const groups = new Map();
  for (const link of links) {
    const key = link.kind === 'single_use' ? `single|${link.channel}|${link.label}` : link.id;
    if (!groups.has(key)) groups.set(key, { key, label: link.label, kind: link.kind, channel: link.channel, links: [] });
    groups.get(key).links.push(link);
  }
  return [...groups.values()];
}

const cell = value => {
  const text = String(value ?? '');
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

// One row per link, for mail merge or printing.
export function linksCsv(links) {
  const rows = [['label', 'kind', 'channel', 'url', 'active', 'answered']];
  for (const link of links) rows.push([link.label, link.kind, link.channel, link.url, link.active ? 'yes' : 'no', link.responses ?? 0]);
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function checkNewLinks(form) {
  const problems = {};
  if (!form.label.trim()) problems.label = 'Give the link a label, for example "Lobby poster".';
  else if (form.label.trim().length > 200) problems.label = 'Keep the label under 200 characters.';
  if (form.kind === 'single_use') {
    const count = Number(form.count);
    if (!Number.isInteger(count) || count < 1 || count > 500) problems.count = 'Make between 1 and 500 links at a time.';
  }
  return problems;
}
