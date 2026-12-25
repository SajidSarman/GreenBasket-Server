import 'dotenv/config';
import { createApp } from './app.js';
import { disconnectDatabase, connectDatabase } from './config/db.js';
import {
  getAssistantConfig,
  getEnvironmentConfig,
  getStripeConfig,
  getUploadConfig,
} from './config/env.js';
import type { Server } from 'node:http';

let server: Server | undefined;
let shuttingDown = false;

async function start(): Promise<void> {
  const config = getEnvironmentConfig();
  const stripe = getStripeConfig();
  const upload = getUploadConfig();
  const assistant = getAssistantConfig();

  await connectDatabase(config.mongoUri);

  const app = createApp({
    authBaseUrl: config.betterAuthBaseUrl,
    stripe,
    imgbb: { apiKey: upload.imgbbApiKey },
    gemini: {
      apiKey: assistant.geminiApiKey,
      model: assistant.geminiModel,
    },
  });
  server = app.listen(config.port, () => {
    console.log(`Server listening on port ${config.port}`);
  });
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.log(`Received ${signal}; shutting down gracefully`);

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }

  await disconnectDatabase();
  process.exit(0);
}

process.once('SIGINT', () => {
  void shutdown('SIGINT').catch(() => process.exit(1));
});

process.once('SIGTERM', () => {
  void shutdown('SIGTERM').catch(() => process.exit(1));
});

start().catch((error: unknown) => {
  if (error instanceof Error && error.message.startsWith('Missing required environment variable')) {
    console.error(error.message);
  } else if (error instanceof Error && error.message.startsWith('Invalid environment variable')) {
    console.error(error.message);
  } else {
    console.error('Server startup failed');
  }
  void disconnectDatabase().finally(() => process.exit(1));
});
