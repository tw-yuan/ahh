import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, shuffle, safeInsets, audioContext, audioOut } from '../kit.js';

// Unscrewing: colored acrylic plates are screwed onto a board in layers. Tap a screw that nothing covers, and it turns out counterclockwise and pops off;
// a plate with one screw left hangs and swings, and a plate with none left falls. The game ends when every plate has fallen.
// All physics runs in grid coordinates (1 = one cell); drawing maps them to the screen with an affine matrix. In landscape the whole board turns 90 degrees.

const TOP = 76;
const BOTTOM = 24;
const GC = 5; // Grid columns in portrait (rows are 7 or 8, depending on the screen ratio)
const MARGIN = 0.9;
const R = 0.42; // Plate half-width (cells)
const HR = 0.24; // Screw head radius
const HOLE = 0.17;
const TURN = 0.46; // Time to turn a screw out
const GRAV = 30; // cells/s²
const TAU = Math.PI * 2;

const COLORS = [
  [232, 160, 74],
  [222, 116, 104],
  [134, 190, 128],
  [104, 172, 212],
  [170, 140, 210],
  [226, 200, 96],
  [96, 186, 176],
  [214, 132, 170],
];

// Plate shapes, given as hole positions (outline = convex hull of the holes, grown outward by R)
const BIG = [
  [[0, 0], [2, 0], [2, 2], [0, 2]],
  [[0, 0], [2, 0], [0, 2]],
  [[0, 0], [2, 0], [2, 2]],
  [[0, 0], [2, 0], [1, 2]],
  [[0, 0], [3, 0], [3, 2], [0, 2]],
  [[0, 0], [2, 1], [0, 2]],
];
const BAR = [
  [[0, 0], [2, 0]],
  [[0, 0], [3, 0]],
  [[0, 0], [2, 2]],
  [[0, 0], [1, 2]],
  [[0, 0], [2, 1]],
  [[0, 0], [2, 0], [4, 0]],
  [[0, 0], [1, 1], [2, 2]],
  [[0, 0], [1, 3]],
];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const rot = (p, a) => {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
};

// Convex hull (monotone chain); returns points sorted by increasing angle (clockwise on screen)
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 1e-9) lo.pop();
    lo.push(q);
  }
  const up = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 1e-9) up.pop();
    up.push(q);
  }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  const cx = h.reduce((s, q) => s + q[0], 0) / h.length;
  const cy = h.reduce((s, q) => s + q[1], 0) / h.length;
  return h.sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
}

// Distance from a point to the convex hull (0 inside)
function distHull(q, H) {
  if (H.length === 1) return Math.hypot(q[0] - H[0][0], q[1] - H[0][1]);
  let inside = H.length >= 3;
  let best = Infinity;
  for (let i = 0; i < H.length; i++) {
    const a = H[i];
    const b = H[(i + 1) % H.length];
    const ab = sub(b, a);
    const aq = sub(q, a);
    if (H.length >= 3 && ab[0] * aq[1] - ab[1] * aq[0] < 0) inside = false;
    const t = clamp((aq[0] * ab[0] + aq[1] * ab[1]) / (ab[0] ** 2 + ab[1] ** 2 || 1), 0, 1);
    best = Math.min(best, Math.hypot(aq[0] - ab[0] * t, aq[1] - ab[1] * t));
  }
  return inside ? 0 : best;
}

