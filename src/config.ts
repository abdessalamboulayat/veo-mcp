import { join } from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  VEO_DATA_DIR: z.string().optional(),
  VEO_MODEL: z.string().default('veo-3.1-generate-preview'),
  VEO_MOCK: z.string().optional(),
  VEO_NO_SPEND: z.string().optional(),
  VEO_MAX_COST_PER_JOB_USD: z.coerce.number().positive().default(4),
  VEO_DAILY_BUDGET_USD: z.coerce.number().positive().default(5),
  VEO_MONTHLY_BUDGET_USD: z.coerce.number().positive().default(20),
  VEO_PRICE_PER_SECOND_USD: z.coerce.number().positive().optional(),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv) {
  const e = envSchema.parse(env);
  return {
    dataDir: e.VEO_DATA_DIR ?? join(process.cwd(), 'veo-data'),
    model: e.VEO_MODEL,
    mock: e.VEO_MOCK === '1',
    noSpend: argv.includes('--no-spend') || e.VEO_NO_SPEND === '1',
    priceOverrideUsdPerSecond: e.VEO_PRICE_PER_SECOND_USD,
    limits: {
      perJobUsd: e.VEO_MAX_COST_PER_JOB_USD,
      dailyUsd: e.VEO_DAILY_BUDGET_USD,
      monthlyUsd: e.VEO_MONTHLY_BUDGET_USD,
    },
  };
}
