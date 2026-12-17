import { makeCanvas, loop, onPointer, clamp, rand, shuffle, ease, reducedMotion } from '../kit.js';

// Slicing kinetic sand: drag down across the sand block to cut a slice off the right end. The slice falls over, shows its colored layers, and crumbles into a small pile. Done when the whole block is sliced.
// Drawing uses model coordinates: the block is 1 high, the ground is at y = 0, and up is negative. Depth uses an oblique offset O.

const TOP = 76;
const O = { x: 0.38, y: -0.27 }; // Screen offset for depth (the thickness of the whole block)
const REST = -1.1; // Height of the knife tip while idle
const BLADE = 1.05;
const HALF_PI = Math.PI / 2;
const LIGHT = (() => { const l = Math.hypot(0.4, 1); return { x: -0.4 / l, y: -1 / l }; })();

// Outer surface color plus inner layers: soft, not neon
const SETS = [
  { coat: '#c9b393', inner: ['#d79a8f', '#e5bd8a', '#aec6a3', '#94b6c8', '#b9a3c8'] },
  { coat: '#b7c2ad', inner: ['#e3c58f', '#d99f92', '#a7bccf', '#c9b8d6', '#efe0c4'] },
  { coat: '#d3a797', inner: ['#efd9b5', '#a9c4a6', '#8fb0c4', '#e3b27f', '#c7a7c9'] },
  { coat: '#a9b8c4', inner: ['#e8cfa6', '#d6a1a0', '#b7cfae', '#c4b0d2', '#e9c39b'] },
  { coat: '#c8b7cd', inner: ['#9fc2b8', '#ecc795', '#e0a3a0', '#a5b8d6', '#d9cfae'] },
];

const tile = (base, dots) => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  if (base) { g.fillStyle = base; g.fillRect(0, 0, 128, 128); }
  for (const [color, n, s] of dots) {
    g.fillStyle = color;
    for (let i = 0; i < n; i++) g.fillRect(Math.random() * 128 | 0, Math.random() * 128 | 0, s, s);
  }
  return c;
};

