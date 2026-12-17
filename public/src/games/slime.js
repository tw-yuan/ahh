import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Crunchy slime: a translucent, glossy blob of slime with foam beads inside.
// Poke, press, and pull it (drag to stretch out long strands; they shrink back on release). Poking a surface bubble makes a "pop", and kneading makes the beads crackle.
// Once every bubble has popped, or after about 25 seconds of kneading, the slime gathers itself into a ball and gets a sprinkle of glitter.
// How it works: particles + sticky bonds that can stretch and break (they lengthen when pulled and slowly shrink back). The image is a low-res height field, with gloss computed from its normals.

const TOP = 76;
const TAU = Math.PI * 2;
const KNEAD_GOAL = 25;

const COLORS = [
  [104, 202, 170], // mint
  [240, 150, 122], // peach
  [238, 196, 84], // butter yellow
  [112, 176, 216], // misty blue
];
const BEADS = ['#fbf7ef', '#f7d9c4', '#f6e7b0', '#d7e8cf', '#fbf7ef'];

/* ---------- Sound ---------- */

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
  // Beads pressing together: a very short noise burst into a resonator (1–4kHz)
  const grain = (f, r, te) => mk(0.025, (d, n) => {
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
  // Bubble pop: a short upward-sliding sine + a little click
  const pop = (f0) => mk(0.11, (d, n) => {
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      ph += (TAU * f0 * (1 + 6 * t)) / sr;
      const click = i < sr * 0.0015 ? (Math.random() * 2 - 1) * (1 - i / (sr * 0.0015)) * 0.8 : 0;
      d[i] = Math.sin(ph) * Math.min(1, t / 0.002) * Math.exp(-t / 0.035) + click;
    }
  });
  // Small ding as the glitter falls
  const tink = (f) => mk(0.35, (d, n) => {
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      d[i] = (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * f * 2.76 * t) * Math.exp(-t / 0.03)) * Math.exp(-t / 0.09);
    }
  });
  const logR = (a0, b0) => Math.exp(lerp(Math.log(a0), Math.log(b0), Math.random()));
  bank = {
    sr,
    grains: Array.from({ length: 18 }, () => grain(logR(1000, 4000), rand(0.88, 0.97), rand(0.0008, 0.0025))),
    pops: Array.from({ length: 6 }, () => pop(logR(900, 2200))),
    tinks: Array.from({ length: 5 }, (_, i) => tink(2600 * 2 ** ([0, 2, 4, 7, 9][i] / 12))),
  };
  return bank;
}

function play(buf, gain, rate = 1, when = 0) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const now = a.currentTime;
  while (ends.length && ends[0] < now) ends.shift();
  if (ends.length >= 14) return;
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

const pick = (list) => list[(Math.random() * list.length) | 0];

