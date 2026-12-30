import { EscapeSQLString, IsValidUUID, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { IMetadataProvider, IRunViewProvider, RunViewResult } from '../generic/interfaces';
import { UserInfo } from '../generic/securityInfo';
import { MarkClientSafeRefusal } from '../generic/entityInfo';
import { BaseEntity } from '../generic/baseEntity';
import { PlatformSQL, IsPlatformSQL } from '../generic/platformSQL';
import { CompositeKey } from '../generic/compositeKey';
import type { CacheChangedEvent } from '../generic/localCacheManager';
import { IsExplicitBaseViewOverride } from '../generic/alternateBaseViews';
import { ViewPropertyValues, ViewPropertyValuesKey } from './viewProperties';
import type { CompositeFilter } from '../generic/filters/compositeFilter';
import type { CompositeFilterDescriptor } from '../generic/filters/filter.types';
import { CanonicalCompositeFilterKey } from '../generic/filters/compositeFilterSQL';

/**
 * Reason codes for {@link AfterKeyNotSupportedError}. Use these to make caller
 * fallback logic explicit (e.g., "if reason is CompositePK, fall back to OFFSET pagination").
 */
export type AfterKeyNotSupportedReason =
    | 'CompositePK'             // Entity has > 1 PK column
    | 'UnsupportedPKType'       // PK column type is not in the orderable allowlist
    | 'IncompatibleOrderBy'     // OrderBy references columns other than the PK
    | 'StartRowConflict'        // AfterKey was combined with StartRow
    | 'AfterKeyShape';          // AfterKey CompositeKey doesn't match the entity's PK shape

/**
 * Thrown by {@link RunView} / RunViews when `AfterKey` is provided but cannot be honored.
 *
 * See the keyset-pagination guide for caller patterns. The most common case is `CompositePK`:
 * an entity with a composite primary key cannot use keyset pagination in v1 — callers should
 * either iterate with OFFSET-based `StartRow` (acceptable for small result sets) or restructure
 * the workload around a single-PK projection.
 *
 * @since v5.x
 */
export class AfterKeyNotSupportedError extends Error {
    constructor(
        public readonly EntityName: string,
        public readonly Reason: AfterKeyNotSupportedReason,
        message: string
    ) {
        super(message);
        this.name = 'AfterKeyNotSupportedError';
        MarkClientSafeRefusal(this);
    }
}

/**
 * Orderable SQL types that can be used as the primary key column for keyset pagination.
 *
 * Excludes types where `WHERE pk > @last` is either unsupported or semantically meaningless
 * (`xml`, `sql_variant`, large binary types, etc.). In practice every reasonable primary key
 * type is on this list — this is defensive against exotic future PKs, not a real constraint
 * for any standard MJ entity.
 *
 * Case-insensitive comparison via the helper {@link IsKeysetPaginationOrderableType}.
 */
export const KEYSET_PAGINATION_ORDERABLE_PK_TYPES: ReadonlyArray<string> = [
    'uniqueidentifier',
    'int', 'bigint', 'smallint', 'tinyint',
    'decimal', 'numeric', 'money', 'smallmoney',
    'float', 'real', 'double precision',
    'char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext',
    'date', 'datetime', 'datetime2', 'datetimeoffset', 'smalldatetime', 'time',
    'bit',
    // PostgreSQL native names that may appear in EntityField.Type when running on PG
    'uuid', 'integer', 'bigserial', 'serial', 'numeric', 'character varying', 'character', 'timestamp', 'timestamp with time zone', 'timestamp without time zone', 'boolean'
];

/**
 * Returns true if the given SQL type name is acceptable as a keyset-pagination PK column.
 * Comparison is case-insensitive and trims any precision/scale parens (e.g. `nvarchar(255)` → `nvarchar`).
 */
export function IsKeysetPaginationOrderableType(sqlTypeName: string | null | undefined): boolean {
    if (!sqlTypeName) return false;
    return KEYSET_PAGINATION_ORDERABLE_PK_TYPES.includes(SqlTypeBaseName(sqlTypeName));
}

/**
 * A SQL type name without its trailing parameter list, trimmed and lower-cased:
 * `NVARCHAR(255)` → `nvarchar`, `decimal(10, 2)` → `decimal`, `int` → `int`.
 *
 * Returns what `type.replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase()` returned, but by index:
 * that regex retries from every `(`, which is quadratic on a value holding many of them.
 */
export function SqlTypeBaseName(sqlTypeName: string): string {
    const trimmed = sqlTypeName.trimEnd();
    const close = trimmed.length - 1;
    if (close >= 0 && trimmed[close] === ')') {
        // The regex's `\(` matched the first `(` after the last earlier `)`.
        const open = trimmed.indexOf('(', trimmed.lastIndexOf(')', close - 1) + 1);
        if (open !== -1 && open < close) {
            return trimmed.substring(0, open).trim().toLowerCase();
        }
    }
    return trimmed.trim().toLowerCase();
}

/**
 * Single aggregate expression to compute alongside the main view query.
 * Aggregates run in parallel with the row data query and are NOT affected by pagination.
 */
export interface AggregateExpression {
    /**
     * SQL expression for the aggregate.
     * Examples:
     *   - "SUM(OrderTotal)"
     *   - "AVG(Price)"
     *   - "COUNT(*)"
     *   - "MAX(CreatedAt)"
     *   - "SUM(Quantity * Price * (1 - Discount/100))"
     */
    expression: string;

    /**
     * Optional alias for the result (used in error messages and debugging).
     * If not provided, defaults to the expression itself.
     */
    alias?: string;
}

/**
 * Telemetry controls attached to a {@link RunViewParams}. See {@link RunViewParams.Telemetry}.
 */
export interface RunViewTelemetryOptions {
    /**
     * When true, this view is exempt from the telemetry optimization/redundancy analyzers — it will
     * not produce, nor count toward, `Duplicate RunView` / `Entity Already in Engine` /
     * `Sequential Queries` / `Multiple Calls` warnings. Use for queries that are intentionally
     * separate or that deliberately read fresh/volatile state instead of a cached engine copy.
     * Timing/stat telemetry is still recorded.
     */
    Exempt?: boolean;
    /**
     * Optional human-readable justification for the exemption. Recorded with the telemetry event and
     * emitted in verbose telemetry logging so the intent is auditable (e.g. why a cache was bypassed).
     */
    Reason?: string;
}

/**
 * Allowed scalar value types for a bound parameter in {@link RunViewParams.Parameters}.
 */
export type RunViewParameterScalar = string | number | boolean | Date | null;

/**
 * Allowed value for a bound parameter in {@link RunViewParams.Parameters}:
 * a scalar value, or a non-empty array of scalars (expanded to comma-separated bound placeholders for `IN (@list)`).
 */
export type RunViewParameterValue = RunViewParameterScalar | readonly RunViewParameterScalar[];

/**
 * Map of named parameter values (`@paramName` in {@link RunViewParams.ExtraFilter}, keyed without the leading `@`).
 */
export type RunViewParameters = Record<string, RunViewParameterValue>;

type CanonicalParameterScalar = string | number | boolean | null | { readonly $date: string };
type CanonicalParameterValue = CanonicalParameterScalar | readonly CanonicalParameterScalar[];

function normalizeParameterScalar(value: RunViewParameterScalar): CanonicalParameterScalar {
    if (value instanceof Date) {
        return { $date: value.toISOString() };
    }
    return value;
}

function normalizeParameterValue(value: RunViewParameterValue): CanonicalParameterValue {
    if (Array.isArray(value)) {
        return value.map((item: RunViewParameterScalar) => normalizeParameterScalar(item));
    }
    return normalizeParameterScalar(value as RunViewParameterScalar);
}

/**
 * Validates and normalizes a {@link RunViewParameters} map, stripping any leading `@` from
 * parameter keys and rejecting non-plain objects, prototype-pollution keys (`__proto__`,
 * `constructor`, `prototype`), invalid parameter identifiers, duplicate keys after `@`-stripping
 * (e.g. `{ status: 'A', '@status': 'B' }`), empty arrays, non-finite numbers, invalid Dates,
 * and unsupported value types.
 *
 * Returns a `Map<string, RunViewParameterValue>` keyed by normalized parameter name (without `@`).
 */
export function NormalizeRunViewParameters(
    parameters: RunViewParameters | undefined | null,
): Map<string, RunViewParameterValue> {
    const normalized = new Map<string, RunViewParameterValue>();
    if (parameters === undefined || parameters === null) {
        return normalized;
    }
    if (typeof parameters !== 'object' || Array.isArray(parameters)) {
        throw new Error(
            'Invalid RunViewParams.Parameters: expected a plain object mapping parameter names to scalar or scalar-array values.',
        );
    }
    const proto = Object.getPrototypeOf(parameters);
    if (proto !== null && proto !== Object.prototype) {
        throw new Error('Invalid RunViewParams.Parameters: expected a plain object.');
    }

    const validateScalar = (paramName: string, value: RunViewParameterScalar): RunViewParameterScalar => {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') {
            return value;
        }
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
                throw new Error(`Invalid RunView parameter '@${paramName}': numeric parameter values must be finite numbers.`);
            }
            return value;
        }
        if (value instanceof Date) {
            if (Number.isNaN(value.getTime())) {
                throw new Error(`Invalid RunView parameter '@${paramName}': Date parameter value is invalid.`);
            }
            return value;
        }
        throw new Error(`Invalid RunView parameter '@${paramName}': unsupported value type '${typeof value}'.`);
    };

    const seenKeys = new Set<string>();
    for (const rawKey of Object.getOwnPropertyNames(parameters)) {
        if (rawKey === '__proto__' || rawKey === 'constructor' || rawKey === 'prototype') {
            throw new Error(`Invalid RunView parameter name '${rawKey}'.`);
        }
        const cleanKey = rawKey.startsWith('@') ? rawKey.slice(1) : rawKey;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanKey)) {
            throw new Error(
                `Invalid RunView parameter name '${rawKey}': parameter names must match @[A-Za-z_][A-Za-z0-9_]*.`,
            );
        }
        if (cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') {
            throw new Error(`Invalid RunView parameter name '${rawKey}'.`);
        }
        if (seenKeys.has(cleanKey)) {
            throw new Error(`Duplicate RunView parameter name '@${cleanKey}'.`);
        }
        seenKeys.add(cleanKey);

        const rawVal = parameters[rawKey];
        if (rawVal === undefined) {
            continue;
        }
        if (Array.isArray(rawVal)) {
            if (rawVal.length === 0) {
                throw new Error(`RunView parameter '@${cleanKey}' cannot be an empty array.`);
            }
            normalized.set(
                cleanKey,
                rawVal.map((item: RunViewParameterScalar) => validateScalar(cleanKey, item)),
            );
        } else {
            normalized.set(cleanKey, validateScalar(cleanKey, rawVal as RunViewParameterScalar));
        }
    }

    return normalized;
}

