import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { alerts, subscription } from '../webpush.mjs'
const keys = { p256dh: 'B'.repeat(87), auth: 'B'.repeat(22) }
const example = { endpoint: 'https://web.push.apple.com/QTEST', keys }
test('Web push accepts recognized providers only', () => {
  assert.deepEqual(subscription(example), example)
  for (const endpoint of [
    'http://web.push.apple.com/foo',
    'https://web.push.apple.com.evil.example/a',
    'https://web.push.apple.com@localhost/foo',
    'https://127.0.0.1/test',
    'https://web.push.apple.com:9090/foo',
  ])
    assert.equal(subscription({ endpoint, keys }), null)
  assert.equal(subscription({ endpoint: example.endpoint, keys: {} }), null)
})
test('Browser alerts belong to signed in sessions and discard expired subscriptions', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(
    "CREATE TABLE sessions(hash TEXT PRIMARY KEY,expires INTEGER);CREATE TABLE config(name TEXT PRIMARY KEY,value TEXT);INSERT INTO sessions VALUES ('a',100),('b',40)",
  )
  const received = []
  const p = alerts(db, 'https://kitty.example.org', {
    async sendNotification(target, body, options) {
      if (target.endpoint.endsWith('gone')) throw { statusCode: 410 }
      received.push({ target, body, options })
    },
  })
  p.register('a', example)
  p.register('b', { endpoint: example.endpoint + '2', keys })
  assert.equal(p.status('a').active, true)
  assert.ok(p.status('a').publicKey)
  assert.equal(p.status('a').privateKey, undefined)
  await p.broadcast('Notice', 'Message', 50)
  assert.equal(received.length, 1)
  assert.equal(received[0].options.TTL, 900)
  p.register('a', { endpoint: example.endpoint + 'gone', keys })
  assert.equal(await p.send('a', 'Test', 'Expired'), false)
  assert.equal(p.status('a').active, false)
  db.exec('DELETE FROM sessions')
  assert.equal(p.status('b').active, false)
  db.close()
})
