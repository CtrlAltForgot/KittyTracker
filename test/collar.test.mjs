import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { runCollar } from '../collar.mjs'
import { openStore, DAY } from '../store.mjs'
import { handler } from '../server.mjs'
import { api } from '../api.mjs'

const now = Date.UTC(2026, 10, 7, 18)
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-collar-'))
  const database = join(dir, 'source.db')
  const db = new DatabaseSync(database)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`
    CREATE TABLE beacons(id INTEGER PRIMARY KEY, kind TEXT, enabled INTEGER, apple_identifier TEXT,
      name TEXT, display_name TEXT, paired_at INTEGER);
    CREATE TABLE locations(beacon_id INTEGER, observed_at INTEGER, latitude REAL,
      longitude REAL, accuracy_m INTEGER, fetched_at INTEGER, UNIQUE(beacon_id,observed_at));
    INSERT INTO beacons VALUES
      (1,'airtag',1,'opaque-tag-one','Private Original','Collar',123),
      (2,'airtag',1,'opaque-tag-two','Keys',NULL,321),
      (3,'iphone',1,'opaque-phone','Phone',NULL,123);
  `)
  const add = (id, secondsAgo, lat = 1.23, lon = 4.56, accuracy = 25) =>
    db
      .prepare('INSERT INTO locations VALUES(?,?,?,?,?,?)')
      .run(id, now / 1000 - secondsAgo, lat, lon, accuracy, now / 1000)
  const put = (name, data) => writeFileSync(join(dir, name), data, { mode: 0o600 })
  const config = (options = {}) =>
    put(
      'collar.json',
      JSON.stringify({ database, label: 'Collar', since: new Date(now - 2 * DAY).toISOString(), ...options }),
    )
  config()
  const bind = async () => {
    const { pin } = await runCollar(dir, { now })
    config({ pin })
    put('input.key', 'a'.repeat(43))
  }
  return { dir, db, config, put, add, bind }
}

test('preview reads one eligible tag in read-only mode without a token, network, or receipts', async (t) => {
  const { dir, db, add } = fixture(t)
  db.exec('PRAGMA journal_mode=WAL')
  add(1, 601)
  add(2, 602)
  add(3, 603)
  add(1, 7 * 86400)
  add(1, -1)
  add(1, 30, 1, 2, null)
  add(1, 40, 1, 2, 0)
  add(1, 50, 91)
  const before = db.prepare('PRAGMA data_version').get().data_version
  const result = await runCollar(dir, { now, send: assert.fail })
  assert.deepEqual(result, { preview: true, eligible: 1, skipped: 3, pin: result.pin })
  assert.match(result.pin, /^[a-f0-9]{64}$/)
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, before)
  assert.equal(existsSync(join(dir, 'receipt.json')), false)
  await assert.rejects(runCollar(dir, { preview: false, now, send: assert.fail }), /pin the collar/)
})

test('no fallback to another tag, a phone, a re-paired item or a reused row', async (t) => {
  const { dir, db, bind, add, config } = fixture(t)
  add(1, 300)
  await bind()
  for (const sql of [
    "UPDATE beacons SET display_name='Collar' WHERE id=2",
    "UPDATE beacons SET display_name='Changed' WHERE id=1",
    'UPDATE beacons SET enabled=0 WHERE id=1',
    'UPDATE beacons SET paired_at=456 WHERE id=1',
    "UPDATE beacons SET apple_identifier='new-tag' WHERE id=1",
    "UPDATE beacons SET kind='iphone' WHERE id=1",
  ]) {
    db.exec('BEGIN; ' + sql)
    db.exec('COMMIT')
    await assert.rejects(
      runCollar(dir, { preview: false, now, send: assert.fail }),
      /identity changed|unique matching/,
    )
    db.exec(
      "UPDATE beacons SET display_name=NULL WHERE id=2; UPDATE beacons SET display_name='Collar', enabled=1, paired_at=123, apple_identifier='opaque-tag-one', kind='airtag' WHERE id=1",
    )
  }
  config({ label: 'Phone' })
  await assert.rejects(runCollar(dir, { now }), /unique matching/)
})

