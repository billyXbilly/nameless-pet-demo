import { clamp, hashString } from './utils.js';

/* ==================================================================
   Voice reaction — Web Speech API (ko-KR), browser-local, zero server.
   The pet NEVER speaks or shows text: every recognized Korean utterance
   is mapped (rule-based + current pet state / preference / owned objects)
   to a body-only gesture.
================================================================== */

function hexToHsvRaw(hex) {
  const v = parseInt(String(hex).replace('#', ''), 16);
  const r = ((v >> 16) & 255) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6; if (h < 0) h += 1;
  }
  return { h, s: mx === 0 ? 0 : d / mx, v: mx };
}

function colorDist(a, b) {
  const A = parseInt(String(a).replace('#', ''), 16), B = parseInt(String(b).replace('#', ''), 16);
  return (Math.abs(((A >> 16) & 255) - ((B >> 16) & 255))
    + Math.abs(((A >> 8) & 255) - ((B >> 8) & 255))
    + Math.abs((A & 255) - (B & 255))) / 765;
}

function evaluateWant(text, ctx, res) {
  res.intent = 'want';
  const camObj = ctx.cameraOpen ? ctx.cameraHint : null;
  const target = camObj || ctx.target || null;
  const state = ctx.petState || 'idle';
  if (!target) {
    const bad = ['grumpy', 'sleep', 'evolveCharge'].includes(state);
    const good = ['delight', 'proud', 'evolveReady', 'idle', 'play', 'evolved', 'inspect', 'approach'].includes(state);
    if (bad) { res.gesture = 'no'; res.decision = 'no'; res.reason = 'mood-tired'; }
    else if (good) { res.gesture = 'yes'; res.decision = 'yes'; res.reason = 'mood-happy'; }
    else { res.gesture = 'unsure'; res.decision = 'unsure'; res.reason = 'no-target'; }
    return res;
  }
  const c0 = (target.colors && target.colors[0]) || '#cccccc';
  const hsv = hexToHsvRaw(c0);
  const sat = target.saturation ?? hsv.s;
  const bright = target.brightness ?? hsv.v;
  const round = target.roundness ?? 0.5;
  const spike = target.spikiness ?? 0.1;
  const food = !!target.foodLike;
  const owned = ctx.attachedColors || [];
  const dup = owned.some((c) => colorDist(c, c0) < 0.13);

  let score = 0.5
    + (sat * bright - 0.22) * 0.55
    + (round - 0.45) * 0.22
    - spike * 0.35
    + (food ? 0.12 : 0)
    + (camObj && target.salience > 0.8 ? 0.1 : 0);
  if (['grumpy', 'sleep', 'evolveCharge'].includes(state)) score -= 0.14;
  if (['delight', 'evolveReady', 'proud', 'play'].includes(state)) score += 0.05;

  res.score = +clamp(score, 0, 1).toFixed(2);
  res.color = c0;
  res.targetId = target.id || 'scene';
  res.foodLike = food;

  if (dup) { res.gesture = 'no'; res.decision = 'no'; res.reason = 'already-have'; return res; }
  if (score >= 0.58) { res.gesture = 'yes'; res.decision = 'yes'; res.reason = 'likes'; return res; }
  if (score <= 0.42) { res.gesture = 'no'; res.decision = 'no'; res.reason = 'dislikes'; return res; }
  // deterministic tie-break → same question about the same thing gets the same answer
  const h = hashString(String(target.fingerprint || target.id || c0)) % 100;
  if (h < 48) { res.gesture = 'yes'; res.decision = 'yes'; res.reason = 'tie-yes'; }
  else if (h < 76) { res.gesture = 'unsure'; res.decision = 'unsure'; res.reason = 'unsure'; }
  else { res.gesture = 'no'; res.decision = 'no'; res.reason = 'tie-no'; }
  return res;
}

