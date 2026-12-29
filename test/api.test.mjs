// Exercise the same HTTP handler the container runs. Requests are local streams,
// storage is disposable, and X and APNs never receive a real request.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { handler } from '../server.mjs'
import { openStore, DAY } from '../store.mjs'
import { xStart } from '../delivery.mjs'

const origin = 'https://tracker.example.test'
const minute = 60_000
const home = {lat: 21.23456, lon: -71.12345, radius: 60}
const location = (at, offset = 0) => ({lat:home.lat + offset, lon:home.lon, at, accuracy:9})
const asBearer = token => ({authorization:'Bearer ' + token})

async function app(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-api-'))
  let instant = Date.UTC(2026,10,18,12)
  const now = () => instant
  const advance = ms => { instant += ms }
  const calls = {posted:[], exchanged:[], pushed:[], refreshes:[]}
  const provider = {
    xStart,
    async xFinish(request) {
      calls.exchanged.push(request)
      return {accessToken:'private-grant',refreshToken:'private-refresh',username:'testcat',expiresAt:now()+20*minute}
    },
    async xRefresh(request) {
      calls.refreshes.push(request)
      return {accessToken:'new-private-grant',refreshToken:'new-private-refresh',expiresAt:now()+DAY}
    },
    async xPost(access,text,key) {
      calls.posted.push({access,text,key})
      return String(1000+calls.posted.length)
    },
    pushReady:()=>true,
    async push(...payload) {calls.pushed.push(payload)}
  }
  let store
  t.after(() => {
    store?.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  store = await openStore(dir,origin,provider,now)
  const bootstrap = join(dir,'bootstrap.txt')
  const password = readFileSync(bootstrap,'utf8').trim()
  const serve = handler(store)
  async function request(path, body, headers={}, expected=200, method=body===undefined?'GET':'POST') {
    const raw = body===undefined ? '' : typeof body==='string' ? body : JSON.stringify(body)
    const bytes = Buffer.from(raw)
    const req = Readable.from(raw ? [bytes.subarray(0,3),bytes.subarray(3)] : [])
    Object.assign(req,{method,url:path,headers:{'content-type':'application/json',...headers},socket:{remoteAddress:'192.0.2.1'}})
    const result = {}
    await serve(req,{
      writeHead(code,head) {result.status=code;result.headers=head},
      end(data) {
        result.data=data
        if (result.headers['Content-Type'].startsWith('application/json')) result.json=JSON.parse(data)
      },
    })
    assert.equal(result.status,expected,method+' '+path+' returned '+result.status+' ('+(result.json?.error||'no error')+')')
    assert.equal(result.headers['Cache-Control'],'no-store')
    return result
  }
  async function login() {
    const answer = await request('/api/login',{password})
    assert.ok(answer.json.token)
    return asBearer(answer.json.token)
  }
  const json = async (...args) => (await request(...args)).json
  const dashboard = headers => json('/api/dashboard',undefined,headers)
  const profile = () => json('/api/public')
  return {request,login,password,bootstrap,store,calls,advance,now,provider,json,dashboard,profile}
}

test('HTTPS web sessions use secure cookies and logout revokes only the signing session',async t=>{
  const {request,login,password,dashboard,advance}=await app(t)
  await request('/api/login',{password:'wrong'},{},401)
  const reply=await request('/api/login',{password},{origin,'x-kitty-web':'1'})
  assert.deepEqual(reply.json,{ok:true})
  const value=reply.headers['Set-Cookie']
  assert.match(value,/^__Host-kitty=[A-Za-z0-9_-]+;/)
  for(const flag of ['HttpOnly','Secure','SameSite=Strict','Path=/']) assert.ok(value.split('; ').includes(flag))
  const owner={cookie:'another=1; '+value.split(';')[0]}
  const native=await login()
  assert.equal((await dashboard(owner)).settings.lost,false)
  await request('/api/settings',{lost:true},{...owner,origin:'https://other.example.test'},403)
  const out=await request('/api/logout',{},owner)
  assert.match(out.headers['Set-Cookie'],/Max-Age=0/)
  await request('/api/dashboard',undefined,owner,401)
  assert.equal((await dashboard(native)).settings.lost,false)
  advance(181*DAY)
  await request('/api/dashboard',undefined,native,401)
})

test('password replacement removes bootstrap file and invalidates all old sessions',async t=>{
  const {request,login,password,bootstrap}=await app(t)
  const a=await login(), b=await login()
  const next='a-long-new-test-password'
  await request('/api/password',{current:password,password:next},a)
  assert.equal(existsSync(bootstrap),false)
  for(const headers of [a,b]) await request('/api/dashboard',undefined,headers,401)
  await request('/api/login',{password},{},401)
  await request('/api/login',{password:next})
})

test('owner, public and write-only input access are separate. Duplicate observations preserve original coordinates and time',async t=>{
  const {request,login,now,json,dashboard,profile}=await app(t)
  const owner=await login(), at=now()-minute
  const key=(await json('/api/input-key',{},owner)).token
  const input=asBearer(key)
  await request('/api/settings',{name:'Kitty',home},owner)
  for(const headers of [{},input]) {
    for(const path of ['/api/dashboard','/api/export','/api/qr']) await request(path,undefined,headers,401)
    for(const path of ['/api/points','/api/settings','/api/input-key','/api/posts']) await request(path,{},headers,401)
  }
  for(const headers of [{},owner]) await request('/api/ingest',location(at),headers,401)
  assert.equal((await json('/api/ingest',location(at),input)).added,1)
  assert.equal((await json('/api/ingest',location(at,.25),input)).added,0)
  assert.equal((await json('/api/points',{points:[location(now(),.001),location(at)]},owner)).added,1)
  const snapshot=await dashboard(owner)
  assert.deepEqual(snapshot.points,[{...location(at),source:'Import'},{...location(now(),.001),source:'Manual'}])
  assert.equal(snapshot.ingestionEnabled,true)
  assert.ok(!JSON.stringify(snapshot).includes(key))
  const publicData=await profile()
  assert.equal(publicData.name,'Kitty')
  assert.equal(publicData.stats,null)
  for(const field of ['points','settings','home','analysis','messages','x','pushDevices','ingestionEnabled']) assert.ok(!(field in publicData))
  assert.ok(!JSON.stringify(publicData).includes(String(home.lon)))
  const csv=await request('/api/export',undefined,owner)
  assert.match(csv.headers['Content-Disposition'],/sightings\.csv/)
  assert.ok(csv.data.toString().includes(new Date(at).toISOString()+','+home.lat+','+home.lon+',9,Import'))
  const qr=await request('/api/qr',undefined,owner)
  assert.equal(qr.data.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  const rotated=asBearer((await json('/api/input-key',{},owner)).token)
  await request('/api/ingest',location(at),input,401)
  await request('/api/ingest',location(at),rotated)
  await request('/api/input-key',{disable:true},owner)
  await request('/api/ingest',location(at),rotated,401)
  await request('/api/points/remove',{at},owner)
  assert.equal((await dashboard(owner)).points.length,1)
})

test('bad input is rejected before storage. Invalid batches cannot partially insert',async t=>{
  const {request,login,now,dashboard}=await app(t)
  const owner=await login()
  await request('/api/points','{bad',owner,400)
  await request('/api/points',[],owner,400)
  await request('/api/points',{},owner,405,'PUT')
  await request('/api/points',location(now()),{...owner,'content-type':'text/plain'},415)
  await request('/api/settings',{bio:'a'.repeat(13000)},owner,413)
  for (const invalid of [{lat:91},{lon:-181},{accuracy:0},{accuracy:null},{at:now()+1},{at:now()-366*DAY},{lat:'12'}]){
    await request('/api/points',{points:[location(now()-minute),{...location(now()),...invalid}]},owner,400)
  }
  for (const invalid of [{home:{...home,radius:-1}},{timezone:'bad-zone'},{stillMinutes:0},{lost:'yes'},{autoX:true},{accessToken:'dummy'}]){
    await request('/api/settings',invalid,owner,400)
  }
  assert.deepEqual((await dashboard(owner)).points,[])
})

test('anonymous finder messages stay private and trigger a generic alert. They expire after 30 days',async t=>{
  const {request,login,profile,calls,dashboard,advance,store}=await app(t)
  const owner=await login(), deviceToken='3f'.repeat(32)
  const found={message:'Private message from a finder',reply:'finder@example.test'}
  await request('/api/push',{deviceToken},owner)
  await request('/api/found',{...found,website:'spam'},{},400)
  await request('/api/found',found)
  const {messages}=await dashboard(owner)
  assert.equal(messages.length,1)
  assert.equal(messages[0].reply,found.reply)
  assert.equal(calls.pushed.length,1)
  assert.equal(calls.pushed[0][0],deviceToken)
  for (const text of Object.values(found)) {
    assert.ok(!JSON.stringify(await profile()).includes(text))
    assert.ok(!JSON.stringify(calls.pushed).includes(text))
  }
  await request('/api/messages/remove',{id:messages[0].id},owner)
  assert.deepEqual((await dashboard(owner)).messages,[])
  await request('/api/found',found)
  await request('/api/found',found)
  await request('/api/found',found,{},429)
  advance(31*DAY)
  await store.tick()
  assert.deepEqual((await dashboard(owner)).messages,[])
})

test('public image is re-encoded without source metadata and can be removed',async t=>{
  const {request,login,profile}=await app(t)
  const owner=await login()
  const bytes=await sharp({create:{width:1600,height:800,channels:3,background:'#244e47'}})
    .withExif({IFD0:{Artist:'Private camera owner'},IFD3:{GPSLatitudeRef:'N',GPSLatitude:'21/1 14/1 0/1'}})
    .jpeg().toBuffer()
  assert.ok((await sharp(bytes).metadata()).exif)
  await request('/api/photo',undefined,{},404)
  await request('/api/photo',{data:bytes.toString('base64')},{},401)
  await request('/api/photo',{data:bytes.toString('base64')},owner)
  const url=(await profile()).photo
  assert.match(url,/^\/api\/photo\?v=/)
  const photo=await request(url)
  assert.equal(photo.headers['Content-Type'],'image/jpeg')
  const output=await sharp(photo.data).metadata()
  assert.equal(output.format,'jpeg')
  assert.equal(output.width,1400)
  assert.equal(output.height,700)
  assert.equal(output.exif,undefined)
  assert.equal(output.xmp,undefined)
  assert.ok(!photo.data.includes('Private camera owner'))
  for(const bytes of [Buffer.from('<svg/>'),Buffer.from([255,216,255,0])]) {
    await request('/api/photo',{data:bytes.toString('base64')},owner,400)
  }
  assert.equal((await profile()).photo,url)
  await request('/api/photo',{data:''},owner)
  await request(url,undefined,{},404)
  assert.equal((await profile()).photo,'')
})

async function connectX(ctx,owner) {
  const {request,json,calls,dashboard}=ctx
  await request('/api/x/config',{clientId:'public-client',clientSecret:'client-only-secret'},owner)
  const flow=await json('/api/x/connect',{},owner)
  const url=new URL(flow.url)
  const state=url.searchParams.get('state')
  assert.ok(state)
  assert.equal(url.searchParams.get('redirect_uri'),origin+'/api/x/callback')
  const callback='/api/x/callback?code=fake&state='+state
  await request(callback+'invalid',undefined,{},400)
  const finish=await request(callback,undefined,{},303)
  assert.equal(finish.headers['Location'],'/owner#social')
  await request(callback,undefined,{},400)
  assert.equal(calls.exchanged.length,1)
  const snapshot=await dashboard(owner)
  assert.equal(snapshot.x.connected,true)
  assert.equal(snapshot.x.username,'testcat')
  for(const secret of ['client-only-secret','private-grant','private-refresh',calls.exchanged[0].verifier]) assert.ok(!JSON.stringify(snapshot).includes(secret))
}

async function recordOuting(ctx,owner) {
  const {now,advance,request}=ctx
  const start=now()
  advance(12*minute)
  await request('/api/points',{points:[
    location(start), location(start+4*minute,.0016), location(start+8*minute,.002), location(now())
  ]},owner)
}

test('only confirmed returns publish after the delay, refreshing X once. Lost mode pauses posts and suppresses stats',async t=>{
  const ctx=await app(t)
  const {request,login,advance,store,profile,dashboard,calls,now}=ctx
  const owner=await login()
  await connectX(ctx,owner)
  await request('/api/settings',{home,autoFeed:true,autoX:true,shareStats:true},owner)
  await recordOuting(ctx,owner)
  const candidate=(await dashboard(owner)).analysis.candidates[0]
  assert.ok(candidate)
  advance(30*minute-1)
  await store.tick()
  assert.deepEqual((await profile()).posts,[])
  assert.equal(calls.posted.length,0)
  advance(1)
  await Promise.all([store.tick(),store.tick()])
  await store.tick()
  assert.equal(calls.refreshes.length,1)
  assert.equal(calls.posted.length,1)
  assert.equal(calls.posted[0].access,'new-private-grant')
  assert.equal(calls.posted[0].text,candidate.text)
  assert.deepEqual((await profile()).posts,[{at:now(),text:candidate.text,xid:'1001'}])
  assert.deepEqual((await profile()).stats,{outings:0,returns:0,pauses:0})
  advance(DAY)
  await store.tick()
  assert.equal((await profile()).stats.outings,1)
  await recordOuting(ctx,owner)
  await request('/api/settings',{lost:true},owner)
  advance(31*minute)
  await store.tick()
  const lost=await profile()
  assert.equal(lost.lost,true)
  assert.equal(lost.stats,null)
  assert.equal(lost.posts.length,1)
  assert.equal(calls.posted.length,1)
  await request('/api/settings',{lost:false},owner)
  const {settings}=await dashboard(owner)
  assert.equal(settings.autoFeed,false)
  assert.equal(settings.autoX,false)
  await request('/api/settings',{autoFeed:true,autoX:true},owner)
  await store.tick()
  assert.equal(calls.posted.length,1)
  await request('/api/x/disconnect',{},owner)
  assert.equal((await dashboard(owner)).x.connected,false)
  await request('/api/posts',{text:'no account',shareX:true},owner,400)
})

test('ambiguous X delivery is marked for review without automatically resending',async t=>{
  const ctx=await app(t)
  const {request,login,provider,dashboard,store,profile,advance}=ctx
  const owner=await login()
  await connectX(ctx,owner)
  let attempts=0
  provider.xPost=async()=>{attempts++;throw Error('Simulated transport interruption')}
  await request('/api/settings',{home,autoFeed:true,autoX:true},owner)
  await recordOuting(ctx,owner)
  advance(31*minute)
  await store.tick()
  advance(90*minute)
  await request('/api/points',location(ctx.now()),owner)
  await store.tick()
  assert.equal(attempts,1)
  const [post]=(await dashboard(owner)).posts
  assert.equal(post.state,'Check X')
  assert.equal((await profile()).posts[0].xid,null)
  await request('/api/posts/remove',{id:post.id},owner)
  assert.deepEqual((await profile()).posts,[])
})
