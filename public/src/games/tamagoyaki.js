import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, safeInsets, audioContext, audioOut } from '../kit.js';

// Tamagoyaki: hold to pour egg into the square pan, where it spreads and sets. Swipe forward to roll up the egg sheet. Repeat for three layers.
// A final cut reveals the spiral layers in cross section. There is no failing, only lighter or darker browning.

const TOP = 76;
const TAU = Math.PI * 2;
const GW = 36; // Egg grid
const ASPECT = 1.3; // Pan length / width
const SUB = 4; // Pixels drawn per cell
const LAYERS = 3;
const POUR_T = 1.7; // Roughly how many seconds it takes to pour one layer

const RAW = [244, 156, 28];
const COOK = [251, 214, 104];
const BROWN = [196, 124, 48];

const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// Sizzle: highpassed white noise + random pops; a dull thud from rolling
function makeSound() {
  const ac = audioContext();
  const out = audioOut();
  const n = ac.sampleRate * 2;
  const white = ac.createBuffer(1, n, ac.sampleRate);
  const brown = ac.createBuffer(1, n, ac.sampleRate);
  const wd = white.getChannelData(0);
  const bd = brown.getChannelData(0);
  let last = 0;
  for (let i = 0; i < n; i++) {
    wd[i] = Math.random() * 2 - 1;
    last = (last + 0.02 * wd[i]) / 1.02;
    bd[i] = last * 3.5;
  }
  const now = ac.currentTime;
  const nodes = [];
  const mk = (x) => (nodes.push(x), x);
  const loopSrc = (buf) => {
    const s = mk(ac.createBufferSource());
    s.buffer = buf;
    s.loop = true;
    s.start(now, Math.random());
    return s;
  };
  // Sizzle
  const hp = mk(ac.createBiquadFilter());
  hp.type = 'highpass';
  hp.frequency.value = 2000;
  hp.Q.value = 0.5;
  const pk = mk(ac.createBiquadFilter());
  pk.type = 'peaking';
  pk.frequency.value = 5200;
  pk.gain.value = 5;
  const sg = mk(ac.createGain());
  sg.gain.value = 0;
  loopSrc(white).connect(hp).connect(pk).connect(sg).connect(out);
  // Dull thud from rolling and pushing the roll back
  const lp = mk(ac.createBiquadFilter());
  lp.type = 'lowpass';
  lp.frequency.value = 260;
  lp.Q.value = 0.8;
  const rg = mk(ac.createGain());
  rg.gain.value = 0;
  loopSrc(brown).connect(lp).connect(rg).connect(out);

  let voices = 0;
  const burst = (t, type, f, q, gain, dec) => {
    if (voices > 14) return;
    const s = ac.createBufferSource();
    s.buffer = white;
    const bf = ac.createBiquadFilter();
    bf.type = type;
    bf.frequency.value = f;
    bf.Q.value = q;
    const e = ac.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.linearRampToValueAtTime(gain, t + 0.0015);
    e.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    s.connect(bf).connect(e).connect(out);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dec + 0.02);
    voices++;
    s.onended = () => {
      voices--;
      s.disconnect();
      e.disconnect();
    };
  };
  return {
    sizzle(level) {
      sg.gain.setTargetAtTime(clamp(level, 0, 1) * 0.32, ac.currentTime, 0.08);
    },
    // Oil pops: many quiet, a few loud
    crackle(n) {
      if (ac.state !== 'running') return;
      const t = ac.currentTime;
      for (let i = 0; i < n; i++) {
        const e = Math.min(1, 0.06 * Math.random() ** -0.9);
        burst(t + Math.random() * 0.03, 'bandpass', rand(2500, 8000), 1.6, 0.4 * e, rand(0.003, 0.012));
      }
    },
    rumble(level, hz = 260) {
      const t = ac.currentTime;
      rg.gain.setTargetAtTime(clamp(level, 0, 1) * 0.8, t, 0.05);
      lp.frequency.setTargetAtTime(hz, t, 0.05);
    },
    flop(gain = 1) {
      if (ac.state !== 'running') return;
      const t = ac.currentTime;
      burst(t, 'lowpass', 380, 0.9, 0.6 * gain, 0.09);
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(60, t + 0.1);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(0.35 * gain, t + 0.006);
      e.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      o.connect(e).connect(out);
      o.start(t);
      o.stop(t + 0.15);
      o.onended = () => {
        o.disconnect();
        e.disconnect();
      };
    },
    squish(gain = 1) {
      if (ac.state !== 'running') return;
      burst(ac.currentTime, 'bandpass', 700, 2, 0.4 * gain, 0.07);
    },
    stop() {
      const t = ac.currentTime;
      sg.gain.setTargetAtTime(0, t, 0.03);
      rg.gain.setTargetAtTime(0, t, 0.03);
      setTimeout(() => {
        for (const x of nodes) {
          try { x.stop?.(); } catch {}
          x.disconnect();
        }
      }, 250);
    },
  };
}

