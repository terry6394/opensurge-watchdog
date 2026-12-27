import test from 'node:test'
import assert from 'node:assert/strict'
import {advance,category,decide,external,fail,ok,unknown,config,defaults,canSpend,httpResult,interpretLive,interval} from '../dist/core.js'
import {lifecycle} from '../dist/probes.js'
import {Schedule} from '../dist/clock.js'
import {summary,advice} from '../dist/ai.js'

const healthy=Object.fromEntries(['uplink','external','gateway','helper','controller','control','engine','dns','tun','sync','login','openai','api'].map(k=>[k,ok()]))
const down={code:'engine_unhealthy',count:3,good:0,opened:10}
const guard={now:10000000,pauseUntil:0,graceUntil:0,baseline:true,idle:true,unexpectedStop:false,engineFailed:true,
  uplink:true,down:true,allowed:['restart_mihomo','start'],attempts:[],pending:false}
test('defaults do not authorize actions or live spending',()=>{
  assert.deepEqual(config({}).actions,[])
  assert.equal(canSpend([],123,0),false)
  assert.throws(()=>config({actions:['sudo']}))
  assert.throws(()=>config({ai:{provider:'deepseek',model:'x'}}))
  assert.throws(()=>config({urls:{api:'http://example.org'}}))
})
test('healthy, single-site, unavailable privileges and uplink loss are distinct',()=>{
  assert.equal(category('base',healthy),'healthy')
  assert.equal(category('base',{...healthy,control:unknown('denied')}),'control_unavailable')
  assert.equal(category('base',{...healthy,external:external(ok(),fail('dns'))}),'partial_external')
  assert.equal(category('base',{...healthy,external:fail('down'),uplink:fail('dns')}),'upstream_or_dns')
})
test('auth, server and throttling have no gateway actions',()=>{
  for(const code of [401,403,429,503]){
    const reason=category('openai',{...healthy,api:httpResult(code,200)})
    assert.notEqual(reason,'healthy')
    assert.equal(decide({...down,code:reason},guard),undefined)
  }
  assert.equal(httpResult(401,200,true).state,'ok')
})
test('exactly one incident transition and one recovery for a persistent fault',()=>{
  let item
  const events=[]
  for(const code of ['bad','bad','bad','bad','healthy','healthy','healthy']){
    const r=advance(item,code,10)
    item=r.item
    if(r.event)events.push(r.event)
  }
  assert.deepEqual(events,['open','resolved'])
})
test('one engine action; permission, pending, cooldown, baseline and manual stops fail closed',()=>{
  assert.equal(decide(down,guard),'restart_mihomo')
  for(const patch of [{baseline:false},{idle:false},{pending:true},{allowed:[]},{attempts:[guard.now-1]},{attempts:[guard.now-1000000,guard.now-2000000]},
    {graceUntil:guard.now+1},{pauseUntil:guard.now+1},{engineFailed:false},{uplink:false},{down:false}])
    assert.equal(decide(down,{...guard,...patch}),undefined)
  assert.equal(decide({...down,attempted:true},guard),undefined)
  assert.equal(decide({...down,code:'gateway_stopped'},guard),undefined)
  assert.equal(decide({...down,code:'gateway_stopped'},{...guard,unexpectedStop:true}),'start')
})
test('manual stop always wins and ongoing recovery blocks repair',()=>{
  const o={status:{gateway:'stopped',runtime_state:'failed'}}
  const rec={required:false,stage:'idle'}
  const ops=[{kind:'start',state:'succeeded',created_at:'2026-01-01'}]
  assert.equal(lifecycle(o,rec,ops,true).unexpectedStop,true)
  ops.push({kind:'stop',state:'succeeded',created_at:'2026-01-02'})
  assert.equal(lifecycle(o,rec,ops,true).unexpectedStop,false)
  assert.equal(lifecycle(o,{...rec,required:true},ops,true).idle,false)
  assert.equal(lifecycle({...o,mihomo_recovery:{state:'recovering'}},rec,ops,true).idle,false)
})
test('independent intervals, no overlapping tasks, no missed-run replay',()=>{
  const s=new Schedule({base:60000,openai:300000})
  assert.deepEqual(s.step(0,100).tasks,['base','openai'])
  assert.deepEqual(s.step(60000,60100).tasks,[])
  s.finish('base',60000,62000)
  assert.deepEqual(s.step(120000,120100).tasks,['base'])
  s.finish('base',60000,120001);s.finish('openai',300000,120001)
  const wake=s.step(120050,3720100)
  assert.ok(wake.gap);assert.deepEqual(wake.tasks,['base','openai'])
  s.finish('base',60000,120501)
  assert.deepEqual(s.step(120502,3720552).tasks,[])
  assert.ok(s.step(122000,100).gap)
  assert.equal(interval('base',defaults,{...down,opened:0}),10000)
})
test('live quota survives restart and clock rollback',()=>{
  assert.equal(canSpend([100],300,10),false)
  assert.equal(canSpend([100],70000,1),false)
  assert.equal(canSpend([100],0,2),false)
  assert.equal(canSpend([100],86400200,1),true)
})
test('Codex success needs actual completion and answer',()=>{
  const out=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'OSG_OK'}})
  assert.equal(interpretLive(out,'',0).state,'failed')
  assert.equal(interpretLive(out+'\n{"type":"turn.completed"}','',0).state,'ok')
  assert.equal(interpretLive('','429',1).reason,'rate_limited')
})
test('model sees only status and timing and cannot select arbitrary commands',()=>{
  const f={...healthy,login:{state:'ok',reason:'private'},other:{state:'private'}}
  assert.equal(JSON.stringify(summary(f)).includes('private'),false)
  for(const text of ['not json','{"action":"bash","diagnosis":"dns"}','{"action":"start","diagnosis":"dns","shell":"x"}'])
    assert.equal(advice(text).action,'observe')
})
