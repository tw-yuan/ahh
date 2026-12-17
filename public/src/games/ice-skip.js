import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, seeded, audioContext, audioOut } from '../kit.js';

// Stones on ice: a thin frozen lake at night. Tap anywhere and a stone lands there, then skips and slides across the ice.
// Each landing makes a dispersive "pew" and sends a ring of light across the ice. Done after ten stones, or once the light traces cover the lake.

const TOP = 76;
const TAU = Math.PI * 2;
const STONES = 10;
const COVER = 0.8;
const MAX_VOICES = 12;

// Noise and reverb, shared within this game
let noiseBuf = null;
const getNoise = (ac) => {
  if (noiseBuf?.sampleRate === ac.sampleRate) return noiseBuf;
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
};
function impulse(ac, sec) {
  const n = Math.round(ac.sampleRate * sec);
  const buf = ac.createBuffer(2, n, ac.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3.2;
  }
  return buf;
}

export default {
  id: 'ice-skip',
  label: 'Stones on ice',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="34" cy="13" rx="5" ry="3.5"/><path d="M8 40c3-7 7-11 12-13" opacity=".4" stroke-dasharray="1 5"/><circle cx="24" cy="25" r="5" opacity=".75"/><circle cx="24" cy="25" r="10" opacity=".45"/><circle cx="24" cy="25" r="15" opacity=".2"/></svg>`,

  mount(stage, api) {
    const bottomPad = 18 + safeInsets().bottom;
    const seed = (Math.random() * 2 ** 31) | 0;
    const bg = makeCanvas(stage); // Ice surface (static)
    const trace = document.createElement('canvas'); // Accumulated light traces
    trace.style.position = 'absolute';
    trace.style.inset = '0';
    trace.style.width = '100%';
    trace.style.height = '100%';
    trace.style.pointerEvents = 'none';
    stage.append(trace);
    const v = makeCanvas(stage); // Stones and rings; receives pointer input
    const { ctx } = v;
    const tctx = trace.getContext('2d');
    const glow = document.createElement('canvas'); // Cracks and bubbles, shown where a ring lights them up
    const gctx = glow.getContext('2d');

    /* ---------- Lake shape ---------- */
    let lx = 0;
    let ly = 0;
    let la = 1;
    let lb = 1;
    let lakeP = null;
    let unit = 1; // Base length, scaled to the screen size
    const rng0 = seeded(seed);
    const p1 = rng0() * TAU;
    const p2 = rng0() * TAU;
    const EXP = 3;
    const wob = (t) => 1 + 0.035 * Math.sin(3 * t + p1) + 0.02 * Math.sin(7 * t + p2);
    const inLake = (x, y, k = 1) => {
      const dx = (x - lx) / la;
      const dy = (y - ly) / lb;
      const rho = (Math.abs(dx) ** EXP + Math.abs(dy) ** EXP) ** (1 / EXP);
      return rho <= wob(Math.atan2(dy, dx)) * k;
    };
    const lakeEdge = (t) => {
      const c = Math.cos(t);
      const s = Math.sin(t);
      const rho = (Math.abs(c) ** EXP + Math.abs(s) ** EXP) ** (1 / EXP);
      const k = wob(t) / rho;
      return [lx + la * c * k, ly + lb * s * k];
    };

    // Coverage grid
    const CGX = 16;
    const CGY = 22;
    let covered = new Uint8Array(CGX * CGY);
    let cellIn = new Uint8Array(CGX * CGY);
    let lakeCells = 1;
    let coverCount = 0;
    const cellXY = (i, j) => [lx - la + ((i + 0.5) / CGX) * la * 2, ly - lb + ((j + 0.5) / CGY) * lb * 2];

    /* ---------- Ice drawing ---------- */
    const drawIce = () => {
      const g = bg.ctx;
      const W = bg.w;
      const H = bg.h;
      const rng = seeded(seed ^ 0x9e3779b9);
      // Snow on the shore
      const snow = g.createLinearGradient(0, 0, 0, H);
      snow.addColorStop(0, '#202326');
      snow.addColorStop(1, '#2b2e30');
      g.fillStyle = snow;
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < (W * H) / 260; i++) {
        g.fillStyle = `rgba(226,232,236,${0.03 + rng() * 0.07})`;
        g.fillRect(rng() * W, rng() * H, 1 + rng() * 1.5, 1 + rng() * 1.5);
      }
      // Snowbanks along the shoreline, fading outward
      g.save();
      for (const [k, a] of [[0.09, 0.025], [0.06, 0.03], [0.035, 0.04], [0.016, 0.07]]) {
        g.lineWidth = unit * k;
        g.strokeStyle = `rgba(218,226,230,${a})`;
        g.stroke(lakeP);
      }
      g.restore();

      g.save();
      g.clip(lakeP);
      // Base ice color: dark blue-gray, clearer in the middle
      const base = g.createRadialGradient(lx, ly - lb * 0.1, 0, lx, ly, Math.max(la, lb) * 1.15);
      base.addColorStop(0, '#1a2a2e');
      base.addColorStop(0.6, '#152126');
      base.addColorStop(1, '#10181b');
      g.fillStyle = base;
      g.fillRect(lx - la * 1.2, ly - lb * 1.2, la * 2.4, lb * 2.4);
      // Light and dark patches: clear ice is darker, frosted ice is brighter
      for (let i = 0; i < 26; i++) {
        const x = lx + (rng() * 2 - 1) * la;
        const y = ly + (rng() * 2 - 1) * lb;
        const r = unit * (0.15 + rng() * 0.45);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        const light = rng() < 0.45;
        gr.addColorStop(0, light ? 'rgba(170,196,200,0.05)' : 'rgba(4,10,12,0.22)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      }
      // Moonlight reflection
      const mx = lx - la * 0.35;
      const my = ly - lb * 0.45;
      g.save();
      g.translate(mx, my);
      g.scale(1, 1.9);
      const moon = g.createRadialGradient(0, 0, 0, 0, 0, unit * 0.32);
      moon.addColorStop(0, 'rgba(236,232,214,0.16)');
      moon.addColorStop(0.3, 'rgba(236,232,214,0.06)');
      moon.addColorStop(1, 'rgba(236,232,214,0)');
      g.fillStyle = moon;
      g.fillRect(-unit * 0.4, -unit * 0.4, unit * 0.8, unit * 0.8);
      g.restore();
      g.restore();

      // Lit layer: cracks, bubbles and starlight, visible only when a ring passes
      glow.width = Math.ceil(W);
      glow.height = Math.ceil(H);
      gctx.clearRect(0, 0, glow.width, glow.height);

      const both = (fn) => {
        g.save();
        g.clip(lakeP);
        fn(g, false);
        g.restore();
        gctx.save();
        gctx.clip(lakeP);
        fn(gctx, true);
        gctx.restore();
      };

      // Star reflections
      const stars = Array.from({ length: Math.round((la * lb) / 900) }, () => ({ x: lx + (rng() * 2 - 1) * la, y: ly + (rng() * 2 - 1) * lb, r: 0.4 + rng() ** 3 * 1.3, a: 0.15 + rng() * 0.5 }));
      both((c, lit) => {
        for (const s of stars) {
          c.fillStyle = lit ? `rgba(255,248,230,${Math.min(1, s.a * 1.8)})` : `rgba(240,238,226,${s.a})`;
          c.beginPath();
          c.arc(s.x, s.y, s.r * (lit ? 1.3 : 1), 0, TAU);
          c.fill();
        }
      });

      // Cracks: random-walk polylines that branch
      const cracks = [];
      const walk = (x, y, a, len, w, depth) => {
        const pts = [[x, y]];
        const seg = unit * 0.035;
        for (let s = 0; s < len / seg; s++) {
          a += (rng() - 0.5) * 0.7;
          x += Math.cos(a) * seg * (0.6 + rng() * 0.8);
          y += Math.sin(a) * seg * (0.6 + rng() * 0.8);
          pts.push([x, y]);
          if (depth < 2 && rng() < 0.09) walk(x, y, a + (rng() < 0.5 ? 1 : -1) * (0.5 + rng() * 0.8), len * (0.25 + rng() * 0.35), w * 0.6, depth + 1);
        }
        cracks.push({ pts, w });
      };
      const nc = 7 + Math.round(rng() * 4);
      for (let i = 0; i < nc; i++) {
        walk(lx + (rng() * 2 - 1) * la * 0.9, ly + (rng() * 2 - 1) * lb * 0.9, rng() * TAU, unit * (0.4 + rng() * 0.9), 0.6 + rng() * 0.9, 0);
      }
      both((c, lit) => {
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (const k of cracks) {
          c.beginPath();
          k.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
          if (!lit) {
            c.strokeStyle = 'rgba(0,0,0,0.35)';
            c.lineWidth = k.w + 1.2;
            c.stroke();
            c.strokeStyle = 'rgba(214,232,236,0.2)';
            c.lineWidth = k.w;
          } else {
            c.strokeStyle = 'rgba(232,246,248,0.95)';
            c.lineWidth = k.w * 1.4;
          }
          c.stroke();
        }
      });

      // Bubbles in the ice: stacked strings of flat ovals
      const clusters = Array.from({ length: 9 + Math.round(rng() * 5) }, () => {
        const x = lx + (rng() * 2 - 1) * la * 0.85;
        const y = ly + (rng() * 2 - 1) * lb * 0.85;
        const n = 3 + Math.round(rng() * 6);
        const a = rng() * TAU;
        return Array.from({ length: n }, (_, k) => {
          const d = k * unit * (0.012 + rng() * 0.012);
          return { x: x + Math.cos(a) * d + (rng() - 0.5) * 3, y: y + Math.sin(a) * d + (rng() - 0.5) * 3, r: unit * (0.008 + rng() * 0.02) * (1 - k / (n + 2)) };
        });
      });
      both((c, lit) => {
        for (const cl of clusters) {
          for (const b of cl) {
            c.beginPath();
            c.ellipse(b.x, b.y, b.r, b.r * 0.82, 0, 0, TAU);
            c.fillStyle = lit ? 'rgba(236,248,250,0.5)' : 'rgba(210,230,234,0.07)';
            c.fill();
            c.lineWidth = 1;
            c.strokeStyle = lit ? 'rgba(250,255,255,0.9)' : 'rgba(220,236,240,0.26)';
            c.stroke();
            if (!lit) {
              c.fillStyle = 'rgba(255,255,255,0.4)';
              c.beginPath();
              c.arc(b.x - b.r * 0.35, b.y - b.r * 0.3, Math.max(0.6, b.r * 0.22), 0, TAU);
              c.fill();
            }
          }
        }
      });

      // A ring of frost along the inner edge, then a vignette on top
      g.save();
      g.clip(lakeP);
      for (const [k, a] of [[0.12, 0.02], [0.07, 0.025], [0.035, 0.03]]) {
        g.lineWidth = unit * k;
        g.strokeStyle = `rgba(200,216,220,${a})`;
        g.stroke(lakeP);
      }
      g.restore();
      const vig = g.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.35, W / 2, H * 0.45, Math.max(W, H) * 0.8);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.35)');
      g.fillStyle = vig;
      g.fillRect(0, 0, W, H);
    };

    /* ---------- Sound ---------- */
    let snd = null;
    const initSound = () => {
      if (snd) return;
      const ac = audioContext();
      const out = audioOut();
      const bus = ac.createGain();
      bus.gain.value = 0.9;
      const verb = ac.createConvolver();
      verb.buffer = impulse(ac, 1.8);
      const wet = ac.createGain();
      wet.gain.value = 0.32;
      bus.connect(out);
      bus.connect(verb).connect(wet).connect(out);
      snd = { ac, bus, verb, wet, live: 0, slide: api.sfx.hiss({ type: 'bandpass', freq: 2400, q: 1.3 }) };
    };
    const voice = (node, end) => {
      snd.live++;
      node.onended = () => { snd.live--; };
      node.stop(end);
    };
    // Dispersive "pew" of the ice: high frequencies arrive first and glide down exponentially; the farther from the center, the longer the glide
    const pew = (d01, gain) => {
      if (!snd || snd.ac.state !== 'running' || snd.live > MAX_VOICES) return;
      const { ac, bus } = snd;
      const t = ac.currentTime + 0.004;
      const dur = (0.15 + 0.25 * d01) * lerp(0.7, 1, gain);
      const f0 = rand(5200, 7000);
      const f1 = rand(560, 700);
      const chirp = (at, amp, ff0, ff1) => {
        const o = ac.createOscillator();
        o.frequency.setValueAtTime(ff0, at);
        o.frequency.exponentialRampToValueAtTime(ff1, at + dur);
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.linearRampToValueAtTime(amp, at + 0.004);
        g.gain.setValueAtTime(amp, at + dur * 0.25);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur * 1.1);
        o.connect(g).connect(bus);
        o.start(at);
        voice(o, at + dur * 1.1 + 0.02);
      };
      chirp(t, 0.22 * gain, f0, f1);
      chirp(t + 0.055, 0.07 * gain, f0 * 0.93, f1 * 0.9); // Second echo inside the ice sheet
      // Band-pass noise follows the same curve, giving the sound a gritty, icy texture
      const n = ac.createBufferSource();
      n.buffer = getNoise(ac);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 9;
      bp.frequency.setValueAtTime(f0 * 0.9, t);
      bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.5 * gain, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      n.connect(bp).connect(g).connect(bus);
      n.start(t, Math.random() * 1.5);
      voice(n, t + dur + 0.02);
      // Click of the stone hitting the ice
      const c = ac.createBufferSource();
      c.buffer = getNoise(ac);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1600;
      const cg = ac.createGain();
      cg.gain.setValueAtTime(0.35 * gain, t);
      cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
      c.connect(lp).connect(cg).connect(bus);
      c.start(t, Math.random() * 1.5);
      voice(c, t + 0.03);
    };

    /* ---------- Layout ---------- */
    const stones = [];
    const chips = [];
    let removeHint = null;
    let touched = false;
    const layout = () => {
      const old = { lx, ly, la, lb, unit };
      const m = clamp(Math.min(v.w, v.h) * 0.045, 12, 36);
      const y0 = TOP * 0.62;
      const y1 = v.h - bottomPad - m * 0.4;
      lx = v.w / 2;
      ly = (y0 + y1) / 2;
      la = v.w / 2 - m;
      lb = (y1 - y0) / 2;
      unit = Math.min(la, lb) * 2;
      // On rotation, move the stones along with the lake
      for (const st of stones) {
        const u = (st.x - old.lx) / old.la;
        const w = (st.y - old.ly) / old.lb;
        st.x = lx + u * la;
        st.y = ly + w * lb;
        st.r *= unit / old.unit;
        if (st.state === 'fly' || st.state === 'hop') {
          for (const k of ['f', 't']) {
            st[k + 'x'] = lx + ((st[k + 'x'] - old.lx) / old.la) * la;
            st[k + 'y'] = ly + ((st[k + 'y'] - old.ly) / old.lb) * lb;
          }
        }
      }
      chips.length = 0;
      lakeP = new Path2D();
      for (let i = 0; i <= 160; i++) {
        const [x, y] = lakeEdge((i / 160) * TAU);
        if (i) lakeP.lineTo(x, y); else lakeP.moveTo(x, y);
      }
      lakeP.closePath();
      trace.width = Math.ceil(v.w);
      trace.height = Math.ceil(v.h);
      drawIce();
      // Layout changed: redraw the light traces from the recorded rings
      tctx.clearRect(0, 0, trace.width, trace.height);
      for (const r of marks) stamp(r);
      lakeCells = 0;
      coverCount = 0;
      cellIn = new Uint8Array(CGX * CGY);
      covered = new Uint8Array(CGX * CGY);
      for (let j = 0; j < CGY; j++) for (let i = 0; i < CGX; i++) {
        const [x, y] = cellXY(i, j);
        if (inLake(x, y, 0.97)) { cellIn[j * CGX + i] = 1; lakeCells++; }
      }
      for (const r of marks) cover(r);
      if (!touched) {
        removeHint?.();
        removeHint = api.hint({ x: lx, y: ly - lb * 0.2 });
      }
    };

    /* ---------- Light traces ---------- */
    const marks = []; // Stored in lake-relative coordinates so they can be redrawn on rotation
    const ripples = [];
    const toAbs = (r) => ({ x: lx + r.u * la, y: ly + r.w * lb, R: r.k * unit });
    const stamp = (r) => {
      const { x, y, R } = toAbs(r);
      tctx.save();
      tctx.beginPath();
      tctx.arc(x, y, R, 0, TAU);
      tctx.clip();
      tctx.globalAlpha = 0.22 * r.e;
      tctx.drawImage(glow, 0, 0, trace.width, trace.height);
      const gr = tctx.createRadialGradient(x, y, R * 0.2, x, y, R);
      gr.addColorStop(0, 'rgba(200,226,230,0)');
      gr.addColorStop(0.85, `rgba(200,226,230,${0.05 * r.e})`);
      gr.addColorStop(1, 'rgba(200,226,230,0)');
      tctx.globalAlpha = 1;
      tctx.fillStyle = gr;
      tctx.fillRect(x - R, y - R, R * 2, R * 2);
      tctx.restore();
      tctx.save();
      tctx.clip(lakeP);
      tctx.strokeStyle = `rgba(214,236,240,${0.1 * r.e})`;
      tctx.lineWidth = 1;
      for (const k of [1, 0.8, 0.62]) {
        tctx.beginPath();
        tctx.arc(x, y, R * k, 0, TAU);
        tctx.stroke();
      }
      tctx.restore();
    };
    const cover = (r) => {
      const { x, y, R } = toAbs(r);
      const R2 = (R * 0.92) ** 2;
      for (let j = 0; j < CGY; j++) for (let i = 0; i < CGX; i++) {
        const id = j * CGX + i;
        if (!cellIn[id] || covered[id]) continue;
        const [cx, cy] = cellXY(i, j);
        if ((cx - x) ** 2 + (cy - y) ** 2 <= R2) {
          covered[id] = 1;
          coverCount++;
        }
      }
    };

    const addRipple = (x, y, e) => {
      const r = { u: (x - lx) / la, w: (y - ly) / lb, k: lerp(0.1, 0.3, e), e };
      ripples.push({ ...r, t: 0, dur: lerp(1.1, 1.9, e), stamped: false });
      marks.push(r);
      cover(r);
    };

    /* ---------- Stones ---------- */
    let landedFirst = 0;
    let finished = false;
    let doneTimer = 0;
    const TINTS = [[92, 90, 86], [110, 100, 88], [74, 78, 80], [120, 112, 102], [84, 76, 70]];

    const makeStone = (tx, ty) => {
      const ox = lx + rand(-la * 0.12, la * 0.12);
      const oy = v.h + 40;
      const dist = Math.hypot(tx - ox, ty - oy);
      const ux = (tx - ox) / dist;
      const uy = (ty - oy) / dist;
      const sides = 9;
      const s = {
        x: ox, y: oy, z: 0,
        fx: ox, fy: oy, tx, ty, ux, uy,
        t: 0, T: clamp(dist / 1100, 0.32, 0.6), H: clamp(dist * 0.13, 30, 120),
        state: 'fly', hops: 2 + (Math.random() < 0.55 ? 1 : 0) + (dist > unit * 0.7 ? 1 : 0), hop: 0,
        hopLen: clamp(dist * 0.32, unit * 0.09, unit * 0.28),
        vx: 0, vy: 0, rot: rand(0, TAU), spin: rand(-8, 8),
        r: unit * rand(0.02, 0.025),
        shape: Array.from({ length: sides }, () => rand(0.86, 1.08)),
        tint: TINTS[(Math.random() * TINTS.length) | 0],
        snow: false,
      };
      stones.push(s);
      if (stones.length > 26) {
        const i = stones.findIndex((o) => o.state === 'rest');
        if (i >= 0) stones.splice(i, 1);
      }
      return s;
    };

    const landHop = (s, first) => {
      const e = first ? 1 : Math.max(0.25, 0.72 ** s.hop);
      if (!inLake(s.x, s.y)) {
        snowStop(s);
        return false;
      }
      const d01 = clamp(Math.hypot((s.x - lx) / la, (s.y - ly) / lb), 0, 1);
      pew(d01, first ? 1 : 0.4 + 0.5 * e);
      addRipple(s.x, s.y, e);
      api.haptic(first ? 9 : 5);
      for (let i = 0; i < (first ? 10 : 5); i++) {
        const a = rand(0, TAU);
        const sp = rand(40, 160) * (unit / 400);
        chips.push({ x: s.x, y: s.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0, life: rand(0.25, 0.5) });
      }
      if (first) {
        s.counted = true;
        landedFirst++;
        checkDone();
      }
      return true;
    };

    const snowStop = (s) => {
      s.state = 'rest';
      s.snow = true;
      s.z = 0;
      api.sfx.thud({ pitch: 1.6, gain: 0.25 });
      api.sfx.swish({ dur: 0.18, gain: 0.35, from: 1800, to: 700 });
      for (let i = 0; i < 12; i++) {
        const a = rand(0, TAU);
        const sp = rand(20, 90) * (unit / 400);
        chips.push({ x: s.x, y: s.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 10, t: 0, life: rand(0.4, 0.8), snow: true });
      }
      if (!s.counted) {
        s.counted = true;
        landedFirst++;
        checkDone();
      }
    };

    const startHop = (s) => {
      s.state = 'hop';
      s.hop++;
      s.fx = s.x;
      s.fy = s.y;
      const L = s.hopLen * 0.55 ** (s.hop - 1);
      s.tx = s.x + s.ux * L;
      s.ty = s.y + s.uy * L;
      s.t = 0;
      s.T = 0.12 + L / (unit * 1.4);
      s.H = L * 0.25;
    };

    const checkDone = () => {
      if (finished) return;
      if (landedFirst >= STONES || coverCount >= lakeCells * COVER) {
        finished = true;
        doneTimer = setTimeout(() => {
          api.done();
          if (!reducedMotion) trace.animate([{ opacity: 1 }, { opacity: 1, filter: 'brightness(2.2)' }, { opacity: 1 }], { duration: 1100, easing: 'ease-out' });
        }, 650);
      }
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        touched = true;
        removeHint?.();
        removeHint = null;
        initSound();
        makeStone(p.x, p.y).counted = false;
        api.sfx.swish({ dur: 0.2, gain: 0.22, from: 500, to: 1400 });
      },
    });

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Drawing ---------- */
    const drawStone = (s) => {
      const lift = s.z;
      const sc = 1 + lift / (unit * 0.5);
      const r = s.r * sc;
      // Shadow
      ctx.globalAlpha = s.snow ? 0.25 : 0.45 / (1 + lift / 40);
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.ellipse(s.x + r * 0.25 + lift * 0.15, s.y + r * 0.35 + lift * 0.3, s.r * 1.05, s.r * 0.8, 0, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
      const x = s.x;
      const y = s.y - lift;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(s.rot);
      ctx.beginPath();
      const n = s.shape.length;
      for (let i = 0; i <= n; i++) {
        const k = i % n;
        const a = (k / n) * TAU;
        const px = Math.cos(a) * r * s.shape[k];
        const py = Math.sin(a) * r * s.shape[k] * 0.82;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      }
      ctx.closePath();
      ctx.rotate(-s.rot);
      const [cr, cg, cb] = s.tint;
      const body = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r * 1.1);
      body.addColorStop(0, `rgb(${cr + 60},${cg + 60},${cb + 58})`);
      body.addColorStop(0.55, `rgb(${cr},${cg},${cb})`);
      body.addColorStop(1, `rgb(${cr * 0.45 | 0},${cg * 0.45 | 0},${cb * 0.45 | 0})`);
      ctx.fillStyle = body;
      ctx.fill();
      if (s.snow) {
        ctx.fillStyle = 'rgba(220,226,230,0.45)';
        ctx.beginPath();
        ctx.ellipse(r * 0.2, r * 0.5, r * 1.2, r * 0.5, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawRipple = (rp) => {
      const { x, y, R } = toAbs(rp);
      const q = rp.t / rp.dur;
      ctx.save();
      ctx.clip(lakeP);
      // Dispersion: the leading high-frequency ring is fast and faint; the rings behind it are slower
      const rings = [[1, 0.35, 1], [0.84, 1, 2.2], [0.68, 0.6, 1.6], [0.52, 0.3, 1.2]];
      for (const [k, a, wdt] of rings) {
        const rr = R * k * ease.outCubic(Math.min(1, q * (1.15 - k * 0.15)));
        const al = a * (1 - q) ** 1.6 * rp.e;
        if (al < 0.01 || rr < 1) continue;
        // Where a ring passes, cracks and bubbles light up together
        if (k === 0.84) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(x, y, rr + 4, 0, TAU);
          ctx.arc(x, y, Math.max(0, rr - unit * 0.05), 0, TAU, true);
          ctx.clip();
          ctx.globalAlpha = al * 0.85;
          ctx.drawImage(glow, 0, 0, v.w, v.h);
          ctx.restore();
          const gw = ctx.createRadialGradient(x, y, Math.max(0, rr - unit * 0.06), x, y, rr + 2);
          gw.addColorStop(0, 'rgba(190,222,228,0)');
          gw.addColorStop(1, `rgba(190,222,228,${al * 0.16})`);
          ctx.fillStyle = gw;
          ctx.beginPath();
          ctx.arc(x, y, rr + 2, 0, TAU);
          ctx.fill();
        }
        ctx.strokeStyle = `rgba(222,240,244,${al})`;
        ctx.lineWidth = wdt;
        ctx.beginPath();
        ctx.arc(x, y, rr, 0, TAU);
        ctx.stroke();
      }
      // Small glow at the landing spot
      if (q < 0.35) {
        const a = (1 - q / 0.35) * rp.e;
        const gr = ctx.createRadialGradient(x, y, 0, x, y, unit * 0.06);
        gr.addColorStop(0, `rgba(240,250,252,${0.5 * a})`);
        gr.addColorStop(1, 'rgba(240,250,252,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(x - unit * 0.06, y - unit * 0.06, unit * 0.12, unit * 0.12);
      }
      ctx.restore();
    };

    // A few twinkling star reflections
    const twinkles = Array.from({ length: 7 }, () => ({ u: rand(-0.85, 0.85), w: rand(-0.85, 0.85), p: rand(0, TAU), s: rand(0.6, 1.4) }));
    let time = 0;

    const stopLoop = loop((dt) => {
      time += dt;
      let slideSpeed = 0;
      for (const s of stones) {
        if (s.state === 'fly' || s.state === 'hop') {
          s.t += dt;
          const q = Math.min(1, s.t / s.T);
          s.x = lerp(s.fx, s.tx, q);
          s.y = lerp(s.fy, s.ty, q);
          s.z = 4 * s.H * q * (1 - q);
          s.rot += s.spin * dt;
          if (q >= 1) {
            s.z = 0;
            const first = s.state === 'fly';
            if (!landHop(s, first)) continue;
            if (s.hop < s.hops) startHop(s);
            else {
              // After the last hop, slide on the ice
              s.state = 'slide';
              const sp = (s.hopLen * 0.55 ** s.hop) * 2.6;
              s.vx = s.ux * sp;
              s.vy = s.uy * sp;
            }
          }
        } else if (s.state === 'slide') {
          const sp = Math.hypot(s.vx, s.vy);
          const dec = unit * 0.5 * dt;
          if (sp <= dec) {
            s.state = 'rest';
            s.vx = s.vy = 0;
            continue;
          }
          s.vx *= (sp - dec) / sp;
          s.vy *= (sp - dec) / sp;
          const nx = s.x + s.vx * dt;
          const ny = s.y + s.vy * dt;
          s.rot += s.spin * dt * 0.3;
          slideSpeed += sp;
          if (!inLake(nx, ny)) {
            s.x = nx;
            s.y = ny;
            snowStop(s);
            continue;
          }
          s.x = nx;
          s.y = ny;
          // Hit a resting stone: transfer the velocity to it
          for (const o of stones) {
            if (o === s || o.state !== 'rest' || o.snow) continue;
            const dx = o.x - s.x;
            const dy = o.y - s.y;
            const d = Math.hypot(dx, dy);
            if (d < s.r + o.r && d > 0) {
              const nxv = dx / d;
              const nyv = dy / d;
              const vn = s.vx * nxv + s.vy * nyv;
              if (vn <= 0) continue;
              o.vx = nxv * vn * 0.9;
              o.vy = nyv * vn * 0.9;
              o.state = 'slide';
              o.ux = nxv;
              o.uy = nyv;
              s.vx -= nxv * vn;
              s.vy -= nyv * vn;
              api.sfx.click({ pitch: 0.5, gain: 0.7 });
              api.sfx.tick({ pitch: 1.4, gain: 0.3 });
              api.haptic(6);
            }
          }
        }
      }
      if (snd) snd.slide.set(clamp(slideSpeed / (unit * 0.8), 0, 1) * 0.35, 1900 + clamp(slideSpeed / unit, 0, 1) * 1200);

      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.t += dt;
        if (!r.stamped && r.t > r.dur * 0.45) {
          r.stamped = true;
          stamp(r);
        }
        if (r.t >= r.dur) ripples.splice(i, 1);
      }

      v.clear();
      // Twinkling starlight
      for (const tw of twinkles) {
        const x = lx + tw.u * la;
        const y = ly + tw.w * lb;
        if (!inLake(x, y)) continue;
        const a = reducedMotion ? 0.35 : 0.15 + 0.55 * Math.max(0, Math.sin(time * tw.s + tw.p)) ** 3;
        const s = unit * 0.016 * (0.6 + a);
        const gr = ctx.createRadialGradient(x, y, 0, x, y, s);
        gr.addColorStop(0, `rgba(255,250,236,${a})`);
        gr.addColorStop(0.25, `rgba(255,250,236,${a * 0.3})`);
        gr.addColorStop(1, 'rgba(255,250,236,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(x - s, y - s, s * 2, s * 2);
      }
      for (const r of ripples) drawRipple(r);
      // Ice chips and snow dust
      for (let i = chips.length - 1; i >= 0; i--) {
        const c = chips[i];
        c.t += dt;
        if (c.t >= c.life) { chips.splice(i, 1); continue; }
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.vx *= Math.exp(-dt * 4);
        c.vy *= Math.exp(-dt * 4);
        ctx.fillStyle = c.snow ? `rgba(226,232,236,${0.6 * (1 - c.t / c.life)})` : `rgba(236,248,250,${0.8 * (1 - c.t / c.life)})`;
        ctx.fillRect(c.x - 0.8, c.y - 0.8, c.snow ? 2.2 : 1.6, c.snow ? 2.2 : 1.6);
      }
      // Draw resting stones first and airborne ones last
      for (const s of stones) if (s.z === 0) drawStone(s);
      for (const s of stones) if (s.z > 0) drawStone(s);
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      if (snd) {
        snd.slide.stop();
        const s = snd;
        setTimeout(() => { s.bus.disconnect(); s.wet.disconnect(); s.verb.disconnect(); }, 900);
      }
      bg.destroy();
      v.destroy();
      trace.remove();
    };
  },
};
