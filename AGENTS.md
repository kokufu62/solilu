# AGENTS.md — solilu 開発ガイドライン（AI エージェント向け）

このファイルは、`solilu` リポジトリで設計・実装・レビューを行う AI コーディングエージェント向けの共通ルールです。変更を行う際は、以下の制約と規約を厳守してください。

---

## 1. プロジェクト概要・技術スタック

`solilu` は、1 サーバーにつき運営者 1 名のみが発信する「おひとりさま」型 ActivityPub ミニブログ + PWA アプリケーションです。

- **ランタイム / 言語**: Node.js 22+ / TypeScript (ESM) / `pnpm@10.15.1`
- **Web / ActivityPub**: Hono (`@fedify/hono`) + Fedify (`@fedify/fedify`)
- **DB / ORM**: Drizzle ORM + PostgreSQL（本番: Neon 等の外部マネージド PostgreSQL、ローカル開発: PGlite 組み込み PostgreSQL、自動テスト: `DATABASE_URL="memory"`）
- **メディア処理・保存**:
  - 画像: `sharp`（EXIF/GPS/XMP/IPTC 完全除去 + WebP 化 + BlurHash 生成、上限 10 MiB）
  - 動画: Pure TypeScript の MP4 / WebM 無劣化サニタイザー（`src/media/video-mp4.ts` / `src/media/video-webm.ts`、外部バイナリ不要、上限 100 MiB）＋クライアント側 1 フレーム目ポスター抽出
  - ストレージ: Google Cloud Storage (`gcs`) またはローカルディスク (`local`、HTTP Range `206 Partial Content` 対応)
- **非同期配信キュー**: Google Cloud Tasks (`cloud-tasks`、本番必須) またはローカルインメモリキュー (`local`、開発/テスト専用)
- **認証**: WebAuthn / Passkey (`@simplewebauthn/server` + `@simplewebauthn/browser`) + セキュア Cookie + CSRF トークン + Origin 検証
- **フロントエンド**: Hono JSX（SSR）+ Tailwind CSS v4 + esbuild（クライアントバンドル）+ PWA（Web App Manifest / Service Worker）
- **バージョン管理**: `package.json` の `version` を `src/version.ts` で一元読み込み（NodeInfo / User-Agent / CLI / UI へ自動反映）

### 主要ディレクトリ構成

- `src/ap/`: ActivityPub 連合（`federation.ts`）および投稿 CRUD・配信（`posts.ts`）
- `src/auth/`: Passkey / セッション / CSRF ミドルウェア
- `src/cli/`: 管理 CLI（`init`, `decommission`）
- `src/db/`: Drizzle スキーマ（`schema.ts`）、マイグレーション実行（`migrate.ts`）、Fedify KV ストア（`kv.ts`）
- `src/i18n/`: サーバー側（`index.ts`）・クライアント側（`client.ts`）の多言語メッセージ（`ja` / `en`）
- `src/media/`: 画像・動画プロセッサ（`processor.ts`, `video-mp4.ts`, `video-webm.ts`）とストレージ抽象化（`storage.ts`）
- `src/queue/`: Cloud Tasks / ローカルキューと配送失敗サーキットブレーカー（`delivery.ts`）
- `src/security/`: 暗号化（AES-256-GCM）、サニタイズ、レート制限、SSRF 防御
- `src/web/`: ルート（`public.tsx`, `admin.tsx`, `feed.ts`, `pwa.ts`, `internal.ts`）、JSX ビュー、クライアント JS、CSS
- `drizzle/`: Drizzle 生成 SQL マイグレーション
- `infra/`: Google Cloud デプロイスクリプト（`deploy-gcp.sh`）
- `tests/`: Vitest 自動テスト

---

## 2. 厳守すべき法的・セキュリティ・設計ガードレール

以下のルールは法的リスク（電気通信事業法・個人情報保護法・GDPR・著作権等）およびセキュリティリスクを最小化するための絶対条件です。**いかなる変更でもこれらを破らないこと。**

1. **ライセンス制限（コピーレフト禁止）**:
   - 依存パッケージは MIT / BSD / Apache-2.0 / ISC 等のパーミッシブライセンスに限定する（AGPL / GPL / SSPL / BUSL / EUPL は禁止）。
   - パッケージ追加時は必ず `pnpm run check:licenses` を実行し通過を確認する。
   - GPL ビルドの外部バイナリ（例: Debian 標準の `ffmpeg`）を Dockerfile や必須依存に含めない。
2. **単一アクター運用**:
   - 新規ユーザー登録機能やマルチユーザー機能は実装しない。
