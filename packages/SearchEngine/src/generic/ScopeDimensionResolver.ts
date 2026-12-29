/**
 * @fileoverview Resolves a scope's declared Search Context dimensions.
 *
 * `SearchScope.SearchContextConfig` has always documented `dimensions[]`,
 * `inheritanceMode` and `strictValidation` — but nothing read it. Dimensions therefore
 * arrived as a free-form bag that **any** caller could author, including an LLM writing a
 * tool call: `parseSecondaryScopes` type-cleaned the JSON and handed it straight to the
 * template renderer. A value anyone in the call chain can set is a narrowing convenience,
 * not an access bound, which is why apps that encoded a boundary as a dimension were doing
 * something the platform could not honour.
 *
 * This resolver makes the declaration enforceable:
 *
 *  - **`trust: 'ServerDerived'` ⇒ caller values for that key are DISCARDED**, and the value
 *    is derived by the engine (an approved `MJ: Queries` row, or a declared default). This is
 *    the anti-spoof rule and the reason a dimension can now carry an access decision.
 *  - **`valueType` is enforced.** A value failing its grammar REJECTS the search rather than
 *    being coerced or silently dropped.
 *  - **`freetext` is forbidden on a restricting dimension** — free text interpolated into a
 *    filter cannot be made safe by validation; it belongs in the query, not the bound.
 *  - **`narrowingOf` is a lattice meet**, so a caller can only ever narrow a server-derived
 *    dimension. Never widen.
 *  - **`strictValidation` has teeth** — an undeclared caller key rejects the search.
 *
 * Backwards compatibility is the design constraint: a scope whose `SearchContextConfig` is
 * null or has no dimensions is returned **untouched**, so every existing scope behaves
 * exactly as before.
 *
 * @module @memberjunction/search-engine
 */

import { IMetadataProvider, LogStatus, RunQuery, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore, MJGlobal, RegisterClass, RequiresSubclass } from '@memberjunction/global';
import { MJSearchScopeEntity } from '@memberjunction/core-entities';
import {
    SearchContext,
    SecondaryScopeValue,
    ScopeSearchContextConfig,
    ScopeSecondaryDimension,
    DimensionProvenance,
    DimensionExplanation,
    ScopePrincipals,
    ScopeSupersessionRule,
} from './search.types';

/** Inputs needed to resolve one scope's dimensions for one search. */
export interface DimensionResolutionInput {
    Scope: MJSearchScopeEntity;
    /** The context as supplied by the caller — trusted only where a dimension says so. */
    CallerContext: SearchContext | undefined;
    ContextUser: UserInfo;
    /** Principals available to bind into an expansion query. */
    Principals?: ScopePrincipals;
    /** Optional request-scoped metadata/query provider forwarded to pinning hooks and expansion queries. */
    Provider?: IMetadataProvider;
    /**
     * Internal flag set when the caller (`SearchEngine` or a GraphQL resolver) has already run
     * {@link ApplySearchContextPinningHooks} for this request, preventing duplicate hook invocations.
     */
    SearchContextPinned?: boolean;
}

/** Result of resolving a scope's dimensions. */
export interface DimensionResolutionResult {
    /** Effective context. For a declared scope this contains RESOLVED dimensions only. */
    Context: SearchContext | undefined;
    /** Human-readable notes (discarded spoof attempts, applied defaults, …) for audit. */
    Diagnostics: string[];
    /**
     * Per-dimension provenance — the structured form of `Diagnostics`.
     *
     * `Diagnostics` is prose for a human reading a log; this is the same information as data,
     * so the explainer and the execution-log writer can record WHO decided each value without
     * re-parsing sentences. Empty for an undeclared scope, which resolves nothing.
     */
    Provenance: DimensionExplanation[];
}

/** Internal outcome of resolving one dimension, carrying its provenance alongside its value. */
interface DimensionOutcome {
    Value: SecondaryScopeValue | undefined;
    Provenance: DimensionProvenance;
    Note?: string;
}

/** Thrown when resolution cannot proceed safely. Callers must fail the search closed. */
export class ScopeDimensionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ScopeDimensionError';
    }
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Strict ISO-8601 date or UTC/offset datetime pattern (SEC-08).
 * Replaces permissive `Date.parse()`, which accepts trailing OData/SQL injection payloads
 * such as `"2026-01-01 or true"` in V8.
 */
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** Maximum valid calendar month (1–12). */
const MAX_CALENDAR_MONTH = 12;
/** Maximum valid calendar day (1–31; exact month length checked via Date.UTC round-trip). */
const MAX_CALENDAR_DAY = 31;
/** Maximum valid 24-hour clock hour (0–23). */
const MAX_CLOCK_HOUR = 23;
/** Maximum valid clock minute/second (0–59). */
const MAX_CLOCK_MINUTE_OR_SECOND = 59;
/** Character length of a date-only ISO-8601 string (`YYYY-MM-DD`). */
const ISO_DATE_ONLY_LENGTH = 10;

/**
 * Validates that `raw` strictly matches ISO-8601 (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ss(.sss)?(Z|±HH:mm)`)
 * AND represents a real calendar date/time (no rollover like Feb 30, no trailing syntax).
 */
