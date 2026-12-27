import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {acquire,read,save,data,log,notify,load} from './system.js'
import {base,openai,live,requestRepair,type Detail} from './probes.js'
import {category,decide,advance,interval,type Facts,type Config,type Kind,type Incident,type Action} from './core.js'
import {diagnose} from './ai.js'
import {Schedule} from './clock.js'

type Sample={at:number,facts:Facts}
interface State {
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
    pausedUntil:paused(),liveDailyLimit:c.liveDailyLimit,state:s}
}
function guards(g:Detail,s:State,c:Config){
  return {now:Date.now(),pauseUntil:paused(),graceUntil:s.graceUntil,baseline:!!g.hash&&s.baseline===g.hash,
    idle:g.idle,unexpectedStop:g.unexpectedStop,engineFailed:g.engineFailed,
    uplink:g.facts.uplink.state==='ok',down:g.facts.external.state==='failed',
    allowed:c.actions,attempts:s.attempts,pending:!!s.pending}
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
  const clock=new Schedule(periods)
  if(c.liveDailyLimit&&s.samples.live){
    const wait=Math.max(0,Math.min(c.liveSeconds*1000,s.samples.live.at+c.liveSeconds*1000-started))
    clock.due.set('live',performance.now()+wait)
  }
  let stopping=false,timer:NodeJS.Timeout|undefined,diagnosing=false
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
  function reset(){
    s.graceUntil=Date.now()+120000
    for(const i of Object.values(s.incidents))if(i){i.count=0;i.good=0}
  }
  function analyze(k:Kind,incident:Incident,f:Facts){
    if(diagnosing||c.ai.provider==='off'||paused()>Date.now())return
    diagnosing=true
    track(diagnose(c,f).then(a=>{
      const i=s.incidents[k]
      if(stopping||!i||i.opened!==incident.opened||i.good||paused()>Date.now())return
      s.lastAdvice={at:Date.now(),...a}
      log('advice',{kind:k,...a})
      if(a.action==='recheck'&&k!=='live')clock.early(k,performance.now()+1000)
      // AI can request another measurement, never authorize a write.
      persist()
    }).finally(()=>{diagnosing=false}))
  }
  async function repair(g:Detail,i:Incident){
    if(stopping||!c.actions.length||i.count<3)return
    const action=decide(i,guards(g,s,c))
    if(!action)return
    const latest=await base(c)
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
      if(s.network&&g.network!==s.network)reset()
      s.network=g.network
      if(!s.baseline&&g.idle&&code==='healthy')s.baseline=g.hash
      if(s.baseline&&g.hash&&s.baseline!==g.hash){
        facts.baseline={state:'unknown',reason:'config_changed'}
        if(code==='healthy')code='baseline_changed'
      }
    }
    if(now<paused())return
    if(g&&(!g.network||g.facts.control.state==='unknown'))g.idle=false
    const {item,event}=advance(s.incidents[k],code,now,k==='live'?2:3)
    s.incidents[k]=item
    if(event){
      log(event,{kind:k,code:event==='resolved'?'healthy':item.code})
      notify(c,event==='open'?'持续异常 · '+item.code:'检测恢复 · '+k)
      if(event==='open')analyze(k,item,facts)
      else if(k==='base'&&c.liveDailyLimit)clock.early('live',performance.now()+3000)
    }
    if(g&&s.pending&&code==='healthy'&&item.good>=2){
      log('repair_verified',{action:s.pending.action});delete s.pending
    }else if(g&&s.pending&&now-s.pending.at>90000&&!iReported(s.pending.at)){
      log('manual_review',{action:s.pending.action});notify(c,'自动恢复未确认，请检查 OpenSurge')
    }
    if(g&&item.opened&&now>=s.graceUntil)await repair(g,item)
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
    const {tasks,gap}=clock.step(mono,now)
    if(gap){reset();log('clock_gap')}
    for(const key of tasks){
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
  log('started',{mode:c.actions.length?'limited':'observe'})
  tick()
  await done
  await Promise.allSettled([...outstanding])
  s.stopped=Date.now()
  persist();log('stopped');release()
}
