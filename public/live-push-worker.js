const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

const readTarget = value => {
  try {
    const url = new URL(value)
    const params = url.searchParams
    if (url.origin !== self.location.origin || url.pathname !== '/' || url.username ||
      url.password || !uuid.test(url.hash.slice(1))) return undefined
    for (const key of ['view', 'day', 'stage', 'projectionVersion']) {
      if (params.getAll(key).length !== 1) return undefined
    }
    if (Array.from(params.keys()).length !== 4 || params.get('view') !== 'live' ||
      ['day', 'stage'].some(key => !/^(0|[1-9]\d{0,9})$/u.test(params.get(key)) ||
        Number(params.get(key)) > 2147483647)) return undefined
    const version = params.get('projectionVersion')
    if (!/^[1-9]\d{0,18}$/u.test(version) || BigInt(version) > 9223372036854775807n) return undefined
    return url
  } catch {
    return undefined
  }
}

self.addEventListener('push', event => {
  let payload
  try { payload = event.data?.json() } catch { /* The fallback is also visible. */ }
  const url = readTarget(payload?.url)
  const isCurrent = url && payload.kind === 'pilot-test' && uuid.test(payload.id) && Number.isFinite(payload.expiresAt) &&
    payload.expiresAt > Date.now()
  event.waitUntil(self.registration.showNotification('アカペラTT', isCurrent ? {
    body: 'アカペラTTのテスト通知です',
    tag: payload.id,
    icon: '/live-push-192.png',
    data: { url: url.href },
  } : {
    body: 'Live TTの通知を確認できませんでした。',
    tag: 'live-push-unavailable',
    icon: '/live-push-192.png',
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = readTarget(event.notification.data?.url)
  if (!target) return
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const exact = windows.find(client => client.url === target.href)
    if (exact) {
      exact.postMessage({ type: 'live-push-reload', url: target.href })
      await exact.focus()
      return
    }
    const publicLive = windows.find(client => {
      const current = new URL(client.url)
      return current.origin === target.origin && current.pathname === '/' &&
        current.searchParams.get('view') === 'live' && current.hash === target.hash
    })
    if (publicLive) {
      const opened = await publicLive.navigate(target.href).catch(() => null)
      if (opened) {
        await opened.focus()
        return
      }
    }
    await self.clients.openWindow(target.href)
  })())
})
