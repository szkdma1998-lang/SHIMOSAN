# 設計書（docs/construction/design.md）

- 対象：ゲーム「N分の1」
- 前提：requirements.md（US-01〜US-13、NF-01〜NF-13、Q-01〜Q-05 の決定）、D1（離散二項モデル）、D2（Supabase、SDK なし）
- 状態：1.1 (d) の成果物。実装は 2.1 で行う

## 1. 構成

### 1.1 フォルダ構成（確定）

開始プロンプトの構成に `src/app.js` を加えた（2026-12-14 にユーザーが承認）。

```
index.html            画面（S-01〜S-04 を 1 ページで切り替え）。HTML と CSS だけ
src/app.js            画面の切り替え、名前の保存、各モジュールの組み立て（F-05）
src/game.js           純粋なゲームロジック（F-01 抽選、F-02 落下、F-03 得点）。DOM に依存しない
src/board.js          盤面の描画とアニメーション（Canvas）（F-06）
src/ranking.js        ランキングの送受信と未送信キュー（F-04）。モックと本番を差し替えられる
src/config.js         DB の接続先と公開キー（公開してよいものだけ）
tests/*.test.mjs      node --test で実行するテスト
docs/                 要件・設計・決定記録・レビュー・受入テスト
scripts/export_scores.mjs  ランキングを JSON に書き出すバックアップ用スクリプト（F-07）
data/backup/          バックアップ JSON（Git にコミットして記録を残す）
progress.md           進捗記録
README.md             起動・公開・バックアップ手順
```

### 1.2 モジュールの依存関係

```
index.html ─ <script type="module" src="src/app.js">
src/app.js ─┬─ src/game.js     （純粋関数。DOM なし）
            ├─ src/board.js    （Canvas。game.js の結果を受け取って描くだけ）
            ├─ src/ranking.js  （fetch と storage を注入。DOM なし）
            └─ src/config.js
```

- `game.js` と `ranking.js` は DOM に触れないので、Node.js の `node --test` でそのままテストできる。
- ES Modules を `<script type="module">` で読み込む。ビルド工程はない（NF-12）。

## 2. 乱数の注入

- 乱数は `rng` という関数で受け渡す。型は `() => number` で、0 以上 1 未満の数を返す。
- 本番：`src/game.js` の `createCryptoRng()` を使う。`crypto.getRandomValues` で 32 ビットの整数を作り、2^32 で割る。
- テスト：`src/game.js` の `createSeededRng(seed)` を使う。mulberry32 法による、シードで決まる疑似乱数。同じシードなら同じ列を返す（NF-10、第6章）。
- 乱数を使う関数（F-01、F-02）は、すべて `rng` を引数で受け取る。`Math.random` は使わない。
- 整数の抽選は `Math.floor(rng() * n)` で行う。n ≤ 30 なので、偏りは無視できる。

## 3. 機能（F-xx）の入出力

### F-01 抽選（src/game.js）

| 関数 | 入力 | 出力 | 説明 |
|---|---|---|---|
| `rowsFor(n)` | n：4〜30 の整数 | 整数 K | ピン段数。K ＝ 2N（Q-02 改定 2026-12-14） |
| `drawTarget(n, rng)` | n、rng | 整数 0〜n−1 | 当たり穴を一様に選ぶ（US-03） |
| `assertN(n)` | n | なし（範囲外なら RangeError） | 4〜30 の整数かを確かめる（N_MIN ＝ 4、2026-12-14 改定） |

### F-02 落下（src/game.js）

| 関数 | 入力 | 出力 | 説明 |
|---|---|---|---|
| `dropBall({ n, dropPos, rng })` | n、落下位置 0〜n−1、rng | `{ path, positions, hole }` | 経路を抽選し、着地する穴を決める（D1） |
| `reflect(x, n)` | 整数 x、n | 整数 0〜n−1 | 壁での鏡映。x < 0 なら −x−1、x > n−1 なら 2n−1−x を、範囲内に入るまで繰り返す（Q-03） |
| `landingDistribution(n, dropPos)` | n、落下位置 | BigInt の配列（長さ n） | 各穴に入る場合の数。合計は 2^K。確率は各値 ÷ 2^K。テストと確率表に使う |

