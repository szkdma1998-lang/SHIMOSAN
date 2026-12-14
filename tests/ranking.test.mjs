// tests/ranking.test.mjs — src/ranking.js のテスト（node --test）
// 期待値は design.md F-04、5 章（DB の制約）、requirements.md US-08〜US-10、NF-05〜NF-08 から書いている。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import {
  validateRecord, createMockRanking, createSupabaseRanking,
  createPendingQueue, submitWithQueue, flushPending, sortRows,
} from '../src/ranking.js';

// ---------- テスト用の部品 ----------
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
};
const rec = (over = {}) => ({ name: 'テスト太郎', score: '280', score_log10: Math.log10(280), stages: [4, 10, 7], ...over });
const okResponse = (status = 201, body = null) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

// =====================================================================
describe('validateRecord（NF-08、DB の CHECK 制約と同じ条件）', () => {
  test('正しい記録', () => {
    assert.deepEqual(validateRecord(rec()), { ok: true });
    assert.deepEqual(validateRecord(rec({ score: '1', score_log10: 0, stages: [] })), { ok: true }); // Q-04
    assert.deepEqual(validateRecord(rec({ name: 'テスト花子あいうえおかき' })), { ok: true });       // 12 文字
    assert.deepEqual(validateRecord(rec({ name: '😀'.repeat(12) })), { ok: true });                 // 絵文字も 1 文字
  });
  const bad = {
    '名前が空': { name: '' },
    '名前が空白だけ': { name: '   ' },
    '名前の前後に空白': { name: ' テスト太郎' },
    '名前が 13 文字': { name: 'テスト花子あいうえおかきく' },
    '名前が文字列でない': { name: 123 },
    'score が 0': { score: '0' },
    'score が先頭 0': { score: '0280' },
    'score に数字以外': { score: '28a' },
    'score が数値型': { score: 280 },
    'score が 201 桁': { score: '1'.repeat(201) },
    'stages に 3（N の下限は 4）': { stages: [3] },
    'stages に 2': { stages: [2] },
    'stages に 31': { stages: [31] },
    'stages に小数': { stages: [2.5] },
    'stages が配列でない': { stages: '4,10' },
    'stages が 201 個': { stages: Array(201).fill(4) },
    'score_log10 が負': { score_log10: -1 },
    'score_log10 が NaN': { score_log10: NaN },
    'score_log10 が Infinity': { score_log10: Infinity },
    'score_log10 が 1000 以上': { score_log10: 1000 },
  };
  for (const [label, over] of Object.entries(bad)) {
    test(`不正：${label}`, () => {
      const r = validateRecord(rec(over));
      assert.equal(r.ok, false); assert.equal(typeof r.reason, 'string');
    });
  }
  test('不正：余計な項目がある（id や created_at はクライアントから送らない）', () => {
    assert.equal(validateRecord({ ...rec(), created_at: '2026-01-01' }).ok, false);
    assert.equal(validateRecord({ ...rec(), id: 1 }).ok, false);
  });
  test('不正：項目が足りない・オブジェクトでない', () => {
    const { stages, ...noStages } = rec();
    assert.equal(validateRecord(noStages).ok, false);
    assert.equal(validateRecord(null).ok, false);
  });
});

// =====================================================================
describe('sortRows（BigInt で順位を決める）', () => {
  test('得点の降順、同点なら古い順', () => {
    const rows = [
      { id: 1, name: 'a', score: '280', created_at: '2026-12-14T00:00:00Z' },
      { id: 2, name: 'b', score: '205891132094649000000000000000000000000000001', created_at: '2026-12-14T00:00:00Z' },
      { id: 3, name: 'c', score: '205891132094649000000000000000000000000000000', created_at: '2026-12-13T00:00:00Z' },
      { id: 4, name: 'd', score: '280', created_at: '2026-12-13T00:00:00Z' },
    ];
    assert.deepEqual(sortRows(rows).map((r) => r.id), [2, 3, 4, 1]);
  });
  test('元の配列を書き換えない', () => {
    const rows = [{ id: 1, score: '1', created_at: 'x' }, { id: 2, score: '2', created_at: 'x' }];
    sortRows(rows);
    assert.deepEqual(rows.map((r) => r.id), [1, 2]);
  });
});

