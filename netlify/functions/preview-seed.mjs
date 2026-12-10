import { db } from './lib/db.mjs';
import { auth } from './lib/auth.mjs';
import { cicePasswords, seedAllowed, seedCicePreview } from './lib/preview-seed.mjs';

// Preview site only: seeds the CICE .test accounts with the platform write connection (the CLI gets read-only).
export default async function handler(request) {
  if (!seedAllowed(request)) return new Response(null, { status: 404 });
  let passwords;
  try { passwords = cicePasswords(); } catch (error) {
    return Response.json({ error: error.message }, { status: 409 });
  }
  try {
    return Response.json(await seedCicePreview(db.pool, auth, passwords), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Preview seed failed', error.code || error.name);
    return Response.json({ error: 'Preview seed failed; see function log.' }, { status: 500 });
  }
}

export const config = { path: '/api/preview-seed' };
