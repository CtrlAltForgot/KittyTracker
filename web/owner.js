import { mountMap } from './map.js'
const $ = (id) => document.getElementById(id)
const esc = (v) =>
  String(v ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c],
  )
const pages = {
  map: 'Map',
  journal: 'History',
  inbox: 'Inbox',
  profile: 'Public page',
  social: 'Diary & X',
  settings: 'Settings',
}
let data,
  dispose,
  noticeTimer,
  screen = 'map',
  period = '24',
  listSize = 30
const getForm = (f) => Object.fromEntries(new FormData(f))
const date = (t) =>
  new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
const span = (ms) => {
  const m = Math.max(0, Math.floor(ms / 60000))
  return m < 1
    ? 'Just now'
    : m < 60
      ? m + ' min'
      : m < 1440
        ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
        : Math.floor(m / 1440) + 'd ' + (Math.floor(m / 60) % 24) + 'h'
}
const since = (t) => (Date.now() - t < 60000 ? 'Just now' : span(Date.now() - t) + ' ago')
function toast(message, fail = false) {
  clearTimeout(noticeTimer)
  $('notice').textContent = message
  $('notice').className = fail ? 'fail' : ''
  $('notice').hidden = false
  noticeTimer = setTimeout(() => ($('notice').hidden = true), 5000)
}
function signedOut() {
  dispose?.()
  data = null
  $('content').replaceChildren()
  $('app').hidden = $('logout').hidden = $('loading').hidden = true
  $('gate').hidden = false
  $('pin').close()
  try {
    sessionStorage.removeItem('kitty.map.streetTiles.v1')
  } catch {}
}
async function api(path, body) {
  const r = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Kitty-Web': '1' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (r.status === 401) signedOut()
  const result = await r.json()
  if (!r.ok) throw Error(result.error || 'Something went wrong.')
  return result
}
async function reload() {
  data = await api('dashboard')
  $('loading').hidden = $('gate').hidden = true
  $('app').hidden = $('logout').hidden = false
  draw()
}
function action(id, fn) {
  const el = $(id)
  if (!el) return
  const form = el.tagName === 'FORM'
  el[form ? 'onsubmit' : 'onclick'] = async (event) => {
    event.preventDefault()
    const btn = form ? event.submitter : el
    if (btn) btn.disabled = true
    try {
      await fn(el)
    } catch (e) {
      if ($('pin').open) $('logError').textContent = e.message
      else toast(e.message, true)
    } finally {
      if (btn) btn.disabled = false
    }
  }
}
async function save(path, body, msg = 'Saved') {
  const result = await api(path, body)
  await reload()
  toast(msg)
  return result
}
action('login', async (f) => {
  await api('login', getForm(f))
  f.reset()
  await reload()
})
action('logout', async () => {
  await api('logout', {})
  signedOut()
})
action('cancel', () => $('pin').close())
function logPin(coords = {}) {
  const f = $('log')
  f.reset()
  f.elements.lat.value = coords.lat?.toFixed(6) ?? ''
  f.elements.lon.value = coords.lon?.toFixed(6) ?? ''
  const t = new Date()
  f.elements.time.max = new Date(t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  $('logError').textContent = ''
  $('pin').showModal()
}
$('paste').oninput = (e) => {
  let s = e.target.value.trim()
  try {
    const u = new URL(s)
    s =
      u.searchParams.get('coordinate') ||
      u.searchParams.get('daddr') ||
      u.searchParams.get('ll') ||
      u.searchParams.get('q') ||
      ''
  } catch {}
  const m = s.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/)
  $('log').elements.lat.value = m?.[1] || ''
  $('log').elements.lon.value = m?.[2] || ''
  $('logError').textContent =
    s && m
      ? 'Check that this pin matches the tag.'
      : e.target.value
        ? 'No coordinates found. Enter them below.'
        : ''
  if (m) $('logError').textContent = ''
}
action('log', async (f) => {
  const b = getForm(f)
  const result = await api('points', {
    lat: +b.lat,
    lon: +b.lon,
    at: new Date(b.time).getTime(),
    accuracy: +b.accuracy,
  })
  $('pin').close()
  await reload()
  toast(result.added ? 'Sighting saved' : 'Already logged at this time')
})
const button = (id, title, style = 'light') =>
  `<button type="button" id="${id}" class="${style}">${title}</button>`
