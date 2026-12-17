import { makeCanvas, loop, onPointer, clamp, rand, reducedMotion, audioContext, audioOut } from '../kit.js';

// Fresh snow: tap to leave a boot print (alternating left and right, facing the walking direction); hold longer to sink deeper; drag to carve a trench; now and then a mitten print appears.
// Once about 80% of the snow is covered, fresh snow starts falling and slowly buries the prints.
// The snow surface is a low-res height field (in cells). Each cell is lit by its normal and shadowed by searching toward the light for occluders; only changed regions are recomputed.

const TOP = 76;
const GOAL = 0.8;
const PAD = 14; // Extra height field cells kept beyond the screen edges
const L3 = (() => {
  const x = -0.5;
  const y = -0.66;
  const z = 0.58;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
})();
const TANE = L3[2] / Math.hypot(L3[0], L3[1]);
const LXY = [L3[0] / Math.hypot(L3[0], L3[1]), L3[1] / Math.hypot(L3[0], L3[1])];

const hash = (x, y, s) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const vnoise = (x, y, s) => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, s);
  const b = hash(ix + 1, iy, s);
  const c = hash(ix, iy + 1, s);
  const d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
};
const smin = (a, b, k) => -k * Math.log(Math.exp(-a / k) + Math.exp(-b / k));
const ell = (x, y, a, b) => (Math.hypot(x / a, y / b) - 1) * Math.min(a, b);
const sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ---------- Sound ---------- */

let NB = null;
let voices = 0;
const MAXV = 16;
function noiseBuffer(ac) {
  if (NB && NB.sampleRate === ac.sampleRate) return NB;
  NB = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const d = NB.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return NB;
}
function grain(ac, t, type, f, q, amp, dur) {
  if (voices >= MAXV) return;
  voices++;
  const s = ac.createBufferSource();
  s.buffer = NB;
  const b = ac.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  // A narrow band-pass lowers the volume, so compensate based on Q
  g.gain.linearRampToValueAtTime(Math.min(1.6, type === 'bandpass' ? amp * Math.sqrt(q) * 1.1 : amp), t + 0.0008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(b).connect(g).connect(audioOut());
  s.onended = () => {
    voices--;
    g.disconnect();
  };
  s.start(t, Math.random() * 0.9, dur + 0.01);
}
// Cold snow squeaks: a short 600→900 Hz sweep
function squeak(ac, t, gain) {
  const o = ac.createOscillator();
  o.type = 'sawtooth';
  const f0 = rand(560, 660);
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f0 * rand(1.35, 1.6), t + 0.07);
  const f = ac.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = 1500;
  f.Q.value = 0.9;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
  o.connect(f).connect(g).connect(audioOut());
  o.onended = () => g.disconnect();
  o.start(t);
  o.stop(t + 0.1);
}
const powerLaw = (min = 0.05) => {
  const a = -0.1;
  const lo = min ** a;
  return (lo + Math.random() * (1 - lo)) ** (1 / a);
};
const logU = (a, b) => a * (b / a) ** Math.random();