/**
 * Extracts the set of valid normalized parameter names (without leading `@`) from a
 * {@link RunViewParameters} map without throwing on malformed entries. Used by
 * {@link FieldSecuritySQLGate} when screening `ExtraFilter` before parameter binding runs.
 */
export function ExtractRunViewParameterNames(
    parameters: RunViewParameters | undefined | null,
): ReadonlySet<string> {
    const names = new Set<string>();
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
        return names;
    }
    for (const rawKey of Object.keys(parameters)) {
        if (parameters[rawKey] === undefined) continue;
        const cleanKey = rawKey.startsWith('@') ? rawKey.slice(1) : rawKey;
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanKey)) {
            names.add(cleanKey);
        }
    }
    return names;
}

/**
 * Produces a deterministic, pipe-safe canonical string for {@link RunViewParams.Parameters}
 * suitable for cache fingerprinting and {@link RunViewParams.Equals}.
 * Returns `''` when `parameters` is undefined, null, or contains no defined keys.
 */
export function RunViewParametersKey(parameters?: RunViewParameters | null): string {
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
        return '';
    }
    const keys = Object.keys(parameters)
        .filter((k) => parameters[k] !== undefined)
        .sort((a, b) => {
            const na = a.startsWith('@') ? a.slice(1) : a;
            const nb = b.startsWith('@') ? b.slice(1) : b;
            return na.localeCompare(nb);
        });
    if (keys.length === 0) {
        return '';
    }
    const entries: [string, CanonicalParameterValue][] = keys.map((k) => {
        const normalizedKey = k.startsWith('@') ? k.slice(1) : k;
        return [normalizedKey, normalizeParameterValue(parameters[k])];
    });
    // Escape '|' as \u007c so parameter string values containing '|' never split pipe-delimited cache fingerprints.
    return JSON.stringify(entries).replace(/\|/g, '\\u007c');
}

/**
 * `RunViewParams` fields only server code may set. A transport that builds run params from a
 * client's request body (the REST endpoint) removes these before running the view, so a client
 * cannot choose them. GraphQL run inputs never carry them in the first place.
 */
export const SERVER_ONLY_RUN_VIEW_PARAMS: ReadonlyArray<keyof RunViewParams> = [
    'TimeZone',
    'ServerProperties',
    'PreserveRestrictedApiCiphertext',
    'PreserveAllCiphertext',
    'ReadOnlyColumnarResult',
];

/** A copy of client-supplied run params without the {@link SERVER_ONLY_RUN_VIEW_PARAMS} fields. */
export function StripServerOnlyRunViewParams(params: RunViewParams): RunViewParams {
    const copy: RunViewParams = { ...params };
    for (const key of SERVER_ONLY_RUN_VIEW_PARAMS) {
        delete copy[key];
    }
    return copy;
}

/**
 * Parameters for running either a stored or dynamic view.
 * A stored view is a view that is saved in the database and can be run either by ID or Name.
 * A dynamic view is one that is not stored in the database and you provide parameters to return data as
 * desired programatically.
 *
 * This class is fully backward compatible with object literal syntax - you can still use:
 * `{ EntityName: 'Users', ExtraFilter: 'Active=1' }` and it will work as expected.
 */
