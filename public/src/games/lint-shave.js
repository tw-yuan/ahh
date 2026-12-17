import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Fabric shaver: drag the shaver over pilled knit fabric. Pills get sucked away to reveal clean, bright knit, and the clear lint box slowly fills up. Remove 90% to finish.

const TOP = 76;
const SIDE = 16;
const GOAL = 0.9;
const TAU = Math.PI * 2;

const COLORS = [
  [196, 146, 52], // mustard yellow
  [40, 120, 116], // teal
  [158, 50, 70], // cranberry
  [66, 118, 78], // forest green
  [68, 98, 150], // gray blue
];

const rgb = (c, a = 1, k = 1) => `rgba(${clamp(c[0] * k, 0, 255) | 0},${clamp(c[1] * k, 0, 255) | 0},${clamp(c[2] * k, 0, 255) | 0},${a})`;
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

/* ---------- Sound ---------- */

let bufs = null;
function buffers(ac) {
  if (bufs?.ac === ac) return bufs;
  const sr = ac.sampleRate;
  const pink = ac.createBuffer(1, sr * 2, sr);
  const d = pink.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < d.length; i++) {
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
  const white = ac.createBuffer(1, sr, sr);
  const wd = white.getChannelData(0);
  for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
  bufs = { ac, pink, white };
  return bufs;
}

// Motor: a 160–200Hz sawtooth through a low-pass + a little airflow noise; fabric friction is a separate track
function motorVoice(ac, out, b) {
  const master = ac.createGain();
  master.gain.value = 0;
  master.connect(out);
  const osc = ac.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.value = 90;
  const osc2 = ac.createOscillator();
  osc2.type = 'sawtooth';
  osc2.frequency.value = 90;
  osc2.detune.value = 9;
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 700;
  lp.Q.value = 1.4;
  const og = ac.createGain();
  og.gain.value = 0.11;
  osc.connect(lp);
  osc2.connect(lp);
  lp.connect(og).connect(master);
  const ns = ac.createBufferSource();
  ns.buffer = b.white;
  ns.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1500;
  bp.Q.value = 0.7;
  const ng = ac.createGain();
  ng.gain.value = 0.035;
  ns.connect(bp).connect(ng).connect(master);
  const rs = ac.createBufferSource();
  rs.buffer = b.pink;
  rs.loop = true;
  const rbp = ac.createBiquadFilter();
  rbp.type = 'bandpass';
  rbp.frequency.value = 1800;
  rbp.Q.value = 0.9;
  const rg = ac.createGain();
  rg.gain.value = 0;
  rs.connect(rbp).connect(rg).connect(out);
  osc.start();
  osc2.start();
  ns.start(0, rand(0, 0.9));
  rs.start(0, rand(0, 1.9));
  let on = false;
  const glide = (f, dur) => {
    const t = ac.currentTime;
    for (const o of [osc, osc2]) {
      o.frequency.cancelScheduledValues(t);
      o.frequency.setValueAtTime(o.frequency.value, t);
      o.frequency.linearRampToValueAtTime(f, t + dur);
    }
  };
  return {
    power(p) {
      if (p === on) return;
      on = p;
      const t = ac.currentTime;
      if (p) {
        glide(178, 0.16);
        master.gain.setTargetAtTime(0.5, t, 0.03);
      } else {
        glide(70, 0.25);
        master.gain.setTargetAtTime(0, t, 0.07);
        rg.gain.setTargetAtTime(0, t, 0.05);
      }
    },
    set(sp, load) {
      if (!on) return;
      const t = ac.currentTime;
      // When it hits pills, the motor slows a little and the sound gets brighter
      for (const o of [osc, osc2]) o.frequency.setTargetAtTime(178 - load * 16, t, 0.05);
      lp.frequency.setTargetAtTime(700 + load * 500, t, 0.05);
      rg.gain.setTargetAtTime(Math.sqrt(sp) * 0.22, t, 0.04);
      rbp.frequency.setTargetAtTime(1500 + sp * 1200, t, 0.05);
    },
    stop() {
      master.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      rg.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      setTimeout(() => {
        try { osc.stop(); osc2.stop(); ns.stop(); rs.stop(); } catch {}
        master.disconnect();
        rg.disconnect();
      }, 220);
    },
  };
}

/* ---------- Fabric ---------- */

