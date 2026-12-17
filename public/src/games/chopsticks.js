import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion } from '../kit.js';

// Splitting disposable chopsticks: pull outward from the top end and the crack runs down. When it reaches the bottom, the pair snaps cleanly apart and moves aside into a neat row. Three pairs in total.

const TOP = 76;
const BOTTOM = 28;
const PAIRS = 3;
const WT = 0.034; // Width at the top end (chopstick length is 1)
const WB = 0.019; // Width at the tip
const TH = 0.17; // Outward angle of each chopstick once fully split (radians)
const GAP = 0.024; // Gap between the two chopsticks when they lie side by side after splitting
const SEG = 40;
const ENTER_T = 0.55;
const SNAP_T = 0.6;
const REST_T = 0.25;
const STOW_T = 0.6;

const TONES = [
  ['#e0c9a0', '#cdb086'],
  ['#dbc195', '#c8aa7d'],
  ['#e4cfa9', '#d2b78e'],
];

const smooth = (x) => {
  x = clamp(x, 0, 1);
  return x * x * (3 - 2 * x);
};

const mix = (a, b, t) => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
  rot: lerp(a.rot, b.rot, t),
  k: lerp(a.k, b.k, t),
});

// Wood grain on one chopstick: thin, slightly wavy lines along its length
function makeGrain() {
  return Array.from({ length: 6 + Math.floor(rand(0, 3)) }, () => {
    const full = Math.random() < 0.5;
    const a = full ? 0 : rand(0, 0.5);
    return {
      f: rand(0.12, 0.88),
      amp: rand(0.01, 0.05),
      fr: rand(3, 10),
      ph: rand(0, 6.28),
      from: Math.floor(a * SEG),
      to: Math.ceil((full ? 1 : rand(a + 0.25, 1)) * SEG),
      a: rand(0.1, 0.26),
      lw: rand(0.6, 1.1),
    };
  });
}

const W = Array.from({ length: SEG + 1 }, (_, i) => lerp(WT, WB, i / SEG));
const mkGeo = () => ({
  P: Array.from({ length: SEG + 1 }, () => [0, 0]),
  N: Array.from({ length: SEG + 1 }, () => [0, 0]),
});

