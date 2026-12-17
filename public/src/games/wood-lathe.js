import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, safeInsets, audioContext, audioOut } from '../kit.js';

// Wood lathe: a square blank spins between two centers; drag the tool up into the wood to cut a profile while curled shavings fly off.
// Once every square corner is cut away, the piece gets oiled to a shine.

const TOP = 76;
const TAU = Math.PI * 2;
const SQ2 = Math.SQRT2;
const NPF = 320; // Number of profile samples (along the length of the wood)
const R_MIN = 0.38; // Unit: half the side length of the square blank
const NOSE = 0.34; // Nose radius of the round-nose tool
const SPIN = TAU * 1.5;
const GOAL = 0.975;

const WOODS = [
  { early: [226, 194, 150], late: [184, 140, 92] }, // Maple
  { early: [150, 100, 66], late: [96, 60, 38] }, // Walnut
  { early: [206, 140, 98], late: [160, 92, 60] }, // Cherry
  { early: [222, 176, 112], late: [170, 112, 58] }, // White oak
  { early: [196, 120, 76], late: [140, 72, 42] }, // Mahogany
];

// Pink noise (Paul Kellet)
function pinkBuffer(ac) {
  const n = ac.sampleRate * 2;
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return buf;
}

// Turning friction sound: band-passed noise whose pitch rises with cut depth; while corners remain, AM at the spin rate makes it choppy
function makeSound() {
  const ac = audioContext();
  const out = audioOut();
  const pink = pinkBuffer(ac);
  const white = ac.createBuffer(1, ac.sampleRate >> 1, ac.sampleRate);
  const wd = white.getChannelData(0);
  for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
  const now = ac.currentTime;
  const nodes = [];
  const mk = (n) => (nodes.push(n), n);

  const src = mk(ac.createBufferSource());
  src.buffer = pink;
  src.loop = true;
  const bp = mk(ac.createBiquadFilter());
  bp.type = 'bandpass';
  bp.frequency.value = 1200;
  bp.Q.value = 1.3;
  const g = mk(ac.createGain());
  g.gain.value = 0;
  const am = mk(ac.createGain());
  am.gain.value = 1;
  const lfo = mk(ac.createOscillator());
  lfo.frequency.value = (SPIN / TAU) * 4;
  const lfoG = mk(ac.createGain());
  lfoG.gain.value = 0;
  lfo.connect(lfoG).connect(am.gain);
  src.connect(bp).connect(g).connect(am).connect(out);
  // Thin high-frequency hiss (the edge scraping the wood)
  const hp = mk(ac.createBiquadFilter());
  hp.type = 'highpass';
  hp.frequency.value = 4200;
  const hg = mk(ac.createGain());
  hg.gain.value = 0;
  src.connect(hp).connect(hg).connect(am);
  src.start(now, Math.random());
  lfo.start(now);

  // Motor
  const m1 = mk(ac.createOscillator());
  m1.frequency.value = 60;
  const m2 = mk(ac.createOscillator());
  m2.frequency.value = 372;
  const m2g = mk(ac.createGain());
  m2g.gain.value = 0.06;
  const mg = mk(ac.createGain());
  mg.gain.value = 0;
  m1.connect(mg);
  m2.connect(m2g).connect(mg);
  mg.connect(out);
  m1.start(now);
  m2.start(now);
  mg.gain.setTargetAtTime(0.045, now, 0.5);

  let voices = 0;
  const grain = (t, f, gain, dec) => {
    if (voices > 14) return;
    const s = ac.createBufferSource();
    s.buffer = white;
    const bf = ac.createBiquadFilter();
    bf.type = 'bandpass';
    bf.frequency.value = f;
    bf.Q.value = 2.2;
    const e = ac.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.linearRampToValueAtTime(gain, t + 0.001);
    e.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    s.connect(bf).connect(e).connect(out);
    s.start(t, Math.random() * 0.4);
    s.stop(t + dec + 0.02);
    voices++;
    s.onended = () => {
      voices--;
      s.disconnect();
      e.disconnect();
    };
  };

  return {
    // level 0~1, depth 0~1 (cut depth), chop 0~1 (choppiness caused by the corners)
    set(level, depth, chop) {
      const t = ac.currentTime;
      g.gain.setTargetAtTime(Math.sqrt(clamp(level, 0, 1)) * 0.75, t, 0.04);
      hg.gain.setTargetAtTime(clamp(level, 0, 1) * 0.35, t, 0.05);
      bp.frequency.setTargetAtTime(700 + 2600 * clamp(depth, 0, 1), t, 0.05);
      const c = clamp(chop, 0, 1) * 0.48;
      am.gain.setTargetAtTime(1 - c, t, 0.05);
      lfoG.gain.setTargetAtTime(c, t, 0.05);
    },
    chips(n) {
      if (ac.state !== 'running') return;
      const t = ac.currentTime;
      for (let i = 0; i < n; i++) {
        // Power-law distribution: many quiet, a few loud
        const e = Math.min(1, 0.05 * Math.random() ** -0.9);
        grain(t + Math.random() * 0.03, rand(2600, 6500), 0.32 * e, rand(0.004, 0.012));
      }
    },
    knock(gain) {
      if (ac.state !== 'running') return;
      grain(ac.currentTime, rand(800, 1100), 0.5 * gain, 0.025);
    },
    slow(k) {
      const t = ac.currentTime;
      m1.frequency.setTargetAtTime(60 * Math.max(0.3, k), t, 0.3);
      m2.frequency.setTargetAtTime(372 * Math.max(0.3, k), t, 0.3);
      mg.gain.setTargetAtTime(0.045 * k, t, 0.3);
      lfo.frequency.setTargetAtTime((SPIN / TAU) * 4 * Math.max(0.1, k), t, 0.3);
    },
    stop() {
      const t = ac.currentTime;
      g.gain.setTargetAtTime(0, t, 0.03);
      hg.gain.setTargetAtTime(0, t, 0.03);
      mg.gain.setTargetAtTime(0, t, 0.03);
      setTimeout(() => {
        for (const n of nodes) {
          try { n.stop?.(); } catch {}
          n.disconnect();
        }
      }, 250);
    },
  };
}

