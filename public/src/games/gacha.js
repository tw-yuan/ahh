import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, shuffle, safeInsets, audioContext, audioOut } from '../kit.js';

// Capsule toy machine: circle a finger around the crank (or just tap the crank) to turn it; each full turn drops a capsule.
// Tap a capsule to twist it open; a randomly generated figurine pops out and flies onto the shelf. Opening three finishes the game.
// Capsules in the globe use simple rigid-body collisions in coordinates normalized to a globe radius of 1, so rotation only rescales them.

const TOP = 76;
const BOTTOM = 22;
const TAU = Math.PI * 2;
const CR = 0.2; // capsule radius (as a fraction of the globe radius)
const NOTCH = TAU / 12; // one ratchet notch
const GOAL = 3;

const CAP = [
  [214, 112, 100],
  [228, 170, 88],
  [128, 178, 130],
  [108, 160, 204],
  [170, 136, 200],
  [232, 206, 110],
  [226, 140, 164],
  [96, 172, 168],
];
const BODY = [184, 86, 70];

const rgb = (c, a = 1, k = 1) => `rgba(${clamp(c[0] * k, 0, 255) | 0},${clamp(c[1] * k, 0, 255) | 0},${clamp(c[2] * k, 0, 255) | 0},${a})`;
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

/* ---------- Sound ---------- */

let NB = null;
const live = [];
const ac = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
const voice = (a, dur, max = 14) => {
  const now = a.currentTime;
  for (let i = live.length - 1; i >= 0; i--) if (live[i] < now) live.splice(i, 1);
  if (live.length >= max) return false;
  live.push(now + dur);
  return true;
};
const noiseBuf = (a) => {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return NB;
};
const env = (a, t, peak, attack, decay) => {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
};
const noiseHit = (a, t, type, freq, q, peak, decay, attack = 0.0008) => {
  const s = a.createBufferSource();
  s.buffer = noiseBuf(a);
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  s.connect(f).connect(env(a, t, peak, attack, decay));
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + decay + 0.05);
};
const osc = (a, t, type, f0, f1, peak, attack, decay) => {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  o.connect(env(a, t, peak, attack, decay));
  o.start(t);
  o.stop(t + attack + decay + 0.05);
};

const snd = {
  // Ratchet click: a very short noise burst into a 1.5 kHz resonance
  ratchet(back = false) {
    const a = ac();
    if (!a || !voice(a, 0.05)) return;
    const t = a.currentTime;
    const f = (back ? 1250 : 1500) * rand(0.97, 1.03);
    noiseHit(a, t, 'bandpass', f, 14, 0.55, 0.035);
    noiseHit(a, t, 'highpass', 4200, 0.7, 0.16, 0.004);
    osc(a, t, 'sine', 260, 200, 0.05, 0.001, 0.025);
  },
  // Capsule drops into the mechanism: a metallic clank + a dull thud
  clunk() {
    const a = ac();
    if (!a || !voice(a, 0.2)) return;
    const t = a.currentTime;
    noiseHit(a, t, 'bandpass', 900, 5, 0.4, 0.06);
    osc(a, t, 'sine', 150, 70, 0.35, 0.002, 0.12);
    noiseHit(a, t + 0.05, 'bandpass', 1500, 10, 0.25, 0.04);
  },
  // Lands on the table: a low-passed thump + hollow plastic resonance
  bump(k = 1) {
    const a = ac();
    if (!a || !voice(a, 0.15)) return;
    const t = a.currentTime;
    osc(a, t, 'sine', 190 * (1.6 - k * 0.6), 85, 0.45 * k, 0.002, 0.09);
    noiseHit(a, t, 'lowpass', 520, 0.8, 0.45 * k, 0.05);
    noiseHit(a, t, 'bandpass', 1350 * rand(0.95, 1.05), 7, 0.16 * k, 0.04);
  },
  // Capsules knocking into each other in the globe
  clack(k = 1) {
    const a = ac();
    if (!a || !voice(a, 0.04, 10)) return;
    const t = a.currentTime;
    noiseHit(a, t, 'bandpass', rand(2300, 3300), 5, 0.22 * k, 0.018);
    osc(a, t, 'triangle', rand(1600, 2100), 1500, 0.05 * k, 0.001, 0.02);
  },
  // Twisting open: a plastic friction sweep (in jerky steps) + a pop
  twist(dur) {
    const a = ac();
    if (!a || !voice(a, dur + 0.1)) return;
    const t = a.currentTime;
    const s = a.createBufferSource();
    s.buffer = noiseBuf(a);
    const f = a.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 2.2;
    f.frequency.setValueAtTime(700, t);
    f.frequency.exponentialRampToValueAtTime(2700, t + dur);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t);
    // Stick-slip friction: the volume moves in jerky steps
    for (let k = 0, tt = 0; tt < dur; k++, tt += 0.028) g.gain.setValueAtTime(k % 2 ? 0.08 : 0.32, t + tt);
    g.gain.setValueAtTime(0.2, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.03);
    s.connect(f).connect(g).connect(audioOut());
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.06);
  },
  pop() {
    const a = ac();
    if (!a || !voice(a, 0.12)) return;
    const t = a.currentTime;
    osc(a, t, 'sine', 420, 140, 0.5, 0.002, 0.07);
    noiseHit(a, t, 'bandpass', 1800, 1.3, 0.55, 0.035);
    noiseHit(a, t, 'highpass', 5200, 0.7, 0.15, 0.01);
  },
  sparkle(i = 0) {
    const a = ac();
    if (!a || !voice(a, 0.6)) return;
    const t = a.currentTime;
    const f = [1046.5, 1174.7, 1318.5, 1568, 1760][i % 5];
    osc(a, t, 'sine', f, f, 0.12, 0.004, 0.5);
    osc(a, t + 0.07, 'sine', f * 1.5, f * 1.5, 0.06, 0.004, 0.35);
  },
  tock() {
    const a = ac();
    if (!a || !voice(a, 0.1)) return;
    const t = a.currentTime;
    osc(a, t, 'triangle', 560, 400, 0.4, 0.001, 0.06);
    noiseHit(a, t, 'bandpass', 1900, 2, 0.25, 0.025);
  },
};

/* ---------- Figurines (randomly generated in code) ---------- */

const PASTEL = [
  [244, 226, 200], [240, 196, 170], [186, 214, 176], [176, 204, 226],
  [208, 190, 226], [244, 220, 140], [236, 176, 180], [214, 206, 196],
];

function makeFigure(type, r) {
  const pick = (list) => list[Math.floor(r() * list.length)];
  return {
    type,
    body: pick(PASTEL),
    accent: pick(CAP),
    ears: pick(['round', 'pointy', 'long', 'sprout', 'none']),
    mouth: pick(['w', 'o', 'dot']),
    belly: r() < 0.5,
    spots: r() < 0.35,
    plant: pick(['cactus', 'rosette', 'tulip']),
    tilt: (r() - 0.5) * 0.12,
    seed: Math.floor(r() * 1e6),
  };
}

