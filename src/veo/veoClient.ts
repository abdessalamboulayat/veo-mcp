import { mkdir, rename, stat } from 'node:fs/promises';
import { GenerateVideosOperation, GoogleGenAI, Video } from '@google/genai';
import { GenerateVideoRequest, OperationStatus } from '../models.js';
import { VideoGenerationClient } from './videoGenerationClient.js';
import { dirname } from 'node:path';

export class VeoClient implements VideoGenerationClient {
  constructor(
    private readonly ai: GoogleGenAI,
    private readonly model: string,
  ) {}

  async submit(request: GenerateVideoRequest): Promise<{ name: string }> {
    const operation = await this.ai.models.generateVideos({
      model: this.model,
      prompt: request.prompt,
      config: {
        aspectRatio: request.aspectRatio,
        durationSeconds: request.durationSeconds,
        resolution: request.resolution,
      },
    });

    if (!operation.name) {
      throw new Error('Veo accepted the request but returned no operation name');
    }

    return { name: operation.name };
  }

  async getStatus(name: string): Promise<OperationStatus> {
    const operation = new GenerateVideosOperation();
    operation.name = name;

    const op = await this.ai.operations.getVideosOperation({ operation: operation });

    if (!op.done) {
      return { state: 'running' };
    }

    if (op.error) {
      return {
        state: 'failed',
        reason: String(op.error['message'] ?? 'Unknown Veo error'),
        retryable: false,
      };
    }

    const videoUri = operation.response?.generatedVideos?.[0]?.video?.uri;

    if (!videoUri) {
      return {
        state: 'failed',
        reason: 'Operation finished without a video (possibly filtered by safety checks)',
        retryable: false,
      };
    }

    return { state: 'succeeded', videoUri };
  }

  async download(videoUri: string, destPath: string): Promise<void> {
    await mkdir(dirname(destPath), { recursive: true });

    const tmpPath = `${destPath}.part`;

    const file: Video = { uri: videoUri };
    await this.ai.files.download({ file, downloadPath: tmpPath });

    const { size } = await stat(tmpPath);

    if (size === 0) {
      throw new Error('Downloaded file is empty');
    }

    await rename(tmpPath, destPath);
  }
}
