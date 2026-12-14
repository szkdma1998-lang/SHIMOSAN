// tests/review.test.mjs — 2.2 点検用のテスト（第三者の立場で、確率と得点を別の方法で計算し直す）
// 既存の tests/game.test.mjs（閉じた式・表の値）とも、src/game.js（半単位の動的計画法）とも違う方法で計算する。
//  - 小さい N：すべての経路を 1 本ずつたどって数え上げる（総当たり）
//  - 大きい N：位置そのもの（小数）を状態にした動的計画法で数え、Map で持つ
//  - 得点：成功した各ステージの確率を自前で求め、分数の積を自前で切り捨てる。あわせて対数の和でも近似して比べる
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  rowsFor, drawTarget, dropBall, landingDistribution, successChance, stageMultiplier,
  createRun, settleStage, scoreOf, toRecord, formatChance, createSeededRng, MAX_MISSES,
} from '../src/game.js';
import { validateRecord } from '../src/ranking.js';

// ---------- 点検者の参照実装 ----------
// 1 段ごとに ±0.5。壁は −0.5 と N−0.5。壁の外に出たら壁で折り返す（D1、Q-03）。
const step = (p, right, n) => {
  let q = p + (right ? 0.5 : -0.5);
  if (q < -0.5) q = -1 - q;
  if (q > n - 0.5) q = 2 * n - 1 - q;
  return q;
};
// 総当たり：2^K 本の経路をすべてたどる
function bruteForce(n, d) {
  const K = 2 * n, out = Array(n).fill(0n);
  for (let bits = 0; bits < 2 ** K; bits++) {
    let p = d;
    for (let r = 0; r < K; r++) p = step(p, (bits >> r) & 1, n);
    out[p] += 1n;
  }
  return out;
}
// 位置（小数）をキーにした動的計画法
function countByPosition(n, d) {
  let m = new Map([[d, 1n]]);
  for (let r = 0; r < 2 * n; r++) {
    const next = new Map();
    for (const [p, c] of m) for (const right of [0, 1]) { const q = step(p, right, n); next.set(q, (next.get(q) ?? 0n) + c); }
    m = next;
  }
  return Array.from({ length: n }, (_, x) => m.get(x) ?? 0n);
}
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
// カイ二乗の上側 0.1% 点（Wilson–Hilferty の近似。z = 3.0902）。自由度 3 以上では誤差 1% 未満
const chi2Crit = (df) => df * (1 - 2 / (9 * df) + 3.0902 * Math.sqrt(2 / (9 * df))) ** 3;

// =====================================================================
describe('点検：段数と確率表（総当たり・別の動的計画法で再計算）', () => {
  test('段数は全 N で K = 2N（Q-02 改定）', () => {
    for (let n = 4; n <= 30; n++) assert.equal(rowsFor(n), 2 * n);
  });
  test('N=4〜8：全経路の総当たりと landingDistribution が一致（全落下位置）', () => {
    for (let n = 4; n <= 8; n++) for (let d = 0; d < n; d++) {
      assert.deepEqual(landingDistribution(n, d), bruteForce(n, d), `n=${n} d=${d}`);
    }
  });
  test('N=4〜30：位置を状態にした動的計画法と一致（全落下位置）', () => {
    for (let n = 4; n <= 30; n++) for (let d = 0; d < n; d++) {
      assert.deepEqual(landingDistribution(n, d), countByPosition(n, d), `n=${n} d=${d}`);
    }
  });
  test('N=4〜6：dropBall に経路を 1 本ずつ与え、入る穴が参照実装と一致（全経路・全落下位置）', () => {
    for (let n = 4; n <= 6; n++) {
      const K = 2 * n;
      for (let d = 0; d < n; d++) for (let bits = 0; bits < 2 ** K; bits++) {
        let i = 0, p = d;
        const r = dropBall({ n, dropPos: d, rng: () => (((bits >> i++) & 1) ? 0.75 : 0.25) });
        for (let k = 0; k < K; k++) p = step(p, (bits >> k) & 1, n);
        assert.equal(r.hole, p);
        assert.equal(r.positions.length, K + 1);
      }
    }
  });
  test('N=30：dropBall の頻度が確率と合う（シード固定、d=0 と d=14 で各 200,000 回、誤差 ±0.004）', () => {
    for (const d of [0, 14]) {
      const rng = createSeededRng(7000 + d), counts = Array(30).fill(0), TRIALS = 200000;
      for (let i = 0; i < TRIALS; i++) counts[dropBall({ n: 30, dropPos: d, rng }).hole]++;
      const dist = countByPosition(30, d);
      for (let x = 0; x < 30; x++) {
        const exp = Number(dist[x]) / 2 ** 60;
        assert.ok(Math.abs(counts[x] / TRIALS - exp) <= 0.004, `d=${d} x=${x} got=${counts[x] / TRIALS} exp=${exp}`);
      }
    }
  });
});

