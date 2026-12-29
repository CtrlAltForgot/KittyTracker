'use strict'
const byId = id => document.getElementById(id)
const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const report = byId('report')
let pageSize = 5, lastPosts = [], busy = false, loaded = false

function showText(id, value) {
  const el = byId(id)
  if (el.textContent !== value) el.textContent = value || ''
  el.hidden = !value
}

function outside(href, label) {
  const a = document.createElement('a')
  a.href = href
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  a.textContent = label
  return a
}

function showEntries() {
  const entries = byId('entries')
  const nodes = lastPosts.slice(0, pageSize).map(({ at, text, xid }) => {
    const row = document.createElement('article'), stamp = document.createElement('time')
    const copy = document.createElement('p')
    stamp.dateTime = new Date(at).toISOString()
    stamp.textContent = dateLabel.format(at)
    copy.textContent = text
    row.append(stamp, copy)
    if (typeof xid === 'string' && /^\d{1,20}$/.test(xid)) {
      row.append(outside('https://x.com/i/status/' + xid, 'View on X ↗'))
    }
    return row
  })
  entries.replaceChildren(...nodes)
  entries.setAttribute('aria-busy', 'false')
  byId('empty').hidden = lastPosts.length !== 0
  byId('more').hidden = lastPosts.length <= pageSize
}

function showProfile(data) {
  const { name, description, bio, finder, contact, handle, photo, lost, stats, posts } = data
  document.title = (name ? name + ' · ' : '') + 'The Cat Post'
  byId('lost').hidden = !lost
  byId('hello').textContent = name ? 'Hi, I’m' : 'Oh, hi'
  byId('name').textContent = name ? name + '!' : 'there!'
  const size = Array.from(name).length
  byId('greeting').className = size > 12 ? 'longer' : size > 7 ? 'long' : ''
  byId('bio').textContent = bio || 'I have a family and a very busy schedule. If you’ve spotted me, let my people know.'
  byId('found-name').textContent = name || 'The Cat Post'
  byId('found-title').textContent = lost ? 'Help me get home' : 'Spotted me?'
  byId('finder').textContent = finder || 'Please tell my family when and where you saw me, and whether I look hurt or need help.'
  showText('description', description)
  const details = byId('contact')
  if (details.textContent !== contact) {
    details.textContent = contact
    if (/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/.test(contact)) {
      const mail = document.createElement('a')
      mail.href = 'mailto:' + encodeURIComponent(contact).replace('%40', '@')
      mail.textContent = contact
      details.replaceChildren(mail)
    } else if (/^\+?[0-9 ().-]{7,28}$/.test(contact)) {
      const phone = document.createElement('a')
      phone.href = 'tel:' + contact.replace(/[^0-9+]/g, '')
      phone.textContent = contact
      details.replaceChildren(phone)
    }
  }
  details.hidden = !contact
  const portrait = byId('photo'), mini = byId('found-photo')
  const hasPhoto = /^\/api\/photo\?v=[a-f0-9]{12}$/.test(photo)
  for (const id of ['full-photo', 'mini-photo']) {
    if (hasPhoto) byId(id).href = photo
    else byId(id).removeAttribute('href')
  }
  if (hasPhoto && portrait.getAttribute('src') !== photo) {
    portrait.src = photo
    mini.src = photo
  } else if (!hasPhoto) {
    if (portrait.hasAttribute('src')) portrait.removeAttribute('src')
    if (mini.getAttribute('src') !== '/cat.svg') mini.src = '/cat.svg'
  }
  portrait.alt = name || 'Cat profile photo'
  if (!hasPhoto) {
    portrait.hidden = true
    byId('portrait').classList.remove('has-photo')
  }
  const social = byId('social')
  social.hidden = !/^\w{1,15}$/.test(handle)
  if (!social.hidden) {
    social.href = 'https://x.com/' + handle
    social.textContent = '@' + handle + ' on X ↗'
  }
  byId('stats').hidden = !stats || lost
  if (stats && !lost) {
    for (const id of ['outings', 'returns', 'pauses']) byId(id).textContent = String(stats[id])
  }
  if (!loaded || JSON.stringify(posts) !== JSON.stringify(lastPosts)) {
    lastPosts = posts
    showEntries()
  }
}

byId('photo').addEventListener('load', () => {
  byId('photo').hidden = false
  byId('portrait').classList.add('has-photo')
})
byId('photo').addEventListener('error', () => {
  byId('photo').hidden = true
  byId('portrait').classList.remove('has-photo')
  byId('found-photo').src = '/cat.svg'
})

async function refresh() {
  if (busy) return
  busy = true
  try {
    const response = await fetch('/api/public', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(12000) })
    if (!response.ok) throw new Error()
    const data = await response.json()
    const readingForm = byId('found').contains(document.activeElement)
    const anchor = readingForm ? document.activeElement : byId('found')
    const before = anchor.getBoundingClientRect().top
    byId('offline').hidden = true
    showProfile(data)
    if (!loaded && !readingForm && ['#found', '#diary'].includes(location.hash)) {
      byId(location.hash.slice(1)).scrollIntoView()
    } else if (readingForm) {
      window.scrollBy(0, anchor.getBoundingClientRect().top - before)
    }
    loaded = true
  } catch {
    byId('offline').hidden = false
  } finally { busy = false }
}

byId('more').addEventListener('click', () => {
  pageSize += 5
  showEntries()
})
byId('retry').addEventListener('click', refresh)
byId('another').addEventListener('click', () => {
  byId('thanks').hidden = true
  report.hidden = false
  byId('message').focus()
})

report.addEventListener('submit', async event => {
  event.preventDefault()
  const send = byId('send')
  if (send.disabled) return
  const message = byId('message').value.trim(), reply = byId('reply').value.trim()
  if (!message || !reply) {
    showText('error', 'Please include a message and a way to reach you.')
    byId(!message ? 'message' : 'reply').focus()
    return
  }
  showText('error', '')
  send.disabled = true
  send.textContent = 'Sending…'
  try {
    const r = await fetch('/api/found', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'omit', signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ message, reply, website: byId('website').value }),
    })
    const receipt = await r.json()
    if (!r.ok || receipt.ok !== true) {
      showText('error', receipt.error || 'Message could not be sent. Please try again.')
      return
    }
    report.reset()
    report.hidden = true
    byId('thanks').hidden = false
    byId('thanks').focus()
  } catch {
    showText('error', 'Couldn’t confirm delivery. Check your connection and try again.')
  } finally {
    send.disabled = false
    send.textContent = 'Send a private message'
  }
})
byId('send').disabled = false
refresh()
setInterval(() => { if (!document.hidden) refresh() }, 60000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
