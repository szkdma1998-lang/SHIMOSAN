# DB の準備手順（Supabase）

ランキング用の DB を作る手順です。**この手順はユーザーが実行します**（開始プロンプト 第5章：DB のテーブル作成・権限設定はユーザーが行う）。Claude はアカウント作成・ログイン・DB の操作をしません。

- 対象：Supabase の無料プラン、プロジェクト 1 つ、表 `public.scores` 1 つ
- 所要時間：15〜20 分
- 設計の根拠：`docs/construction/design.md` 5 章、`docs/decisions/D2.md`
- 作成日：2026-12-14

> **画面の名前について（未確認）**：Supabase のダッシュボードは頻繁に変わります。この手順のメニュー名は 2026-12 時点で実際の画面と照らし合わせていません。名前が違うときは、近い名前のメニューを探してください。見つからない場合は、その時点で作業を止めて知らせてください。

---

## Claude に渡すもの・渡さないもの

| 渡す（コードに書く） | **渡さない（どこにも書かない）** |
|---|---|
| Project URL（`https://xxxxxxxx.supabase.co`） | **secret key**（`sb_secret_...`） |
| 公開キー：publishable key（`sb_publishable_...`）。ない場合だけ、旧来の **anon** キー（`eyJ...`、画面に anon / public と表示） | **service_role** キー（旧来の管理用キー） |
| | DB のパスワード |

公開キーはページのソースに載り、誰でも見られる前提のキーです。表の権限を「追加と読み取りだけ」にしているので、公開しても更新や削除はできません（手順 6 で確かめます）。

---

## 手順 1　アカウントとプロジェクトを作る

1. https://supabase.com にアクセスし、アカウントを作ってサインインする。
2. 新しいプロジェクトを作る（「New project」）。
   - Name：`n-bun-no-ichi`（任意）
   - Database Password：自分で決める。**Claude には伝えない。** パスワード管理ソフトなどに保管する。
   - Region：日本から使うので **Northeast Asia (Tokyo)** を推奨。
   - Plan：Free
3. 作成が終わるまで数分待つ。

## 手順 2　表と制約を作る

左のメニューの **SQL Editor** を開き、新しいクエリに次の SQL を貼り付けて **Run** する。

```sql
-- N分の1 ランキング：表と制約（design.md 5.1）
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

「Success. No rows returned」と出れば成功。

## 手順 3　権限を「追加と読み取りだけ」にする

同じく SQL Editor で、次の SQL を **Run** する。

```sql
-- N分の1 ランキング：権限（design.md 5.2）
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

## 手順 4　設定を確かめる

SQL Editor で次の 3 つを実行し、結果が「期待する結果」と同じか確かめる。

```sql
-- (1) anon と authenticated に与えた表の権限
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'scores'
  and grantee in ('anon', 'authenticated')
order by grantee, privilege_type;
```

期待する結果：`anon | SELECT` の **1 行だけ**（insert は列単位なので (2) に出る）。`UPDATE`、`DELETE`、`authenticated` の行があれば、手順 3 をやり直す。

```sql
-- (2) anon に与えた列単位の insert 権限
select column_name, privilege_type
from information_schema.column_privileges
where table_schema = 'public' and table_name = 'scores'
  and grantee = 'anon' and privilege_type = 'INSERT'
order by column_name;
```

期待する結果：`name`、`score`、`score_log10`、`stages` の **4 行だけ**（`id` と `created_at` がないこと）。

```sql
-- (3) RLS とポリシー
select relrowsecurity from pg_class where oid = 'public.scores'::regclass;
select policyname, cmd, roles from pg_policies where schemaname = 'public' and tablename = 'scores';
```

期待する結果：1 つ目が `true`。2 つ目が `scores_insert_anon | INSERT | {anon}` と `scores_select_anon | SELECT | {anon}` の 2 行だけ。

## 手順 5　Data API が `public` を公開しているか確かめる

左下の **Project Settings** → **Data API**（または **API**）を開き、次を確かめる。

- Data API が有効になっている。
- 公開するスキーマ（Exposed schemas）に `public` が入っている。

既定ではこの状態のはずですが、**未確認**です。違っていたら、その状態を知らせてください（設定を変える前に相談）。

## 手順 6　URL と公開キーを Claude に渡す

1. **Project Settings** → **API Keys** を開く。
2. **Publishable key**（`sb_publishable_` で始まる）をコピーする。
   - 見当たらない場合だけ、**Legacy API keys** の **anon / public** キー（`eyJ` で始まる）を使う。**service_role は使わない。**
3. **Project URL**（`https://xxxxxxxx.supabase.co`）をコピーする（Project Settings の Data API / API の画面、またはプロジェクトのトップにある）。
4. この 2 つをチャットで Claude に渡す。

Claude はこのあと、次のことをします（DB の設定は変えません）。

- `src/config.js` に URL と公開キーを書き、`rankingMode` を `'supabase'` にする。
- 公開キーを使い、127.0.0.1:8000 のアプリと curl で次を確かめる。
  - 記録の追加（テスト用の名前「テスト太郎」などで数件）と、ランキングの表示ができる。
  - **更新（PATCH）と削除（DELETE）が拒否される**（権限がないというエラー）。
  - `id` や `created_at` を指定した追加、不正な値（名前 13 文字、stages に 3 など）の追加が拒否される。
  - `id` の連番（identity）のために、シーケンスの権限を別に与える必要がないこと（design.md 5.2 の未確認事項）。

> **シーケンスの権限が必要だった場合**：テスト用の追加で `permission denied for sequence scores_id_seq` が出たときだけ、Claude が知らせます。そのときは SQL Editor で次を実行してください（insert に必要な最小限の権限です）。
>
> ```sql
> grant usage on sequence public.scores_id_seq to anon;
> ```

## 手順 7　確認が終わったらテスト用の記録を消す

本番の確認で入れたテスト用の記録は、確認が終わったあとユーザーが消します（2.1 フェーズA の承認事項）。公開キーでは削除できないので、ダッシュボードで行います。

1. Claude から「確認用に入れた記録の名前（例：テスト太郎）と件数」を受け取る。
2. SQL Editor で、まず消す対象を表示して確かめる。

   ```sql
   select id, name, score, created_at from public.scores
   where name in ('テスト太郎', 'テスト花子')   -- Claude から受け取った名前に合わせる
   order by id;
   ```

3. 件数と内容が合っていれば、削除する（**元に戻せません**）。

   ```sql
   delete from public.scores
   where name in ('テスト太郎', 'テスト花子');   -- 2. と同じ条件
   ```

   Table Editor で行を選んで削除してもかまいません。

## 補足

- **一時停止**：無料プランのプロジェクトは、1 週間ほど使われないと一時停止します（D2）。停止中はアプリで「読み込み失敗」「送信失敗」が表示され、記録は端末に残ります。ダッシュボードでプロジェクトを再開（Restore）すれば元に戻ります。詳しい手順は 2.3 の `docs/runbook.md` に書きます。
- **バックアップ**：無料プランには自動バックアップがありません。2.3 で `scripts/export_scores.mjs`（公開キーで読み取って JSON に保存）を作ります。
- **やり直したいとき**：表を作り直す場合は、SQL Editor で `drop table public.scores;` を実行してから手順 2 に戻ります（**記録はすべて消えます**）。
