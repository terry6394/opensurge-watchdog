#!/usr/bin/python3 -I
"""Local macOS console. Reading the dashboard never triggers a probe or a model call."""
import argparse
import datetime as dt
import fcntl
import json
import math
import os
from pathlib import Path
import re
import select
import shutil
import signal
import stat
import subprocess as sp
import sys
import termios
import time
import tty
import unicodedata

HOME = Path.home()
DATA = HOME/'Library/Application Support/OSGWatch'
CLI = HOME/'.local/bin/osg-watch'
JOB = 'gui/%d/local.opensurge.watchdog' % os.getuid()
LANGUAGE='en'
def tr(zh,en):
    return zh if LANGUAGE=='zh' else en

def set_language(lang):
    global LEVELS,WHY,READS,LANGUAGE,DIAG,ACTIONS,REPAIRS,RESULTS,BLOCK,ERRORS,ANSI,BASIS,CAUSE,TOOLS,NAMES,SIMPLE,SHORT
    LANGUAGE='zh' if lang=='zh' else 'en'
    DIAG = {'gateway_stopped':tr('网关停止','Gateway down'),'engine_unhealthy':tr('引擎异常','Engine issue'),'upstream':tr('上游异常','Upstream issue'),
            'dns':tr('DNS 异常','DNS issue'),'codex':tr('Codex 异常','Codex issue'),'route_changed':tr('本机出口已变动','Route changed'),'target':tr('目标站点异常','Site issue'),'unknown':tr('未明确归因','Uncertain')}
    ACTIONS = {'observe':tr('继续观察','Observe'),'recheck':tr('重新检查','Recheck'),'start':tr('启动网关','Start gateway'),'restart_mihomo':tr('重启引擎','Restart engine'),'restore_route':tr('恢复出口策略','Restore routing')}
    REPAIRS = dict(ACTIONS,open_app=tr('打开 OpenSurge','Launch OpenSurge'),start_helper=tr('启动辅助服务','Start helper'),start_control=tr('启动控制端','Start control'))
    RESULTS = {'attempt':tr('准备执行','Preparing'),'submitted':tr('已提交，待验证','Submitted'),'result_unknown':tr('响应未知，待复查','No reply, rechecking'),
               'verified':tr('已验证','Verified'),'unconfirmed':tr('复查未通过','Unconfirmed'),'manual_review':tr('请人工检查','Manual review'),'rolled_back':tr('已回退','Rolled back')}
    BLOCK = {'busy_or_recovery':tr('OpenSurge 正忙或正在恢复','OpenSurge busy or recovering'),'no_matching_backup':tr('无匹配的健康备份','No matching backup'),
             'baseline_review':tr('基线变更待确认','Check baseline change'),'policy_changed':tr('设备策略或订阅已变化','Policy or profile changed'),'hourly_limit':tr('已到每小时上限','Hourly cap reached'),
             'cooldown':tr('冷却中','Cooldown'),'unverified_control':tr('控制端未验证','Control unverified'),'condition_changed':tr('故障条件已变化','Conditions changed'),
             'local_check_or_backup_error':tr('本机巡检或备份失败','Local check or backup failed'),'route_check_error':tr('出口复查失败','Route recheck failed'),
             'snapshot_or_rollback_error':tr('备份或回退失败','Backup or rollback failed')}
    ERRORS = {'model_timeout':tr('请求超时','Request timeout'),'model_unavailable':tr('模型不可用','Model unavailable'),'missing_key':tr('未找到密钥','Key missing'),
              'not_configured':tr('未配置','Unconfigured'),'unsafe_key_file':tr('密钥权限异常','Unsafe key file'),'invalid_response':tr('返回格式异常','Invalid response'),
              'remote_disabled':tr('远程调用关闭','Remote access disabled'),'interrupted':tr('上次测试未完成','Last test interrupted'),'check_failed':tr('探测未完成','Probe incomplete')}
    ANSI = {'ok':32,'dim':90,'info':36,'warn':33,'bad':31,'title':'1;36'}

    BASIS={'desktop_absent':tr('桌面应用已退出','Desktop exited'),'control_missing':tr('控制服务不可用','Control offline'),'gateway_down':tr('网关已停止','Gateway stopped'),
           'engine_down':tr('引擎未运行','Engine down'),'dns_failed':tr('DNS 检查失败','DNS check failed'),'uplink_failed':tr('国内对照失败','Domestic test failed'),
           'routing_changed':tr('本机出口发生变化','Route changed'),'external_failed':tr('外网检查失败','WAN check failed'),'single_target':tr('仅单站异常','One site affected'),
           'api_reachable':tr('API 可达','API reachable'),'login_failed':tr('登录检查异常','Login check failed'),'insufficient':tr('证据不足','Insufficient data'),'healthy':tr('检查正常','Checks passed')}
    CAUSE=dict(DIAG,control_unavailable=tr('控制服务不可用','Control offline'),external_unavailable=tr('外网双站失败','Both sites down'),
               partial_external=tr('外网单站异常','One site down'),chatgpt_timeout=tr('ChatGPT 首页超时','ChatGPT timed out'),api_timeout=tr('API 超时','API timeout'),
               upstream_or_dns=tr('国内外探测均异常','Both paths failed'),baseline_changed=tr('配置已变更','Config changed'),gateway_review=tr('网关待复核','Check gateway'),
               tun_unhealthy=tr('TUN 异常','TUN issue'),dns_unhealthy=tr('DNS 异常','DNS issue'),login_signed_out=tr('Codex 未登录','Codex signed out'),
               domestic_target_failed=tr('国内对照异常','Domestic test issue'),probe_unknown=tr('探测未确认','Probe inconclusive'),healthy=tr('正常','OK'))
    TOOLS={'open_app':tr('open -g · 打开应用','open -g · start app'),'codesign':tr('codesign · 验证签名','codesign · verify app'),'start_control':tr('launchctl · 控制服务','launchctl · control'),
           'start_helper':tr('launchctl · 辅助服务','launchctl · helper'),'start':'POST gateway/start','restart_mihomo':'POST gateway/restart-mihomo',
           'set_route':'POST local-routing'}
    NAMES={'base':tr('网关与外网','Network'),'local':tr('本机','Local'),'openai':'OpenAI','live':tr('Codex 推理','Codex inference'),'dry_run':tr('手动测试','Manual test'),
           'manual':tr('手动探测','Manual probe'),'route_recheck':tr('出口复查','Route recheck'),'preflight':tr('安装预检','Preflight'),'legacy_recheck':tr('故障复查','Fault recheck')}
    SIMPLE={'watchdog_start_requested':tr('面板请求启动 Watchdog','Panel starting Watchdog'),'watchdog_start_failed':tr('面板启动失败','Panel start failed'),'watchdog_start_submitted':tr('面板已提交启动请求','Panel requested startup'),
            'started':tr('守护服务已启动','Watchdog started'),'stopped':tr('守护服务已停止','Watchdog stopped'),'pause':tr('已暂停自动动作','Repairs paused'),'resume':tr('已恢复守护','Monitoring resumed'),
            'clock_gap':tr('时钟变化，重新确认','Clock changed · rechecking'),'healthy_backup':tr('已保存健康备份','Healthy backup saved'),'route_rollback':tr('准备回退出口','Reverting routing'),
            'guardian_denied':tr('未满足执行条件','Conditions not met'),'recovery_approved':tr('用户请求立即恢复','User requested recovery'),'local_recheck_requested':tr('已请求本机复查','Local recheck requested'),
            'task_error':tr('后台任务异常','Background task error'),'probe_error':tr('探测出错','Probe error'),'notification_unavailable':tr('通知不可用','Notification failed'),'live_skipped':tr('推理预算已用尽','Inference budget spent')}
    LEVELS=[tr('常规巡检','Monitoring'),tr('本机自愈','Local recovery'),tr('快速诊断','Fast diagnosis'),tr('深度运维','Deep diagnosis')]
    WHY={'persistent':tr('连续探测失败','Repeated probe failures'),'local_fault':tr('本机服务异常','Local service down'),
         'local_failed':tr('本机恢复失败','Local repair failed'),'config_changed':tr('配置或策略变化','Config drift'),
         'two_unresolved':tr('两轮复查未恢复','Two unresolved rounds'),'repeated':tr('一小时内三次复发','Three episodes in 1h'),
         'recovered':tr('连续两次正常','Two healthy checks')}
    READS={'inspect_gateway':tr('检查网关','Inspect gateway'),'check_network':tr('复测网络','Check network'),
           'compare_config':tr('对比健康备份','Compare baseline'),'check_openai':tr('复测 OpenAI','Check OpenAI'),
           'inspect_history':tr('检查故障历史','Review history')}
    BASIS.update(config_changed=WHY['config_changed'],recurring=WHY['repeated'],repair_failed=WHY['local_failed'])
    SIMPLE.update(agent_review=tr('需人工复核','Manual review required'),agent_cancelled=tr('本轮已取消','Assessment cancelled'),
                  agent_error=tr('诊断失败','Assessment failed'),agent_limit=tr('本小时模型调用已达上限','Hourly AI limit reached'))
    SHORT={'watchdog':tr('Watchdog 异常退出','Watchdog exited'),'open_app':tr('应用退出','App exited'),'start':tr('网关停止','Gateway down'),'start_control':tr('控制端停止','Control stopped'),'start_helper':tr('辅助服务停止','Helper stopped'),'restart_mihomo':tr('引擎故障','Engine fault')}
    BLOCK.update(confirming=tr('等待确认','Confirming'),pending_verification=tr('等待验证','Verifying'))
    ANSI.update(title='1;36',head='1;7;36',ai='1;35',strong='1',dim='90',event='36',hot='1;7;33')

