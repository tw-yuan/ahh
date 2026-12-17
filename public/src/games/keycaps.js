import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Keycaps: a 4×4 grid of blank keycaps, with a different switch type in each row (clicky blue, tactile brown, linear red, silent linear).
// Once every key has been pressed, a giant Enter-shaped key rises; pressing it lights up the whole keyboard in a ripple.

const TOP = 76;
const BOTTOM = 24;
const N = 4;
const PAD = 4.52; // keyboard case width (in key pitches)
const GAP = 0.6;
const EU = 1.8; // 1u of the giant Enter
const ROWS = [
  { type: 'clicky', col: [168, 198, 224] },
  { type: 'tactile', col: [232, 196, 164] },
  { type: 'linear', col: [238, 184, 192] },
  { type: 'deep', col: [184, 212, 178] },
];
const ENTER_COL = [240, 204, 132];
const GLYPHS = ['dot', 'ring', 'star', 'heart', 'wave', 'flower', 'moon', 'tri'];

const css = (c, k = 0, a = 1) => {
  const t = k >= 0 ? c.map((x) => x + (255 - x) * k) : c.map((x) => x * (1 + k));
  return `rgba(${t.map((x) => Math.round(x)).join(',')},${a})`;
};

/* ---------- Sound ---------- */

let NB = null;
let voices = 0;
const AC = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
const voice = (ms) => {
  if (voices >= 16) return false;
  voices++;
  setTimeout(() => voices--, ms);
  return true;
};
function env(a, t, peak, attack, decay) {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
}
function sine(a, t, f0, f1, peak, attack, decay) {
  const o = a.createOscillator();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  o.connect(env(a, t, peak, attack, decay));
  o.start(t);
  o.stop(t + attack + decay + 0.03);
}
function noise(a, t, type, freq, q, peak, attack, decay) {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = a.createBufferSource();
  s.buffer = NB;
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  s.connect(f).connect(env(a, t, peak, attack, decay));
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + decay + 0.03);
}

// thock: a very short low-passed noise hit + a few heavily damped low-frequency modes
function thock(a, t, { base = 1, gain = 1, cream = 0, long = 1 } = {}) {
  const j = () => rand(0.97, 1.03);
  noise(a, t, 'lowpass', 2600 * (1 - 0.45 * cream) * base, 0.8, 0.55 * gain, 0.0004, 0.0045);
  const modes = [
    [175, 0.5, 0.075],
    [305, 0.3, 0.05],
    [470, 0.16, 0.032],
  ];
  for (const [f, p, d] of modes) {
    const ff = f * base * j();
    sine(a, t, ff, ff * 0.93, p * gain * (f > 400 ? 1 - cream * 0.6 : 1), 0.0012, d * long);
  }
}
// Blue switch click: a plastic leaf snapping free
function clickJacket(a, t, g = 1) {
  noise(a, t, 'bandpass', 4300, 3, 0.42 * g, 0.0003, 0.004);
  sine(a, t, 3100, 2700, 0.07 * g, 0.0005, 0.012);
  noise(a, t + 0.0015, 'highpass', 6500, 0.7, 0.12 * g, 0.0003, 0.002);
}
function keySound(type, down) {
  const a = AC();
  if (!a || !voice(140)) return;
  const t = a.currentTime;
  if (down) {
    if (type === 'clicky') {
      clickJacket(a, t, 1);
      thock(a, t + 0.007, { base: 1.08, gain: 0.85 });
    } else if (type === 'tactile') {
      noise(a, t, 'bandpass', 1500, 1.2, 0.2, 0.0006, 0.004);
      thock(a, t + 0.009, { base: 1, gain: 0.95 });
    } else if (type === 'linear') {
      thock(a, t, { base: 0.98, gain: 1 });
    } else {
      thock(a, t, { base: 0.8, gain: 1.05, cream: 1, long: 1.2 });
    }
  } else {
    // Release: the small click of the stem springing back against the top housing
    if (type === 'clicky') clickJacket(a, t, 0.6);
    noise(a, t, 'bandpass', type === 'deep' ? 2200 : 3100, 2.5, type === 'deep' ? 0.06 : 0.12, 0.0004, 0.0025);
    thock(a, t + 0.002, { base: 1.35, gain: type === 'deep' ? 0.16 : 0.24, cream: 0.5, long: 0.6 });
  }
}
function bigSound() {
  const a = AC();
  if (!a) return;
  voices++;
  setTimeout(() => voices--, 400);
  const t = a.currentTime;
  thock(a, t, { base: 0.62, gain: 1.35, cream: 0.6, long: 1.8 });
  thock(a, t + 0.004, { base: 0.9, gain: 0.5, cream: 1, long: 1.2 });
  sine(a, t, 95, 62, 0.4, 0.003, 0.22);
  noise(a, t, 'lowpass', 900, 0.7, 0.3, 0.001, 0.03);
}
function riseSound() {
  const a = AC();
  if (!a) return;
  const t = a.currentTime;
  sine(a, t, 120, 240, 0.12, 0.12, 0.2);
  noise(a, t + 0.28, 'lowpass', 1400, 0.7, 0.25, 0.001, 0.01);
  thock(a, t + 0.28, { base: 0.7, gain: 0.55, cream: 1 });
}
function caseKnock() {
  const a = AC();
  if (!a || !voice(160)) return;
  const t = a.currentTime;
  sine(a, t, 140, 110, 0.38, 0.002, 0.09);
  sine(a, t, 410, 380, 0.08, 0.001, 0.04);
  noise(a, t, 'lowpass', 1200, 0.8, 0.3, 0.0008, 0.012);
  // A keycap wobbling slightly on its stem
  for (let i = 0; i < 4; i++) noise(a, t + 0.01 + Math.random() * 0.04, 'bandpass', rand(2500, 4000), 4, rand(0.02, 0.05), 0.0003, 0.003);
}

