import {randomUUID} from 'node:crypto'
// Keep the local recovery loop independent of DNS, WAN probes and the model.
import {join} from 'node:path'
import {type Action,type Config,type Facts,type Fact} from './core.js'
import {type Detail,gateway,desktop,revive,requestRepair,getRoute,setRoute} from './probes.js'
import {type Backup,snapshot,routeDigest,savedRoute} from './archive.js'
import {data,read,save,log,notify,audit} from './system.js'

export type LocalAction=Exclude<Action,'restore_route'>
type Waiting={since:number;count:number}
type Pending={at:number;action:Action;before:Backup;target?:string}
export interface Memory {
  since:Partial<Record<Action,Waiting>>
  attempts:{at:number;action:Action}[]
  pending?:Pending
  prompt?:{id:string;action:LocalAction;since:number;until:number;approved?:boolean}
  followUntil?:number
  healthy?:Backup
  last?:{at:number;action:Action;result:string}
  block?:string
  local?:{at:number;gateway:string;app:string;control:string;helper:string;engine:string;idle:boolean}
}
type Local=Detail & {app:Fact}
export function needed(g:Local,c:Config):LocalAction|undefined{
  // A normal Quit unloads the control job. Opening the verified desktop is
  // the bootstrap step and must never depend on that job being available.
  if(g.app.reason==='absent'&&c.actions.includes('open_app'))return 'open_app'
  if(g.facts.helper.reason==='inactive'&&c.actions.includes('start_helper'))return 'start_helper'
  if(g.facts.controller.reason==='inactive'&&c.actions.includes('start_control'))return 'start_control'
  if(g.facts.control.state==='ok'&&g.facts.gateway.reason==='stopped'&&c.actions.includes('start')
      &&(c.maintainGateway||g.unexpectedStop))return 'start'
  if(g.engineFailed&&c.actions.includes('restart_mihomo'))return 'restart_mihomo'
}
export function reason(action:LocalAction,g:Local,c:Config,m:Memory,now:number){
  if(!g.hash||!m.healthy||m.healthy.config!==g.hash)return 'no_matching_backup'
  if(action==='start'||action==='restart_mihomo'){
    if(g.facts.control.state!=='ok')return 'unverified_control'
    if(!g.idle||g.facts.sync.state!=='ok')return 'busy_or_recovery'
  }
  const w=m.since[action]
  const prompt=m.prompt
  const follow=action==='start'&&now<(m.followUntil||0)
  if(!w||(!follow&&!(prompt?.action===action&&(prompt.approved||now>=prompt.until))&&
    (w.count<2||now-w.since<c.stopDelaySeconds*1000)))return 'confirming'
  return throttle(m,action,now)
}
export function throttle(m:Memory,a:Action,now:number){
  if(m.pending)return 'pending_verification'
  const recent=m.attempts.filter(x=>now-x.at<3600000)
  const same=recent.filter(x=>x.action===a)
  const cooldown=a==='start'||a==='open_app'?60000:900000
  if(same.some(x=>now-x.at<cooldown))return 'cooldown'
  if(same.length>=3||recent.length>=6)return 'hourly_limit'
}
export function restored(a:Action,g:Local){
  if(a==='open_app')return g.app.state==='ok'
  if(a==='start_helper')return g.facts.helper.state==='ok'
  if(a==='start_control')return g.facts.controller.state==='ok'&&g.facts.control.state==='ok'
  return ['control','gateway','engine','tun','dns'].every(k=>g.facts[k]?.state==='ok')
}
export function samePolicy(b:Backup|undefined,current:Backup){
  return !!b&&b.config===current.config&&b.policy===current.policy
}
export function mayRestoreRoute(f:Facts,previous:Backup|undefined,current:Backup){
  if(!previous?.route||!current.route||previous.route===current.route||!samePolicy(previous,current))return false
  return ['control','helper','controller','gateway','engine','tun','dns','sync','uplink','route','physical'].every(k=>f[k]?.state==='ok')
    &&['github','google','external'].every(k=>f[k]?.state==='failed')
}
const local=async()=>({...await gateway(),app:await desktop()})
export const defaultsIO={local,getRoute,setRoute,snapshot,savedRoute,requestRepair,revive,log,audit,
  persist:(m:Memory)=>save('guardian.json',m),notify,now:Date.now}
