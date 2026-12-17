import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Scratch card: scrape off the silver coating with a coin to reveal a colorful pattern and three matching lucky symbols. Once 85% is scratched off, the remaining coating breaks apart and drifts away.

const TOP = 76;
const SIDE = 16;
const GOAL = 0.85;
const TAU = Math.PI * 2;
const P = 44; // Margin around the offscreen card image, reserved for the shadow
const M = 60; // How far silver flakes can slide past the card

/* ---------- Sound ---------- */

let bufs = null;
function buffers(ac) {
  if (bufs?.ac === ac) return bufs;
  const sr = ac.sampleRate;
  // Pink noise (Paul Kellet): texture of the rubbing surface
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
  // Grain envelope: 240 grains per second, sizes roughly log-uniform (many small grains, a few large ones)
  const gr = 8000;
  const grain = ac.createBuffer(1, gr, gr);
  const gd = grain.getChannelData(0);
  for (let k = 0; k < 240; k++) {
    const at = Math.floor(Math.random() * gr);
    const amp = 0.06 * 16 ** (Math.random() ** 1.4);
    const tau = gr * rand(0.0015, 0.004);
    for (let j = 0; j < tau * 5; j++) gd[(at + j) % gr] += amp * Math.exp(-j / tau);
  }
  let mx = 0;
  for (let i = 0; i < gr; i++) mx = Math.max(mx, gd[i]);
  for (let i = 0; i < gr; i++) gd[i] /= mx;
  bufs = { ac, pink, white, grain };
  return bufs;
}

// Scraping sound: pink noise → band-pass → grain AM. set(volume, center frequency, playback rate)
function rubVoice(ac, out, b) {
  const src = ac.createBufferSource();
  src.buffer = b.pink;
  src.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 3600;
  bp.Q.value = 1.3;
  const vca = ac.createGain();
  vca.gain.value = 0.3;
  const am = ac.createBufferSource();
  am.buffer = b.grain;
  am.loop = true;
  const amg = ac.createGain();
  amg.gain.value = 1.1;
  const lvl = ac.createGain();
  lvl.gain.value = 0;
  am.connect(amg).connect(vca.gain);
  src.connect(bp).connect(vca).connect(lvl).connect(out);
  src.start(0, rand(0, 1.9));
  am.start(0, rand(0, 0.9));
  return {
    set(level, hz, rate) {
      const t = ac.currentTime;
      lvl.gain.setTargetAtTime(level, t, 0.025);
      bp.frequency.setTargetAtTime(hz, t, 0.04);
      src.playbackRate.setTargetAtTime(rate, t, 0.05);
      am.playbackRate.setTargetAtTime(rate, t, 0.05);
    },
    stop() {
      lvl.gain.setTargetAtTime(0, ac.currentTime, 0.02);
      setTimeout(() => {
        try { src.stop(); am.stop(); } catch {}
        lvl.disconnect();
      }, 200);
    },
  };
}

/* ---------- Card artwork (world coordinates) ---------- */

const ICONS = ['ingot', 'clover', 'cherry', 'star'];

// Gold ingot
function ingot(g) {
  const gold = g.createLinearGradient(0, -0.7, 0, 0.7);
  gold.addColorStop(0, '#ffe39a');
  gold.addColorStop(0.45, '#e9b04a');
  gold.addColorStop(1, '#b0711f');
  g.lineWidth = 0.06;
  g.strokeStyle = '#8a5718';
  g.beginPath();
  g.ellipse(0, -0.12, 0.46, 0.5, 0, Math.PI, 0);
  g.closePath();
  g.fillStyle = gold;
  g.fill();
  g.stroke();
  g.beginPath();
  g.moveTo(-1.02, -0.42);
  g.bezierCurveTo(-0.9, 0.35, -0.5, 0.62, 0, 0.62);
  g.bezierCurveTo(0.5, 0.62, 0.9, 0.35, 1.02, -0.42);
  g.bezierCurveTo(0.7, -0.1, 0.4, 0.02, 0, 0.02);
  g.bezierCurveTo(-0.4, 0.02, -0.7, -0.1, -1.02, -0.42);
  g.closePath();
  g.fillStyle = gold;
  g.fill();
  g.stroke();
  // Sheen
  g.fillStyle = 'rgba(255,255,240,0.65)';
  g.beginPath();
  g.ellipse(-0.17, -0.38, 0.13, 0.07, -0.6, 0, TAU);
  g.fill();
  g.beginPath();
  g.ellipse(-0.5, 0.2, 0.2, 0.05, 0.5, 0, TAU);
  g.fill();
}

// Four-leaf clover
function clover(g) {
  g.strokeStyle = '#4f7432';
  g.lineWidth = 0.1;
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(0.2, 0.55, 0.5, 0.92);
  g.stroke();
  for (let i = 0; i < 4; i++) {
    g.save();
    g.rotate(Math.PI / 4 + (i * Math.PI) / 2);
    const leaf = g.createLinearGradient(0, 0, 0.7, 0);
    leaf.addColorStop(0, '#4c8a3e');
    leaf.addColorStop(1, '#7fbf62');
    g.fillStyle = leaf;
    g.beginPath();
    g.moveTo(0.02, 0);
    g.bezierCurveTo(0.2, -0.12, 0.35, -0.5, 0.58, -0.36);
    g.bezierCurveTo(0.75, -0.24, 0.72, -0.05, 0.62, 0);
    g.bezierCurveTo(0.72, 0.05, 0.75, 0.24, 0.58, 0.36);
    g.bezierCurveTo(0.35, 0.5, 0.2, 0.12, 0.02, 0);
    g.fill();
    g.strokeStyle = 'rgba(40,80,30,0.5)';
    g.lineWidth = 0.04;
    g.stroke();
    g.strokeStyle = 'rgba(220,245,200,0.55)';
    g.lineWidth = 0.035;
    g.beginPath();
    g.moveTo(0.08, 0);
    g.lineTo(0.52, 0);
    g.stroke();
    g.restore();
  }
  g.fillStyle = '#3d6e30';
  g.beginPath();
  g.arc(0, 0, 0.08, 0, TAU);
  g.fill();
}

