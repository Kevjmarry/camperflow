const CACHE_NAME = 'camperflow-v10';
// Staff pages kept for offline use (Operations and checklists), for ONE signed-in user only.
// Cleared on sign-out and when another user signs in on this device (see OfflinePagesSync).
const PAGES_CACHE = 'camperflow-pages-v1';
const META_KEY = '/__cf/offline-meta';
const PAGE_PATH = /^\/[a-z]{2}\/staff\/(operations|checklists\/[0-9a-f-]{36})\/?$/;
const PAGE_TIMEOUT_MS = 6000; // weak wifi: use the saved copy instead of waiting
const MAX_PAGES = 30;
const WARM_EVERY_MS = 20 * 60 * 1000;
// Guest portal pages, kept on the guest's phone per exact link (the link carries the booking's
// secret token, so a saved page only opens for someone who already has that link).
const GUEST_CACHE = 'camperflow-guest-v1';
const GUEST_META_KEY = '/__cf/guest-meta';
const GUEST_PATH = /^\/[a-z]{2}\/guest(\/.*)?$/;
const MAX_GUEST_PAGES = 40;
const GUEST_WARM_EVERY_MS = 30 * 60 * 1000;

// Probe once per SW lifecycle: /_next/static/development/ only exists when next dev is running.
// next start (production build on localhost) returns 404, so IS_DEV resolves false and caching proceeds.
const IS_DEV = (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1')
  ? fetch('/_next/static/development/_buildManifest.js', { method: 'HEAD', cache: 'no-store', headers: { 'x-sw-bypass': '1' } })
      .then((r) => r.ok).catch(() => false)
  : Promise.resolve(false);

// Static assets only — no HTML pages
const PRE_CACHE = [
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>CamperFlow — Offline</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f0f4f8;color:#1a202c;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:1.5rem}
.card{background:#fff;border-radius:1rem;box-shadow:0 4px 24px rgba(0,0,0,.08);max-width:420px;width:100%;padding:2.5rem 2rem;text-align:center}
.icon{font-size:3rem;margin-bottom:1rem}
h1{font-size:1.4rem;font-weight:700;margin-bottom:.5rem}
h2{font-size:1rem;font-weight:600;margin:0 0 .5rem}
ul.saved{list-style:none;text-align:left;margin:0 0 1.5rem}
ul.saved li{margin:.35rem 0}
ul.saved a{display:block;background:#edf2f7;color:#1a202c;font-weight:500}
p{color:#4a5568;font-size:.95rem;line-height:1.6;margin-bottom:1.5rem}
a{display:inline-block;background:#2b6cb0;color:#fff;text-decoration:none;padding:.65rem 1.5rem;border-radius:.5rem;font-size:.9rem;font-weight:600}
a:hover{background:#2c5282}
</style>
</head>
<body>
<div class="card">
  <div class="icon">&#x26fa;</div>
  <h1>You're offline</h1>
  <p>CamperFlow can't reach the server right now.<br/>Check your connection, then try again.</p>
  <a href="/">Try again</a>
</div>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRE_CACHE.map((url) =>
          fetch(new Request(url, { redirect: 'follow' }))
            .then((res) => {
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              return cache.put(url, res);
            })
            .catch((err) => console.warn('[SW] pre-cache skipped:', url, err))
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== PAGES_CACHE && k !== GUEST_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;
  if (request.method !== 'GET') return;

  // Network-first + cache fallback for snapshot routes (must precede /api/ skip)
  if (url.pathname === '/api/staff/ops-snapshot' || url.pathname === '/api/staff/bookings-snapshot') {
    const networkPromise = fetch(request);
    event.waitUntil(
      networkPromise.then((res) => {
        if (res.ok) return caches.open(CACHE_NAME).then((cache) => cache.put(request, res.clone()));
      }).catch(() => {})
    );
    const fromCache = () =>
      caches.match(request, { ignoreVary: true }).then((cached) =>
        cached ||
        new Response(JSON.stringify({ error: 'offline' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    // Race network against a 3s timeout so a hanging fetch falls back to cache immediately.
    const raceNetwork = Promise.race([
      networkPromise,
      new Promise((_, reject) => setTimeout(reject, 3000)),
    ]);
    event.respondWith(
      raceNetwork
        .then((res) => (res.ok ? res : fromCache()))
        .catch(fromCache)
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) return;
  // SW-initiated requests (IS_DEV probe) — pass straight to network to avoid deadlock.
  if (request.headers.get('x-sw-bypass')) return;

  // Cache-first for Next.js static chunks (content-hashed, immutable).
  // In dev, pass through so HMR and fresh builds are never blocked by stale cache.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      IS_DEV.then((dev) => {
        if (dev) return fetch(request);
        return caches.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((res) => {
            const clone = res.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)));
            return res;
          });
        });
      })
    );
    return;
  }

  // Cache-first for icons and manifest
  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.json') {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((res) => {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            return res;
          })
      )
    );
    return;
  }

  // Page data for in-app navigation to a saved page: give up after the timeout, so Next.js
  // falls back to a normal page load, which the saved copy below can answer.
  if (request.headers.get('RSC') === '1' && (PAGE_PATH.test(url.pathname) || GUEST_PATH.test(url.pathname))) {
    event.respondWith(withTimeout(fetch(request), PAGE_TIMEOUT_MS).catch(() => Response.error()));
    return;
  }

  // Navigation: Operations and checklists are network-first with a saved copy for no / weak
  // connection; other pages are network only. With nothing saved: the offline page, which
  // lists the checklists saved on this device.
  if (request.mode === 'navigate') {
    if (PAGE_PATH.test(url.pathname)) {
      event.respondWith(savedPageFirstIfSlow(event, request, url));
    } else if (GUEST_PATH.test(url.pathname) && url.searchParams.get('token')) {
      event.respondWith(guestPageFirstIfSlow(event, request, url));
    } else {
      event.respondWith(fetch(request).catch(() => offlinePage()));
    }
  }
});

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

