#!/usr/bin/env node
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {base,openai,live} from './probes.js'
import {data,load,init,read,save,historyPath,project,run,acquire} from './system.js'
import {diagnose} from './ai.js'
import {type Facts,type Kind,category} from './core.js'
import {serve,status} from './service.js'

const args=process.argv.slice(2),cmd=args[0]||'help',json=args.includes('--json')
const print=(o:unknown)=>console.log(JSON.stringify(o,null,2))
const date=(n?:number)=>n?new Date(n).toLocaleString('zh-CN',{hour12:false}):'—'
function show(f:Facts){
  for(const [name,x] of Object.entries(f))
    console.log('  '+name.padEnd(14)+x.state.padEnd(10)+x.reason+(x.ms!=null?'  '+x.ms+'ms':''))
}
const help=`osg-watch 0.1.0 · OpenSurge Watchdog
  check [--json] [--codex-live]  单轮检查，真实调用须配置预算
  serve                          常驻巡检，前台运行
  status [--json]                服务、最近结果和下一次检查
  diagnose --dry-run             Pi AI 诊断，仅生成建议
  pause 30m | resume             暂停或恢复自动动作
  history                        最近事件
  stop | disable                 停止服务或同时取消登录自启`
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
    console.log(cmd==='stop'?'守护服务已停止。':'已停用守护服务及登录自启。')
    return
  }
  if(cmd==='pause'||cmd==='resume'){
    const m=/^(\d{1,4})(m|h)$/.exec(args[1]||'')
    const minutes=m?Number(m[1])*(m[2]==='h'?60:1):0
    if(cmd==='pause'&&(!minutes||minutes>1440))throw Error('use_pause_1m_to_24h')
    const until=cmd==='pause'?Date.now()+minutes*60000:0
    save('pause.json',{until})
    console.log(until?'自动动作已暂停至 '+date(until):'已恢复观察，宽限期 120 秒。')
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
      console.log('OpenSurge Watchdog · '+(!r.running?'未运行':!r.fresh?'等待巡检或结果已过期':'运行中')+
        ' · '+r.mode+' · Pi AI '+r.model+' · Codex 每日上限 '+r.liveDailyLimit)
      if(r.pausedUntil>Date.now())console.log('暂停自动动作至 '+date(r.pausedUntil))
      const s=r.state
      if(!s)return
      if(!r.fresh)console.log('以下为历史记录，不代表当前健康状态。')
      for(const k of ['base','openai','live'] as Kind[]){
        const sample=s.samples[k]
        if(!sample)continue
        const age=Date.now()-sample.at
        const stale=!r.running||age<0||age>2*c[(k+'Seconds') as 'baseSeconds'|'openaiSeconds'|'liveSeconds']*1000
        console.log('\n'+k+' · '+date(sample.at)+(stale?' · 已过期':'')+(r.running?' · 下次 '+date(s.next[k]):''))
        show(sample.facts)
      }
      if(!s.samples.live)console.log('\nCodex 推理尚未验证。')
      if(s.pending)console.log('有待确认的修复操作，请检查 history。')
      return
    }
    case 'check':case 'diagnose':{
      if(cmd==='diagnose'&&!args.includes('--dry-run'))throw Error('dry_run_required')
      const [g,a]=await Promise.all([base(c),openai(c)])
      const facts:Facts={...g.facts,...a}
      if(cmd==='diagnose'){print(await diagnose(c,facts));return}
      if(args.includes('--codex-live'))facts.live=await live(c)
      const categories=[category('base',facts),category('openai',facts)]
      if(facts.live)categories.push(category('live',facts))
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
