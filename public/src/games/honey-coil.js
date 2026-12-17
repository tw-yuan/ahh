import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';

// Frozen honey: hold the squeeze bottle and a thick, translucent, color-changing strand of frozen honey falls from the nozzle, coiling round and round on the plate and stacking up.
// Moving the finger changes where it lands (the bottle follows); letting go stops it. Once the bottle is empty, the honey on the plate wobbles once and the game is done.
// The falling part is a verlet rope fixed at both ends; honey on the plate stops moving once it lands and is drawn segment by segment into an offscreen canvas.

const TOP = 76;
const TAU = Math.PI * 2;
const K = 0.42; // perspective compression of the plate surface

const COLS = [
  [236, 164, 58], // amber
  [232, 120, 132], // rose
  [244, 196, 82], // honey gold
  [126, 182, 210], // misty blue
  [180, 206, 104], // lime
  [238, 150, 104], // peach
];

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgb = (c, k = 1, add = 0) => `rgb(${clamp(c[0] * k + add, 0, 255) | 0},${clamp(c[1] * k + add, 0, 255) | 0},${clamp(c[2] * k + add, 0, 255) | 0})`;

/* ---------- Sound ---------- */

let bank = null;
const ends = [];
function getBank() {
  const a = audioContext();
  if (bank && bank.sr === a.sampleRate) return bank;
  const sr = a.sampleRate;
  const mk = (len, fill) => {
    const n = Math.max(8, Math.floor(len * sr));
    const buf = a.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    fill(d, n);
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i]));
    for (let i = 0; i < n; i++) d[i] /= pk || 1;
    return buf;
  };
  // Small bubbles in the goo: 10 ms attack, 80 ms decay, pitch slides up
  const bubble = (f0) => mk(0.14, (d, n) => {
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      ph += (TAU * f0 * (1 + 3.5 * t)) / sr;
      d[i] = Math.sin(ph) * Math.min(1, t / 0.01) * Math.exp(-t / 0.045);
    }
  });
  const logR = (a0, b0) => Math.exp(lerp(Math.log(a0), Math.log(b0), Math.random()));
  bank = { sr, bubbles: Array.from({ length: 8 }, () => bubble(logR(500, 1600))) };
  return bank;
}

function play(buf, gain, rate = 1, when = 0) {
  const a = audioContext();
  if (a.state !== 'running') return;
  const now = a.currentTime;
  while (ends.length && ends[0] < now) ends.shift();
  if (ends.length >= 12) return;
  const s = a.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  const g = a.createGain();
  g.gain.value = gain;
  s.connect(g).connect(audioOut());
  const t = now + when;
  s.start(t);
  ends.push(t + buf.duration / rate);
  ends.sort((x, y) => x - y);
  s.onended = () => { s.disconnect(); g.disconnect(); };
}

