/**
 * @fileoverview On-demand and post-save vector synchronization for Canon `MJ: Graph Concepts` and
 * Canon Grounding Entity Documents into Canon's configured writable vector index (findings 121, 122,
 * 142, 147, 159).
 *
 * Uses cross-database `NOT EXISTS` freshness filters against `MJ: Entity Record Documents` so
 * steady-state runs return 0 rows (zero whole-graph / full-catalog loads). All template rendering
 * delegates strictly to MJ's `TemplateEngineServer` (zero regex parsers or hardcoded fallbacks).
 *
 * @module @memberjunction/content-pipeline
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { CompositeKey, IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJActionEntity,
    MJAISkillEntity,
    MJEntityAlternateBaseViewEntity,
    MJEntityEntity,
    MJEntityRecordDocumentEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJQueryEntity,
} from '@memberjunction/core-entities';
import type { RecordMetadata, VectorRecord } from '@memberjunction/ai-vectordb';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, UUIDSet } from '@memberjunction/global';
import type { ResolvedGraphOverlayConfig } from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
import type { GraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';
import {
    CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
    CanonEmbeddingConfigResolver,
    IsCanonEmbeddingConfigResolved,
    type CanonEmbeddingConfigResolved,
} from './CanonEmbeddingConfig.js';
import {
    BuildConceptTemplateData,
    BuildEntityDocumentVectorID,
    EmbedSingleTextForCanon,
    EmbedTextsForCanon,
    RenderCanonTemplateText,
    ResolveCanonConceptsEntityDocument,
    ResolveCanonGroundingEntityDocuments,
    ResolveCanonTemplateForEntityDocument,
    UpsertCanonEntityRecordDocument,
    type CanonEmbeddingSpend,
    type ResolvedCanonEntityDocument,
} from './CanonVectorStore.js';

/** Global store key shared with `MJGraphConceptEntityServer` for post-save concept vector sync. */
export const GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_HOOK__';

/** Global store key shared with `MJGraphConceptEntityServer` for post-delete / deprecation vector cleanup. */
export const GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_DELETE_HOOK__';

/** Global store key shared with `MJGraphConceptEntityServer` for suppressing post-save hook during pipeline saves. */
export const GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_ALS__';

const SYNC_CACHE_GLOBAL_KEY = '___CANON_VECTOR_SYNC_TTL_CACHE__';
const CONCEPT_EMBED_FAILURE_COOLDOWN_KEY = '___CANON_CONCEPT_EMBED_FAILURE_COOLDOWN__';
const POST_SAVE_SPEND_REPORTER_KEY = '___CANON_POST_SAVE_EMBED_SPEND_REPORTER__';

/** In-process TTL so multi-item batches avoid redundant freshness probes while still staying fresh. */
const SYNC_FRESHNESS_TTL_MS = 30_000; // 30s collapses back-to-back batch items; post-save hook invalidates immediately on edit

/** Cooldown preventing an unembeddable concept from being retried & paid for every 30s until edited (Finding 121). */
export const CONCEPT_EMBED_FAILURE_COOLDOWN_MS = 15 * 60_000; // 15m retry backoff per (ConceptID, UpdatedAtMs)

/** Durable `VectorID` prefix stored in `MJ: Entity Record Documents` when a concept fails embedding (Finding 121). */
export const EMBED_FAILED_VECTOR_ID_PREFIX = 'embed-failed:';

/** Maximum character length of `MJ: Entity Record Documents.VectorID` (`nvarchar(50)`). */
const MAX_ERD_VECTOR_ID_LENGTH = 50; // Matches MJ: Entity Record Documents.VectorID column width (13 + 36 UUID = 49)

/** Maximum entries retained in the process-wide concept embed failure cooldown map. */
const MAX_CONCEPT_EMBED_FAILURE_ENTRIES = 1_000; // Bounds memory on long-lived server processes

/** Bounded page size for missing/stale DB queries (never uses `IgnoreMaxRows: true`). */
const SYNC_QUERY_PAGE_SIZE = 100; // Keeps each SQL page small while converging quickly on large graphs/catalogs

/** Texts embedded per `AIEmbeddingRunner` batch request. */
const EMBED_BATCH_SIZE = 32; // Stays comfortably inside provider batch request size limits across embedding vendors

/** Safety ceiling on pagination iterations per sync invocation to prevent infinite loops on clock anomalies. */
const MAX_SYNC_PAGES = 200; // Caps one sync call at 20,000 rows even if a misconfigured clock never clears the diff predicate

function getConceptVectorSyncSuppressALS(): AsyncLocalStorage<boolean> {
    const g = GetGlobalObjectStore();
    if (!(g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] instanceof AsyncLocalStorage)) {
        g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] = new AsyncLocalStorage<boolean>();
    }
    return g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] as AsyncLocalStorage<boolean>;
}

/** Runs `work` with `MJGraphConceptEntityServer`'s post-save vector sync hook suppressed on this async context (finding 142). */
export function RunWithSuppressedConceptVectorSync<T>(work: () => Promise<T>): Promise<T> {
    return getConceptVectorSyncSuppressALS().run(true, work);
}

/** True when the current async context is suppressing the post-save concept vector sync hook. */
export function IsConceptVectorSyncSuppressed(): boolean {
    return getConceptVectorSyncSuppressALS().getStore() === true;
}

/** Callback notified with embedding spend whenever the post-save concept hook syncs a concept (Finding 142). */
export type PostSaveConceptVectorSyncSpendReporter = (
    concept: Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name'>,
    result: SyncSingleGraphConceptResult,
) => void;

/** Registers (or clears with `null`) an observer notified of post-save concept vector sync spend. */
export function RegisterPostSaveConceptVectorSyncSpendReporter(reporter: PostSaveConceptVectorSyncSpendReporter | null): void {
    const g = GetGlobalObjectStore();
    if (reporter === null) delete g[POST_SAVE_SPEND_REPORTER_KEY];
    else g[POST_SAVE_SPEND_REPORTER_KEY] = reporter;
}

