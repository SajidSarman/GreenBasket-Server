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
import { sendSuccess } from './utils/apiResponse.js';

export interface StripeAppConfig {
  secretKey: string;
  webhookSecret: string;
}

export interface AppOptions extends UserRouterOptions {
  categoryRepository?: CategoryRouterOptions['repository'];
  storeRepository?: StoreRouterOptions['repository'];
  productRepository?: ProductRouterOptions['repository'];
  cartService?: CartRouterOptions['service'];
  orderService?: OrderRouterOptions['service'];
  paymentService?: PaymentService;
  stripe?: StripeAppConfig;
  analyticsRepository?: AnalyticsRouterOptions['repository'];
  adminRepository?: AdminRouterOptions['repository'];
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

  app.use(cors());
  if (paymentService) {
    app.post(
      '/api/v1/webhooks/stripe',
      express.raw({ type: '*/*', limit: '1mb' }),
      createStripeWebhookHandler(paymentService),
    );
  }
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok' });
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
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
