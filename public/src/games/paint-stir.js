import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion } from '../kit.js';

// Stirring paint: stir in circles inside a paint can; the paint swirls into marbled streaks and finally blends into a new color.

const TOP = 76;
const TAU = Math.PI * 2;
const GOAL = 0.035; // The paint counts as mixed once color variance drops to this fraction of its starting value

// Base color (large area), main color, accent color. Each set blends into a soft color
const COMBOS = [
  [[242, 238, 228], [192, 84, 60], [218, 164, 66]], // apricot
  [[240, 237, 229], [38, 108, 112], [214, 160, 64]], // sage
  [[243, 238, 230], [140, 56, 74], [44, 58, 94]], // dusty rose
  [[238, 234, 222], [206, 150, 42], [40, 108, 112]], // butter yellow
  [[241, 236, 226], [62, 92, 134], [196, 98, 66]], // misty blue
];

function safeBottom(stage) {
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.paddingBottom = 'env(safe-area-inset-bottom)';
  stage.append(probe);
  const v = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  probe.remove();
  return v;
}

const css = (c, a = 1, k = 1) => `rgba(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0},${a})`;

export default {
  id: 'paint-stir',
  label: 'Stirring paint',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="21" cy="27" r="16"/><path d="M21 27a2.5 2.5 0 0 1 5 0a5 5 0 0 1-10 0a7.5 7.5 0 0 1 15 0" opacity=".6"/><path d="M25 23L41 7"/></svg>`,

  mount(stage, api) {
    const [base, colA, colB] = COMBOS[Math.floor(Math.random() * COMBOS.length)];
    const bottom = 24 + safeBottom(stage);

    const paint = document.createElement('canvas');
    paint.style.position = 'absolute';
    paint.style.borderRadius = '50%';
    paint.style.pointerEvents = 'none';
    stage.append(paint);
    const can = makeCanvas(stage); // Can, shadows, and fixed reflections; redrawn only when the layout changes
    const v = makeCanvas(stage); // Stir stick and the final reflection; also receives pointer events
    const { ctx } = v;

    let canR = 0;
    let pr = 0; // paint surface radius (px)
    let cx = 0;
    let cy = 0;
    let cell = 1;
    const measure = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      canR = Math.min(300, Math.min(aw, ah) * 0.47);
      pr = canR * 0.84;
      cx = v.w / 2;
      cy = TOP + ah / 2;
    };
    measure();

    /* ---------- Color field ---------- */
    const N = clamp(Math.round(pr / 2) * 2, 120, 176);
    const C = (N - 1) / 2;
    const RG = N / 2 - 2;
    const NN = N * N;
    let R = new Float32Array(NN);
    let G = new Float32Array(NN);
    let B = new Float32Array(NN);
    let H = new Float32Array(NN); // surface height, used for lighting
    let R2 = new Float32Array(NN);
    let G2 = new Float32Array(NN);
    let B2 = new Float32Array(NN);
    let H2 = new Float32Array(NN);
    const S = new Float32Array(NN); // distance each cell moved this step
    const mask = new Uint8Array(NN);
    const inside = [];
    const ghost = [];
    const ghostSrc = [];
    for (let j = 1; j < N - 1; j++) {
      for (let i = 1; i < N - 1; i++) {
        const d = Math.hypot(i - C, j - C);
        const idx = j * N + i;
        if (d <= RG) {
          inside.push(idx);
          mask[idx] = 1;
        } else if (d <= RG + 2.5) {
          const s = (RG - 1) / d;
          ghost.push(idx);
          ghostSrc.push(Math.round(C + (j - C) * s) * N + Math.round(C + (i - C) * s));
        }
      }
    }
    const IN = Int32Array.from(inside);
    const GH = Int32Array.from(ghost);
    const GS = Int32Array.from(ghostSrc);
    const DRAW = Int32Array.from([...inside, ...ghost]);

    // Two poured blobs of paint, with slightly wavy edges and raised middles
    const a0 = rand(0, TAU);
    const a1 = a0 + Math.PI + rand(-0.7, 0.7);
    const blobs = [
      { x: C + Math.cos(a0) * RG * rand(0.1, 0.2), y: C + Math.sin(a0) * RG * rand(0.1, 0.2), r: RG * rand(0.6, 0.66), c: colA },
      { x: C + Math.cos(a1) * RG * 0.6, y: C + Math.sin(a1) * RG * 0.6, r: RG * rand(0.2, 0.24), c: colB },
    ].map((b) => ({ ...b, p1: rand(0, TAU), p2: rand(0, TAU) }));
    for (const idx of DRAW) {
      const i = idx % N;
      const j = (idx - i) / N;
      let r = base[0];
      let g = base[1];
      let b = base[2];
      let h = 0;
      for (const o of blobs) {
        const dx = i - o.x;
        const dy = j - o.y;
        const d = Math.hypot(dx, dy);
        const an = Math.atan2(dy, dx);
        const rr = o.r * (1 + 0.1 * Math.sin(3 * an + o.p1) + 0.05 * Math.sin(5 * an + o.p2));
        const m = clamp(rr - d + 0.5, 0, 1);
        r = lerp(r, o.c[0], m);
        g = lerp(g, o.c[1], m);
        b = lerp(b, o.c[2], m);
        h = Math.max(h, m * (0.35 + 0.45 * Math.max(0, 1 - (d / rr) ** 2)));
      }
      R[idx] = r;
      G[idx] = g;
      B[idx] = b;
      H[idx] = h;
    }

    const fillGhosts = (...fields) => {
      for (let n = 0; n < GH.length; n++) {
        for (const f of fields) f[GH[n]] = f[GS[n]];
      }
    };

    const stats = () => {
      let mr = 0;
      let mg = 0;
      let mb = 0;
      for (let n = 0; n < IN.length; n++) {
        const idx = IN[n];
        mr += R[idx];
        mg += G[idx];
        mb += B[idx];
      }
      mr /= IN.length;
      mg /= IN.length;
      mb /= IN.length;
      let vv = 0;
      for (let n = 0; n < IN.length; n++) {
        const idx = IN[n];
        vv += (R[idx] - mr) ** 2 + (G[idx] - mg) ** 2 + (B[idx] - mb) ** 2;
      }
      return [vv / IN.length, mr, mg, mb];
    };
    const [V0, ...M0] = stats();
    let mix = 0; // mixing progress, 0→1

    // Stick tip (grid coords), target, and velocity; angular velocity of the paint in the whole can
    let sx = C + RG * 0.42;
    let sy = C + RG * 0.3;
    let tx = sx;
    let ty = sy;
    let ux = 0;
    let uy = 0;
    let om = 0;
    let work = 0; // total turns stirred

    const sig1 = N * 0.065;
    const k1 = 1 / (2 * sig1 * sig1);
    const sig2 = N * 0.2;
    const k2 = 1 / (2 * sig2 * sig2);
    const cut = (3 * sig2) ** 2;
    const lim = RG - 0.6;

    // Monotonic cubic interpolation: much less numerical diffusion than bilinear, which keeps the marbling crisp
    const cubic = (F, o, a0, a1, a2, a3, b0, b1, b2, b3) => {
      const r0 = F[o] * a0 + F[o + 1] * a1 + F[o + 2] * a2 + F[o + 3] * a3;
      const r1 = F[o + N] * a0 + F[o + N + 1] * a1 + F[o + N + 2] * a2 + F[o + N + 3] * a3;
      const r2 = F[o + 2 * N] * a0 + F[o + 2 * N + 1] * a1 + F[o + 2 * N + 2] * a2 + F[o + 2 * N + 3] * a3;
      const r3 = F[o + 3 * N] * a0 + F[o + 3 * N + 1] * a1 + F[o + 3 * N + 2] * a2 + F[o + 3 * N + 3] * a3;
      const v = r0 * b0 + r1 * b1 + r2 * b2 + r3 * b3;
      const p = o + N + 1;
      const lo = Math.min(F[p], F[p + 1], F[p + N], F[p + N + 1]);
      const hi = Math.max(F[p], F[p + 1], F[p + N], F[p + N + 1]);
      return v < lo ? lo : v > hi ? hi : v;
    };

    // Velocity field: differential rotation of the whole can + a dipole flow near the stick. Writes the result to VX and VY
    let VX = 0;
    let VY = 0;
    const vel = (x, y) => {
      const dx = x - C;
      const dy = y - C;
      const r = Math.sqrt(dx * dx + dy * dy) / RG;
      const f = om * (1 - 0.6 * r * Math.sqrt(r));
      VX = -f * dy;
      VY = f * dx;
      const ex = x - sx;
      const ey = y - sy;
      const e2 = ex * ex + ey * ey;
      if (e2 < cut) {
        // Take the curl of the stream function ψ = g·(u×d): paint near the stick moves with it, flows back on both sides, and stays incompressible
        const g1 = Math.exp(-e2 * k1);
        const g2 = 0.5 * Math.exp(-e2 * k2);
        const cr = ux * ey - uy * ex;
        const q = 2 * (k1 * g1 + k2 * g2);
        VX += (g1 + g2) * ux - cr * q * ey;
        VY += (g1 + g2) * uy + cr * q * ex;
      }
    };

    // semi-Lagrangian advection (RK2 backtrace) + slight diffusion based on flow speed
    const step = (dt) => {
      const lim2 = lim * lim;
      for (let n = 0; n < IN.length; n++) {
        const idx = IN[n];
        const i = idx % N;
        const j = (idx - i) / N;
        vel(i, j);
        vel(i - VX * dt * 0.5, j - VY * dt * 0.5);
        let px = i - VX * dt;
        let py = j - VY * dt;
        const qx = px - C;
        const qy = py - C;
        const q2 = qx * qx + qy * qy;
        if (q2 > lim2) {
          const s = lim / Math.sqrt(q2);
          px = C + qx * s;
          py = C + qy * s;
        }
        const x0 = px | 0;
        const y0 = py | 0;
        const fx = px - x0;
        const fy = py - y0;
        const o = y0 * N + x0;
        const fx2 = fx * fx;
        const fy2 = fy * fy;
        const a0 = 0.5 * (-fx2 * fx + 2 * fx2 - fx);
        const a1 = 0.5 * (3 * fx2 * fx - 5 * fx2 + 2);
        const a2 = 0.5 * (-3 * fx2 * fx + 4 * fx2 + fx);
        const a3 = 0.5 * (fx2 * fx - fx2);
        const b0 = 0.5 * (-fy2 * fy + 2 * fy2 - fy);
        const b1 = 0.5 * (3 * fy2 * fy - 5 * fy2 + 2);
        const b2 = 0.5 * (-3 * fy2 * fy + 4 * fy2 + fy);
        const b3 = 0.5 * (fy2 * fy - fy2);
        const oc = o - N - 1;
        R2[idx] = cubic(R, oc, a0, a1, a2, a3, b0, b1, b2, b3);
        G2[idx] = cubic(G, oc, a0, a1, a2, a3, b0, b1, b2, b3);
        B2[idx] = cubic(B, oc, a0, a1, a2, a3, b0, b1, b2, b3);
        H2[idx] = H[o] * (1 - fx) * (1 - fy) + H[o + 1] * fx * (1 - fy) + H[o + N] * (1 - fx) * fy + H[o + N + 1] * fx * fy;
        S[idx] = Math.sqrt(VX * VX + VY * VY) * dt;
      }
      fillGhosts(R2, G2, B2, H2);
      // Mixing too fine to see: the longer and faster you stir, the closer all colors move to the average, and the marbling slowly fades
      const act = clamp(Math.hypot(ux, uy) / (3 * RG), 0, 1.3);
      const tail = 1 + 2 * clamp((mix - 0.7) / 0.3, 0, 1);
      const a = dt * act * (0.015 + 0.07 * clamp((work - 2) / 8, 0, 1)) * tail;
      const boost = 1 + 2 * clamp((mix - 0.6) / 0.4, 0, 1);
      const decay = 1 - dt * 0.15;
      for (let n = 0; n < IN.length; n++) {
        const idx = IN[n];
        const d = Math.min(0.24, (0.0005 + 0.01 * S[idx]) * boost);
        const dh = Math.min(0.24, 0.02 + 0.06 * S[idx]);
        const r = R2[idx] + d * ((R2[idx - 1] + R2[idx + 1] + R2[idx - N] + R2[idx + N]) * 0.25 - R2[idx]);
        const g = G2[idx] + d * ((G2[idx - 1] + G2[idx + 1] + G2[idx - N] + G2[idx + N]) * 0.25 - G2[idx]);
        const b = B2[idx] + d * ((B2[idx - 1] + B2[idx + 1] + B2[idx - N] + B2[idx + N]) * 0.25 - B2[idx]);
        R[idx] = r + (M0[0] - r) * a;
        G[idx] = g + (M0[1] - g) * a;
        B[idx] = b + (M0[2] - b) * a;
        H[idx] = (H2[idx] + dh * ((H2[idx - 1] + H2[idx + 1] + H2[idx - N] + H2[idx + N]) * 0.25 - H2[idx])) * decay;
      }
      // The stick leaves a groove with slightly raised sides
      const sp = Math.hypot(ux, uy);
      if (sp > 1) {
        const amt = Math.min(1, sp / (N * 0.8)) * dt * 5;
        const ka = 1 / (2 * (sig1 * 0.55) ** 2);
        const kb = 1 / (2 * (sig1 * 1.2) ** 2);
        const rr = Math.ceil(sig1 * 3);
        for (let j = Math.max(1, Math.floor(sy - rr)); j <= Math.min(N - 2, Math.ceil(sy + rr)); j++) {
          for (let i = Math.max(1, Math.floor(sx - rr)); i <= Math.min(N - 2, Math.ceil(sx + rr)); i++) {
            const idx = j * N + i;
            if (!mask[idx]) continue;
            const e2 = (i - sx) ** 2 + (j - sy) ** 2;
            H[idx] = clamp(H[idx] - amt * (Math.exp(-e2 * ka) - 0.4 * Math.exp(-e2 * kb)), -1, 1);
          }
        }
      }
      fillGhosts(R, G, B, H);
    };

    /* ---------- Rendering ---------- */
    paint.width = paint.height = N;
    const pctx = paint.getContext('2d');
    const img = pctx.createImageData(N, N);
    const px = img.data;
    const render = () => {
      for (let n = 0; n < DRAW.length; n++) {
        const idx = DRAW[n];
        // The light is at the upper left: surfaces rising toward the lower right face it
        const lit = (H[idx + 1] - H[idx - 1] + H[idx + N] - H[idx - N]) * 1.5;
        const sh = 1 + clamp(lit, -0.5, 0.5) * 0.45;
        const sp = lit > 0.1 ? Math.min(90, (lit - 0.1) * (lit - 0.1) * 420) : 0;
        const o = idx * 4;
        px[o] = R[idx] * sh + sp;
        px[o + 1] = G[idx] * sh + sp;
        px[o + 2] = B[idx] * sh + sp;
        px[o + 3] = 255;
      }
      pctx.putImageData(img, 0, 0);
    };

    // Can: rim, groove, inner wall, paint drips, shadows, and lighting
    const drawCan = () => {
      const g = can.ctx;
      can.clear();
      const ring = (r0, r1) => {
        g.beginPath();
        g.arc(cx, cy, r1, 0, TAU);
        g.arc(cx, cy, r0, 0, TAU, true);
      };
      const diag = (a, b) => {
        const s = g.createLinearGradient(cx - canR, cy - canR, cx + canR, cy + canR);
        a.forEach((c, i) => s.addColorStop(i / (a.length - 1), c));
        return s;
      };
      // Shadow on the table
      g.save();
      g.beginPath();
      g.rect(0, 0, can.w, can.h);
      g.arc(cx, cy, canR - 1, 0, TAU, true);
      g.clip();
      const sd = g.createRadialGradient(cx + canR * 0.07, cy + canR * 0.12, canR * 0.8, cx + canR * 0.07, cy + canR * 0.12, canR * 1.4);
      sd.addColorStop(0, 'rgba(0,0,0,0.55)');
      sd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sd;
      g.fillRect(0, 0, can.w, can.h);
      g.restore();
      // Metal rim of the can
      ring(pr * 1.06, canR);
      g.fillStyle = diag(['#bdb5a8', '#8f887d', '#615b53', '#47433d']);
      g.fill();
      g.lineWidth = pr * 0.035;
      g.strokeStyle = 'rgba(24,20,16,0.55)';
      g.beginPath();
      g.arc(cx, cy, pr * 1.115, 0, TAU);
      g.stroke();
      g.lineWidth = 1.5;
      g.strokeStyle = diag(['rgba(255,246,228,0.5)', 'rgba(255,246,228,0.12)', 'rgba(0,0,0,0.25)']);
      for (const r of [pr * 1.14, canR - 1.5, pr * 1.068]) {
        g.beginPath();
        g.arc(cx, cy, r, 0, TAU);
        g.stroke();
      }
      // Inner wall: upper left in shadow, lower right lit
      ring(pr, pr * 1.06);
      g.fillStyle = diag(['#26221e', '#3a352f', '#6f685d', '#8a8276']);
      g.fill();
      g.lineWidth = pr * 0.018;
      g.strokeStyle = css(base, 0.35);
      g.beginPath();
      g.arc(cx, cy, pr * 1.012, 0, TAU);
      g.stroke();
      // On the paint surface: the inner wall's shadow and the light's reflection
      g.save();
      g.beginPath();
      g.arc(cx, cy, pr + 0.5, 0, TAU);
      g.clip();
      const ws = g.createRadialGradient(cx + pr * 0.06, cy + pr * 0.08, pr * 0.74, cx + pr * 0.06, cy + pr * 0.08, pr * 1.06);
      ws.addColorStop(0, 'rgba(14,8,4,0)');
      ws.addColorStop(1, 'rgba(14,8,4,0.45)');
      g.fillStyle = ws;
      g.fillRect(cx - pr, cy - pr, pr * 2, pr * 2);
      const lx = cx - pr * 0.42;
      const ly = cy - pr * 0.44;
      const lg = g.createRadialGradient(lx, ly, 0, lx, ly, pr * 0.42);
      lg.addColorStop(0, 'rgba(255,250,238,0.2)');
      lg.addColorStop(1, 'rgba(255,250,238,0)');
      g.fillStyle = lg;
      g.fillRect(cx - pr, cy - pr, pr * 2, pr * 2);
      g.restore();
    };

    let removeHint = null;
    let touched = false;
    const toScreen = (gx, gy) => ({ x: cx + (gx - C) * cell, y: cy + (gy - C) * cell });

    const layout = () => {
      measure();
      cell = pr / RG;
      const size = N * cell;
      paint.style.width = `${size}px`;
      paint.style.height = `${size}px`;
      paint.style.left = `${cx - size / 2}px`;
      paint.style.top = `${cy - size / 2}px`;
      drawCan();
      drawn = null;
      dirty = true;
      if (!touched) {
        removeHint?.();
        const s = toScreen(sx, sy);
        removeHint = api.hint({ x: s.x, y: s.y, toX: cx - pr * 0.45, toY: cy - pr * 0.05 });
      }
    };

    /* ---------- Stir stick ---------- */
    let coat = [...base];
    let lean = { x: 0, y: 0 };
    const stickShape = (tip, end, w0, w1) => {
      const dx = end.x - tip.x;
      const dy = end.y - tip.y;
      const l = Math.hypot(dx, dy);
      const nx = -dy / l;
      const ny = dx / l;
      const an = Math.atan2(ny, nx);
      ctx.beginPath();
      ctx.moveTo(tip.x + nx * w0, tip.y + ny * w0);
      ctx.lineTo(end.x + nx * w1, end.y + ny * w1);
      ctx.arc(end.x, end.y, w1, an, an + Math.PI, true);
      ctx.lineTo(tip.x - nx * w0, tip.y - ny * w0);
      ctx.arc(tip.x, tip.y, w0, an + Math.PI, an, true);
      ctx.closePath();
      return { nx, ny, dx: dx / l, dy: dy / l, l };
    };

    const drawStick = (alpha, out) => {
      const L = canR * 1.3;
      const dirx = 0.6;
      const diry = 0.8;
      const t0 = toScreen(sx, sy);
      const tip = { x: t0.x + dirx * out, y: t0.y + diry * out };
      const end = { x: tip.x + dirx * L + lean.x, y: tip.y + diry * L + lean.y };
      const w0 = pr * 0.045;
      const w1 = w0 * 1.5;
      // Record the drawn area so the next frame clears only this region
      const pad = w1 * 4;
      drawn = {
        x: Math.min(tip.x, end.x) - pad,
        y: Math.min(tip.y, end.y) - pad,
        w: Math.abs(end.x - tip.x) + pad * 2 + w0 * 3,
        h: Math.abs(end.y - tip.y) + pad * 2 + w0 * 4,
      };
      ctx.globalAlpha = alpha;
      // Shadow
      const off = { x: w0 * 1.1, y: w0 * 1.6 };
      stickShape({ x: tip.x + off.x * 0.3, y: tip.y + off.y * 0.3 }, { x: end.x + off.x * 1.5, y: end.y + off.y * 1.5 }, w0, w1 * 1.05);
      ctx.fillStyle = 'rgba(8,5,2,0.24)';
      ctx.fill();
      // Wooden stick
      const s = stickShape(tip, end, w0, w1);
      const wood = ctx.createLinearGradient(tip.x + s.nx * w1, tip.y + s.ny * w1, tip.x - s.nx * w1, tip.y - s.ny * w1);
      wood.addColorStop(0, '#e0c296');
      wood.addColorStop(0.5, '#c4a172');
      wood.addColorStop(1, '#8f6c45');
      ctx.fillStyle = wood;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = 'rgba(110,72,36,0.22)';
      ctx.lineWidth = 1;
      for (const k of [-0.5, -0.1, 0.35]) {
        ctx.beginPath();
        ctx.moveTo(tip.x + s.nx * w0 * k, tip.y + s.ny * w0 * k);
        ctx.lineTo(end.x + s.nx * w1 * k, end.y + s.ny * w1 * k);
        ctx.stroke();
      }
      // The paint-coated section
      const cl = s.l * 0.36;
      const cxp = tip.x + s.dx * cl;
      const cyp = tip.y + s.dy * cl;
      ctx.fillStyle = css(coat);
      ctx.beginPath();
      ctx.moveTo(tip.x - s.dx * w0 * 2 + s.nx * w1 * 2, tip.y - s.dy * w0 * 2 + s.ny * w1 * 2);
      ctx.lineTo(cxp + s.nx * w1 * 2, cyp + s.ny * w1 * 2);
      ctx.quadraticCurveTo(cxp + s.dx * w0 * 1.6, cyp + s.dy * w0 * 1.6, cxp - s.nx * w1 * 2, cyp - s.ny * w1 * 2);
      ctx.lineTo(tip.x - s.dx * w0 * 2 - s.nx * w1 * 2, tip.y - s.dy * w0 * 2 - s.ny * w1 * 2);
      ctx.fill();
      const shade = ctx.createLinearGradient(tip.x + s.nx * w1, tip.y + s.ny * w1, tip.x - s.nx * w1, tip.y - s.ny * w1);
      shade.addColorStop(0, 'rgba(255,255,255,0.1)');
      shade.addColorStop(1, 'rgba(0,0,0,0.25)');
      ctx.fillStyle = shade;
      ctx.fillRect(Math.min(tip.x, end.x) - w1 * 3, Math.min(tip.y, end.y) - w1 * 3, Math.abs(end.x - tip.x) + w1 * 6, Math.abs(end.y - tip.y) + w1 * 6);
      // Wet highlight
      ctx.strokeStyle = 'rgba(255,252,244,0.55)';
      ctx.lineWidth = Math.max(1.2, w0 * 0.28);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tip.x + s.nx * w0 * 0.45 + s.dx * w0, tip.y + s.ny * w0 * 0.45 + s.dy * w0);
      ctx.lineTo(cxp + s.nx * w1 * 0.4 - s.dx * w0, cyp + s.ny * w1 * 0.4 - s.dy * w0);
      ctx.stroke();
      ctx.restore();
      // Where the stick enters the paint: paint wraps around it, with a thin highlight at the edge
      if (out < 1) {
        ctx.fillStyle = css(coat);
        ctx.beginPath();
        ctx.ellipse(tip.x, tip.y, w0 * 1.25, w0 * 1.25, 0, 0, TAU);
        ctx.fill();
        ctx.lineWidth = Math.max(1, w0 * 0.22);
        ctx.strokeStyle = 'rgba(255,252,244,0.45)';
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, w0 * 1.05, Math.PI * 1.0, Math.PI * 1.5);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    // Ring-shaped reflection that appears once the paint is mixed
    const drawRing = (a) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, pr, 0, TAU);
      ctx.clip();
      const s = reducedMotion ? 1 : lerp(0.82, 1, ease.outCubic(a));
      const ox = cx - pr * 0.4;
      const oy = cy - pr * 0.42;
      ctx.strokeStyle = '#fff8ec';
      ctx.globalAlpha = a * 0.14;
      ctx.lineWidth = pr * 0.09;
      ctx.beginPath();
      ctx.ellipse(ox, oy, pr * 0.24 * s, pr * 0.2 * s, -0.5, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = a * 0.55;
      ctx.lineWidth = Math.max(1.5, pr * 0.018);
      ctx.stroke();
      // Bright rim where the paint meets the can wall, brightest at the lower right
      const rim = ctx.createLinearGradient(cx - pr, cy - pr, cx + pr, cy + pr);
      rim.addColorStop(0, 'rgba(255,248,236,0.08)');
      rim.addColorStop(1, 'rgba(255,248,236,0.6)');
      ctx.globalAlpha = a;
      ctx.strokeStyle = rim;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, pr - 3, 0, TAU);
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = 1;
    };

    /* ---------- Interaction ---------- */
    let pid = null;
    let hiss = null;
    let dirty = true;
    let drawn = null; // stick bounds from the last frame
    let idle = 0;
    let frame = 0;
    let plopT = 0;
    let quad = 0;
    let finishing = false;
    let fin = 0;
    let target = null; // final mixed color
    let doneTimer = 0;

    layout();
    const offResize = v.onResize(layout);

    const aim = (p) => {
      let gx = (p.x - cx) / cell + C;
      let gy = (p.y - cy) / cell + C;
      const dx = gx - C;
      const dy = gy - C;
      const d = Math.hypot(dx, dy);
      const m = RG * 0.84;
      if (d > m) {
        gx = C + (dx / d) * m;
        gy = C + (dy / d) * m;
      }
      tx = gx;
      ty = gy;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (pid !== null || finishing) return;
        pid = p.id;
        touched = true;
        removeHint?.();
        removeHint = null;
        hiss ??= api.sfx.hiss({ type: 'lowpass', freq: 500, q: 0.8 });
        aim(p);
      },
      move(p, held) {
        if (!held || p.id !== pid || finishing) return;
        aim(p);
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
      },
    });

    const finish = (mr, mg, mb) => {
      finishing = true;
      pid = null;
      target = [mr, mg, mb];
      hiss?.set(0);
      api.haptic(12);
      doneTimer = setTimeout(() => api.done(), 380);
    };

    const stopLoop = loop((dt) => {
      const held = pid !== null;
      if (held) {
        const a = 1 - Math.exp(-dt * 16);
        const nx = lerp(sx, tx, a);
        const ny = lerp(sy, ty, a);
        ux = (nx - sx) / dt;
        uy = (ny - sy) / dt;
        sx = nx;
        sy = ny;
        const rx = sx - C;
        const ry = sy - C;
        const r2 = Math.max(rx * rx + ry * ry, (RG * 0.3) ** 2);
        om += (((rx * uy - ry * ux) / r2) * 0.6 - om) * (1 - Math.exp(-dt * 1.8));
        work += (Math.hypot(ux, uy) * dt) / (Math.PI * RG);
      } else {
        ux = uy = 0;
        om *= Math.exp(-dt * 0.8);
      }
      const spd = Math.hypot(ux, uy) * cell; // px/s
      // Tilt the top of the stick slightly toward the direction of motion
      const lk = 1 - Math.exp(-dt * 8);
      const ln = Math.min(1, (canR * 0.18) / Math.max(1, spd * 0.12));
      lean.x = lerp(lean.x, ux * cell * 0.12 * ln, lk);
      lean.y = lerp(lean.y, uy * cell * 0.12 * ln, lk);

      // Sound and feel
      hiss?.set(held ? clamp(spd / (pr * 4), 0, 1) * 0.8 : 0, 420 + clamp(spd / (pr * 5), 0, 1) * 380);
      plopT -= dt;
      if (held && spd > pr * 1.6 && plopT <= 0) {
        api.sfx.pop({ pitch: rand(0.26, 0.36), gain: 0.14 });
        plopT = rand(0.35, 0.9);
      }
      const q = Math.floor((Math.atan2(sy - C, sx - C) + Math.PI) / (Math.PI / 2));
      if (q !== quad) {
        quad = q;
        if (held && spd > pr) api.haptic(4);
      }

      const active = held || Math.abs(om) > 0.02;
      idle = active ? 0 : idle + dt;

      let redraw = dirty;
      dirty = false;
      if (finishing) {
        if (fin < 1) {
          fin = Math.min(1, fin + dt / 0.9);
          const a = 1 - Math.exp(-dt * 7);
          for (let n = 0; n < IN.length; n++) {
            const idx = IN[n];
            R[idx] += (target[0] - R[idx]) * a;
            G[idx] += (target[1] - G[idx]) * a;
            B[idx] += (target[2] - B[idx]) * a;
            H[idx] *= 1 - a;
          }
          fillGhosts(R, G, B, H);
          render();
          redraw = true;
        }
      } else if (active || idle < 0.5) {
        step(dt);
        render();
        if (++frame % 6 === 0) {
          const [vv, mr, mg, mb] = stats();
          mix = clamp(1 - vv / V0, 0, 1);
          if (vv < V0 * GOAL) finish(mr, mg, mb);
        }
        // The paint on the stick changes color to match the nearby paint
        const ci = clamp(Math.round(sy), 1, N - 2) * N + clamp(Math.round(sx), 1, N - 2);
        const ck = 1 - Math.exp(-dt * 3);
        coat = [lerp(coat[0], R[ci], ck), lerp(coat[1], G[ci], ck), lerp(coat[2], B[ci], ck)];
        redraw = true;
      }
      if (!redraw) return;

      if (drawn && !finishing) ctx.clearRect(drawn.x, drawn.y, drawn.w, drawn.h);
      else v.clear();
      if (finishing) {
        const e = ease.outCubic(fin);
        coat = target;
        drawStick(1 - e, reducedMotion ? 0 : e * canR * 0.9);
        drawRing(e);
      } else {
        drawStick(1, 0);
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      can.destroy();
      v.destroy();
      paint.remove();
    };
  },
};