const heading = (title, right = '') =>
  `<div class="row apart lead"><div><div class="eyebrow">Private journal</div><h1>${esc(title)}</h1></div><div class="row">${right}</div></div>`
const input = (key, label, value = '', type = 'text', attrs = '') =>
  `<label>${label}<input type="${type}" name="${key}" value="${esc(value)}" ${attrs}></label>`
const area = (key, label, max) =>
  `<label>${label}<textarea name="${key}" maxlength="${max}">${esc(data.settings[key])}</textarea></label>`
const toggle = (key, label, on, disabled = false) =>
  `<label><input type="checkbox" name="${key}" ${on ? 'checked' : ''} ${disabled ? 'disabled' : ''}>${label}</label>`
const entries = (items, fn, empty) =>
  items.length ? items.map((x) => `<div class="entry">${fn(x)}</div>`).join('') : `<p>${empty}</p>`
const linkMap = (p) =>
  `<a rel="noreferrer" target="_blank" href="https://maps.apple.com/?ll=${p.lat},${p.lon}&amp;q=Sighting">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} ↗</a>`
const filtered = () =>
  data.points.filter((p) => period === 'all' || Date.now() - p.at <= Number(period) * 3600000)
function map() {
  const { analysis: a, settings: s, points, messages } = data
  const last = points.at(-1)
  const state = {
    home: 'Inside home circle',
    away: 'Outside home circle',
    uncertain: 'Boundary unclear',
    unknown: last ? 'Home not set' : 'No sightings yet',
  }[a.status]
  const notes = a.alerts.map(
    (v) => `<div class="note alert"><b>${esc(v.title)}</b><p>${esc(v.body)}</p></div>`,
  )
  if (!s.home)
    notes.unshift(
      '<div class="note"><b>Start with home</b><p>Set a private home circle to measure time away and spot repeat visits.</p><a href="#settings">Set up home →</a></div>',
    )
  if (s.lost)
    notes.unshift(
      '<div class="note alert">Lost mode is active. Automatic posts are off. <a href="#profile">Update status</a></div>',
    )
  $('content').innerHTML =
    heading(
      s.name ? s.name + '’s map' : 'Sighting map',
      button('refresh', 'Refresh') + button('add', '+ Log sighting', 'warm'),
    ) +
    `
  <div class="stats">
    <div class="panel hero"><span class="eyebrow">Last reported area</span><strong>${a.stale ? 'Out of date' : state}</strong><small>${a.stale ? state + ' · ' : ''}${a.distanceHome != null ? a.distanceHome + ' m from home' : 'Waiting for a reference point'}</small></div>
    <div class="panel"><span class="eyebrow">Last sighting</span><strong>${last ? since(last.at) : '—'}</strong><small>${last ? date(last.at) + ' · ±' + last.accuracy + ' m' : 'Log a Find My pin'}</small></div>
    <div class="panel"><span class="eyebrow">Since first away report</span><strong>${a.awaySince ? span(Date.now() - a.awaySince) : '—'}</strong><small>${a.awaySince ? 'No return logged' : 'No open outing'}</small></div>
  </div>
  <div class="grid"><div class="stack">
    <div class="row apart"><h2>Recorded places</h2><select id="period" aria-label="Map history"><option value="24">Last 24 hours</option><option value="168">Last week</option><option value="720">Last 30 days</option><option value="all">All loaded</option></select></div>
    <div id="map"></div><small id="legend"></small>
  </div><aside class="stack">${notes.join('')}
    <div class="panel"><div class="row apart"><h2>Recent sightings</h2><a href="#journal">History →</a></div>
    ${entries(points.slice(-3).reverse(), (p) => `<b>${date(p.at)}</b><small>${esc(p.source)} · ±${p.accuracy} m</small>${linkMap(p)}`, 'Open Find My, select his AirTag under Items, then save the pin and its original time here.')}</div>
    <a class="panel plain" href="#inbox">Finder inbox · ${messages.length} →</a></aside></div>`
  action('add', () => logPin())
  action('refresh', reload)
  const render = () => {
    dispose?.()
    const pts = filtered()
    $('legend').textContent =
      pts.length +
      ' sightings shown. Dashed lines connect observations. His actual route between them is unknown. Tap an empty spot to log a pin.'
    dispose = mountMap($('map'), {
      points: pts,
      home: s.home,
      segments: a.segments,
      favorites: a.favorites,
      onPick: logPin,
    })
  }
  $('period').value = period
  $('period').onchange = (e) => {
    period = e.target.value
    render()
  }
  render()
}
function journal() {
  const { analysis: a, points } = data
  const hours = a.hours,
    max = Math.max(1, ...hours),
    peak = hours.indexOf(Math.max(...hours))
  $('content').innerHTML =
    heading(
      'Sighting history',
      '<a class="button light" href="/api/export">Export CSV</a>' + button('add', '+ Log sighting', 'warm'),
    ) +
    `
  <div class="grid">
    <section class="panel"><h2>Private log</h2><small>Showing up to the latest 20,000 sightings in your browser’s time zone. CSV includes the full history in UTC.</small>
    ${entries(points.slice(-listSize).reverse(), (p) => `<div class="row apart"><b>${date(p.at)}</b><small>${esc(p.source)} · ±${p.accuracy} m</small></div><div class="row apart">${linkMap(p)}<button class="light" data-remove="${p.at}">Remove</button></div>`, 'No sightings yet.')}
    ${points.length > listSize ? button('more', 'More sightings') : ''}</section>
    <aside class="stack">
      <div class="panel"><h2>Outside reports by hour</h2>
      <div class="hist">${hours.map((n, i) => `<i style="height:${(100 * n) / max}%" title="${i}:00 · ${n}"></i>`).join('')}</div>
      <div class="row apart muted"><small>Midnight</small><small>Noon</small><small>11pm</small></div>
      <p>${hours[peak] ? 'Most reports around ' + peak + ':00. ' : ''}Counts reflect when sightings were logged for, in ${esc(data.settings.timezone)}. They depend on coverage.</p></div>
      <div class="panel"><h2>Repeat visits</h2>${entries(a.favorites, (p) => `<b>${p.visits} outings · ${p.count} reports</b>${linkMap(p)}`, 'Places will appear after two separate outings to the same area.')}</div>
      <div class="panel"><h2>Recent outings</h2>${entries(a.trips.slice(-20).reverse(), (v) => `<b>${date(v.start)}</b><p>${v.end ? span(v.end - v.start) + ' until next home report' : 'Return unreported'} · ${v.maxDistance} m at farthest report</p><small>${v.count} outside reports · ${v.gaps} gaps</small>`, 'Set home and record an outside sighting first.')}</div>
    </aside>
  </div>`
  action('add', () => logPin())
  action('more', () => {
    listSize += 50
    journal()
  })
  removals('points/remove', 'Remove this private sighting?', true)
}
function removals(path, msg, at = false) {
  for (const btn of document.querySelectorAll('[data-remove]')) {
    btn.onclick = async () => {
      try {
        if (confirm(msg)) await save(path, { [at ? 'at' : 'id']: +btn.dataset.remove }, 'Removed')
      } catch (e) {
        toast(e.message, true)
      }
    }
  }
}
function inbox() {
  $('content').innerHTML =
    heading('Finder inbox', button('refresh', 'Refresh')) +
    `
  <div class="grid"><section class="panel"><h2>Private messages</h2>
  ${entries(data.messages, (p) => `<div class="row apart"><strong>${date(p.at)}</strong><button class="light" data-remove="${p.id}">Delete</button></div><div class="flow">${esc(p.message)}</div><b>Reply via ${esc(p.reply)}</b>`, 'No one has left a message yet.')}</section>
  <aside class="panel"><h2>Collar tag</h2><img class="qr" alt="Finder form QR code" src="/api/qr"><a href="/api/qr" download="KittyTracker.png">Download printable QR</a><p>Test it on another phone before printing. The form sends you a private message. Reports are unverified and expire after 30 days.</p></aside></div>`
  action('refresh', reload)
  removals('messages/remove', 'Permanently delete this message?')
}
function profile() {
  const s = data.settings
  $('content').innerHTML =
    heading(
      'Public profile',
      '<a class="button light" href="/" target="_blank" rel="noopener">View public page ↗</a>',
    ) +
    `
    <div class="grid"><form class="panel" id="profileForm"><h2>About him</h2>
    ${input('name', 'Name', s.name, 'text', 'maxlength="40"')}${area('bio', 'Bio', 400)}${area('description', 'Identifying features', 200)}
    ${area('finder', 'If someone finds him', 600)}${input('contact', 'Public contact info · optional', s.contact, 'text', 'maxlength="160"')}
    <small>Leave this blank to use only the finder form. Avoid sharing a home address.</small>
    ${input('handle', 'Public X handle without @', s.handle, 'text', 'maxlength="15" pattern="[A-Za-z0-9_]*"')}
    ${toggle('shareStats', 'Share weekly outing counts with a one-day delay', s.shareStats)}
    <button>Save public profile</button></form>
    <div class="stack"><form class="panel" id="photo"><h2>Portrait</h2><img class="portrait" src="${esc(s.photo || '/cat.svg')}" alt="Current public portrait">
    <label>JPEG, PNG or WebP up to 4 MB<input type="file" accept="image/jpeg,image/webp,image/png" required id="image"></label><small>Location metadata will be removed. Check the background before publishing.</small>
    <div class="row"><button>Publish photo</button>${s.photo ? button('removePhoto', 'Remove') : ''}</div></form>
    <div class="panel"><h2>Lost mode</h2><p>${s.lost ? 'The public page shows a lost notice.' : 'Turning this on adds a lost notice and disables automatic posts and public summaries.'}</p>${button('lost', s.lost ? 'Mark as found' : 'Show lost notice', 'danger')}</div></div></div>`
  action('profileForm', (f) =>
    save('settings', { ...getForm(f), shareStats: f.elements.shareStats.checked }, 'Profile updated'),
  )
  action('lost', () => save('settings', { lost: !s.lost }, 'Lost mode updated'))
  action('removePhoto', () => save('photo', { data: '' }))
  action('photo', async () => {
    const file = $('image').files[0]
    if (file.size > 4194304) throw Error('Choose a file under 4 MB.')
    const url = await new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.onerror = reject
      r.readAsDataURL(file)
    })
    await save('photo', { data: url.split(',')[1] }, 'Portrait published')
  })
}
function social() {
  const { x, settings: s, posts } = data
  $('content').innerHTML =
    heading('Diary & X') +
    `
    <div class="grid"><div class="stack"><form id="compose" class="panel">
    <h2>Write as ${esc(s.name || 'your cat')}</h2><textarea name="text" aria-label="Public diary post" placeholder="the door works in both directions. i checked." maxlength="250" required></textarea>
    ${toggle('shareX', 'Also send this to X', false, !x.connected)}<small>Visible to everyone. Keep location details out of your post.</small><button>Publish entry</button></form>
    <div class="panel"><h2>Published entries</h2>${entries(posts, (p) => `<div class="row apart"><small>${date(p.at)} · ${esc(p.state)}</small><button class="light" data-remove="${p.id}">Remove from site</button></div><p class="flow">${esc(p.text)}</p>${p.xid ? '<a target="_blank" rel="noreferrer" href="https://x.com/i/web/status/' + esc(p.xid) + '">View on X ↗</a>' : ''}`, 'No diary entries yet.')}</div></div>
    <div class="stack"><form id="auto" class="panel"><h2>Automatic entries</h2>
    <p>After a home sighting, two outside sightings and a return, wait at least 30 minutes before sharing a joke. No location details are included. Max three per day.</p>
    ${s.lost ? '<p class="note alert">Paused in lost mode. Re-enable after marking him found.</p>' : ''}
    ${toggle('autoFeed', 'Post on the website', s.autoFeed, s.lost)}
    ${toggle('autoX', 'Also post automatically on X', s.autoX, s.lost || !x.connected)}
    <small>X API charges may apply. Label the cat account as automated before enabling.</small>
    <button>Save automation</button></form>
    <div class="panel"><h2>X account</h2>
    <p>${x.connected ? 'Connected to @' + esc(x.username) : x.configured ? 'Ready to authorize.' : 'Register a web app in the X developer console and set this callback URL.'}</p>
    <code>${esc(x.redirectUri)}</code>
    ${x.configured ? '<div class="row">' + button('connect', x.connected ? 'Reconnect' : 'Authorize X') + button('disconnect', 'Forget X', 'danger') + '</div>' : ''}
    <details><summary>Configure OAuth 2.0</summary><form id="xconfig">
    ${input('clientId', 'Client ID', '', 'text', 'required autocomplete="off"')}
    ${input('clientSecret', 'Client secret', '', 'password', 'autocomplete="new-password"')}
    <small>Replaces the existing connection and disables automatic X posts.</small>
    <button>Save X credentials</button></form></details></div></div></div>`
  action('auto', (f) =>
    save('settings', { autoFeed: f.elements.autoFeed.checked, autoX: f.elements.autoX.checked }),
  )
  $('auto').elements.autoFeed.onchange = (e) => {
    if (!e.target.checked) $('auto').elements.autoX.checked = false
  }
  $('auto').elements.autoX.onchange = (e) => {
    if (e.target.checked) $('auto').elements.autoFeed.checked = true
  }
  action('compose', (f) =>
    save(
      'posts',
      { text: f.elements.text.value, shareX: f.elements.shareX.checked },
      'Published on the website. Check X status in the list.',
    ),
  )
  action('xconfig', (f) => save('x/config', getForm(f)))
  action('connect', async () => {
    location.assign((await api('x/connect', {})).url)
  })
  action('disconnect', () =>
    save('x/disconnect', {}, 'Local X connection removed. Revoke access in X settings too.'),
  )
  removals('posts/remove', 'Remove this entry from the site? Any copy on X will stay there.')
}
function settings() {
  const { settings: s, ingestionEnabled, pushReady, pushDevices } = data
  const minutes = (key, label) => input(key, label, s[key], 'number', 'min="5" max="10080" required')
  $('content').innerHTML =
    heading('Owner settings') +
    `
  <div class="two panels">
  <div class="stack"><form id="home" class="panel"><h2>Private home area</h2>
  <p>Used for comparing sightings. Only set this to your phone’s location when you’re actually at home.</p>
  <div class="two">${input('lat', 'Latitude', s.home?.lat, 'number', 'min="-90" max="90" step="any" required')}${input('lon', 'Longitude', s.home?.lon, 'number', 'min="-180" max="180" step="any" required')}</div>
  ${button('locate', 'Use this device’s location')}
  ${input('radius', 'Radius in metres', s.home?.radius ?? 100, 'number', 'min="20" max="2000" required')}
  <div class="row"><button>Save home</button>${s.home ? button('clearHome', 'Clear home') : ''}</div></form>
  <div class="panel"><h2>Home Screen alerts</h2>
  <p>On iPhone, open this dashboard in Safari, choose Share → Add to Home Screen, then open the new icon and sign in.</p>
  <p>Enable alerts here for finder messages and check-ins. Web alerts last until you sign out or your 14-day session expires.</p>
  <div class="row">${data.webPush?.active ? button('pushTest', 'Send test alert') + button('pushOff', 'Disable', 'danger') : button('pushOn', 'Enable on this device', 'warm')}</div></div>
  <form class="panel" id="alerts"><h2>Alert rules</h2>
  <p>${pushReady ? pushDevices + ' Apple push devices registered.' : 'Native push is off. Home Screen alerts work independently.'}</p>
  ${minutes('staleMinutes', 'No new sightings for this many minutes')}
  ${minutes('stillMinutes', 'Reports in one area over this many minutes')}
  ${minutes('awayMinutes', 'No reported return after this many minutes')}
  ${input('timezone', 'Time zone', s.timezone, 'text', 'required')}
  <small>Three or more fresh nearby reports outside home can trigger a check-in. A silent AirTag can’t establish stillness.</small><button>Save alerts</button></form></div>
  <div class="stack"><div class="panel"><h2>Data sources</h2>
  <p>AirTag sightings need your confirmation in Find My. For Shortcuts or an authorized tracker, send JSON with latitude, longitude, accuracy in metres and the original time in Unix milliseconds.</p>
  <code>POST ${esc(location.origin)}/api/ingest</code>
  <code>Authorization: Bearer &lt;input key&gt;</code>
  <code>{"lat": 0, "lon": 0, "accuracy": 35, "at": &lt;milliseconds&gt;}</code>
  <small>Write-only. A key can add false reports, so keep it private. Regenerating disconnects existing senders.</small>
  <div class="row">${button('rotate', ingestionEnabled ? 'Replace input key' : 'Generate input key')}${ingestionEnabled ? button('disable', 'Disable', 'danger') : ''}</div>
  <div class="note" id="token" hidden></div></div>
  <form id="password" class="panel"><h2>Change password</h2>
  ${input('current', 'Current password', '', 'password', 'required autocomplete="current-password"')}
  ${input('password', 'New password · 14 characters minimum', '', 'password', 'required minlength="14" maxlength="256" autocomplete="new-password"')}
  <small>This signs out all devices and clears the initial password file.</small><button>Change and sign out</button></form>
  </div></div>`
  action('home', (f) => {
    const { lat, lon, radius } = getForm(f)
    return save('settings', { home: { lat: +lat, lon: +lon, radius: +radius } }, 'Home area saved')
  })
  action('clearHome', () => save('settings', { home: null }))
  action(
    'locate',
    () =>
      new Promise((resolve, reject) => {
        if (!navigator.geolocation) return reject(Error('Enter the coordinates manually.'))
        navigator.geolocation.getCurrentPosition(
          ({ coords }) => {
            $('home').elements.lat.value = coords.latitude.toFixed(6)
            $('home').elements.lon.value = coords.longitude.toFixed(6)
            toast('Check the coordinates and save home when ready.')
            resolve()
          },
          () => reject(Error('Location unavailable. Enter coordinates manually.')),
          { enableHighAccuracy: true, timeout: 10000 },
        )
      }),
  )
  action('pushOn', async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
      throw Error('Open the dashboard from your Home Screen to enable notifications.')
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') throw Error('Allow notifications for KittyTracker in device settings.')
    await navigator.serviceWorker.register('/worker.js', { scope: '/owner' })
    const reg = await navigator.serviceWorker.ready
    const base = data.webPush.publicKey.replace(/-/g, '+').replace(/_/g, '/')
    const key = Uint8Array.from(atob(base), (c) => c.charCodeAt(0))
    const previous = await reg.pushManager.getSubscription()
    if (previous) await previous.unsubscribe()
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    await save('webpush', { subscription: sub.toJSON() }, 'Alerts enabled. Send a test to check delivery.')
  })
  action('pushOff', async () => {
    await save('webpush', { disable: true }, 'Alerts disabled')
    const reg = await navigator.serviceWorker?.getRegistration('/owner')
    const sub = await reg?.pushManager.getSubscription()
    await sub?.unsubscribe()
  })
  action('pushTest', async () => {
    await api('webpush/test', {})
    toast('Test alert sent')
  })
  action('alerts', (f) => {
    const b = getForm(f)
    for (const k of ['staleMinutes', 'stillMinutes', 'awayMinutes']) b[k] = +b[k]
    return save('settings', b)
  })
  action('rotate', async () => {
    if (ingestionEnabled && !confirm('Replace the current input key?')) return
    const { token } = await api('input-key', {})
    await reload()
    $('token').textContent = 'Copy once and keep private. ' + token
    $('token').hidden = false
  })
  action('disable', () => save('input-key', { disable: true }))
  action('password', async (f) => {
    await api('password', getForm(f))
    signedOut()
    toast('Sign in with your new password.')
  })
}
function draw() {
  if (!data) return
  dispose?.()
  dispose = null
  screen = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'map'
  document.querySelector('nav').innerHTML = Object.entries(pages)
    .map(([k, title]) => `<a href="#${k}" ${screen === k ? 'aria-current="page"' : ''}>${title}</a>`)
    .join('')
  document.querySelector('nav [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  ;({ map, journal, inbox, profile, social, settings })[screen]()
}
window.addEventListener('hashchange', () => {
  draw()
  window.scrollTo(0, 0)
})
reload().catch((e) => {
  if ($('gate').hidden) {
    $('loading').textContent = 'Unable to open the journal. Reload to try again.'
    toast(e.message, true)
  }
})
setInterval(async () => {
  if (!data || !['map', 'inbox'].includes(screen) || document.hidden || $('pin').open) return
  const old = data
  try {
    const next = await api('dashboard')
    if (data !== old || $('pin').open || !['map', 'inbox'].includes(screen)) return
    const fingerprint = (d) =>
      [
        d.points.at(-1)?.at,
        d.points.length,
        d.messages[0]?.id,
        d.messages.length,
        d.analysis.alerts.map((a) => a.key).join(),
        d.settings.lost,
      ].join('|')
    if (fingerprint(old) !== fingerprint(next)) {
      data = next
      draw()
    } else if (screen === 'map') {
      const values = document.querySelectorAll('.stats strong')
      if (next.analysis.latestAt) values[1].textContent = since(next.analysis.latestAt)
      if (next.analysis.awaySince) values[2].textContent = span(Date.now() - next.analysis.awaySince)
    }
  } catch (e) {
    toast(e.message, true)
  }
}, 60000)
