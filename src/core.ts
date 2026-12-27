// Pure scheduling and incident rules. All timestamps in milliseconds.
export type Result = 'ok'|'failed'|'unknown'|'degraded'|'disabled'
export type Fact = {state:Result, reason:string, ms?:number}
export const fact = (state:Result,reason:string,ms?:number):Fact => ({state,reason,ms})
export const ok = (reason='ready') => fact('ok',reason)
export const fail = (reason:string) => fact('failed',reason)
export const unknown = (reason:string) => fact('unknown',reason)
export type Facts = Record<string, Fact>
export type Kind = 'base'|'openai'|'live'
export type Action = 'start'|'restart_mihomo'|'open_app'|'start_control'|'start_helper'|'restore_route'
export const actions:Action[]=['start','restart_mihomo','open_app','start_control','start_helper','restore_route']
export const defaults = {
  baseSeconds:60, openaiSeconds:300, liveSeconds:3600, liveDailyLimit:0,
  autoTriage:false, maintainGateway:false, stopDelaySeconds:30, notify:true, actions:[] as Action[],
  ai:{provider:'off' as 'off'|'local'|'deepseek',model:'',localPort:11434,allowRemote:false},
  urls:{domestic:'https://www.baidu.com/',github:'https://github.com/',google:'https://www.google.com/generate_204',
    openai:'https://chatgpt.com/',api:'https://api.openai.com/v1/models'},
  codexPath:''
}
export type Config=typeof defaults
export function config(raw:Partial<Config>):Config {
  const c={...defaults,...raw,ai:{...defaults.ai,...raw.ai},urls:{...defaults.urls,...raw.urls}}
  const invalid=()=>{throw Error('invalid_config')}
  for(const [n,min,max] of [[c.stopDelaySeconds,10,600],[c.baseSeconds,15,600],[c.openaiSeconds,60,3600],[c.liveSeconds,600,86400],
    [c.liveDailyLimit,0,24],[c.ai.localPort,1,65535]])
    if(!Number.isInteger(n)||n<min||n>max) invalid()
  if(!Array.isArray(c.actions)||c.actions.some(x=>!actions.includes(x))
    ||typeof c.autoTriage!=='boolean'||typeof c.maintainGateway!=='boolean'||typeof c.notify!=='boolean'||typeof c.codexPath!=='string'||(c.codexPath&&!c.codexPath.startsWith('/'))
    ||!['off','local','deepseek'].includes(c.ai.provider)||typeof c.ai.allowRemote!=='boolean'
    ||(c.ai.provider!=='off'&&!/^[a-zA-Z0-9_.:/-]{1,120}$/.test(c.ai.model))
    ||(c.ai.provider==='deepseek'&&!c.ai.allowRemote)) invalid()
  for(const [key,value] of Object.entries(c.urls)){
    const u=new URL(value)
    if(!Object.hasOwn(defaults.urls,key)||u.protocol!=='https:'||u.username||u.password||u.search||u.hash) invalid()
  }
  return c
}

