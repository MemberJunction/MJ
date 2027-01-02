import { EntityInfo, type IMetadataProvider, IsVerboseLoggingEnabled, LogError, LogStatus, ProjectEntityValueRowsForUser, UserInfo } from "@memberjunction/core";
import { ToEpochMs, UUIDsEqual, UUIDSet } from "@memberjunction/global";
import { MJAIAgentNoteEntity, MJAIAgentExampleEntity, MJAIAgentNoteTypeEntity, IsInjectableNoteStatus } from "@memberjunction/core-entities";
import { AIEngine, NoteEmbeddingMetadata, NoteMatchResult, ExampleEmbeddingMetadata, ExampleMatchResult } from "@memberjunction/aiengine";
import { GetProviderScopedAIEngine, IsEngineBoundToProvider } from "./learning/CanonProviderCatalogCache";
import { LoadSecondaryProviderExamples, LoadSecondaryProviderNotesAndTypes } from "./learning/CanonProviderMemoryLoader";
import { SecondaryScopeConfig, SecondaryDimension, SecondaryScopeValue } from "@memberjunction/ai-core-plus";
import type { MJAIAgentRunStepEntityExtended } from "@memberjunction/ai-core-plus";
import { RerankerConfiguration, RerankerService } from "@memberjunction/ai-reranker";
import type { RerankObservabilityOptions } from "@memberjunction/ai-reranker";
import {
    AppendFiveTierMemoryPolicy,
    AppendNoteInjectionLines,
    DedupeAndCapCanonLane,
    IsAlwaysOnAgentConstraint,
    IsCanonicalApprovedNote,
    IsInjectableCandidateNote,
    MIN_CANON_SIMILARITY,
    MIN_DYNAMIC_SIMILARITY,
    PrepareDynamicLaneMatches,
    ResolveCanonBudget,
    SortTier5EstablishedNotes,
    type NoteInjectionView,
} from "./memory-note-sources";

/**
 * Options for observability integration when retrieving notes or examples: the rerank step's run,
 * parent and number.
 */
export interface NotesObservabilityOptions {
    /**
     * Current agent run ID for tracing
     */
    agentRunID: string;
    /**
     * Parent step ID for hierarchical step logging
     */
    parentStepID?: string;
    /**
     * Step sequence number for the rerank step
     */
    stepNumber?: number;
    /**
     * Receives the rerank step as soon as it is created, so the agent run can count it. See
     * `RerankObservabilityOptions.OnStepCreated`.
     */
    OnStepCreated?: (step: MJAIAgentRunStepEntityExtended) => void;
}

/**
 * Parameters for retrieving notes in a specific context
 */
export interface GetNotesParams {
    agentId: string;
    userId?: string;
    companyId?: string;
    currentInput?: string;
    strategy: 'Relevant' | 'Recent' | 'All';
    maxNotes: number;
    contextUser: UserInfo;
    /** Primary scope entity ID for multi-tenant filtering (FK to Entity table). */
    primaryScopeEntityId?: string;
    /** Primary scope record ID for multi-tenant filtering. */
    primaryScopeRecordId?: string;
    /** Arbitrary secondary scope dimensions for multi-tenant filtering. */
    secondaryScopes?: Record<string, SecondaryScopeValue>;
    /**
     * Optional secondary scope configuration from the agent.
     * Defines per-dimension inheritance modes and validation rules.
     */
    secondaryScopeConfig?: SecondaryScopeConfig | null;
    /**
     * Optional reranker configuration for two-stage retrieval.
     */
    rerankerConfig?: RerankerConfiguration | null;
    /**
     * Optional observability context for tracing reranking operations.
     */
    observability?: NotesObservabilityOptions;
    /**
     * Inject only shared notes — those with no `UserID` — whatever `userId` says. Set for a run with an
     * audience (`ExecuteAgentParams.Audience`): a note scoped to one user is that user's memory and must not be
     * shown to a room. Agent, company and multi-tenant scope matching still apply. Enforced by an explicit
     * `UserID == null` filter on both the cache and the semantic path; an undefined `userId` does NOT mean
     * "shared only" on the semantic path (`AIEngine`'s base filter skips the user check when it is undefined).
     */
    SharedOnly?: boolean;
    /**
     * Maximum number of top-K slots reserved in Lane 1 (Canon Lane) for authoritative canonical notes
     * (adapter-approved via `IsCanonicalApprovedNote`), bounded by `maxNotes`. Defaults to `2`. Set to `0` to disable Canon Lane
     * reservation.
     */
    maxCanonNotes?: number;
    /**
     * The current conversation, when known. A recent `Provisional` note recorded from this conversation
     * (or created for `userId`) receives the Dynamic Lane's in-conversation boost (Finding 61).
     */
    conversationId?: string;
    /** Executing metadata provider; secondary providers never read primary AIEngine memory caches (Astra R14-H1). */
    provider?: IMetadataProvider;
}

/**
 * Parameters for retrieving examples in a specific context
 */
