import type {Tool} from './triage.js'
import {join} from 'node:path'
import fs from 'node:fs'
import {type Config,type Facts} from './core.js'
import {data,project,run,audit} from './system.js'

export function advice(text:string,available:readonly Tool[]=[]){
  try{
    const o=JSON.parse(text)
    const basis=['desktop_absent','control_missing','gateway_down','engine_down','dns_failed','uplink_failed',
      'routing_changed','external_failed','single_target','api_reachable','login_failed','insufficient','healthy','config_changed','recurring','repair_failed']
    const hasBasis=Object.keys(o).length===3&&basis.includes(o.basis)
    if((Object.keys(o).length===2||hasBasis)&&['gateway_stopped','engine_unhealthy','upstream','dns','codex','target','route_changed','unknown'].includes(o.diagnosis)
      &&['observe','recheck','start','restart_mihomo','restore_route',...available].includes(o.action))
      return {diagnosis:String(o.diagnosis),action:String(o.action),...(hasBasis?{basis:String(o.basis)}:{})}
  }catch{}
  return {diagnosis:'invalid_response',action:'observe'}
}

export function summary(facts:Facts){
  const keys=['baseline','policy','recurrence','previousRepair','desktop','uplink','github','google','viaProxy','routing','external','helper','controller','control','gateway','engine','dns','tun','sync','api','openai','login','live']
  return Object.fromEntries(keys.filter(k=>facts[k]).map(k=>[k,{status:facts[k].state,ms:facts[k].ms}]))
}
export async function diagnose(c:Config,facts:Facts,kind='dry_run',level=2,turn=1,available:readonly Tool[]=[]){
  const {provider,allowRemote,localPort,model}=c.ai
  const skipped=(diagnosis:string)=>({diagnosis,action:'observe'})
  if(provider==='off')return skipped('not_configured')
  let key=''
  if(provider==='deepseek'){
    if(!allowRemote)return skipped('remote_disabled')
    const path=join(data,'deepseek.key')
    try{
      const s=fs.lstatSync(path)
      if(!s.isFile()||s.uid!==process.getuid!()||(s.mode&0o077))return skipped('unsafe_key_file')
      key=fs.readFileSync(path,'utf8').trim()
    }catch{}
    if(!key)return skipped('missing_key')
  }
  const start=Date.now()
  const thinking=level===3&&provider==='deepseek'
  audit('model_call',{kind,provider,level,turn,thinking})
  const r=await run(process.execPath,[join(project,'pi/worker.mjs')],thinking?58000:28000,
    JSON.stringify({provider,model,localPort,key,report:summary(facts),thinking,available,turn}),data,{HOME:data,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'})
  const answer=r.code?skipped(r.code===-2?'model_timeout':'model_unavailable'):advice(r.out,available)
  audit('model_return',{kind,provider,level,turn,thinking,ms:Date.now()-start,...answer})
  return answer
}
