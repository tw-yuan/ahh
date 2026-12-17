import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Molten metal pour: press and drag to tilt the crucible. White-hot metal flows into the molds below, smoking and sizzling.
// A full mold slowly turns from orange to silver, then opens by itself to show a shiny metal part. Done when all three parts are out of their molds.

const TOP = 76;
const TAU = Math.PI * 2;
const G = 36; // Grid size of a mold cavity
const FILL_TIME = 3.2; // Seconds to fill one mold at full pour
const T0 = 0.5; // Tilt angle where pouring starts

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Temperature → color: white-hot, yellow, orange, red, dark red, silver-gray
const HEAT = [
  [0, [150, 154, 160]],
  [0.1, [118, 104, 100]],
  [0.2, [132, 46, 24]],
  [0.36, [206, 70, 22]],
  [0.55, [255, 132, 34]],
  [0.75, [255, 200, 86]],
  [1, [255, 246, 216]],
];
const heatColor = (t) => {
  t = clamp(t, 0, 1);
  for (let i = 1; i < HEAT.length; i++) {
    if (t <= HEAT[i][0]) {
      const [a, ca] = HEAT[i - 1];
      const [b, cb] = HEAT[i];
      const k = (t - a) / (b - a);
      return [lerp(ca[0], cb[0], k), lerp(ca[1], cb[1], k), lerp(ca[2], cb[2], k)];
    }
  }
  return HEAT[HEAT.length - 1][1];
};
const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

// Cavity shapes: paths inside the unit square (-0.5–0.5)
const SHAPES = {
  star(p) {
    for (let i = 0; i <= 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? 0.21 : 0.49;
      if (i) p.lineTo(Math.cos(a) * r, Math.sin(a) * r + 0.03); else p.moveTo(Math.cos(a) * r, Math.sin(a) * r + 0.03);
    }
    p.closePath();
  },
  fish(p) {
    p.moveTo(-0.46, 0);
    p.bezierCurveTo(-0.36, -0.3, 0.06, -0.32, 0.2, -0.05);
    p.lineTo(0.46, -0.26);
    p.quadraticCurveTo(0.36, 0, 0.46, 0.26);
    p.lineTo(0.2, 0.05);
    p.bezierCurveTo(0.06, 0.32, -0.36, 0.3, -0.46, 0);
    p.closePath();
  },
  gear(p) {
    const n = 8;
    for (let i = 0; i < n * 4; i++) {
      const a = (i / (n * 4)) * TAU;
      const r = i % 4 < 2 ? 0.48 : 0.37;
      if (i) p.lineTo(Math.cos(a) * r, Math.sin(a) * r); else p.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    p.closePath();
    p.moveTo(0.13, 0);
    p.arc(0, 0, 0.13, 0, TAU, true);
  },
  ingot(p) {
    p.roundRect(-0.46, -0.3, 0.92, 0.6, 0.08);
  },
  leaf(p) {
    p.moveTo(-0.46, 0.04);
    p.lineTo(-0.36, 0.02);
    p.bezierCurveTo(-0.2, -0.36, 0.3, -0.34, 0.47, -0.02);
    p.bezierCurveTo(0.3, 0.32, -0.2, 0.32, -0.36, 0.05);
    p.closePath();
  },
};

function whiteBuffer(ac) {
  const b = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function sprite(size, c, stops) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, a]) => gr.addColorStop(o, `rgba(${c[0]},${c[1]},${c[2]},${a})`));
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return cv;
}

