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
import {
    EscapeSQLString,
    GetGlobalObjectStore,
    NormalizeUUID,
    SafeJSONParse,
    UUIDSet,
} from '@memberjunction/global';
import type { ResolvedGraphOverlayConfig } from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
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
    ResolveActiveTemplateContent,
    ResolveActiveTemplateContentID,
    ResolveCanonConceptsEntityDocument,
    ResolveCanonGroundingEntityDocuments,
    UpsertCanonEntityRecordDocument,
    type ResolvedCanonEntityDocument,
} from './CanonVectorStore.js';

/** Global store key shared with `MJGraphConceptEntityServer` for post-save concept vector sync. */
export const GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_HOOK__';

/** Global store key shared with `MJGraphConceptEntityServer` for post-delete / deprecation vector cleanup. */
export const GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_DELETE_HOOK__';

/** Global store key shared with `MJGraphConceptEntityServer` for suppressing post-save hook during pipeline saves. */
export const GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_ALS__';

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

function getConceptVectorSyncSuppressALS(): AsyncLocalStorage<boolean> {
    const g = GetGlobalObjectStore();
    if (!(g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] instanceof AsyncLocalStorage)) {
        g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] = new AsyncLocalStorage<boolean>();
    }
    return g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] as AsyncLocalStorage<boolean>;
}

/**
 * Runs `work` with `MJGraphConceptEntityServer`'s post-save vector sync hook suppressed on this
 * async context so `EntityGraphOverlayStore.UpsertConcept` never double-embeds concepts that
 * `GraphStageSectionPersister` syncs with precomputed vectors (finding 142).
 */
export function RunWithSuppressedConceptVectorSync<T>(work: () => Promise<T>): Promise<T> {
    return getConceptVectorSyncSuppressALS().run(true, work);
}

/** True when the current async context is suppressing the post-save concept vector sync hook. */
export function IsConceptVectorSyncSuppressed(): boolean {
    return getConceptVectorSyncSuppressALS().getStore() === true;
}

/** Options for {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedOptions {
    /** Bypass the short-TTL process cache and immediately probe the database. */
    readonly Force?: boolean;
    /** Optional page limit override (defaults to {@link MAX_SYNC_PAGES}; intended for bounded tests). */
    readonly MaxPages?: number;
}

/** Result of {@link EnsureCanonConceptsIndexedForGraph}. */
export interface EnsureCanonConceptsIndexedResult {
    readonly SyncedCount: number;
    readonly SkippedFromCache: boolean;
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
    readonly FailedCount: number;
    readonly HitPageCap: boolean;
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
export interface EnsureCanonGroundingTargetsOptions {
    /** Bypass the short-TTL process cache and immediately probe the database. */
    readonly Force?: boolean;
    /** Optional subset of Canon Grounding Entity Document names to sync. */
    readonly EntityDocumentNames?: readonly string[];
    /** Optional per-document row cap (useful for bounded incremental or test runs). */
    readonly MaxRecordsPerDocument?: number;
    /** Optional page limit override (defaults to {@link MAX_SYNC_PAGES}; intended for bounded tests). */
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
    readonly RenderText: (row: AnyGroundingRow) => string;
}

/**
 * Renders the simple Nunjucks subset used by `metadata/entity-documents/templates/*-canon.njk`
 * (`{% if Field %}...{% endif %}`, `{{ FieldA or FieldB }}`, `{{ Field }}`) directly from the
 * active `MJ: Template Contents.TemplateText` so runtime vector sync uses the single template
 * source with zero silent drift (Finding 147).
 */
export function RenderSimpleCanonTemplate(templateText: string, data: Readonly<Record<string, string | null | undefined>>): string {
    const readValue = (key: string): string => {
        const raw = data[key.trim()];
        return typeof raw === 'string' ? raw : '';
    };
    const withConditionals = templateText.replace(
        /\{%\s*if\s+([A-Za-z0-9_]+)\s*%\}([\s\S]*?)\{%\s*endif\s*%\}/g,
        (_match: string, field: string, body: string) => (readValue(field).length > 0 ? body : ''),
    );
    return withConditionals
        .replace(/\{\{\s*([A-Za-z0-9_]+)(?:\s+or\s+([A-Za-z0-9_]+))?\s*\}\}/g, (_m: string, primary: string, fallback?: string) => {
            const first = readValue(primary);
            return first.length > 0 ? first : (fallback ? readValue(fallback) : '');
        })
        .trim();
}

function groundingRowToTemplateData(row: AnyGroundingRow): Record<string, string | null | undefined> {
    const out: Record<string, string | null | undefined> = {};
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v;
        else if (v == null) out[k] = null;
    }
    return out;
}

