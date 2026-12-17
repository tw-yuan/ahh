import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, seeded, reducedMotion, safeInsets, audioContext, audioOut } from '../kit.js';
import { World, Vec2, Polygon, Chain, Edge } from '../../vendor/planck-1.5.1.mjs';

// Frozen jelly and crushed ice: a glass holds colorful frozen jelly cubes and ice cubes. Tap one and it cracks into pieces with a "crunch", spraying ice crystals;
// more taps make smaller pieces, and you can hold and drag to keep smashing. Once everything is crushed into ice crystals, the glass lights up softly.

const TOP = 76;
const GRAV = 26;
const STEP = 1 / 120;
const IN_B = 1.85; // Inner half-width at the bottom of the glass (world units)
const IN_T = 2.1; // Half-width at the rim
const IN_H = 3.9; // Inner height of the glass
const SMALL = 0.34; // Pieces smaller than this area shatter into ice crystals in one hit
const TAU = Math.PI * 2;

/* ---------- Custom synthesis ---------- */
let live = 0;
const AC = () => { const a = audioContext(); return a.state === 'running' ? a : null; };
const take = (sec) => { if (live >= 15) return false; live++; setTimeout(() => live--, sec * 1000 + 60); return true; };
let WN = null;
const white = (a) => {
  if (!WN || WN.sampleRate !== a.sampleRate) {
    WN = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = WN.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return WN;
};
function mode(a, t, f, tau, peak) {
  const o = a.createOscillator();
  o.frequency.value = f;
  const g = a.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.0015);
  g.gain.setTargetAtTime(0, t + 0.0015, tau);
  o.connect(g).connect(audioOut());
  o.start(t);
  o.stop(t + tau * 7 + 0.02);
}
function grain(a, t, f, q, peak, dur) {
  const s = a.createBufferSource();
  s.buffer = white(a);
  const fl = a.createBiquadFilter();
  fl.type = 'bandpass';
  fl.frequency.value = f;
  fl.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.0005);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.0005 + dur);
  s.connect(fl).connect(g).connect(audioOut());
  s.start(t, Math.random() * 0.8);
  s.stop(t + dur + 0.02);
}

/* ---------- Geometry ---------- */
const polyArea = (p) => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};
const centroid = (p) => {
  let cx = 0;
  let cy = 0;
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const c = a.x * b.y - b.x * a.y;
    s += c;
    cx += (a.x + b.x) * c;
    cy += (a.y + b.y) * c;
  }
  return { x: cx / (3 * s), y: cy / (3 * s) };
};
function clipHalf(poly, ox, oy, nx, ny) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = (a.x - ox) * nx + (a.y - oy) * ny;
    const fb = (b.x - ox) * nx + (b.y - oy) * ny;
    if (fa >= 0) out.push({ x: a.x, y: a.y, cut: a.cut });
    if (fa >= 0 !== fb >= 0) {
      const t = fa / (fa - fb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, cut: fa >= 0 ? true : a.cut });
    }
  }
  return out;
}
// Inner half-width of the glass at height y (negative y is up)
const halfW = (y) => lerp(IN_B, IN_T, clamp(-y / IN_H, 0, 1));

const JELLY = [
  [222, 96, 104],
  [236, 158, 70],
  [150, 192, 108],
  [168, 120, 196],
  [96, 160, 206],
];

function frostTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 80;
  const g = c.getContext('2d');
  for (let i = 0; i < 260; i++) {
    const r = Math.random();
    g.fillStyle = `rgba(255,255,255,${(0.15 + 0.5 * Math.random() ** 3).toFixed(3)})`;
    const s = r < 0.85 ? 1 : 2;
    g.fillRect(Math.random() * 80, Math.random() * 80, s, s);
  }
  return c;
}

