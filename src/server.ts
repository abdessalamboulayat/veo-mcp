import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z, ZodError } from 'zod';
import { generateVideoShape } from './veo/models.js';
import type { JobService } from './jobs/jobService.js';

const asText = (value: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
  ...(isError && { isError: true }),
});

export function createServer(service: JobService): McpServer {
  const server = new McpServer({ name: 'veo-mcp', version: '0.1.0' });

  server.registerTool(
    'generate_video',
    {
      description:
        'Starts a Veo video generation and returns immediately with a job id. ' +
        'Generation takes minutes: poll get_job_status with the returned jobId.',
      inputSchema: {
        ...generateVideoShape,
        requestId: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe('Reuse the same value when retrying this exact request, to avoid duplicate paid generations'),
      },
    },
    async (args) => {
      try {
        return asText(await service.generateVideo(args));
      } catch (err) {
        if (err instanceof ZodError) return asText({ error: err.issues }, true);
        return asText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'estimate_cost',
    {
      description:
        'Estimates the cost of a video generation and says whether it fits the configured ' +
        'budget. Free: never calls the paid API and creates no job.',
      inputSchema: generateVideoShape,
    },
    async (args) => {
      try {
        return asText(service.estimate(args));
      } catch (err) {
        return asText({ error: err instanceof Error ? err.message : String(err) }, true);
      }
    },
  );

  server.registerTool(
    'get_job_status',
    {
      description: 'Returns the current status of a video generation job.',
      inputSchema: { jobId: z.string().min(1) },
    },
    async ({ jobId }) => {
      const job = service.getJob(jobId);
      return job ? asText(job) : asText({ error: `Unknown jobId: ${jobId}` }, true);
    },
  );

  return server;
}