/** Shared pre-batch budget controls accepted by Canon vector sync entrypoints (Finding 142). */
export interface CanonSyncBudgetOptions {
    /** Optional per-run cost tracker checked BEFORE every embedding batch and updated after every batch. */
    readonly CostTracker?: GraphExtractionCostTracker;
    /** Spend key used with `CostTracker` (defaults to `graphID` or `'canon-grounding-sync'`). */
    readonly SpendKey?: string;
    /** Optional USD spend ceiling checked BEFORE every `EMBED_BATCH_SIZE` batch so large backfills stop cleanly. */
    readonly MaxCostPerRunUSD?: number;
}

/** Options for {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedOptions extends CanonSyncBudgetOptions {
    readonly Force?: boolean;
    readonly MaxPages?: number;
    /** Optional failure cooldown override in ms (defaults to {@link CONCEPT_EMBED_FAILURE_COOLDOWN_MS}). */
    readonly FailureCooldownMs?: number;
}

/** Result of {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedResult {
    readonly SyncedCount: number;
    readonly SkippedFromCache: boolean;
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
    readonly FailedCount: number;
    readonly HitPageCap: boolean;
    readonly StoppedAtCostCap: boolean;
}

/** Result of {@link SyncSingleGraphConceptVector}. */
export interface SyncSingleGraphConceptResult {
    readonly Synced: boolean;
    readonly SkippedUnconfigured: boolean;
    readonly VectorID?: string;
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
}

/** Result of {@link DeleteCanonConceptVector}. */
export interface DeleteCanonConceptVectorResult {
    readonly DeletedVector: boolean;
    readonly DeletedERDCount: number;
    readonly SkippedUnconfigured: boolean;
}

/** Options for {@link EnsureCanonGroundingTargetsIndexed}. */
export interface EnsureCanonGroundingTargetsOptions extends CanonSyncBudgetOptions {
    readonly Force?: boolean;
    readonly EntityDocumentNames?: readonly string[];
    readonly MaxRecordsPerDocument?: number;
    readonly MaxPages?: number;
}

/** Result of {@link EnsureCanonGroundingTargetsIndexed}. */
export interface EnsureCanonGroundingTargetsResult {
    readonly SyncedCount: number;
    readonly DocumentCount: number;
    readonly SkippedFromCache: boolean;
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
    readonly HitPageCap: boolean;
    readonly StoppedAtCostCap: boolean;
}

/** Minimal concept shape accepted by {@link SyncSingleGraphConceptVector}. */
export type SyncableGraphConceptRecord = Pick<
    MJGraphConceptEntity,
    'ID' | 'GraphID' | 'Name' | 'ConceptType' | 'ConceptTypeID' | 'Synonyms' | 'Description' | 'Specification' | 'Status' | '__mj_UpdatedAt'
>;

type ConceptSyncRow = SyncableGraphConceptRecord;
type GroundingEntityRow = Pick<MJEntityEntity, 'ID' | 'SchemaName' | 'Name' | 'Description' | '__mj_UpdatedAt'>;
type GroundingAbvRow = Pick<MJEntityAlternateBaseViewEntity, 'ID' | 'Entity' | 'DisplayName' | 'Name' | 'SchemaName' | 'ViewName' | 'Description' | '__mj_UpdatedAt'>;
type GroundingQueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'Category' | 'UserQuestion' | 'Description' | '__mj_UpdatedAt'>;
type GroundingActionRow = Pick<MJActionEntity, 'ID' | 'Name' | 'Category' | 'Description' | '__mj_UpdatedAt'>;
type GroundingSkillRow = Pick<MJAISkillEntity, 'ID' | 'Name' | 'Category' | 'Description' | '__mj_UpdatedAt'>;
type AnyGroundingRow = GroundingEntityRow | GroundingAbvRow | GroundingQueryRow | GroundingActionRow | GroundingSkillRow;

interface GroundingEntitySpec {
    readonly Fields: string[];
    readonly BaseFilter: string;
}

const GROUNDING_ENTITY_SPECS: Readonly<Record<string, GroundingEntitySpec>> = {
    'MJ: Entities': { Fields: ['ID', 'SchemaName', 'Name', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }) },
    'MJ: Entity Alternate Base Views': { Fields: ['ID', 'Entity', 'DisplayName', 'Name', 'SchemaName', 'ViewName', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }) },
    'MJ: Queries': { Fields: ['ID', 'Name', 'Category', 'UserQuestion', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Approved' }) },
    'MJ: Actions': { Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }) },
    'MJ: AI Skills': { Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }) },
};

const CONCEPT_SYNC_FIELDS = ['ID', 'GraphID', 'Name', 'ConceptType', 'ConceptTypeID', 'Synonyms', 'Description', 'Specification', 'Status', '__mj_UpdatedAt'];

