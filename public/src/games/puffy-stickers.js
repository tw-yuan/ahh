import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Puffy stickers: 8 puffy, glittery stickers on a backing sheet. Peel one off (sticky crackle), drag it anywhere on the notebook to stick it down (plop),
// then press it again to squash it flat and let it puff back up (squeak). Stick them anywhere, even overlapping; the game finishes once all 8 have been peeled off and stuck down once.

const TOP = 76;
const TAU = Math.PI * 2;
const KINDS = ['star', 'heart', 'drop', 'flower', 'cloud', 'moon', 'sparkle', 'gem'];
const COLORS = ['#f07fa0', '#f3cf55', '#6fbfe6', '#79d3b0', '#b48ee0', '#f5a36a', '#e8606a', '#a8dc78'];

const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (c, d, t) => c.map((x, i) => Math.round(lerp(x, d[i], t)));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
// Darken while keeping the hue (so yellow doesn't turn muddy brown)
const deep = (c, k) => [Math.round(c[0] * (1 - 0.15 * k)), Math.round(c[1] * (1 - 0.3 * k)), Math.round(c[2] * (1 - 0.2 * k))];

/* ---------- Shapes (centered at the origin, about S in size) ---------- */

function roundPoly(p, pts, r) {
  const n = pts.length;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const m0 = mid(pts[n - 1], pts[0]);
  p.moveTo(m0[0], m0[1]);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = mid(a, pts[(i + 1) % n]);
    p.arcTo(a[0], a[1], b[0], b[1], Array.isArray(r) ? r[i] : r);
  }
  p.closePath();
}

function shapePath(kind, S) {
  const p = new Path2D();
  const k = (x) => x * S;
  if (kind === 'star') {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? 0.25 : 0.52;
      pts.push([Math.cos(a) * k(r), Math.sin(a) * k(r) + k(0.03)]);
    }
    roundPoly(p, pts, pts.map((_, i) => (i % 2 ? k(0.06) : k(0.09))));
  } else if (kind === 'heart') {
    p.moveTo(0, k(0.43));
    p.bezierCurveTo(k(-0.15), k(0.3), k(-0.5), k(0.08), k(-0.48), k(-0.17));
    p.bezierCurveTo(k(-0.46), k(-0.42), k(-0.12), k(-0.48), 0, k(-0.26));
    p.bezierCurveTo(k(0.12), k(-0.48), k(0.46), k(-0.42), k(0.48), k(-0.17));
    p.bezierCurveTo(k(0.5), k(0.08), k(0.15), k(0.3), 0, k(0.43));
    p.closePath();
  } else if (kind === 'drop') {
    p.moveTo(0, k(-0.5));
    p.bezierCurveTo(k(0.1), k(-0.3), k(0.38), k(-0.08), k(0.38), k(0.14));
    p.bezierCurveTo(k(0.38), k(0.36), k(0.2), k(0.48), 0, k(0.48));
    p.bezierCurveTo(k(-0.2), k(0.48), k(-0.38), k(0.36), k(-0.38), k(0.14));
    p.bezierCurveTo(k(-0.38), k(-0.08), k(-0.1), k(-0.3), 0, k(-0.5));
    p.closePath();
  } else if (kind === 'flower') {
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * TAU) / 5;
      const x = Math.cos(a) * k(0.25);
      const y = Math.sin(a) * k(0.25);
      p.moveTo(x + k(0.21), y);
      p.arc(x, y, k(0.21), 0, TAU);
    }
    p.moveTo(k(0.22), 0);
    p.arc(0, 0, k(0.22), 0, TAU);
  } else if (kind === 'cloud') {
    for (const [x, y, r] of [[-0.25, 0.06, 0.19], [-0.02, -0.1, 0.26], [0.24, 0.02, 0.21]]) {
      p.moveTo(k(x + r), k(y));
      p.arc(k(x), k(y), k(r), 0, TAU);
    }
    p.roundRect(k(-0.42), k(0.0), k(0.84), k(0.24), k(0.12));
  } else if (kind === 'moon') {
    const R1 = k(0.47);
    const R2 = k(0.38);
    const cx = k(0.2);
    const cy = k(-0.13);
    const d = Math.hypot(cx, cy);
    const ux = cx / d;
    const uy = cy / d;
    const a = (R1 * R1 - R2 * R2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, R1 * R1 - a * a));
    const P1 = [a * ux - h * uy, a * uy + h * ux];
    const P2 = [a * ux + h * uy, a * uy - h * ux];
    const cw = (from, to) => (((to - from) % TAU) + TAU) % TAU;
    const psi = Math.atan2(-uy, -ux);
    const f1 = Math.atan2(P1[1], P1[0]);
    const f2 = Math.atan2(P2[1], P2[0]);
    p.moveTo(P1[0], P1[1]);
    p.arc(0, 0, R1, f1, f2, !(cw(f1, psi) < cw(f1, f2)));
    const g2 = Math.atan2(P2[1] - cy, P2[0] - cx);
    const g1 = Math.atan2(P1[1] - cy, P1[0] - cx);
    p.arc(cx, cy, R2, g2, g1, !(cw(g2, psi) < cw(g2, g1)));
    p.closePath();
  } else if (kind === 'sparkle') {
    const q = k(0.07);
    p.moveTo(0, k(-0.52));
    p.quadraticCurveTo(q, -q, k(0.52), 0);
    p.quadraticCurveTo(q, q, 0, k(0.52));
    p.quadraticCurveTo(-q, q, k(-0.52), 0);
    p.quadraticCurveTo(-q, -q, 0, k(-0.52));
    p.closePath();
  } else {
    roundPoly(p, [[k(-0.3), k(-0.32)], [k(0.3), k(-0.32)], [k(0.48), k(-0.09)], [0, k(0.46)], [k(-0.48), k(-0.09)]], k(0.06));
  }
  return p;
}