export class RunViewParams {
    /**
     * optional - ID of the UserView record to run, if provided, ViewName is ignored
     */
    ViewID?: string;
    /**
     * optional - Name of the UserView record to run, if you are using this, make sure to use a naming convention
     * so that your view names are unique. For example use a prefix like __Entity_View_ etc so that you're
     * likely to have a single result. If more than one view is available that matches a provided view name an
     * exception will be thrown.
     */
    ViewName?: string;
    /**
     * optional - this is the loaded instance of the BaseEntity (UserViewEntityComplete or a subclass of it).
     * This is the preferred parameter to use IF you already have a view entity object loaded up in your code
     * becuase by passing this in, the RunView() method doesn't have to lookup all the metadata for the view and it is faster.
     * If you provide ViewEntity, ViewID/ViewName are ignored.
     */
    ViewEntity?: BaseEntity;
    /**
     * optional - this is only used if ViewID/ViewName/ViewEntity are not provided, it is used for
     * Dynamic Views in combination with the optional ExtraFilter
     */
    EntityName?: string;
    /**
     * optional - choose the live source-of-truth vs the materialized snapshot, for entities that have a
     * base-view materialization (an `MJ: Materialized Results` row with `SourceType='EntityBaseView'`).
     * Defaults to `'Live'`. When `'Materialized'`, the read is routed to the materialized wrapper view
     * (`materialized_vw<Name>`) instead of the entity's live base view — RLS, paging, and field selection
     * apply identically because it's the same entity/shape. Choosing the snapshot is an explicit caller
     * decision (never silent). No effect on entities that have no base-view materialization (the wrapper
     * view won't exist). The enum (vs. a bare boolean) leaves room for future modes without a breaking change.
     */
    DataSource?: 'Live' | 'Materialized';
    /**
     * optional - semantic `Name` of a registered `EntityAlternateBaseView` on the target entity
     * (for example, `'Active'` or `'Open'`).
     *
     * When set, `RunView` routes the read (and any parallel aggregate or count query) against the
     * alternate view's physical SQL view (`EntityAlternateBaseView.ViewName` in `EffectiveSchemaName`)
     * instead of `entity.BaseView`.
     *
     * **Precedence & Composition:**
     * - Explicit `params.AlternateBaseView` overrides any `AlternateBaseView` pinned inside a saved
     *   `UserView.DisplayState` JSON.
     * - Mutually exclusive with `DataSource: 'Materialized'` (throws a descriptive error when combined).
     * - Entity `CanRead`, Row-Level Security (RLS), and Field-Level Security (FLS) apply identically
     *   on top of the alternate base view.
     */
    AlternateBaseView?: string;
    /**
     * An optional SQL WHERE clause that you can add to the existing filters on a stored view. For dynamic views, you can either
     * run a view without a filter (if the entity definition allows it with AllowAllRowsAPI=1) or filter with any valid SQL WHERE clause.
     *
     * Accepts either a plain string (backward compatible) or a PlatformSQL object for multi-platform support.
     * When a PlatformSQL object is provided, the appropriate platform-specific SQL is resolved automatically
     * before the query is executed.
     */
    ExtraFilter?: string | PlatformSQL;
    /**
     * Structured filter, ANDed with {@link ExtraFilter} when both are set. Compiled to parameterized
     * SQL by the provider; never interpolated. Field names are validated against the entity and its
     * field-level security; an unknown or unreadable field is refused.
     */
    Filter?: CompositeFilterDescriptor | CompositeFilter;
    /**
     * Optional map of named bind parameters referenced as `@paramName` in {@link ExtraFilter}.
     * Keys omit the leading `@` (an optional `@` prefix is normalized).
     *
     * Each parameter value may be a scalar (`string | number | boolean | Date | null`) or a non-empty
     * array of scalars (expanded to comma-separated bound placeholders for `IN (@list)` predicates).
     * Bound via dialect-native placeholders (`@p0` on SQL Server, `$1` on PostgreSQL) and included in
     * result-cache fingerprints and {@link RunViewParams.Equals}.
     */
    Parameters?: RunViewParameters;
    /**
     * An optional SQL ORDER BY clause that you can use for dynamic views, as well as to OVERRIDE the stored view's sorting order.
     *
     * Accepts either a plain string (backward compatible) or a PlatformSQL object for multi-platform support.
     * When a PlatformSQL object is provided, the appropriate platform-specific SQL is resolved automatically
     * before the query is executed.
     */
    OrderBy?: string | PlatformSQL;
    /**
     * An optional array of field names that you want returned. The RunView() function will always return ID so you don't need to ask for that. If you leave this null then
     * for a dynamic view all fields are returned, and for stored views, the fields stored in it view configuration are returned.
      */
    Fields?: string[];
    /**
     * optional - string that represents a user "search" - typically from a text search option in a UI somewhere. This field is then used in the view filtering to search whichever fields are configured to be included in search in the Entity Fields definition.
     * Search String is combined with the stored view filters as well as ExtraFilter with an AND.
     */
    UserSearchString?: string;
    /**
     * optional - if provided, records that were returned in the specified UserViewRunID will NOT be allowed in the result set.
     * This is useful if you want to run a particular view over time and exclude a specific prior run's resulting data set. If you
     * want to exclude ALL data returned from ALL prior runs, use the ExcludeDataFromAllPriorViewRuns property instead.
     */
    ExcludeUserViewRunID?: string;
    /**
     * optional - if set to true, the resulting data will filter out ANY records that were ever returned by this view, when the SaveViewResults property was set to true.
     * This is useful if you want to run a particular view over time and make sure the results returned each time are new to the view.
     */
    ExcludeDataFromAllPriorViewRuns?: boolean;
    /**
     * optional - if you are providing the optional ExcludeUserViewRunID property, you can also optionally provide
     * this filter which will negate the specific list of record IDs that are excluded by the ExcludeUserViewRunID property.
     * This can be useful if you want to ensure a certain class of data is always allowed into your view and not filtered out
     * by a prior view run.
     *
     */
    OverrideExcludeFilter?: string;
    /**
     * optional - if set to true, the LIST OF ID values from the view run will be stored in the User View Runs entity and the
     * newly created UserViewRun.ID value will be returned in the RunViewResult that the RunView() function sends back to ya.
     */
    SaveViewResults?: boolean;
    /**
     * optional - if set to true, if there IS any UserViewMaxRows property set for the entity in question, it will be IGNORED. This is useful in scenarios where you
     * want to programmatically run a view and get ALL the data back, regardless of the MaxRows setting on the entity.
     */
    IgnoreMaxRows?: boolean;
    /**
     * optional - if provided, and if IgnoreMaxRows = false, this value will be used to constrain the total # of rows returned by the view. If this is not provided, either the default settings at the entity-level will be used, or if the entity has no UserViewMaxRows setting, all rows will be returned that match any filter, if provided.
     *
     * `TotalRowCount` with `MaxRows`: when the page comes back full, a second query counts the
     * matching rows, whatever the limit. A caller that only reads `Results`, such as a single-row
     * lookup, should pass `SkipTotalRowCount: true` to avoid paying for that count.
     */
    MaxRows?: number;
    /**
     * optional - when true, the provider skips the EXTRA count query it would otherwise run to
     * populate `TotalRowCount` when the returned page comes back exactly full
     * (`Results.length === MaxRows`). That fallback count is a second, sequential round trip after
     * the data query — and for a single-row existence/lookup read (`MaxRows: 1`) it fires on every
     * HIT, so a hot lookup path pays double round trips to compute a total it never reads. Set
     * this on reads that only consume `Results`. Ignored for `ResultType: 'count_only'`, whose
     * entire point is the count.
     *
     * Scope: it also suppresses the up-front count a PAGINATED read (`StartRow` with `MaxRows`)
     * runs, so a paginated caller that needs "1-100 of N" must leave it unset.
     *
     * With the flag, `TotalRowCount` is always `undefined`, even on a page that was not full, so
     * a read of it fails the same way on every data size instead of working only until the data
     * grows. A caller that needs a total must not pass the flag. Calls with and without it get
     * separate cache slots, since their `TotalRowCount` differs.
     */
    SkipTotalRowCount?: boolean;
    /**
     * optional - if provided, this value will be used to offset the rows returned.
     *
     * **Note on deep pagination**: `StartRow` is implemented via SQL `OFFSET` semantics,
     * which is O(N) in the offset value — early pages are fine, but deep pages (offset
     * in the tens or hundreds of thousands) get progressively slower because the server
     * has to enumerate and discard the skipped rows.
     *
     * For background jobs and bulk processing that iterate through entire tables, prefer
     * {@link AfterKey} (keyset / seek pagination), which stays O(log N) regardless of depth.
     * UI grid pagination (a few hundred pages at most) is fine to keep on `StartRow`.
     */
    StartRow?: number;
    /**
     * optional - keyset (a.k.a. "seek") pagination using the entity's primary key.
     *
     * When set, the query returns the next page of records **after** the given PK value,
     * ordered by the PK column. Unlike `StartRow` (which uses `OFFSET` and is O(N) in
     * the offset), keyset pagination stays O(log N) regardless of how deep you go —
     * making it the right choice for jobs that walk entire large tables.
     *
     * @example Single-column PK (the only shape supported in v1)
     * ```typescript
     * // Page 1
     * let result = await rv.RunView({
     *     EntityName: 'Tax Returns',
     *     ExtraFilter: 'AddressLine1 IS NOT NULL',
     *     MaxRows: 500,
     *     ResultType: 'entity_object'
     * }, contextUser);
     *
     * // Page 2+
     * while (result.Results.length === 500) {
     *     const lastId = result.Results[result.Results.length - 1].ID;
     *     result = await rv.RunView({
     *         EntityName: 'Tax Returns',
     *         ExtraFilter: 'AddressLine1 IS NOT NULL',
     *         AfterKey: CompositeKey.FromID(lastId),
     *         MaxRows: 500,
     *         ResultType: 'entity_object'
     *     }, contextUser);
     * }
     * ```
     *
     * **Constraints (throw {@link AfterKeyNotSupportedError} when violated):**
     * - Entity must have a single-column primary key (use `RunViewParams.StartRow`
     *   for composite-PK entities).
     * - The PK column type must be in {@link KEYSET_PAGINATION_ORDERABLE_PK_TYPES}
     *   (essentially all standard SQL types).
     * - `OrderBy`, if set, must reference only the PK column (any `ASC`/`DESC` direction).
     * - Cannot be combined with `StartRow`.
     *
     * **Caching behavior**: When `AfterKey` is present, the query bypasses the server
     * cache (both read and write) — keyset queries are inherently single-use (each call
     * uses a different seek key), so caching them is pure overhead.
     *
     * **End-of-data signal**: When a page returns fewer rows than `MaxRows`, you've
     * reached the end of the result set.
     *
     * @see {@link AfterKeyNotSupportedError}
     * @since v5.x
     */
    AfterKey?: CompositeKey;
    /**
     * optional - if set to true, the view run will ALWAYS be logged to the Audit Log, regardless of the entity's property settings for logging view runs.
     */
    ForceAuditLog?: boolean;
    /**
     * optional - if provided and either ForceAuditLog is set, or the entity's property settings for logging view runs are set to true, this will be used as the Audit Log Description.
     */
    AuditLogDescription?: string;