function makeLevel(rng, GR) {
  const used = new Set();
  const key = (p) => `${p[0]},${p[1]}`;
  const out = [];
  const covered = new Set();
  for (let i = 0; i < GR + 1; i++) {
    const pool = i < 2 ? BIG : i < 4 ? [...BIG, ...BAR] : BAR;
    let best = null;
    let bestScore = -Infinity;
    for (let k = 0; k < 90; k++) {
      let pts = pool[Math.floor(rng() * pool.length)].map((p) => [...p]);
      if (rng() < 0.5) pts = pts.map(([a, b]) => [b, a]);
      let mx = Math.max(...pts.map((p) => p[0]));
      if (rng() < 0.5) pts = pts.map(([a, b]) => [mx - a, b]);
      const my = Math.max(...pts.map((p) => p[1]));
      if (rng() < 0.5) pts = pts.map(([a, b]) => [a, my - b]);
      mx = Math.max(...pts.map((p) => p[0]));
      if (mx > GC - 1 || my > GR - 1) continue;
      const ox = Math.floor(rng() * (GC - mx));
      const oy = Math.floor(rng() * (GR - my));
      pts = pts.map(([a, b]) => [a + ox, b + oy]);
      if (pts.some((p) => used.has(key(p)))) continue;
      const H = hull(pts);
      let cover = 0;
      for (const q of out) for (const h of q) if (distHull(h, H) < R + HR * 0.7) cover++;
      let fresh = 0;
      for (let c = 0; c < GC; c++) for (let r = 0; r < GR; r++) {
        if (!covered.has(`${c},${r}`) && distHull([c, r], H) < R) fresh++;
      }
      let score = fresh * 0.35 + rng() * 1.4;
      if (i > 0) score += cover === 0 ? -4 : cover <= 3 ? cover * 1.2 : 3.6 - (cover - 3) * 1.5;
      if (score > bestScore) {
        bestScore = score;
        best = { pts, H };
      }
    }
    if (!best) continue;
    out.push(best.pts);
    best.pts.forEach((p) => used.add(key(p)));
    for (let c = 0; c < GC; c++) for (let r = 0; r < GR; r++) {
      if (distHull([c, r], best.H) < R) covered.add(`${c},${r}`);
    }
  }
  return out;
}

/* ---------- Sound ---------- */

let NB = null;
const live = [];
const ac = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
// Cap on simultaneous voices, so rapid tapping does not blur into noise
const voice = (a, dur) => {
  const now = a.currentTime;
  while (live.length && live[0] < now) live.shift();
  if (live.length >= 14) return false;
  live.push(now + dur);
  live.sort((x, y) => x - y);
  return true;
};
const noiseBuf = (a) => {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return NB;
};
const env = (a, t, peak, attack, decay) => {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
};
const noiseHit = (a, t, type, freq, q, peak, decay, attack = 0.0008) => {
  const s = a.createBufferSource();
  s.buffer = noiseBuf(a);
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  s.connect(f).connect(env(a, t, peak, attack, decay));
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + decay + 0.05);
};
const osc = (a, t, type, f0, f1, peak, attack, decay) => {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  o.connect(env(a, t, peak, attack, decay));
  o.start(t);
  o.stop(t + attack + decay + 0.05);
};

