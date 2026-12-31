# Google Cloud デプロイ・運用手順（構成案 A：ゼロスケール最小コスト）

`solilu` を Google Cloud Run + Cloud Tasks + GCS + 外部マネージド PostgreSQL（Neon 無料枠等）で運用するためのクイックリファレンスです。

> より詳しいステップバイステップ解説（GCP プロジェクト作成・Neon 作成・カスタムドメイン / DNS 設定・SSL 証明書確認・動作確認チェックリスト等）は **[docs/deploy-gcp.md](../docs/deploy-gcp.md)** および **[docs/operations.md](../docs/operations.md)** を参照してください。

## 1. 事前準備（必須）

1. **本番ドメインを確定する**（ActivityPub の仕様上、公開後は変更不可）
2. **PostgreSQL（Neon 等）で本番 DB を作成**し、`postgresql://...?sslmode=require` の接続文字列を取得する
3. **Secret Manager にシークレットを登録する**（アクターの RSA / Ed25519 秘密鍵は DB に暗号化保存され、Secret Manager にはマスター暗号鍵のみを置きます）

```bash
# マスター暗号鍵（32バイト hex）を生成して Secret Manager へ登録
openssl rand -hex 32 | tr -d '\n' | \
  gcloud secrets create solilu-encryption-key --data-file=- --project="${GCP_PROJECT_ID}"

# Neon 等の PostgreSQL 接続 URL を登録
printf '%s' 'postgresql://user:pass@ep-xxxx.neon.tech/solilu?sslmode=require' | \
  gcloud secrets create solilu-database-url --data-file=- --project="${GCP_PROJECT_ID}"
```

## 2. デプロイ実行

```bash
chmod +x infra/deploy-gcp.sh
GCP_PROJECT_ID="your-project-id" \
GCP_REGION="us-central1" \
APP_ORIGIN="https://your-domain.example" \
GCS_BUCKET_NAME="solilu-media-your-unique-name" \
./infra/deploy-gcp.sh
```

## 3. 独自ドメインと予算上限ガード（必須設定）

- **独自ドメイン**：Cloud Run のカスタムドメインマッピング（または Cloudflare 等）で `APP_ORIGIN` と完全一致する HTTPS ドメインを割り当ててください。
- **請求アラート ＋ Cloud Run Budget Spend Caps**：
  1. Google Cloud Console の「お支払い → 予算とアラート」で月次予算アラートを作成します。
  2. Cloud Run の **Budget Spend Caps**（予算上限による自動停止）を設定し、予期せぬアクセススパイク時の課金暴走を防止します。

## 4. 初回アクター作成と Passkey 登録

ローカルから本番 `DATABASE_URL` / `APP_ENCRYPTION_KEY` / `APP_ORIGIN` を指定して 1 度だけ実行します（マイグレーションも自動で適用されます）：

```bash
NODE_ENV=development \
APP_ORIGIN="https://your-domain.example" \
DATABASE_URL="$(gcloud secrets versions access latest --secret=solilu-database-url --project="${GCP_PROJECT_ID}")" \
APP_ENCRYPTION_KEY="$(gcloud secrets versions access latest --secret=solilu-encryption-key --project="${GCP_PROJECT_ID}")" \
pnpm cli init --username yourname --lang ja --timezone Asia/Tokyo
```

出力されたワンタイムセットアップ URL（有効期限 30 分）をブラウザで開き、Passkey を登録してログインします。

## 5. サーバーを閉じる場合（2 段階退役手順）

1. **ドライラン確認**：
   ```bash
   NODE_ENV=development pnpm cli decommission --phase 1 --confirm-origin https://your-domain.example --dry-run
   ```
2. **Phase 1（`deleting`）**：公開鍵・`200 Person` を維持したまま全連合先へ `Delete(Actor)`（`formerType` なし `Tombstone`）を送信します。
   ```bash
   NODE_ENV=development pnpm cli decommission --phase 1 --confirm-origin https://your-domain.example
   ```
3. **10〜30 分待機**後、**Phase 2（`tombstoned`）** を実行して `410 Gone` ＆ NodeInfo 0 件へ切り替えます：
   ```bash
   NODE_ENV=development pnpm cli decommission --phase 2 --confirm-origin https://your-domain.example
   ```
