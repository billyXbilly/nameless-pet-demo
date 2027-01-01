"""Retest final mobile presentation fixes in Chromium SwiftShader."""
import os,json,threading,http.server,functools,base64,traceback
from pathlib import Path
from playwright.sync_api import sync_playwright
OUT=Path(os.environ.get('QA_OUTPUT','/workspace/shared/andrew-v7-evidence'));OUT.mkdir(exist_ok=True,parents=True)
D=Path(__file__).resolve().parents[1]/'dist'
os.environ['LD_LIBRARY_PATH']=os.getenv('LD_LIBRARY_PATH','/tmp')
s=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(D)))
threading.Thread(target=s.serve_forever,daemon=True).start()
r={'checks':[],'errors':[],'warnings':[],'renderer':'Chromium 143 ANGLE SwiftShader'}
def check(name,val,detail=None):
 r['checks'].append({'name':name,'pass_':bool(val),'detail':detail});print(name,val,str(detail)[:200],flush=True)
def shot(p,n):p.screenshot(path=str(OUT/n))
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/tmp/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--ignore-gpu-blocklist','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-proxy-server','--single-process','--in-process-gpu'])
 p=b.new_page(viewport={'width':390,'height':844},device_scale_factor=1)
 p.on('pageerror',lambda e:r['errors'].append(str(e)))
 p.on('console',lambda m:r['errors'].append(m.text) if m.type=='error' else None)
 try:
  p.goto(f'http://127.0.0.1:{s.server_port}/')
  p.wait_for_function('!!window.__namelessPet')
  p.wait_for_timeout(250)
  shot(p,'FINAL_mobile_home.png')
  for expr in ['calm','happy','curious','sleepy','sulky','angry']:
   p.locator(f'#expr-pill button[data-expr={expr}]').click();p.wait_for_timeout(550)
   check('emotion_'+expr,p.evaluate('window.__namelessPet.getState().expr')==expr)
  p.locator('#btn-camera').click();p.wait_for_timeout(500);shot(p,'FINAL_mobile_scan.png')
  check('scan_empty_help','사진 선택' in p.locator('#scan-status').inner_text())
  p.locator('#scan-demo').click()
  p.wait_for_function('window.__namelessPet.getState().objectCount >= 1')
  badge=p.locator('#ai-badge').inner_text()
  check('demo_label_truth','예시' in badge and 'AI 누끼' not in badge,badge)
  p.evaluate("""()=>{const a=window.__namelessPet;a._spawnDemo('mug',3);for(const o of a._physics.bodies)o.observed=true;a._pet._setState('idle',0);a._pet._thinkPause=999;}""")
  p.locator('#btn-evolve').click()
  p.wait_for_function('window.__namelessPet.getState().genomeStage===1 && window.__namelessPet.getState().objects.filter(x=>x.consumed).length===1')
  p.wait_for_timeout(450);shot(p,'FINAL_mobile_evolved.png')
  overlap=p.evaluate("""()=>{let a=document.querySelector('#kind-pill').getBoundingClientRect(),b=document.querySelector('#top-pill').getBoundingClientRect();return a.right>b.left&&b.right>a.left&&a.bottom>b.top&&b.bottom>a.top}""")
  check('top_pills_separate',not overlap)
  p.locator('#btn-battle').click()
  p.wait_for_function('window.__namelessPet.getState().battle?.active')
  p.wait_for_timeout(1600);shot(p,'FINAL_mobile_battle_ring.png')
  overlap=p.evaluate("""()=>{let a=document.querySelector('#battle-hp').getBoundingClientRect(),b=document.querySelector('#top-pill').getBoundingClientRect();return a.right>b.left&&b.right>a.left&&a.bottom>b.top&&b.bottom>a.top}""")
  check('battle_hp_separate',not overlap)
  spans=p.evaluate("""()=>{const a=window.__namelessPet,c=a._camera,v=c.position.clone();let xs=[];for(let i=0;i<72;i++){const t=i*Math.PI/36;v.set(2.5*Math.cos(t),.1,2.5*Math.sin(t)).project(c);xs.push(v.x);}return [Math.min(...xs),Math.max(...xs)]}""")
  check('ring_horizontal_fit',spans[0]>-1 and spans[1]<1,spans)
  p.wait_for_function('window.__namelessPet.getState().battle?.damage?.some(x=>x>0)',timeout=30000)
  check('collision',True,p.evaluate('window.__namelessPet.getState().battle'));shot(p,'FINAL_mobile_battle_hit.png')
  try:
   video=p.evaluate("""()=>new Promise((resolve,reject)=>{
      try{const stream=document.querySelector('#scene').captureStream(15), mime='video/webm;codecs=vp8',
      rec=new MediaRecorder(stream,{mimeType:mime}),chunks=[];rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
      rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());let r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(new Blob(chunks,{type:mime}))};rec.start();setTimeout(()=>rec.stop(),10000)}catch(e){reject(String(e))}
    })""")
   data=base64.b64decode(video);(OUT/'FINAL_battle_10s.webm').write_bytes(data);check('video',len(data)>1000,len(data))
  except Exception as e:r['warnings'].append(str(e))
  p.locator('#btn-battle').click();p.wait_for_timeout(300)
  check('exit_button',p.evaluate('window.__namelessPet.getState().battle') is None)
  p.set_viewport_size({'width':1280,'height':800});p.wait_for_timeout(800);shot(p,'FINAL_desktop_home.png')
  check('console_and_page_errors',not r['errors'],r['errors'])
 except Exception as e:r['fatal']=str(e);traceback.print_exc()
 finally:
  json.dump(r,open(OUT/'final-ui-report.json','w'),ensure_ascii=False,indent=2);b.close()
