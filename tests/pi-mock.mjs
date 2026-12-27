// Test preload. All requests stay in memory, including cloud provider tests.
globalThis.fetch=async url=>{
  if(!['http://127.0.0.1:11434/v1/chat/completions','https://api.deepseek.com/chat/completions'].includes(String(url)))throw Error('unexpected_url')
  const packet={id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,delta:{role:'assistant',content:'{"diagnosis":"unknown","action":"observe"}'},finish_reason:'stop'}]}
  return new Response('data: '+JSON.stringify(packet)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
}
