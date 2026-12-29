/**
 * @fileoverview Opt-in In-Flight Memory Search & Graph Expansion Tools (Wave 6 / Slice 6.3, MJ 6213 Phase 2).
 *
 * Mirrors {@link ConversationToolManager}: zero turn cost inline read tools riding the
 * `memoryToolCalls` response field on {@link LoopAgentResponse}.
 *
 * Security & gating invariants:
 * - Strictly gated on `agent.AllowInFlightMemorySearch === true` (ships `false` by default).
 * - Every concept, edge, and note returned passes `ResolveVisibility` + per-graph `Use` access
 *   for `contextUser` (and shared-room `AudienceReaders` when present) so hidden or redacted
 *   concepts NEVER leak into the agent's context.
 * - Results clearly label Approved vs Provisional status and include D11 inline citations.
 *
 * @module @memberjunction/ai-agents
 */

import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GraphEngine,
    type MJAIAgentNoteEntity,
    type MJGraphConceptEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { SecondaryScopeConfig, SecondaryScopeValue } from '@memberjunction/ai-core-plus';
import {
    CANON_CONTEXT_SETTING_KEYS,
    DEFAULT_CANON_CONTEXT_CONFIG,
    ResolveCanonContextConfig,
} from './canon/CanonContextConfig';
import {
    MEMORY_TOOL_DOCS_TEMPLATE_NAME,
    RenderAgentDocTemplate,
} from './helpers/agent-doc-templates';

/** Single source of truth for in-flight memory tool names. */
export const MemoryToolNames = ['searchMemory', 'expandMemoryGraph'] as const;

/** Tool names available on `memoryToolCalls`. */
export type MemoryToolName = (typeof MemoryToolNames)[number];

/** One in-flight memory tool invocation from the LLM. */
export interface MemoryToolCall {
    readonly tool: MemoryToolName;
    readonly input: {
        /** `searchMemory`: search query string matched against visible notes & Canon concepts. */
        readonly query?: string;
        /** `expandMemoryGraph`: seed `MJ: Graph Concepts` ID to expand. */
        readonly conceptId?: string;
        /** `searchMemory` / `expandMemoryGraph`: optional target graph ID filter. */
        readonly graphId?: string;
        /** `expandMemoryGraph`: traversal depth (clamped to `[1, 2]`, default `1`). */
        readonly depth?: number;
        /** Maximum returned items (clamped to `[1, 20]`, default `8`). */
        readonly maxResults?: number;
        /** Optional effective-as-of ISO date string (D16). */
        readonly asOfDate?: string;
    };
}

/** One visible concept hit returned by `searchMemory`. */
export interface MemorySearchConceptHit {
    readonly ConceptID: string;
    readonly GraphID: string;
    readonly Name: string;
    readonly Status: MJGraphConceptEntity['Status'];
    readonly Description: string | null;
    readonly CitationToken: string;
}

/** One visible note hit returned by `searchMemory`. */
export interface MemorySearchNoteHit {
    readonly NoteID: string;
    readonly Type: MJAIAgentNoteEntity['Type'];
    readonly Status: MJAIAgentNoteEntity['Status'];
    readonly IsCanonical: boolean;
    readonly Note: string;
}

/** Execution record for one memory tool call. */
export interface MemoryToolExecutionResult {
    readonly tool: MemoryToolName;
    readonly input: MemoryToolCall['input'];
    readonly result: {
        readonly success: boolean;
        readonly data?: unknown;
        readonly errorMessage?: string;
    };
    readonly durationMs: number;
}

/** Initialization options for {@link MemoryToolManager.Initialize}. */
export interface MemoryToolManagerInitOptions {
    readonly Enabled: boolean;
    readonly AgentID: string;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AudienceReaders?: readonly UserInfo[];
    /** True when the run targets a shared room or ScopeCommonReach audience (excludes per-user private notes). */
    readonly SharedOnly?: boolean;
    readonly UserID?: string;
    readonly CompanyID?: string;
    readonly PrimaryScopeEntityID?: string;
    readonly PrimaryScopeRecordID?: string;
    readonly SecondaryScopes?: Record<string, SecondaryScopeValue>;
    readonly SecondaryScopeConfig?: SecondaryScopeConfig | null;
    /** Optional per-run override for maximum inline `memoryToolCalls` per turn (defaults to `canon.memoryTools.maxCallsPerTurn`). */
    readonly MaxCallsPerTurn?: number;
}

