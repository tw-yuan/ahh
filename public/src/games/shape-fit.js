import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, ease, reducedMotion } from '../kit.js';

// 形狀配對：把積木拖進板子上相同形狀的洞，靠近就吸住、角度自動對齊，卡進去。

const TOP = 76;
const BOTTOM = 28;
const TAU = Math.PI * 2;

/* ---------- 形狀（半徑約 1 的單位路徑） ---------- */
const ring = (n, r, start = -Math.PI / 2) =>
  Array.from({ length: n }, (_, i) => [r * Math.cos(start + (i * TAU) / n), r * Math.sin(start + (i * TAU) / n)]);
const rounded = (pts, r) => {
  const p = new Path2D();
  const n = pts.length;
  const a = pts[n - 1];
  const b = pts[0];
  p.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  for (let i = 0; i < n; i++) {
    const c = pts[i];
    const d = pts[(i + 1) % n];
    p.arcTo(c[0], c[1], d[0], d[1], r);
  }
  p.closePath();
  return p;
};

const circle = new Path2D();
circle.arc(0, 0, 0.92, 0, TAU);

const star = rounded(
  Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.47 : 1.04;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    return [r * Math.cos(a), r * Math.sin(a) + 0.06];
  }),
  0.06,
);

const heart = new Path2D();
heart.moveTo(0, 0.88);
heart.bezierCurveTo(-0.5, 0.52, -1, 0.14, -1, -0.32);
heart.bezierCurveTo(-1, -0.72, -0.7, -0.92, -0.45, -0.92);
heart.bezierCurveTo(-0.2, -0.92, -0.04, -0.76, 0, -0.56);
heart.bezierCurveTo(0.04, -0.76, 0.2, -0.92, 0.45, -0.92);
heart.bezierCurveTo(0.7, -0.92, 1, -0.72, 1, -0.32);
heart.bezierCurveTo(1, 0.14, 0.5, 0.52, 0, 0.88);
heart.closePath();

const w = 0.33;
const plus = rounded(
  [[-w, -0.92], [w, -0.92], [w, -w], [0.92, -w], [0.92, w], [w, w], [w, 0.92], [-w, 0.92], [-w, w], [-0.92, w], [-0.92, -w], [-w, -w]],
  0.08,
);

// sym：轉幾度後形狀一樣（0 代表任何角度）
const SHAPES = [
  { path: circle, sym: 0 },
  { path: rounded([[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]], 0.14), sym: 90 },
  { path: rounded(ring(3, 1.06).map(([x, y]) => [x, y + 0.12]), 0.12), sym: 120 },
  { path: star, sym: 72 },
  { path: rounded(ring(6, 0.96, 0), 0.1), sym: 60 },
  { path: heart, sym: 360 },
  { path: plus, sym: 90 },
];

const COLORS = ['#a8c3a0', '#e6b17e', '#d98f86', '#8fb4c9', '#b39ac4', '#dcc68a', '#93c1b4'];

const shade = (hex, k) => {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.round(v * k);
  return `rgb(${f(n >> 16)} ${f((n >> 8) & 255)} ${f(n & 255)})`;
};

// 最接近目前角度、且跟洞對齊的角度
const aligned = (shape, rot) => {
  if (!shape.sym) return rot;
  const s = (shape.sym * Math.PI) / 180;
  return Math.round(rot / s) * s;
};

