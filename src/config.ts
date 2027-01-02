import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_ORIGIN: z
    .string()
    .url("APP_ORIGIN must be a valid URL such as https://your-domain.example")
    .transform((val) => new URL(val).origin),
  DATABASE_URL: z.string().min(1).default("pglite://./data/pglite"),
  APP_ENCRYPTION_KEY: z
    .string()
    .trim()
    .min(32, "APP_ENCRYPTION_KEY must be at least 32 characters (64 hex chars recommended)"),
  QUEUE_BACKEND: z.enum(["local", "cloud-tasks", "none"]).default("local"),
  GCP_PROJECT_ID: z.string().optional(),
  GCP_LOCATION: z.string().optional(),
  CLOUD_TASKS_QUEUE: z.string().optional(),
  CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL: z.string().optional(),
  CLOUD_TASKS_AUDIENCE: z.string().url().optional(),
  MEDIA_BACKEND: z.enum(["local", "gcs"]).default("local"),
  LOCAL_MEDIA_DIR: z.string().default("./data/media"),
  GCS_BUCKET_NAME: z.string().optional(),
  GCS_PUBLIC_BASE_URL: z.string().url().optional(),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ALLOW_INSECURE_LOCAL_COOKIES: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SKIP_SIGNATURE_VERIFICATION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ALLOW_PRIVATE_ADDRESS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(env);

  if (parsed.QUEUE_BACKEND === "cloud-tasks") {
    if (
      !parsed.GCP_PROJECT_ID ||
      !parsed.GCP_LOCATION ||
      !parsed.CLOUD_TASKS_QUEUE ||
      !parsed.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL
    ) {
      throw new Error(
        "Cloud Tasks requires GCP_PROJECT_ID, GCP_LOCATION, CLOUD_TASKS_QUEUE, and CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL",
      );
    }
  }
  if (parsed.MEDIA_BACKEND === "gcs" && !parsed.GCS_BUCKET_NAME) {
    throw new Error("GCS media backend requires GCS_BUCKET_NAME");
  }

  if (parsed.NODE_ENV === "production") {
    if (!parsed.APP_ORIGIN.startsWith("https://")) {
      throw new Error("In production, APP_ORIGIN must use https://");
    }
    if (parsed.ALLOW_INSECURE_LOCAL_COOKIES) {
      throw new Error("ALLOW_INSECURE_LOCAL_COOKIES cannot be true in production");
    }
    if (parsed.SKIP_SIGNATURE_VERIFICATION) {
      throw new Error("SKIP_SIGNATURE_VERIFICATION cannot be true in production");
    }
    if (parsed.ALLOW_PRIVATE_ADDRESS) {
      throw new Error("ALLOW_PRIVATE_ADDRESS cannot be true in production");
    }
    if (
      parsed.DATABASE_URL.startsWith("pglite://") ||
      parsed.DATABASE_URL === "memory"
    ) {
      throw new Error("In production, DATABASE_URL must point to PostgreSQL");
    }
    if (parsed.QUEUE_BACKEND !== "cloud-tasks" && parsed.QUEUE_BACKEND !== "none") {
      throw new Error(
        "In production, QUEUE_BACKEND must be 'cloud-tasks' or 'none' (in-memory queue is forbidden)",
      );
    }
  }

  return parsed;
}

/**
 * Returns whether ActivityPub federation is effectively enabled for this instance.
 * When QUEUE_BACKEND is "none", federation is always treated as disabled even if DB has true.
 */
export function isFederationActive(
  federationEnabled: boolean,
  config: Pick<AppConfig, "QUEUE_BACKEND">,
): boolean {
  return config.QUEUE_BACKEND !== "none" && federationEnabled;
}