// Cherries
function cherry(g) {
  g.strokeStyle = '#6b6a2c';
  g.lineWidth = 0.07;
  g.beginPath();
  g.moveTo(-0.38, 0.12);
  g.quadraticCurveTo(-0.25, -0.45, 0.1, -0.78);
  g.moveTo(0.34, 0.2);
  g.quadraticCurveTo(0.3, -0.35, 0.1, -0.78);
  g.stroke();
  g.fillStyle = '#6f9c48';
  g.beginPath();
  g.moveTo(0.1, -0.78);
  g.bezierCurveTo(0.35, -0.98, 0.7, -0.9, 0.82, -0.68);
  g.bezierCurveTo(0.6, -0.56, 0.3, -0.58, 0.1, -0.78);
  g.fill();
  for (const [x, y, r] of [[-0.4, 0.38, 0.36], [0.34, 0.46, 0.34]]) {
    const c = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
    c.addColorStop(0, '#ff9a8e');
    c.addColorStop(0.45, '#d23c35');
    c.addColorStop(1, '#7c1a17');
    g.fillStyle = c;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
    g.fillStyle = 'rgba(255,240,235,0.7)';
    g.beginPath();
    g.ellipse(x - r * 0.38, y - r * 0.38, r * 0.16, r * 0.09, -0.7, 0, TAU);
    g.fill();
  }
}

// Rounded star
function star(g) {
  const path = new Path2D();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 0.36 : 0.8;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r + 0.06;
    if (i) path.lineTo(x, y); else path.moveTo(x, y);
  }
  path.closePath();
  const s = g.createLinearGradient(-0.6, -0.8, 0.6, 0.8);
  s.addColorStop(0, '#ffe189');
  s.addColorStop(0.6, '#efaa3c');
  s.addColorStop(1, '#c97b22');
  g.lineJoin = 'round';
  g.lineWidth = 0.2;
  g.strokeStyle = s;
  g.fillStyle = s;
  g.stroke(path);
  g.fill(path);
  g.lineWidth = 0.05;
  g.strokeStyle = 'rgba(140,80,20,0.45)';
  g.stroke(path);
  g.fillStyle = 'rgba(255,250,225,0.6)';
  g.beginPath();
  g.ellipse(-0.18, -0.22, 0.16, 0.08, -0.8, 0, TAU);
  g.fill();
}

const DRAW = { ingot, clover, cherry, star };

// Disc behind each symbol
function plate(g, r) {
  const p = g.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r);
  p.addColorStop(0, '#fffbf1');
  p.addColorStop(1, '#efdcb4');
  g.fillStyle = p;
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.fill();
  g.strokeStyle = '#d4a85a';
  g.lineWidth = r * 0.07;
  g.stroke();
  g.strokeStyle = 'rgba(212,168,90,0.45)';
  g.lineWidth = r * 0.025;
  g.beginPath();
  g.arc(0, 0, r * 0.84, 0, TAU);
  g.stroke();
}

function drawIcon(g, kind, x, y, sz) {
  g.save();
  g.translate(x, y);
  g.scale(sz * 0.34, sz * 0.34);
  DRAW[kind](g);
  g.restore();
}

