import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Guardian,defaultsIO,throttle} from '../dist/guardian.js'
import {ok,fail,unknown,config,actions} from '../dist/core.js'
import {snapshot,savedRoute,routeDigest} from '../dist/archive.js'
import {advice,summary} from '../dist/ai.js'
import {lifecycle} from '../dist/probes.js'
const good={mode:'rule'},bad={mode:'direct'}
const backup=r=>({id:'testbackup',config:'v1',policy:'p',route:r&&routeDigest(r)})
function rig(){
  const f=Object.fromEntries('uplink route physical control helper controller gateway engine dns tun sync external google github'.split(' ').map(k=>[k,ok()]))
  const d={facts:f,idle:true,hash:'v1',app:ok(),unexpectedStop:false}
  const m={attempts:[],since:{},healthy:backup(good)}
  const writes=[],events=[]
  let time=0
  const st={active:true,route:bad}
  const send=async a=>{writes.push(a)}
  const io={...defaultsIO,local:async()=>d,now:()=>time,requestRepair:send,revive:send,
    log:(e)=>events.push(e),persist:()=>{},audit:()=>{},notify:()=>{},snapshot:backup,
    getRoute:async()=>st.route,savedRoute:b=>b.route===routeDigest(good)?good:bad,
    setRoute:async r=>{st.route=r;writes.push(r)}}
  const g=new Guardian(config({maintainGateway:true,actions}),m,()=>st.active,()=>{},io)
  const poll=async t=>{time=t;await g.poll()}
  const fault=()=>{f.github=f.google=f.external=fail('timeout')}
  return {g,poll,st,d,f,m,writes,events,io,fault}
}
test('manual stop with no internet or model starts after confirmation, then verifies',async()=>{
  const {poll,d,f,writes,m,fault}=rig()
  Object.assign(d,lifecycle({status:{gateway:'stopped'}},{stage:'idle',required:false},[{kind:'stop',state:'succeeded'}],true))
  f.gateway=fail('stopped');f.uplink=fail('dns');fault()
  await poll(0);await poll(29000);assert.deepEqual(writes,[])
  await poll(30000);await poll(40000);assert.deepEqual(writes,['start'])
  assert.equal(m.last.result,'submitted')
  f.gateway=ok();await poll(50000)
  assert.equal(m.last.result,'verified');assert.equal(m.pending,undefined)
})
test('unknown control, pause, transition, hash drift and backup failures block changes',async()=>{
  for(const variation of ['control','pause','busy','drift','bad_backup','no_backup','policy','race']){
    const {io,f,d,st,m,poll,writes}=rig()
    f.gateway=fail('stopped')
    await poll(0)
    if(variation==='control')f.control=unknown('unverified')
    if(variation==='pause')st.active=false
    if(variation==='busy')d.idle=false
    if(variation==='drift')d.hash='v2'
    if(variation==='bad_backup')io.snapshot=()=>{throw Error()}
    if(variation==='policy')io.snapshot=()=>({...backup(),policy:'other'})
    if(variation==='no_backup')delete m.healthy
    if(variation==='race')io.getRoute=async()=>{st.active=false;return good}
    await poll(30000)
    assert.deepEqual(writes,[],variation)
  }
})
test('an intermittent stop resets the timer and a pending request survives restart',async()=>{
  const {g,io,f,m,poll,writes}=rig()
  f.gateway=fail('stopped');await poll(0);f.gateway=ok();await poll(20000)
  f.gateway=fail('stopped');await poll(31000);assert.deepEqual(writes,[])
  await poll(62000)
  const again=new Guardian(g.c,m,()=>true,()=>{},io)
  await again.poll();await again.poll();assert.deepEqual(writes,['start'])
  assert.equal(throttle(m,'start',120000),'pending_verification')
  await poll(160000);assert.equal(m.last.result,'unconfirmed')
  assert.equal(throttle({...m,attempts:Array(3).fill({at:0,action:'start'})},'start',61000),'hourly_limit')
})
test('missing desktop, inactive jobs and failed engine can be revived independently',async()=>{
  for(const a of ['open_app','start_control','start_helper','restart_mihomo']){
    const {d,f,poll,writes}=rig()
    if(a==='open_app')d.app=fail('absent')
    if(a==='start_control')f.controller=fail('inactive')
    if(a==='start_helper')f.helper=fail('inactive')
    if(a==='restart_mihomo')d.engineFailed=true
    await poll(0);await poll(30000);assert.deepEqual(writes,[a])
  }
})
test('routing only after model request and corroboration, rollback if not restored',async()=>{
  const {g,f,d,poll,writes,fault,m}=rig()
  const restore=()=>g.restoreRoute(async()=>d)
  assert.equal(await restore(),false)
  f.github=fail('timeout');assert.equal(await restore(),false)
  fault();f.uplink=fail('dns');assert.equal(await restore(),false)
  f.uplink=ok();await poll(10000);assert.deepEqual(writes,[])
  assert.equal(await restore(),true);assert.deepEqual(writes,[good])
  await poll(20000);await g.observe(d,false);assert.deepEqual(writes,[good])
  await poll(60000);await g.observe(d,false);assert.deepEqual(writes,[good,bad])
  assert.equal(m.last.result,'rolled_back')
})
test('verify successful restore, do not overwrite intervening changes or act while paused',async()=>{
  for(const which of ['success','changed','paused']){
    const {g,st,d,writes,fault,m}=rig()
    fault();st.active=which!=='paused'
    assert.equal(await g.restoreRoute(async()=>d),st.active)
    if(!st.active){assert.deepEqual(writes,[]);continue}
    if(which==='changed')st.route=bad
    await g.observe(d,true)
    assert.equal(m.last.result,which==='changed'?'manual_review':'verified')
    assert.deepEqual(writes,[good])
  }
  assert.equal(advice('{"diagnosis":"route_changed","action":"restore_route"}').action,'restore_route')
  assert.deepEqual(JSON.parse(JSON.stringify(summary({routing:fail('private')}))),{routing:{status:'failed'}})
})
test('snapshot deduplicates and detects corruption; no credential files copied',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'osg-snap-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const out=join(tmp,'private')
  mkdirSync(join(tmp,'data'));writeFileSync(join(tmp,'config.yaml'),'test')
  writeFileSync(join(tmp,'control-token'),'test')
  const take=()=>snapshot(good,tmp,tmp,out)
  const b=take(),folder=join(out,b.id)
  assert.deepEqual(savedRoute(b,out),good)
  assert.equal(statSync(folder).mode&0o777,0o700)
  assert.throws(()=>statSync(join(folder,'user/control-token')))
  assert.equal(take().id,b.id)
  writeFileSync(join(folder,'local-routing.json'),'{}')
  assert.equal(savedRoute(b,out),undefined)
  assert.throws(take,/backup_corrupt/)
})