/** Renders grounding target text from `templateText` (when seeded) or matching `*-canon.njk` fallback. */
export function RenderGroundingTargetEmbeddingText(entityName: string, row: AnyGroundingRow, templateText?: string | null): string {
    if (templateText && templateText.trim().length > 0) {
        return RenderSimpleCanonTemplate(templateText, groundingRowToTemplateData(row));
    }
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
            const parts = [`Query: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`];
            if (r.UserQuestion) parts.push(`Question: ${r.UserQuestion}`);
            if (r.Description) parts.push(r.Description);
            return parts.join('\n').trim();
        }
        case 'MJ: Actions': {
            const r = row as GroundingActionRow;
            return [`Action: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`, r.Description ?? ''].join('\n').trim();
        }
        case 'MJ: AI Skills': {
            const r = row as GroundingSkillRow;
            return [`AI Skill: ${r.Name}${r.Category ? ` (Category: ${r.Category})` : ''}`, r.Description ?? ''].join('\n').trim();
        }
        default: {
            const fallback = row as { Name?: string; Description?: string | null };
            return [fallback.Name ?? '', fallback.Description ?? ''].filter((s) => s.length > 0).join('\n').trim();
        }
    }
}

const GROUNDING_ENTITY_SPECS: Readonly<Record<string, GroundingEntitySpec>> = {
    'MJ: Entities': { Fields: ['ID', 'SchemaName', 'Name', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }), RenderText: (r) => RenderGroundingTargetEmbeddingText('MJ: Entities', r) },
    'MJ: Entity Alternate Base Views': { Fields: ['ID', 'Entity', 'DisplayName', 'Name', 'SchemaName', 'ViewName', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }), RenderText: (r) => RenderGroundingTargetEmbeddingText('MJ: Entity Alternate Base Views', r) },
    'MJ: Queries': { Fields: ['ID', 'Name', 'Category', 'UserQuestion', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Approved' }), RenderText: (r) => RenderGroundingTargetEmbeddingText('MJ: Queries', r) },
    'MJ: Actions': { Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }), RenderText: (r) => RenderGroundingTargetEmbeddingText('MJ: Actions', r) },
    'MJ: AI Skills': { Fields: ['ID', 'Name', 'Category', 'Description', '__mj_UpdatedAt'], BaseFilter: WhereEqual({ Status: 'Active' }), RenderText: (r) => RenderGroundingTargetEmbeddingText('MJ: AI Skills', r) },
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
            return { SyncedCount: 0, SkippedFromCache: true, CostUSD: 0, CostUnknown: false, FailedCount: 0, HitPageCap: false };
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

    const templateContent = await ResolveActiveTemplateContent(conceptsDoc.TemplateID, contextUser, provider);
    const templateContentID = templateContent?.ID ?? null;
    const baseDiffFilter = buildMissingOrStaleConceptFilter(graphID, conceptsDoc.ID, config.VectorIndex.ID, provider);
    const rv = RunView.FromMetadataProvider(provider);
    const processed = new UUIDSet();
    const failedIDs = new UUIDSet();
    const maxPages = Math.max(1, options?.MaxPages ?? MAX_SYNC_PAGES);
    let syncedCount = 0;
    let failedCount = 0;
    let totalCostUSD = 0;
    let costUnknown = false;
    let hitPageCap = false;

    for (let page = 0; page < maxPages; page++) {
        const pageFilter =
            failedIDs.Size > 0 ? `${baseDiffFilter} AND NOT (${WhereAnyOf('ID', [...failedIDs])})` : baseDiffFilter;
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
                ExtraFilter: pageFilter,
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

        const rawCount = res.Results?.length ?? 0;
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

            // Finding 121: embed batch; on failure fall back to per-concept embedding so 1 bad concept
            // logs an error and is skipped instead of blocking every section of its graph forever.
            const embeddedItems: Array<{ Row: ConceptSyncRow; Text: string; Vector: number[] }> = [];
            try {
                const batchRes = await EmbedTextsForCanon(
                    texts,
                    config,
                    contextUser,
                    provider,
                    signal,
                    'Canon graph concepts vector sync',
                );
                totalCostUSD += batchRes.CostUSD;
                if (batchRes.CostUnknown) costUnknown = true;
                for (let j = 0; j < chunk.length; j++) {
                    embeddedItems.push({ Row: chunk[j], Text: texts[j], Vector: batchRes.Vectors[j] });
                }
            } catch (batchErr) {
                LogError(
                    `EnsureCanonConceptsIndexedForGraph: batch embed of ${chunk.length} concept(s) failed for GraphID '${graphID}' ` +
                        `(${batchErr instanceof Error ? batchErr.message : String(batchErr)}); falling back to per-concept embedding.`,
                );
                for (let j = 0; j < chunk.length; j++) {
                    const row = chunk[j];
                    try {
                        const singleRes = await EmbedSingleTextForCanon(texts[j], config, contextUser, provider, signal);
                        totalCostUSD += singleRes.CostUSD;
                        if (singleRes.CostUnknown) costUnknown = true;
                        embeddedItems.push({ Row: row, Text: texts[j], Vector: singleRes.Vector });
                    } catch (singleErr) {
                        failedCount++;
                        processed.Add(row.ID);
                        failedIDs.Add(row.ID);
                        LogError(
                            `EnsureCanonConceptsIndexedForGraph: skipping unembeddable concept '${row.ID}' ('${row.Name}') ` +
                                `in GraphID '${graphID}': ${singleErr instanceof Error ? singleErr.message : String(singleErr)}`,
                        );
                    }
                }
            }

            if (embeddedItems.length === 0) {
                continue;
            }

            const vectorRecords: VectorRecord[] = [];
            const erdPayloads: Array<{ Row: ConceptSyncRow; DocumentText: string; VectorID: string; Vector: number[] }> = [];
            for (const { Row: row, Text: documentText, Vector: vector } of embeddedItems) {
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
                const msg = `EnsureCanonConceptsIndexedForGraph: vector upsert failed on index '${config.IndexName}' for GraphID '${graphID}': ${upsertRes.message || 'unknown error'}`;
                LogError(msg);
                throw new Error(msg);
            }

            const writeTimestamp = new Date();
            for (const p of erdPayloads) {
                await UpsertCanonEntityRecordDocument({
                    EntityID: conceptsDoc.EntityID,
                    EntityDocumentID: conceptsDoc.ID,
                    RecordID: p.Row.ID,
                    DocumentText: p.DocumentText,
                    VectorID: p.VectorID,
                    Vector: p.Vector,
                    VectorIndexID: config.VectorIndex.ID,
                    EntityRecordUpdatedAt: maxDate(p.Row.__mj_UpdatedAt, writeTimestamp),
                    ContextUser: contextUser,
                    Provider: provider,
                });
                processed.Add(p.Row.ID);
                syncedCount++;
            }
        }

        if (rawCount < SYNC_QUERY_PAGE_SIZE) {
            break;
        }
        if (page === maxPages - 1) {
            hitPageCap = true;
            LogError(
                `EnsureCanonConceptsIndexedForGraph: reached page ceiling (${maxPages} pages / ${syncedCount} synced) ` +
                    `for GraphID '${graphID}' with more stale concepts remaining; leaving freshness cache unset so the next run continues.`,
            );
        }
    }

    if (!hitPageCap) {
        cache.set(cacheKey, Date.now());
    }
    if (syncedCount > 0) {
        LogStatus(
            `[CanonVectorSyncService] Synced ${syncedCount} concept(s) for GraphID '${graphID}' into index '${config.IndexName}'.`,
        );
    }
    return {
        SyncedCount: syncedCount,
        SkippedFromCache: false,
        CostUSD: Number(totalCostUSD.toFixed(6)),
        CostUnknown: costUnknown,
        FailedCount: failedCount,
        HitPageCap: hitPageCap,
    };
}

