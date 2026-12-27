import fs from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {config,canSpend,type Config} from './core.js'

export const home=homedir(), project=dirname(dirname(fileURLToPath(import.meta.url)))
export const data=process.env.OSG_WATCH_HOME||join(home,'Library/Application Support/OSGWatch')
export const settings=join(data,'config.json')
export function init(){
  process.umask(0o077)
  fs.mkdirSync(data,{recursive:true,mode:0o700})
  const info=fs.lstatSync(data)
  if(!info.isDirectory()||info.uid!==process.getuid!()||(info.mode&0o077)) throw Error('unsafe_data_permissions')
}
export function read<T>(file:string,otherwise:T):T{
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch(e:any){if(e.code==='ENOENT') return otherwise;throw Error('invalid_local_file')}
}
export function load():Config{return config(read(settings,{}))}
export function save(name:string,value:unknown){
  const path=join(data,name),temp=path+'.'+randomUUID()
  fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx',flush:true})
  fs.renameSync(temp,path)
}
export function acquire(name:string){
  // macOS lockf holds a BSD lock on the inherited descriptor, released on exit.
  const fd=fs.openSync(join(data,name+'.lock'),'a',0o600)
  const p=spawnSync('/usr/bin/lockf',['-st','0','3'],{stdio:['ignore','ignore','ignore',fd]})
  if(p.status===0) return ()=>fs.closeSync(fd)
  fs.closeSync(fd)
  if(p.status!==75) throw Error('lock_unavailable')
}
export function reserve(limit:number){
  const release=acquire('budget')
  if(!release) return false
  try{
    const now=Date.now(), times=read<number[]>(join(data,'budget.json'),[])
    if(!canSpend(times,now,limit)) return false
    save('budget.json',[...times.filter(t=>now-t<86400000),now])
    return true
  }finally{release()}
}
export const env={PATH:dirname(process.execPath)+':'+home+'/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
  HOME:home,LANG:'en_US.UTF-8',USER:process.env.USER||'',TMPDIR:process.env.TMPDIR||'/tmp'}
export interface Output {code:number;out:string;err:string}
export function run(bin:string,args:string[],timeout=5000,input='',cwd=data,vars:NodeJS.ProcessEnv=env):Promise<Output>{
  return new Promise(resolve=>{
    const p=spawn(bin,args,{cwd,env:vars,stdio:'pipe',detached:true})
    let out='',err='',aborted=false
    const abort=()=>{aborted=true;if(p.pid)try{process.kill(-p.pid,'SIGKILL')}catch{}}
    const timer=setTimeout(abort,timeout)
    p.stdout.on('data',b=>{out+=b;if(out.length>512000)abort()})
    p.stderr.on('data',b=>{err+=b;if(err.length>48000)abort()})
    p.stdin.on('error',()=>{});p.stdin.end(input)
    p.on('error',()=>{clearTimeout(timer);resolve({code:-1,out:'',err:''})})
    p.on('close',code=>{clearTimeout(timer);resolve({code:aborted?-2:(code??-1),out,err})})
  })
}
export const historyPath=join(data,'history.json')
export function log(event:string,fields:Record<string,unknown>={}){
  const at=Date.now()
  audit(event,fields)
  const lines=read<{at:number}[]>(historyPath,[]).filter(x=>at-x.at<14*86400000)
  save('history.json',[...lines.slice(-499),{at,event,...fields}])
}
export function notify(c:Config,message:string){
  if(!c.notify) return
  const binary=join(data,'OSGWatch.app/Contents/MacOS/OSGWatch')
  if(!fs.existsSync(binary)){log('notification_unavailable');return}
  void run(binary,[message],8000).then(x=>{if(x.code!==0)log('notification_unavailable')})
}

// One line per observation or decision. Never pass raw process output, control
// responses, provider messages, subscription names, or identifiers to this API.
export function audit(event:string,fields:Record<string,unknown>={}){
  const day=new Date().toISOString().slice(0,10)
  const folder=join(data,'audit')
  fs.mkdirSync(folder,{recursive:true,mode:0o700})
  const d=fs.lstatSync(folder)
  if(!d.isDirectory()||d.uid!==process.getuid!()||d.mode&0o077)throw Error('unsafe_audit_dir')
  const fd=fs.openSync(join(folder,day+'.jsonl'),fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600)
  try{
    const meta=fs.fstatSync(fd)
    if(!meta.isFile()||meta.uid!==process.getuid!()||meta.mode&0o077)throw Error('unsafe_audit')
    fs.writeSync(fd,JSON.stringify({at:Date.now(),event,...fields})+'\n')
    if(event!=='probe')fs.fsyncSync(fd)
  }finally{ fs.closeSync(fd) }
  if(lastDay!==day){
    lastDay=day
    for(const name of fs.readdirSync(folder))if(/^\d{4}-\d\d-\d\d\.jsonl$/.test(name)
      &&Date.parse(name.slice(0,10))<Date.parse(day)-89*86400000)fs.unlinkSync(join(folder,name))
  }
}
let lastDay=''
export function auditTail(){
  const folder=join(data,'audit')
  if(!fs.existsSync(folder))return []
  const result:any[]=[]
  for(const filename of fs.readdirSync(folder).filter(n=>/^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort().reverse()){
    for(const row of fs.readFileSync(join(folder,filename),'utf8').trim().split('\n').reverse()){
      try{result.unshift(JSON.parse(row))}catch{}
      if(result.length>=30)return result
    }
  }
  return result
}
