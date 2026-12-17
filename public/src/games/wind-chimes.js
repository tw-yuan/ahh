import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Wind chimes: a row of hanging tubes (metal or bamboo, chosen at random each time). Swipe to make them swing and hit each other; every collision rings.
// Pitches stay within a pentatonic scale, using additive synthesis (partial ratios 1 / 2.76 / 5.4 / 8.93). After every tube has rung, a gust of wind blows through to finish.

const TOP = 76;
const BOTTOM = 24;
const TAU = Math.PI * 2;
const RATIOS = [1, 2.76, 5.4, 8.93];
// C major pentatonic scale, low to high
const NOTES = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33];

/* ---------- Sound ---------- */

let NB = null;
const live = [];
const ac = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
const voice = (a) => {
  const now = a.currentTime;
  for (let i = live.length - 1; i >= 0; i--) if (live[i] < now) live.splice(i, 1);
  if (live.length >= 18) return false;
  live.push(now + 2);
  return true;
};
const noiseBuf = (a) => {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = NB.getChannelData(0);
    // Pink noise (simplified Paul Kellet version), used for both wind and strike transients
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    }
  }
  return NB;
};

// One strike: one sine per partial, each decaying exponentially (time constant tau)
function strike(f0, mat, vel) {
  const a = ac();
  if (!a || !voice(a)) return;
  const t = a.currentTime + 0.002;
  const out = audioOut();
  const metal = mat === 'metal';
  const base = metal ? 2.4 * Math.sqrt(262 / f0) : 0.22;
  const amps = metal ? [1, 0.5, 0.28, 0.14] : [1, 0.35, 0.12, 0];
  RATIOS.forEach((r, i) => {
    if (!amps[i]) return;
    const f = f0 * r * (metal ? 1 : 1.0);
    const tau = metal ? base / r ** 0.75 : base / r ** 1.1;
    const o = a.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(metal ? f : f * 1.03, t);
    if (!metal) o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.13 * amps[i] * vel, t + (metal ? 0.002 : 0.004));
    g.gain.setTargetAtTime(0.0001, t + 0.004, tau);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + tau * 5 + 0.05);
  });
  // Strike transient: bright for metal, a dull knock for bamboo
  const s = a.createBufferSource();
  s.buffer = noiseBuf(a);
  const fl = a.createBiquadFilter();
  fl.type = 'bandpass';
  fl.frequency.value = metal ? 3800 : f0 * 1.6;
  fl.Q.value = metal ? 1.2 : 3;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime((metal ? 0.18 : 0.5) * vel, t + 0.001);
  g.gain.exponentialRampToValueAtTime(0.0001, t + (metal ? 0.012 : 0.03));
  s.connect(fl).connect(g).connect(out);
  s.start(t, Math.random() * 1.5);
  s.stop(t + 0.06);
}

// A gust of wind: pink noise through a low-pass + band-pass, with rising and falling volume
function gust(dur) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime;
  const s = a.createBufferSource();
  s.buffer = noiseBuf(a);
  s.loop = true;
  const lp = a.createBiquadFilter();
  lp.type = 'bandpass';
  lp.Q.value = 0.7;
  lp.frequency.setValueAtTime(380, t);
  lp.frequency.linearRampToValueAtTime(900, t + dur * 0.45);
  lp.frequency.linearRampToValueAtTime(420, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.5, t + dur * 0.4);
  g.gain.linearRampToValueAtTime(0.32, t + dur * 0.6);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(lp).connect(g).connect(audioOut());
  s.start(t);
  s.stop(t + dur + 0.05);
}

