import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Masking tape: strips of masking tape crisscross a painted board. Grab one end of a strip and pull it back;
// the tape folds back along a crease (back side up), revealing white paper and crisp paint edges. Past the halfway point it rips off in one go and flies away.
// Each strip gets a pre-drawn "straightened" texture (with the paint at its position); the lifted part is cut into short segments and mapped on with affine transforms.

const TOP = 76;
const TAU = Math.PI * 2;
const ZIP = 0.4; // Past this fraction, the rest rips off in one go
const NS = 16; // Number of segments in the lifted part
const TAPE = [226, 212, 178];
const TAPE_CSS = `rgb(${TAPE})`;

const PALETTES = [
  ['#c4573c', '#e8a95b', '#2f5d62', '#9fbf9a', '#3d3a5c', '#d9897a', '#6f8fa6'],
  ['#d98f86', '#e6b17e', '#5b7f95', '#2e4a3f', '#b5523b', '#8c6f9e', '#c9b458'],
  ['#2f4858', '#33658a', '#86bbd8', '#f6ae2d', '#f26419', '#a7a38a', '#7d4e57'],
  ['#7a8b6f', '#c9a66b', '#a44a3f', '#41506b', '#d4a5a5', '#2d2a26', '#d08c4f'],
  ['#e07a5f', '#3d405b', '#81b29a', '#f2cc8f', '#b56576', '#355070', '#6d597a'],
];

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// Cuts n crisscrossing lines inside the unit square (endpoints on the edges)
function genLines(n) {
  const clipLine = (cx, cy, dx, dy) => {
    let t0 = -Infinity;
    let t1 = Infinity;
    for (const [c, d] of [[cx, dx], [cy, dy]]) {
      if (Math.abs(d) < 1e-9) continue;
      const a = (0 - c) / d;
      const b = (1 - c) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    return [cx + dx * t0, cy + dy * t0, cx + dx * t1, cy + dy * t1];
  };
  let best = null;
  for (let tries = 0; tries < 120; tries++) {
    const th0 = rand(0, Math.PI);
    const out = [];
    for (let i = 0; i < n; i++) {
      const th = th0 + ((i + rand(-0.25, 0.25)) * Math.PI) / n;
      out.push(clipLine(0.5 + rand(-0.3, 0.3), 0.5 + rand(-0.3, 0.3), Math.cos(th), Math.sin(th)));
    }
    // Spread out the intersections so they don't all meet at one point and form a starburst
    const xs = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const [a, b, c, d] = out[i];
        const [e, f, g, h] = out[j];
        const den = (a - c) * (f - h) - (b - d) * (e - g);
        if (Math.abs(den) < 1e-9) continue;
        const t = ((a - e) * (f - h) - (b - f) * (e - g)) / den;
        const x = a + t * (c - a);
        const y = b + t * (d - b);
        if (x > 0 && x < 1 && y > 0 && y < 1) xs.push([x, y]);
      }
    }
    const mx = xs.reduce((s, p) => s + p[0], 0) / (xs.length || 1);
    const my = xs.reduce((s, p) => s + p[1], 0) / (xs.length || 1);
    const spread = xs.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / (xs.length || 1);
    const ends = out.flatMap((l) => [[l[0], l[1]], [l[2], l[3]]]);
    let ok = spread > 0.14 || tries > 90;
    for (let i = 0; i < ends.length && ok; i++) {
      const [x, y] = ends[i];
      const corner = Math.min(Math.hypot(x, y), Math.hypot(1 - x, y), Math.hypot(x, 1 - y), Math.hypot(1 - x, 1 - y));
      if (corner < 0.1) ok = false;
      for (let j = i + 1; j < ends.length && ok; j++) {
        if (Math.hypot(x - ends[j][0], y - ends[j][1]) < 0.14) ok = false;
      }
    }
    best = out;
    if (ok) break;
  }
  return best;
}

/* ---------- Sound helpers ---------- */

let nbuf = null;
let voices = 0;
function blip({ type = 'bandpass', freq = 3000, q = 2, gain = 0.2, dur = 0.006, at = 0 } = {}) {
  const ac = audioContext();
  if (ac.state !== 'running' || voices > 16) return;
  if (!nbuf || nbuf.sampleRate !== ac.sampleRate) {
    nbuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = nbuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ac.currentTime + at;
  const src = ac.createBufferSource();
  src.buffer = nbuf;
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.0006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.0006 + dur);
  src.connect(f).connect(g).connect(audioOut());
  voices++;
  src.onended = () => {
    voices--;
    src.disconnect();
    g.disconnect();
  };
  src.start(t, Math.random() * 0.9);
  src.stop(t + dur + 0.02);
}
const powerAmp = () => {
  const lo = 0.04 ** -0.1;
  return (lo + Math.random() * (1 - lo)) ** -10;
};

