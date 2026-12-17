import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, safeInsets, shuffle, audioContext, audioOut } from '../kit.js';

// Sand art bottle: colored sand pours from above wherever you hold, slowly shifting color and piling into layered dunes in the bottle; once it is full, the cork pops in on its own.

const TOP = 76;
const GOAL = 0.93; // The bottle counts as full at 93% sand
const SAND = 2;
const WALL = 1;

// Soft sand color swatches
const SANDS = [
  [198, 116, 82], // Terracotta
  [216, 168, 82], // Ochre
  [229, 210, 168], // Fine sand
  [146, 176, 138], // Sage
  [98, 144, 142], // Slate teal
  [116, 138, 168], // Misty blue
  [146, 110, 142], // Dried plum
  [218, 158, 142], // Rose
  [240, 229, 206], // Cream
  [96, 88, 82], // Charcoal
];

const smooth = (t) => t * t * (3 - 2 * t);

// Pink noise (Paul Kellet) for the base sound of the sand stream
function pinkBuffer(ac) {
  const n = ac.sampleRate * 2;
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return buf;
}

function whiteBuffer(ac) {
  const buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

export default {
  id: 'sand-art',
  label: 'Sand art bottle',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 4h10v6H19z" opacity=".6"/><path d="M18 10v4l-5 5v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V19l-5-5v-4"/><path d="M13 29c4-3 7 1 11-1s7-3 11 0" opacity=".55"/><path d="M13 36c5 1 8-3 12-2s6 1 10-1" opacity=".35"/></svg>`,

  mount(stage, api) {
    const bottomPad = 22 + safeInsets().bottom;
    const bg = makeCanvas(stage); // Table, back wall of the bottle, and shadow
    const sandEl = document.createElement('canvas'); // Sand grid; CSS scales it up into grains
    sandEl.style.position = 'absolute';
    sandEl.style.pointerEvents = 'none';
    sandEl.style.imageRendering = 'pixelated';
    stage.append(sandEl);
    const fg = makeCanvas(stage); // Front glass and cork; also receives pointer events

    /* ---------- Grid and bottle shape: set from the initial screen, only scaled afterward ---------- */
    const aw0 = fg.w - 32;
    const ah0 = fg.h - TOP - bottomPad;
    const ratio = clamp((ah0 * 0.78) / (aw0 * 0.7), 1.1, 1.9); // Inner height-to-width ratio
    const jarW0 = Math.min(aw0 * 0.74, (ah0 * 0.78) / ratio);
    const NX = clamp(Math.round(jarW0 / 3.2 / 2) * 2, 80, 136); // Inner width (cells)
    const NYb = Math.round(NX * ratio); // Inner height (cells)
    const cs0 = jarW0 / (NX + 4);
    const TA = Math.max(Math.round(NYb * 0.15), Math.round((ah0 - (NYb + 2) * cs0) / cs0)); // Open air above the bottle mouth
    const M = Math.round(NX * 0.45); // Table space outside the bottle
    const GX = NX + 4 + 2 * M;
    const GY = TA + NYb + 2;
    const X0 = M + 2;
    const NW = Math.round((NX * 0.66) / 2) * 2; // Neck width
    const NK = Math.round(NYb * 0.05); // Neck height
    const SH = Math.round(NYb * 0.08); // Shoulder height
    const RC = Math.round(NX * 0.17); // Bottom corner radius
    const inset = (r) => (r < NK ? (NX - NW) / 2 : r < NK + SH ? ((NX - NW) / 2) * (1 - smooth((r - NK) / SH)) : 0);
    const isIn = (xr, r) => {
      if (r < 0 || r >= NYb) return false;
      const s = inset(r);
      if (xr < s || xr > NX - s) return false;
      const by = NYb - RC;
      if (r > by) {
        const ccx = xr < RC ? RC : xr > NX - RC ? NX - RC : -1;
        if (ccx >= 0 && (xr - ccx) ** 2 + (r - by) ** 2 > RC * RC) return false;
      }
      return true;
    };

    const N = GX * GY;
    const cell = new Uint8Array(N);
    const inside = new Uint8Array(N);
    const inList = [];
    for (let y = TA; y < TA + NYb; y++) {
      for (let x = X0; x < X0 + NX; x++) {
        if (isIn(x - X0 + 0.5, y - TA + 0.5)) {
          inside[y * GX + x] = 1;
          inList.push(y * GX + x);
        }
      }
    }
    const IN = Int32Array.from(inList);
    // Glass wall: two cells out from the interior (the mouth stays open)
    for (let y = TA; y < GY; y++) {
      for (let x = 0; x < GX; x++) {
        const i = y * GX + x;
        if (inside[i]) continue;
        let wall = false;
        for (let dy = -2; dy <= 2 && !wall; dy++) {
          const yy = y + dy;
          if (yy < TA || yy >= GY) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < GX && inside[yy * GX + xx]) { wall = true; break; }
          }
        }
        if (wall) cell[i] = WALL;
      }
    }
    for (let x = 0; x < GX; x++) cell[(GY - 1) * GX + x] = WALL;

    sandEl.width = GX;
    sandEl.height = GY;
    const sctx = sandEl.getContext('2d');
    const img = sctx.createImageData(GX, GY);
    const pix = new Uint32Array(img.data.buffer);

    /* ---------- Falling sand simulation ---------- */
    let active = new Uint8Array(GY);
    let next = new Uint8Array(GY);
    let flip = 0;
    let moving = 0;
    const mark = (y0, y1) => {
      for (let y = Math.max(0, y0); y <= Math.min(GY - 1, y1); y++) next[y] = 1;
    };
    const move = (i, j) => {
      cell[j] = SAND;
      pix[j] = pix[i];
      cell[i] = 0;
      pix[i] = 0;
    };
    const drop = (i) => {
      cell[i] = 0;
      pix[i] = 0;
    };
    const step = () => {
      flip ^= 1;
      next.fill(0);
      moving = 0;
      for (let y = GY - 2; y >= 0; y--) {
        if (!active[y]) continue;
        const ltr = (y + flip) & 1;
        const row = y * GX;
        for (let k = 0; k < GX; k++) {
          const x = ltr ? k : GX - 1 - k;
          const i = row + x;
          if (cell[i] !== SAND) continue;
          // Fall down, at most three cells per step
          let j = i;
          let yy = y;
          while (yy - y < 3 && yy < GY - 2 && cell[j + GX] === 0) {
            j += GX;
            yy++;
          }
          if (j !== i) {
            move(i, j);
            mark(y - 1, yy + 1);
            moving++;
            continue;
          }
          // Slide diagonally at 45°; occasionally slide one extra cell to soften the slope
          const d = Math.random() < 0.5 ? -1 : 1;
          let moved = false;
          for (const s of [d, -d]) {
            const nx = x + s;
            if (nx < 0 || nx >= GX) { drop(i); moved = true; break; }
            if (cell[i + s] === 0 && cell[i + GX + s] === 0) {
              move(i, i + GX + s);
              moved = true;
              break;
            }
          }
          if (!moved && Math.random() < 0.18) {
            const nx = x + 2 * d;
            if (nx >= 0 && nx < GX && cell[i + d] === 0 && cell[i + 2 * d] === 0 && cell[i + GX + 2 * d] === 0) {
              move(i, i + GX + 2 * d);
              moved = true;
            }
          }
          // Stuck with sand still on top (a jammed column): shift one cell toward the side this row has already scanned, so the column collapses into a dune
          if (!moved && y > 0 && cell[i - GX] === SAND) {
            const s = ltr ? -1 : 1;
            const nx = x + s;
            if (nx >= 0 && nx < GX && cell[i + s] === 0) {
              move(i, i + s);
              moved = true;
            }
          }
          if (moved) {
            mark(y - 1, y + 2);
            moving++;
          }
        }
      }
      [active, next] = [next, active];
    };

    /* ---------- Layout ---------- */
    let cs = 1;
    let ox = 0;
    let oy = 0;
    const X = (gx) => ox + gx * cs;
    const Y = (gy) => oy + gy * cs;

    // Bottle outline: grow = cells to expand outward (0 inner wall, 2 outer wall)
    const jarPath = (grow) => {
      const p = new Path2D();
      const xl = (r) => X(X0 + inset(r) - grow);
      const xr = (r) => X(X0 + NX - inset(r) + grow);
      p.moveTo(xl(0), Y(TA));
      for (let r = 1; r <= NYb - RC; r++) p.lineTo(xl(r), Y(TA + r));
      p.arc(X(X0 + RC), Y(TA + NYb - RC), (RC + grow) * cs, Math.PI, Math.PI / 2, true);
      p.lineTo(X(X0 + NX - RC), Y(TA + NYb + grow));
      p.arc(X(X0 + NX - RC), Y(TA + NYb - RC), (RC + grow) * cs, Math.PI / 2, 0, true);
      for (let r = NYb - RC; r >= 0; r--) p.lineTo(xr(r), Y(TA + r));
      return p;
    };
    let innerP = null;
    let outerP = null;

    // Speckles on the cork
    const corkDots = Array.from({ length: 34 }, () => ({ x: rand(0.06, 0.94), y: rand(0.1, 0.95), r: rand(0.012, 0.03), d: Math.random() < 0.7 }));

    const drawBg = () => {
      const g = bg.ctx;
      bg.clear();
      const tableY = Y(GY);
      const jx = X(X0 + NX / 2);
      // Glow from a desk lamp at the top-left
      const lamp = g.createRadialGradient(jx - NX * cs * 0.4, Y(TA) - NYb * cs * 0.1, 0, jx, tableY - NYb * cs * 0.5, Math.max(bg.w, bg.h) * 0.7);
      lamp.addColorStop(0, 'rgba(255,226,180,0.07)');
      lamp.addColorStop(1, 'rgba(255,226,180,0)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, bg.w, bg.h);
      // Table
      const tb = g.createLinearGradient(0, tableY, 0, bg.h);
      tb.addColorStop(0, '#2c2620');
      tb.addColorStop(1, '#171411');
      g.fillStyle = tb;
      g.fillRect(0, tableY, bg.w, bg.h - tableY);
      g.fillStyle = 'rgba(255,232,200,0.06)';
      g.fillRect(0, tableY, bg.w, 1);
      // Bottle shadow
      const sw = NX * cs * 0.75;
      const sh = g.createRadialGradient(jx + sw * 0.15, tableY + 2, 0, jx + sw * 0.15, tableY + 2, sw);
      sh.addColorStop(0, 'rgba(0,0,0,0.5)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      g.save();
      g.translate(0, tableY);
      g.scale(1, 0.16);
      g.translate(0, -tableY);
      g.fillStyle = sh;
      g.fillRect(jx - sw * 1.2, tableY - sw, sw * 2.6, sw * 2);
      g.restore();
      // Back wall: a faint glass tint and inner reflections
      g.fillStyle = 'rgba(214,232,226,0.045)';
      g.fill(innerP);
      g.save();
      g.clip(innerP);
      const back = g.createLinearGradient(X(X0), 0, X(X0 + NX), 0);
      back.addColorStop(0, 'rgba(0,0,0,0.18)');
      back.addColorStop(0.55, 'rgba(255,255,255,0.02)');
      back.addColorStop(0.82, 'rgba(255,255,255,0.07)');
      back.addColorStop(1, 'rgba(0,0,0,0.1)');
      g.fillStyle = back;
      g.fillRect(X(X0), Y(TA), NX * cs, NYb * cs);
      g.restore();
    };

    // Cork: wider at the top than the bottom, with a light ellipse on top
    const drawCork = (g, { y, a }) => {
      const nw = NW * cs;
      const cw = nw * 1.06;
      const ch = Math.max(nw * 0.32, NK * cs * 2.2);
      const cx = X(X0 + NX / 2);
      g.save();
      g.globalAlpha = a;
      const top = y;
      const bot = y + ch;
      const path = new Path2D();
      path.moveTo(cx - cw / 2, top);
      path.lineTo(cx + cw / 2, top);
      path.lineTo(cx + nw * 0.48, bot);
      path.quadraticCurveTo(cx, bot + ch * 0.08, cx - nw * 0.48, bot);
      path.closePath();
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.translate(cw * 0.04, ch * 0.08);
      g.fill(path);
      g.translate(-cw * 0.04, -ch * 0.08);
      const body = g.createLinearGradient(cx - cw / 2, 0, cx + cw / 2, 0);
      body.addColorStop(0, '#9c7148');
      body.addColorStop(0.3, '#c99a68');
      body.addColorStop(0.7, '#b6865a');
      body.addColorStop(1, '#7d5634');
      g.fillStyle = body;
      g.fill(path);
      g.save();
      g.clip(path);
      for (const d of corkDots) {
        g.fillStyle = d.d ? 'rgba(90,56,28,0.45)' : 'rgba(240,210,170,0.35)';
        g.beginPath();
        g.arc(cx - cw / 2 + d.x * cw, top + d.y * ch, Math.max(0.8, d.r * cw), 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
      g.beginPath();
      g.ellipse(cx, top, cw / 2, Math.max(2, cw * 0.09), 0, 0, Math.PI * 2);
      g.fillStyle = '#d8ad7c';
      g.fill();
      g.strokeStyle = 'rgba(110,72,40,0.6)';
      g.lineWidth = 1;
      g.stroke();
      g.restore();
    };

    // Front glass: wall thickness, edges, cylinder shading and reflections; the ending adds the cork and a sweeping glint
    const drawFront = (cork, shine) => {
      const g = fg.ctx;
      fg.clear();
      const x0 = X(X0);
      const w = NX * cs;
      const y0 = Y(TA);
      const h = NYb * cs;
      // Cylinder shading over the sand: light on the left, dark on the right
      g.save();
      g.clip(innerP);
      const cyl = g.createLinearGradient(x0, 0, x0 + w, 0);
      cyl.addColorStop(0, 'rgba(255,250,240,0.16)');
      cyl.addColorStop(0.1, 'rgba(255,250,240,0.02)');
      cyl.addColorStop(0.6, 'rgba(0,0,0,0)');
      cyl.addColorStop(0.9, 'rgba(10,6,2,0.2)');
      cyl.addColorStop(1, 'rgba(10,6,2,0.34)');
      g.fillStyle = cyl;
      g.fillRect(x0, y0, w, h);
      // Vertical highlight strips
      const strip = (sx, sw, a) => {
        const s = g.createLinearGradient(0, y0, 0, y0 + h);
        s.addColorStop(0, 'rgba(255,252,246,0)');
        s.addColorStop(0.18, `rgba(255,252,246,${a})`);
        s.addColorStop(0.8, `rgba(255,252,246,${a * 0.7})`);
        s.addColorStop(1, 'rgba(255,252,246,0)');
        g.fillStyle = s;
        g.fillRect(sx, y0, sw, h);
      };
      strip(x0 + w * 0.1, Math.max(2, w * 0.05), 0.2);
      strip(x0 + w * 0.17, Math.max(1, w * 0.012), 0.14);
      strip(x0 + w * 0.88, Math.max(1.5, w * 0.022), 0.12);
      g.restore();
      // Glass wall
      const ring = new Path2D();
      ring.addPath(outerP);
      ring.addPath(innerP);
      g.fillStyle = 'rgba(206,228,222,0.13)';
      g.fill(ring, 'evenodd');
      g.lineWidth = 1.2;
      g.strokeStyle = 'rgba(228,242,238,0.38)';
      g.stroke(outerP);
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(228,242,238,0.16)';
      g.stroke(innerP);
      // Thick bottle base
      g.save();
      g.clip(outerP);
      const base = g.createLinearGradient(0, Y(GY - 2.5), 0, Y(GY));
      base.addColorStop(0, 'rgba(228,242,238,0)');
      base.addColorStop(1, 'rgba(228,242,238,0.22)');
      g.fillStyle = base;
      g.fillRect(x0 - 3 * cs, Y(GY - 3), w + 6 * cs, 3 * cs);
      g.restore();
      // Lip around the mouth
      const lipR = Math.max(2, cs * 1.6);
      for (const lx of [X(X0 + inset(0) - 1), X(X0 + NX - inset(0) + 1)]) {
        g.beginPath();
        g.ellipse(lx, y0 + lipR * 0.4, lipR * 1.15, lipR, 0, 0, Math.PI * 2);
        g.fillStyle = 'rgba(214,234,228,0.28)';
        g.fill();
        g.strokeStyle = 'rgba(240,250,246,0.4)';
        g.lineWidth = 1;
        g.stroke();
      }
      if (shine > 0 && shine < 1) {
        g.save();
        g.clip(outerP);
        const bx = lerp(x0 - w * 0.6, x0 + w * 1.6, shine);
        const band = g.createLinearGradient(bx - w * 0.3, y0 + h, bx + w * 0.3, y0);
        band.addColorStop(0, 'rgba(255,248,232,0)');
        band.addColorStop(0.5, 'rgba(255,248,232,0.28)');
        band.addColorStop(1, 'rgba(255,248,232,0)');
        g.fillStyle = band;
        g.fillRect(x0 - 4 * cs, y0 - 4 * cs, w + 8 * cs, h + 8 * cs);
        g.restore();
      }
      if (cork) drawCork(g, cork);
    };

    const corkGeom = () => {
      const nw = NW * cs;
      const ch = Math.max(nw * 0.32, NK * cs * 2.2);
      return { seat: Y(TA) - ch * 0.42, ch };
    };

    /* ---------- Sound: pink-noise sand stream + individual grain ticks ---------- */
    let snd = null;
    const initSound = () => {
      if (snd) return;
      const ac = audioContext();
      const out = audioOut();
      const src = ac.createBufferSource();
      src.buffer = pinkBuffer(ac);
      src.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2600;
      bp.Q.value = 0.75;
      const lo = ac.createBiquadFilter(); // Sand landing on sand: a lower hiss
      lo.type = 'bandpass';
      lo.frequency.value = 900;
      lo.Q.value = 0.9;
      const g = ac.createGain();
      g.gain.value = 0;
      const g2 = ac.createGain();
      g2.gain.value = 0;
      src.connect(bp).connect(g).connect(out);
      src.connect(lo).connect(g2).connect(out);
      src.start();
      snd = { ac, out, src, bp, g, g2, white: whiteBuffer(ac), live: 0 };
    };
    const grainTick = (amp, f) => {
      if (!snd || snd.ac.state !== 'running' || snd.live > 14) return;
      const { ac } = snd;
      const t = ac.currentTime + Math.random() * 0.016;
      const s = ac.createBufferSource();
      s.buffer = snd.white;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = 2.2;
      const g = ac.createGain();
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + rand(0.005, 0.014));
      s.connect(bp).connect(g).connect(snd.out);
      s.start(t, Math.random() * 0.9);
      s.stop(t + 0.03);
      snd.live++;
      s.onended = () => { snd.live--; g.disconnect(); };
    };
    // The glass tinks softly when sand first hits the empty bottom
    const glassTink = () => {
      if (!snd || snd.ac.state !== 'running') return;
      const { ac } = snd;
      const t = ac.currentTime;
      const f = rand(2600, 3600);
      for (const [k, a] of [[1, 1], [2.32, 0.45], [4.25, 0.2]]) {
        const o = ac.createOscillator();
        o.frequency.value = f * k;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.025 * a, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25 / k);
        o.connect(g).connect(snd.out);
        o.start(t);
        o.stop(t + 0.3);
        o.onended = () => g.disconnect();
      }
    };

    /* ---------- Interaction ---------- */
    let pid = null;
    let pourX = X0 + NX / 2;
    let rate = 0; // Flow rate from 0 to 1
    let spawnAcc = 0;
    let phase = rand(0, 1);
    const order = shuffle(SANDS);
    let fill = 0;
    let finishing = false;
    let fin = 0;
    let seated = false;
    let doneTimer = 0;
    let tinkT = 0;
    let frame = 0;
    let removeHint = null;
    let touched = false;

    const front = () => {
      if (!finishing) return drawFront(null, 0);
      const { seat, ch } = corkGeom();
      const k = clamp(fin / 0.45, 0, 1);
      const e = reducedMotion ? 1 : ease.outBack(k);
      const y = lerp(seat - ch * 2.4, seat, e);
      drawFront({ y, a: clamp(k * 3, 0, 1) }, reducedMotion ? 0 : clamp((fin - 0.45) / 0.8, 0, 1));
    };

    const layout = () => {
      const aw = fg.w - 32;
      const ah = fg.h - TOP - bottomPad;
      cs = Math.min((aw * 0.8) / (NX + 4), ah / GY);
      ox = fg.w / 2 - (X0 + NX / 2) * cs;
      oy = TOP + Math.max(0, ah - GY * cs) * 0.8;
      sandEl.style.left = `${ox}px`;
      sandEl.style.top = `${oy}px`;
      sandEl.style.width = `${GX * cs}px`;
      sandEl.style.height = `${GY * cs}px`;
      innerP = jarPath(0);
      outerP = jarPath(2);
      drawBg();
      front();
      if (!touched) {
        removeHint?.();
        removeHint = api.hint({ x: X(X0 + NX / 2), y: Y(TA) - Math.min(TA * cs * 0.5, 60) });
      }
    };

    const colorNow = () => {
      const k = Math.floor(phase);
      const f = smooth(clamp((phase - k - 0.45) / 0.55, 0, 1));
      const a = order[k % order.length];
      const b = order[(k + 1) % order.length];
      return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
    };
    const grainColor = (c) => {
      const k = 0.86 + Math.random() * 0.2;
      const n = (Math.random() - 0.5) * 10;
      const r = clamp(c[0] * k + n, 0, 255) | 0;
      const g = clamp(c[1] * k + n, 0, 255) | 0;
      const b = clamp(c[2] * k + n * 0.8, 0, 255) | 0;
      return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
    };

    // Pointer x → grid coordinate, limited to the visible part of the screen
    const toGrid = (p) => clamp((p.x - ox) / cs, Math.max(1, -ox / cs + 1), Math.min(GX - 2, (fg.w - ox) / cs - 1));

    const offPointer = onPointer(fg.canvas, {
      down(p) {
        if (pid !== null) return;
        pid = p.id;
        touched = true;
        removeHint?.();
        removeHint = null;
        initSound();
        pourX = toGrid(p);
      },
      move(p, held) {
        if (!held || p.id !== pid) return;
        pourX = toGrid(p);
      },
      up(p) {
        if (p.id !== pid) return;
        pid = null;
      },
    });

    layout();
    const offResize = fg.onResize(layout);
    const perSec = IN.length / 21; // Holding continuously fills the bottle in about twenty seconds

    const stopLoop = loop((dt) => {
      frame++;
      const pouring = pid !== null && !finishing;
      rate = lerp(rate, pouring ? 1 : 0, 1 - Math.exp(-dt * (pouring ? 9 : 14)));
      const steps0 = clamp(Math.round(dt * 120), 1, 4);
      if (rate > 0.02) {
        phase += (dt / 2.8) * rate;
        const c = colorNow();
        spawnAcc += perSec * rate * dt;
        let tries = 0;
        while (spawnAcc >= 1 && tries++ < 60) {
          const x = clamp(Math.round(pourX + (Math.random() + Math.random() - 1) * 2.2), 0, GX - 1);
          const y = (Math.random() * 3 * steps0) | 0; // Sand falls 3×steps cells per frame; the spawn rows must be fully covered or the stream breaks into a dotted line
          const i = y * GX + x;
          if (cell[i] === 0) {
            cell[i] = SAND;
            pix[i] = grainColor(c);
            active[y] = 1;
            spawnAcc--;
          }
        }
        if (tries >= 60) spawnAcc = Math.min(spawnAcc, 4);
      }

      // Steps per frame follow dt, so sand falls just as fast when frames drop
      let busy = false;
      const steps = steps0;
      for (let s = 0; s < steps; s++) {
        step();
        busy ||= moving > 0;
      }
      if (busy || rate > 0.02) sctx.putImageData(img, 0, 0);

      if (frame % 12 === 0) {
        let n = 0;
        for (let k = 0; k < IN.length; k++) if (cell[IN[k]] === SAND) n++;
        fill = n / IN.length;
        if (!finishing && fill >= GOAL) {
          finishing = true;
          pid = null;
          api.haptic(10);
        }
      }

      // Sound: the base sound follows flow rate; grain ticks follow how many grains came to rest
      if (snd) {
        const now = snd.ac.currentTime;
        const inJar = pourX > X0 && pourX < X0 + NX;
        snd.g.gain.setTargetAtTime(rate * 0.5, now, 0.05);
        snd.g2.gain.setTargetAtTime(rate * (0.16 + 0.22 * fill), now, 0.08);
        snd.bp.frequency.setTargetAtTime(2200 + 1500 * fill + (inJar ? 0 : -500), now, 0.1);
        const lam = rate * 55 * dt;
        let n = Math.floor(lam) + (Math.random() < lam % 1 ? 1 : 0);
        while (n-- > 0) grainTick(0.16 * (0.15 + 0.85 * Math.random() ** 4), rand(1800, 5200));
        tinkT -= dt;
        if (rate > 0.5 && inJar && fill < 0.02 && tinkT <= 0) {
          glassTink();
          tinkT = rand(0.08, 0.2);
        }
      }

      if (finishing && fin < 1.4) {
        fin += dt;
        // The cork presses down and pushes away sand heaped above the mouth
        const { seat, ch } = corkGeom();
        const k = clamp(fin / 0.45, 0, 1);
        const cy = lerp(seat - ch * 2.4, seat, reducedMotion ? 1 : ease.outBack(k)) + ch * 0.9;
        const rows = Math.min(GY - 2, Math.floor((cy - oy) / cs));
        const xa = Math.floor(X0 + inset(0) - 3);
        const xb = Math.ceil(X0 + NX - inset(0) + 3);
        let cut = false;
        for (let y = 0; y <= rows; y++) {
          for (let x = xa; x <= xb; x++) {
            const i = y * GX + x;
            if (cell[i] === SAND && (y < TA || inside[i])) {
              drop(i);
              cut = true;
            }
          }
        }
        if (cut) {
          for (let y = 0; y <= rows + 1; y++) active[y] = 1;
          sctx.putImageData(img, 0, 0);
        }
        if (!seated && fin >= 0.4) {
          seated = true;
          api.sfx.pop({ pitch: 0.42, gain: 0.7 });
          api.sfx.tick({ pitch: 0.7, gain: 0.5 });
          api.haptic(14);
          doneTimer = setTimeout(() => api.done(), 320);
        }
        front();
      }
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      if (snd) {
        const s = snd;
        const now = s.ac.currentTime;
        s.g.gain.setTargetAtTime(0, now, 0.03);
        s.g2.gain.setTargetAtTime(0, now, 0.03);
        setTimeout(() => {
          try { s.src.stop(); } catch {}
          s.src.disconnect();
          s.g.disconnect();
          s.g2.disconnect();
        }, 200);
      }
      bg.destroy();
      fg.destroy();
      sandEl.remove();
    };
  },
};
