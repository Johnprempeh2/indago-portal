// Background function: Netlify answers 202 at once and lets this run for up to 15 minutes, so a large CICE export
// never has to fit inside one request. It runs as the member who asked for the export, under the same row-level
// security, and builds only an export that member asked for.
import { EXPORT_STORE, buildExport } from './cice/exports.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function exportHandler(request, { getSession, member, store, build = buildExport }) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (request.method !== 'POST' || process.env.INDAGO_OPEN_ACCESS === 'true' || !UUID.test(id)) return 'rejected';
  const session = await getSession(request.headers);
  if (!session?.user?.id) return 'rejected';
  const transaction = async work => {
    const result = await member(session, client => work(client));
    if (result instanceof Response) throw new Error('Export database step failed.');
    return result;
  };
  return build(id, transaction, store);
}

export default async function handler(request) {
  // Imported here so tests can load this file without a database connection.
  const [{ auth }, { withCiceMember }, { getStore }] = await Promise.all([
    import('./lib/auth.mjs'), import('./cice.mjs'), import('@netlify/blobs')]);
  await exportHandler(request, {
    getSession: headers => auth.api.getSession({ headers }),
    member: withCiceMember,
    store: getStore({ name: EXPORT_STORE, consistency: 'strong' }),
  });
}
