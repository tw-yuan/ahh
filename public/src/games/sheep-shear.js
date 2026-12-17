import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Sheep shearing: drag the clippers through the fluffy fleece; the cut wool peels open like a blanket, slides off and piles up on the ground.
// At 95% shorn, the sheep shakes itself off; then an alpaca takes its place.

const TOP = 76;
const SIDE = 12;
const GOAL = 0.95;
const TAU = Math.PI * 2;
const WW = 420; // World width and height
const WH = 400;
const FY = 338; // Ground
const CW = 46; // Clipper head width
const CR = CW / 2;

/* ---------- Sound ---------- */

let bufs = null;
function buffers(ac) {
  if (bufs?.ac === ac) return bufs;
  const sr = ac.sampleRate;
  const pink = ac.createBuffer(1, sr * 2, sr);
  const d = pink.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  const white = ac.createBuffer(1, sr, sr);
  const wd = white.getChannelData(0);
  for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
  // Grain envelope for the rustle: sparser, with each grain a bit longer (wool being cut)
  const gr = 8000;
  const grain = ac.createBuffer(1, gr, gr);
  const gd = grain.getChannelData(0);
  for (let k = 0; k < 130; k++) {
    const at = Math.floor(Math.random() * gr);
    const amp = 0.08 * 12 ** (Math.random() ** 1.5);
    const tau = gr * rand(0.004, 0.012);
    for (let j = 0; j < tau * 5; j++) gd[(at + j) % gr] += amp * Math.exp(-j / tau);
  }
  let mx = 0;
  for (let i = 0; i < gr; i++) mx = Math.max(mx, gd[i]);
  for (let i = 0; i < gr; i++) gd[i] /= mx;
  bufs = { ac, pink, white, grain };
  return bufs;
}

// Clippers: 110Hz square wave + 2–4kHz band-passed noise; cutting wool adds a rustle, and the motor slows slightly under load
function clipperVoice(ac, out, b) {
  const master = ac.createGain();
  master.gain.value = 0;
  master.connect(out);
  const osc = ac.createOscillator();
  osc.type = 'square';
  osc.frequency.value = 55;
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1100;
  lp.Q.value = 0.9;
  const og = ac.createGain();
  og.gain.value = 0.13;
  osc.connect(lp).connect(og).connect(master);
  const ns = ac.createBufferSource();
  ns.buffer = b.white;
  ns.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 3000;
  bp.Q.value = 0.9;
  const ng = ac.createGain();
  ng.gain.value = 0.06;
  ns.connect(bp).connect(ng).connect(master);
  // Rustle: pink noise → band-pass → grain AM
  const rs = ac.createBufferSource();
  rs.buffer = b.pink;
  rs.loop = true;
  const rbp = ac.createBiquadFilter();
  rbp.type = 'bandpass';
  rbp.frequency.value = 2400;
  rbp.Q.value = 0.8;
  const vca = ac.createGain();
  vca.gain.value = 0.35;
  const am = ac.createBufferSource();
  am.buffer = b.grain;
  am.loop = true;
  const amg = ac.createGain();
  amg.gain.value = 0.9;
  am.connect(amg).connect(vca.gain);
  const rg = ac.createGain();
  rg.gain.value = 0;
  rs.connect(rbp).connect(vca).connect(rg).connect(out);
  osc.start();
  ns.start(0, rand(0, 0.9));
  rs.start(0, rand(0, 1.9));
  am.start(0, rand(0, 0.9));
  let on = false;
  return {
    power(p) {
      if (p === on) return;
      on = p;
      const t = ac.currentTime;
      osc.frequency.cancelScheduledValues(t);
      osc.frequency.setValueAtTime(osc.frequency.value, t);
      if (p) {
        osc.frequency.linearRampToValueAtTime(110, t + 0.12);
        master.gain.setTargetAtTime(0.42, t, 0.03);
      } else {
        osc.frequency.linearRampToValueAtTime(50, t + 0.18);
        master.gain.setTargetAtTime(0, t, 0.06);
        rg.gain.setTargetAtTime(0, t, 0.05);
      }
    },
    set(sp, cutting) {
      if (!on) return;
      const t = ac.currentTime;
      master.gain.setTargetAtTime(0.4 + 0.25 * sp, t, 0.05);
      ng.gain.setTargetAtTime(0.05 + 0.08 * sp, t, 0.05);
      osc.frequency.setTargetAtTime(cutting ? 101 : 110, t, 0.06);
      lp.frequency.setTargetAtTime(cutting ? 1500 : 1100, t, 0.06);
      rg.gain.setTargetAtTime(cutting ? 0.25 + 0.6 * Math.sqrt(sp) : 0, t, 0.04);
      rs.playbackRate.setTargetAtTime(0.8 + sp * 0.6, t, 0.05);
      am.playbackRate.setTargetAtTime(0.8 + sp * 0.9, t, 0.05);
    },
    stop() {
      master.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      rg.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      setTimeout(() => {
        try { osc.stop(); ns.stop(); rs.stop(); am.stop(); } catch {}
        master.disconnect();
        rg.disconnect();
      }, 220);
    },
  };
}

/* ---------- Shapes (world coordinates, facing right) ---------- */

const SHEEP = {
  fleece: [
    { e: [198, 204, 138, 94] },
    { e: [288, 168, 46, 46] },
    { e: [66, 186, 20, 20] },
  ],
  skin: [
    { e: [205, 216, 106, 60, 0] },
    { e: [292, 180, 30, 44, -0.6] },
    { e: [112, 206, 26, 40, 0.3] },
  ],
  legs: { xs: [126, 156, 236, 266], top: 242, w: 14, col: '#4f4038', hoof: '#26201c' },
  wool: { base: [233, 223, 203], light: [250, 245, 234], dark: [176, 158, 128], inner: [248, 242, 230] },
  skinCol: ['#f4e7d8', '#dcc4ae'],
  lump: [5.5, 9],
  head: { x: 340, y: 150, r: 38 },
  mid: 200,
};

const ALPACA = {
  fleece: [
    { e: [176, 212, 122, 80] },
    { c: [240, 192, 302, 104, 31] },
    { e: [250, 210, 36, 36] },
    { e: [60, 198, 16, 16] },
  ],
  skin: [
    { e: [182, 224, 94, 50, 0] },
    { c: [232, 206, 300, 94, 16] },
    { e: [104, 216, 22, 34, 0.2] },
  ],
  legs: { xs: [124, 150, 214, 240], top: 250, w: 12, col: '#c39a6c', hoof: '#4a382b' },
  wool: { base: [204, 160, 112], light: [232, 200, 156], dark: [146, 104, 66], inner: [242, 224, 196] },
  skinCol: ['#e2c19c', '#c49c74'],
  lump: [5, 8],
  head: { x: 310, y: 62, r: 34 },
  mid: 180,
};