test('private files, redirects, bad acknowledgements and failed writes all stop sync', async (t) => {
  const { dir, add, bind } = fixture(t)
  add(1, 51)
  await bind()
  const run = (send) => runCollar(dir, { now, preview: false, send })
  chmodSync(join(dir, 'input.key'), 0o644)
  await assert.rejects(run(assert.fail), /private files/)
  chmodSync(join(dir, 'input.key'), 0o600)
  for (const status of [301, 401, 403, 429, 500])
    await assert.rejects(
      run(async (url, init) => {
        assert.equal(init.redirect, 'error')
        return new Response('', { status })
      }),
      /ingestion failed/,
    )
  await assert.rejects(
    run(async () => Response.json({ ok: true, added: 2 })),
    /acknowledgement/,
  )
  assert.equal(existsSync(join(dir, 'receipt.json')), false)
  assert.equal((await run(async () => Response.json({ ok: true, added: 1 }))).added, 1)
})

test('the real HTTP handler accepts only selected observations, preserves time, and keeps places private', async (t) => {
  const { dir, add, bind, put } = fixture(t)
  await bind()
  const store = await openStore(
    join(dir, 'private'),
    'https://example.test',
    { pushReady: () => false },
    () => now,
  )
  t.after(() => store.db.close())
  const route = api(store)
  const { token: bearer } = await route({
    method: 'POST',
    path: '/api/login',
    body: { password: readFileSync(join(dir, 'private', 'bootstrap.txt'), 'utf8').trim() },
  })
  const { token } = await route({ method: 'POST', path: '/api/input-key', bearer })
  put('input.key', token)
  const serve = handler(store)
  let calls = 0
  // Pass the exact serialized body through the HTTP entrypoint without a socket.
  const send = async (url, init) => {
    calls++
    assert.equal(url, 'http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/ingest')
    assert.equal(init.headers.authorization, 'Bearer ' + token)
    const payload = JSON.parse(init.body)
    assert.deepEqual(Object.keys(payload), ['points'])
    for (const p of payload.points) assert.deepEqual(Object.keys(p).sort(), ['accuracy', 'at', 'lat', 'lon'])
    const req = Object.assign(Readable.from([Buffer.from(init.body)]), {
      method: init.method,
      url: new URL(url).pathname,
      headers: init.headers,
      socket: { remoteAddress: '127.0.0.1' },
    })
    let res
    await serve(req, {
      writeHead(code) {
        assert.equal(code, 200)
      },
      end(body) {
        res = new Response(body)
      },
    })
    return res
  }
  const sync = () => runCollar(dir, { now, preview: false, send })
  add(1, 4000)
  add(2, 100, 38.9, 71.2)
  add(3, 90, 42.1, 8.7)
  const before = store.publicView()
  assert.equal((await sync()).added, 1)
  assert.deepEqual(
    store.dashboard().points.map((p) => ({ ...p })),
    [{ at: now - 4000000, lat: 1.23, lon: 4.56, accuracy: 25, source: 'Import' }],
  )
  assert.equal(store.dashboard().analysis.stale, true)
  assert.equal((await sync()).added, 0)
  assert.equal(calls, 1)
  store.run('DELETE FROM points')
  add(1, 5000)
  assert.equal((await sync()).added, 1)
  assert.deepEqual(
    store.dashboard().points.map((p) => p.at),
    [now - 5000000],
  )
  assert.equal(calls, 2)
  assert.deepEqual(store.publicView(), before)
  assert.doesNotMatch(readFileSync(join(dir, 'receipt.json'), 'utf8'), /opaque|1\.23|Collar|latitude|secret/)
})

test('an unapproved configuration or excessive batch fails before delivery', async (t) => {
  const { dir, add, bind, config } = fixture(t)
  await bind()
  for (let i = 0; i <= 1000; i++) add(1, i)
  await assert.rejects(runCollar(dir, { preview: false, now, send: assert.fail }), /1000/)
  config({ password: 'invalid-field' })
  await assert.rejects(runCollar(dir, { now }), /database path/)
})
