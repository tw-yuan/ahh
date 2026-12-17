import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, seeded, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Paper shredder: drag the nearby paper, envelope, cardboard or colored paper close to the slot and it gets sucked in;
// thin strips or chips fall out below and pile up in the clear waste bin. Wild or off-target throws also get sucked in; a tap makes the item jump in on its own.

const TOP = 76;
const FILL = 0.8; // average fill level of the bin once everything is shredded (slightly higher in the middle, just reaching the top)
const TAU = Math.PI * 2;

/* ---------- Custom sound synthesis ---------- */
let live = 0;
const AC = () => { const a = audioContext(); return a.state === 'running' ? a : null; };
const take = (sec) => { if (live >= 14) return false; live++; setTimeout(() => live--, sec * 1000 + 60); return true; };
let WN = null;
const white = (a) => {
  if (!WN || WN.sampleRate !== a.sampleRate) {
    WN = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = WN.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return WN;
};
function grain(a, t, type, f, q, peak, dur) {
  const s = a.createBufferSource();
  s.buffer = white(a);
  const fl = a.createBiquadFilter();
  fl.type = type;
  fl.frequency.value = f;
  fl.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.0008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.0008 + dur);
  s.connect(fl).connect(g).connect(audioOut());
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur + 0.03);
}

/* ---------- Paper items ---------- */
// Sizes are in units of the paper width P; kind sets how it shreds: strip = long strips, chip = thick chunks, conf = small confetti
const ITEMS = [
  { id: 'lined', w: 1, h: 1.3, base: [241, 235, 222], cut: 'strip', speed: 0.55 },
  { id: 'grid', w: 0.96, h: 1.26, base: [236, 232, 222], cut: 'strip', speed: 0.55 },
  { id: 'envelope', w: 1.12, h: 0.7, base: [232, 218, 190], cut: 'strip', speed: 0.5 },
  { id: 'cardboard', w: 0.96, h: 0.88, base: [168, 124, 76], cut: 'chip', speed: 0.34 },
  { id: 'rose', w: 0.8, h: 0.8, base: [214, 128, 120], cut: 'conf', speed: 0.6 },
  { id: 'sky', w: 0.78, h: 0.78, base: [122, 168, 198], cut: 'conf', speed: 0.6 },
  { id: 'ball', w: 0.56, h: 0.56, base: [238, 232, 220], cut: 'conf', speed: 0.45 },
];

const rgb = (c, k = 1, a = 1) => `rgba(${clamp(c[0] * k, 0, 255) | 0},${clamp(c[1] * k, 0, 255) | 0},${clamp(c[2] * k, 0, 255) | 0},${a})`;

