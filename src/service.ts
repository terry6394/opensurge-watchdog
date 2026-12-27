import {Guardian,memory} from './guardian.js'
import {inspect} from './agent.js'
import {admit,empty,investigate,observe,ready,type Triage,type Lane} from './triage.js'
import {routeDigest,fingerprint} from './archive.js'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {acquire,read,save,data,log,notify,load,audit} from './system.js'
import {base,openai,live,getRoute,requestRepair,type Detail} from './probes.js'
import {category,decide,advance,interval,type Facts,type Config,type Kind,type Incident,type Action,ok,unknown,fail} from './core.js'
import {diagnose} from './ai.js'
import {Schedule} from './clock.js'

type Sample={at:number,facts:Facts}
interface State {
  triage?:Triage
  id:string;pid:number;started:number;stopped?:number;last?:number
  samples:Partial<Record<Kind,Sample>>; incidents:Partial<Record<Kind,Incident>>
  graceUntil:number;pauseUntil:number;attempts:number[];pending?:{action:Action,at:number}
  baseline?:string;network?:string;next:Record<string,number>;busy:string[]
  lastAdvice?:{at:number;diagnosis:string;action:string}
}
export const statePath=join(data,'state.json')
export const pausePath=join(data,'pause.json')
export function paused(){return read(pausePath,{until:0}).until}
export function status(c:Config){
  const release=acquire('service')
  release?.()
  const s=read<State|null>(statePath,null)
  const running=!release&&!!s&&!s.stopped
  const fresh=!!s?.last&&s.last>=s.started&&Date.now()-s.last<2*c.baseSeconds*1000&&Date.now()>=s.last
  return {running,fresh:running&&fresh,mode:c.actions.length?'limited':'observe',model:c.ai.provider,
    maintainGateway:c.maintainGateway,guardian:c.maintainGateway?memory():undefined,pausedUntil:paused(),liveDailyLimit:c.liveDailyLimit,state:s}
}
function guards(g:Detail,s:State,c:Config){
  return {now:Date.now(),pauseUntil:paused(),graceUntil:s.graceUntil,baseline:!!g.hash&&s.baseline===g.hash,
    idle:g.idle,unexpectedStop:g.unexpectedStop,engineFailed:g.engineFailed,
    uplink:g.facts.uplink.state==='ok',down:g.facts.external.state==='failed',
    allowed:c.actions,attempts:s.attempts,pending:!!s.pending}
}
function tr(zh:string,en:string){
  try{return read(join(data,'panel.json'),{language:'en'}).language==='zh'?zh:en}catch{return en}
}
export async function serve(c:Config){
  const release=acquire('service')
  if(!release)throw Error('already_running')
  const old=read<State|null>(statePath,null)
  const started=Date.now()
  const s:State={id:randomUUID(),pid:process.pid,started,samples:old?.samples||{},incidents:old?.incidents||{},
    graceUntil:started+120000,pauseUntil:paused(),attempts:old?.attempts||[],pending:old?.pending,
    baseline:old?.baseline,network:old?.network,next:{},busy:[]}
  const periods:Record<string,number>={base:c.baseSeconds*1000,openai:c.openaiSeconds*1000}
  if(c.liveDailyLimit>0)periods.live=c.liveSeconds*1000
  else {delete s.samples.live;delete s.incidents.live}
  if(c.maintainGateway&&c.actions.length)periods.local=10000
  const clock=new Schedule(periods)
  if(periods.local)clock.due.set('local',performance.now()+4000)
  if(c.liveDailyLimit&&s.samples.live){
    const wait=Math.max(0,Math.min(c.liveSeconds*1000,s.samples.live.at+c.liveSeconds*1000-started))
    clock.due.set('live',performance.now()+wait)
  }
  let stopping=false,timer:NodeJS.Timeout|undefined,diagnosing=false
  const ops=new Guardian(c,memory(),a=>{
    if(stopping||s.pending||!c.maintainGateway||!c.actions.includes(a)||paused()>Date.now())return false
    const current=load()
    return current.maintainGateway&&current.actions.includes(a)&&
      (a!=='restore_route'||(Date.now()>=s.graceUntil&&current.ai.provider===c.ai.provider&&current.ai.allowRemote===c.ai.allowRemote))
  },()=>{
    clock.early('base',performance.now()+3000)
    clock.early('openai',performance.now()+10000)
  })
  const outstanding=new Set<Promise<void>>()
  let finish:()=>void
  const done=new Promise<void>(r=>finish=r)
  function persist(){
    s.next=Object.fromEntries(Array.from(clock.due,([k,t])=>[k,Date.now()+Math.max(0,t-performance.now())]))
    s.busy=[...clock.busy]
    save('state.json',s)
  }
  function track(p:Promise<void>){
    outstanding.add(p)
    p.then(()=>outstanding.delete(p),()=>{outstanding.delete(p);log('task_error')})
  }
  function reset(clearLocal=true){
    generation++;queue.clear()
    if(clearLocal)t.cases={}
    if(clearLocal)ops.reset()
    s.graceUntil=Date.now()+120000
    for(const i of Object.values(s.incidents))if(i){i.count=0;i.good=0}
  }
  const t=old?.triage||empty()
  delete t.active
  if(c.autoTriage)s.triage=t
  if(!periods.local)delete t.cases.local
  if(!periods.live)delete t.cases.live
  let generation=0
  const queue=new Map<Lane,Facts>()
  function record(lane:Lane,code:string,at:number,facts:Facts,opts:Parameters<typeof observe>[4]={}){
    const prev=t.cases[lane],from=prev?.level||0,review=prev?.review
    const i=observe(t,lane,code,at,opts)
    if(!i)queue.delete(lane)
    if(prev!==t.cases[lane]||from!==(t.cases[lane]?.level||0))
      audit('tier_changed',{kind:lane,from,level:t.cases[lane]?.level||0,code,why:i?.why||'recovered'})
    if(i?.review&&!review){
      log('agent_review',{kind:lane,code,level:i.level})
      notify(c,tr('Watchdog · L3 · 需要人工复核','Watchdog · L3 · Manual review required'))
    }
    if(i&&ready(i)&&!opts?.pending)queue.set(lane,facts)
    else queue.delete(lane)
    dispatch()
  }
  function localSample(){
    const m=ops.m,l=m.local
    if(!c.autoTriage||!l||l.at<started||paused()>Date.now()||stopping)return
    const a=m.pending?.action||m.prompt?.action||Object.keys(m.since)[0]
    const fault=l.app==='absent'?'desktop_absent':l.gateway==='stopped'?'gateway_stopped':
      l.helper==='inactive'?'helper_down':l.control==='inactive'?'controller_down':
      l.engine==='engine_down'?'engine_unhealthy':undefined
    const prev=t.cases.local
    if(!fault&&!prev)return
    if(!fault&&(l.gateway!=='running'||l.app!=='running'||l.control!=='running'||l.engine!=='running'||l.helper!=='running'))return
    const code=fault?(prev&&!prev.good?prev.code:fault):'healthy'
    if(fault&&!a&&!prev)return
    const failed=(!!m.last&&m.last.at>=(prev?.since||l.at)&&m.last.result==='unconfirmed')||
      (!!prev&&l.at-prev.since>90000&&!!m.block&&m.block!=='confirming')
    const facts:Facts={}
    for(const [key,value] of Object.entries({desktop:l.app,gateway:l.gateway,controller:l.control,helper:l.helper,engine:l.engine}))
      facts[key]=value==='running'?ok():['absent','stopped','inactive','engine_down'].includes(value)?fail(value):unknown('unverified')
    record('local',code,l.at,facts,{failed,pending:!!m.pending,
      critical:['policy_changed','no_matching_backup'].includes(m.block||'')})
  }
  function dispatch(){
    if(stopping||diagnosing||!c.autoTriage||paused()>Date.now()||c.ai.provider==='off')return
    const lane=[...queue.keys()].sort((a,b)=>(t.cases[b]?.level||0)-(t.cases[a]?.level||0))[0]
    if(!lane)return
    const i=t.cases[lane],facts=queue.get(lane)!
    queue.delete(lane)
    if(!i||!ready(i))return
    const level=i.level,epoch=generation,network=s.network
    const valid=()=>{
      if(stopping||generation!==epoch||t.cases[lane]!==i||i.good||level!==i.level||paused()>Date.now())return false
      const current=load()
      return current.autoTriage&&current.ai.provider===c.ai.provider&&current.ai.model===c.ai.model&&current.ai.allowRemote===c.ai.allowRemote
    }
    if(!valid())return
    diagnosing=true
    const active=t.active={lane,level,since:Date.now(),turn:0,step:'prepare',thinking:false} as NonNullable<Triage['active']>
    audit('diagnostic_requested',{kind:lane,code:i.code,level,why:i.why})
    persist()
    track((async()=>{
      const report={...facts}
      const routeFault=lane==='base'&&i.code==='external_unavailable'&&c.maintainGateway&&
        c.actions.includes('restore_route')&&ops.m.healthy?.route
      if(routeFault){
        const r=await getRoute().catch(()=>undefined)
        if(r)report.routing={state:routeDigest(r)===routeFault?'ok':'failed',reason:'comparison'}
      }
      const answer=await investigate(level,report,{
        valid,
        async inspect(tool){
          active.step=tool;active.thinking=false;persist()
          audit('agent_tool',{kind:lane,level,tool})
          let result:Facts
          try{result=await inspect(tool,c,ops.m,i)}
          catch{audit('agent_tool_error',{kind:lane,level,tool});return {}}
          audit('agent_result',{kind:lane,level,tool,facts:result})
          return result
        },
        async ask(input,turn,available){
          if(!admit(t,Date.now())){
            i.review=true
            audit('agent_limit',{kind:lane,level})
            notify(c,tr('Watchdog · 本小时模型请求已达上限','Watchdog · Automatic model call limit reached'))
            return
          }
          if(turn===1){if(level===3)i.deep=true;else i.rounds++}
          Object.assign(active,{turn,step:'model',thinking:level===3&&c.ai.provider==='deepseek'})
          persist()
          return diagnose(c,input,lane,level,turn,available)
        }
      })
      if(!answer||!valid()){
        audit('agent_cancelled',{kind:lane,level})
        if(t.cases[lane]===i&&!i.review&&!i.good&&level===3)i.review=true
        return
      }
      active.thinking=false;active.step='verify'
      s.lastAdvice={at:Date.now(),...answer}
      log('advice',{kind:lane,level,...answer})
      persist()
      if(answer.action==='restore_route'){
        const accepted=routeFault&&report.routing?.state==='failed'&&await ops.restoreRoute(async()=>{
          const latest=await base(c)
          if(!valid()||network!==latest.network||s.network!==network||s.incidents.base?.code!==i.code)latest.idle=false
          audit('probe',{kind:'route_recheck',facts:latest.facts})
          return latest
        })
        if(!accepted)log('guardian_denied',{action:answer.action})
      }else if((answer.action==='start'||answer.action==='restart_mihomo')&&periods.local){
        clock.early('local',performance.now()+100)
        audit('local_recheck_requested',{action:answer.action})
      }
      if(!valid())return
      i.waiting=Date.now()
      if(lane!=='live')clock.early(lane,performance.now()+(answer.action==='recheck'?1500:15000))
    })().catch(()=>{
      if(valid()){i.review=true;log('agent_error',{kind:lane,level})}
    }).finally(()=>{
      delete t.active;diagnosing=false;persist();dispatch()
    }))
  }
  function analyze(k:Kind,incident:Incident,f:Facts){
    if(diagnosing||c.ai.provider==='off'||paused()>Date.now())return
    diagnosing=true
    track((async()=>{
      const report={...f}
      const routeFault=k==='base'&&incident.code==='external_unavailable'&&c.maintainGateway&&
        c.actions.includes('restore_route')&&ops.m.healthy?.route
      if(routeFault){
        const r=await getRoute().catch(()=>undefined)
        if(r)report.routing={state:routeDigest(r)===routeFault?'ok':'failed',reason:'comparison'}
      }
      audit('diagnostic_requested',{kind:k,code:incident.code,routing:report.routing?.state})
      const latest=ops.m.local
      if(k==='base'&&periods.local&&latest&&latest.at>=started&&Date.now()-latest.at<30000)
        report.desktop={state:latest.app==='running'?'ok':latest.app==='absent'?'failed':'unknown',reason:'local'}
      const a=await diagnose(c,report,k)
      const i=s.incidents[k]
      if(stopping||!i||i.opened!==incident.opened||i.good||paused()>Date.now())return
      s.lastAdvice={at:Date.now(),...a}
      log('advice',{kind:k,...a})
      if(a.action==='recheck'&&k!=='live')clock.early(k,performance.now()+1000)
      if(a.action==='restore_route'){
        const accepted=routeFault&&report.routing?.state==='failed'&&await ops.restoreRoute(async()=>{
          const latest=await base(c)
          const current=s.incidents[k]
          if(latest.network!==s.network||current?.opened!==incident.opened||current.good)latest.idle=false
          audit('probe',{kind:'route_recheck',facts:latest.facts})
          return latest
        })
        if(!accepted)log('guardian_denied',{action:a.action})
      }else if((a.action==='start'||a.action==='restart_mihomo')&&k==='base'&&periods.local){
        clock.early('local',performance.now()+100)
        audit('local_recheck_requested',{action:a.action})
      }
      persist()
    })().finally(()=>{diagnosing=false}))
  }
  async function repair(g:Detail,i:Incident){
    if(stopping||c.maintainGateway||!c.actions.length||i.count<3)return
    const action=decide(i,guards(g,s,c))
    if(!action)return
    const latest=await base(c)
    audit('probe',{kind:'legacy_recheck',facts:latest.facts})
    if(stopping||s.network!==latest.network||category('base',latest.facts)!==i.code||
      action!==decide(i,guards(latest,s,load())))return
    s.pending={at:Date.now(),action}
    s.attempts=[...s.attempts.filter(t=>Date.now()-t<3600000),Date.now()]
    i.attempted=true
    persist()
    log('attempt',{action})
    try{await requestRepair(action);log('submitted',{action})}
    catch{log('result_unknown',{action})}
    clock.early('base',performance.now()+5000)
  }
  async function task(k:Kind){
    const startedAt=Date.now()
    const g=k==='base'?await base(c):undefined
    const facts:Facts=g?g.facts:k==='openai'?await openai(c):{live:await live(c)}
    if(stopping)return
    const now=Date.now()
    if(k==='live'&&facts.live.reason==='budget_exhausted'){
      log('live_skipped',{reason:'budget_exhausted'});return
    }
    s.samples[k]={facts,at:now}
    let code=category(k,facts)
    if(g){
      s.last=now
      if(s.network&&g.network!==s.network)reset(false)
      s.network=g.network
      if(!s.baseline&&g.idle&&code==='healthy')s.baseline=g.hash
      if(s.baseline&&g.hash&&s.baseline!==g.hash){
        facts.baseline={state:'unknown',reason:'config_changed'}
        if(code==='healthy')code='baseline_changed'
      }
    }
    if(c.autoTriage&&g&&ops.m.healthy){
      try{
        const signature=fingerprint()
        if(signature.config!==ops.m.healthy.config||signature.policy!==ops.m.healthy.policy){
          facts.policy=fail('policy_changed')
          code='baseline_changed'
        }
      }catch{facts.policy=unknown('comparison_failed');code='baseline_changed'}
    }
    audit('probe',{kind:k,code,facts})
    if(now<paused())return
    if(g&&(!g.network||g.facts.control.state==='unknown'))g.idle=false
    const {item,event}=advance(s.incidents[k],code,now,k==='live'?2:3)
    s.incidents[k]=item
    if(event){
      log(event,{kind:k,code:event==='resolved'?'healthy':item.code})
      notify(c,event==='open'?tr('持续异常 · ','Persistent issue · ')+item.code:tr('检测恢复 · ','Recovered · ')+k)
      if(event==='open'){if(!c.autoTriage)analyze(k,item,facts)}
      else if(k==='base'&&c.liveDailyLimit)clock.early('live',performance.now()+3000)
    }
    if(g&&s.pending&&code==='healthy'&&item.good>=2){
      log('repair_verified',{action:s.pending.action});delete s.pending
    }else if(g&&s.pending&&now-s.pending.at>90000&&!iReported(s.pending.at)){
      log('manual_review',{action:s.pending.action});notify(c,tr('自动恢复未确认，请检查 OpenSurge','Recovery unconfirmed. Check OpenSurge.'))
    }
    if(g&&periods.local){
      await ops.observe(g,code==='healthy'&&!!s.baseline&&s.baseline===g.hash)
      // Revisit persistent failures after a recheck, model outage or grace period.
      if(!c.autoTriage&&item.opened&&item.count>3&&item.count%5===0&&item.count<=18&&!item.good&&!ops.m.pending)
        analyze(k,item,facts)
    }else if(g&&item.opened&&now>=s.graceUntil)await repair(g,item)
    if(c.autoTriage){
      const local=k==='base'&&t.cases.local&&['gateway_stopped','engine_unhealthy','control_unavailable','gateway_review'].includes(code)
      const critical=code==='baseline_changed'
      if(code==='healthy'||critical||(!local&&item.opened&&item.count>=(k==='live'?2:3)))
        record(k,code,now,facts,{critical,pending:!!ops.m.pending,startedAt})
      else if(t.cases[k]&&t.cases[k]?.code!==code){
        delete t.cases[k];queue.delete(k)
      }
    }
  }
  let lastReported=0
  function iReported(at:number){if(lastReported===at)return true;lastReported=at;return false}
  function stop(){if(!stopping){stopping=true;clearTimeout(timer);finish()}}
  process.once('SIGTERM',stop);process.once('SIGINT',stop)
  function tick(){
    if(stopping)return
    if(read(join(data,'stop.json'),{id:''}).id===s.id){stop();return}
    const pause=paused(),now=Date.now(),mono=performance.now()
    if(s.pauseUntil!==pause||s.pauseUntil>now-2100&&s.pauseUntil<=now){
      s.pauseUntil=pause;reset();persist()
    }
    const q=ops.m.prompt
    if(q&&!q.approved&&now<q.until&&ops.approve(read(join(data,'recover.json'),{id:''}).id))
      clock.early('local',mono)
    const {tasks,gap}=clock.step(mono,now)
    if(gap){reset();log('clock_gap')}
    for(const key of tasks){
      if(key==='local'){
        track(ops.poll().then(localSample).finally(()=>{
          clock.finish(key,periods.local,performance.now())
          const q=ops.m.prompt
          if(q&&!q.approved&&ops.m.block==='confirming')
            clock.early(key,performance.now()+Math.max(20,q.until-Date.now()+5))
          if(ops.m.pending?.action==='open_app'&&Date.now()-ops.m.pending.at<9000)
            clock.early(key,performance.now()+2500)
          persist()
        }))
        continue
      }
      const k=key as Kind
      track(task(k).catch(()=>{log('probe_error',{kind:k})}).finally(()=>{
        clock.finish(k,interval(k,c,s.incidents[k]),performance.now())
        persist()
      }))
    }
    if(tasks.length)persist()
    // Poll local stop/pause requests at most every two seconds, without running probes.
    timer=setTimeout(tick,Math.min(2000,Math.max(20,Math.min(...clock.due.values())-performance.now())))
  }
  log('started',{version:'0.3.0',autoTriage:c.autoTriage,mode:c.actions.length?'limited':'observe',maintainGateway:c.maintainGateway})
  tick()
  await done
  await Promise.allSettled([...outstanding])
  s.stopped=Date.now()
  persist();log('stopped');release()
}
