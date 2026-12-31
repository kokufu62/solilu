# 運用・アップデート・退役ガイド

本番運用開始後のアップデート・監視・トラブル対応・安全なサーバー退役手順をまとめています。

---

## 1. アプリのアップデート（再デプロイ）

最新のコードを取得してテストを通過させたあと、コンテナを再ビルドして Cloud Run へ再デプロイします。

```bash
export GCP_PROJECT_ID="solilu-your-unique-id"
export GCP_REGION="us-central1"

# 1. 最新コードを取得してテスト・ビルド確認
git pull --ff-only origin main
pnpm install --frozen-lockfile
pnpm run typecheck && pnpm run test

# 2. コンテナ再ビルド＆Cloud Run へデプロイ
IMAGE="${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/solilu/solilu:latest"
gcloud builds submit --tag "${IMAGE}" --project="${GCP_PROJECT_ID}" .
gcloud run deploy solilu \
  --image="${IMAGE}" \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}"
```

- **DB マイグレーション**: サーバー起動時に `dbCtx.migrate()` で新しい Drizzle マイグレーション（`drizzle/*.sql`）が自動適用されます。本番デプロイ前に手動で適用・確認したい場合は、以下を先に実行できます：
  ```bash
  DATABASE_URL="$(gcloud secrets versions access latest --secret=solilu-database-url --project="${GCP_PROJECT_ID}")" \
    pnpm run db:migrate
  ```
- **静的アセットキャッシュ**: CSS・クライアント JS・アイコンの `?v=<hash>` および `/sw.js` の `CACHE_VERSION` は実ファイル内容から自動計算されるため、手動のバージョン更新は不要です。
- 環境変数や GCS CORS 設定も含めて全体を同期し直したい場合は、`infra/deploy-gcp.sh` を再実行しても安全です（冪等に設計されています）。

---

## 2. ログ・配信キューの確認

### Cloud Run ログの確認（構造化 JSON ログ）

本番環境（`NODE_ENV=production` または Cloud Run 環境変数 `K_SERVICE` 設定時）では、LogTape が Cloud Logging 互換の**単一行構造化 JSON ログ**を出力します。Cloud Run 側のリクエストログと重複する Fedify の HTTP ログや、リモート削除済みアクター（404 / 410）による過剰な ERROR ノイズは自動的に抑制・ダウングレードされます（`LOG_FORMAT=text` / `json` で明示切替も可能）。

```bash
# 直近のアプリログ（構造化 JSON）を確認
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="solilu" AND jsonPayload.category:*' \
  --project="${GCP_PROJECT_ID}" \
  --limit=50 \
  --format="table(timestamp,severity,jsonPayload.category,jsonPayload.message)"

# エラー・警告・5xx レスポンスのみ抽出
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="solilu" AND (severity>=ERROR OR httpRequest.status>=500)' \
  --project="${GCP_PROJECT_ID}" \
  --limit=30
```

### Cloud Tasks 配信キューの確認

ActivityPub の配信タスクが滞留・リトライしていないか確認できます：

```bash
gcloud tasks list \
  --queue=solilu-delivery \
  --location="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}"
```

- 通常時（配送完了後）は `Listed 0 items.` になります。
- 70 KiB を超える長文投稿などの配信ペイロードは、Cloud Tasks の 100 KB 制限を回避するため自動的に Fedify KV ストア（PostgreSQL）へオフロードされて参照 ID のみで配送されます（TTL 7 日）。
- 連続して 7 日間配送に失敗したリモートサーバーはサーキットブレーカーにより自動的に停止扱い（`is_dead = true`）となり、無駄なリトライを抑止します。

---

## 3. Passkey の管理と再発行

- **バックアップ Passkey の追加（推奨）**: ログイン後に管理画面（`/admin`）→「高度な設定 → Passkey」から複数端末（PC + スマホ等）の Passkey を登録しておけます。
- **端末紛失等でログインできなくなった場合**: 本番環境で `pnpm cli init --username <既存ユーザー名>` を再実行すると、**既存のアクター情報と署名鍵ペアを保持したまま**新しいワンタイム Passkey 登録 URL（有効期限 30 分）のみを再発行できます。

