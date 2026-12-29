// All instants are observation times in milliseconds, distances in metres.
// No received time, identity, free text or submitted place name enters a post.
const MINUTE = 60_000, MAX_GAP = 30 * MINUTE
const R = 6_371_008.8, RAD = Math.PI / 180
const STILL_RADIUS = 25, PLACE_RADIUS = 55

function coordinates(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) &&
    Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
}

function metres(a, b) {
  const dLat = (a.lat - b.lat) * RAD, dLon = (a.lon - b.lon) * RAD
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, h)))
}

function fixes(points, now) {
  // Re-reading the same Find My record cannot advance timers or build a cluster.
  const clean = points.filter(p => coordinates(p) && Number.isSafeInteger(p.at) &&
    p.at >= 0 && p.at <= now && Number.isFinite(p.accuracy) && p.accuracy > 0)
  clean.sort((a, b) => a.at - b.at || a.accuracy - b.accuracy)
  return clean.filter((p, i) => !i || clean[i - 1].at !== p.at)
}

function position(p, home, distance) {
  if (!home) return 'unknown'
  if (distance + p.accuracy <= home.radius) return 'home'
  if (distance - p.accuracy > home.radius) return 'away'
  return 'uncertain'
}

// An apparent jump beyond a generous speed after accounting for both error
// radii splits a track. Segments are observation groups, never interpolated routes.
function gap(a, b) {
  return b.at - a.at > MAX_GAP ||
    metres(a, b) - a.accuracy - b.accuracy > 15 * (b.at - a.at) / 1000
}

function hourClock(timeZone) {
  const opts = { hour: '2-digit', hourCycle: 'h23' }
  try { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: timeZone || 'UTC' }) }
  catch { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }) }
}

// Use fixed anchors so a chain of nearby samples along a walk cannot drag a
// favourite across the map. A long stay in one outing counts as one visit.
// A 3D grid avoids searching the whole history and works across the date line.
function places() {
  const cells = new Map(), clusters = []
  let last
  function visit(match, p, outing) {
    if (match.outing !== outing) match.visits++
    match.outing = outing
    match.count++
    match.lastAt = p.at
    last = match
    return match.visits >= 2
  }
  function add(p, outing) {
    // Anchors are further than PLACE_RADIUS apart. In this inner circle no
    // other anchor can be closer, a common case for repeated observations.
    if (last && metres(last, p) <= PLACE_RADIUS / 2) return visit(last, p, outing)
    const a = p.lat * RAD, b = p.lon * RAD, r = R / PLACE_RADIUS
    const x = Math.floor(r * Math.cos(a) * Math.cos(b))
    const y = Math.floor(r * Math.cos(a) * Math.sin(b))
    const z = Math.floor(r * Math.sin(a))
    let match, best = PLACE_RADIUS
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        for (let k = z - 1; k <= z + 1; k++) {
          const bucket = cells.get(i + ':' + j + ':' + k)
          if (!bucket) continue
          for (const c of bucket) {
            const d = metres(c, p)
            if (d <= best) { best = d; match = c }
          }
        }
      }
    }
    if (!match) {
      match = { lat: p.lat, lon: p.lon, count: 0, visits: 0, lastAt: p.at }
      const key = x + ':' + y + ':' + z
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key).push(match)
      clusters.push(match)
    }
    return visit(match, p, outing)
  }
  function top() {
    return clusters.filter(c => c.visits >= 2)
      .sort((a, b) => b.visits - a.visits || b.count - a.count || b.lastAt - a.lastAt)
      .slice(0, 10).map(({ outing, ...c }) => c)
  }
  return { add, top }
}