export default {
  id: 'wind-chimes',
  label: 'Wind chimes',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 8h32"/><path d="M13 8v6M21 8v4M29 8v6M37 8v8" opacity=".5"/><rect x="10.5" y="14" width="5" height="26" rx="2.5"/><rect x="18.5" y="12" width="5" height="22" rx="2.5"/><rect x="26.5" y="14" width="5" height="18" rx="2.5"/><rect x="34.5" y="16" width="5" height="13" rx="2.5"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const mat = Math.random() < 0.5 ? 'metal' : 'bamboo';
    const n = v.w > 700 ? 7 : 6;
    const notes = NOTES.slice(0, n).map((f) => (mat === 'bamboo' ? f * 1.5 : f));

    const tubes = Array.from({ length: n }, (_, i) => ({
      i,
      f: notes[i],
      th: 0,
      w: 0,
      x: 0,
      len: 0,
      wid: 0,
      img: null,
      rung: false,
      lit: 0, // brightness right after ringing
      dim: 1, // a bit dimmer before it has rung
      cool: 0,
      hitAt: 0,
    }));

    let barY = 0;
    let barX0 = 0;
    let barX1 = 0;
    let s = 30; // string length
    let g = 3000;
    let removeHint = null;
    let last = null;
    let wind = -1;
    let finished = false;
    let doneTimer = 0;
    let rungCount = 0;
    let ringAt = 0;
    let frameImg = null;
    let dirty = true;
    const leaves = [];

    /* ---------- Layout ---------- */

    const layout = () => {
      const bottom = BOTTOM + safeInsets().bottom;
      const aw = v.w - 40;
      const ah = v.h - TOP - bottom;
      const sp = Math.min(aw / (n + 0.6), 96);
      const wid = clamp(sp * 0.5, 14, 40);
      s = clamp(ah * 0.06, 14, 40);
      const Lmax = Math.min(ah - s - 34, sp * 9.5, 520);
      barY = TOP + Math.max(8, (ah - Lmax - s - 20) * 0.35);
      const cx = v.w / 2;
      barX0 = cx - (sp * (n - 1)) / 2 - sp * 0.55;
      barX1 = cx + (sp * (n - 1)) / 2 + sp * 0.55;
      tubes.forEach((t, i) => {
        t.x = cx + (i - (n - 1) / 2) * sp;
        // Tube length is inversely proportional to the square root of frequency
        t.len = Lmax * Math.sqrt(notes[0] / notes[i]);
        t.wid = wid;
        t.img = renderTube(t);
      });
      g = 14 * Lmax;
      renderFrame();
      if (removeHint) showHint();
      dirty = true;
    };

    // A single tube (unrotated), drawn only when the layout changes
    const renderTube = (t) => {
      const pad = 4;
      const W = t.wid + pad * 2;
      const H = t.len + pad * 2;
      const c = document.createElement('canvas');
      c.width = Math.ceil(W * v.dpr);
      c.height = Math.ceil(H * v.dpr);
      const q = c.getContext('2d');
      q.scale(v.dpr, v.dpr);
      q.translate(pad + t.wid / 2, pad);
      const w = t.wid;
      const L = t.len;
      const cyl = q.createLinearGradient(-w / 2, 0, w / 2, 0);
      if (mat === 'metal') {
        cyl.addColorStop(0, '#5d5850');
        cyl.addColorStop(0.18, '#a39c90');
        cyl.addColorStop(0.32, '#f2ede3');
        cyl.addColorStop(0.42, '#c9c2b5');
        cyl.addColorStop(0.7, '#8d867b');
        cyl.addColorStop(0.86, '#b5ada0');
        cyl.addColorStop(1, '#4e4a44');
      } else {
        cyl.addColorStop(0, '#5f5230');
        cyl.addColorStop(0.2, '#a8934f');
        cyl.addColorStop(0.36, '#d9c58a');
        cyl.addColorStop(0.6, '#b09a58');
        cyl.addColorStop(1, '#5a4c2a');
      }
      q.beginPath();
      if (mat === 'metal') q.roundRect(-w / 2, 0, w, L, Math.min(3, w / 4));
      else {
        // Angled cut at the bamboo bottom
        q.moveTo(-w / 2, 2);
        q.lineTo(w / 2, 2);
        q.lineTo(w / 2, L - w * 0.5);
        q.lineTo(-w / 2, L);
        q.closePath();
      }
      q.fillStyle = cyl;
      q.fill();
      if (mat === 'metal') {
        // Brushed-metal lines
        q.save();
        q.clip();
        q.globalAlpha = 0.035;
        for (let y = 0; y < L; y += 1.5) {
          q.fillStyle = Math.random() < 0.5 ? '#fff' : '#000';
          const x0 = -w / 2 + Math.random() * w * 0.3;
          q.fillRect(x0, y, w * (0.5 + Math.random() * 0.5), 0.8);
        }
        q.restore();
        // Tube openings at the top and bottom
        q.beginPath();
        q.ellipse(0, 1.5, w / 2 - 0.5, Math.max(1.5, w * 0.1), 0, 0, TAU);
        q.fillStyle = '#2b2824';
        q.fill();
      } else {
        // Bamboo nodes
        const nodes = Math.max(1, Math.round(L / (w * 4.2)));
        for (let k = 0; k <= nodes; k++) {
          const y = k === 0 ? 4 : (k / (nodes + 0.4)) * L + w * 0.3;
          if (y > L - w * 0.7) continue;
          q.beginPath();
          q.roundRect(-w / 2 - 1, y - 2, w + 2, 4, 2);
          q.fillStyle = 'rgba(70,58,30,0.55)';
          q.fill();
          q.beginPath();
          q.moveTo(-w / 2, y - 2.5);
          q.lineTo(w / 2, y - 2.5);
          q.strokeStyle = 'rgba(240,226,180,0.35)';
          q.lineWidth = 1;
          q.stroke();
        }
        q.beginPath();
        q.ellipse(0, 2.5, w / 2 - 0.5, Math.max(1.5, w * 0.12), 0, 0, TAU);
        q.fillStyle = '#3a301c';
        q.fill();
      }
      // Silhouette for the shadow
      const sh = document.createElement('canvas');
      sh.width = c.width;
      sh.height = c.height;
      const sq = sh.getContext('2d');
      sq.drawImage(c, 0, 0);
      sq.globalCompositeOperation = 'source-in';
      sq.fillStyle = '#000';
      sq.fillRect(0, 0, sh.width, sh.height);
      return { c, sh, W, H, pad };
    };

    // Hanger: wooden crossbar + a cord going up
    const renderFrame = () => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * v.dpr);
      c.height = Math.ceil(v.h * v.dpr);
      const q = c.getContext('2d');
      q.scale(v.dpr, v.dpr);
      const cx = (barX0 + barX1) / 2;
      const ringY = Math.max(TOP * 0.55, barY - (barX1 - barX0) * 0.32);
      q.strokeStyle = 'rgba(214,200,176,0.55)';
      q.lineWidth = 1.3;
      q.beginPath();
      q.moveTo(cx, 0);
      q.lineTo(cx, ringY);
      q.moveTo(barX0 + 8, barY);
      q.lineTo(cx, ringY + 4);
      q.lineTo(barX1 - 8, barY);
      q.stroke();
      q.beginPath();
      q.arc(cx, ringY, 5, 0, TAU);
      q.strokeStyle = '#a99a82';
      q.lineWidth = 2;
      q.stroke();
      const h = 14;
      q.save();
      q.shadowColor = 'rgba(0,0,0,0.5)';
      q.shadowBlur = 12;
      q.shadowOffsetY = 6;
      q.beginPath();
      q.roundRect(barX0, barY - h / 2, barX1 - barX0, h, h / 2);
      q.fillStyle = '#5a3f2b';
      q.fill();
      q.restore();
      const wood = q.createLinearGradient(0, barY - h / 2, 0, barY + h / 2);
      wood.addColorStop(0, '#9a7252');
      wood.addColorStop(0.45, '#6e4c34');
      wood.addColorStop(1, '#3e2a1c');
      q.beginPath();
      q.roundRect(barX0, barY - h / 2, barX1 - barX0, h, h / 2);
      q.fillStyle = wood;
      q.fill();
      q.strokeStyle = 'rgba(40,26,16,0.35)';
      q.lineWidth = 0.8;
      for (let k = 0; k < 4; k++) {
        q.beginPath();
        q.moveTo(barX0 + 10, barY - 3 + k * 2);
        q.bezierCurveTo(cx - 40, barY - 4 + k * 2.4, cx + 40, barY - 1 + k * 1.6, barX1 - 10, barY - 3 + k * 2);
        q.stroke();
      }
      frameImg = c;
    };

    const showHint = () => {
      removeHint?.();
      const y = barY + s + tubes[n - 1].len * 0.55;
      removeHint = api.hint({ x: tubes[0].x - 40, y, toX: tubes[n - 1].x + 40, toY: y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Physics and sound ---------- */

    const inertia = (t) => {
      const d = s + t.len / 2;
      return d * d + (t.len * t.len) / 12;
    };
    const mass = (t) => t.len;

    const ring = (t, vel) => {
      const now = performance.now();
      if (now - t.hitAt < 55) return;
      t.hitAt = now;
      vel = clamp(vel, 0.08, 1);
      strike(t.f, mat, vel);
      t.lit = Math.max(t.lit, 0.4 + vel * 0.6);
      if (vel > 0.3) api.haptic(Math.round(3 + vel * 6));
      if (!t.rung) {
        t.rung = true;
        rungCount++;
        if (rungCount === n && wind < 0) ringAt = now;
      }
    };

    const collide = () => {
      for (let i = 0; i < n - 1; i++) {
        const A = tubes[i];
        const B = tubes[i + 1];
        const y0 = s;
        const y1 = s + Math.min(A.len, B.len);
        const half = (A.wid + B.wid) / 2;
        const gapAt = (y) => B.x + y * Math.sin(B.th) - (A.x + y * Math.sin(A.th)) - half;
        const g0 = gapAt(y0);
        const g1 = gapAt(y1);
        const y = g0 < g1 ? y0 : y1;
        const gap = Math.min(g0, g1);
        if (gap >= 0) continue;
        const iA = 1 / (mass(A) * inertia(A));
        const iB = 1 / (mass(B) * inertia(B));
        // Separate
        const pen = -gap;
        A.th -= (pen * (iA / (iA + iB))) / y;
        B.th += (pen * (iB / (iA + iB))) / y;
        const uA = A.w * y;
        const uB = B.w * y;
        const rel = uA - uB;
        if (rel <= 0) continue;
        const J = (1.55 * rel) / (y * y * (iA + iB));
        A.w -= J * y * iA;
        B.w += J * y * iB;
        if (rel > 22) {
          const vel = clamp(rel / 520, 0, 1);
          ring(A, vel);
          ring(B, vel * 0.9);
        }
      }
    };

    // Finger (or mouse) swiping across the tubes
    const brush = (a, b) => {
      const vx = (b.x - a.x) / Math.max(b.dt, 0.008);
      for (const t of tubes) {
        const yy = (a.y + b.y) / 2 - barY;
        if (yy < s - 6 || yy > s + t.len + 10) continue;
        const tx = t.x + yy * Math.sin(t.th);
        const pad = t.wid / 2 + 4;
        const sa = a.x - tx;
        const sb = b.x - tx;
        if ((sa < -pad && sb > -pad) || (sa > pad && sb < pad) || (Math.abs(sb) < pad && Math.abs(sa) >= pad)) {
          const dw = clamp(vx / yy, -4, 4) * 0.55;
          t.w += dw;
          ring(t, Math.abs(vx) / 1400 + 0.12);
          removeHint?.();
          removeHint = null;
        }
      }
    };

    const tubeAt = (p) => {
      for (const t of tubes) {
        const yy = p.y - barY;
        if (yy < s - 8 || yy > s + t.len + 10) continue;
        const tx = t.x + yy * Math.sin(t.th);
        if (Math.abs(p.x - tx) < t.wid / 2 + 10) return { t, yy, side: Math.sign(tx - p.x) || 1 };
      }
      return null;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        last = { x: p.x, y: p.y, at: performance.now() };
        const hit = tubeAt(p);
        if (hit) {
          // Tap: strike it and push it the other way
          hit.t.w += (hit.side * 1.6 * (s + hit.t.len * 0.6)) / Math.max(hit.yy, 1) * 0.5;
          ring(hit.t, 0.55);
          removeHint?.();
          removeHint = null;
        }
      },
      move(p) {
        const now = performance.now();
        if (last) {
          const dt = (now - last.at) / 1000;
          if (Math.hypot(p.x - last.x, p.y - last.y) > 0.5) brush(last, { x: p.x, y: p.y, dt });
        }
        last = { x: p.x, y: p.y, at: now };
      },
      up() {},
    });
    const onLeave = () => (last = null);
    v.canvas.addEventListener('pointerleave', onLeave);

    /* ---------- Final gust of wind ---------- */

    const startWind = () => {
      wind = 0;
      gust(2.4);
      if (!reducedMotion) {
        for (let k = 0; k < 9; k++) {
          leaves.push({
            x: -30 - rand(0, v.w * 0.5),
            y: rand(barY, v.h * 0.85),
            vx: rand(380, 620),
            a: rand(0, TAU),
            w: rand(-5, 5),
            ph: rand(0, TAU),
            sz: rand(7, 12),
            col: [[168, 195, 160], [230, 177, 126], [217, 143, 134], [196, 170, 110]][k % 4],
          });
        }
      }
    };

    /* ---------- Drawing ---------- */

    const drawTube = (t) => {
      const { c, W, H, pad } = t.img;
      ctx.save();
      ctx.translate(t.x, barY);
      ctx.rotate(-t.th);
      // Strings
      ctx.beginPath();
      ctx.moveTo(0, 4);
      ctx.lineTo(0, s + 3);
      ctx.strokeStyle = 'rgba(214,200,176,0.6)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.translate(0, s);
      ctx.drawImage(c, -W / 2, -pad, W, H);
      // Not yet rung: a bit dimmer; just rung: a brief brightening
      if (t.dim > 0.01) {
        ctx.globalAlpha = 0.3 * t.dim;
        ctx.drawImage(t.img.sh, -W / 2, -pad, W, H);
      }
      if (t.lit > 0.01 && !reducedMotion) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.3 * t.lit;
        ctx.drawImage(c, -W / 2, -pad, W, H);
      }
      ctx.restore();
    };

    const drawShadow = (t) => {
      const { sh: c, W, H, pad } = t.img;
      ctx.save();
      ctx.translate(t.x + 7, barY + 10);
      ctx.rotate(-t.th * 0.92);
      ctx.translate(0, s);
      ctx.globalAlpha = 0.22;
      ctx.drawImage(c, -W / 2, -pad, W, H);
      ctx.restore();
    };

    const drawLeaf = (l) => {
      ctx.save();
      ctx.translate(l.x, l.y + Math.sin(l.ph) * 14);
      ctx.rotate(l.a);
      ctx.beginPath();
      ctx.ellipse(0, 0, l.sz, l.sz * 0.45, 0, 0, TAU);
      ctx.fillStyle = `rgba(${l.col[0]},${l.col[1]},${l.col[2]},0.8)`;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-l.sz, 0);
      ctx.lineTo(l.sz, 0);
      ctx.strokeStyle = 'rgba(40,30,20,0.35)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    };

    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      ctx.drawImage(frameImg, 0, 0);
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      // Draw the wall shadows first
      for (const t of tubes) drawShadow(t);
      for (const t of tubes) drawTube(t);
      // Wind lines
      if (wind >= 0 && !reducedMotion) {
        const k = clamp(wind / 1.4, 0, 1);
        ctx.strokeStyle = `rgba(239,232,220,${0.12 * Math.sin(k * Math.PI)})`;
        ctx.lineWidth = 1.2;
        ctx.lineCap = 'round';
        for (let j = 0; j < 6; j++) {
          const y = barY + (j + 0.5) * ((v.h - barY) / 7);
          const x = lerp(-v.w * 0.4, v.w * 1.2, k) + Math.sin(j * 2.3) * 80;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.bezierCurveTo(x + 60, y - 10, x + 120, y + 8, x + 200, y - 4);
          ctx.stroke();
        }
      }
      for (const l of leaves) drawLeaf(l);
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      const steps = 3;
      const h = dt / steps;
      const damp = mat === 'metal' ? 0.22 : 0.32;
      for (let k = 0; k < steps; k++) {
        let force = 0;
        if (wind >= 0) {
          // Wind force: a big push first, then a little lingering sway
          const tw = wind + k * h;
          force = tw < 1.2 ? Math.sin((tw / 1.2) * Math.PI) * 0.09 : 0;
        }
        for (const t of tubes) {
          const d = s + t.len / 2;
          const I = inertia(t);
          let acc = (-g * d * Math.sin(t.th)) / I - damp * t.w;
          // Each tube gets different wind (turbulence), so they collide with each other
          if (force) acc += (force * g * d * (0.75 + 0.6 * Math.sin(t.i * 2.3 + wind * 7))) / I;
          t.w += acc * h;
          t.th += t.w * h;
          t.th = clamp(t.th, -0.6, 0.6);
        }
        collide();
      }
      for (const t of tubes) {
        t.lit = Math.max(0, t.lit - dt * 1.6);
        t.dim = t.rung ? Math.max(0, t.dim - dt * 3) : 1;
      }
      let idle = wind < 0 || wind > 4;
      for (const t of tubes) if (Math.abs(t.w) > 0.002 || Math.abs(t.th) > 0.0005 || t.lit > 0 || (t.rung && t.dim > 0)) idle = false;
      // Every tube has rung: wait half a second, then start the wind
      if (rungCount === n && wind < 0 && performance.now() - ringAt > 450) startWind();
      if (wind >= 0) {
        wind += dt;
        if (wind > 0.9 && !finished) {
          finished = true;
          doneTimer = setTimeout(() => api.done(), 100);
        }
        for (let i = leaves.length - 1; i >= 0; i--) {
          const l = leaves[i];
          l.x += l.vx * dt;
          l.a += l.w * dt;
          l.ph += dt * 4;
          if (l.x > v.w + 40) leaves.splice(i, 1);
        }
      }
      if (idle && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      v.canvas.removeEventListener('pointerleave', onLeave);
      removeHint?.();
      v.destroy();
    };
  },
};
