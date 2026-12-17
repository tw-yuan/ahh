import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Poke board: an upright cardboard board with rows of small holes covered in thin paper. Poke one and the paper tears into a star and folds inward,
// and a small prize pops out and drops into the glass jar beside it. Done once every hole is poked.

const TOP = 76;
const BOTTOM = 24;
const PAPERS = ['#f0b6c3', '#f3d488', '#b5d8be', '#b4cce6', '#d3c0e8', '#f2c49c', '#f1ebdf'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const PATTERNS = ['dots', 'stripes', 'checks', 'flowers', 'waves', 'stars'];
const PRIZES = ['gum', 'gum', 'marble', 'star', 'candy', 'ring', 'capsule', 'flower'];
const TOY_COLS = ['#e0675e', '#e9a04f', '#e8cb55', '#7fbf78', '#56a9c8', '#8f7fd0', '#e48fb0', '#f3efe6'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

const css = (c, k = 0, a = 1) => {
  const t = k >= 0 ? c.map((x) => x + (255 - x) * k) : c.map((x) => x * (1 + k));
  return `rgba(${t.map((x) => Math.round(x)).join(',')},${a})`;
};

/* ---------- Sound ---------- */

let NB = null;
let voices = 0;
const AC = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
const voice = (ms) => {
  if (voices >= 14) return false;
  voices++;
  setTimeout(() => voices--, ms);
  return true;
};
function env(a, t, peak, attack, decay) {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
}
function sine(a, t, f0, f1, peak, attack, decay) {
  const o = a.createOscillator();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  o.connect(env(a, t, peak, attack, decay));
  o.start(t);
  o.stop(t + attack + decay + 0.03);
}
function noise(a, t, type, freq, q, peak, attack, decay) {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = a.createBufferSource();
  s.buffer = NB;
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  s.connect(f).connect(env(a, t, peak, attack, decay));
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + decay + 0.03);
}
// "Pop": band-pass noise with a very fast attack, a muffled 120 Hz thump, and a run of small clicks from paper fibers snapping
function pokeSound() {
  const a = AC();
  if (!a || !voice(160)) return;
  const t = a.currentTime;
  noise(a, t, 'bandpass', rand(1500, 2400), 0.9, 0.7, 0.0006, 0.05);
  sine(a, t, 125, 95, 0.5, 0.002, 0.075);
  for (let i = 0; i < 7; i++) {
    const amp = 0.05 * Math.random() ** 2.2 + 0.015;
    noise(a, t + 0.004 + Math.random() * 0.03, 'bandpass', rand(2500, 6000), 2, amp * 3, 0.0003, rand(0.002, 0.006));
  }
}
function hollowSound() {
  const a = AC();
  if (!a || !voice(100)) return;
  const t = a.currentTime;
  sine(a, t, 240, 170, 0.28, 0.002, 0.06);
  noise(a, t, 'lowpass', 700, 0.8, 0.22, 0.001, 0.04);
}
function boardSound() {
  const a = AC();
  if (!a || !voice(120)) return;
  const t = a.currentTime;
  sine(a, t, 95, 70, 0.4, 0.003, 0.09);
  noise(a, t, 'lowpass', 520, 0.7, 0.35, 0.001, 0.06);
  noise(a, t, 'bandpass', 1300, 1, 0.08, 0.001, 0.02);
}
function emergeSound(rare) {
  const a = AC();
  if (!a || !voice(160)) return;
  const t = a.currentTime;
  sine(a, t + 0.02, 520, 900, 0.12, 0.004, 0.07);
  if (rare) [0, 0.07, 0.14, 0.21].forEach((d, i) => sine(a, t + 0.05 + d, 1568 * 2 ** (i * 4 / 12), 1568 * 2 ** (i * 4 / 12), 0.08, 0.003, 0.35));
}
// Landing in the glass jar: long-tailed glass modes; hitting other prizes: a plastic click
function glassSound(v) {
  const a = AC();
  if (!a || !voice(220)) return;
  const t = a.currentTime;
  const g = clamp(v / 900, 0.06, 0.5);
  const f = rand(1900, 2500);
  sine(a, t, f, f, 0.28 * g, 0.0008, 0.32);
  sine(a, t, f * 1.73, f * 1.73, 0.16 * g, 0.0008, 0.18);
  sine(a, t, f * 2.6, f * 2.6, 0.09 * g, 0.0006, 0.1);
  noise(a, t, 'highpass', 4000, 0.7, 0.3 * g, 0.0004, 0.004);
}
function clackSound(v) {
  const a = AC();
  if (!a || !voice(70)) return;
  const t = a.currentTime;
  const g = clamp(v / 700, 0.05, 0.45);
  noise(a, t, 'bandpass', rand(2200, 3600), 2.5, 0.6 * g, 0.0004, 0.008);
  sine(a, t, rand(900, 1400), 800, 0.18 * g, 0.0005, 0.02);
}

function makeGrain(alpha) {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  const img = g.createImageData(96, 96);
  for (let i = 0; i < img.data.length; i += 4) {
    const x = Math.random() < 0.5 ? 255 : 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = x;
    img.data[i + 3] = Math.random() * alpha;
  }
  g.putImageData(img, 0, 0);
  return c;
}

export default {
  id: 'poke-board',
  label: 'Poke board',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="14" width="38" height="30" rx="5"/><circle cx="15" cy="23.5" r="4.5"/><circle cx="33" cy="23.5" r="4.5" opacity=".45"/><circle cx="15" cy="35" r="4.5" opacity=".45"/><path d="M33 30l1.6 3.2 3.4-.6-1.8 2.9 2.3 2.6-3.4.3L33 41.5l-1.1-3.1-3.4-.3 2.3-2.6-1.8-2.9 3.4.6z"/><circle cx="38" cy="7" r="3.2"/><path d="M33.5 27c.5-7 1.6-12 2.4-15" opacity=".45" stroke-dasharray="1 3.5"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const grainBoard = makeGrain(26);
    const grainPaper = makeGrain(14);

    const area = () => {
      const b = BOTTOM + safeInsets().bottom;
      return { x: 16, y: TOP + 6, w: v.w - 32, h: v.h - TOP - 6 - b };
    };

    // Rows and columns are set from the first layout
    const A0 = area();
    const vert0 = A0.h / A0.w > 1.05;
    const cols = vert0 ? 5 : 6;
    const rows = vert0 ? 6 : A0.h < 420 ? 4 : 5;
    const golden = Math.floor(rand(0, cols * rows));
    const prizeKinds = shuffle(Array.from({ length: cols * rows }, (_, i) => PRIZES[i % PRIZES.length]));
    const holes = Array.from({ length: cols * rows }, (_, i) => {
      const n = Math.floor(rand(5, 8));
      const a0 = rand(0, Math.PI * 2);
      const angs = Array.from({ length: n }, (_, k) => a0 + ((k + rand(-0.25, 0.25)) / n) * Math.PI * 2);
      return {
        i,
        c: i % cols,
        r: Math.floor(i / cols),
        x: 0,
        y: 0,
        paper: PAPERS[Math.floor(rand(0, PAPERS.length))],
        pattern: PATTERNS[Math.floor(rand(0, PATTERNS.length))],
        rot: rand(-0.4, 0.4),
        angs,
        tip: [rand(-0.12, 0.12), rand(-0.12, 0.12)],
        jag: angs.map(() => [rand(-0.1, 0.1), rand(-0.1, 0.1)]),
        torn: false,
        t: 1,
        kind: i === golden ? 'gold' : prizeKinds[i],
        toy: TOY_COLS[Math.floor(rand(0, TOY_COLS.length))],
        toy2: TOY_COLS[Math.floor(rand(0, TOY_COLS.length))],
        sprite: null,
        tornSprite: null,
      };
    });

    let c = 60; // Cell size
    let R = 20; // Hole radius
    let rp = 14; // Prize radius
    let board = { x: 0, y: 0, w: 0, h: 0, b: 0, bt: 0 };
    let jar = { x: 0, y: 0, w: 0, h: 0, t: 0 };
    let boardImg = null;
    let jarBack = null;
    let jarFront = null;
    const prizeImg = new Map();
    const prizes = [];
    const bits = [];
    const sparks = [];
    let G = 2400;
    let left = holes.length;
    let shake = 0;
    let dirty = true;
    let removeHint = null;
    let doneTimer = 0;
    let finishing = false;
    let finishWait = 0;
    let time = 0;

    /* ---------- Layout ---------- */

    const layout = () => {
      const a = area();
      const vert = a.h / a.w > 1.05;
      const old = { ...jar };
      if (vert) {
        c = Math.min(a.w / (cols + 0.84), (a.h * 0.62) / (rows + 1.02), 92);
      } else {
        c = Math.min(a.h / (rows + 1.02), (a.w * 0.6) / (cols + 0.84), 92);
      }
      const b = c * 0.42;
      const bt = c * 0.6;
      const bw = cols * c + b * 2;
      const bh = rows * c + b + bt;
      let jw;
      let jh;
      if (vert) {
        jh = Math.min(a.h - bh - c * 0.4, bh * 0.62);
        jw = Math.min(a.w * 0.62, jh * 1.05);
        const gh = bh + c * 0.4 + jh;
        const top = a.y + (a.h - gh) / 2;
        board = { x: a.x + (a.w - bw) / 2, y: top, w: bw, h: bh, b, bt };
        jar = { x: a.x + (a.w - jw) / 2, y: top + bh + c * 0.4, w: jw, h: jh };
      } else {
        jh = bh * 0.8;
        jw = Math.min(a.w - bw - c * 0.6, jh * 0.85);
        const gw = bw + c * 0.6 + jw;
        const left0 = a.x + (a.w - gw) / 2;
        board = { x: left0, y: a.y + (a.h - bh) / 2, w: bw, h: bh, b, bt };
        jar = { x: left0 + bw + c * 0.6, y: board.y + bh - jh, w: jw, h: jh };
      }
      jar.t = Math.max(4, jar.w * 0.045);
      R = c * 0.36;
      rp = c * 0.27;
      G = 2600 * (c / 60);
      for (const h of holes) {
        h.x = board.x + b + (h.c + 0.5) * c;
        h.y = board.y + bt + (h.r + 0.5) * c;
        h.sprite = null;
        h.tornSprite = null;
      }
      // Prizes in the jar move with the jar
      if (old.w) {
        for (const p of prizes) {
          if (!p.inJar) continue;
          p.x = jar.x + ((p.x - old.x) / old.w) * jar.w;
          p.y = jar.y + ((p.y - old.y) / old.h) * jar.h;
          p.r = rp;
        }
      }
      prizeImg.clear();
      renderBoard();
      renderJar();
      dirty = true;
      if (removeHint) showHint();
    };

    const off = (w, h) => {
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(w * v.dpr);
      cv.height = Math.ceil(h * v.dpr);
      const g = cv.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return { cv, g };
    };

    // Board: red outer frame, cream inner panel, printed gold pattern
    const renderBoard = () => {
      const { w, h, b, bt } = board;
      const m = 30;
      const { cv, g } = off(w + m * 2, h + m * 2);
      g.translate(m, m);
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 24 * v.dpr;
      g.shadowOffsetY = 10 * v.dpr;
      g.beginPath();
      g.roundRect(0, 0, w, h, c * 0.12);
      g.fillStyle = '#a7483b';
      g.fill();
      g.restore();
      const fr = g.createLinearGradient(0, 0, w, h);
      fr.addColorStop(0, '#b9574a');
      fr.addColorStop(1, '#93392f');
      g.beginPath();
      g.roundRect(0, 0, w, h, c * 0.12);
      g.fillStyle = fr;
      g.fill();
      // Small gold dots on the outer frame
      g.fillStyle = 'rgba(226,186,98,0.85)';
      const step = c * 0.32;
      for (let x = step; x < w - step * 0.5; x += step) {
        g.beginPath();
        g.arc(x, b * 0.38, c * 0.035, 0, Math.PI * 2);
        g.arc(x, h - b * 0.38, c * 0.035, 0, Math.PI * 2);
        g.fill();
      }
      for (let y = bt; y < h - b; y += step) {
        g.beginPath();
        g.arc(b * 0.38, y, c * 0.035, 0, Math.PI * 2);
        g.arc(w - b * 0.38, y, c * 0.035, 0, Math.PI * 2);
        g.fill();
      }
      // Radiating fan at the top
      g.save();
      g.beginPath();
      g.rect(b, b * 0.7, w - b * 2, bt - b * 0.7 - c * 0.06);
      g.clip();
      const sx = w / 2;
      const sy = bt + c * 0.3;
      for (let i = 0; i < 22; i++) {
        const a0 = Math.PI + (i / 22) * Math.PI;
        const a1 = a0 + Math.PI / 44;
        g.beginPath();
        g.moveTo(sx, sy);
        g.arc(sx, sy, w, a0, a1);
        g.closePath();
        g.fillStyle = 'rgba(232,190,100,0.35)';
        g.fill();
      }
      g.restore();
      // Cream inner panel
      g.beginPath();
      g.roundRect(b, bt, w - b * 2, h - b - bt, c * 0.06);
      const pn = g.createLinearGradient(0, bt, 0, h - b);
      pn.addColorStop(0, '#f0deb2');
      pn.addColorStop(1, '#e6cf9c');
      g.fillStyle = pn;
      g.fill();
      g.strokeStyle = 'rgba(214,170,80,0.9)';
      g.lineWidth = Math.max(1.5, c * 0.035);
      g.stroke();
      g.beginPath();
      g.roundRect(b + c * 0.08, bt + c * 0.08, w - b * 2 - c * 0.16, h - b - bt - c * 0.16, c * 0.04);
      g.strokeStyle = 'rgba(190,80,60,0.35)';
      g.lineWidth = 1;
      g.stroke();
      // Fiber grain of the cardboard
      g.beginPath();
      g.roundRect(0, 0, w, h, c * 0.12);
      g.fillStyle = g.createPattern(grainBoard, 'repeat');
      g.fill();
      // Printed ring around each hole
      for (const hl of holes) {
        const x = hl.x - board.x;
        const y = hl.y - board.y;
        g.beginPath();
        g.arc(x, y, R + c * 0.07, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(200,90,64,0.55)';
        g.lineWidth = Math.max(1.2, c * 0.03);
        g.stroke();
        for (let k = 0; k < 4; k++) {
          const a = Math.PI / 4 + (k * Math.PI) / 2;
          g.beginPath();
          g.arc(x + Math.cos(a) * (R + c * 0.15), y + Math.sin(a) * (R + c * 0.15), c * 0.025, 0, Math.PI * 2);
          g.fillStyle = 'rgba(214,160,70,0.8)';
          g.fill();
        }
      }
      boardImg = { cv, m };
    };

    // Inside a hole: a dark cavity
    const drawCavity = (g, x, y) => {
      const gr = g.createRadialGradient(x, y + R * 0.25, R * 0.1, x, y, R);
      gr.addColorStop(0, '#2a1d16');
      gr.addColorStop(1, '#120c09');
      g.beginPath();
      g.arc(x, y, R, 0, Math.PI * 2);
      g.fillStyle = gr;
      g.fill();
      g.beginPath();
      g.arc(x, y, R, Math.PI * 1.05, Math.PI * 1.95);
      g.strokeStyle = 'rgba(0,0,0,0.5)';
      g.lineWidth = R * 0.18;
      g.stroke();
    };

    const drawPattern = (g, h) => {
      const tone = css(h.paper, -0.28, 0.24);
      const lite = css(h.paper, 0.6, 0.35);
      g.save();
      g.rotate(h.rot);
      g.fillStyle = tone;
      g.strokeStyle = tone;
      g.lineWidth = R * 0.07;
      const s = R * 0.42;
      if (h.pattern === 'dots') {
        for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) {
          g.beginPath();
          g.arc(x * s + (y % 2) * s * 0.5, y * s * 0.9, R * 0.06, 0, Math.PI * 2);
          g.fill();
        }
      } else if (h.pattern === 'stripes') {
        for (let x = -3; x <= 3; x++) {
          g.beginPath();
          g.moveTo(x * s * 0.7, -R * 1.2);
          g.lineTo(x * s * 0.7, R * 1.2);
          g.stroke();
        }
      } else if (h.pattern === 'checks') {
        for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) {
          if ((x + y) % 2) g.fillRect(x * s * 0.55, y * s * 0.55, s * 0.55, s * 0.55);
        }
      } else if (h.pattern === 'flowers') {
        for (const [fx, fy] of [[-0.4, -0.35], [0.38, -0.1], [-0.1, 0.45]]) {
          for (let k = 0; k < 5; k++) {
            const a = (k / 5) * Math.PI * 2;
            g.beginPath();
            g.arc(fx * R + Math.cos(a) * R * 0.11, fy * R + Math.sin(a) * R * 0.11, R * 0.08, 0, Math.PI * 2);
            g.fill();
          }
        }
      } else if (h.pattern === 'waves') {
        for (let y = -2; y <= 2; y++) {
          g.beginPath();
          for (let x = -R * 1.2; x <= R * 1.2; x += R * 0.1) g.lineTo(x, y * s * 0.8 + Math.sin(x / (R * 0.18)) * R * 0.07);
          g.stroke();
        }
      } else {
        for (const [fx, fy, k] of [[-0.42, -0.3, 1], [0.36, -0.38, 0.7], [0.1, 0.4, 0.9], [-0.35, 0.35, 0.6]]) {
          g.beginPath();
          for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4;
            const r = (i % 2 ? 0.05 : 0.15) * R * k;
            g.lineTo(fx * R + Math.cos(a) * r, fy * R + Math.sin(a) * r);
          }
          g.closePath();
          g.fill();
        }
      }
      g.fillStyle = lite;
      g.globalAlpha = 0.25;
      g.fillRect(-R, -R * 0.08, R * 2, R * 0.04);
      g.restore();
    };

    // Intact thin paper: translucent, patterned, with a slight sheen and creases
    const paperSprite = (h) => {
      const S = R * 2 + 6;
      const { cv, g } = off(S, S);
      g.translate(S / 2, S / 2);
      g.beginPath();
      g.arc(0, 0, R + 1, 0, Math.PI * 2);
      g.clip();
      g.fillStyle = css(h.paper, -0.02);
      g.fillRect(-S, -S, S * 2, S * 2);
      // The paper is translucent: the empty hole behind it darkens the middle slightly, and the edges glued to the board look brighter
      const gr = g.createRadialGradient(R * 0.08, R * 0.12, 0, 0, 0, R);
      gr.addColorStop(0, 'rgba(70,40,25,0.2)');
      gr.addColorStop(0.72, 'rgba(70,40,25,0.06)');
      gr.addColorStop(0.9, 'rgba(255,250,240,0.1)');
      gr.addColorStop(1, 'rgba(255,250,240,0.28)');
      g.fillStyle = gr;
      g.fillRect(-S, -S, S * 2, S * 2);
      drawPattern(g, h);
      g.fillStyle = g.createPattern(grainPaper, 'repeat');
      g.fillRect(-S, -S, S * 2, S * 2);
      // Fine creases from the paper being pulled tight
      g.strokeStyle = 'rgba(255,255,255,0.22)';
      g.lineWidth = 0.8;
      for (let k = 0; k < 3; k++) {
        const a = h.rot * 3 + k * 2.1;
        g.beginPath();
        g.moveTo(Math.cos(a) * R * 0.95, Math.sin(a) * R * 0.95);
        g.quadraticCurveTo(Math.cos(a + 0.3) * R * 0.6, Math.sin(a + 0.3) * R * 0.6, Math.cos(a + 0.1) * R * 0.35, Math.sin(a + 0.1) * R * 0.35);
        g.stroke();
      }
      const ls = g.createLinearGradient(-R, -R, R, R);
      ls.addColorStop(0, 'rgba(255,255,255,0.16)');
      ls.addColorStop(0.4, 'rgba(255,255,255,0)');
      ls.addColorStop(1, 'rgba(0,0,0,0.06)');
      g.fillStyle = ls;
      g.fillRect(-S, -S, S * 2, S * 2);
      g.beginPath();
      g.arc(0, 0, R, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(90,50,25,0.28)';
      g.lineWidth = 1.2;
      g.stroke();
      return cv;
    };

    // Paper flaps fold in from the hole's rim; fold 0 → flat, 1 → nearly vertical, tucked into the hole
    const drawFlaps = (g, h, x, y, fold) => {
      const n = h.angs.length;
      const tip = [x + h.tip[0] * R, y + h.tip[1] * R];
      const phi = fold * 1.32;
      const cs = Math.cos(phi);
      for (let k = 0; k < n; k++) {
        const a0 = h.angs[k];
        const a1 = h.angs[(k + 1) % n] + (k === n - 1 ? Math.PI * 2 : 0);
        const A = [x + Math.cos(a0) * R, y + Math.sin(a0) * R];
        const B = [x + Math.cos(a1) * R, y + Math.sin(a1) * R];
        let nx = -(B[1] - A[1]);
        let ny = B[0] - A[0];
        const ln = Math.hypot(nx, ny) || 1;
        nx /= ln;
        ny /= ln;
        if ((tip[0] - A[0]) * nx + (tip[1] - A[1]) * ny < 0) {
          nx = -nx;
          ny = -ny;
        }
        const fp = (p) => {
          const d = (p[0] - A[0]) * nx + (p[1] - A[1]) * ny;
          return [p[0] - nx * d * (1 - cs), p[1] - ny * d * (1 - cs)];
        };
        // The torn edges are jagged
        const j0 = h.jag[k];
        const j1 = h.jag[(k + 1) % n];
        const mid0 = [lerp(A[0], tip[0], 0.5) + j0[0] * R, lerp(A[1], tip[1], 0.5) + j0[1] * R];
        const mid1 = [lerp(B[0], tip[0], 0.5) + j1[0] * R, lerp(B[1], tip[1], 0.5) + j1[1] * R];
        const pts = [A];
        for (let s = 1; s < 6; s++) {
          const a = lerp(a0, a1, s / 6);
          pts.push([x + Math.cos(a) * R, y + Math.sin(a) * R]);
        }
        pts.push(B, fp(mid1), fp(tip), fp(mid0));
        g.beginPath();
        pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.closePath();
        const shade = 0.04 + Math.sin(phi) * 0.24 + ((k * 37) % 7) * 0.012;
        g.fillStyle = css(h.paper, -shade);
        g.fill();
        g.strokeStyle = css(h.paper, 0.4, 0.5);
        g.lineWidth = 0.8;
        g.stroke();
      }
    };

    const tornSprite = (h) => {
      const S = R * 2 + 6;
      const { cv, g } = off(S, S);
      drawCavity(g, S / 2, S / 2);
      drawFlaps(g, h, S / 2, S / 2, 1);
      return cv;
    };

    // Glass jar: the back half (inner wall) and the front half (reflections, rim) are drawn separately, with the prizes in between
    const renderJar = () => {
      const { w, h, t } = jar;
      const m = 24;
      const r = Math.min(w, h) * 0.16;
      const lip = Math.max(6, h * 0.05);
      const neck = w * 0.07;
      const back = off(w + m * 2, h + m * 2);
      let g = back.g;
      g.translate(m, m);
      // Shadow on the table
      g.beginPath();
      g.ellipse(w / 2, h + 2, w * 0.48, Math.max(4, h * 0.035), 0, 0, Math.PI * 2);
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fill();
      g.beginPath();
      g.roundRect(0, lip, w, h - lip, [r * 0.6, r * 0.6, r, r]);
      g.fillStyle = 'rgba(210,225,220,0.06)';
      g.fill();
      g.strokeStyle = 'rgba(220,235,230,0.18)';
      g.lineWidth = t;
      g.stroke();
      jarBack = { cv: back.cv, m };

      const front = off(w + m * 2, h + m * 2);
      g = front.g;
      g.translate(m, m);
      // Outer wall outline
      g.beginPath();
      g.roundRect(t / 2, lip, w - t, h - lip - t / 2, [r * 0.6, r * 0.6, r, r]);
      g.strokeStyle = 'rgba(235,245,240,0.35)';
      g.lineWidth = 1.5;
      g.stroke();
      // Thick glass at the jar bottom
      const bg = g.createLinearGradient(0, h - t * 2.6, 0, h);
      bg.addColorStop(0, 'rgba(220,235,230,0)');
      bg.addColorStop(1, 'rgba(220,235,230,0.22)');
      g.fillStyle = bg;
      g.beginPath();
      g.roundRect(t / 2, h - t * 2.6, w - t, t * 2.6, [0, 0, r, r]);
      g.fill();
      // Vertical reflection streaks
      const hl = g.createLinearGradient(0, 0, w, 0);
      hl.addColorStop(0, 'rgba(255,255,255,0)');
      hl.addColorStop(0.08, 'rgba(255,255,255,0.22)');
      hl.addColorStop(0.14, 'rgba(255,255,255,0.03)');
      hl.addColorStop(0.2, 'rgba(255,255,255,0.1)');
      hl.addColorStop(0.24, 'rgba(255,255,255,0)');
      hl.addColorStop(0.86, 'rgba(255,255,255,0)');
      hl.addColorStop(0.92, 'rgba(255,255,255,0.12)');
      hl.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hl;
      g.beginPath();
      g.roundRect(t, lip + h * 0.06, w - t * 2, h - lip - h * 0.14, r * 0.5);
      g.fill();
      // Thick lip of the jar mouth
      g.beginPath();
      g.roundRect(neck * 0.2, 0, w - neck * 0.4, lip * 1.4, lip * 0.7);
      const lg = g.createLinearGradient(0, 0, 0, lip * 1.4);
      lg.addColorStop(0, 'rgba(240,248,245,0.42)');
      lg.addColorStop(1, 'rgba(200,215,210,0.16)');
      g.fillStyle = lg;
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 1;
      g.stroke();
      jarFront = { cv: front.cv, m };
    };

    /* ---------- Prize shapes ---------- */

    const prizeSprite = (p) => {
      const key = p.kind + p.toy.join() + p.toy2.join();
      if (prizeImg.has(key)) return prizeImg.get(key);
      const r = rp;
      const S = r * 2.8;
      const { cv, g } = off(S, S);
      g.translate(S / 2, S / 2);
      const col = p.toy;
      const ball = (cl, hi = 0.5) => {
        const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.05, 0, 0, r);
        gr.addColorStop(0, css(cl, hi));
        gr.addColorStop(0.55, css(cl, 0));
        gr.addColorStop(1, css(cl, -0.35));
        g.beginPath();
        g.arc(0, 0, r, 0, Math.PI * 2);
        g.fillStyle = gr;
        g.fill();
      };
      const shine = (x, y, s, a = 0.85) => {
        g.beginPath();
        g.ellipse(x * r, y * r, s * r, s * r * 0.6, -0.7, 0, Math.PI * 2);
        g.fillStyle = `rgba(255,255,255,${a})`;
        g.fill();
      };
      switch (p.kind) {
        case 'gold': {
          const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.05, 0, 0, r);
          gr.addColorStop(0, '#fff4c6');
          gr.addColorStop(0.35, '#f0c85a');
          gr.addColorStop(0.8, '#b8862c');
          gr.addColorStop(1, '#7c5718');
          g.beginPath();
          g.arc(0, 0, r, 0, Math.PI * 2);
          g.fillStyle = gr;
          g.fill();
          shine(-0.35, -0.42, 0.28, 0.95);
          g.strokeStyle = 'rgba(255,240,190,0.9)';
          g.lineWidth = r * 0.08;
          g.beginPath();
          g.moveTo(r * 0.5, -r * 1.25);
          g.lineTo(r * 0.5, -r * 0.85);
          g.moveTo(r * 0.3, -r * 1.05);
          g.lineTo(r * 0.7, -r * 1.05);
          g.stroke();
          break;
        }
        case 'marble': {
          g.beginPath();
          g.arc(0, 0, r, 0, Math.PI * 2);
          g.fillStyle = 'rgba(225,240,235,0.32)';
          g.fill();
          g.save();
          g.clip();
          g.strokeStyle = css(col, 0);
          g.lineWidth = r * 0.32;
          g.lineCap = 'round';
          g.beginPath();
          g.moveTo(-r * 0.8, r * 0.3);
          g.bezierCurveTo(-r * 0.2, -r * 0.6, r * 0.2, r * 0.6, r * 0.8, -r * 0.3);
          g.stroke();
          g.strokeStyle = css(p.toy2, 0.1, 0.8);
          g.lineWidth = r * 0.16;
          g.beginPath();
          g.moveTo(-r * 0.6, -r * 0.5);
          g.bezierCurveTo(0, -r * 0.1, r * 0.1, r * 0.4, r * 0.4, r * 0.75);
          g.stroke();
          const sh = g.createRadialGradient(0, 0, r * 0.5, 0, 0, r);
          sh.addColorStop(0, 'rgba(0,0,0,0)');
          sh.addColorStop(1, 'rgba(0,0,0,0.3)');
          g.fillStyle = sh;
          g.fillRect(-r, -r, r * 2, r * 2);
          g.restore();
          g.beginPath();
          g.arc(0, 0, r - 0.5, 0, Math.PI * 2);
          g.strokeStyle = 'rgba(255,255,255,0.4)';
          g.lineWidth = 1;
          g.stroke();
          shine(-0.38, -0.42, 0.26, 0.9);
          break;
        }
        case 'star': {
          g.beginPath();
          for (let i = 0; i < 10; i++) {
            const a = -Math.PI / 2 + (i * Math.PI) / 5;
            const rr = i % 2 ? r * 0.52 : r * 1.1;
            g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
          }
          g.closePath();
          g.lineJoin = 'round';
          g.lineWidth = r * 0.22;
          g.strokeStyle = css(col, -0.05);
          g.stroke();
          const gr = g.createRadialGradient(-r * 0.3, -r * 0.35, 0, 0, 0, r * 1.1);
          gr.addColorStop(0, css(col, 0.5));
          gr.addColorStop(1, css(col, -0.25));
          g.fillStyle = gr;
          g.fill();
          shine(-0.25, -0.3, 0.2, 0.7);
          break;
        }
        case 'candy': {
          for (const sgn of [-1, 1]) {
            g.beginPath();
            g.moveTo(sgn * r * 0.55, 0);
            g.lineTo(sgn * r * 1.2, -r * 0.5);
            g.quadraticCurveTo(sgn * r * 1.05, 0, sgn * r * 1.2, r * 0.5);
            g.closePath();
            g.fillStyle = css(p.toy2, 0.35, 0.95);
            g.fill();
            g.strokeStyle = css(p.toy2, -0.2, 0.6);
            g.lineWidth = 0.8;
            g.stroke();
          }
          g.beginPath();
          g.ellipse(0, 0, r * 0.72, r * 0.56, 0, 0, Math.PI * 2);
          const gr = g.createRadialGradient(-r * 0.25, -r * 0.25, 0, 0, 0, r * 0.75);
          gr.addColorStop(0, css(col, 0.45));
          gr.addColorStop(1, css(col, -0.25));
          g.fillStyle = gr;
          g.fill();
          g.save();
          g.clip();
          g.strokeStyle = 'rgba(255,255,255,0.5)';
          g.lineWidth = r * 0.12;
          for (let i = -2; i <= 2; i++) {
            g.beginPath();
            g.moveTo(i * r * 0.35 - r * 0.3, -r * 0.6);
            g.lineTo(i * r * 0.35 + r * 0.3, r * 0.6);
            g.stroke();
          }
          g.restore();
          shine(-0.3, -0.25, 0.18, 0.75);
          break;
        }
        case 'ring': {
          g.beginPath();
          g.ellipse(0, r * 0.18, r * 0.78, r * 0.7, 0, 0, Math.PI * 2);
          g.strokeStyle = '#d8b25a';
          g.lineWidth = r * 0.22;
          g.stroke();
          g.beginPath();
          g.ellipse(0, r * 0.18, r * 0.78, r * 0.7, 0, Math.PI * 1.1, Math.PI * 1.6);
          g.strokeStyle = 'rgba(255,245,210,0.8)';
          g.lineWidth = r * 0.08;
          g.stroke();
          g.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            g.lineTo(Math.cos(a) * r * 0.42, -r * 0.55 + Math.sin(a) * r * 0.42);
          }
          g.closePath();
          const gr = g.createLinearGradient(-r * 0.4, -r, r * 0.4, -r * 0.1);
          gr.addColorStop(0, css(col, 0.6));
          gr.addColorStop(1, css(col, -0.2));
          g.fillStyle = gr;
          g.fill();
          g.strokeStyle = css(col, 0.7, 0.8);
          g.lineWidth = 1;
          g.stroke();
          break;
        }
        case 'capsule': {
          ball(col, 0.35);
          g.save();
          g.beginPath();
          g.rect(-r, -r, r * 2, r);
          g.clip();
          g.beginPath();
          g.arc(0, 0, r, 0, Math.PI * 2);
          g.fillStyle = 'rgba(235,240,238,0.75)';
          g.fill();
          g.restore();
          g.beginPath();
          g.moveTo(-r, 0);
          g.lineTo(r, 0);
          g.strokeStyle = 'rgba(0,0,0,0.25)';
          g.lineWidth = r * 0.1;
          g.stroke();
          shine(-0.35, -0.45, 0.24, 0.9);
          break;
        }
        case 'flower': {
          for (let i = 0; i < 5; i++) {
            const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
            g.beginPath();
            g.arc(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, r * 0.46, 0, Math.PI * 2);
            g.fillStyle = css(col, 0.2);
            g.fill();
            g.strokeStyle = css(col, -0.15, 0.7);
            g.lineWidth = 0.8;
            g.stroke();
          }
          g.beginPath();
          g.arc(0, 0, r * 0.32, 0, Math.PI * 2);
          g.fillStyle = '#f2cf62';
          g.fill();
          shine(-0.1, -0.12, 0.12, 0.7);
          break;
        }
        default:
          ball(col);
          shine(-0.36, -0.42, 0.26, 0.9);
      }
      prizeImg.set(key, cv);
      return cv;
    };

    const showHint = () => {
      removeHint?.();
      const h = holes[Math.floor(rows / 2) * cols + Math.floor(cols / 2)];
      removeHint = api.hint({ x: h.x, y: h.y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Interaction ---------- */

    const launch = (h) => {
      const mouth = jar.w * 0.36;
      const tx = jar.x + jar.w / 2 + rand(-mouth, mouth);
      const ty = jar.y + jar.h * 0.08;
      const up = Math.max(c * rand(0.7, 1.2), h.y - ty + c * 0.9);
      const vy = -Math.sqrt(2 * G * up);
      const T = (-vy + Math.sqrt(vy * vy + 2 * G * (ty - h.y))) / G;
      prizes.push({
        kind: h.kind,
        toy: h.toy,
        toy2: h.toy2,
        x: h.x,
        y: h.y,
        vx: (tx - h.x) / T,
        vy,
        r: rp,
        ang: rand(-0.3, 0.3),
        av: rand(-8, 8),
        age: 0,
        flight: T,
        inJar: false,
        cool: 0,
        rest: 0,
      });
      emergeSound(h.kind === 'gold');
      if (h.kind === 'gold' && !reducedMotion) {
        for (let i = 0; i < 14; i++) {
          const a = rand(0, Math.PI * 2);
          sparks.push({ x: h.x, y: h.y, vx: Math.cos(a) * rand(60, 220), vy: Math.sin(a) * rand(60, 220) - 80, t: 0, life: rand(0.4, 0.8) });
        }
      }
    };

    const poke = (h) => {
      h.torn = true;
      h.t = 0;
      left--;
      shake = 1;
      pokeSound();
      api.haptic(12);
      // Paper scraps
      if (!reducedMotion) {
        for (let i = 0; i < 4; i++) {
          const a = rand(0, Math.PI * 2);
          bits.push({ x: h.x + Math.cos(a) * R * 0.5, y: h.y + Math.sin(a) * R * 0.5, vx: Math.cos(a) * rand(40, 140), vy: rand(-220, -60), t: 0, life: rand(0.5, 0.9), col: h.paper, rot: rand(0, 6), s: rand(2, 4.5) * (c / 60) });
        }
      }
      timers.push(setTimeout(() => launch(h), 110));
      if (left === 0) finishing = true;
      dirty = true;
    };
    const timers = [];
    let sent = false;

    const holeAt = (p) => holes.find((h) => (p.x - h.x) ** 2 + (p.y - h.y) ** 2 <= (R * 1.15) ** 2);

    const onDown = (p) => {
      removeHint?.();
      removeHint = null;
      const h = holeAt(p);
      if (h && !h.torn) return poke(h);
      if (h) {
        // Poking an empty hole: the finger hits nothing, with a muffled thud
        hollowSound();
        api.haptic(5);
        shake = 0.5;
        dirty = true;
        return;
      }
      // Stir the things in the jar
      let kicked = false;
      for (const q of prizes) {
        if (!q.inJar) continue;
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < rp * 3) {
          q.vy -= rand(400, 700) * (c / 60) * (1 - d / (rp * 3.2));
          q.vx += (q.x - p.x) * 8 + rand(-60, 60);
          q.rest = 0;
          kicked = true;
        }
      }
      if (kicked) {
        clackSound(500);
        api.haptic(6);
        dirty = true;
        return;
      }
      if (p.x >= board.x && p.x <= board.x + board.w && p.y >= board.y && p.y <= board.y + board.h) {
        boardSound();
        shake = 0.8;
        api.haptic(6);
        dirty = true;
      }
    };

    const offPointer = onPointer(v.canvas, {
      down: onDown,
      move(p, held) {
        if (!held) return;
        const h = holeAt(p);
        if (h && !h.torn) poke(h);
      },
    });

    /* ---------- Physics (prizes in the jar) ---------- */

    const physics = (dt) => {
      const L = jar.x + jar.t;
      const Rr = jar.x + jar.w - jar.t;
      const B = jar.y + jar.h - jar.t * 1.2;
      const cr = Math.min(jar.w, jar.h) * 0.16;
      let moving = false;
      for (const p of prizes) {
        p.cool -= dt;
        p.age += dt;
        if (p.rest > 0.6) continue;
        p.vy += G * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.ang += p.av * dt;
        moving = true;
        if (!p.inJar) {
          if (p.vy > 0 && p.y > jar.y + jar.h * 0.04 && p.x > L && p.x < Rr) p.inJar = true;
          else if (p.y > v.h + 100) {
            p.x = jar.x + jar.w / 2;
            p.y = jar.y;
            p.inJar = true;
          }
          continue;
        }
        const hit = (nv) => {
          if (nv > 160 && p.cool <= 0) {
            glassSound(nv);
            p.cool = 0.08;
          }
        };
        if (p.x - p.r < L) {
          hit(-p.vx);
          p.x = L + p.r;
          p.vx = Math.abs(p.vx) * 0.35;
        } else if (p.x + p.r > Rr) {
          hit(p.vx);
          p.x = Rr - p.r;
          p.vx = -Math.abs(p.vx) * 0.35;
        }
        if (p.y + p.r > B) {
          hit(p.vy);
          p.y = B - p.r;
          p.vy = -Math.abs(p.vy) * 0.3;
          p.vx *= 0.86;
          p.av = p.vx / p.r;
        }
        // Rounded jar bottom
        for (const cx of [L + cr, Rr - cr]) {
          const cy = B - cr;
          if (p.y > cy && (cx < jar.x + jar.w / 2 ? p.x < cx : p.x > cx)) {
            const dx = p.x - cx;
            const dy = p.y - cy;
            const d = Math.hypot(dx, dy);
            if (d > cr - p.r) {
              const nx = dx / d;
              const ny = dy / d;
              const vn = p.vx * nx + p.vy * ny;
              hit(vn);
              p.x = cx + nx * (cr - p.r);
              p.y = cy + ny * (cr - p.r);
              if (vn > 0) {
                p.vx -= 1.3 * vn * nx;
                p.vy -= 1.3 * vn * ny;
              }
            }
          }
        }
      }
      // Prizes push each other apart
      for (let i = 0; i < prizes.length; i++) {
        const a = prizes[i];
        if (!a.inJar) continue;
        for (let j = i + 1; j < prizes.length; j++) {
          const b = prizes[j];
          if (!b.inJar) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const md = a.r + b.r;
          const d2 = dx * dx + dy * dy;
          if (d2 >= md * md || d2 === 0) continue;
          const d = Math.sqrt(d2);
          const nx = dx / d;
          const ny = dy / d;
          const ov = (md - d) / 2;
          a.x -= nx * ov;
          a.y -= ny * ov;
          b.x += nx * ov;
          b.y += ny * ov;
          const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (vn < 0) {
            const imp = -vn * 0.6;
            a.vx -= nx * imp;
            a.vy -= ny * imp;
            b.vx += nx * imp;
            b.vy += ny * imp;
            if (-vn > 180 && a.cool <= 0 && b.cool <= 0) {
              clackSound(-vn);
              a.cool = b.cool = 0.07;
            }
            if (a.rest > 0.6 || b.rest > 0.6) a.rest = b.rest = 0;
          }
          a.av = lerp(a.av, a.vx / a.r, 0.2);
          b.av = lerp(b.av, b.vx / b.r, 0.2);
        }
      }
      for (const p of prizes) {
        if (!p.inJar) continue;
        if (Math.abs(p.vx) + Math.abs(p.vy) < 30 * (c / 60) && p.y > jar.y + jar.h * 0.2) p.rest += dt;
        else p.rest = 0;
        if (p.rest > 0.6) {
          p.vx = p.vy = p.av = 0;
        }
      }
      return moving;
    };

    /* ---------- Drawing ---------- */

    const draw = () => {
      v.clear();
      const sx = reducedMotion ? 0 : Math.sin(time * 90) * shake * 1.5;
      const sy = reducedMotion ? 0 : Math.cos(time * 75) * shake * 1;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.drawImage(boardImg.cv, board.x - boardImg.m, board.y - boardImg.m, boardImg.cv.width / v.dpr, boardImg.cv.height / v.dpr);
      const S = R * 2 + 6;
      for (const h of holes) {
        if (!h.torn) {
          h.sprite ??= paperSprite(h);
          ctx.drawImage(h.sprite, h.x - S / 2, h.y - S / 2, S, S);
        } else if (h.t >= 1) {
          h.tornSprite ??= tornSprite(h);
          ctx.drawImage(h.tornSprite, h.x - S / 2, h.y - S / 2, S, S);
        } else {
          // The paper dents inward first, then tears and folds in
          const k = h.t;
          drawCavity(ctx, h.x, h.y);
          if (k < 0.18) {
            h.sprite ??= paperSprite(h);
            const sc = 1 - k * 0.25;
            ctx.drawImage(h.sprite, h.x - (S / 2) * sc, h.y - (S / 2) * sc, S * sc, S * sc);
            const g = ctx.createRadialGradient(h.x, h.y, 0, h.x, h.y, R);
            g.addColorStop(0, `rgba(40,20,10,${(k / 0.18) * 0.45})`);
            g.addColorStop(1, 'rgba(40,20,10,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(h.x, h.y, R, 0, Math.PI * 2);
            ctx.fill();
          } else {
            drawFlaps(ctx, h, h.x, h.y, ease.outBack(clamp((k - 0.18) / 0.82, 0, 1)) * 0.98);
          }
        }
      }
      ctx.restore();

      ctx.drawImage(jarBack.cv, jar.x - jarBack.m, jar.y - jarBack.m, jarBack.cv.width / v.dpr, jarBack.cv.height / v.dpr);
      const drawPrize = (p) => {
        const img = prizeSprite(p);
        const s = rp * 2.8;
        // Grow from small to full size when first popping out of the hole, and come a little closer while in flight
        const emerge = ease.outBack(clamp(p.age / 0.14, 0, 1));
        const near = p.inJar ? 1 : 1 + 0.16 * Math.sin(Math.PI * clamp(p.age / p.flight, 0, 1));
        const sc = lerp(0.35, 1, emerge) * near;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.ang);
        ctx.scale(sc, sc);
        ctx.drawImage(img, -s / 2, -s / 2, s, s);
        ctx.restore();
      };
      for (const p of prizes) if (p.inJar) drawPrize(p);
      ctx.drawImage(jarFront.cv, jar.x - jarFront.m, jar.y - jarFront.m, jarFront.cv.width / v.dpr, jarFront.cv.height / v.dpr);
      for (const p of prizes) if (!p.inJar) drawPrize(p);

      for (const b of bits) {
        const a = 1 - b.t / b.life;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rot);
        ctx.fillStyle = css(b.col, 0, a);
        ctx.beginPath();
        ctx.moveTo(-b.s, -b.s * 0.6);
        ctx.lineTo(b.s, -b.s * 0.2);
        ctx.lineTo(-b.s * 0.2, b.s);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      for (const s of sparks) {
        const a = 1 - s.t / s.life;
        ctx.fillStyle = `rgba(255,236,170,${a})`;
        ctx.beginPath();
        const r = 2.4 * a + 0.6;
        ctx.moveTo(s.x, s.y - r * 2);
        ctx.lineTo(s.x + r * 0.5, s.y);
        ctx.lineTo(s.x, s.y + r * 2);
        ctx.lineTo(s.x - r * 0.5, s.y);
        ctx.closePath();
        ctx.fill();
      }
    };

    const stopLoop = loop((dt) => {
      time += dt;
      let anim = false;
      for (const h of holes) {
        if (h.torn && h.t < 1) {
          h.t = Math.min(1, h.t + dt / 0.28);
          anim = true;
        }
      }
      for (let i = bits.length - 1; i >= 0; i--) {
        const b = bits[i];
        b.t += dt;
        b.vy += 900 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.rot += dt * 6;
        if (b.t >= b.life) bits.splice(i, 1);
        anim = true;
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.t += dt;
        s.vy += 200 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.t >= s.life) sparks.splice(i, 1);
        anim = true;
      }
      if (shake > 0) {
        shake = Math.max(0, shake - dt / 0.18);
        anim = true;
      }
      // Two substeps make the collisions more stable
      const h2 = dt / 2;
      if (physics(h2) | physics(h2)) anim = true;
      if (finishing && !sent) {
        finishWait += dt;
        const landed = prizes.length === holes.length && prizes.every((p) => p.inJar && p.age > 0.5);
        if (landed || finishWait > 1.6) {
          sent = true;
          doneTimer = setTimeout(() => api.done(), 250);
        }
      }
      if (!anim && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      timers.forEach(clearTimeout);
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
