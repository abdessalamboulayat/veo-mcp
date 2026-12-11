import { describe, it, expect } from 'vitest';
import { estimateCostUsd, UnknownPriceError } from '../../src/budget/pricing.js';

describe('estimateCostUsd', () => {
  it('multiplies the per-second rate by the duration', () => {
    expect(estimateCostUsd('veo-3.1-generate-preview', { resolution: '720p', durationSeconds: 8 })).toBe(3.2);
  });

  it('uses the resolution-specific rate', () => {
    expect(estimateCostUsd('veo-3.1-fast-generate-preview', { resolution: '4k', durationSeconds: 6 })).toBe(1.8);
    expect(estimateCostUsd('veo-3.1-lite-generate-preview', { resolution: '1080p', durationSeconds: 4 })).toBeCloseTo(0.32, 4);
  });

  it("fails closed for a resolution the model doesn't offer", () => {
    expect(() => estimateCostUsd('veo-3.1-lite-generate-preview', { resolution: '4k', durationSeconds: 8 })).toThrow(
      UnknownPriceError,
    );
  });

  it('fails closed for an unknown model and names it in the message', () => {
    expect(() => estimateCostUsd('mystery-model', { resolution: '720p', durationSeconds: 8 })).toThrow(/mystery-model/);
  });

  it('lets the override price an unknown model', () => {
    expect(estimateCostUsd('mystery-model', { resolution: '720p', durationSeconds: 8 }, 0.5)).toBe(4);
  });

  it('lets the override win over the table', () => {
    expect(estimateCostUsd('veo-3.1-generate-preview', { resolution: '720p', durationSeconds: 8 }, 0.1)).toBe(0.8);
  });
});