export function IsStrictISODate(raw: string): boolean {
    if (!STRICT_ISO_DATE_RE.test(raw)) {
        return false;
    }
    const year = Number(raw.slice(0, 4));
    const month = Number(raw.slice(5, 7));
    const day = Number(raw.slice(8, 10));
    if (month < 1 || month > MAX_CALENDAR_MONTH || day < 1 || day > MAX_CALENDAR_DAY) {
        return false;
    }
    const dateCheck = new Date(Date.UTC(year, month - 1, day));
    if (
        dateCheck.getUTCFullYear() !== year ||
        dateCheck.getUTCMonth() !== month - 1 ||
        dateCheck.getUTCDate() !== day
    ) {
        return false;
    }
    if (raw.length > ISO_DATE_ONLY_LENGTH) {
        const hour = Number(raw.slice(11, 13));
        const minute = Number(raw.slice(14, 16));
        const second = Number(raw.slice(17, 19));
        if (
            hour > MAX_CLOCK_HOUR ||
            minute > MAX_CLOCK_MINUTE_OR_SECOND ||
            second > MAX_CLOCK_MINUTE_OR_SECOND
        ) {
            return false;
        }
    }
    return !Number.isNaN(Date.parse(raw));
}

const SEARCH_CONTEXT_PINNING_HOOKS_KEY = '__mj_searchContextPinningHooks';

/**
 * Server-side hook that locks or normalizes the runtime {@link SearchContext} (in particular
 * `PrimaryScopeRecordID`) for an authenticated caller before permission checks and scope
 * rendering run (SEC-08).
 *
 * Returning a modified `SearchContext` overrides caller-supplied values; throwing fails the
 * search closed (e.g., when a multi-tenant user has no active tenant context).
 */
export type SearchContextPinningHook = (
    context: SearchContext | undefined,
    contextUser: UserInfo,
    provider?: IMetadataProvider
) => SearchContext | undefined | Promise<SearchContext | undefined>;

/**
 * Registers a server-side {@link SearchContextPinningHook} invoked by `SearchKnowledge`,
 * `StreamScopedSearch`, `SearchEngine`, and `ScopeDimensionResolverBase.Resolve`.
 */
export function RegisterSearchContextPinningHook(hook: SearchContextPinningHook): void {
    const gos = GetGlobalObjectStore();
    if (!gos) return;
    if (!gos[SEARCH_CONTEXT_PINNING_HOOKS_KEY]) {
        gos[SEARCH_CONTEXT_PINNING_HOOKS_KEY] = [];
    }
    (gos[SEARCH_CONTEXT_PINNING_HOOKS_KEY] as SearchContextPinningHook[]).push(hook);
}

/** Returns all registered {@link SearchContextPinningHook}s in registration order. */
export function GetSearchContextPinningHooks(): SearchContextPinningHook[] {
    const gos = GetGlobalObjectStore();
    const hooks = gos?.[SEARCH_CONTEXT_PINNING_HOOKS_KEY] as SearchContextPinningHook[] | undefined;
    return hooks ? [...hooks] : [];
}

/** Removes all registered {@link SearchContextPinningHook}s. For testing only. */
export function ClearSearchContextPinningHooks(): void {
    const gos = GetGlobalObjectStore();
    if (gos) {
        gos[SEARCH_CONTEXT_PINNING_HOOKS_KEY] = [];
    }
}

/**
 * Applies all registered {@link SearchContextPinningHook}s in order. Returns `context` unchanged
 * (preserving reference identity) when no hooks are registered.
 */
export async function ApplySearchContextPinningHooks(
    context: SearchContext | undefined,
    contextUser: UserInfo,
    provider?: IMetadataProvider
): Promise<SearchContext | undefined> {
    const hooks = GetSearchContextPinningHooks();
    if (hooks.length === 0) {
        return context;
    }
    let current = context;
    for (const hook of hooks) {
        current = await hook(current, contextUser, provider);
    }
    return current;
}

/**
 * Extension point for SearchScope dimension resolution.
 *
 * Holds the invariant-enforcing {@link Resolve} pipeline (`strictValidation`, declaration checks,
 * anti-spoof caller discard for `ServerDerived`/`restricts` dimensions, grammar validation,
 * `narrowingOf` lattice meet, and `required` enforcement) as a template method. Subclasses extend
 * {@link ScopeDimensionResolver} (or this base) and override {@link deriveServerValue} to supply
 * or narrow server-derived dimension values without weakening any security invariant:
 *
 * ```ts
 * @RegisterClass(ScopeDimensionResolverBase, SCOPE_DIMENSION_RESOLVER_KEY)
 * export class MyDimensionResolver extends ScopeDimensionResolver {
 *     protected override async deriveServerValue(
 *         dim: ScopeSecondaryDimension,
 *         input: DimensionResolutionInput,
 *     ): Promise<SecondaryScopeValue | undefined> {
 *         const stock = await super.deriveServerValue(dim, input);
 *         // Intersect / narrow within `stock` so an override never widens past the caller's bound.
 *         return this.narrowForAudience(dim, input, stock);
 *     }
 * }
 * ```
 *
 * **Statelessness:** {@link GetScopeDimensionResolver} instantiates a fresh resolver per call so
 * late startup registrations are always picked up. Subclasses MUST be stateless — any per-instance
 * cache or state stored on `this` is discarded after one resolution.
 *
 * Do NOT pass an explicit priority to `@RegisterClass`: `ClassFactory.Register` automatically
 * assigns one higher than the highest already registered for this `(base, key)`, so a consumer
 * subclassing {@link ScopeDimensionResolver} always outranks MJ's own registration.
 */
