/**
 * @fileoverview Core type definitions for the SearchEngine package.
 *
 * Defines request/response types, filters, and result structures used
 * throughout the search engine for vector, full-text, and entity search
 * with Reciprocal Rank Fusion.
 *
 * @module @memberjunction/search-engine
 */
import type { UserInfo } from '@memberjunction/core';
import type { ProjectPolicyScope } from '@memberjunction/core-entities';

/**
 * Source types that can contribute to search results.
 */
export type SearchSource = 'vector' | 'fulltext' | 'entity' | 'storage' | 'tag' | 'graph' | 'SemanticGraph';

/**
 * Discriminator for how a search result should be rendered in the UI.
 * - 'entity-record': A record from an MJ entity (navigable via EntityRecord viewer)
 * - 'storage-file': A file from a file storage provider (open externally)
 * - 'content-item': A content item (articles, web pages, etc.)
 */
export type SearchResultType = 'entity-record' | 'storage-file' | 'content-item';

/**
 * Search modes that control the level of enrichment applied to results.
 * - 'full': Apply all enrichment (icons, record names, tags)
 * - 'preview': Skip enrichment for faster results (e.g., autocomplete)
 */
export type SearchMode = 'full' | 'preview';

/**
 * Per-source score breakdown for a search result.
 */
export interface SearchScoreBreakdown {
    /** Score from vector similarity search (baseline-calibrated for anisotropic cosine models) */
    Vector?: number;
    /** Raw uncalibrated cosine similarity from the vector store when model calibration shifted `Vector` */
    VectorRaw?: number;
    /** Score from full-text search */
    FullText?: number;
    /** Score from entity LIKE-based search */
    Entity?: number;
    /** Score from file storage search */
    Storage?: number;
    /** Score from tag-weighted search */
    Tag?: number;
    /** Score from semantic graph expansion */
    Graph?: number;
    /**
     * Re-rank score from the optional re-ranker stage (post-RRF, pre-dedup).
     * When present, the top-level `Score` has been replaced by this value.
     */
    ReRank?: number;
    /**
     * Normalized per-user entity affinity strength in `(0, 1]` derived from
     * `MJ: User Record Logs` and `MJ: User Favorites`. Present only when a
     * positive affinity boost was applied for the signed-in user.
     */
    EntityAffinity?: number;
}

/**
 * Filters that can be applied to narrow search results.
 */
export interface SearchFilters {
    /** Restrict to specific entity names */
    EntityNames?: string[];
    /** Restrict to specific source types (vector metadata filter) */
    SourceTypes?: string[];
    /** Require specific tags */
    Tags?: string[];
}

/**
 * Parameters for executing a search.
 */
