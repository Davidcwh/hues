// Service worker for the lab pages only (scope /hues/lab/), separate from the app's.
// It turns on cross-origin isolation, which lets the runtime use several CPU cores:
// GitHub Pages can't send the needed headers, so this adds them to every response.
// It also serves the runtime from /lab/ort/, so its worker threads load from this site.
const CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // model downloads go as normal
  const ort = url.pathname.match(/\/lab\/ort\/([\w.-]+)$/);
  e.respondWith(
    (async () => {
      const res = ort
        ? await fetch(CDN + ort[1], { mode: 'cors' })
        : await fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' });
      const headers = new Headers(res.headers);
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    })(),
  );
});