const rgb = (c, a = 1, k = 1) => `rgba(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0},${a})`;

// Fluffy cloud outline: the shape itself + a ring of small circles along the edge
function cloudPath(parts) {
  const p = new Path2D();
  const addRing = (pts, r) => {
    for (const [x, y] of pts) {
      const rr = r * rand(0.85, 1.15);
      p.moveTo(x + rr, y);
      p.arc(x, y, rr, 0, TAU);
    }
  };
  for (const part of parts) {
    if (part.e) {
      const [x, y, rx, ry] = part.e;
      p.moveTo(x + rx, y);
      p.ellipse(x, y, rx, ry, 0, 0, TAU);
      const per = Math.PI * (rx + ry);
      const n = Math.max(8, Math.round(per / 20));
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + rand(-0.05, 0.05);
        pts.push([x + Math.cos(a) * rx * 0.97, y + Math.sin(a) * ry * 0.97]);
      }
      addRing(pts, (per / n) * 0.62);
    } else {
      const [x0, y0, x1, y1, r] = part.c;
      const len = Math.hypot(x1 - x0, y1 - y0);
      const n = Math.ceil(len / 12);
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const x = lerp(x0, x1, i / n);
        const y = lerp(y0, y1, i / n);
        p.moveTo(x + r, y);
        p.arc(x, y, r, 0, TAU);
        pts.push([x + (y1 - y0) / len * r, y - (x1 - x0) / len * r]);
        pts.push([x - (y1 - y0) / len * r, y + (x1 - x0) / len * r]);
      }
      addRing(pts, 11);
    }
  }
  return p;
}

function shapePath(parts) {
  const p = new Path2D();
  for (const part of parts) {
    if (part.e) {
      const [x, y, rx, ry, rot] = part.e;
      p.moveTo(x + Math.cos(rot) * rx, y + Math.sin(rot) * rx);
      p.ellipse(x, y, rx, ry, rot, 0, TAU);
    } else {
      const [x0, y0, x1, y1, r] = part.c;
      const a = Math.atan2(y1 - y0, x1 - x0);
      p.moveTo(x0 + Math.cos(a + Math.PI / 2) * r, y0 + Math.sin(a + Math.PI / 2) * r);
      p.arc(x0, y0, r, a + Math.PI / 2, a - Math.PI / 2);
      p.arc(x1, y1, r, a - Math.PI / 2, a + Math.PI / 2);
      p.closePath();
    }
  }
  return p;
}

// Sprite for one tuft of curls: shadow underneath, gradient body, curl lines
function lumpSprite(w, res) {
  const s = Math.ceil(28 * res);
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.scale(s / 28, s / 28);
  g.fillStyle = rgb(w.dark, 0.55);
  g.beginPath();
  g.arc(15.2, 16, 10, 0, TAU);
  g.fill();
  const body = g.createRadialGradient(10.5, 10, 1, 14, 14, 10.5);
  body.addColorStop(0, rgb(w.light));
  body.addColorStop(0.7, rgb(w.base));
  body.addColorStop(1, rgb(w.base, 1, 0.9));
  g.fillStyle = body;
  g.beginPath();
  g.arc(14, 14, 10, 0, TAU);
  g.fill();
  g.strokeStyle = rgb(w.dark, 0.45);
  g.lineWidth = 1.1;
  g.lineCap = 'round';
  g.beginPath();
  g.arc(14.5, 14.5, 4.2, 0.4, 3.6);
  g.stroke();
  g.strokeStyle = rgb(w.light, 0.7);
  g.beginPath();
  g.arc(13, 13, 6.5, 3.6, 5.2);
  g.stroke();
  return c;
}

const mkLayer = (x, y, w, h, res) => {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * res);
  c.height = Math.ceil(h * res);
  const g = c.getContext('2d');
  g.setTransform(res, 0, 0, res, -x * res, -y * res);
  return { c, g, x, y, w, h };
};