function paintItem(g, it, P) {
  const w = it.w * P;
  const h = it.h * P;
  const x = -w / 2;
  const y = -h / 2;
  const rng = seeded(it.seed);
  if (it.id === 'ball') {
    // A crumpled paper ball
    g.beginPath();
    for (let i = 0; i <= 18; i++) {
      const a = (i / 18) * TAU;
      const r = (w / 2) * (0.9 + 0.1 * Math.sin(i * 2.3 + it.seed));
      g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath();
    const gr = g.createRadialGradient(-w * 0.15, -h * 0.18, 0, 0, 0, w * 0.55);
    gr.addColorStop(0, '#fbf8f1');
    gr.addColorStop(0.7, '#ddd6c8');
    gr.addColorStop(1, '#b9b1a2');
    g.fillStyle = gr;
    g.fill();
    g.strokeStyle = 'rgba(120,110,95,0.45)';
    g.lineWidth = 1;
    for (let i = 0; i < 9; i++) {
      const a = rng() * TAU;
      const r = rng() * w * 0.35;
      g.beginPath();
      g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      g.lineTo(Math.cos(a) * r + (rng() - 0.5) * w * 0.4, Math.sin(a) * r + (rng() - 0.5) * w * 0.4);
      g.stroke();
    }
    return;
  }
  g.beginPath();
  g.roundRect(x, y, w, h, it.id === 'cardboard' ? 3 : 1.5);
  const gr = g.createLinearGradient(x, y, x + w, y + h);
  gr.addColorStop(0, rgb(it.base, 1.04));
  gr.addColorStop(1, rgb(it.base, 0.92));
  g.fillStyle = gr;
  g.fill();
  g.save();
  g.clip();
  if (it.id === 'lined') {
    g.strokeStyle = 'rgba(110,150,200,0.55)';
    g.lineWidth = 1;
    for (let k = 0.14; k < 0.97; k += 0.065) {
      g.beginPath();
      g.moveTo(x, y + h * k);
      g.lineTo(x + w, y + h * k);
      g.stroke();
    }
    g.strokeStyle = 'rgba(206,96,96,0.6)';
    g.beginPath();
    g.moveTo(x + w * 0.14, y);
    g.lineTo(x + w * 0.14, y + h);
    g.stroke();
    g.fillStyle = 'rgba(40,36,32,0.55)';
    for (const k of [0.18, 0.5, 0.82]) {
      g.beginPath();
      g.arc(x + w * 0.065, y + h * k, P * 0.025, 0, TAU);
      g.fill();
    }
  } else if (it.id === 'grid') {
    g.strokeStyle = 'rgba(110,160,150,0.32)';
    g.lineWidth = 1;
    const st = w / 12;
    for (let k = st; k < w; k += st) {
      g.beginPath();
      g.moveTo(x + k, y);
      g.lineTo(x + k, y + h);
      g.stroke();
    }
    for (let k = st; k < h; k += st) {
      g.beginPath();
      g.moveTo(x, y + k);
      g.lineTo(x + w, y + k);
      g.stroke();
    }
  } else if (it.id === 'envelope') {
    g.strokeStyle = 'rgba(140,108,70,0.45)';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(0, y + h * 0.55);
    g.lineTo(x + w, y);
    g.moveTo(x, y + h);
    g.lineTo(x + w * 0.38, y + h * 0.48);
    g.moveTo(x + w, y + h);
    g.lineTo(x + w * 0.62, y + h * 0.48);
    g.stroke();
    // Stamp (only color blocks and perforations)
    const sx = x + w * 0.8;
    const sy = y + h * 0.1;
    const sw = w * 0.12;
    const sh = h * 0.24;
    g.fillStyle = '#f4efe4';
    g.fillRect(sx - 2, sy - 2, sw + 4, sh + 4);
    g.fillStyle = 'rgba(190,96,88,0.85)';
    g.fillRect(sx, sy, sw, sh);
    g.fillStyle = 'rgba(240,226,200,0.7)';
    g.beginPath();
    g.arc(sx + sw / 2, sy + sh * 0.55, sw * 0.22, 0, TAU);
    g.fill();
  } else if (it.id === 'cardboard') {
    g.fillStyle = 'rgba(90,60,30,0.12)';
    for (let i = 0; i < 60; i++) g.fillRect(x + rng() * w, y + rng() * h, 2, 1);
    g.fillStyle = 'rgba(214,180,120,0.75)';
    g.fillRect(x, y + h * 0.42, w, h * 0.16);
    g.strokeStyle = 'rgba(70,46,22,0.35)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x + w * 0.5, y);
    g.lineTo(x + w * 0.5, y + h);
    g.stroke();
    // Corrugated cross-section
    g.fillStyle = 'rgba(80,52,26,0.5)';
    g.fillRect(x, y, w, 3);
    for (let k = 0; k < w; k += 5) {
      g.beginPath();
      g.arc(x + k + 2.5, y + 3, 2.2, 0, Math.PI);
      g.fill();
    }
  } else {
    const sh = g.createLinearGradient(x, y, x + w, y + h);
    sh.addColorStop(0, 'rgba(255,255,255,0.14)');
    sh.addColorStop(0.5, 'rgba(255,255,255,0)');
    sh.addColorStop(1, 'rgba(0,0,0,0.08)');
    g.fillStyle = sh;
    g.fillRect(x, y, w, h);
  }
  g.restore();
  g.strokeStyle = 'rgba(0,0,0,0.12)';
  g.lineWidth = 1;
  g.stroke();
}

export default {
  id: 'paper-shred',
  label: 'Paper shredder',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18V5h18v13" opacity=".6"/><rect x="7" y="18" width="34" height="9" rx="2.5"/><path d="M10 27v14a2 2 0 0 0 2 2h24a2 2 0 0 0 2-2V27" opacity=".45"/><path d="M17 27v8M22 27v11M27 27v7M32 27v10"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    let E = 300; // shredder width (px)
    let P = 180; // paper width
    let slotX = 0;
    let headY = 0; // top of the shredder head
    let HH = 70;
    let BH = 260;
    let binTop = 0;
    let piles = [];
    let backdrop = null;
    let pileC = null; // shreds in the bin (offscreen)
    let pileG = null;

    const NC = 64;
    const H = new Float32Array(NC); // pile height (in E units, measured up from the bin floor)
    const drawnH = new Float32Array(NC);
    const landed = []; // shreds that have landed (kept for redrawing)

    const items = shuffle(ITEMS).map((d, i) => ({ ...d, seed: i * 97 + 13, state: 'pile', x: 0, y: 0, rot: 0, sc: 0.78, pile: 0, z: i, tex: null }));
    const totalArea = items.reduce((s, it) => s + it.w * it.h * (it.id === 'ball' ? 0.8 : 1), 0);
    let parts = [];
    let curtain = null;
    let feeding = []; // items queued to enter the slot
    let drag = null;
    let motor = 0; // motor speed 0..1
    let load = 0;
    let doneTimer = 0;
    let finished = false;
    let glow = 0;
    let removeHint = null;
    let time = 0;

    /* ---------- Layout ---------- */
    const layout = () => {
      const ins = safeInsets();
      const bottom = v.h - Math.max(20, ins.bottom + 14);
      const portrait = v.h > v.w * 1.15;
      if (portrait) {
        E = Math.min(v.w - 60, 440, (bottom - TOP) * 0.42);
        HH = E * 0.24;
        BH = Math.min(E * 0.95, (bottom - TOP) * 0.36);
        slotX = v.w / 2;
      } else {
        E = Math.min(v.w * 0.36, (bottom - TOP) * 0.86, 380);
        HH = E * 0.24;
        BH = Math.min(E * 0.95, bottom - TOP - 28 - HH);
        slotX = v.w / 2;
      }
      headY = bottom - BH - HH;
      binTop = headY + HH;
      P = E * 0.6;
      // Positions of the two paper stacks
      if (portrait) {
        const y = (TOP + headY) / 2 + 4;
        piles = [{ x: v.w * 0.29, y }, { x: v.w * 0.71, y }];
      } else {
        const y = TOP + (bottom - TOP) * 0.52;
        const side = (v.w - E) / 4;
        piles = [{ x: side + 8, y }, { x: v.w - side - 8, y }];
      }
      const rest = Math.min(0.78, portrait ? (v.w * 0.4) / P : ((v.w - E) / 2 - 40) / (P * 1.12), (portrait ? headY - TOP - 24 : bottom - TOP - 30) / (P * 1.3));
      items.forEach((it, i) => {
        it.rest = Math.max(0.45, rest);
        if (it.state === 'pile') placeInPile(it, i);
        else if (it.state === 'loose') {
          it.y = clamp(it.y, TOP + 20, bottom - 20);
          it.x = clamp(it.x, 20, v.w - 20);
        }
      });
      renderBackdrop();
      renderPile();
      if (removeHint) showHint();
    };

    const placeInPile = (it, i) => {
      const r = seeded(it.seed + 5);
      it.pile = i % 2;
      const k = Math.floor(i / 2);
      const p = piles[it.pile];
      it.x = p.x + (r() - 0.5) * P * 0.14;
      it.y = p.y + (k - 1) * P * 0.08 + (r() - 0.5) * P * 0.06;
      it.rot = (r() - 0.5) * 0.32;
      it.sc = it.rest;
    };

    const renderBackdrop = () => {
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * dpr);
      c.height = Math.ceil(v.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const bw = E * 0.94;
      const bx = slotX - bw / 2;
      // Bin shadow
      g.save();
      g.filter = `blur(${E * 0.05}px)`;
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.fillRect(bx + 6, binTop + BH - 4, bw - 12, E * 0.05);
      g.restore();
      // Back wall of the bin (the inner side seen through the clear acrylic)
      g.beginPath();
      g.roundRect(bx, binTop - 2, bw, BH + 2, [0, 0, E * 0.03, E * 0.03]);
      const bg = g.createLinearGradient(0, binTop, 0, binTop + BH);
      bg.addColorStop(0, 'rgba(120,130,135,0.08)');
      bg.addColorStop(1, 'rgba(120,130,135,0.16)');
      g.fillStyle = bg;
      g.fill();
      backdrop = c;
    };

    // Shred layer in the bin: keeps every landed shred and redraws the whole layer on rotation
    const renderPile = () => {
      const dpr = v.dpr;
      const bw = E * 0.94;
      pileC = document.createElement('canvas');
      pileC.width = Math.ceil(bw * dpr);
      pileC.height = Math.ceil(BH * dpr);
      pileG = pileC.getContext('2d');
      pileG.scale(dpr, dpr);
      drawnH.fill(0);
      for (const p of landed) stamp(p);
    };

    const colW = () => (E * 0.9) / NC; // px
    const colOf = (xu) => clamp(Math.floor(((xu + 0.45) / 0.9) * NC), 0, NC - 1);

    // Draw one shred into the bin (x, y are in E units, relative to the slot and the bottom of the head)
    const stamp = (p) => {
      const g = pileG;
      const bw = E * 0.94;
      const ox = bw / 2;
      // Fill the column's base color first so there are no holes under the shreds
      const cw = colW();
      for (let c = 0; c < NC; c++) {
        if (H[c] <= drawnH[c]) continue;
        const y0 = BH - drawnH[c] * E;
        const y1 = BH - H[c] * E;
        g.fillStyle = rgb(p.col, 0.8 + 0.08 * Math.sin(c * 1.7 + y1 * 0.3));
        g.fillRect(bw / 2 - E * 0.45 + c * cw - 0.5, y1 + 1.5, cw + 1, y0 - y1 + 0.5);
        drawnH[c] = H[c];
      }
      if (p.ghost) return;
      g.save();
      g.translate(ox + p.x * E, p.y * E);
      g.rotate(p.rot);
      drawPart(g, p, 1);
      g.restore();
    };

    const showHint = () => {
      removeHint?.();
      const top = [...items].filter((it) => it.state === 'pile').sort((a, b) => b.z - a.z)[0];
      if (!top) return;
      removeHint = api.hint({ x: top.x, y: top.y, toX: slotX, toY: headY - 10 });
    };

    /* ---------- Sound: motor and shredding ---------- */
    let snd = null;
    const startSound = () => {
      if (snd) return;
      const a = audioContext();
      const out = audioOut();
      const o = a.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 40;
      const o2 = a.createOscillator();
      o2.type = 'square';
      o2.frequency.value = 80;
      const g2 = a.createGain();
      g2.gain.value = 0.12;
      const lp = a.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      lp.Q.value = 1.2;
      const mg = a.createGain();
      mg.gain.value = 0;
      o.connect(lp);
      o2.connect(g2).connect(lp);
      lp.connect(mg).connect(out);
      // Shredding: noise → bandpass → amplitude modulation at the blade-tooth frequency
      const ns = a.createBufferSource();
      ns.buffer = white(a);
      ns.loop = true;
      const bp = a.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 3600;
      bp.Q.value = 0.9;
      const am = a.createGain();
      am.gain.value = 0.55;
      const lfo = a.createOscillator();
      lfo.frequency.value = 27;
      const depth = a.createGain();
      depth.gain.value = 0.45;
      lfo.connect(depth).connect(am.gain);
      const sg = a.createGain();
      sg.gain.value = 0;
      ns.connect(bp).connect(am).connect(sg).connect(out);
      o.start();
      o2.start();
      ns.start();
      lfo.start();
      snd = { a, o, o2, lp, mg, bp, sg, lfo, ns };
    };
    const stopSound = () => {
      if (!snd) return;
      const { a, o, o2, ns, lfo, mg, sg } = snd;
      mg.gain.setTargetAtTime(0, a.currentTime, 0.03);
      sg.gain.setTargetAtTime(0, a.currentTime, 0.03);
      setTimeout(() => [o, o2, ns, lfo].forEach((n) => { try { n.stop(); } catch {} }), 250);
      snd = null;
    };

    /* ---------- Interaction ---------- */
    const hitItem = (p) => {
      const list = items.filter((it) => it.state === 'pile' || it.state === 'loose').sort((a, b) => b.z - a.z);
      for (const it of list) {
        const dx = p.x - it.x;
        const dy = p.y - it.y;
        const c = Math.cos(-it.rot);
        const s = Math.sin(-it.rot);
        const lx = (dx * c - dy * s) / it.sc;
        const ly = (dx * s + dy * c) / it.sc;
        const pad = 10 / it.sc;
        if (Math.abs(lx) <= (it.w * P) / 2 + pad && Math.abs(ly) <= (it.h * P) / 2 + pad) return it;
      }
      return null;
    };
    let zTop = items.length;

    const suck = (it) => {
      it.state = 'suck';
      it.t = 0;
      it.from = { x: it.x, y: it.y, rot: it.rot, sc: it.sc };
      feeding.push(it);
      api.sfx.swish({ dur: 0.18, gain: 0.25, from: 1800, to: 3800 });
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        startSound();
        const it = hitItem(p);
        if (!it) return;
        removeHint?.();
        removeHint = null;
        it.state = 'drag';
        it.z = ++zTop;
        drag = { it, ox: it.x - p.x, oy: it.y - p.y, t0: performance.now(), moved: 0, hist: [{ x: p.x, y: p.y, t: performance.now() }] };
        api.sfx.swish({ dur: 0.14, gain: 0.18, from: 2500, to: 5000 });
        api.haptic(5);
      },
      move(p, held) {
        if (!held || !drag) return;
        const it = drag.it;
        const nx = p.x + drag.ox;
        const ny = p.y + drag.oy;
        drag.moved += Math.hypot(nx - it.x, ny - it.y);
        const now = performance.now();
        drag.hist.push({ x: p.x, y: p.y, t: now });
        while (drag.hist.length > 2 && now - drag.hist[0].t > 90) drag.hist.shift();
        it.x = nx;
        it.y = ny;
      },
      up(p) {
        if (!drag) return;
        const it = drag.it;
        const h = drag.hist;
        const now = performance.now();
        const dt = Math.max(0.016, (now - h[0].t) / 1000);
        const vx = (p.x - h[0].x) / dt;
        const vy = (p.y - h[0].y) / dt;
        const tap = drag.moved < 8 && now - drag.t0 < 350;
        drag = null;
        const near = Math.abs(it.x - slotX) < E * 0.5 + 50 && it.y < binTop + BH;
        if (tap || near) suck(it);
        else if (Math.hypot(vx, vy) > 380) {
          // Thrown: the shredder's suction pulls it back
          it.state = 'fly';
          it.vx = vx;
          it.vy = vy;
          it.t = 0;
        } else {
          it.state = 'loose';
          // Pull it back if it is dropped under a corner button or off screen, so it stays reachable
          it.x = clamp(it.x, 36, v.w - 36);
          it.y = clamp(it.y, TOP + 30, v.h - 36);
          api.sfx.swish({ dur: 0.12, gain: 0.12, from: 900, to: 400 });
        }
      },
    });

    /* ---------- Shreds ---------- */
    function drawPart(g, p, alpha) {
      const L = p.len * E;
      const W = p.wid * E;
      g.globalAlpha = alpha;
      if (p.kind === 'strip') {
        g.beginPath();
        g.moveTo(-L / 2, 0);
        g.quadraticCurveTo(0, p.curl * L, L / 2, 0);
        g.lineWidth = W;
        g.strokeStyle = rgb(p.col, p.shade);
        g.stroke();
        if (p.mark) {
          g.lineWidth = Math.max(0.8, W * 0.35);
          g.strokeStyle = p.mark;
          g.beginPath();
          g.moveTo(-L * 0.1, p.curl * L * 0.5);
          g.lineTo(L * 0.1, p.curl * L * 0.5);
          g.stroke();
        }
      } else {
        g.fillStyle = rgb(p.col, p.shade);
        g.fillRect(-L / 2, -W / 2, L, W);
        if (p.kind === 'chip') {
          g.fillStyle = 'rgba(80,52,26,0.45)';
          g.fillRect(-L / 2, -W / 2, L, Math.max(1, W * 0.25));
        }
      }
      g.globalAlpha = 1;
    }

    const PALE = { lined: 'rgba(110,150,200,0.7)', grid: 'rgba(110,160,150,0.6)' };
    const emit = (it, n, vol, y0) => {
      const area = it.w * P; // width (px)
      for (let i = 0; i < n; i++) {
        const xu = ((Math.random() - 0.5) * area * 0.94) / E;
        let p;
        if (it.cut === 'strip') {
          p = { kind: 'strip', len: rand(0.07, 0.14), wid: 0.017, curl: rand(-0.16, 0.16) };
          if (PALE[it.id] && Math.random() < 0.6) p.mark = PALE[it.id];
        } else if (it.cut === 'chip') p = { kind: 'chip', len: rand(0.03, 0.05), wid: rand(0.022, 0.034) };
        else p = { kind: 'conf', len: rand(0.018, 0.03), wid: rand(0.014, 0.022) };
        Object.assign(p, { x: xu, y: y0 != null ? y0 * rand(0.4, 1.3) : rand(0, 0.03), vx: rand(-0.22, 0.22), vy: rand(0, 0.45), rot: rand(0, TAU), vr: rand(-6, 6), col: it.base, shade: rand(0.86, 1.06), vol: vol / n });
        if (it.cut === 'strip') {
          p.rot = Math.PI / 2 + rand(-0.25, 0.25);
          p.vr = rand(-2.5, 2.5);
        }
        parts.push(p);
      }
    };

    // Land on the pile: add height and slide down to both sides
    const land = (p) => {
      const c = colOf(p.x);
      const cw = 0.9 / NC;
      H[c] += p.vol / cw;
      const maxStep = 0.0055;
      for (let it = 0; it < 6; it++) {
        for (let k = 0; k < NC - 1; k++) {
          const d = H[k] - H[k + 1];
          if (Math.abs(d) > maxStep) {
            const m = (Math.abs(d) - maxStep) / 2;
            if (d > 0) {
              H[k] -= m;
              H[k + 1] += m;
            } else {
              H[k] += m;
              H[k + 1] -= m;
            }
          }
        }
      }
      p.y = BH / E - H[c] - rand(0, 0.01);
      landed.push(p);
      stamp(p);
    };

    /* ---------- Loop ---------- */
    let grainAcc = 0;
    let feedJolt = 0;
    const update = (dt) => {
      time += dt;
      // Dragged paper: scale up a little and tilt slightly with its velocity
      for (const it of items) {
        if (it.state === 'drag') {
          it.sc = lerp(it.sc, 1, 1 - Math.exp(-dt * 12));
          const h = drag?.hist;
          const vx = h && h.length > 1 ? (h[h.length - 1].x - h[0].x) / Math.max(0.016, (h[h.length - 1].t - h[0].t) / 1000) : 0;
          it.rot = lerp(it.rot, clamp(vx * 0.0004, -0.35, 0.35), 1 - Math.exp(-dt * 8));
        } else if (it.state === 'loose') {
          it.sc = lerp(it.sc, it.rest, 1 - Math.exp(-dt * 10));
        } else if (it.state === 'fly') {
          // Accelerate toward the slot while the velocity slowly turns
          it.t += dt;
          const tx = slotX - it.x;
          const ty = headY - (it.h * P) / 2 - it.y;
          const d = Math.hypot(tx, ty) || 1;
          const pull = 2400 + it.t * 6000;
          it.vx += (tx / d) * pull * dt;
          it.vy += (ty / d) * pull * dt;
          const damp = Math.exp(-dt * 4);
          it.vx *= damp;
          it.vy *= damp;
          it.x += it.vx * dt;
          it.y += it.vy * dt;
          it.rot += it.vx * dt * 0.004;
          if (d < E * 0.45 || it.t > 1.2) suck(it);
        }
      }

      // Queue and feed
      let topY = headY; // top of the previous item
      let feedingNow = null;
      for (let i = 0; i < feeding.length; i++) {
        const it = feeding[i];
        const hpx = it.h * P;
        if (i === 0 && it.state !== 'suck') {
          feedingNow = it;
          it.state = 'feed';
          const sp = it.speed * P * (it.cut === 'chip' ? 0.75 + 0.5 * Math.abs(Math.sin(time * 7)) : 1);
          const dy = sp * dt;
          it.fed = (it.fed ?? 0) + dy;
          it.y += dy;
          it.x = slotX + (reducedMotion ? 0 : rand(-0.6, 0.6));
          // Split the volume among the shreds by how much has been fed
          const vol = ((FILL * (BH / E) * 0.9 * (it.w * it.h * (it.id === 'ball' ? 0.8 : 1))) / totalArea) * (dy / hpx);
          if (it.cut === 'strip') {
            curtain ??= { it, L: 0, n: Math.round((it.w * P) / (E * 0.017)), seed: rand(0, 99), vol: 0 };
            curtain.L += dy / E;
            curtain.vol += vol;
            const Lmax = Math.min(0.32, (BH / E) * 0.45);
            if (curtain.L > Lmax) {
              const drop = curtain.L * 0.55;
              emit(it, Math.round(curtain.n * 0.9), curtain.vol * 0.55, curtain.L - drop * 0.5);
              curtain.vol *= 0.45;
              curtain.L -= drop;
            }
          } else {
            it.acc = (it.acc ?? 0) + vol;
            const want = (dy / hpx) * (it.cut === 'chip' ? 70 : 120);
            it.pend = (it.pend ?? 0) + want;
            if (it.pend >= 1) {
              const n = Math.floor(it.pend);
              it.pend -= n;
              emit(it, n, it.acc);
              it.acc = 0;
            }
          }
          if (it.y - hpx / 2 >= headY + HH * 0.16) {
            it.state = 'gone';
            feeding.shift();
            i--;
            if (curtain && curtain.it === it) {
              emit(it, curtain.n, curtain.vol, curtain.L * 0.5);
              curtain = null;
            }
            if (it.acc) emit(it, 4, it.acc);
            api.sfx.click({ pitch: 0.5, gain: 0.2 });
            continue;
          }
          topY = it.y - hpx / 2;
        } else {
          // Fly to the space above the slot and line up behind the previous item
          it.t = Math.min(1, (it.t ?? 0) + dt / 0.28);
          const k = 1 - (1 - it.t) ** 3;
          const ty = Math.min(headY - hpx / 2 + 6, topY - hpx / 2 - 4);
          it.x = lerp(it.from.x, slotX, k);
          it.y = lerp(it.from.y, ty, k);
          it.rot = lerp(it.from.rot, 0, k);
          it.sc = lerp(it.from.sc, 1, k);
          if (it.t >= 1 && it.state === 'suck') {
            it.state = 'queue';
            it.from = { x: it.x, y: it.y, rot: 0, sc: 1 };
            if (i === 0) {
              api.sfx.click({ pitch: 0.7, gain: 0.35 });
              api.haptic(10);
              feedJolt = 1;
            }
          }
          if (it.state === 'queue') {
            it.y = Math.min(ty, it.y + dt * 400);
            it.from.y = it.y;
          }
          topY = it.y - hpx / 2;
        }
      }

      // Motor
      const want = feeding.length || curtain ? 1 : 0;
      motor = lerp(motor, want, 1 - Math.exp(-dt * (want ? 9 : 2.5)));
      load = lerp(load, feedingNow ? (feedingNow.cut === 'chip' ? 1 : 0.6) : 0, 1 - Math.exp(-dt * 10));
      feedJolt = Math.max(0, feedJolt - dt * 4);
      if (snd) {
        const t = snd.a.currentTime;
        const f = 30 + 62 * motor - 16 * load;
        snd.o.frequency.setTargetAtTime(f, t, 0.05);
        snd.o2.frequency.setTargetAtTime(f * 2, t, 0.05);
        snd.lp.frequency.setTargetAtTime(260 + 360 * motor - 120 * load, t, 0.05);
        snd.mg.gain.setTargetAtTime(0.16 * motor, t, 0.05);
        const chip = feedingNow?.cut === 'chip';
        snd.bp.frequency.setTargetAtTime(chip ? 1100 : feedingNow?.cut === 'conf' ? 4600 : 3600, t, 0.03);
        snd.lfo.frequency.setTargetAtTime(chip ? 19 : 27 + rand(-2, 2), t, 0.05);
        snd.sg.gain.setTargetAtTime(feedingNow ? (chip ? 0.55 : 0.4) : 0, t, 0.03);
      }
      // Shredding grains: many of them, mostly very quiet
      if (feedingNow) {
        grainAcc += dt * (feedingNow.cut === 'chip' ? 26 : 34);
        const a = AC();
        while (grainAcc >= 1) {
          grainAcc--;
          if (a && take(0.03)) {
            const e = Math.min(1, 0.05 * Math.random() ** -1);
            const chip = feedingNow.cut === 'chip';
            grain(a, a.currentTime + Math.random() * 0.02, 'bandpass', chip ? rand(500, 1500) : rand(2500, 6000), chip ? 2 : 3, e * (chip ? 0.5 : 0.28), rand(0.004, chip ? 0.03 : 0.012));
          }
        }
        if (Math.random() < dt * 8) api.haptic(3);
      }

      // Falling shreds
      const g = 3.4;
      for (const p of parts) {
        p.vy += g * dt;
        const term = p.kind === 'chip' ? 1.6 : p.kind === 'strip' ? 0.9 : 0.75;
        if (p.vy > term) p.vy = lerp(p.vy, term, 1 - Math.exp(-dt * 6));
        p.x += (p.vx + Math.sin(time * 4 + p.rot * 3) * (p.kind === 'chip' ? 0.02 : 0.08)) * dt;
        p.x = clamp(p.x, -0.44, 0.44);
        p.y += p.vy * dt;
        p.rot += p.vr * dt * (p.kind === 'strip' ? 0.4 : 1);
        const c = colOf(p.x);
        if (p.y >= BH / E - H[c] - 0.004) p.done = true;
      }
      if (parts.some((p) => p.done)) {
        for (const p of parts) if (p.done) land(p);
        parts = parts.filter((p) => !p.done);
      }

      // Everything is shredded and the shreds have settled
      if (!finished && items.every((it) => it.state === 'gone') && !parts.length && !curtain && !feeding.length) {
        finished = true;
        // Fill the last columns so the surface is flat
        stamp({ col: [200, 190, 175], ghost: true });
        glow = 0.001;
        api.sfx.thud({ pitch: 1.4, gain: 0.25 });
        doneTimer = setTimeout(() => api.done(), 520);
      }
      if (glow > 0) glow += dt;
    };

    /* ---------- Drawing ---------- */
    const itemTex = (it) => {
      const sc = v.dpr;
      const key = `${P}|${sc}`;
      if (it.tex && it.texKey === key) return it.tex;
      const c = document.createElement('canvas');
      c.width = Math.ceil((it.w * P + 4) * sc);
      c.height = Math.ceil((it.h * P + 4) * sc);
      const g = c.getContext('2d');
      g.scale(sc, sc);
      g.translate((it.w * P + 4) / 2, (it.h * P + 4) / 2);
      paintItem(g, it, P);
      it.tex = c;
      it.texKey = key;
      return c;
    };

    const drawItem = (it, clipY) => {
      const tex = itemTex(it);
      const w = it.w * P + 4;
      const h = it.h * P + 4;
      ctx.save();
      if (clipY != null) {
        ctx.beginPath();
        ctx.rect(0, 0, v.w, clipY);
        ctx.clip();
      }
      ctx.translate(it.x, it.y);
      ctx.rotate(it.rot);
      ctx.scale(it.sc, it.sc);
      const lifted = it.state === 'drag' || it.state === 'fly' || it.state === 'suck';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = (lifted ? 22 : 6) * v.dpr;
      ctx.shadowOffsetY = (lifted ? 14 : 3) * v.dpr;
      ctx.drawImage(tex, -w / 2, -h / 2, w, h);
      ctx.restore();
    };

    const drawHead = () => {
      const x = slotX - E / 2;
      const y = headY;
      const sh = reducedMotion ? 0 : motor * (0.5 + load) * 0.6;
      const jx = sh ? rand(-sh, sh) : 0;
      ctx.save();
      ctx.translate(jx, 0);
      // Body
      ctx.beginPath();
      ctx.roundRect(x, y, E, HH, [E * 0.06, E * 0.06, E * 0.02, E * 0.02]);
      const gr = ctx.createLinearGradient(0, y, 0, y + HH);
      gr.addColorStop(0, '#3d3a36');
      gr.addColorStop(0.18, '#2e2c29');
      gr.addColorStop(1, '#1b1a18');
      ctx.fillStyle = gr;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,240,220,0.1)';
      ctx.lineWidth = 1;
      ctx.stroke();
      // Slot
      const sw = E * 0.78;
      const sy = y + HH * 0.16;
      ctx.beginPath();
      ctx.roundRect(slotX - sw / 2, sy - 3, sw, 7, 3.5);
      ctx.fillStyle = '#0b0a09';
      ctx.fill();
      // Faint glint of the cutter wheels (flickers while they turn)
      ctx.save();
      ctx.beginPath();
      ctx.rect(slotX - sw / 2 + 3, sy - 1, sw - 6, 4);
      ctx.clip();
      const step = E * 0.035;
      const off = (time * 60 * motor) % step;
      ctx.fillStyle = `rgba(200,205,210,${0.18 + 0.2 * motor})`;
      for (let k = slotX - sw / 2 - step + off; k < slotX + sw / 2; k += step) ctx.fillRect(k, sy, step * 0.4, 1.5);
      ctx.restore();
      ctx.fillStyle = 'rgba(255,240,220,0.12)';
      ctx.fillRect(slotX - sw / 2, sy + 4.5, sw, 1);
      // Paper exit along the bottom edge of the body
      ctx.fillStyle = '#0f0e0d';
      ctx.fillRect(slotX - sw / 2, y + HH - 4, sw, 4);
      // Indicator light
      ctx.beginPath();
      ctx.arc(x + E * 0.09, y + HH * 0.56, Math.max(2.5, E * 0.012), 0, TAU);
      ctx.fillStyle = motor > 0.2 ? `rgba(168,195,160,${0.5 + 0.5 * motor})` : 'rgba(120,110,100,0.5)';
      ctx.fill();
      if (motor > 0.2) {
        const lg = ctx.createRadialGradient(x + E * 0.09, y + HH * 0.56, 0, x + E * 0.09, y + HH * 0.56, E * 0.05);
        lg.addColorStop(0, `rgba(168,195,160,${0.35 * motor})`);
        lg.addColorStop(1, 'rgba(168,195,160,0)');
        ctx.fillStyle = lg;
        ctx.fillRect(x, y, E * 0.2, HH);
      }
      // Vent stripes on the side
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      for (let k = 0; k < 4; k++) ctx.fillRect(x + E * 0.78 + k * E * 0.035, y + HH * 0.45, E * 0.015, HH * 0.32);
      ctx.restore();
    };

    const drawCurtain = () => {
      if (!curtain) return;
      const it = curtain.it;
      const n = curtain.n;
      const w = it.w * P * 0.94;
      const sw = w / n;
      const y0 = binTop;
      const L = curtain.L * E;
      const fed = it.fed ?? 0;
      for (let i = 0; i < n; i++) {
        const x = slotX - w / 2 + (i + 0.5) * sw;
        const len = L * (0.85 + 0.15 * Math.sin(i * 7.3 + curtain.seed));
        const sway = Math.sin(time * 3 + i * 0.9) * Math.min(4, len * 0.05);
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.quadraticCurveTo(x, y0 + len * 0.6, x + sway, y0 + len);
        ctx.lineWidth = sw * 0.86;
        ctx.strokeStyle = rgb(it.base, i % 2 ? 0.92 : 1.02);
        ctx.stroke();
        if (PALE[it.id]) {
          // Lines on the paper become small ticks on the strips and move down with the paper
          const gap = it.id === 'lined' ? it.h * P * 0.065 : (it.w * P) / 12;
          ctx.strokeStyle = PALE[it.id];
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let k = (fed % gap) - gap; k < len; k += gap) {
            if (k < 2) continue;
            const t = k / len;
            const xx = x + sway * t * t;
            ctx.moveTo(xx - sw * 0.43, y0 + k);
            ctx.lineTo(xx + sw * 0.43, y0 + k);
          }
          ctx.stroke();
        }
      }
    };

    const drawBinFront = () => {
      const bw = E * 0.94;
      const bx = slotX - bw / 2;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(bx, binTop, bw, BH, [0, 0, E * 0.03, E * 0.03]);
      ctx.fillStyle = 'rgba(200,215,222,0.05)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(220,232,238,0.28)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.clip();
      // Reflection band on the acrylic
      const gr = ctx.createLinearGradient(bx, binTop, bx + bw, binTop + BH);
      gr.addColorStop(0, 'rgba(255,255,255,0)');
      gr.addColorStop(0.18, 'rgba(255,255,255,0.1)');
      gr.addColorStop(0.24, 'rgba(255,255,255,0.02)');
      gr.addColorStop(0.3, 'rgba(255,255,255,0.07)');
      gr.addColorStop(0.36, 'rgba(255,255,255,0)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(bx, binTop, bw, BH);
      // Bright edges on both sides that show the thickness
      ctx.fillStyle = 'rgba(230,240,245,0.12)';
      ctx.fillRect(bx, binTop, 4, BH);
      ctx.fillRect(bx + bw - 4, binTop, 4, BH);
      if (glow > 0) {
        const k = Math.sin(clamp(glow / 0.6, 0, 1) * Math.PI);
        ctx.fillStyle = `rgba(255,244,220,${(reducedMotion ? 0.06 : 0.14) * k})`;
        ctx.fillRect(bx, binTop, bw, BH);
      }
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      ctx.drawImage(backdrop, 0, 0, v.w, v.h);
      const bw = E * 0.94;
      ctx.drawImage(pileC, slotX - bw / 2, binTop, bw, BH);
      // Shreds in flight
      for (const p of parts) {
        ctx.save();
        ctx.translate(slotX + p.x * E, binTop + p.y * E);
        ctx.rotate(p.rot);
        drawPart(ctx, p, 1);
        ctx.restore();
      }
      drawCurtain();
      drawBinFront();
      // Paper on the table (in z order)
      const desk = items.filter((it) => it.state === 'pile' || it.state === 'loose').sort((a, b) => a.z - b.z);
      for (const it of desk) drawItem(it);
      // Paper being fed or waiting in the queue goes in behind the shredder head
      drawHead();
      for (const it of feeding) if (it.state === 'feed' || it.state === 'queue') drawItem(it, headY + HH * 0.16);
      for (const it of feeding) if (it.state === 'suck') drawItem(it, it.t > 0.7 ? headY + HH * 0.16 : null);
      for (const it of items) if (it.state === 'drag' || it.state === 'fly') drawItem(it);
    };

    layout();
    const offResize = v.onResize(layout);
    showHint();

    const stopLoop = loop((dt) => {
      update(dt);
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      stopSound();
      v.destroy();
    };
  },
};
