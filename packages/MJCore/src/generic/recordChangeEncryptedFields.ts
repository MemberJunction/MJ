import type { EntityFieldInfo, EntityInfo } from './entityInfo';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, IsEncryptedSentinel } from '@memberjunction/global';

/**
 * A parsed `ChangesJSON` or `FullRecordJSON` object from `MJ: Record Changes`. Values are whatever
 * the stored JSON holds: usually `{ field, oldValue, newValue }` entries for `ChangesJSON`, but a
 * row written by older or external code can hold plain values or `null` instead.
 */
export type RecordChangeJSONObject = Record<string, unknown>;

/** Options shared by the `MJ: Record Changes` masking helpers. */
export interface RecordChangeMaskOptions {
    /**
     * Lowercased field `Name` / `CodeName` → the marker of that field's encryption key. A stored
     * value starting with the field's marker (or the default `ENCRYPTION_MARKER`) is kept, because
     * it is the stored encrypted form and a restore needs it.
     */
    MarkersByFieldLower?: ReadonlyMap<string, string>;
    /**
     * Field names (`Name` or `CodeName`, any case) to treat as encrypted in addition to the fields
     * the entity metadata marks `Encrypt = true`. Used while encryption is being turned on for a
     * field and cached metadata may not show it yet.
     */
    AdditionalEncryptedFieldNames?: Iterable<string>;
}

/** The result of a masking helper: the masked copy and how many values were replaced. */
export interface RecordChangeMaskResult<T> {
    /** The masked copy (or the input itself when there was nothing to mask). */
    Value: T;
    /** Number of individual values replaced with `ENCRYPTED_SENTINEL`. */
    MaskedCount: number;
}

/** Longest value shown in a change description before it is cut off (mirrors the provider default). */
const DESCRIPTION_VALUE_MAX_LENGTH = 200;
/** Appended to a value cut off in a change description. */
const DESCRIPTION_CUT_OFF_TEXT = '...';
/** Start of the suffix the database provider appends to a description for an impersonated save. */
const IMPERSONATION_SUFFIX_START = ' [Impersonated by ';

/**
 * Returns every encrypted field belonging to `entity` OR inherited from any ancestor in
 * `entity.ParentChain`, deduplicated by lowercased field `Name` (closest definition wins).
 *
 * CodeGen emits virtual `EntityField` rows on IS-A children without copying `Encrypt = true`,
 * so any server-side history, snapshot, archive, or restore path that only inspects
 * `entity.EncryptedFields` misses inherited encrypted fields.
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
 * The lowercased encrypted field identifiers for `entity` (own and IS-A inherited) plus any
 * `additionalNames`. `entity` may be absent when only `additionalNames` apply.
 */
export function EncryptedFieldNamesForMasking(
    entity: EntityInfo | null | undefined,
    additionalNames?: Iterable<string>,
): ReadonlySet<string> {
    const names = new Set<string>(EncryptedFieldNamesIncludingInherited(entity));
    for (const name of additionalNames ?? []) {
        if (typeof name === 'string' && name.trim().length > 0) {
            names.add(name.trim().toLowerCase());
        }
    }
    return names;
}

/**
 * Builds the lowercased field `Name` / `CodeName` → key marker map for `entity`'s own and IS-A
 * inherited encrypted fields. `resolveKeyMarker` returns the marker for an encryption key ID
 * (for example `EncryptionEngineBase.GetKeyMarker`); a field without a key, or a key without a
 * marker, maps to the default `ENCRYPTION_MARKER`. `additionalFieldNames` map to
 * `additionalFieldMarker` (or to their metadata marker when known).
 */
