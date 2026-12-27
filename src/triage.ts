import type {Facts,Kind} from './core.js'

export type Lane=Kind|'local'
export type Tier=1|2|3
export interface Case {
  since:number; code:string; level:Tier; why:string; good:number; occurrences:number
  rounds:number; failed:number; deep:boolean; waiting?:number; review?:boolean
}
export interface Triage {
  cases:Partial<Record<Lane,Case>>
  history:{at:number;lane:Lane;code:string}[]
  calls:number[]
  active?:{lane:Lane;level:Tier;since:number;turn:number;step:string;thinking:boolean}
}
export const empty=():Triage=>({cases:{},history:[],calls:[]})
export function current(t:Triage){
  return Object.entries(t.cases).sort(([,a],[,b])=>b.level-a.level||a.since-b.since)[0] as [Lane,Case]|undefined
}
function raise(i:Case,level:Tier,why:string){
  if(i.level<level){i.level=level;i.why=why;delete i.waiting;delete i.review}
}
// Distinct episodes, not repeated samples. Only probes completed after an
// assessment can count as a failed round. Keep each lane independent.
export function observe(t:Triage,lane:Lane,code:string,at:number,options:{
  critical?:boolean;failed?:boolean;pending?:boolean;startedAt?:number
}={}){
  t.history=t.history.filter(h=>at-h.at<3600000)
  let i=t.cases[lane]
  if(code==='healthy'){
    if(i&&++i.good>=2)delete t.cases[lane]
    return
  }
  if(!i||i.code!==code){
    t.history.push({at,lane,code})
    const occurrences=t.history.filter(h=>h.lane===lane&&h.code===code).length
    i=t.cases[lane]={since:at,code,level:lane==='local'?1:2,why:lane==='local'?'local_fault':'persistent',
      good:0,occurrences,rounds:0,failed:0,deep:false}
    if(occurrences>=3)raise(i,3,'repeated')
  }
  i.good=0
  if(options.critical)raise(i,3,'config_changed')
  if(options.failed)raise(i,2,'local_failed')
  if(i.level===3&&i.deep&&i.waiting!==undefined&&!options.pending&&(options.startedAt??at)>i.waiting){
    delete i.waiting;i.review=true
  }
  if(i.level===2&&i.waiting!==undefined&&!options.pending&&(options.startedAt??at)>i.waiting){
    delete i.waiting
    if(++i.failed>=2)raise(i,3,'two_unresolved')
  }
  return i
}
export function ready(i:Case){
  return !i.good&&!i.review&&!i.waiting&&(i.level===2?i.rounds<2:i.level===3&&!i.deep)
}
export function admit(t:Triage,now:number){
  t.calls=t.calls.filter(x=>now-x<3600000)
  if(t.calls.length>=12)return false
  t.calls.push(now)
  return true
}
export const tools=['inspect_gateway','compare_config','check_network','check_openai','inspect_history'] as const
export type Tool=typeof tools[number]
export interface Answer{action:string;diagnosis:string;basis?:string}
interface IO {
  valid:()=>boolean
  ask:(f:Facts,turn:number,available:readonly Tool[])=>Promise<Answer|undefined>
  inspect:(tool:Tool)=>Promise<Facts>
}
// The model selects a fixed tool name only. Neither parameters nor free text
// from the model are ever passed to a shell, URL or configuration interface.
export async function investigate(level:Tier,facts:Facts,io:IO){
  const report={...facts},used=new Set<Tool>()
  const inspect=async(tool:Tool)=>{
    if(!io.valid())return
    used.add(tool)
    Object.assign(report,await io.inspect(tool))
  }
  if(level===3){
    await inspect('inspect_history')
    await inspect('compare_config')
  }
  const limit=level===3?3:2
  for(let turn=1;turn<=limit&&io.valid();turn++){
    const available=turn===limit?[]:tools.filter(x=>!used.has(x))
    const a=await io.ask(report,turn,available)
    if(!a||!io.valid())return
    const tool=tools.find(x=>x===a.action)
    if(!tool)return a
    if(!available.includes(tool))return {diagnosis:'invalid_response',action:'observe'}
    await inspect(tool)
  }
}
