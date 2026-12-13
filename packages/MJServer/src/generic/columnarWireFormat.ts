import { EntityInfo } from '@memberjunction/core';
import { ReplaceByteArraysWithBase64 } from '@memberjunction/global';

/**
 * Sentinel value placed in a columnar row tuple when a key is genuinely absent (`!(col in row)`)
 * on a sparse row (e.g. a field withheld by field-level security or an optional transport key),
 * distinct from an explicit `null` value. Decoders omit keys whose tuple slot equals this sentinel.
 */
export const COLUMNAR_OMITTED_SENTINEL = '__MJ_COLUMNAR_OMITTED__';

export interface ColumnarSerializedRows {
    /** Ordered column names corresponding to each index in every row tuple. */
    readonly Columns: string[];
    /** Indices into {@link Columns} identifying the entity's primary key column(s). */
    readonly PrimaryKeyColumnIndices: number[];
    /** JSON-encoded 2D tuple array `[[v0, v1, ...], ...]`. */
    readonly RowsJSON: string;
    /** Entity ID shared across all rows in this result set. */
    readonly EntityID: string | null;
}

/**
 * Serializes an array of plain row objects into compact columnar wire format
 * (`Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`).
 *
 * Avoids repeating object property keys for every row (cutting wire bytes ~45–65%)
 * and allows clients to perform a single `JSON.parse(RowsJSON)` instead of N per-row parses.
 */
export function SerializeRowsColumnar(
    rawData: readonly Record<string, unknown>[],
    entityId: string | null | undefined,
    entityInfo: EntityInfo | null | undefined,
): ColumnarSerializedRows {
    const resolvedEntityId = entityId ?? null;
    if (!rawData || rawData.length === 0) {
        return {
            Columns: [],
            PrimaryKeyColumnIndices: [],
            RowsJSON: '[]',
            EntityID: resolvedEntityId,
        };
    }

    const hasBinaryFields = entityInfo?.Fields ? entityInfo.Fields.some((f) => f.IsBinaryFieldType) : false;
    const columns: string[] = [];
    const columnIndexMap = new Map<string, number>();

    // Collect union of column keys in deterministic first-seen order
    for (let i = 0; i < rawData.length; i++) {
        const row = rawData[i];
        if (!row || typeof row !== 'object') {
            continue;
        }
        const keys = Object.keys(row);
        for (let k = 0; k < keys.length; k++) {
            const key = keys[k];
            if (!columnIndexMap.has(key)) {
                columnIndexMap.set(key, columns.length);
                columns.push(key);
            }
        }
    }

    const pkFields = entityInfo?.PrimaryKeys ?? [];
    const primaryKeyColumnIndices: number[] = [];
    for (const pk of pkFields) {
        const idx = columnIndexMap.get(pk.Name);
        if (idx !== undefined) {
            primaryKeyColumnIndices.push(idx);
        } else {
            // Case-insensitive fallback if column casing differs (e.g. mapped code name)
            const lowerPk = pk.Name.toLowerCase();
            const foundIdx = columns.findIndex((c) => c.toLowerCase() === lowerPk);
            if (foundIdx >= 0) {
                primaryKeyColumnIndices.push(foundIdx);
            }
        }
    }

    const colCount = columns.length;
    const tuples: unknown[][] = new Array<unknown[]>(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
        const sourceRow = rawData[i];
        const rowForJson = hasBinaryFields && sourceRow ? ReplaceByteArraysWithBase64(sourceRow) : sourceRow;
        const tuple = new Array<unknown>(colCount);
        for (let c = 0; c < colCount; c++) {
            const col = columns[c];
            // Read each present cell once. A missing or undefined field is omitted,
            // while null, false, zero and the empty string are real values.
            const value = rowForJson && col in rowForJson ? rowForJson[col] : undefined;
            tuple[c] = value === undefined ? COLUMNAR_OMITTED_SENTINEL : value;
        }
        tuples[i] = tuple;
    }

    return {
        Columns: columns,
        PrimaryKeyColumnIndices: primaryKeyColumnIndices,
        RowsJSON: JSON.stringify(tuples),
        EntityID: resolvedEntityId,
    };
}