/** Result of applying `canon.memoryTools.maxCallsPerTurn` to a turn's requested `memoryToolCalls`. */
export interface MemoryToolCallLimitResult {
    readonly SelectedCalls: readonly MemoryToolCall[];
    readonly LimitHit: boolean;
    readonly RequestedCount: number;
    readonly ExecutedCount: number;
    readonly DroppedCount: number;
    readonly MaxCallsPerTurn: number;
    readonly CapReason: string | null;
}

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const NOTES_ENTITY = 'MJ: AI Agent Notes';
const DEFAULT_MAX_RESULTS = 8; // Keeps inline memory search responses concise inside context window
const HARD_MAX_RESULTS = 20; // Upper bound per memoryToolCall
const MAX_EXPANSION_DEPTH = 2; // Bounds in-flight graph expansion fan-out

/** Returns the maximum number of `memoryToolCalls` executed in a single turn (uses manager config when provided). */
export function GetMaxMemoryToolCallsPerTurn(manager?: MemoryToolManager): number {
    return manager ? manager.GetMaxCallsPerTurn() : DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn;
}

type ConceptSearchRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'GraphID' | 'Name' | 'Description' | 'Status' | 'EffectiveFrom' | 'EffectiveTo'
>;

type NoteSearchRow = Pick<
    MJAIAgentNoteEntity,
    | 'ID'
    | 'Type'
    | 'Status'
    | 'IsCanonical'
    | 'Note'
    | 'AgentID'
    | 'UserID'
    | 'CompanyID'
    | 'PrimaryScopeEntityID'
    | 'PrimaryScopeRecordID'
    | 'SecondaryScopes'
>;

function clampInt(val: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(val)));
}

function formatConceptCitation(id: string, name: string): string {
    const safeName = (name || id).replace(/[|\[\]]/g, '').trim() || id;
    return `[[MJ: Graph Concepts|${id}|${safeName}]]`;
}

function isEffectiveAt(concept: ConceptSearchRow, asOfMs: number): boolean {
    if (concept.EffectiveFrom) {
        const fromMs = new Date(concept.EffectiveFrom).getTime();
        if (Number.isFinite(fromMs) && asOfMs < fromMs) return false;
    }
    if (concept.EffectiveTo) {
        const toMs = new Date(concept.EffectiveTo).getTime();
        if (Number.isFinite(toMs) && asOfMs > toMs) return false;
    }
    return true;
}

/**
 * Per-run manager for opt-in in-flight memory search and bounded graph expansion tools.
 */
export class MemoryToolManager {
    private _enabled = false;
    private _agentId = '';
    private _contextUser: UserInfo | undefined;
    private _provider: IMetadataProvider | undefined;
    private _audienceReaders: readonly UserInfo[] | undefined;
    private _sharedOnly = false;
    private _userId: string | undefined;
    private _companyId: string | undefined;
    private _primaryScopeEntityId: string | undefined;
    private _primaryScopeRecordId: string | undefined;
    private _secondaryScopes: Record<string, SecondaryScopeValue> | undefined;
    private _secondaryScopeConfig: SecondaryScopeConfig | null | undefined;
    private _explicitMaxCallsPerTurn: number | undefined;
    private _resolvedMaxCallsPerTurn: number = DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn;
    private _lastTurnCapHit: MemoryToolCallLimitResult | null = null;

    /** True only when initialized with `Enabled: true` (i.e. `agent.AllowInFlightMemorySearch === true`). */
    public get IsAvailable(): boolean {
        return this._enabled && Boolean(this._contextUser) && Boolean(this._provider);
    }

    /** Most recent turn cap-hit details when `memoryToolCalls` exceeded `canon.memoryTools.maxCallsPerTurn`. */
    public get LastTurnCapHit(): MemoryToolCallLimitResult | null {
        return this._lastTurnCapHit;
    }