// Draw a figurine on g: the origin is the center of the base, u is the unit length
function paintFigure(g, f, u) {
  const r = seeded(f.seed);
  const eye = (x, y, s = 1) => {
    g.beginPath();
    g.ellipse(x, y, 0.085 * u * s, 0.1 * u * s, 0, 0, TAU);
    g.fillStyle = '#2b2420';
    g.fill();
    g.beginPath();
    g.arc(x - 0.03 * u * s, y - 0.035 * u * s, 0.028 * u * s, 0, TAU);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.fill();
  };
  const blush = (x, y) => {
    g.beginPath();
    g.ellipse(x, y, 0.13 * u, 0.07 * u, 0, 0, TAU);
    g.fillStyle = 'rgba(232,120,120,0.38)';
    g.fill();
  };
  const mouth = (y) => {
    g.beginPath();
    if (f.mouth === 'w') {
      g.arc(-0.07 * u, y, 0.07 * u, 0.15, Math.PI - 0.15);
      g.moveTo(0.14 * u, y);
      g.arc(0.07 * u, y, 0.07 * u, 0.15, Math.PI - 0.15);
    } else if (f.mouth === 'o') {
      g.ellipse(0, y + 0.03 * u, 0.05 * u, 0.065 * u, 0, 0, TAU);
    } else {
      g.arc(0, y, 0.035 * u, 0, TAU);
    }
    g.strokeStyle = '#3a2a24';
    g.lineWidth = 0.045 * u;
    g.lineCap = 'round';
    g.stroke();
  };
  const shade = (cx, cy, rad, c) => {
    const gr = g.createRadialGradient(cx - rad * 0.4, cy - rad * 0.45, rad * 0.05, cx, cy, rad * 1.15);
    gr.addColorStop(0, rgb(c, 1, 1.12));
    gr.addColorStop(0.6, rgb(c));
    gr.addColorStop(1, rgb(c, 1, 0.72));
    return gr;
  };

  // Base
  g.beginPath();
  g.ellipse(0, -0.1 * u, 1.02 * u, 0.26 * u, 0, 0, TAU);
  g.fillStyle = '#2e2924';
  g.fill();
  g.beginPath();
  g.ellipse(0, -0.17 * u, 1.0 * u, 0.24 * u, 0, 0, TAU);
  const bg = g.createLinearGradient(-u, 0, u, 0);
  bg.addColorStop(0, '#5a5148');
  bg.addColorStop(0.4, '#857a6c');
  bg.addColorStop(1, '#4a423a');
  g.fillStyle = bg;
  g.fill();

  g.save();
  g.translate(0, -0.2 * u);
  g.rotate(f.tilt);
  const c = f.body;

  if (f.type === 'critter') {
    // Ears (behind the body)
    if (f.ears !== 'none') {
      for (const s of [-1, 1]) {
        g.beginPath();
        if (f.ears === 'round') g.arc(s * 0.55 * u, -1.72 * u, 0.27 * u, 0, TAU);
        else if (f.ears === 'pointy') {
          g.moveTo(s * 0.25 * u, -1.75 * u);
          g.lineTo(s * 0.68 * u, -2.2 * u);
          g.lineTo(s * 0.8 * u, -1.45 * u);
        } else if (f.ears === 'long') g.ellipse(s * 0.32 * u, -2.15 * u, 0.17 * u, 0.55 * u, s * 0.2, 0, TAU);
        if (f.ears !== 'sprout') {
          g.fillStyle = rgb(c, 1, 0.92);
          g.fill();
        }
      }
      if (f.ears === 'sprout') {
        g.beginPath();
        g.moveTo(0, -1.85 * u);
        g.quadraticCurveTo(0.05 * u, -2.15 * u, 0, -2.3 * u);
        g.strokeStyle = '#6f9a5c';
        g.lineWidth = 0.07 * u;
        g.stroke();
        for (const s of [-1, 1]) {
          g.beginPath();
          g.ellipse(s * 0.2 * u, -2.32 * u, 0.22 * u, 0.1 * u, s * -0.5, 0, TAU);
          g.fillStyle = '#8fbf72';
          g.fill();
        }
      }
    }
    // Mochi body
    g.beginPath();
    g.moveTo(-0.95 * u, -0.05 * u);
    g.bezierCurveTo(-1.05 * u, -1.5 * u, -0.55 * u, -2.0 * u, 0, -2.0 * u);
    g.bezierCurveTo(0.55 * u, -2.0 * u, 1.05 * u, -1.5 * u, 0.95 * u, -0.05 * u);
    g.quadraticCurveTo(0, 0.08 * u, -0.95 * u, -0.05 * u);
    g.fillStyle = shade(0, -1.0 * u, 1.05 * u, c);
    g.fill();
    if (f.belly) {
      g.beginPath();
      g.ellipse(0, -0.55 * u, 0.5 * u, 0.42 * u, 0, 0, TAU);
      g.fillStyle = 'rgba(255,250,240,0.55)';
      g.fill();
    }
    if (f.spots) {
      g.fillStyle = rgb(f.accent, 0.55);
      for (let i = 0; i < 3; i++) {
        g.beginPath();
        g.ellipse((r() - 0.5) * 1.1 * u, -(0.5 + r() * 1.2) * u, 0.13 * u, 0.1 * u, r(), 0, TAU);
        g.fill();
      }
    }
    if (f.ears === 'round') {
      for (const s of [-1, 1]) {
        g.beginPath();
        g.arc(s * 0.55 * u, -1.72 * u, 0.13 * u, 0, TAU);
        g.fillStyle = 'rgba(232,140,140,0.35)';
        g.fill();
      }
    }
    eye(-0.32 * u, -1.15 * u);
    eye(0.32 * u, -1.15 * u);
    blush(-0.56 * u, -0.95 * u);
    blush(0.56 * u, -0.95 * u);
    mouth(-0.98 * u);
  } else if (f.type === 'mushroom') {
    g.beginPath();
    g.moveTo(-0.42 * u, 0);
    g.quadraticCurveTo(-0.5 * u, -0.7 * u, -0.34 * u, -1.15 * u);
    g.lineTo(0.34 * u, -1.15 * u);
    g.quadraticCurveTo(0.5 * u, -0.7 * u, 0.42 * u, 0);
    g.closePath();
    g.fillStyle = shade(0, -0.6 * u, 0.6 * u, [244, 232, 212]);
    g.fill();
    const capC = f.accent;
    g.beginPath();
    g.moveTo(-1.05 * u, -1.0 * u);
    g.bezierCurveTo(-1.1 * u, -2.2 * u, 1.1 * u, -2.2 * u, 1.05 * u, -1.0 * u);
    g.quadraticCurveTo(0, -0.82 * u, -1.05 * u, -1.0 * u);
    g.fillStyle = shade(0, -1.5 * u, 1.1 * u, capC);
    g.fill();
    g.fillStyle = 'rgba(255,250,240,0.92)';
    const dots = [[-0.55, -1.45, 0.17], [0.1, -1.78, 0.14], [0.6, -1.35, 0.15], [-0.1, -1.3, 0.09]];
    for (const [x, y, s] of dots) {
      g.beginPath();
      g.ellipse(x * u, y * u, s * u, s * 0.8 * u, 0, 0, TAU);
      g.fill();
    }
    eye(-0.17 * u, -0.6 * u, 0.8);
    eye(0.17 * u, -0.6 * u, 0.8);
    blush(-0.3 * u, -0.45 * u);
    blush(0.3 * u, -0.45 * u);
  } else if (f.type === 'plant') {
    // Clay pot
    const pot = [196, 116, 82];
    if (f.plant === 'cactus') {
      const gc = [120, 170, 110];
      g.fillStyle = shade(0, -1.4 * u, 0.6 * u, gc);
      g.beginPath();
      g.roundRect(-0.32 * u, -2.05 * u, 0.64 * u, 1.4 * u, 0.32 * u);
      g.fill();
      g.beginPath();
      g.roundRect(-0.72 * u, -1.6 * u, 0.3 * u, 0.62 * u, 0.15 * u);
      g.roundRect(-0.72 * u, -1.15 * u, 0.5 * u, 0.26 * u, 0.13 * u);
      g.roundRect(0.44 * u, -1.82 * u, 0.28 * u, 0.6 * u, 0.14 * u);
      g.roundRect(0.22 * u, -1.47 * u, 0.5 * u, 0.25 * u, 0.12 * u);
      g.fill();
      g.strokeStyle = 'rgba(40,70,40,0.35)';
      g.lineWidth = 0.035 * u;
      g.beginPath();
      g.moveTo(-0.1 * u, -1.9 * u);
      g.lineTo(-0.1 * u, -0.8 * u);
      g.moveTo(0.12 * u, -1.9 * u);
      g.lineTo(0.12 * u, -0.8 * u);
      g.stroke();
      g.fillStyle = '#f2ead8';
      for (let i = 0; i < 5; i++) {
        g.beginPath();
        g.arc(0.24 * u * (i % 2 ? 1 : -1), -(1.0 + i * 0.2) * u, 0.025 * u, 0, TAU);
        g.fill();
      }
      g.beginPath();
      g.arc(0, -2.08 * u, 0.15 * u, 0, TAU);
      g.fillStyle = rgb(f.accent, 1, 1.1);
      g.fill();
    } else if (f.plant === 'rosette') {
      const gc = [148, 186, 150];
      for (let ring = 0; ring < 3; ring++) {
        const n = 7 - ring;
        for (let i = 0; i < n; i++) {
          const a = -Math.PI / 2 + ((i - (n - 1) / 2) / n) * 2.6;
          const len = (0.75 - ring * 0.18) * u;
          g.save();
          g.translate(0, -0.95 * u - ring * 0.08 * u);
          g.rotate(a + Math.PI / 2);
          g.beginPath();
          g.ellipse(0, -len * 0.55, len * 0.28, len * 0.6, 0, 0, TAU);
          const lg = g.createLinearGradient(0, 0, 0, -len);
          lg.addColorStop(0, rgb(gc, 1, 0.8 + ring * 0.1));
          lg.addColorStop(0.75, rgb(gc, 1, 1.05));
          lg.addColorStop(1, rgb(f.accent, 1));
          g.fillStyle = lg;
          g.fill();
          g.restore();
        }
      }
    } else {
      g.strokeStyle = '#6f9a5c';
      g.lineWidth = 0.08 * u;
      g.beginPath();
      g.moveTo(0, -0.8 * u);
      g.quadraticCurveTo(0.08 * u, -1.4 * u, 0, -1.75 * u);
      g.stroke();
      for (const s of [-1, 1]) {
        g.beginPath();
        g.ellipse(s * 0.22 * u, -1.15 * u, 0.12 * u, 0.32 * u, s * 0.6, 0, TAU);
        g.fillStyle = '#8fbf72';
        g.fill();
      }
      g.beginPath();
      g.moveTo(-0.32 * u, -1.75 * u);
      g.lineTo(-0.34 * u, -2.2 * u);
      g.lineTo(-0.14 * u, -2.0 * u);
      g.lineTo(0, -2.28 * u);
      g.lineTo(0.14 * u, -2.0 * u);
      g.lineTo(0.34 * u, -2.2 * u);
      g.lineTo(0.32 * u, -1.75 * u);
      g.quadraticCurveTo(0, -1.55 * u, -0.32 * u, -1.75 * u);
      g.fillStyle = shade(0, -1.95 * u, 0.4 * u, f.accent);
      g.fill();
    }
    g.beginPath();
    g.moveTo(-0.62 * u, -0.92 * u);
    g.lineTo(0.62 * u, -0.92 * u);
    g.lineTo(0.48 * u, 0);
    g.lineTo(-0.48 * u, 0);
    g.closePath();
    const pg = g.createLinearGradient(-0.6 * u, 0, 0.6 * u, 0);
    pg.addColorStop(0, rgb(pot, 1, 0.8));
    pg.addColorStop(0.35, rgb(pot, 1, 1.12));
    pg.addColorStop(1, rgb(pot, 1, 0.7));
    g.fillStyle = pg;
    g.fill();
    g.beginPath();
    g.roundRect(-0.7 * u, -1.08 * u, 1.4 * u, 0.26 * u, 0.06 * u);
    g.fillStyle = rgb(pot, 1, 1.05);
    g.fill();
    eye(-0.2 * u, -0.5 * u, 0.75);
    eye(0.2 * u, -0.5 * u, 0.75);
    blush(-0.36 * u, -0.36 * u);
    blush(0.36 * u, -0.36 * u);
  } else if (f.type === 'bird') {
    const bc = mix(f.body, f.accent, 0.35);
    g.beginPath();
    g.moveTo(0.6 * u, -1.0 * u);
    g.lineTo(1.05 * u, -1.25 * u);
    g.lineTo(0.95 * u, -0.85 * u);
    g.fillStyle = rgb(bc, 1, 0.85);
    g.fill();
    g.beginPath();
    g.ellipse(0, -0.95 * u, 0.85 * u, 0.82 * u, 0, 0, TAU);
    g.fillStyle = shade(0, -0.95 * u, 0.85 * u, bc);
    g.fill();
    g.beginPath();
    g.ellipse(-0.08 * u, -0.62 * u, 0.5 * u, 0.4 * u, 0, 0, TAU);
    g.fillStyle = 'rgba(255,248,236,0.6)';
    g.fill();
    g.beginPath();
    g.ellipse(0.35 * u, -0.95 * u, 0.32 * u, 0.22 * u, -0.5, 0, TAU);
    g.fillStyle = rgb(bc, 1, 0.82);
    g.fill();
    g.beginPath();
    g.moveTo(-0.84 * u, -1.12 * u);
    g.lineTo(-1.12 * u, -1.0 * u);
    g.lineTo(-0.84 * u, -0.9 * u);
    g.closePath();
    g.fillStyle = '#e2a24e';
    g.fill();
    g.beginPath();
    g.moveTo(-0.05 * u, -1.74 * u);
    g.quadraticCurveTo(0.05 * u, -2.0 * u, 0.2 * u, -1.95 * u);
    g.strokeStyle = rgb(bc, 1, 0.8);
    g.lineWidth = 0.08 * u;
    g.stroke();
    eye(-0.45 * u, -1.12 * u);
    blush(-0.5 * u, -0.86 * u);
  } else {
    // Little house
    const wall = f.body;
    g.beginPath();
    g.rect(-0.7 * u, -1.15 * u, 1.4 * u, 1.15 * u);
    g.fillStyle = shade(0, -0.6 * u, 0.9 * u, wall);
    g.fill();
    g.beginPath();
    g.moveTo(-0.95 * u, -1.05 * u);
    g.lineTo(0, -2.05 * u);
    g.lineTo(0.95 * u, -1.05 * u);
    g.closePath();
    g.fillStyle = shade(0, -1.6 * u, 0.9 * u, f.accent);
    g.fill();
    g.beginPath();
    g.roundRect(0.38 * u, -1.9 * u, 0.22 * u, 0.5 * u, 0.04 * u);
    g.fillStyle = rgb(f.accent, 1, 0.7);
    g.fill();
    const glow = g.createRadialGradient(-0.3 * u, -0.7 * u, 0, -0.3 * u, -0.7 * u, 0.4 * u);
    glow.addColorStop(0, 'rgba(255,214,140,0.6)');
    glow.addColorStop(1, 'rgba(255,214,140,0)');
    g.fillStyle = glow;
    g.fillRect(-0.7 * u, -1.15 * u, 1.4 * u, 1.15 * u);
    g.beginPath();
    g.roundRect(-0.45 * u, -0.9 * u, 0.32 * u, 0.32 * u, 0.04 * u);
    g.fillStyle = '#f6d58c';
    g.fill();
    g.beginPath();
    g.roundRect(0.12 * u, -0.72 * u, 0.36 * u, 0.72 * u, [0.18 * u, 0.18 * u, 0, 0]);
    g.fillStyle = rgb(f.accent, 1, 0.6);
    g.fill();
  }
  g.restore();
}

