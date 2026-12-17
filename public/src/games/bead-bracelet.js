import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, reducedMotion, shuffle, safeInsets, audioContext, audioOut } from '../kit.js';

// Bead bracelet: glass, wood, pearl, and colored beads lie scattered in a dish. Tap one, and it flies to the needle tip, slides down the cord, and clicks onto the stack.
// Once the cord is full, the strand bends into a circle, and its two ends tie together and glow. Any order works, and a press-and-swipe picks up several beads at once.
// The length unit is one bead; drawing multiplies lengths by k (px).

const TOP = 76;
const BOTTOM = 22;
const TAU = Math.PI * 2;

const GLASS = [[214, 150, 80], [120, 170, 200], [140, 186, 150], [214, 120, 120], [170, 140, 200]];
const COLOR = [[168, 195, 160], [217, 143, 134], [143, 180, 201], [179, 154, 196], [236, 214, 170], [230, 177, 126], [96, 140, 132]];
const WOOD = [[150, 100, 62], [178, 130, 88], [110, 74, 46], [196, 154, 108]];

const rgb = (c, a = 1, k = 1) => `rgba(${clamp(c[0] * k, 0, 255) | 0},${clamp(c[1] * k, 0, 255) | 0},${clamp(c[2] * k, 0, 255) | 0},${a})`;

/* ---------- Sound ---------- */

let NB = null;
const live = [];
const ac = () => {
  const a = audioContext();
  return a.state === 'running' ? a : null;
};
const voice = (a, dur) => {
  const now = a.currentTime;
  for (let i = live.length - 1; i >= 0; i--) if (live[i] < now) live.splice(i, 1);
  if (live.length >= 14) return false;
  live.push(now + dur);
  return true;
};
const noiseBuf = (a) => {
  if (!NB || NB.sampleRate !== a.sampleRate) {
    NB = a.createBuffer(1, a.sampleRate, a.sampleRate);
    const d = NB.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return NB;
};
const env = (a, t, peak, attack, decay) => {
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(audioOut());
  return g;
};
const noiseHit = (a, t, type, freq, q, peak, decay, attack = 0.0006) => {
  const s = a.createBufferSource();
  s.buffer = noiseBuf(a);
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  s.connect(f).connect(env(a, t, peak, attack, decay));
  s.start(t, Math.random() * 0.8);
  s.stop(t + attack + decay + 0.05);
};
const osc = (a, t, type, f0, f1, peak, attack, decay) => {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  o.connect(env(a, t, peak, attack, decay));
  o.start(t);
  o.stop(t + attack + decay + 0.05);
};

// Click for each material: a short triangle wave + a noise transient, filtered differently
const CLICK = {
  glass: { f: 2900, d: 0.03, n: ['highpass', 4800, 0.8], ring: [5600, 0.07] },
  wood: { f: 2050, d: 0.012, n: ['bandpass', 1500, 1.6], body: 640 },
  pearl: { f: 2500, d: 0.018, n: ['bandpass', 3200, 1.2] },
  color: { f: 2650, d: 0.02, n: ['bandpass', 3600, 1.4] },
  metal: { f: 3200, d: 0.03, n: ['highpass', 5500, 0.8], ring: [6900, 0.14] },
};
const snd = {
  click(mat, k = 1) {
    const a = ac();
    if (!a || !voice(a, 0.08)) return;
    const t = a.currentTime;
    const c = CLICK[mat];
    const f = c.f * rand(0.95, 1.06);
    osc(a, t, 'triangle', f, f * 0.94, 0.3 * k, 0.0008, c.d);
    noiseHit(a, t, c.n[0], c.n[1], c.n[2], 0.42 * k, 0.006);
    if (c.ring) osc(a, t, 'sine', c.ring[0] * rand(0.97, 1.03), c.ring[0], 0.05 * k, 0.001, c.ring[1]);
    if (c.body) osc(a, t, 'sine', c.body, c.body * 0.8, 0.14 * k, 0.001, 0.025);
  },
  // Faint friction of the cord passing through a bead hole
  slide(dur) {
    const a = ac();
    if (!a || !voice(a, dur)) return;
    const t = a.currentTime;
    const s = a.createBufferSource();
    s.buffer = noiseBuf(a);
    const f = a.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 3;
    f.frequency.setValueAtTime(2400, t);
    f.frequency.linearRampToValueAtTime(4200, t + dur);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05, t + dur * 0.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.02);
    s.connect(f).connect(g).connect(audioOut());
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.05);
  },
  // Knot: two cord-pulling sounds
  knot() {
    const a = ac();
    if (!a || !voice(a, 0.3)) return;
    const t = a.currentTime;
    for (const d of [0, 0.13]) {
      const s = a.createBufferSource();
      s.buffer = noiseBuf(a);
      const f = a.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 1.4;
      f.frequency.setValueAtTime(1200, t + d);
      f.frequency.exponentialRampToValueAtTime(3800, t + d + 0.09);
      s.connect(f).connect(env(a, t + d, 0.22, 0.03, 0.07));
      s.start(t + d, Math.random() * 0.5);
      s.stop(t + d + 0.15);
    }
    osc(a, t + 0.22, 'sine', 300, 180, 0.2, 0.002, 0.05);
  },
};

