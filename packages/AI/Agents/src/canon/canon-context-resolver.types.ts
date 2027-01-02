/**
 * @fileoverview Strongly-typed contracts for {@link CanonContextResolver} (Canon Wave 4, Slice 4.3 / U5).
 *
 * Unifies Canon graph concepts, agent notes/examples, pre-execution RAG scopes (including
 * `GraphSearchProvider`), scoped prompt parts, and agent instance instructions/persona (D62)
 * behind one resolver, one precedence order, one budget (D9/D10), inline wiki citations (D11),
 * `MJ: AI Agent Context Items` telemetry (D13 / Frozen Test #7), D44 answerability + gap alerts,
 * D47 prompt-synonym toggle, and D63/D64 semantic-by-meaning concept resolution.
 *
 * @module @memberjunction/ai-agents
 */

import type { ChatMessage } from '@memberjunction/ai';
import type {
    MJAIAgentEntityExtended,
    SecondaryScopeConfig,
    SecondaryScopeValue,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo, VisibilityOutcome } from '@memberjunction/core';
import type {
    AgentConstraintConflict,
    CanonAsOfDateParseOptions,
    CanonClarifiedTermsMap,
    ConceptMatchKind,
    GraphNodeRef,
    GraphNodeView,
    GraphSubgraph,
    MJAIAgentContextItemEntity,
    MJAIAgentContextItemEntity_IAgentContextItemDetails,
    MJAIAgentExampleEntity,
    MJAIAgentNoteEntity,
    MJAIAgentUserPolicyEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJScopedPromptPartEntity,
    ParsedCanonAsOfDateResult,
} from '@memberjunction/core-entities';
import type { SearchResultItem } from '@memberjunction/search-engine';
import type { AgentPreExecutionRAGResult } from '../agent-pre-execution-rag';
import type { AgentMemoryObservability } from '../agent-memory-context-builder';

/** Entity-derived context telemetry event kind (`MJ: AI Agent Context Items.EventType`). */
export type CanonContextEventType = MJAIAgentContextItemEntity['EventType'];

/** Entity-derived context telemetry item kind (`MJ: AI Agent Context Items.ItemType`). */
export type CanonContextItemType = MJAIAgentContextItemEntity['ItemType'];

/** Entity-derived concept status (`MJ: Graph Concepts.Status`). */
export type CanonConceptStatus = MJGraphConceptEntity['Status'];

/** Structured `Details` JSON written to `MJ: AI Agent Context Items` with D6/Rule-3 visibility outcome. */
export interface CanonContextItemDetails extends MJAIAgentContextItemEntity_IAgentContextItemDetails {
    /** Rule-3 / Frozen Test #7 visibility outcome recorded on every context item telemetry row. */
    VisibilityOutcome: VisibilityOutcome;
    /** Optional graph ID owning the concept (for Canon telemetry & Wave 7 scorecard). */
    GraphID?: string;
    /** Optional origin route persisted in telemetry Details (entity-derived union; `'Clarified'` maps to `'Seed'` at serialization). */
    OriginRoute?: MJAIAgentContextItemEntity_IAgentContextItemDetails['OriginRoute'];
    /** Distinguishes D34 counterfactual random-holdout withholdings from permission-based withholdings (Finding 597). */
    WithholdReason?: 'Permission' | 'Random Holdout';
    /** D34 counterfactual experiment arm recorded on every run where random holdout is enabled (Finding 1172). */
    HoldoutArm?: 'Holdout' | 'Control';
    /** Deterministic `[0, 1)` sample bucket so holdout arms can be re-derived (Finding 1172). */
    HoldoutBucket?: number;
    /** Decision class key evaluated when D34 random holdout is enabled (D34 / Findings 597 & 1172). */
    HoldoutDecisionClass?: string;
    /** Effective holdout probability applied when D34 random holdout is enabled (D34 / Findings 597 & 1172). */
    HoldoutRate?: number;
    /** Deterministic bucketing seed (AgentRunID, AgentSessionID, or per-call UUID) recorded for D34 holdout reproducibility (Finding 597). */
    HoldoutSeed?: string;
}

