/* Limpieza: el sistema de producción NO usa service worker.
   Si un navegador quedó con el service worker del POS registrado en este dominio (por subir por error los archivos del POS),
   este archivo lo reemplaza, borra las copias guardadas, se da de baja y recarga las pestañas con las pantallas de producción. */
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) await caches.delete(k);
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
  })());
});
