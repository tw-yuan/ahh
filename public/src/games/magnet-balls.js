import { makeCanvas, loop, onPointer, clamp, lerp, rand, ease, shuffle, reducedMotion, audioContext, audioOut } from '../kit.js';

// Magnetic balls: a dozen or so small magnetic balls lie scattered on a desk. Dragging one drags the whole chain stuck to it, and it snaps onto any ball it gets close to.
// Each ball holds at most two neighbors (new balls attach only at a chain's ends), so they always end up in one line; once all are connected, the ends join into a ring automatically.

const TOP = 76;
const BOTTOM = 24;
const COUNT = 16;
const TAU = Math.PI * 2;

// Metal colors: light, mid, dark
const METALS = {
  silver: ['#e4e0d8', '#7b776f', '#24221f'],
  gun: ['#b4b3b8', '#4a494f', '#131315'],
  gold: ['#f6dca4', '#b3843f', '#3a2810'],
  rose: ['#f4c7b7', '#b5735f', '#3a1f17'],
  sky: ['#d3e5f0', '#5e88a3', '#17242e'],
  sage: ['#dce9d3', '#6f9168', '#1b2618'],
  plum: ['#e4d6ee', '#826b99', '#241c2c'],
};
const SET = ['silver', 'silver', 'silver', 'silver', 'gun', 'gun', 'gold', 'gold', 'rose', 'rose', 'sky', 'sky', 'sage', 'sage', 'plum', 'plum'];

function makeVoices() {
  let buf = null;
  let voices = 0;
  const ctx = () => {
    const ac = audioContext();
    if (ac.state !== 'running' || voices >= 14) return null;
    if (!buf) {
      buf = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.25), ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return ac;
  };
  const env = (ac, t, peak, dur, attack = 0.0005) => {
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
    g.connect(audioOut());
    return g;
  };
  const hold = (ms) => {
    voices++;
    setTimeout(() => voices--, ms);
  };
  return {
    // Snap: 5 ms of high-pass noise above 3 kHz + a 20 ms dull thump at 80 Hz
    snap(gain = 1) {
      const ac = ctx();
      if (!ac) return;
      hold(80);
      const t = ac.currentTime;
      const s = ac.createBufferSource();
      s.buffer = buf;
      const hp = ac.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 3200;
      s.connect(hp).connect(env(ac, t, 0.75 * gain, 0.005));
      s.start(t, Math.random() * 0.2);
      s.stop(t + 0.02);
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(95, t);
      o.frequency.exponentialRampToValueAtTime(70, t + 0.02);
      o.connect(env(ac, t, 0.7 * gain, 0.02, 0.001));
      o.start(t);
      o.stop(t + 0.04);
      // A little metallic reverb
      const p = ac.createOscillator();
      p.frequency.value = rand(2600, 3000);
      p.connect(env(ac, t, 0.05 * gain, 0.03));
      p.start(t);
      p.stop(t + 0.05);
    },
    // Small clicks from balls bumping and rolling
    clack(gain = 0.5) {
      const ac = ctx();
      if (!ac || gain < 0.02) return;
      hold(40);
      const t = ac.currentTime;
      const s = ac.createBufferSource();
      s.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = rand(3800, 6800);
      bp.Q.value = 6;
      s.connect(bp).connect(env(ac, t, 0.9 * gain, 0.012));
      s.start(t, Math.random() * 0.2);
      s.stop(t + 0.03);
      const o = ac.createOscillator();
      o.frequency.value = rand(4200, 5600);
      o.connect(env(ac, t, 0.08 * gain, 0.018));
      o.start(t);
      o.stop(t + 0.03);
    },
  };
}