// Legs
function drawLegs(g, L, back) {
  L.xs.forEach((x, i) => {
    const isBack = i % 2 === 0;
    if (isBack !== back) return;
    const dx = isBack ? -4 : 0;
    const col = L.col;
    g.fillStyle = col;
    g.beginPath();
    g.roundRect(x + dx - L.w / 2, L.top, L.w, FY - L.top - 2, L.w / 2);
    g.fill();
    if (isBack) {
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(x + dx - L.w / 2 + 2, L.top + 6, 2.5, FY - L.top - 20);
    g.fillStyle = L.hoof;
    g.beginPath();
    g.roundRect(x + dx - L.w / 2 - 1, FY - 12, L.w + 3, 11, [3, 3, 4, 4]);
    g.fill();
  });
}

function sheepHead(g, lump) {
  // Back ear
  g.fillStyle = '#e0cab8';
  g.beginPath();
  g.ellipse(311, 132, 18, 7.5, -0.55, 0, TAU);
  g.fill();
  // Face
  const face = g.createRadialGradient(330, 138, 4, 340, 152, 40);
  face.addColorStop(0, '#fbf2e6');
  face.addColorStop(1, '#e2cdb6');
  g.fillStyle = face;
  g.beginPath();
  g.ellipse(340, 152, 29, 35, -0.5, 0, TAU);
  g.fill();
  g.strokeStyle = 'rgba(140,110,80,0.25)';
  g.lineWidth = 1;
  g.stroke();
  // Front ear
  g.fillStyle = '#ead6c4';
  g.beginPath();
  g.ellipse(370, 130, 18, 7.5, 0.45, 0, TAU);
  g.fill();
  g.fillStyle = '#eab1a5';
  g.beginPath();
  g.ellipse(372, 131, 11, 3.6, 0.45, 0, TAU);
  g.fill();
  // Tuft of wool on top of the head
  for (let i = 0; i < 16; i++) {
    const a = rand(0, TAU);
    const d = Math.sqrt(Math.random()) * 15;
    const r = rand(5.5, 8);
    g.drawImage(lump, 333 + Math.cos(a) * d * 1.2 - r * 1.4, 121 + Math.sin(a) * d * 0.7 - r * 1.4, r * 2.8, r * 2.8);
  }
  // Blush, nose, mouth
  g.fillStyle = 'rgba(232,140,128,0.32)';
  g.beginPath();
  g.ellipse(326, 168, 7, 4.2, 0, 0, TAU);
  g.ellipse(360, 163, 6, 3.8, 0, 0, TAU);
  g.fill();
  g.fillStyle = '#5a3f36';
  g.beginPath();
  g.ellipse(365, 173, 4.2, 2.8, 0.3, 0, TAU);
  g.fill();
  g.strokeStyle = '#5a3f36';
  g.lineWidth = 1.4;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(365, 175);
  g.quadraticCurveTo(363, 181, 357, 181);
  g.moveTo(365, 175);
  g.quadraticCurveTo(368, 180, 373, 178);
  g.stroke();
}

function alpacaHead(g, lump) {
  // Banana-shaped ears
  for (const [x, y, r] of [[294, 22, -0.25], [322, 18, 0.2]]) {
    g.fillStyle = '#b98b5f';
    g.beginPath();
    g.ellipse(x, y, 6.5, 17, r, 0, TAU);
    g.fill();
    g.fillStyle = '#8c6445';
    g.beginPath();
    g.ellipse(x + 0.5, y + 2, 3, 11, r, 0, TAU);
    g.fill();
  }
  const face = g.createRadialGradient(302, 52, 3, 310, 68, 36);
  face.addColorStop(0, '#ecd2b0');
  face.addColorStop(1, '#cfa77c');
  g.fillStyle = face;
  g.beginPath();
  g.ellipse(310, 66, 23, 31, -0.12, 0, TAU);
  g.fill();
  g.fillStyle = '#f1dcc0';
  g.beginPath();
  g.ellipse(320, 88, 16, 13, -0.2, 0, TAU);
  g.fill();
  // Pom-pom of wool on top of the head
  for (let i = 0; i < 22; i++) {
    const a = rand(0, TAU);
    const d = Math.sqrt(Math.random()) * 17;
    const r = rand(5.5, 8);
    g.drawImage(lump, 307 + Math.cos(a) * d * 1.25 - r * 1.4, 36 + Math.sin(a) * d * 0.8 - r * 1.4, r * 2.8, r * 2.8);
  }
  g.fillStyle = 'rgba(226,130,112,0.3)';
  g.beginPath();
  g.ellipse(296, 82, 6, 3.8, 0, 0, TAU);
  g.ellipse(330, 78, 5, 3.4, 0, 0, TAU);
  g.fill();
  g.fillStyle = '#4a3428';
  g.beginPath();
  g.ellipse(326, 85, 3.2, 2.2, 0, 0, TAU);
  g.fill();
  g.strokeStyle = '#4a3428';
  g.lineWidth = 1.3;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(326, 87);
  g.lineTo(326, 91);
  g.quadraticCurveTo(321, 96, 315, 93);
  g.moveTo(326, 91);
  g.quadraticCurveTo(330, 95, 334, 92);
  g.stroke();
}

const EYES = {
  sheep: [[331, 150, 4.3], [353, 146, 4.3]],
  alpaca: [[301, 64, 5.4], [321, 62, 5.4]],
};

function buildAnimal(kind, res) {
  const A = kind === 'sheep' ? SHEEP : ALPACA;
  const w = A.wool;
  const lump = lumpSprite(w, res);
  const innerW = { base: w.inner, light: w.inner.map((v) => Math.min(255, v + 10)), dark: w.inner.map((v) => v * 0.68) };
  const innerLump = lumpSprite(innerW, res);
  const fleecePath = cloudPath(A.fleece);
  const skinPath = shapePath(A.skin);
  const probe = document.createElement('canvas').getContext('2d');

  // Extent of the fleece
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of A.fleece) {
    const b = p.e ? [p.e[0] - p.e[2], p.e[1] - p.e[3], p.e[0] + p.e[2], p.e[1] + p.e[3]]
      : [Math.min(p.c[0], p.c[2]) - p.c[4], Math.min(p.c[1], p.c[3]) - p.c[4], Math.max(p.c[0], p.c[2]) + p.c[4], Math.max(p.c[1], p.c[3]) + p.c[4]];
    x0 = Math.min(x0, b[0]);
    y0 = Math.min(y0, b[1]);
    x1 = Math.max(x1, b[2]);
    y1 = Math.max(y1, b[3]);
  }
  const pad = 22;
  const bx = x0 - pad;
  const by = y0 - pad;
  const bw = x1 - x0 + pad * 2;
  const bh = y1 - y0 + pad * 2;

  // Shorn body
  const skin = mkLayer(bx, by, bw, bh, res);
  {
    const g = skin.g;
    const grad = g.createLinearGradient(0, by, 0, by + bh);
    grad.addColorStop(0, A.skinCol[0]);
    grad.addColorStop(1, A.skinCol[1]);
    g.strokeStyle = 'rgba(110,70,50,0.35)';
    g.lineWidth = 2.6;
    g.stroke(skinPath);
    g.fillStyle = grad;
    g.fill(skinPath);
    g.save();
    g.clip(skinPath);
    for (let i = 0; i < bw * bh * 0.05; i++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.18)' : 'rgba(120,80,60,0.12)';
      g.fillRect(bx + Math.random() * bw, by + Math.random() * bh, 1, 1);
    }
    const sh = g.createRadialGradient(A.mid - 30, by + bh * 0.3, 10, A.mid, by + bh * 0.5, bw * 0.6);
    sh.addColorStop(0, 'rgba(255,250,240,0.18)');
    sh.addColorStop(1, 'rgba(90,50,30,0.2)');
    g.fillStyle = sh;
    g.fillRect(bx, by, bw, bh);
    g.restore();
    g.clip(skinPath); // Later shear marks draw only on the body
  }

  // Fleece: base color + curls stacked from top to bottom + overall shading
  const fleece = mkLayer(bx, by, bw, bh, res);
  const cells = [];
  {
    const g = fleece.g;
    g.fillStyle = rgb(w.base, 1, 0.92);
    g.fill(fleecePath);
    const lumps = [];
    const [r0, r1] = A.lump;
    const n = Math.round((bw * bh) / 52);
    for (let i = 0; i < n; i++) {
      const x = bx + Math.random() * bw;
      const y = by + Math.random() * bh;
      if (probe.isPointInPath(fleecePath, x, y)) lumps.push([x, y, rand(r0, r1)]);
    }
    lumps.sort((a, b) => a[1] - b[1]);
    for (const [x, y, r] of lumps) g.drawImage(lump, x - r * 1.4, y - r * 1.4, r * 2.8, r * 2.8);
    g.globalCompositeOperation = 'source-atop';
    const sh = g.createLinearGradient(0, by, 0, by + bh);
    sh.addColorStop(0, 'rgba(255,250,240,0.16)');
    sh.addColorStop(0.55, 'rgba(0,0,0,0)');
    sh.addColorStop(1, 'rgba(70,50,30,0.3)');
    g.fillStyle = sh;
    g.fillRect(bx, by, bw, bh);
    // Dust on the wool tips
    for (let i = 0; i < 10; i++) {
      const x = bx + Math.random() * bw;
      const y = by + Math.random() * bh;
      const r = rand(20, 50);
      const d = g.createRadialGradient(x, y, 0, x, y, r);
      d.addColorStop(0, rgb(w.dark, 0.16));
      d.addColorStop(1, rgb(w.dark, 0));
      g.fillStyle = d;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    g.globalCompositeOperation = 'destination-out';
  }
  // Fleece shadow (low resolution, soft)
  const shadow = mkLayer(bx, by, bw, bh, res * 0.35);
  shadow.g.drawImage(fleece.c, bx, by, bw, bh);
  shadow.g.globalCompositeOperation = 'source-in';
  shadow.g.fillStyle = 'rgba(40,24,12,1)';
  shadow.g.fillRect(bx, by, bw, bh);
  shadow.g.globalCompositeOperation = 'destination-out';

  // Coverage grid: counts only the area within the fleece
  const CS = CR * 0.6;
  const GX = Math.ceil(bw / CS);
  const GY = Math.ceil(bh / CS);
  const inside = new Uint8Array(GX * GY);
  let need = 0;
  for (let j = 0; j < GY; j++) {
    for (let i = 0; i < GX; i++) {
      if (probe.isPointInPath(fleecePath, bx + (i + 0.5) * CS, by + (j + 0.5) * CS)) {
        inside[j * GX + i] = 1;
        need++;
        cells.push(j * GX + i);
      }
    }
  }

  const legs = mkLayer(60, A.legs.top - 6, 240, FY - A.legs.top + 12, res);
  drawLegs(legs.g, A.legs, true);
  drawLegs(legs.g, A.legs, false);

  const H = A.head;
  const head = mkLayer(H.x - 70, H.y - 75, 140, 140, res);
  if (kind === 'sheep') sheepHead(head.g, lump);
  else alpacaHead(head.g, lump);

  // Wool pile on the ground
  const pile = mkLayer(0, FY - 90, WW, WH - FY + 90, res);

  return {
    kind, A, fleecePath, skinPath, skin, fleece, shadow, legs, head, pile, lump, innerLump,
    CS, GX, GY, bx, by, inside, cut: new Uint8Array(GX * GY), need, done: 0, cells,
    heights: new Float32Array(Math.ceil(WW / 10)),
    fade: 1,
  };
}

