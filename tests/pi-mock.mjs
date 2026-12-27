// Test preload. All requests stay in memory, including cloud provider tests.
globalThis.fetch=async (url,init)=>{
  if(process.env.ASSERT_THINKING){
    const req=JSON.parse(init.body)
    const deep=process.env.ASSERT_THINKING==='enabled'
    if(req.thinking?.type!==process.env.ASSERT_THINKING||deep&&req.reasoning_effort!=='high'||
      req.max_tokens!==(deep?3072:400))throw Error('wrong thinking mode')
  }
  if(!['http://127.0.0.1:11434/v1/chat/completions','https://api.deepseek.com/chat/completions'].includes(String(url)))throw Error('unexpected_url')
  const packet={id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,delta:{role:'assistant',content:'{"diagnosis":"unknown","action":"observe"}'},finish_reason:'stop'}]}
  return new Response('data: '+JSON.stringify(packet)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
}
