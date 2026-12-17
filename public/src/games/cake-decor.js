import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, seeded, safeInsets, audioContext, audioOut } from '../kit.js';

// Cake frosting and piping: first drag to spin the turntable while the scraper smooths the bumpy frosting; then press and hold to pipe a ring of rosettes.

const TOP = 76;
const TAU = Math.PI * 2;
const K = 0.34; // Slight top-down view
const NI = 160; // Samples around the circumference
const NJ = 24; // Samples up the side
const PHI_S = 1.12; // Scraper angle in world space (front right)
const PHI_P = 0.32; // Piping tip angle in world space
const HC = 0.7; // Cake height / radius
const DOT_R = 0.84; // Radius ratio where the rosettes sit
const GROW = 0.5; // Seconds to pipe one full rosette
const TURN = 0.24; // Seconds to turn to the next slot

const PALETTES = [
  { cream: [242, 231, 210], pipe: [230, 164, 160], crumb: [214, 166, 102] },
  { cream: [236, 190, 184], pipe: [247, 239, 224], crumb: [216, 170, 108] },
  { cream: [194, 206, 164], pipe: [245, 238, 220], crumb: [212, 164, 100] },
  { cream: [116, 76, 58], pipe: [238, 222, 196], crumb: [86, 54, 40] },
  { cream: [204, 186, 212], pipe: [247, 239, 226], crumb: [214, 168, 106] },
];

