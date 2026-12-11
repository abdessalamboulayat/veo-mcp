import z from 'zod';

export const ASPECT_RATIO = ['16:9', '9:16'] as const;
export const RESOLUTIONS = ['720p', '1080p', '4k'] as const;
export const VEO_MODELS = [
  'veo-3.1-generate-preview',
  'veo-3.1-fast-generate-preview',
  'veo-3.0-generate-001',
  'veo-3.0-fast-generate-001',
  'veo-2.0-generate-001',
] as const;

export const generateVideoShape = {
  prompt: z.string().min(1).describe('Description of the video to generate'),
  aspectRatio: z.enum(ASPECT_RATIO).default('16:9'),
  resolution: z.enum(RESOLUTIONS).default('720p'),
  durationSeconds: z
    .union([z.literal(4), z.literal(6), z.literal(8)])
    .default(8)
    .describe('Video length in seconds. 1080p and 4k require 8.'),
  requestId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Reuse the same value when retrying this exact request, to avoid duplicate paid generations'),
  model: z.enum(VEO_MODELS).default('veo-3.1-generate-preview'),
};

export const generateVideoSchema = z.object(generateVideoShape).refine((v) => v.resolution === '720p' || v.durationSeconds == 8, {
  message: '1080p and 4k require durationSeconds = 8',
  path: ['durationSeconds'],
});

export type GenerateVideoRequest = z.infer<typeof generateVideoSchema>;

export type OperationStatus =
  | { state: 'running' }
  | { state: 'succeded'; videoUri: string | undefined }
  | { state: 'failed'; reason: string; retryable: boolean };

export interface jobInstance {
  id: number;
  idempotency: string;
  requestJson: GenerateVideoRequest;
  model: string;
  createdAt: Date;
}

export interface jobExecution {
  id: number;
  jobInstanceId: number;
  attempt: number;
  operationId: string;
  status: string;
  estimatedCost: number;
  outputPath: string;
  errorReason: string;
  retryable: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  endedAt: string;
}