const dispatches = {
  quick: [
    'went out. remembered my snacks were inside. made a business decision.',
    'took one look at the great outdoors and decided i like the regular indoors too.',
    'ran a very important errand. forgot what it was. nailed the coming back part.',
    'tried being a wild animal. missed my blanket.',
    'i went outside to investigate a sound. the sound was me. case closed.',
    'went out for a little adventure and came back for a big stretch.',
    'my brief disappearance was a test. you are all very attached to me. good.',
    'in my defense i really did want to go out when i asked.',
    'the door works in both directions. i checked.',
    'had a quick meeting with the breeze. it went right over my head.',
    'technically a road trip if you have very short legs.',
    'round trip complete. can someone open the door again.',
  ],
  long: [
    'i was on a very important mission and absolutely did not forget why i went out.',
    'big day for my little legs. please forward all questions to my pillow.',
    'my expedition was a success. i will now sleep like i pay bills.',
    'i have returned from the wilderness with nothing but a remarkable appetite.',
    'i did a full patrol and all i got was this tremendous urge to nap.',
    'back from my grand tour. my travel memoir is just a paw print on the clean laundry.',
    'i packed zero snacks for a very ambitious outing. lessons were learned.',
    'the world is quite large when your chin is this close to the ground.',
    'that was a lot of outside. i need to sit on the exact thing my human is using.',
    'i have seen things. mostly the undersides of other things.',
    'anyone who needs me can leave a message with the blanket.',
    'put these little beans through a very serious workout. requesting a bowl inspection.',
  ],
  familiar: [
    'i went back to my favorite spot. someone has moved a twig.',
    'had to go smell the same thing again in case it changed its mind.',
    'there is a reason i keep going back. unfortunately it is classified.',
    'went back for a second opinion. still smells interesting.',
    'i have a regular spot now. hoping they start remembering my order.',
    'decided to check on an old acquaintance. still a rock.',
    'yes i have been there before. that is how i knew i wanted to go.',
    'i keep going back because one of these days that leaf is gonna slip up.',
    'revisited some important smells. a lot has happened since my last visit.',
    'getting pretty good at this route. might start offering tours.',
    'made my usual appearance. no one asked for an autograph but i felt the interest.',
    'i am now a regular. my tiny loyalty card is in the mail.',
  ],
  pause: [
    'spent part of my adventure practicing being a lawn ornament.',
    'my patrol included a very serious intermission.',
    'spent a respectable part of my outing letting the world come to me.',
    'took a little break from exploring to supervise the exploring.',
    'i found a place to do nothing and gave it my full attention.',
    'i believe in taking the scenic route and then getting distracted by the scenery.',
    'did some field research on the fine art of loitering.',
    'why rush a good sniff.',
    'there was a lot to take in. i took my sweet little time.',
    'my walk included a staring contest. the winner wishes to remain anonymous.',
    'i was conducting a stakeout. please disregard any snoring.',
    'paused my adventure to let the plot catch up.',
  ],
  regular: [
    'patrol complete. the wind moved a leaf without my permission.',
    'i finished my rounds. everybody still smells weird.',
    'my human calls it wandering. i call it being self employed.',
    'i have returned. you may resume telling me how handsome i am.',
    'field notes. grass still tickles. further research required.',
    'checked on the outside. still enormous.',
    'i left with a plan and came back with something stuck to my whiskers.',
    'my patrol report is ready. unfortunately i wrote it in scents.',
    'back from doing cat stuff. you had to be there.',
    'came back and told the whole story at full volume.',
    'went on a little side quest. did not read any of the instructions.',
    'i have returned to my staff. morale appears to be up.',
  ],
}

function caption(trip, recent) {
  const duration = trip.end - trip.start
  const seed = Math.imul(Math.floor(trip.end / 1000), 0x9e3779b1) >>> 0
  let choices = duration <= 15 * MINUTE ? dispatches.quick :
    duration >= 60 * MINUTE ? dispatches.long : dispatches.regular
  if (trip.lingered && (seed & 0x10000)) choices = dispatches.pause
  else if (trip.revisited && (seed & 0x20000)) choices = dispatches.familiar
  // Keep captions deterministic across restarts, with no repeats in the last
  // eleven candidates. Publication deduplication belongs to the caller.
  const start = (seed >>> 8) % choices.length
  for (let offset = 0; offset < choices.length; offset++) {
    const text = choices[(start + offset) % choices.length]
    if (!recent.some(c => c.text === text)) return text
  }
  return choices[start]
}