/**
 * Embeds and upserts a single `MJ: Graph Concepts` record into Canon's configured vector index
 * and `MJ: Entity Record Documents`.
 *
 * When Canon embedding is unconfigured (`!CanonEmbeddingConfigResolver.Resolve().Ok`), logs an
 * explicit warning/error (Finding 142 — never silently swallows) and returns without breaking `Save()`.
 */
export async function SyncSingleGraphConceptVector(
    concept: SyncableGraphConceptRecord,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
): Promise<SyncSingleGraphConceptResult> {
    const config = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
    if (!IsCanonEmbeddingConfigResolved(config)) {
        LogError(
            `[CanonVectorSyncService] Skipping concept vector sync for '${concept.ID}' (GraphID '${concept.GraphID}'): ` +
                `Canon embedding configuration failed to resolve (${config.Code}): ${config.AdminDetail}`,
        );
        return { Synced: false, SkippedUnconfigured: true, CostUSD: 0, CostUnknown: false };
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

    const embedded = await EmbedSingleTextForCanon(documentText, config, contextUser, provider, signal);
    const vector = embedded.Vector;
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
    return {
        Synced: true,
        SkippedUnconfigured: false,
        VectorID: vectorID,
        CostUSD: embedded.CostUSD,
        CostUnknown: embedded.CostUnknown,
    };
}

/**
 * Deletes a concept's vector from Canon's vector index AND deletes its matching
 * `MJ: Entity Record Documents` row(s) (Finding 121 — concept delete / deprecation cleanup).
 */
export async function DeleteCanonConceptVector(
    conceptID: string,
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    resolvedConfig?: CanonEmbeddingConfigResolved,
): Promise<DeleteCanonConceptVectorResult> {
    const config = resolvedConfig ?? (await CanonEmbeddingConfigResolver.Resolve(contextUser, provider));
    if (!IsCanonEmbeddingConfigResolved(config)) {
        LogError(
            `[CanonVectorSyncService] Skipping concept vector delete for '${conceptID}' (GraphID '${graphID}'): ` +
                `Canon embedding configuration failed to resolve (${config.Code}): ${config.AdminDetail}`,
        );
        return { DeletedVector: false, DeletedERDCount: 0, SkippedUnconfigured: true };
    }

    const conceptsDoc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!conceptsDoc) {
        LogError(
            `DeleteCanonConceptVector: active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' was not found.`,
        );
        return { DeletedVector: false, DeletedERDCount: 0, SkippedUnconfigured: true };
    }

    const vectorID = BuildEntityDocumentVectorID(conceptsDoc.ID, conceptID, conceptsDoc.VectorIdStrategy);
    const delRes = await config.VectorDB.DeleteRecords(
        [{ id: vectorID, values: [] }],
        config.IndexName,
        config.ProviderConfig,
    );
    if (!delRes.success) {
        const msg =
            `DeleteCanonConceptVector: vector delete failed for concept '${conceptID}' on index '${config.IndexName}': ` +
            `${delRes.message || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    const compositeKey = CompositeKey.FromID(conceptID).ToConcatenatedString(); // first-pk-ok: single PK ID
    const rv = RunView.FromMetadataProvider(provider);
    const erdRes = await rv.RunView<MJEntityRecordDocumentEntity>(
        {
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter:
                `${WhereEqual({ EntityDocumentID: conceptsDoc.ID, VectorIndexID: config.VectorIndex.ID })} ` +
                `AND (${WhereAnyOf('RecordID', [conceptID, compositeKey])})`,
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
        const removed = await erd.Delete();
        if (!removed) {
            const msg =
                `DeleteCanonConceptVector: failed deleting ERD row '${erd.ID}' for concept '${conceptID}': ` +
                `${erd.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
        deletedERDCount++;
    }

    InvalidateCanonVectorSyncCache(graphID);
    return { DeletedVector: true, DeletedERDCount: deletedERDCount, SkippedUnconfigured: false };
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
        return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: false, CostUSD: 0, CostUnknown: false, HitPageCap: false };
    }

    const cacheKey = groundingSyncCacheKey(groundingMode, config.VectorIndex.ID);
    const cache = getSyncFreshnessCache();
    const now = Date.now();
    const useCache = !options?.Force && !options?.EntityDocumentNames && options?.MaxRecordsPerDocument === undefined;
    if (useCache) {
        const lastSynced = cache.get(cacheKey);
        if (lastSynced !== undefined && now - lastSynced < SYNC_FRESHNESS_TTL_MS) {
            return { SyncedCount: 0, DocumentCount: 0, SkippedFromCache: true, CostUSD: 0, CostUnknown: false, HitPageCap: false };
        }
    }

    let groundingDocs = await ResolveCanonGroundingEntityDocuments(groundingMode, contextUser, provider);
    if (options?.EntityDocumentNames && options.EntityDocumentNames.length > 0) {
        const wanted = new Set(options.EntityDocumentNames.map((n) => n.trim().toLowerCase()));
        groundingDocs = groundingDocs.filter((d) => wanted.has(d.Name.trim().toLowerCase()));
    }

    const maxPages = Math.max(1, options?.MaxPages ?? MAX_SYNC_PAGES);
    let totalSynced = 0;
    let totalCostUSD = 0;
    let costUnknown = false;
    let hitPageCap = false;
    for (const doc of groundingDocs) {
        const docRes = await syncSingleGroundingDocument(
            doc,
            config,
            contextUser,
            provider,
            signal,
            options?.MaxRecordsPerDocument,
            maxPages,
        );
        totalSynced += docRes.Synced;
        totalCostUSD += docRes.CostUSD;
        if (docRes.CostUnknown) costUnknown = true;
        if (docRes.HitPageCap) hitPageCap = true;
    }

    if (useCache && !hitPageCap) {
        cache.set(cacheKey, Date.now());
    }
    if (totalSynced > 0) {
        LogStatus(
            `[CanonVectorSyncService] Synced ${totalSynced} grounding target(s) across ${groundingDocs.length} document(s) for mode '${groundingMode}' into index '${config.IndexName}'.`,
        );
    }
    return {
        SyncedCount: totalSynced,
        DocumentCount: groundingDocs.length,
        SkippedFromCache: false,
        CostUSD: Number(totalCostUSD.toFixed(6)),
        CostUnknown: costUnknown,
        HitPageCap: hitPageCap,
    };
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
 * Registers Canon's post-save sync AND post-delete/deprecation cleanup handlers into the
 * process-wide global store consumed by `MJGraphConceptEntityServer`.
 */
