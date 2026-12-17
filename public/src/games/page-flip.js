import { makeCanvas, loop, onPointer, clamp, lerp, rand, seeded, shuffle, ease, reducedMotion, audioContext, audioOut } from '../kit.js';

// Flipping pages: drag the corner of the right page to the left to turn it (drag the left page to go back). A tap also turns the page on its own.
// The page curl: the perpendicular bisector between the original page corner and the finger is the fold line; the folded part is mirrored across it and shows the back side.
// Pages hold only color blocks, illustrations and patterns. After turning 10 pages forward, the last spread opens to one full illustration across both pages.

const TOP = 76;
const BOTTOM = 28;
const LEAVES = 10;
const ASPECT = 0.72;
const PAPER = '#ece2cd';
const C = {
  terra: '#c46f57',
  ochre: '#dea45c',
  sage: '#86a27e',
  slate: '#5f7f8f',
  sand: '#d8b99c',
  rose: '#b56a70',
  teal: '#3f5c66',
  butter: '#efcb8c',
  brown: '#8a6a50',
  ink: '#2e3a42',
  cream: '#f3ead8',
};

/* ---------- Page illustrations (shapes and colors only) ---------- */

const hillsPath = (g, w, y, amp, ph, freq, h) => {
  g.beginPath();
  g.moveTo(0, h);
  for (let i = 0; i <= 40; i++) {
    const x = (i / 40) * w;
    g.lineTo(x, y - amp * (0.6 * Math.sin((x / w) * freq + ph) + 0.4 * Math.sin((x / w) * freq * 2.3 + ph * 1.7)));
  }
  g.lineTo(w, h);
  g.closePath();
};
const frame = (g, x, y, w, h, r) => {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
};

