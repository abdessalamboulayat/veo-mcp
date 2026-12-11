#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { JobStore } from './jobs/store.js';
import { JobPoller } from './jobs/poller.js';
import { JobService } from './jobs/jobService.js';
import { createServer } from './server.js';
import { VeoClient } from './veo/veoClient.js';
import { MockVideoClient } from './veo/mockVideoClient.js';
import { loadConfig } from './config.js';

const dataDir = process.env.VEO_DATA_DIR ?? join(process.cwd(), 'veo-data');
mkdirSync(join(dataDir, 'outputs'), { recursive: true });

const model = process.env.VEO_MODEL ?? 'veo-3.1-generate-preview';
const client = process.env.VEO_MOCK === '1' ? new MockVideoClient() : new VeoClient(new GoogleGenAI({}), model);
const options = loadConfig();

const store = new JobStore(join(dataDir, 'jobs.db'));
store.flagStuckSubmissions();

const poller = new JobPoller(store, client, {
  outputDir: join(dataDir, 'outputs'),
  intervalMs: process.env.VEO_MOCK === '1' ? 2_000 : 10_000,
});
poller.start();

const server = createServer(
  new JobService(store, client, model, { limits: options.limits, priceOverrideUsdPerSecond: options.priceOverrideUsdPerSecond }),
);
await server.connect(new StdioServerTransport());

const shutdown = async () => {
  await poller.stop();
  store.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
