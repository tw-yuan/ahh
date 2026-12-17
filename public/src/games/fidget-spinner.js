import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, audioContext, audioOut } from '../kit.js';

// Fidget spinner: flick along an arm to spin it; more flicks spin it faster. At high speed the afterimages form ring patterns,
// and friction slowly brings it to a stop. Reach top speed, then let it stop on its own to finish.

const TOP = 76;
const BOTTOM = 28;
const TAU = Math.PI * 2;
const OMAX = TAU * 14; // Top speed (14 turns per second)
const FA = 1.6; // Constant bearing friction
const FB = 0.12; // Friction proportional to speed; it stops from top speed in about 17 s
const KAPPA = 7;
const LOBES = ['#e6b17e', '#d98f86', '#a8c3a0'];

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Continuous whirr: a triangle wave at speed × arm count, plus low-pass noise modulated at the arm rate, plus a faint bearing hiss
function makeWhirr() {
  const ac = audioContext();
  const out = audioOut();
  const buf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;

  const tri = ac.createOscillator();
  tri.type = 'triangle';
  tri.frequency.value = 20;
  const triG = ac.createGain();
  triG.gain.value = 0;
  tri.connect(triG).connect(out);

  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 300;
  lp.Q.value = 0.8;
  const am = ac.createGain();
  am.gain.value = 0;
  const lfo = ac.createOscillator();
  lfo.frequency.value = 3;
  const depth = ac.createGain();
  depth.gain.value = 0;
  lfo.connect(depth).connect(am.gain);
  src.connect(lp).connect(am).connect(out);

  const bp = ac.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 7000;
  bp.Q.value = 1.4;
  const hissG = ac.createGain();
  hissG.gain.value = 0;
  src.connect(bp).connect(hissG).connect(out);

  const gbp = ac.createBiquadFilter();
  gbp.type = 'bandpass';
  gbp.frequency.value = 1300;
  gbp.Q.value = 2.5;
  const grindG = ac.createGain();
  grindG.gain.value = 0;
  src.connect(gbp).connect(grindG).connect(out);

  src.start();
  tri.start();
  lfo.start();
  return {
    set(omega, grind) {
      const t = ac.currentTime;
      const sp = clamp(Math.abs(omega) / OMAX, 0, 1);
      const bf = Math.max(0.5, (Math.abs(omega) / TAU) * 3);
      const k = (p, val) => p.setTargetAtTime(val, t, 0.05);
      k(tri.frequency, Math.max(18, bf));
      k(triG.gain, 0.13 * sp ** 0.7 * smoothstep(0.02, 0.12, sp));
      k(lfo.frequency, bf);
      const base = 0.2 * sp ** 0.8;
      k(am.gain, base);
      k(depth.gain, base * 0.75);
      k(lp.frequency, 250 + 2600 * sp);
      k(hissG.gain, 0.05 * sp);
      k(grindG.gain, grind);
    },
    stop() {
      const t = ac.currentTime;
      [triG, am, hissG, grindG].forEach((g) => g.gain.setTargetAtTime(0, t, 0.03));
      depth.gain.setTargetAtTime(0, t, 0.03);
      setTimeout(() => {
        [src, tri, lfo].forEach((n) => {
          try { n.stop(); } catch {}
          n.disconnect();
        });
        [triG, am, hissG, grindG, depth, lp, bp, gbp].forEach((n) => n.disconnect());
      }, 250);
    },
  };
}

