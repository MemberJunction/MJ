import { EntityInfo, EntityPermissionInfo } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import { logError, LogWarning } from '../Misc/status_logging';

export type ISAValidationCode =
    | 'mixed-delete-type'
    | 'delete-permission-superset'
    | 'invalid-require-resolved-subtype';

export type ISAValidationSeverity = 'warning' | 'error';

export interface ISAValidationIssue {
    readonly Code: ISAValidationCode;
    readonly Severity: ISAValidationSeverity;
    readonly EntityName: string;
    readonly RelatedEntityName?: string;
    readonly Message: string;
}

interface EffectiveRoleDeleteGrant {
    readonly RoleID: string;
    readonly RoleName: string;
    /** Null means unrestricted delete for this role; otherwise the RLS filter ID(s) on Allow CanDelete rows. */
    readonly Unrestricted: boolean;
    readonly DeleteRLSFilterIDs: readonly string[];
}

/**
 * Computes effective `CanDelete` grants per role on an entity:
 * - Any `Deny` row with `CanDelete === true` subtracts delete permission for that role.
 * - Otherwise any `Allow` row with `CanDelete === true` grants delete permission for that role.
 */
function getEffectiveDeleteGrantsByRole(entity: EntityInfo): Map<string, EffectiveRoleDeleteGrant> {
    const perms: readonly EntityPermissionInfo[] = entity.Permissions ?? [];
    const deniedRoles = new Set<string>();
    const allowsByRole = new Map<string, EntityPermissionInfo[]>();

    for (const p of perms) {
        const roleKey = p.NormalizedRoleID ?? (p.RoleID ? p.RoleID.trim().toLowerCase() : null);
        if (!roleKey || !p.CanDelete) continue;
        if (p.IsDeny) {
            deniedRoles.add(roleKey);
        } else {
            const list = allowsByRole.get(roleKey) ?? [];
            list.push(p);
            allowsByRole.set(roleKey, list);
        }
    }

    const grants = new Map<string, EffectiveRoleDeleteGrant>();
    for (const [roleKey, rows] of allowsByRole.entries()) {
        if (deniedRoles.has(roleKey)) continue;
        const unrestricted = rows.some(r => !r.DeleteRLSFilterID || r.DeleteRLSFilterID.trim().length === 0);
        const filterIds = unrestricted
            ? []
            : [...new Set(rows.map(r => r.DeleteRLSFilterID!.trim().toLowerCase()))];
        grants.set(roleKey, {
            RoleID: rows[0].RoleID,
            RoleName: rows[0].Role || rows[0].RoleSQLName || rows[0].RoleID,
            Unrestricted: unrestricted,
            DeleteRLSFilterIDs: filterIds,
        });
    }
    return grants;
}

/**
 * True when `childGrant`'s delete RLS scope is a superset of (at least as permissive as)
 * `parentGrant`'s delete RLS scope.
 */
function isDeleteRLSSuperset(
    parentGrant: EffectiveRoleDeleteGrant,
    childGrant: EffectiveRoleDeleteGrant
): boolean {
    if (childGrant.Unrestricted) {
        return true;
    }
    if (parentGrant.Unrestricted) {
        // Parent is unrestricted, child is RLS-restricted => child is narrower
        return false;
    }
    // Both have RLS filters: every filter ID permitted on parent must appear on child
    const childFilterSet = new UUIDSet(childGrant.DeleteRLSFilterIDs);
    return parentGrant.DeleteRLSFilterIDs.every(pf => childFilterSet.Has(pf));
}

/**
 * Parses raw `SubtypeSelector` JSON to detect `RequireResolvedSubtype: true` even when
 * `Path` is missing or empty (which causes `EntityInfo.SubtypeSelectorConfig` to return null).
 */
function inspectRawSubtypeSelector(entity: EntityInfo): {
    hasRequireFlag: boolean;
    hasNonEmptyPath: boolean;
} {
    if (entity.SubtypeSelectorConfig?.RequireResolvedSubtype === true) {
        return {
            hasRequireFlag: true,
            hasNonEmptyPath: Boolean(entity.SubtypeSelectorConfig.Path?.trim()),
        };
    }
    if (!entity.SubtypeSelector || typeof entity.SubtypeSelector !== 'string') {
        return { hasRequireFlag: false, hasNonEmptyPath: false };
    }
    try {
        const parsed = JSON.parse(entity.SubtypeSelector) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') {
            return { hasRequireFlag: false, hasNonEmptyPath: false };
        }
        const hasRequireFlag = parsed['RequireResolvedSubtype'] === true;
        const hasNonEmptyPath = typeof parsed['Path'] === 'string' && parsed['Path'].trim().length > 0;
        return { hasRequireFlag, hasNonEmptyPath };
    } catch {
        return { hasRequireFlag: false, hasNonEmptyPath: false };
    }
}

/**
 * Validates IS-A hierarchy invariants across `entities` (#6805 PR 1):
 *
 * 1. **One delete type per IS-A family (`mixed-delete-type`, warning in 6.x):**
 *    Every child must share its parent's `DeleteType` (`'Hard'` or `'Soft'`). Emitted as a
 *    warning in 6.x (becomes an error in v7). While mixed, a Hard parent's delete wins and
 *    hard-deletes Soft children too.
 * 2. **Delete-permission superset (`delete-permission-superset`, warning):**
 *    Because deleting a parent cascades to each child using normal entity permissions, every
 *    role that can delete a parent must also be allowed to delete each child with a delete
 *    RLS scope at least as permissive as the parent's.
 * 3. **`RequireResolvedSubtype` configuration (`invalid-require-resolved-subtype`, error):**
 *    `SubtypeSelector.RequireResolvedSubtype: true` requires a non-empty `Path` and a disjoint
 *    parent (`IsParentType === true` and `AllowMultipleSubtypes === false`).
 */
