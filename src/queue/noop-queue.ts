import type {
  MessageQueue,
  MessageQueueEnqueueOptions,
  MessageQueueListenOptions,
} from "@fedify/fedify";
import { getAppLogger } from "../logging.js";

const logger = getAppLogger("queue");

/**
 * No-op MessageQueue for QUEUE_BACKEND=none (standalone / federation-disabled deployments
 * that run without Cloud Tasks or an in-memory delivery queue).
 */
export class NoopMessageQueue implements MessageQueue {
  readonly nativeRetrial = true;

  async enqueue(_message: unknown, _options?: MessageQueueEnqueueOptions): Promise<void> {
    logger.warn("Dropped ActivityPub queue message because QUEUE_BACKEND=none");
  }

  async enqueueMany(_messages: readonly unknown[], _options?: MessageQueueEnqueueOptions): Promise<void> {
    logger.warn("Dropped ActivityPub batch queue messages because QUEUE_BACKEND=none");
  }

  async listen(
    _handler: (message: unknown) => Promise<void> | void,
    options?: MessageQueueListenOptions,
  ): Promise<void> {
    if (!options?.signal) return;
    if (options.signal.aborted) return;
    await new Promise<void>((resolve) => {
      options.signal!.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}
