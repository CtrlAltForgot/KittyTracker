import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import http2 from 'node:http2'

const timeout = 12_000
const digest = input => createHash('sha256').update(input).digest('base64url')
const scopes = ['tweet.read', 'users.read', 'tweet.write', 'offline.access']
const nonempty = v => typeof v === 'string' && v.trim().length > 0

// Only the authorization URL goes to the browser. The caller binds state and
// verifier to the owner session and consumes them once before calling xFinish.
export function xStart({ clientId, redirectUri }) {
  const callback = URL.parse(redirectUri)
  if (!nonempty(clientId) || !callback || callback.username || callback.password || callback.hash ||
      !(callback.protocol === 'https:' || (callback.protocol === 'http:' &&
          ['127.0.0.1', '[::1]', 'localhost'].includes(callback.hostname)))) {
    throw new Error('Check the X client ID and HTTPS callback URL.')
  }
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const params = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: scopes.join(' '),
    state, code_challenge: digest(verifier), code_challenge_method: 'S256',
  })
  return { url: 'https://x.com/i/oauth2/authorize?' + params.toString().replaceAll('+', '%20'), state, verifier }
}

// Never reflect a remote response, a request URL containing credentials, or
// an underlying fetch error into the owner's dashboard or logs.
async function xRequest(path, init) {
  let response
  try {
    response = await fetch('https://api.x.com/2/' + path, {
      ...init, signal: AbortSignal.timeout(timeout), redirect: 'error', cache: 'no-store',
    })
  } catch {
    throw new Error('No response from X. Check the account before retrying a post.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    const hints = {
      400: 'Check the OAuth callback, grant or post.',
      401: 'Reconnect the X account.',
      402: 'Check X API credits.',
      403: 'Check write permissions and duplicate content.',
      429: 'Try again later.',
    }
    const error = new Error('X returned HTTP ' + response.status + '. ' + (hints[response.status] || 'Check the X developer console.'))
    error.status = response.status
    throw error
  }
  try { return await response.json() }
  catch { throw new Error('X returned an unreadable response.') }
}

async function exchange(clientId, clientSecret, form) {
  if (!nonempty(clientId) || !Object.values(form).every(nonempty)) throw new Error('Incomplete X authorization.')
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (nonempty(clientSecret)) {
    headers.Authorization = 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64')
  } else {
    form.client_id = clientId
  }
  const started = Date.now()
  const r = await xRequest('oauth2/token', { method: 'POST', headers, body: new URLSearchParams(form) })
  const refreshToken = r?.refresh_token ?? form.refresh_token
  const expiresAt = started + Number(r?.expires_in) * 1000
  if (!nonempty(r?.access_token) || !nonempty(refreshToken) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= started ||
      (r.token_type && String(r.token_type).toLowerCase() !== 'bearer')) {
    throw new Error('Incomplete X token grant. Reconnect with offline access enabled.')
  }
  if (r.scope && !scopes.every(s => String(r.scope).split(/\s+/).includes(s))) {
    throw new Error('Reconnect X and grant read, write and offline access.')
  }
  return { accessToken: r.access_token, refreshToken, expiresAt }
}

export async function xFinish({ clientId, clientSecret, redirectUri, verifier, code }) {
  const tokens = await exchange(clientId, clientSecret, {
    grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier,
  })
  const profile = await xRequest('users/me', {
    method: 'GET', headers: { Authorization: 'Bearer ' + tokens.accessToken },
  })
  const username = profile?.data?.username
  if (!nonempty(username) || !/^[A-Za-z0-9_]{1,15}$/.test(username)) throw new Error('X did not confirm the connected username.')
  return { ...tokens, username }
}

export async function xRefresh({ clientId, clientSecret, refreshToken }) {
  return exchange(clientId, clientSecret, { grant_type: 'refresh_token', refresh_token: refreshToken })
}

export async function xPost(accessToken, text, stablePostKey) {
  if (!nonempty(accessToken) || !nonempty(text) || Array.from(text).length > 280) {
    throw new Error('Check the X connection and post length.')
  }
  const headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' }
  // X may ignore this header. The server still has to record attempts and
  // avoid automatically replaying mutations after an ambiguous result.
  if (nonempty(stablePostKey)) headers['Idempotency-Key'] = digest(stablePostKey)
  const r = await xRequest('tweets', { method: 'POST', headers, body: JSON.stringify({ text }) })
  const xid = r?.data?.id
  if (typeof xid !== 'string' || !/^\d{1,20}$/.test(xid)) throw new Error('X did not return a post ID. Check the account before retrying.')
  return xid
}