    /**
     * Result Type is: 'simple', 'entity_object', or 'count_only' and defaults to 'simple'. If 'entity_object' is specified, the Results[] array will contain
     * BaseEntity-derived objects instead of simple objects. This is useful if you want to work with the data in a more strongly typed manner and/or
     * if you plan to do any update/delete operations on the data after it is returned. The 'count_only' option will return no rows, but the TotalRowCount property of the RunViewResult object will be populated.
     *
     * ## What `'simple'` rows actually contain — and what `T` does and does not check
     *
     * `'simple'` returns plain row objects, but the pipeline normalizes their VALUES to the shapes
     * the generated entity types declare, identically on every tier: `Date` columns hold real
     * `Date`s and numeric columns hold `number`s, whether the call ran server-side against the
     * database or in a browser over GraphQL, and whether it was a fresh query or a cache hit.
     * (`NULL` stays `NULL`, an unparseable value is left as-is rather than becoming `Invalid
     * Date`, and integer strings beyond `Number.MAX_SAFE_INTEGER` stay strings to preserve
     * BIGINT precision.)
     *
     * `RunView<T>` still takes a **caller-supplied** `T` the compiler does not verify, so know
     * what a plain row can and cannot honor when you pass a generated entity type:
     *
     * ```typescript
     * // Date and numeric fields are truthful on simple rows:
     * const rows = await rv.RunView<OrderEntity>({ EntityName: 'Orders', ResultType: 'simple' });
     * rows.Results[0].OrderDate.getFullYear();   // works — a real Date on every tier
     *
     * // But a plain row is still not an entity:
     * rows.Results[0].Save();                    // compiles, crashes — no entity methods
     * // ...and a closed-union column (e.g. Status) holds whatever string the database held.
     * ```
     *
     * Two caveats worth knowing:
     * - **`Fields` narrowing**: if you narrowed the query with `Fields`, non-selected properties
     *   simply don't exist on the rows, whatever `T` claims.
     * - **View-only runs**: a call that passes only `ViewID`/`ViewName` (no `EntityName` and no
     *   loaded `ViewEntity`) skips normalization, since the entity is not synchronously
     *   resolvable that deep in the pipeline. Pass `EntityName` alongside the view identifier to
     *   get normalized rows.
     *
     * Rule of thumb: **want entity behavior — methods, validation, save, related records — ask
     * for entity objects.** Choose `'simple'` for cheap read-only rows; its dates and numbers
     * are already the types your entity declares.
     */
    ResultType?: 'simple' | 'entity_object' | 'count_only';

    /**
     * Names of {@link RelatedRecordCollection} companions to populate on the returned entity objects, using
     * **one batched query per collection** across the entire result set.
     *
     * Requires `ResultType: 'entity_object'` — plain objects have no companions to populate.
     *
     * ## Why this exists rather than eager loading per row
     *
     * The obvious implementation of "load an entity's children automatically" is to do it in
     * `LoadFromData()`. That is also the path every row of every `RunView(ResultType:'entity_object')`
     * goes through, so it turns one view into N+1 queries — a real defect found in production
     * accounting code, where listing 500 journal entries issued 500 line queries plus 500 dimension
     * queries. Companion eager loading is therefore deliberately excluded from `LoadFromData()`, and
     * set-oriented loading is served here instead:
     *
     * ```typescript
     * const result = await rv.RunView<JournalEntryEntity>({
     *     EntityName: 'MJ_BizApps_Accounting: Journal Entries',
     *     ExtraFilter: `PeriodID = '${periodId}'`,
     *     ResultType: 'entity_object',
     *     IncludeRelatedRecords: ['Lines'],      // 1 query for ALL entries' lines, not one per entry
     * });
     * ```
     *
     * Cost is `1 + K` queries for K named collections, regardless of row count.
     *
     * Each collection's query reads **every** child of **every** parent in the result set, unpaged:
     * the child entity's `UserViewMaxRows` cap does not apply, because a collection either holds all
     * of its children or the load throws. When child sets are large, limit the number of parents
     * (`MaxRows`, a narrower `ExtraFilter`, or keyset pages with `AfterKey`) rather than relying on a cap.
     *
     * @remarks
     * Omitted by default. Nothing loads children unless you ask, which keeps grids and pickers —
     * the overwhelming majority of view usage — free of any child-loading cost.
     */
    IncludeRelatedRecords?: string[];

    /**
     * Internal flag set by BaseEngine when loading entity configurations.
     * When true, telemetry analyzers will skip false-positive warnings about
     * "entity already loaded by engine" since the engine IS the one calling RunView.
     *
     * @internal This property is for framework internal use only.
     */
    _fromEngine?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

    /**
     * When set to true, the RunView will first check the LocalCacheManager for cached results.
     * If cached results exist and are still valid, they will be returned immediately without
     * hitting the server. This is useful for frequently-accessed, relatively-static data.
     *
     * Note: The LocalCacheManager must be initialized before this can work.
     * Cached results are automatically invalidated when the underlying entity data changes.
     *
     * @default false
     */
    CacheLocal?: boolean;

    /**
     * When set to true, bypasses ALL server-side caching — both the PreRunView cache
     * check and the post-query auto-cache storage. The query always hits the database
     * and the result is NOT stored in the cache.
     *
     * Use this for maintenance/audit operations that need to see the true database state,
     * especially when querying for records that were inserted via direct SQL (bypassing
     * BaseEntity.Save() and its cache invalidation events).
     *
     * @default false
     */
    BypassCache?: boolean;

