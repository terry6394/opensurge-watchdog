import fs from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {data,home} from './system.js'

const root='/Library/Application Support/OpenSurge'
const sha=(buf:Buffer|string)=>createHash('sha256').update(buf).digest('hex')
export type Routing={mode:'global'|'rule'|'direct',selected?:string}
export function routing(o:any):Routing|undefined{
  if(o?.mode==='direct'||o?.mode==='rule')return {mode:o.mode}
  const name=o?.global_group?.selected
  if(o?.mode==='global'&&typeof name==='string'&&name.length>0&&name.length<=512&&!/[\x00-\x1f]/.test(name))
    return {mode:o.mode,selected:name}
}
export const routeDigest=(r:Routing)=>sha(JSON.stringify(r))
function file(p:string){
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try{
    const s=fs.fstatSync(fd)
    if(!s.isFile()||s.size>16777216)throw Error('unexpected_file')
    return fs.readFileSync(fd)
  }finally{fs.closeSync(fd)}
}
function directory(p:string){
  const s=fs.lstatSync(p)
  if(!s.isDirectory()||s.uid!==process.getuid!()||s.mode&0o077)throw Error('unsafe_backup')
}
export type Backup={id:string;config:string;policy:string;route?:string}
export function snapshot(route?:Routing,sys=root,user=home+root,base=join(data,'snapshots'),compareOnly=false):Backup{
  const files=new Map<string,Buffer>()
  const add=(name:string,b:Buffer)=>{
    if(files.size>=512)throw Error('large_snapshot')
    files.set(name,b)
  }
  add('system/config.yaml',file(join(sys,'config.yaml')))
  for(const name of fs.readdirSync(join(sys,'data')).sort())
    if(name==='device-policy.json'||/^imported-profile-[a-zA-Z0-9_-]+\.ya?ml$/.test(name))
      add('system/data/'+name,file(join(sys,'data',name)))
  for(const name of ['sources.json','preferences.json']){
    if(fs.existsSync(join(user,name)))add('user/'+name,file(join(user,name)))
  }
  if(route)add('local-routing.json',Buffer.from(JSON.stringify(route)))
  const manifest=Object.fromEntries([...files].map(([k,v])=>[k,sha(v)]))
  const index=JSON.stringify(manifest)
  const id=sha(index)
  const info={id,config:manifest['system/config.yaml'],
    policy:sha(JSON.stringify(Object.entries(manifest).filter(([k])=>k.startsWith('system/')))),
    route:manifest['local-routing.json']}
  if(compareOnly)return info
  fs.mkdirSync(base,{recursive:true,mode:0o700})
  directory(base)
  const final=join(base,id)
  if(!fs.existsSync(final)){
    const tmp=join(base,'.tmp-'+randomUUID())
    fs.mkdirSync(tmp,{mode:0o700})
    try{
      for(const [name,bytes] of files){
        const dest=join(tmp,name)
        fs.mkdirSync(dirname(dest),{recursive:true,mode:0o700})
        fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600,flush:true})
        if(sha(file(dest))!==manifest[name])throw Error('backup_verification')
      }
      fs.writeFileSync(join(tmp,'manifest.json'),index,{flag:'wx',mode:0o600,flush:true})
      fs.renameSync(tmp,final)
    }finally{if(fs.existsSync(tmp))fs.rmSync(tmp,{recursive:true})}
  }
  directory(final)
  if(sha(file(join(final,'manifest.json')))!==id)throw Error('backup_index')
  for(const [k,v] of Object.entries(manifest))if(sha(file(join(final,k)))!==v)throw Error('backup_corrupt')
  return info
}
export const fingerprint=()=>snapshot(undefined,undefined,undefined,undefined,true)
export function savedRoute(b:Backup,base=join(data,'snapshots')):Routing|undefined{
  if(!/^[0-9a-f]{64}$/.test(b.id)||!b.route)return
  const p=join(base,b.id)
  directory(p)
  const m=file(join(p,'manifest.json')),r=file(join(p,'local-routing.json'))
  if(sha(m)!==b.id||JSON.parse(m.toString())['local-routing.json']!==b.route||sha(r)!==b.route)return
  const val=JSON.parse(r.toString())
  return routing({mode:val.mode,global_group:{selected:val.selected}})
}