const snd = {
  // Ratchet: short bursts of high-pass noise that get denser as the screw turns
  ratchet(dur) {
    const a = ac();
    if (!a || !voice(a, dur)) return;
    const t0 = a.currentTime;
    let t = 0;
    while (t < dur) {
      const k = t / dur;
      noiseHit(a, t0 + t, 'highpass', 3600 + 2400 * k, 0.7, 0.16 + 0.12 * k, 0.005);
      noiseHit(a, t0 + t, 'bandpass', 2250 + 700 * k, 9, 0.2, 0.014);
      t += lerp(0.07, 0.021, k ** 0.8) * rand(0.85, 1.12);
    }
  },
  // Pop off: a short upward glide
  pop() {
    const a = ac();
    if (!a || !voice(a, 0.12)) return;
    const t = a.currentTime;
    osc(a, t, 'sine', rand(480, 560), rand(1250, 1450), 0.22, 0.004, 0.1);
    osc(a, t, 'triangle', 2400, 3000, 0.03, 0.002, 0.04);
    noiseHit(a, t, 'highpass', 5000, 0.7, 0.14, 0.012);
  },
  // Plate landing: a few inharmonic partials + a low-pass noise thud
  drop(size = 1) {
    const a = ac();
    if (!a || !voice(a, 0.5)) return;
    const t = a.currentTime;
    const f0 = rand(150, 210) / Math.sqrt(size);
    [[1, 0.22, 0.32], [2.41, 0.14, 0.2], [3.93, 0.08, 0.13], [5.72, 0.05, 0.08]].forEach(([r, g, d]) => {
      osc(a, t, 'sine', f0 * r * rand(0.98, 1.02), f0 * r * 0.97, g, 0.002, d);
    });
    noiseHit(a, t, 'lowpass', 650, 0.8, 0.55, 0.07);
    osc(a, t, 'sine', 95, 48, 0.4, 0.003, 0.12);
  },
  // Blocked: a dull thud
  blocked() {
    const a = ac();
    if (!a || !voice(a, 0.08)) return;
    const t = a.currentTime;
    osc(a, t, 'sine', 330, 250, 0.22, 0.002, 0.06);
    noiseHit(a, t, 'bandpass', 1300, 2, 0.18, 0.02);
  },
  // Knock on acrylic
  knock() {
    const a = ac();
    if (!a || !voice(a, 0.08)) return;
    const t = a.currentTime;
    const f = rand(820, 980);
    [[1, 0.16, 0.05], [2.31, 0.07, 0.03], [3.9, 0.035, 0.018]].forEach(([r, g, d]) => osc(a, t, 'sine', f * r, f * r, g, 0.001, d));
    noiseHit(a, t, 'bandpass', 2600, 1.5, 0.14, 0.012);
  },
};

