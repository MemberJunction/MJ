import { EntityFieldTSType, type EntityFieldInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/** Minimal field metadata slice required by the MetadataOverride value codec. */
export type MetadataOverrideCodecField = Pick<
    EntityFieldInfo,
    'Name' | 'TSType' | 'Type' | 'AllowsNull' | 'JSONType'
>;

/** Result of decoding a serialized `MetadataOverride` value for a target entity field. */
export interface MetadataOverrideDecodeResult {
    readonly Success: boolean;
    readonly Value: unknown;
    readonly ErrorMessage?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns true when a field's SQL storage type represents a UUID/uniqueidentifier column. */
export function IsUuidOverrideField(field: Pick<EntityFieldInfo, 'Type'>): boolean {
    const sqlType = (field.Type ?? '').trim().toLowerCase();
    return sqlType === 'uniqueidentifier' || sqlType === 'uuid';
}

/** Returns true when a field carries a declared JSONType metadata definition. */
export function IsJsonOverrideField(field: Pick<EntityFieldInfo, 'JSONType'>): boolean {
    return typeof field.JSONType === 'string' && field.JSONType.trim().length > 0;
}

/**
 * Serializes a runtime field value from a target `BaseEntity` into the canonical string form
 * persisted in `MetadataOverride.OverrideValue` / `StoredCoreValue` (`null` represents SQL NULL).
 */
export function SerializeOverrideFieldValue(
    value: unknown,
    field: Pick<EntityFieldInfo, 'Name' | 'TSType' | 'Type' | 'JSONType'>,
): string | null {
    if (value === null || value === undefined) {
        return null;
    }
    if (field.TSType === EntityFieldTSType.Boolean) {
        const str = String(value).trim().toLowerCase();
        return value === true || value === 1 || str === 'true' || str === '1' ? 'true' : 'false';
    }
    if (field.TSType === EntityFieldTSType.Date) {
        const dt = value instanceof Date ? value : new Date(String(value));
        return Number.isNaN(dt.getTime()) ? String(value) : dt.toISOString();
    }
    if (IsJsonOverrideField(field)) {
        return typeof value === 'string' ? value : JSON.stringify(value);
    }
    if (typeof value === 'object') {
        return JSON.stringify(value);
    }
    return String(value);
}

/**
 * Deserializes and validates a serialized `MetadataOverride` string against the target
 * `EntityFieldInfo` type, nullability, UUID format, and JSON structure.
 */
export function DeserializeOverrideFieldValue(
    serialized: string | null | undefined,
    field: MetadataOverrideCodecField,
): MetadataOverrideDecodeResult {
    if (serialized === null || serialized === undefined) {
        if (field.AllowsNull === false) {
            return {
                Success: false,
                Value: null,
                ErrorMessage: `Field '${field.Name}' does not allow NULL values.`,
            };
        }
        return { Success: true, Value: null };
    }

    if (field.TSType === EntityFieldTSType.Boolean) {
        return decodeBooleanValue(serialized, field.Name);
    }
    if (field.TSType === EntityFieldTSType.Number) {
        return decodeNumberValue(serialized, field.Name);
    }
    if (field.TSType === EntityFieldTSType.Date) {
        return decodeDateValue(serialized, field.Name);
    }
    if (IsJsonOverrideField(field)) {
        return decodeJsonValue(serialized, field.Name);
    }
    if (IsUuidOverrideField(field)) {
        return decodeUuidValue(serialized, field.Name);
    }
    return { Success: true, Value: serialized };
}

/**
 * Compares two field values (either already decoded runtime values or serialized strings) for
 * semantic equality according to the target field's type:
 * - UUID columns compare case-insensitively via `UUIDsEqual`.
 * - `JSONType` columns compare structurally (independent of key order or whitespace).
 * - Dates compare by epoch millisecond; booleans and numbers compare by decoded primitive.
 */
export function AreOverrideFieldValuesEqual(
    left: unknown,
    right: unknown,
    field: MetadataOverrideCodecField,
): boolean {
    const leftNull = left === null || left === undefined;
    const rightNull = right === null || right === undefined;
    if (leftNull || rightNull) {
        return leftNull && rightNull;
    }

    if (IsUuidOverrideField(field)) {
        return UUIDsEqual(String(left).trim(), String(right).trim());
    }
    if (IsJsonOverrideField(field)) {
        return areJsonValuesStructurallyEqual(left, right);
    }
    if (field.TSType === EntityFieldTSType.Boolean) {
        const l = normalizeBooleanComparable(left);
        const r = normalizeBooleanComparable(right);
        return l !== null && r !== null && l === r;
    }
    if (field.TSType === EntityFieldTSType.Number) {
        const l = normalizeNumberComparable(left);
        const r = normalizeNumberComparable(right);
        return l !== null && r !== null && l === r;
    }
    if (field.TSType === EntityFieldTSType.Date) {
        const l = normalizeDateComparable(left);
        const r = normalizeDateComparable(right);
        return l !== null && r !== null && l === r;
    }
    return String(left) === String(right);
}

function decodeBooleanValue(raw: string, fieldName: string): MetadataOverrideDecodeResult {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
        return { Success: true, Value: true };
    }
    if (normalized === 'false' || normalized === '0') {
        return { Success: true, Value: false };
    }
    return {
        Success: false,
        Value: null,
        ErrorMessage: `Field '${fieldName}' expects a boolean ('true'/'false' or '1'/'0'), got '${raw}'.`,
    };
}

function decodeNumberValue(raw: string, fieldName: string): MetadataOverrideDecodeResult {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects a finite number, got empty string.`,
        };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects a finite number, got '${raw}'.`,
        };
    }
    return { Success: true, Value: parsed };
}

