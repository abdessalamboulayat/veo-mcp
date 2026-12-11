import type { GenerateVideoRequest } from '../veo/models.js';

type Resolution = GenerateVideoRequest['resolution'];

export const DEFAULT_PRICES: Record<string, Partial<Record<Resolution, number>>> = {
  'veo-3.1-generate-preview': { '720p': 0.4, '1080p': 0.4, '4k': 0.6 },
  'veo-3.1-generate-001': { '720p': 0.4, '1080p': 0.4, '4k': 0.6 },
  'veo-3.1-fast-generate-preview': { '720p': 0.1, '1080p': 0.12, '4k': 0.3 },
  'veo-3.1-lite-generate-preview': { '720p': 0.05, '1080p': 0.08 }, // no 4k
};

export class UnknownPriceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnknownPriceError';
  }
}

export function estimateCostUsd(
  model: string,
  request: Pick<GenerateVideoRequest, 'resolution' | 'durationSeconds'>,
  overrideUsdPerSecond?: number,
): number {
  const perSecond = overrideUsdPerSecond ?? DEFAULT_PRICES[model]?.[request.resolution];
  if (perSecond === undefined) {
    throw new UnknownPriceError(
      `No known price for model "${model}" at ${request.resolution}. ` +
        `Use a supported model/resolution or set VEO_PRICE_PER_SECOND_USD.`,
    );
  }
  return Number((perSecond * request.durationSeconds).toFixed(4));
}
