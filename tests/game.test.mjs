// tests/game.test.mjs — src/game.js のテスト（node --test）
// 期待値は docs/construction/design.md（F-01〜F-03、4 章の成功確率表）と
// requirements.md（Q-02〜Q-05）から直接書いている。実装の出力から取った値ではない。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertN, rowsFor, drawTarget, dropBall, reflect, landingDistribution,
  createRun, settleStage, scoreOf, successChance, stageMultiplier, formatMultiplier, formatChance,
  scoreLog10, formatScore, formatScoreFull, toRecord, MAX_MISSES, MULTIPLIER_CAP, INITIAL_SCORE, scoreIfCleared,
  createSeededRng, createCryptoRng,
} from '../src/game.js';

// ---------- テスト用の参照実装（閉じた式。テストの中だけで使う） ----------
const binom = (n, k) => { let r = 1n; for (let i = 1n; i <= BigInt(k); i++) r = r * (BigInt(n) - BigInt(k) + i) / i; return r; };
const refReflect = (x, n) => { while (x < 0 || x > n - 1) { if (x < 0) x = -x - 1; if (x > n - 1) x = 2 * n - 1 - x; } return x; };
const closedFormDistribution = (n, d) => {
  const K = 2 * n; const p = Array(n).fill(0n);
  for (let b = 0; b <= K; b++) p[refReflect(d + b - K / 2, n)] += binom(K, b);
  return p;
};
const SEED = 20261214;

// =====================================================================
describe('F-01 N の範囲（US-02）', () => {
  test('4〜30 の整数は受け付ける（2026-12-14 改定：下限を 2 から 4 へ）', () => {
    for (let n = 4; n <= 30; n++) assert.doesNotThrow(() => assertN(n));
  });
  test('範囲外・整数でない数は RangeError', () => {
    for (const bad of [3, 2, 1, 0, -5, 31, 100, 4.5, 29.999, NaN, Infinity]) {
      assert.throws(() => assertN(bad), RangeError, `n=${bad}`);
    }
  });
  test('数値でないものは TypeError', () => {
    for (const bad of ['5', undefined, null, 5n, {}, [5]]) {
      assert.throws(() => assertN(bad), TypeError, `n=${String(bad)}`);
    }
  });
  test('N を受け取る関数はすべて範囲外を拒否する', () => {
    const rng = createSeededRng(SEED);
    assert.throws(() => rowsFor(31), RangeError);
    assert.throws(() => rowsFor(3), RangeError);
    assert.throws(() => drawTarget(1, rng), RangeError);
    assert.throws(() => dropBall({ n: 31, dropPos: 0, rng }), RangeError);
    assert.throws(() => landingDistribution(1, 0), RangeError);
    assert.throws(() => settleStage(createRun(), { n: 31, dropPos: 0, target: 0, hole: 0 }), RangeError);
  });
  test('落下位置は 0〜N−1 の整数だけ', () => {
    const rng = createSeededRng(SEED);
    for (const bad of [-1, 5, 2.5, NaN, '1']) {
      assert.throws(() => dropBall({ n: 5, dropPos: bad, rng }), `dropPos=${bad}`);
    }
  });
});

describe('F-01 ピン段数 K（Q-02 改定：K = 2N）', () => {
  test('代表値', () => {
    const expected = { 4: 8, 5: 10, 10: 20, 11: 22, 29: 58, 30: 60 };
    for (const [n, k] of Object.entries(expected)) assert.equal(rowsFor(Number(n)), k, `N=${n}`);
  });
  test('すべての N で K = 2N（偶数）', () => {
    for (let n = 4; n <= 30; n++) {
      const k = rowsFor(n);
      assert.equal(k, 2 * n, `N=${n} K=${k}`); assert.equal(k % 2, 0);
    }
  });
});

// =====================================================================
describe('乱数の注入（NF-10）', () => {
  test('同じシードなら同じ列、0 以上 1 未満', () => {
    const a = createSeededRng(SEED), b = createSeededRng(SEED);
    for (let i = 0; i < 1000; i++) {
      const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1);
    }
  });
  test('シードが違えば列も違う', () => {
    const a = createSeededRng(1), b = createSeededRng(2);
    const sa = Array.from({ length: 10 }, a), sb = Array.from({ length: 10 }, b);
    assert.notDeepEqual(sa, sb);
  });
  test('crypto を使う本番用の rng も 0 以上 1 未満', () => {
    const r = createCryptoRng();
    for (let i = 0; i < 1000; i++) { const x = r(); assert.ok(x >= 0 && x < 1); }
  });
});

