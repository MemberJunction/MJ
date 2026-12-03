/**
 * @fileoverview The shape of a scope decision — what a search WOULD be able to reach, and why.
 *
 * Everything the dimensional-scope work added is a decision made from inputs that are gone by
 * the time anyone asks about them. A grant applied because a time window happened to be open;
 * a dimension was discarded because it was caller-authored on a ServerDerived key; a lane was
 * skipped because its filter lost a clause. Each of those is invisible afterwards — the result
 * set looks the same whether it was correctly bounded or accidentally widened, so neither an
 * administrator configuring a scope nor an auditor reconstructing an incident can tell.
 *
 * `ScopeExplanation` is that decision, captured. It is used in two places deliberately:
 *
 *   1. **Before** a search — `SearchEngine.ExplainScope()` runs the entire resolution chain
 *      (entitlement → dimensions → lane filters) and returns this WITHOUT querying anything.
 *      "As this user, on this date, with this skill active: what could this reach?"
 *   2. **After** a search — the same object is serialized into
 *      `SearchExecutionLog.ScopeDecisionJSON`.
 *
 * One shape for both is the point. The preview an administrator approves is structurally the
 * record the audit log keeps, so a claim made at configuration time is checkable against what
 * actually ran, rather than being two representations that can quietly disagree.
 *
 * @module @memberjunction/search-engine
 */

import type { UserInfo } from '@memberjunction/core';
import type { DimensionExplanation, SearchContext } from './search.types';
import type { SearchScopePermissionLevel, SearchScopePermissionSource } from '../permissions/SearchScopePermissionResolver';

/** Which kind of retrieval lane a {@link LaneExplanation} describes. */
export type LaneKind = 'ExternalIndex' | 'Entity' | 'StorageAccount' | 'Graph';

/**
 * A semantic graph trained by a content source that populates one of this scope's vector indexes
 * (U4 / F10). Advisory: the graph is NOT searched unless explicitly bound via `MJ: Search Scope Graphs`
 * (or legacy `ScopeConfig.graphNames` fallback). Filtered to graphs the caller is allowed to read.
 */
export interface IndexBackedGraphExplanation {
    VectorIndexID: string;
    VectorIndexName: string | null;
    ContentSourceID: string;
    ContentSourceName: string;
    GraphID: string;
    GraphName: string;
    AlreadyBoundInScope: boolean;
}

/**
 * What happened to one retrieval lane.
 *
 * `Skipped` is the interesting state and the reason this type exists. A lane is skipped when
 * its restriction could not be applied safely — an unparseable filter, a template that lost a
 * clause, a required metadata key the rendered filter never mentions, a FolderPath that would
 * widen. Only a dry run (`ExplainScope`) reports a lane as skipped: a real search refuses on the
 * first such lane rather than search the others, so a scope with any skipped lane is
 * `Reachable: false`. The dry run reports every broken lane in one pass, so a scope can be fixed in
 * one sitting.
 */
export interface LaneExplanation {
    Kind: LaneKind;
    /** Index name, entity name, or storage account ID — whatever identifies the lane to a human. */
    Target: string;
    /** The row ID of the lane's child record, for pinpointing which configuration to fix. */
    LaneID: string;
    Status: 'Active' | 'Skipped';
    /** The filter as rendered for this search, or null when the lane carries no filter. */
    RenderedFilter: string | null;
    /** Metadata keys this lane's `RequiredMetadataKeys` contract demands, if any. */
    RequiredMetadataKeys?: string[];
    /** Why the lane was skipped. Absent when `Status` is `Active`. */
    Reason?: string;
}

/**
 * Where an {@link EntitlementExplanation} came from: a path of the scope-permission resolver, or
 * `'ScopeUnresolvable'` — the scope is inactive, expired or missing, so a search naming it is refused before
 * any entitlement is judged. The resolver itself never returns `'ScopeUnresolvable'`.
 */
export type EntitlementSource = SearchScopePermissionSource | 'ScopeUnresolvable';

