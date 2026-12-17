import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Flip Pop It: rows of half-domes on a rainbow silicone board. Press one and it dents in with a "pop" (it does not burst).
// When one side is done, the board flips upside down, all the bubbles on the other side stand up again, and another round begins.

const TOP = 76;
const BOTTOM = 24;
const FLIP_T = 0.78;
const RAINBOW = ['#d9675f', '#e78d55', '#e8bd56', '#93bf6e', '#52ab9f', '#5f93cc', '#9b7fcb'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

const css = (c, k = 0) => {
  const t = k >= 0 ? c.map((x) => x + (255 - x) * k) : c.map((x) => x * (1 + k));
  return `rgb(${t.map((x) => Math.round(x)).join(',')})`;
};
const rainbowAt = (u) => {
  const f = clamp(u, 0, 1) * (RAINBOW.length - 1);
  const i = Math.min(RAINBOW.length - 2, Math.floor(f));
  return RAINBOW[i].map((x, j) => lerp(x, RAINBOW[i + 1][j], f - i));
};

// Outline shape: a polar radius function, with coordinates normalized to [-1, 1]
const SHAPES = [
  { grid: 'sq', r: (a) => (Math.abs(Math.cos(a)) ** 4 + Math.abs(Math.sin(a)) ** 4) ** -0.25 },
  { grid: 'hex', r: () => 1 },
  { grid: 'hex', r: (a) => 0.91 + 0.09 * Math.cos(8 * a) },
  {
    grid: 'hex',
    r: (a) => {
      const s = Math.PI / 3;
      const m = (((a % s) + s) % s) - s / 2;
      return lerp(Math.cos(s / 2) / Math.cos(m), 0.94, 0.3);
    },
  },
];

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
function sine(a, t, f0, f1, glide, peak, attack, decay) {
  const o = a.createOscillator();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + glide);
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

// A silicone bubble pushed through: a short 400→200 Hz sine "pop" + a little muffled air squeezed out
function popSound(p, g = 1) {
  const a = AC();
  if (!a || !voice(90)) return;
  const t = a.currentTime;
  sine(a, t, 400 * p, 200 * p, 0.02, 0.55 * g, 0.0015, 0.045);
  sine(a, t, 760 * p, 430 * p, 0.012, 0.1 * g, 0.001, 0.018);
  noise(a, t, 'lowpass', 1150 * p, 0.8, 0.32 * g, 0.001, 0.024);
  noise(a, t, 'bandpass', 2700, 1.4, 0.1 * g, 0.0005, 0.005);
}
// Pressing one that is already dented: soft and muffled
function dullSound() {
  const a = AC();
  if (!a || !voice(80)) return;
  const t = a.currentTime;
  sine(a, t, 210, 150, 0.03, 0.22, 0.002, 0.04);
  noise(a, t, 'lowpass', 650, 0.7, 0.16, 0.002, 0.03);
}
// Poking the board: the whole silicone sheet goes boing
function slabSound(g = 1) {
  const a = AC();
  if (!a || !voice(160)) return;
  const t = a.currentTime;
  sine(a, t, 150, 92, 0.08, 0.38 * g, 0.003, 0.1);
  sine(a, t + 0.004, 230, 180, 0.06, 0.08 * g, 0.003, 0.06);
  noise(a, t, 'lowpass', 850, 0.7, 0.26 * g, 0.002, 0.05);
}

function makeNoise() {
  const c = document.createElement('canvas');
  c.width = c.height = 80;
  const g = c.getContext('2d');
  const img = g.createImageData(80, 80);
  for (let i = 0; i < img.data.length; i += 4) {
    const x = Math.random() < 0.5 ? 255 : 0;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = x;
    img.data[i + 3] = Math.random() * 18;
  }
  g.putImageData(img, 0, 0);
  return c;
}

export default {
  id: 'pop-it',
  label: 'Pop it',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="7" width="38" height="34" rx="13"/><circle cx="17" cy="18.5" r="5"/><circle cx="31" cy="18.5" r="5"/><circle cx="17" cy="30.5" r="5"/><circle cx="31" cy="30.5" r="5" opacity=".4"/><path d="M14 17a3.5 3.5 0 0 1 2.5-2.5M28 17a3.5 3.5 0 0 1 2.5-2.5" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const grain = makeNoise();

    const area = () => {
      const b = BOTTOM + safeInsets().bottom;
      return { x: 16, y: TOP + 6, w: v.w - 32, h: v.h - TOP - 6 - b };
    };

    /* ---------- Board shape and bubble layout: set by the first frame, then only scaled proportionally ---------- */

    const A0 = area();
    const asp = clamp(A0.h / A0.w, 0.72, 1.32);
    const W = Math.min(A0.w * 0.92, A0.h / asp, 560);
    const H = W * asp;
    const shape = SHAPES[Math.floor(rand(0, SHAPES.length))];
    const inside = (x, y, m = 1) => {
      const nx = x / (W / 2);
      const ny = y / (H / 2);
      return Math.hypot(nx, ny) <= shape.r(Math.atan2(ny, nx)) * m;
    };
    const layoutGrid = (d) => {
      const rb = d * (shape.grid === 'hex' ? 0.41 : 0.39);
      const dy = shape.grid === 'hex' ? d * 0.866 : d;
      const out = [];
      const ky = Math.ceil(H / dy);
      const kx = Math.ceil(W / d);
      for (let j = -ky; j <= ky; j++) {
        const off = shape.grid === 'hex' && Math.abs(j) % 2 ? 0.5 : 0;
        for (let i = -kx - 1; i <= kx; i++) {
          const x = (i + off) * d;
          const y = j * dy;
          let ok = inside(x, y, 0.9);
          for (let s = 0; ok && s < 12; s++) {
            const a = (s / 12) * Math.PI * 2;
            ok = inside(x + Math.cos(a) * rb * 1.42, y + Math.sin(a) * rb * 1.42, 0.97);
          }
          if (ok) out.push({ x, y });
        }
      }
      return { rb, pts: out };
    };
    let d = Math.min(W, H) / 2.4;
    let grid = layoutGrid(d);
    while (grid.pts.length < 26 && d > 30) {
      d *= 0.97;
      grid = layoutGrid(d);
    }
    const rb = grid.rb;
    // One rainbow color per row
    const ys = [...new Set(grid.pts.map((p) => Math.round(p.y)))].sort((a, b) => a - b);
    const rows = ys.map((y, i) => ({ y, c: rainbowAt(ys.length > 1 ? i / (ys.length - 1) : 0) }));
    const bubbles = grid.pts.map((p) => {
      const r = ys.indexOf(Math.round(p.y));
      return { x: p.x, y: p.y, row: r, pressed: false, k: 1, sq: 1, sqv: 0, rip: 1 };
    });
    const thick = clamp(Math.min(W, H) * 0.028, 5, 12);
    const pad = Math.max(30, thick * 3);

    // Outline polygon (local coordinates)
    const outline = new Path2D();
    for (let i = 0; i <= 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      const r = shape.r(a);
      const x = Math.cos(a) * r * (W / 2);
      const y = Math.sin(a) * r * (H / 2);
      if (i) outline.lineTo(x, y);
      else outline.moveTo(x, y);
    }
    outline.closePath();

    let side = 0;
    let left = bubbles.length;
    let S = 1;
    let cx = 0;
    let cy = 0;
    let body = null;
    let shadow = null;
    let sprites = [];
    let flip = null; // { t, A, B }
    let ending = -1;
    let wob = 0;
    let wobV = 0;
    let dirty = true;
    let removeHint = null;
    let flipTimer = 0;
    let doneTimer = 0;
    const touching = new Map();

    /* ---------- Offscreen images ---------- */

    const canvasFor = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * S * v.dpr);
      c.height = Math.ceil(h * S * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(S * v.dpr, 0, 0, S * v.dpr, (w / 2) * S * v.dpr, (h / 2) * S * v.dpr);
      return { c, g };
    };

    const bandGradient = (g, k) => {
      const gr = g.createLinearGradient(0, -H / 2, 0, H / 2);
      const sorted = [...rows].sort((a, b) => a.y - b.y);
      sorted.forEach((r, i) => {
        const y0 = i ? (sorted[i - 1].y + r.y) / 2 : -H / 2;
        const y1 = i < sorted.length - 1 ? (sorted[i + 1].y + r.y) / 2 : H / 2;
        const col = css(r.c, k);
        gr.addColorStop(clamp((y0 + H / 2) / H, 0, 1), col);
        gr.addColorStop(clamp((y1 + H / 2) / H, 0, 1), col);
      });
      return gr;
    };

    const renderBody = () => {
      const { c, g } = canvasFor(W + pad * 2, H + pad * 2);
      // Board thickness: a dark side offset downward
      g.save();
      g.translate(0, thick);
      g.fillStyle = bandGradient(g, -0.42);
      g.fill(outline);
      g.restore();
      for (let i = thick; i > 0; i -= 1.5) {
        g.save();
        g.translate(0, i);
        g.fillStyle = bandGradient(g, -0.3 - (i / thick) * 0.1);
        g.fill(outline);
        g.restore();
      }
      // Top face
      g.fillStyle = bandGradient(g, -0.04);
      g.fill(outline);
      g.save();
      g.clip(outline);
      // Matte grain
      g.fillStyle = g.createPattern(grain, 'repeat');
      g.fillRect(-W / 2, -H / 2, W, H);
      // Broad soft light: bright at the upper left, dark at the lower right
      const lg = g.createLinearGradient(-W / 2, -H / 2, W / 2, H / 2);
      lg.addColorStop(0, 'rgba(255,248,236,0.16)');
      lg.addColorStop(0.5, 'rgba(255,248,236,0)');
      lg.addColorStop(1, 'rgba(20,10,0,0.16)');
      g.fillStyle = lg;
      g.fillRect(-W / 2, -H / 2, W, H);
      // Rounded edge: a highlight along the inner side of the outline
      g.lineWidth = thick * 1.1;
      const eg = g.createLinearGradient(0, -H / 2, 0, H / 2);
      eg.addColorStop(0, 'rgba(255,250,240,0.32)');
      eg.addColorStop(0.5, 'rgba(255,250,240,0.06)');
      eg.addColorStop(1, 'rgba(0,0,0,0.12)');
      g.strokeStyle = eg;
      g.stroke(outline);
      g.restore();
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(0,0,0,0.25)';
      g.stroke(outline);
      body = c;
    };

    const renderShadow = () => {
      const { c, g } = canvasFor(W + pad * 4, H + pad * 4);
      const far = 4000;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.6)';
      g.shadowBlur = 26 * S * v.dpr;
      g.shadowOffsetX = far * S * v.dpr;
      g.translate(-far, 0);
      g.fillStyle = '#000';
      g.fill(outline);
      g.restore();
      shadow = c;
    };

    const renderSprites = () => {
      const sz = rb * 3;
      sprites = rows.map((row) => {
        const col = row.c;
        // Raised
        const up = canvasFor(sz, sz);
        let g = up.g;
        let gr = g.createRadialGradient(rb * 0.16, rb * 0.26, rb * 0.5, rb * 0.16, rb * 0.26, rb * 1.32);
        gr.addColorStop(0, 'rgba(0,0,0,0.34)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(-sz / 2, -sz / 2, sz, sz);
        // The ring of silicone at the bubble's base that can fold over
        g.beginPath();
        g.arc(0, 0, rb * 1.14, 0, Math.PI * 2);
        gr = g.createLinearGradient(-rb, -rb, rb, rb);
        gr.addColorStop(0, css(col, 0.16));
        gr.addColorStop(0.6, css(col, -0.04));
        gr.addColorStop(1, css(col, -0.22));
        g.fillStyle = gr;
        g.fill();
        g.beginPath();
        g.arc(0, 0, rb * 1.01, 0, Math.PI * 2);
        g.strokeStyle = css(col, -0.32);
        g.lineWidth = rb * 0.05;
        g.stroke();
        // Dome: matte, with light gathered toward the upper left but very soft
        gr = g.createRadialGradient(-rb * 0.32, -rb * 0.38, rb * 0.05, -rb * 0.05, -rb * 0.06, rb * 1.08);
        gr.addColorStop(0, css(col, 0.3));
        gr.addColorStop(0.5, css(col, 0.04));
        gr.addColorStop(0.88, css(col, -0.12));
        gr.addColorStop(1, css(col, -0.24));
        g.beginPath();
        g.arc(0, 0, rb, 0, Math.PI * 2);
        g.fillStyle = gr;
        g.fill();
        gr = g.createRadialGradient(-rb * 0.3, -rb * 0.38, 0, -rb * 0.3, -rb * 0.38, rb * 0.6);
        gr.addColorStop(0, 'rgba(255,252,244,0.3)');
        gr.addColorStop(1, 'rgba(255,252,244,0)');
        g.fillStyle = gr;
        g.fill();

        // Dented: bowl-shaped, dark at the top edge, bright at the bottom edge
        const dn = canvasFor(sz, sz);
        g = dn.g;
        gr = g.createRadialGradient(rb * 0.2, rb * 0.3, rb * 0.05, 0, 0, rb * 1.04);
        gr.addColorStop(0, css(col, 0.14));
        gr.addColorStop(0.55, css(col, -0.06));
        gr.addColorStop(1, css(col, -0.3));
        g.beginPath();
        g.arc(0, 0, rb * 0.98, 0, Math.PI * 2);
        g.fillStyle = gr;
        g.fill();
        g.save();
        g.clip();
        // Inner shadow cast by the top edge
        g.beginPath();
        g.arc(0, 0, rb * 2, 0, Math.PI * 2);
        g.arc(rb * 0.1, rb * 0.2, rb * 1.02, 0, Math.PI * 2, true);
        g.fillStyle = 'rgba(0,0,0,0.28)';
        g.fill();
        g.restore();
        // Ring around the bowl's rim
        g.beginPath();
        g.arc(0, 0, rb * 1.02, 0, Math.PI * 2);
        const rg = g.createLinearGradient(-rb, -rb, rb, rb);
        rg.addColorStop(0, css(col, -0.36));
        rg.addColorStop(0.55, css(col, -0.1));
        rg.addColorStop(1, css(col, 0.3));
        g.strokeStyle = rg;
        g.lineWidth = rb * 0.08;
        g.stroke();
        return { up: up.c, dn: dn.c, sz };
      });
    };

    const layout = () => {
      const a = area();
      S = Math.max(0.2, Math.min(a.w / W, a.h / H, 1.25));
      cx = a.x + a.w / 2;
      cy = a.y + a.h / 2;
      renderBody();
      renderShadow();
      renderSprites();
      if (flip) {
        flip.B = compose(false);
      }
      dirty = true;
      if (removeHint) showHint();
    };

    // Combine the whole face (board + bubbles) into one image for flipping
    const compose = (useDown) => {
      const { c, g } = canvasFor(W + pad * 2, H + pad * 2);
      g.drawImage(body, -W / 2 - pad, -H / 2 - pad, W + pad * 2, H + pad * 2);
      for (const b of bubbles) {
        const sp = sprites[b.row];
        g.drawImage(useDown ? sp.dn : sp.up, b.x - sp.sz / 2, b.y - sp.sz / 2, sp.sz, sp.sz);
      }
      return c;
    };

    const showHint = () => {
      removeHint?.();
      let best = bubbles[0];
      for (const b of bubbles) if (Math.hypot(b.x, b.y + H * 0.1) < Math.hypot(best.x, best.y + H * 0.1)) best = b;
      removeHint = api.hint({ x: cx + best.x * S, y: cy + best.y * S });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Interaction ---------- */

    const local = (p) => ({ x: (p.x - cx) / S, y: (p.y - cy) / S });
    const hit = (q) => {
      for (const b of bubbles) if ((q.x - b.x) ** 2 + (q.y - b.y) ** 2 <= (rb * 1.12) ** 2) return b;
      return null;
    };
    const pitchOf = (b) => (side ? 0.9 : 1) * lerp(1.12, 0.9, b.row / Math.max(1, rows.length - 1)) * rand(0.96, 1.04);

    const startFlip = () => {
      const A = compose(true);
      // Flip to the back: turn it upside down and raise all the bubbles again
      for (const r of rows) r.y = -r.y;
      for (const b of bubbles) {
        b.y = -b.y;
        b.pressed = false;
        b.k = 1;
        b.rip = 1;
        b.sq = 1;
      }
      renderBody();
      flip = { t: 0, A, B: compose(false), landed: false };
      side = 1;
      left = bubbles.length;
      api.sfx.swish({ dur: 0.42, gain: 0.5, from: 420, to: 1600 });
      api.haptic(10);
    };

    const press = (b) => {
      b.pressed = true;
      b.k = 0;
      b.rip = 0;
      left--;
      dirty = true;
      popSound(pitchOf(b));
      api.haptic(7);
      if (left === 0) {
        if (side === 0) flipTimer = setTimeout(startFlip, 340);
        else {
          ending = 0;
          doneTimer = setTimeout(() => api.done(), 420);
        }
      }
    };

    const touch = (p, isDown) => {
      if (flip || ending >= 0) return;
      const q = local(p);
      const b = hit(q);
      const prev = touching.get(p.id);
      touching.set(p.id, b);
      if (b && !b.pressed) {
        press(b);
      } else if (isDown && b) {
        // Already dented: gives softly when pressed again
        b.sqv -= 1.6;
        dullSound();
        api.haptic(4);
      } else if (isDown && inside(q.x, q.y)) {
        if (!reducedMotion) wobV += 3.2;
        slabSound();
        api.haptic(6);
      } else if (!isDown && b !== prev && b) {
        b.sqv -= 0.7;
      }
      dirty = true;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        touch(p, true);
      },
      move(p, held) {
        if (held) touch(p, false);
      },
      up(p) {
        touching.delete(p.id);
      },
    });

    /* ---------- Drawing ---------- */

    const drawBubble = (b) => {
      const sp = sprites[b.row];
      const s = sp.sz;
      const draw = (img, sc, al) => {
        if (al <= 0.01) return;
        ctx.globalAlpha = al;
        const z = s * sc;
        ctx.drawImage(img, b.x - z / 2, b.y - z / 2, z, z);
      };
      if (!b.pressed) draw(sp.up, b.sq, 1);
      else if (b.k < 1) {
        const k = ease.outCubic(b.k);
        draw(sp.dn, 1, Math.min(1, k * 1.6));
        draw(sp.up, lerp(1, 0.78, k), 1 - k);
      } else draw(sp.dn, b.sq, 1);
      ctx.globalAlpha = 1;
      if (b.rip < 1) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, rb * lerp(1.05, 1.55, ease.outCubic(b.rip)), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,248,235,${0.22 * (1 - b.rip)})`;
        ctx.lineWidth = 2 * (1 - b.rip) + 0.5;
        ctx.stroke();
      }
    };

    const drawFlat = () => {
      const sw = 1 + wob * 0.25;
      const sh = 1 - wob * 0.25;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(S, S);
      const sz = [W + pad * 4, H + pad * 4];
      ctx.drawImage(shadow, -sz[0] / 2, -sz[1] / 2 + thick * 1.3, sz[0], sz[1]);
      ctx.scale(sw, sh);
      ctx.drawImage(body, -W / 2 - pad, -H / 2 - pad, W + pad * 2, H + pad * 2);
      for (const b of bubbles) drawBubble(b);
      // A soft light sweeps across on completion
      if (ending >= 0 && ending < 1 && !reducedMotion) {
        ctx.save();
        ctx.clip(outline);
        const x = lerp(-W, W, ease.inOutSine(ending));
        const gr = ctx.createLinearGradient(x - W * 0.3, -H / 2, x + W * 0.3, H / 2);
        gr.addColorStop(0, 'rgba(255,250,240,0)');
        gr.addColorStop(0.5, 'rgba(255,250,240,0.2)');
        gr.addColorStop(1, 'rgba(255,250,240,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(-W / 2, -H / 2, W, H);
        ctx.restore();
      }
      ctx.restore();
    };

    // Flip around the horizontal axis, drawing in strips to get perspective
    const drawFlip = () => {
      const t = ease.inOutSine(Math.min(1, flip.t / FLIP_T));
      const th = t * Math.PI;
      const lift = reducedMotion ? 0 : Math.sin(t * Math.PI);
      const img = th < Math.PI / 2 ? flip.A : flip.B;
      const ang = th < Math.PI / 2 ? th : th - Math.PI;
      const P = Math.max(W, H) * 3.4;
      const up = lift * H * 0.08;
      const grow = 1 + lift * 0.03;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(S, S);
      // Shadow on the table: narrower while the board stands up, fainter and larger while it is lifted
      const sz = [W + pad * 4, H + pad * 4];
      ctx.globalAlpha = 1 - lift * 0.55;
      const sy = Math.max(0.12, Math.abs(Math.cos(th)));
      ctx.drawImage(shadow, (-sz[0] / 2) * (1 + lift * 0.1), (-sz[1] / 2) * sy + thick * 1.3 + lift * 14, sz[0] * (1 + lift * 0.1), sz[1] * sy);
      ctx.globalAlpha = 1;
      ctx.translate(0, -up);
      ctx.scale(grow, grow);
      const hh = H + pad * 2;
      const N = clamp(Math.round((hh * S) / 4), 30, 140);
      const ww = W + pad * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      for (let i = 0; i < N; i++) {
        const y0 = -hh / 2 + (hh * i) / N;
        const y1 = y0 + hh / N;
        const p0 = P / (P + y0 * sinA);
        const p1 = P / (P + y1 * sinA);
        const sy0 = y0 * cosA * p0;
        const sy1 = y1 * cosA * p1;
        const pm = (p0 + p1) / 2;
        const top = Math.min(sy0, sy1);
        const hgt = Math.abs(sy1 - sy0) + 0.6;
        const srcY = (img.height * i) / N;
        const srcH = img.height / N;
        ctx.drawImage(img, 0, srcY, img.width, srcH, (-ww / 2) * pm, top, ww * pm, hgt);
      }
      // Darker overall while standing up (affects only what is drawn)
      const dim = Math.abs(Math.sin(th)) * 0.38;
      if (dim > 0.01) {
        ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = `rgba(12,8,4,${dim.toFixed(3)})`;
        ctx.fillRect(-ww, -hh, ww * 2, hh * 2);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.restore();
    };

    const stopLoop = loop((dt) => {
      let anim = false;
      for (const b of bubbles) {
        if (b.k < 1) {
          b.k = Math.min(1, b.k + dt / 0.085);
          anim = true;
        }
        if (b.rip < 1) {
          b.rip = Math.min(1, b.rip + dt / 0.32);
          anim = true;
        }
        if (b.sqv !== 0 || b.sq !== 1) {
          b.sqv += (-(b.sq - 1) * 900 - b.sqv * 24) * dt;
          b.sq += b.sqv * dt;
          if (Math.abs(b.sq - 1) < 0.002 && Math.abs(b.sqv) < 0.05) {
            b.sq = 1;
            b.sqv = 0;
          }
          anim = true;
        }
      }
      if (wob !== 0 || wobV !== 0) {
        wobV += (-wob * 420 - wobV * 14) * dt;
        wob += wobV * dt;
        if (Math.abs(wob) < 0.002 && Math.abs(wobV) < 0.02) wob = wobV = 0;
        anim = true;
      }
      if (ending >= 0 && ending < 1) {
        ending = Math.min(1, ending + dt / 0.6);
        anim = true;
      }
      if (flip) {
        flip.t += dt;
        if (!flip.landed && flip.t >= FLIP_T * 0.92) {
          flip.landed = true;
          api.sfx.thud({ pitch: 1.15, gain: 0.55 });
          slabSound(0.7);
          api.haptic(14);
        }
        if (flip.t >= FLIP_T) {
          flip = null;
          if (!reducedMotion) wobV += 2.4;
          dirty = true;
        } else {
          v.clear();
          drawFlip();
          return;
        }
      }
      if (!anim && !dirty) return;
      dirty = false;
      v.clear();
      drawFlat();
    });

    return () => {
      clearTimeout(flipTimer);
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
