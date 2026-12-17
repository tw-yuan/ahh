import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Zen garden: drag a multi-tine rake across the sand to draw parallel grooves; near a stone, the grooves curve into concentric rings. Once 80% is raked, the whole pattern glows softly.
// The sand is a height map lit per cell by slope, so the grooves show light, shadow, and depth.

const TOP = 76;
const SIDE = 16;
const GOAL = 0.8;
const TAU = Math.PI * 2;
const TEETH = 5;
const RINGS = 3;

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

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
  // Sand grain envelope: very dense, very short
  const gr = 8000;
  const grain = ac.createBuffer(1, gr, gr);
  const gd = grain.getChannelData(0);
  for (let k = 0; k < 340; k++) {
    const at = Math.floor(Math.random() * gr);
    const amp = 0.05 * 14 ** (Math.random() ** 1.5);
    const tau = gr * rand(0.0012, 0.003);
    for (let j = 0; j < tau * 5; j++) gd[(at + j) % gr] += amp * Math.exp(-j / tau);
  }
  let mx = 0;
  for (let i = 0; i < gr; i++) mx = Math.max(mx, gd[i]);
  for (let i = 0; i < gr; i++) gd[i] /= mx;
  bufs = { ac, pink, grain };
  return bufs;
}

// Sand hiss: pink noise band-passed at 2–5kHz + grain AM, volume follows speed
function sandVoice(ac, out, b) {
  const src = ac.createBufferSource();
  src.buffer = b.pink;
  src.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2600;
  bp.Q.value = 0.9;
  const vca = ac.createGain();
  vca.gain.value = 0.4;
  const am = ac.createBufferSource();
  am.buffer = b.grain;
  am.loop = true;
  const amg = ac.createGain();
  amg.gain.value = 0.9;
  const lvl = ac.createGain();
  lvl.gain.value = 0;
  // A lower "hiss" layer underneath keeps the sound from getting too sharp
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 900;
  const lg = ac.createGain();
  lg.gain.value = 0.35;
  am.connect(amg).connect(vca.gain);
  src.connect(bp).connect(vca).connect(lvl).connect(out);
  src.connect(lp).connect(lg).connect(lvl);
  src.start(0, rand(0, 1.9));
  am.start(0, rand(0, 0.9));
  return {
    set(level, hz, rate) {
      const t = ac.currentTime;
      lvl.gain.setTargetAtTime(level, t, 0.04);
      bp.frequency.setTargetAtTime(hz, t, 0.05);
      am.playbackRate.setTargetAtTime(rate, t, 0.05);
    },
    stop() {
      lvl.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      setTimeout(() => {
        try { src.stop(); am.stop(); } catch {}
        lvl.disconnect();
      }, 200);
    },
  };
}

/* ---------- Static images: stones, wooden frame, sand grain ---------- */

function stoneShape(r) {
  const n = 14;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    pts.push([Math.cos(a) * r * rand(0.86, 1.04), Math.sin(a) * r * rand(0.8, 0.98)]);
  }
  const p = new Path2D();
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (i === 0) p.moveTo(m[0], m[1]);
    const c = pts[(i + 1) % n];
    const nm = [(c[0] + pts[(i + 2) % n][0]) / 2, (c[1] + pts[(i + 2) % n][1]) / 2];
    p.quadraticCurveTo(c[0], c[1], nm[0], nm[1]);
  }
  p.closePath();
  return p;
}

