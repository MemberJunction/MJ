/**
 * @fileoverview On-demand and post-save vector synchronization for Canon `MJ: Graph Concepts` and
 * Canon Grounding Entity Documents into Canon's configured writable vector index (findings 121 & 122).
 *
 * Uses cross-database `NOT EXISTS` freshness filters against `MJ: Entity Record Documents` so
 * steady-state runs return 0 rows (zero whole-graph / full-catalog loads) while automatically
 * catching up pre-existing, manually authored, or edited concepts and grounding targets.
 *
 * @module @memberjunction/content-pipeline
 */

import { CompositeKey, IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJActionEntity,
    MJAISkillEntity,
    MJEntityAlternateBaseViewEntity,
    MJEntityEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJQueryEntity,
} from '@memberjunction/core-entities';
import type { RecordMetadata, VectorRecord } from '@memberjunction/ai-vectordb';
import {
    EscapeSQLString,
    GetGlobalObjectStore,
    NormalizeUUID,
    SafeJSONParse,
    UUIDSet,
} from '@memberjunction/global';
import type { ResolvedGraphOverlayConfig } from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import {
    CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
    CanonEmbeddingConfigResolver,
    IsCanonEmbeddingConfigResolved,
    type CanonEmbeddingConfigResolved,
} from './CanonEmbeddingConfig.js';
import {
    BuildEntityDocumentVectorID,
    EmbedSingleTextForCanon,
    EmbedTextsForCanon,
    RenderConceptEmbeddingText,
    ResolveActiveTemplateContentID,
    ResolveCanonConceptsEntityDocument,
    ResolveCanonGroundingEntityDocuments,
    UpsertCanonEntityRecordDocument,
    type ResolvedCanonEntityDocument,
} from './CanonVectorStore.js';

/** Global store key shared with `MJGraphConceptEntityServer` for post-save concept vector sync. */
export const GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_HOOK__';

/** Global store key backing the process-wide short-TTL sync freshness cache. */
const SYNC_CACHE_GLOBAL_KEY = '___CANON_VECTOR_SYNC_TTL_CACHE__';

/** In-process TTL so multi-item batches avoid redundant freshness probes while still staying fresh. */
const SYNC_FRESHNESS_TTL_MS = 30_000; // 30s collapses back-to-back batch items; post-save hook invalidates immediately on edit

/** Bounded page size for missing/stale DB queries (never uses `IgnoreMaxRows: true`). */
const SYNC_QUERY_PAGE_SIZE = 100; // Keeps each SQL page small while converging quickly on large graphs/catalogs

/** Texts embedded per `AIEmbeddingRunner` batch request. */
const EMBED_BATCH_SIZE = 32; // Stays comfortably inside provider batch request size limits across embedding vendors

/** Safety ceiling on pagination iterations per sync invocation to prevent infinite loops on clock anomalies. */
const MAX_SYNC_PAGES = 200; // Caps one sync call at 20,000 rows even if a misconfigured clock never clears the diff predicate

/** Options for {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedOptions {
    /** Bypass the short-TTL process cache and immediately probe the database. */
    readonly Force?: boolean;
}

/** Result of {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedResult {
    readonly SyncedCount: number;
    readonly SkippedFromCache: boolean;
}

/** Result of {@link SyncSingleGraphConceptVector}. */
export interface SyncSingleGraphConceptResult {
    readonly Synced: boolean;
    readonly SkippedUnconfigured: boolean;
    readonly VectorID?: string;
}

/** Options for {@link EnsureCanonGroundingTargetsIndexed}. */
export interface EnsureCanonGroundingTargetsOptions {
    /** Bypass the short-TTL process cache and immediately probe the database. */
    readonly Force?: boolean;
    /** Optional subset of Canon Grounding Entity Document names to sync. */
    readonly EntityDocumentNames?: readonly string[];
    /** Optional per-document row cap (useful for bounded incremental or test runs). */
    readonly MaxRecordsPerDocument?: number;
}