export default {
  id: 'tape-reveal',
  label: 'Masking tape',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="9" width="36" height="30" rx="3" opacity=".45"/><path d="M6 31L30 9M6 39.5L39 9" opacity=".45"/><path d="M15 24.5l9.5-8.7M20.5 30.5l9-8.3"/><path d="M24.5 15.8c5-2 9 1 5 6.4"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const pal = shuffle(PALETTES[Math.floor(Math.random() * PALETTES.length)]).map(hex);
    const count = 4 + Math.floor(Math.random() * 3);
    const lines = genLines(count);
    const seeds = lines.map(() => [rand(0, 6), rand(0, 6), rand(0, 6)]);

    let board = null;
    let tw = 20;
    let base = null;
    let paper = null;
    let paint = null;
    let tapes = [];
    let active = null; // The strip currently being held
    let grabOff = { x: 0, y: 0 };
    let lastP = null;
    let lastT = 0;
    let vel = { x: 0, y: 0 };
    let dirty = true;
    let removeHint = null;
    let hiss = null;
    let shine = -1;
    let doneTimer = 0;
    let finished = false;

    const off = (w, h, scale = v.dpr) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w * scale));
      c.height = Math.max(1, Math.ceil(h * scale));
      const g = c.getContext('2d');
      g.scale(scale, scale);
      return [c, g];
    };

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const m = clamp(Math.min(v.w, v.h) * 0.08, 26, 48); // Room for the tape ends to stick to the table
      const ax = m;
      const ay = TOP + m * 0.6;
      const aw = v.w - m * 2;
      const ah = v.h - ay - bottom - m * 0.6;
      let bw = aw;
      let bh = ah;
      if (bw / bh > 1.75) bw = bh * 1.75;
      if (bw / bh < 0.62) bh = bw / 0.62;
      board = { x: Math.round(ax + (aw - bw) / 2), y: Math.round(ay + (ah - bh) / 2), w: Math.round(bw), h: Math.round(bh) };
      tw = clamp(Math.min(bw, bh) * 0.072, 16, 32);
      const ext = Math.min(m * 0.85, tw * 1.6);
      const old = tapes;
      tapes = lines.map((l, i) => {
        const p0 = { x: board.x + l[0] * board.w, y: board.y + l[1] * board.h };
        const p1 = { x: board.x + l[2] * board.w, y: board.y + l[3] * board.h };
        const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const u = { x: (p1.x - p0.x) / len, y: (p1.y - p0.y) / len };
        const n = { x: -u.y, y: u.x };
        const a = { x: p0.x - u.x * ext, y: p0.y - u.y * ext };
        const L = len + ext * 2;
        const o = old[i];
        const k = o ? L / o.L : 1;
        return {
          i,
          a,
          u,
          n,
          L,
          ext,
          dir: o ? o.dir : 0,
          d: o ? o.d * k : 0,
          state: o ? o.state : 'stuck',
          P: null,
          relax: null,
          acc: 0,
          bulge: o ? o.bulge : Math.random() < 0.5 ? -1 : 1,
          fly: null,
          zipV: 0,
        };
      });
      for (const T of tapes) if (T.state === 'peel' || T.state === 'zip') T.P = restPoint(T);
      renderPaint();
      renderPaper();
      renderBase();
      tapes.forEach(renderTapeTex);
      dirty = true;
      if (removeHint) showHint();
    };

    // Paint each region: which side of each tape's center line a point falls on decides its region; the borders get a little brush-stroke jitter, which stays hidden under the tape anyway
    const renderPaint = () => {
      const q = Math.min(v.dpr, Math.sqrt(1.3e6 / (board.w * board.h)));
      const W = Math.ceil(board.w * q);
      const H = Math.ceil(board.h * q);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      const img = g.createImageData(W, H);
      const data = img.data;
      const ls = tapes.map((T, i) => ({
        ax: (T.a.x - board.x) * q,
        ay: (T.a.y - board.y) * q,
        ux: T.u.x,
        uy: T.u.y,
        nx: T.n.x,
        ny: T.n.y,
        j1: seeds[i][0],
        j2: seeds[i][1],
        k: 1 / q,
      }));
      const streak = new Float32Array(4096);
      let acc = 0.5;
      for (let i = 0; i < streak.length; i++) {
        acc = acc * 0.82 + Math.random() * 0.18;
        streak[i] = acc;
      }
      const colorOf = new Map();
      const used = new Array(pal.length).fill(0);
      const assign = (bits) => {
        const ban = new Set();
        for (let i = 0; i < ls.length; i++) {
          const nb = colorOf.get(bits ^ (1 << i));
          if (nb) ban.add(nb.ci);
        }
        let ci = -1;
        let best = Infinity;
        for (let i = 0; i < pal.length; i++) {
          const score = (ban.has(i) ? 100 : 0) + used[i] * 3 + Math.random() * 2;
          if (score < best) {
            best = score;
            ci = i;
          }
        }
        used[ci]++;
        const ang = rand(0, Math.PI);
        const e = { ci, col: pal[ci], cs: Math.cos(ang) / q, sn: Math.sin(ang) / q, off: Math.floor(rand(0, 2000)) };
        colorOf.set(bits, e);
        return e;
      };
      let o = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let bits = 0;
          let md = 9;
          let mi = 0;
          for (let i = 0; i < ls.length; i++) {
            const l = ls[i];
            const dx = x - l.ax;
            const dy = y - l.ay;
            const s = (dx * l.ux + dy * l.uy) * l.k;
            const d = (dx * l.nx + dy * l.ny) * l.k + 1.4 * Math.sin(s * 0.07 + l.j1) + 0.6 * Math.sin(s * 0.23 + l.j2);
            if (d > 0) bits |= 1 << i;
            if (Math.abs(d) < Math.abs(md)) {
              md = d;
              mi = i;
            }
          }
          const e = colorOf.get(bits) || assign(bits);
          const pq = x * e.cs + y * e.sn;
          const f = 1 + (streak[((pq * 0.55) | 0) & 4095] - 0.5) * 0.16 + (streak[(((pq * 0.07) | 0) + e.off) & 4095] - 0.5) * 0.14 + (Math.random() - 0.5) * 0.035;
          let r = e.col[0];
          let gg = e.col[1];
          let b = e.col[2];
          // Light anti-aliasing where two colors meet
          const aa = Math.abs(md) * q;
          if (aa < 0.8) {
            const o2 = colorOf.get(bits ^ (1 << mi)) || assign(bits ^ (1 << mi));
            const w = 0.5 - aa * 0.6;
            r = lerp(r, o2.col[0], w);
            gg = lerp(gg, o2.col[1], w);
            b = lerp(b, o2.col[2], w);
          }
          data[o] = r * f;
          data[o + 1] = gg * f;
          data[o + 2] = b * f;
          data[o + 3] = 255;
          o += 4;
        }
      }
      g.putImageData(img, 0, 0);
      paint = c;
    };

    const renderPaper = () => {
      const q = Math.min(v.dpr, Math.sqrt(1.3e6 / (board.w * board.h)));
      const W = Math.ceil(board.w * q);
      const H = Math.ceil(board.h * q);
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d');
      const img = g.createImageData(W, H);
      for (let i = 0; i < img.data.length; i += 4) {
        const f = 1 + (Math.random() - 0.5) * 0.03;
        img.data[i] = 242 * f;
        img.data[i + 1] = 237 * f;
        img.data[i + 2] = 226 * f;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      paper = c;
    };

    const renderBase = () => {
      const [c, g] = off(v.w, v.h);
      // Dark wood tabletop
      g.fillStyle = '#29221c';
      g.fillRect(0, 0, v.w, v.h);
      g.strokeStyle = 'rgba(255,225,190,0.035)';
      g.lineWidth = 1;
      for (let y = 0; y < v.h; y += rand(5, 13)) {
        g.beginPath();
        g.moveTo(0, y);
        for (let x = 0; x <= v.w; x += 40) g.lineTo(x, y + Math.sin(x * 0.01 + y) * 2);
        g.stroke();
      }
      const lamp = g.createRadialGradient(v.w * 0.4, v.h * 0.35, 0, v.w * 0.4, v.h * 0.35, Math.max(v.w, v.h) * 0.8);
      lamp.addColorStop(0, 'rgba(255,215,165,0.08)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.3)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      // Board: shadow, sides, and the painted face
      const { x, y, w, h } = board;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 22 * v.dpr;
      g.shadowOffsetY = 10 * v.dpr;
      g.fillStyle = '#cdbb98';
      g.fillRect(x, y, w, h + 4);
      g.restore();
      g.fillStyle = '#a8946f';
      g.fillRect(x, y + h, w, 4);
      g.drawImage(paint, x, y, w, h);
      const gl = g.createLinearGradient(x, y, x + w, y + h);
      gl.addColorStop(0, 'rgba(255,255,255,0.07)');
      gl.addColorStop(0.5, 'rgba(255,255,255,0)');
      gl.addColorStop(1, 'rgba(0,0,0,0.08)');
      g.fillStyle = gl;
      g.fillRect(x, y, w, h);
      base = c;
    };

    // Torn, jagged edges at both ends of a strip
    const tornPath = (g, L, w, seed) => {
      const z = (k) => 1.2 + 1.6 * Math.abs(Math.sin(k * 2.7 + seed));
      g.beginPath();
      g.moveTo(z(0), 0);
      g.lineTo(L - z(9), 0);
      for (let k = 0; k <= 6; k++) g.lineTo(L - z(k + 9) * (k % 2 ? 1.9 : 0.6), (w * k) / 6);
      g.lineTo(z(20), w);
      for (let k = 6; k >= 0; k--) g.lineTo(z(k) * (k % 2 ? 1.9 : 0.6), (w * k) / 6);
      g.closePath();
    };

    const renderTapeTex = (T) => {
      const seed = seeds[T.i][2];
      // Front: tape base color plus the paint at its position (no paint where tape applied later covers it)
      const [c, g] = off(T.L, tw);
      g.fillStyle = TAPE_CSS;
      g.fillRect(0, 0, T.L, tw);
      g.save();
      g.transform(T.u.x, T.n.x, T.u.y, T.n.y, -(T.a.x * T.u.x + T.a.y * T.u.y), -(T.a.x * T.n.x + T.a.y * T.n.y) + tw / 2);
      g.beginPath();
      g.rect(board.x, board.y, board.w, board.h);
      g.clip();
      g.drawImage(paint, board.x, board.y, board.w, board.h);
      g.fillStyle = TAPE_CSS;
      for (const U of tapes) {
        if (U.i <= T.i) continue;
        g.beginPath();
        g.moveTo(U.a.x - U.n.x * tw * 0.5, U.a.y - U.n.y * tw * 0.5);
        g.lineTo(U.a.x + U.u.x * U.L - U.n.x * tw * 0.5, U.a.y + U.u.y * U.L - U.n.y * tw * 0.5);
        g.lineTo(U.a.x + U.u.x * U.L + U.n.x * tw * 0.5, U.a.y + U.u.y * U.L + U.n.y * tw * 0.5);
        g.lineTo(U.a.x + U.n.x * tw * 0.5, U.a.y + U.n.y * tw * 0.5);
        g.closePath();
        g.fill();
      }
      g.restore();
      // Tape holds paint less well, so it has a slight sheen; the fine texture of the crepe paper shows through
      g.fillStyle = 'rgba(255,250,240,0.07)';
      g.fillRect(0, 0, T.L, tw);
      for (let x = 0; x < T.L; x += rand(1.5, 4)) {
        g.fillStyle = Math.random() < 0.5 ? 'rgba(50,32,16,0.06)' : 'rgba(255,250,235,0.06)';
        g.fillRect(x, 0, rand(0.6, 1.2), tw);
      }
      // Tape thickness: one edge light, one edge dark
      const lit = T.n.y < 0; // The side that n points up toward faces the light
      g.fillStyle = 'rgba(30,20,10,0.4)';
      g.fillRect(0, lit ? tw - 1.3 : 0, T.L, 1.3);
      g.fillStyle = 'rgba(255,250,238,0.26)';
      g.fillRect(0, lit ? 0 : tw - 1.1, T.L, 1.1);
      g.globalCompositeOperation = 'destination-in';
      g.fillStyle = '#000';
      tornPath(g, T.L, tw, seed);
      g.fill();
      T.tex = c;
      // Back: the adhesive side, with no paint and a slight sheen
      const [b, h] = off(T.L, tw);
      h.fillStyle = 'rgb(214,199,163)';
      h.fillRect(0, 0, T.L, tw);
      const sh = h.createLinearGradient(0, 0, 0, tw);
      sh.addColorStop(0, 'rgba(255,248,230,0.25)');
      sh.addColorStop(0.4, 'rgba(255,248,230,0.05)');
      sh.addColorStop(1, 'rgba(80,60,30,0.12)');
      h.fillStyle = sh;
      h.fillRect(0, 0, T.L, tw);
      for (let x = 0; x < T.L; x += rand(2, 6)) {
        h.fillStyle = 'rgba(90,70,40,0.05)';
        h.fillRect(x, 0, 0.8, tw);
      }
      h.globalCompositeOperation = 'destination-in';
      h.fillStyle = '#000';
      tornPath(h, T.L, tw, seed);
      h.fill();
      T.under = b;
    };

    /* ---------- Geometry ---------- */

    const at = (T, s) => ({ x: T.a.x + T.u.x * s, y: T.a.y + T.u.y * s });
    const creaseS = (T) => (T.dir > 0 ? T.d : T.L - T.d);
    const freeS = (T) => (T.dir > 0 ? 0 : T.L);
    const crease = (T) => at(T, creaseS(T));
    // After release, the lifted part folds back flat onto the tape
    const restPoint = (T) => {
      const F = crease(T);
      const k = T.d * 0.92;
      return { x: F.x + T.u.x * T.dir * k + T.n.x * 2, y: F.y + T.u.y * T.dir * k + T.n.y * 2 };
    };
    const local = (T, p) => {
      const dx = p.x - T.a.x;
      const dy = p.y - T.a.y;
      return { s: dx * T.u.x + dy * T.u.y, t: dx * T.n.x + dy * T.n.y };
    };
    const stuckRange = (T) => (T.dir > 0 ? [T.d, T.L] : T.dir < 0 ? [0, T.L - T.d] : [0, T.L]);

    const bandPath = (T, s0, s1, grow = 0) => {
      const h = tw / 2 + grow;
      const p0 = at(T, s0);
      const p1 = at(T, s1);
      ctx.moveTo(p0.x - T.n.x * h, p0.y - T.n.y * h);
      ctx.lineTo(p1.x - T.n.x * h, p1.y - T.n.y * h);
      ctx.lineTo(p1.x + T.n.x * h, p1.y + T.n.y * h);
      ctx.lineTo(p0.x + T.n.x * h, p0.y + T.n.y * h);
      ctx.closePath();
    };

    /* ---------- Drawing ---------- */

    const flapGeom = (T, F, P, len) => {
      const fx = P.x - F.x;
      const fy = P.y - F.y;
      const gl = Math.hypot(fx, fy) || 1;
      const slack = Math.max(0, len - gl);
      const bo = Math.min(slack * 0.35, len * 0.3) * T.bulge;
      const cp = { x: F.x + fx * 0.5 - (fy / gl) * bo, y: F.y + fy * 0.5 + (fx / gl) * bo };
      const pts = [];
      for (let k = 0; k <= NS; k++) {
        const t = k / NS;
        const x = (1 - t) * (1 - t) * F.x + 2 * t * (1 - t) * cp.x + t * t * P.x;
        const y = (1 - t) * (1 - t) * F.y + 2 * t * (1 - t) * cp.y + t * t * P.y;
        let tx = 2 * (1 - t) * (cp.x - F.x) + 2 * t * (P.x - cp.x);
        let ty = 2 * (1 - t) * (cp.y - F.y) + 2 * t * (P.y - cp.y);
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl;
        ty /= tl;
        let wx = -ty;
        let wy = tx;
        if (wx * T.n.x + wy * T.n.y < 0) {
          wx = -wx;
          wy = -wy;
        }
        // At the crease, the width direction always matches the tape, then turns gradually farther out
        const b = clamp(t / 0.4, 0, 1);
        wx = lerp(T.n.x, wx, b);
        wy = lerp(T.n.y, wy, b);
        const wl = Math.hypot(wx, wy) || 1;
        pts.push({ x, y, wx: wx / wl, wy: wy / wl });
      }
      return pts;
    };

    const drawFlap = (T, F, P, alpha) => {
      const pts = flapGeom(T, F, P, T.d);
      const h = tw / 2;
      const sc = creaseS(T);
      const sf = freeS(T);
      // Shadow under the lifted part
      ctx.save();
      ctx.globalAlpha = alpha * 0.22;
      ctx.beginPath();
      pts.forEach((p, k) => {
        const lift = Math.sin((Math.PI * k) / NS) * 3 + (k / NS) * 6;
        const x = p.x - p.wx * h + 2 + lift;
        const y = p.y - p.wy * h + 3 + lift;
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      for (let k = NS; k >= 0; k--) {
        const p = pts[k];
        const lift = Math.sin((Math.PI * k) / NS) * 3 + (k / NS) * 6;
        ctx.lineTo(p.x + p.wx * h + 2 + lift, p.y + p.wy * h + 3 + lift);
      }
      ctx.closePath();
      ctx.fillStyle = '#000';
      ctx.fill();
      ctx.restore();
      const dpr = v.dpr;
      for (let k = 0; k < NS; k++) {
        const p0 = pts[k];
        const p1 = pts[k + 1];
        const s0 = lerp(sc, sf, k / NS);
        const s1 = lerp(sc, sf, (k + 1) / NS);
        const ds = s1 - s0;
        if (Math.abs(ds) < 0.01) continue;
        let wx = p0.wx + p1.wx;
        let wy = p0.wy + p1.wy;
        const wl = Math.hypot(wx, wy) || 1;
        wx /= wl;
        wy /= wl;
        const a = (p1.x - p0.x) / ds;
        const b = (p1.y - p0.y) / ds;
        const e = p0.x - a * s0 - wx * h;
        const f = p0.y - b * s0 - wy * h;
        const det = a * wy - b * wx;
        const img = det > 0 ? T.tex : T.under;
        const lo = Math.max(0, Math.min(s0, s1) - 0.7);
        const hi = Math.min(T.L, Math.max(s0, s1) + 0.7);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.setTransform(dpr * a, dpr * b, dpr * wx, dpr * wy, dpr * e, dpr * f);
        ctx.drawImage(img, lo * dpr, 0, (hi - lo) * dpr, img.height, lo, 0, hi - lo, tw);
        ctx.restore();
      }
      // Bright line along the crease
      const p = pts[0];
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(p.x - p.wx * h, p.y - p.wy * h);
      ctx.lineTo(p.x + p.wx * h, p.y + p.wy * h);
      ctx.strokeStyle = 'rgba(255,250,236,0.55)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      ctx.drawImage(base, 0, 0, v.w, v.h);
      const { x, y, w, h } = board;
      // Draw all the exposed white lines first, then the tape still stuck down (it covers the crossings)
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.beginPath();
      for (const T of tapes) {
        if (T.dir === 0 || T.d <= 0) continue;
        const [s0, s1] = T.dir > 0 ? [0, T.d] : [T.L - T.d, T.L];
        bandPath(T, s0, s1, 0.9);
      }
      ctx.fillStyle = 'rgba(30,20,12,0.42)';
      ctx.fill();
      for (const T of tapes) {
        if (T.dir === 0 || T.d <= 0) continue;
        const [s0, s1] = T.dir > 0 ? [0, T.d] : [T.L - T.d, T.L];
        ctx.save();
        ctx.beginPath();
        bandPath(T, s0, s1);
        ctx.clip();
        ctx.drawImage(paper, x, y, w, h);
        // A faint shadow of the paint edge on the paper
        const p0 = at(T, s0);
        const p1 = at(T, s1);
        ctx.beginPath();
        for (const sg of [-1, 1]) {
          ctx.moveTo(p0.x + T.n.x * sg * tw * 0.5, p0.y + T.n.y * sg * tw * 0.5);
          ctx.lineTo(p1.x + T.n.x * sg * tw * 0.5, p1.y + T.n.y * sg * tw * 0.5);
        }
        ctx.strokeStyle = 'rgba(40,30,20,0.14)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // Tape still stuck down
      for (const T of tapes) {
        if (T.state === 'fly' || T.state === 'gone') continue;
        const [s0, s1] = stuckRange(T);
        if (s1 - s0 < 0.5) continue;
        ctx.save();
        ctx.beginPath();
        bandPath(T, s0, s1, 2);
        ctx.clip();
        ctx.setTransform(v.dpr * T.u.x, v.dpr * T.u.y, v.dpr * T.n.x, v.dpr * T.n.y, v.dpr * (T.a.x - T.n.x * tw * 0.5), v.dpr * (T.a.y - T.n.y * tw * 0.5));
        ctx.drawImage(T.tex, 0, 0, T.L, tw);
        ctx.restore();
      }
      // Lifted parts and flying tape
      for (const T of tapes) {
        if ((T.state === 'peel' || T.state === 'zip') && T.d > 0.5 && T.P) drawFlap(T, crease(T), T.P, 1);
        if (T.state === 'fly') drawFlap(T, T.fly.F, T.fly.P, 1 - ease.outCubic(Math.min(1, T.fly.t / 0.45)));
      }
      if (shine >= 0 && shine <= 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        const gr = ctx.createLinearGradient(x, y, x + w, y + h);
        const pos = lerp(-0.25, 1.25, ease.inOutSine(shine));
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          const a = 0.26 * Math.max(0, 1 - Math.abs(t - pos) / 0.15) ** 2;
          gr.addColorStop(t, `rgba(255,250,236,${a.toFixed(3)})`);
        }
        ctx.fillStyle = gr;
        ctx.fillRect(x, y, w, h);
        ctx.restore();
      }
    };

    /* ---------- Interaction ---------- */

    const showHint = () => {
      removeHint?.();
      const T = tapes[tapes.length - 1];
      const p0 = at(T, T.ext * 0.4);
      const p1 = at(T, T.ext + (T.L - T.ext * 2) * 0.45);
      removeHint = api.hint({ x: p0.x, y: p0.y, toX: p1.x, toY: p1.y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    const advance = (T, inc) => {
      if (inc <= 0) return;
      T.d = Math.min(T.L, T.d + inc);
      T.acc += inc;
      dirty = true;
      if (T.state === 'peel' && T.d >= T.L * ZIP) {
        T.state = 'zip';
        T.zipV = 300;
        api.haptic(12);
      }
    };

    const pull = (T, P, dist) => {
      const F = crease(T);
      const gap = Math.hypot(P.x - F.x, P.y - F.y);
      if (gap > T.d) advance(T, Math.min((gap - T.d) * 0.5, dist * 1.25 + 0.3));
      T.P = P;
      dirty = true;
    };

    const grab = (T, p) => {
      if (T.dir === 0) {
        const { s } = local(T, p);
        T.dir = s < T.L / 2 ? 1 : -1;
      }
      if (T.state === 'stuck') {
        T.state = 'peel';
        T.P = at(T, freeS(T));
        api.sfx.click({ pitch: 0.55, gain: 0.35 });
        api.haptic(8);
      }
      if (!T.P) T.P = restPoint(T);
      T.relax = null;
      active = T;
      grabOff = { x: T.P.x - p.x, y: T.P.y - p.y };
      if (!hiss) hiss = api.sfx.hiss({ type: 'bandpass', freq: 2600, q: 0.9 });
    };

    const pick = (p) => {
      // 1) A section that is already lifted
      for (const T of tapes) {
        if (T.state !== 'peel' || !T.P) continue;
        const F = crease(T);
        const dx = T.P.x - F.x;
        const dy = T.P.y - F.y;
        const l2 = dx * dx + dy * dy || 1;
        const t = clamp(((p.x - F.x) * dx + (p.y - F.y) * dy) / l2, 0, 1);
        if (Math.hypot(p.x - (F.x + dx * t), p.y - (F.y + dy * t)) < tw * 0.5 + 16) return T;
      }
      // 2) The topmost stuck-down tape under the finger
      for (let i = tapes.length - 1; i >= 0; i--) {
        const T = tapes[i];
        if (T.state !== 'stuck' && T.state !== 'peel') continue;
        const { s, t } = local(T, p);
        const [s0, s1] = stuckRange(T);
        if (Math.abs(t) < tw / 2 + 10 && s > s0 - 8 && s < s1 + 8) return T;
      }
      // 3) The nearest strip
      let best = null;
      let bd = Infinity;
      for (const T of tapes) {
        if (T.state !== 'stuck' && T.state !== 'peel') continue;
        const { s, t } = local(T, p);
        const [s0, s1] = stuckRange(T);
        const d = Math.abs(t) + Math.max(0, s0 - s, s - s1);
        if (d < bd) {
          bd = d;
          best = T;
        }
      }
      return best;
    };

    const release = () => {
      if (!active) return;
      const T = active;
      active = null;
      hiss?.set(0);
      if (T.state === 'peel') T.relax = { from: T.P, t: 0 };
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (finished) return;
        const T = pick(p);
        if (!T) return;
        grab(T, p);
        lastP = p;
        lastT = performance.now();
        vel = { x: 0, y: 0 };
      },
      move(p, held) {
        if (!held || !active || !lastP) return;
        const now = performance.now();
        const dt = Math.max(1, now - lastT) / 1000;
        const dist = Math.hypot(p.x - lastP.x, p.y - lastP.y);
        vel = { x: lerp(vel.x, (p.x - lastP.x) / dt, 0.3), y: lerp(vel.y, (p.y - lastP.y) / dt, 0.3) };
        lastP = p;
        lastT = now;
        const P = { x: p.x + grabOff.x, y: p.y + grabOff.y };
        if (active.state === 'peel') pull(active, P, dist);
        else if (active.state === 'zip') {
          active.P = P;
          dirty = true;
        } else release();
      },
      up() {
        release();
        lastP = null;
      },
    });

    /* ---------- Loop ---------- */

    const crackle = (T, dt) => {
      // Crackle of peeling: the more tape peeled, the more very short band-pass noise pulses
      const n = Math.min(8, Math.floor(T.acc * 0.24));
      if (n > 0) T.acc -= n / 0.24;
      for (let i = 0; i < n; i++) {
        blip({ freq: rand(1500, 4000), q: rand(1.5, 3), gain: 0.04 + powerAmp() * 0.42, dur: rand(0.002, 0.008), at: rand(0, dt) });
      }
    };

    let idle = 0;
    let lastD = 0;
    const stopLoop = loop((dt) => {
      let busy = !!active || shine >= 0;
      let total = 0;
      for (const T of tapes) {
        if (T.state === 'zip') {
          T.zipV = Math.min(1600, T.zipV + dt * 4000);
          T.d = Math.min(T.L, T.d + T.zipV * dt);
          T.acc += T.zipV * dt;
          if (active !== T) {
            // If not held, it flies off on its own in the peeling direction
            const F = crease(T);
            const tgt = { x: F.x + T.u.x * T.dir * T.d * 0.5 + T.n.x * T.d * 0.25 * T.bulge, y: F.y + T.u.y * T.dir * T.d * 0.5 + T.n.y * T.d * 0.25 * T.bulge };
            T.P = T.P ? { x: lerp(T.P.x, tgt.x, 1 - Math.exp(-dt * 10)), y: lerp(T.P.y, tgt.y, 1 - Math.exp(-dt * 10)) } : tgt;
          }
          if (T.d >= T.L) {
            T.state = 'fly';
            const away = active === T && Math.hypot(vel.x, vel.y) > 200 ? vel : { x: (T.P.x - crease(T).x) * 2.5, y: (T.P.y - crease(T).y) * 2.5 - 200 };
            T.fly = { F: crease(T), P: T.P, vx: away.x, vy: away.y, t: 0 };
            if (active === T) active = null;
            api.sfx.swish({ dur: 0.22, gain: 0.4, from: 3200, to: 1200 });
            api.haptic(14);
            hiss?.set(0);
          }
          busy = true;
          dirty = true;
        }
        if (T.state === 'fly') {
          const f = T.fly;
          f.t += dt;
          const k = reducedMotion ? 0.2 : 1;
          f.P = { x: f.P.x + f.vx * dt * k, y: f.P.y + f.vy * dt * k };
          f.vy += 900 * dt * k;
          const c = 1 - Math.exp(-dt * 7);
          f.F = { x: lerp(f.F.x, f.P.x, c), y: lerp(f.F.y, f.P.y, c) };
          if (f.t > 0.45) T.state = 'gone';
          busy = true;
          dirty = true;
        }
        if (T.relax) {
          T.relax.t = Math.min(1, T.relax.t + dt / 0.28);
          const R = restPoint(T);
          const e = ease.outCubic(T.relax.t);
          T.P = { x: lerp(T.relax.from.x, R.x, e), y: lerp(T.relax.from.y, R.y, e) };
          if (T.relax.t >= 1) T.relax = null;
          busy = true;
          dirty = true;
        }
        crackle(T, dt);
        total += T.d;
      }
      // Peeling speed drives a continuous ripping sound
      const rate = Math.max(0, total - lastD) / Math.max(dt, 1e-3);
      lastD = total;
      hiss?.set(rate > 5 ? 0.06 + 0.4 * Math.sqrt(clamp(rate / 1600, 0, 1)) : 0, 2000 + 1800 * clamp(rate / 1600, 0, 1));

      if (!finished && tapes.every((T) => T.state === 'gone' || T.state === 'fly')) {
        finished = true;
        hiss?.set(0);
        doneTimer = setTimeout(() => {
          shine = reducedMotion ? -1 : 0;
          dirty = true;
          doneTimer = setTimeout(() => api.done(), reducedMotion ? 150 : 350);
        }, 380);
      }
      if (shine >= 0) {
        shine += dt / 0.8;
        dirty = true;
        if (shine > 1) shine = -1;
      }
      if (!dirty && !busy) {
        idle += dt;
        return;
      }
      idle = 0;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      v.destroy();
    };
  },
};
