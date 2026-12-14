// src/app.js — 画面の切り替え、名前の保存、各モジュールの組み立て（F-05）
import {
  rowsFor, drawTarget, dropBall, createRun, settleStage, scoreOf, scoreIfCleared, successChance, stageMultiplier,
  formatChance, formatMultiplier, formatScore, formatScoreFull, toRecord, createCryptoRng, N_MIN, N_MAX, MAX_MISSES,
} from './game.js';
import {
  createMockRanking, createSupabaseRanking, createPendingQueue, submitWithQueue, flushPending,
} from './ranking.js';
import { createBoard } from './board.js';
import { config } from './config.js';

const $ = (id) => document.getElementById(id);
const storage = window.localStorage;
const rng = createCryptoRng();
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const NAME_KEY = 'nbun1.name', LAST_N_KEY = 'nbun1.lastN';

// ------------------------------------------------------------ ランキングの接続先（モック／本番）
const params = new URLSearchParams(location.search);
const wantMock = params.get('ranking') === 'mock' || config.rankingMode !== 'supabase';
const hasConfig = Boolean(config.supabaseUrl && config.supabasePublishableKey);
const isMock = wantMock || !hasConfig;
const client = isMock
  ? createMockRanking({ storage, failMode: params.get('fail') ?? 'none' }) // ?fail=submit|fetch|all（モック専用の失敗の再現）
  : createSupabaseRanking({ url: config.supabaseUrl, key: config.supabasePublishableKey });
const queue = createPendingQueue({ storage });
window.__nbun1 = { client, isMock }; // 確認用（ブラウザの開発者ツールから失敗モードを切り替える）

