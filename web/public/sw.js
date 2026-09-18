'use strict';
// Service worker do painel: existe para receber os avisos (Web Push nao funciona
// sem um). Nao guarda nada em cache de proposito -- um painel de cameras que
// mostra estado velho e pior que um que demora meio segundo a mais.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { titulo: 'NVR', corpo: e.data ? e.data.text() : '' }; }
  const opcoes = {
    body: d.corpo || '',
    icon: '/icon.svg',
    badge: '/icon.svg',
    // A foto entra como imagem grande: "pessoa no portao" com a cara da pessoa
    // se resolve sem abrir o painel.
    image: d.snapUrl || undefined,
    // Mesma tag por tipo+camera: um alerta novo da mesma camera substitui o
    // anterior em vez de empilhar cinco avisos iguais na tela de bloqueio.
    tag: `${d.tipo || 'nvr'}-${d.camId || 'casa'}`,
    renotify: true,
    timestamp: d.t || Date.now(),
    data: { url: d.url || '/', id: d.id || null },
    requireInteraction: d.tipo === 'person'
  };
  e.waitUntil(self.registration.showNotification(d.titulo || 'NVR de casa', opcoes));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const alvo = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abertas) {
      if ('focus' in c) { c.navigate ? c.navigate(alvo).catch(() => {}) : null; return c.focus(); }
    }
    if (self.clients.openWindow) return self.clients.openWindow(alvo);
  })());
});