export interface GetExamplesParams {
    agentId: string;
    userId?: string;
    companyId?: string;
    currentInput?: string;
    strategy: 'Semantic' | 'Recent' | 'Rated';
    maxExamples: number;
    contextUser: UserInfo;
    /** Primary scope entity ID for multi-tenant filtering (FK to Entity table). */
    primaryScopeEntityId?: string;
    /** Primary scope record ID for multi-tenant filtering. */
    primaryScopeRecordId?: string;
    /** Arbitrary secondary scope dimensions for multi-tenant filtering. */
    secondaryScopes?: Record<string, SecondaryScopeValue>;
    /**
     * Optional secondary scope configuration from the agent.
     * Defines per-dimension inheritance modes and validation rules.
     */
    secondaryScopeConfig?: SecondaryScopeConfig | null;
    /**
     * Optional reranker configuration. Examples are reranked only when it is enabled and its
     * `rerankExamples` flag is true.
     */
    // case-violation-ok-legacy-back-compat: matches GetNotesParams.rerankerConfig and this interface's other camelCase members
    rerankerConfig?: RerankerConfiguration | null;
    /**
     * Optional observability context for tracing the examples rerank, as for notes.
     */
    // case-violation-ok-legacy-back-compat: matches GetNotesParams.observability and this interface's other camelCase members
    observability?: NotesObservabilityOptions;
    /** Inject only shared examples (no `UserID`). See {@link GetNotesParams.SharedOnly}. */
    SharedOnly?: boolean;
    /** Executing metadata provider; secondary providers never read primary AIEngine memory caches (Astra R14-H1). */
    provider?: IMetadataProvider;
}

/** The note fields the injected prompt text is built from; a field the reader may not read is absent. */
type NoteView = NoteInjectionView;

/** The example fields the injected prompt text is built from; a field the reader may not read is absent. */
type ExampleView = Partial<Pick<MJAIAgentExampleEntity, 'ExampleInput' | 'ExampleOutput' | 'SuccessScore'>>;

/** The fields of a note or example the vector pre-filter reads: its user and its multi-tenant scope. */
type ScopedMemoryFields = Pick<MJAIAgentNoteEntity, 'UserID' | 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>;

/**
 * Central service for retrieving and formatting notes/examples for injection into agent context.
 * Implements multi-dimensional scoping (Agent, User, Company) with 8 priority levels.
 */
export class AgentContextInjector {
    /**
     * Retrieve notes for a specific agent execution context.
     * Implements multi-dimensional scoping and injection strategy.
     */
    async GetNotesForContext(params: GetNotesParams): Promise<MJAIAgentNoteEntity[]> {
        const isSecondary = Boolean(params.provider && !IsEngineBoundToProvider(AIEngine.Instance, params.provider));
        // Semantic search uses primary-scoped vector index only (Astra R14-H1).
        if (!isSecondary && params.strategy === 'Relevant' && params.currentInput) {
            return await this.getNotesViaSemanticSearch(params);
        }
        return await this.queryNotesWithScoping(params);
    }

    /** Retrieve examples for an agent execution context with multi-dimensional scoping. */
    async GetExamplesForContext(params: GetExamplesParams): Promise<MJAIAgentExampleEntity[]> {
        const isSecondary = Boolean(params.provider && !IsEngineBoundToProvider(AIEngine.Instance, params.provider));
        // Semantic search uses primary-scoped vector index only (Astra R14-H1).
        if (!isSecondary && params.strategy === 'Semantic' && params.currentInput) {
            return await this.getExamplesViaSemanticSearch(params);
        }
        return await this.queryExamplesWithScoping(params);
    }

    /**
     * Get notes using semantic search via AIEngine.
     * Supports optional two-stage retrieval with reranking for improved relevance.
     *
     * When reranking is enabled:
     * 1. Fetch N * retrievalMultiplier candidates via vector search
     * 2. Rerank candidates using configured reranker
     * 3. Return top N reranked results, or the top N vector search results when no candidate reached
     *    the rerank threshold
     *
     * Fallback behavior (controlled by config.fallbackOnError):
     * - If true: On reranking failure, gracefully falls back to vector search results
     * - If false: Propagates reranking errors to caller
     */
    private async getNotesViaSemanticSearch(params: GetNotesParams): Promise<MJAIAgentNoteEntity[]> {
        if (params.maxNotes <= 0) {
            return [];
        }
        const config = params.rerankerConfig;

        // Calculate candidates to fetch (more if reranking enabled, and deep enough to absorb Lane 1 Canon picks)
        const canonBudget = ResolveCanonBudget(params.maxNotes, params.maxCanonNotes);
        const fetchCount = config?.enabled
            ? params.maxNotes * config.retrievalMultiplier
            : params.maxNotes + canonBudget;

        // Build scope pre-filter so FindNearest only returns scope-valid (and, under SharedOnly, shared) candidates
        const scopePreFilter = this.buildScopePreFilter<NoteEmbeddingMetadata>(params, m => m.noteEntity);
        if (IsVerboseLoggingEnabled()) {
            LogStatus(`AgentContextInjector: primaryScopeEntityId=${params.primaryScopeEntityId}, primaryScopeRecordId=${params.primaryScopeRecordId}, secondaryScopes=${JSON.stringify(params.secondaryScopes)}, secondaryScopeConfig=${JSON.stringify(params.secondaryScopeConfig)}, hasPreFilter=${!!scopePreFilter}`);
        }

        // Stage 1: Vector search (scope filtering happens inside FindNearest)
        const matches = await AIEngine.Instance.FindSimilarAgentNotes(
            params.currentInput!,
            params.agentId,
            params.userId,
            params.companyId,
            fetchCount,
            MIN_DYNAMIC_SIMILARITY,
            scopePreFilter
        );

        if (IsVerboseLoggingEnabled()) {
            LogStatus(`AgentContextInjector: FindSimilarAgentNotes returned ${matches.length} matches: ${matches.map(m => m.note.SecondaryScopes || 'GLOBAL').join(', ')}`);
        }

        // Lane 1 (Canon Lane): reserve up to maxCanonNotes for canonical notes + always-on agent Constraints
        const canonSelected = await this.selectCanonLaneSemantic(params, matches, scopePreFilter);
        const remainingSlots = params.maxNotes - canonSelected.length;
        if (remainingSlots <= 0) {
            return canonSelected.slice(0, params.maxNotes);
        }

        // Lane 2 (Dynamic Lane): exclude Lane 1 picks, enforce injectable status, rank by authority-boosted score
        const dynamicMatches = PrepareDynamicLaneMatches(matches, canonSelected, { UserID: params.userId, ConversationID: params.conversationId });
        if (!config?.enabled || dynamicMatches.length <= 1) {
            return [...canonSelected, ...dynamicMatches.slice(0, remainingSlots).map(m => m.note)];
        }

        return this.rerankDynamicNotes(canonSelected, dynamicMatches, remainingSlots, params, config);
    }

