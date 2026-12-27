#!/usr/bin/env node
import {current} from './triage.js'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {base,openai,live} from './probes.js'
import {data,load,init,read,save,historyPath,project,run,acquire,audit,auditTail} from './system.js'
import {diagnose} from './ai.js'
import {type Facts,type Kind,category} from './core.js'
import {serve,status} from './service.js'

const args=process.argv.slice(2),cmd=args[0]||'help',json=args.includes('--json')
const langIndex=args.indexOf('--lang')
function language(){
  if(langIndex>=0)return args[langIndex+1]
  try{return read(join(data,'panel.json'),{language:'en'}).language}catch{return 'en'}
}
const zh=language()==='zh'
const tr=(cn:string,en:string)=>zh?cn:en
const print=(o:unknown)=>console.log(JSON.stringify(o,null,2))
const date=(n?:number)=>n?new Date(n).toLocaleString(zh?'zh-CN':'en-GB',{hour12:false}):'—'
function show(f:Facts){
  for(const [name,x] of Object.entries(f))
    console.log('  '+name.padEnd(14)+x.state.padEnd(10)+x.reason+(x.ms!=null?'  '+x.ms+'ms':''))
}
const help=tr(`osg-watch 0.3.0 · OpenSurge Watchdog
  check [--json] [--codex-live]  单轮检查，真实调用须配置预算
  serve                          常驻巡检，前台运行
  status [--json]                服务、最近结果和下一次检查
  diagnose --dry-run [--deep]    Pi AI 只读诊断，可显式请求深度推理
  pause 30m | resume             暂停或恢复自动动作
  recover-now <id>               立即复核当前恢复请求
  history | audit                最近事件或逐轮审计
  stop | disable                 停止服务或同时取消登录自启
  --lang en|zh                   临时指定界面语言`,`osg-watch 0.3.0 · OpenSurge Watchdog
  check [--json] [--codex-live]  Run probes. Live inference requires budget.
  serve                          Start monitoring in the foreground
  status [--json]                Health, triage level and schedule
  diagnose --dry-run [--deep]    Read-only Pi AI diagnosis
  pause 30m | resume             Pause or resume automatic actions
  recover-now <id>               Recheck the current recovery request
  history | audit                Recent events or individual probes
  stop | disable                 Stop or disable login startup
  --lang en|zh                   Override the panel language`)
