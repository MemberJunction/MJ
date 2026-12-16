import { SerializeDenseDatasetRows } from './datasetColumnar.js';
import type { FormattedExecutionResult } from 'graphql';
import { ViewResponseSignature } from './viewResponseSignature.js';
import { ColumnarMemo, type EncodedRows } from './columnarMemo.js';
import { type DatasetItemResultType, EntityInfo, LocalCacheManager, ProviderBase } from '@memberjunction/core';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { ReplaceByteArraysWithBase64 } from '@memberjunction/global';

let columnarMemo: ColumnarMemo | undefined;
// A server configured with a zero budget deliberately skips both forms of
// reuse. Standalone resolver calls with no configuration preserve their API.
let rawRowsConfigured = false;
const fieldMapper = new FieldMapper();

/** Match Apollo's default JSON encoding including the trailing newline. */
export function StringifyGraphQLResult(value: FormattedExecutionResult): string {
    const serialize = () => JSON.stringify(value) + '\n';
    return columnarMemo?.TryStringifyView((rows, columns, mapped) => ViewResponseSignature(value, rows, columns, mapped), serialize) ?? serialize();
}

/** Resolve against current admission and compare the entire final string. */
export function GraphQLReplyIdentity(text: string): object | undefined {
    return columnarMemo?.ReplyIdentity(text);
}

/** Avoid normalization cache work when this response cannot reuse encoded data. */
export function CanMemoizeMappedView(entity: EntityInfo | undefined): boolean {
    return !!columnarMemo && !!entity?.Fields &&
        !entity.Fields.some(field => field.Encrypt || field.IsBinaryFieldType);
}

/**
 * The columnar view resolver requests this representation. A regular view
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
        const uniform = encodeUniformMappedRows(rows);
        if (uniform) return uniform;
        const copies = rows.map(row => fieldMapper.MapFields({ ...row }));
        return encodeRows(copies, false);
    }, true);
}

/**
 * For a regular frozen recordset, run the actual mapper on source positions
 * once. Renaming via delete and insert moves keys to the end, so mapping the
 * list of names alone would give a different wire order.
 */
function encodeUniformMappedRows(rows: readonly ViewRow[]): EncodedRows | undefined {
    if (!rows.length || Object.getPrototypeOf(rows) !== Array.prototype ||
        Object.hasOwn(rows, 'map') || Object.hasOwn(rows, 'constructor')) return;
    const slot = Object.getOwnPropertyDescriptor(rows, 0);
    if (!slot || !('value' in slot) || !rows[0]) return;
    const keys = Object.keys(rows[0]);
    // Small unchanged projections already copy cheaply. Only pursue this when
    // the original loop would rename and delete a property on each row.
    if (!keys.some(key => fieldMapper.MapFieldName(key) !== key)) return;
    const sourceIndex = Object.fromEntries(keys.map((key, i): [string, number] => [key, i]));
    fieldMapper.MapFields(sourceIndex);
    const columns = Object.keys(sourceIndex);
    // Alias collisions keep the mapper's original per-row overwrite semantics.
    if (columns.length !== keys.length || !haveSameMappedShape(rows, keys)) return;

    const positions = new Array<number>(columns.length);
    for (let i = 0; i < columns.length; i++) positions[sourceIndex[columns[i]]] = i;
    const tuples = new Array<unknown[]>(rows.length);
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const tuple = new Array<unknown>(keys.length);
        // Read in source order, exactly once, just as object spread does.
        for (let j = 0; j < keys.length; j++) {
            const value = row[keys[j]];
            tuple[positions[j]] = value === undefined ? COLUMNAR_OMITTED_SENTINEL : value;
        }
        tuples[i] = tuple;
    }
    return { Columns: columns, RowsJSON: JSON.stringify(tuples) };
}

/** Check every shape before any cell read. A late fallback must never invoke
 * earlier getters twice. Symbols are copied by object spread even though they
 * do not become columns, so preserve that behavior via the general path. */
function haveSameMappedShape(rows: readonly ViewRow[], keys: string[]): boolean {
    for (let i = 0; i < rows.length; i++) {
        const slot = Object.getOwnPropertyDescriptor(rows, i);
        if (!slot || !('value' in slot)) return false;
        const row = rows[i];
        if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row) ||
            Object.getOwnPropertySymbols(row).length) return false;
        const current = Object.keys(row);
        if (current.length !== keys.length) return false;
        for (let j = 0; j < keys.length; j++) {
            if (keys[j] !== current[j]) return false;
        }
    }
    return true;
}

