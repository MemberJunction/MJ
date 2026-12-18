import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import type { EntityInfo } from './entityInfo';

/** The entity whose rows hold record history. */
export const RecordChangesEntityName = 'MJ: Record Changes';

/** The history columns that can carry field values. */
const JSON_PAYLOAD_COLUMNS = ['ChangesJSON', 'FullRecordJSON'] as const;
const DESCRIPTION_COLUMN = 'ChangesDescription';
/** What a withheld JSON column reads as. The API declares the history columns non-null. */
const WITHHELD_JSON = '{}';

/**
 * Set on a server-side RunViewParams object to read Record Changes as stored. A symbol, so no
 * JSON or GraphQL request can carry it.
 */
export const ReadStoredRecordChangePayloads: unique symbol = Symbol('MJ.ReadStoredRecordChangePayloads');

/** Whether `entity` is the record history entity. */
export function IsRecordChangesEntity(entity: EntityInfo | null | undefined): boolean {
    return entity?.Name?.trim().toLowerCase() === RecordChangesEntityName.toLowerCase();
}

/** The target entity's encrypted field names (lower case), and those whose stored form may be shown. */
interface EncryptedFieldNames {
    All: Set<string>;
    StoredFormAllowed: Set<string>;
}

function encryptedFieldNames(entity: EntityInfo): EncryptedFieldNames {
    const names: EncryptedFieldNames = { All: new Set<string>(), StoredFormAllowed: new Set<string>() };
    for (const e of [entity, ...(entity.ParentChain ?? [])]) {
        for (const f of e.Fields.filter(field => field.Encrypt)) {
            const keys = [f.Name, f.CodeName].filter(Boolean).map(k => k.trim().toLowerCase());
            keys.forEach(k => names.All.add(k));
            if (f.SendEncryptedValue || f.AllowDecryptInAPI) {
                keys.forEach(k => names.StoredFormAllowed.add(k));
            }
        }
    }
    return names;
}

function needsMask(value: unknown, storedFormAllowed: boolean): boolean {
    if (value === null || value === undefined || value === '' || value === ENCRYPTED_SENTINEL) {
        return false;
    }
    return !(storedFormAllowed && typeof value === 'string' && value.startsWith(ENCRYPTION_MARKER));
}

/** The field a payload entry is about: its key, or the `field` of a `{ field, oldValue, newValue }` entry. */
function entryFieldNames(key: string, value: unknown): string[] {
    const names = [key.trim().toLowerCase()];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const field = (value as Record<string, unknown>)['field'];
        if (typeof field === 'string') {
            names.push(field.trim().toLowerCase());
        }
    }
    return names;
}

/**
 * One payload entry with its encrypted values masked, or null when nothing needed masking. Only a
 * `ChangesJSON` entry is a `{ field, oldValue, newValue }` object; any other value is masked whole.
 */
function maskEntry(value: unknown, storedFormAllowed: boolean, isChangesJSON: boolean): unknown | null {
    if (!isChangesJSON || typeof value !== 'object' || value === null || Array.isArray(value)) {
        return needsMask(value, storedFormAllowed) ? ENCRYPTED_SENTINEL : null;
    }
    const entry = value as Record<string, unknown>;
    const maskOld = 'oldValue' in entry && needsMask(entry['oldValue'], storedFormAllowed);
    const maskNew = 'newValue' in entry && needsMask(entry['newValue'], storedFormAllowed);
    if (!maskOld && !maskNew) {
        return null;
    }
    return {
        ...entry,
        ...(maskOld ? { oldValue: ENCRYPTED_SENTINEL } : {}),
        ...(maskNew ? { newValue: ENCRYPTED_SENTINEL } : {}),
    };
}

/**
 * A JSON payload column with the encrypted fields masked. A column that is not a JSON object is
 * withheld; the original string comes back when nothing changed.
 */
function maskJSONColumn(raw: unknown, names: EncryptedFieldNames, isChangesJSON: boolean): { Value: unknown; Masked: boolean } {
    if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
        return { Value: raw, Masked: false };
    }
    let parsed: unknown;
    try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : undefined;
    } catch {
        parsed = undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { Value: WITHHELD_JSON, Masked: true };
    }
    const payload = parsed as Record<string, unknown>;
    let masked = false;
    for (const key of Object.keys(payload)) {
        const fields = entryFieldNames(key, payload[key]);
        if (!fields.some(f => names.All.has(f))) {
            continue;
        }
        const next = maskEntry(payload[key], fields.some(f => names.StoredFormAllowed.has(f)), isChangesJSON);
        if (next !== null) {
            payload[key] = next;
            masked = true;
        }
    }
    return masked ? { Value: JSON.stringify(payload), Masked: true } : { Value: raw, Masked: false };
}

function isStaticDescription(value: unknown): boolean {
    if (value === null || value === undefined) {
        return true;
    }
    const text = typeof value === 'string' ? value.trim() : null;
    return text === '' || text === 'Record Created' || text === 'Record Deleted';
}

/** `row` with its history columns withheld. */
function withheldPayload<T extends Record<string, unknown>>(row: T, columns: string[]): T {
    const copy: Record<string, unknown> = { ...row };
    columns.forEach(c => { copy[c] = c === DESCRIPTION_COLUMN ? ENCRYPTED_SENTINEL : WITHHELD_JSON; });
    return copy as T;
}

/**
 * A Record Changes row with the values of its target entity's encrypted fields replaced by
 * {@link ENCRYPTED_SENTINEL} in `ChangesJSON` and `FullRecordJSON`. A stored encrypted value is
 * kept only for a field with `SendEncryptedValue` or `AllowDecryptInAPI`. `ChangesDescription`
 * becomes the sentinel when it may describe a masked value. A row that carries history columns
 * but no `EntityID` has them withheld (`{}` and the sentinel). Returns `row` itself when nothing
 * changed.
 *
 * @param entityByID resolves the row's `EntityID` to entity metadata
 */
export function MaskRecordChangePayload<T extends Record<string, unknown>>(
    row: T,
    entityByID: (id: string) => EntityInfo | undefined,
): T {
    const payloadColumns = [...JSON_PAYLOAD_COLUMNS, DESCRIPTION_COLUMN].filter(c => c in row);
    if (payloadColumns.length === 0) {
        return row;
    }
    const entityID = row['EntityID'];
    if (typeof entityID !== 'string' || entityID.trim().length === 0) {
        return withheldPayload(row, payloadColumns);
    }
    const entity = entityByID(entityID);
    const names = entity ? encryptedFieldNames(entity) : null;
    if (!names || names.All.size === 0) {
        return row;
    }

    const masked: Record<string, unknown> = { ...row };
    let changed = false;
    let maskedChange = false;
    for (const column of JSON_PAYLOAD_COLUMNS.filter(c => c in row)) {
        const result = maskJSONColumn(row[column], names, column === 'ChangesJSON');
        if (!result.Masked) {
            continue;
        }
        changed = true;
        maskedChange ||= column === 'ChangesJSON';
        masked[column] = result.Value;
    }
    const description = row[DESCRIPTION_COLUMN];
    const describesMaskedValue = maskedChange || (!('ChangesJSON' in row) && !isStaticDescription(description));
    if (DESCRIPTION_COLUMN in row && describesMaskedValue && description !== ENCRYPTED_SENTINEL) {
        masked[DESCRIPTION_COLUMN] = ENCRYPTED_SENTINEL;
        changed = true;
    }
    return changed ? (masked as T) : row;
}
