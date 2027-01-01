"""Actual WebGL captures (ANGLE SwiftShader, not concept renders).
Run after npm ci && npm run build. Set CHROMIUM_PATH and BASELINE_DIST.
No production network, no camera/mic recording; scan synthetic demo only.
"""
import os, json, threading, http.server, functools, time, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image
import numpy as np

OUT=Path(os.environ.get('QA_OUTPUT','/workspace/shared/andrew-v7-evidence'))
OUT.mkdir(parents=True,exist_ok=True)
ROOT=Path(__file__).resolve().parents[1]
BASE=Path(os.environ.get('BASELINE_DIST','/workspace/shared/andrew-v7-baseline-dist'))
os.environ['LD_LIBRARY_PATH']=os.environ.get('LD_LIBRARY_PATH','/tmp')
report={'baseline_commit':'cf2d4cb9ac987cf225b73c20405cb48524c54256','renderer':'Chromium 143 ANGLE SwiftShader desktop software WebGL','errors':[],'warnings':[],'checks':[],'screenshots':[]}
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
def serve(path):
    s=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(path)))
    threading.Thread(target=s.serve_forever,daemon=True).start()
    return f'http://127.0.0.1:{s.server_port}/'
def check(name,ok,detail=None):
    report['checks'].append(dict(name=name,pass_=bool(ok),detail=detail))
    print(name,ok, str(detail)[:300],flush=True)
def shot(page,name):
    page.screenshot(path=str(OUT/name),timeout=30000)
    report['screenshots'].append(name)
def wait(page,fn,timeout=30000):
    page.wait_for_function(fn,timeout=timeout)
def state(page):
    return page.evaluate('window.__namelessPet.getState()')
def openapp(page,url,w,h):
    page.set_viewport_size({'width':w,'height':h})
    page.goto(url, wait_until='load')
    wait(page,'window.__namelessPet || window.__webglFallbackShown')
    assert page.evaluate('!!window.__namelessPet && !window.__namelessPet._isGlLost()')
    page.wait_for_timeout(250)
def pose(page,kind,stage=0):
    page.evaluate("""({kind,stage})=>{
      const a=window.__namelessPet,p=a._pet;
      p.update=()=>{}; p.stopOnboarding(); p._setState('idle',0);p.greetWave=()=>false;
      for(const method of ['burst','dust','ring','update']) a._effects[method]=()=>{};
      a._symbols.pop=()=>{};a._symbols.update=()=>{};
      let g=a._baseGenome(123456,kind);
      for(let i=0;i<stage;i++) g=a._deriveGenome(g,[a._makeDemoSpec(['mug','box','bottle'][i],3)]);
      p.buildGenome(g);p.pos={x:0,z:0};p.baseY=0;p.hopY=0;p.hopT=1;p.hopPrep=0;
      p.yaw=0;p.targetYaw=0;p.squash=0;p.squashVel=0;p.tilt=0;p.tiltTarget=0;p.settle=0;
      p.exprOverride=null;p._pendingExpr=null;p.scaleExtra=1;p.breath=0;p.lookAt=null;
      p.root.position.set(0,0,0);p.root.rotation.set(0,0,0);
      a._controls.enableDamping=false;
      for(const o of a._scene.children) if(!o.isLight&&o!==p.root) o.visible=false;
      p.root.visible=true;
      document.querySelector('#ui').style.display='none';
      document.querySelector('#battle-hp').style.display='none';
      p._setExpr('calm',true);
      p._updateMotion(0.001,a._camera.position);
      p.creature.face.blinkVal=0;p.creature.face.setLook(0,0);p.creature.face.draw();
    }""",{'kind':kind,'stage':stage})
def camera(page,angle,expr='calm'):
    page.evaluate("""({angle,expr})=>{
      const a=window.__namelessPet,p=a._pet;
      const t=angle*Math.PI/180;
      a._setCam([2.6*Math.sin(t),0.49,2.6*Math.cos(t)],[0,0.38,0],true);
      p.creature.face.setExpr(expr,{instant:true});p.creature.face.setLook(0,0);
      p.creature.face.blinkVal=0;p.creature.face.draw();
      a._renderer.render(a._scene,a._camera);
    }""",{'angle':angle,'expr':expr})
    page.wait_for_timeout(60)
