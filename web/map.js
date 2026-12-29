// Owner-only map. Geographic points and labels are drawn locally. Raster tiles
// are optional and the browser requests only the visible area after interaction.
const R = 6378137, C = 2 * Math.PI * R, DEG = Math.PI / 180
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
const wrap = v => v - Math.floor(v)
const delta = v => v - Math.round(v)
function project(p) {
  return { ...p, x: wrap(.5 + p.lon / 360), y: .5 - Math.asinh(Math.tan(clamp(p.lat, -85.05112878, 85.05112878) * DEG)) / (2 * Math.PI) }
}
function unproject(x, y) {
  return { lon: (wrap(x) - .5) * 360, lat: Math.atan(Math.sinh((.5 - y) * 2 * Math.PI)) / DEG }
}
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const unit = m => m >= 1000 ? m / 1000 + ' km' : Math.round(m) + ' m'
const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const icons = {
  plus:'M5 12h14M12 5v14', minus:'M5 12h14',
  fit:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 12h6',
  locate:'M12 2v4m0 12v4M2 12h4m12 0h4M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M13.5 12a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  repeat:'M5 9a7.5 7.5 0 0 1 13-2l2 3m0-5v5h-5M19 15a7.5 7.5 0 0 1-13 2l-2-3m0 5v-5h5',
  streets:'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15',
  back:'M15 6l-6 6 6 6', next:'M9 6l6 6-6 6',
}
const active = new WeakMap()