const pageKey = (pathname) => new Request(self.location.origin + pathname.replace(/\/$/, ''));

async function readMeta() {
  const cache = await caches.open(PAGES_CACHE);
  const res = await cache.match(META_KEY);
  if (!res) return { userId: null, pages: {}, texts: null };
  try { return await res.json(); } catch (e) { return { userId: null, pages: {}, texts: null }; }
}

async function writeMeta(meta) {
  const cache = await caches.open(PAGES_CACHE);
  await cache.put(META_KEY, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
}

function isSavablePage(res) {
  return res && res.ok && !res.redirected && res.type === 'basic' &&
    (res.headers.get('Content-Type') || '').includes('text/html');
}

/** Saves a page for the signed-in user, plus the scripts and styles it needs to start offline. */
async function savePage(pathname, res, label) {
  const meta = await readMeta();
  if (!meta.userId) return; // nobody known yet: never save a page we can't tie to a user
  const html = await res.clone().text();
  const cache = await caches.open(PAGES_CACHE);
  await cache.put(pageKey(pathname), res);
  const key = pathname.replace(/\/$/, '');
  meta.pages[key] = { at: Date.now(), label: label || (meta.pages[key] && meta.pages[key].label) || null };
  const keys = Object.keys(meta.pages).sort((a, b) => meta.pages[b].at - meta.pages[a].at);
  for (const old of keys.slice(MAX_PAGES)) { delete meta.pages[old]; await cache.delete(pageKey(old)); }
  await writeMeta(meta);
  await saveAssets(html);
}

async function saveAssets(html) {
  if (await IS_DEV) return;
  const found = new Set();
  const re = /(?:\/_next\/)?(static\/(?:chunks|css|media)\/[^"'\\\s)?]+)/g;
  let m;
  while ((m = re.exec(html))) found.add('/_next/' + m[1]);
  const cache = await caches.open(CACHE_NAME);
  for (const path of found) {
    if (await cache.match(path)) continue;
    try {
      const res = await fetch(path);
      if (res.ok) await cache.put(path, res);
    } catch (e) { /* next time */ }
  }
}

async function savedPageFirstIfSlow(event, request, url) {
  const network = fetch(request);
  event.waitUntil(
    network.then((res) => (isSavablePage(res) ? savePage(url.pathname, res.clone()) : null)).catch(() => {})
  );
  try {
    return await withTimeout(network.then((res) => res.clone()), PAGE_TIMEOUT_MS);
  } catch (e) {
    const meta = await readMeta();
    const saved = meta.userId ? await (await caches.open(PAGES_CACHE)).match(pageKey(url.pathname), { ignoreVary: true }) : null;
    if (saved) return saved;
    // Nothing saved: keep waiting for a slow connection, else the offline page.
    return network.catch(() => offlinePage());
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function offlinePage() {
  let html = OFFLINE_HTML;
  try {
    const meta = await readMeta();
    const t = meta.texts || {};
    if (meta.userId) {
      const cache = await caches.open(PAGES_CACHE);
      const links = [];
      const keys = Object.keys(meta.pages).sort((a, b) => (meta.pages[a].label || '').localeCompare(meta.pages[b].label || ''));
      for (const key of keys) {
        if (!(await cache.match(pageKey(key), { ignoreVary: true }))) continue;
        const isOps = /\/staff\/operations$/.test(key);
        const label = meta.pages[key].label || (isOps ? (t.operations || 'Operations') : (t.checklist || 'Checklist'));
        links.push('<li><a data-testid="offline-saved-link" href="' + escapeHtml(key) + '">' + escapeHtml(label) + '</a></li>');
      }
      if (links.length) {
        html = html.replace('<a href="/">', '<h2>' + escapeHtml(t.saved || 'Saved on this device') + '</h2><ul class="saved">' + links.join('') + '</ul><a href="/">');
      }
    }
    if (t.title) html = html.replace("<h1>You're offline</h1>", '<h1>' + escapeHtml(t.title) + '</h1>');
    if (t.body) html = html.replace("CamperFlow can't reach the server right now.<br/>Check your connection, then try again.", escapeHtml(t.body));
    if (t.retry) html = html.replace('>Try again</a>', '>' + escapeHtml(t.retry) + '</a>');
  } catch (e) { /* plain offline page */ }
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

// ── Guest portal pages ────────────────────────────────────────────────────────

const guestKey = (url) => new Request(url.origin + url.pathname.replace(/\/$/, '') + url.search);

async function readGuestMeta() {
  const res = await (await caches.open(GUEST_CACHE)).match(GUEST_META_KEY);
  if (!res) return { pages: {}, texts: null };
  try { return await res.json(); } catch (e) { return { pages: {}, texts: null }; }
}
async function writeGuestMeta(meta) {
  await (await caches.open(GUEST_CACHE)).put(GUEST_META_KEY, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
}

async function saveGuestPage(url, res, label) {
  const html = await res.clone().text();
  const cache = await caches.open(GUEST_CACHE);
  const key = guestKey(url);
  await cache.put(key, res);
  const meta = await readGuestMeta();
  meta.pages[key.url] = { at: Date.now(), label: label || (meta.pages[key.url] && meta.pages[key.url].label) || null };
  const keys = Object.keys(meta.pages).sort((a, b) => meta.pages[b].at - meta.pages[a].at);
  for (const old of keys.slice(MAX_GUEST_PAGES)) { delete meta.pages[old]; await cache.delete(old); }
  await writeGuestMeta(meta);
  await saveAssets(html);
}

async function guestPageFirstIfSlow(event, request, url) {
  const network = fetch(request);
  event.waitUntil(network.then((res) => (isSavablePage(res) ? saveGuestPage(url, res.clone()) : null)).catch(() => {}));
  try {
    return await withTimeout(network.then((res) => res.clone()), PAGE_TIMEOUT_MS);
  } catch (e) {
    const saved = await (await caches.open(GUEST_CACHE)).match(guestKey(url), { ignoreVary: true });
    if (saved) return saved;
    return network.catch(() => guestOfflinePage(url));
  }
}

/** The offline page for a guest: only the saved pages of the same booking link. */
async function guestOfflinePage(url) {
  let html = OFFLINE_HTML;
  try {
    const meta = await readGuestMeta();
    const t = meta.texts || {};
    const token = url.searchParams.get('token');
    const links = [];
    for (const key of Object.keys(meta.pages)) {
      const u = new URL(key);
      if (!token || u.searchParams.get('token') !== token) continue;
      const label = meta.pages[key].label || u.pathname.split('/').pop() || 'CamperFlow';
      links.push('<li><a data-testid="offline-saved-link" href="' + escapeHtml(u.pathname + u.search) + '">' + escapeHtml(label) + '</a></li>');
    }
    if (links.length) {
      html = html.replace('<a href="/">', '<h2>' + escapeHtml(t.saved || 'Saved on this device') + '</h2><ul class="saved">' + links.join('') + '</ul><a href="/">');
    }
    if (t.title) html = html.replace("<h1>You're offline</h1>", '<h1>' + escapeHtml(t.title) + '</h1>');
    if (t.body) html = html.replace("CamperFlow can't reach the server right now.<br/>Check your connection, then try again.", escapeHtml(t.body));
    if (t.retry) html = html.replace('>Try again</a>', '>' + escapeHtml(t.retry) + '</a>');
  } catch (e) { /* plain offline page */ }
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

// ── Messages from the staff app (components/staff/OfflinePagesSync.tsx) ───────
// Handled one at a time, so "who is signed in" is settled before pages are saved.
let messageChain = Promise.resolve();
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (typeof data.type !== 'string' || !data.type.startsWith('cf-')) return;
  messageChain = messageChain.then(() => handleMessage(data)).catch((e) => console.warn('[SW] message failed', data.type, e));
  if (event.waitUntil) event.waitUntil(messageChain);
});

async function handleMessage(data) {
  if (data.type === 'cf-clear') {
    await caches.delete(PAGES_CACHE);
    return;
  }
  if (data.type === 'cf-identity') {
    if (typeof data.userId !== 'string' || !data.userId) return;
    const meta = await readMeta();
    if (meta.userId !== data.userId) {
      await caches.delete(PAGES_CACHE); // another user's pages never stay on the device
      await writeMeta({ userId: data.userId, pages: {}, texts: data.texts || null });
    } else if (data.texts) {
      meta.texts = data.texts;
      await writeMeta(meta);
    }
    return;
  }
  if (data.type === 'cf-guest-warm' && Array.isArray(data.pages)) {
    if (data.texts) { const meta = await readGuestMeta(); meta.texts = data.texts; await writeGuestMeta(meta); }
    for (const page of data.pages.slice(0, MAX_GUEST_PAGES)) {
      let url;
      try { url = new URL(page.url, self.location.origin); } catch (e) { continue; }
      if (url.origin !== self.location.origin || !GUEST_PATH.test(url.pathname) || !url.searchParams.get('token')) continue;
      const meta = await readGuestMeta();
      const prev = meta.pages[guestKey(url).url];
      if (prev && Date.now() - prev.at < GUEST_WARM_EVERY_MS) {
        if (page.label && prev.label !== page.label) { prev.label = page.label; await writeGuestMeta(meta); }
        continue;
      }
      try {
        const res = await fetch(url.href, { credentials: 'same-origin' });
        if (isSavablePage(res)) await saveGuestPage(url, res, page.label || null);
      } catch (e) { /* no signal: next time */ }
    }
    return;
  }
  if (data.type === 'cf-warm' && Array.isArray(data.pages)) {
    for (const page of data.pages.slice(0, MAX_PAGES)) {
      if (!page || typeof page.path !== 'string' || !PAGE_PATH.test(page.path)) continue;
      const meta = await readMeta();
      if (!meta.userId) return;
      const prev = meta.pages[page.path.replace(/\/$/, '')];
      if (prev && Date.now() - prev.at < WARM_EVERY_MS) {
        if (page.label && prev.label !== page.label) { prev.label = page.label; await writeMeta(meta); }
        continue;
      }
      try {
        const res = await fetch(page.path, { credentials: 'same-origin' });
        if (isSavablePage(res)) await savePage(new URL(res.url).pathname, res, page.label || null);
      } catch (e) { /* offline: try again next time */ }
    }
  }
}

// ── Push notifications (migration 102) ──────────────────────────────────────
// Payload: { title, body, url, tag } — see lib/notifications/sendPush.ts.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'CamperFlow', body: event.data ? event.data.text() : '' }; }
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  event.waitUntil(
    self.registration.showNotification(data.title || 'CamperFlow', {
      body: data.body || '',
      tag: data.tag || undefined,
      icon: '/icons/icon-192.png',
      // Android status bar: white-on-transparent silhouette (a full-colour icon shows as a white square).
      badge: '/icons/badge-96.png',
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          return client.navigate(url).then((c) => (c || client).focus());
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