export default {
  id: 'snow-press',
  label: 'Fresh snow',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9c4 0 6 3.5 6 8s-1.5 7-5 7-5-3-5-7 0-8 4-8zM15 28c2.5 0 3.8 1.6 3.8 3.8S17.4 36 15 36s-3.6-2-3.6-4.2S12.5 28 15 28z"/><path d="M33 15c4 0 6 3.5 6 8s-1.5 7-5 7-5-3-5-7 0-8 4-8zM34 34c2.5 0 3.8 1.6 3.8 3.8S36.4 42 34 42s-3.6-2-3.6-4.2S31.5 34 34 34z" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const seed = (Math.random() * 1e6) | 0;
    const cs = clamp(Math.min(v.w, v.h) / 180, 2.2, 4); // CSS px per cell, fixed after mount
    const BL = clamp(Math.min(v.w, v.h) * 0.24, 84, 160); // Boot print length in px

    /* ---------- Height field ---------- */

    let GW = 0;
    let GH = 0;
    let VW = 0;
    let VH = 0;
    let h = null; // Composited snow height (in cells), used for lighting
    let hp = null; // Height from boot prints, mitten prints and crumbling snow
    let tg = null; // Trench depth (≤ 0, combined by taking the minimum)
    let th = null; // Berms pushed up beside trenches (≥ 0, combined by taking the maximum)
    let base = null; // Original height of the fresh snow
    let lamp = null; // Desk lamp light level (including vignetting)
    let cov = null; // Coarse grid: whether each cell has been stepped on
    let CW = 0;
    let CH = 0;
    const CC = 8; // Coarse cell size (in cells)
    let img = null;
    let off = null;
    let octx = null;
    let dirty = null; // [x0, y0, x1, y1]
    let full = true;
    let cx0 = 0; // Grid coordinates of the screen center
    let cy0 = 0;

    const baseAt = (gx, gy) => {
      // Compute relative to the screen center so the snow texture stays in place after rotation
      const x = gx - cx0;
      const y = gy - cy0;
      return (
        2.2 * vnoise(x / 70, y / 55, seed) +
        0.22 * vnoise(x / 12, y / 14, seed + 1) +
        0.24 * vnoise(x / 2.4, y / 2.4, seed + 2) +
        0.14 * hash(x | 0, y | 0, seed + 3)
      );
    };

    const build = () => {
      const oldH = hp;
      const oldB = base;
      const oldG = tg;
      const oldT = th;
      const oGW = GW;
      const oGH = GH;
      const ocx = cx0;
      const ocy = cy0;
      VW = Math.ceil(v.w / cs) + 1;
      VH = Math.ceil(v.h / cs) + 1;
      GW = VW + PAD * 2;
      GH = VH + PAD * 2;
      cx0 = PAD + v.w / cs / 2;
      cy0 = PAD + v.h / cs / 2;
      h = new Float32Array(GW * GH);
      hp = new Float32Array(GW * GH);
      tg = new Float32Array(GW * GH);
      th = new Float32Array(GW * GH);
      base = new Float32Array(GW * GH);
      lamp = new Float32Array(GW * GH);
      const lx = PAD + (v.w * 0.38) / cs;
      const ly = PAD + (TOP + (v.h - TOP) * 0.36) / cs;
      const lr = Math.max(v.w, v.h) / cs;
      for (let y = 0; y < GH; y++) {
        for (let x = 0; x < GW; x++) {
          const i = y * GW + x;
          base[i] = baseAt(x, y);
          hp[i] = base[i];
          const d = Math.hypot(x - lx, (y - ly) * 1.1) / lr;
          lamp[i] = 1.02 - 0.7 * sstep(0.08, 1.0, d);
        }
      }
      // Keep existing prints on rotation (aligned on the screen center)
      if (oldH) {
        const dx = Math.round(ocx - cx0);
        const dy = Math.round(ocy - cy0);
        for (let y = 0; y < GH; y++) {
          const oy = y + dy;
          if (oy < 0 || oy >= oGH) continue;
          for (let x = 0; x < GW; x++) {
            const ox = x + dx;
            if (ox < 0 || ox >= oGW) continue;
            const o = oy * oGW + ox;
            const i = y * GW + x;
            hp[i] += oldH[o] - oldB[o];
            tg[i] = oldG[o];
            th[i] = oldT[o];
          }
        }
      }
      compose(0, 0, GW, GH);
      const oldC = cov;
      const oCW = CW;
      CW = Math.ceil(GW / CC);
      CH = Math.ceil(GH / CC);
      cov = new Uint8Array(CW * CH);
      if (oldC) {
        const dx = Math.round((ocx - cx0) / CC);
        const dy = Math.round((ocy - cy0) / CC);
        for (let y = 0; y < CH; y++) {
          for (let x = 0; x < CW; x++) {
            const ox = x + dx;
            const oy = y + dy;
            if (ox >= 0 && oy >= 0 && ox < oCW && oy * oCW + ox < oldC.length) cov[y * CW + x] = oldC[oy * oCW + ox];
          }
        }
      }
      // The snow surface is a low-res canvas placed directly in the stage and scaled up with CSS (the compositor handles it, which avoids redrawing the whole canvas every frame)
      if (!off) {
        off = document.createElement('canvas');
        off.style.position = 'absolute';
        off.style.left = '0';
        off.style.top = '0';
        off.style.pointerEvents = 'none';
        stage.insertBefore(off, v.canvas);
      }
      off.width = VW;
      off.height = VH;
      off.style.width = `${VW * cs}px`;
      off.style.height = `${VH * cs}px`;
      octx = off.getContext('2d');
      img = octx.createImageData(VW, VH);
      full = true;
      makeGlints();
      if (removeHint) showHint();
    };

    // Compositing: trenches and berms are continuous heights; combine them with prints by taking the lower value (trench) or the higher value (berm, only where nothing has stepped)
    const compose = (x0, y0, x1, y1) => {
      x0 = Math.max(0, x0);
      y0 = Math.max(0, y0);
      x1 = Math.min(GW, x1);
      y1 = Math.min(GH, y1);
      for (let y = y0; y < y1; y++) {
        for (let i = y * GW + x0, e = y * GW + x1; i < e; i++) {
          const t = tg[i] + th[i];
          const p = hp[i];
          const b = base[i];
          if (t < 0) h[i] = Math.min(p, b + t);
          else h[i] = p >= b - 0.3 ? Math.max(p, b + t) : p;
        }
      }
    };

    /* ---------- Lighting ---------- */

    const SAMPLES = [2, 4, 7, 11];
    let soff = [];
    const shade = (x0, y0, x1, y1) => {
      x0 = Math.max(PAD, x0);
      y0 = Math.max(PAD, y0);
      x1 = Math.min(PAD + VW, x1);
      y1 = Math.min(PAD + VH, y1);
      if (x1 <= x0 || y1 <= y0) return;
      const d = img.data;
      for (let y = y0; y < y1; y++) {
        let p = ((y - PAD) * VW + (x0 - PAD)) * 4;
        for (let x = x0; x < x1; x++, p += 4) {
          const i = y * GW + x;
          const hc = h[i];
          const nx = (h[i - 1] - h[i + 1]) * 0.5;
          const ny = (h[i - GW] - h[i + GW]) * 0.5;
          const lam = (nx * L3[0] + ny * L3[1] + L3[2]) / Math.sqrt(nx * nx + ny * ny + 1);
          let sh = 0;
          for (let k = 0; k < 4; k++) {
            const o = h[i + soff[k]] - hc - SAMPLES[k] * TANE;
            if (o > 0) sh = Math.max(sh, Math.min(1, o * 0.7));
          }
          const b = (0.34 + 0.66 * Math.max(0, lam)) * (1 - 0.5 * sh);
          const dd = clamp((base[i] - hc) / 7, 0, 1);
          const l = lamp[i];
          // Bright areas lean warm white, dark areas cool blue; packed snow is a little bluer
          d[p] = (60 + 190 * b - 24 * dd) * l;
          d[p + 1] = (68 + 180 * b - 9 * dd) * l;
          d[p + 2] = (90 + 148 * b + 6 * dd) * l;
          d[p + 3] = 255;
        }
      }
    };

    const markDirty = (x0, y0, x1, y1) => {
      const m = 13;
      if (!dirty) dirty = [x0 - 2, y0 - 2, x1 + m, y1 + m];
      else {
        dirty[0] = Math.min(dirty[0], x0 - 2);
        dirty[1] = Math.min(dirty[1], y0 - 2);
        dirty[2] = Math.max(dirty[2], x1 + m);
        dirty[3] = Math.max(dirty[3], y1 + m);
      }
    };

    /* ---------- Prints ---------- */

    // Boot sole: forefoot + heel; the tread presses deeper and leaves snow ridges between the lugs
    const bootSdf = (x, y, L) => {
      const W = L * 0.4;
      const fore = ell(x - W * 0.06, y + L * 0.2, W * 0.5, L * 0.31);
      const heel = ell(x + W * 0.02, y - L * 0.31, W * 0.38, L * 0.19);
      const s = smin(fore, heel, L * 0.06);
      let tread = 1;
      if (s < -L * 0.035) {
        const t = y < L * 0.08 ? ((y + Math.abs(x) * 0.8) / (L * 0.085)) % 1 : (y / (L * 0.075)) % 1;
        const tt = t < 0 ? t + 1 : t;
        tread = 0.78 + 0.22 * sstep(0.12, 0.2, tt) * (1 - sstep(0.55, 0.63, tt));
      }
      return [s, tread];
    };
    const mittenSdf = (x, y, L) => {
      const W = L * 0.62;
      const palm = ell(x, y + L * 0.02, W * 0.4, L * 0.52);
      // The thumb starts low on the side and angles up and outward
      const c = Math.cos(0.55);
      const s = Math.sin(0.55);
      const tx = x - W * 0.47;
      const ty = y - L * 0.02;
      const thumb = ell(tx * c + ty * s, -tx * s + ty * c, W * 0.16, L * 0.27);
      const sd = smin(palm, thumb, L * 0.025);
      // Knit stitches of the mitten: rows of small Vs
      const kx = x / (L * 0.07);
      const ky = y / (L * 0.06) + Math.abs((kx % 1 + 1) % 1 - 0.5) * 1.1;
      const kt = (ky % 1 + 1) % 1;
      const knit = sd < -L * 0.03 ? 0.8 + 0.2 * sstep(0.15, 0.3, kt) * (1 - sstep(0.62, 0.78, kt)) : 1;
      const cuff = y > L * 0.36 && sd < -2 ? 0.9 + 0.1 * Math.abs(Math.sin(x / (L * 0.025))) : 1;
      return [sd, y > L * 0.36 ? cuff : knit];
    };

    const toGrid = (sx, sy) => [PAD + sx / cs, PAD + sy / cs];

    // Precompute the mask for one print (M: how much each cell is pressed down, R: snow pushed out to the edges)
    const makeStamp = (sx, sy, ang, kind, mirror) => {
      const L = kind === 'boot' ? BL : BL * 0.78;
      const fn = kind === 'boot' ? bootSdf : mittenSdf;
      const ext = L * 0.62 + BL * 0.12;
      const [gx, gy] = toGrid(sx, sy);
      const r = Math.ceil(ext / cs);
      const x0 = Math.round(gx) - r;
      const y0 = Math.round(gy) - r;
      const n = r * 2 + 1;
      const M = new Float32Array(n * n);
      const R = new Float32Array(n * n);
      const c = Math.cos(-ang);
      const s = Math.sin(-ang);
      const rw = BL * 0.055;
      const soft = cs * 1.1;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const px = (x0 + i - gx) * cs;
          const py = (y0 + j - gy) * cs;
          let lx = px * c - py * s;
          const ly = px * s + py * c;
          if (mirror) lx = -lx;
          const [sd, mod] = fn(lx, ly, L);
          const k = j * n + i;
          M[k] = sstep(soft, -soft, sd) * mod;
          if (sd > -soft) R[k] = Math.exp(-(((sd - rw) / rw) ** 2));
        }
      }
      return { x0, y0, n, M, R, D: 0, sx, sy, L, kind, ang };
    };

    const applyStamp = (st, D) => {
      if (D <= st.D + 0.01) return;
      const dD = D - st.D;
      st.D = D;
      const { x0, y0, n, M, R } = st;
      for (let j = 0; j < n; j++) {
        const y = y0 + j;
        if (y < 1 || y >= GH - 1) continue;
        for (let i = 0; i < n; i++) {
          const x = x0 + i;
          if (x < 1 || x >= GW - 1) continue;
          const k = j * n + i;
          const g = y * GW + x;
          const m = M[k];
          if (m > 0.02) hp[g] = Math.min(hp[g], base[g] - D * m);
          if (m < 0.3 && R[k] > 0.02) hp[g] += dD * 0.28 * R[k] * (1 - m);
        }
      }
      compose(x0, y0, x0 + n, y0 + n);
      markDirty(x0, y0, x0 + n, y0 + n);
      markCover(st.sx, st.sy, st.L * 0.5 + 16);
    };

    const markCover = (sx, sy, rad) => {
      const [gx, gy] = toGrid(sx, sy);
      const rr = rad / cs;
      const a = Math.floor((gx - rr) / CC);
      const b = Math.ceil((gx + rr) / CC);
      const c = Math.floor((gy - rr) / CC);
      const e = Math.ceil((gy + rr) / CC);
      for (let y = Math.max(0, c); y <= Math.min(CH - 1, e); y++) {
        for (let x = Math.max(0, a); x <= Math.min(CW - 1, b); x++) {
          if (Math.hypot((x + 0.5) * CC - gx, (y + 0.5) * CC - gy) <= rr + CC * 0.35) cov[y * CW + x] = 1;
        }
      }
    };

    // Dragging: press a U-shaped trench along the segment and push up berms on both sides.
    // Trench depth and berm height depend only on the distance to the whole trench (taking the min / max respectively), so diagonals and turns have no jagged edges.
    const TL = BL * 0.16;
    const TD = 3.4;
    const RIM = 1.1;
    const trailSeg = (ax, ay, bx, by) => {
      const soft = cs * 2.3;
      const w = TL * 0.45;
      const ext = TL + soft + w * 2.2;
      const [gx0, gy0] = toGrid(Math.min(ax, bx) - ext, Math.min(ay, by) - ext);
      const [gx1, gy1] = toGrid(Math.max(ax, bx) + ext, Math.max(ay, by) + ext);
      const x0 = Math.max(1, Math.floor(gx0));
      const y0 = Math.max(1, Math.floor(gy0));
      const x1 = Math.min(GW - 1, Math.ceil(gx1));
      const y1 = Math.min(GH - 1, Math.ceil(gy1));
      const dx = bx - ax;
      const dy = by - ay;
      const ll = dx * dx + dy * dy || 1;
      for (let y = y0; y < y1; y++) {
        const py = (y - PAD) * cs;
        for (let x = x0; x < x1; x++) {
          const px = (x - PAD) * cs;
          const t = clamp(((px - ax) * dx + (py - ay) * dy) / ll, 0, 1);
          const d = Math.hypot(px - ax - dx * t, py - ay - dy * t);
          if (d > ext) continue;
          const i = y * GW + x;
          const g = -(TD + RIM) * (1 - sstep(-0.7 * TL, soft, d - TL));
          if (g < tg[i]) tg[i] = g;
          const r = RIM * Math.exp(-((Math.max(0, d - TL) / w) ** 2));
          if (r > th[i]) th[i] = r;
        }
      }
      compose(x0, y0, x1, y1);
      markDirty(x0, y0, x1, y1);
      const n = Math.max(1, Math.ceil(Math.sqrt(ll) / 20));
      for (let k = 0; k <= n; k++) markCover(ax + (dx * k) / n, ay + (dy * k) / n, TL + 14);
    };

    const crumbles = [];
    const crumbleEdge = (st) => {
      const n = reducedMotion ? 1 : 3 + ((Math.random() * 3) | 0);
      for (let t = 0; t < n; t++) {
        // Find a spot on the print's edge, slightly toward the inside
        for (let tries = 0; tries < 20; tries++) {
          const k = (Math.random() * st.M.length) | 0;
          const m = st.M[k];
          if (m < 0.35 || m > 0.75) continue;
          const gx = st.x0 + (k % st.n);
          const gy = st.y0 + ((k / st.n) | 0);
          const dirx = st.x0 + st.n / 2 - gx;
          const diry = st.y0 + st.n / 2 - gy;
          const l = Math.hypot(dirx, diry) || 1;
          crumbles.push({ gx: gx + (dirx / l) * 2.2, gy: gy + (diry / l) * 2.2, amp: rand(0.8, 1.8), r: rand(1.3, 2.4), k: 0, delay: rand(0.05, 0.7) });
          break;
        }
      }
    };

    /* ---------- Glints, snowflakes ---------- */

    let glints = [];
    const makeGlints = () => {
      const n = Math.round((v.w * v.h) / 2600);
      glints = Array.from({ length: n }, () => ({
        x: rand(0, v.w),
        y: rand(0, v.h),
        f: rand(1.2, 3.2),
        p: rand(0, 6.28),
        s: rand(0.8, 1.6),
      }));
    };
    const flakeSprite = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 24;
      const g = c.getContext('2d');
      const gr = g.createRadialGradient(12, 12, 0, 12, 12, 12);
      gr.addColorStop(0, 'rgba(250,250,255,0.95)');
      gr.addColorStop(0.35, 'rgba(240,244,250,0.55)');
      gr.addColorStop(1, 'rgba(235,240,250,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 24, 24);
      return c;
    })();
    const flakes = [];

    /* ---------- State ---------- */

    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    let snowT = 0;
    let lastPrint = null;
    let foot = 0;
    let mittenLast = false;
    let covT = 0;
    let coverage = 0;
    let hush = null;
    let time = 0;
    let since = 1;
    const ptrs = new Map();

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: v.w / 2, y: TOP + (v.h - TOP) * 0.48 });
    };

    build();
    soff = SAMPLES.map((k) => Math.round(-LXY[0] * k) + Math.round(-LXY[1] * k) * GW);
    showHint();
    const offResize = v.onResize(() => {
      build();
      soff = SAMPLES.map((k) => Math.round(-LXY[0] * k) + Math.round(-LXY[1] * k) * GW);
    });

    /* ---------- Sound ---------- */

    const ac = audioContext();
    const ready = () => {
      if (ac.state !== 'running') return false;
      noiseBuffer(ac);
      return true;
    };
    const crunch = (n, spread, gain) => {
      if (!ready()) return;
      let t = ac.currentTime + 0.004;
      let E = 1;
      for (let i = 0; i < n; i++) {
        t += (spread / n) * rand(0.4, 1.6);
        E *= 0.955;
        grain(ac, t, 'bandpass', logU(1000, 4000), rand(2, 7), Math.min(1, powerLaw() * 1.2) * E * gain, rand(0.003, 0.009));
      }
    };
    const press = () => {
      if (!ready()) return;
      const t = ac.currentTime + 0.003;
      // Muffled sound of fresh snow being packed down
      grain(ac, t, 'lowpass', 260, 0.8, 0.7, 0.09);
      crunch(24, 0.14, 1.15);
      if (Math.random() < 0.65) squeak(ac, t + rand(0.03, 0.08), 0.085);
    };

    /* ---------- Interaction ---------- */

    const startPrint = (q) => {
      q.mode = 'print';
      q.tp = time;
      let ang;
      // Mostly boot prints, with an occasional mitten print (never two in a row)
      const kind = !mittenLast && Math.random() < 0.18 ? 'mitten' : 'boot';
      mittenLast = kind === 'mitten';
      if (kind === 'boot') {
        // Face the direction from the previous step, alternating left and right
        const dx = lastPrint ? q.x0 - lastPrint.x : 0;
        const dy = lastPrint ? q.y0 - lastPrint.y : -1;
        const far = !lastPrint || Math.hypot(dx, dy) > BL * 3.2 || Math.hypot(dx, dy) < BL * 0.3;
        ang = far ? rand(-0.35, 0.35) : Math.atan2(dx, -dy);
        foot ^= 1;
        lastPrint = { x: q.x0, y: q.y0 };
      } else {
        ang = rand(-0.5, 0.5);
      }
      q.st = makeStamp(q.x0, q.y0, ang, kind, kind === 'boot' ? foot === 1 : Math.random() < 0.5);
      applyStamp(q.st, 2.6);
      api.haptic(9);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        ptrs.set(p.id, { x: p.x, y: p.y, x0: p.x, y0: p.y, t0: time, mode: 'wait', st: null, travel: 0 });
        press();
      },
      move(p, held) {
        if (!held) return;
        const q = ptrs.get(p.id);
        if (!q) return;
        const dist = Math.hypot(p.x - q.x0, p.y - q.y0);
        if (q.mode !== 'trail' && dist > (q.mode === 'wait' ? 10 : 22)) {
          if (q.mode === 'print') crumbleEdge(q.st);
          q.mode = 'trail';
          if (q.st == null) trailSeg(q.x0, q.y0, q.x0, q.y0);
          q.x = q.x0;
          q.y = q.y0;
        }
        if (q.mode !== 'trail') return;
        const seg = Math.hypot(p.x - q.x, p.y - q.y);
        if (seg < 3) return;
        trailSeg(q.x, q.y, p.x, p.y);
        q.travel += seg;
        q.speed = (q.speed ?? 0) * 0.7 + seg * 0.3;
        q.x = p.x;
        q.y = p.y;
      },
      up(p) {
        const q = ptrs.get(p.id);
        ptrs.delete(p.id);
        if (!q) return;
        if (q.mode === 'wait') startPrint(q);
        if (q.st) {
          applyStamp(q.st, Math.max(q.st.D, 3.4));
          crumbleEdge(q.st);
        }
      },
    });

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      time += dt;
      let anim = false;

      for (const q of ptrs.values()) {
        if (q.mode === 'wait' && time - q.t0 > 0.09) startPrint(q);
        if (q.mode === 'print') {
          // The longer the press, the deeper it sinks
          const t = time - q.tp;
          const D = 2.6 + 5.2 * (1 - Math.exp(-t / 0.55));
          const prev = q.st.D;
          applyStamp(q.st, D);
          const rate = (q.st.D - prev) / Math.max(dt, 1e-3);
          if (rate > 0.3 && ready()) {
            const n = Math.floor(rate * 9 * dt + Math.random());
            for (let i = 0; i < n; i++) grain(ac, ac.currentTime + Math.random() * dt, 'bandpass', logU(1000, 4000), rand(2, 6), powerLaw() * 0.85, rand(0.003, 0.008));
            if (Math.random() < dt * 1.6 * Math.min(1, rate / 3)) squeak(ac, ac.currentTime + 0.01, 0.06);
          }
        } else if (q.mode === 'trail') {
          // Carving snow: grain density follows the drag speed
          const sp = (q.speed ?? 0) / Math.max(dt, 1e-3);
          q.speed = (q.speed ?? 0) * 0.5;
          const lam = Math.min(170, sp * 0.22);
          if (lam > 1 && ready()) {
            const n = Math.floor(lam * dt + Math.random());
            const t0 = ac.currentTime + 0.005;
            for (let i = 0; i < n; i++) grain(ac, t0 + Math.random() * dt, 'bandpass', logU(1000, 4000), rand(2, 7), powerLaw() * 1.0, rand(0.003, 0.008));
            if (Math.random() < dt * 0.9) squeak(ac, t0, 0.05);
          }
        }
      }

      for (let i = crumbles.length - 1; i >= 0; i--) {
        const c = crumbles[i];
        if (c.delay > 0) {
          c.delay -= dt;
          continue;
        }
        const k0 = c.k;
        c.k = Math.min(1, c.k + dt / 0.28);
        const de = (1 - (1 - c.k) ** 2) - (1 - (1 - k0) ** 2);
        const r = Math.ceil(c.r * 2.5);
        const gx = Math.round(c.gx);
        const gy = Math.round(c.gy);
        for (let y = gy - r; y <= gy + r; y++) {
          for (let x = gx - r; x <= gx + r; x++) {
            if (x < 1 || y < 1 || x >= GW - 1 || y >= GH - 1) continue;
            const w = Math.exp(-((x - c.gx) ** 2 + (y - c.gy) ** 2) / (c.r * c.r));
            hp[y * GW + x] += c.amp * de * w;
          }
        }
        compose(gx - r, gy - r, gx + r + 1, gy + r + 1);
        markDirty(gx - r, gy - r, gx + r + 1, gy + r + 1);
        if (k0 === 0 && ready()) grain(ac, ac.currentTime, 'bandpass', logU(1500, 4000), 4, 0.12, 0.006);
        if (c.k >= 1) crumbles.splice(i, 1);
        anim = true;
      }

      // Coverage (computed every 0.2 s, playable area only)
      covT += dt;
      if (covT > 0.2 && !finished) {
        covT = 0;
        let a = 0;
        let b = 0;
        const yTop = PAD + TOP / cs;
        for (let y = 0; y < CH; y++) {
          const gy = (y + 0.5) * CC;
          if (gy < yTop || gy > PAD + VH - 4) continue;
          for (let x = 0; x < CW; x++) {
            const gx = (x + 0.5) * CC;
            if (gx < PAD || gx > PAD + VW - 1) continue;
            b++;
            a += cov[y * CW + x];
          }
        }
        coverage = b ? a / b : 0;
        if (coverage >= GOAL) {
          finished = true;
          snowT = 0;
          doneTimer = setTimeout(() => api.done(), 420);
          if (!hush) hush = api.sfx.hiss({ type: 'lowpass', freq: 900, q: 0.5 });
          hush.set(0.07);
        }
      }

      if (finished) {
        // Fresh snowfall: prints slowly fill in
        snowT += dt;
        const k = 1 - Math.exp(-dt * 0.95);
        for (let y = PAD - 2; y < PAD + VH + 2; y++) {
          for (let x = PAD - 2; x < PAD + VW + 2; x++) {
            const i = y * GW + x;
            hp[i] += (base[i] - hp[i]) * k;
            tg[i] -= tg[i] * k;
            th[i] -= th[i] * k;
          }
        }
        compose(PAD - 2, PAD - 2, PAD + VW + 2, PAD + VH + 2);
        full = true;
        anim = true;
        // Top-down snowflakes: drift down from in front of the camera, shrink as they fall, and blend into the surface when they land
        const target = reducedMotion ? 30 : Math.round((v.w * v.h) / 3200);
        let spawn = Math.min(8, target - flakes.length);
        while (spawn-- > 0) {
          flakes.push({ x: rand(0, v.w), y: rand(0, v.h), vx: rand(-14, 6), vy: rand(6, 22), ph: rand(0, 6.3), r: rand(2.5, 7), life: rand(0.9, 1.8), t: 0 });
        }
        if (snowT > 1.4) hush?.set(0.03);
      }
      for (let i = flakes.length - 1; i >= 0; i--) {
        const f = flakes[i];
        f.t += dt;
        f.x += (f.vx + Math.sin(f.ph) * 10) * dt;
        f.y += f.vy * dt;
        f.ph += dt * 1.6;
        if (f.t >= f.life) flakes.splice(i, 1);
      }

      if (ptrs.size || crumbles.length || flakes.length) anim = true;
      // With no activity, drop to about 20 fps and animate only the glints on the snow
      since += dt;
      const need = full || dirty || anim;
      if (!need && since < 0.05) return;
      since = 0;

      if (full) {
        shade(PAD, PAD, PAD + VW, PAD + VH);
        octx.putImageData(img, 0, 0);
        full = false;
        dirty = null;
      } else if (dirty) {
        const [x0, y0, x1, y1] = dirty;
        shade(x0, y0, x1, y1);
        const ax = clamp(x0 - PAD, 0, VW);
        const ay = clamp(y0 - PAD, 0, VH);
        octx.putImageData(img, 0, 0, ax, ay, clamp(x1 - PAD, 0, VW) - ax, clamp(y1 - PAD, 0, VH) - ay);
        dirty = null;
      }

      // The top canvas holds only glints and snowflakes
      v.clear();

      // Fine glints on the snow (only where nothing has stepped)
      if (!reducedMotion) {
        ctx.fillStyle = 'rgba(255,253,246,1)';
        for (const g of glints) {
          const a = Math.sin(time * g.f + g.p);
          if (a < 0.86) continue;
          const gx = Math.round(PAD + g.x / cs);
          const gy = Math.round(PAD + g.y / cs);
          const i = gy * GW + gx;
          if (!(i >= 0 && i < h.length) || Math.abs(h[i] - base[i]) > 0.4) continue;
          ctx.globalAlpha = ((a - 0.86) / 0.14) ** 2 * lamp[i];
          const s = g.s;
          ctx.fillRect(g.x - s * 0.5, g.y - s * 0.5, s, s);
          if (a > 0.97) {
            ctx.globalAlpha *= 0.5;
            ctx.fillRect(g.x - s * 2, g.y - 0.4, s * 4, 0.8);
            ctx.fillRect(g.x - 0.4, g.y - s * 2, 0.8, s * 4);
          }
        }
        ctx.globalAlpha = 1;
      }

      for (const f of flakes) {
        const k = f.t / f.life;
        const r = f.r * (1.9 - 1.3 * k);
        ctx.globalAlpha = Math.min(1, k * 5) * (1 - sstep(0.75, 1, k)) * 0.9;
        ctx.drawImage(flakeSprite, f.x - r, f.y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hush?.stop();
      off?.remove();
      v.destroy();
    };
  },
};