// =====================================================================
describe('F-01 当たり穴の抽選は均等（US-03）', () => {
  // 許容誤差：
  //  (1) カイ二乗値 < 有意水準 0.001 の臨界値（自由度 N−1）
  //      df=3: 16.266、df=4: 18.467、df=29: 58.302
  //  (2) すべての穴で |相対頻度 − 1/N| ≤ 0.01
  //  シード 20261214 で固定するので、結果は毎回同じになる。
  const CRIT = { 4: 16.266, 5: 18.467, 30: 58.302 };
  const DRAWS = 60000;
  for (const n of [4, 5, 30]) {
    test(`N=${n}：${DRAWS} 回の抽選`, () => {
      const rng = createSeededRng(SEED + n);
      const counts = Array(n).fill(0);
      for (let i = 0; i < DRAWS; i++) {
        const t = drawTarget(n, rng);
        assert.ok(Number.isInteger(t) && t >= 0 && t < n, `t=${t}`);
        counts[t]++;
      }
      const e = DRAWS / n;
      const chi2 = counts.reduce((s, c) => s + (c - e) ** 2 / e, 0);
      assert.ok(chi2 < CRIT[n], `chi2=${chi2.toFixed(3)} >= ${CRIT[n]}`);
      for (const c of counts) assert.ok(Math.abs(c / DRAWS - 1 / n) <= 0.01, `freq=${c / DRAWS}`);
    });
  }
});

// =====================================================================
describe('F-02 反射（Q-03）', () => {
  test('範囲内はそのまま、範囲外は壁で鏡映', () => {
    assert.equal(reflect(3, 5), 3);
    assert.equal(reflect(-1, 5), 0);
    assert.equal(reflect(-2, 5), 1);
    assert.equal(reflect(5, 5), 4);
    assert.equal(reflect(6, 5), 3);
    assert.equal(reflect(-2, 2), 1);   // 何度も折り返す
    assert.equal(reflect(-3, 2), 1);   // -3 → 2 → 1
  });
});