export function mountMap(element, { points = [], home = null, segments = [], favorites = [], onPick } = {}) {
  active.get(element)?.()
  const rows = points.map(project), places = favorites.map(project)
  const latest = rows.at(-1), house = home && project(home), anchor = latest || house
  const byTime = new Map(rows.map(p => [p.at, p]))
  // A missing observation in a filtered view also ends its line.
  const tracks = segments.map(s => s.map(t => byTime.get(t)))
  const add = (type, cls, parent) => {
    const node = document.createElement(type)
    node.className = 'ktm-' + cls
    parent.append(node)
    return node
  }
  const map = add('section', 'map', element)
  map.setAttribute('aria-label', 'Private sighting map')
  const tiles = add('div','tiles',map)
  const canvas = add('canvas','plot',map), ctx = canvas.getContext('2d')
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Sighting map. Use arrows to pan and plus or minus to zoom.' + (onPick ? ' Press Enter to select the center.' : ''))
  const layers = add('div','layers',map), controls = add('div','controls',map)
  function button(parent, icon, label, action, text = '') {
    const btn = add('button','button',parent)
    btn.title = label
    btn.type = 'button'
    btn.setAttribute('aria-label', label)
    if (icon) btn.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + icons[icon] + '"/></svg>'
    if (text) btn.append(text)
    btn.onclick = action
    return btn
  }
  let streets = false, repeat = false, selected = latest || house, picked = null
  let width = 0, height = 0, zoom = 16, cx = .5, cy = .5, fitted = true
  let raf = 0, timer = 0, visible = false, destroyed = false
  const loaded = new Map()
  const cacheKey = 'kitty.map.streetTiles.v1'
  try { streets = sessionStorage.getItem(cacheKey) === 'yes' } catch {}
  const streetBtn = button(layers, 'streets', 'Show or hide OpenStreetMap', () => {
    if (streets) setStreets(false)
    else { consent.hidden = false; enable.focus() }
  }, 'Streets')
  const repeatBtn = button(layers, 'repeat', 'Show repeat visits across all loaded history', () => {
    repeat = !repeat
    if (!repeat && places.includes(selected)) selected = latest || house
    if (repeat) { selected = places[0]; fit() }
    repeatBtn.setAttribute('aria-pressed', String(repeat))
    describe()
    schedule()
  }, 'Revisits')
  repeatBtn.hidden = !places.length
  repeatBtn.setAttribute('aria-pressed', 'false')
  const plus = button(controls, 'plus', 'Zoom in', () => changeZoom(zoom+1))
  const minus = button(controls, 'minus', 'Zoom out', () => changeZoom(zoom-1))
  const fitBtn = button(controls, 'fit', 'Fit all sightings', () => { fit(); schedule() })
  const latestBtn = button(controls, 'locate', 'Center latest sighting', () => select(latest, true))
  const empty = add('div','empty',map)
  empty.textContent = 'Set a home location or add coordinates to start your map.'
  const scale = add('div','scale', map)
  const credit = add('a','credit', map)
  credit.href = 'https://www.openstreetmap.org/copyright'
  credit.target = '_blank'
  credit.rel = 'noopener noreferrer'
  credit.textContent = '© OpenStreetMap contributors'
  const detail = add('div','detail',map)
  const back = button(detail,'back','Previous sighting', () => step(-1))
  const info = add('div','info',detail)
  info.setAttribute('aria-live','polite')
  const headline = add('strong','headline',info)
  const body = add('span','body',info)
  const next = button(detail,'next','Next sighting', () => step(1))
  const consent = add('div','consent',map)
  consent.hidden = true
  consent.setAttribute('role','group')
  add('strong','title',consent).textContent = 'Show streets in this tab?'
  add('p','text',consent).textContent = 'OpenStreetMap will receive your IP address, this site’s origin and the map areas you view. Your pins and sighting history stay on the map here.'
  const ask = add('div','ask',consent)
  button(ask,'','Keep grid', () => { consent.hidden = true; streetBtn.focus() }, 'Keep grid')
  const enable = button(ask,'','Show streets', () => { setStreets(true); streetBtn.focus() }, 'Show streets')
  function setStreets(value) {
    consent.hidden = true
    streets = value
    try {
      if (value) sessionStorage.setItem(cacheKey, 'yes')
      else sessionStorage.removeItem(cacheKey)
    } catch {}
    streetBtn.setAttribute('aria-pressed', String(value))
    credit.hidden = !value
    if (!value) { loaded.clear(); tiles.replaceChildren() }
    empty.hidden = !!anchor || value
    schedule()
  }
  function describe() {
    const p = selected
    const i = rows.indexOf(p)
    back.hidden = next.hidden = rows.length < 2
    back.disabled = i === 0
    next.disabled = i === rows.length - 1
    if (!p) {
      headline.textContent = 'No sightings yet'
      body.textContent = streets && onPick ? 'Zoom in and tap to select a pin.' : 'Local grid · North is up'
    } else if (p === house) {
      headline.textContent = 'Home circle · ' + unit(p.radius)
      body.textContent = 'Private boundary for arrivals and departures'
    } else if (p === picked) {
      headline.textContent = 'Selected pin'
      body.textContent = p.lat.toFixed(6) + ', ' + p.lon.toFixed(6)
    } else if (places.includes(p)) {
      headline.textContent = p.visits + ' visits · ' + p.count + ' sightings'
      body.textContent = 'All history · Last visit ' + format.format(p.lastAt)
    } else {
      headline.textContent = (p === latest ? 'Latest' : 'Sighting ' + (i+1)) + ' · ' + format.format(p.at)
      body.textContent = (p.source || 'Sighting') + (p.accuracy > 0 ? ' · ±' + unit(p.accuracy) : ' · Accuracy unknown')
    }
  }
  function select(p, center = false) {
    if (!p) return
    selected = p
    if (p !== picked) picked = null
    if (center) {
      cx = p.x; cy = p.y; fitted = false
      zoom = Math.max(zoom, Math.min(17, Math.log2(C * Math.cos(p.lat * DEG) * .32 * Math.min(width,height) / (256 * Math.max(5,p.accuracy || 5)))))
    }
    describe()
    schedule()
  }
  function step(dir) {
    let index = rows.indexOf(selected)
    if (index < 0) index = dir > 0 ? -1 : rows.length
    select(rows[index + dir], true)
  }

  // All projections are in normalized Web Mercator until the final draw.
  const world = () => 256 * 2 ** zoom
  const screen = p => ({ x: width/2 + delta(p.x-cx) * world(), y: height/2 + (p.y-cy) * world() })
  const geo = p => ({ x: cx + (p.x-width/2)/world(), y: cy + (p.y-height/2)/world() })
  function fit() {
    fitted = true
    if (!anchor) { cx = cy = .5; zoom = 2; return }
    let west = 0, east = 0, north = anchor.y, south = anchor.y
    function expand(p, metres) {
      const r = metres / (C * Math.max(.08, Math.cos(p.lat * DEG)))
      const d = delta(p.x - anchor.x)
      west = Math.min(west, d - r); east = Math.max(east, d + r)
      north = Math.min(north, p.y - r); south = Math.max(south, p.y + r)
    }
    if (house) expand(house, house.radius)
    for (const p of rows) expand(p, p === latest ? Math.min(500,p.accuracy || 0) : 0)
    if (repeat) for (const p of places) expand(p, 12)
    cx = wrap(anchor.x + (west + east)/2)
    cy = clamp((north + south)/2, 0, 1)
    zoom = clamp(Math.log2(Math.min(Math.max(100,width-128) / (east-west), Math.max(100,height-126) / (south-north)) / 256), 2, 18)
  }
  function changeZoom(value, pivot = { x:width/2, y:height/2 }) {
    const at = geo(pivot)
    setView(at, pivot, value)
  }
  function setView(at, pivot, value) {
    fitted = false
    zoom = clamp(value,2,19)
    cx = wrap(at.x - (pivot.x-width/2)/world())
    cy = clamp(at.y - (pivot.y-height/2)/world(),0,1)
    schedule()
  }
  function schedule() {
    if (destroyed) return
    if (!raf) raf = requestAnimationFrame(paint)
    clearTimeout(timer)
    if (visible && streets) timer = setTimeout(fetchVisible, 180)
  }
  function positionTile(t) {
    const size = world() / t.n
    const x = width/2 + delta((t.x+.5)/t.n-cx)*world()-size/2
    const y = height/2 + (t.y/t.n-cy)*world()
    t.img.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + ((size+.4)/256) + ')'
  }
  function fetchVisible() {
    if (!visible || !streets || destroyed || !width || !height) return
    const z = Math.round(zoom), n = 2**z, halfX = width/(2*world()), halfY = height/(2*world())
    const needed = new Set()
    for (let i = Math.floor((cx-halfX)*n); i < Math.ceil((cx+halfX)*n); i++) {
      const x = (i%n+n)%n
      for (let y = Math.max(0,Math.floor((cy-halfY)*n)); y < Math.min(n,Math.ceil((cy+halfY)*n)); y++) {
        const key = z + '/' + x + '/' + y
        needed.add(key)
        if (loaded.has(key)) continue
        const img = new Image()
        img.alt = ''
        img.draggable = false
        img.referrerPolicy = 'strict-origin-when-cross-origin'
        img.onerror = () => {
          if (destroyed || loaded.get(key)?.img !== img) return
          setStreets(false)
          body.textContent = 'Streets unavailable · Switched to the local grid'
        }
        const t = { n, x, y, img }
        loaded.set(key,t)
        positionTile(t)
        tiles.append(img)
        img.src = 'https://tile.openstreetmap.org/' + key + '.png'
      }
    }
    for (const [key,t] of loaded) if (!needed.has(key)) { t.img.remove(); loaded.delete(key) }
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h || (width === w && height === h)) return
    width = w; height = h
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    canvas.width = Math.round(width*dpr); canvas.height = Math.round(height*dpr)
    ctx.setTransform(dpr,0,0,dpr,0,0)
    if (fitted) fit()
    schedule()
  }
  let targets = []
  function circle(x,y,r,fill,stroke,line=1) {
    ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2)
    if (fill) { ctx.fillStyle=fill; ctx.fill() }
    if (stroke) { ctx.strokeStyle=stroke; ctx.lineWidth=line; ctx.stroke() }
  }
  function paint() {
    raf = 0
    if (!width || !height || destroyed) return
    ctx.clearRect(0,0,width,height)
    targets = []
    plus.disabled = zoom >= 19
    minus.disabled = zoom <= 2
    latestBtn.disabled = !latest
    fitBtn.disabled = !anchor && !streets
    const metresPerPixel = lat => C * Math.cos(lat*DEG) / world()
    const mpp = metresPerPixel(unproject(cx,cy).lat)
    const base = 10 ** Math.floor(Math.log10(mpp * 88))
    const metres = [5,2,1].find(k => k * base <= mpp * 88) * base
    const step = metres / mpp
    scale.textContent = unit(metres)
    scale.style.width = step + 'px'
    if (streets) for (const [key,t] of loaded) {
      if (Math.abs(Math.log2(t.n) - zoom) > 1.5) { t.img.remove(); loaded.delete(key) }
      else positionTile(t)
    }
    else {
      const origin = anchor ? screen(anchor) : { x:width/2,y:height/2 }
      ctx.beginPath()
      for (let x = origin.x % step; x < width; x += step) { ctx.moveTo(x,0); ctx.lineTo(x,height) }
      for (let y = origin.y % step; y < height; y += step) { ctx.moveTo(0,y); ctx.lineTo(width,y) }
      ctx.strokeStyle='#31584c21'; ctx.lineWidth=1; ctx.stroke()
      ctx.fillStyle='#31584c40'
      for (let x = origin.x % step; x < width; x += step)
        for (let y = origin.y % step; y < height; y += step) ctx.fillRect(x-1.3,y-1.3,2.6,2.6)
    }
    const ink = '#203d35', green = '#277354', orange = '#f57a36', white = '#fffdf6'
    if (house) {
      const {x,y} = screen(house)
      ctx.setLineDash([6,4])
      circle(x, y, house.radius / metresPerPixel(house.lat), '#69a47724',green,1.6)
      ctx.setLineDash([])
    }
    if (selected?.accuracy > 0) {
      const {x,y} = screen(selected)
      circle(x,y,selected.accuracy/metresPerPixel(selected.lat),'#f4753022','#dc642ab0',1.4)
    }
    ctx.beginPath()
    for (const track of tracks) {
      let prev = null
      for (const p of track) {
        if (!p) { prev=null; continue }
        const now = screen(p)
        if (!prev || Math.abs(now.x-prev.x)>world()/2) ctx.moveTo(now.x,now.y)
        else ctx.lineTo(now.x,now.y)
        prev = now
      }
    }
    ctx.lineCap='round'; ctx.lineJoin='round'; ctx.setLineDash([5,6])
    ctx.lineWidth=4.5; ctx.strokeStyle='#fffdf6da'; ctx.stroke()
    ctx.lineWidth=2.2; ctx.strokeStyle=ink; ctx.stroke(); ctx.setLineDash([])
    const occupied = new Set()
    function marker(p, kind) {
      const {x,y} = screen(p)
      if (x < -24 || y < -24 || x > width+24 || y > height+24) return
      // Keep the newest dot per tiny cell on dense recordings. Keyboard
      // controls still traverse every observation in the original order.
      if (kind === 'dot') {
        const cell = Math.floor(y/5)*1e6 + Math.floor(x/5)
        if (occupied.has(cell)) return
        occupied.add(cell)
      }
      targets.push({p,x,y,hit:kind==='dot' ? 11 : 19})
      if (kind==='dot') { circle(x,y,4.5,ink,white,1.8); return }
      if (p===selected && !['latest','picked'].includes(kind)) circle(x,y,17,null,orange,2)
      ctx.save(); ctx.translate(x,y)
      if (kind==='home') {
        circle(0,0,13,green,white,2.5)
        ctx.fillStyle = white
        ctx.fill(new Path2D('M-8 -1L0 -8 8 -1 6 -1 6 6 2 6 2 1 -2 1 -2 6 -6 6 -6 -1Z'))
      } else if (kind==='latest') {
        circle(0,0,17,orange,white,3)
        ctx.fillStyle = ink
        ctx.fill(new Path2D('M-9 -9L-4 -5Q0 -6 4 -5L9 -9 9 1C9 10 -9 10 -9 1Z'))
        circle(-4,0,1.4,white); circle(4,0,1.4,white)
        ctx.fillStyle = white; ctx.fill(new Path2D('M-1.5 2H1.5L0 4Z'))
      } else if (kind==='repeat') {
        circle(0,0,14,'#f6cf66',white,2.5)
        ctx.fillStyle=ink; ctx.font='bold 13px system-ui'; ctx.textAlign='center'; ctx.textBaseline='middle'
        ctx.fillText(p.visits,0,0,22)
      } else {
        circle(0,0,9,white,ink,2.5); circle(0,0,5,orange)
      }
      ctx.restore()
    }
    for (let i=rows.length-2; i>=0; i--) if (rows[i] !== selected) marker(rows[i],'dot')
    if (house) marker(house,'home')
    if (latest) marker(latest,'latest')
    if (repeat) for (const p of places) marker(p,'repeat')
    if (selected && selected !== latest && selected !== house && !places.includes(selected)) marker(selected,'picked')
  }

  // Single pointer drags, two-pointer pinch zoom anchored at their midpoint.
  const contacts = new Map()
  let gesture, tap
  function relative(e) {
    const r = canvas.getBoundingClientRect()
    return { x: e.clientX-r.left, y: e.clientY-r.top }
  }
  function pose() {
    const [a,b] = contacts.values()
    if (a) return { pivot:b ? mid(a,b) : a, span:b ? Math.max(1,distance(a,b)) : 1 }
  }
  function startGesture() {
    const g = pose()
    gesture = g && { zoom, span:g.span, at:geo(g.pivot) }
  }
  function pick(pos, centerOnly = false) {
    if (!centerOnly) {
      const hit = targets.findLast(t => t.p !== picked && distance(t,pos) <= t.hit)
      if (hit) { select(hit.p); return }
    }
    if (!onPick || (!anchor && !streets)) return
    const g = geo(pos)
    if (g.y < 0 || g.y > 1) return
    const point = unproject(g.x,g.y)
    picked = project(point)
    select(picked)
    onPick(point)
  }
  canvas.onpointerdown = e => {
    if (e.button !== 0 || !consent.hidden) return
    canvas.setPointerCapture(e.pointerId)
    const p = relative(e)
    contacts.set(e.pointerId,p)
    tap = contacts.size === 1 ? p : null
    startGesture()
  }
  canvas.onpointermove = e => {
    if (!contacts.has(e.pointerId)) return
    const p = relative(e)
    if (tap && distance(tap,p) < 5) return
    tap = null
    contacts.set(e.pointerId,p)
    const g = pose()
    setView(gesture.at,g.pivot,gesture.zoom + Math.log2(g.span/gesture.span))
  }
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = e => {
    if (!contacts.delete(e.pointerId)) return
    const pos = relative(e), valid = e.type === 'pointerup' && tap && distance(tap,pos)<5
    tap=null; startGesture()
    if (valid) pick(pos)
  }
  canvas.addEventListener('wheel',e => {
    e.preventDefault()
    if (consent.hidden) changeZoom(zoom-clamp(e.deltaY * (e.deltaMode ? .25 : .008),-1,1),relative(e))
  },{ passive:false })
  map.onkeydown = e => {
    if (e.key === 'Escape' && !consent.hidden) { consent.hidden=true; streetBtn.focus(); return }
    if (e.target !== canvas || !consent.hidden) return
    const movement = { ArrowLeft:[-60,0], ArrowUp:[0,-60], ArrowRight:[60,0], ArrowDown:[0,60] }[e.key]
    if (movement) setView({x:cx,y:cy},{x:width/2-movement[0],y:height/2-movement[1]},zoom)
    else if (e.key==='+' || e.key==='=') changeZoom(zoom+1)
    else if (e.key==='-') changeZoom(zoom-1)
    else if (e.key==='Enter') pick({x:width/2,y:height/2},true)
    else return
    e.preventDefault()
  }
  const sizeObserver = new ResizeObserver(resize)
  const visibility = new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting
    schedule()
  })
  visibility.observe(canvas); sizeObserver.observe(canvas)
  setStreets(streets); describe(); resize()
  function cleanup() {
    if (destroyed) return
    destroyed = true
    sizeObserver.disconnect(); visibility.disconnect()
    clearTimeout(timer); cancelAnimationFrame(raf)
    loaded.clear(); contacts.clear(); map.remove(); active.delete(element)
  }
  active.set(element,cleanup)
  return cleanup
}