export default {
  id: 'slime',
  label: 'Crunchy slime',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 33c-3-6 2-15 10-16 4-6 13-6 16 1 6 1 8 9 4 14-3 5-9 6-14 5-6 2-13 1-16-4z"/><circle cx="20" cy="28" r="2" opacity=".55"/><circle cx="29" cy="24" r="1.5" opacity=".55"/><circle cx="30" cy="32" r="2.5" opacity=".55"/><path d="M38 14c2-3 4-4 6-4" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    v.canvas.style.background = 'radial-gradient(75% 55% at 50% 56%, rgba(255,226,180,0.07), rgba(0,0,0,0) 70%)';
    const base = pick(COLORS);

    // Low-res slime layer
    const low = document.createElement('canvas');
    const lctx = low.getContext('2d');
    let img = null;
    let F = new Float32Array(0);

    let Rs = 100; // slime radius
    let s = 16; // particle spacing
    let cx = 0;
    let cy = 0;
    let cs = 3; // field cell size
    let tray = null;
    let beadSpr = [];
    let bubbleSpr = null;

    const P = []; // particles {x,y,ox,oy,vx,vy,rx,ry,nb}
    let bonds = []; // [i, j, L]
    const beads = [];
    const bubbles = [];
    const pops = [];
    const glitter = [];

    let finger = null; // {x, y, id, stuck:[[i,ox,oy]], vx, vy}
    let removeHint = null;
    let kneadT = 0;
    let phase = 'play'; // play → gather → sparkle
    let phaseT = 0;
    let doneTimer = 0;
    let hiss = null;
    let frame = 0;
    let grainAcc = 0;
    let lastPop = 0;

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      const bottom = 26 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const oldR = Rs;
      const ocx = cx;
      const ocy = cy;
      Rs = clamp(Math.min(aw * 0.33, ah * 0.34), 70, 190);
      s = Rs * 0.15;
      cs = clamp(Rs / 58, 2, 3.2);
      cx = v.w / 2;
      cy = TOP + ah / 2;
      if (P.length) {
        const k = Rs / oldR;
        for (const p of P) {
          p.x = cx + (p.x - ocx) * k;
          p.y = cy + (p.y - ocy) * k;
          p.ox = p.x;
          p.oy = p.y;
          p.rx *= k;
          p.ry *= k;
        }
        for (const b of bonds) b[2] *= k;
        for (const b of beads) { b.dx *= k; b.dy *= k; b.r *= k; }
        for (const b of bubbles) { b.dx *= k; b.dy *= k; b.r *= k; }
        for (const g of glitter) { g.dx *= k; g.dy *= k; }
      }
      buildTray();
      buildSprites();
      if (removeHint) showHint();
    };

    const buildTray = () => {
      const R = Rs * 1.62;
      const pad = 30;
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil((R + pad) * 2 * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, (R + pad) * v.dpr, (R + pad) * v.dpr);
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 22 * v.dpr;
      g.shadowOffsetY = 10 * v.dpr;
      g.beginPath();
      g.arc(0, 0, R, 0, TAU);
      g.fillStyle = '#cfc6b6';
      g.fill();
      g.restore();
      const rim = g.createLinearGradient(-R, -R, R, R);
      rim.addColorStop(0, '#ece5d8');
      rim.addColorStop(0.5, '#cbc1af');
      rim.addColorStop(1, '#a99e8b');
      g.beginPath();
      g.arc(0, 0, R, 0, TAU);
      g.fillStyle = rim;
      g.fill();
      const fl = g.createRadialGradient(-R * 0.2, -R * 0.25, 0, 0, 0, R * 0.86);
      fl.addColorStop(0, '#e7e0d3');
      fl.addColorStop(0.8, '#d3cab9');
      fl.addColorStop(1, '#b9ae9b');
      g.beginPath();
      g.arc(0, 0, R * 0.86, 0, TAU);
      g.fillStyle = fl;
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.4)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(0, 0, R * 0.86 + 1, Math.PI * 0.15, Math.PI * 1.05);
      g.stroke();
      g.strokeStyle = 'rgba(80,66,48,0.25)';
      g.beginPath();
      g.arc(0, 0, R * 0.86 - 1, Math.PI * 1.15, Math.PI * 2.05);
      g.stroke();
      tray = { c, R: R + pad };
    };

    const buildSprites = () => {
      const sz = Math.ceil(s * 0.5);
      beadSpr = BEADS.map((col) => {
        const c = document.createElement('canvas');
        c.width = c.height = Math.ceil(sz * 2 * v.dpr);
        const g = c.getContext('2d');
        g.scale(v.dpr, v.dpr);
        const gr = g.createRadialGradient(sz * 0.7, sz * 0.65, sz * 0.1, sz, sz, sz);
        gr.addColorStop(0, '#ffffff');
        gr.addColorStop(0.5, col);
        gr.addColorStop(1, 'rgba(150,140,125,0.95)');
        g.beginPath();
        g.arc(sz, sz, sz * 0.96, 0, TAU);
        g.fillStyle = gr;
        g.fill();
        return c;
      });
      const br = 24;
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(br * 2 * v.dpr);
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      const gr = g.createRadialGradient(br, br, br * 0.55, br, br, br);
      gr.addColorStop(0, 'rgba(255,255,255,0.05)');
      gr.addColorStop(0.8, 'rgba(255,255,255,0.22)');
      gr.addColorStop(1, 'rgba(255,255,255,0.0)');
      g.beginPath();
      g.arc(br, br, br - 1, 0, TAU);
      g.fillStyle = gr;
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.75)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(br, br, br - 3, 0, TAU);
      g.stroke();
      g.strokeStyle = 'rgba(40,50,46,0.25)';
      g.lineWidth = 1;
      g.beginPath();
      g.arc(br + 0.8, br + 1.2, br - 3.5, Math.PI * 0.1, Math.PI * 0.9);
      g.stroke();
      g.beginPath();
      g.ellipse(br * 0.68, br * 0.62, br * 0.24, br * 0.12, -0.7, 0, TAU);
      g.fillStyle = 'rgba(255,255,255,0.95)';
      g.fill();
      g.beginPath();
      g.arc(br * 1.35, br * 1.38, br * 0.07, 0, TAU);
      g.fill();
      bubbleSpr = { c, r: br };
    };

    // Starting blob: a hex-packed disc with a slightly wavy edge
    const init = () => {
      const pts = [];
      const rows = Math.ceil(Rs / (s * 0.866)) + 1;
      for (let r = -rows; r <= rows; r++) {
        for (let c = -rows; c <= rows; c++) {
          const x = (c + (r & 1) * 0.5) * s;
          const y = r * s * 0.866;
          const a = Math.atan2(y, x);
          const lim = Rs * (1 + 0.06 * Math.sin(3 * a + 1) + 0.04 * Math.sin(5 * a));
          if (Math.hypot(x, y) <= lim) pts.push([x + rand(-0.1, 0.1) * s, y + rand(-0.1, 0.1) * s]);
        }
      }
      for (const [x, y] of pts) P.push({ x: cx + x, y: cy + y, ox: cx + x, oy: cy + y, vx: 0, vy: 0, rx: x, ry: y, nb: 0 });
      rebond(1.25);
      for (let i = 0; i < Math.round(P.length * 0.45); i++) {
        const p = (Math.random() * P.length) | 0;
        beads.push({ p, dx: rand(-0.4, 0.4) * s, dy: rand(-0.4, 0.4) * s, r: rand(0.2, 0.32) * s, spr: (Math.random() * BEADS.length) | 0 });
      }
      // Surface bubbles: pick particles at different distances from the center
      const cand = P.map((p, i) => i).sort(() => Math.random() - 0.5);
      for (const i of cand) {
        if (bubbles.length >= 11) break;
        const p = P[i];
        if (Math.hypot(p.rx, p.ry) > Rs * 0.86) continue;
        if (bubbles.some((b) => Math.hypot(P[b.p].rx - p.rx, P[b.p].ry - p.ry) < s * 2.6)) continue;
        bubbles.push({ p: i, dx: 0, dy: 0, r: rand(0.35, 0.7) * s, on: true, wob: rand(0, TAU) });
      }
    };

    const showHint = () => {
      removeHint?.();
      const b = bubbles.find((o) => o.on);
      if (b) removeHint = api.hint({ x: P[b.p].x, y: P[b.p].y });
    };

    /* ---------- Physics ---------- */

    // Spatial hash for finding neighbors
    let grid = new Map();
    const key = (gx, gy) => gx * 73856093 ^ gy * 19349663;
    const hashAll = (h) => {
      grid = new Map();
      for (let i = 0; i < P.length; i++) {
        const k = key(Math.floor(P[i].x / h), Math.floor(P[i].y / h));
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(i);
      }
    };
    const near = (x, y, h, fn) => {
      const gx = Math.floor(x / h);
      const gy = Math.floor(y / h);
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const l = grid.get(key(gx + a, gy + b));
          if (l) for (const j of l) fn(j);
        }
      }
    };

    const bonded = new Set();
    const bkey = (i, j) => (i < j ? i * 4096 + j : j * 4096 + i);
    function rebond(range) {
      hashAll(s * range);
      for (const p of P) p.nb = 0;
      bonded.clear();
      for (const b of bonds) {
        bonded.add(bkey(b[0], b[1]));
        P[b[0]].nb++;
        P[b[1]].nb++;
      }
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        if (p.nb >= 6) continue;
        near(p.x, p.y, s * range, (j) => {
          if (j <= i || p.nb >= 6 || P[j].nb >= 6) return;
          const q = P[j];
          const d = Math.hypot(q.x - p.x, q.y - p.y);
          if (d < s * range && !bonded.has(bkey(i, j))) {
            bonds.push([i, j, Math.max(d, s * 0.9)]);
            bonded.add(bkey(i, j));
            p.nb++;
            q.nb++;
          }
        });
      }
    }

    layout();
    init();
    showHint();
    const offResize = v.onResize(layout);

    let stretch = 0;
    const step = (h) => {
      const gather = phase !== 'play';
      const damp = Math.exp(-h * (gather ? 8 : 7));
      for (const p of P) {
        p.ox = p.x;
        p.oy = p.y;
        p.vx *= damp;
        p.vy *= damp;
        p.x += p.vx * h;
        p.y += p.vy * h;
      }
      hashAll(s);
      for (let it = 0; it < 2; it++) {
        // Incompressible: push apart particles that get too close
        for (let i = 0; i < P.length; i++) {
          const p = P[i];
          near(p.x, p.y, s, (j) => {
            if (j <= i) return;
            const q = P[j];
            // Particles lifted by a finger sit above the surface and don't push away the ones below
            if (p.stuck !== q.stuck) return;
            const dx = q.x - p.x;
            const dy = q.y - p.y;
            const d2 = dx * dx + dy * dy;
            const m = s * 0.92;
            if (d2 < m * m && d2 > 1e-6) {
              const d = Math.sqrt(d2);
              const c = ((m - d) / d) * 0.25;
              p.x -= dx * c; p.y -= dy * c;
              q.x += dx * c; q.y += dy * c;
            }
          });
        }
        // Sticky bonds
        for (const b of bonds) {
          const p = P[b[0]];
          const q = P[b[1]];
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const d = Math.hypot(dx, dy) || 1e-6;
          const c = ((d - b[2]) / d) * (gather ? 0.2 : p.stuck || q.stuck ? 0.012 : 0.035);
          p.x += dx * c; p.y += dy * c;
          q.x -= dx * c; q.y -= dy * c;
        }
        // Finger: press a small dent; particles stuck to the finger move with it
        if (finger) {
          const fr = s * 0.9;
          for (const p of P) {
            const dx = p.x - finger.x;
            const dy = p.y - finger.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < fr * fr && d2 > 1e-6 && !p.stuck) {
              const d = Math.sqrt(d2);
              p.x = finger.x + (dx / d) * fr;
              p.y = finger.y + (dy / d) * fr;
            }
          }
          for (const [i, ox, oy] of finger.stuck) {
            const p = P[i];
            p.x += (finger.x + ox - p.x) * 0.8;
            p.y += (finger.y + oy - p.y) * 0.8;
          }
        }
      }
      // Velocity, pull back toward the plate center, gather into a ball
      let mx = 0;
      let my = 0;
      for (const p of P) { mx += p.x; my += p.y; }
      mx /= P.length;
      my /= P.length;
      const kr = gather ? 1 - Math.exp(-h / 0.18) : 0;
      const kh = finger ? 0 : 1 - Math.exp(-h / 0.7);
      for (const p of P) {
        if (kr) {
          p.x += (cx + p.rx - p.x) * kr;
          p.y += (cy + p.ry - p.y) * kr;
        }
        p.x += (cx - mx) * kh;
        p.y += (cy - my) * kh;
        p.x = clamp(p.x, 8, v.w - 8);
        p.y = clamp(p.y, TOP * 0.5, v.h - 8);
        p.vx = (p.x - p.ox) / h;
        p.vy = (p.y - p.oy) / h;
        // Stray bits slowly get pulled back to the main body
        const dx = mx - p.x;
        const dy = my - p.y;
        const d = Math.hypot(dx, dy);
        if (d > Rs * 0.9 && !p.stuck) {
          p.vx += (dx / d) * (d - Rs * 0.9) * 2.2 * h;
          p.vy += (dy / d) * (d - Rs * 0.9) * 2.2 * h;
        }
        p.vx += (cx - mx) * 3 * h;
        p.vy += (cy - my) * 3 * h;
      }
      // Bonds: when stretched they slowly "flow" longer; when relaxed they slowly shrink back to rest length; overstretched bonds break
      let st = 0;
      bonds = bonds.filter((b) => {
        const p = P[b[0]];
        const q = P[b[1]];
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d > s * 7 && !gather) return false;
        if (d > b[2] * 1.2) {
          b[2] += (d - b[2]) * (1 - Math.exp(-h * 10));
          st += d - s;
        } else b[2] += (s - b[2]) * (1 - Math.exp(-h * (gather ? 4 : 1.3)));
        return true;
      });
      stretch = st;
    };

    /* ---------- Interaction ---------- */

    const fieldAt = (x, y) => {
      let f = 0;
      const rk = s * 1.7;
      for (const p of P) {
        const d2 = ((p.x - x) ** 2 + (p.y - y) ** 2) / (rk * rk);
        if (d2 < 1) f += (1 - d2) ** 2;
      }
      return f;
    };

    const popBubble = (b) => {
      b.on = false;
      const p = P[b.p];
      const x = p.x + b.dx;
      const y = p.y + b.dy;
      pops.push({ x, y, r: b.r, t: 0 });
      // The popped spot caves in a little
      for (const q of P) {
        const dx = q.x - x;
        const dy = q.y - y;
        const d = Math.hypot(dx, dy);
        if (d < s * 2 && d > 0) {
          q.vx -= (dx / d) * 60;
          q.vy -= (dy / d) * 60;
        }
      }
      const bk = getBank();
      const now = performance.now();
      play(pick(bk.pops), 0.45, clamp(1.4 - b.r / s, 0.7, 1.3));
      if (now - lastPop > 60) play(pick(bk.grains), 0.35, 1.6);
      lastPop = now;
      api.haptic(9);
      if (bubbles.every((o) => !o.on)) startGather();
    };

    const bubbleHit = (x, y, extra) => {
      for (const b of bubbles) {
        if (!b.on) continue;
        const p = P[b.p];
        if (Math.hypot(p.x + b.dx - x, p.y + b.dy - y) < b.r + extra) return b;
      }
      return null;
    };

    const crunch = (n, gain) => {
      const bk = getBank();
      for (let i = 0; i < n; i++) {
        const E = (1.42 - 0.42 * Math.random()) ** -10;
        play(pick(bk.grains), (0.04 + 0.5 * E) * gain, rand(0.85, 1.2), Math.random() * 0.03);
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (phase !== 'play') return;
        removeHint?.();
        removeHint = null;
        getBank();
        if (!hiss) hiss = api.sfx.hiss({ type: 'lowpass', freq: 500, q: 0.7 });
        const b = bubbleHit(p.x, p.y, Math.max(16, s * 0.9));
        if (b) popBubble(b);
        // Pressing on (or near) the slime sticks nearby particles to the finger; pressing outside grabs the nearest one
        const f = { x: p.x, y: p.y, id: p.id, stuck: [], last: [p.x, p.y], spd: 0 };
        let rad = s * 1.25;
        if (fieldAt(p.x, p.y) < 0.4) {
          let bi = 0;
          let bd = Infinity;
          P.forEach((q, i) => {
            const d = Math.hypot(q.x - p.x, q.y - p.y);
            if (d < bd) { bd = d; bi = i; }
          });
          f.x = P[bi].x;
          f.y = P[bi].y;
          rad = s * 1.1;
        }
        for (let i = 0; i < P.length; i++) {
          const q = P[i];
          const dx = q.x - f.x;
          const dy = q.y - f.y;
          const d = Math.hypot(dx, dy);
          if (d < rad) {
            q.stuck = true;
            const k = d > 0 ? Math.min(1, (s * 0.95) / d) : 0;
            f.stuck.push([i, dx * k, dy * k]);
          }
        }
        f.x = p.x;
        f.y = p.y;
        finger = f;
        crunch(4, 0.6);
        api.sfx.thud({ gain: 0.12, pitch: 1.8 });
        api.haptic(6);
      },
      move(p, held) {
        if (!held || !finger || p.id !== finger.id) return;
        finger.x = p.x;
        finger.y = p.y;
        if (phase === 'play') {
          const b = bubbleHit(p.x, p.y, s * 0.4);
          if (b) popBubble(b);
        }
      },
      up(p) {
        if (!finger || p.id !== finger.id) return;
        for (const [i] of finger.stuck) P[i].stuck = false;
        const long = Math.hypot(finger.x - finger.last[0], finger.y - finger.last[1]);
        if (stretch > s * 10 || long > Rs) api.sfx.swish({ dur: 0.35, gain: 0.18, from: 900, to: 300 });
        finger = null;
      },
    });

    const startGather = () => {
      if (phase !== 'play') return;
      phase = 'gather';
      phaseT = 0;
      if (finger) {
        for (const [i] of finger.stuck) P[i].stuck = false;
        finger = null;
      }
      api.sfx.swish({ dur: 0.6, gain: 0.25, from: 400, to: 1200 });
    };

    /* ---------- Drawing: height field → normals → gloss ---------- */

    const L = (() => { const l = [-0.45, -0.65, 0.62]; const m = Math.hypot(...l); return l.map((x) => x / m); })();
    const Hh = (() => { const h = [L[0], L[1], L[2] + 1]; const m = Math.hypot(...h); return h.map((x) => x / m); })();

    let Cv = new Float32Array(0);
    let Tmp = new Float32Array(0);
    // 1D box blur (running sum); values past the edge count as 0
    const blur = (src, dst, W, H, r, horiz) => {
      const n = horiz ? W : H;
      const m = horiz ? H : W;
      const st = horiz ? 1 : W;
      const ln = horiz ? W : 1;
      const k = 1 / (2 * r + 1);
      for (let j = 0; j < m; j++) {
        const o = j * ln;
        let acc = 0;
        for (let i = 0; i < r && i < n; i++) acc += src[o + i * st];
        for (let i = 0; i < n; i++) {
          if (i + r < n) acc += src[o + (i + r) * st];
          if (i - r - 1 >= 0) acc -= src[o + (i - r - 1) * st];
          dst[o + i * st] = acc * k;
        }
      }
    };

    const renderField = () => {
      const rk = s * 1.7;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const p of P) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
      }
      const mg = rk + s;
      const gx0 = Math.floor((x0 - mg) / cs);
      const gy0 = Math.floor((y0 - mg) / cs);
      const W = Math.ceil((x1 + mg) / cs) + 1 - gx0;
      const H = Math.ceil((y1 + mg) / cs) + 1 - gy0;
      const n = W * H;
      if (F.length < n) {
        F = new Float32Array(n * 1.5);
        Cv = new Float32Array(n * 1.5);
        Tmp = new Float32Array(n * 1.5);
      } else F.fill(0, 0, n);
      const splat = (x, y, rr, amt) => {
        const px = x / cs - gx0;
        const py = y / cs - gy0;
        const rc = rr / cs;
        const ri = Math.ceil(rc);
        const ix = Math.round(px);
        const iy = Math.round(py);
        for (let b = -ri; b <= ri; b++) {
          const yy = iy + b;
          if (yy < 0 || yy >= H) continue;
          const dy = (yy - py) / rc;
          const row = yy * W;
          for (let a = -ri; a <= ri; a++) {
            const xx = ix + a;
            if (xx < 0 || xx >= W) continue;
            const dx = (xx - px) / rc;
            const d2 = dx * dx + dy * dy;
            if (d2 < 1) {
              const k = 1 - d2;
              F[row + xx] += k * k * amt;
            }
          }
        }
      };
      for (const p of P) splat(p.x, p.y, rk, 1);
      // Stretched bonds: scatter a row of dots along the bond, thinner the longer it stretches, to form a strand
      for (const b of bonds) {
        const p = P[b[0]];
        const q = P[b[1]];
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < s * 1.25) continue;
        const thin = clamp((s * 1.05) / d, 0.2, 0.6);
        const m = Math.ceil(d / (cs * 1.6));
        for (let i = 1; i < m; i++) {
          const t = i / m;
          splat(lerp(p.x, q.x, t), lerp(p.y, q.y, t), rk * thin, 0.9);
        }
      }
      const T = 0.62;
      for (let i = 0; i < n; i++) {
        const a = clamp((F[i] - T * 0.78) / (T * 0.44), 0, 1);
        Cv[i] = a * a * (3 - 2 * a);
      }
      // Height = coverage blurred twice: rounded edges, flat middle
      const rb = Math.max(2, Math.round((Rs * 0.2) / cs));
      blur(Cv, Tmp, W, H, rb, true);
      blur(Tmp, F, W, H, rb, false);
      blur(F, Tmp, W, H, rb, true);
      blur(Tmp, F, W, H, rb, false);
      if (low.width !== W || low.height !== H || !img) {
        low.width = W;
        low.height = H;
        img = lctx.createImageData(W, H);
      }
      const D = img.data;
      D.fill(0);
      const [br, bg, bb] = base;
      const kN = (Rs * 0.55) / cs;
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          const cov = Cv[i];
          if (cov <= 0.001) continue;
          const hc = F[i];
          const gx = (F[i + 1] - F[i - 1]) * kN;
          const gy = (F[i + W] - F[i - W]) * kN;
          let nx = -gx;
          let ny = -gy;
          let nz = 1;
          const m = Math.hypot(nx, ny, nz);
          nx /= m;
          ny /= m;
          nz /= m;
          const dif = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
          const sp = Math.max(0, nx * Hh[0] + ny * Hh[1] + nz * Hh[2]) ** 36;
          // Window reflection: a bright band on slopes facing the upper left
          const env = clamp((-nx * 0.62 - ny * 0.78 - 0.45) * 5, 0, 1) * clamp((nx * 0.78 - ny * 0.62 + 0.5) * 3, 0, 1) * 0.6;
          // Some light shows through the lower-right edge (refraction)
          const rim = clamp((nx * 0.6 + ny * 0.8 - 0.35) * 2.5, 0, 1) * 0.22;
          const fr = (1 - nz) ** 1.2;
          const th = clamp(hc, 0, 1);
          const sh = 0.8 + 0.3 * dif;
          let r = br * sh * (1 - fr * 0.3) * (1 - th * 0.06);
          let g = bg * sh * (1 - fr * 0.26) * (1 - th * 0.05);
          let bl = bb * sh * (1 - fr * 0.22) * (1 - th * 0.04);
          const hl = Math.min(1, sp * 1.5 + env + rim);
          r += (255 - r) * hl;
          g += (255 - g) * hl;
          bl += (255 - bl) * hl;
          const o = i * 4;
          D[o] = r;
          D[o + 1] = g;
          D[o + 2] = bl;
          D[o + 3] = 255 * cov * clamp(0.34 + th * 0.26 + fr * 0.45 + hl, 0, 1);
        }
      }
      lctx.putImageData(img, 0, 0);
      return { x: gx0 * cs, y: gy0 * cs, w: W * cs, h: H * cs, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, bw: x1 - x0, bh: y1 - y0 };
    };

    const draw = (dt) => {
      v.clear();
      ctx.drawImage(tray.c, cx - tray.R, cy - tray.R, tray.R * 2, tray.R * 2);
      const box = renderField();
      // Shadow on the plate
      ctx.save();
      ctx.translate(box.cx + 6, box.cy + 10);
      ctx.scale(1, (box.bh + s * 2) / (box.bw + s * 2));
      const sg = ctx.createRadialGradient(0, 0, 0, 0, 0, (box.bw + s * 2) * 0.55);
      sg.addColorStop(0, 'rgba(60,46,30,0.32)');
      sg.addColorStop(1, 'rgba(60,46,30,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(-(box.bw + s * 2), -(box.bw + s * 2), (box.bw + s * 2) * 2, (box.bw + s * 2) * 2);
      ctx.restore();
      // Foam beads inside the slime
      for (const b of beads) {
        const p = P[b.p];
        const spr = beadSpr[b.spr];
        ctx.drawImage(spr, p.x + b.dx - b.r, p.y + b.dy - b.r, b.r * 2, b.r * 2);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(low, box.x, box.y, box.w, box.h);
      // Surface bubbles
      for (const b of bubbles) {
        if (!b.on) continue;
        const p = P[b.p];
        b.wob += dt * 3;
        const r = b.r * (1 + (reducedMotion ? 0 : 0.04 * Math.sin(b.wob)));
        ctx.drawImage(bubbleSpr.c, p.x + b.dx - r, p.y + b.dy - r, r * 2, r * 2);
      }
      for (const o of pops) {
        const k = o.t;
        ctx.beginPath();
        ctx.arc(o.x, o.y, o.r * (1 + k * 1.2), 0, TAU);
        ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - k)})`;
        ctx.lineWidth = 2 * (1 - k) + 0.5;
        ctx.stroke();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + o.r;
          const d = o.r * (1.1 + k * 1.6);
          ctx.fillStyle = `rgba(255,255,255,${0.8 * (1 - k)})`;
          ctx.fillRect(o.x + Math.cos(a) * d - 1, o.y + Math.sin(a) * d - 1, 2, 2);
        }
      }
      // Glitter
      for (const g of glitter) {
        const p = P[g.p];
        const x = g.land ? p.x + g.dx : g.x;
        const y = g.land ? p.y + g.dy : g.y;
        const tw = reducedMotion ? 0.7 : 0.45 + 0.55 * Math.abs(Math.sin(g.ph));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(g.a);
        ctx.globalAlpha = tw;
        ctx.fillStyle = g.col;
        ctx.fillRect(-g.sz / 2, -g.sz / 2, g.sz, g.sz * 0.7);
        if (tw > 0.85) {
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.fillRect(-g.sz * 0.15, -g.sz, g.sz * 0.3, g.sz * 2);
          ctx.fillRect(-g.sz, -g.sz * 0.15, g.sz * 2, g.sz * 0.3);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    };

    /* ---------- Loop ---------- */

    const sprinkle = () => {
      const cols = ['#f1d79a', '#f6f1e6', '#e8b39b', '#f3e2b8', '#ffffff'];
      for (let i = 0; i < 46; i++) {
        const a = rand(0, TAU);
        const d = Math.sqrt(Math.random()) * Rs * 0.85;
        const tx = cx + Math.cos(a) * d;
        const ty = cy + Math.sin(a) * d;
        let bi = 0;
        let bd = Infinity;
        P.forEach((q, j) => {
          const dd = (q.x - tx) ** 2 + (q.y - ty) ** 2;
          if (dd < bd) { bd = dd; bi = j; }
        });
        glitter.push({ p: bi, dx: tx - P[bi].x, dy: ty - P[bi].y, x: tx + rand(-30, 30), y: ty - rand(120, 260), tx, ty, t: -rand(0, 0.45), land: false, a: rand(0, TAU), va: rand(-8, 8), sz: rand(2.2, 4.2), col: pick(cols), ph: rand(0, TAU) });
      }
    };

    const stopLoop = loop((dt) => {
      frame++;
      // Kneading: time spent with a finger pressed and moving
      if (finger) {
        const sp = Math.hypot(finger.x - finger.last[0], finger.y - finger.last[1]) / Math.max(dt, 1e-3);
        finger.spd = lerp(finger.spd, sp, 0.3);
        finger.last = [finger.x, finger.y];
        kneadT += dt * (finger.spd > 20 ? 1 : 0.4);
        if (phase === 'play' && kneadT >= KNEAD_GOAL) startGather();
      }
      const spd = finger ? finger.spd : 0;
      hiss?.set(clamp(spd / 1400, 0, 0.55) + clamp(stretch / (s * 60), 0, 0.2), 260 + clamp(spd * 0.6, 0, 700));
      // Bead crackle: density follows kneading speed
      grainAcc += (spd / s) * dt * 0.9 + (finger ? dt * 1.5 : 0);
      while (grainAcc >= 1) {
        grainAcc -= 1;
        crunch(1, 0.55 + Math.min(0.5, spd / 1500));
      }

      // Events in the same frame can share a timestamp, so dt may be 0; speed = distance / time would then be NaN
      if (dt > 1e-4) {
        step(dt / 2);
        step(dt / 2);
      }
      if (frame % 6 === 0) rebond(1.2);

      for (let i = pops.length - 1; i >= 0; i--) {
        pops[i].t += dt / 0.28;
        if (pops[i].t >= 1) pops.splice(i, 1);
      }

      if (phase === 'gather') {
        phaseT += dt;
        if (phaseT > 0.75) {
          phase = 'sparkle';
          phaseT = 0;
          sprinkle();
        }
      } else if (phase === 'sparkle') {
        phaseT += dt;
        const bk = getBank();
        for (const g of glitter) {
          g.ph += dt * rand(3, 7);
          if (g.land) continue;
          g.t += dt;
          if (g.t < 0) continue;
          const k = Math.min(1, g.t / 0.55);
          g.x = lerp(g.x, g.tx, k * 0.25);
          g.y = lerp(g.y, g.ty, k * k * 0.3 + 0.02);
          g.a += g.va * dt;
          if (k >= 1 || Math.hypot(g.x - g.tx, g.y - g.ty) < 2) {
            g.land = true;
            if (Math.random() < 0.3) play(pick(bk.tinks), 0.05, rand(0.95, 1.05));
          }
        }
        if (phaseT > 1.05 && !doneTimer) doneTimer = setTimeout(() => api.done(), 200);
      }
      draw(dt);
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