/** The entitlement half of the decision: was this principal allowed to reach the scope at all. */
export interface EntitlementExplanation {
    Allowed: boolean;
    Level: SearchScopePermissionLevel;
    /** Which resolution path produced the answer (direct grant, role, agent fallback, skill…), or `'ScopeUnresolvable'`. */
    Source: EntitlementSource;
    Reason: string;
    /** The principals in play, so a log row is self-describing without joining three tables. */
    Principals: {
        UserID: string | null;
        AgentID: string | null;
        SkillID: string | null;
        /** Tenant the search ran for (`SearchContext.PrimaryScopeRecordID`), null if untenanted. */
        PrimaryScopeRecordID: string | null;
    };
}

/**
 * The complete decision for one scope: whether it was reachable, how each dimension of its
 * bound was decided, and what each lane ended up doing.
 */
export interface ScopeExplanation {
    ScopeID: string;
    ScopeName: string;
    /**
     * The entitlement decision, or `null` when this layer did not evaluate one.
     *
     * `null` is a real and common state, not a placeholder: `SearchEngine` does not gate scopes
     * on `SearchScopePermission` itself — the caller that selects which scopes to search does
     * (the agent RAG layer, an application action). So an explanation captured *during* a search
     * legitimately has no entitlement to report, while one produced by `ExplainScope()` always
     * does, because the dry run resolves it on purpose.
     *
     * It is nullable rather than defaulted because the two plausible defaults are both wrong:
     * a fabricated "allowed" makes an unevaluated search look authorized in an audit log, and a
     * fabricated "denied" makes a perfectly normal search look blocked. Neither is worth the
     * convenience of a non-null field.
     */
    Entitlement: EntitlementExplanation | null;
    /** Every declared dimension with its resolved value and provenance. Empty for an undeclared scope. */
    Dimensions: DimensionExplanation[];
    Lanes: LaneExplanation[];
    /** Free-text notes from resolution (discards, applied defaults, expansion-query detail). */
    Diagnostics: string[];
    /**
     * True when this scope would actually contribute results: entitlement did not deny it AND
     * at least one lane is active AND (for a non-global scope) an enabled provider row names a
     * configured, available provider that reads a lane kind the scope configures
     * (`BaseSearchProvider.ConsumesLaneKinds`) AND no lane is skipped — a skipped lane is a problem a
     * real search refuses on. A non-global scope with no enabled provider row, or no lane, reaches
     * nothing. When `Entitlement` is null, this reflects the configuration alone.
     *
     * Entitled-but-zero-active-lanes is the case worth surfacing on its own. It looks like a
     * permissions problem to whoever reports it ("I have access but get nothing"), while the
     * actual cause is every lane failing its filter guard — a configuration bug that an
     * entitlement check alone will never reveal.
     */
    Reachable: boolean;
    /**
     * True when this is a **global** scope that configures no lanes at all — UNSCOPED: a global
     * scope runs every provider with no filter.
     *
     * Always false for a non-global scope. A non-global scope with no lanes is the opposite of
     * unbounded: every provider receives an empty lane list, which means "nothing for you", so it
     * reaches nothing (`Reachable: false`). Before that rule, a lane-less non-global scope was
     * read as unscoped too, which is why this flag exists.
     */
    Unbounded: boolean;
    /** The effective context after resolution — what the lane templates were rendered against. */
    ResolvedContext?: SearchContext;
    /**
     * Semantic graphs fed by content sources behind this scope's vector indexes (U4 / F10),
     * filtered to graphs the caller may read. Advisory only — graphs are searched only when
     * bound via `MJ: Search Scope Graphs` (D8).
     */
    IndexBackedGraphs?: IndexBackedGraphExplanation[];
}

/** Input to {@link ScopeExplanation}-producing dry runs. */
export interface ExplainScopeInput {
    /** Scopes to explain. */
    ScopeIDs: string[];
    /**
     * The context a real caller would pass. Explaining with the SAME untrusted input a caller
     * would send is the point — a preview that only accepts already-sanitized values cannot
     * show you the discard, which is usually the thing you wanted to see.
     */
    SearchContext?: SearchContext;
    /** Agent principal, if the search would run on an agent's behalf. */
    AIAgentID?: string | null;
    /** Skill principal, if a skill would be active. */
    AISkillID?: string | null;
    /** Optional additional audience readers (e.g. a shared conversation's participants) used to intersect graph visibility in dry-run explanations (Finding 411). */
    AudienceReaders?: readonly UserInfo[];
}