export interface SearchParams {
    /** The search query text */
    Query: string;
    /** Maximum number of results to return (default: 20) */
    MaxResults?: number;
    /** Optional filters to narrow results */
    Filters?: SearchFilters;
    /**
     * Minimum semantic similarity (0-1), applied to the vector lane's own score BEFORE fusion.
     * Vector hits below it are dropped. Keyword, full-text, tag and storage hits have no numeric
     * floor (a hit already means the text matched), and the fused `Score` is never compared to it.
     */
    MinScore?: number;
    /** Search mode: 'full' applies enrichment, 'preview' skips it for speed */
    Mode?: SearchMode;
    /**
     * When true, enrichment attaches entity icons and display names from in-memory metadata
     * but skips the batched `GetEntityRecordNames` database lookup. Useful for callers
     * (such as retrieval pipelines) that only consume IDs/snippets or hydrate records separately.
     */
    SkipNameEnrichment?: boolean;
    /**
     * Optional array of `MJ: Search Scopes` record IDs. When provided, the engine resolves
     * each scope's metadata (providers, external indexes, entities, storage accounts) and
     * runs only those constrained providers. Results from multiple scopes are combined via
     * cross-scope RRF fusion. When omitted/empty, behaves as if the Global scope was used
     * (backward compatible). A single scope marked `IsGlobal=true` is also treated as no
     * filter.
     *
     * Every ID must name a scope that is active right now. If any is inactive, expired, or not
     * found, the search is refused (`Success: false`, an error naming the scope) — it is never
     * run without that scope, and never widened to a global search.
     */
    ScopeIDs?: string[];
    /**
     * Optional multi-tenant runtime context. Interpolated into each scope's Nunjucks-rendered
     * MetadataFilter, ExtraFilter, UserSearchString, and FolderPath values so the same scope
     * definition can serve many tenants. See Section 9 of plans/search-scopes-rag-plus.md.
     */
    SearchContext?: SearchContext;
    /**
     * Optional per-agent fusion weight override. When set, the engine applies these weights
     * during cross-scope RRF fusion and honors them per-provider when weighting
     * within-scope lists. Resolution order: this > SearchScope.ScopeConfig.fusionWeights >
     * engine defaults. Example: `{ vector: 2.0, fulltext: 1.0, entity: 1.0, storage: 1.0 }`.
     */
    FusionWeightsOverride?: FusionWeightsByProvider;
    /**
     * Optional per-provider `topK` overfetch multiplier. Compensates for residual late
     * permission filtering by requesting more candidates from each provider than the caller
     * strictly wants. The final result count is still bounded by `MaxResults`. When not set, the
     * largest `permissionOverfetchFactor` declared by the resolved scopes' `ScopeConfig` applies, else
     * the engine default (2). Whatever the source, the factor is clamped to 1–20.
     */
    PermissionOverfetchFactor?: number;
    /**
     * Optional ID of the AIAgent on whose behalf this search runs. When set, the engine
     * stamps it onto the SearchExecutionLog row so analytics can attribute usage back to
     * the calling agent. Pass-through only — permission resolution does its own agent
     * lookup separately via the resolver caller.
     */
    AIAgentID?: string | null;
    /**
     * Optional single Project ID to constrain search results to records belonging
     * to that Project (via `MJ: Project Record Links` or direct `ProjectID` FKs).
     */
    ProjectID?: string | null;
    /**
     * Optional explicit Project access scope (`All` | `Include` | `Exclude`).
     * Intersected with `ProjectID` and any active `AIAgentUserPolicy` project scope
     * whenever `AIAgentID` is provided.
     */
    ProjectScope?: ProjectPolicyScope | null;
    /**
     * Optional ID of the AI Skill active for this search. Stamped onto the SearchExecutionLog
     * row alongside `AIAgentID`.
     *
     * A skill is a search principal in its own right — activating one can reach a scope the
     * user's own roles do not grant — so a log that records only the agent cannot reconstruct
     * why a scope was reachable. Pass-through only: the engine does not resolve entitlement
     * itself, the caller that selects scopes does.
     */
    AISkillID?: string | null;
    /**
     * Everyone besides `contextUser` who will see this search's results. When set, a result
     * survives only if **every** reader may read it: the engine runs its permission safety net
     * (entity read, row filters, ownership, and the origin-record gate for derived content)
     * once for the caller and once per reader, and keeps the intersection. Use it for a shared
     * conversation, where the asker's reach is the ceiling but not the floor — a document one participant
     * can't open must not be quoted to the room because another participant could. Readers never widen
     * a result set. The engine does not resolve IDs to users, and nothing in the GraphQL surface sets this today.
     *
     * Four rules for callers:
     * 1. **Pass hydrated `UserInfo` objects** (e.g. from `UserCache`): every reader needs a non-empty `ID`
     *    and a `UserRoles` array. A malformed audience — `Readers` not an array, a `null` reader, a reader
     *    with no `ID` or with no `UserRoles` array — fails the search (`Success: false`, an error starting
     *    "SearchEngine: invalid Audience"); it is never skipped. `UserRoles: []` is legitimate and reads
     *    nothing, which empties the result.
     * 2. **Expect no storage hits.** `storage-file` results are dropped under an audience: storage hits are
     *    re-checked (account permission and the tracked-file rule) for the caller only; per-reader storage
     *    checks are a follow-up.
     * 3. **Show the room `fused`/`final` results.** `streamSearch`'s `provider` events never carry results
     *    (only `providerName`, `durationMs` and `resultCount`, for progress): they arrive before any permission pass.
     * 4. **Check each reader's scope entitlement yourself.** Scope entitlement (`SearchScopePermission`),
     *    `ServerDerived` dimensions, scope `ExtraFilter`/`MetadataFilter` templates and vector push-down are
     *    evaluated for the caller only. A host must check that every reader may use the scopes it passes, and
     *    must not rely on dimension-only bounds to keep a room inside its reach.
     *
     * Two further limits:
     * - **`SourceCounts`, and a streamed `provider` event's `resultCount`, are counted before the permission and
     *   audience passes**, so they reveal the caller's unfiltered reach to anyone shown them. Don't show them to a room.
     * - **The result cache keys on reader IDs.** Within its 30 s TTL, a reader object with the same `ID` but
     *   different hydration (roles changed, say) gets the cached verdict.
     */
    Audience?: SearchAudience;
}

