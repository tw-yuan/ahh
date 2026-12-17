import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion } from '../kit.js';

// Pressure washing: press and drag to spray water and wash the dirt off the whole floor. The game wraps up once it is 96% clean.

const TOP = 76;
const SIDE = 16;
const MAX_W = 760;
const MAX_H = 900;
const GOAL = 0.96;
const TAU = Math.PI * 2;

// Reproducible random numbers: the pattern stays the same when the floor is redrawn on rotation
function seeded(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth value noise; a larger cell gives a coarser result
function valueNoise(rng, w, h, cell) {
  const gw = Math.ceil(w / cell) + 2;
  const gh = Math.ceil(h / cell) + 2;
  const g = new Float32Array(gw * gh).map(() => rng());
  return (x, y) => {
    const fx = x / cell;
    const fy = y / cell;
    const ix = fx | 0;
    const iy = fy | 0;
    let tx = fx - ix;
    let ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const o = iy * gw + ix;
    const a = g[o];
    const b = g[o + 1];
    const c = g[o + gw];
    const d = g[o + gw + 1];
    return a + (b - a) * tx + (c - a + (a - b + d - c) * tx) * ty;
  };
}

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const rgb = (c, k = 1, a = 1) => `rgba(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0},${a})`;

function sprite(size, stops) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/* ---------- Three floor types (world coordinates) ---------- */

function bevel(g, x, y, w, h, r, light, dark) {
  const s = g.createLinearGradient(x, y, x + w, y + h);
  s.addColorStop(0, light);
  s.addColorStop(0.5, 'rgba(0,0,0,0)');
  s.addColorStop(1, dark);
  g.strokeStyle = s;
  g.lineWidth = 1.6;
  g.beginPath();
  g.roundRect(x + 0.8, y + 0.8, w - 1.6, h - 1.6, r);
  g.stroke();
}

// Terracotta square tiles
function terracotta(g, W, H, rng) {
  const T = clamp(Math.min(W, H) / 4.6, 58, 92);
  const gap = 4;
  g.fillStyle = '#9b9080';
  g.fillRect(0, 0, W, H);
  const ox = -rng() * T;
  const oy = -rng() * T;
  for (let y = oy; y < H; y += T) {
    for (let x = ox; x < W; x += T) {
      const l = rng();
      const base = [lerp(150, 186, l), lerp(68, 94, l), lerp(48, 66, l)];
      const tx = x + gap / 2;
      const ty = y + gap / 2;
      const s = T - gap;
      const grad = g.createLinearGradient(tx, ty, tx + s, ty + s);
      grad.addColorStop(0, rgb(base, 1.08));
      grad.addColorStop(1, rgb(base, 0.88));
      g.fillStyle = grad;
      g.beginPath();
      g.roundRect(tx, ty, s, s, 3);
      g.fill();
      // Light and dark patches in the clay
      for (let i = 0; i < 26; i++) {
        g.fillStyle = rng() < 0.5 ? 'rgba(100,36,20,0.16)' : 'rgba(240,170,130,0.12)';
        g.beginPath();
        g.arc(tx + rng() * s, ty + rng() * s, 0.6 + rng() * 1.8, 0, TAU);
        g.fill();
      }
      bevel(g, tx, ty, s, s, 3, 'rgba(255,214,190,0.3)', 'rgba(50,14,6,0.4)');
    }
  }
}

// Wooden deck: boards run along the long side
function decking(g, W, H, rng) {
  const along = W >= H;
  const L = along ? W : H;
  const S = along ? H : W;
  g.save();
  if (!along) {
    g.translate(W, 0);
    g.rotate(Math.PI / 2);
  }
  g.fillStyle = '#1c1612';
  g.fillRect(0, 0, L, S);
  const n = Math.max(3, Math.round(S / 50));
  const P = S / n;
  const gap = 4.5;
  for (let k = 0; k < n; k++) {
    const y = k * P + gap / 2;
    const h = P - gap;
    let x = -rng() * L * 0.6;
    while (x < L) {
      const len = L * lerp(0.45, 0.85, rng());
      const l = rng();
      const base = [lerp(132, 172, l), lerp(90, 120, l), lerp(58, 80, l)];
      const grad = g.createLinearGradient(0, y, 0, y + h);
      grad.addColorStop(0, rgb(base, 1.08));
      grad.addColorStop(0.5, rgb(base, 1));
      grad.addColorStop(1, rgb(base, 0.84));
      g.fillStyle = grad;
      g.beginPath();
      g.roundRect(x + 1.5, y, len - 3, h, 2.5);
      g.fill();
      g.save();
      g.clip();
      // Wood grain
      for (let i = 0; i < 9; i++) {
        const yy = y + rng() * h;
        const amp = 0.6 + rng() * 1.6;
        const fr = 0.01 + rng() * 0.02;
        const ph = rng() * 6;
        g.strokeStyle = rng() < 0.7 ? `rgba(70,40,20,${0.12 + rng() * 0.14})` : 'rgba(255,220,170,0.1)';
        g.lineWidth = 0.6 + rng() * 1.2;
        g.beginPath();
        for (let xx = x; xx <= x + len; xx += 12) {
          const yv = yy + Math.sin(xx * fr + ph) * amp;
          if (xx === x) g.moveTo(xx, yv); else g.lineTo(xx, yv);
        }
        g.stroke();
      }
      if (rng() < 0.35) {
        const kx = x + len * (0.2 + rng() * 0.6);
        const ky = y + h * (0.3 + rng() * 0.4);
        for (let r = 1; r < 4; r++) {
          g.strokeStyle = `rgba(70,38,18,${0.35 - r * 0.07})`;
          g.lineWidth = 1;
          g.beginPath();
          g.ellipse(kx, ky, 3 + r * 3.5, 1.5 + r * 1.6, 0, 0, TAU);
          g.stroke();
        }
      }
      g.restore();
      bevel(g, x + 1.5, y, len - 3, h, 2.5, 'rgba(255,225,180,0.22)', 'rgba(20,10,4,0.45)');
      // Screws
      for (const sx of [x + 11, x + len - 11]) {
        for (const sy of [y + h * 0.28, y + h * 0.72]) {
          g.fillStyle = 'rgba(40,30,24,0.8)';
          g.beginPath();
          g.arc(sx, sy, 2.2, 0, TAU);
          g.fill();
          g.fillStyle = 'rgba(230,210,180,0.35)';
          g.beginPath();
          g.arc(sx - 0.6, sy - 0.6, 0.9, 0, TAU);
          g.fill();
        }
      }
      x += len;
    }
  }
  g.restore();
}

// Patterned stone tiles (encaustic tiles)
function patterned(g, W, H, rng) {
  const T = clamp(Math.min(W, H) / 3.8, 72, 112);
  const gap = 3;
  const cream = [204, 193, 170];
  const slate = [86, 99, 102];
  const accent = rng() < 0.5 ? [166, 98, 74] : [176, 136, 70];
  g.fillStyle = '#5f594f';
  g.fillRect(0, 0, W, H);
  const ox = -rng() * T;
  const oy = -rng() * T;
  for (let y = oy; y < H; y += T) {
    for (let x = ox; x < W; x += T) {
      const tx = x + gap / 2;
      const ty = y + gap / 2;
      const s = T - gap;
      const cx = tx + s / 2;
      const cy = ty + s / 2;
      const l = 0.94 + rng() * 0.1;
      g.save();
      g.beginPath();
      g.roundRect(tx, ty, s, s, 2);
      g.clip();
      g.fillStyle = rgb(cream, l);
      g.fillRect(tx, ty, s, s);
      // Quarter circles at the corners that join into full circles
      for (const [px, py] of [[tx, ty], [tx + s, ty], [tx, ty + s], [tx + s, ty + s]]) {
        g.fillStyle = rgb(slate, l);
        g.beginPath();
        g.arc(px, py, s * 0.3, 0, TAU);
        g.fill();
        g.fillStyle = rgb(cream, l);
        g.beginPath();
        g.arc(px, py, s * 0.19, 0, TAU);
        g.fill();
        g.fillStyle = rgb(accent, l);
        g.beginPath();
        g.arc(px, py, s * 0.09, 0, TAU);
        g.fill();
      }
      // Thin diamond lines
      g.strokeStyle = rgb(slate, l, 0.75);
      g.lineWidth = Math.max(1.2, s * 0.022);
      g.beginPath();
      g.moveTo(cx, ty + s * 0.12);
      g.lineTo(tx + s * 0.88, cy);
      g.lineTo(cx, ty + s * 0.88);
      g.lineTo(tx + s * 0.12, cy);
      g.closePath();
      g.stroke();
      // Four-petal flower in the middle
      g.fillStyle = rgb(accent, l);
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        g.beginPath();
        g.ellipse(cx + Math.cos(a) * s * 0.11, cy + Math.sin(a) * s * 0.11, s * 0.11, s * 0.055, a, 0, TAU);
        g.fill();
      }
      g.fillStyle = rgb(slate, l);
      g.beginPath();
      g.arc(cx, cy, s * 0.045, 0, TAU);
      g.fill();
      // Fine speckles in the stone
      for (let i = 0; i < 14; i++) {
        g.fillStyle = rng() < 0.5 ? 'rgba(60,50,40,0.12)' : 'rgba(255,250,235,0.12)';
        g.beginPath();
        g.arc(tx + rng() * s, ty + rng() * s, 0.6 + rng() * 1.6, 0, TAU);
        g.fill();
      }
      g.restore();
      bevel(g, tx, ty, s, s, 2, 'rgba(255,250,230,0.3)', 'rgba(20,16,10,0.35)');
    }
  }
}