---

## 4. 依存パッケージの脆弱性監視

`solilu` では以下の 2 段構えで依存ライブラリの脆弱性を自動検知できます：

1. **GitHub Actions 週次監査（`.github/workflows/security-audit.yml`）**:
   - 毎週月曜 09:00 JST（および手動 `workflow_dispatch`）に本番依存パッケージへ `pnpm audit --prod --audit-level=moderate` を実行します。
   - 脆弱性を検出した場合のみ `security` ラベル付きの Issue を自動作成（すでに Open な Issue がある場合は重複作成せず、変化時のみ更新・解消時は自動クローズ）します。
2. **Dependabot Alerts / Security Updates**:
   - GitHub リポジトリの **Settings → Code security** で **Dependabot alerts** と **Dependabot security updates** を有効化しておくと、リアルタイム通知および修正 PR の自動作成も利用できます。

---

## 5. フォロー制御・ブロック運用

管理画面（`/admin`）から、フォロー受付とブロックを柔軟に制御できます：

- **フォロー受付ポリシー**:
  - **自動承認** / **承認制** / **受付停止** をいつでも切り替え可能です。
  - 新着フォロワーや承認待ちリクエストがあるときはメニューおよび管理画面に通知バッジが表示されます。
  - 運営者限定のテキスト専用フォロワー一覧（リモートアバター非表示）から、個別フォロワーの解除（`Reject` 送信＋削除）が行えます。
- **アカウントブロック（「高度な設定 → アカウントブロック」）**:
  - 特定のアカウント（`@user@domain` または Actor URI）をブロックします。該当アカウントのフォロー解除・承認待ち削除・匿名いいねレコード削除が連動して実行されます。
- **ドメインブロック（「高度な設定 → ドメインブロック」）**:
  - 迷惑行為のあるドメイン（例: `spam.example`）およびそのサブドメインからの新規 `Follow` を拒否し、既存フォロワーレコードも即座に削除します。

---

## 6. 安全なサーバー退役手順（2 段階遷移）

将来サーバーを閉じる際、リモートサーバー側にゾンビアカウントを残さないため、管理 CLI の 2 段階退役コマンド（`--confirm-origin` 必須）を使用します。

> **なぜ 2 段階が必要か？**
> いきなりアクターを `410 Gone` に切り替えてから `Delete(Actor)` を送ると、受信側サーバーが HTTP 署名を検証するための公開鍵を取得できず `401` で棄却されるためです。また、`Tombstone` には Misskey 互換のため `formerType` を付与しません。

### 共通環境変数

```bash
export APP_ORIGIN="https://solilu.example.com"
export DATABASE_URL="$(gcloud secrets versions access latest --secret=solilu-database-url --project="${GCP_PROJECT_ID}")"
export APP_ENCRYPTION_KEY="$(gcloud secrets versions access latest --secret=solilu-encryption-key --project="${GCP_PROJECT_ID}")"
```

### Step 1: ドライラン確認

```bash
NODE_ENV=development pnpm cli decommission --phase 1 --confirm-origin "${APP_ORIGIN}" --dry-run
```

### Step 2: Phase 1（`deleting` 遷移 & `Delete(Actor)` 配送）

未送信の非 `Delete` タスクを整理し、新規 `Follow` を停止したうえで、**`200 Person` と公開鍵の返却を維持したまま**全連合先へ `Delete(Actor)` を配送します：

```bash
NODE_ENV=development pnpm cli decommission --phase 1 --confirm-origin "${APP_ORIGIN}"
```

### Step 3: 10〜30 分待機後、Phase 2（`tombstoned` 遷移）

全配送の完了と待機時間（10〜30 分）の経過後に Phase 2 を実行します。Actor・Note・Inbox が `410 Gone`（`Tombstone`）に切り替わり、NodeInfo はユーザー数 0・投稿数 0 を返すようになります：

```bash
NODE_ENV=development pnpm cli decommission --phase 2 --confirm-origin "${APP_ORIGIN}"
```

Phase 2 完了後、しばらく `410 Gone` を返し続けたのちに Cloud Run / GCS / Neon DB / GCP プロジェクトを削除して終了します。
