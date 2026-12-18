/* Revo service worker — versioned static cache; authenticated APIs always use the network. */
// The single-file build replaces this marker with a content hash of all bundled assets.
var CACHE = 'revo-v0.1.0';
var ASSETS = [
  '/', '/style.css', '/app.js', '/manifest.webmanifest',
  '/icons/favicon-32.png', '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/maskable-192.png', '/icons/maskable-512.png',
  '/icons/apple-touch-icon-180.png', '/icons/logo-96.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE)
    .then(function (cache) { return cache.addAll(ASSETS); })
    .then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) {
      return key.indexOf('revo-') === 0 && key !== CACHE;
    }).map(function (key) { return caches.delete(key); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var client = list[i];
      if ('focus' in client) return client.focus();
    }
    return self.clients.openWindow('/');
  }));
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname === '/api' || url.pathname.indexOf('/api/') === 0) return;
  // HTML documents: network-first so UI updates land on the next visit; the cached
  // shell is only an offline fallback. Subresources stay cache-first (cache name is
  // content-hashed, so a new SW generation always brings fresh assets).
  var isDocument = request.mode === 'navigate' || (request.headers.get('accept') || '').indexOf('text/html') !== -1;
  if (isDocument) {
    event.respondWith(fetch(request).then(function (response) {
      if (response.ok) {
        event.waitUntil(caches.open(CACHE).then(function (cache) {
          return cache.put(url.origin + '/', response.clone());
        }));
      }
      return response;
    }).catch(function () {
      return caches.open(CACHE).then(function (cache) {
        return cache.match(url.origin + '/');
      });
    }));
    return;
  }
  // Only cache the explicit public assets; never turn JSON or a missing image into HTML.
  if (ASSETS.indexOf(url.pathname) === -1) return;
  var cacheKey = url.origin + url.pathname;
  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(cacheKey).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (response) {
        if (response.ok) {
          event.waitUntil(cache.put(cacheKey, response.clone()));
        }
        return response;
      });
    });
  }));
});