/** Which retrieval route surfaced a Canon concept before deduplication. */
export type CanonConceptOriginRoute = 'Semantic' | 'Seed' | 'RAGGraphLane' | 'Subgraph' | 'Clarified';

/**
 * A verified conversation-scoped disambiguation entry that actually took effect during
 * {@link CanonContextResolver.Resolve}. Returned structurally so hosts (Betty, Skip, etc.)
 * can inspect `PolicyHint` without raw prompt injection; `ConceptName` is always the live
 * FLS-projected concept name (never echoed from unverified client state).
 */
export interface CanonAppliedClarifiedTerm {
    readonly Term: string;
    readonly ConceptID: string;
    readonly GraphID: string;
    readonly ConceptName: string;
    readonly PolicyHint: string | null;
}

/**
 * Single budget governing one {@link CanonContextResolver.Resolve} call (D9 / D10).
 * Sits ABOVE per-scope `MaxResults` as a hard run-level ceiling.
 */
export interface CanonContextBudget {
    /** Maximum total items across concepts, notes, examples, and evidence chunks (default 25). */
    MaxTotalItems?: number;
    /** Maximum total rendered character length of the unified prompt block (default 24,000). */
    MaxTotalChars?: number;
    /** Maximum Canon concepts included in the prompt block (default 10). */
    MaxConcepts?: number;
    /** Maximum agent notes included in the prompt block (default 5). */
    MaxNotes?: number;
    /** Maximum few-shot examples included in the prompt block (default 3). */
    MaxExamples?: number;
    /** Maximum non-concept RAG evidence chunks included in the prompt block (default 8). */
    MaxSearchResults?: number;
}

/** Resolved effective budget with all numeric caps populated. */
export interface ResolvedCanonContextBudget {
    readonly MaxTotalItems: number;
    readonly MaxTotalChars: number;
    readonly MaxConcepts: number;
    readonly MaxNotes: number;
    readonly MaxExamples: number;
    readonly MaxSearchResults: number;
}

/** One resolved visible concept ready for prompt assembly and citation tracking. */
export interface CanonResolvedConceptItem {
    readonly ConceptID: string;
    readonly Name: string;
    readonly ConceptType: string;
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly Synonyms: readonly string[];
    readonly Status: CanonConceptStatus;
    readonly AuthorityTier: string | null;
    /** Higher number = higher authority rank (for deterministic ordering). */
    readonly AuthorityRank: number;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Score: number;
    /** Shipped inline wiki citation token `[[MJ: Graph Concepts|<ID>|<Name>]]` (D11 / MJ #6963). */
    readonly CitationToken: string;
    readonly VisibilityOutcome: 'Allowed';
    readonly OriginRoute: CanonConceptOriginRoute;
    readonly EffectiveFrom: Date | null;
    readonly EffectiveTo: Date | null;
    /** True when the concept is a person-approved Policy/Constraint concept that sits in Tier 1 (Finding 492). */
    readonly IsConstraintPolicy: boolean;
    /** Entity-derived approval mode (`MJ: Graph Concepts.ApprovalMode`) used to gate non-negotiable Tier 1 authority. */
    readonly ApprovalMode?: MJGraphConceptEntity['ApprovalMode'];
}

/** One admitted visible non-concept structural subgraph node ready for budgeted prompt rendering & D13 telemetry (Finding 542). */
export interface CanonStructuralNodeItem {
    readonly Key: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Label: string;
    readonly Description: string | null;
    /** Shipped inline wiki citation token `[[<EntityName>|<RecordID>|<Label>]]` via `FormatDocRecordLink`. */
    readonly CitationToken: string;
    /** Optional base table name for `MJ: Entities` nodes when readable by caller and audience. */
    readonly BaseTable?: string | null;
    /** Optional base view name for `MJ: Entities` nodes when readable by caller and audience. */
    readonly BaseView?: string | null;
    /** Optional unified Canon membership state (e.g. `'Stale'`). */
    readonly CanonState?: GraphNodeView['CanonState'];
    /** Optional D20 stale warning when `CanonState === 'Stale'`. */
    readonly StaleWarning?: string;
    /** Optional path weight / score carried from subgraph expansion. */
    readonly PathWeight?: number;
}

