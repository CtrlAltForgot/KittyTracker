import { subscription } from './webpush.mjs'
import sharp from 'sharp'
import QRCode from 'qrcode'
import { digest, secret, DAY } from './store.mjs'
import { validateSettings, check, point, field } from './validate.mjs'

export function api(store) {
  const { one, run, all, get, set, now, origin, settings, saveSettings, provider, redirectUri } = store
  const rates = new Map()
  function limit(key, max, minutes) {
    const t = now()
    if (rates.size >= 10000) {
      for (const [k, v] of rates) if (v.until < t) rates.delete(k)
      check(rates.size < 10000 || rates.has(key), 'Busy. Try again later.', 429)
    }
    let item = rates.get(key)
    if (!item || item.until <= t) rates.set(key, (item = { count: 0, until: t + minutes * 60000 }))
    check(++item.count <= max, 'Too many attempts. Try again later.', 429)
  }
  let qr
  return async function route({
    method,
    path,
    query = new URLSearchParams(),
    body: b = {},
    bearer = '',
    cookie = '',
    ip = 'local',
    browser = false,
  }) {
    const t = now(),
      post = method === 'POST',
      read = method === 'GET'
    const ok = { ok: true }
    const key = digest(bearer || cookie)
    const cookieName = origin.startsWith('https:') ? '__Host-kitty' : 'kitty'
    const setCookie = (token = '', age = 0) =>
      cookieName +
      '=' +
      token +
      '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      age +
      (origin.startsWith('https:') ? '; Secure' : '')
    if (read && path === '/api/public') return store.publicView()
    if (read && path === '/api/photo') {
      const row = one('SELECT jpg FROM photos WHERE id=1')
      check(row, 'No photo.', 404)
      return { binary: Buffer.from(row.jpg), type: 'image/jpeg' }
    }
    if (post && path === '/api/found') {
      limit('finder:' + ip, 4, 30)
      limit('finder-total', 60, 60)
      const message = field(b.message, 1200, true),
        reply = field(b.reply, 160, true)
      check(!b.website, 'Invalid entry.')
      run('INSERT INTO messages(at,message,reply) VALUES(?,?,?)', t, message, reply)
      void store.notify('Someone sent a finder report', 'Open the private inbox for details.').catch(() => {})
      return ok
    }
    if (post && path === '/api/login') {
      limit('login:' + ip, 10, 10)
      limit('login-total', 80, 10)
      check(
        typeof b.password === 'string' && b.password.length <= 256 && (await store.verify(b.password)),
        'Check your owner password.',
        401,
      )
      const token = secret(),
        life = browser ? 14 : 180
      run('INSERT INTO sessions(hash,expires) VALUES(?,?)', digest(token), t + life * DAY)
      return browser ? { json: ok, cookie: setCookie(token, life * 86400) } : { token }
    }
    if (read && path === '/api/x/callback') {
      const pending = get('oauth')
      check(
        pending &&
          pending.state === query.get('state') &&
          pending.until >= t &&
          one('SELECT 1 FROM sessions WHERE hash=? AND expires>?', pending.session, t),
        'Connection expired. Start again in the owner dashboard.',
      )
      set('oauth', null)
      const x = get('x', {}),
        code = field(query.get('code'), 2048, true)
      let tokens
      try {
        tokens = await provider.xFinish({ ...x, redirectUri, verifier: pending.verifier, code })
      } catch {
        check(false, 'X could not authorize this app. Check its redirect URI and access permissions.', 502)
      }
      check(
        get('x', {}).revision === x.revision &&
          one('SELECT 1 FROM sessions WHERE hash=? AND expires>?', pending.session, now()),
        'Connection changed. Start again.',
      )
      set('x', {
        clientId: x.clientId,
        clientSecret: x.clientSecret,
        revision: secret(),
        grant: secret(),
        ...tokens,
      })
      saveSettings({ autoX: false })
      return { redirect: '/owner#social' }
    }
    const ingest = post && path === '/api/ingest'
    if (ingest) {
      check(bearer && key === get('ingest'), 'Invalid input key.', 401)
      limit('intake', 180, 1)
    } else
      check(one('SELECT hash FROM sessions WHERE hash=? AND expires>?', key, t), 'Sign in to continue.', 401)
    if (read && path === '/api/dashboard')
      return { ...store.dashboard(), webPush: store.browserPush.status(key) }
    if (post && path === '/api/webpush') {
      if (b.disable) store.browserPush.remove(key)
      else {
        const entry = subscription(b.subscription)
        check(entry, 'Unsupported push provider or subscription.')
        store.browserPush.register(key, entry)
      }
      return ok
    }
    if (post && path === '/api/webpush/test') {
      limit('push-test:' + key, 4, 5)
      check(
        await store.browserPush.send(key, 'KittyTracker test', 'Notifications are enabled on this device.'),
        'Could not send. Enable alerts again on this device.',
        502,
      )
      return ok
    }
    if (read && path === '/api/qr') {
      qr ??= await QRCode.toBuffer(origin + '/#found', { width: 800, errorCorrectionLevel: 'Q', margin: 4 })
      return { binary: qr, type: 'image/png' }
    }
    if (read && path === '/api/export') {
      const rows = all('SELECT * FROM points ORDER BY at')
      const csv =
        'time_utc,latitude,longitude,accuracy_m,source\n' +
        rows
          .map((p) => [new Date(p.at).toISOString(), p.lat, p.lon, p.accuracy, p.source].join(','))
          .join('\n')
      return { binary: Buffer.from(csv), type: 'text/csv; charset=utf-8', attachment: 'sightings.csv' }
    }
    check(post, 'Unknown route.', 404)
    if (path === '/api/logout') {
      run('DELETE FROM sessions WHERE hash=?', key)
      return { json: ok, cookie: setCookie() }
    } else if (path === '/api/password') {
      limit('change:' + ip, 5, 10)
      check(
        typeof b.current === 'string' && b.current.length <= 256 && (await store.verify(b.current)),
        'Check your current password.',
      )
      check(
        typeof b.password === 'string' && b.password.trim().length >= 14 && b.password.length <= 256,
        'Choose a password of 14 to 256 characters.',
      )
      await store.changePassword(b.password)
      return { json: ok, cookie: setCookie() }
    } else if (path === '/api/settings') {
      const patch = validateSettings(b, !!get('x', {}).accessToken)
      if (patch.autoX) patch.autoFeed = true
      saveSettings(patch)
    } else if (path === '/api/photo') {
      if (b.data === '') {
        run('DELETE FROM photos')
        saveSettings({ photo: '' })
        return ok
      }
      check(typeof b.data === 'string' && b.data.length <= 5600000, 'Choose a photo under 4 MB.')
      const bytes = Buffer.from(b.data, 'base64')
      check(
        bytes.length <= 4194304 &&
          (bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ||
            bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ||
            (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')),
        'Choose a JPEG, PNG or WebP image under 4 MB.',
      )
      // Re-encode and intentionally discard EXIF, including GPS and camera metadata.
      let jpg
      try {
        jpg = await sharp(bytes, { limitInputPixels: 40000000 })
          .rotate()
          .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 88 })
          .toBuffer()
      } catch {
        check(false, 'This photo could not be decoded. Try a smaller image.')
      }
      run('INSERT OR REPLACE INTO photos VALUES(1,?)', jpg)
      saveSettings({ photo: '/api/photo?v=' + digest(jpg).slice(0, 12) })
    } else if (path === '/api/input-key') {
      const token = b.disable ? '' : secret()
      set('ingest', token ? digest(token) : null)
      return { token }
    } else if (ingest || path === '/api/points') {
      const batch = Array.isArray(b.points) ? b.points : [b]
      check(batch.length > 0 && batch.length <= 1000, 'Send 1 to 1,000 sightings.')
      const rows = batch.map((p) => point(p, t))
      let count = 0
      store.db.exec('BEGIN IMMEDIATE')
      try {
        for (const p of rows)
          count += run(
            'INSERT OR IGNORE INTO points VALUES(?,?,?,?,?)',
            p.at,
            p.lat,
            p.lon,
            p.accuracy,
            ingest ? 'Import' : 'Manual',
          ).changes
        store.db.exec('COMMIT')
      } catch (e) {
        store.db.exec('ROLLBACK')
        throw e
      }
      await store.tick()
      return { ok: true, added: count }
    } else if (path === '/api/points/remove') {
      check(Number.isSafeInteger(b.at))
      run('DELETE FROM points WHERE at=?', b.at)
    } else if (path === '/api/push') {
      check(typeof b.deviceToken === 'string' && /^[0-9a-fA-F]{32,512}$/.test(b.deviceToken))
      run('UPDATE sessions SET device=NULL WHERE device=?', b.deviceToken)
      run('UPDATE sessions SET device=? WHERE hash=?', b.deviceToken, key)
    } else if (path === '/api/messages/remove') {
      check(Number.isSafeInteger(b.id))
      run('DELETE FROM messages WHERE id=?', b.id)
    } else if (path === '/api/x/config') {
      const clientId = field(b.clientId, 512, true),
        clientSecret = field(b.clientSecret || '', 512)
      set('x', { clientId, clientSecret, revision: secret() })
      set('oauth', null)
      saveSettings({ autoX: false })
    } else if (path === '/api/x/connect') {
      const x = get('x', {})
      check(x.clientId, 'Save your X app settings first.')
      const { state, verifier, url } = provider.xStart({ ...x, redirectUri })
      set('oauth', { state, verifier, until: t + 10 * 60000, session: key })
      return { url }
    } else if (path === '/api/x/disconnect') {
      set('oauth', null)
      set('x', {})
      saveSettings({ autoX: false })
    } else if (path === '/api/posts') {
      limit('diary', 20, 60)
      const text = field(b.text, 250, true)
      check(typeof b.shareX === 'boolean')
      if (b.shareX) check(get('x', {}).accessToken, 'Connect X before sharing there.')
      await store.publish(text, b.shareX)
    } else if (path === '/api/posts/remove') {
      check(Number.isSafeInteger(b.id))
      run("UPDATE posts SET hidden=1,text='',xid=NULL WHERE id=?", b.id)
    } else check(false, 'Unknown route.', 404)
    return ok
  }
}
