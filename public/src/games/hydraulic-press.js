import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, seeded, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Hydraulic press: hold to lower the plate; release to raise it. Items flatten, deform, burst, and spray out their contents. Done after pressing four items in turn.

const TOP = 76;
const KINDS = ['ball', 'jelly', 'crayons', 'balloon', 'cookies', 'egg'];
const COUNT = 4;
const V_DOWN = 1.05; // Plate descent speed with no load (U/s)
const V_UP = 0.8;
const G = 20; // Debris gravity (U/s²)

/* ---------- Custom synthesis ---------- */
let live = 0;
const AC = () => { const a = audioContext(); return a.state === 'running' ? a : null; };
const take = (sec) => { if (live >= 14) return false; live++; setTimeout(() => live--, sec * 1000 + 60); return true; };
let WN = null;
const white = (a) => {
  if (!WN || WN.sampleRate !== a.sampleRate) {
    WN = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = WN.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return WN;
};
function grain(a, t, type, f, q, peak, dur, attack = 0.0006) {
  const s = a.createBufferSource();
  s.buffer = white(a);
  const fl = a.createBiquadFilter();
  fl.type = type;
  fl.frequency.value = f;
  fl.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
  s.connect(fl).connect(g).connect(audioOut());
  s.start(t, Math.random() * 1.5);
  s.stop(t + attack + dur + 0.02);
  return fl;
}
function sweepTone(a, t, f0, f1, dur, peak, type = 'sine') {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audioOut());
  o.start(t);
  o.stop(t + dur + 0.02);
}
// Crackle grains with power-law amplitudes (many quiet, a few loud)
function crackle(a, t, n, span, lo, hi, gain) {
  for (let i = 0; i < n; i++) {
    const e = Math.min(1, 0.08 * Math.random() ** -0.9 * 0.35);
    grain(a, t + Math.random() * span, 'bandpass', rand(lo, hi), rand(1.5, 4), e * gain, rand(0.004, 0.018));
  }
}

const rgba = (c, a = 1, k = 1) => `rgba(${(c[0] * k) | 0},${(c[1] * k) | 0},${(c[2] * k) | 0},${a})`;

/* ---------- Items ---------- */
// Each item: H0/W0 (U), hardness, break point, drawing, remains
const COLORS = {
  rose: [217, 112, 106],
  amber: [230, 170, 96],
  sage: [140, 178, 128],
  sky: [118, 166, 196],
  plum: [160, 128, 182],
  red: [196, 74, 64],
  yellow: [232, 200, 92],
};

function makeItem(kind, rng) {
  const it = { kind, h: 0, vh: 0, burst: false, maxC: 0, wob: 0, vw: 0, t: 0, crack: [] };
  if (kind === 'ball') Object.assign(it, { H0: 1.45, W0: 1.45, stiff: 0.8, burstAt: 0.5, elastic: true, col: COLORS.sky, col2: COLORS.amber, res: 0.14 });
  if (kind === 'balloon') Object.assign(it, { H0: 1.5, W0: 1.85, stiff: 0.35, burstAt: 0.42, elastic: true, col: COLORS.rose, res: 0.06 });
  if (kind === 'jelly') Object.assign(it, { H0: 1.45, W0: 1.5, stiff: 0.3, burstAt: 0.5, elastic: true, res: 0.24, layers: [COLORS.rose, COLORS.amber, COLORS.sage, COLORS.sky] });
  if (kind === 'egg') Object.assign(it, { H0: 1.22, W0: 1.7, stiff: 0.6, burstAt: 0.42, elastic: false, res: 0.16 });
  if (kind === 'crayons') {
    const cols = shuffle([COLORS.rose, COLORS.amber, COLORS.sage, COLORS.sky, COLORS.plum, COLORS.red, COLORS.yellow]);
    Object.assign(it, { H0: 1.8, W0: 1.33, stiff: 0.85, burstAt: 0.44, elastic: false, res: 0.12 });
    it.sticks = cols.map((c, i) => ({ c, snap: 0.08 + (i / 6) * 0.34 + rand(-0.02, 0.02), broken: false, bow: (i % 2 ? 1 : -1) * rand(0.6, 1) }));
    it.sticks.sort(() => rng() - 0.5);
    it.tipsCrushed = false;
  }
  if (kind === 'cookies') {
    Object.assign(it, { H0: 1.25, W0: 1.42, stiff: 0.6, burstAt: 1, elastic: false, res: 0.12 });
    it.cookies = Array.from({ length: 5 }, () => ({ broken: false, h: 0.25, chips: Array.from({ length: 5 }, () => [rng(), rng()]) }));
  }
  it.h = it.H0;
  // Fix the crack shape in advance (local coordinates -1..1)
  for (let i = 0; i < 5; i++) {
    const pts = [[rand(-0.3, 0.3), i % 2 ? -1 : 1]];
    for (let k = 0; k < 4; k++) pts.push([pts[k][0] + rand(-0.25, 0.25), pts[k][1] * 0.72 + rand(-0.08, 0.08)]);
    it.crack.push(pts);
  }
  return it;
}

