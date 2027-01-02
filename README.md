<p align="center">
  <img src="./public/icons/solilu-mark.svg" alt="solilu" width="72" height="72" />
</p>

<h1 align="center">solilu</h1>

<p align="center">
  1 サーバーにつき運営者 1 名のみが発信する「おひとりさま」型 ActivityPub ミニブログ + PWA
</p>

---

**solilu**（ソリル）は、英語で「独り言・独白」を意味する ***soliloquy*** から名付けた造語です。タイムラインの喧騒や他者とのやり取りに追われず、自分のペースで気ままに綴った言葉を Mastodon や Misskey などの Fediverse へ届けられる個人向けミニブログアプリケーションとして設計しています。

## UI サンプル

実際の UI や動作は以下の稼働インスタンスで確認できます：

- https://solilu.kokufu62.net

## 主な特徴

- **単一アクター運用**: 新規ユーザー登録なし。サイト名・説明文・外観（ライト / ダーク / システム）・文字サイズ（5 段階）・テーマカラー・サーバーアイコン / PWA アプリアイコン・言語（日本語 / 英語）・タイムゾーンは管理画面から変更できます。
- **ActivityPub 連合の ON / OFF 切替**: 連合ありの Fediverse ミニブログとしても、外部連合を行わない個人向けミニブログ + PWA（`QUEUE_BACKEND=none` による Cloud Tasks なし構成対応）としても運用できます。CLI・初回 Passkey セットアップ画面・管理画面「高度な設定」から切替可能（OFF 時もフォロワーデータは保持され、非公開投稿は管理者専用メモとして利用可）。
- **快適な発信・閲覧体験（Air UI & PWA）**:
  - 最大 **30,000 文字** の Markdown 投稿（見出し `#`〜`######`・GFM テーブル対応、ActivityPub 配信時は見出しを太字段落へ自動フォールバック）、ミニマル文字装飾（ルビ `<ruby>` / 下線 `<u>` / 小文字 / 上付き・下付き / 取り消し線 等）＆ライブプレビュー、連続空行保持
  - タイムライン上の長文折りたたみ表示、自己リプライによるツリー連結（インデント付きツリー表示）、CW・センシティブ設定、公開範囲（パブリック / フォロワー限定）、ハッシュタグ、キーワード・日付範囲・並び順での検索
  - 画像添付（最大 4 件・WebP 化・EXIF / GPS 自動除去・スワイプ＆ピンチズーム対応フレームレスビューア）および動画添付（MP4 / WebM・Pure TypeScript 無劣化メタデータ除去＆`+faststart` 最適化・1 フレーム目ポスター自動生成・最大 100 MiB・20 MiB 超は GCS 直アップロード対応）
  - どこからでも開けるフローティング投稿・編集・返信モーダル、オフライン下書き保存、RSS / Atom フィード、静的アセットの自動キャッシュハッシュ化
- **柔軟なフォロー制御・匿名いいね**:
  - フォロー受付ポリシー（自動承認 / 承認制 / 受付停止）、承認待ち管理・通知バッジ、運営者専用テキスト一覧からのフォロワー解除、個別アカウントブロック、ドメインブロック、リモートフォロー（`ostatus:subscribe`）
  - Fediverse からの `Like` および Misskey 等の絵文字リアクションは、誰がいいねしたかを保持しない**匿名カウント（不可逆 HMAC-SHA256 ハッシュのみ記録）**として集計し、表示範囲（公開 / 管理者のみ / 非表示）を選択可能
- **法的・プライバシーガードレール**:
  - フォロワー一覧は外部完全非公開（`GET /users/<username>/followers` は常に `403 Forbidden`）
  - 外部リプライ・DM・ブースト等は署名検証後に `202 Accepted` で破棄（DB 非保存・リモートアバター / カスタム絵文字画像の非キャッシュ）
  - 外部 URL の自動 OGP クロールなし・広告 / 外部トラッキングなし
  - 利用規約・連合ポリシー（`/about`）とプライバシーポリシー（`/privacy`）を標準装備
  - SSRF / DNS リバインディング防御（IP ピン留め・リダイレクト毎ホップ検証・メタデータ IP 遮断）
  - 依存パッケージはパーミッシブライセンス限定（`pnpm run check:licenses` で自動検査）