function drawStone(g, st) {
  const { x, y, r } = st;
  g.save();
  g.translate(x, y);
  // Shadow and impression on the sand
  const sh = g.createRadialGradient(r * 0.25, r * 0.35, r * 0.6, r * 0.25, r * 0.35, r * 1.45);
  sh.addColorStop(0, 'rgba(30,22,14,0.55)');
  sh.addColorStop(1, 'rgba(30,22,14,0)');
  g.fillStyle = sh;
  g.beginPath();
  g.arc(r * 0.25, r * 0.35, r * 1.45, 0, TAU);
  g.fill();
  g.rotate(st.rot);
  const body = g.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.1, 0, 0, r * 1.1);
  body.addColorStop(0, st.light);
  body.addColorStop(0.55, st.mid);
  body.addColorStop(1, st.dark);
  g.fillStyle = body;
  g.fill(st.path);
  g.save();
  g.clip(st.path);
  // Spots and veins on the stone
  for (let i = 0; i < r * 5; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,250,240,0.12)' : 'rgba(10,8,6,0.16)';
    g.beginPath();
    g.arc(rand(-r, r), rand(-r, r), rand(0.4, 1.4), 0, TAU);
    g.fill();
  }
  g.strokeStyle = 'rgba(20,16,12,0.25)';
  g.lineWidth = 1;
  for (let i = 0; i < 2; i++) {
    g.beginPath();
    const y0 = rand(-r * 0.5, r * 0.5);
    g.moveTo(-r, y0);
    g.bezierCurveTo(-r * 0.3, y0 + rand(-r, r) * 0.3, r * 0.3, y0 + rand(-r, r) * 0.3, r, y0 + rand(-r, r) * 0.3);
    g.stroke();
  }
  if (st.moss) {
    const m = g.createRadialGradient(-r * 0.2, -r * 0.55, 0, -r * 0.2, -r * 0.55, r * 0.75);
    m.addColorStop(0, 'rgba(110,128,72,0.85)');
    m.addColorStop(0.7, 'rgba(96,114,62,0.5)');
    m.addColorStop(1, 'rgba(96,114,62,0)');
    g.fillStyle = m;
    g.fillRect(-r, -r, r * 2, r * 2);
    for (let i = 0; i < r * 1.5; i++) {
      const a = rand(0, TAU);
      const d = Math.sqrt(Math.random()) * r * 0.55;
      g.fillStyle = Math.random() < 0.5 ? 'rgba(160,178,104,0.6)' : 'rgba(60,76,38,0.5)';
      g.beginPath();
      g.arc(-r * 0.2 + Math.cos(a) * d, -r * 0.55 + Math.sin(a) * d * 0.7, rand(0.6, 1.6), 0, TAU);
      g.fill();
    }
  }
  // Dark edge at the bottom (sunk into the sand)
  const rim = g.createLinearGradient(0, -r, 0, r);
  rim.addColorStop(0.6, 'rgba(0,0,0,0)');
  rim.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.fillStyle = rim;
  g.fillRect(-r * 1.2, -r * 1.2, r * 2.4, r * 2.4);
  g.restore();
  g.strokeStyle = 'rgba(255,248,236,0.18)';
  g.lineWidth = 1.2;
  g.stroke(st.path);
  g.restore();
}

