# 開発環境（docs/setup/environment.md）

確認日：2026-12-14（JST）。確認のみ実施し、インストールは行っていない。

## 1. バージョン

| 項目 | 値 | 確認コマンド |
|---|---|---|
| OS | macOS 26.6.2（Build 25G83）、arm64 | `sw_vers`、`uname -m` |
| Git | 2.39.5（Apple Git-154） | `git --version` |
| Node.js | v24.21.0（テスト実行にのみ使用） | `node --version` |
| npm | 11.19.0（Node付属。パッケージのインストールには使わない） | `npm --version` |
| Python | 3.9.6（ローカル確認用の簡易サーバーにのみ使用） | `python3 --version` |

## 2. 使うライブラリ

- なし。Node.js 標準の `node:test` と `node:assert` だけでテストを行う。
- DB クライアントは使わない。D2（2026-12-14）で Supabase を採用し、ブラウザ標準の `fetch` で Data REST API を呼ぶと決めた。
- `package.json` の `dependencies` と `devDependencies` は空のままにする。

## 3. リポジトリ

- 場所：`~/SHIMOSAN`
- `git init -b main` で作成（2026-12-14）。リモートはまだ設定していない（`git push` は 2.3 でユーザーの承認後に行う）。

## 4. ローカル確認（127.0.0.1 限定）

```bash
cd ~/SHIMOSAN
```

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

ブラウザで `http://127.0.0.1:8000/` を開く。`--bind 127.0.0.1` を必ず付け、LAN には公開しない。止めるときは Ctrl+C を押す。

## 5. テスト

```bash
npm test
```

中身は `node --test "tests/*.test.mjs"` と同じ（Node 24 ではフォルダ指定 `tests/` がエラーになるため glob で指定）。乱数は関数の引数で注入し、テストではシードを固定した疑似乱数を使う（第6章）。

## 6. 変更しないもの

- OS の自動起動、ファイアウォール、グローバルな npm と pip の環境