3. **フォロワー一覧の完全非公開**:
   - `/users/:username/followers` は未認証・認証問わず常に `403 Forbidden` を返す（Web UI にもフォロワー一覧を公開しない。管理画面の件数サマリーのみ許可）。
4. **外部からのリプライ・DM の非保存・非表示と匿名 Like カウント**:
   - リモートからの `Create(Note)`・`Update`・`Announce` は、署名検証後に `202 Accepted` を返して破棄し、DB に保存しない。
   - リモートからの `Like` および Misskey/Pleroma 等の `EmojiReact`（`_misskey_reaction` 含む）は、件数カウントと重複防止・`Undo` 処理のために不可逆な `HMAC-SHA256(APP_ENCRYPTION_KEY, actorUri)` ハッシュのみ `post_likes` に保存する。いいねしたアカウントのユーザー名・Actor URI・ドメイン・絵文字内容は一切保存・表示しない。
   - リモートサーバーのカスタム絵文字画像や他者アバター画像は一切キャッシュ・保存・表示しない。
5. **自動 OGP クロール禁止・外部トラッキング禁止**:
   - 投稿内 URL への自動 OGP 取得（Fedi DDoS / SSRF の温床）は実装しない。
   - 広告 SDK や外部解析タグ・トラッキング Cookie を組み込まない。
6. **アップロードメディアのメタデータ完全除去**:
   - 画像は `sharp` で EXIF / GPS / XMP / IPTC を必ず除去してから保存する。
   - 動画（MP4 / WebM）は位置情報・端末名・作成日時・非 AV トラック等を除去してから保存する。大容量 GCS 直アップロード時（`/admin/media/video/complete`）も、暗号化アップロードチケット検証＋Range 読み出しによるサーバー側検証を省略しない。
7. **2 段階退役時の `Tombstone` 仕様**:
   - `Delete(Actor)` や `Delete(Note)` で生成する `Tombstone` に **`formerType` を絶対に付与しない**（Misskey の `ApInboxService` で拒否されるため）。
   - Phase 1（`deleting`）では `200 Person` と公開鍵の返却を維持したまま `Delete(Actor)` を配送し、Phase 2（`tombstoned`）で `410 Gone` へ切り替える。
8. **SSRF・XSS・CSRF・オリジン検証**:
   - リモート取得は本番環境で HTTPS 限定・プライベート IP / メタデータ IP 遮断（`ALLOW_PRIVATE_ADDRESS=false`）を維持する。
   - 運営者自身の投稿であっても Markdown → HTML 変換は必ずサニタイザー（`src/security/sanitize.ts`）を通す。
   - 管理画面のすべての状態変更エンドポイント（POST 等）は `requireAdminAuth` と `verifyCsrfRequest`（CSRF トークン + `Origin` 一致）を必須とする。
   - リダイレクト先 `returnTo` は必ず `sanitizeReturnTo` で相対パス検証する。
9. **本番環境の必須制約**:
   - 本番（`NODE_ENV=production`）ではインメモリキューや PGlite を禁止し、`QUEUE_BACKEND=cloud-tasks`・PostgreSQL・`https://` 固定 `APP_ORIGIN` を強制する（`src/config.ts` のガードを維持）。

---

## 3. ActivityPub / Cloud Run 相互運用上の重要注意点

実 Fediverse（Misskey / Mastodon）および Cloud Run 上での検証から得られた重要仕様です。リグレッションさせないこと：

- **Actor の `publicKey` は単一 RSA オブジェクトにする**:
  - `src/ap/federation.ts` の `Person`（`setActorDispatcher` および `federateActorProfileUpdate`）では `publicKeys`（配列）ではなく `publicKey: keys[0]?.cryptographicKey`（先頭ソート済みの RSA 鍵 1 件）を設定する。
  - 配列にすると Misskey が `Error: invalid Actor: publicKey.id is not a string` でユーザー解決に失敗する。
  - RSA・Ed25519 の両鍵は `assertionMethods: keys.map((k) => k.multikey)` で公開する（FEP-8b32 / RFC 9421 準拠）。
- **WebFinger のハンドルマッパーを維持する**:
  - `setActorDispatcher` に `.mapHandle(...)` を必ず登録する。
- **LogTape の `AsyncLocalStorage` を維持する**:
  - `src/index.ts` の `configure()` では `contextLocalStorage: new AsyncLocalStorage()` を渡し、毎リクエストの警告ログ出力を防ぐ。
- **Cloud Run の 32 MiB リクエスト上限**:
  - 20 MiB 超の動画アップロードは `GcsMediaStorage.createDirectUploadUrl()`（GCS Resumable Upload、既存 `roles/storage.objectAdmin` のみで動作）によるブラウザ → GCS 直 PUT を維持し、Cloud Run の 32 MiB 制約と 512 MiB メモリ上限を圧迫しない。
