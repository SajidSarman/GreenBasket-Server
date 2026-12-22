import type { AuthenticatedUser } from '../modules/user/user.types.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

export {};