/** Result of {@link EnsureCanonGroundingTargetsIndexed}. */
export interface EnsureCanonGroundingTargetsResult {
    readonly SyncedCount: number;
    readonly DocumentCount: number;
    readonly SkippedFromCache: boolean;
}

/** Minimal concept shape accepted by {@link SyncSingleGraphConceptVector}. */
export type SyncableGraphConceptRecord = Pick<
    MJGraphConceptEntity,
    | 'ID'
    | 'GraphID'
    | 'Name'
    | 'ConceptType'
    | 'ConceptTypeID'
    | 'Synonyms'
    | 'Description'
    | 'Specification'
    | 'Status'
    | '__mj_UpdatedAt'
>;

type ConceptSyncRow = SyncableGraphConceptRecord;

type GroundingEntityRow = Pick<MJEntityEntity, 'ID' | 'SchemaName' | 'Name' | 'Description' | '__mj_UpdatedAt'>;
type GroundingAbvRow = Pick<
    MJEntityAlternateBaseViewEntity,
    'ID' | 'Entity' | 'DisplayName' | 'Name' | 'SchemaName' | 'ViewName' | 'Description' | '__mj_UpdatedAt'
>;
type GroundingQueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'Category' | 'UserQuestion' | 'Description' | '__mj_UpdatedAt'>;
type GroundingActionRow = Pick<MJActionEntity, 'ID' | 'Name' | 'Category' | 'Description' | '__mj_UpdatedAt'>;
type GroundingSkillRow = Pick<MJAISkillEntity, 'ID' | 'Name' | 'Category' | 'Description' | '__mj_UpdatedAt'>;

type AnyGroundingRow = GroundingEntityRow | GroundingAbvRow | GroundingQueryRow | GroundingActionRow | GroundingSkillRow;

interface GroundingEntitySpec {
    readonly Fields: string[];
    readonly BaseFilter: string;
    readonly RenderText: (row: AnyGroundingRow) => string;
}

/**
 * Renders grounding target text matching the shipped `metadata/entity-documents/templates/*-canon.njk`
 * templates so sync vectors match `EntityVectorSyncer` output byte-for-byte.
 */
export function RenderGroundingTargetEmbeddingText(entityName: string, row: AnyGroundingRow): string {
    switch (entityName) {
        case 'MJ: Entities': {
            const r = row as GroundingEntityRow;
            return [`Entity: ${r.SchemaName}.${r.Name}`, r.Description ?? ''].join('\n').trim();
        }
        case 'MJ: Entity Alternate Base Views': {
            const r = row as GroundingAbvRow;
            const display = r.DisplayName && r.DisplayName.trim().length > 0 ? r.DisplayName : r.Name;
            const viewQualified = r.SchemaName && r.SchemaName.trim().length > 0 ? `${r.SchemaName}.${r.ViewName}` : r.ViewName;
            return [`Alternate Base View: ${r.Entity ?? ''} — ${display} (${viewQualified})`, r.Description ?? ''].join('\n').trim();
        }
        case 'MJ: Queries': {
            const r = row as GroundingQueryRow;
            const header = `Query: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`;
            const parts = [header];
            if (r.UserQuestion) {
                parts.push(`Question: ${r.UserQuestion}`);
            }
            if (r.Description) {
                parts.push(r.Description);
            }
            return parts.join('\n').trim();
        }
        case 'MJ: Actions': {
            const r = row as GroundingActionRow;
            const header = `Action: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`;
            return [header, r.Description ?? ''].join('\n').trim();
        }
        case 'MJ: AI Skills': {
            const r = row as GroundingSkillRow;
            const header = `AI Skill: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`;
            return [header, r.Description ?? ''].join('\n').trim();
        }
        default: {
            const fallback = row as { Name?: string; Description?: string | null };
            return [fallback.Name ?? '', fallback.Description ?? ''].filter((s) => s.length > 0).join('\n').trim();
        }
    }
}

