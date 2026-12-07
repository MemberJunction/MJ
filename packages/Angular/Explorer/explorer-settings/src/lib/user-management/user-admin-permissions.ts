import type { UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Who is administering users and roles, reduced to what the server's user and role guards
 * evaluate: the caller's user ID, `User.Type`, and the roles they hold.
 */
export interface UserAdminActor {
  ID: string;
  Type: string | null;
  RoleIDs: readonly string[];
}

/** The signed-in user as an {@link UserAdminActor}, or null when nobody is signed in. */
export function AdminActorFor(user: UserInfo | null | undefined): UserAdminActor | null {
  if (!user) return null;
  return { ID: user.ID, Type: user.Type, RoleIDs: (user.UserRoles ?? []).map(r => r.RoleID) };
}

/**
 * Why an action is unavailable, worded for a tooltip or an inline note. These mirror the
 * server's refusals so the UI never offers what the server will refuse.
 */
export const USER_ADMIN_REASONS = {
  CreateUser: 'Only an Owner can create users.',
  ChangeOtherUser: "Only an Owner can change another user's account. You can still manage the roles you hold.",
  DeleteUser: 'Only an Owner can delete users. Deactivate the account instead.',
  FrozenOwnFields: 'Only an Owner can change a username, email or user type.',
  UnheldRole: 'You can only grant or remove roles you hold yourself.',
  ManageRoles: 'Only an Owner can create, change or delete roles.',
} as const;

/** True when the actor is an Owner. `User.Type` is a fixed-width column, so it is compared trimmed. */
export function IsOwner(actor: UserAdminActor | null | undefined): boolean {
  return (actor?.Type ?? '').trim().toLowerCase() === 'owner';
}

/** Creating a user is Owner-only. */
export function CanCreateUsers(actor: UserAdminActor | null | undefined): boolean {
  return IsOwner(actor);
}

/** Deleting a user is Owner-only — a non-Owner may not delete any user, themselves included. */
export function CanDeleteUsers(actor: UserAdminActor | null | undefined): boolean {
  return IsOwner(actor);
}

/** An Owner may change any user's account; anyone else only their own. */
export function CanChangeUserAccount(actor: UserAdminActor | null | undefined, targetUserID: string | null | undefined): boolean {
  if (IsOwner(actor)) return true;
  return !!actor && !!targetUserID && UUIDsEqual(actor.ID, targetUserID);
}

/** Username, email and user type are frozen for every non-Owner, on their own record too. */
export function CanChangeIdentityFields(actor: UserAdminActor | null | undefined): boolean {
  return IsOwner(actor);
}

/** An Owner may grant or remove any role; anyone else only a role they hold. */
export function CanAssignRole(actor: UserAdminActor | null | undefined, roleID: string): boolean {
  if (IsOwner(actor)) return true;
  return !!actor && actor.RoleIDs.some(held => UUIDsEqual(held, roleID));
}

/** Creating, changing and deleting roles is Owner-only. */
export function CanManageRoles(actor: UserAdminActor | null | undefined): boolean {
  return IsOwner(actor);
}