@RequiresSubclass()
export abstract class ScopeDimensionResolverBase {
    /**
     * Resolve the effective Search Context for a scope.
     *
     * @throws {ScopeDimensionError} when a declared dimension cannot be resolved safely —
     *   the caller MUST fail the search rather than proceed with a partial bound.
     */
    public async Resolve(input: DimensionResolutionInput): Promise<DimensionResolutionResult> {
        const diagnostics: string[] = [];
        const pinnedCallerContext = input.SearchContextPinned
            ? input.CallerContext
            : await ApplySearchContextPinningHooks(input.CallerContext, input.ContextUser, input.Provider);
        const hookInput: DimensionResolutionInput =
            pinnedCallerContext === input.CallerContext
                ? input
                : { ...input, CallerContext: pinnedCallerContext };
        const pinnedPrimaryScopeRecordID = await this.resolvePrimaryScopeRecordID(hookInput);
        // Write pinnedPrimaryScopeRecordID into effectiveInput.CallerContext BEFORE resolveOne /
        // resolveAdvisory / expandViaQuery run so downstream expansion queries (including SystemUser
        // queries) always receive the server-pinned primary scope ID, never a caller-spoofed value.
        const effectiveCallerContext: SearchContext | undefined =
            pinnedPrimaryScopeRecordID !== hookInput.CallerContext?.PrimaryScopeRecordID
                ? {
                    ...hookInput.CallerContext,
                    PrimaryScopeRecordID: pinnedPrimaryScopeRecordID,
                }
                : hookInput.CallerContext;
        const effectiveInput: DimensionResolutionInput =
            effectiveCallerContext === hookInput.CallerContext
                ? hookInput
                : { ...hookInput, CallerContext: effectiveCallerContext };
        const config = this.parseConfig(effectiveInput.Scope);

        // No declaration ⇒ legacy behaviour, untouched unless a server pinning hook/override changed PrimaryScopeRecordID.
        if (!config || !config.dimensions?.length) {
            return { Context: effectiveCallerContext, Diagnostics: diagnostics, Provenance: [] };
        }

        const callerScopes = effectiveInput.CallerContext?.SecondaryScopes ?? {};
        const declared = new Map(config.dimensions.map((d) => [d.name, d]));

        this.rejectUndeclaredKeys(config, declared, callerScopes, effectiveInput.Scope);
        this.validateDeclaration(config, effectiveInput.Scope);

        const resolved: Record<string, SecondaryScopeValue> = {};
        const provenance: DimensionExplanation[] = [];
        for (const dim of this.orderByDependency(config.dimensions)) {
            // §5.12 — an ADVISORY dimension fails SOFT. A boundary that cannot be resolved must
            // refuse the search; an advisory one must not, because its only power is to remove
            // content from an already-entitled set. Dropping it leaves a superseded corpus in the
            // results, which is a relevance regression, not an access one.
            const outcome = dim.advisory === true
                ? await this.resolveAdvisory(dim, callerScopes, resolved, effectiveInput, diagnostics)
                : await this.resolveOne(dim, callerScopes, resolved, effectiveInput, diagnostics);
            if (outcome.Value !== undefined && outcome.Value !== null) resolved[dim.name] = outcome.Value;
            provenance.push({
                Name: dim.name,
                Value: outcome.Value ?? null,
                Provenance: outcome.Provenance,
                Restricts: dim.restricts === true,
                // Effective mode, not the raw declaration: a boundary with no explicit mode is
                // strict, and an auditor should see what was ENFORCED rather than what was written.
                InheritanceMode: dim.inheritanceMode ?? (dim.restricts === true ? 'strict' : 'cascading'),
                Note: outcome.Note,
            });
        }

        return {
            Context: {
                PrimaryScopeEntityID: effectiveInput.CallerContext?.PrimaryScopeEntityID,
                PrimaryScopeRecordID: pinnedPrimaryScopeRecordID,
                SecondaryScopes: Object.keys(resolved).length ? resolved : undefined,
            },
            Diagnostics: diagnostics,
            Provenance: provenance,
        };
    }

    /**
     * Server-side extension hook for pinning or validating `PrimaryScopeRecordID` (SEC-08).
     *
     * By default returns the (already hook-pinned) `input.CallerContext?.PrimaryScopeRecordID`.
     * Multi-tenant deployments can override this in a `@RegisterClass(ScopeDimensionResolverBase, ...)`
     * subclass or register a {@link SearchContextPinningHook} so callers cannot spoof another tenant's
     * `PrimaryScopeRecordID`.
     */
    protected async resolvePrimaryScopeRecordID(input: DimensionResolutionInput): Promise<string | undefined> {
        return input.CallerContext?.PrimaryScopeRecordID;
    }

