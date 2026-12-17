import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, safeInsets, audioContext, audioOut } from '../kit.js';

// Pottery wheel: a lump of wet clay sits on the wheel; drag a finger along either side of it to shape it (left and right mirror each other automatically).
// Pushing in makes it thinner and taller, pulling out makes it wider and shorter; once it is tall enough it gets a glaze and starts to shine.

const TOP = 76;
const TAU = Math.PI * 2;
const K = 0.2; // slightly top-down view: how much a circle flattens when projected to an ellipse
const NP = 72; // number of profile samples
const NR = 512; // resolution of the throwing-ring lookup table
const TW = 256;
const TH = 96;
const R_MIN = 0.3; // in units of the starting radius
const R_MAX = 1.62;
const H0 = 1.15;
const H_GOAL = 2.05;
const H_CAP = 2.4;
const WALL = 0.17;
const RING = 0.09; // spacing between throwing rings
const SPIN = TAU * 1.45; // wheel angular speed

const CLAYS = [
  { wet: [122, 80, 60], fired: [184, 116, 80] }, // red clay
  { wet: [128, 117, 104], fired: [204, 190, 166] }, // off-white stoneware clay
];
const GLAZES = [
  { c: [134, 166, 136], pool: [74, 106, 86], brk: [200, 216, 188] }, // celadon
  { c: [56, 37, 27], pool: [26, 17, 12], brk: [182, 108, 54] }, // tenmoku
  { c: [228, 220, 202], pool: [190, 176, 150], brk: [244, 210, 176] }, // shino white
  { c: [104, 138, 166], pool: [60, 86, 118], brk: [192, 208, 216] }, // jun blue
  { c: [170, 104, 48], pool: [100, 54, 24], brk: [226, 178, 118] }, // amber
];

