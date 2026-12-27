import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn,spawnSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'

test('isolated daemon locks, pause/resume, stop and history', {skip:process.platform!=='darwin',timeout:20000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'osg-test-'))
  const env={...process.env,OSG_WATCH_HOME:dir,HOME:dir}
  writeFileSync(join(dir,'config.json'),JSON.stringify({autoTriage:true,notify:false,codexPath:'/usr/bin/false',
    urls:Object.fromEntries(['openai','google','github','domestic','api'].map(k=>[k,'https://127.0.0.1:1/']))}))
  const cli=(...args)=>spawnSync(process.execPath,['dist/cli.js',...args],{encoding:'utf8',env,timeout:10000})
  const p=spawn(process.execPath,['dist/cli.js','serve'],{env})
  try{
    for(let i=0;i<50;i++){
      await delay(100)
      if(JSON.parse(cli('status','--json').stdout).fresh)break
    }
    assert.equal(JSON.parse(cli('status','--json').stdout).fresh,true)
    assert.deepEqual(JSON.parse(cli('status','--json').stdout).state.triage.cases,{})
    assert.match(cli('serve').stderr,/already_running/)
    assert.equal(cli('pause','30m').status,0)
    assert.ok(JSON.parse(readFileSync(join(dir,'pause.json'))).until>Date.now())
    assert.equal(cli('resume').status,0)
    assert.equal(cli('stop').status,0)
    assert.equal(JSON.parse(cli('status','--json').stdout).running,false)
    const audit=JSON.parse(cli('audit','--json').stdout)
    for(const event of ['probe','pause','resume','started','stopped'])assert.ok(audit.some(row=>row.event===event))
    assert.deepEqual(JSON.parse(cli('history','--json').stdout).map(x=>x.event),['started','stopped'])
  }finally{if(p.exitCode===null)p.kill();rmSync(dir,{recursive:true,force:true})}
})
test('CLI follows persistent panel language, flags override and JSON is stable',()=>{
  const dir=mkdtempSync(join(tmpdir(),'osg-locale-'))
  const cli=(...args)=>spawnSync(process.execPath,['dist/cli.js',...args],{encoding:'utf8',
    env:{...process.env,OSG_WATCH_HOME:dir,HOME:dir},timeout:5000})
  try{
    assert.match(cli('help').stdout,/foreground/)
    writeFileSync(join(dir,'panel.json'),'{"language":"zh"}')
    assert.match(cli('help').stdout,/常驻巡检/)
    assert.match(cli('help','--lang','en').stdout,/foreground/)
    if(process.platform==='darwin'){
      assert.match(cli('status').stdout,/未运行/)
      assert.doesNotMatch(cli('status','--lang','en').stdout,/[一-龥]/)
      assert.deepEqual(JSON.parse(cli('status','--json').stdout),JSON.parse(cli('status','--json','--lang','en').stdout))
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
})
