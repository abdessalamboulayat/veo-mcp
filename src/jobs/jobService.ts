import { randomUUID } from 'node:crypto';
import { generateVideoSchema } from '../veo/models.js';
import type { VideoGenerationClient } from '../veo/videoGenerationClient.js';
import type { JobStore } from './store.js';

/** True only when the provider clearly rejected the request, so nothing was billed. */
function classifyRejection(err: unknown): { reason: string; retryable: boolean } | null {
  const status = (err as { status?: number })?.status;
  const reason = err instanceof Error ? err.message : String(err);
  if (typeof status !== 'number') return null; // network error, timeout: ambiguous
  if (status === 429) return { reason, retryable: true };
  if (status >= 400 && status < 500 && status !== 408) return { reason, retryable: false };
  return null; // 5xx and 408: ambiguous
}

export class JobService {
  constructor(
    private readonly store: JobStore,
    private readonly client: VideoGenerationClient,
    private readonly model: string,
  ) {}

  async generateVideo(input: unknown) {
    const { requestId, ...request } = generateVideoSchema.parse(input);
    const key = requestId ?? randomUUID();

    const { executionId, created } = this.store.createJob(key, request, this.model);
    if (!created) return this.store.getJobStatus(key); // duplicate: never resubmit

    try {
      const { name } = await this.client.submit(request);
      this.store.markRunning(executionId, name);
    } catch (err) {
      const rejection = classifyRejection(err);
      if (rejection) {
        this.store.markFailed(executionId, rejection.reason, rejection.retryable);
      } else {
        this.store.markNeedsReview(
          executionId,
          `Submission outcome unknown, check your Veo usage before retrying: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return this.store.getJobStatus(key);
  }

  getJob(jobId: string) {
    return this.store.getJobStatus(jobId);
  }
}