    /** Returns the effective per-turn `memoryToolCalls` cap currently held by this manager. */
    public GetMaxCallsPerTurn(): number {
        return this._resolvedMaxCallsPerTurn;
    }

    /** Resolves `canon.memoryTools.maxCallsPerTurn` from Knowledge Hub settings, clamping any caller override with `Math.min` so an override can lower the cap but never raise it. */
    public async ResolveMaxCallsPerTurn(): Promise<number> {
        const config = await ResolveCanonContextConfig(this._contextUser, this._provider);
        const effectiveMax =
            this._explicitMaxCallsPerTurn !== undefined
                ? Math.min(this._explicitMaxCallsPerTurn, config.MaxMemoryToolCallsPerTurn)
                : config.MaxMemoryToolCallsPerTurn;
        this._resolvedMaxCallsPerTurn = effectiveMax;
        return effectiveMax;
    }

    /**
     * Bounds a turn's requested `memoryToolCalls` to `canon.memoryTools.maxCallsPerTurn`,
     * recording and reporting whenever the turn stopped at the configured limit.
     */
    public async SelectCallsForTurn(calls: readonly MemoryToolCall[]): Promise<MemoryToolCallLimitResult> {
        const maxCalls = await this.ResolveMaxCallsPerTurn();
        const selected = calls.slice(0, maxCalls);
        const limitHit = calls.length > selected.length;
        const droppedCount = calls.length - selected.length;
        const capReason = limitHit
            ? `Stopped at memory tool calls per-turn limit (${maxCalls} via ${CANON_CONTEXT_SETTING_KEYS.MaxMemoryToolCallsPerTurn}): requested ${calls.length}, executed ${selected.length}, dropped ${droppedCount}.`
            : null;
        const result: MemoryToolCallLimitResult = {
            SelectedCalls: selected,
            LimitHit: limitHit,
            RequestedCount: calls.length,
            ExecutedCount: selected.length,
            DroppedCount: droppedCount,
            MaxCallsPerTurn: maxCalls,
            CapReason: capReason,
        };
        this._lastTurnCapHit = limitHit ? result : null;
        return result;
    }

    public Initialize(options: MemoryToolManagerInitOptions): void {
        this._enabled = Boolean(options.Enabled);
        this._agentId = options.AgentID;
        this._contextUser = options.ContextUser;
        this._provider = options.Provider ?? options.ContextUser?.OwningProvider;
        this._audienceReaders = options.AudienceReaders;
        this._sharedOnly = Boolean(options.SharedOnly || (options.AudienceReaders && options.AudienceReaders.length > 0));
        this._userId = options.UserID ?? options.ContextUser?.ID;
        this._companyId = options.CompanyID;
        this._primaryScopeEntityId = options.PrimaryScopeEntityID;
        this._primaryScopeRecordId = options.PrimaryScopeRecordID;
        this._secondaryScopes = options.SecondaryScopes;
        this._secondaryScopeConfig = options.SecondaryScopeConfig;
        this._explicitMaxCallsPerTurn =
            typeof options.MaxCallsPerTurn === 'number' && Number.isFinite(options.MaxCallsPerTurn) && options.MaxCallsPerTurn >= 1
                ? Math.floor(options.MaxCallsPerTurn)
                : undefined;
        // Pre-clamp synchronously against the code default until ResolveMaxCallsPerTurn() resolves the Knowledge Hub host setting.
        this._resolvedMaxCallsPerTurn =
            this._explicitMaxCallsPerTurn !== undefined
                ? Math.min(this._explicitMaxCallsPerTurn, DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn)
                : DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn;
        this._lastTurnCapHit = null;
    }

