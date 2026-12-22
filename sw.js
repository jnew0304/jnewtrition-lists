/* Keeps a copy of the page on the phone so a list still opens in a store with no signal.
   Network first, cached copy as the fallback. Only this site's own files: a long link carries its list in the
   #fragment (never sent anywhere), and a short link's list comes from the grocery link store, another site this
   worker leaves alone (the page keeps its own copy of each list it opened). */
var CACHE = 'jnl-v2';
var FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './inflate.js',
  './logo.png',
  './icon.png',
  './fonts/anton-latin.woff2',
  './fonts/opensans-latin.woff2'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(FILES); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      })
      .catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('./index.html');
        });
      })
  );
});