// =====================================================================
describe('モック実装（localStorage）', () => {
  test('送信した記録が fetchTop で返る（id と created_at を付ける）', async () => {
    const storage = memoryStorage();
    const client = createMockRanking({ storage, now: () => new Date('2026-12-14T12:00:00Z') });
    await client.submit(rec());
    const rows = await client.fetchTop();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'テスト太郎');
    assert.equal(rows[0].score, '280');
    assert.deepEqual(rows[0].stages, [4, 10, 7]);
    assert.equal(rows[0].id, 1);
    assert.equal(rows[0].created_at, '2026-12-14T12:00:00.000Z');
  });
  test('データは storage に残り、作り直しても読める', async () => {
    const storage = memoryStorage();
    await createMockRanking({ storage }).submit(rec());
    const rows = await createMockRanking({ storage }).fetchTop();
    assert.equal(rows.length, 1);
  });
  test('上位 limit 件を得点の高い順に返す', async () => {
    const storage = memoryStorage();
    const client = createMockRanking({ storage });
    for (const s of ['1', '280', '204800', '40']) await client.submit(rec({ score: s, score_log10: Math.log10(Number(s)) }));
    const rows = await client.fetchTop(3);
    assert.deepEqual(rows.map((r) => r.score), ['204800', '280', '40']);
  });
  test('不正な記録は送らずに reject し、保存もしない', async () => {
    const storage = memoryStorage();
    const client = createMockRanking({ storage });
    await assert.rejects(client.submit(rec({ name: '' })));
    assert.equal((await client.fetchTop()).length, 0);
  });
  test('失敗モード：送信だけ失敗、取得だけ失敗', async () => {
    const storage = memoryStorage();
    const client = createMockRanking({ storage, failMode: 'submit' });
    await assert.rejects(client.submit(rec()));
    assert.equal((await client.fetchTop()).length, 0);
    client.setFailMode('fetch');
    await client.submit(rec());
    await assert.rejects(client.fetchTop());
    client.setFailMode('none');
    assert.equal((await client.fetchTop()).length, 1);
  });
});

// =====================================================================
describe('未送信キュー（US-09、NF-05）', () => {
  test('追加・一覧・削除が storage に保存される', () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    const a = q.add(rec({ name: 'テスト一郎' }));
    q.add(rec({ name: 'テスト二郎' }));
    assert.deepEqual(createPendingQueue({ storage }).list().map((e) => e.record.name), ['テスト一郎', 'テスト二郎']);
    q.remove(a.qid);
    assert.deepEqual(createPendingQueue({ storage }).list().map((e) => e.record.name), ['テスト二郎']);
  });
  test('壊れた JSON は空として扱う', () => {
    const storage = memoryStorage();
    storage.setItem('nbun1.pending', '{壊れた');
    assert.deepEqual(createPendingQueue({ storage }).list(), []);
  });
  test('submitWithQueue：成功なら sent、キューは空', async () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    const client = createMockRanking({ storage });
    assert.equal(await submitWithQueue(client, q, rec()), 'sent');
    assert.equal(q.list().length, 0);
  });
  test('submitWithQueue：失敗なら queued、キューに残る', async () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    const client = createMockRanking({ storage, failMode: 'submit' });
    assert.equal(await submitWithQueue(client, q, rec()), 'queued');
    assert.equal(q.list().length, 1);
    assert.equal(q.list()[0].record.name, 'テスト太郎');
  });
  test('submitWithQueue：不正な記録はキューに入れずに reject', async () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    await assert.rejects(submitWithQueue(createMockRanking({ storage }), q, rec({ score: '0' })));
    assert.equal(q.list().length, 0);
  });
  test('flushPending：成功したものだけ消す（古い順に送る）', async () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    q.add(rec({ name: 'テスト一郎' })); q.add(rec({ name: 'テスト二郎' }));
    const client = createMockRanking({ storage });
    assert.deepEqual(await flushPending(client, q), { sent: 2, failed: 0 });
    assert.equal(q.list().length, 0);
    assert.deepEqual((await client.fetchTop()).map((r) => r.name).sort(), ['テスト一郎', 'テスト二郎']);
  });
  test('flushPending：失敗したものは残る', async () => {
    const storage = memoryStorage();
    const q = createPendingQueue({ storage });
    q.add(rec({ name: 'テスト一郎' })); q.add(rec({ name: 'テスト二郎' }));
    let calls = 0;
    const flaky = { submit: async () => { calls++; if (calls === 1) throw new Error('down'); }, fetchTop: async () => [] };
    assert.deepEqual(await flushPending(flaky, q), { sent: 1, failed: 1 });
    assert.deepEqual(q.list().map((e) => e.record.name), ['テスト一郎']);
  });
});