set_language('en')

def save_language():
    import tempfile
    try:
        with tempfile.NamedTemporaryFile(dir=DATA,delete=False) as f:
            f.write(json.dumps({'language':LANGUAGE}).encode())
        os.replace(f.name,DATA/'panel.json')
        return True
    except OSError:return False

def read(name, default=None):
    try:
        return json.loads((DATA/name).read_bytes())
    except (OSError, ValueError):
        return default

_tails={}
def read_tail(name):
    try:
        path=DATA/name
        st=path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid():return []
        key=(st.st_ino,st.st_size,st.st_mtime_ns)
        if _tails.get(path,(None,))[0]==key:return _tails[path][1]
        with path.open('rb') as f:
            f.seek(max(0,st.st_size-262144))
            lines=f.read().splitlines()
    except OSError:
        return []
    rows=[]
    for line in lines:
        try:
            row=json.loads(line)
            if isinstance(row,dict):
                rows.append(row)
        except ValueError:
            pass
    if len(_tails)>8:_tails.clear()
    _tails[path]=(key,rows)
    return rows

def as_ms(t):
    if isinstance(t,str):
        try:return dt.datetime.fromisoformat(t).timestamp()*1000
        except ValueError:return 0
    return t if isinstance(t,(int,float)) and math.isfinite(t) else 0

def stamp(t,full=False):
    if not 0<as_ms(t)<253402214400000:return '—'
    return dt.datetime.fromtimestamp(as_ms(t)/1000).strftime('%m-%d %H:%M:%S' if full else '%H:%M:%S')

def job_pid():
    try:
        p=sp.run(['/bin/launchctl','print',JOB],capture_output=True,timeout=2)
        found=re.search(rb'^\s*pid = (\d+)',p.stdout,re.M)
        if p.returncode==0 and found:return int(found[1])
        return 0 if p.returncode==0 else None
    except (OSError,sp.TimeoutExpired):
        return None

def desktop_pid():
    # Filter by owner, executable text file AND command. Widgets may also
    # open the application binary for reading without running the app.
    try:
        p=sp.run(['/usr/sbin/lsof','-nP','+c','40','-a','-d','txt','-u',str(os.getuid()),
                  '-Fpc','/Applications/OpenSurge.app/Contents/MacOS/OpenSurgeDesktop'],
                 capture_output=True,timeout=2)
        hits=re.findall(rb'^p([1-9][0-9]*)\ncOpenSurgeDesktop\nftxt$',p.stdout,re.M)
        if p.returncode==0 and len(hits)==1:return int(hits[0])
    except (OSError,sp.TimeoutExpired):pass
    return None

def killed_job():
    """Only a registered job that exited by signal is eligible for panel recovery."""
    try:
        p=sp.run(['/bin/launchctl','print',JOB],capture_output=True,timeout=2)
        return (not p.returncode and re.search(rb'^\s*state = not running\s*$',p.stdout,re.M)
                and re.search(rb'^\s*last terminating signal = [^\n]+',p.stdout,re.M)
                and not re.search(rb'^\s*pid = \d+',p.stdout,re.M))
    except (OSError,sp.TimeoutExpired):return False

def lost_instance():
    s=read('state.json',{})
    cfg=read('config.json',{})
    if (not cfg.get('maintainGateway') or not cfg.get('actions') or s.get('stopped') or not s.get('id') or
        read('stop.json',{}).get('id')==s['id'] or read('pause.json',{}).get('until',0)>time.time()*1000):
        return None
    return s['id'] if killed_job() else None