/**
 * Ensures every non-`Deprecated` `MJ: Graph Concepts` row in `graphID` missing or stale relative to
 * `MJ: Entity Record Documents` is rendered via `TemplateEngineServer`, embedded with Canon's pinned
 * model, and upserted into `config.VectorDB` + `MJ: Entity Record Documents` (`DocumentText = null`).
 * Enforces `MaxCostPerRunUSD` / `CostTracker` BEFORE every `EMBED_BATCH_SIZE` batch (Finding 142)
 * and skips concepts in per-`(ConceptID, UpdatedAtMs)` failure cooldown (Finding 121).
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
    if (!options?.Force) {
        const lastSynced = cache.get(cacheKey);
        if (lastSynced !== undefined && Date.now() - lastSynced < SYNC_FRESHNESS_TTL_MS) {
            return { SyncedCount: 0, SkippedFromCache: true, CostUSD: 0, CostUnknown: false, FailedCount: 0, HitPageCap: false, StoppedAtCostCap: false };
        }
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        const msg = `EnsureCanonConceptsIndexedForGraph failed: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' was not found in 'MJ: Entity Documents'.`;
        LogError(msg);
        throw new Error(msg);
    }

    const resolvedTemplate = await ResolveCanonTemplateForEntityDocument(conceptsDoc, contextUser, provider);
    const baseDiffFilter = buildMissingOrStaleConceptFilter(graphID, conceptsDoc.ID, config.VectorIndex.ID, provider);
    const rv = RunView.FromMetadataProvider(provider);
    const processed = new UUIDSet();
    const excludedIDs = new UUIDSet();
    const maxPages = Math.max(1, options?.MaxPages ?? MAX_SYNC_PAGES);
    const failureCooldownMs = Math.max(0, options?.FailureCooldownMs ?? CONCEPT_EMBED_FAILURE_COOLDOWN_MS);
    const costTracker = options?.CostTracker;
    const spendKey = options?.SpendKey ?? graphID;
    const maxCostUSD = options?.MaxCostPerRunUSD;

    let syncedCount = 0;
    let failedCount = 0;
    let totalCostUSD = 0;
    let costUnknown = false;
    let hitPageCap = false;
    let stoppedAtCostCap = false;

    for (let page = 0; page < maxPages; page++) {
        const pageFilter = excludedIDs.Size > 0 ? `${baseDiffFilter} AND NOT (${WhereAnyOf('ID', [...excludedIDs])})` : baseDiffFilter;
        const res = await rv.RunView<ConceptSyncRow>(
            { EntityName: 'MJ: Graph Concepts', Fields: CONCEPT_SYNC_FIELDS, ExtraFilter: pageFilter, OrderBy: 'ID ASC', MaxRows: SYNC_QUERY_PAGE_SIZE, ResultType: 'simple', BypassCache: true },
            contextUser,
        );
        if (!res.Success) {
            const msg = `EnsureCanonConceptsIndexedForGraph: failed reading stale concepts for GraphID '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }

        const rawCount = res.Results?.length ?? 0;
        const pageRows = (res.Results ?? []).filter((r) => !processed.Has(r.ID));
        if (pageRows.length === 0) break;

        // Finding 121: skip concepts still inside per-(ConceptID, UpdatedAtMs) failure cooldown without paying to re-embed.
        const checkNow = Date.now();
        const eligibleRows: ConceptSyncRow[] = [];
        for (const row of pageRows) {
            if (isConceptInEmbedFailureCooldown(row.ID, row.__mj_UpdatedAt, checkNow)) {
                processed.Add(row.ID);
                excludedIDs.Add(row.ID);
            } else {
                eligibleRows.push(row);
            }
        }

        for (let i = 0; i < eligibleRows.length; i += EMBED_BATCH_SIZE) {
            const budget = checkSyncBudget(costTracker, spendKey, totalCostUSD, costUnknown, maxCostUSD);
            if (budget.Exhausted) {
                stoppedAtCostCap = true;
                if (budget.CostUnknown) costUnknown = true;
                LogError(`EnsureCanonConceptsIndexedForGraph: stopping concept backfill for GraphID '${graphID}' before batch at offset ${i} (${budget.Reason}); leaving freshness cache unset.`);
                break;
            }

            const chunk = eligibleRows.slice(i, i + EMBED_BATCH_SIZE);
            const texts = await Promise.all(chunk.map((row) => RenderCanonTemplateText(resolvedTemplate, BuildConceptTemplateData(row), contextUser)));
            const embeddedItems: Array<{ Row: ConceptSyncRow; Vector: number[] }> = [];

            try {
                const batchRes = await EmbedTextsForCanon(texts, config, contextUser, provider, signal, 'Canon graph concepts vector sync');
                totalCostUSD += batchRes.CostUSD;
                if (batchRes.CostUnknown) costUnknown = true;
                recordSyncBatchSpend(batchRes, costTracker, spendKey);
                for (let j = 0; j < chunk.length; j++) {
                    clearConceptEmbedFailureCooldown(chunk[j].ID);
                    embeddedItems.push({ Row: chunk[j], Vector: batchRes.Vectors[j] });
                }
            } catch (batchErr) {
                LogError(`EnsureCanonConceptsIndexedForGraph: batch embed of ${chunk.length} concept(s) failed for GraphID '${graphID}' (${batchErr instanceof Error ? batchErr.message : String(batchErr)}); falling back to per-concept embedding.`);
                for (let j = 0; j < chunk.length; j++) {
                    const innerBudget = checkSyncBudget(costTracker, spendKey, totalCostUSD, costUnknown, maxCostUSD);
                    if (innerBudget.Exhausted) {
                        stoppedAtCostCap = true;
                        if (innerBudget.CostUnknown) costUnknown = true;
                        break;
                    }
                    const row = chunk[j];
                    try {
                        const singleRes = await EmbedSingleTextForCanon(texts[j], config, contextUser, provider, signal);
                        totalCostUSD += singleRes.CostUSD;
                        if (singleRes.CostUnknown) costUnknown = true;
                        recordSyncBatchSpend(singleRes, costTracker, spendKey);
                        clearConceptEmbedFailureCooldown(row.ID);
                        embeddedItems.push({ Row: row, Vector: singleRes.Vector });
                    } catch (singleErr) {
                        failedCount++;
                        processed.Add(row.ID);
                        excludedIDs.Add(row.ID);
                        recordConceptEmbedFailure(row.ID, row.__mj_UpdatedAt, Date.now(), failureCooldownMs);
                        // Finding 121: persist a durable row-side failure marker in MJ: Entity Record Documents
                        // (VectorJSON = null, DocumentText = null, EntityRecordUpdatedAt = row.__mj_UpdatedAt)
                        // so subsequent runs across process restarts skip this concept until the row is edited.
                        try {
                            await UpsertCanonEntityRecordDocument({
                                EntityID: conceptsDoc.EntityID,
                                EntityDocumentID: conceptsDoc.ID,
                                RecordID: row.ID,
                                DocumentText: null,
                                VectorID: buildEmbedFailedVectorID(row.ID),
                                Vector: null,
                                VectorIndexID: config.VectorIndex.ID,
                                EntityRecordUpdatedAt: toDateOrNow(row.__mj_UpdatedAt),
                                ContextUser: contextUser,
                                Provider: provider,
                            });
                        } catch (markerErr) {
                            LogError(
                                `EnsureCanonConceptsIndexedForGraph: failed persisting durable embed-failure marker for concept '${row.ID}': ` +
                                    `${markerErr instanceof Error ? markerErr.message : String(markerErr)}`,
                            );
                        }
                        LogError(`EnsureCanonConceptsIndexedForGraph: skipping unembeddable concept '${row.ID}' ('${row.Name}') in GraphID '${graphID}' until edited: ${singleErr instanceof Error ? singleErr.message : String(singleErr)}`);
                    }
                }
            }

            if (embeddedItems.length > 0) {
                // Finding 147 privacy: UI role has unrestricted Read on MJ: Entity Record Documents -> store DocumentText = null for concepts.
                await upsertSyncedVectorBatch({
                    Doc: conceptsDoc,
                    Config: config,
                    ContextUser: contextUser,
                    Provider: provider,
                    Label: `EnsureCanonConceptsIndexedForGraph (GraphID '${graphID}')`,
                    Items: embeddedItems.map(({ Row: row, Vector: vector }) => ({
                        RecordID: row.ID,
                        UpdatedAt: row.__mj_UpdatedAt,
                        DocumentText: null,
                        Vector: vector,
                        Metadata: {
                            RecordID: CompositeKey.FromID(row.ID).ToConcatenatedString(), // first-pk-ok: single PK ID
                            Entity: 'MJ: Graph Concepts',
                            EntityDocumentID: conceptsDoc.ID,
                            TemplateID: resolvedTemplate.TemplateContentID,
                            GraphID: NormalizeUUID(graphID),
                            Status: row.Status,
                            Name: row.Name,
                            ConceptType: row.ConceptType ?? '',
                        },
                    })),
                });
                for (const item of embeddedItems) {
                    processed.Add(item.Row.ID);
                    syncedCount++;
                }
            }
            if (stoppedAtCostCap) break;
        }

        if (stoppedAtCostCap || rawCount < SYNC_QUERY_PAGE_SIZE) break;
        if (page === maxPages - 1) {
            hitPageCap = true;
            LogError(`EnsureCanonConceptsIndexedForGraph: reached page ceiling (${maxPages} pages / ${syncedCount} synced) for GraphID '${graphID}' with more stale concepts remaining; leaving freshness cache unset so the next run continues.`);
        }
    }

    if (!hitPageCap && !stoppedAtCostCap) cache.set(cacheKey, Date.now());
    if (syncedCount > 0) LogStatus(`[CanonVectorSyncService] Synced ${syncedCount} concept(s) for GraphID '${graphID}' into index '${config.IndexName}'.`);
    return { SyncedCount: syncedCount, SkippedFromCache: false, CostUSD: Number(totalCostUSD.toFixed(6)), CostUnknown: costUnknown, FailedCount: failedCount, HitPageCap: hitPageCap, StoppedAtCostCap: stoppedAtCostCap };
}

/** Renders (via `TemplateEngineServer`), embeds, and upserts one `MJ: Graph Concepts` row (`DocumentText = null`). */
export async function SyncSingleGraphConceptVector(
    concept: SyncableGraphConceptRecord,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
): Promise<SyncSingleGraphConceptResult> {
    const config = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
    if (!IsCanonEmbeddingConfigResolved(config)) {
        LogError(`[CanonVectorSyncService] Skipping concept vector sync for '${concept.ID}' (GraphID '${concept.GraphID}'): Canon embedding configuration failed to resolve (${config.Code}): ${config.AdminDetail}`);
        return { Synced: false, SkippedUnconfigured: true, CostUSD: 0, CostUnknown: false };
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        const msg = `SyncSingleGraphConceptVector failed: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' was not found in 'MJ: Entity Documents'.`;
        LogError(msg);
        throw new Error(msg);
    }

    const resolvedTemplate = await ResolveCanonTemplateForEntityDocument(conceptsDoc, contextUser, provider);
    const conceptTypeName = await resolveConceptTypeName(concept, contextUser, provider);
    const documentText = await RenderCanonTemplateText(resolvedTemplate, BuildConceptTemplateData({ ...concept, ConceptType: conceptTypeName }), contextUser);
    const embedded = await EmbedSingleTextForCanon(documentText, config, contextUser, provider, signal);
    const vectorID = BuildEntityDocumentVectorID(conceptsDoc.ID, concept.ID, conceptsDoc.VectorIdStrategy);

    await upsertSyncedVectorBatch({
        Doc: conceptsDoc,
        Config: config,
        ContextUser: contextUser,
        Provider: provider,
        Label: `SyncSingleGraphConceptVector ('${concept.ID}')`,
        Items: [{
            RecordID: concept.ID,
            UpdatedAt: concept.__mj_UpdatedAt,
            DocumentText: null,
            Vector: embedded.Vector,
            Metadata: {
                RecordID: CompositeKey.FromID(concept.ID).ToConcatenatedString(), // first-pk-ok: single PK ID
                Entity: 'MJ: Graph Concepts',
                EntityDocumentID: conceptsDoc.ID,
                TemplateID: resolvedTemplate.TemplateContentID,
                GraphID: NormalizeUUID(concept.GraphID),
                Status: concept.Status,
                Name: concept.Name,
                ConceptType: conceptTypeName,
            },
        }],
    });

    clearConceptEmbedFailureCooldown(concept.ID);
    InvalidateCanonVectorSyncCache(concept.GraphID);
    return { Synced: true, SkippedUnconfigured: false, VectorID: vectorID, CostUSD: embedded.CostUSD, CostUnknown: embedded.CostUnknown };
}