    /**
     * Selects Lane 1 (Canon Lane) notes for the semantic path:
     * 1. Always-on in-scope adapter-approved canonical `Constraint` notes scoped to `params.agentId`.
     * 2. In-scope adapter-approved canonical notes clearing `MIN_CANON_SIMILARITY` (0.45), queried with a
     *    Canon-only filter when cached canonical notes exist so higher-similarity non-canonical preferences
     *    cannot push them out of `topK`.
     */
    private async selectCanonLaneSemantic(
        params: GetNotesParams,
        mainMatches: NoteMatchResult[],
        scopePreFilter: ((metadata: NoteEmbeddingMetadata) => boolean) | undefined
    ): Promise<MJAIAgentNoteEntity[]> {
        const canonBudget = ResolveCanonBudget(params.maxNotes, params.maxCanonNotes);
        if (canonBudget <= 0) {
            return [];
        }

        const cachedInScopeCanon = Array.isArray(AIEngine.Instance.AgentNotes)
            ? this.filterNotesByScoping(AIEngine.Instance.AgentNotes, params).filter(n => IsCanonicalApprovedNote(n))
            : [];

        const alwaysOnCandidates: MJAIAgentNoteEntity[] = cachedInScopeCanon.filter(n =>
            IsAlwaysOnAgentConstraint(n, params.agentId)
        );
        const simCandidates: NoteMatchResult[] = [];

        if (cachedInScopeCanon.length > 0) {
            const canonPreFilter = (metadata: NoteEmbeddingMetadata): boolean =>
                metadata.noteEntity != null &&
                IsCanonicalApprovedNote(metadata.noteEntity) &&
                (!scopePreFilter || scopePreFilter(metadata));
            const canonVectorMatches = await AIEngine.Instance.FindSimilarAgentNotes(
                params.currentInput!,
                params.agentId,
                params.userId,
                params.companyId,
                canonBudget,
                MIN_CANON_SIMILARITY,
                canonPreFilter
            );
            for (const m of canonVectorMatches) {
                if (IsCanonicalApprovedNote(m.note) && m.similarity >= MIN_CANON_SIMILARITY && IsInjectableCandidateNote(m.note)) {
                    simCandidates.push(m);
                }
            }
        }

        for (const m of mainMatches) {
            if (!IsCanonicalApprovedNote(m.note) || !IsInjectableCandidateNote(m.note)) continue;
            if (IsAlwaysOnAgentConstraint(m.note, params.agentId)) {
                alwaysOnCandidates.push(m.note);
            } else if (m.similarity >= MIN_CANON_SIMILARITY) {
                simCandidates.push(m);
            }
        }

        return DedupeAndCapCanonLane(alwaysOnCandidates, simCandidates, canonBudget);
    }

    /** Stage 2 rerank for remaining Dynamic Lane slots after Lane 1 Canon selection. */
    private async rerankDynamicNotes(
        canonSelected: MJAIAgentNoteEntity[],
        dynamicMatches: NoteMatchResult[],
        remainingSlots: number,
        params: GetNotesParams,
        config: RerankerConfiguration
    ): Promise<MJAIAgentNoteEntity[]> {
        if (IsVerboseLoggingEnabled()) {
            LogStatus(`AgentContextInjector: Reranking ${dynamicMatches.length} dynamic candidates to top ${remainingSlots}`);
        }
        const rerankerService = RerankerService.Instance;

        try {
            const rerankResult = await rerankerService.rerankNotes(
                dynamicMatches,
                params.currentInput!,
                config,
                params.contextUser,
                this.rerankObservability(params.observability)
            );

            if (rerankResult.notes.length === 0) {
                this.logEmptyRerank('note', config);
                return [...canonSelected, ...dynamicMatches.slice(0, remainingSlots).map(m => m.note)];
            }

            const result = [...canonSelected, ...rerankResult.notes.slice(0, remainingSlots).map(m => m.note)];
            if (IsVerboseLoggingEnabled()) {
                LogStatus(`AgentContextInjector: Returning ${result.length} notes after reranking`);
            }
            return result;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (config.fallbackOnError) {
                if (IsVerboseLoggingEnabled()) {
                    LogStatus(`AgentContextInjector: Reranking failed (${message}), falling back to vector search results`);
                }
                return [...canonSelected, ...dynamicMatches.slice(0, remainingSlots).map(m => m.note)];
            }
            LogError(`AgentContextInjector: Reranking failed and fallbackOnError is false: ${message}`);
            throw error;
        }
    }

