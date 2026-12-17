import { makeCanvas, loop, onPointer, clamp, lerp, rand, seeded, reducedMotion, audioContext, audioOut } from '../kit.js';

// Tapping board with mixed materials: a wooden block, glass bottle, metal tin, plastic box and ceramic bowl sit on a table. Each tap strikes once; hold and slide to strike everything along the way.
// The game finishes once every object has been struck a few times (struck objects glow faintly); the table and wall make sounds too.
// Sound uses modal synthesis: a few exponentially decaying sines added together, with te = τd / f; τd sets which material it sounds like.

const TOP = 76;
const BOTTOM = 28;
const NEED = 3;
const MAX_VOICES = 14;
const AMBER = [230, 177, 126];

// r: mode ratios; a: mode gains; td: τd; hit: [excitation pulse center frequency, length in s, gain]
const MATS = {
  wood: { f: 300, r: [1, 1.58, 2.46], a: [1, 0.5, 0.26], td: [5.5, 3.4, 3], gain: 0.95, hit: [1800, 0.009, 0.4] },
  glass: { f: 1650, r: [1, 1.47, 2.37, 3.08], a: [0.75, 0.5, 0.32, 0.18], td: 126, gain: 0.42, hit: [6000, 0.003, 0.22] },
  metal: { f: 610, r: [1, 1.004, 1.53, 2.11, 2.117, 2.92, 3.74], a: [0.5, 0.42, 0.38, 0.3, 0.26, 0.18, 0.1], td: 447, gain: 0.3, hit: [4000, 0.004, 0.25], max: 2.4 },
  plastic: { f: 520, r: [1, 1.86, 3.1, 4.4], a: [1, 0.5, 0.28, 0.14], td: 9, gain: 0.75, hit: [2800, 0.006, 0.35] },
  ceramic: { f: 1080, r: [1, 1.006, 2.62, 2.635, 4.9], a: [0.6, 0.5, 0.36, 0.28, 0.14], td: 95, gain: 0.45, hit: [4800, 0.004, 0.25] },
  table: { f: 150, r: [1, 2.3, 3.9], a: [1, 0.45, 0.2], td: [4.5, 3, 3], gain: 0.8, hit: [1100, 0.012, 0.35] },
};

// Object size (in units of s), material, wobble frequency
const KINDS = {
  block: { mat: 'wood', w: 1.0, h: 0.8, hz: 4.2 },
  bottle: { mat: 'glass', w: 0.5, h: 1.6, hz: 2.6 },
  can: { mat: 'metal', w: 0.66, h: 0.98, hz: 3.4 },
  box: { mat: 'plastic', w: 1.08, h: 0.66, hz: 4 },
  bowl: { mat: 'ceramic', w: 1.14, h: 0.56, hz: 3.8 },
};

let noiseBuf = null;
const getNoise = (ac) => {
  if (noiseBuf?.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
};

const voices = [];
// m: material; k: pitch multiplier; e: where it was hit (0 center, 1 edge); vel: velocity
function strike(ac, m, k, e, vel) {
  const now = ac.currentTime;
  for (let i = voices.length - 1; i >= 0; i--) if (voices[i].end < now) voices.splice(i, 1);
  if (voices.length >= MAX_VOICES) voices.shift().g.gain.setTargetAtTime(0.0001, now, 0.012);
  const t = now + 0.002;
  const out = ac.createGain();
  out.gain.value = m.gain * vel;
  out.connect(audioOut());
  let end = t + 0.05;
  m.r.forEach((ratio, i) => {
    const f = m.f * k * ratio * (1 + (e - 0.5) * 0.008 * i);
    if (f > 15000) return;
    const te = (Array.isArray(m.td) ? m.td[i] : m.td) / f;
    // Hitting the center mainly excites the fundamental, hitting the edge brightens the higher modes; harder hits also bring out more high modes
    const shape = i === 0 ? lerp(1.1, 0.6, e) : lerp(0.65, 1.6, e) * Math.min(1.35, vel ** 0.8);
    const amp = m.a[i] * shape;
    const dur = Math.min(te * Math.log(amp / 1e-4), m.max ?? 3);
    const o = ac.createOscillator();
    o.frequency.value = f;
    const g = ac.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.0012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.0012 + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.03);
    end = Math.max(end, t + dur);
  });
  // Moment of impact: a short noise pulse that gets shorter and brighter the harder the hit
  const [hf, hd, hg] = m.hit;
  const d = hd / vel;
  const src = ac.createBufferSource();
  src.buffer = getNoise(ac);
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = hf * lerp(0.8, 1.25, clamp(vel - 0.6, 0, 1));
  bp.Q.value = 0.9;
  const ng = ac.createGain();
  ng.gain.setValueAtTime(hg * vel, t);
  ng.gain.exponentialRampToValueAtTime(0.0001, t + d);
  src.connect(bp).connect(ng).connect(out);
  src.start(t, Math.random() * 1.5, d + 0.02);
  voices.push({ g: out, end });
  setTimeout(() => out.disconnect(), (end - now) * 1000 + 300);
}