/**
 * The people, other than the caller, who will see a search's results. See {@link SearchParams.Audience}.
 */
export interface SearchAudience {
    /**
     * Readers besides the caller, as hydrated `UserInfo` objects: a non-empty `ID` and a `UserRoles` array
     * each (`[]` for a reader with no roles). The caller is always a reader; listing them again, or listing
     * a reader twice, is harmless. A reader that is `null`, has no `ID` or has no `UserRoles` array fails the search.
     */
    Readers: UserInfo[];
}

/**
 * Runtime multi-tenant context that flows through every provider so a single
 * `SearchScope` definition can serve many tenants without per-tenant scope clones.
 *
 * Fields are injected into each scope's Nunjucks-rendered values as:
 * - `{{ context.PrimaryScopeRecordID }}`
 * - `{{ context.SecondaryScopes.<dimensionName> }}`
 *
 * Type-aligned with the agent memory system's `SecondaryScopeConfig` / `SecondaryScopeValue`
 * in `@memberjunction/ai-core-plus` — the same `ExecuteAgentParams.primaryScopeRecordId` +
 * `secondaryScopes` flow through notes, pre-execution RAG, and scoped search without any
 * translation.
 */
export interface SearchContext {
    /** Entity type that represents the tenant (e.g., Organization, Company). Optional — descriptive only. */
    PrimaryScopeEntityID?: string;
    /** Specific tenant record ID. NULL = no tenant filtering. */
    PrimaryScopeRecordID?: string;
    /** Additional dimensional scoping (e.g., `{ DepartmentID: 'support', ContactID: '...' }`). */
    SecondaryScopes?: Record<string, SecondaryScopeValue>;
}

/**
 * One dimensional scope value. Mirrors the canonical type from `@memberjunction/ai-core-plus`
 * (`SecondaryScopeValue = string | number | boolean | string[]`) so the same
 * `ExecuteAgentParams.secondaryScopes` value flows through notes, pre-execution RAG, and
 * scoped search with zero translation. Re-declared here rather than imported to avoid a
 * reverse dependency (search-engine → ai-core-plus).
 *
 * Per-dimension inheritance mode (strict vs. cascading) lives on the scope's
 * `SearchContextConfig.dimensions[].inheritanceMode`, not on the runtime value.
 */
export type SecondaryScopeValue = string | number | boolean | string[];

// ─────────────────────────────────────────────────────────────────────────────
// Dimension DECLARATION — the shape stored in `SearchScope.SearchContextConfig`.
//
// The column has existed since the Search Scopes schema shipped and documents
// `dimensions[] / inheritanceMode / strictValidation`, but nothing read it: dimensions
// arrived as a free-form bag that any caller — including an LLM writing a tool call — could
// author. These types make the declaration enforceable, so a dimension can be an access
// bound rather than a narrowing convenience.
//
// Declared here rather than imported from `ai-core-plus` for the same reason
// `SecondaryScopeValue` is (see above): search-engine must not take a reverse dependency.
// ─────────────────────────────────────────────────────────────────────────────

/** Who may author a dimension's value at run time. */
export type ScopeDimensionTrust =
    /** Accepted from the caller, then grammar-validated. Narrowing only. Default. */
    | 'CallerSupplied'
    /** Derived by the engine. Caller-supplied values for this key are DISCARDED. */
    | 'ServerDerived';

/** Value grammar. The engine REJECTS a value that fails its declared grammar. */
export type ScopeDimensionValueType =
    | 'uuid' | 'uuid[]' | 'enum' | 'int' | 'iso-date' | 'bool' | 'freetext';

/** Lattice used when a caller may only NARROW a server-derived dimension. */
export type ScopeDimensionValueDomain = 'scalar' | 'set' | 'opaque';