export default {
  id: 'magnet-balls',
  label: 'Magnetic balls',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="24" r="15" opacity=".25"/><circle cx="24" cy="9" r="4.5"/><circle cx="35.5" cy="15" r="4.5"/><circle cx="38" cy="28" r="4.5"/><circle cx="12.5" cy="15" r="4.5"/><circle cx="10" cy="28" r="4.5" opacity=".6"/><circle cx="17" cy="40" r="4.5" opacity=".4"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const snd = makeVoices();
    const colors = shuffle(SET);

    let r = 16;
    let A = { x0: 0, y0: 0, x1: 0, y1: 0 };
    let desk = null;
    let sprites = {};
    let shadow = null;
    const balls = [];
    const holds = new Map(); // pointerId → { i, x, y, t0, sx, sy, moved }
    let removeHint = null;
    let phase = 'play'; // play → ring → done
    let ring = null;
    let doneTimer = 0;
    let lastClack = 0;
    let sparks = [];
    let dirty = true;
    let now = 0;

    /* ---------- Layout ---------- */

    const area = () => {
      const pad = 14;
      return { x0: pad, y0: TOP + 4, x1: v.w - pad, y1: v.h - BOTTOM };
    };

    const scatter = () => {
      const md0 = r * 5.6;
      for (let tries = 0; tries < 6; tries++) {
        const md = md0 * (1 - tries * 0.1);
        balls.length = 0;
        let fail = 0;
        while (balls.length < COUNT && fail < 4000) {
          const x = rand(A.x0 + r * 1.5, A.x1 - r * 1.5);
          const y = rand(A.y0 + r * 1.5, A.y1 - r * 1.5);
          if (balls.every((b) => (b.x - x) ** 2 + (b.y - y) ** 2 > md * md)) {
            balls.push({ x, y, vx: 0, vy: 0, px: x, py: y, c: colors[balls.length], bonds: [], cl: balls.length, held: false, roll: 0 });
          } else fail++;
        }
        if (balls.length === COUNT) return;
      }
    };

    // Rotation squeezes the space: push apart the unattached balls so they do not clump together by themselves
    const spread = () => {
      const md = r * 5;
      for (let it = 0; it < 40; it++) {
        for (const a of balls) {
          if (a.bonds.length) continue;
          for (const b of balls) {
            if (a === b) continue;
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d >= md) continue;
            const k = ((md - d) / d) * 0.5;
            a.x += dx * k;
            a.y += dy * k;
          }
          a.x = clamp(a.x, A.x0 + r * 1.5, A.x1 - r * 1.5);
          a.y = clamp(a.y, A.y0 + r * 1.5, A.y1 - r * 1.5);
        }
      }
    };

    const layout = () => {
      const old = A;
      const oldR = r;
      A = area();
      const aw = A.x1 - A.x0;
      const ah = A.y1 - A.y0;
      r = clamp(Math.min(aw, ah) * 0.055, 11, 25);
      if (!balls.length) scatter();
      else {
        // Rotation: move balls proportionally into the new area
        const k = r / oldR;
        for (const b of balls) {
          b.x = A.x0 + ((b.x - old.x0) / (old.x1 - old.x0)) * aw;
          b.y = A.y0 + ((b.y - old.y0) / (old.y1 - old.y0)) * ah;
          b.vx *= k;
          b.vy *= k;
        }
        if (ring) placeRing();
        else spread();
      }
      renderDesk();
      renderSprites();
      dirty = true;
    };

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
      // Desk mat: dark leather with a stitched border
      const m = 10;
      g.beginPath();
      g.roundRect(m, TOP - 10, v.w - m * 2, v.h - TOP + 10 - m, 18);
      const mat = g.createLinearGradient(0, TOP, 0, v.h);
      mat.addColorStop(0, '#2a2622');
      mat.addColorStop(1, '#221f1c');
      g.fillStyle = mat;
      g.fill();
      g.setLineDash([5, 5]);
      g.beginPath();
      g.roundRect(m + 7, TOP - 3, v.w - m * 2 - 14, v.h - TOP - m - 4, 13);
      g.strokeStyle = 'rgba(239,232,220,0.07)';
      g.lineWidth = 1;
      g.stroke();
      g.setLineDash([]);
      // Leather grain
      for (let i = 0; i < (v.w * v.h) / 90; i++) {
        g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.12)' : 'rgba(255,240,220,0.025)';
        g.fillRect(rand(m, v.w - m), rand(TOP - 10, v.h - m), 1, 1);
      }
      // Desk lamp
      const lx = v.w * 0.45;
      const ly = TOP + (v.h - TOP) * 0.35;
      const lamp = g.createRadialGradient(lx, ly, 0, lx, ly, Math.max(v.w, v.h) * 0.7);
      lamp.addColorStop(0, 'rgba(255,214,160,0.08)');
      lamp.addColorStop(0.6, 'rgba(255,214,160,0.02)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);
      desk = c;
    };

    const renderSprites = () => {
      const S = r * 2 + 4;
      sprites = {};
      for (const [name, [hi, mid, dk]] of Object.entries(METALS)) {
        const [c, g] = offscreen(S, S);
        g.translate(S / 2, S / 2);
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.save();
        g.clip();
        const base = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.05, 0, 0, r * 1.05);
        base.addColorStop(0, hi);
        base.addColorStop(0.3, mid);
        base.addColorStop(0.8, dk);
        base.addColorStop(1, mid);
        g.fillStyle = base;
        g.fillRect(-r, -r, r * 2, r * 2);
        // The mirror finish reflects the desk mat: a clear dark band and a bright edge
        g.beginPath();
        g.ellipse(r * 0.15, r * 0.95, r * 1.35, r * 0.78, -0.2, 0, TAU);
        g.fillStyle = 'rgba(8,6,5,0.5)';
        g.fill();
        g.beginPath();
        g.ellipse(r * 0.15, r * 0.95, r * 1.35, r * 0.78, -0.2, Math.PI * 1.15, Math.PI * 1.75);
        g.strokeStyle = 'rgba(255,248,236,0.16)';
        g.lineWidth = Math.max(0.6, r * 0.05);
        g.stroke();
        // Reflected light at the bottom right
        const rim = g.createRadialGradient(r * 0.5, r * 0.55, 0, r * 0.5, r * 0.55, r * 0.6);
        rim.addColorStop(0, 'rgba(255,236,210,0.22)');
        rim.addColorStop(1, 'rgba(255,236,210,0)');
        g.fillStyle = rim;
        g.fillRect(-r, -r, r * 2, r * 2);
        g.restore();
        // Lamp highlight
        g.beginPath();
        g.ellipse(-r * 0.36, -r * 0.4, r * 0.2, r * 0.13, -0.7, 0, TAU);
        g.fillStyle = 'rgba(255,253,246,0.92)';
        g.fill();
        g.beginPath();
        g.arc(0, 0, r - 0.3, 0, TAU);
        g.strokeStyle = 'rgba(0,0,0,0.35)';
        g.lineWidth = 0.7;
        g.stroke();
        sprites[name] = c;
      }
      const SS = r * 3.2;
      const [sc, sg] = offscreen(SS, SS);
      const rg = sg.createRadialGradient(SS / 2, SS / 2, 0, SS / 2, SS / 2, SS / 2);
      rg.addColorStop(0, 'rgba(0,0,0,0.55)');
      rg.addColorStop(0.4, 'rgba(0,0,0,0.35)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      sg.fillStyle = rg;
      sg.fillRect(0, 0, SS, SS);
      shadow = { c: sc, S: SS };
    };

    layout();
    const offResize = v.onResize(layout);

    const showHint = () => {
      removeHint?.();
      let best = null;
      let bd = Infinity;
      for (let i = 0; i < COUNT; i++) {
        for (let j = i + 1; j < COUNT; j++) {
          const d = Math.hypot(balls[i].x - balls[j].x, balls[i].y - balls[j].y);
          if (d < bd) {
            bd = d;
            best = [balls[i], balls[j]];
          }
        }
      }
      const [a, b] = best;
      removeHint = api.hint({ x: a.x, y: a.y, toX: lerp(a.x, b.x, 0.7), toY: lerp(a.y, b.y, 0.7) });
    };
    showHint();
    const offHint = v.onResize(() => removeHint && showHint());

    /* ---------- Physics (position-based dynamics) ---------- */

    const bonded = (i, j) => balls[i].bonds.includes(j);

    const relabel = () => {
      balls.forEach((b) => (b.cl = -1));
      let id = 0;
      for (let i = 0; i < COUNT; i++) {
        if (balls[i].cl >= 0) continue;
        const stack = [i];
        balls[i].cl = id;
        while (stack.length) {
          const k = stack.pop();
          for (const n of balls[k].bonds) {
            if (balls[n].cl < 0) {
              balls[n].cl = id;
              stack.push(n);
            }
          }
        }
        id++;
      }
      return id;
    };

    const clackAt = (gain) => {
      if (now - lastClack < 0.022) return;
      lastClack = now;
      snd.clack(gain);
    };

    const bond = (i, j, speed) => {
      const a = balls[i];
      const b = balls[j];
      a.bonds.push(j);
      b.bonds.push(i);
      const clusters = relabel();
      snd.snap(clamp(0.55 + speed / 1400, 0.55, 1));
      api.haptic(14);
      sparks.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, t: 0 });
      removeHint?.();
      removeHint = null;
      if (clusters === 1) startRing();
    };

    const heldClusters = () => {
      const s = new Set();
      for (const h of holds.values()) s.add(balls[h.i].cl);
      return s;
    };

    const step = (dt) => {
      if (dt < 1e-4) return; // Two frames with the same timestamp would divide velocity by 0
      const S = 3;
      const h = dt / S;
      const ATT = r * 2.6;
      const fric = Math.exp(-h * 2.6);
      for (let s = 0; s < S; s++) {
        // Magnetism: only balls with a free slot (fewer than two neighbors) in different chains attract each other
        for (let i = 0; i < COUNT; i++) {
          const a = balls[i];
          if (a.bonds.length >= 2) continue;
          let slide = null;
          for (let j = 0; j < COUNT; j++) {
            if (i === j) continue;
            const b = balls[j];
            if (b.cl === a.cl) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.hypot(dx, dy) || 1e-6;
            const gap = d - 2 * r;
            if (b.bonds.length < 2) {
              if (gap > ATT || j < i) continue;
              const f = (r * 900) / Math.max(0.2, gap / r + 0.4) ** 2;
              const ux = dx / d;
              const uy = dy / d;
              if (!a.held) {
                a.vx += ux * f * h;
                a.vy += uy * f * h;
              }
              if (!b.held) {
                b.vx -= ux * f * h;
                b.vy -= uy * f * h;
              }
              if (gap < r * 0.14) {
                const rel = Math.abs((b.vx - a.vx) * ux + (b.vy - a.vy) * uy);
                bond(i, j, rel);
                if (phase !== 'play' || a.bonds.length >= 2) break;
              }
            } else if (gap < r * 0.45 && !a.held) {
              slide = b; // Touching the middle of a chain: slide along it to the nearest end
            }
          }
          if (slide) {
            let e = null;
            let ed = r * 12;
            for (const b of balls) {
              if (b.cl !== slide.cl || b.bonds.length >= 2) continue;
              const d = Math.hypot(b.x - a.x, b.y - a.y);
              if (d < ed) {
                ed = d;
                e = b;
              }
            }
            if (e) {
              const f = r * 60;
              a.vx += ((e.x - a.x) / ed) * f * h;
              a.vy += ((e.y - a.y) / ed) * f * h;
            }
          }
        }
        if (phase !== 'play') return;

        for (const b of balls) {
          if (b.held) {
            const hd = [...holds.values()].find((q) => balls[q.i] === b);
            b.px = lerp(b.x, hd.x, 0.6);
            b.py = lerp(b.y, hd.y, 0.6);
          } else {
            b.px = b.x + b.vx * h;
            b.py = b.y + b.vy * h;
          }
        }
        const inv = (b) => (b.held ? 0 : 1);
        for (let it = 0; it < 6; it++) {
          for (let i = 0; i < COUNT; i++) {
            const a = balls[i];
            // Chain: keep adjacent balls exactly touching
            for (const j of a.bonds) {
              if (j < i) continue;
              const b = balls[j];
              const wa = inv(a);
              const wb = inv(b);
              if (!wa && !wb) continue;
              const dx = b.px - a.px;
              const dy = b.py - a.py;
              const d = Math.hypot(dx, dy) || 1e-6;
              const c = (d - 2 * r) / d / (wa + wb);
              a.px += dx * c * wa;
              a.py += dy * c * wa;
              b.px -= dx * c * wb;
              b.py -= dy * c * wb;
            }
            // Keep chains from bending too sharply
            if (a.bonds.length === 2) {
              const p = balls[a.bonds[0]];
              const q = balls[a.bonds[1]];
              const dx = q.px - p.px;
              const dy = q.py - p.py;
              const d = Math.hypot(dx, dy) || 1e-6;
              const want = r * 3.3;
              if (d < want) {
                const wp = inv(p);
                const wq = inv(q);
                if (wp + wq) {
                  const c = ((d - want) / d / (wp + wq)) * 0.3;
                  p.px += dx * c * wp;
                  p.py += dy * c * wp;
                  q.px -= dx * c * wq;
                  q.py -= dy * c * wq;
                }
              }
            }
            // Collisions: balls that cannot bond (one side is already full) keep a thin gap, which shows they are not stuck together
            for (let j = i + 1; j < COUNT; j++) {
              if (bonded(i, j)) continue;
              const b = balls[j];
              const dx = b.px - a.px;
              const dy = b.py - a.py;
              const d2 = dx * dx + dy * dy;
              const minD = a.cl !== b.cl && (a.bonds.length >= 2 || b.bonds.length >= 2) ? r * 2.25 : r * 2;
              if (d2 >= minD * minD) continue;
              const wa = inv(a);
              const wb = inv(b);
              if (!wa && !wb) continue;
              const d = Math.sqrt(d2) || 1e-6;
              if (it === 0 && s === 0) {
                const rel = ((b.vx - a.vx) * dx + (b.vy - a.vy) * dy) / d;
                if (rel < -80) clackAt(Math.min(0.7, -rel / 1200));
              }
              const c = (d - minD) / d / (wa + wb);
              a.px += dx * c * wa;
              a.py += dy * c * wa;
              b.px -= dx * c * wb;
              b.py -= dy * c * wb;
            }
          }
          // Desk mat edges
          for (const b of balls) {
            if (b.held) continue;
            b.px = clamp(b.px, A.x0 + r, A.x1 - r);
            b.py = clamp(b.py, A.y0 + r, A.y1 - r);
          }
        }
        for (const b of balls) {
          let vx = (b.px - b.x) / h;
          let vy = (b.py - b.y) / h;
          // Hitting an edge: bounce back gently with a click
          if (!b.held && ((b.px <= A.x0 + r && b.vx < -60) || (b.px >= A.x1 - r && b.vx > 60))) {
            vx = -b.vx * 0.35;
            clackAt(Math.min(0.5, Math.abs(b.vx) / 1500));
          }
          if (!b.held && ((b.py <= A.y0 + r && b.vy < -60) || (b.py >= A.y1 - r && b.vy > 60))) {
            vy = -b.vy * 0.35;
            clackAt(Math.min(0.5, Math.abs(b.vy) / 1500));
          }
          const sp = Math.hypot(vx, vy);
          const k = sp > 2200 ? 2200 / sp : 1;
          b.vx = vx * k * (b.held ? 1 : fric);
          b.vy = vy * k * (b.held ? 1 : fric);
          b.x = b.px;
          b.y = b.py;
        }
      }
      // Moving chain: the contact point between adjacent balls rolls back and forth and clicks each time it turns past a set angle
      for (let i = 0; i < COUNT; i++) {
        const a = balls[i];
        for (const j of a.bonds) {
          if (j < i) continue;
          const b = balls[j];
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const key = `${i}-${j}`;
          const last = rollAng.get(key);
          rollAng.set(key, ang);
          if (last == null) continue;
          let da = ang - last;
          da = Math.atan2(Math.sin(da), Math.cos(da));
          a.roll += Math.abs(da);
          if (a.roll > 0.45) {
            clackAt(clamp(Math.abs(da) * 6, 0.08, 0.4));
            a.roll = 0;
          }
        }
      }
    };
    const rollAng = new Map();

    /* ---------- Finish: join the ends into a ring ---------- */

    const placeRing = () => {
      const n = COUNT;
      const R = r / Math.sin(Math.PI / n);
      // Place the ring at the center of the screen
      let cx = v.w / 2;
      let cy = v.h / 2;
      cx = clamp(cx, A.x0 + R + r * 1.5, A.x1 - R - r * 1.5);
      cy = clamp(cy, A.y0 + R + r * 1.5, A.y1 - R - r * 1.5);
      if (A.x1 - A.x0 < 2 * R + 3 * r) cx = (A.x0 + A.x1) / 2;
      if (A.y1 - A.y0 < 2 * R + 3 * r) cy = (A.y0 + A.y1) / 2;
      const ord = ring.order;
      // Pick the direction and starting angle that need the least movement
      let cross = 0;
      for (let k = 0; k < n; k++) {
        const a = balls[ord[k]];
        const b = balls[ord[(k + 1) % n]];
        cross += (a.x - cx) * (b.y - cy) - (a.y - cy) * (b.x - cx);
      }
      const dir = cross >= 0 ? 1 : -1;
      let sx = 0;
      let sy = 0;
      ord.forEach((i, k) => {
        const b = balls[i];
        const a = Math.atan2(b.y - cy, b.x - cx) - (dir * TAU * k) / n;
        sx += Math.cos(a);
        sy += Math.sin(a);
      });
      const a0 = Math.atan2(sy, sx);
      ring.cx = cx;
      ring.cy = cy;
      ring.R = R;
      ring.to = ord.map((_, k) => {
        const a = a0 + (dir * TAU * k) / n;
        return [cx + Math.cos(a) * R, cy + Math.sin(a) * R];
      });
    };

    const startRing = () => {
      phase = 'ring';
      for (const h of holds.values()) balls[h.i].held = false;
      holds.clear();
      // Walk from one end to the other
      let start = balls.findIndex((b) => b.bonds.length < 2);
      if (start < 0) start = 0;
      const order = [start];
      let prev = -1;
      let cur = start;
      while (order.length < COUNT) {
        const nx = balls[cur].bonds.find((j) => j !== prev);
        if (nx == null) break;
        order.push(nx);
        prev = cur;
        cur = nx;
      }
      ring = { order, t: 0, from: order.map((i) => [balls[i].x, balls[i].y]), arrived: new Set(), closed: false, glow: 0 };
      placeRing();
    };

    const ringStep = (dt) => {
      ring.t += dt;
      const n = COUNT;
      ring.order.forEach((i, k) => {
        const lag = Math.min(k, n - 1 - k) * 0.03;
        const p = clamp((ring.t - 0.15 - lag) / 0.75, 0, 1);
        const e = ease.inOutSine(p);
        const b = balls[i];
        b.x = lerp(ring.from[k][0], ring.to[k][0], e);
        b.y = lerp(ring.from[k][1], ring.to[k][1], e);
        if (p > 0.92 && !ring.arrived.has(i)) {
          ring.arrived.add(i);
          snd.clack(0.18 + 0.1 * Math.random());
        }
      });
      if (!ring.closed && ring.arrived.size === n) {
        ring.closed = true;
        snd.snap(1);
        api.haptic([10, 40, 16]);
        const a = balls[ring.order[0]];
        const b = balls[ring.order[n - 1]];
        sparks.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, t: 0 });
        doneTimer = setTimeout(() => api.done(), 380);
      }
      if (ring.closed) ring.glow = Math.min(1, ring.glow + dt / 0.5);
    };

    /* ---------- Input ---------- */

    const pick = (p) => {
      let best = -1;
      let bd = Math.max(r * 1.7, 24);
      balls.forEach((b, i) => {
        const d = Math.hypot(p.x - b.x, p.y - b.y);
        if (d < bd) {
          bd = d;
          best = i;
        }
      });
      return best;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        if (phase !== 'play') return;
        const i = pick(p);
        if (i < 0) {
          // Tap on the empty mat: the jolt rolls nearby balls away a little
          for (const b of balls) {
            const dx = b.x - p.x;
            const dy = b.y - p.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d < r * 6) {
              const k = (1 - d / (r * 6)) * r * 14;
              b.vx += (dx / d) * k;
              b.vy += (dy / d) * k;
            }
          }
          api.sfx.thud({ pitch: 1.6, gain: 0.25 });
          return;
        }
        if (heldClusters().has(balls[i].cl)) return;
        removeHint?.();
        removeHint = null;
        balls[i].held = true;
        const b = balls[i];
        // The offset between the grab point and the ball center shrinks gradually, so the ball does not jump under the finger
        holds.set(p.id, { i, x: b.x, y: b.y, ox: (b.x - p.x) * 0.5, oy: (b.y - p.y) * 0.5, sx: p.x, sy: p.y, t0: performance.now(), moved: false });
        snd.clack(0.25);
        api.haptic(5);
      },
      move(p, held) {
        const hd = holds.get(p.id);
        if (!held || !hd) return;
        if (Math.hypot(p.x - hd.sx, p.y - hd.sy) > 5) hd.moved = true;
        hd.x = clamp(p.x + hd.ox, A.x0 + r, A.x1 - r);
        hd.y = clamp(p.y + hd.oy, A.y0 + r, A.y1 - r);
      },
      up(p) {
        const hd = holds.get(p.id);
        if (!hd) return;
        holds.delete(p.id);
        const b = balls[hd.i];
        b.held = false;
        if (!hd.moved && performance.now() - hd.t0 < 300) {
          // Tap: flick the ball
          const a = rand(0, TAU);
          b.vx += Math.cos(a) * r * 9;
          b.vy += Math.sin(a) * r * 9;
          snd.clack(0.35);
        }
      },
    });

    /* ---------- Drawing ---------- */

    const draw = () => {
      ctx.drawImage(desk, 0, 0, v.w, v.h);
      const S = r * 2 + 4;
      const ss = shadow.S;

      // Glow around the ring at the end
      if (ring && ring.glow > 0 && !reducedMotion) {
        const g = ring.glow;
        const rg = ctx.createRadialGradient(ring.cx, ring.cy, ring.R - r * 1.8, ring.cx, ring.cy, ring.R + r * 2.6);
        rg.addColorStop(0, 'rgba(255,214,160,0)');
        rg.addColorStop(0.42, `rgba(255,214,160,${0.3 * g})`);
        rg.addColorStop(1, 'rgba(255,214,160,0)');
        ctx.fillStyle = rg;
        ctx.fillRect(ring.cx - ring.R - r * 4, ring.cy - ring.R - r * 4, (ring.R + r * 4) * 2, (ring.R + r * 4) * 2);
      }

      for (const b of balls) {
        const lift = b.held ? 1.6 : 1;
        ctx.globalAlpha = b.held ? 0.7 : 1;
        ctx.drawImage(shadow.c, b.x - ss / 2 + r * 0.22 * lift, b.y - ss / 2 + r * 0.35 * lift, ss, ss);
      }
      ctx.globalAlpha = 1;
      for (const b of balls) {
        const s = b.held ? S * 1.05 : S;
        ctx.drawImage(sprites[b.c], b.x - s / 2, b.y - s / 2, s, s);
      }

      if (ring && ring.glow > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const g = ring.glow;
        const pulse = reducedMotion ? 0.5 : Math.sin(Math.min(1, g) * Math.PI);
        for (const b of balls) {
          const hx = b.x - r * 0.3;
          const hy = b.y - r * 0.35;
          const rg = ctx.createRadialGradient(hx, hy, 0, hx, hy, r * 1.3);
          rg.addColorStop(0, `rgba(255,222,170,${0.12 + 0.3 * pulse})`);
          rg.addColorStop(1, 'rgba(255,222,170,0)');
          ctx.fillStyle = rg;
          ctx.fillRect(b.x - r * 1.6, b.y - r * 1.6, r * 3.2, r * 3.2);
        }
        ctx.restore();
      }

      for (const s of sparks) {
        const k = s.t;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r * lerp(0.2, 1.3, ease.outCubic(k)), 0, TAU);
        ctx.strokeStyle = `rgba(255,246,228,${0.55 * (1 - k)})`;
        ctx.lineWidth = 1.5 * (1 - k) + 0.5;
        ctx.stroke();
      }
    };

    const stopLoop = loop((dt, t) => {
      now = t / 1000;
      let moving = holds.size > 0 || sparks.length > 0 || (ring && (ring.glow < 1 || !ring.closed));
      if (phase === 'play') {
        step(dt);
        for (const b of balls) if (Math.abs(b.vx) + Math.abs(b.vy) > 0.5) moving = true;
      } else if (ring) {
        ringStep(dt);
      }
      for (const s of sparks) s.t += dt / 0.22;
      sparks = sparks.filter((s) => s.t < 1);
      if (!moving && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopLoop();
      offPointer();
      offResize();
      offHint();
      removeHint?.();
      v.destroy();
    };
  },
};
