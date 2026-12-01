/**
 * @fileoverview Vector storage and retrieval helpers for Canon's shared chunk + concept vector space
 * (D65). Fetches stored chunk vectors without re-embedding, queries concept and grounding candidates
 * by vector similarity (merging in-run concepts), and syncs newly written concepts into the shared
 * vector index and `MJ: Entity Record Documents` using `EntityVectorSyncer`'s exact schema.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { CompositeKey, IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    type MJEntityDocumentEntity,
    type MJEntityRecordDocumentEntity,
    type MJGraphConceptEntity,
    type MJGraphConceptTypeEntity,
    type MJTemplateContentEntity,
    type MJTemplateEntityExtended,
} from '@memberjunction/core-entities';
import { AIEmbeddingRunner, type EmbeddingRunResult } from '@memberjunction/ai-prompts';
import { TemplateEngineServer } from '@memberjunction/templates';
import type {
    QueryResponse,
    RecordMetadata,
    ScoredRecord,
    SharedIndexFilterOptions,
    VectorDBBase,
} from '@memberjunction/ai-vectordb';
import { Float32VectorToBase64, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    ResolvedGraphOverlayConfig,
    SchemaGroundingTarget,
} from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
import {
    FilterGroundingTargetsReadableByEveryContentReader,
    type GroundingCandidateRef,
} from '../stages/EntityGroundingTargetReader.js';
import {
    CANON_CONCEPTS_ENTITY_DOCUMENT_NAME,
    CANON_GROUNDING_ENTITY_DOCUMENT_NAMES,
    type CanonEmbeddingConfigResolved,
} from './CanonEmbeddingConfig.js';

/** Maximum vector record IDs fetched in one provider `GetRecords` call. */
const FETCH_VECTORS_BATCH_SIZE = 200; // Stays inside SQL IN / HTTP request limits across all 4 writable providers

/** Cached vector entry for a concept written earlier in the current `GraphStage` run. */
export interface InRunConceptVectorEntry {
    readonly Seed: ExistingGraphConceptSeed;
    readonly Vector: readonly number[];
}

/** Scored concept candidate returned by {@link QueryConceptCandidatesByVector}. */
export interface ScoredConceptCandidate {
    readonly Seed: ExistingGraphConceptSeed;
    readonly Score: number;
    readonly FromInRun: boolean;
}

