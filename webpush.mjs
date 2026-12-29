import webpush from 'web-push'

export function subscription(value) {
  const { endpoint, keys } = value || {}
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !keys) return null
  const dest = URL.parse(endpoint)
  if (
    !dest ||
    dest.protocol !== 'https:' ||
    dest.username ||
    dest.password ||
    dest.port ||
    dest.hash ||
    !['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(dest.hostname)
  )
    return null
  if (!/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(keys.auth)) return null
  return { endpoint: dest.href, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

export function alerts(db, origin, provider = webpush) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS webpush(
      session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL
    )`)
  const config = db.prepare("SELECT value FROM config WHERE name='vapid'").get()
  const pair = config ? JSON.parse(config.value) : webpush.generateVAPIDKeys()
  if (!config) db.prepare("INSERT INTO config VALUES ('vapid',?)").run(JSON.stringify(pair))
  const remove = (key) => db.prepare('DELETE FROM webpush WHERE session=?').run(key)
  const current = (key) => db.prepare('SELECT data FROM webpush WHERE session=?').get(key)
  function register(key, sub) {
    db.prepare('INSERT OR REPLACE INTO webpush(session,endpoint,data) VALUES(?,?,?)').run(
      key,
      sub.endpoint,
      JSON.stringify(sub),
    )
  }
  async function send(key, title, body) {
    const row = current(key)
    if (!row) return false
    const target = subscription(JSON.parse(row.data))
    if (!target) return false
    try {
      await provider.sendNotification(target, JSON.stringify({ title, body }), {
        vapidDetails: { subject: origin + '/', ...pair },
        TTL: 900,
        timeout: 10000,
        urgency: 'high',
      })
      return true
    } catch (error) {
      if ([404, 410].includes(error.statusCode))
        db.prepare('DELETE FROM webpush WHERE session=? AND endpoint=?').run(key, target.endpoint)
      return false
    }
  }
  async function broadcast(title, body, time) {
    const rows = db
      .prepare('SELECT session FROM webpush JOIN sessions ON hash=session WHERE expires>?')
      .all(time)
    await Promise.all(rows.map(({ session }) => send(session, title, body)))
  }
  return {
    register,
    remove,
    send,
    broadcast,
    status: (key) => ({ publicKey: pair.publicKey, active: !!current(key) }),
  }
}