export default {
  id: 'chopsticks',
  label: 'Splitting chopsticks',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 7l8 35M32.5 7l-8 35"/><path d="M24 6v5M19.5 9.5l1.5 1.8M28.5 9.5L27 11.3" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    let mode = 'side';
    let L = 400;
    let cx = 0;
    let y0 = 0;
    let Lt = 0;
    let trayTop = 0;
    let pairH = 0;
    let rowGap = 0;
    let dirty = true;
    let shake = 0;
    let last = null;
    let removeHint = null;
    let doneTimer = 0;

    const layout = () => {
      const availH = v.h - TOP - 16 - BOTTOM;
      const Ls = Math.min(620, availH * 0.9);
      if (v.w - 32 >= Ls) {
        // Wide screen: split chopsticks stand upright on the right
        mode = 'side';
        L = Ls;
        cx = (v.w - L) / 2 + 0.26 * L;
        y0 = TOP + 16 + (availH - L) / 2;
      } else {
        // Portrait: split chopsticks lie stacked horizontally at the bottom
        mode = 'bottom';
        Lt = Math.min(v.w * 0.72, 320);
        pairH = (2 * WT + GAP) * Lt;
        rowGap = Math.max(8, pairH * 0.5);
        trayTop = v.h - BOTTOM - (PAIRS * pairH + (PAIRS - 1) * rowGap);
        const top = TOP + 16;
        const avail = trayTop - 24 - top;
        L = Math.max(120, Math.min(620, avail, (v.w / 2 - 14) / 0.26));
        cx = v.w / 2;
        y0 = top + (avail - L) / 2;
      }
      dirty = true;
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({
        x: cx + 3,
        y: y0 + 0.035 * L,
        toX: cx + Math.min(0.3 * L, v.w / 2 - 36),
        toY: y0 + 0.07 * L,
      });
    };

    // How far to drag to split the whole pair
    const span = () => clamp(Math.min(v.w * 0.4, L * 0.5), 140, 280);

    const newPair = (i) => ({
      i,
      phase: 'enter',
      t: 0,
      s: 0,
      target: 0,
      lastCrack: 0,
      step: 0.03,
      tone: TONES[Math.floor(rand(0, TONES.length))],
      grain: { [-1]: makeGrain(), 1: makeGrain() },
    });
    const pairs = [newPair(0)];
    pairs[0].phase = 'split';
    let active = pairs[0];

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Position ---------- */

    // pose: position of the midpoint of the inner edge, plus rotation and scale
    const restPose = (side) => ({ x: cx + (side * GAP * L) / 2, y: y0 + L / 2, rot: 0, k: 1 });
    const splitPose = (side) => ({
      x: cx + 0.5 * L * Math.sin(side * TH),
      y: y0 + L - 0.5 * L * Math.cos(side * TH),
      rot: side * TH,
      k: 1,
    });
    const slotPose = (i, side) => {
      if (mode === 'side') {
        const sx = cx + 0.43 * L + i * 0.13 * L;
        return { x: sx + (side * GAP * L) / 2, y: y0 + L / 2, rot: 0, k: 1 };
      }
      const rowY = trayTop + pairH * (i + 0.5) + rowGap * i;
      return { x: v.w / 2, y: rowY - (side * GAP * Lt) / 2, rot: -Math.PI / 2, k: Lt / L };
    };

    const rigidPose = (p, side) => {
      if (p.phase === 'snap') {
        const S = splitPose(side);
        const R = restPose(side);
        if (reducedMotion) return { pose: mix(S, R, ease.outCubic(p.t)), lift: 0 };
        const out = { x: S.x + side * 0.035 * L, y: S.y, rot: S.rot * 1.3, k: 1 };
        if (p.t < 0.2) {
          const k = ease.outCubic(p.t / 0.2);
          return { pose: mix(S, out, k), lift: k };
        }
        const q = (p.t - 0.2) / 0.8;
        const lift = q < 0.55 ? 1 - (q / 0.55) ** 2 : 0.25 * Math.sin((Math.PI * (q - 0.55)) / 0.45);
        return { pose: mix(out, R, ease.inOutSine(Math.min(1, q / 0.55))), lift };
      }
      if (p.phase === 'rest') return { pose: restPose(side), lift: 0 };
      if (p.phase === 'stow') {
        return {
          pose: mix(restPose(side), slotPose(p.i, side), ease.inOutSine(p.t)),
          lift: reducedMotion ? 0 : 0.7 * Math.sin(Math.PI * p.t),
        };
      }
      return { pose: slotPose(p.i, side), lift: 0 };
    };

    /* ---------- Shape ---------- */

    const geo = { [-1]: mkGeo(), 1: mkGeo() };

    // Integrate the inner edge upward from the tip; the part above c bends outward by th, and b is the length of the bend transition
    const build = (side, c, th, b) => {
      const { P, N } = geo[side];
      const phi = (u) => (u >= c ? 0 : u <= c - b ? th : th * smooth((c - u) / b));
      let x = 0;
      let y = 1;
      for (let i = SEG; i >= 0; i--) {
        if (i < SEG) {
          const ph = phi((i + 0.5) / SEG);
          x += (side * Math.sin(ph)) / SEG;
          y -= Math.cos(ph) / SEG;
        }
        const ph = phi(i / SEG);
        P[i][0] = x;
        P[i][1] = y;
        N[i][0] = side * Math.cos(ph);
        N[i][1] = Math.sin(ph);
      }
      return geo[side];
    };

    const outline = (side) => {
      const { P, N } = geo[side];
      ctx.beginPath();
      ctx.moveTo(P[0][0], P[0][1]);
      for (let i = 0; i <= SEG; i++) ctx.lineTo(P[i][0] + N[i][0] * W[i], P[i][1] + N[i][1] * W[i]);
      const w = W[SEG];
      ctx.quadraticCurveTo(side * w * 0.5, 1 + w * 0.3, P[SEG][0], P[SEG][1]);
      for (let i = SEG; i >= 0; i--) ctx.lineTo(P[i][0], P[i][1]);
      ctx.closePath();
    };

    const applyPose = (pose, lift, ox = 0, oy = 0) => {
      const sc = pose.k * L * (1 + 0.045 * lift);
      ctx.translate(pose.x + ox, pose.y + oy);
      ctx.rotate(pose.rot);
      ctx.scale(sc, sc);
      ctx.translate(0, -0.5);
      return sc;
    };

    const drawShadow = (side, pose, lift) => {
      const ox = 1.5 + 4 * lift;
      const oy = 3 + 6 * lift;
      const a = 1 - 0.35 * lift;
      ctx.save();
      applyPose(pose, lift, ox * 1.8, oy * 1.8);
      outline(side);
      ctx.fillStyle = `rgba(0,0,0,${0.13 * a})`;
      ctx.fill();
      ctx.restore();
      ctx.save();
      applyPose(pose, lift, ox, oy);
      outline(side);
      ctx.fillStyle = `rgba(0,0,0,${0.3 * a})`;
      ctx.fill();
      ctx.restore();
    };

    const drawBody = (p, side, pose, lift, c) => {
      const { P, N } = geo[side];
      ctx.save();
      const sc = applyPose(pose, lift);
      outline(side);
      const g = ctx.createLinearGradient(0, 0, 0, 1);
      g.addColorStop(0, p.tone[0]);
      g.addColorStop(1, p.tone[1]);
      ctx.fillStyle = g;
      ctx.fill();

      // Wood grain
      for (const gr of p.grain[side]) {
        ctx.beginPath();
        for (let i = gr.from; i <= gr.to; i += 2) {
          const f = gr.f + gr.amp * Math.sin((i / SEG) * gr.fr + gr.ph);
          const x = P[i][0] + N[i][0] * W[i] * f;
          const y = P[i][1] + N[i][1] * W[i] * f;
          if (i === gr.from) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgba(140,98,54,${gr.a})`;
        ctx.lineWidth = gr.lw / sc;
        ctx.stroke();
      }

      // Bevel on the outer edge
      ctx.beginPath();
      for (let i = 0; i <= SEG; i++) ctx.lineTo(P[i][0] + N[i][0] * W[i], P[i][1] + N[i][1] * W[i]);
      ctx.strokeStyle = 'rgba(118,82,44,0.42)';
      ctx.lineWidth = 1.2 / sc;
      ctx.stroke();

      // Cut face at the top end
      ctx.beginPath();
      ctx.moveTo(P[0][0], P[0][1]);
      ctx.lineTo(P[0][0] + N[0][0] * W[0], P[0][1] + N[0][1] * W[0]);
      ctx.strokeStyle = 'rgba(132,92,50,0.55)';
      ctx.lineWidth = 1.6 / sc;
      ctx.stroke();

      // Freshly split inner side, with lighter wood
      if (c > 0) {
        const fi = Math.min(SEG, c * SEG);
        const i0 = Math.floor(fi);
        ctx.beginPath();
        for (let i = 0; i <= i0; i++) ctx.lineTo(P[i][0], P[i][1]);
        if (i0 < SEG) {
          const k = fi - i0;
          ctx.lineTo(lerp(P[i0][0], P[i0 + 1][0], k), lerp(P[i0][1], P[i0 + 1][1], k));
        }
        ctx.strokeStyle = 'rgba(252,238,212,0.7)';
        ctx.lineWidth = 1 / sc;
        ctx.stroke();
      }
      ctx.restore();
    };

    // A pair already split (at the snap, side by side, or put away)
    const drawRigid = (p) => {
      const L1 = rigidPose(p, -1);
      const R1 = rigidPose(p, 1);
      build(-1, 1, 0, 0);
      build(1, 1, 0, 0);
      drawShadow(-1, L1.pose, L1.lift);
      drawShadow(1, R1.pose, R1.lift);
      drawBody(p, -1, L1.pose, L1.lift, 1);
      drawBody(p, 1, R1.pose, R1.lift, 1);
    };

    // A pair still joined and splitting
    const drawJoined = (p) => {
      const s = p.s;
      const th = TH * smooth(s / 0.2);
      const b = Math.min(s, 0.07) * clamp((1 - s) / 0.1, 0, 1);
      const k = p.phase === 'enter' ? ease.outCubic(clamp(p.t, 0, 1)) : 1;
      const jitter = shake > 0 ? rand(-0.8, 0.8) * shake : 0;
      const pose = { x: cx - (cx + 0.45 * L) * (1 - k) + jitter, y: y0 + L / 2, rot: 0, k: 1 };
      build(-1, s, th, b);
      build(1, s, th, b);
      drawShadow(-1, pose, 0);
      drawShadow(1, pose, 0);
      drawBody(p, -1, pose, 0, s);
      drawBody(p, 1, pose, 0, s);

      ctx.save();
      const sc = applyPose(pose, 0);
      // Shallow groove down the middle
      if (s < 1) {
        ctx.beginPath();
        ctx.moveTo(0, s);
        ctx.lineTo(0, 1);
        ctx.strokeStyle = 'rgba(92,62,32,0.55)';
        ctx.lineWidth = 1.4 / sc;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0.8 / sc, s);
        ctx.lineTo(0.8 / sc, 1);
        ctx.strokeStyle = 'rgba(255,240,212,0.16)';
        ctx.lineWidth = 0.8 / sc;
        ctx.stroke();
      }
      // Small notch at the top end that shows where to pull apart
      if (s < 0.012) {
        ctx.beginPath();
        ctx.moveTo(-0.008, 0);
        ctx.lineTo(0.008, 0);
        ctx.lineTo(0, 0.018);
        ctx.closePath();
        ctx.fillStyle = 'rgba(70,46,24,0.75)';
        ctx.fill();
      }
      // Stretched wood fibers at the crack
      if (s > 0.01 && s < 1) {
        const { P } = geo[1];
        ctx.strokeStyle = 'rgba(238,218,182,0.7)';
        ctx.lineWidth = 0.7 / sc;
        ctx.beginPath();
        for (let j = 0; j < 4; j++) {
          const u = s - 0.003 - j * 0.007;
          if (u < 0) break;
          const fi = u * SEG;
          const i0 = Math.floor(fi);
          const i1 = Math.min(SEG, i0 + 1);
          const x = lerp(P[i0][0], P[i1][0], fi - i0);
          const y = lerp(P[i0][1], P[i1][1], fi - i0);
          if (x > 0.012) continue;
          ctx.moveTo(-x, y + 0.002 * (j % 2));
          ctx.lineTo(x, y - 0.002 * ((j + 1) % 2));
        }
        ctx.stroke();
      }
      ctx.restore();
    };

    // Faint outlines of the storage spots
    const drawSlot = (i) => {
      build(-1, 1, 0, 0);
      build(1, 1, 0, 0);
      ctx.fillStyle = 'rgba(239,232,220,0.05)';
      for (const side of [-1, 1]) {
        ctx.save();
        applyPose(slotPose(i, side), 0);
        outline(side);
        ctx.fill();
        ctx.restore();
      }
    };

    const draw = () => {
      v.clear();
      for (let i = 0; i < PAIRS; i++) {
        if (pairs[i]?.phase !== 'stowed') drawSlot(i);
      }
      for (const p of pairs) if (p.phase === 'stowed') drawRigid(p);
      for (const p of pairs) if (p.phase === 'stow' || p.phase === 'rest' || p.phase === 'snap') drawRigid(p);
      for (const p of pairs) if (p.phase === 'enter' || p.phase === 'split') drawJoined(p);
    };

    /* ---------- Interaction ---------- */

    const crack = (p) => {
      const n = (p.s - p.lastCrack) / p.step;
      api.sfx.crunch({ grains: Math.min(6, 1 + Math.round(n * 2)), gain: rand(0.28, 0.45), dur: 0.04 });
      api.haptic(4);
      p.lastCrack = p.s;
      p.step = rand(0.022, 0.04);
      if (!reducedMotion) shake = 1;
    };

    const snap = (p) => {
      p.s = 1;
      p.phase = 'snap';
      p.t = 0;
      active = null;
      shake = 0;
      api.sfx.snap();
      api.haptic(24);
    };

    const next = () => {
      if (pairs.length >= PAIRS) return;
      const p = newPair(pairs.length);
      pairs.push(p);
      active = p;
      api.sfx.swish({ dur: 0.35, gain: 0.25, from: 500, to: 1500 });
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        last = p;
        removeHint?.();
        removeHint = null;
      },
      move(p, held) {
        if (!held || !last) return;
        const dx = p.x - last.x;
        const dy = p.y - last.y;
        last = p;
        const a = active;
        if (!a || a.phase !== 'split') return;
        // Count only the outward pull (leftward when the finger is on the left, rightward when on the right); pulling down counts a little too
        const side = Math.abs(p.x - cx) > 3 ? Math.sign(p.x - cx) : Math.sign(dx);
        const pull = Math.max(0, dx * side) + 0.25 * Math.abs(dy);
        if (pull > 0) a.target = Math.min(1, a.target + pull / span());
      },
      up() {
        last = null;
      },
    });

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      let anim = shake > 0;
      shake = Math.max(0, shake - dt / 0.08);
      for (const p of pairs) {
        const prev = p.t;
        if (p.phase === 'enter') {
          anim = true;
          p.t += dt / ENTER_T;
          if (p.t >= 1) {
            p.phase = 'split';
            p.t = 0;
          }
        } else if (p.phase === 'split') {
          if (p.s < p.target) {
            anim = true;
            // Follow the finger, but don't let the tail lag too long
            p.s += Math.max((p.target - p.s) * (1 - Math.exp(-dt * 16)), Math.min(p.target - p.s, dt * 1.2));
            if (p.s - p.lastCrack >= p.step) crack(p);
            if (p.s >= 1) snap(p);
          }
        } else if (p.phase === 'snap') {
          anim = true;
          p.t += dt / SNAP_T;
          const land = reducedMotion ? 0.6 : 0.2 + 0.8 * 0.55;
          if (prev < land && p.t >= land) {
            api.sfx.tick({ pitch: 0.82, gain: 0.55 });
            api.haptic(8);
          }
          if (!reducedMotion && prev < 0.97 && p.t >= 0.97) api.sfx.tick({ pitch: 0.9, gain: 0.22 });
          if (p.t >= 1) {
            p.phase = 'rest';
            p.t = 0;
          }
        } else if (p.phase === 'rest') {
          anim = true;
          p.t += dt / REST_T;
          if (p.t >= 1) {
            p.phase = 'stow';
            p.t = 0;
            next();
          }
        } else if (p.phase === 'stow') {
          anim = true;
          p.t += dt / STOW_T;
          if (p.t >= 1) {
            p.phase = 'stowed';
            p.t = 1;
            api.sfx.tick({ pitch: 1.12, gain: 0.4 });
            api.haptic(6);
            if (p.i === PAIRS - 1) doneTimer = setTimeout(() => api.done(), 260);
          }
        }
      }
      if (!dirty && !anim) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
