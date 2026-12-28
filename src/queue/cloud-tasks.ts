import { CloudTasksClient, type protos } from "@google-cloud/tasks";
import type {
  KvKey,
  KvStore,
  MessageQueue,
  MessageQueueEnqueueOptions,
  MessageQueueListenOptions,
} from "@fedify/fedify";
import { OAuth2Client } from "google-auth-library";
import { Temporal } from "temporal-polyfill";
import { uuidv7 } from "uuidv7";
import type { AppConfig } from "../config.js";

// Google Cloud Tasks limits total HTTP task size to 100 KB; offload larger JSON payloads to KvStore.
// 70 KiB stays safely below 100 KB even under base64 REST encoding overhead (~93.3 KiB).
export const CLOUD_TASKS_INLINE_LIMIT_BYTES = 70 * 1024;
const TASK_PAYLOAD_KV_PREFIX = ["solilu", "task-payload"] as const;
const TASK_PAYLOAD_TTL_DAYS = 7;
const SAFE_PAYLOAD_REF_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export interface OffloadedTaskPayloadRef {
  __soliluTaskPayloadRef: string;
}

export function isOffloadedTaskPayloadRef(value: unknown): value is OffloadedTaskPayloadRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "__soliluTaskPayloadRef") return false;
  const ref = (value as { __soliluTaskPayloadRef?: unknown }).__soliluTaskPayloadRef;
  return typeof ref === "string" && SAFE_PAYLOAD_REF_REGEX.test(ref);
}

export function getTaskPayloadKvKey(refId: string): KvKey {
  return [...TASK_PAYLOAD_KV_PREFIX, refId];
}

export interface CloudTasksQueueConfig {
  projectId: string;
  location: string;
  queueName: string;
  workerUrl: string;
  serviceAccountEmail: string;
  audience: string;
}

export interface CloudTasksQueueOptions {
  kv?: KvStore;
  inlineLimitBytes?: number;
}

/**
 * Fedify MessageQueue adapter backed by Google Cloud Tasks (Architecture Option A).
 * Tasks are pushed to POST /internal/tasks/fedify authenticated with a Google OIDC token.
 */
export class CloudTasksMessageQueue implements MessageQueue {
  readonly nativeRetrial = false;
  readonly nativeDeduplication = false;
  readonly atomicEnqueueMany = false;

  readonly #client: CloudTasksClient;
  readonly #cfg: CloudTasksQueueConfig;
  readonly #queuePath: string;
  readonly #kv?: KvStore;
  readonly #inlineLimitBytes: number;

  constructor(
    cfg: CloudTasksQueueConfig,
    client?: CloudTasksClient,
    options: CloudTasksQueueOptions = {},
  ) {
    this.#cfg = cfg;
    this.#client = client ?? new CloudTasksClient();
    this.#kv = options.kv;
    this.#inlineLimitBytes = options.inlineLimitBytes ?? CLOUD_TASKS_INLINE_LIMIT_BYTES;
    this.#queuePath = this.#client.queuePath(
      cfg.projectId,
      cfg.location,
      cfg.queueName,
    );
  }

  async enqueue(message: unknown, options?: MessageQueueEnqueueOptions): Promise<void> {
    let delayMs = 0;
    let scheduleTime: protos.google.protobuf.ITimestamp | undefined;
    if (options?.delay) {
      delayMs =
        typeof options.delay.total === "function"
          ? Math.max(0, options.delay.total({ unit: "millisecond" }))
          : 0;
      if (delayMs > 0) {
        const targetMs = Date.now() + delayMs;
        scheduleTime = {
          seconds: Math.floor(targetMs / 1000),
          nanos: Math.floor((targetMs % 1000) * 1_000_000),
        };
      }
    }

    const rawJson = JSON.stringify(message);
    let bodyJson = rawJson;
    let offloadedKvKey: KvKey | null = null;

    if (Buffer.byteLength(rawJson, "utf8") > this.#inlineLimitBytes && this.#kv) {
      const refId = uuidv7();
      offloadedKvKey = getTaskPayloadKvKey(refId);
      const ttlMs = TASK_PAYLOAD_TTL_DAYS * 24 * 60 * 60 * 1000 + Math.ceil(delayMs);
      await this.#kv.set(offloadedKvKey, message, {
        ttl: Temporal.Duration.from({ milliseconds: ttlMs }),
      });
      const envelope: OffloadedTaskPayloadRef = { __soliluTaskPayloadRef: refId };
      bodyJson = JSON.stringify(envelope);
    }

    const payload = Buffer.from(bodyJson, "utf8").toString("base64");

    const task: protos.google.cloud.tasks.v2.ITask = {
      httpRequest: {
        httpMethod: "POST",
        url: this.#cfg.workerUrl,
        headers: {
          "Content-Type": "application/json",
        },
        body: payload,
        oidcToken: {
          serviceAccountEmail: this.#cfg.serviceAccountEmail,
          audience: this.#cfg.audience,
        },
      },
      ...(scheduleTime ? { scheduleTime } : {}),
    };

    try {
      await this.#client.createTask({
        parent: this.#queuePath,
        task,
      });
    } catch (err) {
      if (offloadedKvKey && this.#kv) {
        await this.#kv.delete(offloadedKvKey).catch(() => {});
      }
      throw err;
    }
  }

  /**
   * Cloud Tasks pushes directly to the Cloud Run HTTP endpoint (/internal/tasks/fedify),
   * so listen() is a no-op and Federation is configured with manuallyStartQueue: true.
   */
  async listen(
    _handler: (message: unknown) => Promise<void> | void,
    options?: MessageQueueListenOptions,
  ): Promise<void> {
    if (options?.signal) {
      await new Promise<void>((resolve) => {
        if (options.signal!.aborted) {
          resolve();
          return;
        }
        options.signal!.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }
}

export function createCloudTasksQueueFromConfig(
  config: AppConfig,
  kv?: KvStore,
): CloudTasksMessageQueue {
  const workerUrl = `${config.APP_ORIGIN}/internal/tasks/fedify`;
  return new CloudTasksMessageQueue(
    {
      projectId: config.GCP_PROJECT_ID!,
      location: config.GCP_LOCATION!,
      queueName: config.CLOUD_TASKS_QUEUE!,
      workerUrl,
      serviceAccountEmail: config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL!,
      audience: config.CLOUD_TASKS_AUDIENCE ?? workerUrl,
    },
    undefined,
    { kv },
  );
}

const oauthClient = new OAuth2Client();

export async function verifyCloudTasksOidcRequest(
  authorizationHeader: string | undefined,
  config: AppConfig,
): Promise<boolean> {
  if (!authorizationHeader?.startsWith("Bearer ")) {
    return false;
  }
  const idToken = authorizationHeader.slice("Bearer ".length).trim();
  if (!idToken) return false;

  const expectedAudience =
    config.CLOUD_TASKS_AUDIENCE ?? `${config.APP_ORIGIN}/internal/tasks/fedify`;

  if (!config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL) {
    return false;
  }

  try {
    const ticket = await oauthClient.verifyIdToken({
      idToken,
      audience: expectedAudience,
    });
    const payload = ticket.getPayload();
    if (!payload) return false;
    if (payload.email !== config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL) {
      return false;
    }
    return payload.email_verified === true;
  } catch {
    return false;
  }
}
