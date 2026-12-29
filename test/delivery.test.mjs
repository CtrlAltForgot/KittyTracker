import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import http2 from 'node:http2'
import { pushReady, push, xStart, xFinish, xRefresh, xPost } from '../delivery.mjs'

const clientId = 'example_client'
const redirectUri = 'https://example.invalid/oauth/callback'
const sample = { access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 7200,
  scope: 'offline.access users.read tweet.read tweet.write', token_type: 'bearer' }
const options = { clientId, redirectUri, verifier: 'example-verifier', code: 'mock-code' }

function fakeX(t, ...replies) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init })
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    if (reply instanceof Response) return reply
    return Response.json(reply)
  })
  return calls
}

test('X requests S256 PKCE, only the needed scopes and fresh random state', () => {
  const a = xStart({ clientId, redirectUri }), b = xStart({ clientId, redirectUri })
  const u = new URL(a.url), v = u.searchParams
  assert.equal(u.origin + u.pathname, 'https://x.com/i/oauth2/authorize')
  assert.equal(v.get('redirect_uri'), redirectUri)
  assert.equal(v.get('client_id'), clientId)
  assert.equal(v.get('response_type'), 'code')
  assert.equal(v.get('state'), a.state)
  assert.notEqual(a.state, b.state)
  assert.notEqual(a.verifier, b.verifier)
  assert.match(a.verifier, /^[A-Za-z0-9._~-]{43,128}$/)
  assert.ok(!a.url.includes(a.verifier))
  assert.equal(v.get('code_challenge_method'), 'S256')
  assert.equal(v.get('code_challenge'), createHash('sha256').update(a.verifier).digest('base64url'))
  assert.deepEqual(v.get('scope').split(' ').sort(), ['offline.access', 'tweet.read', 'tweet.write', 'users.read'])
  assert.throws(() => xStart({ clientId, redirectUri: 'http://example.invalid/auth' }))
})

test('confidential code exchange confirms the connected account without putting secrets in the URL', async t => {
  const before = Date.now(), calls = fakeX(t, sample, { data: { username: 'SirBeans' } })
  const result = await xFinish({ ...options, clientSecret: 'fake-example' })
  assert.equal(result.username, 'SirBeans')
  assert.equal(result.refreshToken, sample.refresh_token)
  assert.equal(result.accessToken, sample.access_token)
  assert.ok(result.expiresAt >= before + 7_200_000 && result.expiresAt <= Date.now() + 7_200_000)
  assert.equal(calls.length, 2)
  const [exchange, profile] = calls
  assert.equal(exchange.url, 'https://api.x.com/2/oauth2/token')
  assert.equal(exchange.method, 'POST')
  assert.equal(exchange.redirect, 'error')
  assert.equal(exchange.headers.Authorization, 'Basic ' + Buffer.from(clientId + ':fake-example').toString('base64'))
  assert.deepEqual(Object.fromEntries(exchange.body), {
    grant_type: 'authorization_code', code: options.code, redirect_uri: redirectUri, code_verifier: options.verifier,
  })
  assert.equal(profile.headers.Authorization, 'Bearer ' + sample.access_token)
  assert.equal(profile.url, 'https://api.x.com/2/users/me')
})

test('public clients use the client ID while refresh rotates or preserves the latest refresh token', async t => {
  const calls = fakeX(t, sample, { ...sample, refresh_token: undefined })
  const tokens = await xRefresh({ clientId, refreshToken: 'previous' })
  assert.equal(tokens.refreshToken, sample.refresh_token)
  assert.deepEqual(Object.fromEntries(calls[0].body), {
    grant_type: 'refresh_token', refresh_token: 'previous', client_id: clientId,
  })
  assert.equal(calls[0].headers.Authorization, undefined)
  const second = await xRefresh({ clientId, clientSecret: 'fake-example', refreshToken: tokens.refreshToken })
  assert.equal(second.refreshToken, tokens.refreshToken)
  assert.equal(calls[1].body.has('client_id'), false)
})

test('post sends a text-only payload and keeps large post IDs as strings', async t => {
  const data = { id: '1234567890123456789' }, calls = fakeX(t, { data })
  const text = 'checked on the outside. still enormous.'
  assert.equal(await xPost('sample', text, 'account:private-post-key'), data.id)
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.method, 'POST')
  assert.equal(call.url, 'https://api.x.com/2/tweets')
  assert.equal(call.headers.Authorization, 'Bearer sample')
  assert.deepEqual(JSON.parse(call.body), { text })
  assert.match(call.headers['Idempotency-Key'], /^[a-zA-Z0-9_-]{43}$/)
})