// Rounded polygon
function roundPoly(g, pts, r) {
  const n = pts.length;
  g.beginPath();
  g.moveTo((pts[n - 1][0] + pts[0][0]) / 2, (pts[n - 1][1] + pts[0][1]) / 2);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    g.arcTo(p[0], p[1], q[0], q[1], r);
  }
  g.closePath();
}

export default {
  id: 'keycaps',
  label: 'Keycaps',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="6" width="16" height="16" rx="4"/><rect x="27" y="6" width="16" height="16" rx="4" opacity=".45"/><path d="M5 30a4 4 0 0 1 4-4h30a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/><path d="M9 12h8" opacity=".45"/><path d="M32 34h-8m0 0 3-3m-3 3 3 3" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    const glyphKeys = new Set(shuffle([...Array(N * N).keys()]).slice(0, 6));
    const keys = Array.from({ length: N * N }, (_, i) => {
      const r = Math.floor(i / N);
      const tone = rand(-0.05, 0.06);
      return {
        i,
        r,
        c: i % N,
        type: ROWS[r].type,
        col: ROWS[r].col.map((x) => clamp(x * (1 + tone), 0, 255)),
        glyph: glyphKeys.has(i) ? GLYPHS[Math.floor(rand(0, GLYPHS.length))] : null,
        held: 0,
        dz: 0,
        dzv: 0,
        lit: 0,
        seen: false,
        waveAt: -1,
        x: 0,
        y: 0,
      };
    });
    const enter = { shown: false, appear: 0, held: 0, dz: 0, dzv: 0, lit: 0, pressed: false, x: 0, y: 0, pulse: 0 };

    let q = 60;
    let ks = 52;
    let padA = { x: 0, y: 0 };
    let padB = { x: 0, y: 0 };
    let pad = { x: 0, y: 0 };
    let enterPos = { x: 0, y: 0 };
    let ep = 0; // progress of the keyboard moving aside
    let caseImg = null;
    let seenCount = 0;
    let time = 0;
    let rippleAt = -1;
    let jiggle = 0;
    let dirty = true;
    let removeHint = null;
    let enterHint = null;
    let doneTimer = 0;
    const timers = [];
    const pointers = new Map();
    const codes = new Map();

    const area = () => {
      const b = BOTTOM + safeInsets().bottom;
      return { x: 16, y: TOP + 6, w: v.w - 32, h: v.h - TOP - 6 - b };
    };

    const layout = () => {
      const a = area();
      const vert = a.h / a.w > 0.9;
      const P = PAD;
      q = vert ? Math.min(a.w / P, a.h / (P + GAP + 2 * EU)) : Math.min(a.w / (P + GAP + 1.5 * EU), a.h / P);
      q = Math.max(30, Math.min(q * 0.98, 112));
      ks = q * 0.88;
      const pw = P * q;
      const ew = 1.5 * EU * q;
      const eh = 2 * EU * q;
      padA = { x: a.x + (a.w - pw) / 2, y: a.y + (a.h - pw) / 2 };
      if (vert) {
        const gh = pw + GAP * q + eh;
        const top = a.y + (a.h - gh) / 2;
        padB = { x: padA.x, y: top };
        enterPos = { x: a.x + (a.w - ew) / 2, y: top + pw + GAP * q };
      } else {
        const gw = pw + GAP * q + ew;
        const left = a.x + (a.w - gw) / 2;
        padB = { x: left, y: padA.y };
        enterPos = { x: left + pw + GAP * q, y: a.y + (a.h - eh) / 2 };
      }
      renderCase();
      place();
      dirty = true;
      if (removeHint) showHint();
    };

    const place = () => {
      const k = ease.inOutSine(ep);
      pad = { x: lerp(padA.x, padB.x, k), y: lerp(padA.y, padB.y, k) };
      for (const key of keys) {
        key.x = pad.x + 0.32 * q + key.c * q;
        key.y = pad.y + 0.3 * q + key.r * q;
      }
    };

    // Case: cream aluminum case + dark plate (offscreen)
    const renderCase = () => {
      const pw = PAD * q;
      const m = 40;
      const c = document.createElement('canvas');
      c.width = Math.ceil((pw + m * 2) * v.dpr);
      c.height = Math.ceil((pw + m * 2) * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, m * v.dpr, m * v.dpr);
      const r = q * 0.34;
      const lip = q * 0.13;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 28 * v.dpr;
      g.shadowOffsetY = 14 * v.dpr;
      g.beginPath();
      g.roundRect(0, lip, pw, pw, r);
      g.fillStyle = '#8f8576';
      g.fill();
      g.restore();
      // Thickness of the front edge
      g.beginPath();
      g.roundRect(0, lip, pw, pw, r);
      const side = g.createLinearGradient(0, pw - r, 0, pw + lip);
      side.addColorStop(0, '#b9ad9a');
      side.addColorStop(1, '#8a7f70');
      g.fillStyle = side;
      g.fill();
      // Top face
      g.beginPath();
      g.roundRect(0, 0, pw, pw, r);
      const top = g.createLinearGradient(0, 0, pw * 0.4, pw);
      top.addColorStop(0, '#efe7d8');
      top.addColorStop(0.55, '#e2d8c6');
      top.addColorStop(1, '#d2c6b2');
      g.fillStyle = top;
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.5)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.roundRect(0.8, 0.8, pw - 1.6, pw - 1.6, r);
      g.stroke();
      // Plate recess
      const ins = q * 0.2;
      g.beginPath();
      g.roundRect(ins, ins, pw - ins * 2, pw - ins * 2, q * 0.16);
      const pl = g.createLinearGradient(0, ins, 0, pw - ins);
      pl.addColorStop(0, '#262220');
      pl.addColorStop(1, '#312c28');
      g.fillStyle = pl;
      g.fill();
      // Shadow along the top edge of the recess, reflection along the bottom edge
      g.save();
      g.clip();
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.lineWidth = q * 0.08;
      g.beginPath();
      g.roundRect(ins - q * 0.02, ins - q * 0.035, pw - ins * 2 + q * 0.04, pw - ins * 2 + q * 0.04, q * 0.16);
      g.stroke();
      g.restore();
      g.beginPath();
      g.moveTo(ins + q * 0.16, pw - ins + 0.8);
      g.lineTo(pw - ins - q * 0.16, pw - ins + 0.8);
      g.strokeStyle = 'rgba(255,250,240,0.55)';
      g.lineWidth = 1.2;
      g.stroke();
      caseImg = { c, m, pw };
    };

    const showHint = () => {
      removeHint?.();
      const k = keys[N + 1];
      removeHint = api.hint({ x: k.x + ks / 2, y: k.y + ks / 2 });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Keys ---------- */

    const pressKey = (k) => {
      k.held++;
      if (k.held > 1) return;
      k.lit = 1;
      keySound(k.type, true);
      api.haptic(k.type === 'clicky' ? 9 : 6);
      if (!k.seen) {
        k.seen = true;
        seenCount++;
        if (seenCount === keys.length) timers.push(setTimeout(showEnter, 380));
      }
      dirty = true;
    };
    const releaseKey = (k) => {
      if (k.held <= 0) return;
      k.held--;
      if (k.held === 0) {
        keySound(k.type, false);
        dirty = true;
      }
    };

    const showEnter = () => {
      enter.shown = true;
      riseSound();
      api.haptic(12);
      enterHint = api.hint({ x: enterPos.x + 0.85 * EU * q, y: enterPos.y + 1.2 * EU * q, delay: 2.2 });
    };

    const pressEnter = () => {
      enter.held++;
      if (enter.held > 1 || enter.appear < 0.6) return;
      enter.lit = 1;
      bigSound();
      api.haptic([18, 40, 10]);
      if (!enter.pressed) {
        enter.pressed = true;
        enterHint?.();
        enterHint = null;
        // Light up ring by ring, outward from Enter
        rippleAt = time;
        const ex = enterPos.x + 0.75 * EU * q;
        const ey = enterPos.y + EU * q;
        let far = 0;
        for (const k of keys) {
          k.waveAt = Math.hypot(k.x + ks / 2 - ex, k.y + ks / 2 - ey);
          far = Math.max(far, k.waveAt);
        }
        for (const k of keys) k.waveAt = time + 0.07 + (k.waveAt / far) * 0.42;
        doneTimer = setTimeout(() => api.done(), 720);
      }
      dirty = true;
    };
    const releaseEnter = () => {
      if (enter.held <= 0) return;
      enter.held--;
      if (enter.held === 0) keySound('deep', false);
    };

    const enterHit = (p) => {
      if (!enter.shown || enter.appear < 0.6) return false;
      const u = EU * q;
      const x = (p.x - enterPos.x) / u;
      const y = (p.y - enterPos.y) / u;
      return (x >= -0.05 && x <= 1.55 && y >= -0.05 && y <= 1.05) || (x >= 0.2 && x <= 1.55 && y >= 0.95 && y <= 2.05);
    };
    const keyHit = (p) => {
      const g = (q - ks) / 2 + 1;
      for (const k of keys) if (p.x >= k.x - g && p.x <= k.x + ks + g && p.y >= k.y - g && p.y <= k.y + ks + g) return k;
      return null;
    };
    const caseHit = (p) => p.x >= pad.x && p.x <= pad.x + PAD * q && p.y >= pad.y && p.y <= pad.y + PAD * q;

    const target = (p) => (enterHit(p) ? 'enter' : keyHit(p));
    const hold = (t) => (t === 'enter' ? pressEnter() : t && pressKey(t));
    const drop = (t) => (t === 'enter' ? releaseEnter() : t && releaseKey(t));

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        const t = target(p);
        pointers.set(p.id, t);
        if (t) hold(t);
        else if (caseHit(p)) {
          // Hitting the case: every keycap wobbles on its stem
          caseKnock();
          jiggle = 1;
          api.haptic(5);
          dirty = true;
        }
      },
      move(p, held) {
        if (!held || !pointers.has(p.id)) return;
        const t = target(p);
        const old = pointers.get(p.id);
        if (t === old) return;
        // Hold and slide: press keys one after another, like sweeping across piano keys
        drop(old);
        hold(t);
        pointers.set(p.id, t);
      },
      up(p) {
        drop(pointers.get(p.id));
        pointers.delete(p.id);
      },
    });

    // Physical keyboard: the same key always maps to the same keycap
    const ORDER = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV'];
    const mapCode = (code) => {
      if (enter.shown && (code === 'Enter' || code === 'NumpadEnter' || code === 'Space')) return 'enter';
      let i = ORDER.indexOf(code);
      if (i < 0) {
        let h = 7;
        for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        i = h % keys.length;
        // Unpressed keys come first, so random mashing also finishes quickly
        if (keys[i].seen) i = keys.find((k) => !k.seen)?.i ?? i;
      }
      return keys[i];
    };
    const onKeyDown = (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.code === 'Tab' || e.code === 'Escape') return;
      if (e.target.closest?.('button, dialog, input, textarea')) return;
      if (codes.has(e.code)) return;
      e.preventDefault();
      removeHint?.();
      removeHint = null;
      const t = mapCode(e.code);
      codes.set(e.code, t);
      hold(t);
    };
    const onKeyUp = (e) => {
      if (!codes.has(e.code)) return;
      drop(codes.get(e.code));
      codes.delete(e.code);
    };
    addEventListener('keydown', onKeyDown);
    addEventListener('keyup', onKeyUp);

    /* ---------- Drawing ---------- */

    const drawGlyph = (k, cx, cy, s, col) => {
      const draw = (dx, dy, style) => {
        ctx.save();
        ctx.translate(cx + dx, cy + dy);
        ctx.fillStyle = style;
        ctx.strokeStyle = style;
        ctx.lineWidth = s * 0.16;
        ctx.lineCap = 'round';
        ctx.beginPath();
        switch (k.glyph) {
          case 'dot':
            ctx.arc(0, 0, s * 0.22, 0, Math.PI * 2);
            ctx.fill();
            break;
          case 'ring':
            ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2);
            ctx.stroke();
            break;
          case 'star':
            for (let i = 0; i < 10; i++) {
              const a = -Math.PI / 2 + (i * Math.PI) / 5;
              const r = i % 2 ? s * 0.17 : s * 0.42;
              ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
            }
            ctx.closePath();
            ctx.fill();
            break;
          case 'heart':
            ctx.moveTo(0, s * 0.34);
            ctx.bezierCurveTo(-s * 0.5, 0, -s * 0.3, -s * 0.42, 0, -s * 0.16);
            ctx.bezierCurveTo(s * 0.3, -s * 0.42, s * 0.5, 0, 0, s * 0.34);
            ctx.fill();
            break;
          case 'wave':
            ctx.moveTo(-s * 0.4, 0);
            ctx.bezierCurveTo(-s * 0.2, -s * 0.3, -s * 0.05, s * 0.3, s * 0.12, 0);
            ctx.bezierCurveTo(s * 0.22, -s * 0.18, s * 0.32, -s * 0.12, s * 0.4, -s * 0.04);
            ctx.stroke();
            break;
          case 'flower':
            for (let i = 0; i < 5; i++) {
              const a = (i / 5) * Math.PI * 2;
              ctx.moveTo(Math.cos(a) * s * 0.24 + s * 0.14, Math.sin(a) * s * 0.24);
              ctx.arc(Math.cos(a) * s * 0.24, Math.sin(a) * s * 0.24, s * 0.14, 0, Math.PI * 2);
            }
            ctx.fill();
            break;
          case 'moon':
            ctx.arc(0, 0, s * 0.34, Math.PI * 0.35, Math.PI * 1.65);
            ctx.arc(s * 0.16, -s * 0.05, s * 0.26, Math.PI * 1.45, Math.PI * 0.55, true);
            ctx.fill();
            break;
          default:
            ctx.moveTo(0, -s * 0.3);
            ctx.lineTo(s * 0.32, s * 0.24);
            ctx.lineTo(-s * 0.32, s * 0.24);
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();
      };
      // Embossing: slightly bright along the bottom edge, with the body a little darker
      draw(0, s * 0.04, css(col, 0.5, 0.55));
      draw(0, 0, css(col, -0.2, 0.85));
    };

    const drawKey = (k, dx, dy) => {
      const x = k.x + dx;
      const y = k.y + dy;
      const s = ks;
      const d = clamp(k.dz, -0.25, 1.08);
      const sink = d * s * 0.065;
      const glow = Math.max(k.lit, k.seen ? 0.22 : 0);
      const col = k.col;
      // Backlight underneath
      if (glow > 0.01) {
        const g = ctx.createRadialGradient(x + s / 2, y + s * 0.6, s * 0.2, x + s / 2, y + s * 0.6, s * 0.95);
        g.addColorStop(0, css(col, 0.55, 0.7 * glow));
        g.addColorStop(1, css(col, 0.3, 0));
        ctx.fillStyle = g;
        ctx.fillRect(x - s * 0.5, y - s * 0.4, s * 2, s * 2);
      }
      // Shadow
      ctx.fillStyle = `rgba(0,0,0,${0.4 - d * 0.2})`;
      ctx.beginPath();
      ctx.roundRect(x + s * 0.02, y + s * 0.08 + sink * 0.5, s, s - sink * 0.5, s * 0.18);
      ctx.fill();
      // Side skirt
      ctx.beginPath();
      ctx.roundRect(x, y + sink, s, s - sink, s * 0.17);
      const sk = ctx.createLinearGradient(0, y + sink, 0, y + s);
      sk.addColorStop(0, css(col, -0.06));
      sk.addColorStop(0.6, css(col, -0.18));
      sk.addColorStop(1, css(col, -0.36));
      ctx.fillStyle = sk;
      ctx.fill();
      // Top face (slightly dished)
      const tx = x + s * 0.11;
      const ty = y + s * 0.05 + sink;
      const tw = s * 0.78;
      const th = s * 0.72;
      ctx.beginPath();
      ctx.roundRect(tx, ty, tw, th, s * 0.12);
      const lt = k.lit * 0.22;
      const tg = ctx.createLinearGradient(0, ty, 0, ty + th);
      tg.addColorStop(0, css(col, 0.04 + lt));
      tg.addColorStop(1, css(col, 0.2 + lt));
      ctx.fillStyle = tg;
      ctx.fill();
      const dg = ctx.createRadialGradient(tx + tw / 2, ty + th * 0.4, 0, tx + tw / 2, ty + th * 0.4, tw * 0.62);
      dg.addColorStop(0, 'rgba(60,40,20,0.08)');
      dg.addColorStop(1, 'rgba(60,40,20,0)');
      ctx.fillStyle = dg;
      ctx.fill();
      ctx.strokeStyle = css(col, 0.5, 0.6);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tx + s * 0.1, ty + 0.6);
      ctx.lineTo(tx + tw - s * 0.1, ty + 0.6);
      ctx.stroke();
      if (k.glyph) drawGlyph(k, tx + tw / 2, ty + th / 2, s * 0.32, col);
      // Glow spreading over the whole key while lit
      if (k.lit > 0.02) {
        ctx.beginPath();
        ctx.roundRect(tx, ty, tw, th, s * 0.12);
        ctx.fillStyle = `rgba(255,250,236,${0.32 * k.lit})`;
        ctx.fill();
      }
    };

    const ENTER_OUT = [[0, 0], [1.5, 0], [1.5, 2], [0.25, 2], [0.25, 1], [0, 1]];
    const ENTER_TOP = [[0.08, 0.035], [1.42, 0.035], [1.42, 1.8], [0.33, 1.8], [0.33, 0.83], [0.08, 0.83]];

    const drawEnter = () => {
      const u = EU * q;
      const k = ease.outBack(clamp(enter.appear, 0, 1));
      const al = clamp(enter.appear * 2.5, 0, 1);
      const d = clamp(enter.dz, -0.25, 1.1);
      const sink = d * u * 0.07;
      const col = ENTER_COL;
      const sc = (pts) => pts.map(([a, b]) => [a * u, b * u]);
      ctx.save();
      ctx.globalAlpha = al;
      const cxE = enterPos.x + 0.75 * u;
      const cyE = enterPos.y + u;
      ctx.translate(cxE, cyE + (1 - k) * u * 0.5);
      ctx.scale(lerp(0.7, 1, k), lerp(0.7, 1, k));
      ctx.translate(-0.75 * u, -u);
      // Backlight: breathes gently before being pressed
      const breath = enter.pressed ? 0 : (reducedMotion ? 0.3 : 0.25 + 0.2 * Math.sin(enter.pulse * 3));
      const glow = Math.max(enter.lit, breath * al);
      if (glow > 0.01) {
        const R = u * 1.35;
        const g = ctx.createRadialGradient(0.75 * u, u, u * 0.4, 0.75 * u, u, R);
        g.addColorStop(0, css(col, 0.35, 0.42 * glow));
        g.addColorStop(1, css(col, 0.35, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0.75 * u - R, u - R, R * 2, R * 2);
      }
      ctx.save();
      ctx.translate(u * 0.03, u * 0.07);
      roundPoly(ctx, sc(ENTER_OUT), u * 0.12);
      ctx.fillStyle = `rgba(0,0,0,${0.42 - d * 0.2})`;
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(0, sink);
      ctx.scale(1, (2 * u - sink) / (2 * u));
      roundPoly(ctx, sc(ENTER_OUT), u * 0.12);
      const sk = ctx.createLinearGradient(0, 0, 0, 2 * u);
      sk.addColorStop(0, css(col, -0.08));
      sk.addColorStop(0.7, css(col, -0.2));
      sk.addColorStop(1, css(col, -0.38));
      ctx.fillStyle = sk;
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(0, sink);
      roundPoly(ctx, sc(ENTER_TOP), u * 0.09);
      const lt = enter.lit * 0.2;
      const tg = ctx.createLinearGradient(0, 0, u * 0.6, 2 * u);
      tg.addColorStop(0, css(col, 0.06 + lt));
      tg.addColorStop(1, css(col, 0.24 + lt));
      ctx.fillStyle = tg;
      ctx.fill();
      ctx.strokeStyle = css(col, 0.55, 0.7);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0.2 * u, 0.04 * u);
      ctx.lineTo(1.3 * u, 0.04 * u);
      ctx.stroke();
      // Embossed return arrow
      const ax = 1.06 * u;
      const ay = 1.25 * u;
      const s = u * 0.32;
      for (const [oy, style] of [[s * 0.06, css(col, 0.5, 0.6)], [0, css(col, -0.22, 0.85)]]) {
        ctx.beginPath();
        ctx.moveTo(ax, ay - s * 1.1 + oy);
        ctx.lineTo(ax, ay + oy);
        ctx.lineTo(ax - s * 1.2, ay + oy);
        ctx.moveTo(ax - s * 0.85, ay - s * 0.38 + oy);
        ctx.lineTo(ax - s * 1.25, ay + oy);
        ctx.lineTo(ax - s * 0.85, ay + s * 0.38 + oy);
        ctx.strokeStyle = style;
        ctx.lineWidth = s * 0.2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      if (enter.lit > 0.02) {
        roundPoly(ctx, sc(ENTER_TOP), u * 0.09);
        ctx.fillStyle = `rgba(255,250,236,${0.2 * enter.lit})`;
        ctx.fill();
      }
      ctx.restore();
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      const ci = caseImg;
      ctx.drawImage(ci.c, pad.x - ci.m, pad.y - ci.m, ci.pw + ci.m * 2, ci.pw + ci.m * 2);
      // Draw the glow on the plate first, then layer the keycaps on top
      const jx = reducedMotion ? 0 : jiggle * 1.6;
      for (const k of keys) drawKey(k, Math.sin(time * 70 + k.i) * jx, Math.cos(time * 60 + k.i * 2) * jx * 0.6);
      if (enter.shown) drawEnter();
      // After Enter is pressed, a ring of light sweeps from Enter outward across the keyboard
      const rt = rippleAt >= 0 ? (time - rippleAt) / 0.75 : 2;
      if (rt < 1) {
        const ex = enterPos.x + 0.75 * EU * q;
        const ey = enterPos.y + EU * q;
        const R = lerp(EU * q * 0.4, Math.hypot(PAD * q, PAD * q) * 1.6, ease.outCubic(rt));
        const w = q * 1.4;
        const g = ctx.createRadialGradient(ex, ey, Math.max(0, R - w), ex, ey, R + w * 0.3);
        const a = 0.22 * (1 - rt);
        g.addColorStop(0, 'rgba(255,236,200,0)');
        g.addColorStop(0.75, `rgba(255,236,200,${a.toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,236,200,0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.roundRect(pad.x, pad.y, PAD * q, PAD * q, q * 0.34);
        ctx.fill();
        ctx.restore();
      }
    };

    const spring = (o, tgt, dt) => {
      o.dzv += ((tgt - o.dz) * 2600 - o.dzv * 62) * dt;
      o.dz += o.dzv * dt;
      if (o.dz > 1.08) {
        o.dz = 1.08;
        o.dzv = 0;
      }
    };

    const stopLoop = loop((dt) => {
      time += dt;
      let anim = rippleAt >= 0 && time - rippleAt < 0.8;
      if (enter.shown && (ep < 1 || enter.appear < 1)) {
        ep = Math.min(1, ep + dt / (reducedMotion ? 0.2 : 0.5));
        if (ep > 0.45) enter.appear = Math.min(1, enter.appear + dt / (reducedMotion ? 0.15 : 0.42));
        place();
        anim = true;
      }
      for (const k of keys) {
        if (k.waveAt > 0 && time >= k.waveAt) {
          k.waveAt = -1;
          k.lit = 1;
          k.dzv += 14;
          const a = AC();
          if (a && voice(90)) thock(a, a.currentTime, { base: rand(1.05, 1.3), gain: 0.22, cream: 0.6, long: 0.7 });
        }
        const tgt = k.held ? 1 : 0;
        if (k.held || Math.abs(k.dz) > 0.002 || Math.abs(k.dzv) > 0.02) {
          spring(k, tgt, dt);
          anim = true;
        } else {
          k.dz = 0;
          k.dzv = 0;
        }
        if (!k.held && k.lit > 0) {
          k.lit = Math.max(0, k.lit - dt / (rippleAt >= 0 ? 0.9 : 0.45));
          anim = true;
        }
        if (k.waveAt > 0) anim = true;
      }
      if (enter.shown) {
        enter.pulse += dt;
        if (!enter.pressed) anim = true;
        if (enter.held || Math.abs(enter.dz) > 0.002 || Math.abs(enter.dzv) > 0.02) {
          spring(enter, enter.held ? 1 : 0, dt);
          anim = true;
        }
        if (!enter.held && enter.lit > 0) {
          enter.lit = Math.max(0, enter.lit - dt / 0.8);
          anim = true;
        }
      }
      if (jiggle > 0) {
        jiggle = Math.max(0, jiggle - dt / 0.25);
        anim = true;
      }
      if (!anim && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      timers.forEach(clearTimeout);
      stopLoop();
      offPointer();
      offResize();
      removeEventListener('keydown', onKeyDown);
      removeEventListener('keyup', onKeyUp);
      removeHint?.();
      enterHint?.();
      v.destroy();
    };
  },
};
