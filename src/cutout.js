import { clamp } from './utils.js';
import { cropGeom } from './photo.js';

/* ================================================================== v6 on-device AI (Method A+)
   ZERO server cost, ZERO upload: the models are fetched once from public CDNs by the browser and run
   locally in WASM through transformers.js.

     engine   @huggingface/transformers 3.7.5 (Apache-2.0)   → lazy-imported from jsDelivr on first capture
     cutout   onnx-community/ormbg-ONNX   (Apache-2.0, ISNet architecture, q8 ≈ 44 MB)
              → per-pixel alpha matte of the lassoed photo (background removal)
     recogn.  onnx-community/mobilenet_v2_1.0_224 (ImageNet-1k MobileNetV2; weights Apache-2.0/BSD-3, fp32 ≈ 14 MB)
              → real object label ("coffee mug", "pot, flowerpot", "orange", …)

   LICENSE NOTES (why these): BRIA RMBG-1.4 / RMBG-2.0 are NON-COMMERCIAL and are NOT used here;
   @imgly/background-removal (v5) is AGPL-3.0 and is NOT used here. ORMBG is Apache-2.0, transformers.js
   is Apache-2.0, MobileNetV2 (Google, torchvision port) is Apache-2.0 / BSD-3-Clause.

   NO SILENT FALLBACK: every stage updates a public status object (`ai`) that the UI renders as a
   progress bar / badge. If the engine or model cannot be loaded or times out, the phase becomes
   'failed' and the badge reads exactly `AI offline · fallback` — the classic colour cutout is then
   used, and the UI says so. */

export const AI_ENGINE = {
  lib: '@huggingface/transformers@3.7.5 (Apache-2.0)',
  seg: 'onnx-community/ormbg-ONNX · ISNet q8 ≈44MB (Apache-2.0)',
  cls: 'onnx-community/mobilenet_v2_1.0_224 · fp32 ≈14MB (Apache-2.0 / BSD-3)',
};

export const ai = {
  phase: 'idle', // idle | runtime | seg-model | segment | cls-model | classify | done | failed
  pct: 0,           // 0..100 while a model downloads, null while inferring
  label: null,      // cleaned top-1 label of the last capture
  labelRaw: null,   // raw label string
  score: 0,
  template: null,   // template the label mapped to (or null)
  templateSource: null, // 'ai-label' | 'shape-heuristic' | 'ai-label+heuristic'
  cutout: null,     // 'ai-matte' | 'canvas-fallback'
  error: null,
  offline: false,   // engine is dead for this session
  history: [],
  t0: 0,
  lastMs: 0,
  listeners: new Set(),
};

export function subscribeAI(fn) {
  ai.listeners.add(fn);
  try { fn(ai); } catch (e) { /* ignore */ }
  return () => ai.listeners.delete(fn);
}
function emit(patch) {
  Object.assign(ai, patch);
  for (const fn of ai.listeners) { try { fn(ai); } catch (e) { /* ignore */ } }
}
function pushHistory(entry) {
  ai.history.push({ at: Date.now(), ...entry });
  if (ai.history.length > 12) ai.history.shift();
}

/* ------------------------------------------------------------------ imageNet label → template mapping */
/* templates: cylinder_pot · cup_handle · box · sphere · tall_bottle · flat_card (fallback: inflate) */
const LABEL_RULES = [
  ['cup_handle', ['coffee mug', 'cup', 'teacup', 'mug', 'eggnog']],
  ['cylinder_pot', ['pot', 'flowerpot', 'potted plant', 'pot plant', 'vase', 'planter']],
  ['tall_bottle', ['bottle', 'water jug', 'jug', 'pitcher', 'flask', 'beer glass', 'wine bottle', 'pop bottle', 'soda bottle', 'whiskey jug', 'milk can', 'soap dispenser']],
  ['box', ['carton', 'crate', 'packet', 'box', 'chest', 'mailbox']],
  ['flat_card', ['book jacket', 'book', 'comic book', 'notebook', 'envelope', 'cellular telephone', 'cellular phone', 'cellphone', 'mobile phone', 'remote control', 'remote', 'hand-held computer', 'ipod']],
  ['sphere', ['granny smith', 'orange', 'lemon', 'fig', 'apple', 'pomegranate', 'bell pepper', 'sports ball', 'basketball', 'volleyball', 'soccer ball', 'tennis ball', 'baseball', 'ping-pong ball', 'golf ball', 'croquet ball', 'ball', 'mushroom']],
];

