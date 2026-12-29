// Handle notifications only. Never cache a map, credential or inbox response.
self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data.json()
  } catch {}
  event.waitUntil(
    self.registration.showNotification(payload?.title || 'KittyTracker', {
      body: payload?.body || 'Open your private journal to check for updates.',
      icon: '/paw.png',
      data: { screen: payload?.title?.includes('finder') ? 'inbox' : 'map' },
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = '/owner#' + (event.notification.data?.screen === 'inbox' ? 'inbox' : 'map')
  event.waitUntil(
    (async () => {
      for (const tab of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
        if (new URL(tab.url).pathname === '/owner') {
          await tab.focus()
          await tab.navigate(url)
          return
        }
      }
      await self.clients.openWindow(url)
    })(),
  )
})