// Card face: deep red background, gold frame, sunburst emblem; under the scratch area, a cream background, colorful confetti and three symbols
function drawCard(g, L, kind) {
  const { W, H, S, E, icons } = L;
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.55)';
  g.shadowBlur = 26;
  g.shadowOffsetY = 14;
  g.beginPath();
  g.roundRect(0, 0, W, H, 14);
  g.fillStyle = '#7d332c';
  g.fill();
  g.restore();

  g.save();
  g.beginPath();
  g.roundRect(0, 0, W, H, 14);
  g.clip();
  const base = g.createLinearGradient(0, 0, W, H);
  base.addColorStop(0, '#9a463b');
  base.addColorStop(0.55, '#7f3129');
  base.addColorStop(1, '#5f2420');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  // Sun rays
  g.save();
  g.translate(E.x, E.y);
  const far = Math.hypot(W, H);
  for (let i = 0; i < 36; i += 2) {
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, far, (i / 36) * TAU, ((i + 1) / 36) * TAU);
    g.closePath();
    g.fillStyle = 'rgba(255,200,140,0.045)';
    g.fill();
  }
  const halo = g.createRadialGradient(0, 0, 0, 0, 0, E.r * 2.4);
  halo.addColorStop(0, 'rgba(255,200,130,0.22)');
  halo.addColorStop(1, 'rgba(255,200,130,0)');
  g.fillStyle = halo;
  g.fillRect(-E.r * 2.4, -E.r * 2.4, E.r * 4.8, E.r * 4.8);
  g.restore();

  // Fine diamond lattice
  g.strokeStyle = 'rgba(255,214,150,0.06)';
  g.lineWidth = 1;
  g.beginPath();
  for (let x = -H; x < W + H; x += 13) {
    g.moveTo(x, 0);
    g.lineTo(x + H, H);
    g.moveTo(x, H);
    g.lineTo(x + H, 0);
  }
  g.stroke();
  // Paper fiber grain
  for (let i = 0; i < (W * H) / 90; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.08)' : 'rgba(255,220,190,0.06)';
    g.fillRect(Math.random() * W, Math.random() * H, rand(0.6, 1.6), rand(0.6, 1.6));
  }

  // Double gold frame with diamonds at the corners
  const gold = '#dcb46c';
  g.strokeStyle = gold;
  g.lineWidth = 1.8;
  g.beginPath();
  g.roundRect(7, 7, W - 14, H - 14, 9);
  g.stroke();
  g.lineWidth = 0.8;
  g.globalAlpha = 0.7;
  g.beginPath();
  g.roundRect(11.5, 11.5, W - 23, H - 23, 6);
  g.stroke();
  g.globalAlpha = 1;
  g.fillStyle = gold;
  for (const [x, y] of [[11.5, 11.5], [W - 11.5, 11.5], [11.5, H - 11.5], [W - 11.5, H - 11.5]]) {
    g.beginPath();
    g.moveTo(x, y - 4.5);
    g.lineTo(x + 4.5, y);
    g.lineTo(x, y + 4.5);
    g.lineTo(x - 4.5, y);
    g.closePath();
    g.fill();
  }

  // Emblem: gold ring, eight-petal flower
  g.save();
  g.translate(E.x, E.y);
  const R = E.r;
  const ring = g.createLinearGradient(-R, -R, R, R);
  ring.addColorStop(0, '#f6d898');
  ring.addColorStop(0.5, '#c89848');
  ring.addColorStop(1, '#f0cd84');
  g.fillStyle = ring;
  g.beginPath();
  g.arc(0, 0, R, 0, TAU);
  g.fill();
  g.fillStyle = '#7a2e27';
  g.beginPath();
  g.arc(0, 0, R * 0.86, 0, TAU);
  g.fill();
  g.strokeStyle = 'rgba(240,200,130,0.6)';
  g.lineWidth = 1;
  g.setLineDash([2, 3]);
  g.beginPath();
  g.arc(0, 0, R * 0.78, 0, TAU);
  g.stroke();
  g.setLineDash([]);
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    const pet = g.createLinearGradient(0, 0, Math.cos(a) * R * 0.6, Math.sin(a) * R * 0.6);
    pet.addColorStop(0, '#f7d690');
    pet.addColorStop(1, '#c99445');
    g.fillStyle = pet;
    g.beginPath();
    g.ellipse(Math.cos(a) * R * 0.36, Math.sin(a) * R * 0.36, R * 0.3, R * 0.12, a, 0, TAU);
    g.fill();
  }
  g.fillStyle = '#7a2e27';
  g.beginPath();
  g.arc(0, 0, R * 0.17, 0, TAU);
  g.fill();
  g.fillStyle = '#f2cf86';
  g.beginPath();
  g.arc(0, 0, R * 0.1, 0, TAU);
  g.fill();
  g.restore();
  // Auspicious clouds: curling cloud lines on both sides
  g.strokeStyle = 'rgba(232,192,118,0.75)';
  g.lineWidth = 1.6;
  g.lineCap = 'round';
  for (const s of [-1, 1]) {
    const x = E.x + s * R * 1.75;
    const y = E.y + R * 0.15;
    if (x - R * 0.6 < 14 || x + R * 0.7 > W - 14) continue;
    if (x + R * 0.7 > S.x - 8 && x - R * 0.6 < S.x + S.w + 8 && y + R * 0.3 > S.y - 8 && y - R * 0.4 < S.y + S.h + 8) continue;
    g.beginPath();
    g.arc(x, y, R * 0.22, Math.PI * 0.2, Math.PI * 1.7);
    g.stroke();
    g.beginPath();
    g.arc(x + s * R * 0.34, y + R * 0.08, R * 0.15, Math.PI * 1.1, Math.PI * 2.6);
    g.stroke();
    g.beginPath();
    g.moveTo(x - R * 0.5, y + R * 0.24);
    g.lineTo(x + R * 0.6, y + R * 0.24);
    g.stroke();
  }

  // Decorative row of small dots
  if (L.band) {
    const { x0, x1, y } = L.band;
    const n = Math.max(3, Math.round((x1 - x0) / 18));
    for (let i = 0; i <= n; i++) {
      const x = lerp(x0, x1, i / n);
      g.fillStyle = gold;
      g.globalAlpha = i % 2 ? 0.55 : 0.9;
      g.beginPath();
      if (i % 2) g.arc(x, y, 2.2, 0, TAU);
      else {
        g.moveTo(x, y - 4);
        g.lineTo(x + 4, y);
        g.lineTo(x, y + 4);
        g.lineTo(x - 4, y);
      }
      g.fill();
    }
    g.globalAlpha = 1;
  }

  // Scratch area border
  g.strokeStyle = gold;
  g.lineWidth = 1.4;
  g.beginPath();
  g.roundRect(S.x - 5, S.y - 5, S.w + 10, S.h + 10, 12);
  g.stroke();

  // ---- Colorful artwork under the scratch area ----
  g.save();
  g.beginPath();
  g.roundRect(S.x, S.y, S.w, S.h, 8);
  g.clip();
  const cream = g.createLinearGradient(S.x, S.y, S.x, S.y + S.h);
  cream.addColorStop(0, '#f7ecd4');
  cream.addColorStop(1, '#ecd9b6');
  g.fillStyle = cream;
  g.fillRect(S.x, S.y, S.w, S.h);
  const scx = S.x + S.w / 2;
  const scy = S.y + S.h / 2;
  const sf = Math.hypot(S.w, S.h);
  for (let i = 0; i < 28; i += 2) {
    g.beginPath();
    g.moveTo(scx, scy);
    g.arc(scx, scy, sf, (i / 28) * TAU, ((i + 1) / 28) * TAU);
    g.closePath();
    g.fillStyle = 'rgba(238,182,104,0.22)';
    g.fill();
  }
  // Confetti
  const conf = ['#d9786b', '#7fae74', '#6f9fc0', '#e7a24f', '#a585bd', '#e6c25a'];
  const n = Math.round((S.w * S.h) / 520);
  for (let i = 0; i < n; i++) {
    const x = S.x + Math.random() * S.w;
    const y = S.y + Math.random() * S.h;
    const c = conf[i % conf.length];
    const s = rand(2.2, 4.6);
    g.save();
    g.translate(x, y);
    g.rotate(rand(0, TAU));
    g.fillStyle = c;
    g.strokeStyle = c;
    g.lineWidth = 1.6;
    g.lineCap = 'round';
    g.globalAlpha = 0.85;
    const t = i % 4;
    g.beginPath();
    if (t === 0) {
      g.arc(0, 0, s * 0.7, 0, TAU);
      g.fill();
    } else if (t === 1) {
      g.rect(-s, -s * 0.45, s * 2, s * 0.9);
      g.fill();
    } else if (t === 2) {
      g.moveTo(0, -s);
      g.lineTo(s * 0.9, s * 0.7);
      g.lineTo(-s * 0.9, s * 0.7);
      g.closePath();
      g.fill();
    } else {
      g.moveTo(-s * 1.4, 0);
      g.bezierCurveTo(-s * 0.7, -s, -s * 0.3, s, s * 0.4, 0);
      g.quadraticCurveTo(s * 0.9, -s * 0.6, s * 1.4, 0);
      g.stroke();
    }
    g.restore();
  }
  // Three symbols
  for (const ic of icons) {
    g.save();
    g.translate(ic.x, ic.y);
    g.fillStyle = 'rgba(120,70,20,0.18)';
    g.beginPath();
    g.arc(1.5, 2.5, ic.sz * 0.5, 0, TAU);
    g.fill();
    plate(g, ic.sz * 0.5);
    g.restore();
    drawIcon(g, kind, ic.x, ic.y, ic.sz);
  }
  g.restore();
  g.restore();
}

