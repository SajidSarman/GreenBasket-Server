export const USER_ROLES = ['customer', 'manager', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];
export type RegistrationRole = Exclude<UserRole, 'admin'>;

export const USER_STATUSES = ['pending', 'active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export interface VerifiedUserIdentity {
  subject: string;
  name: unknown;
  email: unknown;
  image: unknown;
}

export interface UserDeliveryAddress {
  recipientName: string;
  phone: string;
  address: string;
  city: string;
  area: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  storeId?: string;
}

export type AuthenticatedUserRecord = AuthenticatedUser;