export default {
  id: 'gacha',
  label: 'Capsule toy machine',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="16" r="12"/><path d="M13 27h22v15H13z"/><circle cx="24" cy="33" r="3.5" opacity=".6"/><circle cx="19.5" cy="18" r="3.4" opacity=".5"/><circle cx="28" cy="14" r="3.4" opacity=".5"/><path d="M26 38.5h5" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    // Capsules in the globe
    const caps = Array.from({ length: 13 }, (_, i) => ({
      x: rand(-0.6, 0.6),
      y: rand(-0.1, 0.7) - (i % 3) * 0.15,
      vx: 0,
      vy: 0,
      a: rand(0, TAU),
      col: CAP[i % CAP.length],
    }));
    const types = shuffle(['critter', 'mushroom', 'plant', 'bird', 'house']);
    const figSeed = seeded((Math.random() * 2 ** 31) | 0);

    let L = null;
    let bg = null;
    let fg = null;
    let crank = 0; // crank angle
    let turnAcc = 0;
    let notchAcc = 0;
    let auto = 0; // angle left to turn automatically after a tap
    let held = null;
    let flap = 0;
    let shakeT = 0;
    let dispensed = 0;
    let opened = 0;
    let finished = false;
    let doneTimer = 0;
    let removeHint = null;
    let capHinted = false;
    let lastClack = 0;
    let awake = 2;
    const later = [];
    const floor = []; // capsules on the table
    const figs = []; // figurines that have been opened
    const bits = []; // capsule shells flying away
    const sinking = [];

    /* ---------- Layout ---------- */

    const layout = () => {
      const bottom = BOTTOM + safeInsets().bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const land = v.w > v.h * 1.05;
      let gr;
      let mx;
      let gy;
      if (!land) {
        gr = clamp(Math.min(aw / 2.5, ah / 5.0), 50, 215);
        const total = gr * 5.0;
        gy = TOP + Math.max(0, (ah - total) / 2) + gr * 1.12;
        mx = v.w / 2;
      } else {
        gr = clamp(Math.min(ah / 3.95, aw * 0.17), 50, 165);
        mx = 16 + Math.min(aw * 0.3, gr * 1.6 + 40);
        gy = TOP + (ah - gr * 3.85) / 2 + gr * 1.12;
      }
      const cr = gr * CR;
      const bodyTop = gy + gr * 0.93;
      const bw = gr * 2.1;
      const bh = gr * 1.52;
      const baseY = bodyTop + bh + gr * 0.1;
      const knob = { x: mx, y: bodyTop + bh * 0.37, r: gr * 0.34 };
      const chute = { x: mx, y: bodyTop + bh * 0.79, w: gr * 0.74, h: gr * 0.38 };
      let spots;
      let slots;
      let fu;
      let shelf;
      if (!land) {
        const fy = baseY + cr * 1.25;
        const dx = Math.min(cr * 2.9, aw / 3.2);
        spots = [[mx, fy], [mx - dx, fy], [mx + dx, fy]];
        fu = clamp(cr * 1.05, 16, 40);
        const sy = Math.min(v.h - bottom - fu * 0.6, fy + cr + fu * 2.9);
        const sx = Math.min(aw / 3, fu * 3.4);
        shelf = { x0: mx - sx * 1.65, x1: mx + sx * 1.65, y: sy };
        slots = [-1, 0, 1].map((k) => [mx + k * sx, sy - Math.max(8, fu * 0.28) * 0.4]);
      } else {
        const fy = baseY - cr;
        spots = [0, 1, 2].map((i) => [mx + bw / 2 + cr * 1.6 + i * cr * 2.7, fy]);
        const x0 = spots[2][0] + cr * 2.2;
        const x1 = v.w - 24;
        fu = clamp(Math.min(ah * 0.15, (x1 - x0) / 10), 14, 48);
        const sx = Math.min((x1 - x0) / 3.3, fu * 3.2);
        const cx = (x0 + x1) / 2;
        const sy = clamp((TOP + baseY) / 2 + fu * 1.1, TOP + fu * 2.8, baseY - fu * 0.5);
        shelf = { x0: cx - sx * 1.5, x1: cx + sx * 1.5, y: sy };
        slots = [-1, 0, 1].map((k) => [cx + k * sx, sy - Math.max(8, fu * 0.28) * 0.4]);
      }
      L = { land, gr, mx, gy, cr, body: { x: mx - bw / 2, y: bodyTop, w: bw, h: bh }, baseY, knob, chute, spots, slots, fu, shelf };
      for (const c of floor) if (c.phase === 'rest') [c.x, c.y] = L.spots[c.spot];
      for (const f of figs) {
        f.img = renderFig(f.fig);
        if (f.phase === 'shelf') [f.x, f.y] = L.slots[f.slot];
      }
      renderBg();
      renderFg();
      if (removeHint) showHint();
      awake = 2;
    };

    const renderFig = (fig) => {
      const u = L.fu;
      const w = u * 2.6;
      const h = u * 3.3;
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * v.dpr);
      c.height = Math.ceil(h * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, (w / 2) * v.dpr, (h - u * 0.05) * v.dpr);
      paintFigure(g, fig, u);
      return { c, w, h };
    };

    const off = () => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * v.dpr);
      c.height = Math.ceil(v.h * v.dpr);
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return [c, g];
    };

    // Body, back half of the globe, shelf
    const renderBg = () => {
      const [c, g] = off();
      const { gr, mx, gy, body: b, baseY, chute: ch, shelf } = L;
      // Shadow on the table
      const sh = g.createRadialGradient(mx, baseY, 0, mx, baseY, b.w * 0.75);
      sh.addColorStop(0, 'rgba(0,0,0,0.5)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sh;
      g.beginPath();
      g.ellipse(mx, baseY, b.w * 0.75, gr * 0.18, 0, 0, TAU);
      g.fill();
      // Base
      g.beginPath();
      g.roundRect(b.x - gr * 0.06, baseY - gr * 0.16, b.w + gr * 0.12, gr * 0.16, gr * 0.05);
      g.fillStyle = '#2f2a26';
      g.fill();
      // Body
      g.beginPath();
      g.roundRect(b.x, b.y, b.w, b.h, gr * 0.16);
      const bodyG = g.createLinearGradient(b.x, 0, b.x + b.w, 0);
      bodyG.addColorStop(0, rgb(BODY, 1, 0.72));
      bodyG.addColorStop(0.3, rgb(BODY, 1, 1.05));
      bodyG.addColorStop(0.55, rgb(BODY, 1, 0.98));
      bodyG.addColorStop(1, rgb(BODY, 1, 0.66));
      g.fillStyle = bodyG;
      g.fill();
      const top = g.createLinearGradient(0, b.y, 0, b.y + b.h);
      top.addColorStop(0, 'rgba(255,240,220,0.14)');
      top.addColorStop(0.25, 'rgba(255,240,220,0)');
      top.addColorStop(1, 'rgba(0,0,0,0.18)');
      g.fillStyle = top;
      g.fill();
      // Front panel
      g.beginPath();
      g.roundRect(b.x + gr * 0.16, b.y + gr * 0.14, b.w - gr * 0.32, b.h - gr * 0.3, gr * 0.1);
      g.fillStyle = 'rgba(255,236,214,0.07)';
      g.fill();
      g.strokeStyle = 'rgba(255,236,214,0.16)';
      g.lineWidth = 1.2;
      g.stroke();
      // Crank recess
      g.beginPath();
      g.arc(L.knob.x, L.knob.y, L.knob.r * 1.16, 0, TAU);
      g.fillStyle = 'rgba(0,0,0,0.28)';
      g.fill();
      // Coin slot (a small metal plate with no text)
      g.beginPath();
      g.roundRect(L.knob.x + L.knob.r * 1.45, L.knob.y - L.knob.r * 0.5, L.knob.r * 0.34, L.knob.r, L.knob.r * 0.1);
      g.fillStyle = '#9a9086';
      g.fill();
      g.beginPath();
      g.roundRect(L.knob.x + L.knob.r * 1.57, L.knob.y - L.knob.r * 0.36, L.knob.r * 0.1, L.knob.r * 0.72, 2);
      g.fillStyle = '#2a2420';
      g.fill();
      // Outlet
      g.beginPath();
      g.roundRect(ch.x - ch.w / 2 - 3, ch.y - ch.h / 2 - 3, ch.w + 6, ch.h + 6, ch.h * 0.4);
      g.fillStyle = '#8e8479';
      g.fill();
      g.beginPath();
      g.roundRect(ch.x - ch.w / 2, ch.y - ch.h / 2, ch.w, ch.h, ch.h * 0.36);
      const hole = g.createLinearGradient(0, ch.y - ch.h / 2, 0, ch.y + ch.h / 2);
      hole.addColorStop(0, '#0e0c0b');
      hole.addColorStop(1, '#2a2522');
      g.fillStyle = hole;
      g.fill();
      // Back half of the globe: a faint base color
      g.beginPath();
      g.arc(mx, gy, gr, 0, TAU);
      const back = g.createRadialGradient(mx, gy - gr * 0.3, gr * 0.2, mx, gy, gr);
      back.addColorStop(0, 'rgba(200,214,222,0.05)');
      back.addColorStop(1, 'rgba(200,214,222,0.12)');
      g.fillStyle = back;
      g.fill();
      // Shelf
      const sy = shelf.y;
      const th = Math.max(8, L.fu * 0.28);
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.beginPath();
      g.roundRect(shelf.x0 + 4, sy + th, shelf.x1 - shelf.x0 - 8, th * 0.9, 3);
      g.fill();
      // Top surface of the board (with a little depth so the figurines stand on it)
      g.beginPath();
      g.moveTo(shelf.x0 + th * 0.6, sy - th * 0.9);
      g.lineTo(shelf.x1 - th * 0.6, sy - th * 0.9);
      g.lineTo(shelf.x1, sy + 1);
      g.lineTo(shelf.x0, sy + 1);
      g.closePath();
      const topG = g.createLinearGradient(0, sy - th * 0.9, 0, sy);
      topG.addColorStop(0, '#6e543c');
      topG.addColorStop(1, '#94724f');
      g.fillStyle = topG;
      g.fill();
      g.beginPath();
      g.roundRect(shelf.x0, sy, shelf.x1 - shelf.x0, th, 2);
      const wood = g.createLinearGradient(0, sy, 0, sy + th);
      wood.addColorStop(0, '#a17c58');
      wood.addColorStop(1, '#6d5139');
      g.fillStyle = wood;
      g.fill();
      // Three empty spots: faint round marks
      for (const [x, y] of L.slots) {
        g.beginPath();
        g.ellipse(x, y, L.fu * 0.95, th * 0.3, 0, 0, TAU);
        g.fillStyle = 'rgba(40,26,16,0.35)';
        g.fill();
      }
      bg = c;
    };

    // Globe glass reflection, top cap and neck ring
    const renderFg = () => {
      const [c, g] = off();
      const { gr, mx, gy } = L;
      g.beginPath();
      g.arc(mx, gy, gr, 0, TAU);
      const shade = g.createRadialGradient(mx - gr * 0.35, gy - gr * 0.4, gr * 0.1, mx, gy, gr);
      shade.addColorStop(0, 'rgba(255,255,255,0.1)');
      shade.addColorStop(0.7, 'rgba(255,255,255,0)');
      shade.addColorStop(0.93, 'rgba(210,225,235,0.08)');
      shade.addColorStop(1, 'rgba(230,240,248,0.3)');
      g.fillStyle = shade;
      g.fill();
      g.strokeStyle = 'rgba(240,246,250,0.42)';
      g.lineWidth = 1.5;
      g.stroke();
      g.lineCap = 'round';
      g.beginPath();
      g.arc(mx, gy, gr * 0.84, Math.PI * 1.08, Math.PI * 1.42);
      g.strokeStyle = 'rgba(255,255,255,0.4)';
      g.lineWidth = gr * 0.075;
      g.stroke();
      g.beginPath();
      g.arc(mx, gy, gr * 0.84, Math.PI * 1.48, Math.PI * 1.53);
      g.stroke();
      g.beginPath();
      g.arc(mx, gy, gr * 0.9, Math.PI * 0.05, Math.PI * 0.3);
      g.strokeStyle = 'rgba(255,255,255,0.12)';
      g.lineWidth = gr * 0.04;
      g.stroke();
      // Top cap
      g.beginPath();
      g.ellipse(mx, gy - gr * 0.97, gr * 0.3, gr * 0.12, 0, Math.PI, TAU);
      g.lineTo(mx + gr * 0.3, gy - gr * 0.93);
      g.lineTo(mx - gr * 0.3, gy - gr * 0.93);
      g.closePath();
      const capG = g.createLinearGradient(mx - gr * 0.3, 0, mx + gr * 0.3, 0);
      capG.addColorStop(0, rgb(BODY, 1, 0.7));
      capG.addColorStop(0.35, rgb(BODY, 1, 1.1));
      capG.addColorStop(1, rgb(BODY, 1, 0.65));
      g.fillStyle = capG;
      g.fill();
      // Neck ring (hides the bottom of the globe)
      const cw = gr * 1.56;
      const cy = gy + gr * 0.8;
      g.beginPath();
      g.roundRect(mx - cw / 2, cy, cw, gr * 0.2, gr * 0.06);
      const col = g.createLinearGradient(mx - cw / 2, 0, mx + cw / 2, 0);
      col.addColorStop(0, '#6c645b');
      col.addColorStop(0.32, '#d9d2c6');
      col.addColorStop(0.5, '#a9a196');
      col.addColorStop(1, '#5d564e');
      g.fillStyle = col;
      g.fill();
      g.beginPath();
      g.rect(mx - cw / 2, cy + gr * 0.2, cw, gr * 0.06);
      g.fillStyle = rgb(BODY, 1, 0.6);
      g.fill();
      fg = c;
    };

    /* ---------- Hints ---------- */

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: L.knob.x, y: L.knob.y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    const dropHint = () => {
      removeHint?.();
      removeHint = null;
    };

    /* ---------- Actions ---------- */

    const jostle = (dir, k = 1) => {
      for (const c of caps) {
        const low = clamp((c.y + 0.2) / 0.9, 0, 1);
        c.vx += (dir * rand(0.4, 1.1) * (0.6 + low) - c.x * 0.4) * k;
        c.vy -= rand(0.4, 1.3) * low * k;
      }
      awake = 2;
    };

    const waiting = () => floor.filter((c) => c.phase !== 'open').length;

    const dispense = () => {
      flap = 0.35;
      if (waiting() >= 3 || !caps.length) {
        snd.clunk();
        jostle(1, 1.2);
        return;
      }
      let low = caps[0];
      for (const c of caps) if (c.y > low.y) low = c;
      caps.splice(caps.indexOf(low), 1);
      sinking.push({ ...low, t: 0 });
      snd.clunk();
      api.haptic(12);
      dispensed++;
      const n = dispensed;
      later.push({
        t: 0.3,
        fn: () => {
          const used = new Set(floor.map((c) => c.spot));
          const spot = [0, 1, 2].find((i) => !used.has(i)) ?? 0;
          floor.push({
            col: low.col,
            fig: makeFigure(types[(n - 1) % types.length], figSeed),
            spot,
            phase: 'out',
            x: L.chute.x,
            y: L.chute.y,
            vx: 0,
            vy: -L.gr * 0.6,
            a: rand(-0.6, 0.6),
            t: 0,
            s: 0.7,
          });
          flap = 0.5;
          snd.clack(0.8);
        },
      });
    };

    const turnBy = (d) => {
      crank += d;
      notchAcc += Math.abs(d);
      turnAcc += Math.abs(d);
      while (notchAcc >= NOTCH) {
        notchAcc -= NOTCH;
        snd.ratchet(d < 0);
        api.haptic(3);
        jostle(Math.sign(d) || 1, 0.25);
      }
      if (turnAcc >= TAU) {
        turnAcc -= TAU;
        dispense();
      }
    };

    const openCap = (c) => {
      c.phase = 'open';
      c.t = 0;
      snd.twist(0.34);
      api.haptic(6);
    };

    const burst = (c) => {
      snd.pop();
      api.haptic(14);
      const r = L.cr;
      bits.push({ top: true, col: c.col, x: c.x, y: c.y - r * 0.1, vx: rand(-1, 1) * r * 6, vy: -r * 22, a: 0, w: rand(-9, 9), t: 0 });
      bits.push({ top: false, col: c.col, x: c.x, y: c.y + r * 0.1, vx: rand(-1, 1) * r * 3, vy: -r * 6, a: 0, w: rand(-5, 5), t: 0 });
      const slot = figs.length;
      figs.push({ fig: c.fig, img: renderFig(c.fig), slot, phase: 'rise', x: c.x, y: c.y + r * 0.9, t: 0, from: null, hop: 0, land: 0 });
      snd.sparkle(slot * 2);
      floor.splice(floor.indexOf(c), 1);
      opened++;
    };

    const hitFloor = (p) => {
      const rr = Math.max(L.cr * 1.4, 26);
      for (const c of floor) if (c.phase !== 'open' && Math.hypot(p.x - c.x, p.y - c.y) < rr) return c;
      return null;
    };

    const ang = (p) => Math.atan2(p.y - L.knob.y, p.x - L.knob.x);

    const offPointer = onPointer(v.canvas, {
      down(p) {
        const c = hitFloor(p);
        if (c) {
          dropHint();
          if (figs.length < GOAL) openCap(c);
          return;
        }
        const kd = Math.hypot(p.x - L.knob.x, p.y - L.knob.y);
        if (kd < Math.max(L.knob.r * 2, 48)) {
          dropHint();
          held = { kind: 'crank', a: ang(p), moved: 0, t: performance.now() };
          return;
        }
        if (Math.hypot(p.x - L.mx, p.y - L.gy) < L.gr) {
          dropHint();
          held = { kind: 'globe', x: p.x, y: p.y };
          jostle(Math.sign(p.x - L.mx) || 1, 0.9);
          snd.clack(1);
          shakeT = 0.25;
          api.haptic(5);
          return;
        }
        for (const f of figs) {
          if (f.phase === 'shelf' && Math.abs(p.x - f.x) < L.fu * 1.3 && p.y < f.y + 8 && p.y > f.y - L.fu * 2.6) {
            f.hop = 0.001;
            snd.sparkle(f.slot + 1);
          }
        }
      },
      move(p, isHeld) {
        if (!isHeld || !held) return;
        if (held.kind === 'crank') {
          if (Math.hypot(p.x - L.knob.x, p.y - L.knob.y) < L.knob.r * 0.25) return;
          const a = ang(p);
          let d = a - held.a;
          if (d > Math.PI) d -= TAU;
          if (d < -Math.PI) d += TAU;
          held.a = a;
          held.moved += Math.abs(d);
          turnBy(d);
        } else {
          // Dragging on the globe stirs the capsules inside
          const dx = (p.x - held.x) / L.gr;
          const dy = (p.y - held.y) / L.gr;
          held.x = p.x;
          held.y = p.y;
          const px = (p.x - L.mx) / L.gr;
          const py = (p.y - L.gy) / L.gr;
          for (const c of caps) {
            const d = Math.hypot(c.x - px, c.y - py);
            if (d < 0.5) {
              c.vx += dx * 14 * (1 - d / 0.5);
              c.vy += dy * 14 * (1 - d / 0.5);
            }
          }
          awake = 2;
        }
      },
      up() {
        if (held?.kind === 'crank' && held.moved < 0.3 && performance.now() - held.t < 400) {
          auto += Math.PI / 2; // a tap turns it a quarter turn
        }
        held = null;
      },
    });

    /* ---------- Physics ---------- */

    const physics = (dt) => {
      const g = 7;
      const lim = 0.94 - CR;
      let energy = 0;
      for (const c of caps) {
        c.vy += g * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.a += c.vx * dt * 2.5;
        c.vx *= 0.995;
      }
      for (let it = 0; it < 3; it++) {
        for (let i = 0; i < caps.length; i++) {
          const a = caps[i];
          for (let j = i + 1; j < caps.length; j++) {
            const b = caps[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 >= (2 * CR) ** 2 || d2 === 0) continue;
            const d = Math.sqrt(d2);
            const nx = dx / d;
            const ny = dy / d;
            const pen = (2 * CR - d) / 2;
            a.x -= nx * pen;
            a.y -= ny * pen;
            b.x += nx * pen;
            b.y += ny * pen;
            const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (rv < 0) {
              const j2 = -rv * 0.65;
              a.vx -= nx * j2;
              a.vy -= ny * j2;
              b.vx += nx * j2;
              b.vy += ny * j2;
              if (it === 0 && -rv > 0.9) {
                const now = performance.now();
                if (now - lastClack > 45) {
                  lastClack = now;
                  snd.clack(clamp(-rv / 3, 0.25, 1));
                }
              }
            }
          }
          const d = Math.hypot(a.x, a.y);
          if (d > lim) {
            const nx = a.x / d;
            const ny = a.y / d;
            a.x = nx * lim;
            a.y = ny * lim;
            const vn = a.vx * nx + a.vy * ny;
            if (vn > 0) {
              a.vx -= nx * vn * 1.3;
              a.vy -= ny * vn * 1.3;
              a.vx *= 0.97;
              a.vy *= 0.97;
            }
          }
        }
      }
      for (const c of caps) energy += c.vx * c.vx + c.vy * c.vy;
      return energy;
    };

    /* ---------- Drawing ---------- */

    const drawCapsule = (x, y, r, a, col, opts = {}) => {
      const { twist = 0, gap = 0 } = opts;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a);
      // Clear lower half: the small toy inside shows through
      ctx.beginPath();
      ctx.arc(0, gap, r, 0, Math.PI);
      ctx.closePath();
      ctx.fillStyle = 'rgba(226,234,240,0.32)';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(r * 0.1, gap + r * 0.38, r * 0.42, r * 0.3, 0.3, 0, TAU);
      ctx.fillStyle = rgb(col, 0.35, 0.8);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, gap, r, 0, Math.PI);
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = Math.max(1, r * 0.06);
      ctx.stroke();
      // Colored upper half
      ctx.save();
      ctx.translate(0, -gap);
      ctx.rotate(twist * 0.012);
      ctx.beginPath();
      ctx.arc(0, 0, r, Math.PI, TAU);
      ctx.closePath();
      ctx.fillStyle = rgb(col);
      ctx.fill();
      ctx.clip();
      // While twisting, stripes on the surface slide sideways so it looks like it is turning
      const off = (twist * r * 0.25) % (r * 1.2);
      ctx.fillStyle = rgb(col, 0.5, 1.22);
      for (let k = -2; k <= 2; k++) {
        ctx.beginPath();
        ctx.ellipse(off + k * r * 1.2, -r * 0.45, r * 0.18, r * 0.7, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
      // Seam
      ctx.beginPath();
      ctx.rect(-r, -r * 0.07 - gap, r * 2, r * 0.14);
      ctx.fillStyle = rgb(col, 0.9, 0.78);
      ctx.fill();
      ctx.restore();
      // Spherical shading (does not rotate with it)
      const sh = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
      sh.addColorStop(0, 'rgba(255,255,255,0.38)');
      sh.addColorStop(0.45, 'rgba(255,255,255,0.04)');
      sh.addColorStop(1, 'rgba(0,0,0,0.25)');
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = sh;
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(x - r * 0.38, y - r * 0.45 - gap, r * 0.2, r * 0.11, -0.7, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fill();
    };

    const drawHalf = (b, r) => {
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.a);
      ctx.globalAlpha = clamp(1.3 - b.t * 1.3, 0, 1);
      ctx.beginPath();
      if (b.top) ctx.arc(0, 0, r, Math.PI, TAU);
      else ctx.arc(0, 0, r, 0, Math.PI);
      ctx.closePath();
      ctx.fillStyle = b.top ? rgb(b.col) : 'rgba(226,234,240,0.35)';
      ctx.fill();
      ctx.strokeStyle = b.top ? rgb(b.col, 1, 0.75) : 'rgba(255,255,255,0.5)';
      ctx.lineWidth = Math.max(1, r * 0.07);
      ctx.stroke();
      ctx.restore();
    };

    const drawKnob = () => {
      const k = L.knob;
      ctx.save();
      ctx.translate(k.x, k.y);
      ctx.beginPath();
      ctx.arc(0, k.r * 0.08, k.r, 0, TAU);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fill();
      const g = ctx.createRadialGradient(-k.r * 0.35, -k.r * 0.4, k.r * 0.1, 0, 0, k.r);
      g.addColorStop(0, '#f3efe8');
      g.addColorStop(0.6, '#b9b2a7');
      g.addColorStop(1, '#6f685f');
      ctx.beginPath();
      ctx.arc(0, 0, k.r, 0, TAU);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(50,44,38,0.6)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.rotate(crank);
      // Grip
      const w = k.r * 1.9;
      const h = k.r * 0.44;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2 + k.r * 0.05, w, h, h / 2);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, h / 2);
      const hg = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      hg.addColorStop(0, rgb(BODY, 1, 1.25));
      hg.addColorStop(0.5, rgb(BODY, 1, 0.95));
      hg.addColorStop(1, rgb(BODY, 1, 0.65));
      ctx.fillStyle = hg;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(w / 2 - h * 0.55, 0, h * 0.16, 0, TAU);
      ctx.fillStyle = 'rgba(255,240,224,0.55)';
      ctx.fill();
      ctx.restore();
    };

    const drawFlap = () => {
      const ch = L.chute;
      const open = clamp(flap / 0.35, 0, 1);
      ctx.beginPath();
      ctx.roundRect(ch.x - ch.w / 2, ch.y - ch.h / 2, ch.w, ch.h * (1 - 0.7 * open), [ch.h * 0.36, ch.h * 0.36, 4, 4]);
      ctx.fillStyle = 'rgba(214,224,230,0.22)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const drawFigure = (f) => {
      const { c, w, h } = f.img;
      let s = 1;
      let lift = 0;
      if (f.phase === 'rise') s = lerp(0.2, 1, ease.outBack(clamp(f.t / 0.42, 0, 1)));
      if (f.hop > 0) lift = Math.sin(clamp(f.hop / 0.36, 0, 1) * Math.PI) * L.fu * 0.5;
      ctx.save();
      ctx.translate(f.x, f.y - lift);
      ctx.scale(s, s);
      if (f.phase === 'shelf' && f.land > 0) {
        const k = f.land / 0.2;
        ctx.scale(1 + 0.08 * k, 1 - 0.08 * k);
      }
      ctx.drawImage(c, -w / 2, -h + L.fu * 0.05, w, h);
      ctx.restore();
    };

    const drawGlow = (f) => {
      if (reducedMotion || (f.phase !== 'rise' && f.phase !== 'hold')) return;
      const k = f.phase === 'rise' ? clamp(f.t / 0.42, 0, 1) : 1 - clamp(f.t / 0.5, 0, 1);
      const cx = f.x;
      const cy = f.y - L.fu * 1.1;
      const R = L.fu * 2.2;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      g.addColorStop(0, `rgba(255,236,200,${0.32 * k})`);
      g.addColorStop(1, 'rgba(255,236,200,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
      ctx.strokeStyle = `rgba(255,240,214,${0.7 * k})`;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + 0.3;
        const r0 = L.fu * (1.3 + 0.5 * k);
        const r1 = r0 + L.fu * 0.35;
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      }
      ctx.stroke();
    };

    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      let sx = 0;
      if (shakeT > 0 && !reducedMotion) sx = Math.sin(shakeT * 90) * shakeT * 6;
      ctx.drawImage(bg, 0, 0);
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      const { gr, mx, gy } = L;
      const r = gr * CR;
      // Inside the globe
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx, gy, gr - 1, 0, TAU);
      ctx.clip();
      for (const c of caps) drawCapsule(mx + c.x * gr + sx, gy + c.y * gr, r, c.a, c.col);
      for (const c of sinking) {
        ctx.globalAlpha = Math.max(0, 1 - c.t);
        drawCapsule(mx + c.x * gr * (1 - c.t), gy + lerp(c.y, 1.05, c.t) * gr, r * (1 - c.t * 0.3), c.a, c.col);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(fg, 0, 0);
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      drawKnob();
      drawFlap();
      for (const f of figs) if (f.phase === 'shelf') drawFigure(f);
      // Capsules on the table and their shadows
      for (const c of floor) {
        const fy = L.spots[c.spot][1] + r;
        const h = clamp((fy - (c.y + r)) / (r * 4), 0, 1);
        ctx.beginPath();
        ctx.ellipse(c.x, fy, r * (0.9 - 0.4 * h) * c.s, r * 0.22 * (1 - h * 0.5), 0, 0, TAU);
        ctx.fillStyle = `rgba(0,0,0,${0.35 * (1 - h)})`;
        ctx.fill();
      }
      for (const c of floor) {
        const tw = c.phase === 'open' ? c.t : 0;
        const wob = c.phase === 'open' && !reducedMotion ? Math.sin(c.t * 60) * 0.06 : 0;
        drawCapsule(c.x, c.y, r * c.s, c.a + wob, c.col, { twist: tw * 14, gap: tw > 0.8 ? (tw - 0.8) * r * 0.8 : 0 });
      }
      for (const f of figs) {
        if (f.phase === 'shelf') continue;
        drawGlow(f);
        drawFigure(f);
      }
      for (const b of bits) drawHalf(b, r);
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      let anim = false;
      for (let i = later.length - 1; i >= 0; i--) {
        later[i].t -= dt;
        anim = true;
        if (later[i].t <= 0) {
          const f = later[i].fn;
          later.splice(i, 1);
          f();
        }
      }
      if (auto > 0) {
        const d = Math.min(auto, dt * 9);
        auto -= d;
        turnBy(d);
        anim = true;
      }
      if (held?.kind === 'crank') anim = true;
      if (awake > 0) {
        let e = 0;
        for (let i = 0; i < 2; i++) e = physics(dt / 2);
        if (e < 0.004 && !held) awake -= dt;
        else awake = 2;
        anim = true;
      }
      for (let i = sinking.length - 1; i >= 0; i--) {
        sinking[i].t += dt / 0.22;
        if (sinking[i].t >= 1) sinking.splice(i, 1);
        anim = true;
      }
      if (flap > 0) {
        flap = Math.max(0, flap - dt);
        anim = true;
      }
      if (shakeT > 0) {
        shakeT = Math.max(0, shakeT - dt);
        anim = true;
      }
      const r = L.cr;
      for (const c of [...floor]) {
        const [tx, ty] = L.spots[c.spot];
        if (c.phase === 'out' || c.phase === 'roll') {
          anim = true;
          c.t += dt;
          c.s = Math.min(1, c.s + dt * 2.5);
          c.vy += L.gr * 9 * dt;
          c.y += c.vy * dt;
          c.vx = lerp(c.vx, (tx - c.x) * 4, Math.min(1, dt * 6));
          c.x += c.vx * dt;
          c.a += (c.vx / r) * dt;
          if (c.y > ty && c.vy > 0) {
            c.y = ty;
            const sp = c.vy / (L.gr * 3);
            if (sp > 0.12 && c.phase === 'out') {
              snd.bump(clamp(sp, 0.2, 1));
              api.haptic(sp > 0.5 ? 12 : 5);
              c.vy *= -0.42;
            } else {
              c.vy = 0;
              c.phase = 'roll';
            }
          }
          if (c.phase === 'roll' && Math.abs(c.x - tx) < 0.5 && Math.abs(c.vx) < 4) {
            c.phase = 'rest';
            c.x = tx;
            if (!capHinted && opened === 0) {
              capHinted = true;
              removeHint?.();
              removeHint = api.hint({ x: c.x, y: c.y, delay: 0.6 });
            }
          }
        } else if (c.phase === 'open') {
          anim = true;
          c.t += dt / 0.34;
          c.a *= 0.8;
          if (c.y < ty) {
            c.vy += L.gr * 9 * dt;
            c.y = Math.min(ty, c.y + c.vy * dt);
          }
          if (c.t >= 1) burst(c);
        }
      }
      for (let i = bits.length - 1; i >= 0; i--) {
        const b = bits[i];
        b.t += dt;
        b.vy += L.gr * 9 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.a += b.w * dt;
        anim = true;
        if (b.t > 1.2 || b.y > v.h + 60) bits.splice(i, 1);
      }
      for (const f of figs) {
        if (f.hop > 0) {
          f.hop += dt;
          if (f.hop > 0.36) f.hop = 0;
          anim = true;
        }
        if (f.land > 0) {
          f.land = Math.max(0, f.land - dt);
          anim = true;
        }
        if (f.phase === 'shelf') continue;
        anim = true;
        f.t += dt;
        if (f.phase === 'rise' && f.t >= 0.42) {
          f.phase = 'hold';
          f.t = 0;
        } else if (f.phase === 'hold' && f.t >= 0.35) {
          f.phase = 'fly';
          f.t = 0;
          f.from = [f.x, f.y];
        } else if (f.phase === 'fly') {
          const k = ease.inOutSine(clamp(f.t / 0.5, 0, 1));
          const [tx, ty] = L.slots[f.slot];
          const arc = Math.sin(k * Math.PI) * L.fu * 2.2;
          f.x = lerp(f.from[0], tx, k);
          f.y = lerp(f.from[1], ty, k) - arc;
          if (f.t >= 0.5) {
            f.phase = 'shelf';
            f.x = tx;
            f.y = ty;
            f.land = 0.2;
            snd.tock();
            api.haptic(8);
            if (figs.filter((x) => x.phase === 'shelf').length >= GOAL && !finished) {
              finished = true;
              // All three hop together to finish
              figs.forEach((x, i) => later.push({ t: 0.18 + i * 0.12, fn: () => { x.hop = 0.001; snd.sparkle(i + 2); } }));
              doneTimer = setTimeout(() => api.done(), 640);
            }
          }
        }
      }
      if (!anim) return;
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
