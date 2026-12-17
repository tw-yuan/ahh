import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Crunchy leaves: swipe or tap, and dry leaves break into crumbs that scatter outward, each with a burst of dense crunching. Crush them all to finish.
// Leaves are pre-drawn as a few reusable sprites (shape × color). Whole leaves go on one layer; crumbs are baked into another layer once they settle.

const TOP = 76;
const TAU = Math.PI * 2;
const GRAV = 1100;

// [base, dark edge, veins]
const COLORS = [
  [[196, 70, 42], [118, 34, 22], [236, 150, 110]], // maple red
  [[214, 116, 44], [132, 58, 22], [244, 180, 120]], // orange
  [[222, 166, 58], [146, 94, 26], [246, 212, 140]], // amber
  [[218, 182, 70], [150, 112, 30], [246, 226, 150]], // ginkgo yellow
  [[162, 88, 46], [92, 44, 22], [214, 152, 106]], // brown
  [[178, 52, 40], [100, 24, 20], [228, 128, 106]], // crimson
  [[170, 128, 62], [98, 70, 30], [214, 184, 124]], // withered yellow
];
const TYPES = ['maple', 'maple7', 'ginkgo', 'oak', 'ovate'];
const TYPE_COLORS = {
  maple: [0, 1, 5, 2],
  maple7: [0, 5, 1],
  ginkgo: [3, 2],
  oak: [4, 6, 1],
  ovate: [2, 1, 4, 6],
};

/* ---------- Leaf shapes (unit size, tip up, stem down) ---------- */

function polarOutline(lobes, sinus, n, teeth, cy = 0.08) {
  // lobes: [angle, length] (angle measured clockwise from straight up); sinus is the depth of the notch between two lobes
  const key = [];
  for (let i = 0; i < lobes.length; i++) {
    key.push(lobes[i]);
    if (i < lobes.length - 1) key.push([(lobes[i][0] + lobes[i + 1][0]) / 2, sinus[i]]);
  }
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = lobes[0][0] + ((lobes[lobes.length - 1][0] - lobes[0][0]) * i) / n;
    let j = 0;
    while (j < key.length - 2 && key[j + 1][0] < a) j++;
    const [a0, r0] = key[j];
    const [a1, r1] = key[j + 1];
    const t = clamp((a - a0) / (a1 - a0 || 1), 0, 1);
    let r = lerp(r0, r1, t);
    r += teeth * Math.abs(Math.sin(a * 26)) * r;
    pts.push([Math.sin(a) * r, cy - Math.cos(a) * r]);
  }
  pts.push([0.03, cy + 0.04], [-0.03, cy + 0.04]);
  return pts;
}