- `path`：長さ K の配列。各要素は 0（左）か 1（右）。i 段目で `rng() < 0.5` なら 0、そうでなければ 1。
- `positions`：長さ K+1 の配列。段ごとの玉の横位置（穴の番号を単位とする小数）。positions[0] ＝ dropPos。1 段ごとに ±0.5 動く。左の壁 −0.5 より外、または右の壁 n−0.5 より外に出たら、その壁で折り返す（−0.5 より小さい値 p は −1−p、n−0.5 より大きい値 p は 2n−1−p にする）。壁にちょうど触れた位置（−0.5 や n−0.5）はそのまま残す。
- `hole`：着地する穴。`positions[K]`（1 段ずつ壁で折り返した最終位置）とする。
- 注意：1 本の経路で比べると、`positions[K]` と閉じた式 `reflect(dropPos + B − K/2, n)`（B は path の 1 の個数）は**一致しないことがある**（例：n=4、d=0、経路が左左左左のとき、前者は 0、後者は 1）。ただし、すべての経路について数えた**確率分布は一致する**（鏡像の原理。1.1 (d) で n=2〜12 の全経路を数えて確かめた）。
- そのため `landingDistribution` は、1 段ずつの折り返しを状態遷移として BigInt で数える方法（動的計画法）で求める。2.1 のテストで、n=2〜30 のすべての n と d について、閉じた式による分布と一致することを確かめる。
- `board.js` は `positions` を補間して再生するだけで、判定はしない。

### F-03 得点（src/game.js）

得点は BigInt で計算する（NF-09）。**2026-12-14 改定**：成功の倍率を ×N から ×1/p（上限 ×1000）に変え、失敗 3 回で終了にした。得点は分数 num/den で正確に持ち、表示と送信は切り捨てた整数にする。

| 関数・定数 | 入力 | 出力 | 説明 |
|---|---|---|---|
| `MAX_MISSES`、`MULTIPLIER_CAP` | — | 3、1000n | 失敗できる回数と倍率の上限 |
| `successChance(n, dropPos, target)` | n、落下位置、当たり穴 | `{ count, total }`（BigInt） | 入る確率 p ＝ count ／ total。count は `landingDistribution(n, dropPos)[target]`、total ＝ 2^K |
| `stageMultiplier(n, dropPos, target)` | 同上 | `{ num, den, capped }` | 倍率 1/p ＝ total／count を既約分数で返す。total ≥ 1000 × count なら `{ 1000n, 1n, capped: true }` |
| `formatMultiplier({ num, den })` | 分数 | 文字列 | 四捨五入した値が 10 未満なら小数 2 桁（×2.03）、100 未満なら 1 桁（×85.3）、それ以上は整数（×1000） |
| `formatChance({ count, total })` | 分数 | 文字列 | 1% 以上は小数 1 桁（49.2%）、0.01% 以上は 2 桁（0.50%）、0.01% 未満（丸める前の値で判定）は「0.01%未満」 |
| `INITIAL_SCORE`、`scoreIfCleared(run, { n, dropPos, target })` | — ／ 状態と位置 | 100n ／ BigInt | 初期得点（2026-12-14 改定、最低でも 3 桁）／落とす前の表示用に、今の位置で入ったときの得点（切り捨て）。状態は変えない |
| `createRun()` | なし | `{ stage: 1, num: 100n, den: 1n, stages: [], misses: 0, finished: false }` | 1 回分のプレイの状態。得点の初期値は 1（Q-04） |
| `scoreOf(run)` | 状態 | BigInt | num ÷ den の切り捨て（1 以上） |
| `settleStage(run, { n, dropPos, target, hole })` | 状態、ステージの結果 | `{ cleared, multiplier, run }` | 成功（hole ＝ target）：得点 × 1/p（約分）、stages に n を追加。失敗：得点はそのまま、misses ＋ 1。どちらも stage ＋ 1。misses が 3 になったら finished。確定後に呼ぶと例外。元の状態は変えない |
| `scoreLog10(score)` | BigInt（1 以上） | number | 10 進の桁数 L と先頭 15 桁 m から log10(m) ＋ (L − 15) で求める（L ≤ 15 なら log10(Number(score))）。score ＝ 1n なら 0 |
| `formatScore(score)` | BigInt | 文字列 | 12 桁までは 3 桁ごとに「,」を入れる。13 桁以上は有効数字 3 桁（四捨五入。繰り上がって 10.0 になったら指数を 1 増やす）で「5.90×10^14（15桁）」の形にする（Q-05） |
| `formatScoreFull(score)` | BigInt | 文字列 | 全桁を 3 桁ごとの「,」で区切る。S-03 で折り返して表示する |
| `toRecord(name, run)` | 名前、状態 | `{ name, score, score_log10, stages }` | 送信用の 1 件。score は `scoreOf(run).toString()`。stages は成功したステージの N（記録の形は変えない、2026-12-14 ユーザー決定） |

