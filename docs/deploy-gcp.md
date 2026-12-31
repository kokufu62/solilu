# 本番環境構築ガイド（Google Cloud + Neon）

`solilu` を **Google Cloud Run（ゼロスケール）+ Cloud Tasks + Cloud Storage（GCS）+ Neon PostgreSQL** の最小コスト構成で本番公開する手順です。

---

## 想定する Google Cloud 構成

`solilu` は個人運用でのランニングコストを抑えつつ ActivityPub の非同期配信・大容量動画アップロード・秘密鍵保護を安全に満たすため、常時起動ワーカーを持たない**ゼロスケール構成**を標準としています。

```text
  Browser (Viewer / Admin)                Remote Fediverse Servers
     │               │                       │           ▲
     │ Direct PUT    │ HTTPS                 │ HTTPS     │ ActivityPub
     │ (>20 MiB)     │ (Web UI / Passkey)    │ (Inbox)   │ (HTTP Signatures)
     │               │                       │           │
┌────┼───────────────┼───────────────────────┼───────────┼───────────────────┐
│    │ Google Cloud  │                       │           │                   │
│    │               ▼                       ▼           │                   │
│    │   ┌──────────────────────────────────────────┐    │                   │
│    │   │ Cloud Run Service (solilu)               │────┘                   │
│    │   │  min=0 / max=3 / 1 vCPU / 512 MiB        │───▶ Cloud Logging      │
│    │   │  SA: solilu-run                          │     (Structured JSON)  │
│    │   │  - Web UI / ActivityPub Inbox & Outbox   │                        │
│    │   │  - POST /internal/tasks/fedify           │◀─── Secret Manager     │
│    │   └────┬────────────▲──────────────┬─────────┘      - DATABASE_URL    │
│    │        │            │              │                - ENCRYPTION_KEY  │
│    │   Save │         Enqueue /         │ TLS                              │
│    │   media│         OIDC Push         │               Cloud Build &      │
│    │        │       (solilu-tasks)      │              Artifact Registry   │
│    ▼        ▼            ▼              │               (Container Image)  │
│  ┌──────────────┐  ┌─────────────────┐  │                                  │
│  │ Cloud Storage│  │ Cloud Tasks     │  │                                  │
│  │ (GCS Bucket) │  │ solilu-delivery │  │                                  │
│  │ Public Media │  │ 10 retries/12h  │  │                                  │
│  └──────────────┘  └─────────────────┘  │                                  │
└─────────────────────────────────────────┼──────────────────────────────────┘
                                          │ (Connection Pooling)
                                          ▼
                            ┌──────────────────────────┐
                            │ Neon PostgreSQL          │
                            │ - Posts / Settings / Keys│
                            │ - Followers / Likes      │
                            │ - Fedify KV (offload)    │
                            └──────────────────────────┘
```

### 各コンポーネントの役割と設定方針

| コンポーネント | リソース例（既定値） | 役割・設計ポイント |
| --- | --- | --- |
| **Cloud Run** | サービス `solilu`（`min-instances=0`, `max-instances=3`, `1 vCPU`, `512 MiB`） | Web UI・ActivityPub エンドポイント・内部ワーカー（`/internal/tasks/fedify`）を単一コンテナで処理。アクセスがない時間はゼロスケールし、カスタムドメインの HTTPS 証明書は Google マネージドで自動発行・更新されます。 |
| **Cloud Tasks** | キュー `solilu-delivery`（最大 10 回・10 秒〜12 時間指数バックオフ） | ActivityPub の外部配送を Web 処理から分離し、専用サービスアカウント（`solilu-tasks`）の OIDC トークン付きで Cloud Run 内部エンドポイントへプッシュ配送します。70 KiB 超の長文ジョブは自動的に Fedify KV（PostgreSQL）へオフロードします。 |
| **Cloud Storage (GCS)** | 公開バケット `solilu-media-...`（Uniform Bucket-Level Access） | アップロード済みの画像・動画・ポスター画像を保存・公開配信します。`APP_ORIGIN` からの `PUT` / `OPTIONS` CORS を設定し、20 MiB 超の動画はブラウザから GCS へ直接アップロード（Cloud Run の 32 MiB リクエスト制限を回避）します。 |
| **Secret Manager** | `solilu-database-url` / `solilu-encryption-key` | DB 接続文字列とマスター暗号鍵の 2 件のみを保管します。アクターの RSA / Ed25519 秘密鍵はマスター鍵で AES-256-GCM 暗号化して PostgreSQL に保存します。 |
| **IAM（サービスアカウント）** | 実行用 `solilu-run` / 配信呼び出し用 `solilu-tasks` | 実行用 SA に `roles/storage.objectAdmin`（対象バケット限定）・`roles/cloudtasks.enqueuer`・`roles/secretmanager.secretAccessor`（対象シークレット限定）・`solilu-tasks` への `roles/iam.serviceAccountUser` のみを付与する最小権限構成です。 |
| **Cloud Build & Artifact Registry** | Docker リポジトリ `solilu` | コンテナイメージのビルドと保管に使用します。 |
| **Cloud Logging** | Cloud Run 標準出力（構造化 JSON） | 本番環境では LogTape が単一行 JSON ログを出力し、severity やカテゴリで検索しやすく保ちます。 |
| **Neon PostgreSQL（外部）** | マネージド PostgreSQL（Connection Pooling） | アクター・暗号化済み署名鍵・投稿・フォロワー・匿名いいねハッシュ・Fedify KV ストアを保管します。Cloud SQL を常時起動する代わりに外部マネージド PostgreSQL を使うことで固定費を抑えます。 |