- **ActivityPub 相互運用**: WebFinger（FEP-2c59）、NodeInfo 2.1、HTTP Signatures（RFC 9421 + draft-cavage-12 ダブルノック）、FEP-5feb（`discoverable` / `indexable`）、FEP-8b32、FEP-fe34、自己ツリー配信、2 段階退役 CLI。
- **クラウド最小コスト構成**: Cloud Run（スケールゼロ）+ Cloud Tasks（長文ジョブの KV 自動オフロード対応）+ GCS + PostgreSQL（Neon 無料枠等）。ローカル開発は PGlite 組み込み PostgreSQL で Docker 不要起動が可能。

## ドキュメント

詳細な機能案内・セットアップ・運用手順・開発ルールは以下を参照してください：

- [ドキュメント目次（`docs/index.md`）](./docs/index.md)
- [機能・画面ガイド（`docs/features.md`）](./docs/features.md)
- [ローカル開発・検証ガイド（`docs/local-dev.md`）](./docs/local-dev.md)
- [本番環境構築ガイド（Google Cloud + Neon）](./docs/deploy-gcp.md)
- [運用・アップデート・退役ガイド](./docs/operations.md)
- [AI エージェント向け開発ルール（`AGENTS.md`）](./AGENTS.md)

## ローカル起動・動作確認（Docker 不要）

Node.js 22 LTS 以上を使用します（`.node-version` = `22`）。

```bash
# 1. 依存インストールと環境変数ファイルの準備
pnpm install --frozen-lockfile
cp .env.example .env

# 2. CSS・クライアント JS をビルド
pnpm run build:assets

# 3. DB マイグレーション＆運営者アクター初期化（ワンタイム Passkey 登録 URL が出ます）
#    英語で始める場合は --lang en [--timezone UTC]、連合 OFF で始める場合は --no-federation を指定
pnpm run db:migrate
pnpm cli init --username alice --display-name "Alice" --site-name "My Solilu" --lang ja

# 4. 開発サーバー起動（http://localhost:3000）
pnpm run dev
```

1. ブラウザで `http://localhost:3000` を開くと公開タイムラインが表示されます。
2. `pnpm cli init` が出力した `http://localhost:3000/admin/setup?token=...` を開いて Passkey を登録すると、タイムライン上の投稿ボタンや管理画面（`/admin`）から投稿・自己ツリー・CW・画像/動画アップロード・各種設定を試せます。
3. 本番の Neon PostgreSQL へ切り替える際は、`.env` の `DATABASE_URL` を `postgresql://...` に書き換えるだけです（サーバー起動時にマイグレーションが自動適用されます）。

## テスト・検証コマンド

```bash
pnpm run typecheck       # TypeScript 型チェック
pnpm run build           # 本番ビルド（dist/ + Tailwind CSS + esbuild）
pnpm run check:licenses  # 依存パッケージの禁止ライセンス（AGPL/GPL 等）検査
pnpm run test            # Vitest 全テスト（インメモリ DB を使用）
```

### Fedify CLI でのプロトコル検証

ローカルサーバー起動中に以下で確認できます：

```bash
npx @fedify/cli lookup http://localhost:3000/users/alice
npx @fedify/cli nodeinfo http://localhost:3000
npx @fedify/cli tunnel 3000   # 実 Mastodon / Misskey とのテスト結合用一時 HTTPS トンネル
```

Google Cloud への本番構築手順の詳細は [docs/deploy-gcp.md](./docs/deploy-gcp.md)（および [infra/README.md](./infra/README.md)）を参照してください。

## セキュリティ

セキュリティ上の脆弱性を発見された場合は、公開 Issue ではなく [SECURITY.md](./SECURITY.md) の手順に従って非公開でご報告ください。

## ライセンス

本プロジェクトは [MIT License](./LICENSE) の下で公開されています。

