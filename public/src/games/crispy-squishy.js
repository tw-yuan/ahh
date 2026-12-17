import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, shuffle, seeded, safeInsets, audioContext, audioOut } from '../kit.js';

// Crispy squishy: a soft squishy shaped like real food, wrapped in a thin, crisp wax shell (the shell is pre-cut into Voronoi pieces).
// Press and hold: cracks grow from the press point, more and bigger the longer you press, and shell pieces flake off onto the plate;
// once over half the shell is gone, the filling bursts out; after the shell is fully peeled, a couple more squeezes bring the next one. The game ends after three.

const TOP = 76;
const TAU = Math.PI * 2;
const CELLS = 46;

/* ---------- Sound: short pre-synthesized grains; playback needs only one buffer + one gain ---------- */

let bank = null;
const ends = [];
function getBank() {
  const a = audioContext();
  if (bank && bank.sr === a.sampleRate) return bank;
  const sr = a.sampleRate;
  const mk = (len, fill) => {
    const n = Math.max(8, Math.floor(len * sr));
    const buf = a.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    fill(d, n);
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i]));
    for (let i = 0; i < n; i++) d[i] /= pk || 1;
    return buf;
  };
  // Noise through a second-order resonator: crackle grains of the wax shell
  const grain = (f, r, te, len) => mk(len, (d, n) => {
    const w = (TAU * f) / sr;
    const c = 2 * r * Math.cos(w);
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < n; i++) {
      const x = (Math.random() * 2 - 1) * Math.exp(-i / (te * sr));
      const y = x + c * y1 - r * r * y2;
      y2 = y1;
      y1 = y;
      d[i] = y;
    }
  });
  // A few decaying sines summed: the small tick of a shell piece hitting the plate
  const modal = (f, te, len) => mk(len, (d, n) => {
    const parts = [[1, 1, 1], [2.31, 0.5, 0.6], [3.93, 0.28, 0.35]];
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let s = i < sr * 0.0012 ? (Math.random() * 2 - 1) * 0.6 : 0;
      for (const [k, amp, dk] of parts) s += amp * Math.exp(-t / (te * dk)) * Math.sin(TAU * f * k * t);
      d[i] = s;
    }
  });
  // Rising sine: bubbles in the goo
  const bubble = (f0, len) => mk(len, (d, n) => {
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      ph += (TAU * f0 * (1 + 4.5 * t)) / sr;
      d[i] = Math.sin(ph) * Math.min(1, t / 0.008) * Math.exp(-t / 0.05);
    }
  });
  const logR = (a0, b0) => Math.exp(lerp(Math.log(a0), Math.log(b0), Math.random()));
  bank = {
    sr,
    grains: Array.from({ length: 22 }, () => grain(logR(2000, 8000), rand(0.72, 0.93), rand(0.0016, 0.005), 0.03)),
    cracks: Array.from({ length: 5 }, () => grain(logR(900, 1900), rand(0.86, 0.94), rand(0.006, 0.012), 0.06)),
    ticks: Array.from({ length: 6 }, () => modal(rand(1700, 2900), rand(0.008, 0.016), 0.07)),
    bubbles: Array.from({ length: 6 }, () => bubble(logR(260, 700), 0.16)),
    noise: mk(1, (d, n) => { for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; }),
  };
  return bank;
}

function play(buf, gain, rate = 1, when = 0) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const now = a.currentTime;
  while (ends.length && ends[0] < now) ends.shift();
  if (ends.length >= 16) return;
  const s = a.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  const g = a.createGain();
  g.gain.value = gain;
  s.connect(g).connect(audioOut());
  const t = now + when;
  s.start(t);
  ends.push(t + buf.duration / rate);
  ends.sort((x, y) => x - y);
  s.onended = () => { s.disconnect(); g.disconnect(); };
}

// Power-law amplitudes: many quiet, few loud (p(E) ∝ E^-1.1)
const powerE = () => (1.42 - 0.42 * Math.random()) ** -10;

function crackle(count, spread, gain = 1) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const b = getBank();
  for (let i = 0; i < count; i++) {
    const E = powerE();
    const when = Math.random() * spread;
    if (E > 0.55) play(b.cracks[(Math.random() * b.cracks.length) | 0], 0.5 * E * gain, rand(0.9, 1.15), when);
    play(b.grains[(Math.random() * b.grains.length) | 0], (0.05 + 0.75 * E) * gain, rand(0.85, 1.2), when);
  }
}

// Burst: a low thud + downward-sweeping low-passed noise + a few bubbles
function splat(big = 1) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const b = getBank();
  const t = a.currentTime;
  const out = audioOut();
  const s = a.createBufferSource();
  s.buffer = b.noise;
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 2.5;
  f.frequency.setValueAtTime(1100, t);
  f.frequency.exponentialRampToValueAtTime(170, t + 0.42);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.75 * big, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  s.connect(f).connect(g).connect(out);
  s.start(t, Math.random() * 0.4);
  s.stop(t + 0.55);
  const o = a.createOscillator();
  o.frequency.setValueAtTime(120, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.22);
  const og = a.createGain();
  og.gain.setValueAtTime(0.0001, t);
  og.gain.linearRampToValueAtTime(0.6 * big, t + 0.008);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
  o.connect(og).connect(out);
  o.start(t);
  o.stop(t + 0.3);
  s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
  o.onended = () => { o.disconnect(); og.disconnect(); };
  const n = Math.round(3 + 3 * big);
  for (let i = 0; i < n; i++) play(b.bubbles[(Math.random() * b.bubbles.length) | 0], rand(0.12, 0.3) * big, rand(0.85, 1.3), 0.03 + Math.random() * 0.35);
}

/* ---------- Geometry ---------- */

const ring = (f, n = 80) => Array.from({ length: n }, (_, i) => f((i / n) * TAU));

function inPoly(pts, x, y) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const inHole = (h, x, y) => !!h && ((x - h.x) / h.rx) ** 2 + ((y - h.y) / h.ry) ** 2 < 1;
const inside = (F, x, y) => inPoly(F.pts, x, y) && !inHole(F.hole, x, y);

function nearestOnPoly(pts, x, y) {
  let best = null;
  let bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    const px = a[0] + dx * t;
    const py = a[1] + dy * t;
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bd) { bd = d; best = [px, py]; }
  }
  return best;
}

// Clip a convex polygon by a half-plane; each vertex's third value stores the neighbor index for the edge that starts at it (-1 is the outer boundary)
function clipLabeled(pts, f, label) {
  const out = [];
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % pts.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, fa >= 0 ? label : a[2]]);
    }
  }
  return out;
}

function voronoi(seeds, box) {
  return seeds.map((s, i) => {
    let poly = [[box[0], box[1], -1], [box[2], box[1], -1], [box[2], box[3], -1], [box[0], box[3], -1]];
    for (let j = 0; j < seeds.length && poly.length > 2; j++) {
      if (j === i) continue;
      const t = seeds[j];
      const nx = t[0] - s[0];
      const ny = t[1] - s[1];
      const mx = (s[0] + t[0]) / 2;
      const my = (s[1] + t[1]) / 2;
      poly = clipLabeled(poly, (p) => -((p[0] - mx) * nx + (p[1] - my) * ny), j);
    }
    return poly;
  });
}

/* ---------- Shapes and materials (unit coordinates, about -1..1, y pointing down) ---------- */

const sg = (x) => (x < 0 ? -1 : 1);

