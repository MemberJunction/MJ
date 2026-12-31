import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import type { EntityInfo } from './entityInfo';
import type { UserInfo } from './securityInfo';
import { IsRecordChangesEntity, MaskRecordChangePayload } from './recordChangePayloadMask';

/** What the projection needs from a metadata provider: the entity a Record Changes row is about. */
export interface EntityValueMetadataSource {
    EntityByID(entityID: string): EntityInfo | undefined;
}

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
 * True when the entity, or one it extends, has an encrypted field the API may not decrypt.
 *
 * An entity object or in-process view row of such an entity holds that field decrypted, so it may
 * only leave the server through {@link ProjectEntityValuesForUser}. A sink with no reader to project
 * for (a broadcast, an event feed) must not carry the row at all.
 */
export function HidesEncryptedFieldsFromAPI(entityInfo: EntityInfo | null | undefined): boolean {
    return entityInfo ? restrictedEncryptedFieldsFor(entityInfo) !== null : false;
}

/**
 * True when `fieldName` is an encrypted field the API may not decrypt, on the entity or one it
 * extends. Takes the field's `Name` or `CodeName`, trimmed and ignoring case.
 */
export function IsEncryptedFieldHiddenFromAPI(entityInfo: EntityInfo | null | undefined, fieldName: string): boolean {
    return entityInfo ? restrictedEncryptedFieldsFor(entityInfo)?.has(fieldName.trim().toLowerCase()) ?? false : false;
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
 * Projects a plain object of entity field values for a non-GraphQL surface (REST, MCP, A2A,
 * actions, agents) that sends them to `user`.
 *
 * Two things are applied, matching what the GraphQL resolvers do on this line:
 *
 * 1. **Encrypted fields with `AllowDecryptInAPI` off** become {@link ENCRYPTED_SENTINEL}, except
 *    ciphertext of a field with `SendEncryptedValue` on, which is kept.
 * 2. **Record Changes payload masking** ({@link MaskRecordChangePayload}), keyed on the entity each
 *    ROW is about.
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
    provider: EntityValueMetadataSource,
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
 * Array form of {@link ProjectEntityValuesForUser}. The encrypted-field map is built ONCE for the
 * whole set.
 *
 * Returns the ORIGINAL array when no row needed changing. Fails open on a missing user.
 */
export function ProjectEntityValueRowsForUser<T extends object>(
    provider: EntityValueMetadataSource,
    entityInfo: EntityInfo | null | undefined,
    rows: T[] | null | undefined,
    user: UserInfo | null | undefined
): T[] | null | undefined {
    if (!rows?.length || !entityInfo || !user) {
        return rows;
    }
    const restrictedEncrypted = restrictedEncryptedFieldsFor(entityInfo);
    const isRecordChanges = IsRecordChangesEntity(entityInfo);
    if (!restrictedEncrypted && !isRecordChanges) {
        return rows;
    }

    let projected: T[] = rows;
    if (restrictedEncrypted) {
        projected = projected.map((row) => maskRestrictedEncryptedFields(row, restrictedEncrypted));
    }
    if (isRecordChanges) {
        const entityByID = (id: string) => provider.EntityByID(id);
        projected = projected.map((row) => MaskRecordChangePayload(row as unknown as Record<string, unknown>, entityByID) as unknown as T);
    }
    return projected.some((row, i) => row !== rows[i]) ? projected : rows;
}