function leafShape(type) {
  if (type === 'maple') {
    const lobes = [[-2.15, 0.28], [-1.05, 0.44], [0, 0.52], [1.05, 0.44], [2.15, 0.28]];
    return { pts: polarOutline(lobes, [0.17, 0.2, 0.2, 0.17], 120, 0.035), veins: lobes.map(([a, r]) => [a, r * 0.92]), base: [0, 0.08], stem: 0.24 };
  }
  if (type === 'maple7') {
    const lobes = [[-2.4, 0.22], [-1.6, 0.38], [-0.8, 0.48], [0, 0.52], [0.8, 0.48], [1.6, 0.38], [2.4, 0.22]];
    return { pts: polarOutline(lobes, [0.12, 0.13, 0.14, 0.14, 0.13, 0.12], 160, 0.03, 0.04), veins: lobes.map(([a, r]) => [a, r * 0.9]), base: [0, 0.04], stem: 0.26 };
  }
  if (type === 'ginkgo') {
    const pts = [];
    const bx = 0;
    const by = 0.2;
    for (let i = 0; i <= 60; i++) {
      const a = -1.05 + (2.1 * i) / 60;
      let r = 0.56 + 0.018 * Math.sin(a * 11) + 0.008 * Math.sin(a * 37);
      r -= 0.16 * Math.max(0, 1 - Math.abs(a) / 0.09); // notch in the middle
      pts.push([bx + Math.sin(a) * r, by - Math.cos(a) * r]);
    }
    pts.push([0.04, by + 0.02], [-0.04, by + 0.02]);
    const veins = [];
    for (let i = 0; i <= 16; i++) veins.push([-1 + (2 * i) / 16, 0.5]);
    return { pts, veins, base: [bx, by], stem: 0.3, fan: true };
  }
  if (type === 'oak') {
    const left = [];
    for (let i = 0; i <= 50; i++) {
      const t = i / 50; // 0 = tip → 1 = base
      const env = Math.sin(Math.PI * Math.min(1, t * 1.08)) ** 0.8 * 0.27;
      const lobe = 0.55 + 0.45 * Math.abs(Math.sin(t * Math.PI * 4.5));
      left.push([-env * lobe, -0.5 + t * 0.92]);
    }
    const right = left.map(([x, y]) => [-x * 0.95, y]).reverse();
    const veins = [];
    for (let i = 1; i <= 4; i++) {
      const t = (i - 0.5) / 4.5;
      veins.push([-0.24, -0.5 + t * 0.92], [0.23, -0.5 + t * 0.92]);
    }
    return { pts: [...left, ...right], veins, base: [0, 0.42], stem: 0.1, pinnate: true };
  }
  // Oval with serrated edges (cherry, birch)
  const left = [];
  for (let i = 0; i <= 50; i++) {
    const t = i / 50;
    const env = Math.sin(Math.PI * t) ** 0.7 * (0.22 + 0.06 * t);
    left.push([-env * (1 + 0.035 * (i % 2)), -0.5 + t * 0.9]);
  }
  const right = left.map(([x, y]) => [-x, y]).reverse();
  const veins = [];
  for (let i = 1; i <= 6; i++) {
    const t = i / 7;
    const w = Math.sin(Math.PI * t) ** 0.7 * 0.22;
    veins.push([-w * 0.85, -0.5 + t * 0.9 - 0.06], [w * 0.85, -0.5 + t * 0.9 - 0.06]);
  }
  return { pts: [...left, ...right], veins, base: [0, 0.4], stem: 0.12, pinnate: true };
}

/* ---------- Sound: pre-synthesize several clips of "one leaf crunching" ---------- */

let crunchBufs = null;
let voices = 0;
function makeCrunches(ac) {
  const sr = ac.sampleRate;
  const out = [];
  const powerAmp = () => {
    const lo = 0.03 ** -0.1;
    return (lo + Math.random() * (1 - lo)) ** -10; // p(E) ∝ E^-1.1
  };
  for (let v = 0; v < 8; v++) {
    const dur = rand(0.13, 0.22);
    const len = Math.floor(dur * sr);
    const buf = ac.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const pulses = Math.floor(rand(12, 30));
    for (let p = 0; p < pulses; p++) {
      // Dense at the start, sparse at the end
      const t0 = Math.min(dur - 0.02, -Math.log(1 - Math.random() * 0.98) * dur * 0.22);
      const amp = powerAmp();
      const f = rand(2000, 8000);
      const r = rand(0.82, 0.95);
      const w = (TAU * f) / sr;
      const c1 = 2 * r * Math.cos(w);
      const c2 = -r * r;
      const exc = Math.floor(rand(0.0005, 0.003) * sr);
      const tail = exc + Math.floor(0.004 * sr);
      let y1 = 0;
      let y2 = 0;
      const start = Math.floor(t0 * sr);
      for (let i = 0; i < tail && start + i < len; i++) {
        const x = i < exc ? (Math.random() * 2 - 1) * (1 - i / exc) : 0;
        const y = x + c1 * y1 + c2 * y2;
        y2 = y1;
        y1 = y;
        d[start + i] += y * amp * (1 - r) * 2.2;
      }
    }
    // A little low-frequency "squash" sound underneath
    let lp = 0;
    const bl = Math.floor(0.05 * sr);
    for (let i = 0; i < bl && i < len; i++) {
      lp += ((Math.random() * 2 - 1) - lp) * 0.06;
      d[i] += lp * 0.5 * (1 - i / bl) ** 2;
    }
    // A first-order high-pass removes DC and overly low thuds; then normalize
    let px = 0;
    let py = 0;
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const y = 0.97 * (py + d[i] - px);
      px = d[i];
      py = y;
      d[i] = y;
      peak = Math.max(peak, Math.abs(y));
    }
    const k = 0.9 / (peak || 1);
    for (let i = 0; i < len; i++) d[i] *= k;
    out.push(buf);
  }
  return out;
}

