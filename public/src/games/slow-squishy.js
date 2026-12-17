import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Slow-rising squishy: a few soft toys of different firmness sit on a desk. A pressing finger dents one; it spreads sideways and bulges up beside the finger,
// then slowly rises back over two or three seconds after release. The game ends when every squishy has been squeezed and has fully recovered.
// Each squishy is a ring of particles (PBD): edge-length constraints + an area constraint + a very weak shape restoring force. The finger is a capsule that presses down from above.

const TOP = 76;
const TAU = Math.PI * 2;
const N = 44;
const sg = (x) => (x < 0 ? -1 : 1);

// The top and bottom halves use superellipses with different exponents, so the base sits flat on the desk
function blobShape({ a = 1, bt = 0.75, bb = 0.4, nt = 2.2, nb = 3.6, pinch = 0 }) {
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * TAU;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const up = c > 0;
    const n = up ? nt : nb;
    let x = sg(s) * Math.abs(s) ** (2 / n) * a;
    const y = -sg(c) * Math.abs(c) ** (2 / n) * (up ? bt : bb);
    if (up && pinch) x *= 1 - pinch * c ** 6;
    pts.push([x, y]);
  }
  const maxY = Math.max(...pts.map((p) => p[1]));
  return pts.map(([x, y]) => [x, y - maxY]);
}

const KINDS = [
  {
    // Dough: the softest and slowest to recover, with a little flour on the surface
    id: 'dough',
    shape: blobShape({ a: 1, bt: 0.74, bb: 0.36, nt: 2.1, nb: 3.8 }),
    col: ['#f8eedb', '#e6d3b0', '#bba27a'],
    tau: 0.5, hold: 0.2, spread: 0.24, flat: 0.36, damp: 7, edge: 0.25, relax: 0.03, spring: 0,
    deco: 'flour',
  },
  {
    // Cube: a matcha-green jelly cube, on the firm side
    id: 'cube',
    shape: blobShape({ a: 0.86, bt: 0.9, bb: 0.36, nt: 5, nb: 5 }),
    col: ['#d4e0b4', '#aabf86', '#7d9160'],
    tau: 1.1, hold: 0.12, spread: 0.12, flat: 0.22, damp: 6, edge: 0.55, relax: 0.02, spring: 0.05,
    deco: 'face',
  },
  {
    // Soup dumpling: thin skin that jiggles, with a ring of pleats on top
    id: 'bao',
    shape: blobShape({ a: 1.04, bt: 0.98, bb: 0.34, nt: 2, nb: 4, pinch: 0.55 }),
    col: ['#f7f0e3', '#e8dac2', '#c3ad88'],
    tau: 0.75, hold: 0.16, spread: 0.2, flat: 0.3, damp: 2.6, edge: 0.45, relax: 0.08, spring: 0.35,
    deco: 'pleats',
  },
  {
    // Bread: golden crust with three scores on top; springy but slow
    id: 'bread',
    shape: blobShape({ a: 1.1, bt: 0.66, bb: 0.3, nt: 2.4, nb: 4 }),
    col: ['#e9b06a', '#c98443', '#8f5525'],
    tau: 0.6, hold: 0.14, spread: 0.15, flat: 0.28, damp: 5, edge: 0.4, relax: 0.04, spring: 0.04,
    deco: 'score',
  },
];

