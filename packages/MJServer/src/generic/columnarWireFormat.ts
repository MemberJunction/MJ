import { ColumnarMemo, type EncodedRows } from './columnarMemo.js';
import { EntityInfo, LocalCacheManager, ProviderBase } from '@memberjunction/core';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { ReplaceByteArraysWithBase64 } from '@memberjunction/global';

let columnarMemo: ColumnarMemo | undefined;
const fieldMapper = new FieldMapper();

/** Avoid normalization cache work when this response cannot use the tuple cache. */
export function CanMemoizeMappedView(entity: EntityInfo | undefined): boolean {
    return !!columnarMemo && !!entity?.Fields &&
        !entity.Fields.some(field => field.Encrypt || field.IsBinaryFieldType);
}

/**
 * Only the columnar view resolver requests this representation. A regular view
 * renames fields before encoding, whereas cache checks use storage names.
 * Keep the copy and rename inside the encoder so a hit skips both operations.
 * A request that needs API redaction must still take the normal copy/filter path.
 */
export function PrepareMappedView(
    rows: readonly Record<string, unknown>[],
    entity: EntityInfo | undefined
): (() => EncodedRows) | undefined {
    const memo = columnarMemo;
    if (!memo || !LocalCacheManager.IsFullyFrozenResultArray(rows) || !CanMemoizeMappedView(entity)) {
        return undefined;
    }
    // The wire resolver invokes this after its provider timer stops, so cache
    // admission and encoding belong to the same serialization stage as a miss.
    return () => memo.GetOrEncode(rows, () => {
        const copies = rows.map(row => fieldMapper.MapFields({ ...row }));
        return encodeRows(copies, false);
    }, true);
}

/** Internal transport only. Keep the serializer off the provider's shared result. */
export const MappedViewBody = Symbol('MappedViewBody');

/** Called at server startup. Standalone serializers have no cache or configuration dependency. */
export function ConfigureColumnarMemo(budgetMiB = 0): void {
    const configureNormalization = () => {
        const memo = columnarMemo;
        ProviderBase.ConfigureColumnarNormalization(memo ? bytes => memo.Reserve(bytes) : undefined);
    };
    columnarMemo = budgetMiB > 0 ? new ColumnarMemo(budgetMiB * 1024 * 1024, configureNormalization) : undefined;
    configureNormalization();
}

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
    const body = columnarMemo && !hasBinaryFields && Object.isFrozen(rawData)
        ? columnarMemo.GetOrEncode(rawData, () => encodeRows(rawData, false))
        : encodeRows(rawData, hasBinaryFields);

    return BindColumnarMetadata(body, resolvedEntityId, entityInfo);
}

export function BindColumnarMetadata(
    body: EncodedRows,
    resolvedEntityId: string | null,
    entityInfo: EntityInfo | null | undefined,
): ColumnarSerializedRows {
    // Metadata can change independently of the rows, including key order and casing.
    const columns = body.Columns;
    const pkFields = entityInfo?.PrimaryKeys ?? [];
    const primaryKeyColumnIndices: number[] = [];
    for (const pk of pkFields) {
        const idx = columns.indexOf(pk.Name);
        if (idx >= 0) {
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

    return {
        Columns: columns,
        PrimaryKeyColumnIndices: primaryKeyColumnIndices,
        RowsJSON: body.RowsJSON,
        EntityID: resolvedEntityId,
    };
}

function encodeRows(rawData: Parameters<typeof SerializeRowsColumnar>[0], hasBinaryFields: boolean): EncodedRows {
    const columns: string[] = [];
    const seen = new Set<string>();

    // Collect union of column keys in deterministic first-seen order
    for (let i = 0; i < rawData.length; i++) {
        const row = rawData[i];
        if (!row || typeof row !== 'object') {
            continue;
        }
        const keys = Object.keys(row);
        for (let k = 0; k < keys.length; k++) {
            const key = keys[k];
            if (!seen.has(key)) {
                seen.add(key);
                columns.push(key);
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

    return { Columns: columns, RowsJSON: JSON.stringify(tuples) };
}