const withAudio = (fn) => {
  const ac = audioContext();
  if (ac.state === 'running') fn(ac);
  else if (ac.state === 'suspended') ac.resume().then(() => ac.state === 'running' && fn(ac)).catch(() => {});
};

/* ---------- Object drawings (origin at bottom center, up is negative y) ---------- */

function drawBlock(g, s, rnd) {
  const w = s;
  const hf = 0.6 * s;
  const td = 0.2 * s;
  const x0 = -w / 2;
  // Front
  g.beginPath();
  g.roundRect(x0, -hf, w, hf, 0.03 * s);
  const fr = g.createLinearGradient(x0, 0, x0 + w, 0);
  fr.addColorStop(0, '#b98552');
  fr.addColorStop(0.55, '#a5713f');
  fr.addColorStop(1, '#7c5130');
  g.fillStyle = fr;
  g.fill();
  g.save();
  g.clip();
  const vg = g.createLinearGradient(0, -hf, 0, 0);
  vg.addColorStop(0, 'rgba(255,225,180,0.12)');
  vg.addColorStop(1, 'rgba(40,20,5,0.25)');
  g.fillStyle = vg;
  g.fillRect(x0, -hf, w, hf);
  // Wood grain
  g.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const y = -hf * (0.08 + 0.86 * (i / 8)) + rnd() * 4;
    const amp = rnd() * 0.04 * s;
    const ph = rnd() * 6;
    g.beginPath();
    for (let k = 0; k <= 20; k++) {
      const x = x0 + (w * k) / 20;
      const yy = y + Math.sin(k * 0.45 + ph) * amp + Math.sin(k * 1.3 + ph * 2) * amp * 0.3;
      if (k) g.lineTo(x, yy);
      else g.moveTo(x, yy);
    }
    g.strokeStyle = `rgba(80,45,20,${0.12 + rnd() * 0.18})`;
    g.lineWidth = 0.6 + rnd() * 1.4;
    g.stroke();
  }
  // Small knot
  const kx = x0 + w * (0.25 + rnd() * 0.5);
  const ky = -hf * (0.3 + rnd() * 0.4);
  for (let i = 3; i > 0; i--) {
    g.beginPath();
    g.ellipse(kx, ky, 0.035 * s * i, 0.014 * s * i, 0, 0, Math.PI * 2);
    g.strokeStyle = `rgba(85,48,22,${0.16 + 0.1 * (3 - i)})`;
    g.lineWidth = 1;
    g.stroke();
  }
  g.restore();
  // Top
  g.beginPath();
  g.moveTo(x0, -hf);
  g.lineTo(x0 + w, -hf);
  g.lineTo(x0 + w - 0.03 * s, -hf - td);
  g.lineTo(x0 + 0.03 * s, -hf - td);
  g.closePath();
  const tp = g.createLinearGradient(x0, -hf - td, x0 + w, -hf);
  tp.addColorStop(0, '#dcae78');
  tp.addColorStop(1, '#c48f5a');
  g.fillStyle = tp;
  g.fill();
  g.save();
  g.clip();
  for (let i = 0; i < 5; i++) {
    const y = -hf - td * (0.15 + 0.7 * (i / 4));
    g.beginPath();
    g.moveTo(x0, y);
    g.bezierCurveTo(x0 + w * 0.3, y + rnd() * 3 - 1.5, x0 + w * 0.7, y + rnd() * 3 - 1.5, x0 + w, y);
    g.strokeStyle = 'rgba(120,70,30,0.18)';
    g.lineWidth = 1;
    g.stroke();
  }
  g.restore();
  // Highlight along the edges
  g.beginPath();
  g.moveTo(x0 + 2, -hf + 0.5);
  g.lineTo(x0 + w - 2, -hf + 0.5);
  g.strokeStyle = 'rgba(255,230,190,0.45)';
  g.lineWidth = 1.2;
  g.stroke();
}

function bottlePath(g, s) {
  const bw = 0.25 * s;
  const nw = 0.075 * s;
  const lw = 0.092 * s;
  g.beginPath();
  g.moveTo(-bw, -0.06 * s);
  g.quadraticCurveTo(-bw, 0, -bw + 0.06 * s, 0);
  g.lineTo(bw - 0.06 * s, 0);
  g.quadraticCurveTo(bw, 0, bw, -0.06 * s);
  g.lineTo(bw, -0.9 * s);
  g.bezierCurveTo(bw, -1.1 * s, nw, -1.1 * s, nw, -1.28 * s);
  g.lineTo(nw, -1.49 * s);
  g.lineTo(lw, -1.5 * s);
  g.lineTo(lw, -1.6 * s);
  g.lineTo(-lw, -1.6 * s);
  g.lineTo(-lw, -1.5 * s);
  g.lineTo(-nw, -1.49 * s);
  g.lineTo(-nw, -1.28 * s);
  g.bezierCurveTo(-nw, -1.1 * s, -bw, -1.1 * s, -bw, -0.9 * s);
  g.closePath();
}

