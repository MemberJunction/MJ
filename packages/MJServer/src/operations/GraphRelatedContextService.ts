/**
 * @fileoverview Generalized Related Context discovery & 3-Target Outbound Federation service.
 *
 * Powers `Graph.GetRelatedContext`, `Graph.ConfirmRelatedContext`, `Graph.DismissRelatedContext`,
 * and `Graph.RecordContext` across ALL MemberJunction applications (Unified Inbox, Notetaker,
 * Docs/Artifacts, Record Forms, and Agents):
 *
 * - **Stage 1 — Broad RLS-Scoped Recall:** Queries `SearchEngine.Instance.Search` (Vector +
 *   Full-Text + Entity + Storage + Graph, strictly gated by SQL RLS, FLS, and
 *   `StorageAccessEvaluator`), caller's user-scoped `GraphEngine` subgraph (`Approved` +
 *   `Rejected` dismissal suppression), and active {@link BaseGraphContributor} private recall.
 * - **Stage 2 — Fast Decision Model (`Gemini Decision 2`) Classify & Rerank:** Routes PII-scrubbed
 *   source context and candidate summaries through MJ's `AIDecisionRunner` (`Default Decision` ->
 *   `Gemini Decision 2` Priority 20 -> `Jev` -> `LLM Decision`) using a single batched `Choice`
 *   decision over `SimilarIssue | ReferencedDocument | SameCustomer | GoverningPolicy |
 *   PriorCommitment | Noise`, cleanly dropping `Noise` and synthesizing crisp factual rationales.
 * - **3-Target Outbound Federation (strictly `IsDirected = true` inside caller's user-scoped graph):**
 *   - Target A: Shared Graphs & Governed Canon (`MJ: Graph Concepts`)
 *   - Target B: On-Demand Entity Rows (polymorphic `TargetEntityID + TargetRecordID`)
 *   - Target C: `MJ: Artifacts`, tracked `MJ: Files`, and lightweight `ExternalDocument` pointer
 *     concepts in caller's user graph (`SourcedFrom` -> `MJ: File Storage Accounts`, live-checked
 *     via `StorageAccessEvaluator`).
 *
 * @module @memberjunction/server
 */