const GROUNDING_ENTITY_SPECS: Readonly<Record<string, GroundingEntitySpec>> = {
    'MJ: Entities': {
        Fields: ['ID', 'SchemaName', 'Name', 'Description', '__mj_UpdatedAt'],
        BaseFilter: WhereEqual({ Status: 'Active' }),
        RenderText: (row) => RenderGroundingTargetEmbeddingText('MJ: Entities', row),
    },
    'MJ: Entity Alternate Base Views': {
        Fields: ['ID', 'Entity', 'DisplayName', 'Name', 'SchemaName', 'ViewName', 'Description', '__mj_UpdatedAt'],
        BaseFilter: WhereEqual({ Status: 'Active' }),
        RenderText: (row) => RenderGroundingTargetEmbeddingText('MJ: Entity Alternate Base Views', row),
    },
    'MJ: Queries': {
        Fields: ['ID', 'Name', 'Category', 'UserQuestion', 'Description', '__mj_UpdatedAt'],
        BaseFilter: WhereEqual({ Status: 'Approved' }),
        RenderText: (row) => RenderGroundingTargetEmbeddingText('MJ: Queries', row),
    },
    'MJ: Actions': {
        Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'],
        BaseFilter: WhereEqual({ Status: 'Active' }),
        RenderText: (row) => RenderGroundingTargetEmbeddingText('MJ: Actions', row),
    },
    'MJ: AI Skills': {
        Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'],
        BaseFilter: WhereEqual({ Status: 'Active' }),
        RenderText: (row) => RenderGroundingTargetEmbeddingText('MJ: AI Skills', row),
    },
};

/**
 * Ensures every `MJ: Graph Concepts` row in `graphID` that is missing or stale relative to
 * `MJ: Entity Record Documents` for `(Canon Graph Concepts, config.VectorIndex.ID)` is embedded
 * using Canon's pinned model and upserted into `config.VectorDB` + `MJ: Entity Record Documents`.
 *
 * Steady-state runs return 0 rows from the database (zero whole-graph load). Throws clearly if
 * the `Canon Graph Concepts` Entity Document is missing/inactive or if any DB/vector write fails.
 */