    /**
     * Get examples using semantic search via AIEngine.
     * Supports an optional reranking stage, off unless the reranker configuration sets `rerankExamples`.
     *
     * When example reranking is on:
     * 1. Fetch N * retrievalMultiplier candidates via vector search
     * 2. Rerank candidates with the same reranker and threshold as notes
     * 3. Return top N reranked results, falling back as config.fallbackOnError says, or the top N
     *    vector search results when no candidate reached the rerank threshold
     */
    private async getExamplesViaSemanticSearch(params: GetExamplesParams): Promise<MJAIAgentExampleEntity[]> {
        const config = this.exampleRerankerConfig(params);

        // Calculate candidates to fetch (more if reranking examples)
        const fetchCount = config
            ? params.maxExamples * config.retrievalMultiplier
            : params.maxExamples;

        // Build scope pre-filter so FindNearest only returns scope-valid (and, under SharedOnly, shared) candidates
        const scopePreFilter = this.buildScopePreFilter<ExampleEmbeddingMetadata>(params, m => m.exampleEntity);

        const matches = await AIEngine.Instance.FindSimilarAgentExamples(
            params.currentInput!,
            params.agentId,
            params.userId,
            params.companyId,
            fetchCount,
            0.5,
            scopePreFilter
        );

        if (!config || matches.length <= 1) {
            // Return entities directly from vector service (no database round-trip or LLM rerank needed)
            return matches.slice(0, params.maxExamples).map(m => m.example);
        }
        return this.rerankExamples(matches, params, config);
    }

    /**
     * Logs a rerank that kept nothing. Its caller then keeps the vector search order, as if reranking
     * were off: rerank scores need not be calibrated (a DecisionReranker's are uncalibrated
     * probabilities), so a threshold that drops every candidate is not evidence that none is relevant.
     * This is not a failure, so it does not depend on fallbackOnError.
     */
    private logEmptyRerank(kind: 'note' | 'example', config: RerankerConfiguration): void {
        if (IsVerboseLoggingEnabled()) {
            LogStatus(`AgentContextInjector: No ${kind} reached the rerank threshold (${config.minRelevanceThreshold}), keeping the vector search results`);
        }
    }

    /** The observability options a rerank runs under, from the caller's, or none. */
    private rerankObservability(observability: NotesObservabilityOptions | undefined): RerankObservabilityOptions | undefined {
        return observability ? {
            agentRunID: observability.agentRunID,
            parentStepID: observability.parentStepID,
            stepNumber: observability.stepNumber,
            OnStepCreated: observability.OnStepCreated
        } : undefined;
    }

    /**
     * The reranker configuration for examples: the agent's configuration when it is enabled and sets
     * `rerankExamples` to true, otherwise null.
     */
    private exampleRerankerConfig(params: GetExamplesParams): RerankerConfiguration | null {
        const config = params.rerankerConfig;
        return config?.enabled && config.rerankExamples === true ? config : null;
    }

    /**
     * Stage 2 for examples: reranks the vector search candidates and returns the top N. On failure, falls
     * back to the vector search results when config.fallbackOnError is true, and throws otherwise. When no
     * candidate reaches the threshold, returns the top N vector search results.
     */
    private async rerankExamples(
        matches: ExampleMatchResult[],
        params: GetExamplesParams,
        config: RerankerConfiguration
    ): Promise<MJAIAgentExampleEntity[]> {
        if (IsVerboseLoggingEnabled()) {
            LogStatus(`AgentContextInjector: Reranking ${matches.length} example candidates to top ${params.maxExamples}`);
        }
        try {
            const reranked = await RerankerService.Instance.RerankExamples(
                matches,
                params.currentInput!,
                config,
                params.contextUser,
                this.rerankObservability(params.observability)
            );
            if (reranked.length === 0) {
                this.logEmptyRerank('example', config);
                return matches.slice(0, params.maxExamples).map(m => m.example);
            }
            return reranked.slice(0, params.maxExamples).map(m => m.example);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (config.fallbackOnError) {
                if (IsVerboseLoggingEnabled()) {
                    LogStatus(`AgentContextInjector: Example reranking failed (${message}), falling back to vector search results`);
                }
                return matches.slice(0, params.maxExamples).map(m => m.example);
            }
            LogError(`AgentContextInjector: Example reranking failed and fallbackOnError is false: ${message}`);
            throw error;
        }
    }

    /**
     * Build a pre-filter callback for vector search that enforces secondary scope rules and, under
     * `SharedOnly`, keeps only entries with no `UserID`. Returns undefined when neither applies (no filtering
     * needed).
     *
     * The `SharedOnly` check is explicit because the vector search's own base filter cannot express it:
     * `AIEngine.composeNoteFilters` / `composeExampleFilters` skip the user check entirely when `userId` is
     * undefined, so passing no user would let every user's entries through.
     *
     * @param params - Note or example params containing scope and secondaryScopeConfig
     * @param entityExtractor - Function to extract the scoped entity from the embedding metadata
     */
    private buildScopePreFilter<TMetadata>(
        params: GetNotesParams | GetExamplesParams,
        entityExtractor: (metadata: TMetadata) => ScopedMemoryFields
    ): ((metadata: TMetadata) => boolean) | undefined {
        // Always enforce matchesSecondaryScope unconditionally so notes/examples carrying a
        // PrimaryScopeRecordID or SecondaryScopes are rejected on unscoped runs (F-03).
        return (metadata: TMetadata): boolean => {
            const entity = entityExtractor(metadata);
            if (params.SharedOnly && entity.UserID != null) return false;
            return this.matchesSecondaryScope(
                entity, params.primaryScopeEntityId, params.primaryScopeRecordId, params.secondaryScopes, params.secondaryScopeConfig);
        };
    }