    /**
     * When true, binary fields (SQL Server `binary` / `varbinary` / `image`, PostgreSQL `bytea`)
     * are included in the results. Their values are base64 strings, the same representation a
     * `BaseEntity` holds; convert with `Base64ToBytes` / `Base64ToFloat32Vector` from
     * `@memberjunction/global`.
     *
     * Binary columns are left out by default on **every** provider, server-side database
     * providers included: the provider emits an explicit column list instead of `SELECT *`, so the
     * values are never read from the database, let alone sent over the wire. They are usually
     * large and most lists, grids and lookups never need them. A `simple` row then has no key
     * for the column, and an `entity_object` row marks the field `NotLoaded`, which a later
     * `Save()` leaves out so the stored value is never wiped.
     *
     * To get them, set this flag, or name the binary field in {@link Fields} — the provider sets
     * the flag for you in that case. A single-record `BaseEntity.Load()` always includes them. An
     * engine that caches the entity opts in through its config's `IncludeBinaryFields`
     * (`true`, or `'DatabaseProviderOnly'` to load them on the server but not in the browser).
     *
     * The flag is part of the result-cache fingerprint, so a request with it never shares a slot
     * with one without. See `guides/BINARY_FIELDS_GUIDE.md`.
     *
     * @default false
     */
    IncludeBinaryFields?: boolean;

    /**
     * Server only: the IANA time zone (e.g. `'Europe/Paris'`) that context tokens such as
     * `Context.Today` are worked out in for this run. Unset means UTC.
     *
     * MJServer's GraphQL resolvers set it from the request's `x-mj-timezone` header
     * (`TIME_ZONE_HEADER`); server code that runs without a request (agents, schedules) sets it
     * itself. No GraphQL run input carries it, so a GraphQL client cannot set it.
     *
     * It is not part of the result-cache fingerprint. Code that resolves tokens with it must put the
     * resolved values, not the zone, into whatever the fingerprint covers.
     */
    TimeZone?: string;

    /**
     * Values for a stored view's declared properties (`MJ: User Views.Properties`), keyed by
     * property name. Each property with a value, or with a default, adds one predicate on its target
     * field, ANDed after the view's own filter and `ExtraFilter`; row-level security applies on top.
     * A value is checked against the property's type and written as a typed SQL literal. A list is
     * accepted only for a property whose operator is `IN`. `null` means "no value": the default is
     * not used and no predicate is added.
     *
     * Clients may set this (the GraphQL view inputs and REST carry it). The run is refused, with an
     * error naming the property, for: a name the view does not declare, a value for a property whose
     * `AllowOverride` is false, a value of the wrong type, or a required property left without one.
     * Only a stored view (ViewID, ViewName or ViewEntity) takes properties.
     *
     * Part of the result-cache fingerprint. On the server the database provider replaces it, before
     * the cache lookup, with the resolved values in {@link ServerProperties}.
     */
    Properties?: ViewPropertyValues;

    /**
     * Server only: values for a stored view's properties that server code sets, including properties
     * whose `AllowOverride` is false (a client value for those is refused). A value here wins over
     * {@link Properties} and over the property's default. Unknown names are refused.
     *
     * No GraphQL run input carries it and the REST view routes strip it
     * ({@link SERVER_ONLY_RUN_VIEW_PARAMS}), so a client cannot set it. Part of the result-cache
     * fingerprint.
     */
    ServerProperties?: ViewPropertyValues;

    /**
     * Server-only transport optimization flag set by API boundary layers (`ResolverBase` / GraphQL).
     *
     * When `true`, database providers leave `Encrypt = true` fields whose `AllowDecryptInAPI` is
     * `false` in their stored ciphertext form instead of decrypting them on read only for the API
     * layer to re-encrypt (when `SendEncryptedValue = true`) or mask with `ENCRYPTED_SENTINEL`
     * (when `SendEncryptedValue = false`). Stripped from client-supplied REST bodies via
     * {@link SERVER_ONLY_RUN_VIEW_PARAMS} and excluded from cache fingerprints (cache slots always
     * store ciphertext at rest).
     */
    PreserveRestrictedApiCiphertext?: boolean;

    /**
     * Server-only flag used by privileged key-rotation workflows (`RotateEncryptionKeyAction`).
     *
     * When `true`, database providers leave ALL `Encrypt = true` fields in their raw stored
     * ciphertext form instead of decrypting them during `PostProcessRows`. Stripped from
     * client-supplied REST bodies via {@link SERVER_ONLY_RUN_VIEW_PARAMS}.
     */
    PreserveAllCiphertext?: boolean;

    /** Server transport only. The columnar encoder accepts immutable results,
     * including Date-normalized copies. Does not bypass projection or read hooks. */
    ReadOnlyColumnarResult?: boolean;

    /**
     * Optional TTL (time-to-live) in milliseconds for cached results when CacheLocal is true.
     * After this time, cached results will be considered stale and fresh data will be fetched.
     * If not specified, the LocalCacheManager's default TTL will be used (typically 5 minutes).
     */
    CacheLocalTTL?: number;

    /**
     * Optional aggregate expressions to calculate on the full result set.
     * These run as a parallel query and are NOT affected by pagination (StartRow/MaxRows).
     * The WHERE clause (including filters and RLS) IS applied to aggregates.
     *
     * Results are returned in AggregateResults in the same order as this array.
     *
     * @example
     * ```typescript
     * params.Aggregates = [
     *   { expression: 'SUM(OrderTotal)', alias: 'TotalRevenue' },
     *   { expression: 'COUNT(*)', alias: 'OrderCount' },
     *   { expression: 'AVG(OrderTotal)', alias: 'AverageOrder' },
     *   { expression: 'MAX(OrderDate)', alias: 'LatestOrder' }
     * ];
     * ```
     */
    Aggregates?: AggregateExpression[];

    /**
     * Optional telemetry controls for this view. Use to mark a view that is *intentionally*
     * separate, repeated, or redundant — e.g. a live read of volatile state that deliberately
     * must NOT use a cached engine's copy — so the telemetry optimization/redundancy analyzers
     * (`Duplicate RunView`, `Entity Already in Engine`, `Sequential Queries`, `Multiple Calls`)
     * skip it instead of flagging it as noise. The optional `Reason` is recorded with the
     * telemetry event and surfaced in verbose telemetry logging for auditability.
     *
     * @example
     * ```typescript
     * await rv.RunView({
     *     EntityName: 'MJ: Scheduled Jobs',
     *     ExtraFilter: `ID IN (...) AND ExpectedCompletionAt < '${now}'`,
     *     Telemetry: { Exempt: true, Reason: 'Live lock-state read for hung-job sweep; cache would be stale' }
     * }, contextUser);
     * ```
     */
    Telemetry?: RunViewTelemetryOptions;

    /**
     * Optional callback invoked when the cached result set for this exact query
     * fingerprint is updated by another server instance (via Redis pub/sub).
     *
     * Use this to react to cross-server cache invalidation — for example, to reload
     * data in an engine's in-memory array, refresh a UI grid, or trigger a re-fetch.
     *
     * **Requirements:**
     * - A `RedisLocalStorageProvider` must be configured as the local storage provider
     * - `RedisLocalStorageProvider.StartListening()` must have been called to enable pub/sub
     * - Has no effect with `InMemoryLocalStorageProvider` (single-server, no pub/sub)
     *
     * **Lifecycle:** If the caller is short-lived (e.g., an Angular component), call
     * `result.Unsubscribe()` during cleanup (e.g., `ngOnDestroy`) to avoid memory leaks.
     * For long-lived callers like engines, the callback persists for the process lifetime.
     *
     * @example
     * ```typescript
     * const result = await rv.RunView<AIModelEntity>({
     *     EntityName: 'AI Models',
     *     ResultType: 'entity_object',
     *     OnDataChanged: (event) => {
     *         console.log(`AI Models cache updated by server ${event.SourceServerId}`);
     *         this.reloadModels();
     *     }
     * });
     *
     * // Later, to stop listening:
     * result.Unsubscribe?.();
     * ```
     */
    OnDataChanged?: (event: CacheChangedEvent) => void;