export default {
  id: 'frozen-jelly',
  label: 'Frozen jelly',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 10l3 30a3 3 0 0 0 3 2.5h18a3 3 0 0 0 3-2.5l3-30" opacity=".45"/><rect x="14" y="26" width="9" height="9" rx="2"/><rect x="24.5" y="23" width="9" height="9" rx="2" transform="rotate(12 29 27.5)"/><path d="M19 15l2.5 3.5M27 11v4.5M33 16l-2.5 3" opacity=".7"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const frost = frostTex();
    const frostPat = ctx.createPattern(frost, 'repeat');

    const world = new World({ gravity: Vec2(0, GRAV) });
    const glassBody = world.createBody();
    {
      const pts = [];
      pts.push(Vec2(-IN_T, -IN_H));
      const r = 0.38;
      for (let i = 0; i <= 5; i++) {
        const a = Math.PI + (i / 5) * (Math.PI / 2);
        pts.push(Vec2(-IN_B + r + Math.cos(a) * r, -r - Math.sin(a) * r));
      }
      for (let i = 0; i <= 5; i++) {
        const a = Math.PI * 1.5 + (i / 5) * (Math.PI / 2);
        pts.push(Vec2(IN_B - r + Math.cos(a) * r, -r - Math.sin(a) * r));
      }
      pts.push(Vec2(IN_T, -IN_H));
      glassBody.createFixture(Chain(pts, false), { friction: 0.3 });
      glassBody.createFixture(Edge(Vec2(-IN_T - 0.3, -IN_H - 0.7), Vec2(IN_T + 0.3, -IN_H - 0.7)), { friction: 0.2 });
    }
    glassBody.setUserData({ glass: true });
    const floor = world.createBody();
    floor.createFixture(Edge(Vec2(-IN_T, 0), Vec2(IN_T, 0)), { friction: 0.4 });
    floor.setUserData({ heap: true });
    let floorLevel = 0;

    let S = 80;
    let ox = 0;
    let oy = 0;
    const sx = (x) => ox + x * S;
    const sy = (y) => oy + y * S;

    let pieces = [];
    let crystals = [];
    let flashes = [];
    let removeHint = null;
    let doneTimer = 0;
    let finished = false;
    let glow = 0;
    let acc = 0;
    let shake = 0;
    let time = 0;

    // Pile of crushed ice crystals (offscreen)
    const NC = 40;
    const H = new Float32Array(NC);
    const drawnH = new Float32Array(NC);
    const landed = [];
    let heapC = null;
    let heapG = null;
    let glassBack = null;
    let glassFront = null;

    /* ---------- Pieces ---------- */
    const makePiece = (poly, x, y, ang, kind, col, gen) => {
      const area = Math.abs(polyArea(poly));
      const body = world.createDynamicBody({ position: Vec2(x, y), angle: ang, angularDamping: 0.6, linearDamping: 0.1 });
      let pts = poly;
      if (pts.length > 12) pts = pts.filter((_, i) => i % Math.ceil(pts.length / 12) === 0);
      body.createFixture(Polygon(pts.map((p) => Vec2(p.x, p.y))), { density: kind === 'ice' ? 0.9 : 1.1, friction: kind === 'ice' ? 0.12 : 0.35, restitution: 0.15 });
      const pc = { body, poly, area, kind, col, gen, snd: 0, cool: 0, seed: rand(0, 1000), sgn: Math.sign(polyArea(poly)) };
      body.setUserData(pc);
      pieces.push(pc);
      return pc;
    };

    const cube = (s) => {
      const c = s * 0.16;
      const h = s / 2;
      const q = [
        [-h + c, -h], [h - c, -h], [h, -h + c], [h, h - c], [h - c, h], [-h + c, h], [-h, h - c], [-h, -h + c],
      ];
      return q.map(([x, y]) => ({ x: x * rand(0.94, 1.06), y: y * rand(0.94, 1.06), cut: false }));
    };

    // The first seven pieces: four jelly, three ice; simulate them settling first
    {
      const list = shuffle(['j', 'j', 'j', 'j', 'i', 'i', 'i']);
      const cols = shuffle(JELLY);
      let ci = 0;
      list.forEach((k, i) => {
        const s = rand(0.95, 1.12);
        const x = ((i % 3) - 1) * 1.15 + rand(-0.12, 0.12);
        const y = -0.7 - Math.floor(i / 3) * 1.25 - rand(0, 0.2);
        makePiece(cube(s), x, y, rand(-0.4, 0.4), k === 'i' ? 'ice' : 'jelly', k === 'i' ? null : cols[ci++ % cols.length], 0);
      });
      for (let i = 0; i < 420; i++) world.step(STEP);
    }
    const startArea = pieces.reduce((s, p) => s + p.area, 0);

    /* ---------- Layout ---------- */
    const renderGlass = () => {
      const dpr = v.dpr;
      const mk = () => {
        const c = document.createElement('canvas');
        c.width = Math.ceil(v.w * dpr);
        c.height = Math.ceil(v.h * dpr);
        const g = c.getContext('2d');
        g.scale(dpr, dpr);
        return [c, g];
      };
      const wall = 0.22;
      const base = 0.4;
      const outer = (g) => {
        g.beginPath();
        g.moveTo(sx(-IN_T - wall), sy(-IN_H - 0.05));
        g.lineTo(sx(-IN_B - wall), sy(-0.3));
        g.quadraticCurveTo(sx(-IN_B - wall), sy(base), sx(-IN_B + 0.4), sy(base));
        g.lineTo(sx(IN_B - 0.4), sy(base));
        g.quadraticCurveTo(sx(IN_B + wall), sy(base), sx(IN_B + wall), sy(-0.3));
        g.lineTo(sx(IN_T + wall), sy(-IN_H - 0.05));
      };
      const inner = (g) => {
        g.moveTo(sx(IN_T), sy(-IN_H - 0.05));
        g.lineTo(sx(IN_B), sy(-0.38));
        g.quadraticCurveTo(sx(IN_B), sy(0), sx(IN_B - 0.38), sy(0));
        g.lineTo(sx(-IN_B + 0.38), sy(0));
        g.quadraticCurveTo(sx(-IN_B), sy(0), sx(-IN_B), sy(-0.38));
        g.lineTo(sx(-IN_T), sy(-IN_H - 0.05));
      };
      // Back: shadow on the table, inner back wall of the glass
      const [bc, bg] = mk();
      bg.save();
      bg.filter = `blur(${S * 0.16}px)`;
      bg.fillStyle = 'rgba(0,0,0,0.5)';
      bg.beginPath();
      bg.ellipse(sx(0.1), sy(base + 0.05), (IN_B + 0.4) * S, 0.22 * S, 0, 0, TAU);
      bg.fill();
      bg.restore();
      bg.beginPath();
      bg.ellipse(sx(0), sy(-IN_H - 0.05), (IN_T + wall) * S, 0.32 * S, 0, Math.PI, TAU);
      bg.strokeStyle = 'rgba(220,235,240,0.16)';
      bg.lineWidth = 1.5;
      bg.stroke();
      outer(bg);
      bg.closePath();
      const back = bg.createLinearGradient(sx(-IN_T), 0, sx(IN_T), 0);
      back.addColorStop(0, 'rgba(190,215,225,0.09)');
      back.addColorStop(0.5, 'rgba(190,215,225,0.04)');
      back.addColorStop(1, 'rgba(190,215,225,0.08)');
      bg.fillStyle = back;
      bg.fill();
      glassBack = bc;

      // Front: thick glass wall, bottom, rim and reflections
      const [fc, fg] = mk();
      fg.beginPath();
      outer(fg);
      inner(fg);
      fg.closePath();
      const wg = fg.createLinearGradient(sx(-IN_T - wall), 0, sx(IN_T + wall), 0);
      wg.addColorStop(0, 'rgba(225,240,245,0.32)');
      wg.addColorStop(0.06, 'rgba(225,240,245,0.12)');
      wg.addColorStop(0.94, 'rgba(225,240,245,0.12)');
      wg.addColorStop(1, 'rgba(225,240,245,0.28)');
      fg.fillStyle = wg;
      fg.fill('evenodd');
      fg.strokeStyle = 'rgba(235,245,250,0.4)';
      fg.lineWidth = 1.2;
      fg.stroke();
      // Bright refraction band at the bottom of the glass
      fg.beginPath();
      fg.ellipse(sx(0), sy(base * 0.55), (IN_B - 0.2) * S, base * 0.3 * S, 0, 0, TAU);
      fg.fillStyle = 'rgba(235,245,250,0.08)';
      fg.fill();
      // Rim: front edge
      fg.beginPath();
      fg.ellipse(sx(0), sy(-IN_H - 0.05), (IN_T + wall) * S, 0.32 * S, 0, 0, Math.PI);
      fg.strokeStyle = 'rgba(235,245,250,0.45)';
      fg.lineWidth = 2;
      fg.stroke();
      // Two vertical reflections on the front
      const band = (x0, w, a) => {
        const gr = fg.createLinearGradient(sx(x0), 0, sx(x0 + w), 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.5, `rgba(255,255,255,${a})`);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        fg.fillStyle = gr;
        fg.fillRect(sx(x0), sy(-IN_H + 0.25), w * S, (IN_H - 0.2) * S);
      };
      band(-1.55, 0.35, 0.16);
      band(-1.05, 0.12, 0.12);
      band(1.3, 0.25, 0.07);
      glassFront = fc;
    };

    const renderHeap = () => {
      const dpr = v.dpr;
      heapC = document.createElement('canvas');
      heapC.width = Math.ceil(IN_B * 2 * S * dpr);
      heapC.height = Math.ceil(IN_H * S * dpr);
      heapG = heapC.getContext('2d');
      heapG.scale(dpr, dpr);
      drawnH.fill(0);
      for (const c of landed) stamp(c);
    };

    const layout = () => {
      const ins = safeInsets();
      const bottom = v.h - Math.max(22, ins.bottom + 14);
      const availH = bottom - TOP;
      S = Math.min((v.w - 40) / 4.9, availH / 4.75, 105);
      ox = v.w / 2;
      oy = TOP + availH / 2 + 1.85 * S;
      renderGlass();
      renderHeap();
      if (removeHint) showHint();
    };

    const showHint = () => {
      removeHint?.();
      let best = null;
      for (const pc of pieces) if (!best || pc.body.getPosition().y < best.body.getPosition().y) best = pc;
      if (!best) return;
      const p = best.body.getPosition();
      removeHint = api.hint({ x: sx(p.x), y: sy(p.y) });
    };

    /* ---------- Ice crystal pile ---------- */
    const colOf = (x) => clamp(Math.floor(((x + IN_B) / (IN_B * 2)) * NC), 0, NC - 1);
    const stamp = (c) => {
      const g = heapG;
      const cw = (IN_B * 2 * S) / NC;
      const hh = IN_H * S;
      for (let k = 0; k < NC; k++) {
        if (H[k] <= drawnH[k]) continue;
        const y0 = hh - drawnH[k] * S;
        const y1 = hh - H[k] * S;
        const tint = c.col ?? [214, 230, 238];
        // Opaque base color; the whole pile is then drawn semi-transparent, so the columns show no seams
        g.fillStyle = `rgb(${(tint[0] + 3 * 150) >> 2},${(tint[1] + 3 * 166) >> 2},${(tint[2] + 3 * 176) >> 2})`;
        g.fillRect(k * cw - 0.5, y1, cw + 1, y0 - y1);
        drawnH[k] = H[k];
      }
      if (c.ghost) return;
      const x = (c.x + IN_B) * S;
      const y = hh + c.y * S;
      const r = c.s * S;
      g.save();
      g.translate(x, y);
      g.rotate(c.rot);
      g.fillStyle = c.col ? `rgba(${Math.min(255, c.col[0] + 40)},${Math.min(255, c.col[1] + 40)},${Math.min(255, c.col[2] + 40)},0.9)` : 'rgba(240,248,252,0.85)';
      g.beginPath();
      g.moveTo(0, -r);
      g.lineTo(r * 0.7, 0);
      g.lineTo(0, r);
      g.lineTo(-r * 0.7, 0);
      g.closePath();
      g.fill();
      g.restore();
    };
    const landCrystal = (c) => {
      const k = colOf(c.x);
      const cw = (IN_B * 2) / NC;
      H[k] += c.vol / cw;
      for (let it = 0; it < 4; it++) {
        for (let i = 0; i < NC - 1; i++) {
          const d = H[i] - H[i + 1];
          if (Math.abs(d) > 0.05) {
            const m = (Math.abs(d) - 0.05) / 2;
            H[i] -= Math.sign(d) * m;
            H[i + 1] += Math.sign(d) * m;
          }
        }
      }
      c.y = -H[k] + rand(0, 0.04);
      landed.push(c);
      stamp(c);
    };

    /* ---------- Smashing ---------- */
    const spray = (pc, at, n, all) => {
      const vol = (pc.area * 0.55) / Math.max(1, n);
      for (let i = 0; i < n; i++) {
        const a = rand(0, TAU);
        const sp = rand(1.5, 5);
        crystals.push({
          x: at.x + rand(-0.2, 0.2) * (all ? Math.sqrt(pc.area) : 0.5),
          y: at.y + rand(-0.2, 0.2) * (all ? Math.sqrt(pc.area) : 0.5),
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 2.5,
          s: rand(0.035, 0.075),
          rot: rand(0, TAU),
          vr: rand(-12, 12),
          col: Math.random() < (pc.kind === 'jelly' ? 0.7 : 0) ? pc.col : null,
          vol: all ? vol : vol * 0.25,
          tw: rand(0, TAU),
        });
      }
    };

    const crunchSound = (size, x) => {
      api.haptic(size > 0.5 ? 16 : 10);
      const a = AC();
      if (!a || !take(0.45)) return;
      const t = a.currentTime;
      // C: granular crackle, with energy decaying over time
      const n = Math.round(10 + 14 * size);
      let e = 1;
      for (let i = 0; i < n; i++) {
        const dt = (i / n) * (0.05 + 0.1 * size) + Math.random() * 0.008;
        e *= 0.9;
        const amp = Math.min(1, 0.12 * Math.random() ** -0.8) * e;
        grain(a, t + dt, rand(1800, 7000), rand(4, 9), 0.55 * amp, rand(0.003, 0.012));
      }
      // High-pitched ting of the ice crystals
      for (let i = 0; i < 3; i++) mode(a, t + Math.random() * 0.07, rand(3000, 6000), rand(0.02, 0.05), rand(0.03, 0.06));
      // Resonance of the glass being jolted
      const f0 = 1250 + (x || 0) * 30;
      mode(a, t, f0, 0.09, 0.05);
      mode(a, t, f0 * 2.32, 0.05, 0.025);
      // Large pieces add a slightly heavy, muffled crack
      if (size > 0.4) {
        const o = a.createOscillator();
        o.frequency.setValueAtTime(210, t);
        o.frequency.exponentialRampToValueAtTime(90, t + 0.05);
        const g = a.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.3 * size, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
        o.connect(g).connect(audioOut());
        o.start(t);
        o.stop(t + 0.09);
      }
    };

    const destroy = (pc) => {
      world.destroyBody(pc.body);
      pieces.splice(pieces.indexOf(pc), 1);
    };

    const shatter = (pc, at) => {
      const p = pc.body.getPosition();
      spray(pc, at ?? { x: p.x, y: p.y }, Math.round(clamp(pc.area * 55, 8, 24) * (reducedMotion ? 0.6 : 1)), true);
      destroy(pc);
    };

    const smash = (pc, wp) => {
      const now = performance.now();
      if (now < pc.cool) return;
      const size = clamp(pc.area / 0.9, 0.15, 1);
      crunchSound(size, wp.x);
      shake = reducedMotion ? 0 : 0.6 * size;
      flashes.push({ x: wp.x, y: wp.y, t: 0, r: Math.sqrt(pc.area) * 0.7, seed: rand(0, 99) });
      if (pc.area < SMALL) {
        shatter(pc, wp);
      } else {
        // Split from the tap point with two cracks
        const body = pc.body;
        const pos = body.getPosition();
        const ang = body.getAngle();
        const vel = body.getLinearVelocity();
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const lx = c * (wp.x - pos.x) + s * (wp.y - pos.y);
        const ly = -s * (wp.x - pos.x) + c * (wp.y - pos.y);
        const a0 = rand(0, Math.PI);
        const a1 = a0 + rand(0.9, 2.2);
        let polys = [pc.poly];
        for (const a of [a0, a1]) {
          const nx = Math.cos(a);
          const ny = Math.sin(a);
          const next = [];
          for (const q of polys) {
            const A = clipHalf(q, lx, ly, nx, ny);
            const B = clipHalf(q, lx, ly, -nx, -ny);
            if (A.length >= 3) next.push(A);
            if (B.length >= 3) next.push(B);
          }
          polys = next;
        }
        destroy(pc);
        for (const q of polys) {
          const ar = Math.abs(polyArea(q));
          const cc = centroid(q);
          const wc = { x: pos.x + c * cc.x - s * cc.y, y: pos.y + s * cc.x + c * cc.y };
          if (ar < 0.07) {
            spray({ ...pc, area: ar }, wc, Math.round(clamp(ar * 60, 3, 8)), true);
            continue;
          }
          const local = q.map((p) => ({ x: p.x - cc.x, y: p.y - cc.y, cut: p.cut }));
          const np = makePiece(local, wc.x, wc.y, ang, pc.kind, pc.col, pc.gen + 1);
          const dx = wc.x - wp.x;
          const dy = wc.y - wp.y;
          const d = Math.hypot(dx, dy) || 1;
          np.body.setLinearVelocity(Vec2(vel.x + (dx / d) * 2.2, vel.y + (dy / d) * 2.2 - 1.5));
          np.body.setAngularVelocity(rand(-4, 4));
          np.cool = now + 120;
        }
        spray(pc, wp, Math.round(10 * (reducedMotion ? 0.6 : 1)), false);
      }
      // Shock wave: small fragments nearby shatter too
      for (const q of [...pieces]) {
        if (q.area >= SMALL * 0.6) continue;
        const p = q.body.getPosition();
        if (Math.hypot(p.x - wp.x, p.y - wp.y) < 0.6) shatter(q);
      }
    };

    const pick = (p) => {
      const wp = { x: (p.x - ox) / S, y: (p.y - oy) / S };
      const v2 = Vec2(wp.x, wp.y);
      for (const pc of pieces) {
        if (pc.body.getFixtureList().testPoint(v2)) return [pc, wp];
      }
      let best = null;
      let bd = 0.7;
      for (const pc of pieces) {
        const q = pc.body.getPosition();
        const d = Math.hypot(q.x - wp.x, q.y - wp.y) - Math.sqrt(pc.area) * 0.5;
        if (d < bd) {
          bd = d;
          best = pc;
        }
      }
      return best ? [best, best.body.getPosition()] : [null, wp];
    };

    let held = false;
    const offPointer = onPointer(v.canvas, {
      down(p) {
        held = true;
        removeHint?.();
        removeHint = null;
        const [pc, wp] = pick(p);
        if (pc) smash(pc, { x: wp.x, y: wp.y });
        else {
          // Tapping empty space: a light tap on the glass
          const a = AC();
          if (a && take(0.3)) {
            mode(a, a.currentTime, 2600, 0.08, 0.08);
            mode(a, a.currentTime, 2600 * 2.32, 0.04, 0.03);
          }
        }
      },
      move(p, isHeld) {
        if (!isHeld || !held) return;
        const wp = { x: (p.x - ox) / S, y: (p.y - oy) / S };
        const v2 = Vec2(wp.x, wp.y);
        for (const pc of [...pieces]) {
          if (pieces.includes(pc) && pc.body.getFixtureList().testPoint(v2)) {
            smash(pc, wp);
            break;
          }
        }
      },
      up() {
        held = false;
      },
    });

    /* ---------- Collision sounds: ice on glass "ting", ice on ice "clack" ---------- */
    const fresh = new Set();
    world.on('begin-contact', (c) => fresh.add(c));
    world.on('end-contact', (c) => fresh.delete(c));
    let lastSnd = 0;
    world.on('post-solve', (c, imp) => {
      if (!fresh.has(c)) return;
      fresh.delete(c);
      const ua = c.getFixtureA().getBody().getUserData();
      const ub = c.getFixtureB().getBody().getUserData();
      const ni = imp.normalImpulses;
      const jn = (ni[0] || 0) + (c.getManifold().pointCount > 1 ? ni[1] || 0 : 0);
      const now = performance.now();
      if (now - lastSnd < 25) return;
      if (ua?.heap || ub?.heap) return;
      const glass = ua?.glass || ub?.glass;
      const pc = ua?.glass ? ub : ua;
      if (!pc?.body) return;
      if (now - pc.snd < 100) return;
      const j = jn / pc.body.getMass();
      if (j < (glass ? 1.2 : 1.6)) return;
      pc.snd = now;
      lastSnd = now;
      const k = clamp((j - 1) / 6, 0, 1);
      const a = AC();
      if (!a || !take(0.3)) return;
      const t = a.currentTime;
      if (glass) {
        const f = rand(3200, 5200) * (pc.kind === 'ice' ? 1 : 0.85);
        mode(a, t, f, 0.06, 0.05 + 0.1 * k);
        mode(a, t, f * 1.0042, 0.05, 0.03 + 0.05 * k);
        mode(a, t, f * 2.1, 0.025, 0.02 + 0.03 * k);
        grain(a, t, 6000, 2, 0.05 + 0.1 * k, 0.004);
      } else {
        grain(a, t, rand(2500, 4500), 3, 0.08 + 0.2 * k, 0.008);
        mode(a, t, rand(1800, 2600), 0.012, 0.03 + 0.05 * k);
      }
    });

    /* ---------- Drawing ---------- */
    const drawPiece = (pc) => {
      const p = pc.body.getPosition();
      const ang = pc.body.getAngle();
      const poly = pc.poly;
      let r = 0;
      for (const q of poly) r = Math.max(r, Math.hypot(q.x, q.y));
      ctx.save();
      ctx.translate(sx(p.x), sy(p.y));
      ctx.rotate(ang);
      ctx.beginPath();
      poly.forEach((q, i) => (i ? ctx.lineTo(q.x * S, q.y * S) : ctx.moveTo(q.x * S, q.y * S)));
      ctx.closePath();
      const R = r * S;
      if (pc.kind === 'jelly') {
        const c = pc.col;
        const gr = ctx.createRadialGradient(-R * 0.2, -R * 0.25, R * 0.05, 0, 0, R * 1.05);
        gr.addColorStop(0, `rgba(${Math.min(255, c[0] + 60)},${Math.min(255, c[1] + 60)},${Math.min(255, c[2] + 60)},0.9)`);
        gr.addColorStop(0.55, `rgba(${c[0]},${c[1]},${c[2]},0.86)`);
        gr.addColorStop(1, `rgba(${c[0] * 0.62},${c[1] * 0.62},${c[2] * 0.62},0.92)`);
        ctx.fillStyle = gr;
      } else {
        const gr = ctx.createRadialGradient(0, 0, R * 0.1, 0, 0, R * 1.05);
        gr.addColorStop(0, 'rgba(250,252,255,0.62)');
        gr.addColorStop(0.5, 'rgba(214,232,242,0.34)');
        gr.addColorStop(1, 'rgba(226,240,248,0.5)');
        ctx.fillStyle = gr;
      }
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Frost on the surface
      ctx.fillStyle = frostPat;
      ctx.globalAlpha = pc.kind === 'jelly' ? 0.5 : 0.65;
      ctx.translate(pc.seed % 80, (pc.seed * 7) % 80);
      ctx.fillRect(-R * 2 - 80, -R * 2 - 80, R * 4 + 160, R * 4 + 160);
      ctx.translate(-(pc.seed % 80), -((pc.seed * 7) % 80));
      ctx.globalAlpha = 1;
      // White cracks inside the ice cubes
      if (pc.kind === 'ice') {
        const rng = seeded(Math.floor(pc.seed));
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
          let x = (rng() - 0.5) * R;
          let y = (rng() - 0.5) * R;
          ctx.moveTo(x, y);
          for (let k = 0; k < 3; k++) {
            x += (rng() - 0.5) * R * 0.6;
            y += (rng() - 0.5) * R * 0.6;
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
      // Frosty white edges; fresh fracture faces are whiter and rougher
      ctx.lineJoin = 'round';
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        ctx.beginPath();
        ctx.moveTo(a.x * S, a.y * S);
        ctx.lineTo(b.x * S, b.y * S);
        ctx.strokeStyle = a.cut ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.42)';
        ctx.lineWidth = a.cut ? 5 : 3.5;
        ctx.stroke();
      }
      ctx.restore();
      ctx.restore();
      // Highlight in screen coordinates (does not rotate)
      ctx.beginPath();
      ctx.ellipse(sx(p.x) - R * 0.32, sy(p.y) - R * 0.36, R * 0.22, R * 0.08, -0.6, 0, TAU);
      ctx.fillStyle = pc.kind === 'jelly' ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.6)';
      ctx.fill();
    };

    const draw = () => {
      v.clear();
      ctx.save();
      if (shake > 0) ctx.translate(rand(-1, 1) * shake * 2.5, rand(-1, 1) * shake * 2);
      ctx.drawImage(glassBack, 0, 0, v.w, v.h);
      ctx.save();
      // Contents are drawn only inside the glass
      ctx.beginPath();
      ctx.moveTo(sx(-IN_T), sy(-IN_H - 1.5));
      ctx.lineTo(sx(-IN_T), sy(-IN_H));
      ctx.lineTo(sx(-IN_B), sy(-0.3));
      ctx.lineTo(sx(-IN_B + 0.1), sy(0.02));
      ctx.lineTo(sx(IN_B - 0.1), sy(0.02));
      ctx.lineTo(sx(IN_B), sy(-0.3));
      ctx.lineTo(sx(IN_T), sy(-IN_H));
      ctx.lineTo(sx(IN_T), sy(-IN_H - 1.5));
      ctx.closePath();
      ctx.clip();
      ctx.globalAlpha = 0.82;
      ctx.drawImage(heapC, sx(-IN_B), sy(-IN_H), IN_B * 2 * S, IN_H * S);
      ctx.globalAlpha = 1;
      for (const pc of pieces) drawPiece(pc);
      ctx.restore();
      // Flying ice crystals
      for (const c of crystals) {
        const r = c.s * S;
        const tw = 0.6 + 0.4 * Math.sin(time * 18 + c.tw);
        ctx.save();
        ctx.translate(sx(c.x), sy(c.y));
        ctx.rotate(c.rot);
        ctx.fillStyle = c.col ? `rgba(${Math.min(255, c.col[0] + 50)},${Math.min(255, c.col[1] + 50)},${Math.min(255, c.col[2] + 50)},${0.95 * tw})` : `rgba(248,252,255,${0.95 * tw})`;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.7, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.7, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // White crack flash at the moment of impact
      for (const f of flashes) {
        const k = 1 - f.t;
        const rng = seeded(Math.floor(f.seed * 1000));
        ctx.save();
        ctx.translate(sx(f.x), sy(f.y));
        ctx.strokeStyle = `rgba(255,255,255,${0.8 * k})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + rng() * 0.5;
          let x = 0;
          let y = 0;
          ctx.moveTo(0, 0);
          for (let s = 0; s < 3; s++) {
            const l = f.r * S * 0.35 * (0.6 + rng() * 0.6) * (0.4 + 0.6 * (1 - k * 0.5));
            x += Math.cos(a + (rng() - 0.5) * 0.8) * l;
            y += Math.sin(a + (rng() - 0.5) * 0.8) * l;
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        if (!reducedMotion) {
          const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, f.r * S * 0.8);
          gr.addColorStop(0, `rgba(255,255,255,${0.35 * k})`);
          gr.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = gr;
          ctx.fillRect(-f.r * S, -f.r * S, f.r * S * 2, f.r * S * 2);
        }
        ctx.restore();
      }
      ctx.drawImage(glassFront, 0, 0, v.w, v.h);
      // Done: the glass lights up from bottom to top
      if (glow > 0) {
        const k = clamp(glow / 0.9, 0, 1);
        const y = sy(lerp(0.4, -IN_H - 0.4, k));
        ctx.save();
        ctx.beginPath();
        ctx.rect(sx(-IN_T - 0.3), sy(-IN_H - 0.4), (IN_T + 0.3) * 2 * S, (IN_H + 0.8) * S);
        ctx.clip();
        const gr = ctx.createLinearGradient(0, y - S * 0.8, 0, y + S * 0.8);
        const a = reducedMotion ? 0.08 : 0.22;
        gr.addColorStop(0, 'rgba(255,250,235,0)');
        gr.addColorStop(0.5, `rgba(255,250,235,${a * Math.sin(k * Math.PI)})`);
        gr.addColorStop(1, 'rgba(255,250,235,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(sx(-IN_T - 0.3), y - S * 0.8, (IN_T + 0.3) * 2 * S, S * 1.6);
        ctx.restore();
      }
      ctx.restore();
    };

    /* ---------- Loop ---------- */
    layout();
    const offResize = v.onResize(layout);
    showHint();

    const stopLoop = loop((dt) => {
      time += dt;
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 4) {
        world.step(STEP);
        acc -= STEP;
        n++;
      }
      if (n === 4) acc = 0;

      // Ice crystals: fly, hit the glass wall, land on the crystal pile
      for (const c of crystals) {
        c.vy += GRAV * 0.55 * dt;
        c.vx *= Math.exp(-dt * 0.8);
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.rot += c.vr * dt;
        const hw = halfW(c.y) - c.s;
        if (c.x < -hw) {
          c.x = -hw;
          c.vx = Math.abs(c.vx) * 0.4;
        } else if (c.x > hw) {
          c.x = hw;
          c.vx = -Math.abs(c.vx) * 0.4;
        }
        if (c.y < -IN_H - 0.6) {
          c.y = -IN_H - 0.6;
          c.vy = Math.abs(c.vy) * 0.3;
        }
        if (c.vy > 0 && c.y >= -H[colOf(c.x)] - c.s * 0.5) c.done = true;
      }
      if (crystals.some((c) => c.done)) {
        for (const c of crystals) if (c.done) landCrystal(c);
        crystals = crystals.filter((c) => !c.done);
      }
      for (const f of flashes) f.t += dt / 0.22;
      flashes = flashes.filter((f) => f.t < 1);
      shake = Math.max(0, shake - dt * 5);

      // Keep fragments from getting buried in the crystal pile: the floor rises with the pile's average height
      let mean = 0;
      for (let k = 0; k < NC; k++) mean += H[k];
      mean = (mean / NC) * 0.85;
      if (mean - floorLevel > 0.03) {
        floorLevel = mean;
        floor.setTransform(Vec2(0, -floorLevel), 0);
        for (const pc of pieces) pc.body.setAwake(true);
      }

      if (!finished && !pieces.length && !crystals.length) {
        finished = true;
        stamp({ ghost: true });
        glow = 0.001;
        const a = AC();
        if (a) {
          mode(a, a.currentTime, 1250, 0.25, 0.06);
          mode(a, a.currentTime, 1250 * 2.32, 0.14, 0.03);
        }
        doneTimer = setTimeout(() => api.done(), 450);
      }
      if (glow > 0) glow += dt;
      draw();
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
