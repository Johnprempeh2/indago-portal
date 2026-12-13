// Scheduled function, once a day: deletes CICE export files older than EXPORT_KEEP_DAYS from the Netlify Blobs store
// and marks their exports expired (GRE-8440). It runs as the database owner, with no member, because no one asks for
// it; it only ever sets expired_at on ready exports, and the 0021 guard refuses any other change.
import { EXPORT_STORE, expireExports } from './cice/exports.mjs';

export default async function handler() {
  // Imported here so tests can load this file without a database connection.
  const [{ db }, { getStore }] = await Promise.all([import('./lib/db.mjs'), import('@netlify/blobs')]);
  const result = await expireExports(db.pool, getStore({ name: EXPORT_STORE, consistency: 'strong' }));
  console.log('CICE export expiry', JSON.stringify(result));
  if (result.failed) throw new Error(`${result.failed} CICE export files could not be deleted; they are tried again tomorrow.`);
}

export const config = { schedule: '@daily' };
