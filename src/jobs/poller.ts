import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { VideoGenerationClient } from '../veo/videoGenerationClient.js';
import type { JobStore } from './store.js';
import { MockVideoClient } from '../veo/mockVideoClient.js';

type ActiveExecution = ReturnType<JobStore['listActive']>[number];

export interface PollerOptions {
  outputDir: string;
  intervalMs?: number;
  maxConsecutiveErrors?: number;
}

export class JobPoller {
  private timer?: NodeJS.Timeout;
  private stopped = true;
  private inFlight: Promise<void> = Promise.resolve();
  private readonly errorCounts = new Map<number, number>();
  private readonly intervalMs: number;
  private readonly maxErrors: number;
  private readonly outputDir: string;

  constructor(
    private readonly store: JobStore,
    private readonly client: VideoGenerationClient | MockVideoClient,
    options: PollerOptions,
  ) {
    this.outputDir = options.outputDir;
    this.intervalMs = options.intervalMs ?? 10_000;
    this.maxErrors = options.maxConsecutiveErrors ?? 5;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  /** Stops scheduling and waits for the current tick to finish. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.inFlight;
  }

  /** One pass over all active executions. Public so tests can call it directly. */
  async tick(): Promise<void> {
    for (const job of this.store.listActive()) {
      if (this.stopped) return;
      await this.processOne(job);
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.tick().finally(() => this.schedule(this.intervalMs));
    }, delayMs);
  }

  private async processOne(job: ActiveExecution): Promise<void> {
    const { executionId, operationId } = job;

    if (!operationId) {
      this.store.markFailed(executionId, 'Active execution has no operation id', false);
      return;
    }

    try {
      const status = await this.client.getStatus(operationId);

      if (status.state === 'running') {
        this.errorCounts.delete(executionId);
        return;
      }
      if (status.state === 'failed') {
        this.store.markFailed(executionId, status.reason, status.retryable);
        return;
      }

      // Succeeded at Veo. Also reached when resuming an execution left in "downloading".
      this.store.markDownloading(executionId); // returns false if already downloading, fine
      const dest = join(this.outputDir, `execution-${executionId}.mp4`);
      if (!(await exists(dest))) {
        await this.client.download(status.videoUri ?? '', dest);
      }
      this.store.markCompleted(executionId, dest);
      this.errorCounts.delete(executionId);
    } catch (err) {
      this.handleTransientError(executionId, err);
    }
  }

  private handleTransientError(executionId: number, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    const count = (this.errorCounts.get(executionId) ?? 0) + 1;
    this.errorCounts.set(executionId, count);
    console.error(`[poller] execution ${executionId}: ${message} (${count}/${this.maxErrors})`);

    if (count >= this.maxErrors) {
      this.store.markFailed(executionId, `Gave up after ${count} consecutive errors: ${message}`, true);
      this.errorCounts.delete(executionId);
    }
  }
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
