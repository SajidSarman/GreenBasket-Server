import cors from 'cors';
import express from 'express';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { createCategoryRouter } from './modules/category/category.route.js';
import type { CategoryRouterOptions } from './modules/category/category.route.js';
import { createStoreRouter } from './modules/store/store.route.js';
import type { StoreRouterOptions } from './modules/store/store.route.js';
import { createProductRouter } from './modules/product/product.route.js';
import type { ProductRouterOptions } from './modules/product/product.route.js';
import { createCartRouter } from './modules/cart/cart.route.js';
import type { CartRouterOptions } from './modules/cart/cart.route.js';
import { createOrderRouter } from './modules/order/order.route.js';
import type { OrderRouterOptions } from './modules/order/order.route.js';
import { createUserRouter } from './modules/user/user.route.js';
import type { UserRouterOptions } from './modules/user/user.route.js';
import { createPaymentRouter } from './modules/payment/payment.route.js';
import { createStripeWebhookHandler } from './modules/payment/payment.controller.js';
import type { PaymentService } from './modules/payment/payment.service.js';
import { createStripePaymentService } from './modules/payment/payment.service.js';
import { createAnalyticsRouter } from './modules/analytics/analytics.route.js';
import type { AnalyticsRouterOptions } from './modules/analytics/analytics.route.js';
import { createAdminRouter } from './modules/admin/admin.route.js';
import type { AdminRouterOptions } from './modules/admin/admin.route.js';
import { createUploadRouter } from './modules/upload/upload.route.js';
import { createImgbbClient } from './modules/upload/imgbb.client.js';
import { createImageUploadService } from './modules/upload/upload.service.js';
import type { ImageUploadService } from './modules/upload/upload.service.js';
import { createAssistantRouter } from './modules/assistant/assistant.route.js';
import { createGeminiClient } from './modules/assistant/gemini.client.js';
import { createAssistantService } from './modules/assistant/assistant.service.js';
import type { AssistantService } from './modules/assistant/assistant.service.js';
import { connectDatabase } from './config/db.js';
import {
  DEFAULT_GEMINI_MODEL,
  getAssistantConfig,
  getEnvironmentConfig,
  getStripeConfig,
  getUploadConfig,
} from './config/env.js';
import type { RateLimiter } from './utils/rateLimiter.js';
import { sendSuccess } from './utils/apiResponse.js';

export interface StripeAppConfig {
  secretKey: string;
  webhookSecret: string;
}

export interface ImgbbAppConfig {
  apiKey: string;
}

export interface GeminiAppConfig {
  apiKey: string;
  model?: string;
}

export interface AppOptions extends UserRouterOptions {
  categoryRepository?: CategoryRouterOptions['repository'];
  storeRepository?: StoreRouterOptions['repository'];
  productRepository?: ProductRouterOptions['repository'];
  cartService?: CartRouterOptions['service'];
  orderService?: OrderRouterOptions['service'];
  paymentService?: PaymentService;
  paymentRateLimiter?: RateLimiter;
  stripe?: StripeAppConfig;
  corsOrigins?: string[];
  ensureDatabase?: () => Promise<void>;
  analyticsRepository?: AnalyticsRouterOptions['repository'];
  adminRepository?: AdminRouterOptions['repository'];
  uploadService?: ImageUploadService;
  imgbb?: ImgbbAppConfig;
  uploadRateLimiter?: RateLimiter;
  assistantService?: AssistantService;
  gemini?: GeminiAppConfig;
  assistantRateLimiter?: RateLimiter;
}

