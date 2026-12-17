import { makeCanvas, loop, onPointer, clamp, rand, seeded, reducedMotion, audioContext, audioOut } from '../kit.js';

// Crumpling paper: drag toward the center (or pinch with two fingers, or rub the paper) to crumple it into a ball; pull outward (or rub the ball open) to flatten it again, leaving creases. Three rounds to finish.
// The paper is a mesh with a 3D position per vertex: flat, it is a creased plane; crumpled, it wraps onto a shrinking sphere, plus crease offsets.
// Each triangle is lit by its normal (diffuse for paper, specular highlights for foil), then drawn in depth order.

const TOP = 76;
const BOTTOM = 28;
const ROUNDS = 3;
const RAMP = 64;
const BMAX = 1.25;

const norm3 = (x, y, z) => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};
const LIGHT = norm3(-0.45, -0.6, 0.66);
const HALF = norm3(LIGHT[0], LIGHT[1], LIGHT[2] + 1);

// Smooth value noise
const hash = (s, x, y) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const vnoise = (s, x, y) => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(s, ix, iy);
  const b = hash(s, ix + 1, iy);
  const c = hash(s, ix, iy + 1);
  const d = hash(s, ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
};
// Ridged noise: forms sharp creases along the 0.5 contour
const ridge = (s, x, y) => 1 - Math.abs(vnoise(s, x, y) * 2 - 1);

/* ---------- Sound: crumpling statistics (many small clicks, few large ones, power-law amplitudes) ---------- */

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

