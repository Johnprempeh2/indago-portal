// Response and body helpers shared by the signed-in CICE routes.

export const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
export const fail = (status, code, error, extra = {}) => json({ error, code, ...extra }, status);

export class BadRequest extends Error {}

export async function bodyOf(request, limit) {
  const text = await request.text();
  if (text.length > limit) throw Object.assign(new BadRequest('too large'), { tooLarge: true });
  let body;
  try { body = JSON.parse(text); } catch { throw new BadRequest('bad json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('not an object');
  return body;
}

const DAY = 86_400_000;

// When a survey stops taking answers: when it was closed, or the end of its closing date (Accra time is UTC),
// whichever is first. Null while neither is set.
export function closedAt({ closed_at: closedStamp, closes }) {
  const times = [closedStamp ? new Date(closedStamp).getTime() : null, closes ? Date.parse(`${closes}T00:00:00Z`) + DAY : null]
    .filter(time => time !== null && !Number.isNaN(time));
  return times.length ? new Date(Math.min(...times)) : null;
}
