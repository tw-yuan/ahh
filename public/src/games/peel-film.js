import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion } from '../kit.js';

// Peeling a screen protector: grab the tab at the corner and pull toward the opposite corner. The film folds back along a crease, revealing a brighter, cleaner screen underneath.
// The crease is the perpendicular bisector between the tab tip and the finger. The lifted part stands up more as you pull (squashed along the pull direction),
// so you can peel it all the way while your finger is still inside the screen.

const TOP = 76;
const BOTTOM = 28;
const DONE_AT = 0.82; // The whole film comes off once about 82% is exposed
const DETACH_T = 0.32;
const FLY_T = 0.5;
const SHINE_T = 0.6;

const smooth = (x) => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};
const dot = (p, n) => p[0] * n[0] + p[1] * n[1];

// Converts a rounded rectangle into a convex polygon (clockwise)
function roundRectPoly(x, y, w, h, r, seg = 6) {
  const pts = [];
  const corners = [
    [x + w - r, y + r, -Math.PI / 2],
    [x + w - r, y + h - r, 0],
    [x + r, y + h - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return pts;
}

// Clips a convex polygon with the half-plane f(p) >= 0; cut collects the endpoints of the cut
function clip(pts, f, cut) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push(q);
      cut?.push(q);
    }
  }
  return out;
}

function area(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

function makeNoise() {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  const img = g.createImageData(96, 96);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() < 0.5 ? 255 : 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = Math.random() * 24;
  }
  g.putImageData(img, 0, 0);
  return c;
}

