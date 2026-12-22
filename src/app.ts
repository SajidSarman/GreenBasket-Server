import cors from 'cors';
import express from 'express';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { createUserRouter } from './modules/user/user.route.js';
import type { UserRouterOptions } from './modules/user/user.route.js';
import { sendSuccess } from './utils/apiResponse.js';

export function createApp(options?: UserRouterOptions): express.Express {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok' });
  });

  if (options) {
    app.use('/api/v1/users', createUserRouter(options));
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
