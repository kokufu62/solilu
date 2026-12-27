# solilu

1 サーバーにつき運営者 1 名のみが発信する「おひとりさま」型 ActivityPub ミニブログアプリケーション（PWA 対応）。

## 主な特徴
* **単一アクター運用**：新規ユーザー登録なし。サイト名・PWA 表示名は管理画面から自由に変更可能。
* **法的・運用ガードレール**：
  * フォロワー一覧は完全非公開（`GET /users/<username>/followers` は `403 Forbidden`）
  * 外部リプライ・DM・Like・絵文字リアクション（`_misskey_reaction` 等）は署名検証後に `202 Accepted` で破棄（DB 非保存・リモート画像非キャッシュ）
  * 外部 URL の自動 OGP クロールなし・広告/外部トラッキングなし
  * 利用規約・連合ポリシー（`/about`）およびプライバシーポリシー（`/privacy`）を標準装備
  * アップロード画像の EXIF / GPS メタデータをサーバー側（`sharp`）で自動除去、動画（MP4 / WebM）も外部バイナリ不要の Pure TypeScript サニタイザーでメタデータ除去＆`+faststart` 最適化（20 MiB 超は GCS 直アップロード対応）
  * SSRF / DNS リバインディング防御（IP ピン留め・リダイレクト毎ホップ検証・`169.254.169.254` 等遮断）
* **ActivityPub 相互運用**：WebFinger（FEP-2c59）、NodeInfo 2.1、HTTP Signatures（RFC 9421 + draft-cavage-12 ダブルノック）、FEP-5feb（`discoverable`/`indexable`）、FEP-8b32、FEP-fe34、自己ツリー配信、2 段階退役 CLI。
* **クラウド最小コスト構成**：Cloud Run（スケールゼロ）+ Cloud Tasks + GCS + PostgreSQL（Neon 無料枠等）。ローカル開発は PGlite 組み込み PostgreSQL で Docker 不要起動が可能。

## ドキュメント

詳細な手順・運用ガイド・開発ルールは以下を参照してください（`docs/` は GitHub Pages 対応です）：

* [ドキュメント目次（`docs/index.md`）](./docs/index.md)
* [ローカル開発・検証ガイド](./docs/local-dev.md)
* [本番環境構築ガイド（Google Cloud + Neon）](./docs/deploy-gcp.md)
* [運用・アップデート・退役ガイド](./docs/operations.md)
* [AI エージェント向け開発ルール（`AGENTS.md`）](./AGENTS.md)

## ローカル起動・動作確認（Docker 不要）

Node.js 22 LTS 以上を使用します（`.node-version` = `22`）。

```bash
# 1. 環境変数ファイルを準備
cp .env.example .env

# 2. CSS・クライアント JS をビルド
pnpm run build:assets

# 3. DB マイグレーション＆運営者アクター初期化（ワンタイム Passkey 登録 URL が出ます）
#    英語で始める場合は --lang en [--timezone UTC] を指定
pnpm run db:migrate
pnpm cli init --username alice --display-name "Alice" --site-name "My Solilu" --lang ja

# 4. 開発サーバー起動（http://localhost:3000）
pnpm run dev
```

1. ブラウザで `http://localhost:3000` を開くと公開タイムラインが表示されます。
2. `pnpm cli init` が出力した `http://localhost:3000/admin/setup?token=...` を開いて Passkey を登録すると、管理画面（`/admin`）で投稿・自己ツリー・CW・画像アップロード・設定変更を試せます。
3. 本番の Neon PostgreSQL へ切り替える際は、`.env` の `DATABASE_URL` を `postgresql://...` に書き換えて `pnpm run db:migrate` を実行するだけです。

## テスト・検証コマンド

```bash
pnpm run test            # vitest 自動テスト（SSRF / EXIF除去 / APプロトコル / 2段階退役 等）
pnpm run typecheck       # TypeScript 型チェック
pnpm run check:licenses  # 依存パッケージの禁止ライセンス（AGPL 等）検査
pnpm run build           # 本番ビルド（dist/ + CSS + クライアントバンドル）
```

### Fedify CLI でのプロトコル検証
ローカルサーバー起動中に以下で確認できます：
```bash
npx @fedify/cli lookup http://localhost:3000/users/alice
npx @fedify/cli nodeinfo http://localhost:3000
npx @fedify/cli tunnel 3000   # 実 Mastodon / Misskey とのテスト結合用一時 HTTPS トンネル
```

Google Cloud への本番構築手順の詳細は [docs/deploy-gcp.md](./docs/deploy-gcp.md)（および [infra/README.md](./infra/README.md)）を参照してください。
