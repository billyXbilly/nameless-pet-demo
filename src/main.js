import './style.css';

/* ================================================================== WebGL availability gate (v4 — Andrew P0)
   If the browser / VM cannot create a WebGL context, show a clean minimal fallback with a reload
   button instead of a blank white screen. The 3D app itself lives in ./app.js and is only loaded
   once the gate passes. */
function showWebGLFallback(detail, appError = false) {
  if (window.__webglFallbackShown) return;
  window.__webglFallbackShown = true;
  const el = document.getElementById('webgl-fallback');
  if (el) {
    el.classList.remove('hidden');
    if (appError) {
      el.querySelector('h1').textContent = '앱을 시작할 수 없어요';
      el.querySelector('p').textContent = '3D 환경은 확인됐지만 앱 실행 중 오류가 발생했어요. 다시 불러오기를 눌러 주세요.';
    }
  }
  const ui = document.getElementById('ui');
  if (ui) ui.style.display = 'none';
  const canvas = document.getElementById('scene');
  if (canvas) canvas.style.display = 'none';
  const btn = document.getElementById('webgl-reload');
  if (btn) btn.addEventListener('click', () => window.location.reload());
  if (detail) console.warn('[nameless-pet] WebGL unavailable:', detail);
}
window.__showWebGLFallback = showWebGLFallback;

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    const lose = gl.getExtension && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch (e) {
    return false;
  }
}

async function start() {
  if (!webglAvailable()) {
    showWebGLFallback('context probe failed');
    return;
  }
  try {
    await import('./app.js');
  } catch (err) {
    if (!window.__webglFallbackShown) {
      // the module failed before the renderer / scene came up → treat as a WebGL environment failure
      showWebGLFallback(err, true);
    }
  }
}

start();
