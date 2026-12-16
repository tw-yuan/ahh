// 所有小遊戲共用的工具：畫布、迴圈、指標、音效、震動、手勢提示。

export const palette = {
  paper: '#1d1b19',
  raised: '#2a2723',
  ink: '#efe8dc',
  muted: '#8a8174',
  line: '#3b372f',
  sage: '#a8c3a0',
  amber: '#e6b17e',
  rose: '#d98f86',
  sky: '#8fb4c9',
  plum: '#b39ac4',
};

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

export const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const ease = {
  outCubic: (t) => 1 - (1 - t) ** 3,
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  outBack: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
};
// 可重現的亂數（mulberry32）：同一個 seed 每次產生同一串數字，轉向重畫時用得到。
export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 讀 env(safe-area-inset-*)，單位 px。
let insetProbe = null;
export function safeInsets() {
  if (!insetProbe) {
    insetProbe = document.createElement('div');
    insetProbe.className = 'inset-probe';
    document.body.append(insetProbe);
  }
  const s = getComputedStyle(insetProbe);
  return {
    top: parseFloat(s.paddingTop) || 0,
    right: parseFloat(s.paddingRight) || 0,
    bottom: parseFloat(s.paddingBottom) || 0,
    left: parseFloat(s.paddingLeft) || 0,
  };
}

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 鋪滿 stage 的高解析畫布。座標一律用 CSS px。
export function makeCanvas(stage) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fill';
  stage.append(canvas);
  const ctx = canvas.getContext('2d');
  const view = { canvas, ctx, w: 0, h: 0, dpr: 1 };
  const subs = new Set();
  const fit = () => {
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (r.width === view.w && r.height === view.h) return;
    view.dpr = Math.min(devicePixelRatio || 1, 2);
    view.w = r.width;
    view.h = r.height;
    canvas.width = Math.round(r.width * view.dpr);
    canvas.height = Math.round(r.height * view.dpr);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    subs.forEach((f) => f(view));
  };
  const ro = new ResizeObserver(fit);
  ro.observe(stage);
  fit();
  view.onResize = (f) => (subs.add(f), () => subs.delete(f));
  view.clear = () => ctx.clearRect(0, 0, view.w, view.h);
  view.destroy = () => { ro.disconnect(); canvas.remove(); };
  return view;
}

// requestAnimationFrame 迴圈，dt 單位是秒（上限 0.05）。回傳停止函式。
export function loop(fn) {
  let on = true;
  let last = performance.now();
  let id = requestAnimationFrame(function tick(t) {
    if (!on) return;
    // 先排下一幀：就算這一幀丟例外，遊戲也不會整個停住
    id = requestAnimationFrame(tick);
    // rAF 時間戳可能早於或等於上一幀，dt ≤ 0 的那一格直接跳過，避免除以零
    const dt = Math.min(0.05, (t - last) / 1000);
    if (!(dt > 0)) return;
    last = t;
    try {
      fn(dt, t);
    } catch (err) {
      console.error(err);
    }
  });
  return () => { on = false; cancelAnimationFrame(id); };
}

// 指標事件（滑鼠、觸控、筆都適用），座標相對於 el。
// move(p, held) 會收到 coalesced 事件，快速滑動也不會漏點。
export function onPointer(el, { down, move, up } = {}) {
  const held = new Set();
  const pos = (e) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, id: e.pointerId };
  };
  const onDown = (e) => {
    if (e.button > 0) return;
    el.setPointerCapture?.(e.pointerId);
    held.add(e.pointerId);
    down?.(pos(e), e);
  };
  const onMove = (e) => {
    const isHeld = held.has(e.pointerId);
    const list = e.getCoalescedEvents?.() ?? [];
    for (const ce of list.length ? list : [e]) move?.(pos(ce), isHeld, ce);
  };
  const onUp = (e) => {
    if (!held.delete(e.pointerId)) return;
    up?.(pos(e), e);
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  return () => {
    el.removeEventListener('pointerdown', onDown);
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', onUp);
    el.removeEventListener('pointercancel', onUp);
  };
}

export function haptic(pattern = 8) {
  try { navigator.vibrate?.(pattern); } catch {}
}

// 手勢提示：stage 座標 (x, y)；給 toX/toY 就變成拖曳提示。回傳移除函式。
export function hint(stage, { x, y, toX, toY, delay = 1.2 } = {}) {
  const el = document.createElement('div');
  el.className = 'hint';
  el.style.setProperty('--x', `${x}px`);
  el.style.setProperty('--y', `${y}px`);
  el.style.setProperty('--delay', `${delay}s`);
  if (toX != null || toY != null) {
    el.classList.add('drag');
    el.style.setProperty('--dx', `${(toX ?? x) - x}px`);
    el.style.setProperty('--dy', `${(toY ?? y) - y}px`);
  }
  stage.append(el);
  return () => el.remove();
}

/* ---------- 音效：全部用 Web Audio 即時合成，不載入音檔 ---------- */

const MUTE_KEY = 'ahh.muted';
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch {}

let ac = null;
let master = null;
let noiseBuf = null;

function audio() {
  if (ac) return ac;
  ac = new AudioContext({ latencyHint: 'interactive' });
  master = ac.createGain();
  master.gain.value = muted ? 0 : 0.9;
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  master.connect(comp).connect(ac.destination);
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return ac;
}

// 給需要自訂音色的遊戲：AudioContext 與主輸出（已接壓縮器、會跟著靜音）。
export const audioContext = () => audio();
export const audioOut = () => (audio(), master);