/** Narrow concept-hydration store surface needed by {@link QueryConceptCandidatesByVector}. */
export interface ConceptHydrationStore {
    LoadConceptsByIDs?(
        graphID: string,
        conceptIDs: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ExistingGraphConceptSeed[]>;
}

/** Minimal Entity Document descriptor resolved for Canon concepts or grounding targets. */
export interface ResolvedCanonEntityDocument {
    readonly ID: string;
    readonly Name: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly TemplateID: string | null;
    readonly VectorIdStrategy: 'hash' | 'recordId';
}

/** Computes cosine similarity in `[-1, 1]` between two equal-length vectors; returns `0` on empty/zero-norm inputs. */
export function CosineSimilarity(a: readonly number[], b: readonly number[]): number {
    if (a.length === 0 || a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    return normA <= 0 || normB <= 0 ? 0 : dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * @deprecated Test-only synchronous helper retained strictly for external deterministic integration harnesses.
 * Production concept & grounding rendering MUST use {@link RenderCanonTemplateText} via `TemplateEngineServer` (Finding 159).
 */
export function RenderConceptEmbeddingText(concept: {
    readonly Name: string;
    readonly ConceptType: string;
    readonly Synonyms?: readonly string[] | null;
    readonly Description?: string | null;
    readonly Specification?: string | null;
}): string {
    const lines: string[] = [`${concept.Name} (${concept.ConceptType})`];
    const synonyms = (concept.Synonyms ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
    if (synonyms.length > 0) lines.push(`Aliases: ${JSON.stringify(synonyms)}`);
    if (concept.Description && concept.Description.trim().length > 0) lines.push(concept.Description.trim());
    if (concept.Specification && concept.Specification.trim().length > 0) lines.push(concept.Specification.trim());
    return lines.join('\n');
}

/** Resolved template handle for rendering a Canon Entity Document via `TemplateEngineServer`. */
export interface ResolvedCanonTemplate {
    readonly Template: MJTemplateEntityExtended | null;
    readonly TemplateContent: MJTemplateContentEntity | null;
    readonly TemplateContentID: string;
    readonly TemplateText: string;
}

/** Minimal concept-type descriptor used to resolve canonical `MJ: Graph Concept Types.Name` casing (Finding 159). */
export interface CanonicalConceptTypeRef {
    readonly ID?: string | null;
    readonly Name: string;
}

/** Resolves `concept.ConceptType` / `ConceptTypeID` to canonical `MJ: Graph Concept Types.Name` casing (Finding 159). */
export function ResolveCanonicalConceptTypeName(
    concept: { readonly ConceptType?: string | null; readonly ConceptTypeID?: string | null },
    conceptTypes?: readonly CanonicalConceptTypeRef[],
): string | null {
    if (conceptTypes && conceptTypes.length > 0) {
        if (concept.ConceptTypeID) {
            const byID = conceptTypes.find((t) => t.ID && UUIDsEqual(t.ID, concept.ConceptTypeID!));
            if (byID) return byID.Name;
        }
        if (concept.ConceptType) {
            const target = concept.ConceptType.trim().toLowerCase();
            const byName = conceptTypes.find((t) => t.Name.trim().toLowerCase() === target);
            if (byName) return byName.Name;
        }
    }
    return concept.ConceptType ?? null;
}

/**
 * Builds the raw entity-record template context for `metadata/entity-documents/templates/mj-graph-concepts-canon.njk`
 * matching `EntityVectorSyncer`'s exact field shape (`Synonyms` passed raw as stored on `MJGraphConceptEntity`,
 * `ConceptType` canonicalized against `conceptTypes` when supplied) so Canon vector sync, `EntityVectorSyncer`,
 * and concept matching produce byte-for-byte identical output (Finding 159).
 */
export function BuildConceptTemplateData(
    concept: {
        readonly Name: string;
        readonly ConceptType?: string | null;
        readonly ConceptTypeID?: string | null;
        readonly Synonyms?: readonly string[] | string | null;
        readonly Description?: string | null;
        readonly Specification?: string | null;
    },
    conceptTypes?: readonly CanonicalConceptTypeRef[],
): Record<string, string | null> {
    let rawSynonyms: string | null = null;
    if (typeof concept.Synonyms === 'string') {
        rawSynonyms = concept.Synonyms.length > 0 ? concept.Synonyms : null;
    } else if (Array.isArray(concept.Synonyms)) {
        rawSynonyms = concept.Synonyms.length > 0 ? JSON.stringify(concept.Synonyms) : null;
    }
    return {
        Name: concept.Name,
        ConceptType: ResolveCanonicalConceptTypeName(concept, conceptTypes),
        Synonyms: rawSynonyms,
        Description: concept.Description ?? null,
        Specification: concept.Specification ?? null,
    };
}

/**
 * Resolves the active `MJ: Templates` / `MJ: Template Contents` record for `doc` so ALL Canon
 * concept and grounding embedding text renders strictly through `TemplateEngineServer` (Findings 147 & 159).
 * Throws if `doc.TemplateID` is unset or has no active `TemplateText` (zero hardcoded fallbacks).
 */
export async function ResolveCanonTemplateForEntityDocument(
    doc: Pick<ResolvedCanonEntityDocument, 'ID' | 'Name' | 'TemplateID'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonTemplate> {
    if (!doc.TemplateID) {
        throw new Error(`Canon Entity Document '${doc.Name}' (${doc.ID}) has no TemplateID configured.`);
    }
    try {
        await TemplateEngineServer.Instance.Config(false, contextUser, provider);
        const template = (TemplateEngineServer.Instance.Templates ?? []).find((t) => UUIDsEqual(t.ID, doc.TemplateID!));
        const activeContent = template?.Content?.find((c) => c.IsActive) ?? template?.Content?.[0] ?? null;
        if (template && activeContent && activeContent.TemplateText && activeContent.TemplateText.trim().length > 0) {
            return {
                Template: template,
                TemplateContent: activeContent,
                TemplateContentID: activeContent.ID,
                TemplateText: activeContent.TemplateText,
            };
        }
    } catch (err) {
        LogError(
            `CanonVectorStore: TemplateEngineServer.Config failed for '${doc.Name}'; checking MJ: Template Contents directly: ` +
                `${err instanceof Error ? err.message : String(err)}`,
        );
    }

    const content = await ResolveActiveTemplateContent(doc.TemplateID, contextUser, provider);
    if (!content || !content.TemplateText || content.TemplateText.trim().length === 0) {
        throw new Error(
            `Canon Entity Document '${doc.Name}' (${doc.ID}) TemplateID '${doc.TemplateID}' has no active MJ: Template Contents record.`,
        );
    }
    return { Template: null, TemplateContent: null, TemplateContentID: content.ID, TemplateText: content.TemplateText };
}

/**
 * Renders one record against `resolved` using MJ's `TemplateEngineServer` with the exact same
 * options and un-trimmed output as `EntityVectorSyncer.renderAndEmbedBatch` (Finding 159).
 */
export async function RenderCanonTemplateText(
    resolved: ResolvedCanonTemplate,
    data: Readonly<Record<string, unknown>>,
    contextUser: UserInfo,
): Promise<string> {
    const result =
        resolved.Template && resolved.TemplateContent
            ? (TemplateEngineServer.Instance.SetupNunjucks(),
              await TemplateEngineServer.Instance.RenderTemplate(
                  resolved.Template,
                  resolved.TemplateContent,
                  data,
                  true,
                  true,
                  { ContextUser: contextUser },
              ))
            : await TemplateEngineServer.Instance.RenderTemplateSimple(resolved.TemplateText, data, {
                  ContextUser: contextUser,
              });
    if (!result.Success || typeof result.Output !== 'string') {
        throw new Error(`Canon template render failed (TemplateContentID '${resolved.TemplateContentID}'): ${result.Message ?? 'unknown error'}`);
    }
    return result.Output;
}

/**
 * Resolves `Canon Graph Concepts` Entity Document + template and renders `concept` through
 * `TemplateEngineServer` using {@link BuildConceptTemplateData} with canonical `MJ: Graph Concept Types.Name`
 * lookup (Finding 159).
 */
export async function RenderCanonConceptRecordText(
    concept: {
        readonly Name: string;
        readonly ConceptType?: string | null;
        readonly ConceptTypeID?: string | null;
        readonly Synonyms?: readonly string[] | string | null;
        readonly Description?: string | null;
        readonly Specification?: string | null;
    },
    contextUser: UserInfo,
    provider: IMetadataProvider,
    conceptTypes?: readonly CanonicalConceptTypeRef[],
): Promise<string> {
    const doc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
    if (!doc) {
        throw new Error(`Active Entity Document '${CANON_CONCEPTS_ENTITY_DOCUMENT_NAME}' was not found in 'MJ: Entity Documents'.`);
    }
    const [resolved, canonicalTypes] = await Promise.all([
        ResolveCanonTemplateForEntityDocument(doc, contextUser, provider),
        conceptTypes ? Promise.resolve(conceptTypes) : loadCanonicalConceptTypes(contextUser, provider),
    ]);
    return RenderCanonTemplateText(resolved, BuildConceptTemplateData(concept, canonicalTypes), contextUser);
}

async function loadCanonicalConceptTypes(contextUser: UserInfo, provider: IMetadataProvider): Promise<CanonicalConceptTypeRef[]> {
    if (!provider || typeof (provider as { RunView?: () => void }).RunView !== 'function') {
        const msg = 'loadCanonicalConceptTypes requires a RunView-capable metadata provider';
        LogError(msg);
        throw new Error(msg);
    }
    // Finding 159: load ALL concept types (active and inactive) so unsaved candidates match vwGraphConcepts.ConceptType casing identically.
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptTypeEntity, 'ID' | 'Name'>>(
        { EntityName: 'MJ: Graph Concept Types', Fields: ['ID', 'Name'], ResultType: 'simple' },
        contextUser,
    );
    if (!res.Success) {
        const msg = `loadCanonicalConceptTypes failed reading MJ: Graph Concept Types: ${res.ErrorMessage || 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return Array.isArray(res.Results) ? res.Results : [];
}

/**
 * Builds the exact vector ID `EntityVectorSyncer.buildVectorId` generates for a single-PK entity
 * record, so extraction-time writes upsert in place with Entity Vector Sync.
 */
export function BuildEntityDocumentVectorID(
    entityDocumentID: string,
    recordID: string,
    strategy: 'hash' | 'recordId' = 'hash',
): string {
    const compositeKey = CompositeKey.FromID(recordID).ToConcatenatedString(); // first-pk-ok: single PK ID
    if (strategy === 'recordId') {
        return IsValidUUID(recordID) ? NormalizeUUID(recordID) : recordID;
    }
    return createHash('sha1').update(`${entityDocumentID}_${compositeKey}`).digest('hex');
}

/**
 * Batch-fetches stored chunk vectors from Canon's vector database without re-embedding chunks.
 * Normalizes request parameters and response shapes across `SQLServerVectorDatabase`,
 * `PgVectorColocatedDatabase`, `QdrantDatabase`, and `PineconeDatabase`.
 */
export async function FetchStoredVectors(
    vectorDB: VectorDBBase,
    indexName: string,
    vectorRecordIDs: readonly string[],
    providerConfig?: Record<string, unknown>,
): Promise<Map<string, number[]>> {
    const result = new Map<string, number[]>();
    const uniqueIDs = [...new Set(vectorRecordIDs.map((id) => id.trim()).filter((id) => id.length > 0))];
    if (uniqueIDs.length === 0) return result;
    for (let i = 0; i < uniqueIDs.length; i += FETCH_VECTORS_BATCH_SIZE) {
        const batch = uniqueIDs.slice(i, i + FETCH_VECTORS_BATCH_SIZE);
        const response = await vectorDB.GetRecords({
            id: indexName,
            ...(providerConfig ? { providerConfig } : {}),
            data: { indexName, collectionName: indexName, ids: batch, ...(providerConfig ? { providerConfig } : {}) },
        });
        if (!response.success) {
            throw new Error(`FetchStoredVectors failed on index '${indexName}': ${response.message || 'unknown vector DB error'}`);
        }
        extractFetchedVectors(response.data, result);
    }
    return result;
}

/** Looks up a fetched vector by exact or lowercased vector record ID. */
export function LookupFetchedVector(
    vectorsByID: ReadonlyMap<string, number[]>,
    vectorRecordID: string | null | undefined,
): number[] | undefined {
    const key = vectorRecordID?.trim();
    return key ? (vectorsByID.get(key) ?? vectorsByID.get(key.toLowerCase())) : undefined;
}

/** Resolves the active `Canon Graph Concepts` Entity Document row from metadata. */
export async function ResolveCanonConceptsEntityDocument(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonEntityDocument | null> {
    return (await loadActiveEntityDocumentsByName([CANON_CONCEPTS_ENTITY_DOCUMENT_NAME], contextUser, provider))[0] ?? null;
}

/** Resolves the active Canon Grounding Entity Documents allowed for `groundingMode`. */
export async function ResolveCanonGroundingEntityDocuments(
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonEntityDocument[]> {
    if (groundingMode === 'none') return [];
    const targetNames: string[] = [
        CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Entities'],
        CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Entity Alternate Base Views'],
        CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Queries'],
    ];
    if (groundingMode === 'full-canon') {
        targetNames.push(CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: Actions'], CANON_GROUNDING_ENTITY_DOCUMENT_NAMES['MJ: AI Skills']);
    }
    return loadActiveEntityDocumentsByName(targetNames, contextUser, provider);
}

/** Input to {@link QueryConceptCandidatesByVector}. */
export interface QueryConceptCandidatesParams {
    readonly GraphID: string;
    readonly Vector: readonly number[];
    readonly TopK: number;
    readonly OverfetchFactor: number;
    readonly MinScore: number;
    readonly Config: CanonEmbeddingConfigResolved;
    readonly CanonConceptsDocID: string | null;
    readonly InRunConceptVectors: ReadonlyMap<string, InRunConceptVectorEntry>;
    readonly Store: ConceptHydrationStore | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}

/**
 * Queries Canon's vector index for concept candidates in `graphID` (filtered by `EntityDocumentID`
 * and `GraphID`), merges in-memory cosine similarity against concepts written earlier in this run,
 * filters by `MinScore`, and hydrates ONLY the returned candidate IDs via `store.LoadConceptsByIDs`.
 */
export async function QueryConceptCandidatesByVector(params: QueryConceptCandidatesParams): Promise<ScoredConceptCandidate[]> {
    const { GraphID: graphID, Vector: queryVector, TopK: topK, OverfetchFactor: overfetchFactor, MinScore: minScore, Config: config, CanonConceptsDocID: canonConceptsDocID, InRunConceptVectors: inRunConceptVectors, Store: store, ContextUser: contextUser, Provider: provider } = params;
    if (topK <= 0 || queryVector.length === 0) return [];

    const overfetchK = Math.max(topK, topK * Math.max(1, overfetchFactor));
    const scoreByID = new UUIDMap<{ Score: number; FromInRun: boolean }>();

    if (canonConceptsDocID) {
        const filter: SharedIndexFilterOptions = {
            EntityDocumentIDs: [canonConceptsDocID],
            ExtraConditions: [{ Field: 'GraphID', Operator: 'eq', Value: NormalizeUUID(graphID) }],
        };
        const response = await config.VectorDB.MetadataFilteredQuery(
            { id: config.IndexName, vector: [...queryVector], topK: overfetchK, includeMetadata: true, includeValues: false, metadataFilter: filter, providerConfig: config.ProviderConfig },
            contextUser,
        );
        if (!response.success) {
            throw new Error(`QueryConceptCandidatesByVector failed on index '${config.IndexName}': ${response.message || 'vector query failed'}`);
        }
        for (const match of extractQueryMatches(response.data)) {
            const score = typeof match.score === 'number' && Number.isFinite(match.score) ? match.score : 0;
            if (score < minScore) continue;
            const conceptID = extractRecordIDFromMatch(match);
            if (!conceptID) continue;
            const prev = scoreByID.Get(conceptID);
            if (!prev || score > prev.Score) scoreByID.Set(conceptID, { Score: score, FromInRun: false });
        }
    }

    // Merge concepts created in earlier sections of this same run via in-memory cosine similarity.
    for (const entry of inRunConceptVectors.values()) {
        const score = CosineSimilarity(queryVector, entry.Vector);
        if (score < minScore) continue;
        const prev = scoreByID.Get(entry.Seed.ConceptID);
        if (!prev || score >= prev.Score) scoreByID.Set(entry.Seed.ConceptID, { Score: score, FromInRun: true });
    }

    const rankedIDs = Array.from(scoreByID)
        .sort((a, b) => b[1].Score - a[1].Score || a[0].localeCompare(b[0]))
        .slice(0, overfetchK);

    const dbIDsToHydrate = rankedIDs
        .filter(([id, meta]) => !meta.FromInRun && !inRunConceptVectors.has(NormalizeUUID(id)))
        .map(([id]) => id);

    const hydratedByID = new UUIDMap<ExistingGraphConceptSeed>();
    if (dbIDsToHydrate.length > 0 && store?.LoadConceptsByIDs) {
        const hydrated = await store.LoadConceptsByIDs(graphID, dbIDsToHydrate, contextUser, provider);
        for (const seed of hydrated) {
            hydratedByID.Set(seed.ConceptID, seed);
        }
    }

    const candidates: ScoredConceptCandidate[] = [];
    for (const [id, meta] of rankedIDs) {
        const inRun = inRunConceptVectors.get(NormalizeUUID(id));
        const seed = inRun?.Seed ?? hydratedByID.Get(id);
        if (seed) {
            candidates.push({ Seed: seed, Score: meta.Score, FromInRun: inRun !== undefined });
        }
    }
    return candidates;
}

/** Input to {@link QueryGroundingCandidatesByVector}. */
export interface QueryGroundingCandidatesParams {
    readonly Vector: readonly number[];
    readonly GroundingMode: ResolvedGraphOverlayConfig['GroundingMode'];
    readonly TopK: number;
    readonly OverfetchFactor: number;
    readonly MinScore: number;
    readonly Config: CanonEmbeddingConfigResolved;
    readonly GroundingDocuments: readonly ResolvedCanonEntityDocument[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    /** Optional stage/caller logger notified when Canon's grounding index is empty or missing. */
    readonly LogWarning?: (message: string) => void;
}

/** Result of {@link QueryGroundingCandidatesByVector}, including non-silent empty-index reporting (finding 122). */
export interface QueryGroundingCandidatesResult {
    readonly Selected: SchemaGroundingTarget[];
    readonly DroppedCount: number;
    /** True when Canon's grounding vector index has zero indexed rows (or no active grounding docs). */
    readonly IndexEmpty?: boolean;
    /** Non-silent diagnostic warning emitted when `IndexEmpty` is true. */
    readonly WarningMessage?: string;
}

/**
 * Counts how many `MJ: Entity Record Documents` rows exist for `groundingDocs` in `vectorIndexID`.
 * Used by {@link QueryGroundingCandidatesByVector} to distinguish a genuinely empty grounding index
 * from an unrelated chunk (finding 122). Throws on a failed database read.
 */
export async function CountIndexedGroundingRows(
    groundingDocs: readonly Pick<ResolvedCanonEntityDocument, 'ID'>[],
    vectorIndexID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    if (groundingDocs.length === 0) {
        return 0;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const docIDs = groundingDocs.map((d) => d.ID);
    const filter = `${WhereEqual({ VectorIndexID: vectorIndexID })} AND (${WhereAnyOf('EntityDocumentID', docIDs)})`;
    const res = await rv.RunView(
        {
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: filter,
            ResultType: 'count_only',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        const msg = `CountIndexedGroundingRows failed for VectorIndexID '${vectorIndexID}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    return typeof res.TotalRowCount === 'number' ? res.TotalRowCount : (res.RowCount ?? 0);
}

/**
 * Queries Canon's grounding Entity Documents in Canon's vector space using the chunk's stored vector,
 * then applies {@link FilterGroundingTargetsReadableByEveryContentReader} strictly to the returned IDs.
 *
 * When `GroundingMode !== 'none'` and no active grounding documents exist or the vector query returns
 * zero matches against an empty grounding index, logs a clear warning and sets `IndexEmpty: true` /
 * `WarningMessage` rather than silently returning an empty list (finding 122).
 */
export async function QueryGroundingCandidatesByVector(params: QueryGroundingCandidatesParams): Promise<QueryGroundingCandidatesResult> {
    const { Vector: chunkVector, GroundingMode: groundingMode, TopK: topK, OverfetchFactor: overfetchFactor, MinScore: minScore, Config: config, GroundingDocuments: groundingDocs, ContextUser: contextUser, Provider: provider, LogWarning: logWarning } = params;
    if (groundingMode === 'none' || topK <= 0 || chunkVector.length === 0) return { Selected: [], DroppedCount: 0 };

    if (groundingDocs.length === 0) {
        const warning = `Canon grounding search returned 0 candidates for mode '${groundingMode}': no active Canon Grounding Entity Documents were found in 'MJ: Entity Documents'.`;
        LogError(warning);
        logWarning?.(warning);
        return { Selected: [], DroppedCount: 0, IndexEmpty: true, WarningMessage: warning };
    }

    const overfetchK = Math.max(topK, topK * Math.max(1, overfetchFactor));
    const entityNameByDocID = new UUIDMap<SchemaGroundingTarget['EntityName']>();
    for (const doc of groundingDocs) {
        if (isGroundingEntityName(doc.EntityName)) entityNameByDocID.Set(doc.ID, doc.EntityName);
    }

    const response = await config.VectorDB.MetadataFilteredQuery(
        { id: config.IndexName, vector: [...chunkVector], topK: overfetchK, includeMetadata: true, includeValues: false, metadataFilter: { EntityDocumentIDs: groundingDocs.map((d) => d.ID) }, providerConfig: config.ProviderConfig },
        contextUser,
    );
    if (!response.success) throw new Error(`QueryGroundingCandidatesByVector failed on index '${config.IndexName}': ${response.message || 'vector query failed'}`);

    const rawMatches = extractQueryMatches(response.data);
    const candidateRefs: GroundingCandidateRef[] = [];
    const seenKeys = new Set<string>();
    for (const match of rawMatches) {
        const score = typeof match.score === 'number' && Number.isFinite(match.score) ? match.score : 0;
        if (score < minScore) continue;
        const recordID = extractRecordIDFromMatch(match);
        const entityName = extractGroundingEntityName(match, entityNameByDocID);
        if (!recordID || !entityName) continue;
        const key = `${entityName}::${NormalizeUUID(recordID)}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        candidateRefs.push({ EntityName: entityName, RecordID: recordID, Score: score });
    }

    if (candidateRefs.length === 0) {
        if (rawMatches.length === 0) {
            const indexedCount = await CountIndexedGroundingRows(groundingDocs, config.VectorIndex.ID, contextUser, provider);
            if (indexedCount === 0) {
                const docNames = groundingDocs.map((d) => d.Name).join(', ');
                const warning = `Canon grounding vector index '${config.IndexName}' (${config.VectorIndex.ID}) has 0 indexed grounding rows for mode '${groundingMode}' (${docNames}). Sync Canon grounding targets to enable schema/query grounding.`;
                LogError(warning);
                logWarning?.(warning);
                return { Selected: [], DroppedCount: 0, IndexEmpty: true, WarningMessage: warning };
            }
        }
        return { Selected: [], DroppedCount: 0 };
    }

    const readable = await FilterGroundingTargetsReadableByEveryContentReader(candidateRefs, groundingMode, contextUser, provider);
    const selected = readable.slice(0, topK);
    return { Selected: selected, DroppedCount: Math.max(0, readable.length - selected.length) };
}

/** USD cost accounting returned by every Canon embedding call (Findings 130 & 142). */
export interface CanonEmbeddingSpend {
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
}

/** Result of {@link EmbedTextsForCanon} including actual spend / unknown-cost flag (Finding 142). */
export interface CanonBatchEmbeddingResult extends CanonEmbeddingSpend {
    readonly Vectors: number[][];
}

/** Result of {@link EmbedSingleTextForCanon} and {@link SyncConceptVector} including spend (Finding 142). */
export interface CanonSingleEmbeddingResult extends CanonEmbeddingSpend {
    readonly Vector: number[];
}

/** Input to {@link SyncConceptVector}. */
export interface SyncConceptVectorParams {
    readonly GraphID: string;
    readonly Concept: ExistingGraphConceptSeed;
    readonly Status: MJGraphConceptEntity['Status'];
    readonly ExistingVector?: readonly number[] | null;
    readonly Config: CanonEmbeddingConfigResolved;
    readonly CanonConceptsDoc: ResolvedCanonEntityDocument | null;
    readonly InRunConceptVectors: Map<string, InRunConceptVectorEntry>;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
    /** Optional override for embedding text when `ExistingVector` is omitted. */
    readonly EmbedText?: (text: string) => Promise<number[] | CanonSingleEmbeddingResult>;
}

/**
 * Syncs a newly persisted concept into Canon's shared vector index and `MJ: Entity Record Documents`
 * (matching `EntityVectorSyncer`'s exact vector ID and metadata schema) and caches it in
 * `InRunConceptVectors` so subsequent sections of the same run see it immediately.
 * Reuses `ExistingVector` when provided (zero embedding call / zero spend).
 */
export async function SyncConceptVector(params: SyncConceptVectorParams): Promise<CanonSingleEmbeddingResult> {
    const { GraphID: graphID, Concept: concept, Status: status, ExistingVector: existingVector, Config: config, CanonConceptsDoc: canonDoc, InRunConceptVectors: inRunConceptVectors, ContextUser: contextUser, Provider: provider, Signal: signal, EmbedText: embedText } = params;

    let vector: number[];
    let costUSD = 0;
    let costUnknown = false;
    let resolvedTemplate: ResolvedCanonTemplate | null = null;
    if (existingVector && existingVector.length > 0) {
        vector = [...existingVector];
    } else {
        if (!canonDoc) {
            throw new Error(`SyncConceptVector cannot embed concept '${concept.ConceptID}' without an active Canon Graph Concepts Entity Document.`);
        }
        resolvedTemplate = await ResolveCanonTemplateForEntityDocument(canonDoc, contextUser, provider);
        const canonicalTypes = await loadCanonicalConceptTypes(contextUser, provider);
        const documentText = await RenderCanonTemplateText(resolvedTemplate, BuildConceptTemplateData(concept, canonicalTypes), contextUser);
        if (embedText) {
            const embedded = await embedText(documentText);
            if (Array.isArray(embedded)) {
                vector = embedded;
            } else {
                vector = embedded.Vector;
                costUSD = embedded.CostUSD;
                costUnknown = embedded.CostUnknown;
            }
        } else {
            const embedded = await EmbedSingleTextForCanon(documentText, config, contextUser, provider, signal);
            vector = embedded.Vector;
            costUSD = embedded.CostUSD;
            costUnknown = embedded.CostUnknown;
        }
    }

    // Always cache in-run immediately so section i+1 sees section i's concept even before remote indexing settles.
    inRunConceptVectors.set(NormalizeUUID(concept.ConceptID), { Seed: concept, Vector: vector });

    if (!canonDoc) {
        return { Vector: vector, CostUSD: costUSD, CostUnknown: costUnknown };
    }

    const compositeKey = CompositeKey.FromID(concept.ConceptID).ToConcatenatedString(); // first-pk-ok: single PK ID
    const vectorID = BuildEntityDocumentVectorID(canonDoc.ID, concept.ConceptID, canonDoc.VectorIdStrategy);
    const templateContentID = resolvedTemplate?.TemplateContentID ?? (await ResolveActiveTemplateContentID(canonDoc.TemplateID, contextUser, provider));

    const metadata: RecordMetadata = {
        RecordID: compositeKey,
        Entity: 'MJ: Graph Concepts',
        EntityDocumentID: canonDoc.ID,
        ...(templateContentID ? { TemplateID: templateContentID } : {}),
        GraphID: NormalizeUUID(graphID),
        Status: status,
        Name: concept.Name,
        ConceptType: concept.ConceptType,
    };
    const upsertRes = await config.VectorDB.CreateRecords([{ id: vectorID, values: vector, metadata }], config.IndexName, config.ProviderConfig);
    if (!upsertRes.success) throw new Error(`SyncConceptVector vector upsert failed for concept '${concept.ConceptID}': ${upsertRes.message || 'unknown error'}`);

    // Finding 147 privacy: UI role has unrestricted Read on MJ: Entity Record Documents, so Canon Graph Concepts rows ALWAYS store DocumentText = null.
    await UpsertCanonEntityRecordDocument({ EntityID: canonDoc.EntityID, EntityDocumentID: canonDoc.ID, RecordID: concept.ConceptID, DocumentText: null, VectorID: vectorID, Vector: vector, VectorIndexID: config.VectorIndex.ID, ContextUser: contextUser, Provider: provider });
    return { Vector: vector, CostUSD: costUSD, CostUnknown: costUnknown };
}

/** Extracts USD spend or marks `CostUnknown: true` when `AIEmbeddingRunner` returns null/undefined/invalid cost. */
function extractEmbeddingSpend(res: EmbeddingRunResult): CanonEmbeddingSpend {
    const rawCost: number | null | undefined = (res as { Cost?: number | null }).Cost;
    if (typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0) {
        return { CostUSD: rawCost, CostUnknown: false };
    }
    return { CostUSD: 0, CostUnknown: true };
}

/** Embeds a batch of texts through `AIEmbeddingRunner` pinned strictly to Canon's embedding model & dimensions, returning spend telemetry (Finding 142). */
export async function EmbedTextsForCanon(
    texts: readonly string[],
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
    description = 'Canon semantic vector operation',
): Promise<CanonBatchEmbeddingResult> {
    if (texts.length === 0) {
        return { Vectors: [], CostUSD: 0, CostUnknown: false };
    }
    const runner = new AIEmbeddingRunner();
    const res = await runner.RunEmbedding({
        Texts: [...texts],
        PromptID: config.Prompt.ID,
        PromptName: config.Prompt.Name,
        ModelID: config.ModelID,
        Dimensions: config.Dimensions,
        ContextUser: contextUser,
        Provider: provider,
        CancellationToken: signal,
        Description: description,
    });
    if (!res.Success || !Array.isArray(res.Vectors) || res.Vectors.length !== texts.length) {
        throw new Error(
            `Canon embedding call failed: ${res.ErrorMessage ?? `expected ${texts.length} vector(s), got ${res.Vectors?.length ?? 0}`}`,
        );
    }
    for (let i = 0; i < res.Vectors.length; i++) {
        if (!res.Vectors[i] || res.Vectors[i].length === 0) {
            throw new Error(`Canon embedding call returned an empty vector at index ${i}`);
        }
    }
    const spend = extractEmbeddingSpend(res);
    return { Vectors: res.Vectors, CostUSD: spend.CostUSD, CostUnknown: spend.CostUnknown };
}

/** Embeds a single text string through `AIEmbeddingRunner` pinned strictly to Canon's embedding model & dimensions, returning spend telemetry (Finding 142). */
export async function EmbedSingleTextForCanon(
    text: string,
    config: CanonEmbeddingConfigResolved,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    signal?: AbortSignal,
): Promise<CanonSingleEmbeddingResult> {
    const batch = await EmbedTextsForCanon([text], config, contextUser, provider, signal);
    return { Vector: batch.Vectors[0], CostUSD: batch.CostUSD, CostUnknown: batch.CostUnknown };
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

function extractFetchedVectors(raw: unknown, out: Map<string, number[]>): void {
    if (!raw || typeof raw !== 'object') return;
    if (Array.isArray(raw)) {
        for (const item of raw) recordVectorEntry(item, out);
        return;
    }
    const obj = raw as Record<string, unknown>;
    if (obj.records && typeof obj.records === 'object' && !Array.isArray(obj.records)) {
        for (const [id, entry] of Object.entries(obj.records as Record<string, unknown>)) {
            if (!entry || typeof entry !== 'object') continue;
            const rec = entry as { id?: unknown; values?: unknown };
            const values = toNumberArray(rec.values);
            if (!values) continue;
            const resolvedID = typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : id.trim();
            storeVectorKey(resolvedID, values, out);
        }
        return;
    }
    if ('data' in obj && obj.data !== undefined && obj.data !== raw) {
        extractFetchedVectors(obj.data, out);
        return;
    }
    recordVectorEntry(obj, out);
}

function recordVectorEntry(item: unknown, out: Map<string, number[]>): void {
    if (!item || typeof item !== 'object') return;
    const rec = item as { id?: unknown; values?: unknown };
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const values = toNumberArray(rec.values);
    if (id.length > 0 && values) storeVectorKey(id, values, out);
}

function storeVectorKey(id: string, values: number[], out: Map<string, number[]>): void {
    out.set(id, values);
    const lower = id.toLowerCase();
    if (lower !== id) out.set(lower, values);
}

function toNumberArray(val: unknown): number[] | null {
    if (!Array.isArray(val) || val.length === 0) return null;
    const out: number[] = [];
    for (const v of val) {
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        out.push(v);
    }
    return out;
}

function extractQueryMatches(data: unknown): ScoredRecord[] {
    if (!data || typeof data !== 'object') return [];
    const resp = data as Partial<QueryResponse>;
    if (Array.isArray(resp.matches)) return resp.matches;
    return Array.isArray(data) ? (data as ScoredRecord[]) : [];
}

/** Extracts the raw record ID from `match.metadata.RecordID` (handling `ID|<uuid>` CompositeKey strings) or `match.id`. */
export function ExtractRecordIDFromVectorMatch(match: Pick<ScoredRecord, 'id' | 'metadata'>): string | null {
    return extractRecordIDFromMatch(match);
}

function extractRecordIDFromMatch(match: Pick<ScoredRecord, 'id' | 'metadata'>): string | null {
    const metaRecordID = match.metadata?.['RecordID'];
    if (typeof metaRecordID === 'string' && metaRecordID.trim().length > 0) return unwrapCompositeKeyID(metaRecordID.trim());
    if (typeof match.id === 'string' && match.id.trim().length > 0) return unwrapCompositeKeyID(match.id.trim());
    return null;
}

function unwrapCompositeKeyID(raw: string): string {
    const firstPair = raw.split('||')[0] ?? raw;
    const sep = firstPair.indexOf('|');
    return sep >= 0 ? firstPair.substring(sep + 1).trim() : firstPair.trim();
}

function isGroundingEntityName(name: string): name is SchemaGroundingTarget['EntityName'] {
    return (
        name === 'MJ: Entities' ||
        name === 'MJ: Queries' ||
        name === 'MJ: Entity Alternate Base Views' ||
        name === 'MJ: AI Skills' ||
        name === 'MJ: Actions' ||
        name === 'MJ: AI Agents'
    );
}

function extractGroundingEntityName(
    match: Pick<ScoredRecord, 'metadata'>,
    entityNameByDocID: UUIDMap<SchemaGroundingTarget['EntityName']>,
): SchemaGroundingTarget['EntityName'] | null {
    const metaDocID = match.metadata?.['EntityDocumentID'];
    if (typeof metaDocID === 'string' && entityNameByDocID.Has(metaDocID)) return entityNameByDocID.Get(metaDocID) ?? null;
    const metaEntity = match.metadata?.['Entity'] ?? match.metadata?.['EntityName'];
    return typeof metaEntity === 'string' && isGroundingEntityName(metaEntity) ? metaEntity : null;
}

async function loadActiveEntityDocumentsByName(
    names: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonEntityDocument[]> {
    if (names.length === 0) return [];
    const wanted = new Set(names.map((n) => n.trim().toLowerCase()));
    let rows: MJEntityDocumentEntity[] = [];
    try {
        await KnowledgeHubMetadataEngine.Instance.Config(false, contextUser, provider);
        rows = (KnowledgeHubMetadataEngine.Instance.EntityDocuments ?? []).filter(
            (d) => d.Status === 'Active' && wanted.has(d.Name.trim().toLowerCase()),
        );
    } catch (err) {
        LogError(
            `CanonVectorStore: KnowledgeHubMetadataEngine.Config failed while loading Entity Documents [${names.join(', ')}]; falling back to RunView: ` +
                `${err instanceof Error ? err.message : String(err)}`,
        );
        rows = [];
    }

    if (rows.length < names.length) {
        const res = await RunView.FromMetadataProvider(provider).RunView<MJEntityDocumentEntity>(
            { EntityName: 'MJ: Entity Documents', ExtraFilter: `${WhereEqual({ Status: 'Active' })} AND (${WhereAnyOf('Name', names)})`, ResultType: 'simple' },
            contextUser,
        );
        if (!res.Success) {
            const msg = `loadActiveEntityDocumentsByName failed for [${names.join(', ')}]: ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const seen = new UUIDSet(rows.map((r) => r.ID));
        for (const row of res.Results ?? []) {
            if (!seen.Has(row.ID)) {
                rows.push(row);
                seen.Add(row.ID);
            }
        }
    }

    return rows.map((row) => ({
        ID: row.ID,
        Name: row.Name,
        EntityID: row.EntityID,
        EntityName: row.Entity,
        TemplateID: row.TemplateID ?? null,
        VectorIdStrategy: parseVectorIdStrategy(row.Configuration),
    }));
}

function parseVectorIdStrategy(configuration: string | null | undefined): 'hash' | 'recordId' {
    if (!configuration) return 'hash';
    const parsed = SafeJSONParse<{ vectorIdStrategy?: string }>(configuration);
    return parsed?.vectorIdStrategy === 'recordId' ? 'recordId' : 'hash';
}

/** Active `MJ: Template Contents` record resolved for an Entity Document template. */
export interface ResolvedTemplateContent {
    readonly ID: string;
    readonly TemplateText: string | null;
}

/** Resolves the highest-priority active `MJ: Template Contents` ID and `TemplateText` for a template, if any. */
export async function ResolveActiveTemplateContent(
    templateID: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedTemplateContent | null> {
    if (!templateID) return null;
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJTemplateContentEntity, 'ID' | 'IsActive' | 'Priority' | 'TemplateText'>>(
        { EntityName: 'MJ: Template Contents', Fields: ['ID', 'IsActive', 'Priority', 'TemplateText'], ExtraFilter: WhereEqual({ TemplateID: templateID }), OrderBy: 'Priority ASC', ResultType: 'simple' },
        contextUser,
    );
    if (!res.Success) {
        const msg = `ResolveActiveTemplateContent failed for TemplateID '${templateID}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    if (!Array.isArray(res.Results) || res.Results.length === 0) return null;
    const active = res.Results.find((c) => c.IsActive) ?? res.Results[0];
    return active ? { ID: active.ID, TemplateText: active.TemplateText ?? null } : null;
}

/** Resolves the highest-priority active `MJ: Template Contents` ID for a template, if any. */
export async function ResolveActiveTemplateContentID(
    templateID: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    return (await ResolveActiveTemplateContent(templateID, contextUser, provider))?.ID ?? null;
}

/** Input to {@link UpsertCanonEntityRecordDocument}. */
export interface UpsertCanonEntityRecordDocumentParams {
    readonly EntityID: string;
    readonly EntityDocumentID: string;
    readonly RecordID: string;
    /** Rendered text for public metadata rows, or `null` for `Canon Graph Concepts` (Finding 147 privacy). */
    readonly DocumentText: string | null;
    readonly VectorID: string;
    /** Vector values to persist, or `null` when recording a durable embed-failure marker (Finding 121). */
    readonly Vector: readonly number[] | null;
    readonly VectorIndexID: string;
    /** Optional timestamp floor (e.g. `record.__mj_UpdatedAt`) so steady-state freshness checks stay accurate. */
    readonly EntityRecordUpdatedAt?: Date;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}

/** Upserts one `MJ: Entity Record Documents` row; throws on read or save failure (finding 130). */
export async function UpsertCanonEntityRecordDocument(params: UpsertCanonEntityRecordDocumentParams): Promise<void> {
    const existingRes = await RunView.FromMetadataProvider(params.Provider).RunView<MJEntityRecordDocumentEntity>(
        {
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: WhereEqual({ EntityID: params.EntityID, EntityDocumentID: params.EntityDocumentID, RecordID: params.RecordID, VectorIndexID: params.VectorIndexID }),
            ResultType: 'entity_object',
            MaxRows: 1,
            BypassCache: true,
        },
        params.ContextUser,
    );
    if (!existingRes.Success) {
        const msg = `UpsertCanonEntityRecordDocument: lookup failed for RecordID '${params.RecordID}': ${existingRes.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    const erd = existingRes.Results?.[0] ?? (await params.Provider.GetEntityObject<MJEntityRecordDocumentEntity>('MJ: Entity Record Documents', params.ContextUser));
    if (!existingRes.Results?.[0]) erd.NewRecord();
    erd.EntityID = params.EntityID;
    erd.RecordID = params.RecordID;
    erd.DocumentText = params.DocumentText;
    erd.VectorID = params.VectorID;
    if (params.Vector && params.Vector.length > 0) {
        erd.VectorJSON = JSON.stringify(params.Vector);
        erd.VectorBinary = Float32VectorToBase64(params.Vector);
    } else {
        erd.VectorJSON = null;
        erd.VectorBinary = null;
    }
    erd.VectorIndexID = params.VectorIndexID;
    erd.EntityRecordUpdatedAt = params.EntityRecordUpdatedAt ?? new Date();
    erd.EntityDocumentID = params.EntityDocumentID;
    if (!(await erd.Save({ SaveReturnMode: 'datestamps_only' }))) {
        const msg = `UpsertCanonEntityRecordDocument: failed to save MJ: Entity Record Documents for RecordID '${params.RecordID}': ${erd.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
}