// Radial gradient shading: light comes from the top-left
function shade(g, R, stops, lx = -0.32, ly = -0.42, r1 = 1.2, cy = 0) {
  const gr = g.createRadialGradient(lx * R, ly * R, 0.04 * R, -0.04 * R, cy * R, r1 * R);
  stops.forEach(([o, c]) => gr.addColorStop(o, c));
  g.fillStyle = gr;
  g.fillRect(-1.6 * R, -1.6 * R, 3.2 * R, 3.2 * R);
}
function glow(g, x, y, r, col) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, col);
  gr.addColorStop(1, col.replace(/[\d.]+\)$/, '0)'));
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}
function gloss(g, R, x = -0.36, y = -0.5, w = 0.13, h = 0.065, rot = -0.7, a = 0.75) {
  glow(g, x * R, y * R, 0.42 * R, 'rgba(255,255,255,0.3)');
  g.beginPath();
  g.ellipse(x * R, y * R, w * R, h * R, rot, 0, TAU);
  g.fillStyle = `rgba(255,255,255,${a})`;
  g.fill();
}
function dots(g, R, rnd, n, r0, r1, col) {
  for (let i = 0; i < n; i++) {
    const x = rnd() * 2.4 - 1.2;
    const y = rnd() * 2.4 - 1.2;
    g.beginPath();
    g.arc(x * R, y * R, lerp(r0, r1, rnd()) * R, 0, TAU);
    g.fillStyle = col(rnd());
    g.fill();
  }
}

