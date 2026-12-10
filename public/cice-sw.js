// Service worker for the Indago field tablet (scope /portal/indago/surveys/). It keeps the app shell, so the
// tablet opens with no connection. Pages are network first, falling back to the kept shell; the hashed files
// under /assets/ never change, so they are cache first. /api/* is never cached: interviews are kept by the app.
const CACHE = 'cice-tablet-v1';
const SHELL = '/portal/indago/surveys/tablet';

// Keeps the shell and every file it loads (scripts, styles and the fonts the styles name), and drops older files.
async function keep(html) {
  const cache = await caches.open(CACHE);
  const files = new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]));
  for (const css of [...files].filter(file => file.endsWith('.css'))) {
    const response = await fetch(css);
    if (!response.ok) continue;
    const text = await response.clone().text();
    await cache.put(css, response);
    for (const match of text.matchAll(/url\((\/assets\/[^)]+)\)/g)) files.add(match[1]);
  }
  await Promise.all([...files].map(async file => {
    if (await cache.match(file)) return;
    const response = await fetch(file);
    if (response.ok) await cache.put(file, response);
  }));
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/assets/') && !files.has(path)) await cache.delete(request);
  }
  await cache.put(SHELL, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
}

self.addEventListener('install', event => {
  event.waitUntil(fetch(SHELL, { cache: 'reload' }).then(response => response.text()).then(keep).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name.startsWith('cice-tablet-') && name !== CACHE).map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) event.waitUntil(response.clone().text().then(keep).catch(() => {}));
      return response;
    }).catch(async () => (await caches.match(SHELL)) || Response.error()));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then(found => found || fetch(request)));
  }
});