// Wooden frame: dark wood outside, with the inner edge casting a shadow onto the sand
function drawFrame(g, W, H, F) {
  const hole = new Path2D();
  hole.rect(F, F, W - F * 2, H - F * 2);
  g.save();
  g.beginPath();
  g.roundRect(0, 0, W, H, 12);
  g.rect(F, F, W - F * 2, H - F * 2);
  g.clip('evenodd');
  const wood = g.createLinearGradient(0, 0, W, H);
  wood.addColorStop(0, '#5d4330');
  wood.addColorStop(0.5, '#4a3424');
  wood.addColorStop(1, '#3a281b');
  g.fillStyle = wood;
  g.fillRect(0, 0, W, H);
  // Wood grain
  g.lineWidth = 1;
  for (let i = 0; i < 70; i++) {
    const horiz = Math.random() < 0.5;
    g.strokeStyle = Math.random() < 0.6 ? `rgba(20,12,6,${rand(0.15, 0.3)})` : `rgba(220,180,130,${rand(0.05, 0.12)})`;
    g.beginPath();
    if (horiz) {
      const y = Math.random() < 0.5 ? rand(1, F - 1) : rand(H - F + 1, H - 1);
      g.moveTo(0, y);
      g.bezierCurveTo(W * 0.3, y + rand(-1.5, 1.5), W * 0.7, y + rand(-1.5, 1.5), W, y);
    } else {
      const x = Math.random() < 0.5 ? rand(1, F - 1) : rand(W - F + 1, W - 1);
      g.moveTo(x, 0);
      g.bezierCurveTo(x + rand(-1.5, 1.5), H * 0.3, x + rand(-1.5, 1.5), H * 0.7, x, H);
    }
    g.stroke();
  }
  // Corner joints
  g.strokeStyle = 'rgba(15,8,4,0.5)';
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(F, F);
  g.moveTo(W, 0);
  g.lineTo(W - F, F);
  g.moveTo(0, H);
  g.lineTo(F, H - F);
  g.moveTo(W, H);
  g.lineTo(W - F, H - F);
  g.stroke();
  g.restore();
  // Bevel highlight
  g.strokeStyle = 'rgba(255,220,170,0.18)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.roundRect(0.75, 0.75, W - 1.5, H - 1.5, 12);
  g.stroke();
  g.strokeStyle = 'rgba(0,0,0,0.5)';
  g.lineWidth = 1.5;
  g.strokeRect(F - 0.75, F - 0.75, W - F * 2 + 1.5, H - F * 2 + 1.5);
  // Inner shadow of the frame on the sand (light comes from the upper left, so the top and left edges are darker)
  g.save();
  g.clip(hole);
  const d = F * 1.1;
  const strips = [
    [F, F, W - F * 2, d, 0, F, 0, F + d, 0.42],
    [F, F, d, H - F * 2, F, 0, F + d, 0, 0.36],
    [F, H - F - d * 0.5, W - F * 2, d * 0.5, 0, H - F, 0, H - F - d * 0.5, 0.16],
    [W - F - d * 0.5, F, d * 0.5, H - F * 2, W - F, 0, W - F - d * 0.5, 0, 0.16],
  ];
  for (const [x, y, w, h, x0, y0, x1, y1, a] of strips) {
    const gr = g.createLinearGradient(x0, y0, x1, y1);
    gr.addColorStop(0, `rgba(20,12,6,${a})`);
    gr.addColorStop(1, 'rgba(20,12,6,0)');
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
  }
  g.restore();
}

// Rake (local coords: the crossbar center is at the origin, and the pull direction is +x)
function drawRake(g, s, L, run) {
  const bar = L + s * 0.35;
  const hl = L * 2.4;
  // Shadow
  g.save();
  g.translate(s * 0.35, s * 0.55);
  g.fillStyle = 'rgba(20,12,6,0.28)';
  g.beginPath();
  g.roundRect(-s * 0.28, -bar, s * 0.56, bar * 2, s * 0.25);
  g.fill();
  const hs = g.createLinearGradient(0, 0, hl, 0);
  hs.addColorStop(0, 'rgba(20,12,6,0.25)');
  hs.addColorStop(1, 'rgba(20,12,6,0)');
  g.fillStyle = hs;
  g.fillRect(0, -s * 0.2, hl, s * 0.4);
  g.restore();
  // Tines: small wooden pegs showing behind the crossbar
  for (let j = 0; j < TEETH; j++) {
    const u = (j - (TEETH - 1) / 2) * s;
    g.fillStyle = '#5a3f28';
    g.beginPath();
    g.roundRect(-s * 0.62, u - s * 0.11, s * 0.5, s * 0.22, s * 0.1);
    g.fill();
  }
  // Handle: extends in the pull direction and fades with distance (angling up out of view)
  const hg = g.createLinearGradient(0, 0, hl, 0);
  hg.addColorStop(0, 'rgba(178,140,92,1)');
  hg.addColorStop(0.65, 'rgba(178,140,92,0.85)');
  hg.addColorStop(1, 'rgba(178,140,92,0)');
  g.fillStyle = hg;
  g.beginPath();
  g.roundRect(0, -s * 0.19, hl, s * 0.38, s * 0.19);
  g.fill();
  const hh = g.createLinearGradient(0, 0, hl, 0);
  hh.addColorStop(0, 'rgba(255,236,200,0.4)');
  hh.addColorStop(1, 'rgba(255,236,200,0)');
  g.fillStyle = hh;
  g.fillRect(0, -s * 0.12, hl, s * 0.07);
  // Crossbar
  const wood = g.createLinearGradient(-s * 0.28, 0, s * 0.28, 0);
  wood.addColorStop(0, '#9a7246');
  wood.addColorStop(0.45, '#c59c66');
  wood.addColorStop(1, '#7d5a34');
  g.fillStyle = wood;
  g.beginPath();
  g.roundRect(-s * 0.28, -bar, s * 0.56, bar * 2, s * 0.25);
  g.fill();
  g.strokeStyle = 'rgba(60,38,20,0.5)';
  g.lineWidth = 0.8;
  g.stroke();
  g.fillStyle = '#6b4c2e';
  g.beginPath();
  g.arc(0, 0, s * 0.2, 0, TAU);
  g.fill();
  if (run) {
    g.fillStyle = 'rgba(255,240,210,0.25)';
    g.fillRect(-s * 0.2, -bar + s * 0.2, s * 0.1, bar * 2 - s * 0.4);
  }
}