    /**
     * Compares two RunViewParams objects for equality by comparing their property values.
     * This is useful for determining if params have actually changed vs just being a new object reference.
     * Note: ViewEntity comparison uses reference equality since comparing loaded entity objects deeply is expensive.
     * @param a First RunViewParams object (can be null)
     * @param b Second RunViewParams object (can be null)
     * @returns true if the params are equivalent, false otherwise
     */
    public static Equals(a: RunViewParams | null | undefined, b: RunViewParams | null | undefined): boolean {
        // Handle null/undefined cases
        if (a === b) return true; // Same reference or both null/undefined
        if (!a || !b) return false; // One is null/undefined, the other isn't

        // Compare simple string/number/boolean properties
        if (a.ViewID !== b.ViewID) return false;
        if (a.ViewName !== b.ViewName) return false;
        if (a.EntityName !== b.EntityName) return false;
        if (!RunViewParams.platformSQLEqual(a.ExtraFilter, b.ExtraFilter)) return false;
        if (CanonicalCompositeFilterKey(a.Filter) !== CanonicalCompositeFilterKey(b.Filter)) return false;
        if (!RunViewParams.platformSQLEqual(a.OrderBy, b.OrderBy)) return false;
        if (a.UserSearchString !== b.UserSearchString) return false;
        if (a.ExcludeUserViewRunID !== b.ExcludeUserViewRunID) return false;
        if (a.ExcludeDataFromAllPriorViewRuns !== b.ExcludeDataFromAllPriorViewRuns) return false;
        if (a.OverrideExcludeFilter !== b.OverrideExcludeFilter) return false;
        if (a.SaveViewResults !== b.SaveViewResults) return false;
        if (a.IgnoreMaxRows !== b.IgnoreMaxRows) return false;
        if (a.MaxRows !== b.MaxRows) return false;
        if (a.SkipTotalRowCount !== b.SkipTotalRowCount) return false;
        if (a.StartRow !== b.StartRow) return false;
        if (!RunViewParams.afterKeyEqual(a.AfterKey, b.AfterKey)) return false;
        if (a.ForceAuditLog !== b.ForceAuditLog) return false;
        if (a.AuditLogDescription !== b.AuditLogDescription) return false;
        if (a.ResultType !== b.ResultType) return false;
        if (a.CacheLocal !== b.CacheLocal) return false;
        if (a.CacheLocalTTL !== b.CacheLocalTTL) return false;
        // Including binary fields changes the columns returned, so a toggle must trigger a reload.
        // undefined and false mean the same thing and must not cause a spurious one.
        if ((a.IncludeBinaryFields === true) !== (b.IncludeBinaryFields === true)) return false;
        if (a.TimeZone !== b.TimeZone) return false;
        if (ViewPropertyValuesKey(a.Properties, a.ServerProperties) !== ViewPropertyValuesKey(b.Properties, b.ServerProperties)) return false;
        if (RunViewParametersKey(a.Parameters) !== RunViewParametersKey(b.Parameters)) return false;
        // A Live↔Materialized DataSource toggle changes the result set and MUST trigger a reload. Compared via
        // IsMaterializedDataSource so undefined/'Live' are treated as equal (no spurious reload) while a switch to
        // (or from) 'Materialized' is not — matching the read-routing decision everywhere else.
        if (IsMaterializedDataSource(a.DataSource) !== IsMaterializedDataSource(b.DataSource)) return false;
        // Switching AlternateBaseView (case-insensitive, trimmed) changes the underlying SQL view and MUST trigger
        // a reload. An explicit empty string (`""`) overrides a saved User View's pinned `DisplayState.alternateBaseView`
        // back to `BaseView` and therefore differs from `undefined` (which inherits the saved view's pin).
        if (IsExplicitBaseViewOverride(a) !== IsExplicitBaseViewOverride(b)) return false;
        if (NormalizeAlternateBaseViewName(a.AlternateBaseView) !== NormalizeAlternateBaseViewName(b.AlternateBaseView)) return false;

        // Compare ViewEntity by reference (deep comparison would be expensive)
        if (a.ViewEntity !== b.ViewEntity) return false;

        // Compare Fields array
        if (!RunViewParams.arraysEqual(a.Fields, b.Fields)) return false;

        // Compare Aggregates array
        if (!RunViewParams.aggregatesEqual(a.Aggregates, b.Aggregates)) return false;

        // Compare server-attached security predicates (Finding 427)
        if (!RunViewParams.arraysEqual(
            GetServerSecurityPredicates(a),
            GetServerSecurityPredicates(b),
        )) return false;

        return true;
    }

    /**
     * Helper method to compare two string arrays for equality
     */
    private static arraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
        if (a === b) return true; // Same reference or both undefined
        if (!a || !b) return false; // One is undefined, the other isn't
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    /**
     * Helper method to compare two AfterKey (CompositeKey) values for equality.
     * Two AfterKeys are equal if they contain the same key/value pairs (order-insensitive).
     */
    private static afterKeyEqual(a: CompositeKey | undefined, b: CompositeKey | undefined): boolean {
        if (a === b) return true;
        if (!a || !b) return false;
        const aPairs = a.KeyValuePairs ?? [];
        const bPairs = b.KeyValuePairs ?? [];
        if (aPairs.length !== bPairs.length) return false;
        for (const pair of aPairs) {
            const match = bPairs.find(p => p.FieldName === pair.FieldName);
            if (!match || match.Value !== pair.Value) return false;
        }
        return true;
    }

    /**
     * Helper method to compare two AggregateExpression arrays for equality
     */
    private static aggregatesEqual(a: AggregateExpression[] | undefined, b: AggregateExpression[] | undefined): boolean {
        if (a === b) return true; // Same reference or both undefined
        if (!a || !b) return false; // One is undefined, the other isn't
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i].expression !== b[i].expression) return false;
            if (a[i].alias !== b[i].alias) return false;
        }
        return true;
    }

    /**
     * Helper method to compare two string | PlatformSQL values for equality.
     * Handles both plain string and PlatformSQL object comparisons.
     */
    private static platformSQLEqual(a: string | PlatformSQL | undefined, b: string | PlatformSQL | undefined): boolean {
        if (a === b) return true; // Same reference, or both undefined, or same string
        if (a == null || b == null) return false;
        // Both are strings — already covered by === above (would have returned true)
        if (typeof a === 'string' || typeof b === 'string') return false;
        // Both are PlatformSQL objects
        return a.default === b.default
            && a.sqlserver === b.sqlserver
            && a.postgresql === b.postgresql;
    }
}

/**
 * Canonical test for whether a `RunViewParams.DataSource` value requests the MATERIALIZED snapshot.
 *
 * `DataSource` is typed `'Live' | 'Materialized'` here, but it crosses a GraphQL `String` boundary
 * (RunViewResolver declares it as an unconstrained `@Field(() => String)`), so a cross-version or non-MJ
 * client can send `'materialized'`, `'MATERIALIZED'`, or `'Materialized '`. This trims + lowercases before
 * comparing, so every such variant is recognized as materialized; anything else (including a typo) means a
 * live read — the safe default. Use this at EVERY DataSource decision point (read routing in
 * GetEffectiveBaseView, the cache-eligibility gate in runViewCacheEligible, and the cache fingerprint in
 * LocalCacheManager) so a mis-cased request can never be routed to the snapshot by one site while being
 * cached as Live by another (the silent-stale hazard that separate `=== 'Materialized'` checks allow).
 */
