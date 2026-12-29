import { NormalizeUUID } from '@memberjunction/global';

/**
 * @fileoverview Entity permissions enrolled in a transaction group but not yet written.
 *
 * A field rule may only be set for a role that has an entity permission on the entity (see
 * `MJEntityFieldPermissionEntityServer.EntityPermissionRequiredRejectionReason`), and that check
 * reads loaded metadata. Items in a transaction group are checked as they enrol and written
 * together at submit, so a field rule enrolled after a NEW entity permission for the same role, in
 * the same group, would be refused although the group as a whole leaves a valid state. An entity
 * permission therefore records its (entity, role) pair here when it enrols, and the field-rule
 * check accepts a pair recorded in its own group. The group must enrol the entity permission first.
 */

/** Pending (entity, role) pairs per transaction group; the group object's lifetime bounds the entry. */
const pendingByGroup = new WeakMap<object, Set<string>>();

function pairKey(entityID: string, roleID: string): string {
    return `${NormalizeUUID(entityID)}|${NormalizeUUID(roleID)}`;
}

/**
 * Records that `group` will write an entity permission for this role on this entity. Returns a
 * release function for when the enrolment is refused, or null when there is no group.
 */
export function ReservePendingEntityPermission(
    group: object | null | undefined,
    entityID: string | null | undefined,
    roleID: string | null | undefined
): (() => void) | null {
    if (!group || !entityID || !roleID) {
        return null;
    }
    const key = pairKey(entityID, roleID);
    let pairs = pendingByGroup.get(group);
    if (!pairs) {
        pairs = new Set<string>();
        pendingByGroup.set(group, pairs);
    }
    pairs.add(key);
    return () => pairs.delete(key);
}

/** Whether `group` has an entity permission for this role on this entity enrolled ahead of the caller. */
export function HasPendingEntityPermission(
    group: object | null | undefined,
    entityID: string | null | undefined,
    roleID: string | null | undefined
): boolean {
    if (!group || !entityID || !roleID) {
        return false;
    }
    return pendingByGroup.get(group)?.has(pairKey(entityID, roleID)) ?? false;
}