/** One declared dimension of a scope's Search Context. */
export interface ScopeSecondaryDimension {
    /** Key as it appears in `SearchContext.SecondaryScopes`. */
    name: string;
    /**
     * True when this dimension participates in the ACCESS BOUND. Acts as a profile:
     * implies `trust: 'ServerDerived'`, fail-closed resolution, and forbids `freetext`.
     */
    restricts?: boolean;
    trust?: ScopeDimensionTrust;
    valueType?: ScopeDimensionValueType;
    /** Required when `valueType === 'enum'`. */
    enumValues?: string[];
    valueDomain?: ScopeDimensionValueDomain;
    /**
     * `MJ: Queries` row that derives this dimension's value. Run as the acting user, so its
     * `MJ: Query Permissions` gate the derivation. Bound parameters: PrimaryScopeRecordID,
     * UserID, AgentID.
     */
    expansionQueryID?: string;
    /** Names a ServerDerived dimension this one may only narrow (never widen). */
    narrowingOf?: string;
    /**
     * The dimension must resolve to a **non-empty** value or the search is refused (`ScopeDimensionError`).
     * Unresolved and resolved-to-nothing (an expansion query with no rows, `null`, an empty set, a blank
     * string) are both refusals: a required dimension is the bound, and "nothing reachable" means nothing
     * to search — never a lane left unbounded because its template clause rendered empty. The one
     * exemption is an explicitly declared `inheritanceMode: 'cascading'`, where an empty value is
     * meaningful (untagged content applies to everyone) and is allowed through; a cascading template must
     * then carry an `{% else %}<column> IS NULL` branch, or an empty set widens the lane to every tagged
     * row. An empty value on a dimension that is not required still reaches the template.
     */
    required?: boolean;
    defaultValue?: SecondaryScopeValue | null;
    /**
     * Required acknowledgment when a RESTRICTING dimension declares `inheritanceMode: 'cascading'`.
     *
     * `cascading` means "content that lacks this dimension applies to everyone" — permissive, and
     * therefore the wrong posture for a boundary. It is occasionally what an author genuinely wants
     * (untagged legacy content that should stay visible while it is being backfilled), so it is not
     * forbidden — but it must be deliberate rather than a default someone inherited, and it must be
     * greppable. Setting this to true is that acknowledgment; without it the scope refuses to load.
     */
    acknowledgeCascadingOnBoundary?: boolean;
    /**
     * Marks this dimension as **advisory** (§5.12 supersession): it may only ever cause content to
     * be REMOVED from an already-entitled set, never added.
     *
     * The consequence is a deliberately inverted failure posture. A boundary fails CLOSED — if it
     * cannot be resolved the search is refused. An advisory dimension fails **SOFT** — if it cannot
     * be resolved it is simply dropped and the search proceeds, because the worst case is that a
     * superseded corpus stays in the results. Getting a boundary wrong leaks data; getting this
     * wrong makes relevance worse.
     *
     * `advisory` and `restricts` are mutually exclusive; declaring both is a contradiction and is
     * rejected at load.
     */
    advisory?: boolean;
    /**
     * Ordered supersession rules — **first match wins**. Only meaningful on an `advisory` dimension.
     *
     * This is where "invoking skill A+B adds C and removes B" lives. The ordered logic derives a
     * KEY from whichever dimension combination is active; the scope's filter then excludes whatever
     * that key maps to, via a guarded `AND NOT EXISTS (…)` clause. The rules stay data rather than
     * code, and because the clause can only subtract from an already-bounded set, a wrong rule
     * degrades relevance instead of granting access — which is exactly why this needs none of the
     * grammar, positive-assertion or fail-closed machinery a boundary requires.
     */
    supersededByRules?: ScopeSupersessionRule[];
    inheritanceMode?: 'cascading' | 'strict';
    description?: string;
}

/**
 * One ordered supersession rule (§5.12).
 *
 * Fires when EVERY entry in `when` matches the already-resolved dimensions; publishes `key`.
 * Matching is deliberately forgiving in one direction: a resolved value that is an ARRAY matches when
 * it *contains* the expected value, so "the Exam Writer skill is among the active skills" is
 * expressible without the author having to know whether the dimension is scalar or set. String
 * comparison is case-insensitive because UUID casing is not consistent anywhere in MJ, and a rule
 * that silently never fires because of letter case would be near-impossible to debug.
 */
export interface ScopeSupersessionRule {
    /** Dimension name → value that must match. All entries must match for the rule to fire. */
    when: Record<string, SecondaryScopeValue>;
    /** The supersession key published when this rule fires. */
    key: string;
    /** Optional human-readable reason, surfaced in provenance so the decision explains itself. */
    because?: string;
}

/** Parsed `SearchScope.SearchContextConfig`. A null/absent config leaves behavior unchanged. */
export interface ScopeSearchContextConfig {
    dimensions: ScopeSecondaryDimension[];
    defaultInheritanceMode?: 'cascading' | 'strict';
    allowSecondaryOnly?: boolean;
    /** When true, a caller key that is not declared REJECTS the search. */
    strictValidation?: boolean;
}

