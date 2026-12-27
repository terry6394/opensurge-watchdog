// A single structured decision. No filesystem tools, shell or chat session.
import { createModels, createProvider, envApiKeyAuth } from '@earendil-works/pi-ai'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { readFileSync } from 'node:fs'

async function main() {
  const {provider,model,localPort,key,report,thinking=false,available=[],turn=1}=JSON.parse(readFileSync(0,'utf8'))
  const models=createModels()
  if(provider==='deepseek'){
    models.setProvider(deepseekProvider())
  }else if(provider==='local'){
    const baseUrl='http://127.0.0.1:'+localPort+'/v1'
    models.setProvider(createProvider({
      id:'local', baseUrl, auth:{apiKey:envApiKeyAuth('local',[])},api:openAICompletionsApi(),
      models:[{id:model,name:model,api:'openai-completions',provider:'local',baseUrl,
        reasoning:false,input:['text'],contextWindow:4096,maxTokens:512,
        cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
        compat:{supportsStore:false,supportsDeveloperRole:false,maxTokensField:'max_tokens'}}]
    }))
  }else throw Error()
  const selected=models.getModel(provider,model)
  if(!selected) throw Error()
  const deep=thinking&&provider==='deepseek'
  const instructions=available.length?
    ' You may instead choose one action from the following read-only tools. '+available.join(', ')+'. inspect_gateway checks processes, check_network retests domestic and foreign sites, check_openai checks endpoint reachability and login, compare_config compares local files and selection to the healthy backup, inspect_history checks prior incidents. Request one only if it can change your decision. Results will be merged into the next observation.':
    ' Make a final decision now. No further diagnostic tools.'
  const result=await models.completeSimple(selected,{
    systemPrompt:'Diagnose only the provided network checks. Return one JSON object with exactly three fields. basis: choose exactly one of desktop_absent, control_missing, gateway_down, engine_down, dns_failed, uplink_failed, routing_changed, external_failed, single_target, api_reachable, login_failed, insufficient, healthy, config_changed, recurring, repair_failed to summarize the main observation behind your recommendation. Use insufficient for missing evidence. No extra text. A missing desktop or controller is handled by an independent local supervisor. diagnosis: gateway_stopped, engine_unhealthy, upstream, dns, codex, target, route_changed, unknown. action: observe, recheck, start, restart_mihomo, restore_route. routing failed means the local selection differs from a previously verified working backup. Request restore_route only if routing, github and google failed together while uplink, gateway, engine, tun, dns and sync are ok. Request recheck for ambiguous transient faults. If uncertain use observe. Never propose restarting a working gateway for a Codex or single site failure. baseline or policy failed means changed configuration; request observe for manual review. recurrence failed means repeated episodes; previousRepair failed means unresolved after repair. Do not output private reasoning.'+instructions,
    messages:[{role:'user',content:JSON.stringify({turn,observations:report}),timestamp:Date.now()}]
  },{apiKey:key||'local',maxTokens:deep?3072:400,...(deep?{reasoning:'high'}:{}),signal:AbortSignal.timeout(deep?54000:24000)})
  if(result.stopReason==='error')throw Error()
  const text=result.content.filter(x=>x.type==='text').map(x=>x.text).join('')
  process.stdout.write(JSON.stringify(JSON.parse(text)))
}
main().catch(()=>{process.exitCode=1})
