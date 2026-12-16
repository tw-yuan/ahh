import { makeCanvas, loop, onPointer, clamp, lerp, rand, shuffle, palette } from '../kit.js';

// 推骨牌：一長串骨牌排成圖形，點任一張就往前連鎖倒下。全部倒完就完成。
// 世界座標以骨牌高度為 1；x 向右、y 朝向觀看者、z 向上，用帶一點透視的俯視投影。

const TOP = 76;
const CY = 0.8;  // 地面縱向壓縮
const SV = 0.62; // 立起的高度在畫面上的比例
const T = 0.16, W = 0.5, GAP = 0.52; // 厚度、寬度、間距
const PHC = Math.asin((GAP - T) / 1); // 碰到下一張的角度
const K = 0.68;  // 靠在下一張身上時，角度跟著下一張的比例
const S0 = 0.18; // 被推的那一刻已經有的初速（以時間比例表示）
const HALF_PI = Math.PI / 2;
const CAM = { y: SV, z: CY };
const LIGHT = (() => { const l = Math.hypot(0.45, 0.55, 0.9); return [-0.45 / l, -0.55 / l, 0.9 / l]; })();
const SH = { x: 0.3, y: 0.36 }; // 每單位高度的影子位移

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/* ---------- 圖形：回傳地面上的點（px），之後再等距取樣 ---------- */

function spiral(ax, ay) {
  const r1 = Math.min(ax, ay);
  const kx = Math.min(ax / r1, 1.45), ky = Math.min(ay / r1, 1.45);
  const turns = clamp(r1 / 70, 2.6, 4);
  const r0 = r1 * 0.17;
  const th0 = rand(0, Math.PI * 2), dir = Math.random() < 0.5 ? 1 : -1;
  const pts = [];
  const end = turns * Math.PI * 2;
  for (let t = 0; t <= end; t += 0.02) {
    const r = r0 + (r1 - r0) * (t / end);
    pts.push([Math.cos(th0 + dir * t) * r * kx, Math.sin(th0 + dir * t) * r * ky]);
  }
  return { pts: pts.reverse(), lane: ((r1 - r0) / turns) * Math.min(kx, ky) };
}

function serpentine(ax, ay, pref) {
  const tall = ay > ax;
  const longH = tall ? ay : ax, shortH = tall ? ax : ay;
  let k = clamp(Math.round((longH * 2) / (pref * 2.6)) + 1, 3, 7);
  let lane = (longH * 2) / (k - 1);
  while (lane > shortH * 0.9 && k < 9) { k++; lane = (longH * 2) / (k - 1); }
  const r = lane / 2, s = shortH - r;
  const pts = [];
  for (let j = 0; j < k; j++) {
    const p = -longH + j * lane, d = j % 2 ? -1 : 1;
    for (let q = -s; q <= s; q += 4) pts.push([q * d, p]);
    if (j < k - 1) {
      for (let a = 0.08; a < Math.PI; a += 0.08) pts.push([d * (s + Math.sin(a) * r), p + r - Math.cos(a) * r]);
    }
  }
  return { pts: pts.map(([q, p]) => (tall ? [q, p] : [p, q])), lane };
}

function wave(ax, ay) {
  const tall = ay > ax;
  const longH = tall ? ay : ax, shortH = tall ? ax : ay;
  const f = longH / shortH > 1.6 ? 2.5 : 1.5;
  const A = shortH * 0.78, ph = Math.random() < 0.5 ? 0 : Math.PI;
  const pts = [];
  for (let t = -longH; t <= longH; t += 3) {
    const o = A * Math.sin(((t + longH) / (longH * 2)) * Math.PI * 2 * f + ph);
    pts.push(tall ? [o, t] : [t, o]);
  }
  return { pts, lane: Infinity };
}

function heart(ax, ay) {
  const s = Math.min(ax / 16.5, ay / 15);
  const pts = [];
  // 頭尾在上方凹口各留一段空隙，避免第一張和最後一張貼在一起
  for (let t = 0.34; t <= Math.PI * 2 - 0.34; t += 0.01) {
    const x = 16 * Math.sin(t) ** 3;
    const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
    pts.push([x * s, (y - 2.5) * s]);
  }
  return { pts, lane: Infinity };
}