const FOODS = {
  // Goose egg: off-white shell with fine speckles over springy boiled egg white; yolk bursts out
  egg: {
    pts: ring((t) => [0.76 * Math.sin(t) * (1 - 0.12 * Math.cos(t)), -Math.cos(t)]),
    scale: 1,
    ooze: ['#c06a12', '#f2a238', '#ffd98a'],
    crack: ['rgba(96,66,34,0.7)', 'rgba(255,252,244,0.6)'],
    rim: '#fffaf0',
    crumb: '#eee3cf',
    shell(g, R, rnd) {
      shade(g, R, [[0, '#f8efe0'], [0.42, '#e8dbc4'], [0.8, '#cdb894'], [1, '#a88f6a']]);
      dots(g, R, rnd, 200, 0.004, 0.012, (k) => `rgba(${140 + k * 40 | 0},${100 + k * 25 | 0},62,${0.08 + k * 0.2})`);
      glow(g, 0.34 * R, 0.78 * R, 0.6 * R, 'rgba(255,226,190,0.12)');
      gloss(g, R);
    },
    core(g, R) {
      shade(g, R, [[0, '#fffefb'], [0.5, '#f5f0e7'], [0.86, '#e2d8c6'], [1, '#c9bca5']]);
      glow(g, 0, 0.16 * R, 0.55 * R, 'rgba(255,200,110,0.2)');
      gloss(g, R, -0.3, -0.48, 0.18, 0.08, -0.6, 0.85);
    },
  },
  // Green apple: glossy green wax shell over cream-colored flesh; caramel bursts out
  apple: {
    pts: ring((t) => {
      const a = t > Math.PI ? t - TAU : t;
      const r = 0.97 - 0.17 * Math.exp(-(a * a) / 0.06) - 0.05 * Math.exp(-((Math.abs(a) - Math.PI) ** 2) / 0.1);
      return [1.04 * r * Math.sin(t), -0.94 * r * Math.cos(t) + 0.04];
    }),
    scale: 1,
    ooze: ['#7e4214', '#c9792c', '#f4bd70'],
    crack: ['rgba(36,60,16,0.75)', 'rgba(236,248,196,0.55)'],
    rim: '#eef6c8',
    crumb: '#9cc45a',
    shell(g, R, rnd) {
      shade(g, R, [[0, '#d9ec99'], [0.32, '#a8cd5e'], [0.72, '#79a73d'], [1, '#4b7624']]);
      glow(g, -0.42 * R, 0.4 * R, 0.55 * R, 'rgba(232,222,110,0.28)');
      glow(g, 0, -0.84 * R, 0.32 * R, 'rgba(40,66,18,0.5)');
      dots(g, R, rnd, 110, 0.004, 0.009, (k) => `rgba(246,250,214,${0.2 + k * 0.3})`);
      gloss(g, R, -0.42, -0.42, 0.15, 0.07, -0.8, 0.7);
    },
    core(g, R, rnd) {
      shade(g, R, [[0, '#fdf8e2'], [0.55, '#f2e8c0'], [0.88, '#dfd398'], [1, '#bcc27a']]);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU + 0.3;
        g.save();
        g.translate(Math.cos(a) * 0.1 * R, 0.1 * R + Math.sin(a) * 0.1 * R);
        g.rotate(a);
        g.beginPath();
        g.ellipse(0, 0, 0.05 * R, 0.026 * R, 0, 0, TAU);
        g.fillStyle = 'rgba(92,58,30,0.55)';
        g.fill();
        g.restore();
      }
      dots(g, R, rnd, 60, 0.003, 0.007, () => 'rgba(255,255,240,0.35)');
      gloss(g, R, -0.36, -0.42, 0.16, 0.07, -0.7, 0.7);
    },
    deco(g, R) {
      g.beginPath();
      g.moveTo(0.01 * R, -0.78 * R);
      g.quadraticCurveTo(0.0, -0.98 * R, 0.09 * R, -1.12 * R);
      g.strokeStyle = '#5b3a22';
      g.lineWidth = 0.065 * R;
      g.lineCap = 'round';
      g.stroke();
      g.save();
      g.translate(0.13 * R, -0.98 * R);
      g.rotate(-0.45);
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(0.17 * R, -0.13 * R, 0.36 * R, 0);
      g.quadraticCurveTo(0.17 * R, 0.11 * R, 0, 0);
      const lg = g.createLinearGradient(0, -0.1 * R, 0, 0.1 * R);
      lg.addColorStop(0, '#9cc75a');
      lg.addColorStop(1, '#4f7d28');
      g.fillStyle = lg;
      g.fill();
      g.beginPath();
      g.moveTo(0.02 * R, 0);
      g.lineTo(0.3 * R, -0.005 * R);
      g.strokeStyle = 'rgba(230,245,190,0.5)';
      g.lineWidth = 0.012 * R;
      g.stroke();
      g.restore();
    },
  },
  // Mango sticky rice: sticky rice below, mango slices on top, a drizzle of coconut milk across the middle; mango purée bursts out
  mango: {
    pts: ring((t) => {
      const c = Math.cos(t);
      const s = Math.sin(t);
      const n = c > 0 ? 2.3 : 5;
      return [sg(s) * Math.abs(s) ** (2 / n) * 1.04, -sg(c) * Math.abs(c) ** (2 / n) * (c > 0 ? 0.86 : 0.44) + 0.22];
    }),
    scale: 1.12,
    ooze: ['#bb5d16', '#f3a531', '#ffdb85'],
    crack: ['rgba(120,74,20,0.7)', 'rgba(255,250,232,0.6)'],
    rim: '#fff6dc',
    crumb: '#f6c34e',
    shell(g, R, rnd) {
      const edge = (x) => 0.16 + 0.05 * Math.sin(x * 2.6 + 0.6);
      shade(g, R, [[0, '#fbf8f0'], [0.6, '#efe7d6'], [1, '#cbbb9c']], -0.3, -0.1, 1.3, 0.2);
      for (let i = 0; i < 300; i++) {
        const x = rnd() * 2.2 - 1.1;
        const y = rnd() * 0.75 + 0.05;
        if (y < edge(x) - 0.02) continue;
        g.save();
        g.translate(x * R, y * R);
        g.rotate(rnd() * TAU);
        g.beginPath();
        g.ellipse(0, 0, 0.05 * R, 0.02 * R, 0, 0, TAU);
        g.fillStyle = `rgba(255,254,248,${0.6 + rnd() * 0.4})`;
        g.fill();
        g.strokeStyle = 'rgba(160,146,116,0.35)';
        g.lineWidth = 0.6;
        g.stroke();
        g.restore();
      }
      // Mango slices
      g.save();
      g.beginPath();
      g.moveTo(-1.2 * R, -1 * R);
      for (let x = -1.2; x <= 1.21; x += 0.05) g.lineTo(x * R, edge(x) * R);
      g.lineTo(1.2 * R, -1 * R);
      g.closePath();
      g.clip();
      for (let k = 0; k < 5; k++) {
        const x = lerp(-0.8, 0.8, k / 4);
        g.save();
        g.translate(x * R, -0.16 * R);
        g.rotate(lerp(-0.62, 0.62, k / 4));
        g.beginPath();
        g.ellipse(0, 0, 0.33 * R, 0.68 * R, 0, 0, TAU);
        const mg = g.createRadialGradient(-0.12 * R, -0.25 * R, 0.02 * R, 0, 0, 0.62 * R);
        mg.addColorStop(0, '#ffe08a');
        mg.addColorStop(0.45, '#fbbb3c');
        mg.addColorStop(1, '#de7f16');
        g.fillStyle = mg;
        g.shadowColor = 'rgba(120,60,0,0.35)';
        g.shadowBlur = 0.04 * R;
        g.shadowOffsetX = 0.015 * R;
        g.fill();
        g.shadowColor = 'transparent';
        g.strokeStyle = 'rgba(255,240,190,0.35)';
        g.lineWidth = 0.008 * R;
        for (let i = -2; i <= 2; i++) {
          g.beginPath();
          g.ellipse(i * 0.08 * R, 0, 0.02 * R, 0.55 * R, 0, -1.2, 1.2);
          g.stroke();
        }
        g.restore();
      }
      g.restore();
      // Coconut milk
      g.beginPath();
      for (let x = -1.1; x <= 1.11; x += 0.04) g.lineTo(x * R, (edge(x) + 0.01 * Math.sin(x * 19)) * R);
      g.strokeStyle = '#fdfaf2';
      g.lineWidth = 0.075 * R;
      g.lineCap = 'round';
      g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = 0.022 * R;
      g.stroke();
      glow(g, 0, 0.62 * R, 0.9 * R, 'rgba(60,40,10,0.22)');
      gloss(g, R, -0.42, -0.38, 0.13, 0.06, -0.5, 0.65);
    },
    core(g, R) {
      shade(g, R, [[0, '#fffbea'], [0.55, '#f8e7b6'], [0.9, '#e7c983'], [1, '#c9a55e']], -0.3, -0.2, 1.3, 0.2);
      gloss(g, R, -0.4, -0.32, 0.16, 0.07, -0.5, 0.75);
    },
  },
  // Milk brick: golden crust around snow-white milk jelly; custard bursts out
  milk: {
    pts: ring((t) => {
      const c = Math.cos(t);
      const s = Math.sin(t);
      return [sg(s) * Math.abs(s) ** (2 / 4.4) * 0.9, -sg(c) * Math.abs(c) ** (2 / 4.4) * 0.86 + 0.06];
    }),
    scale: 1,
    ooze: ['#c4892a', '#f3c862', '#fff2bd'],
    crack: ['rgba(98,48,12,0.75)', 'rgba(255,236,190,0.6)'],
    rim: '#ffe7b0',
    crumb: '#e8b261',
    shell(g, R, rnd) {
      // Golden crust: base color + individual breadcrumbs
      shade(g, R, [[0, '#f7d58f'], [0.4, '#e9b25e'], [0.8, '#c9843a'], [1, '#9c5e24']]);
      for (let i = 0; i < 520; i++) {
        const x = rnd() * 2.2 - 1.1;
        const y = rnd() * 2.2 - 1.1;
        const r = lerp(0.008, 0.026, rnd() ** 2) * R;
        const k = rnd();
        g.beginPath();
        g.ellipse(x * R, y * R, r, r * lerp(0.5, 1, rnd()), rnd() * TAU, 0, TAU);
        g.fillStyle = k < 0.55 ? `rgba(255,232,170,${0.35 + k * 0.5})` : `rgba(150,82,26,${0.15 + (k - 0.55) * 0.5})`;
        g.fill();
      }
      const lg = g.createLinearGradient(-0.9 * R, 0, 0.9 * R, 0);
      lg.addColorStop(0, 'rgba(255,240,200,0.1)');
      lg.addColorStop(0.7, 'rgba(0,0,0,0)');
      lg.addColorStop(1, 'rgba(90,40,10,0.2)');
      g.fillStyle = lg;
      g.fillRect(-R, -R, 2 * R, 2 * R);
      // Slightly brighter top face
      g.beginPath();
      g.moveTo(-0.84 * R, -0.42 * R);
      g.bezierCurveTo(-0.6 * R, -0.3 * R, 0.6 * R, -0.3 * R, 0.84 * R, -0.42 * R);
      g.lineTo(0.84 * R, -1 * R);
      g.lineTo(-0.84 * R, -1 * R);
      g.closePath();
      g.fillStyle = 'rgba(255,236,180,0.22)';
      g.fill();
      g.beginPath();
      g.moveTo(-0.84 * R, -0.42 * R);
      g.bezierCurveTo(-0.6 * R, -0.3 * R, 0.6 * R, -0.3 * R, 0.84 * R, -0.42 * R);
      g.strokeStyle = 'rgba(120,64,20,0.3)';
      g.lineWidth = 0.02 * R;
      g.stroke();
      gloss(g, R, -0.42, -0.6, 0.15, 0.045, -0.15, 0.55);
    },
    core(g, R) {
      shade(g, R, [[0, '#ffffff'], [0.5, '#f9f4ea'], [0.88, '#e9dfcb'], [1, '#cfc0a2']]);
      glow(g, 0, 0.1 * R, 0.5 * R, 'rgba(255,214,120,0.18)');
      gloss(g, R, -0.4, -0.52, 0.18, 0.07, -0.3, 0.85);
    },
  },
  // Donut: strawberry icing + rainbow sprinkles over fluffy bread; jam bursts out
  donut: {
    pts: ring((t) => [0.98 * Math.sin(t) * (1 + 0.012 * Math.sin(5 * t + 1)), -0.74 * Math.cos(t) * (1 + 0.012 * Math.sin(5 * t + 1)) + 0.04]),
    hole: { x: 0, y: 0.03, rx: 0.27, ry: 0.15 },
    scale: 1.12,
    ooze: ['#741c29', '#c43c4f', '#f2909b'],
    crack: ['rgba(110,36,52,0.6)', 'rgba(255,236,240,0.6)'],
    rim: '#fff0f2',
    crumb: '#ef9fae',
    shell(g, R, rnd) {
      // Side of the bread
      shade(g, R, [[0, '#f0c98a'], [0.5, '#d9a258'], [0.85, '#b57434'], [1, '#8d5525']], -0.3, -0.3, 1.2, 0.1);
      // Icing (with drips along the bottom edge)
      const icing = new Path2D();
      for (let i = 0; i <= 96; i++) {
        const t = (i / 96) * TAU;
        const drip = Math.cos(t) < 0 ? 0.035 * Math.max(0, Math.sin(7 * t)) ** 2 + 0.02 * Math.sin(13 * t) : 0;
        const x = 0.9 * Math.sin(t);
        const y = -0.64 * Math.cos(t) - 0.04 + (drip > 0 ? drip : 0) * 1.6;
        if (i) icing.lineTo(x * R, y * R);
        else icing.moveTo(x * R, y * R);
      }
      icing.closePath();
      icing.moveTo(0.37 * R, -0.02 * R);
      icing.ellipse(0, -0.02 * R, 0.37 * R, 0.22 * R, 0, 0, TAU);
      g.save();
      g.shadowColor = 'rgba(80,30,20,0.4)';
      g.shadowBlur = 0.03 * R;
      g.shadowOffsetY = 0.015 * R;
      const ig = g.createRadialGradient(-0.3 * R, -0.4 * R, 0.04 * R, 0, -0.04 * R, 1 * R);
      ig.addColorStop(0, '#fbd2da');
      ig.addColorStop(0.45, '#eea0b0');
      ig.addColorStop(1, '#c86179');
      g.fillStyle = ig;
      g.fill(icing, 'evenodd');
      g.restore();
      // Inner wall of the hole
      glow(g, 0, -0.06 * R, 0.4 * R, 'rgba(90,40,20,0.2)');
      g.save();
      g.clip(icing, 'evenodd');
      const cols = ['#f6eedc', '#a8c3a0', '#8fb4c9', '#e6b17e', '#b39ac4', '#f2e2a0'];
      for (let i = 0; i < 70; i++) {
        const t = rnd() * TAU;
        const rr = lerp(0.46, 0.86, rnd());
        const x = Math.sin(t) * rr;
        const y = -Math.cos(t) * rr * 0.7 - 0.04;
        g.save();
        g.translate(x * R, y * R);
        g.rotate(rnd() * TAU);
        g.beginPath();
        g.roundRect(-0.045 * R, -0.013 * R, 0.09 * R, 0.026 * R, 0.013 * R);
        g.fillStyle = cols[(rnd() * cols.length) | 0];
        g.fill();
        g.fillStyle = 'rgba(255,255,255,0.4)';
        g.fillRect(-0.03 * R, -0.01 * R, 0.06 * R, 0.006 * R);
        g.restore();
      }
      gloss(g, R, -0.46, -0.38, 0.14, 0.05, -0.55, 0.7);
      g.restore();
    },
    core(g, R, rnd) {
      shade(g, R, [[0, '#fbedcc'], [0.5, '#eed09c'], [0.85, '#d6a868'], [1, '#b07c40']], -0.3, -0.3, 1.2, 0.1);
      dots(g, R, rnd, 140, 0.006, 0.016, (k) => `rgba(170,120,60,${0.1 + k * 0.15})`);
      glow(g, 0, -0.06 * R, 0.4 * R, 'rgba(90,40,20,0.22)');
      gloss(g, R, -0.45, -0.36, 0.14, 0.05, -0.55, 0.5);
    },
  },
};

