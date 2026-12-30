import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import { EntityInfo } from './entityInfo';
import { UserInfo } from './securityInfo';
import { RecordChangeFieldSecurityProjector, RecordChangeMetadataSource } from './recordChangeFieldSecurity';

/**
 * Lowercased map of encrypted fields on `entityInfo` (and its IS-A chain) where
 * `AllowDecryptInAPI` is false, mapping both `Name` and `CodeName` to `SendEncryptedValue`.
 * Returns null when the entity has no such fields.
 */
function restrictedEncryptedFieldsFor(entityInfo: EntityInfo): Map<string, boolean> | null {
    let restricted: Map<string, boolean> | null = null;
    const entities = [entityInfo, ...(entityInfo.ParentChain ?? [])];
    for (const entity of entities) {
        const encrypted = entity.EncryptedFields ?? entity.Fields?.filter((f) => f.Encrypt) ?? [];
        for (const field of encrypted) {
            if (!field.Encrypt || field.AllowDecryptInAPI) {
                continue;
            }
            restricted ??= new Map<string, boolean>();
            const sendEncryptedValue = Boolean(field.SendEncryptedValue);
            restricted.set(field.Name.trim().toLowerCase(), sendEncryptedValue);
            if (field.CodeName) {
                restricted.set(field.CodeName.trim().toLowerCase(), sendEncryptedValue);
            }
        }
    }
    return restricted;
}

/**
 * Masks restricted encrypted field values on a single row to {@link ENCRYPTED_SENTINEL}, keeping
 * already-encrypted ciphertext intact when `SendEncryptedValue` is enabled. Returns the original
 * object by reference when nothing changed.
 */
function maskRestrictedEncryptedFields<T extends object>(row: T, restricted: ReadonlyMap<string, boolean>): T {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const source = row as Record<string, unknown>;
    let copy: Record<string, unknown> | null = null;
    for (const key of Object.keys(source)) {
        const sendEncryptedValue = restricted.get(key.trim().toLowerCase());
        if (sendEncryptedValue === undefined) {
            continue;
        }
        const val = source[key];
        if (val === null || val === undefined || val === '' || val === ENCRYPTED_SENTINEL) {
            continue;
        }
        if (sendEncryptedValue && typeof val === 'string' && val.startsWith(ENCRYPTION_MARKER)) {
            continue;
        }
        copy ??= { ...source };
        copy[key] = ENCRYPTED_SENTINEL;
    }
    return (copy ?? row) as T;
}

/**
 * Projects a plain object of entity field values for a non-GraphQL transport (REST, MCP, A2A)
 * that sends them to `user`.
 *
 * Two things are applied, matching what the GraphQL resolvers' field mapping does on this line:
 *
 * 1. **Encrypted fields with `AllowDecryptInAPI` off** become {@link ENCRYPTED_SENTINEL}, except
 *    ciphertext of a field with `SendEncryptedValue` on, which is kept.
 * 2. **The Record Changes payload projection**, keyed on the entity each ROW is about.
 *
 * Returns a COPY whenever anything changed, and the original object by reference when nothing did.
 *
 * **Fails open on a missing user**: server-internal code running without one is trusted with full
 * values, so every request-path caller must pass the requesting user.
 *
 * @param provider Metadata source, used to resolve the per-row target entity for Record Changes.
 * @param entityInfo The entity the values belong to. When absent the values are returned unchanged.
 * @param values The field values. Never modified.
 * @param user The caller. When absent the values are returned unchanged.
 */
export function ProjectEntityValuesForUser<T extends object>(
    provider: RecordChangeMetadataSource,
    entityInfo: EntityInfo | null | undefined,
    values: T | null | undefined,
    user: UserInfo | null | undefined
): T | null | undefined {
    if (!values || typeof values !== 'object' || !entityInfo || !user) {
        return values;
    }
    const projected = ProjectEntityValueRowsForUser(provider, entityInfo, [values], user);
    return projected?.[0] ?? values;
}

/**
 * Array form of {@link ProjectEntityValuesForUser}. The encrypted-field map and the Record Changes
 * projector are each built ONCE for the whole set.
 *
 * Returns the ORIGINAL array when no row needed changing. Fails open on a missing user.
 */
export function ProjectEntityValueRowsForUser<T extends object>(
    provider: RecordChangeMetadataSource,
    entityInfo: EntityInfo | null | undefined,
    rows: T[] | null | undefined,
    user: UserInfo | null | undefined
): T[] | null | undefined {
    if (!rows?.length || !entityInfo || !user) {
        return rows;
    }
    const restrictedEncrypted = restrictedEncryptedFieldsFor(entityInfo);
    const isRecordChanges = RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entityInfo);
    if (!restrictedEncrypted && !isRecordChanges) {
        return rows;
    }

    let projected: T[] = rows;
    if (restrictedEncrypted) {
        projected = projected.map((row) => maskRestrictedEncryptedFields(row, restrictedEncrypted));
    }
    if (isRecordChanges) {
        projected = new RecordChangeFieldSecurityProjector(provider, user).ProjectRows(projected);
    }
    return projected.some((row, i) => row !== rows[i]) ? projected : rows;
}


/**
 * Returns `values` without the keys `denied` names, matched case- and whitespace-insensitively.
 *
 * `denied` is a denied-field set as {@link EntityInfo.GetDeniedReadFields} builds it: lowercased,
 * holding both the `Name` and the `CodeName` of every denied field. Because the match is against
 * the row's OWN keys, a row keyed by either spelling, in any case, is narrowed.
 *
 * Returns a shallow COPY when a key was removed and the original object by reference when none
 * was, so a row that is already narrow costs nothing. The input is never modified, which is what
 * makes this safe on frozen, shared cache rows.
 */
export function OmitDeniedFieldKeys<T extends object>(values: T, denied: ReadonlySet<string> | null | undefined): T {
    if (!values || typeof values !== 'object' || !denied || denied.size === 0) {
        return values;
    }
    const source = values as Record<string, unknown>;
    let copy: Record<string, unknown> | null = null;
    for (const key of Object.keys(source)) {
        if (!denied.has(key.trim().toLowerCase())) {
            continue;
        }
        copy ??= { ...source };
        delete copy[key];
    }
    return (copy ?? values) as T;
}
