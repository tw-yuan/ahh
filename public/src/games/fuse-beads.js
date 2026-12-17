import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Fuse beads: a pegboard shows a faint pixel pattern. Tap or sweep across it and beads drop into the cells in the right colors.
// Once the board is full, an iron appears. Drag it over the whole board and the beads melt together, brighten, and round off at the edges.

const TOP = 76;
const BOTTOM = 24;
const LEVELS = 8; // Number of fusing stages drawn in advance

/* ---------- Patterns (one picked at random each round) ---------- */

// Original 14×14 pixel art: returns the color index of each cell (0 = background)
const N = 14;
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const outline = (mask, inner, edge) => (i, j) => {
  if (!mask(i, j)) return null;
  const out = !mask(i - 1, j) || !mask(i + 1, j) || !mask(i, j - 1) || !mask(i, j + 1);
  return out ? edge : inner;
};
const DESIGNS = [
  // Heart
  {
    pal: ['#efe6d6', '#d9545a', '#a3343d', '#f7c4c0'].map(hex),
    f(i, j) {
      const m = (a, b) => {
        const x = (a - 6.5) / 5.3;
        const y = -(b - 7.3) / 5.3;
        return (x * x + y * y - 1) ** 3 - x * x * y ** 3 <= 0;
      };
      const k = outline(m, 1, 2)(i, j);
      if (k === 1 && ((i === 3 && (j === 4 || j === 5)) || (i === 4 && j === 4))) return 3;
      return k ?? 0;
    },
  },
  // Mushroom
  {
    pal: ['#e7eef0', '#d0473f', '#f5efe2', '#6a3a2c', '#e9d6b4'].map(hex),
    f(i, j) {
      const cap = (a, b) => b <= 8 && ((a - 6.5) / 6.4) ** 2 + ((b - 8.2) / 6.9) ** 2 <= 1;
      const stem = (a, b) => b >= 8 && b <= 12 && a >= 4 && a <= 9 && !((a === 4 || a === 9) && b === 12);
      const m = (a, b) => cap(a, b) || stem(a, b);
      if (!m(i, j)) return 0;
      if (!m(i - 1, j) || !m(i + 1, j) || !m(i, j - 1) || !m(i, j + 1)) return 3;
      if (cap(i, j)) {
        for (const [x, y, r] of [[3.6, 5.6, 1.25], [9.6, 5, 1.35], [6.4, 2.8, 1.05]]) if ((i - x) ** 2 + (j - y) ** 2 <= r * r) return 2;
        return 1;
      }
      return 4;
    },
  },
  // Star
  {
    pal: ['#2f3e5c', '#f2c94c', '#d98a2b', '#fff1b8'].map(hex),
    f(i, j) {
      const pts = [];
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const r = k % 2 ? 3.3 : 6.9;
        pts.push([6.5 + Math.cos(a) * r, 7.4 + Math.sin(a) * r]);
      }
      const m = (a, b) => {
        let inside = false;
        for (let k = 0, l = pts.length - 1; k < pts.length; l = k++) {
          const [xi, yi] = pts[k];
          const [xj, yj] = pts[l];
          if (yi > b !== yj > b && a < ((xj - xi) * (b - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
      };
      const k = outline(m, 1, 2)(i, j);
      if (k === 1 && i <= 6 && j <= 7 && i + j >= 10 && i + j <= 11) return 3;
      if (k === null && (i * 7 + j * 3) % 23 === 0) return 3;
      return k ?? 0;
    },
  },
  // Cottage
  {
    pal: ['#cfe3e6', '#b9533f', '#f1e3c4', '#7a4a30', '#8fc2d8', '#6e9a58'].map(hex),
    f(i, j) {
      if (j >= 13) return 5;
      if (i >= 9 && i <= 10 && j >= 1 && j <= 3) return 3;
      if (j >= 1 && j <= 6 && Math.abs(i - 6.5) <= (j - 0.3) * 1.12) return j === 6 || Math.abs(i - 6.5) > (j - 0.3) * 1.12 - 1 ? 3 : 1;
      if (j >= 7 && j <= 12 && i >= 2 && i <= 11) {
        if (i >= 4 && i <= 5 && j >= 9) return 3;
        if (i >= 8 && i <= 10 && j >= 8 && j <= 10) return i === 9 || j === 9 ? 2 : 4;
        return i === 2 || i === 11 ? 3 : 2;
      }
      return 0;
    },
  },
  // Wave
  {
    pal: ['#f3e7cf', '#3f7fa8', '#244e73', '#f7f4ec', '#f0b34a', '#8cc0d6'].map(hex),
    f(i, j) {
      const w1 = 6.6 + 1.3 * Math.sin(i * 0.75);
      const w2 = 9.8 + 1.1 * Math.sin(i * 0.75 + 2.4);
      if (j >= w2) return Math.abs(j - w2) < 0.9 ? 5 : 2;
      if (j >= w1) return Math.abs(j - w1) < 0.9 ? 3 : 1;
      if ((i - 10) ** 2 + (j - 3) ** 2 <= 4.6) return 4;
      return 0;
    },
  },
  // Cherries
  {
    pal: ['#f1e8f0', '#d23f4f', '#8c2234', '#5e8f3e', '#f6b3b6'].map(hex),
    f(i, j) {
      const berry = (a, b) => (a - 4.3) ** 2 + (b - 9.6) ** 2 <= 7.2 || (a - 9.6) ** 2 + (b - 10.2) ** 2 <= 7.2;
      if (berry(i, j)) {
        if (!berry(i - 1, j) || !berry(i + 1, j) || !berry(i, j - 1) || !berry(i, j + 1)) return 2;
        if ((i === 3 && j === 9) || (i === 8 && j === 9)) return 4;
        return 1;
      }
      // Stem
      const s1 = Math.abs(i - (4.3 + (7 - 4.3) * (1 - (j - 2) / 5))) < 0.75 && j >= 2 && j <= 7;
      const s2 = Math.abs(i - (9.3 - (9.3 - 7) * (1 - (j - 2) / 6))) < 0.75 && j >= 2 && j <= 8;
      if (s1 || s2) return 3;
      if ((i - 9.8) ** 2 / 5 + (j - 2.4) ** 2 / 1.4 <= 1) return 3;
      return 0;
    },
  },
];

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
// A bead dropping into a cell: a short 2–4 kHz sine plus a small plastic click
function beadSound(g = 1) {
  const a = AC();
  if (!a || !voice(50)) return;
  const t = a.currentTime;
  const f = rand(2000, 4000);
  sine(a, t, f, f * 0.94, 0.09 * g, 0.0008, 0.024);
  noise(a, t, 'bandpass', rand(4500, 6500), 3, 0.2 * g, 0.0003, 0.003);
  noise(a, t + 0.001, 'bandpass', 1700, 2, 0.06 * g, 0.0005, 0.006);
}
function sizzle(n) {
  const a = AC();
  if (!a || !voice(40)) return;
  const t = a.currentTime;
  for (let i = 0; i < n; i++) noise(a, t + Math.random() * 0.03, 'bandpass', rand(3000, 7500), 3, rand(0.02, 0.07), 0.0003, rand(0.0015, 0.004));
}
function ironLand() {
  const a = AC();
  if (!a) return;
  const t = a.currentTime;
  sine(a, t, 110, 70, 0.4, 0.003, 0.12);
  noise(a, t, 'lowpass', 900, 0.7, 0.25, 0.001, 0.04);
  noise(a, t, 'bandpass', 2600, 3, 0.08, 0.0005, 0.01);
}
// Low hum of the iron: always on, a bit louder while pressed on the board
function makeHum() {
  const a = AC();
  if (!a) return null;
  const g = a.createGain();
  g.gain.value = 0;
  const lp = a.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.connect(g).connect(audioOut());
  const o1 = a.createOscillator();
  o1.frequency.value = 100;
  const o2 = a.createOscillator();
  o2.type = 'triangle';
  o2.frequency.value = 150;
  const g2 = a.createGain();
  g2.gain.value = 0.35;
  o1.connect(lp);
  o2.connect(g2).connect(lp);
  o1.start();
  o2.start();
  return {
    set(v) {
      g.gain.setTargetAtTime(v, a.currentTime, 0.08);
    },
    stop() {
      g.gain.setTargetAtTime(0, a.currentTime, 0.05);
      setTimeout(() => {
        try {
          o1.stop();
          o2.stop();
        } catch {}
        g.disconnect();
      }, 300);
    },
  };
}

export default {
  id: 'fuse-beads',
  label: 'Fuse beads',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="11" r="2.6"/><circle cx="17" cy="11" r="2.6"/><circle cx="31" cy="11" r="2.6"/><circle cx="38" cy="11" r="2.6"/><circle cx="10" cy="18" r="2.6"/><circle cx="17" cy="18" r="2.6"/><circle cx="24" cy="18" r="2.6"/><circle cx="31" cy="18" r="2.6"/><circle cx="38" cy="18" r="2.6"/><circle cx="10" cy="25" r="2.6"/><circle cx="17" cy="25" r="2.6"/><circle cx="24" cy="25" r="2.6"/><circle cx="31" cy="25" r="2.6"/><circle cx="38" cy="25" r="2.6"/><circle cx="17" cy="32" r="2.6" opacity=".45"/><circle cx="24" cy="32" r="2.6" opacity=".45"/><circle cx="31" cy="32" r="2.6" opacity=".45"/><circle cx="24" cy="39" r="2.6" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const design = DESIGNS[Math.floor(rand(0, DESIGNS.length))];
    const pal = design.pal;
    const cells = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) cells.push({ i, j, k: design.f(i, j), on: false, at: 0, sounded: false, fuse: 0, warm: 0, bump: 0, x: 0, y: 0 });

    let c = 24;
    let IW = 80;
    let IL = 130;
    let boardA = { x: 0, y: 0 };
    let boardB = { x: 0, y: 0 };
    let board = { x: 0, y: 0, s: 0 };
    let park = { x: 0, y: 0 };
    let ep = 0;
    let boardImg = null;
    let sprites = [];
    let phase = 'beads'; // beads → wait → iron → finish
    let filled = 0;
    let lastDrop = 0;
    let time = 0;
    let lastBeadSound = 0;
    let dirty = true;
    let removeHint = null;
    let doneTimer = 0;
    let sheen = -1;
    let hum = null;
    let hiss = null;
    let lastP = null;
    const loose = [];
    const steam = [];
    const iron = { x: 0, y: 0, tx: 0, ty: 0, show: 0, held: false, lift: 1, off: [0, 0], vx: 0, vy: 0, spd: 0, landed: false };

    const area = () => {
      const b = BOTTOM + safeInsets().bottom;
      return { x: 16, y: TOP + 6, w: v.w - 32, h: v.h - TOP - 6 - b };
    };

    const off = (w, h) => {
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(w * v.dpr);
      cv.height = Math.ceil(h * v.dpr);
      const g = cv.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return { cv, g };
    };

    /* ---------- Layout ---------- */

    const M = N + 1.2;
    const layout = () => {
      const a = area();
      const vert = a.h / a.w > 1;
      c = vert ? Math.min((a.w * 0.96) / M, a.h / (M + 6.2)) : Math.min(a.h / M, a.w / (M + 5));
      c = Math.min(c, 36);
      const B = M * c;
      IW = c * 3.4;
      IL = c * 5.4;
      boardA = { x: a.x + (a.w - B) / 2, y: a.y + (a.h - B) / 2 };
      if (vert) {
        const top = a.y + (a.h - (B + c * 0.6 + IL)) / 2;
        boardB = { x: boardA.x, y: top };
        park = { x: boardA.x + B / 2, y: top + B + c * 0.6 + IL / 2 };
      } else {
        const left = a.x + (a.w - (B + c * 1.0 + IW)) / 2;
        boardB = { x: left, y: boardA.y };
        park = { x: left + B + c * 1.0 + IW / 2, y: boardA.y + B / 2 };
      }
      board.s = B;
      place();
      renderBoard();
      renderSprites();
      if (phase !== 'beads' && !iron.held) {
        iron.x = iron.tx = park.x;
        iron.y = iron.ty = park.y;
      }
      dirty = true;
      if (removeHint) showHint();
    };

    const place = () => {
      const k = ease.inOutSine(ep);
      board.x = lerp(boardA.x, boardB.x, k);
      board.y = lerp(boardA.y, boardB.y, k);
      for (const cl of cells) {
        cl.x = board.x + c * 0.6 + (cl.i + 0.5) * c;
        cl.y = board.y + c * 0.6 + (cl.j + 0.5) * c;
      }
    };

    // Pegboard: matte plastic, rows of small pegs, a faint pattern printed underneath
    const renderBoard = () => {
      const B = board.s;
      const m = 30;
      const { cv, g } = off(B + m * 2, B + m * 2);
      g.translate(m, m);
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 24 * v.dpr;
      g.shadowOffsetY = 10 * v.dpr;
      g.beginPath();
      g.roundRect(0, 0, B, B, c * 0.5);
      g.fillStyle = '#c9c4ba';
      g.fill();
      g.restore();
      const bg = g.createLinearGradient(0, 0, B, B);
      bg.addColorStop(0, '#dcd8cf');
      bg.addColorStop(1, '#c4beb2');
      g.beginPath();
      g.roundRect(0, 0, B, B, c * 0.5);
      g.fillStyle = bg;
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.55)';
      g.lineWidth = 1.2;
      g.beginPath();
      g.roundRect(0.8, 0.8, B - 1.6, B - 1.6, c * 0.5);
      g.stroke();
      for (const cl of cells) {
        const x = c * 0.6 + (cl.i + 0.5) * c;
        const y = c * 0.6 + (cl.j + 0.5) * c;
        g.beginPath();
        g.roundRect(x - c * 0.47, y - c * 0.47, c * 0.94, c * 0.94, c * 0.22);
        g.fillStyle = css(pal[cl.k], 0.15, 0.42);
        g.fill();
        // Small pegs
        g.beginPath();
        g.arc(x + c * 0.03, y + c * 0.05, c * 0.13, 0, Math.PI * 2);
        g.fillStyle = 'rgba(60,50,40,0.25)';
        g.fill();
        g.beginPath();
        g.arc(x, y, c * 0.13, 0, Math.PI * 2);
        g.fillStyle = '#e9e5dd';
        g.fill();
        g.beginPath();
        g.arc(x - c * 0.04, y - c * 0.04, c * 0.05, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,255,255,0.8)';
        g.fill();
      }
      boardImg = { cv, m };
    };

    // Beads for each color × each fusing stage
    const renderSprites = () => {
      const S = c * 1.3;
      sprites = pal.map((col) =>
        Array.from({ length: LEVELS }, (_, L) => {
          const f = L / (LEVELS - 1);
          const { cv, g } = off(S, S);
          g.translate(S / 2, S / 2);
          const cl = col.map((x) => clamp(x * (1 + 0.04 * f) + 14 * f, 0, 255));
          const side = lerp(c * 0.88, c * 1.045, f);
          const rad = lerp(c * 0.44, c * 0.2, f);
          if (f < 1) {
            g.beginPath();
            g.roundRect(-side / 2 + c * 0.03, -side / 2 + c * 0.07, side, side, rad);
            g.fillStyle = `rgba(30,20,10,${0.3 * (1 - f)})`;
            g.fill();
          }
          g.beginPath();
          g.roundRect(-side / 2, -side / 2, side, side, rad);
          const gr = g.createRadialGradient(-c * 0.18, -c * 0.22, c * 0.04, 0, 0, side * 0.62);
          gr.addColorStop(0, css(cl, lerp(0.34, 0.16, f)));
          gr.addColorStop(0.6, css(cl, 0));
          gr.addColorStop(1, css(cl, lerp(-0.3, -0.1, f)));
          g.fillStyle = gr;
          g.fill();
          // Center hole: the peg shows through before melting; once melted, the hole nearly closes
          const hr = lerp(c * 0.17, c * 0.04, f);
          g.beginPath();
          g.arc(0, 0, hr, 0, Math.PI * 2);
          g.fillStyle = css(cl, -0.5);
          g.fill();
          if (f < 0.6) {
            g.beginPath();
            g.arc(c * 0.015, c * 0.025, hr * 0.62, 0, Math.PI * 2);
            g.fillStyle = `rgba(233,229,221,${1 - f / 0.6})`;
            g.fill();
          }
          // Sheen: a ring highlight before melting, a smooth streak of light once melted
          if (f < 0.5) {
            g.beginPath();
            g.arc(0, 0, c * 0.31, Math.PI * 1.05, Math.PI * 1.55);
            g.strokeStyle = `rgba(255,255,255,${0.55 * (1 - f * 2)})`;
            g.lineWidth = c * 0.07;
            g.lineCap = 'round';
            g.stroke();
          }
          if (f > 0.3) {
            const sh = g.createLinearGradient(-side / 2, -side / 2, side / 2, side / 2);
            sh.addColorStop(0, `rgba(255,255,255,${0.22 * f})`);
            sh.addColorStop(0.45, 'rgba(255,255,255,0)');
            g.beginPath();
            g.roundRect(-side / 2, -side / 2, side, side, rad);
            g.fillStyle = sh;
            g.fill();
          }
          return cv;
        }),
      );
    };

    const showHint = () => {
      removeHint?.();
      const B = board.s;
      if (phase === 'beads') {
        removeHint = api.hint({ x: board.x + c * 2.5, y: board.y + B * 0.42, toX: board.x + B - c * 2.5, toY: board.y + B * 0.42 });
      } else if (phase === 'iron') {
        removeHint = api.hint({ x: park.x, y: park.y, toX: board.x + B / 2, toY: board.y + B / 2, delay: 0.8 });
      }
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Placing beads ---------- */

    const brushAt = (x, y, t0) => {
      const rr = c * 1.08;
      const i0 = Math.floor((x - board.x - c * 0.6) / c);
      const j0 = Math.floor((y - board.y - c * 0.6) / c);
      let got = 0;
      for (let j = j0 - 2; j <= j0 + 2; j++) {
        for (let i = i0 - 2; i <= i0 + 2; i++) {
          if (i < 0 || j < 0 || i >= N || j >= N) continue;
          const cl = cells[j * N + i];
          const d = Math.hypot(cl.x - x, cl.y - y);
          if (d > rr) continue;
          if (!cl.on) {
            cl.on = true;
            cl.at = t0 + (d / rr) * 0.05 + rand(0, 0.035);
            lastDrop = Math.max(lastDrop, cl.at);
            filled++;
            got++;
          }
        }
      }
      return got;
    };

    const inBoard = (p) => p.x >= board.x && p.y >= board.y && p.x <= board.x + board.s && p.y <= board.y + board.s;

    // Random taps outside the board scatter a few beads that roll across the table
    const scatter = (p) => {
      if (reducedMotion) return;
      for (let n = 0; n < 4; n++) {
        const a = rand(0, Math.PI * 2);
        const s = rand(60, 180);
        loose.push({ x: p.x, y: p.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: rand(0.6, 1), k: Math.floor(rand(1, pal.length)), z: 0, vz: rand(120, 220) });
      }
      for (let n = 0; n < 3; n++) setTimeout(() => beadSound(0.7), n * 45);
    };

    const sweep = (p) => {
      if (!lastP) {
        brushAt(p.x, p.y, time);
      } else {
        const d = Math.hypot(p.x - lastP.x, p.y - lastP.y);
        const steps = Math.max(1, Math.ceil(d / (c * 0.4)));
        for (let s = 1; s <= steps; s++) brushAt(lerp(lastP.x, p.x, s / steps), lerp(lastP.y, p.y, s / steps), time + (s / steps) * 0.02);
      }
      lastP = p;
      dirty = true;
    };

    /* ---------- Iron ---------- */

    const showIron = () => {
      phase = 'iron';
      iron.x = iron.tx = park.x + (board.s > 0 ? v.w : 0);
      iron.y = iron.ty = park.y;
      api.sfx.swish({ dur: 0.35, gain: 0.35, from: 600, to: 1600 });
      hum = makeHum();
      hum?.set(0.03);
      hiss = api.sfx.hiss({ type: 'bandpass', freq: 5200, q: 0.5 });
      showHint();
    };

    const footprint = (cl) => {
      const dx = cl.x - iron.x;
      const dy = cl.y - iron.y;
      if (Math.abs(dx) > IW * 0.48 || dy > IL * 0.47 || dy < -IL * 0.5) return false;
      // Pointed front end
      if (dy < -IL * 0.05) return Math.abs(dx) <= IW * 0.48 * (1 - ((-dy - IL * 0.05) / (IL * 0.45)) ** 2);
      return true;
    };

    const ironHit = (p) => Math.abs(p.x - iron.x) < IW * 0.6 && Math.abs(p.y - iron.y) < IL * 0.55;

    const finish = () => {
      phase = 'finish';
      for (const cl of cells) if (cl.fuse < 1) cl.warm = 1;
      iron.held = false;
      iron.tx = park.x;
      iron.ty = park.y;
      hum?.set(0.02);
      hiss?.set(0);
      sheen = 0;
      api.haptic([10, 40, 10]);
      doneTimer = setTimeout(() => {
        hum?.stop();
        hum = null;
        api.done();
      }, 520);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (phase === 'beads') {
          if (inBoard(p)) {
            lastP = null;
            sweep(p);
          } else scatter(p);
        } else if (phase === 'wait') {
          if (inBoard(p)) bump(p);
        } else if (phase === 'iron') {
          iron.held = true;
          iron.off = ironHit(p) ? [iron.x - p.x, iron.y - p.y] : [0, 0];
          iron.tx = p.x + iron.off[0];
          iron.ty = p.y + iron.off[1];
          iron.landed = false;
        }
        dirty = true;
      },
      move(p, held) {
        if (!held) return;
        if (phase === 'beads') {
          if (inBoard(p)) sweep(p);
          else lastP = null;
        } else if (phase === 'iron' && iron.held) {
          iron.tx = p.x + iron.off[0];
          iron.ty = p.y + iron.off[1];
        }
      },
      up() {
        lastP = null;
        if (iron.held) {
          iron.held = false;
          hiss?.set(0);
          hum?.set(0.03);
        }
      },
    });

    // Tapping after all beads are placed makes them bounce
    const bump = (p) => {
      for (const cl of cells) if (Math.hypot(cl.x - p.x, cl.y - p.y) < c * 1.1) cl.bump = 1;
      beadSound(0.8);
    };

    /* ---------- Drawing ---------- */

    const ironPath = (w, l) => {
      const r = w * 0.18;
      ctx.beginPath();
      ctx.moveTo(-w / 2 + r, l / 2);
      ctx.lineTo(w / 2 - r, l / 2);
      ctx.quadraticCurveTo(w / 2, l / 2, w / 2, l / 2 - r);
      ctx.lineTo(w / 2, -l * 0.02);
      ctx.bezierCurveTo(w / 2, -l * 0.3, w * 0.16, -l * 0.48, 0, -l / 2);
      ctx.bezierCurveTo(-w * 0.16, -l * 0.48, -w / 2, -l * 0.3, -w / 2, -l * 0.02);
      ctx.lineTo(-w / 2, l / 2 - r);
      ctx.quadraticCurveTo(-w / 2, l / 2, -w / 2 + r, l / 2);
      ctx.closePath();
    };

    const drawIron = () => {
      const lift = iron.lift;
      const tilt = reducedMotion ? 0 : clamp(iron.vx / 3000, -0.12, 0.12);
      // Power cord: trails from the back of the iron off the screen
      ctx.beginPath();
      ctx.moveTo(iron.x, iron.y + IL * 0.5);
      ctx.bezierCurveTo(iron.x, iron.y + IL * 1.1, park.x + IW * 1.2, v.h + 40, v.w + 60, v.h + 60);
      ctx.strokeStyle = '#4a443c';
      ctx.lineWidth = c * 0.22;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = c * 0.06;
      ctx.stroke();

      // Shadow: farther away and more diffuse when lifted
      ctx.save();
      ctx.translate(iron.x + c * (0.2 + lift * 0.5) - 10000, iron.y + c * (0.3 + lift * 0.7));
      ironPath(IW, IL);
      ctx.shadowColor = `rgba(0,0,0,${0.5 - lift * 0.18})`;
      ctx.shadowBlur = (4 + lift * 14) * v.dpr;
      ctx.shadowOffsetX = 10000 * v.dpr;
      ctx.fillStyle = '#000';
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(iron.x, iron.y);
      ctx.rotate(tilt);
      const sc = 1 + lift * 0.04;
      ctx.scale(sc, sc);
      // Metal edge of the soleplate
      ironPath(IW, IL);
      const mt = ctx.createLinearGradient(-IW / 2, 0, IW / 2, 0);
      mt.addColorStop(0, '#9a9a96');
      mt.addColorStop(0.5, '#e2e1dc');
      mt.addColorStop(1, '#8c8b86');
      ctx.fillStyle = mt;
      ctx.fill();
      // Body
      ctx.save();
      ctx.translate(0, -IL * 0.01);
      ctx.scale(0.9, 0.92);
      ironPath(IW, IL);
      const bd = ctx.createLinearGradient(-IW / 2, -IL / 2, IW / 2, IL / 2);
      bd.addColorStop(0, '#f1ebdf');
      bd.addColorStop(0.6, '#ddd3c2');
      bd.addColorStop(1, '#bfb4a2');
      ctx.fillStyle = bd;
      ctx.fill();
      // The back half is a sage-green water tank shell
      ctx.clip();
      const tk = ctx.createLinearGradient(0, IL * 0.04, 0, IL / 2);
      tk.addColorStop(0, 'rgba(160,190,150,0.0)');
      tk.addColorStop(0.08, 'rgba(160,190,150,0.75)');
      tk.addColorStop(1, 'rgba(120,150,112,0.85)');
      ctx.fillStyle = tk;
      ctx.fillRect(-IW, IL * 0.04, IW * 2, IL);
      ctx.restore();
      // Gap under the handle, and the handle
      ctx.beginPath();
      ctx.roundRect(-IW * 0.15, -IL * 0.2, IW * 0.3, IL * 0.5, IW * 0.15);
      ctx.fillStyle = 'rgba(40,30,20,0.45)';
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-IW * 0.13, -IL * 0.24, IW * 0.26, IL * 0.56, IW * 0.13);
      const hd = ctx.createLinearGradient(-IW * 0.13, 0, IW * 0.13, 0);
      hd.addColorStop(0, '#f6f1e6');
      hd.addColorStop(0.5, '#e3d9c7');
      hd.addColorStop(1, '#b9ae9b');
      ctx.fillStyle = hd;
      ctx.fill();
      // Temperature dial
      ctx.beginPath();
      ctx.arc(0, -IL * 0.3, IW * 0.11, 0, Math.PI * 2);
      ctx.fillStyle = '#8fae86';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -IL * 0.3);
      ctx.lineTo(0, -IL * 0.3 - IW * 0.09);
      ctx.stroke();
      // Heating indicator light
      ctx.beginPath();
      ctx.arc(0, IL * 0.4, IW * 0.045, 0, Math.PI * 2);
      ctx.fillStyle = '#f2a65a';
      ctx.shadowColor = 'rgba(242,166,90,0.9)';
      ctx.shadowBlur = 8 * v.dpr;
      ctx.fill();
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      const bi = boardImg;
      ctx.drawImage(bi.cv, board.x - bi.m, board.y - bi.m, bi.cv.width / v.dpr, bi.cv.height / v.dpr);
      const S = c * 1.3;
      for (const cl of cells) {
        if (!cl.on || time < cl.at) continue;
        const p = clamp((time - cl.at) / 0.13, 0, 1);
        const L = Math.round(clamp(cl.fuse, 0, 1) * (LEVELS - 1));
        let sc = p < 1 ? lerp(1.7, 1, ease.outBack(p)) : 1;
        if (cl.bump > 0) sc *= 1 + 0.12 * Math.sin(cl.bump * Math.PI);
        ctx.globalAlpha = clamp(p * 3, 0, 1);
        ctx.drawImage(sprites[cl.k][L], cl.x - (S / 2) * sc, cl.y - (S / 2) * sc, S * sc, S * sc);
      }
      ctx.globalAlpha = 1;
      // Freshly ironed spots keep a slight warm glow
      for (const cl of cells) {
        if (cl.warm <= 0.02) continue;
        ctx.fillStyle = `rgba(255,196,130,${(cl.warm * 0.22).toFixed(3)})`;
        ctx.fillRect(cl.x - c / 2, cl.y - c / 2, c, c);
      }
      if (sheen >= 0 && sheen <= 1 && !reducedMotion) {
        const B = board.s;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(board.x, board.y, B, B, c * 0.5);
        ctx.clip();
        const x = lerp(-B * 0.5, B * 1.5, ease.inOutSine(sheen));
        const g = ctx.createLinearGradient(board.x + x - B * 0.3, board.y, board.x + x + B * 0.3, board.y + B);
        g.addColorStop(0, 'rgba(255,250,236,0)');
        g.addColorStop(0.5, 'rgba(255,250,236,0.28)');
        g.addColorStop(1, 'rgba(255,250,236,0)');
        ctx.fillStyle = g;
        ctx.fillRect(board.x, board.y, B, B);
        ctx.restore();
      }
      for (const b of loose) {
        const a = 1 - b.t / b.life;
        const s = c * 0.9 * (1 + b.z / 200);
        ctx.globalAlpha = a;
        ctx.drawImage(sprites[b.k][0], b.x - s * 0.72, b.y - b.z * 0.3 - s * 0.72, s * 1.44, s * 1.44);
      }
      ctx.globalAlpha = 1;
      if (phase !== 'beads' && phase !== 'wait') drawIron();
      for (const s of steam) {
        const a = (1 - s.t / s.life) * 0.22;
        const r = s.r * (1 + s.t * 1.8);
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
        g.addColorStop(0, `rgba(245,242,236,${a.toFixed(3)})`);
        g.addColorStop(1, 'rgba(245,242,236,0)');
        ctx.fillStyle = g;
        ctx.fillRect(s.x - r, s.y - r, r * 2, r * 2);
      }
    };

    const stopLoop = loop((dt) => {
      time += dt;
      let anim = false;
      // Falling beads
      for (const cl of cells) {
        if (!cl.on) continue;
        if (time >= cl.at && !cl.sounded) {
          cl.sounded = true;
          if (time - lastBeadSound > 0.012) {
            lastBeadSound = time;
            beadSound(rand(0.6, 1));
            api.haptic(3);
          }
        }
        if (time < cl.at + 0.14) anim = true;
        if (cl.bump > 0) {
          cl.bump = Math.max(0, cl.bump - dt / 0.18);
          anim = true;
        }
        if (cl.warm > 0) {
          cl.warm = Math.max(0, cl.warm - dt / 0.9);
          anim = true;
        }
      }
      if (phase === 'beads' && filled === cells.length) {
        phase = 'wait';
        lastP = null;
      }
      if (phase === 'wait' && time > lastDrop + 0.45) showIron();
      for (let n = loose.length - 1; n >= 0; n--) {
        const b = loose[n];
        b.t += dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.vx *= 0.97;
        b.vy *= 0.97;
        b.vz -= 900 * dt;
        b.z += b.vz * dt;
        if (b.z < 0) {
          b.z = 0;
          b.vz = -b.vz * 0.4;
        }
        if (b.t >= b.life) loose.splice(n, 1);
        anim = true;
      }

      if (phase === 'iron' || phase === 'finish') {
        // Iron entrance and following the pointer
        if (iron.show < 1) {
          iron.show = Math.min(1, iron.show + dt / 0.5);
          iron.tx = park.x;
          iron.ty = park.y;
        }
        const f = 1 - Math.exp(-dt * (iron.held ? 28 : 9));
        const nx = lerp(iron.x, iron.tx, f);
        const ny = lerp(iron.y, iron.ty, f);
        iron.vx = lerp(iron.vx, (nx - iron.x) / Math.max(dt, 0.001), 0.3);
        iron.vy = lerp(iron.vy, (ny - iron.y) / Math.max(dt, 0.001), 0.3);
        iron.x = nx;
        iron.y = ny;
        iron.spd = Math.hypot(iron.vx, iron.vy);
        const want = iron.held ? 0 : 1;
        iron.lift = lerp(iron.lift, want, 1 - Math.exp(-dt * 18));
        if (iron.show >= 1 && !iron.landed && iron.lift < 0.2 && phase === 'iron') {
          iron.landed = true;
          ironLand();
          api.sfx.swish({ dur: 0.45, gain: 0.4, from: 3000, to: 6500 });
          api.haptic(10);
          if (!reducedMotion) for (let n = 0; n < 8; n++) steam.push({ x: iron.x + rand(-IW, IW) * 0.6, y: iron.y + rand(-IL, IL) * 0.4, vx: rand(-40, 40), vy: rand(-60, -20), r: c * rand(0.6, 1.1), t: 0, life: rand(0.6, 1.1) });
        }
        if (Math.abs(iron.x - iron.tx) + Math.abs(iron.y - iron.ty) > 0.3 || Math.abs(iron.lift - want) > 0.01 || iron.show < 1) anim = true;

        // Heating: beads under the iron slowly fuse while it is pressed down
        if (phase === 'iron' && iron.held && iron.lift < 0.35) {
          let melting = 0;
          let done = 0;
          for (const cl of cells) {
            if (footprint(cl)) {
              if (cl.fuse < 1) {
                cl.fuse = Math.min(1, cl.fuse + dt / 0.32);
                melting++;
              }
              cl.warm = 1;
            }
            if (cl.fuse >= 1) done++;
          }
          if (melting && Math.random() < 0.25 + melting * 0.03) sizzle(1 + Math.min(4, melting >> 2));
          hiss?.set(0.16 + clamp(iron.spd / 900, 0, 1) * 0.5 + (melting ? 0.1 : 0), 4200 + clamp(iron.spd / 900, 0, 1) * 2000);
          hum?.set(0.085);
          if (melting) api.haptic(2);
          if (!reducedMotion && Math.random() < 0.3 + clamp(iron.spd / 1200, 0, 0.5)) {
            const sx = Math.random() < 0.5 ? -1 : 1;
            steam.push({ x: iron.x + sx * IW * 0.5, y: iron.y + rand(-IL * 0.3, IL * 0.4), vx: sx * rand(20, 60), vy: rand(-50, -10), r: c * rand(0.5, 0.9), t: 0, life: rand(0.5, 0.9) });
          }
          anim = true;
          if (done >= cells.length * 0.88) finish();
        }
      }
      if (phase === 'finish') {
        // Fuse the remaining un-ironed beads all at once
        for (const cl of cells) {
          if (cl.fuse < 1) {
            cl.fuse = Math.min(1, cl.fuse + dt / 0.35);
            anim = true;
          }
        }
        if (sheen <= 1) {
          sheen += dt / 0.6;
          anim = true;
        }
      }
      for (let n = steam.length - 1; n >= 0; n--) {
        const s = steam[n];
        s.t += dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        if (s.t >= s.life) steam.splice(n, 1);
        anim = true;
      }
      if (steam.length > 40) steam.splice(0, steam.length - 40);
      if (phase !== 'beads' && phase !== 'wait' && ep < 1) {
        ep = Math.min(1, ep + dt / 0.45);
        place();
        anim = true;
      }
      if (!anim && !dirty) return;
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
      hum?.stop();
      v.destroy();
    };
  },
};