/**
 * Where a resolved dimension's value actually came from.
 *
 * This is the audit answer to "who decided this?", and it is the difference between a bound
 * that carries an access decision and one that merely looks like it does. `CallerSupplied`
 * means an outside party — possibly an LLM writing a tool call — chose the value; that is
 * fine for a search refinement and unacceptable for an access bound. `ServerDerived` means
 * the engine computed it and no caller could influence it. `DiscardedCaller` records an
 * attempt that was thrown away, which is exactly the event a security review wants to find.
 */
export type DimensionProvenance =
    /** Caller supplied it, the dimension trusts callers, and it passed grammar validation. */
    | 'CallerSupplied'
    /** The engine derived it (an approved expansion query); no caller input was used. */
    | 'ServerDerived'
    /** Nobody supplied it; the declaration's `defaultValue` filled in. */
    | 'Default'
    /** The caller supplied a value for a ServerDerived dimension and it was thrown away. */
    | 'DiscardedCaller'
    /** The caller narrowed within a server-derived bound and the meet survived. */
    | 'Narrowed'
    /** Declared but unresolved — not supplied, not derivable, not required. */
    | 'Absent'
    /** Produced by an ordered advisory rule (§5.12 supersession) rather than by a caller or a query. */
    | 'RuleDerived';

/**
 * Principals a dimension's expansion query may bind.
 *
 * Declared once and shared so the real search path and the `ExplainScope` dry run cannot drift:
 * a preview computed from different principals than the search would use is worse than no
 * preview, because it is confidently wrong.
 */
export interface ScopePrincipals {
    AgentID?: string | null;
    SkillID?: string | null;
}

/** One dimension's resolved value together with the provenance that makes it auditable. */
export interface DimensionExplanation {
    Name: string;
    /** The resolved value, or null when the dimension came out `Absent`. */
    Value: SecondaryScopeValue | null;
    Provenance: DimensionProvenance;
    /** True when this dimension narrows what the search may reach (an access bound). */
    Restricts: boolean;
    /**
     * The inheritance mode actually ENFORCED, after defaulting. A restricting dimension with no
     * explicit mode resolves to `strict`; a non-restricting one to `cascading`.
     */
    InheritanceMode?: 'cascading' | 'strict';
    /** Extra human-readable detail — what was discarded, which query derived it, and so on. */
    Note?: string;
}

/**
 * Per-provider fusion weights. Keys are the `SearchSource` values.
 * Weights > 1 amplify a provider's contribution; weights < 1 dampen it.
 */
export interface FusionWeightsByProvider {
    vector?: number;
    fulltext?: number;
    entity?: number;
    storage?: number;
    tag?: number;
    graph?: number;
    SemanticGraph?: number;
    /** Catch-all for 3rd-party / custom providers keyed by `SourceType` string. */
    [key: string]: number | undefined;
}

/**
 * Constraints assembled from one or more `SearchScope` records and handed to each provider
 * so the provider can narrow its retrieval to the scoped surface and apply native
 * permission / metadata push-down.
 *
 * Providers that receive `scopeConstraints` MUST implement permission push-down
 * (see Section 3.6 of plans/search-scopes-rag-plus.md) — no result the calling user cannot
 * see should ever enter RRF/re-rank.
 */
