import { DAY } from './store.mjs'
export function check(condition, error = 'Check the submitted values.', status = 400) {
  if (!condition) throw Object.assign(new Error(error), { http: status })
}
export function field(v, max, required = false) {
  check(
    typeof v === 'string' && v.trim().length <= max && (!required || v.trim()),
    'Check missing or overly long fields.',
  )
  return v.trim()
}
const range = (v, min, max) => Number.isFinite(v) && v >= min && v <= max
function coords(p) {
  check(p && range(p.lat, -90, 90) && range(p.lon, -180, 180), 'Enter valid latitude and longitude.')
  return { lat: p.lat, lon: p.lon }
}
export function point(p, t) {
  const pos = coords(p)
  check(range(p.accuracy, 1, 5000), 'Accuracy must be 1–5,000 metres.')
  check(
    Number.isSafeInteger(p.at) && range(p.at, t - 365 * DAY, t),
    'Use the actual observation time within the past year, in milliseconds.',
  )
  return { ...pos, accuracy: p.accuracy, at: p.at }
}
export function validateSettings(body, connected) {
  const patch = {}
  const fields = { name: 40, bio: 400, description: 200, finder: 600, contact: 160, handle: 15, timezone: 80 }
  for (const [k, v] of Object.entries(body)) {
    if (Object.hasOwn(fields, k)) {
      patch[k] = field(v, fields[k])
      if (k === 'handle') check(/^\w{0,15}$/.test(patch[k]), 'Enter the X handle without @.')
      if (k === 'timezone') {
        try {
          new Intl.DateTimeFormat('en', { timeZone: patch[k] })
        } catch {
          check(false, 'Enter a valid IANA time zone.')
        }
      }
    } else if (['lost', 'autoFeed', 'autoX', 'shareStats'].includes(k)) {
      check(typeof v === 'boolean')
      check(k !== 'autoX' || !v || connected, 'Connect X first.')
      patch[k] = v
    } else if (['staleMinutes', 'stillMinutes', 'awayMinutes'].includes(k)) {
      check(Number.isInteger(v) && range(v, 5, 10080), 'Alert thresholds must be 5 to 10,080 minutes.')
      patch[k] = v
    } else if (k === 'home') {
      if (v === null) patch.home = null
      else {
        check(v && range(v.radius, 20, 2000), 'Home radius must be 20–2,000 metres.')
        patch.home = { ...coords(v), radius: v.radius }
      }
    } else check(false, 'Unrecognized setting.')
  }
  return patch
}