    /**
     * Query notes using multi-dimensional scoping priority.
     * Implements 8-level scoping hierarchy from most specific to least specific.
     */
    private async queryNotesWithScoping(params: GetNotesParams): Promise<MJAIAgentNoteEntity[]> {
        // Serve from the AIEngine cache (AgentNotes is loaded unfiltered as entity objects by AIEngineBase)
        // and filter in-memory — mirrors queryExamplesWithScoping. The context injector runs on EVERY agent
        // invocation, so a per-call RunView here is a redundant DB round-trip for an entity an engine already
        // holds (flagged by the redundancy telemetry).
        if (params.maxNotes <= 0) {
            return [];
        }
        const isSecondary = Boolean(params.provider && !IsEngineBoundToProvider(AIEngine.Instance, params.provider));
        const { Notes: allNotes, NoteTypes: noteTypes } = isSecondary
            ? await LoadSecondaryProviderNotesAndTypes(params.provider!, params.contextUser)
            : { Notes: AIEngine.Instance.AgentNotes ?? [], NoteTypes: AIEngine.Instance.AgentNoteTypes ?? [] };
        const filtered = this.filterNotesByScoping(allNotes, params);
        if (filtered.length === 0) {
            return [];
        }
        const canonBudget = ResolveCanonBudget(params.maxNotes, params.maxCanonNotes);
        const canonSelected = canonBudget > 0
            ? this.sortCanonNotesForScoping(filtered.filter(n => IsCanonicalApprovedNote(n)), params.strategy, noteTypes).slice(0, canonBudget)
            : [];

        const remainingSlots = params.maxNotes - canonSelected.length;
        if (remainingSlots <= 0) {
            return canonSelected.slice(0, params.maxNotes);
        }

        const canonIds = new UUIDSet(canonSelected.map(n => n.ID).filter(Boolean));
        const dynamicPool = filtered.filter(n => !(n.ID && canonIds.Has(n.ID)));
        const dynamicSelected = this.sortNotes(dynamicPool, params.strategy, noteTypes).slice(0, remainingSlots);
        return [...canonSelected, ...dynamicSelected];
    }

    /** Orders Lane 1 canonical notes on the cache path: always-on Constraints first, then Constraint-type, then strategy order. */
    private sortCanonNotesForScoping(
        canonNotes: MJAIAgentNoteEntity[],
        strategy: 'Relevant' | 'Recent' | 'All',
        noteTypes: MJAIAgentNoteTypeEntity[]
    ): MJAIAgentNoteEntity[] {
        const strategySorted = this.sortNotes(canonNotes, strategy, noteTypes);
        return strategySorted.sort((a, b) => (b.Type === 'Constraint' ? 1 : 0) - (a.Type === 'Constraint' ? 1 : 0));
    }

    /**
     * Filters the cached AgentNotes to the injectable statuses (Active, Provisional) and to those matching
     * this request's scope. Mirrors {@link filterExamplesByScoping}. Each MJ-internal
     * dimension (Agent/User/Company) matches the param value OR null when the param is provided, and MUST be
     * null when the param is absent — exactly the union of the 8 priority levels the old SQL filter built.
     * Multi-tenant secondary scoping reuses {@link matchesSecondaryScope} (the same matcher the examples path
     * already uses), so notes and examples share one in-memory scoping definition.
     */
    protected filterNotesByScoping(notes: MJAIAgentNoteEntity[], params: GetNotesParams): MJAIAgentNoteEntity[] {
        // Walk BaseAgentID prototype ancestors on the executing provider's catalog (Astra R14-H1).
        const catalogEngine = params.provider && !IsEngineBoundToProvider(AIEngine.Instance, params.provider)
            ? GetProviderScopedAIEngine(params.provider, params.contextUser)
            : AIEngine.Instance;
        const ancestorAgentIdSet = new UUIDSet(
            params.agentId && typeof catalogEngine.GetAgentInheritanceChain === 'function'
                ? catalogEngine.GetAgentInheritanceChain(params.agentId).slice(0, -1).map(a => a.ID)
                : []
        );

        return notes.filter(note => {
            // Same injectable set (Active + Provisional) the semantic path uses, so the two paths agree.
            if (!IsInjectableNoteStatus(note.Status)) {
                return false;
            }
            let agentOk: boolean;
            if (params.agentId) {
                const isGlobal = note.AgentID == null;
                const isDirect = note.AgentID != null && UUIDsEqual(note.AgentID, params.agentId);
                const isInheritedOrgNote =
                    note.AgentID != null &&
                    note.UserID == null &&
                    ancestorAgentIdSet.Has(note.AgentID);
                agentOk = isGlobal || isDirect || isInheritedOrgNote;
            } else {
                agentOk = note.AgentID == null;
            }
            // Under SharedOnly a user's own note is left out even for that user: the run's output is for a room.
            const userOk = params.userId && !params.SharedOnly ? (note.UserID == null || UUIDsEqual(note.UserID, params.userId)) : note.UserID == null;
            const companyOk = params.companyId ? (note.CompanyID == null || UUIDsEqual(note.CompanyID, params.companyId)) : note.CompanyID == null;
            if (!(agentOk && userOk && companyOk)) {
                return false;
            }
            // Enforce scope matching unconditionally so scoped notes (e.g. visitor recaps) are
            // rejected whenever the run does not supply a matching primary/secondary scope (F-03).
            return this.matchesSecondaryScope(note, params.primaryScopeEntityId, params.primaryScopeRecordId, params.secondaryScopes, params.secondaryScopeConfig);
        });
    }