// ------------------------------------------------------------ 表示部品
const pill = (kind, icon, text) => `<span class="pill ${kind}"><svg aria-hidden="true"><use href="#${icon}"/></svg>${text}</span>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scoreHtml = (score) => {
  const t = formatScore(score);
  const m = t.match(/^(\d\.\d\d)×10\^(\d+)（(\d+)桁）$/);
  return m ? `${m[1]}×10<sup>${m[2]}</sup><small>${m[3]} 桁</small>` : t;
};
const jst = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

// ------------------------------------------------------------ 画面の切り替え
let current = 'S-01';
function show(id) {
  current = id;
  document.querySelectorAll('section[data-screen]').forEach((s) => s.classList.toggle('active', s.dataset.screen === id));
  board.setVisible(id === 'S-02');
  window.scrollTo(0, 0);
  if (id === 'S-04') loadRanking();
  if (id === 'S-01') refreshName();
}
document.addEventListener('click', (e) => { const t = e.target.closest('[data-go]'); if (t) show(t.dataset.go); });

// ------------------------------------------------------------ S-01 名前（US-01）
const nameInput = $('name');
nameInput.value = storage.getItem(NAME_KEY) ?? '';
function nameState() {
  const v = nameInput.value.trim(), len = [...v].length;
  if (len === 0) return { ok: false, len, msg: '名前を入力してください' };
  if (len > 12) return { ok: false, len, msg: '12文字以内にしてください' };
  return { ok: true, len, msg: 'ランキングにこの名前で記録されます。' };
}
function refreshName() {
  const s = nameState();
  $('name-count').textContent = `${s.len}/12`;
  $('name-msg').textContent = s.msg;
  $('name-msg').classList.toggle('err', !s.ok && (nameInput.value.length > 0 || s.len > 12 || document.activeElement === nameInput));
  $('btn-start').disabled = !s.ok;
}
nameInput.addEventListener('input', refreshName);
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && nameState().ok) startGame(); });
$('btn-start').addEventListener('click', startGame);
$('mode-note').textContent = isMock ? 'ランキングはテストモード（この端末の中だけに保存）です。' : '';

// ------------------------------------------------------------ S-02 ステージ（US-02〜US-06）
const board = createBoard($('board'), { onSelect: (pos) => setDrop(pos), reduceMotion });
let run = createRun();
let n = clampN(Number(storage.getItem(LAST_N_KEY)) || 5);
let target = 0, drop = 0, busy = false;
let playerName = '';

function clampN(v) { return Math.max(N_MIN, Math.min(N_MAX, Math.round(v))); }

function startGame() {
  if (!nameState().ok) return;
  playerName = nameInput.value.trim();
  storage.setItem(NAME_KEY, playerName);
  run = createRun();
  sent = false;
  newStage();
  show('S-02');
}

function newStage() {
  target = drawTarget(n, rng);
  drop = Math.floor((n - 1) / 2);
  $('stage-msg').textContent = '';
  renderStage();
}

function renderStage() {
  $('hud-stage').textContent = String(run.stage);
  const sc = formatScore(scoreOf(run));
  $('hud-score').textContent = sc;
  $('hud-score').classList.toggle('small', sc.length > 7);
  renderLives();
  $('n-value').textContent = String(n);
  $('n-range').value = String(n);
  $('drop-label').textContent = `左から ${drop + 1} 番目`;
  const chance = formatChance(successChance(n, drop, target));
  const m = stageMultiplier(n, drop, target);
  const mult = formatMultiplier(m) + (m.capped ? '（上限）' : '');
  const ifScore = formatScore(scoreIfCleared(run, { n, dropPos: drop, target }));
  $('prob').textContent = chance;
  $('mult').textContent = mult;
  $('if-score').textContent = `${ifScore} 点`;
  // 盤面の真下にも出す（375×667 で操作中に見えるように）
  $('board-rows').innerHTML = `<b class="if-score">入れば ${esc(ifScore)} 点</b><br>確率 ${esc(chance)} · ${esc(mult)}`;
  board.render({ n, target, drop });
  setControls(!busy);
}

function setControls(on) {
  for (const id of ['n-dec', 'n-inc', 'n-range', 'drop-dec', 'drop-inc', 'btn-drop']) $(id).disabled = !on;
  if (on) {
    $('n-dec').disabled = n <= N_MIN; $('n-inc').disabled = n >= N_MAX;
    $('drop-dec').disabled = drop <= 0; $('drop-inc').disabled = drop >= n - 1;
  }
  board.setEnabled(on);
}

function setN(v) {
  if (busy) return;
  const nn = clampN(v);
  if (nn === n) return;
  n = nn;
  storage.setItem(LAST_N_KEY, String(n));
  newStage(); // N が変わったら当たり穴を引き直し、落下位置を中央に戻す（design.md F-05）
}
function setDrop(pos) {
  if (busy) return;
  drop = Math.max(0, Math.min(n - 1, pos));
  renderStage();
}
$('n-dec').addEventListener('click', () => setN(n - 1));
$('n-inc').addEventListener('click', () => setN(n + 1));
$('n-range').addEventListener('input', (e) => setN(Number(e.target.value)));
$('drop-dec').addEventListener('click', () => setDrop(drop - 1));
$('drop-inc').addEventListener('click', () => setDrop(drop + 1));

$('btn-drop').addEventListener('click', async () => {
  if (busy) return;
  busy = true; setControls(false);
  $('stage-msg').textContent = '落下中…';
  const result = dropBall({ n, dropPos: drop, rng });
  await board.animate(result.positions);
  const { cleared, multiplier, run: next } = settleStage(run, { n, dropPos: drop, target, hole: result.hole });
  run = next;
  if (cleared) {
    $('stage-msg').innerHTML = pill('ok', 'i-check', `成功！ ${formatMultiplier(multiplier)}`);
    $('hud-score').textContent = formatScore(scoreOf(run));
  } else {
    const left = MAX_MISSES - run.misses;
    $('stage-msg').innerHTML = pill('ng', 'i-x', run.finished ? '失敗… 終了' : `失敗… のこり ${left} 回`);
    renderLives();
  }
  await wait(reduceMotion() ? 400 : cleared ? 1000 : 1300);
  busy = false;
  if (run.finished) showResult(); else newStage();
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ S-03 結果と送信（US-07〜US-09、US-11）
let sent = false;
function renderLives() {
  const left = MAX_MISSES - run.misses;
  $('hud-lives').innerHTML = `<span aria-hidden="true" class="dots">${'●'.repeat(left)}${'○'.repeat(run.misses)}</span> ${left} 回`;
  $('hud-lives').setAttribute('aria-label', `失敗できるのこり ${left} 回`);
}

function showResult() {
  const sc = scoreOf(run);
  $('res-score').innerHTML = scoreHtml(sc).replace(/<small>.*<\/small>/, '');
  const digits = sc.toString().length;
  $('res-digits-count').textContent = digits > 12 ? `${digits} 桁` : '';
  $('res-digits').textContent = digits > 12 ? formatScoreFull(sc) : '';
  $('res-stages-title').textContent = `クリアした N（${run.stages.length} ステージ）`;
  $('res-stages').innerHTML = run.stages.length ? run.stages.map((v) => `<li>${v}</li>`).join('') : '<li class="none">なし（クリア数 0）</li>';
  show('S-03');
  if (!sent) { sent = true; sendRecord(toRecord(playerName, run)); }
}

function setSend(kind) {
  const s = $('send-status');
  if (kind === 'sending') { s.innerHTML = pill('wait', 'i-clock', '送信中…'); $('send-note').textContent = ''; $('btn-resend').hidden = true; }
  if (kind === 'sent') { s.innerHTML = pill('ok', 'i-check', '送信済み'); $('send-note').textContent = isMock ? 'テストモードのため、この端末の中だけに保存しました。' : ''; $('btn-resend').hidden = true; }
  if (kind === 'failed') {
    s.innerHTML = pill('ng', 'i-x', '送信失敗');
    $('send-note').textContent = `記録は端末に保存しました（未送信 ${queue.list().length} 件）。「再送」で送り直せます。`;
    $('btn-resend').hidden = false;
  }
}

async function sendRecord(rec) {
  setSend('sending');
  const r = await submitWithQueue(client, queue, rec);
  setSend(r === 'sent' ? 'sent' : 'failed');
}

$('btn-resend').addEventListener('click', async () => {
  setSend('sending');
  await flushPending(client, queue);
  setSend(queue.list().length === 0 ? 'sent' : 'failed');
});
$('btn-retry').addEventListener('click', () => { run = createRun(); sent = false; newStage(); show('S-02'); });

// ------------------------------------------------------------ S-04 ランキング（US-10）
let loading = false;
async function loadRanking() {
  if (loading) return;
  loading = true;
  $('mode-pill').innerHTML = isMock ? pill('info', 'i-info', 'テストモード') : '';
  $('load-status').innerHTML = pill('wait', 'i-clock', '読み込み中…');
  $('btn-reload').disabled = true;
  try {
    if (queue.list().length) await flushPending(client, queue); // 未送信があれば先に送る（US-09）
    const rows = await client.fetchTop(50);
    renderRanking(rows);
    $('load-status').innerHTML = pill('ok', 'i-check', '読み込み完了');
  } catch {
    $('load-status').innerHTML = pill('ng', 'i-x', '読み込み失敗');
    $('rank-list').innerHTML = '<div class="empty">ランキングを読み込めませんでした。「再読み込み」を押してください。</div>';
  } finally {
    loading = false;
    $('btn-reload').disabled = false;
  }
}
function renderRanking(rows) {
  if (!rows.length) { $('rank-list').innerHTML = '<div class="empty">まだ記録がありません</div>'; return; }
  $('rank-list').innerHTML = rows.map((r, i) => {
    const rank = i + 1, cls = rank <= 3 ? ` r${rank}` : '';
    const when = jst.format(new Date(r.created_at)).replace(/\//g, '/');
    const clears = Array.isArray(r.stages) ? r.stages.length : 0;
    return `<div class="row"><span class="rank${cls} num" aria-label="${rank}位">${rank}</span>`
      + `<div class="grow"><div class="name">${esc(r.name)}</div><div class="meta num">${esc(when)} · ${clears} クリア</div></div>`
      + `<div class="score num">${scoreHtml(BigInt(r.score))}</div></div>`;
  }).join('');
}
$('btn-reload').addEventListener('click', loadRanking);

// ------------------------------------------------------------ 起動
refreshName();
renderStage();
board.setVisible(false);
if (queue.list().length) flushPending(client, queue).catch(() => {}); // 起動時の自動再送（US-09）
