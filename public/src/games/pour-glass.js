import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, ease, reducedMotion, audioContext, audioOut } from '../kit.js';

// Pouring water: grab the glass jug and pull; the farther you pull, the more it tilts, and water only flows once the surface reaches the spout.
// As the air column in the glass shortens, the pouring sound rises in pitch (c/4L); pouring stops at the fill line and the next glass slides in, three glasses in all.
// The water surface in the jug always stays level (its height is solved from the volume), so an emptier jug has to tilt more.

const TOP = 76;
const BOTTOM = 28;
const MAXT = 2.05; // Maximum tilt (radians)
const BASE_T = 0.32; // Slight tilt when first lifted
const PER = 0.2; // Jug volume used per glass
const QMAX = 0.065; // Maximum flow per second (in jug volumes): about three seconds per glass at full tilt
const COUNT = 3;

const LIQUIDS = {
  water: { body: [168, 204, 214, 0.3], deep: [110, 150, 165, 0.45], surf: [226, 242, 246, 0.5], stream: [208, 232, 240, 0.72], bub: [255, 255, 255], fizz: 0, foam: 0 },
  tea: { body: [182, 104, 44, 0.7], deep: [116, 56, 20, 0.86], surf: [226, 156, 86, 0.85], stream: [198, 120, 54, 0.86], bub: [255, 228, 190], fizz: 0, foam: 0.25 },
  soda: { body: [102, 48, 26, 0.86], deep: [56, 22, 10, 0.95], surf: [150, 86, 50, 0.9], stream: [124, 62, 32, 0.9], bub: [255, 226, 190], fizz: 1, foam: 1 },
};

// Glass shapes (in U): h outer height, base bottom thickness (stem height for stemware), line fill-line position, real actual height (meters), D rim diameter
const GLASS = {
  highball: { h: 1.12, base: 0.1, top: 0.27, bot: 0.245, line: 0.8, real: 0.15, D: 0.07 },
  tumbler: { h: 0.74, base: 0.14, top: 0.36, bot: 0.33, line: 0.72, real: 0.085, D: 0.085 },
  wine: { h: 1.26, base: 0.54, bowl: 0.7, R: 0.3, foot: 0.27, line: 0.52, real: 0.1, D: 0.08 },
};
const inH = (g) => (g.R ? g.bowl : g.h - g.base);
// Inner half-width (U), t = 0 at the bottom → 1 at the rim
const radius = (g, t) => {
  if (!g.R) return lerp(g.bot, g.top, t);
  const k = Math.min(1, t / 0.6);
  return g.R * Math.max(0.1, Math.sin((Math.PI / 2) * k) ** 0.7) * (t > 0.6 ? 1 - (0.14 * (t - 0.6)) / 0.4 : 1);
};

// Jug interior (in U, spout tip at the origin, extending down and to the right when upright)
const JUG = (() => {
  const pts = [[0, 0], [0.19, 0.052]];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= 4; i++) {
      const a = a0 + (i / 4) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * 0.07, cy + Math.sin(a) * 0.07]);
    }
  };
  pts.push([0.6, 0.052]);
  corner(0.53, 0.85, 0);
  corner(0.16, 0.85, Math.PI / 2);
  pts.push([0.088, 0.16]);
  return pts;
})();

const rgba = (c, k = 1) => `rgba(${c[0]},${c[1]},${c[2]},${(c[3] ?? 1) * k})`;

function clipPoly(pts, f) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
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
const JUG_AREA = area(JUG);