export function classifyUtterance(text, ctx = {}) {
  const raw = String(text || '').trim();
  const t = raw.replace(/\s+/g, ' ');
  const c = t.replace(/[\s.,!?~·'"“”]/g, '');
  const has = (re) => re.test(c);
  const res = { text: raw, intent: 'general', gesture: 'listen', decision: null, reason: null };

  if (!c) return res;

  // actions
  if (has(/(싸우자|싸울래|싸워|붙자|붙어|한판|도전|결투|승부)/)) { res.intent = 'action'; res.gesture = 'fight'; return res; }
  if (has(/(놀자|놀아|같이놀|놀래|심심)/)) { res.intent = 'action'; res.gesture = 'play'; return res; }
  if (has(/(잘자|자자|자라|재워|굿나잇|자야겠)/)) { res.intent = 'action'; res.gesture = 'sleep'; return res; }
  if (has(/(일어나|기지개|일어|깨워|깨자)/)) { res.intent = 'action'; res.gesture = 'stretch'; return res; }
  if (has(/(안녕|하이|반가워|좋은아침|안녕하세요|헬로|하잉)/)) { res.intent = 'greet'; res.gesture = 'greet'; return res; }

  // praise
  if (has(/(잘했|잘한다|잘하는데|귀여|귀엽|최고|고마|고맙|사랑해|착하|예뻐|이뻐|멋지|멋있|똑똑|대단|짱|굿|기특|천재|훌륭|사랑|귀욤|예쁘)/)) {
    res.intent = 'praise'; res.gesture = 'praise'; return res;
  }
  // teasing → anger puff
  if (has(/(바보|멍청|못생|징그|혐오|꺼져|닥쳐|나빠|못됐|미워|밉상|똥|쪼다|한심)/)) {
    res.intent = 'tease'; res.gesture = 'anger'; return res;
  }
  // scolding → sulk (question form about an object falls through to want evaluation)
  if (has(/(안돼|안되|하지마|그만|혼나|혼내|조용|시끄|가만|멈춰|반성|싫어|화났|화나|삐쳐|잘못했|그러지마)/)) {
    const questionAboutThing = has(/(이거|저거|그거|이것|저것|그것|어때)/) || /[?？]/.test(t);
    if (!questionAboutThing) { res.intent = 'scold'; res.gesture = 'sulk'; return res; }
  }
  // want / offer / opinion question → preference evaluation from real state
  const wantRe = /(갖고싶|가지고싶|가질래|가질수|원해|원하|필요해|필요하|줄까|줄래|줄게|어때|어떄|먹을래|먹고싶|먹어볼|먹어도|쓸래|써볼|써도|해볼까|해볼래|할래|사줄|사줄까|사도|가져도|가져갈래|만져도|만질래|볼래|들어볼래|입어볼래|신어볼래|이거|저거|그거|이것|저것|그것|좋아|괜찮아|마음에들어|맛있|쓰고싶|해줄까|해줄래|줘도)/;
  if (wantRe.test(c)) return evaluateWant(raw, ctx, res);

  return res; // general → curious listen
}

export class VoiceController {
  constructor({ getContext, onResult, onStateChange, audio }) {
    this.getContext = getContext || (() => ({}));
    this.onResult = onResult || null;
    this.onStateChange = onStateChange || null;
    this.audio = audio;
    this.listening = false;
    this.blocked = false;
    this.last = null;
    this.history = [];
    this.rec = null;
    this._stopRequested = false;
    this._idleTimer = 0;
    this._restartTimer = 0;
    this._lastText = '';
    this._lastTextAt = 0;
    this.attempted = false;
  }

  static isSupported() {
    return typeof window !== 'undefined' && typeof (window.SpeechRecognition || window.webkitSpeechRecognition) === 'function';
  }

  get supported() { return VoiceController.isSupported(); }

  toggle() {
    if (this.listening) { this.stop(); return false; }
    return this.start();
  }

  start() {
    if (this.listening) return true;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (typeof SR !== 'function') { this.unsupported = true; this._emit(); return false; }
    this.attempted = true;
    let rec;
    try { rec = new SR(); } catch (e) { this.unsupported = true; this._emit(); return false; }
    this.rec = rec;
    this.unsupported = false;
    this.blocked = false;
    this._stopRequested = false;
    try {
      rec.lang = 'ko-KR';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
    } catch (e) { /* ignore */ }
    rec.onresult = (ev) => this._onResult(ev);
    rec.onerror = (ev) => this._onError(ev);
    rec.onend = () => this._onEnd();
    try { rec.start(); } catch (e) { /* InvalidStateError etc. */ }
    this.listening = true;
    this._armIdleTimer();
    this._emit();
    return true;
  }

  stop() {
    this.listening = false;
    this._stopRequested = true;
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = 0; }
    if (this._restartTimer) { clearTimeout(this._restartTimer); this._restartTimer = 0; }
    try { if (this.rec) { if (typeof this.rec.stop === 'function') this.rec.stop(); else if (typeof this.rec.abort === 'function') this.rec.abort(); } } catch (e) { /* ignore */ }
    this._emit();
  }

  _emit() {
    this.onStateChange && this.onStateChange({
      listening: this.listening,
      supported: this.supported && !this.unsupported,
      blocked: this.blocked,
    });
  }

  _armIdleTimer() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      if (this.listening) this.stop();
    }, 15000);
  }

  _onResult(ev) {
    const res = ev && ev.results;
    if (!res) return;
    const len = typeof res.length === 'number' ? res.length : 0;
    const start = typeof ev.resultIndex === 'number' ? ev.resultIndex : 0;
    const finals = [];
    for (let i = start; i < len; i++) {
      const r = res[i];
      if (!r) continue;
      const alt = (r[0] !== undefined) ? r[0] : r;
      const txt = String((alt && alt.transcript) || r.transcript || '').trim();
      const isFinal = (typeof r.isFinal === 'boolean') ? r.isFinal : true;
      if (isFinal && txt) finals.push(txt);
    }
    for (const txt of finals) this._handleText(txt);
  }

  _handleText(text) {
    const now = performance.now();
    if (text === this._lastText && now - this._lastTextAt < 1200) return;
    this._lastText = text;
    this._lastTextAt = now;
    this._armIdleTimer();
    let res;
    try { res = classifyUtterance(text, this.getContext() || {}); }
    catch (e) { res = { text, intent: 'general', gesture: 'listen', decision: null, reason: null }; }
    this.last = res;
    this.history.push(res);
    if (this.history.length > 20) this.history.shift();
    this.onResult && this.onResult(res);
  }

  _onError(ev) {
    const err = ev && ev.error;
    if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture' || err === 'language-not-supported') {
      if (err === 'not-allowed' || err === 'service-not-allowed') this.blocked = true;
      this.listening = false;
      this._stopRequested = true;
      this._emit();
    } else if (err === 'no-speech' || err === 'aborted') {
      // keep listening
    } else {
      this.listening = false;
      this._stopRequested = true;
      this._emit();
    }
  }

  _onEnd() {
    if (this.listening && !this._stopRequested) {
      this._restartTimer = setTimeout(() => {
        if (this.listening && this.rec) {
          try { this.rec.start(); } catch (e) { /* ignore */ }
        }
      }, 280);
    } else {
      if (this.listening) this.listening = false;
      this._emit();
    }
  }

  getDebug() {
    return {
      supported: this.supported && !this.unsupported,
      listening: this.listening,
      blocked: this.blocked,
      last: this.last,
      history: this.history.slice(-6),
    };
  }
}