class PanelRecovery:
    """Only the interactive UI can offer a fallback if the service itself is killed."""
    def __init__(self):
        self.prompt=None
        self.attempted=set()
    def poll(self,pid):
        if pid!=0:
            self.prompt=None
            return
        instance=lost_instance()
        if not instance or instance in self.attempted:
            self.prompt=None
            return
        if not self.prompt or self.prompt['id']!=instance:
            self.prompt=dict(id=instance,until=time.time()*1000+30000,action='watchdog')
    def start(self,q):
        if q!=self.prompt or lost_instance()!=q['id']:return tr('服务状态已变化，未再次启动。','State changed. No restart.')
        try:
            audit('watchdog_start_requested')
            self.attempted.add(q['id'])
            self.prompt=None
            p=sp.run(['/bin/launchctl','kickstart',JOB],capture_output=True,timeout=5)
            audit('watchdog_start_failed' if p.returncode else 'watchdog_start_submitted')
            return tr('启动请求失败，请查看服务。','Start failed. Check service.') if p.returncode else tr('已请求启动 Watchdog，等待巡检。','Watchdog requested. Waiting for checks.')
        except (OSError,sp.TimeoutExpired):return tr('无法确认启动结果，请检查守护进程。','Cannot confirm startup. Check Watchdog.')


def last_test():
    checks=[(as_ms(e.get('at')),e.get('event')=='synthetic_test_passed',tr('向导模拟测试','Setup test'))
        for e in read_tail('setup-audit.jsonl') if e.get('event') in ('synthetic_test_passed','synthetic_test_failed')
        and e.get('provider')=='deepseek']
    checks.extend((as_ms(e.get('at')),e.get('event')=='passed',tr('手动诊断','Manual test'))
        for e in read_tail('monitor-audit.jsonl') if e.get('event') in ('passed','failed'))
    return max(checks,default=(0,False,''))

def is_deepseek(cfg):
    ai=cfg.get('ai',{})
    return ai.get('provider')=='deepseek' and ai.get('allowRemote') is True

def describe(answer):
    d=answer.get('diagnosis')
    a=answer.get('action')
    if a in READS:return READS[a]
    if d not in DIAG or a not in ACTIONS:return ERRORS.get(d,tr('未通过','Failed'))
    return DIAG[d]+tr(' · 建议',' · ')+ACTIONS[a]

def width(t):
    return sum(2 if unicodedata.east_asian_width(c) in ('F','W') else 1 for c in t)

def fit(t,n):
    t=clip(t,max(0,n))
    return t+' '*max(0,n-width(t))

def pair(left,right,w):
    return fit(left,w-width(right)-1)+' '+right if width(right)<w else clip(left,w)

