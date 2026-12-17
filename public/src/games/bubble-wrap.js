import { makeCanvas, loop, onPointer, clamp, lerp, rand } from '../kit.js';

// Bubble wrap: pop the bubbles one at a time, or hold and drag across them. Done when every bubble is popped.

const TOP = 76; // Leave room for the buttons in the top-left and top-right corners

export default {
  id: 'bubble-wrap',
  label: 'Bubble wrap',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="14" cy="15" r="7.5"/><circle cx="34" cy="15" r="7.5"/><circle cx="24" cy="33" r="7.5"/><path d="M10.5 13.5a4 4 0 0 1 3-3M30.5 13.5a4 4 0 0 1 3-3"/><path d="M19 34l2.5-2.5 2 2 3-3" opacity=".6"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    // Set rows and columns from the first screen size; later resizes only reposition the bubbles
    const aw0 = v.w - 32;
    const ah0 = v.h - TOP - 28;
    const d0 = clamp(Math.min(aw0, ah0) / 5.5, 48, 82);
    const cols = clamp(Math.floor(aw0 / d0), 3, 8);
    let rows = clamp(Math.floor(ah0 / (d0 * 0.87)), 3, 9);
    while (cols * rows > 48) rows--; // About 30–48 bubbles per sheet, so popping doesn't take too long

    const bubbles = Array.from({ length: cols * rows }, (_, i) => ({
      c: i % cols,
      r: Math.floor(i / cols),
      x: 0,
      y: 0,
      popped: false,
      t: 1, // Pop animation progress 0→1
      // Irregular outline and dent direction after the bubble deflates
      wobble: Array.from({ length: 9 }, () => rand(0.84, 1.02)),
      dent: { x: rand(-0.3, 0.3), y: rand(0, 0.35) },
    }));
    let radius = 20;
    let sheet = { x: 0, y: 0, w: 0, h: 0 };
    let left = bubbles.length;
    let dirty = true;
    let removeHint = null;
    let doneTimer = 0;

    const layout = () => {
      const aw = v.w - 32;
      const ah = v.h - TOP - 28;
      const dx = Math.min(aw / (cols + 0.5), ah / ((rows - 1) * 0.866 + 1.1));
      radius = dx * 0.42;
      const gw = (cols - 0.5) * dx;
      const gh = (rows - 1) * dx * 0.866;
      const ox = (v.w - gw) / 2;
      const oy = TOP + (v.h - TOP - 28 - gh) / 2;
      for (const b of bubbles) {
        b.x = ox + b.c * dx + (b.r % 2 ? dx / 2 : 0);
        b.y = oy + b.r * dx * 0.866;
      }
      const pad = dx * 0.62;
      sheet = { x: ox - pad, y: oy - pad, w: gw + pad * 2, h: gh + pad * 2 };
      dirty = true;
    };
    layout();
    const offResize = v.onResize(layout);

    const showHint = () => {
      const mid = bubbles[Math.floor(rows / 2) * cols + Math.floor(cols / 2)];
      removeHint = api.hint({ x: mid.x, y: mid.y });
    };
    showHint();

    const hit = (p) => {
      for (const b of bubbles) {
        if (!b.popped && (p.x - b.x) ** 2 + (p.y - b.y) ** 2 <= (radius * 1.05) ** 2) return b;
      }
      return null;
    };

    const pop = (b) => {
      b.popped = true;
      b.t = 0;
      left--;
      dirty = true;
      removeHint?.();
      removeHint = null;
      api.sfx.pop({ pitch: rand(0.85, 1.2) });
      api.haptic(10);
      if (left === 0) doneTimer = setTimeout(() => api.done(), 260);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        const b = hit(p);
        if (b) pop(b);
      },
      move(p, held) {
        if (!held) return;
        const b = hit(p);
        if (b) pop(b);
      },
    });

    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
    };

    const drawSheet = () => {
      roundRect(sheet.x, sheet.y, sheet.w, sheet.h, radius * 0.6);
      const g = ctx.createLinearGradient(sheet.x, sheet.y, sheet.x + sheet.w, sheet.y + sheet.h);
      g.addColorStop(0, 'rgba(225,235,240,0.09)');
      g.addColorStop(0.45, 'rgba(225,235,240,0.04)');
      g.addColorStop(0.55, 'rgba(225,235,240,0.08)');
      g.addColorStop(1, 'rgba(225,235,240,0.03)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    const drawIntact = (b, scale, alpha) => {
      const r = radius * scale;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.ellipse(b.x + r * 0.08, b.y + r * 0.16, r, r * 0.96, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fill();

      const g = ctx.createRadialGradient(b.x - r * 0.35, b.y - r * 0.4, r * 0.05, b.x, b.y, r);
      g.addColorStop(0, 'rgba(255,255,255,0.34)');
      g.addColorStop(0.55, 'rgba(200,220,230,0.1)');
      g.addColorStop(0.9, 'rgba(230,240,245,0.16)');
      g.addColorStop(1, 'rgba(255,255,255,0.3)');
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(b.x - r * 0.36, b.y - r * 0.4, r * 0.26, r * 0.14, -0.7, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const drawPopped = (b, alpha) => {
      const r = radius * 0.92;
      const n = b.wobble.length;
      ctx.globalAlpha = alpha;

      // Deflated plastic: an irregular, flattened round outline
      ctx.beginPath();
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        const a = (k / n) * Math.PI * 2;
        const px = b.x + Math.cos(a) * r * b.wobble[k];
        const py = b.y + Math.sin(a) * r * b.wobble[k];
        if (i === 0) ctx.moveTo(px, py);
        else {
          const am = ((k - 0.5) / n) * Math.PI * 2;
          const rm = r * (b.wobble[k] + b.wobble[(k + n - 1) % n]) * 0.5;
          ctx.quadraticCurveTo(b.x + Math.cos(am) * rm * 1.03, b.y + Math.sin(am) * rm * 1.03, px, py);
        }
      }
      ctx.closePath();
      const g = ctx.createRadialGradient(b.x - r * 0.3, b.y - r * 0.3, 0, b.x, b.y, r);
      g.addColorStop(0, 'rgba(255,255,255,0.08)');
      g.addColorStop(1, 'rgba(255,255,255,0.02)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.13)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // The dented side is slightly darker
      const s = ctx.createRadialGradient(b.x + b.dent.x * r, b.y + b.dent.y * r, 0, b.x + b.dent.x * r, b.y + b.dent.y * r, r * 0.8);
      s.addColorStop(0, 'rgba(0,0,0,0.16)');
      s.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = s;
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const drawBurst = (b) => {
      // A ring that spreads outward at the moment of popping
      const k = b.t;
      ctx.beginPath();
      ctx.arc(b.x, b.y, radius * lerp(0.9, 1.6, k), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,255,255,${0.35 * (1 - k)})`;
      ctx.lineWidth = 2 * (1 - k) + 0.5;
      ctx.stroke();
    };

    const stopLoop = loop((dt) => {
      let animating = false;
      for (const b of bubbles) {
        if (b.t < 1) {
          b.t = Math.min(1, b.t + dt / 0.22);
          animating = true;
        }
      }
      if (!dirty && !animating) return;
      dirty = false;

      v.clear();
      drawSheet();
      for (const b of bubbles) {
        if (!b.popped) {
          drawIntact(b, 1, 1);
        } else if (b.t < 1) {
          const k = b.t;
          const s = k < 0.3 ? lerp(1, 1.12, k / 0.3) : lerp(1.12, 0.9, (k - 0.3) / 0.7);
          drawPopped(b, k);
          drawIntact(b, s, 1 - k);
          drawBurst(b);
        } else {
          drawPopped(b, 1);
        }
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      v.destroy();
    };
  },
};
