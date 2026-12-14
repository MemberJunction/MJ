/**
 * Sentinel value emitted by the server in columnar row tuples for genuinely absent keys
 * (preserving exact key-omission semantics for field-level security and sparse rows).
 */
export const COLUMNAR_OMITTED_SENTINEL = '__MJ_COLUMNAR_OMITTED__';

// In Chrome, the first measured memory improvement was at 20 columns.
const MIN_SHAPE_COLUMNS = 20;
// Ten 81-column rows amortized setup. One and five rows were slower in the pilot.
const MIN_SHAPE_ROWS = 10;

function denseRowShape(keys: readonly string[], count: number): Record<string, undefined> | undefined {
    if (count < MIN_SHAPE_ROWS || keys.length < MIN_SHAPE_COLUMNS) return;
    // Keep ordinary assignment semantics for inherited keys, missing headers
    // and custom mappers that return a non-string at runtime.
    for (const key of keys) {
        if (typeof key !== 'string' || key in Object.prototype) return;
    }
    return Object.fromEntries(keys.map(key => [key, undefined]));
}

/**
 * Decodes a columnar RunView response (`Columns` + JSON-encoded 2D `RowsJSON` tuple array)
 * back into plain JavaScript row objects with a single `JSON.parse` call.
 *
 * Optionally accepts a key-mapping transform (such as `FieldMapper.ReverseMapFieldName`)
 * applied once per column header instead of per row × per column.
 */
export function DeserializeColumnarRows<T = Record<string, unknown>>(
    columns: readonly string[] | null | undefined,
    rowsJson: string | null | undefined,
    mapColumnName?: (columnName: string) => string,
): T[] {
    if (!rowsJson || !columns || columns.length === 0) {
        return [];
    }
    const parsed = JSON.parse(rowsJson) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
        return [];
    }

    const colCount = columns.length;
    const mappedColumns = mapColumnName ? columns.map((col) => mapColumnName(col)) : columns;
    const rows = new Array<T>(parsed.length);
    const shape = denseRowShape(mappedColumns, parsed.length);

    for (let i = 0; i < parsed.length; i++) {
        const tuple = parsed[i];
        // Never pre-create an omitted field. A later sparse row in a dense
        // response still needs the original per-cell omission rules.
        if (shape && Array.isArray(tuple) && tuple.length === colCount && !tuple.includes(COLUMNAR_OMITTED_SENTINEL)) {
            const dense: Record<string, unknown> = { ...shape };
            for (let c = 0; c < colCount; c++) dense[mappedColumns[c]] = tuple[c];
            rows[i] = dense as T;
            continue;
        }
        const obj: Record<string, unknown> = {};
        if (Array.isArray(tuple)) {
            const limit = Math.min(colCount, tuple.length);
            for (let c = 0; c < limit; c++) {
                const value = tuple[c];
                if (value !== COLUMNAR_OMITTED_SENTINEL) {
                    obj[mappedColumns[c]] = value;
                }
            }
        }
        rows[i] = obj as T;
    }

    return rows;
}
