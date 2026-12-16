import { makeCanvas, loop, onPointer, clamp, lerp, rand, reducedMotion, audioContext, audioOut } from '../kit.js';

// 牛頓擺：五顆鋼珠吊在框架上。拉起幾顆放手，動量一顆顆傳過去。
// 每顆是單擺（角度 θ、角速度 ω），相鄰兩顆用約束衝量處理碰撞；被抓住的那顆當成無限質量，會推著別顆走。

const TOP = 76;
const BOTTOM = 28;
const N = 5;
const REST = 0.985; // 恢復係數
const DAMP = 0.05; // 空氣阻尼
const W2 = (2 * Math.PI / 1.3) ** 2; // g/L，週期 1.3 秒，比真的慢一點比較好看
const TAU = Math.PI * 2;

// 鋼珠的「喀」：三個高頻模態 + 雜訊瞬態，越用力越響、越長
function makeClack() {
  let buf = null;
  let voices = 0;
  return (gain) => {
    const ac = audioContext();
    if (ac.state !== 'running' || voices >= 12 || gain < 0.015) return;
    if (!buf) {
      buf = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.05), ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const t = ac.currentTime;
    const g = clamp(gain, 0, 1);
    const bus = ac.createGain();
    bus.connect(audioOut());
    voices++;
    const len = lerp(0.015, 0.04, g);
    [[3200, 0.3, 1], [5100, 0.2, 0.7], [7400, 0.12, 0.45]].forEach(([f, a, k]) => {
      const o = ac.createOscillator();
      o.frequency.value = f * rand(0.98, 1.02);
      const e = ac.createGain();
      e.gain.setValueAtTime(0.0001, t);
      e.gain.linearRampToValueAtTime(a * g, t + 0.0006);
      e.gain.exponentialRampToValueAtTime(0.0001, t + len * k);
      o.connect(e).connect(bus);
      o.start(t);
      o.stop(t + len + 0.02);
    });
    const s = ac.createBufferSource();
    s.buffer = buf;
    const hp = ac.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2400;
    const ne = ac.createGain();
    ne.gain.setValueAtTime(0.4 * g, t);
    ne.gain.exponentialRampToValueAtTime(0.0001, t + 0.006);
    s.connect(hp).connect(ne).connect(bus);
    s.start(t, Math.random() * 0.03);
    s.stop(t + 0.02);
    setTimeout(() => { voices--; bus.disconnect(); }, 100);
  };
}

