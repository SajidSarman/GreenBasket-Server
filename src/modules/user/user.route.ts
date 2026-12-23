import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import {
  createGetCurrentUser,
  createPatchCurrentUser,
  createPostCurrentUser,
} from './user.controller.js';
import type {
  UserOnboardingRepository,
  UserProfileRepository,
} from './user.controller.js';

export interface UserRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  profileRepository?: UserProfileRepository;
  onboardingRepository?: UserOnboardingRepository;
}

export function createUserRouter({
  authBaseUrl,
  findUserBySubject,
  profileRepository,
  onboardingRepository,
}: UserRouterOptions): Router {
  const authOptions = {
    authBaseUrl,
    ...(findUserBySubject ? { findUserBySubject } : {}),
  };
  const authenticateAnyRegisteredUser = createAuthenticate({
    ...authOptions,
    allowInactive: true,
  });
  const authenticateAnyIdentity = createAuthenticate({
    ...authOptions,
    allowInactive: true,
    allowUnregistered: true,
  });
  const authenticateActiveUser = createAuthenticate(authOptions);
  const router = Router();

  router.post(
    '/me',
    authenticateAnyIdentity,
    createPostCurrentUser(onboardingRepository),
  );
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