/**
 * Render an explanation as human-readable lines.
 *
 * Kept as a pure function next to the type rather than inside the engine so a CLI, an
 * Explorer panel, or a test can format one without constructing a `SearchEngine`.
 */
export function SummarizeExplanation(explanation: ScopeExplanation): string[] {
    const lines: string[] = [`Scope: ${explanation.ScopeName} (${explanation.ScopeID})`];
    const ent = explanation.Entitlement;
    if (ent?.Source === 'ScopeUnresolvable') {
        // Its rows were never loaded, so there are no dimensions or lanes to describe — only the refusal.
        lines.push('  Reachable: NO — REFUSED: the scope is inactive, expired, or does not exist', `  Why: ${ent.Reason}`);
        lines.push('  (no dimensions or lanes were loaded: a search naming this scope is refused, never widened)');
    } else {
        lines.push(`  Reachable: ${explanation.Reachable ? 'YES' : 'NO'} — ${describeEntitlement(ent)}`);
        if (ent) lines.push(`  Why: ${ent.Reason}`);
        lines.push(...summarizeDimensions(explanation.Dimensions), ...summarizeLanes(explanation));
        if (explanation.IndexBackedGraphs && explanation.IndexBackedGraphs.length > 0) {
            lines.push('  Index-backed graphs (from content sources feeding scope vector indexes):');
            for (const g of explanation.IndexBackedGraphs) {
                const status = g.AlreadyBoundInScope ? 'bound' : 'not bound in scope';
                lines.push(`    - ${g.GraphName} (${g.GraphID}) via source "${g.ContentSourceName}" -> index "${g.VectorIndexName ?? g.VectorIndexID}" [${status}]`);
            }
        }
    }
    for (const d of explanation.Diagnostics) lines.push(`  note: ${d}`);
    return lines;
}

/** The entitlement half of the `Reachable` line. */
function describeEntitlement(ent: EntitlementExplanation | null): string {
    return ent
        ? `entitlement ${ent.Allowed ? 'granted' : 'DENIED'} at ${ent.Level} via ${ent.Source}`
        : 'entitlement not evaluated at this layer';
}

/** The `Dimensions:` block of {@link SummarizeExplanation}. */
function summarizeDimensions(dimensions: DimensionExplanation[]): string[] {
    if (!dimensions.length) {
        return ['  Dimensions: none declared (legacy scope — the caller context passes through unchecked)'];
    }
    return ['  Dimensions:', ...dimensions.map(d => {
        const bound = d.Restricts ? ' [BOUND]' : '';
        const note = d.Note ? ` — ${d.Note}` : '';
        return `    ${d.Name}${bound} = ${JSON.stringify(d.Value)} (${d.Provenance})${note}`;
    })];
}

/** The `Lanes:` block of {@link SummarizeExplanation}. */
function summarizeLanes(explanation: ScopeExplanation): string[] {
    const lines = ['  Lanes:'];
    if (!explanation.Lanes.length) {
        lines.push(explanation.Unbounded
            ? '    (NONE CONFIGURED — this global scope is UNSCOPED: providers apply no filter)'
            : '    (NONE CONFIGURED — this scope reaches nothing)');
    }
    for (const lane of explanation.Lanes) {
        lines.push(`    [${lane.Status}] ${lane.Kind}: ${lane.Target}`);
        if (lane.RequiredMetadataKeys?.length) lines.push(`        requires: ${lane.RequiredMetadataKeys.join(', ')}`);
        if (lane.RenderedFilter) lines.push(`        filter: ${lane.RenderedFilter.substring(0, 200)}`);
        if (lane.Reason) lines.push(`        SKIPPED: ${lane.Reason}`);
    }
    return lines;
}
