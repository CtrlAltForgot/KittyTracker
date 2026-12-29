import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../engine.mjs'

const base = Date.parse('2026-01-01T06:00:00.000Z')
const time = minutes => base + minutes * 60_000
const config = {
  home: { lat: 0, lon: 0, radius: 80 },
  timezone: 'America/Chicago', staleMinutes: 30, stillMinutes: 20, awayMinutes: 45,
}
const fix = (minute, m = 220, accuracy = 10) =>
  ({ at: time(minute), lat: m / 111195, lon: 0, accuracy, source: 'private address' })
const run = (points, minute, settings = {}) =>
  analyze(points, { ...config, ...settings }, time(minute))
const kinds = x => x.alerts.map(a => a.kind)

test('never invents home, trips or alerts on a blank install', () => {
  const none = run([], 500)
  assert.equal(none.status, 'unknown')
  assert.equal(none.distanceHome, null)
  assert.equal(none.latestAt, null)
  assert.equal(none.stale, false)
  assert.deepEqual(kinds(none), [])
  const unset = run([fix(0), fix(10), fix(20)], 20, { home: null })
  assert.equal(unset.status, 'unknown')
  assert.deepEqual(unset.trips, [])
  assert.deepEqual(kinds(unset), [])
})

test('rejects impossible reports, sorts independently and collapses identical observation times', () => {
  const points = Object.freeze([fix(10), fix(12, 220, -1), fix(4), fix(4, 0, 300),
    { ...fix(12), lat: 100 }, { ...fix(12), lon: Infinity }, fix(60), fix(4)])
  const r = run(points, 13)
  assert.equal(r.latestAt, time(10))
  assert.equal(r.trips[0].count, 2)
  assert.deepEqual(r.segments, [[time(4), time(10)]])
  assert.deepEqual(kinds(r), [])
  assert.equal(points[0].at, time(10))
})

test('both sides of the boundary are uncertain if the error circle crosses it', () => {
  for (const d of [71, 89]) assert.equal(run([fix(0, d, 12)], 0).status, 'uncertain')
  assert.equal(run([fix(0, 0, 100)], 0).status, 'uncertain')
  assert.equal(run([fix(0, 0, 15)], 0).status, 'home')
  assert.equal(run([fix(0, 180, 20)], 0).status, 'away')
  const result = run([fix(0, 0), fix(5), fix(10), fix(20, 82)], 20)
  assert.equal(result.awaySince, time(5))
  assert.equal(result.status, 'uncertain')
  assert.equal(result.trips[0].end, null)
  assert.deepEqual(result.candidates, [])
})

test('repeated polls cannot fake a stationary cat, freshness or a return', () => {
  const p = [fix(1, 0), ...Array(90).fill(fix(4))]
  assert.deepEqual(kinds(run(p, 26)), [])
  const stale = run(p, 64)
  assert.equal(stale.stale, true)
  assert.equal(stale.awaySince, time(4))
  assert.deepEqual(kinds(stale), ['stale'])
  assert.equal(stale.stillSince, null)
  assert.deepEqual(stale.alerts, run(p, 500).alerts)
  assert.deepEqual(run([...p, fix(70, 0)], 70).candidates, [])
})

test('stable, separate away and cluster alerts are superseded by silence and reset on return', () => {
  const p = [fix(0, 0), fix(5), fix(15, 225), fix(25, 212)]
  const rest = run(p, 25)
  assert.deepEqual(kinds(rest), ['still'])
  assert.equal(rest.stillSince, time(5))
  assert.equal(rest.trips[0].lingered, true)
  const both = run([...p, fix(50)], 50)
  assert.deepEqual(kinds(both), ['away', 'still'])
  assert.equal(both.alerts[1].key, rest.alerts[0].key)
  assert.deepEqual(kinds(run([...p, fix(50)], 80)), ['stale'])
  const home = run([...p, fix(50), fix(55, 0)], 55)
  assert.deepEqual(kinds(home), [])
  assert.equal(home.awaySince, null)
  assert.equal(home.stillSince, null)
})

