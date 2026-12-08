// The portal host at /portal/indago/surveys: open access refuses it, a visitor gets sign-in with the
// surveys address as the link target, and a signed-in member gets the CICE shell from /api/cice/me.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

test('the surveys route needs invited sign-in and then mounts the survey platform', async () => {
  const window = new Window({ url: 'https://example.test/portal/indago/surveys' });
  const directory = mkdtempSync(join(tmpdir(), 'indago-surveys-'));
  const originals = new Map();
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'location', 'history', 'addEventListener', 'removeEventListener', 'fetch']) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (key === 'fetch') continue;
    const value = key === 'window' ? window : typeof window[key] === 'function' ? window[key].bind(window) : window[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    const output = join(directory, 'app.mjs');
    await build({
      stdin: {
        contents: `import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { flushSync } from 'react-dom';
          import App from './App.jsx';
          export { state } from 'auth';
          export function mount(element) {
            const root = createRoot(element);
            flushSync(() => root.render(React.createElement(App)));
            return root;
          }`,
        resolveDir: new URL('.', import.meta.url).pathname,
        loader: 'jsx',
      },
      bundle: true, format: 'esm', platform: 'browser', outfile: output,
      jsx: 'automatic', loader: { '.jsx': 'jsx', '.png': 'dataurl', '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent',
      plugins: [{ name: 'stub-auth', setup(builder) {
        builder.onResolve({ filter: /(lib\/auth-client\.mjs|^auth)$/ }, () => ({ path: 'auth', namespace: 'stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `export const state = { session: null, magicLink: [] };
            export const authClient = {
              useSession() { return { data: state.session, isPending: false }; },
              signOut() {},
              signIn: { magicLink: async options => { state.magicLink.push(options); return {}; } },
            };`, loader: 'js',
        }));
      } }],
    });
    const { mount, state } = await import(pathToFileURL(output).href);
    const cases = [
      { openAccess: true, session: null, expect: /survey platform requires invited sign-in/ },
      { openAccess: false, session: null, expect: /Sign in with the email address/ },
      { openAccess: false, session: { user: { id: 'u1' } }, expect: /Surveys/ },
    ];
    for (const { openAccess, session, expect } of cases) {
      state.session = session;
      const calls = [];
      globalThis.fetch = async url => {
        calls.push(url);
        if (url.includes('/api/indago/membership')) return Response.json({ role: 'editor', openAccess }, { status: openAccess ? 200 : 403 });
        if (url === '/api/cice/me') return Response.json({ userId: 'u1', memberId: 'm1', name: 'Demo Person', email: 'demo@example.test', memberships: [{ role: 'researcher', clientId: null }] });
        if (url === '/api/cice/surveys' || url === '/api/cice/clients') return Response.json([]);
        return new Response(null, { status: 404 });
      };
      const element = document.createElement('div');
      document.body.appendChild(element);
      const root = mount(element);
      try {
        for (let attempt = 0; attempt < 50 && !expect.test(element.textContent); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.match(element.textContent, expect);
        if (openAccess) assert.equal(calls.some(url => url.startsWith('/api/cice')), false, 'open access never calls the survey API');
        if (!session && !openAccess) {
          const input = element.querySelector('input[type="email"]');
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'demo@example.test');
          input.dispatchEvent(new window.Event('input', { bubbles: true }));
          input.form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
          for (let attempt = 0; attempt < 50 && !state.magicLink.length; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
          assert.equal(state.magicLink[0].callbackURL, '/portal/indago/surveys');
        }
        if (session) {
          for (let attempt = 0; attempt < 50 && !element.querySelector('.cice-empty'); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
          assert.match(element.textContent, /No surveys yet/);
          assert.ok(calls.includes('/api/cice/me'));
        }
      } finally {
        root.unmount();
        element.remove();
      }
    }
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    window.happyDOM.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
