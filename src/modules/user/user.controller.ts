import type { RequestHandler } from 'express';
import { User } from './user.model.js';
import type { UserRole, UserStatus } from './user.types.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';

export interface UserProfile {
  name: string;
  email: string;
  photoUrl: string | null;
  role: UserRole;
  status: UserStatus;
}

export interface UserProfileUpdate {
  name?: string;
  photoUrl?: string | null;
}

export interface UserProfileRepository {
  findProfileById(id: string): Promise<UserProfile | null>;
  updateActiveProfileById(
    id: string,
    updates: UserProfileUpdate,
  ): Promise<UserProfile | null>;
}

const userProfileRepository: UserProfileRepository = {
  async findProfileById(id) {
    const user = await User.findById(id)
      .select('name email photoUrl role status')
      .lean()
      .exec();

    return user
      ? {
          name: user.name,
          email: user.email,
          photoUrl: user.photoUrl ?? null,
          role: user.role,
          status: user.status,
        }
      : null;
  },
  async updateActiveProfileById(id, updates) {
    const user = await User.findOneAndUpdate(
      { _id: id, status: 'active' },
      { $set: updates },
      { new: true, runValidators: true },
    )
      .select('name email photoUrl role status')
      .lean()
      .exec();

    return user
      ? {
          name: user.name,
          email: user.email,
          photoUrl: user.photoUrl ?? null,
          role: user.role,
          status: user.status,
        }
      : null;
  },
};

function parseProfileUpdate(body: unknown): UserProfileUpdate | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }

  const fields = body as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (
    keys.length === 0 ||
    keys.some((key) => key !== 'name' && key !== 'photoUrl')
  ) {
    return null;
  }

  const updates: UserProfileUpdate = {};

  if ('name' in fields) {
    if (
      typeof fields.name !== 'string' ||
      fields.name.trim().length === 0 ||
      fields.name.trim().length > 100
    ) {
      return null;
    }
    updates.name = fields.name.trim();
  }

  if ('photoUrl' in fields) {
    if (fields.photoUrl === null) {
      updates.photoUrl = null;
    } else if (
      typeof fields.photoUrl === 'string' &&
      fields.photoUrl.trim().length > 0 &&
      fields.photoUrl.trim().length <= 2048
    ) {
      try {
        const photoUrl = fields.photoUrl.trim();
        const url = new URL(photoUrl);
        if (
          (url.protocol !== 'http:' && url.protocol !== 'https:') ||
          url.username.length > 0 ||
          url.password.length > 0
        ) {
          return null;
        }
        updates.photoUrl = photoUrl;
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  return updates;
}

export function createGetCurrentUser(
  repository: UserProfileRepository = userProfileRepository,
): RequestHandler {
  return async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    const profile = await repository.findProfileById(userId);
    if (!profile) {
      sendError(res, 404, 'NOT_FOUND', 'The user profile was not found.');
      return;
    }

    sendSuccess(res, profile);
  };
}

export function createPatchCurrentUser(
  repository: UserProfileRepository = userProfileRepository,
): RequestHandler {
  return async (req, res) => {
    const userId = req.authUser?.id;
    if (!userId) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    const updates = parseProfileUpdate(req.body);
    if (!updates) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Provide only a valid name and/or photoUrl.',
      );
      return;
    }

    const profile = await repository.updateActiveProfileById(userId, updates);
    if (!profile) {
      sendError(
        res,
        403,
        'FORBIDDEN',
        'Only active users may update their profile.',
      );
      return;
    }

    sendSuccess(res, profile);
  };
}
