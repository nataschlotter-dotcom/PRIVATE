/* Service worker del POS: guarda la aplicación para que abra aunque no haya internet.
   Los datos (/api/...) no pasan por aquí: las ventas sin conexión las maneja app.js en IndexedDB.
   Excepción: las fotos de productos (/api/productos/<id>/foto?v=...) se guardan aparte para verlas sin internet. */
'use strict';
const CACHE = 'pos-nata-schlott-v12';
const FOTOS = 'pos-fotos-v1';     // no se borra al cambiar la versión de la aplicación
const MAX_FOTOS = 400;            // límite de fotos guardadas en el equipo (~150 KB c/u como máximo)
const ARCHIVOS = ['/', '/index.html', '/app.js', '/styles.css', '/logo.jpg', '/manifest.webmanifest', '/icono-180.png', '/icono-192.png', '/icono-512.png'];
const RUTA_FOTO = /^\/api\/productos\/\d+\/foto$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((claves) => Promise.all(claves.filter((k) => k !== CACHE && k !== FOTOS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/* Foto: la URL lleva la versión (?v=), así que una foto guardada nunca queda vieja.
   Primero lo guardado; si no está, la red. Al guardar una versión nueva se borran las anteriores del mismo producto. */
async function foto(req) {
  const c = await caches.open(FOTOS);
  const guardada = await c.match(req);
  if (guardada) return guardada;
  const r = await fetch(req);
  const tipo = r.headers.get('Content-Type') || '';
  if (r.ok && /^image\/(jpeg|png|webp)$/.test(tipo) && new URL(req.url).searchParams.get('v')) {
    const ruta = new URL(req.url).pathname;
    const claves = await c.keys();
    await Promise.all(claves.filter((k) => new URL(k.url).pathname === ruta).map((k) => c.delete(k)));
    await c.put(req, r.clone());
    if (claves.length >= MAX_FOTOS) { // las más antiguas primero (keys() devuelve en orden de inserción)
      const sobran = (await c.keys()).slice(0, -MAX_FOTOS);
      await Promise.all(sobran.map((k) => c.delete(k)));
    }
  }
  return r;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (RUTA_FOTO.test(url.pathname)) {
    e.respondWith(foto(e.request));
    return;
  }
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(redPrimero(e.request));
});

/* Primero la red (así siempre llega la versión nueva); si no hay red, lo guardado.
   Si la red no contesta en ESPERA_RED ms (wifi conectado pero sin internet), se usa lo guardado sin seguir esperando;
   la respuesta de la red, si llega después, igual queda guardada para la próxima vez. */
const ESPERA_RED = 4000;
function redPrimero(req) {
  const guardado = () => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('/index.html'));
  const red = fetch(req).then((r) => {
    if (r.ok) {
      const copia = r.clone();
      caches.open(CACHE).then((c) => c.put(req, copia));
    }
    return r;
  });
  return new Promise((ok, mal) => {
    let listo = false;
    const entregar = (r) => { if (!listo) { listo = true; ok(r); } };
    const reloj = setTimeout(() => guardado().then((r) => { if (r) entregar(r); }), ESPERA_RED);
    red.then((r) => { clearTimeout(reloj); entregar(r); })
      .catch(() => {
        clearTimeout(reloj);
        guardado().then((r) => { if (r) entregar(r); else if (!listo) { listo = true; mal(new TypeError('Sin conexión')); } });
      });
  });
}
