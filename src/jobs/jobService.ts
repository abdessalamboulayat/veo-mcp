import { randomUUID } from 'node:crypto';
import { generateVideoSchema } from '../veo/models.js';
import type { VideoGenerationClient } from '../veo/videoGenerationClient.js';
import type { JobStore } from './store.js';
import { estimateCostUsd } from '../budget/pricing.js';
import { BudgetLimits, budgetViolation } from '../budget/guard.js';
import { MockVideoClient } from '../veo/mockVideoClient.js';

/** True only when the provider clearly rejected the request, so nothing was billed. */
function classifyRejection(err: unknown): { reason: string; retryable: boolean } | null {
  const status = (err as { status?: number })?.status;
  const reason = err instanceof Error ? err.message : String(err);
  if (typeof status !== 'number') return null; // network error, timeout: ambiguous
  if (status === 429) return { reason, retryable: true };
  if (status >= 400 && status < 500 && status !== 408) return { reason, retryable: false };
  return null; // 5xx and 408: ambiguous
}

export interface JobServiceOptions {
  limits: BudgetLimits;
  priceOverrideUsdPerSecond?: number;
}

export class JobService {
  constructor(
    private readonly store: JobStore,
    private readonly client: VideoGenerationClient | MockVideoClient,
    private readonly model: string,
    private readonly options: JobServiceOptions,
  ) {}

  async generateVideo(input: unknown) {
    const { requestId, ...request } = generateVideoSchema.parse(input);
    const key = requestId ?? randomUUID();
    const cost = estimateCostUsd(this.model, request, this.options.priceOverrideUsdPerSecond);

    const { executionId, created } = this.store.createJob(key, request, this.model, cost, this.options.limits);
    if (!created) return this.store.getJobStatus(key);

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

  estimate(input: unknown) {
    const { requestId, ...request } = generateVideoSchema.parse(input);
    void requestId;
    const cost = estimateCostUsd(this.model, request, this.options.priceOverrideUsdPerSecond);
    const spent = this.store.spendSummary();
    const { limits } = this.options;
    const reason = budgetViolation(cost, spent, limits);
    return {
      model: this.model,
      estimatedCostUsd: cost,
      allowed: reason === null,
      reason,
      remainingUsd: {
        today: Math.max(0, limits.dailyUsd - spent.todayUsd),
        month: Math.max(0, limits.monthlyUsd - spent.monthUsd),
      },
    };
  }

  getJob(jobId: string) {
    return this.store.getJobStatus(jobId);
  }
}
