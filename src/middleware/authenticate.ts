import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
/// <reference path="../types/express.d.ts" />
import type { RequestHandler } from 'express';
import { User } from '../modules/user/user.model.js';
import type {
  AuthenticatedUserRecord,
  VerifiedUserIdentity,
} from '../modules/user/user.types.js';
import { sendError } from '../utils/apiResponse.js';

export interface AuthenticateOptions {
  authBaseUrl: string;
  allowInactive?: boolean;
  allowUnregistered?: boolean;
  findUserBySubject?: (subject: string) => Promise<AuthenticatedUserRecord | null>;
}

async function findBackendUserBySubject(
  subject: string,
): Promise<AuthenticatedUserRecord | null> {
  const user = await User.findOne({ authSubject: subject })
    .select('_id email role status storeId')
    .lean()
    .exec();

  if (!user) {
    return null;
  }

  return {
    id: user._id.toString(),
    email: user.email,
    role: user.role,
    status: user.status,
    ...(user.storeId ? { storeId: user.storeId.toString() } : {}),
  };
}

export function createAuthenticate({
  authBaseUrl,
  allowInactive = false,
  allowUnregistered = false,
  findUserBySubject = findBackendUserBySubject,
}: AuthenticateOptions): RequestHandler {
  const jwks = createRemoteJWKSet(new URL('/api/auth/jwks', authBaseUrl));

  return async (req, res, next) => {
    const authorization = req.get('authorization');
    const match = authorization?.match(/^Bearer ([^\s]+)$/i);

    if (!match) {
      sendError(res, 401, 'UNAUTHENTICATED', 'A valid bearer token is required.');
      return;
    }

    let identity: VerifiedUserIdentity;
    try {
      const { payload } = await jwtVerify(match[1], jwks, {
        issuer: authBaseUrl,
        audience: authBaseUrl,
        algorithms: ['EdDSA'],
        requiredClaims: ['sub', 'iat', 'exp'],
        maxTokenAge: '15m',
      });

      if (
        typeof payload.sub !== 'string' ||
        payload.sub.length === 0 ||
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        payload.exp - payload.iat > 15 * 60
      ) {
        sendError(res, 401, 'UNAUTHENTICATED', 'The bearer token is invalid.');
        return;
      }

      identity = {
        subject: payload.sub,
        name: payload.name,
        email: payload.email,
        image: payload.image,
      };
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || error instanceof TypeError) {
        sendError(res, 503, 'AUTH_PROVIDER_UNAVAILABLE', 'Authentication verification is temporarily unavailable.');
        return;
      }

      if (
        !(error instanceof errors.JOSEError) ||
        error instanceof errors.JWKSInvalid ||
        error instanceof errors.JWKSMultipleMatchingKeys
      ) {
        next(error);
        return;
      }

      sendError(res, 401, 'UNAUTHENTICATED', 'The bearer token is invalid.');
      return;
    }

    const user = await findUserBySubject(identity.subject);
    if (!user) {
      if (allowUnregistered) {
        req.authIdentity = identity;
        next();
        return;
      }

      sendError(res, 403, 'USER_NOT_REGISTERED', 'No active GreenBasket account is linked to this identity.');
      return;
    }

    if (!allowInactive && user.status !== 'active') {
      const code = user.status === 'pending' && user.role === 'manager'
        ? 'MANAGER_PENDING'
        : user.status === 'pending'
          ? 'ACCOUNT_PENDING'
          : 'USER_DISABLED';
      sendError(res, 403, code, 'This account is not active.');
      return;
    }

    req.authUser = user;
    req.authIdentity = identity;
    next();
  };
}
