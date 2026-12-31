<p align="center">
  <img src="./assets/solilu-mark.svg" alt="solilu" width="72" height="72" />
</p>

# solilu ドキュメント

**solilu**（ソリル）は、1 サーバーにつき運営者 1 名のみが発信する「おひとりさま」型の ActivityPub ミニブログ + PWA アプリケーションです。Mastodon や Misskey などの Fediverse サーバーからフォローして購読でき、最小コスト構成（Cloud Run スケールゼロ + Cloud Tasks + GCS + マネージド PostgreSQL）で運用できます。

> **名前の由来**: 英語で「独り言・独白」を意味する ***soliloquy*** から名付けた造語です。誰かのタイムラインや反応に急かされることなく、自分のペースで静かに言葉を綴り、必要な人にだけ Fediverse 越しに届けられる場を目指して作られました。

---

## ドキュメント目次

1. **[機能・画面ガイド](./features.md)**
   - 公開タイムライン・スレッド表示・投稿機能・文字装飾・メディア・フォロー制御・匿名いいね・管理画面の各種設定
2. **[ローカル開発・検証ガイド](./local-dev.md)**
   - Node.js 22 と組み込み PostgreSQL（PGlite）を使った Docker 不要のローカル起動、テスト、`fedify` CLI での検証手順
3. **[本番環境構築ガイド（Google Cloud + Neon）](./deploy-gcp.md)**
   - 独自ドメインの準備、Neon PostgreSQL 作成、Google Cloud（Cloud Run / Cloud Tasks / GCS / Secret Manager）デプロイ、DNS・SSL 証明書設定、予算上限ガード、初回 Passkey 登録までの一連の手順
4. **[運用・アップデート・退役ガイド](./operations.md)**
   - 再デプロイ、Cloud Logging 構造化ログ・配信キュー監視、Passkey 管理、フォロー制御・ブロック運用、連合先にゴミを残さない 2 段階退役手順

開発に参加する方・AI コーディングエージェント向けの設計・実装ルールはリポジトリ直下の `AGENTS.md` を参照してください。

---

## 主な特徴

- **単一アクター運用**: 新規ユーザー登録なし。サイト名・説明文・外観（ライト / ダーク / システム）・テーマカラー・サーバーアイコン / PWA アプリアイコン・多言語（日本語 / 英語）・タイムゾーンは管理画面から自由に変更できます。
- **発信・閲覧機能**:
  - 最大 30,000 文字の Markdown 投稿、ミニマル文字装飾＆ライブプレビュー、連続空行保持、長文折りたたみ表示
  - 自己リプライによるツリー連結（インデント付き DFS ツリー表示）、CW / センシティブ設定（既定展開設定は 2 分割）、公開範囲（パブリック / フォロワー限定）、ハッシュタグ、キーワード・日付範囲・並び順での検索
  - 画像添付（最大 4 件・WebP 最適化・EXIF / GPS 自動除去・サムネイルサイズ大/小・スワイプ＆ピンチズーム対応ライトボックス）
  - 動画添付（MP4 / WebM・メタデータ無劣化除去・`+faststart` 最適化・1 フレーム目ポスター自動生成・最大 100 MiB）
  - どこからでも使えるフローティング投稿・編集・返信モーダル、オフライン下書き保持、PWA（静的アセット自動キャッシュハッシュ化）
- **ActivityPub 相互運用とフォロー制御**:
  - WebFinger（RFC 7033 / FEP-2c59）、NodeInfo 2.1、HTTP Signatures（RFC 9421 + draft-cavage-12 ダブルノック）、FEP-8b32、FEP-fe34、FEP-5feb（`discoverable` / `indexable`）、リモートフォロー（`ostatus:subscribe`）。
  - フォロー受付ポリシー（自動承認 / 承認制 / 受付停止）、承認待ち管理・通知バッジ、フォロワー解除、アカウントブロック＆ドメインブロック。
  - Mastodon・Misskey 双方とのフォロー・投稿配信・編集（`Update`）・削除（`Delete`）・アンフォロー・匿名いいね集計を確認済み。
- **法的・プライバシーガードレール**:
  - フォロワー一覧は外部完全非公開（`/users/:username/followers` は常に `403 Forbidden`）。管理画面内のみのフォロワー一覧・承認待ち・ブロック一覧でもリモートアバター画像は一切表示・キャッシュせずテキストと外部リンクのみ。
  - リモートからのリプライ・DM・ブースト等は署名検証後に `202 Accepted` で破棄し DB 非保存。
  - リモートからの `Like` および Misskey 等の絵文字リアクションは、件数カウントと重複防止・`Undo` 処理のために不可逆な HMAC-SHA256 ハッシュのみを保持（誰がいいねしたか・絵文字種別は非保存・非表示、リモートカスタム絵文字画像も非キャッシュ）。
  - 外部 URL の自動 OGP クロールなし・広告 / 外部トラッキングなし。
  - 利用規約・連合ポリシー（`/about`）とプライバシーポリシー（`/privacy`）を標準装備。
  - 依存パッケージは MIT / BSD / Apache-2.0 等のパーミッシブライセンス限定（`pnpm run check:licenses` で自動検査）。

---

## 推奨本番アーキテクチャ（最小コスト・ゼロスケール構成）

常時起動ワーカーを持たない **Google Cloud + 外部マネージド PostgreSQL（Neon 等）** 構成を標準としています。全体構成図や IAM・データフローの詳細は [本番環境構築ガイド（Google Cloud + Neon）](./deploy-gcp.md) を参照してください。

| コンポーネント | 採用サービス | 役割・特徴 |
| --- | --- | --- |
| **Web / ActivityPub** | Google Cloud Run（`min-instances=0`） | アイドル時はゼロスケール。カスタムドメインで HTTPS 証明書が自動発行・更新されます。本番時は Cloud Logging 向け単一行 JSON ログを出力します。 |
| **非同期配信キュー** | Google Cloud Tasks | ActivityPub 配信を Web 処理から分離し、OIDC 認証付きで内部ワーカーへプッシュ配送します。70 KiB を超える長文配送ジョブは自動的に Fedify KV ストアへオフロードします。 |
| **メディア保存・配信** | Google Cloud Storage（GCS） | 画像・動画を保存・配信。20 MiB 超の動画はブラウザから GCS へ直接アップロード（Resumable Upload）するため Cloud Run の 32 MiB 制約を受けません。 |
| **秘密鍵・設定保護** | Secret Manager + DB 暗号化 | DB 接続 URL とマスター暗号鍵のみ Secret Manager に置き、アクターの RSA / Ed25519 秘密鍵は AES-256-GCM で暗号化して DB に保存します。 |
| **ビルド・ログ** | Cloud Build / Artifact Registry / Cloud Logging | コンテナのビルド・保管と、構造化 JSON ログによる監視を行います。 |
| **データベース** | Neon 等の外部マネージド PostgreSQL | アクター・投稿・暗号化済み署名鍵ペア・フォロワー・匿名いいねハッシュ・Fedify KV ストアを保持します。起動時に Drizzle マイグレーションを自動適用します。 |
