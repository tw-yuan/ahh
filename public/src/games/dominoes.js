import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, palette, safeInsets } from '../kit.js';
import { World, Vec2, Box, Circle, Polygon, MouseJoint, AABB } from '../../vendor/planck-1.5.1.mjs';

// Dominoes (side view, real physics): dominoes on shelves fall in a chain, drop off the end of each shelf onto a ramp, and turn toward the next level.
// You can grab, fling, or tap dominoes at any time; the button at the lower right gives you more dominoes to throw. Knock over all the original dominoes to finish.
// World units are meters, and a domino is 1 tall; y points up.

const TOP = 76;
const H = 1, T = 0.2, SP = 0.6;
const GRAVITY = 22;
const STEP = 1 / 60;
const STEP_H = 0.25;       // height of the small step in the middle of a shelf
const MAX_EXTRA = 40;
const BTN = 56;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb = (c) => `rgb(${c.map((q) => clamp(q, 0, 255) | 0).join(',')})`;

export default {
  id: 'dominoes',
  label: 'Dominoes',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="14" width="7" height="24" rx="1.5"/><rect x="17" y="14" width="7" height="24" rx="1.5" transform="rotate(14 24 38)" opacity=".8"/><rect x="29" y="14" width="7" height="24" rx="1.5" transform="rotate(48 36 38)" opacity=".6"/><path d="M4 41h40" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const insets = safeInsets();
    const bottomPad = Math.max(14, insets.bottom + 8);
    const small = Math.min(v.w, v.h) < 600 || matchMedia('(pointer: coarse)').matches;

    /* ---------- Build the layout from the first screen size (later rotations only rescale) ---------- */
    const m = 12;
    const portrait = v.h > v.w * 1.1;
    const availW = v.w - m * 2;
    const availH = v.h - bottomPad - TOP - 10;
    const ppm0 = portrait ? clamp(availW / 10.2, 32, 68) : clamp(Math.min(availW / 17, availH / 7.6), 32, 72);
    const Wm = availW / ppm0;          // world width (walls on both sides)
    const Hs = availH / ppm0;          // height from the ground to the usable top
    const maxN = small ? 60 : 72;
    const k = clamp(Math.floor((Hs - 1.7) / 2.45) + 1, 2, portrait ? 6 : 3);
    const perMax = Math.floor((Wm - 3.2) / SP);
    const per = Math.min(perMax, Math.floor(maxN / k) + 2);
    const need = Math.min(Wm - 0.6, per * SP + 2.9);
    const xa = (Wm - need) / 2 + 0.3, xb = xa + need - 0.6;
    const zone = (BTN + 24 + Math.max(insets.right, insets.bottom)) / ppm0;
    const xbG = Math.min(xb, Wm - zone); // leave the right side of the ground for the button

    // Per level: direction, step, height
    const dirs = [Math.random() < 0.5 ? 1 : -1];
    for (let j = 1; j < k; j++) dirs[j] = -dirs[j - 1];
    const steps = dirs.map((_, j) => (j < k - 1 && Math.random() < 0.5 ? STEP_H : 0));
    const gBase = Math.min(3.3, (Hs - 1.5 - STEP_H) / Math.max(1, k - 1));
    const yS = [], yE = [];
    yS[k - 1] = yE[k - 1] = 0;
    for (let j = k - 2; j >= 0; j--) {
      yE[j] = yS[j + 1] + clamp(gBase - rand(0, 0.35), 2.35, 3.3);
      yS[j] = yE[j] + steps[j];
    }
    const topM = yS[0] + 1.3; // top of the structure

    /* ---------- Physics world ---------- */
    const world = new World({ gravity: Vec2(0, -GRAVITY) });
    const ground = world.createBody();
    ground.setUserData({ kind: 'static' });
    const solids = []; // static objects, for drawing
    const solid = (cx, cy, hw, hh, a = 0, kind = 'shelf', friction = 0.6) => {
      ground.createFixture(Box(hw, hh, Vec2(cx, cy), a), { friction });
      solids.push({ cx, cy, hw, hh, a, kind });
    };
    const ceil = Hs + 8;
    solid(Wm / 2, -0.5, Wm / 2 + 0.5, 0.5, 0, 'ground');
    ground.createFixture(Box(0.25, ceil / 2 + 1, Vec2(-0.25, ceil / 2), 0), { friction: 0.3 });
    ground.createFixture(Box(0.25, ceil / 2 + 1, Vec2(Wm + 0.25, ceil / 2), 0), { friction: 0.3 });
    ground.createFixture(Box(Wm / 2 + 0.5, 0.25, Vec2(Wm / 2, ceil + 0.25), 0), { friction: 0.3 });
    // A sloped block under the button keeps dominoes from getting stuck behind it
    const wedge = [Vec2(Wm - zone, 0), Vec2(Wm, 0), Vec2(Wm, zone * 0.5)];
    ground.createFixture(Polygon(wedge), { friction: 0.02 });

    // Domino colors: a soft gradient across three swatches along the path
    const stops = shuffle(['rose', 'amber', 'sage', 'sky', 'plum']).slice(0, 3).map((key) => {
      const c = hex(palette[key]);
      const l = (c[0] + c[1] + c[2]) / 3;
      return c.map((q) => clamp(l + (q - l) * 1.45, 0, 255));
    });
    const colorAt = (t) => {
      const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), r = f - i;
      return stops[i].map((c, j) => lerp(c, stops[i + 1][j], r));
    };

    const doms = [];  // all dominoes {body, orig, dir, fill, fade, snd}
    const extras = [];
    const makeDom = (x, y, angle, color, orig, dir = 1) => {
      const body = world.createDynamicBody({ position: Vec2(x, y), angle });
      body.createFixture(Box(T / 2, H / 2), { density: 1, friction: 0.5, restitution: 0.05 });
      const d = { body, orig, dir, fill: rgb(color), fade: 0, snd: 0, sprite: null };
      body.setUserData({ kind: 'dom', d });
      doms.push(d);
      return d;
    };
    // Pre-render each domino to a small image so each frame needs only one drawImage
    const sprite = (d) => {
      const c = d.sprite || document.createElement('canvas');
      const w = Math.max(2, Math.round(T * ppm * v.dpr)), h = Math.max(4, Math.round(H * ppm * v.dpr));
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = d.fill;
      g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,250,240,0.2)';
      g.fillRect(0, 0, w * 0.3, h);
      g.fillStyle = 'rgba(20,12,6,0.16)';
      g.fillRect(w * 0.78, 0, w * 0.22, h);
      g.fillStyle = 'rgba(30,20,12,0.3)';
      g.fillRect(0, h / 2 - v.dpr * 0.6, w, v.dpr * 1.2);
      d.sprite = c;
    };

    // Lay out dominoes, shelves, and ramps level by level
    const spots = [];
    let prevE = 0;
    for (let j = 0; j < k; j++) {
      const d = dirs[j];
      const last = j === k - 1;
      const nb = j + 1 === k - 1 ? [xa, xbG] : [xa, xb];
      const s = j === 0 ? (d > 0 ? xa + 0.3 : xb - 0.3) : prevE - 0.15 * dirs[j - 1];
      const E = last ? 0 : d > 0 ? nb[1] - 1.95 : nb[0] + 1.95;
      const e = last ? (d > 0 ? xbG - 0.4 : xa + 0.4) : E - 0.35 * d;
      const dist = (e - s) * d;
      const n = Math.max(2, Math.floor(dist / SP) + 1);
      const gap = dist / (n - 1);
      const stepAt = steps[j] ? Math.floor(rand(0.35, 0.65) * (n - 1)) : -1;
      const xs = stepAt >= 0 ? s + (stepAt + 0.5) * gap * d : null;
      for (let i = 0; i < n; i++) {
        spots.push([s + i * gap * d, (stepAt >= 0 && i <= stepAt ? yS[j] : yE[j]) + H / 2, d]);
      }
      if (!last) {
        // Shelf: the starting end extends under the ramp that drops from the level above
        const outer = j === 0 ? s - 0.45 * d : prevE + 2.05 * dirs[j - 1];
        const lo = Math.min(outer, E), hi = Math.max(outer, E);
        if (xs == null) {
          solid((lo + hi) / 2, yE[j] - 0.1, (hi - lo) / 2, 0.1);
        } else {
          const [a1, b1] = d > 0 ? [lo, xs] : [xs, hi];
          const [a2, b2] = d > 0 ? [xs, hi] : [lo, xs];
          solid((a1 + b1) / 2, yS[j] - 0.1, (b1 - a1) / 2, 0.1);
          solid((a2 + b2) / 2, yE[j] - 0.1, (b2 - a2) / 2, 0.1);
        }
        // Ramp and post for the next level: guide falling dominoes back the other way
        const y2 = yS[j + 1];
        const p1 = [E + 0.3 * d, y2 + 0.9], p2 = [E + 1.9 * d, y2 + 2.0];
        const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        solid((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, len / 2, 0.06, Math.atan2(p2[1] - p1[1], p2[0] - p1[0]), 'ramp', 0.15);
        solid(p2[0] - 0.08 * d, y2 + 1.0, 0.05, 1.0, 0, 'post');
      }
      prevE = E;
    }
    spots.forEach(([x, y, d], i) => makeDom(x, y, 0, colorAt(i / Math.max(1, spots.length - 1)), true, d));
    const origs = doms.slice();

    /* ---------- Layout ---------- */
    let ppm = ppm0, ox = 0, oy = 0;
    let bg = null;
    let dirty = true;
    const toScreen = (x, y) => [ox + x * ppm, oy - y * ppm];
    const toWorld = (p) => Vec2((p.x - ox) / ppm, (oy - p.y) / ppm);

    const drawStatic = () => {
      bg = document.createElement('canvas');
      bg.width = Math.round(v.w * v.dpr);
      bg.height = Math.round(v.h * v.dpr);
      const g = bg.getContext('2d');
      g.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      const rect = (s, dx, dy, fill) => {
        const [sx, sy] = toScreen(s.cx, s.cy);
        g.save();
        g.translate(sx + dx, sy + dy);
        g.rotate(-s.a);
        g.fillStyle = fill;
        g.fillRect(-s.hw * ppm, -s.hh * ppm, s.hw * 2 * ppm, s.hh * 2 * ppm);
        g.restore();
      };
      // Ground: a dark wooden table
      const [, gy] = toScreen(0, 0);
      const [gx0] = toScreen(-0.1, 0), [gx1] = toScreen(Wm + 0.1, 0);
      const grad = g.createLinearGradient(0, gy, 0, v.h);
      grad.addColorStop(0, '#3b2e24');
      grad.addColorStop(1, '#241c16');
      g.fillStyle = grad;
      g.fillRect(gx0, gy, gx1 - gx0, v.h - gy);
      g.fillStyle = 'rgba(255,228,196,0.12)';
      g.fillRect(gx0, gy, gx1 - gx0, 1.5);
      for (const s of solids) {
        if (s.kind !== 'ground') rect(s, 4, 6, 'rgba(0,0,0,0.28)');
      }
      g.beginPath();
      wedge.forEach((q, i) => { const [x, y] = toScreen(q.x, q.y); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath();
      g.fillStyle = '#33281f';
      g.fill();
      const [wx0, wy0] = toScreen(wedge[0].x, 0), [wx1, wy1] = toScreen(wedge[2].x, wedge[2].y);
      g.beginPath();
      g.moveTo(wx0, wy0);
      g.lineTo(wx1, wy1);
      g.strokeStyle = 'rgba(255,226,190,0.18)';
      g.lineWidth = 1.5;
      g.stroke();
      for (const s of solids) {
        if (s.kind === 'ground') continue;
        if (s.kind === 'shelf') {
          // Small bracket under the shelf
          const [lx, ly] = toScreen(s.cx - s.hw * 0.7, s.cy - s.hh);
          const [rx] = toScreen(s.cx + s.hw * 0.7, s.cy - s.hh);
          g.fillStyle = '#2c241d';
          for (const bx of [lx, rx]) {
            g.beginPath();
            g.moveTo(bx - 2, ly);
            g.lineTo(bx + 2, ly);
            g.lineTo(bx + 2, ly + ppm * 0.42);
            g.closePath();
            g.fill();
          }
        }
        rect(s, 0, 0, s.kind === 'post' ? '#3a2d23' : '#5b4534');
        if (s.kind !== 'post') {
          const e = s.hh - 0.025;
          rect({ ...s, cx: s.cx - Math.sin(s.a) * e, cy: s.cy + Math.cos(s.a) * e, hh: 0.025 }, 0, 0, 'rgba(255,226,190,0.22)');
        }
      }
    };

    /* ---------- Button for extra dominoes ---------- */
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'icon';
    btn.setAttribute('aria-label', 'Get a domino');
    btn.innerHTML = '<svg viewBox="0 0 24 24"><rect x="4.5" y="3.5" width="7" height="17" rx="1.6"/><path d="M4.5 12h7" opacity=".55"/><path d="M18 8.5v7M14.5 12h7"/></svg>';
    btn.style.position = 'absolute';
    btn.style.setProperty('inline-size', `${BTN}px`);
    btn.style.setProperty('block-size', `${BTN}px`);
    btn.style.zIndex = '1';
    const svg = btn.querySelector('svg');
    svg.style.setProperty('inline-size', '26px');
    svg.style.setProperty('block-size', '26px');
    stage.append(btn);
    const placeButton = () => {
      btn.style.right = `${Math.max(16, insets.right + 12)}px`;
      btn.style.bottom = `${Math.max(16, insets.bottom + 12)}px`;
    };

    const layout = () => {
      const aw = v.w - m * 2, ah = v.h - bottomPad - TOP - 10;
      ppm = Math.min(aw / Wm, ah / Math.max(topM, 2));
      ox = (v.w - Wm * ppm) / 2;
      oy = v.h - bottomPad;
      drawStatic();
      placeButton();
      doms.forEach(sprite);
      dirty = true;
    };

    /* ---------- Hint ---------- */
    let removeHint = null;
    let hintTarget = null;
    const showHint = (d) => {
      removeHint?.();
      hintTarget = d;
      const p = d.body.getWorldPoint(Vec2(0, 0.15));
      const [x, y] = toScreen(p.x, p.y);
      removeHint = api.hint({ x, y });
    };
    const clearHint = () => {
      removeHint?.();
      removeHint = null;
      hintTarget = null;
    };

    layout();
    showHint(origs[0]);
    const offResize = v.onResize(() => {
      layout();
      if (hintTarget) showHint(hintTarget);
    });

    // Check whether a shelf blocks the drop from directly above; if so, look to the side for a clear path down
    const clearX = (x, y) => {
      const blocked = (q) => solids.some((s) => s.kind === 'shelf' && s.cy > y + 0.6 && Math.abs(q - s.cx) < s.hw + 0.35);
      for (let r = 0; r < 4; r += 0.1) {
        for (const q of [x - r, x + r]) if (q > 0.5 && q < Wm - 0.5 && !blocked(q)) return q;
      }
      return x;
    };
    let firstStanding = null;
    const spawn = () => {
      let x = rand(0.2, 0.8) * Wm;
      if (firstStanding && Math.random() < (removeHint ? 0.8 : 0.5)) {
        // Only a domino landing "behind" it (the side the chain comes from) knocks it forward
        const p = firstStanding.body.getPosition();
        x = clearX(p.x - firstStanding.dir * 0.45, p.y) + rand(-0.3, 0.3);
      }
      x = clamp(x, 0.7, Wm - 0.7);
      const color = stops[Math.floor(Math.random() * stops.length)].map((q) => q * rand(0.9, 1.08));
      const d = makeDom(x, Math.min((oy + 40) / ppm, ceil - 1), rand(-0.5, 0.5) + (Math.random() < 0.5 ? Math.PI / 2 : 0), color, false);
      d.body.setAngularVelocity(rand(-4, 4));
      sprite(d);
      extras.push(d);
      if (extras.filter((e) => !e.fade).length > MAX_EXTRA) extras.find((e) => !e.fade).fade = 0.4;
      api.sfx.click({ pitch: 0.75, gain: 0.35 });
      api.haptic(5);
      dirty = true;
    };
    let repeat = 0;
    const stopRepeat = () => { clearTimeout(repeat); repeat = 0; };
    const onBtnDown = (e) => {
      if (e.button > 0) return;
      clearHint();
      spawn();
      stopRepeat();
      const again = (ms) => { repeat = setTimeout(() => { spawn(); again(200); }, ms); };
      again(380);
    };
    const onBtnClick = (e) => { if (e.detail === 0) spawn(); };
    btn.addEventListener('pointerdown', onBtnDown);
    btn.addEventListener('pointerup', stopRepeat);
    btn.addEventListener('pointercancel', stopRepeat);
    btn.addEventListener('pointerleave', stopRepeat);
    btn.addEventListener('click', onBtnClick);

    /* ---------- Sound: based on impact force ---------- */
    const fresh = new Set();
    let lastSnd = 0;
    world.on('begin-contact', (c) => fresh.add(c));
    world.on('end-contact', (c) => fresh.delete(c));
    world.on('post-solve', (c, imp) => {
      if (!fresh.has(c)) return;
      fresh.delete(c);
      const ua = c.getFixtureA().getBody().getUserData() || {};
      const ub = c.getFixtureB().getBody().getUserData() || {};
      const ni = imp.normalImpulses;
      const jn = ((ni[0] || 0) + (c.getManifold().pointCount > 1 ? ni[1] || 0 : 0)) / 0.2; // domino mass is about 0.2
      const now = performance.now();
      if (now - lastSnd < 14) return;
      const da = ua.d, db = ub.d;
      if ((da && now - da.snd < 90) || (db && now - db.snd < 90)) return;
      const hard = ua.kind === 'static' || ub.kind === 'static';
      if (hard ? jn < 0.9 : jn < 0.25) return;
      lastSnd = now;
      if (da) da.snd = now;
      if (db) db.snd = now;
      if (hard) api.sfx.thud({ pitch: rand(1.1, 1.5), gain: clamp(jn / 7, 0.08, 0.55) });
      else api.sfx.tick({ pitch: rand(0.9, 1.14), gain: clamp(jn / 2.6, 0.12, 0.85) });
    });

    /* ---------- Pointer: tap = gentle push, drag = grab and fling, drag on empty space = finger flick ---------- */
    const ptrs = new Map();
    const gap = (d, wp) => {
      const lp = d.body.getLocalPoint(wp);
      return Math.hypot(Math.max(0, Math.abs(lp.x) - T / 2), Math.max(0, Math.abs(lp.y) - H / 2));
    };
    const pick = (wp, prefer) => {
      const r = Math.max(0.4, 22 / ppm);
      if (prefer && gap(prefer, wp) < r) return prefer; // A tap near the hinted domino means the player wants to push it
      let best = null, bd = r;
      for (const d of doms) {
        if (d.fade) continue;
        const dist = gap(d, wp);
        if (dist < bd) { bd = dist; best = d; }
      }
      return best;
    };
    const clampW = (wp) => Vec2(clamp(wp.x, 0.15, Wm - 0.15), clamp(wp.y, 0.1, ceil - 0.6));

    const grab = (st, wp) => {
      const b = st.d.body;
      st.joint = world.createJoint(new MouseJoint({ maxForce: 700 * b.getMass(), frequencyHz: 6, dampingRatio: 0.75 }, ground, b, b.getWorldPoint(st.local)));
      st.joint.setTarget(clampW(wp));
      b.setAwake(true);
      st.mode = 'grab';
      api.sfx.click({ pitch: 1.2, gain: 0.25 });
    };
    const release = (st) => {
      if (st.joint) { world.destroyJoint(st.joint); st.joint = null; }
      if (st.finger) { world.destroyBody(st.finger); st.finger = null; }
    };
    // Whether one side is pressed against something else (push from the other side only when packed in a row; the next domino at normal spacing doesn't count)
    const freeSide = (b, side) => {
      const p = b.getWorldPoint(Vec2(0, 0.2));
      const x0 = p.x + side * 0.13, x1 = p.x + side * 0.3;
      let free = true;
      world.queryAABB(new AABB(Vec2(Math.min(x0, x1), p.y - 0.25), Vec2(Math.max(x0, x1), p.y + 0.25)), (f) => {
        if (f.getBody() !== b && !f.getBody().isKinematic()) free = false;
        return free;
      });
      return free;
    };
    const tap = (st, wp) => {
      const d = st.d, b = d.body;
      const dx = b.getPosition().x - wp.x;
      let dir = Math.sign(dx);
      let pop = false;
      if (Math.abs(dx) < 0.04) {
        const f1 = freeSide(b, d.dir), f2 = freeSide(b, -d.dir);
        dir = f1 || !f2 ? d.dir : -d.dir;
        pop = !f1 && !f2; // pinned on both sides: pop it upward
      }
      // Repeated taps on the same domino push harder each time, so even stuck ones can fall
      const now = performance.now();
      d.taps = now - (d.tapT || 0) < 3000 ? (d.taps || 1) + 1 : 1;
      d.tapT = now;
      const k = Math.min(4, 1 + 0.7 * (d.taps - 1));
      const up = pop ? 3 + 1.2 * (k - 1) : 0.6 * (k - 1);
      b.applyLinearImpulse(Vec2(dir * b.getMass() * (pop ? 1.2 : 2.6) * k, b.getMass() * up), b.getWorldPoint(Vec2(0, 0.38)), true);
      api.sfx.tick({ pitch: 1.2, gain: 0.3 });
      api.haptic(6);
    };
    const puff = (wp) => {
      let hit = false;
      for (const d of doms) {
        const p = d.body.getPosition();
        const dx = p.x - wp.x, dy = p.y - wp.y, dist = Math.hypot(dx, dy);
        if (dist > 1.3 || dist < 1e-3) continue;
        const f = (1 - dist / 1.3) * d.body.getMass() * 3.2;
        d.body.applyLinearImpulse(Vec2((dx / dist) * f, (dy / dist) * f * 0.5 + f * 0.3), d.body.getWorldPoint(Vec2(0, 0.3)), true);
        hit = true;
      }
      if (hit) api.sfx.swish({ dur: 0.18, gain: 0.35, from: 900, to: 2400 });
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        const hinted = hintTarget;
        clearHint();
        const wp = toWorld(p);
        const d = pick(wp, hinted);
        const st = { sx: p.x, sy: p.y, t0: performance.now(), d, wp, joint: null, finger: null, moved: false };
        if (d) {
          const lp = d.body.getLocalPoint(wp);
          st.local = Vec2(clamp(lp.x, -T / 2, T / 2), clamp(lp.y, -H / 2, H / 2));
          st.mode = 'pending';
        } else {
          st.mode = 'finger';
          st.finger = world.createKinematicBody({ position: clampW(wp), bullet: true });
          st.finger.createFixture(Circle(0.2), { friction: 0.4 });
          st.finger.setUserData({ kind: 'finger' });
        }
        ptrs.set(p.id, st);
        dirty = true;
      },
      move(p, held) {
        const st = ptrs.get(p.id);
        if (!held || !st) return;
        st.wp = toWorld(p);
        if (Math.hypot(p.x - st.sx, p.y - st.sy) > 8) st.moved = true;
        if (st.mode === 'pending' && st.moved && !st.d.fade) grab(st, st.wp);
        else if (st.mode === 'grab' && st.joint) st.joint.setTarget(clampW(st.wp));
      },
      up(p) {
        const st = ptrs.get(p.id);
        if (!st) return;
        ptrs.delete(p.id);
        const quick = performance.now() - st.t0 < 260 && !st.moved;
        if (st.mode === 'pending' && !st.d.fade) tap(st, toWorld(p));
        else if (st.mode === 'finger' && quick) puff(toWorld(p));
        release(st);
        dirty = true;
      },
    });

    /* ---------- Drawing ---------- */
    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.canvas.width, v.canvas.height);
      ctx.drawImage(bg, 0, 0);
      const dpr = v.dpr;
      const hw = (T / 2) * ppm, hh = (H / 2) * ppm;
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      for (const d of doms) {
        const p = d.body.getPosition(), a = d.body.getAngle();
        const c = Math.cos(a), s = Math.sin(a);
        const [sx, sy] = toScreen(p.x, p.y);
        ctx.globalAlpha = d.fade ? d.fade / 0.4 : 1;
        ctx.setTransform(dpr * c, -dpr * s, dpr * s, dpr * c, dpr * (sx + 3), dpr * (sy + 5));
        ctx.fillRect(-hw, -hh, hw * 2, hh * 2);
      }
      for (const d of doms) {
        const p = d.body.getPosition(), a = d.body.getAngle();
        const c = Math.cos(a), s = Math.sin(a);
        const [sx, sy] = toScreen(p.x, p.y);
        ctx.globalAlpha = d.fade ? d.fade / 0.4 : 1;
        ctx.setTransform(dpr * c, -dpr * s, dpr * s, dpr * c, dpr * sx, dpr * sy);
        ctx.drawImage(d.sprite, -hw, -hh, hw * 2, hh * 2);
      }
      ctx.globalAlpha = 1;
      // Finger position while dragging on empty space
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const st of ptrs.values()) {
        if (!st.finger) continue;
        const p = st.finger.getPosition();
        const [sx, sy] = toScreen(p.x, p.y);
        ctx.beginPath();
        ctx.arc(sx, sy, 0.2 * ppm, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(239,232,220,0.1)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(239,232,220,0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    /* ---------- Main loop ---------- */
    let acc = 0;
    let lastProgress = performance.now();
    let lastFallen = -1;
    let allFallenOnce = false;
    let finished = false;
    let doneTimer = 0;

    const stopLoop = loop((dt) => {
      const now = performance.now();

      for (const st of ptrs.values()) {
        // Holding still for a moment also counts as a grab
        if (st.mode === 'pending' && now - st.t0 > 200 && !st.d.fade) grab(st, st.wp);
        if (st.finger) {
          const p = st.finger.getPosition(), t = clampW(st.wp);
          st.finger.setLinearVelocity(Vec2(clamp((t.x - p.x) / STEP, -40, 40) * 0.5, clamp((t.y - p.y) / STEP, -40, 40) * 0.5));
        }
      }

      // Fade out extra dominoes
      for (let i = extras.length - 1; i >= 0; i--) {
        const d = extras[i];
        if (!d.fade) continue;
        d.fade -= dt;
        dirty = true;
        if (d.fade <= 0) {
          for (const [id, st] of ptrs) if (st.d === d) { release(st); ptrs.delete(id); }
          world.destroyBody(d.body);
          extras.splice(i, 1);
          doms.splice(doms.indexOf(d), 1);
        }
      }

      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 3) { world.step(STEP, 6, 2); acc -= STEP; n++; }
      if (n === 3) acc = 0;

      let awake = ptrs.size > 0;
      for (const d of doms) {
        const b = d.body;
        // Corner under the button: gently push things out so they don't get stuck behind it
        const p = b.getPosition();
        if (p.x > Wm - zone * 1.15 && p.y < zone * 1.6) b.applyForceToCenter(Vec2(-b.getMass() * 10, 0), true);
        if (b.isAwake()) awake = true;
      }

      // Completion check: all original dominoes have fallen and are mostly at rest.
      // A domino at rest tilted more than about 20° must be leaning on something, so it counts as fallen (otherwise one stuck on a slope or in a pile would block completion forever)
      let fallen = 0, still = true;
      firstStanding = null;
      for (const d of origs) {
        const b = d.body;
        if (Math.abs(Math.cos(b.getAngle())) < 0.94) {
          fallen++;
          if (b.isAwake() && (b.getLinearVelocity().length() > 0.3 || Math.abs(b.getAngularVelocity()) > 0.6)) still = false;
        } else if (!firstStanding) {
          firstStanding = d;
        }
      }
      for (const st of ptrs.values()) if (st.joint && st.d.orig) still = false;
      if (fallen !== lastFallen || ptrs.size) { lastFallen = fallen; lastProgress = now; }
      if (fallen === origs.length && !allFallenOnce) { allFallenOnce = true; api.haptic(14); }
      if (!finished && fallen === origs.length && still) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 350);
      }
      // If no new domino has fallen for a while and some are still standing, hint the first standing one
      if (!finished && firstStanding && !removeHint && now - lastProgress > 1800) {
        // Prefer one with room beside it that can be pushed
        const ok = origs.find((d) => Math.abs(Math.cos(d.body.getAngle())) >= 0.94 && (freeSide(d.body, d.dir) || freeSide(d.body, -d.dir)));
        showHint(ok || firstStanding);
      }

      if (!awake && !dirty) return;
      dirty = false;
      draw();
    });

    return () => {
      clearTimeout(doneTimer);
      stopRepeat();
      stopLoop();
      offPointer();
      offResize();
      clearHint();
      btn.removeEventListener('pointerdown', onBtnDown);
      btn.removeEventListener('pointerup', stopRepeat);
      btn.removeEventListener('pointercancel', stopRepeat);
      btn.removeEventListener('pointerleave', stopRepeat);
      btn.removeEventListener('click', onBtnClick);
      btn.remove();
      for (const st of ptrs.values()) release(st);
      ptrs.clear();
      v.destroy();
    };
  },
};