例（初期得点 100）：N=4・当たり 0・落下 0（p ＝ 126/256）で成功すると ×2.03、得点 203。続けて N=5・当たり 2・落下 2（p ＝ 254/1024）で成功すると得点は 6553600/8001 ≈ 819.09 で、表示は「819」。上限 ×1000 を 30 回成功すると得点はちょうど 10^92（93 桁）。

### F-04 ランキング送受信（src/ranking.js）

#### 共通の型

```
Record     = { name: string, score: string, score_log10: number, stages: number[] }
RankingRow = Record & { id: number, created_at: string }  // created_at は ISO 8601（UTC）
```

#### 関数

| 関数 | 入力 | 出力 | 説明 |
|---|---|---|---|
| `validateRecord(rec)` | Record | `{ ok: true }` または `{ ok: false, reason }` | NF-08 のチェック。name は前後の空白を除いて 1〜12 文字（`[...name].length` で数える）。score は `/^[1-9][0-9]*$/` に合い、200 桁以下。stages は 4〜30 の整数の配列で、長さ 200 以下。score_log10 は 0 以上の有限の数 |
| `createSupabaseRanking({ url, key, fetchFn, timeoutMs = 10000 })` | 接続先、公開キー、fetch | RankingClient | 本番用 |
| `createMockRanking({ storage, failMode })` | Storage 互換のオブジェクト、失敗の再現用の設定 | RankingClient | 開発・テスト用。データは storage に保存する |
| `createPendingQueue({ storage, key })` | Storage 互換のオブジェクト | `{ list, add, remove }` | 未送信キュー（US-09） |
| `submitWithQueue(client, queue, rec)` | RankingClient、キュー、Record | `Promise<'sent' \| 'queued'>` | 送信を試し、失敗したらキューに残す |
| `flushPending(client, queue)` | RankingClient、キュー | `Promise<{ sent, failed }>` | キューの記録を古い順に再送する。成功したものだけキューから消す |
| `sortRows(rows)` | RankingRow[] | RankingRow[] | `BigInt(score)` の降順、同点なら created_at の昇順に並べ直す |

RankingClient は次の 2 つのメソッドを持つ。

| メソッド | 出力 | 説明 |
|---|---|---|
| `submit(rec)` | `Promise<void>`（失敗なら reject） | 先に `validateRecord` を通し、不正なら送らずに reject する |
| `fetchTop(limit = 50)` | `Promise<RankingRow[]>` | 上位 limit 件を返す |

#### 本番（Supabase）の HTTP

| 操作 | リクエスト |
|---|---|
| 送信 | `POST {url}/rest/v1/scores`、ヘッダー `apikey: {key}`、`Content-Type: application/json`、`Prefer: return=minimal`、本文は Record 1 件の JSON |
| 取得 | `GET {url}/rest/v1/scores?select=id,name,score,score_log10,stages,created_at&order=score_log10.desc,created_at.asc&limit=50`、ヘッダー `apikey: {key}` |

- 10 秒で応答がなければ AbortController で中断し、失敗として扱う（NF-05）。
- HTTP 2xx 以外はすべて失敗として扱う。
- 取得した行は `sortRows` で並べ直す。score_log10 は倍精度の小数なので、非常に大きな得点どうしで差が出ないことがある。そのため、最終的な順位は BigInt で決める。

#### 未送信キュー