export interface ScopeConstraints {
    /**
     * For vector and 3rd-party index providers (Elasticsearch, Typesense, AzureAISearch,
     * OpenSearch): only query these external indexes. Each entry carries its IndexType,
     * native identifier, rendered MetadataFilter, and any ExternalIndexConfig.
     *
     * **`[]` and `undefined` mean opposite things.** `undefined` means unscoped (no scope, or a global
     * scope): search everything available, including a configured default index. `[]` means the scope
     * gives this lane nothing: return no results without querying, and never fall back to a default
     * index. Test `=== undefined`, never `?.length` — `[]?.length` is falsy, so the old
     * `ExternalIndexes?.length ? scoped : defaultIndex` pattern widens an empty scope to the default
     * index. `BaseSearchProvider.ScopedExternalIndexRows` applies the rule for one `IndexType`.
     */
    ExternalIndexes?: ScopeExternalIndexConstraint[];
    /**
     * For `EntitySearchProvider` / `FullTextSearchProvider` / `TagSearchProvider`: only search these
     * entities. Same contract as {@link ExternalIndexes}: `undefined` is unscoped (every searchable
     * entity), `[]` is no entity at all — never every entity.
     */
    Entities?: ScopeEntityConstraint[];
    /**
     * For `StorageSearchProvider`: only search these accounts/folders. Same contract as
     * {@link ExternalIndexes}: `undefined` is unscoped (every searchable account), `[]` is no account.
     */
    StorageAccounts?: ScopeStorageConstraint[];
    /**
     * For `GraphSearchProvider`: only search these semantic graphs (ordered by `Priority` asc),
     * sourced from `MJ: Search Scope Graphs` (D8 / U4) with `ScopeConfig.graphNames` as legacy fallback.
     * Same contract as {@link ExternalIndexes}: `undefined` is unscoped (no scope or global scope);
     * `[]` means NO graph at all — never fall back to a default graph or `MJ Canon`.
     */
    Graphs?: ScopeGraphConstraint[];
    /** Multi-tenant runtime context — filters results to a specific tenant/dimension. */
    Context?: SearchContext;
    /**
     * Optional per-provider query rewrites. Map key is the provider's `DriverClass` or
     * `SourceType`. Provider uses this in place of the raw query when present.
     */
    QueryTransforms?: Record<string, string>;
    /**
     * Advanced scope config passed through verbatim. Providers may inspect this for
     * provider-specific knobs (e.g., vector namespace, route key).
     */
    ScopeConfig?: Record<string, unknown>;
    /**
     * The search's audience beyond the caller (`SearchParams.Audience`), set by the engine on every
     * provider call when the audience adds a reader. The engine itself keeps only results every reader
     * may read; a provider that TRAVERSES (`GraphSearchProvider`) must also apply it while it walks, so
     * a result reachable only through something a reader cannot see is never produced.
     */
    AudienceReaders?: readonly UserInfo[];
    /**
     * Optional per-invocation collector for non-fatal provider notices (e.g. per-graph `MaxResults`
     * cap notes; Finding 407). Created fresh per scoped provider invocation so concurrent searches
     * never share mutable state.
     */
    Notices?: string[];
}

/**
 * One external-index row for a scope, post-template-rendering.
 */
export interface ScopeExternalIndexConstraint {
    /** 'Vector' | 'Elasticsearch' | 'Typesense' | 'AzureAISearch' | 'OpenSearch' | 'Other' */
    IndexType: string;
    /** Required when `IndexType='Vector'`. The MJ `VectorIndex.ID` to target. */
    VectorIndexID?: string;
    /** Required when `IndexType != 'Vector'`. The engine-native index/collection/alias name. */
    ExternalIndexName?: string;
    /**
     * Rendered (post-Nunjucks, post-SearchContext-interpolation) native metadata filter.
     * Pinecone/Qdrant/PGVector filter object, or Elasticsearch filter DSL, etc. Provider
     * interprets. Parsed JSON object when the source was JSON; otherwise the raw rendered
     * string.
     */
    MetadataFilter?: unknown;
    /** Any extra provider-interpreted config (cluster alias, routing key). */
    ExternalIndexConfig?: unknown;
    /** ID of the originating `MJ: Search Scope External Indexes` row (for observability). */
    SearchScopeExternalIndexID?: string;
}

/**
 * One scoped entity, post-template-rendering.
 */
export interface ScopeEntityConstraint {
    EntityID: string;
    EntityName: string;
    /** Rendered SQL WHERE fragment (Nunjucks templating already applied). */
    ExtraFilter?: string;
    /** Rendered override for RunView's `UserSearchString` (Nunjucks templating already applied). */
    UserSearchString?: string;
    /** ID of the originating `MJ: Search Scope Entities` row (for observability). */
    SearchScopeEntityID?: string;
}

/**
 * One scoped storage account/folder, post-template-rendering.
 */
export interface ScopeStorageConstraint {
    FileStorageAccountID: string;
    /** Rendered folder path (Nunjucks templating already applied). */
    FolderPath?: string;
    /** ID of the originating `MJ: Search Scope Storage Accounts` row (for observability). */
    SearchScopeStorageAccountID?: string;
}

/**
 * One scoped semantic graph row (`MJ: Search Scope Graphs`, D8 / U4).
 */