export default {
  id: 'newtons-cradle',
  label: '牛頓擺',
  icon: `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 41V8h34v33" opacity=".45"/><path d="M4 41h40"/><path d="M24 8v20M31 8v20M17 8 8.5 24" opacity=".6"/><circle cx="24" cy="31.5" r="3.5"/><circle cx="31" cy="31.5" r="3.5"/><circle cx="7" cy="27" r="3.5"/></svg>`,

  mount(stage, api) {
    const v = makeCanvas(stage);
    const { ctx } = v;
    const clack = makeClack();

    const th = new Float64Array(N);
    const om = new Float64Array(N);
    const smooth = new Float64Array(N); // 被抓著時的平滑角速度（放手時用）
    const grip = new Array(N).fill(null);
    const pointers = new Map();
    let G = null;
    let back = null;
    let front = null;
    let ballImg = null;
    let shadowImg = null;
    let dirty = true;
    let removeHint = null;
    let hits = 0;
    const lifts = new Set();
    let finished = false;
    let glint = -1;
    let doneTimer = 0;

    /* ---------- 版面 ---------- */

    const layout = () => {
      const aw = v.w - 24;
      const ah = v.h - TOP - BOTTOM;
      const r = Math.min(aw / 20.4, ah / 12.9, 40);
      const L = 7 * r;
      const K = 0.45; // 俯視的壓縮
      const D = 4 * r;
      const hb = 1.6 * r; // 靜止時球心離底座面的高度
      const zb = 1.25 * r; // 前後兩根橫桿離中線的距離
      const above = hb + L + zb * K + 0.4 * r;
      const below = D * K + 0.9 * r + 0.6 * r;
      const y0 = TOP + (ah - above - below) / 2 + above;
      const cx = v.w / 2;
      const px = Array.from({ length: N }, (_, i) => cx + (i - 2) * (2 * r + 0.4));
      const postX = 9.25 * r;
      // 最旁邊那顆拉起來不能撞到柱子
      const thMax = Math.asin(clamp((postX - 0.65 * r - 5 * r) / L, 0.2, 0.8));
      G = { r, L, K, D, hb, zb, y0, cx, py: y0 - hb - L, px, postX, baseX: 10.1 * r, thMax };
      G.vref = L * Math.sqrt(2 * W2 * (1 - Math.cos(thMax)));
      renderSprites();
      renderBack();
      renderFront();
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

    const renderSprites = () => {
      const { r } = G;
      const S = r * 2 + 4;
      const [c, g] = offscreen(S, S);
      g.translate(S / 2, S / 2);
      g.beginPath();
      g.arc(0, 0, r, 0, TAU);
      g.save();
      g.clip();
      // 上半映著昏暗的房間，靠近地平線是被燈照亮的牆
      const sky = g.createLinearGradient(0, -r, 0, r * 0.12);
      sky.addColorStop(0, '#2c2925');
      sky.addColorStop(0.4, '#5d574f');
      sky.addColorStop(0.78, '#b3aa9c');
      sky.addColorStop(1, '#ece4d6');
      g.fillStyle = sky;
      g.fillRect(-r, -r, r * 2, r * 2);
      // 下半映著胡桃木底座：彎曲的地平線
      g.beginPath();
      g.ellipse(0, r * 1.12, r * 1.7, r * 1.0, 0, 0, TAU);
      const ground = g.createLinearGradient(0, r * 0.12, 0, r);
      ground.addColorStop(0, '#0f0c0a');
      ground.addColorStop(0.2, '#2b1f17');
      ground.addColorStop(0.55, '#5a3f2e');
      ground.addColorStop(1, '#16100c');
      g.fillStyle = ground;
      g.fill();
      // 左右兩側映著隔壁的鋼珠
      for (const sx of [-1, 1]) {
        const ng = g.createRadialGradient(sx * r * 1.25, 0, r * 0.2, sx * r * 1.25, 0, r * 0.75);
        ng.addColorStop(0, 'rgba(12,10,8,0.7)');
        ng.addColorStop(0.7, 'rgba(12,10,8,0.35)');
        ng.addColorStop(1, 'rgba(12,10,8,0)');
        g.fillStyle = ng;
        g.fillRect(-r, -r, r * 2, r * 2);
      }
      // 邊緣變暗，做出球面
      const rim = g.createRadialGradient(-r * 0.15, -r * 0.2, r * 0.3, 0, 0, r);
      rim.addColorStop(0, 'rgba(0,0,0,0)');
      rim.addColorStop(0.75, 'rgba(8,6,5,0.18)');
      rim.addColorStop(1, 'rgba(8,6,5,0.75)');
      g.fillStyle = rim;
      g.fillRect(-r, -r, r * 2, r * 2);
      // 桌燈的亮點
      const hx = -r * 0.34;
      const hy = -r * 0.46;
      const spec = g.createRadialGradient(hx, hy, 0, hx, hy, r * 0.5);
      spec.addColorStop(0, 'rgba(255,248,235,0.9)');
      spec.addColorStop(0.2, 'rgba(255,240,220,0.4)');
      spec.addColorStop(1, 'rgba(255,236,210,0)');
      g.fillStyle = spec;
      g.fillRect(-r, -r, r * 2, r * 2);
      g.beginPath();
      g.ellipse(hx, hy, r * 0.15, r * 0.09, -0.55, 0, TAU);
      g.fillStyle = '#fffdf8';
      g.fill();
      // 地平線上一道細亮線
      g.beginPath();
      g.ellipse(0, r * 1.12, r * 1.7, r * 1.0, 0, Math.PI * 1.28, Math.PI * 1.72);
      g.strokeStyle = 'rgba(255,246,230,0.55)';
      g.lineWidth = Math.max(0.8, r * 0.05);
      g.stroke();
      // 右下暖色反光
      const bounce = g.createRadialGradient(r * 0.42, r * 0.6, 0, r * 0.42, r * 0.6, r * 0.45);
      bounce.addColorStop(0, 'rgba(230,177,126,0.4)');
      bounce.addColorStop(1, 'rgba(230,177,126,0)');
      g.fillStyle = bounce;
      g.fillRect(-r, -r, r * 2, r * 2);
      g.restore();
      g.beginPath();
      g.arc(0, 0, r - 0.3, 0, TAU);
      g.strokeStyle = 'rgba(0,0,0,0.4)';
      g.lineWidth = 0.8;
      g.stroke();
      ballImg = { c, S };

      const SS = 64;
      const [sc, sg] = offscreen(SS, SS);
      const rg = sg.createRadialGradient(SS / 2, SS / 2, 0, SS / 2, SS / 2, SS / 2);
      rg.addColorStop(0, 'rgba(0,0,0,0.7)');
      rg.addColorStop(0.45, 'rgba(0,0,0,0.35)');
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      sg.fillStyle = rg;
      sg.fillRect(0, 0, SS, SS);
      shadowImg = sc;
    };

    // 金屬桿：深色底 + 一條亮線
    const rod = (g, pts, w, bright) => {
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.strokeStyle = bright ? '#5d5952' : '#3f3c37';
      g.lineWidth = w;
      g.stroke();
      g.translate(-w * 0.16, -w * 0.16);
      g.strokeStyle = bright ? 'rgba(236,230,220,0.85)' : 'rgba(200,192,180,0.45)';
      g.lineWidth = w * 0.28;
      g.stroke();
      g.restore();
    };

    const topFace = (g) => {
      const { cx, y0, baseX, D, K, r } = G;
      g.beginPath();
      g.roundRect(cx - baseX, y0 - D * K, baseX * 2, D * K * 2, r * 0.35);
    };

    const renderBack = () => {
      const [c, g] = offscreen(v.w, v.h);
      const { r, cx, y0, D, K, py, zb, postX, baseX } = G;
      // 書桌：桌燈從上方照下來
      g.fillStyle = '#1d1b19';
      g.fillRect(0, 0, v.w, v.h);
      const lamp = g.createRadialGradient(cx, y0 - r * 4, 0, cx, y0 - r * 4, Math.max(v.w, v.h) * 0.75);
      lamp.addColorStop(0, 'rgba(255,214,160,0.09)');
      lamp.addColorStop(0.5, 'rgba(255,214,160,0.03)');
      lamp.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = lamp;
      g.fillRect(0, 0, v.w, v.h);

      // 底座落在桌上的影子
      const fy = y0 + D * K + 0.9 * r;
      g.save();
      g.translate(cx, fy);
      g.scale(1, 0.12);
      const sh = g.createRadialGradient(0, 0, 0, 0, 0, baseX * 1.15);
      sh.addColorStop(0, 'rgba(0,0,0,0.6)');
      sh.addColorStop(0.7, 'rgba(0,0,0,0.3)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = sh;
      g.beginPath();
      g.arc(0, 0, baseX * 1.15, 0, TAU);
      g.fill();
      g.restore();

      // 底座正面
      g.beginPath();
      g.roundRect(cx - baseX, y0 - D * K + r * 0.2, baseX * 2, D * K * 2 + 0.9 * r - r * 0.2, r * 0.35);
      const fr = g.createLinearGradient(0, y0 + D * K, 0, fy);
      fr.addColorStop(0, '#24190f');
      fr.addColorStop(1, '#140e09');
      g.fillStyle = fr;
      g.fill();
      g.beginPath();
      g.moveTo(cx - baseX + r * 0.3, fy - 0.5);
      g.lineTo(cx + baseX - r * 0.3, fy - 0.5);
      g.strokeStyle = 'rgba(230,177,126,0.12)';
      g.lineWidth = 1;
      g.stroke();

      // 底座頂面：亮面胡桃木
      topFace(g);
      const tg = g.createLinearGradient(0, y0 - D * K, 0, y0 + D * K);
      tg.addColorStop(0, '#2b1f17');
      tg.addColorStop(0.5, '#3b2a1e');
      tg.addColorStop(1, '#2f2118');
      g.fillStyle = tg;
      g.fill();
      g.save();
      topFace(g);
      g.clip();
      const seed = 7.3;
      for (let i = 0; i < 9; i++) {
        const yy = y0 - D * K + ((i + 0.5) / 9) * D * K * 2;
        g.beginPath();
        for (let k = 0; k <= 24; k++) {
          const xx = cx - baseX + (k / 24) * baseX * 2;
          const wob = Math.sin(k * 0.7 + i * 1.9 + seed) * r * 0.05 + Math.sin(k * 0.23 + i) * r * 0.08;
          k ? g.lineTo(xx, yy + wob) : g.moveTo(xx, yy + wob);
        }
        g.strokeStyle = `rgba(${i % 2 ? '20,12,8' : '120,84,58'},${i % 2 ? 0.18 : 0.08})`;
        g.lineWidth = r * 0.06 + (i % 3) * 0.5;
        g.stroke();
      }
      // 燈光在亮漆上的反光
      const gl = g.createLinearGradient(cx - baseX, 0, cx + baseX, 0);
      gl.addColorStop(0, 'rgba(255,230,200,0)');
      gl.addColorStop(0.4, 'rgba(255,230,200,0.05)');
      gl.addColorStop(0.5, 'rgba(255,230,200,0.1)');
      gl.addColorStop(0.6, 'rgba(255,230,200,0.05)');
      gl.addColorStop(1, 'rgba(255,230,200,0)');
      g.fillStyle = gl;
      g.fillRect(cx - baseX, y0 - D * K, baseX * 2, D * K * 2);
      g.restore();
      topFace(g);
      g.strokeStyle = 'rgba(255,225,190,0.14)';
      g.lineWidth = 1;
      g.stroke();

      // 後面的框
      const by = py - zb * K;
      const fy0 = y0 - zb * K;
      g.beginPath();
      g.ellipse(cx - postX, fy0, r * 0.5, r * 0.5 * K, 0, 0, TAU);
      g.ellipse(cx + postX, fy0, r * 0.5, r * 0.5 * K, 0, 0, TAU);
      g.fillStyle = 'rgba(70,66,60,0.6)';
      g.fill();
      rod(g, [[cx - postX, fy0], [cx - postX, by], [cx + postX, by], [cx + postX, fy0]], r * 0.26, false);
      back = c;
    };

    const renderFront = () => {
      const [c, g] = offscreen(v.w, v.h);
      const { r, cx, y0, K, py, zb, postX } = G;
      const by = py + zb * K;
      const fy0 = y0 + zb * K;
      g.beginPath();
      g.ellipse(cx - postX, fy0, r * 0.55, r * 0.55 * K, 0, 0, TAU);
      g.ellipse(cx + postX, fy0, r * 0.55, r * 0.55 * K, 0, 0, TAU);
      g.fillStyle = '#4a463f';
      g.fill();
      rod(g, [[cx - postX, fy0], [cx - postX, by], [cx + postX, by], [cx + postX, fy0]], r * 0.3, true);
      front = c;
    };

    layout();
    const offResize = v.onResize(layout);

    const ballPos = (i) => [G.px[i] + G.L * Math.sin(th[i]), G.py + G.L * Math.cos(th[i])];

    const showHint = () => {
      removeHint?.();
      const [x, y] = ballPos(0);
      const a = -G.thMax * 0.85;
      removeHint = api.hint({ x, y, toX: G.px[0] + G.L * Math.sin(a), toY: G.py + G.L * Math.cos(a) });
    };
    showHint();
    const offHint = v.onResize(() => removeHint && showHint());

    /* ---------- 物理 ---------- */

    let impact = 0;

    const collide = () => {
      const { r, L } = G;
      for (let pass = 0; pass < 12; pass++) {
        let any = false;
        for (let q = 0; q < N - 1; q++) {
          const a = pass % 2 ? N - 2 - q : q;
          const b = a + 1;
          const wa = grip[a] ? 0 : 1;
          const wb = grip[b] ? 0 : 1;
          if (!wa && !wb) continue;
          const [ax, ay] = ballPos(a);
          const [bx, by] = ballPos(b);
          const dx = bx - ax;
          const dy = by - ay;
          const dist = Math.hypot(dx, dy) || 1e-6;
          if (dist > 2 * r + 0.8) continue;
          const nx = dx / dist;
          const ny = dy / dist;
          // 沿著法線方向，角度變化換成位移的比例
          let ca = Math.cos(th[a]) * nx - Math.sin(th[a]) * ny;
          let cb = Math.cos(th[b]) * nx - Math.sin(th[b]) * ny;
          ca = Math.sign(ca || 1) * Math.max(0.25, Math.abs(ca));
          cb = Math.sign(cb || 1) * Math.max(0.25, Math.abs(cb));
          const ov = 2 * r - dist;
          if (ov > 0) {
            const s = wa + wb;
            th[a] -= (ov * wa) / s / (L * ca);
            th[b] += (ov * wb) / s / (L * cb);
          }
          const vn = L * (om[b] * cb - om[a] * ca);
          if (vn < -1e-3) {
            // 手推是「推」不是「撞」：被抓著的那顆不反彈
            const e = !wa || !wb || -vn < G.vref * 0.01 ? 0 : REST;
            const J = (-(1 + e) * vn) / (wa * ca * ca + wb * cb * cb);
            om[a] -= (J * wa * ca) / L;
            om[b] += (J * wb * cb) / L;
            impact = Math.max(impact, -vn);
            any = true;
          }
        }
        if (!any) break;
      }
    };

    const step = (dt) => {
      if (dt < 1e-4) return; // 同一個時間戳的兩格：角速度會除以 0
      const S = 8;
      const h = dt / S;
      for (let s = 0; s < S; s++) {
        for (let i = 0; i < N; i++) {
          const gp = grip[i];
          if (gp) {
            const prev = th[i];
            th[i] += (gp.target - th[i]) * (1 - Math.exp(-h / 0.02));
            om[i] = (th[i] - prev) / h;
          } else {
            om[i] += (-W2 * Math.sin(th[i]) - DAMP * om[i]) * h;
            th[i] += om[i] * h;
          }
        }
        collide();
      }
      // 框架只容得下這麼高：能量超過就削掉（亂甩、亂推時才會碰到）
      const emax = 1 - Math.cos(G.thMax + 0.08);
      for (let i = 0; i < N; i++) {
        if (grip[i]) continue;
        const pe = 1 - Math.cos(th[i]);
        if (pe + (om[i] * om[i]) / (2 * W2) <= emax) continue;
        if (pe >= emax) {
          th[i] = Math.sign(th[i]) * Math.acos(1 - emax);
          om[i] = Math.min(0, om[i] * Math.sign(th[i])) * Math.sign(th[i]);
        } else {
          om[i] = Math.sign(om[i]) * Math.sqrt(2 * W2 * (emax - pe));
        }
      }
      for (let i = 0; i < N; i++) smooth[i] = grip[i] ? lerp(smooth[i], om[i], 0.35) : om[i];
    };

    /* ---------- 互動 ---------- */

    const angleTo = (i, p) => Math.atan2(p.x - G.px[i], p.y - G.py);

    const pick = (p) => {
      let best = -1;
      let bd = Math.max(G.r * 1.4, 26);
      for (let i = 0; i < N; i++) {
        if (grip[i]) continue;
        const [x, y] = ballPos(i);
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return best;
    };

    // 放手時：算這一側跟著被拉起幾顆；甩的力道不能超過框架容得下的高度
    const release = (i) => {
      const side = Math.sign(th[i]);
      let n = 0;
      for (let j = 0; j < N; j++) if (Math.sign(th[j]) === side && Math.abs(th[j]) > 0.1) n++;
      if (n) lifts.add(Math.min(n, 3));
      grip[i] = null;
      let w = clamp(smooth[i], -14, 14);
      const room = 1 - Math.cos(G.thMax + 0.05) - (1 - Math.cos(th[i]));
      const cap = Math.sqrt(Math.max(0, 2 * W2 * room));
      om[i] = clamp(w, -cap, cap);
      checkDone();
    };

    const offPointer = onPointer(v.canvas, {
      down(p) {
        const i = pick(p);
        if (i < 0) return;
        removeHint?.();
        removeHint = null;
        const off = th[i] - angleTo(i, p);
        grip[i] = { target: th[i], off };
        smooth[i] = om[i];
        pointers.set(p.id, i);
        api.haptic(6);
        dirty = true;
      },
      move(p, held) {
        if (!held || !pointers.has(p.id)) return;
        const i = pointers.get(p.id);
        const gp = grip[i];
        if (!gp) return;
        gp.target = clamp(angleTo(i, p) + gp.off, -G.thMax, G.thMax);
      },
      up(p) {
        if (!pointers.has(p.id)) return;
        const i = pointers.get(p.id);
        pointers.delete(p.id);
        if (grip[i]) release(i);
      },
    });

    const checkDone = () => {
      if (finished) return;
      if (hits < 20 && !(lifts.has(1) && lifts.has(2) && lifts.has(3))) return;
      finished = true;
      glint = reducedMotion ? -1 : 0;
      doneTimer = setTimeout(() => api.done(), 320);
    };

    /* ---------- 繪製 ---------- */

    const draw = () => {
      const { r, L, K, y0, D, hb, py, zb, px } = G;
      ctx.drawImage(back, 0, 0, v.w, v.h);
      const pos = Array.from({ length: N }, (_, i) => ballPos(i));
      const S = ballImg.S;

      // 亮漆底座上的倒影
      ctx.save();
      topFace(ctx);
      ctx.clip();
      ctx.globalAlpha = 0.26;
      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        const ry = y0 + (y0 - y);
        ctx.save();
        ctx.translate(x, ry);
        ctx.scale(1, -1);
        ctx.drawImage(ballImg.c, -S / 2, -S / 2, S, S);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      // 影子：球越高越淡越散
      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        const hgt = y0 - y;
        const k = hb / hgt;
        const w = r * 2.3 * (1 + (hgt - hb) / (r * 6));
        ctx.globalAlpha = 0.55 * k * k;
        ctx.drawImage(shadowImg, x - w / 2, y0 - w * K * 0.3, w, w * K * 0.6);
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // 後面的線
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(220,212,198,0.35)';
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        const ex = x - Math.sin(th[i]) * r;
        const ey = y - Math.cos(th[i]) * r;
        ctx.moveTo(ex, ey);
        ctx.lineTo(px[i], py - zb * K);
      }
      ctx.stroke();

      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        ctx.drawImage(ballImg.c, x - S / 2, y - S / 2, S, S);
      }

      // 完成時，一道暖光刷過整排鋼珠
      if (glint >= 0) {
        const bx = lerp(pos[0][0] - r * 3, pos[N - 1][0] + r * 3, glint);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < N; i++) {
          const [x, y] = pos[i];
          const k = Math.exp(-(((x - bx) / (r * 1.6)) ** 2));
          if (k < 0.02) continue;
          const gx = x - r * 0.2;
          const gy = y - r * 0.25;
          const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, r * 1.25);
          rg.addColorStop(0, `rgba(255,226,180,${0.55 * k})`);
          rg.addColorStop(1, 'rgba(255,226,180,0)');
          ctx.fillStyle = rg;
          ctx.fillRect(x - r * 1.6, y - r * 1.6, r * 3.2, r * 3.2);
        }
        ctx.restore();
      }

      // 前面的線與吊環
      ctx.strokeStyle = 'rgba(240,233,220,0.7)';
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        const ex = x - Math.sin(th[i]) * r;
        const ey = y - Math.cos(th[i]) * r;
        ctx.moveTo(ex, ey);
        ctx.lineTo(px[i], py + zb * K);
      }
      ctx.stroke();
      ctx.fillStyle = '#b9b1a4';
      for (let i = 0; i < N; i++) {
        const [x, y] = pos[i];
        ctx.beginPath();
        ctx.arc(x - Math.sin(th[i]) * r * 1.02, y - Math.cos(th[i]) * r * 1.02, Math.max(1.2, r * 0.09), 0, TAU);
        ctx.fill();
      }
      ctx.drawImage(front, 0, 0, v.w, v.h);
    };

    const stopLoop = loop((dt) => {
      let moving = pointers.size > 0;
      for (let i = 0; i < N; i++) if (Math.abs(om[i]) > 2e-4 || Math.abs(th[i]) > 2e-4) moving = true;
      if (moving) {
        impact = 0;
        step(dt);
        if (impact > G.vref * 0.012) {
          const k = impact / G.vref;
          clack(Math.min(1, k ** 0.8 * 0.95));
          if (k > 0.18) {
            hits++;
            api.haptic(k > 0.5 ? 10 : 5);
            checkDone();
          }
        }
        dirty = true;
      }
      if (glint >= 0) {
        glint += dt / 0.9;
        if (glint > 1) glint = -1;
        dirty = true;
      }
      if (!dirty) return;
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