test('Quit unloads controller after gateway stop: one deadline, then signed app and verified gateway',async()=>{
  const {d,f,io,poll,writes,m}=rig()
  f.gateway=fail('stopped')
  await poll(0)
  const id=m.prompt.id
  d.app=fail('absent');d.idle=false
  f.gateway=f.control=f.sync=unknown('control_unverified')
  f.controller=unknown('launchctl_unavailable')
  let routeCalls=0
  io.getRoute=async()=>{routeCalls++;return good}
  await poll(10000);await poll(20000)
  assert.equal(m.prompt.id,id);assert.equal(m.prompt.action,'open_app')
  assert.deepEqual(writes,[])
  await poll(30000)
  assert.equal(routeCalls,0)
  assert.deepEqual(writes,['open_app'])
  d.app=ok()
  await poll(40000);await poll(50000)
  assert.deepEqual(writes,['open_app'])
  f.controller=f.control=f.sync=ok();f.gateway=fail('stopped');d.idle=true
  await poll(60000)
  assert.deepEqual(writes,['open_app','start'])
  f.gateway=ok()
  await poll(70000);assert.equal(m.last.result,'verified')
  assert.equal(m.prompt,undefined)
})
test('prompt reply is scoped, repeat-safe and cannot bypass pause or a changed policy',async()=>{
  for(const variant of ['approve','pause','drift','expired']){
    const {g,m,d,poll,writes,st}=rig()
    d.app=fail('absent')
    await poll(0)
    const id=m.prompt.id
    assert.equal(g.approve('stale'),false)
    if(variant==='expired'){d.app=ok();await poll(10000);assert.equal(g.approve(id),false);continue}
    assert.equal(g.approve(id),true);assert.equal(g.approve(id),false)
    if(variant==='pause')st.active=false
    if(variant==='drift')d.hash='changed'
    await poll(1000)
    assert.deepEqual(writes,variant==='approve'?['open_app']:[])
  }
})
test('model may report a public basis code, no arbitrary output',()=>{
  for(const basis of ['single_target','secret']){
    const a=advice(JSON.stringify({basis,diagnosis:'target',action:'observe'}))
    assert.equal(a.basis,basis==='secret'?undefined:basis)
  }
})