/* ---------- Sound ---------- */

let nbuf = null;
const ready = () => {
  const ac = audioContext();
  if (ac.state !== 'running') return null;
  if (!nbuf || nbuf.sampleRate !== ac.sampleRate) {
    nbuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = nbuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return ac;
};
const env = (ac, t, attack, peak, decay) => {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
};
const noiseSrc = (ac, t, dur) => {
  const s = ac.createBufferSource();
  s.buffer = nbuf;
  s.start(t, Math.random() * 0.7);
  s.stop(t + dur + 0.05);
  return s;
};
const filt = (ac, type, f, q = 0.7) => {
  const b = ac.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  return b;
};
const sound = {
  // Peeling a sticker: noise modulated by a 30–60 Hz square wave, the crackle of adhesive letting go bit by bit
  peel() {
    const ac = ready();
    if (!ac) return;
    const t = ac.currentTime;
    const dur = 0.24;
    const am = ac.createGain();
    am.gain.value = 0.5;
    const lfo = ac.createOscillator();
    lfo.type = 'square';
    lfo.frequency.setValueAtTime(30, t);
    lfo.frequency.linearRampToValueAtTime(60, t + dur);
    const depth = ac.createGain();
    depth.gain.value = 0.5;
    lfo.connect(depth).connect(am.gain);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
    noiseSrc(ac, t, dur).connect(filt(ac, 'bandpass', 1700, 0.8)).connect(am).connect(env(ac, t, 0.02, 0.5, dur));
    noiseSrc(ac, t, 0.06).connect(filt(ac, 'highpass', 3000)).connect(env(ac, t + dur * 0.7, 0.002, 0.12, 0.05));
  },
  // Sticking down: a low-passed plop
  stick(gain = 1) {
    const ac = ready();
    if (!ac) return;
    const t = ac.currentTime;
    noiseSrc(ac, t, 0.1).connect(filt(ac, 'lowpass', 420)).connect(env(ac, t, 0.003, 0.9 * gain, 0.08));
    const o = ac.createOscillator();
    o.frequency.setValueAtTime(170, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.09);
    o.connect(env(ac, t, 0.003, 0.45 * gain, 0.09));
    o.start(t);
    o.stop(t + 0.15);
  },
  // Pressing down: a soft, muffled thud
  squish() {
    const ac = ready();
    if (!ac) return;
    const t = ac.currentTime;
    noiseSrc(ac, t, 0.08).connect(filt(ac, 'lowpass', 700)).connect(env(ac, t, 0.01, 0.35, 0.06));
  },
  // Releasing as it puffs back up: a rubbery squeak
  squeak() {
    const ac = ready();
    if (!ac) return;
    const t = ac.currentTime;
    const f0 = rand(560, 700);
    const o = ac.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f0 * 1.45, t + 0.11);
    const vib = ac.createOscillator();
    vib.frequency.value = 28;
    const vd = ac.createGain();
    vd.gain.value = f0 * 0.04;
    vib.connect(vd).connect(o.frequency);
    const bp = filt(ac, 'bandpass', f0 * 2.2, 4);
    bp.frequency.exponentialRampToValueAtTime(f0 * 3, t + 0.11);
    o.connect(bp).connect(env(ac, t, 0.012, 0.32, 0.11));
    const s = ac.createOscillator();
    s.frequency.setValueAtTime(f0, t);
    s.frequency.exponentialRampToValueAtTime(f0 * 1.45, t + 0.11);
    s.connect(env(ac, t, 0.012, 0.12, 0.1));
    for (const x of [o, vib, s]) {
      x.start(t);
      x.stop(t + 0.18);
    }
  },
};

