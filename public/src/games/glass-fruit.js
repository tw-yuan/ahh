import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, seeded, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';
import { World, Vec2, Polygon, Circle, Edge } from '../../vendor/planck-1.5.1.mjs';

// Glass fruit slicing: a clear glass fruit sits on a cutting board. Swipe to cut along your stroke, and the slices slide apart and topple.
// Once a fruit is cut into six or more slices, it is cleared and the next one appears, three in total. A tap also makes a straight cut.

const TOP = 76;
const GRAV = 28;
const STEP = 1 / 120;
const BW = 1.9; // cutting board half-width (world units; fruit radius is about 1)
const GOAL = 6;
const ROUNDS = 3;
const KINDS = ['berry', 'kiwi', 'orange', 'melon', 'coconut'];

/* ---------- Custom synthesis ---------- */
let live = 0;
const AC = () => { const a = audioContext(); return a.state === 'running' ? a : null; };
const take = (sec) => { if (live >= 14) return false; live++; setTimeout(() => live--, sec * 1000 + 60); return true; };
let WN = null;
const white = (a) => {
  if (!WN || WN.sampleRate !== a.sampleRate) {
    WN = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = WN.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return WN;
};
// Exponentially decaying sine mode
function mode(a, t, f, tau, peak) {
  const o = a.createOscillator();
  o.frequency.value = f;
  const g = a.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.0015);
  g.gain.setTargetAtTime(0, t + 0.0015, tau);
  o.connect(g).connect(audioOut());
  o.start(t);
  o.stop(t + tau * 7 + 0.02);
}
// A short burst of filtered noise
function grain(a, t, type, f, q, peak, dur, attack = 0.0005) {
  const s = a.createBufferSource();
  s.buffer = white(a);
  const fl = a.createBiquadFilter();
  fl.type = type;
  fl.frequency.value = f;
  fl.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
  s.connect(fl).connect(g).connect(audioOut());
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + dur + 0.02);
}
// Glass: the fundamental plus a slightly detuned twin (for shimmer), plus two higher overtones
function glass(a, t, f0, gain, tau) {
  mode(a, t, f0, tau, 0.2 * gain);
  mode(a, t, f0 * 1.0037, tau * 0.9, 0.09 * gain);
  mode(a, t, f0 * 2.32, tau * 0.55, 0.08 * gain);
  if (f0 * 4 < 12000) mode(a, t, f0 * 4.01, tau * 0.3, 0.035 * gain);
}

/* ---------- Geometry ---------- */
const polyArea = (p) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};
const centroid = (p) => {
  let cx = 0;
  let cy = 0;
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const c = a.x * b.y - b.x * a.y;
    s += c;
    cx += (a.x + b.x) * c;
    cy += (a.y + b.y) * c;
  }
  return { x: cx / (3 * s), y: cy / (3 * s) };
};
// Cut a convex polygon with a line, keeping the side where dot(p-o, n) >= 0; cut marks whether the edge starting at this point is a cut face
function clipHalf(poly, ox, oy, nx, ny) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = (a.x - ox) * nx + (a.y - oy) * ny;
    const fb = (b.x - ox) * nx + (b.y - oy) * ny;
    if (fa >= 0) out.push({ x: a.x, y: a.y, cut: a.cut });
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, cut: fa >= 0 ? true : a.cut });
    }
  }
  return out;
}
const inside = (poly, x, y, sgn) => {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) * sgn < 0) return false;
  }
  return true;
};
// Intersection parameter t (0..1) of segment a→b with the polygon boundary
function crossings(poly, ax, ay, bx, by) {
  const ts = [];
  const dx = bx - ax;
  const dy = by - ay;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((p.x - ax) * ey - (p.y - ay) * ex) / den;
    const u = ((p.x - ax) * dy - (p.y - ay) * dx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) ts.push(t);
  }
  return ts.sort((m, n) => m - n);
}

/* ---------- Fruit shapes and textures (local coords, radius about 1, y down) ---------- */
function outline(kind) {
  const N = 44;
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    if (kind === 'berry') pts.push({ x: 1.1 * c, y: 0.95 * s * (1 - 0.58 * ((1 + c) / 2) ** 2.2) });
    else if (kind === 'kiwi') pts.push({ x: 1.1 * c, y: 0.8 * s });
    else if (kind === 'melon') pts.push({ x: 1.18 * c, y: 0.9 * s });
    else if (kind === 'coconut') pts.push({ x: 1.0 * c * (1 + 0.03 * Math.cos(3 * t)), y: 0.95 * s * (1 + 0.025 * Math.sin(2 * t)) });
    else pts.push({ x: 0.98 * c, y: 0.98 * s });
  }
  const c = centroid(pts);
  return pts.map((p) => ({ x: p.x - c.x, y: p.y - c.y, cut: false }));
}

const ellipseFill = (g, rx, ry, stops, fx = 0, fy = 0) => {
  g.save();
  g.scale(rx, ry);
  const gr = g.createRadialGradient(fx, fy, 0, 0, 0, 1);
  stops.forEach(([o, c]) => gr.addColorStop(o, c));
  g.fillStyle = gr;
  g.beginPath();
  g.arc(0, 0, 1, 0, Math.PI * 2);
  g.fill();
  g.restore();
};
const drop = (g, x, y, ang, len, wid, col) => {
  g.save();
  g.translate(x, y);
  g.rotate(ang);
  g.beginPath();
  g.moveTo(len, 0);
  g.quadraticCurveTo(0, wid, -len * 0.4, 0);
  g.quadraticCurveTo(0, -wid, len, 0);
  g.fillStyle = col;
  g.fill();
  g.restore();
};