function drawBottle(g, s) {
  const bw = 0.25 * s;
  bottlePath(g, s);
  const gl = g.createLinearGradient(-bw, 0, bw, 0);
  gl.addColorStop(0, 'rgba(40,70,52,0.92)');
  gl.addColorStop(0.18, 'rgba(96,142,112,0.55)');
  gl.addColorStop(0.5, 'rgba(120,168,136,0.32)');
  gl.addColorStop(0.82, 'rgba(86,130,100,0.55)');
  gl.addColorStop(1, 'rgba(34,62,46,0.92)');
  g.fillStyle = gl;
  g.fill();
  g.save();
  g.clip();
  // A little water in the bottle
  const wy = -0.38 * s;
  const wg = g.createLinearGradient(0, wy, 0, 0);
  wg.addColorStop(0, 'rgba(120,180,140,0.35)');
  wg.addColorStop(1, 'rgba(60,110,80,0.5)');
  g.fillStyle = wg;
  g.fillRect(-bw, wy, bw * 2, -wy);
  g.beginPath();
  g.ellipse(0, wy, bw * 0.92, 0.028 * s, 0, 0, Math.PI * 2);
  g.strokeStyle = 'rgba(210,240,215,0.45)';
  g.lineWidth = 1;
  g.stroke();
  // Thick bottle base
  g.beginPath();
  g.ellipse(0, -0.03 * s, bw * 0.9, 0.035 * s, 0, 0, Math.PI * 2);
  g.fillStyle = 'rgba(200,235,210,0.22)';
  g.fill();
  g.restore();
  // Reflection
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(-bw * 0.6, -0.12 * s);
  g.lineTo(-bw * 0.6, -0.86 * s);
  g.strokeStyle = 'rgba(245,255,248,0.6)';
  g.lineWidth = 0.05 * s;
  g.stroke();
  g.beginPath();
  g.moveTo(-bw * 0.32, -0.2 * s);
  g.lineTo(-bw * 0.32, -0.7 * s);
  g.strokeStyle = 'rgba(245,255,248,0.18)';
  g.lineWidth = 0.02 * s;
  g.stroke();
  g.beginPath();
  g.moveTo(bw * 0.72, -0.15 * s);
  g.lineTo(bw * 0.72, -0.82 * s);
  g.strokeStyle = 'rgba(245,255,248,0.22)';
  g.lineWidth = 0.018 * s;
  g.stroke();
  g.beginPath();
  g.moveTo(-0.045 * s, -1.3 * s);
  g.lineTo(-0.045 * s, -1.46 * s);
  g.strokeStyle = 'rgba(245,255,248,0.5)';
  g.lineWidth = 0.022 * s;
  g.stroke();
  // Curved highlight on the shoulder
  g.beginPath();
  g.ellipse(-bw * 0.2, -0.98 * s, bw * 0.5, 0.08 * s, -0.35, Math.PI * 1.05, Math.PI * 1.5);
  g.strokeStyle = 'rgba(245,255,248,0.35)';
  g.lineWidth = 0.02 * s;
  g.stroke();
  bottlePath(g, s);
  g.strokeStyle = 'rgba(200,235,210,0.35)';
  g.lineWidth = 1;
  g.stroke();
}

function drawCan(g, s) {
  const cw = 0.31 * s;
  const lw = 0.322 * s;
  const ry = 0.065 * s;
  const hb = 0.8 * s;
  const ht = 0.94 * s;
  const metal = (x0, x1, k = 1) => {
    const m = g.createLinearGradient(x0, 0, x1, 0);
    const c = (r, gg, b) => `rgb(${(r * k) | 0},${(gg * k) | 0},${(b * k) | 0})`;
    m.addColorStop(0, c(58, 56, 52));
    m.addColorStop(0.16, c(150, 146, 138));
    m.addColorStop(0.3, c(222, 218, 208));
    m.addColorStop(0.44, c(140, 136, 128));
    m.addColorStop(0.72, c(88, 85, 80));
    m.addColorStop(0.88, c(122, 118, 110));
    m.addColorStop(1, c(50, 48, 45));
    return m;
  };
  // Tin body
  g.beginPath();
  g.moveTo(-cw, -hb);
  g.lineTo(-cw, 0);
  g.ellipse(0, 0, cw, ry, 0, Math.PI, 0, true);
  g.lineTo(cw, -hb);
  g.ellipse(0, -hb, cw, ry, 0, 0, Math.PI, false);
  g.closePath();
  g.fillStyle = metal(-cw, cw);
  g.fill();
  g.save();
  g.clip();
  // A band of matte sage-green paint
  const b0 = -0.62 * s;
  const b1 = -0.2 * s;
  const band = g.createLinearGradient(-cw, 0, cw, 0);
  band.addColorStop(0, '#3e4a3b');
  band.addColorStop(0.28, '#8fa889');
  band.addColorStop(0.36, '#a9c1a2');
  band.addColorStop(0.5, '#7d9677');
  band.addColorStop(1, '#344031');
  g.beginPath();
  g.moveTo(-cw, b0);
  g.ellipse(0, b0, cw, ry, 0, Math.PI, 0, true);
  g.lineTo(cw, b1);
  g.ellipse(0, b1, cw, ry, 0, 0, Math.PI, false);
  g.closePath();
  g.fillStyle = band;
  g.fill();
  // Embossed ridges on the tin body
  for (const y of [-0.74 * s, -0.7 * s, -0.1 * s, -0.06 * s]) {
    g.beginPath();
    g.ellipse(0, y, cw, ry, 0, 0.05, Math.PI - 0.05);
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.lineWidth = 1.2;
    g.stroke();
    g.beginPath();
    g.ellipse(0, y + 1.3, cw, ry, 0, 0.05, Math.PI - 0.05);
    g.strokeStyle = 'rgba(255,250,240,0.2)';
    g.lineWidth = 1;
    g.stroke();
  }
  g.restore();
  // Lid
  g.beginPath();
  g.moveTo(-lw, -ht);
  g.lineTo(-lw, -hb);
  g.ellipse(0, -hb, lw, ry, 0, Math.PI, 0, true);
  g.lineTo(lw, -ht);
  g.ellipse(0, -ht, lw, ry, 0, 0, Math.PI, false);
  g.closePath();
  g.fillStyle = metal(-lw, lw, 1.05);
  g.fill();
  g.beginPath();
  g.ellipse(0, -hb, lw, ry, 0, 0.02, Math.PI - 0.02);
  g.strokeStyle = 'rgba(0,0,0,0.45)';
  g.lineWidth = 1.4;
  g.stroke();
  // Top of the lid
  g.beginPath();
  g.ellipse(0, -ht, lw, ry, 0, 0, Math.PI * 2);
  const top = g.createLinearGradient(-lw, -ht - ry, lw, -ht + ry);
  top.addColorStop(0, '#d9d4ca');
  top.addColorStop(0.5, '#9f9a91');
  top.addColorStop(1, '#6b6760');
  g.fillStyle = top;
  g.fill();
  g.beginPath();
  g.ellipse(0, -ht, lw * 0.8, ry * 0.75, 0, 0, Math.PI * 2);
  g.strokeStyle = 'rgba(60,55,50,0.35)';
  g.lineWidth = 1;
  g.stroke();
  g.beginPath();
  g.ellipse(0, -ht, lw - 0.5, ry - 0.5, 0, Math.PI * 1.1, Math.PI * 1.6);
  g.strokeStyle = 'rgba(255,252,245,0.7)';
  g.lineWidth = 1.2;
  g.stroke();
}