function tokenMatch(token, word) {
  if (token === word) return true;
  if (token.startsWith(word + ' ')) return true;
  if (token.endsWith(' ' + word)) return true;
  if (token.includes(' ' + word + ' ')) return true;
  if (word.includes(' ') && token.includes(word)) return true;
  return false;
}

/** real ImageNet label → one of the 6 semi-dot templates (or null when no rule fits) */
export function mapLabelToTemplate(label) {
  if (!label) return null;
  const tokens = String(label).toLowerCase().split(/[,/]/).map((s) => s.trim()).filter(Boolean);
  for (const [tpl, words] of LABEL_RULES) {
    for (const w of words) {
      if (tokens.some((t) => tokenMatch(t, w))) return tpl;
    }
  }
  return null;
}

/** clean display label: first synonym, title-cased ("coffee mug", "pot · flowerpot") */
export function cleanLabel(label) {
  if (!label) return '';
  return String(label).split(',')[0].trim();
}

/* ------------------------------------------------------------------ template name for an analysed object
   AI label wins when it mapped; otherwise a silhouette-shape heuristic keeps the toy usable without AI. */
export function templateName(analysis) {
  if (!analysis) return 'inflate';
  if (analysis._template) return analysis._template;
  if (analysis.aiTemplate) return analysis.aiTemplate;
  const aspect = clamp(analysis.aspect ?? 1, 0.2, 5);          // w / h
  const circ = clamp(analysis.circularity ?? analysis.roundness ?? 0.4, 0, 1);
  const fill = clamp(analysis.fillRatio ?? 0.5, 0, 1);
  const elong = clamp(analysis.elongation ?? Math.max(aspect, 1 / aspect), 1, 4);

  if (circ >= 0.72 && fill >= 0.62 && elong <= 1.35) return 'sphere';
  if (fill >= 0.68 && circ <= 0.68 && elong <= 2.7) return 'box';
  if (aspect <= 0.86 && fill >= 0.36 && elong <= 2.7) return 'tall_bottle';
  if (aspect >= 1.28 && fill >= 0.58) return 'flat_card';
  if (aspect <= 1.32 && fill >= 0.40 && circ >= 0.40) return 'cylinder_pot';
  return 'inflate';
}

/* ------------------------------------------------------------------ lazy on-device engine */
let libPromise = null;
let segPromise = null;
let clsPromise = null;
let engineDead = false;
let chain = Promise.resolve();

function withTimeout(promise, ms, tag) {
  let timer = null;
  const t = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(tag + ' timeout after ' + Math.round(ms / 1000) + 's')), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

/* v8.2 Cancel: race a long await against the caller's cancel flag so an aborted capture returns
   immediately instead of holding the serial AI queue until a model download / inference finishes. */
const CANCELLED = { __cancelled: true };
function abortable(promise, isCancelled) {
  if (!isCancelled) return promise;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setInterval(() => {
      if (settled) return;
      let c = false;
      try { c = !!isCancelled(); } catch (e) { c = false; }
      if (c) { settled = true; clearInterval(timer); resolve(CANCELLED); }
    }, 120);
    promise.then(
      (v) => { if (!settled) { settled = true; clearInterval(timer); resolve(v); } },
      (e) => { if (!settled) { settled = true; clearInterval(timer); reject(e); } }
    );
  });
}

async function getLib() {
  if (!libPromise) {
    libPromise = (async () => {
      emit({ phase: 'runtime', pct: 0 });
      const mod = await withTimeout(
        import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5'),
        30000, 'runtime'
      );
      if (mod && mod.env) {
        mod.env.allowLocalModels = false;
        // v8.2: run the ONNX WASM session in a worker thread so model init + inference do not freeze the
        // UI (spinner, step text and the elapsed-seconds counter keep ticking while the AI runs). If the
        // worker proxy cannot start, the engine simply falls back to the same on-device pipeline in-thread.
        try {
          const ws = mod.env.backends && mod.env.backends.onnx && mod.env.backends.onnx.wasm;
          if (ws && typeof ws === 'object' && 'proxy' in ws) ws.proxy = true;
        } catch (e) { /* keep default in-thread execution */ }
      }
      return mod;
    })();
  }
  return libPromise;
}

