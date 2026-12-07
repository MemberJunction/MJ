import { FieldPermissionAccess, FieldPermissionRuleForRole, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

/** One verb's outcome with the roles that produced it — the simulator's "why" data. */
export interface VerbExplanation {
    Allowed: boolean;
    /**
     * True when this write verb aggregated to allowed on its own, but Read did not — the
     * runtime's cross-role clamp (Read gates Update/Create) is what takes it away. Always
     * false for Read itself.
     */
    Clamped: boolean;
    AllowRoleNames: string[];
    DenyRoleNames: string[];
}

/** The full per-field explanation the simulate-access rail renders. */
export interface FieldAccessExplanation {
    Read: VerbExplanation;
    Update: VerbExplanation;
    Create: VerbExplanation;
    FullyOpen: boolean;
}

/**
 * The same aggregation as `EntityFieldInfo.AggregateFieldRulesForUser` — any-Allow minus
 * any-Deny per verb, then the Read clamp — but preserving WHICH roles granted and denied,
 * and whether the clamp (rather than the verb's own rules) is what removed a write verb.
 *
 * Callers must apply the same policy guards the platform applies before aggregation
 * (FLS enabled on the entity; field not unrestrictable) — this explains rules, it does not
 * re-implement the guards.
 */
export function ExplainFieldAccess(
    rules: readonly FieldPermissionRuleForRole[],
    user: UserInfo,
    roleNameLookup: ReadonlyMap<string, string>
): FieldAccessExplanation {
    const read = explainVerb(rules, user, 'ReadAccess', roleNameLookup);
    const update = explainVerb(rules, user, 'UpdateAccess', roleNameLookup);
    const create = explainVerb(rules, user, 'CreateAccess', roleNameLookup);

    // the cross-role clamp: a write verb allowed by its own rules still falls when Read did
    if (!read.Allowed) {
        for (const writeVerb of [update, create]) {
            if (writeVerb.Allowed) {
                writeVerb.Allowed = false;
                writeVerb.Clamped = true;
            }
        }
    }
    return { Read: read, Update: update, Create: create, FullyOpen: read.Allowed && update.Allowed && create.Allowed };
}

function explainVerb(
    rules: readonly FieldPermissionRuleForRole[],
    user: UserInfo,
    verb: 'ReadAccess' | 'UpdateAccess' | 'CreateAccess',
    roleNameLookup: ReadonlyMap<string, string>
): VerbExplanation {
    const allowRoleNames: string[] = [];
    const denyRoleNames: string[] = [];
    for (const rule of rules) {
        if (!userHoldsRole(user, rule.RoleID)) {
            continue;
        }
        const value = normalizeAccess(rule[verb]);
        if (value === FieldPermissionAccess.Allow) {
            allowRoleNames.push(roleName(rule.RoleID, roleNameLookup));
        } else if (value === FieldPermissionAccess.Deny) {
            denyRoleNames.push(roleName(rule.RoleID, roleNameLookup));
        }
    }
    return {
        Allowed: allowRoleNames.length > 0 && denyRoleNames.length === 0,
        Clamped: false,
        AllowRoleNames: allowRoleNames,
        DenyRoleNames: denyRoleNames,
    };
}

function userHoldsRole(user: UserInfo, roleID: string): boolean {
    return (user?.UserRoles ?? []).some((r) => UUIDsEqual(r.RoleID, roleID));
}

function roleName(roleID: string, lookup: ReadonlyMap<string, string>): string {
    return lookup.get(NormalizeUUID(roleID)) ?? 'Unknown role';
}

/** Folds unrecognized/blank access values to neutral, matching the platform's fail-closed posture. */
function normalizeAccess(value: FieldPermissionAccess): FieldPermissionAccess {
    const v = (value ?? '').trim().toLowerCase();
    if (v === 'allow') return FieldPermissionAccess.Allow;
    if (v === 'deny') return FieldPermissionAccess.Deny;
    return FieldPermissionAccess.NoAccess;
}