export default {
  id: 'peel-film',
  label: 'Peeling a screen protector',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="11" y="4" width="26" height="40" rx="6" opacity=".45"/><path d="M37 26.5H20.5V43z"/><path d="M15.5 10.5l4-4" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const noise = makeNoise();
    const noisePat = ctx.createPattern(noise, 'repeat');

    let dev = null; // Positions of the phone body, screen and film
    let wall = null; // Wallpaper (offscreen)
    let base = null; // Phone body + clean screen (offscreen)
    let tex = null; // How the screen looks with the film on (offscreen)
    let filmPoly = [];
    let filmArea = 1;
    let tabPoly = [];
    let ridges = [];
    let tip = [0, 0];
    let D = 1;

    let pv = [0, 0]; // Where the tab tip has been pulled (relative to its start, in units of film width and height)
    let grabOff = null;
    let recoil = null;
    let phase = 'peel'; // peel → detach → fly → gone
    let t = 0;
    let detach = null;
    let G = null;
    let dirty = true;
    let removeHint = null;
    let hiss = null;
    let lifted = false;
    let lastE = 0;
    let espd = 0;
    let buzzAt = 0;
    let doneTimer = 0;

    /* ---------- Layout and offscreen images ---------- */

    const layout = () => {
      const ax = 16;
      const ay = TOP + 10;
      const aw = v.w - 32;
      const ah = v.h - ay - BOTTOM;
      let type;
      let bw;
      let bh;
      if (ah >= 480) {
        type = 'phone';
        bh = Math.min(ah * 0.94, 720, (aw * 0.9) / 0.48);
        bw = bh * 0.48;
      } else {
        type = 'tablet';
        bh = Math.min(ah * 0.95, 560, (aw * 0.8) / 1.42);
        bw = bh * 1.42;
      }
      const x = Math.round(ax + (aw - bw) / 2);
      const y = Math.round(ay + (ah - bh) / 2);
      const r = type === 'phone' ? bw * 0.15 : bh * 0.075;
      const bez = type === 'phone' ? bw * 0.04 : bh * 0.06;
      const screen = { x: x + bez, y: y + bez, w: bw - 2 * bez, h: bh - 2 * bez, r: Math.max(4, r - bez * 0.8) };
      const ins = Math.max(2, bw * 0.008);
      const film = {
        x: screen.x + ins,
        y: screen.y + ins,
        w: screen.w - 2 * ins,
        h: screen.h - 2 * ins,
        r: Math.max(3, screen.r - ins),
      };
      dev = { type, x, y, w: bw, h: bh, r, screen, film };
      filmPoly = roundRectPoly(film.x, film.y, film.w, film.h, film.r);
      filmArea = area(filmPoly);

      // Tab: extends diagonally outward from the film's bottom-right rounded corner
      const o = [Math.SQRT1_2, Math.SQRT1_2];
      const q = [-o[1], o[0]];
      const fr = film.r;
      const B = [film.x + film.w - fr + fr * Math.SQRT1_2, film.y + film.h - fr + fr * Math.SQRT1_2];
      const tl = clamp(bw * 0.085, 22, 34);
      const hw = clamp(bw * 0.036, 9, 13);
      const rr = hw * 0.7;
      const loc = [[-8, -hw]];
      for (let i = 0; i <= 5; i++) {
        const a = -Math.PI / 2 + (i / 5) * (Math.PI / 2);
        loc.push([tl - rr + Math.cos(a) * rr, -hw + rr + Math.sin(a) * rr]);
      }
      for (let i = 0; i <= 5; i++) {
        const a = (i / 5) * (Math.PI / 2);
        loc.push([tl - rr + Math.cos(a) * rr, hw - rr + Math.sin(a) * rr]);
      }
      loc.push([-8, hw]);
      const toScreen = ([s, u]) => [B[0] + o[0] * s + q[0] * u, B[1] + o[1] * s + q[1] * u];
      tabPoly = loc.map(toScreen);
      ridges = [0.45, 0.6, 0.75].map((k) => [toScreen([tl * k, -hw * 0.5]), toScreen([tl * k, hw * 0.5])]);
      tip = toScreen([tl, 0]);
      D = Math.hypot(tip[0] - film.x, tip[1] - film.y);

      renderWall();
      renderBase();
      renderTex();
      dirty = true;
      if (removeHint) showHint();
    };

    const renderWall = () => {
      const s = dev.screen;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(s.w * dpr);
      c.height = Math.ceil(s.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const w = s.w;
      const h = s.h;
      // Dusk sky
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#2c2425');
      sky.addColorStop(0.26, '#5c3a37');
      sky.addColorStop(0.46, '#b56e56');
      sky.addColorStop(0.58, '#e6a676');
      sky.addColorStop(0.66, '#f2cd9a');
      sky.addColorStop(1, '#f2cd9a');
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      // Sun and glow
      const m = Math.min(w, h);
      const sx = w * 0.64;
      const sy = h * 0.585;
      const glow = g.createRadialGradient(sx, sy, 0, sx, sy, m * 0.6);
      glow.addColorStop(0, 'rgba(255,226,178,0.55)');
      glow.addColorStop(1, 'rgba(255,226,178,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, w, h);
      g.beginPath();
      g.arc(sx, sy, m * 0.075, 0, Math.PI * 2);
      g.fillStyle = '#fbe6c0';
      g.fill();
      // Layered hills
      const hill = (yb, amp, col, seed) => {
        g.beginPath();
        g.moveTo(0, h);
        for (let i = 0; i <= 48; i++) {
          const x = (i / 48) * w;
          const k = x / w;
          g.lineTo(x, h * yb - h * amp * (0.6 * Math.sin(k * 5.2 + seed) + 0.4 * Math.sin(k * 11.3 + seed * 2.1)));
        }
        g.lineTo(w, h);
        g.closePath();
        g.fillStyle = col;
        g.fill();
      };
      const seed = rand(0, 6);
      hill(0.62, 0.018, '#8d7066', seed);
      hill(0.69, 0.03, '#5d5a4c', seed + 1.7);
      hill(0.78, 0.04, '#3a3f35', seed + 3.1);
      hill(0.9, 0.035, '#232721', seed + 4.4);
      wall = c;
    };

    const camera = (g, a = 1) => {
      const { type, screen: s, x, y, w } = dev;
      const cx = type === 'phone' ? s.x + s.w / 2 : x + w / 2;
      const cy = type === 'phone' ? s.y + s.w * 0.06 : y + (s.y - y) / 2;
      const r = Math.max(3, dev.w * (type === 'phone' ? 0.024 : 0.009));
      g.globalAlpha = a;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fillStyle = '#070707';
      g.fill();
      g.beginPath();
      g.arc(cx - r * 0.3, cy - r * 0.3, r * 0.28, 0, Math.PI * 2);
      g.fillStyle = 'rgba(120,140,160,0.45)';
      g.fill();
      g.globalAlpha = 1;
    };

    const renderBase = () => {
      const { type, x, y, w, h, r, screen: s } = dev;
      const pad = 44;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil((w + pad * 2) * dpr);
      c.height = Math.ceil((h + pad * 2) * dpr);
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, (pad - x) * dpr, (pad - y) * dpr);

      // Side buttons
      g.fillStyle = '#34302b';
      g.beginPath();
      if (type === 'phone') {
        g.roundRect(x + w - 2, y + h * 0.24, 4.5, h * 0.1, 2);
        g.roundRect(x - 2.5, y + h * 0.2, 4.5, h * 0.06, 2);
        g.roundRect(x - 2.5, y + h * 0.28, 4.5, h * 0.06, 2);
      } else {
        g.roundRect(x + w * 0.1, y - 2.5, w * 0.08, 4.5, 2);
        g.roundRect(x + w * 0.8, y - 2.5, w * 0.1, 4.5, 2);
      }
      g.fill();

      // Shadow on the desk, then the phone body
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 30 * dpr;
      g.shadowOffsetY = 16 * dpr;
      g.beginPath();
      g.roundRect(x, y, w, h, r);
      const body = g.createLinearGradient(x, y, x + w, y + h);
      body.addColorStop(0, '#3b3732');
      body.addColorStop(1, '#22201d');
      g.fillStyle = body;
      g.fill();
      g.restore();

      // Metal frame
      g.beginPath();
      g.roundRect(x + 1, y + 1, w - 2, h - 2, r - 1);
      const rim = g.createLinearGradient(x, y, x + w, y + h);
      rim.addColorStop(0, '#7d7468');
      rim.addColorStop(0.5, '#3a3631');
      rim.addColorStop(1, '#5f584e');
      g.strokeStyle = rim;
      g.lineWidth = 2;
      g.stroke();

      // Black glass panel
      const ins = Math.max(3, w * 0.012);
      g.beginPath();
      g.roundRect(x + ins, y + ins, w - ins * 2, h - ins * 2, r - ins);
      g.fillStyle = '#0d0d0e';
      g.fill();

      // Clean screen: sharp and saturated, with one crisp highlight
      g.save();
      g.beginPath();
      g.roundRect(s.x, s.y, s.w, s.h, s.r);
      g.clip();
      g.drawImage(wall, s.x, s.y, s.w, s.h);
      const gl = g.createLinearGradient(s.x, s.y, s.x + s.w, s.y + s.h * 0.6);
      gl.addColorStop(0, 'rgba(255,255,255,0)');
      gl.addColorStop(0.27, 'rgba(255,255,255,0)');
      gl.addColorStop(0.3, 'rgba(255,255,255,0.11)');
      gl.addColorStop(0.36, 'rgba(255,255,255,0.03)');
      gl.addColorStop(0.4, 'rgba(255,255,255,0.08)');
      gl.addColorStop(0.43, 'rgba(255,255,255,0)');
      gl.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gl;
      g.fillRect(s.x, s.y, s.w, s.h);
      g.restore();
      camera(g);

      base = { c, x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
    };

    // Screen with the film on: blurry, darker, hazy white, slightly grainy, with soft reflections
    const renderTex = () => {
      const { film: f, screen: s } = dev;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(f.w * dpr);
      c.height = Math.ceil(f.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      g.beginPath();
      g.roundRect(0, 0, f.w, f.h, f.r);
      g.clip();

      const sm = document.createElement('canvas');
      sm.width = Math.max(8, Math.round(f.w / 4));
      sm.height = Math.max(8, Math.round(f.h / 4));
      sm.getContext('2d').drawImage(wall, (f.x - s.x) * dpr, (f.y - s.y) * dpr, f.w * dpr, f.h * dpr, 0, 0, sm.width, sm.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(sm, 0, 0, f.w, f.h);
      g.translate(-f.x, -f.y);
      camera(g, 0.8);
      g.translate(f.x, f.y);

      g.fillStyle = 'rgba(22,20,18,0.34)';
      g.fillRect(0, 0, f.w, f.h);
      g.fillStyle = 'rgba(222,226,230,0.11)';
      g.fillRect(0, 0, f.w, f.h);
      g.fillStyle = g.createPattern(noise, 'repeat');
      g.fillRect(0, 0, f.w, f.h);

      const rf = g.createLinearGradient(0, 0, f.w, f.h);
      rf.addColorStop(0, 'rgba(255,255,255,0.10)');
      rf.addColorStop(0.3, 'rgba(255,255,255,0.02)');
      rf.addColorStop(0.55, 'rgba(255,255,255,0.07)');
      rf.addColorStop(0.75, 'rgba(255,255,255,0.01)');
      rf.addColorStop(1, 'rgba(255,255,255,0.04)');
      g.fillStyle = rf;
      g.fillRect(0, 0, f.w, f.h);

      // A few small bubbles
      for (let i = 0; i < 4; i++) {
        const bx = rand(0.15, 0.85) * f.w;
        const by = rand(0.15, 0.85) * f.h;
        const br = rand(1.6, 4);
        g.beginPath();
        g.arc(bx, by, br, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,255,255,0.05)';
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.28)';
        g.lineWidth = 0.8;
        g.stroke();
      }
      tex = c;
    };

    const showHint = () => {
      removeHint?.();
      const f = dev.film;
      const mid = [(tabPoly[0][0] + tip[0]) / 2, (tabPoly[0][1] + tip[1]) / 2];
      removeHint = api.hint({ x: mid[0], y: mid[1], toX: f.x + f.w * 0.35, toY: f.y + f.h * 0.35 });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Crease geometry ---------- */

    // When first lifted it lies flat like a turned page, then stands up more as you pull
    const lift = (d) => lerp(0.75, 0.15, smooth(d / D));

    const geom = (fixed) => {
      const f = dev.film;
      let ang;
      let d;
      if (fixed) {
        ang = fixed.ang;
        d = fixed.d * D;
      } else {
        const vx = pv[0] * f.w;
        const vy = pv[1] * f.h;
        const raw = Math.atan2(vy, vx);
        // Pulling is only allowed toward the film (between left and up)
        ang = raw;
        if (ang > -Math.PI / 2 && ang <= Math.PI / 4) ang = -Math.PI / 2;
        else if (ang > Math.PI / 4) ang = Math.PI;
        d = Math.max(0, Math.hypot(vx, vy) * Math.cos(raw - ang));
      }
      const n = [Math.cos(ang), Math.sin(ang)];
      const fs = lift(d); // Squash ratio of the lifted part
      const e = d / (1 + fs); // Distance from the crease to the tab tip
      const k = 1 + fs;
      let c0 = Infinity;
      for (const p of tabPoly) c0 = Math.min(c0, dot(p, n));
      const stay = (p) => dot(p, n) - c0 - e; // >= 0 means still stuck down
      const cut = [];
      const U = clip(filmPoly, stay);
      const R = clip(filmPoly, (p) => -stay(p), cut);
      const map = (p) => {
        const s = -stay(p);
        return [p[0] + k * s * n[0], p[1] + k * s * n[1]];
      };
      const F = [tip[0] + n[0] * (c0 + e - dot(tip, n)), tip[1] + n[1] * (c0 + e - dot(tip, n))];
      return {
        ang,
        n,
        d,
        e,
        fs,
        U,
        R,
        cut,
        map,
        F,
        tabKeep: clip(tabPoly, stay),
        tabFlip: clip(tabPoly, (p) => -stay(p)),
        reveal: R.length > 2 ? area(R) / filmArea : 0,
        far: () => {
          let m = -Infinity;
          for (const p of filmPoly) m = Math.max(m, dot(p, n));
          return m - c0;
        },
      };
    };

    /* ---------- Drawing ---------- */

    const path = (pts, dx = 0, dy = 0) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p[0] + dx, p[1] + dy) : ctx.moveTo(p[0] + dx, p[1] + dy)));
      ctx.closePath();
    };

    const drawTab = (pts, segs, back) => {
      path(pts);
      ctx.fillStyle = back ? 'rgba(238,208,166,0.93)' : 'rgba(216,164,110,0.96)';
      ctx.fill();
      ctx.strokeStyle = back ? 'rgba(255,244,226,0.55)' : 'rgba(110,70,35,0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.save();
      path(pts);
      ctx.clip();
      ctx.beginPath();
      for (const [a, b] of segs) {
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.strokeStyle = back ? 'rgba(160,112,64,0.25)' : 'rgba(110,68,30,0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    };

    // Light band: places a band of width w and brightness peak on a 0..1 gradient
    const band = (gr, pos, w, peak) => {
      for (let i = 0; i <= 24; i++) {
        const x = i / 24;
        const a = peak * Math.max(0, 1 - Math.abs(x - pos) / w) ** 2;
        gr.addColorStop(x, `rgba(255,250,238,${a.toFixed(3)})`);
      }
    };

    const draw = (fly = 0, shine = -1) => {
      const g = G;
      const f = dev.film;
      v.clear();
      ctx.drawImage(base.c, base.x, base.y, base.w, base.h);

      // Film still stuck down
      if (g.U.length > 2) {
        ctx.save();
        path(g.U);
        ctx.clip();
        ctx.drawImage(tex, f.x, f.y, f.w, f.h);
        ctx.beginPath();
        ctx.roundRect(f.x + 0.5, f.y + 0.5, f.w - 1, f.h - 1, f.r);
        ctx.strokeStyle = 'rgba(255,255,255,0.24)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      if (g.tabKeep.length > 2) drawTab(g.tabKeep, ridges, false);

      const alpha = 1 - fly;
      if (g.R.length > 2 && alpha > 0) {
        // A slight shadow on the newly exposed screen next to the crease (the film is being lifted)
        const sw = clamp(g.e * 0.16, 4, 30);
        const sg = ctx.createLinearGradient(g.F[0], g.F[1], g.F[0] - g.n[0] * sw, g.F[1] - g.n[1] * sw);
        sg.addColorStop(0, `rgba(0,0,0,${0.3 * alpha})`);
        sg.addColorStop(1, 'rgba(0,0,0,0)');
        path(g.R);
        ctx.fillStyle = sg;
        ctx.fill();
      }

      // Lifted film
      const drift = reducedMotion ? 0 : ease.inOutSine(fly) * D * 0.3;
      const dx = g.n[0] * drift + g.n[1] * drift * 0.15;
      const dy = g.n[1] * drift - g.n[0] * drift * 0.15;
      const flap = g.R.length > 2 ? g.R.map(g.map) : [];
      if (flap.length > 2 && alpha > 0) {
        const depth = g.fs * g.e;
        ctx.save();
        ctx.globalAlpha = alpha;
        path(flap, dx + 3 + depth * 0.03, dy + 6 + depth * 0.05);
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fill();

        path(flap, dx, dy);
        if (depth > 1) {
          const F = [g.F[0] + dx, g.F[1] + dy];
          const fg = ctx.createLinearGradient(F[0], F[1], F[0] + g.n[0] * depth, F[1] + g.n[1] * depth);
          fg.addColorStop(0, 'rgba(255,255,255,0.62)');
          fg.addColorStop(0.07, 'rgba(238,242,246,0.42)');
          fg.addColorStop(0.45, 'rgba(222,228,234,0.28)');
          fg.addColorStop(1, 'rgba(210,217,224,0.34)');
          ctx.fillStyle = fg;
        } else {
          ctx.fillStyle = 'rgba(230,235,240,0.4)';
        }
        ctx.fill();
        ctx.fillStyle = noisePat;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();
        // Bright line along the crease
        if (g.cut.length === 2 && fly === 0) {
          ctx.beginPath();
          ctx.moveTo(g.cut[0][0], g.cut[0][1]);
          ctx.lineTo(g.cut[1][0], g.cut[1][1]);
          ctx.strokeStyle = 'rgba(255,255,255,0.14)';
          ctx.lineWidth = 5;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.75)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.restore();
      }
      if (g.tabFlip.length > 2 && alpha > 0) {
        ctx.save();
        ctx.globalAlpha = alpha;
        const mv = (p) => {
          const q = g.map(p);
          return [q[0] + dx, q[1] + dy];
        };
        drawTab(g.tabFlip.map(mv), ridges.map(([a, b]) => [mv(a), mv(b)]), true);
        ctx.restore();
      }

      // Light that sweeps across the screen on completion
      if (shine >= 0) {
        const s = dev.screen;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(s.x, s.y, s.w, s.h, s.r);
        ctx.clip();
        const gr = ctx.createLinearGradient(s.x, s.y, s.x + s.w, s.y + s.h);
        band(gr, lerp(-0.25, 1.25, ease.inOutSine(shine)), 0.16, 0.34);
        ctx.fillStyle = gr;
        ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.restore();
      }
    };

    /* ---------- Interaction ---------- */

    const startDetach = () => {
      phase = 'detach';
      t = 0;
      // Find the pull distance needed to lift the whole film
      let d = G.d;
      const eEnd = G.far() + 4;
      for (let i = 0; i < 6; i++) d = eEnd * (1 + lift(d));
      detach = { ang: G.ang, d0: G.d / D, d1: Math.max(d, G.d) / D };
      grabOff = null;
      recoil = null;
      hiss?.set(0.9, 4200);
      api.sfx.swish({ dur: 0.4, gain: 0.45, from: 1400, to: 5200 });
      api.haptic(16);
    };

    const startRecoil = () => {
      const len = Math.hypot(pv[0] * dev.film.w, pv[1] * dev.film.h);
      if (len < 1) return;
      const k = 1 - Math.min(0.05, 12 / len);
      recoil = { from: pv, to: [pv[0] * k, pv[1] * k], t: 0 };
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (phase !== 'peel') return;
        removeHint?.();
        removeHint = null;
        recoil = null;
        const f = dev.film;
        grabOff = [tip[0] + pv[0] * f.w - p.x, tip[1] + pv[1] * f.h - p.y];
        if (!hiss) hiss = api.sfx.hiss({ type: 'bandpass', freq: 2800, q: 0.8 });
      },
      move(p, held) {
        if (!held || !grabOff || phase !== 'peel') return;
        const f = dev.film;
        pv = [(p.x + grabOff[0] - tip[0]) / f.w, (p.y + grabOff[1] - tip[1]) / f.h];
        dirty = true;
      },
      up() {
        if (!grabOff) return;
        grabOff = null;
        hiss?.set(0);
        espd = 0;
        if (phase === 'peel') startRecoil();
      },
    });

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      if (phase === 'peel') {
        if (recoil) {
          recoil.t = Math.min(1, recoil.t + dt / 0.3);
          const k = ease.outCubic(recoil.t);
          pv = [lerp(recoil.from[0], recoil.to[0], k), lerp(recoil.from[1], recoil.to[1], k)];
          if (recoil.t >= 1) recoil = null;
          dirty = true;
        }
        if (!dirty && !grabOff) return;
        if (dirty) G = geom();
        const peeling = G.R.length > 2;
        // Adhesive peeling sound: faster is louder and brighter
        if (grabOff) {
          espd = lerp(espd, Math.max(0, (G.e - lastE) / Math.max(dt, 0.001)), 0.25);
          const lv = clamp(espd / 650, 0, 1);
          hiss?.set(peeling && espd > 6 ? 0.12 + 0.85 * lv : 0, 2500 + 1700 * lv);
          if (peeling && lv > 0.15 && Math.random() < lv * 0.15) {
            api.sfx.crunch({ grains: 1, gain: 0.08 + 0.12 * lv, dur: 0.015 });
          }
        }
        lastE = G.e;
        if (!dirty) return;
        if (peeling && !lifted) {
          lifted = true;
          api.sfx.click({ pitch: 0.55, gain: 0.35 });
          api.haptic(8);
        } else if (!peeling) {
          lifted = false;
        }
        if (G.reveal - buzzAt >= 0.07) {
          buzzAt = G.reveal;
          api.haptic(4);
        } else if (G.reveal < buzzAt - 0.07) {
          buzzAt = G.reveal;
        }
        if (G.reveal >= DONE_AT) startDetach();
        dirty = false;
        draw();
        return;
      }

      if (phase === 'gone') return;
      t += dt;
      if (phase === 'detach') {
        const k = ease.outCubic(Math.min(1, t / DETACH_T));
        G = geom({ ang: detach.ang, d: lerp(detach.d0, detach.d1, k) });
        if (t >= DETACH_T * 0.7) hiss?.set(0);
        draw();
        if (t >= DETACH_T) {
          phase = 'fly';
          t = 0;
          hiss?.stop();
          hiss = null;
          doneTimer = setTimeout(() => api.done(), reducedMotion ? 450 : (FLY_T * 0.3 + SHINE_T) * 1000);
        }
        return;
      }
      // The film drifts away and fades out; a light sweeps across the screen
      G = geom({ ang: detach.ang, d: detach.d1 });
      const fly = Math.min(1, t / FLY_T);
      const sh = reducedMotion ? -1 : (t - FLY_T * 0.3) / SHINE_T;
      draw(fly, sh >= 0 && sh <= 1 ? sh : -1);
      if (fly >= 1 && (reducedMotion || sh > 1)) {
        phase = 'gone';
        draw(1, -1);
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      v.destroy();
    };
  },
};