const datasetItemKeys = ['EntityID', 'EntityName', 'Code', 'Results', 'LatestUpdateDate', 'Success'] as const;

/** Only the database provider's exact successful envelope is eligible. Preserve
 * custom JSON, accessors, extra keys and other orders via the caller's serializer. */
export function PrepareDatasetItemJson(item: DatasetItemResultType, columnar = false): string | undefined {
    const memo = columnarMemo;
    if ((!memo && !columnar) || Object.getPrototypeOf(item) !== Object.prototype || 'toJSON' in item) return;
    const keys = Object.keys(item);
    if (keys.length !== datasetItemKeys.length) return;
    for (const [index, key] of datasetItemKeys.entries()) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (keys[index] !== key || !descriptor || !('value' in descriptor)) return;
    }

    const { EntityID, EntityName, Code, Results, LatestUpdateDate, Success } = item;
    if (Success !== true || typeof EntityID !== 'string' || typeof EntityName !== 'string' ||
        typeof Code !== 'string' || !(LatestUpdateDate instanceof Date) ||
        Object.getPrototypeOf(LatestUpdateDate) !== Date.prototype || Reflect.ownKeys(LatestUpdateDate).length ||
        !Array.isArray(Results) || Object.getPrototypeOf(Results) !== Array.prototype || 'toJSON' in Results ||
        !LocalCacheManager.IsFullyFrozenResultArray(Results)) return;

    // Serialize every dynamic value with JSON.stringify and preserve insertion order.
    const data = (columnar ? SerializeDenseDatasetRows(Results) : undefined) ?? memo?.GetOrEncodeDataset(Results);
    if (data == null) return;
    return `{"EntityID":${JSON.stringify(EntityID)},"EntityName":${JSON.stringify(EntityName)},` +
        `"Code":${JSON.stringify(Code)},"Results":${data},"LatestUpdateDate":${JSON.stringify(LatestUpdateDate)},"Success":true}`;
}

type ViewRow = Record<string, unknown>;

/**
 * Both wire formats copy and map the same protected result. Defer the work
 * until the resolver knows the final entity metadata and starts its timer.
 */
export function PrepareMappedWireView(rows: readonly ViewRow[], entity: EntityInfo | undefined) {
    const memo = columnarMemo;
    const columnar = PrepareMappedView(rows, entity);
    if (!memo || !columnar) return undefined;

    return {
        Columnar: columnar,
        Rows<T extends { Data: string }>(
            current: EntityInfo | undefined,
            encode: (mapped: ViewRow[]) => T[],
            bind: (row: ViewRow, data: string) => T,
        ): T[] {
            const serialize = () => encode(rows.map(row => fieldMapper.MapFields({ ...row })!));
            // A hit reads the current primary keys from the source, which is
            // equivalent to the mapped copy only for names untouched in both
            // directions. Preserve alias collisions and missing-key semantics.
            if (!CanMemoizeMappedView(current) || current?.PrimaryKeys?.some(({ Name }) =>
                fieldMapper.MapFieldName(Name) !== Name || fieldMapper.ReverseMapFieldName(Name) !== Name)) {
                return serialize();
            }
            return memo.GetOrEncodeRows(rows, serialize, bind);
        }
    };
}

/** A configured server keeps selections under its process budget. Standalone
 * resolvers retain the original per-row cache. Binary values can still change
 * inside a frozen row so they must pass through conversion on every read. */
export function CheckedWireRows<T extends { Data: string }>(
    rows: readonly ViewRow[], binary: boolean, encode: () => T[], bind: (row: ViewRow, data: string) => T
): T[] | undefined {
    if (!rawRowsConfigured) return;
    if (!columnarMemo || binary || !Object.isFrozen(rows)) return encode();
    return columnarMemo.GetOrEncodeCheckedRows(rows, encode, bind);
}

/** Internal transport only. Keep the serializer off the provider's shared result. */
export const MappedViewBody = Symbol('MappedViewBody');

/** Called at server startup. Standalone serializers have no cache or configuration dependency. */
export function ConfigureColumnarMemo(budgetMiB?: number): void {
    rawRowsConfigured = budgetMiB != null;
    const configureNormalization = () => {
        const memo = columnarMemo;
        ProviderBase.ConfigureColumnarNormalization(memo ? (bytes, rows, source) => memo.Reserve(bytes, rows, source) : undefined, memo);
    };
    columnarMemo = budgetMiB != null && budgetMiB > 0 ? new ColumnarMemo(budgetMiB * 1024 * 1024, configureNormalization) : undefined;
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
