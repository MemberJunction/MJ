/**
 * @fileoverview An {@link IClusterVectorSource} backed by MJ Entity Record
 * Documents.
 *
 * Reads persisted embeddings from `MJ: Entity Record Documents` via RunView — the
 * binary `VectorBinary` column (little-endian float32 bytes) when it holds a valid
 * vector, else the JSON `VectorJSON` column. Works anywhere a metadata provider is configured (server or client),
 * because it goes through the standard RunView path rather than raw SQL.
 *
 * Supports both single-document and **multi-entity-document** clustering. When
 * {@link ClusterConfig.EntityDocumentIDs} contains more than one ID, vectors from
 * all of them are merged into one analysis — but only after validating they share
 * the same embedding model + dimensionality. Incompatible combinations are
 * hard-blocked (an Error is thrown) rather than producing a meaningless layout,
 * because vectors from different embedding spaces are not co-clusterable.
 */

import { CompositeKey, PickPreferredEntityDocument, RunView, RunViewParams, UserInfo, LogError, Metadata, IMetadataProvider, EntityInfo } from '@memberjunction/core';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    MJEntityRecordDocumentEntity,
    MJEntityDocumentEntity,
} from '@memberjunction/core-entities';
import { DecodeVectorBinary } from '@memberjunction/ai-vectors-memory';
import { ClusterConfig, ClusterInputVector, IClusterVectorSource, VectorChunk } from '../types';

/** Default keyset page size used by {@link EntityDocumentVectorSource.StreamVectors}. */
export const DEFAULT_VECTOR_STREAM_PAGE_SIZE = 2_000; // Tuning: default RunView keyset page size balancing round-trips and chunk memory

/** Maximum keyset page size permitted per `RunView` query in {@link EntityDocumentVectorSource.StreamVectors}. */
export const MAX_VECTOR_STREAM_PAGE_SIZE = 5_000; // Tuning: upper bound per RunView keyset query to avoid oversized wire payloads

/** A data provider that screens caller SQL clauses for the acting user. */
interface ClauseScreeningProvider {
    ScreenClientClause(clause: string, label: string, contextUser?: UserInfo, entityInfo?: EntityInfo): void;
}

function canScreenClauses(provider: IMetadataProvider | undefined): provider is IMetadataProvider & ClauseScreeningProvider {
    return !!provider && 'ScreenClientClause' in provider && typeof provider.ScreenClientClause === 'function';
}

/** Throws unless every value is a UUID. */
function assertUUIDs(values: string[], name: string): void {
    if (values.some((v) => !IsValidUUID(v))) {
        throw new Error(`${name} must be UUIDs`);
    }
}

/**
 * Fetches clustering input vectors from persisted Entity Record Documents.
 */
export class EntityDocumentVectorSource implements IClusterVectorSource {
    /** RunView scoped to the per-request provider (falls back to global for single-provider callers). */
    private rv(): RunView {
        return this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
    }

    /**
     * @param contextUser User context for the RunView calls (required server-side).
     * @param provider Per-request metadata provider — pass it on a multi-user server so
     *   all reads use the caller's connection/security context, not the process global.
     */
    constructor(
        private readonly contextUser?: UserInfo,
        private readonly provider?: IMetadataProvider,
    ) {}

    /** @inheritdoc */
    public async FetchVectors(config: ClusterConfig): Promise<ClusterInputVector[]> {
        const entityDocumentIDs = await this.resolveEntityDocumentIDs(config);
        if (entityDocumentIDs.length === 0) {
            LogError('EntityDocumentVectorSource: could not resolve any Entity Document ID to source vectors from.');
            return [];
        }

        // Multi-entity hard-block: refuse to merge incompatible embedding spaces.
        if (entityDocumentIDs.length > 1) {
            await this.assertCompatibleDocuments(entityDocumentIDs);
        }

        const vectors: ClusterInputVector[] = [];
        for (const docID of entityDocumentIDs) {
            const records = await this.fetchRecords(docID, config);
            vectors.push(...this.toInputVectors(records));
        }

        // Runtime safety net: even with the same model, refuse a mixed-length set.
        this.assertUniformDimensionality(vectors);
        return vectors;
    }

