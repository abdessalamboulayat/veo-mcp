import { GenerateVideoRequest, OperationStatus } from '../models.js';

export interface VideoGenerationClient {
  submit(generateVideoRequest: GenerateVideoRequest): Promise<{ name: string }>;
  getStatus(name: string): Promise<OperationStatus>;
  download(videoUri: string, destPath: string): Promise<void>;
}