export default {
  id: 'honey-coil',
  label: 'Frozen honey',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 4h12v14l-4 5h-4l-4-5z"/><path d="M24 23v9" opacity=".6"/><ellipse cx="24" cy="38" rx="9" ry="3.5"/><ellipse cx="24" cy="34.5" rx="6" ry="2.5" opacity=".6"/><path d="M6 42h36" opacity=".35"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    v.canvas.style.background = 'radial-gradient(70% 55% at 50% 62%, rgba(255,226,180,0.07), rgba(0,0,0,0) 70%)';
    const pal = (() => {
      const o = [...COLS];
      const k = (Math.random() * o.length) | 0;
      return [...o.slice(k), ...o.slice(0, k)];
    })();

    let pcx = 0;
    let pcy = 0;
    let rx = 100; // plate radius (plate coordinates)
    let wr = 12; // honey strand thickness
    let nozY = 0; // nozzle
    let bw = 40;
    let bh = 80;
    let plateSpr = null;
    let pile = null; // offscreen: honey on the plate
    let pg = null;
    let tmp = null;
    let tg = null;

    // Plate coordinates: X is left/right, Z is front/back (toward the viewer is positive), H is height
    const pts = []; // honey strands on the plate {X, Z, H, c:[r,g,b], s: marks the start of a strand}
    let drawn = 0;
    let hmap = new Map();
    let hcell = 6;

    let tgt = { X: 0, Z: 0 }; // landing point the finger asks for
    let cen = { X: 0, Z: 0 }; // actual coil center (smoothed)
    let phi = 0;
    let bottleX = 0;
    let tilt = 0;
    let holding = false;
    let pointerId = null;
    let E = 0; // total length squeezed out
    let D = 0; // total length landed on the plate
    let Ltot = 1000;
    let stream = null; // {nodes:[{x,y,px,py}], phase:'drop'|'flow'|'tail', seg}
    let squeeze = 0;
    let empty = false;
    let wobT = -1;
    let finished = false;
    let doneTimer = 0;
    let removeHint = null;
    let hiss = null;
    let bubbleAcc = 0;
    let newRope = true;
    let ropeStart = 0;
    let committed = 0;
    let slideOff = 0;

    const colAt = (len) => {
      const per = wr * 16;
      const f = (len / per) % pal.length;
      const i = Math.floor(f);
      const t = f - i;
      const e = t * t * (3 - 2 * t);
      return mix(pal[i], pal[(i + 1) % pal.length], e);
    };

    const toScreen = (X, Z, H) => [pcx + X, pcy + Z * K - H];

    /* ---------- Layout ---------- */

    const layout = () => {
      const ins = safeInsets();
      const bottom = 26 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const oldRx = rx;
      // Height needed: bottle + drop distance + plate
      rx = Math.min(aw * 0.44, ah / 2.05, 300);
      wr = rx * 0.085;
      bw = rx * 0.34;
      bh = rx * 0.62;
      const fall = rx * 0.62;
      const total = bh * 1.32 + fall + rx * K * 1.25;
      const top = TOP + Math.max(4, (ah - total) / 2);
      nozY = top + bh * 1.32;
      pcy = nozY + fall + rx * K * 0.55;
      pcx = v.w / 2;
      const k = rx / oldRx;
      for (const p of pts) { p.X *= k; p.Z *= k; p.H *= k; }
      tgt = { X: tgt.X * k, Z: tgt.Z * k };
      cen = { X: cen.X * k, Z: cen.Z * k };
      E *= k;
      D *= k;
      Ltot = wr * 120;
      hcell = wr * 0.5;
      if (stream) stream = null;
      bottleX = pcx + cen.X;
      buildPlate();
      // Redraw all the honey on the plate
      pile = document.createElement('canvas');
      pile.width = Math.ceil(v.w * v.dpr);
      pile.height = Math.ceil(v.h * v.dpr);
      pg = pile.getContext('2d');
      pg.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      tmp = document.createElement('canvas');
      tmp.width = pile.width;
      tmp.height = pile.height;
      tg = tmp.getContext('2d');
      tg.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      hmap = new Map();
      for (let i = 0; i < committed; i++) raise(pts[i].X, pts[i].Z, pts[i].H);
      drawPile(true);
      if (removeHint) showHint();
    };

    const buildPlate = () => {
      const pad = 30;
      const w = rx * 1.08;
      const c = document.createElement('canvas');
      c.width = Math.ceil((w + pad) * 2 * v.dpr);
      c.height = Math.ceil((w * K + pad) * 2 * v.dpr);
      const g = c.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, (w + pad) * v.dpr, (w * K + pad) * v.dpr);
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = 20 * v.dpr;
      g.shadowOffsetY = 10 * v.dpr;
      g.beginPath();
      g.ellipse(0, 0, w, w * K, 0, 0, TAU);
      g.fillStyle = '#cbc2b2';
      g.fill();
      g.restore();
      const rim = g.createLinearGradient(0, -w * K, 0, w * K);
      rim.addColorStop(0, '#efe9de');
      rim.addColorStop(1, '#b7ac98');
      g.beginPath();
      g.ellipse(0, 0, w, w * K, 0, 0, TAU);
      g.fillStyle = rim;
      g.fill();
      const fl = g.createRadialGradient(-w * 0.2, -w * K * 0.4, 0, 0, 0, w * 0.85);
      fl.addColorStop(0, '#f1ece2');
      fl.addColorStop(1, '#d2c8b6');
      g.beginPath();
      g.ellipse(0, w * K * 0.04, w * 0.8, w * K * 0.78, 0, 0, TAU);
      g.fillStyle = fl;
      g.fill();
      g.strokeStyle = 'rgba(110,92,66,0.25)';
      g.lineWidth = 1.2;
      g.stroke();
      g.beginPath();
      g.ellipse(0, 0, w - 1.5, w * K - 1.5, 0, Math.PI * 1.08, Math.PI * 1.9);
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.lineWidth = 1.4;
      g.stroke();
      plateSpr = { c, w: w + pad, h: w * K + pad };
    };

    const showHint = () => {
      removeHint?.();
      removeHint = api.hint({ x: pcx - rx * 0.3, y: pcy, toX: pcx + rx * 0.3, toY: pcy });
    };

    /* ---------- Height of the honey on the plate ---------- */

    const hkey = (i, j) => i * 10007 + j;
    const heightAt = (X, Z) => {
      const i0 = Math.round(X / hcell);
      const j0 = Math.round(Z / hcell);
      let h = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) h = Math.max(h, hmap.get(hkey(i0 + a, j0 + b)) ?? 0);
      return h;
    };
    function raise(X, Z, H) {
      const i0 = Math.round(X / hcell);
      const j0 = Math.round(Z / hcell);
      const top = H + wr * 0.42;
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const k = hkey(i0 + a, j0 + b);
          if ((hmap.get(k) ?? 0) < top) hmap.set(k, top);
        }
      }
    }

    // Honey on the plate: newly landed segments are drawn in one batch; each batch overlaps a few earlier segments (with a flat-cut start) to cover the seam
    const strokeRope = (g, list, w, c, startCap) => {
      const path = () => {
        g.beginPath();
        list.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      };
      g.lineJoin = 'round';
      g.lineCap = startCap;
      path();
      g.strokeStyle = rgb(c, 0.55);
      g.lineWidth = w + 2.4;
      g.stroke();
      path();
      g.strokeStyle = rgb(c, 0.92);
      g.lineWidth = w;
      g.stroke();
      g.save();
      g.translate(-w * 0.04, -w * 0.12);
      path();
      g.strokeStyle = rgb(c, 1.08, 22);
      g.lineWidth = w * 0.52;
      g.stroke();
      g.translate(-w * 0.1, -w * 0.12);
      path();
      g.strokeStyle = rgb(c, 0.6, 150);
      g.lineWidth = Math.max(1.2, w * 0.13);
      g.stroke();
      g.restore();
    };

    // Each batch is first drawn in full on a scratch canvas (all four layers filled in), then pasted onto the plate along a cut line inside the overlap:
    // pixels on both sides of the cut line are already identical, so the seam does not show.
    const pileBatch = (list, c, cut) => {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const [x, y] of list) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
      const m = wr + 4;
      x0 = Math.max(0, Math.floor(x0 - m));
      y0 = Math.max(0, Math.floor(y0 - m));
      x1 = Math.min(v.w, Math.ceil(x1 + m));
      y1 = Math.min(v.h, Math.ceil(y1 + m));
      if (x1 <= x0 || y1 <= y0) return;
      tg.clearRect(x0, y0, x1 - x0, y1 - y0);
      strokeRope(tg, list, wr, c, 'round');
      pg.save();
      if (cut) {
        const [cx0, cy0, dx, dy] = cut;
        const L = 5000;
        pg.beginPath();
        pg.moveTo(cx0 - dy * L, cy0 + dx * L);
        pg.lineTo(cx0 + dy * L, cy0 - dx * L);
        pg.lineTo(cx0 + dy * L + dx * L, cy0 - dx * L + dy * L);
        pg.lineTo(cx0 - dy * L + dx * L, cy0 + dx * L + dy * L);
        pg.closePath();
        pg.clip();
      }
      const d = v.dpr;
      pg.drawImage(tmp, x0 * d, y0 * d, (x1 - x0) * d, (y1 - y0) * d, x0, y0, x1 - x0, y1 - y0);
      pg.restore();
    };

    const drawPile = (all) => {
      if (all) {
        pg.clearRect(0, 0, v.w, v.h);
        drawn = -1;
      }
      const scr = (i) => toScreen(pts[i].X, pts[i].Z, pts[i].H);
      while (drawn < pts.length - 1) {
        const i0 = drawn + 1;
        const rs = pts[i0].r;
        let end = i0;
        while (end + 1 < pts.length && !pts[end + 1].s && (!all || end - i0 < 8)) end++;
        const from = pts[i0].s ? i0 : Math.max(rs, i0 - 4);
        const list = [];
        for (let i = from; i <= end; i++) list.push(scr(i));
        if (list.length === 1) list.push([list[0][0] + 0.5, list[0][1]]);
        // Put the cut line in the middle of the overlap, perpendicular to the rope
        let cut = null;
        const ci = i0 - 2;
        if (!pts[i0].s && ci > from) {
          const [ax, ay] = scr(ci - 1);
          const [bx, by] = scr(ci + 1);
          const l = Math.hypot(bx - ax, by - ay);
          if (l > 0.01) {
            const [px, py] = scr(ci);
            cut = [px, py, (bx - ax) / l, (by - ay) / l];
          }
        }
        pileBatch(list, pts[end].c, cut);
        drawn = end;
      }
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Squeezing, falling and coiling ---------- */

    const landing = () => {
      // The higher it stacks, the slightly wider the coils get, building a small mound
      const h = heightAt(cen.X, cen.Z);
      const R = wr * (1.45 + Math.min(0.8, h / (wr * 5)));
      return { X: cen.X + Math.cos(phi) * R, Z: cen.Z + Math.sin(phi) * R, R };
    };

    const deposit = (len) => {
      let left = len;
      while (left > 0) {
        const L = landing();
        const step = Math.min(left, wr * 0.3);
        phi += step / L.R;
        left -= step;
        D += step;
        const p = landing();
        // When the pile gets too tall it slides outward (angle of repose), so the pile ends up a dome rather than a tower
        let h = heightAt(p.X, p.Z);
        const ox = (p.X - cen.X) / p.R;
        const oz = (p.Z - cen.Z) / p.R;
        let sd = 0;
        for (let k = 1; k <= 6 && h > wr * 0.8; k++) {
          const hq = heightAt(p.X + ox * wr * 0.8 * k, p.Z + oz * wr * 0.8 * k);
          if (hq > h - wr * 0.45) break;
          sd = wr * 0.8 * k;
          h = hq;
        }
        // The outward slide distance has to change smoothly, or the rope becomes jagged
        slideOff += (sd - slideOff) * 0.22;
        p.X += ox * slideOff;
        p.Z += oz * slideOff;
        h = heightAt(p.X, p.Z);
        const last = pts[pts.length - 1];
        if (newRope || !last || Math.hypot(p.X - last.X, p.Z - last.Z) >= wr * 0.32) {
          let H = Math.min(h, wr * 3.6) + wr * 0.45;
          if (last && !newRope) H = last.H + clamp((H - last.H) * 0.35, -wr * 0.25, wr * 0.2);
          if (newRope) ropeStart = pts.length;
          pts.push({ X: p.X, Z: p.Z, H, c: colAt(D), s: newRope, r: ropeStart });
          // Segments that just landed do not count toward the height yet; otherwise the rope would stack on itself and keep climbing
          while (committed < pts.length - 7) {
            const q = pts[committed++];
            raise(q.X, q.Z, q.H);
          }
          newRope = false;
        }
      }
    };

    const landScreen = () => {
      const L = landing();
      return toScreen(L.X, L.Z, heightAt(L.X, L.Z) + wr * 0.4);
    };

    const startStream = () => {
      const x = bottleX;
      stream = { phase: 'drop', seg: wr * 1.1, nodes: [{ x, y: nozY, px: x, py: nozY - 2 }, { x, y: nozY + 2, px: x, py: nozY }] };
      newRope = true;
    };

    const stepStream = (dt) => {
      const st = stream;
      const n = st.nodes;
      const [lx, ly] = landScreen();
      // Top end: fixed at the nozzle while squeezing
      if (st.phase !== 'tail') {
        n[0].x = bottleX;
        n[0].y = nozY;
        n[0].px = n[0].x;
        n[0].py = n[0].y;
      }
      const g = 2200;
      for (let i = 0; i < n.length; i++) {
        const p = n[i];
        if (i === 0 && st.phase !== 'tail') continue;
        if (i === n.length - 1 && st.phase !== 'drop') continue;
        const vx = (p.x - p.px) * 0.985;
        const vy = (p.y - p.py) * 0.985;
        p.px = p.x;
        p.py = p.y;
        p.x += vx;
        p.y += vy + g * dt * dt;
      }
      if (st.phase === 'drop') {
        // Squeezing adds a link to the top of the chain
        const a = n[0];
        const b = n[1];
        if (Math.hypot(b.x - a.x, b.y - a.y) > st.seg) n.splice(1, 0, { x: a.x, y: a.y + 1, px: a.x, py: a.y });
        const tip = n[n.length - 1];
        if (tip.y >= ly) {
          tip.y = ly;
          tip.x = lx;
          st.phase = 'flow';
          api.sfx.thud({ gain: 0.18, pitch: 1.2 });
        }
      } else {
        const tip = n[n.length - 1];
        tip.x = lx;
        tip.y = ly;
        tip.px = lx;
        tip.py = ly;
      }
      // Length: while flowing, it hangs exactly between the nozzle and the landing point
      let rest = st.seg;
      if (st.phase === 'flow') rest = (Math.hypot(lx - n[0].x, ly - n[0].y) * 1.02) / (n.length - 1);
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < n.length - 1; i++) {
          const p = n[i];
          const q = n[i + 1];
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const d = Math.hypot(dx, dy) || 1e-6;
          const c = (d - rest) / d;
          const pinA = i === 0 && st.phase !== 'tail';
          const pinB = i + 1 === n.length - 1 && st.phase !== 'drop';
          if (pinA && pinB) continue;
          const wa = pinA ? 0 : pinB ? 1 : 0.5;
          const wb = pinB ? 0 : pinA ? 1 : 0.5;
          p.x += dx * c * wa;
          p.y += dy * c * wa;
          q.x -= dx * c * wb;
          q.y -= dy * c * wb;
        }
      }
      if (st.phase === 'tail') {
        // The tail drops and lands on the plate one link at a time, starting from the bottom
        st.eat = (st.eat ?? 0) + dt * wr * 22;
        while (st.eat > rest && n.length > 2) {
          st.eat -= rest;
          n.pop();
          deposit(rest);
        }
        const tip = n[n.length - 1];
        const top = n[0];
        if (n.length <= 2 || top.y >= tip.y - 2) {
          deposit(Math.max(0, E - D));
          stream = null;
          // This strand has fully landed; add all of it to the height
          while (committed < pts.length) {
            const q = pts[committed++];
            raise(q.X, q.Z, q.H);
          }
          api.sfx.thud({ gain: 0.12, pitch: 1.5 });
        }
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (pointerId != null || finished) return;
        removeHint?.();
        removeHint = null;
        pointerId = p.id;
        aim(p);
        if (empty) {
          // An empty bottle still puffs out a little air
          api.sfx.swish({ dur: 0.25, gain: 0.25, from: 1800, to: 700 });
          return;
        }
        holding = true;
        getBank();
        if (!hiss) hiss = api.sfx.hiss({ type: 'lowpass', freq: 420, q: 0.9 });
        api.sfx.crunch({ grains: 3, gain: 0.25, dur: 0.05 });
        api.haptic(8);
        if (!stream || stream.phase === 'tail') {
          if (stream) deposit(Math.max(0, E - D));
          startStream();
        }
      },
      move(p, held) {
        if (!held || p.id !== pointerId) return;
        aim(p);
      },
      up(p) {
        if (p.id !== pointerId) return;
        pointerId = null;
        release();
      },
    });

    function aim(p) {
      const X = p.x - pcx;
      const Z = (p.y - pcy) / K;
      const d = Math.hypot(X, Z);
      const lim = rx * 0.72;
      tgt = d > lim ? { X: (X / d) * lim, Z: (Z / d) * lim } : { X, Z };
    }

    function release() {
      if (!holding) return;
      holding = false;
      if (stream) stream.phase = 'tail';
      api.haptic(5);
    }

    /* ---------- Drawing ---------- */

    const drawBottle = () => {
      const x = bottleX;
      const nb = nozY;
      const capH = bh * 0.32;
      const top = nb - capH - bh;
      const sq = squeeze;
      ctx.save();
      ctx.translate(x, nb);
      ctx.rotate(tilt);
      ctx.translate(-x, -nb);
      // Bottle body (held upside down, nozzle pointing down); the middle dents in while squeezing
      const body = new Path2D();
      const l = x - bw / 2;
      const r = x + bw / 2;
      const y0 = top;
      const y1 = top + bh;
      const pinch = bw * 0.12 * sq;
      body.moveTo(l + bw * 0.12, y0);
      body.lineTo(r - bw * 0.12, y0);
      body.quadraticCurveTo(r, y0, r, y0 + bw * 0.14);
      body.quadraticCurveTo(r - pinch * 2, (y0 + y1) / 2, r, y1 - bw * 0.18);
      body.quadraticCurveTo(r, y1, x + bw * 0.18, y1 + bw * 0.06);
      body.lineTo(x - bw * 0.18, y1 + bw * 0.06);
      body.quadraticCurveTo(l, y1, l, y1 - bw * 0.18);
      body.quadraticCurveTo(l + pinch * 2, (y0 + y1) / 2, l, y0 + bw * 0.14);
      body.quadraticCurveTo(l, y0, l + bw * 0.12, y0);
      // Honey inside (filled up from the nozzle, as high as what is left)
      const left = clamp(1 - E / Ltot, 0, 1);
      ctx.save();
      ctx.clip(body);
      ctx.fillStyle = 'rgba(255,250,240,0.06)';
      ctx.fillRect(l, y0, bw, bh + bw * 0.1);
      if (left > 0.002) {
        const hh = (bh * 0.94) * left + bw * 0.06;
        const fy = y1 + bw * 0.06 - hh;
        const gr = ctx.createLinearGradient(0, y1, 0, fy);
        for (let i = 0; i <= 6; i++) {
          const t = i / 6;
          gr.addColorStop(t, rgb(colAt(E + t * (Ltot - E)), 0.88));
        }
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.moveTo(l - 2, fy + Math.sin(performance.now() / 300) * 1.2);
        ctx.quadraticCurveTo(x, fy - 3, r + 2, fy);
        ctx.lineTo(r + 2, y1 + bw * 0.1);
        ctx.lineTo(l - 2, y1 + bw * 0.1);
        ctx.closePath();
        ctx.fill();
        // Bright edge of the liquid surface
        ctx.beginPath();
        ctx.moveTo(l, fy + 1);
        ctx.quadraticCurveTo(x, fy - 2, r, fy + 1);
        ctx.strokeStyle = 'rgba(255,250,235,0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      // Reflection on the plastic bottle
      const sh = ctx.createLinearGradient(l, 0, r, 0);
      sh.addColorStop(0, 'rgba(255,255,255,0.08)');
      sh.addColorStop(0.18, 'rgba(255,255,255,0.32)');
      sh.addColorStop(0.3, 'rgba(255,255,255,0.04)');
      sh.addColorStop(0.75, 'rgba(255,255,255,0.02)');
      sh.addColorStop(0.9, 'rgba(255,255,255,0.14)');
      sh.addColorStop(1, 'rgba(0,0,0,0.12)');
      ctx.fillStyle = sh;
      ctx.fillRect(l, y0, bw, bh + bw * 0.1);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,248,236,0.5)';
      ctx.lineWidth = 1.4;
      ctx.stroke(body);
      // Bottle bottom (now at the top)
      ctx.beginPath();
      ctx.ellipse(x, y0 + 2, bw * 0.38, bw * 0.06, 0, 0, TAU);
      ctx.strokeStyle = 'rgba(255,248,236,0.25)';
      ctx.stroke();
      // Cap and tip
      const cy0 = y1 + bw * 0.04;
      ctx.beginPath();
      ctx.moveTo(x - bw * 0.28, cy0);
      ctx.lineTo(x + bw * 0.28, cy0);
      ctx.lineTo(x + bw * 0.26, cy0 + capH * 0.38);
      ctx.lineTo(x + bw * 0.07, nb - capH * 0.08);
      ctx.lineTo(x - bw * 0.07, nb - capH * 0.08);
      ctx.lineTo(x - bw * 0.26, cy0 + capH * 0.38);
      ctx.closePath();
      const cg = ctx.createLinearGradient(x - bw * 0.3, 0, x + bw * 0.3, 0);
      cg.addColorStop(0, '#d8cfc0');
      cg.addColorStop(0.35, '#f4eee4');
      cg.addColorStop(1, '#a99f8f');
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - bw * 0.27, cy0 + capH * 0.38);
      ctx.lineTo(x + bw * 0.27, cy0 + capH * 0.38);
      ctx.strokeStyle = 'rgba(90,76,58,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(x, nb - capH * 0.06, bw * 0.075, bw * 0.03, 0, 0, TAU);
      ctx.fillStyle = '#6b5d4a';
      ctx.fill();
      ctx.restore();
    };

    const drawStream = () => {
      const n = stream.nodes;
      if (n.length < 2) return;
      const list = n.map((p) => [p.x, p.y]);
      const c = colAt(D + (E - D) * 0.5);
      strokeRope(ctx, list, wr * 0.86, c, 'round');
    };

    const draw = () => {
      v.clear();
      ctx.drawImage(plateSpr.c, pcx - plateSpr.w, pcy - plateSpr.h, plateSpr.w * 2, plateSpr.h * 2);
      // Shadow under the honey
      if (pts.length) {
        let x0 = Infinity;
        let x1 = -Infinity;
        let z0 = Infinity;
        let z1 = -Infinity;
        for (let i = 0; i < pts.length; i += 3) {
          const p = pts[i];
          x0 = Math.min(x0, p.X);
          x1 = Math.max(x1, p.X);
          z0 = Math.min(z0, p.Z);
          z1 = Math.max(z1, p.Z);
        }
        const [sx, sy] = toScreen((x0 + x1) / 2, (z0 + z1) / 2, 0);
        const r = (x1 - x0) / 2 + wr * 1.6;
        ctx.save();
        ctx.translate(sx + wr * 0.3, sy + wr * 0.4);
        ctx.scale(1, Math.max(K * ((z1 - z0) / 2 + wr * 1.6) / r, 0.2));
        const g = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r);
        g.addColorStop(0, 'rgba(70,50,30,0.3)');
        g.addColorStop(1, 'rgba(70,50,30,0)');
        ctx.fillStyle = g;
        ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      }
      // Honey on the plate (one gentle wobble at the end)
      if (wobT >= 0 && !reducedMotion) {
        const a = 0.045 * Math.sin(wobT * 20) * Math.exp(-wobT * 4.5);
        ctx.save();
        ctx.translate(pcx, pcy);
        ctx.scale(1 + a, 1 - a * 1.3);
        ctx.translate(-pcx, -pcy);
        ctx.drawImage(pile, 0, 0, v.w, v.h);
        ctx.restore();
      } else {
        ctx.drawImage(pile, 0, 0, v.w, v.h);
      }
      if (stream) drawStream();
      drawBottle();
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt) => {
      // The coil center slowly follows the finger; the bottle follows the center and tilts a little while moving
      const ox = cen.X;
      cen.X += (tgt.X - cen.X) * (1 - Math.exp(-dt * 5));
      cen.Z += (tgt.Z - cen.Z) * (1 - Math.exp(-dt * 5));
      const target = pcx + cen.X;
      const vx = (cen.X - ox) / Math.max(dt, 1e-3);
      bottleX += (target - bottleX) * (1 - Math.exp(-dt * 9));
      tilt += (clamp(-vx / 3000, -0.18, 0.18) - tilt) * (1 - Math.exp(-dt * 8));
      squeeze += ((holding ? 1 : 0) - squeeze) * (1 - Math.exp(-dt * (holding ? 12 : 6)));

      const ve = wr * 9; // squeeze speed
      if (holding && !empty) {
        const add = Math.min(ve * dt, Ltot - E);
        E += add;
        if (stream?.phase === 'flow') deposit(add);
        if (E >= Ltot) {
          empty = true;
          release();
          // Squeezed empty: two puffs of air
          api.sfx.swish({ dur: 0.3, gain: 0.3, from: 1500, to: 500 });
          const bk = getBank();
          for (let i = 0; i < 3; i++) play(bk.bubbles[(Math.random() * bk.bubbles.length) | 0], 0.25, rand(0.6, 0.9), 0.08 + i * 0.09);
          api.haptic([10, 40, 10]);
        }
      }
      if (stream) stepStream(dt);
      drawPile(false);

      // Sticky sound + random small bubbles
      const flowing = stream && stream.phase !== 'tail' && holding;
      hiss?.set(flowing ? 0.42 + 0.1 * Math.sin(performance.now() / 170) : 0, 340 + 120 * Math.sin(performance.now() / 410));
      if (flowing) {
        bubbleAcc += dt * 4.5;
        if (bubbleAcc > 1 && Math.random() < 0.3) {
          bubbleAcc = 0;
          const bk = getBank();
          play(bk.bubbles[(Math.random() * bk.bubbles.length) | 0], rand(0.05, 0.16), rand(0.8, 1.3));
        }
      }

      if (empty && !stream && wobT < 0) {
        wobT = 0;
        api.sfx.thud({ gain: 0.3, pitch: 0.8 });
      }
      if (wobT >= 0) {
        wobT += dt;
        if (wobT > 0.45 && !finished) {
          finished = true;
          doneTimer = setTimeout(() => api.done(), 250);
        }
      }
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