export async function EnsureCanonConceptsIndexedForGraph(
    graphID: string,
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
    options?: EnsureCanonConceptsIndexedOptions,
): Promise<EnsureCanonConceptsIndexedResult> {
    const cacheKey = conceptSyncCacheKey(graphID, config.VectorIndex.ID);
    const cache = getSyncFreshnessCache();
    const now = Date.now();
    if (!options?.Force) {
        const lastSynced = cache.get(cacheKey);
        if (lastSynced !== undefined && now - lastSynced < SYNC_FRESHNESS_TTL_MS) {
            return { SyncedCount: 0, SkippedFromCache: true };
        }
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        const msg =
            `EnsureCanonConceptsIndexedForGraph failed: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' ` +
            `was not found in 'MJ: Entity Documents'.`;
        LogError(msg);
        throw new Error(msg);
    }

    const templateContentID = await ResolveActiveTemplateContentID(conceptsDoc.TemplateID, contextUser, provider);
    const diffFilter = buildMissingOrStaleConceptFilter(graphID, conceptsDoc.ID, config.VectorIndex.ID, provider);
    const rv = RunView.FromMetadataProvider(provider);
    const processed = new UUIDSet();
    let syncedCount = 0;

    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
        const res = await rv.RunView<ConceptSyncRow>(
            {
                EntityName: 'MJ: Graph Concepts',
                Fields: [
                    'ID',
                    'GraphID',
                    'Name',
                    'ConceptType',
                    'ConceptTypeID',
                    'Synonyms',
                    'Description',
                    'Specification',
                    'Status',
                    '__mj_UpdatedAt',
                ],
                ExtraFilter: diffFilter,
                OrderBy: 'ID ASC',
                MaxRows: SYNC_QUERY_PAGE_SIZE,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `EnsureCanonConceptsIndexedForGraph: failed reading stale concepts for GraphID '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }

        const batchRows = (res.Results ?? []).filter((r) => !processed.Has(r.ID));
        if (batchRows.length === 0) {
            break;
        }

        for (let i = 0; i < batchRows.length; i += EMBED_BATCH_SIZE) {
            const chunk = batchRows.slice(i, i + EMBED_BATCH_SIZE);
            const texts = chunk.map((row) =>
                RenderConceptEmbeddingText({
                    Name: row.Name,
                    ConceptType: row.ConceptType ?? 'Term',
                    Synonyms: parseSynonyms(row.Synonyms),
                    Description: row.Description,
                    Specification: row.Specification,
                }),
            );
            const vectors = await EmbedTextsForCanon(
                texts,
                config,
                contextUser,
                provider,
                signal,
                'Canon graph concepts vector sync',
            );

            const vectorRecords: VectorRecord[] = [];
            const erdPayloads: Array<{
                Row: ConceptSyncRow;
                DocumentText: string;
                VectorID: string;
                Vector: number[];
            }> = [];

            for (let j = 0; j < chunk.length; j++) {
                const row = chunk[j];
                const vector = vectors[j];
                const documentText = texts[j];
                const compositeKey = CompositeKey.FromID(row.ID).ToConcatenatedString(); // first-pk-ok: single PK ID
                const vectorID = BuildEntityDocumentVectorID(conceptsDoc.ID, row.ID, conceptsDoc.VectorIdStrategy);
                const metadata: RecordMetadata = {
                    RecordID: compositeKey,
                    Entity: 'MJ: Graph Concepts',
                    EntityDocumentID: conceptsDoc.ID,
                    ...(templateContentID ? { TemplateID: templateContentID } : {}),
                    GraphID: NormalizeUUID(graphID),
                    Status: row.Status,
                    Name: row.Name,
                    ConceptType: row.ConceptType ?? '',
                };
                vectorRecords.push({ id: vectorID, values: vector, metadata });
                erdPayloads.push({ Row: row, DocumentText: documentText, VectorID: vectorID, Vector: vector });
            }

            const upsertRes = await config.VectorDB.CreateRecords(vectorRecords, config.IndexName, config.ProviderConfig);
            if (!upsertRes.success) {
                const msg =
                    `EnsureCanonConceptsIndexedForGraph: vector upsert failed on index '${config.IndexName}' ` +
                    `for GraphID '${graphID}': ${upsertRes.message || 'unknown error'}`;
                LogError(msg);
                throw new Error(msg);
            }

            const writeTimestamp = new Date();
            for (const payload of erdPayloads) {
                await UpsertCanonEntityRecordDocument({
                    EntityID: conceptsDoc.EntityID,
                    EntityDocumentID: conceptsDoc.ID,
                    RecordID: payload.Row.ID,
                    DocumentText: payload.DocumentText,
                    VectorID: payload.VectorID,
                    Vector: payload.Vector,
                    VectorIndexID: config.VectorIndex.ID,
                    EntityRecordUpdatedAt: maxDate(payload.Row.__mj_UpdatedAt, writeTimestamp),
                    ContextUser: contextUser,
                    Provider: provider,
                });
                processed.Add(payload.Row.ID);
                syncedCount++;
            }
        }

        if ((res.Results?.length ?? 0) < SYNC_QUERY_PAGE_SIZE) {
            break;
        }
    }

    cache.set(cacheKey, Date.now());
    if (syncedCount > 0) {
        LogStatus(
            `[CanonVectorSyncService] Synced ${syncedCount} concept(s) for GraphID '${graphID}' into index '${config.IndexName}'.`,
        );
    }
    return { SyncedCount: syncedCount, SkippedFromCache: false };
}

/**
 * Embeds and upserts a single `MJ: Graph Concepts` record into Canon's configured vector index
 * and `MJ: Entity Record Documents`.
 *
 * When Canon embedding is unconfigured (`!CanonEmbeddingConfigResolver.Resolve().Ok`), returns
 * silently as a no-op so saving concepts on unconfigured hosts never fails or incurs spend.
 */
export async function SyncSingleGraphConceptVector(
    concept: SyncableGraphConceptRecord,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
): Promise<SyncSingleGraphConceptResult> {
    const config = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
    if (!IsCanonEmbeddingConfigResolved(config)) {
        return { Synced: false, SkippedUnconfigured: true };
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        const msg =
            `SyncSingleGraphConceptVector failed: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' ` +
            `was not found in 'MJ: Entity Documents'.`;
        LogError(msg);
        throw new Error(msg);
    }

    const conceptTypeName = await resolveConceptTypeName(concept, contextUser, provider);
    const documentText = RenderConceptEmbeddingText({
        Name: concept.Name,
        ConceptType: conceptTypeName,
        Synonyms: parseSynonyms(concept.Synonyms),
        Description: concept.Description,
        Specification: concept.Specification,
    });

    const vector = await EmbedSingleTextForCanon(documentText, config, contextUser, provider, signal);
    const templateContentID = await ResolveActiveTemplateContentID(conceptsDoc.TemplateID, contextUser, provider);
    const compositeKey = CompositeKey.FromID(concept.ID).ToConcatenatedString(); // first-pk-ok: single PK ID
    const vectorID = BuildEntityDocumentVectorID(conceptsDoc.ID, concept.ID, conceptsDoc.VectorIdStrategy);

    const metadata: RecordMetadata = {
        RecordID: compositeKey,
        Entity: 'MJ: Graph Concepts',
        EntityDocumentID: conceptsDoc.ID,
        ...(templateContentID ? { TemplateID: templateContentID } : {}),
        GraphID: NormalizeUUID(concept.GraphID),
        Status: concept.Status,
        Name: concept.Name,
        ConceptType: conceptTypeName,
    };

    const upsertRes = await config.VectorDB.CreateRecords(
        [{ id: vectorID, values: vector, metadata }],
        config.IndexName,
        config.ProviderConfig,
    );
    if (!upsertRes.success) {
        const msg =
            `SyncSingleGraphConceptVector: vector upsert failed for concept '${concept.ID}': ` +
            `${upsertRes.message || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    await UpsertCanonEntityRecordDocument({
        EntityID: conceptsDoc.EntityID,
        EntityDocumentID: conceptsDoc.ID,
        RecordID: concept.ID,
        DocumentText: documentText,
        VectorID: vectorID,
        Vector: vector,
        VectorIndexID: config.VectorIndex.ID,
        EntityRecordUpdatedAt: maxDate(concept.__mj_UpdatedAt, new Date()),
        ContextUser: contextUser,
        Provider: provider,
    });

    InvalidateCanonVectorSyncCache(concept.GraphID);
    return { Synced: true, SkippedUnconfigured: false, VectorID: vectorID };
}

/**
 * Ensures Canon's grounding targets for `groundingMode` (`Entities`, `Alternate Base Views`,
 * `Queries`, plus `Actions` and `AI Skills` in `full-canon` mode) that are missing or stale
 * relative to `MJ: Entity Record Documents` are embedded with Canon's pinned model and upserted
 * into `config.VectorDB` + `MJ: Entity Record Documents`.
 */
export async function EnsureCanonGroundingTargetsIndexed(
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
    options?: EnsureCanonGroundingTargetsOptions,
): Promise<EnsureCanonGroundingTargetsResult> {
    if (groundingMode === 'none') {
        return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: false };
    }

    const cacheKey = groundingSyncCacheKey(groundingMode, config.VectorIndex.ID);
    const cache = getSyncFreshnessCache();
    const now = Date.now();
    const useCache = !options?.Force && !options?.EntityDocumentNames && options?.MaxRecordsPerDocument === undefined;
    if (useCache) {
        const lastSynced = cache.get(cacheKey);
        if (lastSynced !== undefined && now - lastSynced < SYNC_FRESHNESS_TTL_MS) {
            return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: true };
        }
    }

    let groundingDocs = await ResolveCanonGroundingEntityDocuments(groundingMode, contextUser, provider);
    if (options?.EntityDocumentNames && options.EntityDocumentNames.length > 0) {
        const wanted = new Set(options.EntityDocumentNames.map((n) => n.trim().toLowerCase()));
        groundingDocs = groundingDocs.filter((d) => wanted.has(d.Name.trim().toLowerCase()));
    }

    let totalSynced = 0;
    for (const doc of groundingDocs) {
        totalSynced += await syncSingleGroundingDocument(
            doc,
            config,
            contextUser,
            provider,
            signal,
            options?.MaxRecordsPerDocument,
        );
    }

    if (useCache) {
        cache.set(cacheKey, Date.now());
    }
    if (totalSynced > 0) {
        LogStatus(
            `[CanonVectorSyncService] Synced ${totalSynced} grounding target(s) across ${groundingDocs.length} document(s) for mode '${groundingMode}' into index '${config.IndexName}'.`,
        );
    }
    return { SyncedCount: totalSynced, DocumentCount: groundingDocs.length, SkippedFromCache: false };
}

/** Clears cached sync timestamps (for a single `graphID` or the entire cache, e.g. in tests). */
export function InvalidateCanonVectorSyncCache(graphID?: string): void {
    const cache = getSyncFreshnessCache();
    if (!graphID) {
        cache.clear();
        return;
    }
    const prefix = `concept::${NormalizeUUID(graphID)}::`;
    for (const key of [...cache.keys()]) {
        if (key.startsWith(prefix)) {
            cache.delete(key);
        }
    }
}

/**
 * Registers Canon's post-save `MJ: Graph Concepts` vector sync handler into the process-wide
 * global store consumed by `MJGraphConceptEntityServer.Save()`.
 */
export function RegisterCanonGraphConceptVectorSyncHook(): void {
    const g = GetGlobalObjectStore();
    g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] = async (
        concept: MJGraphConceptEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> => {
        await SyncSingleGraphConceptVector(concept, contextUser, provider);
    };
}

// Register immediately at module load so any server process loading @memberjunction/content-pipeline
// keeps edited MJ: Graph Concepts vectors fresh on save without circular package dependencies.
RegisterCanonGraphConceptVectorSyncHook();

// ─── Private Helpers ──────────────────────────────────────────────────────────

async function syncSingleGroundingDocument(
    doc: ResolvedCanonEntityDocument,
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
    maxRecords?: number,
): Promise<number> {
    const spec = GROUNDING_ENTITY_SPECS[doc.EntityName];
    if (!spec) {
        return 0;
    }

    const templateContentID = await ResolveActiveTemplateContentID(doc.TemplateID, contextUser, provider);
    const diffFilter = buildMissingOrStaleEntityFilter(
        doc.EntityName,
        spec.BaseFilter,
        doc.ID,
        config.VectorIndex.ID,
        provider,
    );
    const rv = RunView.FromMetadataProvider(provider);
    const processed = new UUIDSet();
    let synced = 0;

    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
        const remaining = maxRecords !== undefined ? maxRecords - synced : SYNC_QUERY_PAGE_SIZE;
        if (remaining <= 0) {
            break;
        }
        const pageSize = Math.min(SYNC_QUERY_PAGE_SIZE, remaining);

        const res = await rv.RunView<AnyGroundingRow>(
            {
                EntityName: doc.EntityName,
                Fields: spec.Fields,
                ExtraFilter: diffFilter,
                OrderBy: 'ID ASC',
                MaxRows: pageSize,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg =
                `EnsureCanonGroundingTargetsIndexed: failed reading stale '${doc.EntityName}' rows ` +
                `for '${doc.Name}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }

        const batchRows = (res.Results ?? []).filter((r) => !processed.Has(r.ID));
        if (batchRows.length === 0) {
            break;
        }

        for (let i = 0; i < batchRows.length; i += EMBED_BATCH_SIZE) {
            const chunk = batchRows.slice(i, i + EMBED_BATCH_SIZE);
            const texts = chunk.map((row) => spec.RenderText(row));
            const vectors = await EmbedTextsForCanon(
                texts,
                config,
                contextUser,
                provider,
                signal,
                `Canon grounding sync (${doc.EntityName})`,
            );

            const vectorRecords: VectorRecord[] = [];
            const erdPayloads: Array<{
                Row: AnyGroundingRow;
                DocumentText: string;
                VectorID: string;
                Vector: number[];
            }> = [];

            for (let j = 0; j < chunk.length; j++) {
                const row = chunk[j];
                const vector = vectors[j];
                const documentText = texts[j];
                const compositeKey = CompositeKey.FromID(row.ID).ToConcatenatedString(); // first-pk-ok: single PK ID
                const vectorID = BuildEntityDocumentVectorID(doc.ID, row.ID, doc.VectorIdStrategy);
                const metadata: RecordMetadata = {
                    RecordID: compositeKey,
                    Entity: doc.EntityName,
                    EntityDocumentID: doc.ID,
                    ...(templateContentID ? { TemplateID: templateContentID } : {}),
                };
                vectorRecords.push({ id: vectorID, values: vector, metadata });
                erdPayloads.push({ Row: row, DocumentText: documentText, VectorID: vectorID, Vector: vector });
            }

            const upsertRes = await config.VectorDB.CreateRecords(vectorRecords, config.IndexName, config.ProviderConfig);
            if (!upsertRes.success) {
                const msg =
                    `EnsureCanonGroundingTargetsIndexed: vector upsert failed on index '${config.IndexName}' ` +
                    `for '${doc.Name}': ${upsertRes.message || 'unknown error'}`;
                LogError(msg);
                throw new Error(msg);
            }

            const writeTimestamp = new Date();
            for (const payload of erdPayloads) {
                await UpsertCanonEntityRecordDocument({
                    EntityID: doc.EntityID,
                    EntityDocumentID: doc.ID,
                    RecordID: payload.Row.ID,
                    DocumentText: payload.DocumentText,
                    VectorID: payload.VectorID,
                    Vector: payload.Vector,
                    VectorIndexID: config.VectorIndex.ID,
                    EntityRecordUpdatedAt: maxDate(payload.Row.__mj_UpdatedAt, writeTimestamp),
                    ContextUser: contextUser,
                    Provider: provider,
                });
                processed.Add(payload.Row.ID);
                synced++;
            }
        }

        if ((res.Results?.length ?? 0) < pageSize) {
            break;
        }
    }

    return synced;
}

function isPostgresProvider(provider: IMetadataProvider): boolean {
    return (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
}

function buildMissingOrStaleConceptFilter(
    graphID: string,
    entityDocumentID: string,
    vectorIndexID: string,
    provider: IMetadataProvider,
): string {
    return buildMissingOrStaleEntityFilter(
        'MJ: Graph Concepts',
        WhereEqual({ GraphID: graphID }),
        entityDocumentID,
        vectorIndexID,
        provider,
    );
}

/**
 * Builds a cross-database (SQL Server + PostgreSQL) `ExtraFilter` matching rows in `entityName`
 * whose `ID` has no `MJ: Entity Record Documents` row for `(entityDocumentID, vectorIndexID)`
 * OR whose `__mj_UpdatedAt > erd.__mj_UpdatedAt` (same database clock & precision on both sides).
 */
function buildMissingOrStaleEntityFilter(
    entityName: string,
    baseFilter: string,
    entityDocumentID: string,
    vectorIndexID: string,
    provider: IMetadataProvider,
): string {
    const erdEntity = provider.EntityByName?.('MJ: Entity Record Documents');
    const targetEntity = provider.EntityByName?.(entityName);
    const erdSchema = erdEntity?.SchemaName || '__mj';
    const erdView = erdEntity?.BaseView || 'vwEntityRecordDocuments';
    const outerView = targetEntity?.BaseView || fallbackBaseViewForEntity(entityName);
    const safeDocID = EscapeSQLString(entityDocumentID);
    const safeIndexID = EscapeSQLString(vectorIndexID);

    if (isPostgresProvider(provider)) {
        const outerIDText = `LOWER(CAST("${outerView}"."ID" AS TEXT))`;
        const notFresh =
            `NOT EXISTS (` +
            `SELECT 1 FROM "${erdSchema}"."${erdView}" erd ` +
            `WHERE erd."EntityDocumentID" = '${safeDocID}' ` +
            `AND erd."VectorIndexID" = '${safeIndexID}' ` +
            `AND LOWER(erd."RecordID") IN (${outerIDText}, 'id|' || ${outerIDText}) ` +
            `AND erd."__mj_UpdatedAt" >= "${outerView}"."__mj_UpdatedAt"` +
            `)`;
        return `(${baseFilter}) AND (${notFresh})`;
    }

    const outerIDText = `LOWER(CAST([${outerView}].[ID] AS NVARCHAR(100)))`;
    const notFresh =
        `NOT EXISTS (` +
        `SELECT 1 FROM [${erdSchema}].[${erdView}] erd ` +
        `WHERE erd.[EntityDocumentID] = '${safeDocID}' ` +
        `AND erd.[VectorIndexID] = '${safeIndexID}' ` +
        `AND LOWER(erd.[RecordID]) IN (${outerIDText}, 'id|' + ${outerIDText}) ` +
        `AND erd.[__mj_UpdatedAt] >= [${outerView}].[__mj_UpdatedAt]` +
        `)`;
    return `(${baseFilter}) AND (${notFresh})`;
}

function fallbackBaseViewForEntity(entityName: string): string {
    switch (entityName) {
        case 'MJ: Graph Concepts':
            return 'vwGraphConcepts';
        case 'MJ: Entities':
            return 'vwEntities';
        case 'MJ: Entity Alternate Base Views':
            return 'vwEntityAlternateBaseViews';
        case 'MJ: Queries':
            return 'vwQueries';
        case 'MJ: Actions':
            return 'vwActions';
        case 'MJ: AI Skills':
            return 'vwAISkills';
        default:
            return 'vwEntities';
    }
}

async function resolveConceptTypeName(
    concept: SyncableGraphConceptRecord,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    if (concept.ConceptType && concept.ConceptType.trim().length > 0) {
        return concept.ConceptType.trim();
    }
    if (concept.ConceptTypeID) {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphConceptTypeEntity, 'Name'>>(
            {
                EntityName: 'MJ: Graph Concept Types',
                Fields: ['Name'],
                ExtraFilter: WhereEqual({ ID: concept.ConceptTypeID }),
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (res.Success && res.Results?.[0]?.Name) {
            return res.Results[0].Name;
        }
    }
    return 'Term';
}

function parseSynonyms(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<string[]>(raw);
    if (Array.isArray(parsed)) {
        return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
    }
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

function maxDate(recordUpdatedAt: Date | string | null | undefined, fallback: Date): Date {
    if (!recordUpdatedAt) {
        return fallback;
    }
    const ms = recordUpdatedAt instanceof Date ? recordUpdatedAt.getTime() : Date.parse(String(recordUpdatedAt));
    if (Number.isNaN(ms)) {
        return fallback;
    }
    return ms > fallback.getTime() ? new Date(ms) : fallback;
}

function conceptSyncCacheKey(graphID: string, vectorIndexID: string): string {
    return `concept::${NormalizeUUID(graphID)}::${NormalizeUUID(vectorIndexID)}`;
}

function groundingSyncCacheKey(groundingMode: string, vectorIndexID: string): string {
    return `grounding::${groundingMode}::${NormalizeUUID(vectorIndexID)}`;
}

function getSyncFreshnessCache(): Map<string, number> {
    const g = GetGlobalObjectStore();
    if (!(g[SYNC_CACHE_GLOBAL_KEY] instanceof Map)) {
        g[SYNC_CACHE_GLOBAL_KEY] = new Map<string, number>();
    }
    return g[SYNC_CACHE_GLOBAL_KEY] as Map<string, number>;
}
