import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, ease, reducedMotion } from '../kit.js';

// Shape sorter, but with no wrong answers (it goes in the square hole):
// a piece fits snugly in its own hole, drops into the box below through any hole big enough, and gets forced through a hole too small.

const TOP = 76;
const BOTTOM = 28;
const TAU = Math.PI * 2;
const N = 180; // Outline samples: one every 2 degrees, so every symmetry angle lands on a sample
const COS = Float32Array.from({ length: N }, (_, k) => Math.cos((k / N) * TAU));
const SIN = Float32Array.from({ length: N }, (_, k) => Math.sin((k / N) * TAU));

/* ---------- Shapes (unit paths centered on the origin, radius about 1) ---------- */
const ring = (n, r, start = -Math.PI / 2) =>
  Array.from({ length: n }, (_, i) => [r * Math.cos(start + (i * TAU) / n), r * Math.sin(start + (i * TAU) / n)]);
const rounded = (pts, r) => {
  const p = new Path2D();
  const n = pts.length;
  const a = pts[n - 1];
  const b = pts[0];
  p.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  for (let i = 0; i < n; i++) {
    const c = pts[i];
    const d = pts[(i + 1) % n];
    p.arcTo(c[0], c[1], d[0], d[1], r);
  }
  p.closePath();
  return p;
};

const circle = new Path2D();
circle.arc(0, 0, 0.92, 0, TAU);

const star = rounded(
  Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.47 : 1.04;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    return [r * Math.cos(a), r * Math.sin(a)];
  }),
  0.06,
);

const heart = new Path2D();
heart.moveTo(0, 0.88);
heart.bezierCurveTo(-0.5, 0.52, -1, 0.14, -1, -0.32);
heart.bezierCurveTo(-1, -0.72, -0.7, -0.92, -0.45, -0.92);
heart.bezierCurveTo(-0.2, -0.92, -0.04, -0.76, 0, -0.56);
heart.bezierCurveTo(0.04, -0.76, 0.2, -0.92, 0.45, -0.92);
heart.bezierCurveTo(0.7, -0.92, 1, -0.72, 1, -0.32);
heart.bezierCurveTo(1, 0.14, 0.5, 0.52, 0, 0.88);
heart.closePath();

const w = 0.33;
const plus = rounded(
  [[-w, -0.92], [w, -0.92], [w, -w], [0.92, -w], [0.92, w], [w, w], [w, 0.92], [-w, 0.92], [-w, w], [-0.92, w], [-0.92, -w], [-w, -w]],
  0.08,
);

// sym: rotation in degrees after which the shape looks the same (0 means any angle); k: size scale. The square is extra large, so everything fits through the square hole.
const SQUARE = { path: rounded([[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]], 0.14), sym: 90, k: 1.35 };
const SHAPES = [
  { path: circle, sym: 0, k: 1.05 },
  { path: rounded(ring(3, 1.06), 0.12), sym: 120, k: 1 },
  { path: star, sym: 72, k: 1 },
  { path: rounded(ring(6, 0.96, 0), 0.1), sym: 60, k: 1 },
  { path: heart, sym: 360, k: 1 },
  { path: plus, sym: 90, k: 1 },
];
const HOLE = 1.1; // Holes are slightly larger than the pieces

const COLORS = ['#a8c3a0', '#e6b17e', '#d98f86', '#8fb4c9', '#b39ac4', '#dcc68a', '#93c1b4'];

const shade = (hex, k) => {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.round(v * k);
  return `rgb(${f(n >> 16)} ${f((n >> 8) & 255)} ${f(n & 255)})`;
};

// Distance from the center to the edge at each angle (every shape is star-shaped around its center, so binary search works)
let probe = null;
const profile = (path) => {
  probe ??= document.createElement('canvas').getContext('2d');
  probe.setTransform(256, 0, 0, 256, 0, 0);
  const out = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    let lo = 0;
    let hi = 1.5;
    for (let i = 0; i < 14; i++) {
      const m = (lo + hi) / 2;
      if (probe.isPointInPath(path, COS[k] * m * 256, SIN[k] * m * 256)) lo = m;
      else hi = m;
    }
    out[k] = lo;
  }
  return out;
};

