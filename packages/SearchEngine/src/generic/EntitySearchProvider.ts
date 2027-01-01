/**
 * @fileoverview Entity search provider using RunView with UserSearchString.
 *
 * Searches entities where AllowUserSearchAPI=true using the database-native
 * LIKE-based search infrastructure. Returns scored candidates suitable for
 * RRF fusion with vector and full-text results.
 *
 * @module @memberjunction/search-engine
 */

import { CompositeKey, IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { RegisterClass, UnwrapPhraseQuotes } from '@memberjunction/global';
import { BaseSearchProvider } from './ISearchProvider';
import type { LaneKind } from './ScopeExplanation';
import { SearchSource, SearchFilters, SearchResultItem, SearchResultType, ScopeConstraints, ScopeEntityConstraint } from './search.types';
import { EnvIntOverride } from './env-config';

/**
 * Why one entity's slice of a fan-out came back empty.
 *
 * `'timeout'` — the per-entity wait elapsed. The query is very likely STILL RUNNING in the
 * database; we stopped waiting, we did not stop the work.
 * `'error'`   — the RunView reported a failure, or threw.
 */
export type EntitySearchIncompleteReason = 'timeout' | 'error';

/** One entity's outcome within a single {@link EntitySearchProvider.Search} fan-out. */
export type EntitySearchOutcome = {
    EntityName: string;
    Items: SearchResultItem[];
    /** `null` when the entity answered — an empty `Items` then genuinely means "no matches". */
    Incomplete: EntitySearchIncompleteReason | null;
};

/**
 * Summary of a fan-out that could not read everything it was asked to read — the payload of
 * {@link EntitySearchProvider.OnIncompleteResults}.
 */
export type EntitySearchIncompleteReport = {
    /** The query text actually issued (post query-transform). */
    Query: string;
    /** How many entities were in scope for this fan-out. */
    EntitiesRequested: number;
    /** Entity names whose per-entity wait elapsed. */
    TimedOutEntities: string[];
    /** Entity names whose query reported a failure or threw. */
    FailedEntities: string[];
};

/**
 * Provides entity-level LIKE-based search using RunView + UserSearchString.
 * Searches all entities where AllowUserSearchAPI=true, returning results
 * with rank-based scores.
 */
@RegisterClass(BaseSearchProvider, 'EntitySearchProvider')
export class EntitySearchProvider extends BaseSearchProvider {
    public readonly SourceType: SearchSource = 'entity';

    /** Reads the scope's entity lanes, each with its own ExtraFilter and UserSearchString (see `BaseSearchProvider.ConsumesLaneKinds`). */
    public override readonly ConsumesLaneKinds: readonly LaneKind[] = ['Entity'];

    /** Every hit is a row of the entity it names, read through `RunView` as the user (see the base class). */
    public override readonly ResultsAreRowsOfLabelledEntity: boolean = true;

    /** Each lane's rendered `ExtraFilter` is applied in the `RunView` that reads its entity (see the base class). */
    public override readonly AppliesLaneExtraFilter: boolean = true;

    /**
     * Minimum trimmed term length we accept. A single-character substring against a
     * `LIKE '%term%'` pattern across every searchable entity is essentially a
     * full-database scan with negligible relevance, so we early-return for those. Set to 2
     * (was 3) so legitimate short queries — product codes, initials, "US", "AI" — are not
     * silently dropped (bug C3: users couldn't find records that exist).
     */
    private static readonly MIN_TERM_LENGTH = 2;

    /** Candidate multiplier for multi-word token queries so in-memory AND filtering has headroom. */
    private static readonly MULTI_TOKEN_OVERFETCH_MULTIPLIER = 3; // 3x per-entity depth when narrowing single-token candidates to all-token matches

    /** Hard ceiling on per-entity candidate rows fetched for a multi-word token query. */
    private static readonly MULTI_TOKEN_MAX_CANDIDATES = 50; // Caps per-entity single-token candidate fetch to bound memory/latency during fan-out

    /** Maximum snippet length emitted for entity search results. */
    private static readonly MAX_SNIPPET_LENGTH = 200; // Matches VectorSearchProvider snippet truncation length for consistent UI cards

    /** Base score for an exact normalized match on a title/name field. */
    private static readonly EXACT_TITLE_SCORE = 0.98; // Places exact title matches at >= 0.95 so fusion promotes them to #1

    /** Small tie-break bonus per additional matched field on an exact title match. */
    private static readonly EXTRA_FIELD_BONUS_EXACT = 0.01; // Rewards corroborating fields on exact matches up to 1.00

    /** Base score when a title/name field starts with the query text. */
    private static readonly TITLE_PREFIX_BASE_SCORE = 0.84; // Ranks title prefixes strictly below exact matches and above substring phrases

    /** Bonus when a title prefix ends on a word boundary (e.g. "Henri Dubois" for "henri"). */
    private static readonly TITLE_PREFIX_BOUNDARY_BONUS = 0.03; // Prefers whole-word prefixes over mid-word prefixes

    /** Upper cap for title prefix matches so they never cross the 0.95 exact-match threshold. */
    private static readonly TITLE_PREFIX_MAX_SCORE = 0.93; // Maintains clean separation below EXACT_LEXICAL_MATCH_THRESHOLD (0.95)

    /** Base score when a title/name field contains the contiguous query phrase. */
    private static readonly TITLE_PHRASE_BASE_SCORE = 0.76; // Ranks title phrase matches below title prefixes and above scattered tokens

    /** Bonus when a title phrase aligns on word boundaries. */
    private static readonly TITLE_PHRASE_BOUNDARY_BONUS = 0.02; // Prefers whole-word phrase hits over incidental substrings

    /** Upper cap for title phrase matches. */
    private static readonly TITLE_PHRASE_MAX_SCORE = 0.83; // Keeps phrase matches strictly below the title prefix tier (0.84)

    /** Base score when all query tokens match inside title/name fields (e.g. reversed names). */
    private static readonly TITLE_ALL_TOKENS_BASE_SCORE = 0.68; // Ranks non-contiguous title token matches below contiguous title phrases

    /** Upper cap for title all-token matches. */
    private static readonly TITLE_ALL_TOKENS_MAX_SCORE = 0.75; // Keeps scattered title tokens below the title phrase tier (0.76)

    /** Base score when at least one token matches a title field and remaining tokens match other fields. */
    private static readonly PARTIAL_TITLE_CROSS_FIELD_BASE_SCORE = 0.58; // Ranks cross-field partial-title matches above body-only matches

    /** Upper cap for partial-title cross-field matches. */
    private static readonly PARTIAL_TITLE_CROSS_FIELD_MAX_SCORE = 0.66; // Keeps cross-field matches below title-only all-token matches (0.68)

    /** Base score when the contiguous query phrase matches only non-title/body fields. */
    private static readonly BODY_PHRASE_BASE_SCORE = 0.42; // Ranks body phrase matches clearly below all title match tiers

    /** Upper cap for non-title phrase matches. */
    private static readonly BODY_PHRASE_MAX_SCORE = 0.54; // Keeps body matches below partial-title matches (0.58)

    /** Base score when query tokens are scattered across non-title/body fields. */
    private static readonly BODY_MULTI_TOKEN_BASE_SCORE = 0.28; // Lowest match tier for multi-token matches outside title fields

    /** Upper cap for non-title multi-token matches. */
    private static readonly BODY_MULTI_TOKEN_MAX_SCORE = 0.38; // Keeps scattered body tokens below contiguous body phrases (0.42)

    /** Additive breadth bonus per extra matched field on title tiers (independent of schema column count). */
    private static readonly EXTRA_FIELD_BONUS_TITLE = 0.02; // Eliminates small-schema inflation while rewarding multi-field matches

    /** Additive breadth bonus per extra matched field on body tiers (independent of schema column count). */
    private static readonly EXTRA_FIELD_BONUS_BODY = 0.03; // Rewards corroboration across non-title fields without dividing by column count

    /** Fallback sort order for entity fields whose Sequence metadata is unset. */
    private static readonly DEFAULT_FIELD_SEQUENCE = 9999; // Sorts fields without explicit Sequence after sequenced name fields

    /** Word-boundary delimiter characters used for ReDoS-safe boundary checks. */
    private static readonly WORD_BOUNDARY_CHARS: ReadonlySet<string> = new Set([
        ' ', '\t', '\n', '\r', '-', '_', ',', '.', ':', ';', '(', ')', '/', '\\', '@', '"', '\'',
    ]);

    /** Heuristic title fields used when an entity declares no IsNameField columns. */
    private static readonly HEURISTIC_TITLE_FIELDS: readonly string[] = [
        'Name', 'Title', 'Subject', 'Label', 'DisplayName',
        'SenderName', 'DisplayLabel', 'AddressOrHandle', 'SenderAddress',
    ];

    /** Heuristic snippet/body fields ordered from most concise summary to full body text. */
    private static readonly HEURISTIC_SNIPPET_FIELDS: readonly string[] = [
        'Snippet', 'TriageSummary', 'Description', 'Summary',
        'BodyPlainText', 'Body', 'Content', 'Text', 'Notes',
    ];

    /** Fallback structured context fields used to title link/join records with no name field. */
    private static readonly STRUCTURED_CONTEXT_FIELDS: readonly string[] = [
        'Folder', 'Space', 'Entity', 'Band',
    ];

    /**
     * How many rows to fetch PER ENTITY as the relevance-ranking candidate pool. This is
     * DELIBERATELY decoupled from the global `topK` budget (bug C3): previously the per-entity
     * limit was `topK / entityCount` floored at 3, so with ~150 searchable entities each entity
     * returned only ~3 arbitrary rows and real matches beyond row 3 were never fetched — and
     * enabling MORE entities starved each one further. Now each entity contributes up to this
     * many candidates; the engine still trims the fused, relevance-sorted result set back to
     * `topK`, so the returned count is unchanged — we only widen the candidate pool per entity.
     * Public + static so a deployment can tune it at startup (larger entity counts may lower it
     * to bound the row-materialization cost of the parallel fan-out), or override the default at
     * process start via the `MJ_SEARCH_PER_ENTITY_FETCH_DEPTH` environment variable.
     */
    public static PerEntityFetchDepth = EnvIntOverride('MJ_SEARCH_PER_ENTITY_FETCH_DEPTH', 15);

    /**
     * Per-entity hard timeout, in milliseconds. If one entity's RunView takes longer
     * than this, we drop its results rather than hold the entire fan-out hostage. The
     * query keeps running in SQL Server until completion (we can't cancel mssql
     * Requests here), but the other entities' results still land for the user.
     *
     * Public + static so a deployment can tune it at startup — mirroring
     * {@link PerEntityFetchDepth}. The 3s default keeps interactive/omnibar fan-outs
     * responsive by dropping a pathological entity promptly instead of stalling the
     * whole fan-out; deployments doing large unindexed LIKE scans can raise it, either
     * by overriding the default at process start via the `MJ_SEARCH_PER_ENTITY_TIMEOUT_MS`
     * environment variable or by assigning the static before serving:
     *
     * ```ts
     * import { EntitySearchProvider } from '@memberjunction/search-engine';
     * EntitySearchProvider.PerEntityTimeoutMS = 30_000;
     * ```
     */
    public static PerEntityTimeoutMS = EnvIntOverride('MJ_SEARCH_PER_ENTITY_TIMEOUT_MS', 3000);

    /**
     * Maximum number of per-entity RunViews this provider will have IN FLIGHT at once.
     *
     * Previously the fan-out was a flat `Promise.all` over every scoped entity, and that is
     * the innermost of THREE nested unbounded layers: `SearchEngine` fans out per resolved
     * scope, then per provider within each scope, then this fans out per entity. With ~150
     * entities carrying `AllowUserSearchAPI` and a couple of scopes, one keystroke in the
     * omnibar could put several hundred `LIKE '%term%'` scans on the connection pool
     * simultaneously.
     *
     * {@link PerEntityTimeoutMS} does NOT bound that: it bounds how long each query is
     * *waited on*, not how many run. The abandoned query keeps executing in the database
     * (mssql `Request`s are not cancelled here), so under overload the timeouts fire, every
     * entity resolves to an empty list, and the user sees *silently missing results* while
     * the server is still working through the pile.
     *
     * Public + static so a deployment can tune it at startup, or override the default at
     * process start via `MJ_SEARCH_MAX_CONCURRENT_ENTITIES`. The default of 8 is deliberately
     * conservative: the fused result set is capped at `topK` regardless, so a lower ceiling
     * costs latency on pathological fan-outs and buys back the pool.
     *
     * ```ts
     * import { EntitySearchProvider } from '@memberjunction/search-engine';
     * EntitySearchProvider.MaxConcurrentEntitySearches = 16;
     * ```
     */
    public static MaxConcurrentEntitySearches = EnvIntOverride('MJ_SEARCH_MAX_CONCURRENT_ENTITIES', 8);

    /**
     * Optional deployment hook, invoked once per {@link Search} call that could not read every
     * entity it was asked to read.
     *
     * Exists because a per-entity timeout or query failure resolves to an EMPTY LIST, which is
     * indistinguishable downstream from "this entity genuinely has no matches". Fusion then
     * publishes a confident, complete-looking result set that is quietly missing whole
     * entities. The provider cannot widen its own return type — `BaseSearchProvider.Search`
     * fixes it at `SearchResultItem[]` — so the partial-ness is surfaced here instead, as a
     * report the host can turn into a "showing partial results" signal.
     *
     * The report is a fresh object per call and is never retained, so installing this hook
     * introduces no shared mutable state between concurrent searches.
     *
     * Not invoked when every entity answered.
     */
    public static OnIncompleteResults?: (report: EntitySearchIncompleteReport) => void;

    /**
     * Execute an entity search across all entities with AllowUserSearchAPI=true.
     *
     * @param query - The search query text
     * @param topK - Maximum number of results per entity
     * @param filters - Optional filters (EntityNames to restrict search scope)
     * @param contextUser - The user performing the search
     * @returns Scored result items from entity search
     */
    public async Search(
        query: string,
        topK: number,
        filters: SearchFilters | undefined,
        contextUser: UserInfo,
        scopeConstraints?: ScopeConstraints
    ): Promise<SearchResultItem[]> {
        // Measured without wrapping phrase quotes: the database searches `"a"` as `a`.
        const trimmed = UnwrapPhraseQuotes((query ?? '').trim());
        if (trimmed.length < EntitySearchProvider.MIN_TERM_LENGTH) return [];
        try {
            // Honor per-provider query transform (e.g., FTS keyword extraction, AI rewrite)
            const rawQuery = scopeConstraints?.QueryTransforms?.[this.SourceType] ?? query;
            // Strip SQL LIKE wildcards (`%`, `_`, `[`, `]`) before passing through to
            // RunView's UserSearchString. The downstream `GenericDatabaseProvider`
            // builds `LIKE '%${input}%'` clauses with only single-quote escaping —
            // unstripped `%` would silently match every row, and `[abc]` would
            // become a LIKE character-class. We treat these characters as
            // not-meaningful for entity LIKE search rather than offering a
            // user-facing "match wildcard" feature.
            const effectiveQuery = this.sanitizeUserSearchString(rawQuery);
            if (!effectiveQuery) {
                // Query was entirely wildcard chars — nothing meaningful to match
                LogStatus('EntitySearchProvider: Query reduced to empty after wildcard strip — returning no results');
                return [];
            }

            // Multi-provider migration (v5.31+): use `this.Provider` instead of
            // `new Metadata()` so the search honors a non-default IMetadataProvider
            // when the calling component supplies one. Falls back to the global
            // default when unset.
            const md = this.Provider;
            // Build the scoped subset: if scopeConstraints.Entities is provided, use those
            // verbatim (they already went through the scope's Nunjucks-rendered ExtraFilter +
            // UserSearchString pipeline). Otherwise fall back to legacy AllowUserSearchAPI
            // behavior with optional filters.EntityNames restriction.
            const scoped = this.buildScopedEntityList(md, scopeConstraints, filters);

            if (scoped.length === 0) {
                LogStatus('EntitySearchProvider: No searchable entities (scope or metadata match empty)');
                return [];
            }

            // Debug: log scoped entities and their search fields
            LogStatus(`EntitySearchProvider: Searching ${scoped.length} entities${scopeConstraints ? ' (scoped)' : ''}`);
            for (const e of scoped.slice(0, 3)) {
                const entity = md.EntityByName(e.EntityName);
                if (entity) {
                    const searchFields = entity.Fields.filter(f => f.IncludeInUserSearchAPI);
                    LogStatus(`  Entity "${e.EntityName}": ${searchFields.length} searchable fields [${searchFields.slice(0, 5).map(f => f.Name).join(', ')}${searchFields.length > 5 ? '...' : ''}]`);
                }
            }

            // Per-entity candidate depth — decoupled from the global topK budget so widening the
            // entity fan-out never starves any single entity (bug C3). Each entity contributes up to
            // PerEntityFetchDepth candidates (but never more than topK, since the final result set is
            // capped at topK anyway); the fused set is relevance-sorted and sliced to topK below.
            const perEntityLimit = Math.min(
                topK,
                Math.max(EntitySearchProvider.PerEntityFetchDepth, Math.ceil(topK / Math.max(1, scoped.length)))
            );

            // Search the entities through a BOUNDED pool, threading per-entity ExtraFilter +
            // UserSearchString override; each call is additionally gated by a hard
            // PerEntityTimeoutMS timeout so a slow entity cannot hold up the whole fan-out —
            // partial results from the other entities still land.
            //
            // The bound is the point: this fan-out is one of THREE nested unbounded layers
            // (SearchEngine fans out per scope, then per provider, then this fans out per
            // entity), so a `Promise.all` over every searchable entity multiplies out to
            // hundreds of simultaneous LIKE scans from a single keystroke. The individual
            // timeouts do not bound the load — they bound how long each query is WAITED on,
            // while the query itself keeps running in the database (see searchOneEntity).
            const outcomes = await EntitySearchProvider.mapWithConcurrency(
                scoped,
                EntitySearchProvider.MaxConcurrentEntitySearches,
                item => this.searchOneEntity(
                    item.EntityName,
                    item.UserSearchString ?? effectiveQuery,
                    perEntityLimit,
                    contextUser,
                    item.ExtraFilter
                )
            );

            this.reportIncompleteEntities(outcomes, effectiveQuery);

            // Re-score against the original query for field-match relevance (not the transform)
            // to keep snippets/field-match semantics consistent with what the user typed.
            const allResults = outcomes.flatMap(o => o.Items);

            // Sort by score descending and limit to topK
            allResults.sort((a, b) => b.Score - a.Score);
            return allResults.slice(0, topK);
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`EntitySearchProvider: Search failed: ${msg}`);
            return [];
        }
    }

    /**
     * Resolve the entity list to actually search.
     *
     * - If `scopeConstraints.Entities` is defined, use it verbatim (each entry carries its own
     *   rendered ExtraFilter + UserSearchString) — this is the "scoped" path. An EMPTY list means
     *   the scope gives this provider no entity, so nothing is searched — never every entity.
     * - Only when it is `undefined` (an unscoped search) fall back to the legacy path
     *   (`AllowUserSearchAPI=true` with optional `filters.EntityNames`), wrapping each in a trivial constraint.
     */
    private buildScopedEntityList(
        md: IMetadataProvider,
        scopeConstraints: ScopeConstraints | undefined,
        filters: SearchFilters | undefined
    ): ScopeEntityConstraint[] {
        if (scopeConstraints?.Entities) {
            // Honor the scope's explicit entity list verbatim — including an empty one.
            return scopeConstraints.Entities;
        }

        const unscoped = this.getSearchableEntities(md, filters);
        return unscoped.map(e => {
            const info = md.EntityByName(e.Name);
            return {
                EntityID: info?.ID ?? '',
                EntityName: e.Name,
            } as ScopeEntityConstraint;
        });
    }

    /**
     * Get the list of entities eligible for search, optionally filtered by name.
     *
     * `AllowUserSearchAPI` alone is not enough. An entity can carry that flag while declaring
     * no `IncludeInUserSearchAPI` field at all — CodeGen defaults the entity flag to true, but
     * the field flags are only set when smart-field analysis runs, so any entity created
     * without it starts search-enabled with nothing to search. For those, `UserSearchString`
     * is a documented no-op (MJ#4581/#4582): the provider ignores the term and returns the
     * UNFILTERED table. The scorer then discards every row, because none of them matched
     * anything — so the round-trip can only ever produce load, never a result.
     *
     * `HasSearchFields` is the same predicate the data provider uses to tell "this entity has
     * no search surface" from "every candidate field dropped out at runtime" (FLS-denied, or
     * not a text-search target). The latter still gets queried: it returns `(1=0)` cheaply and
     * is a real, if empty, answer. Only the no-surface case is skipped here.
     *
     * A full-text-search entity with no per-field flags is deliberately NOT exempted here, even
     * though `createViewUserSearchSQL` would happily take its FTS branch. This provider could not
     * use the rows: `convertResults` scores by counting which `IncludeInUserSearchAPI` fields
     * contain the query, so with none declared `matchedFields` is 0 and every row is dropped.
     * Exempting them buys a per-keystroke round-trip whose results are discarded. Full-text
     * entities are served by `FullTextSearchProvider`, which calls the provider's `FullTextSearch`
     * directly and emits `SourceType: 'fulltext'` — that is where their coverage comes from.
     *
     * Note this is a screen, not a substitute for the metadata being right — `AllowUserSearchAPI`
     * should be off on such an entity (see `metadata/entities/.entity-search-exclusions.json`).
     * It is the backstop that keeps a newly-added entity from silently costing every keystroke
     * a round-trip until someone notices and adds it to that list.
     */
    private getSearchableEntities(
        md: IMetadataProvider,
        filters: SearchFilters | undefined
    ): { Name: string }[] {
        let entities = md.Entities.filter(e => e.AllowUserSearchAPI && e.HasSearchFields);

        if (filters?.EntityNames?.length) {
            const allowedNames = new Set(filters.EntityNames.map(n => n.toLowerCase()));
            entities = entities.filter(e => allowedNames.has(e.Name.toLowerCase()));
        }

        return entities;
    }

    /**
     * Run `worker` over `items` with at most `limit` calls in flight, preserving input order
     * in the returned array.
     *
     * Static and internal-by-convention (not re-exported from the package index) so it can be
     * exercised directly by the tests that pin the ceiling. `next++` needs no lock: the
     * increment is a single synchronous step and JavaScript gives us one of those at a time,
     * so no two runners can claim the same index.
     */
    public static async mapWithConcurrency<TIn, TOut>(
        items: readonly TIn[],
        limit: number,
        worker: (item: TIn, index: number) => Promise<TOut>
    ): Promise<TOut[]> {
        const out: TOut[] = new Array<TOut>(items.length);
        if (items.length === 0) {
            return out;
        }
        // A non-positive or absurd ceiling must not become "no concurrency" or "unbounded":
        // clamp to [1, items.length].
        const effective = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
        let next = 0;
        const runners: Promise<void>[] = [];
        for (let r = 0; r < effective; r++) {
            runners.push((async () => {
                for (;;) {
                    const index = next++;
                    if (index >= items.length) {
                        return;
                    }
                    out[index] = await worker(items[index], index);
                }
            })());
        }
        await Promise.all(runners);
        return out;
    }

    /**
     * Turn the per-entity outcomes into one report for {@link OnIncompleteResults}, plus a
     * single rolled-up log line.
     *
     * Rolled up on purpose: the previous behaviour logged one line per timed-out entity from
     * inside the race, so an overloaded fan-out produced N separate lines and no statement of
     * the thing that actually matters — that THIS SEARCH's answer is incomplete.
     */
    private reportIncompleteEntities(outcomes: readonly EntitySearchOutcome[], query: string): void {
        const timedOut = outcomes.filter(o => o.Incomplete === 'timeout').map(o => o.EntityName);
        const failed = outcomes.filter(o => o.Incomplete === 'error').map(o => o.EntityName);
        if (timedOut.length === 0 && failed.length === 0) {
            return;
        }

        const report: EntitySearchIncompleteReport = {
            Query: query,
            EntitiesRequested: outcomes.length,
            TimedOutEntities: timedOut,
            FailedEntities: failed,
        };

        LogError(
            `EntitySearchProvider: PARTIAL RESULTS — ` +
            `${timedOut.length + failed.length} of ${outcomes.length} entities did not answer ` +
            `(${timedOut.length} timed out after ${EntitySearchProvider.PerEntityTimeoutMS}ms` +
            `${timedOut.length > 0 ? `: ${timedOut.join(', ')}` : ''}` +
            `${failed.length > 0 ? `; ${failed.length} failed: ${failed.join(', ')}` : ''}).`
        );

        const hook = EntitySearchProvider.OnIncompleteResults;
        if (hook) {
            try {
                hook(report);
            } catch (err) {
                // A host's reporting hook must never be able to fail the search it is
                // reporting on.
                LogError(`EntitySearchProvider: OnIncompleteResults hook threw — ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }

    /**
     * Search a single entity using RunView with UserSearchString. Wraps the
     * underlying RunView in a hard PerEntityTimeoutMS timeout so a slow
     * entity cannot hold up the whole fan-out — partial results from the
     * other entities still land.
     *
     * Returns an {@link EntitySearchOutcome} rather than a bare array so the caller can tell
     * "this entity has no matches" from "we never heard back about this entity". Those were
     * the same value — `[]` — and that is how an incomplete result set came to be presented
     * as a complete one.
     *
     * Note: `contextUser` is passed to RunView so row-level security (RLS) is applied
     * automatically — this is the Entity provider's permission push-down per Section 3.6
     * of plans/search-scopes-rag-plus.md.
     */
    private async searchOneEntity(
        entityName: string,
        userSearchString: string,
        maxRows: number,
        contextUser: UserInfo,
        extraFilter?: string
    ): Promise<EntitySearchOutcome> {
        const work = this.searchOneEntityRaw(entityName, userSearchString, maxRows, contextUser, extraFilter);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<EntitySearchOutcome>(resolve => {
            timer = setTimeout(() => {
                resolve({ EntityName: entityName, Items: [], Incomplete: 'timeout' });
            }, EntitySearchProvider.PerEntityTimeoutMS);
        });
        try {
            return await Promise.race([work, timeout]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    private async searchOneEntityRaw(
        entityName: string,
        userSearchString: string,
        maxRows: number,
        contextUser: UserInfo,
        extraFilter?: string
    ): Promise<EntitySearchOutcome> {
        try {
            const phraseQuoted = this.isPhraseQuoted(userSearchString);
            const searchTokens = this.selectSearchTokens(userSearchString, phraseQuoted);

            if (searchTokens.length <= 1) {
                return await this.runSingleTermEntityQuery(
                    entityName,
                    userSearchString,
                    userSearchString,
                    maxRows,
                    contextUser,
                    extraFilter,
                    phraseQuoted
                );
            }

            return await this.runMultiTokenEntityQuery(
                entityName,
                userSearchString,
                searchTokens,
                maxRows,
                contextUser,
                extraFilter
            );
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`EntitySearchProvider: Error searching "${entityName}": ${msg}`);
            return { EntityName: entityName, Items: [], Incomplete: 'error' };
        }
    }

    /** Execute a single RunView search for a single-word or phrase-quoted query. */
    private async runSingleTermEntityQuery(
        entityName: string,
        sqlSearchTerm: string,
        scoringQuery: string,
        maxRows: number,
        contextUser: UserInfo,
        extraFilter: string | undefined,
        phraseQuoted: boolean
    ): Promise<EntitySearchOutcome> {
        const rv = new RunView();
        const result = await rv.RunView<Record<string, unknown>>({
            EntityName: entityName,
            UserSearchString: sqlSearchTerm,
            ExtraFilter: extraFilter && extraFilter.trim() ? extraFilter : undefined,
            MaxRows: maxRows,
            ResultType: 'simple'
        }, contextUser);

        if (!result.Success) {
            LogError(`EntitySearchProvider: Failed to search "${entityName}": ${result.ErrorMessage}`);
            return { EntityName: entityName, Items: [], Incomplete: 'error' };
        }

        return {
            EntityName: entityName,
            Items: this.convertResults(result.Results, entityName, scoringQuery, phraseQuoted),
            Incomplete: null,
        };
    }

    /**
     * Execute an unquoted multi-word search via the most selective token first, then filter
     * candidates in memory so ALL query tokens must match across the record's searchable fields.
     *
     * Going through `RunView.UserSearchString` preserves 100% dialect neutrality (SQL Server &
     * PostgreSQL), Field-Level Security, and Zero-Bypass RLS (e.g. Inbox owner isolation) while
     * matching non-adjacent / reversed token order such as `"Rivera, Alex"` or cross-field matches
     * (`SenderName` + `SenderAddress`). If the primary token saturates its candidate pool with
     * zero all-token matches, retries once with the next most selective token.
     */
    private async runMultiTokenEntityQuery(
        entityName: string,
        originalQuery: string,
        orderedTokens: string[],
        maxRows: number,
        contextUser: UserInfo,
        extraFilter: string | undefined
    ): Promise<EntitySearchOutcome> {
        const candidateLimit = Math.max(
            maxRows,
            Math.min(
                maxRows * EntitySearchProvider.MULTI_TOKEN_OVERFETCH_MULTIPLIER,
                EntitySearchProvider.MULTI_TOKEN_MAX_CANDIDATES
            )
        );

        const primary = await this.runCandidateTokenQuery(
            entityName,
            orderedTokens[0],
            originalQuery,
            candidateLimit,
            contextUser,
            extraFilter
        );
        if (primary.Incomplete !== null || primary.Items.length > 0) {
            return { ...primary, Items: primary.Items.slice(0, maxRows) };
        }

        // Only retry with the second token when the primary token saturated the candidate window.
        if (primary.RawRowCount >= candidateLimit && orderedTokens.length > 1) {
            const fallback = await this.runCandidateTokenQuery(
                entityName,
                orderedTokens[1],
                originalQuery,
                candidateLimit,
                contextUser,
                extraFilter
            );
            return {
                EntityName: entityName,
                Items: fallback.Items.slice(0, maxRows),
                Incomplete: fallback.Incomplete,
            };
        }

        return { EntityName: entityName, Items: [], Incomplete: null };
    }

    /** Run one token query and track raw candidate row count for saturation detection. */
    private async runCandidateTokenQuery(
        entityName: string,
        token: string,
        scoringQuery: string,
        candidateLimit: number,
        contextUser: UserInfo,
        extraFilter: string | undefined
    ): Promise<EntitySearchOutcome & { RawRowCount: number }> {
        const rv = new RunView();
        const result = await rv.RunView<Record<string, unknown>>({
            EntityName: entityName,
            UserSearchString: token,
            ExtraFilter: extraFilter && extraFilter.trim() ? extraFilter : undefined,
            MaxRows: candidateLimit,
            ResultType: 'simple'
        }, contextUser);

        if (!result.Success) {
            LogError(`EntitySearchProvider: Failed to search "${entityName}": ${result.ErrorMessage}`);
            return { EntityName: entityName, Items: [], Incomplete: 'error', RawRowCount: 0 };
        }

        const rawRows = result.Results ?? [];
        return {
            EntityName: entityName,
            Items: this.convertResults(rawRows, entityName, scoringQuery, false),
            Incomplete: null,
            RawRowCount: rawRows.length,
        };
    }

    /** True when the trimmed query is wrapped in matching straight or curly phrase quotes. */
    private isPhraseQuoted(query: string): boolean {
        const trimmed = query.trim();
        return trimmed.length >= 2 && (
            (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
            (trimmed.startsWith('\u201C') && trimmed.endsWith('\u201D'))
        );
    }

    /** Trim outer delimiter punctuation without regex backtracking (CodeQL ReDoS-safe). */
    private trimOuterDelimiters(token: string): string {
        let start = 0;
        let end = token.length;
        while (start < end && EntitySearchProvider.OUTER_DELIMITERS.has(token[start])) {
            start++;
        }
        while (end > start && EntitySearchProvider.OUTER_DELIMITERS.has(token[end - 1])) {
            end--;
        }
        return token.slice(start, end);
    }

    /** Outer delimiter characters stripped from multi-word search tokens. */
    private static readonly OUTER_DELIMITERS: ReadonlySet<string> = new Set([',', ';', ':', '(', ')']);

    /** Split an unquoted query into clean tokens, trimming outer delimiter punctuation. */
    private tokenizeQuery(query: string): string[] {
        const rawTokens = query
            .trim()
            .split(/\s+/)
            .map(t => this.trimOuterDelimiters(t))
            .filter(t => t.length >= EntitySearchProvider.MIN_TERM_LENGTH);
        const unique: string[] = [];
        const seen = new Set<string>();
        for (const token of rawTokens) {
            const lower = token.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                unique.push(token);
            }
        }
        return unique;
    }

    /**
     * Extract unique query tokens ordered from most selective (longest, tie-breaking toward
     * trailing tokens such as surnames/identifiers) to least selective.
     */
    private selectSearchTokens(query: string, phraseQuoted: boolean): string[] {
        if (phraseQuoted) {
            return [query];
        }
        const deduped = this.tokenizeQuery(query).map((token, index) => ({ token, index }));
        if (deduped.length <= 1) {
            return [query];
        }
        return deduped
            .sort((a, b) => (b.token.length - a.token.length) || (b.index - a.index))
            .map(entry => entry.token);
    }

    /**
     * Convert RunView results to SearchResultItem format with tiered lexical relevance scores:
     * exact title > title prefix > title phrase > title multi-token > partial title + cross-field >
     * body phrase > body multi-token. Avoids dividing by total column count so narrow schemas
     * (e.g. 2-field Inbox Threads) cannot outscore exact matches on wider schemas (e.g. People).
     */
    private convertResults(
        records: Record<string, unknown>[],
        entityName: string,
        query: string,
        phraseQuoted: boolean = false
    ): SearchResultItem[] {
        const md = this.Provider;
        const entityInfo = md.EntityByName(entityName);
        // Scored as the database searched it: a wrapping pair of phrase quotes is not record text. Left in,
        // a quoted one-word query (`"SOW"`) matched no field here and every row it fetched was dropped.
        const queryNorm = this.normalizeForMatching(UnwrapPhraseQuotes(query));
        const queryTokens = this.tokenizeQuery(queryNorm);
        const requireAllTokens = !phraseQuoted && queryTokens.length > 1;

        // Get searchable fields and classify them by importance. When an entity declares no
        // IsNameField (e.g. Inbox Messages / Threads), treat heuristic title fields as title
        // fields so relevant matches still receive the title-match tiers.
        const searchFields = entityInfo?.Fields.filter(f => f.IncludeInUserSearchAPI) ?? [];
        const explicitNameFields = searchFields
            .filter(f => f.IsNameField)
            .sort((a, b) => (a.Sequence ?? EntitySearchProvider.DEFAULT_FIELD_SEQUENCE) - (b.Sequence ?? EntitySearchProvider.DEFAULT_FIELD_SEQUENCE));
        const titleFieldNames = new Set(
            explicitNameFields.length > 0
                ? explicitNameFields.map(f => f.Name)
                : EntitySearchProvider.HEURISTIC_TITLE_FIELDS
        );

        return records.map((record) => {
            const evalResult = this.evaluateRecordFields(
                record,
                searchFields,
                titleFieldNames,
                queryNorm,
                queryTokens,
                phraseQuoted
            );

            // If zero searchable fields matched, or an unquoted multi-word search didn't match every
            // query token across the record's searchable fields, drop the record.
            if (
                evalResult.MatchedFields === 0
                || (requireAllTokens && !evalResult.HasFullPhraseMatch && evalResult.MatchedTokens.size < queryTokens.length)
            ) {
                return null;
            }

            const recordID = entityInfo
                ? CompositeKey.FromEntityRecord(entityInfo, record).ToCompactURLSegment()
                : String(record.ID ?? '');
            const entityDisplayName = entityInfo?.DisplayName || entityName;
            const title = this.extractTitle(record, entityInfo, entityDisplayName);
            const snippet = this.extractSnippet(record, entityInfo, entityDisplayName, title);
            const titleCandidates = this.collectSearchableTitleCandidates(
                record,
                searchFields,
                explicitNameFields,
                titleFieldNames
            );
            const score = this.computeLexicalScore(evalResult, titleCandidates, queryNorm, queryTokens);
            const roundedScore = Math.round(score * 100) / 100;
            const placeholderTitle = `${entityDisplayName} Record`;
            const routingMetadata = this.extractRoutingMetadata(entityName, record);

            const resultItem: SearchResultItem = {
                ID: recordID,
                EntityName: entityName,
                EntityDisplayName: entityDisplayName,
                RecordID: recordID,
                SourceType: 'entity',
                ResultType: 'entity-record',
                Title: title,
                Snippet: snippet,
                Score: roundedScore,
                ScoreBreakdown: { Entity: roundedScore },
                Tags: [],
                EntityIcon: entityInfo?.Icon ?? undefined,
                RecordName: title !== 'Record' && title !== placeholderTitle ? title : undefined,
                MatchedAt: new Date(),
                ...(routingMetadata ? { RawMetadata: routingMetadata } : {}),
            };
            return resultItem;
        }).filter((item): item is SearchResultItem => item != null);
    }

    /** Collapse whitespace and lowercase a string for deterministic lexical matching. */
    private normalizeForMatching(value: string): string {
        return value.trim().replace(/\s+/g, ' ').toLowerCase();
    }

    /** Evaluate which searchable fields and tokens matched a query on one record. */
    private evaluateRecordFields(
        record: Record<string, unknown>,
        searchFields: ReadonlyArray<{ Name: string }>,
        titleFieldNames: ReadonlySet<string>,
        queryNorm: string,
        queryTokens: readonly string[],
        phraseQuoted: boolean
    ): {
        MatchedFields: number;
        NameFieldMatch: boolean;
        HasFullPhraseMatch: boolean;
        MatchedTokens: Set<string>;
        TitleMatchedTokens: Set<string>;
    } {
        let matchedFields = 0;
        let nameFieldMatch = false;
        let hasFullPhraseMatch = false;
        const matchedTokens = new Set<string>();
        const titleMatchedTokens = new Set<string>();

        for (const field of searchFields) {
            const val = record[field.Name];
            if (val == null) continue;
            const strVal = this.normalizeForMatching(String(val));
            if (strVal.length === 0) continue;

            const isTitleField = titleFieldNames.has(field.Name);
            const fullMatch = queryNorm.length > 0 && strVal.includes(queryNorm);
            let fieldTokenMatched = false;

            if (fullMatch) {
                hasFullPhraseMatch = true;
            }
            if (!phraseQuoted && queryTokens.length > 1) {
                for (const tok of queryTokens) {
                    if (strVal.includes(tok)) {
                        matchedTokens.add(tok);
                        if (isTitleField) {
                            titleMatchedTokens.add(tok);
                        }
                        fieldTokenMatched = true;
                    }
                }
            }
            if (fullMatch || (!phraseQuoted && fieldTokenMatched)) {
                matchedFields++;
                if (isTitleField) {
                    nameFieldMatch = true;
                }
            }
        }

        return {
            MatchedFields: matchedFields,
            NameFieldMatch: nameFieldMatch,
            HasFullPhraseMatch: hasFullPhraseMatch,
            MatchedTokens: matchedTokens,
            TitleMatchedTokens: titleMatchedTokens,
        };
    }

    /**
     * Collect normalized title strings derived strictly from searchable title fields
     * (each title field value plus the sequence-joined composite of multi-column IsNameField).
     */
    private collectSearchableTitleCandidates(
        record: Record<string, unknown>,
        searchFields: ReadonlyArray<{ Name: string }>,
        explicitNameFields: ReadonlyArray<{ Name: string }>,
        titleFieldNames: ReadonlySet<string>
    ): string[] {
        const candidates: string[] = [];

        if (explicitNameFields.length > 1) {
            const joined = explicitNameFields
                .map(f => record[f.Name])
                .filter(v => v != null && String(v).trim().length > 0)
                .map(v => this.normalizeForMatching(String(v)))
                .join(' ');
            if (joined.length > 0) {
                candidates.push(joined);
            }
        }

        for (const field of searchFields) {
            if (!titleFieldNames.has(field.Name)) continue;
            const val = record[field.Name];
            if (val == null) continue;
            const normalized = this.normalizeForMatching(String(val));
            if (normalized.length > 0) {
                candidates.push(normalized);
            }
        }

        return candidates;
    }

    /**
     * Compute a schema-size-independent lexical match score in [0.28, 1.00] following
     * exact-title > prefix > phrase > title-tokens > partial-title > body-phrase > body-tokens.
     */
    private computeLexicalScore(
        evalResult: {
            MatchedFields: number;
            NameFieldMatch: boolean;
            HasFullPhraseMatch: boolean;
            TitleMatchedTokens: Set<string>;
        },
        titleCandidates: readonly string[],
        queryNorm: string,
        queryTokens: readonly string[]
    ): number {
        const extraFields = Math.max(0, evalResult.MatchedFields - 1);
        const titleTierScore = this.scoreTitleCandidates(titleCandidates, queryNorm, extraFields);
        if (titleTierScore !== null) {
            return titleTierScore;
        }

        if (queryTokens.length > 1 && evalResult.TitleMatchedTokens.size >= queryTokens.length) {
            return Math.min(
                EntitySearchProvider.TITLE_ALL_TOKENS_BASE_SCORE + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_TITLE,
                EntitySearchProvider.TITLE_ALL_TOKENS_MAX_SCORE
            );
        }

        if (evalResult.NameFieldMatch) {
            return Math.min(
                EntitySearchProvider.PARTIAL_TITLE_CROSS_FIELD_BASE_SCORE + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_TITLE,
                EntitySearchProvider.PARTIAL_TITLE_CROSS_FIELD_MAX_SCORE
            );
        }

        if (evalResult.HasFullPhraseMatch) {
            return Math.min(
                EntitySearchProvider.BODY_PHRASE_BASE_SCORE + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_BODY,
                EntitySearchProvider.BODY_PHRASE_MAX_SCORE
            );
        }

        return Math.min(
            EntitySearchProvider.BODY_MULTI_TOKEN_BASE_SCORE + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_BODY,
            EntitySearchProvider.BODY_MULTI_TOKEN_MAX_SCORE
        );
    }

    /** Evaluate exact, prefix, and phrase tiers against a record's searchable title candidates. */
    private scoreTitleCandidates(
        titleCandidates: readonly string[],
        queryNorm: string,
        extraFields: number
    ): number | null {
        if (queryNorm.length === 0 || titleCandidates.length === 0) {
            return null;
        }

        let bestScore: number | null = null;
        for (const candidate of titleCandidates) {
            let candidateScore: number | null = null;
            if (candidate === queryNorm) {
                candidateScore = Math.min(
                    1.0,
                    EntitySearchProvider.EXACT_TITLE_SCORE + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_EXACT
                );
            } else if (candidate.startsWith(queryNorm)) {
                const boundaryBonus = this.isWordBoundaryChar(candidate[queryNorm.length])
                    ? EntitySearchProvider.TITLE_PREFIX_BOUNDARY_BONUS
                    : 0;
                candidateScore = Math.min(
                    EntitySearchProvider.TITLE_PREFIX_BASE_SCORE + boundaryBonus + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_TITLE,
                    EntitySearchProvider.TITLE_PREFIX_MAX_SCORE
                );
            } else if (candidate.includes(queryNorm)) {
                const boundaryBonus = this.hasWordBoundaryPhrase(candidate, queryNorm)
                    ? EntitySearchProvider.TITLE_PHRASE_BOUNDARY_BONUS
                    : 0;
                candidateScore = Math.min(
                    EntitySearchProvider.TITLE_PHRASE_BASE_SCORE + boundaryBonus + extraFields * EntitySearchProvider.EXTRA_FIELD_BONUS_TITLE,
                    EntitySearchProvider.TITLE_PHRASE_MAX_SCORE
                );
            }

            if (candidateScore !== null && (bestScore === null || candidateScore > bestScore)) {
                bestScore = candidateScore;
            }
        }
        return bestScore;
    }

    /** True when `ch` is undefined (string boundary) or a standard word-boundary delimiter. */
    private isWordBoundaryChar(ch: string | undefined): boolean {
        return ch === undefined || EntitySearchProvider.WORD_BOUNDARY_CHARS.has(ch);
    }

    /** True when `phrase` occurs in `text` bounded on both sides by word boundaries (ReDoS-safe). */
    private hasWordBoundaryPhrase(text: string, phrase: string): boolean {
        let searchFrom = 0;
        while (searchFrom <= text.length - phrase.length) {
            const idx = text.indexOf(phrase, searchFrom);
            if (idx === -1) return false;
            const before = idx > 0 ? text[idx - 1] : undefined;
            const after = text[idx + phrase.length];
            if (this.isWordBoundaryChar(before) && this.isWordBoundaryChar(after)) {
                return true;
            }
            searchFrom = idx + 1;
        }
        return false;
    }

    /**
     * Extract strictly opaque routing IDs (zero prose) needed for deep-link navigation
     * when opening search results (e.g. `ThreadID` for `MJ: Inbox Messages`).
     */
    private extractRoutingMetadata(entityName: string, record: Record<string, unknown>): string | undefined {
        if (entityName === 'MJ: Inbox Messages') {
            const threadID = record['ThreadID'];
            if (typeof threadID === 'string' && threadID.trim().length > 0) {
                return JSON.stringify({ ThreadID: threadID.trim() });
            }
        }
        return undefined;
    }

    /**
     * Extract a display title from record data using entity metadata.
     * Combines IsNameField fields in Sequence order, falling back to heuristic title
     * and structured context fields before emitting a friendly entity placeholder.
     */
    private extractTitle(
        record: Record<string, unknown>,
        entityInfo: { Fields: Array<{ Name: string; IsNameField: boolean; Sequence?: number }>; NameField?: { Name: string } } | undefined,
        entityDisplayName?: string
    ): string {
        if (entityInfo) {
            // Try IsNameField fields first
            const nameFields = entityInfo.Fields
                .filter(f => f.IsNameField)
                .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));

            if (nameFields.length > 0) {
                const parts = nameFields
                    .map(f => record[f.Name])
                    .filter(v => v != null && String(v).trim() !== '')
                    .map(v => String(v).trim());
                if (parts.length > 0) return parts.join(' ');
            }

            // Single NameField fallback
            if (entityInfo.NameField && record[entityInfo.NameField.Name]) {
                const val = String(record[entityInfo.NameField.Name]).trim();
                if (val.length > 0) return val;
            }
        }

        // Heuristic title fields
        for (const field of EntitySearchProvider.HEURISTIC_TITLE_FIELDS) {
            const raw = record[field];
            if (typeof raw === 'string' && raw.trim().length > 0) {
                return raw.trim();
            }
        }

        // Structured context fallback for link/join entities (e.g. Space Items: Folder · Space · Entity)
        const contextParts: string[] = [];
        for (const field of EntitySearchProvider.STRUCTURED_CONTEXT_FIELDS) {
            const raw = record[field];
            if (typeof raw === 'string' && raw.trim().length > 0 && !contextParts.includes(raw.trim())) {
                contextParts.push(raw.trim());
            }
            if (contextParts.length >= 2) break;
        }
        if (contextParts.length > 0) {
            return contextParts.join(' · ');
        }

        return entityDisplayName ? `${entityDisplayName} Record` : 'Record';
    }

    /**
     * Extract a concise, single-line display snippet from record data.
     * For message records carrying a sender, includes the sender context when not already in the title.
     */
    private extractSnippet(
        record: Record<string, unknown>,
        entityInfo: { Name: string; DisplayName?: string | null } | undefined,
        entityDisplayName?: string,
        title?: string
    ): string {
        let bodySnippet = '';
        for (const field of EntitySearchProvider.HEURISTIC_SNIPPET_FIELDS) {
            const raw = record[field];
            if (typeof raw === 'string') {
                const collapsed = raw.replace(/\s+/g, ' ').trim();
                if (collapsed.length > 0) {
                    bodySnippet = collapsed;
                    break;
                }
            }
        }

        const sender = this.extractSenderLabel(record);
        const includeSender = sender.length > 0
            && (!title || !title.toLowerCase().includes(sender.toLowerCase()))
            && !bodySnippet.toLowerCase().startsWith(sender.toLowerCase());

        const combined = includeSender
            ? (bodySnippet ? `${sender} — ${bodySnippet}` : sender)
            : bodySnippet;

        if (combined.length > 0) {
            const maxLen = EntitySearchProvider.MAX_SNIPPET_LENGTH;
            return combined.length > maxLen ? combined.substring(0, maxLen) + '...' : combined;
        }

        const label = entityDisplayName || entityInfo?.DisplayName || entityInfo?.Name;
        return label ? `Matched in ${label}` : 'Matched record';
    }

    /** Extract a sender display label when present on message-like records. */
    private extractSenderLabel(record: Record<string, unknown>): string {
        const senderName = typeof record['SenderName'] === 'string' ? record['SenderName'].trim() : '';
        if (senderName.length > 0) return senderName;
        const senderAddress = typeof record['SenderAddress'] === 'string' ? record['SenderAddress'].trim() : '';
        return senderAddress;
    }

    /**
     * Remove SQL LIKE wildcard characters from a user-supplied search string.
     *
     * The downstream `GenericDatabaseProvider.createViewUserSearchSQL`
     * interpolates user input directly into `LIKE '%${input}%'`, only
     * escaping single quotes. Unstripped LIKE wildcards (`%`, `_`, `[`, `]`)
     * would either match too much (e.g. `Query="%"` matches every row) or
     * trigger LIKE character-class parsing (`Query="[abc]"`).
     *
     * Behavior intent: these characters are treated as not-meaningful for
     * entity LIKE search. A query containing literal `%` (e.g. `100%`) will
     * not find records that contain `100%` — the trade-off is documented
     * to keep the behavior predictable and safe.
     *
     * Trailing/leading whitespace is collapsed; an all-wildcard query
     * returns empty and the caller short-circuits to zero results.
     */
    private sanitizeUserSearchString(input: string): string {
        return input.replace(/[%_[\]]/g, '').trim();
    }
}