// Wet clay sound (low-passed brown noise that swells with the wheel's rhythm) + a low wheel hum
function makeSound() {
  const ac = audioContext();
  const out = audioOut();
  const len = ac.sampleRate * 2;
  const brown = ac.createBuffer(1, len, ac.sampleRate);
  const white = ac.createBuffer(1, len >> 2, ac.sampleRate);
  const bd = brown.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    bd[i] = last * 3.5;
  }
  const wd = white.getChannelData(0);
  for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
  const now = ac.currentTime;
  const nodes = [];
  const mk = (n) => (nodes.push(n), n);

  // Clay
  const src = mk(ac.createBufferSource());
  src.buffer = brown;
  src.loop = true;
  const lp = mk(ac.createBiquadFilter());
  lp.type = 'lowpass';
  lp.frequency.value = 300;
  lp.Q.value = 1.4;
  const g = mk(ac.createGain());
  g.gain.value = 0;
  const am = mk(ac.createGain());
  am.gain.value = 0.72;
  const lfo = mk(ac.createOscillator());
  lfo.frequency.value = SPIN / TAU;
  const lfoG = mk(ac.createGain());
  lfoG.gain.value = 0.28;
  lfo.connect(lfoG).connect(am.gain);
  src.connect(lp).connect(g).connect(am).connect(out);
  src.start(now, Math.random());
  lfo.start(now);

  // Wheel motor
  const o1 = mk(ac.createOscillator());
  o1.frequency.value = 52;
  const o2 = mk(ac.createOscillator());
  o2.type = 'triangle';
  o2.frequency.value = 104;
  const o2g = mk(ac.createGain());
  o2g.gain.value = 0.25;
  const hum = mk(ac.createGain());
  hum.gain.value = 0;
  const hlp = mk(ac.createBiquadFilter());
  hlp.type = 'lowpass';
  hlp.frequency.value = 220;
  o1.connect(hum);
  o2.connect(o2g).connect(hum);
  hum.connect(hlp).connect(out);
  o1.start(now);
  o2.start(now);
  hum.gain.setTargetAtTime(0.07, now, 0.4);

  let voices = 0;
  return {
    set(level, cutoff) {
      const t = ac.currentTime;
      g.gain.setTargetAtTime(clamp(level, 0, 1) * 0.9, t, 0.05);
      lp.frequency.setTargetAtTime(cutoff, t, 0.06);
    },
    slow(k) {
      const t = ac.currentTime;
      o1.frequency.setTargetAtTime(52 * k, t, 0.3);
      o2.frequency.setTargetAtTime(104 * k, t, 0.3);
      lfo.frequency.setTargetAtTime((SPIN / TAU) * k, t, 0.3);
      hum.gain.setTargetAtTime(0.07 * k, t, 0.3);
    },
    // A wet squelch: short noise swept through a bandpass + a low thump
    squelch(gain = 1) {
      if (ac.state !== 'running' || voices > 10) return;
      const t = ac.currentTime;
      const s = ac.createBufferSource();
      s.buffer = white;
      const f = ac.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 4;
      f.frequency.setValueAtTime(rand(700, 950), t);
      f.frequency.exponentialRampToValueAtTime(rand(180, 260), t + 0.09);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(0.5 * gain, t + 0.008);
      e.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      s.connect(f).connect(e).connect(out);
      s.start(t, Math.random() * 0.3);
      s.stop(t + 0.13);
      voices++;
      s.onended = () => {
        voices--;
        s.disconnect();
        e.disconnect();
      };
    },
    stop() {
      const t = ac.currentTime;
      g.gain.setTargetAtTime(0, t, 0.03);
      hum.gain.setTargetAtTime(0, t, 0.03);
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
  id: 'pottery',
  label: 'Pottery wheel',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9h12M19 9c0 6-7 9-7 18s5 9 5 9h14s5 0 5-9-7-12-7-18"/><path d="M17 20h14M14 28h20" opacity=".45"/><ellipse cx="24" cy="39" rx="17" ry="4"/></svg>`,

  mount(stage, api) {
    const rnd = seeded((Math.random() * 1e9) | 0);
    const clay = CLAYS[Math.floor(rnd() * CLAYS.length)];
    const glaze = GLAZES[Math.floor(rnd() * GLAZES.length)];

    const bgv = makeCanvas(stage); // wheel and slurry basin: redrawn only when the layout changes
    const v = makeCanvas(stage);
    const { ctx } = v;

    /* ---------- Clay state (in units of the starting radius) ---------- */
    const prof = new Float32Array(NP);
    const lump1 = rand(0.015, 0.035);
    const lump2 = rand(0, TAU);
    const amp = new Float32Array(NP); // throwing-ring depth
    for (let i = 0; i < NP; i++) {
      const u = i / (NP - 1);
      const sh = u > 0.72 ? 1 - 0.42 * ((u - 0.72) / 0.28) ** 2 : 1;
      prof[i] = (1.02 + 0.05 * Math.sin(u * 3.1) + lump1 * Math.sin(u * 9 + lump2)) * sh;
    }
    let H = H0;
    let Ht = H0; // height from volume conservation; H slowly catches up
    const vol = () => {
      let s = 0;
      for (let i = 0; i < NP; i++) s += prof[i] * prof[i];
      return s / NP;
    };
    const V0 = H * vol();
    let open = 0; // how far the center is opened
    let wob = reducedMotion ? 0 : 0.085; // wobble before the clay is centered
    let theta = 0;
    let omega = SPIN;
    let work = 0;

    const R = (u) => {
      const f = clamp(u, 0, 1) * (NP - 1);
      const i = Math.min(NP - 2, f | 0);
      const t = f - i;
      return prof[i] + (prof[i + 1] - prof[i]) * t;
    };
    const wobAt = (u) => wob * (0.35 + 0.65 * u) * Math.sin(theta + u * 1.3);

    // Clay surface texture: slurry streaks and grit that flow past as it turns
    const TEX = new Float32Array(TW * TH).fill(1);
    const WET = new Float32Array(TW * TH).fill(1);
    for (let n = 0; n < 90; n++) {
      const ci = rnd() * TW;
      const cj = rnd() * TH;
      const len = 8 + rnd() * 50;
      const th = 2.5 + rnd() * 4;
      const val = (rnd() - 0.5) * 0.1;
      for (let dj = -9; dj <= 9; dj++) {
        for (let di = -len; di <= len; di++) {
          const j = Math.round(cj + dj);
          if (j < 0 || j >= TH) continue;
          const i = (((Math.round(ci + di) % TW) + TW) % TW);
          const w = Math.exp(-((dj / th) ** 2)) * (1 - Math.abs(di / len));
          TEX[j * TW + i] += val * w;
          WET[j * TW + i] += val * w * 5;
        }
      }
    }
    for (let n = 0; n < 700; n++) {
      const k = (rnd() * TW * TH) | 0;
      TEX[k] *= rnd() < 0.6 ? 0.88 : 1.07;
    }
    // Lower edge of the glaze (different at each angle, sometimes with a drip running down)
    const GL = new Float32Array(TW);
    const drips = Array.from({ length: 5 }, () => [rnd() * TAU, 0.03 + rnd() * 0.05]);
    const gp = rnd() * TAU;
    for (let i = 0; i < TW; i++) {
      const a = (i / TW) * TAU;
      let u = 0.16 + 0.02 * Math.sin(2 * a + gp) + 0.012 * Math.sin(5 * a);
      for (const [da, dd] of drips) {
        const d = Math.atan2(Math.sin(a - da), Math.cos(a - da));
        u -= dd * Math.exp(-((d / 0.07) ** 2));
      }
      GL[i] = u;
    }

    /* ---------- Layout ---------- */
    let cx = 0;
    let baseY = 0;
    let S = 1; // 1 unit = S px
    let Rw = 1;
    let panD = 1;
    let cs = 1;
    let BW = 1;
    let BH = 1;
    let bx = 0;
    let by = 0;
    const buf = document.createElement('canvas');
    const bctx = buf.getContext('2d');
    let img = null;
    let px32 = null;

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      Rw = Math.min(aw * 0.44, ah * 0.42, 300);
      panD = Rw * 0.16;
      const below = Rw * 1.34 * K + 8 + panD;
      S = Math.min(Rw * 0.62, (ah - below - 12) / (H_CAP + R_MAX * K + 0.1), 160);
      const above = (H_CAP + R_MAX * K) * S + 10;
      baseY = TOP + Math.max(0, ah - above - below) * 0.55 + above;
      cx = v.w / 2;
      const wpx = 2 * (R_MAX + 0.12) * S + 8;
      const hpx = (H_CAP + 2 * R_MAX * K + 0.1) * S + 8;
      cs = Math.max(1, Math.sqrt((wpx * hpx) / 80000));
      BW = Math.ceil(wpx / cs);
      BH = Math.ceil(hpx / cs);
      bx = cx - (BW * cs) / 2;
      by = baseY + (R_MAX * K + 0.05) * S + 4 - BH * cs;
      buf.width = BW;
      buf.height = BH;
      img = bctx.createImageData(BW, BH);
      px32 = new Uint32Array(img.data.buffer);
      drawWheel();
      if (!touched) showHint();
    };

    // Wheel and slurry basin (static)
    const drawWheel = () => {
      const g = bgv.ctx;
      bgv.clear();
      const pr = Rw * 1.34;
      const py = baseY + 8;
      // Shadow on the ground and the machine body
      const body = g.createLinearGradient(0, py, 0, bgv.h);
      body.addColorStop(0, 'rgba(10,9,8,0.75)');
      body.addColorStop(1, 'rgba(10,9,8,0)');
      g.fillStyle = body;
      g.beginPath();
      g.moveTo(cx - pr * 0.55, py);
      g.lineTo(cx + pr * 0.55, py);
      g.lineTo(cx + pr * 0.7, bgv.h);
      g.lineTo(cx - pr * 0.7, bgv.h);
      g.fill();
      // Outer wall of the basin
      const wall = g.createLinearGradient(cx - pr, 0, cx + pr, 0);
      wall.addColorStop(0, '#24211e');
      wall.addColorStop(0.35, '#4a453f');
      wall.addColorStop(0.7, '#36322d');
      wall.addColorStop(1, '#1d1b18');
      g.fillStyle = wall;
      g.beginPath();
      g.ellipse(cx, py, pr, pr * K, 0, 0, Math.PI);
      g.lineTo(cx - pr * 0.94, py + panD + pr * K * 0.94);
      g.ellipse(cx, py + panD, pr * 0.94, pr * K * 0.94, 0, Math.PI, 0, true);
      g.closePath();
      g.fill();
      // Inside the basin: slurry
      g.fillStyle = '#1a1714';
      g.beginPath();
      g.ellipse(cx, py, pr, pr * K, 0, 0, TAU);
      g.fill();
      const slip = g.createRadialGradient(cx - pr * 0.3, py - pr * K * 0.3, 0, cx, py, pr);
      slip.addColorStop(0, rgb(mixc(clay.wet, [30, 26, 22], 0.55), 0.9));
      slip.addColorStop(1, rgb(mixc(clay.wet, [20, 18, 15], 0.75), 0.9));
      g.fillStyle = slip;
      g.beginPath();
      g.ellipse(cx, py + 2, pr * 0.93, pr * K * 0.86, 0, 0, TAU);
      g.fill();
      // Basin rim
      g.lineWidth = Math.max(2, pr * 0.03);
      const lip = g.createLinearGradient(cx - pr, 0, cx + pr, 0);
      lip.addColorStop(0, '#3c3832');
      lip.addColorStop(0.35, '#6e675d');
      lip.addColorStop(1, '#2e2a26');
      g.strokeStyle = lip;
      g.beginPath();
      g.ellipse(cx, py, pr, pr * K, 0, 0, TAU);
      g.stroke();
      // Side of the wheel
      const tw = Rw * 0.09;
      const side = g.createLinearGradient(cx - Rw, 0, cx + Rw, 0);
      side.addColorStop(0, '#4a4640');
      side.addColorStop(0.3, '#a29a8e');
      side.addColorStop(0.55, '#7d766c');
      side.addColorStop(1, '#3a3632');
      g.fillStyle = side;
      g.beginPath();
      g.ellipse(cx, baseY, Rw, Rw * K, 0, 0, Math.PI);
      g.lineTo(cx - Rw, baseY + tw);
      g.ellipse(cx, baseY + tw, Rw, Rw * K, 0, Math.PI, 0, true);
      g.closePath();
      g.fill();
      // Top of the wheel: metal smeared with slurry
      const top = g.createLinearGradient(cx - Rw, baseY - Rw * K, cx + Rw, baseY + Rw * K);
      top.addColorStop(0, '#9b948a');
      top.addColorStop(0.5, '#827b71');
      top.addColorStop(1, '#5d5750');
      g.fillStyle = top;
      g.beginPath();
      g.ellipse(cx, baseY, Rw, Rw * K, 0, 0, TAU);
      g.fill();
      const film = g.createRadialGradient(cx, baseY, Rw * 0.2, cx, baseY, Rw);
      film.addColorStop(0, rgb(clay.wet, 0.75));
      film.addColorStop(0.55, rgb(clay.wet, 0.35));
      film.addColorStop(1, rgb(clay.wet, 0.05));
      g.fillStyle = film;
      g.fill();
      g.strokeStyle = 'rgba(255,248,236,0.08)';
      g.lineWidth = 1;
      for (const k of [0.55, 0.78, 0.92]) {
        g.beginPath();
        g.ellipse(cx, baseY, Rw * k, Rw * K * k, 0, 0, TAU);
        g.stroke();
      }
      g.strokeStyle = 'rgba(255,248,236,0.22)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.ellipse(cx, baseY, Rw - 0.75, Rw * K - 0.75, 0, Math.PI * 0.05, Math.PI * 0.95);
      g.stroke();
    };

    /* ---------- Interaction ---------- */
    const ptrs = new Map();
    let touched = false;
    let removeHint = null;
    let sound = null;
    let finishing = false;
    let fin = 0;
    let doneTimer = 0;
    let squelchT = 0;
    let bumpT = 0;
    const drops = [];

    const showHint = () => {
      removeHint?.();
      const y = baseY - H0 * S * 0.5;
      removeHint = api.hint({ x: cx + S * 1.25, y, toX: cx + S * 0.55, toY: y - S * 0.5 });
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        sound ??= makeSound();
        ptrs.set(p.id, { x: p.x, y: p.y, px: p.x, py: p.y, sp: 0 });
        if (!finishing) sound.squelch(0.6);
      },
      move(p, held) {
        const q = ptrs.get(p.id);
        if (!held || !q) return;
        q.x = p.x;
        q.y = p.y;
      },
      up(p) {
        ptrs.delete(p.id);
      },
    });

    layout();
    const offResize = v.onResize(layout);

    const finish = () => {
      finishing = true;
      ptrs.clear();
      sound?.set(0, 300);
      api.haptic(14);
      api.sfx.swish({ dur: 0.5, gain: 0.5, from: 300, to: 1400 });
      doneTimer = setTimeout(() => api.done(), 900);
    };

    // Shaping by finger: the finger's distance from the center axis is the radius wanted at that height
    const shape = (dt) => {
      let level = 0;
      let move = 0;
      for (const q of ptrs.values()) {
        const hpx = baseY - q.y;
        const uc = clamp(hpx / (H * S), 0, 1);
        const rt = clamp(Math.abs(q.x - cx) / S, R_MIN, R_MAX);
        const sig = Math.max(0.1, 0.24 / H);
        const rc = R(uc);
        const press = clamp(Math.abs(rc - rt) / 0.35, 0, 1);
        for (let i = 0; i < NP; i++) {
          const d = (i / (NP - 1) - uc) / sig;
          if (d * d > 9) continue;
          const w = Math.exp(-d * d);
          const lim = dt * 0.19 * w;
          prof[i] += clamp((rt - prof[i]) * (1 - Math.exp(-dt * 1.3 * w)), -lim, lim);
          amp[i] += (1 - amp[i]) * (1 - Math.exp(-dt * 2 * w));
        }
        const sp = Math.hypot(q.x - q.px, q.y - q.py) / Math.max(dt, 1e-3);
        q.px = q.x;
        q.py = q.y;
        q.sp = lerp(q.sp, sp, 0.3);
        level = Math.max(level, 0.32 + 0.5 * press + clamp(q.sp / (S * 8), 0, 0.3));
        move = Math.max(move, press);
        // Slurry flung off
        if (drops.length < 50 && Math.random() < dt * (3 + 14 * press)) {
          const yy = baseY - uc * H * S;
          const side = Math.random() < 0.6 ? -1 : 1;
          drops.push({
            x: cx + side * rc * S,
            y: yy,
            vx: side < 0 ? rand(-160, -60) : rand(20, 70),
            vy: rand(-90, 10),
            r: rand(1.2, 2.6),
            life: 1,
          });
        }
      }
      if (ptrs.size) {
        // Smoothing: even random pinching settles into a smooth curve
        for (let pass = 0; pass < 2; pass++) {
          let prev = prof[0];
          for (let i = 1; i < NP - 1; i++) {
            const cur = prof[i];
            prof[i] = cur + 0.18 * ((prev + prof[i + 1]) * 0.5 - cur);
            prev = cur;
          }
        }
        for (let i = 0; i < NP; i++) prof[i] = clamp(prof[i], R_MIN, R_MAX);
        // The bottom sticks to the wheel and cannot get much narrower than the part above it
        prof[0] = Math.max(prof[0], prof[2] * 0.92, 0.55);
        prof[1] = Math.max(prof[1], prof[2] * 0.95);
        Ht = clamp(V0 / vol(), H0 * 0.5, H_CAP);
        open = Math.min(1, open + dt * 0.9);
        wob *= Math.exp(-dt * 1.6);
        work += dt;
      }
      return [level, move];
    };

    /* ---------- Drawing ---------- */
    const Lx = -0.5;
    const Ly = 0.55;
    const Lz = 0.67;
    const ll = Math.hypot(Lx, Ly, Lz);
    const lx = Lx / ll;
    const ly = Ly / ll;
    const lz = Lz / ll;
    const hh = Math.hypot(lx, ly, lz + 1);
    const hx = lx / hh;
    const hy = ly / hh;
    const hz = (lz + 1) / hh;
    const RS = new Float32Array(NR); // slope caused by the throwing rings
    const SL = new Float32Array(NP); // profile slope dr/dh

    const renderClay = () => {
      px32.fill(0);
      const Hs = H * S;
      const rMaxPx = R_MAX * S;
      // Lookup table for each frame
      for (let i = 0; i < NP; i++) {
        const a = prof[Math.max(0, i - 1)];
        const b = prof[Math.min(NP - 1, i + 1)];
        SL[i] = ((b - a) / ((Math.min(NP - 1, i + 1) - Math.max(0, i - 1)) / (NP - 1))) / H;
      }
      const ringK = TAU / (RING * S); // Throwing rings keep a fixed spacing, so short, wide shapes do not bunch them up
      for (let j = 0; j < NR; j++) {
        const u = j / (NR - 1);
        const f = u * (NP - 1);
        const i = Math.min(NP - 2, f | 0);
        const a = amp[i] + (amp[i + 1] - amp[i]) * (f - i);
        RS[j] = a * 0.007 * S * Math.cos((u * H + 0.025 * Math.sin(u * 23)) * (TAU / RING)) * ringK * (u < 0.04 ? u / 0.04 : 1);
      }
      const fire = finishing ? clamp(fin / 0.22, 0, 1) : 0;
      const curtain = finishing ? 1 - ease.outCubic(clamp((fin - 0.12) / 0.45, 0, 1)) * 1.05 : 2;
      const gloss = finishing ? clamp((fin - 0.25) / 0.35, 0, 1) : 0;
      const sweep = finishing && !reducedMotion ? lerp(-1.4, 1.4, clamp((fin - 0.5) / 0.5, 0, 1)) : 9;
      const body = mixc(clay.wet, clay.fired, fire);
      const wetK = 1 - fire;
      const cwr = body[0];
      const cwg = body[1];
      const cwb = body[2];
      const tScale = TW / TAU;
      for (let py = 0; py < BH; py++) {
        const Y = by + (py + 0.5) * cs;
        const h0 = baseY - Y;
        if (h0 < -rMaxPx * K - 2 || h0 > Hs + 1) continue;
        const u0 = clamp(h0 / Hs, 0, 1);
        // Largest radius this row could show (within K*r above it)
        const i0 = Math.max(0, Math.floor(u0 * (NP - 1)));
        const i1 = Math.min(NP - 1, Math.ceil(clamp((h0 + rMaxPx * K) / Hs, 0, 1) * (NP - 1)));
        let rr = 0;
        for (let i = i0; i <= i1; i++) if (prof[i] > rr) rr = prof[i];
        rr *= S;
        const off = wobAt(u0) * S;
        const xc = cx + off;
        const x0 = Math.max(0, Math.floor((xc - rr - 2 - bx) / cs));
        const x1 = Math.min(BW - 1, Math.ceil((xc + rr + 2 - bx) / cs));
        const row = py * BW;
        for (let pxi = x0; pxi <= x1; pxi++) {
          const x = bx + (pxi + 0.5) * cs - xc;
          const x2 = x * x;
          if (x2 > (rr + cs) * (rr + cs)) continue;
          // Search from the top down for the surface point closest to the camera: a coarse scan, then bisection
          const span = K * rr;
          const stepH = span / 6;
          let h = -1e9;
          for (let k = 0; k <= 6; k++) {
            const hc = h0 + span - k * stepH;
            const rc = R(hc / Hs) * S;
            if (K * Math.sqrt(Math.max(0, rc * rc - x2)) >= hc - h0) {
              h = hc;
              break;
            }
          }
          if (h < -1e8) continue;
          let hiH = Math.min(h + stepH, h0 + span);
          for (let k = 0; k < 3; k++) {
            const hm = (h + hiH) * 0.5;
            const rc = R(hm / Hs) * S;
            if (K * Math.sqrt(Math.max(0, rc * rc - x2)) >= hm - h0) h = hm;
            else hiH = hm;
          }
          const u = h / Hs;
          if (u < -0.02 || u > 1.02) continue;
          const r = R(u) * S;
          const ax = Math.abs(x);
          let cov = (r - ax) / cs + 0.5;
          if (cov <= 0) continue;
          cov = Math.min(cov, (h / cs) + 0.5, ((Hs - h) / cs) + 0.5, 1);
          if (cov <= 0) continue;
          const s = clamp(x / r, -1, 1);
          const cz = Math.sqrt(1 - s * s);
          const uu = clamp(u, 0, 1);
          const phi = Math.asin(s) + theta;
          let ti = (phi * tScale) % TW;
          if (ti < 0) ti += TW;
          ti |= 0;
          const fi = uu * (NP - 1);
          const ii = Math.min(NP - 2, fi | 0);
                    const glazed = u > curtain && u > GL[ti];
          // The glaze partly fills the throwing-ring grooves
          const sl = SL[ii] + (SL[ii + 1] - SL[ii]) * (fi - ii) + RS[(uu * (NR - 1)) | 0] * (glazed ? 0.35 : 1);
          const inv = 1 / Math.sqrt(1 + sl * sl);
          const nx = s * inv;
          const ny = -sl * inv;
          const nz = cz * inv;
          const ndl = nx * lx + ny * ly + nz * lz;
          const dif = clamp((ndl + 0.3) / 1.3, 0, 1);
          let ndh = nx * hx + ny * hy + nz * hz;
          if (ndh < 0) ndh = 0;
          const tk = ((uu * (TH - 1)) | 0) * TW + ti;
          const rim = 0.5 + 0.5 * Math.sqrt(cz);
          const ao = 0.62 + 0.38 * Math.min(1, uu * 7);
          let cr;
          let cg;
          let cb;
          if (glazed) {
            const dg = u - Math.max(GL[ti], curtain);
            const poolK = clamp(1 - dg / 0.06, 0, 1) * 0.8;
            const brkK = clamp((u - 0.95) / 0.05, 0, 1) * 0.7 + clamp((0.25 - cz) * 1.2, 0, 0.3);
            const base = glaze.c;
            const lit = (0.3 + 0.8 * dif) * rim;
            cr = (base[0] + (glaze.pool[0] - base[0]) * poolK + (glaze.brk[0] - base[0]) * brkK) * lit;
            cg = (base[1] + (glaze.pool[1] - base[1]) * poolK + (glaze.brk[1] - base[1]) * brkK) * lit;
            cb = (base[2] + (glaze.pool[2] - base[2]) * poolK + (glaze.brk[2] - base[2]) * brkK) * lit;
            const n2 = ndh * ndh;
            const n8 = n2 * n2 * n2 * n2;
            const n64 = n8 * n8 * n8 * n8 * n8 * n8 * n8 * n8;
            let sp = (n64 * 1.4 + n8 * 0.12) * 255 * (0.25 + 0.75 * gloss);
            // Window reflection and a sweeping highlight
            const wdw = s + 0.44;
            sp += Math.max(0, 1 - (wdw * wdw) / 0.004) * 150 * gloss * (0.6 + 0.4 * ny + 0.4);
            const sw = s - sweep;
            sp += Math.exp(-(sw * sw) / 0.006) * 120;
            cr += sp;
            cg += sp;
            cb += sp;
          } else {
            const tex = TEX[tk];
            const lit = (0.28 + 0.82 * dif) * rim * ao * tex;
            cr = cwr * lit;
            cg = cwg * lit;
            cb = cwb * lit;
            const n2 = ndh * ndh;
            const n4 = n2 * n2;
            const n16 = n4 * n4 * n4 * n4;
            const sp = (n16 * n16 * 0.9 + n4 * 0.08) * 255 * wetK * WET[tk] * 0.8;
            cr += sp;
            cg += sp;
            cb += sp;
          }
          const a = (cov * 255) | 0;
          px32[row + pxi] =
            (a << 24) | (Math.min(255, cb) << 16) | (Math.min(255, cg) << 8) | Math.min(255, cr);
        }
      }
      bctx.putImageData(img, 0, 0);
    };

    // Rim: the top ellipse, the opening and the inner wall
    const drawTop = () => {
      const Hs = H * S;
      const off = wobAt(1) * S;
      const rx = prof[NP - 1] * S;
      const ty = baseY - Hs;
      const x = cx + off;
      const glazed = finishing && fin > 0.15;
      const fire = finishing ? clamp(fin / 0.22, 0, 1) : 0;
      const body = mixc(clay.wet, clay.fired, fire);
      const topc = glazed ? mixc(body, glaze.brk, clamp((fin - 0.15) / 0.2, 0, 1)) : body;
      const tg = ctx.createLinearGradient(x - rx, ty - rx * K, x + rx, ty + rx * K);
      tg.addColorStop(0, rgb(mixc(topc, [255, 250, 240], 0.18)));
      tg.addColorStop(1, rgb(mixc(topc, [0, 0, 0], 0.25)));
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.ellipse(x, ty, rx, rx * K, 0, 0, TAU);
      ctx.fill();
      const wallF = clamp(WALL / prof[NP - 1], 0.12, 0.55);
      const ir = rx * (1 - wallF) * ease.outCubic(open);
      if (ir > 1) {
        const inner = glazed ? mixc(glaze.pool, [0, 0, 0], 0.25) : mixc(body, [0, 0, 0], 0.55);
        const ig = ctx.createLinearGradient(x - ir, ty, x + ir, ty);
        ig.addColorStop(0, rgb(mixc(inner, [0, 0, 0], 0.45)));
        ig.addColorStop(0.6, rgb(inner));
        ig.addColorStop(1, rgb(mixc(inner, [255, 245, 230], 0.12)));
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.ellipse(x, ty + ir * K * 0.15, ir, ir * K, 0, 0, TAU);
        ctx.fill();
        // Shadow on the inner rim
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = Math.max(1, ir * 0.05);
        ctx.beginPath();
        ctx.ellipse(x, ty + ir * K * 0.15, ir, ir * K, 0, Math.PI * 1.05, Math.PI * 1.95);
        ctx.stroke();
      }
      // Wet highlight in front of the rim
      ctx.strokeStyle = glazed ? 'rgba(255,252,244,0.7)' : 'rgba(255,248,236,0.35)';
      ctx.lineWidth = Math.max(1, S * 0.018);
      ctx.beginPath();
      ctx.ellipse(x, ty, rx * 0.985, rx * K * 0.94, 0, Math.PI * 0.62, Math.PI * 0.9);
      ctx.stroke();
    };

    const drawMarks = () => {
      // Clay marks on the wheel turn with it
      for (let k = 0; k < 5; k++) {
        const a = theta + (k * TAU) / 5 + k * 0.7;
        const rr = Rw * (0.72 + 0.05 * (k % 3));
        const x = cx + Math.sin(a) * rr;
        const y = baseY + Math.cos(a) * rr * K;
        const w = Math.cos(a) * 0.5 + 0.5;
        ctx.fillStyle = rgb(mixc(clay.wet, [30, 24, 20], 0.3), 0.35 + 0.3 * w);
        ctx.beginPath();
        ctx.ellipse(x, y, Rw * 0.07 * (0.5 + 0.5 * Math.abs(Math.cos(a))), Rw * 0.018, 0, 0, TAU);
        ctx.fill();
      }
    };

    const drawBase = () => {
      // Contact shadow under the clay and a ring of slurry
      const r0 = prof[0] * S;
      const off = wobAt(0) * S;
      const sg = ctx.createRadialGradient(cx + off, baseY, r0 * 0.6, cx + off, baseY, r0 * 1.25);
      sg.addColorStop(0, 'rgba(10,8,6,0.5)');
      sg.addColorStop(1, 'rgba(10,8,6,0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(cx + off, baseY, r0 * 1.25, r0 * 1.25 * K, 0, 0, TAU);
      ctx.fill();
    };

    const drawPads = () => {
      for (const q of ptrs.values()) {
        const uc = clamp((baseY - q.y) / (H * S), 0, 1);
        const y = baseY - uc * H * S;
        const r = R(uc) * S;
        const off = wobAt(uc) * S;
        for (const sd of [-1, 1]) {
          const x = cx + off + sd * (r + S * 0.06);
          const g = ctx.createRadialGradient(x, y, 0, x, y, S * 0.2);
          g.addColorStop(0, 'rgba(239,232,220,0.28)');
          g.addColorStop(1, 'rgba(239,232,220,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.ellipse(x, y, S * 0.14, S * 0.2, sd * 0.2, 0, TAU);
          ctx.fill();
        }
      }
    };

    const drawDrops = (dt) => {
      const floor = baseY + Rw * K * 1.2;
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.vy += 900 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (d.y > floor) d.life -= dt * 6;
        if (d.life <= 0) {
          drops.splice(i, 1);
          continue;
        }
        ctx.fillStyle = rgb(mixc(clay.wet, [20, 16, 12], 0.15), 0.85 * d.life);
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, TAU);
        ctx.fill();
      }
    };

    const stopLoop = loop((dt) => {
      if (finishing) {
        fin = Math.min(1.2, fin + dt / 1.35);
        omega = lerp(omega, SPIN * 0.18, 1 - Math.exp(-dt * 1.5));
        sound?.slow(omega / SPIN);
        wob *= Math.exp(-dt * 4);
      } else {
        const [level, press] = shape(dt);
        H += (Ht - H) * (1 - Math.exp(-dt * 6));
        if (ptrs.size) {
          sound?.set(level, 180 + 820 * level);
          squelchT -= dt;
          if (press > 0.25 && squelchT <= 0) {
            sound?.squelch(0.3 + 0.6 * press);
            squelchT = rand(0.18, 0.5);
          }
          // Off-center clay bumps the hand once per turn
          bumpT += (omega * dt) / Math.PI;
          if (bumpT >= 1) {
            bumpT -= 1;
            api.haptic(wob > 0.02 ? 8 : 3);
          }
        } else {
          sound?.set(0, 300);
        }
        if (H >= H_GOAL || work > 20) finish();
      }
      theta += omega * dt;

      renderClay();
      v.clear();
      drawMarks();
      drawBase();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(buf, bx, by, BW * cs, BH * cs);
      drawTop();
      if (!finishing) drawPads();
      drawDrops(dt);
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