export default {
  id: 'shape-fit',
  label: '形狀配對',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="9" width="40" height="30" rx="6"/><circle cx="16" cy="24" r="6"/><path d="M32 17.5l7 12.5H25z" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    const n = Math.random() < 0.5 ? 5 : 6;
    const colors = shuffle(COLORS);
    const holes = shuffle(SHAPES)
      .slice(0, n)
      .map((shape) => ({ shape, x: 0, y: 0, filled: false, glow: 0 }));
    const order = shuffle(holes.map((_, i) => i));
    const pieces = holes.map((hole, i) => {
      const rot = (Math.random() < 0.5 ? -1 : 1) * rand(0.3, 0.75);
      return {
        hole,
        shape: hole.shape,
        color: colors[i],
        side: shade(colors[i], 0.62),
        slot: order.indexOf(i),
        jx: rand(-0.07, 0.07),
        jy: rand(-0.07, 0.07),
        rot0: rot,
        hx: 0,
        hy: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        rot,
        vr: 0,
        lift: 0,
        s: 1,
        sv: 0,
        state: 'rest', // rest | drag | snap | placed
        t: 0,
        from: null,
      };
    });

    let c = 100; // 每格大小
    let R = 34; // 積木半徑
    let HR = 37; // 洞半徑
    let depth = 6;
    let board = { x: 0, y: 0, w: 0, h: 0, t: 6 };
    const boardImg = document.createElement('canvas');
    const shadeImg = document.createElement('canvas');
    let dirty = true;
    let first = true;

    // 3 個一排，第二排 2 或 3 個置中
    const cellPos = (i, ox, oy) => {
      const row = i < 3 ? 0 : 1;
      const inRow = row ? n - 3 : 3;
      const col = row ? i - 3 : i;
      return [ox + c * ((3 - inRow) / 2 + col + 0.5), oy + c * (row + 0.5)];
    };

    const shapePath = (o, shape, x, y, rot, r) => {
      o.translate(x, y);
      o.rotate(rot);
      o.scale(r, r);
      return shape.path;
    };

    // 木板和洞畫在離屏畫布，尺寸改變時才重畫
    const buildBoard = () => {
      const m = 28;
      const dpr = v.dpr;
      const W = board.w + m * 2;
      const H = board.h + board.t + m * 2;
      for (const cv of [boardImg, shadeImg]) {
        cv.width = Math.round(W * dpr);
        cv.height = Math.round(H * dpr);
      }
      const o = boardImg.getContext('2d');
      o.setTransform(dpr, 0, 0, dpr, m * dpr, m * dpr);
      const rr = c * 0.16;
      // 桌上的影子與板子側邊
      o.save();
      o.shadowColor = 'rgba(0,0,0,0.55)';
      o.shadowBlur = 26 * dpr;
      o.shadowOffsetY = 12 * dpr;
      o.beginPath();
      o.roundRect(0, board.t, board.w, board.h, rr);
      o.fillStyle = '#4a3322';
      o.fill();
      o.restore();
      // 頂面
      o.save();
      o.beginPath();
      o.roundRect(0, 0, board.w, board.h, rr);
      const g = o.createLinearGradient(0, 0, board.w * 0.3, board.h);
      g.addColorStop(0, '#8b6748');
      g.addColorStop(1, '#6c4d34');
      o.fillStyle = g;
      o.fill();
      o.clip();
      // 木紋
      for (let i = 0; i < 34; i++) {
        const y0 = rand(-10, board.h + 10);
        const amp = rand(2, 7);
        const freq = rand(0.006, 0.02);
        const ph = rand(0, TAU);
        o.beginPath();
        for (let x = -10; x <= board.w + 10; x += 8) {
          const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 2.7 + ph) * amp * 0.3;
          if (x === -10) o.moveTo(x, y);
          else o.lineTo(x, y);
        }
        const light = Math.random() < 0.3;
        o.strokeStyle = light ? `rgba(255,220,180,${rand(0.03, 0.07)})` : `rgba(40,22,10,${rand(0.08, 0.2)})`;
        o.lineWidth = rand(0.6, 2.2);
        o.stroke();
      }
      o.restore();
      // 頂邊受光
      o.beginPath();
      o.roundRect(0.75, 0.75, board.w - 1.5, board.h - 1.5, rr);
      o.strokeStyle = 'rgba(255,230,200,0.14)';
      o.lineWidth = 1.5;
      o.stroke();
      // 洞底
      for (const h of holes) {
        o.save();
        const p = shapePath(o, h.shape, h.x - board.x, h.y - board.y, 0, HR);
        const hg = o.createRadialGradient(0, 0.2, 0.1, 0, 0, 1.1);
        hg.addColorStop(0, '#33261b');
        hg.addColorStop(1, '#1f1610');
        o.fillStyle = hg;
        o.fill(p);
        o.restore();
      }
      // 洞內上緣的陰影另外一層，蓋在放進去的積木上面
      const s = shadeImg.getContext('2d');
      s.setTransform(dpr, 0, 0, dpr, m * dpr, m * dpr);
      s.clearRect(-m, -m, W, H);
      for (const h of holes) {
        s.save();
        const p = shapePath(s, h.shape, h.x - board.x, h.y - board.y, 0, HR);
        s.clip(p);
        const frame = new Path2D();
        frame.rect(-3, -3, 6, 6);
        frame.addPath(p);
        s.shadowColor = 'rgba(0,0,0,0.85)';
        s.shadowBlur = 9 * dpr;
        s.shadowOffsetY = 5 * dpr;
        s.fillStyle = '#000';
        s.fill(frame, 'evenodd');
        s.restore();
        // 下緣一點反光
        s.save();
        shapePath(s, h.shape, h.x - board.x, h.y - board.y + 1, 0, HR);
        s.lineWidth = 1.2 / HR;
        s.strokeStyle = 'rgba(255,225,190,0.12)';
        s.stroke(p);
        s.restore();
      }
      board.m = m;
    };

    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - BOTTOM;
      const land = aw > ah * 1.15;
      c = land ? Math.min(aw / 6.6, ah / 2.36, 150) : Math.min(aw / 3.3, ah / 4.66, 150);
      R = c * 0.34;
      HR = R * 1.1;
      depth = Math.max(5, R * 0.16);
      const t = Math.max(6, c * 0.06);
      const bw = 3.3 * c;
      const bh = 2.3 * c;
      const gap = 0.3 * c;
      let tx;
      let ty;
      if (land) {
        const W = bw + gap + 3 * c;
        const H = bh + t;
        const ox = (v.w - W) / 2;
        const oy = TOP + (ah - H) / 2;
        board = { x: ox, y: oy, w: bw, h: bh, t };
        tx = ox + bw + gap;
        ty = oy + (H - 2 * c) / 2;
      } else {
        const H = bh + t + gap + 2 * c;
        const oy = TOP + (ah - H) / 2;
        board = { x: (v.w - bw) / 2, y: oy, w: bw, h: bh, t };
        tx = (v.w - 3 * c) / 2;
        ty = oy + bh + t + gap;
      }
      holes.forEach((h, i) => ([h.x, h.y] = cellPos(i, board.x + 0.15 * c, board.y + 0.15 * c)));
      for (const p of pieces) {
        const [x, y] = cellPos(p.slot, tx, ty);
        p.hx = x + p.jx * c;
        p.hy = y + p.jy * c;
        if (p.state === 'placed') [p.x, p.y] = [p.hole.x, p.hole.y];
        else if (p.state !== 'drag') [p.x, p.y, p.vx, p.vy] = [p.hx, p.hy, 0, 0];
      }
      buildBoard();
      if (first) {
        first = false;
        const p = pieces[Math.floor(Math.random() * n)];
        removeHint = api.hint({ x: p.hx, y: p.hy, toX: p.hole.x, toY: p.hole.y });
      }
      dirty = true;
    };

    let removeHint = null;
    layout();
    const offResize = v.onResize(layout);

    /* ---------- 互動 ---------- */
    let drag = null; // { p, id, ox, oy, px, py, rot }
    let finished = false;
    let glowT = -1;
    let moveT = 0; // 完成後板子滑到畫面正中央
    const timers = [];
    const later = (f, ms) => timers.push(setTimeout(f, ms));
    const snapR = () => Math.max(R * 1.35, 40);

    const pickAt = (x, y) => {
      let best = null;
      let bd = Math.max(R * 1.05, 28);
      for (const p of pieces) {
        if (p.state !== 'rest') continue;
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < bd) [best, bd] = [p, d];
      }
      return best;
    };

    const place = (p) => {
      p.state = 'placed';
      p.hole.filled = true;
      p.hole.glow = 1;
      p.sv = reducedMotion ? 0 : -2.6;
      api.sfx.thud({ pitch: 1.15, gain: 0.8 });
      api.sfx.click({ pitch: 0.7, gain: 0.8 });
      api.haptic(14);
      if (pieces.every((q) => q.state === 'placed')) {
        finished = true;
        later(() => (glowT = 0), 120);
        later(() => api.done(), 420);
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(pt) {
        if (drag || finished) return;
        const p = pickAt(pt.x, pt.y);
        if (!p) return;
        removeHint?.();
        removeHint = null;
        drag = { p, id: pt.id, ox: pt.x - p.x, oy: pt.y - p.y, px: pt.x, py: pt.y, rot: p.rot };
        p.state = 'drag';
        pieces.splice(pieces.indexOf(p), 1);
        pieces.push(p); // 拿起來的畫在最上面
        api.sfx.tick({ pitch: 1.15, gain: 0.22 });
        api.haptic(4);
      },
      move(pt, held) {
        if (!held || !drag || pt.id !== drag.id) return;
        drag.px = pt.x;
        drag.py = pt.y;
      },
      up(pt) {
        if (!drag || pt.id !== drag.id) return;
        const { p } = drag;
        drag = null;
        if (Math.hypot(p.x - p.hole.x, p.y - p.hole.y) < snapR()) {
          p.state = 'snap';
          p.t = 0;
          p.from = { x: p.x, y: p.y, rot: p.rot, lift: p.lift };
          return;
        }
        const wrong = holes.some((h) => !h.filled && h !== p.hole && Math.hypot(p.x - h.x, p.y - h.y) < snapR());
        if (wrong) {
          api.sfx.tick({ pitch: 0.62, gain: 0.45 });
          api.haptic(6);
          if (!reducedMotion) p.vr += (Math.random() < 0.5 ? -1 : 1) * 7; // 被拒絕時晃一下
        }
        p.state = 'rest';
      },
    });

    /* ---------- 繪製 ---------- */
    const drawPiece = (p, d, scale, shadow) => {
      const r = R * scale;
      ctx.fillStyle = p.side;
      for (let k = d; k > 0; k -= 1.5) {
        ctx.save();
        const path = shapePath(ctx, p.shape, p.x, p.y + k, p.rot, r);
        if (k === d && shadow) {
          ctx.shadowColor = 'rgba(0,0,0,0.5)';
          ctx.shadowBlur = shadow * v.dpr;
          ctx.shadowOffsetY = shadow * 0.55 * v.dpr;
        }
        ctx.fill(path);
        ctx.restore();
      }
      ctx.save();
      const path = shapePath(ctx, p.shape, p.x, p.y, p.rot, r);
      ctx.fillStyle = p.color;
      ctx.fill(path);
      // 光從上方來：漸層方向不跟著積木轉
      const gx = Math.sin(p.rot);
      const gy = Math.cos(p.rot);
      const g = ctx.createLinearGradient(-gx, -gy, gx, gy);
      g.addColorStop(0, 'rgba(255,255,255,0.26)');
      g.addColorStop(0.5, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.12)');
      ctx.fillStyle = g;
      ctx.fill(path);
      ctx.lineWidth = 1.2 / r;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.stroke(path);
      ctx.restore();
    };

    const drawGlow = (h) => {
      const a = h.glow;
      ctx.save();
      const p = shapePath(ctx, h.shape, h.x, h.y, 0, HR * (1 + 0.08 * (1 - a)));
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(255,226,178,${0.16 * a})`;
      ctx.lineWidth = 9 / HR;
      ctx.stroke(p);
      ctx.strokeStyle = `rgba(255,236,205,${0.75 * a})`;
      ctx.lineWidth = 2 / HR;
      ctx.stroke(p);
      ctx.restore();
    };

    const draw = () => {
      v.clear();
      const m = board.m;
      ctx.save();
      if (moveT > 0) {
        const k = ease.inOutSine(moveT);
        ctx.translate((v.w / 2 - board.x - board.w / 2) * k, (v.h / 2 - board.y - board.h / 2) * k);
      }
      ctx.drawImage(boardImg, board.x - m, board.y - m, board.w + m * 2, board.h + board.t + m * 2);
      for (const p of pieces) if (p.state === 'placed') drawPiece(p, 2, p.s, 0);
      ctx.drawImage(shadeImg, board.x - m, board.y - m, board.w + m * 2, board.h + board.t + m * 2);
      for (const h of holes) if (h.glow > 0) drawGlow(h);
      if (glowT >= 0) {
        // 全部放好：整塊板子輕輕一亮
        const a = Math.sin(Math.PI * clamp(glowT, 0, 1)) * (reducedMotion ? 0.1 : 0.22);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(board.x, board.y, board.w, board.h, c * 0.16);
        ctx.clip();
        const g = ctx.createRadialGradient(board.x + board.w / 2, board.y + board.h * 0.4, 0, board.x + board.w / 2, board.y + board.h / 2, board.w * 0.7);
        g.addColorStop(0, `rgba(255,232,196,${a})`);
        g.addColorStop(1, `rgba(255,232,196,${a * 0.25})`);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.fillRect(board.x, board.y, board.w, board.h);
        ctx.restore();
      }
      ctx.restore();
      for (const p of pieces) {
        if (p.state === 'placed') continue;
        drawPiece(p, depth, 1 + p.lift * 0.07, 5 + p.lift * 12);
      }
    };

    const stopLoop = loop((dt) => {
      let anim = false;
      const kf = 1 - Math.exp(-dt * 20);
      for (const p of pieces) {
        if (p.state === 'drag') {
          const tx = drag.px - drag.ox;
          const ty = drag.py - drag.oy;
          const d = Math.hypot(tx - p.hole.x, ty - p.hole.y);
          const f = clamp(1 - d / snapR(), 0, 1);
          const m = f * f * 0.55;
          p.x = lerp(tx, p.hole.x, m);
          p.y = lerp(ty, p.hole.y, m);
          const tr = lerp(drag.rot, aligned(p.shape, drag.rot), ease.outCubic(f));
          p.rot += (tr - p.rot) * kf;
          p.lift += (1 - p.lift) * kf;
          anim = true;
        } else if (p.state === 'rest') {
          // 彈簧回原位，稍微過頭一點點
          p.vx += (p.hx - p.x) * 170 * dt;
          p.vy += (p.hy - p.y) * 170 * dt;
          p.vr += (p.rot0 - p.rot) * 170 * dt;
          const damp = Math.exp(-17 * dt);
          p.vx *= damp;
          p.vy *= damp;
          p.vr *= damp;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vr * dt;
          p.lift += (0 - p.lift) * kf;
          const moving = Math.abs(p.hx - p.x) + Math.abs(p.hy - p.y) > 0.2 || Math.abs(p.vx) + Math.abs(p.vy) > 1 || Math.abs(p.rot0 - p.rot) + Math.abs(p.vr) > 0.002 || p.lift > 0.01;
          if (moving) anim = true;
          else [p.x, p.y, p.rot, p.vx, p.vy, p.vr, p.lift] = [p.hx, p.hy, p.rot0, 0, 0, 0, 0];
        } else if (p.state === 'snap') {
          p.t = Math.min(1, p.t + dt / 0.17);
          const k = ease.outCubic(p.t);
          p.x = lerp(p.from.x, p.hole.x, k);
          p.y = lerp(p.from.y, p.hole.y, k);
          p.rot = lerp(p.from.rot, aligned(p.shape, p.from.rot), k);
          p.lift = lerp(p.from.lift, 0, k);
          anim = true;
          if (p.t >= 1) place(p);
        } else if (p.state === 'placed') {
          p.sv += (1 - p.s) * 500 * dt;
          p.sv *= Math.exp(-20 * dt);
          p.s += p.sv * dt;
          if (Math.abs(p.sv) > 0.003 || Math.abs(1 - p.s) > 0.001) anim = true;
          else [p.s, p.sv] = [1, 0];
        }
      }
      for (const h of holes) {
        if (h.glow > 0) {
          h.glow = Math.max(0, h.glow - dt / 0.7);
          anim = true;
        }
      }
      if (glowT >= 0 && glowT < 1) {
        glowT = Math.min(1, glowT + dt / 0.9);
        if (!reducedMotion) moveT = Math.min(1, moveT + dt / 0.6);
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