// One V-shaped stitch: two slanted strands of yarn, bright in the middle and dark at the sides, with fine fibers on top
function stitchSprite(col, sw, sh, res, k) {
  const w = sw * 1.5;
  const h = sh * 1.7;
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * res);
  c.height = Math.ceil(h * res);
  const g = c.getContext('2d');
  g.scale(res, res);
  for (const s of [-1, 1]) {
    g.save();
    g.translate(w / 2 + s * sw * 0.22, h * 0.48);
    g.rotate(-s * 0.5);
    const rx = sw * 0.28;
    const ry = sh * 0.78;
    const gr = g.createLinearGradient(-rx, 0, rx, 0);
    gr.addColorStop(0, rgb(col, 1, 0.62 * k));
    gr.addColorStop(0.42, rgb(col, 1, 1.12 * k));
    gr.addColorStop(0.6, rgb(col, 1, 1.02 * k));
    gr.addColorStop(1, rgb(col, 1, 0.58 * k));
    g.fillStyle = gr;
    g.beginPath();
    g.ellipse(0, 0, rx, ry, 0, 0, TAU);
    g.fill();
    // Yarn twist
    g.strokeStyle = rgb(col, 0.35, 0.7 * k);
    g.lineWidth = 0.6;
    for (let i = -2; i <= 2; i++) {
      g.beginPath();
      g.moveTo(-rx * 0.8, i * ry * 0.32 - ry * 0.12);
      g.lineTo(rx * 0.8, i * ry * 0.32 + ry * 0.12);
      g.stroke();
    }
    g.strokeStyle = rgb(col, 0.4, 1.35 * k);
    g.lineWidth = 0.5;
    g.beginPath();
    g.moveTo(-rx * 0.1, -ry * 0.7);
    g.lineTo(rx * 0.05, ry * 0.7);
    g.stroke();
    g.restore();
  }
  return c;
}

function drawKnit(g, W, H, col, sw, sh, res) {
  g.fillStyle = rgb(col, 1, 0.42);
  g.fillRect(0, 0, W, H);
  const sprites = [0.9, 0.97, 1.03].map((k) => stitchSprite(col, sw, sh, res, k));
  const cols = Math.ceil(W / sw) + 1;
  const rows = Math.ceil(H / sh) + 2;
  // Subtle light and dark variation in the fabric itself
  for (let j = -1; j < rows; j++) {
    for (let i = -1; i < cols; i++) {
      const x = i * sw + rand(-0.3, 0.3);
      const y = j * sh + rand(-0.3, 0.3);
      g.drawImage(sprites[Math.floor(Math.random() * 3)], x - sw * 0.25, y - sh * 0.35, sw * 1.5, sh * 1.7);
    }
  }
  // Light comes from the upper left
  const lt = g.createLinearGradient(0, 0, W, H);
  lt.addColorStop(0, 'rgba(255,240,220,0.1)');
  lt.addColorStop(0.6, 'rgba(0,0,0,0)');
  lt.addColorStop(1, 'rgba(0,0,0,0.18)');
  g.fillStyle = lt;
  g.fillRect(0, 0, W, H);
}

