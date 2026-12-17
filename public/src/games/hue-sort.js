import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, ease, reducedMotion } from '../kit.js';

// Color gradient puzzle: the four corners stay fixed (marked with small dots); swap the shuffled tiles back to their places in the gradient.

const TOP = 76;
const BOTTOM = 28;

/* ---------- OKLab ---------- */
const labToLinear = ([L, a, b]) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};
const gamma = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const toRgb = (lab) => labToLinear(lab).map((c) => Math.round(clamp(gamma(clamp(c, 0, 1)), 0, 1) * 255));
const inGamut = (lab) => labToLinear(lab).every((c) => c > -0.001 && c < 1.001);
// OKLCH → OKLab; lowers chroma until the color fits in sRGB
const fromLch = (L, C, h) => {
  const r = (h * Math.PI) / 180;
  let lab;
  do {
    lab = [L, C * Math.cos(r), C * Math.sin(r)];
    C -= 0.004;
  } while (C > 0 && !inGamut(lab));
  return lab;
};
const mix = (p, q, t) => p.map((v, i) => lerp(v, q[i], t));
const bilinear = (k, u, v) => mix(mix(k[0], k[1], u), mix(k[2], k[3], u), v);
const deltaE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

// One set of soft corner colors per round [top-left, top-right, bottom-left, bottom-right]: one diagonal varies lightness, the other varies hue
function pickCorners() {
  // Blue, purple and magenta take at most one corner, to avoid an all blue-purple gradient
  const deg = (h) => ((h % 360) + 360) % 360;
  const cool = (h) => deg(h) > 230 && deg(h) < 335;
  let hues;
  do {
    const h0 = rand(0, 360);
    const spread = rand(60, 85);
    hues = [h0, h0 + spread, h0 - spread, h0 + rand(-20, 20)];
  } while (hues.filter(cool).length > 1);
  const L = [rand(0.82, 0.86), rand(0.69, 0.74), rand(0.6, 0.65), rand(0.48, 0.53)];
  const C = [rand(0.06, 0.085), rand(0.08, 0.11), rand(0.08, 0.11), rand(0.06, 0.09)];
  let k = hues.map((h, i) => fromLch(L[i], C[i], h));
  // Randomly mirror/transpose so the light corner isn't always top-left
  if (Math.random() < 0.5) k = [k[1], k[0], k[3], k[2]];
  if (Math.random() < 0.5) k = [k[2], k[3], k[0], k[1]];
  if (Math.random() < 0.5) k = [k[0], k[2], k[1], k[3]];
  return k;
}

