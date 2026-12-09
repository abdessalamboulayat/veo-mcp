import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { describe, it, expect, vi, beforeEach, assert, afterEach } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import { VeoClient } from '../../src/veo/veoClient.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function createFakeAi() {
  const mocks = {
    generateVideos: vi.fn(),
    getVideosOperation: vi.fn(),
    download: vi.fn(),
  };
  const ai = {
    models: { generateVideos: mocks.generateVideos },
    operations: { getVideosOperation: mocks.getVideosOperation },
    files: { download: mocks.download },
  } as unknown as GoogleGenAI;
  return { ai, mocks };
}

describe('VeoClient', () => {
  let client: VeoClient;
  let mocks: ReturnType<typeof createFakeAi>['mocks'];

  beforeEach(() => {
    const fake = createFakeAi();
    mocks = fake.mocks;
    client = new VeoClient(fake.ai, 'veo-test-model');
  });

  describe('submit', () => {
    it('maps the request to the SDK call and returns the operation id', async () => {
      mocks.generateVideos.mockResolvedValue({ name: 'operations/abc' });

      const result = await client.submit({
        prompt: 'a cat',
        aspectRatio: '16:9',
        durationSeconds: 8,
        resolution: '720p',
      });

      expect(result).toEqual({ name: 'operations/abc' });
      expect(mocks.generateVideos).toHaveBeenCalledWith({
        model: 'veo-test-model',
        prompt: 'a cat',
        config: { aspectRatio: '16:9', durationSeconds: 8, resolution: '720p' },
      });
    });

    it('submit maps the request to the SDK call and operation name undefined', async () => {
      mocks.generateVideos.mockResolvedValue({ name: undefined });

      await expect(
        client.submit({
          prompt: 'a cat',
          aspectRatio: '16:9',
          resolution: '720p',
          durationSeconds: 8,
        }),
      ).rejects.toThrow('Veo accepted the request but returned no operation name');
    });
  });

  describe('getStatus', () => {
    it('returns running when the operation is not done', async () => {
      mocks.getVideosOperation.mockResolvedValue({ done: false });
      expect(await client.getStatus('op')).toEqual({ state: 'running' });
    });

    it('returns failed when the operation has an error, even if done', async () => {
      mocks.getVideosOperation.mockResolvedValue({ done: true, error: { message: 'video violates rules' } });
      expect(await client.getStatus('op')).toEqual({
        state: 'failed',
        reason: 'video violates rules',
        retryable: false,
      });
    });

    it('returns failed when done without a video', async () => {
      mocks.getVideosOperation.mockResolvedValue({ done: true });
      expect(await client.getStatus('op')).toMatchObject({ state: 'failed', retryable: false });
    });

    it('polls using the stored operation name', async () => {
      mocks.getVideosOperation.mockResolvedValue({ done: false });
      await client.getStatus('operations/abc');
      expect(mocks.getVideosOperation.mock.calls[0]?.[0].operation.name).toBe('operations/abc');
    });

    it('propagates SDK errors instead of reporting a failed job', async () => {
      mocks.getVideosOperation.mockRejectedValue(new Error('network'));
      await expect(client.getStatus('op')).rejects.toThrow('network');
    });
  });

  describe('download', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'veo-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('downloads to a .part file, then renames it to the final path', async () => {
      const dest = join(dir, 'nested', 'video.mp4');
      mocks.download.mockImplementation(async ({ downloadPath }) => writeFile(downloadPath, 'data'));

      await client.download('https://x/v.mp4', dest);

      expect(mocks.download).toHaveBeenCalledWith({ file: { uri: 'https://x/v.mp4' }, downloadPath: `${dest}.part` });
      expect(await readFile(dest, 'utf8')).toBe('data');
      await expect(stat(`${dest}.part`)).rejects.toThrow();
    });

    it('throws and leaves no final file when the download is empty', async () => {
      const dest = join(dir, 'video.mp4');
      mocks.download.mockImplementation(async ({ downloadPath }) => writeFile(downloadPath, ''));

      await expect(client.download('https://x/v.mp4', dest)).rejects.toThrow('Downloaded file is empty');
      await expect(stat(dest)).rejects.toThrow();
    });
  });
});