export default {
  id: 'fidget-spinner',
  label: 'Fidget spinner',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M24 4.5a7.5 7.5 0 0 1 4.3 13.6 6 6 0 0 0 2.7 4.7 7.5 7.5 0 1 1-4.2 7.4 6 6 0 0 0-5.6 0 7.5 7.5 0 1 1-4.2-7.4 6 6 0 0 0 2.7-4.7A7.5 7.5 0 0 1 24 4.5z"/><circle cx="24" cy="27" r="3.5"/><circle cx="24" cy="12" r="2.5" opacity=".5"/><circle cx="37" cy="34.5" r="2.5" opacity=".5"/><circle cx="11" cy="34.5" r="2.5" opacity=".5"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    let cx = 0;
    let cy = 0;
    let R = 100;
    let S0 = 0; // Side length of the spinner's offscreen image (CSS px)
    let desk = null;
    let shadowImg = null;
    let discShadow = null;
    let hi = null; // High-resolution version for slow speeds
    let lo = null; // 1x resolution is enough once it blurs, and saves a lot of work

    let theta = 0;
    let omega = 0;
    let cage = 0; // Angle of the balls in the center bearing
    let reachedMax = false;
    let maxFlash = -1;
    let finished = false;
    let settle = -1;
    let doneTimer = 0;
    let removeHint = null;
    let whirr = null;
    let grind = 0;
    let full = true;
    let idle = 0;
    const pointers = new Map();

    /* ---------- Layout and offscreen images ---------- */

    const offscreen = (w, h, scale) => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * scale);
      c.height = Math.ceil(h * scale);
      return [c, c.getContext('2d')];
    };

    const bodyPath = (g) => {
      const D = 0.62 * R;
      const Rl = 0.36 * R;
      const Rf = 0.3 * R;
      const dF = (D + Math.sqrt(D * D - 4 * (D * D - (Rl + Rf) ** 2))) / 2;
      const lob = (k) => -Math.PI / 2 + (k * TAU) / 3;
      const c = (k) => [Math.cos(lob(k)) * D, Math.sin(lob(k)) * D];
      const f = (k) => [Math.cos(lob(k) + Math.PI / 3) * dF, Math.sin(lob(k) + Math.PI / 3) * dF];
      g.beginPath();
      for (let k = 0; k < 3; k++) {
        const [x, y] = c(k);
        const [px, py] = f((k + 2) % 3);
        const [nx, ny] = f(k);
        g.arc(x, y, Rl, Math.atan2(py - y, px - x), Math.atan2(ny - y, nx - x), false);
        const [x2, y2] = c((k + 1) % 3);
        g.arc(nx, ny, Rf, Math.atan2(y - ny, x - nx), Math.atan2(y2 - ny, x2 - nx), true);
      }
      g.closePath();
    };

    const lobeCenter = (k) => {
      const a = -Math.PI / 2 + (k * TAU) / 3;
      return [Math.cos(a) * 0.62 * R, Math.sin(a) * 0.62 * R];
    };

    // Metal rings (the bearing's inner and outer races)
    const ring = (g, x, y, r0, r1, light) => {
      g.beginPath();
      g.arc(x, y, r1, 0, TAU);
      g.arc(x, y, r0, 0, TAU, true);
      const sg = g.createRadialGradient(x, y, r0, x, y, r1);
      sg.addColorStop(0, light ? '#d9d3c8' : '#8e887e');
      sg.addColorStop(0.5, light ? '#a59e93' : '#6d675f');
      sg.addColorStop(1, light ? '#6b665e' : '#3c3934');
      g.fillStyle = sg;
      g.fill();
    };

    // The rotating part, without lighting (lighting is added after compositing so it does not rotate too)
    const renderSprite = (q) => {
      const [c, g] = offscreen(S0, S0, q);
      g.scale(q, q);
      g.translate(S0 / 2, S0 / 2);
      bodyPath(g);
      const body = g.createRadialGradient(0, 0, R * 0.2, 0, 0, R);
      body.addColorStop(0, '#4a4742');
      body.addColorStop(1, '#383531');
      g.fillStyle = body;
      g.fill();
      // Fine concentric lathe marks
      g.save();
      bodyPath(g);
      g.clip();
      for (let r = R * 0.3; r < R; r += Math.max(1.5, R * 0.012)) {
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.05)';
        g.lineWidth = 0.8;
        g.stroke();
      }
      g.restore();
      // Chamfer: a copper edge
      bodyPath(g);
      g.strokeStyle = '#b07b52';
      g.lineWidth = R * 0.035;
      g.stroke();
      bodyPath(g);
      g.strokeStyle = 'rgba(255,226,190,0.35)';
      g.lineWidth = R * 0.008;
      g.stroke();

      for (let k = 0; k < 3; k++) {
        const [x, y] = lobeCenter(k);
        const a = -Math.PI / 2 + (k * TAU) / 3;
        // Enamel crescent at the arm tip
        g.beginPath();
        g.arc(x, y, R * 0.3, a - 0.75, a + 0.75);
        g.strokeStyle = LOBES[k];
        g.lineWidth = R * 0.035;
        g.lineCap = 'round';
        g.stroke();
        // Bearing in each arm: outer race, balls, inner race
        ring(g, x, y, R * 0.17, R * 0.25, true);
        g.beginPath();
        g.arc(x, y, R * 0.17, 0, TAU);
        g.arc(x, y, R * 0.1, 0, TAU, true);
        g.fillStyle = '#1b1917';
        g.fill();
        for (let i = 0; i < 8; i++) {
          const b = (i / 8) * TAU + k;
          const bx = x + Math.cos(b) * R * 0.135;
          const by = y + Math.sin(b) * R * 0.135;
          const bg2 = g.createRadialGradient(bx - R * 0.01, by - R * 0.01, 0, bx, by, R * 0.03);
          bg2.addColorStop(0, '#f1ece2');
          bg2.addColorStop(1, '#6f6a62');
          g.beginPath();
          g.arc(bx, by, R * 0.03, 0, TAU);
          g.fillStyle = bg2;
          g.fill();
        }
        ring(g, x, y, R * 0.085, R * 0.11, false);
      }
      // Outer race of the center bearing
      ring(g, 0, 0, R * 0.27, R * 0.31, true);
      // Cut out the holes in the center and the three arms
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.arc(0, 0, R * 0.27, 0, TAU);
      for (let k = 0; k < 3; k++) {
        const [x, y] = lobeCenter(k);
        g.moveTo(x + R * 0.085, y);
        g.arc(x, y, R * 0.085, 0, TAU);
      }
      g.fill();
      return c;
    };

    // Look at very high speed: average the whole spinner over 120° (with three arms, 120° is a full cycle)
    const renderFull = (sprite, Sz) => {
      const [a, ga] = offscreen(Sz, Sz, 1);
      ga.globalCompositeOperation = 'lighter';
      ga.globalAlpha = 1 / 12;
      for (let j = 0; j < 12; j++) {
        ga.setTransform(1, 0, 0, 1, Sz / 2, Sz / 2);
        ga.rotate((j * TAU) / 36);
        ga.drawImage(sprite, -Sz / 2, -Sz / 2);
      }
      const [c, g] = offscreen(Sz, Sz, 1);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 1 / 10;
      for (let j = 0; j < 10; j++) {
        g.setTransform(1, 0, 0, 1, Sz / 2, Sz / 2);
        g.rotate((j * TAU) / 360);
        g.drawImage(a, -Sz / 2, -Sz / 2);
      }
      return c;
    };

    const renderShadow = () => {
      const S = S0;
      const k = 0.5;
      const [c, g] = offscreen(S, S, k);
      g.scale(k, k);
      g.translate(S / 2, S / 2);
      g.shadowColor = 'rgba(0,0,0,0.62)';
      g.shadowBlur = R * 0.12 * k;
      g.shadowOffsetX = S * 4 * k;
      g.translate(-S * 4, 0);
      bodyPath(g);
      g.fillStyle = '#000';
      g.fill();
      shadowImg = c;
      // Shadow that blurs into a disc at high speed
      const [d, dg] = offscreen(64, 64, 1);
      const rg = dg.createRadialGradient(32, 32, 32 * 0.28, 32, 32, 32);
      rg.addColorStop(0, 'rgba(0,0,0,0.32)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      dg.fillStyle = rg;
      dg.fillRect(0, 0, 64, 64);
      discShadow = d;
    };

    const renderDesk = () => {
      const [c, g] = offscreen(v.w, v.h, v.dpr);
      g.scale(v.dpr, v.dpr);
      // Dark walnut desk
      g.fillStyle = '#251c16';
      g.fillRect(0, 0, v.w, v.h);
      let seed = 11;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < 46; i++) {
        const y = (i / 46) * v.h + rnd() * 10;
        const p1 = rnd() * TAU;
        const p2 = rnd() * TAU;
        const f1 = 0.003 + rnd() * 0.004;
        g.beginPath();
        for (let x = 0; x <= v.w + 20; x += 20) {
          const yy = y + Math.sin(x * f1 + p1) * 5 + Math.sin(x * 0.019 + p2) * 1.5;
          x ? g.lineTo(x, yy) : g.moveTo(x, yy);
        }
        g.strokeStyle = rnd() < 0.5 ? 'rgba(10,6,3,0.22)' : 'rgba(180,130,90,0.05)';
        g.lineWidth = 1 + rnd() * 3;
        g.stroke();
      }
      const lamp = g.createRadialGradient(cx, cy - R * 0.3, 0, cx, cy - R * 0.3, Math.max(v.w, v.h) * 0.75);
      lamp.addColorStop(0, 'rgba(255,214,160,0.1)');
      lamp.addColorStop(0.5, 'rgba(255,214,160,0.02)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.4)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      desk = c;
    };

    const layout = () => {
      const aw = v.w - 24;
      const ah = v.h - TOP - BOTTOM;
      cx = v.w / 2;
      cy = TOP + ah / 2;
      R = Math.min(aw, ah) * 0.43;
      R = Math.min(R, 250);
      S0 = Math.ceil(R * 2.04 + 8);
      const res = (q) => {
        const sprite = renderSprite(q);
        const [buf, bg] = offscreen(sprite.width, sprite.width, 1);
        return { q, Sz: sprite.width, sprite, buf, bg };
      };
      hi = res(Math.min(v.dpr, 1.5));
      lo = hi.q === 1 ? hi : res(1);
      lo.full = renderFull(lo.sprite, lo.Sz);
      renderShadow();
      renderDesk();
      full = true;
      idle = 0;
      if (removeHint) showHint();
    };
    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: cx - R * 0.5, y: cy - R * 0.72, toX: cx + R * 0.55, toY: cy - R * 0.7 });
    };
    layout();
    const offResize = v.onResize(layout);
    showHint();

    /* ---------- Input ---------- */

    const polar = (p) => [Math.atan2(p.y - cy, p.x - cx), Math.hypot(p.x - cx, p.y - cy)];
    const touching = (d) => d > R * 0.22 && d < R * 1.15;

    const ensureSound = () => {
      if (!whirr && audioContext().state === 'running') whirr = makeWhirr();
    };

    const offPointer = onPointer(v.canvas, {
      down(p, e) {
        ensureSound();
        const [a, d] = polar(p);
        pointers.set(p.id, { a, d, t: e.timeStamp, t0: e.timeStamp, still: 0, moved: 0, x0: p.x, y0: p.y });
      },
      move(p, held, e) {
        const pt = pointers.get(p.id);
        if (!held || !pt) return;
        const [a, d] = polar(p);
        let da = a - pt.a;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        const dt = Math.max(0.004, (e.timeStamp - pt.t) / 1000);
        if (touching(d) && touching(pt.d)) {
          const wf = da / dt;
          // A faster flick adds more speed; a flick the other way brakes and reverses it
          omega = clamp(omega + KAPPA * da * clamp(Math.abs(wf) / 12, 0.2, 2.2), -OMAX, OMAX);
          if (Math.abs(da) > 0.004) {
            removeHint?.();
            removeHint = null;
          }
        }
        pt.moved += Math.hypot(p.x - pt.x0, p.y - pt.y0) > 6 ? 1 : 0;
        if (Math.abs(da) * d > 1.5) pt.still = 0;
        pt.a = a;
        pt.d = d;
        pt.t = e.timeStamp;
      },
      up(p, e) {
        const pt = pointers.get(p.id);
        pointers.delete(p.id);
        if (!pt || pt.moved || e.timeStamp - pt.t0 > 300) return;
        // Tap: a tap on one side of an arm pushes it that way; a tap on the center just clicks
        if (pt.d < R * 0.22) {
          api.sfx.click({ pitch: 0.7, gain: 0.4 });
          return;
        }
        if (!touching(pt.d)) return;
        const local = pt.a - theta + Math.PI / 2;
        const off = Math.atan2(Math.sin(local * 3), Math.cos(local * 3));
        omega = clamp(omega + (off >= 0 ? -1 : 1) * 7, -OMAX, OMAX);
        api.sfx.tick({ pitch: 1.4, gain: 0.3 });
        removeHint?.();
        removeHint = null;
      },
    });

    /* ---------- Drawing ---------- */

    const drawCenter = (sp, glow) => {
      // Inside the bearing
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.272, 0, TAU);
      ctx.fillStyle = '#151311';
      ctx.fill();
      const blurBalls = smoothstep(0.08, 0.35, sp);
      if (blurBalls < 1) {
        ctx.globalAlpha = 1 - blurBalls;
        for (let i = 0; i < 9; i++) {
          const b = cage + (i / 9) * TAU;
          const bx = cx + Math.cos(b) * R * 0.237;
          const by = cy + Math.sin(b) * R * 0.237;
          const g = ctx.createRadialGradient(bx - R * 0.012, by - R * 0.012, 0, bx, by, R * 0.033);
          g.addColorStop(0, '#f4efe6');
          g.addColorStop(1, '#5d5850');
          ctx.beginPath();
          ctx.arc(bx, by, R * 0.033, 0, TAU);
          ctx.fillStyle = g;
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      if (blurBalls > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.237, 0, TAU);
        ctx.strokeStyle = `rgba(190,184,174,${0.55 * blurBalls})`;
        ctx.lineWidth = R * 0.055;
        ctx.stroke();
      }
      // Center cap, which does not rotate
      const cr = R * 0.205;
      const cap = ctx.createLinearGradient(cx - cr, cy - cr, cx + cr, cy + cr);
      cap.addColorStop(0, '#d8d1c5');
      cap.addColorStop(0.5, '#8c857a');
      cap.addColorStop(1, '#4e4a44');
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, TAU);
      ctx.fillStyle = cap;
      ctx.fill();
      for (let r = cr * 0.3; r < cr; r += Math.max(1.2, cr * 0.07)) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, TAU);
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, cr * 0.82, 0, TAU);
      const inner = ctx.createRadialGradient(cx - cr * 0.3, cy - cr * 0.35, 0, cx, cy, cr * 0.82);
      inner.addColorStop(0, '#f0c99a');
      inner.addColorStop(0.6, '#b07b52');
      inner.addColorStop(1, '#6e4a30');
      ctx.fillStyle = inner;
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx - cr * 0.3, cy - cr * 0.38, cr * 0.28, cr * 0.15, -0.6, 0, TAU);
      ctx.fillStyle = 'rgba(255,248,236,0.55)';
      ctx.fill();
      if (glow > 0) {
        const gg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.5);
        gg.addColorStop(0, `rgba(255,214,160,${0.45 * glow})`);
        gg.addColorStop(1, 'rgba(255,214,160,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(cx - R * 0.5, cy - R * 0.5, R, R);
      }
    };

    const draw = () => {
      const sp = Math.abs(omega) / OMAX;
      const ext = Math.min(Math.abs(omega) / 60, TAU / 3); // Angle turned during one frame
      const m = smoothstep(0.25, 0.62, ext / (TAU / 3));
      const K = clamp(Math.ceil(ext / 0.06), 1, 9);
      const dir = Math.sign(omega) || 1;

      // Redraw only the desk area around the spinner
      if (full) {
        ctx.drawImage(desk, 0, 0, v.w, v.h);
        full = false;
      } else {
        const h = R * (maxFlash >= 0 ? 1.42 : 1.16);
        const x0 = Math.max(0, Math.floor(cx - h));
        const y0 = Math.max(0, Math.floor(cy - h));
        const x1 = Math.min(v.w, Math.ceil(cx + h));
        const y1 = Math.min(v.h, Math.ceil(cy + h + R * 0.1));
        const d = v.dpr;
        ctx.drawImage(desk, x0 * d, y0 * d, (x1 - x0) * d, (y1 - y0) * d, x0, y0, x1 - x0, y1 - y0);
      }

      // Shadow: arm-shaped when slow, a blurred disc when fast
      const S = S0;
      const off = R * 0.05;
      if (m < 1) {
        ctx.save();
        ctx.globalAlpha = 1 - m * 0.7;
        ctx.translate(cx + off, cy + off * 1.6);
        ctx.rotate(theta);
        ctx.drawImage(shadowImg, -S / 2, -S / 2, S, S);
        ctx.restore();
      }
      if (m > 0) {
        ctx.globalAlpha = m;
        ctx.drawImage(discShadow, cx + off - R * 1.08, cy + off * 1.6 - R * 1.08, R * 2.16, R * 2.16);
        ctx.globalAlpha = 1;
      }

      // Motion blur: average the arms at several angles in the buffer.
      // At high speed, also overlay strobe afterimages from the desk lamp's 120 Hz flicker (one every 1/120 s), which form slowly shifting patterns.
      const strobe = reducedMotion ? 0 : 0.5 * smoothstep(0.35, 0.8, sp);
      const { Sz, sprite, buf, bg } = K === 1 && m === 0 ? hi : lo;
      bg.setTransform(1, 0, 0, 1, 0, 0);
      bg.globalCompositeOperation = 'source-over';
      bg.globalAlpha = 1;
      bg.clearRect(0, 0, Sz, Sz);
      bg.globalCompositeOperation = 'lighter';
      const put = (img, a, alpha) => {
        bg.setTransform(1, 0, 0, 1, Sz / 2, Sz / 2);
        bg.rotate(a);
        bg.globalAlpha = alpha;
        bg.drawImage(img, -Sz / 2, -Sz / 2);
      };
      const w = (1 - m) / K;
      if (w > 0.001) for (let j = 0; j < K; j++) put(sprite, theta - (dir * ext * (j + 0.5)) / K, w);
      if (m > 0) put(lo.full, theta, m * (1 - strobe));
      if (strobe > 0) for (let j = 0; j < 6; j++) put(sprite, theta - (omega * j) / 120, (m * strobe) / 6);
      // Fixed lighting (does not rotate)
      bg.setTransform(1, 0, 0, 1, 0, 0);
      bg.globalAlpha = 1;
      bg.globalCompositeOperation = 'source-atop';
      const L = bg.createLinearGradient(0, 0, Sz, Sz);
      L.addColorStop(0, 'rgba(255,238,215,0.22)');
      L.addColorStop(0.45, 'rgba(255,238,215,0.03)');
      L.addColorStop(1, 'rgba(0,0,0,0.32)');
      bg.fillStyle = L;
      bg.fillRect(0, 0, Sz, Sz);
      const hl = bg.createRadialGradient(Sz * 0.36, Sz * 0.3, 0, Sz * 0.36, Sz * 0.3, Sz * 0.3);
      hl.addColorStop(0, 'rgba(255,246,230,0.16)');
      hl.addColorStop(1, 'rgba(255,246,230,0)');
      bg.fillStyle = hl;
      bg.fillRect(0, 0, Sz, Sz);
      bg.globalCompositeOperation = 'source-over';
      ctx.drawImage(buf, cx - S / 2, cy - S / 2, S, S);

      // Top speed reached: a ring of warm light expands outward
      if (maxFlash >= 0) {
        const k = maxFlash;
        ctx.beginPath();
        ctx.arc(cx, cy, R * lerp(1.0, 1.35, ease.outCubic(k)), 0, TAU);
        ctx.strokeStyle = `rgba(255,220,170,${0.4 * (1 - k)})`;
        ctx.lineWidth = R * 0.03 * (1 - k) + 1;
        ctx.stroke();
      }

      const glow = settle >= 0 ? Math.sin(Math.min(1, settle) * Math.PI) : 0;
      drawCenter(sp, reducedMotion ? 0 : glow);
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      // Finger held still: brake
      let braking = 0;
      for (const pt of pointers.values()) {
        pt.still += dt;
        if (pt.still > 0.1 && touching(pt.d)) braking = 1;
      }
      const before = omega;
      if (braking) omega *= Math.exp(-dt / 0.2);
      const fr = (FA + FB * Math.abs(omega)) * dt;
      omega = Math.abs(omega) <= fr ? 0 : omega - Math.sign(omega) * fr;
      theta = (theta + omega * dt) % TAU;
      cage += omega * 0.4 * dt;
      grind = lerp(grind, braking ? clamp(Math.abs(before) / OMAX, 0, 1) * 0.35 : 0, 0.2);
      whirr?.set(omega, grind);

      if (!reachedMax && Math.abs(omega) >= OMAX * 0.97) {
        reachedMax = true;
        maxFlash = reducedMotion ? -1 : 0;
        api.sfx.swish({ dur: 0.35, gain: 0.35, from: 900, to: 4200 });
        api.haptic([8, 30, 8]);
      }
      if (maxFlash >= 0) {
        maxFlash += dt / 0.6;
        if (maxFlash > 1) maxFlash = -1;
      }
      if (reachedMax && !finished && Math.abs(omega) < 0.05 && !pointers.size) {
        finished = true;
        settle = 0;
        api.sfx.click({ pitch: 0.6, gain: 0.35 });
        doneTimer = setTimeout(() => api.done(), 300);
      }
      if (settle >= 0) {
        settle += dt / 0.7;
        if (settle > 1) settle = -1;
      }

      const busy = omega !== 0 || maxFlash >= 0 || settle >= 0;
      if (!busy) {
        if (idle++ > 1) return;
      } else idle = 0;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      whirr?.stop();
      v.destroy();
    };
  },
};