export interface ScopeGraphConstraint {
    /** `MJ: Graphs.ID` (empty string when synthesized from legacy `ScopeConfig.graphNames` fallback). */
    GraphID: string;
    /** Optional resolved graph name (used for display and graph-name resolution). */
    GraphName?: string;
    /** Relative retrieval priority across graphs in the same scope; lower values are queried first. */
    Priority: number;
    /** Optional per-graph result cap within the SearchScope retrieval lane. */
    MaxResults?: number;
    /** ID of the originating `MJ: Search Scope Graphs` row (for observability). */
    SearchScopeGraphID?: string;
    /** True when synthesized from legacy `ScopeConfig.graphNames` fallback rather than a governed row. */
    IsLegacyFallback?: boolean;
}

/**
 * Identifies an originating search scope (`MJ: Search Scopes`) that contributed a
 * {@link SearchResultItem}.
 */
export interface SearchResultScopeAttribution {
    /** ID of the originating `MJ: Search Scopes` record. */
    ScopeID: string;
    /** Display name of the originating `MJ: Search Scopes` record, when resolved. */
    ScopeName?: string;
}

/**
 * A single search result with provenance and scoring information.
 */
export interface SearchResultItem {
    /** Primary key of the source record (same as RecordID) */
    ID: string;
    /** The entity this result came from */
    EntityName: string;
    /** Human-readable display name for the entity (e.g., "People" instead of "MJ_BizApps_Common: People") */
    EntityDisplayName?: string;
    /** The source record ID */
    RecordID: string;
    /** How the content was sourced: 'vector', 'fulltext', 'entity', or 'fused' */
    SourceType: string;
    /** Display title for the result */
    Title: string;
    /** Text snippet showing the relevant content */
    Snippet: string;
    /**
     * Ranking score, 0-1: the RRF score divided by its maximum (1.0 = every lane that returned
     * results ranked it first), or a reranker's relevance when one ran. Results are ordered by it.
     * It is rank-based, not a calibrated relevance or confidence; each lane's raw score is in
     * `ScoreBreakdown`.
     */
    Score: number;
    /** Per-source score breakdown */
    ScoreBreakdown: SearchScoreBreakdown;
    /** Tags associated with this result */
    Tags: string[];
    /** Font Awesome icon class for the entity */
    EntityIcon?: string;
    /** Resolved display name for the record */
    RecordName?: string;
    /** When this result was matched */
    MatchedAt: Date;
    /** Raw vector metadata as JSON string (contains all entity fields stored in vector DB) */
    RawMetadata?: string;
    /**
     * Passage-level spans from a re-ranker that supports Context Focus (Cohere Rerank 5):
     * `[Start, End)` in Unicode code points of the text the re-ranker scored, with the span's text.
     */
    RelevantSpans?: Array<{
        Start: number;
        End: number;
        Score: number;
        Text: string;
    }>;
    /** Discriminator for UI rendering: entity-record, storage-file, or content-item */
    ResultType: SearchResultType;
    /** ID of the SearchProvider metadata record that produced this result */
    ProviderId?: string;
    /**
     * Set by the engine when it promoted a `MJ: Content Items` hit to the record the content was derived
     * from: the content item's `RecordID`. `EntityName` / `RecordID` then name the origin record, which the
     * provider in `ProviderId` never read — so none of that provider's guarantees carry over: the permission
     * pass verifies the origin row (`PK IN (...)`), and the origin entity's lane `ExtraFilter` is re-checked.
     * `ProviderId`, `ProviderLabel` and `ProviderIcon` still attribute the hit to the provider that found it.
     */
    PromotedFromContentItemID?: string;
    /** Display label from the SearchProvider metadata (e.g., "Database", "Semantic Search") */
    ProviderLabel?: string;
    /** Font Awesome icon class from the SearchProvider metadata (e.g., "fa-solid fa-brain") */
    ProviderIcon?: string;
    /**
     * Ranked-list key WITHIN a provider's results. Fusion ranks each distinct key as its own RRF
     * list, so results whose scores are not comparable are merged by rank, never by score. The
     * vector provider sets it to the embedding model: cosine scales differ by model (gte-small
     * scores weak matches ~0.9, Gemini strong ones ~0.85), so one model's numbers say nothing
     * about another's.
     *
     * Contract: a provider tags ALL of its results or NONE. Fully untagged = one ranked list.
     * If a list is only partly tagged, the untagged remainder becomes its own lane rather than
     * being merged into a tagged lane by raw score, which would compare scales again.
     */
    FusionLane?: string;
    /**
     * Primary/winning originating `MJ: Search Scopes` record ID when this result came from a
     * scoped search. Undefined for unscoped searches.
     */
    OriginatingScopeID?: string;
    /**
     * Display name of the primary/winning originating `MJ: Search Scopes` record, when available.
     * Undefined for unscoped searches.
     */
    OriginatingScopeName?: string;
    /**
     * Deduplicated list of all originating scopes that surfaced this item across RRF fusion
     * and deduplication (ordered with the primary/winning scope first, followed by additional
     * contributing scopes). Undefined for unscoped searches.
     */
    OriginatingScopes?: SearchResultScopeAttribution[];
}