export function unlockAudio() {
  const a = audio();
  if (a.state === 'suspended' && document.visibilityState === 'visible') a.resume();
}

export function setAudioActive(on) {
  if (!ac) return;
  if (on) ac.resume(); else ac.suspend();
}

export const isMuted = () => muted;
export function setMuted(m) {
  muted = m;
  try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch {}
  if (master) master.gain.setTargetAtTime(m ? 0 : 0.9, ac.currentTime, 0.02);
}

const ready = () => {
  const a = audio();
  return a.state === 'running' ? a : null;
};

function envGain(t, attack, peak, decay) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(master);
  return g;
}

function noise(t, dur) {
  const s = ac.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = true;
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur + 0.05);
  return s;
}

function filter(type, freq, q = 1) {
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

function tone(t, type, f0, f1, dur, peak, attack = 0.002) {
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  o.connect(envGain(t, attack, peak, dur));
  o.start(t);
  o.stop(t + attack + dur + 0.05);
}

function burst(t, type, freq, q, peak, decay, attack = 0.001) {
  noise(t, attack + decay).connect(filter(type, freq, q)).connect(envGain(t, attack, peak, decay));
}

const PENTA = [0, 2, 4, 7, 9];

export const sfx = {
  // 泡泡破掉：低頻悶響 + 中頻氣爆
  pop({ pitch = 1, gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    burst(t, 'bandpass', 1500 * pitch, 1.1, 0.9 * gain, 0.06);
    burst(t, 'highpass', 4200, 0.7, 0.25 * gain, 0.02);
    tone(t, 'sine', 230 * pitch, 70, 0.09, 0.5 * gain);
  },
  // 清脆的小喀噠（原子筆、開關、卡入）
  click({ pitch = 1, gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    burst(t, 'bandpass', 3400 * pitch, 4, 0.55 * gain, 0.025, 0.0005);
    tone(t, 'sine', 1900 * pitch, 1700 * pitch, 0.03, 0.12 * gain);
  },
  // 木頭輕敲（骨牌、木塊）
  tick({ pitch = 1, gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    tone(t, 'triangle', 540 * pitch, 380 * pitch, 0.07, 0.55 * gain);
    burst(t, 'bandpass', 1900 * pitch, 2, 0.35 * gain, 0.03);
  },
  // 沙沙的碎裂聲（切沙、削肥皂）
  crunch({ gain = 1, grains = 7, dur = 0.09 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    for (let i = 0; i < grains; i++) {
      burst(t + Math.random() * dur, 'bandpass', rand(2000, 5200), 1.2, rand(0.18, 0.45) * gain, rand(0.01, 0.03));
    }
  },
  // 木頭斷開（拆筷子）
  snap({ gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    for (let i = 0; i < 9; i++) {
      burst(t + Math.random() * 0.045, 'bandpass', rand(1800, 4200), 2.5, rand(0.25, 0.6) * gain, rand(0.008, 0.02));
    }
    burst(t, 'highpass', 5000, 0.7, 0.3 * gain, 0.015);
    tone(t, 'sine', 160, 60, 0.08, 0.35 * gain);
  },
  // 氣流掃過（滑動、撕開、切下）
  swish({ dur = 0.25, gain = 1, from = 700, to = 2800 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    const f = filter('bandpass', from, 0.8);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    noise(t, dur).connect(f).connect(envGain(t, dur * 0.3, 0.35 * gain, dur * 0.7));
  },
  // 低沉落地
  thud({ pitch = 1, gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    tone(t, 'sine', 120 * pitch, 45 * pitch, 0.16, 0.7 * gain);
    burst(t, 'lowpass', 500, 0.7, 0.3 * gain, 0.05);
  },
  // 五聲音階的一個音，i 越大越高（適合累進回饋）
  note(i = 0, { gain = 1 } = {}) {
    if (!ready()) return;
    const t = ac.currentTime;
    const step = PENTA[((i % 5) + 5) % 5] + 12 * Math.floor(i / 5);
    const f = 523.25 * 2 ** (step / 12);
    tone(t, 'sine', f, f, 0.6, 0.22 * gain, 0.004);
    tone(t, 'triangle', f * 2, f * 2, 0.25, 0.04 * gain, 0.004);
  },
  // 完成時的柔和雙音
  chime() {
    if (!ready()) return;
    const t = ac.currentTime;
    [[783.99, 0], [1174.66, 0.09], [1567.98, 0.18]].forEach(([f, d]) => {
      tone(t + d, 'sine', f, f, 1.2, 0.2, 0.006);
      tone(t + d, 'triangle', f * 2, f * 2, 0.4, 0.025, 0.006);
    });
  },
  // 持續的嘶嘶聲（水柱、撕膜、攪拌）。set(0~1, 濾波頻率) 即時調整，用完記得 stop()。
  hiss({ type = 'bandpass', freq = 1200, q = 0.6 } = {}) {
    const a = audio();
    const g = a.createGain();
    g.gain.value = 0;
    g.connect(master);
    const f = filter(type, freq, q);
    const s = a.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    s.connect(f).connect(g);
    s.start();
    return {
      set(level, hz) {
        const now = a.currentTime;
        g.gain.setTargetAtTime(clamp(level, 0, 1) * 0.5, now, 0.04);
        if (hz) f.frequency.setTargetAtTime(hz, now, 0.05);
      },
      stop() {
        g.gain.setTargetAtTime(0, a.currentTime, 0.03);
        setTimeout(() => { try { s.stop(); } catch {} s.disconnect(); g.disconnect(); }, 200);
      },
    };
  },
};