function paintFruit(g, kind, poly, rng) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const rx = (maxX - minX) / 2;
  const ry = (maxY - minY) / 2;
  const cx = (maxX + minX) / 2;
  const cy = (maxY + minY) / 2;
  g.save();
  g.beginPath();
  poly.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  g.closePath();
  g.clip();
  g.translate(cx, cy);
  g.lineCap = 'round';

  if (kind === 'berry') {
    ellipseFill(g, rx, ry, [[0, 'rgba(255,128,122,0.93)'], [0.6, 'rgba(226,58,70,0.93)'], [1, 'rgba(150,18,40,0.96)']], -0.25, -0.1);
    // White core and radiating fibers seen through the glass
    g.strokeStyle = 'rgba(255,226,220,0.16)';
    g.lineWidth = 0.014;
    for (let i = 0; i < 34; i++) {
      const x0 = lerp(-0.7, 0.55, rng());
      const up = i % 2 ? 1 : -1;
      const a = up * (Math.PI / 2) + (x0 + 0.1) * 0.9 * up + (rng() - 0.5) * 0.4;
      g.beginPath();
      g.moveTo(x0, 0);
      g.quadraticCurveTo(x0 + Math.cos(a) * 0.25, Math.sin(a) * 0.35, x0 + Math.cos(a) * 1.1, Math.sin(a) * 1.1);
      g.stroke();
    }
    g.save();
    g.translate(-0.12, 0);
    ellipseFill(g, 0.75, 0.2, [[0, 'rgba(255,236,230,0.7)'], [0.6, 'rgba(255,200,196,0.35)'], [1, 'rgba(255,190,190,0)']]);
    g.restore();
    // Surface seeds: staggered and set in small pits
    const path = new Path2D();
    poly.forEach((p, i) => (i ? path.lineTo(p.x - cx, p.y - cy) : path.moveTo(p.x - cx, p.y - cy)));
    for (let row = -6; row <= 6; row++) {
      for (let col = -7; col <= 7; col++) {
        const x = col * 0.17 + (row % 2 ? 0.085 : 0) + (rng() - 0.5) * 0.04;
        const y = row * 0.15 + (rng() - 0.5) * 0.04;
        if (x < minX - cx + 0.32) continue;
        if (!g.isPointInPath(path, (x * 1.08) * g.getTransform().a + g.getTransform().e, (y * 1.1) * g.getTransform().d + g.getTransform().f)) continue;
        const edge = Math.min(1, Math.hypot(x / rx, y / ry));
        g.save();
        g.translate(x, y);
        g.rotate(Math.atan2(y, x) * 0.3);
        g.scale(1 - edge * 0.45, 1);
        g.beginPath();
        g.ellipse(0.006, 0.006, 0.046, 0.03, 0, 0, Math.PI * 2);
        g.fillStyle = 'rgba(120,10,24,0.45)';
        g.fill();
        g.beginPath();
        g.ellipse(0, 0, 0.032, 0.019, 0, 0, Math.PI * 2);
        g.fillStyle = 'rgba(246,208,114,0.95)';
        g.fill();
        g.beginPath();
        g.arc(-0.01, -0.006, 0.007, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,255,240,0.9)';
        g.fill();
        g.restore();
      }
    }
    // Stem at the left end
    const bx = minX - cx + 0.02;
    for (let i = 0; i < 7; i++) {
      const a = lerp(-1.25, 1.25, i / 6);
      const len = 0.42 + rng() * 0.12;
      g.save();
      g.translate(bx, 0);
      g.rotate(a);
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(len * 0.5, -0.11, len, 0);
      g.quadraticCurveTo(len * 0.5, 0.11, 0, 0);
      g.fillStyle = 'rgba(112,170,92,0.88)';
      g.fill();
      g.strokeStyle = 'rgba(200,236,170,0.55)';
      g.lineWidth = 0.012;
      g.beginPath();
      g.moveTo(0.02, 0);
      g.lineTo(len * 0.85, 0);
      g.stroke();
      g.restore();
    }
    g.save();
    g.translate(bx, 0);
    ellipseFill(g, 0.1, 0.12, [[0, 'rgba(150,200,120,0.95)'], [1, 'rgba(90,140,70,0.9)']]);
    g.restore();
  } else if (kind === 'kiwi') {
    ellipseFill(g, rx, ry, [[0, 'rgba(150,112,60,0.92)'], [1, 'rgba(110,76,38,0.95)']]);
    ellipseFill(g, rx - 0.07, ry - 0.07, [[0, 'rgba(198,232,104,0.93)'], [0.55, 'rgba(146,200,58,0.93)'], [1, 'rgba(86,140,32,0.95)']]);
    g.strokeStyle = 'rgba(236,255,200,0.2)';
    g.lineWidth = 0.012;
    for (let i = 0; i < 70; i++) {
      const a = (i / 70) * Math.PI * 2 + rng() * 0.05;
      const c = Math.cos(a);
      const s = Math.sin(a);
      g.beginPath();
      g.moveTo(c * 0.34, s * 0.19);
      g.lineTo(c * (rx - 0.12), s * (ry - 0.12));
      g.stroke();
    }
    ellipseFill(g, 0.42, 0.24, [[0, 'rgba(250,246,214,0.95)'], [0.7, 'rgba(236,240,190,0.8)'], [1, 'rgba(220,236,170,0)']]);
    for (let i = 0; i < 52; i++) {
      const a = (i / 52) * Math.PI * 2 + rng() * 0.08;
      const r = 1 + (rng() - 0.5) * 0.18;
      const x = Math.cos(a) * 0.5 * r;
      const y = Math.sin(a) * 0.31 * r;
      drop(g, x, y, Math.atan2(y / 0.31, x / 0.5), 0.055, 0.024, 'rgba(32,22,14,0.92)');
    }
    g.strokeStyle = 'rgba(200,160,110,0.45)';
    g.lineWidth = 0.01;
    for (let i = 0; i < 120; i++) {
      const a = rng() * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      g.beginPath();
      g.moveTo(c * (rx - 0.01), s * (ry - 0.01));
      g.lineTo(c * (rx - 0.06), s * (ry - 0.06));
      g.stroke();
    }
  } else if (kind === 'orange') {
    ellipseFill(g, rx, ry, [[0, 'rgba(244,150,48,0.94)'], [1, 'rgba(206,96,20,0.96)']]);
    ellipseFill(g, rx - 0.08, ry - 0.08, [[0, 'rgba(255,238,206,0.94)'], [1, 'rgba(250,224,180,0.94)']]);
    const n = 11;
    const R = rx - 0.13;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + 0.03;
      const a1 = ((i + 1) / n) * Math.PI * 2 - 0.03;
      g.beginPath();
      g.moveTo(Math.cos((a0 + a1) / 2) * 0.07, Math.sin((a0 + a1) / 2) * 0.07);
      g.arc(0, 0, R, a0, a1);
      g.closePath();
      const gr = g.createRadialGradient(0, 0, 0.05, 0, 0, R);
      gr.addColorStop(0, 'rgba(255,206,110,0.92)');
      gr.addColorStop(0.7, 'rgba(250,160,52,0.92)');
      gr.addColorStop(1, 'rgba(236,128,30,0.94)');
      g.fillStyle = gr;
      g.fill();
      for (let k = 0; k < 10; k++) {
        const a = lerp(a0 + 0.08, a1 - 0.08, rng());
        const r = lerp(0.22, R - 0.06, rng());
        g.save();
        g.translate(Math.cos(a) * r, Math.sin(a) * r);
        g.rotate(a);
        g.beginPath();
        g.ellipse(0, 0, 0.07, 0.016, 0, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,236,180,0.32)';
        g.fill();
        g.restore();
      }
    }
    ellipseFill(g, 0.09, 0.09, [[0, 'rgba(255,248,230,0.95)'], [1, 'rgba(255,238,206,0.4)']]);
    for (let i = 0; i < 90; i++) {
      const a = rng() * Math.PI * 2;
      g.beginPath();
      g.arc(Math.cos(a) * (rx - 0.035), Math.sin(a) * (ry - 0.035), 0.012, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,190,110,0.55)';
      g.fill();
    }
  } else if (kind === 'melon') {
    ellipseFill(g, rx, ry, [[0, 'rgba(62,118,58,0.94)'], [1, 'rgba(34,82,40,0.96)']]);
    g.fillStyle = 'rgba(20,52,26,0.85)';
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + rng() * 0.1;
      g.beginPath();
      for (let k = 0; k <= 6; k++) {
        const aa = a + (k % 2 ? 0.05 : -0.05) + (rng() - 0.5) * 0.04;
        const r = 1 - (k / 6) * 0.1;
        g.lineTo(Math.cos(aa) * rx * r, Math.sin(aa) * ry * r);
      }
      for (let k = 6; k >= 0; k--) {
        const aa = a + 0.09 + (k % 2 ? 0.05 : -0.05);
        const r = 1 - (k / 6) * 0.1;
        g.lineTo(Math.cos(aa) * rx * r, Math.sin(aa) * ry * r);
      }
      g.fill();
    }
    ellipseFill(g, rx - 0.1, ry - 0.1, [[0, 'rgba(226,244,206,0.94)'], [1, 'rgba(196,226,170,0.94)']]);
    ellipseFill(g, rx - 0.17, ry - 0.17, [[0, 'rgba(255,124,118,0.93)'], [0.6, 'rgba(238,72,78,0.93)'], [1, 'rgba(206,44,58,0.95)']], -0.15, -0.1);
    for (let i = 0; i < 140; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * 0.9;
      g.beginPath();
      g.arc(Math.cos(a) * (rx - 0.2) * r, Math.sin(a) * (ry - 0.2) * r, 0.012, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,200,196,0.3)';
      g.fill();
    }
    for (let ring = 0; ring < 2; ring++) {
      const n = ring ? 9 : 15;
      const kx = ring ? 0.36 : 0.66;
      const ky = ring ? 0.27 : 0.5;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + ring * 0.3 + rng() * 0.1;
        const x = Math.cos(a) * kx;
        const y = Math.sin(a) * ky;
        drop(g, x, y, Math.atan2(y / ky, x / kx), 0.075, 0.036, i % 5 === 2 ? 'rgba(250,236,214,0.85)' : 'rgba(30,16,16,0.94)');
      }
    }
  } else {
    // Coconut: brown fibrous husk, white flesh, clear coconut water
    ellipseFill(g, rx, ry, [[0, 'rgba(140,96,56,0.92)'], [1, 'rgba(100,64,34,0.95)']]);
    g.lineWidth = 0.012;
    for (let i = 0; i < 160; i++) {
      const a = rng() * Math.PI * 2;
      const r = lerp(0.9, 0.99, rng());
      g.strokeStyle = rng() < 0.5 ? 'rgba(196,150,100,0.45)' : 'rgba(60,36,18,0.4)';
      g.beginPath();
      g.arc(0, 0, r * rx, a, a + lerp(0.05, 0.2, rng()));
      g.stroke();
    }
    ellipseFill(g, rx - 0.11, ry - 0.11, [[0, 'rgba(78,50,28,0.95)'], [1, 'rgba(66,40,22,0.96)']]);
    // The flesh is only a ring; the hollow middle keeps the coconut water clear
    g.save();
    g.scale(rx - 0.14, ry - 0.14);
    g.beginPath();
    g.arc(0, 0, 1, 0, Math.PI * 2);
    const ir = (rx - 0.25) / (rx - 0.14);
    g.ellipse(0, 0, ir, ((ry - 0.25) / (ry - 0.14)), 0, 0, Math.PI * 2, true);
    const mg = g.createRadialGradient(0, 0, ir, 0, 0, 1);
    mg.addColorStop(0, 'rgba(255,255,250,0.97)');
    mg.addColorStop(1, 'rgba(236,228,212,0.96)');
    g.fillStyle = mg;
    g.fill();
    g.restore();
    g.globalCompositeOperation = 'destination-out';
    ellipseFill(g, rx - 0.25, ry - 0.25, [[0, 'rgba(0,0,0,0.92)'], [1, 'rgba(0,0,0,0.92)']]);
    g.globalCompositeOperation = 'source-over';
    ellipseFill(g, rx - 0.25, ry - 0.25, [[0, 'rgba(214,234,240,0.1)'], [0.75, 'rgba(190,220,232,0.18)'], [1, 'rgba(240,248,250,0.6)']], -0.2, -0.2);
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 0.02;
    for (let i = 0; i < 5; i++) {
      const y0 = lerp(-0.4, 0.45, i / 4);
      g.beginPath();
      g.moveTo(-0.5, y0);
      g.bezierCurveTo(-0.2, y0 - 0.12, 0.1, y0 + 0.14, 0.5, y0 - 0.02);
      g.stroke();
    }
  }

  // Glass: denser at the edges, light pooled at the bottom, soft light at the upper left, and one sharp arc highlight
  ellipseFill(g, rx * 1.02, ry * 1.02, [[0, 'rgba(255,255,255,0.08)'], [0.62, 'rgba(255,255,255,0)'], [0.9, 'rgba(20,6,8,0.16)'], [1, 'rgba(10,4,6,0.36)']], -0.2, -0.25);
  g.save();
  g.translate(rx * 0.25, ry * 0.55);
  ellipseFill(g, rx * 0.55, ry * 0.22, [[0, 'rgba(255,250,230,0.35)'], [1, 'rgba(255,250,230,0)']]);
  g.restore();
  g.save();
  g.translate(-rx * 0.35, -ry * 0.45);
  g.rotate(-0.35);
  ellipseFill(g, rx * 0.45, ry * 0.22, [[0, 'rgba(255,255,255,0.32)'], [1, 'rgba(255,255,255,0)']]);
  g.restore();
  g.beginPath();
  g.ellipse(0, 0, rx * 0.86, ry * 0.84, 0, Math.PI * 1.08, Math.PI * 1.42);
  g.strokeStyle = 'rgba(255,255,255,0.16)';
  g.lineWidth = 0.14;
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.8)';
  g.lineWidth = 0.045;
  g.stroke();
  g.beginPath();
  g.ellipse(0, 0, rx * 0.9, ry * 0.9, 0, Math.PI * 0.12, Math.PI * 0.3);
  g.strokeStyle = 'rgba(255,255,255,0.35)';
  g.lineWidth = 0.025;
  g.stroke();
  g.beginPath();
  g.arc(-rx * 0.52, -ry * 0.2, 0.035, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.fill();
  g.restore();
}

