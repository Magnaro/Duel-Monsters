import { RATE_LIMIT_MAX_RPS } from '@yugi/shared';

interface QueuedTask<T> {
  fn: () => Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

/**
 * Strict sliding-window rate limiter + FIFO queue + in-flight key deduplication.
 * Guarantees that at most `maxPerSecond` (default 15) tasks start within any 1000ms window.
 * Excess tasks wait in FIFO order until slots open up.
 */
export class RateLimitedQueue {
  private readonly maxPerSecond: number;
  private readonly windowMs: number;
  private readonly startTimestamps: number[] = [];
  private readonly queue: Array<QueuedTask<unknown>> = [];
  private readonly inFlightByKey = new Map<string, Promise<unknown>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pumping = false;

  constructor(maxPerSecond: number = RATE_LIMIT_MAX_RPS, windowMs = 1000) {
    this.maxPerSecond = maxPerSecond;
    this.windowMs = windowMs;
  }

  enqueue<T>(fn: () => Promise<T>, dedupeKey?: string): Promise<T> {
    if (dedupeKey) {
      const existing = this.inFlightByKey.get(dedupeKey);
      if (existing) return existing as Promise<T>;
    }

    const promise = new Promise<T>((resolve, reject) => {
      this.queue.push({
        fn,
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      this.pump();
    });

    if (dedupeKey) {
      this.inFlightByKey.set(dedupeKey, promise);
      promise.finally(() => {
        this.inFlightByKey.delete(dedupeKey);
      }).catch(() => {});
    }

    return promise;
  }

  getPendingCount(): number {
    return this.queue.length;
  }

  getRecordedTimestampsSnapshot(): number[] {
    return [...this.startTimestamps];
  }

  private pruneOldTimestamps(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.startTimestamps.length > 0 && this.startTimestamps[0] <= cutoff) {
      this.startTimestamps.shift();
    }
  }

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const now = Date.now();
        this.pruneOldTimestamps(now);

        if (this.startTimestamps.length < this.maxPerSecond) {
          const task = this.queue.shift()!;
          this.startTimestamps.push(now);
          Promise.resolve()
            .then(() => task.fn())
            .then(task.resolve, task.reject);
        } else {
          // Wait until the oldest timestamp in the current 1000ms window expires (+2ms safety margin)
          const waitMs = Math.max(5, this.startTimestamps[0] + this.windowMs - now + 2);
          if (!this.timer) {
            this.timer = setTimeout(() => {
              this.timer = null;
              this.pump();
            }, waitMs);
          }
          break;
        }
      }
    } finally {
      this.pumping = false;
    }
  }
}