/* ---------- Beads ---------- */

function makeBeads(total) {
  const list = [];
  let sum = 0;
  const kinds = shuffle([
    ...Array(5).fill('glass'), ...Array(4).fill('wood'), ...Array(3).fill('pearl'),
    ...Array(5).fill('color'), ...Array(2).fill('metal'), ...Array(3).fill('disc'),
  ]);
  let i = 0;
  while (sum < total) {
    const kind = kinds[i++ % kinds.length];
    let b;
    if (kind === 'glass') b = { mat: 'glass', shape: 'round', col: GLASS[i % GLASS.length], w: 1, len: 0.96 };
    else if (kind === 'wood') {
      const barrel = Math.random() < 0.5;
      b = { mat: 'wood', shape: barrel ? 'barrel' : 'round', col: WOOD[i % WOOD.length], w: barrel ? 0.84 : 0.98, len: barrel ? 1.18 : 0.94 };
    } else if (kind === 'pearl') b = { mat: 'pearl', shape: 'round', col: [238, 228, 214], w: 0.9, len: 0.88 };
    else if (kind === 'metal') b = { mat: 'metal', shape: 'round', col: [212, 170, 90], w: 0.56, len: 0.5 };
    else if (kind === 'disc') b = { mat: 'color', shape: 'disc', col: COLOR[i % COLOR.length], w: 1.02, len: 0.48 };
    else b = { mat: 'color', shape: 'round', col: COLOR[i % COLOR.length], w: 1, len: 0.96 };
    b.grain = rand(0, TAU);
    list.push(b);
    sum += b.len;
  }
  return list;
}