/**
 * Discriminated union emitted by `SearchEngine.streamSearch()` as each
 * pipeline stage produces output. Consumers should treat unknown phases
 * as no-ops to remain forward-compatible with future stages (e.g. a
 * 'permission-filtered' phase added later).
 */
export type SearchStreamEvent =
    | {
        /**
         * Progress: one provider has returned. Carries no record content — the provider's hits have not been
         * through the permission pass yet. Results arrive in `fused` and `final`.
         */
        phase: 'provider';
        /** Friendly provider name that just returned (Vector / FullText / Entity / Storage / external). */
        providerName: string;
        /**
         * @deprecated Always empty: a provider's hits arrive before the permission pass, so the stream never
         * carries them. Use {@link resultCount} for progress and the `final` event for results.
         */
        results: SearchResultItem[];
        /**
         * How many hits this provider returned, capped at the caller's `MaxResults`. Counted before fusion, the
         * permission pass and any audience pass, like `SearchResult.SourceCounts` — so don't show it to a room.
         */
        resultCount: number; // case-violation-ok-legacy-back-compat: matches the camelCase fields of the shipped SearchStreamEvent union
        /** Provider wall-clock duration in ms. */
        durationMs: number;
    }
    | {
        phase: 'fused';
        /** RRF-fused list across providers (and across scopes when applicable). */
        results: SearchResultItem[];
    }
    | {
        phase: 'reranked';
        /** Reranker-permuted list. Same items as 'fused', new order. */
        results: SearchResultItem[];
        /** Reranker class name (Cohere / Voyage / BGE / Noop / etc.) */
        rerankerName: string;
    }
    | {
        phase: 'final';
        /** Post-deduplication, post-permission, post-enrich result set — what Search() would have returned. */
        results: SearchResultItem[];
        /** Same shape as the synchronous SearchResult.SourceCounts. */
        sourceCounts: { Vector: number; FullText: number; Entity: number; Storage: number; Tag?: number; Graph?: number };
        /** Total wall-clock duration of the stream. */
        elapsedMs: number;
    }
    | {
        phase: 'error';
        /** Provider that failed, if scoped to one. */
        providerName?: string;
        /** Human-readable error message (do NOT include stack traces). */
        error: string;
    };

/**
 * Aggregate result from the search engine.
 */
export interface SearchResult {
    /** Whether the search completed successfully */
    Success: boolean;
    /** The ranked search results */
    Results: SearchResultItem[];
    /** Total number of results returned */
    TotalCount: number;
    /** Total search execution time in milliseconds */
    ElapsedMs: number;
    /**
     * Count of results contributed by each source before fusion — and before the permission safety net and
     * any audience pass, so it reflects the caller's unfiltered reach (see `SearchParams.Audience`).
     */
    SourceCounts: {
        Vector: number;
        FullText: number;
        Entity: number;
        Storage: number;
        Tag?: number;
        Graph?: number;
    };
    /** Metadata for all active search providers (for UI filter facets and labels) */
    Providers: SearchProviderInfo[];
    /** Non-fatal diagnostic/cap notices from this search (e.g. per-graph MaxResults caps or fail-closed scope-graph load diagnostics; Findings 406 & 407). */
    Notices?: string[];
    /** Error message if Success is false */
    ErrorMessage?: string;
}

/**
 * Metadata about an active search provider, sent to the client for UI rendering.
 */
export interface SearchProviderInfo {
    /** SearchProvider record ID */
    ID: string;
    /** Provider name from metadata */
    Name: string;
    /** UI display label (falls back to Name if null) */
    DisplayName: string;
    /** Font Awesome icon class */
    Icon: string;
    /** The SourceType key this provider uses */
    SourceType: string;
    /** Priority (lower = higher) */
    Priority: number;
}

/**
 * A scored candidate used for RRF fusion input/output.
 * Re-exported from @memberjunction/core for convenience.
 */
export type { ScoredCandidate } from '@memberjunction/core';
