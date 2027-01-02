import './style.css';

/* ================================================================== WebGL availability gate (v4 — Andrew P0)
   If the browser / VM cannot create a WebGL context, show a clean minimal fallback with a reload
   button instead of a blank white screen. The 3D app itself lives in ./app.js and is only loaded
   once the gate passes. */
function showWebGLFallback(detail) {
  if (window.__webglFallbackShown) return;
  window.__webglFallbackShown = true;
  const el = document.getElementById('webgl-fallback');
  if (el) el.classList.remove('hidden');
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
  // v8.5 debug / proof flag: ?facerig=preview → 3D face-parts engine preview on blank clay test blobs
  const params = new URLSearchParams(location.search);
  if (params.get('facerig') === 'preview') {
    try {
      const m = await import('./facerig_preview.js');
      m.mountFacerigPreview();
    } catch (err) {
      showWebGLFallback(err);
    }
    return;
  }
  // v9.0 review flag: ?claylib=preview → the 12 smooth matte-clay props laid out on the beige studio floor
  if (params.get('claylib') === 'preview') {
    try {
      const m = await import('./claylib_preview.js');
      await m.mountClayLibPreview();
    } catch (err) {
      showWebGLFallback(err);
    }
    return;
  }
  try {
    await import('./app.js');
  } catch (err) {
    if (!window.__webglFallbackShown) {
      // the module failed before the renderer / scene came up → treat as a WebGL environment failure
      showWebGLFallback(err);
    }
  }
}

start();