const GROUNDS = [terracotta, decking, patterned];

// Rectangle minus a rounded rectangle: used to cut out the four corners
function corners(w, h, r) {
  const p = new Path2D();
  p.rect(-1, -1, w + 2, h + 2);
  p.roundRect(0, 0, w, h, r);
  return p;
}

// Reads the bottom safe area
function safeBottom(stage) {
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.paddingBottom = 'env(safe-area-inset-bottom)';
  stage.append(probe);
  const v = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  probe.remove();
  return v;
}

const layer = (tag, parent) => {
  const el = document.createElement(tag);
  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.width = '100%';
  el.style.height = '100%';
  parent.append(el);
  return el;
};

export default {
  id: 'pressure-wash',
  label: 'Pressure washing',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7l16 16"/><path d="M8 19l6-6"/><path d="M22 24l-6 14M22 24l3 15M22 24l13 11" opacity=".55"/><path d="M6 43h10" opacity=".4" stroke-dasharray="2 4"/><path d="M21 43h21"/></svg>`,

  mount(stage, api) {
    const seed = (Math.random() * 2 ** 31) | 0;
    const drawGround = GROUNDS[Math.floor(Math.random() * GROUNDS.length)];
    const bottom = 24 + safeBottom(stage);

    // Floor container: base image, wet marks, sheen, dirt, vignette, and the finishing light
    const box = document.createElement('div');
    box.style.position = 'absolute';
    box.style.borderRadius = '16px';
    box.style.pointerEvents = 'none';
    box.style.boxShadow = '0 26px 60px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.05)';
    stage.append(box);
    const ground = layer('canvas', box);
    const wet = layer('canvas', box);
    const sheen = layer('canvas', box);
    const dirt = layer('canvas', box);
    const shade = layer('div', box);
    const band = layer('div', box);
    shade.style.borderRadius = '16px';
    shade.style.background = 'radial-gradient(120% 90% at 38% 30%, rgba(0,0,0,0) 45%, rgba(10,8,6,.42) 100%)';
    band.style.width = '45%';
    band.style.height = '140%';
    band.style.top = '-20%';
    band.style.opacity = '0';
    band.style.background = 'linear-gradient(90deg, rgba(255,246,226,0), rgba(255,246,226,.42), rgba(255,246,226,0))';

    const v = makeCanvas(stage); // Top layer: water jet and spray; also receives pointer input
    const { ctx } = v;

    // World size is set from the screen on entry; after that it is only scaled or rotated 90 degrees
    const availW = () => v.w - SIDE * 2;
    const availH = () => v.h - TOP - bottom;
    const W = Math.round(clamp(availW(), 200, MAX_W));
    const H = Math.round(clamp(availH(), 200, MAX_H));
    const R = clamp(Math.sqrt(W * H) * 0.06, 22, 54);

    // Dirt layer: resolution capped at about 300,000 pixels
    const ds = Math.min(1, Math.sqrt(300000 / (W * H)));
    dirt.width = Math.round(W * ds);
    dirt.height = Math.round(H * ds);
    const dctx = dirt.getContext('2d');

    // Wet marks and sheen: quarter resolution, which looks naturally soft when scaled up
    const ws = 0.25;
    wet.width = sheen.width = Math.ceil(W * ws);
    wet.height = sheen.height = Math.ceil(H * ws);
    const wctx = wet.getContext('2d');
    const sctx = sheen.getContext('2d');
    wet.style.opacity = '0.9';
    sheen.style.opacity = '0.75';
    // Lamp reflection on the wet floor: a soft glow at the top left plus a diagonal streak
    const sw = sheen.width;
    const sh = sheen.height;
    const lamp = sctx.createRadialGradient(sw * 0.3, sh * 0.26, 0, sw * 0.3, sh * 0.26, Math.max(sw, sh) * 0.55);
    lamp.addColorStop(0, 'rgba(255,246,228,0.55)');
    lamp.addColorStop(0.5, 'rgba(255,246,228,0.16)');
    lamp.addColorStop(1, 'rgba(255,246,228,0)');
    const streak = sctx.createLinearGradient(0, 0, sw, sh);
    [[0, 0], [0.5, 0], [0.57, 0.22], [0.64, 0], [1, 0]].forEach(([o, a]) => streak.addColorStop(o, `rgba(255,246,228,${a})`));

    const wetCorners = corners(wet.width, wet.height, 16 * ws);
    const wetSprite = sprite(64, [[0, 'rgba(12,6,2,0.12)'], [0.6, 'rgba(12,6,2,0.08)'], [1, 'rgba(12,6,2,0)']]);
    const mistSprite = sprite(64, [[0, 'rgba(228,238,242,0.9)'], [0.5, 'rgba(228,238,242,0.35)'], [1, 'rgba(228,238,242,0)']]);
    const glowSprite = sprite(64, [[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(225,240,248,0.7)'], [1, 'rgba(200,225,240,0)']]);

    // Generate the dirt: brownish-gray base, mottling, moss, thicker near the edges
    {
      const rng = seeded(seed ^ 0x5bd1e995);
      const w = dirt.width;
      const h = dirt.height;
      const sc = 1 / ds;
      const o1 = valueNoise(rng, w * sc, h * sc, 110);
      const o2 = valueNoise(rng, w * sc, h * sc, 42);
      const o3 = valueNoise(rng, w * sc, h * sc, 15);
      const o4 = valueNoise(rng, w * sc, h * sc, 5);
      const m1 = valueNoise(rng, w * sc, h * sc, 70);
      const m2 = valueNoise(rng, w * sc, h * sc, 20);
      const img = dctx.createImageData(w, h);
      const px = img.data;
      const edgeW = Math.min(w, h) * 0.12;
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i += 4) {
          const X = x * sc;
          const Y = y * sc;
          const fine = o4(X, Y);
          const n = 0.45 * o1(X, Y) + 0.33 * o2(X, Y) + 0.22 * o3(X, Y);
          const edge = 1 - clamp(Math.min(x, y, w - 1 - x, h - 1 - y) / edgeW, 0, 1);
          const t = clamp(n * 1.5 - 0.3 + (fine - 0.5) * 0.35 - edge * 0.3, 0, 1);
          let r = 44 + t * 74;
          let g = 39 + t * 66;
          let b = 31 + t * 52;
          const mk = smooth(0.55, 0.78, m1(X, Y) * 0.7 + m2(X, Y) * 0.3) * (0.5 + 0.5 * fine);
          r = lerp(r, 60 + t * 24, mk);
          g = lerp(g, 68 + t * 26, mk);
          b = lerp(b, 38 + t * 14, mk);
          const grain = (Math.random() - 0.5) * 16;
          px[i] = r + grain;
          px[i + 1] = g + grain;
          px[i + 2] = b + grain * 0.8;
          px[i + 3] = 255 * (0.9 + 0.08 * (1 - t));
        }
      }
      dctx.putImageData(img, 0, 0);
      // Small lichen dots and dried water stains
      for (let c = 0; c < (w * h) / 14000; c++) {
        const cx = rng() * w;
        const cy = rng() * h;
        for (let k = 0; k < 6; k++) {
          dctx.fillStyle = `rgba(${150 + rng() * 20},${150 + rng() * 16},${118},${0.2 + rng() * 0.3})`;
          dctx.beginPath();
          dctx.arc(cx + rand(-9, 9), cy + rand(-9, 9), 0.8 + rng() * 2.4, 0, TAU);
          dctx.fill();
        }
      }
      dctx.globalCompositeOperation = 'source-atop';
      for (let c = 0; c < 7; c++) {
        const cx = rng() * w;
        const cy = rng() * h;
        const rr = (0.1 + rng() * 0.2) * Math.min(w, h);
        const gr = dctx.createRadialGradient(cx, cy, 0, cx, cy, rr);
        gr.addColorStop(0, 'rgba(20,16,10,0.28)');
        gr.addColorStop(1, 'rgba(20,16,10,0)');
        dctx.fillStyle = gr;
        dctx.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
      }
      dctx.globalCompositeOperation = 'destination-out';
      dctx.fillStyle = '#000';
      dctx.fill(corners(dirt.width, dirt.height, 16 * ds), 'evenodd');
    }

    // Cleanliness grid
    const CS = R * 0.5;
    const GX = Math.ceil(W / CS);
    const GY = Math.ceil(H / CS);
    const clean = new Uint8Array(GX * GY);
    let cleanCount = 0;

    let k = 1;
    let rot = false;
    let cx = 0;
    let cy = 0;
    let removeHint = null;
    let touched = false;
    let drawn = null; // Area the spray covered in the last frame; the next frame clears only this area

    const renderGround = () => {
      const dpr = v.dpr;
      ground.width = Math.round(W * k * dpr);
      ground.height = Math.round(H * k * dpr);
      const g = ground.getContext('2d');
      g.setTransform(k * dpr, 0, 0, k * dpr, 0, 0);
      g.save();
      g.beginPath();
      g.roundRect(0, 0, W, H, 16 / k);
      g.clip();
      drawGround(g, W, H, seeded(seed));
      g.restore();
    };

    const layout = () => {
      const aw = availW();
      const ah = availH();
      const k0 = Math.min(aw / W, ah / H);
      const k1 = Math.min(aw / H, ah / W);
      rot = k1 > k0 * 1.15;
      k = Math.max(0.2, rot ? k1 : k0);
      cx = v.w / 2;
      cy = TOP + ah / 2;
      box.style.width = `${W * k}px`;
      box.style.height = `${H * k}px`;
      box.style.left = `${cx - (W * k) / 2}px`;
      box.style.top = `${cy - (H * k) / 2}px`;
      box.style.transform = rot ? 'rotate(90deg)' : 'none';
      renderGround();
      drawn = null;
      if (!touched) {
        removeHint?.();
        const span = Math.min(W * k, 360) * 0.32;
        removeHint = api.hint({ x: cx - span, y: cy, toX: cx + span, toY: cy });
      }
    };
    layout();
    const offResize = v.onResize(layout);

    const toWorld = (p) => {
      const dx = (p.x - cx) / k;
      const dy = (p.y - cy) / k;
      return rot ? { x: W / 2 + dy, y: H / 2 - dx } : { x: W / 2 + dx, y: H / 2 + dy };
    };

    // One spray point: erase dirt, leave a wet mark, update the grid. Returns the number of newly cleaned cells
    const stamp = (x, y) => {
      dctx.beginPath();
      dctx.arc(x * ds, y * ds, R * ds * rand(0.93, 1), 0, TAU);
      dctx.fill();
      const wr = R * 1.5 * ws;
      wctx.drawImage(wetSprite, x * ws - wr, y * ws - wr, wr * 2, wr * 2);
      let gained = 0;
      const r2 = (R * 1.02) ** 2;
      const i0 = Math.max(0, Math.floor((x - R) / CS));
      const i1 = Math.min(GX - 1, Math.floor((x + R) / CS));
      const j0 = Math.max(0, Math.floor((y - R) / CS));
      const j1 = Math.min(GY - 1, Math.floor((y + R) / CS));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = j * GX + i;
          if (clean[id]) continue;
          const px = Math.min((i + 0.5) * CS, W - 1) - x;
          const py = Math.min((j + 0.5) * CS, H - 1) - y;
          if (px * px + py * py <= r2) {
            clean[id] = 1;
            gained++;
          }
        }
      }
      cleanCount += gained;
      return gained;
    };

    const sweep = (a, b) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (R * 0.3)));
      let gained = 0;
      for (let s = 1; s <= n; s++) gained += stamp(lerp(a.x, b.x, s / n), lerp(a.y, b.y, s / n));
      return gained;
    };

    /* ---------- Interaction ---------- */
    let pid = null;
    let last = null; // World coordinates
    let spot = { x: 0, y: 0 }; // Screen coordinates
    let lastT = 0;
    let speed = 0;
    let hiss = null;
    let wetAge = 99;
    let fadeAcc = 0;
    let dirtyHits = 0;
    let crunchT = 0;
    let buzzT = 0;
    let finished = false;
    let doneTimer = 0;
    const drops = [];
    const mists = [];

    const finish = () => {
      finished = true;
      box.style.overflow = 'hidden'; // The finishing light sweeps only over the floor
      dirt.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 650, easing: 'ease-out', fill: 'forwards' });
      if (!reducedMotion) {
        band.animate(
          [
            { opacity: 0, transform: 'translateX(-110%) skewX(-18deg)' },
            { opacity: 1, offset: 0.2 },
            { opacity: 1, offset: 0.75 },
            { opacity: 0, transform: 'translateX(250%) skewX(-18deg)' },
          ],
          { duration: 1000, easing: 'cubic-bezier(.35,.1,.25,1)' },
        );
      }
      doneTimer = setTimeout(() => api.done(), 380);
    };

    const hit = (gained) => {
      if (!gained) return;
      dirtyHits += gained;
      if (!finished && cleanCount >= clean.length * GOAL) finish();
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (pid !== null) return;
        pid = p.id;
        touched = true;
        removeHint?.();
        removeHint = null;
        hiss ??= api.sfx.hiss({ type: 'bandpass', freq: 2400, q: 0.45 });
        spot = { x: p.x, y: p.y };
        lastT = e.timeStamp;
        last = toWorld(p);
        hit(stamp(last.x, last.y));
        wetAge = 0;
      },
      move(p, held, e) {
        if (!held || p.id !== pid) return;
        const dt = Math.max(1, e.timeStamp - lastT) / 1000;
        const inst = Math.hypot(p.x - spot.x, p.y - spot.y) / dt;
        speed = lerp(speed, Math.min(inst, 3000), 0.25);
        lastT = e.timeStamp;
        spot = { x: p.x, y: p.y };
        const w = toWorld(p);
        hit(sweep(last, w));
        last = w;
        wetAge = 0;
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
      },
    });

    const emit = (dt) => {
      const scale = k * R / 30;
      const n = Math.round(dt * 150 + rand(0, 1));
      for (let i = 0; i < n; i++) {
        const a = rand(0, TAU);
        const s = rand(140, 460) * scale;
        drops.push({ x: spot.x + rand(-4, 4), y: spot.y + rand(-4, 4), vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: rand(0.16, 0.36), w: rand(1.2, 2.4), mud: false });
      }
      // Spraying a dirty spot kicks up muddy water
      const m = Math.min(10, dirtyHits);
      for (let i = 0; i < m; i++) {
        const a = rand(0, TAU);
        const s = rand(60, 260) * scale;
        drops.push({ x: spot.x + rand(-R, R) * 0.5 * k, y: spot.y + rand(-R, R) * 0.5 * k, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: rand(0.25, 0.55), w: rand(1.2, 2.8) * Math.sqrt(scale), mud: true });
      }
      if (Math.random() < dt * 14) {
        mists.push({ x: spot.x + rand(-6, 6), y: spot.y + rand(-6, 6), t: 0, life: rand(0.6, 1), r0: R * k * 0.6, r1: R * k * rand(1.6, 2.4) });
      }
      while (drops.length > 260) drops.shift();
      while (mists.length > 30) mists.shift();
    };

    let painted = true;
    const stopLoop = loop((dt) => {
      const held = pid !== null;
      if (!held) speed *= Math.exp(-dt * 10);
      else speed *= Math.exp(-dt * 3);

      // Sound and haptics
      hiss?.set(held ? clamp(0.42 + speed / 1700, 0, 1) * 0.85 : 0, 1900 + clamp(speed, 0, 1500) * 0.7);
      crunchT -= dt;
      buzzT -= dt;
      if (held && dirtyHits > 0) {
        if (crunchT <= 0) {
          api.sfx.crunch({ gain: 0.08 + Math.min(dirtyHits, 14) * 0.01, grains: 3, dur: 0.05 });
          crunchT = 0.07;
        }
        if (buzzT <= 0) {
          api.haptic(5);
          buzzT = 0.1;
        }
      }

      if (held) emit(dt);
      dirtyHits = 0;

      // Wet marks dry slowly
      wetAge += dt;
      if (wetAge < 9) {
        fadeAcc += dt;
        if (fadeAcc >= 0.1) {
          fadeAcc = 0;
          wctx.globalCompositeOperation = 'destination-out';
          wctx.fillStyle = 'rgba(0,0,0,0.045)';
          wctx.fillRect(0, 0, wet.width, wet.height);
          wctx.fillStyle = '#000';
          wctx.fill(wetCorners, 'evenodd');
          wctx.globalCompositeOperation = 'source-over';
        }
        sctx.globalCompositeOperation = 'copy';
        sctx.drawImage(wet, 0, 0);
        sctx.globalCompositeOperation = 'source-in';
        sctx.fillStyle = lamp;
        sctx.fillRect(0, 0, sw, sh);
        sctx.globalCompositeOperation = 'lighter';
        sctx.fillStyle = streak;
        sctx.fillRect(0, 0, sw, sh);
        sctx.globalCompositeOperation = 'destination-in';
        sctx.drawImage(wet, 0, 0);
      }

      // Spray
      const busy = held || drops.length || mists.length;
      if (!busy && !painted) return;
      if (drawn) ctx.clearRect(drawn.x0, drawn.y0, drawn.x1 - drawn.x0, drawn.y1 - drawn.y0);
      else v.clear();
      painted = !!busy;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      const grow = (x, y, r) => {
        x0 = Math.min(x0, x - r);
        y0 = Math.min(y0, y - r);
        x1 = Math.max(x1, x + r);
        y1 = Math.max(y1, y + r);
      };
      // Spray is drawn only on the floor
      const pw = (rot ? H : W) * k;
      const ph = (rot ? W : H) * k;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, 16);
      ctx.clip();
      for (let i = mists.length - 1; i >= 0; i--) {
        const m = mists[i];
        m.t += dt;
        if (m.t >= m.life) { mists.splice(i, 1); continue; }
        const q = m.t / m.life;
        const r = lerp(m.r0, m.r1, 1 - (1 - q) ** 2);
        ctx.globalAlpha = 0.16 * (1 - q);
        ctx.drawImage(mistSprite, m.x - r, m.y - r, r * 2, r * 2);
        grow(m.x, m.y, r);
      }
      if (held) {
        const r = R * k;
        const jx = spot.x + (reducedMotion ? 0 : rand(-1, 1));
        const jy = spot.y + (reducedMotion ? 0 : rand(-1, 1));
        // Water jet: hits the floor at an angle, coming from the direction of the hand
        const tx = jx + r * 1.1;
        const ty = jy + r * 3.2;
        const jet = ctx.createLinearGradient(jx, jy, tx, ty);
        jet.addColorStop(0, 'rgba(240,248,250,0.6)');
        jet.addColorStop(1, 'rgba(240,248,250,0)');
        const nx = (ty - jy) / Math.hypot(tx - jx, ty - jy);
        const ny = -(tx - jx) / Math.hypot(tx - jx, ty - jy);
        ctx.fillStyle = jet;
        ctx.beginPath();
        ctx.moveTo(jx + nx * r * 0.14, jy + ny * r * 0.14);
        ctx.lineTo(tx + nx * r * 0.05, ty + ny * r * 0.05);
        ctx.lineTo(tx - nx * r * 0.05, ty - ny * r * 0.05);
        ctx.lineTo(jx - nx * r * 0.14, jy - ny * r * 0.14);
        ctx.fill();
        ctx.globalAlpha = 0.32;
        ctx.drawImage(glowSprite, jx - r * 1.6, jy - r * 1.6, r * 3.2, r * 3.2);
        grow(jx, jy, r * 1.6);
        grow(tx, ty, r * 0.2);
        // White foam at the impact point
        ctx.fillStyle = '#f2f7f8';
        for (let i = 0; i < 9; i++) {
          const a = rand(0, TAU);
          const d = rand(0.1, 0.62) * r;
          ctx.globalAlpha = rand(0.25, 0.6);
          ctx.beginPath();
          ctx.arc(jx + Math.cos(a) * d, jy + Math.sin(a) * d, rand(0.06, 0.16) * r, 0, TAU);
          ctx.fill();
        }
        ctx.globalAlpha = 0.7;
        ctx.drawImage(glowSprite, jx - r * 0.5, jy - r * 0.5, r, r);
      }
      ctx.lineCap = 'round';
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.t += dt;
        if (d.t >= d.life) { drops.splice(i, 1); continue; }
        const drag = Math.exp(-dt * (d.mud ? 5 : 3));
        d.vx *= drag;
        d.vy *= drag;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        const q = 1 - d.t / d.life;
        grow(d.x - d.vx * 0.008, d.y - d.vy * 0.008, Math.abs(d.vx * 0.008) + Math.abs(d.vy * 0.008) + d.w);
        if (d.mud) {
          ctx.globalAlpha = 0.85 * q;
          ctx.fillStyle = '#5e4f3c';
          ctx.beginPath();
          ctx.arc(d.x, d.y, d.w, 0, TAU);
          ctx.fill();
        } else {
          ctx.globalAlpha = 0.65 * q;
          ctx.strokeStyle = '#dcebf0';
          ctx.lineWidth = d.w;
          ctx.beginPath();
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(d.x - d.vx * 0.016, d.y - d.vy * 0.016);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      drawn = x0 < x1 ? { x0: x0 - 4, y0: y0 - 4, x1: x1 + 4, y1: y1 + 4 } : null;
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      v.destroy();
      box.remove();
    };
  },
};
