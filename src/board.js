// src/board.js — 盤面の描画とアニメーション（F-06、Canvas）
// 判定はしない。game.js の dropBall が返した positions をそのまま再生する。
// ピン配置：奇数段は穴の中央、偶数段は穴の境目（design.md F-06）。
// 見た目：暗いステージ、金属のピン、光沢のある玉、へこんだ受け口、光る当たり穴（design.md 6.1）。

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
import { rowsFor } from './game.js'; // 段数は game.js と同じ式を使う（K = 2N）

/** 段 r（1 始まり）のピンの位置（穴番号の単位） */
export function pinPositions(n, r) {
  const out = [];
  if (r % 2 === 1) for (let i = 0; i < n; i++) out.push(i);
  else for (let i = 0; i < n - 1; i++) out.push(i + 0.5);
  return out;
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ onSelect?: (pos:number)=>void, reduceMotion?: ()=>boolean }} opts
 */
export function createBoard(canvas, { onSelect = () => {}, reduceMotion = () => false } = {}) {
  const ctx = canvas.getContext('2d');
  const layer = document.createElement('canvas'); // ピン・穴など動かない部分
  const lctx = layer.getContext('2d');
  let state = { n: 5, target: 0, drop: 2 };
  let g = null;           // 幾何情報
  let ball = null;        // { x, y } アニメーション中の玉の位置（null なら落下位置の上）
  let flash = null;       // { x, y, until }
  let enabled = true;
  let raf = 0, visible = true;
  let animating = null;   // { resolve }

  function geometry(W) {
    const { n } = state;
    const K = rowsFor(n), w = W / n, s = W / 340;
    const gap = clamp(300 / K, 5.5, 30) * s; // ピン部分の高さは N によらずほぼ 300〜330px
    const ballR = clamp(w * 0.3, 3.4 * s, 11 * s), pinR = clamp(Math.min(w * 0.12, gap * 0.3), 1.6 * s, 4.6 * s);
    const top = ballR * 2 + 40 * s;
    const yPin = (r) => top + gap * (r - 0.5);
    const binTop = top + gap * K + gap * 0.6, binH = 60 * s;
    const H = binTop + binH + 12 * s;
    const X = (p) => (p + 0.5) * w;
    return { n, K, W, H, w, s, gap, ballR, pinR, top, yPin, binTop, binH, X, startY: top - gap * 0.5 - ballR - 6 * s };
  }

  function drawStatic() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = canvas.clientWidth || canvas.parentElement.clientWidth;
    if (!(W > 0)) { g = null; return false; } // 画面が非表示のときは描かない（表示されたら setVisible で描く）
    g = geometry(W);
    canvas.style.height = `${g.H}px`;
    for (const c of [canvas, layer]) { c.width = Math.round(W * dpr); c.height = Math.round(g.H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = lctx, { n, K, H, w, s, gap, pinR, yPin, binTop, binH, X } = g;
    const { target } = state;
    c.clearRect(0, 0, W, H);

    // ステージ
    let gr = c.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, '#1d2742'); gr.addColorStop(0.55, '#111830'); gr.addColorStop(1, '#080b16');
    c.fillStyle = gr; c.fillRect(0, 0, W, H);
    gr = c.createRadialGradient(W / 2, 0, 0, W / 2, 0, W * 0.8);
    gr.addColorStop(0, 'rgba(143,180,255,.22)'); gr.addColorStop(0.6, 'rgba(143,180,255,.04)'); gr.addColorStop(1, 'rgba(143,180,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, W, H * 0.7);

    // ピン（右下へ落ち影）
    c.save();
    c.shadowColor = 'rgba(0,0,0,.65)'; c.shadowBlur = Math.max(1.5, pinR * 0.9); c.shadowOffsetX = pinR * 0.45; c.shadowOffsetY = pinR * 0.9;
    for (let r = 1; r <= K; r++) {
      for (const p of pinPositions(n, r)) {
        const x = X(p), y = yPin(r);
        const pg = c.createRadialGradient(x - pinR * 0.35, y - pinR * 0.4, pinR * 0.1, x, y, pinR * 1.1);
        pg.addColorStop(0, '#ffffff'); pg.addColorStop(0.3, '#e3e7ef'); pg.addColorStop(0.7, '#8b94a8'); pg.addColorStop(1, '#3e4555');
        c.fillStyle = pg; c.beginPath(); c.arc(x, y, pinR, 0, Math.PI * 2); c.fill();
      }
    }
    c.restore();

    // 受け口
    for (let i = 0; i < n; i++) {
      const x = i * w + 1.5, bw = w - 3, rr = Math.min(7 * s, w * 0.22);
      if (i === target) {
        gr = c.createLinearGradient(0, binTop, 0, binTop + binH);
        gr.addColorStop(0, '#fff2b0'); gr.addColorStop(0.35, '#ffd34d'); gr.addColorStop(1, '#e39a00');
      } else {
        gr = c.createLinearGradient(0, binTop, 0, binTop + binH);
        gr.addColorStop(0, '#03050b'); gr.addColorStop(0.35, '#0b1020'); gr.addColorStop(1, '#171f36');
      }
      c.fillStyle = gr; roundRect(c, x, binTop, bw, binH, rr); c.fill();
      gr = c.createLinearGradient(0, binTop, 0, binTop + 14 * s);
      gr.addColorStop(0, `rgba(0,0,0,${i === target ? 0.26 : 0.75})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = gr; roundRect(c, x, binTop, bw, 14 * s, rr); c.fill();
    }
    // 仕切りと壁（金属のレール）
    const railW = clamp(w * 0.08, 1.6, 3);
    for (let i = 0; i <= n; i++) {
      const x = clamp(i * w, railW / 2, W - railW / 2);
      const edge = i === 0 || i === n;
      const y0 = edge ? g.top - gap * 0.5 - 6 * s : binTop - 6 * s;
      gr = c.createLinearGradient(x - railW / 2, 0, x + railW / 2, 0);
      gr.addColorStop(0, '#2a3144'); gr.addColorStop(0.5, '#b9c1d1'); gr.addColorStop(1, '#2a3144');
      c.globalAlpha = edge ? 0.55 : 0.9; c.fillStyle = gr; roundRect(c, x - railW / 2, y0, railW, binTop + binH - y0, railW / 2); c.fill();
      c.globalAlpha = 1;
    }
    // ラベル（当たりは文字でも示す）
    const fs = clamp(w * 0.32, 8.5, 13 * s);
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    for (let i = 0; i < n; i++) {
      const hit = i === target;
      c.font = `${hit ? 800 : 600} ${hit ? Math.max(fs, 10) : fs}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif`;
      c.fillStyle = hit ? '#4a3000' : 'rgba(235,235,245,.45)';
      c.fillText(hit ? (w >= 44 ? '当たり' : '★') : String(i + 1), X(i), binTop + binH - 12 * s);
    }
    return true;
  }

  function drawBall(x, y) {
    const { ballR: R } = g;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = R * 0.9; ctx.shadowOffsetX = R * 0.3; ctx.shadowOffsetY = R * 0.9;
    const bg = ctx.createRadialGradient(x - R * 0.36, y - R * 0.4, R * 0.05, x, y, R * 1.05);
    bg.addColorStop(0, '#ffffff'); bg.addColorStop(0.16, '#bcd8ff'); bg.addColorStop(0.5, '#2f7bff'); bg.addColorStop(0.85, '#0a3aa6'); bg.addColorStop(1, '#051f5c');
    ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.save(); // 映り込み
    ctx.globalAlpha = 0.85; ctx.fillStyle = '#fff';
    ctx.translate(x - R * 0.32, y - R * 0.4); ctx.rotate(-Math.PI / 6);
    ctx.beginPath(); ctx.ellipse(0, 0, R * 0.36, R * 0.22, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.save(); // 下側の反射光
    ctx.globalAlpha = 0.6; ctx.strokeStyle = '#9cc4ff'; ctx.lineWidth = Math.max(0.8, R * 0.12);
    ctx.beginPath(); ctx.arc(x, y, R * 0.78, Math.PI * 0.2, Math.PI * 0.85); ctx.stroke();
    ctx.restore();
  }

  function frame(now) {
    raf = 0;
    if (!g) return;
    const { W, H, X, binTop, binH, w, gap, yPin, startY, ballR } = g;
    ctx.clearRect(0, 0, W, H);
    // 当たり穴の光（ゆっくり明滅。動きを減らす設定なら一定）
    const t = state.target, x0 = t * w + 1.5, bw = w - 3;
    const a = reduceMotion() ? 0.75 : 0.55 + 0.4 * (0.5 + 0.5 * Math.sin(now / 380));
    ctx.drawImage(layer, 0, 0, W, H);
    ctx.save(); ctx.shadowColor = `rgba(255,194,26,${a})`; ctx.shadowBlur = 16 * g.s; ctx.strokeStyle = `rgba(255,214,90,${a})`; ctx.lineWidth = 1.5;
    roundRect(ctx, x0, binTop, bw, binH, Math.min(7 * g.s, w * 0.22)); ctx.stroke(); ctx.restore();
    // 落とす位置の光と ▼
    const ax = X(state.drop);
    if (!ball) {
      const bg = ctx.createRadialGradient(ax, yPin(1), 0, ax, yPin(1), Math.max(w * 0.7, 10));
      bg.addColorStop(0, 'rgba(127,176,255,.3)'); bg.addColorStop(1, 'rgba(127,176,255,0)');
      ctx.fillStyle = bg; ctx.beginPath(); ctx.ellipse(ax, yPin(1), Math.max(w * 0.7, 10), Math.max(gap * 0.9, 10), 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#7fb0ff'; ctx.beginPath();
      ctx.moveTo(ax - 6, startY - ballR - 15); ctx.lineTo(ax + 6, startY - ballR - 15); ctx.lineTo(ax, startY - ballR - 7); ctx.closePath(); ctx.fill();
    }
    // ピンが光る
    if (flash && now < flash.until) {
      ctx.save(); ctx.fillStyle = 'rgba(200,225,255,.9)'; ctx.shadowColor = '#bcd8ff'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(flash.x, flash.y, g.pinR * 1.5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    const b = ball ?? { x: ax, y: startY };
    drawBall(b.x, b.y);
    if (binTop + binH > 0) schedule();
  }
  function schedule() { if (!raf && visible) raf = requestAnimationFrame(frame); }

  /** 盤面を描き直す（N・当たり・落下位置が変わったとき） */
  function render(next) {
    state = { ...state, ...next };
    ball = null;
    if (drawStatic()) schedule();
    canvas.setAttribute('aria-label', `盤面。穴は ${state.n} 個、ピンは ${rowsFor(state.n)} 段。当たりは左から ${state.target + 1} 番目、落とす位置は左から ${state.drop + 1} 番目`);
  }

  /** positions（dropBall の結果）どおりに玉を落とす。終わったら resolve */
  function animate(positions) {
    const K = g.K, per = reduceMotion() ? 12 : clamp(2600 / K, 35, 300); // 落下全体でおよそ 1.2〜2.6 秒
    const lo = g.ballR + 2, hi = g.W - g.ballR - 2;
    const restY = (r) => g.yPin(r + 1) - g.pinR - g.ballR * 0.95;
    const pts = [{ x: g.X(positions[0]), y: g.startY }];
    for (let r = 1; r <= K; r++) pts.push({ x: clamp(g.X(positions[r]), lo, hi), y: r < K ? restY(r) : g.binTop + g.binH - g.ballR - 18 * g.s });
    return new Promise((resolve) => {
      let seg = 0, t0 = performance.now();
      const pinFlash = (sg, now) => {
        const p = positions[sg];
        if (p > -0.5 && p < g.n - 0.5) flash = { x: g.X(p), y: g.yPin(sg + 1), until: now + Math.max(60, per * 0.6) };
      };
      pinFlash(0, t0);
      ball = { ...pts[0] };
      const tick = (now) => {
        const dur = seg === K - 1 ? per * 1.6 : per;
        const t = Math.min(1, (now - t0) / dur);
        const a = pts[seg], b = pts[seg + 1], hop = seg === 0 ? 0 : g.gap * 0.32;
        ball = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t * t - hop * 4 * t * (1 - t) };
        if (t >= 1) {
          seg++; t0 = now;
          if (seg >= K) { ball = { ...pts[K] }; resolve(); return; }
          pinFlash(seg, now);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  function select(clientX) {
    if (!enabled || !g) return;
    const rect = canvas.getBoundingClientRect();
    const pos = clamp(Math.floor(((clientX - rect.left) / rect.width) * state.n), 0, state.n - 1);
    onSelect(pos);
  }
  canvas.addEventListener('click', (e) => select(e.clientX));

  const ro = new ResizeObserver(() => { if (canvas.clientWidth && g && Math.abs(canvas.clientWidth - g.W) > 0.5) { const keep = ball; drawStatic(); ball = keep; schedule(); } });
  ro.observe(canvas);

  return {
    render,
    animate,
    setEnabled(v) { enabled = v; canvas.style.cursor = v ? 'pointer' : 'default'; },
    setVisible(v) { visible = v; if (v && (g || drawStatic())) { if (canvas.clientWidth && canvas.clientWidth !== g.W) drawStatic(); schedule(); } },
    get geometry() { return g; },
  };
}