- localStorage のキー `nbun1.pending` に、`{ record, queuedAt }` の配列を JSON で保存する。
- 再送するタイミングは 3 つ。S-03 の「再送」ボタン、アプリの起動時、S-04 を開いたとき（US-09）。
- **既知の制約（ユーザー決定）**：データ仕様は変えないことにした（2026-12-14）。そのため、送信は DB に届いたのに応答だけが失われた場合、再送すると同じ記録が 2 件入ることがある。この制約は要件 US-09 の受入条件 (4) に明記した（2026-12-14 ユーザー決定）。

#### モックと本番の切り替え

- `src/config.js` に次の値を置く。

```js
export const config = {
  rankingMode: 'mock',            // 'mock' または 'supabase'
  supabaseUrl: '',                // 例：https://<PROJECT_REF>.supabase.co
  supabasePublishableKey: '',     // 公開キー（sb_publishable_... または旧 anon キー）だけ
};
```

- `src/app.js` は `rankingMode` を見て、`createMockRanking` か `createSupabaseRanking` のどちらかを作る。
- URL に `?ranking=mock` を付けると、設定にかかわらずモックを使う（ローカル確認用）。
- `supabaseUrl` か `supabasePublishableKey` が空なら、`supabase` を指定していてもモックに切り替え、画面に「ランキングはテストモードです」と表示する。
- 管理用キー（secret key、service_role）は config.js にも、どのファイルにも書かない（NF-06）。

### F-05 画面制御・名前の保存（src/app.js）

- 4 つの画面を `<section data-screen="S-01">` のように置き、1 つだけを表示する。
- 名前は localStorage の `nbun1.name` に保存する（US-01）。
- 状態遷移

| 今の画面 | きっかけ | 次の画面 |
|---|---|---|
| S-01 | 「はじめる」（名前が有効なとき） | S-02（ステージ 1） |
| S-01 | 「ランキング」 | S-04 |
| S-02 | 落下が終わって成功 | S-02（次のステージ。新しい当たり穴を抽選） |
| S-02 | 落下が終わって失敗 | S-03（自動送信を開始） |
| S-03 | 「もう一度」 | S-02（ステージ 1、積 1） |
| S-03 | 「ランキング」 | S-04 |
| S-04 | 「タイトルへ」 | S-01 |

- S-02 での操作
  - N を変えると、`drawTarget` で当たり穴を引き直し、落下位置を盤面の中央（`Math.floor((n−1)/2)`）に戻す。
  - 「落とす」を押したら、落下が終わるまで N、落下位置、「落とす」を無効にする（US-02、US-05）。

### F-06 盤面の描画（src/board.js）

- `<canvas>` の横幅は画面幅に合わせ、`devicePixelRatio` を考慮して鮮明に描く。
- 穴の幅 w ＝ 盤面の幅 ÷ N。穴 i の中央の x 座標は (i ＋ 0.5) × w。
- ピンの配置（D1 の経路と必ず一致させる）
  - 段 r（1〜K）の直前の玉の位置は、落下位置 d から r−1 回だけ半穴ずつずれた位置にある。
  - **奇数段のピンは穴の中央（0, 1, …, N−1）、偶数段のピンは穴の境目（0.5, 1.5, …, N−1.5）**に置く。
  - これにより、落下位置の真下には必ず 1 段目のピンがあり、玉はどの段でも必ずピンに当たる（まっすぐすり抜けない）。
  - 両端の −0.5 と N−0.5 は壁でピンを置かない。玉が壁際（−0.5 または N−0.5）にあるときは、壁が玉を内側へ返す（F-02 の 1 段ずつの反射と同じ）。
  - 1.1 (d) で、モックの描画について N=2〜30・全落下位置・全経路の 91,545 通りの位置を調べ、どの段でも玉の真下にピンか壁があることを確かめた。