export default {
  id: 'bead-bracelet',
  label: 'Bead bracelet',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="24" r="15" opacity=".35"/><circle cx="24" cy="9" r="4"/><circle cx="37" cy="16.5" r="4"/><circle cx="37" cy="31.5" r="4"/><circle cx="24" cy="39" r="4"/><circle cx="11" cy="31.5" r="4"/><circle cx="11" cy="16.5" r="4"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const startLand = v.w > v.h * 1.05;
    const Lu = startLand ? 9 : 11; // Cord length (in beads)

    const beads = makeBeads(Lu * 1.65);
    // Positions in the dish (polar coordinates, dish radius = 1), without overlaps
    const placed = [];
    for (const b of beads) {
      let best = null;
      let bd = -1;
      for (let t = 0; t < 40; t++) {
        const r = Math.sqrt(Math.random()) * 0.8;
        const a = Math.random() * TAU;
        const p = [Math.cos(a) * r, Math.sin(a) * r];
        let dmin = Infinity;
        for (const q of placed) dmin = Math.min(dmin, Math.hypot(p[0] - q[0], p[1] - q[1]));
        if (dmin > bd) {
          bd = dmin;
          best = p;
        }
        if (dmin > 0.24) break;
      }
      placed.push(best);
      Object.assign(b, { up: b.shape === 'disc' || (b.shape === 'round' && b.mat !== 'metal' && Math.random() < 0.35), tx: best[0], ty: best[1], trot: rand(0, TAU), state: 'tray', x: 0, y: 0, rot: 0, s: 0, vy: 0, t: 0, jig: 0 });
    }

    let k = 30;
    let cx = 0;
    let needleTop = 0;
    let cordTop = 0;
    let cordBot = 0;
    let dish = { x: 0, y: 0, r: 100 };
    let ring = [0, 0];
    let dishImg = null;
    let used = 0; // Length already reserved
    let full = false;
    let phase = 'play'; // play → bend → tie → glow → end
    let pt = 0;
    let sway = 0;
    let swayV = 0;
    let doneTimer = 0;
    let removeHint = null;
    let dirty = true;
    let sweeping = false;
    const strung = []; // Beads on the cord, in order

    /* ---------- Layout ---------- */

    const layout = () => {
      const bottom = BOTTOM + safeInsets().bottom;
      const aw = v.w - 32;
      const ah = v.h - TOP - bottom;
      const land = v.w > v.h * 1.05;
      if (!land) {
        k = clamp((ah * 0.5) / (Lu + 1.6), 18, 44);
        cx = v.w / 2;
        needleTop = TOP + 6;
        cordTop = needleTop + k * 1.4;
        cordBot = cordTop + Lu * k;
        const top2 = cordBot + k * 0.4 + 14;
        const r = Math.min(aw / 2, (v.h - bottom - top2) / 2, k * 6.2);
        dish = { x: v.w / 2, y: top2 + (v.h - bottom - top2) / 2, r };
      } else {
        k = clamp((ah - 16) / (Lu + 1.6), 18, 44);
        const r = Math.min(aw * 0.3, ah / 2, k * 6.2);
        const gap = Math.max(40, k * 3);
        const total = k * 3 + gap + r * 2;
        cx = v.w / 2 - total / 2 + k * 1.5;
        needleTop = TOP + (ah - (Lu + 1.6) * k) / 2 + 4;
        cordTop = needleTop + k * 1.4;
        cordBot = cordTop + Lu * k;
        dish = { x: cx + k * 1.5 + gap + r, y: TOP + ah / 2, r };
      }
      ring = [cx, (cordTop + cordBot) / 2];
      renderDish();
      for (const b of beads) if (b.state === 'tray') placeTray(b);
      if (removeHint) showHint();
      dirty = true;
    };

    const placeTray = (b) => {
      b.x = dish.x + b.tx * dish.r;
      b.y = dish.y + b.ty * dish.r;
      b.rot = b.trot;
    };

    // Felt dish; drawn only when the layout changes
    const renderDish = () => {
      const c = document.createElement('canvas');
      c.width = Math.ceil(v.w * v.dpr);
      c.height = Math.ceil(v.h * v.dpr);
      const g = c.getContext('2d');
      g.scale(v.dpr, v.dpr);
      const { x, y, r } = dish;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.55)';
      g.shadowBlur = 24;
      g.shadowOffsetY = 10;
      g.beginPath();
      g.arc(x, y, r * 1.06, 0, TAU);
      g.fillStyle = '#4a4038';
      g.fill();
      g.restore();
      const rim = g.createLinearGradient(x - r, y - r, x + r, y + r);
      rim.addColorStop(0, '#7a6a5a');
      rim.addColorStop(0.5, '#54483d');
      rim.addColorStop(1, '#3a312a');
      g.beginPath();
      g.arc(x, y, r * 1.06, 0, TAU);
      g.fillStyle = rim;
      g.fill();
      g.beginPath();
      g.arc(x, y, r * 0.97, 0, TAU);
      const felt = g.createRadialGradient(x - r * 0.2, y - r * 0.25, r * 0.1, x, y, r);
      felt.addColorStop(0, '#465446');
      felt.addColorStop(0.8, '#36423a');
      felt.addColorStop(1, '#232b25');
      g.fillStyle = felt;
      g.fill();
      // Fine felt fibers
      g.save();
      g.clip();
      for (let i = 0; i < r * r * 0.06; i++) {
        const a = Math.random() * TAU;
        const rr = Math.sqrt(Math.random()) * r;
        g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)';
        g.fillRect(x + Math.cos(a) * rr, y + Math.sin(a) * rr, 1.2, 1.2);
      }
      g.restore();
      g.beginPath();
      g.arc(x, y, r * 0.97, 0, TAU);
      g.strokeStyle = 'rgba(0,0,0,0.35)';
      g.lineWidth = 3;
      g.stroke();
      g.beginPath();
      g.arc(x, y, r * 1.05, Math.PI * 1.05, Math.PI * 1.6);
      g.strokeStyle = 'rgba(255,240,220,0.18)';
      g.lineWidth = 2;
      g.stroke();
      dishImg = c;
    };

    const showHint = () => {
      removeHint?.();
      let pick = null;
      let bd = Infinity;
      for (const b of beads) {
        if (b.state !== 'tray') continue;
        const d = Math.hypot(b.x - dish.x, b.y - dish.y);
        if (d < bd) {
          bd = d;
          pick = b;
        }
      }
      if (pick) removeHint = api.hint({ x: pick.x, y: pick.y });
    };

    layout();
    showHint();
    const offResize = v.onResize(layout);

    /* ---------- Actions ---------- */

    const take = (b) => {
      removeHint?.();
      removeHint = null;
      if (full) {
        // The cord is full: the bead hops in the dish
        b.jig = 0.3;
        snd.click(b.mat, 0.4);
        return;
      }
      b.state = 'fly';
      b.t = 0;
      b.from = [b.x, b.y, b.rot];
      b.s = used + b.len / 2; // Reserved position: distance from the bottom of the cord
      used += b.len;
      strung.push(b);
      if (used >= Lu - 0.3) full = true;
      snd.click(b.mat, 0.35);
      api.haptic(4);
      dirty = true;
    };

    const hitBead = (p) => {
      let pick = null;
      let bd = Math.max(k * 0.8, 24);
      for (const b of beads) {
        if (b.state !== 'tray') continue;
        const d = Math.hypot(p.x - b.x, p.y - b.y);
        if (d < bd) {
          bd = d;
          pick = b;
        }
      }
      return pick;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (phase !== 'play') return;
        const b = hitBead(p);
        if (b) {
          take(b);
          sweeping = true;
          return;
        }
        // Tap on the strung beads: the whole strand sways
        if (Math.abs(p.x - cx) < k * 1.2 && p.y > needleTop && p.y < cordBot + k) {
          swayV += (p.x < cx ? 1 : -1) * 3;
          snd.click('wood', 0.3);
          dirty = true;
          return;
        }
        // Tap on the dish: nudge nearby beads
        if (Math.hypot(p.x - dish.x, p.y - dish.y) < dish.r) {
          sweeping = true;
          for (const q of beads) {
            if (q.state !== 'tray') continue;
            const d = Math.hypot(q.x - p.x, q.y - p.y);
            if (d < k * 2.5) q.jig = 0.3;
          }
          snd.click('glass', 0.25);
          dirty = true;
        }
      },
      move(p, held) {
        if (!held || !sweeping || phase !== 'play') return;
        const b = hitBead(p);
        if (b) take(b);
      },
      up() {
        sweeping = false;
      },
    });

    /* ---------- Drawing ---------- */

    let faceUp = false; // Hole faces up (seen from directly above)
    const beadPath = (b, L, W) => {
      ctx.beginPath();
      if (faceUp) ctx.arc(0, 0, W / 2, 0, TAU);
      else if (b.shape === 'round') ctx.ellipse(0, 0, L / 2, W / 2, 0, 0, TAU);
      else if (b.shape === 'barrel') ctx.roundRect(-L / 2, -W / 2, L, W, W * 0.42);
      else ctx.roundRect(-L / 2, -W / 2, L, W, [L * 0.45, L * 0.45, L * 0.45, L * 0.45]);
    };

    // The axis follows rot (the hole direction); light comes from the top left
    const drawBead = (b, x, y, rot, sc = 1, glint = 0, up = false) => {
      faceUp = up;
      const L = b.len * k * sc;
      const W = b.w * k * sc;
      const R = up ? W / 2 : Math.max(L, W) / 2;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      beadPath(b, L, W);
      const c = b.col;
      if (b.mat === 'glass') {
        ctx.fillStyle = rgb(c, 0.55);
        ctx.fill();
        ctx.restore();
        ctx.save();
        ctx.translate(x, y);
        const g = ctx.createRadialGradient(R * 0.25, R * 0.3, R * 0.05, 0, 0, R);
        g.addColorStop(0, rgb(c, 0.55, 1.5));
        g.addColorStop(0.55, rgb(c, 0.1, 1.2));
        g.addColorStop(1, rgb(c, 0.75, 0.55));
        ctx.rotate(rot);
        beadPath(b, L, W);
        ctx.rotate(-rot);
        ctx.fillStyle = g;
        ctx.fill();
      } else if (b.mat === 'wood') {
        const g = ctx.createLinearGradient(0, -W / 2, 0, W / 2);
        g.addColorStop(0, rgb(c, 1, 0.75));
        g.addColorStop(0.3, rgb(c, 1, 1.1));
        g.addColorStop(1, rgb(c, 1, 0.62));
        ctx.fillStyle = g;
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = rgb(c, 0.4, 0.55);
        ctx.lineWidth = Math.max(0.6, k * 0.03);
        for (let i = -2; i <= 2; i++) {
          ctx.beginPath();
          if (up) ctx.arc(0, 0, W * (0.18 + Math.abs(i) * 0.1), 0, TAU);
          else ctx.ellipse(i * L * 0.22 + Math.sin(b.grain + i) * L * 0.05, 0, L * 0.12, W * 0.6, 0, -Math.PI / 2, Math.PI / 2);
          ctx.stroke();
        }
        ctx.restore();
        ctx.restore();
        ctx.save();
        ctx.translate(x, y);
      } else {
        ctx.restore();
        ctx.save();
        ctx.translate(x, y);
        let g;
        if (b.mat === 'pearl') {
          g = ctx.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.05, 0, 0, R);
          g.addColorStop(0, '#fffaf2');
          g.addColorStop(0.5, '#ece0d0');
          g.addColorStop(0.85, '#c9b8a6');
          g.addColorStop(1, '#9e8c7c');
        } else if (b.mat === 'metal') {
          g = ctx.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.05, 0, 0, R);
          g.addColorStop(0, '#fff2cc');
          g.addColorStop(0.45, '#d6ac58');
          g.addColorStop(1, '#6e4f1c');
        } else {
          g = ctx.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.05, 0, 0, R);
          g.addColorStop(0, rgb(c, 1, 1.25));
          g.addColorStop(0.55, rgb(c));
          g.addColorStop(1, rgb(c, 1, 0.58));
        }
        ctx.rotate(rot);
        beadPath(b, L, W);
        ctx.rotate(-rot);
        ctx.fillStyle = g;
        ctx.fill();
        if (b.mat === 'pearl') {
          const s = ctx.createLinearGradient(-R, R, R, -R);
          s.addColorStop(0, 'rgba(255,170,190,0.16)');
          s.addColorStop(0.5, 'rgba(255,255,255,0)');
          s.addColorStop(1, 'rgba(160,230,210,0.14)');
          ctx.fillStyle = s;
          ctx.fill();
        }
      }
      // Hole opening
      if (up) {
        ctx.beginPath();
        ctx.arc(0, 0, W * 0.11, 0, TAU);
        ctx.fillStyle = 'rgba(20,14,10,0.7)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0.5, 0.6, W * 0.11, 0.2, 2.2);
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      } else {
        ctx.rotate(rot);
        ctx.fillStyle = 'rgba(20,14,10,0.5)';
        for (const sgn of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(sgn * L * 0.47, 0, Math.max(0.8, L * 0.04), W * 0.12, 0, 0, TAU);
          ctx.fill();
        }
        ctx.rotate(-rot);
      }
      // Highlight
      const hs = b.mat === 'wood' ? 0.2 : b.mat === 'pearl' ? 0.55 : 0.85;
      ctx.beginPath();
      ctx.ellipse(-R * 0.32, -R * 0.36, R * 0.24, R * 0.13, -0.7, 0, TAU);
      ctx.fillStyle = `rgba(255,255,255,${hs})`;
      ctx.fill();
      if (b.mat === 'glass') {
        ctx.beginPath();
        ctx.ellipse(R * 0.3, R * 0.34, R * 0.2, R * 0.12, -0.7, 0, TAU);
        ctx.fillStyle = rgb(b.col, 0.6, 1.7);
        ctx.fill();
      }
      if (glint > 0) {
        ctx.beginPath();
        ctx.arc(-R * 0.3, -R * 0.35, R * (0.3 + glint * 0.5), 0, TAU);
        const gg = ctx.createRadialGradient(-R * 0.3, -R * 0.35, 0, -R * 0.3, -R * 0.35, R * (0.3 + glint * 0.5));
        gg.addColorStop(0, `rgba(255,250,236,${0.9 * glint})`);
        gg.addColorStop(1, 'rgba(255,250,236,0)');
        ctx.fillStyle = gg;
        ctx.fill();
      }
      ctx.restore();
    };

    const drawShadow = (x, y, b, rot, lift = 0) => {
      const L = b.up && b.state === 'tray' ? b.w * k : b.len * k;
      const W = b.w * k;
      ctx.save();
      ctx.translate(x + 2 + lift * 6, y + 3 + lift * 10);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.ellipse(0, 0, L / 2, W / 2, 0, 0, TAU);
      ctx.fillStyle = `rgba(0,0,0,${0.35 - lift * 0.2})`;
      ctx.fill();
      ctx.restore();
    };

    // Position on the cord: s is the distance from the bottom of the cord (in beads)
    const onCord = (s) => [cx + sway * Math.sin((Math.PI * clamp(s, 0, Lu + 1.4)) / (Lu + 1.4)) * k * 0.5, cordBot - s * k];

    const drawNeedle = (alpha = 1) => {
      ctx.globalAlpha = alpha;
      const x = onCord(Lu + 1.4)[0];
      ctx.beginPath();
      ctx.moveTo(x, needleTop);
      ctx.lineTo(x, cordTop + 2);
      const g = ctx.createLinearGradient(x - 2, 0, x + 2, 0);
      g.addColorStop(0, '#8d8780');
      g.addColorStop(0.5, '#f2eee6');
      g.addColorStop(1, '#77716a');
      ctx.strokeStyle = g;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(x, cordTop - k * 0.25, 1.6, k * 0.16, 0, 0, TAU);
      ctx.strokeStyle = '#4a4540';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    const drawStopper = (alpha = 1) => {
      ctx.globalAlpha = alpha;
      const [x, y] = onCord(0);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + 2, y + k * 0.5, x - 3, y + k * 0.75);
      ctx.strokeStyle = 'rgba(236,230,220,0.7)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(x - k * 0.17, y + 1, k * 0.34, k * 0.2, k * 0.06);
      const g = ctx.createLinearGradient(x - k * 0.17, 0, x + k * 0.17, 0);
      g.addColorStop(0, '#8a6a2c');
      g.addColorStop(0.4, '#f0d18a');
      g.addColorStop(1, '#7a5a20');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    // Bend into a circle: strand length T, total bend angle th. Returns the position and tangent angle in a frame centered on the midpoint
    const bend = (u, T, th) => {
      if (th < 1e-3) return [0, -u, -Math.PI / 2];
      const r = T / th;
      const f = u / r;
      return [r * (1 - Math.cos(f)), -r * Math.sin(f), Math.atan2(-Math.cos(f), Math.sin(f))];
    };

    const finale = () => {
      const T = used * k;
      const tb = phase === 'bend' ? ease.inOutSine(clamp(pt / 0.9, 0, 1)) : 1;
      const th = TAU * tb;
      const rf = T / TAU;
      const beta = -Math.PI / 2 * tb;
      const M0 = [cx, cordBot - T / 2];
      const Mf = [ring[0], ring[1] + rf];
      const M = [lerp(M0[0], Mf[0], tb), lerp(M0[1], Mf[1], tb)];
      const cb = Math.cos(beta);
      const sb = Math.sin(beta);
      const at = (u) => {
        const [px, py, ang] = bend(u, T, th);
        return [M[0] + px * cb - py * sb, M[1] + px * sb + py * cb, ang + beta];
      };
      let show = 1;
      let glow = 0;
      if (phase === 'glow' || phase === 'end') {
        const g = clamp(pt / 0.5, 0, 1);
        show = reducedMotion ? 1 : 1 + 0.35 * ease.outCubic(g);
        glow = phase === 'end' ? 1 : g;
      }
      ctx.save();
      ctx.translate(ring[0], ring[1]);
      ctx.scale(show, show);
      ctx.translate(-ring[0], -ring[1]);
      if (glow > 0 && !reducedMotion) {
        const R = rf * 2.1;
        const gg = ctx.createRadialGradient(ring[0], ring[1], rf * 0.5, ring[0], ring[1], R);
        gg.addColorStop(0, 'rgba(255,226,170,0)');
        gg.addColorStop(0.42, `rgba(255,226,170,${0.22 * glow})`);
        gg.addColorStop(1, 'rgba(255,226,170,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(ring[0] - R, ring[1] - R, R * 2, R * 2);
      }
      // Cord
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const [x, y] = at(-T / 2 + (T * i) / 40);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = 'rgba(236,230,220,0.7)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      const sweep = (phase === 'glow' || phase === 'end') && !reducedMotion ? pt / 0.9 : -1;
      for (const b of strung) {
        const [x, y, ang] = at(b.s * k - T / 2);
        let gl = 0;
        if (sweep >= 0 && sweep <= 1.2) {
          const pos = (b.s / used + 0.5) % 1;
          gl = Math.max(0, 1 - Math.abs(pos - sweep) * 6);
        }
        drawBead(b, x, y, ang, 1, gl);
      }
      // Knot
      if (phase !== 'bend') {
        const [x, y] = at(T / 2);
        const tk = phase === 'tie' ? clamp(pt / 0.3, 0, 1) : 1;
        ctx.strokeStyle = 'rgba(236,230,220,0.85)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(x, y - 2, k * 0.16 * tk, k * 0.1, 0, 0, TAU);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - 1, y);
        ctx.quadraticCurveTo(x - k * 0.2, y - k * 0.4 * tk, x - k * 0.35, y - k * 0.5 * tk);
        ctx.moveTo(x + 1, y);
        ctx.quadraticCurveTo(x + k * 0.2, y - k * 0.4 * tk, x + k * 0.38, y - k * 0.45 * tk);
        ctx.stroke();
      }
      ctx.restore();
    };

    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      ctx.drawImage(dishImg, 0, 0);
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      // Beads in the dish
      for (const b of beads) {
        if (b.state !== 'tray') continue;
        let x = b.x;
        let y = b.y;
        if (b.jig > 0 && !reducedMotion) {
          x += Math.sin(b.jig * 50) * b.jig * 6;
          y -= Math.sin((b.jig / 0.3) * Math.PI) * 4;
        }
        drawShadow(x, y, b, b.rot);
      }
      for (const b of beads) {
        if (b.state !== 'tray') continue;
        let x = b.x;
        let y = b.y;
        if (b.jig > 0 && !reducedMotion) {
          x += Math.sin(b.jig * 50) * b.jig * 6;
          y -= Math.sin((b.jig / 0.3) * Math.PI) * 4;
        }
        drawBead(b, x, y, b.rot, 1, 0, b.up);
      }
      if (phase === 'play') {
        // Cord and needle
        const top = onCord(Lu);
        ctx.beginPath();
        ctx.moveTo(top[0], cordTop);
        for (let i = 1; i <= 12; i++) {
          const [x, y] = onCord(Lu - (Lu * i) / 12);
          ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(236,230,220,0.7)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        drawNeedle();
        drawStopper();
        for (const b of strung) {
          if (b.state !== 'on' && b.state !== 'slide') continue;
          const [x, y] = b.state === 'on' ? onCord(b.s) : [onCord(b.pos)[0], onCord(b.pos)[1]];
          let yy = y;
          if (b.state === 'on' && b.land > 0) yy -= Math.sin((b.land / 0.12) * Math.PI) * k * 0.06;
          drawBead(b, x, yy, Math.PI / 2);
        }
      } else {
        const fade = phase === 'bend' ? 1 - clamp(pt / 0.4, 0, 1) : 0;
        if (fade > 0) {
          drawNeedle(fade);
          drawStopper(fade);
        }
        finale();
      }
      // Draw flying beads on top
      for (const b of strung) {
        if (b.state !== 'fly') continue;
        const q = ease.inOutSine(clamp(b.t, 0, 1));
        const [nx, ny] = onCord(Lu + 1.4);
        const ctl = [lerp(b.from[0], nx, 0.5), Math.min(b.from[1], ny) - k * 2.5];
        const x = (1 - q) ** 2 * b.from[0] + 2 * (1 - q) * q * ctl[0] + q * q * nx;
        const y = (1 - q) ** 2 * b.from[1] + 2 * (1 - q) * q * ctl[1] + q * q * ny;
        const lift = Math.sin(q * Math.PI);
        drawShadow(x, y, b, lerp(b.from[2], Math.PI / 2, q), lift);
        drawBead(b, x, y - lift * k * 0.2, lerp(b.from[2], Math.PI / 2, q), 1 + lift * 0.15);
      }
    };

    /* ---------- Loop ---------- */

    const G = () => k * 60; // Slide-down acceleration (px/s²), converted to bead units

    const stopLoop = loop((dt) => {
      let anim = dirty;
      dirty = false;
      for (const b of beads) {
        if (b.jig > 0) {
          b.jig = Math.max(0, b.jig - dt);
          anim = true;
        }
        if (b.land > 0) {
          b.land = Math.max(0, b.land - dt);
          anim = true;
        }
        if (b.state === 'fly') {
          anim = true;
          b.t += dt / 0.36;
          if (b.t >= 1) {
            b.state = 'slide';
            b.pos = Lu + 1.4;
            b.vy = 3;
            snd.slide(clamp(Math.sqrt((2 * (Lu - b.s)) / 60), 0.1, 0.5));
          }
        } else if (b.state === 'slide') {
          anim = true;
          b.vy += (G() / k) * dt;
          b.pos -= b.vy * dt;
          if (b.pos <= b.s) {
            b.pos = b.s;
            b.state = 'on';
            b.land = 0.12;
            snd.click(b.mat, 1);
            api.haptic(8);
            swayV += rand(-0.6, 0.6);
          }
        }
      }
      // The strand sways gently (when the cord is tapped or a bead lands)
      if (Math.abs(sway) > 0.001 || Math.abs(swayV) > 0.001) {
        swayV += -sway * 40 * dt;
        swayV *= Math.exp(-3 * dt);
        sway += swayV * dt;
        if (reducedMotion) sway = swayV = 0;
        anim = true;
      }
      if (phase === 'play' && full && strung.every((b) => b.state === 'on') && strung.every((b) => !(b.land > 0))) {
        phase = 'bend';
        pt = -0.15;
        sway = swayV = 0;
        snd.slide(0.6);
      }
      if (phase !== 'play') {
        pt += dt;
        anim = true;
        if (phase === 'bend' && pt >= 0.9) {
          phase = 'tie';
          pt = 0;
          snd.knot();
          api.haptic([6, 40, 10]);
        } else if (phase === 'tie' && pt >= 0.3) {
          phase = 'glow';
          pt = 0;
          api.sfx.note(4, { gain: 0.5 });
          doneTimer = setTimeout(() => api.done(), 300);
        } else if (phase === 'glow' && pt >= 1.1) {
          phase = 'end';
          pt = 0;
        } else if (phase === 'end') {
          anim = false;
        }
      }
      if (!anim) return;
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