export default {
  id: 'sand-slice',
  label: 'Slicing kinetic sand',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 41h40" opacity=".45"/><rect x="6" y="23" width="20" height="18" rx="2"/><path d="M33.5 41l-4.3-2.5 9-15.6 4.3 2.5z"/><path d="M31.4 39.7l9-15.6" opacity=".55"/><path d="M27.5 5v12M25 5h5" opacity=".8"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    const set = SETS[Math.floor(Math.random() * SETS.length)];
    const coat = set.coat;
    const inner = shuffle(set.inner).slice(0, 4);

    // Precomputed sand grain texture
    const grainDots = [
      ['rgba(255,255,255,0.13)', 2200, 1], ['rgba(0,0,0,0.16)', 2400, 1],
      ['rgba(255,250,235,0.10)', 520, 2], ['rgba(50,35,20,0.14)', 520, 2], ['rgba(40,28,16,0.10)', 90, 3],
    ];
    const grainTile = tile(null, grainDots);
    const mixTile = tile(coat, [...inner.map((c) => [c, 420, 2]), ...inner.map((c) => [c, 70, 3]), ...grainDots]);
    const grainPat = ctx.createPattern(grainTile, 'repeat');
    const mixPat = ctx.createPattern(mixTile, 'repeat');

    // Cut face: the outer surface wraps several colored sand layers, with slightly wavy boundaries between them
    const IW = 300, IH = 400;
    const section = document.createElement('canvas');
    section.width = IW;
    section.height = IH;
    {
      const g = section.getContext('2d');
      const t = 22;
      g.fillStyle = coat;
      g.fillRect(0, 0, IW, IH);
      g.save();
      g.beginPath();
      g.roundRect(t, t, IW - t * 2, IH - t * 2, 14);
      g.clip();
      const wts = inner.map(() => rand(0.7, 1.4));
      const sum = wts.reduce((a, b) => a + b, 0);
      let acc = 0;
      const edges = [];
      inner.forEach((color, j) => {
        const base = t + (acc / sum) * (IH - t * 2);
        acc += wts[j];
        const a1 = rand(4, 10), f1 = rand(1, 2.4), p1 = rand(0, 6.3);
        const a2 = rand(1.5, 4), f2 = rand(4, 7), p2 = rand(0, 6.3);
        const yAt = (u) => (j === 0 ? 0 : base + a1 * Math.sin((u / IW) * Math.PI * f1 + p1) + a2 * Math.sin((u / IW) * Math.PI * f2 + p2));
        g.beginPath();
        g.moveTo(0, IH);
        for (let u = 0; u <= IW; u += 6) g.lineTo(u, yAt(u));
        g.lineTo(IW, IH);
        g.closePath();
        g.fillStyle = color;
        g.fill();
        if (j) edges.push(yAt);
      });
      g.strokeStyle = 'rgba(40,25,15,0.14)';
      g.lineWidth = 2;
      for (const yAt of edges) {
        g.beginPath();
        for (let u = 0; u <= IW; u += 6) g.lineTo(u, yAt(u));
        g.stroke();
      }
      g.restore();
      g.fillStyle = g.createPattern(grainTile, 'repeat');
      g.fillRect(0, 0, IW, IH);
    }

    let R = 0; // Block length (model units), set from the screen size at the first layout
    let S = 100, X0 = 0, Y0 = 0;
    let minS = 0.15, maxS = 0.3;
    let frontGrad = null;

    const layout = () => {
      const m = v.w < 520 ? 14 : 32;
      const W = v.w - m * 2;
      const fitH = Math.min((v.h - 20) / 2.72, (v.h - TOP - 24) / 1.5);
      if (!R) {
        R = clamp(W / Math.min(fitH, 210) - 1.74, 1.4, 2.8);
        S = Math.min(W / (R + 1.74), fitH, 210);
        minS = Math.max(18 / S, R / 11);
        maxS = R / 6;
      }
      S = Math.min(W / (R + 1.74), fitH, 210);
      X0 = v.w / 2 - S * (R + 1.39) / 2;
      Y0 = TOP + (v.h - TOP - 24) / 2 + 0.56 * S;
      Y0 = Math.max(Y0, 6 + 2.56 * S);
      const k = 0.5 / S;
      grainPat.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      mixPat.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      frontGrad = ctx.createLinearGradient(0, -1, 0, 0);
      frontGrad.addColorStop(0, 'rgba(255,248,235,0.07)');
      frontGrad.addColorStop(0.7, 'rgba(0,0,0,0.04)');
      frontGrad.addColorStop(1, 'rgba(0,0,0,0.2)');
      dirty = true;
    };

    const toModel = (p) => ({ x: (p.x - X0) / S, y: (p.y - Y0) / S });
    const P = (x, y, z) => [x + O.x * z, y + O.y * z];

    let dirty = true;
    let right = 0;
    let rightCut = false;
    let cutting = null;
    const slices = [];
    const grains = [];
    let pile = null, PX0 = 0, DX = 0.01, settling = false;
    const knife = { x: 0, tx: 0, tip: REST, a: 1 };
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;

    layout();
    right = R;
    const N = 200;
    PX0 = -0.12;
    DX = (R + 1.24) / N;
    pile = new Float32Array(N);

    const knifeFor = (mx) => {
      const x = clamp(mx, right - maxS, right - minS);
      return x < minS ? 0 : x;
    };
    knife.x = knife.tx = knifeFor(right - (minS + maxS) / 2);

    const showHint = () => {
      removeHint?.();
      const x = X0 + knife.x * S;
      removeHint = api.hint({ x, y: Y0 - S * 0.92, toX: x, toY: Y0 - S * 0.12 });
    };
    showHint();
    const offResize = v.onResize(() => {
      layout();
      if (removeHint) showHint();
    });

    const pileAt = (x) => {
      const i = Math.round((x - PX0) / DX);
      return i >= 0 && i < N ? pile[i] : 0;
    };

    const spawn = (x, y, z, vx, vy, color) => {
      if (grains.length > 320) return;
      grains.push({ x, y, z, vx, vy, c: color, s: rand(1.2, 2.4) });
    };
    const anyColor = () => (Math.random() < 0.4 ? coat : inner[Math.floor(Math.random() * inner.length)]);

    const advance = (dd) => {
      const c = cutting;
      c.d = Math.min(1, c.d + dd);
      knife.x = c.x;
      c.acc += dd;
      while (c.acc > 0.07) {
        c.acc -= 0.07;
        api.sfx.crunch({ gain: 0.22, grains: 2, dur: 0.035 });
        for (let i = 0; i < 2; i++) spawn(c.x + rand(-0.012, 0.012), -1 + c.d * rand(0.2, 1), 0, rand(-0.12, 0.12), rand(-0.1, 0.1), anyColor());
      }
      if (c.d >= 1) separate();
      dirty = true;
    };

    const separate = () => {
      const x = cutting.x;
      slices.push({ x, w: right - x, pivot: right, th: 0, vth: 0, phase: 'fall', k: 0, leftCut: x > 0, rightCut });
      right = x;
      rightCut = true;
      cutting = null;
      settling = true;
      knife.tx = knifeFor(right - (minS + maxS) / 2);
      api.sfx.swish({ dur: 0.4, gain: 0.55, from: 500, to: 1800 });
      api.sfx.crunch({ gain: 0.45, grains: 5, dur: 0.08 });
      api.haptic(10);
    };

    const land = (sl) => {
      api.sfx.crunch({ gain: 0.85, grains: 12, dur: 0.18 });
      api.sfx.thud({ pitch: 0.85, gain: 0.3 });
      api.haptic(14);
      const n = reducedMotion ? 10 : 26;
      for (let i = 0; i < n; i++) {
        spawn(sl.pivot + rand(0, 1), -rand(0, sl.w), rand(0, 1), rand(-0.5, 0.7), -rand(0.2, 0.9), anyColor());
      }
      // Shape of the mound the slice settles into after it crumbles
      const a = sl.pivot - 0.04, b = sl.pivot + 0.96;
      const i0 = Math.max(0, Math.floor((a - PX0) / DX)), i1 = Math.min(N - 1, Math.ceil((b - PX0) / DX));
      const ph = rand(0, 6), w = [];
      let sum = 0;
      for (let i = i0; i <= i1; i++) {
        const t = clamp((PX0 + i * DX - a) / (b - a), 0, 1);
        const f = Math.sin(Math.PI * t) ** 1.4 * (1 + 0.22 * Math.sin(t * 11 + ph));
        w.push(f);
        sum += f;
      }
      sl.i0 = i0;
      sl.prof = w.map((f) => (f / sum) * (sl.w * 0.55) / DX);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (right <= 0) return;
        removeHint?.();
        removeHint = null;
        const m = toModel(p);
        cutting = { x: knifeFor(m.x), lastY: m.y, d: 0, acc: 0 };
        dirty = true;
      },
      move(p, held) {
        const m = toModel(p);
        if (!held || !cutting) {
          if (!held && right > 0) { knife.tx = knifeFor(m.x); dirty = true; }
          return;
        }
        const dy = m.y - cutting.lastY;
        cutting.lastY = m.y;
        if (dy > 0) advance(dy * 1.25);
      },
      up() {
        if (cutting) { knife.tx = cutting.x; cutting = null; dirty = true; }
      },
    });

    /* ---------- Drawing ---------- */

    const quad = (pts) => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
    };

    // One piece of sand (the block or a slice); th is the clockwise rotation around the bottom-right pivot
    const drawBox = (x, w, th, pivot, leftCut, rightCut) => {
      const c = Math.cos(th), s = Math.sin(th);
      const ox = O.x * c + O.y * s, oy = -O.x * s + O.y * c;
      ctx.save();
      if (th) { ctx.translate(pivot, 0); ctx.rotate(th); ctx.translate(-pivot, 0); }
      const x1 = x + w;
      const sides = [
        [x, -1, x1, -1, 0, -1, false],
        [x1, -1, x1, 0, 1, 0, rightCut],
        [x1, 0, x, 0, 0, 1, false],
        [x, 0, x, -1, -1, 0, leftCut],
      ];
      for (const [ax, ay, bx, by, nx, ny, cut] of sides) {
        if (nx * ox + ny * oy <= 0.001) continue;
        quad([[ax, ay], [bx, by], [bx + ox, by + oy], [ax + ox, ay + oy]]);
        if (cut) {
          ctx.save();
          ctx.clip();
          ctx.transform(ox / IW, oy / IW, 0, 1 / IH, nx > 0 ? x1 : x, -1);
          ctx.drawImage(section, 0, 0);
          ctx.restore();
        } else {
          ctx.fillStyle = coat;
          ctx.fill();
          ctx.fillStyle = grainPat;
          ctx.fill();
        }
        const l = (nx * c - ny * s) * LIGHT.x + (nx * s + ny * c) * LIGHT.y;
        const k = cut ? 0.5 : 1;
        ctx.fillStyle = l > 0 ? `rgba(255,246,230,${0.15 * l * k})` : `rgba(0,0,0,${-0.32 * l * k})`;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.rect(x, -1, w, 1);
      ctx.fillStyle = coat;
      ctx.fill();
      ctx.fillStyle = grainPat;
      ctx.fill();
      ctx.fillStyle = frontGrad;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x, -1);
      ctx.lineTo(x1, -1);
      ctx.strokeStyle = 'rgba(255,248,235,0.16)';
      ctx.lineWidth = 1.2 / S;
      ctx.stroke();
      ctx.restore();
    };

    const drawBoard = () => {
      const L = -0.16, Rb = R + 1.12, z0 = -0.16, z1 = 1.14, t = 0.09;
      quad([P(L, 0, z0), P(Rb, 0, z0), P(Rb, 0, z1), P(L, 0, z1)]);
      ctx.fillStyle = '#4a3a2d';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,230,200,0.05)';
      ctx.lineWidth = 1 / S;
      ctx.beginPath();
      for (const z of [0.05, 0.3, 0.52, 0.8, 1.02]) {
        const [ax, ay] = P(L, 0, z), [bx, by] = P(Rb, 0, z);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      const [fx, fy] = P(L, 0, z0), [gx] = P(Rb, 0, z0);
      ctx.fillStyle = '#33281f';
      ctx.fillRect(fx, fy, gx - fx, t);
      quad([P(Rb, 0, z0), P(Rb, 0, z1), P(Rb, t, z1), P(Rb, t, z0)]);
      ctx.fillStyle = '#2a211a';
      ctx.fill();
      ctx.fillStyle = 'rgba(255,230,200,0.08)';
      ctx.fillRect(fx, fy, gx - fx, 1 / S);
      // Contact shadow under the block
      if (right > 0) {
        for (const [pad, a] of [[0.1, 0.14], [0.04, 0.18]]) {
          quad([P(-pad * 0.5, 0, -pad), P(right + pad * 1.5, 0, -pad), P(right + pad * 1.5, 0, 1), P(-pad * 0.5, 0, 1)]);
          ctx.fillStyle = `rgba(0,0,0,${a})`;
          ctx.fill();
        }
      }
    };

    const drawPile = () => {
      let a = -1, b = -1;
      for (let i = 0; i < N; i++) if (pile[i] > 0.002) { if (a < 0) a = i; b = i; }
      if (a < 0) return;
      a = Math.max(0, a - 1);
      b = Math.min(N - 1, b + 1);
      const X = (i) => PX0 + i * DX;
      const outline = (z) => {
        ctx.beginPath();
        ctx.moveTo(X(a) + O.x * z, O.y * z);
        for (let i = a; i <= b; i++) ctx.lineTo(X(i) + O.x * z, -pile[i] + O.y * z);
        ctx.lineTo(X(b) + O.x * z, O.y * z);
        ctx.closePath();
      };
      outline(1);
      ctx.fillStyle = mixPat;
      ctx.fill();
      // Top face: each segment extends into a quad along the depth direction; segments are grouped by slope for shading
      const buckets = [[], [], [], []];
      for (let i = a; i < b; i++) {
        const dy = pile[i] - pile[i + 1];
        const l = clamp(0.55 + (dy / DX) * 0.5, 0, 0.999);
        buckets[Math.floor(l * 4)].push(i);
      }
      buckets.forEach((list, k) => {
        if (!list.length) return;
        ctx.beginPath();
        for (const i of list) {
          ctx.moveTo(X(i), -pile[i]);
          ctx.lineTo(X(i + 1) + 0.002, -pile[i + 1]);
          ctx.lineTo(X(i + 1) + 0.002 + O.x, -pile[i + 1] + O.y);
          ctx.lineTo(X(i) + O.x, -pile[i] + O.y);
          ctx.closePath();
        }
        ctx.fillStyle = mixPat;
        ctx.fill();
        ctx.fillStyle = k >= 2 ? `rgba(255,246,230,${0.05 + (k - 2) * 0.07})` : `rgba(0,0,0,${0.16 - k * 0.07})`;
        ctx.fill();
      });
      outline(0);
      ctx.fillStyle = mixPat;
      ctx.fill();
      ctx.fillStyle = frontGrad;
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.1)';
      ctx.fill();
      ctx.beginPath();
      for (let i = a; i <= b; i++) ctx.lineTo(X(i), -pile[i]);
      ctx.strokeStyle = 'rgba(255,248,235,0.12)';
      ctx.lineWidth = 1.2 / S;
      ctx.stroke();
    };

    const drawKnife = () => {
      if (knife.a < 0.01) return;
      const x = knife.x, tip = knife.tip, top = tip - BLADE;
      ctx.save();
      ctx.globalAlpha = knife.a;
      const inSand = x < right - 1e-4;
      const low = inSand ? Math.min(tip, -1) : tip;
      // When the knife is above the block, a faint shadow falls on the top face
      if (inSand && cutting == null && tip < -1.02) {
        const [ax, ay] = P(x, -1, 0), [bx, by] = P(x, -1, 1);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.strokeStyle = 'rgba(30,18,8,0.22)';
        ctx.lineWidth = 2.2 / S;
        ctx.stroke();
      }
      quad([P(x, top, -0.03), P(x, low, -0.03), P(x, low, 1.03), P(x, top, 1.03)]);
      const [gx0, gy0] = P(x, top, 0), [gx1, gy1] = P(x, top, 1);
      const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      g.addColorStop(0, '#b4b9b8');
      g.addColorStop(0.5, '#8d9496');
      g.addColorStop(1, '#5f6669');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 1 / S;
      ctx.beginPath();
      ctx.moveTo(...P(x, top, -0.03));
      ctx.lineTo(...P(x, low, -0.03));
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.stroke();
      if (low === tip) {
        // Bevel on the knife edge
        quad([P(x, tip - 0.07, -0.03), P(x, tip, -0.03), P(x, tip, 1.03), P(x, tip - 0.07, 1.03)]);
        ctx.fillStyle = 'rgba(235,238,236,0.35)';
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(...P(x, tip, -0.03));
        ctx.lineTo(...P(x, tip, 1.03));
        ctx.strokeStyle = 'rgba(255,255,255,0.7)';
        ctx.stroke();
      }
      // Wooden handle
      const hw = 0.035, hh = 0.11, z0 = 0.06, z1 = 0.94;
      quad([P(x + hw, top - hh, z0), P(x + hw, top, z0), P(x + hw, top, z1), P(x + hw, top - hh, z1)]);
      ctx.fillStyle = '#5a3f2b';
      ctx.fill();
      quad([P(x - hw, top - hh, z0), P(x + hw, top - hh, z0), P(x + hw, top - hh, z1), P(x - hw, top - hh, z1)]);
      ctx.fillStyle = '#9a7253';
      ctx.fill();
      const [hx, hy] = P(x - hw, top - hh, z0);
      ctx.fillStyle = '#7a5739';
      ctx.fillRect(hx, hy, hw * 2, hh);
      ctx.restore();
    };

    const drawCut = () => {
      if (!cutting || cutting.d <= 0) return;
      const x = cutting.x;
      ctx.lineWidth = 1.6 / S;
      ctx.beginPath();
      ctx.moveTo(x, -1);
      ctx.lineTo(x, -1 + cutting.d);
      ctx.strokeStyle = 'rgba(35,22,12,0.5)';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + 1.4 / S, -1);
      ctx.lineTo(x + 1.4 / S, -1 + cutting.d);
      ctx.strokeStyle = 'rgba(255,248,235,0.18)';
      ctx.stroke();
    };

    /* ---------- Update ---------- */

    const settle = () => {
      let moved = 0;
      const max = 0.55 * DX;
      const wall = (i) => PX0 + i * DX < right;
      for (let pass = 0; pass < 6; pass++) {
        for (let i = 0; i < N - 1; i++) {
          if (wall(i) || wall(i + 1)) continue;
          const d = pile[i] - pile[i + 1];
          if (Math.abs(d) > max) {
            const m = (Math.abs(d) - max) * 0.25 * Math.sign(d);
            pile[i] -= m;
            pile[i + 1] += m;
            moved += Math.abs(m);
          }
        }
        // Round off sharp corners (only where curvature is high; the total amount stays the same)
        for (let i = 1; i < N - 1; i++) {
          if (wall(i - 1)) continue;
          const lap = pile[i - 1] + pile[i + 1] - 2 * pile[i];
          if (lap < -0.25 * DX) {
            const m = (-lap - 0.25 * DX) * 0.1;
            pile[i] -= m * 2;
            pile[i - 1] += m;
            pile[i + 1] += m;
            moved += m;
          }
        }
      }
      return moved > 1e-5;
    };

    const stopLoop = loop((dt) => {
      let busy = dirty;
      dirty = false;

      const kt = cutting ? -1 + cutting.d : REST;
      const prevTip = knife.tip, prevX = knife.x, prevA = knife.a;
      knife.tip += (kt - knife.tip) * Math.min(1, dt * (cutting ? 40 : 9));
      if (knife.tip < -1.01) knife.x += ((cutting ? cutting.x : knife.tx) - knife.x) * Math.min(1, dt * 20);
      knife.a += ((right > 0 ? 1 : 0) - knife.a) * Math.min(1, dt * 5);
      if (Math.abs(prevTip - knife.tip) + Math.abs(prevX - knife.x) + Math.abs(prevA - knife.a) > 1e-4) busy = true;

      for (let i = slices.length - 1; i >= 0; i--) {
        const sl = slices[i];
        busy = true;
        if (sl.phase !== 'crumble') {
          sl.vth += (1.5 + 10 * Math.sin(sl.th)) * dt;
          sl.th += sl.vth * dt;
          if (sl.phase === 'fall' && Math.random() < dt * 30) {
            // Fine sand falling from the edges of the cut face
            const ly = -rand(0, 1), lz = rand(0, 1);
            const rx = sl.x - sl.pivot, c = Math.cos(sl.th), s = Math.sin(sl.th);
            spawn(sl.pivot + rx * c - ly * s, rx * s + ly * c, lz, rand(-0.1, 0.1), rand(0, 0.2), anyColor());
          }
          if (sl.th >= HALF_PI) {
            sl.th = HALF_PI;
            if (sl.phase === 'fall') {
              land(sl);
              if (reducedMotion) sl.phase = 'crumble';
              else { sl.vth *= -0.24; sl.phase = 'bounce'; }
            } else {
              sl.phase = 'crumble';
            }
          }
        } else {
          const e0 = ease.inOutSine(sl.k);
          sl.k = Math.min(1, sl.k + dt / 0.6);
          const de = ease.inOutSine(sl.k) - e0;
          sl.prof.forEach((h, j) => { pile[sl.i0 + j] += h * de; });
          settling = true;
          if (sl.k === 1) {
            slices.splice(i, 1);
            const n = reducedMotion ? 4 : 12;
            for (let j = 0; j < n; j++) spawn(sl.pivot + rand(0.1, 0.9), -pileAt(sl.pivot + 0.5) * rand(0.3, 1), rand(0, 1), rand(-0.6, 0.6), -rand(0.1, 0.5), anyColor());
          }
        }
      }

      if (settling) { settling = settle(); busy = true; }

      for (let i = grains.length - 1; i >= 0; i--) {
        const g = grains[i];
        g.vy += 5 * dt;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
        const floor = g.x > right ? -pileAt(g.x) : 0;
        if (g.y >= floor && g.vy > 0) grains.splice(i, 1);
      }
      if (grains.length) busy = true;

      if (!finished && right <= 0 && !slices.length) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 300);
      }

      if (!busy) return;
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      v.clear();
      ctx.setTransform(v.dpr * S, 0, 0, v.dpr * S, v.dpr * X0, v.dpr * Y0);
      drawBoard();
      if (right > 0) drawBox(0, right, 0, 0, false, rightCut);
      drawCut();
      drawPile();
      for (const sl of slices) {
        if (sl.phase === 'crumble') {
          const e = ease.inOutSine(sl.k);
          ctx.save();
          ctx.globalAlpha = sl.k < 0.55 ? 1 : 1 - (sl.k - 0.55) / 0.45;
          const cx = sl.pivot + 0.5;
          ctx.translate(cx, 0);
          ctx.scale(1 + e * 0.08, 1 - e * 0.85);
          ctx.translate(-cx, 0);
          drawBox(sl.x, sl.w, sl.th, sl.pivot, sl.leftCut, sl.rightCut);
          ctx.restore();
        } else {
          drawBox(sl.x, sl.w, sl.th, sl.pivot, sl.leftCut, sl.rightCut);
        }
      }
      for (const g of grains) {
        ctx.fillStyle = g.c;
        ctx.fillRect(g.x + O.x * g.z, g.y + O.y * g.z, g.s / S, g.s / S);
      }
      drawKnife();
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