- 段の間隔 gap ＝ clamp(300 ÷ K, 5.5, 30)（px、盤面の幅 340 のとき）。ピン部分の高さは N によらず約 120〜330px、盤面全体は約 460px 以内に収まる。ピンの半径は段の間隔の 0.3 倍以下、玉の半径は最小 3.4px にする（K=60 でもピンと玉が重ならないように）。
- 見た目（6.1 の「ステージ」）
  - 盤面はライト／ダークどちらでも暗いステージにし、左上からの光で陰影を付ける。
  - ピン：球面のグラデーション（左上が明るい金属）と、右下へのぼかした落ち影。
  - 玉：光沢のある青い球（放射グラデーション、白い映り込み、下側の反射光）と、盤面への落ち影。
  - 穴：上側に影を入れたへこみ。仕切りと左右の壁は金属のレール。
  - 当たり穴：金色のグラデーションと外側の光。光はゆっくり明滅させる（`prefers-reduced-motion` なら止める）。
  - 落とす位置：玉の上の ▼ と、1 段目のピンのまわりの淡い光。
  - Canvas では、`createRadialGradient`、`shadowBlur` などで同じ表現をする。N=30 ではピンが 885 個になるので、ピンと影は事前に 1 枚の画像（オフスクリーン Canvas）に描いておき、毎フレームは玉だけを描き直す。
- アニメーション
  - 1 段あたりの時間 ＝ clamp(2600 ms ÷ K, 35 ms, 300 ms)。落下全体はおよそ 1.2〜2.7 秒に収まる（NF-03）。
  - 区間の始まりで、玉が乗っているピン（段 r、位置 positions[r−1]）を一瞬大きくして光らせる。
  - 段と段の間は、横は等速、縦は加速（t²）に小さな跳ね（ピンで弾かれた分）を足して補間する。最後の段から穴の底までは 1.6 倍の時間をかける。
  - `prefers-reduced-motion` が有効なら、1 段あたり 12 ms にする。
- 当たり穴は色に加えて、穴の下に「当たり」と文字で表示する（NF-04）。
- 選んだ落下位置は、盤面の上に ▼ の印で表示する。

### F-07 バックアップ（scripts/export_scores.mjs）

- 公開キーで `GET /rest/v1/scores` を呼び、全件を `data/backup/scores-YYYYMMDD.json` に書き出す（US-12）。
- 詳細はステップ 2.3 で設計する。

## 4. 成功確率表

モデル：D1、Q-02 改定（K ＝ 2N）、Q-03（反射）。値は `landingDistribution` と同じ方法で、BigInt を使って厳密に計算した。2.1 で、テストにより同じ値を再計算する。

### N=4（K=8、分母 2^8 ＝ 256）

行が落下位置 d、列が玉の入る穴 x。当たり穴が x のとき、その列の値が成功確率になる。

| d ＼ x | 0 | 1 | 2 | 3 |
|---|---|---|---|---|
| 0 | 126/256（0.4922） | 84/256（0.3281） | 36/256（0.1406） | 10/256（0.0391） |
| 1 | 84/256（0.3281） | 78/256（0.3047） | 58/256（0.2266） | 36/256（0.1406） |
| 2 | 36/256（0.1406） | 58/256（0.2266） | 78/256（0.3047） | 84/256（0.3281） |
| 3 | 10/256（0.0391） | 36/256（0.1406） | 84/256（0.3281） | 126/256（0.4922） |

当たり穴が 0・3 なら真上、1・2 なら近いほうの壁際（0・3）から落とすのが最善。当たり穴を一様に選んだときの平均成功率は 0.4102。

### N=5（K=10、分母 2^10 ＝ 1,024）

| d ＼ x | 0 | 1 | 2 | 3 | 4 |
|---|---|---|---|---|---|
| 0 | 462/1024（0.4512） | 330/1024（0.3223） | 165/1024（0.1611） | 55/1024（0.0537） | 12/1024（0.0117） |
| 1 | 330/1024（0.3223） | 297/1024（0.2900） | 220/1024（0.2148） | 122/1024（0.1191） | 55/1024（0.0537） |
| 2 | 165/1024（0.1611） | 220/1024（0.2148） | 254/1024（0.2480） | 220/1024（0.2148） | 165/1024（0.1611） |
| 3 | 55/1024（0.0537） | 122/1024（0.1191） | 220/1024（0.2148） | 297/1024（0.2900） | 330/1024（0.3223） |
| 4 | 12/1024（0.0117） | 55/1024（0.0537） | 165/1024（0.1611） | 330/1024（0.3223） | 462/1024（0.4512） |

