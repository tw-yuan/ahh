import { makeCanvas, loop, onPointer, clamp, lerp, rand, seeded, reducedMotion, audioContext, audioOut } from '../kit.js';

// Pinball board: pull and release the plunger at the bottom-right (or tap) to launch a ball; it rolls along the top arc,
// clinks down through the pins into a slot below, and the slot lights up. The round ends after five balls.
// The board uses board units: 100 wide, H tall; drawing multiplies by s to get px.

const TOP = 76;
const BOTTOM = 20;
const BALLS = 5;
const F = 4; // Wooden frame thickness
const LX = 89; // Inner wall of the launch lane
const RB = 1.9; // Ball radius
const PR = 0.75; // Pin radius
const SH = 13; // Slot depth
const SLOTS = 5;
const GRAV = 230;
const PULL = 7; // Maximum plunger pull distance
const TAU = Math.PI * 2;
const PENTA = [0, 2, 4, 7, 9];
const SLOT_COLORS = ['#a8c3a0', '#e6b17e', '#d98f86', '#8fb4c9', '#b39ac4'];

function makePing() {
  let voices = 0;
  return (deg, gain) => {
    const ac = audioContext();
    if (ac.state !== 'running' || voices >= 14) return;
    voices++;
    setTimeout(() => voices--, 220);
    const t = ac.currentTime;
    const f = 392 * 2 ** ((PENTA[deg % 5] + 12 * Math.floor(deg / 5)) / 12);
    const g = clamp(gain, 0, 1);
    [[f, 0.26, 0.2], [f * 2.76, 0.05, 0.05]].forEach(([hz, a, d]) => {
      const o = ac.createOscillator();
      o.frequency.value = hz;
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(a * g, t + 0.002);
      e.gain.exponentialRampToValueAtTime(0.0001, t + 0.002 + d);
      o.connect(e).connect(audioOut());
      o.start(t);
      o.stop(t + d + 0.03);
    });
  };
}

// Spring "boing": a low tone that slides down with vibrato
function spring(gain) {
  const ac = audioContext();
  if (ac.state !== 'running') return;
  const t = ac.currentTime;
  const o = ac.createOscillator();
  o.type = 'triangle';
  o.frequency.setValueAtTime(210, t);
  o.frequency.exponentialRampToValueAtTime(120, t + 0.3);
  const lfo = ac.createOscillator();
  lfo.frequency.value = 26;
  const depth = ac.createGain();
  depth.gain.setValueAtTime(45, t);
  depth.gain.exponentialRampToValueAtTime(1, t + 0.3);
  lfo.connect(depth).connect(o.frequency);
  const e = ac.createGain();
  e.gain.setValueAtTime(0.0001, t);
  e.gain.linearRampToValueAtTime(0.22 * gain, t + 0.004);
  e.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
  o.connect(e).connect(audioOut());
  o.start(t);
  lfo.start(t);
  o.stop(t + 0.35);
  lfo.stop(t + 0.35);
}

// Board: lays out pins based on the aspect ratio
function buildBoard(aspect) {
  const H = 100 / aspect;
  const Rc = Math.min(46, (H - 28) * 0.5);
  const yL = F + Rc + 1.5;
  const fieldBot = H - F - SH - 4;
  const slotW = (LX - F) / SLOTS;
  const rnd = seeded(7);
  const pins = [];
  const mills = [];

  // Whether a point lies inside the rounded top (shrunk inward by inset)
  const inside = (x, y, inset) => {
    if (x < F + inset || x > LX - inset || y < F + inset) return false;
    if (y < F + Rc) {
      const cl = F + Rc;
      const cr = 100 - F - Rc;
      if (x < cl && Math.hypot(x - cl, y - (F + Rc)) > Rc - inset) return false;
      if (x > cr && Math.hypot(x - cr, y - (F + Rc)) > Rc - inset) return false;
    }
    return true;
  };
  const free = (x, y, d) => pins.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 >= d * d);
  const add = (x, y) => pins.push({ x, y, glow: 0, cd: 0, deg: 0 });

  // Windmill and its ring of pins (with openings at the top and bottom)
  const fieldTop = F + Math.min(Rc * 0.55, 18);
  const span = fieldBot - fieldTop;
  if (span > 34) {
    const my = fieldTop + span * 0.5;
    for (const mx of [28, 62]) {
      mills.push({ x: mx, y: my + (mx > 50 ? 5 : -3), a: rnd() * TAU, w: 0, cd: 0 });
    }
    for (const m of mills) {
      for (let k = 0; k < 8; k++) {
        if (k === 2 || k === 6) continue;
        const a = (k / 8) * TAU;
        add(m.x + Math.cos(a) * 8.6, m.y + Math.sin(a) * 8.6);
      }
    }
  }
  // Funnels above the slots
  for (let k = 0; k < SLOTS; k++) {
    const xc = F + slotW * (k + 0.5);
    add(xc - 3.8, H - F - SH - 5);
    add(xc + 3.8, H - F - SH - 5);
  }
  // Staggered pin grid
  const dx = 8.6;
  const dy = 7.2;
  let row = 0;
  for (let y = fieldBot - 4; y > fieldTop; y -= dy, row++) {
    for (let x = F + 5 + (row % 2 ? dx / 2 : 0); x < LX - 4; x += dx) {
      const jx = x + (rnd() - 0.5) * 0.8;
      if (!inside(jx, y, 6)) continue;
      if (mills.some((m) => Math.hypot(m.x - jx, m.y - y) < 11)) continue;
      if (!free(jx, y, 6.6)) continue;
      if (rnd() < 0.08) continue;
      add(jx, y);
    }
  }
  // A row along the top arc
  for (let a = Math.PI * 1.08; a < Math.PI * 1.95; a += 0.17) {
    const left = Math.cos(a) < 0;
    const cx = left ? F + Rc : 100 - F - Rc;
    const x = cx + Math.cos(a) * (Rc - 9.5);
    const y = F + Rc + Math.sin(a) * (Rc - 9.5);
    if (inside(x, y, 6) && free(x, y, 6.6)) add(x, y);
  }
  // Higher pins play higher notes
  for (const p of pins) p.deg = clamp(Math.round((fieldBot - p.y) / dy), 0, 14);

  const segs = [{ ax: LX, ay: yL, bx: LX, by: H - F, r: 0.7 }];
  const dividers = [];
  for (let k = 1; k < SLOTS; k++) {
    const x = F + slotW * k;
    segs.push({ ax: x, ay: H - F - SH, bx: x, by: H - F, r: 0.7 });
    dividers.push(x);
    pins.push({ x, y: H - F - SH, glow: 0, cd: 0, deg: 1 });
  }
  return {
    H,
    Rc,
    yL,
    slotW,
    pins,
    mills,
    segs,
    dividers,
    flap: { ax: LX, ay: yL, bx: 100 - F, by: yL - 5 },
    tip0: H - F - 6,
    laneX: (LX + 100 - F) / 2,
  };
}

