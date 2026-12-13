/**
 * Sentinel value emitted by the server in columnar row tuples for genuinely absent keys
 * (preserving exact key-omission semantics for field-level security and sparse rows).
 */
export const COLUMNAR_OMITTED_SENTINEL = '__MJ_COLUMNAR_OMITTED__';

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

    for (let i = 0; i < parsed.length; i++) {
        const tuple = parsed[i];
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
