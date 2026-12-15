/**
 * Portable filter JSON — MJ's own filter tree, the format User Views persist as FilterState.
 * This module is the single definition of that shape; UI packages import it rather than
 * redeclaring it.
 *
 * When a field contains a dot, the first segment is a source key (`BillToOrganization.Type`).
 * Bare names are the legacy single-entity form (`Type`).
 *
 * This file is the data shape and pure helpers. Evaluation, summary, and construction live on
 * {@link CompositeFilter}; SQL compilation lives on `CompositeFilterSQLCompiler`.
 */

import { ResolveContextToken } from '../contextTokens';

export type FilterOperator =
    | 'eq'
    | 'neq'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'contains'
    | 'doesnotcontain'
    | 'startswith'
    | 'endswith'
    | 'isnull'
    | 'isnotnull'
    | 'isempty'
    | 'isnotempty'
    | 'in'
    | 'notin'
    | 'between';

export type FilterLogic = 'and' | 'or';

/** Quantifier for related-entity and list-membership existence predicates. */
export type RelatedFilterQuantifier = 'any' | 'none';

/**
 * Portable relationship reference resolved against entity metadata by natural names
 * (never `EntityRelationship.ID` or raw `Entity.ID`, which vary across environments).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type RelatedFilterReference =
    | {
          /** Reverse 1:N / IS-A link: `relatedEntity.<joinField> = parent.<entityKeyField ?? PK>`. */
          kind: 'reverse';
          relatedEntity: string;
          joinField: string;
          entityKeyField?: string;
      }
    | {
          /** Forward N:1 link (including `IsSoftForeignKey`): `current.<field> = relatedEntity.<RelatedEntityFieldName>`. */
          kind: 'forward';
          field: string;
          relatedEntity?: string;
      }
    | {
          /** Polymorphic reverse link via `EntityField.EntityIDFieldName`. */
          kind: 'polymorphic';
          relatedEntity: string;
          recordIdField: string;
      };

/**
 * Existence predicate on a related entity (`EXISTS` / `NOT EXISTS`). All conditions inside
 * `where` bind to the same related row; multi-hop paths compose by nesting inside `where.filters`.
 *
 * Intentionally carries no top-level `logic`, `filters`, or `field` so unmodified older SQL
 * compilers fail closed instead of misinterpreting the node as a plain group.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface RelatedFilterDescriptor {
    related: RelatedFilterReference;
    quantifier: RelatedFilterQuantifier;
    where: CompositeFilterDescriptor;
}

/** Reference to an `MJ: Lists` record validated at compile time against the root entity's `EntityID`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ListFilterReference {
    listId: string;
}

/**
 * Structured list inclusion (`quantifier: 'any'`) or exclusion (`quantifier: 'none'`) predicate.
 * Intentionally carries no top-level `logic`, `filters`, or `field` so unmodified older SQL
 * compilers fail closed.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ListFilterDescriptor {
    list: ListFilterReference;
    quantifier: RelatedFilterQuantifier;
}

export type RelativeDateDirection = 'last' | 'next';
export type RelativeDateUnit = 'days';

/**
 * Typed rolling-date value for `Date` fields. Resolved in TypeScript from a single clock
 * instant (`now`) and IANA time zone (matching `Context.Today`; defaults to `'UTC'`) per
 * query or evaluation (never via SQL dialect date functions).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface RelativeDateValue {
    relative: RelativeDateDirection;
    amount: number;
    unit: RelativeDateUnit;
}

/** Upper bound on rolling-date day windows (~10 years) to reject malformed/extreme offsets. */
export const MAX_RELATIVE_DATE_DAYS = 3650;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilterDescriptor {
    field: string;
    operator: FilterOperator;
    value: unknown;
}

export type FilterNode =
    | FilterDescriptor
    | CompositeFilterDescriptor
    | RelatedFilterDescriptor
    | ListFilterDescriptor;

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CompositeFilterDescriptor {
    logic: FilterLogic;
    filters: FilterNode[];
}

export type ListFilterErrorCode =
    | 'LIST_NOT_FOUND'
    | 'LIST_ENTITY_MISMATCH'
    | 'LIST_PERMISSION_DENIED'
    | 'LIST_COMPOSITE_PK_UNSUPPORTED'
    | 'LIST_VALIDATOR_REQUIRED'
    | 'LIST_CONTEXT_MISSING';

/**
 * Named fail-closed error thrown when a {@link ListFilterDescriptor} references a missing,
 * deleted, wrong-entity, unreadable, or unvalidated list (for both `'any'` and `'none'`).
 */
export class ListFilterError extends Error {
    public readonly Code: ListFilterErrorCode;
    public readonly ListID: string;

    constructor(code: ListFilterErrorCode, listId: string, message: string) {
        super(message);
        this.name = 'ListFilterError';
        this.Code = code;
        this.ListID = listId;
    }
}

export function IsCompositeFilter(
    filter: FilterNode | null | undefined,
): filter is CompositeFilterDescriptor {
    return filter != null && typeof filter === 'object' && 'logic' in filter && 'filters' in filter;
}