function resample(pts, step) {
  const out = [pts[0]];
  let [px, py] = pts[0];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    let seg = Math.hypot(x1 - px, y1 - py);
    while (acc + seg >= step) {
      const t = (step - acc) / seg;
      px += (x1 - px) * t;
      py += (y1 - py) * t;
      out.push([px, py]);
      seg = Math.hypot(x1 - px, y1 - py);
      acc = 0;
    }
    acc += seg;
    px = x1;
    py = y1;
  }
  return out;
}

// 凸包（單調鏈），用來畫影子
function hull(p) {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

const FACES = [[1, 3, 7, 5], [0, 2, 6, 4], [2, 3, 7, 6], [0, 1, 5, 4], [4, 5, 7, 6], [0, 1, 3, 2]];

export default {
  id: 'dominoes',
  label: '推骨牌',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="14" width="7" height="24" rx="1.5"/><rect x="17" y="14" width="7" height="24" rx="1.5" transform="rotate(14 24 38)" opacity=".8"/><rect x="29" y="14" width="7" height="24" rx="1.5" transform="rotate(48 36 38)" opacity=".6"/><path d="M4 41h40" opacity=".45"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;

    /* ---------- 依第一次的畫面決定圖形與骨牌數 ---------- */
    const m0 = v.w < 520 ? 18 : 36;
    const aw0 = v.w - m0 * 2, ah0 = v.h - TOP - 36;
    const pref = clamp(Math.min(aw0 / 2, ah0 / CY / 2) / 7.5, 18, 42);
    const axp = Math.min(aw0 / 2, 430) - pref * 0.6;
    const ayp = Math.min(ah0 / CY / 2, 370) - pref * 0.9;
    const kind = ['spiral', 'serpentine', 'wave', 'heart'][Math.floor(Math.random() * 4)];
    const shape = { spiral, serpentine, wave, heart }[kind](axp, ayp, pref);
    let len = 0;
    for (let i = 1; i < shape.pts.length; i++) len += Math.hypot(shape.pts[i][0] - shape.pts[i - 1][0], shape.pts[i][1] - shape.pts[i - 1][1]);
    let hd = Math.min(pref, shape.lane / 1.35);
    if (len / (GAP * hd) > 190) hd = len / (190 * GAP);
    if (len / (GAP * hd) < 60) hd = Math.max(16, len / (60 * GAP));
    if (kind !== 'spiral' && Math.random() < 0.5) shape.pts.reverse();
    const spots = resample(shape.pts, GAP * hd).map(([x, y]) => [x / hd, y / hd]);
    const n = spots.length;

    const stops = (() => {
      const all = shuffle(['rose', 'amber', 'sage', 'sky', 'plum']);
      // 比色票再飽和一點，深色桌面上才不會灰掉
      return all.slice(0, 3).map((k) => {
        const c = hex(palette[k]);
        const l = (c[0] + c[1] + c[2]) / 3;
        return c.map((q) => clamp(l + (q - l) * 1.35, 0, 255));
      });
    })();
    const colorAt = (t) => {
      const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), k = f - i;
      return stops[i].map((c, j) => lerp(c, stops[i + 1][j], k));
    };

    const base = clamp(15 / n, 0.07, 0.17);
    const doms = spots.map(([x, y], i) => {
      const [x0, y0] = spots[Math.max(0, i - 1)], [x1, y1] = spots[Math.min(n - 1, i + 1)];
      return {
        i, x, y, a: Math.atan2(y1 - y0, x1 - x0),
        rgb: colorAt(i / Math.max(1, n - 1)),
        st: 0, tau: 0, phi: 0, hit: false, done: false,
        dur: (base * (1 - 0.22 * (i / n))) / 0.224,
        cache: null,
      };
    });
    let ax = 0, ay = 0;
    for (const [x, y] of spots) { ax = Math.max(ax, Math.abs(x)); ay = Math.max(ay, Math.abs(y)); }
    ax += 0.8;
    ay += 0.9;
    const PK = 0.08 / ay;

    /* ---------- 排版與投影 ---------- */
    let Hd = hd, SX = 0, SY = 0, ver = 0;
    let dirty = true;
    let removeHint = null;

    const layout = () => {
      const m = v.w < 520 ? 18 : 36;
      const aw = v.w - m * 2, ah = v.h - TOP - 36;
      Hd = Math.min(aw / (ax * 2 * 1.08), ah / (ay * 2 * CY * 1.04 + SV + 0.3), hd * 1.25);
      SX = v.w / 2;
      SY = (TOP + 8 + v.h - 28) / 2 + (SV * Hd - ay * CY * Hd * 0.16) / 2;
      ver++;
      dirty = true;
    };
    layout();

    const proj = (x, y, z) => {
      const s = 1 + PK * y;
      return [SX + x * Hd * s, SY + (y * CY - z * SV) * Hd * s];
    };

    const showHint = () => {
      removeHint?.();
      const first = doms.find((d) => !d.st);
      if (!first) return;
      const [x, y] = proj(first.x, first.y, 0.5);
      removeHint = api.hint({ x, y });
    };
    showHint();
    const offResize = v.onResize(() => {
      layout();
      if (removeHint) showHint();
    });

    /* ---------- 幾何 ---------- */
    const build = (d) => {
      const ca = Math.cos(d.a), sa = Math.sin(d.a);
      const c = Math.cos(d.phi), s = Math.sin(d.phi);
      const P = [];
      const G = [];
      for (let k = 0; k < 8; k++) {
        const u = (k & 1 ? 0.5 : -0.5) * T, w = (k & 2 ? 0.5 : -0.5) * W, z = k & 4 ? 1 : 0;
        const du = u - T / 2;
        const uu = T / 2 + du * c + z * s, zz = -du * s + z * c;
        const x = d.x + uu * ca - w * sa, y = d.y + uu * sa + w * ca;
        P.push(proj(x, y, zz));
        G.push([x + zz * SH.x, y + zz * SH.y]);
      }
      const nU = [c * ca, c * sa, -s], nV = [-sa, ca, 0], nZ = [s * ca, s * sa, c];
      const normals = [nU, nU.map((q) => -q), nV, nV.map((q) => -q), nZ, nZ.map((q) => -q)];
      const faces = [];
      FACES.forEach((f, j) => {
        const nn = normals[j];
        if (nn[1] * CAM.y + nn[2] * CAM.z <= 0.0001) return;
        const b = 0.68 + 0.44 * Math.max(0, nn[0] * LIGHT[0] + nn[1] * LIGHT[1] + nn[2] * LIGHT[2]);
        const col = `rgb(${d.rgb.map((q) => Math.min(255, q * b) | 0).join(',')})`;
        let line = null;
        if (j < 2) {
          // 大面中間那條分隔線
          const [a0, a1, b0, b1] = j === 0 ? [1, 5, 3, 7] : [0, 4, 2, 6];
          const mid = (p, q) => [(P[p][0] + P[q][0]) / 2, (P[p][1] + P[q][1]) / 2];
          const e0 = mid(a0, a1), e1 = mid(b0, b1);
          line = [lerp(e0[0], e1[0], 0.16), lerp(e0[1], e1[1], 0.16), lerp(e0[0], e1[0], 0.84), lerp(e0[1], e1[1], 0.84)];
        }
        faces.push({ pts: f.map((k) => P[k]), col, line, top: j === 4 });
      });
      const shadow = hull(G).map(([x, y]) => proj(x, y, 0));
      const cyw = d.y + sa * 0.5 * s, czw = 0.5 * c;
      d.cache = { phi: d.phi, ver, faces, shadow, depth: cyw * SV + czw * CY };
    };
    const geo = (d) => {
      if (!d.cache || d.cache.phi !== d.phi || d.cache.ver !== ver) build(d);
      return d.cache;
    };

    /* ---------- 推倒 ---------- */
    let finished = false;
    let doneTimer = 0;
    let fallen = 0;

    const push = (d) => {
      if (d.st) return;
      d.st = 1;
      d.tau = S0 * d.dur;
      fallen++;
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        let best = null, bd = Math.max(30, Hd * 0.95) ** 2;
        for (const d of doms) {
          if (d.st) continue;
          const [x, y] = proj(d.x, d.y, 0.45);
          const dd = (x - p.x) ** 2 + (y - p.y) ** 2;
          if (dd < bd) { bd = dd; best = d; }
        }
        if (!best) return;
        removeHint?.();
        removeHint = null;
        push(best);
        api.sfx.tick({ pitch: 0.8, gain: 0.5 });
        api.haptic(8);
        dirty = true;
      },
    });

    const stopLoop = loop((dt) => {
      let busy = dirty;
      dirty = false;
      let settled = true;
      let active = false;
      for (let i = n - 1; i >= 0; i--) {
        const d = doms[i];
        if (!d.st) { settled = false; continue; }
        if (d.done) continue;
        busy = true;
        settled = false;
        active = true;
        d.tau += dt;
        const free = HALF_PI * Math.min(1, (d.tau / d.dur) ** 1.6);
        const next = doms[i + 1];
        d.done = d.hit && d.tau >= d.dur && (!next || next.done);
        const lim = next ? (next.st ? PHC + K * next.phi : PHC) : HALF_PI;
        if (!d.hit && free >= (next ? PHC : HALF_PI)) {
          d.hit = true;
          if (next && !next.st) push(next);
          const t = i / n;
          api.sfx.tick({ pitch: 0.86 + 0.42 * t + rand(-0.02, 0.02), gain: next ? 0.42 : 0.55 });
          if (!next) { api.sfx.thud({ pitch: 1.5, gain: 0.25 }); api.haptic(12); }
          else if (i % 7 === 0) api.haptic(5);
        }
        d.phi = Math.min(free, lim);
      }
      // 一段連鎖停下來但還有站著的骨牌：再提示一次
      if (!active && fallen > 0 && fallen < n && !removeHint) showHint();
      if (!finished && settled && fallen === n) {
        finished = true;
        doneTimer = setTimeout(() => api.done(), 350);
      }
      if (!busy) return;

      v.clear();
      // 桌燈打在桌面上的一圈光
      const [gx, gy] = proj(0, 0, 0);
      const rr = Math.max(ax * Hd, ay * Hd) * 1.15;
      const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, rr);
      g.addColorStop(0, 'rgba(255,238,214,0.06)');
      g.addColorStop(1, 'rgba(255,238,214,0)');
      ctx.fillStyle = g;
      ctx.fillRect(gx - rr, gy - rr, rr * 2, rr * 2);

      const list = doms.map(geo);
      ctx.beginPath();
      for (const c of list) {
        const s = c.shadow;
        ctx.moveTo(s[0][0], s[0][1]);
        for (let k = 1; k < s.length; k++) ctx.lineTo(s[k][0], s[k][1]);
        ctx.closePath();
      }
      ctx.fillStyle = 'rgba(8,6,4,0.34)';
      ctx.fill();

      list.sort((a, b) => a.depth - b.depth);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(0.6, Hd * 0.02);
      for (const c of list) {
        for (const f of c.faces) {
          const [p0, p1, p2, p3] = f.pts;
          ctx.beginPath();
          ctx.moveTo(p0[0], p0[1]);
          ctx.lineTo(p1[0], p1[1]);
          ctx.lineTo(p2[0], p2[1]);
          ctx.lineTo(p3[0], p3[1]);
          ctx.closePath();
          ctx.fillStyle = f.col;
          ctx.fill();
          ctx.strokeStyle = f.top ? 'rgba(255,250,240,0.35)' : 'rgba(20,14,8,0.18)';
          ctx.stroke();
          if (f.line) {
            ctx.beginPath();
            ctx.moveTo(f.line[0], f.line[1]);
            ctx.lineTo(f.line[2], f.line[3]);
            ctx.strokeStyle = 'rgba(30,20,12,0.22)';
            ctx.stroke();
          }
        }
      }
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
