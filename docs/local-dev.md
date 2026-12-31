# ローカル開発・検証ガイド

`solilu` は組み込み PostgreSQL（PGlite）とローカルインメモリキュー・ローカルストレージを備えているため、**Docker や外部 DB なしで**すぐに起動・動作確認できます。

---

## 前提条件

- **Node.js 22 LTS 以上**（`.node-version` に記載）
- **pnpm 10.15.1**（`corepack enable` で利用可能）

```bash
node -v   # v22.x 以上であることを確認
corepack enable
```

---

## 初回セットアップ

### 1. リポジトリ取得と依存インストール

```bash
git clone https://github.com/<owner>/solilu.git
cd solilu
pnpm install --frozen-lockfile
```

### 2. 環境変数ファイルの作成

```bash
cp .env.example .env
```

ローカル開発では `.env.example` の初期値のままで動作します（`APP_ORIGIN=http://localhost:3000`, `DATABASE_URL=pglite://./data/pglite`, `QUEUE_BACKEND=local`, `MEDIA_BACKEND=local`）。

| 主な環境変数 | 開発時の既定値 | 説明 |
| --- | --- | --- |
| `APP_ORIGIN` | `http://localhost:3000` | 正規オリジン（本番では `https://` 必須・公開後変更不可） |
| `PORT` | `3000` | 待ち受けポート |
| `DATABASE_URL` | `pglite://./data/pglite` | PGlite パスまたは `postgresql://...`（テストは `memory`） |
| `APP_ENCRYPTION_KEY` | ダミー 64 hex | 秘密鍵暗号化・匿名いいね HMAC 用マスター鍵（32 バイト以上） |
| `QUEUE_BACKEND` | `local` | `local`（開発/テスト用）または `cloud-tasks`（本番必須） |
| `MEDIA_BACKEND` | `local` | `local` または `gcs` |
| `TRUST_PROXY` | `false` | リバースプロキシ（Cloud Run 等）配下のみ `true` |
| `ALLOW_INSECURE_LOCAL_COOKIES` | `true`（`.env.example`） | ローカル HTTP 開発用（本番では `true` 禁止） |
| `LOG_FORMAT` | 未設定（自動判定） | `text` または `json`（本番 / Cloud Run では自動で単一行 JSON） |

### 3. アセットビルド・マイグレーション・アクター初期化

```bash
# CSS・クライアント JS をビルド
pnpm run build:assets

# ローカル DB（./data/pglite）へマイグレーション適用
pnpm run db:migrate

# 運営者アクター・署名鍵ペア・初回 Passkey 登録 URL を生成
pnpm cli init --username alice --display-name "Alice" --site-name "My Solilu" --lang ja
```

`pnpm cli init` を実行すると、有効期限 30 分のワンタイムセットアップ URL（`http://localhost:3000/admin/setup?token=...`）が表示されます。

### 4. サーバー起動

```bash
# 開発モード（変更監視付き）
pnpm run dev

# またはビルドして本番相当モードで起動
pnpm run build
pnpm start
```

ブラウザで以下を開いて確認します：

1. `pnpm cli init` が出力した `http://localhost:3000/admin/setup?token=...` を開き、Passkey を登録してログインします。
2. タイムライン右下のフローティング投稿ボタン（または `/admin/compose`）から、テキスト・文字装飾・ライブプレビュー・CW・画像・動画（MP4 / WebM）の投稿、自己ツリー返信、編集、削除を試せます。
3. `/admin` で外観・アイコン個別設定・タイムライン表示設定・いいね数表示設定・フォロー制御・Passkey・ブロックリストを確認できます。
4. `http://localhost:3000/` で公開タイムライン、`http://localhost:3000/feed.xml` / `/rss.xml` でフィードを確認できます。

> **注意（PGlite の単一プロセス制約）**:
> ローカル DB（`./data/pglite`）は同時に 1 プロセスからしか開けません。`pnpm run db:migrate` や `pnpm cli ...` を実行する際は、先に起動中のサーバー（`pnpm run dev` / `pnpm start`）を停止してください。

---

## テスト・静的検証コマンド

```bash
pnpm run typecheck       # TypeScript 型チェック
pnpm run build           # 本番ビルド（dist/ + Tailwind CSS + esbuild）
pnpm run check:licenses  # 依存パッケージの禁止ライセンス（AGPL/GPL 等）検査
pnpm run test            # Vitest 全テスト（インメモリ DB を使用し ./data/pglite には触れません）
```

### 静的アセットとキャッシュ更新について

CSS・クライアント JS（`--format=iife`）・デフォルトアイコンのキャッシュバスター（`?v=<hash>`）および Service Worker（`/sw.js`）の `CACHE_VERSION` / `APP_SHELL_URLS` は、`src/web/assets.ts` が `public/` 配下の実ファイル内容（SHA-256 先頭 8 桁）から自動生成します。フロントエンドを編集した際は `pnpm run build:assets`（または `pnpm run build`）を実行するだけでキャッシュバージョンが自動更新されます。

### スキーマ変更時のマイグレーション生成

`src/db/schema.ts` を編集した場合は以下で Drizzle マイグレーション SQL を生成します：

```bash
pnpm run db:generate
```

---

## Fedify CLI での ActivityPub プロトコル検証

ローカルサーバー起動中に、Fedify CLI でエンドポイントや一時 HTTPS トンネルを検証できます：

```bash
# アクター JSON-LD / WebFinger の検証
npx @fedify/cli lookup http://localhost:3000/users/alice

# NodeInfo 2.1 の検証
npx @fedify/cli nodeinfo http://localhost:3000

# 実 Fediverse サーバーとの一時的な結合テスト用 HTTPS トンネル
npx @fedify/cli tunnel 3000
```

---

## 次のステップ

- 機能・管理設定の詳細を確認する: [機能・画面ガイド](./features.md)
- 本番環境（Google Cloud + Neon PostgreSQL）へデプロイする: [本番環境構築ガイド](./deploy-gcp.md)
