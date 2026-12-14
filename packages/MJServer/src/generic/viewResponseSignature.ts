import { CompactViewText, type StoredText } from './compactViewText.js';
import { types } from 'node:util';
import type { FormattedExecutionResult } from 'graphql';

// A restricted representation of the plain data emitted by GraphQL. Inspect
// descriptors before reading anything so fallback invokes custom code only once.
function plain(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value) || types.isBoxedPrimitive(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return false;
    if ('toJSON' in value || Object.getOwnPropertySymbols(value).length) return false;
    for (const key of Object.keys(value)) {
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (!field || !('value' in field)) return false;
    }
    return true;
}

function scalar(value: unknown): boolean {
    return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function simpleField(value: unknown, columns?: readonly string[]): boolean {
    if (scalar(value)) return !columns;
    if (!value || typeof value !== 'object' || types.isProxy(value) || !Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Array.prototype || 'toJSON' in value) return false;
    if (columns && value.length !== columns.length) return false;
    // Columns and primary key indices are dense scalar arrays. Avoid sparse
    // arrays and accessors that could change between validation and serialization.
    for (let i = 0; i < value.length; i++) {
        const cell = Object.getOwnPropertyDescriptor(value, i);
        if (!cell || !('value' in cell) || !scalar(cell.value)) return false;
        if (columns && cell.value !== columns[i]) return false;
    }
    return true;
}

// Ordinary client RunView calls also arrive as a one-element RunViews list.
// Reading an accessor twice could change what Apollo actually serializes.
function onlyBatchItem(batch: unknown): unknown {
    if (!batch || typeof batch !== 'object' || types.isProxy(batch) || !Array.isArray(batch) ||
        Object.getPrototypeOf(batch) !== Array.prototype || batch.length !== 1 || 'toJSON' in batch) return;
    const item = Object.getOwnPropertyDescriptor(batch, 0);
    return item && 'value' in item ? item.value : undefined;
}

export interface ViewSignature {
    readonly Text: string;
    readonly IsBatch: boolean;
}

// Only the ordered selection used by the cache-check client is eligible.
// Verify every key before reading it. Extra selections and other statuses
// fall through to Apollo, even when the selected row text is identical.
const checkedKeys = ['success', 'errorMessage', 'results'];
const checkedItemKeys = ['viewIndex', 'status', 'maxUpdatedAt', 'rowCount', 'aggregateResults',
    'errorMessage', 'Columns', 'RowsJSON', 'differentialData'];

function exactFields(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
    if (!plain(value)) return false;
    const keys = Object.keys(value);
    return keys.length === expected.length && keys.every((key, i) => key === expected[i]);
}

function checkedSignature(
    payload: unknown, rowsJSON: StoredText, columns: readonly string[]
): ViewSignature | undefined {
    if (!exactFields(payload, checkedKeys) || payload.success !== true || payload.errorMessage !== null) return;
    const item = onlyBatchItem(payload.results);
    if (!exactFields(item, checkedItemKeys) || item.viewIndex !== 0 || item.status !== 'stale' ||
        item.errorMessage !== null || item.aggregateResults !== null || item.differentialData !== null ||
        !CompactViewText.Matches(rowsJSON, item.RowsJSON) || !simpleField(item.Columns, columns) ||
        (item.maxUpdatedAt !== null && typeof item.maxUpdatedAt !== 'string') ||
        typeof item.rowCount !== 'number' || !Number.isSafeInteger(item.rowCount) || item.rowCount < 0) return;
    // With fixed field order, the timestamp and count are the only varying
    // values outside the verified tuple snapshot. Raw and mapped slots are separate.
    return { Text: JSON.stringify([item.maxUpdatedAt, item.rowCount]), IsBatch: true };
}

/** The shape includes every ordered key and its current value, except the
 * rows and ordered column names checked in full against the same memo entry. */
export function ViewResponseSignature(
    result: FormattedExecutionResult, rowsJSON: StoredText, columns: readonly string[], mapped: boolean
): ViewSignature | undefined {
    if (!plain(result) || !Object.prototype.propertyIsEnumerable.call(result, 'data') ||
        Object.keys(result).some(k => k !== 'data' && result[k] !== undefined)) return;
    const data = result.data;
    if (!plain(data)) return;
    const keys = Object.keys(data);
    if (keys.length !== 1) return;
    const name = keys[0];
    if (!mapped) {
        return name === 'RunViewsWithCacheCheck' ? checkedSignature(data[name], rowsJSON, columns) : undefined;
    }
    const batch = name === 'RunViews';
    if (!batch && name !== 'RunDynamicView' && name !== 'RunViewByName' && name !== 'RunViewByID') return;
    const view = batch ? onlyBatchItem(data[name]) : data[name];
    if (!plain(view) || !Object.prototype.propertyIsEnumerable.call(view, 'RowsJSON') ||
        !CompactViewText.Matches(rowsJSON, view.RowsJSON) || !Object.prototype.propertyIsEnumerable.call(view, 'Success') ||
        view.Success !== true) return;
    // Keep the original key position, but do not store another copy of the same
    // column names in both the single and batch signatures. Omission stays distinct.
    const fields: typeof view = { ...view, RowsJSON: null };
    for (const key of Object.keys(fields)) {
        const isColumns = key === 'Columns';
        if (!simpleField(fields[key], isColumns ? columns : undefined)) return;
        if (isColumns) fields[key] = null;
    }
    return { Text: JSON.stringify({ [name]: batch ? [fields] : fields }), IsBatch: batch };
}