    /**
     * Stream vectors incrementally in keyset-paginated (`AfterKey`) chunks using
     * `RunView` with `ResultType: 'simple'`, bypassing the single-query 5,000-row
     * ceiling of {@link FetchVectors} while keeping Node memory bounded to one page.
     *
     * Pages are ordered deterministically by primary key (`ID ASC`) across both SQL Server
     * and PostgreSQL, skipping empty decoded pages and enforcing uniform vector dimensionality
     * across chunks. Honors optional `config.MaxVectors` and terminates cleanly with zero
     * extra queries if the caller breaks early out of `for await`.
     *
     * @param config Clustering configuration (entity, document(s), optional `Filter` and `MaxVectors`).
     * @param pageSize Number of records per keyset page (defaults to {@link DEFAULT_VECTOR_STREAM_PAGE_SIZE},
     *   clamped to `[1, MAX_VECTOR_STREAM_PAGE_SIZE]`).
     * @returns Async generator yielding non-empty {@link VectorChunk} batches.
     */
    public async *StreamVectors(
        config: ClusterConfig,
        pageSize: number = DEFAULT_VECTOR_STREAM_PAGE_SIZE,
    ): AsyncGenerator<VectorChunk, void, undefined> {
        const effectivePageSize = resolveStreamPageSize(pageSize);
        const maxVectors = resolveMaxVectorsCeiling(config.MaxVectors);
        if (maxVectors === 0) {
            return;
        }

        const entityDocumentIDs = await this.resolveEntityDocumentIDs(config);
        if (entityDocumentIDs.length === 0) {
            LogError('EntityDocumentVectorSource: could not resolve any Entity Document ID to stream vectors from.');
            return;
        }

        if (entityDocumentIDs.length > 1) {
            await this.assertCompatibleDocuments(entityDocumentIDs);
        }

        const trimmedFilter = config.Filter?.trim() ?? '';
        if (trimmedFilter.length > 0) {
            this.screenCallerFilter(trimmedFilter);
        }

        const state: { TotalYielded: number; ExpectedDimensions: number | undefined } = {
            TotalYielded: 0,
            ExpectedDimensions: undefined,
        };
        for (const docID of entityDocumentIDs) {
            if (maxVectors !== undefined && state.TotalYielded >= maxVectors) {
                return;
            }
            yield* this.streamDocumentPages(docID, trimmedFilter, effectivePageSize, maxVectors, state);
        }
    }

    /**
     * Count total vectorized `MJ: Entity Record Documents` rows matching `config` without
     * loading vector payloads (`ResultType: 'count_only'`), honoring optional `MaxVectors`.
     */
    public async CountVectors(config: ClusterConfig): Promise<number> {
        const maxVectors = resolveMaxVectorsCeiling(config.MaxVectors);
        if (maxVectors === 0) {
            return 0;
        }

        const entityDocumentIDs = await this.resolveEntityDocumentIDs(config);
        if (entityDocumentIDs.length === 0) {
            return 0;
        }
        if (entityDocumentIDs.length > 1) {
            await this.assertCompatibleDocuments(entityDocumentIDs);
        }

        const trimmedFilter = config.Filter?.trim() ?? '';
        if (trimmedFilter.length > 0) {
            this.screenCallerFilter(trimmedFilter);
        }

        let total = 0;
        const rv = this.rv();
        for (const docID of entityDocumentIDs) {
            const filterParts: string[] = [
                `EntityDocumentID = '${docID}'`,
                `(VectorBinary IS NOT NULL OR VectorJSON IS NOT NULL)`,
            ];
            if (trimmedFilter.length > 0) {
                filterParts.push(`(${trimmedFilter})`);
            }
            const res = await rv.RunView<MJEntityRecordDocumentEntity>(
                {
                    EntityName: 'MJ: Entity Record Documents',
                    ExtraFilter: filterParts.join(' AND '),
                    ResultType: 'count_only',
                },
                this.contextUser,
            );
            if (!res.Success) {
                LogError(`EntityDocumentVectorSource.CountVectors: RunView failed: ${res.ErrorMessage}`);
                throw new Error('EntityDocumentVectorSource.CountVectors: failed to count matching vectors');
            }
            total += res.TotalRowCount ?? 0;
            if (maxVectors !== undefined && total >= maxVectors) {
                return maxVectors;
            }
        }
        return total;
    }