export default {
  id: 'tamagoyaki',
  label: 'Tamagoyaki',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="11" width="34" height="26" rx="8"/><path d="M24 24.5a2 2 0 0 1-3-1.5 3.5 3.5 0 0 1 4-4 5.5 5.5 0 0 1 5.5 5.5 7.5 7.5 0 0 1-7.5 7.5 9 9 0 0 1-9-9" opacity=".6"/></svg>`,

  mount(stage, api) {
    const rnd = seeded((Math.random() * 1e9) | 0);
    const bgv = makeCanvas(stage); // Pan or cutting board (static)
    const v = makeCanvas(stage);
    const { ctx } = v;
    const GH = Math.round(GW * ASPECT);
    const NC = GW * GH;
    const E = new Float32Array(NC); // Amount of egg
    const Kc = new Float32Array(NC); // Doneness 0~1
    const GX = new Float32Array(NC);
    const GY = new Float32Array(NC);
    const IW = GW * SUB;
    const IH = GH * SUB;
    const NOISE = new Float32Array(IW * IH); // Browning spots
    {
      const spots = Array.from({ length: 220 }, () => [rnd() * IW, rnd() * IH, 1.5 + rnd() * 4, 0.3 + rnd() * 0.7]);
      for (const [sx, sy, r, a] of spots) {
        for (let y = Math.max(0, Math.floor(sy - r * 2)); y < Math.min(IH, sy + r * 2); y++) {
          for (let x = Math.max(0, Math.floor(sx - r * 2)); x < Math.min(IW, sx + r * 2); x++) {
            NOISE[y * IW + x] += a * Math.exp(-((x - sx) ** 2 + (y - sy) ** 2) / (r * r));
          }
        }
      }
    }
    // Areas near the pan edges cook faster and brown more
    const EDGE = new Float32Array(IW * IH);
    for (let y = 0; y < IH; y++) {
      for (let x = 0; x < IW; x++) {
        const d = Math.min(x, y, IW - 1 - x, IH - 1 - y) / SUB;
        EDGE[y * IW + x] = clamp(1 - d / 2.2, 0, 1) * (0.6 + 0.4 * NOISE[y * IW + x]);
      }
    }
    const V_LAYER = NC * 1.0;

    /* ---------- Layout ---------- */
    let pw = 200;
    let ph = 260;
    let px = 0;
    let py = 0;
    let rim = 10;
    let cell = 6;
    let board = null; // Position during the cutting board stage
    const buf = document.createElement('canvas');
    buf.width = IW;
    buf.height = IH;
    const bctx = buf.getContext('2d');
    const img = bctx.createImageData(IW, IH);
    const px32 = new Uint32Array(img.data.buffer);

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      pw = Math.min(aw * 0.78, (ah * 0.74) / ASPECT, 330);
      ph = pw * ASPECT;
      rim = pw * 0.065;
      cell = pw / GW;
      px = (v.w - pw) / 2;
      py = TOP + rim + Math.max(6, (ah - ph - rim * 2 - pw * 0.45) * 0.5);
      const bw = Math.min(aw * 0.92, 560);
      const bh = Math.min(bw * 0.62, ah * 0.8);
      board = { x: (v.w - bw) / 2, y: TOP + (ah - bh) / 2, w: bw, h: bh };
      drawStatic();
      showHint();
    };

    const drawPan = (g) => {
      // Handle (it can extend off the screen at the bottom)
      const hx = px + pw / 2;
      const hy = py + ph + rim;
      const hw = pw * 0.13;
      const wood = g.createLinearGradient(hx - hw, 0, hx + hw, 0);
      wood.addColorStop(0, '#3a2416');
      wood.addColorStop(0.35, '#8a5a36');
      wood.addColorStop(1, '#2c1a0f');
      g.fillStyle = wood;
      g.beginPath();
      g.roundRect(hx - hw / 2, hy + pw * 0.12, hw, pw * 0.9, hw * 0.4);
      g.fill();
      const br = g.createLinearGradient(hx - hw, 0, hx + hw, 0);
      br.addColorStop(0, '#7a3e22');
      br.addColorStop(0.4, '#e09868');
      br.addColorStop(1, '#5c2c16');
      g.fillStyle = br;
      g.beginPath();
      g.roundRect(hx - hw * 0.32, hy - 2, hw * 0.64, pw * 0.16, 3);
      g.fill();
      // Copper pan rim
      const outer = g.createLinearGradient(px - rim, py - rim, px + pw + rim, py + ph + rim);
      outer.addColorStop(0, '#e6a274');
      outer.addColorStop(0.3, '#b8683e');
      outer.addColorStop(0.65, '#8c4a2a');
      outer.addColorStop(1, '#c87c50');
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.beginPath();
      g.roundRect(px - rim + 4, py - rim + 8, pw + rim * 2, ph + rim * 2, rim * 1.2);
      g.fill();
      g.fillStyle = outer;
      g.beginPath();
      g.roundRect(px - rim, py - rim, pw + rim * 2, ph + rim * 2, rim * 1.2);
      g.fill();
      g.strokeStyle = 'rgba(255,236,210,0.35)';
      g.lineWidth = 1;
      g.stroke();
      // Sloped inner wall
      const wall = g.createLinearGradient(px, py, px + pw, py + ph);
      wall.addColorStop(0, '#3a2c24');
      wall.addColorStop(1, '#6e5444');
      g.fillStyle = wall;
      g.beginPath();
      g.roundRect(px - rim * 0.35, py - rim * 0.35, pw + rim * 0.7, ph + rim * 0.7, rim * 0.7);
      g.fill();
      // Pan bottom: seasoned iron with a slight oil sheen
      const floor = g.createRadialGradient(px + pw * 0.4, py + ph * 0.4, pw * 0.1, px + pw / 2, py + ph / 2, ph * 0.75);
      floor.addColorStop(0, '#3b3632');
      floor.addColorStop(1, '#1c1916');
      g.fillStyle = floor;
      g.beginPath();
      g.roundRect(px, py, pw, ph, rim * 0.4);
      g.fill();
      const sheen = g.createLinearGradient(px, py, px + pw, py + ph);
      sheen.addColorStop(0, 'rgba(255,240,220,0)');
      sheen.addColorStop(0.42, 'rgba(255,240,220,0.06)');
      sheen.addColorStop(0.5, 'rgba(255,240,220,0)');
      g.fillStyle = sheen;
      g.fill();
    };

    const drawBoard = (g) => {
      const b = board;
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.beginPath();
      g.roundRect(b.x + 6, b.y + 10, b.w, b.h, 14);
      g.fill();
      const wood = g.createLinearGradient(b.x, b.y, b.x + b.w, b.y + b.h);
      wood.addColorStop(0, '#d9bf94');
      wood.addColorStop(1, '#b8996c');
      g.fillStyle = wood;
      g.beginPath();
      g.roundRect(b.x, b.y, b.w, b.h, 14);
      g.fill();
      // Wood grain
      g.save();
      g.clip();
      const r2 = seeded(7);
      for (let k = 0; k < 26; k++) {
        const y0 = b.y + r2() * b.h;
        g.strokeStyle = `rgba(120,84,44,${0.05 + r2() * 0.08})`;
        g.lineWidth = 0.8 + r2() * 1.6;
        g.beginPath();
        for (let x = 0; x <= b.w; x += 12) {
          const y = y0 + Math.sin(x * 0.012 + k) * 6 + Math.sin(x * 0.05 + k * 3) * 1.5;
          if (x) g.lineTo(b.x + x, y);
          else g.moveTo(b.x, y);
        }
        g.stroke();
      }
      g.restore();
      g.strokeStyle = 'rgba(255,240,210,0.25)';
      g.lineWidth = 1;
      g.beginPath();
      g.roundRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, 14);
      g.stroke();
    };

    let boardIn = 0;
    const drawStatic = () => {
      bgv.clear();
      const g = bgv.ctx;
      if (boardIn < 1) {
        g.globalAlpha = 1 - boardIn;
        g.save();
        g.translate(0, boardIn * v.h * 0.15);
        drawPan(g);
        g.restore();
      }
      if (boardIn > 0) {
        g.globalAlpha = boardIn;
        drawBoard(g);
      }
      g.globalAlpha = 1;
    };

    /* ---------- State ---------- */
    let phase = 'pour'; // pour → roll → back → … → board → cut → reveal
    let layer = 0;
    let poured = 0;
    let pid = null;
    let ptr = null;
    let lastPtr = null;
    let removeHint = null;
    let hinted = {};
    let sound = null;
    let doneTimer = 0;
    // Egg roll
    let rollVol = 0;
    let rollY = 0; // Center of the egg roll (measured from the top inner edge of the pan, px)
    let rollAng = 0;
    let rollFrom = 0;
    let prog = 0;
    let backT = 0;
    let backFrom = 0;
    let flopAt = 0;
    const layerCook = [];
    let cookSum = 0;
    let cookN = 0;
    // Cutting board and cutting
    let move = 0;
    let knife = null;
    let cutX = 0.5;
    let reveal = 0;
    const steam = [];
    let steamT = 0;
    const bubbles = [];

    const rollD = () => ph * (0.035 + 0.15 * Math.sqrt(rollVol / V_LAYER));

    function showHint() {
      removeHint?.();
      removeHint = null;
      if (hinted[phase]) return;
      if (phase === 'pour') removeHint = api.hint({ x: px + pw / 2, y: py + ph * 0.55 });
      else if (phase === 'roll') {
        const d = rollD();
        removeHint = api.hint({ x: px + pw / 2, y: py + rollY + d * 0.6 + 10, toX: px + pw / 2, toY: py + ph * 0.85 });
      } else if (phase === 'cut') {
        const r = rollRect();
        removeHint = api.hint({ x: r.x + r.w * 0.55, y: r.y - r.h * 0.4, toX: r.x + r.w * 0.55, toY: r.y + r.h * 1.3 });
      }
    }
    const clearHint = () => {
      hinted[phase] = true;
      removeHint?.();
      removeHint = null;
    };

    const toGrid = (p) => ({ gx: clamp((p.x - px) / cell, 0.5, GW - 1.5), gy: clamp((p.y - py) / cell, 0.5, GH - 1.5) });

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (pid !== null) return;
        pid = p.id;
        ptr = { x: p.x, y: p.y };
        lastPtr = { x: p.x, y: p.y };
        sound ??= makeSound();
        if (phase === 'pour' || phase === 'roll' || phase === 'cut') clearHint();
        if (phase === 'pour' && poured === 0) sound.crackle(6);
        if (phase === 'roll') rollFrom = rollY - prog;
        if (phase === 'cut') knife = { x: p.x, y: p.y, x0: p.x, sum: 0, n: 0, len: 0 };
      },
      move(p, held) {
        if (!held || p.id !== pid) return;
        const dx = p.x - lastPtr.x;
        const dy = p.y - lastPtr.y;
        if (phase === 'roll') prog += Math.abs(dy) + Math.abs(dx) * 0.35;
        if (phase === 'cut' && knife) {
          knife.x = p.x;
          knife.y = p.y;
          knife.sum += p.x;
          knife.n++;
          knife.len += Math.hypot(dx, dy);
        }
        ptr = { x: p.x, y: p.y };
        lastPtr = { x: p.x, y: p.y };
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
        ptr = null;
        if (phase === 'cut' && knife) doCut();
      },
    });

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Egg ---------- */
    const pour = (dt) => {
      const { gx, gy } = toGrid(ptr);
      const amt = Math.min((V_LAYER / POUR_T) * dt, V_LAYER - poured);
      if (amt <= 0) return;
      poured += amt;
      const r = 2.3;
      let wsum = 0;
      const i0 = Math.max(0, Math.floor(gx - r * 2));
      const i1 = Math.min(GW - 1, Math.ceil(gx + r * 2));
      const j0 = Math.max(0, Math.floor(gy - r * 2));
      const j1 = Math.min(GH - 1, Math.ceil(gy + r * 2));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) wsum += Math.exp(-((i - gx) ** 2 + (j - gy) ** 2) / (r * r));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * GW + i;
          const w = Math.exp(-((i - gx) ** 2 + (j - gy) ** 2) / (r * r)) / wsum;
          // Newly poured egg dilutes the existing doneness
          const e0 = E[k];
          E[k] += amt * w;
          Kc[k] = (Kc[k] * e0) / E[k];
        }
      }
    };

    // Spreading: thick areas flow faster, and cooked egg stops flowing
    const FX = new Float32Array(NC);
    const flow = (dt) => {
      // Use a fixed number of iterations per second, so the egg spreads the same amount even when frames drop
      const iters = clamp(Math.round(dt * 420), 1, 21);
      for (let it = 0; it < iters; it++) {
        for (let j = 0; j < GH; j++) {
          for (let i = 0; i < GW; i++) {
            const k = j * GW + i;
            const e = E[k];
            if (i < GW - 1) {
              const kk = k + 1;
              const d = e - E[kk];
              const src = d > 0 ? k : kk;
              if (E[src] > 0.05) {
                const fl = (1 - Kc[src]) ** 1.5;
                const f = 0.2 * d * fl * clamp((e + E[kk]) * 0.8, 0.2, 1);
                FX[k] -= f;
                FX[kk] += f;
              }
            }
            if (j < GH - 1) {
              const kk = k + GW;
              const d = e - E[kk];
              const src = d > 0 ? k : kk;
              if (E[src] > 0.05) {
                const fl = (1 - Kc[src]) ** 1.5;
                const f = 0.2 * d * fl * clamp((e + E[kk]) * 0.8, 0.2, 1);
                FX[k] -= f;
                FX[kk] += f;
              }
            }
          }
        }
        for (let k = 0; k < NC; k++) {
          if (FX[k] > 0 && E[k] + FX[k] > 0) Kc[k] = (Kc[k] * E[k]) / (E[k] + FX[k]);
          E[k] = Math.max(0, E[k] + FX[k]);
          FX[k] = 0;
        }
      }
    };

    const cook = (dt) => {
      let wet = 0;
      let any = 0;
      for (let k = 0; k < NC; k++) {
        if (E[k] < 0.03) continue;
        any++;
        Kc[k] = Math.min(1, Kc[k] + dt * 0.34 * (1.25 - 0.5 * Math.min(1, E[k])));
        if (Kc[k] < 0.55) wet++;
      }
      return [wet / NC, any / NC];
    };

    // Rows the center of the roll passes over: the egg sheet gets rolled in
    const consume = (yPx) => {
      const jEnd = Math.min(GH, Math.floor(yPx / cell));
      for (let j = 0; j < jEnd; j++) {
        for (let i = 0; i < GW; i++) {
          const k = j * GW + i;
          if (E[k] > 0) {
            rollVol += E[k];
            cookSum += Kc[k] * E[k];
            cookN += E[k];
            E[k] = 0;
            Kc[k] = 0;
          }
        }
      }
    };

    /* ---------- Egg rendering (per pixel) ---------- */
    const renderEgg = () => {
      for (let j = 0; j < GH; j++) {
        for (let i = 0; i < GW; i++) {
          const k = j * GW + i;
          GX[k] = (E[j * GW + Math.min(GW - 1, i + 1)] - E[j * GW + Math.max(0, i - 1)]) * 0.5;
          GY[k] = (E[Math.min(GH - 1, j + 1) * GW + i] - E[Math.max(0, j - 1) * GW + i]) * 0.5;
        }
      }
      const heat = 0.6 + 0.4 * layer;
      for (let y = 0; y < IH; y++) {
        const fy = clamp((y + 0.5) / SUB - 0.5, 0, GH - 1.001);
        const j0 = fy | 0;
        const ty = fy - j0;
        const row = y * IW;
        for (let x = 0; x < IW; x++) {
          const fx = clamp((x + 0.5) / SUB - 0.5, 0, GW - 1.001);
          const i0 = fx | 0;
          const tx = fx - i0;
          const a = j0 * GW + i0;
          const b = a + 1;
          const c = a + GW;
          const d = c + 1;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          const e = E[a] * w00 + E[b] * w10 + E[c] * w01 + E[d] * w11;
          if (e < 0.05) {
            px32[row + x] = 0;
            continue;
          }
          const kk = Kc[a] * w00 + Kc[b] * w10 + Kc[c] * w01 + Kc[d] * w11;
          const gx = GX[a] * w00 + GX[b] * w10 + GX[c] * w01 + GX[d] * w11;
          const gy = GY[a] * w00 + GY[b] * w10 + GY[c] * w01 + GY[d] * w11;
          const al = Math.min(1, (e - 0.05) / 0.035);
          const nz = NOISE[row + x];
          const br = Math.min(0.7, clamp((kk - 0.75) * 3.5, 0, 1) * clamp((nz - 0.55) * 1.2, 0, 1) * heat * 0.4 + clamp((kk - 0.45) * 2, 0, 1) * EDGE[row + x] * 0.5 * heat);
          const deep = clamp((e - 1) * 0.2, 0, 0.3) * (1 - kk); // Thick raw egg looks deeper and more orange
          let r = RAW[0] + (COOK[0] - RAW[0]) * kk;
          let g = RAW[1] + (COOK[1] - RAW[1]) * kk;
          let bl = RAW[2] + (COOK[2] - RAW[2]) * kk;
          r += (BROWN[0] - r) * br;
          g += (BROWN[1] - g) * br;
          bl += (BROWN[2] - bl) * br;
          // Light from the upper left: the raised side of an edge is bright and the other side dark; raw egg has a wet, glossy highlight
          const slope = -(gx * 0.7 + gy * 0.7);
          const sh = 1 + clamp(slope * 1.6, -0.3, 0.22) + (nz - 0.5) * 0.05 * kk;
          g *= 1 - deep * 0.25;
          bl *= 1 - deep * 0.8;
          const sp = Math.min(60, Math.max(0, slope * 3 - 0.1) ** 2 * 90) * (1 - kk) + (1 - kk) * 10;
          const alpha = al * (0.86 + 0.14 * kk);
          px32[row + x] =
            (((alpha * 255) | 0) << 24) |
            (Math.min(255, bl * sh + sp) << 16) |
            (Math.min(255, g * sh + sp) << 8) |
            Math.min(255, r * sh + sp);
        }
      }
      bctx.putImageData(img, 0, 0);
    };

    /* ---------- Egg roll (cylinder seen from above) ---------- */
    const PAT_H = 256;
    const pat = document.createElement('canvas');
    pat.width = 128;
    pat.height = PAT_H;
    {
      const g = pat.getContext('2d');
      g.fillStyle = rgb(COOK);
      g.fillRect(0, 0, 128, PAT_H);
      const r2 = seeded(11);
      for (let k = 0; k < 90; k++) {
        const x = r2() * 128;
        const y = r2() * PAT_H;
        const rr = 3 + r2() * 14;
        const a = 0.08 + r2() * 0.3;
        for (const dy of [-PAT_H, 0, PAT_H]) {
          const gg = g.createRadialGradient(x, y + dy, 0, x, y + dy, rr);
          gg.addColorStop(0, rgb(BROWN, a));
          gg.addColorStop(1, rgb(BROWN, 0));
          g.fillStyle = gg;
          g.fillRect(x - rr, y + dy - rr, rr * 2, rr * 2);
        }
      }
      // Seam of the egg sheet
      g.fillStyle = rgb(mixc(BROWN, [80, 40, 10], 0.3), 0.45);
      g.fillRect(0, PAT_H * 0.62, 128, 2);
    }
    const rollTex = Array.from({ length: 12 }, (_, k) => ({ a: (k / 12) * TAU + rnd() * 0.4, w: 0.5 + rnd() * 1.5, amp: rnd() * 3, ph: rnd() * TAU, dark: rnd() < 0.3 }));
    const outerTone = () => {
      const c = layerCook.length ? layerCook[layerCook.length - 1] : 0.6;
      return mixc(COOK, BROWN, clamp((c - 0.55) * 0.9, 0.05, 0.45));
    };

    const drawRoll = (x0, x1, yc, d, ang, alpha = 1) => {
      if (d < 2) return;
      const top = yc - d / 2;
      const col = outerTone();
      ctx.globalAlpha = alpha;
      // Shadow
      ctx.fillStyle = 'rgba(20,10,4,0.35)';
      ctx.beginPath();
      ctx.roundRect(x0 + 2, top + d * 0.15, x1 - x0, d * 0.95, d * 0.3);
      ctx.fill();
      const g = ctx.createLinearGradient(0, top, 0, top + d);
      g.addColorStop(0, rgb(mixc(col, [80, 44, 16], 0.35)));
      g.addColorStop(0.25, rgb(mixc(col, [255, 248, 220], 0.12)));
      g.addColorStop(0.55, rgb(col));
      g.addColorStop(1, rgb(mixc(col, [60, 30, 10], 0.45)));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.roundRect(x0, top, x1 - x0, d, Math.min(d * 0.3, 14));
      ctx.fill();
      const shade = ctx.createLinearGradient(0, top, 0, top + d);
      shade.addColorStop(0, 'rgba(60,30,8,0.4)');
      shade.addColorStop(0.3, 'rgba(60,30,8,0)');
      shade.addColorStop(0.7, 'rgba(60,30,8,0)');
      shade.addColorStop(1, 'rgba(60,30,8,0.5)');
      // Browning spots on the surface roll with it: split the visible half into strips and sample the matching angle from the pattern
      ctx.save();
      ctx.clip();
      const strips = 14;
      const brownK = clamp((layerCook[layerCook.length - 1] ?? 0.6) - 0.3, 0.25, 0.75);
      ctx.globalAlpha = alpha * brownK;
      for (let n = 0; n < strips; n++) {
        const a0 = -Math.PI / 2 + (n / strips) * Math.PI;
        const a1 = -Math.PI / 2 + ((n + 1) / strips) * Math.PI;
        const y0 = yc + Math.sin(a0) * d * 0.5;
        const y1 = yc + Math.sin(a1) * d * 0.5;
        let s0 = ((((a0 - ang) / TAU) % 1) + 1) % 1 * PAT_H;
        const sh = ((a1 - a0) / TAU) * PAT_H;
        if (s0 + sh > PAT_H) s0 = PAT_H - sh;
        ctx.drawImage(pat, 0, s0, 128, sh, x0, y0, x1 - x0, y1 - y0 + 0.6);
      }
      ctx.globalAlpha = alpha;
      for (const t of rollTex) {
        const a = t.a + ang;
        const c = Math.cos(a);
        if (c <= 0.05) continue;
        const y = yc + Math.sin(a) * d * 0.5;
        ctx.strokeStyle = t.dark ? rgb(BROWN, 0.18 * c) : rgb([255, 236, 170], 0.1 * c);
        ctx.lineWidth = t.w * c * Math.max(1, d / 50);
        ctx.beginPath();
        for (let x = x0; x <= x1; x += 10) {
          const yy = y + Math.sin(x * 0.05 + t.ph) * t.amp * c;
          if (x === x0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      // Cylinder shading and highlight on top
      ctx.fillStyle = shade;
      ctx.fillRect(x0, top, x1 - x0, d);
      ctx.fillStyle = 'rgba(255,250,230,0.16)';
      ctx.fillRect(x0, top + d * 0.2, x1 - x0, d * 0.08);
      // Cut faces at both ends
      for (const ex of [x0, x1]) {
        const eg = ctx.createLinearGradient(ex === x0 ? ex : ex - d * 0.25, 0, ex === x0 ? ex + d * 0.25 : ex, 0);
        eg.addColorStop(ex === x0 ? 0 : 1, 'rgba(60,30,8,0.3)');
        eg.addColorStop(ex === x0 ? 1 : 0, 'rgba(60,30,8,0)');
        ctx.fillStyle = eg;
        ctx.fillRect(ex === x0 ? ex : ex - d * 0.25, top, d * 0.25, d);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    };

    // Cross section: spiral layers inside a rounded square (the color of each layer depends on its cooking time)
    const drawFace = (cx, cy, w, h, k) => {
      if (w < 1) return;
      const tone = (c) => mixc(COOK, BROWN, clamp((c - 0.5) * 0.8, 0.06, 0.5));
      const cols = layerCook.map(tone);
      const skin = cols[cols.length - 1] ?? BROWN;
      const m = Math.min(w, h);
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 2);
      ctx.fillStyle = 'rgba(30,16,4,0.3)';
      ctx.beginPath();
      ctx.roundRect(cx - w / 2 + 3, cy - h / 2 + 5, w, h, m * 0.3);
      ctx.fill();
      ctx.fillStyle = rgb(mixc(skin, [120, 60, 14], 0.25));
      ctx.beginPath();
      ctx.roundRect(cx - w / 2, cy - h / 2, w, h, m * 0.3);
      ctx.fill();
      ctx.fillStyle = rgb([253, 224, 130]);
      ctx.beginPath();
      ctx.roundRect(cx - w / 2 + m * 0.045, cy - h / 2 + m * 0.045, w - m * 0.09, h - m * 0.09, m * 0.26);
      ctx.fill();
      ctx.clip();
      const turns = 3.2;
      const N = 260;
      const sp = (t) => {
        const a = t * turns * TAU + 0.6;
        const s = 0.06 + 0.92 * t;
        const c = Math.cos(a);
        const si = Math.sin(a);
        const ex = 0.6; // Superellipse: the rounded square shape a square pan produces
        return [cx + (w / 2) * s * Math.sign(c) * Math.abs(c) ** ex, cy + (h / 2) * s * Math.sign(si) * Math.abs(si) ** ex];
      };
      const seg = (from, to, style, lw, dx = 0, dy = 0) => {
        ctx.strokeStyle = style;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let n = Math.floor(from * N); n <= Math.ceil(to * N); n++) {
          const [x, y] = sp(n / N);
          if (n === Math.floor(from * N)) ctx.moveTo(x + dx, y + dy);
          else ctx.lineTo(x + dx, y + dy);
        }
        ctx.stroke();
      };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const L = Math.max(1, cols.length);
      const gap = (m / 2 / turns) * 0.92;
      // Color band for each egg layer
      for (let l = 0; l < L; l++) {
        const c = mixc([253, 226, 132], cols[l] ?? COOK, 0.35 + 0.15 * l);
        seg(l / L, (l + 1) / L, rgb(c), gap * 0.9, -gap * 0.35, -gap * 0.35);
      }
      // The browned face between layers
      for (let l = 0; l < L; l++) {
        seg(l / L, (l + 1) / L, rgb(mixc(cols[l] ?? BROWN, [140, 70, 16], 0.35), 0.9), Math.max(1.6, m * 0.03));
      }
      seg(0, 1, 'rgba(255,248,210,0.45)', Math.max(0.8, m * 0.012), -m * 0.018, -m * 0.018);
      ctx.restore();
      // Wet sheen on the cut face
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 2);
      const gl = ctx.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
      gl.addColorStop(0, 'rgba(255,255,240,0.3)');
      gl.addColorStop(0.35, 'rgba(255,255,240,0)');
      ctx.fillStyle = gl;
      ctx.beginPath();
      ctx.roundRect(cx - w / 2, cy - h / 2, w, h, m * 0.3);
      ctx.fill();
      ctx.restore();
    };

    // Position of the egg roll on the cutting board
    const rollRect = () => {
      const d = rollD();
      const s = Math.min((board.w * 0.78) / pw, (board.h * 0.42) / d, 1.8);
      const w = pw * s;
      const h = d * s;
      return { x: board.x + (board.w - w) / 2, y: board.y + board.h * 0.42 - h / 2, w, h };
    };

    const doCut = () => {
      const k = knife;
      knife = null;
      const r = rollRect();
      const x = k.n ? k.sum / k.n : k.x;
      cutX = clamp((x - r.x) / r.w, 0.3, 0.7);
      phase = 'reveal';
      reveal = 0;
      api.sfx.swish({ dur: 0.16, gain: 0.6, from: 2200, to: 6500 });
      sound?.squish(0.8);
      api.sfx.tick({ pitch: 0.55, gain: 0.5 });
      api.haptic(16);
      doneTimer = setTimeout(() => api.done(), 1000);
    };

    const drawKnife = (x, y, r) => {
      const top = Math.min(y, r.y) - r.h * 0.9;
      const bot = Math.max(y, r.y + r.h * 1.1);
      const w = Math.max(6, r.h * 0.1);
      const bg = ctx.createLinearGradient(x - w, 0, x + w, 0);
      bg.addColorStop(0, '#f4f2ee');
      bg.addColorStop(0.5, '#a9a8a3');
      bg.addColorStop(1, '#6b6b67');
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(x - w / 2 + 5, top + r.h * 0.5 + 6, w, bot - top - r.h * 0.5);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(x - w / 2, top + r.h * 0.5);
      ctx.lineTo(x + w / 2, top + r.h * 0.5);
      ctx.lineTo(x + w / 2, bot - w);
      ctx.lineTo(x - w / 2, bot);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#2b1d14';
      ctx.beginPath();
      ctx.roundRect(x - w * 0.75, top - r.h * 0.4, w * 1.5, r.h * 0.95, w * 0.5);
      ctx.fill();
    };

    const drawBowl = (p, k) => {
      // Bowl rim and egg stream pouring from the upper left
      const bx = p.x - pw * 0.16;
      const by = p.y - pw * 0.24;
      const r = pw * 0.17;
      ctx.globalAlpha = k;
      ctx.strokeStyle = rgb(RAW, 0.95);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(4, pw * 0.028);
      ctx.beginPath();
      ctx.moveTo(bx + r * 0.75, by + r * 0.3);
      ctx.quadraticCurveTo(p.x - 4, by + r * 0.3, p.x, p.y);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,240,200,0.6)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // Ripples where the egg lands
      ctx.strokeStyle = 'rgba(255,220,150,0.5)';
      ctx.lineWidth = 1.5;
      const t = (performance.now() / 500) % 1;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 6 + t * 14, 5 + t * 11, 0, 0, TAU);
      ctx.stroke();
      // Blue-glazed ceramic bowl (seen from above, tilted toward the lower right)
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.arc(bx + 7, by + 11, r, 0, TAU);
      ctx.fill();
      const g = ctx.createRadialGradient(bx - r * 0.35, by - r * 0.4, 0, bx, by, r);
      g.addColorStop(0, '#9db8cc');
      g.addColorStop(0.7, '#4f6f8a');
      g.addColorStop(1, '#344a5e');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#e8e0d0';
      ctx.lineWidth = Math.max(2, r * 0.09);
      ctx.beginPath();
      ctx.arc(bx, by, r * 0.95, 0, TAU);
      ctx.stroke();
      // Inner wall of the bowl
      const ig = ctx.createRadialGradient(bx + r * 0.25, by + r * 0.25, r * 0.1, bx, by, r * 0.86);
      ig.addColorStop(0, '#d9e3ea');
      ig.addColorStop(1, '#7f97ab');
      ctx.fillStyle = ig;
      ctx.beginPath();
      ctx.arc(bx, by, r * 0.86, 0, TAU);
      ctx.fill();
      // Egg gathers in a curve at the bowl rim
      ctx.fillStyle = rgb(RAW);
      ctx.beginPath();
      ctx.ellipse(bx + r * 0.3, by + r * 0.22, r * 0.52, r * 0.44, 0.6, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,248,220,0.5)';
      ctx.beginPath();
      ctx.ellipse(bx + r * 0.12, by + r * 0.02, r * 0.16, r * 0.07, 0.6, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const drawSteam = (dt) => {
      if (reducedMotion) return;
      for (let i = steam.length - 1; i >= 0; i--) {
        const s = steam[i];
        s.t += dt;
        s.x += Math.sin(s.t * 2 + s.ph) * 8 * dt;
        s.y -= 22 * dt;
        const a = Math.sin(Math.min(1, s.t / s.life) * Math.PI) * 0.09;
        if (s.t > s.life) {
          steam.splice(i, 1);
          continue;
        }
        const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * (1 + s.t));
        g.addColorStop(0, `rgba(255,250,240,${a})`);
        g.addColorStop(1, 'rgba(255,250,240,0)');
        ctx.fillStyle = g;
        ctx.fillRect(s.x - s.r * 3, s.y - s.r * 3, s.r * 6, s.r * 6);
      }
    };

    /* ---------- Loop ---------- */
    let pourShow = 0;
    const stopLoop = loop((dt) => {
      let sizzle = 0;
      let wetA = 0;
      let anyA = 0;
      if (phase === 'pour' || phase === 'roll' || phase === 'back') {
        if (phase === 'pour' && ptr) pour(dt);
        flow(dt);
        [wetA, anyA] = cook(dt);
        sizzle = anyA > 0 ? 0.12 + wetA * 1.6 : 0;
        if (wetA > 0.02 && Math.random() < dt * (6 + wetA * 70)) sound?.crackle(1 + ((wetA * 6) | 0));
      }
      pourShow = lerp(pourShow, phase === 'pour' && ptr && poured < V_LAYER ? 1 : 0, 1 - Math.exp(-dt * 20));

      if (phase === 'pour' && poured >= V_LAYER - 1e-3 && pid === null) {
        phase = 'roll';
        prog = 0;
        rollFrom = rollY;
        showHint();
      }
      if (phase === 'roll') {
        const d = rollD();
        const end = ph - d / 2;
        let target = clamp(rollFrom + prog, d / 2, end);
        // On release, finish rolling if the roll is past halfway
        if (pid === null && (target - d / 2) / Math.max(1, end - d / 2) > 0.55) {
          prog += dt * ph * 1.4;
          target = clamp(rollFrom + prog, d / 2, end);
        }
        const ny = lerp(rollY, target, 1 - Math.exp(-dt * 12));
        const vy = (ny - rollY) / dt;
        rollAng += (ny - rollY) / Math.max(4, d / 2);
        rollY = ny;
        consume(rollY);
        sound?.rumble(clamp(Math.abs(vy) / (ph * 1.2), 0, 1), 220 + d);
        if (rollAng - flopAt > Math.PI) {
          flopAt = rollAng;
          sound?.flop(0.6 + Math.min(0.6, d / ph));
          api.haptic(8);
        }
        if (rollY >= end - 0.5) {
          consume(ph + cell);
          layerCook.push(cookN ? cookSum / cookN : 0.6);
          cookSum = cookN = 0;
          layer++;
          sound?.rumble(0);
          sound?.flop(1);
          api.haptic(12);
          if (layer < LAYERS) {
            phase = 'back';
            backT = 0;
            backFrom = rollY;
          } else {
            phase = 'board';
            move = 0;
            sound?.sizzle(0);
          }
        }
      } else if (phase === 'back') {
        // Push the egg roll back to the other end of the pan
        backT = Math.min(1, backT + dt / 0.6);
        const d = rollD();
        const ny = lerp(backFrom, d / 2, ease.inOutSine(backT));
        rollAng += (ny - rollY) / Math.max(4, d / 2);
        sound?.rumble(Math.sin(backT * Math.PI) * 0.5, 200);
        rollY = ny;
        if (backT >= 1) {
          phase = 'pour';
          poured = 0;
          prog = 0;
          flopAt = rollAng;
          sound?.rumble(0);
          showHint();
        }
      } else if (phase === 'board') {
        move = Math.min(1, move + dt / 0.8);
        boardIn = ease.inOutSine(move);
        drawStatic();
        if (move >= 1) {
          phase = 'cut';
          showHint();
        }
      } else if (phase === 'reveal') {
        reveal = Math.min(1, reveal + dt / 0.6);
      }
      sound?.sizzle(sizzle);

      // Small bubbles that rise and pop on the egg sheet
      if (wetA > 0.04 && bubbles.length < 18 && Math.random() < dt * wetA * 30 && !reducedMotion) {
        for (let tries = 0; tries < 6; tries++) {
          const k = (Math.random() * NC) | 0;
          if (E[k] > 0.4 && Kc[k] > 0.15 && Kc[k] < 0.7) {
            const i = k % GW;
            const j = (k - i) / GW;
            if ((j + 0.5) * cell < rollY + rollD() / 2 + 4) continue;
            bubbles.push({ i, j, x: (i + Math.random()) * cell, y: (j + Math.random()) * cell, r: rand(0.25, 0.6) * cell, t: 0, life: rand(0.5, 1.1) });
            break;
          }
        }
      }
      for (let n = bubbles.length - 1; n >= 0; n--) {
        const b = bubbles[n];
        b.t += dt;
        if (E[b.j * GW + b.i] < 0.05) bubbles.splice(n, 1);
        else if (b.t > b.life + 0.15) {
          bubbles.splice(n, 1);
        } else if (b.t > b.life && !b.popped) {
          b.popped = true;
          sound?.crackle(1);
        }
      }

      // Steam
      steamT -= dt;
      if (steamT <= 0 && steam.length < 14 && (anyA > 0.2 || phase === 'reveal')) {
        steamT = rand(0.15, 0.35);
        const area = phase === 'reveal' ? rollRect() : { x: px, y: py, w: pw, h: ph };
        steam.push({ x: area.x + rand(0.15, 0.85) * area.w, y: area.y + rand(0.2, 0.8) * area.h, r: rand(10, 22), t: 0, life: rand(1.2, 2), ph: rand(0, TAU) });
      }

      // Draw
      v.clear();
      if (phase === 'pour' || phase === 'roll' || phase === 'back') {
        renderEgg();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(buf, px, py, pw, ph);
        for (const b of bubbles) {
          const x = px + b.x;
          const y = py + b.y;
          if (b.popped) {
            const k = (b.t - b.life) / 0.15;
            ctx.strokeStyle = `rgba(255,236,180,${0.5 * (1 - k)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y, b.r * (1 + k), 0, TAU);
            ctx.stroke();
            continue;
          }
          const r = b.r * Math.min(1, b.t / 0.25);
          ctx.fillStyle = 'rgba(150,80,10,0.18)';
          ctx.beginPath();
          ctx.arc(x + r * 0.15, y + r * 0.2, r, 0, TAU);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,214,120,0.55)';
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,250,230,0.7)';
          ctx.beginPath();
          ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.28, 0, TAU);
          ctx.fill();
        }
        const d = rollD();
        if (rollVol > 0 || phase === 'roll') {
          // Shadow cast on the egg sheet by the front edge of the roll
          const yb = py + rollY + d / 2;
          const sg = ctx.createLinearGradient(0, yb - 2, 0, yb + d * 0.35);
          sg.addColorStop(0, 'rgba(30,14,4,0.4)');
          sg.addColorStop(1, 'rgba(30,14,4,0)');
          ctx.fillStyle = sg;
          ctx.fillRect(px, yb - 2, pw, d * 0.35);
          drawRoll(px + 1, px + pw - 1, py + rollY, d, rollAng);
        }
        if (pourShow > 0.02 && ptr) {
          const p = { x: clamp(ptr.x, px + 6, px + pw - 6), y: clamp(ptr.y, py + 6, py + ph - 6) };
          drawBowl(p, pourShow);
        }
      } else {
        const d = rollD();
        const r = rollRect();
        if (phase === 'board') {
          // Move from the pan to the center of the board and scale up
          const e = ease.inOutSine(move);
          const x0 = lerp(px + 1, r.x, e);
          const x1 = lerp(px + pw - 1, r.x + r.w, e);
          const yc = lerp(py + rollY, r.y + r.h / 2, e);
          drawRoll(x0, x1, yc, lerp(d, r.h, e), rollAng);
        } else if (phase === 'cut') {
          drawRoll(r.x, r.x + r.w, r.y + r.h / 2, r.h, rollAng);
          if (knife) drawKnife(knife.x, knife.y, r);
        } else {
          // Cut: the left half stays, and the right half stands up to show the cross section
          const e = ease.outCubic(reveal);
          const xc = r.x + r.w * cutX;
          const gap = r.h * 0.12 * e;
          drawRoll(r.x - gap * 0.5, xc - gap * 0.5, r.y + r.h / 2, r.h, rollAng);
          const zoom = 1 + 0.25 * e;
          const faceW = r.h * 0.9 * zoom;
          const rest = (r.x + r.w - xc) * (1 - e);
          const fx = xc + gap * 0.5 + r.h * 0.18 * e;
          const fw = faceW * Math.sin((e * Math.PI) / 2);
          if (rest > 1) drawRoll(fx + fw, fx + fw + rest, r.y + r.h / 2, r.h, rollAng);
          drawFace(fx + fw / 2, r.y + r.h / 2, fw, r.h * zoom, e);
        }
      }
      drawSteam(dt);
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      sound?.stop();
      bgv.destroy();
      v.destroy();
    };
  },
};
