import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError } from '../../src/budget/guard.js';
import { UnknownPriceError } from '../../src/budget/pricing.js';
import { JobService } from '../../src/jobs/jobService.js';
import { JobStore } from '../../src/jobs/store.js';
import type { VideoGenerationClient } from '../../src/veo/videoGenerationClient.js';

const MODEL = 'veo-3.1-fast-generate-preview'; // 720p, 8s = $0.80
const limits = { perJobUsd: 4, dailyUsd: 5, monthlyUsd: 20 };

describe('JobService', () => {
  let store: JobStore;
  let submit: ReturnType<typeof vi.fn>;
  let service: JobService;

  const build = (model = MODEL, lim = limits) => {
    const client: VideoGenerationClient = { submit, getStatus: vi.fn(), download: vi.fn() };
    return new JobService(store, client, model, { limits: lim });
  };

  beforeEach(() => {
    store = new JobStore(':memory:');
    submit = vi.fn().mockResolvedValue({ operationId: 'op-1' });
    service = build();
  });
  afterEach(() => store.close());

  describe('generateVideo', () => {
    it('submits once and returns a running job', async () => {
      const result = await service.generateVideo({ prompt: 'a cat', requestId: 'req-1' });

      expect(submit).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ jobId: 'req-1', status: 'running' });
    });

    it('sends only the video parameters to the client, with defaults applied', async () => {
      await service.generateVideo({ prompt: 'a cat', requestId: 'req-1' });

      expect(submit).toHaveBeenCalledWith({
        prompt: 'a cat',
        aspectRatio: '16:9',
        resolution: '720p',
        durationSeconds: 8,
        model: "veo-3.1-generate-preview"
      });
    });

    it('never resubmits when the same requestId is sent twice', async () => {
      await service.generateVideo({ prompt: 'a cat', requestId: 'req-1' });
      const second = await service.generateVideo({ prompt: 'a cat', requestId: 'req-1' });

      expect(submit).toHaveBeenCalledTimes(1);
      expect(second).toMatchObject({ jobId: 'req-1', status: 'running' });
    });

    it('creates separate jobs when no requestId is given', async () => {
      const a = await service.generateVideo({ prompt: 'a cat' });
      const b = await service.generateVideo({ prompt: 'a cat' });

      expect(submit).toHaveBeenCalledTimes(2);
      expect(a?.jobId).not.toBe(b?.jobId);
    });

    it('rejects invalid input before touching the store or the client', async () => {
      await expect(service.generateVideo({ prompt: 'a cat', resolution: '1080p', durationSeconds: 4 })).rejects.toThrow(
        /1080p and 4k require/,
      );

      expect(submit).not.toHaveBeenCalled();
      expect(store.spendSummary().todayUsd).toBe(0);
    });
  });

  describe('budget', () => {
    it('blocks an over-budget job before submitting', async () => {
      service = build(MODEL, { ...limits, dailyUsd: 0.5 });

      await expect(service.generateVideo({ prompt: 'a cat', requestId: 'r' })).rejects.toThrow(BudgetExceededError);
      expect(submit).not.toHaveBeenCalled();
      expect(service.getJob('r')).toBeUndefined();
    });

    it('blocks a model with no known price', async () => {
      service = build('mystery-model');

      await expect(service.generateVideo({ prompt: 'a cat' })).rejects.toThrow(UnknownPriceError);
      expect(submit).not.toHaveBeenCalled();
    });
  });

  describe('submission errors', () => {
    it("marks a clear rejection as failed and non-retryable, and doesn't count its cost", async () => {
      submit.mockRejectedValue(Object.assign(new Error('bad prompt'), { status: 400 }));

      const result = await service.generateVideo({ prompt: 'a cat', requestId: 'r' });

      expect(result).toMatchObject({
        status: 'failed',
        errorReason: 'bad prompt',
        retryable: false,
      });
      expect(store.spendSummary().todayUsd).toBe(0);
    });

    it('marks a rate limit as failed and retryable', async () => {
      submit.mockRejectedValue(Object.assign(new Error('slow down'), { status: 429 }));

      const result = await service.generateVideo({ prompt: 'a cat', requestId: 'r' });

      expect(result).toMatchObject({ status: 'failed', retryable: true });
    });

    it.each([
      ['a network error with no status', new Error('socket hang up')],
      ['a 503', Object.assign(new Error('unavailable'), { status: 503 })],
      ['a 408 timeout', Object.assign(new Error('timeout'), { status: 408 })],
    ])('flags %s for review instead of failing it', async (_label, error) => {
      submit.mockRejectedValue(error);

      const result = await service.generateVideo({ prompt: 'a cat', requestId: 'r' });

      expect(result).toMatchObject({ status: 'needs_review', retryable: false });
      expect(result?.errorReason).toMatch(/unknown/i);
      expect(store.spendSummary().todayUsd).toBeCloseTo(0.8, 4); // might have been billed
    });
  });

  describe('estimate', () => {
    it('returns the cost without creating anything', () => {
      const result = service.estimate({ prompt: 'a cat' });

      expect(result).toMatchObject({ model: MODEL, estimatedCostUsd: 0.8, allowed: true, reason: null });
      expect(result.remainingUsd.today).toBeCloseTo(5, 4);
      expect(submit).not.toHaveBeenCalled();
      expect(store.spendSummary().todayUsd).toBe(0);
    });

    it("says no, with a reason, when the budget wouldn't allow it", () => {
      service = build(MODEL, { ...limits, dailyUsd: 0.5 });

      const result = service.estimate({ prompt: 'a cat' });

      expect(result.allowed).toBe(false);
      expect(result.reason).toMatch(/daily/);
    });

    it('reflects spend from earlier jobs in the remaining budget', async () => {
      await service.generateVideo({ prompt: 'a cat', requestId: 'r' });

      expect(service.estimate({ prompt: 'a cat' }).remainingUsd.today).toBeCloseTo(4.2, 4);
    });
  });

  describe('getJob', () => {
    it('returns undefined for an unknown job id', () => {
      expect(service.getJob('nope')).toBeUndefined();
    });
  });
});