export default {
  id: 'unscrew',
  label: 'Unscrewing',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 34.5l21-21a6.4 6.4 0 0 1 9 9l-21 21a6.4 6.4 0 0 1-9-9z" opacity=".45"/><circle cx="14" cy="39" r="4"/><path d="M12 39h4M14 37v4" opacity=".7"/><circle cx="35" cy="13" r="4"/><path d="M33.6 11.6l2.8 2.8M36.4 11.6l-2.8 2.8" opacity=".7"/><path d="M40 4.5l2.5-2M43 9l3-.5" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const rng = seeded((Math.random() * 2 ** 31) | 0);
    const colors = shuffle(COLORS);
    // Very tall screens get an extra row and an extra plate
    const sw = v.w - 24;
    const sh = v.h - TOP - BOTTOM;
    const GR = Math.max(sw, sh) / Math.min(sw, sh) > 1.9 ? 8 : 7;

    const plates = makeLevel(rng, GR).map((holes, z) => {
      const cx = holes.reduce((s, p) => s + p[0], 0) / holes.length;
      const cy = holes.reduce((s, p) => s + p[1], 0) / holes.length;
      const local = holes.map(([x, y]) => [x - cx, y - cy]);
      const H = hull(local);
      const spread = local.reduce((s, [x, y]) => s + x * x + y * y, 0) / local.length;
      return {
        z,
        local,
        hullL: H,
        hullW: H,
        pos: [cx, cy],
        ang: 0,
        vel: [0, 0],
        w: 0,
        I: spread * 0.75 + R * R * 0.6 + 0.1,
        size: Math.sqrt(spread + 0.5),
        color: colors[z % colors.length],
        state: 'fixed', // fixed → pinned → free → gone
        pivot: null,
        screws: [],
        jig: 0,
        landed: false,
      };
    });
    const screws = [];
    plates.forEach((P) => {
      P.local.forEach((l, i) => {
        const at = [P.pos[0] + l[0], P.pos[1] + l[1]];
        const S = { P, i, at, state: 'in', t: 0, rot: rand(0, TAU), shake: 0 };
        P.screws.push(S);
        screws.push(S);
      });
    });
    const flying = [];

    let M = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    let S = 40;
    let G = [0, GRAV];
    let SV = [0.05, 0.1];
    let LV = [-0.7, -0.7];
    let boardImg = null;
    let dirty = true;
    let removeHint = null;
    let grab = null;
    let pointer = null;
    let gone = 0;
    let doneTimer = 0;
    let finished = false;

    const toScreen = (p) => [M.a * p[0] + M.c * p[1] + M.e, M.b * p[0] + M.d * p[1] + M.f];
    const det = () => M.a * M.d - M.b * M.c;
    const vecB = (X, Y) => [(M.d * X - M.c * Y) / det(), (-M.b * X + M.a * Y) / det()];
    const toBoard = (X, Y) => vecB(X - M.e, Y - M.f);
    const setT = () => ctx.setTransform(v.dpr * M.a, v.dpr * M.b, v.dpr * M.c, v.dpr * M.d, v.dpr * M.e, v.dpr * M.f);

    /* ---------- Layout ---------- */

    const layout = () => {
      const bottom = BOTTOM + safeInsets().bottom;
      const aw = v.w - 24;
      const ah = v.h - TOP - bottom;
      const sp = Math.min(aw / (GC - 1 + 2 * MARGIN), ah / (GR - 1 + 2 * MARGIN));
      const sl = Math.min(aw / (GR - 1 + 2 * MARGIN), ah / (GC - 1 + 2 * MARGIN));
      const land = sl > sp * 1.04;
      S = Math.min(land ? sl : sp, 92);
      const bw = (land ? GR : GC) - 1;
      const bh = (land ? GC : GR) - 1;
      const ox = (v.w - bw * S) / 2;
      const oy = TOP + (ah - bh * S) / 2;
      M = land ? { a: 0, b: -S, c: S, d: 0, e: ox, f: oy + (GC - 1) * S } : { a: S, b: 0, c: 0, d: S, e: ox, f: oy };
      const g = vecB(0, 1);
      const gl = Math.hypot(g[0], g[1]);
      G = [(g[0] / gl) * GRAV, (g[1] / gl) * GRAV];
      SV = vecB(0.05 * S, 0.1 * S);
      const l = vecB(-1, -1.2);
      const ll = Math.hypot(l[0], l[1]);
      LV = [l[0] / ll, l[1] / ll];
      renderBoard();
      if (removeHint) showHint();
      dirty = true;
    };

    // Wooden pegboard; redrawn only when the layout changes
    const renderBoard = () => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * v.dpr);
      c.height = Math.ceil(v.h * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr * M.a, v.dpr * M.b, v.dpr * M.c, v.dpr * M.d, v.dpr * M.e, v.dpr * M.f);
      const x0 = -MARGIN;
      const y0 = -MARGIN;
      const w = GC - 1 + 2 * MARGIN;
      const h = GR - 1 + 2 * MARGIN;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 26 * v.dpr;
      g.shadowOffsetY = 12 * v.dpr;
      g.beginPath();
      g.roundRect(x0, y0, w, h, 0.4);
      g.fillStyle = '#9c8466';
      g.fill();
      g.restore();
      // Wood grain
      g.save();
      g.beginPath();
      g.roundRect(x0, y0, w, h, 0.4);
      g.clip();
      const base = g.createLinearGradient(x0, y0, x0 + w, y0 + h);
      base.addColorStop(0, '#b09676');
      base.addColorStop(0.5, '#a08667');
      base.addColorStop(1, '#8a7258');
      g.fillStyle = base;
      g.fillRect(x0, y0, w, h);
      const r2 = seeded(7);
      g.lineWidth = 0.018;
      for (let i = 0; i < 46; i++) {
        const yy = y0 + (i / 46) * h + r2() * 0.08;
        g.beginPath();
        g.moveTo(x0, yy);
        for (let k = 1; k <= 10; k++) g.lineTo(x0 + (k / 10) * w, yy + Math.sin(k * 0.9 + i) * 0.04 + (r2() - 0.5) * 0.03);
        g.strokeStyle = r2() < 0.5 ? 'rgba(80,56,34,0.16)' : 'rgba(255,236,206,0.07)';
        g.stroke();
      }
      // Desk lamp light
      const [lx, ly] = toBoard(v.w / 2, TOP);
      const lamp = g.createRadialGradient(lx, ly, 0, lx, ly, Math.max(w, h) * 0.9);
      lamp.addColorStop(0, 'rgba(255,232,196,0.12)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.22)');
      g.fillStyle = lamp;
      g.fillRect(x0, y0, w, h);
      g.restore();
      // Beveled edge
      g.beginPath();
      g.roundRect(x0 + 0.02, y0 + 0.02, w - 0.04, h - 0.04, 0.38);
      g.strokeStyle = 'rgba(255,240,214,0.22)';
      g.lineWidth = 0.03;
      g.stroke();
      // Grid holes
      for (let cx = 0; cx < GC; cx++) {
        for (let cy = 0; cy < GR; cy++) {
          g.beginPath();
          g.arc(cx, cy, 0.105, 0, TAU);
          g.fillStyle = '#2f251c';
          g.fill();
          g.beginPath();
          g.arc(cx - LV[0] * 0.02, cy - LV[1] * 0.02, 0.105, 0, TAU);
          g.strokeStyle = 'rgba(255,236,206,0.2)';
          g.lineWidth = 0.02;
          g.stroke();
        }
      }
      boardImg = c;
    };

    /* ---------- Rules ---------- */

    const updateHull = (P) => {
      P.hullW = P.hullL.map((l) => {
        const q = rot(l, P.ang);
        return [P.pos[0] + q[0], P.pos[1] + q[1]];
      });
    };

    const coveredBy = (Sc) => {
      let top = null;
      for (const P of plates) {
        if (P.z <= Sc.P.z || P.state === 'gone') continue;
        if (distHull(Sc.at, P.hullW) < R + HR * 0.55) top = P;
      }
      return top;
    };

    const holding = (P) => P.screws.filter((s) => s.state === 'in' || s.state === 'turning');

    const release = (Sc) => {
      const P = Sc.P;
      const left = holding(P);
      if (left.length === 1) {
        P.state = 'pinned';
        P.pivot = left[0];
      } else if (left.length === 0) {
        if (P.state === 'pinned') {
          const r = sub(P.pos, P.pivot.at);
          P.vel = [-P.w * r[1], P.w * r[0]];
        }
        P.vel[0] += rand(-0.3, 0.3);
        P.state = 'free';
        P.pivot = null;
        if (grab?.P === P) grab = null;
      }
    };

    const unscrew = (Sc) => {
      Sc.state = 'turning';
      Sc.t = 0;
      snd.ratchet(TURN);
      api.haptic(6);
    };

    const pop = (Sc) => {
      Sc.state = 'gone';
      const [x, y] = toScreen(Sc.at);
      const away = x < v.w / 2 ? -1 : 1;
      flying.push({ x, y, vx: away * rand(60, 200), vy: -rand(430, 580), a: Sc.rot, w: -away * rand(9, 16), t: 0 });
      snd.pop();
      api.haptic(10);
      release(Sc);
    };

    const showHint = () => {
      removeHint?.();
      let pick = null;
      for (const Sc of screws) if (Sc.state === 'in' && !coveredBy(Sc)) pick = Sc;
      if (!pick) return;
      const [x, y] = toScreen(pick.at);
      removeHint = api.hint({ x, y });
    };

    plates.forEach(updateHull);
    layout();
    showHint();
    const offResize = v.onResize(layout);

    const plateAt = (q) => {
      let hit = null;
      for (const P of plates) if (P.state !== 'gone' && distHull(q, P.hullW) < R) hit = P;
      return hit;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (removeHint) {
          removeHint();
          removeHint = null;
        }
        const q = toBoard(p.x, p.y);
        pointer = q;
        let best = null;
        let bd = 0.5;
        for (const Sc of screws) {
          if (Sc.state !== 'in') continue;
          const d = Math.hypot(q[0] - Sc.at[0], q[1] - Sc.at[1]);
          if (d < bd) {
            bd = d;
            best = Sc;
          }
        }
        if (best) {
          const top = coveredBy(best);
          if (!top) {
            unscrew(best);
            dirty = true;
            return;
          }
          // Covered by a plate above: the screw shakes, and the plate on top wobbles slightly
          best.shake = 0.35;
          top.jig = 0.3;
          snd.blocked();
          api.haptic(4);
          dirty = true;
          return;
        }
        const P = plateAt(q);
        if (!P) return;
        if (P.state === 'pinned') {
          const l = rot(sub(q, P.pos), -P.ang);
          grab = { P, l };
          snd.knock();
        } else if (P.state === 'fixed') {
          P.jig = 0.3;
          snd.knock();
          api.haptic(3);
        } else if (P.state === 'free') {
          // Swat a falling plate in midair
          P.vel[1] -= 2;
          P.w += rand(-3, 3);
          snd.knock();
        }
        dirty = true;
      },
      move(p, held) {
        if (held) pointer = toBoard(p.x, p.y);
      },
      up() {
        grab = null;
        pointer = null;
      },
    });

    /* ---------- Drawing ---------- */

    const rgba = (c, a, k = 1) => `rgba(${Math.min(255, c[0] * k) | 0},${Math.min(255, c[1] * k) | 0},${Math.min(255, c[2] * k) | 0},${a})`;

    const outline = (H, dx = 0, dy = 0) => {
      const n = H.length;
      for (let i = 0; i < n; i++) {
        const p = H[i];
        const a = H[(i - 1 + n) % n];
        const b = H[(i + 1) % n];
        const a1 = Math.atan2(-(p[0] - a[0]), p[1] - a[1]);
        const a2 = Math.atan2(-(b[0] - p[0]), b[1] - p[1]);
        ctx.arc(p[0] + dx, p[1] + dy, R, a1, a2 + (n === 1 ? TAU : 0));
      }
      ctx.closePath();
    };

    const holePos = (P, i) => {
      const q = rot(P.local[i], P.ang);
      return [P.pos[0] + q[0], P.pos[1] + q[1]];
    };

    const drawPlate = (P) => {
      let H = P.hullW;
      let jig = 0;
      if (P.jig > 0 && !reducedMotion) jig = Math.sin(P.jig * 55) * 0.035 * (P.jig / 0.3);
      if (jig) H = H.map((p) => [p[0] + jig * LV[1], p[1] - jig * LV[0]]);
      // Shadow (two layers for a softer edge)
      ctx.beginPath();
      outline(H, SV[0] * 1.3, SV[1] * 1.3);
      ctx.fillStyle = 'rgba(20,12,6,0.12)';
      ctx.fill();
      ctx.beginPath();
      outline(H, SV[0] * 0.7, SV[1] * 0.7);
      ctx.fillStyle = 'rgba(20,12,6,0.18)';
      ctx.fill();

      // Body: the outline with the holes cut out
      ctx.beginPath();
      outline(H);
      for (let i = 0; i < P.local.length; i++) {
        const [hx, hy] = holePos(P, i);
        ctx.moveTo(hx + jig * LV[1] + HOLE, hy - jig * LV[0]);
        ctx.arc(hx + jig * LV[1], hy - jig * LV[0], HOLE, 0, TAU);
      }
      ctx.fillStyle = rgba(P.color, 0.5);
      ctx.fill('evenodd');
      const rad = P.size + R;
      const sg = ctx.createLinearGradient(P.pos[0] + LV[0] * rad, P.pos[1] + LV[1] * rad, P.pos[0] - LV[0] * rad, P.pos[1] - LV[1] * rad);
      sg.addColorStop(0, 'rgba(255,255,255,0.26)');
      sg.addColorStop(0.35, 'rgba(255,255,255,0.06)');
      sg.addColorStop(0.62, 'rgba(255,255,255,0)');
      sg.addColorStop(1, 'rgba(0,0,0,0.08)');
      ctx.fillStyle = sg;
      ctx.fill('evenodd');
      // Acrylic edge: brighter and more saturated than the face
      ctx.lineJoin = 'round';
      ctx.strokeStyle = rgba(P.color, 0.5, 1.15);
      ctx.lineWidth = 0.1;
      ctx.stroke();
      ctx.strokeStyle = rgba(P.color, 0.9, 1.32);
      ctx.lineWidth = 0.028;
      ctx.stroke();
    };

    const drawScrew = (Sc) => {
      let [x, y] = Sc.at;
      let sc = 1;
      let lift = 0;
      if (Sc.state === 'turning') {
        lift = ease.outCubic(Sc.t);
        sc = 1 + 0.2 * lift;
      }
      if (Sc.shake > 0 && !reducedMotion) {
        const k = Math.sin(Sc.shake * 70) * 0.045 * (Sc.shake / 0.35);
        x += k * LV[1];
        y -= k * LV[0];
      }
      const hr = HR * sc;
      ctx.beginPath();
      ctx.arc(x + SV[0] * (0.35 + lift * 1.6), y + SV[1] * (0.35 + lift * 1.6), hr * (1 + lift * 0.1), 0, TAU);
      ctx.fillStyle = `rgba(10,6,2,${0.42 - lift * 0.15})`;
      ctx.fill();
      const g = ctx.createRadialGradient(x + LV[0] * hr * 0.45, y + LV[1] * hr * 0.45, hr * 0.05, x, y, hr);
      g.addColorStop(0, '#fbf8f1');
      g.addColorStop(0.45, '#c9c3b8');
      g.addColorStop(0.85, '#7e776d');
      g.addColorStop(1, '#5c564e');
      ctx.beginPath();
      ctx.arc(x, y, hr, 0, TAU);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(40,34,28,0.55)';
      ctx.lineWidth = 0.018;
      ctx.stroke();
      // Cross slot
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Sc.rot);
      const L = hr * 0.62;
      const T = hr * 0.17;
      ctx.beginPath();
      ctx.roundRect(-L, -T, L * 2, T * 2, T * 0.6);
      ctx.roundRect(-T, -L, T * 2, L * 2, T * 0.6);
      ctx.fillStyle = '#3d3832';
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(x + LV[0] * -0.012, y + LV[1] * -0.012);
      ctx.rotate(Sc.rot);
      ctx.beginPath();
      ctx.moveTo(-L + T * 0.5, T);
      ctx.lineTo(L - T * 0.5, T);
      ctx.moveTo(T, -L + T * 0.5);
      ctx.lineTo(T, L - T * 0.5);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 0.014;
      ctx.stroke();
      ctx.restore();
    };

    // Popped screws are drawn from the side (head + thread), in screen coordinates
    const drawFlying = (f) => {
      const hr = HR * S * 1.15;
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.a);
      ctx.globalAlpha = clamp(1.4 - f.t * 0.9, 0, 1);
      const sh = hr * 1.8;
      const sw = hr * 0.48;
      const mg = ctx.createLinearGradient(-hr, 0, hr, 0);
      mg.addColorStop(0, '#6f685f');
      mg.addColorStop(0.4, '#efebe3');
      mg.addColorStop(1, '#7a7369');
      ctx.beginPath();
      ctx.moveTo(-sw / 2, 0);
      ctx.lineTo(sw / 2, 0);
      ctx.lineTo(sw / 2, sh);
      ctx.lineTo(0, sh + sw * 0.9);
      ctx.lineTo(-sw / 2, sh);
      ctx.closePath();
      ctx.fillStyle = mg;
      ctx.fill();
      ctx.beginPath();
      for (let k = 0.18; k < sh; k += sw * 0.42) {
        ctx.moveTo(-sw / 2, k);
        ctx.lineTo(sw / 2, k + sw * 0.28);
      }
      ctx.strokeStyle = 'rgba(50,44,38,0.6)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, hr, hr * 0.38, 0, Math.PI, TAU);
      ctx.lineTo(hr, hr * 0.12);
      ctx.lineTo(-hr, hr * 0.12);
      ctx.closePath();
      ctx.fillStyle = mg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(40,34,28,0.5)';
      ctx.stroke();
      ctx.restore();
    };

    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      ctx.drawImage(boardImg, 0, 0);
      setT();
      for (const P of plates) {
        if (P.state === 'gone') continue;
        drawPlate(P);
        for (const Sc of P.screws) if (Sc.state === 'in' || Sc.state === 'turning') drawScrew(Sc);
      }
      for (const f of flying) drawFlying(f);
    };

    /* ---------- Physics ---------- */

    const step = (dt) => {
      for (const P of plates) {
        if (P.state === 'pinned') {
          const piv = P.pivot.at;
          const r = sub(P.pos, piv);
          const Ip = P.I + r[0] ** 2 + r[1] ** 2;
          let tau = r[0] * G[1] - r[1] * G[0];
          if (grab?.P === P && pointer) {
            const gp = rot(grab.l, P.ang);
            const gw = [P.pos[0] + gp[0], P.pos[1] + gp[1]];
            const rg = sub(gw, piv);
            const vg = [-P.w * rg[1], P.w * rg[0]];
            const F = [(pointer[0] - gw[0]) * 260 - vg[0] * 16, (pointer[1] - gw[1]) * 260 - vg[1] * 16];
            tau += rg[0] * F[1] - rg[1] * F[0];
          }
          P.w += (tau / Ip) * dt;
          P.w *= Math.exp(-(reducedMotion ? 2.2 : 0.55) * dt);
          P.ang += P.w * dt;
          const q = rot(P.local[P.pivot.i], P.ang);
          P.pos = [piv[0] - q[0], piv[1] - q[1]];
        } else if (P.state === 'free') {
          P.vel[0] += G[0] * dt;
          P.vel[1] += G[1] * dt;
          P.pos[0] += P.vel[0] * dt;
          P.pos[1] += P.vel[1] * dt;
          P.ang += P.w * dt;
        }
      }
    };

    const stopLoop = loop((dt) => {
      let anim = false;
      for (const Sc of screws) {
        if (Sc.shake > 0) {
          Sc.shake = Math.max(0, Sc.shake - dt);
          anim = true;
        }
        if (Sc.state === 'turning') {
          Sc.t = Math.min(1, Sc.t + dt / TURN);
          // Turn three times counterclockwise, slowly at first, then faster
          Sc.rot -= dt * lerp(10, 30, Sc.t);
          anim = true;
          if (Sc.t >= 1) pop(Sc);
        }
      }
      let moving = false;
      for (const P of plates) {
        if (P.jig > 0) {
          P.jig = Math.max(0, P.jig - dt);
          anim = true;
        }
        if (P.state === 'pinned' || P.state === 'free') moving = true;
      }
      if (moving) {
        const n = Math.ceil(dt / (1 / 120));
        for (let i = 0; i < n; i++) step(dt / n);
        for (const P of plates) {
          if (P.state !== 'pinned' && P.state !== 'free') continue;
          updateHull(P);
          if (P.state === 'pinned' && Math.abs(P.w) < 0.004 && !grab) continue;
          anim = true;
          if (P.state === 'free') {
            const ys = P.hullW.map((p) => toScreen(p)[1]);
            const cy = toScreen(P.pos)[1];
            if (!P.landed && cy > v.h + S * 0.3) {
              P.landed = true;
              snd.drop(P.size);
              api.haptic(14);
            }
            if (Math.min(...ys) > v.h + S * 0.6) {
              P.state = 'gone';
              gone++;
              if (gone === plates.length && !finished) {
                finished = true;
                doneTimer = setTimeout(() => api.done(), 320);
              }
            }
          }
        }
      }
      for (let i = flying.length - 1; i >= 0; i--) {
        const f = flying[i];
        f.t += dt;
        f.vy += 2300 * dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.a += f.w * dt;
        anim = true;
        if (f.y > v.h + 80) flying.splice(i, 1);
      }
      if (!anim && !dirty) return;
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
