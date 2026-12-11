import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError } from '../../src/budget/guard.js';
import { JobStore } from '../../src/jobs/store.js';
import type { GenerateVideoRequest } from '../../src/veo/models.js';

const MODEL = 'veo-3.1-fast-generate-preview';
const limits = { perJobUsd: 4, dailyUsd: 5, monthlyUsd: 20 };
const request: GenerateVideoRequest = {
  prompt: 'a cat',
  aspectRatio: '16:9',
  resolution: '720p',
  durationSeconds: 8,
  requestId: undefined,
  model: 'veo-3.1-fast-generate-preview',
};

describe('JobStore', () => {
  let store: JobStore;
  const create = (key: string, cost = 1, lim = limits) => store.createJob(key, request, MODEL, cost, lim);

  beforeEach(() => {
    store = new JobStore(':memory:');
  });
  afterEach(() => {
    store.close();
    vi.useRealTimers();
  });

  describe('createJob', () => {
    it('creates an instance and a first execution in submitting', () => {
      const { created, executionId } = create('k1');
      expect(created).toBe(true);
      expect(store.getJobStatus('k1')).toMatchObject({
        jobId: 'k1',
        executionId,
        attempt: 1,
        status: 'submitting',
        operationId: null,
      });
    });

    it('returns the existing execution for a duplicate key', () => {
      const first = create('k1');
      const second = create('k1');
      expect(second).toEqual({ executionId: first.executionId, created: false });
    });

    it('never budget-checks or double-counts a duplicate', () => {
      create('k1', 1);
      // These limits would reject any new job, but a duplicate must not be re-checked
      const second = store.createJob('k1', request, MODEL, 1, { ...limits, dailyUsd: 0.01 });
      expect(second.created).toBe(false);
      expect(store.spendSummary().todayUsd).toBe(1);
    });
  });

  describe('budget enforcement', () => {
    it('rejects a job over the daily budget and inserts nothing', () => {
      create('k1', 1.6);
      create('k2', 1.6);
      create('k3', 1.6);

      expect(() => create('k4', 1.6)).toThrow(BudgetExceededError);
      expect(store.getJobStatus('k4')).toBeUndefined(); // the transaction rolled back
      expect(store.spendSummary().todayUsd).toBeCloseTo(4.8, 4);
    });

    it('rejects a job over the per-job limit', () => {
      expect(() => create('k1', 4.5)).toThrow(/per-job/);
    });

    it('rejects a job over the monthly budget', () => {
      const lim = { perJobUsd: 4, dailyUsd: 100, monthlyUsd: 6 };
      create('k1', 3, lim);
      create('k2', 3, lim); // exactly 6, allowed
      expect(() => create('k3', 0.5, lim)).toThrow(/monthly/);
    });

    it("doesn't count a job rejected at submission", () => {
      const { executionId } = create('k1', 2);
      store.markFailed(executionId, 'bad prompt', false); // never got an operation id
      expect(store.spendSummary().todayUsd).toBe(0);
    });

    it('counts a job that failed after Veo started it', () => {
      const { executionId } = create('k1', 2);
      store.markRunning(executionId, 'op-1');
      store.markFailed(executionId, 'filtered', false);
      expect(store.spendSummary().todayUsd).toBe(2);
    });

    it('counts a job that needs review, since it may have been billed', () => {
      const { executionId } = create('k1', 2);
      store.markNeedsReview(executionId, 'unknown outcome');
      expect(store.spendSummary().todayUsd).toBe(2);
    });

    it('keeps UTC day and month windows apart', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-03-10T12:00:00Z'));
      create('k1', 2);

      const nextDay = new Date('2026-03-11T01:00:00Z');
      expect(store.spendSummary(nextDay)).toEqual({ todayUsd: 0, monthUsd: 2 });

      const nextMonth = new Date('2026-04-01T00:30:00Z');
      expect(store.spendSummary(nextMonth)).toEqual({ todayUsd: 0, monthUsd: 0 });
    });
  });

  describe('state transitions', () => {
    it('applies markRunning once, from submitting only', () => {
      const { executionId } = create('k1');
      expect(store.markRunning(executionId, 'op-1')).toBe(true);
      expect(store.markRunning(executionId, 'op-2')).toBe(false);
      expect(store.getJobStatus('k1')).toMatchObject({ status: 'running', operationId: 'op-1' });
    });

    it("doesn't let a failure overwrite a completed job", () => {
      const { executionId } = create('k1');
      store.markRunning(executionId, 'op-1');
      store.markDownloading(executionId);
      store.markCompleted(executionId, '/out/1.mp4');

      expect(store.markFailed(executionId, 'late error', true)).toBe(false);
      expect(store.getJobStatus('k1')).toMatchObject({
        status: 'completed',
        outputPath: '/out/1.mp4',
      });
    });

    it('stores the failure reason and retryable flag', () => {
      const { executionId } = create('k1');
      store.markFailed(executionId, 'rate limited', true);
      expect(store.getJobStatus('k1')).toMatchObject({
        status: 'failed',
        errorReason: 'rate limited',
        retryable: true,
      });
    });
  });

  describe('recovery', () => {
    it('flags submissions that never recorded an operation id', () => {
      const stuck = create('stuck');
      const running = create('running');
      store.markRunning(running.executionId, 'op-1');

      expect(store.flagStuckSubmissions()).toBe(1);
      expect(store.getJobStatus('stuck')?.status).toBe('needs_review');
      expect(store.getJobStatus('running')?.status).toBe('running');
      expect(stuck.executionId).not.toBe(running.executionId);
    });

    it('lists only running and downloading executions as active', () => {
      const a = create('a');
      const b = create('b');
      const c = create('c');
      create('d'); // stays submitting
      store.markRunning(a.executionId, 'op-a');
      store.markRunning(b.executionId, 'op-b');
      store.markDownloading(b.executionId);
      store.markRunning(c.executionId, 'op-c');
      store.markFailed(c.executionId, 'x', false);

      const active = store
        .listActive()
        .map((e) => e.status)
        .sort();
      expect(active).toEqual(['downloading', 'running']);
    });
  });
});
