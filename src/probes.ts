import fs from 'node:fs'
import path from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import http from 'node:http'
import {type Config,type Facts,type Fact,type Action,unknown,ok,fail,external,httpResult,interpretLive,fact} from './core.js'
import {home,run,read,env,data,reserve} from './system.js'

const root='/Library/Application Support/OpenSurge',user=home+root
const hash=(file:string)=>createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const local=(file:string)=>read<any>(file,{})
export const gatewayConfig=()=>hash(root+'/config.yaml')
export function baseline(){
  const text=fs.readFileSync(root+'/config.yaml','utf8')
  const field=(section:string,key:string)=>text.split(new RegExp('^'+section+':\\s*$','m'))[1]
    ?.split(/\n[^ \t\n#]/)[0]?.match(new RegExp('^  '+key+': +["\']?([\\w-]+)["\']? *$','m'))?.[1]
  const supported=field('gateway','mode')==='same_lan'&&field('dhcp','enabled')==='false'
    && field('transparent','mode')==='tun' && field('local_system_dns','enabled')==='true'
  const port=Number(field('mihomo','mixed_port'))
  return {supported,port:Number.isInteger(port)&&port>0&&port<=65535?port:0,hash:gatewayConfig()}
}
let cached=''
async function control(action?:Action):Promise<any>{
  const ep=local(user+'/control-endpoint.json')
  const u=new URL(ep.url)
  if(u.hostname!=='127.0.0.1'||u.protocol!=='http:'||!u.port||!Number.isSafeInteger(ep.pid)||ep.pid<=1)
    throw Error('invalid_endpoint')
  const exe=user+'/bin/opensurge-control',systemExe=root+'/share/opensurge-control'
  const stat=fs.statSync(systemExe)
  if(stat.uid!==0||(stat.mode&0o022))throw Error('unsafe_binary')
  const current=fs.statSync(exe)
  const signature=[ep.pid,current.ino,current.ctimeMs,stat.ino,stat.ctimeMs].join('-')
  if(cached!==signature||action){
    const files=await run('/usr/sbin/lsof',['-nP','-a','-p',String(ep.pid),'-d','txt','-Fn'])
    if(files.code||!files.out.split('\n').includes('n'+exe)||hash(exe)!==hash(systemExe))throw Error('unverified_control')
    cached=signature
  }
  const s=await run('/usr/sbin/lsof',['-nP','-a','-p',String(ep.pid),'-iTCP@127.0.0.1:'+u.port,'-sTCP:LISTEN','-Fp'])
  if(s.code||!s.out.split('\n').includes('p'+ep.pid))throw Error('unverified_listener')
  const headers:Record<string,string>={Authorization:'Bearer '+fs.readFileSync(user+'/control-token','utf8').trim(),'Content-Type':'application/json'}
  if(action)headers['Idempotency-Key']=randomUUID()
  const endpoint=action==='start'?'gateway/start':action==='restart_mihomo'?'gateway/restart-mihomo':'overview'
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:u.port,path:'/api/v1/'+endpoint,agent:false,
      method:action?'POST':'GET',headers,signal:AbortSignal.timeout(7500)},res=>{
      let body=''
      res.setEncoding('utf8')
      res.on('error',reject)
      res.on('data',x=>{body+=x;if(body.length>2_000_000)req.destroy(Error('oversize'))})
      res.on('end',()=>{
        if(!res.statusCode||res.statusCode<200||res.statusCode>=300)return reject(Error('control_http'))
        try{resolve(JSON.parse(body||'{}'))}catch{reject(Error('control_json'))}
      })
    })
    req.on('error',reject);req.end()
  })
}
export const requestRepair=async(a:Action)=>{await control(a)}
export interface Detail {facts:Facts; hash:string; idle:boolean; unexpectedStop:boolean; engineFailed:boolean; port:number}
export function lifecycle(o:any,recovery:any,ops:any[],supported:boolean){
  const sorted=[...ops].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
  const last=sorted.find(x=>['stop','start','reload','restart-mihomo'].includes(x.kind))
  const idle=!!(supported&&recovery.required===false&&recovery.stage==='idle'&&!o.status_error
    &&o.status?.runtime_state!=='interrupted'&&!ops.some(x=>!['failed','succeeded','cancelled','canceled'].includes(x.state))
    &&!['starting','restarting','recovering','running','pending'].includes(o.mihomo_recovery?.state))
  // Only an explicit fault and a prior start qualify. A stopped gateway alone is never enough.
  const unexpectedStop=idle&&last?.kind==='start'&&last?.state==='succeeded'
    &&o.status?.gateway==='stopped'&&o.status?.runtime_state==='failed'
  const engineFailed=idle&&o.status?.gateway==='degraded'&&o.mihomo_recovery?.state==='failed'
    &&/^(stopped|failed|not running|missing)/i.test(o.status?.mihomo||'')&&last?.kind!=='stop'
  return {idle,unexpectedStop:!!unexpectedStop,engineFailed:!!engineFailed}
}
async function job(label:string){
  const r=await run('/bin/launchctl',['print',label])
  return r.code?unknown('launchctl_unavailable'):/^\s*state = running/m.test(r.out)?ok('running'):fail('inactive')
}
export async function gateway():Promise<Detail>{
  const jobs=Promise.all([job('system/com.opensurge.helper'),job('gui/'+process.getuid!()+'/com.opensurge.control')])
  const facts:Facts=Object.fromEntries(['gateway','engine','dns','tun','sync','control'].map(k=>[k,unknown('control_unverified')]))
  let hash='',port=0,guards={idle:false,unexpectedStop:false,engineFailed:false}
  try{
    const b=baseline()
    hash=b.hash;port=b.port
    const o=await control(),s=o.status
    if(!s||typeof s.gateway!=='string')throw Error('missing_status')
    facts.control=ok('verified')
    facts.gateway=s.gateway==='running'?ok('running'):s.gateway==='stopped'?fail('stopped'):fail('not_ready')
    facts.engine=typeof s.mihomo!=='string'?unknown('missing_status'):s.mihomo.startsWith('running')?ok('running'):fail('engine_down')
    facts.tun=!s.tun?unknown('missing_status'):/^(ready|running|active|utun)/i.test(s.tun)&&!s.tun_error?ok('ready'):fail('tun_not_ready')
    const st=local(root+'/runtime/state.json')
    facts.dns=st.local_system_dns?.owned===true&&(!s.dnsmasq||s.dnsmasq.startsWith('running'))?ok('dns_owned'):fail('dns_unverified')
    const mismatch=(o.desired_digest&&o.applied_digest&&o.desired_digest!==o.applied_digest)
      ||(o.desired_profile_digest&&o.applied_profile_digest&&o.desired_profile_digest!==o.applied_profile_digest)
    facts.sync=!b.supported?unknown('unsupported_mode'):mismatch?fact('degraded','pending_changes'):ok('no_mismatch')
    const ops=fs.readdirSync(user+'/operations').filter(n=>n.endsWith('.json')).map(n=>local(user+'/operations/'+n))
    guards=lifecycle(o,local(user+'/recovery.json'),ops,b.supported&&!mismatch)
  }catch{ /* Never report a missing privilege or incompatible API as a stopped gateway. */ }
  ;[facts.helper,facts.controller]=await jobs
  if(facts.helper.state!=='ok'||facts.controller.state!=='ok')guards.idle=false
  return {facts,hash,port,...guards}
}
export async function probe(url:string,expected=200,proxyPort=0,api=false):Promise<Fact>{
  const start=performance.now()
  const args=['-q','-sS','--head','--proto','=https','--connect-timeout','4','--max-time','7','-o','/dev/null','-w','%{http_code}']
  if(expected===204)args.splice(args.indexOf('--head'),1)
  if(proxyPort)args.push('--proxy','http://127.0.0.1:'+proxyPort)
  else args.push('--noproxy','*')
  const r=await run('/usr/bin/curl',[...args,url],8500)
  const reason:Record<number,string>={6:'dns',7:'connection',28:'timeout',35:'tls',60:'certificate'}
  const result=r.code===0?httpResult(Number(r.out),expected,api):
    r.code===-1||/operation not permitted|permission denied/i.test(r.err)?unknown('probe_denied'):fail(reason[r.code]||'transport')
  return {...result,ms:Math.round(performance.now()-start)}
}
export async function base(c:Config){
  const [g,uplink,github,google,route,sc]=await Promise.all([gateway(),probe(c.urls.domestic),probe(c.urls.github),
    probe(c.urls.google,204),run('/sbin/route',['-n','get','default']),run('/usr/sbin/scutil',['--nwi'])])
  const iface=route.out.match(/interface:\s*(\w+)/)?.[1]
  const physical=Array.from(sc.out.matchAll(/^\s*(en\d+)\s*:/gm),m=>m[1])
  const network=iface?createHash('sha256').update(iface+physical.join(',')+(route.out.match(/gateway:\s*(\S+)/)?.[1]||'')).digest('hex'):''
  const facts:Facts={...g.facts,uplink,github,google,external:external(github,google),
    route:iface?ok('default_route'):unknown('route_unverified'),physical:physical.length?ok('link_present'):unknown('link_unverified')}
  if(facts.external.state!=='ok'&&facts.control.state==='ok'&&g.port)facts.viaProxy=await probe(c.urls.github,200,g.port)
  if(!network||!physical.length)g.idle=false
  if(!network&&!physical.length&&facts.control.state==='unknown'&&uplink.state==='failed'&&facts.external.state==='failed'){
    facts.uplink=unknown('environment_unverified')
    facts.external=unknown('environment_unverified')
  }
  return {...g,facts,network}
}
function codex(c:Config){
  const bin=c.codexPath||env.PATH.split(':').map(p=>path.join(p,'codex')).find(p=>fs.existsSync(p))
  return bin||'codex'
}
export async function openai(c:Config):Promise<Facts>{
  const [openai,api,login]=await Promise.all([probe(c.urls.openai),probe(c.urls.api,401,0,true),run(codex(c),['login','status'],9000)])
  const text=login.out+login.err
  return {openai,api,login:login.code===0&&/logged in/i.test(text)?ok('logged_in'):/not logged in/i.test(text)?fail('signed_out'):unknown('cli_unavailable')}
}
export async function live(c:Config):Promise<Fact>{
  if(c.liveDailyLimit===0)return fact('disabled','budget_disabled')
  if(!reserve(c.liveDailyLimit))return unknown('budget_exhausted')
  const dir=fs.mkdtempSync(path.join(data,'probe-'))
  try{
    const result=await run(codex(c),['exec','--ignore-user-config','--sandbox','read-only','--skip-git-repo-check',
      '--ephemeral','--json','Do not use tools. Reply only OSG_OK.'],55000,'',dir)
    if(result.code<0)return result.code===-2?fail('timeout'):unknown('cli_unavailable')
    return interpretLive(result.out,result.err,result.code)
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