for (const F of Object.values(FOODS)) {
  F.pts = F.pts.map(([x, y]) => [x * F.scale, y * F.scale]);
  if (F.hole) F.hole = { x: F.hole.x * F.scale, y: F.hole.y * F.scale, rx: F.hole.rx * F.scale, ry: F.hole.ry * F.scale };
  const xs = F.pts.map((p) => p[0]);
  const ys = F.pts.map((p) => p[1]);
  F.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// One squishy: seed points, pieces, cracks
function makeSquishy(kind, seed) {
  const F = FOODS[kind];
  const rnd = seeded(seed);
  const [x0, y0, x1, y1] = F.box;
  const seeds = [];
  let guard = 0;
  while (seeds.length < CELLS && guard++ < 4000) {
    let best = null;
    let bd = -1;
    for (let k = 0; k < 14; k++) {
      const x = lerp(x0, x1, rnd());
      const y = lerp(y0, y1, rnd());
      if (!inside(F, x, y)) continue;
      let d = Infinity;
      for (const s of seeds) d = Math.min(d, (s[0] - x) ** 2 + (s[1] - y) ** 2);
      if (d > bd) { bd = d; best = [x, y]; }
    }
    if (best) seeds.push(best);
  }
  const polys = voronoi(seeds, [x0 - 0.2, y0 - 0.2, x1 + 0.2, y1 + 0.2]);
  const cells = polys.map((poly) => ({ poly, w: 0, cx: 0, cy: 0, dmg: 0, thr: lerp(0.85, 1.3, rnd()), on: true, nb: [] }));
  // Estimate each piece's area and centroid inside the body from grid samples
  let total = 0;
  const step = 0.045;
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      if (!inside(F, x, y)) continue;
      let bi = 0;
      let bd = Infinity;
      for (let i = 0; i < seeds.length; i++) {
        const d = (seeds[i][0] - x) ** 2 + (seeds[i][1] - y) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      const c = cells[bi];
      c.w++;
      c.cx += x;
      c.cy += y;
      total++;
    }
  }
  for (const c of cells) {
    if (c.w) { c.cx /= c.w; c.cy /= c.w; c.w /= total; } else c.on = false;
  }
  const edges = [];
  polys.forEach((poly, i) => {
    poly.forEach((a, k) => {
      const j = a[2];
      if (j > i) {
        const b = poly[(k + 1) % poly.length];
        edges.push({ i, j, a, b, c: 0, from: 0, len: Math.hypot(b[0] - a[0], b[1] - a[1]) });
        cells[i].nb.push(j);
        cells[j].nb.push(i);
      }
    });
  });
  return { kind, F, cells, edges, seed, gone: 0, burst: false, kneads: 0, phase: 'crack', marks: [] };
}