async function main(){
  if(['help','--help','-h'].includes(cmd)){console.log(help);return}
  init()
  if(cmd==='stop'||cmd==='disable'){
    const release=acquire('service')
    if(release)release()
    else{
      const s=read<{id:string}|null>(join(data,'state.json'),null)
      if(!s)throw Error('service_starting')
      save('stop.json',{id:s.id})
      let stopped=false
      for(let i=0;i<140;i++){
        await sleep(500)
        const lock=acquire('service')
        if(lock){lock();stopped=true;break}
      }
      if(!stopped)throw Error('stop_timeout')
    }
    if(cmd==='disable'){
      const r=await run('/bin/bash',[join(project,'scripts/disable.sh')])
      if(r.code)throw Error('disable_failed')
    }
    console.log(cmd==='stop'?tr('守护服务已停止。','Watchdog stopped.'):tr('已停用守护服务及登录自启。','Watchdog and login startup disabled.'))
    return
  }
  if(cmd==='recover-now'){
    const r=status(load()),q=r.guardian?.prompt
    if(!r.running||!q||r.pausedUntil>Date.now()||q.approved||q.until<=Date.now()||q.id!==args[1])
      throw Error('prompt_expired')
    save('recover.json',{id:q.id})
    return
  }
  if(cmd==='pause'||cmd==='resume'){
    const m=/^(\d{1,4})(m|h)$/.exec(args[1]||'')
    const minutes=m?Number(m[1])*(m[2]==='h'?60:1):0
    if(cmd==='pause'&&(!minutes||minutes>1440))throw Error('use_pause_1m_to_24h')
    const until=cmd==='pause'?Date.now()+minutes*60000:0
    save('pause.json',{until});audit(cmd,{until})
    console.log(until?tr('自动动作已暂停至 ','Paused until ')+date(until):tr('已恢复守护，重新确认故障。','Watchdog resumed. Rechecking faults.'))
    return
  }
  if(cmd==='audit'){
    const rows=auditTail()
    if(json)print(rows);else for(const {at,event,...other} of rows)console.log(date(at),event,JSON.stringify(other))
    return
  }
  if(cmd==='history'){
    const rows=read<{at:number,event:string}[]>(historyPath,[])
    if(json)print(rows);else for(const {at,event,...other} of rows.slice(-30))console.log(date(at),event,JSON.stringify(other))
    return
  }
  const c=load()
  switch(cmd){
    case 'serve': await serve(c);return
    case 'status':{
      const r=status(c)
      if(json){print(r);return}
      console.log('OpenSurge Watchdog · '+(!r.running?tr('未运行','Stopped'):!r.fresh?tr('等待巡检或结果已过期','Waiting or stale'):tr('运行中','Running'))+
        ' · '+r.mode+' · Pi AI '+r.model+tr(' · Codex 每日上限 ',' · Codex daily limit ')+r.liveDailyLimit)
      if(r.pausedUntil>Date.now())console.log(tr('暂停自动动作至 ','Actions paused until ')+date(r.pausedUntil))
      if(r.guardian){
        const m=r.guardian
        console.log(tr('本机守护每 10 秒 · 持续异常 ','Local checks every 10s · delay ')+c.stopDelaySeconds+tr(' 秒 · 备份 ','s · backup ')+(m.healthy?.id.slice(0,12)||tr('待建立','Pending')))
        if(m.block)console.log(tr('等待原因','Waiting'),m.block)
        if(m.last)console.log(tr('最近动作','Last action'),date(m.last.at),m.last.action,m.last.result)
      }
      const s=r.state
      if(!s)return
      if(s.triage){
        const entry=current(s.triage),active=s.triage.active
        console.log(tr('自动分级 · L','Triage · L')+(entry?.[1].level||0),entry?.[1].code||'monitoring',active?.step||'',
          active?.thinking?tr('启用推理','thinking enabled'):'',s.triage.calls.filter(x=>Date.now()-x<3600000).length+tr('/12 次请求（近 1 小时）','/12 calls in 1h'))
      }
      if(!r.fresh)console.log(tr('以下为历史记录，不代表当前健康状态。','Historical results only.'))
      for(const k of ['base','openai','live'] as Kind[]){
        const sample=s.samples[k]
        if(!sample)continue
        const age=Date.now()-sample.at
        const stale=!r.running||age<0||age>2*c[(k+'Seconds') as 'baseSeconds'|'openaiSeconds'|'liveSeconds']*1000
        console.log('\n'+k+' · '+date(sample.at)+(stale?tr(' · 已过期',' · stale'):'')+(r.running?tr(' · 下次 ',' · next ')+date(s.next[k]):''))
        show(sample.facts)
      }
      if(!s.samples.live)console.log(tr('\nCodex 推理尚未验证。','\nCodex inference not verified.'))
      if(s.pending)console.log(tr('有待确认的修复操作，请检查 history。','Check history for an unverified repair.'))
      return
    }
    case 'check':case 'diagnose':{
      if(cmd==='diagnose'&&!args.includes('--dry-run'))throw Error('dry_run_required')
      const [g,a]=await Promise.all([base(c),openai(c)])
      const facts:Facts={...g.facts,...a}
      if(cmd==='diagnose'){
        const level=args.includes('--deep')?3:2
        if(level===3&&c.ai.provider!=='deepseek')throw Error('deepseek_required')
        audit('probe',{kind:'dry_run',level,facts})
        const a=await diagnose(c,facts,'dry_run',level)
        audit('dry_run',{...a,kind:'dry_run',level});print(a);return
      }
      if(args.includes('--codex-live'))facts.live=await live(c)
      const categories=[category('base',facts),category('openai',facts)]
      if(facts.live)categories.push(category('live',facts))
      audit('probe',{kind:'manual',categories,facts})
      if(json)print({at:Date.now(),categories,facts});else{show(facts);console.log(categories.join(' · '))}
      if(categories.some(k=>k!=='healthy'))process.exitCode=2
      return
    }
    default: console.error(help);process.exitCode=1
  }
}
main().catch((e:unknown)=>{
  const message=e instanceof Error&&/^[a-z0-9_]+$/.test(e.message)?e.message:'local_error'
  console.error('osg-watch:',message)
  process.exitCode=1
})