export function ValidateISAHierarchyRules(entities: readonly EntityInfo[]): ISAValidationIssue[] {
    const issues: ISAValidationIssue[] = [];

    for (const entity of entities) {
        // Rule 1 & 2: child vs immediate parent
        if (entity.IsChildType && entity.ParentEntityInfo) {
            const parent = entity.ParentEntityInfo;

            // Rule 1: One delete type per IS-A family (warning in 6.x)
            const parentDelete = parent.DeleteType === 'Soft' ? 'Soft' : 'Hard';
            const childDelete = entity.DeleteType === 'Soft' ? 'Soft' : 'Hard';
            if (parentDelete !== childDelete) {
                issues.push({
                    Code: 'mixed-delete-type',
                    Severity: 'warning',
                    EntityName: entity.Name,
                    RelatedEntityName: parent.Name,
                    Message:
                        `IS-A family delete-type mismatch: '${entity.Name}' uses DeleteType='${childDelete}', ` +
                        `while its parent '${parent.Name}' uses DeleteType='${parentDelete}'. ` +
                        `All entities in an IS-A family should share one DeleteType (this warning will become an error in v7). ` +
                        (parentDelete === 'Hard'
                            ? `While mixed, deleting Hard parent '${parent.Name}' will hard-delete Soft child rows in '${entity.Name}'.`
                            : `While mixed, cascading a Soft delete on '${parent.Name}' will permanently hard-delete '${entity.Name}' rows.`),
                });
            }

            // Rule 2: Child delete permissions must be a superset of parent's delete permissions
            if (parent.AllowDeleteAPI !== false) {
                const parentGrants = getEffectiveDeleteGrantsByRole(parent);
                const childGrants = getEffectiveDeleteGrantsByRole(entity);

                if (parentGrants.size > 0 && entity.AllowDeleteAPI === false) {
                    issues.push({
                        Code: 'delete-permission-superset',
                        Severity: 'warning',
                        EntityName: entity.Name,
                        RelatedEntityName: parent.Name,
                        Message:
                            `IS-A delete-permission gap: parent '${parent.Name}' allows deletes, ` +
                            `but child '${entity.Name}' has AllowDeleteAPI = false. ` +
                            `Cascading a delete from '${parent.Name}' to '${entity.Name}' will fail at runtime.`,
                    });
                } else {
                    for (const [roleKey, parentGrant] of parentGrants.entries()) {
                        const childGrant = childGrants.get(roleKey);
                        if (!childGrant) {
                            issues.push({
                                Code: 'delete-permission-superset',
                                Severity: 'warning',
                                EntityName: entity.Name,
                                RelatedEntityName: parent.Name,
                                Message:
                                    `IS-A delete-permission gap: role '${parentGrant.RoleName}' can delete parent '${parent.Name}', ` +
                                    `but lacks CanDelete permission on IS-A child '${entity.Name}'. ` +
                                    `Grant CanDelete to '${parentGrant.RoleName}' on '${entity.Name}' so parent delete cascades succeed.`,
                            });
                        } else if (!isDeleteRLSSuperset(parentGrant, childGrant)) {
                            issues.push({
                                Code: 'delete-permission-superset',
                                Severity: 'warning',
                                EntityName: entity.Name,
                                RelatedEntityName: parent.Name,
                                Message:
                                    `IS-A delete-permission RLS gap: role '${parentGrant.RoleName}' has a narrower DeleteRLSFilter on child '${entity.Name}' ` +
                                    `than on parent '${parent.Name}'. Align or widen the child's DeleteRLSFilter so parent delete cascades succeed.`,
                            });
                        }
                    }
                }
            }
        }

        // Rule 3: RequireResolvedSubtype requires Path + disjoint parent
        const selectorCheck = inspectRawSubtypeSelector(entity);
        if (selectorCheck.hasRequireFlag) {
            const problems: string[] = [];
            if (!selectorCheck.hasNonEmptyPath) {
                problems.push("requires a non-empty 'Path' property");
            }
            if (!entity.IsParentType) {
                problems.push('is only valid on an IS-A parent entity (with child entities)');
            }
            if (entity.AllowMultipleSubtypes) {
                problems.push('requires a disjoint parent (AllowMultipleSubtypes must be false)');
            }
            if (problems.length > 0) {
                issues.push({
                    Code: 'invalid-require-resolved-subtype',
                    Severity: 'error',
                    EntityName: entity.Name,
                    Message:
                        `Invalid SubtypeSelector.RequireResolvedSubtype on '${entity.Name}': ${problems.join('; ')}.`,
                });
            }
        }
    }

    return issues;
}

/**
 * Emits CodeGen warnings/errors for each issue returned by {@link ValidateISAHierarchyRules}.
 */
export function LogISAValidationIssues(issues: readonly ISAValidationIssue[]): void {
    for (const issue of issues) {
        if (issue.Severity === 'error') {
            logError(issue.Message);
        } else {
            LogWarning(issue.Message);
        }
    }
}