export function RegisterCanonGraphConceptVectorSyncHook(): void {
    const g = GetGlobalObjectStore();
    g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] = async (
        concept: MJGraphConceptEntity,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> => {
        if (IsConceptVectorSyncSuppressed()) {
            return;
        }
        await SyncSingleGraphConceptVector(concept, contextUser, provider);
    };
    g[GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY] = async (
        conceptID: string,
        graphID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> => {
        await DeleteCanonConceptVector(conceptID, graphID, contextUser, provider);
    };
}

// Register immediately at module load so any server process loading @memberjunction/content-pipeline
// keeps edited/deleted MJ: Graph Concepts vectors fresh without circular package dependencies.
RegisterCanonGraphConceptVectorSyncHook();

// ─── Private Helpers ──────────────────────────────────────────────────────────

async function syncSingleGroundingDocument(
    doc: ResolvedCanonEntityDocument,
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
    maxRecords?: number,
    maxPages: number = MAX_SYNC_PAGES,
): Promise<{ Synced: number; CostUSD: number; CostUnknown: boolean; HitPageCap: boolean }> {
    const spec = GROUNDING_ENTITY_SPECS[doc.EntityName];
    if (!spec) {
        return { Synced: 0, CostUSD: 0, CostUnknown: false, HitPageCap: false };
    }

    const templateContent = await ResolveActiveTemplateContent(doc.TemplateID, contextUser, provider);
    const templateContentID = templateContent?.ID ?? null;
    const templateText = templateContent?.TemplateText ?? null;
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
    let totalCostUSD = 0;
    let costUnknown = false;
    let hitPageCap = false;

    for (let page = 0; page < maxPages; page++) {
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

        const rawCount = res.Results?.length ?? 0;
        const batchRows = (res.Results ?? []).filter((r) => !processed.Has(r.ID));
        if (batchRows.length === 0) {
            break;
        }

        for (let i = 0; i < batchRows.length; i += EMBED_BATCH_SIZE) {
            const chunk = batchRows.slice(i, i + EMBED_BATCH_SIZE);
            const texts = chunk.map((row) =>
                templateText ? RenderGroundingTargetEmbeddingText(doc.EntityName, row, templateText) : spec.RenderText(row),
            );
            const batchRes = await EmbedTextsForCanon(
                texts,
                config,
                contextUser,
                provider,
                signal,
                `Canon grounding sync (${doc.EntityName})`,
            );
            totalCostUSD += batchRes.CostUSD;
            if (batchRes.CostUnknown) costUnknown = true;

            const vectorRecords: VectorRecord[] = [];
            const erdPayloads: Array<{
                Row: AnyGroundingRow;
                DocumentText: string;
                VectorID: string;
                Vector: number[];
            }> = [];

            for (let j = 0; j < chunk.length; j++) {
                const row = chunk[j];
                const vector = batchRes.Vectors[j];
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

        if (rawCount < pageSize) {
            break;
        }
        if (page === maxPages - 1 && (maxRecords === undefined || synced < maxRecords)) {
            hitPageCap = true;
            LogError(
                `EnsureCanonGroundingTargetsIndexed: reached page ceiling (${maxPages} pages / ${synced} synced) ` +
                    `for '${doc.Name}' (${doc.EntityName}) with more stale rows remaining; leaving freshness cache unset.`,
            );
        }
    }

    return { Synced: synced, CostUSD: totalCostUSD, CostUnknown: costUnknown, HitPageCap: hitPageCap };
}

function isPostgresProvider(provider: IMetadataProvider): boolean {
    return (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
}

function buildMissingOrStaleConceptFilter(graphID: string, entityDocumentID: string, vectorIndexID: string, provider: IMetadataProvider): string {
    const statusNotDeprecated = isPostgresProvider(provider) ? `"Status" <> 'Deprecated'` : `[Status] <> 'Deprecated'`;
    return buildMissingOrStaleEntityFilter('MJ: Graph Concepts', `(${WhereEqual({ GraphID: graphID })}) AND ${statusNotDeprecated}`, entityDocumentID, vectorIndexID, provider);
}

/** Builds a cross-DB (SQL Server + PostgreSQL) `NOT EXISTS` filter for missing or stale ERD rows. */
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
        const idTxt = `LOWER(CAST("${outerView}"."ID" AS TEXT))`;
        return `(${baseFilter}) AND (NOT EXISTS (SELECT 1 FROM "${erdSchema}"."${erdView}" erd WHERE erd."EntityDocumentID" = '${safeDocID}' AND erd."VectorIndexID" = '${safeIndexID}' AND LOWER(erd."RecordID") IN (${idTxt}, 'id|' || ${idTxt}) AND erd."__mj_UpdatedAt" >= "${outerView}"."__mj_UpdatedAt"))`;
    }
    const idTxt = `LOWER(CAST([${outerView}].[ID] AS NVARCHAR(100)))`;
    return `(${baseFilter}) AND (NOT EXISTS (SELECT 1 FROM [${erdSchema}].[${erdView}] erd WHERE erd.[EntityDocumentID] = '${safeDocID}' AND erd.[VectorIndexID] = '${safeIndexID}' AND LOWER(erd.[RecordID]) IN (${idTxt}, 'id|' + ${idTxt}) AND erd.[__mj_UpdatedAt] >= [${outerView}].[__mj_UpdatedAt]))`;
}

const FALLBACK_BASE_VIEWS: Readonly<Record<string, string>> = {
    'MJ: Graph Concepts': 'vwGraphConcepts',
    'MJ: Entities': 'vwEntities',
    'MJ: Entity Alternate Base Views': 'vwEntityAlternateBaseViews',
    'MJ: Queries': 'vwQueries',
    'MJ: Actions': 'vwActions',
    'MJ: AI Skills': 'vwAISkills',
};

function fallbackBaseViewForEntity(entityName: string): string {
    return FALLBACK_BASE_VIEWS[entityName] ?? 'vwEntities';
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

function parseSynonyms(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) return [];
    const parsed = SafeJSONParse<string[]>(raw);
    if (Array.isArray(parsed)) return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
    return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

function maxDate(recordUpdatedAt: Date | string | null | undefined, fallback: Date): Date {
    if (!recordUpdatedAt) return fallback;
    const ms = recordUpdatedAt instanceof Date ? recordUpdatedAt.getTime() : Date.parse(String(recordUpdatedAt));
    return !Number.isNaN(ms) && ms > fallback.getTime() ? new Date(ms) : fallback;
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
