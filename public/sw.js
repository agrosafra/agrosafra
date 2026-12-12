// AgroSafra: guarda o app no aparelho para abrir e funcionar sem internet.
// Página e config: busca na rede primeiro (para pegar versão nova) e cai no que está guardado sem sinal.
// Bibliotecas (Firebase, Leaflet): guardadas na primeira visita. Satélite: guarda só os pedaços já vistos.
// Dados (Firestore) não passam por aqui: o próprio Firebase guarda e envia quando o sinal volta.
const APP = 'agrosafra-app-v1', LIB = 'agrosafra-lib-v1', TILES = 'agrosafra-mapa-v1', MID = 'agrosafra-midia-v1';
const FBV = '11.0.2';
const SHELL = ['/', '/config.js', '/i18n.js', '/manifest.webmanifest', '/img/brand.png', '/img/logo.jpg', '/img/favicon.png', '/img/icone-192.png', '/img/apple-touch-icon.png'];
const LIBS = ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  ...['firebase-app', 'firebase-auth', 'firebase-firestore', 'firebase-storage', 'firebase-functions'].map(m => `https://www.gstatic.com/firebasejs/${FBV}/${m}.js`)];
const MAX_TILES = 4000, MAX_MID = 400;

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const a = await caches.open(APP), l = await caches.open(LIB);
    await Promise.all([...SHELL.map(u => a.add(new Request(u, { cache: 'reload' })).catch(() => {})),
      ...LIBS.map(u => l.add(new Request(u, { mode: 'cors' })).catch(() => {}))]);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (![APP, LIB, TILES, MID].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function trim(name, max) {
  const c = await caches.open(name), ks = await c.keys();
  for (let i = 0; i < ks.length - max; i++) await c.delete(ks[i]);
}
async function networkFirst(req, name, key) {
  const c = await caches.open(name);
  try {
    const r = await fetch(req);
    if (r && r.ok) c.put(key || req, r.clone());
    return r;
  } catch (err) {
    const hit = await c.match(key || req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
async function cacheFirst(req, name, max) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r && (r.ok || r.type === 'opaque')) { await c.put(req, r.clone()); if (max && Math.random() < 0.05) trim(name, max); }
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === self.location.origin) {
    if (u.pathname === '/version.json' || u.pathname === '/sw.js') return; // sempre da rede
    if (req.mode === 'navigate' || u.pathname === '/' || u.pathname === '/index.html') return e.respondWith(networkFirst(req, APP, '/'));
    if (u.pathname === '/config.js' || u.pathname === '/manifest.webmanifest' || u.pathname === '/i18n.js' || u.pathname === '/i18n-es.js') return e.respondWith(networkFirst(req, APP));
    return e.respondWith(cacheFirst(req, APP));
  }
  if (u.hostname === 'www.gstatic.com' || u.hostname === 'unpkg.com') return e.respondWith(cacheFirst(req, LIB));
  if (/(^|\.)arcgisonline\.com$|(^|\.)arcgis\.com$/.test(u.hostname) && /\/tile\//.test(u.pathname)) return e.respondWith(cacheFirst(req, TILES, MAX_TILES));
  if (u.hostname === 'firebasestorage.googleapis.com' && u.searchParams.get('alt') === 'media') return e.respondWith(cacheFirst(req, MID, MAX_MID));
  if (u.hostname === 'api.open-meteo.com') return e.respondWith(networkFirst(req, APP));
  // Firestore, login, funções e o resto: direto para a rede.
});

// Avisos no celular (Firebase Cloud Messaging, funções avisos-* e quem chama avisar()).
// A mensagem vem só com "data" { titulo, corpo, url, tag }; quem mostra a notificação é aqui.
self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (err) { p = { data: { corpo: e.data && e.data.text() } }; }
  const d = p.data || {}, n = p.notification || {};
  const titulo = d.titulo || n.title || 'AgroSafraPro';
  e.waitUntil(self.registration.showNotification(titulo, {
    body: d.corpo || n.body || '',
    icon: '/img/icone-192.png',
    badge: '/img/favicon.png',
    tag: d.tag || undefined,
    data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const alvo = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
  // Abre no endereço onde o app está instalado (o link pode vir com o domínio novo ou o web.app)
  const url = self.location.origin + alvo.pathname + alvo.search + alvo.hash;
  e.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abertas) {
      if (new URL(c.url).origin === self.location.origin) { await c.focus(); try { await c.navigate(url); } catch (err) {} return; }
    }
    await self.clients.openWindow(url);
  })());
});
