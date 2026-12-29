/**
 * @fileoverview Agent pre-execution RAG — Phase 1C of plans/search-scopes-rag-plus.md.
 *
 * Runs in parallel with the rest of `BaseAgent.Execute()` Phase 2 to retrieve and inject
 * scoped search context before the agent's first LLM call. Follows the same pattern as
 * `AgentContextInjector` (notes/examples) so the two subsystems coexist cleanly:
 *
 *   1. Load the agent's active `AIAgentSearchScope` rows where Phase IN ('PreExecution','Both')
 *      and the row is within its Status + StartAt/EndAt window.
 *   2. For each active scope, check that the acting user may SEARCH it, through the shared
 *      `SearchScopePermissionResolver` with the agent (and the run's lone active skill, if any) as
 *      principals and the run's tenant; the bar is above `Read`, as in the Scoped Search action.
 *      Under an audience (`audienceReaders`), every reader must pass the same gate. A refused scope
 *      is skipped and logged as `Forbidden` (one row per refused reader, naming them).
 *   3. Render the `QueryTemplateID` via MJ TemplateEngineServer (or fall back to `lastUserMessage`).
 *   4. Call `SearchEngine.Search()` with `ScopeIDs: [scopeId]`, honoring per-agent overrides
 *      (MaxResults, MinScore, FusionWeightsOverride), the agent's multi-tenant context
 *      (PrimaryScopeRecordID, SecondaryScopes) and the run's audience (`SearchParams.Audience`).
 *      The engine fuses every lane the scope runs — vector, full-text, entity and the Semantic Graph
 *      lane (`GraphSearchProvider`, available once MJAPI registers the graph expansion service; a global
 *      scope runs it, a bounded scope runs it when it lists that provider). The audience reaches the graph
 *      lane as `ScopeConstraints.AudienceReaders`, so its traversal never passes through a node a reader
 *      cannot see; with no active graph the lane returns nothing.
 *   5. Cross-scope RRF when multiple scopes produced results.
 *   6. Format results as a `<retrieved_context>` system message and return.
 *
 * @module @memberjunction/ai-agents
 */