- **Google Frontend の予約パス**:
  - Cloud Run の `/healthz` は環境により Google Frontend 側でハンドルされる場合があるため、外形稼働確認は `/.well-known/nodeinfo` や `/nodeinfo/2.1`、`/` を使用する。
- **コンテンツネゴシエーションとキャッシュ**:
  - `/users/*` や `/posts/*` は `Vary: Accept` を維持し、フォロワー限定投稿の Authorized Fetch 応答は `Cache-Control: private, no-store` + `Vary: ..., Signature` とする。
  - Service Worker（`public/sw.js`）は ActivityPub リクエスト、`/admin`, `/internal`, `/.well-known`, `/nodeinfo`, `/users/`, `/inbox`, `/media/` を絶対にキャッシュしない。

---

## 4. 開発・ビルド・テストの規約

### 実装完了時のセルフレビュー（必須）

- 実装が完了した時点で、コミット・PR 作成・完了報告の前に**必ず変更差分全体のセルフレビュー**を実施する。
- 確認観点: エッジケース・セキュリティ/CSRF/ガードレール遵守・ダークモード/モバイル表示崩れ・i18n（`ja`/`en`）同期・既存テストとの整合性・不要なデバッグコードや古いコメントの残存。

### 必須検証コマンド

変更完了時は以下をすべて通過させること：

```bash
pnpm run typecheck       # TypeScript 型チェック
pnpm run build           # tsc + Tailwind CSS + esbuild (--format=iife)
pnpm run check:licenses  # 禁止ライセンス（AGPL/GPL 等）検査
pnpm run test            # Vitest 全テスト実行（DATABASE_URL="memory" を使用）
```

### クライアントアセット & キャッシュバージョン規約

- **esbuild フォーマット**: `package.json` の `build:client` はグローバル変数衝突を防ぐため `--format=iife` を維持する。
- **キャッシュバスター自動生成**: 静的アセット（CSS・クライアント JS・デフォルトアイコン）の `?v=<hash>` と `GET /sw.js` の `CACHE_VERSION` / `APP_SHELL_URLS` は、`src/web/assets.ts` が `public/` 配下の実ファイル内容（SHA-256 先頭 8 桁）から自動計算して注入する。手動のバージョン番号更新は不要。新しいプリキャッシュ対象や `/assets/*`・`/icons/*` 配下のアセットを追加する場合のみ `src/web/assets.ts` の `APP_SHELL_ASSET_PATHS` / `CACHE_VERSION_ASSET_PATHS` を更新する。

### DB スキーマ変更とローカル PGlite の注意点

- `src/db/schema.ts` を変更したら `pnpm run db:generate` で `drizzle/` 配下にマイグレーション SQL を生成し、必ずコミットに含める。
- ローカル開発用 PGlite（`./data/pglite`）は **単一プロセス排他制約** があるため、マイグレーションやサーバー再起動の前に既存の `node dist/index.js` プロセスを停止する。
- 自動テストはインメモリ DB（`DATABASE_URL="memory"`）を使い、ローカルの `./data/pglite` を初期化・削除しない。

### i18n（日本語 / 英語）

- UI 文言を追加・変更する際は、`src/i18n/index.ts`（サーバー側）および `src/i18n/client.ts`（クライアント側）の **`ja` と `en` の両方** を同時に更新する。

---

## 5. UI / デザイン方針

- **カラー**: デフォルトテーマカラーは明るいライトグリーン（`#22c55e`、濃くしすぎない）。`system` / `light` / `dark` のダークモードに対応し、テーマカラー変更時の CSS 変数（`--solilu-brand`）と調和させる。
- **タイポグラフィ・余白**: コンパクトで見通しよく保ち、本文テキストは真っ黒ではなく濃いグレー（`text-stone-700`）を使用する。
- **アイコンと説明文**: 冗長な説明文は避けてアイコンを活用する。日時やラベルとアイコンのベースライン揃えには `.solilu-time` / `.solilu-label` を使用する。
- **CW・メディア表示**:
  - CW は黄色枠等で過剰に装飾せずシンプルに折りたたみ表示する。画像ぼかしは行わない。
  - 画像の ALT テキストは `<img alt="...">`・ActivityPub `name`・検索・フィード用に保持するが、公開タイムライン／ライトボックスの画面上には `ALT` バッジやキャプションを視覚表示しない。
- **デフォルトアイコン**: 透明背景マーク（`public/icons/solilu-mark.svg`）と塗りつぶしアプリアイコン（`public/icons/solilu-icon.svg` → `scripts/generate-icons.mjs`）を使い分ける。