def age(ms):
    s=max(0,int(ms/1000))
    return ('%dh %02dm'%(s//3600,s//60)) if s>=3600 else ('%dm %02ds'%(s//60,s%60) if s>=60 else '%ds'%s)

def title_line(name,detail,w):
    return pair(name,detail,w),'title'

def reason(code,kind):
    return CAUSE.get(code,NAMES.get(kind,tr('当前检查','Current check'))+tr('异常','issue'))

def recent_rows():
    try:files=sorted((DATA/'audit').glob('????-??-??.jsonl'))[-2:]
    except OSError:files=[]
    rows=[e for f in files for e in read_tail(f) if as_ms(e.get('at'))]
    # Older event history preserves decisions when probes roll past the tail.
    first=rows[0]['at'] if rows else float('inf')
    earlier=[e for e in (read('history.json',[]) or []) if isinstance(e,dict) and 0<as_ms(e.get('at'))<first-50]
    panel=[dict(e,at=as_ms(e.get('at'))) for e in read_tail('monitor-audit.jsonl') if e.get('event') in
           ('watchdog_start_requested','watchdog_start_failed','watchdog_start_submitted')]
    return sorted(earlier[-100:]+rows+panel,key=lambda e:as_ms(e.get('at')))

def active_prompt(now,pid,s,m,pause):
    q=m.get('prompt') or {}
    if (pid and pid==s.get('pid') and not s.get('stopped') and pause<=now and
        q.get('action') in ('start','open_app') and not q.get('approved') and
        as_ms(q.get('until'))>now and q.get('since',0)>=s.get('started',1) and
        re.fullmatch('[a-f0-9-]{36}',q.get('id',''))):
        return q

def choice(q,yes):
    if not q or q['until']<=time.time()*1000:return tr('提示已过期，正在复查。','Expired. Rechecking.')
    cmd=['recover-now',q['id']] if yes else ['pause','30m']
    return control(cmd,tr('已请求立即复核','Recheck requested') if yes else tr('已暂停守护 30 分钟，按 U 提前恢复','Paused for 30 min. Press U to resume'))

def control(args,message):
    try:
        p=sp.run([str(CLI),*args],cwd=DATA,stdin=sp.DEVNULL,capture_output=True,timeout=4,
                 env={'HOME':str(HOME),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8'})
        if p.returncode==0:return message
    except (OSError,sp.TimeoutExpired):pass
    return tr('操作未确认，请查看当前状态。','Not confirmed. Check current status.')

def detail(e):
    k=e.get('kind')
    f=e.get('facts',{})
    if k=='local':
        if e.get('desktop')=='absent' and e.get('gateway')=='stopped':return tr('应用与网关已停','App and gateway down')
        if e.get('desktop')=='absent' and e.get('control')=='launchctl_unavailable':return tr('应用与控制端退出','App and control exited')
        if e.get('needed') in SHORT:return SHORT[e['needed']]
        if e.get('desktop')=='absent':return tr('应用退出','App exited')
        if e.get('gateway')!='running':return tr('网关待核对','Check gateway')
        if e.get('engine')!='running':return tr('引擎待核对','Check engine')
        return tr('应用网关正常','App and gateway OK')
    if e.get('code'):return reason(e['code'],k)
    return tr('检查完成','Check complete') if f else tr('检查已记录','Check recorded')

def timeline(rows,mode):
    events=[]
    prev=None
    def push(e,msg,style='',model=False,tool=False):
        if mode==2 and not model:return
        if mode==3 and not tool:return
        events.append((e.get('at',0),msg,style))
    for e in rows:
        t=e.get('event','');k=e.get('kind')
        action=e.get('action')
        what=REPAIRS.get(action,tr('恢复操作','Recovery'))
        topic=NAMES.get(k,tr('服务','Service'))
        if t=='tier_changed' and e.get('level') in (0,1,2,3):
            push(e,'L%d · '%e['level']+WHY.get(e.get('why'),topic),'ok' if not e['level'] else 'warn',True)
        elif t in ('agent_tool','agent_result','agent_tool_error'):
            label=READS.get(e.get('tool'),tr('本机工具','Local tool'))
            if t=='agent_tool':msg=tr('调用  ','Run  ')+label
            elif t=='agent_tool_error':msg=label+tr(' · 失败',' · error')
            else:
                states=[x.get('state') for x in e.get('facts',{}).values()]
                msg=label+tr(' · 已返回',' · done')
                if 'failed' in states:msg=label+tr(' · 有异常',' · issue')
            push(e,msg,'warn' if t=='agent_tool_error' else 'info',True,True)
        elif t=='probe':
            if k=='local':
                key=(e.get('desktop'),e.get('control'),e.get('gateway'),e.get('engine'))
                changed=prev!=key
                prev=key
                if mode==0 and not changed:continue
                text=detail(e)
                push(e,'ps / launchctl  '+text,'dim' if text==tr('应用网关正常','App and gateway OK') else 'warn',tool=True)
            elif k=='dry_run':
                push(e,tr('测试  已采集本机与外网状态','Test  Received probe results'),'info',True,True)
            elif mode in (1,3) or k in ('route_recheck','manual','live'):
                tool={'base':'curl','openai':'curl / codex','live':'codex exec'}.get(k,topic)
                push(e,tool+'  '+detail(e),'dim' if e.get('code')=='healthy' else 'warn',tool=True)
        elif t=='open':push(e,tr('告警  ','Alert  ')+reason(e.get('code'),k),'bad')
        elif t=='resolved':push(e,tr('恢复  ','Restored  ')+topic+' · '+tr('已通过复查','passed'),'ok')
        elif t=='diagnostic_requested':push(e,tr('诊断  ','Assess  ')+reason(e.get('code'),k),'ai',True)
        elif t=='model_call':push(e,('L3 HIGH  ' if e.get('thinking') else 'Pi AI  ')+('DeepSeek' if e.get('provider')=='deepseek' else tr('本机模型','Local model'))+' · '+topic,'ai',True,True)
        elif t=='model_return':
            ms=e.get('ms')
            suffix=(' · %d ms'%ms) if isinstance(ms,int) else ''
            push(e,tr('模型  ','Model  ')+BASIS.get(e.get('basis'),DIAG.get(e.get('diagnosis'),ERRORS.get(e.get('diagnosis'),tr('已返回','Returned'))))+suffix,'ai',True)
        elif t in ('advice','dry_run'):
            push(e,(tr('模型  ','Model  ') if t=='advice' else tr('测试  ','Test  '))+describe(e).replace(tr(' · 建议',' · '),' / '),'ai',True)
        elif t=='tool':push(e,tr('调用  ','Tool  ')+TOOLS.get(e.get('tool'),tr('本机工具','Local tool')),'info',tool=True)
        elif t in ('recovery_prompt','recovery_step'):push(e,tr('等待  ','Wait  ')+SHORT.get(action,tr('本机异常','Local fault'))+' · '+what,'warn')
        elif t=='pre_action_backup':push(e,tr('备份  ','Backup  ')+what+tr(' · 已校验',' · verified'),'event',tool=True)
        elif t=='guardian_wait':push(e,tr('守护  ','Guard  ')+BLOCK.get(e.get('reason'),tr('复查条件','Conditions')),'warn')
        elif t in SIMPLE:push(e,SIMPLE[t],'warn' if t.endswith(('error','denied','limit','review')) else 'dim',t=='local_recheck_requested' or t.startswith('agent_'),t in ('healthy_backup','route_rollback'))
        else:
            result=t[9:] if t.startswith('guardian_') else 'verified' if t=='repair_verified' else t
            if result in RESULTS:
                push(e,what+' · '+RESULTS[result],'ok' if result=='verified' else 'event' if result in ('attempt','submitted') else 'warn',tool=True)
    return events[::-1]

def diagnostic(rows,now,cfg,paused,active,check,manual):
    ai=cfg.get('ai',{})
    name='DeepSeek' if is_deepseek(cfg) else tr('本机模型','Local model') if ai.get('provider')=='local' else tr('诊断未启用','AI disabled')
    answer=next((e for e in reversed(rows) if e.get('event') in ('advice','dry_run','model_return')),None)
    request=next((e for e in reversed(rows) if e.get('event') in ('model_call','diagnostic_requested') or
                  e.get('event')=='probe' and e.get('kind')=='dry_run'),None)
    inflight=request and (not answer or request['at']>answer['at']) and 0<=now-request['at']<(62000 if request.get('thinking') else 32000)
    state=tr('暂停','Paused') if paused else tr('按需待命','On standby') if active else tr('离线','Offline')
    if name==tr('诊断未启用','AI disabled'):state=tr('关闭','Off')
    if inflight:state=tr('诊断中 ','Assessing ')+age(now-request['at'])
    elif manual:state=tr('手动测试中','Testing')
    if inflight or (request and (not answer or request['at']>answer['at'])):answer=None
    origin=answer or request
    out=[]
    if not origin:
        out=[(tr('暂无模型诊断记录','No model reports yet'),'dim'),(tr('持续异常时按配置请求诊断。','Diagnostics run on persistent faults.'),'dim')]
    else:
        kind='dry_run' if origin.get('event')=='dry_run' else origin.get('kind')
        at=origin['at']
        req=next((e for e in reversed(rows) if e.get('event')=='diagnostic_requested' and e.get('kind')==kind and 0<=at-e['at']<240000),{})
        result=next((e for e in reversed(rows) if e.get('event')=='model_return' and e.get('kind')==kind and 0<=at-e['at']<1500),{})
        sample=next((e for e in reversed(rows) if e.get('event')=='probe' and e.get('kind')==kind and 0<=at-e['at']<240000),{})
        facts=sample.get('facts',{})
        key=req.get('code') or sample.get('code')
        trigger=(tr('手动测试 · 只诊断','Manual test · read only') if kind=='dry_run' else reason(key,kind) if key else NAMES.get(kind,tr('事件','Event')))
        out.append((stamp(at,now-at>=86400000)+'  '+trigger,'strong'))
        hints=[]
        for field,ok,bad in [('openai',tr('首页可达','Site reachable'),tr('首页异常','Site issue')),('api',tr('API 可达','API reachable'),tr('API 异常','API issue')),('login',tr('已登录','Signed in'),tr('登录异常','Login issue')),
                             ('control',tr('控制端正常','Control OK'),tr('控制端未确认','Control unknown')),('gateway',tr('网关正常','Gateway OK'),tr('网关异常','Gateway issue')),('uplink',tr('国内可达','Uplink OK'),tr('国内异常','Uplink issue')),('external',tr('外网正常','WAN OK'),tr('外网异常','WAN issue'))]:
            if field not in facts:continue
            status=facts[field].get('state')
            hints.append(ok if status=='ok' else tr('控制端未确认','Control unknown') if field=='control' else bad if status in ('failed','degraded') else '')
        if facts:out.append((tr('探测  ','Probe  ')+' · '.join(x for x in hints[:3] if x).replace(tr('首页可达','Site reachable'),tr('首页通','Site OK')).replace(tr('API 可达','API reachable'),tr('API 通','API OK')),'info'))
        if answer:
            basis=BASIS.get(answer.get('basis') or result.get('basis'))
            if basis:out.append((tr('依据  ','Basis  ')+basis,'ai'))
            out.append((tr('模型  ','Model  ')+describe(answer),'ai'))
        else:out.append((tr('模型  ','Model  ')+(tr('正在等待诊断结果','Awaiting model response') if inflight else tr('未记录有效结论','No valid assessment')),'warn'))
    return name,state,out

def series(rows,key):
    chars='▁▂▃▄▅▆▇█'
    values=[]
    for e in reversed(rows):
        if e.get('event')!='probe' or e.get('kind') not in ('base','openai'):continue
        fact=e.get('facts',{}).get(key)
        if not fact:continue
        ms=fact.get('ms')
        values.append('×' if fact.get('state')=='failed' else chars[min(7,max(0,int(ms)//150))] if isinstance(ms,int) else '·')
        if len(values)==8:break
    return ''.join(reversed(values)).rjust(8,'·')

def panes(now,pid,s,cfg,check,rows,pause,m,lw,rw,height,mode=0,offset=0,manual=False):
    active=bool(pid and pid==s.get('pid') and not s.get('stopped'))
    paused=pause>now
    local=m.get('local',{})
    def fresh(at,period):
        return bool(active and at and at>=s.get('started',0) and 0<=now-at<period*1000)
    guard=bool(cfg.get('maintainGateway') and cfg.get('actions'))
    recent=guard and 'local' in s.get('next',{}) and fresh(local.get('at'),30)
    def sample(k):
        return s.get('samples',{}).get(k,{})
    def current(k):
        return fresh(sample(k).get('at'),2*cfg.get(k+'Seconds',{'base':60,'openai':300,'live':3600}[k]))
    def due(k):
        if not active:return tr('已离线','Offline')
        if k in s.get('busy',[]):return tr('巡检中','Checking')
        at=s.get('next',{}).get(k,0)
        return (tr('%ds 后','in %ds')%math.ceil((at-now)/1000)) if at>now else tr('待更新','Pending')
    def attime(k):
        at=local.get('at') if k=='local' else sample(k).get('at')
        return stamp(at)+' · '+due(k)
    def metric(key,k='base'):
        fact=sample(k).get('facts',{}).get(key,{})
        if not fact:return tr('未检查','Unchecked'),'dim'
        if not current(k):return tr('过期','Stale'),'warn'
        r=fact.get('reason','')
        res=fact.get('state')
        if res=='ok':
            if key=='login':return tr('已登录','Signed in'),'ok'
            if key=='api' and r.startswith('http_401'):return tr('可达 401','Reachable 401'),'ok'
            if isinstance(fact.get('ms'),int):return str(fact['ms'])+' ms','ok'
            return tr('正常','OK'),'ok'
        names={'timeout':tr('超时','Timeout'),'dns':tr('解析失败','DNS failed'),'connection':tr('连接失败','Connection failed'),'tls':tr('TLS 异常','TLS issue'),'signed_out':tr('未登录','Signed out'),'stopped':tr('停止','Down'),
               'control_unverified':tr('未验证','Unverified'),'pending_changes':tr('待同步','Sync pending'),'rate_limited':tr('限流','Rate limit'),'forbidden_or_challenge':tr('受限','Limited')}
        return names.get(r,{'failed':tr('失败','Failed'),'degraded':tr('受限','Limited'),'unknown':tr('未知','Unknown'),'disabled':tr('关闭','Off')}.get(res,tr('待查','Review'))),'bad' if res=='failed' else 'warn'
    def cell(key,label):
        if recent and key in ('gateway','app','engine','control','helper'):
            val=local.get(key)
            if val=='running':return label+tr(' 正常',' OK'),'ok'
            return label+' '+{'absent':tr('退出','Exited'),'stopped':tr('停止','Down'),'engine_down':tr('停止','Down'),'inactive':tr('停止','Down'),'not_ready':tr('未就绪','Not ready')}.get(val,tr('未确认','Unconfirmed')),'bad'
        if key=='app':return label+tr(' 过期',' stale'),'warn'
        val,color=metric(key)
        return label+' '+val,color
    def dual(a,b):
        (x,c),(y,d)=a,b
        return fit(x,lw//2)+y,next((v for v in ('bad','warn','dim') if v in (c,d)),'ok')
    open_cases=[(k,i) for k,i in s.get('incidents',{}).items() if i and i.get('opened')]
    status=tr('运行中','Running') if current('base') else tr('等待有效巡检','Waiting for checks') if active else tr('服务未确认','Unconfirmed')
    status+=' · '+(tr('暂停至 ','Paused until ')+stamp(pause) if paused else tr('自动恢复','Auto repair') if guard else tr('有限修复','Guarded') if cfg.get('actions') else tr('只读观察','Monitor only'))
    if open_cases:status+=tr(' · %d 起待复查',' · %d open')%len(open_cases)
    left=[title_line(tr('本机保活','Local health'),attime('local') if guard else attime('base'),lw)]
    if guard and not recent:left.append((tr('保活尚未确认或采样已过期','Local sample stale or unavailable'),'warn'))
    interface=metric('control')
    if recent and local.get('control')!='running':interface=(tr('未确认','Unconfirmed'),'warn')
    if recent and local.get('gateway')=='control_unverified':interface=(tr('未确认','Unconfirmed'),'warn')
    left.extend([dual(cell('gateway',tr('网关','Gateway')),cell('app',tr('应用','App'))),
                 dual(cell('engine','mihomo'),cell('control',tr('控制进程','Control'))),
                 dual(cell('helper',tr('辅助服务','Helper')),(tr('控制接口 ','Control API ')+interface[0],interface[1])),
                 dual(cell('dns','DNS'),cell('tun','TUN'))])
    if height>=22:left.append(dual(cell('sync',tr('配置','Config')),cell('physical',tr('物理链路','Link'))))
    if guard:
        h=m.get('healthy',{})
        backup=tr('配置和出口已备份','Config + route saved') if h.get('route') else tr('已备份配置','Config saved') if h else tr('等待健康备份','No baseline yet')
        left.append((pair(backup,tr('确认 %ds','Delay %ds')%cfg.get('stopDelaySeconds',30),lw),'dim' if h else 'warn'))
    if height>=21:left.append(('', ''))
    left.append(title_line(tr('网络探测','Connectivity'),attime('base'),lw))
    def latency(key,name,k):
        val,color=metric(key,k)
        spark=series(rows,key)
        ms=sample(k).get('facts',{}).get(key,{}).get('ms')
        if key=='api' and isinstance(ms,int) and val==tr('可达 401','Reachable 401') and lw>=41:val+=' · %d ms'%ms
        left.append((pair(fit(name,12)+val,spark,lw),color))
    for key,label in [('uplink',tr('国内对照','Domestic')),('github','GitHub'),('google','Google')]:latency(key,label,'base')
    if height>=23:left.append((tr('延迟趋势  近 8 次  ·  × 失败  ·  右侧最新','Last 8 checks · × failed · newest right'),'dim'))
    if height>=21:left.append(('', ''))
    left.append(title_line('OpenAI',attime('openai'),lw))
    latency('openai','ChatGPT','openai')
    latency('api','API','openai')
    if cfg.get('liveDailyLimit',0):
        live=metric('live','live')
    else:live=(tr('未启用','Off'),'dim')
    left.append(dual(('Codex '+metric('login','openai')[0],metric('login','openai')[1]),(tr('推理 ','Inference ')+live[0],live[1])))
    if height>=17:left.append((tr('401 仅表示接口可达','401 only confirms reachability'),'dim'))
    if 18<=height<23:left.append((tr('趋势  近 8 次 · × 失败 · 右侧最新','Last 8 · × failed · newest right'),'dim'))
    if active:
        for k,i in open_cases:
            left.append((reason(i.get('code'),k)+' · '+(tr('恢复复查中','Verifying recovery') if i.get('good') else age(now-i['opened'])),'warn'))
    if height>=25:
        left.extend([('',''),title_line(tr('守护服务','Watchdog service'),tr('按 P 查看进程','P for process IDs'),lw)])
        if active:left.append((pair(tr('运行时长','Uptime'),age(now-s['started']),lw),''))
        attempts=sum(1 for x in m.get('attempts',[]) if 0<=now-x['at']<3600000)
        left.append((pair(tr('近 1 小时自动动作','Repairs in 1h'),'%d / 6'%attempts,lw),''))
        when,passed,kind=check
        if when:left.append((pair(kind+' · '+(tr('通过','Passed') if passed else tr('失败','Failed')),stamp(when,True),lw),'ok' if passed else 'warn'))
    name,state,out=diagnostic(rows,now,cfg,paused,active,check,manual)
    model=cfg.get('ai',{}).get('model','')
    if re.fullmatch(r'[a-zA-Z0-9_.:/-]{1,32}',model) and width(model)+width(state)+16<=rw:name+=' / '+model
    right=[]
    if 'triage' in s:
        tri=s['triage']
        cases=tri.get('cases',{})
        top=max(cases.values(),key=lambda v:v.get('level',0),default={})
        level=top.get('level',0)
        level=level if level in (0,1,2,3) else 0
        work=tri.get('active',{}) if active else {}
        calls=sum(1 for at in tri.get('calls',[]) if 0<=now-at<3600000)
        tag=tr('模型 %d/12 次 · 1h','AI %d/12 · 1h')%calls
        right.append((pair('L%d  '%level+LEVELS[level],tag,rw),'warn' if level else 'ok'))
        if top:
            right.append((pair(WHY.get(top.get('why'),tr('待核对','Review')),age(now-top['since']),rw),'warn'))
            if top.get('review'):right.append((SIMPLE['agent_review'],'bad'))
            elif top.get('good'):right.append((tr('复查通过 1/2','Healthy checks 1/2'),'info'))
            elif top.get('waiting'):right.append((tr('等待新一轮验证','Awaiting new checks'),'info'))
        if work:
            step=work.get('step')
            current=READS.get(step,tr('准备诊断','Preparing') if step=='prepare' else tr('验证','Verifying'))
            if step=='model':
                current=(tr('深度推理','Thinking HIGH') if work.get('thinking') else tr('快速诊断','Fast mode'))+' · #'+str(work.get('turn',1))
            right.append((pair(current,age(now-work['since']),rw),'ai'))
    right.extend([(pair(name,state,rw),'ai')]+out)
    if height>=20:right.append(('', ''))
    right.append(title_line(tr('恢复执行','Recovery'),'Watchdog',rw))
    q=active_prompt(now,pid,s,m,pause)
    block=m.get('block')
    if not active:right.append((tr('服务状态未确认，以下为历史记录','Service unconfirmed · history only'),'warn'))
    elif paused:right.append((tr('维护中 · 暂停至 ','Paused until ')+stamp(pause,True),'warn'))
    elif m.get('pending'):right.append((REPAIRS.get(m['pending'].get('action'),tr('操作','Operation'))+tr(' · 等待验证',' · verifying'),'warn'))
    elif m.get('prompt',{}).get('approved'):right.append((tr('已确认 · 正在复核条件','Approved · checking conditions'),'warn'))
    elif q or block=='confirming' and recent:
        a=(q or {}).get('action') or next(iter(m.get('since',{})),None)
        deadline=(q or {}).get('until',m.get('since',{}).get(a,{}).get('since',now)+1000*cfg.get('stopDelaySeconds',30))
        right.append((REPAIRS.get(a,tr('动作','Action'))+tr(' · %d 秒后复核',' · recheck in %ds')%max(0,math.ceil((deadline-now)/1000)),'warn'))
    elif block:right.append((tr('受阻  ','Blocked  ')+BLOCK.get(block,tr('请查审计记录','See audit log')),'warn'))
    elif m.get('followUntil',0)>now:right.append((tr('应用已启动 · 正在等待控制接口','App started · awaiting control'),'info'))
    elif height>=22:right.append((tr('当前没有待执行的恢复动作','No repairs pending'),'dim'))
    last=m.get('last')
    if last:
        right.append((stamp(last.get('at'))+'  '+REPAIRS.get(last.get('action'),tr('修复','Repair'))+' · '+RESULTS.get(last.get('result'),tr('待核对','Check')),
                      'ok' if last.get('result')=='verified' else 'warn'))
    else:right.append((tr('尚未执行自动修复','No automatic repairs yet'),'dim'))
    if height>=19:right.append(('', ''))
    events=timeline(rows,mode)
    start=min(max(0,offset),max(0,len(events)-max(1,height-len(right)-1)))
    right.append(title_line([tr('关键事件','Key events'),tr('全部巡检','All checks'),tr('模型记录','Model log'),tr('工具与动作','Tools & actions')][mode],(tr('回看 +%d','Back +%d')%start) if start else tr('最新在上','Newest first'),rw))
    for at,text,c in events[start:start+height]:
        ts=stamp(at,True)[:5] if now-as_ms(at)>=86400000 else stamp(at)
        right.append((ts+'  '+text,c))
    if not events:right.append((tr('暂无对应记录','No matching events'),'dim'))
    if height>=19 and not open_cases and not (q or block or m.get('pending')):
        left.append((pair(tr('当前告警','Alerts'),tr('无待复查事件','None pending') if active else tr('服务未确认','Unconfirmed'),lw),'dim'))
    return status,left,right,q,start

def assemble(now,pid,s,cfg,check,advice,pause=0,guardian=None):
    rows=[advice] if advice else []
    header,left,right,_,_=panes(now,pid,s,cfg,check,rows,pause,guardian or {},56,56,24)
    return [(header,'title')]+left+right

def audit(event,**fields):
    path=DATA/'monitor-audit.jsonl'
    fd=os.open(path,os.O_WRONLY|os.O_APPEND|os.O_NOFOLLOW|os.O_CREAT,0o600)
    with os.fdopen(fd,'a') as f:
        st=os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode&0o077:
            raise PermissionError('unsafe log')
        row=dict(at=dt.datetime.now().astimezone().isoformat(timespec='seconds'),event=event,provider='watchdog' if event.startswith('watchdog_') else 'deepseek',**fields)
        f.write(json.dumps(row)+'\n')
        f.flush()
        os.fsync(fd)

def launch(deep=False):
    cfg=read('config.json',{})
    if not is_deepseek(cfg):return None,tr('DeepSeek 尚未启用。','DeepSeek is disabled.')
    lock=os.open(DATA/'monitor-test.lock',os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(lock)
        return None,tr('其他面板正在测试。','Test active in another window.')
    try:
        audit('started')
        p=sp.Popen([str(CLI),'diagnose','--dry-run']+(['--deep'] if deep else []),cwd=DATA,stdin=sp.DEVNULL,stdout=sp.PIPE,
            stderr=sp.DEVNULL,env={'HOME':str(HOME),'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LANG':'en_US.UTF-8'})
        return (p,time.monotonic(),lock),tr('正在检查网络并请求一次 DeepSeek 诊断…','Checking network and requesting DeepSeek…')
    except Exception:
        os.close(lock)
        raise

def finish(job):
    p,start,lock=job
    try:
        if p.poll() is None:
            p.kill()
        raw=p.communicate()[0]
        try:
            obj=json.loads(raw) if not p.returncode else {}
            if not isinstance(obj,dict):obj={}
        except ValueError:obj={}
        diagnosis,action=obj.get('diagnosis'),obj.get('action')
        elapsed=round(1000*(time.monotonic()-start))
        if diagnosis in DIAG and action in ACTIONS:
            audit('passed',ms=elapsed,diagnosis=diagnosis,action=action)
            return tr('通过 · ','Passed · ')+describe(obj)+tr('（仅测试）',' (test only)')
        reason=diagnosis if diagnosis in ERRORS else 'check_failed'
        audit('failed',ms=elapsed,reason=reason)
        return tr('未通过 · ','Failed · ')+ERRORS[reason]
    finally:
        os.close(lock)

def clip(text,width):
    n=0
    for i,c in enumerate(text):
        n+=2 if unicodedata.east_asian_width(c) in ('F','W') else 1
        if n>width:return text[:i]
    return text

def ink(t,c,color):
    if color and c:return '\033['+str(ANSI.get(c,0))+'m'+t+'\033[0m'
    return t

def frame(cols,lines,mode=0,offset=0,manual=False,confirm=False,message='',color=False,tab=0,pid=None,rescue=None,desktop=None,showpid=False):
    now=time.time()*1000
    cfg=read('config.json',{})
    s=read('state.json',{})
    m=read('guardian.json',{})
    rows=recent_rows()
    pause=read('pause.json',{}).get('until',0)
    wide=cols>=76
    size=max(10,cols-1)
    lw=(size-5)//2 if wide else size-2
    rw=size-lw-5 if wide else lw
    height=max(1,lines-5-int(showpid))
    status,left,right,q,offset=panes(now,pid,s,cfg,last_test(),rows,pause,m,lw,rw,height,mode,offset,manual)
    if rescue and pid==0 and pause<=now:q=rescue
    left.insert(1,(pair('OpenSurgeDesktop','PID '+str(desktop or '—'),lw),'strong' if desktop else 'warn'))
    if showpid:left.insert(2,(pair(tr('Watchdog 自身','Watchdog service'),'PID '+str(pid or '—'),lw),'warn'))
    if showpid:height+=1
    def bar(t,style=''):
        return ink(fit(t,size),style,color)
    def col(row,w):return ink(fit(row[0],w),row[1],color)
    header=pair('  OPENSURGE   /   WATCHDOG',status+'   '+stamp(now,cols>=96)+'  ',size)
    if not wide:header=pair(' WATCHDOG',status+'  ',size)
    result=[bar(header,'head')]
    if q:
        remain=math.ceil((q['until']-now)/1000)
        target=SHORT[q['action']]
        if q['action']=='open_app' and m.get('local',{}).get('gateway')=='stopped':target=tr('应用与网关已停','App and gateway down')
        prompt=tr('%s，是否恢复？ %ds 后自动恢复   [Y] 立即恢复   [N] 暂停 30 分钟','%s. Restore in %ds?  [Y] Now  [N] Pause 30m')%(target,remain)
        if width(prompt)>size:prompt=tr('%s · %ds 后自动恢复  [Y] 立即  [N] 暂停 30m','%s · Auto in %ds  [Y] Now  [N] Pause 30m')%(target,remain)
        if width(prompt)>size:prompt=tr('%ds  Y 恢复  N 暂停 30m','%ds  Y Start  N Pause 30m')%remain
        result.append(bar(prompt,'hot'))
    elif pause>now:result.append(bar(tr(' 维护暂停至 ',' Maintenance until ')+stamp(pause,True)+tr('    [U] 恢复守护','    [U] Resume'),'hot'))
    elif wide:result.append(bar('─'*(lw+2)+'┬'+'─'*(rw+2),'dim'))
    else:result.append(bar(' [Tab] '+(tr('查看网络状态','View network') if tab else tr('查看 Agent','View agent'))+'  ·  '+stamp(now),'title'))
    for i in range(height):
        a=left[i] if i<len(left) else ('','')
        b=right[i] if i<len(right) else ('','')
        result.append(' '+col(a,lw)+ink(' │ ','dim',color)+col(b,rw) if wide else ' '+col(b if tab else a,lw))
    if confirm and not q:
        result.append(bar(tr(' 仅诊断，按量计费   [Y] 快速   [D] 深度   其他键取消',' One billed test   [Y] Fast   [D] Deep   Any other key cancels'),'hot'))
    elif message:result.append(bar(' '+message,'warn'))
    elif manual:result.append(bar(tr(' 正在执行手动诊断 · 本次不执行修复',' Running a diagnostic test. No repairs.'),'info'))
    else:result.append(bar('─'*(lw+2)+'┴'+'─'*(rw+2) if wide else '─'*size,'dim'))
    footer=tr(' [L] EN  [F] 筛选  [K/J] 回看  [G] 跟随  [T] 模型  [P] 进程  [Q] 退出',
              ' [L] ZH  [F] Filter  K/J Scroll  G Live  T Test  P PIDs  R Refresh  Q Quit')
    if cols>=106:footer+=tr('  ·  刷新不调用模型','  ·  No calls on refresh')
    if not wide:footer=tr(' L 英文  Tab 换栏  F 筛选  K/J 回看  T 测试  Q 退出',' L ZH  Tab View  F Filter  K/J Scroll  T Test  Q Quit')
    result.append(bar(footer,'title'))
    if lines<7:result=[result[1],result[0],result[-1]][:max(1,lines-1)]
    return result,q,offset

def main():
    parser=argparse.ArgumentParser(description=tr('OpenSurge Watchdog 实时双栏面板','OpenSurge Watchdog live console'))
    parser.add_argument('--once',action='store_true')
    parser.add_argument('--view',choices=['events','all','ai','tools'],default='events')
    parser.add_argument('--lang',choices=['en','zh'],help='English or 中文')
    args=parser.parse_args()
    set_language(args.lang or read('panel.json',{}).get('language','en'))
    mode=['events','all','ai','tools'].index(args.view)
    istty=sys.stdout.isatty() and sys.stdin.isatty()
    if args.once or not istty:
        cols,lines=shutil.get_terminal_size((126,32)) if istty else (126,32)
        result,_,_=frame(max(76,cols),max(26,lines),mode=mode,pid=job_pid(),desktop=desktop_pid())
        for row in result:print(row.rstrip())
        return
    fd=sys.stdin.fileno()
    old=termios.tcgetattr(fd)
    job=None
    confirm=draw_at=message_until=pid_at=0
    offset=tab=0
    message=''
    pid=q=desktop=None
    showpid=False
    fallback=PanelRecovery()
    previous=[]
    last_size=None
    color='NO_COLOR' not in os.environ
    def exit_signal(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,exit_signal)
    signal.signal(signal.SIGHUP,exit_signal)
    try:
        tty.setcbreak(fd)
        print('\033[?1049h\033[?25l\033[2J',end='',flush=True)
        while True:
            now=time.monotonic()
            if job and (job[0].poll() is not None or now-job[1]>95):
                pending=job
                job=None
                message=finish(pending)
                message_until=now+8
                draw_at=0
            size=shutil.get_terminal_size((80,24))
            if now>=draw_at or size!=last_size:
                if now>=pid_at:
                    pid=job_pid()
                    desktop=desktop_pid()
                    fallback.poll(pid)
                    pid_at=now+3
                if fallback.prompt and time.time()*1000>=fallback.prompt['until']:
                    message=fallback.start(fallback.prompt)
                    fallback.prompt=None
                    message_until=now+5
                    pid_at=0
                display,prompt,offset=frame(*size,mode,offset,bool(job),confirm>now,message if now<message_until else '',color,tab,pid,fallback.prompt,desktop,showpid)
                if prompt and confirm:
                    confirm=0
                    message=tr('请先处理恢复提示，手动测试已取消。','Recovery prompt first. Test cancelled.')
                    message_until=now+3
                q=prompt
                if size!=last_size:previous=[]
                out=[] if previous else ['\033[2J']
                for i,line in enumerate(display):
                    if i>=len(previous) or line!=previous[i]:
                        out.append('\033[%d;1H'%(i+1)+line+'\033[K')
                if out:print(''.join(out),end='',flush=True)
                previous=display
                last_size=size
                draw_at=now+0.4
            if not select.select([fd],[],[],0.2)[0]:continue
            key=os.read(fd,1).lower()
            if key in (b'q',b''):return
            draw_at=0
            if q and key in (b'y',b'n'):
                if q.get('action')=='watchdog' and key==b'y':
                    message=fallback.start(q)
                else:message=choice(q,key==b'y')
                pid_at=0
                message_until=now+5
            elif confirm>now:
                confirm=0
                if key in (b'y',b'd'):
                    job,message=launch(key==b'd')
                    message_until=now+3
            elif key==b't' and not job and not q:confirm=now+12
            elif key==b'u' and read('pause.json',{}).get('until',0)>time.time()*1000:
                message=control(['resume'],tr('已请求恢复守护','Resume requested'))
                pid_at=0
                message_until=now+5
            elif key==b'l':
                set_language('zh' if LANGUAGE=='en' else 'en')
                message='' if save_language() else tr('本次会话有效','Session only')
                message_until=now+4
                previous=[]
            elif key==b'r':pid_at=0
            elif key==b'p':showpid=not showpid;tab=0;pid_at=0
            elif key==b'f':mode=(mode+1)%4;offset=0;tab=1
            elif key==b'k':offset+=3;tab=1
            elif key==b'j':offset=max(0,offset-3);tab=1
            elif key==b'g':offset=0
            elif key==b'\t':tab=1-tab
    finally:
        termios.tcsetattr(fd,termios.TCSADRAIN,old)
        print('\033[?25h\033[?1049l',end='',flush=True)
        if job:
            job[0].terminate()
            os.close(job[2])
            audit('failed',reason='interrupted')

if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:pass
    except (OSError,ValueError,TypeError) as e:
        print(tr('无法读取或更新面板，请检查本机权限和状态文件。','Panel unavailable. Check local permissions and state.'),type(e).__name__)
        sys.exit(1)