export function IsSimpleFilter(
    filter: FilterNode | null | undefined,
): filter is FilterDescriptor {
    return filter != null && typeof filter === 'object' && 'field' in filter && 'operator' in filter;
}

export function IsRelatedFilter(
    filter: FilterNode | null | undefined,
): filter is RelatedFilterDescriptor {
    return (
        filter != null &&
        typeof filter === 'object' &&
        'related' in filter &&
        'quantifier' in filter &&
        'where' in filter
    );
}

export function IsListFilter(
    filter: FilterNode | null | undefined,
): filter is ListFilterDescriptor {
    return (
        filter != null &&
        typeof filter === 'object' &&
        'list' in filter &&
        'quantifier' in filter &&
        !('where' in filter)
    );
}

export function IsRelativeDateValue(value: unknown): value is RelativeDateValue {
    if (value == null || typeof value !== 'object' || value instanceof Date || Array.isArray(value)) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    return (
        (candidate['relative'] === 'last' || candidate['relative'] === 'next') &&
        typeof candidate['amount'] === 'number' &&
        Number.isInteger(candidate['amount']) &&
        candidate['amount'] >= 1 &&
        candidate['amount'] <= MAX_RELATIVE_DATE_DAYS &&
        candidate['unit'] === 'days'
    );
}

let cachedZoneCalendarDay: {
    timeZone: string;
    utcMinute: number;
    year: number;
    month: number;
    day: number;
} | null = null;

/**
 * Resolves a {@link RelativeDateValue} to a calendar-day start (`00:00:00.000Z`) anchor
 * relative to `now` (defaults to `new Date()`) in `timeZone` (defaults to `'UTC'`, matching
 * `Context.Today` via {@link ResolveContextToken}). Validates bounds and time zone fail-closed.
 */
export function ResolveRelativeDateValue(
    value: RelativeDateValue,
    now: Date = new Date(),
    timeZone?: string,
): Date {
    if (!IsRelativeDateValue(value)) {
        throw new Error(
            `Invalid RelativeDateValue: expected { relative: 'last'|'next', amount: 1..${MAX_RELATIVE_DATE_DAYS}, unit: 'days' }.`,
        );
    }
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
        throw new Error('Invalid reference clock Date supplied to ResolveRelativeDateValue.');
    }
    const offset = value.relative === 'last' ? -value.amount : value.amount;

    // Fast path for UTC / omitted zone: pure integer Date.UTC math with zero Intl formatter overhead.
    if (timeZone === undefined || timeZone === 'UTC') {
        return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
    }

    // Real IANA zone: resolve today's calendar day via Context.Today and memoize per (timeZone, UTC minute).
    // A zone's calendar date cannot change within one UTC minute (offsets and DST transitions are whole minutes),
    // and invalid zones throw inside ResolveContextToken before updating the cache.
    const utcMinute = Math.floor(now.getTime() / 60_000);
    if (
        cachedZoneCalendarDay &&
        cachedZoneCalendarDay.timeZone === timeZone &&
        cachedZoneCalendarDay.utcMinute === utcMinute
    ) {
        return new Date(
            Date.UTC(cachedZoneCalendarDay.year, cachedZoneCalendarDay.month - 1, cachedZoneCalendarDay.day + offset),
        );
    }

    const todayStr = ResolveContextToken('Context.Today', undefined, { Now: now, TimeZone: timeZone });
    const [yearStr, monthStr, dayStr] = todayStr.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    cachedZoneCalendarDay = { timeZone, utcMinute, year, month, day };
    return new Date(Date.UTC(year, month - 1, day + offset));
}

/**
 * Deterministic in-memory `FilterEvalContext` key derived from a {@link RelatedFilterReference}
 * so user-persisted filter JSON never needs an in-memory-only property.
 */
export function RelatedFilterContextKey(ref: RelatedFilterReference): string {
    switch (ref.kind) {
        case 'reverse': {
            const base = `reverse:${ref.relatedEntity.trim()}:${ref.joinField.trim()}`;
            return ref.entityKeyField?.trim() ? `${base}:${ref.entityKeyField.trim()}` : base;
        }
        case 'forward': {
            const base = `forward:${ref.field.trim()}`;
            return ref.relatedEntity?.trim() ? `${base}:${ref.relatedEntity.trim()}` : base;
        }
        case 'polymorphic':
            return `polymorphic:${ref.relatedEntity.trim()}:${ref.recordIdField.trim()}`;
    }
}

function unwrapFilterForInspection(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): FilterNode | null {
    if (node == null) return null;
    if (typeof node === 'object' && 'ToDescriptor' in node && typeof node.ToDescriptor === 'function') {
        return node.ToDescriptor();
    }
    return node as FilterNode;
}