    /**
     * Query examples using multi-dimensional scoping priority
     */
    private async queryExamplesWithScoping(params: GetExamplesParams): Promise<MJAIAgentExampleEntity[]> {
        const isSecondary = Boolean(params.provider && !IsEngineBoundToProvider(AIEngine.Instance, params.provider));
        const allExamples = isSecondary
            ? await LoadSecondaryProviderExamples(params.provider!, params.contextUser)
            : (AIEngine.Instance.AgentExamples ?? []);

        // Filter examples matching our scoping criteria
        const filtered = this.filterExamplesByScoping(allExamples, params);
        if (filtered.length === 0) {
            return [];
        }

        // Sort based on strategy
        const sorted = this.sortExamples(filtered, params.strategy);

        // Return top N results
        return sorted.slice(0, params.maxExamples);
    }

    /**
     * Filter examples using multi-dimensional scoping priority.
     * Implements 4-level scoping hierarchy for examples (examples are always agent-specific).
     * Also handles multi-tenant secondary scoping when scope params are provided.
     */
    private filterExamplesByScoping(examples: MJAIAgentExampleEntity[], params: GetExamplesParams): MJAIAgentExampleEntity[] {
        return examples.filter(example => {
            // Must be active
            if (example.Status !== 'Active') {
                return false;
            }

            // Must match the agent
            if (!UUIDsEqual(example.AgentID, params.agentId)) {
                return false;
            }

            // Under SharedOnly a user's own example is left out even for that user: the run's output is for a room.
            if (params.SharedOnly && example.UserID != null) {
                return false;
            }

            // Check MJ-internal scoping priority (any of these conditions can match)
            const matchesPriority1 = params.userId && params.companyId &&
                UUIDsEqual(example.UserID, params.userId) && UUIDsEqual(example.CompanyID, params.companyId);

            const matchesPriority2 = params.userId &&
                UUIDsEqual(example.UserID, params.userId) && example.CompanyID == null;

            const matchesPriority3 = params.companyId &&
                example.UserID == null && UUIDsEqual(example.CompanyID, params.companyId);

            const matchesPriority4 = example.UserID == null && example.CompanyID == null;

            const matchesMJScoping = matchesPriority1 || matchesPriority2 || matchesPriority3 || matchesPriority4;
            if (!matchesMJScoping) {
                return false;
            }

            // Enforce multi-tenant scope matching unconditionally so scoped examples are rejected
            // whenever the run has no matching primary/secondary scope (F-03).
            return this.matchesSecondaryScope(example, params.primaryScopeEntityId, params.primaryScopeRecordId, params.secondaryScopes, params.secondaryScopeConfig);
        });
    }

    /**
     * Check if a scoped entity (note or example) matches the secondary scope criteria
     * with per-dimension inheritance.
     * Returns true for: global, primary-only, secondary-only, or fully-scoped matches.
     */
    private matchesSecondaryScope(
        entity: { PrimaryScopeEntityID: string | null; PrimaryScopeRecordID: string | null; SecondaryScopes: string | null },
        primaryScopeEntityId: string | undefined,
        primaryScopeRecordId: string | undefined,
        secondaryScopes: Record<string, SecondaryScopeValue> | undefined,
        scopeConfig?: SecondaryScopeConfig | null
    ): boolean {
        const hasSecondary = secondaryScopes && Object.keys(secondaryScopes).length > 0;
        const allowSecondaryOnly = scopeConfig?.allowSecondaryOnly ?? false;

        // Global entities (no scope at all) always match
        const entityPrimaryRecord = entity.PrimaryScopeRecordID?.trim() ?? '';
        const hasPrimaryRecord = entityPrimaryRecord.length > 0;
        const exampleSecondary = entity.SecondaryScopes?.trim() ?? '';
        const hasExampleSecondary = exampleSecondary.length > 0 && exampleSecondary !== '{}';

        if (!hasPrimaryRecord && !hasExampleSecondary) {
            return true;
        }

        // Handle secondary-only mode
        if (allowSecondaryOnly && !primaryScopeRecordId && hasSecondary) {
            if (!hasPrimaryRecord && hasExampleSecondary) {
                return this.matchSecondaryScopes(exampleSecondary, secondaryScopes!, scopeConfig);
            }
            return false;
        }

        // No primary scope provided - reject any entity carrying primary or secondary scope
        if (!primaryScopeRecordId) {
            return false;
        }

        // Primary scope must match (both entity ID and record ID)
        if (!hasPrimaryRecord || !UUIDsEqual(entityPrimaryRecord, primaryScopeRecordId)) {
            return false;
        }
        if (primaryScopeEntityId && entity.PrimaryScopeEntityID && !UUIDsEqual(entity.PrimaryScopeEntityID, primaryScopeEntityId)) {
            return false;
        }

        // If entity has no secondary scopes, it's an org-level entity - matches
        if (!hasExampleSecondary) {
            return true;
        }

        // Entity has secondary scopes - check with per-dimension inheritance
        if (!hasSecondary) {
            return false;
        }

        return this.matchSecondaryScopes(exampleSecondary!, secondaryScopes!, scopeConfig);
    }