function modelProgress(baseTag) {
  return (d) => {
    if (!d) return;
    if (d.status === 'progress' && typeof d.progress === 'number' && d.file && d.file.endsWith('.onnx')) {
      emit({ phase: baseTag, pct: clamp(Math.round(d.progress), 0, 100) });
    } else if (d.status === 'initiate' && d.file && d.file.endsWith('.onnx')) {
      emit({ phase: baseTag, pct: 0 });
    }
  };
}

async function getSeg(mod) {
  if (!segPromise) {
    segPromise = (async () => {
      emit({ phase: 'seg-model', pct: 0 });
      const pipe = await withTimeout(
        mod.pipeline('background-removal', 'onnx-community/ormbg-ONNX', {
          dtype: 'q8', progress_callback: modelProgress('seg-model'),
        }),
        120000, 'seg-model'
      );
      return pipe;
    })();
  }
  return segPromise;
}

/* The pipelines stay loaded for the session: reloading a model into a fresh WASM session each capture
   makes onnxruntime-web grow its WASM heap until the next model execution fails, so both models are
   created once and reused (transformers.js also keeps the weight files in the browser Cache API). */

async function getCls(mod) {
  if (!clsPromise) {
    clsPromise = (async () => {
      emit({ phase: 'cls-model', pct: 0 });
      // fp32: the q8 MobileNetV2 export gives garbage labels; fp32 is ~14 MB and accurate
      const pipe = await withTimeout(
        mod.pipeline('image-classification', 'onnx-community/mobilenet_v2_1.0_224', {
          dtype: 'fp32', progress_callback: modelProgress('cls-model'),
        }),
        90000, 'cls-model'
      );
      return pipe;
    })();
  }
  return clsPromise;
}

/** shared ImageNet top-k → clean label + template mapping */
function labelFromCls(res) {
  const list = Array.isArray(res) ? res : [res];
  const top = list[0];
  if (!(top && top.label)) return null;
  const out = { labelRaw: top.label, label: cleanLabel(top.label), score: +Number(top.score || 0).toFixed(3), template: null };
  // the label is trusted when it is the top hit with a sane confidence; otherwise scan top-3 weakly
  let tpl = out.score >= 0.12 ? mapLabelToTemplate(top.label) : null;
  if (!tpl) {
    for (const c of list.slice(1, 3)) {
      if (c && c.score >= 0.08) { const t = mapLabelToTemplate(c.label); if (t) { tpl = t; break; } }
    }
  }
  out.template = tpl;
  return out;
}

/**
 * v8.2: name the TAPPED object only — the tap-selected silhouette's tight crop goes through the same
 * on-device MobileNetV2 classifier (the full-frame label was often another object in the photo, e.g.
 * a bottle next to a mug was still named "coffee mug"). Returns null on any failure (never throws).
 */