/** Deletes a concept's vector from Canon's vector index AND its matching `MJ: Entity Record Documents` row(s) (Finding 121). */
export async function DeleteCanonConceptVector(
    conceptID: string,
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    resolvedConfig?: CanonEmbeddingConfigResolved,
): Promise<DeleteCanonConceptVectorResult> {
    const config = resolvedConfig ?? (await CanonEmbeddingConfigResolver.Resolve(contextUser, provider));
    if (!IsCanonEmbeddingConfigResolved(config)) {
        LogError(`[CanonVectorSyncService] Skipping concept vector delete for '${conceptID}' (GraphID '${graphID}'): Canon embedding configuration failed to resolve (${config.Code}): ${config.AdminDetail}`);
        return { DeletedVector: false, DeletedERDCount: 0, SkippedUnconfigured: true };
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        LogError(`DeleteCanonConceptVector: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' was not found.`);
        return { DeletedVector: false, DeletedERDCount: 0, SkippedUnconfigured: true };
    }

    const vectorID = BuildEntityDocumentVectorID(conceptsDoc.ID, conceptID, conceptsDoc.VectorIdStrategy);
    const delRes = await config.VectorDB.DeleteRecords([{ id: vectorID, values: [] }], config.IndexName, config.ProviderConfig);
    if (!delRes.success) {
        const msg = `DeleteCanonConceptVector: vector delete failed for concept '${conceptID}' on index '${config.IndexName}': ${delRes.message || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    const compositeKey = CompositeKey.FromID(conceptID).ToConcatenatedString(); // first-pk-ok: single PK ID
    const erdRes = await RunView.FromMetadataProvider(provider).RunView<MJEntityRecordDocumentEntity>(
        {
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: `${WhereEqual({ EntityDocumentID: conceptsDoc.ID, VectorIndexID: config.VectorIndex.ID })} AND (${WhereAnyOf('RecordID', [conceptID, compositeKey])})`,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!erdRes.Success) {
        const msg = `DeleteCanonConceptVector: failed looking up ERD rows for concept '${conceptID}': ${erdRes.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }

    let deletedERDCount = 0;
    for (const erd of erdRes.Results ?? []) {
        if (!(await erd.Delete())) {
            const msg = `DeleteCanonConceptVector: failed deleting ERD row '${erd.ID}' for concept '${conceptID}': ${erd.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
        deletedERDCount++;
    }

    clearConceptEmbedFailureCooldown(conceptID);
    InvalidateCanonVectorSyncCache(graphID);
    return { DeletedVector: true, DeletedERDCount: deletedERDCount, SkippedUnconfigured: false };
}

/**
 * Ensures Canon's grounding targets for `groundingMode` missing or stale relative to
 * `MJ: Entity Record Documents` are rendered via `TemplateEngineServer`, embedded, and upserted.
 * Enforces `MaxCostPerRunUSD` / `CostTracker` BEFORE every `EMBED_BATCH_SIZE` batch (Finding 142).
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
        return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: false, CostUSD: 0, CostUnknown: false, HitPageCap: false, StoppedAtCostCap: false };
    }

    const cacheKey = groundingSyncCacheKey(groundingMode, config.VectorIndex.ID);
    const cache = getSyncFreshnessCache();
    const useCache = !options?.Force && !options?.EntityDocumentNames && options?.MaxRecordsPerDocument === undefined;
    if (useCache) {
        const lastSynced = cache.get(cacheKey);
        if (lastSynced !== undefined && Date.now() - lastSynced < SYNC_FRESHNESS_TTL_MS) {
            return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: true, CostUSD: 0, CostUnknown: false, HitPageCap: false, StoppedAtCostCap: false };
        }
    }

    let groundingDocs = await ResolveCanonGroundingEntityDocuments(groundingMode, contextUser, provider);
    if (options?.EntityDocumentNames && options.EntityDocumentNames.length > 0) {
        const wanted = new Set(options.EntityDocumentNames.map((n) => n.trim().toLowerCase()));
        groundingDocs = groundingDocs.filter((d) => wanted.has(d.Name.trim().toLowerCase()));
    }

    const maxPages = Math.max(1, options?.MaxPages ?? MAX_SYNC_PAGES);
    const costTracker = options?.CostTracker;
    const spendKey = options?.SpendKey ?? 'canon-grounding-sync';
    const maxCostUSD = options?.MaxCostPerRunUSD;
    let totalSynced = 0;
    let totalCostUSD = 0;
    let costUnknown = false;
    let hitPageCap = false;
    let stoppedAtCostCap = false;

    for (const doc of groundingDocs) {
        const budget = checkSyncBudget(costTracker, spendKey, totalCostUSD, costUnknown, maxCostUSD);
        if (budget.Exhausted) {
            stoppedAtCostCap = true;
            if (budget.CostUnknown) costUnknown = true;
            LogError(`EnsureCanonGroundingTargetsIndexed: stopping before '${doc.Name}' (${budget.Reason}).`);
            break;
        }
        const docRes = await syncSingleGroundingDocument({
            Doc: doc, Config: config, ContextUser: contextUser, Provider: provider, Signal: signal,
            MaxRecords: options?.MaxRecordsPerDocument, MaxPages: maxPages, CostTracker: costTracker,
            SpendKey: spendKey, MaxCostPerRunUSD: maxCostUSD, PriorCostUSD: totalCostUSD, PriorCostUnknown: costUnknown,
        });
        totalSynced += docRes.Synced;
        totalCostUSD += docRes.CostUSD;
        if (docRes.CostUnknown) costUnknown = true;
        if (docRes.HitPageCap) hitPageCap = true;
        if (docRes.StoppedAtCostCap) {
            stoppedAtCostCap = true;
            break;
        }
    }

    if (useCache && !hitPageCap && !stoppedAtCostCap) cache.set(cacheKey, Date.now());
    if (totalSynced > 0) LogStatus(`[CanonVectorSyncService] Synced ${totalSynced} grounding target(s) across ${groundingDocs.length} document(s) for mode '${groundingMode}' into index '${config.IndexName}'.`);
    return { SyncedCount: totalSynced, DocumentCount: groundingDocs.length, SkippedFromCache: false, CostUSD: Number(totalCostUSD.toFixed(6)), CostUnknown: costUnknown, HitPageCap: hitPageCap, StoppedAtCostCap: stoppedAtCostCap };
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
        if (key.startsWith(prefix)) cache.delete(key);
    }
}

/** Clears the per-concept embed failure cooldown map (for a single `conceptID` or all entries, e.g. in tests). */
export function ResetCanonConceptEmbedFailureCooldownForTests(conceptID?: string): void {
    if (!conceptID) getConceptEmbedFailureCooldownMap().clear();
    else clearConceptEmbedFailureCooldown(conceptID);
}

/**
 * Registers Canon's post-save sync AND post-delete/deprecation cleanup handlers into the
 * process-wide global store consumed by `MJGraphConceptEntityServer`.
 * Surfaces post-save embedding spend via structured logs and any registered spend reporter (Finding 142).
 */
export function RegisterCanonGraphConceptVectorSyncHook(): void {
    const g = GetGlobalObjectStore();
    g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] = async (concept: MJGraphConceptEntity, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> => {
        if (IsConceptVectorSyncSuppressed()) return;
        const res = await SyncSingleGraphConceptVector(concept, contextUser, provider);
        if (res.Synced) {
            const costLabel = res.CostUnknown ? 'unknown USD' : `$${res.CostUSD.toFixed(6)} USD`;
            LogStatus(`[CanonVectorSyncService] Post-save vector sync for concept '${concept.ID}' (GraphID '${concept.GraphID}') completed (spend: ${costLabel}).`);
            const reporter = g[POST_SAVE_SPEND_REPORTER_KEY] as PostSaveConceptVectorSyncSpendReporter | undefined;
            if (typeof reporter === 'function') reporter(concept, res);
        }
    };
    g[GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY] = async (conceptID: string, graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<void> => {
        await DeleteCanonConceptVector(conceptID, graphID, contextUser, provider);
    };
}

RegisterCanonGraphConceptVectorSyncHook();

// ─── Private Helpers ──────────────────────────────────────────────────────────

interface SyncSingleGroundingDocParams {
    readonly Doc: ResolvedCanonEntityDocument;
    readonly Config: CanonEmbeddingConfigResolved;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
    readonly MaxRecords?: number;
    readonly MaxPages: number;
    readonly CostTracker?: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly MaxCostPerRunUSD?: number;
    readonly PriorCostUSD: number;
    readonly PriorCostUnknown: boolean;
}

async function syncSingleGroundingDocument(
    params: SyncSingleGroundingDocParams,
): Promise<{ Synced: number; CostUSD: number; CostUnknown: boolean; HitPageCap: boolean; StoppedAtCostCap: boolean }> {
    const { Doc: doc, Config: config, ContextUser: contextUser, Provider: provider, Signal: signal, MaxRecords: maxRecords, MaxPages: maxPages, CostTracker: costTracker, SpendKey: spendKey, MaxCostPerRunUSD: maxCostUSD } = params;
    const spec = GROUNDING_ENTITY_SPECS[doc.EntityName];
    if (!spec) return { Synced: 0, CostUSD: 0, CostUnknown: false, HitPageCap: false, StoppedAtCostCap: false };

    const resolvedTemplate = await ResolveCanonTemplateForEntityDocument(doc, contextUser, provider);
    const diffFilter = buildMissingOrStaleEntityFilter(doc.EntityName, spec.BaseFilter, doc.ID, config.VectorIndex.ID, provider);
    const rv = RunView.FromMetadataProvider(provider);
    const processed = new UUIDSet();
    let synced = 0;
    let docCostUSD = 0;
    let costUnknown = params.PriorCostUnknown;
    let hitPageCap = false;
    let stoppedAtCostCap = false;

    for (let page = 0; page < maxPages; page++) {
        const remaining = maxRecords !== undefined ? maxRecords - synced : SYNC_QUERY_PAGE_SIZE;
        if (remaining <= 0) break;
        const pageSize = Math.min(SYNC_QUERY_PAGE_SIZE, remaining);

        const res = await rv.RunView<AnyGroundingRow>(
            { EntityName: doc.EntityName, Fields: spec.Fields, ExtraFilter: diffFilter, OrderBy: 'ID ASC', MaxRows: pageSize, ResultType: 'simple', BypassCache: true },
            contextUser,
        );
        if (!res.Success) {
            const msg = `EnsureCanonGroundingTargetsIndexed: failed reading stale '${doc.EntityName}' rows for '${doc.Name}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }

        const rawCount = res.Results?.length ?? 0;
        const batchRows = (res.Results ?? []).filter((r) => !processed.Has(r.ID));
        if (batchRows.length === 0) break;

        for (let i = 0; i < batchRows.length; i += EMBED_BATCH_SIZE) {
            const budget = checkSyncBudget(costTracker, spendKey, params.PriorCostUSD + docCostUSD, costUnknown, maxCostUSD);
            if (budget.Exhausted) {
                stoppedAtCostCap = true;
                if (budget.CostUnknown) costUnknown = true;
                LogError(`EnsureCanonGroundingTargetsIndexed: stopping '${doc.Name}' before batch at offset ${i} (${budget.Reason}); leaving freshness cache unset.`);
                break;
            }

            const chunk = batchRows.slice(i, i + EMBED_BATCH_SIZE);
            const texts = await Promise.all(chunk.map((row) => RenderCanonTemplateText(resolvedTemplate, groundingRowToTemplateData(row), contextUser)));
            const batchRes = await EmbedTextsForCanon(texts, config, contextUser, provider, signal, `Canon grounding sync (${doc.EntityName})`);
            docCostUSD += batchRes.CostUSD;
            if (batchRes.CostUnknown) costUnknown = true;
            recordSyncBatchSpend(batchRes, costTracker, spendKey);

            await upsertSyncedVectorBatch({
                Doc: doc,
                Config: config,
                ContextUser: contextUser,
                Provider: provider,
                Label: `EnsureCanonGroundingTargetsIndexed ('${doc.Name}')`,
                Items: chunk.map((row, j) => ({
                    RecordID: row.ID,
                    UpdatedAt: row.__mj_UpdatedAt,
                    DocumentText: texts[j],
                    Vector: batchRes.Vectors[j],
                    Metadata: {
                        RecordID: CompositeKey.FromID(row.ID).ToConcatenatedString(), // first-pk-ok: single PK ID
                        Entity: doc.EntityName,
                        EntityDocumentID: doc.ID,
                        TemplateID: resolvedTemplate.TemplateContentID,
                    },
                })),
            });
            for (const row of chunk) {
                processed.Add(row.ID);
                synced++;
            }
        }

        if (stoppedAtCostCap || rawCount < pageSize) break;
        if (page === maxPages - 1 && (maxRecords === undefined || synced < maxRecords)) {
            hitPageCap = true;
            LogError(`EnsureCanonGroundingTargetsIndexed: reached page ceiling (${maxPages} pages / ${synced} synced) for '${doc.Name}' (${doc.EntityName}) with more stale rows remaining; leaving freshness cache unset.`);
        }
    }

    return { Synced: synced, CostUSD: docCostUSD, CostUnknown: costUnknown, HitPageCap: hitPageCap, StoppedAtCostCap: stoppedAtCostCap };
}

interface UpsertSyncedVectorBatchParams {
    readonly Doc: ResolvedCanonEntityDocument;
    readonly Config: CanonEmbeddingConfigResolved;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Label: string;
    readonly Items: ReadonlyArray<{
        readonly RecordID: string;
        readonly UpdatedAt: Date | string | null | undefined;
        readonly DocumentText: string | null;
        readonly Vector: number[];
        readonly Metadata: RecordMetadata;
    }>;
}

async function upsertSyncedVectorBatch(params: UpsertSyncedVectorBatchParams): Promise<void> {
    const { Doc: doc, Config: config, ContextUser: contextUser, Provider: provider, Label: label, Items: items } = params;
    const vectorRecords: VectorRecord[] = [];
    const prepared = items.map((item) => {
        const vectorID = BuildEntityDocumentVectorID(doc.ID, item.RecordID, doc.VectorIdStrategy);
        vectorRecords.push({ id: vectorID, values: item.Vector, metadata: item.Metadata });
        return { ...item, VectorID: vectorID };
    });

    const upsertRes = await config.VectorDB.CreateRecords(vectorRecords, config.IndexName, config.ProviderConfig);
    if (!upsertRes.success) {
        const msg = `${label}: vector upsert failed on index '${config.IndexName}': ${upsertRes.message || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    const writeTimestamp = new Date();
    for (const p of prepared) {
        await UpsertCanonEntityRecordDocument({
            EntityID: doc.EntityID,
            EntityDocumentID: doc.ID,
            RecordID: p.RecordID,
            DocumentText: p.DocumentText,
            VectorID: p.VectorID,
            Vector: p.Vector,
            VectorIndexID: config.VectorIndex.ID,
            EntityRecordUpdatedAt: toDateOrNow(p.UpdatedAt, writeTimestamp),
            ContextUser: contextUser,
            Provider: provider,
        });
    }
}

function groundingRowToTemplateData(row: AnyGroundingRow): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v;
        else if (v == null) out[k] = null;
    }
    return out;
}

function checkSyncBudget(
    costTracker: GraphExtractionCostTracker | undefined,
    spendKey: string,
    localCostUSD: number,
    localCostUnknown: boolean,
    maxCostUSD: number | undefined,
): { Exhausted: boolean; CostUnknown: boolean; Reason: string } {
    if (localCostUnknown || costTracker?.IsCostUnknown?.(spendKey)) {
        return { Exhausted: true, CostUnknown: true, Reason: 'unknown embedding cost recorded' };
    }
    if (maxCostUSD !== undefined) {
        const currentSpend = costTracker ? costTracker.GetSpend(spendKey) : localCostUSD;
        if (currentSpend >= maxCostUSD) {
            return { Exhausted: true, CostUnknown: false, Reason: `spend $${currentSpend.toFixed(6)} reached cap $${maxCostUSD.toFixed(6)} USD` };
        }
    }
    return { Exhausted: false, CostUnknown: false, Reason: '' };
}

function recordSyncBatchSpend(spend: CanonEmbeddingSpend, costTracker: GraphExtractionCostTracker | undefined, spendKey: string): void {
    if (!costTracker) return;
    if (spend.CostUnknown) costTracker.MarkCostUnknown?.(spendKey);
    else if (spend.CostUSD > 0) costTracker.AddSpend(spendKey, spend.CostUSD);
}

function isPostgresProvider(provider: IMetadataProvider): boolean {
    return (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
}

function buildMissingOrStaleConceptFilter(graphID: string, entityDocumentID: string, vectorIndexID: string, provider: IMetadataProvider): string {
    const statusNotDeprecated = isPostgresProvider(provider) ? `"Status" <> 'Deprecated'` : `[Status] <> 'Deprecated'`;
    return buildMissingOrStaleEntityFilter('MJ: Graph Concepts', `(${WhereEqual({ GraphID: graphID })}) AND ${statusNotDeprecated}`, entityDocumentID, vectorIndexID, provider);
}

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
    const outerView = targetEntity?.BaseView || FALLBACK_BASE_VIEWS[entityName] || 'vwEntities';
    const safeDocID = EscapeSQLString(entityDocumentID);
    const safeIndexID = EscapeSQLString(vectorIndexID);
    if (isPostgresProvider(provider)) {
        const idTxt = `LOWER(CAST("${outerView}"."ID" AS TEXT))`;
        return `(${baseFilter}) AND (NOT EXISTS (SELECT 1 FROM "${erdSchema}"."${erdView}" erd WHERE erd."EntityDocumentID" = '${safeDocID}' AND erd."VectorIndexID" = '${safeIndexID}' AND LOWER(erd."RecordID") IN (${idTxt}, 'id|' || ${idTxt}) AND (erd."EntityRecordUpdatedAt" >= "${outerView}"."__mj_UpdatedAt" OR erd."__mj_UpdatedAt" >= "${outerView}"."__mj_UpdatedAt")))`;
    }
    const idTxt = `LOWER(CAST([${outerView}].[ID] AS NVARCHAR(100)))`;
    return `(${baseFilter}) AND (NOT EXISTS (SELECT 1 FROM [${erdSchema}].[${erdView}] erd WHERE erd.[EntityDocumentID] = '${safeDocID}' AND erd.[VectorIndexID] = '${safeIndexID}' AND LOWER(erd.[RecordID]) IN (${idTxt}, 'id|' + ${idTxt}) AND (erd.[EntityRecordUpdatedAt] >= [${outerView}].[__mj_UpdatedAt] OR erd.[__mj_UpdatedAt] >= [${outerView}].[__mj_UpdatedAt])))`;
}

const FALLBACK_BASE_VIEWS: Readonly<Record<string, string>> = {
    'MJ: Graph Concepts': 'vwGraphConcepts',
    'MJ: Entities': 'vwEntities',
    'MJ: Entity Alternate Base Views': 'vwEntityAlternateBaseViews',
    'MJ: Queries': 'vwQueries',
    'MJ: Actions': 'vwActions',
    'MJ: AI Skills': 'vwAISkills',
};

function buildEmbedFailedVectorID(conceptID: string): string {
    const raw = `${EMBED_FAILED_VECTOR_ID_PREFIX}${conceptID.trim()}`;
    return raw.length <= MAX_ERD_VECTOR_ID_LENGTH ? raw : raw.slice(0, MAX_ERD_VECTOR_ID_LENGTH);
}

async function resolveConceptTypeName(concept: SyncableGraphConceptRecord, contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
    if (concept.ConceptType && concept.ConceptType.trim().length > 0) return concept.ConceptType.trim();
    if (concept.ConceptTypeID) {
        const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptTypeEntity, 'Name'>>(
            { EntityName: 'MJ: Graph Concept Types', Fields: ['Name'], ExtraFilter: WhereEqual({ ID: concept.ConceptTypeID }), MaxRows: 1, ResultType: 'simple' },
            contextUser,
        );
        if (res.Success && res.Results?.[0]?.Name) return res.Results[0].Name;
    }
    return 'Term';
}

function updatedAtMillis(updatedAt: Date | string | null | undefined): number {
    if (!updatedAt) return 0;
    const ms = updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(String(updatedAt));
    return Number.isFinite(ms) ? ms : 0;
}

function toDateOrNow(recordUpdatedAt: Date | string | null | undefined, fallback: Date = new Date()): Date {
    const ms = updatedAtMillis(recordUpdatedAt);
    return ms > 0 ? new Date(ms) : fallback;
}

function conceptSyncCacheKey(graphID: string, vectorIndexID: string): string {
    return `concept::${NormalizeUUID(graphID)}::${NormalizeUUID(vectorIndexID)}`;
}

function groundingSyncCacheKey(groundingMode: string, vectorIndexID: string): string {
    return `grounding::${groundingMode}::${NormalizeUUID(vectorIndexID)}`;
}

function getSyncFreshnessCache(): Map<string, number> {
    const g = GetGlobalObjectStore();
    if (!(g[SYNC_CACHE_GLOBAL_KEY] instanceof Map)) g[SYNC_CACHE_GLOBAL_KEY] = new Map<string, number>();
    return g[SYNC_CACHE_GLOBAL_KEY] as Map<string, number>;
}

function getConceptEmbedFailureCooldownMap(): Map<string, number> {
    const g = GetGlobalObjectStore();
    if (!(g[CONCEPT_EMBED_FAILURE_COOLDOWN_KEY] instanceof Map)) g[CONCEPT_EMBED_FAILURE_COOLDOWN_KEY] = new Map<string, number>();
    return g[CONCEPT_EMBED_FAILURE_COOLDOWN_KEY] as Map<string, number>;
}

function conceptFailureKey(conceptID: string, updatedAt: Date | string | null | undefined): string {
    return `${NormalizeUUID(conceptID)}::${updatedAtMillis(updatedAt)}`;
}

function isConceptInEmbedFailureCooldown(conceptID: string, updatedAt: Date | string | null | undefined, nowMs: number): boolean {
    const map = getConceptEmbedFailureCooldownMap();
    const key = conceptFailureKey(conceptID, updatedAt);
    const expiresAt = map.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= nowMs) {
        map.delete(key);
        return false;
    }
    return true;
}

function recordConceptEmbedFailure(conceptID: string, updatedAt: Date | string | null | undefined, nowMs: number, cooldownMs: number): void {
    if (cooldownMs <= 0) return;
    const map = getConceptEmbedFailureCooldownMap();
    const key = conceptFailureKey(conceptID, updatedAt);
    if (map.size >= MAX_CONCEPT_EMBED_FAILURE_ENTRIES && !map.has(key)) {
        for (const [existingKey, expiresAt] of map.entries()) {
            if (expiresAt <= nowMs) map.delete(existingKey);
        }
        if (map.size >= MAX_CONCEPT_EMBED_FAILURE_ENTRIES) {
            const oldestKey = map.keys().next().value;
            if (oldestKey !== undefined) map.delete(oldestKey);
        }
    }
    map.set(key, nowMs + cooldownMs);
}

function clearConceptEmbedFailureCooldown(conceptID: string): void {
    const map = getConceptEmbedFailureCooldownMap();
    const prefix = `${NormalizeUUID(conceptID)}::`;
    for (const key of [...map.keys()]) {
        if (key.startsWith(prefix)) map.delete(key);
    }
}