// Soft brush: fully transparent in the middle and fading at the edges, so cut edges look fuzzy
function brushSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,1)');
  gr.addColorStop(0.62, 'rgba(0,0,0,1)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return c;
}

// Mat: a round woven straw mat
function drawMat(g) {
  g.save();
  g.translate(210, FY + 10);
  g.scale(1, 0.2);
  g.shadowColor = 'rgba(0,0,0,0.5)';
  g.shadowBlur = 24;
  g.shadowOffsetY = 40;
  g.fillStyle = '#6e5538';
  g.beginPath();
  g.arc(0, 0, 196, 0, TAU);
  g.fill();
  g.shadowColor = 'transparent';
  for (let r = 190; r > 10; r -= 9) {
    g.strokeStyle = r % 18 ? 'rgba(200,160,110,0.28)' : 'rgba(40,26,14,0.35)';
    g.lineWidth = 4;
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.stroke();
  }
  g.strokeStyle = 'rgba(40,26,14,0.5)';
  g.lineWidth = 5;
  g.beginPath();
  g.arc(0, 0, 194, 0, TAU);
  g.stroke();
  g.restore();
  const light = g.createRadialGradient(200, FY - 140, 20, 210, FY - 60, 260);
  light.addColorStop(0, 'rgba(255,225,180,0.08)');
  light.addColorStop(1, 'rgba(255,225,180,0)');
  g.fillStyle = light;
  g.fillRect(0, 0, WW, WH);
}

// Clippers (local coordinates: head center at the origin, pointing +x)
function drawClipper(g, run, lift) {
  const s = lift ? 1.04 : 1;
  g.save();
  g.scale(s, s);
  // Shadow
  g.fillStyle = `rgba(0,0,0,${lift ? 0.2 : 0.3})`;
  g.beginPath();
  g.roundRect(-82 + (lift ? 6 : 3), -14 + (lift ? 9 : 5), 86, 28, 14);
  g.fill();
  // Cord
  g.strokeStyle = '#2a2623';
  g.lineWidth = 5;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(-80, 0);
  g.bezierCurveTo(-110, 4, -120, 30, -150, 34);
  g.stroke();
  // Body
  const body = g.createLinearGradient(0, -14, 0, 14);
  body.addColorStop(0, '#59524b');
  body.addColorStop(0.45, '#3a3531');
  body.addColorStop(1, '#25211e');
  g.fillStyle = body;
  g.beginPath();
  g.roundRect(-82, -13, 66, 26, 13);
  g.fill();
  g.fillStyle = '#d99a55';
  g.fillRect(-62, -13, 5, 26);
  g.fillStyle = 'rgba(255,255,255,0.14)';
  g.beginPath();
  g.roundRect(-78, -10, 58, 5, 3);
  g.fill();
  // Gear housing: widens toward the head
  const neck = g.createLinearGradient(0, -CR, 0, CR);
  neck.addColorStop(0, '#a9a49b');
  neck.addColorStop(0.5, '#e2ded5');
  neck.addColorStop(1, '#7f7a72');
  g.fillStyle = neck;
  g.beginPath();
  g.moveTo(-20, -12);
  g.lineTo(-7, -CR + 2);
  g.lineTo(-7, CR - 2);
  g.lineTo(-20, 12);
  g.closePath();
  g.fill();
  // Comb teeth
  const n = 11;
  g.fillStyle = '#cfcac0';
  for (let i = 0; i < n; i++) {
    const y = -CR + 2 + ((CW - 4) * (i + 0.5)) / n;
    g.beginPath();
    g.roundRect(-8, y - 1.4, 15, 2.8, 1.4);
    g.fill();
  }
  g.fillStyle = '#bdb8ae';
  g.beginPath();
  g.roundRect(-9, -CR + 1, 7, CW - 2, 2);
  g.fill();
  // Blade: oscillates quickly side to side while running
  const j = run ? rand(-1.2, 1.2) : 0;
  g.fillStyle = '#e9e5dc';
  g.beginPath();
  g.roundRect(-6, -CR * 0.78 + j, 7, CW * 0.78, 2);
  g.fill();
  g.strokeStyle = 'rgba(60,55,50,0.5)';
  g.lineWidth = 0.8;
  g.stroke();
  g.restore();
}