/** One structural subgraph edge connecting two admitted nodes (Finding 542). */
export interface CanonStructuralEdgeItem {
    readonly ID: string;
    readonly TypeName: string;
    readonly Source: GraphNodeRef;
    readonly Target: GraphNodeRef;
    readonly IsDirected: boolean;
    readonly Weight: number;
    readonly Description: string | null;
    /** Entity-derived edge review status (`MJ: Graph Edges.Status`) for D28 `[Provisional]` rendering & ranking. */
    readonly Status?: MJGraphEdgeEntity['Status'];
}

/** A question term that resolved unambiguously to a visible Canon concept (D44). */
export interface CanonResolvedTerm {
    readonly Term: string;
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Status: CanonConceptStatus | undefined;
    readonly Score: number;
    readonly MatchKind: ConceptMatchKind;
    readonly CitationToken: string;
}

/** One visible candidate concept for an ambiguous question term (D44 / D52). */
export interface CanonAmbiguousCandidate {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Status: CanonConceptStatus | undefined;
    readonly Score: number;
    readonly CitationToken: string;
}

/** A question term that matched multiple visible concepts equally well (D44 / D52). */
export interface CanonAmbiguousTerm {
    readonly Term: string;
    readonly Candidates: readonly CanonAmbiguousCandidate[];
}

/** An open `Contradicts` edge between two visible concepts in scope (D37 / D44). */
export interface CanonOpenContradiction {
    readonly EdgeID: string;
    readonly SourceConceptID: string;
    readonly SourceConceptName: string;
    readonly SourceCitationToken: string;
    readonly TargetConceptID: string;
    readonly TargetConceptName: string;
    readonly TargetCitationToken: string;
    readonly Description: string | null;
}

/**
 * Structured D44 answerability result returned before an agent acts.
 * Hidden concepts NEVER appear in `ResolvedTerms`, `AmbiguousTerms`, or `OpenContradictions`;
 * a term matching only hidden concepts is reported in `UnknownTerms`.
 */
export interface CanonAnswerability {
    readonly ResolvedTerms: readonly CanonResolvedTerm[];
    readonly AmbiguousTerms: readonly CanonAmbiguousTerm[];
    readonly UnknownTerms: readonly string[];
    readonly OpenContradictions: readonly CanonOpenContradiction[];
    /** Semantic coverage score in `[0, 1]` (D44). */
    readonly CoverageScore: number;
    /** Non-empty fail-closed reason when Canon vector search is unconfigured/unavailable (D64). */
    readonly UnavailableReason?: string;
}

/** Server-internal withheld concept captured for Frozen Test #7 telemetry (never surfaced to prompts). */
export interface CanonWithheldConceptTrace {
    readonly ConceptID: string;
    readonly GraphID: string;
    readonly Score: number;
    readonly VisibilityOutcome: 'Hidden' | 'Redacted';
    readonly OriginRoute: CanonConceptOriginRoute;
}

/** Budget accounting stats returned on {@link CanonContextResult}. */
export interface CanonContextBudgetStats {
    readonly TotalItems: number;
    readonly TotalChars: number;
    readonly DroppedConcepts: number;
    readonly DroppedNotes: number;
    readonly DroppedExamples: number;
    readonly DroppedChunks: number;
    /** Structural subgraph nodes/edges dropped due to item or character budget ceilings (Finding 542 / D38). */
    readonly DroppedStructuralItems?: number;
    readonly DuplicateConceptsCollapsed: number;
    /** Total candidate items dropped due to item or character budget ceilings (D38 / Finding 487). */
    readonly ItemsDroppedForBudget: number;
    /** True when the `MaxTotalChars` ceiling caused one or more whole items to be excluded (D38 / Finding 487). */
    readonly CharsLimitHit: boolean;
    /** Names of every configured cap that actually truncated results during resolution (D38 / Finding 487). */
    readonly CapsHit: readonly string[];
    /** Count of concepts withheld by D34 per-decision-class random holdout when enabled. */
    readonly RandomHoldoutWithheldCount?: number;
}