N=5 では、当たり穴が 1 と 3 のときは真上より壁際（0 と 4）から落とすほうが有利になる（330/1024 対 297/1024）。それ以外は真上が最善。当たり穴を一様に選んだときの平均成功率は 0.3590。

### N=30（K=60、分母 2^60 ＝ 1,152,921,504,606,846,976）

30×30 の表は大きすぎるので、当たり穴 t ごとに「真上（d＝t）から落としたとき」と「最善の落下位置から落としたとき」の成功確率を示す。左右対称なので、t と 29−t は同じ値になる。

| 当たり穴 t | 真上からの成功確率（分子／2^60） | 最善の d | 最善の成功確率（分子／2^60） |
|---|---|---|---|
| 0、29 | 0.2018（232,714,176,627,630,544） | 0、29 | 0.2018（232,714,176,627,630,544） |
| 1、28 | 0.1789（206,269,383,829,036,164） | 0、29 | 0.1892（218,169,540,588,403,635） |
| 2、27 | 0.1476（170,180,019,539,189,716） | 0、29 | 0.1663（191,724,747,789,809,255） |
| 3、26 | 0.1229（141,649,913,985,730,024） | 0、29 | 0.1369（157,890,968,768,078,210） |
| 4、25 | 0.1095（126,249,047,290,205,224） | 3、26 | 0.1115（128,603,875,212,242,220） |
| 5、24 | 0.1044（120,309,383,762,815,324） | 5、24 | 0.1044（120,309,383,762,815,324） |
| 6、23 | 0.1029（118,651,803,243,543,724） | 6、23 | 0.1029（118,651,803,243,543,724） |
| 7、22 | 0.1026（118,317,775,654,054,144） | 7、22 | 0.1026（118,317,775,654,054,144） |
| 8、21 | 0.1026（118,269,748,428,289,024） | 8、21 | 0.1026（118,269,748,428,289,024） |
| 9、20 | 0.1026（118,264,924,264,986,724） | 9、20 | 0.1026（118,264,924,264,986,724） |
| 10、19 | 0.1026（118,264,596,348,004,084） | 10、19 | 0.1026（118,264,596,348,004,084） |
| 11、18 | 0.1026（118,264,581,951,068,344） | 11、18 | 0.1026（118,264,581,951,068,344） |
| 12、17 | 0.1026（118,264,581,570,322,936） | 12、17 | 0.1026（118,264,581,570,322,936） |
| 13、16 | 0.1026（118,264,581,564,895,644） | 13、16 | 0.1026（118,264,581,564,895,644） |
| 14、15 | 0.1026（118,264,581,564,861,484） | 14、15 | 0.1026（118,264,581,564,861,484） |

- 当たり穴を一様に選んだときの平均成功率は、真上から落とすと 0.1192、最善の位置から落とすと 0.1223。
- 段数が多いので、中央付近でも壁で折り返した分が加わり、C(60,30) ＝ 118,264,581,564,861,424 よりわずかに大きくなる。
- 当たり穴が端から 4 つ目までにあるとき（t ＝ 1〜3、26〜28）だけ、真上より壁際から落とすほうが有利になる。

## 5. DB の設計（Supabase）

**ここに書いた SQL はまだ実行しない。** 2.1 で `docs/setup/db_setup.md` に手順としてまとめ、ユーザーが Supabase の SQL Editor で実行する（第5章）。

### 5.1 テーブル定義

```sql
create table public.scores (
  id          bigint generated always as identity primary key,
  name        text             not null,
  score       text             not null,
  score_log10 double precision not null,
  stages      smallint[]       not null default '{}',
  created_at  timestamptz      not null default now(),

  constraint name_length   check (char_length(name) between 1 and 12),
  constraint name_trimmed  check (name = btrim(name)),
  constraint score_digits  check (score ~ '^[1-9][0-9]{0,199}$'),
  constraint log10_range   check (score_log10 >= 0 and score_log10 < 1000),
  constraint stages_range  check (
    cardinality(stages) <= 200
    and 4 <= all(stages) and 30 >= all(stages)
  )
);

create index scores_rank_idx on public.scores (score_log10 desc, created_at asc);
```

