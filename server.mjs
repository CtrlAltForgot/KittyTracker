import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from './store.mjs'
import { api } from './api.mjs'
import { check } from './validate.mjs'

const web = fileURLToPath(new URL('./web/', import.meta.url))
const types = {
  '.webmanifest': 'application/manifest+json',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}
export function handler(store, trustCloudflare = false) {
  const route = api(store),
    origin = store.origin
  const assets = new Map()
  for (const file of readdirSync(web)) {
    if (types[extname(file)])
      assets.set('/' + file, { type: types[extname(file)], binary: readFileSync(resolve(web, file)) })
  }
  assets.set('/', assets.get('/index.html'))
  assets.set('/owner', assets.get('/owner.html'))
  const headers = {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; connect-src 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
  }
  return async function handle(req, res) {
    function send(status, body, extra = {}) {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra })
      res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
    }
    try {
      const { method } = req,
        h = req.headers
      const url = new URL(req.url, origin),
        path = url.pathname
      if (method === 'GET' && path === '/health') return send(200, { ok: true })
      if (method === 'GET' && assets.get(path)) {
        const asset = assets.get(path)
        return send(200, asset.binary, { 'Content-Type': asset.type })
      }
      check(path.startsWith('/api/'), 'Not found.', 404)
      check(method === 'GET' || method === 'POST', 'Method not allowed.', 405)
      if (path !== '/api/x/callback')
        check(!h.origin || h.origin === origin, 'Unexpected origin. Check PUBLIC_URL.', 403)
      let body = {}
      if (method === 'POST') {
        check(/^application\/json(?:;|$)/i.test(h['content-type'] || ''), 'JSON required.', 415)
        const limit =
          path === '/api/photo' ? 5610000 : path === '/api/ingest' || path === '/api/points' ? 200000 : 12500
        let n = 0,
          chunks = []
        for await (const chunk of req) {
          n += chunk.length
          check(n <= limit, 'Request too large.', 413)
          chunks.push(chunk)
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString())
        } catch {
          check(false, 'Invalid JSON.')
        }
        check(body && typeof body === 'object' && !Array.isArray(body))
      }
      const cookie =
        (h.cookie || '')
          .split(/;\s*/)
          .find((p) => p.startsWith(origin.startsWith('https:') ? '__Host-kitty=' : 'kitty='))
          ?.split('=')[1] || ''
      const bearer = h.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1] || ''
      const ip = (trustCloudflare && h['cf-connecting-ip']) || req.socket.remoteAddress
      const data = await route({
        method,
        path,
        query: url.searchParams,
        body,
        bearer,
        cookie,
        ip,
        browser: h['x-kitty-web'] === '1',
      })
      if (data.redirect) return send(303, {}, { Location: data.redirect, 'Referrer-Policy': 'no-referrer' })
      if (data.binary)
        return send(200, data.binary, {
          'Content-Type': data.type,
          ...(data.attachment
            ? { 'Content-Disposition': 'attachment; filename="' + data.attachment + '"' }
            : {}),
        })
      send(200, data.json ?? data, data.cookie ? { 'Set-Cookie': data.cookie } : {})
    } catch (e) {
      if (!e.http) console.error('Request failed', e.code || e.name)
      send(e.http || 500, { error: e.http ? e.message : 'Request failed. Please try again.' })
    }
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.umask(0o077)
  const port = Number(process.env.PORT || 8080)
  const url = new URL(process.env.PUBLIC_URL || 'http://localhost:' + port)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
    throw Error('Set PUBLIC_URL to an HTTPS origin.')
  const store = await openStore(process.env.DATA_DIR || './data', url.origin)
  if (process.argv[2] === 'reset-password') {
    await store.reset()
    store.db.close()
    console.log('Sessions cleared. New password written to the private bootstrap file.')
  } else {
    const server = createServer(
      { requestTimeout: 20000, headersTimeout: 10000 },
      handler(store, process.env.TRUST_CLOUDFLARE === '1'),
    )
    const poll = () => store.tick().catch(() => console.error('Background check failed.'))
    const timer = setInterval(poll, 60000)
    poll()
    server.listen(port, process.env.BIND || '127.0.0.1', () =>
      console.log('KittyTracker ready on port ' + port),
    )
    for (const event of ['SIGINT', 'SIGTERM'])
      process.once(event, () => {
        clearInterval(timer)
        server.close(() => {
          store.db.close()
          process.exit(0)
        })
      })
  }
}