export function BuildEncryptedFieldMarkerMap(
    entity: EntityInfo | null | undefined,
    resolveKeyMarker: (encryptionKeyId: string) => string | null | undefined,
    additionalFieldNames?: Iterable<string>,
    additionalFieldMarker?: string,
): Map<string, string> {
    const markers = new Map<string, string>();
    for (const field of EncryptedFieldsIncludingInherited(entity)) {
        const marker = (field.EncryptionKeyID ? resolveKeyMarker(field.EncryptionKeyID) : undefined) || ENCRYPTION_MARKER;
        markers.set(field.Name.trim().toLowerCase(), marker);
        if (field.CodeName) {
            markers.set(field.CodeName.trim().toLowerCase(), marker);
        }
    }
    for (const name of additionalFieldNames ?? []) {
        const key = name.trim().toLowerCase();
        if (key.length > 0) {
            markers.set(key, additionalFieldMarker || markers.get(key) || ENCRYPTION_MARKER);
        }
    }
    return markers;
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
 * True for a value with nothing to protect: `null`, `undefined`, the empty string, or the
 * `ENCRYPTED_SENTINEL` placeholder itself. Masking helpers leave such values as they are.
 */
export function IsRecordChangeValueEmptyOrMasked(value: unknown): boolean {
    return value === null || value === undefined || value === '' || (typeof value === 'string' && IsEncryptedSentinel(value));
}

function isPlainJSONObject(value: unknown): value is RecordChangeJSONObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Masks a record snapshot (`FullRecordJSON`) and reports how many values were replaced.
 *
 * Every own or IS-A inherited encrypted field (plus `options.AdditionalEncryptedFieldNames`)
 * that holds anything other than an empty value, the placeholder, or its stored encrypted form
 * is replaced with `ENCRYPTED_SENTINEL`. `MaskedCount` is `0` when nothing needed replacing.
 */
export function MaskEncryptedFieldsInRecordSnapshotWithCount(
    data: RecordChangeJSONObject | null,
    entity: EntityInfo | null | undefined,
    options?: RecordChangeMaskOptions,
): RecordChangeMaskResult<RecordChangeJSONObject | null> {
    if (!data) {
        return { Value: data, MaskedCount: 0 };
    }
    const encryptedNames = EncryptedFieldNamesForMasking(entity, options?.AdditionalEncryptedFieldNames);
    if (encryptedNames.size === 0) {
        return { Value: data, MaskedCount: 0 };
    }
    const masked: RecordChangeJSONObject = { ...data };
    let maskedCount = 0;
    for (const key of Object.keys(masked)) {
        const lower = key.trim().toLowerCase();
        const val = masked[key];
        if (!encryptedNames.has(lower) || IsRecordChangeValueEmptyOrMasked(val)) {
            continue;
        }
        const customMarker = options?.MarkersByFieldLower?.get(lower);
        if (!IsStoredCiphertextValue(val, customMarker ? [customMarker] : undefined)) {
            masked[key] = ENCRYPTED_SENTINEL;
            maskedCount++;
        }
    }
    return { Value: masked, MaskedCount: maskedCount };
}

/**
 * Returns a copy of `data` in which every own or IS-A inherited encrypted field holds
 * `null`, `undefined`, `''`, `ENCRYPTED_SENTINEL`, or valid stored ciphertext — replacing
 * any other value with `ENCRYPTED_SENTINEL`.
 *
 * Returns `data` unchanged when `data` is `null` or `entity` has no own/inherited encrypted fields.
 */
export function MaskEncryptedFieldsInRecordSnapshot(
    data: RecordChangeJSONObject | null,
    entity: EntityInfo | null | undefined,
    markersByFieldLower?: ReadonlyMap<string, string>,
): RecordChangeJSONObject | null {
    if (!entity) {
        return data;
    }
    return MaskEncryptedFieldsInRecordSnapshotWithCount(data, entity, { MarkersByFieldLower: markersByFieldLower }).Value;
}

/**
 * True when the `ChangesJSON` entry stored under `key` belongs to an encrypted field: either the
 * key itself or the entry's `field` property names one.
 */
function isEncryptedChangesEntry(key: string, entry: unknown, encryptedNames: ReadonlySet<string>): boolean {
    if (encryptedNames.has(key.trim().toLowerCase())) {
        return true;
    }
    return isPlainJSONObject(entry)
        && typeof entry['field'] === 'string'
        && encryptedNames.has(entry['field'].trim().toLowerCase());
}

/** Masks one encrypted-field `ChangesJSON` entry; returns the replacement and the count replaced. */
function maskChangesEntry(entry: unknown): RecordChangeMaskResult<unknown> {
    if (IsRecordChangeValueEmptyOrMasked(entry)) {
        return { Value: entry, MaskedCount: 0 };
    }
    if (!isPlainJSONObject(entry)) {
        // A plain value (string, number, array) is replaced whole, never spread into the entry.
        return { Value: ENCRYPTED_SENTINEL, MaskedCount: 1 };
    }
    const copy: RecordChangeJSONObject = { ...entry };
    let maskedCount = 0;
    for (const prop of ['oldValue', 'newValue']) {
        if (prop in copy && !IsRecordChangeValueEmptyOrMasked(copy[prop])) {
            copy[prop] = ENCRYPTED_SENTINEL;
            maskedCount++;
        }
    }
    return { Value: copy, MaskedCount: maskedCount };
}

/**
 * Masks a `ChangesJSON` map and reports how many values were replaced.
 *
 * For each entry of an own or IS-A inherited encrypted field (plus
 * `options.AdditionalEncryptedFieldNames`): a `{ field, oldValue, newValue }` entry has every
 * non-empty `oldValue` / `newValue` replaced with `ENCRYPTED_SENTINEL`; a plain-value entry is
 * replaced with `ENCRYPTED_SENTINEL`; `null`, `''`, and placeholder entries or values are kept.
 * Stored encrypted forms are masked here too, because a change entry is never used to restore.
 */
export function MaskEncryptedFieldsInChangesWithCount(
    changes: RecordChangeJSONObject,
    entity: EntityInfo | null | undefined,
    options?: RecordChangeMaskOptions,
): RecordChangeMaskResult<RecordChangeJSONObject> {
    const encryptedNames = EncryptedFieldNamesForMasking(entity, options?.AdditionalEncryptedFieldNames);
    if (encryptedNames.size === 0) {
        return { Value: changes, MaskedCount: 0 };
    }
    const masked: RecordChangeJSONObject = {};
    let maskedCount = 0;
    for (const [key, entry] of Object.entries(changes)) {
        if (!isEncryptedChangesEntry(key, entry, encryptedNames)) {
            masked[key] = entry;
            continue;
        }
        const result = maskChangesEntry(entry);
        masked[key] = result.Value;
        maskedCount += result.MaskedCount;
    }
    return { Value: masked, MaskedCount: maskedCount };
}

/**
 * Returns a copy of a `ChangesJSON` map in which every own or IS-A inherited encrypted field
 * entry has non-empty `oldValue` / `newValue` (or a plain-value entry) replaced with
 * `ENCRYPTED_SENTINEL`. See {@link MaskEncryptedFieldsInChangesWithCount}.
 */
export function MaskEncryptedFieldsInChanges(
    changes: RecordChangeJSONObject,
    entity: EntityInfo | null | undefined,
    options?: RecordChangeMaskOptions,
): RecordChangeJSONObject {
    if (!entity && !options?.AdditionalEncryptedFieldNames) {
        return changes;
    }
    return MaskEncryptedFieldsInChangesWithCount(changes, entity, options).Value;
}

/**
 * True when `changes` holds at least one entry for an own or IS-A inherited encrypted field
 * (plus `additionalNames`), whatever the entry's value.
 */
export function HasEncryptedFieldChangesEntry(
    changes: RecordChangeJSONObject | null | undefined,
    entity: EntityInfo | null | undefined,
    additionalNames?: Iterable<string>,
): boolean {
    if (!changes) {
        return false;
    }
    const encryptedNames = EncryptedFieldNamesForMasking(entity, additionalNames);
    if (encryptedNames.size === 0) {
        return false;
    }
    return Object.entries(changes).some(([key, entry]) => isEncryptedChangesEntry(key, entry, encryptedNames));
}

function describeValue(value: unknown): string {
    const str = String(value);
    return str.length > DESCRIPTION_VALUE_MAX_LENGTH
        ? `${str.substring(0, DESCRIPTION_VALUE_MAX_LENGTH)}${DESCRIPTION_CUT_OFF_TEXT}`
        : str;
}

function describeChangesEntry(key: string, entry: RecordChangeJSONObject): string | null {
    const label = typeof entry['field'] === 'string' ? entry['field'] : key;
    const oldVal = entry['oldValue'];
    const newVal = entry['newValue'];
    if (oldVal && newVal) {
        return `${label} changed from ${describeValue(oldVal)} to ${describeValue(newVal)}`;
    }
    if (newVal) {
        return `${label} set to ${describeValue(newVal)}`;
    }
    if (oldVal) {
        return `${label} cleared from ${describeValue(oldVal)}`;
    }
    return null;
}

/**
 * Builds the `ChangesDescription` text for a `ChangesJSON` map, following the same rules the
 * database provider uses when it writes a record change: one line per `{ field, oldValue,
 * newValue }` entry, empty values (`null`, `''`, `false`, `0`) treated as absent, and values
 * longer than 200 characters cut off with `...`. Plain-value entries have no line.
 */
export function BuildRecordChangeDescription(changes: RecordChangeJSONObject): string {
    const lines: string[] = [];
    for (const [key, entry] of Object.entries(changes)) {
        if (!isPlainJSONObject(entry)) {
            continue;
        }
        const line = describeChangesEntry(key, entry);
        if (line !== null) {
            lines.push(line);
        }
    }
    return lines.join('\n');
}

/**
 * Splits a stored `ChangesDescription` into its body and the impersonation suffix the database
 * provider appends for an impersonated save (`' [Impersonated by ...]'`), which holds no field values.
 * `Suffix` is `''` when there is none.
 */
export function SplitRecordChangeDescription(description: string | null | undefined): { Body: string; Suffix: string } {
    const text = description ?? '';
    const start = text.lastIndexOf(IMPERSONATION_SUFFIX_START);
    if (start < 0 || !text.endsWith(']')) {
        return { Body: text, Suffix: '' };
    }
    const suffix = text.substring(start);
    if (suffix.includes('\n') || suffix.indexOf(']') !== suffix.length - 1) {
        return { Body: text, Suffix: '' };
    }
    return { Body: text.substring(0, start), Suffix: suffix };
}

/**
 * The `ChangesDescription` to store after masking: {@link BuildRecordChangeDescription} of the
 * masked `changes`, followed by the impersonation suffix (if any) of `previousDescription`.
 * The scrubber writes this value and the `MJ: Record Changes` server entity accepts only this value.
 */
export function BuildMaskedRecordChangeDescription(
    changes: RecordChangeJSONObject,
    previousDescription: string | null | undefined,
): string {
    return `${BuildRecordChangeDescription(changes)}${SplitRecordChangeDescription(previousDescription).Suffix}`;
}

function normalizeDescriptionText(text: string): string {
    // Providers double single quotes for SQL text; collapse runs so stored forms compare equal.
    return text.replace(/\r\n/g, '\n').replace(/'{2,}/g, "'").trim();
}

/**
 * True when a stored `ChangesDescription` says the same thing as
 * {@link BuildRecordChangeDescription} of `changes`, ignoring the impersonation suffix,
 * line-ending differences, and doubled single quotes written for SQL text.
 */
export function RecordChangeDescriptionMatches(
    description: string | null | undefined,
    changes: RecordChangeJSONObject,
): boolean {
    const body = SplitRecordChangeDescription(description).Body;
    return normalizeDescriptionText(body) === normalizeDescriptionText(BuildRecordChangeDescription(changes));
}
