import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Peeling fruit: circle a finger around the fruit (or swipe sideways across it) to turn it, and the knife cuts one unbroken spiral strip of peel.
// The peel hangs as a long spiral ribbon (a verlet spine with a ribbon coiled around it) that grows longer as you go; at the end the whole coil drops onto the cutting board with a slap.
// The fruit surface is computed per pixel on a low-res offscreen canvas: each pixel's latitude and azimuth are precomputed, so checking whether it is peeled takes a single comparison.

const TOP = 76;
const TAU = Math.PI * 2;
const TILT = 0.34; // Camera looks slightly down
const AK = 0.9; // Knife's azimuth on screen (front right)
const K = 3; // Peel spine nodes per turn
const DU = 1 / 30; // Sample spacing along the peel ribbon (in turns)
const KAPPA = 0.24; // The more peel hangs below, the wider the spiral pitch stretches
const PH0 = -Math.PI / 2 + 0.7; // Phase of the ribbon on the spiral at the blade (front left)
const TW = 512;
const TH = 192;
const cT = Math.cos(TILT);
const sT = Math.sin(TILT);

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const FRUIT = {
  apple: { bands: 10, squash: 0.93, inner: [240, 230, 196], rim: [250, 244, 220], rimPx: 1.3, gloss: 0.5, fleshGloss: 0.4, coil: 0.34 },
  orange: { bands: 9, squash: 0.97, inner: [250, 242, 224], rim: [250, 245, 230], rimPx: 3, gloss: 0.2, fleshGloss: 0.25, coil: 0.32 },
};

/* ---------- Sound helpers ---------- */

let nbuf = null;
let voices = 0;
function noiseBuffer(ac) {
  if (!nbuf || nbuf.sampleRate !== ac.sampleRate) {
    nbuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = nbuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return nbuf;
}
function blip({ type = 'bandpass', freq = 4000, q = 1, gain = 0.2, dur = 0.01, attack = 0.0008, at = 0 } = {}) {
  const ac = audioContext();
  if (ac.state !== 'running' || voices > 16) return;
  const t = ac.currentTime + at;
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
  src.connect(f).connect(g).connect(audioOut());
  voices++;
  src.onended = () => {
    voices--;
    src.disconnect();
    g.disconnect();
  };
  src.start(t, Math.random() * 0.9);
  src.stop(t + attack + dur + 0.02);
}
// Power-law amplitude: mostly quiet, occasionally loud
const powerAmp = (emin = 0.04, a = 1.1) => {
  const k = 1 - a;
  const lo = emin ** k;
  return (lo + Math.random() * (1 - lo)) ** (1 / k);
};

/* ---------- Peel and flesh textures (azimuth × latitude, wrapping around in azimuth) ---------- */

function noise2(cu, cv) {
  const grid = new Float32Array(cu * (cv + 1));
  for (let i = 0; i < grid.length; i++) grid[i] = Math.random();
  return (u, v) => {
    const x = u * cu;
    const y = v * cv;
    const xi = Math.floor(x);
    const yi = Math.min(cv - 1, Math.floor(y));
    const fx = x - xi;
    const fy = y - yi;
    const x0 = ((xi % cu) + cu) % cu;
    const x1 = (x0 + 1) % cu;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = grid[yi * cu + x0];
    const b = grid[yi * cu + x1];
    const c = grid[(yi + 1) * cu + x0];
    const d = grid[(yi + 1) * cu + x1];
    return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
  };
}

function makeTextures(kind) {
  const skin = new Uint8ClampedArray(TW * TH * 3);
  const flesh = new Uint8ClampedArray(TW * TH * 3);
  const blot = noise2(7, 4);
  const st1 = noise2(46, 3);
  const st2 = noise2(120, 5);
  const fn = noise2(30, 12);
  const pore = noise2(260, 90);
  const pores = new Float32Array(TW * TH).fill(1);
  if (kind === 'orange') {
    for (let i = 0; i < 14000; i++) {
      const cx = Math.random() * TW;
      const cy = Math.random() * TH;
      const rr = 0.7 + Math.random() * 1.1;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = Math.floor(cy) + dy;
        if (yy < 0 || yy >= TH) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.floor(cx) + dx;
          const d = Math.hypot(xx + 0.5 - cx, (yy + 0.5 - cy) * 1.6);
          if (d < rr) pores[yy * TW + ((xx + TW) % TW)] *= 1 - 0.16 * (1 - d / rr);
        }
      }
    }
  }
  const fib = noise2(140, 8);
  const patch = noise2(16, 8);
  for (let y = 0; y < TH; y++) {
    const lat = (y + 0.5) / TH;
    const pole = smoothstep(0, 0.17, lat) * smoothstep(1, 0.85, lat);
    for (let x = 0; x < TW; x++) {
      const u = x / TW;
      const o = (y * TW + x) * 3;
      let r;
      let g;
      let b;
      if (kind === 'apple') {
        const bl = blot(u, lat);
        const st = st1(u, lat) * 0.6 + st2(u, lat) * 0.4;
        let red = clamp(0.3 + bl * 0.95 + (st - 0.5) * 0.7, 0, 1);
        red *= 0.3 + 0.7 * pole;
        r = lerp(198, 152, red);
        g = lerp(170, 28, red);
        b = lerp(80, 36, red);
        const dk = clamp((st - 0.52) * 2.4, 0, 1) * red;
        r = lerp(r, 104, dk * 0.65);
        g = lerp(g, 14, dk * 0.65);
        b = lerp(b, 24, dk * 0.65);
        const ys = clamp((0.4 - st) * 3, 0, 1) * (1 - red * 0.6);
        r = lerp(r, 214, ys * 0.35);
        g = lerp(g, 150, ys * 0.35);
        b = lerp(b, 70, ys * 0.35);
        if (lat < 0.09) {
          const k = (1 - lat / 0.09) * 0.7;
          r = lerp(r, 128, k);
          g = lerp(g, 112, k);
          b = lerp(b, 52, k);
        }
        if (Math.random() < 0.006) {
          r = lerp(r, 236, 0.45);
          g = lerp(g, 206, 0.45);
          b = lerp(b, 150, 0.45);
        }
        const f = 0.95 + fn(u, lat) * 0.07;
        flesh[o] = 250 * f;
        flesh[o + 1] = 238 * f;
        flesh[o + 2] = (192 + (1 - pole) * 10) * f;
      } else {
        const bl = blot(u, lat);
        r = lerp(222, 242, bl);
        g = lerp(114, 146, bl);
        b = lerp(22, 40, bl);
        // Oil glands: tiny pits
        const m = pores[y * TW + x] * (0.96 + 0.08 * pore(u, lat));
        r *= m;
        g *= m;
        b *= m;
        if (lat < 0.03) {
          r = lerp(r, 120, 0.7);
          g = lerp(g, 112, 0.7);
          b = lerp(b, 42, 0.7);
        }
        if (lat > 0.98) {
          r *= 0.8;
          g *= 0.78;
          b *= 0.8;
        }
        // Peeled orange: faint white pith covers the flesh, with fibers along the meridians and a thin white line between segments
        const seg = Math.abs(((u * 11) % 1) - 0.5) * 2;
        const line = smoothstep(0.9, 1, seg) * Math.sin(lat * Math.PI) * 0.6;
        // White pith clings to the flesh in irregular patches, much paler than the peel
        const pith = clamp(0.38 + (patch(u, lat) - 0.5) * 1.1 + (fib(u, lat) - 0.5) * 0.25 + (1 - pole) * 0.3 + line * 0.18, 0, 1);
        const juice = 0.94 + 0.08 * pore(u * 0.5 + 0.3, lat);
        flesh[o] = lerp(242, 249, pith) * juice;
        flesh[o + 1] = lerp(158, 236, pith) * juice;
        flesh[o + 2] = lerp(70, 212, pith) * juice;
      }
      skin[o] = r;
      skin[o + 1] = g;
      skin[o + 2] = b;
    }
  }
  return { skin, flesh };
}