// Whether piece P can pass through hole H: try every angle and keep the one with the most edge clearance
const fitInfo = (P, H) => {
  let best = -Infinity;
  let at = 0;
  const kh = H.k * HOLE;
  for (let s = 0; s < N; s++) {
    let m = Infinity;
    for (let k = 0; k < N && m > best; k++) m = Math.min(m, kh * H.prof[k] - P.k * P.prof[(k - s + N) % N]);
    if (m > best) [best, at] = [m, s];
  }
  return { ok: best > 0.02, rot: (at / N) * TAU };
};

// The angle equivalent to rot (by symmetry) that is closest to cur
const nearest = (shape, rot, cur) => {
  if (!shape.sym) return cur;
  const s = (shape.sym * Math.PI) / 180;
  return rot + Math.round((cur - rot) / s) * s;
};

export default {
  id: 'shape-fit',
  label: 'Shape sorter',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="9" width="40" height="30" rx="6"/><circle cx="16" cy="24" r="6"/><path d="M32 17.5l7 12.5H25z" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    for (const s of [SQUARE, ...SHAPES]) s.prof ??= profile(s.path);

    // The square hole is always present; the others are picked at random
    const n = Math.random() < 0.5 ? 5 : 6;
    const colors = shuffle(COLORS);
    const holes = shuffle([SQUARE, ...shuffle(SHAPES).slice(0, n - 1)])
      .map((shape) => ({ shape, x: 0, y: 0, path: null, filled: false, glow: 0 }));
    const order = shuffle(holes.map((_, i) => i));
    const pieces = holes.map((hole, i) => {
      const rot = (Math.random() < 0.5 ? -1 : 1) * rand(0.3, 0.75);
      return {
        hole,
        shape: hole.shape,
        color: colors[i],
        side: shade(colors[i], 0.62),
        dark: shade(colors[i], 0.3),
        fits: new Map(holes.filter((h) => h !== hole).map((h) => [h, fitInfo(hole.shape, h.shape)])),
        slot: order.indexOf(i),
        jx: rand(-0.07, 0.07),
        jy: rand(-0.07, 0.07),
        rot0: rot,
        hx: 0,
        hy: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        rot,
        vr: 0,
        lift: 0,
        s: 1,
        sv: 0,
        state: 'rest', // rest | drag | snap | placed | into | gone
        t: 0,
        from: null,
        into: null,
      };
    });

    let c = 100; // Cell size
    let R = 34; // Base piece radius
    let HR = 37; // Base hole radius
    let depth = 6;
    let board = { x: 0, y: 0, w: 0, h: 0, t: 12, m: 28 };
    const boardImg = document.createElement('canvas');
    const shadeImg = document.createElement('canvas');
    let dirty = true;
    let removeHint = null;
    let touched = false;
    const hinted = pieces[Math.floor(Math.random() * n)];

    const cellPos = (i, ox, oy) => {
      const row = i < 3 ? 0 : 1;
      const inRow = row ? n - 3 : 3;
      const col = row ? i - 3 : i;
      return [ox + c * ((3 - inRow) / 2 + col + 0.5), oy + c * (row + 0.5)];
    };

    const place2 = (o, path, x, y, rot, size) => {
      o.translate(x, y);
      o.rotate(rot);
      o.scale(size, size);
      return path;
    };

    // The wooden box (top board + front) and the holes go on an offscreen canvas, redrawn only when the size changes
    const buildBoard = () => {
      const { m, t } = board;
      const dpr = v.dpr;
      const W = board.w + m * 2;
      const H = board.h + t + m * 2;
      for (const cv of [boardImg, shadeImg]) {
        cv.width = Math.round(W * dpr);
        cv.height = Math.round(H * dpr);
      }
      const o = boardImg.getContext('2d');
      o.setTransform(dpr, 0, 0, dpr, m * dpr, m * dpr);
      const rr = c * 0.16;
      // Box front and its shadow on the table
      o.save();
      o.shadowColor = 'rgba(0,0,0,0.55)';
      o.shadowBlur = 26 * dpr;
      o.shadowOffsetY = 12 * dpr;
      o.beginPath();
      o.roundRect(0, t, board.w, board.h, rr);
      const fg = o.createLinearGradient(0, board.h - rr, 0, board.h + t);
      fg.addColorStop(0, '#5c412b');
      fg.addColorStop(1, '#3d2a1c');
      o.fillStyle = fg;
      o.fill();
      o.restore();
      // Top board
      o.save();
      o.beginPath();
      o.roundRect(0, 0, board.w, board.h, rr);
      const g = o.createLinearGradient(0, 0, board.w * 0.3, board.h);
      g.addColorStop(0, '#8b6748');
      g.addColorStop(1, '#6c4d34');
      o.fillStyle = g;
      o.fill();
      o.clip();
      for (let i = 0; i < 34; i++) {
        const y0 = rand(-10, board.h + 10);
        const amp = rand(2, 7);
        const freq = rand(0.006, 0.02);
        const ph = rand(0, TAU);
        o.beginPath();
        for (let x = -10; x <= board.w + 10; x += 8) {
          const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 2.7 + ph) * amp * 0.3;
          if (x === -10) o.moveTo(x, y);
          else o.lineTo(x, y);
        }
        const light = Math.random() < 0.3;
        o.strokeStyle = light ? `rgba(255,220,180,${rand(0.03, 0.07)})` : `rgba(40,22,10,${rand(0.08, 0.2)})`;
        o.lineWidth = rand(0.6, 2.2);
        o.stroke();
      }
      o.restore();
      o.beginPath();
      o.roundRect(0.75, 0.75, board.w - 1.5, board.h - 1.5, rr);
      o.strokeStyle = 'rgba(255,230,200,0.14)';
      o.lineWidth = 1.5;
      o.stroke();
      // Hole bottoms (dark, so the box looks hollow underneath)
      for (const h of holes) {
        o.save();
        const p = place2(o, h.shape.path, h.x - board.x, h.y - board.y, 0, HR * h.shape.k);
        const hg = o.createRadialGradient(0, 0.2, 0.1, 0, 0, 1.1);
        hg.addColorStop(0, '#2c2017');
        hg.addColorStop(1, '#1a120c');
        o.fillStyle = hg;
        o.fill(p);
        o.restore();
      }
      // The shadow under each hole's upper rim goes on a separate layer, drawn over pieces placed in the hole
      const s = shadeImg.getContext('2d');
      s.setTransform(dpr, 0, 0, dpr, m * dpr, m * dpr);
      s.clearRect(-m, -m, W, H);
      for (const h of holes) {
        s.save();
        const p = place2(s, h.shape.path, h.x - board.x, h.y - board.y, 0, HR * h.shape.k);
        s.clip(p);
        const frame = new Path2D();
        frame.rect(-3, -3, 6, 6);
        frame.addPath(p);
        s.shadowColor = 'rgba(0,0,0,0.85)';
        s.shadowBlur = 9 * dpr;
        s.shadowOffsetY = 5 * dpr;
        s.fillStyle = '#000';
        s.fill(frame, 'evenodd');
        s.restore();
      }
    };

    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - BOTTOM;
      const land = aw > ah * 1.15;
      c = land ? Math.min(aw / 6.6, ah / 2.45, 150) : Math.min(aw / 3.3, ah / 4.75, 150);
      R = c * 0.34;
      HR = R * HOLE;
      depth = Math.max(5, R * 0.16);
      const t = c * 0.15;
      const bw = 3.3 * c;
      const bh = 2.3 * c;
      const gap = 0.3 * c;
      let tx;
      let ty;
      if (land) {
        const W = bw + gap + 3 * c;
        const H = bh + t;
        const ox = (v.w - W) / 2;
        const oy = TOP + (ah - H) / 2;
        board = { x: ox, y: oy, w: bw, h: bh, t, m: 28 };
        tx = ox + bw + gap;
        ty = oy + (H - 2 * c) / 2;
      } else {
        const H = bh + t + gap + 2 * c;
        const oy = TOP + (ah - H) / 2;
        board = { x: (v.w - bw) / 2, y: oy, w: bw, h: bh, t, m: 28 };
        tx = (v.w - 3 * c) / 2;
        ty = oy + bh + t + gap;
      }
      holes.forEach((h, i) => {
        [h.x, h.y] = cellPos(i, board.x + 0.15 * c, board.y + 0.15 * c);
        const k = HR * h.shape.k;
        h.path = new Path2D();
        h.path.addPath(h.shape.path, new DOMMatrix([k, 0, 0, k, h.x, h.y]));
      });
      for (const p of pieces) {
        const [x, y] = cellPos(p.slot, tx, ty);
        p.hx = x + p.jx * c;
        p.hy = y + p.jy * c;
        if (p.state === 'placed') [p.x, p.y] = [p.hole.x, p.hole.y];
        else if (p.state === 'rest') [p.x, p.y, p.vx, p.vy] = [p.hx, p.hy, 0, 0];
      }
      buildBoard();
      // Before the first touch, the hint follows the new positions after a rotation
      if (!touched) {
        removeHint?.();
        removeHint = api.hint({ x: hinted.hx, y: hinted.hy, toX: hinted.hole.x, toY: hinted.hole.y });
      }
      dirty = true;
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Input and sound ---------- */
    let drag = null; // { p, id, ox, oy, px, py, rot }
    let finished = false;
    let glowT = -1;
    let moveT = 0; // After the game ends, the box slides to the center of the screen
    const shake = { t: 0, a: 0 };
    let tremble = 0;
    const timers = [];
    const later = (f, ms) => timers.push(setTimeout(f, ms));
    const hisses = new Set();

    const bump = (a) => {
      if (reducedMotion) return;
      const now = shake.a * Math.exp(-shake.t * 12);
      shake.a = Math.max(now, a);
      shake.t = 0;
    };

    // Hollow wooden box: a thud, blocks rattling inside, a little echo
    const boxSound = () => {
      api.sfx.thud({ pitch: 0.6, gain: 1 });
      api.sfx.tick({ pitch: 0.5, gain: 0.5 });
      later(() => api.sfx.thud({ pitch: 0.6, gain: 0.3 }), 150);
      [60, 115, 185, 270].forEach((ms, i) =>
        later(() => api.sfx.tick({ pitch: rand(0.48, 0.85), gain: 0.42 - i * 0.08 }), ms));
      api.haptic([10, 40, 6]);
      bump(2.4);
    };

    // Nearest hole within snapping range (distance normalized by hole size)
    const nearHole = (x, y) => {
      let best = null;
      let bd = 1;
      for (const h of holes) {
        const d = Math.hypot(x - h.x, y - h.y) / Math.max(HR * h.shape.k * 1.25, 40);
        if (d < bd) [best, bd] = [h, d];
      }
      return best && { h: best, f: 1 - bd };
    };

    // Best angle for this hole: align with its own hole; for other holes, use the angle that fits best
    const rotFor = (p, h, cur) =>
      h === p.hole ? nearest(p.shape, 0, cur) : nearest(p.shape, p.fits.get(h).rot, cur);

    const pickAt = (x, y) => {
      let best = null;
      let bd = Infinity;
      for (const p of pieces) {
        if (p.state !== 'rest') continue;
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < Math.max(R * p.shape.k * 1.05, 28) && d < bd) [best, bd] = [p, d];
      }
      return best;
    };

    const checkDone = () => {
      if (finished || !pieces.every((q) => q.state === 'placed' || q.state === 'gone')) return;
      finished = true;
      later(() => (glowT = 0), 120);
      if (pieces.some((q) => q.state === 'gone')) {
        // Something is in the box: shake it
        later(() => {
          [0, 55, 100, 160, 215, 290].forEach((ms) =>
            later(() => api.sfx.tick({ pitch: rand(0.5, 0.9), gain: rand(0.25, 0.4) }), ms));
          bump(2);
          later(() => bump(1.6), 140);
        }, 160);
      }
      later(() => api.done(), 420);
    };

    const place = (p) => {
      p.state = 'placed';
      p.hole.filled = true;
      p.hole.glow = 1;
      p.sv = reducedMotion ? 0 : -2.6;
      api.sfx.thud({ pitch: 1.15, gain: 0.8 });
      api.sfx.click({ pitch: 0.7, gain: 0.8 });
      api.haptic(14);
      checkDone();
    };

    const offPointer = onPointer(v.canvas, {
      down(pt) {
        if (drag || finished) return;
        const p = pickAt(pt.x, pt.y);
        if (!p) return;
        touched = true;
        removeHint?.();
        removeHint = null;
        drag = { p, id: pt.id, ox: pt.x - p.x, oy: pt.y - p.y, px: pt.x, py: pt.y, rot: p.rot };
        p.state = 'drag';
        pieces.splice(pieces.indexOf(p), 1);
        pieces.push(p);
        api.sfx.tick({ pitch: 1.15, gain: 0.22 });
        api.haptic(4);
      },
      move(pt, held) {
        if (!held || !drag || pt.id !== drag.id) return;
        drag.px = pt.x;
        drag.py = pt.y;
      },
      up(pt) {
        if (!drag || pt.id !== drag.id) return;
        const { p } = drag;
        drag = null;
        const near = nearHole(p.x, p.y);
        const h = near?.h;
        if (!h) {
          p.state = 'rest';
          return;
        }
        if (h.filled) {
          // Hole already taken: bounce back
          api.sfx.tick({ pitch: 0.62, gain: 0.45 });
          api.haptic(6);
          if (!reducedMotion) p.vr += (Math.random() < 0.5 ? -1 : 1) * 7;
          p.state = 'rest';
          return;
        }
        if (h === p.hole) {
          p.state = 'snap';
          p.t = 0;
          p.from = { x: p.x, y: p.y, rot: p.rot, lift: p.lift };
          return;
        }
        const squeeze = !p.fits.get(h).ok;
        p.state = 'into';
        p.into = { h, t: 0, squeeze, m: 0, from: { x: p.x, y: p.y, rot: p.rot, lift: p.lift }, rot: rotFor(p, h, p.rot), hiss: null, popped: false, path: null };
        if (squeeze) {
          api.sfx.thud({ pitch: 0.85, gain: 0.7 });
          api.haptic(8);
        } else {
          api.sfx.swish({ dur: 0.22, gain: 0.25, from: 1800, to: 500 });
        }
      },
    });

    /* ---------- Drawing ---------- */
    // A piece with thickness. path uses a coordinate system centered at (x, y), rotated by rot, and scaled by size
    const body = (p, path, x, y, rot, size, d, shadow) => {
      ctx.fillStyle = p.side;
      for (let k = d; k > 0; k -= 1.5) {
        ctx.save();
        place2(ctx, path, x, y + k, rot, size);
        if (k === d && shadow) {
          ctx.shadowColor = 'rgba(0,0,0,0.5)';
          ctx.shadowBlur = shadow * v.dpr;
          ctx.shadowOffsetY = shadow * 0.55 * v.dpr;
        }
        ctx.fill(path);
        ctx.restore();
      }
      ctx.save();
      place2(ctx, path, x, y, rot, size);
      ctx.fillStyle = p.color;
      ctx.fill(path);
      // Light comes from above: the gradient direction does not rotate with the piece
      const gx = Math.sin(rot) / size;
      const gy = Math.cos(rot) / size;
      const r = R * p.shape.k;
      const g = ctx.createLinearGradient(-gx * r, -gy * r, gx * r, gy * r);
      g.addColorStop(0, 'rgba(255,255,255,0.26)');
      g.addColorStop(0.5, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.12)');
      ctx.fillStyle = g;
      ctx.fill(path);
      ctx.lineWidth = 1.2 / size;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.stroke(path);
      ctx.restore();
    };

    // Deformation while forcing: the piece outline moves toward the hole outline (squashing and stretching)
    const morph = (p, m) => {
      const { h } = p.into;
      const s = ((Math.round((p.rot / TAU) * N) % N) + N) % N;
      const rp = R * p.shape.k;
      const rh = HR * h.shape.k * 0.9;
      const path = new Path2D();
      for (let k = 0; k < N; k++) {
        const r = lerp(rp * p.shape.prof[(k - s + N) % N], rh * h.shape.prof[k], m);
        if (k) path.lineTo(COS[k] * r, SIN[k] * r);
        else path.moveTo(COS[k] * r, SIN[k] * r);
      }
      path.closePath();
      return path;
    };

    const FALL = 0.3;
    const timing = (a) => (a.squeeze ? { app: 0.12, pop: 0.52 } : { app: 0.14, pop: 0.14 });

    const drawFall = (p) => {
      const a = p.into;
      const { pop } = timing(a);
      const u = clamp((a.t - pop) / FALL, 0, 1);
      const sc = lerp(1, 0.42, u * u);
      ctx.save();
      ctx.clip(a.h.path);
      const path = a.path ?? p.shape.path;
      const size = a.path ? sc : R * p.shape.k * sc;
      const rot = a.path ? 0 : p.rot;
      ctx.save();
      place2(ctx, path, a.h.x, a.h.y + u * R * 0.12, rot, size);
      ctx.fillStyle = p.color;
      ctx.fill(path);
      ctx.fillStyle = `rgba(16,10,6,${0.15 + 0.8 * u})`;
      ctx.fill(path);
      ctx.restore();
      ctx.restore();
    };

    const drawGlow = (h) => {
      const a = h.glow;
      ctx.save();
      const p = place2(ctx, h.shape.path, h.x, h.y, 0, HR * h.shape.k * (1 + 0.08 * (1 - a)));
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(255,226,178,${0.16 * a})`;
      ctx.lineWidth = 9 / (HR * h.shape.k);
      ctx.stroke(p);
      ctx.strokeStyle = `rgba(255,236,205,${0.75 * a})`;
      ctx.lineWidth = 2 / (HR * h.shape.k);
      ctx.stroke(p);
      ctx.restore();
    };

    const draw = (time) => {
      v.clear();
      const { m } = board;
      ctx.save();
      // Box group: centers at the end and shakes when something drops in
      let ox = 0;
      let oy = 0;
      if (moveT > 0) {
        const k = ease.inOutSine(moveT);
        ox = (v.w / 2 - board.x - board.w / 2) * k;
        oy = (v.h / 2 - board.y - board.h / 2) * k;
      }
      const sa = shake.a * Math.exp(-shake.t * 12);
      ox += sa * Math.sin(shake.t * 75) + tremble * Math.sin(time * 0.09);
      oy += sa * 0.6 * Math.cos(shake.t * 62);
      ctx.translate(ox, oy);
      ctx.drawImage(boardImg, board.x - m, board.y - m, board.w + m * 2, board.h + board.t + m * 2);
      for (const p of pieces) if (p.state === 'placed') body(p, p.shape.path, p.x, p.y, p.rot, R * p.shape.k * p.s, 2, 0);
      for (const p of pieces) if (p.state === 'into' && p.into.t >= timing(p.into).pop) drawFall(p);
      ctx.drawImage(shadeImg, board.x - m, board.y - m, board.w + m * 2, board.h + board.t + m * 2);
      for (const h of holes) if (h.glow > 0) drawGlow(h);
      if (glowT >= 0) {
        const a = Math.sin(Math.PI * clamp(glowT, 0, 1)) * (reducedMotion ? 0.1 : 0.22);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(board.x, board.y, board.w, board.h, c * 0.16);
        ctx.clip();
        const g = ctx.createRadialGradient(board.x + board.w / 2, board.y + board.h * 0.4, 0, board.x + board.w / 2, board.y + board.h / 2, board.w * 0.7);
        g.addColorStop(0, `rgba(255,232,196,${a})`);
        g.addColorStop(1, `rgba(255,232,196,${a * 0.25})`);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.fillRect(board.x, board.y, board.w, board.h);
        ctx.restore();
      }
      // Pieces snapping in or being forced through
      for (const p of pieces) {
        if (p.state === 'snap') body(p, p.shape.path, p.x, p.y, p.rot, R * p.shape.k, depth * (1 - p.t) + 2 * p.t, 4 * (1 - p.t));
        if (p.state === 'into' && p.into.t < timing(p.into).pop) {
          const a = p.into;
          if (a.squeeze && a.t >= timing(a).app) {
            const jx = reducedMotion ? 0 : rand(-1, 1) * (1 - a.m) * 1.4;
            body(p, a.path, p.x + jx, p.y, 0, 1, 3, 3);
          } else {
            const k = clamp(a.t / timing(a).app, 0, 1);
            body(p, p.shape.path, p.x, p.y, p.rot, R * p.shape.k, lerp(depth, 2, k), lerp(5, 2, k));
          }
        }
      }
      ctx.restore();
      for (const p of pieces) {
        if (p.state === 'rest' || p.state === 'drag') body(p, p.shape.path, p.x, p.y, p.rot, R * p.shape.k * (1 + p.lift * 0.07), depth, 5 + p.lift * 12);
      }
    };

    const updateInto = (p, dt) => {
      const a = p.into;
      const { app, pop } = timing(a);
      a.t += dt;
      const h = a.h;
      if (a.t < app) {
        const k = ease.outCubic(a.t / app);
        p.x = lerp(a.from.x, h.x, k);
        p.y = lerp(a.from.y, h.y, k);
        p.rot = lerp(a.from.rot, a.rot, k);
        return;
      }
      [p.x, p.y, p.rot] = [h.x, h.y, a.rot];
      if (a.t < pop) {
        // Forcing: push and recoil, sinking deeper each time, with a rubbery squeak
        const u = (a.t - app) / (pop - app);
        a.m = clamp(ease.inOutSine(u) + 0.16 * Math.sin(u * Math.PI * 3) * (1 - u), 0, 1);
        a.path = morph(p, a.m);
        if (!a.hiss) {
          a.hiss = api.sfx.hiss({ type: 'bandpass', freq: 800, q: 9 });
          hisses.add(a.hiss);
        }
        a.hiss.set(0.5 + 0.3 * Math.sin(a.t * 95), 650 + 1000 * a.m + 260 * Math.sin(a.t * 120));
        tremble = Math.max(tremble, reducedMotion ? 0 : 0.9 * (1 - u * 0.4));
        return;
      }
      if (a.squeeze && !a.popped) {
        // Pop! It squeezed through
        a.popped = true;
        a.path = morph(p, 1);
        a.hiss?.stop();
        hisses.delete(a.hiss);
        api.sfx.pop({ pitch: 0.55, gain: 1 });
        api.sfx.thud({ pitch: 0.9, gain: 0.5 });
        api.haptic(18);
        bump(2.8);
      }
      if (a.t >= pop + FALL) {
        p.state = 'gone';
        boxSound();
        checkDone();
      }
    };

    const stopLoop = loop((dt, time) => {
      let anim = false;
      const kf = 1 - Math.exp(-dt * 20);
      tremble = 0;
      for (const p of [...pieces]) {
        if (p.state === 'drag') {
          const tx = drag.px - drag.ox;
          const ty = drag.py - drag.oy;
          const near = nearHole(tx, ty);
          let tr = drag.rot;
          if (near && !near.h.filled) {
            const m = near.f * near.f * 0.55;
            p.x = lerp(tx, near.h.x, m);
            p.y = lerp(ty, near.h.y, m);
            tr = lerp(drag.rot, rotFor(p, near.h, drag.rot), ease.outCubic(near.f));
          } else {
            [p.x, p.y] = [tx, ty];
          }
          p.rot += (tr - p.rot) * kf;
          p.lift += (1 - p.lift) * kf;
          anim = true;
        } else if (p.state === 'rest') {
          // Spring back to the home position, overshooting slightly
          p.vx += (p.hx - p.x) * 170 * dt;
          p.vy += (p.hy - p.y) * 170 * dt;
          p.vr += (p.rot0 - p.rot) * 170 * dt;
          const damp = Math.exp(-17 * dt);
          p.vx *= damp;
          p.vy *= damp;
          p.vr *= damp;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vr * dt;
          p.lift += (0 - p.lift) * kf;
          const moving = Math.abs(p.hx - p.x) + Math.abs(p.hy - p.y) > 0.2 || Math.abs(p.vx) + Math.abs(p.vy) > 1 ||
            Math.abs(p.rot0 - p.rot) + Math.abs(p.vr) > 0.002 || p.lift > 0.01;
          if (moving) anim = true;
          else [p.x, p.y, p.rot, p.vx, p.vy, p.vr, p.lift] = [p.hx, p.hy, p.rot0, 0, 0, 0, 0];
        } else if (p.state === 'snap') {
          p.t = Math.min(1, p.t + dt / 0.17);
          const k = ease.outCubic(p.t);
          p.x = lerp(p.from.x, p.hole.x, k);
          p.y = lerp(p.from.y, p.hole.y, k);
          p.rot = lerp(p.from.rot, nearest(p.shape, 0, p.from.rot), k);
          anim = true;
          if (p.t >= 1) place(p);
        } else if (p.state === 'into') {
          updateInto(p, dt);
          anim = true;
        } else if (p.state === 'placed') {
          p.sv += (1 - p.s) * 500 * dt;
          p.sv *= Math.exp(-20 * dt);
          p.s += p.sv * dt;
          if (Math.abs(p.sv) > 0.003 || Math.abs(1 - p.s) > 0.001) anim = true;
          else [p.s, p.sv] = [1, 0];
        }
      }
      for (const h of holes) {
        if (h.glow > 0) {
          h.glow = Math.max(0, h.glow - dt / 0.7);
          anim = true;
        }
      }
      if (shake.a > 0) {
        shake.t += dt;
        if (shake.a * Math.exp(-shake.t * 12) < 0.05) shake.a = 0;
        anim = true;
      }
      if (glowT >= 0 && glowT < 1) {
        glowT = Math.min(1, glowT + dt / 0.9);
        if (!reducedMotion) moveT = Math.min(1, moveT + dt / 0.6);
        anim = true;
      }
      if (!anim && !dirty) return;
      dirty = false;
      draw(time);
    });

    return () => {
      timers.forEach(clearTimeout);
      hisses.forEach((h) => h.stop());
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
