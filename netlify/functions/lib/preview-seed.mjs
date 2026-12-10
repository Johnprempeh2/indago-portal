import { createHash, timingSafeEqual } from 'node:crypto';
import { ciceUsers, previewLoginAllowed } from './preview-login.mjs';

// Invented client for the preview site only. Real client names never go here.
export const PREVIEW_CLIENT = 'Preview Client (invented)';
const NAMES = { researcher: 'Preview researcher', supervisor: 'Preview supervisor',
  interviewer: 'Preview interviewer', client_viewer: 'Preview client viewer' };

export const passwordKey = role => `INDAGO_TEST_CICE_${role.toUpperCase()}_PASSWORD`;

const digest = value => createHash('sha256').update(value).digest();

// The seed route answers only on the preview host, with preview login on and a one-time token of 32 or more
// characters set on the site. Remove INDAGO_SEED_TOKEN after use; without it the route is a plain 404.
export function seedAllowed(request, env = process.env) {
  const token = env.INDAGO_SEED_TOKEN;
  if (request.method !== 'POST' || !previewLoginAllowed(request, env) || !token || token.length < 32) return false;
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  return timingSafeEqual(digest(given), digest(token));
}

export function cicePasswords(env = process.env) {
  const passwords = Object.fromEntries(Object.keys(ciceUsers).map(role => [role, env[passwordKey(role)]]));
  const values = Object.values(passwords);
  if (values.some(value => !value || value.length < 16) || new Set(values).size !== values.length) {
    throw new Error('Set four distinct CICE preview passwords of at least 16 characters');
  }
  return passwords;
}

// Idempotent: adds the invented client, the four CICE memberships and their password accounts. An existing
// account keeps its password. Runs as the platform owner connection, so it bypasses cice_app's row security.
export async function seedCicePreview(pool, auth, passwords) {
  const client = (await pool.query(`INSERT INTO cice.clients(name) VALUES($1)
    ON CONFLICT (lower(name)) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [PREVIEW_CLIENT])).rows[0];
  const ctx = await auth.$context;
  const created = [];
  for (const [role, email] of Object.entries(ciceUsers)) {
    await pool.query(`INSERT INTO cice.members(email, name, role, client_id) VALUES($1, $2, $3, $4)
      ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, client_id = EXCLUDED.client_id, active = true`,
    [email, NAMES[role], role, role === 'client_viewer' ? client.id : null]);
    if (await ctx.internalAdapter.findUserByEmail(email)) continue;
    // Same steps as Better Auth's email sign-up, which stays closed to the public on every site.
    const hash = await ctx.password.hash(passwords[role]);
    const user = await ctx.internalAdapter.createUser({ email, name: NAMES[role], emailVerified: true });
    if (!user) throw new Error('Preview account was not created');
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash });
    created.push(role);
  }
  return { client: PREVIEW_CLIENT, created };
}
