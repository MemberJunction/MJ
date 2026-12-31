import {
  AuthorizationEvaluator,
  AuthorizationInfo,
  AuthorizationRoleType,
  IMetadataProvider,
  Metadata,
  UserInfo,
} from '@memberjunction/core';
import { IndexByUUID, NormalizeUUID, UUIDSet } from '@memberjunction/global';

/**
 * `MJ: Authorizations.Name` gating the `Advanced...` ("Manage this form") entry
 * at the bottom of the entity record form View dropdown menu.
 * Seeded in `metadata/authorizations/.form-management.json`.
 */
export const MANAGE_FORM_AUTHORIZATION = 'Forms: Manage Form';

/**
 * Evaluates whether the current user holds the {@link MANAGE_FORM_AUTHORIZATION}
 * authorization (or an ancestor authorization).
 *
 * - Returns `true` for `Owner`-type users.
 * - Fails closed (`false`) when no current user is available, when the authorization
 *   row is missing or inactive in metadata, or when no role grants it.
 * - Honours explicit `Deny` on the target authorization or any ancestor, overriding
 *   inherited `Allow` grants.
 */
export function UserCanManageForm(provider?: IMetadataProvider | null): boolean {
  const md = provider ?? Metadata.Provider;
  const user = md?.CurrentUser;
  if (!user) {
    return false;
  }

  if (user.Type?.trim().toLowerCase() === 'owner') {
    return true;
  }

  const authorizations = md?.Authorizations ?? [];
  const targetLower = MANAGE_FORM_AUTHORIZATION.toLowerCase();
  const grant = authorizations.find((a) => a?.Name?.trim().toLowerCase() === targetLower);
  if (!grant || !grant.IsActive) {
    return false;
  }

  if (hasExplicitDenyInHierarchy(grant, user, authorizations)) {
    return false;
  }

  return new AuthorizationEvaluator().UserCanExecuteWithAncestors(grant, user, authorizations);
}

/**
 * Returns `true` if any of `user`'s roles has an explicit `Deny` entry on `auth` or any
 * ancestor in its `ParentID` chain.
 */
function hasExplicitDenyInHierarchy(
  auth: AuthorizationInfo,
  user: UserInfo,
  all: AuthorizationInfo[],
): boolean {
  if (!user.UserRoles || user.UserRoles.length === 0) {
    return false;
  }
  const userRoleIds = new UUIDSet(user.UserRoles.map((ur) => ur.RoleID));
  const authById = IndexByUUID(all, (a) => a.ID);
  const visited = new Set<string>();
  let current: AuthorizationInfo | undefined = auth;
  while (current) {
    const normId = current.ID ? NormalizeUUID(current.ID) : '';
    if (normId && visited.has(normId)) {
      break;
    }
    if (normId) {
      visited.add(normId);
    }

    const roles = current.Roles ?? [];
    for (const ar of roles) {
      if (userRoleIds.Has(ar.RoleID) && ar.AuthorizationType() === AuthorizationRoleType.Deny) {
        return true;
      }
    }

    current = current.ParentID ? authById.Get(current.ParentID) : undefined;
  }
  return false;
}
