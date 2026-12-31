import type { EntityFieldInfo, EntityInfo } from './entityInfo';
import type { FieldChange } from './databaseProviderBase';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, IsEncryptedSentinel } from '@memberjunction/global';

/**
 * Returns every encrypted field belonging to `entity` OR inherited from any ancestor in
 * `entity.ParentChain`, deduplicated by lowercased field `Name` (closest definition wins).
 *
 * CodeGen emits virtual `EntityField` rows on IS-A children without copying `Encrypt = true`,
 * so any server-side history, snapshot, archive, or restore path that only inspects
 * `entity.EncryptedFields` misses inherited parent secrets.
 */
export function EncryptedFieldsIncludingInherited(entity: EntityInfo | null | undefined): EntityFieldInfo[] {
    if (!entity) {
        return [];
    }
    const seen = new Set<string>();
    const result: EntityFieldInfo[] = [];
    for (const current of [entity, ...(entity.ParentChain ?? [])]) {
        const fields = current.EncryptedFields?.length
            ? current.EncryptedFields
            : (current.Fields?.filter((f) => f.Encrypt) ?? []);
        for (const field of fields) {
            if (!field.Encrypt) {
                continue;
            }
            const key = field.Name.trim().toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                result.push(field);
            }
        }
    }
    return result;
}

/**
 * Returns the lowercased set of field `Name` and `CodeName` identifiers for every own or
 * IS-A inherited encrypted field on `entity`.
 */
export function EncryptedFieldNamesIncludingInherited(entity: EntityInfo | null | undefined): ReadonlySet<string> {
    const names = new Set<string>();
    for (const field of EncryptedFieldsIncludingInherited(entity)) {
        names.add(field.Name.trim().toLowerCase());
        if (field.CodeName) {
            names.add(field.CodeName.trim().toLowerCase());
        }
    }
    return names;
}

/**
 * True when `value` is a non-sentinel stored ciphertext string starting with the default
 * `ENCRYPTION_MARKER` (`$ENC$`) or any configured custom key marker in `allowedMarkers`.
 */
export function IsStoredCiphertextValue(
    value: unknown,
    allowedMarkers?: ReadonlyArray<string>,
): boolean {
    if (typeof value !== 'string' || value.length === 0 || IsEncryptedSentinel(value)) {
        return false;
    }
    if (value.startsWith(ENCRYPTION_MARKER)) {
        return true;
    }
    if (allowedMarkers && allowedMarkers.length > 0) {
        for (const marker of allowedMarkers) {
            if (marker && marker.length > 0 && value.startsWith(marker)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Returns a copy of `data` in which every own or IS-A inherited encrypted field holds
 * `null`, `undefined`, `''`, `ENCRYPTED_SENTINEL`, or valid stored ciphertext — replacing
 * any clear-text value with `ENCRYPTED_SENTINEL`.
 *
 * Returns `data` unchanged when `data` is `null` or `entity` has no own/inherited encrypted fields.
 */
export function MaskEncryptedFieldsInRecordSnapshot(
    data: Record<string, unknown> | null,
    entity: EntityInfo | null | undefined,
    markersByFieldLower?: ReadonlyMap<string, string>,
): Record<string, unknown> | null {
    if (!data || !entity) {
        return data;
    }
    const encryptedNames = EncryptedFieldNamesIncludingInherited(entity);
    if (encryptedNames.size === 0) {
        return data;
    }

    const masked: Record<string, unknown> = { ...data };
    for (const key of Object.keys(masked)) {
        const lower = key.trim().toLowerCase();
        if (!encryptedNames.has(lower)) {
            continue;
        }
        const val = masked[key];
        if (val === null || val === undefined || val === '' || (typeof val === 'string' && IsEncryptedSentinel(val))) {
            continue;
        }
        const customMarker = markersByFieldLower?.get(lower);
        const allowed = customMarker ? [customMarker] : undefined;
        if (!IsStoredCiphertextValue(val, allowed)) {
            masked[key] = ENCRYPTED_SENTINEL;
        }
    }
    return masked;
}

/**
 * Returns a copy of a `ChangesJSON` map in which every own or IS-A inherited encrypted field
 * entry has non-null `oldValue` / `newValue` replaced with `ENCRYPTED_SENTINEL`.
 */
export function MaskEncryptedFieldsInChanges(
    changes: Record<string, FieldChange>,
    entity: EntityInfo | null | undefined,
): Record<string, FieldChange> {
    if (!entity) {
        return changes;
    }
    const encryptedNames = EncryptedFieldNamesIncludingInherited(entity);
    if (encryptedNames.size === 0) {
        return changes;
    }

    const masked: Record<string, FieldChange> = {};
    for (const [key, entry] of Object.entries(changes)) {
        const keyLower = key.trim().toLowerCase();
        const fieldLower = typeof entry?.field === 'string' ? entry.field.trim().toLowerCase() : '';
        if (encryptedNames.has(keyLower) || (fieldLower && encryptedNames.has(fieldLower))) {
            masked[key] = {
                ...entry,
                oldValue: entry.oldValue === null || entry.oldValue === undefined ? entry.oldValue : ENCRYPTED_SENTINEL,
                newValue: entry.newValue === null || entry.newValue === undefined ? entry.newValue : ENCRYPTED_SENTINEL,
            };
        } else {
            masked[key] = entry;
        }
    }
    return masked;
}