export default {
  id: 'pachinko',
  label: 'Pinball board',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 42V20a15 15 0 0 1 30 0v22z" opacity=".45"/><path d="M33 42V22" opacity=".45"/><path d="M15 34v8M21 34v8M27 34v8" opacity=".45"/><circle cx="17" cy="21" r=".6"/><circle cx="24" cy="17" r=".6"/><circle cx="20.5" cy="27" r=".6"/><circle cx="27.5" cy="25" r=".6"/><circle cx="24" cy="30" r="3"/><path d="M36 42v4"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const ping = makePing();

    let B = null;
    let s = 1;
    let ox = 0;
    let oy = 0;
    let aspect = 0;
    let deskImg = null;
    let boardImg = null;
    let glassImg = null;
    let ballImg = null;
    const balls = [];
    const lit = new Array(SLOTS).fill(0); // Brightness of each slot
    const litCount = new Array(SLOTS).fill(0);
    let spawned = 0;
    let landed = 0;
    let tip = 0; // Top of the plunger (board y)
    let pull = 0;
    let grab = null; // Pointer currently pulling the plunger
    let auto = null; // Automatic pull and release after a tap
    let kick = 0; // Bounce of the plunger head after release
    let shake = { x: 0, y: 0, vx: 0, vy: 0 };
    let removeHint = null;
    let finished = false;
    let doneTimer = 0;
    let lastTick = 0;
    let roll = null;
    let rollLevel = 0;
    const gestures = new Map();
    let dirty = true;

    /* ---------- Layout ---------- */

    const layout = () => {
      const aw = v.w - 24;
      const ah = v.h - TOP - BOTTOM;
      // Portrait looks more like a pinball board; the board widens only when a landscape phone is too short
      let a = 0.66;
      const sTarget = Math.min(aw / 100, 3.4);
      if (ah / (100 / a + 12) < sTarget) a = clamp(100 / (ah / sTarget - 12), 0.66, 1.35);
      if (Math.abs(a - aspect) > 1e-3) {
        const oldH = B?.H;
        aspect = a;
        B = buildBoard(a);
        tip = B.tip0;
        if (oldH) {
          for (const b of balls) {
            b.y = (b.y / oldH) * B.H;
            if (b.slot >= 0) b.y = Math.min(b.y, B.H - F - RB);
          }
        }
      }
      s = Math.min(aw / 100, ah / (B.H + 12));
      ox = (v.w - 100 * s) / 2;
      oy = TOP + (ah - (B.H + 12) * s) / 2;
      renderDesk();
      renderBoard();
      renderGlass();
      renderBall();
      dirty = true;
      if (removeHint) showHint();
    };

    const X = (u) => ox + u * s;
    const Y = (u) => oy + u * s;

    const offscreen = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(w * v.dpr);
      c.height = Math.ceil(h * v.dpr);
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      return [c, g];
    };

    const renderDesk = () => {
      const [c, g] = offscreen(v.w, v.h);
      g.fillStyle = '#1d1b19';
      g.fillRect(0, 0, v.w, v.h);
      const cx = X(50);
      const cy = Y(B.H * 0.4);
      const lamp = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(v.w, v.h) * 0.7);
      lamp.addColorStop(0, 'rgba(255,214,160,0.08)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      // Shadow of the board on the table
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.6)';
      g.shadowBlur = 26 * v.dpr;
      g.shadowOffsetY = 12 * v.dpr;
      g.beginPath();
      g.roundRect(X(0), Y(0), 100 * s, B.H * s, 6 * s);
      g.fillStyle = '#000';
      g.fill();
      g.restore();
      deskImg = c;
    };

    // Path of the rounded top (inner edge of the board)
    const fieldPath = (g, inset = 0) => {
      const { H, Rc } = B;
      const l = F + inset;
      const r = 100 - F - inset;
      const t = F + inset;
      const rc = Rc - inset;
      g.beginPath();
      g.moveTo(X(l), Y(H - F));
      g.lineTo(X(l), Y(t + rc));
      g.arc(X(l + rc), Y(t + rc), rc * s, Math.PI, Math.PI * 1.5);
      g.lineTo(X(r - rc), Y(t));
      g.arc(X(r - rc), Y(t + rc), rc * s, Math.PI * 1.5, TAU);
      g.lineTo(X(r), Y(H - F));
      g.closePath();
    };

    const renderBoard = () => {
      const [c, g] = offscreen(v.w, v.h);
      const { H } = B;
      const rnd = seeded(3);

      // Frame: honey-colored maple with wood grain and bevels
      g.beginPath();
      g.roundRect(X(0), Y(0), 100 * s, H * s, 6 * s);
      const wood = g.createLinearGradient(X(0), Y(0), X(100), Y(H));
      wood.addColorStop(0, '#9a6a3d');
      wood.addColorStop(0.5, '#7d522c');
      wood.addColorStop(1, '#5e3c20');
      g.fillStyle = wood;
      g.fill();
      g.save();
      g.clip();
      for (let i = 0; i < 70; i++) {
        const x = X(rnd() * 100);
        g.beginPath();
        g.moveTo(x, Y(0));
        g.bezierCurveTo(x + rnd() * 8 - 4, Y(H * 0.3), x + rnd() * 8 - 4, Y(H * 0.7), x + rnd() * 6 - 3, Y(H));
        g.strokeStyle = rnd() < 0.5 ? 'rgba(60,30,10,0.18)' : 'rgba(255,220,170,0.06)';
        g.lineWidth = rnd() * 1.6 + 0.4;
        g.stroke();
      }
      g.restore();
      g.beginPath();
      g.roundRect(X(0) + 1, Y(0) + 1, 100 * s - 2, H * s - 2, 6 * s);
      g.strokeStyle = 'rgba(255,228,190,0.25)';
      g.lineWidth = 1.5;
      g.stroke();

      // Board face: deep teal lacquer lit from above
      fieldPath(g);
      const paint = g.createLinearGradient(0, Y(0), 0, Y(H));
      paint.addColorStop(0, '#24403b');
      paint.addColorStop(1, '#16282a');
      g.fillStyle = paint;
      g.fill();
      g.save();
      fieldPath(g);
      g.clip();
      const glow = g.createRadialGradient(X(45), Y(H * 0.3), 0, X(45), Y(H * 0.3), H * s * 0.7);
      glow.addColorStop(0, 'rgba(255,226,180,0.1)');
      glow.addColorStop(1, 'rgba(0,0,0,0.2)');
      g.fillStyle = glow;
      g.fillRect(X(0), Y(0), 100 * s, H * s);
      // Hand-drawn star and circle decorations
      for (let i = 0; i < 26; i++) {
        const x = 8 + rnd() * 78;
        const y = F + 6 + rnd() * (H - SH - 18);
        g.beginPath();
        g.arc(X(x), Y(y), (0.3 + rnd() * 0.6) * s, 0, TAU);
        g.fillStyle = `rgba(240,214,160,${0.06 + rnd() * 0.08})`;
        g.fill();
      }
      for (const m of B.mills) {
        g.beginPath();
        g.arc(X(m.x), Y(m.y), 10.5 * s, 0, TAU);
        g.strokeStyle = 'rgba(240,214,160,0.12)';
        g.lineWidth = s * 0.5;
        g.setLineDash([s * 1.2, s * 1.4]);
        g.stroke();
        g.setLineDash([]);
        g.beginPath();
        g.arc(X(m.x), Y(m.y), 6 * s, 0, TAU);
        g.fillStyle = 'rgba(0,0,0,0.12)';
        g.fill();
      }
      // Slots: recessed pockets
      for (let k = 0; k < SLOTS; k++) {
        const x0 = F + B.slotW * k;
        const pg = g.createLinearGradient(0, Y(H - F - SH), 0, Y(H - F));
        pg.addColorStop(0, 'rgba(0,0,0,0.05)');
        pg.addColorStop(1, 'rgba(0,0,0,0.45)');
        g.fillStyle = pg;
        g.fillRect(X(x0), Y(H - F - SH), B.slotW * s, SH * s);
      }
      // Launch lane: metal rail
      const lane = g.createLinearGradient(X(LX), 0, X(100 - F), 0);
      lane.addColorStop(0, 'rgba(0,0,0,0.35)');
      lane.addColorStop(0.5, 'rgba(0,0,0,0.15)');
      lane.addColorStop(1, 'rgba(0,0,0,0.35)');
      g.fillStyle = lane;
      g.fillRect(X(LX), Y(B.yL), (100 - F - LX) * s, (H - F - B.yL) * s);
      g.restore();

      // Metal guide rail along the top arc
      fieldPath(g, 0.4);
      g.strokeStyle = 'rgba(210,200,185,0.55)';
      g.lineWidth = Math.max(1, s * 0.5);
      g.stroke();
      // Inner walls and dividers
      for (const sg of B.segs) {
        g.beginPath();
        g.moveTo(X(sg.ax), Y(sg.ay));
        g.lineTo(X(sg.bx), Y(sg.by));
        g.lineCap = 'round';
        g.strokeStyle = '#6b4628';
        g.lineWidth = sg.r * 2 * s;
        g.stroke();
        g.strokeStyle = 'rgba(255,220,170,0.3)';
        g.lineWidth = Math.max(0.6, sg.r * 0.6 * s);
        g.beginPath();
        g.moveTo(X(sg.ax) - sg.r * 0.4 * s, Y(sg.ay));
        g.lineTo(X(sg.bx) - sg.r * 0.4 * s, Y(sg.by));
        g.stroke();
      }
      // Pins: brass, with shadows
      for (const p of B.pins) {
        g.beginPath();
        g.arc(X(p.x) + s * 0.35, Y(p.y) + s * 0.55, PR * s * 1.1, 0, TAU);
        g.fillStyle = 'rgba(0,0,0,0.4)';
        g.fill();
      }
      for (const p of B.pins) {
        const x = X(p.x);
        const y = Y(p.y);
        const pg = g.createRadialGradient(x - PR * s * 0.35, y - PR * s * 0.35, 0, x, y, PR * s);
        pg.addColorStop(0, '#fff1c8');
        pg.addColorStop(0.45, '#c9a35a');
        pg.addColorStop(1, '#6e5124');
        g.beginPath();
        g.arc(x, y, PR * s, 0, TAU);
        g.fillStyle = pg;
        g.fill();
      }
      // Lamp sockets (when unlit)
      for (let k = 0; k < SLOTS; k++) {
        const x = X(F + B.slotW * (k + 0.5));
        const y = Y(H - F / 2);
        g.beginPath();
        g.arc(x, y, 1.5 * s, 0, TAU);
        g.fillStyle = '#2a1b10';
        g.fill();
        g.beginPath();
        g.arc(x, y, 1.1 * s, 0, TAU);
        g.fillStyle = SLOT_COLORS[k] + '40';
        g.fill();
      }
      // Tray for balls at the bottom
      g.beginPath();
      g.roundRect(X(56), Y(H + 1.5), 30 * s, 5 * s, 2.5 * s);
      g.fillStyle = '#2b2620';
      g.fill();
      g.strokeStyle = 'rgba(255,228,190,0.08)';
      g.lineWidth = 1;
      g.stroke();
      boardImg = c;
    };

    const renderGlass = () => {
      const [c, g] = offscreen(v.w, v.h);
      g.save();
      fieldPath(g);
      g.clip();
      const sheen = g.createLinearGradient(X(0), Y(0), X(100), Y(B.H * 0.8));
      sheen.addColorStop(0, 'rgba(255,255,255,0.07)');
      sheen.addColorStop(0.18, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.32, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.36, 'rgba(255,250,240,0.06)');
      sheen.addColorStop(0.42, 'rgba(255,250,240,0.015)');
      sheen.addColorStop(0.45, 'rgba(255,250,240,0.05)');
      sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = sheen;
      g.fillRect(X(0), Y(0), 100 * s, B.H * s);
      g.restore();
      fieldPath(g);
      g.strokeStyle = 'rgba(0,0,0,0.35)';
      g.lineWidth = Math.max(1, s * 0.6);
      g.stroke();
      glassImg = c;
    };

    const renderBall = () => {
      const r = RB * s;
      const S = r * 2 + 4;
      const [c, g] = offscreen(S, S);
      g.translate(S / 2, S / 2);
      g.beginPath();
      g.arc(0, 0, r, 0, TAU);
      g.save();
      g.clip();
      const sky = g.createLinearGradient(0, -r, 0, r);
      sky.addColorStop(0, '#6d675e');
      sky.addColorStop(0.45, '#ebe4d6');
      sky.addColorStop(0.52, '#3d4744');
      sky.addColorStop(0.8, '#5c6a66');
      sky.addColorStop(1, '#1c2624');
      g.fillStyle = sky;
      g.fillRect(-r, -r, r * 2, r * 2);
      const rim = g.createRadialGradient(-r * 0.2, -r * 0.25, r * 0.2, 0, 0, r);
      rim.addColorStop(0, 'rgba(0,0,0,0)');
      rim.addColorStop(1, 'rgba(0,0,0,0.6)');
      g.fillStyle = rim;
      g.fillRect(-r, -r, r * 2, r * 2);
      g.restore();
      g.beginPath();
      g.arc(-r * 0.35, -r * 0.4, r * 0.22, 0, TAU);
      g.fillStyle = 'rgba(255,252,244,0.95)';
      g.fill();
      ballImg = { c, S };
    };

    layout();
    const offResize = v.onResize(layout);

    const knob = () => [X(B.laneX), Y(B.H + 4 + pull)];
    const showHint = () => {
      removeHint?.();
      const [kx, ky] = knob();
      removeHint = api.hint({ x: kx, y: ky, toX: kx, toY: ky + PULL * s });
    };
    showHint();

    /* ---------- Physics ---------- */

    const knock = (gain) => {
      const now = performance.now();
      if (now - lastTick < 30) return;
      lastTick = now;
      api.sfx.tick({ pitch: 0.75, gain });
    };

    const bounce = (b, nx, ny, e, sound) => {
      const vn = b.vx * nx + b.vy * ny;
      if (vn >= 0) return 0;
      b.vx -= (1 + e) * vn * nx;
      b.vy -= (1 + e) * vn * ny;
      // A little friction
      const tx = -ny;
      const ty = nx;
      const vt = b.vx * tx + b.vy * ty;
      b.vx -= vt * 0.02 * tx;
      b.vy -= vt * 0.02 * ty;
      if (sound && -vn > 45) knock(clamp(-vn / 400, 0.05, 0.35));
      return -vn;
    };

    const capsule = (b, sg) => {
      const ex = sg.bx - sg.ax;
      const ey = sg.by - sg.ay;
      const t = clamp(((b.x - sg.ax) * ex + (b.y - sg.ay) * ey) / (ex * ex + ey * ey), 0, 1);
      const cx = sg.ax + ex * t;
      const cy = sg.ay + ey * t;
      const dx = b.x - cx;
      const dy = b.y - cy;
      const d = Math.hypot(dx, dy) || 1e-6;
      const min = RB + sg.r;
      if (d >= min) return;
      b.x = cx + (dx / d) * min;
      b.y = cy + (dy / d) * min;
      bounce(b, dx / d, dy / d, 0.35, true);
    };

    const hitPin = (b, p, now) => {
      const dx = b.x - p.x;
      const dy = b.y - p.y;
      const min = RB + PR;
      if (Math.abs(dx) > min || Math.abs(dy) > min) return;
      const d2 = dx * dx + dy * dy;
      if (d2 >= min * min) return;
      const d = Math.sqrt(d2) || 1e-6;
      b.x = p.x + (dx / d) * min;
      b.y = p.y + (dy / d) * min;
      const vn = bounce(b, dx / d, dy / d, 0.5, false);
      if (vn > 14 && now - p.cd > 60) {
        p.cd = now;
        p.glow = 1;
        ping(p.deg, Math.min(1, (vn / 160) ** 0.8));
      }
    };

    const hitMill = (b, m, now) => {
      const R = 3.1;
      const dx = b.x - m.x;
      const dy = b.y - m.y;
      const d = Math.hypot(dx, dy) || 1e-6;
      if (d >= R + RB) return;
      const nx = dx / d;
      const ny = dy / d;
      b.x = m.x + nx * (R + RB);
      b.y = m.y + ny * (R + RB);
      const vn = bounce(b, nx, ny, 0.35, false);
      // Windmill blades and the ball exchange a bit of tangential velocity
      const tx = -ny;
      const ty = nx;
      const vt = b.vx * tx + b.vy * ty;
      const u = m.w * R;
      m.w += ((vt - u) * 0.5) / R;
      const nvt = lerp(vt, u, 0.4);
      b.vx += (nvt - vt) * tx;
      b.vy += (nvt - vt) * ty;
      if (vn > 10 && now - m.cd > 70) {
        m.cd = now;
        api.sfx.tick({ pitch: 1.9, gain: clamp(vn / 300, 0.08, 0.3) });
      }
    };

    const inLane = (b) => b.x > LX + 0.3;

    const land = (b) => {
      if (b.slot >= 0) return;
      const k = clamp(Math.floor((b.x - F) / B.slotW), 0, SLOTS - 1);
      b.slot = k;
      landed++;
      litCount[k]++;
      lit[k] = 1.6;
      api.sfx.note(landed - 1, { gain: 0.9 });
      api.haptic(12);
      if (landed >= BALLS && !finished) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 450);
      }
    };

    const step = (dt, now) => {
      const { H, Rc } = B;
      const S = 10;
      const h = dt / S;
      rollLevel = 0;
      for (let st = 0; st < S; st++) {
        for (const b of balls) {
          b.vy += GRAV * h;
          b.x += b.vx * h;
          b.y += b.vy * h;

          // Top: two rounded corners + a flat top
          if (b.y < F + Rc) {
            const cl = F + Rc;
            const cr = 100 - F - Rc;
            const cx = b.x < cl ? cl : b.x > cr ? cr : null;
            if (cx != null) {
              const dx = b.x - cx;
              const dy = b.y - (F + Rc);
              const d = Math.hypot(dx, dy) || 1e-6;
              if (d > Rc - RB) {
                b.x = cx + (dx / d) * (Rc - RB);
                b.y = F + Rc + (dy / d) * (Rc - RB);
                const vn = bounce(b, -dx / d, -dy / d, 0.12, false);
                if (vn < 30) rollLevel = Math.max(rollLevel, Math.hypot(b.vx, b.vy));
              }
            } else if (b.y < F + RB) {
              b.y = F + RB;
              bounce(b, 0, 1, 0.2, true);
            }
          }
          if (b.x < F + RB) {
            b.x = F + RB;
            bounce(b, 1, 0, 0.35, true);
          }
          if (b.x > 100 - F - RB) {
            b.x = 100 - F - RB;
            const vn = bounce(b, -1, 0, 0.2, false);
            if (vn < 30 && b.y > F + Rc) rollLevel = Math.max(rollLevel, Math.abs(b.vy) * 0.6);
          }
          // The floor is the plunger head in the launch lane and the board bottom elsewhere
          const floor = inLane(b) ? tip : H - F;
          if (b.y > floor - RB) {
            b.y = floor - RB;
            const vn = bounce(b, 0, -1, inLane(b) ? 0.15 : 0.3, true);
            if (vn < 25) {
              b.vx *= 0.97;
              rollLevel = Math.max(rollLevel, Math.abs(b.vx) * 0.5);
            }
          }
          for (const sg of B.segs) capsule(b, sg);
          // One-way flap: falling balls bounce back onto the board, rising balls pass through
          const f = B.flap;
          if (b.vy > 0 && b.x > LX - RB && b.y < f.ay + RB) {
            const ex = f.bx - f.ax;
            const ey = f.by - f.ay;
            const len = Math.hypot(ex, ey);
            const nx = ey / len;
            const ny = -ex / len;
            const sd = (b.x - f.ax) * nx + (b.y - f.ay) * ny;
            const along = ((b.x - f.ax) * ex + (b.y - f.ay) * ey) / len;
            if (sd < RB && sd > -RB && along > -RB && along < len + RB) {
              b.x += (RB - sd) * nx;
              b.y += (RB - sd) * ny;
              bounce(b, nx, ny, 0.3, true);
            }
          }
          for (const p of B.pins) hitPin(b, p, now);
          for (const m of B.mills) hitMill(b, m, now);
          if (b.y > H - F - SH + RB * 0.6 && b.x < LX) land(b);
        }
        // Ball-to-ball collisions
        for (let i = 0; i < balls.length; i++) {
          for (let j = i + 1; j < balls.length; j++) {
            const a = balls[i];
            const c = balls[j];
            const dx = c.x - a.x;
            const dy = c.y - a.y;
            const d2 = dx * dx + dy * dy;
            if (d2 >= 4 * RB * RB) continue;
            const d = Math.sqrt(d2) || 1e-6;
            const nx = dx / d;
            const ny = dy / d;
            const ov = (2 * RB - d) / 2;
            a.x -= nx * ov;
            a.y -= ny * ov;
            c.x += nx * ov;
            c.y += ny * ov;
            const vn = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
            if (vn < 0) {
              const j2 = -(1 + 0.6) * vn * 0.5;
              a.vx -= j2 * nx;
              a.vy -= j2 * ny;
              c.vx += j2 * nx;
              c.vy += j2 * ny;
              if (-vn > 25) api.sfx.click({ pitch: 1.3, gain: clamp(-vn / 300, 0.05, 0.3) });
            }
          }
        }
      }
      // Give a gentle push to a ball stuck between two pins for too long
      for (const b of balls) {
        const sp = Math.hypot(b.vx, b.vy);
        const resting = b.slot >= 0 || (inLane(b) && b.y > tip - RB - 1.5);
        b.still = !resting && sp < 6 ? b.still + dt : 0;
        if (b.still > 0.6) {
          b.vx += (Math.random() < 0.5 ? -1 : 1) * rand(25, 45);
          b.vy -= 30;
          b.still = 0;
        }
      }
    };

    const loaded = () => balls.find((b) => inLane(b) && b.y > tip - RB - 1.5 && b.y > B.yL);
    const laneEmpty = () => !balls.some((b) => inLane(b) && b.y > B.yL - 2);

    const spawn = () => {
      if (spawned >= BALLS || !laneEmpty()) return;
      spawned++;
      balls.push({ x: B.laneX, y: tip - RB - 9, vx: 0, vy: 0, slot: -1, still: 0 });
      api.sfx.click({ pitch: 0.9, gain: 0.25 });
    };

    const launch = (f) => {
      const b = loaded();
      const top = F + B.Rc;
      const vmin = Math.sqrt(2 * GRAV * (B.tip0 - top));
      tip = B.tip0;
      kick = 1;
      spring(0.4 + f * 0.6);
      api.haptic(16);
      if (!b) return;
      b.y = B.tip0 - RB;
      b.vy = -vmin * (0.86 + 0.58 * f);
      b.vx = 0;
    };

    // Knocking the board jolts balls in flight
    const nudge = (dx, dy) => {
      const k = Math.hypot(dx, dy) || 1;
      const ux = dx / k;
      const uy = dy / k;
      if (!reducedMotion) {
        shake.vx += ux * 120;
        shake.vy += uy * 120;
      }
      for (const b of balls) {
        if (b.slot >= 0) continue;
        b.vx += ux * 45 + rand(-10, 10);
        b.vy += uy * 30 - 25;
      }
      for (const p of B.pins) if (Math.random() < 0.08) p.glow = 0.5;
      api.sfx.thud({ pitch: 1.1, gain: 0.5 });
      api.haptic(10);
    };

    /* ---------- Interaction ---------- */

    const toBoard = (p) => [(p.x - ox) / s, (p.y - oy) / s];
    const onPlunger = (p) => {
      const [x, y] = toBoard(p);
      return (x > 80 && y > B.H - 30) || (x > 70 && y > B.H - 2);
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        removeHint?.();
        removeHint = null;
        if (onPlunger(p) && !grab && !auto) {
          grab = { id: p.id, y0: p.y - pull * s, moved: false, last: 0 };
          return;
        }
        gestures.set(p.id, { x: p.x, y: p.y, t: performance.now() });
      },
      move(p, held) {
        if (!held) return;
        if (grab && grab.id === p.id) {
          const np = clamp((p.y - grab.y0) / s, 0, PULL);
          if (np > 0.6) grab.moved = true;
          // Clicks as the spring compresses
          if (Math.floor(np) !== Math.floor(pull) && np > pull) api.sfx.tick({ pitch: 1.6 + np * 0.12, gain: 0.12 });
          pull = np;
          tip = B.tip0 + pull;
        }
      },
      up(p) {
        if (grab && grab.id === p.id) {
          const f = pull / PULL;
          const moved = grab.moved;
          grab = null;
          if (!moved) {
            auto = { t: 0, to: rand(0.5, 0.95) * PULL };
          } else {
            pull = 0;
            launch(f);
          }
          return;
        }
        const gst = gestures.get(p.id);
        if (!gst) return;
        gestures.delete(p.id);
        const dx = p.x - gst.x;
        const dy = p.y - gst.y;
        if (Math.hypot(dx, dy) < 8) {
          if (loaded() && !auto && !grab) auto = { t: 0, to: rand(0.5, 0.95) * PULL };
          else nudge(rand(-1, 1), -0.4);
        } else {
          nudge(dx, dy);
        }
      },
    });

    /* ---------- Drawing ---------- */

    const drawMill = (m) => {
      const x = X(m.x);
      const y = Y(m.y);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(m.a);
      for (let k = 0; k < 4; k++) {
        ctx.rotate(TAU / 4);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(3.4 * s, -0.4 * s, 3.2 * s, -2.2 * s);
        ctx.lineTo(0.6 * s, -0.5 * s);
        ctx.closePath();
        ctx.fillStyle = k % 2 ? '#d98f86' : '#e6b17e';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.25)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, 0.9 * s, 0, TAU);
      ctx.fillStyle = '#c9a35a';
      ctx.fill();
    };

    const drawBall = (bx, by) => {
      const x = X(bx);
      const y = Y(by);
      const S = ballImg.S;
      ctx.beginPath();
      ctx.arc(x + s * 0.5, y + s * 0.8, RB * s, 0, TAU);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
      ctx.drawImage(ballImg.c, x - S / 2, y - S / 2, S, S);
    };

    const drawPlunger = () => {
      const { H } = B;
      const hx0 = X(LX + 0.7);
      const hw = (100 - F - LX - 0.7) * s;
      const ty = Y(tip - kick * 1.6);
      // Spring: from the plunger head to the board bottom, compressed when pulled down
      const top = ty + s * 1.4;
      const bot = Y(H - F);
      const n = 9;
      ctx.beginPath();
      for (let i = 0; i <= n * 2; i++) {
        const yy = lerp(top, bot, i / (n * 2));
        const xx = X(B.laneX) + (i % 2 ? 1 : -1) * hw * 0.32;
        i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy);
      }
      ctx.strokeStyle = '#b7ada0';
      ctx.lineWidth = Math.max(1, s * 0.35);
      ctx.stroke();
      // Plunger head
      ctx.beginPath();
      ctx.roundRect(hx0 + 1, ty, hw - 2, s * 1.4, s * 0.4);
      ctx.fillStyle = '#c9a35a';
      ctx.fill();
    };

    // Rod and knob sticking out below the board
    const drawKnob = () => {
      const bot = Y(B.H - F);
      const [kx, ky] = knob();
      ctx.beginPath();
      ctx.moveTo(kx, bot);
      ctx.lineTo(kx, ky);
      ctx.strokeStyle = '#a69d90';
      ctx.lineWidth = Math.max(2, s * 0.7);
      ctx.stroke();
      const kr = 2.6 * s;
      const kg = ctx.createRadialGradient(kx - kr * 0.35, ky - kr * 0.35, 0, kx, ky, kr);
      kg.addColorStop(0, '#f2b6a8');
      kg.addColorStop(0.5, '#c4675a');
      kg.addColorStop(1, '#5e2a22');
      ctx.beginPath();
      ctx.arc(kx, ky, kr, 0, TAU);
      ctx.fillStyle = kg;
      ctx.fill();
    };

    const draw = () => {
      const { H } = B;
      ctx.drawImage(deskImg, 0, 0, v.w, v.h);
      ctx.save();
      ctx.translate(shake.x, shake.y);
      ctx.drawImage(boardImg, 0, 0, v.w, v.h);

      ctx.save();
      fieldPath(ctx);
      ctx.clip();
      // Lit slots
      for (let k = 0; k < SLOTS; k++) {
        const on = Math.min(1, lit[k]) * (litCount[k] ? 1 : 0);
        if (on <= 0) continue;
        const x0 = X(F + B.slotW * k);
        const gy = ctx.createLinearGradient(0, Y(H - F - SH), 0, Y(H - F));
        gy.addColorStop(0, SLOT_COLORS[k] + '00');
        gy.addColorStop(1, SLOT_COLORS[k] + Math.round(0x78 * on).toString(16).padStart(2, '0'));
        ctx.fillStyle = gy;
        ctx.fillRect(x0, Y(H - F - SH), B.slotW * s, SH * s);
      }
      // Pins flash briefly after a hit
      for (const p of B.pins) {
        if (p.glow <= 0) continue;
        ctx.beginPath();
        ctx.arc(X(p.x), Y(p.y), PR * s * (1 + p.glow * 1.6), 0, TAU);
        ctx.fillStyle = `rgba(255,236,190,${0.4 * p.glow})`;
        ctx.fill();
      }
      for (const m of B.mills) drawMill(m);
      drawPlunger();
      for (const b of balls) drawBall(b.x, b.y);
      // Flap
      const f = B.flap;
      ctx.beginPath();
      ctx.moveTo(X(f.ax), Y(f.ay));
      ctx.lineTo(X(f.bx), Y(f.by));
      ctx.strokeStyle = '#c9a35a';
      ctx.lineWidth = Math.max(1.2, s * 0.45);
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
      ctx.drawImage(glassImg, 0, 0, v.w, v.h);
      drawKnob();

      // Lamps along the bottom edge
      for (let k = 0; k < SLOTS; k++) {
        if (!litCount[k]) continue;
        const x = X(F + B.slotW * (k + 0.5));
        const y = Y(H - F / 2);
        const on = 0.75 + 0.25 * Math.min(1, lit[k]);
        const gl = ctx.createRadialGradient(x, y, 0, x, y, 5 * s);
        gl.addColorStop(0, SLOT_COLORS[k] + 'aa');
        gl.addColorStop(1, SLOT_COLORS[k] + '00');
        ctx.globalAlpha = on;
        ctx.fillStyle = gl;
        ctx.fillRect(x - 5 * s, y - 5 * s, 10 * s, 10 * s);
        ctx.beginPath();
        ctx.arc(x, y, 1.15 * s, 0, TAU);
        ctx.fillStyle = '#fff6e6';
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      // Unplayed balls in the tray
      for (let i = 0; i < BALLS - spawned; i++) drawBall(58.5 + i * 4.6, H + 4);
      ctx.restore();
    };

    /* ---------- Loop ---------- */

    const stopLoop = loop((dt, now) => {
      if (!roll && audioContext().state === 'running') roll = api.sfx.hiss({ type: 'lowpass', freq: 700, q: 0.7 });
      spawn();
      if (auto) {
        // Tap: pull down and release automatically
        auto.t += dt;
        const k = clamp(auto.t / 0.16, 0, 1);
        const np = auto.to * k;
        if (Math.floor(np) !== Math.floor(pull) && np > pull) api.sfx.tick({ pitch: 1.6 + np * 0.12, gain: 0.1 });
        pull = np;
        tip = B.tip0 + pull;
        if (k >= 1 && auto.t > 0.22) {
          const f = pull / PULL;
          pull = 0;
          auto = null;
          launch(f);
        }
      }
      step(dt, now);
      roll?.set(clamp(rollLevel / 260, 0, 0.5), 500 + rollLevel * 4);
      for (const p of B.pins) if (p.glow > 0) p.glow = Math.max(0, p.glow - dt / 0.25);
      for (const m of B.mills) {
        m.a += m.w * dt;
        m.w *= Math.exp(-dt * 1.1);
      }
      for (let k = 0; k < SLOTS; k++) if (lit[k] > 1) lit[k] = Math.max(1, lit[k] - dt * 1.5);
      kick = Math.max(0, kick - dt / 0.12);
      // Board knock: damped spring
      for (let n = Math.ceil(dt / 0.004), i = 0; i < n; i++) {
        const h = dt / n;
        shake.vx += (-shake.x * 900 - shake.vx * 30) * h;
        shake.vy += (-shake.y * 900 - shake.vy * 30) * h;
        shake.x += shake.vx * h;
        shake.y += shake.vy * h;
      }
      // Skip redrawing when nothing is moving
      const busy =
        auto || grab || kick > 0 || Math.abs(shake.x) + Math.abs(shake.vx) > 0.02 ||
        balls.some((b) => Math.abs(b.vx) + Math.abs(b.vy) > 1) ||
        B.pins.some((p) => p.glow > 0) || B.mills.some((m) => Math.abs(m.w) > 0.01) || lit.some((l) => l > 1);
      if (!busy && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      removeHint?.();
      roll?.stop();
      v.destroy();
    };
  },
};
