import {join} from 'node:path'
import fs from 'node:fs'
import {type Config,type Facts} from './core.js'
import {data,project,run} from './system.js'

export function advice(text:string){
  try{
    const o=JSON.parse(text)
    if(Object.keys(o).length===2&&['gateway_stopped','engine_unhealthy','upstream','dns','codex','target','unknown'].includes(o.diagnosis)
      &&['observe','recheck','start','restart_mihomo'].includes(o.action))
      return {diagnosis:String(o.diagnosis),action:String(o.action)}
  }catch{}
  return {diagnosis:'invalid_response',action:'observe'}
}

export function summary(facts:Facts){
  const keys=['uplink','github','google','viaProxy','external','helper','controller','control','gateway','engine','dns','tun','sync','api','openai','login','live']
  return Object.fromEntries(keys.filter(k=>facts[k]).map(k=>[k,{status:facts[k].state,ms:facts[k].ms}]))
}
export async function diagnose(c:Config,facts:Facts){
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
  const r=await run(process.execPath,[join(project,'pi/worker.mjs')],28000,
    JSON.stringify({provider,model,localPort,key,report:summary(facts)}),data,{HOME:data,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'})
  return r.code?skipped(r.code===-2?'model_timeout':'model_unavailable'):advice(r.out)
}
