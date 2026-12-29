// Local history adapter. Run under the private data owner's identity, never in
// the public HTTP process. No Apple SDK, sign-in, session or refresh endpoint.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, lstatSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const WEEK = 7 * 86400_000
const PIN = /^[a-f0-9]{64}$/
const TOKEN = /^[a-zA-Z0-9_-]{43}$/
class Problem extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new Problem(message)
}

function localFile(dir, name) {
  const path = join(dir, name)
  const file = lstatSync(path)
  requireValue(
    file.isFile() && !(file.mode & 0o077) && file.size <= 512_000,
    'Use small private files with mode 0600.',
  )
  return readFileSync(path, 'utf8')
}

function configuration(dir) {
  const stat = lstatSync(dir)
  requireValue(stat.isDirectory() && !(stat.mode & 0o077), 'Use a private directory with mode 0700.')
  const cfg = JSON.parse(localFile(dir, 'collar.json'))
  requireValue(
    cfg &&
      Object.keys(cfg).every((k) => ['database', 'label', 'since', 'pin'].includes(k)) &&
      typeof cfg.database === 'string' &&
      isAbsolute(cfg.database) &&
      lstatSync(cfg.database).isFile() &&
      typeof cfg.label === 'string' &&
      cfg.label.trim().length > 0 &&
      cfg.label.length <= 200,
    'Check the local database path and exact collar label.',
  )
  const since = Date.parse(cfg.since)
  requireValue(
    typeof cfg.since === 'string' &&
      Number.isSafeInteger(since) &&
      new Date(since).toISOString() === cfg.since,
    'Choose an explicit UTC start time including milliseconds.',
  )
  return { ...cfg, since }
}

// Match once by label for preview, then require a fingerprint of the actual
// paired item as well. Numeric row IDs and display names can be reused.
function history(cfg, now) {
  const db = new DatabaseSync(cfg.database, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1500; BEGIN')
    const tables = db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name IN ('beacons','locations')",
      )
      .all()
    requireValue(tables.length === 2, 'Unrecognized history schema.')
    const matches = db
      .prepare(
        `SELECT id, kind, enabled, apple_identifier, paired_at
      FROM main.beacons WHERE coalesce(nullif(display_name,''), name) = ? COLLATE BINARY LIMIT 2`,
      )
      .all(cfg.label)
    const tag = matches[0]
    requireValue(
      matches.length === 1 &&
        tag.kind === 'airtag' &&
        tag.enabled === 1 &&
        typeof tag.apple_identifier === 'string' &&
        tag.apple_identifier.length > 0,
      'Expected one enabled AirTag with a unique matching label.',
    )
    const pin = createHash('sha256')
      .update(JSON.stringify([tag.apple_identifier, tag.paired_at]))
      .digest('hex')
    if (cfg.pin !== undefined) requireValue(cfg.pin === pin, 'The collar identity changed. Sync stopped.')
    const lower = Math.max(now - WEEK, cfg.since)
    const rows = db
      .prepare(
        `SELECT observed_at, latitude, longitude, accuracy_m
      FROM main.locations WHERE beacon_id=? AND observed_at BETWEEN ? AND ?
      ORDER BY observed_at LIMIT 20001`,
      )
      .all(tag.id, Math.ceil(lower / 1000), Math.floor(now / 1000))
    requireValue(rows.length <= 20000, 'Too much history. Choose a more recent start time.')
    const points = []
    for (const { observed_at, latitude: lat, longitude: lon, accuracy_m: accuracy } of rows) {
      const at = observed_at * 1000
      if (
        Number.isSafeInteger(observed_at) &&
        at >= lower &&
        at <= now &&
        Number.isFinite(lat) &&
        Math.abs(lat) <= 90 &&
        Number.isFinite(lon) &&
        Math.abs(lon) <= 180 &&
        Number.isInteger(accuracy) &&
        accuracy >= 1 &&
        accuracy <= 5000
      ) {
        points.push({ at, lat, lon, accuracy })
      }
    }
    return { pin, points, skipped: rows.length - points.length }
  } finally {
    db.close()
  }
}

// Never follow a redirect, use the public domain, or accept a destination from
// a source record. A failed write stops the worker for operator review.
async function sendToKitty(points, token, send) {
  requireValue(
    process.env.NODE_USE_ENV_PROXY !== '1' && !process.execArgv.includes('--use-env-proxy'),
    'Run the local worker without a proxy.',
  )
  const port = Number(process.env.PORT ?? 8080)
  requireValue(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid local port.')
  const res = await send('http://127.0.0.1:' + port + '/api/ingest', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ points }),
  })
  requireValue(res.ok, 'Local ingestion failed. Check the input key and local service.')
  const result = await res.json()
  requireValue(
    result.ok === true &&
      Number.isInteger(result.added) &&
      result.added >= 0 &&
      result.added <= points.length,
    'Unexpected acknowledgement from local service.',
  )
  return result.added
}

export async function runCollar(dir, { preview = true, now = Date.now(), send = fetch } = {}) {
  const cfg = configuration(dir)
  requireValue(cfg.since <= now, 'The chosen start time is in the future.')
  requireValue(
    preview || (typeof cfg.pin === 'string' && PIN.test(cfg.pin)),
    'Preview and pin the collar before sync.',
  )
  const { pin, points, skipped } = history(cfg, now)
  if (preview) return { preview, pin, eligible: points.length, skipped }
  const token = localFile(dir, 'input.key').trim()
  requireValue(TOKEN.test(token), 'Expected a KittyTracker write-only input key.')
  let receipt
  try {
    receipt = JSON.parse(localFile(dir, 'receipt.json'))
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    receipt = { pin, sent: [] }
  }
  requireValue(
    receipt?.pin === pin && Array.isArray(receipt.sent) && receipt.sent.every(Number.isSafeInteger),
    'Receipt mismatch. Review the selected source.',
  )
  // A high-water mark would drop delayed observations. Keep exact timestamps
  // so deleting a sighting in KittyTracker also survives the next sync.
  const sent = new Set(receipt.sent.filter((at) => at >= now - WEEK))
  const pending = points.filter((p) => !sent.has(p.at))
  requireValue(pending.length <= 1000, 'More than 1000 new reports. Shorten the initial window.')
  if (!pending.length) return { preview, added: 0, skipped }
  const added = await sendToKitty(pending, token, send)
  for (const { at } of pending) sent.add(at)
  const tmp = join(dir, '.receipt-' + process.pid)
  writeFileSync(tmp, JSON.stringify({ pin, sent: [...sent] }), { mode: 0o600, flag: 'wx' })
  try {
    renameSync(tmp, join(dir, 'receipt.json'))
  } finally {
    rmSync(tmp, { force: true })
  }
  return { preview, added, skipped }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  const [, , mode, dir] = process.argv
  try {
    requireValue(
      process.argv.length === 4 && ['preview', 'once', 'watch'].includes(mode),
      'Usage: node collar.mjs preview|once|watch PRIVATE_DIRECTORY',
    )
    do {
      const result = await runCollar(dir, { preview: mode === 'preview' })
      if (mode !== 'watch' || result.added) console.log(JSON.stringify(result))
      if (mode === 'watch') await delay(60_000)
    } while (mode === 'watch')
  } catch (err) {
    console.error(err instanceof Problem ? err.message : 'Sync stopped. Check the local files and service.')
    process.exitCode = 1
  }
}