// Decoration points (unit coordinates); drawing deforms them with the outer ring's displacement
function decoPoints(kind, shape) {
  const top = Math.min(...shape.map((p) => p[1]));
  const H = -top;
  const lines = [];
  const dots = [];
  if (kind.deco === 'flour') {
    for (let i = 0; i < 26; i++) {
      const x = rand(-0.7, 0.7);
      const y = rand(top + 0.08, top + H * 0.55) + Math.abs(x) * 0.25;
      dots.push([x, y, rand(0.008, 0.02)]);
    }
  } else if (kind.deco === 'face') {
    const l = [];
    for (let i = 0; i <= 10; i++) {
      const x = lerp(-0.8, 0.8, i / 10);
      l.push([x, top + H * 0.3 + 0.05 * (1 - (x / 0.8) ** 2)]);
    }
    lines.push(l);
  } else if (kind.deco === 'pleats') {
    const kx = 0;
    const ky = top + 0.08;
    for (let k = 0; k < 9; k++) {
      const a = lerp(-1.15, 1.15, k / 8);
      const l = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6;
        const ang = a * (0.35 + 0.65 * t) + 0.25 * t * t;
        const rr = t * H * 0.62;
        l.push([kx + Math.sin(ang) * rr, ky + Math.cos(ang) * rr * 0.75]);
      }
      lines.push(l);
    }
  } else if (kind.deco === 'score') {
    for (let k = 0; k < 3; k++) {
      const cx = lerp(-0.48, 0.48, k / 2);
      const cy = top + H * 0.26 + Math.abs(cx) * 0.14;
      const l = [];
      for (let i = 0; i <= 5; i++) {
        const t = i / 5 - 0.5;
        l.push([cx + t * 0.26, cy - t * 0.22 + 0.03 * Math.cos(t * 3)]);
      }
      lines.push(l);
    }
  }
  return { lines, dots, hi: [-0.36, top + H * 0.22] };
}

// Low-pass noise sweeping down: the soft "pff" of a press
function squish(gain = 1) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const t = a.currentTime;
  const n = a.createBuffer(1, Math.floor(a.sampleRate * 0.5), a.sampleRate);
  const d = n.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    last = (last + 0.06 * (Math.random() * 2 - 1)) / 1.06;
    d[i] = last * 6;
  }
  const s = a.createBufferSource();
  s.buffer = n;
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 1.4;
  f.frequency.setValueAtTime(520, t);
  f.frequency.exponentialRampToValueAtTime(190, t + 0.38);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.55 * gain, t + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
  s.connect(f).connect(g).connect(audioOut());
  s.start(t);
  s.stop(t + 0.5);
  s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
}