> **コストと安全装置の考え方**:
> 個人規模のアクセスであれば、Cloud Run・Cloud Tasks・Secret Manager・Neon は無料枠〜ごく少額に収まりやすい構成です。想定外のトラフィックやスパイクに備え、Cloud Run の `--max-instances=3` に加えて Google Cloud の**請求アラート**と **Cloud Run Budget Spend Caps** の設定を必須としています。

---

## 事前準備チェックリスト

作業前に以下を決めておきます。

1. **本番ドメインの確定（最重要）**
   - ActivityPub の仕様上、**ドメインとユーザー名（`@username@your-domain.example`）は一度連合を始めると後から変更できません**。
   - 独自ドメインの**サブドメイン**（例: `solilu.example.com`）を使うのがおすすめです。DNS に CNAME レコードを 1 件追加するだけで Cloud Run のマネージド SSL 証明書（自動発行・自動更新）を利用できます。
2. **必要なアカウント・ツール**
   - Google Cloud アカウント（請求先アカウント有効化済み）と `gcloud` CLI（認証済み）
   - [Neon](https://neon.tech/) アカウント（Free プランで運用可能）
   - Node.js 22+ / pnpm（初回 `pnpm cli init` をローカルから実行するために使用）

---

## Step 1: Google Cloud プロジェクトと API の準備

既存プロジェクトに同居させることも可能ですが、請求・予算上限・権限の分離や将来のクリーンな削除のため、**専用の GCP プロジェクトを新規作成する**ことをおすすめします。

```bash
export GCP_PROJECT_ID="solilu-your-unique-id"
export GCP_REGION="us-central1"

# 1. 新規プロジェクトを作成
gcloud projects create "${GCP_PROJECT_ID}" --name="solilu"

# 2. 請求先アカウント ID を確認して紐づけ
gcloud billing accounts list --format="table(name,displayName,open)"
gcloud billing projects link "${GCP_PROJECT_ID}" --billing-account="<YOUR_BILLING_ACCOUNT_ID>"

# 3. 必要な API を有効化
gcloud services enable \
  run.googleapis.com \
  cloudtasks.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  storage.googleapis.com \
  --project="${GCP_PROJECT_ID}"
```

> **ヒント**: 既存のデフォルト設定（`gcloud config`）を書き換えず、`--project="${GCP_PROJECT_ID}"` を明示指定して進めると他プロジェクトへの誤操作を防げます。

---

## Step 2: Neon（PostgreSQL）の作成

1. [Neon Console](https://console.neon.tech/) にサインインし、**Create a project** をクリックします。
2. 以下を設定して作成します：
   - **Project name**: `solilu`（任意）
   - **Postgres version**: 最新の安定版（デフォルトのままで OK）
   - **Region**: Cloud Run（`us-central1`）に近い米国リージョン（例: `AWS US East 2 (Ohio)`、`AWS US East 1 (N. Virginia)`、または選択可能なら GCP `us-central1`）
   - 追加機能（Neon Auth / Data API 等を尋ねる **"What else does your app need?"** 画面）はすべて不要のため、**未選択のまま Skip / 続行**します。
3. 作成後、ダッシュボードの **Connect** を開き、**Connection pooling を ON**（ホスト名に `-pooler` が付く URL）にした接続文字列（`postgresql://...`）をコピーします。

---

## Step 3: Secret Manager へシークレットを登録

`solilu` が本番環境で Secret Manager から読み込むシークレットは次の 2 つです：

- `solilu-encryption-key`: DB に保存するアクター秘密鍵（RSA / Ed25519）の暗号化および匿名いいねの HMAC-SHA256 計算に使用する 32 バイトマスター鍵
- `solilu-database-url`: Neon PostgreSQL の接続文字列

### 1. マスター暗号鍵の生成・登録

```bash
openssl rand -hex 32 | tr -d '\n' | \
  gcloud secrets create solilu-encryption-key \
    --project="${GCP_PROJECT_ID}" \
    --replication-policy=automatic \
    --data-file=-
```

### 2. PostgreSQL 接続文字列の登録

シェル履歴にパスワードを残さないため、`read -rsp` を使って入力します：

```bash
read -rsp 'DATABASE_URL: ' DB_URL && echo
printf '%s' "$DB_URL" | gcloud secrets create solilu-database-url \
  --project="${GCP_PROJECT_ID}" \
  --replication-policy=automatic \
  --data-file=-
unset DB_URL
```

`Created version [1] of the secret [solilu-database-url].` と表示されれば完了です。

---

## Step 4: Cloud Run / Cloud Tasks / GCS のデプロイ

リポジトリルートで `infra/deploy-gcp.sh` を実行します。

```bash
chmod +x infra/deploy-gcp.sh

GCP_PROJECT_ID="${GCP_PROJECT_ID}" \
GCP_REGION="us-central1" \
APP_ORIGIN="https://solilu.example.com" \
GCS_BUCKET_NAME="solilu-media-your-unique-name" \
./infra/deploy-gcp.sh
```

このスクリプトは以下を自動で構築します：

- Artifact Registry リポジトリ（`solilu`）
- サービスアカウント（Cloud Run 実行用 `solilu-run`、Cloud Tasks 呼び出し用 `solilu-tasks`）と最小権限 IAM
- GCS バケット（公開閲覧設定 ＋ `APP_ORIGIN` からの大容量動画 PUT 用 CORS 設定）
- Cloud Tasks キュー（`solilu-delivery`、指数バックオフ最大 10 回・最大 12 時間遅延）
- Cloud Build によるコンテナビルド＆Cloud Run デプロイ（`min-instances=0`, `max-instances=3`, `memory=512Mi`）

完了すると `Service URL: https://solilu-xxxx.us-central1.run.app` が表示されます。

> **補足**: 同一 GCP プロジェクト内に複数インスタンス（例: メイン用 `solilu` とサブ用 `solilu-sub`）を並立させたい場合は、`SERVICE_NAME` / `CLOUD_TASKS_QUEUE` / `DATABASE_URL_SECRET` / `ENCRYPTION_KEY_SECRET` / `GCS_BUCKET_NAME` / `APP_ORIGIN` を環境変数で分けて実行できます。

---

## Step 5: 本番 DB マイグレーション確認

`solilu` はサーバー起動時および `pnpm cli` 実行時に Drizzle マイグレーション（`dbCtx.migrate()`）を自動適用します。デプロイ直後に接続確認も兼ねてローカルから明示適用する場合は以下を実行します：

```bash
DATABASE_URL="$(gcloud secrets versions access latest --secret=solilu-database-url --project="${GCP_PROJECT_ID}")" \
  pnpm run db:migrate
```

`Migrations complete.` と出れば完了です。

---

## Step 6: カスタムドメインと DNS / SSL 設定

### 1. ドメイン所有権の確認（初回のみ）

すでに Google Search Console 等で所有権確認済みか確認します：

```bash
gcloud domains list-user-verified --project="${GCP_PROJECT_ID}"
```

対象ドメインが表示されない場合は、以下で所有権確認（DNS への TXT レコード追加）を行います：

```bash
gcloud domains verify example.com --project="${GCP_PROJECT_ID}"
```

### 2. Cloud Run カスタムドメインマッピングを作成

```bash
gcloud beta run domain-mappings create \
  --service=solilu \
  --domain=solilu.example.com \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}"
```

出力された DNS レコード情報（サブドメインの場合は通常以下）を、お使いの DNS サービス（Squarespace / Cloudflare / Route 53 等）に登録します：

| 項目 | 値 |
| --- | --- |
| **ホスト / Name** | サブドメイン名（例: `solilu`） |
| **タイプ / Type** | `CNAME` |
| **データ / Value** | `ghs.googlehosted.com.`（※ 末尾ドット不可の DNS UI なら `ghs.googlehosted.com`） |

### 3. SSL 証明書の発行完了を確認

DNS 反映後、Google 側で SSL 証明書が自動発行されます（完了通知メールは届かないため、10〜20 分後にコマンドまたはブラウザで確認します）：

```bash
gcloud beta run domain-mappings describe \
  --domain=solilu.example.com \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}" \
  --format="yaml(status.conditions)"
```

`type: CertificateProvisioned` と `type: Ready` がどちらも `status: 'True'` になれば HTTPS 公開完了です。

---

## Step 7: 初回アクター作成と Passkey 登録

本番の `DATABASE_URL` と `APP_ENCRYPTION_KEY`（**必ず Secret Manager に登録した本番値を使用**）を指定して `pnpm cli init` を 1 回だけ実行します。

```bash
NODE_ENV=development \
APP_ORIGIN="https://solilu.example.com" \
DATABASE_URL="$(gcloud secrets versions access latest --secret=solilu-database-url --project="${GCP_PROJECT_ID}")" \
APP_ENCRYPTION_KEY="$(gcloud secrets versions access latest --secret=solilu-encryption-key --project="${GCP_PROJECT_ID}")" \
pnpm cli init --username yourname --lang ja --timezone Asia/Tokyo
```

- `--username` は ASCII 英数字と `_` のみ使用でき、**公開後は変更不可**です。
- `--display-name` / `--site-name` / `--contact-email` は省略可能です（あとから管理画面で自由に変更できます）。
- 出力されたワンタイムセットアップ URL（`https://solilu.example.com/admin/setup?token=...`、有効期限 30 分）をブラウザで開き、Passkey を登録してログインします。

> **重要**: 誤ってローカル `.env` のダミー `APP_ENCRYPTION_KEY` で `init` してしまうと、本番 Cloud Run が秘密鍵を復号できなくなります。必ず上記のように Secret Manager から `solilu-encryption-key` を取得して渡してください。

---

## Step 8: 予算上限ガードの設定（強く推奨）

想定外のトラフィックや課金スパイクを防ぐため、Google Cloud Console で以下の 2 つを設定しておきます：

1. **請求アラート**: 「お支払い → 予算とアラート」で月次予算（例: 月額 $5 等）と通知メールを設定。
2. **Cloud Run の Budget Spend Caps（または上限設定）**: Cloud Run の予算上限による自動保護を有効化（あわせて `infra/deploy-gcp.sh` 側でも `--max-instances=3` を設定済み）。

---

## Step 9: 公開後の動作確認チェックリスト

1. **基本エンドポイント確認**:
   ```bash
   curl -sS "https://solilu.example.com/.well-known/webfinger?resource=acct:yourname@solilu.example.com"
   curl -sS "https://solilu.example.com/nodeinfo/2.1"
   curl -sS -I "https://solilu.example.com/users/yourname/followers"   # 403 Forbidden を確認
   ```
   > **補足**: Cloud Run の `/healthz` は環境により Google Frontend 側で処理される場合があるため、外形疎通確認には `/` や `/.well-known/nodeinfo` を使用してください。
2. **管理画面・メディア投稿確認**:
   - Passkey でログインし、フローティング投稿モーダルからテキスト・文字装飾・CW・画像・動画（MP4 / WebM、20 MiB 超の動画も含む）の投稿と再生を確認。
   - `/admin` でサイト名・サーバーアイコン / PWA アプリアイコン・外観・フォロー受付ポリシー・いいね数表示設定を確認。
   - `/admin` の「高度な設定 → Passkey」から予備端末の Passkey をもう 1 つ追加しておくと端末紛失時も安全です。
3. **実 Fediverse 連合確認**:
   - Mastodon や Misskey から `@yourname@solilu.example.com` を検索・フォロー（またはプロフィールカードのリモートフォロー導線からフォロー）し、設定した受付ポリシーどおりに承認されること、`solilu` からの新規投稿・自己ツリー・画像・動画・編集（※ Mastodon 等 `Update(Note)` 対応サーバーのみ反映）・削除・アンフォローが正常に届くことを確認。
   - 外部からのリプライや DM は保存・表示されず `202 Accepted` で破棄されること、いいね／絵文字リアクションは設定に応じて匿名カウントのみ集計されること（誰がいいねしたかやリモート絵文字画像は保存・表示されない）を確認。

日常のアップデート・ログ確認・退役手順は [運用・アップデート・退役ガイド](./operations.md) を参照してください。
