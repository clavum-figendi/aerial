// Keep the app usable offline from the first install. Only cache Aerial's own files.
const PREFIX = `aerial-shell-${self.registration.scope}-`;
const CACHE = PREFIX + 'v3';
const shell = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'js/app.js', 'js/directory.js',
  'js/audio/engine.js', 'js/audio/icy.js', 'js/audio/worklet.js',
  'js/core/models.js', 'js/core/net.js', 'js/core/store.js', 'js/core/util.js',
  'js/smart/ads.js', 'js/smart/classifier.js', 'js/smart/enrich.js', 'js/smart/llm.js',
  'js/smart/pipeline.js', 'js/smart/recognize.js', 'js/smart/shows.js', 'js/smart/stt.js',
  'js/smart/stt-worker.js', 'js/smart/translate.js',
  'js/ui/discover.js', 'js/ui/library.js', 'js/ui/onboarding.js', 'js/ui/parts.js',
  'js/ui/player.js', 'js/ui/settings.js', 'js/ui/tape.js',
].map((path) => new URL(path, self.registration.scope).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !shell.includes(request.url.split('#')[0])) return;
  const cache = caches.open(CACHE);
  const cached = cache.then((store) => store.match(request));
  const fresh = fetch(request);
  event.waitUntil(fresh.then(async (response) => {
    if (response.ok) await (await cache).put(request, response.clone());
  }).catch(() => {}));
  event.respondWith(cached.then((response) => response ?? fresh));
});