describe('点検：当たり穴の抽選は全 N で均等（US-03）', () => {
  test('N=4〜30 の各 N で 30,000 回（シード固定）：カイ二乗 < 上側 0.1% 点、各穴 |頻度 − 1/N| ≤ 0.012', () => {
    for (let n = 4; n <= 30; n++) {
      const rng = createSeededRng(9100 + n), counts = Array(n).fill(0), DRAWS = 30000;
      for (let i = 0; i < DRAWS; i++) counts[drawTarget(n, rng)]++;
      const e = DRAWS / n, chi2 = counts.reduce((s, c) => s + (c - e) ** 2 / e, 0);
      assert.ok(chi2 < chi2Crit(n - 1), `n=${n} chi2=${chi2.toFixed(2)} crit=${chi2Crit(n - 1).toFixed(2)}`);
      for (const c of counts) assert.ok(Math.abs(c / DRAWS - 1 / n) <= 0.012, `n=${n} freq=${c / DRAWS}`);
    }
  });
});

describe('点検：入る確率・倍率・得点（US-06、US-07）', () => {
  test('全 N・全落下位置・全当たり穴：successChance と倍率（上限 ×1000）が参照実装と一致', () => {
    for (let n = 4; n <= 30; n++) for (let d = 0; d < n; d++) {
      const dist = countByPosition(n, d), total = 2n ** BigInt(2 * n);
      for (let t = 0; t < n; t++) {
        assert.deepEqual(successChance(n, d, t), { count: dist[t], total });
        const m = stageMultiplier(n, d, t);
        if (total >= 1000n * dist[t]) {
          assert.deepEqual(m, { num: 1000n, den: 1n, capped: true }, `n=${n} d=${d} t=${t}`);
        } else {
          const g = gcd(total, dist[t]);
          assert.deepEqual(m, { num: total / g, den: dist[t] / g, capped: false }, `n=${n} d=${d} t=${t}`);
          assert.ok(m.num < 1000n * m.den);
        }
        assert.ok(m.num >= m.den, '倍率は 1 以上');
      }
    }
  });
  test('ランダムなプレイ 300 回：得点が「自前の分数の積の切り捨て」と一致し、対数近似とも合う。失敗 3 回で終わる', () => {
    const rng = createSeededRng(424242);
    for (let game = 0; game < 300; game++) {
      let run = createRun(), num = 100n, den = 1n, logSum = 2, misses = 0, cleared = []; // 初期得点 100（2026-12-14 改定）
      while (!run.finished) {
        const n = 4 + Math.floor(rng() * 27), d = Math.floor(rng() * n), t = Math.floor(rng() * n);
        const hit = rng() < 0.5;
        const hole = hit ? t : (t + 1) % n;
        const { cleared: c, run: next } = settleStage(run, { n, dropPos: d, target: t, hole });
        assert.equal(c, hit);
        if (hit) {
          const cnt = countByPosition(n, d)[t], tot = 2n ** BigInt(2 * n);
          const capped = tot >= 1000n * cnt;
          num *= capped ? 1000n : tot; den *= capped ? 1n : cnt;
          logSum += capped ? 3 : Math.log10(Number(tot)) - Math.log10(Number(cnt));
          cleared.push(n);
        } else misses++;
        run = next;
        assert.equal(scoreOf(run), num / den);
        assert.equal(run.misses, misses);
        assert.equal(run.finished, misses >= MAX_MISSES);
      }
      assert.equal(misses, 3);
      assert.deepEqual(run.stages, cleared);
      const s = scoreOf(run);
      // 対数の和による近似とも合う。小数の対数は 15 桁程度で誤差が出るので、相対誤差で比べる
      //（1e6 未満：差が 1 ＋ 相対 1e-9 以内。1e6 以上：切り捨ての影響は相対 1e-6 未満なので log10 の差 1e-6 以内）
      const str = String(s), L = Math.log10(Number(str.slice(0, 15))) + Math.max(0, str.length - 15);
      if (logSum < 6) assert.ok(Math.abs(Number(s) - 10 ** logSum) < 1 + 1e-9 * 10 ** logSum, `score=${s} approx=${10 ** logSum}`);
      else assert.ok(Math.abs(L - logSum) < 1e-6, `score=${s} logSum=${logSum}`);
      assert.ok(s >= 100n, '得点は 100 以上');
      // 送信用の記録は入力チェック（DB の制約と同じ）を通る
      const rec = toRecord('テスト太郎', run);
      assert.deepEqual(validateRecord(rec), { ok: true }, JSON.stringify(rec));
      assert.equal(rec.score, s.toString());
    }
  });
  test('formatChance：表示が正確な確率を、表示の桁数で四捨五入した値になっている（誤差が最小桁の半分以内）', () => {
    for (let n = 4; n <= 30; n++) for (let d = 0; d < n; d++) for (const t of [0, Math.floor(n / 2), n - 1]) {
      const c = successChance(n, d, t), text = formatChance(c);
      const exact = (Number(c.count) / Number(c.total)) * 100;
      if (text === '0.01%未満') { assert.ok(exact < 0.01, `${text} exact=${exact}`); continue; }
      const body = text.replace('%', ''), decimals = body.split('.')[1]?.length ?? 0, shown = Number(body);
      assert.ok(decimals === 1 || decimals === 2, text);
      assert.ok(Math.abs(shown - exact) <= 0.5 * 10 ** -decimals + 1e-12, `n=${n} d=${d} t=${t} ${text} exact=${exact}`);
    }
  });
});
