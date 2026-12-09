// Network first (so updates show up straight away), cache as the fallback
// so the app still opens with no signal.
const CACHE = 'hues-v35';
const SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'engine.js',
  'looks.js',
  'frame.js',
  'zoom.js',
  'remove.js',
  'crop.js',
  'tone.js',
  'match.js',
  'carousel.js',
  'video.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];
// Remove's model and runtime (about 50 MB) are kept apart, from their first
// use, and survive app updates: their file names change when they do.
const AI_CACHE = 'hues-ai-1';
const AI_FILES = /\/(models|vendor)\//;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== AI_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(AI_FILES.test(url.pathname) ? aiFile(req) : shellFile(req));
});

async function shellFile(req) {
  const cache = await caches.open(CACHE);
  try {
    // no-cache: ask the server every time. GitHub Pages lets the browser keep
    // files for 10 minutes, which can pair a new page with an old script.
    const res = await withTimeout(fetch(req, { cache: 'no-cache' }), 4000);
    if (res.ok) cache.put(req, res.clone());
    return isolated(res);
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return isolated(hit);
    throw new Error('offline');
  }
}

// Cache first: these files never change under the same name.
async function aiFile(req) {
  const cache = await caches.open(AI_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return isolated(hit);
  const res = await fetch(req);
  // Not awaited, so the page gets the bytes (and shows progress) as they arrive.
  if (res.ok) cache.put(req, res.clone()).catch(() => {});
  return isolated(res);
}

// Cross-origin isolation lets Remove use several CPU cores. GitHub Pages can't
// send these headers, so they're added here, to everything this worker serves.
function isolated(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
