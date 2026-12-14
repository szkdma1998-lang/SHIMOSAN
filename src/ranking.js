// src/ranking.js — ランキングの送受信と未送信キュー（F-04）
// DOM に依存しない。fetch と storage（localStorage 互換）は引数で受け取る。
// 本番は Supabase の Data REST API を fetch で直接呼ぶ（SDK・CDN なし、D2）。
// 管理用キーは扱わない。使うのは公開キー（publishable key / 旧 anon key）だけ。

const RECORD_KEYS = ['name', 'score', 'score_log10', 'stages'];
const SELECT = 'id,name,score,score_log10,stages,created_at';

// ---------------------------------------------------------------- 入力チェック（NF-08）

/** DB の CHECK 制約（design.md 5.1）と同じ条件でチェックする */
export function validateRecord(rec) {
  const ng = (reason) => ({ ok: false, reason });
  if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return ng('記録がオブジェクトではありません');
  const keys = Object.keys(rec).sort();
  if (keys.join(',') !== [...RECORD_KEYS].sort().join(',')) return ng(`項目は ${RECORD_KEYS.join('、')} の 4 つだけです`);
  const { name, score, score_log10: log10, stages } = rec;
  if (typeof name !== 'string') return ng('名前が文字列ではありません');
  if (name !== name.trim()) return ng('名前の前後に空白があります');
  const len = [...name].length;
  if (len < 1 || len > 12) return ng('名前は 1〜12 文字です');
  if (typeof score !== 'string' || !/^[1-9][0-9]{0,199}$/.test(score)) return ng('得点が 10 進の数字（200 桁以下）ではありません');
  if (typeof log10 !== 'number' || !Number.isFinite(log10) || log10 < 0 || log10 >= 1000) return ng('score_log10 が範囲外です');
  if (!Array.isArray(stages) || stages.length > 200) return ng('stages が配列（200 個以下）ではありません');
  if (!stages.every((n) => Number.isInteger(n) && n >= 4 && n <= 30)) return ng('stages は 4〜30 の整数だけです');
  return { ok: true };
}

function assertValid(rec) {
  const v = validateRecord(rec);
  if (!v.ok) throw new TypeError(`送信できない記録です：${v.reason}`);
}

/** 得点（BigInt）の降順、同点なら created_at の昇順。元の配列は変えない */
export function sortRows(rows) {
  return [...rows].sort((a, b) => {
    const sa = BigInt(a.score), sb = BigInt(b.score);
    if (sa !== sb) return sa > sb ? -1 : 1;
    return String(a.created_at).localeCompare(String(b.created_at));
  });
}

// ---------------------------------------------------------------- モック実装

/**
 * 開発・テスト用。データは storage の nbun1.mockScores に保存する。
 * failMode：'none' | 'submit' | 'fetch' | 'all'（失敗を再現する）
 */
export function createMockRanking({ storage, key = 'nbun1.mockScores', failMode = 'none', now = () => new Date() } = {}) {
  let mode = failMode;
  const load = () => { try { const v = JSON.parse(storage.getItem(key) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = (rows) => storage.setItem(key, JSON.stringify(rows));
  return {
    kind: 'mock',
    setFailMode(m) { mode = m; },
    async submit(rec) {
      assertValid(rec);
      if (mode === 'submit' || mode === 'all') throw new Error('モック：送信失敗を再現しました');
      const rows = load();
      const id = rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;
      rows.push({ id, ...structuredClone(rec), created_at: now().toISOString() });
      save(rows);
    },
    async fetchTop(limit = 50) {
      if (mode === 'fetch' || mode === 'all') throw new Error('モック：読み込み失敗を再現しました');
      return sortRows(load()).slice(0, limit);
    },
  };
}

// ---------------------------------------------------------------- 本番実装（Supabase）

export function createSupabaseRanking({ url, key, fetchFn = globalThis.fetch?.bind(globalThis), timeoutMs = 10000 }) {
  const base = String(url).replace(/\/+$/, '');
  const endpoint = `${base}/rest/v1/scores`;

  async function request(u, init) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchFn(u, { ...init, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    kind: 'supabase',
    timeoutMs,
    async submit(rec) {
      assertValid(rec);
      await request(endpoint, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify(rec),
      });
    },
    async fetchTop(limit = 50) {
      const u = `${endpoint}?select=${SELECT}&order=score_log10.desc,created_at.asc&limit=${limit}`;
      const res = await request(u, { method: 'GET', headers: { apikey: key } });
      const rows = await res.json();
      if (!Array.isArray(rows)) throw new Error('ランキングの応答が配列ではありません');
      return sortRows(rows);
    },
  };
}

// ---------------------------------------------------------------- 未送信キュー（US-09）

export function createPendingQueue({ storage, key = 'nbun1.pending' }) {
  const load = () => { try { const v = JSON.parse(storage.getItem(key) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = (list) => storage.setItem(key, JSON.stringify(list));
  let seq = 0;
  return {
    list: () => load(),
    add(record) {
      const entry = { qid: `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`, record, queuedAt: new Date().toISOString() };
      save([...load(), entry]);
      return entry;
    },
    remove(qid) { save(load().filter((e) => e.qid !== qid)); },
  };
}

/** 送信を試し、失敗したらキューに残す。不正な記録はキューに入れずに reject */
export async function submitWithQueue(client, queue, rec) {
  assertValid(rec);
  try {
    await client.submit(rec);
    return 'sent';
  } catch {
    queue.add(rec);
    return 'queued';
  }
}

/** キューの記録を古い順に再送する。成功したものだけ消す */
export async function flushPending(client, queue) {
  let sent = 0, failed = 0;
  for (const entry of queue.list()) {
    try {
      await client.submit(entry.record);
      queue.remove(entry.qid);
      sent++;
    } catch {
      failed++;
    }
  }
  return { sent, failed };
}