- `id` は `generated always` なので、クライアントから値を指定できない。
- `created_at` は DB が UTC で付ける（NF-13）。クライアントからは指定できない（5.2 の列単位の権限）。
- 空の stages（`'{}'`）は、`all(...)` の条件が真になるので許可される（Q-04 改定：得点 100、クリア数 0）。
- 不正対策（score と stages の積が合っているかの検証など）は行わない（ユーザー決定）。

### 5.2 権限（追加と読み取りだけ）

```sql
-- 1. 行単位のセキュリティを有効にする（ポリシーのない操作は拒否される）
alter table public.scores enable row level security;

-- 2. 既定の権限を取り消してから、必要な権限だけを与える
revoke all on table public.scores from anon, authenticated;
grant select on table public.scores to anon;
grant insert (name, score, score_log10, stages) on table public.scores to anon;

-- 3. 読み取りと追加のポリシーだけを作る（update と delete のポリシーは作らない）
create policy "scores_select_anon" on public.scores
  for select to anon using (true);

create policy "scores_insert_anon" on public.scores
  for insert to anon with check (true);
```

| 操作 | 権限（GRANT） | ポリシー（RLS） | 結果 |
|---|---|---|---|
| 読み取り（select） | あり | あり | 許可 |
| 追加（insert） | name、score、score_log10、stages の 4 列だけ | あり | 許可。id と created_at は指定できない |
| 更新（update） | なし | なし | **拒否** |
| 削除（delete） | なし | なし | **拒否** |

- 更新と削除は、権限とポリシーの両方で拒否する（NF-07）。どちらか一方の設定を誤っても、もう一方で防げる。
- `authenticated` ロールには何も与えない（ログイン機能は作らない）。
- 2.1 で、公開キーを使って update と delete のリクエストを送り、拒否されることを確かめる手順を db_setup.md に書く。
- **未確認**：`generated always as identity` の列がある表に `anon` が insert するとき、シーケンスの権限を別に与える必要があるか。2.1 で実際の DB で確かめる。

## 6. 画面（S-xx）

モックは `docs/inception/mock/index.html`（v2。ダミーデータ、幅 375px、ライト／ダーク対応）。最初の版は `docs/inception/mock/v1.html` に残してある。S-02 の盤面には、見た目を確かめるための「デモ再生」（モック専用）がある。

| ID | 主な要素 | 状態の文字表示（NF-04） |
|---|---|---|
| S-01 | タイトル、名前入力（1〜12 文字、残りの文字数の表示）、「はじめる」、「ランキング」 | 「名前を入力してください」「12文字以内にしてください」 |
| S-02 | ステージ番号、のこり回数（●○ と「2 回」の文字）、得点、入る確率と成功時の倍率（盤面の下と一覧の両方）、N の選択（−／＋ボタンとスライダー、4〜30）、盤面（Canvas）、落下位置の選択（◀／▶ボタンと盤面のタップ）、当たり穴の表示、「落とす」 | 「当たり」「落下中…」「成功！ ×N」「失敗…」 |
| S-03 | 最終得点（Q-05 の表示と全桁）、クリア数、N の履歴、送信状態、「再送」、「もう一度」、「ランキング」 | 「送信中…」「送信済み」「送信失敗（端末に保存しました）」 |
| S-04 | 順位、名前、得点、クリア数、日時（日本時間）、「再読み込み」、「タイトルへ」 | 「読み込み中…」「読み込み失敗」「まだ記録がありません」「ランキングはテストモードです」 |

- タップする部品はすべて 44×44px 以上（NF-02）。
- 外部フォントや画像は使わない。端末のシステムフォントを使う（NF-11）。

### 6.1 デザイン方針（2026-12-14 ユーザー承認）

iOS の純正アプリのような質感を目指す。Apple のロゴや商標は使わず、質感だけを参考にする。

