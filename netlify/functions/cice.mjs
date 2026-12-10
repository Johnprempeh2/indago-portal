import { getStore } from '@netlify/blobs';
import { db } from './lib/db.mjs';
import { auth } from './lib/auth.mjs';
import { fail, handleCice } from './cice/api.mjs';
import { EXPORT_STORE } from './cice/exports.mjs';
import { LIMITS, TOKEN, callerKey, handlePublic } from './cice/public.mjs';

// CICE survey platform: its own members, schema and role (contract draft 3, section 1). Not dispatched from indago.mjs,
// so a CICE-only account never passes the portal's indago.members check.
export async function withCiceMember(session, work, pool = db.pool) {
  if (!session?.user?.id || !session.user.email) return fail(401, 'sign_in', 'Sign in to continue.');
  const client = await pool.connect();
  let result;
  try {
    await client.query('BEGIN');
    // Bind this verified Better Auth identity to an existing, active invitation only.
    await client.query(`UPDATE cice.members SET user_id = $1, signed_in_at = now()
      WHERE email = lower($2) AND user_id IS NULL AND active`, [session.user.id, session.user.email]);
    await client.query('SET LOCAL ROLE cice_app');
    await client.query("SELECT set_config('cice.user_id', $1, true)", [session.user.id]);
    const member = (await client.query(`SELECT id, user_id, email, name, role, client_id FROM cice.members
      WHERE id = cice.me()`)).rows[0];
    if (!member) {
      await client.query('ROLLBACK');
      return fail(403, 'forbidden', 'Your account has no CICE invitation.');
    }
    result = await work(client, member);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '42501') return fail(403, 'forbidden', 'Your role cannot do this.');
    if (error.code === '23505' || error.code === '23514' || error.code === '23503') {
      return fail(409, 'stale', 'This change is not allowed. Reload and try again.');
    }
    console.error('CICE request failed', error.code || error.name);
    return fail(500, 'server_error', 'The survey platform could not complete this request. Try again.');
  } finally {
    client.release();
  }
  return result?.afterCommit ? result.afterCommit() : result;
}

async function sendInvite(email, headers) {
  try {
    await auth.api.signInMagicLink({ body: { email, callbackURL: '/portal/indago/surveys' }, headers });
    return true;
  } catch (error) {
    console.error('CICE invite email failed', error.name);
    return false;
  }
}

// Starts the background build of an export as the member who asked: their session cookie goes with the call, only to
// this same site, and the background function checks it again.
async function startExport(exportId, request) {
  try {
    const url = new URL(`/.netlify/functions/cice-export-background?id=${exportId}`, new URL(request.url).origin);
    const response = await fetch(url, { method: 'POST', headers: { cookie: request.headers.get('cookie') ?? '' } });
    return response.ok;
  } catch (error) {
    console.error('CICE export did not start', error.name);
    return false;
  }
}

// Public web link and QR routes: no session. Runs as cice_public with the link's token set, after the rate limit.
export async function withPublicLink(token, ip, action, work, pool = db.pool) {
  const client = await pool.connect();
  let result;
  try {
    // The rate limit commits on its own, so refused and failed calls (a guessed token, say) still count.
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE cice_public');
    const limits = [['any', LIMITS.any], ...(action === 'start' ? [['start', LIMITS.start]] : [])];
    let allowed = true;
    for (const [scope, limit] of limits) {
      const hit = await client.query('SELECT cice.public_hit($1, $2, $3) AS ok', [callerKey(scope, ip), limit.hits, limit.seconds]);
      allowed &&= hit.rows[0].ok;
    }
    await client.query('COMMIT');
    if (!allowed) return fail(429, 'rate_limited', 'Too many tries from this connection. Wait a few minutes and try again.');

    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE cice_public');
    await client.query("SELECT set_config('cice.link_token', $1, true)", [token]);
    result = await work(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505' || error.code === '23514' || error.code === '23503') {
      return fail(409, 'stale', 'This response changed in another tab. Open the survey link again.');
    }
    console.error('CICE public request failed', error.code || error.name);
    return fail(500, 'server_error', 'The survey could not be saved just now. Try again.');
  } finally {
    client.release();
  }
  return result;
}

export default async function handler(request, context) {
  // Release 1 is invited sign-in only: open access refuses every CICE route, the public ones included.
  if (process.env.INDAGO_OPEN_ACCESS === 'true') return fail(403, 'open_access', 'Invited sign-in is required.');
  const route = new URL(request.url).pathname.replace(/^\/api\/cice\/?/, '');
  const publicRoute = route.match(/^public\/([^/]+)(?:\/(start|save))?\/?$/);
  if (route.startsWith('public/') || route === 'public') {
    if (!publicRoute || !TOKEN.test(publicRoute[1])) return fail(404, 'not_found', 'This survey link is not available.');
    const [, token, action] = publicRoute;
    const ip = context?.ip || request.headers.get('x-nf-client-connection-ip');
    return withPublicLink(token, ip, action, client => handlePublic(request, client, token, action));
  }
  const session = await auth.api.getSession({ headers: request.headers });
  return withCiceMember(session, (client, member) =>
    handleCice(request, client, member, route, {
      sendInvite: email => sendInvite(email, request.headers),
      startExport: exportId => startExport(exportId, request),
      exportStore: () => getStore({ name: EXPORT_STORE, consistency: 'strong' }),
    }));
}

export const config = { path: '/api/cice/*' };
