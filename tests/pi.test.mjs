import {test} from 'node:test'
import {existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
for(const [provider,model] of [['local','test'],['deepseek','deepseek-flash']]){
  test('mock '+provider+' completion',{skip:!existsSync('pi/node_modules/@earendil-works/pi-ai')},()=>{
    const r=spawnSync(process.execPath,['--import','./tests/pi-mock.mjs','pi/worker.mjs'],{
      encoding:'utf8',timeout:5000,input:JSON.stringify({provider,model,key:'test',localPort:11434,report:{}})})
    assert.equal(r.status,0)
    assert.deepEqual(JSON.parse(r.stdout),{diagnosis:'unknown',action:'observe'})
  })
}