import { AgentExecutionContext, IsVerboseLoggingEnabled, LogError, LogStatus, LogStatusEx, RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    MJAIAgentEntity,
    MJAIAgentSearchScopeEntity,
    MJAISkillEntity,
    SearchEngineBase,
    MJSearchScopeEntity,
    MJTemplateEntityExtended,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';

function isEngineBoundToSameDatabase(engine: unknown, provider: IMetadataProvider | undefined): boolean {
    if (!provider) return true;
    const holder = engine as {
        readonly ProviderToUse?: IMetadataProvider | null;
        readonly Base?: { readonly ProviderToUse?: IMetadataProvider | null };
    } | null | undefined;
    const bound = holder?.ProviderToUse ?? holder?.Base?.ProviderToUse ?? null;
    if (!bound) return !provider.InstanceConnectionString?.trim();
    if (bound === provider) return true;
    const boundConn = bound.InstanceConnectionString?.trim();
    const reqConn = provider.InstanceConnectionString?.trim();
    return Boolean(boundConn && reqConn && boundConn === reqConn);
}
import {
    SearchEngine,
    SearchResultItem,
    SearchContext,
    FusionWeightsByProvider,
    SearchFusion,
    GetSearchScopePermissionResolver,
    EffectivePermission,
    SearchAudience,
} from '@memberjunction/search-engine';
import { TemplateEngineServer } from '@memberjunction/templates';
import { ChatMessage } from '@memberjunction/ai';
import { SecondaryScopeValue } from '@memberjunction/ai-core-plus';

/** `MJ: Search Execution Logs.FailureReason` is NVARCHAR(500). */
const FAILURE_REASON_MAX_LENGTH = 500;

/**
 * Parameters for executing pre-execution RAG for an agent.
 */
export interface AgentPreExecutionRAGParams {
    /** The agent currently being executed. */
    agent: MJAIAgentEntity;
    /** The most recent user message — used as the default query when no template is configured. */
    lastUserMessage: string;
    /** Optional recent messages (role + content) for template rendering. */
    recentMessages?: ChatMessage[];
    /** Optional conversation summary. */
    conversationSummary?: string;
    /** Agent's current payload state. Available to templates under `payload`. */
    payload?: unknown;
    /** Multi-tenant primary scope record ID (flows into `SearchContext.PrimaryScopeRecordID`). */
    primaryScopeRecordId?: string;
    /** Multi-tenant primary scope entity ID. */
    primaryScopeEntityId?: string;
    /** Multi-tenant secondary scope dimensions. */
    secondaryScopes?: Record<string, SecondaryScopeValue>;
    /** Calling user — threaded through to SearchEngine + Metadata. */
    contextUser: UserInfo;
    /**
     * The skills active for this run (`BaseAgent.activeSkillIDsForRun`). Phase 1 of
     * `BaseAgent.Execute()` activates requested and persisted conversation skills before this phase
     * runs, so the set is already settled here. When exactly one skill is active it is the skill
     * principal for the permission gate and the search, as in the Scoped Search action.
     */
    activeSkillIDs?: string[];  // case-violation-ok-legacy-back-compat: named to match the rest of AgentPreExecutionRAGParams (agent, lastUserMessage, contextUser), which predate the rule
    /**
     * The run's audience (`ExecuteAgentParams.Audience`): everyone besides `contextUser` who will see the
     * injected context, as hydrated users. Each must pass the scope gate the caller passes — a refused reader
     * skips the scope and writes a `Forbidden` row naming them — and each search carries them as
     * `SearchParams.Audience`, so only results every reader may read are injected. The caller, or a reader
     * listed twice, is checked once. Empty or omitted: no audience.
     */
    audienceReaders?: UserInfo[];  // case-violation-ok-legacy-back-compat: named to match the rest of AgentPreExecutionRAGParams, which predate the rule
    /** Executing database provider; skips RAG fail-closed on a secondary database (Opus R15-H2). */
    provider?: IMetadataProvider;  // case-violation-ok-legacy-back-compat: matches camelCase convention on AgentPreExecutionRAGParams
    /**
     * Phase 2C: when true, consume SearchEngine.streamSearch() instead of
     * the synchronous Search() per scope. The final aggregate is identical
     * — what changes is that intermediate provider traces are written to
     * `streamingTrace` (when supplied) so the agent's pre-execution
     * scratchpad can show "while you wait" progress. Default false.
     */
    streamingEnabled?: boolean;
    /**
     * Optional sink for streamingEnabled traces. Caller pushes nothing
     * itself — the RAG hook appends one markdown line per provider event
     * per scope. Caller decides what to do with the lines (typically
     * concat into the agent's pre-prompt scratchpad).
     */
    streamingTrace?: string[];
}

/** Structured result of a single scope's search, used for formatting + artifact persistence. */
export interface ScopeSearchResult {
    scopeID: string;
    scopeName: string;
    scopeDescription: string | null;
    scopeIcon: string | null;
    query: string;
    results: SearchResultItem[];
    minScore: number;
}

/** Final aggregate result of `AgentPreExecutionRAG.Execute()`. */
export interface AgentPreExecutionRAGResult {
    /** Formatted `<retrieved_context>` system-message content ready for `unshift()`. */
    formattedSystemMessage: string;
    /** Per-scope result detail (for observability + artifact persistence). */
    perScopeResults: ScopeSearchResult[];
    /** Cross-scope fused result list (deduped, truncated). */
    combinedResults: SearchResultItem[];
    /** Combined search context passed into the engine. */
    searchContext?: SearchContext;
    /** Scope IDs actually queried (inactive/expired ones dropped). */
    queriedScopeIDs: string[];
    /** Raw agent-scope rows used (for debugging). */
    agentScopeRows: MJAIAgentSearchScopeEntity[];
}

/**
 * Orchestrator for agent pre-execution RAG. Stateless — create a fresh instance per call.
 */
export class AgentPreExecutionRAG {
    /**
     * Main entry point. Returns a filled-in `AgentPreExecutionRAGResult` when the agent
     * has any active PreExecution/Both scopes; otherwise returns `null` so callers can
     * skip injection entirely.
     */
    public async Execute(params: AgentPreExecutionRAGParams): Promise<AgentPreExecutionRAGResult | null> {
        if (!params.agent?.ID) return null;
        const ctxManager = AgentExecutionContext?.Instance;
        const activeAgentId = ctxManager?.ActiveAgentID ?? null;
        if (ctxManager && (!activeAgentId || !UUIDsEqual(activeAgentId, params.agent.ID))) {
            return ctxManager.Run(
                {
                    AgentID: params.agent.ID,
                    AgentName: params.agent.Name ?? null,
                    ContextUser: params.contextUser ?? null,
                },
                () => this.executeInsideAgentContext(params),
            );
        }
        return this.executeInsideAgentContext(params);
    }

    private async executeInsideAgentContext(params: AgentPreExecutionRAGParams): Promise<AgentPreExecutionRAGResult | null> {
        // Opus R15-H2: SearchEngineBase / SearchEngine bind to the primary DB singleton; skip fail-closed on a secondary DB.
        if (
            params.provider &&
            (!isEngineBoundToSameDatabase(AIEngine.Instance, params.provider) ||
                !isEngineBoundToSameDatabase(SearchEngineBase.Instance, params.provider))
        ) {
            return null;
        }
        if (typeof SearchEngineBase.Instance.HasActiveAgentScopes === 'function') {
            const hasScopes = await SearchEngineBase.Instance.HasActiveAgentScopes(
                params.agent.ID,
                'PreExecution',
                params.contextUser
            );
            if (!hasScopes) return null;
        }
        await SearchEngineBase.Instance.Config(false, params.contextUser);

        // 1. Load active PreExecution/Both scope rows for this agent (sorted by priority)
        const agentScopeRows = this.loadActiveAgentScopeRows(params.agent.ID);
        if (agentScopeRows.length === 0) return null;

        const searchContext: SearchContext = {
            PrimaryScopeEntityID: params.primaryScopeEntityId,
            PrimaryScopeRecordID: params.primaryScopeRecordId,
            SecondaryScopes: params.secondaryScopes
        };
        const hasContext = !!(searchContext.PrimaryScopeRecordID || (searchContext.SecondaryScopes && Object.keys(searchContext.SecondaryScopes).length > 0));
        const principal = await this.resolveSkillPrincipal(params);
        if (!principal.ok) return null;

        // 2–4. For each agent-scope row, check permission, render the query and run scoped search in parallel
        // while preserving Priority order (agentScopeRows is pre-sorted by Priority ascending).
        const settledResults = await Promise.all(
            agentScopeRows.map(row => this.searchOneAgentScope(row, params, searchContext, hasContext, principal.skill))
        );
        const perScopeResults: ScopeSearchResult[] = settledResults.filter((r): r is ScopeSearchResult => r !== null);
        if (perScopeResults.length === 0) return null;

        // 5. Cross-scope RRF when multiple scopes contributed
        const combined = this.combineAcrossScopes(perScopeResults);

        // 6. Format for system-message injection
        const formatted = this.formatAsSystemMessage(perScopeResults);

        return {
            formattedSystemMessage: formatted,
            perScopeResults,
            combinedResults: combined,
            searchContext: hasContext ? searchContext : undefined,
            queriedScopeIDs: perScopeResults.map(s => s.scopeID),
            agentScopeRows
        };
    }

    /**
     * Load active PreExecution/Both AIAgentSearchScope rows for the agent,
     * sorted by Priority ascending (lower number = higher priority).
     */
    private loadActiveAgentScopeRows(agentID: string): MJAIAgentSearchScopeEntity[] {
        const rows = SearchEngineBase.Instance.GetAgentScopes(agentID, 'PreExecution');
        return [...rows].sort((a, b) => a.Priority - b.Priority);
    }

    /**
     * Resolve + render the query for one agent-scope row, run the search
     * (sync or streaming), and shape the per-scope result. Returns null when
     * the row is unusable (inactive scope, nothing to search, refused scope,
     * empty query, search failure, or empty result set) — the caller decides
     * whether to keep iterating.
     */
    private async searchOneAgentScope(
        row: MJAIAgentSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        searchContext: SearchContext,
        hasContext: boolean,
        skill: MJAISkillEntity | null,
    ): Promise<ScopeSearchResult | null> {
        const scope = await this.searchableScope(row, params, skill);
        if (!scope) return null;

        const query = await this.resolveQuery(row, scope, params);
        if (!query || !query.trim()) return null;

        const fusionWeights = this.parseFusionWeights(row.FusionWeightsOverride);
        const minScore = row.MinScore ?? 0;
        const maxResults = row.MaxResults ?? 10;

        try {
            const sr = params.streamingEnabled
                ? await this.streamSearchOneScope({ scope, query, maxResults, minScore, fusionWeights, searchContext, hasContext, params, skill })
                : await SearchEngine.Instance.Search({
                    Query: query,
                    MaxResults: maxResults,
                    MinScore: minScore,
                    ScopeIDs: [scope.ID],
                    SearchContext: hasContext ? searchContext : undefined,
                    FusionWeightsOverride: fusionWeights,
                    Mode: 'full',
                    // P3.2 — thread AIAgentID so SearchExecutionLog rows
                    // attribute pre-execution RAG searches to the calling
                    // agent. Without this, the analytics dashboard's "top
                    // searches by agent" view is blind to the RAG path.
                    AIAgentID: params.agent.ID,
                    // The skill principal the gate judged, bound as Principals.SkillID (as the action does).
                    AISkillID: skill?.ID,
                    // The readers the gate judged: the engine keeps only results every one of them may read.
                    Audience: this.searchAudience(params),
                }, params.contextUser);

            if (sr.Success && sr.Results.length > 0) {
                return {
                    scopeID: scope.ID,
                    scopeName: scope.Name,
                    scopeDescription: scope.Description,
                    scopeIcon: scope.Icon,
                    query,
                    results: sr.Results,
                    minScore,
                };
            }
            if (!sr.Success) {
                LogError(`AgentPreExecutionRAG: Search in scope "${scope.Name}" failed: ${sr.ErrorMessage}`);
            }
            return null;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`AgentPreExecutionRAG: Exception searching scope "${scope.Name}": ${msg}`);
            return null;
        }
    }

    /**
     * The scope for this row, or null when the row should not be searched: the scope is inactive,
     * there is nothing to search, or the acting user may not search it.
     *
     * Nothing to search: no query template and an empty message. `BaseAgent` passes `''` when the
     * last user message is multimodal; such a run neither resolves a permission nor writes a
     * Forbidden row carrying an empty query.
     *
     * The gate runs before the query is rendered: a refused scope costs nothing, and the Forbidden row
     * logs what the person asked rather than a template rendering they never got.
     */
    private async searchableScope(
        row: MJAIAgentSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        skill: MJAISkillEntity | null,
    ): Promise<MJSearchScopeEntity | null> {
        const scope = SearchEngineBase.Instance.GetActiveScopeByID(row.SearchScopeID);
        if (!scope) {
            LogStatus(`AgentPreExecutionRAG: Scope "${row.SearchScopeID}" not active — skipping.`);
            return null;
        }
        if (!row.QueryTemplateID && !params.lastUserMessage?.trim()) return null;
        return (await this.scopePermitted(scope, params, skill)) ? scope : null;
    }

    /**
     * The skill principal, by the Scoped Search action's rule (`resolveSkillPrincipalID`): Phase 1 of
     * `BaseAgent.Execute()` (`preActivateRequestedSkills`, which also loads persisted `MJ: Conversation
     * Skills`) has finished before this phase, so the run's active skills are known here. When exactly
     * one is active it is the principal, so its `SearchScopeAccess` can veto a scope here as it does in
     * the action (`SkillNone`, `SkillAssignedNotListed`). When several are active, none is: nothing
     * names one of them, and the action searches with no skill principal in the same case.
     *
     * `ok: false` when the lone active skill is not in the AIEngine cache. The action refuses a skill
     * it cannot load rather than search with an unjudged principal; pre-execution retrieval is
     * skipped for the same reason.
     */
    private async resolveSkillPrincipal(
        params: AgentPreExecutionRAGParams,
    ): Promise<{ ok: true; skill: MJAISkillEntity | null } | { ok: false }> {
        const active = params.activeSkillIDs ?? [];
        if (active.length === 0) return { ok: true, skill: null };
        if (active.length > 1) {
            LogStatusEx({
                message: `AgentPreExecutionRAG: ${active.length} skills are active in this run — searching with no skill principal.`,
                verboseOnly: true,
                isVerboseEnabled: IsVerboseLoggingEnabled,
            });
            return { ok: true, skill: null };
        }
        await AIEngine.Instance.Config(false, params.contextUser);
        const skill = AIEngine.Instance.Skills.find(s => UUIDsEqual(s.ID, active[0]));
        if (skill) return { ok: true, skill };
        LogError(`AgentPreExecutionRAG: active skill "${active[0]}" is not in the AI metadata cache; `
            + 'skipping pre-execution retrieval rather than searching with an unjudged skill principal.');
        return { ok: false };
    }

    /**
     * The gate the other scoped search paths already apply — the Scoped Search action and the GraphQL
     * resolver both refuse a scope the acting user may not SEARCH — applied here too. An agent's scope
     * ASSIGNMENT (`MJ: AI Agent Search Scopes`) says which scopes the agent reads from; it is not a
     * grant to the person asking. Without this, pre-execution RAG searched every assigned scope for
     * every user before the first tool call: the one scoped search path that never asked.
     *
     * The bar is the same as the action's: the permission must resolve as allowed AND above `Read`.
     * `Read` lets a person see a scope in a picker; it does not let them run a search in it, and the
     * action and resolver both refuse it (`scoped-search.action.ts`, `SearchKnowledgeResolver.ts`).
     *
     * The principals are the action's: the agent, and the run's lone active skill when there is one
     * (see {@link resolveSkillPrincipal}). Under an audience, every reader must clear the same bar
     * ({@link audiencePermitted}): the engine judges scope entitlement for the caller only.
     *
     * A refused scope is skipped (the others still run) and the attempt is written to the search log as
     * Forbidden, where the other denials land. A resolver failure is not a decision: that scope is
     * skipped and the error logged, with no Forbidden row — the same handling as the action and the
     * GraphQL resolvers — rather than aborting every scope.
     */
    private async scopePermitted(
        scope: MJSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        skill: MJAISkillEntity | null,
    ): Promise<boolean> {
        const startTime = Date.now();
        const verdict = await this.resolveVerdict(scope, params, skill, params.contextUser);
        if (!verdict) return false;
        if (!this.searchAllowed(verdict)) {
            await this.logRefusal(scope, params, skill, { Who: 'the acting user', Reason: this.refusalReason(verdict), Source: verdict.Source }, startTime);
            return false;
        }
        return this.audiencePermitted(scope, params, skill, startTime);
    }

    /**
     * The scope gate for every reader of the run's audience, resolved concurrently with the caller as
     * `ContextUser` (whose rights read the permission rows) and the reader as `User`. Every refused reader
     * gets a Forbidden row naming them by ID, and one refusal skips the scope: a room may see a scope's results
     * only if each person in it may search that scope. A reader whose permission cannot be resolved skips the
     * scope too, logged, with no Forbidden row — as for the caller.
     *
     * The row is recorded under the CALLER, who can read their own search log, so it carries the reader's ID and
     * the verdict's `Source` (a fixed enum) only: never the reader's name, nor the resolver's `Reason`, which
     * names the reader's grants and principals — what the caller could not otherwise see about another user.
     */
    private async audiencePermitted(
        scope: MJSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        skill: MJAISkillEntity | null,
        startTime: number,
    ): Promise<boolean> {
        const readers = this.audienceReaders(params);
        if (readers.length === 0) return true;
        const verdicts = await Promise.all(readers.map(reader => this.resolveVerdict(scope, params, skill, reader)));
        let permitted = true;
        for (let i = 0; i < readers.length; i++) {
            const verdict = verdicts[i];
            if (verdict === null) {
                permitted = false;
            } else if (!this.searchAllowed(verdict)) {
                permitted = false;
                const who = `audience reader ${readers[i].ID}`;
                const reason = `Audience reader ${readers[i].ID} may not search this scope (${this.readerRefusalKind(verdict)}).`;
                await this.logRefusal(scope, params, skill, { Who: who, Reason: reason, Source: verdict.Source }, startTime);
            }
        }
        return permitted;
    }

    /** One user's verdict on one scope, or null when it could not be resolved (logged; no Forbidden row). */
    private async resolveVerdict(
        scope: MJSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        skill: MJAISkillEntity | null,
        user: UserInfo,
    ): Promise<EffectivePermission | null> {
        try {
            return await GetSearchScopePermissionResolver().ResolveEffectivePermission({
                User: user,
                SearchScopeID: scope.ID,
                Agent: params.agent,
                Skill: skill,
                PrimaryScopeRecordID: params.primaryScopeRecordId ?? null,
                ContextUser: params.contextUser,
            });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            const whose = user === params.contextUser ? '' : ` for audience reader ${user.ID}`;
            LogError(`AgentPreExecutionRAG: permission for scope "${scope.Name}"${whose} could not be resolved; skipping the scope: ${msg}`);
            return null;
        }
    }

    /** The bar: allowed, and above `Read` (which grants seeing a scope, not searching it). */
    private searchAllowed(verdict: EffectivePermission): boolean {
        return verdict.Allowed && verdict.Level !== 'Read';
    }

    /** A reader's refusal for the caller-visible row: the verdict's fixed `Source`, or the `Read` level — no free text. */
    private readerRefusalKind(verdict: EffectivePermission): string {
        return verdict.Allowed && verdict.Level === 'Read' ? 'Read level: visibility, not search' : verdict.Source;
    }

    /** The resolver's reason, with why a `Read` grant is not enough when that is what refused it. */
    private refusalReason(verdict: EffectivePermission): string {
        return verdict.Allowed && verdict.Level === 'Read'
            ? `${verdict.Reason} — Read grants visibility of the scope, not the right to search it.`
            : verdict.Reason;
    }

    /** The audience's readers beyond the caller: each distinct ID once, the caller left out. */
    private audienceReaders(params: AgentPreExecutionRAGParams): UserInfo[] {
        const seen = new UUIDSet(params.contextUser.ID ? [params.contextUser.ID] : []);
        const readers: UserInfo[] = [];
        for (const reader of params.audienceReaders ?? []) {
            if (!seen.Has(reader.ID)) {
                seen.Add(reader.ID);
                readers.push(reader);
            }
        }
        return readers;
    }

    /** `SearchParams.Audience` for this run's searches: the readers beyond the caller, or undefined when there are none. */
    private searchAudience(params: AgentPreExecutionRAGParams): SearchAudience | undefined {
        const readers = this.audienceReaders(params);
        return readers.length > 0 ? { Readers: readers } : undefined;
    }

    /** Write the `Forbidden` search-log row for one refusal; the console line is verbose-only, as in the action. */
    private async logRefusal(
        scope: MJSearchScopeEntity,
        params: AgentPreExecutionRAGParams,
        skill: MJAISkillEntity | null,
        refusal: { Who: string; Reason: string; Source: EffectivePermission['Source'] },
        startTime: number,
    ): Promise<void> {
        LogStatusEx({
            message: `AgentPreExecutionRAG: scope "${scope.Name}" refused for ${refusal.Who} — ${refusal.Reason} (source=${refusal.Source}). Skipping it.`,
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled,
        });
        await SearchEngine.Instance.LogForbiddenSearch({
            Query: params.lastUserMessage,
            ScopeIDs: [scope.ID],
            // A resolver Reason names principals and can outrun the column.
            FailureReason: refusal.Reason.substring(0, FAILURE_REASON_MAX_LENGTH),
            StartTime: startTime,
            ContextUser: params.contextUser,
            AIAgentID: params.agent.ID,
            AISkillID: skill?.ID ?? null,
            PrimaryScopeRecordID: params.primaryScopeRecordId ?? null,
        });
    }

    /**
     * Phase 2C streaming-mode helper — consume `SearchEngine.streamSearch()`
     * and shape the events back into a `SearchResult` so the rest of the
     * pipeline doesn't need to know about streaming. Per-provider trace
     * lines are appended to `params.streamingTrace` (markdown over JSON,
     * per RAG_plan §2.2) so the agent's pre-prompt scratchpad can show
     * "while you wait" progress.
     */
    private async streamSearchOneScope(input: {
        scope: MJSearchScopeEntity;
        query: string;
        maxResults: number;
        minScore: number;
        fusionWeights: FusionWeightsByProvider | undefined;
        searchContext: SearchContext;
        hasContext: boolean;
        params: AgentPreExecutionRAGParams;
        skill: MJAISkillEntity | null;
    }): Promise<Awaited<ReturnType<typeof SearchEngine.Instance.Search>>> {
        let finalResults: SearchResultItem[] = [];
        let sourceCounts = { Vector: 0, FullText: 0, Entity: 0, Storage: 0 };
        let elapsedMs = 0;
        let errorMsg: string | undefined;
        const traces: string[] = [];
        for await (const ev of SearchEngine.Instance.streamSearch({
            Query: input.query,
            MaxResults: input.maxResults,
            MinScore: input.minScore,
            ScopeIDs: [input.scope.ID],
            SearchContext: input.hasContext ? input.searchContext : undefined,
            FusionWeightsOverride: input.fusionWeights,
            Mode: 'full',
            AIAgentID: input.params.agent.ID,
            AISkillID: input.skill?.ID,
            Audience: this.searchAudience(input.params),
        }, input.params.contextUser)) {
            if (ev.phase === 'provider') {
                traces.push(`### Provider \`${ev.providerName}\` returned ${ev.resultCount} rows in ${ev.durationMs}ms`);
            } else if (ev.phase === 'final') {
                finalResults = ev.results;
                sourceCounts = ev.sourceCounts;
                elapsedMs = ev.elapsedMs;
            } else if (ev.phase === 'error') {
                errorMsg = ev.error;
            }
        }
        // Provider counts (never rows) precede the permission pass — the caller's unfiltered reach — so a room sees none.
        if (input.params.streamingTrace && !this.searchAudience(input.params)) input.params.streamingTrace.push(...traces);
        return {
            Success: !errorMsg,
            Results: finalResults,
            TotalCount: finalResults.length,
            ElapsedMs: elapsedMs,
            SourceCounts: sourceCounts,
            Providers: [],
            ErrorMessage: errorMsg,
        };
    }

    /**
     * Cross-scope reciprocal rank fusion — when 2+ scopes contributed, run
     * RRF + dedup so the merged list reflects each scope's contribution.
     * Single-scope cases skip fusion and return the only result list directly.
     */
    private combineAcrossScopes(perScopeResults: ScopeSearchResult[]): SearchResultItem[] {
        if (perScopeResults.length === 1) return perScopeResults[0].results;
        const fusion = new SearchFusion();
        const map = new Map<string, SearchResultItem[]>();
        for (const s of perScopeResults) map.set(s.scopeID, s.results);
        const maxAcrossScopes = Math.max(...perScopeResults.map(s => s.results.length));
        return fusion.Deduplicate(fusion.CrossScopeFusion(map, Math.max(10, maxAcrossScopes)));
    }

    /**
     * Shape the result into a Data-Snapshot-compatible payload so `ProcessAgentArtifacts`
     * can persist it as a `Search Result Set` artifact. See Section 6.3 of the plan.
     * Returns `undefined` when there is nothing to persist.
     */
    public BuildArtifactPayload(
        result: AgentPreExecutionRAGResult
    ): Record<string, unknown> | undefined {
        if (!result || result.combinedResults.length === 0) return undefined;
        const rows = result.combinedResults.map(r => ({
            id: r.ID,
            recordID: r.RecordID,
            entity: r.EntityName,
            title: r.Title,
            snippet: r.Snippet,
            score: r.Score,
            source: r.SourceType,
            tags: r.Tags,
            matchedAt: r.MatchedAt?.toISOString?.() ?? null,
            scopeID: r.OriginatingScopeID ?? r.ProviderId,
            ...(r.OriginatingScopeName !== undefined ? { scopeName: r.OriginatingScopeName } : {}),
            ...(r.OriginatingScopes !== undefined ? { originatingScopes: r.OriginatingScopes } : {}),
        }));

        return {
            title: `Pre-execution RAG (${result.queriedScopeIDs.length} scope(s))`,
            tables: [
                {
                    name: 'results',
                    description: 'Ranked search results after per-scope and cross-scope RRF fusion.',
                    source: 'search',
                    columns: [
                        { field: 'id', displayName: 'ID', sqlBaseType: 'nvarchar' },
                        { field: 'recordID', displayName: 'Record ID', sqlBaseType: 'uniqueidentifier' },
                        { field: 'entity', displayName: 'Entity', sqlBaseType: 'nvarchar' },
                        { field: 'title', displayName: 'Title', sqlBaseType: 'nvarchar' },
                        { field: 'snippet', displayName: 'Snippet', sqlBaseType: 'nvarchar' },
                        { field: 'score', displayName: 'Score', sqlBaseType: 'decimal', isSummary: true },
                        { field: 'source', displayName: 'Source', sqlBaseType: 'nvarchar' },
                        { field: 'tags', displayName: 'Tags', sqlBaseType: 'nvarchar' },
                        { field: 'matchedAt', displayName: 'Matched At', sqlBaseType: 'datetimeoffset' },
                        { field: 'scopeID', displayName: 'Scope', sqlBaseType: 'uniqueidentifier' }
                    ],
                    rows,
                    sorting: [{ field: 'score', direction: 'desc' }],
                    metadata: { rowCount: rows.length }
                }
            ],
            computations: [
                { name: 'Total Results', type: 'count', value: rows.length, formattedValue: String(rows.length) },
                { name: 'Top Score', type: 'max', field: 'score', value: rows[0]?.score ?? 0 }
            ],
            interpretation: `Retrieved ${rows.length} result(s) across ${result.queriedScopeIDs.length} scope(s) during pre-execution RAG.`,
            scopeIDs: result.queriedScopeIDs,
            queries: result.perScopeResults.map(s => ({ scopeID: s.scopeID, scopeName: s.scopeName, query: s.query })),
            searchContext: result.searchContext,
            searchedAt: new Date().toISOString()
        };
    }

    // ────────────────────────────────────────────────────────────────
    // Query resolution
    // ────────────────────────────────────────────────────────────────

    /**
     * Resolve the search query for one scope. If the agent-scope row has a QueryTemplateID,
     * render it via `TemplateEngineServer`. Otherwise fall back to `lastUserMessage`.
     */
    private async resolveQuery(
        row: MJAIAgentSearchScopeEntity,
        scope: MJSearchScopeEntity,
        params: AgentPreExecutionRAGParams
    ): Promise<string> {
        if (!row.QueryTemplateID) return params.lastUserMessage;

        try {
            const tmpl = await this.loadTemplate(row.QueryTemplateID, params.contextUser);
            if (!tmpl) return params.lastUserMessage;

            const content = tmpl.template.GetHighestPriorityContent?.() ?? tmpl.content;
            if (!content) return params.lastUserMessage;

            const data = {
                lastUserMessage: params.lastUserMessage,
                recentMessages: params.recentMessages ?? [],
                conversationSummary: params.conversationSummary ?? '',
                payload: params.payload ?? {},
                agentName: params.agent.Name,
                agentDescription: params.agent.Description ?? '',
                scopeName: scope.Name,
                scopeDescription: scope.Description ?? ''
            };

            const rendered = await TemplateEngineServer.Instance.RenderTemplate(tmpl.template, content, data, undefined, undefined, { ContextUser: params.contextUser });
            if (rendered?.Success && rendered.Output) {
                return rendered.Output.trim();
            }
            LogError(`AgentPreExecutionRAG: Template "${row.QueryTemplateID}" render failed: ${rendered?.Message ?? 'unknown'}`);
            return params.lastUserMessage;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`AgentPreExecutionRAG: Template "${row.QueryTemplateID}" exception: ${msg}`);
            return params.lastUserMessage;
        }
    }

    /**
     * Load a Template entity + its highest-priority content row.
     * Uses the cached `TemplateEngineServer.FindTemplate` when available; falls back to a
     * direct RunView when not.
     */
    private async loadTemplate(
        templateID: string,
        contextUser: UserInfo
    ): Promise<{ template: MJTemplateEntityExtended; content: MJTemplateContentEntity | null } | null> {
        try {
            await TemplateEngineServer.Instance.Config(false, contextUser);
            const t = TemplateEngineServer.Instance.FindTemplate?.(templateID);
            if (t) {
                const content = t.GetHighestPriorityContent?.() ?? null;
                return { template: t, content };
            }
        } catch {
            // fall through to RunView
        }

        const rv = new RunView();
        const tResult = await rv.RunView<MJTemplateEntityExtended>({
            EntityName: 'Templates',
            ExtraFilter: `ID='${templateID}'`,
            ResultType: 'entity_object'
        }, contextUser);
        if (!tResult.Success || tResult.Results.length === 0) return null;
        const template = tResult.Results[0];

        const cResult = await rv.RunView<MJTemplateContentEntity>({
            EntityName: 'Template Contents',
            ExtraFilter: `TemplateID='${templateID}'`,
            OrderBy: 'Priority DESC, __mj_CreatedAt ASC',
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object'
        }, contextUser);
        const content = cResult.Success && cResult.Results.length > 0 ? cResult.Results[0] : null;

        return { template, content };
    }

    private parseFusionWeights(raw: string | null): FusionWeightsByProvider | undefined {
        if (!raw) return undefined;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') return parsed as FusionWeightsByProvider;
        } catch {
            LogError(`AgentPreExecutionRAG: Invalid FusionWeightsOverride JSON — ignoring: ${raw.substring(0, 120)}`);
        }
        return undefined;
    }

    // ────────────────────────────────────────────────────────────────
    // Output formatting
    // ────────────────────────────────────────────────────────────────

    /**
     * Format the per-scope results into a `<retrieved_context>` system-message block.
     * Matches the shape documented in Section 4.2 of the plan.
     */
    private formatAsSystemMessage(perScope: ScopeSearchResult[]): string {
        const lines: string[] = [];
        lines.push('<retrieved_context>');
        lines.push('The following information was retrieved from your configured knowledge scopes based on the current conversation.');
        lines.push('Use this context to inform your response. If the retrieved information conflicts with your training data, prefer the retrieved information — it may be more current or tenant-specific.');
        lines.push('');

        let globalIndex = 1;
        for (const s of perScope) {
            const header = `--- Results from "${s.scopeName}" (${s.results.length} result(s)${s.minScore > 0 ? `, min score ${s.minScore.toFixed(2)}` : ''}) ---`;
            lines.push(header);
            if (s.scopeDescription) lines.push(`(${s.scopeDescription})`);
            lines.push('');

            for (const r of s.results) {
                const titleLine = `${globalIndex}. [${r.Title || r.RecordID}] (score: ${r.Score.toFixed(2)}, source: ${r.SourceType}${r.EntityName ? `, entity: ${r.EntityName}` : ''})`;
                lines.push(titleLine);
                if (r.Snippet) lines.push(`   ${r.Snippet}`);
                if (r.Tags && r.Tags.length) lines.push(`   tags: ${r.Tags.join(', ')}`);
                lines.push('');
                globalIndex++;
            }
        }

        lines.push('</retrieved_context>');
        return lines.join('\n');
    }
}