export default {
  id: 'crispy-squishy',
  label: 'Crispy squishy',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 5c-7.5 0-12.5 11-12.5 20a12.5 12.5 0 0 0 25 0C36.5 16 31.5 5 24 5z"/><path d="M16.5 22l4.5 3 3.5-4.5 4 4 3.5-2" opacity=".6"/><path d="M39 38.5l3.5 1.5-1.5 3.5M8 40l-2.5 2" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    v.canvas.style.background = 'radial-gradient(70% 55% at 50% 58%, rgba(255,226,180,0.07), rgba(0,0,0,0) 70%)';

    const order = shuffle(Object.keys(FOODS)).slice(0, 3);
    let idx = 0;
    let S = null;
    let R = 100;
    let cx = 0;
    let baseY = 0;
    let plate = null;
    let shadowSpr = null;

    let hold = null; // Pointer currently pressing {x, y, q:[unit coordinates]}
    let P = 0; // Pressure 0..1
    let sq = 0; // Squash amount
    let sqV = 0;
    let dentA = 0;
    let wob = 0; // Small wobble after landing
    let wobT = 1;
    let slide = 0;
    let trans = null; // {kind:'out'|'in', t}
    let finished = false;
    let doneTimer = 0;
    let removeHint = null;
    let hiss = null;
    let kneadPressed = false;
    let squeezed = false;
    let lastBuild = 0;
    let crackE = 0; // Amount cracked this frame; drives the sound density
    let lastTickSnd = 0;
    let buzzAt = 0;
    let moveAcc = 0;
    let last = null;
    const timers = new Set();

    const pieces = [];
    const crumbs = [];
    const ooze = [];
    const drips = [];

    /* ---------- Layout ---------- */

    const mkCanvas = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w * v.dpr));
      c.height = Math.max(1, Math.ceil(h * v.dpr));
      return c;
    };

    const buildPlate = () => {
      const rx = Math.min(R * 1.42, v.w / 2 - 8);
      const ry = rx * 0.27;
      const pad = 26;
      const c = mkCanvas(rx * 2 + pad * 2, ry * 2 + pad * 2);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, (rx + pad) * v.dpr, (ry + pad) * v.dpr);
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 18 * v.dpr;
      g.shadowOffsetY = 8 * v.dpr;
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, TAU);
      const pg = g.createLinearGradient(0, -ry, 0, ry);
      pg.addColorStop(0, '#4a443c');
      pg.addColorStop(1, '#2b2723');
      g.fillStyle = pg;
      g.fill();
      g.restore();
      g.beginPath();
      g.ellipse(0, ry * 0.08, rx * 0.74, ry * 0.68, 0, 0, TAU);
      const wg = g.createRadialGradient(-rx * 0.2, -ry * 0.3, 0, 0, 0, rx * 0.8);
      wg.addColorStop(0, '#3d3832');
      wg.addColorStop(1, '#2e2a25');
      g.fillStyle = wg;
      g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.25)';
      g.lineWidth = 2;
      g.stroke();
      g.beginPath();
      g.ellipse(0, 0, rx - 1, ry - 1, 0, Math.PI * 1.05, Math.PI * 1.75);
      g.strokeStyle = 'rgba(255,238,214,0.16)';
      g.lineWidth = 1.5;
      g.stroke();
      plate = { c, x: -rx - pad, y: -ry - pad, w: rx * 2 + pad * 2, h: ry * 2 + pad * 2, rx, ry };

      const sw = R * 2.2;
      const sh = R * 0.6;
      const s = mkCanvas(sw, sh);
      const sg2 = s.getContext('2d');
      sg2.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      sg2.translate(sw / 2, sh / 2);
      sg2.scale(1, sh / sw);
      const gr = sg2.createRadialGradient(0, 0, 0, 0, 0, sw / 2);
      gr.addColorStop(0, 'rgba(0,0,0,0.5)');
      gr.addColorStop(0.5, 'rgba(0,0,0,0.22)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      sg2.fillStyle = gr;
      sg2.fillRect(-sw / 2, -sw / 2, sw, sw);
      shadowSpr = { c: s, w: sw, h: sh };
    };

    // Offscreen images for this squishy: shell, filling, and the shell layer still attached
    const buildTex = () => {
      const F = S.F;
      const [x0, y0, x1, y1] = F.box;
      const pad = 0.16;
      const ox = (x0 - pad) * R;
      const oy = (y0 - pad) * R;
      const tw = (x1 - x0 + pad * 2) * R;
      const th = (y1 - y0 + pad * 2) * R;
      const mk = () => {
        const c = mkCanvas(tw, th);
        const g = c.getContext('2d');
        g.setTransform(v.dpr, 0, 0, v.dpr, -ox * v.dpr, -oy * v.dpr);
        return [c, g];
      };
      const path = new Path2D();
      F.pts.forEach(([x, y], i) => (i ? path.lineTo(x * R, y * R) : path.moveTo(x * R, y * R)));
      path.closePath();
      if (F.hole) {
        path.moveTo((F.hole.x + F.hole.rx) * R, F.hole.y * R);
        path.ellipse(F.hole.x * R, F.hole.y * R, F.hole.rx * R, F.hole.ry * R, 0, 0, TAU);
      }
      const [shellC, sgc] = mk();
      sgc.save();
      sgc.clip(path, 'evenodd');
      F.shell(sgc, R, seeded(S.seed + 7));
      sgc.restore();
      const [coreC, cg] = mk();
      cg.save();
      cg.clip(path, 'evenodd');
      F.core(cg, R, seeded(S.seed + 9));
      cg.lineWidth = 0.1 * R;
      cg.strokeStyle = 'rgba(80,50,20,0.12)';
      cg.stroke(path);
      cg.restore();
      const [layerC, lg] = mk();
      const cellPaths = S.cells.map((c) => {
        const p = new Path2D();
        c.poly.forEach(([x, y], i) => (i ? p.lineTo(x * R, y * R) : p.moveTo(x * R, y * R)));
        p.closePath();
        return p;
      });
      S.tex = { shellC, coreC, layerC, lg, ox, oy, tw, th, R, path, cellPaths };
      S.cy0 = ((y0 + y1) / 2) * R;
      S.baseL = y1 * R;
      buildLayer();
    };

    const buildLayer = () => {
      const T = S.tex;
      const { lg } = T;
      lg.clearRect(T.ox, T.oy, T.tw, T.th);
      const att = new Path2D();
      const det = new Path2D();
      S.cells.forEach((c, i) => (c.on ? att : det).addPath(T.cellPaths[i]));
      S.att = att;
      S.det = det;
      lg.save();
      lg.clip(T.path, 'evenodd');
      // Shell thickness: a dark silhouette, offset slightly down-right, falls on the filling
      lg.save();
      lg.translate(0.8, 1.6);
      lg.fillStyle = 'rgba(50,28,8,0.3)';
      lg.fill(att);
      lg.translate(1.4, 2.2);
      lg.fillStyle = 'rgba(50,28,8,0.13)';
      lg.fill(att);
      lg.restore();
      lg.save();
      lg.clip(att);
      lg.drawImage(T.shellC, T.ox, T.oy, T.tw, T.th);
      lg.restore();
      // Bright edges along the breaks
      lg.beginPath();
      for (const e of S.edges) {
        if (S.cells[e.i].on !== S.cells[e.j].on) {
          lg.moveTo(e.a[0] * R, e.a[1] * R);
          lg.lineTo(e.b[0] * R, e.b[1] * R);
        }
      }
      lg.lineCap = 'round';
      lg.strokeStyle = 'rgba(40,20,0,0.25)';
      lg.lineWidth = 2.8;
      lg.stroke();
      lg.strokeStyle = S.F.rim;
      lg.lineWidth = 1.5;
      lg.stroke();
      lg.restore();
      S.layerDirty = false;
      lastBuild = performance.now();
    };

    const layout = () => {
      const ins = safeInsets();
      const bottom = 26 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const oldR = R;
      const oldCx = cx;
      const oldBase = baseY;
      R = Math.max(40, Math.min(aw / 2.45, ah / 2.85, 190));
      cx = v.w / 2;
      const top = TOP + (ah - 2.75 * R) / 2 + 0.1 * R;
      baseY = top + 2.2 * R;
      // Rescale things that have already fallen, too
      if (oldBase) {
        const k = R / oldR;
        const mv = (o) => {
          o.x = cx + (o.x - oldCx) * k;
          o.y = baseY + (o.y - oldBase) * k;
          if (o.fy != null) o.fy = baseY + (o.fy - oldBase) * k;
        };
        for (const p of pieces) { mv(p); p.k *= k; }
        for (const c of crumbs) mv(c);
        for (const o of ooze) { mv(o); o.r *= k; if (o.r1) o.r1 *= k; if (o.r0) o.r0 *= k; }
        for (const d of drips) {
          d.pts.forEach((pt) => { pt[0] = cx + (pt[0] - oldCx) * k; pt[1] = baseY + (pt[1] - oldBase) * k; });
          mv(d);
          d.r *= k;
          d.len *= k;
        }
      }
      buildPlate();
      if (S) buildTex();
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: cx, y: baseY - (S.baseL - S.cy0) });
    };

    const start = (i) => {
      S = makeSquishy(order[i], (Math.random() * 1e9) | 0);
      buildTex();
      P = 0;
      sq = 0;
      sqV = 0;
      dentA = 0;
      kneadPressed = false;
    };

    start(0);
    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Coordinate conversion ---------- */

    const sxOf = () => 1 + sq * 0.5 + wob * 0.04;
    const syOf = () => 1 - sq - wob * 0.05;
    // Screen → unit coordinates (points outside the body snap back to the nearest edge)
    const toUnit = (x, y) => {
      const ux = (x - cx - slide) / (sxOf() * R);
      const uy = ((y - baseY) / syOf() + S.baseL) / R;
      if (inside(S.F, ux, uy)) return [ux, uy];
      let p;
      if (inHole(S.F.hole, ux, uy)) {
        const h = S.F.hole;
        const a = Math.atan2((uy - h.y) / h.ry, (ux - h.x) / h.rx);
        p = [h.x + Math.cos(a) * h.rx * 1.25, h.y + Math.sin(a) * h.ry * 1.4];
      } else {
        p = nearestOnPoly(S.F.pts, ux, uy);
        const c = S.cy0 / R;
        const d = Math.hypot(p[0], p[1] - c) || 1;
        p = [p[0] - (p[0] / d) * 0.06, p[1] - ((p[1] - c) / d) * 0.06];
      }
      return p;
    };
    const toWorld = (ux, uy) => [cx + ux * R * sxOf(), baseY + (uy * R - S.baseL) * syOf()];

    /* ---------- Interaction ---------- */

    const detach = (c, i, push = 1) => {
      if (!c.on) return;
      c.on = false;
      S.gone += c.w;
      S.layerDirty = true;
      const T = S.tex;
      // Sprite for this piece
      let bx0 = Infinity;
      let by0 = Infinity;
      let bx1 = -Infinity;
      let by1 = -Infinity;
      for (const [x, y] of c.poly) {
        bx0 = Math.min(bx0, x * R);
        by0 = Math.min(by0, y * R);
        bx1 = Math.max(bx1, x * R);
        by1 = Math.max(by1, y * R);
      }
      bx0 = Math.max(bx0, T.ox) - 3;
      by0 = Math.max(by0, T.oy) - 3;
      bx1 = Math.min(bx1, T.ox + T.tw) + 3;
      by1 = Math.min(by1, T.oy + T.th) + 3;
      const w = bx1 - bx0;
      const h = by1 - by0;
      const spr = mkCanvas(w, h);
      const g = spr.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, -bx0 * v.dpr, -by0 * v.dpr);
      g.save();
      g.clip(T.path, 'evenodd');
      g.clip(T.cellPaths[i]);
      g.drawImage(T.shellC, T.ox, T.oy, T.tw, T.th);
      g.lineWidth = 2.6;
      g.strokeStyle = S.F.rim;
      g.stroke(T.cellPaths[i]);
      g.lineWidth = 0.8;
      g.strokeStyle = 'rgba(40,20,0,0.35)';
      g.stroke(T.cellPaths[i]);
      g.restore();
      const [x, y] = toWorld(c.cx, c.cy);
      const [bcx, bcy] = toWorld(0, S.cy0 / R);
      const dx = x - bcx;
      const dy = y - bcy;
      const d = Math.hypot(dx, dy) || 1;
      const sp = rand(50, 150) * (0.5 + P) * push;
      pieces.push({
        spr, w, h, ox: bx0 - c.cx * R, oy: by0 - c.cy * R, k: 1,
        x, y, vx: (dx / d) * sp + rand(-30, 30), vy: (dy / d) * sp * 0.5 - rand(40, 170) * push,
        a: 0, va: rand(-7, 7), fy: baseY + rand(-0.03, 0.42) * R, flat: 1, rest: false, bounce: 0,
      });
      for (let k = 0; k < 3; k++) {
        crumbs.push({ x: x + rand(-6, 6), y: y + rand(-6, 6), vx: rand(-80, 80), vy: rand(-160, -20), s: rand(1.2, 2.6), fy: baseY + rand(0, 0.4) * R, life: rand(1.2, 2.2), col: S.F.crumb });
      }
      crackE += 0.5;
    };

    const press = (q, amt, rad) => {
      for (const c of S.cells) {
        if (!c.on) continue;
        const d = Math.hypot(c.cx - q[0], c.cy - q[1]);
        c.dmg += amt * Math.exp(-((d / rad) ** 2));
      }
    };

    const addMark = (q) => {
      const rays = Array.from({ length: 4 + ((Math.random() * 3) | 0) }, () => [rand(0, TAU), rand(0.05, 0.13)]);
      S.marks.push({ q, rays, t: 0 });
      if (S.marks.length > 14) S.marks.shift();
    };

    // A trickle running down the surface: records the points it passes and draws them as a smooth thick line
    const addDrip = (x, y, r, sp) => drips.push({ pts: [[x, y]], x, y, r, sp, len: rand(0.35, 1.3) * R, gone: 0 });
    const spray = (x, y, n, s0, s1, r0, r1) => {
      for (let i = 0; i < n; i++) {
        const a = rand(-Math.PI * 0.95, -Math.PI * 0.05);
        const s = rand(s0, s1);
        ooze.push({ x, y, vx: Math.cos(a) * s * 0.8, vy: Math.sin(a) * s, r: rand(r0, r1) * R, st: 'air', fy: baseY + rand(0.02, 0.3) * R });
      }
    };

    const startBurst = (q) => {
      S.burst = true;
      const [x, y] = toWorld(q[0], q[1]);
      // A big blob left at the opening
      ooze.push({ x, y, vx: 0, vy: 0, r: 0, r1: 0.17 * R, st: 'face', grow: true });
      ooze.push({ x: x + 0.08 * R, y: y + 0.05 * R, vx: 0, vy: 0, r: 0, r1: 0.11 * R, st: 'face', grow: true });
      for (let i = 0; i < 5; i++) addDrip(x + rand(-0.15, 0.15) * R, y + rand(0, 0.08) * R, rand(0.035, 0.07) * R, rand(30, 80));
      spray(x, y, 18, 90, 300, 0.035, 0.075);
      S.anchor = q;
      splat(1);
      api.haptic([14, 40, 22]);
    };

    const squeeze = () => {
      const q = S.anchor ?? [0, S.cy0 / R];
      const [x, y] = toWorld(q[0], q[1]);
      for (let i = 0; i < 2; i++) addDrip(x + rand(-0.1, 0.1) * R, y + rand(0, 0.06) * R, rand(0.03, 0.06) * R, rand(30, 70));
      spray(x, y, 6, 70, 200, 0.03, 0.055);
      splat(0.45);
      api.haptic(12);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (trans || finished) return;
        removeHint?.();
        removeHint = null;
        const q = toUnit(p.x, p.y);
        hold = { x: p.x, y: p.y, q };
        last = { x: p.x, y: p.y };
        getBank();
        if (S.phase === 'crack') {
          // The first press makes a ring of cracks and the first crunch right away
          P = Math.max(P, 0.42);
          press(q, 0.72, 0.28);
          addMark(q);
          crackle(9, 0.06, 1);
          api.haptic(8);
        } else if (S.phase === 'knead') {
          kneadPressed = true;
          squeezed = false;
          if (!hiss) hiss = api.sfx.hiss({ type: 'lowpass', freq: 380, q: 0.8 });
        }
      },
      move(p, held) {
        if (!held || !hold) return;
        const d = Math.hypot(p.x - last.x, p.y - last.y);
        last = { x: p.x, y: p.y };
        moveAcc += d;
        hold.x = p.x;
        hold.y = p.y;
        hold.q = toUnit(p.x, p.y);
        // Dragging also cracks the shell along the way
        if (S.phase === 'crack' && moveAcc > R * 0.18) {
          moveAcc = 0;
          press(hold.q, 0.32, 0.2);
          if (Math.random() < 0.5) addMark(hold.q);
        }
      },
      up() {
        if (!hold) return;
        hold = null;
        if (S.phase === 'knead' && kneadPressed) {
          kneadPressed = false;
          if (P > 0.18) S.kneads++;
          if (S.kneads >= 2) { S.phase = 'settle'; S.settle = 0; }
        }
      },
    });

    /* ---------- Update ---------- */

    const shake = () => {
      // Only a little shell left: shake it all off on release (so peeling always reaches 100%)
      const cur = S;
      cur.cells.forEach((c, i) => {
        if (!c.on) return;
        const id = setTimeout(() => { timers.delete(id); if (S === cur) detach(c, i, 0.6); }, rand(0, 220));
        timers.add(id);
      });
      S.phase = 'knead';
      if (!S.burst) startBurst([0, S.cy0 / R]);
      crackle(14, 0.25, 0.8);
    };

    const nextSquishy = () => {
      if (idx >= 2) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 320);
        return;
      }
      trans = { kind: 'out', t: 0 };
      api.sfx.swish({ dur: 0.35, gain: 0.3, from: 500, to: 1400 });
    };

    const update = (dt) => {
      // Transition: the whole plate slides out and the next one slides in
      if (trans) {
        trans.t += dt / (trans.kind === 'out' ? 0.45 : 0.55);
        if (trans.kind === 'out') {
          slide = -v.w * ease.outCubic(Math.min(1, trans.t)) * 1.05;
          if (trans.t >= 1) {
            pieces.length = 0;
            crumbs.length = 0;
            ooze.length = 0;
            drips.length = 0;
            idx++;
            start(idx);
            trans = { kind: 'in', t: 0 };
            slide = v.w;
          }
        } else {
          slide = v.w * (1 - ease.outCubic(Math.min(1, trans.t)));
          if (trans.t >= 1) {
            slide = 0;
            trans = null;
            if (!reducedMotion) { wob = 0.9; wobT = 0; }
            api.sfx.thud({ gain: 0.35, pitch: 1.4 });
          }
        }
      }

      if (hold) P += (1 - P) * (1 - Math.exp(-dt * 1.05));
      else P = Math.max(0, P - dt * 4);

      // Squash: stiff while the shell is intact, softer as more shell falls off; after release, the soft core slowly springs back
      const soft = S.phase === 'crack' ? S.gone : 1;
      const target = P * lerp(0.05, 0.3, soft * soft);
      const prev = sq;
      if (target > sq) sq += (target - sq) * (1 - Math.exp(-dt * (S.phase === 'crack' ? 14 : 6)));
      else sq += (target - sq) * (1 - Math.exp(-dt * lerp(10, 1.7, soft)));
      sqV = (sq - prev) / Math.max(dt, 1e-3);
      dentA += ((hold && S.phase === 'knead' ? 1 : 0) - dentA) * (1 - Math.exp(-dt * (hold ? 8 : 1.6)));
      if (wobT < 1) {
        wobT = Math.min(1, wobT + dt / 0.7);
        wob = 0.9 * Math.sin(wobT * Math.PI * 4) * (1 - wobT) ** 2;
      } else wob = 0;

      if (S.phase === 'crack') {
        if (hold) {
          const rad = 0.22 + 0.8 * P;
          press(hold.q, dt * (0.25 + 1.4 * P), rad);
        }
        // Cracks grow outward
        for (const e of S.edges) {
          const ci = S.cells[e.i];
          const cj = S.cells[e.j];
          if (!ci.on || !cj.on) continue;
          const tgt = clamp(((ci.dmg + cj.dmg) / 2 - 0.12) / 0.5, 0, 1);
          if (tgt > e.c) {
            if (e.c === 0 && hold) {
              const q = hold.q;
              e.from = (e.a[0] - q[0]) ** 2 + (e.a[1] - q[1]) ** 2 <= (e.b[0] - q[0]) ** 2 + (e.b[1] - q[1]) ** 2 ? 0 : 1;
            }
            const inc = Math.min(tgt - e.c, dt * 4.5);
            e.c += inc;
            crackE += inc * e.len * 3;
          }
        }
        S.cells.forEach((c, i) => {
          if (!c.on) return;
          if (c.dmg > c.thr) detach(c, i);
          else if (c.dmg > 0.3 && c.nb.every((j) => !S.cells[j].on)) detach(c, i, 0.5);
        });
        if (!S.burst && S.gone > 0.42 && P > 0.5 && hold) startBurst(hold.q);
        if (S.gone >= 0.86 && !hold) shake();
      } else if (S.phase === 'knead') {
        if (hold && kneadPressed && !squeezed && P > 0.55) {
          squeezed = true;
          squeeze();
        }
      } else if (S.phase === 'settle') {
        S.settle += dt;
        if (S.settle > 0.8 && !trans && !finished) {
          S.phase = 'done';
          nextSquishy();
        }
      }
      hiss?.set(S.phase === 'crack' ? 0 : clamp(Math.abs(sqV) * 1.6, 0, 0.75), 260 + Math.min(260, Math.abs(sqV) * 500));

      // Crunch: density follows the cracking rate
      if (crackE > 0) {
        const n = Math.min(10, Math.floor(crackE * 1.4 + Math.random()));
        if (n > 0) crackle(n, dt, 0.9);
        if (crackE > 0.6 && performance.now() - buzzAt > 70) {
          api.haptic(4);
          buzzAt = performance.now();
        }
        crackE = 0;
      }
      if (S.layerDirty && performance.now() - lastBuild > 40) buildLayer();
      for (const m of S.marks) m.t = Math.min(1, m.t + dt / 0.18);

      // Shell pieces: gravity, a bounce on the plate, then lying flat
      for (const p of pieces) {
        if (p.rest) {
          p.vx *= Math.exp(-dt * 9);
          p.x += p.vx * dt;
          p.flat += (0.58 - p.flat) * (1 - Math.exp(-dt * 10));
          continue;
        }
        p.vy += 2300 * dt;
        p.x += p.vx * dt;
        const lim = Math.min(plate.rx * 1.08, v.w / 2 - 14);
        if (Math.abs(p.x - cx) > lim) { p.x = cx + Math.sign(p.x - cx) * lim; p.vx = -p.vx * 0.3; }
        p.y += p.vy * dt;
        p.a += p.va * dt;
        if (p.y >= p.fy && p.vy > 0) {
          p.y = p.fy;
          const imp = p.vy;
          if (imp > 160 && p.bounce < 2) {
            p.vy = -imp * 0.28;
            p.vx *= 0.55;
            p.va *= 0.5;
            p.bounce++;
          } else {
            p.rest = true;
            p.vy = 0;
          }
          const now = performance.now();
          if (now - lastTickSnd > 18) {
            lastTickSnd = now;
            const b = getBank();
            play(b.ticks[(Math.random() * b.ticks.length) | 0], clamp(imp / 1400, 0.05, 0.4), rand(0.9, 1.25));
          }
        }
      }
      for (let i = crumbs.length - 1; i >= 0; i--) {
        const c = crumbs[i];
        c.life -= dt;
        if (c.life <= 0) { crumbs.splice(i, 1); continue; }
        if (c.y < c.fy) {
          c.vy += 1800 * dt;
          c.x += c.vx * dt;
          c.y = Math.min(c.fy, c.y + c.vy * dt);
        }
      }
      // Filling: what stays on the surface slowly runs down and leaves a trail; what sprays out lands on the plate and spreads
      for (const d of drips) {
        if (d.sp <= 0) continue;
        // Slows down as it runs and stops at the end of its length; past the body's edge it drips down
        const sp = d.sp * clamp(1 - d.gone / d.len, 0.15, 1);
        d.y += sp * dt;
        d.x += Math.sin(d.y * 0.04 + d.r) * 5 * dt;
        d.gone += sp * dt;
        const lp = d.pts[d.pts.length - 1];
        if (Math.hypot(d.x - lp[0], d.y - lp[1]) > 3) d.pts.push([d.x, d.y]);
        const ux = (d.x - cx) / (sxOf() * R);
        const uy = ((d.y - baseY) / syOf() + S.baseL) / R;
        if (!inside(S.F, ux, uy - (d.r * 0.5) / R)) {
          d.sp = 0;
          ooze.push({ x: d.x, y: d.y, vx: 0, vy: 60, r: d.r * 1.1, st: 'air', fy: Math.max(d.y + 4, baseY + rand(0.02, 0.2) * R) });
        } else if (d.gone > d.len) d.sp = 0;
      }
      for (const o of ooze) {
        if (o.grow) o.r += (o.r1 - o.r) * (1 - Math.exp(-dt * 7));
        if (o.st === 'air') {
          o.vy += 1500 * dt;
          o.vx *= Math.exp(-dt * 1.5);
          o.x += o.vx * dt;
          const lim = Math.min(plate.rx * 1.02, v.w / 2 - 14);
          if (Math.abs(o.x - cx) > lim) { o.x = cx + Math.sign(o.x - cx) * lim; o.vx = -o.vx * 0.2; }
          o.y += o.vy * dt;
          if (o.y >= o.fy) {
            o.y = o.fy;
            o.st = 'pool';
            o.vx *= 0.3;
            o.r0 = o.r;
            if (Math.random() < 0.25) {
              const b = getBank();
              play(b.bubbles[(Math.random() * b.bubbles.length) | 0], 0.08, rand(0.7, 1.1));
            }
          }
        } else if (o.st === 'pool') {
          o.vx *= Math.exp(-dt * 6);
          o.x += o.vx * dt;
          if (o.r < o.r0 * 1.7) o.r += o.r0 * 0.9 * dt;
        }
      }
    };

    /* ---------- Drawing ---------- */

    const drawOoze = () => {
      if (!ooze.length && !drips.length) return;
      const [dark, base, light] = S.F.ooze;
      const pass = (fill, k, ox, oy, grow) => {
        ctx.beginPath();
        for (const o of ooze) {
          const r = o.r * k + grow;
          if (r <= 0.3) continue;
          const fl = o.st === 'pool' ? 0.45 : 1;
          const x = o.x + ox * o.r;
          const y = o.y + oy * o.r * fl;
          ctx.moveTo(x + r, y);
          ctx.ellipse(x, y, r, r * fl, 0, 0, TAU);
        }
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = fill;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const d of drips) {
          ctx.beginPath();
          d.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x + ox * d.r, y + oy * d.r) : ctx.moveTo(x + ox * d.r, y + oy * d.r)));
          ctx.lineTo(d.x + ox * d.r, d.y + oy * d.r);
          ctx.lineWidth = d.r * 1.5 * k + grow * 2;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(d.x + ox * d.r, d.y + oy * d.r, d.r * k + grow, 0, TAU);
          ctx.fill();
        }
      };
      pass(dark, 1, 0.03, 0.06, 1.2);
      pass(base, 1, 0, 0, 0);
      ctx.globalAlpha = 0.55;
      pass(light, 0.55, -0.22, -0.22, 0);
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      for (const o of ooze) {
        if (o.st !== 'face' && o.r < R * 0.06) continue;
        const fl = o.st === 'pool' ? 0.45 : 1;
        const x = o.x - o.r * 0.3;
        const y = o.y - o.r * 0.36 * fl;
        ctx.moveTo(x + o.r * 0.2, y);
        ctx.ellipse(x, y, o.r * 0.2, o.r * 0.12 * fl, -0.6, 0, TAU);
      }
      for (const d of drips) {
        const x = d.x - d.r * 0.3;
        const y = d.y - d.r * 0.3;
        ctx.moveTo(x + d.r * 0.22, y);
        ctx.ellipse(x, y, d.r * 0.22, d.r * 0.14, -0.6, 0, TAU);
      }
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const drawPiece = (p) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(p.k, p.k * p.flat);
      ctx.rotate(p.a);
      ctx.drawImage(p.spr, p.ox, p.oy, p.w, p.h);
      ctx.restore();
    };

    const drawBody = () => {
      const T = S.tex;
      const F = S.F;
      ctx.drawImage(T.coreC, T.ox, T.oy, T.tw, T.th);
      // Filling bulges out where the shell has fallen off
      const bulge = S.phase === 'crack' ? 0.05 * P * Math.min(1, S.gone * 3) : 0;
      if (bulge > 0.002) {
        ctx.save();
        ctx.clip(S.det);
        ctx.translate(0, S.cy0);
        ctx.scale(1 + bulge, 1 + bulge);
        ctx.translate(0, -S.cy0);
        ctx.drawImage(T.coreC, T.ox, T.oy, T.tw, T.th);
        ctx.restore();
      }
      ctx.drawImage(T.layerC, T.ox, T.oy, T.tw, T.th);
      // Cracks
      if (S.gone < 1) {
        ctx.save();
        ctx.clip(T.path, 'evenodd');
        ctx.clip(S.att);
        const segs = [[], [], []];
        for (const e of S.edges) {
          if (e.c <= 0 || !S.cells[e.i].on || !S.cells[e.j].on) continue;
          const [p0, p1] = e.from ? [e.b, e.a] : [e.a, e.b];
          const dm = (S.cells[e.i].dmg + S.cells[e.j].dmg) / 2;
          segs[dm > 0.8 ? 2 : dm > 0.55 ? 1 : 0].push([p0[0] * R, p0[1] * R, lerp(p0[0], p1[0], e.c) * R, lerp(p0[1], p1[1], e.c) * R]);
        }
        for (const m of S.marks) {
          for (const [a, l] of m.rays) {
            segs[0].push([m.q[0] * R, m.q[1] * R, (m.q[0] + Math.cos(a) * l * m.t) * R, (m.q[1] + Math.sin(a) * l * m.t) * R]);
          }
        }
        ctx.lineCap = 'round';
        segs.forEach((list, k) => {
          if (!list.length) return;
          ctx.beginPath();
          for (const [x0, y0, x1, y1] of list) {
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
          }
          ctx.strokeStyle = F.crack[0];
          ctx.lineWidth = 1.1 + k * 0.9;
          ctx.stroke();
          ctx.save();
          ctx.translate(0.7, 1);
          ctx.strokeStyle = F.crack[1];
          ctx.lineWidth = 0.7 + k * 0.3;
          ctx.stroke();
          ctx.restore();
        });
        ctx.restore();
      }
      F.deco?.(ctx, R);
      // Dent left by the finger while squeezing
      const q = hold?.q ?? S.lastQ;
      if (dentA > 0.01 && q) {
        S.lastQ = q;
        ctx.save();
        ctx.clip(T.path, 'evenodd');
        const x = q[0] * R;
        const y = q[1] * R;
        const r = R * (0.32 + 0.12 * P);
        const g = ctx.createRadialGradient(x - r * 0.08, y - r * 0.1, 0, x, y, r);
        g.addColorStop(0, `rgba(60,36,14,${0.22 * dentA})`);
        g.addColorStop(0.6, `rgba(60,36,14,${0.08 * dentA})`);
        g.addColorStop(0.82, `rgba(255,250,236,${0.16 * dentA})`);
        g.addColorStop(1, 'rgba(255,250,236,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
        ctx.restore();
      }
    };

    const draw = () => {
      v.clear();
      ctx.save();
      ctx.translate(slide, 0);
      const plateY = baseY + 0.06 * R;
      ctx.drawImage(plate.c, cx + plate.x, plateY + plate.y, plate.w, plate.h);
      const sx = sxOf();
      const sy = syOf();
      const bw = (S.F.box[2] - S.F.box[0]) / 2;
      ctx.drawImage(shadowSpr.c, cx - shadowSpr.w * 0.5 * bw * sx, baseY - shadowSpr.h * 0.42, shadowSpr.w * bw * sx, shadowSpr.h * 0.8);
      for (const p of pieces) if (p.rest && p.fy < baseY) drawPiece(p);
      ctx.save();
      ctx.translate(cx, baseY);
      ctx.scale(sx, sy);
      ctx.translate(0, -S.baseL);
      drawBody();
      ctx.restore();
      for (const p of pieces) if (p.rest && p.fy >= baseY) drawPiece(p);
      drawOoze();
      for (const p of pieces) if (!p.rest) drawPiece(p);
      for (const c of crumbs) {
        ctx.globalAlpha = clamp(c.life * 2, 0, 1);
        ctx.fillStyle = c.col;
        ctx.fillRect(c.x - c.s / 2, c.y - c.s / 2, c.s, c.s);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    };

    const stopLoop = loop((dt) => {
      update(dt);
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      timers.forEach(clearTimeout);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      v.destroy();
    };
  },
};