def foot_state(page):
    return page.evaluate("""()=>{
      const p=window.__namelessPet._pet,c=p.creature;
      const min=m=>{m.updateWorldMatrix(true,false);const e=m.matrixWorld.elements,v=m.geometry.attributes.position;
        let y=Infinity; for(let i=0;i<v.count;i++) y=Math.min(y,e[1]*v.getX(i)+e[5]*v.getY(i)+e[9]*v.getZ(i)+e[13]);return y;}
      const lineInterval=(m,x,z)=>{
        m.updateWorldMatrix(true,false);const v=m.geometry.attributes.position,idx=m.geometry.index,e=m.matrixWorld.elements,
          xyz=(i)=>{let a=v.getX(i),b=v.getY(i),c=v.getZ(i);return [e[0]*a+e[4]*b+e[8]*c+e[12],e[1]*a+e[5]*b+e[9]*c+e[13],e[2]*a+e[6]*b+e[10]*c+e[14]]};
        let ys=[];const count=idx?idx.count:v.count;
        for(let i=0;i<count;i+=3){const a=xyz(idx?idx.getX(i):i),b=xyz(idx?idx.getX(i+1):i+1),c=xyz(idx?idx.getX(i+2):i+2);
          const den=(b[2]-c[2])*(a[0]-c[0])+(c[0]-b[0])*(a[2]-c[2]);if(Math.abs(den)<1e-10)continue;
          const u=((b[2]-c[2])*(x-c[0])+(c[0]-b[0])*(z-c[2]))/den;
          const w=((c[2]-a[2])*(x-c[0])+(a[0]-c[0])*(z-c[2]))/den, q=1-u-w;
          if(Math.min(u,w,q)>=-1e-6)ys.push(u*a[1]+w*b[1]+q*c[1]);}
        return ys.length?[Math.min(...ys),Math.max(...ys)]:null;
      };
      const feet=c.limbs.filter(l=>l.role==='foot');
      const overlap=feet.map(l=>{l.mesh.updateWorldMatrix(true,false);const m=l.mesh.matrixWorld.elements,x=m[12],z=m[14];
        const a=lineInterval(l.mesh,x,z),b=c.bodyMeshes.map(m=>lineInterval(m,x,z)).filter(Boolean);
        return a&&b.length?Math.max(...b.map(v=>Math.min(v[1],a[1])-Math.max(v[0],a[0]))):null;});
      return {bodyMin:Math.min(...c.bodyMeshes.map(min)),footMin:feet.map(l=>min(l.mesh)),footBodyOverlap:overlap,supportPlane:p.baseY+p.hopY,
        dimensions:(()=>{const b=c.bodyMesh.geometry.boundingBox;return [b.max.x-b.min.x,b.max.z-b.min.z,b.max.y-b.min.y]})()};
    }""")
