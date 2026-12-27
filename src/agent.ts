import {type Config,type Facts,ok,unknown,fail} from './core.js'
import {base,desktop,gateway,getRoute,openai} from './probes.js'
import {routeDigest,fingerprint,savedRoute} from './archive.js'
import type {Memory} from './guardian.js'
import type {Case,Tool} from './triage.js'

// Return only fixed states. No paths, names, hashes, log text or credentials.
export async function inspect(tool:Tool,c:Config,m:Memory,i:Case):Promise<Facts>{
  switch(tool){
    case 'inspect_gateway':return {...(await gateway()).facts,desktop:await desktop()}
    case 'check_network':return (await base(c)).facts
    case 'check_openai':return openai(c)
    case 'inspect_history':return {
      recurrence:i.occurrences>=3?fail('repeated'):ok(),
      previousRepair:i.failed||i.why==='local_failed'||(m.last&&m.last.at>=i.since&&
        ['unconfirmed','rolled_back','manual_review'].includes(m.last.result))?fail('unresolved'):unknown('no_failure_recorded')
    }
    case 'compare_config':{
      const b=m.healthy
      if(!b)return {baseline:unknown('no_backup')}
      const live=fingerprint()
      const report:Facts={baseline:b.config===live.config?ok():fail('config_changed'),
        policy:b.policy===live.policy?ok():fail('policy_changed')}
      if(b.route){
        const r=await getRoute().catch(()=>undefined)
        report.routing=!r||!savedRoute(b)?unknown('unavailable'):routeDigest(r)===b.route?ok():fail('route_changed')
      }
      return report
    }
  }
}
