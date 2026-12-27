#!/usr/bin/env bash
# Provision & deploy solilu on Google Cloud (Architecture Option A: Cloud Run + Cloud Tasks + GCS + External PostgreSQL/Neon)
set -euo pipefail

: "${GCP_PROJECT_ID:?Set GCP_PROJECT_ID}"
: "${GCP_REGION:=us-central1}"
: "${SERVICE_NAME:=solilu}"
: "${APP_ORIGIN:?Set APP_ORIGIN (e.g. https://solilu.example, CANNOT be changed after launch)}"
: "${GCS_BUCKET_NAME:?Set GCS_BUCKET_NAME (globally unique bucket name)}"
: "${CLOUD_TASKS_QUEUE:=solilu-delivery}"
: "${DATABASE_URL_SECRET:=solilu-database-url}"
: "${ENCRYPTION_KEY_SECRET:=solilu-encryption-key}"

RUN_SA="${SERVICE_NAME}-run@${GCP_PROJECT_ID}.iam.gserviceaccount.com"
TASKS_SA="${SERVICE_NAME}-tasks@${GCP_PROJECT_ID}.iam.gserviceaccount.com"
REPO_NAME="${SERVICE_NAME}"
IMAGE="${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/${REPO_NAME}/${SERVICE_NAME}:latest"

echo "==> Enabling required Google Cloud APIs..."
gcloud services enable \
  run.googleapis.com \
  cloudtasks.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  storage.googleapis.com \
  --project="${GCP_PROJECT_ID}"

echo "==> Creating Artifact Registry repository (if needed)..."
gcloud artifacts repositories describe "${REPO_NAME}" \
  --location="${GCP_REGION}" --project="${GCP_PROJECT_ID}" >/dev/null 2>&1 || \
gcloud artifacts repositories create "${REPO_NAME}" \
  --repository-format=docker \
  --location="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}"

echo "==> Creating Service Accounts..."
gcloud iam service-accounts describe "${RUN_SA}" --project="${GCP_PROJECT_ID}" >/dev/null 2>&1 || \
gcloud iam service-accounts create "${SERVICE_NAME}-run" \
  --display-name="solilu Cloud Run runtime" \
  --project="${GCP_PROJECT_ID}"

gcloud iam service-accounts describe "${TASKS_SA}" --project="${GCP_PROJECT_ID}" >/dev/null 2>&1 || \
gcloud iam service-accounts create "${SERVICE_NAME}-tasks" \
  --display-name="solilu Cloud Tasks invoker" \
  --project="${GCP_PROJECT_ID}"

echo "==> Creating GCS media bucket (if needed)..."
if ! gcloud storage buckets describe "gs://${GCS_BUCKET_NAME}" --project="${GCP_PROJECT_ID}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${GCS_BUCKET_NAME}" \
    --location="${GCP_REGION}" \
    --uniform-bucket-level-access \
    --project="${GCP_PROJECT_ID}"
  gcloud storage buckets add-iam-policy-binding "gs://${GCS_BUCKET_NAME}" \
    --member="allUsers" \
    --role="roles/storage.objectViewer"
fi

gcloud storage buckets add-iam-policy-binding "gs://${GCS_BUCKET_NAME}" \
  --member="serviceAccount:${RUN_SA}" \
  --role="roles/storage.objectAdmin"

echo "==> Configuring GCS CORS for direct large-video uploads from ${APP_ORIGIN}..."
CORS_FILE="$(mktemp)"
cat > "${CORS_FILE}" <<EOF
[
  {
    "origin": ["${APP_ORIGIN}"],
    "method": ["PUT", "OPTIONS"],
    "responseHeader": ["Content-Type", "Content-Range", "X-Goog-Resumable"],
    "maxAgeSeconds": 3600
  }
]
EOF
gcloud storage buckets update "gs://${GCS_BUCKET_NAME}" \
  --cors-file="${CORS_FILE}" \
  --project="${GCP_PROJECT_ID}"
rm -f "${CORS_FILE}"

echo "==> Creating Cloud Tasks queue (${CLOUD_TASKS_QUEUE})..."
gcloud tasks queues describe "${CLOUD_TASKS_QUEUE}" \
  --location="${GCP_REGION}" --project="${GCP_PROJECT_ID}" >/dev/null 2>&1 || \
gcloud tasks queues create "${CLOUD_TASKS_QUEUE}" \
  --location="${GCP_REGION}" \
  --max-attempts=10 \
  --min-backoff=10s \
  --max-backoff=43200s \
  --max-concurrent-dispatches=20 \
  --max-dispatches-per-second=10 \
  --project="${GCP_PROJECT_ID}"

echo "==> Granting IAM roles..."
gcloud projects add-iam-policy-binding "${GCP_PROJECT_ID}" \
  --member="serviceAccount:${RUN_SA}" \
  --role="roles/cloudtasks.enqueuer" >/dev/null

gcloud iam service-accounts add-iam-policy-binding "${TASKS_SA}" \
  --member="serviceAccount:${RUN_SA}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${GCP_PROJECT_ID}" >/dev/null

for SECRET in "${DATABASE_URL_SECRET}" "${ENCRYPTION_KEY_SECRET}"; do
  gcloud secrets add-iam-policy-binding "${SECRET}" \
    --member="serviceAccount:${RUN_SA}" \
    --role="roles/secretmanager.secretAccessor" \
    --project="${GCP_PROJECT_ID}" >/dev/null
done

echo "==> Building container image via Cloud Build..."
gcloud builds submit --tag "${IMAGE}" --project="${GCP_PROJECT_ID}" .

echo "==> Deploying Cloud Run Service (scale-to-zero, min-instances=0)..."
gcloud run deploy "${SERVICE_NAME}" \
  --image="${IMAGE}" \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}" \
  --service-account="${RUN_SA}" \
  --allow-unauthenticated \
  --min-instances=0 \
  --max-instances=3 \
  --cpu=1 \
  --memory=512Mi \
  --set-env-vars="NODE_ENV=production,APP_ORIGIN=${APP_ORIGIN},QUEUE_BACKEND=cloud-tasks,GCP_PROJECT_ID=${GCP_PROJECT_ID},GCP_LOCATION=${GCP_REGION},CLOUD_TASKS_QUEUE=${CLOUD_TASKS_QUEUE},CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL=${TASKS_SA},CLOUD_TASKS_AUDIENCE=${APP_ORIGIN}/internal/tasks/fedify,MEDIA_BACKEND=gcs,GCS_BUCKET_NAME=${GCS_BUCKET_NAME},TRUST_PROXY=true" \
  --set-secrets="DATABASE_URL=${DATABASE_URL_SECRET}:latest,APP_ENCRYPTION_KEY=${ENCRYPTION_KEY_SECRET}:latest"

echo "==> Deployment complete!"
echo "Next steps:"
echo "  1. Map your custom domain (${APP_ORIGIN}) to Cloud Run service '${SERVICE_NAME}'."
echo "  2. Configure Google Cloud Billing Budget Alert AND Cloud Run Budget Spend Caps (see infra/README.md)."
echo "  3. Run 'pnpm cli init --username <name>' against your production DATABASE_URL to initialize keys & Passkey."