    public Clear(): void {
        this._enabled = false;
        this._agentId = '';
        this._contextUser = undefined;
        this._provider = undefined;
        this._audienceReaders = undefined;
        this._sharedOnly = false;
        this._userId = undefined;
        this._companyId = undefined;
        this._primaryScopeEntityId = undefined;
        this._primaryScopeRecordId = undefined;
        this._secondaryScopes = undefined;
        this._secondaryScopeConfig = undefined;
        this._explicitMaxCallsPerTurn = undefined;
        this._resolvedMaxCallsPerTurn = DEFAULT_CANON_CONTEXT_CONFIG.MaxMemoryToolCallsPerTurn;
        this._lastTurnCapHit = null;
    }

    /** Returns concise prompt documentation for `memoryToolCalls` when enabled. */
    public GetToolDocumentation(): string {
        if (!this.IsAvailable) {
            return '';
        }
        return [
            '## In-Flight Memory Tools (`memoryToolCalls`)',
            'You may issue inline `memoryToolCalls` (zero extra turn cost) to search visible Canon concepts/notes or expand a visible concept neighborhood:',
            '- `searchMemory`: `{ "query": string, "graphId"?: string, "maxResults"?: number, "asOfDate"?: string }`',
            '- `expandMemoryGraph`: `{ "conceptId": string, "graphId"?: string, "depth"?: 1|2, "maxResults"?: number, "asOfDate"?: string }`',
            'Results respect user/audience permissions and label Provisional vs Approved status.',
        ].join('\n');
    }

    /**
     * Renders memory tool documentation from the seeded `Agent Tool Docs - Memory Tools`
     * metadata template when loaded, falling back to {@link GetToolDocumentation}.
     */
    public async GetToolDocumentationAsync(contextUser?: UserInfo): Promise<string> {
        if (!this.IsAvailable) {
            return '';
        }
        const rendered = await RenderAgentDocTemplate(
            MEMORY_TOOL_DOCS_TEMPLATE_NAME,
            {},
            { contextUser: contextUser ?? this._contextUser, autoescape: false }
        );
        return rendered ?? this.GetToolDocumentation();
    }