// A completed request, even an HTTP error, proves reachability only.
export function httpResult(status:number,expected:number,api=false):Fact {
  if(status===expected) return ok('http_'+status)
  if(status===401 && api) return ok('http_401_reachable_only')
  const reason=({401:'auth_required',403:'forbidden_or_challenge',429:'rate_limited'} as Record<number,string>)[status]
  if(reason) return fact('degraded',reason)
  return fail(status>=500?'server_error':'unexpected_http_'+status)
}
export function external(a:Fact,b:Fact):Fact{
  if(a.state==='ok'&&b.state==='ok') return ok('both_targets')
  if(a.state==='ok'||b.state==='ok') return fact('degraded','single_target')
  if(a.state==='unknown'||b.state==='unknown') return unknown('probe_inconclusive')
  return fail('both_targets_failed')
}
export function category(kind:Kind,f:Facts):string {
  if(kind==='live') return f.live.state==='ok'?'healthy':'codex_'+f.live.reason
  if(kind==='openai'){
    if(f.login.state!=='ok') return 'login_'+f.login.reason
    if(f.openai.state!=='ok') return 'chatgpt_'+f.openai.reason
    if(f.api.state!=='ok') return 'api_'+f.api.reason
    return 'healthy'
  }
  if(f.control.state==='ok'&&f.gateway.reason==='stopped')return 'gateway_stopped'
  if(f.uplink.state==='unknown'||f.external.state==='unknown') return 'probe_unknown'
  if(f.uplink.state==='failed'&&f.external.state==='failed') return 'upstream_or_dns'
  if(f.control.state!=='ok') return 'control_unavailable'
  if(f.gateway.reason==='stopped') return 'gateway_stopped'
  if(f.engine.state==='failed') return 'engine_unhealthy'
  if(f.dns.state==='failed') return 'dns_unhealthy'
  if(f.tun.state==='failed') return 'tun_unhealthy'
  if([f.gateway,f.engine,f.dns,f.tun,f.helper,f.controller,f.sync].some(v=>v.state!=='ok')) return 'gateway_review'
  if(f.external.state==='failed') return 'external_unavailable'
  if(f.external.state==='degraded') return 'partial_external'
  return f.uplink.state==='ok'?'healthy':'domestic_target_failed'
}
export interface Incident {code:string; count:number; good:number; opened:number; attempted?:boolean}
export function advance(prev:Incident|undefined,code:string,now:number,threshold=3){
  const r:Incident=prev?{...prev}:{code:'healthy',count:0,good:0,opened:0}
  let event:'open'|'resolved'|undefined
  if(code==='healthy'){
    r.count=0
    if(++r.good>=2||!r.opened){
      if(r.opened) event='resolved'
      return {item:{code,count:0,good:2,opened:0} as Incident,event}
    }
  }else{
    if(r.code!==code) Object.assign(r,{code,count:0,opened:0,attempted:false})
    r.good=0
    if(++r.count>=threshold&&!r.opened){r.opened=now;event='open'}
  }
  return {item:r,event}
}
export interface Guard {
  now:number; pauseUntil:number; graceUntil:number; baseline:boolean; idle:boolean
  unexpectedStop:boolean; engineFailed:boolean; uplink:boolean; down:boolean
  allowed:Action[]; attempts:number[]; pending:boolean
}
export function decide(i:Incident,g:Guard):'start'|'restart_mihomo'|undefined{
  if(!i.opened||i.good||i.attempted||g.pending||!g.baseline||!g.idle||!g.uplink||!g.down||
    g.now<Math.max(g.pauseUntil,g.graceUntil)||g.attempts.some(t=>g.now-t<900000)||
    g.attempts.filter(t=>g.now-t<3600000).length>=2) return
  if(i.code==='gateway_stopped'&&g.unexpectedStop&&g.allowed.includes('start')) return 'start'
  if(i.code==='engine_unhealthy'&&g.engineFailed&&g.allowed.includes('restart_mihomo')) return 'restart_mihomo'
}
export function nextDue(due:number,now:number,period:number){
  return due+Math.max(1,Math.floor((now-due)/period)+1)*period
}
export function interval(k:Kind,c:Config,i?:Incident){
  const normal=c[(k+'Seconds') as 'baseSeconds'|'openaiSeconds'|'liveSeconds']
  if(!i||i.code==='healthy') return normal*1000
  if(k==='live') return (i.count===1&&!i.opened?300:normal)*1000
  if(i.attempted&&!i.good&&i.count<6) return 5000
  if(i.good) return 15000
  return (!i.opened?10:normal)*1000
}
export function canSpend(times:number[],now:number,limit:number){
  return times.filter(t=>now-t<86400000).length<limit && !times.some(t=>now-t<60000)
}
export function interpretLive(stdout:string,stderr:string,exit:number):Fact{
  let answer='',completed=false
  for(const line of stdout.split('\n')){
    try{
      const e=JSON.parse(line)
      if(e.type==='turn.completed') completed=true
      if(e.type==='item.completed'&&e.item?.type==='agent_message') answer=e.item.text
      if(e.type==='item.completed'&&['command_execution','mcp_tool_call','file_change'].includes(e.item?.type)) return fail('unexpected_tool')
    }catch{}
  }
  if(exit===0&&completed&&answer.trim()==='OSG_OK') return ok('inference_verified')
  const error=stderr+' '+stdout
  if(/429|rate.limit|quota|usage limit/i.test(error)) return fail('rate_limited')
  if(/401|unauthorized|sign in|not logged|authentication/i.test(error)) return fail('auth')
  if(/403|forbidden/i.test(error)) return fail('forbidden')
  if(/timeout|timed out/i.test(error)) return fail('timeout')
  return fail('no_verified_answer')
}