/** Recursively tests whether `node` contains any {@link RelatedFilterDescriptor}. */
export function HasRelatedFilters(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): boolean {
    const target = unwrapFilterForInspection(node);
    if (!target) return false;
    if (IsRelatedFilter(target)) return true;
    if (IsCompositeFilter(target)) {
        return (target.filters ?? []).some((child) => HasRelatedFilters(child));
    }
    return false;
}

/** Recursively tests whether `node` contains any {@link ListFilterDescriptor}. */
export function HasListFilters(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): boolean {
    const target = unwrapFilterForInspection(node);
    if (!target) return false;
    if (IsListFilter(target)) return true;
    if (IsRelatedFilter(target)) return HasListFilters(target.where);
    if (IsCompositeFilter(target)) {
        return (target.filters ?? []).some((child) => HasListFilters(child));
    }
    return false;
}

function valueContainsRelativeDate(value: unknown): boolean {
    if (IsRelativeDateValue(value)) return true;
    if (Array.isArray(value)) {
        return value.some((item) => IsRelativeDateValue(item));
    }
    return false;
}

/** Recursively tests whether `node` contains any {@link RelativeDateValue}. */
export function HasRelativeDateValues(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): boolean {
    const target = unwrapFilterForInspection(node);
    if (!target) return false;
    if (IsSimpleFilter(target)) return valueContainsRelativeDate(target.value);
    if (IsRelatedFilter(target)) return HasRelativeDateValues(target.where);
    if (IsCompositeFilter(target)) {
        return (target.filters ?? []).some((child) => HasRelativeDateValues(child));
    }
    return false;
}

/**
 * Single unified predicate identifying structured filters that require runtime parameterized
 * compilation (never static literal `WhereClause` SQL and never root-only SmartCache reuse).
 */
export function RequiresRuntimeFilterCompilation(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): boolean {
    return HasRelatedFilters(node) || HasRelativeDateValues(node) || HasListFilters(node);
}

/**
 * Minimal User View shape needed to check whether a saved view's `FilterState` must be compiled
 * at runtime rather than executed via its static `WhereClause`.
 */
export interface RuntimeFilterUserViewLike {
    CustomWhereClause?: unknown;
    SmartFilterEnabled?: unknown;
    FilterState?: unknown;
}

/**
 * Parses a saved User View's `FilterState` and returns the root {@link FilterNode} when the view
 * requires runtime parameterized compilation (related hops, list memberships, or rolling dates).
 *
 * Returns `null` when `view` is absent, uses `CustomWhereClause` or `SmartFilterEnabled`, has a
 * blank/malformed `FilterState`, or uses only static single-entity filters. Uses a lossless
 * pre-parse guard (checking for any runtime token OR backslash escape such as `\\u0072elated`)
 * to skip `JSON.parse` on hot legacy paths.
 */
export function ParseRuntimeCompiledUserViewFilter(
    view: RuntimeFilterUserViewLike | null | undefined,
): FilterNode | null {
    if (!view || view.CustomWhereClause || view.SmartFilterEnabled) {
        return null;
    }
    if (typeof view.FilterState !== 'string') {
        return null;
    }
    const raw = view.FilterState.trim();
    if (raw.length === 0) {
        return null;
    }
    if (!raw.includes('\\') && !raw.includes('"related"') && !raw.includes('"list"') && !raw.includes('"relative"')) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as FilterNode;
        return RequiresRuntimeFilterCompilation(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Returns `true` when a saved User View must be compiled at runtime from `FilterState` rather
 * than executed via its stored `WhereClause`.
 */
export function UserViewRequiresRuntimeFilterCompilation(
    view: RuntimeFilterUserViewLike | null | undefined,
): boolean {
    return ParseRuntimeCompiledUserViewFilter(view) !== null;
}

/** Collects every `listId` referenced by {@link ListFilterDescriptor} nodes in `node`. */
export function CollectListFilterIds(
    node: FilterNode | { ToDescriptor(): CompositeFilterDescriptor } | null | undefined,
): string[] {
    const out: string[] = [];
    const visit = (current: FilterNode | null | undefined): void => {
        if (!current) return;
        if (IsListFilter(current)) {
            if (typeof current.list?.listId === 'string' && current.list.listId.trim().length > 0) {
                out.push(current.list.listId.trim());
            }
            return;
        }
        if (IsRelatedFilter(current)) {
            visit(current.where);
            return;
        }
        if (IsCompositeFilter(current)) {
            for (const child of current.filters ?? []) {
                visit(child);
            }
        }
    };
    visit(unwrapFilterForInspection(node));
    return out;
}

/** First segment before `.` is the source; the rest is the field. Bare names have source null. */
export function ParseFilterField(field: string): { Source: string | null; Name: string } {
    const raw = (field ?? '').trim();
    const dot = raw.indexOf('.');
    if (dot <= 0 || dot === raw.length - 1) {
        return { Source: null, Name: raw };
    }
    return { Source: raw.slice(0, dot), Name: raw.slice(dot + 1) };
}

/** Always writes `source.name`. Callers that still use a flat field list omit this and store a bare name. */
export function FormatFilterField(source: string, name: string): string {
    return `${source}.${name}`;
}
