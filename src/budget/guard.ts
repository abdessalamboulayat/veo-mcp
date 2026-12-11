export interface BudgetLimits {
  perJobUsd: number;
  dailyUsd: number;
  monthlyUsd: number;
}
export interface Spend {
  todayUsd: number;
  monthUsd: number;
}

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

const EPS = 1e-9;
const usd = (n: number) => `$${n.toFixed(2)}`;

export function budgetViolation(costUsd: number, spent: Spend, limits: BudgetLimits): string | null {
  if (costUsd > limits.perJobUsd + EPS) {
    return `Estimated cost ${usd(costUsd)} exceeds the per-job limit of ${usd(limits.perJobUsd)}`;
  }
  if (spent.todayUsd + costUsd > limits.dailyUsd + EPS) {
    return `Would exceed the daily budget (${usd(spent.todayUsd)} spent of ${usd(limits.dailyUsd)} today, UTC)`;
  }
  if (spent.monthUsd + costUsd > limits.monthlyUsd + EPS) {
    return `Would exceed the monthly budget (${usd(spent.monthUsd)} spent of ${usd(limits.monthlyUsd)} this month, UTC)`;
  }
  return null;
}

export function assertWithinBudget(costUsd: number, spent: Spend, limits: BudgetLimits): void {
  const violation = budgetViolation(costUsd, spent, limits);
  if (violation) throw new BudgetExceededError(violation);
}