function drawBox(g, s) {
  const bb = 0.47 * s;
  const bt = 0.51 * s;
  const hb = 0.44 * s;
  const lw = 0.535 * s;
  const lh = 0.1 * s;
  const td = 0.12 * s;
  // Frosted, translucent box body
  g.beginPath();
  g.moveTo(-bt, -hb);
  g.lineTo(-bb, -0.04 * s);
  g.quadraticCurveTo(-bb, 0, -bb + 0.04 * s, 0);
  g.lineTo(bb - 0.04 * s, 0);
  g.quadraticCurveTo(bb, 0, bb, -0.04 * s);
  g.lineTo(bt, -hb);
  g.closePath();
  const body = g.createLinearGradient(-bt, 0, bt, 0);
  body.addColorStop(0, 'rgba(200,214,222,0.42)');
  body.addColorStop(0.2, 'rgba(226,236,240,0.2)');
  body.addColorStop(0.75, 'rgba(210,224,230,0.16)');
  body.addColorStop(1, 'rgba(180,196,206,0.4)');
  g.fillStyle = body;
  g.fill();
  g.save();
  g.clip();
  // Back edges and bottom seen through the box body
  g.beginPath();
  g.moveTo(-bb + 0.05 * s, -0.08 * s);
  g.lineTo(bb - 0.05 * s, -0.08 * s);
  g.moveTo(-bb + 0.04 * s, -0.08 * s);
  g.lineTo(-bt + 0.05 * s, -hb);
  g.moveTo(bb - 0.04 * s, -0.08 * s);
  g.lineTo(bt - 0.05 * s, -hb);
  g.strokeStyle = 'rgba(225,238,244,0.2)';
  g.lineWidth = 1;
  g.stroke();
  const bot = g.createLinearGradient(0, -0.1 * s, 0, 0);
  bot.addColorStop(0, 'rgba(225,238,244,0)');
  bot.addColorStop(1, 'rgba(225,238,244,0.16)');
  g.fillStyle = bot;
  g.fillRect(-bt, -0.1 * s, bt * 2, 0.1 * s);
  g.restore();
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(-bt + 0.07 * s, -hb + 0.05 * s);
  g.lineTo(-bb + 0.06 * s, -0.05 * s);
  g.strokeStyle = 'rgba(255,255,255,0.35)';
  g.lineWidth = 0.025 * s;
  g.stroke();
  // Lid
  g.beginPath();
  g.roundRect(-lw, -hb - lh, lw * 2, lh, 0.025 * s);
  const lid = g.createLinearGradient(0, -hb - lh, 0, -hb);
  lid.addColorStop(0, '#9cc0d3');
  lid.addColorStop(0.5, '#7aa2b9');
  lid.addColorStop(1, '#55788d');
  g.fillStyle = lid;
  g.fill();
  const lidH = g.createLinearGradient(-lw, 0, lw, 0);
  lidH.addColorStop(0, 'rgba(0,0,0,0.2)');
  lidH.addColorStop(0.3, 'rgba(255,255,255,0.08)');
  lidH.addColorStop(1, 'rgba(0,0,0,0.25)');
  g.fillStyle = lidH;
  g.fill();
  // Top of the lid
  g.beginPath();
  g.moveTo(-lw, -hb - lh);
  g.lineTo(lw, -hb - lh);
  g.lineTo(lw - 0.04 * s, -hb - lh - td);
  g.lineTo(-lw + 0.04 * s, -hb - lh - td);
  g.closePath();
  const tp = g.createLinearGradient(-lw, -hb - lh - td, lw, -hb - lh);
  tp.addColorStop(0, '#b4d2e0');
  tp.addColorStop(1, '#88aec3');
  g.fillStyle = tp;
  g.fill();
  g.beginPath();
  g.moveTo(-lw * 0.72, -hb - lh - td * 0.2);
  g.lineTo(lw * 0.72, -hb - lh - td * 0.2);
  g.lineTo(lw * 0.68, -hb - lh - td * 0.8);
  g.lineTo(-lw * 0.68, -hb - lh - td * 0.8);
  g.closePath();
  g.strokeStyle = 'rgba(60,95,115,0.35)';
  g.lineWidth = 1;
  g.stroke();
  g.beginPath();
  g.moveTo(-lw + 2, -hb - lh + 0.5);
  g.lineTo(lw - 2, -hb - lh + 0.5);
  g.strokeStyle = 'rgba(235,248,255,0.55)';
  g.lineWidth = 1;
  g.stroke();
}

