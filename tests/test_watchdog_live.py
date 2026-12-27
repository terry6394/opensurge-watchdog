import json, tempfile, types, unittest, os, subprocess as sp
from pathlib import Path
from unittest.mock import patch
source=Path(__file__).resolve().parents[1]/'Watchdog-Live.command'
class LiveTests(unittest.TestCase):
    def setUp(self):
        self.m=types.ModuleType('live')
        exec(compile(source.read_text(),str(source),'exec'),vars(self.m))
        self.d=tempfile.TemporaryDirectory()
        self.addCleanup(self.d.cleanup)
        self.m.set_language("zh")
        self.m.DATA=Path(self.d.name)
        (self.m.DATA/'config.json').write_text(json.dumps({'ai':{'provider':'deepseek','allowRemote':True}}))
    def test_stale_or_wrong_pid(self):
        for pid,now in [(3,5000),(2,200000)]:
            state={'pid':2,'started':1,'last':1000,'samples':{'base':{'at':1000,'facts':{'gateway':{'state':'ok'}}}}}
            rows=self.m.assemble(now,pid,state,{},(0,False,''),None)
            self.assertTrue(any('网关 过期' in r for r,c in rows))
            self.assertFalse(any('网关 正常' in r for r,c in rows))
    def test_guardian_countdown_and_action_are_separate_from_advice(self):
        cfg={'maintainGateway':True,'actions':['start']}
        s={'pid':2,'started':1,'last':1000,'next':{'local':12000}}
        guardian={'local':{'at':1000,'gateway':'stopped','app':'running'},'healthy':{'route':'hidden'},
                  'block':'confirming','since':{'start':{'since':1000}}}
        def dashboard(now):
            rows=self.m.assemble(now,2,s,cfg,(0,False,''),{'at':300,'diagnosis':'gateway_stopped','action':'start'},0,guardian)
            return '\n'.join(x for x,_ in rows)
        self.assertIn('25 秒后复核',dashboard(6000))
        self.assertIn('保活尚未确认',dashboard(40000))
        guardian.update(last={'at':32000,'action':'start','result':'verified'},local={'at':32000,'gateway':'running','app':'running'},block=None,since={})
        self.assertIn('启动网关 · 已验证',dashboard(32000))
        self.assertNotIn('未执行',dashboard(32000))
        self.assertNotIn('hidden',dashboard(32000))
    def test_normal_exit(self):
        res=sp.run([source,'--once'],env={'HOME':str(self.m.DATA)},capture_output=True,timeout=5)
        self.assertEqual(res.returncode,0)
        self.assertFalse((self.m.DATA/'monitor-audit.jsonl').exists())
    def fake_check(self,reply):
        cli=self.m.DATA/'dummy'
        cli.write_text('#!/bin/sh\ntest "$1" = diagnose && test "$2" = --dry-run || exit 2\necho '+repr(json.dumps(reply))+'\n')
        cli.chmod(0o700)
        self.m.CLI=cli
        job,info=self.m.launch()
        self.assertIsNotNone(job)
        self.assertIsNone(self.m.launch()[0])
        job[0].wait(timeout=5)
        msg=self.m.finish(job)
        log=self.m.DATA/'monitor-audit.jsonl'
        self.assertEqual(log.stat().st_mode&0o777,0o600)
        self.assertNotIn('mock_private',log.read_text())
        return msg
    def test_success(self):
        msg=self.fake_check({'action':'observe','diagnosis':'unknown'})
        self.assertTrue(msg.startswith('通过'))
        self.assertTrue(self.m.last_test()[1])
    def test_failure(self):
        msg=self.fake_check({'action':'observe','diagnosis':'model_unavailable'})
        self.assertIn('未通过',msg)
        self.assertFalse(self.m.last_test()[1])
    def test_drop_unrecognized_output(self):
        msg=self.fake_check({'action':'mock_private','diagnosis':'mock_private'})
        self.assertIn('未通过',msg)
    def test_prompt_keys_expiry_and_narrow_layout(self):
        w=self.m
        now=round(w.time.time()*1000)
        q=dict(id='abcdef12-3456-7890-abcd-012345678901',since=now-5000,until=now+25000,action='open_app')
        state=dict(pid=15,started=now-60000,last=now,next={'local':now+8000})
        m=dict(prompt=q,local=dict(at=now,app='absent',gateway='control_unverified'),block='confirming')
        for filename,obj in [('state',state),('guardian',m),('config',dict(actions=['open_app'],maintainGateway=True))]:
            (w.DATA/(filename+'.json')).write_text(json.dumps(obj))
        for cols,lines in [(80,24),(124,35),(64,24),(42,13)]:
            display,prompt,offset=w.frame(cols,lines,pid=15)
            self.assertEqual(prompt,q)
            self.assertTrue(all(w.width(x)<cols for x in display))
            self.assertLess(len(display),lines)
            self.assertIn('Y',display[1])
            self.assertIn('N',display[1])
            if cols>=76:self.assertIn('│',display[3])
        self.assertIsNone(w.frame(80,24,pid=16)[1])
        self.assertIsNone(w.active_prompt(now+26000,15,state,m,0))
        self.assertIsNone(w.active_prompt(now,15,state,m,now+1000))
        with patch.object(w,'control') as cli:
            w.choice(q,True)
            self.assertEqual(cli.call_args.args[0],['recover-now',q['id']])
            w.choice(q,False)
            self.assertEqual(cli.call_args.args[0],['pause','30m'])
            w.choice(dict(q,until=1),True)
            self.assertEqual(cli.call_count,2)
    def test_tool_model_and_repair_trace_are_distinct(self):
        w=self.m
        cfg={'ai':{'provider':'deepseek','allowRemote':True}}
        rows=[dict(at=1000,event='probe',kind='openai',facts={'api':{'state':'ok'}}),
              dict(at=1001,event='diagnostic_requested',kind='openai',code='chatgpt_timeout'),
              dict(at=1002,event='model_call',provider='deepseek',kind='openai')]
        _,state,out=w.diagnostic(rows,2000,cfg,False,True,None,False)
        self.assertIn('诊断中',state)
        rows.extend([dict(at=2100,event='model_return',kind='openai',diagnosis='target',action='observe',basis='api_reachable',ms=1098),
                     dict(at=2101,event='advice',kind='openai',diagnosis='target',action='observe',basis='api_reachable'),
                     dict(at=5000,event='tool',tool='open_app'),dict(at=5001,event='guardian_submitted',action='open_app'),
                     dict(at=9000,event='guardian_verified',action='open_app'),
                     dict(at=10000,event='tool',tool='private_token')])
        _,_,out=w.diagnostic(rows,11000,cfg,False,True,None,False)
        self.assertIn('依据  API 可达',str(out))
        self.assertIn('ChatGPT 首页超时',str(out))
        self.assertIn('继续观察',str(out))
        model,tools=[str(w.timeline(rows,i)) for i in (2,3)]
        self.assertNotIn('已验证',model)
        self.assertIn('已验证',tools)
        self.assertIn('open -g',tools)
        self.assertNotIn('private_token',tools)
    def test_audit_midnight_and_incomplete_tail(self):
        w=self.m
        (w.DATA/'audit').mkdir()
        p=w.DATA/'audit'/'2026-01-02.jsonl'
        (w.DATA/'audit'/'2026-01-01.jsonl').write_text('{"at":10,"event":"started"}\n')
        p.write_text('{"at":20,"event":"stopped"}\n{"at":30,')
        self.assertEqual([e['at'] for e in w.recent_rows()],[10,20])
        with p.open('a') as f:f.write('"event":"started"}\n')
        self.assertEqual([e['at'] for e in w.recent_rows()],[10,20,30])
    def test_watchdog_operator_stop_and_crash_are_different(self):
        w=self.m
        for n,x in [('state',{'id':'service'}),('config',dict(actions=['start'],maintainGateway=True))]:
            (w.DATA/(n+'.json')).write_text(json.dumps(x))
        fallback=w.PanelRecovery()
        with patch.object(w,'killed_job',return_value=True), patch.object(w.sp,'run',return_value=sp.CompletedProcess([],0)) as cmd:
            fallback.poll(0)
            q=fallback.prompt
            self.assertEqual(q['action'],'watchdog')
            self.assertIn('请求启动',fallback.start(q))
            self.assertNotIn('-k',cmd.call_args.args[0])
            fallback.poll(0)
            self.assertIsNone(fallback.prompt)
            (w.DATA/'stop.json').write_text('{"id":"service"}')
            self.assertIsNone(w.lost_instance())
            self.assertEqual(cmd.call_count,1)
    def test_desktop_pid_is_not_watchdog_or_widget(self):
        w=self.m
        out=b'p42\ncOpenSurgeDesktop\nftxt\np67\ncThemeWidgetControlViewService\nf4\n'
        with patch.object(w.sp,'run',return_value=sp.CompletedProcess([],0,stdout=out)):
            self.assertEqual(w.desktop_pid(),42)
        for show in (True,False):
            text='\n'.join(w.frame(80,24,pid=99991,desktop=42,showpid=show)[0])
            self.assertIn('OpenSurgeDesktop',text)
            self.assertIn('PID 42',text)
            self.assertEqual('PID 99991' in text,show)
            self.assertEqual('Watchdog 自身' in text,show)
    def test_default_english_and_persisted_choice(self):
        w=self.m
        w.set_language('en')
        self.assertTrue(w.save_language())
        self.assertEqual(w.read('panel.json')['language'],'en')
        self.assertEqual((w.DATA/'panel.json').stat().st_mode&0o777,0o600)
        for lang in ['zh','en','zh']:
            w.set_language(lang)
            self.assertTrue(w.save_language())
            self.assertEqual(w.read('panel.json')['language'],lang)
            self.assertEqual(w.ACTIONS['start'],'Start gateway' if lang=='en' else '启动网关')
        self.assertFalse((w.DATA/'monitor-audit.jsonl').exists())
    def test_cli_language_override_and_readonly(self):
        for lang in ['en','zh']:
            result=sp.run([source,'--once','--lang',lang],capture_output=True,text=True,timeout=10,env={'HOME':str(self.m.DATA)})
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('Local health' if lang=='en' else '本机保活',result.stdout)
            self.assertNotIn('\\x1b',result.stdout)
            if lang=='en':self.assertNotRegex(result.stdout,'[一-龥]')
        self.assertFalse((self.m.DATA/'panel.json').exists())
    def test_bilingual_live_levels_and_reasoning(self):
        w=self.m
        now=int(w.time.time()*1000)
        for lang in ['en','zh']:
            w.set_language(lang)
            for level in range(4):
                tri={'cases':{},'calls':[now-5000]}
                if level:
                    tri['cases']['base']=dict(since=now-30000,level=level,why='two_unresolved' if level==3 else 'local_fault')
                if level>1:tri['active']=dict(since=now-1000,level=level,step='model',turn=1,thinking=level==3)
                (w.DATA/'state.json').write_text(json.dumps(dict(pid=10,started=now-45000,last=now,triage=tri)))
                for cols in [80,124]:
                    display,_,_=w.frame(cols,28,pid=10)
                    text='\n'.join(display)
                    self.assertIn('L%d  '%level,text)
                    self.assertIn('1/12',text)
                    self.assertTrue(all(w.width(x)<cols for x in display))
                    if lang=='en':self.assertNotRegex(text,'[一-龥]')
                    if level==3:self.assertIn('Thinking HIGH' if lang=='en' else '深度推理',text)
                    if level==2:self.assertIn('Fast mode' if lang=='en' else '快速诊断',text)
    def test_new_tools_and_sanitized_bilingual_audit(self):
        w=self.m
        rows=[dict(at=100,event='tier_changed',level=3,why='repeated'),
              dict(at=200,event='agent_tool',tool='compare_config'),
              dict(at=300,event='agent_result',tool='compare_config',facts={'policy':{'state':'failed','reason':'hidden_value'}}),
              dict(at=400,event='model_call',provider='deepseek',level=3,thinking=True)]
        for lang in ['zh','en']:
            w.set_language(lang)
            text=str(w.timeline(rows,0))
            self.assertIn('L3',text)
            self.assertIn('Compare baseline' if lang=='en' else '对比健康备份',text)
            self.assertNotIn('hidden_value',text)
            if lang=='en':self.assertNotRegex(text,'[一-龥]')
if __name__=='__main__':unittest.main()