type IO=typeof defaultsIO
export const memoryPath=join(data,'guardian.json')
export function memory():Memory{return read<Memory>(memoryPath,{since:{},attempts:[]})}
export class Guardian {
  private busy=false
  private lastBackup=-Infinity
  constructor(public c:Config,public m:Memory,private enabled:(a:Action)=>boolean,
      private verify:()=>void,private io:IO=defaultsIO){this.reset()}
  reset(){this.m.since={};delete this.m.prompt;delete this.m.followUntil}
  approve(id:string){
    const q=this.m.prompt
    if(!q||id!==q.id||q.approved||this.io.now()>=q.until||!this.enabled(q.action))return false
    this.io.audit('recovery_approved',{action:q.action})
    q.approved=true
    this.persist()
    return true
  }
  private persist(){this.io.persist(this.m)}
  private record(action:Action,result:string){
    this.m.last={at:this.io.now(),action,result}
    this.io.log('guardian_'+result,{action})
    this.persist()
  }
  private begin(action:Action,before:Backup,target?:string){
    const at=this.io.now()
    this.m.pending={at,action,before,target}
    this.m.attempts=this.m.attempts.filter(x=>at-x.at<3600000).concat({at,action})
    this.reset()
    delete this.m.block
    this.persist()
    this.io.log('pre_action_backup',{action,id:before.id.slice(0,12)})
    this.record(action,'attempt')
  }
  private end(action:Action,result:string){
    delete this.m.pending
    this.record(action,result)
    this.io.notify(this.c,'Watchdog · '+action+' · '+result)
    this.verify()
  }
  private block(r:string){
    if(this.m.block!==r){this.m.block=r;this.io.log('guardian_wait',{reason:r})}
    this.persist()
  }
  async poll(){
    if(this.busy)return
    this.busy=true
    try{
      const g=await this.io.local()
      const now=this.io.now()
      this.m.local={at:now,gateway:g.facts.gateway.reason,app:g.app.reason,control:g.facts.controller.reason,
        helper:g.facts.helper.reason,engine:g.facts.engine.reason,idle:g.idle}
      const a=needed(g,this.c)
      this.io.audit('probe',{kind:'local',gateway:g.facts.gateway.reason,engine:g.facts.engine.reason,
        desktop:g.app.reason,control:g.facts.controller.reason,helper:g.facts.helper.reason,api:g.facts.control.reason,idle:g.idle,needed:a||'none'})
      const p=this.m.pending
      if(p){
        if(p.action==='restore_route'){
          if(now-p.at>180000)this.end(p.action,'manual_review')
          return
        }
        if(restored(p.action,g)){
          this.end(p.action,'verified')
          // Allow the stopped gateway to follow this boot without prompting twice.
          // Never start it without fresh, verified local state and a backup.
          if(p.action==='open_app'&&g.facts.gateway.state!=='ok')this.m.followUntil=now+60000
          if(a===p.action)return
        }else{
          if(now-p.at>=90000)this.end(p.action,'unconfirmed')
          return
        }
      }
      if(this.m.followUntil&&(now>=this.m.followUntil||g.facts.gateway.state==='ok'))delete this.m.followUntil
      if(!a||!this.enabled(a)){
        if(this.m.block!=='baseline_review'&&(this.m.block||Object.keys(this.m.since).length)){
          this.reset();delete this.m.block;this.persist()
        }
        return
      }
      if((a==='open_app'||a==='start')&&!(a==='start'&&this.m.followUntil)){
        const q=this.m.prompt
        if(!q){
          this.m.prompt={id:randomUUID(),action:a,since:now,until:now+this.c.stopDelaySeconds*1000}
          this.io.log('recovery_prompt',{action:a,seconds:this.c.stopDelaySeconds})
        }else if(q.action!==a){
          q.action=a
          this.io.audit('recovery_step',{action:a})
        }
      }else delete this.m.prompt
      const w=this.m.since[a]||{since:now,count:0}
      this.m.since={[a]:{since:w.since,count:w.count+1}}
      const why=reason(a,g,this.c,this.m,now)
      if(why){this.block(why);return}
      const fresh=await this.io.local()
      if(needed(fresh,this.c)!==a||!this.enabled(a)||reason(a,fresh,this.c,this.m,this.io.now())){
        this.reset();this.block('condition_changed');return
      }
      const route=fresh.facts.control.state==='ok'?await this.io.getRoute().catch(()=>undefined):undefined
      const before=this.io.snapshot(route)
      if(!samePolicy(this.m.healthy,before)){this.block('policy_changed');return}
      if(!this.enabled(a)||reason(a,fresh,this.c,this.m,this.io.now()))return
      this.begin(a,before)
      try{
        if(a==='start'||a==='restart_mihomo')await this.io.requestRepair(a)
        else await this.io.revive(a,()=>this.enabled(a))
        this.record(a,'submitted')
      }catch{this.record(a,'result_unknown')}
      this.verify()
    }catch{this.block('local_check_or_backup_error')}
    finally{this.busy=false;this.persist()}
  }
  // Only remember a routing selection when a complete healthy sample proves it works.
  async observe(g:Detail,healthy:boolean){
    if(this.busy){if(!this.m.healthy||this.m.pending)this.verify();return}
    this.busy=true
    try{
      const p=this.m.pending,now=this.io.now()
      if(p?.action==='restore_route'){
        if(!g.idle||!this.enabled('restore_route')){this.verify();return}
        const actual=await this.io.getRoute()
        if(!actual||routeDigest(actual)!==p.target){this.end(p.action,'manual_review');return}
        if(healthy&&samePolicy(p.before,this.io.snapshot(actual))){this.end(p.action,'verified');return}
        if(now-p.at<45000){this.verify();return}
        const old=this.io.savedRoute(p.before)
        if(!old||!samePolicy(p.before,this.io.snapshot(actual))||!this.enabled('restore_route')){
          this.end(p.action,'manual_review');return
        }
        this.io.log('route_rollback',{action:p.action})
        await this.io.setRoute(old)
        const back=await this.io.getRoute()
        this.end(p.action,back&&routeDigest(back)===p.before.route?'rolled_back':'manual_review')
        return
      }
      if(p||!healthy||!g.idle||!this.c.actions.length||now-this.lastBackup<300000)return
      const r=await this.io.getRoute().catch(()=>undefined)
      const next=this.io.snapshot(r)
      if(next.config!==g.hash)return
      if(this.m.healthy&&!samePolicy(this.m.healthy,next)){
        this.block('baseline_review');return
      }
      if(!r&&this.m.healthy?.route)return
      if(next.id!==this.m.healthy?.id){
        this.m.healthy=next;this.persist()
        this.io.log('healthy_backup',{id:next.id.slice(0,12),routing:!!r})
      }
      if(this.m.block==='baseline_review')delete this.m.block
      this.lastBackup=now
    }catch{this.block('snapshot_or_rollback_error')}
    finally{this.busy=false}
  }
  async restoreRoute(probe:()=>Promise<Detail>){
    const a='restore_route'
    if(this.busy||!this.enabled(a)||!this.m.healthy?.route||throttle(this.m,a,this.io.now()))return false
    this.busy=true
    try{
      const g=await probe()
      if(!g.idle||g.hash!==this.m.healthy.config)return false
      const route=await this.io.getRoute()
      if(!route)return false
      const before=this.io.snapshot(route)
      if(!mayRestoreRoute(g.facts,this.m.healthy,before))return false
      const good=this.io.savedRoute(this.m.healthy)
      // Never switch a Mac to a direct or rejecting policy automatically.
      if(!good||good.mode==='direct'||/^(DIRECT|REJECT|REJECT-DROP)$/i.test(good.selected||''))return false
      if(!this.enabled(a))return false
      this.begin(a,before,routeDigest(good))
      try{await this.io.setRoute(good);this.record(a,'submitted')}
      catch{this.record(a,'result_unknown')}
      this.verify()
      return true
    }catch{this.block('route_check_error');return false}
    finally{this.busy=false}
  }
}