function drawBowl(g, s, rnd) {
  const rx = 0.56 * s;
  const ry = 0.13 * s;
  const rimY = -0.56 * s + ry;
  const fw = 0.2 * s;
  // Bowl body (outer glaze)
  g.beginPath();
  g.moveTo(-rx, rimY);
  g.bezierCurveTo(-rx, rimY + 0.3 * s, -0.33 * s, -0.06 * s, -fw, -0.055 * s);
  g.lineTo(fw, -0.055 * s);
  g.bezierCurveTo(0.33 * s, -0.06 * s, rx, rimY + 0.3 * s, rx, rimY);
  g.ellipse(0, rimY, rx, ry, 0, 0, Math.PI, false);
  g.closePath();
  const out = g.createLinearGradient(-rx, 0, rx, 0);
  out.addColorStop(0, '#5f3a32');
  out.addColorStop(0.25, '#b97a67');
  out.addColorStop(0.42, '#a7685a');
  out.addColorStop(0.8, '#6d433a');
  out.addColorStop(1, '#4c2d27');
  g.fillStyle = out;
  g.fill();
  g.save();
  g.clip();
  const vs = g.createLinearGradient(0, rimY, 0, 0);
  vs.addColorStop(0, 'rgba(255,220,200,0.08)');
  vs.addColorStop(1, 'rgba(20,8,5,0.35)');
  g.fillStyle = vs;
  g.fillRect(-rx, rimY - ry, rx * 2, -rimY + ry);
  for (let i = 0; i < 40; i++) {
    g.beginPath();
    g.arc((rnd() - 0.5) * rx * 2, rimY + rnd() * -rimY, rnd() * 0.9 + 0.3, 0, Math.PI * 2);
    g.fillStyle = `rgba(40,20,15,${0.25 + rnd() * 0.3})`;
    g.fill();
  }
  // Highlight
  g.beginPath();
  g.ellipse(-rx * 0.48, rimY + 0.12 * s, 0.06 * s, 0.1 * s, -0.5, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,235,220,0.22)';
  g.fill();
  g.restore();
  // Foot ring (unglazed bisque)
  g.beginPath();
  g.roundRect(-fw, -0.06 * s, fw * 2, 0.06 * s, 0.012 * s);
  g.fillStyle = '#a5826a';
  g.fill();
  g.fillStyle = 'rgba(40,25,15,0.35)';
  g.fillRect(-fw, -0.02 * s, fw * 2, 0.02 * s);
  // Inside of the bowl (off-white glaze)
  g.beginPath();
  g.ellipse(0, rimY, rx, ry, 0, 0, Math.PI * 2);
  const inside = g.createRadialGradient(0.1 * rx, rimY + ry * 0.4, 0, 0, rimY, rx);
  inside.addColorStop(0, '#efe4d0');
  inside.addColorStop(0.55, '#d6c8af');
  inside.addColorStop(1, '#988a74');
  g.fillStyle = inside;
  g.fill();
  g.save();
  g.clip();
  g.beginPath();
  g.ellipse(0, rimY - ry * 0.55, rx * 1.02, ry * 0.9, 0, 0, Math.PI * 2);
  g.fillStyle = 'rgba(60,45,30,0.18)';
  g.fill();
  for (let i = 0; i < 18; i++) {
    g.beginPath();
    g.arc((rnd() - 0.5) * rx * 1.6, rimY + (rnd() - 0.3) * ry, rnd() * 0.7 + 0.3, 0, Math.PI * 2);
    g.fillStyle = 'rgba(90,70,50,0.35)';
    g.fill();
  }
  g.restore();
  g.beginPath();
  g.ellipse(0, rimY, rx, ry, 0, 0, Math.PI * 2);
  g.strokeStyle = '#e6d6bd';
  g.lineWidth = 0.022 * s;
  g.stroke();
  g.beginPath();
  g.ellipse(0, rimY, rx, ry, 0, Math.PI * 0.15, Math.PI * 0.75);
  g.strokeStyle = 'rgba(255,248,235,0.7)';
  g.lineWidth = 1.2;
  g.stroke();
}