const TINT = {
  berry: [235, 70, 80],
  kiwi: [160, 210, 70],
  orange: [250, 150, 50],
  melon: [240, 80, 80],
  coconut: [200, 226, 236],
};

export default {
  id: 'glass-fruit',
  label: 'Glass fruit',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 40h32" opacity=".45"/><path d="M11.5 33a10.5 10.5 0 0 1 10.5-12.5V33z"/><path d="M26 33V19.5A10.5 10.5 0 0 1 36.5 33z"/><path d="M15.5 26.5a5 5 0 0 1 3-3" opacity=".6"/><path d="M23.5 5l-1 13" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const world = new World({ gravity: Vec2(0, GRAV) });
    const ground = world.createBody();
    ground.createFixture(Edge(Vec2(-BW - 0.4, 0), Vec2(BW + 0.4, 0)), { friction: 0.6 });
    ground.createFixture(Edge(Vec2(-BW, 0), Vec2(-BW, -8)), { friction: 0.2 });
    ground.createFixture(Edge(Vec2(BW, 0), Vec2(BW, -8)), { friction: 0.2 });
    ground.setUserData({ ground: true });

    let S = 100; // px per world unit
    let ox = 0;
    let oy = 0;
    let board = null;
    const sx = (x) => ox + x * S;
    const sy = (y) => oy + y * S;

    const order = shuffle(KINDS).slice(0, ROUNDS);
    let round = -1;
    let fruit = null; // current fruit: { kind, tex, area, tint }
    let pieces = [];
    let leaving = []; // slices being cleared
    let flashes = [];
    let sparks = [];
    let trail = [];
    let phase = 'play'; // play → admire → sweep → … → end
    let phaseT = 0;
    let removeHint = null;
    let hintShown = false;
    let doneTimer = 0;
    let dirty = true;
    let acc = 0;
    let hiss = null;
    let landed = false;

    /* ---------- Layout ---------- */
    const renderBoard = () => {
      const dpr = v.dpr;
      const x0 = -BW - 0.12;
      const w = (BW + 0.12) * 2;
      const y0 = -0.3;
      const h = 0.95;
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * S * dpr);
      c.height = Math.ceil(h * S * dpr);
      const g = c.getContext('2d');
      g.scale(S * dpr, S * dpr);
      g.translate(-x0, -y0);
      // Shadow on the table
      g.save();
      g.filter = `blur(${Math.max(2, S * 0.08) * dpr}px)`;
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.beginPath();
      g.roundRect(-BW + 0.05, 0.3, BW * 2 - 0.1, 0.18, 0.08);
      g.fill();
      g.restore();
      // Front face (thickness)
      g.beginPath();
      g.roundRect(-BW - 0.06, -0.05, BW * 2 + 0.12, 0.43, 0.07);
      const fr = g.createLinearGradient(0, 0.12, 0, 0.38);
      fr.addColorStop(0, '#6e4628');
      fr.addColorStop(1, '#4a2e1a');
      g.fillStyle = fr;
      g.fill();
      // Top face
      g.beginPath();
      g.roundRect(-BW - 0.06, -0.26, BW * 2 + 0.12, 0.4, 0.08);
      const tp = g.createLinearGradient(0, -0.26, 0, 0.14);
      tp.addColorStop(0, '#8a5d38');
      tp.addColorStop(1, '#a8754a');
      g.fillStyle = tp;
      g.fill();
      g.save();
      g.clip();
      const rng = seeded(7);
      for (let i = 0; i < 26; i++) {
        const y = lerp(-0.25, 0.13, rng());
        g.strokeStyle = rng() < 0.6 ? 'rgba(80,46,22,0.22)' : 'rgba(210,160,110,0.16)';
        g.lineWidth = lerp(0.004, 0.014, rng());
        g.beginPath();
        g.moveTo(-BW - 0.1, y);
        for (let k = 1; k <= 12; k++) g.lineTo(-BW - 0.1 + (k / 12) * (BW * 2 + 0.2), y + Math.sin(k * 1.3 + i) * 0.006);
        g.stroke();
      }
      // A few knife marks
      g.strokeStyle = 'rgba(255,226,190,0.13)';
      g.lineWidth = 0.008;
      for (let i = 0; i < 9; i++) {
        const x = lerp(-BW + 0.3, BW - 0.3, rng());
        const y = lerp(-0.2, 0.08, rng());
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + lerp(0.1, 0.35, rng()), y + lerp(-0.04, 0.04, rng()));
        g.stroke();
      }
      g.restore();
      // Bevel highlight along the front edge
      g.beginPath();
      g.moveTo(-BW, 0.135);
      g.lineTo(BW, 0.135);
      g.strokeStyle = 'rgba(255,214,170,0.28)';
      g.lineWidth = 0.012;
      g.stroke();
      board = { c, x: x0, y: y0, w, h };
    };

    const renderFruit = () => {
      if (!fruit) return;
      const dpr = v.dpr;
      const R = 1.3;
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(R * 2 * S * dpr);
      const g = c.getContext('2d');
      g.scale(S * dpr, S * dpr);
      g.translate(R, R);
      paintFruit(g, fruit.kind, fruit.poly, seeded(fruit.seed));
      fruit.tex = c;
      fruit.R = R;
    };

    const layout = () => {
      const ins = safeInsets();
      const bottom = Math.max(24, ins.bottom + 16);
      const availH = v.h - TOP - bottom;
      S = Math.min((v.w - 32) / (BW * 2 + 0.2), availH / 2.9, 170);
      ox = v.w / 2;
      oy = TOP + (availH - 2.9 * S) / 2 + 2.25 * S;
      renderBoard();
      renderFruit();
      dirty = true;
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: sx(0.55), y: sy(-2.1), toX: sx(-0.35), toY: sy(-0.05) });
    };

    /* ---------- Slices ---------- */
    const physPts = (poly) => {
      if (poly.length <= 12) return poly;
      const keep = new Set();
      poly.forEach((p, i) => {
        if (p.cut) {
          keep.add(i);
          keep.add((i + 1) % poly.length);
        }
      });
      const need = 12 - keep.size;
      const rest = poly.map((_, i) => i).filter((i) => !keep.has(i));
      for (let k = 0; k < need && rest.length; k++) keep.add(rest[Math.floor((k * rest.length) / need)]);
      return [...keep].sort((a, b) => a - b).slice(0, 12).map((i) => poly[i]);
    };

    const makePiece = (poly, off, x, y, ang, vel, angVel) => {
      const area = Math.abs(polyArea(poly));
      const body = world.createDynamicBody({ position: Vec2(x, y), angle: ang, linearDamping: 0.25, angularDamping: 0.9 });
      let diam = 0;
      for (let i = 0; i < poly.length; i++) {
        for (let j = i + 1; j < poly.length; j++) diam = Math.max(diam, Math.hypot(poly[i].x - poly[j].x, poly[i].y - poly[j].y));
      }
      const thick = (2 * area) / Math.max(diam, 1e-3);
      const fix = { density: 1, friction: 0.55, restitution: 0.08 };
      if (thick < 0.06 || area < 0.006) body.createFixture(Circle(Math.max(0.035, Math.sqrt(area / Math.PI))), fix);
      else body.createFixture(Polygon(physPts(poly).map((p) => Vec2(p.x, p.y))), fix);
      if (vel) body.setLinearVelocity(vel);
      if (angVel) body.setAngularVelocity(angVel);
      const pc = { body, poly, off, area, diam, sgn: Math.sign(polyArea(poly)), entry: null, snd: 0 };
      body.setUserData(pc);
      pieces.push(pc);
      return pc;
    };

    const toLocal = (pc, x, y) => {
      const p = pc.body.getPosition();
      const a = pc.body.getAngle();
      const c = Math.cos(a);
      const s = Math.sin(a);
      const dx = x - p.x;
      const dy = y - p.y;
      return { x: c * dx + s * dy, y: -s * dx + c * dy };
    };
    const toWorld = (pc, x, y) => {
      const p = pc.body.getPosition();
      const a = pc.body.getAngle();
      const c = Math.cos(a);
      const s = Math.sin(a);
      return { x: p.x + c * x - s * y, y: p.y + s * x + c * y };
    };

    const countPieces = () => pieces.filter((p) => p.area >= fruit.area * 0.03).length;

    // Split one slice into two along the line (a, b) in local coords
    const cut = (pc, a, b) => {
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const L = Math.hypot(dx, dy);
      if (L < 1e-4) return false;
      dx /= L;
      dy /= L;
      const nx = -dy;
      const ny = dx;
      const A = clipHalf(pc.poly, a.x, a.y, nx, ny);
      const B = clipHalf(pc.poly, a.x, a.y, -nx, -ny);
      if (A.length < 3 || B.length < 3) return false;
      const aA = Math.abs(polyArea(A));
      const aB = Math.abs(polyArea(B));
      if (Math.min(aA, aB) < fruit.area * 0.004) return false;

      const body = pc.body;
      const pos = body.getPosition();
      const ang = body.getAngle();
      const vel = body.getLinearVelocity();
      const w = body.getAngularVelocity();
      const wn = { x: Math.cos(ang) * nx - Math.sin(ang) * ny, y: Math.sin(ang) * nx + Math.cos(ang) * ny };
      world.destroyBody(body);
      pieces.splice(pieces.indexOf(pc), 1);

      const push = 0.9;
      const made = [];
      for (const [poly, s] of [[A, 1], [B, -1]]) {
        const c = centroid(poly);
        const local = poly.map((p) => ({ x: p.x - c.x, y: p.y - c.y, cut: p.cut }));
        const wc = { x: pos.x + Math.cos(ang) * c.x - Math.sin(ang) * c.y, y: pos.y + Math.sin(ang) * c.x + Math.cos(ang) * c.y };
        // Tall, thin slices topple outward
        const tip = s * Math.sign(wn.x || 1) * (Math.abs(wn.x) > 0.5 ? 2.2 : 0.6);
        made.push(makePiece(local, { x: pc.off.x + c.x, y: pc.off.y + c.y }, wc.x, wc.y, ang,
          Vec2(vel.x + wn.x * push * s, vel.y + wn.y * push * s - 0.6), w + tip));
      }

      // Flash along the cut (centered on the original slice's center projected onto the cut line)
      const cw = centroid(pc.poly);
      const along = (cw.x - a.x) * dx + (cw.y - a.y) * dy;
      const pa = toWorldRaw(pos, ang, a.x + dx * along, a.y + dy * along);
      flashes.push({ ang: Math.atan2(Math.sin(ang) * dx + Math.cos(ang) * dy, Math.cos(ang) * dx - Math.sin(ang) * dy), px: pa.x, py: pa.y, t: 0, len: pc.diam });
      if (!reducedMotion) {
        const wd = { x: Math.cos(ang) * dx - Math.sin(ang) * dy, y: Math.sin(ang) * dx + Math.cos(ang) * dy };
        const mid = pa;
        for (let i = 0; i < 9; i++) {
          const k = rand(-0.5, 0.5) * pc.diam * 0.8;
          const sgn = Math.random() < 0.5 ? 1 : -1;
          sparks.push({
            x: mid.x + wd.x * k,
            y: mid.y + wd.y * k,
            vx: wn.x * sgn * rand(1, 3) + rand(-0.5, 0.5),
            vy: wn.y * sgn * rand(1, 3) - rand(1, 3),
            life: rand(0.35, 0.7),
            t: 0,
            s: rand(0.02, 0.045),
          });
        }
      }
      return made;
    };
    const toWorldRaw = (pos, ang, x, y) => ({ x: pos.x + Math.cos(ang) * x - Math.sin(ang) * y, y: pos.y + Math.sin(ang) * x + Math.cos(ang) * y });

    let lastCutSnd = 0;
    const cutSound = (pc) => {
      const now = performance.now();
      const soft = now - lastCutSnd < 60;
      lastCutSnd = now;
      api.haptic(soft ? 6 : 14);
      const a = AC();
      if (!a || !take(0.5)) return;
      const t = a.currentTime;
      const size = clamp(Math.sqrt(pc.area / fruit.area), 0.2, 1);
      // 2ms broadband snap click
      grain(a, t, 'highpass', 1200, 0.7, soft ? 0.35 : 0.7, 0.002);
      // Fine crackle
      for (let i = 0; i < 4; i++) grain(a, t + 0.002 + Math.random() * 0.03, 'bandpass', rand(3500, 7000), 3, rand(0.05, 0.16), rand(0.004, 0.01));
      glass(a, t + 0.001, Math.min(4200, rand(2100, 2700) / Math.sqrt(size)), soft ? 0.6 : 1, rand(0.06, 0.08));
    };

    let clinkAt = 0;
    const clink = (pc, j, other) => {
      const now = performance.now();
      if (now - pc.snd < 90 || now - clinkAt < 18) return;
      pc.snd = now;
      clinkAt = now;
      const k = clamp((j - 0.7) / 5, 0, 1);
      if (k > 0.35) api.haptic(4);
      const a = AC();
      if (!a || !take(0.25)) return;
      const t = a.currentTime;
      const size = clamp(Math.sqrt(pc.area / fruit.area), 0.15, 1);
      const f = clamp(2600 / Math.sqrt(size), 2400, 6000) * rand(0.95, 1.06);
      glass(a, t, f, 0.25 + 0.55 * k, other ? 0.03 : 0.022);
      grain(a, t, 'bandpass', other ? 5200 : 2600, 2, 0.06 + 0.18 * k, 0.006);
      if (!other) mode(a, t, rand(320, 420), 0.012, 0.12 * k); // dull thud of the wooden board
    };

    const fresh = new Set();
    world.on('begin-contact', (c) => fresh.add(c));
    world.on('end-contact', (c) => fresh.delete(c));
    world.on('post-solve', (c, imp) => {
      if (!fresh.has(c)) return;
      fresh.delete(c);
      const A = c.getFixtureA().getBody();
      const B = c.getFixtureB().getBody();
      const ua = A.getUserData();
      const ub = B.getUserData();
      const ni = imp.normalImpulses;
      const jn = (ni[0] || 0) + (c.getManifold().pointCount > 1 ? ni[1] || 0 : 0);
      if (ua?.ground || ub?.ground) {
        const pc = ua?.ground ? ub : ua;
        if (!pc?.body) return;
        const j = jn / pc.body.getMass();
        if (j > 0.9) {
          clink(pc, j, false);
          if (!landed && pc.area >= fruit.area * 0.9) {
            landed = true;
            if (!hintShown) {
              hintShown = true;
              showHint();
            }
          }
        }
      } else if (ua?.body && ub?.body) {
        const j = (jn * 2) / (A.getMass() + B.getMass());
        if (j > 0.9) clink(ua.area < ub.area ? ua : ub, j, true);
      }
    });

    /* ---------- Rounds ---------- */
    const nextFruit = () => {
      round++;
      const kind = order[round];
      const poly = outline(kind);
      fruit = { kind, poly, seed: Math.floor(rand(1, 1e6)), area: Math.abs(polyArea(poly)), tint: TINT[kind] };
      renderFruit();
      landed = false;
      makePiece(poly, { x: 0, y: 0 }, 0, -3.6, 0, Vec2(0, 3), 0);
      phase = 'play';
      phaseT = 0;
      dirty = true;
    };

    const sweep = () => {
      phase = 'sweep';
      phaseT = 0;
      for (const pc of pieces) {
        const p = pc.body.getPosition();
        leaving.push({ pc, x: p.x, y: p.y, a: pc.body.getAngle(), fruit, d: rand(0, 0.08) });
        world.destroyBody(pc.body);
      }
      pieces = [];
      api.sfx.swish({ dur: 0.35, gain: 0.35, from: 900, to: 2400 });
    };

    /* ---------- Pointer ---------- */
    let held = false;
    let last = null;
    let downAt = null;
    let moved = 0;
    let speed = 0;
    let frameDist = 0;
    let insideAny = false;

    const handleSeg = (a, b) => {
      for (const pc of [...pieces]) {
        if (!pieces.includes(pc)) continue;
        const la = toLocal(pc, a.x, a.y);
        const lb = toLocal(pc, b.x, b.y);
        const ia = inside(pc.poly, la.x, la.y, pc.sgn);
        const ib = inside(pc.poly, lb.x, lb.y, pc.sgn);
        if (ia && ib) continue;
        const ts = crossings(pc.poly, la.x, la.y, lb.x, lb.y);
        const at = (t) => ({ x: lerp(la.x, lb.x, t), y: lerp(la.y, lb.y, t) });
        if (!ia && !ib) {
          if (ts.length >= 2) doCut(pc, at(ts[0]), at(ts[ts.length - 1]));
        } else if (!ia && ib) {
          pc.entry = ts.length ? at(ts[0]) : la;
        } else {
          const exit = ts.length ? at(ts[ts.length - 1]) : lb;
          let en = pc.entry;
          if (!en || Math.hypot(en.x - exit.x, en.y - exit.y) < 0.08) en = { x: exit.x - (lb.x - la.x), y: exit.y - (lb.y - la.y) };
          doCut(pc, en, exit);
        }
      }
    };

    const doCut = (pc, a, b) => {
      if (phase === 'sweep' || phase === 'end') return;
      pc.entry = null;
      const made = cut(pc, a, b);
      if (!made) return;
      cutSound(pc);
      dirty = true;
      if (phase === 'play' && countPieces() >= GOAL) {
        phase = 'admire';
        phaseT = 0;
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        held = true;
        const w = { x: (p.x - ox) / S, y: (p.y - oy) / S };
        last = w;
        downAt = { ...w, t: performance.now() };
        moved = 0;
        speed = 0;
        trail = [{ x: p.x, y: p.y, t: performance.now() }];
        for (const pc of pieces) {
          const l = toLocal(pc, w.x, w.y);
          pc.entry = inside(pc.poly, l.x, l.y, pc.sgn) ? l : null;
        }
        hiss ??= api.sfx.hiss({ type: 'bandpass', freq: 3500, q: 1.4 });
      },
      move(p, isHeld) {
        if (!isHeld || !held) return;
        const w = { x: (p.x - ox) / S, y: (p.y - oy) / S };
        const d = Math.hypot(w.x - last.x, w.y - last.y);
        if (d < 0.004) return;
        moved += d * S;
        trail.push({ x: p.x, y: p.y, t: performance.now() });
        frameDist += d * S;
        handleSeg(last, w);
        last = w;
        dirty = true;
      },
      up(p) {
        if (!held) return;
        held = false;
        const w = { x: (p.x - ox) / S, y: (p.y - oy) / S };
        const tap = moved < 10 && performance.now() - downAt.t < 400;
        for (const pc of [...pieces]) {
          if (!pieces.includes(pc)) continue;
          const l = toLocal(pc, w.x, w.y);
          if (!inside(pc.poly, l.x, l.y, pc.sgn)) continue;
          if (tap) {
            // Tap: make a straight cut from top to bottom
            const top = toLocal(pc, w.x, w.y - 1);
            doCut(pc, top, l);
            break;
          }
          const en = pc.entry;
          if (en && Math.hypot(en.x - l.x, en.y - l.y) > pc.diam * 0.3) doCut(pc, en, l);
        }
        for (const pc of pieces) pc.entry = null;
        hiss?.set(0);
      },
    });

    /* ---------- Drawing ---------- */
    const polyPath = (poly) => {
      ctx.beginPath();
      poly.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      ctx.closePath();
    };

    const drawShadow = (x, y, ang, pc, tint, alpha) => {
      // Find the lowest point and the left/right extent
      let minX = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      for (const q of pc.poly) {
        const wx = x + c * q.x - s * q.y;
        const wy = y + s * q.x + c * q.y;
        minX = Math.min(minX, wx);
        maxX = Math.max(maxX, wx);
        maxY = Math.max(maxY, wy);
      }
      const lift = clamp(-maxY, 0, 2);
      const k = (1 - lift / 2) * alpha;
      if (k <= 0) return;
      const cx = sx((minX + maxX) / 2 + 0.12);
      const hw = ((maxX - minX) / 2 + 0.08 + lift * 0.1) * S;
      const gr = ctx.createRadialGradient(cx, sy(0.02), 0, cx, sy(0.02), hw);
      gr.addColorStop(0, `rgba(30,14,6,${0.42 * k})`);
      gr.addColorStop(1, 'rgba(30,14,6,0)');
      ctx.save();
      ctx.translate(cx, sy(0.02));
      ctx.scale(1, 0.16);
      ctx.translate(-cx, -sy(0.02));
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(cx, sy(0.02), hw, 0, Math.PI * 2);
      ctx.fill();
      // Colored light spots in the shadow from light passing through the glass
      const cg = ctx.createRadialGradient(cx + hw * 0.15, sy(0.02), 0, cx + hw * 0.15, sy(0.02), hw * 0.6);
      cg.addColorStop(0, `rgba(${tint[0]},${tint[1]},${tint[2]},${0.38 * k})`);
      cg.addColorStop(1, `rgba(${tint[0]},${tint[1]},${tint[2]},0)`);
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx + hw * 0.15, sy(0.02), hw * 0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const drawPiece = (x, y, ang, pc, f, alpha = 1) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(sx(x), sy(y));
      ctx.rotate(ang);
      ctx.scale(S, S);
      polyPath(pc.poly);
      ctx.save();
      ctx.clip();
      ctx.drawImage(f.tex, -pc.off.x - f.R, -pc.off.y - f.R, f.R * 2, f.R * 2);
      // Fresh cut face: a bright band along the cut and a sharp bright edge
      ctx.lineCap = 'round';
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (let i = 0; i < pc.poly.length; i++) {
          const q = pc.poly[i];
          if (!q.cut) continue;
          const r = pc.poly[(i + 1) % pc.poly.length];
          ctx.moveTo(q.x, q.y);
          ctx.lineTo(r.x, r.y);
        }
        ctx.strokeStyle = pass ? 'rgba(255,252,244,0.85)' : 'rgba(255,248,236,0.22)';
        ctx.lineWidth = pass ? 2.2 / S : 16 / S;
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1 / S;
      ctx.stroke();
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      ctx.drawImage(board.c, sx(board.x), sy(board.y), board.w * S, board.h * S);
      for (const l of leaving) drawShadow(l.x, l.y, l.a, l.pc, l.fruit.tint, l.alpha ?? 1);
      for (const pc of pieces) {
        const p = pc.body.getPosition();
        drawShadow(p.x, p.y, pc.body.getAngle(), pc, fruit.tint, 1);
      }
      for (const l of leaving) drawPiece(l.x, l.y, l.a, l.pc, l.fruit, l.alpha ?? 1);
      for (const pc of pieces) {
        const p = pc.body.getPosition();
        drawPiece(p.x, p.y, pc.body.getAngle(), pc, fruit);
      }
      // Knife stroke in progress
      if (held) {
        for (const pc of pieces) {
          if (!pc.entry) continue;
          const a = toWorld(pc, pc.entry.x, pc.entry.y);
          ctx.beginPath();
          ctx.moveTo(sx(a.x), sy(a.y));
          ctx.lineTo(sx(last.x), sy(last.y));
          ctx.strokeStyle = 'rgba(255,255,255,0.55)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }
      // Flash at the moment of cutting
      for (const f of flashes) {
        const k = 1 - f.t;
        const len = f.len * S * 0.7;
        const cx = sx(f.px);
        const cy = sy(f.py);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(f.ang);
        const gr = ctx.createLinearGradient(-len, 0, len, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.5, `rgba(255,252,240,${0.85 * k})`);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(-len, -1.5 - 3 * k, len * 2, 3 + 6 * k);
        ctx.restore();
      }
      for (const s of sparks) {
        const k = 1 - s.t / s.life;
        const r = s.s * S;
        ctx.save();
        ctx.translate(sx(s.x), sy(s.y));
        ctx.rotate(s.t * 9);
        ctx.fillStyle = `rgba(255,252,242,${0.9 * k})`;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.35, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.35, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // Knife light trail
      const now = performance.now();
      const tr = trail.filter((q) => now - q.t < 110);
      if (tr.length > 1) {
        ctx.lineCap = 'round';
        for (let i = 1; i < tr.length; i++) {
          const k = 1 - (now - tr[i].t) / 110;
          ctx.beginPath();
          ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
          ctx.lineTo(tr[i].x, tr[i].y);
          ctx.strokeStyle = `rgba(255,248,236,${0.5 * k})`;
          ctx.lineWidth = 0.5 + 3 * k;
          ctx.stroke();
        }
      }
    };

    /* ---------- Loop ---------- */
    layout();
    const offResize = v.onResize(layout);
    nextFruit();

    const stopLoop = loop((dt) => {
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 4) {
        world.step(STEP);
        acc -= STEP;
        n++;
      }
      if (n === 4) acc = 0;

      // Friction sound of the knife moving through glass
      insideAny = false;
      if (held && last) {
        for (const pc of pieces) {
          if (pc.entry) {
            insideAny = true;
            break;
          }
        }
      }
      speed = lerp(speed, frameDist / Math.max(dt, 0.008), 0.3);
      frameDist = 0;
      const lv = clamp(speed / 1600, 0, 1);
      hiss?.set(insideAny ? 0.1 + 0.7 * Math.sqrt(lv) : 0, 3000 + 3000 * lv);

      for (const f of flashes) f.t += dt / 0.28;
      flashes = flashes.filter((f) => f.t < 1);
      for (const s of sparks) {
        s.t += dt;
        s.vy += 9 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
      }
      sparks = sparks.filter((s) => s.t < s.life);

      phaseT += dt;
      if (phase === 'admire' && phaseT > 0.9) {
        if (round < ROUNDS - 1) sweep();
        else {
          phase = 'end';
          doneTimer = setTimeout(() => api.done(), 250);
        }
      } else if (phase === 'sweep') {
        for (const l of leaving) {
          const k = clamp((phaseT - l.d) / 0.5, 0, 1);
          l.vx = (l.vx ?? 0) + dt * 30 * k;
          l.x += l.vx * dt;
          l.a += l.vx * dt * 0.15;
          l.alpha = 1 - k;
        }
        if (phaseT > 0.25 && round < order.length - 1 && fruit && pieces.length === 0) nextFruit();
        if (phaseT > 0.7) leaving = [];
      }
      if (phase === 'play' && round > 0 && leaving.length) {
        for (const l of leaving) {
          l.vx = (l.vx ?? 0) + dt * 30;
          l.x += l.vx * dt;
          l.alpha = Math.max(0, (l.alpha ?? 1) - dt * 2);
        }
        leaving = leaving.filter((l) => l.alpha > 0);
      }

      let awake = false;
      for (const pc of pieces) if (pc.body.isAwake()) awake = true;
      if (!awake && !dirty && !flashes.length && !sparks.length && !leaving.length && !trail.length) return;
      const now = performance.now();
      trail = trail.filter((q) => now - q.t < 110);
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