let noiseBuf = null;
const getNoise = (ac) => {
  if (noiseBuf?.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
};

export default {
  id: 'pour-glass',
  label: 'Pouring water',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 22l14-14 5 5-3 11-9 3z" opacity=".55"/><path d="M14 22c-1 4-2 8-2 12" opacity=".7"/><path d="M6 28h14l-1.5 16h-11z"/><path d="M7.5 36h11" opacity=".55"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const liq = LIQUIDS[shuffle(Object.keys(LIQUIDS))[0]];
    const kinds = shuffle(Object.keys(GLASS));

    let U = 120;
    let gx = 0;
    let baseY = 0;
    let bg = null;
    let jugV = 0.8; // Water left in the jug (fraction of its capacity)
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    let time = 0;
    let lipY = null; // Spout height while pouring (moves smoothly to match the glass shape)

    const makeGlass = (kind, i) => {
      const g = GLASS[kind];
      const vol = [0];
      for (let k = 1; k <= 64; k++) {
        const r = radius(g, (k - 0.5) / 64);
        vol.push(vol[k - 1] + (r * r) / 64);
      }
      const at = (t) => {
        const x = clamp(t, 0, 1) * 64;
        const k = Math.min(63, Math.floor(x));
        return lerp(vol[k], vol[k + 1], x - k);
      };
      return { kind, g, at, vLine: at(g.line), f: 0, i, state: i ? 'wait' : 'pour', t: 1, slosh: 0, sv: 0, bubbles: [], foam: 0, fizz: 0, glow: 0 };
    };
    const glasses = kinds.map(makeGlass);
    let cur = 0;
    // Liquid level in the glass (0–1, relative to the inner height)
    const levelOf = (gl) => {
      const target = gl.f * gl.vLine;
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 18; k++) {
        const m = (lo + hi) / 2;
        if (gl.at(m) < target) lo = m;
        else hi = m;
      }
      return (lo + hi) / 2;
    };

    // Jug state
    const jug = { lift: 0, liftT: 0, tilt: 0, tiltT: 0, q: 0, sq: 0, held: null, lock: false };

    /* ---------- Sound ---------- */

    const ac = audioContext();
    let snd = null;
    const buildSound = () => {
      if (snd || ac.state !== 'running') return;
      const src = ac.createBufferSource();
      src.buffer = getNoise(ac);
      src.loop = true;
      const out = audioOut();
      const imp = ac.createBiquadFilter();
      imp.type = 'bandpass';
      imp.frequency.value = 2000;
      imp.Q.value = 0.8;
      const impG = ac.createGain();
      impG.gain.value = 0;
      src.connect(imp).connect(impG).connect(out);
      // Air column resonance: a closed tube has only odd harmonics
      const resG = ac.createGain();
      resG.gain.value = 0;
      resG.connect(out);
      const res = [1, 3, 5, 7].map((m, i) => {
        const f = ac.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.value = 600 * m;
        f.Q.value = [16, 13, 11, 9][i];
        const g = ac.createGain();
        g.gain.value = [1, 0.55, 0.32, 0.18][i];
        src.connect(f).connect(g).connect(resG);
        return f;
      });
      const low = ac.createBiquadFilter();
      low.type = 'lowpass';
      low.frequency.value = 260;
      const lowG = ac.createGain();
      lowG.gain.value = 0;
      src.connect(low).connect(lowG).connect(out);
      src.start();
      snd = { src, imp, impG, res, resG, lowG, nodes: [impG, resG, lowG] };
    };
    const shortVoice = (dur) => {
      if (ac.state !== 'running') return null;
      const g = ac.createGain();
      g.connect(audioOut());
      setTimeout(() => g.disconnect(), dur * 1000 + 300);
      return { t: ac.currentTime + 0.002, out: g };
    };
    const tone = (vo, f0, f1, gain, attack, dur, at = 0) => {
      const o = ac.createOscillator();
      const t = vo.t + at;
      o.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + attack + dur);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(gain, t + attack);
      e.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
      o.connect(e).connect(vo.out);
      o.start(t);
      o.stop(t + attack + dur + 0.03);
    };
    const burst = (vo, type, f, q, gain, dur, at = 0) => {
      const s = ac.createBufferSource();
      s.buffer = getNoise(ac);
      const fl = ac.createBiquadFilter();
      fl.type = type;
      fl.frequency.value = f;
      fl.Q.value = q;
      const e = ac.createGain();
      const t = vo.t + at;
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(gain, t + 0.001);
      e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(fl).connect(e).connect(vo.out);
      s.start(t, Math.random() * 1.5, dur + 0.02);
    };
    let bubbleAcc = 0;
    let fizzAcc = 0;
    // Glass "clink": a sum of modes (τd≈126)
    const clink = (f, gain = 0.2) => {
      const vo = shortVoice(1);
      if (!vo) return;
      [1, 2.32, 4.25].forEach((r, i) => tone(vo, f * r, f * r, gain * [1, 0.5, 0.25][i], 0.001, Math.min(0.9, 6 * (126 / (f * r)) / 8)));
      burst(vo, 'highpass', 5000, 0.7, gain * 0.5, 0.004);
    };
    const thunk = () => {
      const vo = shortVoice(0.3);
      if (!vo) return;
      burst(vo, 'lowpass', 380, 0.8, 0.45, 0.06);
      tone(vo, 160, 90, 0.3, 0.002, 0.07);
      tone(vo, 1250, 1250, 0.06, 0.001, 0.12);
    };
    const slide = () => {
      const vo = shortVoice(0.6);
      if (!vo) return;
      const s = ac.createBufferSource();
      s.buffer = getNoise(ac);
      const f = ac.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 1400;
      f.Q.value = 1.2;
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, vo.t);
      e.gain.linearRampToValueAtTime(0.06, vo.t + 0.1);
      e.gain.exponentialRampToValueAtTime(0.0001, vo.t + 0.5);
      s.connect(f).connect(e).connect(vo.out);
      s.start(vo.t, Math.random(), 0.55);
    };

    /* ---------- Layout ---------- */

    const layout = () => {
      const W = v.w;
      const H = v.h;
      U = Math.min((W - 24) / 2.85, (H - TOP - BOTTOM) / 3.0, 175);
      gx = W / 2 - 0.16 * U;
      baseY = clamp(TOP + (H - TOP - BOTTOM) * 0.5 + 1.05 * U, TOP + 8 + 2.5 * U, H - BOTTOM - 0.15 * U);
      lipY = null;
      renderBg();
    };

    const renderBg = () => {
      const W = v.w;
      const H = v.h;
      const dpr = v.dpr;
      const tableY = baseY - 0.62 * U;
      const c = document.createElement('canvas');
      c.width = Math.ceil(W * dpr);
      c.height = Math.ceil(H * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const wall = g.createLinearGradient(0, 0, 0, tableY);
      wall.addColorStop(0, '#191715');
      wall.addColorStop(1, '#25211e');
      g.fillStyle = wall;
      g.fillRect(0, 0, W, tableY);
      const tb = g.createLinearGradient(0, tableY, 0, H);
      tb.addColorStop(0, '#2e2620');
      tb.addColorStop(0.4, '#3a2f26');
      tb.addColorStop(1, '#241d18');
      g.fillStyle = tb;
      g.fillRect(0, tableY, W, H - tableY);
      // Fine horizontal lines like a linen tablecloth
      for (let i = 0; i < 40; i++) {
        const y = tableY + (H - tableY) * (i / 40) ** 1.3;
        g.fillStyle = `rgba(0,0,0,${0.06 + (i % 3) * 0.03})`;
        g.fillRect(0, y, W, 1);
      }
      g.fillStyle = 'rgba(0,0,0,0.4)';
      g.fillRect(0, tableY - 2, W, 2);
      g.fillStyle = 'rgba(255,214,170,0.09)';
      g.fillRect(0, tableY, W, 1);
      const R = Math.max(W, H) * 0.65;
      const lamp = g.createRadialGradient(gx, baseY - U, 0, gx, baseY - U * 0.5, R);
      lamp.addColorStop(0, 'rgba(255,212,155,0.16)');
      lamp.addColorStop(0.5, 'rgba(255,200,140,0.05)');
      lamp.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, W, H);
      const vig = g.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.3, W / 2, H * 0.55, Math.max(W, H) * 0.8);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = vig;
      g.fillRect(0, 0, W, H);
      bg = c;
    };

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Positions ---------- */

    const slots = () => [
      { x: gx - 1.02 * U, y: baseY - 0.24 * U, s: 0.64 },
      { x: gx - 0.7 * U, y: baseY - 0.4 * U, s: 0.56 },
    ];
    const pourSlot = () => ({ x: gx, y: baseY, s: 1 });
    const glassPos = (gl) => {
      const P = pourSlot();
      if (gl.state === 'wait') return { x: -U, y: baseY, s: 1 };
      if (gl.state === 'enter') {
        const k = ease.outCubic(gl.t);
        return { x: lerp(-0.6 * U, P.x, k), y: P.y, s: 1 };
      }
      if (gl.state === 'pour') return P;
      const S = slots()[gl.slot];
      const k = gl.state === 'leave' ? ease.inOutSine(gl.t) : 1;
      return { x: lerp(P.x, S.x, k), y: lerp(P.y, S.y, k) - Math.sin(Math.PI * k) * 0.15 * U, s: lerp(1, S.s, k) };
    };
    const interiorTop = (gl, p) => p.y - (gl.g.base + inH(gl.g)) * U * p.s;
    const restLip = () => [gx + 0.74 * U, baseY - 0.96 * U];
    const pourLip = () => [gx + 0.1 * U, lipY];
    const lipTarget = () => interiorTop(glasses[cur], pourSlot()) - 0.2 * U;
    const jugPose = () => {
      const r = restLip();
      const p = pourLip();
      const k = ease.inOutSine(clamp(jug.lift, 0, 1));
      const lip = [lerp(r[0], p[0], k), lerp(r[1], p[1], k) - Math.sin(Math.PI * k) * 0.25 * U];
      return { lip, ang: -jug.tilt };
    };
    const jugWorld = (pose) => {
      const c = Math.cos(pose.ang);
      const s = Math.sin(pose.ang);
      return JUG.map(([x, y]) => [pose.lip[0] + (x * c - y * s) * U, pose.lip[1] + (x * s + y * c) * U]);
    };
    // Solve for the surface height so the area below it equals the water in the jug
    const solveSurface = (W, V) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of W) {
        lo = Math.min(lo, p[1]);
        hi = Math.max(hi, p[1]);
      }
      for (let k = 0; k < 22; k++) {
        const m = (lo + hi) / 2;
        if (area(clipPoly(W, (p) => p[1] - m)) > V) lo = m;
        else hi = m;
      }
      return (lo + hi) / 2;
    };

    {
      const r = restLip();
      removeHint = api.hint({ x: r[0] + 0.35 * U, y: r[1] + 0.45 * U, toX: r[0] - 0.25 * U, toY: r[1] - 0.45 * U });
    }

    /* ---------- Interaction ---------- */

    const onGlass = (p) => {
      const gl = glasses[cur];
      if (gl.state !== 'pour') return false;
      const P = pourSlot();
      const r = (gl.g.R ? gl.g.R : gl.g.top) * U + 10;
      return Math.abs(p.x - P.x) < r && p.y < P.y + 8 && p.y > interiorTop(gl, P) - 8;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (ac.state === 'suspended') ac.resume().catch(() => {});
        buildSound();
        // Tapping a glass: more water means a lower pitch, and the water sloshes
        if (!jug.held && onGlass(p)) {
          const gl = glasses[cur];
          clink(lerp(1900, 1150, levelOf(gl)) * (gl.kind === 'wine' ? 1.25 : gl.kind === 'tumbler' ? 0.85 : 1), 0.18);
          gl.sv += (p.x < gx ? 1 : -1) * 1.6;
          api.haptic(6);
          return;
        }
        if (jug.held) return;
        jug.held = { id: p.id, x: p.x, y: p.y };
        jug.liftT = 1;
        api.haptic(8);
      },
      move(p, held) {
        if (!held || jug.held?.id !== p.id) return;
        // The farther the pull, the more the jug tilts
        const d = Math.hypot(p.x - jug.held.x, p.y - jug.held.y);
        jug.pull = clamp(d / (1.25 * U), 0, 1);
      },
      up(p) {
        if (jug.held?.id !== p.id) return;
        jug.held = null;
        jug.pull = 0;
        jug.liftT = 0;
      },
    });
    jug.pull = 0;

    /* ---------- Loop ---------- */

    let wasDown = true;
    // AudioParam throws on non-finite values, which would stop the whole loop, so always check first
    const setP = (param, val, now, tc) => {
      if (Number.isFinite(val)) param.setTargetAtTime(val, now, tc);
    };
    const step = (dt) => {
      dt = clamp(dt || 0, 0, 0.05);
      const gl = glasses[cur];
      lipY = lipY == null ? lipTarget() : lerp(lipY, lipTarget(), 1 - Math.exp(-dt / 0.15));
      if (!snd && jug.lift > 0) buildSound();
      // Lift / set down
      const prevLift = jug.lift;
      jug.lift = clamp(jug.lift + (jug.liftT ? 1 : -1) * dt / 0.32, 0, 1);
      if (prevLift > 0 && jug.lift === 0 && !wasDown) {
        wasDown = true;
        thunk();
        api.haptic(10);
      }
      if (jug.lift > 0) wasDown = false;
      const canPour = jug.lift > 0.92 && !jug.lock && gl.state === 'pour';
      jug.tiltT = jug.lift > 0.5 ? (canPour ? lerp(BASE_T, MAXT, jug.pull) : BASE_T * 0.6) * clamp((jug.lift - 0.5) * 2, 0, 1) : 0;
      jug.tilt = lerp(jug.tilt, jug.tiltT, 1 - Math.exp(-dt / 0.09));

      // Water surface in the jug and flow rate
      const pose = jugPose();
      const W = jugWorld(pose);
      const Vpx = jugV * JUG_AREA * U * U;
      const ys = solveSurface(W, Vpx);
      const head = pose.lip[1] - ys;
      let q = 0;
      if (canPour && head > 0) q = QMAX * clamp(head / (0.07 * U), 0, 1) ** 1.3;
      q = Math.min(q, (1 - gl.f) * PER / Math.max(dt, 0.001));
      jugV = Math.max(0.02, jugV - q * dt);
      if (gl.state === 'pour') gl.f = Math.min(1, gl.f + (q * dt) / PER);
      jug.q = q;
      jug.sq = Math.max(0, lerp(jug.sq, q, 1 - Math.exp(-dt / 0.05)));
      const qf = clamp(jug.sq / QMAX, 0, 1) || 0;

      // In the glass: sloshing, bubbles, foam
      for (const g of glasses) {
        const w0 = Math.PI * 2 * 2.6;
        g.sv += (-w0 * w0 * g.slosh - 2 * 0.1 * w0 * g.sv) * dt;
        g.slosh = clamp(g.slosh + g.sv * dt, -0.12, 0.12);
      }
      const P = pourSlot();
      const lvl = levelOf(gl);
      const it = interiorTop(gl, P);
      const ib = P.y - gl.g.base * U;
      const sY = lerp(ib, it, lvl);
      if (gl.state === 'pour' && qf > 0.02) {
        if (!reducedMotion) gl.sv += rand(-1, 1) * qf * 1.4 * dt * 10;
        const n = qf * 40 * dt + Math.random();
        for (let k = 1; k < n && gl.bubbles.length < 70; k++) {
          gl.bubbles.push({ x: stream.x + rand(-0.04, 0.04) * U, y: Math.min(ib - 3, sY + rand(0.03, 0.25) * U * Math.sqrt(qf)), r: rand(0.8, 2.6) * (U / 120), vy: rand(-60, -30), w: rand(0, 6) });
        }
        gl.foam = Math.min(0.12 * U, gl.foam + liq.foam * qf * dt * 0.09 * U);
        gl.fizz = Math.min(1, gl.fizz + liq.fizz * qf * dt * 2);
      }
      gl.foam = Math.max(0, gl.foam - dt * 0.012 * U * (qf > 0.02 ? 0 : 1));
      if (liq.fizz && gl.state === 'pour' && gl.f > 0.02 && Math.random() < gl.fizz * dt * 30 && gl.bubbles.length < 90) {
        const r = radius(gl.g, rand(0, lvl)) * U * 0.8;
        gl.bubbles.push({ x: gx + rand(-r, r), y: ib - 2, r: rand(0.5, 1.2) * (U / 120), vy: rand(-50, -25), w: rand(0, 6) });
      }
      gl.fizz = Math.max(0.25 * liq.fizz, gl.fizz - dt * 0.1);
      for (const b of gl.bubbles) {
        b.y += b.vy * dt;
        b.vy -= 40 * dt;
        b.w += dt * 8;
        b.x += Math.sin(b.w) * 8 * dt;
      }
      gl.bubbles = gl.bubbles.filter((b) => b.y > sY + 1);

      // Sound
      if (snd) {
        const now = ac.currentTime;
        const realH = gl.g.real;
        const air = Math.max(0, ((sY - it) / (ib - it)) * realH);
        const f0 = 343 / (4 * (air + 0.3 * gl.g.D));
        snd.res.forEach((f, i) => setP(f.frequency, Math.min(16000, f0 * (2 * i + 1)), now, 0.03));
        const amp = Math.sqrt(qf);
        setP(snd.resG.gain, 6 * amp, now, 0.04);
        setP(snd.impG.gain, 0.32 * amp, now, 0.04);
        setP(snd.imp.frequency, lvl < 0.03 ? 3200 : lerp(1700, 1100, lvl), now, 0.05);
        setP(snd.lowG.gain, 0.5 * qf, now, 0.05);
        // Bubbles (F): f0 ≈ 3/r
        bubbleAcc += dt * (qf > 0.02 ? 6 + 24 * qf : 0);
        while (bubbleAcc >= 1) {
          bubbleAcc--;
          const vo = shortVoice(0.15);
          if (vo) {
            const r = rand(0.001, 0.0035);
            const f = 3 / r;
            tone(vo, f, f * rand(1.15, 1.35), rand(0.04, 0.1), 0.01, 0.08);
          }
        }
        // Fine fizz of soda bubbles
        if (liq.fizz && gl.f > 0.02) {
          fizzAcc += dt * gl.fizz * 70;
          while (fizzAcc >= 1) {
            fizzAcc--;
            const vo = shortVoice(0.02);
            if (vo) burst(vo, 'highpass', rand(5000, 9000), 0.7, rand(0.01, 0.045) * (Math.random() < 0.1 ? 2.5 : 1), 0.003);
          }
        }
      }

      // Full: stop and switch glasses
      if (gl.state === 'pour' && gl.f >= 1 && !jug.lock) {
        jug.lock = true;
        gl.glow = 1;
        api.haptic([8, 30, 8]);
        if (cur === COUNT - 1) {
          finished = true;
          doneTimer = setTimeout(() => api.done(), 650);
        } else {
          setTimeout(() => {
            gl.state = 'leave';
            gl.t = 0;
            gl.slot = cur;
            slide();
          }, 450);
        }
      }
      gl.glow = Math.max(0, gl.glow - dt / 1.2);
      for (const g of glasses) {
        if (g.state === 'leave') {
          g.t = Math.min(1, g.t + dt / (reducedMotion ? 0.3 : 0.6));
          if (g.t >= 1) {
            g.state = 'shelf';
            g.bubbles = [];
            clink(2300, 0.08);
            const nx = glasses[g.i + 1];
            nx.state = 'enter';
            nx.t = 0;
            cur = nx.i;
            slide();
          }
        } else if (g.state === 'enter') {
          g.t = Math.min(1, g.t + dt / (reducedMotion ? 0.3 : 0.6));
          if (g.t >= 1) {
            g.state = 'pour';
            g.sv += reducedMotion ? 0 : -2.5;
            clink(lerp(1500, 1900, Math.random()), 0.12);
            jug.lock = false;
          }
        }
      }

      // Water stream
      stream.on = qf > 0.015;
      if (stream.on) {
        stream.lip = pose.lip;
        const vx = -0.55 * U * Math.sqrt(qf);
        const g = 9 * U;
        const drop = Math.max(4, sY - pose.lip[1]);
        const tl = Math.sqrt((2 * drop) / g);
        const r = radius(gl.g, lvl) * U * 0.55;
        stream.x = clamp(pose.lip[0] + vx * tl, gx - r, gx + r);
        stream.y = sY;
        stream.vx = (stream.x - pose.lip[0]) / tl;
        stream.tl = tl;
        stream.g = g;
        stream.w = lerp(1.5, 0.1 * U, Math.sqrt(qf));
      }
      return { pose, W, ys, sY, lvl, it, ib };
    };
    const stream = { on: false, x: gx, y: baseY };

    /* ---------- Drawing ---------- */

    const wallPts = (gl, p, side) => {
      const ib = p.y - gl.g.base * U * p.s;
      const h = inH(gl.g) * U * p.s;
      const pts = [];
      for (let k = 0; k <= 16; k++) {
        const t = k / 16;
        pts.push([p.x + side * radius(gl.g, t) * U * p.s, ib - t * h]);
      }
      return pts;
    };

    const drawGlass = (gl, p, info) => {
      const g = gl.g;
      const s = p.s;
      const ib = p.y - g.base * U * s;
      const h = inH(g) * U * s;
      const it = ib - h;
      const rTop = radius(g, 1) * U * s;
      const rBot = radius(g, 0) * U * s;
      const L = wallPts(gl, p, -1);
      const R = wallPts(gl, p, 1);
      const lvl = info?.lvl ?? levelOf(gl);
      const sY = ib - lvl * h;
      const rS = radius(g, lvl) * U * s;
      const wall = 0.022 * U * s;

      // Shadow on the table and light passing through the liquid
      ctx.save();
      ctx.translate(p.x + 0.05 * U * s, p.y);
      ctx.scale(1, 0.18);
      const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, (rTop + 0.1 * U) * s);
      sh.addColorStop(0, 'rgba(0,0,0,0.45)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath();
      ctx.arc(0, 0, (rTop + 0.1 * U) * s, 0, Math.PI * 2);
      ctx.fill();
      if (gl.f > 0.05) {
        const cs = ctx.createRadialGradient(0.25 * U * s, 0, 0, 0.25 * U * s, 0, 0.35 * U * s);
        cs.addColorStop(0, rgba(liq.surf, 0.35 * Math.min(1, gl.f)));
        cs.addColorStop(1, rgba(liq.surf, 0));
        ctx.fillStyle = cs;
        ctx.fillRect(-0.1 * U * s, -0.4 * U * s, 0.7 * U * s, 0.8 * U * s);
      }
      ctx.restore();

      // Stem of the stemware
      if (g.R) {
        const fr = g.foot * U * s;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y - 0.02 * U * s, fr, fr * 0.16, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(225,235,240,0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p.x - 0.018 * U * s, p.y - 0.04 * U * s);
        ctx.quadraticCurveTo(p.x - 0.012 * U * s, (p.y + ib) / 2, p.x - 0.03 * U * s, ib + 0.02 * U * s);
        ctx.lineTo(p.x + 0.03 * U * s, ib + 0.02 * U * s);
        ctx.quadraticCurveTo(p.x + 0.012 * U * s, (p.y + ib) / 2, p.x + 0.018 * U * s, p.y - 0.04 * U * s);
        ctx.closePath();
        const sg = ctx.createLinearGradient(p.x - 0.03 * U * s, 0, p.x + 0.03 * U * s, 0);
        sg.addColorStop(0, 'rgba(255,255,255,0.4)');
        sg.addColorStop(0.5, 'rgba(220,230,235,0.12)');
        sg.addColorStop(1, 'rgba(255,255,255,0.25)');
        ctx.fillStyle = sg;
        ctx.fill();
      }

      // Glass body (outer wall)
      // Outer wall: from the top-left down, around the bottom, then up to the top-right (left open; the rim is drawn separately)
      const outline = (close) => {
        ctx.beginPath();
        for (let i = L.length - 1; i >= 0; i--) {
          if (i === L.length - 1) ctx.moveTo(L[i][0] - wall, L[i][1]);
          else ctx.lineTo(L[i][0] - wall, L[i][1]);
        }
        if (g.R) {
          ctx.lineTo(L[0][0], ib + 0.02 * U * s);
          ctx.lineTo(R[0][0], ib + 0.02 * U * s);
        } else {
          ctx.lineTo(L[0][0] - wall, p.y - 0.02 * U * s);
          ctx.quadraticCurveTo(L[0][0] - wall, p.y, L[0][0] + 0.03 * U * s, p.y);
          ctx.lineTo(R[0][0] - 0.03 * U * s, p.y);
          ctx.quadraticCurveTo(R[0][0] + wall, p.y, R[0][0] + wall, p.y - 0.02 * U * s);
        }
        for (let i = 0; i < R.length; i++) ctx.lineTo(R[i][0] + wall, R[i][1]);
        if (close) ctx.closePath();
      };
      outline(true);
      const body = ctx.createLinearGradient(p.x - rTop - wall, 0, p.x + rTop + wall, 0);
      body.addColorStop(0, 'rgba(230,240,245,0.16)');
      body.addColorStop(0.15, 'rgba(230,240,245,0.05)');
      body.addColorStop(0.8, 'rgba(230,240,245,0.04)');
      body.addColorStop(1, 'rgba(230,240,245,0.14)');
      ctx.fillStyle = body;
      ctx.fill();

      // Back edge of the rim
      ctx.beginPath();
      ctx.ellipse(p.x, it, rTop, rTop * 0.13, 0, Math.PI, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Liquid
      if (gl.f > 0.002) {
        ctx.save();
        ctx.beginPath();
        L.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        for (let i = R.length - 1; i >= 0; i--) ctx.lineTo(R[i][0], R[i][1]);
        ctx.ellipse(p.x, ib, rBot, rBot * 0.13, 0, 0, Math.PI, false);
        ctx.closePath();
        ctx.clip();
        const ry = rS * 0.13;
        const ang = gl.slosh;
        const big = rTop * 2 + 4;
        ctx.beginPath();
        ctx.moveTo(p.x - big, ib + U);
        ctx.lineTo(p.x - big, sY - rS * Math.sin(ang));
        ctx.ellipse(p.x, sY, rS, ry, ang, Math.PI, 0, true);
        ctx.lineTo(p.x + big, sY + rS * Math.sin(ang));
        ctx.lineTo(p.x + big, ib + U);
        ctx.closePath();
        const lg = ctx.createLinearGradient(0, sY, 0, ib);
        lg.addColorStop(0, rgba(liq.body));
        lg.addColorStop(1, rgba(liq.deep));
        ctx.fillStyle = lg;
        ctx.fill();
        const eg = ctx.createLinearGradient(p.x - rS, 0, p.x + rS, 0);
        eg.addColorStop(0, 'rgba(0,0,0,0.22)');
        eg.addColorStop(0.25, 'rgba(255,255,255,0.05)');
        eg.addColorStop(0.75, 'rgba(0,0,0,0)');
        eg.addColorStop(1, 'rgba(0,0,0,0.25)');
        ctx.fillStyle = eg;
        ctx.fill();
        // Bubbles
        ctx.beginPath();
        for (const b of gl.bubbles) {
          const bx = p.x + (b.x - gx) * s;
          const by = ib - (ib - b.y) * s;
          ctx.moveTo(bx + b.r * s, by);
          ctx.arc(bx, by, b.r * s, 0, Math.PI * 2);
        }
        ctx.strokeStyle = rgba(liq.bub, 0.55);
        ctx.lineWidth = 0.8;
        ctx.stroke();
        // Water surface
        ctx.beginPath();
        ctx.ellipse(p.x, sY, rS, ry, ang, 0, Math.PI * 2);
        ctx.fillStyle = rgba(liq.surf, 0.75);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(p.x, sY, rS, ry, ang, 0.1, Math.PI - 0.1);
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // Foam
        if (gl.foam > 0.5) {
          const fh = gl.foam * s;
          ctx.beginPath();
          ctx.ellipse(p.x, sY, rS, ry, ang, 0, Math.PI, false);
          ctx.ellipse(p.x, sY - fh, rS, ry, ang, Math.PI, 0, false);
          ctx.closePath();
          ctx.fillStyle = 'rgba(232,214,188,0.9)';
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(p.x, sY - fh, rS, ry, ang, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(246,236,220,0.95)';
          ctx.fill();
          ctx.beginPath();
          for (let i = 0; i < 9; i++) {
            const a = (i / 9) * Math.PI * 2 + 0.3;
            const bx = p.x + Math.cos(a) * rS * 0.7;
            const by = sY - fh + Math.sin(a) * ry * 0.6;
            ctx.moveTo(bx + 1.5, by);
            ctx.arc(bx, by, 1.5, 0, Math.PI * 2);
          }
          ctx.strokeStyle = 'rgba(190,165,135,0.5)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Thick glass at the bottom
      if (!g.R) {
        ctx.beginPath();
        ctx.ellipse(p.x, ib, rBot, rBot * 0.13, 0, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = 'rgba(235,242,246,0.1)';
        ctx.fillRect(p.x - rBot - wall, ib, (rBot + wall) * 2, p.y - ib);
      }

      // Fill line
      if (gl.state !== 'shelf') {
        const ly = ib - g.line * h;
        const lr = radius(g, g.line) * U * s + wall * 0.5;
        ctx.beginPath();
        ctx.ellipse(p.x, ly, lr, lr * 0.13, 0, 0.15, Math.PI - 0.15);
        ctx.strokeStyle = `rgba(255,248,235,${0.45 + 0.5 * gl.glow})`;
        ctx.lineWidth = 1.2 + gl.glow * 1.5;
        ctx.stroke();
      }

      // Highlights
      outline(false);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.lineCap = 'round';
      ctx.beginPath();
      L.slice(2, 14).forEach(([x, y], i) => (i ? ctx.lineTo(x + 0.06 * U * s, y) : ctx.moveTo(x + 0.06 * U * s, y)));
      ctx.strokeStyle = 'rgba(255,255,255,0.32)';
      ctx.lineWidth = 0.035 * U * s;
      ctx.stroke();
      ctx.beginPath();
      R.slice(3, 12).forEach(([x, y], i) => (i ? ctx.lineTo(x - 0.035 * U * s, y) : ctx.moveTo(x - 0.035 * U * s, y)));
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 0.014 * U * s;
      ctx.stroke();
      // Rim
      ctx.beginPath();
      ctx.ellipse(p.x, it, rTop + wall * 0.5, (rTop + wall * 0.5) * 0.13, 0, 0, Math.PI);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    const drawStream = () => {
      if (!stream.on) return;
      const [lx, ly] = stream.lip;
      const N = 14;
      const left = [];
      const right = [];
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * stream.tl;
        const x = lx + stream.vx * t + (reducedMotion ? 0 : Math.sin(time * 28 + i * 1.3) * 0.6 * (i / N));
        const y = ly + 0.5 * stream.g * t * t;
        const w = stream.w * lerp(1, 0.62, i / N) * 0.5;
        // Direction: normal to the tangent
        const dx = stream.vx;
        const dy = stream.g * t + 1e-3;
        const l = Math.hypot(dx, dy);
        left.push([x - (dy / l) * w, y + (dx / l) * w]);
        right.push([x + (dy / l) * w, y - (dx / l) * w]);
      }
      ctx.beginPath();
      left.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
      ctx.closePath();
      ctx.fillStyle = rgba(liq.stream);
      ctx.fill();
      ctx.beginPath();
      left.forEach(([x, y], i) => (i ? ctx.lineTo(x * 0.7 + right[i][0] * 0.3, y) : ctx.moveTo(x * 0.7 + right[i][0] * 0.3, y)));
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = Math.max(0.8, stream.w * 0.12);
      ctx.stroke();
      // Splash at the impact point
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = Math.PI + (i / 4) * Math.PI;
        const r = stream.w * (0.6 + 0.4 * Math.sin(time * 40 + i * 2));
        ctx.moveTo(stream.x + Math.cos(a) * r + 1.4, stream.y + Math.sin(a) * r * 0.5);
        ctx.arc(stream.x + Math.cos(a) * r, stream.y + Math.sin(a) * r * 0.5, 1.4, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fill();
    };

    const drawJug = (info) => {
      const { pose, W, ys } = info;
      // Water in the jug (surface stays level)
      const water = clipPoly(W, (p) => p[1] - ys);
      if (water.length > 2) {
        ctx.beginPath();
        water.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        let top = Infinity;
        let bot = -Infinity;
        for (const p of water) {
          top = Math.min(top, p[1]);
          bot = Math.max(bot, p[1]);
        }
        const lg = ctx.createLinearGradient(0, top, 0, bot);
        lg.addColorStop(0, rgba(liq.body, 1.1));
        lg.addColorStop(1, rgba(liq.deep));
        ctx.fillStyle = lg;
        ctx.fill();
        // Bright line along the water surface
        let xa = Infinity;
        let xb = -Infinity;
        for (const p of water) {
          if (Math.abs(p[1] - ys) < 0.5) {
            xa = Math.min(xa, p[0]);
            xb = Math.max(xb, p[0]);
          }
        }
        if (xb > xa) {
          ctx.beginPath();
          ctx.moveTo(xa + 1, ys + 0.5);
          ctx.lineTo(xb - 1, ys + 0.5);
          ctx.strokeStyle = 'rgba(255,255,255,0.5)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
      ctx.save();
      ctx.translate(pose.lip[0], pose.lip[1]);
      ctx.rotate(pose.ang);
      ctx.scale(U, U);
      // Handle
      ctx.beginPath();
      ctx.moveTo(0.6, 0.2);
      ctx.bezierCurveTo(0.84, 0.2, 0.86, 0.62, 0.6, 0.7);
      ctx.strokeStyle = 'rgba(225,238,242,0.3)';
      ctx.lineWidth = 0.06;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 0.012;
      ctx.stroke();
      // Jug body
      ctx.beginPath();
      JUG.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      const bg2 = ctx.createLinearGradient(0.08, 0, 0.62, 0);
      bg2.addColorStop(0, 'rgba(230,240,245,0.18)');
      bg2.addColorStop(0.3, 'rgba(230,240,245,0.04)');
      bg2.addColorStop(0.85, 'rgba(230,240,245,0.05)');
      bg2.addColorStop(1, 'rgba(230,240,245,0.16)');
      ctx.fillStyle = bg2;
      ctx.fill();
      ctx.strokeStyle = 'rgba(236,244,248,0.5)';
      ctx.lineWidth = 0.022;
      ctx.lineJoin = 'round';
      ctx.stroke();
      // Jug mouth
      ctx.beginPath();
      ctx.ellipse(0.4, 0.052, 0.2, 0.028, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 0.012;
      ctx.stroke();
      // Highlights
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0.16, 0.24);
      ctx.lineTo(0.16, 0.78);
      ctx.strokeStyle = 'rgba(255,255,255,0.38)';
      ctx.lineWidth = 0.035;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0.55, 0.3);
      ctx.lineTo(0.55, 0.7);
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 0.014;
      ctx.stroke();
      ctx.restore();
      // Shadow while resting on the table
      if (jug.lift < 1) {
        const r = restLip();
        ctx.save();
        ctx.translate(r[0] + 0.36 * U, baseY);
        ctx.scale(1, 0.18);
        const a = 1 - jug.lift;
        const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.42 * U);
        sh.addColorStop(0, `rgba(0,0,0,${0.45 * a})`);
        sh.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sh;
        ctx.beginPath();
        ctx.arc(0, 0, 0.42 * U, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };

    let dirty = true;
    const offDirty = v.onResize(() => (dirty = true));
    const stopLoop = loop((dt) => {
      time += dt;
      const info = step(dt);
      // Skip redrawing when nothing is moving
      const gl = glasses[cur];
      const busy =
        jug.held || (jug.lift > 0 && jug.lift < 1) || Math.abs(jug.tilt - jug.tiltT) > 0.002 || jug.sq > 0.0005 ||
        glasses.some((g) => g.bubbles.length || Math.abs(g.slosh) > 0.001 || Math.abs(g.sv) > 0.01 || g.state === 'enter' || g.state === 'leave' || g.glow > 0) || (gl.state === 'pour' && gl.foam > 0.5);
      if (!busy && !dirty) return;
      dirty = false;
      ctx.drawImage(bg, 0, 0, v.w, v.h);
      // Draw back to front: shelved glasses, the current glass, the stream, the jug
      const order = glasses.filter((g) => g.state === 'shelf' || g.state === 'leave').sort((a, b) => glassPos(a).y - glassPos(b).y);
      for (const g of order) drawGlass(g, glassPos(g));
      if (gl.state === 'pour' || gl.state === 'enter') drawGlass(gl, glassPos(gl), gl.state === 'pour' ? info : null);
      drawStream();
      drawJug(info);
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      offDirty();
      removeHint?.();
      if (snd) {
        const now = ac.currentTime;
        snd.nodes.forEach((g) => g.gain.setTargetAtTime(0, now, 0.03));
        setTimeout(() => {
          try {
            snd.src.stop();
          } catch {}
          snd.src.disconnect();
        }, 200);
      }
      v.destroy();
    };
  },
};
