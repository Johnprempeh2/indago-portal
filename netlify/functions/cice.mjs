import { db } from './lib/db.mjs';
import { auth } from './lib/auth.mjs';
import { fail, handleCice } from './cice/api.mjs';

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

export default async function handler(request) {
  // Release 1 is invited sign-in only: open access refuses every CICE route.
  if (process.env.INDAGO_OPEN_ACCESS === 'true') return fail(403, 'open_access', 'Invited sign-in is required.');
  const route = new URL(request.url).pathname.replace(/^\/api\/cice\/?/, '');
  const session = await auth.api.getSession({ headers: request.headers });
  return withCiceMember(session, (client, member) =>
    handleCice(request, client, member, route, { sendInvite: email => sendInvite(email, request.headers) }));
}

export const config = { path: '/api/cice/*' };