// Silver coating: metallic gradient, fine brush lines, embossed rings, grain, beveled edge
function drawSilver(g, w, h) {
  g.beginPath();
  g.roundRect(0, 0, w, h, 8);
  g.save();
  g.clip();
  const m = g.createLinearGradient(0, 0, w, h);
  m.addColorStop(0, '#bdbcb7');
  m.addColorStop(0.3, '#a2a19c');
  m.addColorStop(0.48, '#d2d1cc');
  m.addColorStop(0.62, '#a4a39e');
  m.addColorStop(1, '#8e8d88');
  g.fillStyle = m;
  g.fillRect(0, 0, w, h);
  g.lineWidth = 0.6;
  for (let i = 0; i < (w + h) * 1.6; i++) {
    const y = Math.random() * (h + w * 0.2);
    g.strokeStyle = Math.random() < 0.5 ? `rgba(255,255,255,${rand(0.04, 0.12)})` : `rgba(40,40,38,${rand(0.03, 0.08)})`;
    g.beginPath();
    g.moveTo(-5, y);
    g.lineTo(w + 5, y - w * 0.2);
    g.stroke();
  }
  // Embossing: small rings in a staggered grid, each with a small diamond in the center
  const step = clamp(Math.min(w, h) / 6.5, 18, 30);
  for (let row = 0, y = step / 2; y < h + step; row++, y += step * 0.866) {
    for (let x = (row % 2 ? step / 2 : 0) + step / 4; x < w + step; x += step) {
      const r = step * 0.3;
      g.lineWidth = 1.1;
      g.strokeStyle = 'rgba(255,255,255,0.32)';
      g.beginPath();
      g.arc(x - 0.6, y - 0.6, r, 0, TAU);
      g.stroke();
      g.strokeStyle = 'rgba(55,55,52,0.22)';
      g.beginPath();
      g.arc(x + 0.6, y + 0.6, r, 0, TAU);
      g.stroke();
      g.fillStyle = 'rgba(70,70,66,0.16)';
      g.beginPath();
      g.moveTo(x, y - r * 0.38);
      g.lineTo(x + r * 0.38, y);
      g.lineTo(x, y + r * 0.38);
      g.lineTo(x - r * 0.38, y);
      g.fill();
    }
  }
  for (let i = 0; i < w * h * 0.25; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(30,30,28,0.14)';
    g.fillRect(Math.random() * w, Math.random() * h, 0.7, 0.7);
  }
  g.restore();
  const bev = g.createLinearGradient(0, 0, w, h);
  bev.addColorStop(0, 'rgba(255,255,255,0.55)');
  bev.addColorStop(0.5, 'rgba(255,255,255,0)');
  bev.addColorStop(1, 'rgba(30,30,28,0.45)');
  g.strokeStyle = bev;
  g.lineWidth = 1.6;
  g.beginPath();
  g.roundRect(0.8, 0.8, w - 1.6, h - 1.6, 7.5);
  g.stroke();
}

// Coin: brass color, outer rim, small embossed five-petal flower in the middle
function drawCoin(g, r) {
  const face = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r);
  face.addColorStop(0, '#f1d595');
  face.addColorStop(0.6, '#c39a52');
  face.addColorStop(1, '#8e6a33');
  g.fillStyle = face;
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.fill();
  g.lineWidth = r * 0.06;
  g.strokeStyle = 'rgba(255,240,200,0.55)';
  g.beginPath();
  g.arc(0, 0, r * 0.8, Math.PI * 0.9, Math.PI * 1.8);
  g.stroke();
  g.strokeStyle = 'rgba(90,60,20,0.45)';
  g.beginPath();
  g.arc(0, 0, r * 0.8, -Math.PI * 0.2, Math.PI * 0.8);
  g.stroke();
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * TAU) / 5;
    g.fillStyle = 'rgba(110,76,30,0.4)';
    g.beginPath();
    g.ellipse(Math.cos(a) * r * 0.27 + 0.6, Math.sin(a) * r * 0.27 + 0.6, r * 0.17, r * 0.12, a, 0, TAU);
    g.fill();
    g.fillStyle = 'rgba(255,236,190,0.5)';
    g.beginPath();
    g.ellipse(Math.cos(a) * r * 0.27, Math.sin(a) * r * 0.27, r * 0.15, r * 0.1, a, 0, TAU);
    g.fill();
  }
  g.strokeStyle = '#7a5a2a';
  g.lineWidth = Math.max(1, r * 0.05);
  g.beginPath();
  g.arc(0, 0, r - g.lineWidth / 2, 0, TAU);
  g.stroke();
}