export default {
  id: 'molten-pour',
  label: 'Molten metal',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 9l15 4-3 12-13-4z"/><path d="M22 18c2 4 3 9 3 15" opacity=".6"/><path d="M8 37h32v6H8z"/><path d="M20 37l5-4 5 4" opacity=".5"/></svg>`,

  mount(stage, api) {
    const bottomPad = 20 + safeInsets().bottom;
    const bg = makeCanvas(stage); // Background, workbench, overhead rail
    const v = makeCanvas(stage); // Everything else; receives pointer events
    const { ctx } = v;
    const steamSp = sprite(64, [232, 228, 222], [[0, 0.55], [0.5, 0.2], [1, 0]]);
    const glowSp = sprite(64, [255, 150, 60], [[0, 0.8], [0.4, 0.3], [1, 0]]);

    /* ---------- Molds ---------- */
    const kinds = shuffle(Object.keys(SHAPES)).slice(0, 3);
    const molds = kinds.map((k, n) => {
      const unit = new Path2D();
      SHAPES[k](unit);
      // Draw the shape onto a small G×G canvas and measure the cavity cells
      const cv = document.createElement('canvas');
      cv.width = cv.height = G;
      const g = cv.getContext('2d');
      g.setTransform(G * 0.92, 0, 0, G * 0.92, G / 2, G / 2);
      g.fill(unit, 'evenodd');
      const a = g.getImageData(0, 0, G, G).data;
      const mask = new Uint8Array(G * G);
      const list = [];
      for (let i = 0; i < G * G; i++) if (a[i * 4 + 3] > 110) { mask[i] = 1; list.push(i); }
      // Neighbor count for each cell (edges cool faster)
      const edge = new Float32Array(G * G);
      for (const i of list) {
        const x = i % G;
        const y = (i - x) / G;
        let nb = 0;
        if (x > 0 && mask[i - 1]) nb++;
        if (x < G - 1 && mask[i + 1]) nb++;
        if (y > 0 && mask[i - G]) nb++;
        if (y < G - 1 && mask[i + G]) nb++;
        edge[i] = (4 - nb) / 4;
      }
      // Where the metal lands: the cavity cell closest to the center line in each column
      const entry = new Int32Array(G);
      for (let x = 0; x < G; x++) {
        let best = -1;
        let bd = Infinity;
        for (const i of list) {
          const cx = i % G;
          const cy = (i - cx) / G;
          const d = (cx - x) ** 2 * 1.5 + (cy - G / 2) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        entry[x] = best;
      }
      const img = document.createElement('canvas');
      img.width = img.height = G;
      const ictx = img.getContext('2d');
      return {
        kind: k, n, unit, mask, list: Int32Array.from(list), edge, entry,
        amt: new Float32Array(G * G), heat: new Float32Array(G * G), dA: new Float32Array(G * G), dH: new Float32Array(G * G),
        img, ictx, data: ictx.createImageData(G, G),
        cap: list.length, total: 0, state: 'empty', t: 0, hot: 0, avgT: 0, dirty: true, rings: false,
        x: 0, y: 0, path: null, eye: k === 'fish',
      };
    });

    /* ---------- Layout ---------- */
    const stream = []; // Molten metal falling in segments
    const puddles = [];
    const drops = [];
    const steams = [];
    let S = 100;
    let yr = 0; // Overhead rail
    let py = 0; // Crucible pivot y
    let ym = 0; // Center of the mold's top surface
    let face = 0;
    let mw = 0;
    let mh = 0;
    let cw = 0;
    let ch = 0;
    let xmin = 0;
    let xmax = 0;
    let floorY = 0;

    const cavity = (m) => {
      const p = new Path2D();
      p.addPath(m.unit, new DOMMatrix([mw * 0.92 * 0.86, 0, 0, mh * 0.92 * 0.86, m.x, m.y]));
      return p;
    };

    let lastS = 0;
    let lastYm = 0;
    let lastW = 0;
    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - bottomPad;
      S = clamp(Math.min(aw / 3.4, ah / 2.9), 70, 200);
      const C = clamp(ah / (S * 4.4), 1, 1.5); // Portrait screens have more room, so the crucible is drawn larger
      mw = S;
      mh = S * 0.8;
      face = S * 0.17;
      cw = S * 0.66 * C;
      ch = S * 0.7 * C;
      const rod = ch * 0.42 + S * 0.16;
      const front = S * 0.32; // Space in front of the molds for overflowing metal
      const L = clamp(ah - (rod + ch * 0.58 + mh + face + front + S * 0.1), S * 0.55, S * 2.6);
      const total = rod + ch * 0.58 + L + mh + face + front;
      yr = Math.max(TOP - 8, TOP + (ah - total) * 0.4);
      py = yr + rod;
      ym = py + ch * 0.58 + L + mh / 2;
      floorY = ym + face;
      // On rotation: metal on the bench scales and moves along with the molds
      if (lastS) {
        const k = S / lastS;
        for (const p of puddles) {
          p.x = v.w / 2 + (p.x - lastW / 2) * k;
          p.y = ym + (p.y - lastYm) * k;
          p.r *= k;
        }
        stream.length = 0;
        drops.length = 0;
        steams.length = 0;
      }
      lastS = S;
      lastYm = ym;
      lastW = v.w;
      const gap = S * 0.16;
      molds.forEach((m, i) => {
        m.x = v.w / 2 + (i - 1) * (S + gap);
        m.y = ym;
        m.path = cavity(m);
        m.dirty = true;
      });
      xmin = Math.max(16 + cw * 0.6, molds[0].x - S * 1.1);
      xmax = Math.min(v.w - 16 - cw * 0.7, molds[2].x + S * 0.3);
      if (!crucible.init) {
        crucible.init = true;
        crucible.x = crucible.tx = clamp(molds[0].x - S * 0.75, xmin, xmax);
      } else crucible.x = crucible.tx = clamp(crucible.x, xmin, xmax);
      drawBg();
      if (!touched) {
        removeHint?.();
        removeHint = api.hint({ x: crucible.x, y: py, toX: molds[0].x - S * 0.15, toY: py + S * 0.45 });
      }
    };

    const drawBg = () => {
      const g = bg.ctx;
      const W = bg.w;
      const H = bg.h;
      bg.clear();
      // Dim foundry
      const wall = g.createLinearGradient(0, 0, 0, H);
      wall.addColorStop(0, '#191715');
      wall.addColorStop(1, '#100f0e');
      g.fillStyle = wall;
      g.fillRect(0, 0, W, H);
      // Workbench: a dark steel plate with the molds on top
      const top = ym - mh * 0.5 - S * 0.28;
      const bot = ym + mh * 0.5 + face + S * 0.32;
      const plate = g.createLinearGradient(0, top, 0, bot);
      plate.addColorStop(0, '#24211e');
      plate.addColorStop(1, '#2e2a26');
      g.fillStyle = plate;
      g.fillRect(0, top, W, bot - top);
      g.fillStyle = 'rgba(255,236,210,0.05)';
      g.fillRect(0, top, W, 1);
      const edge = g.createLinearGradient(0, bot, 0, bot + S * 0.12);
      edge.addColorStop(0, '#1b1917');
      edge.addColorStop(1, '#121110');
      g.fillStyle = edge;
      g.fillRect(0, bot, W, S * 0.12);
      g.fillStyle = 'rgba(255,236,210,0.07)';
      g.fillRect(0, bot, W, 1);
      // Scratches on the steel plate
      g.strokeStyle = 'rgba(255,240,220,0.025)';
      g.lineWidth = 1;
      for (let i = 0; i < 40; i++) {
        const x = (i * 97.3) % W;
        const y = top + ((i * 53.7) % (bot - top));
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + 20 + (i % 7) * 9, y + ((i % 3) - 1) * 2);
        g.stroke();
      }
      // Overhead rail
      const bh = Math.max(6, S * 0.07);
      const rail = g.createLinearGradient(0, yr - bh, 0, yr);
      rail.addColorStop(0, '#4a4640');
      rail.addColorStop(1, '#26231f');
      g.fillStyle = rail;
      g.fillRect(0, yr - bh, W, bh);
      g.fillStyle = 'rgba(255,240,220,0.12)';
      g.fillRect(0, yr - bh, W, 1);
    };

    /* ---------- Crucible ---------- */
    const crucible = { x: 0, tx: 0, vx: 0, th: 0, tth: 0, vth: 0, init: false };
    const rot = (x, y, a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    const lipLocal = () => [cw * 0.5 + S * 0.05, -ch * 0.42 - S * 0.02];
    const lipWorld = (x = crucible.x, th = crucible.th) => {
      const [lx, ly] = rot(...lipLocal(), th);
      return [x + lx, py + ly];
    };

    const bodyPath = () => {
      const p = new Path2D();
      const t = -ch * 0.42;
      const b = ch * 0.58;
      const tw = cw / 2;
      const bw = cw * 0.39;
      p.moveTo(-tw, t);
      p.lineTo(tw, t);
      p.quadraticCurveTo(tw + S * 0.02, t + ch * 0.1, tw - S * 0.02, t + ch * 0.25);
      p.lineTo(bw, b - S * 0.08);
      p.quadraticCurveTo(bw, b, bw - S * 0.08, b);
      p.lineTo(-bw + S * 0.08, b);
      p.quadraticCurveTo(-bw, b, -bw, b - S * 0.08);
      p.lineTo(-tw + S * 0.02, t + ch * 0.25);
      p.quadraticCurveTo(-tw - S * 0.02, t + ch * 0.1, -tw, t);
      p.closePath();
      return p;
    };

    const drawCrucible = (time, flow) => {
      const { x, th } = crucible;
      const tw = cw / 2;
      const t = -ch * 0.42;
      // Hanger: trolley + vertical rod
      ctx.fillStyle = '#35312c';
      ctx.fillRect(x - S * 0.14, yr - S * 0.02, S * 0.28, S * 0.1);
      ctx.fillStyle = 'rgba(255,240,220,0.1)';
      ctx.fillRect(x - S * 0.14, yr - S * 0.02, S * 0.28, 1);
      ctx.fillStyle = '#1a1815';
      for (const k of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + k * S * 0.08, yr - S * 0.03, S * 0.035, 0, TAU);
        ctx.fill();
      }
      const rodG = ctx.createLinearGradient(x - S * 0.03, 0, x + S * 0.03, 0);
      rodG.addColorStop(0, '#5a554e');
      rodG.addColorStop(1, '#2a2724');
      ctx.fillStyle = rodG;
      ctx.fillRect(x - S * 0.025, yr + S * 0.06, S * 0.05, py - yr - S * 0.06);

      ctx.save();
      ctx.translate(x, py);
      ctx.rotate(th);
      const body = bodyPath();
      // Fresh from the furnace: the bottom of the crucible still glows red
      const bgr = ctx.createLinearGradient(0, t, 0, ch * 0.58);
      bgr.addColorStop(0, '#46403c');
      bgr.addColorStop(0.5, '#2e2926');
      bgr.addColorStop(0.85, '#3a2219');
      bgr.addColorStop(1, '#6e2c12');
      ctx.fillStyle = bgr;
      ctx.fill(body);
      const side = ctx.createLinearGradient(-tw, 0, tw, 0);
      side.addColorStop(0, 'rgba(0,0,0,0.45)');
      side.addColorStop(0.35, 'rgba(255,220,180,0.06)');
      side.addColorStop(0.6, 'rgba(0,0,0,0)');
      side.addColorStop(1, 'rgba(0,0,0,0.5)');
      ctx.fillStyle = side;
      ctx.fill(body);
      ctx.globalCompositeOperation = 'lighter';
      const hot = ctx.createRadialGradient(0, ch * 0.66, 0, 0, ch * 0.66, ch * 0.5);
      hot.addColorStop(0, `rgba(255,96,30,${0.34 + 0.05 * Math.sin(time * 3)})`);
      hot.addColorStop(1, 'rgba(255,96,30,0)');
      ctx.fillStyle = hot;
      ctx.fill(body);
      ctx.globalCompositeOperation = 'source-over';
      // Iron bands and pivot bolts
      ctx.fillStyle = '#2c2925';
      ctx.fillRect(-tw * 0.93, -S * 0.04, tw * 1.86, S * 0.08);
      ctx.fillStyle = 'rgba(255,240,220,0.12)';
      ctx.fillRect(-tw * 0.93, -S * 0.04, tw * 1.86, 1);
      ctx.beginPath();
      ctx.arc(0, 0, S * 0.045, 0, TAU);
      ctx.fillStyle = '#6a645b';
      ctx.fill();
      ctx.strokeStyle = '#1c1a17';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // Crucible mouth: glowing surface of molten metal
      const ry = Math.max(3, cw * 0.13);
      ctx.beginPath();
      ctx.ellipse(0, t, tw, ry, 0, 0, TAU);
      ctx.fillStyle = '#2a2420';
      ctx.fill();
      ctx.lineWidth = Math.max(2, S * 0.03);
      ctx.strokeStyle = '#5c5550';
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, t + 1, tw * 0.86, ry * 0.72, 0, 0, TAU);
      const melt = ctx.createRadialGradient(-tw * 0.2, t, 0, 0, t, tw * 0.9);
      melt.addColorStop(0, '#fff8de');
      melt.addColorStop(0.5, '#ffd27a');
      melt.addColorStop(1, '#ff8a2a');
      ctx.fillStyle = melt;
      ctx.fill();
      // Bright streaks on the metal surface
      ctx.strokeStyle = 'rgba(255,255,240,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(-tw * 0.1 + Math.sin(time * 1.3) * tw * 0.08, t + 1, tw * 0.45, ry * 0.3, 0, Math.PI * 1.1, Math.PI * 1.8);
      ctx.stroke();
      // Spout
      const [lx, ly] = lipLocal();
      ctx.beginPath();
      ctx.moveTo(tw - S * 0.05, t - ry * 0.6);
      ctx.quadraticCurveTo(lx + S * 0.01, ly - S * 0.01, lx, ly + S * 0.025);
      ctx.lineTo(tw - S * 0.03, t + ry * 0.7);
      ctx.closePath();
      ctx.fillStyle = '#3e3530';
      ctx.fill();
      ctx.restore();
      // Heat glow above the crucible mouth
      ctx.globalCompositeOperation = 'lighter';
      const [ox, oy] = rot(0, t, th);
      const gr = ch * (0.9 + flow * 0.4);
      ctx.globalAlpha = 0.35 + 0.15 * flow;
      ctx.drawImage(glowSp, x + ox - gr, py + oy - gr, gr * 2, gr * 2);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    };

    /* ---------- Molten metal ---------- */
    let seg = 0;
    let wasFlow = false;
    let impactFlow = 0; // Amount landing in a mold or on the floor this frame
    let impactX = 0;
    let impactY = 0;

    const moldAt = (x) => molds.find((m) => Math.abs(x - m.x) < mw / 2);

    const splash = (x, y, k, hot = 1) => {
      for (let i = 0; i < k; i++) {
        const a = -Math.PI / 2 + rand(-1.2, 1.2);
        const sp = rand(60, 220) * (S / 100);
        drops.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0, life: rand(0.25, 0.6), floor: y + rand(0, S * 0.08), T: hot });
      }
      while (drops.length > 90) drops.shift();
    };

    const addPuddle = (x, y, vol) => {
      let p = puddles.find((q) => Math.abs(q.x - x) < q.r * 0.9 && Math.abs(q.y - y) < S * 0.12);
      // If the puddle is too big, spill a new one beside it
      if (p && p.r >= S * 0.26) {
        x = p.x + (x >= p.x ? 1 : -1) * p.r * 1.3;
        y += rand(-2, 4);
        p = puddles.find((q) => Math.abs(q.x - x) < q.r * 0.9 && Math.abs(q.y - y) < S * 0.12);
      }
      if (!p) {
        if (puddles.length > 24) puddles.shift();
        p = { x, y, vol: 0, heat: 0, r: 0, seed: rand(0, TAU) };
        puddles.push(p);
      }
      p.heat = (p.heat * p.vol + vol) / (p.vol + vol);
      p.vol += vol;
      p.r = Math.min(S * 0.26, Math.sqrt(p.vol) * S * 0.4);
    };

    const deposit = (m, x, q) => {
      const col = clamp(Math.round(((x - m.x) / (mw * 0.92 * 0.86)) * G * 0.92 + G / 2), 0, G - 1);
      const i = m.entry[col];
      const add = q * m.cap;
      m.amt[i] += add;
      m.heat[i] += add;
      m.total += add;
      if (m.state === 'empty') m.state = 'fill';
      m.dirty = true;
    };

    // Molten metal spreads in the cavity: a cell must be half full before it flows sideways, so a visible front pushes outward
    const spread = (m, iters) => {
      const { amt, heat, dA, dH, list, mask } = m;
      for (let k = 0; k < iters; k++) {
        dA.fill(0);
        dH.fill(0);
        for (let n = 0; n < list.length; n++) {
          const i = list[n];
          const a = amt[i];
          if (a <= 0.45) continue;
          const T = heat[i] / a;
          const x = i % G;
          const out = (j) => {
            const d = a - amt[j];
            if (d <= 0.01) return;
            const f = d * 0.22;
            dA[i] -= f;
            dA[j] += f;
            dH[i] -= f * T;
            dH[j] += f * T;
          };
          if (x > 0 && mask[i - 1]) out(i - 1);
          if (x < G - 1 && mask[i + 1]) out(i + 1);
          if (i >= G && mask[i - G]) out(i - G);
          if (i < G * (G - 1) && mask[i + G]) out(i + G);
        }
        for (let n = 0; n < list.length; n++) {
          const i = list[n];
          amt[i] += dA[i];
          heat[i] += dH[i];
        }
      }
    };

    const coolMold = (m, dt) => {
      const { amt, heat, list, edge } = m;
      const k = m.state === 'cool' ? 0.95 : 0.1;
      let hs = 0;
      let as = 0;
      for (let n = 0; n < list.length; n++) {
        const i = list[n];
        if (amt[i] <= 0) continue;
        heat[i] *= Math.exp(-dt * k * (1 + edge[i] * 1.2));
        hs += heat[i];
        as += amt[i];
      }
      m.avgT = as ? hs / as : 0;
      m.hot = hs / m.cap;
    };

    // Render the cavity grid into a small image: the front is semi-transparent, and color follows temperature
    const paintMold = (m) => {
      const d = m.data.data;
      const { amt, heat, list } = m;
      for (let n = 0; n < list.length; n++) {
        const i = list[n];
        const a = amt[i];
        const o = i * 4;
        if (a <= 0.02) { d[o + 3] = 0; continue; }
        const c = heatColor(heat[i] / a);
        d[o] = c[0];
        d[o + 1] = c[1];
        d[o + 2] = c[2];
        d[o + 3] = 255 * smooth(0.08, 0.42, a);
      }
      m.ictx.putImageData(m.data, 0, 0);
    };

    /* ---------- Sound ---------- */
    let snd = null;
    const initSound = () => {
      if (snd) return;
      const ac = audioContext();
      const out = audioOut();
      const noise = whiteBuffer(ac);
      const loopSrc = () => {
        const s = ac.createBufferSource();
        s.buffer = noise;
        s.loop = true;
        s.start(0, Math.random() * 1.9);
        return s;
      };
      const filt = (type, f, q) => {
        const b = ac.createBiquadFilter();
        b.type = type;
        b.frequency.value = f;
        b.Q.value = q;
        return b;
      };
      const sizzle = ac.createGain();
      sizzle.gain.value = 0;
      const s1 = loopSrc();
      s1.connect(filt('highpass', 3200, 0.7)).connect(sizzle).connect(out);
      const rumble = ac.createGain();
      rumble.gain.value = 0;
      const s2 = loopSrc();
      const glug = filt('bandpass', 420, 1.6);
      s2.connect(filt('bandpass', 170, 0.8)).connect(rumble);
      s2.connect(glug).connect(rumble);
      rumble.connect(out);
      snd = { ac, out, noise, sizzle, rumble, glug, srcs: [s1, s2], live: 0 };
    };
    const crackle = (amp) => {
      if (!snd || snd.ac.state !== 'running' || snd.live > 14) return;
      const { ac } = snd;
      const t = ac.currentTime + Math.random() * 0.016;
      const s = ac.createBufferSource();
      s.buffer = snd.noise;
      const b = ac.createBiquadFilter();
      b.type = 'bandpass';
      b.frequency.value = rand(3500, 9000);
      b.Q.value = rand(1, 3);
      const g = ac.createGain();
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + rand(0.004, 0.02));
      s.connect(b).connect(g).connect(snd.out);
      s.start(t, Math.random() * 1.9);
      s.stop(t + 0.03);
      snd.live++;
      s.onended = () => { snd.live--; g.disconnect(); };
    };
    // The "ding" when a part leaves the mold: inharmonic partials and a long tail
    const ting = (f0) => {
      if (!snd || snd.ac.state !== 'running') return;
      const { ac } = snd;
      const t = ac.currentTime + 0.01;
      [[1, 1, 2.2], [2.76, 0.5, 1.4], [5.4, 0.28, 0.9], [8.93, 0.14, 0.5], [1.007, 0.5, 2.4]].forEach(([k, a, te]) => {
        const o = ac.createOscillator();
        o.frequency.value = f0 * k;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.13 * a, t + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, t + te);
        o.connect(g).connect(snd.out);
        o.start(t);
        o.stop(t + te + 0.05);
        o.onended = () => g.disconnect();
      });
      const s = ac.createBufferSource();
      s.buffer = snd.noise;
      const b = ac.createBiquadFilter();
      b.type = 'highpass';
      b.frequency.value = 4000;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.3, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
      s.connect(b).connect(g).connect(snd.out);
      s.start(t, Math.random());
      s.stop(t + 0.03);
    };

    /* ---------- Interaction ---------- */
    let pid = null;
    let downY = 0;
    let removeHint = null;
    let touched = false;
    let opened = 0;
    let doneTimer = 0;
    let finished = false;

    const aim = (p) => {
      crucible.tth = clamp(1.0 + (p.y - downY) / (S * 1.6), 0.6, 1.75);
      const [lx] = rot(...lipLocal(), crucible.tth);
      crucible.tx = clamp(p.x - lx, xmin, xmax);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (pid !== null) return;
        pid = p.id;
        touched = true;
        removeHint?.();
        removeHint = null;
        initSound();
        downY = p.y;
        aim(p);
        api.sfx.tick({ pitch: 0.5, gain: 0.35 });
      },
      move(p, held) {
        if (!held || p.id !== pid) return;
        aim(p);
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
        crucible.tth = 0;
      },
    });

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Drawing molds ---------- */
    const drawMoldBlock = (m) => {
      const x0 = m.x - mw / 2;
      const y0 = m.y - mh / 2;
      // Shadow
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.roundRect(x0 + S * 0.04, y0 + S * 0.08, mw, mh + face, S * 0.06);
      ctx.fill();
      // Front face
      const fr = ctx.createLinearGradient(0, y0 + mh, 0, y0 + mh + face);
      fr.addColorStop(0, '#2a2a2b');
      fr.addColorStop(1, '#1a1a1b');
      ctx.fillStyle = fr;
      ctx.beginPath();
      ctx.roundRect(x0, y0 + mh * 0.5, mw, mh * 0.5 + face, S * 0.05);
      ctx.fill();
      // Top surface
      const tp = ctx.createLinearGradient(x0, y0, x0 + mw, y0 + mh);
      tp.addColorStop(0, '#5a5a5c');
      tp.addColorStop(0.5, '#454547');
      tp.addColorStop(1, '#353537');
      ctx.fillStyle = tp;
      ctx.beginPath();
      ctx.roundRect(x0, y0, mw, mh, S * 0.05);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,250,240,0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + S * 0.05, y0 + 0.5);
      ctx.lineTo(x0 + mw - S * 0.05, y0 + 0.5);
      ctx.stroke();
      // Cavity: recessed, dark at the top edge and lit at the bottom edge
      ctx.save();
      ctx.clip(m.path, 'evenodd');
      ctx.fillStyle = '#1b1b1c';
      ctx.fillRect(x0, y0, mw, mh);
      ctx.lineWidth = S * 0.05;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.translate(0, S * 0.02);
      ctx.stroke(m.path);
      ctx.restore();
      ctx.save();
      ctx.translate(0, -1);
      ctx.strokeStyle = 'rgba(255,250,240,0.12)';
      ctx.lineWidth = 1;
      ctx.stroke(m.path);
      ctx.restore();
    };

    const drawMetal = (m, time) => {
      const bw = mw * 0.92 * 0.86;
      const bh = mh * 0.92 * 0.86;
      const x0 = m.x - bw / 2;
      const y0 = m.y - bh / 2;
      // Grid (0,0) maps to -0.5/0.92 of the unit square
      const gw = bw / 0.92;
      const gh = bh / 0.92;
      ctx.save();
      ctx.clip(m.path, 'evenodd');
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(m.img, m.x - gw / 2, m.y - gh / 2, gw, gh);
      // Metallic sheen after cooling
      const solid = smooth(0.25, 0.05, m.avgT) * (m.total > m.cap * 0.5 ? 1 : 0.4);
      if (solid > 0.01 && m.total > 0) {
        ctx.globalCompositeOperation = 'source-atop';
        const sh = ctx.createLinearGradient(x0, y0, x0 + bw, y0 + bh);
        sh.addColorStop(0, `rgba(255,255,255,${0.35 * solid})`);
        sh.addColorStop(0.5, 'rgba(255,255,255,0)');
        sh.addColorStop(1, `rgba(0,0,0,${0.35 * solid})`);
        ctx.fillStyle = sh;
        ctx.fillRect(x0, y0, bw, bh);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.restore();
      // Glow of hot metal
      if (m.hot > 0.05) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp(m.hot * 0.55, 0, 0.55);
        ctx.drawImage(glowSp, m.x - mw * 0.8, m.y - mh * 0.8, mw * 1.6, mh * 1.6);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        // A reflection on the liquid surface that sways gently with it
        if (m.avgT > 0.35 && m.total > m.cap * 0.3) {
          ctx.save();
          ctx.clip(m.path, 'evenodd');
          ctx.globalAlpha = smooth(0.35, 0.6, m.avgT) * 0.45;
          ctx.fillStyle = '#fffbe8';
          ctx.beginPath();
          ctx.ellipse(m.x - bw * 0.15 + Math.sin(time * 2 + m.n) * bw * 0.04, m.y - bh * 0.18, bw * 0.22, bh * 0.05, -0.2, 0, TAU);
          ctx.fill();
          ctx.restore();
          ctx.globalAlpha = 1;
        }
      }
    };

    // Metal part after leaving the mold: silver gradient, bevel, sweeping highlight
    const drawPart = (m, lift, scale, shine) => {
      ctx.save();
      ctx.translate(m.x, m.y - lift);
      ctx.scale(scale, scale);
      ctx.translate(-m.x, -m.y);
      ctx.save();
      ctx.translate(S * 0.03, S * 0.06 + lift);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fill(m.path, 'evenodd');
      ctx.restore();
      const bw = mw * 0.8;
      const bh = mh * 0.8;
      const mg = ctx.createLinearGradient(m.x - bw / 2, m.y - bh / 2, m.x + bw / 2, m.y + bh / 2);
      mg.addColorStop(0, '#f2f4f6');
      mg.addColorStop(0.35, '#b9bec4');
      mg.addColorStop(0.6, '#8a9097');
      mg.addColorStop(0.8, '#c9cdd2');
      mg.addColorStop(1, '#6b7178');
      ctx.fillStyle = mg;
      ctx.fill(m.path, 'evenodd');
      ctx.save();
      ctx.clip(m.path, 'evenodd');
      // Bevel: bright top edge, dark bottom edge
      ctx.lineWidth = S * 0.06;
      ctx.strokeStyle = 'rgba(40,44,50,0.55)';
      ctx.save();
      ctx.translate(-S * 0.012, -S * 0.02);
      ctx.stroke(m.path);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.save();
      ctx.translate(S * 0.012, S * 0.02);
      ctx.stroke(m.path);
      ctx.restore();
      if (shine > 0 && shine < 1) {
        const bx = lerp(m.x - bw, m.x + bw, shine);
        const band = ctx.createLinearGradient(bx - bw * 0.25, m.y + bh * 0.5, bx + bw * 0.25, m.y - bh * 0.5);
        band.addColorStop(0, 'rgba(255,255,255,0)');
        band.addColorStop(0.5, 'rgba(255,255,255,0.75)');
        band.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = band;
        ctx.fillRect(m.x - bw, m.y - bh, bw * 2, bh * 2);
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(30,32,36,0.6)';
      ctx.lineWidth = 1;
      ctx.stroke(m.path);
      if (m.kind === 'leaf') {
        // Leaf veins: thin grooves pressed into the metal part
        const k = mw * 0.92 * 0.86;
        const kh = mh * 0.92 * 0.86;
        const X = (u) => m.x + u * k;
        const Y = (w) => m.y + w * kh;
        ctx.lineCap = 'round';
        for (const [col, off] of [['rgba(40,44,50,0.5)', 0], ['rgba(255,255,255,0.45)', 1]]) {
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(1, S * 0.012);
          ctx.beginPath();
          ctx.moveTo(X(-0.38), Y(0.04) + off);
          ctx.quadraticCurveTo(X(0.05), Y(-0.06) + off, X(0.42), Y(-0.03) + off);
          for (const u of [-0.2, -0.02, 0.16]) {
            const w = -0.02 - (u + 0.2) * 0.08;
            ctx.moveTo(X(u), Y(w) + off);
            ctx.lineTo(X(u + 0.12), Y(w - 0.17) + off);
            ctx.moveTo(X(u), Y(w) + off);
            ctx.lineTo(X(u + 0.12), Y(w + 0.15) + off);
          }
          ctx.stroke();
        }
      }
      if (m.eye) {
        const ex = m.x - mw * 0.26;
        const ey = m.y - mh * 0.04;
        ctx.fillStyle = '#5f656c';
        ctx.beginPath();
        ctx.arc(ex, ey, S * 0.035, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.8)';
        ctx.beginPath();
        ctx.arc(ex - S * 0.01, ey - S * 0.01, S * 0.012, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    };

    const openMold = (m) => {
      m.state = 'open';
      m.t = 0;
      api.sfx.thud({ pitch: 0.9, gain: 0.6 });
      api.sfx.click({ pitch: 0.55, gain: 0.5 });
      api.haptic(12);
    };

    /* ---------- Loop ---------- */
    let time = 0;
    const stopLoop = loop((dt) => {
      time += dt;
      const c = crucible;
      // The crucible follows the hand and tilts; it returns upright on release
      const kx = 90;
      c.vx += ((c.tx - c.x) * kx - c.vx * 2 * Math.sqrt(kx)) * dt;
      c.x += c.vx * dt;
      const kt = 70;
      c.vth += ((c.tth - c.th) * kt - c.vth * (reducedMotion ? 2 : 1.4) * Math.sqrt(kt)) * dt;
      c.th += c.vth * dt;
      const flow = clamp((c.th - T0) / 1.1, 0, 1) ** 1.1;

      // Pour from the spout
      if (flow > 0.01) {
        if (!wasFlow) seg++;
        const [lx, ly] = lipWorld();
        const sp = (40 + 120 * flow) * (S / 100);
        const dir = rot(1, 0.25, c.th);
        const dl = Math.hypot(...dir);
        stream.push({ x: lx, y: ly, vx: (dir[0] / dl) * sp + c.vx * 0.6, vy: (dir[1] / dl) * sp, q: (flow / FILL_TIME) * dt, seg, w: flow });
      }
      wasFlow = flow > 0.01;

      impactFlow = 0;
      const g = 2600 * (S / 100);
      for (let i = stream.length - 1; i >= 0; i--) {
        const p = stream[i];
        p.vy += g * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const m = moldAt(p.x);
        const hitY = m ? m.y : floorY;
        if (p.y >= hitY) {
          stream.splice(i, 1);
          impactFlow += p.q / dt;
          impactX = p.x;
          impactY = hitY;
          if (m && (m.state === 'empty' || m.state === 'fill')) {
            deposit(m, p.x, p.q);
            if (Math.random() < 0.35) splash(p.x, hitY, 1);
          } else if (m && m.state !== 'done' && m.state !== 'open') {
            // Already full: overflow onto the bench in front of the mold
            addPuddle(p.x + rand(-4, 4), m.y + mh / 2 + face + S * 0.06, p.q * 0.6);
            if (Math.random() < 0.5) splash(p.x, hitY, 2);
          } else if (m) {
            // Poured onto a finished metal part: flow to the bench in front of it
            addPuddle(p.x + rand(-4, 4), m.y + mh * 0.48, p.q * 0.6);
            if (Math.random() < 0.5) splash(p.x, hitY, 2);
          } else {
            addPuddle(p.x + rand(-3, 3), hitY + rand(-2, 2), p.q * 0.6);
            if (Math.random() < 0.5) splash(p.x, hitY, 2);
          }
        }
      }
      while (stream.length > 120) stream.shift();

      // Molds: spread, cool, open
      for (const m of molds) {
        if (m.state === 'fill' || m.state === 'cool') {
          spread(m, 6);
          coolMold(m, dt);
          if (m.state === 'fill' && m.total >= m.cap * 0.97) {
            m.state = 'cool';
            m.t = 0;
            api.haptic(8);
          }
          if (m.state === 'cool' && m.avgT < 0.07) openMold(m);
          paintMold(m);
        } else if (m.state === 'open') {
          m.t += dt;
          if (!m.rings && m.t > 0.16) {
            m.rings = true;
            ting([980, 1170, 1320][m.n] * rand(0.97, 1.03));
          }
          if (m.t >= 0.95) {
            m.state = 'done';
            m.t = 0;
            opened++;
            if (opened === molds.length && !finished) {
              finished = true;
              doneTimer = setTimeout(() => api.done(), 350);
            }
          }
        } else if (m.state === 'done') m.t += dt;
      }

      // Metal on the bench slowly cools
      for (const p of puddles) p.heat *= Math.exp(-dt * 0.45);
      // Steam: white smoke rises where it is hot
      let hotArea = 0;
      for (const m of molds) if (m.state === 'fill' || m.state === 'cool') hotArea += m.hot;
      for (const p of puddles) hotArea += p.heat * p.vol * 2;
      if (Math.random() < dt * (hotArea * 14 + impactFlow * 4)) {
        const hm = molds.filter((m) => m.hot > 0.08);
        const src = impactFlow > 0 && Math.random() < 0.5 ? { x: impactX, y: impactY } : hm.length ? hm[(Math.random() * hm.length) | 0] : puddles.find((p) => p.heat > 0.2);
        if (src) steams.push({ x: src.x + rand(-S * 0.25, S * 0.25), y: src.y - S * 0.05, t: 0, life: rand(1.2, 2.2), r: S * rand(0.08, 0.15), vx: rand(-10, 10) });
      }
      while (steams.length > 40) steams.shift();

      // Sound
      if (snd) {
        const now = snd.ac.currentTime;
        const sz = clamp(impactFlow * 1.6 + hotArea * 0.45, 0, 1);
        snd.sizzle.gain.setTargetAtTime(sz * 0.17, now, 0.06);
        snd.rumble.gain.setTargetAtTime(flow * 0.26, now, 0.05);
        snd.glug.frequency.setTargetAtTime(380 + Math.random() * 140, now, 0.03);
        const lam = sz * 38 * dt;
        let n = Math.floor(lam) + (Math.random() < lam % 1 ? 1 : 0);
        while (n-- > 0) crackle(0.04 + 0.2 * Math.random() ** 3);
      }

      /* Draw */
      v.clear();
      // Heat glow on the floor
      if (impactFlow > 0 || hotArea > 0.05) {
        ctx.globalCompositeOperation = 'lighter';
        const a = clamp(impactFlow * 0.8 + hotArea * 0.12, 0, 0.6);
        ctx.globalAlpha = a;
        const r = S * 1.6;
        ctx.drawImage(glowSp, impactX - r, (impactY || ym) - r * 0.5, r * 2, r);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
      const drawPuddle = (p) => {
        const col = heatColor(p.heat);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.ellipse(p.x + 1, p.y + 2, p.r * 0.95, p.r * 0.4, 0, 0, TAU);
        ctx.fill();
        const blob = new Path2D();
        for (let k = 0; k <= 16; k++) {
          const a = (k / 16) * TAU;
          const rr = p.r * (0.84 + 0.1 * Math.sin(a * 3 + p.seed) + 0.06 * Math.sin(a * 5 + p.seed * 2));
          const x = p.x + Math.cos(a) * rr;
          const y = p.y + Math.sin(a) * rr * 0.4;
          if (k) blob.lineTo(x, y); else blob.moveTo(x, y);
        }
        const pg = ctx.createRadialGradient(p.x - p.r * 0.3, p.y - p.r * 0.15, 0, p.x, p.y, p.r);
        pg.addColorStop(0, rgba(col.map((c) => Math.min(255, c * 1.25))));
        pg.addColorStop(0.6, rgba(col));
        pg.addColorStop(1, rgba(col.map((c) => c * 0.55)));
        ctx.fillStyle = pg;
        ctx.fill(blob);
        ctx.strokeStyle = 'rgba(0,0,0,0.3)';
        ctx.lineWidth = 1;
        ctx.stroke(blob);
        ctx.fillStyle = `rgba(255,255,255,${0.5 - p.heat * 0.35})`;
        ctx.beginPath();
        ctx.ellipse(p.x - p.r * 0.3, p.y - p.r * 0.1, p.r * 0.22, p.r * 0.05, -0.1, 0, TAU);
        ctx.fill();
        if (p.heat > 0.2) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = p.heat * 0.5;
          ctx.drawImage(glowSp, p.x - p.r * 1.6, p.y - p.r * 0.8, p.r * 3.2, p.r * 1.6);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
        }
      };
      // Metal on the bench: draw the parts behind the molds first
      for (const p of puddles) if (p.y < ym + mh * 0.3) drawPuddle(p);
      // Molds
      for (const m of molds) {
        if (m.state === 'open' || m.state === 'done') {
          const q = m.state === 'open' ? m.t / 0.95 : 1;
          const knock = m.state === 'open' && m.t < 0.16 && !reducedMotion ? Math.sin(m.t * 90) * S * 0.015 * (1 - m.t / 0.16) : 0;
          const e = ease.outCubic(clamp((q - 0.17) / 0.83, 0, 1));
          // The two halves slide apart to the left and right and fade out
          if (e < 1) {
            for (const side of [-1, 1]) {
              ctx.save();
              ctx.globalAlpha = 1 - smooth(0.4, 1, e);
              ctx.translate(side * e * S * 0.55 + knock, e * S * 0.05);
              ctx.translate(m.x, m.y);
              ctx.rotate(reducedMotion ? 0 : side * e * 0.12);
              ctx.translate(-m.x, -m.y);
              ctx.beginPath();
              ctx.rect(side < 0 ? m.x - S : m.x, m.y - S, S, S * 2);
              ctx.clip();
              drawMoldBlock(m);
              ctx.restore();
            }
          }
          const pop = m.state === 'open' ? (reducedMotion ? 0 : Math.sin(clamp((q - 0.17) / 0.5, 0, 1) * Math.PI)) : 0;
          drawPart(m, pop * S * 0.08, 1 + pop * 0.06, m.state === 'done' ? clamp(m.t / 0.7, 0, 1) : 0);
        } else {
          drawMoldBlock(m);
          if (m.total > 0) drawMetal(m, time);
        }
      }
      for (const p of puddles) if (p.y >= ym + mh * 0.3) drawPuddle(p);
      // Stream of molten metal
      const segs = new Map();
      for (const p of stream) {
        if (!segs.has(p.seg)) segs.set(p.seg, []);
        segs.get(p.seg).push(p);
      }
      if (flow > 0.01) {
        const [lx, ly] = lipWorld();
        segs.get(seg)?.push({ x: lx, y: ly, w: flow });
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const pts of segs.values()) {
        if (pts.length < 2) continue;
        pts.sort((a, b) => a.y - b.y);
        const w = S * 0.05 * (0.5 + 0.7 * Math.max(...pts.map((p) => p.w)));
        const path = new Path2D();
        pts.forEach((p, k) => (k ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)));
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,120,30,0.18)';
        ctx.lineWidth = w * 3.2;
        ctx.stroke(path);
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = '#ffab45';
        ctx.lineWidth = w;
        ctx.stroke(path);
        ctx.strokeStyle = '#fff4cf';
        ctx.lineWidth = w * 0.42;
        ctx.stroke(path);
      }
      // Crucible
      drawCrucible(time, flow);
      // Splashing metal droplets
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.t += dt;
        if (d.t >= d.life) { drops.splice(i, 1); continue; }
        d.vy += g * 0.6 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (d.y > d.floor && d.vy > 0) { d.vy *= -0.2; d.vx *= 0.15; d.y = d.floor; d.life = Math.min(d.life, d.t + 0.2); }
        const col = heatColor(d.T * (1 - d.t / d.life * 0.7));
        ctx.fillStyle = rgba(col, 1 - d.t / d.life);
        ctx.beginPath();
        ctx.arc(d.x, d.y, Math.max(1, S * 0.012), 0, TAU);
        ctx.fill();
      }
      // White smoke
      for (let i = steams.length - 1; i >= 0; i--) {
        const s = steams[i];
        s.t += dt;
        const q = s.t / s.life;
        if (q >= 1) { steams.splice(i, 1); continue; }
        s.y -= S * 0.6 * dt;
        s.x += (s.vx + Math.sin(time * 1.3 + s.t * 2) * 8) * dt;
        const r = s.r * (1 + q * 2.2);
        ctx.globalAlpha = 0.14 * Math.sin(q * Math.PI);
        ctx.drawImage(steamSp, s.x - r * 0.75, s.y - r * 1.4, r * 1.5, r * 2.8);
      }
      ctx.globalAlpha = 1;
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      if (snd) {
        const s = snd;
        const now = s.ac.currentTime;
        s.sizzle.gain.setTargetAtTime(0, now, 0.03);
        s.rumble.gain.setTargetAtTime(0, now, 0.03);
        setTimeout(() => {
          for (const x of s.srcs) { try { x.stop(); } catch {} x.disconnect(); }
          s.sizzle.disconnect();
          s.rumble.disconnect();
        }, 200);
      }
      bg.destroy();
      v.destroy();
    };
  },
};