    /** Stream keyset-paginated chunks for a single Entity Document ID. */
    private async *streamDocumentPages(
        docID: string,
        screenedFilter: string,
        pageSize: number,
        maxVectors: number | undefined,
        state: { TotalYielded: number; ExpectedDimensions: number | undefined },
    ): AsyncGenerator<VectorChunk, void, undefined> {
        let afterKey: CompositeKey | undefined;
        let previousCursorId: string | undefined;

        while (true) {
            const remaining = maxVectors !== undefined ? maxVectors - state.TotalYielded : undefined;
            if (remaining !== undefined && remaining <= 0) {
                return;
            }
            const requestMaxRows = remaining !== undefined ? Math.min(pageSize, remaining) : pageSize;
            const rawRows = await this.fetchRecordPage(docID, screenedFilter, requestMaxRows, afterKey);
            if (rawRows.length === 0) {
                return;
            }

            let chunk = this.toInputVectors(rawRows);
            state.ExpectedDimensions = this.assertChunkDimensionality(chunk, state.ExpectedDimensions);
            if (remaining !== undefined && chunk.length > remaining) {
                chunk = chunk.slice(0, remaining);
            }
            if (chunk.length > 0) {
                state.TotalYielded += chunk.length;
                yield chunk;
            }
            if (rawRows.length < requestMaxRows || (maxVectors !== undefined && state.TotalYielded >= maxVectors)) {
                return;
            }

            const lastRowId = rawRows[rawRows.length - 1].ID;
            afterKey = advanceAfterKeyCursor(lastRowId, previousCursorId);
            previousCursorId = lastRowId;
        }
    }

    /**
     * Resolve the set of Entity Document IDs to source vectors from. Prefers the
     * explicit multi-doc list; falls back to the single ID; finally resolves the
     * first active document for the config's entity.
     */
    private async resolveEntityDocumentIDs(config: ClusterConfig): Promise<string[]> {
        if (config.EntityDocumentIDs && config.EntityDocumentIDs.length > 0) {
            const ids = config.EntityDocumentIDs.filter((id) => !!id && id.trim().length > 0);
            assertUUIDs(ids, 'EntityDocumentIDs');
            return ids;
        }
        const single = await this.resolveSingleEntityDocumentID(config);
        return single ? [single] : [];
    }

