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
 * Evaluates whether the current user satisfies an optional `MJ: Authorizations` gate
 * attached to a navigation item or admin section.
 *
 * - Returns `true` when `authorizationName` is unset or blank (ungated).
 * - Returns `true` for `Owner`-type users.
 * - Fails closed (`false`) when the current user is missing, or the named authorization
 *   is missing or inactive in metadata.
 * - Honours explicit `Deny` on the target authorization or any ancestor, overriding
 *   inherited `Allow` grants; otherwise delegates to `AuthorizationEvaluator.UserCanExecuteWithAncestors`.
 */
export function UserHasNavItemAuthorization(
  authorizationName: string | null | undefined,
  provider?: IMetadataProvider | null,
): boolean {
  const trimmed = authorizationName?.trim();
  if (!trimmed) {
    return true;
  }

  const md = provider ?? Metadata.Provider;
  const user = md?.CurrentUser;
  if (!user) {
    return false;
  }

  if (user.Type?.trim().toLowerCase() === 'owner') {
    return true;
  }

  const authorizations = md?.Authorizations ?? [];
  const targetLower = trimmed.toLowerCase();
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
    const normId = NormalizeUUID(current.ID);
    if (visited.has(normId)) {
      break;
    }
    visited.add(normId);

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
