import { describe, it, expect } from 'vitest';
import { assertWithinBudget, BudgetExceededError, budgetViolation } from '../../src/budget/guard.js';

const limits = { perJobUsd: 4, dailyUsd: 5, monthlyUsd: 20 };
const nothingSpent = { todayUsd: 0, monthUsd: 0 };

describe('budgetViolation', () => {
  it('allows a job under every limit', () => {
    expect(budgetViolation(1, nothingSpent, limits)).toBeNull();
  });

  it('rejects a job over the per-job limit', () => {
    expect(budgetViolation(4.5, nothingSpent, limits)).toMatch(/per-job/);
  });

  it('rejects when the daily budget would be exceeded', () => {
    expect(budgetViolation(1, { todayUsd: 4.5, monthUsd: 4.5 }, limits)).toMatch(/daily/);
  });

  it('rejects when the monthly budget would be exceeded', () => {
    expect(budgetViolation(1, { todayUsd: 0, monthUsd: 19.5 }, limits)).toMatch(/monthly/);
  });

  it('allows a job that lands exactly on a limit', () => {
    expect(budgetViolation(4, nothingSpent, limits)).toBeNull();
    expect(budgetViolation(4, { todayUsd: 1, monthUsd: 1 }, limits)).toBeNull();
  });

  it('tolerates floating point error', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point
    const tight = { perJobUsd: 1, dailyUsd: 0.3, monthlyUsd: 20 };
    expect(budgetViolation(0.2, { todayUsd: 0.1, monthUsd: 0.1 }, tight)).toBeNull();
  });

  it('reports the per-job violation first when several apply', () => {
    expect(budgetViolation(4.5, { todayUsd: 4.9, monthUsd: 19.9 }, limits)).toMatch(/per-job/);
  });
});

describe('assertWithinBudget', () => {
  it('throws BudgetExceededError with the reason', () => {
    expect(() => assertWithinBudget(4.5, nothingSpent, limits)).toThrow(BudgetExceededError);
    expect(() => assertWithinBudget(4.5, nothingSpent, limits)).toThrow(/per-job/);
  });

  it('does nothing when within budget', () => {
    expect(() => assertWithinBudget(1, nothingSpent, limits)).not.toThrow();
  });
});
