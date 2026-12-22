import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import {
  createGetCurrentUser,
  createPatchCurrentUser,
} from './user.controller.js';
import type { UserProfileRepository } from './user.controller.js';

export interface UserRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  profileRepository?: UserProfileRepository;
}

export function createUserRouter({
  authBaseUrl,
  findUserBySubject,
  profileRepository,
}: UserRouterOptions): Router {
  const authOptions = {
    authBaseUrl,
    ...(findUserBySubject ? { findUserBySubject } : {}),
  };
  const authenticateAnyRegisteredUser = createAuthenticate({
    ...authOptions,
    allowInactive: true,
  });
  const authenticateActiveUser = createAuthenticate(authOptions);
  const router = Router();

  router.get(
    '/me',
    authenticateAnyRegisteredUser,
    createGetCurrentUser(profileRepository),
  );
  router.patch(
    '/me',
    authenticateActiveUser,
    createPatchCurrentUser(profileRepository),
  );

  return router;
}