    /** Parse the scope's declaration; a malformed config fails closed rather than being ignored. */
    protected parseConfig(scope: MJSearchScopeEntity): ScopeSearchContextConfig | null {
        const raw = scope.SearchContextConfig;
        if (!raw || !raw.trim()) return null;
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
            return parsed as ScopeSearchContextConfig;
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new ScopeDimensionError(
                `SearchScope "${scope.Name}" has a SearchContextConfig that is not valid JSON (${msg}). ` +
                `Refusing to search: the scope declares dimensions but they cannot be read, so no bound can be enforced.`
            );
        }
    }

    /**
     * Validate the DECLARATION itself, before any dimension is dispatched.
     *
     * This has to run here rather than inside per-dimension resolution. `advisory` routes to a
     * fail-soft path that deliberately swallows errors, so a contradiction checked *inside* that path
     * would be swallowed too — and the failure mode was the worst available one: a dimension
     * declaring `restricts: true` alongside `advisory: true` was silently given the advisory
     * posture, i.e. a declared boundary quietly became droppable. Found by a test, not by review.
     */
    protected validateDeclaration(config: ScopeSearchContextConfig, scope: MJSearchScopeEntity): void {
        for (const dim of config.dimensions) {
            if (dim.restricts === true && dim.advisory === true) {
                throw new ScopeDimensionError(
                    `SearchScope "${scope.Name}" dimension "${dim.name}" declares BOTH restricts:true and ` +
                    `advisory:true. A boundary must fail closed and may never be dropped; an advisory ` +
                    `dimension fails soft and may only subtract. Pick one — if it carries an access ` +
                    `decision it is not advisory.`
                );
            }
            // §5.9 — a boundary defaults to STRICT; choosing the permissive mode must be explicit.
            // `inheritanceMode` was the exact failure this resolver exists to fix, reproduced: the
            // field shipped in the declaration type and NOTHING read it, so `cascading` on a
            // boundary looked configured while behaving as an unenforced comment.
            if (dim.restricts === true && dim.inheritanceMode === 'cascading'
                && dim.acknowledgeCascadingOnBoundary !== true) {
                throw new ScopeDimensionError(
                    `Dimension "${dim.name}" is restricting and declares inheritanceMode 'cascading', which is ` +
                    `PERMISSIVE — content lacking the dimension would apply to everyone, widening the bound. ` +
                    `If that is genuinely intended, set "acknowledgeCascadingOnBoundary": true on the dimension ` +
                    `so the choice is deliberate and greppable. Otherwise use 'strict' (the default for a boundary).`
                );
            }
            if (dim.restricts === true && dim.valueType === 'freetext') {
                throw new ScopeDimensionError(
                    `Dimension "${dim.name}" is restricting but declares valueType 'freetext'. Free text cannot ` +
                    `be made safe inside a filter — model it as a query input instead.`
                );
            }
            if (dim.supersededByRules?.length && dim.advisory !== true) {
                throw new ScopeDimensionError(
                    `SearchScope "${scope.Name}" dimension "${dim.name}" declares supersededByRules but is not ` +
                    `advisory:true. Supersession rules may only ever REMOVE content; allowing them on a ` +
                    `non-advisory dimension would let an ordered rule participate in the bound.`
                );
            }
            for (const rule of dim.supersededByRules ?? []) {
                if (!rule.key || !Object.keys(rule.when ?? {}).length) {
                    throw new ScopeDimensionError(
                        `SearchScope "${scope.Name}" dimension "${dim.name}" has a supersession rule missing ` +
                        `"key" or "when". A rule with no conditions would fire unconditionally.`
                    );
                }
            }
        }
    }

    /** `strictValidation` with teeth — previously this only warned and used the value anyway. */
    protected rejectUndeclaredKeys(
        config: ScopeSearchContextConfig,
        declared: Map<string, ScopeSecondaryDimension>,
        callerScopes: Record<string, SecondaryScopeValue>,
        scope: MJSearchScopeEntity
    ): void {
        if (!config.strictValidation) return;
        const undeclared = Object.keys(callerScopes).filter((k) => !declared.has(k));
        if (undeclared.length) {
            throw new ScopeDimensionError(
                `SearchScope "${scope.Name}" has strictValidation enabled and the caller supplied undeclared ` +
                `dimension(s): ${undeclared.join(', ')}. Refusing to search.`
            );
        }
    }

    /** Resolve `narrowingOf` targets before their dependents; otherwise declaration order. */
    protected orderByDependency(dimensions: ScopeSecondaryDimension[]): ScopeSecondaryDimension[] {
        const byName = new Map(dimensions.map((d) => [d.name, d]));
        const out: ScopeSecondaryDimension[] = [];
        const seen = new Set<string>();
        const visit = (d: ScopeSecondaryDimension, chain: Set<string>) => {
            if (seen.has(d.name)) return;
            if (chain.has(d.name)) {
                throw new ScopeDimensionError(`Dimension "${d.name}" has a circular narrowingOf chain.`);
            }
            if (d.narrowingOf) {
                const target = byName.get(d.narrowingOf);
                if (!target) {
                    throw new ScopeDimensionError(
                        `Dimension "${d.name}" declares narrowingOf "${d.narrowingOf}", which is not a declared dimension.`
                    );
                }
                visit(target, new Set([...chain, d.name]));
            }
            seen.add(d.name);
            out.push(d);
        };
        for (const d of dimensions) visit(d, new Set());
        // Advisory dimensions resolve LAST: their ordered rules read the values other dimensions
        // produced, so they cannot be evaluated until those exist.
        return [...out.filter((d) => d.advisory !== true), ...out.filter((d) => d.advisory === true)];
    }

    /**
     * Resolve an advisory (§5.12 supersession) dimension. Never throws.
     *
     * Every failure path here degrades to "no supersession" rather than to a refused search. That
     * asymmetry with {@link resolveOne} is the entire point of the section: entitlement composes by
     * intersection and fails closed; supersession only subtracts and fails soft.
     */
    protected async resolveAdvisory(
        dim: ScopeSecondaryDimension,
        callerScopes: Record<string, SecondaryScopeValue>,
        alreadyResolved: Record<string, SecondaryScopeValue>,
        input: DimensionResolutionInput,
        diagnostics: string[]
    ): Promise<DimensionOutcome> {
        if (dim.supersededByRules?.length) {
            const hit = this.firstMatchingRule(dim.supersededByRules, alreadyResolved);
            if (!hit) {
                diagnostics.push(`no supersession rule matched for advisory dimension "${dim.name}" — nothing superseded`);
                return { Value: undefined, Provenance: 'Absent' };
            }
            diagnostics.push(`supersession rule matched for "${dim.name}" -> "${hit.key}"${hit.because ? ` (${hit.because})` : ''}`);
            return {
                Value: hit.key,
                Provenance: 'RuleDerived',
                Note: hit.because ?? `matched rule when=${JSON.stringify(hit.when)}`,
            };
        }

        // No rules declared: fall back to the ordinary paths, but swallow any failure.
        try {
            return await this.resolveOne(dim, callerScopes, alreadyResolved, input, diagnostics);
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            diagnostics.push(`advisory dimension "${dim.name}" could not be resolved and was DROPPED (fail-soft): ${msg}`);
            LogStatus(`ScopeDimensionResolver: advisory dimension "${dim.name}" dropped — ${msg}`);
            return { Value: undefined, Provenance: 'Absent', Note: `dropped fail-soft: ${msg}` };
        }
    }

    /**
     * First rule whose every `when` entry matches. Order in the array IS the precedence order.
     *
     * A set-valued resolved dimension matches by MEMBERSHIP, so an author writes
     * `when: { ActiveSkillIDs: '<exam-writer>' }` without needing to know whether the dimension is
     * scalar or a set. Comparison is case-insensitive: MJ UUID casing is inconsistent, and a rule
     * that never fires because of letter case would be effectively undebuggable.
     */
    protected firstMatchingRule(
        rules: ScopeSupersessionRule[],
        resolved: Record<string, SecondaryScopeValue>
    ): ScopeSupersessionRule | undefined {
        const same = (a: unknown, b: unknown): boolean =>
            typeof a === 'string' && typeof b === 'string'
                ? a.toLowerCase() === b.toLowerCase()
                : a === b;

        return rules.find((rule) => Object.entries(rule.when).every(([name, expected]) => {
            const actual = resolved[name];
            if (actual === undefined) return false;
            if (Array.isArray(actual)) {
                return Array.isArray(expected)
                    ? expected.every((e) => actual.some((a) => same(a, e)))
                    : actual.some((a) => same(a, expected));
            }
            return same(actual, expected);
        }));
    }

    /** Resolve a single dimension, enforcing trust, grammar, narrowing and required-ness. */
    protected async resolveOne(
        dim: ScopeSecondaryDimension,
        callerScopes: Record<string, SecondaryScopeValue>,
        alreadyResolved: Record<string, SecondaryScopeValue>,
        input: DimensionResolutionInput,
        diagnostics: string[]
    ): Promise<DimensionOutcome> {
        const restricts = dim.restricts === true;
        // `restricts` is a profile: it forces the safe posture rather than relying on an
        // author remembering to set each field.
        const trust: 'CallerSupplied' | 'ServerDerived' =
            restricts ? 'ServerDerived' : (dim.trust ?? 'CallerSupplied');

        let { Value: value, Provenance: provenance, Note: note } =
            await this.resolveByTrust(dim, trust, callerScopes, input, diagnostics);

        ({ Value: value, Provenance: provenance } =
            this.applyDefaultValue(dim, restricts, value, provenance, diagnostics));

        this.assertRequiredResolved(dim, value, provenance, input.Scope.Name);

        if (value !== undefined && dim.narrowingOf) {
            const bound = alreadyResolved[dim.narrowingOf];
            value = this.meet(dim, value, bound);
            if (bound !== undefined) {
                provenance = 'Narrowed';
                note = `narrowed within "${dim.narrowingOf}"${note ? `; ${note}` : ''}`;
            }
        }

        // An unresolved dimension is 'Absent' — UNLESS a caller value was discarded getting
        // here. The discard must survive: overwriting it would log a spoof attempt as a routine
        // "dimension not supplied", which is precisely the record an investigator needs and the
        // one an attacker would most like erased.
        if (value === undefined && provenance !== 'DiscardedCaller') provenance = 'Absent';
        return { Value: value, Provenance: provenance, Note: note };
    }

    /**
     * Refuses a required dimension that did not resolve, or resolved to nothing. A required dimension
     * exists to be the bound, so "nothing reachable" is a refusal, never a search: it must not be left
     * to the template, where the `{% if x | length %}` idiom removes an empty clause and, without an
     * `{% else %}`, leaves the lane unbounded — the same inversion `meetAgainstSet` refuses when a
     * narrowing meets to nothing. (A bare `{% if x %}` keeps the clause, since `[]` is truthy, and
     * renders `IN ('')`.)
     *
     * The one exemption is an **explicitly declared** `inheritanceMode: 'cascading'` (the raw field, not
     * the effective mode a non-restricting dimension defaults to): there, empty is a meaningful value —
     * untagged content applies to everyone, so a reader who reaches no tagged value still has something
     * to see. A cascading template must therefore carry an `{% else %}<column> IS NULL` branch, or an
     * empty set widens the lane to every tagged row; the guide's "Inheritance modes" section says so.
     */
    private assertRequiredResolved(
        dim: ScopeSecondaryDimension,
        value: SecondaryScopeValue | undefined,
        provenance: DimensionProvenance,
        scopeName: string
    ): void {
        if (!dim.required) return;
        if (value === undefined) {
            throw new ScopeDimensionError(`Required dimension "${dim.name}" could not be resolved for scope "${scopeName}".`);
        }
        if (dim.inheritanceMode === 'cascading' || !this.isEmptyValue(value)) return;
        throw new ScopeDimensionError(
            `Required dimension "${dim.name}" resolved to no value for scope "${scopeName}": ${this.emptyReason(provenance)}`
        );
    }

    /**
     * Why an empty required value is refused, by where the value came from. The agent reads this text as
     * the action's `SEARCH_FAILED` message, so a caller that sent an empty argument is told to fix its
     * call, and only a value the server derived says the user has no reach.
     */
    private emptyReason(provenance: DimensionProvenance): string {
        switch (provenance) {
            case 'CallerSupplied':
                return 'the caller supplied an empty value, and a required dimension must name something to search.';
            case 'Default':
                return 'its declared defaultValue is empty.';
            default:
                return 'nothing is reachable for this user, so there is nothing to search.';
        }
    }

    /**
     * A value that resolved to nothing: `null`, an empty set, or a blank string. `undefined` is "not
     * resolved" and is reported separately, so it is not "empty" here. `null` counts because a
     * CallerSupplied freetext dimension passes it through grammar validation, and `Resolve` then leaves
     * the key out of the context, which drops the template clause exactly as an empty set would.
     */
    private isEmptyValue(value: SecondaryScopeValue | undefined): boolean {
        if ((value as unknown) === null) return true;
        if (Array.isArray(value)) return value.length === 0;
        if (typeof value === 'string') return value.trim().length === 0;
        return false;
    }

    /**
     * Produce a value according to the dimension's TRUST, which is the whole security hinge.
     *
     * `ServerDerived` never merges a caller value — it discards it and derives its own. The discard
     * also wins the provenance label even when a server value replaced it, because an audit needs to
     * see that someone tried; a successful override would otherwise look identical to a quiet run.
     */
    protected async resolveByTrust(
        dim: ScopeSecondaryDimension,
        trust: 'CallerSupplied' | 'ServerDerived',
        callerScopes: Record<string, SecondaryScopeValue>,
        input: DimensionResolutionInput,
        diagnostics: string[]
    ): Promise<DimensionOutcome> {
        if (trust !== 'ServerDerived') {
            const raw = callerScopes[dim.name];
            return {
                Value: raw === undefined ? undefined : this.validateGrammar(dim, raw),
                Provenance: raw === undefined ? 'Absent' : 'CallerSupplied',
            };
        }

        let note: string | undefined;
        if (dim.name in callerScopes) {
            // THE ANTI-SPOOF RULE. Discarded, never merged.
            const msg = `discarded caller-supplied value for ServerDerived dimension "${dim.name}"`;
            diagnostics.push(msg);
            LogStatus(`ScopeDimensionResolver: ${msg}`);
            note = `a caller-supplied value was discarded (${JSON.stringify(callerScopes[dim.name]).substring(0, 80)})`;
        }
        const rawServer = await this.deriveServerValue(dim, input);
        const normalizedServer = rawServer === undefined || (rawServer as unknown) === null
            ? undefined
            : this.validateGrammar(dim, rawServer);
        return {
            Value: normalizedServer,
            Provenance: note ? 'DiscardedCaller' : 'ServerDerived',
            Note: note,
        };
    }

    /**
     * Apply a declared `defaultValue` when nothing resolved.
     *
     * A default may NOT stand in for a restricting dimension: for a bound, "absent" has to mean
     * deny. Allowing a default there would let an author turn a failed derivation into a silent
     * grant, which is the inverse of what the bound is for.
     */
    protected applyDefaultValue(
        dim: ScopeSecondaryDimension,
        restricts: boolean,
        value: SecondaryScopeValue | undefined,
        provenance: DimensionProvenance,
        diagnostics: string[]
    ): DimensionOutcome {
        if (value !== undefined || dim.defaultValue === undefined || dim.defaultValue === null) {
            return { Value: value, Provenance: provenance };
        }
        if (restricts) {
            throw new ScopeDimensionError(
                `Dimension "${dim.name}" is restricting and could not be derived; a defaultValue must not ` +
                `substitute for an access bound.`
            );
        }
        diagnostics.push(`applied defaultValue for "${dim.name}"`);
        // A discard must not be relabelled. `DiscardedCaller` is the security-relevant event, and a
        // machine reading SearchExecutionLog.ScopeDecisionJSON finds spoof attempts by filtering on
        // that exact value — so overwriting it with 'Default' hides the attempt from the only query
        // anyone would run to look for it. (The Note and Diagnostics did survive, but a label a tool
        // can filter on is the point.) Same failure this resolver already had once, where an
        // "unresolved => Absent" fallback erased the discard.
        return {
            Value: dim.defaultValue,
            Provenance: provenance === 'DiscardedCaller' ? 'DiscardedCaller' : 'Default',
        };
    }

    /**
     * Extension hook for deriving a `ServerDerived` dimension's value.
     *
     * The base implementation returns `undefined`; {@link ScopeDimensionResolver} overrides it to
     * execute the dimension's declared `expansionQueryID`. Returned values (other than `undefined`)
     * are validated against the dimension's declared `valueType` by {@link resolveByTrust}.
     */
    protected async deriveServerValue(
        _dim: ScopeSecondaryDimension,
        _input: DimensionResolutionInput
    ): Promise<SecondaryScopeValue | undefined> {
        return undefined;
    }

    /**
     * Meet a caller value against a SET-valued server bound.
     *
     * A scalar caller value is a MEMBERSHIP test — "pick one of the allowed values" — not equality
     * against the set. An earlier version compared the scalar to a stringified array and therefore
     * rejected every legitimate pick, which is why the two shapes are handled apart here.
     */
    protected meetAgainstSet(
        dim: ScopeSecondaryDimension,
        callerValue: SecondaryScopeValue,
        serverSet: string[],
        callerIsSet: boolean,
        widened: (detail: string) => ScopeDimensionError
    ): SecondaryScopeValue {
        const lower = (v: unknown) => String(v).toLowerCase();
        const allowed = new Set(serverSet.map(lower));

        if (!callerIsSet) {
            if (!allowed.has(lower(callerValue))) {
                throw widened(`'${String(callerValue)}' is not one of the ${allowed.size} allowed value(s)`);
            }
            return callerValue;
        }

        const intersection = (callerValue as string[]).filter((v) => allowed.has(lower(v)));
        if (!intersection.length) {
            // Bottom. Never fall back to the unrestricted bound: an empty value renders as a
            // REMOVED clause under the `{% if %}` idiom, which inverts narrowing into widening.
            throw new ScopeDimensionError(
                `Dimension "${dim.name}" narrowed to NOTHING — the caller's values lie entirely outside the ` +
                `server-derived bound "${dim.narrowingOf}". Refusing to search (never widen on a degenerate scope).`
            );
        }
        return intersection;
    }

    /** Enforce the declared grammar. A failure REJECTS — never coerce, never drop-and-continue. */
    protected validateGrammar(dim: ScopeSecondaryDimension, raw: SecondaryScopeValue): SecondaryScopeValue {
        const fail = (why: string): never => {
            throw new ScopeDimensionError(`Dimension "${dim.name}" failed its declared valueType '${dim.valueType}': ${why}`);
        };
        switch (dim.valueType) {
            case 'uuid':
                if (typeof raw !== 'string' || !UUID_RE.test(raw)) return fail(`not a uuid (${String(raw).substring(0, 40)})`);
                return raw;
            case 'uuid[]': {
                const arr = Array.isArray(raw) ? raw : fail('not an array');
                for (const v of arr) {
                    if (typeof v !== 'string' || !UUID_RE.test(v)) {
                        return fail(`array member is not a uuid (${String(v).substring(0, 40)})`);
                    }
                }
                return arr as string[];
            }
            case 'enum':
                if (typeof raw !== 'string') return fail('not a string');
                if (!dim.enumValues?.length) return fail('no enumValues declared');
                if (!dim.enumValues.includes(raw)) return fail(`'${raw}' is not one of ${dim.enumValues.join('|')}`);
                return raw;
            case 'int':
                if (typeof raw !== 'number' || !Number.isInteger(raw)) return fail('not an integer');
                return raw;
            case 'iso-date': {
                if (typeof raw !== 'string' || !IsStrictISODate(raw)) return fail('not a strict ISO-8601 date');
                return raw;
            }
            case 'bool':
                if (typeof raw !== 'boolean') return fail('not a boolean');
                return raw;
            case 'freetext':
            case undefined:
            default:
                return raw;
        }
    }

    /**
     * Lattice meet — a caller may only NARROW. `set` intersects; `scalar` must match exactly;
     * `opaque` forbids narrowing entirely.
     */
    protected meet(
        dim: ScopeSecondaryDimension,
        callerValue: SecondaryScopeValue,
        serverValue: SecondaryScopeValue | undefined
    ): SecondaryScopeValue {
        if (serverValue === undefined) return callerValue;
        if (dim.valueDomain === 'opaque') {
            throw new ScopeDimensionError(`Dimension "${dim.name}" has valueDomain 'opaque'; narrowingOf is not permitted.`);
        }

        // The lattice is chosen by the SHAPES of both sides, not by one declared domain. The
        // important case — and the one an earlier version got wrong — is a SCALAR caller value
        // narrowing a SET-valued server bound: that is a membership test ("pick one of the
        // allowed values"), not an equality test. Comparing a scalar against a stringified
        // array rejects every legitimate pick.
        const serverIsSet = Array.isArray(serverValue);
        const callerIsSet = Array.isArray(callerValue);
        const lower = (v: unknown) => String(v).toLowerCase();
        const widened = (detail: string) => new ScopeDimensionError(
            `Dimension "${dim.name}" would WIDEN rather than narrow the server-derived bound ` +
            `"${dim.narrowingOf}": ${detail}. Refusing to search.`
        );

        if (serverIsSet) {
            return this.meetAgainstSet(dim, callerValue, serverValue as string[], callerIsSet, widened);
        }

        // Server bound is a single value: the caller may only restate it.
        if (callerIsSet) {
            const distinct = new Set((callerValue as string[]).map(lower));
            if (distinct.size !== 1 || !distinct.has(lower(serverValue))) {
                throw widened(`a set that is not exactly ['${String(serverValue)}']`);
            }
            return serverValue;
        }
        if (lower(callerValue) !== lower(serverValue)) {
            throw widened(`'${String(callerValue)}' != '${String(serverValue)}'`);
        }
        return serverValue;
    }
}