test('waiting, broad circles, gradual motion and long gaps cannot establish a rest', () => {
  const rows = [
    [fix(20), fix(21), fix(22)],
    [fix(0), fix(10, 220, 90), fix(20)],
    [fix(0), fix(10, 240), fix(20, 260), fix(30, 280)],
    [fix(0), fix(7), fix(40)],
    [fix(0, 0), fix(10, 0), fix(20, 0)],
  ]
  for (const p of rows) assert.deepEqual(kinds(run(p, 40)), [])
})

test('a long gap or improbable jump breaks a segment and prevents an automatic caption', () => {
  for (const p of [[fix(0, 0), fix(5), fix(50), fix(54, 0)],
    [fix(0, 0), fix(5), fix(6, 9_000), fix(15, 0)]]) {
    const r = run(p, 55)
    assert.ok(r.trips[0].gaps > 0)
    assert.equal(r.trips[0].confirmed, false)
    assert.deepEqual(r.candidates, [])
    assert.ok(r.segments.length > 1)
  }
})

test('a caption requires a complete, well-observed outing and includes only original fixed copy', () => {
  const history = [fix(0, 0), fix(3), fix(7, 405), fix(12, 0)]
  for (const p of [history.slice(1), history.slice(0, -1), [history[0], history[1], history[3]]]) {
    assert.deepEqual(run(p, 12).candidates, [])
  }
  const r = run(history, 12)
  assert.deepEqual(r.trips, [{ start: time(3), end: time(12), count: 2,
    maxDistance: 405, gaps: 0, confirmed: true, revisited: false, lingered: false }])
  assert.equal(r.candidates.length, 1)
  assert.equal(r.candidates[0].at, time(12))
  assert.doesNotMatch(r.candidates[0].text, /\d|private|address|http|Chicago/i)
  assert.deepEqual(r.candidates, run([...history, fix(19)], 22).candidates)
})

test('favourite places require separate outings and local hour counts reflect timezone and DST', () => {
  const p = [fix(0, 0), fix(3), fix(5), fix(7), fix(11, 0)]
  assert.deepEqual(run(p, 11).favorites, [])
  const two = run([...p, fix(61, 0), fix(63, 225), fix(68, 234), fix(71, 0)], 71)
  assert.equal(two.favorites.length, 1)
  assert.equal(two.trips[0].revisited, false)
  assert.equal(two.trips[1].revisited, true)
  assert.equal(two.favorites[0].visits, 2)
  assert.equal(two.favorites[0].count, 5)
  assert.equal(two.hours.length, 24)
  assert.deepEqual(two.hours.slice(0, 2), [3, 2])
  assert.equal(two.candidates.length, 2)
  assert.notEqual(two.candidates[0].text, two.candidates[1].text)
  const summer = run([fix(180 * 1440)], 180 * 1440)
  assert.equal(summer.hours[1], 1)
})

test('captions stay fresh across many outings without disclosing names, dates, coordinates or links', () => {
  const p = []
  for (let i = 0; i < 60; i++) {
    const t = i * 15
    p.push(fix(t, 0), fix(t + 3, 200 + 2 * i), fix(t + 6, 200 + 2 * i), fix(t + 10, 0))
  }
  const r = run(p, 900, { name: 'private-name', publicEmail: 'me@example.com' })
  assert.equal(r.candidates.length, 60)
  for (let i = 0; i < r.candidates.length; i++) {
    const text = r.candidates[i].text
    assert.ok(text.length && text.length <= 280)
    assert.doesNotMatch(text, /\d|private|address|https?|Chicago|@|example/i)
    assert.ok(!r.candidates.slice(Math.max(0, i - 11), i).some(c => c.text === text))
  }
})