export default {
  id: 'hydraulic-press',
  label: 'Hydraulic press',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 42h32M10 42V8h28v34" opacity=".45"/><path d="M24 8v12"/><rect x="13" y="20" width="22" height="5" rx="1.5"/><path d="M15 42c0-6 4-9 9-9s9 3 9 9"/><path d="M11 32l-3-2M37 32l3-2" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    let U = 80;
    let cx = 0;
    let baseY = 0;
    let frame = null; // Static press frame (offscreen)
    let py = 0; // Bottom edge of the plate (U, positive upward from baseY: the gap)
    const REST = 2.3; // Gap at the plate's rest position
    let gap = REST;
    let vel = 0;
    let held = false;
    let order = shuffle(KINDS).slice(0, COUNT);
    let idx = 0;
    let item = null;
    let itemX = 0; // Horizontal offset of the item as it slides in (U)
    let parts = [];
    let puffs = [];
    let residue = []; // Remains left on the base after crushing
    let phase = 'enter';
    let phaseT = 0;
    let crushedT = 0;
    let removeHint = null;
    let doneTimer = 0;
    let shake = 0;
    let time = 0;
    const rng = seeded(Math.floor(rand(1, 1e6)));

    /* ---------- Layout ---------- */
    const X = (u) => cx + u * U;
    const Y = (u) => baseY - u * U; // u is the height above the top of the base

    const renderFrame = () => {
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * dpr);
      c.height = Math.ceil(v.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);

      const steelV = (x, w, y0, y1) => {
        const gr = g.createLinearGradient(x, 0, x + w, 0);
        gr.addColorStop(0, '#1e1f21');
        gr.addColorStop(0.22, '#6c7075');
        gr.addColorStop(0.38, '#c5c8cb');
        gr.addColorStop(0.5, '#7d8186');
        gr.addColorStop(0.85, '#35373a');
        gr.addColorStop(1, '#1a1b1c');
        g.fillStyle = gr;
        g.fillRect(x, y0, w, y1 - y0);
      };
      const paint = (x, y, w, h, r) => {
        g.beginPath();
        g.roundRect(x, y, w, h, r);
        const gr = g.createLinearGradient(0, y, 0, y + h);
        gr.addColorStop(0, '#b48a48');
        gr.addColorStop(0.08, '#9c7638');
        gr.addColorStop(0.9, '#7a5a29');
        gr.addColorStop(1, '#5c431e');
        g.fillStyle = gr;
        g.fill();
        g.strokeStyle = 'rgba(255,226,170,0.18)';
        g.lineWidth = 1;
        g.stroke();
      };

      // Shadow on the table
      g.save();
      g.filter = `blur(${U * 0.18}px)`;
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillRect(X(-2.1), Y(-0.5), U * 4.2, U * 0.22);
      g.restore();

      // Columns
      const colW = U * 0.3;
      for (const s of [-1, 1]) steelV(X(s * 1.92) - colW / 2, colW, Y(3.4), Y(0));
      // Top crossbeam and hydraulic cylinder
      steelV(X(-0.62), U * 1.24, Y(4.35), Y(3.5));
      g.beginPath();
      g.roundRect(X(-0.72), Y(4.45), U * 1.44, U * 0.16, U * 0.05);
      g.fillStyle = '#3a3b3d';
      g.fill();
      // Hydraulic hose
      g.strokeStyle = '#26272a';
      g.lineWidth = U * 0.09;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(X(0.62), Y(4.15));
      g.bezierCurveTo(X(1.3), Y(4.15), X(1.4), Y(3.9), X(1.55), Y(3.62));
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.08)';
      g.lineWidth = U * 0.025;
      g.stroke();
      paint(X(-2.2), Y(3.62), U * 4.4, U * 0.5, U * 0.06);
      // Nuts
      for (const s of [-1, 1]) {
        g.beginPath();
        g.roundRect(X(s * 1.92) - U * 0.24, Y(3.68), U * 0.48, U * 0.12, U * 0.03);
        g.fillStyle = '#4a4c4f';
        g.fill();
      }
      // Base
      paint(X(-2.2), Y(0), U * 4.4, U * 0.62, U * 0.06);
      // Steel plate on top of the base
      g.beginPath();
      g.roundRect(X(-1.75), Y(0.06), U * 3.5, U * 0.1, U * 0.02);
      const pl = g.createLinearGradient(0, Y(0.06), 0, Y(-0.04));
      pl.addColorStop(0, '#9a9ea3');
      pl.addColorStop(1, '#4b4e52');
      g.fillStyle = pl;
      g.fill();
      for (const s of [-1, 1]) {
        g.beginPath();
        g.roundRect(X(s * 1.92) - U * 0.24, Y(0.12), U * 0.48, U * 0.12, U * 0.03);
        g.fillStyle = '#4a4c4f';
        g.fill();
      }
      frame = c;
    };

    const layout = () => {
      const ins = safeInsets();
      const bottom = v.h - Math.max(22, ins.bottom + 14);
      U = Math.min((v.w - 32) / 4.5, (bottom - 14) / 5.15, 105);
      cx = v.w / 2;
      const mid = (TOP + bottom) / 2;
      baseY = Math.min(bottom - 0.68 * U, mid + 2.35 * U);
      renderFrame();
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: X(0), y: Y(item.H0 + 0.45) });
    };

    /* ---------- Sound: continuous hydraulics, creaking ---------- */
    let snd = null;
    const startSound = () => {
      if (snd) return;
      const a = audioContext();
      const out = audioOut();
      const o1 = a.createOscillator();
      o1.type = 'sawtooth';
      o1.frequency.value = 55;
      const o2 = a.createOscillator();
      o2.type = 'sawtooth';
      o2.frequency.value = 110.6;
      const g2 = a.createGain();
      g2.gain.value = 0.35;
      const lp = a.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 180;
      lp.Q.value = 1.5;
      const hum = a.createGain();
      hum.gain.value = 0;
      o1.connect(lp);
      o2.connect(g2).connect(lp);
      lp.connect(hum).connect(out);
      // Creak under pressure: noise through a narrow bandpass whose frequency slowly sweeps
      const ns = a.createBufferSource();
      ns.buffer = white(a);
      ns.loop = true;
      const bp = a.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 400;
      bp.Q.value = 28;
      const creak = a.createGain();
      creak.gain.value = 0;
      ns.connect(bp).connect(creak).connect(out);
      // Faint hiss of flowing oil
      const bp2 = a.createBiquadFilter();
      bp2.type = 'bandpass';
      bp2.frequency.value = 900;
      bp2.Q.value = 0.9;
      const flow = a.createGain();
      flow.gain.value = 0;
      ns.connect(bp2).connect(flow).connect(out);
      o1.start();
      o2.start();
      ns.start();
      snd = { a, o1, o2, lp, hum, bp, creak, flow, ns };
    };
    const stopSound = () => {
      if (!snd) return;
      const { a, o1, o2, ns, hum, creak, flow } = snd;
      const t = a.currentTime;
      [hum, creak, flow].forEach((g) => g.gain.setTargetAtTime(0, t, 0.03));
      setTimeout(() => {
        [o1, o2, ns].forEach((n) => { try { n.stop(); } catch {} });
      }, 250);
      snd = null;
    };

    const bang = (kind) => {
      const a = AC();
      api.haptic(kind === 'balloon' ? [30, 20, 15] : 26);
      if (!a || !take(0.5)) return;
      const t = a.currentTime;
      // Broadband pulse + 120→40Hz thump
      grain(a, t, 'lowpass', kind === 'jelly' ? 1800 : 9000, 0.7, kind === 'jelly' ? 0.5 : 0.95, kind === 'balloon' ? 0.05 : 0.035, 0.001);
      grain(a, t, 'highpass', 2500, 0.7, kind === 'balloon' ? 0.6 : 0.3, 0.012, 0.0005);
      sweepTone(a, t, 120, 40, 0.32, 0.85);
      if (kind === 'jelly' || kind === 'egg') {
        // Wet squeezing sound: bandpass sweeping down
        const s = a.createBufferSource();
        s.buffer = white(a);
        const f = a.createBiquadFilter();
        f.type = 'bandpass';
        f.Q.value = 3;
        f.frequency.setValueAtTime(1400, t);
        f.frequency.exponentialRampToValueAtTime(260, t + 0.3);
        const g = a.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.45, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
        s.connect(f).connect(g).connect(audioOut());
        s.start(t, Math.random());
        s.stop(t + 0.4);
      }
      if (kind === 'egg' || kind === 'cookies') crackle(a, t, 14, 0.12, 1800, 5200, 0.6);
      if (kind === 'ball') crackle(a, t, 5, 0.04, 900, 2500, 0.4);
    };
    const snap = (gain = 1) => {
      api.haptic(14);
      const a = AC();
      if (!a || !take(0.2)) return;
      const t = a.currentTime;
      crackle(a, t, 9, 0.04, 1600, 4400, 0.9 * gain);
      grain(a, t, 'highpass', 4500, 0.7, 0.3 * gain, 0.012);
      sweepTone(a, t, 170, 60, 0.09, 0.35 * gain);
    };
    const crunch = (gain = 1, n = 18) => {
      api.haptic(12);
      const a = AC();
      if (!a || !take(0.25)) return;
      const t = a.currentTime;
      crackle(a, t, n, 0.16, 1500, 5600, 0.8 * gain);
      sweepTone(a, t, 140, 55, 0.12, 0.3 * gain);
    };
    const thud = (gain = 0.6) => {
      const a = AC();
      if (!a || !take(0.3)) return;
      const t = a.currentTime;
      sweepTone(a, t, 90, 38, 0.25, gain);
      grain(a, t, 'lowpass', 400, 0.7, gain * 0.4, 0.05);
    };

    /* ---------- Debris ---------- */
    const spawn = (n, f) => {
      if (reducedMotion) n = Math.ceil(n * 0.6);
      for (let i = 0; i < n; i++) parts.push(f(i));
    };
    const burstItem = () => {
      const it = item;
      it.burst = true;
      const k = it.kind;
      const w = width(it, it.h) / 2;
      const hy = it.h / 2;
      bang(k);
      shake = reducedMotion ? 0 : 1;
      if (!reducedMotion) puffs.push({ x: 0, y: hy, t: 0, r: w });
      const side = () => (Math.random() < 0.5 ? -1 : 1);
      if (k === 'ball') {
        spawn(18, () => {
          const s = side();
          return { kind: 'shard', x: s * w * rand(0.5, 1), y: hy + rand(-0.3, 0.3) * hy, vx: s * rand(2, 5.5), vy: rand(-1, 5), w: rand(0.12, 0.3), h: rand(0.06, 0.14), rot: rand(0, 6), vr: rand(-14, 14), c: Math.random() < 0.6 ? it.col : it.col2 };
        });
        // Colored beads burst out of the ball
        const beads = [COLORS.rose, COLORS.amber, COLORS.sage, COLORS.sky, COLORS.plum, COLORS.yellow];
        spawn(40, (i) => {
          const s = side();
          return { kind: 'bead', x: s * w * rand(0, 0.7), y: hy * rand(0.4, 1.4), vx: s * rand(1, 5), vy: rand(1, 6), w: rand(0.09, 0.13), h: 0, rot: 0, vr: 0, c: beads[i % beads.length] };
        });
        residue.push({ kind: 'skin', c: it.col, c2: it.col2, w: it.W0 * 1.1, h0: 0.2 });
      } else if (k === 'balloon') {
        spawn(10, () => {
          const s = side();
          return { kind: 'shred', x: s * w * rand(0.2, 0.9), y: hy + rand(-0.4, 0.4) * hy, vx: s * rand(2, 5), vy: rand(1, 6), w: rand(0.25, 0.5), h: rand(0.06, 0.1), rot: rand(0, 6), vr: rand(-18, 18), c: it.col };
        });
        // Colored confetti from the balloon
        const cf = [COLORS.amber, COLORS.sage, COLORS.sky, COLORS.plum, [240, 232, 214], COLORS.yellow];
        spawn(46, (i) => ({ kind: 'confetti', x: rand(-w, w), y: hy * rand(0.3, 1.6), vx: rand(-5, 5), vy: rand(2, 8), w: rand(0.07, 0.11), h: rand(0.045, 0.07), rot: rand(0, 6), vr: rand(-12, 12), c: cf[i % cf.length], ph: rand(0, 6) }));
        residue.push({ kind: 'skin', c: it.col, c2: it.col, w: 1.1, h0: 0.1 });
      } else if (k === 'jelly') {
        spawn(16, (i) => {
          const s = side();
          const c = it.layers[i % 4];
          return { kind: 'chunk', x: s * w * rand(0.5, 1), y: hy * rand(0.3, 1.5), vx: s * rand(2.5, 7), vy: rand(0, 4), w: rand(0.16, 0.3), h: rand(0.14, 0.26), rot: rand(0, 6), vr: rand(-8, 8), c, glassy: true };
        });
        residue.push({ kind: 'layers', layers: it.layers, w: it.W0 * 1.25, h0: 0.45 });
      } else if (k === 'egg') {
        spawn(10, () => {
          const s = side();
          return { kind: 'chunk', x: s * w * rand(0.4, 1), y: hy * rand(0.5, 1.4), vx: s * rand(2, 6), vy: rand(0, 4), w: rand(0.16, 0.3), h: rand(0.1, 0.2), rot: rand(0, 6), vr: rand(-10, 10), c: [244, 238, 226] };
        });
        spawn(22, () => {
          const s = side();
          return { kind: 'crumb', x: s * w * rand(0, 0.6), y: hy * rand(0.6, 1.4), vx: s * rand(1, 4), vy: rand(1, 5), w: rand(0.04, 0.08), h: 0, rot: 0, vr: 0, c: [238, 186, 60] };
        });
        residue.push({ kind: 'egg', w: it.W0 * 1.05, h0: 0.36 });
      } else if (k === 'crayons') {
        residue.push({ kind: 'wax', cols: it.sticks.map((s) => s.c), w: 1.4, h0: 0.22 });
      } else if (k === 'cookies') {
        residue.push({ kind: 'crumbs', w: it.W0 * 1.15, h0: 0.32 });
      }
    };

    // Item width at height h (U)
    const width = (it, h) => {
      const c = clamp(1 - h / it.H0, 0, 1);
      if (it.kind === 'balloon') return it.W0 * (1 + 1.25 * c + 1.1 * c * c);
      if (it.kind === 'jelly') return it.W0 * (1 + 0.9 * c + 0.4 * c * c);
      if (it.kind === 'ball') return it.W0 * (1 + 0.85 * c + 0.5 * c * c);
      if (it.kind === 'egg') return it.W0 * (1 + 0.5 * c);
      return it.W0;
    };

    /* ---------- Rounds ---------- */
    const nextItem = () => {
      item = makeItem(order[idx], rng);
      itemX = -3.4;
      phase = 'enter';
      phaseT = 0;
    };

    /* ---------- Pointer ---------- */
    const offPointer = onPointer(v.canvas, {
      down() {
        held = true;
        pressUntil = time + 0.2; // A single tap also counts as a short hold
        removeHint?.();
        removeHint = null;
        startSound();
      },
      up() {
        held = false;
      },
    });

    /* ---------- Physics update ---------- */
    const itemTop = (it) => {
      if (it.burst) return residueTop();
      if (it.kind === 'cookies') return it.cookies.reduce((s, c) => s + c.h, 0);
      return it.h;
    };
    const residueTop = () => {
      let m = 0;
      for (const r of residue) m = Math.max(m, r.h ?? r.h0);
      return m;
    };
    const floorGap = () => Math.max(0.05, item.res);

    let creakLv = 0;
    let releasedAt = -1;
    let pressUntil = -1;
    let lastSnap = 0;

    const update = (dt) => {
      time += dt;
      phaseT += dt;
      const it = item;
      let load = 0;

      if (phase === 'enter') {
        itemX = lerp(-3.4, 0, 1 - (1 - Math.min(1, phaseT / 0.55)) ** 3);
        gap = Math.min(REST, gap + 2.1 * dt);
        if (phaseT >= 0.55) {
          itemX = 0;
          phase = 'press';
          phaseT = 0;
          thud(0.35);
          it.vw = 2.5;
          if (idx === 0) showHint();
        }
      }

      if (phase === 'press') {
        const top = itemTop(it);
        let contact = gap <= top + 0.002;
        let c = 0;
        if (!it.burst && contact) {
          c = 1 - gap / it.H0;
          load = clamp(c / it.burstAt, 0, 1);
        }
        // After release, the hydraulic valve pauses, then the plate slowly rises, so repeated taps press down bit by bit
        const on = held || time < pressUntil;
        if (on) releasedAt = time;
        const target = on ? (it.burst ? V_DOWN * 3 : V_DOWN * (1 - 0.86 * it.stiff * load)) : time - releasedAt < 0.3 ? 0 : -V_UP;
        vel = lerp(vel, target, 1 - Math.exp(-dt * (on ? 9 : 6)));
        gap -= vel * dt;
        gap = clamp(gap, floorGap(), REST);
        if (gap >= REST) vel = Math.min(vel, 0);
        // Check for contact only after the plate moves
        contact = gap <= top + 0.002;
        if (!it.burst && contact) c = 1 - gap / it.H0;

        // Item under pressure
        if (!it.burst) {
          if (it.kind === 'cookies') {
            const stack = it.cookies.reduce((s, q) => s + q.h, 0);
            if (gap < stack - 0.03) {
              const intact = it.cookies.filter((q) => !q.broken);
              const q = intact[Math.floor(Math.random() * intact.length)];
              q.broken = true;
              q.h = 0.075;
              q.t = 0;
              crunch(0.7 + 0.1 * intact.length);
              const yy = it.cookies.indexOf(q);
              let base = 0;
              for (let i = 0; i < yy; i++) base += it.cookies[i].h;
              spawn(26, () => {
                const s = Math.random() < 0.5 ? -1 : 1;
                return { kind: 'crumb', x: s * rand(0.3, 0.7), y: base + 0.1, vx: s * rand(0.8, 3.5), vy: rand(0, 4), w: rand(0.03, 0.075), h: 0, rot: 0, vr: 0, c: Math.random() < 0.8 ? [196, 140, 72] : [90, 52, 26] };
              });
              if (intact.length === 1) {
                it.burst = true;
                residue.push({ kind: 'crumbs', w: it.W0 * 1.1, h0: 5 * 0.075 });
              }
            }
            it.h = Math.min(stack, gap);
            if (!it.burst) load = clamp(1 - (gap - (stack - 0.03)) / 0.03, 0, 1) * 0.7;
          } else if (contact) {
            it.h = gap;
            it.vh = 0;
            it.maxC = Math.max(it.maxC, c);
            if (it.kind === 'crayons') {
              if (!it.tipsCrushed && c > 0.03) {
                it.tipsCrushed = true;
                crunch(0.4, 10);
                spawn(14, (i) => {
                  const s = Math.random() < 0.5 ? -1 : 1;
                  return { kind: 'crumb', x: rand(-0.6, 0.6), y: gap - 0.05, vx: s * rand(0.5, 2.5), vy: rand(0, 2), w: rand(0.04, 0.08), h: 0, rot: 0, vr: 0, c: it.sticks[i % 7].c };
                });
              }
              for (let i = 0; i < it.sticks.length; i++) {
                const s = it.sticks[i];
                if (s.broken || c < s.snap) continue;
                s.broken = true;
                snap(0.8);
                lastSnap = time;
                const x = -it.W0 / 2 + (i + 0.5) * (it.W0 / 7);
                const dir = s.bow > 0 ? 1 : -1;
                const len = gap;
                for (let k = 0; k < 2; k++) {
                  parts.push({ kind: 'stick', x: x + dir * 0.1, y: len * (k ? 0.72 : 0.3), vx: dir * rand(1.5, 4.5), vy: rand(1, 4), w: len * rand(0.32, 0.45), h: it.W0 / 7, rot: Math.PI / 2 + rand(-0.3, 0.3), vr: dir * rand(4, 10), c: s.c });
                }
              }
              if (it.sticks.every((s) => s.broken)) {
                it.burst = true;
                residue.push({ kind: 'wax', cols: it.sticks.map((s) => s.c), w: 1.5, h0: 0.24 });
                thud(0.5);
              }
            } else if (c >= it.burstAt) {
              burstItem();
            } else if (it.kind === 'egg' && c > 0.18 && Math.random() < dt * 30 * load) {
              const a = AC();
              if (a && take(0.05)) crackle(a, a.currentTime, 2, 0.02, 2000, 5000, 0.5 * load);
            }
          } else {
            // Rebound: spring
            const rest = it.elastic ? it.H0 : it.H0 * (1 - it.maxC * 0.5);
            it.vh += ((rest - it.h) * 160 - it.vh * (it.kind === 'jelly' ? 5 : 11)) * dt;
            it.h += it.vh * dt;
            if (it.h > gap) {
              // The plate is still rising; the item swells back with it but can't move faster than the plate
              it.h = gap;
              it.vh = Math.min(it.vh, Math.max(0, -vel));
            }
          }
        }
        // Side wobble for the jelly and the balloon
        it.vw += (-it.wob * 220 - it.vw * 7) * dt;
        it.wob += it.vw * dt;
        if (contact && on && !it.burst) it.vw += rand(-0.6, 0.6) * load;

        // Remains get flattened
        for (const r of residue) r.h = Math.min(r.h0, gap);

        if (it.burst && gap <= floorGap() + 0.003) {
          crushedT += dt;
          if (crushedT === dt) {
            thud(0.7);
            api.haptic(18);
          }
          if (crushedT > 0.35) {
            phase = 'lift';
            phaseT = 0;
            crushedT = 0;
            idx++;
            if (idx >= COUNT) {
              doneTimer = setTimeout(() => api.done(), 380);
              phase = 'end';
            }
          }
        } else crushedT = 0;
      }

      if (phase === 'lift' || phase === 'end') {
        vel = lerp(vel, -2.1, 1 - Math.exp(-dt * 6));
        gap = Math.min(REST, gap - vel * dt);
        for (const r of residue) r.h = Math.min(r.h0 * 0.6, r.h ?? r.h0);
        if (phase === 'lift' && phaseT > 0.85) {
          // Lift the plate and let the result show for a moment, then push the remains off to the right
          const k = (phaseT - 0.85) / 0.45;
          sweepX = 4.6 * k * k;
          if (k >= 1) {
            sweepX = 0;
            residue = [];
            parts = [];
            nextItem();
          }
        }
      }

      // Debris
      const plateHW = 1.78;
      for (const p of parts) {
        if (p.rest) continue;
        if (p.kind === 'confetti') {
          // Confetti: high air drag, drifts side to side
          p.vx *= Math.exp(-2.2 * dt);
          p.vy = Math.max(p.vy - G * 0.35 * dt, -1.1);
          p.x += Math.sin(time * 5 + p.ph) * 0.4 * dt;
        } else p.vy -= G * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const onBase = Math.abs(p.x) < 2.15;
        const floor = onBase ? 0 : -0.62;
        const r = p.kind === 'crumb' || p.kind === 'bead' ? p.w / 2 : Math.min(p.w, p.h) / 2;
        if (Math.abs(p.x) < plateHW && p.y + r > gap && onBase) {
          p.y = gap - r;
          if (p.vy > 0) p.vy = -p.vy * 0.3;
        }
        if (p.y - r <= floor) {
          p.y = floor + r;
          if (p.vy < -2) {
            p.vy *= -0.25;
            p.vx *= 0.6;
            p.vr *= 0.5;
          } else {
            p.vy = 0;
            p.vx *= Math.pow(0.02, dt);
            p.vr *= Math.pow(0.02, dt);
            if (Math.abs(p.vx) < 0.05) p.rest = true;
          }
        }
        if (Math.abs(p.x) > 12) p.rest = true;
      }
      // Debris under the plate gets flattened
      for (const p of parts) {
        if (Math.abs(p.x) < plateHW && Math.abs(p.x) < 2.15) {
          const r = p.kind === 'crumb' || p.kind === 'bead' ? p.w / 2 : Math.min(p.w, p.h) / 2;
          if (gap < p.y + r) {
            p.sq = clamp(gap / (2 * r), 0.2, 1);
            p.y = Math.min(p.y, gap * 0.5);
            p.rest = true;
          }
        }
      }
      for (const f of puffs) f.t += dt;
      puffs = puffs.filter((f) => f.t < 0.6);
      shake = Math.max(0, shake - dt * 4);

      // Continuous sound
      if (snd) {
        const t = snd.a.currentTime;
        const moving = clamp(Math.abs(vel) / V_DOWN, 0, 1);
        const lv = phase === 'press' ? load : 0;
        creakLv = lerp(creakLv, lv, 0.2);
        snd.hum.gain.setTargetAtTime(0.03 + 0.15 * moving + 0.08 * lv, t, 0.05);
        snd.o1.frequency.setTargetAtTime(55 + 14 * lv, t, 0.08);
        snd.o2.frequency.setTargetAtTime(110.6 + 29 * lv, t, 0.08);
        snd.lp.frequency.setTargetAtTime(170 + 260 * lv + 80 * moving, t, 0.08);
        snd.creak.gain.setTargetAtTime((item && (item.kind === 'jelly' || item.kind === 'balloon') ? 4 : 9) * creakLv ** 1.4, t, 0.06);
        snd.bp.frequency.setTargetAtTime(240 + 420 * creakLv + 50 * Math.sin(time * 1.3) + 25 * Math.sin(time * 3.7), t, 0.1);
        snd.flow.gain.setTargetAtTime(0.04 * moving, t, 0.05);
      }
    };
    let sweepX = 0;

    /* ---------- Drawing ---------- */
    const crackPath = (it, sx, sy, ox, oy) => {
      ctx.beginPath();
      for (const pts of it.crack) {
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(ox + x * sx, oy + y * sy) : ctx.moveTo(ox + x * sx, oy + y * sy)));
      }
    };

    const drawItem = (it, ox) => {
      const h = it.h;
      const hp = h * U;
      const w = (width(it, h) + it.wob * 0.12) * U;
      const x0 = X(ox) - w / 2;
      const y0 = Y(h);
      const c = clamp(1 - h / it.H0, 0, 1);
      ctx.save();
      // Shadow at the bottom
      ctx.beginPath();
      ctx.ellipse(X(ox), Y(0) - 1, w * 0.52, U * 0.06, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fill();

      if (it.kind === 'ball' || it.kind === 'balloon' || it.kind === 'egg') {
        // Rounded rectangle with elliptical corners: an ellipse when unpressed; the top and bottom contact faces flatten the more it is pressed
        const r = clamp((w / 2) * (1 - 1.15 * c), Math.min(hp / 2, w / 2) * 0.75, w / 2);
        ctx.beginPath();
        ctx.roundRect(x0, y0, w, hp, [{ x: r, y: hp / 2 }]);
        ctx.save();
        ctx.clip();
        if (it.kind === 'ball') {
          const gr = ctx.createLinearGradient(0, y0, 0, y0 + hp);
          gr.addColorStop(0, rgba(it.col, 1, 1.12));
          gr.addColorStop(1, rgba(it.col, 1, 0.72));
          ctx.fillStyle = gr;
          ctx.fillRect(x0, y0, w, hp);
          // Colored stripe around the equator
          const sh = hp * 0.22;
          ctx.fillStyle = rgba(it.col2);
          ctx.beginPath();
          ctx.moveTo(x0, y0 + hp / 2 - sh / 2);
          ctx.quadraticCurveTo(x0 + w / 2, y0 + hp / 2 - sh * 0.9, x0 + w, y0 + hp / 2 - sh / 2);
          ctx.lineTo(x0 + w, y0 + hp / 2 + sh / 2);
          ctx.quadraticCurveTo(x0 + w / 2, y0 + hp / 2 + sh * 0.1, x0, y0 + hp / 2 + sh / 2);
          ctx.fill();
        } else if (it.kind === 'balloon') {
          const thin = c * 0.5;
          const gr = ctx.createRadialGradient(x0 + w * 0.35, y0 + hp * 0.3, 0, x0 + w / 2, y0 + hp / 2, w * 0.6);
          gr.addColorStop(0, rgba(it.col, 0.8, 1.25 + thin));
          gr.addColorStop(0.6, rgba(it.col, 0.88, 1));
          gr.addColorStop(1, rgba(it.col, 0.95, 0.6));
          ctx.fillStyle = gr;
          ctx.fillRect(x0, y0, w, hp);
        } else {
          const gr = ctx.createRadialGradient(x0 + w * 0.38, y0 + hp * 0.35, 0, x0 + w / 2, y0 + hp / 2, w * 0.62);
          gr.addColorStop(0, '#fffdf7');
          gr.addColorStop(0.65, '#efe8d8');
          gr.addColorStop(1, '#c8bca4');
          ctx.fillStyle = gr;
          ctx.fillRect(x0, y0, w, hp);
          // Yolk shows through the crack
          if (it.maxC > 0.2) {
            const k = clamp((it.maxC - 0.2) / 0.22, 0, 1);
            ctx.strokeStyle = `rgba(150,120,70,${0.6 * k})`;
            ctx.lineWidth = 1.4;
            crackPath(it, w * 0.42, hp * 0.5, x0 + w / 2, y0 + hp / 2);
            ctx.stroke();
            const yg = ctx.createRadialGradient(x0 + w / 2, y0 + hp / 2, 0, x0 + w / 2, y0 + hp / 2, hp * 0.45);
            yg.addColorStop(0, `rgba(240,184,60,${0.35 * k})`);
            yg.addColorStop(1, 'rgba(240,184,60,0)');
            ctx.fillStyle = yg;
            ctx.fillRect(x0, y0, w, hp);
          }
        }
        // Lighting
        const sh = ctx.createRadialGradient(x0 + w * 0.32, y0 + hp * 0.28, 0, x0 + w * 0.5, y0 + hp * 0.5, Math.max(w, hp) * 0.7);
        sh.addColorStop(0, 'rgba(255,255,255,0.3)');
        sh.addColorStop(0.4, 'rgba(255,255,255,0)');
        sh.addColorStop(1, 'rgba(0,0,0,0.35)');
        ctx.fillStyle = sh;
        ctx.fillRect(x0, y0, w, hp);
        ctx.restore();
        ctx.beginPath();
        ctx.ellipse(x0 + w * 0.3, y0 + hp * 0.26, w * 0.12, hp * 0.07, -0.5, 0, Math.PI * 2);
        ctx.fillStyle = it.kind === 'balloon' ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.45)';
        ctx.fill();
        // Dark line where the plate touches
        if (c > 0.02) {
          ctx.fillStyle = 'rgba(0,0,0,0.25)';
          ctx.fillRect(x0 + r * 0.6, y0, w - r * 1.2, 1.5);
        }
        if (it.kind === 'balloon') {
          // The knot
          const kx = x0 + w;
          const ky = y0 + hp / 2;
          ctx.beginPath();
          ctx.moveTo(kx - 2, ky - U * 0.06);
          ctx.lineTo(kx + U * 0.14, ky - U * 0.09);
          ctx.lineTo(kx + U * 0.14, ky + U * 0.09);
          ctx.lineTo(kx - 2, ky + U * 0.06);
          ctx.fillStyle = rgba(it.col, 1, 0.75);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(kx + U * 0.14, ky);
          ctx.quadraticCurveTo(kx + U * 0.35, ky + U * 0.1, kx + U * 0.3, Y(0));
          ctx.strokeStyle = 'rgba(230,220,200,0.6)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      } else if (it.kind === 'jelly') {
        // Domed tower of four clear jelly layers
        const topW = w * 0.7;
        const wb = it.wob * U * 0.08;
        ctx.beginPath();
        ctx.moveTo(x0, Y(0));
        ctx.bezierCurveTo(x0 - wb, y0 + hp * 0.6, X(ox) - topW / 2 - wb * 0.5, y0 + hp * 0.3, X(ox) - topW / 2, y0 + Math.min(hp * 0.2, U * 0.3));
        ctx.quadraticCurveTo(X(ox) - topW / 2, y0, X(ox) - topW / 2 + U * 0.3, y0);
        ctx.lineTo(X(ox) + topW / 2 - U * 0.3, y0);
        ctx.quadraticCurveTo(X(ox) + topW / 2, y0, X(ox) + topW / 2, y0 + Math.min(hp * 0.2, U * 0.3));
        ctx.bezierCurveTo(X(ox) + topW / 2 + wb * 0.5, y0 + hp * 0.3, x0 + w + wb, y0 + hp * 0.6, x0 + w, Y(0));
        ctx.closePath();
        ctx.save();
        ctx.clip();
        it.layers.forEach((col, i) => {
          const ya = y0 + (hp * i) / 4;
          const gr = ctx.createLinearGradient(x0, 0, x0 + w, 0);
          gr.addColorStop(0, rgba(col, 0.88, 0.7));
          gr.addColorStop(0.35, rgba(col, 0.82, 1.15));
          gr.addColorStop(1, rgba(col, 0.9, 0.62));
          ctx.fillStyle = gr;
          ctx.fillRect(x0 - U, ya, w + 2 * U, hp / 4 + 1);
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(x0 - U, ya, w + 2 * U, 1.2);
        });
        if (it.maxC > 0.3) {
          ctx.strokeStyle = `rgba(255,255,255,${0.5 * clamp((it.maxC - 0.3) / 0.15, 0, 1)})`;
          ctx.lineWidth = 1.2;
          crackPath(it, w * 0.4, hp * 0.5, X(ox), y0 + hp / 2);
          ctx.stroke();
        }
        const hl = ctx.createLinearGradient(x0, 0, x0 + w * 0.5, 0);
        hl.addColorStop(0, 'rgba(255,255,255,0)');
        hl.addColorStop(0.5, 'rgba(255,255,255,0.22)');
        hl.addColorStop(0.62, 'rgba(255,255,255,0)');
        ctx.fillStyle = hl;
        ctx.fillRect(x0, y0, w, hp);
        ctx.restore();
      } else if (it.kind === 'crayons') {
        const n = it.sticks.length;
        const sw = (it.W0 / n) * U;
        it.sticks.forEach((s, i) => {
          if (s.broken) return;
          const bx = X(ox) - (it.W0 * U) / 2 + (i + 0.5) * sw;
          const bow = s.bow * c * U * 0.55;
          const L = hp;
          const seg = 10;
          const pts = [];
          for (let k = 0; k <= seg; k++) {
            const t = k / seg;
            pts.push([bx + bow * 4 * t * (1 - t), Y(0) - L * t]);
          }
          const tipK = it.tipsCrushed ? 0 : 0.12;
          const body = (t0, t1, col) => {
            ctx.beginPath();
            for (let k = 0; k <= seg; k++) {
              const t = lerp(t0, t1, k / seg);
              const x = bx + bow * 4 * t * (1 - t);
              ctx.lineTo(x - sw * 0.44, Y(0) - L * t);
            }
            for (let k = seg; k >= 0; k--) {
              const t = lerp(t0, t1, k / seg);
              const x = bx + bow * 4 * t * (1 - t);
              ctx.lineTo(x + sw * 0.44, Y(0) - L * t);
            }
            ctx.closePath();
            ctx.fillStyle = col;
            ctx.fill();
          };
          body(0, 1 - tipK, rgba(s.c));
          body(0.12, 0.82 - tipK, rgba(s.c, 1, 1.18));
          // Two thin lines on the paper roll
          ctx.fillStyle = rgba(s.c, 0.9, 0.55);
          for (const t of [0.2, 0.74 - tipK]) {
            const x = bx + bow * 4 * t * (1 - t);
            ctx.fillRect(x - sw * 0.44, Y(0) - L * t, sw * 0.88, 1.5);
          }
          if (!it.tipsCrushed) {
            const t = 1 - tipK;
            const x = bx + bow * 4 * t * (1 - t);
            ctx.beginPath();
            ctx.moveTo(x - sw * 0.44, Y(0) - L * t);
            ctx.lineTo(x - sw * 0.12, Y(0) - L);
            ctx.lineTo(x + sw * 0.12, Y(0) - L);
            ctx.lineTo(x + sw * 0.44, Y(0) - L * t);
            ctx.fillStyle = rgba(s.c, 1, 0.9);
            ctx.fill();
          }
          // Highlight on the cylinder
          const gr = ctx.createLinearGradient(bx - sw / 2, 0, bx + sw / 2, 0);
          gr.addColorStop(0, 'rgba(0,0,0,0.3)');
          gr.addColorStop(0.35, 'rgba(255,255,255,0.22)');
          gr.addColorStop(1, 'rgba(0,0,0,0.35)');
          ctx.fillStyle = gr;
          ctx.save();
          ctx.translate(bow * 0.5, 0);
          ctx.fillRect(bx - sw * 0.44, Y(0) - L, sw * 0.88, L);
          ctx.restore();
        });
      } else if (it.kind === 'cookies') {
        let y = 0;
        it.cookies.forEach((q) => {
          const ch = q.h * U;
          const yb = Y(y);
          if (!q.broken) {
            const cw = it.W0 * U * (1 + (gap < it.cookies.reduce((s, z) => s + z.h, 0) ? 0.02 : 0));
            ctx.beginPath();
            ctx.roundRect(X(ox) - cw / 2, yb - ch, cw, ch, ch * 0.45);
            const gr = ctx.createLinearGradient(0, yb - ch, 0, yb);
            gr.addColorStop(0, '#e2b06a');
            gr.addColorStop(0.5, '#c98d47');
            gr.addColorStop(1, '#8e5c2c');
            ctx.fillStyle = gr;
            ctx.fill();
            ctx.fillStyle = 'rgba(70,40,20,0.85)';
            for (const [a, b] of q.chips) {
              ctx.beginPath();
              ctx.ellipse(X(ox) + (a - 0.5) * cw * 0.85, yb - ch * (0.3 + b * 0.4), ch * 0.16, ch * 0.12, 0, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.fillStyle = 'rgba(255,236,200,0.25)';
            ctx.fillRect(X(ox) - cw * 0.4, yb - ch + 1, cw * 0.8, 1.5);
          } else {
            // The broken piece: a row of fragments of different sizes
            const cw = it.W0 * U * 1.1;
            for (let k = 0; k < 11; k++) {
              const r = ch * (0.55 + 0.35 * Math.abs(Math.sin(k * 2.7 + q.chips[0][0] * 9)));
              ctx.beginPath();
              ctx.ellipse(X(ox) - cw / 2 + ((k + 0.5) / 11) * cw, yb - r * 0.8, r * 1.3, r * 0.8, 0, 0, Math.PI * 2);
              ctx.fillStyle = k % 3 ? '#c48a4a' : '#a8743c';
              ctx.fill();
            }
          }
          y += q.h;
        });
      }
      ctx.restore();
    };

    const drawResidue = (ox) => {
      for (const r of residue) {
        const h = (r.h ?? r.h0) * U;
        const k = Math.sqrt(r.h0 / Math.max(0.02, r.h ?? r.h0));
        const w = r.w * U * Math.min(2.2, k);
        const x0 = X(ox) - w / 2;
        const yb = Y(0);
        ctx.beginPath();
        ctx.moveTo(x0, yb);
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const e = Math.sin(t * Math.PI) ** 0.4;
          ctx.lineTo(x0 + t * w, yb - h * e * (0.85 + 0.15 * Math.sin(i * 3.1)));
        }
        ctx.closePath();
        ctx.save();
        ctx.clip();
        if (r.kind === 'layers') {
          r.layers.forEach((c, i) => {
            ctx.fillStyle = rgba(c, 0.9);
            ctx.fillRect(x0, yb - h + (h * i) / 4, w, h / 4 + 1);
          });
        } else if (r.kind === 'egg') {
          ctx.fillStyle = '#eee6d4';
          ctx.fillRect(x0, yb - h, w, h);
          const yg = ctx.createRadialGradient(X(ox), yb - h / 2, 0, X(ox), yb - h / 2, w * 0.3);
          yg.addColorStop(0, 'rgba(240,186,60,1)');
          yg.addColorStop(0.7, 'rgba(232,176,58,0.9)');
          yg.addColorStop(1, 'rgba(232,176,58,0)');
          ctx.fillStyle = yg;
          ctx.fillRect(x0, yb - h, w, h);
        } else if (r.kind === 'wax') {
          r.cols.forEach((c, i) => {
            ctx.fillStyle = rgba(c);
            ctx.fillRect(x0 + (i / r.cols.length) * w - 1, yb - h, w / r.cols.length + 2, h);
          });
        } else if (r.kind === 'crumbs') {
          ctx.fillStyle = '#b37c40';
          ctx.fillRect(x0, yb - h, w, h);
          ctx.fillStyle = 'rgba(70,40,20,0.6)';
          for (let i = 0; i < 14; i++) ctx.fillRect(x0 + ((i * 37) % 100) / 100 * w, yb - h * (0.3 + ((i * 13) % 5) / 8), 3, 2);
        } else {
          ctx.fillStyle = rgba(r.c, 1, 0.9);
          ctx.fillRect(x0, yb - h, w, h);
          ctx.fillStyle = rgba(r.c2, 1);
          ctx.fillRect(x0 + w * 0.3, yb - h, w * 0.25, h);
        }
        const gr = ctx.createLinearGradient(0, yb - h, 0, yb);
        gr.addColorStop(0, 'rgba(255,255,255,0.2)');
        gr.addColorStop(1, 'rgba(0,0,0,0.3)');
        ctx.fillStyle = gr;
        ctx.fillRect(x0, yb - h, w, h);
        ctx.restore();
      }
    };

    const drawParts = (ox) => {
      for (const p of parts) {
        const x = X(p.x + ox);
        const y = Y(p.y);
        if (x < -60 || x > v.w + 60) continue;
        const sq = p.sq ?? 1;
        ctx.save();
        ctx.translate(x, y);
        if (p.kind === 'crumb' || p.kind === 'bead') {
          ctx.scale(1 / Math.sqrt(sq), sq);
          ctx.beginPath();
          ctx.arc(0, 0, (p.w * U) / 2, 0, Math.PI * 2);
          ctx.fillStyle = rgba(p.c);
          ctx.fill();
          if (p.kind === 'bead') {
            ctx.beginPath();
            ctx.arc(-p.w * U * 0.15, -p.w * U * 0.15, p.w * U * 0.14, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255,255,255,0.7)';
            ctx.fill();
          }
        } else if (p.kind === 'confetti') {
          ctx.rotate(p.rot);
          ctx.scale(Math.cos(p.rot * 1.7 + p.ph), 1);
          ctx.fillStyle = rgba(p.c);
          ctx.fillRect((-p.w * U) / 2, (-p.h * U) / 2, p.w * U, p.h * U);
        } else {
          ctx.scale(1 / Math.sqrt(sq), sq);
          ctx.rotate(p.rot);
          const w = p.w * U;
          const h = p.h * U;
          ctx.beginPath();
          if (p.kind === 'shred') {
            ctx.moveTo(-w / 2, 0);
            ctx.quadraticCurveTo(0, -h * 2, w / 2, 0);
            ctx.lineWidth = h;
            ctx.strokeStyle = rgba(p.c, 0.9);
            ctx.lineCap = 'round';
            ctx.stroke();
          } else {
            ctx.roundRect(-w / 2, -h / 2, w, h, p.kind === 'chunk' ? h * 0.35 : p.kind === 'stick' ? h * 0.3 : 2);
            ctx.fillStyle = rgba(p.c, p.glassy ? 0.85 : 1);
            ctx.fill();
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.fillRect(-w / 2 + 2, -h / 2 + 1, w - 4, Math.max(1, h * 0.2));
            if (p.kind === 'stick') {
              ctx.fillStyle = 'rgba(0,0,0,0.25)';
              ctx.fillRect(-w / 2, h * 0.2, w, h * 0.3);
            }
          }
        }
        ctx.restore();
      }
    };

    const drawPlate = () => {
      const yb = Y(gap);
      const th = U * 0.36;
      // Piston rod
      const rodTop = Y(3.5);
      const rw = U * 0.5;
      const gr = ctx.createLinearGradient(X(-0.25), 0, X(0.25), 0);
      gr.addColorStop(0, '#2a2b2d');
      gr.addColorStop(0.3, '#b9bcc0');
      gr.addColorStop(0.42, '#f2f3f4');
      gr.addColorStop(0.6, '#8c9095');
      gr.addColorStop(1, '#2a2b2d');
      ctx.fillStyle = gr;
      ctx.fillRect(X(0) - rw / 2, rodTop, rw, yb - th - rodTop);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(X(0) - rw / 2, rodTop, rw, U * 0.05);
      // Guide sleeve and plate
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.roundRect(X(s * 1.92) - U * 0.27, yb - th - U * 0.06, U * 0.54, th + U * 0.12, U * 0.05);
        ctx.fillStyle = '#4c4e51';
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(X(s * 1.92) - U * 0.25, yb - th - U * 0.05, U * 0.5, 1.5);
      }
      ctx.beginPath();
      ctx.roundRect(X(-1.82), yb - th, U * 3.64, th, U * 0.04);
      const pg = ctx.createLinearGradient(0, yb - th, 0, yb);
      pg.addColorStop(0, '#8e9297');
      pg.addColorStop(0.15, '#5c5f63');
      pg.addColorStop(0.85, '#3d3f42');
      pg.addColorStop(1, '#a7abb0');
      ctx.fillStyle = pg;
      ctx.fill();
      // Warning stripes on the front edge
      ctx.save();
      ctx.beginPath();
      ctx.rect(X(-1.6), yb - th * 0.62, U * 3.2, th * 0.32);
      ctx.clip();
      ctx.fillStyle = 'rgba(32,30,28,0.9)';
      ctx.fillRect(X(-1.6), yb - th * 0.62, U * 3.2, th * 0.32);
      ctx.fillStyle = 'rgba(214,168,82,0.75)';
      const st = th * 0.32;
      for (let x = X(-1.6) - st; x < X(1.6); x += st * 2) {
        ctx.beginPath();
        ctx.moveTo(x, yb - th * 0.3);
        ctx.lineTo(x + st, yb - th * 0.62);
        ctx.lineTo(x + st * 2, yb - th * 0.62);
        ctx.lineTo(x + st, yb - th * 0.3);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawPuffs = () => {
      for (const f of puffs) {
        const k = f.t / 0.6;
        for (const s of [-1, 1]) {
          const x = X(s * (f.r + k * 1.6));
          const y = Y(f.y * 0.6);
          const r = U * (0.2 + k * 0.6);
          const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
          gr.addColorStop(0, `rgba(230,220,200,${0.22 * (1 - k)})`);
          gr.addColorStop(1, 'rgba(230,220,200,0)');
          ctx.fillStyle = gr;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const draw = () => {
      v.clear();
      ctx.save();
      if (shake > 0) ctx.translate(rand(-1, 1) * shake * 3, rand(-1, 1) * shake * 2);
      ctx.drawImage(frame, 0, 0, v.w, v.h);
      const ox = phase === 'lift' ? sweepX : 0;
      ctx.save();
      if (phase === 'lift') ctx.globalAlpha = clamp(1 - sweepX / 3.5, 0, 1);
      drawResidue(ox);
      drawParts(ox);
      ctx.restore();
      if (item && !item.burst && phase !== 'lift' && phase !== 'end') drawItem(item, itemX);
      drawPlate();
      drawPuffs();
      ctx.restore();
    };

    layout();
    const offResize = v.onResize(layout);
    gap = REST;
    nextItem();

    const stopLoop = loop((dt) => {
      update(dt);
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      stopSound();
      v.destroy();
    };
  },
};