export default {
  id: 'fruit-peel',
  label: 'Peeling fruit',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M27 8.5a13 13 0 1 0 6.5 14"/><path d="M20 7.5c0-2.2.8-3.8 2.6-5"/><path d="M33.5 16c4.5 1 5.5 4 1.5 5.5s-4.5 4.8 0 6.2 4.5 5-.2 6.4-4.4 5 0 6.4" opacity=".6"/></svg>`,

  mount(stage, api) {
    const kind = Math.random() < 0.5 ? 'apple' : 'orange';
    const FR = FRUIT[kind];
    const NB = FR.bands;
    const W = Math.PI / NB; // Latitude width removed per turn
    const END = NB + 1; // Peeling reaches the bottom after this many turns
    const tex = makeTextures(kind);

    const v = makeCanvas(stage);
    const { ctx } = v;
    const fc = document.createElement('canvas');
    const fctx = fc.getContext('2d');

    let L = null; // Layout
    let bg = null;
    let P = null; // Precomputed per-pixel data
    let img = null;
    let img32 = null;
    let fruitDirty = true;

    let s = 0; // Turns peeled so far
    let target = 0;
    let omega = 0; // Turns per second
    let layDir = 0;
    let lineT = null; // Each node's position on the cutting board after the drop
    let nodes = [];
    const skinCache = [];
    const parts = [];
    let phase = 'peel'; // peel → drop → end
    let tDrop = 0;
    let landed = false;
    let held = false;
    let last = null;
    let lastAng = 0;
    let removeHint = null;
    let hiss = null;
    let body = null;
    let idle = 0;
    let doneTimer = 0;
    let buzzAt = 0;

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const hb = clamp(ah * 0.11, 34, 76); // Depth of the cutting board's top surface
      const te = clamp(hb * 0.2, 7, 13); // Cutting board thickness
      const R = clamp(Math.min(aw / 2.75, (ah - hb - te) / 2.7, 170), 56, 170);
      const rc = R * FR.coil;
      const gw = 2 * R + rc * 1.9;
      const fx = 16 + (aw - gw) / 2 + R;
      const fy = TOP + 14 + R + Math.max(0, ah - hb - te - 2 * R - 14) * 0.16;
      const boardTop = v.h - bottom - hb - te;
      const bw = Math.min(v.w - 24, gw + R * 1.4);
      const bx = fx - R + gw / 2 - bw / 2;
      const T = Math.round(clamp(2 * R * Math.max(1, v.dpr * 0.62), 150, 320));
      const old = L;
      L = { R, rc, fx, fy, hb, te, boardTop, bx, bw, T, floor: boardTop + hb * 0.55 - rc * 0.55 };
      if (old && nodes.length) {
        const k = R / old.R;
        for (const n of nodes) {
          n.x = fx + (n.x - old.fx) * k;
          n.y = fy + (n.y - old.fy) * k;
          n.px = n.x;
          n.py = n.y;
          if (n.y > L.floor) n.y = n.py = L.floor;
        }
      }
      precompute();
      renderBg();
      fruitDirty = true;
      idle = 0;
      if (removeHint) showHint();
    };

    // Per pixel: latitude, azimuth, position relative to the blade, and lighting
    const precompute = () => {
      const T = L.T;
      fc.width = fc.height = T;
      img = fctx.createImageData(T, T);
      img32 = new Uint32Array(img.data.buffer);
      const h = T / 2;
      let lx = -0.5;
      let ly = -0.62;
      let lz = 0.6;
      const ll = Math.hypot(lx, ly, lz);
      lx /= ll;
      ly /= ll;
      lz /= ll;
      let hx = lx;
      let hy = ly;
      let hz = lz + 1;
      const hl = Math.hypot(hx, hy, hz);
      hx /= hl;
      hy /= hl;
      hz /= hl;
      const geo = (x, y) => {
        const rr = x * x + y * y;
        const k = rr > 1 ? 0.9999 / Math.sqrt(rr) : 1;
        const X = x * k;
        const Y = y * k;
        const Z = Math.sqrt(Math.max(0, 1 - X * X - Y * Y));
        const yp = Y * cT - Z * sT;
        const zp = Y * sT + Z * cT;
        return { X, Y, Z, lam: Math.acos(clamp(-yp, -1, 1)), av: Math.atan2(X, zp) };
      };
      const wrap = (a) => a - TAU * Math.round(a / TAU);
      const pix = [];
      const q = [];
      const av = [];
      const row = [];
      const es = [];
      const sh = [];
      const sp = [];
      const lim = (1 + 1.5 / h) ** 2;
      for (let j = 0; j < T; j++) {
        for (let i = 0; i < T; i++) {
          const x = (i + 0.5 - h) / h;
          const y = (j + 0.5 - h) / h;
          if (x * x + y * y > lim) continue;
          const g = geo(x, y);
          const gx = geo(x + 1 / h, y);
          const gy = geo(x, y + 1 / h);
          const dqx = (gx.lam - g.lam) / W + wrap(gx.av - g.av) / TAU;
          const dqy = (gy.lam - g.lam) / W + wrap(gy.av - g.av) / TAU;
          let fk = (g.av - AK) / TAU;
          fk -= Math.floor(fk);
          pix.push(j * T + i);
          q.push(g.lam / W + fk);
          av.push(g.av / TAU);
          row.push(Math.min(TH - 1, Math.floor((g.lam / Math.PI) * TH)) * TW);
          es.push(1 / Math.max(1e-3, Math.hypot(dqx, dqy)));
          const dif = Math.max(0, g.X * lx + g.Y * ly + g.Z * lz);
          const rim = 0.7 + 0.3 * Math.sqrt(g.Z);
          sh.push((0.3 + 0.8 * dif + 0.07 * Math.max(0, g.Y)) * rim);
          sp.push(Math.max(0, g.X * hx + g.Y * hy + g.Z * hz) ** 26);
        }
      }
      P = {
        n: pix.length,
        pix: Int32Array.from(pix),
        q: Float32Array.from(q),
        av: Float32Array.from(av),
        row: Int32Array.from(row),
        es: Float32Array.from(es),
        sh: Float32Array.from(sh),
        sp: Float32Array.from(sp),
        rimT: (FR.rimPx * T) / (2 * L.R),
        shT: (6 * T) / (2 * L.R),
      };
    };

    const renderFruit = () => {
      const { n, pix, q, av, row, es, sh, sp, rimT, shT } = P;
      const sk = tex.skin;
      const fl = tex.flesh;
      const [rr, rg, rb] = FR.rim;
      const gS = FR.gloss * 255;
      const gF = FR.fleshGloss * 255;
      const so = s;
      for (let k = 0; k < n; k++) {
        let tu = av[k] - so;
        tu -= Math.floor(tu);
        const o = (row[k] + ((tu * TW) | 0)) * 3;
        const sq = so - q[k];
        const qd = sq * es[k]; // Distance from the cut edge in texture pixels; > 0 means already peeled
        const l = sh[k];
        const spec = sp[k];
        let r;
        let g;
        let b;
        if (qd < -rimT - 1) {
          r = sk[o] * l + spec * gS;
          g = sk[o + 1] * l + spec * gS;
          b = sk[o + 2] * l + spec * gS;
        } else {
          // Flesh: each peeled band curves slightly, and the peel casts a shadow at the edge
          const fr = sq - Math.floor(sq);
          let fm = (0.88 + 0.07 * Math.sin(Math.PI * fr)) * (0.42 + 0.5 * l); // Flesh lets light through, so contrast stays low
          if (qd < shT) {
            const e = 1 - clamp(qd / shT, 0, 1);
            fm *= 1 - 0.38 * e * e;
          }
          const s2 = spec * spec;
          const fs = s2 * s2 * s2 * gF; // Moist flesh: small, bright highlights
          const fR = fl[o] * fm + fs;
          const fG = fl[o + 1] * fm + fs;
          const fB = fl[o + 2] * fm + fs;
          if (qd > 0.5) {
            r = fR;
            g = fG;
            b = fB;
          } else {
            // Edge: cut peel (light colored) → flesh, antialiased
            const rm = clamp(qd + rimT + 0.5, 0, 1);
            const cR = lerp(sk[o] * l + spec * gS, rr * l, rm);
            const cG = lerp(sk[o + 1] * l + spec * gS, rg * l, rm);
            const cB = lerp(sk[o + 2] * l + spec * gS, rb * l, rm);
            const cov = clamp(qd + 0.5, 0, 1);
            r = lerp(cR, fR, cov);
            g = lerp(cG, fG, cov);
            b = lerp(cB, fB, cov);
          }
        }
        img32[pix[k]] = 0xff000000 | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r);
      }
      fctx.putImageData(img, 0, 0);
    };

    const project = (lam, a) => {
      const x = Math.sin(lam) * Math.sin(a);
      const yp = -Math.cos(lam);
      const zp = Math.sin(lam) * Math.cos(a);
      const y = yp * cT + zp * sT;
      return { x: L.fx + x * L.R, y: L.fy + y * L.R * FR.squash, z: -yp * sT + zp * cT };
    };
    const cutLat = () => clamp(W * (s - 0.5), 0.16, Math.PI - 0.12);
    const cutPoint = () => project(cutLat(), AK);
    // Root of the spiral spine: one coil radius right of the blade, so the blade lands right on the ribbon
    const coilR = (u) => L.rc * (0.4 + 0.6 * Math.sin(clamp(W * (u - 0.5), 0, Math.PI)));
    const anchor = () => {
      const C = cutPoint();
      const r = coilR(s);
      return { x: C.x - r * Math.sin(PH0), y: C.y - r * Math.cos(PH0) * 0.3 };
    };

    const renderBg = () => {
      const { R, fx, fy, hb, te, boardTop, bx, bw } = L;
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * v.dpr);
      c.height = Math.ceil(v.h * v.dpr);
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      const w = v.w;
      const h = v.h;
      const wall = g.createLinearGradient(0, 0, 0, h);
      wall.addColorStop(0, '#211e1b');
      wall.addColorStop(1, '#191714');
      g.fillStyle = wall;
      g.fillRect(0, 0, w, h);
      const lamp = g.createRadialGradient(fx - R * 0.4, fy - R * 0.6, 0, fx - R * 0.4, fy - R * 0.6, R * 2.6);
      lamp.addColorStop(0, 'rgba(255,214,160,0.11)');
      lamp.addColorStop(1, 'rgba(255,214,160,0)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, w, h);
      // Table
      const ty = boardTop - hb * 0.7;
      const tg = g.createLinearGradient(0, ty, 0, h);
      tg.addColorStop(0, '#2b241e');
      tg.addColorStop(1, '#201a15');
      g.fillStyle = tg;
      g.fillRect(0, ty, w, h - ty);
      g.fillStyle = 'rgba(255,230,200,0.05)';
      g.fillRect(0, ty, w, 1);
      // Cutting board: side, top, wood grain
      const inset = hb * 0.22;
      const shadow = g.createLinearGradient(0, boardTop + hb + te, 0, boardTop + hb + te + 16);
      shadow.addColorStop(0, 'rgba(0,0,0,0.4)');
      shadow.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = shadow;
      g.fillRect(bx + 4, boardTop + hb + te, bw - 8, 16);
      g.beginPath();
      g.roundRect(bx, boardTop + hb - 4, bw, te + 4, [0, 0, 6, 6]);
      g.fillStyle = '#6e4a2c';
      g.fill();
      g.beginPath();
      g.moveTo(bx + inset, boardTop);
      g.lineTo(bx + bw - inset, boardTop);
      g.lineTo(bx + bw, boardTop + hb);
      g.lineTo(bx, boardTop + hb);
      g.closePath();
      const top = g.createLinearGradient(bx, boardTop, bx + bw, boardTop + hb);
      top.addColorStop(0, '#b8885a');
      top.addColorStop(1, '#94683f');
      g.fillStyle = top;
      g.fill();
      g.save();
      g.clip();
      g.strokeStyle = 'rgba(92,58,30,0.22)';
      g.lineWidth = 1;
      for (let i = 0; i < 9; i++) {
        const yy = boardTop + (hb * (i + 0.5)) / 9;
        g.beginPath();
        g.moveTo(bx, yy);
        for (let x = 0; x <= bw; x += 20) g.lineTo(bx + x, yy + Math.sin(x * 0.02 + i * 1.7) * 1.6);
        g.stroke();
      }
      const sheen = g.createLinearGradient(bx, 0, bx + bw, 0);
      sheen.addColorStop(0, 'rgba(255,240,215,0.1)');
      sheen.addColorStop(0.5, 'rgba(255,240,215,0)');
      g.fillStyle = sheen;
      g.fillRect(bx, boardTop, bw, hb);
      // Fruit shadow
      const sy = boardTop + hb * 0.5;
      const fs = g.createRadialGradient(fx + R * 0.1, sy, 0, fx + R * 0.1, sy, R * 0.85);
      fs.addColorStop(0, 'rgba(40,20,8,0.34)');
      fs.addColorStop(1, 'rgba(40,20,8,0)');
      g.setTransform(v.dpr, 0, 0, v.dpr * 0.3, 0, sy * v.dpr * 0.7);
      g.fillStyle = fs;
      g.beginPath();
      g.arc(fx + R * 0.1, sy, R * 0.85, 0, TAU);
      g.fill();
      g.restore();
      g.fillStyle = 'rgba(255,236,210,0.16)';
      g.fillRect(bx, boardTop + hb - 4, bw, 1);
      bg = c;
    };

    const showHint = () => {
      removeHint?.();
      const { fx, fy, R } = L;
      removeHint = api.hint({ x: fx - R * 0.55, y: fy + R * 0.2, toX: fx + R * 0.5, toY: fy + R * 0.2 });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Peel spine (verlet) ---------- */

    const mk = (x, y, u) => ({ x, y, px: x, py: y, u, floor: false });
    const syncNodes = () => {
      const C = anchor();
      if (!nodes.length) nodes = [mk(C.x, C.y, 0), mk(C.x, C.y, 0)];
      while (Math.floor(s * K) >= nodes.length - 1) {
        nodes[nodes.length - 1].u = (nodes.length - 1) / K;
        nodes.push(mk(C.x, C.y, s));
      }
      nodes[nodes.length - 1].u = Math.max(s, nodes[nodes.length - 2].u);
    };

    const rest = [];
    const simulate = (dt) => {
      const n = nodes.length;
      if (n < 2) return 0;
      const { R, rc, fx, fy, floor } = L;
      const pinned = phase === 'peel';
      const C = anchor();
      const p0 = rc * 1.15;
      let load = 0;
      for (let i = 0; i < n - 1; i++) {
        const du = nodes[i + 1].u - nodes[i].u;
        rest[i] = Math.max(0.5, du * p0 * (1 + KAPPA * load));
        if (!nodes[i].floor) load += du;
      }
      const damp = reducedMotion ? 0.88 : 0.988;
      const gg = 1500 * dt * dt;
      let energy = 0;
      for (let i = 0; i < n; i++) {
        const p = nodes[i];
        if (pinned && i === n - 1) {
          p.px = p.x = C.x;
          p.py = p.y = C.y;
          continue;
        }
        const vx = (p.x - p.px) * damp;
        const vy = (p.y - p.py) * damp;
        energy = Math.max(energy, Math.abs(vx) + Math.abs(vy));
        p.px = p.x;
        p.py = p.y;
        p.x += vx;
        p.y += vy + gg;
      }
      const minD = R + rc * 0.85;
      // The part resting on the cutting board lies flat to one side, like a toppled spring
      let ref = -1;
      for (let i = n - 1; i >= 0; i--) {
        if (nodes[i].floor) {
          ref = i;
          break;
        }
      }
      let sp = 0;
      if (ref > 0) {
        const lo = L.bx + rc + 6;
        const hi = L.bx + L.bw - rc - 6;
        if (!layDir) layDir = hi - nodes[ref].x > nodes[ref].x - lo ? 1 : -1;
        const room = layDir > 0 ? hi - nodes[ref].x : nodes[ref].x - lo;
        sp = clamp(room / ref, p0 / K / 3, p0 / K);
      }
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < n - 1; i++) {
          const a = nodes[i];
          const b = nodes[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1e-6;
          if (a.floor && b.floor && d < rest[i]) continue; // Nodes lying on the board may bunch together
          const wb = pinned && i + 1 === n - 1 ? 0 : 1;
          const k = (d - rest[i]) / d / (1 + wb);
          a.x += dx * k;
          a.y += dy * k;
          b.x -= dx * k * wb;
          b.y -= dy * k * wb;
        }
        for (let i = 0; i < n; i++) {
          if (pinned && i >= n - 2) continue;
          const p = nodes[i];
          const dx = p.x - fx;
          const dy = (p.y - fy) / FR.squash;
          const d = Math.hypot(dx, dy);
          if (d < minD && !(phase !== 'peel' && p.y > fy + R * 0.6)) {
            const k = minD / (d || 1);
            p.x = fx + dx * k;
            p.y = fy + dy * k * FR.squash;
          }
          if (lineT) {
            p.x += (lineT[i] - p.x) * (p.floor ? 0.3 : 0.12);
          } else if (ref > 0 && i < ref && p.floor) {
            const tx = nodes[ref].x + layDir * (ref - i) * sp;
            p.x += (tx - p.x) * 0.12;
          }
          if (p.x < rc) p.x = rc;
          if (p.x > v.w - rc) p.x = v.w - rc;
          if (p.y >= floor) {
            p.y = floor;
            p.px = p.x - (p.x - p.px) * 0.55;
            p.floor = true;
          } else {
            p.floor = p.y > floor - 1.5;
          }
        }
      }
      return energy;
    };

    const spineAt = (u) => {
      const n = nodes.length;
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (nodes[m].u <= u) lo = m;
        else hi = m;
      }
      const a = nodes[lo];
      const b = nodes[hi];
      const p0 = nodes[Math.max(0, lo - 1)];
      const p3 = nodes[Math.min(n - 1, hi + 1)];
      const span = b.u - a.u;
      const t = span > 1e-6 ? clamp((u - a.u) / span, 0, 1) : 0;
      const t2 = t * t;
      const t3 = t2 * t;
      const cr = (p, A, B, Q) => 0.5 * (2 * A + (-p + B) * t + (2 * p - 5 * A + 4 * B - Q) * t2 + (-p + 3 * A - 3 * B + Q) * t3);
      const dr = (p, A, B, Q) => 0.5 * (-p + B + 2 * (2 * p - 5 * A + 4 * B - Q) * t + 3 * (-p + 3 * A - 3 * B + Q) * t2);
      let tx = dr(p0.x, a.x, b.x, p3.x);
      let ty = dr(p0.y, a.y, b.y, p3.y);
      const tl = Math.hypot(tx, ty);
      if (tl < 1e-4) {
        tx = 0;
        ty = -1;
      } else {
        tx /= tl;
        ty /= tl;
      }
      return { x: cr(p0.x, a.x, b.x, p3.x), y: cr(p0.y, a.y, b.y, p3.y), tx, ty };
    };

    const skinAt = (k) => {
      if (!skinCache[k]) {
        const u = k * DU;
        let tu = AK / TAU - u;
        tu -= Math.floor(tu);
        const lam = clamp(W * (u - 0.5), 0, Math.PI);
        const rowi = Math.min(TH - 1, Math.floor((lam / Math.PI) * TH));
        let r = 0;
        let g = 0;
        let b = 0;
        for (let j = -1; j <= 1; j++) {
          const o = (rowi * TW + ((((tu * TW) | 0) + j * 2 + TW) % TW)) * 3;
          r += tex.skin[o];
          g += tex.skin[o + 1];
          b += tex.skin[o + 2];
        }
        skinCache[k] = [r / 3, g / 3, b / 3];
      }
      return skinCache[k];
    };

    const ribbon = () => {
      const pts = [];
      const R = L.R;
      for (let k = 0; ; k++) {
        let u = k * DU;
        const lastPt = u >= s;
        if (lastPt) u = s;
        const sp = spineAt(u);
        // The tangent uses the difference over a short span on each side, which stays stable when nodes near the root are dense
        const pa = spineAt(Math.max(0, u - 0.12));
        const pb = spineAt(Math.min(s, u + 0.12));
        const tl = Math.hypot(pb.x - pa.x, pb.y - pa.y);
        if (tl > 1) {
          sp.tx = (pb.x - pa.x) / tl;
          sp.ty = (pb.y - pa.y) / tl;
        }
        const band = clamp(W * u, 0, Math.PI) - clamp(W * (u - 1), 0, Math.PI);
        const r = coilR(u);
        // Freshly cut peel feeds into the spiral at the blade, and the whole coil turns with it
        const ph = TAU * (u - s) + PH0;
        const sn = Math.sin(ph);
        const cs = Math.cos(ph);
        const x = sp.x - sp.ty * r * sn;
        const y = sp.y + sp.tx * r * sn + r * cs * 0.3;
        pts.push({ x, y, tx: sp.tx, ty: sp.ty, sn, cs, hw: Math.max(0.5, band * R * 0.47), k: Math.min(k, Math.floor(s / DU)) });
        if (lastPt) break;
      }
      return pts;
    };

    const quad = (a, b) => {
      ctx.beginPath();
      ctx.moveTo(a.x - a.tx * a.hw, a.y - a.ty * a.hw);
      ctx.lineTo(b.x - b.tx * b.hw, b.y - b.ty * b.hw);
      ctx.lineTo(b.x + b.tx * b.hw, b.y + b.ty * b.hw);
      ctx.lineTo(a.x + a.tx * a.hw, a.y + a.ty * a.hw);
      ctx.closePath();
    };

    const drawCoil = () => {
      if (s < 0.02 || nodes.length < 2) return;
      // The part lying on the cutting board gets a contact shadow
      ctx.beginPath();
      for (const n of nodes) {
        if (!n.floor) continue;
        ctx.moveTo(n.x + L.rc, L.floor + L.rc * 0.62);
        ctx.ellipse(n.x, L.floor + L.rc * 0.62, L.rc, L.rc * 0.22, 0, 0, TAU);
      }
      ctx.fillStyle = 'rgba(40,20,8,0.1)';
      ctx.fill();
      const pts = ribbon();
      const [ir, ig, ib] = FR.inner;
      ctx.lineWidth = 0.9;
      ctx.lineJoin = 'round';
      // Draw the back face (the inside of the peel) first
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (a.cs + b.cs > 0) continue;
        const m = 0.6 + 0.18 * (-(a.cs + b.cs) * 0.5) - 0.1 * a.sn;
        const col = `rgb(${(ir * m) | 0},${(ig * m) | 0},${(ib * m) | 0})`;
        quad(a, b);
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.fill();
        ctx.stroke();
      }
      // Front face: the outside of the peel, lit from the front left
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (a.cs + b.cs <= 0) continue;
        const [r, g, bb] = skinAt(a.k);
        const cs = (a.cs + b.cs) * 0.5;
        const sn = (a.sn + b.sn) * 0.5;
        const m = 0.38 + 0.72 * Math.max(0, 0.78 * cs - 0.45 * sn);
        const col = `rgb(${Math.min(255, r * m) | 0},${Math.min(255, g * m) | 0},${Math.min(255, bb * m) | 0})`;
        quad(a, b);
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.fill();
        ctx.stroke();
        // A thin highlight along the top edge of the front face
        if (cs > 0.55) {
          ctx.beginPath();
          ctx.moveTo(a.x + a.tx * a.hw * 0.82, a.y + a.ty * a.hw * 0.82);
          ctx.lineTo(b.x + b.tx * b.hw * 0.82, b.y + b.ty * b.hw * 0.82);
          ctx.strokeStyle = `rgba(255,248,235,${((cs - 0.55) * 0.5 * FR.gloss).toFixed(3)})`;
          ctx.stroke();
        }
      }
    };

    /* ---------- Other scene elements ---------- */

    const drawStem = () => {
      if (kind !== 'apple') return;
      const { R, fx } = L;
      const top = project(0, 0);
      const bend = Math.sin(TAU * s + 0.8);
      const tipX = fx + R * 0.07 * bend;
      const tipY = top.y - R * 0.27;
      ctx.beginPath();
      ctx.moveTo(fx, top.y + R * 0.02);
      ctx.quadraticCurveTo(fx - R * 0.02, top.y - R * 0.16, tipX, tipY);
      ctx.strokeStyle = '#4a3020';
      ctx.lineWidth = R * 0.055;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(160,120,80,0.45)';
      ctx.lineWidth = R * 0.018;
      ctx.stroke();
      // A small leaf that turns with the fruit
      const lw = Math.cos(TAU * s + 0.8);
      ctx.save();
      ctx.translate(fx + (tipX - fx) * 0.45, top.y - R * 0.14);
      ctx.rotate(-0.5);
      ctx.scale(lw, 1);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(R * 0.14, -R * 0.12, R * 0.3, -R * 0.02);
      ctx.quadraticCurveTo(R * 0.14, R * 0.07, 0, 0);
      const lg = ctx.createLinearGradient(0, -R * 0.1, 0, R * 0.05);
      lg.addColorStop(0, '#7e9a4a');
      lg.addColorStop(1, '#4d6a2c');
      ctx.fillStyle = lg;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(R * 0.02, 0);
      ctx.lineTo(R * 0.27, -R * 0.02);
      ctx.strokeStyle = 'rgba(220,235,180,0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      ctx.lineCap = 'butt';
    };

    let knifeOff = 0;
    const drawKnife = () => {
      const { R } = L;
      const C = cutPoint();
      const C2 = project(cutLat(), AK + 0.06);
      const ang = clamp(Math.atan2(C2.y - C.y, C2.x - C.x), -0.55, 0.55) - 0.32;
      const k = ease.outCubic(knifeOff);
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.translate(C.x + k * R * 0.6, C.y - k * R * 0.3);
      ctx.rotate(ang);
      const u = R * 0.9;
      // Blade
      ctx.beginPath();
      ctx.moveTo(-u * 0.22, u * 0.02);
      ctx.quadraticCurveTo(-u * 0.05, -u * 0.075, u * 0.18, -u * 0.08);
      ctx.lineTo(u * 0.5, -u * 0.075);
      ctx.lineTo(u * 0.5, u * 0.05);
      ctx.lineTo(u * 0.05, u * 0.05);
      ctx.quadraticCurveTo(-u * 0.12, u * 0.05, -u * 0.22, u * 0.02);
      ctx.closePath();
      const bl = ctx.createLinearGradient(0, -u * 0.08, 0, u * 0.05);
      bl.addColorStop(0, '#dfe3e6');
      bl.addColorStop(0.45, '#9aa2a8');
      bl.addColorStop(0.7, '#c9ced2');
      bl.addColorStop(1, '#f2f4f5');
      ctx.fillStyle = bl;
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,20,20,0.35)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      // Handle
      ctx.beginPath();
      ctx.roundRect(u * 0.49, -u * 0.095, u * 0.06, u * 0.16, 2);
      ctx.fillStyle = '#8b9196';
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(u * 0.55, -u * 0.1, u * 0.56, u * 0.17, u * 0.07);
      const hg = ctx.createLinearGradient(0, -u * 0.1, 0, u * 0.07);
      hg.addColorStop(0, '#8a5634');
      hg.addColorStop(0.5, '#5e3820');
      hg.addColorStop(1, '#3e2414');
      ctx.fillStyle = hg;
      ctx.fill();
      ctx.fillStyle = '#c9b9a2';
      for (const x of [0.68, 0.92]) {
        ctx.beginPath();
        ctx.arc(u * x, -u * 0.015, u * 0.018, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    };

    const emit = (lv) => {
      if (reducedMotion || parts.length > 60) return;
      const C = cutPoint();
      const rate = kind === 'orange' ? 18 : 5;
      if (Math.random() > lv * rate * 0.016) return;
      const n = kind === 'orange' ? 3 : 1;
      for (let i = 0; i < n; i++) {
        const a = rand(-2.6, -0.4);
        const sp = rand(60, 220);
        parts.push({ x: C.x, y: C.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: rand(0.35, 0.7), r: rand(0.8, 2) });
      }
    };

    let shine = -1;
    const draw = () => {
      const { R, fx, fy } = L;
      ctx.drawImage(bg, 0, 0, v.w, v.h);
      if (fruitDirty) {
        renderFruit();
        fruitDirty = false;
      }
      const sq = FR.squash;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(fx, fy, R, R * sq, 0, 0, TAU);
      ctx.clip();
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(fc, fx - R, fy - R * sq, 2 * R, 2 * R * sq);
      if (shine >= 0 && shine <= 1) {
        const gr = ctx.createLinearGradient(fx - R, fy - R, fx + R, fy + R);
        const pos = lerp(-0.2, 1.2, ease.inOutSine(shine));
        for (let i = 0; i <= 20; i++) {
          const x = i / 20;
          const a = 0.32 * Math.max(0, 1 - Math.abs(x - pos) / 0.14) ** 2;
          gr.addColorStop(x, `rgba(255,250,236,${a.toFixed(3)})`);
        }
        ctx.fillStyle = gr;
        ctx.fillRect(fx - R, fy - R, 2 * R, 2 * R);
      }
      ctx.restore();
      drawStem();
      drawCoil();
      if (knifeOff < 1) drawKnife();
      for (const p of parts) {
        const k = 1 - p.life / p.max;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, TAU);
        ctx.fillStyle = kind === 'orange' ? `rgba(255,232,190,${(0.75 * k).toFixed(3)})` : `rgba(255,250,235,${(0.6 * k).toFixed(3)})`;
        ctx.fill();
      }
    };

    /* ---------- Interaction ---------- */

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (phase !== 'peel') return;
        removeHint?.();
        removeHint = null;
        held = true;
        last = p;
        lastAng = Math.atan2(p.y - L.fy, p.x - L.fx);
        idle = 0;
      },
      move(p, isHeld) {
        if (!isHeld || !held || phase !== 'peel') return;
        const { R, fx, fy } = L;
        const a = Math.atan2(p.y - fy, p.x - fx);
        let da = a - lastAng;
        da -= TAU * Math.round(da / TAU);
        lastAng = a;
        const mx = p.x - last.x;
        const my = p.y - last.y;
        const dist = Math.hypot(mx, my);
        last = p;
        // Circles, sideways swipes and scribbles all count; small circles too close to the center don't spin the fruit too fast
        const ds = Math.min(Math.max(Math.abs(da) / TAU, (dist / (TAU * R)) * 0.85), dist / (TAU * R * 0.35));
        target = Math.min(END, target + ds);
        // A finger sweeping across the hanging peel pushes it around
        for (const n of nodes) {
          if ((n.x - p.x) ** 2 + (n.y - p.y) ** 2 < 2500) {
            n.px -= mx * 0.3;
            n.py -= my * 0.3;
          }
        }
        idle = 0;
      },
      up() {
        held = false;
        target = Math.min(END, target + omega * 0.12);
      },
    });

    const startDrop = () => {
      phase = 'drop';
      tDrop = 0;
      hiss?.set(0);
      body?.set(0);
      api.sfx.swish({ dur: 0.18, gain: 0.35, from: 2400, to: 900 });
      api.haptic(10);
      // Where the whole coil lies flat on the cutting board: the tail end goes on the side it falls toward
      const n = nodes.length;
      const lo = L.bx + L.rc + 8;
      const hi = L.bx + L.bw - L.rc - 8;
      const sp = Math.min((L.rc * 1.15) / K, (hi - lo) / Math.max(1, n - 1));
      const len = sp * (n - 1);
      let mean = 0;
      for (const nd of nodes) mean += nd.x / n;
      const x0 = clamp(mean - len / 2, lo, hi - len);
      const dir = layDir || -1;
      lineT = nodes.map((_, i) => (dir < 0 ? x0 + i * sp : x0 + len - i * sp));
    };

    const sound = (dt) => {
      const lv = clamp(omega / 1.6, 0, 1);
      if (lv > 0.01 && !hiss) {
        hiss = api.sfx.hiss({ type: 'bandpass', freq: 3600, q: 1.1 });
        body = api.sfx.hiss({ type: 'lowpass', freq: 650, q: 0.7 });
      }
      const on = lv > 0.02;
      hiss?.set(on ? 0.07 + 0.5 * Math.sqrt(lv) : 0, 3000 + 3000 * lv);
      body?.set(on ? (kind === 'apple' ? 0.16 : 0.1) * Math.sqrt(lv) : 0);
      if (on && Math.random() < dt * (kind === 'apple' ? 30 : 16) * Math.sqrt(lv)) {
        blip({ type: 'highpass', freq: rand(4800, 7600), q: 0.8, gain: 0.04 + powerAmp() * 0.4, dur: rand(0.002, 0.007) });
      }
      if (s - buzzAt > 0.5) {
        buzzAt = s;
        api.haptic(4);
      }
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt, now) => {
      let busy = held || parts.length > 0 || phase !== 'peel';
      if (phase === 'peel') {
        const prev = s;
        s += (target - s) * (1 - Math.exp(-dt * 12));
        if (target - s < 1e-4) s = target;
        const ds = s - prev;
        omega = lerp(omega, ds / Math.max(dt, 1e-3), 0.3);
        if (ds > 1e-5) {
          fruitDirty = true;
          busy = true;
          syncNodes();
          // The peel sways gently while peeling
          if (!reducedMotion && nodes.length > 3) {
            const nd = nodes[Math.floor(rand(0, nodes.length - 2))];
            nd.px -= rand(-1, 1) * Math.min(2, omega) * 0.8;
          }
        }
        sound(dt);
        emit(clamp(omega / 1.6, 0, 1));
        if (s >= END - 1e-3) {
          s = END;
          startDrop();
        }
      } else {
        tDrop += dt;
        knifeOff = Math.min(1, knifeOff + dt / 0.35);
        if (!landed) {
          let onFloor = 0;
          for (const n of nodes) if (n.floor) onFloor++;
          if (onFloor > nodes.length * 0.8 || tDrop > 0.8) {
            landed = true;
            api.sfx.thud({ pitch: 1.3, gain: 0.55 });
            blip({ type: 'lowpass', freq: 900, q: 0.6, gain: 0.5, dur: 0.07, attack: 0.002 });
            blip({ type: 'bandpass', freq: 2200, q: 0.9, gain: 0.25, dur: 0.03, at: 0.012 });
            api.haptic(16);
            shine = 0;
            hiss?.stop();
            body?.stop();
            hiss = body = null;
            doneTimer = setTimeout(() => api.done(), reducedMotion ? 300 : 650);
          }
        }
        if (shine >= 0) {
          shine += dt / 0.75;
          if (reducedMotion || shine > 1) shine = 2;
        }
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.life += dt;
        p.vy += 500 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.life >= p.max) parts.splice(i, 1);
      }
      let energy = 0;
      if (nodes.length > 1) {
        energy = simulate(dt * 0.5);
        energy = Math.max(energy, simulate(dt * 0.5));
      }
      if (energy > 0.03) busy = true;
      if (fruitDirty) busy = true;
      if (!busy) {
        idle += dt;
        if (idle > 0.3) return;
      } else idle = 0;
      draw(now);
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      body?.stop();
      v.destroy();
    };
  },
};
