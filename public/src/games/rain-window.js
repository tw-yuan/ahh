import { makeCanvas, loop, onPointer, clamp, lerp, rand, seeded, reducedMotion, audioContext, audioOut } from '../kit.js';

// Rain on the window: a window at night. Hold the cloud to make it rain and drag it over different objects; rain sounds different on each one.
// Drops on the glass merge into bigger drops and run down the window. Filling the bucket finishes the game.
// Free play: the cloud drifts to wherever you press; shaking the cloud hard sets off a rumble of thunder.

const TOP = 76;
const BOTTOM = 28;
const RATE = 110; // raindrops per second
const FILL = 1 / 340; // water level each drop adds to the bucket
const MAX_BEADS = 170;

let noiseBuf = null;
const getNoise = (ac) => {
  if (noiseBuf?.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
};

export default {
  id: 'rain-window',
  label: 'Rain on the window',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 20a7 7 0 0 1 1-13.9A9 9 0 0 1 32 8a6 6 0 0 1 2 12z"/><path d="M16 26l-2 5M24 26l-2 5M32 26l-2 5" opacity=".6"/><path d="M12 44v-6h10v6M12 41h10" opacity=".45"/><path d="M30 38l1.5 6h7l1.5-6z"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const seed = (Math.random() * 1e9) | 0;

    let u = 90;
    let baseY = 0;
    let horizonY = 0;
    const cloud = { x: 0, y: 0, w: 160, h: 66, tx: 0, ty: 0, minY: 0, maxY: 0, vx: 0, squash: 0, sprite: null };
    let win = null; // window: frame and glass
    let umb = null;
    let pud = null;
    let plant = null;
    let bucket = null;
    let bg = null;
    let room = null;
    let trail = null;
    let tctx = null;

    let drops = [];
    let splashes = [];
    let ripples = [];
    let beads = [];
    let level = 0;
    let rain = 0; // rain intensity 0–1
    let holding = 0;
    const grabs = new Map();
    let flash = 0;
    let thunderAt = -10;
    let turns = [];
    let lastDir = 0;
    let spawnAcc = 0;
    let fadeAcc = 0;
    let tokens = 8;
    let ends = [];
    let hiss = null;
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    let time = 0;
    let dirty = true;

    /* ---------- Sound ---------- */

    const ac = audioContext();
    const pan = (x) => clamp((x / v.w) * 2 - 1, -1, 1) * 0.6;
    // Start a short sound: check the state, limit the rate and cap the number of simultaneous voices
    const voice = (x, dur, force = false) => {
      if (ac.state !== 'running') return null;
      const now = ac.currentTime;
      ends = ends.filter((e) => e > now);
      if (!force && (tokens < 1 || ends.length >= 16)) return null;
      tokens = Math.max(0, tokens - 1);
      ends.push(now + dur);
      const p = ac.createStereoPanner();
      p.pan.value = pan(x);
      p.connect(audioOut());
      setTimeout(() => p.disconnect(), dur * 1000 + 300);
      return { t: now + 0.002, out: p };
    };
    const burst = (vo, type, f, q, g, dur, at = 0) => {
      const s = ac.createBufferSource();
      s.buffer = getNoise(ac);
      const fl = ac.createBiquadFilter();
      fl.type = type;
      fl.frequency.value = f;
      fl.Q.value = q;
      const e = ac.createGain();
      const t = vo.t + at;
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(g, t + 0.0008);
      e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(fl).connect(e).connect(vo.out);
      s.start(t, Math.random() * 1.5, dur + 0.02);
    };
    const tone = (vo, f0, f1, g, attack, dur, at = 0) => {
      const o = ac.createOscillator();
      const t = vo.t + at;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + attack + dur);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(g, t + attack);
      e.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
      o.connect(e).connect(vo.out);
      o.start(t);
      o.stop(t + attack + dur + 0.03);
    };
    // Bubble: f0 ≈ 3/r, pitch slides up
    const bubble = (vo, f0, g) => tone(vo, f0, f0 * rand(1.12, 1.3), g, 0.01, 0.08);

    const sounds = {
      ground(x) {
        const vo = voice(x, 0.03);
        if (vo) burst(vo, 'highpass', 900, 0.7, rand(0.05, 0.16), rand(0.006, 0.014));
      },
      glass(x) {
        const vo = voice(x, 0.03);
        if (!vo) return;
        burst(vo, 'bandpass', rand(1700, 2400), 3, rand(0.12, 0.3), 0.012);
        burst(vo, 'highpass', 9000, 0.7, rand(0.06, 0.14), 0.004);
      },
      umbrella(x) {
        const vo = voice(x, 0.06);
        if (!vo) return;
        burst(vo, 'lowpass', rand(500, 750), 0.8, rand(0.25, 0.45), 0.035);
        tone(vo, rand(150, 190), 100, 0.12, 0.002, 0.03);
      },
      leaf(x) {
        const vo = voice(x, 0.04);
        if (!vo) return;
        burst(vo, 'bandpass', rand(1200, 2000), 1.3, rand(0.14, 0.26), 0.016);
        burst(vo, 'lowpass', 380, 0.7, 0.08, 0.02);
      },
      puddle(x) {
        const vo = voice(x, 0.1);
        if (!vo) return;
        if (Math.random() < 0.45) bubble(vo, rand(400, 1400), rand(0.08, 0.16));
        else burst(vo, 'bandpass', rand(900, 1600), 1, rand(0.06, 0.12), 0.012);
      },
      bucket(x, rim) {
        const vo = voice(x, 0.2);
        if (!vo) return;
        if (rim || level < 0.06) {
          // Empty bucket: a ding from the metal bottom
          const f = rand(2100, 2500);
          [1, 1.58, 2.31].forEach((r, i) => tone(vo, f * r, f * r, [0.09, 0.05, 0.03][i], 0.001, 160 / (f * r)));
          burst(vo, 'highpass', 4000, 0.7, 0.08, 0.004);
          return;
        }
        // Air column in the bucket: f ≈ c / 4L; the fuller it is, the higher the pitch
        const L = (1 - level) * 0.28 + 0.025;
        const fa = clamp(343 / (4 * L), 250, 3400);
        burst(vo, 'bandpass', fa, 12, rand(0.25, 0.4), 0.05);
        if (Math.random() < 0.35) bubble(vo, rand(700, 1500), 0.09);
      },
    };

    const thunder = () => {
      if (ac.state !== 'running') return;
      const t = ac.currentTime;
      const s = ac.createBufferSource();
      s.buffer = getNoise(ac);
      s.loop = true;
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 140;
      lp.Q.value = 0.8;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.9, t + 0.12);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.6);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
      s.connect(lp).connect(g).connect(audioOut());
      s.start(t, Math.random());
      s.stop(t + 2.3);
      setTimeout(() => g.disconnect(), 2600);
      api.haptic([20, 40, 30]);
    };

    /* ---------- Layout and background ---------- */

    const layout = () => {
      const W = v.w;
      const H = v.h;
      const portrait = H > W * 1.1;
      u = Math.min(W / 4.4, (H - TOP - BOTTOM) / (portrait ? 5.4 : 2.9), 150);
      baseY = H - BOTTOM - 0.18 * u;
      horizonY = baseY - 0.45 * u;
      cloud.w = clamp(Math.min(W * 0.32, u * 2.1, (H - TOP) * 0.48), 120, 250);
      cloud.h = cloud.w * 0.42;
      cloud.minY = TOP + cloud.w * 0.3;
      cloud.maxY = cloud.minY + (portrait ? 0.9 * u : 0.22 * u);
      const objTop = baseY - 1.45 * u;

      // Window
      let ww;
      let wh;
      let wy;
      if (portrait) {
        ww = Math.min(W * 0.64, 3.2 * u);
        const y0 = cloud.maxY + cloud.h * 0.3;
        wh = Math.min((objTop - y0) * 0.86, ww * 1.3);
        wy = y0 + (objTop - y0 - wh) * 0.45;
      } else {
        ww = Math.min(W * 0.34, 3.2 * u);
        wy = cloud.minY + cloud.w * 0.3;
        wh = horizonY - 0.2 * u - wy;
      }
      const wx = W / 2 - ww / 2;
      const fr = clamp(0.09 * u, 6, 14);
      win = { x: wx, y: wy, w: ww, h: wh, fr, gx: wx + fr, gy: wy + fr, gw: ww - fr * 2, gh: wh - fr * 2, mul: fr * 0.6 };

      const xs = portrait
        ? { umb: 0.22, pud: 0.44, plant: 0.62, bucket: 0.875 }
        : { umb: 0.13, pud: 0.5, plant: 0.3, bucket: 0.82 };
      const R = 0.6 * u;
      const tilt = -0.26;
      const hx = W * xs.umb + 0.18 * u;
      const shaft = 1.05 * u;
      umb = { R, tilt, hx, hy: baseY, cx: hx + Math.sin(-tilt) * -shaft, cy: baseY - Math.cos(tilt) * shaft, bump: 0, drip: 0 };
      pud = { x: W * xs.pud, y: baseY - 0.04 * u, rx: portrait ? 0.82 * u : 1.1 * u, ry: 0.13 * u };
      const px = W * xs.plant;
      const potH = 0.42 * u;
      const old = plant?.leaves;
      plant = {
        x: px,
        potW: 0.46 * u,
        potH,
        top: baseY - potH,
        leaves: (portrait ? [-2.42, -2, -1.6, -1.22, -0.84] : [-2.55, -2.05, -1.62, -1.2, -0.68]).map((a, i) => {
          const rnd = seeded(seed + i * 31);
          const L = (portrait ? 0.55 + rnd() * 0.18 : 0.62 + rnd() * 0.25) * u;
          return {
            a: a + (rnd() - 0.5) * 0.15,
            L,
            wd: L * (0.3 + rnd() * 0.06),
            bx: px + Math.cos(a) * 0.32 * u,
            by: baseY - potH - Math.abs(Math.sin(a)) * 0.42 * u,
            da: old?.[i].da ?? 0,
            dv: old?.[i].dv ?? 0,
            load: old?.[i].load ?? 0,
          };
        }),
      };
      const bx = W * xs.bucket;
      bucket = { x: bx, y: baseY, top: baseY - 0.6 * u, rx: 0.39 * u, bx: 0.31 * u, ry: 0.15 * u, bump: 0 };

      if (!cloud.x) {
        cloud.x = cloud.tx = W / 2;
        cloud.y = cloud.ty = cloud.minY + (cloud.maxY - cloud.minY) * 0.3;
      }
      cloud.x = cloud.tx = clamp(cloud.x, cloud.w * 0.52, W - cloud.w * 0.52);
      cloud.y = cloud.ty = clamp(cloud.y, cloud.minY, cloud.maxY);

      renderRoom();
      renderBg();
      renderCloud();
      trail = document.createElement('canvas');
      trail.width = Math.max(1, Math.ceil(win.gw));
      trail.height = Math.max(1, Math.ceil(win.gh));
      tctx = trail.getContext('2d');
      beads = [];
      drops = [];
      dirty = true;
    };

    // Warm room behind the window (drawn at low resolution and scaled up, like looking through wet glass)
    const renderRoom = () => {
      const { gw, gh } = win;
      const k = 0.3;
      const c = document.createElement('canvas');
      c.width = Math.max(4, Math.ceil(gw * k));
      c.height = Math.max(4, Math.ceil(gh * k));
      const g = c.getContext('2d');
      g.scale(k, k);
      const base = g.createRadialGradient(gw * 0.35, gh * 0.62, 0, gw * 0.5, gh * 0.5, Math.max(gw, gh) * 0.85);
      base.addColorStop(0, '#f0c48a');
      base.addColorStop(0.35, '#c48450');
      base.addColorStop(0.75, '#6b3f26');
      base.addColorStop(1, '#3a2418');
      g.fillStyle = base;
      g.fillRect(0, 0, gw, gh);
      // Curtains
      for (const side of [0, 1]) {
        const cw = gw * 0.2;
        const x0 = side ? gw - cw : 0;
        const cg = g.createLinearGradient(x0, 0, x0 + cw, 0);
        for (let i = 0; i <= 6; i++) cg.addColorStop(i / 6, i % 2 ? 'rgba(120,70,52,0.92)' : 'rgba(80,44,34,0.95)');
        g.fillStyle = cg;
        g.fillRect(x0, 0, cw, gh);
      }
      // Desk lamp
      const lx = gw * 0.36;
      const ly = gh * 0.56;
      const lg = g.createRadialGradient(lx, ly, 0, lx, ly, gw * 0.28);
      lg.addColorStop(0, 'rgba(255,244,220,1)');
      lg.addColorStop(0.2, 'rgba(255,214,150,0.7)');
      lg.addColorStop(1, 'rgba(255,190,120,0)');
      g.fillStyle = lg;
      g.fillRect(0, 0, gw, gh);
      g.fillStyle = 'rgba(60,34,22,0.9)';
      g.beginPath();
      g.moveTo(lx - gw * 0.08, ly - gh * 0.02);
      g.lineTo(lx + gw * 0.08, ly - gh * 0.02);
      g.lineTo(lx + gw * 0.05, ly - gh * 0.14);
      g.lineTo(lx - gw * 0.05, ly - gh * 0.14);
      g.closePath();
      g.fill();
      g.fillRect(lx - 2, ly, 4, gh * 0.3);
      // Silhouette of a potted plant
      g.fillStyle = 'rgba(40,24,16,0.75)';
      const px = gw * 0.68;
      const py = gh * 0.86;
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i - 2.5) * 0.38;
        g.beginPath();
        g.ellipse(px + Math.cos(a) * gh * 0.1, py - gh * 0.12 + Math.sin(a) * gh * 0.08, gh * 0.11, gh * 0.04, a, 0, Math.PI * 2);
        g.fill();
      }
      g.fillRect(px - gw * 0.05, py - gh * 0.04, gw * 0.1, gh * 0.2);
      // Bokeh
      const rnd = seeded(seed + 5);
      for (let i = 0; i < 7; i++) {
        g.beginPath();
        g.arc(rnd() * gw, rnd() * gh * 0.6, (0.03 + rnd() * 0.05) * gw, 0, Math.PI * 2);
        g.fillStyle = `rgba(255,220,170,${0.08 + rnd() * 0.1})`;
        g.fill();
      }
      room = c;
    };

    const renderBg = () => {
      const W = v.w;
      const H = v.h;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(W * dpr);
      c.height = Math.ceil(H * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      // Wall: dark wood paneling
      g.fillStyle = '#211e1c';
      g.fillRect(0, 0, W, horizonY);
      const bh = clamp(0.2 * u, 14, 28);
      for (let y = horizonY; y > -bh; y -= bh) {
        const gr = g.createLinearGradient(0, y - bh, 0, y);
        gr.addColorStop(0, 'rgba(255,240,220,0.035)');
        gr.addColorStop(0.85, 'rgba(0,0,0,0)');
        gr.addColorStop(1, 'rgba(0,0,0,0.35)');
        g.fillStyle = gr;
        g.fillRect(0, y - bh, W, bh);
      }
      // Window light falling on the wall
      const cx = win.x + win.w / 2;
      const cy = win.y + win.h / 2;
      const spill = g.createRadialGradient(cx, cy, Math.min(win.w, win.h) * 0.3, cx, cy, Math.max(win.w, win.h) * 1.1);
      spill.addColorStop(0, 'rgba(240,170,100,0.2)');
      spill.addColorStop(1, 'rgba(240,170,100,0)');
      g.fillStyle = spill;
      g.fillRect(0, 0, W, horizonY);
      // Ground: wet flagstones
      const gr = g.createLinearGradient(0, horizonY, 0, H);
      gr.addColorStop(0, '#1b1a19');
      gr.addColorStop(1, '#121110');
      g.fillStyle = gr;
      g.fillRect(0, horizonY, W, H - horizonY);
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.fillRect(0, horizonY, W, 3);
      g.strokeStyle = 'rgba(255,255,255,0.03)';
      g.lineWidth = 1;
      for (let y = horizonY + 0.16 * u, i = 1; y < H; y += 0.16 * u * (1 + i * 0.35), i++) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(W, y);
        g.stroke();
      }
      // Reflection of the window light on the ground
      g.save();
      g.translate(cx, horizonY);
      g.scale((win.w * 0.5) / 100, ((H - horizonY) * 0.95) / 100);
      const ref = g.createRadialGradient(0, 0, 0, 0, 0, 100);
      ref.addColorStop(0, 'rgba(240,170,100,0.24)');
      ref.addColorStop(1, 'rgba(240,170,100,0)');
      g.fillStyle = ref;
      g.fillRect(-100, 0, 200, 100);
      g.restore();
      // Window frame and sill
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 18;
      g.shadowOffsetY = 8;
      g.fillStyle = '#3a2c22';
      g.fillRect(win.x, win.y, win.w, win.h);
      g.restore();
      const fg = g.createLinearGradient(win.x, win.y, win.x + win.w, win.y + win.h);
      fg.addColorStop(0, '#5a4535');
      fg.addColorStop(1, '#2f241c');
      g.fillStyle = fg;
      g.fillRect(win.x, win.y, win.w, win.h);
      g.drawImage(room, win.gx, win.gy, win.gw, win.gh);
      const glass = g.createLinearGradient(win.gx, win.gy, win.gx + win.gw, win.gy + win.gh);
      glass.addColorStop(0, 'rgba(255,255,255,0.08)');
      glass.addColorStop(0.4, 'rgba(255,255,255,0.02)');
      glass.addColorStop(0.42, 'rgba(255,255,255,0.07)');
      glass.addColorStop(1, 'rgba(0,0,0,0.12)');
      g.fillStyle = glass;
      g.fillRect(win.gx, win.gy, win.gw, win.gh);
      const sillH = clamp(0.1 * u, 7, 15);
      g.fillStyle = '#4b392c';
      g.fillRect(win.x - sillH, win.y + win.h, win.w + sillH * 2, sillH);
      g.fillStyle = 'rgba(255,220,180,0.25)';
      g.fillRect(win.x - sillH, win.y + win.h, win.w + sillH * 2, 1.5);
      g.fillStyle = 'rgba(0,0,0,0.4)';
      g.fillRect(win.x - sillH, win.y + win.h + sillH, win.w + sillH * 2, 3);
      // Puddle: reflects the window light
      g.save();
      g.beginPath();
      g.ellipse(pud.x, pud.y, pud.rx, pud.ry, 0, 0, Math.PI * 2);
      g.fillStyle = '#0d0c0c';
      g.fill();
      g.clip();
      g.save();
      g.translate(0, pud.y + pud.ry);
      g.scale(1, (-2 * pud.ry) / win.gh);
      g.globalAlpha = 0.55;
      g.drawImage(room, win.gx, 0, win.gw, win.gh);
      g.restore();
      g.save();
      g.translate(pud.x, pud.y);
      g.scale(1, pud.ry / pud.rx);
      const pr = g.createRadialGradient(0, 0, pud.rx * 0.4, 0, 0, pud.rx);
      pr.addColorStop(0, 'rgba(10,9,8,0)');
      pr.addColorStop(1, 'rgba(10,9,8,0.85)');
      g.fillStyle = pr;
      g.fillRect(-pud.rx, -pud.rx, pud.rx * 2, pud.rx * 2);
      g.restore();
      g.restore();
      g.beginPath();
      g.ellipse(pud.x, pud.y, pud.rx, pud.ry, 0, Math.PI * 1.05, Math.PI * 1.95);
      g.strokeStyle = 'rgba(255,230,200,0.12)';
      g.lineWidth = 1;
      g.stroke();
      // Object shadows
      for (const [x, rx] of [[umb.hx, 0.4 * u], [plant.x, 0.36 * u], [bucket.x, 0.4 * u]]) {
        g.save();
        g.translate(x, baseY);
        g.scale(1, 0.18);
        const sh = g.createRadialGradient(0, 0, 0, 0, 0, rx);
        sh.addColorStop(0, 'rgba(0,0,0,0.5)');
        sh.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = sh;
        g.beginPath();
        g.arc(0, 0, rx, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      const vig = g.createRadialGradient(W / 2, H * 0.5, Math.min(W, H) * 0.35, W / 2, H * 0.5, Math.max(W, H) * 0.8);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.5)');
      g.fillStyle = vig;
      g.fillRect(0, 0, W, H);
      bg = c;
    };

    const renderCloud = () => {
      const { w } = cloud;
      const sw = w * 1.3;
      const sh = w * 0.9;
      const ox = sw / 2;
      const oy = sh * 0.52;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(sw * dpr);
      c.height = Math.ceil(sh * dpr);
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);
      const puffs = [
        [-0.4, 0.1, 0.15], [-0.21, 0.12, 0.2], [0, 0.14, 0.21], [0.21, 0.12, 0.19], [0.4, 0.1, 0.14],
        [-0.26, -0.03, 0.21], [0.02, -0.12, 0.27], [0.26, -0.02, 0.2], [-0.1, -0.02, 0.2], [0.14, 0.02, 0.2],
      ];
      for (const [px, py, pr] of puffs) {
        const x = px * w;
        const y = py * w;
        const r = pr * w;
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, 'rgba(98,93,88,1)');
        gr.addColorStop(0.84, 'rgba(92,88,83,1)');
        gr.addColorStop(1, 'rgba(92,88,83,0)');
        g.fillStyle = gr;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
      // Top edge lit by the moon, bottom dark and flat
      g.globalCompositeOperation = 'source-atop';
      const lt = g.createLinearGradient(0, -0.4 * w, 0, 0.34 * w);
      lt.addColorStop(0, 'rgba(205,198,186,0.55)');
      lt.addColorStop(0.4, 'rgba(160,152,142,0.12)');
      lt.addColorStop(0.7, 'rgba(0,0,0,0.05)');
      lt.addColorStop(1, 'rgba(18,15,12,0.55)');
      g.fillStyle = lt;
      g.fillRect(-ox, -oy, sw, sh);
      for (const [px, py, pr] of puffs.slice(5)) {
        const x = px * w - pr * w * 0.3;
        const y = py * w - pr * w * 0.45;
        const hl = g.createRadialGradient(x, y, 0, x, y, pr * w * 0.7);
        hl.addColorStop(0, 'rgba(225,218,206,0.22)');
        hl.addColorStop(1, 'rgba(225,218,206,0)');
        g.fillStyle = hl;
        g.fillRect(x - pr * w, y - pr * w, pr * w * 2, pr * w * 2);
      }
      cloud.sprite = { c, w: sw, h: sh, ox, oy };
    };

    layout();
    const offResize = v.onResize(layout);
    removeHint = api.hint({ x: cloud.x, y: cloud.y, toX: bucket.x, toY: cloud.y });

    /* ---------- Where raindrops land ---------- */

    const inLeaf = (lf, x, y) => {
      const a = lf.a + lf.da;
      const dx = x - lf.bx;
      const dy = y - lf.by;
      const s = dx * Math.cos(a) + dy * Math.sin(a);
      const t = -dx * Math.sin(a) + dy * Math.cos(a);
      if (s < lf.L * 0.12 || s > lf.L) return false;
      return Math.abs(t) < (lf.wd / 2) * Math.sin((Math.PI * s) / lf.L) + 2;
    };
    const leafTip = (lf) => {
      const a = lf.a + lf.da;
      return [lf.bx + Math.cos(a) * lf.L, lf.by + Math.sin(a) * lf.L];
    };
    const inUmbrella = (x, y) => {
      const dx = x - umb.cx;
      const dy = y - umb.cy;
      const c = Math.cos(-umb.tilt);
      const s = Math.sin(-umb.tilt);
      const lx = dx * c - dy * s;
      const ly = dx * s + dy * c;
      if (Math.abs(lx) > umb.R || ly > 0) return false;
      return ly > -0.62 * umb.R * Math.sqrt(1 - (lx / umb.R) ** 2) - 3;
    };
    const waterY = () => lerp(bucket.y - 0.07 * u, bucket.top, level);

    const spawn = () => {
      const x = cloud.x + (Math.random() - 0.5) * cloud.w * 0.72;
      const y = cloud.y + cloud.w * 0.22 + rand(-4, 4);
      const d = { x, y, vy: rand(0.85, 1.1) * clamp(v.h * 1.5, 900, 1500), glass: 0, floor: baseY - rand(0, 0.32) * u };
      if (Math.abs(x - bucket.x) < bucket.rx * 1.04) d.floor = Infinity; // drops within the bucket's range are left to the bucket
      // Half of the drops in front of the window hit the glass
      if (x > win.gx && x < win.gx + win.gw && Math.random() < 0.5) {
        const y0 = Math.max(win.gy + 4, y + 8);
        if (y0 < win.gy + win.gh - 4) d.glass = rand(y0, win.gy + win.gh - 4);
      }
      drops.push(d);
    };

    const splash = (x, y, n, sp = 1, col = 0) => {
      if (splashes.length > 140) return;
      for (let i = 0; i < n; i++) {
        splashes.push({ x, y, vx: rand(-60, 60) * sp, vy: rand(-170, -60) * sp, life: rand(0.18, 0.3), t: 0, col });
      }
    };
    const ripple = (x, y, max, k, a = 0.35) => {
      if (ripples.length > 40) ripples.shift();
      ripples.push({ x, y, r: 1, max, k, t: 0, a });
    };

    const addBead = (x, y, r) => {
      for (const b of beads) {
        if ((b.x - x) ** 2 + (b.y - y) ** 2 < (b.r + r) ** 2) {
          b.r = Math.sqrt(b.r * b.r + r * r);
          return;
        }
      }
      if (beads.length >= MAX_BEADS) {
        let mi = 0;
        for (let i = 1; i < beads.length; i++) if (beads[i].r < beads[mi].r) mi = i;
        beads.splice(mi, 1);
      }
      beads.push({ x, y, r, vy: 0, wob: rand(0, 6) });
    };

    const land = (d) => {
      const x = d.x;
      if (d.glass) {
        addBead(x, d.glass, rand(0.8, 1.9) * (u / 90));
        sounds.glass(x);
        return;
      }
      if (d.hit === 'leaf') {
        const lf = d.leaf;
        const down = Math.cos(lf.a) >= 0 ? 1 : -1;
        lf.dv += down * rand(0.6, 1.4);
        lf.load += 0.035;
        if (lf.load >= 1) {
          lf.load = 0;
          lf.dv += down * 7;
          const [tx, ty] = leafTip(lf);
          for (let i = 0; i < 7; i++) drops.push({ x: tx + rand(-2, 2), y: ty + i * 9, vy: rand(150, 320), glass: 0, floor: baseY - rand(0, 0.2) * u, slow: 1 });
          const vo = voice(tx, 0.3, true);
          if (vo) for (let i = 0; i < 4; i++) burst(vo, 'bandpass', rand(1300, 2600), 2, 0.12, 0.02, i * 0.05);
        }
        splash(x, d.y, 2, 0.6);
        sounds.leaf(x);
        return;
      }
      if (d.hit === 'umbrella') {
        umb.bump = 1;
        umb.drip += 0.12;
        splash(x, d.y, 2, 0.8);
        sounds.umbrella(x);
        return;
      }
      if (d.hit === 'bucket') {
        level = Math.min(1, level + FILL);
        ripple(x, waterY(), 0.12 * u, 0.3, 0.45);
        splash(x, d.y, 2, 0.5);
        sounds.bucket(x, false);
        bucket.bump = 1;
        return;
      }
      if (d.hit === 'rim') {
        splash(x, d.y, 3, 0.8);
        sounds.bucket(x, true);
        return;
      }
      // Ground or puddle
      const inPud = ((x - pud.x) / pud.rx) ** 2 + ((d.y - pud.y) / pud.ry) ** 2 < 1;
      if (inPud) {
        ripple(x, d.y, rand(0.1, 0.2) * u, 0.32);
        splash(x, d.y, 2, 0.6, 1);
        sounds.puddle(x);
      } else {
        splash(x, d.y, 3, 0.9);
        sounds.ground(x);
      }
    };

    const step = (dt) => {
      dt = clamp(dt || 0, 0, 0.05);
      // The cloud follows the finger
      const k = 1 - Math.exp(-dt / 0.09);
      const px = cloud.x;
      cloud.x = lerp(cloud.x, cloud.tx, k);
      cloud.y = lerp(cloud.y, cloud.ty, k);
      const vx = (cloud.x - px) / Math.max(dt, 0.001);
      cloud.vx = vx;
      // Shaking the cloud: three quick back-and-forth swings within one second set off thunder
      const dir = Math.abs(vx) > 900 ? Math.sign(vx) : 0;
      if (dir && dir !== lastDir) {
        turns.push(time);
        lastDir = dir;
      }
      turns = turns.filter((t) => time - t < 1.1);
      if (turns.length >= 4 && time - thunderAt > 5) {
        thunderAt = time;
        turns = [];
        thunder();
        if (!reducedMotion) flash = 1;
      }

      rain = holding ? Math.min(1, rain + dt / 0.15) : Math.max(0, rain - dt / 0.5);
      cloud.squash = lerp(cloud.squash, holding ? 1 : 0, 1 - Math.exp(-dt / 0.12));
      if (hiss) {
        // Base rain sound: the timbre changes with what is under the cloud
        const under = cloud.x > win.gx && cloud.x < win.gx + win.gw ? 3600 : Math.abs(cloud.x - umb.cx) < umb.R ? 1000 : 1800;
        hiss.set(rain * 0.5, under);
      }
      tokens = Math.min(10, tokens + dt * 45);

      if (rain > 0.05) {
        spawnAcc += dt * RATE * rain;
        while (spawnAcc >= 1) {
          spawnAcc--;
          spawn();
        }
      }

      const wy = waterY();
      const next = [];
      for (const d of drops) {
        d.y += d.vy * dt;
        if (d.slow) d.vy += 2400 * dt;
        let done = false;
        if (d.glass) {
          done = d.y >= d.glass;
        } else {
          if (!d.slow && d.y > plant.top - 1.4 * u && d.y < plant.top) {
            for (const lf of plant.leaves) {
              if (inLeaf(lf, d.x, d.y)) {
                d.hit = 'leaf';
                d.leaf = lf;
                done = true;
                break;
              }
            }
          }
          if (!done && !d.slow && d.y > umb.cy - umb.R && inUmbrella(d.x, d.y)) {
            d.hit = 'umbrella';
            done = true;
          }
          if (!done && Math.abs(d.x - bucket.x) < bucket.rx * 1.04 && d.y >= bucket.top) {
            if (Math.abs(d.x - bucket.x) < bucket.rx * 0.9) {
              if (d.y >= wy) {
                d.hit = 'bucket';
                done = true;
              }
            } else {
              d.hit = 'rim';
              done = true;
            }
          }
          if (!done && d.y >= d.floor) done = true;
        }
        if (done) land(d);
        else next.push(d);
      }
      drops = next;

      // Water dripping from the umbrella's edge
      if (umb.drip >= 1) {
        umb.drip -= 1;
        const side = Math.random() < 0.5 ? -1 : 1;
        const c = Math.cos(umb.tilt);
        const s = Math.sin(umb.tilt);
        const lx = side * umb.R * 0.98;
        drops.push({ x: umb.cx + lx * c, y: umb.cy + lx * s + 2, vy: 120, glass: 0, floor: baseY - rand(0, 0.2) * u, slow: 1 });
      }
      umb.bump = Math.max(0, umb.bump - dt / 0.1);
      bucket.bump = Math.max(0, bucket.bump - dt / 0.12);

      for (const lf of plant.leaves) {
        const w0 = Math.PI * 2 * 2.2;
        lf.dv += (-w0 * w0 * lf.da - 2 * 0.18 * w0 * lf.dv) * dt;
        lf.da = clamp(lf.da + lf.dv * dt, -0.6, 0.6);
        lf.load = Math.max(0, lf.load - dt * 0.02);
      }

      for (const sp of splashes) {
        sp.t += dt;
        sp.vy += 900 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
      }
      splashes = splashes.filter((sp) => sp.t < sp.life);
      for (const r of ripples) r.t += dt / 0.6;
      ripples = ripples.filter((r) => r.t < 1);

      // Drops on the glass: once large enough they run down, absorbing drops in their path and leaving a trail
      const k2 = u / 90;
      const slideR = 2.1 * k2;
      const bottom = win.gy + win.gh;
      // Trails fade slowly (subtract a bit more each time so 8-bit alpha does not get stuck)
      fadeAcc += dt;
      if (fadeAcc > 0.25) {
        fadeAcc = 0;
        tctx.globalCompositeOperation = 'destination-out';
        tctx.fillStyle = 'rgba(0,0,0,0.09)';
        tctx.fillRect(0, 0, trail.width, trail.height);
        tctx.globalCompositeOperation = 'source-over';
      }
      tctx.strokeStyle = 'rgba(255,236,210,0.26)';
      tctx.lineCap = 'round';
      for (const b of beads) {
        if (b.r < slideR) continue;
        const vmax = 60 + (b.r - slideR) * 90;
        b.vy = Math.min(vmax, b.vy + 400 * dt);
        b.wob += dt * 3;
        const ox = b.x;
        const oy = b.y;
        b.y += b.vy * dt;
        b.x += Math.sin(b.wob) * 6 * dt;
        b.r = Math.max(slideR * 0.8, b.r - dt * 0.3 * k2);
        tctx.lineWidth = b.r * 1.1;
        tctx.beginPath();
        tctx.moveTo(ox - win.gx, oy - win.gy);
        tctx.lineTo(b.x - win.gx, b.y - win.gy);
        tctx.stroke();
        if (Math.random() < dt * 2.5) beads.push({ x: ox, y: oy, r: rand(0.5, 0.9) * k2, vy: 0, wob: 0 });
        for (const o of beads) {
          if (o !== b && o.r > 0 && (o.x - b.x) ** 2 + (o.y - b.y) ** 2 < (o.r + b.r) ** 2 && o.y > b.y - b.r) {
            b.r = Math.sqrt(b.r * b.r + o.r * o.r * 0.8);
            o.r = 0;
          }
        }
        if (b.y > bottom - b.r) b.r = 0;
      }
      if (beads.some((b) => b.r === 0)) beads = beads.filter((b) => b.r > 0);

      flash = Math.max(0, flash - dt / 0.35);
      return drops.length || splashes.length || ripples.length || rain > 0 || beads.some((b) => b.r >= slideR) || flash > 0 || Math.abs(cloud.x - cloud.tx) > 0.3 || Math.abs(cloud.y - cloud.ty) > 0.3 || umb.bump > 0 || plant.leaves.some((l) => Math.abs(l.da) > 0.002 || Math.abs(l.dv) > 0.01);
    };

    /* ---------- Drawing ---------- */

    const drawUmbrella = () => {
      const { R } = umb;
      ctx.save();
      ctx.translate(umb.cx, umb.cy);
      ctx.rotate(umb.tilt);
      // Umbrella handle
      const sh = 1.05 * u;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#2b2522';
      ctx.lineWidth = Math.max(2, 0.035 * u);
      ctx.beginPath();
      ctx.moveTo(0, -0.55 * R);
      ctx.lineTo(0, sh - 0.14 * u);
      ctx.stroke();
      ctx.strokeStyle = '#7b5536';
      ctx.lineWidth = Math.max(3, 0.06 * u);
      ctx.beginPath();
      ctx.moveTo(0, sh - 0.3 * u);
      ctx.lineTo(0, sh - 0.12 * u);
      ctx.arc(0.09 * u, sh - 0.12 * u, 0.09 * u, Math.PI, 0, true);
      ctx.stroke();
      // Umbrella canopy
      const sq = 1 - 0.03 * umb.bump;
      ctx.scale(1, sq);
      const n = 6;
      const tips = Array.from({ length: n + 1 }, (_, i) => -R + (2 * R * i) / n);
      ctx.beginPath();
      ctx.ellipse(0, 0, R, 0.62 * R, 0, Math.PI, Math.PI * 2);
      for (let i = n; i > 0; i--) ctx.quadraticCurveTo((tips[i] + tips[i - 1]) / 2, -0.1 * R, tips[i - 1], 0);
      ctx.closePath();
      const cg = ctx.createLinearGradient(-R, -0.6 * R, R, 0);
      cg.addColorStop(0, '#d4877c');
      cg.addColorStop(0.45, '#a85d54');
      cg.addColorStop(1, '#6e3a35');
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = 'rgba(40,15,12,0.35)';
      ctx.lineWidth = 1.2;
      for (let i = 1; i < n; i++) {
        ctx.beginPath();
        ctx.moveTo(0, -0.62 * R);
        ctx.quadraticCurveTo(tips[i] * 0.85, -0.5 * R, tips[i], 0);
        ctx.stroke();
      }
      // Wet highlights
      ctx.beginPath();
      ctx.ellipse(-0.2 * R, -0.38 * R, 0.5 * R, 0.2 * R, -0.4, Math.PI * 1.05, Math.PI * 1.7);
      ctx.strokeStyle = 'rgba(255,225,210,0.35)';
      ctx.lineWidth = 0.05 * R;
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#2b2522';
      ctx.beginPath();
      ctx.moveTo(-0.02 * u, -0.6 * R);
      ctx.lineTo(0, -0.6 * R - 0.1 * u);
      ctx.lineTo(0.02 * u, -0.6 * R);
      ctx.fill();
      ctx.restore();
    };

    const drawPlant = () => {
      const { x, potW, potH, top } = plant;
      // Leaves and stems
      for (const lf of plant.leaves) {
        const a = lf.a + lf.da;
        const [tx, ty] = leafTip(lf);
        ctx.strokeStyle = '#3e5a37';
        ctx.lineWidth = Math.max(1.5, 0.025 * u);
        ctx.beginPath();
        ctx.moveTo(x, top + 2);
        ctx.quadraticCurveTo(lf.bx, (top + lf.by) / 2, lf.bx, lf.by);
        ctx.stroke();
        const nx = -Math.sin(a);
        const ny = Math.cos(a);
        const mx = lf.bx + Math.cos(a) * lf.L * 0.45;
        const my = lf.by + Math.sin(a) * lf.L * 0.45;
        const w = lf.wd * 0.65;
        ctx.beginPath();
        ctx.moveTo(lf.bx, lf.by);
        ctx.quadraticCurveTo(mx + nx * w, my + ny * w, tx, ty);
        ctx.quadraticCurveTo(mx - nx * w, my - ny * w, lf.bx, lf.by);
        const lg = ctx.createLinearGradient(mx + nx * w, my + ny * w, mx - nx * w, my - ny * w);
        lg.addColorStop(0, '#3c5c38');
        lg.addColorStop(0.5, '#5d8452');
        lg.addColorStop(1, '#2c4429');
        ctx.fillStyle = lg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(190,220,170,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lf.bx, lf.by);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        // Water pooled on the leaves
        if (lf.load > 0.15) {
          ctx.beginPath();
          ctx.ellipse(lf.bx + Math.cos(a) * lf.L * 0.4, lf.by + Math.sin(a) * lf.L * 0.4, lf.L * 0.12 * lf.load, lf.wd * 0.12 * lf.load, a, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(220,235,220,0.35)';
          ctx.fill();
        }
      }
      // Clay pot
      ctx.beginPath();
      ctx.moveTo(x - potW / 2, top);
      ctx.lineTo(x + potW / 2, top);
      ctx.lineTo(x + potW * 0.38, baseY);
      ctx.lineTo(x - potW * 0.38, baseY);
      ctx.closePath();
      const pg = ctx.createLinearGradient(x - potW / 2, 0, x + potW / 2, 0);
      pg.addColorStop(0, '#6b3b28');
      pg.addColorStop(0.35, '#a8603f');
      pg.addColorStop(1, '#4d2a1d');
      ctx.fillStyle = pg;
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(x - potW / 2, top + potH * 0.2, potW, 2);
      ctx.fillStyle = '#b36a47';
      ctx.fillRect(x - potW * 0.53, top - 2, potW * 1.06, potH * 0.2);
      ctx.fillStyle = 'rgba(255,220,190,0.2)';
      ctx.fillRect(x - potW * 0.53, top - 2, potW * 1.06, 1.5);
    };

    const drawBucket = () => {
      const b = bucket;
      const { x, top, rx, bx, ry } = b;
      const y = b.y;
      // Handle
      ctx.beginPath();
      ctx.ellipse(x, top, rx * 1.02, 0.5 * u, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.strokeStyle = '#6f6c66';
      ctx.lineWidth = Math.max(1.5, 0.02 * u);
      ctx.stroke();
      // Bucket body
      ctx.beginPath();
      ctx.moveTo(x - rx, top);
      ctx.lineTo(x - bx, y);
      ctx.ellipse(x, y, bx, ry * 0.8, 0, Math.PI, 0, true);
      ctx.lineTo(x + rx, top);
      ctx.ellipse(x, top, rx, ry, 0, 0, Math.PI, false);
      ctx.closePath();
      const mg = ctx.createLinearGradient(x - rx, 0, x + rx, 0);
      mg.addColorStop(0, '#45443f');
      mg.addColorStop(0.22, '#8d8b84');
      mg.addColorStop(0.34, '#b9b6ad');
      mg.addColorStop(0.5, '#7a7872');
      mg.addColorStop(0.8, '#55534e');
      mg.addColorStop(1, '#3a3935');
      ctx.fillStyle = mg;
      ctx.fill();
      for (const k of [0.3, 0.7]) {
        const yy = lerp(top, y, k);
        const r = lerp(rx, bx, k);
        ctx.beginPath();
        ctx.ellipse(x, yy, r, ry * 0.9, 0, 0.1, Math.PI - 0.1);
        ctx.strokeStyle = 'rgba(0,0,0,0.3)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(x, yy + 1.5, r, ry * 0.9, 0, 0.1, Math.PI - 0.1);
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // Bucket rim and water surface
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(x, top, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#1c1b19';
      ctx.fill();
      ctx.clip();
      ctx.fillStyle = 'rgba(120,118,110,0.35)';
      ctx.beginPath();
      ctx.ellipse(x, top + ry * 0.4, rx * 0.96, ry, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      if (level > 0.01) {
        const wy = waterY();
        const wr = lerp(bx, rx, level);
        const wg = ctx.createLinearGradient(x - wr, wy, x + wr, wy);
        wg.addColorStop(0, '#22302f');
        wg.addColorStop(0.4, '#4b5953');
        wg.addColorStop(0.52, '#a2845c');
        wg.addColorStop(0.62, '#4f5b54');
        wg.addColorStop(1, '#1d2726');
        ctx.beginPath();
        ctx.ellipse(x, wy, wr, ry * lerp(0.85, 1, level), 0, 0, Math.PI * 2);
        ctx.fillStyle = wg;
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(x - wr * 0.2, wy - ry * 0.3, wr * 0.35, ry * 0.18, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,210,160,0.18)';
        ctx.fill();
        for (const r of ripples) {
          if (r.k !== 0.3) continue;
          ctx.beginPath();
          ctx.ellipse(r.x, r.y, r.max * r.t + 1, (r.max * r.t + 1) * 0.3, 0, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(255,230,200,${r.a * (1 - r.t)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      ctx.restore();
      ctx.beginPath();
      ctx.ellipse(x, top, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = '#a19e96';
      ctx.lineWidth = Math.max(1.5, 0.025 * u);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(x, top, rx, ry, 0, Math.PI * 0.2, Math.PI * 0.8);
      ctx.strokeStyle = 'rgba(255,250,240,0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const drawBeads = () => {
      const k = u / 90;
      ctx.save();
      ctx.beginPath();
      ctx.rect(win.gx, win.gy, win.gw, win.gh);
      ctx.clip();
      ctx.globalCompositeOperation = 'screen';
      ctx.drawImage(trail, win.gx, win.gy, win.gw, win.gh);
      ctx.globalCompositeOperation = 'source-over';
      // Drops: a dark edge, light shining through underneath, a small highlight at the upper left
      ctx.beginPath();
      for (const b of beads) {
        ctx.moveTo(b.x + b.r, b.y);
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(40,22,12,0.4)';
      ctx.fill();
      ctx.beginPath();
      for (const b of beads) {
        if (b.r < 0.9 * k) continue;
        ctx.moveTo(b.x + b.r * 0.6, b.y + b.r * 0.25);
        ctx.arc(b.x, b.y + b.r * 0.25, b.r * 0.6, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(255,226,180,0.55)';
      ctx.fill();
      ctx.beginPath();
      for (const b of beads) {
        if (b.r < 1.4 * k) continue;
        const hr = Math.max(0.5, b.r * 0.22);
        ctx.moveTo(b.x - b.r * 0.35 + hr, b.y - b.r * 0.4);
        ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.4, hr, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(255,255,250,0.8)';
      ctx.fill();
      ctx.restore();
      // Window muntins
      const { gx, gy, gw, gh, mul } = win;
      ctx.fillStyle = '#3d2f25';
      ctx.fillRect(gx + gw / 2 - mul / 2, gy, mul, gh);
      ctx.fillRect(gx, gy + gh * 0.45 - mul / 2, gw, mul);
      ctx.fillStyle = 'rgba(255,220,180,0.12)';
      ctx.fillRect(gx + gw / 2 - mul / 2, gy, 1, gh);
      ctx.fillRect(gx, gy + gh * 0.45 - mul / 2, gw, 1);
    };

    const drawRain = () => {
      const len = clamp(v.h * 0.022, 10, 22);
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (const d of drops) {
        if (d.slow) continue;
        ctx.moveTo(d.x, d.y - len);
        ctx.lineTo(d.x, d.y);
      }
      ctx.strokeStyle = 'rgba(205,210,214,0.28)';
      ctx.stroke();
      // Rain streaks in front of the window, lit by the window light
      ctx.beginPath();
      for (const d of drops) {
        if (d.slow || d.x < win.x || d.x > win.x + win.w || d.y < win.y || d.y - len > win.y + win.h) continue;
        ctx.moveTo(d.x, d.y - len);
        ctx.lineTo(d.x, d.y);
      }
      ctx.strokeStyle = 'rgba(255,222,180,0.35)';
      ctx.stroke();
      ctx.beginPath();
      for (const d of drops) {
        if (!d.slow) continue;
        ctx.moveTo(d.x + 1.6, d.y);
        ctx.arc(d.x, d.y, 1.6, 0, Math.PI * 2);
      }
      for (const s of splashes) {
        const r = 1.2 * (1 - s.t / s.life) + 0.4;
        ctx.moveTo(s.x + r, s.y);
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(220,225,228,0.55)';
      ctx.fill();
    };

    const draw = () => {
      ctx.drawImage(bg, 0, 0, v.w, v.h);
      drawBeads();
      // Puddle ripples
      for (const r of ripples) {
        if (r.k === 0.3) continue;
        const rr = r.max * r.t + 1;
        ctx.beginPath();
        ctx.ellipse(r.x, r.y, rr, rr * r.k, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,220,180,${r.a * (1 - r.t)})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      drawPlant();
      drawUmbrella();
      drawBucket();
      drawRain();
      // Cloud
      const sp = cloud.sprite;
      const sq = reducedMotion ? 0 : cloud.squash;
      const tiltC = reducedMotion ? 0 : clamp(cloud.vx / 4000, -0.12, 0.12);
      ctx.save();
      ctx.translate(cloud.x, cloud.y);
      ctx.rotate(tiltC);
      ctx.scale(1 + 0.04 * sq, 1 - 0.06 * sq);
      ctx.drawImage(sp.c, -sp.ox, -sp.oy, sp.w, sp.h);
      if (rain > 0) {
        ctx.globalAlpha = 0.25 * rain;
        ctx.globalCompositeOperation = 'multiply';
        ctx.drawImage(sp.c, -sp.ox, -sp.oy, sp.w, sp.h);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      if (flash > 0) {
        ctx.fillStyle = `rgba(235,235,245,${0.14 * flash})`;
        ctx.fillRect(0, 0, v.w, v.h);
      }
    };

    /* ---------- Interaction ---------- */

    const updateTarget = () => {
      if (!grabs.size) return;
      const g = [...grabs.values()].pop();
      cloud.tx = clamp(g.x + g.ox, cloud.w * 0.52, v.w - cloud.w * 0.52);
      cloud.ty = clamp(g.y + g.oy, cloud.minY, cloud.maxY);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (!hiss) hiss = api.sfx.hiss({ type: 'lowpass', freq: 1800, q: 0.5 });
        // Pressing on the cloud grabs it; pressing elsewhere makes the cloud drift to above the finger
        const onCloud = Math.abs(p.x - cloud.x) < cloud.w * 0.55 && Math.abs(p.y - cloud.y) < cloud.h * 0.7;
        grabs.set(p.id, { x: p.x, y: p.y, ox: onCloud ? cloud.x - p.x : 0, oy: onCloud ? cloud.y - p.y : 0 });
        holding = grabs.size;
        updateTarget();
        api.haptic(6);
        dirty = true;
      },
      move(p, held) {
        if (!held || !grabs.has(p.id)) return;
        const g = grabs.get(p.id);
        g.x = p.x;
        g.y = p.y;
        updateTarget();
      },
      up(p) {
        grabs.delete(p.id);
        holding = grabs.size;
      },
    });

    const stopLoop = loop((dt) => {
      time += dt;
      const active = step(dt);
      if (!finished && level >= 1) {
        finished = true;
        ripple(bucket.x, bucket.top, 0.3 * u, 0.3, 0.6);
        for (let i = 0; i < 6; i++) {
          const side = i % 2 ? 1 : -1;
          drops.push({ x: bucket.x + side * bucket.rx * rand(0.95, 1.05), y: bucket.top + i * 6, vy: rand(80, 200), glass: 0, floor: baseY - rand(0, 0.1) * u, slow: 1 });
        }
        api.haptic([10, 40, 14]);
        doneTimer = setTimeout(() => {
          api.done();
          holding = 0;
          grabs.clear();
        }, 450);
      }
      if (!active && !dirty) return;
      dirty = false;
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
