/**
 * Which encrypted fields the API may not decrypt. Imports types only, so the metadata classes can use it.
 */
import type { EntityInfo } from './entityInfo';

/**
 * Lowercased map of encrypted fields on `entityInfo` (and its IS-A chain) where
 * `AllowDecryptInAPI` is false, mapping both `Name` and `CodeName` to `SendEncryptedValue`.
 * Returns null when the entity has no such fields.
 */
export function RestrictedEncryptedFieldsFor(entityInfo: EntityInfo): Map<string, boolean> | null {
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
 * only leave the server through `ProjectEntityValuesForUser`. A sink with no reader to project
 * for (a broadcast, an event feed) must not carry the row at all.
 */
export function HidesEncryptedFieldsFromAPI(entityInfo: EntityInfo | null | undefined): boolean {
    return entityInfo ? RestrictedEncryptedFieldsFor(entityInfo) !== null : false;
}

/**
 * True when `fieldName` is an encrypted field the API may not decrypt, on the entity or one it
 * extends. Takes the field's `Name` or `CodeName`, trimmed and ignoring case.
 */
export function IsEncryptedFieldHiddenFromAPI(entityInfo: EntityInfo | null | undefined, fieldName: string): boolean {
    return entityInfo ? RestrictedEncryptedFieldsFor(entityInfo)?.has(fieldName.trim().toLowerCase()) ?? false : false;
}
