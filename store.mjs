import { alerts } from './webpush.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { analyze } from './engine.mjs'
import * as delivery from './delivery.mjs'

export const digest = (value) => createHash('sha256').update(value).digest('hex')
export const secret = () => randomBytes(32).toString('base64url')
export const DAY = 86400000
const derive = promisify(scrypt)
const defaults = {
  name: '',
  description: '',
  bio: '',
  finder: '',
  contact: '',
  handle: '',
  photo: '',
  lost: false,
  home: null,
  staleMinutes: 60,
  stillMinutes: 45,
  awayMinutes: 120,
  timezone: 'America/Chicago',
  autoFeed: false,
  autoX: false,
  shareStats: false,
}

export async function openStore(dir, origin, provider = delivery, now = Date.now) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'kitty.sqlite'))
  const one = (sql, ...a) => db.prepare(sql).get(...a)
  const all = (sql, ...a) => db.prepare(sql).all(...a)
  const run = (sql, ...a) => db.prepare(sql).run(...a)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS config (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER, device TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS points (at INTEGER PRIMARY KEY, lat REAL, lon REAL, accuracy REAL, source TEXT);
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, message TEXT, reply TEXT);
    CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, text TEXT, xid TEXT, state TEXT, event TEXT UNIQUE, hidden INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY, at INTEGER);
    CREATE TABLE IF NOT EXISTS photos (id INTEGER PRIMARY KEY, jpg BLOB);
    UPDATE posts SET state='Check X' WHERE state='Sending';
  `)
  const browserPush = alerts(db, origin, provider.webpush)
  function get(name, fallback = null) {
    const row = one('SELECT value FROM config WHERE name=?', name)
    return row ? JSON.parse(row.value) : fallback
  }
  function set(name, v) {
    run('INSERT OR REPLACE INTO config VALUES (?,?)', name, JSON.stringify(v))
  }
  const bootstrap = join(dir, 'bootstrap.txt')
  async function changePassword(value) {
    const salt = secret()
    const hash = await derive(value, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 })
    set('owner', { salt, hash: hash.toString('hex') })
    run('DELETE FROM sessions')
    set('oauth', null)
    rmSync(bootstrap, { force: true })
  }
  async function verify(value) {
    const { hash, salt } = get('owner')
    const attempt = await derive(value, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 })
    return timingSafeEqual(attempt, Buffer.from(hash, 'hex'))
  }
  async function reset() {
    const password = secret().slice(0, 28)
    await changePassword(password)
    writeFileSync(bootstrap, password + '\n', { mode: 0o600, flag: 'wx' })
  }
  if (!get('owner')) await reset()
  const settings = () => ({ ...defaults, ...get('settings', {}) })
  const history = () => all('SELECT * FROM (SELECT * FROM points ORDER BY at DESC LIMIT 20000) ORDER BY at')
  const visiblePosts = () =>
    all('SELECT id,at,text,xid,state FROM posts WHERE hidden=0 ORDER BY at DESC, id DESC LIMIT 100')
  const redirectUri = origin + '/api/x/callback'
  function dashboard() {
    const s = settings(),
      points = history(),
      x = get('x', {})
    return {
      settings: s,
      points,
      analysis: analyze(points, s, now()),
      messages: all('SELECT * FROM messages ORDER BY id DESC LIMIT 200'),
      posts: visiblePosts(),
      pushReady: provider.pushReady(),
      x: { configured: !!x.clientId, connected: !!x.accessToken, username: x.username || '', redirectUri },
      ingestionEnabled: !!get('ingest'),
      pushDevices: one('SELECT count(*) n FROM sessions WHERE device IS NOT NULL AND expires>?', now()).n,
    }
  }
  // Allowlist public fields. Do not serialize observations, candidate keys, account
  // configuration, inbox or even the last time a device was heard from.
  function publicView() {
    const { name, description, bio, finder, contact, handle, photo, lost, shareStats } = settings()
    return {
      name,
      description,
      bio,
      finder,
      contact,
      handle,
      photo,
      lost,
      posts: visiblePosts()
        .slice(0, 30)
        .map(({ at, text, xid }) => ({ at, text, xid })),
      stats: shareStats && !lost ? get('stats') : null,
    }
  }
  async function notify(title, body) {
    await browserPush.broadcast(title, body, now())
    if (!provider.pushReady()) return
    for (const { device } of all(
      'SELECT device FROM sessions WHERE device IS NOT NULL AND expires>?',
      now(),
    )) {
      try {
        await provider.push(device, title, body)
      } catch (e) {
        if (e.invalidDevice) run('UPDATE sessions SET device=NULL WHERE device=?', device)
        else console.warn('Push delivery failed. Check APNs configuration.')
      }
    }
  }
  let sending = Promise.resolve()
  function publish(text, shareX, event = null) {
    const x = get('x', {})
    const { lastInsertRowid: id } = run(
      'INSERT INTO posts(at,text,state,event) VALUES(?,?,?,?)',
      now(),
      text,
      shareX ? 'Sending' : 'Website',
      event,
    )
    if (!shareX) return
    // Serialize refresh-token rotation. Do not blindly repeat an ambiguous POST.
    sending = sending.then(async () => {
      let auth = get('x', {})
      try {
        if (
          !auth.accessToken ||
          !auth.grant ||
          auth.grant !== x.grant ||
          !one('SELECT id FROM posts WHERE id=? AND hidden=0', id)
        )
          throw Error()
        if (auth.expiresAt < now() + 60000) {
          const tokens = await provider.xRefresh(auth)
          if (get('x', {}).grant !== x.grant) throw Error()
          auth = { ...auth, ...tokens }
          set('x', auth)
        }
        if (event && (!settings().autoX || settings().lost)) throw Error()
        const xid = await provider.xPost(auth.accessToken, text, digest(x.grant + '-' + id))
        run('UPDATE posts SET xid=?,state=? WHERE id=?', xid, 'Posted', id)
      } catch {
        run("UPDATE posts SET state='Check X' WHERE id=?", id)
      }
    })
    return sending
  }
  function saveSettings(patch) {
    const prev = settings(),
      next = { ...prev, ...patch }
    if (!next.autoFeed || next.lost) next.autoX = false
    if (next.lost) next.autoFeed = false
    if (
      next.autoFeed !== prev.autoFeed ||
      next.autoX !== prev.autoX ||
      JSON.stringify(next.home) !== JSON.stringify(prev.home) ||
      next.lost !== prev.lost
    )
      set('since', now())
    if (!next.shareStats || next.lost || JSON.stringify(next.home) !== JSON.stringify(prev.home))
      set('stats', null)
    set('settings', next)
  }
  let busy = false
  async function tick() {
    if (busy) return
    busy = true
    try {
      const t = now(),
        s = settings()
      run('DELETE FROM sessions WHERE expires<=?', t)
      run('DELETE FROM messages WHERE at<?', t - 30 * DAY)
      run('DELETE FROM sent WHERE at<?', t - 365 * DAY)
      const a = analyze(history(), s, t)
      const jobs = []
      for (const { key, title, body } of a.alerts) {
        if (run('INSERT OR IGNORE INTO sent VALUES (?,?)', key, t).changes) jobs.push(notify(title, body))
      }
      if (s.shareStats && !s.lost) {
        const completed = a.trips.filter((v) => v.confirmed && v.end < t - DAY && v.end >= t - 8 * DAY)
        set('stats', {
          outings: completed.length,
          returns: completed.filter((v) => v.revisited).length,
          pauses: completed.filter((v) => v.lingered).length,
        })
      }
      if (s.autoFeed && !s.lost && a.status === 'home' && !a.stale) {
        const since = Math.max(get('since', t), t - DAY)
        const candidate = a.candidates.find(
          (c) =>
            c.at >= since &&
            t - c.at >= 30 * 60000 &&
            !one('SELECT 1 FROM posts WHERE event=? OR (text=? AND at>?)', c.key, c.text, t - 30 * DAY),
        )
        if (
          candidate &&
          one('SELECT count(*) n FROM posts WHERE event IS NOT NULL AND at>?', t - DAY).n < 3 &&
          !one('SELECT 1 FROM posts WHERE event IS NOT NULL AND at>?', t - 3600000)
        ) {
          jobs.push(publish(candidate.text, s.autoX && !!get('x', {}).accessToken, candidate.key))
        }
      }
      await Promise.all(jobs)
    } finally {
      busy = false
    }
  }
  return {
    db,
    browserPush,
    get,
    set,
    run,
    one,
    all,
    settings,
    saveSettings,
    publicView,
    dashboard,
    notify,
    publish,
    tick,
    changePassword,
    reset,
    verify,
    redirectUri,
    provider,
    now,
    origin,
  }
}
