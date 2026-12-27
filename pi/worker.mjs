// A single structured decision. No filesystem tools, shell or chat session.
import { createModels, createProvider, envApiKeyAuth } from '@earendil-works/pi-ai'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { readFileSync } from 'node:fs'

async function main() {
  const {provider,model,localPort,key,report}=JSON.parse(readFileSync(0,'utf8'))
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
  const result=await models.completeSimple(selected,{
    systemPrompt:'Diagnose only the provided network checks. Return one JSON object with exactly two fields. diagnosis: gateway_stopped, engine_unhealthy, upstream, dns, codex, target, unknown. action: observe, recheck, start, restart_mihomo. If uncertain use observe. Never propose restarting a working gateway for a Codex or single site failure.',
    messages:[{role:'user',content:JSON.stringify(report),timestamp:Date.now()}]
  },{apiKey:key||'local',maxTokens:400,signal:AbortSignal.timeout(24000)})
  if(result.stopReason==='error')throw Error()
  const text=result.content.filter(x=>x.type==='text').map(x=>x.text).join('')
  process.stdout.write(JSON.stringify(JSON.parse(text)))
}
main().catch(()=>{process.exitCode=1})