// =====================================================================
describe('本番実装（Supabase Data REST API、fetch は注入）', () => {
  const URL = 'https://example-ref.supabase.co';
  const KEY = 'sb_publishable_dummy_for_test';
  test('submit：POST /rest/v1/scores、apikey と Prefer: return=minimal、本文は 4 項目だけ', async () => {
    let captured;
    const client = createSupabaseRanking({ url: URL + '/', key: KEY, fetchFn: async (u, init) => { captured = { u, init }; return okResponse(201); } });
    await client.submit(rec());
    assert.equal(captured.u, `${URL}/rest/v1/scores`);
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.headers.apikey, KEY);
    assert.equal(captured.init.headers['Content-Type'], 'application/json');
    assert.equal(captured.init.headers.Prefer, 'return=minimal');
    assert.deepEqual(JSON.parse(captured.init.body), rec());
    assert.ok(!('Authorization' in captured.init.headers));
  });
  test('submit：2xx 以外・通信エラーは reject', async () => {
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => okResponse(400, { message: 'bad' }) }).submit(rec()));
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => { throw new TypeError('Failed to fetch'); } }).submit(rec()));
  });
  test('submit：不正な記録は通信せずに reject', async () => {
    let called = false;
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => { called = true; return okResponse(); } }).submit(rec({ name: '' })));
    assert.equal(called, false);
  });
  test('submit：10 秒（ここでは 50ms）で応答がなければ中断して reject', async () => {
    const hang = (u, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const t0 = Date.now();
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: hang, timeoutMs: 50 }).submit(rec()));
    assert.ok(Date.now() - t0 < 2000);
  });
  test('既定のタイムアウトは 10 秒', () => {
    assert.equal(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => okResponse() }).timeoutMs, 10000);
  });
  test('fetchTop：並べ替えと件数を URL で指定し、BigInt で並べ直す', async () => {
    let captured;
    const rows = [
      { id: 1, name: 'テスト一郎', score: '205891132094649000000000000000000000000000000', score_log10: 44.31, stages: [], created_at: '2026-12-14T00:00:00Z' },
      { id: 2, name: 'テスト二郎', score: '205891132094649000000000000000000000000000001', score_log10: 44.31, stages: [], created_at: '2026-12-14T01:00:00Z' },
    ];
    const client = createSupabaseRanking({ url: URL, key: KEY, fetchFn: async (u, init) => { captured = { u, init }; return okResponse(200, rows); } });
    const got = await client.fetchTop(50);
    assert.equal(captured.u, `${URL}/rest/v1/scores?select=id,name,score,score_log10,stages,created_at&order=score_log10.desc,created_at.asc&limit=50`);
    assert.equal(captured.init.method, 'GET');
    assert.equal(captured.init.headers.apikey, KEY);
    assert.deepEqual(got.map((r) => r.id), [2, 1]);
  });
  test('fetchTop：2xx 以外・配列でない応答は reject', async () => {
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => okResponse(500, {}) }).fetchTop());
    await assert.rejects(createSupabaseRanking({ url: URL, key: KEY, fetchFn: async () => okResponse(200, { not: 'array' }) }).fetchTop());
  });
});

// =====================================================================
describe('管理用キーを置かない（NF-06）', () => {
  test('src/ と index.html に管理用キーらしい文字列がない', () => {
    const files = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => new URL(`../src/${f}`, import.meta.url));
    const index = new URL('../index.html', import.meta.url);
    if (existsSync(index)) files.push(index);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      assert.ok(!/sb_secret_/.test(text), `${f.pathname} に sb_secret_ がある`);
      assert.ok(!/"role"\s*:\s*"service_role"/.test(text), `${f.pathname} に service_role の JWT 内容がある`);
      assert.ok(!/service_role\s*[:=]\s*['"`]ey/.test(text), `${f.pathname} に service_role キーの代入がある`);
    }
  });
});