/** Input options for {@link CanonContextResolver.Resolve}. */
export interface CanonContextResolverParams {
    /** Natural-language user question or prompt input. */
    Question?: string;
    /** Optional explicit terms to evaluate for D44 answerability (overrides automatic term extraction). */
    Terms?: readonly string[];
    /**
     * **SERVER-CALLER-ONLY** explicit seed concepts or records. Per U5 Rule 4, when seeds are
     * supplied the resolver skips inferring concepts from `Question` and expands directly from
     * `Seeds`. Never expose `Seeds` as a model-facing tool input or populate from test/fixture
     * answer keys; question-driven runs must omit `Seeds`.
     */
    Seeds?: readonly GraphNodeRef[];
    /** Optional single graph name or ID to scope concept resolution to. */
    GraphName?: string;
    /** Optional list of graph names or IDs to scope concept resolution to. */
    GraphNames?: readonly string[];
    /** Optional edge-type filter forwarded to graph expansion. */
    EdgeTypes?: readonly string[];
    /** Maximum graph expansion depth (default 2). */
    MaxDepth?: number;
    /** Maximum graph expansion nodes before budgeting (default 50). */
    MaxNodes?: number;
    /** Include `Proposed` concepts alongside `Approved` (default `false`). */
    IncludeProposed?: boolean;
    /** Point-in-time date for D16 effective-date filtering (default today). */
    AsOfDate?: Date | string;
    /**
     * When `true` and `AsOfDate` is omitted, deterministically parse explicit time intent from
     * `Question` via `ParseCanonAsOfDate` before D16 effective-date filtering (default `false`).
     * Explicit `AsOfDate` always takes precedence.
     */
    AutoParseAsOfDate?: boolean;
    /** Optional parser settings (`Now`, `FiscalYearStartMonth`, `RangeAnchor`) used when `AutoParseAsOfDate` is `true`. */
    AsOfDateParseOptions?: CanonAsOfDateParseOptions;
    /**
     * Conversation-scoped disambiguation memory (`term -> chosen ConceptID + optional PolicyHint`).
     * Unlike `Seeds` (U5 Rule 4), `ClarifiedTerms` does NOT skip semantic resolution for other terms
     * in `Question`; each clarified `ConceptID` is re-verified per turn against `usableGraphIds`,
     * `FilterNodesForUser`, FLS, `IncludeProposed`, and `AsOfDate`.
     */
    ClarifiedTerms?: CanonClarifiedTermsMap;
    /**
     * When `true`, verified entries in `ClarifiedTerms` remain active on follow-up turns even when
     * the term is not repeated verbatim in `Question` (e.g., delta prompts like `"now break it down by region"`).
     * Defaults to `false` (strictly term/clause-matched).
     */
    StickyClarifiedTerms?: boolean;
    /**
     * D47 setting: retrieval and resolution ALWAYS use synonyms; this controls ONLY whether
     * synonyms are written into the prompt text (default `true` to match current behavior until
     * Wave 7 scorecard compares both modes).
     */
    IncludeSynonymsInPrompt?: boolean;
    /** When `true`, also persist `'Retrieved'` rows in `MJ: AI Agent Context Items` (default `false`). */
    RecordRetrievedTelemetry?: boolean;
    /** When `true` (default), emit 1 deduped `MJ: Audit Logs` gap alert per unknown/ambiguous term. */
    EmitGapAlerts?: boolean;
    /**
     * Controls which unknown terms emit `MJ: Audit Logs` gap alerts (Finding 488):
     * - `'all-unknown'` (default for explicit/direct `CanonContextResolver.Resolve` calls): emit for every unknown term.
     * - `'hidden-only'` (default for agent runs): emit ONLY for terms that matched a hidden/withheld concept (D44).
     */
    GapAlertPolicy?: 'all-unknown' | 'hidden-only';
    /** Single run-level item & character budget sitting above per-scope `MaxResults` (D9 / D10). */
    Budget?: CanonContextBudget;
    /** Agent currently executing (enables notes/examples, pre-execution RAG, scoped prompt parts, persona). */
    Agent?: MJAIAgentEntityExtended;
    /** Run ID for `MJ: AI Agent Context Items` telemetry (`AgentRunID` or `AgentSessionID` required to persist). */
    AgentRunID?: string | null;
    /** Optional run step ID for `MJ: AI Agent Context Items` telemetry. */
    AgentRunStepID?: string | null;
    /** Optional realtime session ID for `MJ: AI Agent Context Items` telemetry. */
    AgentSessionID?: string | null;
    /** Optional conversation detail ID for `MJ: AI Agent Context Items` telemetry (requires `AgentSessionID`). */
    ConversationDetailID?: string | null;
    /** Optional conversation ID for provisional note boost (Finding 61). */
    ConversationID?: string;
    /** Optional full conversation messages for pre-execution RAG query templates. */
    ConversationMessages?: ChatMessage[];
    /** Optional acting user ID for note/example scoping (defaults to `ContextUser.ID`). */
    UserID?: string;
    /** Optional company ID for note/example scoping. */
    CompanyID?: string;
    /** Optional multi-tenant primary scope entity ID. */
    PrimaryScopeEntityID?: string;
    /** Optional multi-tenant primary scope record ID. */
    PrimaryScopeRecordID?: string;
    /** Optional multi-tenant secondary scope dimensions. */
    SecondaryScopes?: Record<string, SecondaryScopeValue>;
    /** Optional agent secondary scope config. */
    SecondaryScopeConfig?: SecondaryScopeConfig | null;
    /** Optional current agent payload for pre-execution RAG query templates. */
    Payload?: unknown;
    /** Active skill IDs for this run (passed to pre-execution RAG skill principal check). */
    ActiveSkillIDs?: string[];
    /** Additional principals besides `ContextUser` who will see the output (shared-room safety). */
    AudienceReaders?: readonly UserInfo[];
    /** When true, restricts injected notes/examples to shared/scoped-only entries (never user-owned). */
    ForceSharedOnlyMemory?: boolean;
    /** Optional user policy for persona resolution. */
    UserPolicy?: MJAIAgentUserPolicyEntity | null;
    /** Optional memory rerank observability hook. */
    MemoryObservability?: AgentMemoryObservability;
    /** Toggle route 1: notes & examples via `AgentContextInjector` (default `true` when `Agent` supplied). */
    IncludeNotesAndExamples?: boolean;
    /** Toggle route 2: pre-execution RAG + `GraphSearchProvider` via `AgentPreExecutionRAG` (default `true` when `Agent` supplied). */
    IncludePreExecutionRAG?: boolean;
    /** Toggle route 3: scoped prompt parts via `PromptComponentResolver` (default `true` when `Agent` supplied). */
    IncludeScopedPromptParts?: boolean;
    /** Toggle route 4: agent instance persona & instructions block (default `true` when `Agent` supplied). */
    IncludePersonaAndInstructions?: boolean;
    /** Optional executing agent instance ID (D62 isolation & runtime conflict detection). */
    InstanceAgentID?: string | null;
    /** Optional executing agent instance display name (falls back to `Agent.Name`). */
    InstanceAgentName?: string | null;
    /** Optional base template agent ID of the executing instance (D62 isolation & ancestor constraint scope). */
    InstanceBaseAgentID?: string | null;
    /** Optional owner user ID of the personal agent instance (D62 strict per-user isolation). */
    InstanceOwnerUserID?: string | null;
    /** Optional personal standing instructions on the executing agent instance (D62). */
    InstanceAdditionalInstructions?: string | null;
    /** Optional persona text on the executing agent instance (D62). */
    InstancePersonaText?: string | null;
    /**
     * When `true` (default when `InstanceOwnerUserID` is present and matches `ContextUser.ID`),
     * raises ONE deduplicated owner-first `Canon Instance Constraint Conflict` request per detected
     * contradiction (zero to stewards; D62).
     */
    RaiseConflictRequests?: boolean;
    /** Pre-formatted D62 instance instructions & persona block (populated by Slice 4.5). */
    InstanceInstructionsBlock?: string | null;
    /** D62 runtime conflict notices stating where instance instructions disagree with approved Constraints. */
    InstanceConstraintConflictNotices?: readonly string[];
    /** Optional decision class label used for D34 per-class random holdout when enabled. */
    DecisionClass?: string;
    /** Calling user — required for all visibility and permission checks. */
    ContextUser: UserInfo;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
}