describe('F-02 落下の経路（D1、US-05）', () => {
  test('左ばかり：n=4、d=0 は壁に沿って 0 に入る（design.md の例）', () => {
    const r = dropBall({ n: 4, dropPos: 0, rng: () => 0.1 });
    assert.deepEqual(r.path, [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(r.positions, [0, -0.5, 0, -0.5, 0, -0.5, 0, -0.5, 0]);
    assert.equal(r.hole, 0);
  });
  test('右ばかり：n=4、d=3 は右の壁で折り返す', () => {
    const r = dropBall({ n: 4, dropPos: 3, rng: () => 0.9 });
    assert.deepEqual(r.path, [1, 1, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(r.positions, [3, 3.5, 3, 3.5, 3, 3.5, 3, 3.5, 3]);
    assert.equal(r.hole, 3);
  });
  test('rng() < 0.5 が左（0）、それ以外が右（1）', () => {
    const seq = [0.49, 0.5, 0.0, 0.999, 0.2, 0.7, 0.1, 0.6, 0.3, 0.8];
    let i = 0;
    const r = dropBall({ n: 5, dropPos: 2, rng: () => seq[i++] });
    assert.deepEqual(r.path, [0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
    assert.deepEqual(r.positions, [2, 1.5, 2, 1.5, 2, 1.5, 2, 1.5, 2, 1.5, 2]);
    assert.equal(r.hole, 2);
  });
  test('すべての N・落下位置で形が正しい（シード固定で各 50 回）', () => {
    const rng = createSeededRng(SEED);
    for (let n = 4; n <= 30; n++) {
      const K = rowsFor(n);
      for (let d = 0; d < n; d++) {
        for (let k = 0; k < 50; k++) {
          const { path, positions, hole } = dropBall({ n, dropPos: d, rng });
          assert.equal(path.length, K);
          assert.equal(positions.length, K + 1);
          assert.equal(positions[0], d);
          for (let r = 1; r <= K; r++) {
            const p = positions[r];
            assert.ok(p >= -0.5 && p <= n - 0.5, `n=${n} p=${p}`);
            const raw = positions[r - 1] + (path[r - 1] ? 0.5 : -0.5);
            const expected = raw < -0.5 ? -1 - raw : raw > n - 0.5 ? 2 * n - 1 - raw : raw;
            assert.equal(p, expected);
          }
          assert.equal(hole, positions[K]);
          assert.ok(Number.isInteger(hole) && hole >= 0 && hole < n);
        }
      }
    }
  });
  test('同じシードなら同じ結果', () => {
    const a = dropBall({ n: 30, dropPos: 7, rng: createSeededRng(99) });
    const b = dropBall({ n: 30, dropPos: 7, rng: createSeededRng(99) });
    assert.deepEqual(a, b);
  });
});

// =====================================================================
describe('F-02 分布が設計の確率表と一致する（design.md 4 章）', () => {
  test('N=4（K=8、分母 256）', () => {
    const table = [
      [126n, 84n, 36n, 10n],
      [84n, 78n, 58n, 36n],
      [36n, 58n, 78n, 84n],
      [10n, 36n, 84n, 126n],
    ];
    for (let d = 0; d < 4; d++) assert.deepEqual(landingDistribution(4, d), table[d], `d=${d}`);
  });
  test('N=5（K=10、分母 1024）', () => {
    const table = [
      [462n, 330n, 165n, 55n, 12n],
      [330n, 297n, 220n, 122n, 55n],
      [165n, 220n, 254n, 220n, 165n],
      [55n, 122n, 220n, 297n, 330n],
      [12n, 55n, 165n, 330n, 462n],
    ];
    for (let d = 0; d < 5; d++) assert.deepEqual(landingDistribution(5, d), table[d], `d=${d}`);
  });
  test('N=30（K=60、分母 2^60）：真上から落としたときの成功の場合の数', () => {
    const above = [
      232714176627630544n, 206269383829036164n, 170180019539189716n, 141649913985730024n, 126249047290205224n,
      120309383762815324n, 118651803243543724n, 118317775654054144n, 118269748428289024n, 118264924264986724n,
      118264596348004084n, 118264581951068344n, 118264581570322936n, 118264581564895644n, 118264581564861484n,
    ];
    for (let t = 0; t < 30; t++) {
      const m = Math.min(t, 29 - t); // 左右対称
      assert.equal(landingDistribution(30, t)[t], above[m], `t=${t}`);
    }
    assert.equal(binom(60, 30), 118264581564861424n); // 中央でも壁で折り返した分だけ C(60,30) より多い
  });
  test('N=30：端から 4 つ目までは壁際から落とすほうが有利（最善の d）', () => {
    const bestFor = (t) => { let b = -1n, bd = []; for (let d = 0; d < 30; d++) { const v = landingDistribution(30, d)[t]; if (v > b) { b = v; bd = [d]; } else if (v === b) bd.push(d); } return { b, bd }; };
    assert.deepEqual(bestFor(1), { b: 218169540588403635n, bd: [0] });
    assert.deepEqual(bestFor(3), { b: 157890968768078210n, bd: [0] });
    assert.deepEqual(bestFor(4), { b: 128603875212242220n, bd: [3] });
    assert.deepEqual(bestFor(28), { b: 218169540588403635n, bd: [29] });
  });
  test('平均成功率（当たり穴一様・最善の位置）：N=4→0.4102、N=5→0.3590、N=30→0.1223', () => {
    const avgBest = (n) => {
      const K = rowsFor(n); let s = 0;
      for (let t = 0; t < n; t++) { let b = 0n; for (let d = 0; d < n; d++) { const v = landingDistribution(n, d)[t]; if (v > b) b = v; } s += Number(b) / 2 ** K; }
      return s / n;
    };
    assert.equal(avgBest(4).toFixed(4), '0.4102');
    assert.equal(avgBest(5).toFixed(4), '0.3590');
    assert.equal(avgBest(30).toFixed(4), '0.1223');
  });
  test('すべての N・落下位置で、合計 2^K、閉じた式の分布と一致', () => {
    for (let n = 4; n <= 30; n++) {
      const K = rowsFor(n);
      for (let d = 0; d < n; d++) {
        const dist = landingDistribution(n, d);
        assert.equal(dist.length, n);
        assert.equal(dist.reduce((a, b) => a + b, 0n), 2n ** BigInt(K));
        assert.deepEqual(dist, closedFormDistribution(n, d), `n=${n} d=${d}`);
      }
    }
  });
  test('dropBall の頻度が確率表と合う（N=5、各 d 40,000 回、許容誤差 ±0.012）', () => {
    // 標準偏差は最大でも sqrt(0.25/40000) = 0.0025。±0.012 はその約 5 倍。
    const rng = createSeededRng(SEED);
    const N = 40000;
    for (let d = 0; d < 5; d++) {
      const counts = Array(5).fill(0);
      for (let i = 0; i < N; i++) counts[dropBall({ n: 5, dropPos: d, rng }).hole]++;
      const expected = landingDistribution(5, d).map((v) => Number(v) / 1024); // K=10
      for (let x = 0; x < 5; x++) {
        assert.ok(Math.abs(counts[x] / N - expected[x]) <= 0.012, `d=${d} x=${x} freq=${counts[x] / N} exp=${expected[x]}`);
      }
    }
  });
});

// =====================================================================
describe('F-03 入る確率と倍率（2026-12-14 改定：成功で × 1/p、上限 ×1000）', () => {
  test('定数：失敗は 3 回まで、倍率の上限は 1000、初期得点は 100（2026-12-14 改定）', () => {
    assert.equal(MAX_MISSES, 3);
    assert.equal(MULTIPLIER_CAP, 1000n);
    assert.equal(INITIAL_SCORE, 100n);
  });
  test('successChance：確率表の分子と分母 2^K', () => {
    assert.deepEqual(successChance(4, 0, 0), { count: 126n, total: 256n });
    assert.deepEqual(successChance(5, 2, 2), { count: 254n, total: 1024n });
    assert.deepEqual(successChance(5, 0, 4), { count: 12n, total: 1024n });
    assert.throws(() => successChance(5, 0, 5));
    assert.throws(() => successChance(3, 0, 0), RangeError);
  });
  test('stageMultiplier：1/p を既約分数で返す', () => {
    assert.deepEqual(stageMultiplier(4, 0, 0), { num: 128n, den: 63n, capped: false });   // 256/126
    assert.deepEqual(stageMultiplier(5, 2, 2), { num: 512n, den: 127n, capped: false });  // 1024/254
    assert.deepEqual(stageMultiplier(5, 0, 4), { num: 256n, den: 3n, capped: false });    // 1024/12
  });
  test('stageMultiplier：1/p が 1000 以上なら ×1000 で止める', () => {
    assert.deepEqual(stageMultiplier(30, 0, 29), { num: 1000n, den: 1n, capped: true });
    // N=30・真上（p ≈ 0.10）は上限に届かない
    assert.equal(stageMultiplier(30, 14, 14).capped, false);
  });
  test('formatMultiplier：10 未満は小数 2 桁、100 未満は 1 桁、それ以上は整数（四捨五入）', () => {
    assert.equal(formatMultiplier({ num: 128n, den: 63n }), '×2.03');
    assert.equal(formatMultiplier({ num: 512n, den: 127n }), '×4.03');
    assert.equal(formatMultiplier({ num: 256n, den: 3n }), '×85.3');
    assert.equal(formatMultiplier({ num: 1000n, den: 1n }), '×1000');
    assert.equal(formatMultiplier({ num: 19999n, den: 2000n }), '×10.0'); // 9.9995 → 10.00 → 10 以上の表記
    assert.equal(formatMultiplier({ num: 2001n, den: 2n }), '×1001');      // 1000.5 → 1001（上限の判定は stageMultiplier の役目）
  });
  test('formatChance：1% 以上は小数 1 桁、0.01% 以上は 2 桁、それ未満は「0.01%未満」', () => {
    assert.equal(formatChance({ count: 126n, total: 256n }), '49.2%');
    assert.equal(formatChance({ count: 254n, total: 1024n }), '24.8%');
    assert.equal(formatChance({ count: 12n, total: 1024n }), '1.2%');
    assert.equal(formatChance({ count: 5n, total: 1000n }), '0.50%');
    assert.equal(formatChance({ count: 1n, total: 10000n }), '0.01%');
    assert.equal(formatChance({ count: 9n, total: 100000n }), '0.01%未満');
    assert.equal(formatChance(successChance(30, 0, 29)), '0.01%未満');
  });
});

describe('F-03 得点と失敗回数（US-06、US-07 改定：失敗 3 回で終了）', () => {
  test('初期状態：ステージ 1、得点 100（分数 100/1）、履歴なし、失敗 0（Q-04 改定）', () => {
    assert.deepEqual(createRun(), { stage: 1, num: 100n, den: 1n, stages: [], misses: 0, finished: false });
    assert.equal(scoreOf(createRun()), 100n);
  });
  test('成功：得点に 1/p を掛け、N を履歴に追加して次へ', () => {
    const r1 = settleStage(createRun(), { n: 4, dropPos: 0, target: 0, hole: 0 });
    assert.equal(r1.cleared, true);
    assert.deepEqual(r1.multiplier, { num: 128n, den: 63n, capped: false });
    assert.deepEqual(r1.run, { stage: 2, num: 12800n, den: 63n, stages: [4], misses: 0, finished: false });
    assert.equal(scoreOf(r1.run), 203n); // 100 × 128/63 = 203.17… の小数点以下を切り捨て
    const r2 = settleStage(r1.run, { n: 5, dropPos: 2, target: 2, hole: 2 });
    assert.equal(r2.run.num, 6553600n); // 12800/63 × 512/127 = 6553600/8001
    assert.equal(r2.run.den, 8001n);
    assert.equal(scoreOf(r2.run), 819n);
    assert.deepEqual(r2.run.stages, [4, 5]);
  });
  test('分数は約分して持つ：上限 ×1000 を 30 回 → ちょうど 100 × 10^90', () => {
    let run = createRun();
    for (let i = 0; i < 30; i++) run = settleStage(run, { n: 30, dropPos: 0, target: 29, hole: 29 }).run;
    assert.equal(run.den, 1n);
    assert.equal(scoreOf(run), 10n ** 92n);
    assert.equal(run.stages.length, 30);
  });
  test('失敗：得点は変えず、失敗回数を 1 増やして次のステージへ', () => {
    const won = settleStage(createRun(), { n: 4, dropPos: 0, target: 0, hole: 0 }).run;
    const r = settleStage(won, { n: 5, dropPos: 2, target: 2, hole: 3 });
    assert.equal(r.cleared, false);
    assert.equal(r.multiplier, null);
    assert.deepEqual(r.run, { stage: 3, num: 12800n, den: 63n, stages: [4], misses: 1, finished: false });
  });
  test('3 回目の失敗で確定する', () => {
    let run = createRun();
    const miss = { n: 6, dropPos: 0, target: 5, hole: 0 };
    run = settleStage(run, miss).run; assert.equal(run.finished, false);
    run = settleStage(run, { n: 4, dropPos: 0, target: 0, hole: 0 }).run; // 途中の成功で失敗回数は戻らない
    run = settleStage(run, miss).run; assert.equal(run.misses, 2); assert.equal(run.finished, false);
    run = settleStage(run, miss).run;
    assert.equal(run.misses, 3);
    assert.equal(run.finished, true);
    assert.equal(scoreOf(run), 203n);
    assert.deepEqual(run.stages, [4]);
  });
  test('1 つもクリアせずに 3 回失敗したら 得点 100・履歴なし（Q-04 改定）', () => {
    let run = createRun();
    for (let i = 0; i < 3; i++) run = settleStage(run, { n: 30, dropPos: 0, target: 29, hole: 0 }).run;
    assert.equal(run.finished, true);
    assert.equal(scoreOf(run), 100n);
    assert.deepEqual(run.stages, []);
  });
  test('scoreIfCleared：今の位置で入ったときの得点（落とす前の表示用、状態は変えない）', () => {
    const run = createRun();
    assert.equal(scoreIfCleared(run, { n: 4, dropPos: 0, target: 0 }), 203n);
    assert.deepEqual(run, createRun());
    const r1 = settleStage(run, { n: 4, dropPos: 0, target: 0, hole: 0 }).run;
    assert.equal(scoreIfCleared(r1, { n: 5, dropPos: 2, target: 2 }), 819n);
    // 実際に入ったときの得点と一致する
    assert.equal(scoreIfCleared(r1, { n: 5, dropPos: 2, target: 2 }), scoreOf(settleStage(r1, { n: 5, dropPos: 2, target: 2, hole: 2 }).run));
    assert.equal(scoreIfCleared(createRun(), { n: 30, dropPos: 0, target: 29 }), 100000n); // 上限 ×1000
    assert.throws(() => scoreIfCleared(createRun(), { n: 3, dropPos: 0, target: 0 }), RangeError);
  });
  test('確定した後は進められない・元の状態は変えない・入力が範囲外なら例外', () => {
    let run = createRun();
    for (let i = 0; i < 3; i++) run = settleStage(run, { n: 5, dropPos: 0, target: 1, hole: 0 }).run;
    assert.throws(() => settleStage(run, { n: 5, dropPos: 1, target: 1, hole: 1 }));
    const fresh = createRun();
    const next = settleStage(fresh, { n: 4, dropPos: 0, target: 0, hole: 0 }).run;
    assert.deepEqual(fresh, createRun());
    assert.notEqual(fresh.stages, next.stages);
    assert.throws(() => settleStage(createRun(), { n: 3, dropPos: 0, target: 0, hole: 0 }), RangeError);
    assert.throws(() => settleStage(createRun(), { n: 5, dropPos: 5, target: 0, hole: 0 }));
  });
});

// =====================================================================
describe('F-03 表示（Q-05）', () => {
  test('12 桁までは 3 桁ごとの桁区切り', () => {
    assert.equal(formatScore(1n), '1');
    assert.equal(formatScore(280n), '280');
    assert.equal(formatScore(1000n), '1,000');
    assert.equal(formatScore(204800n), '204,800');
    assert.equal(formatScore(999999999999n), '999,999,999,999');
  });
  test('13 桁以上は有効数字 3 桁の指数と桁数', () => {
    assert.equal(formatScore(1000000000000n), '1.00×10^12（13桁）');
    assert.equal(formatScore(590490000000000n), '5.90×10^14（15桁）');
    assert.equal(formatScore(1234567890123456n), '1.23×10^15（16桁）');
    assert.equal(formatScore(1235000000000n), '1.24×10^12（13桁）'); // 四捨五入（5 は切り上げ）
    assert.equal(formatScore(1234999999999n), '1.23×10^12（13桁）');
  });
  test('繰り上がりで 10.0 になったら指数を 1 増やす（桁数は元の値のまま）', () => {
    assert.equal(formatScore(9995000000000n), '1.00×10^13（13桁）');
    assert.equal(formatScore(9994999999999n), '9.99×10^12（13桁）');
  });
  test('全桁表示', () => {
    assert.equal(formatScoreFull(1n), '1');
    assert.equal(formatScoreFull(590490000000000n), '590,490,000,000,000');
  });
  test('scoreLog10', () => {
    assert.equal(scoreLog10(1n), 0);
    assert.ok(Math.abs(scoreLog10(280n) - 2.4471580313422194) < 1e-12);
    assert.ok(Math.abs(scoreLog10(590490000000000n) - Math.log10(590490000000000)) < 1e-12);
    assert.ok(Math.abs(scoreLog10(30n ** 30n) - 30 * Math.log10(30)) < 1e-9);
    assert.ok(Math.abs(scoreLog10(30n ** 200n) - 200 * Math.log10(30)) < 1e-9);
  });
  test('toRecord：送信用の 1 件（名前は前後の空白を除く、得点は切り捨てた整数）', () => {
    let run = createRun();
    run = settleStage(run, { n: 4, dropPos: 0, target: 0, hole: 0 }).run;
    run = settleStage(run, { n: 5, dropPos: 2, target: 2, hole: 2 }).run;
    run = settleStage(run, { n: 5, dropPos: 0, target: 4, hole: 4 }).run; // 6553600/8001 × 256/3 = 69896.3… → 69896
    const rec = toRecord('  テスト太郎 ', run);
    assert.deepEqual(Object.keys(rec).sort(), ['name', 'score', 'score_log10', 'stages']);
    assert.equal(rec.name, 'テスト太郎');
    assert.equal(rec.score, '69896');
    assert.ok(Math.abs(rec.score_log10 - Math.log10(69896)) < 1e-12);
    assert.deepEqual(rec.stages, [4, 5, 5]);
    assert.notEqual(rec.stages, run.stages);
  });
  test('toRecord：クリア数 0 なら score "100"、score_log10 2、stages []（Q-04 改定）', () => {
    assert.deepEqual(toRecord('テスト花子', createRun()), { name: 'テスト花子', score: '100', score_log10: 2, stages: [] });
  });
});
