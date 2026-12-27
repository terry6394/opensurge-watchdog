import {nextDue} from './core.js'
export class Schedule {
  due=new Map<string,number>()
  busy=new Set<string>()
  private previous?:{wall:number,mono:number}
  constructor(private periods:Record<string,number>){
    for(const k in periods)this.due.set(k,0)
  }
  step(mono:number,wall:number){
    const p=this.previous
    const gap=!!p && (Math.abs((wall-p.wall)-(mono-p.mono))>30000||mono-p.mono>120000)
    this.previous={wall,mono}
    const tasks:string[]=[]
    for(const [k,when] of this.due){
      if(!gap&&when>mono)continue
      const every=this.periods[k]
      this.due.set(k,gap||!when?mono+every:nextDue(when,mono,every))
      if(!this.busy.has(k)){this.busy.add(k);tasks.push(k)}
    }
    return {tasks,gap}
  }
  finish(k:string,period:number,mono:number){
    this.busy.delete(k)
    if(this.periods[k]!==period){this.periods[k]=period;this.due.set(k,mono+period)}
  }
  early(k:string,when:number){if(this.due.has(k))this.due.set(k,Math.min(when,this.due.get(k)!))}
}