/**
 * Pure analysis of a private observation history. Trips, candidates and
 * segments are oldest first. A trip starts at the first outside fix, ends at
 * the first home fix and can span missing data. Only confirmed trips qualify
 * for a caption. Hours count outside reports, not minutes spent outside.
 * Only candidate.text is intended for publication, after a separate delay.
 */
export function analyze(points, settings = {}, now = Date.now()) {
  const home = coordinates(settings.home) && Number.isFinite(settings.home.radius) &&
    settings.home.radius > 0 ? settings.home : null
  const rows = fixes(points, now)
  const rest = c => c && c.count >= 3 &&
    c.last.at - c.anchor.at >= (settings.stillMinutes ?? 45) * MINUTE
  const latestAt = rows.at(-1)?.at ?? null
  const stale = latestAt !== null && now - latestAt >= (settings.staleMinutes ?? 60) * MINUTE
  const clock = hourClock(settings.timezone), areas = places()
  const trips = [], candidates = [], alerts = [], segments = [], hours = Array(24).fill(0)
  let previous, clear, current, cluster, startedHome = false
  let status = 'unknown', distanceHome = null

  for (const p of rows) {
    if (!previous || gap(previous, p)) segments.push([])
    segments.at(-1).push(p.at)
    previous = p
    if (!home) continue
    const d = metres(home, p)
    distanceHome = Math.round(d)
    status = position(p, home, d)

    // Missing data, boundary overlap and broad circles cannot establish rest.
    if (status !== 'away' || p.accuracy > 40) cluster = null
    else {
      if (!cluster || gap(cluster.last, p) || metres(cluster.anchor, p) > STILL_RADIUS) {
        cluster = { anchor: p, count: 0 }
      }
      cluster.last = p
      cluster.count++
    }
    if (status === 'uncertain') continue
    const separated = clear && gap(clear, p)
    if (status === 'away') {
      hours[Number(clock.format(p.at))]++
      if (!current) {
        startedHome = Boolean(clear)
        current = { start: p.at, end: null, count: 0, maxDistance: 0, gaps: 0, confirmed: false, revisited: false, lingered: false }
        trips.push(current)
      }
      current.count++
      current.maxDistance = Math.max(current.maxDistance, distanceHome)
      if (p.accuracy <= PLACE_RADIUS && areas.add(p, current.start)) current.revisited = true
      if (rest(cluster)) current.lingered = true
    }
    if (current && separated) current.gaps++
    if (status === 'home' && current) {
      current.end = p.at
      current.confirmed = startedHome && current.count >= 2 && current.gaps === 0
      if (current.confirmed) {
        candidates.push({ key: 'trip:' + p.at, at: p.at, text: caption(current, candidates.slice(-11)) })
      }
      current = null
    }
    clear = p
  }

  const awaySince = current?.start ?? null
  let stillSince = null
  if (stale) {
    alerts.push({ key: 'stale:' + latestAt, kind: 'stale', title: 'No recent tag report',
      body: 'The last sighting is out of date. Check Find My and the data source. Silence does not tell us whether he moved.' })
  } else if (current && status === 'away') {
    if (now - current.start >= (settings.awayMinutes ?? 120) * MINUTE) {
      alerts.push({ key: 'away:' + current.start, kind: 'away', title: 'No return reported',
        body: 'The tag was last reported outside the home circle. A return may have gone unobserved. Check Find My.' })
    }
    // Only independent observations advance this interval. Waiting for the
    // clock alone never generates a stationary alert.
    if (rest(cluster)) {
      stillSince = cluster.anchor.at
      alerts.push({ key: 'still:' + stillSince, kind: 'still', title: 'Repeated sightings in one area',
        body: 'Several fresh tag reports are close together outside the home circle. Check on him if unexpected. The tag cannot confirm movement or injury.' })
    }
  }
  return { status, distanceHome, latestAt, awaySince, stale, stillSince, alerts, trips,
    favorites: areas.top(), hours, segments, candidates }
}