export default {
  id: 'zen-rake',
  label: 'Zen garden',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="31" cy="30" r="5"/><path d="M31 19a11 11 0 0 1 0 22" opacity=".55"/><path d="M5 12h26M5 19h17M5 26h13M5 33h14" opacity=".55"/><path d="M38 6v14M38 13h7"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const bottom = 24 + safeInsets().bottom;
    const availW = () => v.w - SIDE * 2;
    const availH = () => v.h - TOP - bottom;
    const W = Math.round(clamp(availW(), 200, 760));
    const H = Math.round(clamp(availH(), 200, 900));
    const F = Math.round(clamp(Math.min(W, H) * 0.045, 12, 22)); // frame width
    const SW = W - F * 2;
    const SH = H - F * 2;
    const s = clamp(Math.min(SW, SH) * 0.036, 9, 16); // tine spacing
    const L = (TEETH * s) / 2; // rake half-width
    const A = s * 0.17; // groove depth
    const RES = clamp(v.dpr, 1, 2);

    /* ---------- Height map ---------- */
    const c = Math.max(2, Math.sqrt((SW * SH) / 90000));
    const GW = Math.ceil(SW / c);
    const GH = Math.ceil(SH / c);
    const N = GW * GH;
    const h = new Float32Array(N);
    const vig = new Float32Array(N);
    const grain = new Float32Array(N);
    const stoneMask = new Uint8Array(N);
    const ringW = new Float32Array(N);
    const ringH = new Float32Array(N);
    // Flat sand with very gentle undulation
    {
      const ph = [rand(0, TAU), rand(0, TAU), rand(0, TAU)];
      for (let j = 0; j < GH; j++) {
        for (let i = 0; i < GW; i++) {
          const id = j * GW + i;
          const x = i * c;
          const y = j * c;
          h[id] = A * 0.25 * (Math.sin(x * 0.013 + ph[0]) * Math.cos(y * 0.011 + ph[1]) + 0.5 * Math.sin((x + y) * 0.021 + ph[2])) + rand(-0.04, 0.04) * A;
          const dx = (i / GW - 0.5) * 2;
          const dy = (j / GH - 0.5) * 2;
          vig[id] = 1 - 0.22 * Math.min(1, (dx * dx * 0.8 + dy * dy * 0.8) ** 1.3);
          grain[id] = rand(-7, 7);
        }
      }
    }

    // Stones: two or three, spaced apart and away from the edges
    const stones = [];
    {
      const count = Math.random() < 0.5 ? 2 : 3;
      const m = Math.min(SW, SH);
      for (let tries = 0; tries < 400 && stones.length < count; tries++) {
        const r = clamp(m * rand(0.065, 0.11), 18, 64);
        const zone = r + RINGS * s;
        const x = F + rand(zone + s, SW - zone - s);
        const y = F + rand(zone + s, SH - zone - s);
        if (stones.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + RINGS * s * 2 + s * 2)) continue;
        const tone = rand(0.85, 1.1);
        const t = (k) => `rgb(${(k[0] * tone) | 0},${(k[1] * tone) | 0},${(k[2] * tone) | 0})`;
        stones.push({ x, y, r, rot: rand(0, TAU), path: stoneShape(r), moss: Math.random() < 0.5, light: t([150, 144, 134]), mid: t([96, 92, 86]), dark: t([48, 45, 42]) });
      }
    }
    // Nearest stone for each cell: sand under a stone stays fixed, and the ring around it uses concentric grooves
    const Z = RINGS * s;
    for (let j = 0; j < GH; j++) {
      for (let i = 0; i < GW; i++) {
        const id = j * GW + i;
        const x = F + (i + 0.5) * c;
        const y = F + (j + 0.5) * c;
        let best = 0;
        for (const st of stones) {
          const d = Math.hypot(x - st.x, y - st.y);
          if (d < st.r * 0.9) stoneMask[id] = 1;
          const w = smooth(st.r + Z + s * 0.35, st.r + Z - s * 0.35, d);
          if (w > best) {
            best = w;
            const u = Math.max(0, d - st.r);
            ringH[id] = -A * Math.cos((TAU * (u - s * 0.5)) / s);
          }
        }
        ringW[id] = best;
      }
    }

    // Coverage: cells sized by tine spacing; areas under stones don't count
    const CG = s;
    const CX = Math.ceil(SW / CG);
    const CY = Math.ceil(SH / CG);
    const raked = new Uint8Array(CX * CY);
    const countable = new Uint8Array(CX * CY);
    let need = 0;
    let got = 0;
    for (let j = 0; j < CY; j++) {
      for (let i = 0; i < CX; i++) {
        const x = F + (i + 0.5) * CG;
        const y = F + (j + 0.5) * CG;
        if (stones.some((st) => Math.hypot(x - st.x, y - st.y) < st.r * 0.9)) continue;
        countable[j * CX + i] = 1;
        need++;
      }
    }

    /* ---------- Sand lighting ---------- */
    const sandC = document.createElement('canvas');
    sandC.width = GW;
    sandC.height = GH;
    const sandG = sandC.getContext('2d');
    const img = sandG.createImageData(GW, GH);
    const px = img.data;
    const LX = -0.5;
    const LY = -0.6;
    const LZ = 0.62;
    const LN = Math.hypot(LX, LY, LZ);
    const base = [214, 201, 178];
    const lam = new Float32Array(N);
    let dirty = { x0: 0, y0: 0, x1: GW - 1, y1: GH - 1 };
    const shade = (x0, y0, x1, y1) => {
      x0 = Math.max(0, x0);
      y0 = Math.max(0, y0);
      x1 = Math.min(GW - 1, x1);
      y1 = Math.min(GH - 1, y1);
      const k2 = 1 / (2 * c);
      for (let j = y0; j <= y1; j++) {
        const jm = Math.max(0, j - 1) * GW;
        const jp = Math.min(GH - 1, j + 1) * GW;
        const jr = j * GW;
        for (let i = x0; i <= x1; i++) {
          const id = jr + i;
          const nx = -(h[jr + Math.min(GW - 1, i + 1)] - h[jr + Math.max(0, i - 1)]) * k2;
          const ny = -(h[jp + i] - h[jm + i]) * k2;
          const l = (nx * LX + ny * LY + LZ) / (Math.sqrt(nx * nx + ny * ny + 1) * LN);
          lam[id] = l;
          const sh = (0.3 + 0.82 * Math.max(0, l)) * (1 + h[id] * 0.05 / A) * vig[id];
          const o = id * 4;
          px[o] = base[0] * sh + grain[id];
          px[o + 1] = base[1] * sh + grain[id];
          px[o + 2] = base[2] * sh + grain[id] * 0.8;
          px[o + 3] = 255;
        }
      }
      sandG.putImageData(img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
      if (glow) paintGlow(x0, y0, x1, y1);
    };
    // Glow layer after completion: slopes facing the light glow brighter
    let glow = null;
    let glowC = null;
    const paintGlow = (x0, y0, x1, y1) => {
      for (let j = y0; j <= y1; j++) {
        for (let i = x0; i <= x1; i++) {
          const id = j * GW + i;
          glow.data[id * 4 + 3] = clamp((lam[id] - 0.66) * 3.2, 0, 1) ** 1.4 * 255 * vig[id];
        }
      }
      glowC.getContext('2d').putImageData(glow, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    };
    shade(0, 0, GW - 1, GH - 1);
    dirty = null;

    // Static top layer: sand grain, stones, wooden frame
    const top = document.createElement('canvas');
    top.width = Math.ceil(W * RES);
    top.height = Math.ceil(H * RES);
    {
      const g = top.getContext('2d');
      g.scale(RES, RES);
      for (let i = 0; i < SW * SH * 0.035; i++) {
        g.fillStyle = Math.random() < 0.55 ? `rgba(255,252,240,${rand(0.08, 0.22)})` : `rgba(60,48,34,${rand(0.08, 0.2)})`;
        g.fillRect(F + Math.random() * SW, F + Math.random() * SH, rand(0.6, 1.3), rand(0.6, 1.3));
      }
      for (const st of stones) drawStone(g, st);
      drawFrame(g, W, H, F);
    }
    // Shadow on the table (low res)
    const SP = 50;
    const shadowC = document.createElement('canvas');
    shadowC.width = Math.ceil((W + SP * 2) / 4);
    shadowC.height = Math.ceil((H + SP * 2) / 4);
    {
      const g = shadowC.getContext('2d');
      g.scale(0.25, 0.25);
      g.shadowColor = 'rgba(0,0,0,0.65)';
      g.shadowBlur = 7;
      g.shadowOffsetY = 3;
      g.fillStyle = '#000';
      g.beginPath();
      g.roundRect(SP, SP + 4, W, H, 12);
      g.fill();
    }

    /* ---------- Layout ---------- */
    let k = 1;
    let rot = false;
    let cx = 0;
    let cy = 0;
    let redraw = true;
    let touched = false;
    let removeHint = null;
    const toScreen = (x, y) => (rot
      ? { x: cx - (y - H / 2) * k, y: cy + (x - W / 2) * k }
      : { x: cx + (x - W / 2) * k, y: cy + (y - H / 2) * k });
    const toWorld = (p) => (rot
      ? { x: W / 2 + (p.y - cy) / k, y: H / 2 - (p.x - cx) / k }
      : { x: W / 2 + (p.x - cx) / k, y: H / 2 + (p.y - cy) / k });
    const setWorld = () => {
      const d = v.dpr;
      if (rot) ctx.setTransform(0, d * k, -d * k, 0, d * (cx + (H * k) / 2), d * (cy - (W * k) / 2));
      else ctx.setTransform(d * k, 0, 0, d * k, d * (cx - (W * k) / 2), d * (cy - (H * k) / 2));
    };

    // Place the rake at the hint start point first
    let pos = { x: F + SW * 0.22, y: F + SH * 0.5 };
    let dir = { x: 1, y: 0 };
    const layout = () => {
      const aw = availW();
      const ah = availH();
      const k0 = Math.min(aw / W, ah / H);
      const k1 = Math.min(aw / H, ah / W);
      rot = k1 > k0 * 1.15;
      k = Math.max(0.2, rot ? k1 : k0);
      cx = v.w / 2;
      cy = TOP + ah / 2;
      redraw = true;
      if (!touched) {
        removeHint?.();
        const a = toScreen(F + SW * 0.22, F + SH * 0.5);
        const b = toScreen(F + SW * 0.78, F + SH * 0.5);
        removeHint = api.hint({ x: a.x, y: a.y, toX: b.x, toY: b.y });
      }
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */
    let ac = null;
    let voice = null;
    const ensureAudio = () => {
      if (voice) return;
      ac = audioContext();
      voice = sandVoice(ac, audioOut(), buffers(ac));
    };

    /* ---------- Raking ---------- */
    let gained = 0;
    const markDirty = (i0, j0, i1, j1) => {
      if (!dirty) dirty = { x0: i0, y0: j0, x1: i1, y1: j1 };
      else {
        dirty.x0 = Math.min(dirty.x0, i0);
        dirty.y0 = Math.min(dirty.y0, j0);
        dirty.x1 = Math.max(dirty.x1, i1);
        dirty.y1 = Math.max(dirty.y1, j1);
      }
    };

    // Stamp the rake at (x, y): use the groove profile across the rake, and switch to a concentric profile around stones
    const stamp = (x, y, d) => {
      const nx = -d.y;
      const ny = d.x;
      const ext = L + s * 0.5;
      const th = c * 1.3;
      const bx = Math.abs(nx) * ext + Math.abs(d.x) * th;
      const by = Math.abs(ny) * ext + Math.abs(d.y) * th;
      const i0 = Math.max(0, Math.floor((x - bx - F) / c));
      const i1 = Math.min(GW - 1, Math.ceil((x + bx - F) / c));
      const j0 = Math.max(0, Math.floor((y - by - F) / c));
      const j1 = Math.min(GH - 1, Math.ceil((y + by - F) / c));
      if (i0 > i1 || j0 > j1) return;
      const u0 = TEETH % 2 ? 0 : s / 2;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = j * GW + i;
          if (stoneMask[id]) continue;
          const rx = F + (i + 0.5) * c - x;
          const ry = F + (j + 0.5) * c - y;
          const along = rx * d.x + ry * d.y;
          const across = rx * nx + ry * ny;
          if (Math.abs(along) > th || Math.abs(across) > ext) continue;
          const edge = Math.abs(across) <= L ? 1 : 1 - smooth(L, ext, Math.abs(across));
          const straight = -A * Math.cos((TAU * (across - u0)) / s);
          const target = lerp(straight, ringH[id], ringW[id]);
          h[id] = lerp(h[id], target, edge);
          if (Math.abs(across) <= L) {
            const ci = Math.floor(((i + 0.5) * c) / CG);
            const cj = Math.floor(((j + 0.5) * c) / CG);
            const cid = cj * CX + ci;
            if (countable[cid] && !raked[cid]) {
              raked[cid] = 1;
              got++;
              gained++;
            }
          }
        }
      }
      markDirty(i0 - 1, j0 - 1, i1 + 1, j1 + 1);
    };

    let pid = null;
    let last = null;
    let lastT = 0;
    let speed = 0;
    let onStone = false;
    let phase = 'play';
    let ft = 0;
    let doneTimer = 0;
    let buzzT = 0;

    const inStone = (p) => stones.some((st) => Math.hypot(p.x - st.x, p.y - st.y) < st.r * 0.85);

    const sweep = (a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.01) return;
      const n = Math.max(1, Math.ceil(len / (c * 0.8)));
      for (let q = 1; q <= n; q++) {
        // The direction slowly turns to follow movement, and turns faster on sharp turns
        const mx = dx / len;
        const my = dy / len;
        const dot = dir.x * mx + dir.y * my;
        const t = clamp(len / n / (L * (dot < -0.2 ? 0.4 : 0.9)), 0.02, 0.6);
        let nx = lerp(dir.x, mx, t);
        let ny = lerp(dir.y, my, t);
        const nl = Math.hypot(nx, ny) || 1;
        nx /= nl;
        ny /= nl;
        dir = { x: nx, y: ny };
        stamp(lerp(a.x, b.x, q / n), lerp(a.y, b.y, q / n), dir);
      }
      const st = inStone(b);
      if (st && !onStone) {
        api.sfx.tick({ pitch: 1.5, gain: 0.35 });
        api.haptic(10);
      }
      onStone = st;
      if (phase === 'play' && got >= need * GOAL) finish();
    };

    const finish = () => {
      phase = 'glow';
      ft = 0;
      glowC = document.createElement('canvas');
      glowC.width = GW;
      glowC.height = GH;
      glow = glowC.getContext('2d').createImageData(GW, GH);
      for (let id = 0; id < N; id++) {
        glow.data[id * 4] = 255;
        glow.data[id * 4 + 1] = 236;
        glow.data[id * 4 + 2] = 196;
      }
      paintGlow(0, 0, GW - 1, GH - 1);
      api.haptic([8, 40, 8]);
      doneTimer = setTimeout(() => api.done(), 450);
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (pid !== null) return;
        pid = p.id;
        ensureAudio();
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        lastT = e.timeStamp;
        last = toWorld(p);
        pos = last;
        onStone = inStone(last);
        // A tap in place also leaves a row of tine marks with a rustle
        stamp(last.x, last.y, dir);
        if (!onStone) api.sfx.crunch({ gain: 0.18, grains: 4, dur: 0.05 });
        redraw = true;
      },
      move(p, held, e) {
        if (!held || p.id !== pid) return;
        const dt = Math.max(1, e.timeStamp - lastT) / 1000;
        lastT = e.timeStamp;
        const w = toWorld(p);
        speed = lerp(speed, Math.min((Math.hypot(w.x - last.x, w.y - last.y) * k) / dt, 3000), 0.3);
        sweep(last, w);
        last = w;
        pos = w;
        redraw = true;
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
        redraw = true;
      },
    });

    /* ---------- Drawing ---------- */
    const draw = () => {
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      v.clear();
      setWorld();
      ctx.drawImage(shadowC, -SP, -SP, W + SP * 2, H + SP * 2);
      ctx.drawImage(sandC, F, F, GW * c, GH * c);
      if (glowC) {
        const q = ft;
        const a = reducedMotion ? 0.35 : q < 0.5 ? (q / 0.5) * 0.75 : lerp(0.75, 0.4, clamp((q - 0.5) / 0.9, 0, 1));
        ctx.globalAlpha = a;
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(glowC, F, F, GW * c, GH * c);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(top, 0, 0, W, H);
      // Done: a soft light sweeps diagonally across the sand
      if (glowC && !reducedMotion && ft < 1.3) {
        const q = ft / 1.3;
        ctx.save();
        ctx.beginPath();
        ctx.rect(F, F, SW, SH);
        ctx.clip();
        const x = lerp(-W * 0.6, W * 1.6, q);
        const g = ctx.createLinearGradient(x - W * 0.35, 0, x + W * 0.35, H * 0.4);
        g.addColorStop(0, 'rgba(255,240,210,0)');
        g.addColorStop(0.5, 'rgba(255,240,210,0.16)');
        g.addColorStop(1, 'rgba(255,240,210,0)');
        ctx.fillStyle = g;
        ctx.fillRect(F, F, SW, SH);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(Math.atan2(dir.y, dir.x));
      drawRake(ctx, s, L, pid !== null);
      ctx.restore();
    };

    /* ---------- Loop ---------- */
    const stopLoop = loop((dt) => {
      const held = pid !== null;
      speed *= Math.exp(-dt * (held ? 5 : 12));
      const sp = clamp(speed / 1300, 0, 1);
      if (voice) voice.set(held && !onStone ? Math.sqrt(sp) * 0.85 : 0, 2000 + 3000 * sp, 0.7 + sp * 0.9);
      if (gained) {
        buzzT -= dt;
        if (buzzT <= 0) {
          api.haptic(3);
          buzzT = 0.12;
        }
        gained = 0;
      }
      if (dirty) {
        shade(dirty.x0, dirty.y0, dirty.x1, dirty.y1);
        dirty = null;
        redraw = true;
      }
      if (phase === 'glow') {
        ft += dt;
        redraw = true;
        if (ft > 1.5) phase = 'done';
      }
      if (!redraw) return;
      redraw = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      voice?.stop();
      v.destroy();
    };
  },
};