export default {
  id: 'scratch-card',
  label: 'Scratch card',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="34" height="28" rx="4"/><path d="M10 30l5-7 4 5 5-7 4 5 4-4" opacity=".55"/><circle cx="37" cy="13" r="7.5"/><circle cx="37" cy="13" r="3" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const bottom = 24 + safeInsets().bottom;
    const kind = ICONS[Math.floor(Math.random() * ICONS.length)];

    /* ---------- World size: set on entry, then only scaled or rotated 90 degrees ---------- */
    const availW = () => v.w - SIDE * 2;
    const availH = () => v.h - TOP - bottom;
    const aw0 = availW();
    const ah0 = availH();
    const portrait = ah0 > aw0 * 1.05;
    let W;
    let H;
    if (portrait) {
      W = Math.min(aw0 * 0.94, 400);
      H = W * 1.45;
      if (H > ah0 * 0.94) {
        H = ah0 * 0.94;
        W = H / 1.45;
      }
    } else {
      H = Math.min(ah0 * 0.9, 430);
      W = H * 1.55;
      if (W > aw0 * 0.92) {
        W = aw0 * 0.92;
        H = W / 1.55;
      }
    }
    W = Math.round(W);
    H = Math.round(H);
    const L = { W, H };
    if (portrait) {
      L.S = { x: W * 0.075, y: H * 0.375, w: W * 0.85, h: H * 0.47 };
      L.E = { x: W / 2, y: H * 0.19, r: Math.min(W * 0.16, H * 0.11) };
      L.band = { x0: W * 0.2, x1: W * 0.8, y: H * 0.915 };
    } else {
      L.S = { x: W * 0.37, y: H * 0.13, w: W * 0.56, h: H * 0.74 };
      L.E = { x: W * 0.185, y: H * 0.45, r: Math.min(W * 0.11, H * 0.24) };
      L.band = { x0: W * 0.07, x1: W * 0.3, y: H * 0.85 };
    }
    const S = L.S;
    const isz = Math.min(S.w * 0.28, S.h * 0.66);
    L.icons = [-1, 0, 1].map((i) => ({ x: S.x + S.w / 2 + i * S.w * 0.31, y: S.y + S.h / 2, sz: isz }));
    const br = clamp(Math.min(S.w, S.h) * 0.085, 12, 24); // Radius of one coin scrape

    let k = 1;
    let rot = false;
    let cx = 0;
    let cy = 0;
    const fitK = () => {
      const aw = availW();
      const ah = availH();
      return { k0: Math.min(1.2, aw / (W + 16), ah / (H + 16)), k1: Math.min(1.2, aw / (H + 16), ah / (W + 16)), ah };
    };
    const RES = clamp(v.dpr * Math.min(1.3, fitK().k0), 1, 2);

    // Offscreen canvases: card face, silver coating, coating shadow (low-res), fallen flakes
    const mk = (w, h, s) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(w * s));
      c.height = Math.max(1, Math.ceil(h * s));
      const g = c.getContext('2d');
      g.setTransform(s, 0, 0, s, 0, 0);
      return [c, g];
    };
    const [cardC, cardG] = mk(W + P * 2, H + P * 2, RES);
    cardG.translate(P, P);
    drawCard(cardG, L, kind);
    const [silC, silG] = mk(S.w, S.h, RES);
    drawSilver(silG, S.w, S.h);
    const [texC] = mk(S.w, S.h, RES);
    texC.getContext('2d').drawImage(silC, 0, 0);
    const speckPat = silG.createPattern(texC, 'no-repeat');
    speckPat.setTransform(new DOMMatrix().scale(1 / RES));
    const SH = 0.4;
    const [shC, shG] = mk(S.w, S.h, RES * SH);
    shG.fillStyle = '#000';
    shG.beginPath();
    shG.roundRect(0, 0, S.w, S.h, 8);
    shG.fill();
    const [debC, debG] = mk(W + M * 2, H + M * 2, RES);
    debG.translate(M, M);
    silG.globalCompositeOperation = 'destination-out';
    shG.globalCompositeOperation = 'destination-out';

    // Coverage grid (scratch area only)
    const CS = br * 0.5;
    const GX = Math.ceil(S.w / CS);
    const GY = Math.ceil(S.h / CS);
    const clean = new Uint8Array(GX * GY);
    let cleanCount = 0;

    let removeHint = null;
    let touched = false;
    let dirty = true;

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

    const layout = () => {
      const { k0, k1, ah } = fitK();
      rot = k1 > k0 * 1.15;
      k = Math.max(0.2, rot ? k1 : k0);
      cx = v.w / 2;
      cy = TOP + ah / 2;
      dirty = true;
      if (!touched) {
        removeHint?.();
        const a = toScreen(S.x + S.w * 0.2, S.y + S.h * 0.5);
        const b = toScreen(S.x + S.w * 0.8, S.y + S.h * 0.5);
        removeHint = api.hint({ x: a.x, y: a.y, toX: b.x, toY: b.y });
      }
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Sound ---------- */
    let ac = null;
    let out = null;
    let B = null;
    let rub = null;
    let voices = 0;
    const ensureAudio = () => {
      if (rub) return;
      ac = audioContext();
      out = audioOut();
      B = buffers(ac);
      rub = rubVoice(ac, out, B);
    };
    // Very short noise grains: flakes, shattering
    const grain = (freq, gain, decay, when = 0, cap = 14) => {
      if (!ac || ac.state !== 'running' || voices >= cap) return;
      voices++;
      const t0 = ac.currentTime + when;
      const s = ac.createBufferSource();
      s.buffer = B.white;
      const f = ac.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = 2.2;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + 0.0007);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
      s.connect(f).connect(g).connect(out);
      s.start(t0, Math.random() * 0.9);
      s.stop(t0 + decay + 0.02);
      s.onended = () => {
        voices--;
        g.disconnect();
      };
    };
    const powAmp = (lo, hi) => lo * (hi / lo) ** (Math.random() ** 1.6);

    /* ---------- Scratching ---------- */
    const flakes = [];
    let debrisAlpha = 1;
    let gained = 0; // Cells newly scratched this frame
    let onSilver = 0;

    const markClean = (x, y) => {
      const lx = x - S.x;
      const ly = y - S.y;
      const r2 = br * br;
      const i0 = Math.max(0, Math.floor((lx - br) / CS));
      const i1 = Math.min(GX - 1, Math.floor((lx + br) / CS));
      const j0 = Math.max(0, Math.floor((ly - br) / CS));
      const j1 = Math.min(GY - 1, Math.floor((ly + br) / CS));
      let n = 0;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const id = j * GX + i;
          if (clean[id]) continue;
          const px = (i + 0.5) * CS - lx;
          const py = (j + 0.5) * CS - ly;
          if (px * px + py * py <= r2) {
            clean[id] = 1;
            n++;
          }
        }
      }
      cleanCount += n;
      return n;
    };

    const inS = (x, y, pad = 0) => x > S.x - pad && x < S.x + S.w + pad && y > S.y - pad && y < S.y + S.h + pad;
    const inCard = (p) => p.x > 0 && p.y > 0 && p.x < W && p.y < H;

    const drawFlake = (g, f) => {
      g.save();
      g.translate(f.x, f.y);
      g.rotate(f.a);
      g.beginPath();
      f.pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      g.closePath();
      g.fillStyle = `rgb(${f.shade},${f.shade},${f.shade - 4})`;
      g.fill();
      g.strokeStyle = 'rgba(40,40,38,0.35)';
      g.lineWidth = 0.4;
      g.stroke();
      g.restore();
    };
    const settle = (f) => drawFlake(debG, f);

    const spawnFlakes = (x, y, dx, dy, n) => {
      for (let i = 0; i < n; i++) {
        const a = Math.atan2(dy, dx) + rand(-1.1, 1.1);
        const sp = rand(30, 150);
        const s = rand(1.2, 3.4);
        const pts = [];
        const m = 4 + (Math.random() < 0.5 ? 1 : 0);
        for (let q = 0; q < m; q++) {
          const aa = (q / m) * TAU + rand(-0.4, 0.4);
          const rr = s * rand(0.55, 1);
          pts.push([Math.cos(aa) * rr, Math.sin(aa) * rr]);
        }
        flakes.push({
          x: x + Math.cos(a) * br * 0.7 + rand(-2, 2),
          y: y + Math.sin(a) * br * 0.7 + rand(-2, 2),
          vx: Math.cos(a) * sp + dx * 0.15,
          vy: Math.sin(a) * sp + dy * 0.15,
          a: rand(0, TAU),
          va: rand(-12, 12),
          pts,
          shade: Math.round(rand(150, 215)),
        });
      }
      while (flakes.length > 180) settle(flakes.shift());
    };

    // One scrape: a main circle plus a few notches, occasionally leaving a few flakes of coating behind
    const scrape = (x, y) => {
      const lx = x - S.x;
      const ly = y - S.y;
      const r = br * rand(0.86, 1);
      silG.beginPath();
      silG.arc(lx, ly, r, 0, TAU);
      for (let i = 0; i < 2; i++) {
        const a = rand(0, TAU);
        const ex = lx + Math.cos(a) * br * 0.8;
        const ey = ly + Math.sin(a) * br * 0.8;
        const er = br * rand(0.25, 0.42);
        silG.moveTo(ex + er, ey);
        silG.arc(ex, ey, er, 0, TAU);
      }
      silG.fill();
      shG.beginPath();
      shG.arc(lx, ly, r * 0.98, 0, TAU);
      shG.fill();
      if (Math.random() < 0.3) {
        silG.globalCompositeOperation = 'source-over';
        silG.fillStyle = speckPat;
        const a = rand(0, TAU);
        const d = rand(0.2, 0.75) * br;
        silG.beginPath();
        silG.arc(lx + Math.cos(a) * d, ly + Math.sin(a) * d, rand(0.6, 1.5), 0, TAU);
        silG.fill();
        silG.globalCompositeOperation = 'destination-out';
        silG.fillStyle = '#000';
      }
      return markClean(x, y);
    };

    let pid = null;
    let last = null; // World coordinates
    let ptr = null; // Screen coordinates
    let lastT = 0;
    let speed = 0;
    let dir = { x: 1, y: 0 };
    let tickAcc = 0;
    let buzzT = 0;
    let phase = 'play'; // play → break → shine
    let t = 0;
    let doneTimer = 0;
    const timers = [];
    const chunks = [];
    let glow = 0;

    const sweep = (a, b) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len > 0.5) dir = { x: dx / len, y: dy / len };
      const n = Math.max(1, Math.ceil(len / (br * 0.32)));
      let got = 0;
      let over = 0;
      for (let s = 1; s <= n; s++) {
        const x = lerp(a.x, b.x, s / n);
        const y = lerp(a.y, b.y, s / n);
        if (inS(x, y, br * 0.6)) {
          const g = scrape(x, y);
          got += g;
          over++;
          if (g && Math.random() < 0.75) spawnFlakes(x, y, dx * 4, dy * 4, Math.min(2, g));
        } else if (x > 4 && y > 4 && x < W - 4 && y < H - 4 && len > 0.5) {
          // Scraping the printed surface leaves a very faint scuff
          cardG.strokeStyle = 'rgba(255,230,200,0.035)';
          cardG.lineWidth = br * 1.2;
          cardG.lineCap = 'round';
          cardG.beginPath();
          cardG.moveTo(lerp(a.x, b.x, (s - 1) / n), lerp(a.y, b.y, (s - 1) / n));
          cardG.lineTo(x, y);
          cardG.stroke();
        }
      }
      onSilver = over ? (got ? 1 : 0.45) : (inCard(b) ? 0.25 : 0);
      gained += got;
      dirty = true;
    };

    const finish = () => {
      phase = 'break';
      t = 0;
      const origin = last ?? { x: S.x + S.w / 2, y: S.y + S.h / 2 };
      const pts = [];
      const cs = clamp(Math.min(S.w, S.h) / 6, 16, 32);
      const nx = Math.ceil(S.w / cs);
      const ny = Math.ceil(S.h / cs);
      const sx = S.w / nx;
      const sy = S.h / ny;
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const jx = i === 0 || i === nx ? 0 : rand(-0.3, 0.3) * sx;
          const jy = j === 0 || j === ny ? 0 : rand(-0.3, 0.3) * sy;
          pts.push([i * sx + jx, j * sy + jy]);
        }
      }
      const V = (i, j) => pts[j * (nx + 1) + i];
      // Whether any coating remains near this piece
      const left = (x0, y0, x1, y1) => {
        const i0 = Math.max(0, Math.floor(x0 / CS));
        const i1 = Math.min(GX - 1, Math.floor(x1 / CS));
        const j0 = Math.max(0, Math.floor(y0 / CS));
        const j1 = Math.min(GY - 1, Math.floor(y1 / CS));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!clean[j * GX + i]) return true;
        return Math.random() < 0.18; // Scratched areas still shed a few stray flakes
      };
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const q = [V(i, j), V(i + 1, j), V(i + 1, j + 1), V(i, j + 1)];
          const tris = Math.random() < 0.5 ? [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] : [[q[0], q[1], q[3]], [q[1], q[2], q[3]]];
          for (const tri of tris) {
            const xs = tri.map((p) => p[0]);
            const ys = tri.map((p) => p[1]);
            const x0 = Math.min(...xs);
            const y0 = Math.min(...ys);
            const x1 = Math.max(...xs);
            const y1 = Math.max(...ys);
            if (!left(x0, y0, x1, y1)) continue;
            const [c, g] = mk(x1 - x0 + 2, y1 - y0 + 2, RES);
            g.translate(1 - x0, 1 - y0);
            g.beginPath();
            tri.forEach((p, n) => (n ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
            g.closePath();
            g.clip();
            g.drawImage(silC, 0, 0, S.w, S.h);
            const mx = S.x + (x0 + x1) / 2;
            const my = S.y + (y0 + y1) / 2;
            const ox = mx - origin.x;
            const oy = my - origin.y;
            const od = Math.hypot(ox, oy) || 1;
            chunks.push({
              c,
              x: S.x + x0 - 1,
              y: S.y + y0 - 1,
              w: x1 - x0 + 2,
              h: y1 - y0 + 2,
              mx,
              my,
              delay: (od / Math.hypot(S.w, S.h)) * 0.28 + rand(0, 0.06),
              vx: (ox / od) * rand(40, 110) + rand(-20, 20),
              vy: (oy / od) * rand(40, 110) - rand(30, 90),
              va: rand(-5, 5),
            });
          }
        }
      }
      // Shattering sound: a burst of small grains with power-law sizes
      for (let i = 0; i < 34; i++) grain(rand(2200, 6500), powAmp(0.04, 0.5), rand(0.004, 0.014), rand(0, 0.36) ** 1.3, 44);
      api.sfx.swish({ dur: 0.55, gain: 0.32, from: 900, to: 4200 });
      api.haptic([10, 30, 8]);
      rub?.set(0, 3000, 1);
      for (const f of flakes) settle(f);
      flakes.length = 0;
    };

    const maybeFinish = () => {
      if (phase === 'play' && cleanCount >= clean.length * GOAL) {
        pid = null;
        finish();
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        ptr = { x: p.x, y: p.y };
        if (pid !== null || phase !== 'play') return;
        pid = p.id;
        ensureAudio();
        if (!touched) {
          touched = true;
          removeHint?.();
          removeHint = null;
        }
        lastT = e.timeStamp;
        last = toWorld(p);
        speed = 0;
        sweep(last, last);
        if (onSilver >= 1) {
          grain(rand(3000, 4200), 0.35, 0.012);
          api.haptic(6);
        }
        maybeFinish();
      },
      move(p, held, e) {
        if (held || e.pointerType === 'mouse') {
          ptr = { x: p.x, y: p.y };
          dirty = true;
        }
        if (!held || p.id !== pid || phase !== 'play') return;
        const dt = Math.max(1, e.timeStamp - lastT) / 1000;
        lastT = e.timeStamp;
        const w = toWorld(p);
        const inst = (Math.hypot(w.x - last.x, w.y - last.y) * k) / dt;
        speed = lerp(speed, Math.min(inst, 3000), 0.3);
        sweep(last, w);
        last = w;
        maybeFinish();
      },
      up(p, e) {
        if (p.id !== pid) return;
        pid = null;
        if (e.pointerType !== 'mouse') ptr = null;
        dirty = true;
      },
    });
    const onLeave = (e) => {
      if (e.pointerType === 'mouse' && pid === null) {
        ptr = null;
        dirty = true;
      }
    };
    v.canvas.addEventListener('pointerleave', onLeave);

    /* ---------- Drawing ---------- */
    const drawCoinAt = () => {
      if (!ptr || phase !== 'play') return;
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      const r = clamp(br * k * 1.4, 19, 38);
      ctx.save();
      ctx.translate(ptr.x, ptr.y);
      if (pid !== null) {
        // Held at an angle, with the lower edge at the scraping point
        const tilt = clamp(dir.x * 0.25, -0.25, 0.25);
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.beginPath();
        ctx.ellipse(r * 0.15, r * 0.05, r * 0.9, r * 0.22, -0.3, 0, TAU);
        ctx.fill();
        ctx.rotate(-0.42 + tilt);
        ctx.translate(0, -r * 0.48);
        ctx.fillStyle = '#6e5126';
        ctx.beginPath();
        ctx.ellipse(0, r * 0.1, r, r * 0.5, 0, 0, TAU);
        ctx.fill();
        ctx.scale(1, 0.5);
        drawCoin(ctx, r);
      } else {
        // Lifted and hovering above the card
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath();
        ctx.ellipse(r * 0.35, r * 0.5, r * 0.95, r * 0.8, 0, 0, TAU);
        ctx.fill();
        ctx.translate(0, -r * 0.1);
        ctx.scale(1, 0.92);
        ctx.fillStyle = '#6e5126';
        ctx.beginPath();
        ctx.arc(0, r * 0.12, r, 0, TAU);
        ctx.fill();
        drawCoin(ctx, r);
      }
      ctx.restore();
    };

    const draw = () => {
      const d = v.dpr;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      v.clear();
      setWorld();
      ctx.drawImage(cardC, -P, -P, W + P * 2, H + P * 2);

      // Symbols light up
      if (glow > 0) {
        for (let i = 0; i < 3; i++) {
          const ic = L.icons[i];
          const q = clamp((glow - i * 0.14) / 0.5, 0, 1);
          if (q <= 0) continue;
          const pop = reducedMotion ? 1 : 1 + 0.16 * Math.sin(Math.PI * Math.min(1, q * 1.4)) * (1 - q * 0.4);
          const halo = ctx.createRadialGradient(ic.x, ic.y, ic.sz * 0.2, ic.x, ic.y, ic.sz * 0.85);
          halo.addColorStop(0, `rgba(255,226,150,${0.55 * q})`);
          halo.addColorStop(1, 'rgba(255,226,150,0)');
          ctx.fillStyle = halo;
          ctx.fillRect(ic.x - ic.sz, ic.y - ic.sz, ic.sz * 2, ic.sz * 2);
          ctx.save();
          ctx.translate(ic.x, ic.y);
          ctx.scale(pop, pop);
          plate(ctx, ic.sz * 0.5);
          ctx.restore();
          drawIcon(ctx, kind, ic.x, ic.y, ic.sz * pop);
          // Sparkle: small four-pointed star
          if (!reducedMotion && q < 1) {
            for (let s = 0; s < 3; s++) {
              const a = i * 2.1 + s * 2.2;
              const rr = ic.sz * (0.48 + 0.2 * q);
              const sx = ic.x + Math.cos(a) * rr;
              const sy = ic.y + Math.sin(a) * rr;
              const sz = ic.sz * 0.09 * Math.sin(Math.PI * q);
              ctx.fillStyle = 'rgba(255,248,220,0.95)';
              ctx.beginPath();
              ctx.moveTo(sx, sy - sz * 2);
              ctx.quadraticCurveTo(sx, sy, sx + sz * 2, sy);
              ctx.quadraticCurveTo(sx, sy, sx, sy + sz * 2);
              ctx.quadraticCurveTo(sx, sy, sx - sz * 2, sy);
              ctx.quadraticCurveTo(sx, sy, sx, sy - sz * 2);
              ctx.fill();
            }
          }
        }
      }

      if (phase === 'play') {
        ctx.globalAlpha = 0.5;
        ctx.drawImage(shC, S.x + 0.9, S.y + 1.4, S.w, S.h);
        ctx.globalAlpha = 1;
        ctx.drawImage(silC, S.x, S.y, S.w, S.h);
      }
      if (debrisAlpha > 0) {
        ctx.globalAlpha = debrisAlpha;
        ctx.drawImage(debC, -M, -M, W + M * 2, H + M * 2);
        ctx.globalAlpha = 1;
      }
      for (const f of flakes) drawFlake(ctx, f);

      // Broken coating: lifts, spins and drifts away in the wind
      for (const c of chunks) {
        const q = clamp((t - c.delay) / 0.75, 0, 1);
        if (q >= 1) continue;
        const e = ease.outCubic(q);
        ctx.save();
        if (reducedMotion) {
          ctx.globalAlpha = 1 - q;
          ctx.drawImage(c.c, c.x, c.y, c.w, c.h);
        } else {
          const s = 1 + 0.22 * e;
          ctx.translate(c.mx + c.vx * e * 0.9, c.my + c.vy * e * 0.9);
          ctx.rotate(c.va * e * 0.4);
          ctx.scale(s, s);
          ctx.globalAlpha = 1 - q ** 2;
          ctx.drawImage(c.c, c.x - c.mx, c.y - c.my, c.w, c.h);
        }
        ctx.restore();
      }
      drawCoinAt();
    };

    /* ---------- Loop ---------- */
    const stopLoop = loop((dt) => {
      const held = pid !== null;
      speed *= Math.exp(-dt * (held ? 5 : 14));
      let anim = false;

      if (phase === 'play') {
        if (rub) {
          const sp = clamp(speed / 1400, 0, 1);
          const lv = held ? Math.sqrt(sp) * (0.25 + 0.75 * onSilver) * 1.1 : 0;
          rub.set(lv, 3000 + 3000 * sp, 0.75 + sp * 0.7);
        }
        // Small ticks for falling flakes: the more cells scratched this frame, the denser they get
        if (gained) {
          tickAcc += gained * 0.7;
          buzzT -= dt;
          if (buzzT <= 0) {
            api.haptic(4);
            buzzT = 0.09;
          }
        }
        const nt = Math.min(4, Math.floor(tickAcc));
        tickAcc = Math.min(6, tickAcc - nt);
        for (let i = 0; i < nt; i++) grain(rand(4500, 8500), powAmp(0.03, 0.3), rand(0.003, 0.007), rand(0, 0.03));
        gained = 0;
      } else if (phase !== 'gone') {
        t += dt;
        anim = true;
        debrisAlpha = Math.max(0, 1 - t / 0.45);
        glow = Math.max(0, (t - 0.3) / 0.55);
        if (phase === 'break' && t > 0.3) {
          phase = 'shine';
          [0, 1, 2].forEach((i) => timers.push(setTimeout(() => api.sfx.note(i * 2 + 2, { gain: 0.5 }), i * 110)));
          doneTimer = setTimeout(() => api.done(), 520);
        }
        if (t > 1.6) {
          anim = false;
          phase = 'gone';
          glow = 1.2;
          dirty = true;
        }
      }

      // Flakes slide briefly on the table, then stop
      for (let i = flakes.length - 1; i >= 0; i--) {
        const f = flakes[i];
        const damp = Math.exp(-dt * 7);
        f.vx *= damp;
        f.vy *= damp;
        f.va *= damp;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.a += f.va * dt;
        if (Math.abs(f.vx) + Math.abs(f.vy) < 6) {
          settle(f);
          flakes.splice(i, 1);
        }
      }
      if (flakes.length) anim = true;

      if (!dirty && !anim) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      timers.forEach(clearTimeout);
      stopLoop();
      offPointer();
      offResize();
      v.canvas.removeEventListener('pointerleave', onLeave);
      removeHint?.();
      rub?.stop();
      v.destroy();
    };
  },
};
