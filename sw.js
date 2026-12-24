// Keeps the page of the worker's phone on that phone, so that it opens without signal. It keeps the page only: never a
// reading, a name or anything else the server said. Browsers allow this once the phone has this site's certificate.
'use strict';
const FILES = ['phone.html', 'styles.css', 'phone.css', 'icon.svg', 'icon-192.png', 'phone.webmanifest',
  ...['model', 'ble', 'still', 'words', 'icons', 'phone'].map(name => `src/${name}.js`)];
const WAIT_MS = 4000; // a weak signal can take for ever to fail

// All files at once, or the set there was before: parts of two versions do not work together.
async function keep() {
  const name = `phone-${Date.now()}`, cache = await caches.open(name);
  try {
    await cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' })));
  } catch (e) {
    await caches.delete(name);
    throw e;
  }
  for (const old of await caches.keys()) if (old !== name) await caches.delete(old);
}

self.addEventListener('install', e => e.waitUntil(keep().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
// The page asks for this each time it was opened with signal, so that an update of Heat Watch reaches the phone.
self.addEventListener('message', e => { if (e.data === 'keep') e.waitUntil(keep().catch(() => {})); });
self.addEventListener('fetch', e => {
  const { origin, pathname } = new URL(e.request.url), file = pathname.slice(1);
  if (e.request.method !== 'GET' || origin !== self.location.origin || !FILES.includes(file)) return;
  e.respondWith(fetch(file, { signal: AbortSignal.timeout(WAIT_MS) })
    .then(res => (res.ok ? res : Promise.reject(new Error(String(res.status)))))
    .catch(async () => (await caches.match(file)) ?? Response.error()));
});
