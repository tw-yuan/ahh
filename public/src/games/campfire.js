import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, seeded, audioContext, audioOut } from '../kit.js';

// Fire gazing: a small campfire at night. Toss logs in (tap or drag), swipe up to blow on it, and poke the fire to send up sparks.
// Once all five logs are in, the fire burns at its peak, then slowly fades to warm embers, and you're done.

const TOP = 76;
const TAU = Math.PI * 2;
const PILE = 5;
const PEAK_HOLD = 5.5; // Seconds the peak lasts
const DECLINE = 11; // Seconds to fade from the peak to embers

const smooth = (t) => t * t * (3 - 2 * t);

function sprite(size, c, stops) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, a]) => gr.addColorStop(o, `rgba(${c[0]},${c[1]},${c[2]},${a})`));
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return cv;
}

function whiteBuffer(ac) {
  const b = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// Campfire sound (Farnell's three layers): crackle, hiss, low roar
function fireSound() {
  const ac = audioContext();
  const out = audioOut();
  const noise = whiteBuffer(ac);
  const src = () => {
    const s = ac.createBufferSource();
    s.buffer = noise;
    s.loop = true;
    s.start(0, Math.random() * 1.9);
    return s;
  };
  const filt = (type, f, q = 0.7) => {
    const b = ac.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  };
  const gain = (v) => {
    const g = ac.createGain();
    g.gain.value = v;
    return g;
  };
  const shaper = (fn) => {
    const w = ac.createWaveShaper();
    const c = new Float32Array(1025);
    for (let i = 0; i < c.length; i++) c[i] = fn((i / 1024) * 2 - 1);
    w.curve = c;
    return w;
  };
  const master = gain(0);
  master.connect(out);
  // Low roar: 30Hz bandpass → boost and clip → 25Hz highpass; plus a deep airflow layer that small speakers can play
  const roar = gain(0);
  const s1 = src();
  s1.connect(filt('bandpass', 30, 1.2)).connect(gain(24)).connect(shaper(Math.tanh)).connect(filt('highpass', 25)).connect(roar);
  s1.connect(filt('lowpass', 320, 0.6)).connect(gain(0.35)).connect(roar);
  roar.connect(master);
  // Hiss: 1kHz highpass, modulated by the square of 1Hz lowpassed noise
  const hissVca = gain(0);
  const hiss = gain(0);
  src().connect(filt('highpass', 1000)).connect(hissVca).connect(hiss).connect(master);
  src().connect(filt('lowpass', 1, 0.5)).connect(gain(110)).connect(shaper((x) => x * x)).connect(hissVca.gain);
  // Crackle: schedule each pop separately
  const crack = gain(1.3);
  crack.connect(master);
  const curves = Array.from({ length: 6 }, (_, k) => {
    const c = new Float32Array(16);
    for (let i = 0; i < 16; i++) c[i] = (1 - i / 15) ** 4 * (0.25 + k * 0.15);
    return c;
  });
  let live = 0;
  const pop = (amp, at) => {
    if (live > 24) return;
    const t = Math.max(ac.currentTime, at);
    const s = ac.createBufferSource();
    s.buffer = noise;
    const b = filt('bandpass', 1500 * 2 ** (Math.random() * 3.4), rand(0.8, 4));
    const g = gain(0);
    const dur = rand(0.003, 0.03);
    const c = curves[Math.min(5, (amp * 6) | 0)];
    g.gain.setValueCurveAtTime(c, t, dur);
    s.connect(b).connect(g).connect(crack);
    s.start(t, Math.random() * 1.9);
    s.stop(t + dur + 0.01);
    live++;
    s.onended = () => { live--; g.disconnect(); };
  };
  const whoosh = (k) => {
    const t = ac.currentTime;
    const s = ac.createBufferSource();
    s.buffer = noise;
    const b = filt('bandpass', 350, 0.9);
    b.frequency.exponentialRampToValueAtTime(1500, t + 0.45);
    const g = gain(0.0001);
    g.gain.linearRampToValueAtTime(0.4 * k, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    s.connect(b).connect(g).connect(out);
    s.start(t, Math.random());
    s.stop(t + 0.6);
  };
  return {
    ac,
    set(level) {
      const t = ac.currentTime;
      master.gain.setTargetAtTime(0.22 + 0.5 * level, t, 0.15);
      roar.gain.setTargetAtTime(0.16 * level ** 1.2, t, 0.12);
      hiss.gain.setTargetAtTime(0.22 * (0.25 + 0.75 * level), t, 0.2);
    },
    pop,
    whoosh,
    stop() {
      master.gain.setTargetAtTime(0, ac.currentTime, 0.05);
      setTimeout(() => master.disconnect(), 300);
    },
  };
}

export default {
  id: 'campfire',
  label: 'Campfire',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 7c3 6 10 10 10 19a10 10 0 0 1-20 0c0-5 3-8 5-10 0 4 2 6 4 6 0-6-1-10 1-15z"/><path d="M24 34c-2-2-2-5 0-8 2 3 2 6 0 8z" opacity=".5"/><path d="M8 42l32-6M8 36l32 6" opacity=".6"/></svg>`,

  mount(stage, api) {
    const bottomPad = 18 + safeInsets().bottom;
    const seed = (Math.random() * 2 ** 31) | 0;
    const bg = makeCanvas(stage); // Night sky, tree silhouettes, ground, back row of stones
    const heat = makeCanvas(stage); // Heat shimmer: holds only shifted strips of the background; a separate layer keeps it from conflicting with the additive firelight
    heat.canvas.style.pointerEvents = 'none';
    const v = makeCanvas(stage); // Fire, logs, sparks; receives pointer events
    const { ctx } = v;

    // Low-res flame canvas, which looks naturally soft when scaled up
    const flame = document.createElement('canvas');
    const fctx = flame.getContext('2d');
    const FS = 0.5;
    const SP = [
      sprite(64, [255, 238, 190], [[0, 1], [0.35, 0.55], [1, 0]]),
      sprite(64, [255, 146, 52], [[0, 0.9], [0.45, 0.4], [1, 0]]),
      sprite(64, [196, 62, 26], [[0, 0.8], [0.5, 0.3], [1, 0]]),
    ];
    const smokeSp = sprite(64, [128, 120, 112], [[0, 0.45], [0.55, 0.16], [1, 0]]);
    const glowSp = sprite(64, [255, 150, 70], [[0, 0.7], [0.5, 0.2], [1, 0]]);

    /* ---------- Layout ---------- */
    let cx = 0;
    let fy = 0;
    let F = 100;
    let hy = 0;
    let HF = 400; // Maximum flame height
    let pileX = 0;
    let pileY = 0;
    let pr = 10;
    let stones = [];
    let ring = { x: 0, y: 0, w: 0, h: 0 };
    let frontU = null;
    let frontL = null;
    let backL = null;

    const offscreen = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * v.dpr);
      c.height = Math.ceil(h * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      return [c, g];
    };

    const stoneShape = (g, s) => {
      g.beginPath();
      const n = s.pts.length;
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        const a = (k / n) * TAU;
        const x = s.x + Math.cos(a) * s.r * s.pts[k];
        const y = s.y + Math.sin(a) * s.r * s.pts[k] * 0.72;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.closePath();
    };
    // Stones: lit=false is cool gray in moonlight; lit=true is warm light on the side facing the fire
    const drawStones = (g, list, lit, ox, oy) => {
      g.save();
      g.translate(-ox, -oy);
      for (const s of list) {
        stoneShape(g, s);
        if (!lit) {
          const gr = g.createLinearGradient(s.x, s.y - s.r * 0.7, s.x, s.y + s.r * 0.7);
          gr.addColorStop(0, `rgb(${s.c + 18},${s.c + 17},${s.c + 16})`);
          gr.addColorStop(1, `rgb(${s.c * 0.35 | 0},${s.c * 0.33 | 0},${s.c * 0.31 | 0})`);
          g.fillStyle = gr;
          g.fill();
        } else {
          const dx = cx - s.x;
          const dy = fy - F * 0.4 - s.y;
          const d = Math.hypot(dx, dy) || 1;
          const hx = s.x + (dx / d) * s.r * 0.6;
          const hy2 = s.y + (dy / d) * s.r * 0.5;
          const gr = g.createRadialGradient(hx, hy2, 0, hx, hy2, s.r * 1.3);
          gr.addColorStop(0, 'rgba(255,160,80,0.75)');
          gr.addColorStop(0.5, 'rgba(230,110,50,0.3)');
          gr.addColorStop(1, 'rgba(200,80,40,0)');
          g.fillStyle = gr;
          g.fill();
        }
      }
      g.restore();
    };

    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - bottomPad;
      const wide = v.w > v.h * 1.15;
      F = clamp(wide ? Math.min(ah * 0.22, aw * 0.12) : Math.min(aw * 0.24, ah * 0.13), 52, 150);
      cx = wide ? v.w * 0.55 : v.w / 2;
      fy = TOP + ah * (wide ? 0.74 : 0.6);
      hy = fy - F * (wide ? 1.7 : 2.3);
      HF = Math.min(F * 4.2, fy - 24);
      pr = F * 0.17;
      // The log pile sits to the left of the fire; if there is no room, it goes to the lower left
      const maxX = cx - F * 1.4 - pr * 3.9;
      if (maxX - pr * 3.1 > 16) {
        pileX = Math.max(16 + pr * 3.1, maxX - F * 0.3);
        pileY = fy + F * 0.3;
      } else {
        pileX = cx - F * 0.75;
        pileY = Math.min(fy + F * 1.45, v.h - bottomPad - 6);
      }
      // Stone ring
      const rng = seeded(seed);
      const rx = F * 1.2;
      const ry = F * 0.42;
      const N = 11;
      stones = Array.from({ length: N }, (_, k) => {
        const a = (k / N) * TAU + rng() * 0.25;
        const depth = (Math.sin(a) + 1) / 2;
        return {
          a,
          x: cx + Math.cos(a) * rx,
          y: fy + F * 0.05 + Math.sin(a) * ry,
          r: F * (0.16 + rng() * 0.07) * (0.8 + 0.35 * depth),
          pts: Array.from({ length: 10 }, () => 0.85 + rng() * 0.2),
          c: 40 + rng() * 18,
        };
      }).sort((p, q) => p.y - q.y);
      const pad = F * 0.35;
      ring = { x: cx - rx - pad, y: fy - ry - pad, w: (rx + pad) * 2, h: (ry + pad) * 2 + F * 0.1 };
      const back = stones.filter((s) => Math.sin(s.a) < 0.1);
      const front = stones.filter((s) => Math.sin(s.a) >= 0.1);
      let g;
      [frontU, g] = offscreen(ring.w, ring.h);
      drawStones(g, front, false, ring.x, ring.y);
      [frontL, g] = offscreen(ring.w, ring.h);
      drawStones(g, front, true, ring.x, ring.y);
      [backL, g] = offscreen(ring.w, ring.h);
      drawStones(g, back, true, ring.x, ring.y);
      flame.width = Math.ceil(F * 3.4 * FS);
      flame.height = Math.ceil((HF + F * 0.6) * FS);
      drawBg(back);
      showHint();
    };

    const drawBg = (back) => {
      const g = bg.ctx;
      const W = bg.w;
      const H = bg.h;
      const rng = seeded(seed ^ 0x51ed27);
      const sky = g.createLinearGradient(0, 0, 0, hy);
      sky.addColorStop(0, '#0f1114');
      sky.addColorStop(1, '#1c1a18');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, hy + 2);
      for (let i = 0; i < (W * hy) / 1600; i++) {
        const a = 0.15 + rng() ** 2 * 0.6;
        g.fillStyle = `rgba(236,230,214,${a})`;
        g.beginPath();
        g.arc(rng() * W, rng() * hy * 0.95, 0.4 + rng() * 0.9, 0, TAU);
        g.fill();
      }
      // Distant hills and tree silhouettes
      g.fillStyle = '#121212';
      g.beginPath();
      g.moveTo(0, hy);
      for (let x = 0; x <= W + 20; x += 20) g.lineTo(x, hy - F * 0.25 - Math.sin(x * 0.006 + seed) * F * 0.18 - Math.sin(x * 0.017) * F * 0.06);
      g.lineTo(W, hy + 2);
      g.closePath();
      g.fill();
      g.fillStyle = '#0c0c0c';
      let x = -10;
      while (x < W + 20) {
        const th = F * (0.35 + rng() * 0.75);
        const tw = th * (0.32 + rng() * 0.12);
        g.fillRect(x - tw * 0.04, hy - th * 0.2, tw * 0.08, th * 0.2 + 1);
        const tiers = 4 + Math.round(rng() * 2);
        for (let k = 0; k < tiers; k++) {
          const yb = hy - th * 0.12 - (th * 0.8 * k) / tiers;
          const ww = (tw / 2) * (1 - (k / tiers) * 0.8);
          const tt = th * (0.42 - 0.04 * k);
          g.beginPath();
          g.moveTo(x - ww, yb);
          g.quadraticCurveTo(x - ww * 0.35, yb - tt * 0.35, x, yb - tt);
          g.quadraticCurveTo(x + ww * 0.35, yb - tt * 0.35, x + ww, yb);
          g.closePath();
          g.fill();
        }
        x += tw * (0.55 + rng() * 0.7) + (rng() < 0.15 ? F * 0.8 : 0);
      }
      // Ground
      const gr = g.createLinearGradient(0, hy, 0, H);
      gr.addColorStop(0, '#191613');
      gr.addColorStop(1, '#100e0c');
      g.fillStyle = gr;
      g.fillRect(0, hy, W, H - hy);
      for (let i = 0; i < (W * (H - hy)) / 500; i++) {
        const yy = hy + rng() * (H - hy);
        g.fillStyle = rng() < 0.5 ? 'rgba(0,0,0,0.25)' : 'rgba(120,104,88,0.08)';
        g.fillRect(rng() * W, yy, 1 + rng() * 2, 1 + rng());
      }
      // Ash and scorched earth under the fire
      g.save();
      g.translate(cx, fy + F * 0.05);
      g.scale(1, 0.36);
      const ash = g.createRadialGradient(0, 0, 0, 0, 0, F * 1.2);
      ash.addColorStop(0, 'rgba(50,44,40,0.9)');
      ash.addColorStop(0.7, 'rgba(36,32,28,0.7)');
      ash.addColorStop(1, 'rgba(20,18,16,0)');
      g.fillStyle = ash;
      g.fillRect(-F * 1.3, -F * 1.3, F * 2.6, F * 2.6);
      g.restore();
      drawStones(g, back, false, 0, 0);
    };

    /* ---------- Logs ---------- */
    // Side of a log: bark, charring, glowing cracks, growth rings on the end
    const drawLog = (L, glowK, flick) => {
      const { x, y, ang, len, rad, char } = L;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      const hl = len / 2;
      ctx.beginPath();
      ctx.roundRect(-hl, -rad, len, rad * 2, rad * 0.9);
      const bark = ctx.createLinearGradient(0, -rad, 0, rad);
      const k = 1 - char * 0.75;
      bark.addColorStop(0, `rgb(${120 * k | 0},${86 * k | 0},${58 * k | 0})`);
      bark.addColorStop(0.45, `rgb(${84 * k | 0},${58 * k | 0},${38 * k | 0})`);
      bark.addColorStop(1, `rgb(${34 * k | 0},${24 * k | 0},${18 * k | 0})`);
      ctx.fillStyle = bark;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.lineCap = 'round';
      // Bark texture
      ctx.strokeStyle = `rgba(20,12,6,${0.35 + char * 0.3})`;
      ctx.lineWidth = Math.max(1, rad * 0.12);
      for (const ln of L.lines) {
        ctx.beginPath();
        ctx.moveTo(-hl + ln[0] * len, ln[1] * rad);
        ctx.lineTo(-hl + ln[2] * len, ln[3] * rad);
        ctx.stroke();
      }
      // Glowing red cracks
      if (glowK > 0.01) {
        ctx.globalCompositeOperation = 'lighter';
        for (const ln of L.lines) {
          const a = glowK * (0.45 + 0.55 * Math.sin(flick * ln[4] + ln[5]) ** 2);
          ctx.strokeStyle = `rgba(255,${70 + 70 * a | 0},24,${a * 0.85})`;
          ctx.lineWidth = Math.max(0.8, rad * 0.11);
          ctx.beginPath();
          ctx.moveTo(-hl + ln[0] * len, ln[1] * rad);
          ctx.lineTo(-hl + ln[2] * len, ln[3] * rad);
          ctx.stroke();
        }
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.restore();
      // End face
      ctx.beginPath();
      ctx.ellipse(hl - rad * 0.15, 0, rad * 0.42, rad * 0.95, 0, 0, TAU);
      const end = ctx.createRadialGradient(hl - rad * 0.15, 0, 0, hl - rad * 0.15, 0, rad);
      end.addColorStop(0, `rgb(${200 * k | 0},${158 * k | 0},${108 * k | 0})`);
      end.addColorStop(1, `rgb(${140 * k | 0},${96 * k | 0},${58 * k | 0})`);
      ctx.fillStyle = end;
      ctx.fill();
      ctx.strokeStyle = glowK > 0.3 ? `rgba(230,90,30,${glowK * 0.45})` : 'rgba(40,24,12,0.8)';
      ctx.lineWidth = Math.max(1, rad * 0.12);
      ctx.stroke();
      ctx.restore();
    };

    const logLines = () => Array.from({ length: 7 }, () => {
      const a = rand(0, 0.85);
      return [a, rand(-0.8, 0.8), a + rand(0.08, 0.2), rand(-0.8, 0.8), rand(3, 9), rand(0, TAU)];
    });

    // Logs in the fire: positions relative to the center of the fire, in units of F
    const SLOTS = [
      { dx: -0.08, dy: 0.02, ang: 0.3, len: 1.15, rad: 0.095 },
      { dx: 0.08, dy: 0.04, ang: -0.27, len: 1.1, rad: 0.09 },
      { dx: -0.1, dy: -0.06, ang: 0.6, len: 1.3, rad: 0.115 },
      { dx: 0.12, dy: -0.08, ang: -0.55, len: 1.28, rad: 0.11 },
      { dx: 0.02, dy: -0.12, ang: 0.1, len: 1.35, rad: 0.12 },
      { dx: -0.14, dy: -0.15, ang: -0.22, len: 1.2, rad: 0.11 },
      { dx: 0.14, dy: -0.18, ang: 0.32, len: 1.22, rad: 0.11 },
    ];
    const fireLogs = SLOTS.slice(0, 2).map((s) => ({ ...s, char: 0.55, lines: logLines() }));
    const slotPos = (s, sink) => ({
      x: cx + s.dx * F,
      y: fy + (s.dy + sink * 0.12) * F,
      ang: s.ang * (1 - sink * 0.5),
      len: s.len * F * (1 - sink * 0.3),
      rad: s.rad * F * (1 - sink * 0.25),
    });

    const coals = Array.from({ length: 34 }, () => {
      const a = rand(0, TAU);
      const d = Math.sqrt(Math.random());
      return { x: Math.cos(a) * d * 0.72, y: 0.06 + Math.sin(a) * d * 0.24, r: rand(0.035, 0.075), a: rand(-0.5, 0.5), s: rand(0.8, 2.2), p: rand(0, TAU) };
    }).sort((p, q) => p.y - q.y);

    let pile = PILE;
    const pileLog = (i) => {
      // 3 on the bottom, 2 on top (a pyramid with the ends facing out)
      const row = i < 3 ? 0 : 1;
      const col = i < 3 ? i - 1 : i - 3.5;
      return { x: pileX + col * pr * 2.05, y: pileY - pr - row * pr * 1.8 };
    };
    const drawPile = () => {
      for (let i = 0; i < pile; i++) {
        const { x, y } = pileLog(i);
        // The log extends toward the upper right so it reads as a round log
        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.moveTo(0, -pr);
        ctx.lineTo(pr * 0.8, -pr * 1.35);
        ctx.arc(pr * 0.8, -pr * 0.35, pr, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(0, pr);
        ctx.closePath();
        ctx.fillStyle = '#3d2a1c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(14,8,4,0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, pr, 0, TAU);
        const gr = ctx.createRadialGradient(-pr * 0.2, -pr * 0.2, 0, 0, 0, pr);
        gr.addColorStop(0, '#d6ad78');
        gr.addColorStop(0.75, '#b5844f');
        gr.addColorStop(1, '#7c5634');
        ctx.fillStyle = gr;
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, pr * 0.16);
        ctx.strokeStyle = '#4a3121';
        ctx.stroke();
        ctx.lineWidth = 0.8;
        ctx.strokeStyle = 'rgba(110,70,36,0.55)';
        for (const k of [0.3, 0.52, 0.72]) {
          ctx.beginPath();
          ctx.arc(pr * 0.04, pr * 0.03, pr * k, 0, TAU);
          ctx.stroke();
        }
        ctx.restore();
      }
    };

    /* ---------- State ---------- */
    let added = 0;
    let phase = 'build';
    let phaseT = 0;
    let I = 0.22; // Fire strength 0–1
    let boost = 0;
    let wind = 0;
    let light = 0.3;
    let time = 0;
    let finished = false;
    let doneTimer = 0;
    let crackBoost = 0;
    const parts = [];
    const sparks = [];
    const smokes = [];
    const flying = [];
    const streaks = [];
    let carried = null;
    let heatBox = null;
    let removeHint = null;
    let touched = false;

    const showHint = () => {
      if (touched) return;
      removeHint?.();
      const p = pileLog(pile - 1);
      removeHint = api.hint({ x: p.x, y: p.y, toX: cx, toY: fy - F * 0.3 });
    };

    const snd = fireSound();

    const burstSparks = (x, y, n, sp = 1) => {
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + rand(-0.9, 0.9);
        const s = rand(80, 320) * sp * (F / 100);
        sparks.push({ x: x + rand(-F * 0.15, F * 0.15), y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: rand(0.6, 1.6), px: x, py: y, w: rand(0.8, 1.8) });
      }
      while (sparks.length > 220) sparks.shift();
    };
    const crackleBurst = (n, spread) => {
      if (snd.ac.state !== 'running') return;
      const t = snd.ac.currentTime;
      for (let i = 0; i < n; i++) snd.pop(Math.random() ** 2, t + Math.random() * spread);
    };

    const landLog = (log) => {
      const s = SLOTS[Math.min(SLOTS.length - 1, fireLogs.length)];
      fireLogs.push({ ...s, char: 0, lines: logLines() });
      added++;
      boost += 0.18;
      api.sfx.thud({ pitch: 0.62, gain: 0.8 });
      crackleBurst(14, 0.35);
      burstSparks(cx + s.dx * F, fy - F * 0.1, 26, 1.1);
      for (let i = 0; i < 4; i++) smokes.push({ x: cx + rand(-F * 0.3, F * 0.3), y: fy - F * 0.4, t: 0, life: rand(2, 3.2), r: F * rand(0.3, 0.5), vx: rand(-8, 8) });
      api.haptic(14);
      if (added >= PILE && phase === 'build') {
        phase = 'peak';
        phaseT = 0;
      }
    };

    // Log flying into the fire: a parabola, turning to its in-fire angle on landing
    const throwLog = (x, y, ang) => {
      const s = SLOTS[Math.min(SLOTS.length - 1, fireLogs.length + flying.length)];
      const p = slotPos(s, 0);
      const d = Math.hypot(p.x - x, p.y - y);
      flying.push({ x0: x, y0: y, x1: p.x, y1: p.y, a0: ang, a1: p.ang + (Math.random() < 0.5 ? 0 : Math.PI), t: 0, T: clamp(d / 900, 0.3, 0.55), h: clamp(d * 0.35, F * 0.4, F * 2), len: p.len, rad: p.rad, lines: logLines() });
      api.sfx.swish({ dur: 0.25, gain: 0.3, from: 400, to: 1000 });
    };

    const gust = (k, dx) => {
      boost += 0.32 * k;
      wind = clamp(wind + dx * 0.6, -1.2, 1.2);
      snd.whoosh(k);
      burstSparks(cx, fy - F * 0.3, Math.round(18 * k), 1.3);
      crackleBurst(Math.round(8 * k), 0.4);
      api.haptic(10);
    };

    const pokeAt = (x, y, k) => {
      burstSparks(x, y, Math.round(10 + 30 * k), 1.2);
      crackBoost = Math.min(60, crackBoost + 45 * k);
      boost += 0.04 * k;
      api.haptic(8);
    };

    const inFire = (x, y) => ((x - cx) / (F * 1.05)) ** 2 + ((y - (fy - F * 0.35)) / (F * 0.95)) ** 2 <= 1;
    const nearFire = (x, y) => Math.hypot(x - cx, (y - fy + F * 0.5) * 0.8) < F * 2.1;
    const onPile = (p) => {
      if (!pile) return false;
      for (let i = 0; i < pile; i++) {
        const q = pileLog(i);
        if (Math.hypot(p.x - q.x, p.y - q.y) < Math.max(pr * 1.5, 26)) return true;
      }
      return false;
    };

    /* ---------- Pointer ---------- */
    let gest = null;
    let stick = null; // Poker { x, y, heat }
    let stickHeat = 0;
    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (gest) return;
        touched = true;
        removeHint?.();
        removeHint = null;
        gest = { id: p.id, x0: p.x, y0: p.y, t0: e.timeStamp, x: p.x, y: p.y, t: e.timeStamp, vx: 0, vy: 0, moved: 0, lastGust: -1e9 };
        if (onPile(p)) {
          pile--;
          carried = { x: p.x, y: p.y, ang: -0.2, len: F * 1.25, rad: F * 0.11, char: 0, lines: logLines() };
          gest.kind = 'carry';
          api.sfx.tick({ pitch: 0.55, gain: 0.6 });
          api.haptic(6);
        } else {
          gest.kind = 'free';
          if (nearFire(p.x, p.y)) stick = { x: p.x, y: p.y };
        }
      },
      move(p, held, e) {
        if (!held || !gest || p.id !== gest.id) return;
        const dt = Math.max(1, e.timeStamp - gest.t) / 1000;
        const ivx = (p.x - gest.x) / dt;
        const ivy = (p.y - gest.y) / dt;
        gest.vx = lerp(gest.vx, ivx, 0.35);
        gest.vy = lerp(gest.vy, ivy, 0.35);
        gest.moved += Math.hypot(p.x - gest.x, p.y - gest.y);
        gest.x = p.x;
        gest.y = p.y;
        gest.t = e.timeStamp;
        if (gest.kind === 'carry') {
          carried.x = p.x;
          carried.y = p.y;
          carried.ang = clamp(gest.vx * 0.0006, -0.6, 0.6) - 0.15;
          return;
        }
        const sp = Math.hypot(gest.vx, gest.vy);
        if (nearFire(p.x, p.y)) {
          stick = { x: p.x, y: p.y };
          if (inFire(p.x, p.y) && sp > 150 && Math.random() < dt * 14) pokeAt(p.x, p.y, clamp(sp / 1500, 0.2, 1));
        } else {
          stick = null;
          if (Math.random() < 0.5) streaks.push({ x: p.x, y: p.y, vx: gest.vx * 0.3, vy: gest.vy * 0.3, t: 0, life: 0.5 });
        }
        // A fast upward swipe = blowing
        if (gest.vy < -700 && e.timeStamp - gest.lastGust > 380) {
          gest.lastGust = e.timeStamp;
          gust(clamp(-gest.vy / 1800, 0.5, 1.2), clamp(gest.vx / 1500, -1, 1));
        }
      },
      up(p, e) {
        if (!gest || p.id !== gest.id) return;
        const g = gest;
        gest = null;
        stick = null;
        if (g.kind === 'carry') {
          // Wherever it is dropped, it rolls into the fire
          throwLog(carried.x, carried.y, carried.ang);
          carried = null;
          return;
        }
        const quick = e.timeStamp - g.t0 < 320 && g.moved < 14;
        if (!quick) return;
        if (inFire(p.x, p.y)) pokeAt(p.x, p.y, 0.8);
        else if (pile > 0) {
          pile--;
          const q = pileLog(pile);
          throwLog(q.x, q.y, 0);
        } else gust(0.6, (p.x - cx) / v.w);
      },
    });

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Loop ---------- */
    const stopLoop = loop((dt) => {
      time += dt;
      // Fire strength
      phaseT += dt;
      let base;
      let sink = 0;
      if (phase === 'build') base = 0.22 + 0.155 * added;
      else if (phase === 'peak') {
        base = 1.02;
        if (phaseT > PEAK_HOLD) { phase = 'decline'; phaseT = 0; }
      } else if (phase === 'decline') {
        const q = smooth(clamp(phaseT / DECLINE, 0, 1));
        base = lerp(1.02, 0.1, q);
        sink = q;
        if (phaseT >= DECLINE) { phase = 'embers'; phaseT = 0; }
      } else {
        base = 0.1;
        sink = 1;
      }
      if (phase === 'embers' && !finished) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 300);
      }
      boost *= Math.exp(-dt / 1.3);
      wind *= Math.exp(-dt / 0.9);
      const target = clamp(base + boost, 0, 1.35);
      I += (target - I) * (1 - Math.exp(-dt / (target > I ? 0.45 : 1.4)));
      const flick = reducedMotion ? 0 : 0.08 * Math.sin(time * 9.1) + 0.06 * Math.sin(time * 15.7 + 1) + 0.05 * (Math.random() - 0.5);
      light = clamp(I * (0.92 + flick), 0.05, 1.3);
      for (const L of fireLogs) L.char = Math.min(1, L.char + dt * (0.015 + 0.05 * I + (phase === 'decline' ? 0.08 : 0)));
      stickHeat = stick && inFire(stick.x, stick.y) ? Math.min(1, stickHeat + dt * 0.8) : Math.max(0, stickHeat - dt * 0.15);

      // Sound
      snd.set(clamp(I, 0, 1));
      crackBoost *= Math.exp(-dt / 0.45);
      if (snd.ac.state === 'running') {
        const lam = (2.5 + 15 * I + crackBoost) * dt;
        let n = Math.floor(lam) + (Math.random() < lam % 1 ? 1 : 0);
        const now = snd.ac.currentTime;
        while (n-- > 0) snd.pop(Math.random() ** 2.4 * (0.5 + 0.5 * I), now + Math.random() * dt);
      }

      // Flame particles
      const spread = F * lerp(0.62, 0.38, sink);
      const rate = (25 + 230 * I) * dt;
      let n = Math.floor(rate) + (Math.random() < rate % 1 ? 1 : 0);
      const hScale = HF / (F * 4.2);
      while (n-- > 0 && parts.length < 340) {
        const u = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
        parts.push({
          x: cx + u * spread,
          y: fy - F * (0.05 + Math.random() * 0.15) + sink * F * 0.08,
          vx: rand(-12, 12),
          vy: -rand(60, 140) * (F / 100),
          t: 0,
          life: rand(0.4, 0.95) * (0.55 + 0.55 * Math.min(1.1, I)) * hScale,
          s: F * rand(0.2, 0.34) * (0.75 + 0.4 * Math.min(1.2, I)),
          ph: rand(0, TAU),
        });
      }
      const fl = cx - F * 1.7;
      const ft = fy - HF;
      fctx.globalCompositeOperation = 'source-over';
      fctx.clearRect(0, 0, flame.width, flame.height);
      fctx.globalCompositeOperation = 'lighter';
      // Base glow of the coal bed
      const bgw = F * 1.6 * (0.6 + 0.5 * I) * FS;
      fctx.globalAlpha = clamp(0.2 + 0.3 * light, 0, 1);
      fctx.drawImage(glowSp, (cx - fl) * FS - bgw, (fy - F * 0.15 - ft) * FS - bgw * 0.45, bgw * 2, bgw * 0.9);
      const lift = F * 2.2 * (0.6 + 0.6 * I) * hScale;
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.t += dt;
        const q = p.t / p.life;
        if (q >= 1) { parts.splice(i, 1); continue; }
        // Buoyancy pulls particles up and toward the middle into tongues of flame, plus a little turbulence and wind
        p.vy -= lift * dt;
        p.vx += (Math.sin(time * 7 + p.ph + p.y * 0.04) * F * 2.2 - (p.x - cx) * 3.2 + wind * F * 6) * dt;
        p.vx *= Math.exp(-dt * 2.5);
        p.vy *= Math.exp(-dt * 1.2);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        // Yellowish at the base, orange in the middle, red at the tail: when blended additively, the center gets bright without the whole flame turning white
        const s = p.s * (1 - q * 0.7) * FS;
        const sp = q < 0.16 ? 0 : q < 0.5 ? 1 : 2;
        fctx.globalAlpha = (q < 0.16 ? 0.17 : q < 0.5 ? 0.27 : 0.42 * (1 - q) / 0.5) * (q < 0.08 ? q / 0.08 : 1);
        fctx.drawImage(SP[sp], (p.x - fl) * FS - s / 2, (p.y - ft) * FS - s, s, s * 2);
      }
      fctx.globalAlpha = 1;

      // Sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.t += dt;
        if (s.t >= s.life) { sparks.splice(i, 1); continue; }
        s.px = s.x;
        s.py = s.y;
        s.vy -= F * 1.1 * dt;
        s.vx += (Math.random() - 0.5) * F * 8 * dt + wind * F * 3 * dt;
        s.vx *= Math.exp(-dt * 1.5);
        s.vy *= Math.exp(-dt * 1.1);
        s.x += s.vx * dt;
        s.y += s.vy * dt;
      }
      // Sparks that rise on their own
      if (Math.random() < dt * (1.5 + 6 * I)) burstSparks(cx + rand(-F * 0.3, F * 0.3), fy - F * 0.4, 1, 0.6 + I * 0.5);
      // Smoke
      if (Math.random() < dt * (2 + 3 * (phase === 'decline' || phase === 'embers' ? 1 : 0.3))) smokes.push({ x: cx + rand(-F * 0.15, F * 0.15), y: fy - F * 0.3 - HF * 0.55 * Math.min(1, I), t: 0, life: rand(2.4, 3.6), r: F * rand(0.1, 0.18), vx: rand(-6, 6) });
      while (smokes.length > 30) smokes.shift();

      /* Draw */
      v.clear();
      // Heat shimmer: the background above the flames wobbles slightly
      const hc = heat.ctx;
      hc.setTransform(1, 0, 0, 1, 0, 0);
      if (heatBox) hc.clearRect(heatBox[0], heatBox[1], heatBox[2], heatBox[3]);
      heatBox = null;
      if (!reducedMotion && I > 0.15) {
        const d = v.dpr;
        const sx0 = Math.round((cx - F * 0.9) * d);
        const sw = Math.round(F * 1.8 * d);
        const top = Math.round(Math.max(0, fy - HF * 1.05) * d);
        const bot = Math.round((fy - HF * 0.35 * (0.5 + I * 0.5)) * d);
        const amp = 1.6 * Math.min(1, I) * d;
        const sh = Math.round(3 * d);
        heatBox = [sx0 - 8, top, sw + 16, bot - top + sh];
        for (let y = top; y < bot; y += sh) {
          const fade = Math.sin(((y - top) / (bot - top)) * Math.PI);
          const off = Math.round((Math.sin(y * 0.045 + time * 7.5) + 0.6 * Math.sin(y * 0.016 - time * 4.1)) * amp * fade);
          if (off) hc.drawImage(bg.canvas, sx0, y, sw, sh, sx0 + off, y, sw, sh);
        }
      }
      // Firelight on the ground
      ctx.globalCompositeOperation = 'lighter';
      ctx.save();
      ctx.translate(cx, fy);
      ctx.scale(1, 0.42);
      const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, F * 5.2);
      pool.addColorStop(0, `rgba(255,140,60,${0.3 * light})`);
      pool.addColorStop(0.35, `rgba(220,100,40,${0.12 * light})`);
      pool.addColorStop(1, 'rgba(200,80,30,0)');
      ctx.fillStyle = pool;
      ctx.fillRect(-F * 5.2, -F * 5.2, F * 10.4, F * 10.4);
      ctx.restore();
      const sky = ctx.createRadialGradient(cx, fy - F * 1.5, 0, cx, fy - F * 1.5, F * 4.5);
      sky.addColorStop(0, `rgba(255,140,60,${0.07 * light})`);
      sky.addColorStop(1, 'rgba(255,140,60,0)');
      ctx.fillStyle = sky;
      ctx.fillRect(cx - F * 4.5, fy - F * 6, F * 9, F * 9);
      ctx.globalAlpha = clamp(light, 0, 1);
      ctx.drawImage(backL, ring.x, ring.y, ring.w, ring.h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      // Coal bed: small chunks of coal that grow redder during the ember stage
      const coalK = clamp(0.25 + sink * 0.9 + I * 0.2, 0, 1);
      for (const c of coals) {
        const x = cx + c.x * F;
        const y = fy + c.y * F;
        const r = c.r * F;
        ctx.fillStyle = '#1a1210';
        ctx.beginPath();
        ctx.ellipse(x, y, r, r * 0.6, c.a, 0, TAU);
        ctx.fill();
        const a = coalK * (0.35 + 0.65 * Math.sin(time * c.s + c.p) ** 2);
        ctx.fillStyle = `rgba(255,${80 + 60 * a | 0},30,${a * 0.85})`;
        ctx.beginPath();
        ctx.ellipse(x, y - r * 0.1, r * 0.65, r * 0.36, c.a, 0, TAU);
        ctx.fill();
      }
      // Logs in the fire
      const fk = time * 1.6;
      for (const L of fireLogs) {
        const p = slotPos(L, sink);
        drawLog({ ...L, ...p }, clamp((L.char - 0.15) * 1.4, 0, 1) * clamp(0.4 + I * 0.8 + sink * 0.6, 0, 1), fk);
      }
      // Flames
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(flame, fl, ft, flame.width / FS, flame.height / FS);
      // Ember stage: the coal bed brightens and dims like breathing
      if (sink > 0.2) {
        const a = (sink - 0.2) * (0.55 + 0.25 * Math.sin(time * 1.7));
        ctx.save();
        ctx.translate(cx, fy - F * 0.02);
        ctx.scale(1, 0.4);
        const em = ctx.createRadialGradient(0, 0, 0, 0, 0, F * 0.85);
        em.addColorStop(0, `rgba(255,120,40,${0.55 * a})`);
        em.addColorStop(0.6, `rgba(200,60,20,${0.3 * a})`);
        em.addColorStop(1, 'rgba(160,40,10,0)');
        ctx.fillStyle = em;
        ctx.fillRect(-F, -F, F * 2, F * 2);
        ctx.restore();
      }
      ctx.globalCompositeOperation = 'source-over';

      // Front row of stones
      ctx.drawImage(frontU, ring.x, ring.y, ring.w, ring.h);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp(light * 0.9, 0, 1);
      ctx.drawImage(frontL, ring.x, ring.y, ring.w, ring.h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      // Log pile (lit a little by the fire)
      drawPile();
      if (pile) {
        ctx.globalCompositeOperation = 'lighter';
        const pl = ctx.createRadialGradient(pileX + F * 0.6, pileY - pr * 2, 0, pileX + F * 0.6, pileY - pr * 2, pr * 6);
        pl.addColorStop(0, `rgba(255,130,50,${0.12 * light})`);
        pl.addColorStop(1, 'rgba(255,130,50,0)');
        ctx.fillStyle = pl;
        ctx.fillRect(pileX - pr * 5, pileY - pr * 7, pr * 12, pr * 10);
        ctx.globalCompositeOperation = 'source-over';
      }

      // Smoke
      for (let i = smokes.length - 1; i >= 0; i--) {
        const s = smokes[i];
        s.t += dt;
        const q = s.t / s.life;
        if (q >= 1) { smokes.splice(i, 1); continue; }
        s.y -= F * (0.7 + q * 0.5) * dt;
        s.x += (s.vx + wind * 30 + Math.sin(time * 0.8 + s.t * 1.7) * F * 0.12) * dt;
        const r = s.r * (1 + q * 2.6);
        ctx.globalAlpha = 0.09 * Math.sin(q * Math.PI);
        ctx.drawImage(smokeSp, s.x - r * 0.7, s.y - r * 1.3, r * 1.4, r * 2.6);
      }
      ctx.globalAlpha = 1;

      // Sparks
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (const s of sparks) {
        const q = s.t / s.life;
        const a = (1 - q) * (0.6 + 0.4 * Math.sin(s.t * 30 + s.w * 9));
        ctx.strokeStyle = `rgba(255,${200 - q * 90 | 0},${110 - q * 70 | 0},${a})`;
        ctx.lineWidth = s.w;
        ctx.beginPath();
        ctx.moveTo(s.px, s.py);
        ctx.lineTo(s.x + 0.1, s.y + 0.1);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';

      // Logs flying into the fire
      for (let i = flying.length - 1; i >= 0; i--) {
        const f = flying[i];
        f.t += dt;
        const q = Math.min(1, f.t / f.T);
        const x = lerp(f.x0, f.x1, q);
        const y = lerp(f.y0, f.y1, q) - 4 * f.h * q * (1 - q);
        const ang = lerp(f.a0, f.a1, ease.outCubic(q));
        drawLog({ x, y, ang, len: f.len, rad: f.rad, char: 0, lines: f.lines }, 0, 0);
        if (q >= 1) {
          flying.splice(i, 1);
          landLog(f);
        }
      }
      // Log held in the hand
      if (carried) {
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = '#000';
        ctx.beginPath();
        ctx.ellipse(carried.x + F * 0.1, carried.y + F * 0.45, carried.len * 0.45, carried.rad * 0.7, 0, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
        drawLog(carried, 0, 0);
      }
      // Poker: reaches in from the bottom edge of the screen
      if (stick) {
        const ox = stick.x > cx ? v.w + F * 0.2 : -F * 0.2;
        const oy = v.h + F * 0.3;
        const dx = stick.x - ox;
        const dy = stick.y - oy;
        const l = Math.hypot(dx, dy);
        const nx = -dy / l;
        const ny = dx / l;
        const w0 = F * 0.035;
        const w1 = F * 0.06;
        ctx.beginPath();
        ctx.moveTo(stick.x + nx * w0, stick.y + ny * w0);
        ctx.lineTo(ox + nx * w1, oy + ny * w1);
        ctx.lineTo(ox - nx * w1, oy - ny * w1);
        ctx.lineTo(stick.x - nx * w0, stick.y - ny * w0);
        ctx.closePath();
        const wood = ctx.createLinearGradient(stick.x + nx * w1, stick.y + ny * w1, stick.x - nx * w1, stick.y - ny * w1);
        wood.addColorStop(0, '#8a6340');
        wood.addColorStop(1, '#3e2a1a');
        ctx.fillStyle = wood;
        ctx.fill();
        // Charred tip, which glows red after poking for a while
        const tl = F * 0.35;
        ctx.strokeStyle = '#140d08';
        ctx.lineWidth = w0 * 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(stick.x, stick.y);
        ctx.lineTo(stick.x - (dx / l) * tl, stick.y - (dy / l) * tl);
        ctx.stroke();
        if (stickHeat > 0.05) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = `rgba(255,120,40,${stickHeat * 0.8})`;
          ctx.beginPath();
          ctx.arc(stick.x, stick.y, w0 * 1.3, 0, TAU);
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      // Airflow lines from blowing
      ctx.lineCap = 'round';
      for (let i = streaks.length - 1; i >= 0; i--) {
        const s = streaks[i];
        s.t += dt;
        if (s.t >= s.life) { streaks.splice(i, 1); continue; }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        ctx.strokeStyle = `rgba(236,230,214,${0.18 * (1 - s.t / s.life)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - s.vx * 0.06, s.y - s.vy * 0.06);
        ctx.stroke();
      }
      while (streaks.length > 40) streaks.shift();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      snd.stop();
      bg.destroy();
      heat.destroy();
      v.destroy();
    };
  },
};
