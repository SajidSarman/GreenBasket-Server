import type { RequestHandler } from 'express';
import { User } from './user.model.js';
import type {
  RegistrationRole,
  UserRole,
  UserStatus,
  VerifiedUserIdentity,
} from './user.types.js';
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

export interface UserOnboardingInput extends Omit<UserProfile, 'photoUrl'> {
  authSubject: string;
  photoUrl: string | null;
  role: RegistrationRole;
  status: 'active' | 'pending';
}

export interface UserOnboardingResult {
  profile: UserProfile;
  created: boolean;
}

export interface UserOnboardingRepository {
  findProfileBySubject(subject: string): Promise<UserProfile | null>;
  createProfile(input: UserOnboardingInput): Promise<UserOnboardingResult>;
}

export interface UserProfileRepository {
  findProfileById(id: string): Promise<UserProfile | null>;
  updateActiveProfileById(
    id: string,
    updates: UserProfileUpdate,
  ): Promise<UserProfile | null>;
}

export class EmailAlreadyExistsError extends Error {
  constructor() {
    super('A GreenBasket account already uses this email address.');
    this.name = 'EmailAlreadyExistsError';
  }
}

function toUserProfile(user: {
  name: string;
  email: string;
  photoUrl?: string | null;
  role: UserRole;
  status: UserStatus;
}): UserProfile {
  return {
    name: user.name,
    email: user.email,
    photoUrl: user.photoUrl ?? null,
    role: user.role,
    status: user.status,
  };
}

function isDuplicateKeyError(error: unknown): error is {
  code: number;
  keyPattern?: unknown;
} {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 11000
  ) {
    return false;
  }

  return true;
}

function isDuplicateEmailError(error: unknown): boolean {
  return (
    isDuplicateKeyError(error) &&
    typeof error.keyPattern === 'object' &&
    error.keyPattern !== null &&
    'email' in error.keyPattern
  );
}

async function findOnboardingProfileBySubject(
  subject: string,
): Promise<UserProfile | null> {
  const user = await User.findOne({ authSubject: subject })
    .select('name email photoUrl role status')
    .lean()
    .exec();

  return user ? toUserProfile(user) : null;
}

const userOnboardingRepository: UserOnboardingRepository = {
  findProfileBySubject: findOnboardingProfileBySubject,
  async createProfile(input) {
    try {
      const user = await User.create(input);
      return { profile: toUserProfile(user), created: true };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const existingProfile = await findOnboardingProfileBySubject(
          input.authSubject,
        );
        if (existingProfile) {
          return { profile: existingProfile, created: false };
        }

        if (isDuplicateEmailError(error)) {
          throw new EmailAlreadyExistsError();
        }
      }

      throw error;
    }
  },
};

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
      { returnDocument: 'after', runValidators: true },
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

function parseRegistrationRole(body: unknown): RegistrationRole | null {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !('requestedRole' in body)
  ) {
    return null;
  }

  return body.requestedRole === 'customer' || body.requestedRole === 'manager'
    ? body.requestedRole
    : null;
}

function parseIdentityProfile(
  identity: VerifiedUserIdentity,
): Omit<UserOnboardingInput, 'authSubject' | 'role' | 'status'> | null {
  if (
    typeof identity.name !== 'string' ||
    typeof identity.email !== 'string'
  ) {
    return null;
  }

  const name = identity.name.trim();
  const email = identity.email.trim().toLowerCase();
  if (
    name.length === 0 ||
    name.length > 100 ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return null;
  }

  let photoUrl: string | null = null;
  if (identity.image !== null && identity.image !== undefined) {
    if (typeof identity.image !== 'string') return null;

    const image = identity.image.trim();
    if (image.length > 2048) return null;
    if (image.length > 0) {
      try {
        const url = new URL(image);
        if (
          (url.protocol !== 'http:' && url.protocol !== 'https:') ||
          url.username.length > 0 ||
          url.password.length > 0
        ) {
          return null;
        }
        photoUrl = image;
      } catch {
        return null;
      }
    }
  }

  return { name, email, photoUrl };
}

export function createPostCurrentUser(
  repository: UserOnboardingRepository = userOnboardingRepository,
): RequestHandler {
  return async (req, res) => {
    const identity = req.authIdentity;
    if (!identity) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    const role = parseRegistrationRole(req.body);
    if (!role) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'requestedRole must be customer or manager.',
      );
      return;
    }

    const existingProfile = await repository.findProfileBySubject(identity.subject);
    if (existingProfile) {
      sendSuccess(res, existingProfile);
      return;
    }

    const identityProfile = parseIdentityProfile(identity);
    if (!identityProfile) {
      sendError(
        res,
        422,
        'IDENTITY_PROFILE_INCOMPLETE',
        'The authenticated identity does not include a valid name and email.',
      );
      return;
    }

    try {
      const result = await repository.createProfile({
        ...identityProfile,
        authSubject: identity.subject,
        role,
        status: role === 'customer' ? 'active' : 'pending',
      });
      sendSuccess(res, result.profile, result.created ? 201 : 200);
    } catch (error) {
      if (error instanceof EmailAlreadyExistsError) {
        sendError(
          res,
          409,
          'EMAIL_ALREADY_EXISTS',
          'A GreenBasket account already uses this email address.',
        );
        return;
      }

      throw error;
    }
  };
}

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