    /** Resolve a single Entity Document ID, defaulting to the entity's preferred active document. */
    private async resolveSingleEntityDocumentID(config: ClusterConfig): Promise<string | null> {
        if (config.EntityDocumentID) {
            assertUUIDs([config.EntityDocumentID], 'EntityDocumentID');
            return config.EntityDocumentID;
        }
        if (!config.EntityName && !config.EntityID) {
            return null;
        }

        const filterParts: string[] = [`Status = 'Active'`];
        if (config.EntityID) {
            assertUUIDs([config.EntityID], 'EntityID');
            filterParts.push(`EntityID = '${config.EntityID}'`);
        } else if (config.EntityName) {
            const md = this.provider ?? new Metadata();
            const entity = md.EntityByName(config.EntityName);
            if (!entity) {
                return null;
            }
            filterParts.push(`EntityID = '${entity.ID}'`);
        }

        const rv = this.rv();
        const result = await rv.RunView<MJEntityDocumentEntity>(
            {
                EntityName: 'MJ: Entity Documents',
                ExtraFilter: filterParts.join(' AND '),
                Fields: ['ID', 'VectorIndexID', '__mj_CreatedAt'],
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            this.contextUser,
        );
        if (!result.Success) {
            LogError(`EntityDocumentVectorSource: could not load the entity's documents: ${result.ErrorMessage}`);
            return null;
        }
        return PickPreferredEntityDocument(result.Results)?.ID ?? null;
    }

    /**
     * Validate that all selected Entity Documents share the same embedding model
     * (AIModelID). Throws a descriptive Error on mismatch — the caller surfaces it
     * to the user instead of running clustering over incomparable vectors.
     */
    private async assertCompatibleDocuments(docIDs: string[]): Promise<void> {
        const idList = docIDs.map((id) => `'${id}'`).join(', ');
        const rv = this.rv();
        const result = await rv.RunView<MJEntityDocumentEntity>(
            {
                EntityName: 'MJ: Entity Documents',
                ExtraFilter: `ID IN (${idList})`,
                ResultType: 'simple',
            },
            this.contextUser,
        );
        if (!result.Success) {
            LogError(`EntityDocumentVectorSource: could not validate selected entity documents: ${result.ErrorMessage}`);
            throw new Error('Could not validate selected entity documents');
        }

        const docs = result.Results;
        const unvectorizedDocs = docs.filter((d) => !d.AIModelID || d.AIModelID.trim().length === 0);
        if (unvectorizedDocs.length > 0) {
            const summary = unvectorizedDocs.map((d) => `"${d.Name}"`).join(', ');
            throw new Error(
                `Cannot cluster documents without an embedding model (e.g. Context documents without vectorization). ` +
                `Selected: ${summary}. Choose documents that are vectorized with an embedding model.`,
            );
        }

        const distinctModels = new Set(docs.map((d) => (d.AIModelID || '').toLowerCase()));
        if (distinctModels.size > 1) {
            const summary = docs.map((d) => `"${d.Name}" (${d.AIModel || 'unknown model'})`).join(', ');
            throw new Error(
                `Cannot cluster across documents that use different embedding models — their vectors live in ` +
                `different spaces and are not comparable. Selected: ${summary}. ` +
                `Choose documents that all use the same embedding model.`,
            );
        }
    }

    /** Fetch the entity record documents that carry a vector (binary or JSON) for one document. */
    private async fetchRecords(
        entityDocumentID: string,
        config: ClusterConfig,
    ): Promise<MJEntityRecordDocumentEntity[]> {
        const filterParts: string[] = [`EntityDocumentID = '${entityDocumentID}'`, `(VectorBinary IS NOT NULL OR VectorJSON IS NOT NULL)`];
        if (config.Filter && config.Filter.trim().length > 0) {
            this.screenCallerFilter(config.Filter.trim());
            filterParts.push(`(${config.Filter.trim()})`);
        }

        const rv = this.rv();
        const result = await rv.RunView<MJEntityRecordDocumentEntity>(
            {
                EntityName: 'MJ: Entity Record Documents',
                ExtraFilter: filterParts.join(' AND '),
                MaxRows: config.MaxRecords && config.MaxRecords > 0 ? config.MaxRecords : 5000,
                ResultType: 'simple',
                // VectorBinary is a binary field, omitted from RunView unless asked for. Over the wire it is
                // base64 (~5.3 chars per dimension), still far smaller than VectorJSON's decimal text.
                IncludeBinaryFields: true,
                // Only the columns toInputVectors reads, so DocumentText is never loaded.
                Fields: ['ID', 'RecordID', 'EntityID', 'Entity', 'EntityDocumentID', 'VectorBinary', 'VectorJSON'],
                // A cached RunView fetches every column so its slot can serve any field set, which would
                // pull each record's DocumentText here and hold every vector in the cache. Bypass it so
                // Fields is honoured.
                BypassCache: true,
            },
            this.contextUser,
        );
        if (!result.Success) {
            LogError(`EntityDocumentVectorSource: RunView failed: ${result.ErrorMessage}`);
            return [];
        }
        return result.Results;
    }

    /** Fetch a single keyset-paginated (`AfterKey`) page of record documents for streaming. */
    private async fetchRecordPage(
        entityDocumentID: string,
        screenedFilter: string,
        maxRows: number,
        afterKey?: CompositeKey,
    ): Promise<MJEntityRecordDocumentEntity[]> {
        const filterParts: string[] = [
            `EntityDocumentID = '${entityDocumentID}'`,
            `(VectorBinary IS NOT NULL OR VectorJSON IS NOT NULL)`,
        ];
        if (screenedFilter.length > 0) {
            filterParts.push(`(${screenedFilter})`);
        }

        const params: RunViewParams = {
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: filterParts.join(' AND '),
            OrderBy: 'ID ASC',
            MaxRows: maxRows,
            ResultType: 'simple',
            IncludeBinaryFields: true,
            Fields: ['ID', 'RecordID', 'EntityID', 'Entity', 'EntityDocumentID', 'VectorBinary', 'VectorJSON'],
            BypassCache: true,
            SkipTotalRowCount: true,
            ...(afterKey ? { AfterKey: afterKey } : {}),
        };

        const rv = this.rv();
        const result = await rv.RunView<MJEntityRecordDocumentEntity>(params, this.contextUser);
        if (!result.Success) {
            LogError(`EntityDocumentVectorSource.StreamVectors: RunView failed: ${result.ErrorMessage}`);
            throw new Error('EntityDocumentVectorSource.StreamVectors: failed to fetch vector page');
        }
        return result.Results;
    }

    /**
     * Throws unless the data provider's client clause screen accepts the caller's `Filter` for the
     * context user. Refuses when the provider cannot screen.
     */
    private screenCallerFilter(filter: string): void {
        const provider = this.provider ?? Metadata.Provider;
        const entityInfo = provider?.EntityByName('MJ: Entity Record Documents');
        if (!canScreenClauses(provider) || !entityInfo) {
            throw new Error('Filter refused: the data provider cannot screen it');
        }
        provider.ScreenClientClause(filter, 'Filter', this.contextUser, entityInfo);
    }

    /** Convert record documents to input vectors: VectorBinary when valid, else VectorJSON. */
    private toInputVectors(records: MJEntityRecordDocumentEntity[]): ClusterInputVector[] {
        const vectors: ClusterInputVector[] = [];
        for (const r of records) {
            const parsed = this.readVector(r);
            if (!parsed) {
                continue;
            }
            vectors.push({
                Key: r.RecordID,
                Vector: parsed,
                Label: r.RecordID,
                // EntityName is surfaced so the renderer can color points by source
                // entity (the "color by entity" legend mode for multi-entity runs).
                Metadata: { EntityID: r.EntityID, EntityName: r.Entity, EntityDocumentID: r.EntityDocumentID },
            });
        }
        return vectors;
    }

    /**
     * Throw if the merged vector set contains more than one vector length —
     * different dimensionalities cannot be projected/clustered together. This is a
     * runtime safety net behind the model-equality check in
     * {@link assertCompatibleDocuments}.
     */
    private assertUniformDimensionality(vectors: ClusterInputVector[]): void {
        if (vectors.length === 0) {
            return;
        }
        const lengths = new Set(vectors.map((v) => v.Vector.length));
        if (lengths.size > 1) {
            const sizes = [...lengths].sort((a, b) => a - b).join(', ');
            throw new Error(
                `Cannot cluster vectors of differing dimensionality (found lengths: ${sizes}). ` +
                `All selected documents must use the same embedding model.`,
            );
        }
    }

    /** Validate uniform dimensionality incrementally across streamed vector chunks. */
    private assertChunkDimensionality(chunk: ClusterInputVector[], expectedDimensions: number | undefined): number | undefined {
        let expected = expectedDimensions;
        for (const item of chunk) {
            const len = item.Vector.length;
            if (expected === undefined) {
                expected = len;
            } else if (len !== expected) {
                const sizes = [expected, len].sort((a, b) => a - b).join(', ');
                throw new Error(
                    `Cannot cluster vectors of differing dimensionality (found lengths: ${sizes}). ` +
                    `All selected documents must use the same embedding model.`,
                );
            }
        }
        return expected;
    }

    /**
     * Reads one record document's vector. The binary column is preferred — decoding is a copy, not a
     * parse — and is rejected whole if it holds a non-finite value; the JSON column is the fallback for
     * rows written before `VectorBinary` existed.
     */
    private readVector(record: MJEntityRecordDocumentEntity): number[] | null {
        const binary = DecodeVectorBinary(record.VectorBinary);
        if (binary) {
            return Array.from(binary);
        }
        return this.parseVector(record.VectorJSON);
    }

    /** Parse a VectorJSON string into a number[] of finite values, or null. */
    private parseVector(json: string | null): number[] | null {
        if (!json) {
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(json);
            if (!Array.isArray(parsed)) {
                return null;
            }
            const nums = parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
            return nums.length > 0 ? nums : null;
        } catch {
            return null;
        }
    }
}

function resolveStreamPageSize(pageSize: number): number {
    if (!Number.isFinite(pageSize) || pageSize <= 0) {
        throw new Error(`EntityDocumentVectorSource.StreamVectors pageSize must be a positive finite number, got ${pageSize}`);
    }
    return Math.min(Math.max(1, Math.trunc(pageSize)), MAX_VECTOR_STREAM_PAGE_SIZE);
}

function resolveMaxVectorsCeiling(maxVectors: number | undefined): number | undefined {
    if (maxVectors === undefined) {
        return undefined;
    }
    if (!Number.isFinite(maxVectors) || maxVectors < 0) {
        throw new Error(`ClusterConfig.MaxVectors must be a non-negative finite number, got ${maxVectors}`);
    }
    return Math.trunc(maxVectors);
}

function advanceAfterKeyCursor(lastRowId: string | undefined, previousCursorId: string | undefined): CompositeKey {
    if (!lastRowId || String(lastRowId).trim().length === 0) {
        throw new Error('EntityDocumentVectorSource.StreamVectors: received row without primary key ID; cannot advance AfterKey cursor.');
    }
    if (previousCursorId !== undefined && UUIDsEqual(lastRowId, previousCursorId)) {
        throw new Error(`EntityDocumentVectorSource.StreamVectors: AfterKey cursor stalled on ID '${lastRowId}'.`);
    }
    return CompositeKey.FromID(lastRowId); // first-pk-ok: 'MJ: Entity Record Documents' uses single-column ID PK for keyset AfterKey cursor
}