const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export default {
  id: 'wood-lathe',
  label: 'Wood lathe',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16v14M44 16v14" opacity=".45"/><path d="M8 18h7c3 0 3 3 6 3s3-3 6-3 3 3 6 3h7v4h-7c-3 0-3 3-6 3s-3-3-6-3-3 3-6 3H8z"/><path d="M27 32l9 12" /><path d="M30 31c2 1 3 3 2 5" opacity=".6"/></svg>`,

  mount(stage, api) {
    const rnd = seeded((Math.random() * 1e9) | 0);
    const wood = WOODS[Math.floor(rnd() * WOODS.length)];
    const bgv = makeCanvas(stage); // Lathe body (static)
    const v = makeCanvas(stage);
    const { ctx } = v;

    /* ---------- Wood state ---------- */
    const prof = new Float32Array(NPF).fill(SQ2); // Current maximum radius of each segment (in A)
    const noise1 = new Float32Array(NPF); // Growth ring variation along the length
    {
      const ph = [rnd() * TAU, rnd() * TAU, rnd() * TAU];
      for (let i = 0; i < NPF; i++) {
        const x = i / NPF;
        noise1[i] = 0.5 * Math.sin(x * 7 + ph[0]) + 0.3 * Math.sin(x * 17 + ph[1]) + 0.15 * Math.sin(x * 41 + ph[2]);
      }
    }
    const pithP = -1.7 - rnd() * 1.2;
    const pithQ = (rnd() - 0.5) * 2.2;
    const ringW = 0.2 + rnd() * 0.08;
    let theta = rnd() * TAU;
    let omega = SPIN;

    /* ---------- Layout ---------- */
    let A = 30;
    let L = 300;
    let xL = 0;
    let xR = 0;
    let axisY = 0;
    let restY = 0;
    let bedY = 0;
    let head = 0;
    let tail = 0;
    let cs = 1;
    let BW = 1;
    let BH = 1;
    let by = 0;
    const buf = document.createElement('canvas');
    const bctx = buf.getContext('2d');
    let img = null;
    let px32 = null;

    // Tool tip (normalized: x is the fraction of the length, 0~1; y is the distance from the axis, in A)
    const tool = { x: 0.32, y: SQ2 + 0.12, tx: 0.32, ty: SQ2 + 0.12 };

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      L = Math.min(aw / 1.32, 640);
      A = clamp(Math.min(L * 0.155, ah * 0.11), 18, 58);
      head = L * 0.18;
      tail = L * 0.14;
      xL = (v.w - (head + L + tail)) / 2 + head;
      xR = xL + L;
      axisY = TOP + Math.max(1.95 * A + 12, ah * 0.4);
      restY = axisY + (SQ2 + 0.3) * A;
      bedY = axisY + 2.75 * A;
      const ext = SQ2 * A + 3;
      cs = Math.max(1, Math.sqrt((L * ext * 2) / 52000));
      BW = Math.ceil(L / cs);
      BH = Math.ceil((ext * 2) / cs);
      by = axisY - (BH * cs) / 2;
      buf.width = BW;
      buf.height = BH;
      img = bctx.createImageData(BW, BH);
      px32 = new Uint32Array(img.data.buffer);
      drawLathe();
      if (!touched) showHint();
    };

    const drawLathe = () => {
      const g = bgv.ctx;
      bgv.clear();
      const metal = (y0, y1, tone) => {
        const gr = g.createLinearGradient(0, y0, 0, y1);
        gr.addColorStop(0, rgb(mixc(tone, [255, 248, 236], 0.18)));
        gr.addColorStop(0.12, rgb(tone));
        gr.addColorStop(1, rgb(mixc(tone, [0, 0, 0], 0.45)));
        return gr;
      };
      const iron = [70, 74, 70];
      // Bed and legs
      const legs = g.createLinearGradient(0, bedY, 0, bgv.h);
      legs.addColorStop(0, 'rgba(12,12,11,0.85)');
      legs.addColorStop(1, 'rgba(12,12,11,0)');
      g.fillStyle = legs;
      for (const lx of [xL - head * 0.7, xR + tail * 0.35]) {
        g.fillRect(lx, bedY + A * 0.5, A * 0.9, bgv.h - bedY);
      }
      g.fillStyle = metal(bedY, bedY + A * 0.55, iron);
      g.beginPath();
      g.roundRect(xL - head - A * 0.15, bedY, head + L + tail + A * 0.3, A * 0.55, 3);
      g.fill();
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(xL - head, bedY + A * 0.24, head + L + tail, A * 0.06);
      // Headstock
      g.fillStyle = metal(axisY - 1.95 * A, bedY, [78, 82, 77]);
      g.beginPath();
      g.roundRect(xL - head, axisY - 1.95 * A, head - A * 0.42, bedY - axisY + 1.95 * A + 2, [A * 0.25, A * 0.25, 2, 2]);
      g.fill();
      g.strokeStyle = 'rgba(255,248,236,0.12)';
      g.lineWidth = 1;
      g.stroke();
      // Spindle nose and spur drive
      const spindle = g.createLinearGradient(0, axisY - A * 0.5, 0, axisY + A * 0.5);
      spindle.addColorStop(0, '#5c5f5b');
      spindle.addColorStop(0.3, '#c9c6bd');
      spindle.addColorStop(0.55, '#85857e');
      spindle.addColorStop(1, '#2c2d2a');
      g.fillStyle = spindle;
      g.fillRect(xL - A * 0.44, axisY - A * 0.5, A * 0.4, A);
      g.fillRect(xL - A * 0.06, axisY - A * 0.3, A * 0.1, A * 0.6);
      // Tailstock
      const tx0 = xR + A * 0.6;
      g.fillStyle = metal(axisY - 1.3 * A, bedY, [78, 82, 77]);
      g.beginPath();
      g.roundRect(tx0, axisY - 1.3 * A, xR + tail - tx0, bedY - axisY + 1.3 * A + 2, [A * 0.2, A * 0.2, 2, 2]);
      g.fill();
      g.stroke();
      const quill = g.createLinearGradient(0, axisY - A * 0.36, 0, axisY + A * 0.36);
      quill.addColorStop(0, '#55584f');
      quill.addColorStop(0.3, '#bdbab1');
      quill.addColorStop(1, '#2a2b28');
      g.fillStyle = quill;
      g.fillRect(xR + A * 0.18, axisY - A * 0.36, A * 0.44, A * 0.72);
      // Live center
      g.fillStyle = spindle;
      g.beginPath();
      g.moveTo(xR + A * 0.2, axisY - A * 0.28);
      g.lineTo(xR - A * 0.02, axisY);
      g.lineTo(xR + A * 0.2, axisY + A * 0.28);
      g.closePath();
      g.fill();
      // Tool rest: bar + post
      const rx0 = xL + L * 0.03;
      const rx1 = xR - L * 0.03;
      g.fillStyle = metal(restY, restY + A * 0.22, [96, 98, 92]);
      g.beginPath();
      g.roundRect(rx0, restY, rx1 - rx0, A * 0.22, A * 0.08);
      g.fill();
      g.fillStyle = metal(restY, bedY, [70, 72, 68]);
      g.fillRect((xL + xR) / 2 - A * 0.17, restY + A * 0.2, A * 0.34, bedY - restY - A * 0.2);
      g.fillStyle = 'rgba(255,248,236,0.35)';
      g.fillRect(rx0 + 2, restY + 0.5, rx1 - rx0 - 4, 1);
    };

    /* ---------- Interaction ---------- */
    let touched = false;
    let removeHint = null;
    let sound = null;
    let pid = null;
    let grab = { x: 0, y: 0 };
    let finishing = false;
    let fin = 0;
    let doneTimer = 0;
    let cornerPhase = 0;
    let knockN = 0;
    const chips = [];
    const settled = [];

    const tipScreen = () => ({ x: xL + tool.x * L, y: axisY + tool.y * A });

    const showHint = () => {
      removeHint?.();
      const s = tipScreen();
      removeHint = api.hint({ x: s.x + A * 0.4, y: s.y + A * 0.9, toX: s.x + L * 0.3, toY: axisY + A * 0.5 });
    };

    const aim = (p) => {
      tool.tx = clamp((p.x + grab.x - xL) / L, 0.005, 0.995);
      tool.ty = clamp((p.y + grab.y - axisY) / A, R_MIN, (restY - axisY) / A - 0.06);
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (pid !== null || finishing) return;
        pid = p.id;
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        sound ??= makeSound();
        // Pressing on the tool grabs it and drags it along; pressing elsewhere makes the tip jump there (the finger never covers the tip)
        const s = tipScreen();
        const d = Math.hypot(p.x - s.x - A * 0.5, p.y - s.y - A * 1.1);
        if (d < A * 1.8) grab = { x: s.x - p.x, y: s.y - p.y };
        else grab = { x: 0, y: e?.pointerType === 'touch' ? -A * 0.7 : 0 };
        aim(p);
      },
      move(p, held) {
        if (!held || p.id !== pid || finishing) return;
        aim(p);
      },
      up(p) {
        if (p.id === pid) pid = null;
      },
    });

    layout();
    const offResize = v.onResize(layout);

    const roundFrac = () => {
      let n = 0;
      const i0 = 2;
      const i1 = NPF - 3;
      for (let i = i0; i <= i1; i++) if (prof[i] <= 1.004) n++;
      return n / (i1 - i0 + 1);
    };

    const finish = () => {
      finishing = true;
      pid = null;
      sound?.set(0, 0, 0);
      api.haptic(14);
      doneTimer = setTimeout(() => api.done(), 950);
    };

    // Turning: segments near the tip shrink their radius down to the arc of the tool nose
    let removed = 0;
    const cut = (dt) => {
      const k = 1 - Math.exp(-dt * 18);
      tool.x = lerp(tool.x, tool.tx, k);
      const tx = tool.x;
      const nose = NOSE;
      const span = (nose * A) / L;
      const i0 = Math.max(0, Math.floor((tx - span) * NPF));
      const i1 = Math.min(NPF - 1, Math.ceil((tx + span) * NPF));
      const ci = clamp(Math.round(tx * NPF), 0, NPF - 1);
      const want = tool.ty;
      const vmax = 2.4 * dt; // Cuts at most 2.4A per second
      removed = 0;
      for (let i = i0; i <= i1; i++) {
        const dx = ((i + 0.5) / NPF - tx) * (L / A);
        if (Math.abs(dx) >= nose) continue;
        const rt = Math.max(R_MIN, want + nose - Math.sqrt(nose * nose - dx * dx));
        if (prof[i] > rt) {
          const nr = Math.max(rt, prof[i] - vmax);
          removed += (prof[i] - nr) * Math.min(1, prof[i]);
          prof[i] = nr;
        }
      }
      // The tip rides on the freshly cut surface and never passes into the wood
      tool.y = lerp(tool.y, Math.max(want, prof[ci] - 0.01), 1 - Math.exp(-dt * 20));
      return { removed: removed / dt, surf: prof[ci] };
    };

    const spawnChips = (rate, corners, dt) => {
      const s = tipScreen();
      const n = rate * dt * (reducedMotion ? 1.2 : 3.2);
      let k = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
      while (k-- > 0 && chips.length < 140) {
        const big = !corners && Math.random() < 0.5;
        chips.push({
          x: s.x + rand(-A * 0.2, A * 0.2),
          y: s.y - A * 0.05,
          vx: rand(-1, 1) * A * 5 + (Math.random() < 0.5 ? -1 : 1) * A * 2,
          vy: rand(-7, -2) * A,
          rot: rand(0, TAU),
          vr: rand(-14, 14),
          r: big ? rand(0.14, 0.26) * A : rand(0.05, 0.12) * A,
          turns: big ? rand(1.2, 2.4) : rand(0.4, 1.1),
          w: big ? rand(1.6, 2.6) : rand(1, 1.8),
          tone: rand(-0.1, 0.12),
          life: 1,
        });
      }
    };

    const drawChip = (c) => {
      const col = mixc(wood.early, [255, 246, 228], 0.2 + c.tone);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.strokeStyle = rgb(col, c.life);
      ctx.lineWidth = c.w;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // Curled shavings: spirals
      const n = Math.ceil(c.turns * 10);
      for (let j = 0; j <= n; j++) {
        const a = (j / n) * c.turns * TAU;
        const rr = c.r * (1 - 0.55 * (j / n));
        const x = Math.cos(a) * rr;
        const y = Math.sin(a) * rr * 0.75;
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.strokeStyle = rgb(mixc(col, [70, 40, 20], 0.4), c.life * 0.6);
      ctx.lineWidth = c.w * 0.4;
      ctx.stroke();
      ctx.restore();
    };

    /* ---------- Wood rendering (per pixel) ---------- */
    const lx0 = -0.35;
    const ly0 = -0.6;
    const lz0 = 0.72;
    const ln = Math.hypot(lx0, ly0, lz0);
    const lx = lx0 / ln;
    const ly = ly0 / ln;
    const lz = lz0 / ln;
    const hn = Math.hypot(lx, ly, lz + 1);
    const hx = lx / hn;
    const hy = ly / hn;
    const hz = (lz + 1) / hn;
    const colR = new Float32Array(1024);
    const colS = new Float32Array(1024);
    const colN = new Float32Array(1024);
    const colOil = new Float32Array(1024);

    const renderWood = (oilX, gloss) => {
      px32.fill(0);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const sgS = s >= 0 ? 1 : -1;
      const sgC = c >= 0 ? 1 : -1;
      const invS = Math.abs(s) > 1e-5 ? 1 / s : 0;
      const invC = Math.abs(c) > 1e-5 ? 1 / c : 0;
      const er = wood.early;
      const lr = wood.late;
      const ringK = 1 / ringW;
      // Radius, slope and growth ring variation for each column
      for (let i = 0; i < BW; i++) {
        const f = ((i + 0.5) / BW) * NPF - 0.5;
        const j = clamp(Math.floor(f), 0, NPF - 2);
        const t = clamp(f - j, 0, 1);
        colR[i] = prof[j] + (prof[j + 1] - prof[j]) * t;
        const jm = Math.max(0, j - 2);
        const jp = Math.min(NPF - 1, j + 3);
        colS[i] = ((prof[jp] - prof[jm]) / (jp - jm)) * (NPF / L) * A; // dr/dx (dimensionless)
        colN[i] = noise1[j];
        colOil[i] = clamp((xL + (i + 0.5) * cs - oilX) / (-A * 1.2), 0, 1);
      }
      const yOff = (by - axisY) / A;
      const step = cs / A;
      for (let py = 0; py < BH; py++) {
        const y = yOff + (py + 0.5) * step; // In A, positive downward
        const yc = y * c;
        const ys = y * s;
        const y2 = y * y;
        const row = py * BW;
        for (let i = 0; i < BW; i++) {
          const rc = colR[i];
          if (y2 > rc * rc) continue;
          const w = Math.sqrt(rc * rc - y2);
          // Intersect three constraints: the blank's two pairs of parallel faces + the turned cylinder
          let hi = w;
          let lo = -w;
          let act = 3;
          if (invS) {
            const z1 = (-1 - yc) * invS;
            const z2 = (1 - yc) * invS;
            const h1 = z1 > z2 ? z1 : z2;
            const l1 = z1 > z2 ? z2 : z1;
            if (h1 < hi) {
              hi = h1;
              act = 1;
            }
            if (l1 > lo) lo = l1;
          } else if (Math.abs(yc) > 1) continue;
          if (invC) {
            const z3 = (-1 + ys) * invC;
            const z4 = (1 + ys) * invC;
            const h2 = z3 > z4 ? z3 : z4;
            const l2 = z3 > z4 ? z4 : z3;
            if (h2 < hi) {
              hi = h2;
              act = 2;
            }
            if (l2 > lo) lo = l2;
          } else if (Math.abs(ys) > 1) continue;
          const chord = hi - lo;
          // Motion blur left by the spinning corners
          let alpha = 1;
          if (chord <= 0) {
            if (rc <= 1.001) continue;
            const tq = Math.abs(y);
            if (tq < 1) continue;
            alpha = 0.22 * (2 - (4 / Math.PI) * Math.asin(Math.min(1, tq / SQ2)));
            if (alpha < 0.01) continue;
          }
          let nx = 0;
          let ny;
          let nz;
          let zf = hi;
          if (chord <= 0) {
            ny = y / rc;
            nz = 0.5;
            zf = 0;
          } else if (act === 3) {
            const sl = colS[i];
            const inv = 1 / Math.sqrt(1 + sl * sl);
            nx = -sl * inv;
            ny = (y / rc) * inv;
            nz = (hi / rc) * inv;
          } else if (act === 1) {
            ny = sgS * c;
            nz = sgS * s;
          } else {
            ny = -sgC * s;
            nz = sgC * c;
          }
          // Growth rings in wood coordinates
          const p = yc + zf * s;
          const q = -ys + zf * c;
          const dp = p - pithP;
          const dq = q - pithQ;
          const d = Math.sqrt(dp * dp + dq * dq);
          const gg = d * ringK + colN[i] * 1.3;
          const fr = gg - Math.floor(gg);
          const late = fr > 0.68 ? Math.min(1, (fr - 0.68) * 5) * (fr > 0.94 ? (1 - fr) * 16.6 : 1) : 0;
          const fib = (((Math.floor(d * 9.7) * 2654435761) >>> 0) % 1000) / 1000 - 0.5;
          let r0 = er[0] + (lr[0] - er[0]) * late * 0.9;
          let g0 = er[1] + (lr[1] - er[1]) * late * 0.9;
          let b0 = er[2] + (lr[2] - er[2]) * late * 0.9;
          const ndl = nx * lx + ny * ly + nz * lz;
          let lit = 0.34 + 0.78 * Math.max(0, ndl);
          let sp = 0;
          const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
          if (act === 3 && chord > 0) {
            lit *= 1.06 + fib * 0.05;
            const n2 = ndh * ndh;
            const n4 = n2 * n2;
            sp = n4 * n4 * n4 * 26;
          } else {
            // Rough sawn faces: grayer and darker
            lit *= 0.86 + fib * 0.08;
            r0 = r0 * 0.86 + 18;
            g0 = g0 * 0.86 + 16;
            b0 = b0 * 0.86 + 14;
          }
          // Oiling: the color gets darker and more saturated, and highlights appear
          const oil = colOil[i];
          if (oil > 0) {
            const k = oil * 0.32;
            r0 *= 1 - k * 0.35;
            g0 *= 1 - k * 0.85;
            b0 *= 1 - k * 1.3;
            const n2 = ndh * ndh;
            const n8 = n2 * n2 * n2 * n2;
            const n32 = n8 * n8 * n8 * n8;
            sp += (n32 * 120 + n8 * 22) * oil * gloss;
          }
          let cr = r0 * lit + sp;
          let cg = g0 * lit + sp;
          let cb = b0 * lit + sp;
          const a = (alpha * 255) | 0;
          px32[row + i] = (a << 24) | (Math.min(255, cb) << 16) | (Math.min(255, cg) << 8) | Math.min(255, cr);
        }
      }
      bctx.putImageData(img, 0, 0);
    };

    const drawTool = () => {
      const s = tipScreen();
      const dx = 0.38;
      const dy = 1;
      const dl = Math.hypot(dx, dy);
      const ux = dx / dl;
      const uy = dy / dl;
      const nx = -uy;
      const ny = ux;
      const shaft = A * 3.4;
      const hand = A * 5;
      const w0 = A * 0.17;
      const w1 = A * 0.3;
      const e1 = { x: s.x + ux * shaft, y: s.y + uy * shaft };
      const e2 = { x: e1.x + ux * hand, y: e1.y + uy * hand };
      // Shadow
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath();
      ctx.moveTo(s.x + A * 0.15, s.y + A * 0.35);
      ctx.lineTo(e2.x + A * 0.5, e2.y + A * 0.4);
      ctx.lineTo(e2.x + A * 0.5 + nx * w1, e2.y + A * 0.4 + ny * w1);
      ctx.closePath();
      ctx.fill();
      const bar = (p0, p1, w, stops, cap) => {
        const gr = ctx.createLinearGradient(p0.x + nx * w, p0.y + ny * w, p0.x - nx * w, p0.y - ny * w);
        stops.forEach((c, i) => gr.addColorStop(i / (stops.length - 1), c));
        ctx.strokeStyle = gr;
        ctx.lineWidth = w * 2;
        ctx.lineCap = cap;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      };
      // Wooden handle, brass ferrule
      bar({ x: e1.x + ux * A * 0.2, y: e1.y + uy * A * 0.2 }, e2, w1, ['#dca86e', '#a8693a', '#5e3518'], 'round');
      bar({ x: e1.x - ux * A * 0.1, y: e1.y - uy * A * 0.1 }, { x: e1.x + ux * A * 0.38, y: e1.y + uy * A * 0.38 }, w1 * 0.86, ['#f0cf8a', '#b8873e', '#6a4818'], 'butt');
      ctx.lineCap = 'butt';
      // Steel shaft (round-nose tool with a flute down the middle)
      const sg = ctx.createLinearGradient(s.x + nx * w0, s.y + ny * w0, s.x - nx * w0, s.y - ny * w0);
      sg.addColorStop(0, '#e9e6de');
      sg.addColorStop(0.35, '#9b9a94');
      sg.addColorStop(0.6, '#4a4b48');
      sg.addColorStop(1, '#7a7a74');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.moveTo(s.x + nx * w0, s.y + ny * w0);
      ctx.lineTo(e1.x + nx * w0, e1.y + ny * w0);
      ctx.lineTo(e1.x - nx * w0, e1.y - ny * w0);
      ctx.lineTo(s.x - nx * w0, s.y - ny * w0);
      ctx.arc(s.x, s.y, w0, Math.atan2(-ny, -nx), Math.atan2(ny, nx), true);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,20,18,0.55)';
      ctx.lineWidth = Math.max(1, w0 * 0.35);
      ctx.beginPath();
      ctx.moveTo(s.x + ux * w0 * 0.8, s.y + uy * w0 * 0.8);
      ctx.lineTo(e1.x, e1.y);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,250,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x + nx * w0 * 0.7 + ux * w0, s.y + ny * w0 * 0.7 + uy * w0);
      ctx.lineTo(e1.x + nx * w0 * 0.7, e1.y + ny * w0 * 0.7);
      ctx.stroke();
    };

    // Small mark at the center end that turns with the wood
    const drawSpin = () => {
      const r = A * 0.42;
      for (let k = 0; k < 2; k++) {
        const a = theta + k * Math.PI;
        const yy = axisY + Math.sin(a) * r;
        const vis = Math.cos(a);
        if (vis < 0) continue;
        ctx.fillStyle = `rgba(255,250,240,${0.35 * vis})`;
        ctx.fillRect(xL - A * 0.42, yy - 1, A * 0.36, 2);
      }
    };

    const stopLoop = loop((dt) => {
      let gloss = 0;
      let oilX = -1e9;
      if (finishing) {
        fin = Math.min(1.3, fin + dt / 1.5);
        // Small leftover bits of the corners get trimmed off automatically
        for (let i = 0; i < NPF; i++) if (prof[i] > 1) prof[i] = Math.max(1, prof[i] - dt * 3);
        // Sanding: tool marks smooth out
        for (let pass = 0; pass < (fin < 0.5 ? 3 : 0); pass++) {
          let prev = prof[0];
          for (let i = 1; i < NPF - 1; i++) {
            const cur = prof[i];
            prof[i] = cur + 0.3 * ((prev + prof[i + 1]) * 0.5 - cur);
            prev = cur;
          }
        }
        omega = lerp(omega, SPIN * 0.12, 1 - Math.exp(-dt * 1.4));
        sound?.slow(omega / SPIN);
        const e = ease.inOutSine(clamp(fin / 0.55, 0, 1));
        oilX = lerp(xL - A * 1.5, xR + A * 1.5, e);
        gloss = clamp((fin - 0.1) / 0.5, 0, 1);
        tool.ty = lerp(tool.ty, (restY - axisY) / A - 0.06, 1 - Math.exp(-dt * 6));
        tool.y = tool.ty;
      } else {
        const held = pid !== null;
        const st = cut(dt);
        const contact = tool.y <= st.surf + 0.03;
        const rate = st.removed; // A·segments per second
        const corners = st.surf > 1.01;
        const level = held && contact ? clamp(0.35 + rate * 0.012, 0, 1) : 0;
        const depth = clamp((SQ2 - tool.y) / (SQ2 - R_MIN), 0, 1);
        sound?.set(level, depth * 0.6 + clamp(rate * 0.004, 0, 0.4), corners ? clamp((st.surf - 1) / (SQ2 - 1), 0.25, 1) : 0);
        if (held && contact && rate > 1) {
          spawnChips(rate * 0.25, corners, dt);
          sound?.chips(Math.min(6, Math.ceil(rate * dt * 0.6)));
        }
        // Each time a corner hits the tool: knock sound + vibration
        cornerPhase += (omega * dt * 4) / TAU;
        if (cornerPhase >= 1) {
          cornerPhase %= 1;
          if (held && contact && corners) {
            sound?.knock(clamp((st.surf - 1) / (SQ2 - 1), 0.2, 1));
            if (++knockN % 2 === 0) api.haptic(5);
          }
        }
        if (roundFrac() >= GOAL) finish();
      }
      theta += omega * dt;

      // Shavings
      v.clear();
      renderWood(oilX, gloss);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(buf, xL, by, BW * cs, BH * cs);
      drawSpin();
      for (const c of settled) drawChip(c);
      for (let i = chips.length - 1; i >= 0; i--) {
        const c = chips[i];
        c.vy += A * 22 * dt;
        c.vx *= Math.exp(-dt * 1.5);
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.rot += c.vr * dt;
        if (c.y > bedY - c.r * 0.5 && c.vy > 0 && c.x > xL - head && c.x < xR + tail) {
          c.y = bedY - c.r * 0.5;
          chips.splice(i, 1);
          settled.push(c);
          if (settled.length > 90) settled.shift();
          continue;
        }
        if (c.y > v.h + 20) {
          chips.splice(i, 1);
          continue;
        }
        drawChip(c);
      }
      drawTool();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      sound?.stop();
      bgv.destroy();
      v.destroy();
    };
  },
};