/** Result returned by {@link CanonContextResolver.Resolve}. */
export interface CanonContextResult {
    /** Unified, precedence-ordered, deduplicated, budgeted, citation-contracted prompt block. */
    readonly PromptText: string;
    /** Deduplicated visible Canon concepts included in `PromptText`. */
    readonly Concepts: readonly CanonResolvedConceptItem[];
    /** Tier 1 canonical Constraint notes included in `PromptText`. */
    readonly ConstraintNotes: readonly MJAIAgentNoteEntity[];
    /** Tier 3 canonical behavior-rule notes included in `PromptText`. */
    readonly CanonicalBehaviorNotes: readonly MJAIAgentNoteEntity[];
    /** Tier 4 provisional notes included in `PromptText`. */
    readonly ProvisionalNotes: readonly MJAIAgentNoteEntity[];
    /** Tier 5 established non-canonical notes included in `PromptText`. */
    readonly EstablishedNotes: readonly MJAIAgentNoteEntity[];
    /** Few-shot examples included in `PromptText`. */
    readonly Examples: readonly MJAIAgentExampleEntity[];
    /** Deduplicated non-concept RAG evidence chunks included in `PromptText`. */
    readonly EvidenceChunks: readonly SearchResultItem[];
    /** Scoped prompt parts resolved for the agent's prompt (if any). */
    readonly ScopedPromptParts: readonly MJScopedPromptPartEntity[];
    /** Underlying pre-execution RAG result (for artifact persistence), or `null`. */
    readonly RAGResult: AgentPreExecutionRAGResult | null;
    /** Expanded visible subgraph covering resolved seeds and concepts. */
    readonly Subgraph: GraphSubgraph;
    /** Admitted non-concept structural subgraph nodes included in `PromptText` (Finding 542). */
    readonly StructuralNodes?: readonly CanonStructuralNodeItem[];
    /** Admitted structural subgraph edges included in `PromptText` (Finding 542). */
    readonly StructuralEdges?: readonly CanonStructuralEdgeItem[];
    /** Structured D44 answerability metadata (zero hidden-concept leaks). */
    readonly Answerability: CanonAnswerability;
    /** IDs of persisted `MJ: AI Agent Context Items` rows (`Injected`, `Withheld`, `Retrieved`). */
    readonly ContextItemIDs: readonly string[];
    /** IDs of persisted `MJ: Audit Logs` gap alert rows. */
    readonly GapAlertAuditLogIDs: readonly string[];
    /** Budget & deduplication counters. */
    readonly BudgetStats: CanonContextBudgetStats;
    /** D62 runtime conflicts detected between this instance's instructions/persona and Approved Constraints. */
    readonly InstanceConstraintConflicts: readonly AgentConstraintConflict[];
    /** Deduplicated owner-first `MJ: AI Agent Requests` IDs raised for detected D62 runtime conflicts. */
    readonly InstanceConflictRequestIDs: readonly string[];
    /** Concept IDs withheld by D34 per-decision-class random holdout when enabled. */
    readonly RandomHoldoutWithheldConceptIDs?: readonly string[];
    /** D34 experiment arm (`'Holdout'` or `'Control'`) whenever random holdout is enabled (Finding 1172). */
    readonly RandomHoldoutArm?: 'Holdout' | 'Control';
    /** Deterministic `[0, 1)` holdout bucket whenever random holdout is enabled (Finding 1172). */
    readonly RandomHoldoutBucket?: number;
    /** Configured holdout probability in `[0, 1]` whenever random holdout is enabled (Finding 1172). */
    readonly RandomHoldoutRate?: number;
    /** Decision class evaluated whenever D34 random holdout is enabled (Findings 597 & 1172). */
    readonly RandomHoldoutDecisionClass?: string;
    /** Deterministic bucketing seed (AgentRunID, AgentSessionID, or per-call UUID) whenever D34 random holdout is enabled (Findings 597 & 1172). */
    readonly RandomHoldoutSeed?: string;
    /** Verified `ClarifiedTerms` entries that survived visibility/budget checks on this turn (structured-only `PolicyHint`). */
    readonly AppliedClarifiedTerms?: readonly CanonAppliedClarifiedTerm[];
    /** Deterministic `AsOfDate` parse metadata populated when `AutoParseAsOfDate: true` and `AsOfDate` was omitted. */
    readonly ParsedAsOfDate?: ParsedCanonAsOfDateResult;
}