    public async ExecuteSingleToolCall(call: MemoryToolCall): Promise<MemoryToolExecutionResult> {
        const started = Date.now();
        if (!this.IsAvailable || !this._contextUser || !this._provider) {
            return {
                tool: call.tool,
                input: call.input,
                result: {
                    success: false,
                    errorMessage: 'In-flight memory search is disabled for this agent (AllowInFlightMemorySearch is false).',
                },
                durationMs: Date.now() - started,
            };
        }

        try {
            switch (call.tool) {
                case 'searchMemory': {
                    const data = await this.executeSearchMemory(call.input, this._contextUser, this._provider);
                    return {
                        tool: call.tool,
                        input: call.input,
                        result: { success: true, data },
                        durationMs: Date.now() - started,
                    };
                }
                case 'expandMemoryGraph': {
                    const data = await this.executeExpandMemoryGraph(call.input, this._contextUser, this._provider);
                    return {
                        tool: call.tool,
                        input: call.input,
                        result: { success: true, data },
                        durationMs: Date.now() - started,
                    };
                }
                default: {
                    return {
                        tool: call.tool,
                        input: call.input,
                        result: {
                            success: false,
                            errorMessage: `Unknown memory tool '${String(call.tool)}'. Allowed: ${MemoryToolNames.join(', ')}.`,
                        },
                        durationMs: Date.now() - started,
                    };
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MemoryToolManager.ExecuteSingleToolCall(${call.tool}) failed: ${msg}`);
            return {
                tool: call.tool,
                input: call.input,
                result: { success: false, errorMessage: msg },
                durationMs: Date.now() - started,
            };
        }
    }

    /** Formats tool execution results as a concise next-turn context message, including any cap-hit report. */
    public FormatResultsForPrompt(
        results: readonly MemoryToolExecutionResult[],
        capResult?: MemoryToolCallLimitResult,
    ): string {
        const effectiveCap = capResult ?? this._lastTurnCapHit ?? undefined;
        if (results.length === 0 && !effectiveCap?.LimitHit) return '';
        const sections = results.map((r) => {
            if (!r.result.success) {
                return `[MemoryTool ${r.tool}] Error: ${r.result.errorMessage ?? 'unknown error'}`;
            }
            return `[MemoryTool ${r.tool}] ${JSON.stringify(r.result.data)}`;
        });
        if (effectiveCap?.LimitHit && effectiveCap.CapReason) {
            sections.push(`[MemoryTools Cap Hit] ${effectiveCap.CapReason}`);
        }
        return `In-flight memory tool results:\n${sections.join('\n')}`;
    }

    private getPrincipals(contextUser: UserInfo): readonly UserInfo[] {
        if (!this._audienceReaders?.length) {
            return [contextUser];
        }
        const seen = new UUIDSet();
        const result: UserInfo[] = [];
        for (const principal of [contextUser, ...this._audienceReaders]) {
            if (!principal?.ID || !seen.Has(principal.ID)) {
                if (principal?.ID) seen.Add(principal.ID);
                result.push(principal);
            }
        }
        return result;
    }

    private async executeSearchMemory(
        input: MemoryToolCall['input'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{
        readonly Query: string;
        readonly Concepts: readonly MemorySearchConceptHit[];
        readonly Notes: readonly MemorySearchNoteHit[];
    }> {
        const query = (input.query ?? '').trim();
        if (!query) {
            throw new Error('searchMemory requires a non-empty query.');
        }
        const maxResults = clampInt(input.maxResults, DEFAULT_MAX_RESULTS, 1, HARD_MAX_RESULTS);
        const asOfMs = input.asOfDate ? new Date(input.asOfDate).getTime() : Date.now();
        const principals = this.getPrincipals(contextUser);
        const rv = RunView.FromMetadataProvider(provider);

        // 1. Search visible Approved/Provisional concepts in usable graphs.
        const escaped = EscapeSQLString(query);
        let conceptFilter =
            `[Status] IN ('Approved', 'Provisional')` +
            ` AND ([Name] LIKE '%${escaped}%' OR [Description] LIKE '%${escaped}%')`;
        if (input.graphId?.trim()) {
            const graphId = input.graphId.trim();
            for (const p of principals) {
                if (!(await GraphEngine.Instance.CanUserUseGraph(p, graphId, provider))) {
                    return { Query: query, Concepts: [], Notes: [] };
                }
            }
            conceptFilter += ` AND [GraphID] = '${EscapeSQLString(graphId)}'`;
        }

        const conceptRes = await rv.RunView<ConceptSearchRow>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'Description', 'Status', 'EffectiveFrom', 'EffectiveTo'],
                ExtraFilter: conceptFilter,
                MaxRows: maxResults * 3,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!conceptRes.Success) {
            throw new Error(
                `MemoryToolManager.searchMemory: failed reading ${CONCEPTS_ENTITY}: ${conceptRes.ErrorMessage ?? 'unknown error'}`,
            );
        }

        const rawConcepts = (conceptRes.Results ?? []).filter((c) => isEffectiveAt(c, asOfMs));
        const usableCache = new UUIDMap<boolean>();
        const graphFilteredConcepts: ConceptSearchRow[] = [];
        for (const c of rawConcepts) {
            let canUseAll = usableCache.Get(c.GraphID);
            if (canUseAll === undefined) {
                canUseAll = true;
                for (const p of principals) {
                    if (!(await GraphEngine.Instance.CanUserUseGraph(p, c.GraphID, provider))) {
                        canUseAll = false;
                        break;
                    }
                }
                usableCache.Set(c.GraphID, canUseAll);
            }
            if (canUseAll) {
                graphFilteredConcepts.push(c);
            }
        }

        const concepts: MemorySearchConceptHit[] = [];
        if (graphFilteredConcepts.length > 0) {
            const vis = await ResolveVisibility(
                graphFilteredConcepts.map((c) => ({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID })),
                principals,
                { Provider: provider, Caller: 'MemoryToolManager.searchMemory.Concepts' },
            );
            // Rank Approved before Provisional (D28).
            const sorted = graphFilteredConcepts
                .filter((c) => vis.get(FormatVisibilityNodeKey({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID }, provider))?.Outcome === 'Allowed')
                .sort((a, b) => {
                    if (a.Status !== b.Status) return a.Status === 'Approved' ? -1 : 1;
                    return a.Name.localeCompare(b.Name);
                })
                .slice(0, maxResults);

            for (const c of sorted) {
                concepts.push({
                    ConceptID: c.ID,
                    GraphID: c.GraphID,
                    Name: c.Name,
                    Status: c.Status,
                    Description: c.Description ?? null,
                    CitationToken: formatConceptCitation(c.ID, c.Name),
                });
            }
        }

        // 2. Search visible active/provisional agent notes scoped to this agent / user / room / tenant.
        const noteClauses: string[] = [
            `[Status] IN ('Active', 'Provisional')`,
            `[Note] LIKE '%${escaped}%'`,
        ];
        if (this._agentId) {
            noteClauses.push(`([AgentID] = '${EscapeSQLString(this._agentId)}' OR [AgentID] IS NULL)`);
        } else {
            noteClauses.push(`[AgentID] IS NULL`);
        }
        const sharedOnly = this._sharedOnly || Boolean(this._audienceReaders && this._audienceReaders.length > 0);
        if (sharedOnly || !this._userId) {
            // Shared room or ScopeCommonReach: NEVER leak single-user private notes to room participants.
            noteClauses.push(`[UserID] IS NULL`);
        } else {
            noteClauses.push(`([UserID] = '${EscapeSQLString(this._userId)}' OR [UserID] IS NULL)`);
        }
        if (this._companyId) {
            noteClauses.push(`([CompanyID] = '${EscapeSQLString(this._companyId)}' OR [CompanyID] IS NULL)`);
        } else {
            noteClauses.push(`[CompanyID] IS NULL`);
        }

        const noteRes = await rv.RunView<NoteSearchRow>(
            {
                EntityName: NOTES_ENTITY,
                Fields: [
                    'ID',
                    'Type',
                    'Status',
                    'IsCanonical',
                    'Note',
                    'AgentID',
                    'UserID',
                    'CompanyID',
                    'PrimaryScopeEntityID',
                    'PrimaryScopeRecordID',
                    'SecondaryScopes',
                ],
                ExtraFilter: noteClauses.join(' AND '),
                MaxRows: maxResults * 3,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!noteRes.Success) {
            throw new Error(
                `MemoryToolManager.searchMemory: failed reading ${NOTES_ENTITY}: ${noteRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const rawNotes = (noteRes.Results ?? []).filter((n) =>
            matchesMemoryNoteScope(
                n,
                this._primaryScopeEntityId,
                this._primaryScopeRecordId,
                this._secondaryScopes,
                this._secondaryScopeConfig,
            ),
        );
        const notes: MemorySearchNoteHit[] = [];
        if (rawNotes.length > 0) {
            const noteVis = await ResolveVisibility(
                rawNotes.map((n) => ({ EntityName: NOTES_ENTITY, RecordID: n.ID })),
                principals,
                { Provider: provider, Caller: 'MemoryToolManager.searchMemory.Notes' },
            );
            const allowedNotes = rawNotes
                .filter((n) => noteVis.get(FormatVisibilityNodeKey({ EntityName: NOTES_ENTITY, RecordID: n.ID }, provider))?.Outcome === 'Allowed')
                .sort((a, b) => Number(Boolean(b.IsCanonical)) - Number(Boolean(a.IsCanonical)))
                .slice(0, maxResults);

            for (const n of allowedNotes) {
                notes.push({
                    NoteID: n.ID,
                    Type: n.Type,
                    Status: n.Status,
                    IsCanonical: Boolean(n.IsCanonical),
                    Note: n.Note ?? '',
                });
            }
        }

        return { Query: query, Concepts: concepts, Notes: notes };
    }

    private async executeExpandMemoryGraph(
        input: MemoryToolCall['input'],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{
        readonly SeedConceptID: string;
        readonly GraphID: string;
        readonly Nodes: ReadonlyArray<{ readonly Key: string; readonly EntityName: string; readonly RecordID: string; readonly Label?: string }>;
        readonly Edges: ReadonlyArray<{ readonly EdgeType: string; readonly SourceKey: string; readonly TargetKey: string; readonly Status: string }>;
    }> {
        const conceptId = (input.conceptId ?? '').trim();
        if (!conceptId) {
            throw new Error('expandMemoryGraph requires a non-empty conceptId.');
        }
        const depth = clampInt(input.depth, 1, 1, MAX_EXPANSION_DEPTH);
        const maxNodes = clampInt(input.maxResults, DEFAULT_MAX_RESULTS, 1, HARD_MAX_RESULTS);
        const principals = this.getPrincipals(contextUser);

        // Verify seed concept visibility BEFORE expanding.
        const vis = await ResolveVisibility(
            [{ EntityName: CONCEPTS_ENTITY, RecordID: conceptId }],
            principals,
            { Provider: provider, Caller: 'MemoryToolManager.expandMemoryGraph.Seed' },
        );
        if (vis.get(FormatVisibilityNodeKey({ EntityName: CONCEPTS_ENTITY, RecordID: conceptId }, provider))?.Outcome !== 'Allowed') {
            return { SeedConceptID: conceptId, GraphID: input.graphId ?? '', Nodes: [], Edges: [] };
        }

        let graphId = input.graphId?.trim() ?? '';
        if (!graphId) {
            const rv = RunView.FromMetadataProvider(provider);
            const rowRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID'>>(
                {
                    EntityName: CONCEPTS_ENTITY,
                    Fields: ['ID', 'GraphID'],
                    ExtraFilter: `[ID] = '${EscapeSQLString(conceptId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!rowRes.Success) {
                throw new Error(
                    `MemoryToolManager.expandMemoryGraph: failed resolving graph for concept '${conceptId}': ${rowRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            graphId = rowRes.Results?.[0]?.GraphID ?? '';
        }
        if (!graphId) {
            return { SeedConceptID: conceptId, GraphID: '', Nodes: [], Edges: [] };
        }

        for (const p of principals) {
            if (!(await GraphEngine.Instance.CanUserUseGraph(p, graphId, provider))) {
                return { SeedConceptID: conceptId, GraphID: graphId, Nodes: [], Edges: [] };
            }
        }

        const subgraph = await GraphEngine.Instance.Subgraph(
            graphId,
            [{ EntityName: CONCEPTS_ENTITY, RecordID: conceptId }],
            {
                Depth: depth,
                MaxNodes: maxNodes,
                Direction: 'Both',
                IncludeProposed: false,
                AudienceReaders: this._audienceReaders ? [...this._audienceReaders] : undefined,
                AsOfDate: input.asOfDate ? new Date(input.asOfDate) : new Date(),
            },
            contextUser,
            provider,
        );

        return {
            SeedConceptID: conceptId,
            GraphID: graphId,
            Nodes: subgraph.Nodes.map((n) => ({
                Key: n.Key,
                EntityName: n.EntityName,
                RecordID: n.RecordID,
                Label: n.Label,
            })),
            Edges: subgraph.Edges.map((e) => ({
                EdgeType: e.TypeName,
                SourceKey: `${e.Source.EntityName}:${e.Source.RecordID}`,
                TargetKey: `${e.Target.EntityName}:${e.Target.RecordID}`,
                Status: e.Status,
            })),
        };
    }
}

function matchesSecondaryDimensionValue(
    userVal: SecondaryScopeValue | undefined,
    noteVal: string,
): boolean {
    if (userVal === undefined) return false;
    if (Array.isArray(userVal)) {
        return userVal.some((v) => String(v).toLowerCase() === noteVal.toLowerCase());
    }
    return String(userVal).toLowerCase() === noteVal.toLowerCase();
}

function matchesNoteSecondaryScopes(
    noteSecondaryJson: string,
    runSecondary: Record<string, SecondaryScopeValue>,
    scopeConfig?: SecondaryScopeConfig | null,
): boolean {
    const parsed = SafeJSONParse<Record<string, string>>(noteSecondaryJson);
    if (!parsed || typeof parsed !== 'object') {
        return false;
    }
    const defaultMode = scopeConfig?.defaultInheritanceMode ?? 'cascading';
    const dimMap = new Map<string, 'strict' | 'cascading'>();
    for (const dim of scopeConfig?.dimensions ?? []) {
        dimMap.set(dim.name, dim.inheritanceMode ?? defaultMode);
    }
    for (const [key, noteVal] of Object.entries(parsed)) {
        const mode = dimMap.get(key) ?? defaultMode;
        const runVal = runSecondary[key];
        if (mode === 'strict') {
            if (!matchesSecondaryDimensionValue(runVal, noteVal)) return false;
        } else if (runVal !== undefined && !matchesSecondaryDimensionValue(runVal, noteVal)) {
            return false;
        }
    }
    return true;
}

/** Matches note primary & secondary scoping identically to `AgentContextInjector.matchesSecondaryScope`. */
function matchesMemoryNoteScope(
    note: Pick<NoteSearchRow, 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>,
    primaryScopeEntityId: string | undefined,
    primaryScopeRecordId: string | undefined,
    secondaryScopes: Record<string, SecondaryScopeValue> | undefined,
    scopeConfig?: SecondaryScopeConfig | null,
): boolean {
    const hasSecondary = Boolean(secondaryScopes && Object.keys(secondaryScopes).length > 0);
    const allowSecondaryOnly = scopeConfig?.allowSecondaryOnly ?? false;
    const noteSecondary = note.SecondaryScopes?.trim() ?? '';
    const hasNoteSecondary = noteSecondary.length > 0 && noteSecondary !== '{}';

    if (!note.PrimaryScopeRecordID && !hasNoteSecondary) {
        return true;
    }
    if (allowSecondaryOnly && !primaryScopeRecordId && hasSecondary) {
        if (!note.PrimaryScopeRecordID && hasNoteSecondary) {
            return matchesNoteSecondaryScopes(noteSecondary, secondaryScopes!, scopeConfig);
        }
        return false;
    }
    if (!primaryScopeRecordId) {
        return false;
    }
    if (!note.PrimaryScopeRecordID || !UUIDsEqual(note.PrimaryScopeRecordID, primaryScopeRecordId)) {
        return false;
    }
    if (primaryScopeEntityId && note.PrimaryScopeEntityID && !UUIDsEqual(note.PrimaryScopeEntityID, primaryScopeEntityId)) {
        return false;
    }
    if (!hasNoteSecondary) {
        return true;
    }
    if (!hasSecondary) {
        return false;
    }
    return matchesNoteSecondaryScopes(noteSecondary, secondaryScopes!, scopeConfig);
}

/**
 * Convenience initializer invoked from `AgentRunSetupHelper` after audience & run scope resolution
 * to configure a run's {@link MemoryToolManager} from `params.agent.AllowInFlightMemorySearch`.
 */
export function InitializeMemoryToolManagerForRun(
    manager: MemoryToolManager | undefined,
    agent: { readonly ID?: string; readonly AllowInFlightMemorySearch?: boolean } | undefined,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | undefined,
    audienceReaders: readonly UserInfo[] | undefined,
    userId: string | undefined,
    companyId: string | undefined,
    scope?: {
        readonly SharedOnly?: boolean;
        readonly PrimaryScopeEntityID?: string;
        readonly PrimaryScopeRecordID?: string;
        readonly SecondaryScopes?: Record<string, SecondaryScopeValue>;
        readonly SecondaryScopeConfig?: SecondaryScopeConfig | null;
    },
): void {
    manager?.Initialize({
        Enabled: Boolean(agent?.AllowInFlightMemorySearch),
        AgentID: agent?.ID ?? '',
        ContextUser: contextUser,
        Provider: provider,
        AudienceReaders: audienceReaders,
        SharedOnly: scope?.SharedOnly,
        UserID: userId ?? contextUser?.ID,
        CompanyID: companyId,
        PrimaryScopeEntityID: scope?.PrimaryScopeEntityID,
        PrimaryScopeRecordID: scope?.PrimaryScopeRecordID,
        SecondaryScopes: scope?.SecondaryScopes,
        SecondaryScopeConfig: scope?.SecondaryScopeConfig,
    });
}