test('X errors never echo private details or automatically retry an uncertain result', async t => {
  const calls = fakeX(t, new Response('private response', { status: 403 }), new Error('private'),
    { ...sample, scope: 'tweet.read' }, { ...sample, refresh_token: undefined }, { data: {} })
  await assert.rejects(() => xPost('example', 'hello'), e => e.status === 403 && !e.message.includes('private'))
  await assert.rejects(() => xPost('example', 'hello'), e => !e.message.includes('private'))
  await assert.rejects(() => xFinish(options), /grant read/)
  await assert.rejects(() => xFinish(options), /offline access/)
  await assert.rejects(() => xPost('example', 'hello'), /post ID/)
  await assert.rejects(() => xPost('example', ' '), /length/)
  assert.equal(calls.length, 5)
})

function fakeAPNs(t, ...replies) {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-apns-'))
  const file = join(dir, 'test.p8')
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const config = { APNS_KEY_FILE: file, APNS_TEAM_ID: 'TESTTEAM01', APNS_KEY_ID: 'TESTKEY001',
    APNS_BUNDLE_ID: 'invalid.example.cat', APNS_PRODUCTION: '0' }
  const before = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  Object.assign(process.env, config)
  const calls = [], sessions = []
  t.mock.method(http2, 'connect', host => {
    const session = new EventEmitter()
    sessions.push(session)
    session.close = session.destroy = () => { session.closed = true; session.emit('close') }
    session.setTimeout = session.unref = () => {}
    session.request = headers => {
      const stream = new EventEmitter()
      stream.end = payload => {
        calls.push({ host, headers, payload })
        const [status, reason] = replies.shift()
        queueMicrotask(() => {
          if (status) {
            stream.emit('response', { ':status': status })
            if (reason) stream.emit('data', Buffer.from(JSON.stringify({ reason })))
            stream.emit('end')
          }
          stream.emit('close')
        })
      }
      return stream
    }
    return session
  })
  assert.equal(pushReady(), false)
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  assert.equal(pushReady(), true)
  return { publicKey, calls, sessions }
}

const device = 'ab'.repeat(32)
test('APNs signs a verified ES256 JWT, reuses sessions, and isolates development from production', async t => {
  const { calls, sessions, publicKey } = fakeAPNs(t, [200], [200], [200])
  await push(device, 'Cat alert', 'One new message.')
  await push(device, 'Another alert', 'Check the inbox.')
  const { headers, host, payload } = calls[0]
  assert.equal(sessions.length, 1)
  assert.equal(host, 'https://api.sandbox.push.apple.com')
  assert.equal(headers[':path'], '/3/device/' + device)
  assert.equal(headers[':method'], 'POST')
  assert.equal(headers['apns-topic'], process.env.APNS_BUNDLE_ID)
  assert.equal(headers['apns-push-type'], 'alert')
  assert.deepEqual(JSON.parse(payload), { aps: { alert: { title: 'Cat alert', body: 'One new message.' }, sound: 'default' } })
  assert.equal(headers.authorization, calls[1].headers.authorization)
  const [a, b, signature] = headers.authorization.slice(7).split('.')
  const unpack = value => JSON.parse(Buffer.from(value, 'base64url'))
  assert.deepEqual(unpack(a), { alg: 'ES256', kid: process.env.APNS_KEY_ID })
  assert.equal(unpack(b).iss, process.env.APNS_TEAM_ID)
  assert.ok(Math.abs(unpack(b).iat - Date.now() / 1000) < 5)
  assert.ok(verify('sha256', Buffer.from(a + '.' + b), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  process.env.APNS_PRODUCTION = '1'
  await push(device, 'Cat alert', 'One new message.')
  assert.equal(calls[2].host, 'https://api.push.apple.com')
  assert.equal(sessions[0].closed, true)
})

test('APNs retires invalid devices while preserving registrations on temporary or configuration errors', async t => {
  const { calls } = fakeAPNs(t, [410, 'Unregistered'], [400, 'BadDeviceToken'], [400, 'DeviceTokenNotForTopic'],
    [403, 'InvalidProviderToken'], [429], [503], [0])
  const send = () => push(device, 'Alert', 'Check inbox.')
  for (let i = 0; i < 3; i++) await assert.rejects(send, e => e.invalidDevice === true)
  for (let i = 0; i < 4; i++) await assert.rejects(send, e => !e.invalidDevice)
  await assert.rejects(() => push('bad/path', 'Alert', 'Check inbox.'), e => e.invalidDevice === true)
  await assert.rejects(() => push(device, 'Alert', '🐱'.repeat(1024)), /payload/)
  delete process.env.APNS_TEAM_ID
  assert.equal(pushReady(), false)
  await assert.rejects(send, /Configure/)
  assert.equal(calls.length, 7)
})