/**
 * `ClassFactory` key shared by MJ's stock dimension resolver and any consumer override registered
 * against {@link ScopeDimensionResolverBase}.
 *
 * There is one active resolver per deployment, so a single shared key avoids the keyless
 * registration warning while keeping subclass ordering deterministic.
 */
export const SCOPE_DIMENSION_RESOLVER_KEY = 'ScopeDimensionResolver';

/**
 * Stock {@link ScopeDimensionResolverBase} implementation: derives `ServerDerived` dimensions by
 * executing the declared `expansionQueryID` with `(PrimaryScopeRecordID, UserID, AgentID, SkillID)`.
 */
@RegisterClass(ScopeDimensionResolverBase, SCOPE_DIMENSION_RESOLVER_KEY)
export class ScopeDimensionResolver extends ScopeDimensionResolverBase {
    /** Derive a ServerDerived value: an approved `MJ: Queries` row, else nothing. */
    protected override async deriveServerValue(
        dim: ScopeSecondaryDimension,
        input: DimensionResolutionInput
    ): Promise<SecondaryScopeValue | undefined> {
        if (!dim.expansionQueryID) return undefined;
        const result = await new RunQuery().RunQuery({
            QueryID: dim.expansionQueryID,
            Parameters: {
                PrimaryScopeRecordID: input.CallerContext?.PrimaryScopeRecordID ?? null,
                UserID: (input.ContextUser as unknown as { ID?: string })?.ID ?? null,
                AgentID: input.Principals?.AgentID ?? null,
                // A skill is a principal in the same sense an agent is (Phase D), so a scope can
                // derive a different bound depending on which skill is active — the mechanism
                // behind "invoking this skill changes the content".
                SkillID: input.Principals?.SkillID ?? null,
            },
        }, input.ContextUser);

        if (!result?.Success) {
            throw new ScopeDimensionError(
                `Expansion query for dimension "${dim.name}" failed: ${result?.ErrorMessage ?? 'unknown error'}. ` +
                `Refusing to search rather than proceeding without the bound.`
            );
        }
        const rows = (result.Results ?? []) as Array<Record<string, unknown>>;
        // Single-column projection convention: first column of each row.
        const values = rows
            .map((r) => { const v = Object.values(r)[0]; return typeof v === 'string' ? v : String(v ?? ''); })
            .filter((v) => v.length > 0);
        return dim.valueType === 'uuid' ? values[0] : values;
    }
}

/** Module-private fallback so callers cannot bypass registered overrides via an exported constant. */
const defaultScopeDimensionResolver = new ScopeDimensionResolver();

/**
 * The resolver to use — a consumer's registered subclass if there is one, otherwise MJ's own.
 *
 * Resolved per call via `TryCreateInstance` rather than cached at module load, so a registration
 * made during application startup is never missed due to import order and an unregistered base
 * class never yields a hollow instance. Construction is trivial and the class is stateless.
 */
export function GetScopeDimensionResolver(): ScopeDimensionResolverBase {
    const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<ScopeDimensionResolverBase>(
        ScopeDimensionResolverBase,
        SCOPE_DIMENSION_RESOLVER_KEY,
    );
    return resolution.Resolved && resolution.Instance
        ? resolution.Instance
        : defaultScopeDimensionResolver;
}