const DRAW = { block: drawBlock, bottle: drawBottle, can: drawCan, box: drawBox, bowl: drawBowl };

export default {
  id: 'tap-board',
  label: 'Tapping board',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 40h40" opacity=".45"/><rect x="8" y="28" width="12" height="12" rx="1.5"/><path d="M28 40v-14c0-2 1.5-3 3-4v-6h4v6c1.5 1 3 2 3 4v14"/><path d="M16 12l3 4M22 9v5M28 12l-3 4" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const seed = (Math.random() * 1e9) | 0;
    const items = Object.keys(KINDS).map((kind, i) => ({
      kind,
      ...KINDS[kind],
      seed: seed + i * 7919,
      k: rand(0.9, 1.12), // Each object's own pitch
      x: 0,
      y: 0,
      s: 1,
      ang: 0,
      av: 0,
      bump: 0,
      flash: 0,
      fx: 0,
      fy: 0,
      taps: 0,
      glow: 0,
      ring: 0,
      sprite: null,
      halo: null,
    }));
    const byKind = Object.fromEntries(items.map((o) => [o.kind, o]));
    let rows = [];
    let tableY = 0;
    let bg = null;
    let ripples = [];
    let dirty = true;
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    const last = new Map(); // Last object and position touched by each pointer

    const renderSprite = (o) => {
      const s = o.s;
      const pad = 0.12 * s + 6;
      const w = o.w * s + pad * 2;
      const h = o.h * s + pad * 2;
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * dpr);
      c.height = Math.ceil(h * dpr);
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, (w / 2) * dpr, (h - pad) * dpr);
      DRAW[o.kind](g, s, seeded(o.seed));
      o.sprite = { c, ox: w / 2, oy: h - pad, w, h };
      // Soft glow when lit: stack a few offset copies of a low-res silhouette as a blur, then scale it up
      const P = 0.22 * s + 10;
      const k = 0.25;
      const hc = document.createElement('canvas');
      hc.width = Math.ceil((w + P * 2) * k);
      hc.height = Math.ceil((h + P * 2) * k);
      const hg = hc.getContext('2d');
      const r = P * k * 0.4;
      if ('filter' in hg) {
        hg.filter = `blur(${r.toFixed(1)}px)`;
        hg.drawImage(c, P * k, P * k, w * k, h * k);
        hg.filter = 'none';
      } else {
        hg.globalAlpha = 0.2;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const rr = i % 2 ? r : r * 0.5;
          hg.drawImage(c, P * k + Math.cos(a) * rr, P * k + Math.sin(a) * rr, w * k, h * k);
        }
        hg.globalAlpha = 1;
      }
      hg.globalCompositeOperation = 'source-in';
      hg.fillStyle = `rgb(${AMBER})`;
      hg.fillRect(0, 0, hc.width, hc.height);
      o.halo = { c: hc, P };
    };

    const renderBg = () => {
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * dpr);
      c.height = Math.ceil(v.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const W = v.w;
      const H = v.h;
      // Wall
      const wall = g.createLinearGradient(0, 0, 0, tableY);
      wall.addColorStop(0, '#1a1816');
      wall.addColorStop(1, '#262220');
      g.fillStyle = wall;
      g.fillRect(0, 0, W, tableY);
      // Tabletop: dark walnut, darker toward the back
      const tb = g.createLinearGradient(0, tableY, 0, H);
      tb.addColorStop(0, '#2c2119');
      tb.addColorStop(0.35, '#3f2e21');
      tb.addColorStop(1, '#2a1f17');
      g.fillStyle = tb;
      g.fillRect(0, tableY, W, H - tableY);
      const rnd = seeded(seed);
      for (let i = 0; i < 26; i++) {
        const y = tableY + (H - tableY) * ((i + rnd() * 0.8) / 26) ** 1.4;
        const amp = rnd() * 3;
        g.beginPath();
        for (let k = 0; k <= 24; k++) {
          const x = (W * k) / 24;
          const yy = y + Math.sin(k * 0.5 + i) * amp;
          if (k) g.lineTo(x, yy);
          else g.moveTo(x, yy);
        }
        g.strokeStyle = `rgba(15,8,4,${0.15 + rnd() * 0.2})`;
        g.lineWidth = 0.6 + rnd() * 1.2;
        g.stroke();
      }
      // Table edge
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(0, tableY - 2, W, 2);
      g.fillStyle = 'rgba(255,214,170,0.1)';
      g.fillRect(0, tableY, W, 1);
      // Desk lamp glow
      const cx = items.reduce((a, o) => a + o.x, 0) / items.length;
      const cy = items.reduce((a, o) => a + o.y, 0) / items.length;
      const R = Math.max(W, H) * 0.6;
      const lamp = g.createRadialGradient(cx - W * 0.08, cy - R * 0.25, 0, cx, cy, R);
      lamp.addColorStop(0, 'rgba(255,210,150,0.16)');
      lamp.addColorStop(0.5, 'rgba(255,200,140,0.05)');
      lamp.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, W, H);
      const vig = g.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.3, W / 2, H * 0.55, Math.max(W, H) * 0.8);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = vig;
      g.fillRect(0, 0, W, H);
      // Shadows
      for (const o of items) {
        const rw = o.w * o.s * 0.62;
        const cx0 = o.x + o.s * 0.05;
        g.save();
        g.translate(cx0, o.y);
        g.scale(1, 0.16);
        const sh = g.createRadialGradient(0, 0, 0, 0, 0, rw);
        sh.addColorStop(0, 'rgba(0,0,0,0.55)');
        sh.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = sh;
        g.beginPath();
        g.arc(0, 0, rw, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      // Green light passing through the glass bottle
      const b = byKind.bottle;
      const bx = b.x + b.s * 0.32;
      const caus = g.createRadialGradient(bx, b.y + b.s * 0.02, 0, bx, b.y + b.s * 0.02, b.s * 0.25);
      caus.addColorStop(0, 'rgba(160,220,170,0.16)');
      caus.addColorStop(1, 'rgba(160,220,170,0)');
      g.fillStyle = caus;
      g.fillRect(bx - b.s * 0.3, b.y - b.s * 0.25, b.s * 0.6, b.s * 0.5);
      bg = c;
    };

    const GAP = 0.3;
    const units = (row) => row.reduce((a, k) => a + KINDS[k].w, 0) + GAP * (row.length - 1);
    const place = (row, s, y) => {
      let x = v.w / 2 - (units(row) * s) / 2;
      for (const k of row) {
        const o = byKind[k];
        o.s = s;
        o.x = x + (o.w * s) / 2;
        o.y = y;
        x += (o.w + GAP) * s;
      }
    };

    const layout = () => {
      const top = TOP + 10;
      const aw = v.w - 32;
      const ah = v.h - top - BOTTOM;
      const portrait = v.h > v.w * 1.1;
      rows = portrait ? [['bottle', 'can', 'block'], ['bowl', 'box']] : [['block', 'bottle', 'bowl', 'can', 'box']];
      if (portrait) {
        const s = Math.min(aw / units(rows[0]), aw / (units(rows[1]) * 1.08), ah / 3.1, 190);
        const span = 2.6 * s;
        const backY = top + (ah - span) * 0.42 + 1.6 * s;
        place(rows[0], s, backY);
        place(rows[1], s * 1.08, backY + s);
        tableY = backY - 0.45 * s;
      } else {
        const s = Math.min(aw / units(rows[0]), ah / 2.15, 185);
        const baseY = top + (ah - 2.0 * s) * 0.5 + 1.6 * s;
        place(rows[0], s, baseY);
        tableY = baseY - 0.5 * s;
      }
      items.forEach(renderSprite);
      renderBg();
      dirty = true;
    };

    layout();
    const offResize = v.onResize(layout);
    {
      const o = byKind.block;
      removeHint = api.hint({ x: o.x, y: o.y - o.h * o.s * 0.45 });
    }

    /* ---------- Striking ---------- */

    // Search from the front row to the back, since front rows cover back rows
    const hit = (p) => {
      for (let r = rows.length - 1; r >= 0; r--) {
        for (const k of rows[r]) {
          const o = byKind[k];
          const pad = Math.max(0, (48 - o.w * o.s) / 2) + 4;
          const lx = p.x - o.x;
          const ly = p.y - o.y;
          if (Math.abs(lx) <= (o.w * o.s) / 2 + pad && ly <= pad && ly >= -o.h * o.s - pad) return o;
        }
      }
      return null;
    };

    const tap = (o, p, vel) => {
      const lx = p.x - o.x;
      const ly = p.y - o.y;
      const ux = clamp(lx / ((o.w * o.s) / 2), -1, 1);
      const uy = clamp(-ly / (o.h * o.s), 0, 1);
      const e = clamp(0.55 * Math.abs(ux) + 0.6 * uy, 0, 1);
      withAudio((ac) => strike(ac, MATS[o.mat], o.k, e, vel));
      api.haptic(o.mat === 'metal' || o.mat === 'glass' ? 6 : 9);
      if (!reducedMotion) {
        const w0 = Math.PI * 2 * o.hz;
        const amp = o.kind === 'bottle' ? 0.06 : 0.035;
        o.av += (-ux * 0.9 + rand(-0.25, 0.25)) * vel * amp * w0;
        o.bump = 1;
        o.flash = 1;
      }
      o.fx = lx;
      o.fy = ly;
      o.taps++;
      if (o.taps === NEED) o.ring = 1;
      if (!finished && items.every((it) => it.taps >= NEED)) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 420);
      }
      dirty = true;
    };

    const knock = (p, vel) => {
      const onTable = p.y >= tableY;
      const m = onTable ? MATS.table : { ...MATS.table, gain: 0.45, hit: [700, 0.014, 0.25] };
      withAudio((ac) => strike(ac, m, onTable ? lerp(0.85, 1.15, p.x / v.w) : 0.75, 0.3, vel));
      api.haptic(5);
      if (ripples.length > 12) ripples.shift();
      ripples.push({ x: p.x, y: p.y, t: 0, table: onTable });
      dirty = true;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        const o = hit(p);
        if (o) tap(o, p, rand(0.8, 1.2));
        else if (p.y > TOP) knock(p, rand(0.8, 1.1));
        last.set(p.id, { o, x: p.x, y: p.y, t: performance.now() });
      },
      move(p, held) {
        if (!held) return;
        const prev = last.get(p.id);
        if (!prev) return;
        const now = performance.now();
        const spd = (Math.hypot(p.x - prev.x, p.y - prev.y) / Math.max(1, now - prev.t)) * 1000;
        const o = hit(p);
        // Strike only when sliding onto a new object; faster slides strike harder
        if (o && o !== prev.o) tap(o, p, clamp(spd / 900, 0.5, 1.2) * rand(0.9, 1.1));
        last.set(p.id, { o, x: p.x, y: p.y, t: now });
      },
      up(p) {
        last.delete(p.id);
      },
    });

    /* ---------- Drawing ---------- */

    const drawItem = (o) => {
      const sp = o.sprite;
      const s = o.s;
      const gl = o.glow;
      if (gl > 0.01) {
        // Warm light on the tabletop
        const rw = o.w * s * 0.95;
        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.scale(1, 0.22);
        const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, rw);
        pool.addColorStop(0, `rgba(${AMBER},${0.24 * gl})`);
        pool.addColorStop(1, `rgba(${AMBER},0)`);
        ctx.fillStyle = pool;
        ctx.beginPath();
        ctx.arc(0, 0, rw, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      // Rock around the bottom corner on the tilting side
      const side = Math.sign(o.ang) * o.w * s * 0.42;
      ctx.translate(o.x + side, o.y);
      ctx.rotate(o.ang);
      ctx.translate(-side, 0);
      if (o.bump > 0) ctx.scale(1 + 0.012 * o.bump, 1 - 0.025 * o.bump);
      if (gl > 0.01) {
        const { c, P } = o.halo;
        ctx.globalAlpha = 0.6 * gl;
        ctx.drawImage(c, -sp.ox - P, -sp.oy - P, sp.w + P * 2, sp.h + P * 2);
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(sp.c, -sp.ox, -sp.oy, sp.w, sp.h);
      if (gl > 0.01 || o.flash > 0) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp(0.1 * gl + 0.3 * o.flash, 0, 1);
        ctx.drawImage(sp.c, -sp.ox, -sp.oy, sp.w, sp.h);
        if (o.flash > 0) {
          const r = 0.22 * s;
          const fl = ctx.createRadialGradient(o.fx, o.fy, 0, o.fx, o.fy, r);
          fl.addColorStop(0, `rgba(255,236,205,${0.55 * o.flash})`);
          fl.addColorStop(1, 'rgba(255,236,205,0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = fl;
          ctx.fillRect(o.fx - r, o.fy - r, r * 2, r * 2);
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      // On the strike that completes an object, a ring of light spreads from its base
      if (o.ring > 0 && !reducedMotion) {
        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.scale(1, 0.24);
        ctx.beginPath();
        ctx.arc(0, 0, o.w * s * lerp(0.5, 1.1, 1 - o.ring), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${AMBER},${0.5 * o.ring})`;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.restore();
      }
    };

    const stopLoop = loop((dt) => {
      let moving = false;
      for (const o of items) {
        // Damped spring
        const w0 = Math.PI * 2 * o.hz;
        for (let i = 0; i < 2; i++) {
          const h = dt / 2;
          o.av += (-w0 * w0 * o.ang - 2 * 0.12 * w0 * o.av) * h;
          o.ang += o.av * h;
        }
        if (Math.abs(o.ang) > 0.0004 || Math.abs(o.av) > 0.004) moving = true;
        else o.ang = o.av = 0;
        if (o.bump > 0) {
          o.bump = Math.max(0, o.bump - dt / 0.12);
          moving = true;
        }
        if (o.flash > 0) {
          o.flash = Math.max(0, o.flash - dt / 0.2);
          moving = true;
        }
        if (o.ring > 0) {
          o.ring = Math.max(0, o.ring - dt / 0.7);
          moving = true;
        }
        const target = Math.min(1, o.taps / NEED);
        if (Math.abs(o.glow - target) > 0.002) {
          o.glow = lerp(o.glow, target, 1 - Math.exp(-dt / 0.18));
          moving = true;
        }
      }
      for (const r of ripples) r.t += dt / 0.45;
      if (ripples.length) {
        ripples = ripples.filter((r) => r.t < 1);
        moving = true;
      }
      if (!dirty && !moving) return;
      dirty = false;
      ctx.drawImage(bg, 0, 0, v.w, v.h);
      for (const r of ripples) {
        ctx.save();
        ctx.translate(r.x, r.y);
        if (r.table) ctx.scale(1, 0.3);
        ctx.beginPath();
        ctx.arc(0, 0, lerp(4, 30, r.t), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,222,185,${0.28 * (1 - r.t)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
      for (const row of rows) for (const k of row) drawItem(byKind[k]);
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
