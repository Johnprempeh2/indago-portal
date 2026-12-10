// Makes the field tablet installable and able to open with no connection: the manifest and a service worker
// scoped to the survey screens. The worker never caches /api/*; the interviews themselves live in tablet.mjs.
export const TABLET_SCOPE = '/portal/indago/surveys/';

export function offerTabletApp() {
  if (typeof document === 'undefined') return;
  if (!document.querySelector('link[rel="manifest"]')) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/cice/tablet.webmanifest';
    document.head.append(link);
  }
  if (typeof navigator !== 'undefined' && navigator.serviceWorker && globalThis.isSecureContext) {
    navigator.serviceWorker.register('/cice-sw.js', { scope: TABLET_SCOPE }).catch(() => {});
  }
}
