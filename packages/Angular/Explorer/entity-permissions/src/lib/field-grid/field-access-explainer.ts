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
    /** True when entity-level permissions refuse this verb, whatever the field rules say. */
    EntityBlocked: boolean;
    /** True when the verb cannot apply to this field at all (Update/Create on a read-only field). */
    NotApplicable: boolean;
    AllowRoleNames: string[];
    DenyRoleNames: string[];
}

/**
 * The user's entity-level permissions, which the runtime checks before any field rule: a verb the
 * entity refuses is refused on every field. `DenyRoleNames` names the roles whose Deny rows took a
 * verb away, for the why-line.
 */
export interface EntityAccessGate {
    CanRead: boolean;
    CanUpdate: boolean;
    CanCreate: boolean;
    CanDelete: boolean;
    DenyRoleNames: { Read: string[]; Update: string[]; Create: string[]; Delete: string[] };
}

/** How a field is treated before its rules are read. */
export interface FieldExplanationOptions {
    /** Entity-level permissions to apply first; omitted, only the field rules are explained. */
    EntityGate?: EntityAccessGate;
    /** The field can't be written (schema read-only), so Update and Create don't apply. */
    ReadOnly?: boolean;
    /** Field rules don't apply to this field (primary key / system column): it is open at field level. */
    Unrestrictable?: boolean;
}

/** The full per-field explanation the simulate-access rail renders. */
export interface FieldAccessExplanation {
    Read: VerbExplanation;
    Update: VerbExplanation;
    Create: VerbExplanation;
    /** True when the field rules narrow nothing beyond the entity-level permissions and the schema. */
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
    roleNameLookup: ReadonlyMap<string, string>,
    options: FieldExplanationOptions = {}
): FieldAccessExplanation {
    const read = options.Unrestrictable ? openVerb() : explainVerb(rules, user, 'ReadAccess', roleNameLookup);
    const update = options.Unrestrictable ? openVerb() : explainVerb(rules, user, 'UpdateAccess', roleNameLookup);
    const create = options.Unrestrictable ? openVerb() : explainVerb(rules, user, 'CreateAccess', roleNameLookup);

    const gate = options.EntityGate;
    if (gate) {
        applyEntityGate(read, gate.CanRead);
        applyEntityGate(update, gate.CanUpdate);
        applyEntityGate(create, gate.CanCreate);
    }

    // the cross-role clamp: a write verb allowed by its own rules still falls when Read did
    if (!read.Allowed) {
        for (const writeVerb of [update, create]) {
            if (writeVerb.Allowed) {
                writeVerb.Allowed = false;
                writeVerb.Clamped = true;
            }
        }
    }
    if (options.ReadOnly) {
        for (const writeVerb of [update, create]) {
            writeVerb.Allowed = false;
            writeVerb.Clamped = false;
            writeVerb.NotApplicable = true;
        }
    }
    // "Fully open" means the field rules take nothing away beyond what the entity level and the
    // schema already decide — those are stated once for the whole entity, not per field.
    const notNarrowed = (v: VerbExplanation): boolean => v.Allowed || v.EntityBlocked || v.NotApplicable;
    return { Read: read, Update: update, Create: create, FullyOpen: [read, update, create].every(notNarrowed) };
}

/** Takes a verb away when entity-level permissions refuse it; the field rules can only narrow further. */
function applyEntityGate(verb: VerbExplanation, entityAllows: boolean): void {
    if (!entityAllows) {
        verb.Allowed = false;
        verb.EntityBlocked = true;
    }
}

/** A verb with no field-level restriction (key and system columns). */
function openVerb(): VerbExplanation {
    return { Allowed: true, Clamped: false, EntityBlocked: false, NotApplicable: false, AllowRoleNames: [], DenyRoleNames: [] };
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
        EntityBlocked: false,
        NotApplicable: false,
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
