# solilu ドキュメント

**solilu** は、1 サーバーにつき運営者 1 名のみが発信する「おひとりさま」型の ActivityPub ミニブログ + PWA アプリケーションです。Mastodon や Misskey などの Fediverse サーバーからフォローして購読でき、最小コスト構成（Cloud Run スケールゼロ + Cloud Tasks + GCS + マネージド PostgreSQL）で運用できます。

## ドキュメント目次

1. **[ローカル開発・検証ガイド](./local-dev.md)**
   - Node.js 22 と組み込み PostgreSQL（PGlite）を使った Docker 不要のローカル起動、テスト、`fedify` CLI での検証手順
2. **[本番環境構築ガイド（Google Cloud + Neon）](./deploy-gcp.md)**
   - 独自ドメインの準備、Neon PostgreSQL 作成、Google Cloud（Cloud Run / Cloud Tasks / GCS / Secret Manager）デプロイ、DNS・SSL 証明書設定、予算上限ガード、初回 Passkey 登録までの一連の手順
3. **[運用・アップデート・退役ガイド](./operations.md)**
   - 再デプロイ、ログ・キュー監視、Passkey 管理、ドメインブロック、連合先にゴミを残さない 2 段階退役手順

開発に参加する方・AI コーディングエージェント向けの設計・実装ルールはリポジトリ直下の [`AGENTS.md`](../AGENTS.md) を参照してください。

---

## 主な特徴

- **単一アクター運用**: 新規ユーザー登録なし。サイト名・外観・テーマカラー・多言語（日本語 / 英語）・タイムゾーン・PWA 表示名は管理画面から自由に変更できます。
- **発信機能**: Markdown 投稿、自己リプライによるツリー（スレッド）連結、CW（コンテンツ警告）、センシティブ設定、公開範囲（パブリック / フォロワー限定）、ハッシュタグ、画像添付（最大 4 件・WebP 最適化・EXIF/GPS 自動除去）、動画添付（MP4 / WebM・メタデータ無劣化除去・`+faststart` 最適化・1 フレーム目ポスター自動生成・最大 100 MiB）。
- **ActivityPub 相互運用**:
  - WebFinger（RFC 7033 / FEP-2c59）、NodeInfo 2.1、HTTP Signatures（RFC 9421 + draft-cavage-12 ダブルノック）、FEP-8b32、FEP-fe34、FEP-5feb（`discoverable` / `indexable`）。
  - Mastodon・Misskey 双方とのフォロー・投稿配信・編集（`Update`）・削除（`Delete`）・アンフォローを確認済み。
- **法的・プライバシーガードレール**:
  - フォロワー一覧は完全非公開（`/users/:username/followers` は常に `403 Forbidden`）。
  - リモートからのリプライ・DM・リアクション（Like / 絵文字リアクション）・ブーストは署名検証後に `202 Accepted` で破棄し、DB 非保存・リモート画像非キャッシュ。
  - 外部 URL の自動 OGP クロールなし・広告 / 外部トラッキングなし。
  - 利用規約・連合ポリシー（`/about`）とプライバシーポリシー（`/privacy`）を標準装備。
  - 依存パッケージは MIT / BSD / Apache-2.0 等のパーミッシブライセンス限定（`pnpm run check:licenses` で自動検査）。

## 推奨本番アーキテクチャ（最小コスト・ゼロスケール構成）

| コンポーネント | 採用サービス | 役割・特徴 |
| --- | --- | --- |
| **Web / ActivityPub** | Google Cloud Run（`min-instances=0`） | アイドル時はゼロスケール。カスタムドメインで HTTPS 証明書が自動発行・更新されます。 |
| **非同期配信キュー** | Google Cloud Tasks | ActivityPub 配信を Web 処理から分離し、OIDC 認証付きで内部ワーカーへプッシュ配送します。 |
| **メディア保存・配信** | Google Cloud Storage（GCS） | 画像・動画を保存・配信。20 MiB 超の動画はブラウザから GCS へ直接アップロード（Resumable Upload）するため Cloud Run の 32 MiB 制約を受けません。 |
| **データベース** | Neon 等の外部マネージド PostgreSQL | アクター・投稿・暗号化済み署名鍵ペア・フォロワー・Fedify KV ストアを保持します。 |
| **秘密鍵保護** | Secret Manager + DB 暗号化 | マスター暗号鍵のみ Secret Manager に置き、アクターの RSA/Ed25519 秘密鍵は AES-256-GCM で暗号化して DB に保存します。 |

---

## GitHub Pages で公開する場合

この `docs/` ディレクトリは GitHub Pages（Jekyll）に対応しています。リポジトリが Public（または GitHub Pro 以上）の場合、GitHub リポジトリの **Settings → Pages** で以下のように設定するだけでドキュメントサイトとして公開できます：

- **Source**: `Deploy from a branch`
- **Branch**: `main` / `/docs`