export function createApp(options?: AppOptions): express.Express {
  const app = express();
  const paymentService = options?.paymentService ??
    (options?.stripe
      ? createStripePaymentService({
          secretKey: options.stripe.secretKey,
          webhookSecret: options.stripe.webhookSecret,
          authBaseUrl: options.authBaseUrl,
        })
      : undefined);
  const uploadService = options?.uploadService ??
    (options?.imgbb
      ? createImageUploadService({
          provider: createImgbbClient({ apiKey: options.imgbb.apiKey }),
        })
      : undefined);
  const assistantService = options?.assistantService ??
    (options?.gemini
      ? createAssistantService({
          provider: createGeminiClient({
            apiKey: options.gemini.apiKey,
            model: options.gemini.model ?? DEFAULT_GEMINI_MODEL,
          }),
        })
      : undefined);

  const allowedCorsOrigins = options?.corsOrigins ?? (options ? [options.authBaseUrl] : []);
  app.use(cors({
    origin: allowedCorsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Stripe-Signature'],
  }));
  if (options?.ensureDatabase) {
    const ensureDatabase = options.ensureDatabase;
    app.use((_req, _res, next) => {
      void ensureDatabase().then(
        () => next(),
        (error: unknown) => next(error),
      );
    });
  }
  if (paymentService) {
    app.post(
      '/api/v1/webhooks/stripe',
      express.raw({ type: '*/*', limit: '1mb' }),
      createStripeWebhookHandler(paymentService),
    );
  }
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok', database: 'connected' });
  });

  if (options) {
    app.use('/api/v1/users', createUserRouter(options));
    app.use(createCategoryRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.categoryRepository
        ? { repository: options.categoryRepository }
        : {}),
    }));
    app.use(createStoreRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.storeRepository ? { repository: options.storeRepository } : {}),
    }));
    app.use(createProductRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.productRepository
        ? { repository: options.productRepository }
        : {}),
    }));
    app.use(createCartRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.cartService ? { service: options.cartService } : {}),
    }));
    app.use(createOrderRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.orderService ? { service: options.orderService } : {}),
      ...(paymentService ? { stripeCancellation: paymentService } : {}),
    }));
    if (paymentService) {
      app.use('/api/v1/payments', createPaymentRouter({
        authBaseUrl: options.authBaseUrl,
        ...(options.findUserBySubject
          ? { findUserBySubject: options.findUserBySubject }
          : {}),
        service: paymentService,
        ...(options.paymentRateLimiter
          ? { rateLimiter: options.paymentRateLimiter }
          : {}),
      }));
    }
    app.use(createAnalyticsRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.analyticsRepository
        ? { repository: options.analyticsRepository }
        : {}),
    }));
    app.use(createAdminRouter({
      authBaseUrl: options.authBaseUrl,
      ...(options.findUserBySubject
        ? { findUserBySubject: options.findUserBySubject }
        : {}),
      ...(options.adminRepository
        ? { repository: options.adminRepository }
        : {}),
    }));
    if (uploadService) {
      app.use('/api/v1/uploads', createUploadRouter({
        authBaseUrl: options.authBaseUrl,
        ...(options.findUserBySubject
          ? { findUserBySubject: options.findUserBySubject }
          : {}),
        service: uploadService,
        ...(options.uploadRateLimiter
          ? { rateLimiter: options.uploadRateLimiter }
          : {}),
      }));
    }
    if (assistantService) {
      app.use('/api/v1/assistant', createAssistantRouter({
        authBaseUrl: options.authBaseUrl,
        ...(options.findUserBySubject
          ? { findUserBySubject: options.findUserBySubject }
          : {}),
        service: assistantService,
        ...(options.assistantRateLimiter
          ? { rateLimiter: options.assistantRateLimiter }
          : {}),
      }));
    }
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();

let runtimeAppPromise: Promise<express.Express> | undefined;

function getRuntimeApp(): Promise<express.Express> {
  if (!runtimeAppPromise) {
    runtimeAppPromise = Promise.resolve()
      .then(() => {
        const config = getEnvironmentConfig();
        const stripe = getStripeConfig();
        const upload = getUploadConfig();
        const assistant = getAssistantConfig();

        return createApp({
          authBaseUrl: config.betterAuthBaseUrl,
          stripe,
          imgbb: { apiKey: upload.imgbbApiKey },
          gemini: {
            apiKey: assistant.geminiApiKey,
            model: assistant.geminiModel,
          },
          ensureDatabase: () => connectDatabase(config.mongoUri),
        });
      })
      .catch((error: unknown) => {
        runtimeAppPromise = undefined;
        throw error;
      });
  }

  return runtimeAppPromise;
}

const serverlessApp = express();
serverlessApp.use((req, res, next) => {
  void getRuntimeApp().then(
    (runtimeApp) => {
      runtimeApp(req, res, next);
    },
    (error: unknown) => {
      if (
        error instanceof Error &&
        (error.message.startsWith('Missing required environment variable') ||
          error.message.startsWith('Invalid environment variable'))
      ) {
        console.error(error.message);
      } else {
        console.error('Server initialization failed');
      }
      next(new Error('Server initialization failed'));
    },
  );
});
serverlessApp.use(errorHandler);

export default serverlessApp;