export function IsMaterializedDataSource(dataSource: string | null | undefined): boolean {
    return typeof dataSource === 'string' && dataSource.trim().toLowerCase() === 'materialized';
}

/**
 * Normalizes an `AlternateBaseView` name for comparison and cache-key construction:
 * trims whitespace and lowercases. Returns `''` when the input is null, undefined, or whitespace-only.
 */
export function NormalizeAlternateBaseViewName(name: string | null | undefined): string {
    return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

/**
 * Class for running views in a generic, tier-independent manner - uses a provider model for
 * implementation transparently from the viewpoint of the consumer of the class. By default the RunView class you create will
 * connect to the DEFAULT provider. If you want your RunView to connect to a different provider, you can pass in the provider
 * to the constructor.
 */
export class RunView  {
    private _provider: IRunViewProvider | null = null;
    /**
     * Optionally, you can pass in a provider to the constructor. If you do not, the static RunView.Provider property is used.
     * @param Provider 
     */
    constructor(Provider: IRunViewProvider | null = null) {
        if (Provider)
            this._provider = Provider;
    }

    /**
     * Creates a RunView instance from an IMetadataProvider. At runtime the provider object
     * (ProviderBase) implements both IMetadataProvider and IRunViewProvider, but TypeScript
     * doesn't know that statically. This factory centralizes the cast so callers don't need
     * their own helper methods.
     * @param provider An IMetadataProvider instance (typically from Metadata.Provider or a contextUser's provider)
     * @returns A new RunView wired to the given provider
     */
    public static FromMetadataProvider(provider: IMetadataProvider): RunView {
        return new RunView(provider as unknown as IRunViewProvider);
    }

    /**
     * This property is used to get the IRunViewProvider implementation that is used by this instance of the RunView class. If a provider was specified to the constructor, that provider is used, otherwise the static RunView.Provider property is used.
     */
    public get ProviderToUse(): IRunViewProvider {
        return this._provider || RunView.Provider;
    }


    /**
     * Runs a view based on the provided parameters, see documentation for RunViewParams for more
     * @param params
     * @param contextUser if provided, this user is used for permissions and logging. For server based calls, this is generally required because there is no "Current User" since this object is shared across all requests.
     * @returns
     */
    public async RunView<T = any>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        // Simple proxy to the provider - caching, telemetry, and transformation are handled by ProviderBase Pre/Post hooks
        return this.ProviderToUse.RunView<T>(params, contextUser);
    }

    /**
     * Runs multiple views based on the provided parameters, see documentation for RunViewParams for more information
     * @param params
     * @param contextUser
     * @returns
     */
    public async RunViews<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        // Simple proxy to the provider, pre/post processes are moved to
        // ProviderBase which handles telemetry and transformation
        return this.ProviderToUse.RunViews(params, contextUser);
    }

    private static _globalProviderKey: string = 'MJ_RunViewProvider';
    /**
     * This is the static provider property that is used to get/set the IRunViewProvider implementation that is used by the RunView class.
     * This property can be overridden on a per-instance basis by passing in the optional Provider parameter to the RunView constructor.
     */
    public static get Provider(): IRunViewProvider {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g)
            return g[RunView._globalProviderKey];
        else
            throw new Error('No global object store, so we cant get the static provider');
    }
    public static set Provider(value: IRunViewProvider) {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g)
            g[RunView._globalProviderKey] = value;
        else
            throw new Error('No global object store, so we cant set the static provider');
    }


    /**
     * Utility method that calculates the entity name for a given RunViewParams object by looking at the EntityName property as well as the ViewID/ViewName/ViewEntity properties as needed.
     * @param params 
     * @returns 
     */
    public static async GetEntityNameFromRunViewParams(params: RunViewParams, provider: IMetadataProvider | null = null, contextUser?: UserInfo): Promise<string> {
        const p = provider ? provider : <IMetadataProvider><any>RunView.Provider;

        if (params.EntityName)
            return params.EntityName;
        else if (params.ViewEntity) {
            const entityID = params.ViewEntity.Get('EntityID'); // using weak typing because this is MJCore and we don't want to use the sub-classes from core-entities as that would create a circular dependency
            const entity = p.EntityByID(entityID);
            if (entity)
                return entity.Name
        }
        else if (params.ViewID || params.ViewName) {
            // we don't have a view entity loaded, so load it up now.
            //
            // B39, two defects fixed here:
            //   1. This inner lookup ran WITHOUT a context user. Server-side, an unscoped read of
            //      'MJ: User Views' returns nothing, so a ViewID-only RunView failed for EVERY
            //      caller — including the view's owner. The caller's user must be threaded in.
            //   2. When the lookup found nothing, this branch FELL THROUGH with no return,
            //      yielding undefined — which surfaced downstream as the opaque
            //      "Entity undefined not found in metadata", naming neither the view nor the
            //      cause. It now throws a descriptive error at the point of knowledge. (This is
            //      not a semantic change: the undefined already produced a throw downstream —
            //      just an unreadable one.)
            if (params.ViewID && !IsValidUUID(params.ViewID)) {
                throw new Error('RunView: ViewID must be a UUID');
            }
            const rv = RunView.FromMetadataProvider(p);
            const result = await rv.RunView({
                EntityName: "MJ: User Views",
                ExtraFilter: params.ViewID ? `ID = '${params.ViewID}'` : `Name = '${EscapeSQLString(params.ViewName)}'`,
                ResultType: 'entity_object'
            }, contextUser);
            if (result && result.Success && result.Results.length > 0) {
                return result.Results[0].Entity; // virtual field in the User Views entity called Entity
            }
            const viewRef = params.ViewID ? `ViewID '${params.ViewID}'` : `ViewName '${params.ViewName}'`;
            throw new Error(
                `RunView: ${viewRef} did not resolve to a User View — it does not exist, or is not readable ` +
                `${contextUser ? `by user '${contextUser.Email}'` : 'without a context user (server-side callers must pass one)'}. ` +
                `Pass EntityName alongside the view identifier to bypass this lookup.`
            );
        }
        else
            return null;
    }
}

const SERVER_SECURITY_PREDICATES_SYMBOL: symbol = Symbol.for('__MJ_RUNVIEW_SERVER_SECURITY_PREDICATES__');
const SERVER_SECURITY_PREDICATE_ENTRIES_SYMBOL: symbol = Symbol.for('__MJ_RUNVIEW_SERVER_SECURITY_PREDICATE_ENTRIES__');

/**
 * Optional metadata attached alongside a server-authored SQL security predicate via
 * {@link AttachServerSecurityPredicate}.
 */
