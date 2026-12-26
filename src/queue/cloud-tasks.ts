import { CloudTasksClient, type protos } from "@google-cloud/tasks";
import type {
  MessageQueue,
  MessageQueueEnqueueOptions,
  MessageQueueListenOptions,
} from "@fedify/fedify";
import { OAuth2Client } from "google-auth-library";
import type { AppConfig } from "../config.js";

export interface CloudTasksQueueConfig {
  projectId: string;
  location: string;
  queueName: string;
  workerUrl: string;
  serviceAccountEmail: string;
  audience: string;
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

  constructor(cfg: CloudTasksQueueConfig, client?: CloudTasksClient) {
    this.#cfg = cfg;
    this.#client = client ?? new CloudTasksClient();
    this.#queuePath = this.#client.queuePath(
      cfg.projectId,
      cfg.location,
      cfg.queueName,
    );
  }

  async enqueue(message: unknown, options?: MessageQueueEnqueueOptions): Promise<void> {
    const payload = Buffer.from(JSON.stringify(message), "utf8").toString("base64");

    let scheduleTime: protos.google.protobuf.ITimestamp | undefined;
    if (options?.delay) {
      const delayMs =
        typeof options.delay.total === "function"
          ? options.delay.total({ unit: "millisecond" })
          : 0;
      if (delayMs > 0) {
        const targetMs = Date.now() + delayMs;
        scheduleTime = {
          seconds: Math.floor(targetMs / 1000),
          nanos: Math.floor((targetMs % 1000) * 1_000_000),
        };
      }
    }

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

    await this.#client.createTask({
      parent: this.#queuePath,
      task,
    });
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

export function createCloudTasksQueueFromConfig(config: AppConfig): CloudTasksMessageQueue {
  const workerUrl = `${config.APP_ORIGIN}/internal/tasks/fedify`;
  return new CloudTasksMessageQueue({
    projectId: config.GCP_PROJECT_ID!,
    location: config.GCP_LOCATION!,
    queueName: config.CLOUD_TASKS_QUEUE!,
    workerUrl,
    serviceAccountEmail: config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL!,
    audience: config.CLOUD_TASKS_AUDIENCE ?? workerUrl,
  });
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