| 項目 | 値 |
|---|---|
| 書体 | `-apple-system, BlinkMacSystemFont, "Hiragino Sans", system-ui, sans-serif`。外部フォントは使わない。数字は `font-variant-numeric: tabular-nums` |
| 文字の大きさ | 大見出し 34px 太字、本文 17px、補足 13〜15px |
| 背景・カード | ライト：背景 `#f2f2f7`、カード `#ffffff`。ダーク：背景 `#000000`、カード `#1c1c1e`。`prefers-color-scheme` で自動的に切り替える |
| 色 | アクセント `#007aff`（ダーク `#0a84ff`）、成功 `#34c759`（`#30d158`）、失敗 `#ff3b30`（`#ff453a`）、待機 `#ff9500`（`#ff9f0a`）、当たり 金色のグラデーション |
| 角丸 | カード 14px、ボタン 14px、盤面 22px、状態表示はピル型 |
| 区切り線 | 0.5px、`rgba(60,60,67,.18)`（ダーク `rgba(84,84,88,.65)`） |
| 部品 | 余白を広くとったカード型のリスト、iOS 風の数値ステッパーと分割ボタン、高さ 50px の塗りつぶしボタン |
| 固定バー | S-02 の「落とす」は画面下に固定し、すりガラス風（`backdrop-filter: blur(20px)`）の背景を付け、セーフエリアにも対応する |
| 状態表示 | 色、アイコン（インライン SVG）、文字の 3 つで示す（NF-04） |
| 動き | 画面の切り替えは 0.32 秒のフェードと移動。ボタンは押したときに 0.98 倍に縮む。`prefers-reduced-motion` なら動きを止める |
| 盤面 | F-06 の「見た目」を参照 |

## 7. 対応表（US ↔ F ↔ S ↔ テスト）

テストファイル名は 2.1 の予定。

| US | 機能（F） | 画面（S） | 主なファイル | テスト（予定） |
|---|---|---|---|---|
| US-01 名前を入力して開始 | F-05、F-04（`validateRecord` の名前チェック） | S-01 | app.js、ranking.js | ranking.test.mjs、受入テスト |
| US-02 N を選ぶ | F-01（`rowsFor`、`assertN`）、F-05、F-06 | S-02 | game.js、app.js、board.js | game.test.mjs、受入テスト |
| US-03 当たり穴を見る | F-01（`drawTarget`）、F-06 | S-02 | game.js、board.js | game.test.mjs、受入テスト |
| US-04 落下位置を選ぶ | F-02（`dropBall` の dropPos）、F-05、F-06 | S-02 | game.js、app.js、board.js | game.test.mjs、受入テスト |
| US-05 落下を見て成否を知る | F-02、F-06 | S-02 | game.js、board.js | game.test.mjs（経路と着地の一致、確率表）、受入テスト |
| US-06 成功で得点 × 1/p | F-03（`successChance`、`stageMultiplier`、`settleStage`、`formatMultiplier`、`formatChance`、`formatScore`） | S-02 | game.js | game.test.mjs |
| US-07 失敗 3 回で結果を見る | F-03（`settleStage`、`scoreOf`、`formatScoreFull`、`createRun`）、F-05 | S-03 | game.js、app.js | game.test.mjs、受入テスト |
| US-08 自動送信 | F-04（`submit`、`toRecord`）、F-03（`scoreLog10`） | S-03 | ranking.js、game.js | ranking.test.mjs |
| US-09 送信失敗時に保持・再送 | F-04（`createPendingQueue`、`submitWithQueue`、`flushPending`） | S-03、S-04 | ranking.js | ranking.test.mjs |
| US-10 ランキングを見る | F-04（`fetchTop`、`sortRows`） | S-04 | ranking.js、app.js | ranking.test.mjs、受入テスト |
| US-11 再挑戦 | F-03（`createRun`）、F-05 | S-03 → S-02 | game.js、app.js | game.test.mjs、受入テスト |
| US-12 バックアップ・復元 | F-07 | なし | scripts/export_scores.mjs | 2.3 で定める |
| US-13 URL で遊べる | 配置（GitHub Pages）、F-05 | 全画面 | index.html | 受入テスト（実機の iPhone Safari） |

NF との対応：NF-01、NF-02 → 6 章とモック。NF-03 → F-06。NF-04 → 6 章。NF-05 → F-04 の送信と未送信キュー。NF-06 → F-04 の切り替えと 5 章。NF-07、NF-08 → 5 章と `validateRecord`。NF-09 → F-03。NF-10 → 2 章。NF-11、NF-12 → 1 章と 6 章。NF-13 → 5.1。
