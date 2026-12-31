import { MJFileStorageAccountPermissionEntity } from '@memberjunction/core-entities';

/** The fields of a storage account grant that say who it is for. */
export type StorageAccountGrant = Pick<MJFileStorageAccountPermissionEntity, 'Type'>;

/** How many grants of each kind a storage account has. */
export interface StorageAccountGrantCounts {
  Everyone: boolean;
  Roles: number;
  Users: number;
}

/** Tallies one account's grants by kind (Everyone, Role, User). */
export function CountStorageAccountGrants(grants: readonly StorageAccountGrant[]): StorageAccountGrantCounts {
  return {
    Everyone: grants.some((g) => g.Type === 'Everyone'),
    Roles: grants.filter((g) => g.Type === 'Role').length,
    Users: grants.filter((g) => g.Type === 'User').length,
  };
}

/**
 * Short label for who may use an account, e.g. `Everyone · 2 roles · 1 user`. An account with no
 * grants at all is restricted to Owners (default-deny), so it reads `Owner Only (No Grants)`.
 */
export function DescribeStorageAccountAccess(counts: StorageAccountGrantCounts): string {
  const parts = [
    ...(counts.Everyone ? ['Everyone'] : []),
    ...describeNonEveryone(counts),
  ];
  return parts.length > 0 ? parts.join(' · ') : 'Owner Only (No Grants)';
}

/**
 * Note for the account editor, which edits Role grants only: names the Everyone and User grants it
 * leaves in place, or `null` when there are none.
 */
export function DescribeUneditedStorageGrants(counts: StorageAccountGrantCounts): string | null {
  const parts = [
    ...(counts.Everyone ? ['Everyone'] : []),
    ...(counts.Users > 0 ? [plural(counts.Users, 'user')] : []),
  ];
  if (parts.length === 0) {
    return null;
  }
  return `This account also grants access to ${parts.join(' and ')}. Saving keeps those grants; this form changes role access only.`;
}

function describeNonEveryone(counts: StorageAccountGrantCounts): string[] {
  return [
    ...(counts.Roles > 0 ? [plural(counts.Roles, 'role')] : []),
    ...(counts.Users > 0 ? [plural(counts.Users, 'user')] : []),
  ];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