export default {
  id: 'sheep-shear',
  label: 'Sheep shearing',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 30a7 7 0 0 1 2-12a8 8 0 0 1 13-5a8 8 0 0 1 13 4a7 7 0 0 1 1 13"/><path d="M14 30v9M33 30v9" opacity=".55"/><path d="M38 22l7 5" opacity=".55"/><path d="M15 30h23" stroke-dasharray="2 4" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const bottom = 20 + safeInsets().bottom;
    const availW = () => v.w - SIDE * 2;
    const availH = () => v.h - TOP - bottom;
    const fitK = () => Math.min(1.75, availW() / WW, availH() / WH);
    const RES = clamp(v.dpr * fitK(), 1, 2.5);

    const animals = [buildAnimal('sheep', RES), buildAnimal('alpaca', RES)];
    let ai = 0;
    const brush = brushSprite();
    const floor = mkLayer(0, 0, WW, WH, RES);
    drawMat(floor.g);

    let k = 1;
    let ox = 0;
    let oy = 0;
    const layout = () => {
      k = fitK();
      ox = v.w / 2 - (WW * k) / 2;
      oy = TOP + availH() / 2 - (WH * k) / 2 + 10;
      dirty = true;
      if (!touched) showHint();
    };
    const toWorld = (p) => ({ x: (p.x - ox) / k, y: (p.y - oy) / k });
    const toScreen = (x, y) => ({ x: ox + x * k, y: oy + y * k });

    let dirty = true;
    let touched = false;
    let removeHint = null;
    const showHint = () => {
      removeHint?.();
      const a = toScreen(130, 170);
      const b = toScreen(270, 200);
      removeHint = api.hint({ x: a.x, y: a.y, toX: b.x, toY: b.y });
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */
    let ac = null;
    let out = null;
    let B = null;
    let motor = null;
    let voices = 0;
    const ensureAudio = () => {
      if (motor) return;
      ac = audioContext();
      out = audioOut();
      B = buffers(ac);
      motor = clipperVoice(ac, out, B);
    };
    const live = () => ac && ac.state === 'running' && voices < 14;
    // Wool landing: low-passed noise + a deep sine, soft
    const thud = (gain) => {
      if (!live()) return;
      voices += 2;
      const t = ac.currentTime;
      const s = ac.createBufferSource();
      s.buffer = B.pink;
      const f = ac.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 320;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain * 1.6, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      s.connect(f).connect(g).connect(out);
      s.start(t, rand(0, 1.5));
      s.stop(t + 0.2);
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(95, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.15);
      const og = ac.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.linearRampToValueAtTime(gain * 0.5, t + 0.01);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      o.connect(og).connect(out);
      o.start(t);
      o.stop(t + 0.2);
      o.onended = () => {
        voices -= 2;
        g.disconnect();
        og.disconnect();
      };
    };
    // Calls: a vibrato "baa" for the sheep, a nasal hum for the alpaca
    const call = (kind, gain = 1) => {
      if (!live()) return;
      voices += 1;
      const t = ac.currentTime;
      const o = ac.createOscillator();
      const vib = ac.createOscillator();
      const vg = ac.createGain();
      const g = ac.createGain();
      const sheep = kind === 'sheep';
      const dur = sheep ? 0.55 : 0.45;
      o.type = sheep ? 'sawtooth' : 'triangle';
      const f0 = sheep ? rand(400, 460) : rand(300, 340);
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * (sheep ? 0.86 : 1.12), t + dur * 0.6);
      o.frequency.linearRampToValueAtTime(f0 * (sheep ? 0.8 : 0.95), t + dur);
      vib.frequency.value = sheep ? 7 : 5;
      vg.gain.value = sheep ? f0 * 0.035 : f0 * 0.01;
      vib.connect(vg).connect(o.frequency);
      const f1 = ac.createBiquadFilter();
      f1.type = 'bandpass';
      f1.frequency.value = sheep ? 850 : 650;
      f1.Q.value = sheep ? 3 : 2;
      const f2 = ac.createBiquadFilter();
      f2.type = 'bandpass';
      f2.frequency.value = sheep ? 2300 : 1300;
      f2.Q.value = 5;
      const mix = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.3 * gain, t + 0.05);
      g.gain.setTargetAtTime(0.0001, t + dur * 0.75, dur * 0.12);
      o.connect(f1).connect(mix);
      o.connect(f2).connect(mix);
      mix.connect(g).connect(out);
      o.start(t);
      vib.start(t);
      o.stop(t + dur + 0.25);
      vib.stop(t + dur + 0.25);
      o.onended = () => {
        voices -= 1;
        g.disconnect();
      };
    };

    /* ---------- Shearing ---------- */
    let strip = null; // The strip of wool currently peeling open
    const falling = [];
    const tufts = [];
    let noCut = 0;
    let cutNow = 0;
    let combAt = null;

    const stamp = (an, x, y, dx, dy) => {
      an.fleece.g.drawImage(brush, x - CR * 1.15, y - CR * 1.15, CR * 2.3, CR * 2.3);
      an.shadow.g.drawImage(brush, x - CR * 1.1, y - CR * 1.1, CR * 2.2, CR * 2.2);
      const lx = x - an.bx;
      const ly = y - an.by;
      const r = CR * 1.02;
      const i0 = Math.max(0, Math.floor((lx - r) / an.CS));
      const i1 = Math.min(an.GX - 1, Math.floor((lx + r) / an.CS));
      const j0 = Math.max(0, Math.floor((ly - r) / an.CS));
      const j1 = Math.min(an.GY - 1, Math.floor((ly + r) / an.CS));
      let n = 0;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = j * an.GX + i;
          if (!an.inside[id] || an.cut[id]) continue;
          const px = (i + 0.5) * an.CS - lx;
          const py = (j + 0.5) * an.CS - ly;
          if (px * px + py * py <= r * r) {
            an.cut[id] = 1;
            n++;
          }
        }
      }
      an.done += n;
      // Fine straight lines left by the comb teeth
      if (!n) {
        combAt = null;
        return 0;
      }
      if (!combAt) combAt = { x, y };
      const ddx = x - combAt.x;
      const ddy = y - combAt.y;
      const len = Math.hypot(ddx, ddy);
      if (len >= 16) {
        const ux = ddx / len;
        const uy = ddy / len;
        const g = an.skin.g;
        g.lineWidth = CW / 20;
        for (let t = -5; t <= 5; t++) {
          const o = (t * CW) / 11.5;
          g.strokeStyle = t % 2 ? 'rgba(255,250,242,0.16)' : 'rgba(120,80,55,0.09)';
          g.beginPath();
          g.moveTo(combAt.x - uy * o, combAt.y + ux * o);
          g.lineTo(x - uy * o, y + ux * o);
          g.stroke();
        }
        combAt = { x, y };
      }
      return n;
    };

    const geom = (s, full) => {
      // Per point: fold line B (the cut edge) and outer edge O (the flipped-over wool)
      const pts = s.pts;
      const m = pts.length;
      const cum = [0];
      for (let i = 1; i < m; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      const total = cum[m - 1];
      const Bs = [];
      const Os = [];
      for (let i = 0; i < m; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(m - 1, i + 1)];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const l = Math.hypot(dx, dy) || 1;
        dx /= l;
        dy /= l;
        const nx = -dy * s.side;
        const ny = dx * s.side;
        const head = Math.sqrt(clamp(cum[i] / (CW * 0.7), 0.15, 1));
        const f = head * (full ? Math.sqrt(clamp((total - cum[i]) / (CW * 0.7), 0.15, 1)) : ease.outCubic(clamp((total - cum[i]) / (CW * 1.3), 0, 1)));
        const bx = pts[i].x + nx * CR * 0.9;
        const by = pts[i].y + ny * CR * 0.9;
        Bs.push([bx, by]);
        Os.push([bx + nx * CW * 0.92 * f, by + ny * CW * 0.92 * f + CW * 0.3 * f * f]);
      }
      return { Bs, Os };
    };

    // Each point carries a few curls: v is the position from the fold line to the outer edge
    const mkPt = (x, y) => {
      const l = [];
      for (let i = 0; i < 8; i++) {
        const v = i === 0 ? -0.04 : rand(0.02, 1.06);
        l.push([v, CW * (i === 0 ? 0.17 : rand(0.11, 0.17)), v > 0.8 && Math.random() < 0.3, rand(-2, 2), rand(-2, 2)]);
      }
      return { x, y, l };
    };

    const startStrip = (x, y, dx, dy, an) => {
      const l = Math.hypot(dx, dy) || 1;
      let side = 1;
      const ny = dx / l;
      if (Math.abs(ny) > 0.3) side = ny > 0 ? 1 : -1;
      else side = (-dy / l) * (x > an.A.mid ? 1 : -1) > 0 ? 1 : -1;
      strip = { pts: [mkPt(x, y)], side, dir: [dx / l, dy / l], an };
    };

    const detach = () => {
      const s = strip;
      strip = null;
      if (!s) return;
      if (s.pts.length < 3) {
        const p = s.pts[s.pts.length - 1];
        for (let i = 0; i < 3; i++) tufts.push({ x: p.x + rand(-8, 8), y: p.y + rand(-6, 6), vx: rand(-30, 30), vy: rand(-40, 0), r: rand(5, 8), t: 0, an: s.an, land: FY + rand(-4, 8) });
        return;
      }
      const { Bs, Os } = geom(s, true);
      let cx = 0;
      let cy = 0;
      for (const p of Bs) {
        cx += p[0];
        cy += p[1];
      }
      cx /= Bs.length;
      cy /= Bs.length;
      falling.push({ Bs, Os, L: s.pts.map((p) => p.l), cx, cy, x: 0, y: 0, vx: rand(-15, 15), vy: rand(-20, 10), a: 0, va: rand(-0.9, 0.9), an: s.an, t: 0 });
    };

    // Landing on the ground: flatten it and draw it into the pile
    const land = (f) => {
      const an = f.an;
      const tr = (p) => {
        const dx = p[0] - f.cx;
        const dy = p[1] - f.cy;
        const c = Math.cos(f.a);
        const s = Math.sin(f.a);
        return [f.cx + f.x + dx * c - dy * s, f.cy + f.y + dx * s + dy * c];
      };
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const p of [...f.Bs, ...f.Os].map(tr)) {
        x0 = Math.min(x0, p[0]);
        x1 = Math.max(x1, p[0]);
      }
      const g = an.pile.g;
      // Split a wide blanket into several mounds of varying height; the pile grows taller over time
      const parts = Math.max(1, Math.round((x1 - x0) / 46));
      const pw = (x1 - x0) / parts;
      for (let q = 0; q < parts; q++) {
        const mx = x0 + pw * (q + 0.5) + rand(-6, 6);
        const hw = pw * 0.5 + rand(6, 14);
        const bi = clamp(Math.floor(mx / 10), 0, an.heights.length - 1);
        const top = Math.min(an.heights[bi], 54);
        const base = FY + 8 - top * 0.8;
        const thick = rand(14, 24);
        if (top < 4) {
          g.fillStyle = 'rgba(30,20,10,0.22)';
          g.beginPath();
          g.ellipse(mx, base + 1, hw + 4, 4.5, 0, 0, TAU);
          g.fill();
        }
        const heap = [];
        const n = Math.round((hw * thick) / 8);
        for (let i = 0; i < n; i++) {
          const u = rand(-1, 1);
          const h = Math.sqrt(1 - u * u) * thick;
          heap.push([mx + u * hw, base - Math.random() * h, rand(4.5, 7.5), Math.random() < 0.3]);
        }
        heap.sort((p1, p2) => p1[1] - p2[1]);
        for (const [x, y, r, outer] of heap) g.drawImage(outer ? an.lump : an.innerLump, x - r * 1.4, y - r * 1.4, r * 2.8, r * 2.8);
        for (let bb = Math.floor((mx - hw) / 10); bb <= Math.floor((mx + hw) / 10); bb++) {
          if (bb < 0 || bb >= an.heights.length) continue;
          const u = ((bb + 0.5) * 10 - mx) / hw;
          if (Math.abs(u) < 1) an.heights[bb] = Math.max(an.heights[bb], top + Math.sqrt(1 - u * u) * thick * 0.6);
        }
        for (let i = 0; i < 2; i++) tufts.push({ x: mx + rand(-hw, hw) * 0.6, y: base - thick, vx: rand(-40, 40), vy: rand(-70, -20), r: rand(2, 4), t: 0, an, land: base - thick * 0.5, puff: true });
      }
      thud(clamp((x1 - x0) / 200, 0.25, 0.7));
      api.haptic(8);
    };

    /* ---------- Interaction ---------- */
    let pid = null;
    let pos = { x: 70, y: FY + 6 }; // Clipper position (world)
    let ang = -0.5;
    let lift = true;
    let lastT = 0;
    let speed = 0;
    let idle = 0;
    let phase = 'play'; // play → shake → swap → play … → end
    let pt = 0;
    let shakeX = 0;
    let shakeR = 0;
    let swapX = 0;
    let blink = 0;
    let blinkIn = rand(2, 4);
    let tickleAt = -9;
    let clock = 0;
    let doneTimer = 0;
    let buzzT = 0;
    const timers = [];

    const advance = (a, b) => {
      const an = animals[ai];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len > 1.5) {
        const target = Math.atan2(dy, dx);
        let d = target - ang;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        ang += d * clamp(len / 30, 0.08, 0.35);
      }
      if (phase !== 'play') return;
      const n = Math.max(1, Math.ceil(len / 4));
      for (let i = 1; i <= n; i++) {
        const x = lerp(a.x, b.x, i / n);
        const y = lerp(a.y, b.y, i / n);
        const got = stamp(an, x, y, dx / n, dy / n);
        cutNow += got;
        if (got) {
          noCut = 0;
          if (len > 0.5) {
            if (!strip) startStrip(x, y, dx, dy, an);
            else {
              const l = len || 1;
              const dot = (dx / l) * strip.dir[0] + (dy / l) * strip.dir[1];
              const last = strip.pts[strip.pts.length - 1];
              if (dot < -0.2) {
                detach();
                startStrip(x, y, dx, dy, an);
              } else if (Math.hypot(x - last.x, y - last.y) >= 5) {
                strip.pts.push(mkPt(x, y));
                strip.dir = [lerp(strip.dir[0], dx / l, 0.3), lerp(strip.dir[1], dy / l, 0.3)];
                if (strip.pts.length > 34) {
                  detach();
                  startStrip(x, y, dx, dy, an);
                }
              }
            }
          }
        } else {
          noCut += len / n;
          if (noCut > 26) detach();
        }
      }
      // Shearing near the face: a blink and a small call
      const H = an.A.head;
      if (Math.hypot(b.x - H.x, b.y - H.y) < H.r && clock - tickleAt > 1.4) {
        tickleAt = clock;
        blink = 0.25;
        call(an.kind, 0.45);
      }
      dirty = true;
      if (an.done >= an.need * GOAL) finishAnimal();
    };

    const finishAnimal = () => {
      const an = animals[ai];
      detach();
      phase = 'shake';
      pt = 0;
      motor?.set(0, false);
      // Leftover stray wool shakes off
      for (let i = 0; i < 26; i++) {
        const id = an.cells[Math.floor(Math.random() * an.cells.length)];
        if (an.cut[id] && Math.random() < 0.7) continue;
        const x = an.bx + ((id % an.GX) + 0.5) * an.CS;
        const y = an.by + (Math.floor(id / an.GX) + 0.5) * an.CS;
        tufts.push({ x, y, vx: rand(-90, 90), vy: rand(-120, -20), r: rand(4, 7), t: 0, an, land: FY + rand(-2, 10) });
      }
      timers.push(setTimeout(() => call(an.kind, 1), 160));
      api.haptic([10, 40, 10]);
      if (ai === animals.length - 1) doneTimer = setTimeout(() => api.done(), 650);
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (pid !== null) return;
        pid = p.id;
        ensureAudio();
        motor.power(true);
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        lift = false;
        lastT = e.timeStamp;
        const w = toWorld(p);
        pos = w;
        idle = 0;
        api.haptic(6);
        advance(w, w);
      },
      move(p, held, e) {
        if (!held && e.pointerType === 'mouse' && pid === null) {
          const w = toWorld(p);
          advanceAngle(pos, w);
          pos = w;
          lift = true;
          dirty = true;
          return;
        }
        if (!held || p.id !== pid) return;
        const dt = Math.max(1, e.timeStamp - lastT) / 1000;
        lastT = e.timeStamp;
        const w = toWorld(p);
        speed = lerp(speed, Math.min((Math.hypot(w.x - pos.x, w.y - pos.y) * k) / dt, 3000), 0.3);
        if (Math.hypot(w.x - pos.x, w.y - pos.y) > 0.3) idle = 0;
        advance(pos, w);
        pos = w;
      },
      up(p, e) {
        if (p.id !== pid) return;
        pid = null;
        lift = e.pointerType === 'mouse';
        motor?.power(false);
        detach();
        dirty = true;
      },
    });
    const advanceAngle = (a, b) => {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1.5) return;
      let d = Math.atan2(b.y - a.y, b.x - a.x) - ang;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      ang += d * clamp(len / 40, 0.05, 0.25);
    };

    /* ---------- Drawing ---------- */
    const drawLayer = (L, alpha = 1) => {
      if (alpha <= 0) return;
      ctx.globalAlpha = alpha;
      ctx.drawImage(L.c, L.x, L.y, L.w, L.h);
      ctx.globalAlpha = 1;
    };

    // A sheared piece of wool: soft-edged base color + curls that follow the peel position; map flattens it into the pile
    const fleeceMat = (g, Bs, Os, L, an, map) => {
      const P = map ? (p) => map(p) : (p) => p;
      const poly = (dx = 0, dy = 0) => {
        g.beginPath();
        Bs.forEach((p, i) => {
          const q = P(p);
          if (i) g.lineTo(q[0] + dx, q[1] + dy); else g.moveTo(q[0] + dx, q[1] + dy);
        });
        for (let i = Os.length - 1; i >= 0; i--) {
          const q = P(Os[i]);
          g.lineTo(q[0] + dx, q[1] + dy);
        }
        g.closePath();
      };
      g.lineJoin = 'round';
      g.lineCap = 'round';
      if (!map) {
        poly(2.5, 5);
        g.fillStyle = 'rgba(40,25,10,0.2)';
        g.fill();
      }
      poly();
      g.fillStyle = rgb(an.A.wool.inner, 1, 0.93);
      g.strokeStyle = g.fillStyle;
      g.lineWidth = CW * 0.18;
      g.fill();
      g.stroke();
      // Fold line: a faint crease shadow
      if (!map) {
        g.beginPath();
        Bs.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.strokeStyle = 'rgba(70,45,20,0.28)';
        g.lineWidth = 3;
        g.stroke();
      }
      for (let i = 0; i < Bs.length; i++) {
        const b = Bs[i];
        const o = Os[i];
        for (const [vv, r, outer, jx, jy] of L[i]) {
          const q = P([lerp(b[0], o[0], vv) + jx, lerp(b[1], o[1], vv) + jy]);
          g.drawImage(outer ? an.lump : an.innerLump, q[0] - r * 1.4, q[1] - r * 1.4, r * 2.8, r * 2.8);
        }
      }
    };

    const drawAnimal = (an, dx) => {
      ctx.save();
      ctx.translate(dx, 0);
      // Shadow on the mat
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(an.A.mid + 4, FY + 2, 118, 11, 0, 0, TAU);
      ctx.fill();
      if (an === animals[ai] && (shakeX || shakeR)) {
        ctx.translate(210, FY);
        ctx.rotate(shakeR);
        ctx.translate(-210 + shakeX, -FY);
      }
      drawLayer(an.legs);
      drawLayer(an.skin);
      ctx.save();
      ctx.globalAlpha = 0.4 * an.fade;
      ctx.drawImage(an.shadow.c, an.shadow.x + 2, an.shadow.y + 4, an.shadow.w, an.shadow.h);
      ctx.restore();
      drawLayer(an.fleece, an.fade);
      if (strip && strip.an === an && strip.pts.length > 1) {
        const { Bs, Os } = geom(strip, false);
        fleeceMat(ctx, Bs, Os, strip.pts.map((p) => p.l), an);
      }
      drawLayer(an.head);
      // Eyes (they blink)
      const shut = blink > 0 && an === animals[ai];
      for (const [x, y, r] of EYES[an.kind]) {
        if (shut) {
          ctx.strokeStyle = '#3a2a22';
          ctx.lineWidth = 1.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(x, y - r * 0.2, r, 0.2, Math.PI - 0.2);
          ctx.stroke();
        } else {
          ctx.fillStyle = '#2a201b';
          ctx.beginPath();
          ctx.ellipse(x, y, r * 0.9, r * 1.12, 0, 0, TAU);
          ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.beginPath();
          ctx.arc(x - r * 0.3, y - r * 0.42, r * 0.34, 0, TAU);
          ctx.fill();
          if (an.kind === 'alpaca') {
            ctx.strokeStyle = '#2a201b';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            for (let i = 0; i < 3; i++) {
              const a = -2.3 + i * 0.45;
              ctx.moveTo(x + Math.cos(a) * r * 1.05, y + Math.sin(a) * r * 1.2);
              ctx.lineTo(x + Math.cos(a) * r * 1.6, y + Math.sin(a) * r * 1.75);
            }
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      drawLayer({ ...an.pile, x: an.pile.x + dx });
    };

    const draw = () => {
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      v.clear();
      ctx.setTransform(d * k, 0, 0, d * k, d * ox, d * oy);
      drawLayer(floor);
      if (phase === 'swap') {
        drawAnimal(animals[0], swapX);
        drawAnimal(animals[1], swapX + WW);
      } else {
        drawAnimal(animals[ai], 0);
      }
      for (const f of falling) {
        ctx.save();
        ctx.translate(f.cx + f.x, f.cy + f.y);
        ctx.rotate(f.a);
        ctx.translate(-f.cx, -f.cy);
        fleeceMat(ctx, f.Bs, f.Os, f.L, f.an);
        ctx.restore();
      }
      for (const t of tufts) {
        const a = t.puff ? Math.max(0, 1 - t.t / 0.6) : 1;
        if (a <= 0) continue;
        ctx.globalAlpha = a;
        const r = t.r;
        ctx.drawImage(t.puff ? t.an.innerLump : t.an.lump, t.x - r * 1.4, t.y - r * 1.4, r * 2.8, r * 2.8);
      }
      ctx.globalAlpha = 1;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      if (pid !== null && !reducedMotion) ctx.translate(rand(-0.5, 0.5), rand(-0.5, 0.5));
      ctx.rotate(ang);
      drawClipper(ctx, pid !== null, lift);
      ctx.restore();
    };

    /* ---------- Loop ---------- */
    const stopLoop = loop((dt) => {
      clock += dt;
      const held = pid !== null;
      speed *= Math.exp(-dt * (held ? 4 : 12));
      let anim = held;
      const sp = clamp(speed / 1200, 0, 1);
      if (motor) motor.set(sp, cutNow > 0);
      if (cutNow > 0) {
        buzzT -= dt;
        if (buzzT <= 0) {
          api.haptic(4);
          buzzT = 0.08;
        }
      }
      cutNow = 0;
      if (held && phase === 'play') {
        idle += dt;
        if (idle > 0.4 && strip) detach();
      }

      // Blinking
      blinkIn -= dt;
      if (blinkIn <= 0) {
        blink = 0.14;
        blinkIn = rand(2.5, 5);
      }
      if (blink > 0) {
        blink -= dt;
        anim = true;
        if (blink <= 0) dirty = true;
      }

      // Falling wool blankets
      for (let i = falling.length - 1; i >= 0; i--) {
        const f = falling[i];
        f.t += dt;
        f.vy += 1500 * dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.a += f.va * dt;
        let maxY = -Infinity;
        for (const p of f.Os) maxY = Math.max(maxY, p[1] - f.cy);
        if (f.cy + f.y + Math.abs(maxY) * 0.6 >= FY - 4) {
          land(f);
          falling.splice(i, 1);
        }
        anim = true;
      }
      for (let i = tufts.length - 1; i >= 0; i--) {
        const t = tufts[i];
        t.t += dt;
        t.vy += (t.puff ? 160 : 900) * dt;
        t.vx *= Math.exp(-dt * 2);
        t.x += t.vx * dt;
        t.y += t.vy * dt;
        if (t.puff ? t.t > 0.6 : t.y >= t.land) {
          if (!t.puff) {
            const r = t.r;
            t.an.pile.g.drawImage(t.an.lump, t.x - r * 1.4, t.land - r * 1.4, r * 2.8, r * 2.8);
          }
          tufts.splice(i, 1);
        }
        anim = true;
      }

      if (phase === 'shake') {
        pt += dt;
        anim = true;
        const an = animals[ai];
        an.fade = Math.max(0, 1 - pt / 0.35);
        if (!reducedMotion) {
          const q = clamp(pt / 0.75, 0, 1);
          const amp = (1 - q) ** 1.5;
          shakeX = Math.sin(pt * TAU * 7) * 6 * amp;
          shakeR = Math.sin(pt * TAU * 7 + 0.6) * 0.025 * amp;
        }
        if (pt > 0.75) {
          shakeX = 0;
          shakeR = 0;
        }
        if (pt > 1.05 && ai < animals.length - 1) {
          phase = 'swap';
          pt = 0;
          api.sfx.swish({ dur: 0.5, gain: 0.25, from: 500, to: 1600 });
        } else if (pt > 1.05) {
          phase = 'end';
        }
      } else if (phase === 'swap') {
        pt += dt;
        anim = true;
        const q = clamp(pt / 0.7, 0, 1);
        swapX = -WW * ease.inOutSine(q);
        if (q >= 1) {
          swapX = 0;
          ai += 1;
          phase = 'play';
          falling.length = 0;
          dirty = true;
        }
      }

      if (!dirty && !anim) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      timers.forEach(clearTimeout);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      motor?.stop();
      v.destroy();
    };
  },
};
