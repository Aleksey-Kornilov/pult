// Только уведомления. Страницы не кэширует, чтобы обновления доходили сразу.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch { /* покажем общий текст */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Пульт', { body: d.body || 'Есть новости', tag: d.term || 'pult', data: { term: d.term }, icon: 'icon-192.png' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const term = e.notification.data?.term || '';
  e.waitUntil((async () => {
    const [c] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (c) { c.postMessage({ term }); return c.focus(); }
    return self.clients.openWindow(`./${term ? `?t=${encodeURIComponent(term)}` : ''}`);
  })());
});
