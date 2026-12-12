import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { GenerateVideoRequest, OperationStatus } from '../models.js';
import type { VideoGenerationClient } from './videoGenerationClient.js';

export interface MockOptions {
  pollsBeforeDone?: number; // how many getStatus calls return "running"
  failWith?: string; // if set, the operation ends as failed
}

export class MockVideoClient implements VideoGenerationClient {
  private counter = 0;
  private readonly polls = new Map<string, number>();

  constructor(private readonly options: MockOptions = {}) {}

  async submit(_request: GenerateVideoRequest): Promise<{ name: string }> {
    void _request;
    const operationId = `mock-operation-${++this.counter}`;
    this.polls.set(operationId, 0);
    return { name: operationId };
  }

  async getStatus(operationId: string): Promise<OperationStatus> {
    const count = (this.polls.get(operationId) ?? 0) + 1;
    this.polls.set(operationId, count);

    if (count <= (this.options.pollsBeforeDone ?? 2)) return { state: 'running' };
    if (this.options.failWith) {
      return { state: 'failed', reason: this.options.failWith, retryable: false };
    }
    return { state: 'succeeded', videoUri: `mock://${operationId}.mp4` };
  }

  async download(_videoUri: string, destPath: string): Promise<void> {
    await mkdir(dirname(destPath), { recursive: true });
    await writeFile(destPath, 'mock video bytes');
  }
}