    /**
     * Match secondary scopes with per-dimension inheritance mode.
     *
     * For each dimension in the example's secondary scopes:
     * - 'cascading': Match if user has the same value OR user doesn't have the dimension
     * - 'strict': Match only if user has the exact same value
     */
    private matchSecondaryScopes(
        exampleSecondaryJson: string,
        userSecondary: Record<string, SecondaryScopeValue>,
        scopeConfig?: SecondaryScopeConfig | null
    ): boolean {
        const defaultMode = scopeConfig?.defaultInheritanceMode ?? 'cascading';

        // Build dimension config map for quick lookup
        const dimConfigMap = new Map<string, SecondaryDimension>();
        if (scopeConfig?.dimensions) {
            for (const dim of scopeConfig.dimensions) {
                dimConfigMap.set(dim.name, dim);
            }
        }

        try {
            const exampleScopes = JSON.parse(exampleSecondaryJson) as Record<string, string>;

            // Check each dimension in the example
            for (const [key, exampleValue] of Object.entries(exampleScopes)) {
                const dimConfig = dimConfigMap.get(key);
                const inheritanceMode = dimConfig?.inheritanceMode ?? defaultMode;

                if (inheritanceMode === 'strict') {
                    if (!this.userDimensionMatches(userSecondary[key], exampleValue)) {
                        return false;
                    }
                } else {
                    // Cascading: match if user doesn't have this dimension, or values match
                    const rawValue = userSecondary[key];
                    if (rawValue !== undefined && !this.userDimensionMatches(rawValue, exampleValue)) {
                        return false;
                    }
                }
            }

            // Also check user dimensions for strict mode requirements
            // (ensures user's strict dimensions are present in example if required)
            for (const [key] of Object.entries(userSecondary)) {
                const dimConfig = dimConfigMap.get(key);
                const inheritanceMode = dimConfig?.inheritanceMode ?? defaultMode;

                if (inheritanceMode === 'strict') {
                    const exampleValue = exampleScopes[key];
                    if (exampleValue === undefined) {
                        return false;
                    }
                }
            }

            return true;
        } catch {
            return false;
        }
    }

    /**
     * Check if a user's dimension value matches an example's value.
     * Compares as strings to handle mixed types (numbers, booleans stored as JSON strings).
     */
    private userDimensionMatches(userValue: SecondaryScopeValue | undefined, exampleValue: string): boolean {
        if (userValue === undefined) return false;
        if (Array.isArray(userValue)) return userValue.map(String).includes(exampleValue);
        return String(userValue) === exampleValue;
    }

    /**
     * Sort examples based on the specified strategy
     */
    private sortExamples(examples: MJAIAgentExampleEntity[], strategy: 'Semantic' | 'Recent' | 'Rated'): MJAIAgentExampleEntity[] {
        // Create a copy to avoid mutating the original array
        const sorted = [...examples];

        if (strategy === 'Rated') {
            // Sort by SuccessScore DESC, then by creation date DESC
            sorted.sort((a, b) => {
                const scoreA = a.SuccessScore ?? 0;
                const scoreB = b.SuccessScore ?? 0;

                if (scoreB !== scoreA) {
                    return scoreB - scoreA;
                }

                // Tie-breaker: most recent first
                const dateA = ToEpochMs(a.__mj_CreatedAt);
                const dateB = ToEpochMs(b.__mj_CreatedAt);
                return dateB - dateA;
            });
        } else {
            // 'Recent' strategy (or default): sort by creation date DESC
            sorted.sort((a, b) => {
                const dateA = ToEpochMs(a.__mj_CreatedAt);
                const dateB = ToEpochMs(b.__mj_CreatedAt);
                return dateB - dateA;
            });
        }

        return sorted;
    }

    /**
     * Sort notes based on the specified strategy.
     * For non-Recent strategies, uses AgentNoteType.Priority from cached note types.
     */
    private sortNotes(
        notes: MJAIAgentNoteEntity[],
        strategy: 'Relevant' | 'Recent' | 'All',
        noteTypes: MJAIAgentNoteTypeEntity[]
    ): MJAIAgentNoteEntity[] {
        const sorted = [...notes];
        const priorityByTypeId = new Map<string, number>();

        for (const noteType of noteTypes) {
            priorityByTypeId.set(noteType.ID, noteType.Priority);
        }

        const getPriority = (note: MJAIAgentNoteEntity): number => {
            const noteTypeId = note.AgentNoteTypeID;
            if (!noteTypeId) {
                return Number.MAX_SAFE_INTEGER;
            }

            const priority = priorityByTypeId.get(noteTypeId);
            return typeof priority === 'number' ? priority : Number.MAX_SAFE_INTEGER;
        };

        if (strategy === 'Recent') {
            sorted.sort((a, b) => {
                const dateA = ToEpochMs(a.__mj_CreatedAt);
                const dateB = ToEpochMs(b.__mj_CreatedAt);
                return dateB - dateA;
            });
            return sorted;
        }

        sorted.sort((a, b) => {
            const priorityA = getPriority(a);
            const priorityB = getPriority(b);

            if (priorityA !== priorityB) {
                return priorityA - priorityB;
            }

            const dateA = ToEpochMs(a.__mj_CreatedAt);
            const dateB = ToEpochMs(b.__mj_CreatedAt);
            return dateB - dateA;
        });

        return sorted;
    }

