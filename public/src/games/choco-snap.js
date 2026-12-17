import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, audioContext, audioOut } from '../kit.js';

// Snapping chocolate: tap or swipe along a groove and the bar snaps apart, showing a crunchy filling of pistachio and crispy pastry shreds at the break and dropping fine crumbs.
// The game finishes once every square is broken off. Press and hold the middle of a square to drag that piece around; tapping the middle of a square snaps it along the nearest groove.
// Coordinates: 1 world unit = one square. A piece's position refers to its top face; the oblique projection offset D runs from the top face down to the table (the chocolate's thickness).

const TOP = 76;
const BOTTOM = 28;
const D = { x: 0.15, y: 0.33 };
const GAP = { x: 0.34, y: 0.42 }; // Spacing between squares once everything is broken apart
const FR = 7; // Sliding friction
const U = 120; // Top-face texture pixels per square
const P = 10;
const GROOVE = 0.22; // How close to a groove a tap must land to count
const TU = 100; // Break-face texture pixels per square
const SW = 720;
const SH = 80;

const hash = (s, x) => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(s, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const vn1 = (s, x) => {
  const i = Math.floor(x);
  let f = x - i;
  f = f * f * (3 - 2 * f);
  return lerp(hash(s, i), hash(s, i + 1), f);
};

const SKINS = [
  { // Dark chocolate
    valley: '#1b0f09', bt: '#6c4431', bl: '#5a3828', bb: '#23130b', br: '#2d1910', p0: '#53321f', p1: '#3d2416',
    shell: '#3b2318', matte: '#4c2f21', side0: '#4a2b1c', side1: '#22130b', dust: 'rgba(160,112,80,',
  },
  { // Milk chocolate
    valley: '#2a170c', bt: '#8f5d3f', bl: '#7a4e34', bb: '#3a2214', br: '#45291a', p0: '#714428', p1: '#5a341f',
    shell: '#5b3824', matte: '#6c4630', side0: '#66402a', side1: '#341e12', dust: 'rgba(190,140,100,',
  },
];

/* ---------- Sound ---------- */

let NB = null;
let voices = 0;
const MAXV = 18;
function noiseBuffer(ac) {
  if (NB && NB.sampleRate === ac.sampleRate) return NB;
  NB = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const d = NB.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return NB;
}
function grain(ac, t, type, f, q, amp, dur) {
  if (voices >= MAXV) return;
  voices++;
  const s = ac.createBufferSource();
  s.buffer = NB;
  const b = ac.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(amp, t + 0.0005);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(b).connect(g).connect(audioOut());
  s.onended = () => {
    voices--;
    g.disconnect();
  };
  s.start(t, Math.random() * 0.9, dur + 0.01);
}
function mode(ac, t, f, amp, te) {
  const o = ac.createOscillator();
  o.frequency.value = f;
  const g = ac.createGain();
  g.gain.setValueAtTime(amp, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + te * 6);
  o.connect(g).connect(audioOut());
  o.onended = () => g.disconnect();
  o.start(t);
  o.stop(t + te * 6 + 0.01);
}
const powerLaw = (min = 0.05) => {
  const a = -0.1;
  const lo = min ** a;
  return (lo + Math.random() * (1 - lo)) ** (1 / a);
};

export default {
  id: 'choco-snap',
  label: 'Snapping chocolate',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7h20v16H8zM18 7v16M8 15h20" /><path d="M21 28h20v14H21z"/><path d="M31 28v14" opacity=".55"/><path d="M21 33l3-1.5 3 1.5 3-1.5 3 1.5 3-1.5 3 1.5" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const skin = SKINS[Math.random() < 0.6 ? 0 : 1];
    const seed = (Math.random() * 1e6) | 0;
    const portrait = v.h - TOP > v.w;
    const COLS = portrait ? 3 : 5;
    const ROWS = portrait ? 5 : 3;
    const TOTAL = COLS * ROWS;
    const WW = COLS + (COLS - 1) * GAP.x + 0.5;
    const WH = ROWS + (ROWS - 1) * GAP.y + D.y + 0.4;

    /* ---------- Textures ---------- */

    // Top face: raised molded squares, gloss, cocoa dust along the edges
    const bar = document.createElement('canvas');
    bar.width = COLS * U + P * 2;
    bar.height = ROWS * U + P * 2;
    {
      const g = bar.getContext('2d');
      g.translate(P, P);
      g.fillStyle = skin.valley;
      g.fillRect(0, 0, COLS * U, ROWS * U);
      const b = U * 0.15;
      const e = U * 0.018;
      const quad = (pts, col) => {
        g.beginPath();
        pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.closePath();
        g.fillStyle = col;
        g.fill();
      };
      for (let j = 0; j < ROWS; j++) {
        for (let i = 0; i < COLS; i++) {
          const x0 = i * U;
          const y0 = j * U;
          const x1 = x0 + U;
          const y1 = y0 + U;
          quad([[x0 + e, y0 + e], [x1 - e, y0 + e], [x1 - b, y0 + b], [x0 + b, y0 + b]], skin.bt);
          quad([[x0 + e, y0 + e], [x0 + b, y0 + b], [x0 + b, y1 - b], [x0 + e, y1 - e]], skin.bl);
          quad([[x0 + e, y1 - e], [x0 + b, y1 - b], [x1 - b, y1 - b], [x1 - e, y1 - e]], skin.bb);
          quad([[x1 - e, y0 + e], [x1 - e, y1 - e], [x1 - b, y1 - b], [x1 - b, y0 + b]], skin.br);
          const pg = g.createLinearGradient(x0 + b, y0 + b, x1 - b, y1 - b);
          pg.addColorStop(0, skin.p0);
          pg.addColorStop(1, skin.p1);
          g.fillStyle = pg;
          g.beginPath();
          g.roundRect(x0 + b, y0 + b, U - 2 * b, U - 2 * b, U * 0.03);
          g.fill();
          // Imprint: a recessed diamond
          const cx = x0 + U / 2;
          const cy = y0 + U / 2;
          const r = U * 0.17;
          const dia = (dx, dy) => {
            g.beginPath();
            g.moveTo(cx + dx, cy - r + dy);
            g.lineTo(cx + r + dx, cy + dy);
            g.lineTo(cx + dx, cy + r + dy);
            g.lineTo(cx - r + dx, cy + dy);
            g.closePath();
          };
          g.lineWidth = U * 0.022;
          dia(1.2, 1.2);
          g.strokeStyle = 'rgba(255,220,190,0.13)';
          g.stroke();
          dia(0, 0);
          g.strokeStyle = 'rgba(10,4,2,0.4)';
          g.stroke();
          // Highlights on the bevels
          g.fillStyle = 'rgba(255,235,215,0.12)';
          g.fillRect(x0 + b * 0.9, y0 + e * 2, U * 0.4, U * 0.03);
        }
      }
      // Gloss: a soft diagonal sheen
      const gl = g.createLinearGradient(0, 0, COLS * U, ROWS * U);
      gl.addColorStop(0, 'rgba(255,240,225,0.0)');
      gl.addColorStop(0.28, 'rgba(255,240,225,0.03)');
      gl.addColorStop(0.36, 'rgba(255,240,225,0.13)');
      gl.addColorStop(0.42, 'rgba(255,240,225,0.04)');
      gl.addColorStop(0.62, 'rgba(255,240,225,0.0)');
      gl.addColorStop(0.7, 'rgba(255,240,225,0.06)');
      gl.addColorStop(1, 'rgba(255,240,225,0.0)');
      g.fillStyle = gl;
      g.fillRect(0, 0, COLS * U, ROWS * U);
      // Cocoa dust: more of it toward the outer edge
      for (let n = 0; n < 2600; n++) {
        const x = Math.random() * COLS * U;
        const y = Math.random() * ROWS * U;
        const edge = Math.min(x, y, COLS * U - x, ROWS * U - y) / U;
        if (Math.random() > Math.exp(-edge * 4) * 0.9 + 0.08) continue;
        g.fillStyle = `${skin.dust}${(Math.random() * 0.35 + 0.08).toFixed(2)})`;
        g.fillRect(x, y, rand(0.8, 2.2), rand(0.8, 2.2));
      }
    }

    // Break face: chocolate shell layers on top and bottom, with pistachio cream and golden crispy shreds in between
    const sec = document.createElement('canvas');
    sec.width = SW;
    sec.height = SH;
    {
      const g = sec.getContext('2d');
      const b1 = (x) => SH * (0.24 + 0.03 * Math.sin(x * 0.05) + 0.02 * Math.sin(x * 0.17));
      const b2 = (x) => SH * (0.8 + 0.025 * Math.sin(x * 0.04 + 2) + 0.015 * Math.sin(x * 0.2));
      g.fillStyle = skin.matte;
      g.fillRect(0, 0, SW, SH);
      g.beginPath();
      g.moveTo(0, b1(0));
      for (let x = 0; x <= SW; x += 8) g.lineTo(x, b1(x));
      for (let x = SW; x >= 0; x -= 8) g.lineTo(x, b2(x));
      g.closePath();
      g.fillStyle = '#7f8a3c';
      g.fill();
      g.save();
      g.clip();
      for (let n = 0; n < 160; n++) {
        g.fillStyle = Math.random() < 0.5 ? 'rgba(160,168,86,0.6)' : 'rgba(96,104,44,0.6)';
        g.beginPath();
        g.ellipse(Math.random() * SW, rand(SH * 0.2, SH * 0.85), rand(3, 9), rand(2, 5), rand(0, 3), 0, Math.PI * 2);
        g.fill();
      }
      const gold = ['#d8a85c', '#c08a45', '#e8c27c', '#a8743a', '#f0d496'];
      g.lineCap = 'round';
      for (let n = 0; n < 900; n++) {
        const x = Math.random() * SW;
        const y = rand(SH * 0.2, SH * 0.86);
        const l = rand(5, 16);
        const a = rand(-0.7, 0.7) + (Math.random() < 0.25 ? 1.4 : 0);
        g.strokeStyle = gold[(Math.random() * gold.length) | 0];
        g.lineWidth = rand(0.9, 2);
        g.beginPath();
        g.moveTo(x, y);
        g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + rand(-3, 3), y + Math.sin(a) * l * 0.5 + rand(-3, 3), x + Math.cos(a) * l, y + Math.sin(a) * l);
        g.stroke();
      }
      // Small crunchy air pockets
      for (let n = 0; n < 260; n++) {
        g.fillStyle = 'rgba(40,30,8,0.45)';
        g.fillRect(Math.random() * SW, rand(SH * 0.22, SH * 0.84), rand(1, 2.5), rand(1, 2));
      }
      g.restore();
      // Shell break face: matte grain
      for (let n = 0; n < 1600; n++) {
        const x = Math.random() * SW;
        const y = Math.random() * SH;
        if (y > b1(x) && y < b2(x)) continue;
        g.fillStyle = Math.random() < 0.5 ? 'rgba(255,220,190,0.08)' : 'rgba(0,0,0,0.18)';
        g.fillRect(x, y, rand(1, 2), rand(1, 2));
      }
      g.fillStyle = 'rgba(255,225,200,0.18)';
      g.fillRect(0, 0, SW, 1.5);
    }

    /* ---------- Layout ---------- */

    let S = 60;
    let X0 = 0;
    let Y0 = 0;
    let bounds = { x0: -3, x1: 3, y0: -3, y1: 3 };
    const table = document.createElement('canvas');
    const tctx = table.getContext('2d');
    const debris = [];
    let dirty = true;

    const toScreen = (x, y) => [X0 + x * S, Y0 + y * S];

    const stampCrumb = (c) => {
      const [x, y] = toScreen(c.x, c.y);
      drawCrumb(tctx, c, x, y);
    };

    const drawTable = () => {
      table.width = Math.round(v.w * v.dpr);
      table.height = Math.round(v.h * v.dpr);
      tctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      // Baking paper
      const [ax, ay] = toScreen(bounds.x0 - 0.08, bounds.y0 - 0.08);
      const [bx, by] = toScreen(bounds.x1 + 0.08, bounds.y1 + 0.08);
      tctx.save();
      tctx.shadowColor = 'rgba(0,0,0,0.45)';
      tctx.shadowBlur = 18 * v.dpr;
      tctx.shadowOffsetY = 6 * v.dpr;
      tctx.beginPath();
      tctx.roundRect(ax, ay, bx - ax, by - ay, 4);
      const pg = tctx.createLinearGradient(ax, ay, bx, by);
      pg.addColorStop(0, '#c9bba3');
      pg.addColorStop(1, '#a8997f');
      tctx.fillStyle = pg;
      tctx.fill();
      tctx.restore();
      tctx.save();
      tctx.clip();
      for (let n = 0; n < 9; n++) {
        tctx.strokeStyle = n % 2 ? 'rgba(255,250,240,0.12)' : 'rgba(80,60,40,0.07)';
        tctx.lineWidth = rand(1, 3);
        tctx.beginPath();
        const x = rand(ax, bx);
        tctx.moveTo(x, ay);
        tctx.lineTo(x + rand(-60, 60), by);
        tctx.stroke();
      }
      const lg = tctx.createRadialGradient(ax, ay, 0, ax, ay, Math.hypot(bx - ax, by - ay));
      lg.addColorStop(0, 'rgba(255,240,220,0.08)');
      lg.addColorStop(1, 'rgba(20,12,6,0.25)');
      tctx.fillStyle = lg;
      tctx.fillRect(ax, ay, bx - ax, by - ay);
      tctx.restore();
      for (const c of debris) stampCrumb(c);
    };

    const layout = () => {
      const m = v.w < 520 ? 16 : 32;
      const aw = v.w - m * 2;
      const ah = v.h - TOP - BOTTOM - m;
      S = Math.min(aw / WW, ah / WH, 122);
      // Center the baking paper in the available area; the chocolate (including its thickness) must stay on the paper
      const hw = Math.min(aw / S / 2, WW / 2 + 0.5) - 0.08;
      const hh = Math.min(ah / S / 2, WH / 2 + 0.4) - 0.08;
      bounds = { x0: D.x / 2 - hw, x1: D.x / 2 + hw, y0: D.y / 2 - hh, y1: D.y / 2 + hh };
      X0 = v.w / 2 - (S * D.x) / 2;
      Y0 = TOP + (v.h - TOP - BOTTOM) / 2 - (S * D.y) / 2;
      drawTable();
      dirty = true;
      if (removeHint) showHint();
    };

    /* ---------- State ---------- */

    const pieces = [
      { c0: 0, c1: COLS, r0: 0, r1: ROWS, x: 0, y: 0, a: 0, vx: 0, vy: 0, va: 0, z: 0, vz: 0, held: false, wob: 0, free: false },
    ];
    const crumbs = [];
    const puffs = [];
    const flashes = [];
    const ptrs = new Map();
    let hover = null;
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;

    const cos = Math.cos;
    const sin = Math.sin;
    const center = (p) => [(p.c0 + p.c1) / 2, (p.r0 + p.r1) / 2];
    const toWorld = (p, u, w) => {
      const [cu, cv] = center(p);
      const c = cos(p.a);
      const s = sin(p.a);
      return [p.x + c * (u - cu) - s * (w - cv), p.y + s * (u - cu) + c * (w - cv)];
    };
    const toLocal = (p, wx, wy) => {
      const [cu, cv] = center(p);
      const c = cos(p.a);
      const s = sin(p.a);
      const dx = wx - p.x;
      const dy = wy - p.y;
      return [cu + c * dx + s * dy, cv - s * dx + c * dy];
    };
    const screenToWorld = (sx, sy) => [(sx - X0) / S, (sy - Y0) / S];
    const lift = (p) => (p.held ? 0.08 : 0) + p.z * 0.25;

    // Jagged break edges: continuous along the same groove, so the two broken faces fit together exactly
    const jag = (key, s) => (vn1(seed + key, s * 7) - 0.5) * 0.07 + (vn1(seed + key + 31, s * 19) - 0.5) * 0.025;

    const showHint = () => {
      removeHint?.();
      const p = pieces[0];
      const r = Math.floor(ROWS / 2);
      const [wx, wy] = toWorld(p, COLS / 2 + (COLS % 2 ? 0 : 0.5), r);
      const [sx, sy] = toScreen(wx, wy);
      removeHint = api.hint({ x: sx, y: sy });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */

    const ac = audioContext();
    const snapSound = (len) => {
      if (ac.state !== 'running') return;
      noiseBuffer(ac);
      const t = ac.currentTime + 0.003;
      const k = clamp((len - 1) / 4, 0, 1);
      // Clean, crisp broadband click
      grain(ac, t, 'highpass', 1600, 0.7, 1.0, 0.0035);
      grain(ac, t, 'bandpass', rand(3500, 5000), 1.2, 0.5, 0.006);
      // 300–600 Hz body
      grain(ac, t, 'lowpass', lerp(600, 320, k) * rand(0.9, 1.1), 1.4, 0.95, 0.055);
      const f = lerp(560, 360, k) * rand(0.92, 1.08);
      mode(ac, t, f, 0.32, 0.012);
      mode(ac, t, f * 2.37, 0.14, 0.006);
      mode(ac, t, f * 4.1, 0.07, 0.003);
      // Filling crunch: dense grains whose energy decays quickly
      let tt = t + 0.004;
      let E = 1;
      const n = 22 + len * 5;
      for (let i = 0; i < n && E > 0.04; i++) {
        tt += rand(0.002, 0.009);
        E *= 0.93;
        grain(ac, tt, 'bandpass', rand(1800, 7000), rand(3, 7), Math.min(1, powerLaw() * 1.3) * E * 0.75, rand(0.003, 0.01));
      }
    };
    const sprinkle = (n) => {
      if (ac.state !== 'running' || !n) return;
      noiseBuffer(ac);
      const t = ac.currentTime + 0.005;
      for (let i = 0; i < Math.min(n, 4); i++) grain(ac, t + Math.random() * 0.03, 'bandpass', rand(3000, 8000), 4, powerLaw() * 0.22, 0.004);
    };

    /* ---------- Snapping ---------- */

    const spawnCrumbs = (p, dir, line, nWorld) => {
      const along = dir === 'c' ? [p.r0, p.r1] : [p.c0, p.c1];
      const count = Math.round((along[1] - along[0]) * (reducedMotion ? 8 : 16));
      for (let i = 0; i < count; i++) {
        const s = rand(along[0], along[1]);
        const [wx, wy] = dir === 'c' ? toWorld(p, line, s) : toWorld(p, s, line);
        const side = Math.random() < 0.5 ? -1 : 1;
        const sp = rand(0.3, 1.5);
        const kind = Math.random();
        crumbs.push({
          x: wx + D.x,
          y: wy + D.y,
          h: rand(0.4, 1),
          vx: nWorld[0] * side * sp + rand(-0.3, 0.3),
          vy: nWorld[1] * side * sp + rand(-0.3, 0.3),
          vh: rand(1.5, 4.5),
          kind: kind < 0.42 ? 0 : kind < 0.82 ? 1 : 2, // chocolate chip / crispy shred / pistachio
          size: rand(0.02, 0.055),
          rot: rand(0, Math.PI),
          col: (Math.random() * 4) | 0,
        });
      }
      if (!reducedMotion) {
        for (let i = 0; i < 5; i++) {
          const s = rand(along[0], along[1]);
          const [wx, wy] = dir === 'c' ? toWorld(p, line, s) : toWorld(p, s, line);
          puffs.push({ x: wx, y: wy, r: rand(0.08, 0.16), t: 0 });
        }
      }
    };

    const snap = (p, dir, line) => {
      const i = pieces.indexOf(p);
      if (i < 0) return;
      const A = { ...p, held: false, wob: 0 };
      const B = { ...p, held: false, wob: 0 };
      if (dir === 'c') {
        A.c1 = line;
        B.c0 = line;
      } else {
        A.r1 = line;
        B.r0 = line;
      }
      for (const q of [A, B]) {
        const [cu, cv] = center(q);
        [q.x, q.y] = toWorld(p, cu, cv);
      }
      const n = dir === 'c' ? [cos(p.a), sin(p.a)] : [-sin(p.a), cos(p.a)];
      const mA = (A.c1 - A.c0) * (A.r1 - A.r0);
      const mB = (B.c1 - B.c0) * (B.r1 - B.r0);
      const sep = (dir === 'c' ? 0.36 : 0.5) * FR;
      const vA = (sep * mB) / (mA + mB);
      const vB = (sep * mA) / (mA + mB);
      A.vx = p.vx - n[0] * vA;
      A.vy = p.vy - n[1] * vA;
      B.vx = p.vx + n[0] * vB;
      B.vy = p.vy + n[1] * vB;
      A.va = rand(-0.5, 0.5) / mA;
      B.va = rand(-0.5, 0.5) / mB;
      A.vz = B.vz = reducedMotion ? 0 : 0.9;
      pieces.splice(i, 1, A, B);
      flashes.push({ p: A, dir, line, t: 0, x: p.x, y: p.y, a: p.a, c0: p.c0, c1: p.c1, r0: p.r0, r1: p.r1 });
      spawnCrumbs(p, dir, line, n);
      const len = dir === 'c' ? p.r1 - p.r0 : p.c1 - p.c0;
      snapSound(len);
      api.haptic(14);
      removeHint?.();
      removeHint = null;
      hover = null;
      dirty = true;
      if (pieces.length >= TOTAL && !finished) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 520);
      }
    };

    // Which piece was tapped, and how close the tap is to which groove
    const pick = (sx, sy) => {
      const [wx, wy] = screenToWorld(sx, sy);
      for (let i = pieces.length - 1; i >= 0; i--) {
        const p = pieces[i];
        const l = lift(p);
        const [u, w] = toLocal(p, wx + l * 0.3, wy + l);
        if (u < p.c0 - 0.04 || u > p.c1 + 0.04 || w < p.r0 - 0.04 || w > p.r1 + 0.04) continue;
        let best = null;
        for (let c = p.c0 + 1; c < p.c1; c++) {
          const d = Math.abs(u - c);
          if (!best || d < best.d) best = { dir: 'c', line: c, d };
        }
        for (let r = p.r0 + 1; r < p.r1; r++) {
          const d = Math.abs(w - r);
          if (!best || d < best.d) best = { dir: 'r', line: r, d };
        }
        return { p, u, w, best };
      }
      return null;
    };

    // Swiping across a groove: snap when two consecutive points land on opposite sides of it
    const sweep = (ax, ay, bx, by) => {
      const [aw0, aw1] = screenToWorld(ax, ay);
      const [bw0, bw1] = screenToWorld(bx, by);
      for (const p of [...pieces]) {
        if (p.held) continue;
        const [u0, w0] = toLocal(p, aw0, aw1);
        const [u1, w1] = toLocal(p, bw0, bw1);
        for (let c = p.c0 + 1; c < p.c1; c++) {
          if ((u0 - c) * (u1 - c) >= 0) continue;
          const t = (c - u0) / (u1 - u0);
          const w = lerp(w0, w1, t);
          if (w > p.r0 - 0.1 && w < p.r1 + 0.1) {
            snap(p, 'c', c);
            return;
          }
        }
        for (let r = p.r0 + 1; r < p.r1; r++) {
          if ((w0 - r) * (w1 - r) >= 0) continue;
          const t = (r - w0) / (w1 - w0);
          const u = lerp(u0, u1, t);
          if (u > p.c0 - 0.1 && u < p.c1 + 0.1) {
            snap(p, 'r', r);
            return;
          }
        }
      }
    };

    // Dragging a square outward: the grooves between the held square and the rest break
    const pullApart = (st, pt) => {
      const p = st.piece;
      const [ax, ay] = screenToWorld(st.x0, st.y0);
      const [bx, by] = screenToWorld(pt.x, pt.y);
      const c = cos(p.a);
      const s = sin(p.a);
      const du = c * (bx - ax) + s * (by - ay);
      const dw = -s * (bx - ax) + c * (by - ay);
      const gu = clamp(Math.floor(st.gu), p.c0, p.c1 - 1);
      const gw = clamp(Math.floor(st.gw), p.r0, p.r1 - 1);
      const choose = (g, lo, hi, d) => {
        const a = d > 0 ? g : g + 1;
        const b = d > 0 ? g + 1 : g;
        if (a > lo && a < hi) return a;
        if (b > lo && b < hi) return b;
        return null;
      };
      const axes = Math.abs(dw) >= Math.abs(du) ? ['r', 'c'] : ['c', 'r'];
      for (const dir of axes) {
        const line = dir === 'r' ? choose(gw, p.r0, p.r1, dw) : choose(gu, p.c0, p.c1, du);
        if (line == null) continue;
        p.held = false;
        p.free = false;
        snap(p, dir, line);
        const q = pieces.find((o) => gu >= o.c0 && gu < o.c1 && gw >= o.r0 && gw < o.r1);
        if (q) {
          q.held = true;
          pieces.splice(pieces.indexOf(q), 1);
          pieces.push(q);
          const [wx, wy] = screenToWorld(pt.x, pt.y);
          st.piece = q;
          st.off = [q.x - wx, q.y - wy];
        } else {
          st.piece = null;
        }
        return;
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(pt) {
        const hit = pick(pt.x, pt.y);
        const st = { x: pt.x, y: pt.y, x0: pt.x, y0: pt.y, t0: performance.now(), piece: null, hit };
        ptrs.set(pt.id, st);
        if (hit && hit.best && hit.best.d < GROOVE) {
          snap(hit.p, hit.best.dir, hit.best.line);
          st.hit = null;
        } else if (hit && !hit.p.held) {
          // Holding the middle of a square: pick it up
          const [wx, wy] = screenToWorld(pt.x, pt.y);
          st.piece = hit.p;
          st.off = [hit.p.x - wx, hit.p.y - wy];
          st.gu = hit.u;
          st.gw = hit.w;
          st.broke = false;
          hit.p.held = true;
          api.sfx.tick({ pitch: 1.35, gain: 0.18 });
          pieces.splice(pieces.indexOf(hit.p), 1);
          pieces.push(hit.p);
          dirty = true;
        }
      },
      move(pt, held) {
        if (!held) {
          const h = pick(pt.x, pt.y);
          const nh = h && h.best && h.best.d < GROOVE ? { p: h.p, dir: h.best.dir, line: h.best.line } : null;
          if ((nh && (!hover || hover.p !== nh.p || hover.line !== nh.line || hover.dir !== nh.dir)) || (!nh && hover)) {
            hover = nh;
            dirty = true;
          }
          return;
        }
        const st = ptrs.get(pt.id);
        if (!st) return;
        if (st.piece && !st.broke && Math.hypot(pt.x - st.x0, pt.y - st.y0) > 14) {
          st.broke = true;
          pullApart(st, pt);
        }
        if (st.piece) {
          const [wx, wy] = screenToWorld(pt.x, pt.y);
          const p = st.piece;
          if (Math.hypot(pt.x - st.x0, pt.y - st.y0) > 14) p.free = true;
          const nx = wx + st.off[0];
          const ny = wy + st.off[1];
          p.vx = lerp(p.vx, (nx - p.x) / 0.016, 0.3);
          p.vy = lerp(p.vy, (ny - p.y) / 0.016, 0.3);
          p.x = nx;
          p.y = ny;
          dirty = true;
        } else {
          sweep(st.x, st.y, pt.x, pt.y);
        }
        st.x = pt.x;
        st.y = pt.y;
      },
      up(pt) {
        const st = ptrs.get(pt.id);
        ptrs.delete(pt.id);
        if (!st || !st.piece) return;
        const p = st.piece;
        p.held = false;
        p.vx = clamp(p.vx, -4, 4);
        p.vy = clamp(p.vy, -4, 4);
        const moved = Math.hypot(pt.x - st.x0, pt.y - st.y0);
        if (moved < 10 && performance.now() - st.t0 < 400) {
          // Tapping the middle of a square: snap along the nearest groove; a lone square just wobbles
          const hit = pick(pt.x, pt.y);
          if (hit && hit.p === p && hit.best) snap(p, hit.best.dir, hit.best.line);
          else {
            p.wob = 1;
            api.sfx.tick({ pitch: 1.5, gain: 0.25 });
          }
        } else {
          api.sfx.tick({ pitch: 1.1, gain: 0.3 });
          api.haptic(6);
        }
        dirty = true;
      },
    });

    /* ---------- Drawing ---------- */

    function drawCrumb(g, c, x, y) {
      const s = c.size * S;
      g.save();
      g.translate(x, y);
      g.rotate(c.rot);
      if (c.kind === 0) {
        g.fillStyle = [skin.shell, skin.matte, skin.p0, skin.side1][c.col];
        g.fillRect(-s * 0.5, -s * 0.35, s, s * 0.7);
        g.fillStyle = 'rgba(255,225,200,0.18)';
        g.fillRect(-s * 0.5, -s * 0.35, s, Math.max(0.6, s * 0.15));
      } else if (c.kind === 1) {
        g.strokeStyle = ['#d8a85c', '#c08a45', '#e8c27c', '#a8743a'][c.col];
        g.lineWidth = Math.max(0.9, S * 0.012);
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(-s, 0);
        g.quadraticCurveTo(0, s * 0.6, s, 0);
        g.stroke();
      } else {
        g.fillStyle = ['#8d9a46', '#7a873a', '#a3ad5a', '#6f7a33'][c.col];
        g.beginPath();
        g.arc(0, 0, s * 0.42, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }

    // Top-face outline (grid coordinates), with jagged broken edges
    const outline = (p) => {
      const pts = [];
      const brokenT = p.r0 > 0;
      const brokenB = p.r1 < ROWS;
      const brokenL = p.c0 > 0;
      const brokenR = p.c1 < COLS;
      const step = 1 / 6;
      const seg = (fromU, toU, fixed, broken, key, horiz) => {
        const n = broken ? Math.max(1, Math.round(Math.abs(toU - fromU) / step)) : 1;
        for (let i = 0; i <= n; i++) {
          const s = lerp(fromU, toU, i / n);
          const o = broken ? jag(key, s) : 0;
          pts.push(horiz ? [s, fixed + o] : [fixed + o, s]);
        }
      };
      seg(p.c0, p.c1, p.r0, brokenT, 1000 + p.r0, true);
      seg(p.r0, p.r1, p.c1, brokenR, 2000 + p.c1, false);
      seg(p.c1, p.c0, p.r1, brokenB, 1000 + p.r1, true);
      seg(p.r1, p.r0, p.c0, brokenL, 2000 + p.c0, false);
      return { pts, sides: [[0, brokenT, 1000 + p.r0], [1, brokenR, 2000 + p.c1], [2, brokenB, 1000 + p.r1], [3, brokenL, 2000 + p.c0]] };
    };

    const frame = (p) => {
      const [cu, cv] = center(p);
      const l = lift(p);
      const [sx, sy] = toScreen(p.x - l * 0.3, p.y - l);
      const wob = p.wob > 0 && !reducedMotion ? Math.sin(p.wob * 22) * 0.05 * p.wob : 0;
      ctx.translate(sx, sy);
      ctx.rotate(p.a + wob);
      ctx.scale(S, S);
      ctx.translate(-cu, -cv);
    };

    const pathOf = (pts) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    };

    const drawShadow = (p) => {
      ctx.save();
      frame(p);
      const c = cos(-p.a);
      const s = sin(-p.a);
      const l = lift(p);
      const dx = c * (D.x + l * 0.3) - s * (D.y + l);
      const dy = s * (D.x + l * 0.3) + c * (D.y + l);
      const w = p.c1 - p.c0;
      const h = p.r1 - p.r0;
      for (const [g, a] of [[0.1, 0.16], [0.03, 0.3]]) {
        ctx.beginPath();
        ctx.roundRect(p.c0 + dx - g + 0.03, p.r0 + dy - g + 0.05, w + g * 2, h + g * 2, g + 0.02);
        ctx.fillStyle = `rgba(20,10,4,${a + l * 0.1})`;
        ctx.fill();
      }
      ctx.restore();
    };

    const drawPiece = (p) => {
      const { pts, sides } = outline(p);
      ctx.save();
      frame(p);
      // Convert the oblique projection offset to this piece's local coordinates
      const c = cos(-(p.a));
      const s = sin(-(p.a));
      const dx = c * D.x - s * D.y;
      const dy = s * D.x + c * D.y;
      const normals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      // Index range of each side within pts
      let idx = 0;
      const ranges = sides.map(([k, broken]) => {
        const len = k % 2 === 0 ? p.c1 - p.c0 : p.r1 - p.r0;
        const n = broken ? Math.max(1, Math.round(len * 6)) : 1;
        const r = [idx, idx + n];
        idx += n + 1;
        return r;
      });
      for (const [k, broken, key] of sides) {
        const [nx, ny] = normals[k];
        const facing = nx * dx + ny * dy;
        if (facing <= 0.001) continue;
        const [i0, i1] = ranges[k];
        const top = pts.slice(i0, i1 + 1);
        ctx.beginPath();
        top.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        for (let i = top.length - 1; i >= 0; i--) ctx.lineTo(top[i][0] + dx, top[i][1] + dy);
        ctx.closePath();
        // Light comes from the top left: faces turned toward the bottom right are darker
        const ang = p.a + wobOf(p);
        const wx = nx * Math.cos(ang) - ny * Math.sin(ang);
        const wy = nx * Math.sin(ang) + ny * Math.cos(ang);
        const dark = clamp(0.12 + 0.22 * (wx * 0.6 + wy * 0.8) + (k === 1 ? 0.08 : 0), 0, 0.5);
        if (broken) {
          ctx.fillStyle = skin.matte;
          ctx.fill();
          ctx.save();
          ctx.clip();
          const [ax, ay] = top[0];
          const [bx, by] = top[top.length - 1];
          const L = Math.hypot(bx - ax, by - ay);
          const ex = (bx - ax) / L;
          const ey = (by - ay) / L;
          const sx = hash(seed, key * 7 + (k % 2 ? p.r0 : p.c0)) * (SW - L * TU - 2);
          ctx.transform(ex / TU, ey / TU, dx / SH, dy / SH, ax - dx * 0.12 - ex * 0.05, ay - dy * 0.12 - ey * 0.05);
          const sw = Math.min(SW - sx, L * TU + 12);
          ctx.drawImage(sec, sx, 0, sw, SH, 0, 0, sw, SH * 1.12);
          ctx.restore();
          ctx.fillStyle = `rgba(0,0,0,${dark * 0.8})`;
          ctx.fill();
        } else {
          const [ax, ay] = top[0];
          const gr = ctx.createLinearGradient(ax, ay, ax + dx, ay + dy);
          gr.addColorStop(0, skin.side0);
          gr.addColorStop(1, skin.side1);
          ctx.fillStyle = gr;
          ctx.fill();
          ctx.fillStyle = `rgba(0,0,0,${dark})`;
          ctx.fill();
        }
      }
      // Top face
      pathOf(pts);
      ctx.save();
      ctx.clip();
      ctx.drawImage(bar, -P / U, -P / U, bar.width / U, bar.height / U);
      ctx.restore();
      // A matte highlight along broken edges
      ctx.lineWidth = 1.2 / S;
      for (const [k, broken] of sides) {
        if (!broken) continue;
        const [i0, i1] = ranges[k];
        ctx.beginPath();
        for (let i = i0; i <= i1; i++) (i === i0 ? ctx.moveTo : ctx.lineTo).call(ctx, pts[i][0], pts[i][1]);
        ctx.strokeStyle = 'rgba(255,225,200,0.2)';
        ctx.stroke();
      }
      if (hover && hover.p === p) {
        ctx.beginPath();
        if (hover.dir === 'c') {
          ctx.moveTo(hover.line, p.r0 + 0.06);
          ctx.lineTo(hover.line, p.r1 - 0.06);
        } else {
          ctx.moveTo(p.c0 + 0.06, hover.line);
          ctx.lineTo(p.c1 - 0.06, hover.line);
        }
        ctx.strokeStyle = 'rgba(255,230,205,0.22)';
        ctx.lineWidth = 3 / S;
        ctx.stroke();
      }
      ctx.restore();
    };
    const wobOf = (p) => (p.wob > 0 && !reducedMotion ? Math.sin(p.wob * 22) * 0.05 * p.wob : 0);

    const drawFlash = (f) => {
      const k = f.t;
      ctx.save();
      const fake = { ...f, held: false, z: 0, wob: 0 };
      frame(fake);
      ctx.beginPath();
      const n = 12;
      for (let i = 0; i <= n; i++) {
        const s = f.dir === 'c' ? lerp(f.r0, f.r1, i / n) : lerp(f.c0, f.c1, i / n);
        const key = (f.dir === 'c' ? 2000 : 1000) + f.line;
        const o = jag(key, s);
        const [x, y] = f.dir === 'c' ? [f.line + o, s] : [s, f.line + o];
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = `rgba(255,236,210,${0.55 * (1 - k)})`;
      ctx.lineWidth = (2 + 4 * (1 - k)) / S;
      ctx.stroke();
      ctx.restore();
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      let busy = dirty;
      dirty = false;

      for (const p of pieces) {
        if (!p.held && !p.free) {
          // Pieces that haven't been dragged slowly slide into their spread-out grid positions, lining up neatly
          const [cu, cv] = center(p);
          const tx = (cu - COLS / 2) * (1 + GAP.x);
          const ty = (cv - ROWS / 2) * (1 + GAP.y);
          const ex = tx - p.x;
          const ey = ty - p.y;
          if (Math.abs(ex) + Math.abs(ey) > 0.002) {
            p.vx += ex * 9 * dt;
            p.vy += ey * 9 * dt;
            p.va -= p.a * 3 * dt;
          }
        }
        if (!p.held) {
          const f = Math.exp(-FR * dt);
          if (Math.abs(p.vx) + Math.abs(p.vy) + Math.abs(p.va) > 0.002) {
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.a = clamp(p.a + p.va * dt, -0.22, 0.22);
            p.vx *= f;
            p.vy *= f;
            p.va *= f;
            busy = true;
          } else {
            p.vx = p.vy = p.va = 0;
          }
        }
        if (p.z > 0 || p.vz) {
          p.vz -= 14 * dt;
          p.z += p.vz * dt;
          if (p.z <= 0) {
            p.z = 0;
            p.vz = Math.abs(p.vz) > 0.8 ? -p.vz * 0.25 : 0;
          }
          busy = true;
        }
        if (p.wob > 0) {
          p.wob = Math.max(0, p.wob - dt * 2.2);
          busy = true;
        }
      }

      // Push pieces apart (including their projected thickness) and keep them on the baking paper
      for (let it = 0; it < 3; it++) {
        for (let i = 0; i < pieces.length; i++) {
          const A = pieces[i];
          const ba = box(A);
          for (let j = i + 1; j < pieces.length; j++) {
            const B = pieces[j];
            const bb = box(B);
            const m = 0.07;
            const ox = Math.min(ba[2], bb[2]) - Math.max(ba[0], bb[0]) + m;
            const oy = Math.min(ba[3], bb[3]) - Math.max(ba[1], bb[1]) + m;
            if (ox <= 0 || oy <= 0) continue;
            const ma = A.held ? 1e3 : (A.c1 - A.c0) * (A.r1 - A.r0);
            const mb = B.held ? 1e3 : (B.c1 - B.c0) * (B.r1 - B.r0);
            const ka = mb / (ma + mb);
            const kb = ma / (ma + mb);
            if (ox < oy) {
              const sgn = A.x < B.x ? -1 : 1;
              A.x += sgn * ox * ka * 0.5;
              B.x -= sgn * ox * kb * 0.5;
            } else {
              const sgn = A.y < B.y ? -1 : 1;
              A.y += sgn * oy * ka * 0.5;
              B.y -= sgn * oy * kb * 0.5;
            }
            busy = true;
          }
        }
      }
      for (const p of pieces) {
        const b = box(p);
        if (b[0] < bounds.x0) { p.x += bounds.x0 - b[0]; p.vx = Math.abs(p.vx) * 0.3; }
        if (b[2] > bounds.x1) { p.x -= b[2] - bounds.x1; p.vx = -Math.abs(p.vx) * 0.3; }
        if (b[1] < bounds.y0) { p.y += bounds.y0 - b[1]; p.vy = Math.abs(p.vy) * 0.3; }
        if (b[3] > bounds.y1) { p.y -= b[3] - bounds.y1; p.vy = -Math.abs(p.vy) * 0.3; }
      }

      // Crumbs
      let landed = 0;
      for (let i = crumbs.length - 1; i >= 0; i--) {
        const c = crumbs[i];
        c.vh -= 22 * dt;
        c.h += c.vh * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.rot += dt * 6;
        if (c.h <= 0) {
          c.h = 0;
          crumbs.splice(i, 1);
          debris.push(c);
          if (debris.length > 700) debris.shift();
          stampCrumb(c);
          landed++;
        }
      }
      if (landed) sprinkle(landed);
      for (let i = puffs.length - 1; i >= 0; i--) {
        puffs[i].t += dt / 0.55;
        if (puffs[i].t >= 1) puffs.splice(i, 1);
      }
      for (let i = flashes.length - 1; i >= 0; i--) {
        flashes[i].t += dt / 0.12;
        if (flashes[i].t >= 1) flashes.splice(i, 1);
      }
      if (crumbs.length || puffs.length || flashes.length) busy = true;
      if (!busy) return;

      v.clear();
      ctx.drawImage(table, 0, 0, v.w, v.h);
      const order = [...pieces].sort((a, b) => (a.held - b.held) || a.y + (a.r1 - a.r0) / 2 - (b.y + (b.r1 - b.r0) / 2));
      for (const p of order) drawShadow(p);
      for (const p of order) drawPiece(p);
      for (const f of flashes) drawFlash(f);
      for (const c of crumbs) {
        const [x, y] = toScreen(c.x - D.x * c.h, c.y - D.y * c.h);
        drawCrumb(ctx, c, x, y);
      }
      for (const f of puffs) {
        const [x, y] = toScreen(f.x, f.y - f.t * 0.15);
        const r = f.r * S * (0.6 + f.t);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `${skin.dust}${(0.22 * (1 - f.t)).toFixed(3)})`);
        g.addColorStop(1, `${skin.dust}0)`);
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    });

    // Bounding box in world coordinates (top face + thickness below it)
    function box(p) {
      const w = (p.c1 - p.c0) / 2;
      const h = (p.r1 - p.r0) / 2;
      const c = Math.abs(cos(p.a));
      const s = Math.abs(sin(p.a));
      const hx = c * w + s * h;
      const hy = s * w + c * h;
      return [p.x - hx, p.y - hy, p.x + hx + D.x, p.y + hy + D.y];
    }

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
