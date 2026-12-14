// src/game.js — 純粋なゲームロジック（F-01 抽選、F-02 落下、F-03 得点）
// DOM にも通信にも依存しない。乱数は rng（() => 0 以上 1 未満の数）を引数で受け取る。
// 設計：docs/construction/design.md、D1（離散二項モデル）、requirements.md Q-02〜Q-05

export const N_MIN = 4; // 2026-12-14 改定（当初は 2）
export const N_MAX = 30;

// ---------------------------------------------------------------- 乱数（2 章）

/** シード付きの疑似乱数（mulberry32）。テスト用。同じシードなら同じ列を返す */
export function createSeededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 本番用の乱数。crypto.getRandomValues の 32 ビット整数を 2^32 で割る */
export function createCryptoRng(cryptoObj = globalThis.crypto) {
  const buf = new Uint32Array(1);
  return () => {
    cryptoObj.getRandomValues(buf);
    return buf[0] / 4294967296;
  };
}

// ---------------------------------------------------------------- F-01 抽選

/** N が 4〜30 の整数かを確かめる。数値でなければ TypeError、範囲外・非整数なら RangeError */
export function assertN(n) {
  if (typeof n !== 'number') throw new TypeError(`N は数値で指定してください（受け取った型：${typeof n}）`);
  if (!Number.isInteger(n) || n < N_MIN || n > N_MAX) throw new RangeError(`N は ${N_MIN}〜${N_MAX} の整数です（受け取った値：${n}）`);
}

/** ピン段数 K ＝ 2N（Q-02 改定、2026-12-14） */
export function rowsFor(n) {
  assertN(n);
  return 2 * n;
}

/** 当たり穴を一様に選ぶ（US-03） */
export function drawTarget(n, rng) {
  assertN(n);
  return Math.floor(rng() * n);
}

// ---------------------------------------------------------------- F-02 落下

function assertDropPos(dropPos, n) {
  if (typeof dropPos !== 'number') throw new TypeError('落下位置は数値で指定してください');
  if (!Number.isInteger(dropPos) || dropPos < 0 || dropPos > n - 1) throw new RangeError(`落下位置は 0〜${n - 1} の整数です（受け取った値：${dropPos}）`);
}

/** 整数 x を壁で鏡映して 0〜n−1 に収める（Q-03）。閉じた式の分布の計算に使う */
export function reflect(x, n) {
  while (x < 0 || x > n - 1) {
    if (x < 0) x = -x - 1;
    if (x > n - 1) x = 2 * n - 1 - x;
  }
  return x;
}

/** 1 段ぶん動かす：±0.5 動いて、壁（−0.5、n−0.5）より外に出たら折り返す。壁ちょうどはそのまま */
function stepPosition(p, right, n) {
  let q = p + (right ? 0.5 : -0.5);
  if (q < -0.5) q = -1 - q;
  if (q > n - 0.5) q = 2 * n - 1 - q;
  return q;
}

/**
 * 玉を落とす（D1）。i 段目で rng() < 0.5 なら左（0）、そうでなければ右（1）。
 * @returns {{ path: number[], positions: number[], hole: number }}
 */
export function dropBall({ n, dropPos, rng }) {
  assertN(n);
  assertDropPos(dropPos, n);
  const K = rowsFor(n);
  const path = [];
  const positions = [dropPos];
  for (let r = 0; r < K; r++) {
    const right = rng() < 0.5 ? 0 : 1;
    path.push(right);
    positions.push(stepPosition(positions[r], right, n));
  }
  return { path, positions, hole: positions[K] };
}

/**
 * 各穴に入る場合の数（BigInt、合計 2^K）。dropBall と同じ 1 段ずつの反射を数え上げる（動的計画法）。
 * 位置は半穴単位の整数 h ＝ 2p（−1〜2n−1）で扱う。
 */
export function landingDistribution(n, dropPos) {
  assertN(n);
  assertDropPos(dropPos, n);
  const K = rowsFor(n);
  const size = 2 * n + 1;             // h = −1 … 2n−1 を index = h + 1 に置く
  let cur = new Array(size).fill(0n);
  cur[2 * dropPos + 1] = 1n;
  for (let r = 0; r < K; r++) {
    const next = new Array(size).fill(0n);
    for (let i = 0; i < size; i++) {
      if (cur[i] === 0n) continue;
      const h = i - 1;
      for (const dh of [-1, 1]) {
        let g = h + dh;
        if (g < -1) g = -2 - g;
        if (g > 2 * n - 1) g = 4 * n - 2 - g;
        next[g + 1] += cur[i];
      }
    }
    cur = next;
  }
  const out = new Array(n).fill(0n);
  for (let i = 0; i < size; i++) {
    if (cur[i] === 0n) continue;
    const h = i - 1;               // K は偶数なので h は偶数（穴の中央）になる
    out[h / 2] += cur[i];
  }
  return out;
}

// ---------------------------------------------------------------- F-03 得点

/** 失敗できる回数（3 回目の失敗で終了、2026-12-14 改定） */
export const MAX_MISSES = 3;
/** 1 ステージの倍率の上限（2026-12-14 改定） */
export const MULTIPLIER_CAP = 1000n;
/** 初期得点（最低でも 3 桁に見えるように、2026-12-14 改定。当初は 1） */
export const INITIAL_SCORE = 100n;

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const reduce = (num, den) => { const g = gcd(num, den); return { num: num / g, den: den / g }; };