    /**
     * Format notes for injection into agent prompt.
     * Includes memory policy explaining scope precedence for conflict resolution.
     *
     * Provisional notes (written in-flight by an agent, awaiting Memory Manager
     * hardening) render in their own block FIRST and carry higher precedence
     * under recency-wins semantics: a freshly stated preference must beat a
     * months-old vetted one. The trust tradeoff is deliberate (PR #2761) and
     * contained upstream by the write-path guards (descriptive types only,
     * scope clamp, per-run cap, TTL).
     *
     * The notes come from the AI engine's cache, which holds every field whoever the run is for.
     * Pass the run's user as `contextUser` and the text carries only the fields that user may read:
     * a note whose body they may not read is left out, and an unreadable scope field reads as unset.
     * Without a user the notes render in full, which is right only for server-internal callers.
     *
     * @param notes - Array of notes to format
     * @param includeMemoryPolicy - Whether to include the memory policy preamble (default: true)
     * @param contextUser - The user the run is for; the text is limited to the fields they may read
     */
    FormatNotesForInjection(notes: MJAIAgentNoteEntity[], includeMemoryPolicy: boolean = true, contextUser?: UserInfo): string {
        const views = this.noteViewsForReader(notes, contextUser).filter(n => 'Note' in n);
        if (views.length === 0) return '';

        const lines: string[] = [];

        if (includeMemoryPolicy) {
            AppendFiveTierMemoryPolicy(lines);
        }

        const canonicalConstraints = views.filter(n => IsCanonicalApprovedNote(n) && n.Type === 'Constraint');
        const canonicalBehavioural = views.filter(n => IsCanonicalApprovedNote(n) && n.Type !== 'Constraint');
        const provisional = views.filter(n => !IsCanonicalApprovedNote(n) && n.Status === 'Provisional');
        const established = SortTier5EstablishedNotes(views.filter(n => !IsCanonicalApprovedNote(n) && n.Status !== 'Provisional'));

        if (canonicalConstraints.length > 0) {
            lines.push(`🔒 CANONICAL CONSTRAINTS (${canonicalConstraints.length} — non-negotiable)`);
            lines.push('');
            for (const note of canonicalConstraints) {
                AppendNoteInjectionLines(lines, note, false, true);
            }
        }

        if (canonicalBehavioural.length > 0) {
            lines.push(`📘 CANONICAL BEHAVIOURAL RULES (${canonicalBehavioural.length} — approved behaviour)`);
            lines.push('');
            for (const note of canonicalBehavioural) {
                AppendNoteInjectionLines(lines, note, false, true);
            }
        }

        if (provisional.length > 0) {
            lines.push(`📝 RECENT NOTES (${provisional.length} provisional — newest signal)`);
            lines.push('');
            for (const note of provisional) {
                AppendNoteInjectionLines(lines, note, true, false);
            }
        }

        if (established.length > 0) {
            lines.push(`📝 AGENT NOTES (${established.length})`);
            lines.push('');
            for (const note of established) {
                AppendNoteInjectionLines(lines, note, false, false);
            }
        }

        lines.push('---');
        return lines.join('\n');
    }

    /** The fields each note renders from, without those `contextUser` may not read. */
    private noteViewsForReader(notes: MJAIAgentNoteEntity[], contextUser: UserInfo | undefined): NoteView[] {
        const views: NoteView[] = notes.map(n => ({
            Status: n.Status, Type: n.Type, Note: n.Note, __mj_CreatedAt: n.__mj_CreatedAt, AgentID: n.AgentID,
            UserID: n.UserID, CompanyID: n.CompanyID, PrimaryScopeRecordID: n.PrimaryScopeRecordID, SecondaryScopes: n.SecondaryScopes,
            IsCanonical: n.IsCanonical, CanonApprovedByUserID: n.CanonApprovedByUserID, CanonApprovedAt: n.CanonApprovedAt, AuthorType: n.AuthorType,
        }));
        return this.projectForReader(notes[0]?.EntityInfo, views, contextUser);
    }

    /** The fields each example renders from, without those `contextUser` may not read. */
    private exampleViewsForReader(examples: MJAIAgentExampleEntity[], contextUser: UserInfo | undefined): ExampleView[] {
        const views: ExampleView[] = examples.map(e => ({
            ExampleInput: e.ExampleInput, ExampleOutput: e.ExampleOutput, SuccessScore: e.SuccessScore,
        }));
        return this.projectForReader(examples[0]?.EntityInfo, views, contextUser);
    }

    /** Field values keyed by field name, projected to what `contextUser` may read; unchanged without a user. */
    private projectForReader<T extends object>(entityInfo: EntityInfo | undefined, rows: T[], contextUser: UserInfo | undefined): T[] {
        if (!contextUser || rows.length === 0) {
            return rows;
        }
        // The notes and examples are the AI engine's cached rows, so its provider resolves their metadata.
        return ProjectEntityValueRowsForUser(AIEngine.Instance.Provider, entityInfo, rows, contextUser) ?? rows;
    }

    /**
     * Format examples for injection into agent prompt. As for {@link FormatNotesForInjection}, pass
     * the run's user as `contextUser` and the text carries only the fields that user may read; an
     * example with neither input nor output readable is left out.
     *
     * @param examples - Array of examples to format
     * @param contextUser - The user the run is for; the text is limited to the fields they may read
     */
    FormatExamplesForInjection(examples: MJAIAgentExampleEntity[], contextUser?: UserInfo): string {
        const views = this.exampleViewsForReader(examples, contextUser).filter(e => 'ExampleInput' in e || 'ExampleOutput' in e);
        if (views.length === 0) return '';

        const lines: string[] = [
            `💡 RELEVANT EXAMPLES (${views.length})`,
            ''
        ];

        for (let i = 0; i < views.length; i++) {
            const example = views[i];
            lines.push(`Example ${i + 1}:`);
            lines.push(`Q: ${example.ExampleInput ?? ''}`);
            lines.push(`A: ${example.ExampleOutput ?? ''}`);

            if (example.SuccessScore) {
                lines.push(`  (Success Score: ${example.SuccessScore}/100)`);
            }

            lines.push('');
        }

        lines.push('---');
        return lines.join('\n');
    }
}
