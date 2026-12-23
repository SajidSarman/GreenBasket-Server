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
import { sendSuccess } from './utils/apiResponse.js';

export interface AppOptions extends UserRouterOptions {
  categoryRepository?: CategoryRouterOptions['repository'];
  storeRepository?: StoreRouterOptions['repository'];
  productRepository?: ProductRouterOptions['repository'];
  cartService?: CartRouterOptions['service'];
  orderService?: OrderRouterOptions['service'];
}

export function createApp(options?: AppOptions): express.Express {
  const app = express();

  app.use(cors());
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
    }));
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