/** Inputs for {@link CanonContextResolver.RecordCitedContextItems}. */
export interface RecordCitedContextItemsParams {
    /** Agent response text containing inline `[[<EntityName>|<ID>|<Name>]]` citations (D11 / Finding 542). */
    ResponseText: string;
    /**
     * Optional concept IDs attributed by a host that formats user-facing citations without inline
     * `[[MJ: Graph Concepts|ID|Name]]` wikilinks (e.g., matching cited `[Title](URL)` source links
     * back to injected concepts). Always intersected with `InjectedConcepts` so uninjected or
     * unauthorized concept IDs can never be recorded as `'Cited'`.
     */
    ExplicitCitedConceptIDs?: readonly string[];
    /** Concepts that were injected during this run (from {@link CanonContextResult.Concepts}). */
    InjectedConcepts: readonly CanonResolvedConceptItem[];
    /** Optional structural subgraph nodes injected during this run (from {@link CanonContextResult.StructuralNodes}). */
    InjectedStructuralNodes?: readonly CanonStructuralNodeItem[];
    /** Run ID (`AgentRunID` or `AgentSessionID` required to persist rows). */
    AgentRunID?: string | null;
    /** Optional run step ID. */
    AgentRunStepID?: string | null;
    /** Optional realtime session ID. */
    AgentSessionID?: string | null;
    /** Optional conversation detail ID (requires `AgentSessionID`). */
    ConversationDetailID?: string | null;
    /** Citation source tag (defaults to `'Agent Response'`). */
    CitationSource?: NonNullable<MJAIAgentContextItemEntity_IAgentContextItemDetails['CitationSource']>;
    /** Calling user. */
    ContextUser: UserInfo;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
}

/** Result returned by {@link CanonContextResolver.RecordCitedContextItems}. */
export interface CanonCitationRecordResult {
    /** Concept IDs that were injected and cited in `ResponseText`. */
    readonly CitedConceptIDs: readonly string[];
    /** Injected concept IDs not cited in `ResponseText`. */
    readonly UncitedInjectedConceptIDs: readonly string[];
    /** Cited concept tokens not present in the injected approved set (for Wave 7 scorecard). */
    readonly UnapprovedOrUnknownCitations: readonly { readonly RecordID: string; readonly DisplayName: string }[];
    /** Structural node keys (`EntityName|RecordID`) that were injected and cited in `ResponseText` (Finding 542). */
    readonly CitedStructuralNodeKeys?: readonly string[];
    /** IDs of persisted `'Cited'` rows in `MJ: AI Agent Context Items`. */
    readonly CreatedContextItemIDs: readonly string[];
}