def pixel_mask(path):
    a=np.asarray(Image.open(path).convert('RGB')).astype('int16')
    bg=a[5,5,:]
    d=np.max(np.abs(a-bg),axis=2)
    return d>9
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/tmp/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--ignore-gpu-blocklist','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-proxy-server','--single-process','--in-process-gpu'])
    pg=b.new_page(viewport={'width':640,'height':640},device_scale_factor=1)
    pg.on('console',lambda m:report['errors' if m.type=='error' else 'warnings'].append({'type':m.type,'text':m.text[:300]}) if m.type in ('error','warning') else None)
    pg.on('pageerror',lambda e:report['errors'].append({'type':'pageerror','text':str(e)[:500]}))
    try:
        urls={'base':serve(BASE),'andrew':serve(ROOT/'dist')}
        for label,url in urls.items():
            openapp(pg,url,640,640)
            st=state(pg)
            check(label+'_webgl',not st['glLost'] and st['bg']=='#F5EFE6',{'bg':st['bg'],'glLost':st['glLost']})
            for kind,kname in [(0,'blue'),(1,'green'),(2,'grain'),(3,'cream')]:
                pose(pg,kind)
                fs=foot_state(pg)
                print('geometry',label,kname,fs,flush=True)
                report.setdefault('geometry',{})[label+'_'+kname]=fs
                for angl,name in [(0,'front'),(90,'right'),(180,'rear'),(270,'left')]:
                    camera(pg,angl);shot(pg,f'{label}_{kname}_{name}.png')
                if kind==3:
                    camera(pg,45);shot(pg,f'{label}_{kname}_threequarter.png')
        openapp(pg,urls['andrew'],640,640)
        for kind,kname in [(0,'blue'),(1,'green'),(2,'grain'),(3,'cream')]:
            pose(pg,kind)
            f=foot_state(pg);low=min([f['bodyMin']]+f['footMin'])
            check('support_'+kname,abs(low-0.002)<0.006,f)
            if f['footMin']:check('all_feet_'+kname,max(abs(v-0.002) for v in f['footMin'])<0.006 and all(o is not None and o>0 for o in f['footBodyOverlap']),f['footBodyOverlap'])
        pose(pg,3)
        for expr in ['calm','happy','curious','sleepy','sulky','angry']:
            camera(pg,0,expr);shot(pg,f'expr_{expr}.png')
        # Stage silhouettes measured under identical render conditions, no floor or shadow; pixel threshold documented.
        for stage in [1,2,3]:
            pose(pg,3,stage)
            for angl,name in [(0,'front'),(90,'right'),(180,'rear'),(270,'left')]:
                camera(pg,angl);shot(pg,f'andrew_cream_stage{stage}_{name}.png')
        for stage in [1,2,3]:
            vals=[]
            for name in ['front','right','rear','left']:
                a=pixel_mask(OUT/f'andrew_cream_{name}.png')
                c=pixel_mask(OUT/f'andrew_cream_stage{stage}_{name}.png')
                vals.append(round(float((a&c).sum()/max(1,(a|c).sum())),4))
            check(f'stage{stage}_silhouette_IoU',min(vals)>=(0.9 if stage==1 else 0.8),vals)
        # Real user entry point at mobile viewport. New page state in same origin cleared.
        pg.evaluate('localStorage.clear(); window.__skipUnloadSave=true')
        openapp(pg,urls['andrew'],390,844)
        shot(pg,'mobile_home.png')
        for expr in ['calm','happy','curious','sleepy','sulky','angry']:
            pg.locator(f'#expr-pill button[data-expr="{expr}"]').click()
            pg.wait_for_timeout(550)
            check('ui_expr_'+expr,state(pg)['expr']==expr,state(pg)['expr'])
        # Click happy and sample in-browser frame phases/support; no forced update.
        pg.locator('#expr-pill button[data-expr=happy]').click()
        motion=pg.evaluate("""()=> new Promise(resolve=>{
            const a=window.__namelessPet,points=[],t0=performance.now();
            function sample(){const m=a.getState().motion;points.push(m);if(performance.now()-t0<1900)requestAnimationFrame(sample);else resolve(points);}
            requestAnimationFrame(sample);
        })""")
        phases=sorted(set(m['phase'] for m in motion))
        grounderr=max(abs(m['supportY']-m['planeY']-0.002) for m in motion)
        check('hop_sequence',all(k in phases for k in ('prepare','air','landed')),{'phases':phases,'maxSupportError':grounderr,'maxHop':max(m['hopY'] for m in motion),'samples':len(motion)})
        check('motion_contact',grounderr<0.01,grounderr)
        # Real pointer tap + stroking: projection derived from mesh position, not a direct handler invocation.
        pg.evaluate("""()=>{const a=window.__namelessPet,p=a._pet;p.stopOnboarding();p._setState('idle',0);p._thinkPause=999;p.pos={x:-0.6,z:0.14};p.yaw=0;p.targetYaw=0;p.hopY=0;p.hopT=1;p.hopPrep=0;p.hopQueued=0;p.squash=0;p.squashVel=0;p.tilt=0;p.tiltTarget=0;p.baseY=0;p.exprOverride=null;p._setExpr('calm',true);a._setCam([.4,2.25,8.7],[.36,.34,.02],true);}""")
        pg.wait_for_timeout(250)
        px=pg.evaluate("""()=>{const a=window.__namelessPet,p=a._pet,v=p.root.position.clone();v.y+=p.bodyCenterY;v.project(a._camera);return [(v.x*.5+.5)*innerWidth,(-v.y*.5+.5)*innerHeight]}""")
        pg.mouse.click(*px);pg.wait_for_timeout(300)
        tapped=pg.evaluate('window.__namelessPet._pet.pokeTimes.length')
        check('actual_pointer_tap',tapped>0,{'pokeCount':tapped,'point':px})
        pg.wait_for_timeout(1300)
        px=pg.evaluate("""()=>{const a=window.__namelessPet,p=a._pet,v=p.root.position.clone();v.y+=p.bodyCenterY;v.project(a._camera);return [(v.x*.5+.5)*innerWidth,(-v.y*.5+.5)*innerHeight]}""")
        pg.mouse.move(*px);pg.mouse.down();pg.wait_for_timeout(120);pg.mouse.move(px[0]+35,px[1],steps=5);pg.mouse.up();pg.wait_for_timeout(250)
        log=pg.evaluate('window.__namelessPet._pet.voiceLog')
        check('actual_pointer_stroke',any(x['kind']=='praise' for x in log),log[-3:])
        # Real scan overlay & synthetic reconstruction button, no real camera permissions.
        pg.locator('#btn-camera').click();pg.wait_for_timeout(450);shot(pg,'mobile_scan_overlay.png')
        pg.locator('#scan-demo').click()
        wait(pg,'window.__namelessPet.getState().objectCount >= 1')
        st=state(pg);check('actual_scan_demo',st['lastScan']['method']=='hull3',st['lastScan'])
        # To isolate evolution selection semantics, make two observed demo specs by debug hook (not camera input).
        pg.evaluate("""()=>{const a=window.__namelessPet;a._spawnDemo('mug',3);for(const o of a._physics.bodies){o.observed=true;}a._pet._setState('idle',0);a._pet._thinkPause=999;}""")
        pg.locator('#btn-evolve').click()
        wait(pg,'window.__namelessPet.getState().genomeStage===1 && window.__namelessPet.getState().objects.filter(x=>x.consumed).length===1')
        st=state(pg);check('one_observed_one_feature',st['morphology']['features']==1 and st['objectCount']==2 and sum(x['consumed'] for x in st['objects'])==1,st['objects'])
        shot(pg,'mobile_evolved.png')
        # Actual battle button and runtime state, observe hits, no promise of full match fairness.
        pg.wait_for_timeout(1200)
        pg.locator('#btn-battle').click()
        wait(pg,'window.__namelessPet.getState().battle?.active')
        shot(pg,'mobile_battle_entry.png')
        try:
            wait(pg,'window.__namelessPet.getState().battle?.damage?.some(x=>x>0)',30000)
            snap=state(pg)['battle'];check('battle_collision',True,snap)
            shot(pg,'mobile_battle_hit.png')
            try:
                import base64
                video=pg.evaluate("""()=>new Promise((resolve,reject)=>{
                  try{
                    const stream=document.querySelector('#scene').captureStream(15);
                    const mime=MediaRecorder.isTypeSupported('video/webm;codecs=vp8')?'video/webm;codecs=vp8':'video/webm';
                    const rec=new MediaRecorder(stream,{mimeType:mime});const chunks=[];
                    rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
                    rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());let r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(new Blob(chunks,{type:mime}));};
                    rec.start();setTimeout(()=>rec.stop(),10000);
                  }catch(e){reject(String(e))}
                })""")
                data=base64.b64decode(video);(OUT/'battle_actual_10s.webm').write_bytes(data)
                check('battle_video_10s',len(data)>1000,{'bytes':len(data),'audio':False})
            except Exception as e:report['warnings'].append({'type':'video','text':str(e)})
        except Exception as e:check('battle_collision',False,str(e))
        pg.locator('#btn-battle').click();pg.wait_for_timeout(300)
        check('battle_exit',state(pg)['battle'] is None,state(pg)['battle'])
        pg.set_viewport_size({'width':1280,'height':800})
        pg.wait_for_timeout(700);shot(pg,'desktop_home.png')
        check('console_errors',not report['errors'],report['errors'])
    except Exception as e:
        report['fatal']=str(e)
        traceback.print_exc()
        try:shot(pg,'failure.png')
        except: pass
    finally:
        json.dump(report,open(OUT/'qa-report.json','w'),indent=2,ensure_ascii=False)
        b.close()
