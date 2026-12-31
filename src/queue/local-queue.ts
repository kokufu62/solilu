import type {
  MessageQueue,
  MessageQueueEnqueueOptions,
  MessageQueueListenOptions,
} from "@fedify/fedify";

/**
 * Lightweight in-process queue for local development & automated tests.
 * Never used in production (production uses CloudTasksMessageQueue).
 */
export class LocalDevMessageQueue implements MessageQueue {
  readonly nativeRetrial = false;
  readonly nativeDeduplication = false;
  readonly atomicEnqueueMany = false;

  #handler: ((message: unknown) => Promise<void> | void) | null = null;
  readonly #pending: Array<{ message: unknown; runAt: number }> = [];
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly enqueuedMessages: unknown[] = [];
  readonly #autoProcess: boolean;
  readonly #maxRecordedMessages: number;

  constructor(options: { autoProcess?: boolean; maxRecordedMessages?: number } = {}) {
    this.#autoProcess = options.autoProcess ?? true;
    this.#maxRecordedMessages = options.maxRecordedMessages ?? 500;
  }

  async enqueue(message: unknown, options?: MessageQueueEnqueueOptions): Promise<void> {
    this.enqueuedMessages.push(message);
    if (this.enqueuedMessages.length > this.#maxRecordedMessages) {
      this.enqueuedMessages.splice(0, this.enqueuedMessages.length - this.#maxRecordedMessages);
    }
    const delayMs =
      options?.delay && typeof options.delay.total === "function"
        ? options.delay.total({ unit: "millisecond" })
        : 0;

    if (!this.#autoProcess) {
      this.#pending.push({ message, runAt: Date.now() + delayMs });
      return;
    }

    if (this.#handler && delayMs <= 0) {
      // Process asynchronously on next tick to preserve async semantics
      const timer = setTimeout(() => {
        this.#timers.delete(timer);
        void Promise.resolve(this.#handler?.(message)).catch(() => {});
      }, 0);
      this.#timers.add(timer);
      return;
    }

    this.#pending.push({ message, runAt: Date.now() + delayMs });
    if (this.#handler && delayMs > 0) {
      const timer = setTimeout(() => {
        this.#timers.delete(timer);
        void this.drain().catch(() => {});
      }, delayMs);
      this.#timers.add(timer);
    }
  }

  async listen(
    handler: (message: unknown) => Promise<void> | void,
    options?: MessageQueueListenOptions,
  ): Promise<void> {
    this.#handler = handler;
    await this.drain();
    if (options?.signal) {
      await new Promise<void>((resolve) => {
        if (options.signal!.aborted) {
          this.stop();
          resolve();
          return;
        }
        options.signal!.addEventListener(
          "abort",
          () => {
            this.stop();
            resolve();
          },
          { once: true },
        );
      });
    }
  }

  async drain(): Promise<void> {
    if (!this.#handler) return;
    const now = Date.now();
    const ready: unknown[] = [];
    for (let i = this.#pending.length - 1; i >= 0; i--) {
      if (this.#pending[i]!.runAt <= now) {
        ready.unshift(this.#pending[i]!.message);
        this.#pending.splice(i, 1);
      }
    }
    for (const msg of ready) {
      await this.#handler(msg);
    }
  }

  stop(): void {
    for (const timer of this.#timers) {
      clearTimeout(timer);
    }
    this.#timers.clear();
  }
}