export default {
  id: 'puffy-stickers',
  label: 'Puffy stickers',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9l2.8 5.8 6.4.9-4.6 4.5 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.6-4.5 6.4-.9z"/><path d="M33 42c-5-3.3-9-6.6-9-10.6 0-2.6 2-4.4 4.4-4.4 1.9 0 3.6 1.1 4.6 2.8 1-1.7 2.7-2.8 4.6-2.8 2.4 0 4.4 1.8 4.4 4.4 0 4-4 7.3-9 10.6z" opacity=".6"/><path d="M14.5 13.5l1.5-1" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const hit = document.createElement('canvas').getContext('2d');
    const kinds = shuffle(KINDS);
    const cols = shuffle(COLORS).map(rgb);

    let S = 80;
    let page = null;
    let sheet = null;
    let portrait = true;
    let base = null;
    let paths = {};
    let slots = [];
    const stickers = kinds.map((kind, i) => ({
      kind,
      col: cols[i],
      i,
      state: 'sheet',
      x: 0,
      y: 0,
      tx: 0,
      ty: 0,
      rot: rand(-0.08, 0.08),
      surf: null,
      lift: 0,
      liftT: 0,
      dx: 0,
      dy: 0,
      dvx: 0,
      dvy: 0,
      sq: 0,
      sqv: 0,
      sqT: 0,
      used: false,
      shine: -1,
    }));
    let order = [...stickers];
    let held = null;
    let grabOff = { x: 0, y: 0 };
    let press = null;
    let lastP = null;
    let lastT = 0;
    let pvx = 0;
    let pvy = 0;
    let removeHint = null;
    let glow = -1;
    let finished = false;
    let doneTimer = 0;
    let dirty = true;

    const off = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w * v.dpr));
      c.height = Math.max(1, Math.ceil(h * v.dpr));
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return [c, g];
    };

    /* ---------- Sticker sprites ---------- */

    const renderSticker = (st) => {
      const path = paths[st.kind];
      const size = S * 1.4;
      const [c, g] = off(size, size);
      g.translate(size / 2, size / 2);
      const col = st.col;
      const b = S * 0.055;
      // White die-cut border
      g.lineJoin = 'round';
      g.strokeStyle = '#fbf8f2';
      g.lineWidth = b * 2;
      g.stroke(path);
      g.fillStyle = '#fbf8f2';
      g.fill(path);
      g.save();
      g.lineWidth = b * 2 + 1.2;
      g.strokeStyle = 'rgba(120,100,90,0.25)';
      g.globalCompositeOperation = 'destination-over';
      g.stroke(path);
      g.restore();
      // Jelly body
      g.save();
      g.clip(path);
      const rg = g.createRadialGradient(-S * 0.12, -S * 0.14, S * 0.02, 0, 0, S * 0.56);
      rg.addColorStop(0, css(mix(col, [255, 255, 255], 0.45)));
      rg.addColorStop(0.55, css(col));
      rg.addColorStop(1, css(deep(col, 1)));
      g.fillStyle = rg;
      g.fillRect(-S, -S, S * 2, S * 2);
      // Small design inside
      const light = css(mix(col, [255, 255, 255], 0.6), 0.75);
      g.fillStyle = light;
      if (st.kind === 'heart' || st.kind === 'star' || st.kind === 'sparkle') {
        g.save();
        g.translate(S * 0.04, S * 0.06);
        g.scale(0.42, 0.42);
        g.fill(path);
        g.restore();
      } else if (st.kind === 'flower') {
        g.beginPath();
        g.arc(0, 0, S * 0.12, 0, TAU);
        g.fillStyle = css(mix([255, 226, 120], col, 0.15), 0.95);
        g.fill();
      } else if (st.kind === 'drop') {
        for (const [x, y, r] of [[0.06, 0.18, 0.08], [-0.1, 0.06, 0.05], [0.12, -0.04, 0.035]]) {
          g.beginPath();
          g.arc(S * x, S * y, S * r, 0, TAU);
          g.strokeStyle = light;
          g.lineWidth = S * 0.018;
          g.stroke();
        }
      } else if (st.kind === 'gem') {
        g.strokeStyle = css(mix(col, [255, 255, 255], 0.55), 0.55);
        g.lineWidth = S * 0.016;
        g.beginPath();
        g.moveTo(-S * 0.48, -S * 0.09);
        g.lineTo(S * 0.48, -S * 0.09);
        for (const x of [-0.3, -0.1, 0.1, 0.3]) {
          g.moveTo(S * x, -S * 0.32);
          g.lineTo(S * (x * 0.6), -S * 0.09);
          g.lineTo(0, S * 0.46);
        }
        g.stroke();
      } else if (st.kind === 'moon' || st.kind === 'cloud') {
        for (const [x, y, r] of [[-0.12, 0.04, 0.04], [0.04, 0.14, 0.03], [-0.22, -0.12, 0.025]]) {
          g.beginPath();
          g.arc(S * x, S * y, S * r, 0, TAU);
          g.fill();
        }
      }
      // Glitter
      for (let i = 0; i < 26; i++) {
        const r = rand(0.006, 0.016) * S;
        g.beginPath();
        g.arc(rand(-0.4, 0.4) * S, rand(-0.4, 0.4) * S, r, 0, TAU);
        g.fillStyle = Math.random() < 0.6 ? `rgba(255,255,255,${rand(0.4, 0.9)})` : css(mix(col, [255, 240, 200], 0.7), rand(0.5, 0.9));
        g.fill();
      }
      // The dome is darker near the edges (the resin is thicker there)
      g.filter = `blur(${Math.max(1, S * 0.04)}px)`;
      g.lineWidth = S * 0.14;
      g.strokeStyle = css(deep(col, 1.6), 0.5);
      g.stroke(path);
      g.filter = 'none';
      // A broad soft reflection + a small sharp highlight + a rim light at the bottom right
      const hx = -S * 0.15;
      const hy = -S * 0.18;
      const hg = g.createRadialGradient(hx, hy, 0, hx, hy, S * 0.26);
      hg.addColorStop(0, 'rgba(255,255,255,0.75)');
      hg.addColorStop(0.5, 'rgba(255,255,255,0.25)');
      hg.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hg;
      g.beginPath();
      g.ellipse(hx, hy, S * 0.26, S * 0.17, -0.6, 0, TAU);
      g.fill();
      g.beginPath();
      g.ellipse(-S * 0.2, -S * 0.22, S * 0.05, S * 0.03, -0.6, 0, TAU);
      g.fillStyle = 'rgba(255,255,255,0.95)';
      g.fill();
      const rim = g.createLinearGradient(-S * 0.3, -S * 0.3, S * 0.4, S * 0.4);
      rim.addColorStop(0, 'rgba(255,255,255,0)');
      rim.addColorStop(0.7, 'rgba(255,255,255,0)');
      rim.addColorStop(1, 'rgba(255,255,255,0.6)');
      g.strokeStyle = rim;
      g.lineWidth = S * 0.035;
      g.stroke(path);
      g.restore();
      st.sprite = c;
      st.size = size;
      // Shadow
      const [sc, sg] = off(size, size);
      sg.translate(size / 2, size / 2);
      sg.filter = `blur(${Math.max(1.5, S * 0.045)}px)`;
      sg.lineWidth = b * 2;
      sg.lineJoin = 'round';
      sg.strokeStyle = sg.fillStyle = 'rgba(20,10,5,0.6)';
      sg.stroke(path);
      sg.fill(path);
      st.shadow = sc;
    };

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const ax = 16;
      const ay = TOP + 6;
      const aw = v.w - 32;
      const ah = v.h - ay - bottom;
      portrait = v.h > v.w * 1.1;
      const gap = 16;
      if (portrait) {
        const sh = clamp(ah * 0.36, 150, 300);
        page = { x: ax, y: ay, w: aw, h: ah - sh - gap };
        sheet = { x: ax + 6, y: ay + ah - sh, w: aw - 12, h: sh };
      } else {
        const sw = clamp(aw * 0.34, 170, 380);
        sheet = { x: ax, y: ay + 4, w: sw, h: ah - 8 };
        page = { x: ax + sw + gap, y: ay, w: aw - sw - gap, h: ah };
      }
      // Keep the page from getting too wide, and center it
      if (page.w > page.h * 1.5) {
        const nw = page.h * 1.5;
        page.x += (page.w - nw) / 2;
        page.w = nw;
      }
      const cc = portrait ? 4 : 2;
      const rr = portrait ? 2 : 4;
      const inner = { x: sheet.x + 10, y: sheet.y + 22, w: sheet.w - 20, h: sheet.h - 32 };
      const newS = clamp(Math.min(inner.w / cc, inner.h / rr) * 0.74, 40, 116);
      const rebuild = Math.abs(newS - S) > 0.5 || !stickers[0].sprite;
      S = newS;
      slots = [];
      for (let i = 0; i < 8; i++) {
        const c = i % cc;
        const r = Math.floor(i / cc);
        slots.push({ x: inner.x + (inner.w * (c + 0.5)) / cc, y: inner.y + (inner.h * (r + 0.5)) / rr });
      }
      if (rebuild) {
        paths = {};
        for (const k of KINDS) paths[k] = shapePath(k, S);
        stickers.forEach(renderSticker);
      }
      for (const st of stickers) place(st, true);
      renderBase();
      dirty = true;
      if (removeHint) showHint();
    };

    const surfRect = (type) => (type === 'page' ? page : type === 'sheet' ? sheet : { x: 0, y: 0, w: v.w, h: v.h });
    const place = (st, snap) => {
      let x;
      let y;
      if (st.state === 'sheet') {
        x = slots[st.i].x;
        y = slots[st.i].y;
      } else if (st.surf) {
        const r = surfRect(st.surf.type);
        x = r.x + st.surf.u * r.w;
        y = r.y + st.surf.v * r.h;
      } else return;
      st.tx = x;
      st.ty = y;
      if (snap) {
        st.x = x;
        st.y = y;
      }
    };

    const renderBase = () => {
      const [c, g] = off(v.w, v.h);
      g.fillStyle = '#25201b';
      g.fillRect(0, 0, v.w, v.h);
      const lamp = g.createRadialGradient(v.w * 0.45, v.h * 0.3, 0, v.w * 0.45, v.h * 0.3, Math.max(v.w, v.h) * 0.8);
      lamp.addColorStop(0, 'rgba(255,215,165,0.09)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.3)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      // Notebook page: beige dot grid, spiral binding
      const P = page;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 20 * v.dpr;
      g.shadowOffsetY = 8 * v.dpr;
      g.beginPath();
      g.roundRect(P.x, P.y, P.w, P.h, 6);
      g.fillStyle = '#ece3cf';
      g.fill();
      g.restore();
      g.save();
      g.beginPath();
      g.roundRect(P.x, P.y, P.w, P.h, 6);
      g.clip();
      const pg = g.createLinearGradient(P.x, P.y, P.x + P.w, P.y + P.h);
      pg.addColorStop(0, 'rgba(255,250,240,0.25)');
      pg.addColorStop(1, 'rgba(120,90,60,0.12)');
      g.fillStyle = pg;
      g.fillRect(P.x, P.y, P.w, P.h);
      const step = clamp(S * 0.26, 14, 24);
      g.fillStyle = 'rgba(110,90,70,0.32)';
      for (let y = P.y + step; y < P.y + P.h - 4; y += step) {
        for (let x = P.x + step; x < P.x + P.w - 4; x += step) {
          g.beginPath();
          g.arc(x, y, 0.9, 0, TAU);
          g.fill();
        }
      }
      g.restore();
      // Spiral binding (along the top edge in portrait, the left edge in landscape)
      const holes = portrait ? Math.floor(P.w / 26) : Math.floor(P.h / 26);
      for (let i = 0; i < holes; i++) {
        const t = (i + 0.5) / holes;
        const hx = portrait ? P.x + P.w * t : P.x + 9;
        const hy = portrait ? P.y + 9 : P.y + P.h * t;
        g.beginPath();
        g.arc(hx, hy, 3.2, 0, TAU);
        g.fillStyle = '#2a241e';
        g.fill();
        g.beginPath();
        if (portrait) g.roundRect(hx - 2.2, hy - 16, 4.4, 17, 2.2);
        else g.roundRect(hx - 16, hy - 2.2, 17, 4.4, 2.2);
        const mg = portrait ? g.createLinearGradient(hx - 2.2, 0, hx + 2.2, 0) : g.createLinearGradient(0, hy - 2.2, 0, hy + 2.2);
        mg.addColorStop(0, '#6f6a63');
        mg.addColorStop(0.5, '#d9d4cb');
        mg.addColorStop(1, '#5c5750');
        g.fillStyle = mg;
        g.fill();
      }
      // Sticker backing sheet: glossy lilac card with a hang hole at the top
      const Q = sheet;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.45)';
      g.shadowBlur = 16 * v.dpr;
      g.shadowOffsetY = 6 * v.dpr;
      g.beginPath();
      g.roundRect(Q.x, Q.y, Q.w, Q.h, 12);
      g.fillStyle = '#dccfe3';
      g.fill();
      g.restore();
      g.save();
      g.beginPath();
      g.roundRect(Q.x, Q.y, Q.w, Q.h, 12);
      g.clip();
      const sg = g.createLinearGradient(Q.x, Q.y, Q.x + Q.w, Q.y + Q.h);
      sg.addColorStop(0, 'rgba(255,255,255,0.22)');
      sg.addColorStop(0.35, 'rgba(255,255,255,0.02)');
      sg.addColorStop(0.42, 'rgba(255,255,255,0.14)');
      sg.addColorStop(0.5, 'rgba(255,255,255,0)');
      sg.addColorStop(1, 'rgba(70,40,80,0.12)');
      g.fillStyle = sg;
      g.fillRect(Q.x, Q.y, Q.w, Q.h);
      g.restore();
      g.beginPath();
      g.ellipse(Q.x + Q.w / 2, Q.y + 11, 9, 4, 0, 0, TAU);
      g.fillStyle = '#25201b';
      g.fill();
      base = c;
    };

    /* ---------- Interaction ---------- */

    const showHint = () => {
      removeHint?.();
      const s0 = slots[0];
      removeHint = api.hint({ x: s0.x, y: s0.y, toX: page.x + page.w * 0.5, toY: page.y + page.h * 0.5 });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    const pick = (p) => {
      for (let i = order.length - 1; i >= 0; i--) {
        const st = order[i];
        const dx = p.x - st.x;
        const dy = p.y - st.y;
        if (dx * dx + dy * dy > (S * 0.62) ** 2) continue;
        const c = Math.cos(-st.rot);
        const s = Math.sin(-st.rot);
        if (dx * dx + dy * dy < (S * 0.3) ** 2 || hit.isPointInPath(paths[st.kind], dx * c - dy * s, dx * s + dy * c)) return st;
      }
      return null;
    };

    const toTop = (st) => {
      order = order.filter((o) => o !== st);
      order.push(st);
    };

    const startHold = (st, p) => {
      held = st;
      press = null;
      toTop(st);
      st.state = 'held';
      st.liftT = 1;
      st.sqT = 0;
      grabOff = { x: st.x - p.x, y: st.y - p.y };
      sound.peel();
      api.haptic(8);
      dirty = true;
    };

    const drop = (st) => {
      held = null;
      const inside = (r) => st.x > r.x && st.x < r.x + r.w && st.y > r.y && st.y < r.y + r.h;
      const type = inside(page) ? 'page' : inside(sheet) ? 'sheet' : 'desk';
      // Pull stickers placed off screen back in a little
      st.x = clamp(st.x, S * 0.3, v.w - S * 0.3);
      st.y = clamp(st.y, S * 0.3, v.h - S * 0.3);
      const r = surfRect(type);
      st.surf = { type, u: (st.x - r.x) / r.w, v: (st.y - r.y) / r.h };
      st.state = 'placed';
      st.liftT = 0;
      st.sqv -= 6; // Squash briefly as it slaps down
      st.used = true;
      st.dvx *= 0.3;
      st.dvy *= 0.3;
      place(st, true);
      sound.stick(type === 'page' ? 1 : 0.7);
      api.haptic(12);
      dirty = true;
      if (!finished && stickers.every((s) => s.used && s.state === 'placed')) {
        finished = true;
        doneTimer = setTimeout(() => {
          glow = 0;
          dirty = true;
          doneTimer = setTimeout(() => api.done(), reducedMotion ? 200 : 520);
        }, 260);
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (held) return;
        const st = pick(p);
        lastP = p;
        lastT = performance.now();
        pvx = pvy = 0;
        if (!st) return;
        if (st.state === 'sheet') startHold(st, p);
        else if (st.state === 'placed') {
          // Treat it as a press at first; peel it up only after the drag moves a little
          press = { st, x: p.x, y: p.y };
          st.sqT = -0.16;
          toTop(st);
          sound.squish();
          api.haptic(6);
          dirty = true;
        }
      },
      move(p, isHeld) {
        if (!isHeld) return;
        const now = performance.now();
        const dt = Math.max(1, now - lastT) / 1000;
        if (lastP) {
          pvx = lerp(pvx, (p.x - lastP.x) / dt, 0.35);
          pvy = lerp(pvy, (p.y - lastP.y) / dt, 0.35);
        }
        lastP = p;
        lastT = now;
        if (press && Math.hypot(p.x - press.x, p.y - press.y) > 9) startHold(press.st, p);
        if (held) {
          held.tx = p.x + grabOff.x;
          held.ty = p.y + grabOff.y;
          dirty = true;
        }
      },
      up() {
        if (press) {
          const st = press.st;
          press = null;
          st.sqT = 0;
          st.sqv += 9; // Puff back up
          st.shine = 0;
          sound.squeak();
          api.haptic([6, 30, 8]);
          dirty = true;
        }
        if (held) drop(held);
        lastP = null;
      },
    });

    /* ---------- Drawing ---------- */

    const drawSlot = (i) => {
      const s = slots[i];
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(stickers[i].rot);
      ctx.lineJoin = 'round';
      ctx.lineWidth = S * 0.11 + 2;
      ctx.strokeStyle = 'rgba(80,50,90,0.2)';
      ctx.stroke(paths[stickers[i].kind]);
      ctx.lineWidth = S * 0.11;
      ctx.strokeStyle = ctx.fillStyle = '#e9e2ee'; // Opaque, so the arcs inside compound shapes don't show through
      ctx.stroke(paths[stickers[i].kind]);
      ctx.fill(paths[stickers[i].kind]);
      ctx.restore();
    };

    const drawSticker = (st) => {
      const lift = ease.outCubic(st.lift);
      const sc = 1 + 0.09 * lift;
      const m = Math.min(0.22, Math.hypot(st.dx, st.dy));
      const ang = Math.atan2(st.dy, st.dx);
      const sq = st.sq;
      const tf = () => {
        ctx.rotate(ang);
        ctx.scale(1 + m, 1 - m * 0.6);
        ctx.rotate(-ang + st.rot);
        ctx.scale(sc * (1 - sq * 0.45), sc * (1 + sq));
      };
      // Shadow: when lifted, it moves farther away and gets lighter
      const so = 2 + 12 * lift;
      ctx.save();
      ctx.globalAlpha = 0.42 - 0.16 * lift;
      ctx.translate(st.x + so * 0.5, st.y + so);
      tf();
      ctx.drawImage(st.shadow, -st.size / 2, -st.size / 2, st.size, st.size);
      ctx.restore();
      ctx.save();
      ctx.translate(st.x, st.y - 3 * lift);
      tf();
      ctx.drawImage(st.sprite, -st.size / 2, -st.size / 2, st.size, st.size);
      // A streak of light sweeps across after it is pressed down
      if (st.shine >= 0 && st.shine <= 1 && !reducedMotion) {
        ctx.clip(paths[st.kind]);
        const x = lerp(-S * 0.7, S * 0.7, ease.inOutSine(st.shine));
        const gr = ctx.createLinearGradient(x - S * 0.2, -S * 0.5, x + S * 0.2, S * 0.5);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.5, 'rgba(255,255,255,0.45)');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(-S, -S, S * 2, S * 2);
      }
      ctx.restore();
    };

    const draw = () => {
      ctx.drawImage(base, 0, 0, v.w, v.h);
      for (let i = 0; i < 8; i++) if (stickers[i].state !== 'sheet') drawSlot(i);
      for (const st of order) drawSticker(st);
      if (glow >= 0 && glow <= 1) {
        const a = Math.sin(Math.PI * glow);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(page.x, page.y, page.w, page.h, 6);
        ctx.clip();
        const cx = page.x + page.w / 2;
        const cy = page.y + page.h / 2;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(page.w, page.h) * 0.7);
        g.addColorStop(0, `rgba(255,248,225,${(0.22 * a).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,248,225,0)');
        ctx.fillStyle = g;
        ctx.fillRect(page.x, page.y, page.w, page.h);
        ctx.restore();
      }
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      let busy = !!held || !!press;
      const h = Math.min(dt, 1 / 30) / 2;
      for (const st of stickers) {
        // While held, it follows the finger with a slight lag; it deforms with speed and jiggles a couple of times when it stops
        if (st === held) {
          const k = 1 - Math.exp(-dt * 28);
          st.x = lerp(st.x, st.tx, k);
          st.y = lerp(st.y, st.ty, k);
        }
        const target = st.lift + (st.liftT - st.lift) * (1 - Math.exp(-dt * 16));
        if (Math.abs(target - st.lift) > 1e-4) busy = true;
        st.lift = target;
        const wantX = st === held && !reducedMotion ? clamp(pvx * 0.00011, -0.2, 0.2) : 0;
        const wantY = st === held && !reducedMotion ? clamp(pvy * 0.00011, -0.2, 0.2) : 0;
        for (let i = 0; i < 2; i++) {
          st.dvx += ((wantX - st.dx) * 320 - st.dvx * 13) * h;
          st.dvy += ((wantY - st.dy) * 320 - st.dvy * 13) * h;
          st.dx += st.dvx * h;
          st.dy += st.dvy * h;
          st.sqv += ((st.sqT - st.sq) * 420 - st.sqv * 15) * h;
          st.sq += st.sqv * h;
        }
        if (Math.abs(st.dx) + Math.abs(st.dy) + Math.abs(st.dvx) + Math.abs(st.dvy) > 2e-3) busy = true;
        if (Math.abs(st.sq - st.sqT) + Math.abs(st.sqv) > 2e-3) busy = true;
        if (st.shine >= 0) {
          st.shine += dt / 0.45;
          if (st.shine > 1) st.shine = -1;
          busy = true;
        }
      }
      if (glow >= 0) {
        glow += dt / 0.9;
        if (glow > 1) glow = -1;
        busy = true;
      }
      pvx *= 0.9;
      pvy *= 0.9;
      if (!busy && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
