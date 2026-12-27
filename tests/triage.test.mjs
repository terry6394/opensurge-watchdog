import {test} from 'node:test'
import assert from 'node:assert/strict'
import {advice,summary} from '../dist/ai.js'
import {config,ok,fail} from '../dist/core.js'
import {current,empty,observe,ready,admit,investigate} from '../dist/triage.js'
test('tiers opt in, keep independent lanes and require two good samples',()=>{
  assert.equal(config({}).autoTriage,false)
  assert.throws(()=>config({autoTriage:'yes'}))
  const t=empty()
  const i=observe(t,'local','gateway_stopped',1)
  assert.equal(i.level,1)
  assert.equal(ready(i),false)
  observe(t,'local','gateway_stopped',2,{failed:true})
  assert.equal(i.level,2)
  assert.equal(ready(i),true)
  observe(t,'base','baseline_changed',3,{critical:true})
  assert.equal(current(t)[1].level,3)
  observe(t,'base','healthy',4);assert.equal(current(t)[1].level,3)
  observe(t,'base','healthy',5);assert.equal(current(t)[1].level,2)
  observe(t,'local','healthy',6);observe(t,'local','healthy',7)
  assert.equal(current(t),undefined)
})
test('only two fresh unresolved rounds escalate, not probes in flight',()=>{
  const t=empty()
  const bad=(at,opts)=>observe(t,'base','dns_unhealthy',at,opts)
  const i=bad(1)
  i.waiting=10;i.rounds=1
  bad(15,{startedAt:9});bad(20,{pending:true});assert.equal(i.failed,0)
  bad(30);bad(31);assert.equal(i.failed,1);assert.equal(i.level,2)
  i.waiting=32;i.rounds=2;bad(40)
  assert.equal(i.level,3);assert.equal(i.why,'two_unresolved')
  i.deep=true;i.waiting=41;bad(42)
  assert.equal(i.review,true);assert.equal(ready(i),false)
})
test('third distinct episode in rolling hour triggers deep; sampling does not',()=>{
  for(const time of [1000,3700000]){
    const t=empty()
    const bad=at=>observe(t,'openai','chatgpt_timeout',at)
    for(const n of [100,200]){
      bad(n);bad(n+1);bad(n+2);assert.equal(t.cases.openai.level,2)
      observe(t,'openai','healthy',n+4);observe(t,'openai','healthy',n+5)
    }
    const last=bad(time)
    assert.equal(last.level,time===1000?3:2)
  }
})
test('per-hour call budget persists through serialization',()=>{
  const t=empty()
  for(let i=0;i<12;i++)assert.ok(admit(t,100+i))
  assert.equal(admit(JSON.parse(JSON.stringify(t)),200),false)
  assert.ok(admit(t,3600100))
})
test('L3 reviews history and config, sends only safe states and can request two more reads',async()=>{
  const order=[]
  const a=await investigate(3,{gateway:ok()},{
    valid:()=>true,
    inspect:async tool=>{order.push(tool);return {policy:fail('private'),secret:ok()}},
    ask:async(f,turn,available)=>{
      assert.equal(summary(f).policy.status,'failed')
      assert.doesNotMatch(JSON.stringify(summary(f)),/secret|private/)
      if(turn===3)assert.deepEqual(available,[])
      return {diagnosis:'unknown',action:['inspect_gateway','check_network','observe'][turn-1]}
    }})
  assert.deepEqual(order,['inspect_history','compare_config','inspect_gateway','check_network'])
  assert.equal(a.action,'observe')
})
test('no undeclared or repeated tool, no stale response after pause',async()=>{
  const text=JSON.stringify({action:'inspect_gateway',diagnosis:'unknown'})
  assert.equal(advice(text).action,'observe')
  assert.equal(advice(text,['inspect_gateway']).action,'inspect_gateway')
  let count=0,valid=true
  const io={valid:()=>valid,ask:async()=>advice(text,['inspect_gateway']),inspect:async()=>{count++;return {}}}
  assert.equal((await investigate(2,{},io)).action,'observe')
  assert.equal(count,1)
  io.ask=async()=>{valid=false;return {action:'restore_route',diagnosis:'route_changed'}}
  assert.equal(await investigate(2,{},io),undefined)
})