const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// Wet, sticky squelch for piping
function makeSquelch() {
  const ac = audioContext();
  const out = audioOut();
  const buf = ac.createBuffer(1, ac.sampleRate >> 2, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  let voices = 0;
  return (gain = 1, hi = 900, lo = 260, dur = 0.1) => {
    if (ac.state !== 'running' || voices > 8) return;
    const t = ac.currentTime;
    const s = ac.createBufferSource();
    s.buffer = buf;
    const f = ac.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 5;
    f.frequency.setValueAtTime(hi * rand(0.85, 1.15), t);
    f.frequency.exponentialRampToValueAtTime(lo * rand(0.85, 1.15), t + dur * 0.8);
    const e = ac.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.linearRampToValueAtTime(0.55 * gain, t + 0.01);
    e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(e).connect(out);
    s.start(t, Math.random() * 0.15);
    s.stop(t + dur + 0.02);
    voices++;
    s.onended = () => {
      voices--;
      s.disconnect();
      e.disconnect();
    };
  };
}

export default {
  id: 'cake-decor',
  label: 'Cake decorating',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="24" cy="20" rx="15" ry="5"/><path d="M9 20v13c0 3 7 5 15 5s15-2 15-5V20"/><path d="M5 41c4 2 10 3 19 3s15-1 19-3" opacity=".45"/><path d="M13 15.5c0-3 2-4.5 2-4.5s2 1.5 2 4.5M22 14.5c0-3 2-4.5 2-4.5s2 1.5 2 4.5M31 15.5c0-3 2-4.5 2-4.5s2 1.5 2 4.5" opacity=".7"/></svg>`,

  mount(stage, api) {
    const rnd = seeded((Math.random() * 1e9) | 0);
    const pal = PALETTES[Math.floor(rnd() * PALETTES.length)];
    const bgv = makeCanvas(stage); // Turntable base (static)
    const v = makeCanvas(stage);
    const { ctx } = v;

    /* ---------- Height of the side frosting (-1~1) ---------- */
    const hF = new Float32Array(NI * NJ);
    for (let n = 0; n < 80; n++) {
      const ci = rnd() * NI;
      const cj = rnd() * NJ;
      const si = 2 + rnd() * 7;
      const sj = 1.5 + rnd() * 4;
      const a = (rnd() < 0.72 ? 1 : -1) * (0.35 + rnd() * 0.7);
      for (let i = 0; i < NI; i++) {
        let di = Math.abs(i - ci);
        di = Math.min(di, NI - di);
        if (di > si * 3) continue;
        for (let j = 0; j < NJ; j++) {
          const dj = j - cj;
          hF[i * NJ + j] += a * Math.exp(-(di * di) / (si * si) - (dj * dj) / (sj * sj));
        }
      }
    }
    // Marks from a spatula pulled sideways
    for (let n = 0; n < 14; n++) {
      const cj = rnd() * NJ;
      const ci = rnd() * NI;
      const len = 10 + rnd() * 30;
      const a = (rnd() - 0.5) * 0.8;
      for (let k = -len; k <= len; k++) {
        const i = ((Math.round(ci + k) % NI) + NI) % NI;
        for (let j = 0; j < NJ; j++) {
          const dj = j - cj;
          hF[i * NJ + j] += a * Math.exp(-dj * dj * 1.5) * (1 - Math.abs(k / len));
        }
      }
    }
    let mean = 0;
    for (let k = 0; k < hF.length; k++) mean += hF[k];
    mean /= hF.length;
    for (let k = 0; k < hF.length; k++) hF[k] = clamp(hF[k] - mean, -1.4, 1.4);
    const rms = () => {
      let s = 0;
      for (let k = 0; k < hF.length; k++) s += hF[k] * hF[k];
      return Math.sqrt(s / hF.length);
    };
    const RMS0 = rms();
    let smooth = 0; // Smoothing progress 0→1
    const crown = new Float32Array(NI); // Frosting scraped up onto the top edge

    // Spatula marks on the top (cake coordinates, rotate with the cake)
    const swirls = Array.from({ length: 5 }, () => ({ p0: rnd() * TAU, r0: 0.15 + rnd() * 0.25, r1: 0.55 + rnd() * 0.35, turn: 0.8 + rnd() * 1.2, a: 0.05 + rnd() * 0.06 }));
    const plateDots = Array.from({ length: 10 }, (_, k) => (k / 10) * TAU + rnd() * 0.2);

    /* ---------- Layout ---------- */
    let R = 100;
    let cx = 0;
    let topY = 0;
    let botY = 0;
    let amp = 4;
    let cs = 1;
    let BW = 1;
    let BH = 1;
    let bx = 0;
    let by = 0;
    const buf = document.createElement('canvas');
    const bctx = buf.getContext('2d');
    let img = null;
    let px32 = null;

    const layout = () => {
      const ins = safeInsets();
      const bottom = 16 + ins.bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      R = Math.min(aw * 0.36, ah * 0.3, 200);
      amp = R * 0.038;
      const above = R * 0.95; // Piping bag position
      const total = above + R * K + R * HC + R * 1.3 * K + R * 0.62;
      topY = TOP + Math.max(0, ah - total) * 0.5 + above + R * K;
      botY = topY + R * HC;
      cx = v.w / 2;
      const wpx = 2 * (R + amp) + 6;
      const hpx = R * HC + 2 * R * K + amp + 6;
      cs = Math.max(1, Math.sqrt((wpx * hpx) / 52000));
      BW = Math.ceil(wpx / cs);
      BH = Math.ceil(hpx / cs);
      bx = cx - (BW * cs) / 2;
      by = topY - 2;
      buf.width = BW;
      buf.height = BH;
      img = bctx.createImageData(BW, BH);
      px32 = new Uint32Array(img.data.buffer);
      drawStand();
      showHint();
    };

    const drawStand = () => {
      const g = bgv.ctx;
      bgv.clear();
      const Rp = R * 1.3;
      const py = botY + R * 0.06;
      const colTop = py + Rp * K * 0.6;
      const baseY = py + R * 0.56;
      // Shadow on the ground
      const sh = g.createRadialGradient(cx, baseY + R * 0.06, 0, cx, baseY + R * 0.06, R * 1.1);
      sh.addColorStop(0, 'rgba(0,0,0,0.5)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sh;
      g.beginPath();
      g.ellipse(cx, baseY + R * 0.06, R * 1.1, R * 1.1 * K, 0, 0, TAU);
      g.fill();
      // Base plate
      const bg = g.createLinearGradient(cx - R * 0.7, 0, cx + R * 0.7, 0);
      bg.addColorStop(0, '#55514b');
      bg.addColorStop(0.35, '#a9a39a');
      bg.addColorStop(1, '#45413b');
      g.fillStyle = bg;
      g.beginPath();
      g.ellipse(cx, baseY, R * 0.62, R * 0.62 * K, 0, 0, Math.PI);
      g.lineTo(cx - R * 0.62, baseY - R * 0.05);
      g.ellipse(cx, baseY - R * 0.05, R * 0.62, R * 0.62 * K, 0, Math.PI, 0, true);
      g.closePath();
      g.fill();
      g.fillStyle = '#8a857d';
      g.beginPath();
      g.ellipse(cx, baseY - R * 0.05, R * 0.62, R * 0.62 * K, 0, 0, TAU);
      g.fill();
      // Column
      const cg = g.createLinearGradient(cx - R * 0.12, 0, cx + R * 0.12, 0);
      cg.addColorStop(0, '#4a4640');
      cg.addColorStop(0.35, '#cfc9be');
      cg.addColorStop(1, '#3b3833');
      g.fillStyle = cg;
      g.fillRect(cx - R * 0.11, colTop, R * 0.22, baseY - R * 0.05 - colTop);
    };

    /* ---------- State ---------- */
    let theta = 0;
    let omega = 0;
    let phase = 1; // 1 smoothing, 2 piping, 3 done
    let trans = 0; // Transition progress from 1 to 2
    let touched1 = false;
    let touched2 = false;
    let removeHint = null;
    let pid = null;
    let last = null;
    let dragV = 0;
    let spinDir = 0;
    let scrape = null;
    let squeeze = null;
    let squelch = null;
    let squelchT = 0;
    let doneTimer = 0;
    let finT = 0;
    let excess = 0;
    let press = 0;
    // Piping
    const N = Math.min((v.w - 32) * 0.36, (v.h - TOP - 16) * 0.3) < 110 ? 12 : 14;
    const dots = Array.from({ length: N }, () => ({ psi: 0, size: 0, done: false, twist: rand(0, TAU), lean: rand(-0.15, 0.15) }));
    let slot = 0;
    let theta0 = 0;
    let turnT = 1;
    let turnFrom = 0;
    let turnTo = 0;
    let piping = false;
    let bagIn = 0;

    function showHint() {
      removeHint?.();
      removeHint = null;
      if (phase === 1 && !touched1) {
        const y = topY + R * HC * 0.55 + R * K;
        removeHint = api.hint({ x: cx - R * 0.55, y, toX: cx + R * 0.45, toY: y });
      } else if (phase === 2 && !touched2 && bagIn > 0.9) {
        const p = dotPos(PHI_P);
        removeHint = api.hint({ x: p.x + R * 0.12, y: p.y - R * 0.45 });
      }
    }

    const dotPos = (phi) => ({ x: cx + Math.sin(phi) * R * DOT_R, y: topY + Math.cos(phi) * R * DOT_R * K });

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (pid !== null) return;
        pid = p.id;
        last = { x: p.x, y: p.y };
        squelch ??= makeSquelch();
        if (phase === 1) {
          touched1 = true;
          removeHint?.();
          removeHint = null;
          scrape ??= api.sfx.hiss({ type: 'bandpass', freq: 700, q: 1.3 });
          press = 1;
        } else if (phase === 2) {
          touched2 = true;
          removeHint?.();
          removeHint = null;
          squeeze ??= api.sfx.hiss({ type: 'lowpass', freq: 520, q: 0.9 });
          piping = true;
          squelch(0.7, 700, 200, 0.12);
        }
      },
      move(p, held) {
        if (!held || p.id !== pid) return;
        if (phase === 1 && last) {
          const dx = p.x - last.x;
          const dy = p.y - last.y;
          // The turntable spins only one way (the direction of the first drag), so dragging back and forth still keeps scraping forward
          if (!spinDir && Math.abs(dx) > 2) spinDir = Math.sign(dx);
          const d = Math.hypot(dx, dy * 0.7) * (spinDir || 1);
          dragV += d / (R * 1.05);
        }
        last = { x: p.x, y: p.y };
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
        last = null;
        press = 0;
        if (piping) {
          piping = false;
          const d = dots[slot];
          if (d && d.size > 0 && !d.done) {
            d.size = Math.max(d.size, 0.4);
            d.done = true;
            api.sfx.pop({ pitch: 0.42, gain: 0.25 });
          }
        }
      },
    });

    layout();
    const offResize = v.onResize(layout);

    /* ---------- Smoothing ---------- */
    const scrapeCells = (th0, th1) => {
      // Range of angles, in cake coordinates, that the scraper sweeps
      let a0 = PHI_S - th0;
      let a1 = PHI_S - th1;
      if (a1 < a0) [a0, a1] = [a1, a0];
      if (a1 - a0 > TAU) a1 = a0 + TAU;
      const i0 = Math.floor((a0 / TAU) * NI);
      const i1 = Math.floor((a1 / TAU) * NI);
      let rough = 0;
      for (let ii = i0; ii <= i1; ii++) {
        const i = ((ii % NI) + NI) % NI;
        const o = i * NJ;
        let cr = 0;
        for (let j = 0; j < NJ; j++) {
          const v0 = hF[o + j];
          rough += Math.abs(v0);
          const nv = v0 * 0.42;
          if (v0 > nv) cr += v0 - nv;
          hF[o + j] = nv;
        }
        // The scraper is straight, so it also smooths the frosting vertically
        for (let j = 1; j < NJ - 1; j++) hF[o + j] = hF[o + j] * 0.6 + (hF[o + j - 1] + hF[o + j + 1]) * 0.2;
        excess += cr * 0.02;
        crown[i] = Math.min(1, crown[i] + 0.25 + cr * 0.02);
      }
      return rough / Math.max(1, (i1 - i0 + 1) * NJ);
    };

    /* ---------- Side rendering (per pixel) ---------- */
    const lxa = -0.45;
    const lya = -0.5;
    const lza = 0.74;
    const lnn = Math.hypot(lxa, lya, lza);
    const lx = lxa / lnn;
    const ly = lya / lnn;
    const lz = lza / lnn;
    const hn = Math.hypot(lx, ly, lz + 1);
    const hx = lx / hn;
    const hy = ly / hn;
    const hz = (lz + 1) / hn;
    const colI = new Float32Array(1024);
    const colS = new Float32Array(1024);
    const colZ = new Float32Array(1024);
    const colT = new Float32Array(1024);
    const GA = new Float32Array(NI * NJ); // Slope around the circumference
    const GB = new Float32Array(NI * NJ); // Slope along the height

    const renderSide = (glint) => {
      px32.fill(0);
      const cr0 = pal.cream;
      const cb0 = pal.crumb;
      const Hc = R * HC;
      const gA = (amp / R) * (NI / TAU) * 1.8; // Slope factor around the circumference
      const gB = (amp / Hc) * (NJ - 1) * 1.8;
      // Compute the slope of each cell first, then interpolate, so the shading doesn't look blocky
      for (let i = 0; i < NI; i++) {
        const ip = ((i + 1) % NI) * NJ;
        const im = ((i + NI - 1) % NI) * NJ;
        const o = i * NJ;
        for (let j = 0; j < NJ; j++) {
          GA[o + j] = (hF[ip + j] - hF[im + j]) * 0.5 * gA;
          GB[o + j] = (hF[o + Math.min(NJ - 1, j + 1)] - hF[o + Math.max(0, j - 1)]) * 0.5 * gB;
        }
      }
      for (let c = 0; c < BW; c++) {
        const x = bx + (c + 0.5) * cs - cx;
        const s = clamp(x / R, -1, 1);
        const phi = Math.asin(s);
        let fi = (((phi - theta) / TAU) * NI) % NI;
        if (fi < 0) fi += NI;
        colI[c] = fi;
        colS[c] = s;
        colZ[c] = Math.sqrt(1 - s * s);
        colT[c] = topY + K * Math.sqrt(Math.max(0, R * R - x * x));
      }
      for (let py = 0; py < BH; py++) {
        const Y = by + (py + 0.5) * cs;
        const row = py * BW;
        for (let c = 0; c < BW; c++) {
          const yt = colT[c];
          const zf = (Y - yt) / Hc;
          if (zf < -0.02 || zf > 1.02) continue;
          const fi = colI[c];
          const i0 = fi | 0;
          const ti = fi - i0;
          const i1 = i0 + 1 === NI ? 0 : i0 + 1;
          const fj = clamp(zf, 0, 1) * (NJ - 1);
          const j0 = Math.min(NJ - 2, fj | 0);
          const tj = fj - j0;
          const a0 = i0 * NJ + j0;
          const a1 = i1 * NJ + j0;
          const h00 = hF[a0];
          const h01 = hF[a0 + 1];
          const h10 = hF[a1];
          const h11 = hF[a1 + 1];
          const hv = (h00 + (h10 - h00) * ti) * (1 - tj) + (h01 + (h11 - h01) * ti) * tj;
          const x = bx + (c + 0.5) * cs - cx;
          const ax = Math.abs(x);
          let cov = (R + hv * amp - ax) / cs + 0.5;
          if (cov <= 0) continue;
          cov = Math.min(1, cov, (zf * Hc) / cs + 0.5, ((1 - zf) * Hc) / cs + 0.5);
          if (cov <= 0) continue;
          // Normal: cylinder + frosting bumps
          const dA = (GA[a0] + (GA[a1] - GA[a0]) * ti) * (1 - tj) + (GA[a0 + 1] + (GA[a1 + 1] - GA[a0 + 1]) * ti) * tj;
          const dB = (GB[a0] + (GB[a1] - GB[a0]) * ti) * (1 - tj) + (GB[a0 + 1] + (GB[a1 + 1] - GB[a0 + 1]) * ti) * tj;
          const s = colS[c];
          const cz = colZ[c];
          let nx = s - dA * cz;
          let ny = -dB * 0.6;
          let nz = cz + dA * s;
          const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
          nx *= inv;
          ny *= inv;
          nz *= inv;
          const ndl = nx * lx + ny * ly + nz * lz;
          const dif = clamp((ndl + 0.35) / 1.35, 0, 1);
          const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
          const n2 = ndh * ndh;
          const n4 = n2 * n2;
          const n16 = n4 * n4 * n4 * n4;
          // Sponge shows through where the frosting dips
          let crumb = hv < -0.62 ? Math.min(1, (-0.62 - hv) * 4) : 0;
          // Air holes in the sponge
          const spk = crumb > 0 ? ((((((c >> 1) * 73856093) ^ ((py >> 1) * 19349663)) >>> 0) % 997) / 997) : 0.5;
          if (crumb > 0) crumb *= 0.75 + 0.25 * spk;
          const lit = (0.38 + 0.6 * dif) * (0.7 + 0.3 * Math.sqrt(cz)) * (0.92 + 0.08 * zf) * (crumb > 0 ? 0.9 + 0.14 * spk : 1);
          const sp = (n16 * (0.06 + 0.16 * smooth) + n4 * 0.03) * 255 * (1 - crumb) + glint;
          // Shadows in the frosting lean warm, so they don't turn gray like metal
          const lr = lit ** 0.85;
          const lb = lit ** 1.2;
          const r = (cr0[0] + (cb0[0] - cr0[0]) * crumb) * lr + sp;
          const g = (cr0[1] + (cb0[1] - cr0[1]) * crumb) * lit + sp;
          const b = (cr0[2] + (cb0[2] - cr0[2]) * crumb) * lb + sp;
          px32[row + c] = (((cov * 255) | 0) << 24) | (Math.min(255, b) << 16) | (Math.min(255, g) << 8) | Math.min(255, r);
        }
      }
      bctx.putImageData(img, 0, 0);
    };

    /* ---------- Vector parts ---------- */
    const drawPlate = () => {
      const Rp = R * 1.3;
      const py = botY + R * 0.06;
      const t = R * 0.05;
      // Turntable side + top
      const sg = ctx.createLinearGradient(cx - Rp, 0, cx + Rp, 0);
      sg.addColorStop(0, '#5a5650');
      sg.addColorStop(0.32, '#d8d2c8');
      sg.addColorStop(0.6, '#9b958b');
      sg.addColorStop(1, '#4a4640');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(cx, py, Rp, Rp * K, 0, 0, Math.PI);
      ctx.lineTo(cx - Rp, py - t);
      ctx.ellipse(cx, py - t, Rp, Rp * K, 0, Math.PI, 0, true);
      ctx.closePath();
      ctx.fill();
      const tg = ctx.createLinearGradient(cx - Rp, py - Rp * K, cx + Rp, py + Rp * K);
      tg.addColorStop(0, '#e9e4db');
      tg.addColorStop(1, '#a7a196');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.ellipse(cx, py - t, Rp, Rp * K, 0, 0, TAU);
      ctx.fill();
      // Small dots on the turntable edge rotate with it
      for (const a0 of plateDots) {
        const a = a0 + theta;
        const x = cx + Math.sin(a) * Rp * 0.93;
        const y = py - t + Math.cos(a) * Rp * 0.93 * K;
        ctx.fillStyle = 'rgba(70,64,56,0.35)';
        ctx.beginPath();
        ctx.ellipse(x, y, R * 0.022 * (0.4 + 0.6 * Math.abs(Math.cos(a))), R * 0.012, 0, 0, TAU);
        ctx.fill();
      }
      // Cake board
      const Rb = R * 1.07;
      const bgc = ctx.createLinearGradient(cx - Rb, 0, cx + Rb, 0);
      bgc.addColorStop(0, '#8d7448');
      bgc.addColorStop(0.35, '#e8d3a0');
      bgc.addColorStop(1, '#7a6238');
      ctx.fillStyle = bgc;
      ctx.beginPath();
      ctx.ellipse(cx, botY + R * 0.012, Rb, Rb * K, 0, 0, TAU);
      ctx.fill();
      // Cake shadow on the board
      const shg = ctx.createRadialGradient(cx + R * 0.05, botY, R * 0.85, cx + R * 0.05, botY, R * 1.07);
      shg.addColorStop(0, 'rgba(30,20,10,0.4)');
      shg.addColorStop(1, 'rgba(30,20,10,0)');
      ctx.fillStyle = shg;
      ctx.beginPath();
      ctx.ellipse(cx, botY + R * 0.012, Rb, Rb * K, 0, 0, TAU);
      ctx.fill();
    };

    const drawTopFace = () => {
      const tg = ctx.createLinearGradient(cx - R, topY - R * K, cx + R, topY + R * K);
      tg.addColorStop(0, rgb(mixc(pal.cream, [255, 252, 246], 0.22)));
      tg.addColorStop(1, rgb(mixc(pal.cream, [40, 30, 20], 0.1)));
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.ellipse(cx, topY, R, R * K, 0, 0, TAU);
      ctx.fill();
      // Spatula marks on the top
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, topY, R * 0.98, R * K * 0.96, 0, 0, TAU);
      ctx.clip();
      ctx.lineCap = 'round';
      for (const w of swirls) {
        ctx.beginPath();
        for (let k = 0; k <= 24; k++) {
          const t = k / 24;
          const rr = R * lerp(w.r0, w.r1, t);
          const a = w.p0 + w.turn * t + theta;
          const x = cx + Math.sin(a) * rr;
          const y = topY + Math.cos(a) * rr * K;
          if (k) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
        ctx.strokeStyle = `rgba(255,252,244,${w.a * (pal.cream[0] < 150 ? 0.7 : 1.6)})`;
        ctx.lineWidth = R * 0.035;
        ctx.stroke();
        ctx.strokeStyle = `rgba(60,40,20,${w.a * 0.5})`;
        ctx.lineWidth = R * 0.012;
        ctx.stroke();
      }
      ctx.restore();
      // Ring of frosting scraped up onto the top edge (draw the back half first; the front half overlaps the side)
      const lip = (front) => {
        ctx.lineCap = 'round';
        const col = rgb(mixc(pal.cream, [255, 252, 246], 0.2));
        ctx.strokeStyle = col;
        for (let k = 0; k < 72; k++) {
          const a0 = (k / 72) * TAU;
          const a1 = ((k + 1) / 72) * TAU;
          const c = Math.cos((a0 + a1) / 2);
          if (front !== c >= 0) continue;
          const i = Math.floor(((((a0 - theta) / TAU) * NI) % NI + NI) % NI);
          const hgt = crown[i] * R * 0.03 * (0.6 + 0.4 * smooth);
          if (hgt < 0.6) continue;
          ctx.globalAlpha = Math.min(1, crown[i]) * (0.75 + 0.25 * c);
          ctx.lineWidth = hgt;
          ctx.beginPath();
          ctx.moveTo(cx + Math.sin(a0) * R * 0.99, topY + Math.cos(a0) * R * K * 0.99 - hgt * 0.35);
          ctx.lineTo(cx + Math.sin(a1) * R * 0.99, topY + Math.cos(a1) * R * K * 0.99 - hgt * 0.35);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      };
      lip(false);
      lip(true);
    };

    // Scraper: a stainless steel blade with its inner edge against the side of the cake
    const drawScraper = (out) => {
      const x0 = cx + Math.sin(PHI_S) * (R + amp * 0.2) + out;
      const yT = topY + Math.cos(PHI_S) * R * K - R * 0.16;
      const yB = botY + Math.cos(PHI_S) * R * K - R * 0.02;
      const w = R * 0.62;
      const dx = w * 0.82;
      const dy = w * 0.26;
      const lean = press * R * 0.015;
      ctx.globalAlpha = clamp(1 - out / (R * 0.8), 0, 1);
      // Shadow
      ctx.fillStyle = 'rgba(10,8,6,0.22)';
      ctx.beginPath();
      ctx.moveTo(x0 + 4, yT + 6);
      ctx.lineTo(x0 + dx + 8, yT + dy + 8);
      ctx.lineTo(x0 + dx + 8, yB + dy + 6);
      ctx.lineTo(x0 + 4, yB + 4);
      ctx.fill();
      const g = ctx.createLinearGradient(x0, yT, x0 + dx, yB + dy);
      g.addColorStop(0, '#f2f0ea');
      g.addColorStop(0.35, '#a9aaa6');
      g.addColorStop(0.55, '#d7d6d0');
      g.addColorStop(1, '#6f706c');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x0 - lean, yT);
      ctx.lineTo(x0 + dx, yT + dy);
      ctx.lineTo(x0 + dx, yB + dy);
      ctx.lineTo(x0 - lean, yB);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x0 - lean, yT);
      ctx.lineTo(x0 + dx, yT + dy);
      ctx.stroke();
      // Frosting scraped off and piled on the scraper
      const ex = clamp(excess, 0, 1);
      if (ex > 0.02) {
        ctx.fillStyle = rgb(pal.cream);
        ctx.beginPath();
        const th = R * 0.09 * Math.sqrt(ex);
        ctx.moveTo(x0, yT + R * 0.1);
        for (let k = 0; k <= 10; k++) {
          const t = k / 10;
          const y = lerp(yT + R * 0.1, yB - R * 0.04, t);
          ctx.lineTo(x0 + th * (0.6 + 0.4 * Math.sin(t * 9 + 1.3)) * Math.sin(t * Math.PI) ** 0.4, y);
        }
        ctx.lineTo(x0, yB - R * 0.04);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    // A rosette piped from a star tip (rising to a point with a slight twist)
    const drawDot = (d, phi) => {
      const p = dotPos(phi);
      const s = d.size;
      if (s <= 0.01) return;
      const rb = R * 0.15 * Math.min(1, 0.4 + 0.6 * s);
      const hb = R * 0.2 * s;
      const ky = 0.5;
      const cos = Math.cos(phi);
      const shade = 0.86 + 0.14 * cos;
      // Shadow
      ctx.fillStyle = 'rgba(40,24,14,0.22)';
      ctx.beginPath();
      ctx.ellipse(p.x + rb * 0.15, p.y + rb * 0.12, rb * 1.05, rb * ky * 1.0, 0, 0, TAU);
      ctx.fill();
      const tipx = p.x + d.lean * hb;
      const tipy = p.y - hb;
      const col = pal.pipe;
      // Star-shaped wavy edge around the base
      const base = (k) => {
        const a = (k / 48) * TAU;
        const r = rb * (1 + 0.1 * Math.cos(8 * a + d.twist));
        return [p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * ky];
      };
      const g = ctx.createLinearGradient(p.x - rb, tipy, p.x + rb, p.y + rb * ky);
      g.addColorStop(0, rgb(mixc(col, [255, 255, 255], 0.32)));
      g.addColorStop(0.55, rgb(col));
      g.addColorStop(1, rgb(mixc(col, [60, 36, 24], 0.25 / shade)));
      ctx.fillStyle = g;
      ctx.beginPath();
      for (let k = 0; k <= 24; k++) {
        const [x, y] = base(k);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.quadraticCurveTo(p.x - rb * 0.5, p.y - hb * 0.42, tipx, tipy);
      ctx.quadraticCurveTo(p.x + rb * 0.5, p.y - hb * 0.42, p.x + rb, p.y);
      ctx.closePath();
      ctx.fill();
      // Ridges from the star tip, twisting and narrowing as they rise
      ctx.lineCap = 'round';
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU + d.twist / 8;
        const sa = Math.sin(a);
        if (sa < -0.35) continue;
        const bx0 = p.x + Math.cos(a) * rb * 0.98;
        const by0 = p.y + sa * rb * ky * 0.98;
        const a2 = a + 0.9;
        const mx = p.x + Math.cos(a2) * rb * 0.5 + d.lean * hb * 0.5;
        const my = p.y - hb * 0.5 + Math.sin(a2) * rb * ky * 0.5;
        const vis = clamp(sa + 0.35, 0, 1);
        ctx.strokeStyle = rgb(mixc(col, [80, 46, 30], 0.35), 0.45 * vis);
        ctx.lineWidth = Math.max(0.8, rb * 0.07);
        ctx.beginPath();
        ctx.moveTo(bx0, by0);
        ctx.quadraticCurveTo(mx, my, tipx, tipy + hb * 0.05);
        ctx.stroke();
        ctx.strokeStyle = rgb(mixc(col, [255, 255, 255], 0.45), 0.5 * vis * (Math.cos(a) < 0.3 ? 1 : 0.4));
        ctx.lineWidth = Math.max(0.6, rb * 0.04);
        ctx.beginPath();
        ctx.moveTo(bx0 - rb * 0.08, by0 - rb * 0.03);
        ctx.quadraticCurveTo(mx - rb * 0.06, my, tipx - rb * 0.02, tipy + hb * 0.08);
        ctx.stroke();
      }
      // Small curl at the slightly bent tip
      ctx.strokeStyle = rgb(mixc(pal.pipe, [255, 252, 248], 0.3));
      ctx.lineWidth = Math.max(1, rb * 0.12);
      ctx.beginPath();
      ctx.moveTo(tipx, tipy + hb * 0.06);
      ctx.quadraticCurveTo(tipx + rb * 0.05, tipy - rb * 0.12, tipx + rb * 0.16 * Math.sign(d.lean || 1), tipy - rb * 0.1);
      ctx.stroke();
    };

    // Piping bag: frosting inside a translucent plastic bag, with a metal tip at the front
    const drawBag = () => {
      const k = ease.outCubic(bagIn);
      const p = dotPos(PHI_P);
      const d = dots[slot];
      const top = d && !d.done ? R * 0.2 * d.size : 0;
      const tx = p.x + (1 - k) * R * 1.2;
      const ty = p.y - top - R * 0.12 - (1 - k) * R * 1.4;
      const sq = piping ? 0.9 : 1;
      const len = R * 1.25;
      const ang = -1.1; // Toward the upper right
      const ux = Math.cos(ang);
      const uy = Math.sin(ang);
      const nx = -uy;
      const ny = ux;
      const e = { x: tx + ux * len, y: ty + uy * len };
      const w0 = R * 0.07;
      const w1 = R * 0.36 * sq;
      ctx.globalAlpha = k;
      // The strand being piped out
      if (piping && turnT >= 1 && d && !d.done) {
        ctx.strokeStyle = rgb(pal.pipe);
        ctx.lineWidth = R * 0.05;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y - top * 0.9);
        ctx.stroke();
      }
      // Frosting inside the bag
      ctx.fillStyle = rgb(mixc(pal.pipe, [40, 30, 24], 0.08));
      ctx.beginPath();
      ctx.moveTo(tx + ux * R * 0.12 + nx * w0, ty + uy * R * 0.12 + ny * w0);
      ctx.quadraticCurveTo(tx + ux * len * 0.6 + nx * w1 * 0.95, ty + uy * len * 0.6 + ny * w1 * 0.95, e.x + nx * w1 * 0.7, e.y + ny * w1 * 0.7);
      ctx.lineTo(e.x - nx * w1 * 0.7, e.y - ny * w1 * 0.7);
      ctx.quadraticCurveTo(tx + ux * len * 0.6 - nx * w1 * 0.95, ty + uy * len * 0.6 - ny * w1 * 0.95, tx + ux * R * 0.12 - nx * w0, ty + uy * R * 0.12 - ny * w0);
      ctx.closePath();
      ctx.fill();
      // Reflection and edges of the plastic bag
      const bg = ctx.createLinearGradient(tx + nx * w1, ty + ny * w1, tx - nx * w1, ty - ny * w1);
      bg.addColorStop(0, 'rgba(255,255,255,0.32)');
      bg.addColorStop(0.4, 'rgba(255,255,255,0.05)');
      bg.addColorStop(1, 'rgba(255,255,255,0.18)');
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // Twisted tail at the open end of the bag
      ctx.strokeStyle = 'rgba(235,230,220,0.6)';
      ctx.lineWidth = R * 0.05;
      ctx.beginPath();
      ctx.moveTo(e.x, e.y);
      ctx.lineTo(e.x + ux * R * 0.18 + nx * R * 0.03, e.y + uy * R * 0.18 + ny * R * 0.03);
      ctx.stroke();
      // Metal tip
      const nz = R * 0.15;
      const ng = ctx.createLinearGradient(tx + nx * w0, ty + ny * w0, tx - nx * w0, ty - ny * w0);
      ng.addColorStop(0, '#f4f2ec');
      ng.addColorStop(0.5, '#9d9c97');
      ng.addColorStop(1, '#5d5d59');
      ctx.fillStyle = ng;
      ctx.beginPath();
      ctx.moveTo(tx + nx * w0 * 0.45, ty + ny * w0 * 0.45);
      ctx.lineTo(tx + ux * nz + nx * w0 * 1.05, ty + uy * nz + ny * w0 * 1.05);
      ctx.lineTo(tx + ux * nz - nx * w0 * 1.05, ty + uy * nz - ny * w0 * 1.05);
      ctx.lineTo(tx - nx * w0 * 0.45, ty - ny * w0 * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(40,40,38,0.45)';
      ctx.lineWidth = 1;
      for (const f of [-0.3, 0.15]) {
        ctx.beginPath();
        ctx.moveTo(tx + nx * w0 * f * 0.9, ty + ny * w0 * f * 0.9);
        ctx.lineTo(tx + ux * nz + nx * w0 * f * 2, ty + uy * nz + ny * w0 * f * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    /* ---------- Loop ---------- */
    const toPhase2 = () => {
      phase = 2;
      trans = 0;
      pid = null;
      press = 0;
      scrape?.set(0);
      api.sfx.swish({ dur: 0.4, gain: 0.5, from: 500, to: 1800 });
      api.haptic(10);
    };

    const finish = () => {
      phase = 3;
      squeeze?.set(0);
      omega = reducedMotion ? 0 : 2.2;
      api.haptic(14);
      doneTimer = setTimeout(() => api.done(), 650);
    };

    let rmsT = 0;
    const stopLoop = loop((dt) => {
      const th0 = theta;
      let glint = 0;
      if (phase === 1) {
        if (pid !== null) {
          const w = dragV / dt;
          omega = lerp(omega, clamp(w, -10, 10), 1 - Math.exp(-dt * 14));
          dragV = 0;
        } else {
          omega *= Math.exp(-dt * 1.3);
          dragV = 0;
        }
        theta += omega * dt;
        const sp = Math.abs(omega);
        let rough = 0;
        if (sp > 0.02) rough = scrapeCells(th0, theta);
        const lvl = clamp(sp / 6, 0, 1);
        scrape?.set(Math.sqrt(lvl) * (0.35 + 0.9 * clamp(rough, 0, 1)), 420 + 1080 * lvl);
        if (sp > 1 && rough > 0.25) {
          squelchT -= dt;
          if (squelchT <= 0) {
            squelch?.(0.25 * rough, 1100, 450, 0.06);
            squelchT = rand(0.08, 0.2);
          }
        }
        excess = Math.max(0, excess - dt * 0.02);
        if ((rmsT += dt) > 0.1) {
          rmsT = 0;
          smooth = clamp(1 - rms() / RMS0, 0, 1);
          if (smooth > 0.86) toPhase2();
        }
      } else if (phase === 2) {
        trans = Math.min(1, trans + dt / 0.7);
        if (trans > 0.45) {
          if (bagIn === 0) theta0 = theta;
          const before = bagIn;
          bagIn = Math.min(1, bagIn + dt / 0.45);
          if (before < 0.9 && bagIn >= 0.9) {
            // Use the current position as the first slot
            for (let k = 0; k < N; k++) dots[k].psi = PHI_P - theta0 + (k * TAU) / N;
            showHint();
          }
        }
        // Smooth out any small unscraped bits automatically
        for (let k = 0; k < hF.length; k++) hF[k] *= Math.exp(-dt * 3);
        smooth = Math.min(1, smooth + dt);
        if (turnT < 1) {
          turnT = Math.min(1, turnT + dt / TURN);
          theta = lerp(turnFrom, turnTo, ease.inOutSine(turnT));
        } else if (piping && bagIn >= 1) {
          const d = dots[slot];
          if (d.done) {
            // This slot is piped: turn to the next one
            if (slot < N - 1) {
              slot++;
              turnT = 0;
              turnFrom = theta;
              turnTo = theta0 - (slot * TAU) / N;
              api.sfx.tick({ pitch: 0.7, gain: 0.25 });
            }
          } else {
            d.size = Math.min(1, d.size + dt / GROW);
            squeeze?.set(0.55, 380 + 260 * d.size);
            squelchT -= dt;
            if (squelchT <= 0) {
              squelch?.(0.5, 820, 220, 0.11);
              squelchT = rand(0.1, 0.24);
              api.haptic(4);
            }
            if (d.size >= 1) {
              d.done = true;
              api.sfx.pop({ pitch: 0.45, gain: 0.22 });
            }
          }
        }
        if (!piping || turnT < 1) squeeze?.set(0);
        if (dots.every((d) => d.done)) finish();
      } else {
        finT += dt;
        theta += omega * dt;
        omega *= Math.exp(-dt * 0.9);
        bagIn = Math.max(0, bagIn - dt / 0.4);
        if (!reducedMotion) glint = Math.max(0, Math.sin(clamp(finT / 0.9, 0, 1) * Math.PI)) * 18;
      }

      // Draw
      renderSide(glint);
      v.clear();
      drawPlate();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(buf, bx, by, BW * cs, BH * cs);
      drawTopFace();
      if (phase === 1 || trans < 1) drawScraper(phase === 1 ? 0 : ease.inOutSine(trans) * R * 0.9);
      if (phase >= 2) {
        const order = dots
          .map((d) => ({ d, phi: d.psi + theta }))
          .filter((o) => o.d.size > 0)
          .sort((a, b) => Math.cos(a.phi) - Math.cos(b.phi));
        for (const o of order) drawDot(o.d, o.phi);
        if (bagIn > 0) drawBag();
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      scrape?.stop();
      squeeze?.stop();
      bgv.destroy();
      v.destroy();
    };
  },
};