export default {
  id: 'slow-squishy',
  label: 'Slow-rising squishy',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 38c0-9 5-16 11-16 3 0 4 3 7 3s4-3 7-3c6 0 11 7 11 16z"/><path d="M24 25V10" opacity=".55"/><path d="M19 15l5-5 5 5" opacity=".55"/><path d="M4 42h40" opacity=".35"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    v.canvas.style.background = 'radial-gradient(80% 60% at 50% 55%, rgba(255,226,180,0.06), rgba(0,0,0,0) 70%)';

    const blobs = KINDS.map((k) => ({
      k,
      deco: decoPoints(k, k.shape),
      x: [], y: [], px: [], py: [],
      r: 50, hx: 0, hy: 0, floor: 0,
      L: [], A0: 1,
      squeezed: false, done: false, dev: 0, pressT: 0, sqz: 0, H0: -Math.min(...k.shape.map((p) => p[1])), breathe: rand(0, TAU),
      weights: null,
    }));
    const fingers = new Map();
    let removeHint = null;
    let finished = false;
    let doneTimer = 0;
    let hiss = null;
    let breath = null;
    let started = false;

    /* ---------- Layout ---------- */

    const restPt = (b, i, s = 1) => [b.hx + b.k.shape[i][0] * b.r * (2 - s), b.hy + b.k.shape[i][1] * b.r * s];

    const layout = () => {
      const ins = safeInsets();
      const bottom = 24 + ins.bottom;
      const aw = v.w - 24;
      const ah = v.h - TOP - bottom;
      const row = aw / ah > 1.45;
      const cols = row ? 4 : 2;
      const rows = row ? 1 : 2;
      const cw = aw / cols;
      const ch = ah / rows;
      const r = Math.min(cw * (row ? 0.36 : 0.43), ch * 0.5, 150);
      const rowH = Math.min(ch, r * 1.9);
      const y0 = TOP + (ah - rowH * rows) / 2;
      blobs.forEach((b, i) => {
        const c = i % cols;
        const rr = Math.floor(i / cols);
        const old = b.r;
        const ohx = b.hx;
        const ohy = b.hy;
        b.r = r * (b.k.id === 'bread' ? 0.95 : 1);
        b.hx = 12 + cw * (c + 0.5);
        b.floor = y0 + rowH * (rr + 0.5) + r * 0.62;
        for (const f of fingers.values()) if (f.b === b) fingers.delete(f.id);
        b.hy = b.floor;
        if (!b.x.length) {
          for (let j = 0; j < N; j++) {
            const [x, y] = restPt(b, j);
            b.x.push(x); b.y.push(y); b.px.push(x); b.py.push(y);
          }
        } else {
          const k = b.r / old;
          for (let j = 0; j < N; j++) {
            b.x[j] = b.hx + (b.x[j] - ohx) * k;
            b.y[j] = b.hy + (b.y[j] - ohy) * k;
            // Move the previous positions too; otherwise the jump counts as velocity and flings the points away
            b.px[j] = b.x[j];
            b.py[j] = b.y[j];
          }
        }
        b.L = b.k.shape.map((p, j) => {
          const q = b.k.shape[(j + 1) % N];
          return Math.hypot(q[0] - p[0], q[1] - p[1]) * b.r;
        });
        let a = 0;
        for (let j = 0; j < N; j++) {
          const p = b.k.shape[j];
          const q = b.k.shape[(j + 1) % N];
          a += p[0] * q[1] - q[0] * p[1];
        }
        b.A0 = (a / 2) * b.r * b.r;
        // Decoration point weights: inverse-distance weighting over the nearest outer-ring points
        const mkW = (px, py) => {
          const ws = b.k.shape.map((q, j) => [j, 1 / ((q[0] - px) ** 2 + (q[1] - py) ** 2 + 0.04)]);
          ws.sort((m, n) => n[1] - m[1]);
          const top = ws.slice(0, 8);
          const sum = top.reduce((s, w) => s + w[1], 0);
          return top.map(([j, w]) => [j, w / sum]);
        };
        if (!b.weights) {
          b.weights = {
            lines: b.deco.lines.map((l) => l.map(([px, py]) => mkW(px, py))),
            dots: b.deco.dots.map(([px, py]) => mkW(px, py)),
            hi: mkW(...b.deco.hi),
          };
        }
      });
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      const b = blobs[0];
      removeHint = api.hint({ x: b.hx, y: b.hy - b.r * 0.55 });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Physics ---------- */

    const area = (b) => {
      let a = 0;
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        a += b.x[i] * b.y[j] - b.x[j] * b.y[i];
      }
      return a / 2;
    };

    const step = (b, h, fl) => {
      const { x, y, px, py } = b;
      const damp = Math.exp(-h * b.k.damp);
      for (let i = 0; i < N; i++) {
        const vx = (x[i] - px[i]) * damp;
        const vy = (y[i] - py[i]) * damp;
        px[i] = x[i];
        py[i] = y[i];
        x[i] += vx;
        y[i] += vy;
      }
      // Squishies not yet squeezed breathe gently, as if waiting for a squeeze
      const br = b.squeezed || reducedMotion ? 0 : 0.012 * Math.sin(b.breathe);
      // While a finger presses, volume is preserved (so it bulges sideways); after release only the slow shape restoring acts, like memory foam
      const held = fl.some((f) => !f.up);
      const soft = held ? 1 : b.k.relax;
      for (let it = 0; it < 4; it++) {
        // Finger: the fingertip pad pressing down from above (a flat ellipse) plus the finger above it
        for (const f of fl) {
          for (let i = 0; i < N; i++) {
            const dx = x[i] - f.x;
            const dy = y[i] - f.y;
            if (dy < 0 && Math.abs(dx) < f.r) {
              x[i] = f.x + sg(dx) * f.r;
            } else {
              const e = (dx / f.r) ** 2 + (dy / f.ry) ** 2;
              if (e < 1 && e > 0) {
                const k = 1 / Math.sqrt(e);
                x[i] = f.x + dx * k;
                y[i] = f.y + dy * k;
              }
            }
          }
        }
        // Edge lengths
        const ke = b.k.edge * soft;
        for (let i = 0; i < N; i++) {
          const j = (i + 1) % N;
          const dx = x[j] - x[i];
          const dy = y[j] - y[i];
          const d = Math.hypot(dx, dy) || 1e-6;
          const c = ((d - b.L[i]) / d) * 0.5 * ke;
          x[i] += dx * c; y[i] += dy * c;
          x[j] -= dx * c; y[j] -= dy * c;
        }
        // Area (volume is conserved, so a press makes it bulge sideways)
        const A = area(b);
        const C = A - b.A0 * (1 + br);
        let g2 = 0;
        const gx = [];
        const gy = [];
        for (let i = 0; i < N; i++) {
          const a0 = (i + N - 1) % N;
          const a1 = (i + 1) % N;
          gx[i] = (y[a1] - y[a0]) / 2;
          gy[i] = (x[a0] - x[a1]) / 2;
          g2 += gx[i] ** 2 + gy[i] ** 2;
        }
        const lam = (-C / (g2 || 1)) * 0.9 * soft;
        for (let i = 0; i < N; i++) {
          x[i] += lam * gx[i];
          y[i] += lam * gy[i];
        }
        // Desk (friction keeps the whole squishy from sliding away)
        for (let i = 0; i < N; i++) {
          if (y[i] >= b.floor - 0.5) {
            y[i] = Math.min(y[i], b.floor);
            x[i] = px[i] + (x[i] - px[i]) * 0.35;
          }
        }
      }
      // Shape restoring: very slow, so it rises back gradually
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < N; i++) { cx += x[i]; cy += y[i]; }
      cx /= N;
      cy /= N;
      let rx = 0;
      let ry = 0;
      for (let i = 0; i < N; i++) { const q = b.k.shape[i]; rx += q[0]; ry += q[1]; }
      rx = rx / N * b.r;
      ry = ry / N * b.r;
      // The target shape always sits on the desk; a squishy pushed sideways slowly drifts back home
      // While pressed, the target shape itself flattens and spreads; after release it returns to its original form and the points slowly follow
      const gcx = lerp(cx, b.hx + rx, 0.35);
      const sz = b.sqz;
      const ex = 1 + b.k.spread * sz;
      const ey = (1 - b.k.flat * sz) * (1 + br);
      const al = 1 - Math.exp(-h / (held ? b.k.hold : b.k.tau));
      let dev = 0;
      for (let i = 0; i < N; i++) {
        const q = b.k.shape[i];
        const gx2 = gcx + (q[0] * b.r - rx) * ex;
        const gy2 = b.hy + q[1] * b.r * ey;
        dev += Math.hypot(gx2 - x[i], gy2 - y[i]);
        // Move the previous positions as well: this corrects only the positions without adding velocity, so the recovery is a slow exponential decay
        const ddx = (gx2 - x[i]) * al;
        const ddy = (gy2 - y[i]) * al;
        x[i] += ddx;
        y[i] += ddy;
        px[i] += ddx * (1 - b.k.spring);
        py[i] += ddy * (1 - b.k.spring);
      }
      b.dev = dev / N / b.r;
    };

    /* ---------- Input ---------- */

    const topAt = (b, fx, fr) => {
      let t = Infinity;
      for (let i = 0; i < N; i++) if (Math.abs(b.x[i] - fx) < fr) t = Math.min(t, b.y[i]);
      return t === Infinity ? b.hy - b.r * 0.7 : t;
    };
    const bounds = (b) => {
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      for (let i = 0; i < N; i++) {
        x0 = Math.min(x0, b.x[i]);
        x1 = Math.max(x1, b.x[i]);
        y0 = Math.min(y0, b.y[i]);
      }
      return { x0, x1, y0 };
    };

    const aim = (f, p) => {
      const b = f.b;
      const bb = bounds(b);
      const H = b.floor - bb.y0;
      f.tx = clamp(p.x, bb.x0 + f.r * 0.6, bb.x1 - f.r * 0.6);
      // Keep some thickness however deep the press
      const H0 = b.H0 * b.r;
      f.ty = clamp(p.y, b.floor - H0 * 0.75, b.floor - H0 * 0.36 - f.ry);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (finished) return;
        removeHint?.();
        removeHint = null;
        if (!started) {
          started = true;
          hiss = api.sfx.hiss({ type: 'lowpass', freq: 320, q: 0.6 });
          breath = api.sfx.hiss({ type: 'bandpass', freq: 1500, q: 0.5 });
        }
        // Find the nearest squishy; a press far from all of them taps the desk, and they all jiggle together
        let best = null;
        let bd = Infinity;
        for (const b of blobs) {
          const bb = bounds(b);
          const dx = p.x < bb.x0 ? bb.x0 - p.x : p.x > bb.x1 ? p.x - bb.x1 : 0;
          const dy = p.y < bb.y0 ? bb.y0 - p.y : p.y > b.floor ? p.y - b.floor : 0;
          const d = Math.hypot(dx, dy);
          if (d < bd) { bd = d; best = b; }
        }
        if (!best || bd > best.r * 0.6) {
          for (const b of blobs) {
            for (let i = 0; i < N; i++) b.py[i] = b.y[i] + rand(2.5, 4) * (b.y[i] < b.floor - 1 ? 1 : 0);
          }
          api.sfx.thud({ gain: 0.25, pitch: 0.9 });
          api.haptic(10);
          return;
        }
        const r = best.r * 0.32;
        const f = { id: p.id, b: best, r, ry: r * 0.62, x: 0, y: 0, tx: 0, ty: 0, up: false, deep: false };
        aim(f, p);
        f.x = f.tx;
        f.y = topAt(best, f.x, r) - f.ry - 2;
        fingers.set(p.id, f);
        best.pressT = 0;
        squish(lerp(0.6, 1, best.r / 150));
        api.haptic(6);
      },
      move(p, held) {
        if (!held) return;
        const f = fingers.get(p.id);
        if (f && !f.up) aim(f, p);
      },
      up(p) {
        const f = fingers.get(p.id);
        if (!f) return;
        f.up = true;
        f.ty = f.b.floor - f.b.r * 2.2;
      },
    });

    /* ---------- Loop ---------- */

    let pressSpd = 0;
    let rebSpd = 0;

    const update = (dt) => {
      let fs = 0;
      for (const f of fingers.values()) {
        const ox = f.x;
        const oy = f.y;
        f.x += clamp(f.tx - f.x, -1200 * dt, 1200 * dt);
        // Press down slowly, lift quickly
        const sp = f.up ? 1300 : 300 + 500 * Math.min(1, f.b.pressT * 2);
        f.y += clamp(f.ty - f.y, -sp * dt, sp * dt);
        f.b.pressT += dt;
        if (!f.up) fs += Math.hypot(f.x - ox, f.y - oy) / dt;
        if (!f.up && !f.deep && Math.abs(f.ty - f.y) < 2) {
          f.deep = true;
          api.haptic(4);
        }
        if (f.up && f.y < f.b.floor - f.b.r * 2.1) fingers.delete(f.id);
      }
      pressSpd = lerp(pressSpd, fs, 0.2);

      const h = dt / 2;
      let reb = 0;
      for (const b of blobs) {
        b.breathe += dt * 2.4;
        const fl = [...fingers.values()].filter((f) => f.b === b);
        const H = b.H0 * b.r;
        let depth = 0;
        for (const f of fl) if (!f.up) depth = Math.max(depth, clamp((f.y + f.ry - (b.floor - H)) / H / 0.64, 0, 1));
        b.sqz += (depth - b.sqz) * (1 - Math.exp(-dt * (depth > b.sqz ? 10 : 4)));
        const before = b.dev;
        step(b, h, fl);
        step(b, h, fl);
        if (b.sqz > 0.3) b.squeezed = true;
        if (!fl.length && b.dev < before) reb += (before - b.dev) / dt;
        // Fully recovered: a soft exhale
        if (b.squeezed && !b.done && !fl.length && b.dev < 0.025) {
          b.done = true;
          api.sfx.swish({ dur: 0.5, gain: 0.08, from: 900, to: 400 });
          if (!finished && blobs.every((o) => o.done)) {
            finished = true;
            doneTimer = setTimeout(() => api.done(), 300);
          }
        }
      }
      rebSpd = lerp(rebSpd, reb, 0.1);
      hiss?.set(clamp(pressSpd / 700, 0, 0.6), 200 + clamp(pressSpd / 3, 0, 260));
      breath?.set(clamp(rebSpd * 0.5, 0, 0.07), 1300 + clamp(rebSpd, 0, 1) * 800);
    };

    const outline = (b) => {
      const { x, y } = b;
      ctx.beginPath();
      let mx = (x[N - 1] + x[0]) / 2;
      let my = (y[N - 1] + y[0]) / 2;
      ctx.moveTo(mx, my);
      for (let i = 0; i < N; i++) {
        const j = (i + 1) % N;
        mx = (x[i] + x[j]) / 2;
        my = (y[i] + y[j]) / 2;
        ctx.quadraticCurveTo(x[i], y[i], mx, my);
      }
      ctx.closePath();
    };
    const mapPt = (b, w, [px, py]) => {
      let dx = 0;
      let dy = 0;
      for (const [j, k] of w) {
        const q = b.k.shape[j];
        dx += (b.x[j] - (b.hx + q[0] * b.r)) * k;
        dy += (b.y[j] - (b.hy + q[1] * b.r)) * k;
      }
      return [b.hx + px * b.r + dx, b.hy + py * b.r + dy];
    };

    const drawBlob = (b) => {
      const [top, mid, low] = b.k.col;
      const bb = bounds(b);
      const H = b.floor - bb.y0;
      const W = bb.x1 - bb.x0;
      const cx = (bb.x0 + bb.x1) / 2;
      // Shadow on the desk
      const sh = ctx.createRadialGradient(cx, b.floor, 0, cx, b.floor, W * 0.62);
      sh.addColorStop(0, 'rgba(0,0,0,0.45)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.translate(cx, b.floor);
      ctx.scale(1, 0.2);
      ctx.translate(-cx, -b.floor);
      ctx.fillStyle = sh;
      ctx.fillRect(cx - W, b.floor - W, W * 2, W * 2);
      ctx.restore();

      outline(b);
      const g = ctx.createLinearGradient(0, bb.y0, 0, b.floor);
      g.addColorStop(0, top);
      g.addColorStop(0.55, mid);
      g.addColorStop(1, low);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Soft shading for volume: lighter at top left, darker at bottom right
      const lg = ctx.createRadialGradient(cx - W * 0.2, bb.y0 + H * 0.25, 0, cx - W * 0.1, bb.y0 + H * 0.35, Math.max(W, H) * 0.75);
      lg.addColorStop(0, 'rgba(255,252,244,0.4)');
      lg.addColorStop(0.6, 'rgba(255,252,244,0)');
      lg.addColorStop(1, 'rgba(40,24,10,0.25)');
      ctx.fillStyle = lg;
      ctx.fillRect(bb.x0 - 4, bb.y0 - 4, W + 8, H + 8);
      if (b.k.id === 'bao') {
        const sg2 = ctx.createRadialGradient(cx, b.floor - H * 0.22, 0, cx, b.floor - H * 0.22, W * 0.45);
        sg2.addColorStop(0, 'rgba(226,160,96,0.22)');
        sg2.addColorStop(1, 'rgba(226,160,96,0)');
        ctx.fillStyle = sg2;
        ctx.fillRect(bb.x0, bb.y0, W, H);
      }
      if (b.k.id === 'bread') {
        const ug = ctx.createLinearGradient(0, b.floor - H * 0.3, 0, b.floor);
        ug.addColorStop(0, 'rgba(250,220,170,0)');
        ug.addColorStop(1, 'rgba(250,220,170,0.35)');
        ctx.fillStyle = ug;
        ctx.fillRect(bb.x0, b.floor - H * 0.3, W, H * 0.3);
      }
      // Inner light and dark rims give the edge some thickness
      ctx.save();
      ctx.translate(0, 3.5);
      outline(b);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,250,0.35)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.save();
      ctx.translate(0, -4);
      outline(b);
      ctx.restore();
      ctx.strokeStyle = 'rgba(60,36,14,0.22)';
      ctx.lineWidth = 5;
      ctx.stroke();

      // Decorations
      const W8 = b.weights;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      b.deco.lines.forEach((l, li) => {
        const pts = l.map((p, i) => mapPt(b, W8.lines[li][i], p));
        const path = () => {
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        };
        if (b.k.deco === 'score') {
          path();
          ctx.strokeStyle = 'rgba(110,60,20,0.55)';
          ctx.lineWidth = b.r * 0.09;
          ctx.stroke();
          path();
          ctx.strokeStyle = '#f3d6a2';
          ctx.lineWidth = b.r * 0.05;
          ctx.stroke();
        } else if (b.k.deco === 'pleats') {
          path();
          ctx.strokeStyle = 'rgba(150,120,84,0.35)';
          ctx.lineWidth = b.r * 0.035;
          ctx.stroke();
          ctx.save();
          ctx.translate(1.2, 0.5);
          path();
          ctx.strokeStyle = 'rgba(255,255,255,0.5)';
          ctx.lineWidth = b.r * 0.018;
          ctx.stroke();
          ctx.restore();
        } else {
          path();
          ctx.strokeStyle = 'rgba(255,255,240,0.45)';
          ctx.lineWidth = b.r * 0.035;
          ctx.stroke();
          ctx.save();
          ctx.translate(0, 2);
          path();
          ctx.strokeStyle = 'rgba(70,90,40,0.18)';
          ctx.lineWidth = b.r * 0.03;
          ctx.stroke();
          ctx.restore();
        }
      });
      if (b.k.deco === 'pleats') {
        const [kx, ky] = mapPt(b, W8.lines[4][0], b.deco.lines[4][0]);
        ctx.beginPath();
        ctx.ellipse(kx, ky + b.r * 0.02, b.r * 0.1, b.r * 0.07, 0, 0, TAU);
        ctx.fillStyle = '#efe4d0';
        ctx.fill();
        ctx.strokeStyle = 'rgba(150,120,84,0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      b.deco.dots.forEach((d, i) => {
        const [x, y] = mapPt(b, W8.dots[i], d);
        ctx.beginPath();
        ctx.arc(x, y, d[2] * b.r, 0, TAU);
        ctx.fill();
      });
      // Highlight: moves with the surface and flattens when the squishy is squashed
      const [hx, hy] = mapPt(b, W8.hi, b.deco.hi);
      const sx = W / (b.r * 2);
      const sy = H / (b.r * 0.9);
      ctx.save();
      ctx.translate(hx, hy);
      ctx.scale(clamp(sx, 0.7, 1.5), clamp(sy, 0.4, 1.2));
      const hg = ctx.createRadialGradient(0, 0, 0, 0, 0, b.r * 0.3);
      hg.addColorStop(0, 'rgba(255,255,255,0.55)');
      hg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = hg;
      ctx.fillRect(-b.r * 0.3, -b.r * 0.3, b.r * 0.6, b.r * 0.6);
      ctx.rotate(-0.5);
      ctx.beginPath();
      ctx.ellipse(0, 0, b.r * 0.12, b.r * 0.05, 0, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fill();
      ctx.restore();
      // A ring of shadow where the finger presses
      for (const f of fingers.values()) {
        if (f.b !== b) continue;
        const fg = ctx.createRadialGradient(f.x, f.y + f.ry * 0.6, 0, f.x, f.y + f.ry * 0.6, f.r * 2.2);
        fg.addColorStop(0, 'rgba(50,30,10,0.28)');
        fg.addColorStop(1, 'rgba(50,30,10,0)');
        ctx.fillStyle = fg;
        ctx.fillRect(f.x - f.r * 2.2, f.y - f.r * 1.6, f.r * 4.4, f.r * 4.4);
      }
      ctx.restore();
    };

    let idle = 0;
    const stopLoop = loop((dt) => {
      update(dt);
      const moving = fingers.size || blobs.some((b) => b.dev > 0.004) || blobs.some((b) => !b.squeezed);
      idle = moving ? 0 : idle + dt;
      if (idle > 0.5) return;
      v.clear();
      for (const b of blobs) drawBlob(b);
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      breath?.stop();
      v.destroy();
    };
  },
};