import {
    BaseEntity,
    type BaseEntityEvent,
    CompositeKey,
    LogError,
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME,
    EvaluatePersonalGraphAgentBinding,
    GRAPH_FEDERATION_EDGE_TYPES,
    GraphContributorRegistry,
    GraphEngine,
    InboxRejectionApplies,
    IsPersonalUserGraph,
    IsPrivatePersonalEntityName,
    SearchEngineBase,
    type ConfirmRelatedContextInput,
    type ConfirmRelatedContextOutput,
    type DismissRelatedContextInput,
    type DismissRelatedContextOutput,
    type GetRelatedContextInput,
    type GetRelatedContextOutput,
    type GraphContributorQueryContext,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type RecordGraphContextInput,
    type RecordGraphContextOutput,
    type RelatedContextCandidate,
    type RelatedContextEpistemicTier,
    type RelatedContextItem,
    type RelatedContextRelationType,
    type RelatedContextSection,
    type RelatedContextTargetKind,
} from '@memberjunction/core-entities';
import {
    EnsureUserGraphForUser,
    ResolveUserGraphForUser,
    UpsertUserGraphConcept,
    UpsertUserGraphOutboundEdge,
} from '@memberjunction/core-entities-server';
import { AIEngine } from '@memberjunction/aiengine';
import { AIDecisionParams, AIDecisionRunner } from '@memberjunction/ai-prompts';
import type { ChoiceAnswer, ChoiceOption, DecisionQuestion } from '@memberjunction/ai';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { SearchEngine, type SearchParams, type SearchResult, type SearchResultItem } from '@memberjunction/search-engine';
import { FileStorageEngine, StorageAccessEvaluator } from '@memberjunction/storage';
import { BaseSingleton, MJEventType, MJGlobal, EscapeSQLString, IndexByUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const ARTIFACTS_ENTITY = 'MJ: Artifacts';
const FILES_ENTITY = 'MJ: Files';
const FILE_STORAGE_ACCOUNTS_ENTITY = 'MJ: File Storage Accounts';
const DEFAULT_DECISION_PROMPT_NAME = 'Default Decision';
const SOURCED_FROM_EDGE_TYPE = 'SourcedFrom';

const DEFAULT_MAX_RESULTS = 12; // Concise sidebar result count balancing recall and readability
const MAX_RESULTS_CEILING = 30; // Upper bound on returned items per GetRelatedContext request
const STAGE1_SEARCH_OVERFETCH = 24; // Broad Stage 1 candidate pool prior to Stage 2 Decision Model filtering
const STAGE1_PRIVATE_CAP = 8; // Max own-private candidates per contributor merged into Stage 1
const MAX_STAGE2_CANDIDATES = 24; // Caps batched Choice questions per forward pass for sub-second UX
const STAGE2_DECISION_TIMEOUT_MS = 10_000; // Hard latency budget for Decision Model classification
const MIN_NON_NOISE_CONFIDENCE = 0.35; // Drops weak unconfirmed classifications when signal is ambiguous
const CONFIRMED_EDGE_WEIGHT = 1.0; // Locked full weight for user-confirmed outbound federation edges
const DISMISSED_EDGE_WEIGHT = 0.0; // Zero weight persisted on Status = 'Rejected' dismissal edges
const DEFAULT_RECORD_CONTEXT_WEIGHT = 0.85; // High default confidence for explicitly recorded user context
const USER_CACHE_TTL_MS = 60_000; // Short per-user memo window (invalidated immediately on Confirm/Dismiss/Record)
const MAX_USER_CACHE_ENTRIES = 250; // Caps process memory for per-user Related Context cache
const MAX_SNIPPET_CHARS = 280; // Keeps each candidate summary compact for narrow Decision Model state
const MAX_SOURCE_EXCERPT_CHARS = 1200; // Keeps source context bounded for Decision Model forward pass
const EDGE_PAGE_SIZE = 200; // Bound the memory of each decision query while scanning to exhaustion.
type SourceDecision = Pick<MJGraphEdgeEntity,
    'ID' | 'SourceRecordID' | 'EdgeType' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'Status' | 'Weight' | 'Description' | 'Attributes'>;
const SUBGRAPH_HOP_DEPTH = 1; // Direct 1-hop personal memory neighborhood around source/seed nodes
const SUBGRAPH_MAX_NODES = 25; // Bounds personal graph recall pool in Stage 1

/** Ordered Choice options scored by `Gemini Decision 2` in a single forward pass. */
export const RELATED_CONTEXT_CHOICE_OPTIONS: ReadonlyArray<ChoiceOption> = Object.freeze([
    {
        Value: 'SimilarIssue',
        Description: 'A similar incident, support case, customer complaint, operational problem, or closely related prior thread/discussion.',
    },
    {
        Value: 'ReferencedDocument',
        Description: 'A document, specification, report, spreadsheet, slide deck, file, transcript, or artifact directly relevant to the source topic.',
    },
    {
        Value: 'SameCustomer',
        Description: 'A record, deal, order, project, or conversation involving the same customer, organization, account, or stakeholder.',
    },
    {
        Value: 'GoverningPolicy',
        Description: 'A governing business policy, standard, SLA, compliance rule, canon concept, or official procedure that governs this situation.',
    },
    {
        Value: 'PriorCommitment',
        Description: 'A prior promise, follow-up commitment, decision, action item, or agreed milestone made in an earlier message or meeting.',
    },
    {
        Value: 'Noise',
        Description: 'Unrelated, coincidental keyword overlap, generic boilerplate, or not meaningfully useful context for the source.',
    },
]);

/** Verdict returned by Stage 2 Decision Model classification for one candidate. */
export interface RelatedContextDecisionVerdict {
    readonly CandidateKey: string;
    readonly RelationType: RelatedContextRelationType;
    readonly Confidence: number;
    readonly Probabilities?: Record<string, number>;
    readonly Rationale?: string;
}

/** Injectable Stage 2 decision model seam (defaults to `AIDecisionRunner` + `Default Decision` / `Gemini Decision 2`). */
export type RelatedContextDecisionExecutor = (params: {
    SourceContext: GraphContributorQueryContext;
    Candidates: readonly RelatedContextCandidate[];
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}) => Promise<{
    ModelUsed: string | null;
    Verdicts: Map<string, RelatedContextDecisionVerdict>;
}>;

/** Injectable Stage 1 SearchEngine seam (defaults to `SearchEngine.Instance.Search`). */
export type RelatedContextSearchExecutor = (
    params: SearchParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
) => Promise<SearchResult>;

interface CachedRelatedContextEntry {
    readonly ExpiresAt: number;
    readonly UserID: string;
    readonly ProviderKey: string;
    readonly Output: GetRelatedContextOutput;
    /** Server-only unredacted storage object/path authorization keys keyed by `RelatedContextItem.Key`. */
    readonly RawStorageAuthKeysByItemKey: ReadonlyMap<string, readonly string[]>;
}

interface ConceptGraphMeta {
    readonly GraphID: string | null;
    readonly ExternalDoc: ExternalDocPointerSpec | null;
}

interface StoredSourceEdgeSummary {
    readonly EdgeID: string;
    readonly TargetKey: string;
    readonly TargetEntityID: string;
    readonly TargetRecordID: string;
    readonly EdgeTypeName: string;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly Weight: number;
    readonly Rationale: string | null;
    readonly StorageAccountID: string | null;
    readonly StorageObjectID: string | null;
    readonly StoragePath: string | null;
}

interface ExternalDocPointerSpec {
    readonly storageAccountId: string;
    readonly storageObjectId: string;
    readonly storagePath?: string | null;
    readonly contentType?: string | null;
    readonly title?: string | null;
}

const VALID_RELATION_TYPES = new Set<string>([
    'SimilarIssue',
    'ReferencedDocument',
    'SameCustomer',
    'GoverningPolicy',
    'PriorCommitment',
    'ConfirmedRelated',
    'CandidateRelated',
    'Noise',
]);

/** Explicit allow-list of relation edge types permitted on `ConfirmRelatedContext` (excludes Noise & CandidateRelated). */
const CONFIRMABLE_EDGE_TYPES = new Set<string>([
    'SimilarIssue',
    'ReferencedDocument',
    'SameCustomer',
    'GoverningPolicy',
    'PriorCommitment',
    'ConfirmedRelated',
    'ExternalDocument',
]);

/** Allow-list of edge statuses accepted by `RecordContext` (`Rejected` must go through `DismissRelatedContext`). */
const RECORDABLE_EDGE_STATUSES = new Set<MJGraphEdgeEntity['Status']>(['Approved', 'Proposed']);

/**
 * Canonical deduplication key for a related-context target (handles both entity rows and
 * untracked external storage files uniformly).
 */
export function BuildRelatedContextCandidateKey(candidate: {
    EntityName: string;
    RecordID: string;
    TargetKind?: RelatedContextTargetKind;
    StorageAccountID?: string | null;
    StorageObjectID?: string | null;
}): string {
    if (
        candidate.TargetKind === 'ExternalStorageFile' &&
        candidate.StorageAccountID?.trim() &&
        candidate.StorageObjectID?.trim()
    ) {
        return `storage|${NormalizeUUID(candidate.StorageAccountID)}|${candidate.StorageObjectID.trim().toLowerCase()}`;
    }
    return `${candidate.EntityName.trim().toLowerCase()}|${candidate.RecordID.trim().toLowerCase()}`;
}

/** Maps a classified `RelationType` + `TargetKind` to its canonical UI presentation section. */
export function MapRelationToSection(
    relationType: Exclude<RelatedContextRelationType, 'Noise'>,
    targetKind: RelatedContextTargetKind,
): RelatedContextSection {
    if (targetKind === 'PersonalMemory') {
        return 'PersonalMemory';
    }
    if (relationType === 'GoverningPolicy' || targetKind === 'CanonConcept') {
        return 'PoliciesAndCanon';
    }
    if (
        relationType === 'ReferencedDocument' ||
        targetKind === 'Artifact' ||
        targetKind === 'TrackedFile' ||
        targetKind === 'ExternalStorageFile'
    ) {
        return 'RelatedDocsAndStorage';
    }
    if (relationType === 'PriorCommitment') {
        return 'PersonalMemory';
    }
    return 'SimilarIssues';
}

/** Maps `TargetKind` to its epistemic provenance badge. */
export function MapTargetKindToEpistemicTier(targetKind: RelatedContextTargetKind): RelatedContextEpistemicTier {
    switch (targetKind) {
        case 'CanonConcept':
            return 'GovernedCanon';
        case 'PersonalMemory':
            return 'PersonalMemory';
        case 'OwnPrivateItem':
            return 'OwnItem';
        default:
            return 'SharedRecord';
    }
}

/** Builds a concise, grounded 1-line rationale from the Decision Model verdict & candidate provenance. */
export function FormatDecisionRationale(
    relationType: Exclude<RelatedContextRelationType, 'Noise'>,
    confidence: number,
    candidate: RelatedContextCandidate,
): string {
    const pct = Math.round(Math.max(0, Math.min(1, confidence)) * 100);
    const labelMap: Record<Exclude<RelatedContextRelationType, 'Noise'>, string> = {
        SimilarIssue: 'Similar issue',
        ReferencedDocument: 'Referenced document',
        SameCustomer: 'Same customer context',
        GoverningPolicy: 'Governing policy',
        PriorCommitment: 'Prior commitment',
        ConfirmedRelated: 'Confirmed link',
        CandidateRelated: 'Related context',
    };
    const prefix = `${labelMap[relationType]} (${pct}% match)`;
    if (candidate.GraphName?.trim()) {
        return `${prefix} from ${candidate.GraphName.trim()}.`;
    }
    if (candidate.StoragePath?.trim()) {
        return `${prefix} in storage: ${candidate.StoragePath.trim()}.`;
    }
    const cleanSnippet = candidate.Snippet.replace(/\s+/g, ' ').trim();
    if (cleanSnippet.length > 0) {
        const truncated = cleanSnippet.length > 110 ? `${cleanSnippet.slice(0, 107)}...` : cleanSnippet;
        return `${prefix} — ${truncated}`;
    }
    return `${prefix} (${candidate.EntityDisplayName || candidate.EntityName}).`;
}

/**
 * Generalized Related Context & 3-Target Outbound Federation server service (`BaseSingleton`).
 */
export class GraphRelatedContextService extends BaseSingleton<GraphRelatedContextService> {
    private readonly piiEngine = new PIIProtectionEngine();
    private readonly userCache = new Map<string, CachedRelatedContextEntry>();
    private readonly userCacheGeneration = new Map<string, number>();
    private readonly providerIds = new WeakMap<IMetadataProvider, number>();
    /** Server-only map from candidate object -> raw (unredacted) storage object/path authorization keys. */
    private readonly rawStorageKeysByCandidate = new WeakMap<RelatedContextCandidate, readonly string[]>();
    private nextProviderSeq = 1;
    private customDecisionExecutor: RelatedContextDecisionExecutor | null = null;
    private customSearchExecutor: RelatedContextSearchExecutor | null = null;

    public constructor() {
        super();
        // Other contributors (including Inbox feedback) write through UserScopedGraphService.
        // Observe their committed edge changes too, including invalidating in-flight responses.
        MJGlobal.Instance.GetEventListener().subscribe(event => {
            if (event?.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) return;
            const change = event.args as BaseEntityEvent;
            if (change?.type !== 'save' && change?.type !== 'delete') return;
            const entity = change.baseEntity;
            if ((change.entityName ?? entity?.EntityInfo?.Name) === GRAPH_EDGES_ENTITY && entity?.ContextCurrentUser?.ID) {
                this.InvalidateUserCache(entity.ContextCurrentUser.ID);
            }
        });
    }

    public static get Instance(): GraphRelatedContextService {
        return GraphRelatedContextService.getInstance<GraphRelatedContextService>();
    }

    /** Installs a deterministic Stage 2 decision executor (primarily for isolated tests; pass `null` to restore default). */
    public SetDecisionExecutorForTesting(executor: RelatedContextDecisionExecutor | null): void {
        this.customDecisionExecutor = executor;
    }

    /** Installs a deterministic Stage 1 SearchEngine executor (primarily for isolated tests; pass `null` to restore default). */
    public SetSearchExecutorForTesting(executor: RelatedContextSearchExecutor | null): void {
        this.customSearchExecutor = executor;
    }

    /** Invalidates every cached `GetRelatedContext` response belonging strictly to `userId` and bumps the user generation counter. */
    public InvalidateUserCache(userId: string): void {
        if (!userId?.trim()) {
            return;
        }
        const norm = NormalizeUUID(userId);
        this.userCacheGeneration.set(norm, (this.userCacheGeneration.get(norm) ?? 0) + 1);
        for (const [key, entry] of this.userCache.entries()) {
            if (UUIDsEqual(entry.UserID, userId)) {
                this.userCache.delete(key);
            }
        }
    }

    /** Clears the entire in-memory Related Context cache (tests only). */
    public ClearCache(): void {
        this.userCache.clear();
        this.userCacheGeneration.clear();
    }

    /**
     * Executes Stage 1 broad RLS-scoped recall + Stage 2 Decision Model (`Gemini Decision 2`)
     * classification & noise filtering for any source record.
     */
    public async GetRelatedContext(
        input: GetRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GetRelatedContextOutput> {
        const startedAt = Date.now();
        const sourceEntity = input.SourceEntityName?.trim() ?? '';
        const sourceRecordId = input.SourceRecordID?.trim() ?? '';
        if (!user?.ID || user.IsActive === false) {
            return this.buildFailedGetOutput(sourceEntity, sourceRecordId, startedAt, 'Authenticated active user required.');
        }
        if (!sourceEntity || !sourceRecordId) {
            return this.buildFailedGetOutput(sourceEntity, sourceRecordId, startedAt, 'SourceEntityName and SourceRecordID are required.');
        }

        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'read');
        if (!binding.Allowed) {
            return this.buildFailedGetOutput(
                sourceEntity,
                sourceRecordId,
                startedAt,
                binding.Reason ?? 'Agent is not authorized to read user Personal Graph context.',
            );
        }

        const maxResults = this.clampMaxResults(input.MaxResults);
        const providerKey = this.getProviderCacheKey(provider);
        const startGen = this.getUserCacheGeneration(user.ID);
        const cacheKey = this.buildUserCacheKey(providerKey, user.ID, input, maxResults);
        if (!input.BypassCache) {
            const cachedEntry = this.readUserCacheEntry(cacheKey, providerKey, user.ID);
            if (cachedEntry) {
                // Re-verify live storage access using unredacted server-side auth keys so revoked accounts/files vanish immediately.
                const liveItems = await this.filterRevokedStorageItems(
                    cachedEntry.Output.Items,
                    cachedEntry.RawStorageAuthKeysByItemKey,
                    provider,
                    user,
                );
                return { ...cachedEntry.Output, Items: liveItems, FromCache: true, ElapsedMs: Date.now() - startedAt };
            }
        }

        const sourceCtx = await this.extractSourceContext(input, provider, user);
        if (!sourceCtx) {
            return this.buildFailedGetOutput(
                sourceEntity,
                sourceRecordId,
                startedAt,
                `Source record '${sourceEntity}:${sourceRecordId}' not found or not readable by caller.`,
            );
        }

        const userGraph = await ResolveUserGraphForUser(provider, user);
        const edgeState = userGraph
            ? await this.loadSourceEdgeState(provider, user, userGraph.ID, sourceCtx.Source.EntityName, sourceCtx.Source.RecordID)
            : { ApprovedByKey: new Map<string, StoredSourceEdgeSummary>(), RejectedKeys: new Set<string>() };

        const stage1 = await this.gatherStage1Candidates(
            sourceCtx,
            userGraph?.ID ?? null,
            edgeState,
            input,
            provider,
            user,
        );

        if (stage1.length === 0) {
            const emptyOut: GetRelatedContextOutput = {
                Success: true,
                SourceEntityName: sourceCtx.Source.EntityName,
                SourceRecordID: sourceCtx.Source.RecordID,
                UserGraphID: userGraph?.ID ?? null,
                Items: [],
                FilteredNoiseCount: 0,
                ClassifierModelUsed: null,
                ElapsedMs: Date.now() - startedAt,
                FromCache: false,
            };
            this.writeUserCache(cacheKey, providerKey, user.ID, startGen, emptyOut, new Map());
            return emptyOut;
        }

        const classified = await this.classifyAndRankCandidates(
            sourceCtx,
            stage1,
            edgeState.ApprovedByKey,
            maxResults,
            provider,
            user,
        );

        const rawStorageAuthKeysByItemKey = new Map<string, readonly string[]>();
        for (const cand of stage1) {
            const rawKeys = this.rawStorageKeysByCandidate.get(cand);
            if (rawKeys && rawKeys.length > 0) {
                rawStorageAuthKeysByItemKey.set(BuildRelatedContextCandidateKey(cand), rawKeys);
            }
        }

        const output: GetRelatedContextOutput = {
            Success: classified.ClassifierSucceeded,
            SourceEntityName: sourceCtx.Source.EntityName,
            SourceRecordID: sourceCtx.Source.RecordID,
            UserGraphID: userGraph?.ID ?? null,
            Items: classified.Items,
            FilteredNoiseCount: classified.FilteredNoiseCount,
            ClassifierModelUsed: classified.ModelUsed,
            ElapsedMs: Date.now() - startedAt,
            FromCache: false,
            ...(classified.ErrorMessage ? { ErrorMessage: classified.ErrorMessage } : {}),
        };
        // Never cache degraded output when Stage 2 classification failed.
        if (classified.ClassifierSucceeded) {
            this.writeUserCache(cacheKey, providerKey, user.ID, startGen, output, rawStorageAuthKeysByItemKey);
        }
        return output;
    }

    /**
     * Promotes a related-context suggestion to a locked directed `Status = 'Approved'`, `Weight = 1.0`
     * edge inside the caller's user-scoped graph (creating a lightweight `ExternalDocument` pointer
     * concept + `SourcedFrom` edge for untracked cloud storage files after live `StorageAccessEvaluator` check).
     */
    public async ConfirmRelatedContext(
        input: ConfirmRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<ConfirmRelatedContextOutput> {
        if (!user?.ID || user.IsActive === false) {
            return { Success: false, GraphID: null, EdgeID: null, EdgeTypeName: null, Weight: 0, Status: null, ErrorMessage: 'Authenticated active user required.' };
        }
        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'write');
        if (!binding.Allowed) {
            return {
                Success: false,
                GraphID: null,
                EdgeID: null,
                EdgeTypeName: null,
                Weight: 0,
                Status: null,
                ErrorMessage: binding.Reason ?? 'Agent is not authorized to write to user Personal Graph.',
            };
        }

        const sourceOk = await this.verifyLiveEntityRecordReadable(provider, user, input.SourceEntityName, input.SourceRecordID);
        if (!sourceOk) {
            return { Success: false, GraphID: null, EdgeID: null, EdgeTypeName: null, Weight: 0, Status: null, ErrorMessage: 'Source record not found or not readable.' };
        }

        const resolvedStorageAccountId = input.TargetKind === 'ExternalStorageFile' ? (input.StorageAccountID?.trim() ?? '') : null;
        const resolvedStorageObjectId =
            input.TargetKind === 'ExternalStorageFile'
                ? (input.StorageObjectID?.trim() || input.TargetRecordID.trim())
                : null;

        const targetAccess = await this.verifyLiveTargetReadable(provider, user, {
            ...input,
            StorageAccountID: resolvedStorageAccountId ?? undefined,
            StorageObjectID: resolvedStorageObjectId ?? undefined,
        });
        if (!targetAccess.Allowed) {
            return { Success: false, GraphID: null, EdgeID: null, EdgeTypeName: null, Weight: 0, Status: null, ErrorMessage: targetAccess.Reason ?? 'Target is not readable by caller.' };
        }

        const provisioned = await EnsureUserGraphForUser(provider, user);
        if (!provisioned.Graph) {
            return { Success: false, GraphID: null, EdgeID: null, EdgeTypeName: null, Weight: 0, Status: null, ErrorMessage: provisioned.ErrorMessage ?? 'Failed provisioning user graph.' };
        }
        const graphId = provisioned.Graph.ID;

        let targetEntityName = input.TargetEntityName.trim();
        let targetRecordId = input.TargetRecordID.trim();
        let pointerConceptId: string | null = null;

        if (input.TargetKind === 'ExternalStorageFile') {
            const pointerRes = await this.ensureExternalDocumentPointerConcept(provider, user, graphId, {
                Title: input.Title?.trim() || input.StoragePath?.trim() || resolvedStorageObjectId || 'External Document',
                StorageAccountID: resolvedStorageAccountId ?? '',
                StorageObjectID: resolvedStorageObjectId ?? '',
                StoragePath: input.StoragePath ?? null,
                StorageContentType: input.StorageContentType ?? null,
            });
            if (!pointerRes.ConceptID) {
                return { Success: false, GraphID: graphId, EdgeID: null, EdgeTypeName: null, Weight: 0, Status: null, ErrorMessage: pointerRes.ErrorMessage ?? 'Failed creating ExternalDocument pointer concept.' };
            }
            pointerConceptId = pointerRes.ConceptID;
            targetEntityName = GRAPH_CONCEPTS_ENTITY;
            targetRecordId = pointerRes.ConceptID;
        }

        const chosenEdgeType = this.resolveConfirmedEdgeTypeName(input.EdgeTypeName, input.TargetKind);

        // Upsert the new Approved edge FIRST, then delete competing edges (excluding the new EdgeID)
        // so an upsert failure never destroys prior state.
        const edgeRes = await UpsertUserGraphOutboundEdge(provider, user, graphId, {
            SourceEntityName: input.SourceEntityName.trim(),
            SourceRecordID: input.SourceRecordID.trim(),
            TargetEntityName: targetEntityName,
            TargetRecordID: targetRecordId,
            EdgeTypeName: chosenEdgeType,
            Description: input.Rationale?.trim() || `Confirmed ${chosenEdgeType} link`,
            Weight: CONFIRMED_EDGE_WEIGHT,
            Confidence: typeof input.Confidence === 'number' ? Math.max(0, Math.min(1, input.Confidence)) : 1,
            Origin: 'Declared',
            Status: 'Approved',
            UpsertExisting: true,
            Attributes: {
                approvalMode: 'Person',
                confirmedAt: new Date().toISOString(),
                targetKind: input.TargetKind,
                rationale: input.Rationale?.trim() || null,
                contributorKey: input.ContributorKey ?? null,
                sourceLanes: input.SourceLanes ?? [],
                storageAccountId: resolvedStorageAccountId,
                storageObjectId: resolvedStorageObjectId,
                storagePath: input.StoragePath ?? null,
            },
        });

        if (!edgeRes.EdgeID) {
            return { Success: false, GraphID: graphId, EdgeID: null, EdgeTypeName: chosenEdgeType, PointerConceptID: pointerConceptId, Weight: 0, Status: null, ErrorMessage: edgeRes.ErrorMessage ?? 'Failed saving confirmed edge.' };
        }

        await this.deleteCompetingEdgesForPair(
            provider,
            user,
            graphId,
            input.SourceEntityName,
            input.SourceRecordID,
            targetEntityName,
            targetRecordId,
            edgeRes.EdgeID,
        );
        // Also remove any prior storage-targeted dismissal edge (when dismissing before a pointer existed).
        if (input.TargetKind === 'ExternalStorageFile' && resolvedStorageObjectId) {
            await this.deleteCompetingEdgesForPair(
                provider,
                user,
                graphId,
                input.SourceEntityName,
                input.SourceRecordID,
                FILE_STORAGE_ACCOUNTS_ENTITY,
                resolvedStorageObjectId,
                edgeRes.EdgeID,
            );
        }

        this.InvalidateUserCache(user.ID);
        return {
            Success: true,
            GraphID: graphId,
            EdgeID: edgeRes.EdgeID,
            EdgeTypeName: chosenEdgeType,
            PointerConceptID: pointerConceptId,
            Weight: CONFIRMED_EDGE_WEIGHT,
            Status: 'Approved',
        };
    }

    /**
     * Persists a `Status = 'Rejected'`, `Weight = 0.0` suppression edge inside the caller's
     * user-scoped graph so future `GetRelatedContext` calls unconditionally exclude the target.
     */
    public async DismissRelatedContext(
        input: DismissRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<DismissRelatedContextOutput> {
        if (!user?.ID || user.IsActive === false) {
            return { Success: false, GraphID: null, EdgeID: null, Status: null, ErrorMessage: 'Authenticated active user required.' };
        }
        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'write');
        if (!binding.Allowed) {
            return {
                Success: false,
                GraphID: null,
                EdgeID: null,
                Status: null,
                ErrorMessage: binding.Reason ?? 'Agent is not authorized to write to user Personal Graph.',
            };
        }

        const sourceOk = await this.verifyLiveEntityRecordReadable(provider, user, input.SourceEntityName, input.SourceRecordID);
        if (!sourceOk) {
            return { Success: false, GraphID: null, EdgeID: null, Status: null, ErrorMessage: 'Source record not found or not readable.' };
        }

        const provisioned = await EnsureUserGraphForUser(provider, user);
        if (!provisioned.Graph) {
            return { Success: false, GraphID: null, EdgeID: null, Status: null, ErrorMessage: provisioned.ErrorMessage ?? 'Failed provisioning user graph.' };
        }
        const graphId = provisioned.Graph.ID;

        const resolvedStorageAccountId = input.TargetKind === 'ExternalStorageFile' ? (input.StorageAccountID?.trim() || null) : null;
        const resolvedStorageObjectId =
            input.TargetKind === 'ExternalStorageFile'
                ? (input.StorageObjectID?.trim() || input.TargetRecordID.trim() || null)
                : null;
        if (input.TargetKind === 'ExternalStorageFile' && (!resolvedStorageAccountId || !resolvedStorageObjectId)) {
            return {
                Success: false,
                GraphID: graphId,
                EdgeID: null,
                Status: null,
                ErrorMessage: 'StorageAccountID and StorageObjectID (or TargetRecordID) are required when dismissing an ExternalStorageFile target.',
            };
        }

        let targetEntityName = input.TargetEntityName.trim();
        let targetRecordId = input.TargetRecordID.trim();
        let existingPointerConceptId: string | null = null;
        if (input.TargetKind === 'ExternalStorageFile' && resolvedStorageAccountId && resolvedStorageObjectId) {
            // Look up an EXISTING pointer concept rather than creating a new Approved concept + SourcedFrom edge just to record a dismissal.
            existingPointerConceptId = await this.findExistingExternalDocumentPointerConcept(
                provider,
                user,
                graphId,
                resolvedStorageAccountId,
                resolvedStorageObjectId,
            );
            if (existingPointerConceptId) {
                targetEntityName = GRAPH_CONCEPTS_ENTITY;
                targetRecordId = existingPointerConceptId;
            } else {
                targetEntityName = FILE_STORAGE_ACCOUNTS_ENTITY;
                targetRecordId = resolvedStorageObjectId;
            }
        }

        // Upsert the Rejected edge FIRST, then delete competing Approved edges (excluding the new Rejected edge ID).
        const edgeRes = await UpsertUserGraphOutboundEdge(provider, user, graphId, {
            SourceEntityName: input.SourceEntityName.trim(),
            SourceRecordID: input.SourceRecordID.trim(),
            TargetEntityName: targetEntityName,
            TargetRecordID: targetRecordId,
            EdgeTypeName: GRAPH_FEDERATION_EDGE_TYPES.CandidateRelated,
            Description: input.Reason?.trim() || 'Dismissed by user',
            Weight: DISMISSED_EDGE_WEIGHT,
            Confidence: 0,
            Origin: 'Declared',
            Status: 'Rejected',
            UpsertExisting: true,
            Attributes: {
                approvalMode: 'Person',
                dismissedAt: new Date().toISOString(),
                reason: input.Reason?.trim() || null,
                targetKind: input.TargetKind ?? null,
                contributorKey: input.ContributorKey ?? null,
                storageAccountId: resolvedStorageAccountId,
                storageObjectId: resolvedStorageObjectId,
                storagePath: input.StoragePath ?? null,
            },
        });

        if (!edgeRes.EdgeID) {
            return { Success: false, GraphID: graphId, EdgeID: null, Status: null, ErrorMessage: edgeRes.ErrorMessage ?? 'Failed persisting dismissal.' };
        }

        await this.deleteCompetingEdgesForPair(
            provider,
            user,
            graphId,
            input.SourceEntityName,
            input.SourceRecordID,
            targetEntityName,
            targetRecordId,
            edgeRes.EdgeID,
        );

        this.InvalidateUserCache(user.ID);
        return { Success: true, GraphID: graphId, EdgeID: edgeRes.EdgeID, Status: 'Rejected' };
    }

    /**
     * Generalized user-scoped context recorder (`Graph.RecordContext`), provisioning the caller's
     * user graph and recording a concept and/or directed outbound edge.
     */
    public async RecordContext(
        input: RecordGraphContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordGraphContextOutput> {
        if (!user?.ID || user.IsActive === false) {
            return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: 'Authenticated active user required.' };
        }
        const binding = await EvaluatePersonalGraphAgentBinding(provider, user, 'write');
        if (!binding.Allowed) {
            return {
                Success: false,
                GraphID: null,
                ConceptID: null,
                EdgeID: null,
                ErrorMessage: binding.Reason ?? 'Agent is not authorized to write to user Personal Graph.',
            };
        }
        const hasConcept = Boolean(input.ConceptName?.trim());
        const hasTarget = Boolean(input.TargetEntityName?.trim() && input.TargetRecordID?.trim());
        const hasSourcePair = Boolean(input.SourceEntityName?.trim() && input.SourceRecordID?.trim());
        if (!hasConcept && !hasTarget) {
            return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: 'Provide ConceptName and/or TargetEntityName + TargetRecordID.' };
        }
        if (hasTarget && !hasConcept && !hasSourcePair) {
            return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: 'Creating an edge requires either ConceptName or SourceEntityName + SourceRecordID.' };
        }
        if (hasSourcePair) {
            const sourceOk = await this.verifyLiveEntityRecordReadable(provider, user, input.SourceEntityName!, input.SourceRecordID!);
            if (!sourceOk) {
                return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: 'Source record not found or not readable by caller.' };
            }
        }
        const safeStatus: MJGraphEdgeEntity['Status'] =
            input.Status && RECORDABLE_EDGE_STATUSES.has(input.Status) ? input.Status : 'Approved';
        if (input.Status && !RECORDABLE_EDGE_STATUSES.has(input.Status)) {
            return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: `Unsupported Status '${input.Status}' for RecordContext. Use Approved or Proposed.` };
        }

        const provisioned = await EnsureUserGraphForUser(provider, user);
        if (!provisioned.Graph) {
            return { Success: false, GraphID: null, ConceptID: null, EdgeID: null, ErrorMessage: provisioned.ErrorMessage ?? 'Failed provisioning user graph.' };
        }
        const graphId = provisioned.Graph.ID;

        let conceptId: string | null = null;
        if (hasConcept) {
            const cRes = await UpsertUserGraphConcept(provider, user, graphId, {
                Name: input.ConceptName!,
                Description: input.ConceptDescription,
                ConceptTypeName: input.ConceptTypeName,
                Specification: input.Specification,
                Synonyms: input.Synonyms,
            });
            if (!cRes.ConceptID) {
                return { Success: false, GraphID: graphId, ConceptID: null, EdgeID: null, ErrorMessage: cRes.ErrorMessage ?? 'Failed saving concept.' };
            }
            conceptId = cRes.ConceptID;
        }

        let edgeId: string | null = null;
        if (hasTarget) {
            const targetOk = await this.verifyLiveEntityRecordReadable(provider, user, input.TargetEntityName!, input.TargetRecordID!);
            if (!targetOk) {
                return { Success: false, GraphID: graphId, ConceptID: conceptId, EdgeID: null, ErrorMessage: 'Target record not found or not readable by caller.' };
            }
            const eRes = await UpsertUserGraphOutboundEdge(provider, user, graphId, {
                SourceEntityName: hasSourcePair ? input.SourceEntityName!.trim() : undefined,
                SourceRecordID: hasSourcePair ? input.SourceRecordID!.trim() : undefined,
                SourceConceptID: conceptId,
                TargetEntityName: input.TargetEntityName!.trim(),
                TargetRecordID: input.TargetRecordID!.trim(),
                EdgeTypeName: input.EdgeTypeName?.trim() || 'Mentions',
                Description: input.EdgeDescription ?? input.ConceptDescription ?? null,
                Weight: input.Weight ?? DEFAULT_RECORD_CONTEXT_WEIGHT,
                Confidence: input.Confidence ?? null,
                Origin: 'Declared',
                Status: safeStatus,
                Attributes: input.Attributes ?? null,
                UpsertExisting: true,
            });
            if (!eRes.EdgeID) {
                return { Success: false, GraphID: graphId, ConceptID: conceptId, EdgeID: null, ErrorMessage: eRes.ErrorMessage ?? 'Failed saving edge.' };
            }
            edgeId = eRes.EdgeID;
        }

        this.InvalidateUserCache(user.ID);
        return { Success: true, GraphID: graphId, ConceptID: conceptId, EdgeID: edgeId };
    }

    private async extractSourceContext(
        input: GetRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GraphContributorQueryContext | null> {
        const cleanEntity = input.SourceEntityName.trim();
        const cleanEntityLower = cleanEntity.toLowerCase();
        let contributor = null;
        if (input.ContributorKey?.trim()) {
            const requested = GraphContributorRegistry.Instance.GetContributor(input.ContributorKey);
            if (!requested) {
                return null;
            }
            // Reject client-supplied ContributorKey mismatching SourceEntityName (prevents contributor confusion).
            const supportsEntity = requested.SourceEntityNames.some(
                (n) => n.trim().toLowerCase() === cleanEntityLower,
            );
            if (!supportsEntity) {
                return null;
            }
            contributor = requested;
        } else {
            contributor = GraphContributorRegistry.Instance.GetContributorsForEntity(cleanEntity)[0] ?? null;
        }

        let extracted: GraphContributorQueryContext | null = null;
        if (contributor) {
            extracted = await contributor.ExtractQueryContext(
                { EntityName: cleanEntity, RecordID: input.SourceRecordID.trim() },
                user,
                provider,
            );
        } else {
            extracted = await this.extractGenericEntityContext(cleanEntity, input.SourceRecordID.trim(), provider, user);
        }
        if (!extracted) {
            return null;
        }

        const override = input.QueryOverride?.trim();
        if (!override) {
            return extracted;
        }
        const safeOverride = await this.redactPii(override);
        return {
            ...extracted,
            SemanticQuery: safeOverride,
            LexicalQuery: safeOverride,
        };
    }

    private async extractGenericEntityContext(
        entityName: string,
        recordId: string,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GraphContributorQueryContext | null> {
        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo || entityInfo.PrimaryKeys.length === 0 || !recordId.trim()) {
            return null;
        }
        const key = CompositeKey.FromURLSegment(entityInfo, recordId.trim());
        const whereClause = key.HasValue ? key.ToWhereClause() : '';
        if (!whereClause) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: whereClause,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        const row = res.Success ? res.Results[0] : undefined;
        if (!row) {
            return null;
        }
        const rawTitle = this.extractBestRowTitle(row, entityInfo) || `${entityInfo.DisplayNameOrName} ${recordId}`;
        const rawExcerpt = this.extractBestRowExcerpt(row, entityInfo);
        // Redact FULL strings BEFORE truncating so boundary cuts never split PII tokens.
        const [safeTitle, safeExcerptFull] = await Promise.all([this.redactPii(rawTitle), this.redactPii(rawExcerpt)]);
        const safeExcerpt = safeExcerptFull.slice(0, MAX_SOURCE_EXCERPT_CHARS);
        const combined = `${safeTitle} ${safeExcerpt}`.trim().slice(0, MAX_SOURCE_EXCERPT_CHARS);
        return {
            ContributorKey: 'GenericEntity',
            Source: { EntityName: entityInfo.Name, RecordID: recordId, EntityID: entityInfo.ID },
            Title: safeTitle,
            SemanticQuery: combined,
            LexicalQuery: safeTitle,
            Excerpt: safeExcerpt,
            SeedNodes: [{ EntityName: entityInfo.Name, RecordID: recordId }],
            AlreadyLinkedKeys: [],
        };
    }

    private async gatherStage1Candidates(
        sourceCtx: GraphContributorQueryContext,
        userGraphId: string | null,
        edgeState: {
            ApprovedByKey: Map<string, StoredSourceEdgeSummary>;
            RejectedKeys: Set<string>;
        },
        input: GetRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        const excludedKeys = new Set<string>([
            BuildRelatedContextCandidateKey(sourceCtx.Source),
            ...sourceCtx.AlreadyLinkedKeys.map((k) => k.trim().toLowerCase()),
            ...(input.ExcludeLinkedKeys ?? []).map((k) => k.trim().toLowerCase()),
        ]);

        // A connected pointer excludes the storage lane too, even when recall returns only the object.
        for (const [key, edge] of edgeState.ApprovedByKey) {
            if (excludedKeys.has(key)) excludedKeys.add(edge.TargetKey);
        }

        const [searchCandidates, personalCandidates, privateCandidates] = await Promise.all([
            this.recallFromUniversalSearch(sourceCtx, provider, user),
            input.IncludePersonalMemory !== false && userGraphId
                ? this.recallFromUserGraph(sourceCtx, userGraphId, provider, user)
                : Promise.resolve([]),
            this.recallFromContributors(sourceCtx, provider, user),
        ]);

        const combined = [...personalCandidates, ...searchCandidates, ...privateCandidates];
        const storageVerified = await this.filterRevokedStorageCandidates(combined, provider, user);
        const deduped = new Map<string, RelatedContextCandidate>();
        const seenApprovedEdgeIds = new Set<string>();

        for (const cand of storageVerified) {
            const key = BuildRelatedContextCandidateKey(cand);
            if (excludedKeys.has(key) || edgeState.RejectedKeys.has(key)) {
                continue;
            }
            const approved = edgeState.ApprovedByKey.get(key);
            if (approved && (edgeState.RejectedKeys.has(approved.TargetKey) || excludedKeys.has(approved.TargetKey))) {
                continue;
            }
            const enriched: RelatedContextCandidate = approved
                ? {
                      ...cand,
                      EdgeID: approved.EdgeID,
                      EdgeStatus: 'Approved',
                      EdgeTypeName: approved.EdgeTypeName,
                      Weight: approved.Weight,
                      Rationale: approved.Rationale ?? cand.Rationale,
                  }
                : cand;
            // Preserve unredacted server-side storage auth keys across object spread enrichment.
            const rawKeys = this.rawStorageKeysByCandidate.get(cand);
            if (rawKeys && enriched !== cand) {
                this.rawStorageKeysByCandidate.set(enriched, rawKeys);
            }
            if (approved) {
                seenApprovedEdgeIds.add(approved.EdgeID);
            }
            const prev = deduped.get(key);
            if (!prev || enriched.RawScore > prev.RawScore || enriched.EdgeStatus === 'Approved') {
                deduped.set(key, enriched);
            }
        }

        // Also surface confirmed edges that weren't returned by search/private recall (e.g. ExternalDocument pointers),
        // deduplicated strictly by EdgeID and respecting RejectedKeys precedence.
        const hydratedEdgeIds = new Set<string>();
        for (const [key, approved] of edgeState.ApprovedByKey.entries()) {
            if (
                seenApprovedEdgeIds.has(approved.EdgeID) ||
                hydratedEdgeIds.has(approved.EdgeID) ||
                deduped.has(key) ||
                deduped.has(approved.TargetKey) ||
                excludedKeys.has(key) ||
                excludedKeys.has(approved.TargetKey) ||
                edgeState.RejectedKeys.has(key) ||
                edgeState.RejectedKeys.has(approved.TargetKey)
            ) {
                continue;
            }
            hydratedEdgeIds.add(approved.EdgeID);
            const hydrated = await this.hydrateApprovedEdgeCandidate(approved, provider, user);
            if (hydrated) {
                const canonicalKey = BuildRelatedContextCandidateKey(hydrated);
                if (!deduped.has(canonicalKey) && !excludedKeys.has(canonicalKey) && !edgeState.RejectedKeys.has(canonicalKey)) {
                    deduped.set(canonicalKey, hydrated);
                }
            }
        }

        return Array.from(deduped.values())
            .sort((a, b) => {
                const aConf = a.EdgeStatus === 'Approved' ? 1 : 0;
                const bConf = b.EdgeStatus === 'Approved' ? 1 : 0;
                return bConf - aConf || b.RawScore - a.RawScore;
            })
            .slice(0, MAX_STAGE2_CANDIDATES);
    }

    private async recallFromUniversalSearch(
        sourceCtx: GraphContributorQueryContext,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        const queryText = (sourceCtx.SemanticQuery || sourceCtx.Title).trim();
        if (queryText.length < 2) {
            return [];
        }
        try {
            const searchParams: SearchParams = {
                Query: queryText,
                MaxResults: STAGE1_SEARCH_OVERFETCH,
                Mode: 'full',
            };
            let res: SearchResult;
            if (this.customSearchExecutor) {
                res = await this.customSearchExecutor(searchParams, user, provider);
            } else {
                // Fail closed across multi-provider hosts: do not mix SearchEngine results from another DB/provider.
                if (SearchEngineBase.Instance.Loaded && SearchEngineBase.Instance.ProviderToUse && SearchEngineBase.Instance.ProviderToUse !== provider) {
                    return [];
                }
                res = await SearchEngine.Instance.Search(searchParams, user);
            }
            if (!res.Success || !Array.isArray(res.Results)) {
                return [];
            }
            const mapped: RelatedContextCandidate[] = [];
            for (const item of res.Results) {
                mapped.push(await this.mapSearchResultToCandidate(item, provider));
            }
            return mapped;
        } catch {
            return [];
        }
    }

    private async mapSearchResultToCandidate(
        item: SearchResultItem,
        provider: IMetadataProvider,
    ): Promise<RelatedContextCandidate> {
        const lowerEntity = (item.EntityName ?? '').trim().toLowerCase();
        const rawMeta = this.parseJsonSafe(item.RawMetadata);
        const storageAccountId = this.readStringMeta(rawMeta, ['storageAccountId', 'FileStorageAccountID', 'accountId']);
        const storageObjectId = this.readStringMeta(rawMeta, ['storageObjectId', 'objectId', 'providerKey', 'path']) ?? (item.ResultType === 'storage-file' ? item.RecordID : null);
        const storagePath = this.readStringMeta(rawMeta, ['storagePath', 'path', 'fullPath']);
        const storageContentType = this.readStringMeta(rawMeta, ['contentType', 'mimeType']);
        const graphId = this.readStringMeta(rawMeta, ['graphId', 'GraphID']);
        const graphName = this.readStringMeta(rawMeta, ['graphName', 'GraphName']);

        let targetKind: RelatedContextTargetKind = 'EntityRecord';
        if (item.ResultType === 'storage-file') {
            targetKind = 'ExternalStorageFile';
        } else if (lowerEntity === ARTIFACTS_ENTITY.toLowerCase()) {
            targetKind = 'Artifact';
        } else if (lowerEntity === FILES_ENTITY.toLowerCase()) {
            targetKind = 'TrackedFile';
        } else if (lowerEntity === GRAPH_CONCEPTS_ENTITY.toLowerCase()) {
            const isCanon = this.isGraphCanon(graphId);
            targetKind = isCanon ? 'CanonConcept' : 'SharedGraphConcept';
        } else if (IsPrivatePersonalEntityName(item.EntityName)) {
            targetKind = 'OwnPrivateItem';
        }

        const sourceLane = this.normalizeSearchLane(item.SourceType, item.ResultType);
        // Redact FULL strings BEFORE truncating so boundary cuts cannot expose partial PII.
        const [safeTitle, safeSnippetFull, safeGraphName, safeStoragePath] = await Promise.all([
            this.redactPii((item.Title || item.RecordName || item.RecordID).trim()),
            this.redactPii((item.Snippet || '').trim()),
            graphName ? this.redactPii(graphName) : Promise.resolve(null),
            storagePath ? this.redactPii(storagePath) : Promise.resolve(null),
        ]);
        const safeSnippet = safeSnippetFull.slice(0, MAX_SNIPPET_CHARS);

        const candidate: RelatedContextCandidate = {
            EntityName: item.EntityName || (targetKind === 'ExternalStorageFile' ? FILE_STORAGE_ACCOUNTS_ENTITY : 'Record'),
            RecordID: item.RecordID,
            EntityID: provider.EntityByName(item.EntityName)?.ID,
            Title: safeTitle,
            Snippet: safeSnippet,
            SourceLane: sourceLane,
            TargetKind: targetKind,
            RawScore: Number.isFinite(item.Score) ? item.Score : 0.5,
            EntityIcon: item.EntityIcon ?? null,
            EntityDisplayName: item.EntityDisplayName ?? item.EntityName,
            GraphID: graphId,
            GraphName: safeGraphName,
            ConceptID: lowerEntity === GRAPH_CONCEPTS_ENTITY.toLowerCase() ? item.RecordID : null,
            StorageAccountID: storageAccountId,
            StorageObjectID: storageObjectId,
            StoragePath: safeStoragePath,
            StorageContentType: storageContentType,
        };
        if (targetKind === 'ExternalStorageFile') {
            this.recordRawStorageAuthKeys(candidate, storageObjectId, storagePath);
        }
        return candidate;
    }

    private async recallFromUserGraph(
        sourceCtx: GraphContributorQueryContext,
        userGraphId: string,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        try {
            const seeds = sourceCtx.SeedNodes.length > 0 ? [...sourceCtx.SeedNodes] : [sourceCtx.Source];
            const sub = await GraphEngine.Instance.Subgraph(
                userGraphId,
                seeds,
                { Depth: SUBGRAPH_HOP_DEPTH, MaxNodes: SUBGRAPH_MAX_NODES, Direction: 'Out' },
                user,
                provider,
            );
            const out: RelatedContextCandidate[] = [];
            for (const edge of sub.Edges) {
                const targetLower = edge.Target.EntityName.trim().toLowerCase();
                const isConcept = targetLower === GRAPH_CONCEPTS_ENTITY.toLowerCase();
                let targetKind: RelatedContextTargetKind = isConcept
                    ? 'PersonalMemory'
                    : targetLower === ARTIFACTS_ENTITY.toLowerCase()
                      ? 'Artifact'
                      : targetLower === FILES_ENTITY.toLowerCase()
                        ? 'TrackedFile'
                        : 'EntityRecord';
                const nodeMeta = sub.Nodes.find(
                    (n) =>
                        n.EntityName.trim().toLowerCase() === targetLower &&
                        n.RecordID.trim().toLowerCase() === edge.Target.RecordID.trim().toLowerCase(),
                );
                let storageSpec: ExternalDocPointerSpec | null = null;
                let conceptGraphId: string | null = null;
                if (isConcept) {
                    const conceptMeta = await this.readConceptGraphMeta(provider, user, edge.Target.RecordID);
                    if (!conceptMeta) {
                        // Concept row is no longer readable by caller under RLS -> drop immediately.
                        continue;
                    }
                    conceptGraphId = conceptMeta.GraphID;
                    if (conceptMeta.ExternalDoc) {
                        storageSpec = conceptMeta.ExternalDoc;
                        targetKind = 'ExternalStorageFile';
                    } else if (conceptGraphId && !UUIDsEqual(conceptGraphId, userGraphId)) {
                        targetKind = this.isGraphCanon(conceptGraphId) ? 'CanonConcept' : 'SharedGraphConcept';
                    } else {
                        targetKind = 'PersonalMemory';
                    }
                }
                const [safeTitle, safeSnippetFull, safeStoragePath] = await Promise.all([
                    this.redactPii(nodeMeta?.Label || edge.Target.RecordID),
                    this.redactPii(edge.Description ?? ''),
                    storageSpec?.storagePath ? this.redactPii(storageSpec.storagePath) : Promise.resolve(null),
                ]);
                const safeSnippet = safeSnippetFull.slice(0, MAX_SNIPPET_CHARS);
                const candidate: RelatedContextCandidate = {
                    EntityName: edge.Target.EntityName,
                    RecordID: edge.Target.RecordID,
                    EntityID: nodeMeta?.EntityID,
                    Title: safeTitle,
                    Snippet: safeSnippet,
                    SourceLane: 'PersonalGraph',
                    TargetKind: targetKind,
                    RawScore: edge.Weight ?? 0.8,
                    EdgeID: edge.ID,
                    EdgeTypeName: edge.TypeName,
                    Weight: edge.Weight,
                    GraphID: conceptGraphId,
                    ConceptID: isConcept ? edge.Target.RecordID : null,
                    StorageAccountID: storageSpec?.storageAccountId ?? null,
                    StorageObjectID: storageSpec?.storageObjectId ?? null,
                    StoragePath: safeStoragePath,
                    StorageContentType: storageSpec?.contentType ?? null,
                };
                if (storageSpec) {
                    this.recordRawStorageAuthKeys(candidate, storageSpec.storageObjectId, storageSpec.storagePath ?? null);
                }
                out.push(candidate);
            }
            return await this.filterUnreadablePersonalGraphTargets(out, provider, user);
        } catch {
            return [];
        }
    }

    /**
     * Live-verifies non-concept entity targets surfaced from user-graph / derived edges so records
     * whose RLS access was revoked vanish immediately instead of leaking stale labels/IDs.
     */
    private async filterUnreadablePersonalGraphTargets(
        candidates: readonly RelatedContextCandidate[],
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        const verified: RelatedContextCandidate[] = [];
        const readabilityCache = new Map<string, boolean>();
        for (const cand of candidates) {
            // Concepts already passed live RLS read in readConceptGraphMeta; ExternalStorageFile runs through StorageAccessEvaluator.
            if (
                cand.TargetKind === 'PersonalMemory' ||
                cand.TargetKind === 'CanonConcept' ||
                cand.TargetKind === 'SharedGraphConcept' ||
                cand.TargetKind === 'ExternalStorageFile'
            ) {
                verified.push(cand);
                continue;
            }
            const cacheKey = `${cand.EntityName.trim().toLowerCase()}|${cand.RecordID.trim().toLowerCase()}`;
            let readable = readabilityCache.get(cacheKey);
            if (readable === undefined) {
                readable = await this.verifyLiveEntityRecordReadable(provider, user, cand.EntityName, cand.RecordID);
                readabilityCache.set(cacheKey, readable);
            }
            if (readable) {
                verified.push(cand);
            }
        }
        return verified;
    }

    private async recallFromContributors(
        sourceCtx: GraphContributorQueryContext,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        const contributors = GraphContributorRegistry.Instance.GetAllContributors();
        const lists = await Promise.all(
            contributors.map(async (c) => {
                if (typeof c.SearchOwnPrivateItems !== 'function') {
                    return [];
                }
                try {
                    return await c.SearchOwnPrivateItems(sourceCtx, user, provider, STAGE1_PRIVATE_CAP);
                } catch {
                    return [];
                }
            }),
        );
        return lists.flat();
    }

    /**
     * Live-verifies every storage-backed Stage 1 candidate via `StorageAccessEvaluator` so any
     * revoked storage account or unreadable tracked `MJ: Files` object disappears immediately.
     */
    private async filterRevokedStorageCandidates(
        candidates: readonly RelatedContextCandidate[],
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate[]> {
        const storageAccountIds = Array.from(
            new Set(
                candidates
                    .filter((c) => c.TargetKind === 'ExternalStorageFile' && c.StorageAccountID?.trim())
                    .map((c) => c.StorageAccountID!.trim()),
            ),
        );
        const accessibleAccounts =
            storageAccountIds.length > 0
                ? await StorageAccessEvaluator.Instance.AccessibleAccountIDs(storageAccountIds, user, 'Read', provider)
                : new Set<string>();

        const out: RelatedContextCandidate[] = [];
        for (const cand of candidates) {
            if (cand.TargetKind !== 'ExternalStorageFile') {
                out.push(cand);
                continue;
            }
            if (!cand.StorageAccountID?.trim()) {
                continue;
            }
            if (!accessibleAccounts.has(NormalizeUUID(cand.StorageAccountID))) {
                continue;
            }
            const keysToCheck = this.getStorageAuthKeysForCandidate(cand);
            if (keysToCheck.length > 0) {
                const unreadable = await this.isTrackedStorageObjectUnreadable(
                    cand.StorageAccountID,
                    keysToCheck,
                    user,
                    provider,
                );
                if (unreadable) {
                    continue;
                }
            }
            out.push(cand);
        }
        return out;
    }

    /**
     * Re-verifies live storage access on cached `RelatedContextItem[]` so revoked accounts/files
     * vanish immediately even on cache hits.
     */
    private async filterRevokedStorageItems(
        items: readonly RelatedContextItem[],
        rawAuthKeysByItemKey: ReadonlyMap<string, readonly string[]>,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextItem[]> {
        const storageItems = items.filter((i) => i.TargetKind === 'ExternalStorageFile');
        if (storageItems.length === 0) {
            return [...items];
        }
        const storageAccountIds = Array.from(
            new Set(
                storageItems
                    .filter((i) => i.StorageAccountID?.trim())
                    .map((i) => i.StorageAccountID!.trim()),
            ),
        );
        const accessibleAccounts =
            storageAccountIds.length > 0
                ? await StorageAccessEvaluator.Instance.AccessibleAccountIDs(storageAccountIds, user, 'Read', provider)
                : new Set<string>();

        const out: RelatedContextItem[] = [];
        for (const item of items) {
            if (item.TargetKind !== 'ExternalStorageFile') {
                out.push(item);
                continue;
            }
            if (!item.StorageAccountID?.trim() || !accessibleAccounts.has(NormalizeUUID(item.StorageAccountID))) {
                continue;
            }
            // Prefer server-side UNREDACTED auth keys so PII redaction on display StoragePath never breaks tracked-file matching.
            const recordedRaw = rawAuthKeysByItemKey.get(item.Key);
            const keysToCheck: string[] = recordedRaw && recordedRaw.length > 0 ? [...recordedRaw] : [];
            if (keysToCheck.length === 0) {
                if (item.StorageObjectID?.trim()) keysToCheck.push(item.StorageObjectID.trim());
                if (item.StoragePath?.trim() && !keysToCheck.includes(item.StoragePath.trim())) {
                    keysToCheck.push(item.StoragePath.trim());
                }
            }
            if (keysToCheck.length > 0) {
                const unreadable = await this.isTrackedStorageObjectUnreadable(
                    item.StorageAccountID,
                    keysToCheck,
                    user,
                    provider,
                );
                if (unreadable) {
                    continue;
                }
            }
            out.push(item);
        }
        return out;
    }

    private async classifyAndRankCandidates(
        sourceCtx: GraphContributorQueryContext,
        candidates: readonly RelatedContextCandidate[],
        approvedByKey: ReadonlyMap<string, StoredSourceEdgeSummary>,
        maxResults: number,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{
        Items: RelatedContextItem[];
        FilteredNoiseCount: number;
        ModelUsed: string | null;
        ClassifierSucceeded: boolean;
        ErrorMessage?: string;
    }> {
        const toClassify = candidates.filter(
            (c) => !approvedByKey.has(BuildRelatedContextCandidateKey(c)) && !(c.EdgeStatus === 'Approved' && c.EdgeID),
        );
        const decisionOut =
            toClassify.length > 0
                ? await this.runStage2DecisionClassifier(sourceCtx, toClassify, provider, user)
                : { ClassifierSucceeded: true, ModelUsed: null, Verdicts: new Map<string, RelatedContextDecisionVerdict>() };

        let filteredNoiseCount = 0;
        const items: RelatedContextItem[] = [];

        for (const cand of candidates) {
            const key = BuildRelatedContextCandidateKey(cand);
            const approved = approvedByKey.get(key);
            if (approved) {
                const rel = this.normalizeNonNoiseRelation(approved.EdgeTypeName, cand.TargetKind);
                items.push(this.buildItem(key, cand, rel, approved.Weight, approved.Rationale ?? FormatDecisionRationale(rel, approved.Weight, cand), true, approved.EdgeID, approved.EdgeTypeName, approved.Weight));
                continue;
            }
            if (cand.EdgeStatus === 'Approved' && cand.EdgeID) {
                const rel = this.normalizeNonNoiseRelation(cand.EdgeTypeName, cand.TargetKind);
                const weight = cand.Weight ?? CONFIRMED_EDGE_WEIGHT;
                items.push(this.buildItem(key, cand, rel, weight, cand.Rationale ?? FormatDecisionRationale(rel, weight, cand), true, cand.EdgeID, cand.EdgeTypeName ?? rel, weight));
                continue;
            }

            if (!decisionOut.ClassifierSucceeded) {
                // Do not miscount unranked candidates as Noise when Stage 2 classifier failed.
                continue;
            }

            const verdict = decisionOut.Verdicts.get(key);
            if (!verdict) {
                continue;
            }
            if (verdict.RelationType === 'Noise' || verdict.Confidence < MIN_NON_NOISE_CONFIDENCE) {
                filteredNoiseCount++;
                continue;
            }

            const rel = verdict.RelationType;
            const rationale = verdict.Rationale?.trim() || FormatDecisionRationale(rel, verdict.Confidence, cand);
            items.push(this.buildItem(key, cand, rel, verdict.Confidence, rationale, false, cand.EdgeID ?? null, cand.EdgeTypeName ?? rel, cand.Weight ?? verdict.Confidence));
        }

        items.sort((a, b) => {
            const aConf = a.IsConfirmed ? 1 : 0;
            const bConf = b.IsConfirmed ? 1 : 0;
            return bConf - aConf || b.Confidence - a.Confidence;
        });

        return {
            Items: items.slice(0, maxResults),
            FilteredNoiseCount: filteredNoiseCount,
            ModelUsed: decisionOut.ModelUsed,
            ClassifierSucceeded: decisionOut.ClassifierSucceeded,
            ErrorMessage: decisionOut.ErrorMessage,
        };
    }

    /**
     * Stage 2 Decision Model classifier backed by MJ's `AIDecisionRunner` and the `Default Decision`
     * prompt (`Gemini Decision 2` Priority 20 -> `Jev` -> `LLM Decision`) — ONE batched forward
     * pass scoring every Stage 1 candidate across the 6 typed `Choice` classes.
     */
    private async runStage2DecisionClassifier(
        sourceCtx: GraphContributorQueryContext,
        candidates: readonly RelatedContextCandidate[],
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{
        ClassifierSucceeded: boolean;
        ErrorMessage?: string;
        ModelUsed: string | null;
        Verdicts: Map<string, RelatedContextDecisionVerdict>;
    }> {
        if (this.customDecisionExecutor) {
            try {
                const customRes = await this.customDecisionExecutor({
                    SourceContext: sourceCtx,
                    Candidates: candidates,
                    ContextUser: user,
                    Provider: provider,
                });
                return { ClassifierSucceeded: true, ...customRes };
            } catch (err: unknown) {
                return {
                    ClassifierSucceeded: false,
                    ErrorMessage: err instanceof Error ? err.message : String(err),
                    ModelUsed: null,
                    Verdicts: new Map(),
                };
            }
        }

        const verdicts = new Map<string, RelatedContextDecisionVerdict>();
        try {
            await AIEngine.Instance.Config(false, user, provider);
            const prompt = AIEngine.Instance.Prompts.find(
                (p) => p.Name?.trim().toLowerCase() === DEFAULT_DECISION_PROMPT_NAME.toLowerCase(),
            );
            if (!prompt) {
                return {
                    ClassifierSucceeded: false,
                    ErrorMessage: `Decision prompt '${DEFAULT_DECISION_PROMPT_NAME}' is not available in AIEngine.`,
                    ModelUsed: null,
                    Verdicts: verdicts,
                };
            }

            const questions: Record<string, DecisionQuestion> = {};
            const keyByQuestionId = new Map<string, string>();
            for (let idx = 0; idx < candidates.length; idx++) {
                const cand = candidates[idx]!;
                const qId = `cand_${idx}`;
                keyByQuestionId.set(qId, BuildRelatedContextCandidateKey(cand));
                const [safeGraph, safePath] = await Promise.all([
                    cand.GraphName ? this.redactPii(cand.GraphName) : Promise.resolve(''),
                    cand.StoragePath ? this.redactPii(cand.StoragePath) : Promise.resolve(''),
                ]);
                questions[qId] = {
                    Kind: 'Choice',
                    Instructions:
                        `Classify how this candidate relates to the source item. ` +
                        `Candidate [${cand.TargetKind} | ${cand.EntityDisplayName || cand.EntityName}]: ` +
                        `Title="${cand.Title}". Snippet="${cand.Snippet}".` +
                        (safeGraph ? ` Graph="${safeGraph}".` : '') +
                        (safePath ? ` StoragePath="${safePath}".` : ''),
                    Options: [...RELATED_CONTEXT_CHOICE_OPTIONS],
                };
            }

            const decisionParams = new AIDecisionParams();
            decisionParams.prompt = prompt;
            decisionParams.contextUser = user;
            decisionParams.State = {
                SourceEntity: sourceCtx.Source.EntityName,
                SourceTitle: sourceCtx.Title,
                SourceExcerpt: sourceCtx.Excerpt,
            };
            decisionParams.Questions = questions;
            decisionParams.timeoutMS = STAGE2_DECISION_TIMEOUT_MS;

            const runner = new AIDecisionRunner();
            const runRes = await runner.ExecuteDecision(decisionParams);
            if (!runRes.success) {
                return {
                    ClassifierSucceeded: false,
                    ErrorMessage: runRes.errorMessage ?? 'Stage 2 Decision Model execution failed.',
                    ModelUsed: runRes.DecisionResult?.ResolvedModel ?? runRes.DriverClass ?? null,
                    Verdicts: verdicts,
                };
            }

            for (const [qId, answer] of Object.entries(runRes.Answers)) {
                const candKey = keyByQuestionId.get(qId);
                if (!candKey || answer.Kind !== 'Choice') {
                    continue;
                }
                const choice = answer as ChoiceAnswer;
                const rel: RelatedContextRelationType = VALID_RELATION_TYPES.has(choice.Value)
                    ? (choice.Value as RelatedContextRelationType)
                    : 'Noise';
                const topProb = choice.Probabilities?.[choice.Value];
                const confidence =
                    typeof topProb === 'number' && Number.isFinite(topProb)
                        ? topProb
                        : Number.isFinite(choice.Confidence)
                          ? choice.Confidence
                          : 0;
                verdicts.set(candKey, {
                    CandidateKey: candKey,
                    RelationType: rel,
                    Confidence: confidence,
                    Probabilities: choice.Probabilities,
                });
            }

            return {
                ClassifierSucceeded: true,
                ModelUsed: runRes.DecisionResult?.ResolvedModel ?? runRes.DriverClass ?? DEFAULT_DECISION_PROMPT_NAME,
                Verdicts: verdicts,
            };
        } catch (err: unknown) {
            return {
                ClassifierSucceeded: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
                ModelUsed: null,
                Verdicts: verdicts,
            };
        }
    }

    private buildItem(
        key: string,
        cand: RelatedContextCandidate,
        relationType: Exclude<RelatedContextRelationType, 'Noise'>,
        confidence: number,
        rationale: string,
        isConfirmed: boolean,
        edgeId: string | null,
        edgeTypeName: string | null,
        weight: number | null,
    ): RelatedContextItem {
        return {
            Key: key,
            EntityName: cand.EntityName,
            RecordID: cand.RecordID,
            EntityID: cand.EntityID,
            Title: cand.Title,
            Snippet: cand.Snippet,
            TargetKind: cand.TargetKind,
            RelationType: relationType,
            Section: MapRelationToSection(relationType, cand.TargetKind),
            EpistemicTier: MapTargetKindToEpistemicTier(cand.TargetKind),
            Confidence: Math.max(0, Math.min(1, confidence)),
            Rationale: rationale,
            IsConfirmed: isConfirmed,
            IsPrivate: cand.TargetKind === 'OwnPrivateItem' || cand.TargetKind === 'PersonalMemory',
            SourceLanes: [cand.SourceLane],
            EntityIcon: cand.EntityIcon ?? null,
            EntityDisplayName: cand.EntityDisplayName ?? cand.EntityName,
            GraphID: cand.GraphID ?? null,
            GraphName: cand.GraphName ?? null,
            StorageAccountID: cand.StorageAccountID ?? null,
            StorageObjectID: cand.StorageObjectID ?? null,
            StoragePath: cand.StoragePath ?? null,
            StorageContentType: cand.StorageContentType ?? null,
            EdgeID: edgeId,
            EdgeTypeName: edgeTypeName,
            Weight: weight,
            ContributorKey: cand.ContributorKey ?? null,
        };
    }

    /** Keep only applicable decisions as we page the reader's graph. Never return a partial decision set. */
    private async readSourceDecisions(
        provider: IMetadataProvider, user: UserInfo, filter: string, otherThreadsFor?: string,
    ): Promise<SourceDecision[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const rows: SourceDecision[] = [];
        let after: CompositeKey | undefined;
        for (;;) {
            const page = await rv.RunView<SourceDecision>({
                EntityName: GRAPH_EDGES_ENTITY, ExtraFilter: filter, ResultType: 'simple', BypassCache: true,
                Fields: ['ID', 'SourceRecordID', 'EdgeType', 'TargetEntityID', 'TargetEntity', 'TargetRecordID',
                    'Status', 'Weight', 'Description', 'Attributes'],
                AfterKey: after, OrderBy: 'ID ASC', MaxRows: EDGE_PAGE_SIZE, SkipTotalRowCount: true,
            }, user);
            if (!page.Success || !Array.isArray(page.Results)) throw new Error('Unable to read personal graph decisions.');
            for (const edge of page.Results) {
                if (otherThreadsFor && (edge.Status !== 'Rejected' || UUIDsEqual(edge.SourceRecordID, otherThreadsFor)
                    || !InboxRejectionApplies(edge, otherThreadsFor))) continue;
                rows.push(edge);
            }
            if (page.Results.length < EDGE_PAGE_SIZE) return rows;
            after = CompositeKey.FromID(page.Results[page.Results.length - 1].ID); // first-pk-ok: MJ: Graph Edges uses ID
        }
    }

    private async loadSourceEdgeState(
        provider: IMetadataProvider,
        user: UserInfo,
        userGraphId: string,
        sourceEntityName: string,
        sourceRecordId: string,
    ): Promise<{
        ApprovedByKey: Map<string, StoredSourceEdgeSummary>;
        RejectedKeys: Set<string>;
    }> {
        const approvedByKey = new Map<string, StoredSourceEdgeSummary>();
        const rejectedKeys = new Set<string>();
        const sourceEntity = provider.EntityByName(sourceEntityName);
        if (!sourceEntity || !provider.EntityByName(GRAPH_EDGES_ENTITY)) {
            return { ApprovedByKey: approvedByKey, RejectedKeys: rejectedKeys };
        }
        const base = `GraphID = '${EscapeSQLString(userGraphId)}' AND SourceEntityID = '${EscapeSQLString(sourceEntity.ID)}'`;
        const sourceMatch = `LOWER(SourceRecordID) = LOWER('${EscapeSQLString(sourceRecordId)}')`;
        const [local, global] = await Promise.all([
            this.readSourceDecisions(provider, user, `${base} AND ${sourceMatch} AND Status IN ('Approved', 'Rejected')`),
            sourceEntity.Name === 'MJ: Inbox Threads'
                ? this.readSourceDecisions(provider, user, `${base} AND Status = 'Rejected' AND Attributes IS NOT NULL`, sourceRecordId)
                : [],
        ]);

        const entityById = IndexByUUID(provider.Entities);
        for (const row of [...local, ...global]) {
            const attrs = this.parseJsonSafe(row.Attributes);
            let storageAccountId = this.readStringMeta(attrs, ['storageAccountId']);
            let storageObjectId = this.readStringMeta(attrs, ['storageObjectId']);
            let storagePath = this.readStringMeta(attrs, ['storagePath']);
            const targetEntityName =
                row.TargetEntity?.trim() ||
                entityById.Get(row.TargetEntityID)?.Name ||
                '';
            const entityKey = `${targetEntityName.toLowerCase()}|${row.TargetRecordID.trim().toLowerCase()}`;

            // Recover ExternalDocument storage coordinates from the target concept's Specification when absent from edge Attributes.
            if (
                (!storageAccountId || !storageObjectId) &&
                targetEntityName.toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase()
            ) {
                const spec = await this.tryReadExternalDocPointerSpec(provider, user, row.TargetRecordID);
                if (spec) {
                    storageAccountId = storageAccountId ?? spec.storageAccountId;
                    storageObjectId = storageObjectId ?? spec.storageObjectId;
                    storagePath = storagePath ?? spec.storagePath ?? null;
                }
            }

            const storageKey =
                storageAccountId && storageObjectId
                    ? `storage|${NormalizeUUID(storageAccountId)}|${storageObjectId.toLowerCase()}`
                    : null;

            if (row.Status === 'Rejected') {
                rejectedKeys.add(entityKey);
                if (storageKey) {
                    rejectedKeys.add(storageKey);
                }
                continue;
            }

            if (row.Status === 'Approved') {
                const summary: StoredSourceEdgeSummary = {
                    EdgeID: row.ID,
                    TargetKey: storageKey ?? entityKey,
                    TargetEntityID: row.TargetEntityID,
                    TargetRecordID: row.TargetRecordID,
                    EdgeTypeName: row.EdgeType?.trim() || GRAPH_FEDERATION_EDGE_TYPES.ConfirmedRelated,
                    Status: row.Status,
                    Weight: row.Weight ?? CONFIRMED_EDGE_WEIGHT,
                    Rationale: this.readStringMeta(attrs, ['rationale']) ?? row.Description ?? null,
                    StorageAccountID: storageAccountId,
                    StorageObjectID: storageObjectId,
                    StoragePath: storagePath,
                };
                approvedByKey.set(entityKey, summary);
                if (storageKey) {
                    approvedByKey.set(storageKey, summary);
                }
            }
        }
        // Rejected-wins precedence: if a target has ANY Rejected edge (e.g. from partial failure or race),
        // unconditionally strip any coexisting Approved entry for that target or storage key.
        for (const [k, summary] of approvedByKey.entries()) {
            if (rejectedKeys.has(k) || rejectedKeys.has(summary.TargetKey)) {
                approvedByKey.delete(k);
            }
        }
        return { ApprovedByKey: approvedByKey, RejectedKeys: rejectedKeys };
    }

    private async hydrateApprovedEdgeCandidate(
        approved: StoredSourceEdgeSummary,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RelatedContextCandidate | null> {
        const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, approved.TargetEntityID));
        let storageAcctId = approved.StorageAccountID;
        let storageObjId = approved.StorageObjectID;
        let storagePath = approved.StoragePath;
        let storageTitle: string | null = null;

        // Even when edge Attributes omit storageObjectId (or only reference the ExternalDocument pointer concept),
        // inspect the concept's Specification so ExternalDocument targets ALWAYS pass live StorageAccessEvaluator checks.
        if (entityInfo && entityInfo.Name.toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase()) {
            const spec = await this.tryReadExternalDocPointerSpec(provider, user, approved.TargetRecordID);
            if (spec) {
                storageAcctId = storageAcctId ?? spec.storageAccountId;
                storageObjId = storageObjId ?? spec.storageObjectId;
                storagePath = storagePath ?? spec.storagePath ?? null;
                storageTitle = spec.title ?? null;
            }
        }

        if (storageAcctId || storageObjId) {
            // Fail closed if storage pointer metadata is incomplete.
            if (!storageAcctId?.trim() || !storageObjId?.trim()) {
                return null;
            }
            const canRead = await StorageAccessEvaluator.Instance.UserCanAccessAccount(
                storageAcctId,
                user,
                'Read',
                provider,
            );
            if (!canRead) {
                return null;
            }
            const keysToCheck = [storageObjId.trim()];
            if (storagePath?.trim() && storagePath.trim() !== storageObjId.trim()) {
                keysToCheck.push(storagePath.trim());
            }
            const unreadable = await this.isTrackedStorageObjectUnreadable(
                storageAcctId,
                keysToCheck,
                user,
                provider,
            );
            if (unreadable) {
                return null;
            }
            const [safeTitle, safePath, safeRationale] = await Promise.all([
                this.redactPii(storageTitle || storagePath || storageObjId),
                storagePath ? this.redactPii(storagePath) : Promise.resolve(null),
                approved.Rationale ? this.redactPii(approved.Rationale) : Promise.resolve(null),
            ]);
            const candidate: RelatedContextCandidate = {
                EntityName: FILE_STORAGE_ACCOUNTS_ENTITY,
                RecordID: storageObjId,
                Title: safeTitle,
                Snippet: (safeRationale ?? '').slice(0, MAX_SNIPPET_CHARS),
                SourceLane: 'PersonalGraph',
                TargetKind: 'ExternalStorageFile',
                RawScore: approved.Weight,
                EdgeID: approved.EdgeID,
                EdgeStatus: 'Approved',
                EdgeTypeName: approved.EdgeTypeName,
                Weight: approved.Weight,
                Rationale: safeRationale,
                StorageAccountID: storageAcctId,
                StorageObjectID: storageObjId,
                StoragePath: safePath,
                EntityDisplayName: 'External Storage File',
                EntityIcon: 'fa-solid fa-file-arrow-up',
            };
            this.recordRawStorageAuthKeys(candidate, storageObjId, storagePath);
            return candidate;
        }

        if (!entityInfo) {
            return null;
        }
        const readable = await this.verifyLiveEntityRecordReadable(provider, user, entityInfo.Name, approved.TargetRecordID);
        if (!readable) {
            return null;
        }
        const lower = entityInfo.Name.toLowerCase();
        const targetKind: RelatedContextTargetKind =
            lower === GRAPH_CONCEPTS_ENTITY.toLowerCase()
                ? 'PersonalMemory'
                : lower === ARTIFACTS_ENTITY.toLowerCase()
                  ? 'Artifact'
                  : lower === FILES_ENTITY.toLowerCase()
                    ? 'TrackedFile'
                    : IsPrivatePersonalEntityName(entityInfo.Name)
                      ? 'OwnPrivateItem'
                      : 'EntityRecord';
        const safeRationale = approved.Rationale ? await this.redactPii(approved.Rationale) : null;
        return {
            EntityName: entityInfo.Name,
            RecordID: approved.TargetRecordID,
            EntityID: entityInfo.ID,
            Title: safeRationale || `${entityInfo.DisplayNameOrName} (${approved.TargetRecordID.slice(0, 8)})`,
            Snippet: (safeRationale ?? '').slice(0, MAX_SNIPPET_CHARS),
            SourceLane: 'PersonalGraph',
            TargetKind: targetKind,
            RawScore: approved.Weight,
            EdgeID: approved.EdgeID,
            EdgeStatus: 'Approved',
            EdgeTypeName: approved.EdgeTypeName,
            Weight: approved.Weight,
            Rationale: safeRationale,
            EntityDisplayName: entityInfo.DisplayNameOrName,
        };
    }

    /** Builds the deterministic pointer concept name keyed strictly on `(accountId, objectId)` (never caller-supplied Title). */
    private buildExternalDocumentConceptName(storageAccountId: string, storageObjectId: string): string {
        return `ExternalDocument::${NormalizeUUID(storageAccountId)}::${storageObjectId.trim().toLowerCase()}`;
    }

    /** Looks up an existing `ExternalDocument` pointer concept without creating a new Approved concept/edge. */
    private async findExistingExternalDocumentPointerConcept(
        provider: IMetadataProvider,
        user: UserInfo,
        userGraphId: string,
        storageAccountId: string,
        storageObjectId: string,
    ): Promise<string | null> {
        if (!provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
            return null;
        }
        const conceptName = this.buildExternalDocumentConceptName(storageAccountId, storageObjectId);
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter:
                    `GraphID = '${EscapeSQLString(userGraphId)}' AND ` +
                    `LOWER(Name) = LOWER('${EscapeSQLString(conceptName)}')`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        return res.Success && Array.isArray(res.Results) ? res.Results[0]?.ID ?? null : null;
    }

    private async ensureExternalDocumentPointerConcept(
        provider: IMetadataProvider,
        user: UserInfo,
        userGraphId: string,
        doc: {
            Title: string;
            StorageAccountID: string;
            StorageObjectID: string;
            StoragePath: string | null;
            StorageContentType: string | null;
        },
    ): Promise<{ ConceptID: string | null; ErrorMessage?: string }> {
        const cleanAcctId = doc.StorageAccountID.trim();
        const cleanObjId = doc.StorageObjectID.trim();
        if (!cleanAcctId || !cleanObjId) {
            return { ConceptID: null, ErrorMessage: 'StorageAccountID and StorageObjectID are required for ExternalStorageFile targets.' };
        }
        // Key deterministically on (accountId, objectId) so Confirm/Dismiss always resolve the exact same pointer concept.
        const conceptName = this.buildExternalDocumentConceptName(cleanAcctId, cleanObjId);
        const spec: ExternalDocPointerSpec = {
            storageAccountId: cleanAcctId,
            storageObjectId: cleanObjId,
            storagePath: doc.StoragePath,
            contentType: doc.StorageContentType,
            title: doc.Title.trim() || null,
        };
        const conceptRes = await UpsertUserGraphConcept(provider, user, userGraphId, {
            Name: conceptName,
            Description: doc.Title.trim() || (doc.StoragePath ? `External storage pointer: ${doc.StoragePath}` : 'External storage document pointer'),
            ConceptTypeName: EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME,
            Specification: JSON.stringify(spec),
            Status: 'Approved',
            Origin: 'Declared',
        });
        if (!conceptRes.ConceptID) {
            return { ConceptID: null, ErrorMessage: conceptRes.ErrorMessage };
        }
        // Attach directed SourcedFrom edge from ExternalDocument pointer -> MJ: File Storage Accounts
        if (provider.EntityByName(FILE_STORAGE_ACCOUNTS_ENTITY)) {
            await UpsertUserGraphOutboundEdge(provider, user, userGraphId, {
                SourceConceptID: conceptRes.ConceptID,
                TargetEntityName: FILE_STORAGE_ACCOUNTS_ENTITY,
                TargetRecordID: cleanAcctId,
                EdgeTypeName: SOURCED_FROM_EDGE_TYPE,
                Description: `Backed by storage account ${cleanAcctId}`,
                Weight: CONFIRMED_EDGE_WEIGHT,
                Origin: 'Declared',
                Status: 'Approved',
                UpsertExisting: true,
            });
        }
        return { ConceptID: conceptRes.ConceptID };
    }

    private async deleteCompetingEdgesForPair(
        provider: IMetadataProvider,
        user: UserInfo,
        graphId: string,
        sourceEntityName: string,
        sourceRecordId: string,
        targetEntityName: string,
        targetRecordId: string,
        keepEdgeId: string,
    ): Promise<void> {
        const srcEnt = provider.EntityByName(sourceEntityName);
        const tgtEnt = provider.EntityByName(targetEntityName);
        if (!srcEnt || !tgtEnt || !provider.EntityByName(GRAPH_EDGES_ENTITY)) {
            return;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                ExtraFilter:
                    `GraphID = '${EscapeSQLString(graphId)}' AND ` +
                    `SourceEntityID = '${EscapeSQLString(srcEnt.ID)}' AND ` +
                    `LOWER(SourceRecordID) = LOWER('${EscapeSQLString(sourceRecordId)}') AND ` +
                    `TargetEntityID = '${EscapeSQLString(tgtEnt.ID)}' AND ` +
                    `LOWER(TargetRecordID) = LOWER('${EscapeSQLString(targetRecordId)}')`,
                BypassCache: true,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            return;
        }
        for (const edge of res.Results) {
            if (!UUIDsEqual(edge.ID, keepEdgeId)) {
                const deleted = await edge.Delete();
                if (!deleted) {
                    LogError(`GraphRelatedContextService: Failed deleting competing edge '${edge.ID}' while retaining '${keepEdgeId}'.`);
                }
            }
        }
    }

    private async verifyLiveTargetReadable(
        provider: IMetadataProvider,
        user: UserInfo,
        input: ConfirmRelatedContextInput,
    ): Promise<{ Allowed: boolean; Reason?: string }> {
        if (input.TargetKind === 'ExternalStorageFile') {
            const acctId = input.StorageAccountID?.trim() ?? '';
            if (!acctId) {
                return { Allowed: false, Reason: 'StorageAccountID is required for ExternalStorageFile targets.' };
            }
            const canReadAccount = await StorageAccessEvaluator.Instance.UserCanAccessAccount(acctId, user, 'Read', provider);
            if (!canReadAccount) {
                return { Allowed: false, Reason: 'Caller does not have Read permission on the referenced storage account.' };
            }
            const keysToCheck: string[] = [];
            if (input.StorageObjectID?.trim()) keysToCheck.push(input.StorageObjectID.trim());
            if (input.StoragePath?.trim() && !keysToCheck.includes(input.StoragePath.trim())) {
                keysToCheck.push(input.StoragePath.trim());
            }
            if (keysToCheck.length === 0 && input.TargetRecordID.trim()) {
                keysToCheck.push(input.TargetRecordID.trim());
            }
            if (keysToCheck.length > 0) {
                const unreadable = await this.isTrackedStorageObjectUnreadable(
                    acctId,
                    keysToCheck,
                    user,
                    provider,
                );
                if (unreadable) {
                    return { Allowed: false, Reason: 'Caller does not have Read permission on the tracked storage file.' };
                }
            }
            return { Allowed: true };
        }
        const ok = await this.verifyLiveEntityRecordReadable(provider, user, input.TargetEntityName, input.TargetRecordID);
        return ok ? { Allowed: true } : { Allowed: false, Reason: `Target record '${input.TargetEntityName}:${input.TargetRecordID}' is not readable.` };
    }

    private async verifyLiveEntityRecordReadable(
        provider: IMetadataProvider,
        user: UserInfo,
        entityName: string,
        recordId: string,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo || entityInfo.PrimaryKeys.length === 0 || !recordId?.trim()) {
            return false;
        }
        const key = CompositeKey.FromURLSegment(entityInfo, recordId.trim());
        const whereClause = key.HasValue ? key.ToWhereClause() : '';
        if (!whereClause) {
            return false;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: whereClause,
                Fields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        return res.Success && Array.isArray(res.Results) && res.Results.length > 0;
    }

    /**
     * Reads `GraphID`, `ConceptType`, and `Specification` for `conceptId` strictly via `RunView`
     * as `user` (enforcing live RLS). Returns `null` when the concept does not exist or is unreadable.
     */
    private async readConceptGraphMeta(
        provider: IMetadataProvider,
        user: UserInfo,
        conceptId: string,
    ): Promise<ConceptGraphMeta | null> {
        if (!provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'ConceptType' | 'Specification'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `ID = '${EscapeSQLString(conceptId)}'`,
                Fields: ['ID', 'GraphID', 'ConceptType', 'Specification'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        const row = res.Success ? res.Results[0] : undefined;
        if (!row) {
            return null;
        }
        let externalDoc: ExternalDocPointerSpec | null = null;
        if (row.ConceptType?.trim().toLowerCase() === EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME.toLowerCase()) {
            const parsed = this.parseJsonSafe(row.Specification);
            const acctId = this.readStringMeta(parsed, ['storageAccountId']);
            const objId = this.readStringMeta(parsed, ['storageObjectId']);
            if (acctId && objId) {
                externalDoc = {
                    storageAccountId: acctId,
                    storageObjectId: objId,
                    storagePath: this.readStringMeta(parsed, ['storagePath']),
                    contentType: this.readStringMeta(parsed, ['contentType']),
                    title: this.readStringMeta(parsed, ['title']),
                };
            }
        }
        return {
            GraphID: row.GraphID ?? null,
            ExternalDoc: externalDoc,
        };
    }

    private async tryReadExternalDocPointerSpec(
        provider: IMetadataProvider,
        user: UserInfo,
        conceptId: string,
    ): Promise<ExternalDocPointerSpec | null> {
        const meta = await this.readConceptGraphMeta(provider, user, conceptId);
        return meta?.ExternalDoc ?? null;
    }

    private recordRawStorageAuthKeys(
        candidate: RelatedContextCandidate,
        rawObjectId: string | null | undefined,
        rawStoragePath: string | null | undefined,
    ): void {
        const keys: string[] = [];
        if (rawObjectId?.trim()) keys.push(rawObjectId.trim());
        if (rawStoragePath?.trim() && !keys.includes(rawStoragePath.trim())) {
            keys.push(rawStoragePath.trim());
        }
        if (keys.length > 0) {
            this.rawStorageKeysByCandidate.set(candidate, keys);
        }
    }

    private getStorageAuthKeysForCandidate(cand: RelatedContextCandidate): string[] {
        const recorded = this.rawStorageKeysByCandidate.get(cand);
        if (recorded && recorded.length > 0) {
            return [...recorded];
        }
        const fallback: string[] = [];
        if (cand.StorageObjectID?.trim()) fallback.push(cand.StorageObjectID.trim());
        if (cand.StoragePath?.trim() && !fallback.includes(cand.StoragePath.trim())) {
            fallback.push(cand.StoragePath.trim());
        }
        return fallback;
    }

    /**
     * Resolves the account's `MJ: File Storage Providers` ID (and driver normalizer when available)
     * and checks `StorageAccessEvaluator.UnreadableTrackedObjectKeys` against all provided keys.
     * Fails closed (`true` = unreadable) if the storage account/provider cannot be resolved or throws.
     */
    private async isTrackedStorageObjectUnreadable(
        accountId: string,
        objectKeys: string[],
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const cleanKeys = objectKeys.map((k) => k.trim()).filter((k) => k.length > 0);
        if (cleanKeys.length === 0) {
            return true;
        }
        try {
            await FileStorageEngine.Instance.Config(false, user, provider);
            const account = FileStorageEngine.Instance.GetAccountById(accountId);
            if (account?.ProviderID) {
                const driver = await FileStorageEngine.Instance.GetDriver(account.ID, user);
                const unreadable = await StorageAccessEvaluator.Instance.UnreadableTrackedObjectKeys(
                    account.ProviderID,
                    cleanKeys,
                    user,
                    provider,
                    driver,
                );
                return unreadable.size > 0;
            }
            // Fallback when FileStorageEngine cache has not hydrated this account (e.g., isolated provider):
            // query ProviderID directly on MJ: File Storage Accounts, still failing closed if unresolved.
            if (provider.EntityByName(FILE_STORAGE_ACCOUNTS_ENTITY)) {
                const rv = RunView.FromMetadataProvider(provider);
                const acctRes = await rv.RunView<{ ID?: string; ProviderID?: string | null }>(
                    {
                        EntityName: FILE_STORAGE_ACCOUNTS_ENTITY,
                        ExtraFilter: `ID = '${EscapeSQLString(accountId)}'`,
                        Fields: ['ID', 'ProviderID'],
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                    user,
                );
                const providerId = acctRes.Success ? acctRes.Results[0]?.ProviderID?.trim() : '';
                if (providerId) {
                    const unreadable = await StorageAccessEvaluator.Instance.UnreadableTrackedObjectKeys(
                        providerId,
                        cleanKeys,
                        user,
                        provider,
                    );
                    return unreadable.size > 0;
                }
            }
            return true;
        } catch {
            return true;
        }
    }

    private resolveConfirmedEdgeTypeName(
        requested: ConfirmRelatedContextInput['EdgeTypeName'],
        targetKind: RelatedContextTargetKind,
    ): string {
        if (requested && CONFIRMABLE_EDGE_TYPES.has(requested)) {
            return requested;
        }
        if (targetKind === 'ExternalStorageFile') {
            return GRAPH_FEDERATION_EDGE_TYPES.ExternalDocument;
        }
        if (targetKind === 'Artifact' || targetKind === 'TrackedFile') {
            return GRAPH_FEDERATION_EDGE_TYPES.ReferencedDocument;
        }
        if (targetKind === 'CanonConcept') {
            return GRAPH_FEDERATION_EDGE_TYPES.GoverningPolicy;
        }
        return GRAPH_FEDERATION_EDGE_TYPES.ConfirmedRelated;
    }

    private normalizeNonNoiseRelation(
        edgeTypeName: string | null | undefined,
        targetKind: RelatedContextTargetKind,
    ): Exclude<RelatedContextRelationType, 'Noise'> {
        const clean = edgeTypeName?.trim() ?? '';
        if (clean && VALID_RELATION_TYPES.has(clean) && clean !== 'Noise') {
            return clean as Exclude<RelatedContextRelationType, 'Noise'>;
        }
        if (targetKind === 'CanonConcept') return 'GoverningPolicy';
        if (targetKind === 'Artifact' || targetKind === 'TrackedFile' || targetKind === 'ExternalStorageFile') {
            return 'ReferencedDocument';
        }
        return 'ConfirmedRelated';
    }

    private normalizeSearchLane(
        sourceType: string | undefined,
        resultType: SearchResultItem['ResultType'],
    ): RelatedContextCandidate['SourceLane'] {
        if (resultType === 'storage-file') return 'Storage';
        switch ((sourceType ?? '').trim().toLowerCase()) {
            case 'vector':
                return 'Vector';
            case 'fulltext':
                return 'FullText';
            case 'storage':
                return 'Storage';
            case 'graph':
            case 'semanticgraph':
                return 'Graph';
            default:
                return 'Entity';
        }
    }

    private isGraphCanon(graphId: string | null): boolean {
        if (!graphId) {
            return false;
        }
        const graph = (GraphEngine.Instance.Graphs ?? []).find((g) => UUIDsEqual(g.ID, graphId));
        if (!graph || IsPersonalUserGraph(graph)) {
            return false;
        }
        const gt = (GraphEngine.Instance.GraphTypes ?? []).find((t) => UUIDsEqual(t.ID, graph.GraphTypeID));
        return gt?.IsCanon === true;
    }

    private extractBestRowTitle(row: Record<string, unknown>, entityInfo: EntityInfo): string {
        const nameField = entityInfo.NameField?.Name;
        if (nameField && typeof row[nameField] === 'string' && String(row[nameField]).trim()) {
            return String(row[nameField]).trim();
        }
        for (const key of ['Name', 'Title', 'Subject', 'DisplayLabel', 'DisplayName']) {
            if (typeof row[key] === 'string' && String(row[key]).trim()) {
                return String(row[key]).trim();
            }
        }
        return '';
    }

    private extractBestRowExcerpt(row: Record<string, unknown>, entityInfo: EntityInfo): string {
        const parts: string[] = [];
        for (const key of ['Description', 'Summary', 'Notes', 'Snippet', 'BodyPlainText', 'Content']) {
            if (typeof row[key] === 'string' && String(row[key]).trim()) {
                parts.push(String(row[key]).trim());
            }
        }
        if (parts.length === 0) {
            for (const f of entityInfo.Fields.filter((fld) => fld.IncludeInUserSearchAPI)) {
                const val = row[f.Name];
                if (typeof val === 'string' && val.trim()) {
                    parts.push(val.trim());
                }
            }
        }
        return parts.join('\n');
    }

    private async redactPii(text: string): Promise<string> {
        if (!text.trim()) {
            return '';
        }
        try {
            const res = await this.piiEngine.Redact(text, { Mode: 'redact' });
            return res.RedactedText;
        } catch {
            // Linear-time O(n) fallback PII redactor (zero regex backtracking / ReDoS).
            return text
                .split(/(\s+)/)
                .map((token) => {
                    const at = token.indexOf('@');
                    if (at > 0 && at < token.length - 3 && token.indexOf('.', at + 1) > at + 1) {
                        return '[REDACTED_EMAIL]';
                    }
                    return token;
                })
                .join('')
                .replace(/\b\d{3}[-.\s]\d{2,3}[-.\s]\d{4}\b/g, '[REDACTED_NUMBER]');
        }
    }

    private parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
        if (!raw || !raw.trim()) {
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : null;
        } catch {
            return null;
        }
    }

    private readStringMeta(obj: Record<string, unknown> | null, keys: readonly string[]): string | null {
        if (!obj) {
            return null;
        }
        for (const k of keys) {
            const val = obj[k];
            if (typeof val === 'string' && val.trim().length > 0) {
                return val.trim();
            }
        }
        return null;
    }

    private clampMaxResults(raw: number | undefined): number {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            return DEFAULT_MAX_RESULTS;
        }
        return Math.max(1, Math.min(MAX_RESULTS_CEILING, Math.floor(raw)));
    }

    private getProviderCacheKey(provider: IMetadataProvider): string {
        let id = this.providerIds.get(provider);
        if (id === undefined) {
            id = this.nextProviderSeq++;
            this.providerIds.set(provider, id);
        }
        return `p${id}`;
    }

    private getUserCacheGeneration(userId: string): number {
        return this.userCacheGeneration.get(NormalizeUUID(userId)) ?? 0;
    }

    private buildUserCacheKey(
        providerKey: string,
        userId: string,
        input: GetRelatedContextInput,
        maxResults: number,
    ): string {
        return [
            providerKey,
            NormalizeUUID(userId),
            input.SourceEntityName.trim().toLowerCase(),
            input.SourceRecordID.trim().toLowerCase(),
            (input.ContributorKey ?? '').trim().toLowerCase(),
            (input.QueryOverride ?? '').trim().toLowerCase(),
            String(maxResults),
            input.IncludePersonalMemory === false ? '0' : '1',
            (input.ExcludeLinkedKeys ?? []).map((k) => k.trim().toLowerCase()).sort().join(','),
        ].join('::');
    }

    private readUserCacheEntry(cacheKey: string, providerKey: string, userId: string): CachedRelatedContextEntry | null {
        const entry = this.userCache.get(cacheKey);
        if (!entry) {
            return null;
        }
        if (entry.ExpiresAt <= Date.now() || entry.ProviderKey !== providerKey || !UUIDsEqual(entry.UserID, userId)) {
            this.userCache.delete(cacheKey);
            return null;
        }
        return entry;
    }

    private writeUserCache(
        cacheKey: string,
        providerKey: string,
        userId: string,
        expectedGeneration: number,
        output: GetRelatedContextOutput,
        rawStorageAuthKeysByItemKey: ReadonlyMap<string, readonly string[]>,
    ): void {
        // Refuse writing stale results if Confirm/Dismiss/Record invalidated this user's cache while in flight.
        if (this.getUserCacheGeneration(userId) !== expectedGeneration) {
            return;
        }
        if (this.userCache.size >= MAX_USER_CACHE_ENTRIES) {
            const oldestKey = this.userCache.keys().next().value;
            if (oldestKey) {
                this.userCache.delete(oldestKey);
            }
        }
        this.userCache.set(cacheKey, {
            ExpiresAt: Date.now() + USER_CACHE_TTL_MS,
            UserID: userId,
            ProviderKey: providerKey,
            Output: output,
            RawStorageAuthKeysByItemKey: rawStorageAuthKeysByItemKey,
        });
    }

    private buildFailedGetOutput(
        sourceEntity: string,
        sourceRecordId: string,
        startedAt: number,
        errorMessage: string,
    ): GetRelatedContextOutput {
        return {
            Success: false,
            SourceEntityName: sourceEntity,
            SourceRecordID: sourceRecordId,
            UserGraphID: null,
            Items: [],
            FilteredNoiseCount: 0,
            ClassifierModelUsed: null,
            ElapsedMs: Date.now() - startedAt,
            FromCache: false,
            ErrorMessage: errorMessage,
        };
    }
}