export async function classifyTapObject(srcCanvas, polygon, maskCanvas, opts = {}) {
  const isCancelled = typeof opts.isCancelled === 'function' ? opts.isCancelled : null;
  if (engineDead || !srcCanvas || !maskCanvas) return null;
  try {
    const G = cropGeom(srcCanvas.width, srcCanvas.height, polygon);
    if (!G) return null;
    const { cx0, cy0, scale, w, h } = G;
    const mc = document.createElement('canvas');
    mc.width = w; mc.height = h;
    const mctx = mc.getContext('2d', { willReadFrequently: true });
    mctx.imageSmoothingEnabled = false;
    mctx.drawImage(maskCanvas, 0, 0, w, h);
    const md = mctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = 0, maxY = 0, cnt = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (md[(y * w + x) * 4 + 0] <= 127) continue;
        cnt++;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (cnt < 24) return null;
    // crop bbox → source pixels with an 8 % margin so the object is not clipped for the classifier
    const padX = (maxX - minX + 1) * 0.08, padY = (maxY - minY + 1) * 0.08;
    const sx0 = clamp(Math.floor(cx0 + (minX - padX) / scale), 0, srcCanvas.width - 1);
    const sy0 = clamp(Math.floor(cy0 + (minY - padY) / scale), 0, srcCanvas.height - 1);
    const sx1 = clamp(Math.ceil(cx0 + (maxX + 1 + padX) / scale), 1, srcCanvas.width);
    const sy1 = clamp(Math.ceil(cy0 + (maxY + 1 + padY) / scale), 1, srcCanvas.height);
    const sw = Math.max(8, sx1 - sx0), sh = Math.max(8, sy1 - sy0);
    const MAXS = 320;
    const s = Math.min(1, MAXS / Math.max(sw, sh));
    const crop = document.createElement('canvas');
    crop.width = Math.max(8, Math.round(sw * s));
    crop.height = Math.max(8, Math.round(sh * s));
    const cctx = crop.getContext('2d');
    cctx.imageSmoothingEnabled = true; cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(srcCanvas, sx0, sy0, sw, sh, 0, 0, crop.width, crop.height);

    const mod = await abortable(getLib(), isCancelled);
    if (mod === CANCELLED) return null;
    const cls = await abortable(getCls(mod), isCancelled);
    if (cls === CANCELLED) return null;
    emit({ phase: 'classify', pct: null });
    const res = await abortable(withTimeout(cls(crop, { topk: 5 }), 30000, 'classify'), isCancelled);
    if (res === CANCELLED) return null;
    const info = labelFromCls(res);
    if (!info) return null;
    emit({ phase: 'done', pct: 100, label: info.label, labelRaw: info.labelRaw, score: info.score, template: info.template, cutout: ai.cutout || 'ai-matte', error: null, offline: false });
    pushHistory({ ok: true, stage: 'tap-classify', label: info.label, score: info.score, template: info.template });
    return info;
  } catch (err) {
    return null;
  }
}