function grain(ac, t, f, q, amp, dur) {
  voices++;
  const s = ac.createBufferSource();
  s.buffer = NB;
  const b = ac.createBiquadFilter();
  b.type = 'bandpass';
  b.frequency.value = f;
  b.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(amp, t + 0.0006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(b).connect(g).connect(audioOut());
  s.onended = () => {
    voices--;
    g.disconnect();
  };
  s.start(t, Math.random() * 0.9, dur + 0.01);
}

// p(E) ∝ E^-1.1
const powerLaw = (min = 0.03) => {
  const a = -0.1;
  const lo = min ** a;
  return (lo + Math.random() * (1 - lo)) ** (1 / a);
};
const logU = (a, b) => a * (b / a) ** Math.random();

export default {
  id: 'crumple-paper',
  label: 'Crumpling paper',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 13l9-4 10 3 5 9-2 10-8 7-10-1-7-8 1-10z"/><path d="M23 9l-2 10 9 4 6-2M21 19l-9 5 9 6 3 8M30 23l-6 7 8 5" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    const foil = Math.random() < 0.5;
    const seed0 = (Math.random() * 1e9) | 0;
    const rng = seeded(seed0);
    const NU = 17;
    const NV = foil ? 21 : 23;
    const ASP = foil ? 1.28 : 1.414;
    const N = NU * NV;
    const MARGIN_COL = 2;

    /* ---------- Mesh ---------- */

    const ru = new Float32Array(N);
    const rv = new Float32Array(N);
    for (let j = 0; j < NV; j++) {
      for (let i = 0; i < NU; i++) {
        const k = j * NU + i;
        let u = i / (NU - 1);
        let w = j / (NV - 1);
        const inner = i > 0 && i < NU - 1 && j > 0 && j < NV - 1;
        if (!foil && i === MARGIN_COL) u = 0.13;
        else if (inner) u += (rng() - 0.5) * 0.55 / (NU - 1);
        if (foil && inner) w += (rng() - 0.5) * 0.5 / (NV - 1);
        // The foil's bottom edge is torn on a serrated cutter
        if (foil && j === NV - 1) w -= (i % 2) * 0.014;
        ru[k] = u;
        rv[k] = w;
      }
    }
    const triList = [];
    for (let j = 0; j < NV - 1; j++) {
      for (let i = 0; i < NU - 1; i++) {
        const a = j * NU + i;
        const b = a + 1;
        const c = a + NU;
        const d = c + 1;
        if (rng() < 0.5) triList.push(a, b, d, a, d, c);
        else triList.push(a, b, c, b, d, c);
      }
    }
    const tri = Uint16Array.from(triList);
    const T = tri.length / 3;
    const order = new Uint16Array(T).map((_, i) => i);
    const key = new Float32Array(T);
    const shade = new Uint8Array(T);

    const edge = [];
    for (let i = 0; i < NU; i++) edge.push(i);
    for (let j = 1; j < NV; j++) edge.push(j * NU + NU - 1);
    for (let i = NU - 2; i >= 0; i--) edge.push((NV - 1) * NU + i);
    for (let j = NV - 2; j > 0; j--) edge.push(j * NU);

    const hz = new Float32Array(N); // Crease height left after flattening (in paper widths)
    const hx = new Float32Array(N); // In-plane offset that stays after flattening
    const hy = new Float32Array(N);
    const jt = new Float32Array(N);
    const jd = new Float32Array(N);
    const nx = new Float32Array(N);
    const ny = new Float32Array(N);
    const nz = new Float32Array(N);
    const ox = new Float32Array(N);
    const oy = new Float32Array(N);
    const oz = new Float32Array(N);
    const X = new Float32Array(N);
    const Y = new Float32Array(N);
    const Z = new Float32Array(N);

    // Each round crumples in a different way
    const genRound = (r) => {
      const sd = seed0 + r * 977;
      for (let k = 0; k < N; k++) {
        const u = ru[k] * 1.0;
        const w = rv[k] * ASP;
        jt[k] = (vnoise(sd + 1, u * 3, w * 3) - 0.5) * 2;
        jd[k] = (vnoise(sd + 2, u * 3, w * 3) - 0.5) * 2;
        nx[k] = (vnoise(sd + 3, u * 4, w * 4) - 0.5) * 1.4 + (vnoise(sd + 4, u * 9, w * 9) - 0.5) * 0.6;
        ny[k] = (vnoise(sd + 5, u * 4, w * 4) - 0.5) * 1.4 + (vnoise(sd + 6, u * 9, w * 9) - 0.5) * 0.6;
        nz[k] = (ridge(sd + 7, u * 4.5, w * 4.5) - 0.55) * 1.3 + (ridge(sd + 8, u * 10, w * 10) - 0.55) * 0.7;
      }
    };
    // At the moment it becomes a ball, this round's creases stay on the paper for good, getting finer each round
    const commitCreases = (r) => {
      const sd = seed0 + r * 977 + 50;
      const amp = [0.034, 0.024, 0.019][r] ?? 0.015;
      const fr = [3.2, 5.2, 7.5][r] ?? 8;
      for (let k = 0; k < N; k++) {
        const u = ru[k];
        const w = rv[k] * ASP;
        hz[k] += amp * ((ridge(sd, u * fr, w * fr) - 0.55) + 0.5 * (ridge(sd + 1, u * fr * 1.9, w * fr * 1.9) - 0.55));
        hx[k] += amp * 0.9 * (vnoise(sd + 2, u * fr, w * fr) - 0.5);
        hy[k] += amp * 0.9 * (vnoise(sd + 3, u * fr, w * fr) - 0.5);
      }
    };
    genRound(0);

    /* ---------- Colors ---------- */

    const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
    const stops = foil
      ? [[0, [34, 37, 41]], [0.35, [92, 97, 103]], [0.7, [168, 174, 180]], [1, [222, 227, 231]], [BMAX, [252, 253, 254]]]
      : [[0, [62, 55, 47]], [0.4, [128, 117, 102]], [0.75, [212, 202, 186]], [1, [240, 233, 220]], [BMAX, [252, 248, 240]]];
    const ramp = Array.from({ length: RAMP }, (_, i) => {
      const b = (i / (RAMP - 1)) * BMAX;
      let j = 0;
      while (j < stops.length - 2 && b > stops[j + 1][0]) j++;
      const [b0, c0] = stops[j];
      const [b1, c1] = stops[j + 1];
      const c = mix(c0, c1, clamp((b - b0) / (b1 - b0), 0, 1));
      return `rgb(${c[0]},${c[1]},${c[2]})`;
    });

    // Paper fibers / foil rolling marks
    const grainPat = (() => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      if (foil) {
        for (let y = 0; y < 128; y++) {
          g.fillStyle = `rgba(255,255,255,${(Math.random() * 0.05).toFixed(3)})`;
          g.fillRect(0, y, 128, 1);
        }
      } else {
        for (let i = 0; i < 1400; i++) {
          g.fillStyle = Math.random() < 0.5 ? 'rgba(90,70,40,0.07)' : 'rgba(255,255,255,0.08)';
          g.fillRect(Math.random() * 128, Math.random() * 128, rand(1, 3), 1);
        }
      }
      return ctx.createPattern(c, 'repeat');
    })();

    /* ---------- Layout ---------- */

    let Ws = 200;
    let Hs = 280;
    let land = false;
    let C = { x: 0, y: 0 };
    let Rb = 50;
    let Rref = 100;
    let lampGrad = null;
    let dirty = true;

    const layout = () => {
      const m = v.w < 520 ? 18 : 32;
      const aw = v.w - m * 2;
      const ah = v.h - TOP - BOTTOM - m;
      land = aw > ah;
      let short = land ? Math.min(ah, aw / ASP) : Math.min(aw, ah / ASP);
      short = Math.min(short * 0.88, 470);
      Ws = short;
      Hs = short * ASP;
      C = { x: v.w / 2, y: TOP + (v.h - TOP - BOTTOM) / 2 };
      Rb = Ws * 0.27;
      Rref = Ws * 0.5;
      const lx = C.x - (land ? Hs : Ws) * 0.55;
      const ly = C.y - (land ? Ws : Hs) * 0.75;
      lampGrad = ctx.createRadialGradient(lx, ly, 0, lx, ly, Hs * 1.7);
      lampGrad.addColorStop(0, 'rgba(20,14,8,0)');
      lampGrad.addColorStop(0.35, 'rgba(20,14,8,0)');
      lampGrad.addColorStop(1, 'rgba(20,14,8,0.32)');
      ox.fill(0);
      oy.fill(0);
      oz.fill(0);
      dirty = true;
      if (removeHint) showHint();
    };

    /* ---------- State ---------- */

    let s = 0;
    let sT = 0;
    let phase = 'crumple'; // crumple → open → crumple …
    let round = 0;
    let finished = false;
    let pulse = 1;
    let relax = 0;
    let grabE = 0;
    let idle = 0;
    let removeHint = null;
    let doneTimer = 0;
    let hiss = null;
    let lastBuzz = 0;
    const ptrs = new Map();

    const showHint = () => {
      removeHint?.();
      const sx = land ? Hs : Ws;
      const sy = land ? Ws : Hs;
      if (phase === 'crumple') {
        removeHint = api.hint({ x: C.x + sx * 0.36, y: C.y + sy * 0.36, toX: C.x + sx * 0.06, toY: C.y + sy * 0.06 });
      } else {
        removeHint = api.hint({ x: C.x + sx * 0.04, y: C.y + sy * 0.04, toX: C.x + sx * 0.4, toY: C.y + sy * 0.34 });
      }
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */

    const ac = audioContext();
    const crackle = (t, E) => {
      if (voices >= MAXV && E < 0.6) return;
      if (foil) {
        const q = rand(7, 18);
        grain(ac, t, logU(2500, 11000), q, E * 0.9 * Math.sqrt(q / 6), 0.018 + E * 0.07);
      } else {
        grain(ac, t, logU(1000, 8000), rand(1.2, 3.5), E * 0.75, 0.004 + E * 0.026);
        if (E > 0.45) grain(ac, t, rand(500, 1100), 1.1, E * 0.32, 0.035);
      }
      if (E > 0.55 && performance.now() - lastBuzz > 70) {
        lastBuzz = performance.now();
        api.haptic(5);
      }
    };
    const burst = (n, spread, gain = 1, min = 0.03) => {
      if (ac.state !== 'running') return;
      noiseBuffer(ac);
      const t0 = ac.currentTime + 0.005;
      for (let i = 0; i < n; i++) crackle(t0 + Math.random() ** 1.6 * spread, Math.min(1, powerLaw(min) * gain));
    };

    /* ---------- Interaction ---------- */

    const nearSheet = (p) => {
      let best = Infinity;
      for (let k = 0; k < N; k += 3) best = Math.min(best, (X[k] - p.x) ** 2 + (Y[k] - p.y) ** 2);
      return Math.sqrt(best) < Rref * 0.6;
    };

    const poke = () => {
      if (phase === 'crumple') sT = Math.min(1, sT + 0.16);
      else sT = Math.max(0, sT - 0.22);
      burst(10, 0.12, 0.9);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        idle = 0;
        if (!hiss) hiss = api.sfx.hiss({ type: 'bandpass', freq: foil ? 5200 : 2600, q: 0.7 });
        const sig2 = 2 * (Rref * 0.42) ** 2;
        const w = new Float32Array(N);
        if (nearSheet(p)) {
          for (let k = 0; k < N; k++) w[k] = Math.exp(-((X[k] - p.x) ** 2 + (Y[k] - p.y) ** 2) / sig2);
        }
        ptrs.set(p.id, { x: p.x, y: p.y, t0: performance.now(), moved: 0, w });
        burst(3, 0.04, 0.5);
      },
      move(p, held) {
        if (!held) return;
        const q = ptrs.get(p.id);
        if (!q) return;
        const dx = p.x - q.x;
        const dy = p.y - q.y;
        const dl = Math.hypot(dx, dy);
        if (dl < 0.01) return;
        q.moved += dl;
        if (ptrs.size >= 2) {
          // Pinch: fingers moving closer crumples, moving apart flattens
          let dd = 0;
          for (const [id, o] of ptrs) {
            if (id === p.id) continue;
            dd += Math.hypot(p.x - o.x, p.y - o.y) - Math.hypot(q.x - o.x, q.y - o.y);
          }
          sT -= (dd / Rref) * 0.4;
        } else {
          const r0 = Math.hypot(q.x - C.x, q.y - C.y);
          const r1 = Math.hypot(p.x - C.x, p.y - C.y);
          const dr = r1 - r0;
          const tang = Math.sqrt(Math.max(0, dl * dl - dr * dr));
          // Move toward the center to crumple, outward to flatten; rubbing back and forth advances the current step
          sT += (-dr * 0.36 + tang * 0.08 * (phase === 'crumple' ? 1 : -1)) / Rref;
        }
        sT = clamp(sT, 0, 1);
        const lim = Rref * 0.35;
        for (let k = 0; k < N; k++) {
          const w = q.w[k];
          if (w < 0.02) continue;
          ox[k] = clamp(ox[k] + dx * w * 0.32, -lim, lim);
          oy[k] = clamp(oy[k] + dy * w * 0.32, -lim, lim);
        }
        grabE += dl / Rref;
        q.x = p.x;
        q.y = p.y;
        dirty = true;
      },
      up(p) {
        const q = ptrs.get(p.id);
        ptrs.delete(p.id);
        if (!q) return;
        if (q.moved < 10 && performance.now() - q.t0 < 380) poke();
        if (s > 0.2) relax = 1;
      },
    });

    /* ---------- Geometry and lighting ---------- */

    const compute = (dt) => {
      const e = s;
      const R = Rb / Math.max(e, 1e-4) ** 0.85;
      const amp = Ws * (0.045 * e + 0.05 * Math.sin(Math.PI * Math.min(1, e * 1.25)));
      const held = ptrs.size > 0;
      for (let k = 0; k < N; k++) {
        const a = (ru[k] - 0.5 + hx[k]) * Ws;
        const b = (rv[k] - 0.5 + hy[k]) * Hs;
        const x0 = land ? b : a;
        const y0 = land ? -a : b;
        const fz = hz[k] * Ws;
        let x = x0;
        let y = y0;
        let z = fz;
        if (e > 1e-3) {
          const d = Math.hypot(x0, y0) * (1 - 0.3 * e) * (1 + jd[k] * 0.16 * e);
          const th = Math.atan2(y0, x0) + jt[k] * 0.38 * e;
          const ph = d / R;
          const sp = Math.sin(ph);
          const cp = Math.cos(ph);
          const sh = Math.sin(ph / 2);
          const ct = Math.cos(th);
          const st = Math.sin(th);
          const n = nz[k] * amp;
          x = R * sp * ct + sp * ct * n + nx[k] * amp * 0.6;
          y = R * sp * st + sp * st * n + ny[k] * amp * 0.6;
          z = -2 * R * sh * sh + cp * n + fz * (1 - e);
        }
        // The spot under the finger bulges slightly
        let wz = 0;
        if (held) for (const q of ptrs.values()) wz = Math.max(wz, q.w[k]);
        oz[k] += (wz * Rref * 0.1 - oz[k]) * Math.min(1, dt * 8);
        X[k] = C.x + x * pulse + ox[k];
        Y[k] = C.y + y * pulse + oy[k];
        Z[k] = z + oz[k];
      }
      for (let t = 0; t < T; t++) {
        const a = tri[t * 3];
        const b = tri[t * 3 + 1];
        const c = tri[t * 3 + 2];
        const ux = X[b] - X[a];
        const uy = Y[b] - Y[a];
        const uz = Z[b] - Z[a];
        const vx = X[c] - X[a];
        const vy = Y[c] - Y[a];
        const vz = Z[c] - Z[a];
        let qx = uy * vz - uz * vy;
        let qy = uz * vx - ux * vz;
        let qz = ux * vy - uy * vx;
        const l = Math.hypot(qx, qy, qz) || 1;
        qx /= l;
        qy /= l;
        qz /= l;
        if (qz < 0) {
          qx = -qx;
          qy = -qy;
          qz = -qz;
        }
        const lam = Math.max(0, qx * LIGHT[0] + qy * LIGHT[1] + qz * LIGHT[2]);
        let br;
        if (foil) {
          const nh = Math.max(0, qx * HALF[0] + qy * HALF[1] + qz * HALF[2]);
          br = 0.14 + 0.3 * lam + 0.95 * nh ** 30 + 0.28 * nh ** 6;
        } else {
          br = 0.3 + 0.74 * lam;
        }
        shade[t] = clamp(Math.round((br / BMAX) * (RAMP - 1)), 0, RAMP - 1);
        key[t] = Z[a] + Z[b] + Z[c];
      }
      if (e > 0.01) order.sort((p, q) => key[p] - key[q]);
    };

    const edgePath = (dx = 0, dy = 0) => {
      ctx.beginPath();
      edge.forEach((k, i) => (i ? ctx.lineTo(X[k] + dx, Y[k] + dy) : ctx.moveTo(X[k] + dx, Y[k] + dy)));
      ctx.closePath();
    };

    const draw = () => {
      const e = s;
      v.clear();

      // Shadow: flat against the table when the paper lies flat, a blob under the ball when crumpled
      for (const [ddx, ddy, a] of [[2, 3, 0.32], [6, 11, 0.13]]) {
        edgePath(ddx * (1 + e * 2), ddy * (1 + e * 2));
        ctx.fillStyle = `rgba(0,0,0,${a * (1 - e * 0.5)})`;
        ctx.fill();
      }
      if (e > 0.2) {
        const r = Rb * pulse * 1.25;
        const g = ctx.createRadialGradient(C.x + r * 0.2, C.y + r * 0.45, 0, C.x + r * 0.2, C.y + r * 0.45, r);
        g.addColorStop(0, `rgba(0,0,0,${0.45 * (e - 0.2)})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(C.x - r, C.y - r * 0.6, r * 2.4, r * 2.2);
      }

      edgePath();
      ctx.fillStyle = ramp[Math.round(RAMP * 0.62)];
      ctx.fill();

      // Merge consecutive same-color triangles into one path to reduce seams and draw calls
      let cur = -1;
      for (let i = 0; i < T; i++) {
        const t = order[i];
        const sh = shade[t];
        if (sh !== cur) {
          if (cur >= 0) ctx.fill();
          ctx.beginPath();
          ctx.fillStyle = ramp[sh];
          cur = sh;
        }
        const a = tri[t * 3];
        const b = tri[t * 3 + 1];
        const c = tri[t * 3 + 2];
        ctx.moveTo(X[a], Y[a]);
        ctx.lineTo(X[b], Y[b]);
        ctx.lineTo(X[c], Y[c]);
        ctx.closePath();
      }
      if (cur >= 0) ctx.fill();

      edgePath();
      ctx.fillStyle = grainPat;
      ctx.globalAlpha = 1 - e * 0.6;
      ctx.fill();
      ctx.globalAlpha = 1;
      // The desk lamp sits at top-left: farther from the lamp is darker
      ctx.fillStyle = lampGrad;
      ctx.fill();

      const la = (1 - e) ** 3;
      if (!foil && la > 0.02) {
        // Ruled lines and the red margin line on the left deform with the paper
        ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(96,128,160,${0.4 * la})`;
        ctx.beginPath();
        for (let j = 3; j < NV - 1; j++) {
          for (let i = 0; i < NU; i++) {
            const k = j * NU + i;
            if (i) ctx.lineTo(X[k], Y[k]);
            else ctx.moveTo(X[k], Y[k]);
          }
        }
        ctx.stroke();
        ctx.strokeStyle = `rgba(200,110,100,${0.42 * la})`;
        ctx.beginPath();
        for (let j = 0; j < NV; j++) {
          const k = j * NU + MARGIN_COL;
          if (j) ctx.lineTo(X[k], Y[k]);
          else ctx.moveTo(X[k], Y[k]);
        }
        ctx.stroke();
      }
      if (la > 0.02) {
        edgePath();
        ctx.strokeStyle = foil ? `rgba(240,245,250,${0.3 * la})` : `rgba(255,250,240,${0.28 * la})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    /* ---------- Loop ---------- */

    let pulseT = 1;
    const stopLoop = loop((dt) => {
      const sPrev = s;
      if (phase === 'crumple' && sT > 0.9) sT = 1;
      if (phase === 'open' && sT < 0.1) sT = 0;
      s += (sT - s) * (1 - Math.exp(-dt * 12));
      if (Math.abs(sT - s) < 0.002) s = sT;

      if (phase === 'crumple' && s > 0.985) {
        phase = 'open';
        s = sT = 1;
        commitCreases(round);
        pulseT = 0;
        burst(26, 0.16, 1.2, 0.08);
        api.haptic(16);
      } else if (phase === 'open' && s < 0.015) {
        s = sT = 0;
        round++;
        api.sfx.swish({ dur: 0.3, gain: 0.35, from: foil ? 1800 : 900, to: foil ? 4200 : 2400 });
        api.haptic(10);
        if (round >= ROUNDS) {
          if (!finished) {
            finished = true;
            doneTimer = setTimeout(() => api.done(), 380);
          }
        } else {
          phase = 'crumple';
          genRound(round);
        }
      }

      let anim = false;
      if (pulseT < 1) {
        pulseT = Math.min(1, pulseT + dt / 0.38);
        pulse = reducedMotion ? 1 : 1 + 0.07 * Math.sin(pulseT * Math.PI) * (1 - pulseT);
        anim = true;
      }
      const decay = Math.exp(-dt * (ptrs.size ? 1.6 : 7));
      let off = 0;
      for (let k = 0; k < N; k += 7) off += Math.abs(ox[k]) + Math.abs(oy[k]) + Math.abs(oz[k]);
      if (off > 0.05 * (N / 7)) {
        for (let k = 0; k < N; k++) {
          ox[k] *= decay;
          oy[k] *= decay;
        }
        anim = true;
      } else if (off > 0) {
        ox.fill(0);
        oy.fill(0);
        oz.fill(0);
      }
      if (ptrs.size) anim = true;

      // Sound: event density scales with the deformation rate
      const def = Math.abs(s - sPrev) / Math.max(dt, 1e-3);
      const drive = def * 1.3 + (grabE / Math.max(dt, 1e-3)) * 0.22;
      grabE = 0;
      let lam = Math.min(230, drive * 150);
      if (relax > 0) {
        lam += 16 * relax * relax;
        relax = Math.max(0, relax - dt * 0.8);
      }
      if (lam > 0.5 && ac.state === 'running') {
        noiseBuffer(ac);
        const n = Math.floor(lam * dt + Math.random());
        const t0 = ac.currentTime + 0.01;
        const gain = 0.55 + 0.5 * clamp(drive, 0, 1);
        for (let i = 0; i < n; i++) crackle(t0 + Math.random() * dt, Math.min(1, powerLaw() * gain));
      }
      hiss?.set(clamp(drive * 0.1, 0, 0.18), (foil ? 4200 : 2000) + 1600 * clamp(drive, 0, 1));

      if (!ptrs.size && !finished) {
        idle += dt;
        if (idle > 3.5 && !removeHint) showHint();
      }

      if (!dirty && !anim && s === sPrev) return;
      dirty = false;
      compute(dt);
      draw();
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
