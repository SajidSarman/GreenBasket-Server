import type {
  AuthenticatedUser,
  VerifiedUserIdentity,
} from '../modules/user/user.types.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      authIdentity?: VerifiedUserIdentity;
    }
  }
}

export {};