export default {
  id: 'hue-sort',
  label: 'Color gradient puzzle',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="10" height="10" rx="2.5"/><rect x="19" y="6" width="10" height="10" rx="2.5" opacity=".8"/><rect x="32" y="6" width="10" height="10" rx="2.5" opacity=".6"/><rect x="6" y="19" width="10" height="10" rx="2.5" opacity=".8"/><rect x="19" y="19" width="10" height="10" rx="2.5" opacity=".6"/><rect x="32" y="19" width="10" height="10" rx="2.5" opacity=".45"/><rect x="6" y="32" width="10" height="10" rx="2.5" opacity=".6"/><rect x="19" y="32" width="10" height="10" rx="2.5" opacity=".45"/><rect x="32" y="32" width="10" height="10" rx="2.5" opacity=".3"/><circle cx="11" cy="11" r=".8"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    // The logical grid is always portrait (cols < rows); landscape screens display it transposed
    const short = Math.min(v.w - 32, v.h - TOP - BOTTOM) >= 330 ? 5 : 4;
    const cols = short;
    const rows = short + 1;
    const N = cols * rows;
    const cornerIds = [0, cols - 1, N - cols, N - 1];

    let corners;
    let labs;
    for (let t = 0; t < 40; t++) {
      corners = pickCorners();
      labs = Array.from({ length: N }, (_, i) =>
        bilinear(corners, (i % cols) / (cols - 1), Math.floor(i / cols) / (rows - 1)));
      let min = Infinity;
      for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) min = Math.min(min, deltaE(labs[a], labs[b]));
      if (min > 0.032) break;
    }

    const cells = labs.map((lab, i) => ({
      home: i,
      fill: `rgb(${toRgb(lab).join(' ')})`,
      fixed: cornerIds.includes(i),
      light: lab[0] > 0.64,
      x: 0,
      y: 0,
      s: 1,
      sv: 0,
      glow: 0,
    }));

    // Shuffle 8–12 tiles, each at least two steps from home so the mix is visible
    const slots = cells.map((_, i) => i);
    const movable = cells.filter((c) => !c.fixed).map((c) => c.home);
    const k = Math.min(movable.length - 4, Math.round(rand(8, 12)));
    const far = (a, b) => Math.abs((a % cols) - (b % cols)) + Math.abs(Math.floor(a / cols) - Math.floor(b / cols));
    let pick = null;
    let to = null;
    for (let t = 0; t < 120 && !to; t++) {
      const p = shuffle(movable).slice(0, k);
      const q = shuffle(p);
      if (p.every((a, j) => far(a, q[j]) >= (t < 100 ? 2 : 1))) [pick, to] = [p, q];
    }
    if (!to) {
      pick = shuffle(movable).slice(0, k);
      to = [...pick.slice(1), pick[0]];
    }
    pick.forEach((home, j) => (slots[to[j]] = home));
    const mixed = new Set(pick);

    let tr = false; // Whether the grid is transposed
    let dc = cols;
    let dr = rows;
    let cw = 0;
    let ch = 0;
    let bx = 0;
    let by = 0;
    let gap = 4;
    let rad = 8;
    let dirty = true;

    // Smooth gradient for the ending (low-res offscreen canvas; scaling it up interpolates naturally)
    const smooth = document.createElement('canvas');
    const buildSmooth = () => {
      const W = dc * 8;
      const H = dr * 8;
      smooth.width = W;
      smooth.height = H;
      const sctx = smooth.getContext('2d');
      const img = sctx.createImageData(W, H);
      for (let py = 0; py < H; py++) {
        for (let px = 0; px < W; px++) {
          const du = clamp((((px + 0.5) / W) * dc - 0.5) / (dc - 1), 0, 1);
          const dv = clamp((((py + 0.5) / H) * dr - 0.5) / (dr - 1), 0, 1);
          const rgb = toRgb(tr ? bilinear(corners, dv, du) : bilinear(corners, du, dv));
          img.data.set([...rgb, 255], (py * W + px) * 4);
        }
      }
      sctx.putImageData(img, 0, 0);
    };

    const disp = (i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      return tr ? [r, c] : [c, r];
    };
    const center = (i) => {
      const [x, y] = disp(i);
      return [bx + (x + 0.5) * cw, by + (y + 0.5) * ch];
    };
    const slotAt = (x, y) => {
      const a = Math.floor((x - bx) / cw);
      const b = Math.floor((y - by) / ch);
      if (a < 0 || b < 0 || a >= dc || b >= dr) return -1;
      return tr ? a * cols + b : b * cols + a;
    };

    let first = true;
    let removeHint = null;
    let touched = false;
    const hintFrom = to[Math.floor(Math.random() * k)];
    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - BOTTOM;
      const wasTr = tr;
      tr = aw > ah;
      dc = tr ? rows : cols;
      dr = tr ? cols : rows;
      const s = Math.min(aw / dc, ah / dr, 104);
      cw = Math.min(aw / dc, s * 1.25);
      ch = Math.min(ah / dr, s * 1.25);
      bx = (v.w - cw * dc) / 2;
      by = TOP + (ah - ch * dr) / 2;
      gap = clamp(Math.min(cw, ch) * 0.07, 3, 7);
      rad = Math.min(cw, ch) * 0.16;
      if (first || wasTr !== tr) buildSmooth();
      if (first) {
        slots.forEach((id, i) => ([cells[id].x, cells[id].y] = center(i)));
        first = false;
      }
      // Until the first interaction, the hint moves to the new position after rotation
      if (!touched) {
        removeHint?.();
        const [x, y] = center(hintFrom);
        const [toX, toY] = center(slots[hintFrom]);
        removeHint = api.hint({ x, y, toX, toY });
      }
      dirty = true;
    };
    layout();
    const offResize = v.onResize(layout);

    /* ---------- Interaction ---------- */
    let press = null; // { id, slot, x0, y0, ox, oy, px, py, moved }
    let dragged = null;
    let selected = -1;
    let hover = -1;
    let finished = false;
    let mergeT = -1;
    let origin = [0, 0];
    const timers = [];
    const later = (f, ms) => timers.push(setTimeout(f, ms));

    const correctMixed = () => pick.filter((h) => slots[h] === h).length;

    const complete = (last) => {
      finished = true;
      selected = -1;
      // The ripple starts from the corner nearest the last move
      const [x, y] = disp(last);
      origin = [x < dc / 2 ? 0 : dc - 1, y < dr / 2 ? 0 : dr - 1];
      mergeT = 0;
      later(() => api.sfx.swish({ dur: 0.55, gain: 0.3, from: 600, to: 2400 }), 120);
      later(() => api.done(), 420);
    };

    const swap = (a, b) => {
      [slots[a], slots[b]] = [slots[b], slots[a]];
      const fresh = [a, b].filter((i) => slots[i] === i);
      if (fresh.length) {
        const n = correctMixed();
        fresh.forEach((i, j) => {
          cells[i].sv += reducedMotion ? 0 : 3.2;
          cells[i].glow = 1;
          later(() => api.sfx.note(n - fresh.length + j - 2), j * 90);
        });
        api.sfx.click({ pitch: 1.05, gain: 0.8 });
        api.haptic(fresh.length > 1 ? [8, 50, 8] : 10);
      } else {
        api.sfx.tick({ pitch: 1.35, gain: 0.32 });
        api.haptic(5);
      }
      dirty = true;
      if (slots.every((id, i) => id === i)) complete(b);
    };

    const movableAt = (i) => i >= 0 && !cells[slots[i]].fixed;
    // Touching a fixed corner: a bounce shows it can't move
    const boing = (i) => {
      if (reducedMotion) cells[slots[i]].glow = 0.6;
      else cells[slots[i]].sv -= 2.4;
      api.sfx.tick({ pitch: 0.85, gain: 0.28 });
      api.haptic(4);
      dirty = true;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (finished || press) return;
        touched = true;
        removeHint?.();
        removeHint = null;
        const i = slotAt(p.x, p.y);
        if (i >= 0 && !movableAt(i)) boing(i);
        if (!movableAt(i)) {
          if (selected >= 0) {
            selected = -1;
            dirty = true;
          }
          return;
        }
        const c = cells[slots[i]];
        press = { id: p.id, slot: i, x0: p.x, y0: p.y, ox: p.x - c.x, oy: p.y - c.y, px: p.x, py: p.y, moved: false };
      },
      move(p, held) {
        if (!held || !press || p.id !== press.id) return;
        press.px = p.x;
        press.py = p.y;
        if (!press.moved && Math.hypot(p.x - press.x0, p.y - press.y0) > 8) {
          press.moved = true;
          dragged = cells[slots[press.slot]];
          selected = -1;
          api.sfx.tick({ pitch: 1.7, gain: 0.16 });
        }
        if (press.moved) {
          const j = slotAt(p.x - press.ox, p.y - press.oy);
          hover = j !== press.slot && movableAt(j) ? j : -1;
          dirty = true;
        }
      },
      up(p) {
        if (!press || p.id !== press.id) return;
        const from = press.slot;
        if (press.moved) {
          const j = slotAt(p.x - press.ox, p.y - press.oy);
          dragged = null;
          hover = -1;
          if (j !== from && movableAt(j)) swap(from, j);
          else if (j >= 0 && j !== from) boing(j);
        } else if (selected < 0) {
          selected = from;
          api.sfx.tick({ pitch: 1.7, gain: 0.16 });
        } else if (selected === from) {
          selected = -1;
        } else {
          const s = selected;
          selected = -1;
          swap(s, from);
        }
        press = null;
        dirty = true;
      },
    });

    /* ---------- Drawing ---------- */
    const box = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y - h / 2, w, h, r);
    };

    // While merging, inner corners turn square, leaving only the four outer corners of the board rounded
    const radii = (i, merge) => {
      const r = rad * (1 - merge);
      if (!merge) return r;
      const [x, y] = disp(i);
      const L = x === 0;
      const R = x === dc - 1;
      const T = y === 0;
      const B = y === dr - 1;
      return [T && L ? rad : r, T && R ? rad : r, B && R ? rad : r, B && L ? rad : r];
    };

    const drawCell = (c, merge = 0, pulse = 0, slot = -1) => {
      const g = gap * (1 - merge);
      const sc = c.s * (1 + pulse);
      const w = (cw - g) * sc + merge;
      const h = (ch - g) * sc + merge;
      const lifted = c === dragged || (selected >= 0 && c === cells[slots[selected]]);
      if (lifted) {
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.45)';
        ctx.shadowBlur = 16 * v.dpr;
        ctx.shadowOffsetY = 7 * v.dpr;
      }
      box(c.x, c.y, w, h, merge ? radii(slot, merge) : rad);
      ctx.fillStyle = c.fill;
      ctx.fill();
      if (lifted) ctx.restore();
      if (c.glow > 0) {
        box(c.x, c.y, w - 3, h - 3, Math.max(0, rad - 1.5));
        ctx.strokeStyle = `rgba(255,250,240,${0.7 * c.glow})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (selected >= 0 && c === cells[slots[selected]] && !dragged) {
        box(c.x, c.y, w + 7, h + 7, rad + 3.5);
        ctx.strokeStyle = 'rgba(239,232,220,0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (c.fixed && merge < 1) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, clamp(Math.min(cw, ch) * 0.055, 3, 5), 0, Math.PI * 2);
        ctx.fillStyle = c.light ? `rgba(29,27,25,${0.5 * (1 - merge)})` : `rgba(255,255,255,${0.6 * (1 - merge)})`;
        ctx.fill();
      }
    };

    const SPREAD = 0.055; // Ripple delay per tile
    const CELL_T = 0.42;
    const mergeEnd = () => Math.hypot(dc, dr) * SPREAD + CELL_T;

    const draw = () => {
      v.clear();
      const pad = gap * 1.4;
      const bw = cw * dc;
      const bh = ch * dr;
      // Tray
      ctx.beginPath();
      ctx.roundRect(bx - pad, by - pad, bw + pad * 2, bh + pad * 2, rad + pad);
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fill();

      if (mergeT >= 0) {
        const end = mergeEnd();
        for (let i = 0; i < N; i++) {
          const c = cells[slots[i]];
          const [x, y] = disp(i);
          const d = Math.hypot(x - origin[0], y - origin[1]) * SPREAD;
          const p = reducedMotion ? clamp(mergeT / 0.3, 0, 1) : clamp((mergeT - d) / CELL_T, 0, 1);
          const pulse = reducedMotion ? 0 : 0.07 * Math.sin(Math.PI * p);
          drawCell(c, ease.inOutSine(p), pulse, i);
        }
        const a = clamp((mergeT - (reducedMotion ? 0.3 : end - 0.12)) / 0.3, 0, 1);
        if (a > 0) {
          ctx.save();
          ctx.globalAlpha = a;
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, rad);
          ctx.clip();
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(smooth, bx, by, bw, bh);
          ctx.restore();
        }
        return;
      }

      if (dragged) {
        const [x, y] = center(press.slot);
        box(x, y, cw - gap, ch - gap, rad);
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fill();
      }
      // Draw resting tiles first; moving, selected and dragged tiles go on top
      const top = [];
      for (let i = 0; i < N; i++) {
        const c = cells[slots[i]];
        if (c === dragged) continue;
        const [x, y] = center(i);
        if (i === selected || Math.abs(c.x - x) + Math.abs(c.y - y) > 1) top.push(c);
        else drawCell(c);
      }
      top.forEach((c) => drawCell(c));
      if (dragged) drawCell(dragged);
    };

    const stopLoop = loop((dt) => {
      let anim = false;
      const kPos = 1 - Math.exp(-dt * 18);
      for (let i = 0; i < N; i++) {
        const c = cells[slots[i]];
        if (c === dragged) {
          c.x = press.px - press.ox;
          c.y = press.py - press.oy;
        } else {
          const [x, y] = center(i);
          c.x += (x - c.x) * kPos;
          c.y += (y - c.y) * kPos;
          if (Math.abs(x - c.x) + Math.abs(y - c.y) > 0.3) anim = true;
          else [c.x, c.y] = [x, y];
        }
        const ts = c === dragged ? 1.08 : i === selected ? 1.05 : i === hover ? 0.9 : 1;
        c.sv += (ts - c.s) * 420 * dt;
        c.sv *= Math.exp(-22 * dt);
        c.s += c.sv * dt;
        if (Math.abs(c.sv) > 0.004 || Math.abs(ts - c.s) > 0.001) anim = true;
        else [c.s, c.sv] = [ts, 0];
        if (c.glow > 0) {
          c.glow = Math.max(0, c.glow - dt / 0.55);
          anim = true;
        }
      }
      if (mergeT >= 0 && mergeT < mergeEnd() + 0.3) {
        mergeT += dt;
        anim = true;
      }
      if (!anim && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      timers.forEach(clearTimeout);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