function maskFromSegOutput(out) {
  const o = Array.isArray(out) ? out[0] : out;
  if (!o || !o.data) throw new Error('empty segmentation output');
  const w = o.width, h = o.height, ch = o.channels || 4;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(w, h);
  let on = 0, minA = 255, maxA = 0;
  for (let i = 0; i < w * h; i++) {
    // background-removal pipeline returns the image with the matte in the alpha channel
    const a = o.data[i * ch + (ch - 1)];
    if (a < minA) minA = a; if (a > maxA) maxA = a;
    const on255 = a >= 128 ? 255 : 0;
    if (on255) on++;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = on255;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const frac = on / (w * h);
  if (frac < 0.015 || frac > 0.99) throw new Error('matte covers ' + Math.round(frac * 100) + '% of the crop');
  return cv;
}

/* extract the padded lasso bounding box from the full frame — the same crop analyzeLasso works on */
function photoCropOf(srcCanvas, polygon) {
  const SW = srcCanvas.width, SH = srcCanvas.height;
  let minX = SW, minY = SH, maxX = 0, maxY = 0;
  for (const [px, py] of polygon) {
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
  }
  minX = clamp(Math.floor(minX), 0, SW - 1); minY = clamp(Math.floor(minY), 0, SH - 1);
  maxX = clamp(Math.ceil(maxX), 1, SW); maxY = clamp(Math.ceil(maxY), 1, SH);
  const bw0 = maxX - minX, bh0 = maxY - minY;
  if (bw0 < 12 || bh0 < 12) return null;
  const padPx = Math.max(6, Math.round(Math.min(bw0, bh0) * 0.1));
  const cx0 = clamp(minX - padPx, 0, SW - 1), cy0 = clamp(minY - padPx, 0, SH - 1);
  const cx1 = clamp(maxX + padPx, 1, SW), cy1 = clamp(maxY + padPx, 1, SH);
  const bwC = Math.max(12, cx1 - cx0), bhC = Math.max(12, cy1 - cy0);
  const MAX = 420;
  const scale = Math.min(1, MAX / Math.max(bwC, bhC));
  const w = Math.max(12, Math.round(bwC * scale));
  const h = Math.max(12, Math.round(bhC * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, cx0, cy0, bwC, bhC, 0, 0, w, h);
  return cv;
}

/**
 * Full on-device AI pass for one lassoed photo.
 * Resolves with { maskCanvas, label, labelRaw, score, template, cutout:'ai-matte'|'canvas-fallback', error }.
 * Never throws. Updates the shared `ai` status object at every stage (for the UI).
 */
export async function analyzeWithAI(srcCanvas, polygon, analyzeLasso, opts = {}) {
  const isCancelled = typeof opts.isCancelled === 'function' ? opts.isCancelled : null;
  const run = async () => {
    const t0 = performance.now();
    ai.t0 = t0;
    const result = { maskCanvas: null, label: null, labelRaw: null, score: 0, template: null, cutout: 'canvas-fallback', error: null, cancelled: false };
    const bail = (stage) => {
      result.cancelled = true;
      result.error = 'cancelled';
      emit({ phase: 'idle', pct: null });
      pushHistory({ ok: false, stage: stage + ' (cancelled)' });
      return result;
    };
    if (engineDead) {
      emit({ phase: 'failed', pct: null, error: 'engine offline', offline: true, cutout: 'canvas-fallback', t0 });
      result.error = 'engine offline';
      return result;
    }
    const photo = photoCropOf(srcCanvas, polygon);
    if (!photo) { emit({ phase: 'failed', error: 'empty lasso', pct: null, t0 }); result.error = 'empty lasso'; return result; }

    let mod;
    try {
      mod = await abortable(getLib(), isCancelled);
      if (mod === CANCELLED) return bail('runtime');
    } catch (err) {
      engineDead = true;
      result.error = String(err && err.message || err);
      emit({ phase: 'failed', pct: null, error: result.error, offline: true, cutout: 'canvas-fallback', lastMs: Math.round(performance.now() - t0) });
      pushHistory({ ok: false, stage: 'runtime', error: result.error });
      return result;
    }

    // ---- 1) cutout matte
    try {
      const seg = await abortable(getSeg(mod), isCancelled);
      if (seg === CANCELLED) return bail('seg-model');
      emit({ phase: 'segment', pct: null });
      const out = await abortable(withTimeout(seg(photo), 90000, 'segment'), isCancelled);
      if (out === CANCELLED) return bail('segment');
      result.maskCanvas = maskFromSegOutput(out);
      result.cutout = 'ai-matte';
    } catch (err) {
      result.error = String(err && err.message || err);
      // a model-download failure kills the engine for this session; an inference hiccup does not
      if (/seg-model/.test(result.error)) { engineDead = true; }
    }
    if (isCancelled && isCancelled()) return bail('after-segment');

    // ---- 2) real object label (also runs when the matte failed — shape still gets the AI label)
    if (!opts.skipLabel) {
      try {
        const cls = await abortable(getCls(mod), isCancelled);
        if (cls === CANCELLED) return bail('cls-model');
        emit({ phase: 'classify', pct: null });
        const res = await abortable(withTimeout(cls(photo, { topk: 5 }), 30000, 'classify'), isCancelled);
        if (res === CANCELLED) return bail('classify');
        const info = labelFromCls(res);
        if (info) {
          result.labelRaw = info.labelRaw;
          result.label = info.label;
          result.score = info.score;
          result.template = info.template;
        }
      } catch (err) {
        if (!result.error) result.error = String(err && err.message || err);
        if (/cls-model/.test(result.error)) { engineDead = true; }
      }
    }

    const ms = Math.round(performance.now() - t0);
    if (result.cutout === 'ai-matte' || result.label) {
      emit({
        phase: 'done', pct: 100, label: result.label, labelRaw: result.labelRaw, score: result.score,
        template: result.template, cutout: result.cutout, error: result.error, offline: false, lastMs: ms,
      });
      pushHistory({ ok: true, label: result.label, score: result.score, template: result.template, cutout: result.cutout, ms });
    } else {
      emit({ phase: 'failed', pct: null, error: result.error || 'AI failed', offline: engineDead, cutout: 'canvas-fallback', lastMs: ms, label: null, template: null });
      pushHistory({ ok: false, stage: 'segment/classify', error: result.error, ms });
    }
    return result;
  };
  // serialize captures (one AI job at a time)
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}

export function aiDebug() {
  return {
    phase: ai.phase, pct: ai.pct, label: ai.label, labelRaw: ai.labelRaw, score: ai.score,
    template: ai.template, cutout: ai.cutout, error: ai.error, offline: ai.offline,
    lastMs: ai.lastMs, history: ai.history.slice(-6), engine: AI_ENGINE,
  };
}