// Pill: a matte, irregular ball of tangled fine fibers, with a few stray fibers at the edge and a shadow at the lower right
function pillSprite(col, fab, res) {
  const S = 32;
  const c = document.createElement('canvas');
  c.width = c.height = Math.ceil(S * res);
  const g = c.getContext('2d');
  g.scale(res, res);
  const sh = g.createRadialGradient(17.5, 18.5, 2, 17.5, 18.5, 10.5);
  sh.addColorStop(0, 'rgba(0,0,0,0.5)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = sh;
  g.fillRect(0, 0, S, S);
  g.lineCap = 'round';
  for (let i = 0; i < 14; i++) {
    const a = rand(0, TAU);
    const r1 = rand(9, 13.5);
    g.strokeStyle = rgb(col, rand(0.3, 0.6), rand(0.85, 1.1));
    g.lineWidth = rand(0.4, 0.7);
    g.beginPath();
    g.moveTo(16 + Math.cos(a) * 6, 16 + Math.sin(a) * 6);
    g.quadraticCurveTo(16 + Math.cos(a + 0.4) * r1 * 0.75, 16 + Math.sin(a + 0.4) * r1 * 0.75, 16 + Math.cos(a + rand(-0.3, 0.5)) * r1, 16 + Math.sin(a + rand(-0.3, 0.5)) * r1);
    g.stroke();
  }
  const blob = new Path2D();
  for (let i = 0; i <= 14; i++) {
    const a = (i / 14) * TAU;
    const r = 7.6 * rand(0.84, 1.08);
    if (i) blob.lineTo(16 + Math.cos(a) * r, 16 + Math.sin(a) * r); else blob.moveTo(16 + r, 16);
  }
  g.fillStyle = rgb(col, 1, 0.86);
  g.fill(blob);
  g.save();
  g.clip(blob);
  for (let i = 0; i < 34; i++) {
    const fabric = i % 5 === 0;
    g.strokeStyle = fabric ? rgb(fab, 0.7, rand(0.9, 1.2)) : rgb(col, rand(0.5, 0.8), rand(0.72, 1.18));
    g.lineWidth = rand(0.5, 0.9);
    g.beginPath();
    g.arc(16 + rand(-6, 6), 16 + rand(-6, 6), rand(1.5, 4), rand(0, TAU), rand(0, TAU) + rand(1.5, 3));
    g.stroke();
  }
  const lt = g.createRadialGradient(12, 11, 0, 16, 16, 10);
  lt.addColorStop(0, 'rgba(255,250,240,0.22)');
  lt.addColorStop(0.6, 'rgba(255,250,240,0)');
  lt.addColorStop(1, 'rgba(0,0,0,0.25)');
  g.fillStyle = lt;
  g.fillRect(0, 0, S, S);
  g.restore();
  return c;
}

export default {
  id: 'lint-shave',
  label: 'Fabric shaver',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="11"/><circle cx="18" cy="18" r="5.5" opacity=".5"/><path d="M26 26l10 10a4 4 0 0 0 6-6L32 20"/><circle cx="9" cy="39" r="2" opacity=".5"/><circle cx="17" cy="42" r="1.6" opacity=".5"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const bottom = 24 + safeInsets().bottom;
    const col = COLORS[Math.floor(Math.random() * COLORS.length)];
    const pillCol = mix(col, [214, 208, 198], 0.5);
    const hazeCol = mix(col, [200, 194, 186], 0.62);

    const availW = () => v.w - SIDE * 2;
    const availH = () => v.h - TOP - bottom;
    const W = Math.round(clamp(availW(), 200, 760));
    const H = Math.round(clamp(availH(), 200, 900));
    const R = clamp(Math.min(W, H) * 0.095, 28, 46); // radius the cutter head can suck in from
    const RES = clamp(v.dpr, 1, 2);

    const mk = (s) => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(W * s);
      c.height = Math.ceil(H * s);
      const g = c.getContext('2d');
      g.setTransform(s, 0, 0, s, 0, 0);
      return [c, g];
    };
    const corner = (g) => {
      g.beginPath();
      g.roundRect(0, 0, W, H, 16);
      g.clip();
    };

    // Clean knit fabric
    const [knitC, knitG] = mk(RES);
    corner(knitG);
    const sw = clamp(Math.min(W, H) / 28, 11, 17);
    drawKnit(knitG, W, H, col, sw, sw * 0.78, RES);

    // Fabric shadow on the table (low res, drawn once)
    const SP = 50;
    const shadowC = document.createElement('canvas');
    shadowC.width = Math.ceil((W + SP * 2) / 4);
    shadowC.height = Math.ceil((H + SP * 2) / 4);
    {
      const g = shadowC.getContext('2d');
      g.scale(0.25, 0.25);
      g.shadowColor = 'rgba(0,0,0,0.6)';
      g.shadowBlur = 7;
      g.shadowOffsetY = 3;
      g.fillStyle = '#000';
      g.beginPath();
      g.roundRect(SP, SP + 4, W, H, 16);
      g.fill();
    }

    // Fuzzy haze layer: duller color, with fine fibers sticking out
    const HS = 0.5;
    const [hazeC, hazeG] = mk(RES * HS);
    corner(hazeG);
    hazeG.fillStyle = rgb(hazeCol, 0.5);
    hazeG.fillRect(0, 0, W, H);
    for (let i = 0; i < 14; i++) {
      const x = rand(0, W);
      const y = rand(0, H);
      const r = rand(40, 120);
      const gr = hazeG.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, rgb(hazeCol, 0.22, 1.08));
      gr.addColorStop(1, rgb(hazeCol, 0));
      hazeG.fillStyle = gr;
      hazeG.fillRect(x - r, y - r, r * 2, r * 2);
    }
    hazeG.lineCap = 'round';
    for (let i = 0; i < (W * H) / 60; i++) {
      const x = rand(0, W);
      const y = rand(0, H);
      const a = rand(0, TAU);
      const l = rand(3, 9);
      hazeG.strokeStyle = rgb(pillCol, rand(0.15, 0.4), rand(0.9, 1.25));
      hazeG.lineWidth = rand(0.5, 1);
      hazeG.beginPath();
      hazeG.moveTo(x, y);
      hazeG.quadraticCurveTo(x + Math.cos(a + 0.6) * l * 0.6, y + Math.sin(a + 0.6) * l * 0.6, x + Math.cos(a) * l, y + Math.sin(a) * l);
      hazeG.stroke();
    }
    hazeG.globalCompositeOperation = 'destination-out';

    // Pills: scatter them without overlap, mostly small
    const sprites = Array.from({ length: 6 }, () => pillSprite(pillCol, col, RES * 1.3));
    const [pillC, pillG] = mk(RES);
    corner(pillG);
    const pills = [];
    const PG = 24;
    const PX = Math.ceil(W / PG);
    const PY = Math.ceil(H / PG);
    const grid = Array.from({ length: PX * PY }, () => []);
    {
      const want = (W * H) / 230;
      for (let tries = 0; tries < want * 6 && pills.length < want; tries++) {
        const r = 2.4 + 4.4 * Math.random() ** 1.6;
        const x = rand(8, W - 8);
        const y = rand(8, H - 8);
        const gx = Math.floor(x / PG);
        const gy = Math.floor(y / PG);
        let ok = true;
        for (let j = gy - 1; j <= gy + 1 && ok; j++) {
          for (let i = gx - 1; i <= gx + 1 && ok; i++) {
            if (i < 0 || j < 0 || i >= PX || j >= PY) continue;
            for (const q of grid[j * PX + i]) {
              if (Math.hypot(q.x - x, q.y - y) < (q.r + r) * 1.7 + 1) {
                ok = false;
                break;
              }
            }
          }
        }
        if (!ok) continue;
        const p = { x, y, r, s: Math.floor(Math.random() * sprites.length), alive: true };
        pills.push(p);
        grid[gy * PX + gx].push(p);
      }
      for (const p of pills) {
        const s = (p.r / 8) * 32;
        pillG.drawImage(sprites[p.s], p.x - s / 2, p.y - s / 2, s, s);
      }
      pillG.globalCompositeOperation = 'destination-out';
    }

    // Soft-edged brush (for erasing the haze)
    const brush = document.createElement('canvas');
    brush.width = brush.height = 64;
    {
      const g = brush.getContext('2d');
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(0,0,0,1)');
      gr.addColorStop(0.72, 'rgba(0,0,0,0.95)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
    }

    // Coverage grid
    const CS = R * 0.5;
    const GX = Math.ceil(W / CS);
    const GY = Math.ceil(H / CS);
    const clean = new Uint8Array(GX * GY);
    let cleanCount = 0;
    const total = pills.length;
    let taken = 0;

    /* ---------- Layout: fixed world size, scaled or rotated 90 degrees ---------- */
    let k = 1;
    let rot = false;
    let cx = 0;
    let cy = 0;
    let dirty = true;
    let touched = false;
    let removeHint = null;
    let headSprite = null;
    const toScreen = (x, y) => (rot
      ? { x: cx - (y - H / 2) * k, y: cy + (x - W / 2) * k }
      : { x: cx + (x - W / 2) * k, y: cy + (y - H / 2) * k });
    const toWorld = (p) => (rot
      ? { x: W / 2 + (p.y - cy) / k, y: H / 2 - (p.x - cx) / k }
      : { x: W / 2 + (p.x - cx) / k, y: H / 2 + (p.y - cy) / k });
    const setWorld = () => {
      const d = v.dpr;
      if (rot) ctx.setTransform(0, d * k, -d * k, 0, d * (cx + (H * k) / 2), d * (cy - (W * k) / 2));
      else ctx.setTransform(d * k, 0, 0, d * k, d * (cx - (W * k) / 2), d * (cy - (H * k) / 2));
    };

    // Cutter guard: a metal disc with honeycomb holes that show the spinning blades underneath
    const buildHead = (rh) => {
      const s = Math.ceil(rh * 2 * v.dpr);
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext('2d');
      g.scale(s / (rh * 2), s / (rh * 2));
      g.translate(rh, rh);
      const m = g.createLinearGradient(-rh, -rh, rh, rh);
      m.addColorStop(0, '#e4e1da');
      m.addColorStop(0.5, '#a9a6a0');
      m.addColorStop(1, '#d2cfc8');
      g.fillStyle = m;
      g.beginPath();
      g.arc(0, 0, rh, 0, TAU);
      g.fill();
      g.globalCompositeOperation = 'destination-out';
      const hr = rh * 0.062;
      const sp = rh * 0.17;
      for (let row = -8; row <= 8; row++) {
        for (let i = -8; i <= 8; i++) {
          const x = i * sp + (row % 2 ? sp / 2 : 0);
          const y = row * sp * 0.866;
          if (Math.hypot(x, y) > rh * 0.84) continue;
          g.beginPath();
          g.arc(x, y, hr * (Math.hypot(x, y) < rh * 0.2 ? 0 : 1), 0, TAU);
          g.fill();
        }
      }
      g.globalCompositeOperation = 'source-over';
      g.strokeStyle = 'rgba(255,255,255,0.5)';
      g.lineWidth = rh * 0.03;
      g.beginPath();
      g.arc(0, 0, rh * 0.97, Math.PI * 0.9, Math.PI * 1.7);
      g.stroke();
      g.fillStyle = '#8c8984';
      g.beginPath();
      g.arc(0, 0, rh * 0.12, 0, TAU);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,0.6)';
      g.beginPath();
      g.arc(-rh * 0.03, -rh * 0.03, rh * 0.05, 0, TAU);
      g.fill();
      return c;
    };

    let pos = null; // shaver position (screen)
    const layout = () => {
      const aw = availW();
      const ah = availH();
      const k0 = Math.min(aw / W, ah / H);
      const k1 = Math.min(aw / H, ah / W);
      rot = k1 > k0 * 1.15;
      k = Math.max(0.2, rot ? k1 : k0);
      cx = v.w / 2;
      cy = TOP + ah / 2;
      headSprite = buildHead(R * k * 0.86 * 0.82);
      if (!pos || !touched) {
        const p = toScreen(W * 0.78, H * 0.82);
        pos = { x: Math.min(p.x, v.w - R * k * 3.2), y: Math.min(p.y, v.h - bottom - R * k * 2.6) };
      }
      dirty = true;
      if (!touched) {
        removeHint?.();
        const a = toScreen(W * 0.2, H * 0.45);
        const b = toScreen(W * 0.8, H * 0.45);
        removeHint = api.hint({ x: a.x, y: a.y, toX: b.x, toY: b.y });
      }
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */
    let ac = null;
    let out = null;
    let B = null;
    let motor = null;
    let voices = 0;
    const ensureAudio = () => {
      if (motor) return;
      ac = audioContext();
      out = audioOut();
      B = buffers(ac);
      motor = motorVoice(ac, out, B);
    };
    // Each pill sucked in: a 10ms high-passed "snip"
    const snip = (when, gain) => {
      if (!ac || ac.state !== 'running' || voices >= 14) return;
      voices++;
      const t = ac.currentTime + when;
      const s = ac.createBufferSource();
      s.buffer = B.white;
      const f = ac.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = rand(3800, 5600);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.0006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.01);
      s.connect(f).connect(g).connect(out);
      s.start(t, Math.random() * 0.9);
      s.stop(t + 0.02);
      s.onended = () => {
        voices--;
        g.disconnect();
      };
    };

    /* ---------- Shaving ---------- */
    const sucked = []; // pills being sucked in
    let snipQ = 0;

    const shave = (x, y) => {
      hazeG.drawImage(brush, x - R * 1.05, y - R * 1.05, R * 2.1, R * 2.1);
      // Grid
      const i0 = Math.max(0, Math.floor((x - R) / CS));
      const i1 = Math.min(GX - 1, Math.floor((x + R) / CS));
      const j0 = Math.max(0, Math.floor((y - R) / CS));
      const j1 = Math.min(GY - 1, Math.floor((y + R) / CS));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = j * GX + i;
          if (clean[id]) continue;
          const px = Math.min((i + 0.5) * CS, W - 1) - x;
          const py = Math.min((j + 0.5) * CS, H - 1) - y;
          if (px * px + py * py <= R * R) {
            clean[id] = 1;
            cleanCount++;
          }
        }
      }
      // Pills
      const g0 = Math.max(0, Math.floor((x - R) / PG) - 1);
      const g1 = Math.min(PX - 1, Math.floor((x + R) / PG) + 1);
      const h0 = Math.max(0, Math.floor((y - R) / PG) - 1);
      const h1 = Math.min(PY - 1, Math.floor((y + R) / PG) + 1);
      for (let j = h0; j <= h1; j++) {
        for (let i = g0; i <= g1; i++) {
          for (const p of grid[j * PX + i]) {
            if (!p.alive || (p.x - x) ** 2 + (p.y - y) ** 2 > R * R) continue;
            p.alive = false;
            taken++;
            pillG.beginPath();
            pillG.arc(p.x, p.y, p.r * 1.85, 0, TAU);
            pillG.fill();
            sucked.push({ p, t: 0, life: rand(0.07, 0.13) });
            snipQ++;
          }
        }
      }
    };

    let pid = null;
    let last = null;
    let lastT = 0;
    let speed = 0;
    let lift = true;
    let load = 0;
    let spin = 0;
    let phase = 'play';
    let ft = 0;
    let doneTimer = 0;
    let buzzT = 0;
    const lint = []; // fine fuzz flying into the cutter head

    const sweep = (a, b) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (R * 0.25)));
      for (let s = 1; s <= n; s++) shave(lerp(a.x, b.x, s / n), lerp(a.y, b.y, s / n));
      dirty = true;
      if (phase === 'play' && cleanCount >= clean.length * GOAL) finish();
    };

    const finish = () => {
      phase = 'finish';
      ft = 0;
      api.sfx.swish({ dur: 0.5, gain: 0.25, from: 600, to: 2600 });
      doneTimer = setTimeout(() => api.done(), 420);
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        if (pid !== null) return;
        pid = p.id;
        ensureAudio();
        motor.power(true);
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        lift = false;
        pos = { x: p.x, y: p.y };
        lastT = e.timeStamp;
        last = toWorld(p);
        api.haptic(6);
        if (phase === 'play') sweep(last, last);
      },
      move(p, held, e) {
        if (!held && e.pointerType === 'mouse' && pid === null) {
          pos = { x: p.x, y: p.y };
          lift = true;
          dirty = true;
          return;
        }
        if (!held || p.id !== pid) return;
        const dt = Math.max(1, e.timeStamp - lastT) / 1000;
        lastT = e.timeStamp;
        speed = lerp(speed, Math.min(Math.hypot(p.x - pos.x, p.y - pos.y) / dt, 3000), 0.3);
        pos = { x: p.x, y: p.y };
        const w = toWorld(p);
        if (phase === 'play') sweep(last, w);
        last = w;
        dirty = true;
      },
      up(p, e) {
        if (p.id !== pid) return;
        pid = null;
        lift = e.pointerType === 'mouse';
        motor?.power(false);
        dirty = true;
      },
    });

    /* ---------- Drawing ---------- */
    const drawDevice = () => {
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      const rh = R * k * 0.86; // cutter head radius on the body (a bit smaller than the suction range, so you can see pills get pulled in)
      const on = pid !== null;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      if (on && !reducedMotion) ctx.translate(rand(-0.4, 0.4), rand(-0.4, 0.4));
      const lean = clamp(speed / 3000, 0, 1) * 0.08;
      ctx.rotate(0.78 + lean);
      const L0 = rh * 0.55;
      const L1 = rh * 3.4;
      const hw = rh * 0.74;
      // Shadow
      const so = lift ? rh * 0.32 : rh * 0.14;
      ctx.save();
      ctx.rotate(-0.78 - lean);
      ctx.translate(so * 0.6, so);
      ctx.rotate(0.78 + lean);
      ctx.fillStyle = `rgba(0,0,0,${lift ? 0.26 : 0.36})`;
      ctx.beginPath();
      ctx.arc(0, 0, rh, 0, TAU);
      ctx.roundRect(L0, -hw, L1 - L0, hw * 2, hw);
      ctx.fill();
      ctx.restore();
      // Body
      const body = ctx.createLinearGradient(0, -hw, 0, hw);
      body.addColorStop(0, '#f1ece2');
      body.addColorStop(0.5, '#d9d2c5');
      body.addColorStop(1, '#a8a196');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.roundRect(L0, -hw, L1 - L0, hw * 2, hw);
      ctx.fill();
      // Grip (dark rubber) and power light
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(L0, -hw, L1 - L0, hw * 2, hw);
      ctx.clip();
      const grip = ctx.createLinearGradient(0, -hw, 0, hw);
      grip.addColorStop(0, '#4a4440');
      grip.addColorStop(1, '#25221f');
      ctx.fillStyle = grip;
      ctx.fillRect(rh * 2.35, -hw, L1, hw * 2);
      ctx.restore();
      ctx.fillStyle = on ? '#f0b46c' : '#6d5a46';
      ctx.beginPath();
      ctx.arc(rh * 2.75, 0, rh * 0.09, 0, TAU);
      ctx.fill();
      if (on) {
        ctx.fillStyle = 'rgba(240,180,108,0.25)';
        ctx.beginPath();
        ctx.arc(rh * 2.75, 0, rh * 0.2, 0, TAU);
        ctx.fill();
      }
      // Clear lint box: fuzz slowly fills it up
      const bx0 = rh * 0.95;
      const bx1 = rh * 2.2;
      const bh = hw * 0.78;
      ctx.fillStyle = 'rgba(40,40,44,0.55)';
      ctx.beginPath();
      ctx.roundRect(bx0, -bh, bx1 - bx0, bh * 2, bh * 0.45);
      ctx.fill();
      const fill = clamp(taken / Math.max(1, total), 0, 1) * 0.92 + (phase !== 'play' ? 0.08 : 0);
      if (fill > 0.01) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(bx0, -bh, bx1 - bx0, bh * 2, bh * 0.45);
        ctx.clip();
        const fx = bx1 - (bx1 - bx0) * fill;
        ctx.fillStyle = rgb(pillCol, 1, 0.92);
        ctx.beginPath();
        ctx.moveTo(bx1, -bh);
        for (let i = 0; i <= 8; i++) {
          const y = -bh + (bh * 2 * i) / 8;
          ctx.lineTo(fx + Math.sin(i * 2.3) * rh * 0.06, y);
        }
        ctx.lineTo(bx1, bh);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = rgb(pillCol, 0.6, 0.7);
        ctx.lineWidth = 0.7;
        for (let i = 0; i < 10; i++) {
          const x = lerp(fx, bx1, (i * 0.37) % 1);
          const y = -bh + ((i * 0.61) % 1) * bh * 2;
          ctx.beginPath();
          ctx.arc(x, y, rh * 0.08, i, i + 2.2);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      ctx.roundRect(bx0 + rh * 0.08, -bh + rh * 0.07, (bx1 - bx0) * 0.75, rh * 0.1, rh * 0.05);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx0, -bh, bx1 - bx0, bh * 2, bh * 0.45);
      ctx.stroke();
      // Outer ring of the cutter head
      const ring = ctx.createLinearGradient(-rh, -rh, rh, rh);
      ring.addColorStop(0, '#f4efe6');
      ring.addColorStop(1, '#9e978c');
      ctx.fillStyle = ring;
      ctx.beginPath();
      ctx.arc(0, 0, rh, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Under the guard: the fabric (already drawn on the lower layer) shows through the holes, plus the spinning blades
      const gr = rh * 0.82;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.beginPath();
      ctx.arc(0, 0, gr, 0, TAU);
      ctx.clip();
      ctx.fillStyle = 'rgba(20,18,16,0.25)';
      ctx.fill();
      ctx.rotate(spin);
      ctx.fillStyle = on ? 'rgba(60,58,55,0.35)' : 'rgba(60,58,55,0.75)';
      for (let i = 0; i < 3; i++) {
        ctx.rotate(TAU / 3);
        ctx.beginPath();
        ctx.moveTo(0, -gr * 0.08);
        ctx.lineTo(gr * 0.95, -gr * 0.2);
        ctx.lineTo(gr * 0.95, gr * 0.05);
        ctx.lineTo(0, gr * 0.08);
        ctx.fill();
      }
      if (on) {
        ctx.fillStyle = 'rgba(80,78,74,0.18)';
        ctx.beginPath();
        ctx.arc(0, 0, gr * 0.95, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      ctx.drawImage(headSprite, pos.x - gr, pos.y - gr, gr * 2, gr * 2);
    };

    const draw = () => {
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      v.clear();
      setWorld();
      ctx.drawImage(shadowC, -SP, -SP, W + SP * 2, H + SP * 2);
      ctx.drawImage(knitC, 0, 0, W, H);
      const fade = phase === 'play' ? 1 : Math.max(0, 1 - ft / 0.55);
      if (fade > 0) {
        ctx.globalAlpha = fade;
        ctx.drawImage(hazeC, 0, 0, W, H);
        ctx.drawImage(pillC, 0, 0, W, H);
        ctx.globalAlpha = 1;
      }
      // Pills being sucked in: shrink toward the cutter head center
      const hw = last ?? { x: W / 2, y: H / 2 };
      for (const s of sucked) {
        const q = s.t / s.life;
        const e = q * q;
        const x = lerp(s.p.x, hw.x, e);
        const y = lerp(s.p.y, hw.y, e);
        const sz = (s.p.r / 8) * 32 * (1 - q * 0.75);
        ctx.drawImage(sprites[s.p.s], x - sz / 2, y - sz / 2, sz, sz);
      }
      for (const f of lint) {
        ctx.strokeStyle = rgb(pillCol, 0.7 * (1 - f.t / f.life));
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(f.x, f.y);
        ctx.lineTo(f.x - f.vx * 0.02, f.y - f.vy * 0.02);
        ctx.stroke();
      }
      // Done: a sweep of light across the clean fabric
      if (phase !== 'play' && !reducedMotion && ft < 1.1) {
        const q = ft / 1.1;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(0, 0, W, H, 16);
        ctx.clip();
        const x = lerp(-W * 0.5, W * 1.5, q);
        const g = ctx.createLinearGradient(x - W * 0.3, 0, x + W * 0.3, H * 0.3);
        g.addColorStop(0, 'rgba(255,246,226,0)');
        g.addColorStop(0.5, 'rgba(255,246,226,0.28)');
        g.addColorStop(1, 'rgba(255,246,226,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }
      drawDevice();
    };

    /* ---------- Loop ---------- */
    const stopLoop = loop((dt) => {
      const held = pid !== null;
      speed *= Math.exp(-dt * (held ? 4 : 12));
      let anim = held;

      // Snip sounds: pills sucked in this frame play as a short series
      const n = Math.min(6, snipQ);
      for (let i = 0; i < n; i++) snip(i * rand(0.006, 0.014), 0.06 * 5 ** (Math.random() ** 1.5));
      load = lerp(load, Math.min(1, snipQ / 3), 0.3);
      snipQ = 0;
      motor?.set(clamp(speed / 1500, 0, 1), load);
      if (n) {
        buzzT -= dt;
        if (buzzT <= 0) {
          api.haptic(3);
          buzzT = 0.07;
        }
      }
      if (held) spin += dt * 40;

      for (let i = sucked.length - 1; i >= 0; i--) {
        const s = sucked[i];
        s.t += dt;
        if (s.t >= s.life) {
          sucked.splice(i, 1);
          if (lint.length < 40 && Math.random() < 0.5) {
            const a = rand(0, TAU);
            const hw = last ?? s.p;
            lint.push({ x: hw.x + Math.cos(a) * R * 1.2, y: hw.y + Math.sin(a) * R * 1.2, vx: -Math.cos(a) * 160, vy: -Math.sin(a) * 160, t: 0, life: 0.12 });
          }
        }
      }
      for (let i = lint.length - 1; i >= 0; i--) {
        const f = lint[i];
        f.t += dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        if (f.t >= f.life) lint.splice(i, 1);
      }
      if (sucked.length || lint.length) anim = true;
      if (phase === 'finish') {
        ft += dt;
        anim = true;
        if (ft > 1.2) phase = 'done';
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
      motor?.stop();
      v.destroy();
    };
  },
};