export interface ServerSecurityPredicateOptions {
    /**
     * When `true`, declares that this server-authored predicate semantically subsumes the
     * standard built-in role-level `ReadRLSFilter`(s) listed in {@link SubsumedRoleFilterIDs}.
     * `GenericDatabaseProvider` ONLY skips the redundant app-layer role-RLS clause when this
     * flag is set, positive startup/runtime DB RLS health proof holds for the entity, and every
     * active role filter for the caller is covered by {@link SubsumedRoleFilterIDs}.
     * Plain `AttachServerSecurityPredicate` calls leave this `false` and never skip the role filter.
     */
    readonly SubsumesRoleFilter?: boolean;
    /**
     * When `true`, declares that this trusted server-authored `PreRunView` predicate replaces
     * the app-layer role-level `ReadRLSFilter`(s) listed in {@link SubsumedRoleFilterIDs} when
     * native DB RLS is NOT enabled for the entity (e.g., a host multi-tenant/entitlement hook
     * replacing stock `[__mj].[GraphPermission]` filters).
     *
     * Scope & invariants enforced by `GenericDatabaseProvider` (and NEVER skips API-key row
     * filters or materialized-target filters):
     * - **Applies to `RunView` and `RunViews` only:** single-record `Load`, related-row loads,
     *   and `CheckRecordRLS` do not receive `RunViewParams` predicates and continue to evaluate
     *   stock role RLS unless native DB RLS is verified active; hosts relying on a `PreRunView`
     *   predicate for isolation also need their own guard on single-record reads.
     * - **Anonymous magic-link protection:** unscoped anonymous magic-link callers
     *   (`IsUnscopedAnonymousMagicLinkUser`) always fail closed and never skip the role layer.
     * - **Placeholder guard:** rejects empty SQL and literal allow-all placeholders (`1 = 1`,
     *   `0 = 0`, `true`, `1`, ignoring outer balanced parentheses and whitespace) to catch
     *   accidental no-op placeholders; the host hook remains responsible for authoring a
     *   semantically restrictive predicate.
     * - **Allow-list coverage:** {@link SubsumedRoleFilterIDs} must be non-empty and cover every
     *   active `ReadRLSFilter` on the caller's granting roles (custom role filters fail closed).
     * - **Native DB RLS off:** native DB RLS must NOT be enabled on the entity (an app-layer
     *   predicate cannot override a database `SECURITY POLICY`).
     */
    readonly ReplacesAppLayerRoleFilter?: boolean;
    /**
     * Allow-list of `MJ: Row Level Security Filters.ID` UUIDs subsumed or replaced by this predicate.
     * Required whenever {@link SubsumesRoleFilter} or {@link ReplacesAppLayerRoleFilter} is `true`:
     * if a caller holds any custom role whose `ReadRLSFilterID` is not in this list, the app-layer
     * role filter is always kept.
     */
    readonly SubsumedRoleFilterIDs?: readonly string[];
}

/** Structured entry stored for each predicate attached via {@link AttachServerSecurityPredicate}. */
export interface ServerSecurityPredicateEntry {
    readonly SQL: string;
    readonly SubsumesRoleFilter: boolean;
    readonly ReplacesAppLayerRoleFilter: boolean;
    readonly SubsumedRoleFilterIDs?: readonly string[];
}

type RunViewParamsWithServerPredicates = RunViewParams &
    Record<symbol, readonly string[] | readonly ServerSecurityPredicateEntry[] | undefined>;

/**
 * Attaches a server-authored SQL security predicate to a shallow copy of `params` using an own
 * enumerable Symbol property (Finding 427).
 *
 * Trust boundary & security invariants:
 * - **Trusted server code only**: ONLY server-side `PreRunView` security hooks may call this
 *   helper. `Symbol.for(...)` is unforgeable across the wire (JSON / GraphQL / REST transports
 *   cannot construct or transmit Symbol-keyed properties), NOT against untrusted code running
 *   inside the same Node.js process.
 * - **Preserved across `{ ...params }` copies**: own enumerable Symbols survive object spread in
 *   downstream `PreRunView` hooks while remaining invisible to `Object.keys` and `JSON.stringify`.
 * - **Separates trusted hook SQL from untrusted caller SQL**: `GenericDatabaseProvider` keeps
 *   `ValidateUserProvidedSQLClause` and field-security screening strictly enforced on caller-supplied
 *   `params.ExtraFilter`, and ANDs these server predicates alongside Row-Level Security.
 */
export function AttachServerSecurityPredicate(
    params: RunViewParams,
    sqlPredicate: string,
    options?: ServerSecurityPredicateOptions
): RunViewParams {
    const trimmed = sqlPredicate.trim();
    if (!trimmed) {
        return params;
    }
    const existing = GetServerSecurityPredicates(params);
    const existingEntries = GetServerSecurityPredicateEntries(params);
    const entry: ServerSecurityPredicateEntry = {
        SQL: trimmed,
        SubsumesRoleFilter: Boolean(options?.SubsumesRoleFilter),
        ReplacesAppLayerRoleFilter: Boolean(options?.ReplacesAppLayerRoleFilter),
        ...(options?.SubsumedRoleFilterIDs && options.SubsumedRoleFilterIDs.length > 0
            ? { SubsumedRoleFilterIDs: [...options.SubsumedRoleFilterIDs] }
            : {}),
    };
    const next: RunViewParamsWithServerPredicates = { ...params };
    next[SERVER_SECURITY_PREDICATES_SYMBOL] = [...existing, trimmed];
    next[SERVER_SECURITY_PREDICATE_ENTRIES_SYMBOL] = [...existingEntries, entry];
    return next;
}

/**
 * Reads any server-authored SQL security predicates attached via {@link AttachServerSecurityPredicate}.
 */
export function GetServerSecurityPredicates(params: RunViewParams | null | undefined): readonly string[] {
    if (!params || typeof params !== 'object') {
        return [];
    }
    const list = (params as RunViewParamsWithServerPredicates)[SERVER_SECURITY_PREDICATES_SYMBOL];
    return Array.isArray(list) ? (list as readonly string[]) : [];
}

/**
 * Reads structured predicate entries (including opt-in role-filter subsumption metadata)
 * attached via {@link AttachServerSecurityPredicate}.
 */
export function GetServerSecurityPredicateEntries(
    params: RunViewParams | null | undefined
): readonly ServerSecurityPredicateEntry[] {
    if (!params || typeof params !== 'object') {
        return [];
    }
    const entries = (params as RunViewParamsWithServerPredicates)[SERVER_SECURITY_PREDICATE_ENTRIES_SYMBOL];
    if (Array.isArray(entries)) {
        return entries as readonly ServerSecurityPredicateEntry[];
    }
    const raw = GetServerSecurityPredicates(params);
    return raw.map((SQL) => ({ SQL, SubsumesRoleFilter: false, ReplacesAppLayerRoleFilter: false }));
}

/**
 * Narrow, single-statement DB RLS session scope (`mj.support_scope_user_id` /
 * `mj.support_scope_conversation_id`) attached strictly by trusted server `PreRunView` security
 * hooks for explicitly audited `Support & Compliance` reads (W3), completely separate from
 * `MagicLinkScope` and `APIKeyActingContext`.
 */
export interface ServerSecuritySessionScope {
    readonly SupportScopeUserID?: string;
    readonly SupportScopeConversationID?: string;
}

const SERVER_SECURITY_SESSION_SCOPE_SYMBOL: symbol = Symbol.for('__MJ_RUNVIEW_SERVER_SECURITY_SESSION_SCOPE__');
type RunViewParamsWithSessionScope = RunViewParams & Record<symbol, ServerSecuritySessionScope | undefined>;

/**
 * Attaches a single-statement RLS session scope to a shallow copy of `params` via an own enumerable
 * Symbol property (unforgeable across JSON/GraphQL/REST transports).
 */
export function AttachServerSecuritySessionScope(
    params: RunViewParams,
    scope: ServerSecuritySessionScope
): RunViewParams {
    const supportScopeUserId = scope.SupportScopeUserID?.trim() || undefined;
    const supportScopeConversationId = scope.SupportScopeConversationID?.trim() || undefined;
    if (!supportScopeUserId && !supportScopeConversationId) {
        return params;
    }
    const next: RunViewParamsWithSessionScope = { ...params };
    next[SERVER_SECURITY_SESSION_SCOPE_SYMBOL] = {
        ...(supportScopeUserId ? { SupportScopeUserID: supportScopeUserId } : {}),
        ...(supportScopeConversationId ? { SupportScopeConversationID: supportScopeConversationId } : {}),
    };
    return next;
}

/**
 * Reads any single-statement RLS session scope attached via {@link AttachServerSecuritySessionScope}.
 */
export function GetServerSecuritySessionScope(
    params: RunViewParams | null | undefined
): ServerSecuritySessionScope | undefined {
    if (!params || typeof params !== 'object') {
        return undefined;
    }
    return (params as RunViewParamsWithSessionScope)[SERVER_SECURITY_SESSION_SCOPE_SYMBOL];
}