function assertHole(n, x, label) {
  if (!Number.isInteger(x) || x < 0 || x >= n) throw new RangeError(`${label} は 0〜${n - 1} の整数です（受け取った値：${x}）`);
}

/** 落とす位置 dropPos から当たり穴 target に入る確率 = count / total（total = 2^K） */
export function successChance(n, dropPos, target) {
  assertN(n);
  assertHole(n, dropPos, 'dropPos');
  assertHole(n, target, 'target');
  return { count: landingDistribution(n, dropPos)[target], total: 2n ** BigInt(rowsFor(n)) };
}

/** 成功したときの倍率 1/p（既約分数）。1000 以上なら ×1000 で止める */
export function stageMultiplier(n, dropPos, target) {
  const { count, total } = successChance(n, dropPos, target);
  if (total >= MULTIPLIER_CAP * count) return { num: MULTIPLIER_CAP, den: 1n, capped: true };
  return { ...reduce(total, count), capped: false };
}

/** 分数 num/den を小数 digits 桁で四捨五入した文字列 */
function roundFraction(num, den, digits) {
  const scale = 10n ** BigInt(digits);
  const q = (num * scale * 2n + den) / (den * 2n);
  if (digits === 0) return q.toString();
  const s = q.toString().padStart(digits + 1, '0');
  return `${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

/** 倍率の表示：10 未満は小数 2 桁、100 未満は 1 桁、それ以上は整数（四捨五入した値で判定） */
export function formatMultiplier({ num, den }) {
  for (const [digits, limit] of [[2, 10], [1, 100]]) {
    const t = roundFraction(num, den, digits);
    if (Number(t) < limit) return `×${t}`;
  }
  return `×${roundFraction(num, den, 0)}`;
}

/** 確率の表示：1% 以上は小数 1 桁、0.01% 以上は 2 桁、それ未満は「0.01%未満」 */
export function formatChance({ count, total }) {
  const pct = count * 100n;
  const t1 = roundFraction(pct, total, 1);
  if (Number(t1) >= 1) return `${t1}%`;
  if (count * 10000n < total) return '0.01%未満'; // 丸める前の値で判定する
  return `${roundFraction(pct, total, 2)}%`;
}

/** 1 回分のプレイの状態。得点は分数 num/den で持つ。初期値は INITIAL_SCORE（Q-04 改定） */
export function createRun() {
  return { stage: 1, num: INITIAL_SCORE, den: 1n, stages: [], misses: 0, finished: false };
}

/** 表示・送信用の得点：num/den の小数点以下を切り捨てた整数（INITIAL_SCORE 以上） */
export function scoreOf(run) {
  return run.num / run.den;
}

/** 落とす前の表示用：今の位置で入ったときの得点。状態は変えない */
export function scoreIfCleared(run, { n, dropPos, target }) {
  const m = stageMultiplier(n, dropPos, target);
  return (run.num * m.num) / (run.den * m.den);
}

/**
 * 1 ステージの判定（US-06、US-07 改定）。
 * 成功：得点 × 1/p（上限 ×1000）、stages に N を追加。失敗：得点はそのまま、misses を 1 増やす。
 * どちらも stage を 1 進める。3 回目の失敗で finished。元の状態は変えない。
 * @returns {{ cleared: boolean, multiplier: object|null, run: object }}
 */
export function settleStage(run, { n, dropPos, target, hole }) {
  if (run.finished) throw new Error('このプレイはすでに確定しています');
  const m = stageMultiplier(n, dropPos, target); // 入力の検査も兼ねる
  assertHole(n, hole, 'hole');
  if (hole === target) {
    const { num, den } = reduce(run.num * m.num, run.den * m.den);
    return { cleared: true, multiplier: m, run: { ...run, stage: run.stage + 1, num, den, stages: [...run.stages, n] } };
  }
  const misses = run.misses + 1;
  return { cleared: false, multiplier: null, run: { ...run, stage: run.stage + 1, stages: [...run.stages], misses, finished: misses >= MAX_MISSES } };
}

/** log10(score)。桁数 L と先頭 15 桁から求める（並べ替え用） */
export function scoreLog10(score) {
  if (typeof score !== 'bigint' || score < 1n) throw new RangeError('score は 1 以上の BigInt です');
  const s = score.toString();
  if (s.length <= 15) return Math.log10(Number(score));
  return Math.log10(Number(s.slice(0, 15))) + (s.length - 15);
}

function groupDigits(s) {
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 12 桁までは桁区切り、13 桁以上は「5.90×10^14（15桁）」（Q-05） */
export function formatScore(score) {
  const s = score.toString();
  const L = s.length;
  if (L <= 12) return groupDigits(s);
  let m = Number(s.slice(0, 3));     // 有効数字 3 桁
  if (Number(s[3]) >= 5) m += 1;     // 四捨五入（4 桁目で判定）
  let exp = L - 1;
  if (m === 1000) { m = 100; exp += 1; } // 9.995 → 10.0 → 1.00×10^(exp+1)
  const ms = String(m);
  return `${ms[0]}.${ms.slice(1)}×10^${exp}（${L}桁）`;
}

/** 全桁を 3 桁ごとに区切る（S-03 用） */
export function formatScoreFull(score) {
  return groupDigits(score.toString());
}

/** 送信用の 1 件（name は前後の空白を除く） */
export function toRecord(name, run) {
  return {
    name: String(name).trim(),
    score: scoreOf(run).toString(),
    score_log10: scoreLog10(scoreOf(run)),
    stages: [...run.stages],
  };
}