function playCrunch(gain, rate) {
  const ac = audioContext();
  if (ac.state !== 'running' || voices >= 14) return;
  if (!crunchBufs || crunchBufs[0].sampleRate !== ac.sampleRate) crunchBufs = makeCrunches(ac);
  const src = ac.createBufferSource();
  src.buffer = crunchBufs[Math.floor(Math.random() * crunchBufs.length)];
  src.playbackRate.value = rate;
  const g = ac.createGain();
  g.gain.value = gain;
  src.connect(g).connect(audioOut());
  voices++;
  src.onended = () => {
    voices--;
    src.disconnect();
    g.disconnect();
  };
  src.start(ac.currentTime + Math.random() * 0.012);
}

export default {
  id: 'leaf-crunch',
  label: 'Crunchy leaves',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 40V27M22 27l-9-4 2-5-6-3 7-2-1-6 6 4 3-7 3 7 6-4-1 6 7 2-6 3 2 5z"/><path d="M33 38l3-3M38 40l1-4M30 43l4-1" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    let S = 80; // base leaf size
    let foot = 26;
    let area = null;
    let ground = null;
    let leafLayer = null;
    let leafCtx = null;
    let crumbLayer = null;
    let crumbCtx = null;
    let sprites = [];
    let shapes = {};
    let leaves = [];
    const crumbs = []; // settled crumbs (redrawn when the layout changes)
    const frags = [];
    const dust = [];
    let left = 0;
    let leavesDirty = true;
    let removeHint = null;
    let rustle = null;
    let last = null;
    let lastT = 0;
    let speed = 0;
    let glow = -1;
    let doneTimer = 0;
    let finished = false;
    let hapticAt = 0;

    const off = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w * v.dpr));
      c.height = Math.max(1, Math.ceil(h * v.dpr));
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return [c, g];
    };

    /* ---------- Leaf sprites ---------- */

    const pathOf = (g, pts, k) => {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k)));
      g.closePath();
    };

    const makeSprite = (type, ci, seed) => {
      const sh = shapes[type];
      const [base, edge, vein] = COLORS[ci];
      const k = S;
      const size = S * 1.5;
      const [c, g] = off(size, size);
      g.translate(size / 2, size / 2);
      const col = (a, m = 1, al = 1) => `rgba(${(a[0] * m) | 0},${(a[1] * m) | 0},${(a[2] * m) | 0},${al})`;
      // Shadow
      g.save();
      g.filter = 'blur(2.5px)';
      g.translate(S * 0.035, S * 0.06);
      pathOf(g, sh.pts, k);
      g.fillStyle = 'rgba(10,6,3,0.45)';
      g.fill();
      g.restore();
      // Stem
      g.beginPath();
      g.moveTo(sh.base[0] * k, sh.base[1] * k);
      g.quadraticCurveTo(sh.base[0] * k + S * 0.03, (sh.base[1] + sh.stem * 0.6) * k, sh.base[0] * k - S * 0.02, (sh.base[1] + sh.stem) * k);
      g.strokeStyle = col(edge, 0.9);
      g.lineWidth = Math.max(1.2, S * 0.022);
      g.lineCap = 'round';
      g.stroke();
      // Leaf blade
      pathOf(g, sh.pts, k);
      const rg = g.createRadialGradient(0, 0, S * 0.04, 0, 0, S * 0.58);
      rg.addColorStop(0, col(base, 1.12));
      rg.addColorStop(0.65, col(base));
      rg.addColorStop(1, col(edge, 1.05));
      g.fillStyle = rg;
      g.fill();
      g.save();
      g.clip();
      // Spots and dried edges
      for (let i = 0; i < 7; i++) {
        const x = rand(-0.4, 0.4) * S;
        const y = rand(-0.4, 0.4) * S;
        const r = rand(0.04, 0.13) * S;
        const sg = g.createRadialGradient(x, y, 0, x, y, r);
        sg.addColorStop(0, i % 3 ? `rgba(90,50,20,${rand(0.15, 0.32)})` : col(vein, 1, 0.22));
        sg.addColorStop(1, 'rgba(90,50,20,0)');
        g.fillStyle = sg;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      }
      for (let i = 0; i < 260; i++) {
        g.fillStyle = Math.random() < 0.5 ? 'rgba(60,30,10,0.12)' : 'rgba(255,230,190,0.08)';
        g.fillRect(rand(-0.6, 0.6) * S, rand(-0.6, 0.6) * S, 1.2, 1.2);
      }
      // Veins
      const [bx, by] = sh.base;
      g.lineCap = 'round';
      const veinLine = (x0, y0, x1, y1, w, cx, cy) => {
        g.beginPath();
        g.moveTo(x0 * k, y0 * k);
        if (cx != null) g.quadraticCurveTo(cx * k, cy * k, x1 * k, y1 * k);
        else g.lineTo(x1 * k, y1 * k);
        g.strokeStyle = col(edge, 0.8, 0.35);
        g.lineWidth = w + 0.8;
        g.stroke();
        g.strokeStyle = col(vein, 1, 0.75);
        g.lineWidth = w;
        g.stroke();
      };
      const vw = Math.max(0.8, S * 0.014);
      if (sh.fan) {
        for (const [a, r] of sh.veins) veinLine(bx, by, bx + Math.sin(a) * r, by - Math.cos(a) * r, vw * 0.45);
      } else if (sh.pinnate) {
        veinLine(bx, by, 0, -0.46, vw);
        for (let i = 0; i < sh.veins.length; i++) {
          const [x, y] = sh.veins[i];
          const sy = y + 0.12;
          veinLine(0, sy, x, y, vw * 0.6, x * 0.4, sy - 0.04);
        }
      } else {
        for (const [a, r] of sh.veins) {
          const x = bx + Math.sin(a) * r;
          const y = by - Math.cos(a) * r;
          veinLine(bx, by, x, y, a === 0 ? vw : vw * 0.8);
          // Thin side veins
          for (const t of [0.35, 0.6]) {
            const mx = bx + (x - bx) * t;
            const my = by + (y - by) * t;
            for (const sgn of [-1, 1]) {
              const aa = a + sgn * 0.7;
              veinLine(mx, my, mx + Math.sin(aa) * r * 0.25, my - Math.cos(aa) * r * 0.25, vw * 0.4);
            }
          }
        }
      }
      // Curl shading: one side light, the other dark
      const lg = g.createLinearGradient(-S * 0.5, -S * 0.5, S * 0.5, S * 0.5);
      lg.addColorStop(0, 'rgba(255,240,210,0.16)');
      lg.addColorStop(0.5, 'rgba(255,240,210,0)');
      lg.addColorStop(1, 'rgba(20,10,0,0.22)');
      g.fillStyle = lg;
      g.fillRect(-S, -S, S * 2, S * 2);
      g.restore();
      pathOf(g, sh.pts, k);
      g.strokeStyle = col(edge, 0.75, 0.7);
      g.lineWidth = 0.8;
      g.stroke();
      // Crushed crumbs look darker and drier
      const [dc, dg] = off(size, size);
      dg.setTransform(1, 0, 0, 1, 0, 0);
      dg.filter = 'brightness(0.8) saturate(0.85)';
      dg.drawImage(c, 0, 0);
      return { c, dark: dc, size, type, pts: sh.pts, hit: sh.pts.filter((_, i) => i % 4 === 0) };
    };

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      area = { x: 10, y: TOP + 4, w: v.w - 20, h: v.h - TOP - 4 - 10 - ins.bottom };
      const newS = clamp(Math.min(area.w, area.h) * 0.27, 66, 124);
      const rebuild = Math.abs(newS - S) > 1 || !sprites.length;
      S = newS;
      foot = clamp(S * 0.32, 20, 34);
      if (rebuild) {
        for (const t of TYPES) shapes[t] = leafShape(t);
        sprites = [];
        for (const t of TYPES) for (const ci of TYPE_COLORS[t]) sprites.push(makeSprite(t, ci));
      }
      if (!leaves.length) placeLeaves();
      for (const l of leaves) {
        l.x = area.x + l.u * area.w;
        l.y = area.y + l.v * area.h;
      }
      renderGround();
      [leafLayer, leafCtx] = off(v.w, v.h);
      [crumbLayer, crumbCtx] = off(v.w, v.h);
      for (const c of crumbs) bakeCrumb(c);
      leavesDirty = true;
      if (removeHint) showHint();
    };

    const placeLeaves = () => {
      const count = Math.round(clamp((area.w * area.h * 1.6) / (S * S * 0.42), 26, 108));
      const list = [];
      for (let i = 0; i < count; i++) {
        // Simple farthest-point sampling for a more even spread
        let best = null;
        let bd = -1;
        for (let k = 0; k < 8; k++) {
          const u = rand(0.02, 0.98);
          const vv = rand(0.02, 0.97);
          let d = Infinity;
          for (const l of list) d = Math.min(d, ((l.u - u) * area.w) ** 2 + ((l.v - vv) * area.h) ** 2);
          if (d > bd) {
            bd = d;
            best = [u, vv];
          }
        }
        const sp = sprites[Math.floor(Math.random() * sprites.length)];
        list.push({
          u: best[0],
          v: best[1],
          x: 0,
          y: 0,
          sp,
          rot: rand(0, TAU),
          sc: rand(0.75, 1.15) * (sp.type === 'ginkgo' ? 0.8 : 1),
          flip: Math.random() < 0.5 ? -1 : 1,
          crushed: false,
        });
      }
      leaves = list;
      left = list.length;
    };

    const renderGround = () => {
      const [c, g] = off(v.w, v.h);
      g.fillStyle = '#2a231c';
      g.fillRect(0, 0, v.w, v.h);
      // Soil grain (drawn at low res, then scaled up)
      const sw = Math.ceil(v.w / 3);
      const shh = Math.ceil(v.h / 3);
      const sm = document.createElement('canvas');
      sm.width = sw;
      sm.height = shh;
      const sg = sm.getContext('2d');
      const img = sg.createImageData(sw, shh);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = Math.random();
        const m = 0.8 + n * 0.4;
        img.data[i] = 44 * m;
        img.data[i + 1] = 36 * m;
        img.data[i + 2] = 28 * m;
        img.data[i + 3] = 255;
      }
      sg.putImageData(img, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(sm, 0, 0, v.w, v.h);
      // Pebbles and moss
      for (let i = 0; i < (v.w * v.h) / 2200; i++) {
        const x = rand(0, v.w);
        const y = rand(0, v.h);
        const r = rand(1, 3.4);
        g.beginPath();
        g.ellipse(x, y, r, r * rand(0.6, 0.9), rand(0, 3), 0, TAU);
        const moss = Math.random() < 0.2;
        g.fillStyle = moss ? `rgba(84,96,52,${rand(0.3, 0.55)})` : `rgba(${rand(80, 120) | 0},${rand(70, 100) | 0},${rand(60, 84) | 0},0.7)`;
        g.fill();
        if (!moss) {
          g.beginPath();
          g.arc(x - r * 0.3, y - r * 0.3, r * 0.35, 0, TAU);
          g.fillStyle = 'rgba(255,240,220,0.12)';
          g.fill();
        }
      }
      // Vignette and a slanted beam of warm light
      const lg = g.createRadialGradient(v.w * 0.35, v.h * 0.3, 0, v.w * 0.35, v.h * 0.3, Math.max(v.w, v.h) * 0.9);
      lg.addColorStop(0, 'rgba(255,200,140,0.08)');
      lg.addColorStop(0.6, 'rgba(0,0,0,0)');
      lg.addColorStop(1, 'rgba(0,0,0,0.4)');
      g.fillStyle = lg;
      g.fillRect(0, 0, v.w, v.h);
      ground = c;
    };

    const renderLeaves = () => {
      leafCtx.clearRect(0, 0, v.w, v.h);
      for (const l of leaves) {
        if (l.crushed) continue;
        leafCtx.save();
        leafCtx.translate(l.x, l.y);
        leafCtx.rotate(l.rot);
        leafCtx.scale(l.sc * l.flip, l.sc);
        leafCtx.drawImage(l.sp.c, -l.sp.size / 2, -l.sp.size / 2, l.sp.size, l.sp.size);
        leafCtx.restore();
      }
      leavesDirty = false;
    };

    const showHint = () => {
      removeHint?.();
      const y = area.y + area.h * 0.5;
      removeHint = api.hint({ x: area.x + area.w * 0.2, y, toX: area.x + area.w * 0.8, toY: y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Breaking ---------- */

    const inside = (pts, x, y) => {
      let c = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };

    // Jagged cracks: split each edge into three segments and jitter them randomly to either side
    const jag = (poly) => {
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        out.push(a);
        if (len < S * 0.06) continue;
        for (const t of [0.33, 0.66]) {
          const j = rand(-0.12, 0.12) * len;
          out.push([a[0] + dx * t - (dy / len) * j, a[1] + dy * t + (dx / len) * j]);
        }
      }
      return out;
    };

    const pieceShapes = (sp) => {
      // Cracks radiate from near the leaf center: each wedge splits into inner, middle, and outer rings, and the outer ring splits in half again
      const k = Math.floor(rand(7, 10));
      const cx = rand(-0.08, 0.08) * S;
      const cy = rand(-0.08, 0.08) * S;
      const angs = [];
      for (let i = 0; i < k; i++) angs.push(((i + rand(-0.3, 0.3)) / k) * TAU);
      const r1 = angs.map(() => rand(0.1, 0.2) * S);
      const r2 = angs.map(() => rand(0.28, 0.42) * S);
      const R = S * 0.85;
      const P = (a, r) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      const out = [];
      for (let i = 0; i < k; i++) {
        const j = (i + 1) % k;
        const a0 = angs[i];
        const a1 = angs[j] + (j === 0 ? TAU : 0);
        const am = (a0 + a1) / 2 + rand(-0.12, 0.12);
        const rm = (r2[i] + r2[j]) / 2;
        out.push([[cx, cy], P(a0, r1[i]), P(a1, r1[j])]);
        out.push([P(a0, r1[i]), P(a0, r2[i]), P(am, rm), P(a1, r2[j]), P(a1, r1[j])]);
        out.push([P(a0, r2[i]), P(a0, R), P(am, R), P(am, rm)]);
        out.push([P(am, rm), P(am, R), P(a1, R), P(a1, r2[j])]);
      }
      // Skip empty pieces that fall completely outside the leaf
      const unit = sp.pts;
      return out
        .filter((poly) => {
          let mx = 0;
          let my = 0;
          for (const [x, y] of poly) {
            mx += x / poly.length;
            my += y / poly.length;
          }
          if (inside(unit, mx / S, my / S)) return true;
          return poly.some(([x, y]) => inside(unit, (x * 0.8 + mx * 0.2) / S, (y * 0.8 + my * 0.2) / S));
        })
        .map(jag);
    };

    const crush = (l, vx, vy) => {
      l.crushed = true;
      left--;
      leavesDirty = true;
      const cos = Math.cos(l.rot);
      const sin = Math.sin(l.rot);
      for (const poly of pieceShapes(l.sp)) {
        let mx = 0;
        let my = 0;
        for (const [x, y] of poly) {
          mx += x / poly.length;
          my += y / poly.length;
        }
        // Fragment center in world coordinates
        const lx = mx * l.sc * l.flip;
        const ly = my * l.sc;
        const wx = l.x + lx * cos - ly * sin;
        const wy = l.y + lx * sin + ly * cos;
        const dx = wx - l.x;
        const dy = wy - l.y;
        const dl = Math.hypot(dx, dy) || 1;
        const sp = reducedMotion ? rand(5, 20) : rand(15, 85);
        frags.push({
          l,
          poly: poly.map(([x, y]) => [x - mx, y - my]),
          ox: mx,
          oy: my,
          x: wx,
          y: wy,
          z: 0,
          vx: (dx / dl) * sp + clamp(vx, -900, 900) * 0.1 + rand(-15, 15),
          vy: (dy / dl) * sp + clamp(vy, -900, 900) * 0.1 + rand(-15, 15),
          vz: reducedMotion ? rand(20, 50) : rand(80, 230),
          rot: l.rot,
          vr: rand(-7, 7),
          sc: l.sc,
        });
      }
      if (!reducedMotion) {
        for (let i = 0; i < 10; i++) {
          const a = rand(0, TAU);
          const sp = rand(30, 140);
          const [r, g, b] = COLORS[Math.floor(rand(0, COLORS.length))][0];
          dust.push({ x: l.x + rand(-0.2, 0.2) * S, y: l.y + rand(-0.2, 0.2) * S, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, z: 0, vz: rand(100, 300), s: rand(1, 2.6), c: `rgb(${(r * 0.8) | 0},${(g * 0.8) | 0},${(b * 0.8) | 0})` });
        }
      }
      playCrunch(clamp(0.35 + l.sc * 0.4 + speed / 4000, 0.3, 0.95), rand(0.85, 1.2) / Math.sqrt(l.sc));
      const now = performance.now();
      if (now - hapticAt > 45) {
        hapticAt = now;
        api.haptic(6);
      }
      if (left === 0 && !finished) {
        finished = true;
        glow = 0;
        rustle?.set(0);
        doneTimer = setTimeout(() => api.done(), 700);
      }
    };

    const leafHit = (l, x0, y0, x1, y1, r) => {
      // Distance between the fingertip's swipe segment and the leaf outline (sample points)
      const rad = S * 0.5 * l.sc;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len2 = dx * dx + dy * dy || 1;
      const t = clamp(((l.x - x0) * dx + (l.y - y0) * dy) / len2, 0, 1);
      const px = x0 + dx * t;
      const py = y0 + dy * t;
      const dc = Math.hypot(l.x - px, l.y - py);
      if (dc > rad + r) return false;
      if (dc < rad * 0.4 + r) return true;
      const cos = Math.cos(-l.rot);
      const sin = Math.sin(-l.rot);
      const lx = ((px - l.x) * cos - (py - l.y) * sin) / (l.sc * l.flip);
      const ly = ((px - l.x) * sin + (py - l.y) * cos) / l.sc;
      const rr = (r / l.sc) ** 2;
      for (const [hx, hy] of l.sp.hit) {
        if ((hx * S - lx) ** 2 + (hy * S - ly) ** 2 < rr) return true;
      }
      return false;
    };

    const stomp = (x0, y0, x1, y1, r, vx, vy) => {
      for (let i = leaves.length - 1; i >= 0; i--) {
        const l = leaves[i];
        if (!l.crushed && leafHit(l, x0, y0, x1, y1, r)) crush(l, vx, vy);
      }
    };

    /* ---------- Settled crumbs: bake into the crumb layer ---------- */

    const drawFrag = (g, f, x, y, z, alpha, img = f.l.sp.c) => {
      const s = f.sc * (1 + z / 500);
      g.save();
      g.translate(x, y);
      g.rotate(f.rot);
      g.scale(s * f.l.flip, s);
      g.beginPath();
      f.poly.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.closePath();
      g.clip();
      g.globalAlpha = alpha;
      g.drawImage(img, -f.l.sp.size / 2 - f.ox, -f.l.sp.size / 2 - f.oy, f.l.sp.size, f.l.sp.size);
      g.restore();
    };

    const bakeCrumb = (c) => {
      const f = c.f;
      const x = area.x + c.u * area.w;
      const y = area.y + c.v * area.h;
      drawFrag(crumbCtx, f, x, y, 0, 0.97, f.l.sp.dark);
    };

    /* ---------- Interaction ---------- */

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        last = p;
        lastT = performance.now();
        speed = 0;
        if (!rustle) rustle = api.sfx.hiss({ type: 'bandpass', freq: 3200, q: 0.7 });
        stomp(p.x, p.y, p.x, p.y, foot * 1.2, 0, 0);
      },
      move(p, held) {
        if (!held || !last) return;
        const now = performance.now();
        const dt = Math.max(1, now - lastT) / 1000;
        const dx = p.x - last.x;
        const dy = p.y - last.y;
        speed = lerp(speed, Math.hypot(dx, dy) / dt, 0.3);
        stomp(last.x, last.y, p.x, p.y, foot, dx / dt, dy / dt);
        last = p;
        lastT = now;
      },
      up() {
        last = null;
        speed = 0;
      },
    });

    /* ---------- Loop ---------- */

    let idle = 0;
    const stopLoop = loop((dt) => {
      // Rustle when dragging across the ground
      if (rustle) {
        const lv = last ? clamp(speed / 1600, 0, 1) : 0;
        rustle.set(lv > 0.02 && !finished ? 0.03 + 0.12 * Math.sqrt(lv) : 0, 2600 + 2400 * lv);
        if (!last) speed *= 0.8;
      }
      for (let i = frags.length - 1; i >= 0; i--) {
        const f = frags[i];
        f.vz -= GRAV * dt;
        f.z += f.vz * dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.rot += f.vr * dt;
        if (f.z <= 0) {
          f.z = 0;
          if (f.vz < -90) {
            f.vz *= -0.25;
            f.vx *= 0.45;
            f.vy *= 0.45;
            f.vr *= 0.5;
          } else {
            const c = { f, u: (f.x - area.x) / area.w, v: (f.y - area.y) / area.h };
            crumbs.push(c);
            bakeCrumb(c);
            frags.splice(i, 1);
          }
        }
      }
      for (let i = dust.length - 1; i >= 0; i--) {
        const d = dust[i];
        d.vz -= GRAV * dt;
        d.z += d.vz * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (d.z < 0) dust.splice(i, 1);
      }
      if (glow >= 0) glow += dt / 1.1;
      const busy = frags.length || dust.length || leavesDirty || (glow >= 0 && glow < 1.2);
      if (!busy) {
        idle += dt;
        if (idle > 0.2) return;
      } else idle = 0;
      if (leavesDirty) renderLeaves();
      ctx.drawImage(ground, 0, 0, v.w, v.h);
      ctx.drawImage(crumbLayer, 0, 0, v.w, v.h);
      ctx.drawImage(leafLayer, 0, 0, v.w, v.h);
      for (const f of frags) {
        if (f.z > 1) {
          // Shadow
          ctx.save();
          ctx.translate(f.x + f.z * 0.12, f.y + f.z * 0.2);
          ctx.beginPath();
          ctx.arc(0, 0, S * 0.08 * f.sc, 0, TAU);
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          ctx.fill();
          ctx.restore();
        }
        drawFrag(ctx, f, f.x, f.y - f.z * 0.15, f.z, 1);
      }
      for (const d of dust) {
        ctx.fillStyle = d.c;
        ctx.fillRect(d.x - d.s / 2, d.y - d.z * 0.15 - d.s / 2, d.s, d.s);
      }
      if (glow >= 0 && glow <= 1 && !reducedMotion) {
        const a = Math.sin(Math.PI * glow) * 0.12;
        const g = ctx.createRadialGradient(v.w / 2, v.h / 2, 0, v.w / 2, v.h / 2, Math.max(v.w, v.h) * 0.7);
        g.addColorStop(0, `rgba(255,214,150,${a.toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,214,150,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, v.w, v.h);
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      rustle?.stop();
      v.destroy();
    };
  },
};