// APNs signing keys stay on the server. Reuse the ES256 provider token for
// 45 minutes, well inside Apple's 20–60 minute rotation window.
let provider
function configuration() {
  const { APNS_KEY_FILE: file, APNS_KEY_ID: kid, APNS_TEAM_ID: iss, APNS_BUNDLE_ID: topic, APNS_PRODUCTION } = process.env
  if (![file, kid, iss, topic].every(nonempty) || !/^[A-Za-z0-9.-]+$/.test(topic) ||
      ![kid, iss].every(s => /^[A-Za-z0-9]{10}$/.test(s))) return null
  const host = APNS_PRODUCTION === '1' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 16_384) return null
    const identity = JSON.stringify([file, kid, iss, topic, host, stat.mtimeMs, stat.ino, stat.size])
    if (provider?.identity === identity) return provider
    const key = createPrivateKey(readFileSync(file))
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null
    provider?.session?.close()
    provider = { identity, key, kid, iss, topic, host }
    return provider
  } catch { return null }
}

export function pushReady() { return Boolean(configuration()) }

function bearer(cfg) {
  const now = Math.floor(Date.now() / 1000)
  if (!cfg.jwt || now < cfg.iat || now - cfg.iat >= 45 * 60) {
    const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')
    const message = encode({ alg: 'ES256', kid: cfg.kid }) + '.' + encode({ iss: cfg.iss, iat: now })
    const signature = sign('sha256', Buffer.from(message), { key: cfg.key, dsaEncoding: 'ieee-p1363' })
    cfg.jwt = message + '.' + signature.toString('base64url')
    cfg.iat = now
  }
  return 'bearer ' + cfg.jwt
}

function connection(cfg) {
  if (cfg.session && !cfg.session.closed && !cfg.session.destroyed) return cfg.session
  const session = http2.connect(cfg.host, { minVersion: 'TLSv1.2' })
  cfg.session = session
  session.on('error', () => session.destroy())
  session.on('goaway', () => session.close())
  session.on('close', () => { if (cfg.session === session) cfg.session = null })
  session.setTimeout(5 * 60_000, () => session.close())
  session.unref()
  return session
}

export async function push(deviceToken, title, body) {
  const cfg = configuration()
  if (!cfg) throw new Error('Configure the APNs signing key, team, key ID and bundle ID.')
  if (typeof deviceToken !== 'string' || !/^(?:[a-f0-9]{2}){1,512}$/i.test(deviceToken)) {
    throw Object.assign(new Error('Invalid APNs device token.'), { invalidDevice: true })
  }
  if (!nonempty(title) || !nonempty(body)) throw new Error('An alert needs a title and message.')
  const payload = JSON.stringify({ aps: { alert: { title, body }, sound: 'default' } })
  if (Buffer.byteLength(payload) > 4096) throw new Error('Alert exceeds the APNs payload limit.')
  const headers = {
    ':method': 'POST', ':path': '/3/device/' + deviceToken, authorization: bearer(cfg),
    'apns-push-type': 'alert', 'apns-topic': cfg.topic, 'apns-priority': '10',
    'apns-expiration': String(Math.floor(Date.now() / 1000) + 15 * 60),
    [http2.sensitiveHeaders]: [':path', 'authorization'],
  }
  return new Promise((resolve, reject) => {
    let stream, status, reply = '', done = false
    const timer = setTimeout(() => {
      finish(new Error('APNs timed out.'))
      stream?.close(http2.constants.NGHTTP2_CANCEL)
    }, timeout)
    function finish(error) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const lost = () => finish(new Error('No complete response from APNs.'))
    try {
      stream = connection(cfg).request(headers)
      stream.on('error', lost).on('aborted', lost).on('close', lost)
      stream.on('response', h => { status = h[':status'] })
      stream.on('data', chunk => { if (reply.length < 4096) reply += chunk })
      stream.on('end', () => {
        if (status === 200) return finish()
        if (!status) return lost()
        let reason
        try { reason = JSON.parse(reply).reason } catch {}
        if (reason === 'ExpiredProviderToken') cfg.jwt = null
        const error = new Error('APNs rejected the alert (HTTP ' + status + ').')
        error.status = status
        error.invalidDevice = status === 410 ||
          (status === 400 && ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason))
        finish(error)
      })
      stream.end(payload)
    } catch { lost() }
  })
}