const PAGES = {
  hills(g, w, h, r) {
    const m = w * 0.11;
    const fh = h * 0.6;
    frame(g, m, m * 1.3, w - m * 2, fh, w * 0.03);
    g.save();
    g.clip();
    const sky = g.createLinearGradient(0, m, 0, m + fh);
    sky.addColorStop(0, '#f1d9a8');
    sky.addColorStop(1, '#e8b588');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = C.terra;
    g.beginPath();
    g.arc(w * (0.35 + r() * 0.3), m * 1.3 + fh * 0.42, w * 0.11, 0, Math.PI * 2);
    g.fill();
    const ph = r() * 6;
    [[0.62, C.sand], [0.72, C.sage], [0.84, C.teal]].forEach(([k, col], i) => {
      hillsPath(g, w, m * 1.3 + fh * k, fh * 0.07, ph + i * 1.9, 5 + i, h);
      g.fillStyle = col;
      g.fill();
    });
    g.restore();
    g.fillStyle = C.sage;
    g.beginPath();
    g.arc(w / 2, m * 1.3 + fh + (h - m * 1.3 - fh) / 2, w * 0.025, 0, Math.PI * 2);
    g.fill();
  },
  sea(g, w, h, r) {
    const sky = g.createLinearGradient(0, 0, 0, h * 0.5);
    sky.addColorStop(0, '#dfe2d6');
    sky.addColorStop(1, '#f0dcc0');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#f6efe0';
    g.beginPath();
    g.arc(w * 0.7, h * 0.2, w * 0.08, 0, Math.PI * 2);
    g.fill();
    const cols = [C.slate, '#4f6f7f', C.teal, '#2f4952'];
    cols.forEach((col, i) => {
      const y = h * (0.46 + i * 0.13);
      g.beginPath();
      g.moveTo(0, h);
      for (let k = 0; k <= 40; k++) {
        const x = (k / 40) * w;
        g.lineTo(x, y + Math.sin(x / (w * 0.09) + i * 1.3) * h * 0.012);
      }
      g.lineTo(w, h);
      g.closePath();
      g.fillStyle = col;
      g.fill();
    });
    // Small sailboat
    const bx = w * (0.25 + r() * 0.2);
    const by = h * 0.47;
    g.fillStyle = C.brown;
    g.beginPath();
    g.moveTo(bx - w * 0.08, by);
    g.lineTo(bx + w * 0.08, by);
    g.lineTo(bx + w * 0.055, by + h * 0.025);
    g.lineTo(bx - w * 0.055, by + h * 0.025);
    g.fill();
    g.fillStyle = C.cream;
    g.beginPath();
    g.moveTo(bx, by - h * 0.13);
    g.lineTo(bx, by - h * 0.01);
    g.lineTo(bx + w * 0.07, by - h * 0.01);
    g.fill();
    g.fillStyle = C.terra;
    g.beginPath();
    g.moveTo(bx - 1, by - h * 0.11);
    g.lineTo(bx - 1, by - h * 0.01);
    g.lineTo(bx - w * 0.05, by - h * 0.01);
    g.fill();
  },
  tree(g, w, h, r) {
    const cx = w / 2;
    const cy = h * 0.45;
    const R = w * 0.36;
    g.save();
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#efd8ae';
    g.fillRect(0, 0, w, h);
    hillsPath(g, w, cy + R * 0.45, R * 0.08, r() * 6, 4, h);
    g.fillStyle = C.sage;
    g.fill();
    g.fillStyle = C.brown;
    g.fillRect(cx - R * 0.05, cy - R * 0.1, R * 0.1, R * 0.6);
    const leaf = [C.sage, '#6f8f68', '#9db58f', C.teal];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      g.fillStyle = leaf[i % leaf.length];
      g.beginPath();
      g.arc(cx + Math.cos(a) * R * 0.22, cy - R * 0.28 + Math.sin(a) * R * 0.16, R * (0.22 + r() * 0.06), 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
    g.strokeStyle = C.brown;
    g.lineWidth = w * 0.008;
    g.beginPath();
    g.arc(cx, cy, R + w * 0.025, 0, Math.PI * 2);
    g.stroke();
    for (let i = 0; i < 5; i++) {
      g.fillStyle = [C.ochre, C.terra][i % 2];
      g.beginPath();
      g.ellipse(w * (0.25 + r() * 0.5), h * (0.8 + r() * 0.1), w * 0.018, w * 0.009, r() * 3, 0, Math.PI * 2);
      g.fill();
    }
  },
  night(g, w, h, r) {
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#1f2a33');
    sky.addColorStop(1, '#36485a');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = `rgba(246,236,214,${0.4 + r() * 0.6})`;
      g.beginPath();
      g.arc(r() * w, r() * h * 0.65, r() * w * 0.006 + 0.6, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < 4; i++) {
      const x = r() * w;
      const y = r() * h * 0.5;
      const s = w * (0.015 + r() * 0.015);
      g.fillStyle = '#f6ecd6';
      g.beginPath();
      g.moveTo(x, y - s * 2);
      g.quadraticCurveTo(x, y, x + s * 2, y);
      g.quadraticCurveTo(x, y, x, y + s * 2);
      g.quadraticCurveTo(x, y, x - s * 2, y);
      g.quadraticCurveTo(x, y, x, y - s * 2);
      g.fill();
    }
    const mx = w * 0.68;
    const my = h * 0.22;
    g.fillStyle = '#f3e3bd';
    g.beginPath();
    g.arc(mx, my, w * 0.1, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#24303a';
    g.beginPath();
    g.arc(mx + w * 0.045, my - w * 0.025, w * 0.09, 0, Math.PI * 2);
    g.fill();
    hillsPath(g, w, h * 0.78, h * 0.06, r() * 6, 5, h);
    g.fillStyle = '#18212a';
    g.fill();
  },
  blocks(g, w, h, r) {
    const m = w * 0.12;
    const s = w - m * 2;
    const y0 = (h - s) / 2;
    const cols = shuffle([C.terra, C.ochre, C.sage, C.slate, C.teal, C.rose]);
    g.fillStyle = cols[0];
    g.fillRect(m, y0, s, s);
    g.fillStyle = cols[1];
    g.beginPath();
    g.arc(m + s / 2, y0 + s / 2, s * 0.3, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = cols[2];
    g.beginPath();
    g.moveTo(m, y0 + s);
    g.arc(m, y0 + s, s * 0.45, -Math.PI / 2, 0);
    g.closePath();
    g.fill();
    g.fillStyle = cols[3];
    g.fillRect(m + s * 0.62, y0, s * 0.38, s * 0.3);
    g.fillStyle = PAPER;
    g.beginPath();
    g.arc(m + s * 0.81, y0 + s * 0.15, s * 0.08, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = cols[4];
    g.beginPath();
    g.moveTo(m + s, y0 + s);
    g.lineTo(m + s * 0.6, y0 + s);
    g.lineTo(m + s, y0 + s * 0.6);
    g.fill();
    if (r() < 0.5) {
      g.fillStyle = cols[5];
      g.fillRect(m, y0 - s * 0.1, s * 0.3, s * 0.05);
    }
  },
  dots(g, w, h, r) {
    const m = w * 0.08;
    const n = 6;
    const step = (w - m * 2) / n;
    const a = r() < 0.5 ? [C.terra, C.ochre] : [C.slate, C.sage];
    for (let y = m + step / 2, row = 0; y < h - m; y += step, row++) {
      for (let i = 0; i < n; i++) {
        const x = m + step * (i + 0.5);
        g.fillStyle = a[(i + row) % 2];
        g.beginPath();
        g.arc(x, y, step * (0.28 + ((i * 7 + row * 3) % 5) * 0.03), 0, Math.PI * 2);
        g.fill();
      }
    }
  },
  scales(g, w, h, r) {
    const cols = r() < 0.5 ? [C.teal, C.slate, '#7f9ea8', C.cream] : [C.rose, C.terra, C.sand, C.cream];
    const R = w / 7;
    g.fillStyle = cols[0];
    g.fillRect(0, 0, w, h);
    for (let row = 0; row * R * 0.5 < h + R; row++) {
      const y = row * R * 0.5;
      for (let x = (row % 2) * R - R; x < w + R; x += R * 2) {
        for (let k = 4; k > 0; k--) {
          g.fillStyle = cols[k % 4];
          g.beginPath();
          g.arc(x, y, (R * k) / 4, Math.PI, 0);
          g.fill();
        }
      }
    }
  },
  diamonds(g, w, h, r) {
    const m = w * 0.1;
    frame(g, m, m, w - m * 2, h - m * 2, 0);
    g.save();
    g.clip();
    g.fillStyle = r() < 0.5 ? C.ochre : C.sage;
    g.fillRect(0, 0, w, h);
    g.fillStyle = C.cream;
    const s = w / 6;
    for (let y = 0; y < h + s; y += s) {
      for (let x = ((y / s) % 2) * (s / 2); x < w + s; x += s) {
        g.beginPath();
        g.moveTo(x, y - s * 0.42);
        g.lineTo(x + s * 0.3, y);
        g.lineTo(x, y + s * 0.42);
        g.lineTo(x - s * 0.3, y);
        g.fill();
      }
    }
    g.restore();
  },
  vase(g, w, h, r) {
    const cx = w / 2;
    const by = h * 0.78;
    g.fillStyle = C.sand;
    g.globalAlpha = 0.5;
    g.beginPath();
    g.arc(cx, h * 0.45, w * 0.36, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
    const cols = shuffle([C.terra, C.rose, C.ochre]);
    for (let i = 0; i < 3; i++) {
      const x = cx + (i - 1) * w * 0.12;
      const ty = h * (0.28 + r() * 0.08);
      g.strokeStyle = '#5f7f58';
      g.lineWidth = w * 0.012;
      g.beginPath();
      g.moveTo(cx, by - h * 0.12);
      g.quadraticCurveTo(x, (ty + by) / 2, x, ty);
      g.stroke();
      g.fillStyle = cols[i];
      g.beginPath();
      g.moveTo(x - w * 0.05, ty - h * 0.03);
      g.lineTo(x - w * 0.025, ty - h * 0.06);
      g.lineTo(x, ty - h * 0.035);
      g.lineTo(x + w * 0.025, ty - h * 0.06);
      g.lineTo(x + w * 0.05, ty - h * 0.03);
      g.quadraticCurveTo(x + w * 0.05, ty + h * 0.02, x, ty + h * 0.02);
      g.quadraticCurveTo(x - w * 0.05, ty + h * 0.02, x - w * 0.05, ty - h * 0.03);
      g.fill();
    }
    g.fillStyle = C.slate;
    g.beginPath();
    g.moveTo(cx - w * 0.06, by - h * 0.16);
    g.lineTo(cx + w * 0.06, by - h * 0.16);
    g.quadraticCurveTo(cx + w * 0.17, by - h * 0.05, cx + w * 0.1, by);
    g.lineTo(cx - w * 0.1, by);
    g.quadraticCurveTo(cx - w * 0.17, by - h * 0.05, cx - w * 0.06, by - h * 0.16);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.beginPath();
    g.ellipse(cx - w * 0.06, by - h * 0.07, w * 0.015, h * 0.03, 0.3, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = C.brown;
    g.fillRect(w * 0.18, by, w * 0.64, h * 0.012);
  },
  fish(g, w, h, r) {
    const m = w * 0.1;
    frame(g, m, h * 0.18, w - m * 2, h * 0.6, w * 0.04);
    g.save();
    g.clip();
    const wa = g.createLinearGradient(0, h * 0.18, 0, h * 0.78);
    wa.addColorStop(0, '#9bb8b8');
    wa.addColorStop(1, '#4f7a80');
    g.fillStyle = wa;
    g.fillRect(0, 0, w, h);
    const cols = [C.ochre, C.terra, C.butter];
    for (let i = 0; i < 3; i++) {
      const x = w * (0.3 + r() * 0.4);
      const y = h * (0.3 + i * 0.15);
      const s = w * (0.07 + r() * 0.03);
      const d = r() < 0.5 ? 1 : -1;
      g.fillStyle = cols[i];
      g.beginPath();
      g.ellipse(x, y, s, s * 0.55, 0, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.moveTo(x - d * s * 0.8, y);
      g.lineTo(x - d * s * 1.5, y - s * 0.5);
      g.lineTo(x - d * s * 1.5, y + s * 0.5);
      g.fill();
      g.fillStyle = C.ink;
      g.beginPath();
      g.arc(x + d * s * 0.5, y - s * 0.1, s * 0.09, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = 'rgba(255,255,255,0.6)';
    g.lineWidth = 1.2;
    for (let i = 0; i < 8; i++) {
      g.beginPath();
      g.arc(w * (0.2 + r() * 0.6), h * (0.22 + r() * 0.5), w * (0.008 + r() * 0.012), 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = '#3d5f55';
    for (let i = 0; i < 4; i++) {
      const x = w * (0.15 + i * 0.22);
      g.beginPath();
      g.moveTo(x, h * 0.78);
      g.quadraticCurveTo(x + w * 0.05, h * 0.68, x + w * 0.01, h * (0.58 + r() * 0.06));
      g.quadraticCurveTo(x + w * 0.02, h * 0.7, x + w * 0.04, h * 0.78);
      g.fill();
    }
    g.restore();
  },
  leaves(g, w, h, r) {
    const cols = [C.sage, '#6f8f68', C.teal, '#9db58f'];
    for (let k = 0; k < 3; k++) {
      const x0 = w * (0.3 + k * 0.2);
      const y0 = h * 0.85;
      const top = h * (0.2 + r() * 0.15);
      g.strokeStyle = '#5f7a58';
      g.lineWidth = w * 0.008;
      g.beginPath();
      g.moveTo(x0, y0);
      g.quadraticCurveTo(x0 + (k - 1) * w * 0.1, (y0 + top) / 2, x0 + (k - 1) * w * 0.08, top);
      g.stroke();
      for (let i = 0; i < 5; i++) {
        const t = 0.2 + i * 0.17;
        const x = lerp(x0, x0 + (k - 1) * w * 0.08, t);
        const y = lerp(y0, top, t);
        const d = i % 2 ? 1 : -1;
        const a = d * (0.6 + r() * 0.3) - Math.PI / 2;
        const L = w * (0.12 - i * 0.012);
        g.save();
        g.translate(x, y);
        g.rotate(a);
        g.fillStyle = cols[(i + k) % cols.length];
        g.beginPath();
        g.moveTo(0, 0);
        g.quadraticCurveTo(L * 0.5, -L * 0.35, L, 0);
        g.quadraticCurveTo(L * 0.5, L * 0.35, 0, 0);
        g.fill();
        g.restore();
      }
    }
  },
  house(g, w, h, r) {
    const m = w * 0.1;
    frame(g, m, m * 1.4, w - m * 2, h * 0.66, w * 0.03);
    g.save();
    g.clip();
    g.fillStyle = '#e9d3b0';
    g.fillRect(0, 0, w, h);
    g.fillStyle = C.ochre;
    g.beginPath();
    g.arc(w * 0.75, h * 0.24, w * 0.07, 0, Math.PI * 2);
    g.fill();
    hillsPath(g, w, h * 0.6, h * 0.04, r() * 6, 3, h);
    g.fillStyle = C.sage;
    g.fill();
    const hx = w * 0.42;
    const hy = h * 0.58;
    const hw = w * 0.24;
    g.fillStyle = C.cream;
    g.fillRect(hx - hw / 2, hy - hw * 0.6, hw, hw * 0.6);
    g.fillStyle = C.terra;
    g.beginPath();
    g.moveTo(hx - hw * 0.62, hy - hw * 0.58);
    g.lineTo(hx, hy - hw * 1.05);
    g.lineTo(hx + hw * 0.62, hy - hw * 0.58);
    g.fill();
    g.fillStyle = C.slate;
    g.fillRect(hx - hw * 0.3, hy - hw * 0.4, hw * 0.2, hw * 0.2);
    g.fillStyle = C.brown;
    g.fillRect(hx + hw * 0.1, hy - hw * 0.35, hw * 0.18, hw * 0.35);
    g.fillStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.arc(hx + hw * 0.28 + i * w * 0.03, hy - hw * 1.1 - i * h * 0.03, w * (0.02 + i * 0.008), 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = C.brown;
    g.fillRect(hx + hw * 0.22, hy - hw * 0.98, hw * 0.1, hw * 0.25);
    hillsPath(g, w, h * 0.68, h * 0.02, r() * 6, 6, h);
    g.fillStyle = '#6f8f68';
    g.fill();
    g.restore();
  },
  arcs(g, w, h, r) {
    const cx = w / 2;
    const cy = h * 0.58;
    const cols = [C.terra, C.ochre, C.butter, C.sage, C.slate];
    cols.forEach((col, i) => {
      g.fillStyle = col;
      g.beginPath();
      g.arc(cx, cy, w * (0.38 - i * 0.065), Math.PI, 0);
      g.fill();
    });
    g.fillStyle = PAPER;
    g.beginPath();
    g.arc(cx, cy, w * 0.06, Math.PI, 0);
    g.fill();
    for (const [x, y, s] of [[0.24, 0.3, 1], [0.72, 0.22, 0.8]]) {
      g.fillStyle = '#ffffff';
      g.globalAlpha = 0.85;
      g.beginPath();
      g.arc(w * x, h * y, w * 0.05 * s, 0, Math.PI * 2);
      g.arc(w * x + w * 0.05 * s, h * y + w * 0.01, w * 0.04 * s, 0, Math.PI * 2);
      g.arc(w * x - w * 0.05 * s, h * y + w * 0.015, w * 0.035 * s, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
    }
    g.fillStyle = C.sage;
    g.fillRect(w * 0.1, cy, w * 0.8, h * 0.008);
  },
  cactus(g, w, h, r) {
    const cx = w / 2;
    g.fillStyle = C.butter;
    g.fillRect(w * 0.14, h * 0.16, w * 0.72, h * 0.62);
    g.fillStyle = '#6f8f68';
    const body = (x, y, bw, bh) => {
      g.beginPath();
      g.roundRect(x - bw / 2, y - bh, bw, bh, bw / 2);
      g.fill();
    };
    body(cx, h * 0.66, w * 0.16, h * 0.36);
    body(cx - w * 0.13, h * 0.52, w * 0.09, h * 0.14);
    g.fillRect(cx - w * 0.13, h * 0.5, w * 0.1, w * 0.06);
    body(cx + w * 0.13, h * 0.48, w * 0.09, h * 0.16);
    g.fillRect(cx + w * 0.04, h * 0.46, w * 0.1, w * 0.06);
    g.fillStyle = C.rose;
    g.beginPath();
    g.arc(cx, h * 0.3, w * 0.03, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = C.terra;
    g.beginPath();
    g.moveTo(cx - w * 0.14, h * 0.66);
    g.lineTo(cx + w * 0.14, h * 0.66);
    g.lineTo(cx + w * 0.11, h * 0.8);
    g.lineTo(cx - w * 0.11, h * 0.8);
    g.fill();
    g.fillStyle = '#a95e49';
    g.fillRect(cx - w * 0.15, h * 0.66, w * 0.3, h * 0.025);
  },
};
const KINDS = Object.keys(PAGES);

// Endpaper: a small repeating pattern
function endpaper(g, w, h) {
  g.fillStyle = '#4b6159';
  g.fillRect(0, 0, w, h);
  const s = w / 8;
  for (let y = 0, row = 0; y < h + s; y += s * 0.8, row++) {
    for (let x = (row % 2) * (s / 2); x < w + s; x += s) {
      g.fillStyle = 'rgba(226,214,180,0.5)';
      g.beginPath();
      g.ellipse(x, y, s * 0.14, s * 0.3, 0.6, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(222,164,92,0.6)';
      g.beginPath();
      g.arc(x + s * 0.3, y + s * 0.25, s * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  }
}

// Title page: a small emblem
function emblem(g, w, h) {
  const cx = w / 2;
  const cy = h * 0.42;
  g.strokeStyle = C.brown;
  g.lineWidth = w * 0.008;
  g.beginPath();
  g.arc(cx, cy, w * 0.16, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = C.ochre;
  g.beginPath();
  g.arc(cx, cy - w * 0.02, w * 0.06, 0, Math.PI * 2);
  g.fill();
  hillsPath(g, w, cy + w * 0.07, w * 0.02, 1, 18, cy + w * 0.16);
  g.save();
  g.beginPath();
  g.arc(cx, cy, w * 0.155, 0, Math.PI * 2);
  g.clip();
  g.fillStyle = C.sage;
  g.fill();
  g.restore();
}

// The final two-page illustration: a lakeside at dusk
function panorama(g, w, h, r) {
  const sky = g.createLinearGradient(0, 0, 0, h * 0.6);
  sky.addColorStop(0, '#46506a');
  sky.addColorStop(0.35, '#a06a74');
  sky.addColorStop(0.7, '#e59f74');
  sky.addColorStop(1, '#f2cf98');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  const sx = w * 0.62;
  const sy = h * 0.5;
  const glow = g.createRadialGradient(sx, sy, 0, sx, sy, w * 0.35);
  glow.addColorStop(0, 'rgba(255,232,180,0.8)');
  glow.addColorStop(1, 'rgba(255,232,180,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fbe3b4';
  g.beginPath();
  g.arc(sx, sy, w * 0.06, 0, Math.PI * 2);
  g.fill();
  for (let i = 0; i < 4; i++) {
    g.fillStyle = 'rgba(250,215,190,0.45)';
    g.beginPath();
    g.ellipse(w * (0.15 + i * 0.22 + r() * 0.05), h * (0.18 + r() * 0.15), w * 0.07, h * 0.015, 0, 0, Math.PI * 2);
    g.fill();
  }
  const layers = [[0.5, '#8d6a72', 0.1, 3], [0.56, '#5f5466', 0.07, 5], [0.6, '#3d3f4f', 0.05, 7]];
  layers.forEach(([y, col, a, f], i) => {
    hillsPath(g, w, h * y, h * a, i * 2.1 + 0.5, f, h * 0.62);
    g.fillStyle = col;
    g.fill();
  });
  // Lake surface and reflections
  const lake = g.createLinearGradient(0, h * 0.6, 0, h);
  lake.addColorStop(0, '#d79a7a');
  lake.addColorStop(0.5, '#6e5c6a');
  lake.addColorStop(1, '#2f3441');
  g.fillStyle = lake;
  g.fillRect(0, h * 0.6, w, h * 0.4);
  // Sun reflection on the water: a soft column of light
  g.save();
  g.translate(sx, h * 0.6);
  g.scale(1, 5);
  const rf = g.createRadialGradient(0, 0, 0, 0, 0, w * 0.06);
  rf.addColorStop(0, 'rgba(251,227,180,0.7)');
  rf.addColorStop(1, 'rgba(251,227,180,0)');
  g.fillStyle = rf;
  g.fillRect(-w * 0.06, 0, w * 0.12, w * 0.06);
  g.restore();
  // Pine tree silhouettes and a cabin
  const tree = (x, base, s) => {
    g.fillStyle = '#232631';
    g.beginPath();
    g.moveTo(x, base - s * 2.6);
    g.lineTo(x + s * 0.7, base - s * 0.2);
    g.lineTo(x - s * 0.7, base - s * 0.2);
    g.fill();
    g.fillRect(x - s * 0.08, base - s * 0.3, s * 0.16, s * 0.3);
  };
  const shore = h * 0.62;
  g.fillStyle = '#262833';
  g.fillRect(0, shore - h * 0.012, w * 0.36, h * 0.03);
  for (let i = 0; i < 6; i++) tree(w * (0.03 + i * 0.055), shore, h * (0.05 + ((i * 7) % 4) * 0.012));
  const hx = w * 0.24;
  g.fillStyle = '#2a2c37';
  g.fillRect(hx, shore - h * 0.06, w * 0.06, h * 0.06);
  g.beginPath();
  g.moveTo(hx - w * 0.008, shore - h * 0.06);
  g.lineTo(hx + w * 0.03, shore - h * 0.1);
  g.lineTo(hx + w * 0.068, shore - h * 0.06);
  g.fill();
  g.fillStyle = '#f5c46e';
  g.fillRect(hx + w * 0.012, shore - h * 0.045, w * 0.012, h * 0.02);
  g.fillStyle = 'rgba(245,196,110,0.35)';
  g.fillRect(hx + w * 0.012, shore + h * 0.02, w * 0.012, h * 0.05);
  for (let i = 0; i < 5; i++) tree(w * (0.8 + i * 0.045), shore + h * 0.01, h * (0.045 + ((i * 5) % 3) * 0.012));
  g.fillStyle = '#262833';
  g.fillRect(w * 0.76, shore - h * 0.005, w * 0.24, h * 0.025);
}

let noiseBuf = null;
const getNoise = (ac) => {
  if (noiseBuf?.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
};

function clip(pts, f) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const fa = f(a);
    const fb = f(b);
    if (fa >= 0) out.push(a);
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

export default {
  id: 'page-flip',
  label: 'Flipping pages',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 12c-5-3-12-3-18-1v27c6-2 13-2 18 1"/><path d="M24 12v27" opacity=".45"/><path d="M24 12c4-3 9-4 14-3l-4 24c-4 0-7 2-10 6" opacity=".7"/><path d="M38 9c2 6 3 13 4 29-6-2-12-1-18 1"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const seed = (Math.random() * 1e9) | 0;

    // Content of each page: 0 endpaper, 1 title page, 2–19 illustrations, 20–21 the two-page illustration
    const order = [];
    let pool = shuffle(KINDS);
    while (order.length < 18) {
      if (!pool.length) pool = shuffle(KINDS);
      const k = pool.pop();
      if (order[order.length - 1] !== k) order.push(k);
    }
    const faces = ['endpaper', 'emblem', ...order, 'panoL', 'panoR'];
    const cache = new Map();

    let W = 0;
    let H = 0;
    let X0 = 0;
    let Y0 = 0;
    let bg = null;
    let pano = null;
    let k = 0; // Index of the spread currently open (0–LEAVES)
    let drag = null; // { dir, cy, off, p, limit }
    let anim = null; // { dir, cy, from, to, t, dur, done }
    let dirty = true;
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    let shine = -1;
    let last = null;

    /* ---------- Sound ---------- */

    const ac = audioContext();
    let hiss = null;
    let crackAcc = 0;
    const voice = (dur) => {
      if (ac.state !== 'running') return null;
      const g = ac.createGain();
      g.connect(audioOut());
      setTimeout(() => g.disconnect(), dur * 1000 + 300);
      return { t: ac.currentTime + 0.002, out: g };
    };
    const burst = (vo, type, f, q, gain, dur, at = 0) => {
      const s = ac.createBufferSource();
      s.buffer = getNoise(ac);
      const fl = ac.createBiquadFilter();
      fl.type = type;
      fl.frequency.value = f;
      fl.Q.value = q;
      const e = ac.createGain();
      const t = vo.t + at;
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(gain, t + 0.0008);
      e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(fl).connect(e).connect(vo.out);
      s.start(t, Math.random() * 1.5, dur + 0.02);
    };
    // Crackle of bending paper: amplitudes follow a power law p(E) ∝ E^-1.1 (many quiet, a few loud)
    const crackle = () => {
      const vo = voice(0.05);
      if (!vo) return;
      const a = 1 - 1.1;
      const lo = 0.02 ** a;
      const E = (lo + Math.random() * (1 - lo)) ** (1 / a);
      burst(vo, 'bandpass', rand(2000, 7000), 1.5, 0.05 + 0.5 * E, rand(0.002, 0.012));
    };
    const whump = (gain = 1) => {
      const vo = voice(0.25);
      if (!vo) return;
      burst(vo, 'lowpass', 450, 0.8, 0.5 * gain, 0.08);
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(rand(320, 420), vo.t);
      o.frequency.exponentialRampToValueAtTime(190, vo.t + 0.09);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, vo.t);
      e.gain.linearRampToValueAtTime(0.22 * gain, vo.t + 0.004);
      e.gain.exponentialRampToValueAtTime(0.0001, vo.t + 0.1);
      o.connect(e).connect(vo.out);
      o.start(vo.t);
      o.stop(vo.t + 0.13);
    };

    /* ---------- Layout and paper ---------- */

    const paperTex = (g, w, h, side) => {
      g.fillStyle = PAPER;
      g.fillRect(0, 0, w, h);
    };
    const finishPaper = (g, w, h, side) => {
      // Paper texture
      const rnd = seeded(seed + side * 13);
      g.fillStyle = 'rgba(120,90,60,0.05)';
      for (let i = 0; i < 160; i++) g.fillRect(rnd() * w, rnd() * h, 1, 1);
      // Shadow on the side near the spine
      const gx = side < 0 ? w : 0;
      const gg = g.createLinearGradient(gx, 0, gx - side * -w * 0.16, 0);
      gg.addColorStop(0, 'rgba(60,40,20,0.3)');
      gg.addColorStop(0.3, 'rgba(60,40,20,0.08)');
      gg.addColorStop(1, 'rgba(60,40,20,0)');
      g.fillStyle = gg;
      g.fillRect(0, 0, w, h);
      const og = g.createLinearGradient(side < 0 ? 0 : w, 0, side < 0 ? w * 0.06 : w * 0.94, 0);
      og.addColorStop(0, 'rgba(60,40,20,0.08)');
      og.addColorStop(1, 'rgba(60,40,20,0)');
      g.fillStyle = og;
      g.fillRect(0, 0, w, h);
    };
    // Page i (even on the left, odd on the right)
    const face = (i) => {
      if (i < 0 || i >= faces.length) i = -1; // Inside of the cover: a blank sheet
      if (cache.has(i)) return cache.get(i);
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(W * dpr);
      c.height = Math.ceil(H * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const side = i % 2 ? 1 : -1;
      const name = faces[i] ?? 'blank';
      paperTex(g, W, H, side);
      if (name === 'endpaper') endpaper(g, W, H);
      else if (name === 'emblem') emblem(g, W, H);
      else if (name === 'blank') g.fillStyle = PAPER;
      else if (name === 'panoL' || name === 'panoR') {
        if (!pano) {
          pano = document.createElement('canvas');
          pano.width = Math.ceil(W * 2 * dpr);
          pano.height = Math.ceil(H * dpr);
          const pg = pano.getContext('2d');
          pg.scale(dpr, dpr);
          panorama(pg, W * 2, H, seeded(seed + 99));
        }
        g.drawImage(pano, name === 'panoL' ? 0 : -W, 0, W * 2, H);
      } else PAGES[name](g, W, H, seeded(seed + i * 101));
      finishPaper(g, W, H, side);
      cache.set(i, c);
      return c;
    };
    const L = (s) => face(2 * s);
    const R = (s) => face(2 * s + 1);

    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - BOTTOM - 24;
      const aspect = v.h > v.w * 1.2 ? 0.64 : ASPECT;
      H = Math.min(ah * 0.94, (aw / 2 / aspect) * 0.95, 560);
      W = H * aspect;
      X0 = v.w / 2;
      Y0 = TOP + 12 + (ah - H) / 2;
      cache.clear();
      pano = null;
      renderBg();
      dirty = true;
    };

    const renderBg = () => {
      const dpr = v.dpr;
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * dpr);
      c.height = Math.ceil(v.h * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      g.fillStyle = '#231d18';
      g.fillRect(0, 0, v.w, v.h);
      const rnd = seeded(seed + 7);
      for (let i = 0; i < 30; i++) {
        const y = (i / 30) * v.h + rnd() * 6;
        g.fillStyle = `rgba(0,0,0,${0.08 + rnd() * 0.12})`;
        g.fillRect(0, y, v.w, 1 + rnd() * 1.5);
      }
      const lamp = g.createRadialGradient(X0 - W * 0.3, Y0, 0, X0, Y0 + H / 2, Math.max(v.w, v.h) * 0.7);
      lamp.addColorStop(0, 'rgba(255,214,160,0.2)');
      lamp.addColorStop(0.5, 'rgba(255,200,140,0.06)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.35)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      // Shadow of the book
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 30 * dpr;
      g.shadowOffsetY = 14 * dpr;
      g.fillStyle = '#2a2420';
      g.beginPath();
      g.roundRect(X0 - W - 14, Y0 - 8, W * 2 + 28, H + 22, 8);
      g.fill();
      g.restore();
      bg = c;
    };

    // Pre-render the next spread so dragging doesn't stutter
    let prefetchTimer = 0;
    const prefetch = () => {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        if (k < LEAVES) {
          L(k + 1);
          R(k + 1);
        }
        if (k > 0) {
          L(k - 1);
          R(k - 1);
        }
      }, 80);
    };

    layout();
    prefetch();
    const offResize = v.onResize(() => {
      layout();
      prefetch();
    });
    removeHint = api.hint({ x: X0 + W * 0.9, y: Y0 + H * 0.88, toX: X0 - W * 0.4, toY: Y0 + H * 0.8 });

    /* ---------- Fold geometry ---------- */

    const geo = (dir, cy, P) => {
      const C0 = [X0 + dir * W, cy];
      const near = [X0, cy];
      const far = [X0, cy === Y0 ? Y0 + H : Y0];
      let p = [P[0], P[1]];
      let d = Math.hypot(p[0] - near[0], p[1] - near[1]);
      if (d > W) p = [near[0] + ((p[0] - near[0]) * W) / d, near[1] + ((p[1] - near[1]) * W) / d];
      const diag = Math.hypot(W, H);
      d = Math.hypot(p[0] - far[0], p[1] - far[1]);
      if (d > diag) p = [far[0] + ((p[0] - far[0]) * diag) / d, far[1] + ((p[1] - far[1]) * diag) / d];
      const dx = C0[0] - p[0];
      const dy = C0[1] - p[1];
      const len = Math.hypot(dx, dy);
      const leaf = dir > 0 ? [[X0, Y0], [X0 + W, Y0], [X0 + W, Y0 + H], [X0, Y0 + H]] : [[X0 - W, Y0], [X0, Y0], [X0, Y0 + H], [X0 - W, Y0 + H]];
      if (len < 0.5) return { p, len: 0, leaf, S: leaf, F: [], Fr: [] };
      const n = [dx / len, dy / len];
      const M = [(C0[0] + p[0]) / 2, (C0[1] + p[1]) / 2];
      const md = M[0] * n[0] + M[1] * n[1];
      const side = (q) => q[0] * n[0] + q[1] * n[1] - md;
      const F = clip(leaf, side);
      const S = clip(leaf, (q) => -side(q));
      const refl = (q) => {
        const s = 2 * side(q);
        return [q[0] - s * n[0], q[1] - s * n[1]];
      };
      return { p, len, n, M, md, leaf, F, S, Fr: F.map(refl) };
    };

    /* ---------- Drawing ---------- */

    const path = (pts, ox = 0, oy = 0) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x + ox, y + oy) : ctx.moveTo(x + ox, y + oy)));
      ctx.closePath();
    };

    const drawBook = () => {
      // Cover
      const leftN = k + 1;
      const rightN = LEAVES - k + 1;
      const tl = Math.min(10, leftN * 1.1);
      const tr = Math.min(10, rightN * 1.1);
      ctx.fillStyle = '#3b4a42';
      ctx.beginPath();
      ctx.roundRect(X0 - W - tl - 8, Y0 - 6, W * 2 + tl + tr + 16, H + 16, 6);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(X0 - W - tl - 8, Y0 - 6, W * 2 + tl + tr + 16, 1.5);
      // Page-block thickness on both sides
      const stack = (x, w, t, sgn) => {
        ctx.fillStyle = '#d6cbb3';
        ctx.fillRect(sgn < 0 ? x - t : x, Y0 + 1, w + t, H + t * 0.5);
        ctx.strokeStyle = 'rgba(120,100,70,0.35)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        for (let i = 1; i < t; i += 1.6) {
          const ex = sgn < 0 ? x - i : x + w + i;
          ctx.moveTo(ex, Y0 + 2);
          ctx.lineTo(ex, Y0 + H + i * 0.5);
          ctx.moveTo(sgn < 0 ? ex : x, Y0 + H + i * 0.5);
          ctx.lineTo(sgn < 0 ? X0 : ex, Y0 + H + i * 0.5);
        }
        ctx.stroke();
      };
      stack(X0 - W, W, tl, -1);
      stack(X0, W, tr, 1);
    };

    const drawFlip = (dir, cy, P) => {
      const G = geo(dir, cy, P);
      const front = dir > 0 ? R(k) : L(k);
      const back = dir > 0 ? L(k + 1) : R(k - 1);
      const under = dir > 0 ? R(k + 1) : L(k - 1);
      const stay = dir > 0 ? L(k) : R(k);
      const lx = dir > 0 ? X0 : X0 - W; // Position of the page being turned
      const ox = dir > 0 ? X0 - W : X0; // The other page
      ctx.drawImage(stay, ox, Y0, W, H);
      ctx.drawImage(under, lx, Y0, W, H);
      if (G.S.length > 2) {
        ctx.save();
        path(G.S);
        ctx.clip();
        ctx.drawImage(front, lx, Y0, W, H);
        ctx.restore();
      }
      if (G.F.length < 3) return G;
      const { n, M } = G;
      const sw = clamp(G.len * 0.35, 6, W * 0.35);
      // Shadow on the page under the lifted part
      ctx.save();
      path(G.F);
      ctx.clip();
      const sg = ctx.createLinearGradient(M[0], M[1], M[0] + n[0] * sw, M[1] + n[1] * sw);
      sg.addColorStop(0, 'rgba(30,20,10,0.38)');
      sg.addColorStop(1, 'rgba(30,20,10,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(X0 - W - 20, Y0 - 20, W * 2 + 40, H + 40);
      ctx.restore();
      // Shadow the lifted flap casts on the book
      path(G.Fr, -n[0] * 5, -n[1] * 5 + 4);
      ctx.fillStyle = 'rgba(20,12,6,0.12)';
      ctx.fill();
      path(G.Fr, -n[0] * 2, -n[1] * 2 + 2);
      ctx.fillStyle = 'rgba(20,12,6,0.12)';
      ctx.fill();
      // Back side: mirror across the spine first, then across the fold line
      ctx.save();
      path(G.Fr);
      ctx.clip();
      const a = 1 - 2 * n[0] * n[0];
      const b = -2 * n[0] * n[1];
      const d = 1 - 2 * n[1] * n[1];
      ctx.transform(a, b, b, d, 2 * G.md * n[0], 2 * G.md * n[1]);
      ctx.transform(-1, 0, 0, 1, 2 * X0, 0);
      ctx.drawImage(back, ox, Y0, W, H);
      ctx.restore();
      // Curl shading: bright near the fold line, dark at the far end
      ctx.save();
      path(G.Fr);
      ctx.clip();
      const far = G.len / 2;
      const cg = ctx.createLinearGradient(M[0], M[1], M[0] - n[0] * far, M[1] - n[1] * far);
      cg.addColorStop(0, 'rgba(255,250,240,0.0)');
      cg.addColorStop(0.08, 'rgba(255,250,240,0.22)');
      cg.addColorStop(0.35, 'rgba(255,250,240,0.04)');
      cg.addColorStop(1, 'rgba(60,40,20,0.16)');
      ctx.fillStyle = cg;
      ctx.fillRect(X0 - W * 2, Y0 - H, W * 4, H * 3);
      ctx.restore();
      path(G.Fr);
      ctx.strokeStyle = 'rgba(90,70,45,0.25)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      return G;
    };

    const draw = () => {
      ctx.drawImage(bg, 0, 0, v.w, v.h);
      drawBook();
      const f = drag ?? anim;
      if (f) drawFlip(f.dir, f.cy, f.p);
      else {
        ctx.drawImage(L(k), X0 - W, Y0, W, H);
        ctx.drawImage(R(k), X0, Y0, W, H);
      }
      // Crease at the spine
      const sg = ctx.createLinearGradient(X0 - 6, 0, X0 + 6, 0);
      sg.addColorStop(0, 'rgba(40,25,10,0)');
      sg.addColorStop(0.5, 'rgba(40,25,10,0.22)');
      sg.addColorStop(1, 'rgba(40,25,10,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(X0 - 6, Y0, 12, H);
      if (shine >= 0 && shine <= 1) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(X0 - W, Y0, W * 2, H);
        ctx.clip();
        const x = lerp(X0 - W * 1.6, X0 + W * 1.6, ease.inOutSine(shine));
        const gr = ctx.createLinearGradient(x - W * 0.3, Y0, x + W * 0.3, Y0 + H * 0.3);
        gr.addColorStop(0, 'rgba(255,245,225,0)');
        gr.addColorStop(0.5, 'rgba(255,245,225,0.22)');
        gr.addColorStop(1, 'rgba(255,245,225,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(X0 - W, Y0, W * 2, H);
        ctx.restore();
      }
    };

    /* ---------- Interaction ---------- */

    const corner = (dir, y) => (y < Y0 + H / 2 ? Y0 : Y0 + H);

    const startAnim = (dir, cy, from, complete) => {
      const to = complete ? [X0 - dir * W, cy] : [X0 + dir * W, cy];
      const dist = Math.abs(to[0] - from[0]);
      anim = { dir, cy, from, to, p: from, t: 0, dur: reducedMotion ? 0.18 : clamp(dist / (W * 2.4), 0.16, 0.42), complete };
      if (complete) api.sfx.swish({ dur: anim.dur + 0.05, gain: 0.35, from: 900, to: 2600 });
    };

    const canFlip = (dir) => (dir > 0 ? k < LEAVES : k > 0);

    // Finish a page turn (when the animation ends, or skip to the end when the user hurries to the next page)
    const endAnim = () => {
      const a = anim;
      anim = null;
      if (!a.complete) return;
      k += a.dir;
      prefetch();
      whump(1);
      api.haptic(12);
      if (k === LEAVES && !finished) {
        finished = true;
        shine = 0;
        doneTimer = setTimeout(() => api.done(), 520);
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (anim) endAnim();
        if (drag || finished) return;
        if (p.x < X0 - W - 20 || p.x > X0 + W + 20 || p.y < Y0 - 20 || p.y > Y0 + H + 20) return;
        removeHint?.();
        removeHint = null;
        const dir = p.x >= X0 ? 1 : -1;
        const cy = corner(dir, p.y);
        const C0 = [X0 + dir * W, cy];
        // The page that can't be picked up (left of the first page) can only lift slightly
        drag = { dir, cy, off: [C0[0] - p.x, C0[1] - p.y], p: C0, start: [p.x, p.y], t: performance.now(), limit: canFlip(dir) ? Infinity : W * 0.12, vx: 0 };
        if (!hiss) hiss = api.sfx.hiss({ type: 'bandpass', freq: 2500, q: 0.7 });
        last = { x: p.x, y: p.y, t: performance.now(), area: 0 };
        dirty = true;
      },
      move(p, held) {
        if (!held || !drag) return;
        let q = [p.x + drag.off[0], p.y + drag.off[1]];
        const C0 = [X0 + drag.dir * W, drag.cy];
        const dl = Math.hypot(q[0] - C0[0], q[1] - C0[1]);
        if (dl > drag.limit) q = [C0[0] + ((q[0] - C0[0]) * drag.limit) / dl, C0[1] + ((q[1] - C0[1]) * drag.limit) / dl];
        drag.p = q;
        const now = performance.now();
        const dt = Math.max(1, now - last.t) / 1000;
        const spd = Math.hypot(p.x - last.x, p.y - last.y) / dt;
        drag.vx = lerp(drag.vx, (p.x - last.x) / dt, 0.4);
        // Paper friction: center frequency and volume follow the speed
        const lv = clamp(spd / 1400, 0, 1);
        hiss?.set(Math.sqrt(lv) * 0.6, 1000 + 5000 * lv);
        // The faster the bend, the denser the crackle
        const G = geo(drag.dir, drag.cy, q);
        const def = G.len;
        crackAcc += (Math.abs(def - last.area) / W) * 26;
        while (crackAcc >= 1) {
          crackAcc--;
          crackle();
        }
        last = { x: p.x, y: p.y, t: now, area: def };
        dirty = true;
      },
      up(p) {
        if (!drag) return;
        hiss?.set(0);
        const d = drag;
        drag = null;
        const moved = Math.hypot(p.x - d.start[0], p.y - d.start[1]);
        const G = geo(d.dir, d.cy, d.p);
        const quick = performance.now() - d.t < 300;
        if (!canFlip(d.dir)) {
          startAnim(d.dir, d.cy, G.p, false);
          if (moved < 8) whump(0.4);
        } else if (moved < 8 && quick) {
          // Tap: the page turns on its own
          startAnim(d.dir, d.cy, [X0 + d.dir * W * 0.96, d.cy - (d.cy === Y0 ? -1 : 1) * H * 0.02], true);
        } else {
          const crossed = d.dir > 0 ? G.p[0] < X0 : G.p[0] > X0;
          const flick = d.dir > 0 ? d.vx < -700 : d.vx > 700;
          startAnim(d.dir, d.cy, G.p, crossed || flick);
        }
        dirty = true;
      },
    });

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      if (anim) {
        anim.t = Math.min(1, anim.t + dt / anim.dur);
        const e = ease.outCubic(anim.t);
        const lift = anim.complete && !reducedMotion ? Math.sin(Math.PI * e) * H * 0.1 * (anim.cy === Y0 ? -1 : 1) : 0;
        anim.p = [lerp(anim.from[0], anim.to[0], e), lerp(anim.from[1], anim.to[1], e) - lift];
        if (Math.random() < dt * 30 * Math.sin(Math.PI * e)) crackle();
        if (anim.t >= 1) endAnim();
        dirty = true;
      }
      if (shine >= 0 && shine <= 1) {
        shine = reducedMotion ? 2 : shine + dt / 0.9;
        dirty = true;
      }
      if (!dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      clearTimeout(prefetchTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      hiss?.stop();
      v.destroy();
    };
  },
};