function decodeDateValue(raw: string, fieldName: string): MetadataOverrideDecodeResult {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects a valid date/timestamp, got empty string.`,
        };
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects a valid date/timestamp, got '${raw}'.`,
        };
    }
    return { Success: true, Value: parsed };
}

function decodeJsonValue(raw: string, fieldName: string): MetadataOverrideDecodeResult {
    try {
        JSON.parse(raw);
        return { Success: true, Value: raw };
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects valid JSON: ${detail}`,
        };
    }
}

function decodeUuidValue(raw: string, fieldName: string): MetadataOverrideDecodeResult {
    const trimmed = raw.trim();
    if (!UUID_REGEX.test(trimmed)) {
        return {
            Success: false,
            Value: null,
            ErrorMessage: `Field '${fieldName}' expects a valid UUID, got '${raw}'.`,
        };
    }
    return { Success: true, Value: trimmed };
}

function normalizeBooleanComparable(value: unknown): boolean | null {
    if (typeof value === 'boolean') return value;
    if (value === 1) return true;
    if (value === 0) return false;
    if (typeof value === 'string') {
        const n = value.trim().toLowerCase();
        if (n === 'true' || n === '1') return true;
        if (n === 'false' || n === '0') return false;
    }
    return null;
}

function normalizeNumberComparable(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim().length > 0) {
        const n = Number(value.trim());
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

function normalizeDateComparable(value: unknown): number | null {
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isNaN(ms) ? null : ms;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const ms = new Date(value.trim()).getTime();
        return Number.isNaN(ms) ? null : ms;
    }
    return null;
}

function areJsonValuesStructurallyEqual(left: unknown, right: unknown): boolean {
    const parsedLeft = tryParseJsonOperand(left);
    const parsedRight = tryParseJsonOperand(right);
    if (!parsedLeft.ok || !parsedRight.ok) {
        return String(left) === String(right);
    }
    return canonicalJsonStringify(parsedLeft.value) === canonicalJsonStringify(parsedRight.value);
}

function tryParseJsonOperand(operand: unknown): { ok: boolean; value: unknown } {
    if (typeof operand !== 'string') {
        return { ok: true, value: operand };
    }
    try {
        return { ok: true, value: JSON.parse(operand) };
    } catch {
        return { ok: false, value: operand };
    }
}

function canonicalJsonStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item))).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const pairs: string[] = [];
    for (const k of keys) {
        const entry = record[k];
        if (entry === undefined) {
            continue;
        }
        pairs.push(`${JSON.stringify(k)}:${canonicalJsonStringify(entry)}`);
    }
    return `{${pairs.join(',')}}`;
}
