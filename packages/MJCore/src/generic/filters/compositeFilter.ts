/**
 * OOP wrapper around {@link CompositeFilterDescriptor}.
 *
 * The descriptor stays the portable JSON that User Views persist. This class is how you
 * construct, evaluate, and summarize that JSON. Views compile to SQL via
 * `CompositeFilterSQLCompiler`; `Evaluate` handles in-memory evaluation and parity checks.
 *
 * Context is a bag of records keyed by source (`BillToOrganization`, `Order`, …), or
 * arrays of related rows keyed by {@link RelatedFilterContextKey} for {@link RelatedFilterDescriptor}.
 * Bare field names (no dot) read from `context['']` so single-entity callers can pass `{ '': row }`.
 */
import { UUIDsEqual } from '@memberjunction/global';
import {
    FormatFilterField,
    IsCompositeFilter,
    IsListFilter,
    IsRelatedFilter,
    IsRelativeDateValue,
    IsSimpleFilter,
    ListFilterError,
    ParseFilterField,
    RelatedFilterContextKey,
    RequiresRuntimeFilterCompilation,
    ResolveRelativeDateValue,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type FilterLogic,
    type FilterNode,
    type FilterOperator,
    type ListFilterDescriptor,
    type RelatedFilterDescriptor,
    type RelativeDateValue,
} from './filter.types';

export type FilterEvalContextEntry =
    | Record<string, unknown>
    | readonly Record<string, unknown>[]
    | null
    | undefined;

export type FilterEvalContext = Record<string, FilterEvalContextEntry>;

export interface FilterEvalOptions {
    /**
     * Reference clock instant used to resolve {@link RelativeDateValue} rules.
     * Captured once per `Evaluate` call; defaults to `new Date()`.
     */
    now?: Date;
    /**
     * Pre-loaded list memberships keyed by `listId` (matched case-insensitively via UUIDsEqual)
     * mapping to sets of serialized primary-key strings (bare `<pk>` or prefixed `<pkField>|<pk>`).
     */
    listMemberships?: Record<string, ReadonlySet<string>>;
    /**
     * Root entity primary-key field name used when evaluating {@link ListFilterDescriptor} in memory.
     * Defaults to `'ID'`.
     */
    primaryKeyField?: string;
}

export interface FilterSummaryField {
    /** Stored field (`Type` or `BillToOrganization.Type`). */
    Name: string;
    DisplayName: string;
}

export interface FilterSummaryOptions {
    Fields?: FilterSummaryField[];
    /** Lookup source key → label (`BillToOrganization` → `Bill-to organization`). */
    SourceLabels?: Record<string, string>;
    /** Optional listId → display name map for {@link ListFilterDescriptor} summaries. */
    ListLabels?: Record<string, string>;
}

const OPERATOR_LABELS: Record<string, string> = {
    eq: 'equals',
    neq: 'does not equal',
    contains: 'contains',
    doesnotcontain: 'does not contain',
    startswith: 'starts with',
    endswith: 'ends with',
    isnull: 'is empty',
    isnotnull: 'is not empty',
    isempty: 'is empty',
    isnotempty: 'is not empty',
    gt: 'is greater than',
    gte: 'is greater than or equal to',
    lt: 'is less than',
    lte: 'is less than or equal to',
    in: 'is in',
    notin: 'is not in',
    between: 'is between',
};

const HTML_STYLES = {
    fieldName: 'color: #0369a1; font-weight: 600;',
    operator: 'color: #6b7280; font-style: italic;',
    valueString: 'color: #059669; font-weight: 500;',
    valueNumber: 'color: #7c3aed; font-weight: 500;',
    valueDate: 'color: #c2410c; font-weight: 500;',
    valueTrue: 'color: #16a34a; font-weight: 600;',
    valueFalse: 'color: #dc2626; font-weight: 600;',
    logicAnd:
        'display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.5px; background: #dbeafe; color: #1d4ed8;',
    logicOr:
        'display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.5px; background: #fef3c7; color: #b45309;',
    groupBracket: 'color: #9333ea; font-weight: 700; font-size: 15px;',
    source: 'color: #7c3aed; font-weight: 600;',
};

interface ResolvedEvalOptions {
    now: Date;
    listMemberships?: Record<string, ReadonlySet<string>>;
    primaryKeyField: string;
}

export class CompositeFilter {
    private descriptor: CompositeFilterDescriptor;

    /**
     * Empty AND group, or wrap an existing descriptor / single node.
     * Prefer {@link FromJSON} / {@link FromDescriptor} at call sites that already have payload.
     */
    constructor(source?: FilterNode | null) {
        this.descriptor = CompositeFilter.normalize(source);
    }

    public static FromJSON(json: string | object | null | undefined): CompositeFilter {
        if (json == null || json === '') return new CompositeFilter();
        const parsed = typeof json === 'string' ? JSON.parse(json) : json;
        return new CompositeFilter(parsed as FilterNode);
    }

    public static FromDescriptor(descriptor: FilterNode | null | undefined): CompositeFilter {
        return new CompositeFilter(descriptor);
    }

    public static IsCompositeFilter = IsCompositeFilter;
    public static IsSimpleFilter = IsSimpleFilter;
    public static IsRelatedFilter = IsRelatedFilter;
    public static IsListFilter = IsListFilter;
    public static IsRelativeDateValue = IsRelativeDateValue;
    public static ParseFilterField = ParseFilterField;
    public static FormatFilterField = FormatFilterField;

    public get Logic(): FilterLogic {
        return this.descriptor.logic;
    }
    public set Logic(value: FilterLogic) {
        this.descriptor.logic = value;
    }

    public get Filters(): FilterNode[] {
        return this.descriptor.filters;
    }

    public get IsEmpty(): boolean {
        return this.descriptor.filters.length === 0;
    }

    /** Append a rule, related node, list node, nested descriptor, or another CompositeFilter. */
    public Add(item: FilterNode | CompositeFilter): this {
        this.descriptor.filters.push(item instanceof CompositeFilter ? item.ToDescriptor() : item);
        return this;
    }

    public ToDescriptor(): CompositeFilterDescriptor {
        return JSON.parse(JSON.stringify(this.descriptor)) as CompositeFilterDescriptor;
    }

    public ToJSON(): string {
        return JSON.stringify(this.descriptor);
    }

    /**
     * In-memory evaluation against a bag of records keyed by source.
     * Empty filters are true (no restriction). Missing source → undefined
     * (false unless the operator is empty/null).
     *
     * Related and list nodes evaluate against pre-loaded arrays / membership sets and throw
     * fail-closed when the required context entry is absent.
     */
    public Evaluate(context: FilterEvalContext, options?: FilterEvalOptions): boolean {
        const resolved: ResolvedEvalOptions = {
            now: options?.now ?? new Date(),
            listMemberships: options?.listMemberships,
            primaryKeyField: options?.primaryKeyField ?? 'ID',
        };
        return CompositeFilter.evaluateNode(this.descriptor, context ?? {}, resolved);
    }

    /** Compact one-liner for a grid cell. Empty filter → empty string. */
    public SummaryText(options?: FilterSummaryOptions): string {
        if (!this.descriptor.filters?.length) return '';
        return this.buildText(this.descriptor, options ?? {});
    }

    /** Indented HTML with the same highlighting the filter-builder accordion uses. */
    public SummaryHTML(options?: FilterSummaryOptions): string {
        if (!this.descriptor.filters?.length) {
            return '<span style="color: #9ca3af; font-style: italic;">No filters applied</span>';
        }
        return this.buildHtml(this.descriptor, 0, options ?? {});
    }

    public GetSummary(options?: FilterSummaryOptions): { Text: string; HTML: string } {
        return { Text: this.SummaryText(options), HTML: this.SummaryHTML(options) };
    }

    /**
     * Normalizes an input payload into a {@link CompositeFilterDescriptor}.
     *
     * Legacy empty/partial shapes that may exist in stored `UserView.FilterState` rows are
     * normalized explicitly:
     * - `null`, `undefined`, `{}`, `[]` -> empty AND group
     * - `{ logic: 'and' | 'or' }` (with missing/nullish `filters` and no unknown keys) -> empty group with that logic
     * - `{ filters: [...] }` (with missing/nullish `logic` and no unknown keys) -> AND group over those filters
     *
     * Any other non-empty object or non-empty bare array is preserved as an unrecognized node
     * so both `Evaluate()` and `CompositeFilterSQLCompiler` fail closed instead of silently
     * returning all rows.
     */
    private static normalize(source?: FilterNode | null): CompositeFilterDescriptor {
        if (source == null) return { logic: 'and', filters: [] };
        if (Array.isArray(source)) {
            if (source.length === 0) return { logic: 'and', filters: [] };
            return { logic: 'and', filters: [source as unknown as FilterNode] };
        }
        if (IsCompositeFilter(source)) {
            return {
                logic: source.logic ?? 'and',
                filters: [...(source.filters ?? [])],
            };
        }
        if (IsSimpleFilter(source) || IsRelatedFilter(source) || IsListFilter(source)) {
            return { logic: 'and', filters: [source] };
        }
        if (typeof source === 'object') {
            const record = source as Record<string, unknown>;
            const keys = Object.keys(record);
            if (keys.length === 0) {
                return { logic: 'and', filters: [] };
            }
            const allowedGroupKeys = keys.every(k => k === 'logic' || k === 'filters');
            if (allowedGroupKeys) {
                const rawLogic = record['logic'];
                const rawFilters = record['filters'];
                const validOrMissingLogic = rawLogic == null || rawLogic === 'and' || rawLogic === 'or';
                const validOrMissingFilters = rawFilters == null || Array.isArray(rawFilters);
                if (validOrMissingLogic && validOrMissingFilters) {
                    return {
                        logic: (rawLogic === 'or' ? 'or' : 'and'),
                        filters: Array.isArray(rawFilters) ? [...(rawFilters as FilterNode[])] : [],
                    };
                }
            }
            // Preserve unrecognized non-empty node objects so Evaluate() and SQL compilation
            // fail closed rather than silently treating them as an always-true empty filter.
            return { logic: 'and', filters: [source as FilterNode] };
        }
        return { logic: 'and', filters: [] };
    }

    /**
     * Returns `true` if `node` (or any descendant) requires runtime compilation (related hops,
     * list membership, or rolling dates) OR contains an unrecognized node / unsupported plain
     * object value that single-record cache maintenance cannot safely evaluate in place.
     */
    public static HasUnsupportedInMemoryFeatures(node: FilterNode | null | undefined): boolean {
        if (node == null) return false;
        if (RequiresRuntimeFilterCompilation(node)) {
            return true;
        }
        if (IsCompositeFilter(node)) {
            return (node.filters ?? []).some((child) => CompositeFilter.HasUnsupportedInMemoryFeatures(child));
        }
        if (!IsSimpleFilter(node)) {
            return true;
        }
        return CompositeFilter.hasUnsupportedObjectValue(node.value);
    }

    private static hasUnsupportedObjectValue(value: unknown): boolean {
        if (value == null) return false;
        if (value instanceof Date) return false;
        if (Array.isArray(value)) {
            return value.some((item) => CompositeFilter.hasUnsupportedObjectValue(item));
        }
        return typeof value === 'object';
    }

    private static evaluateNode(
        filter: FilterNode | null | undefined,
        context: FilterEvalContext,
        options: ResolvedEvalOptions,
    ): boolean {
        if (!filter) return true;
        if (IsCompositeFilter(filter)) {
            const parts = (filter.filters ?? []).filter((f) => f != null);
            if (parts.length === 0) return true;
            if (filter.logic === 'or') {
                return parts.some((p) => CompositeFilter.evaluateNode(p, context, options));
            }
            return parts.every((p) => CompositeFilter.evaluateNode(p, context, options));
        }
        if (IsRelatedFilter(filter)) {
            return CompositeFilter.evaluateRelatedNode(filter, context, options);
        }
        if (IsListFilter(filter)) {
            return CompositeFilter.evaluateListNode(filter, context, options);
        }
        if (!IsSimpleFilter(filter)) {
            throw new Error(
                'Unsupported filter node in CompositeFilter.Evaluate(): expected a composite group, simple rule, related node, or list node.',
            );
        }
        return CompositeFilter.evaluateRule(filter, context, options);
    }

    private static evaluateRelatedNode(
        node: RelatedFilterDescriptor,
        context: FilterEvalContext,
        options: ResolvedEvalOptions,
    ): boolean {
        if (node.quantifier !== 'any' && node.quantifier !== 'none') {
            throw new Error(`Unsupported quantifier '${String(node.quantifier)}' on RelatedFilterDescriptor.`);
        }
        const key = RelatedFilterContextKey(node.related);
        const rows = CompositeFilter.readRelatedRows(context, key);
        if (!rows) {
            throw new Error(
                `Related filter '${key}' requires SQL compilation or pre-loaded related rows in FilterEvalContext['${key}'].`,
            );
        }
        const anyMatch = rows.some((row) =>
            CompositeFilter.evaluateNode(
                node.where,
                { ...context, ...(row as unknown as FilterEvalContext), '': row },
                options,
            ),
        );
        return node.quantifier === 'any' ? anyMatch : !anyMatch;
    }

    private static readRelatedRows(
        context: FilterEvalContext,
        key: string,
    ): readonly Record<string, unknown>[] | null {
        let entry = context[key];
        if (entry === undefined) {
            const lower = key.toLowerCase();
            for (const k of Object.keys(context)) {
                if (k.toLowerCase() === lower) {
                    entry = context[k];
                    break;
                }
            }
        }
        if (!Array.isArray(entry)) {
            return null;
        }
        return entry;
    }

    private static evaluateListNode(
        node: ListFilterDescriptor,
        context: FilterEvalContext,
        options: ResolvedEvalOptions,
    ): boolean {
        const listId = typeof node.list?.listId === 'string' ? node.list.listId.trim() : '';
        if (!listId) {
            throw new ListFilterError('LIST_NOT_FOUND', '', 'ListFilterDescriptor requires a non-empty list.listId.');
        }
        if (node.quantifier !== 'any' && node.quantifier !== 'none') {
            throw new Error(`Unsupported quantifier '${String(node.quantifier)}' on ListFilterDescriptor.`);
        }
        const memberships = CompositeFilter.findListMembershipSet(options.listMemberships, listId);
        if (!memberships) {
            throw new ListFilterError(
                'LIST_CONTEXT_MISSING',
                listId,
                `List filter '${listId}' requires SQL compilation or pre-loaded options.listMemberships['${listId}'].`,
            );
        }
        const rootEntry = context[''];
        const rootRec = rootEntry && !Array.isArray(rootEntry) ? (rootEntry as Record<string, unknown>) : null;
        const pkValue = rootRec
            ? CompositeFilter.readPropertyCaseInsensitive(rootRec, options.primaryKeyField)
            : undefined;
        let isMember = false;
        if (pkValue != null) {
            const bareLower = String(pkValue).trim().toLowerCase();
            const prefixedLower = `${options.primaryKeyField.toLowerCase()}|${bareLower}`;
            for (const memberId of memberships) {
                const normalized = String(memberId).trim().toLowerCase();
                if (normalized === bareLower || normalized === prefixedLower) {
                    isMember = true;
                    break;
                }
            }
        }
        return node.quantifier === 'any' ? isMember : !isMember;
    }

    private static findListMembershipSet(
        map: Record<string, ReadonlySet<string>> | undefined,
        listId: string,
    ): ReadonlySet<string> | null {
        if (!map) return null;
        if (map[listId] !== undefined) return map[listId];
        for (const k of Object.keys(map)) {
            if (UUIDsEqual(k, listId)) {
                return map[k];
            }
        }
        return null;
    }

    private static resolveRuleValue(value: unknown, field: string, now: Date): unknown {
        if (value == null || value instanceof Date) {
            return value;
        }
        if (IsRelativeDateValue(value)) {
            return ResolveRelativeDateValue(value, now);
        }
        if (Array.isArray(value)) {
            return value.map((item) => CompositeFilter.resolveRuleValue(item, field, now));
        }
        if (typeof value === 'object') {
            throw new Error(
                `Unsupported object filter value on field '${field}' in CompositeFilter.Evaluate().`,
            );
        }
        return value;
    }

    private static evaluateRule(
        rule: FilterDescriptor,
        context: FilterEvalContext,
        options: ResolvedEvalOptions,
    ): boolean {
        if (!rule?.field) return true;
        const expected = CompositeFilter.resolveRuleValue(rule.value, rule.field, options.now);
        const actual = CompositeFilter.readValue(context, rule.field);
        return CompositeFilter.compare(actual, rule.operator, expected);
    }

    private static readValue(context: FilterEvalContext, field: string): unknown {
        const { Source, Name } = ParseFilterField(field);
        const sourceKey = Source ?? '';
        let entry = context[sourceKey];
        if (entry === undefined && sourceKey !== '') {
            const lowerSource = sourceKey.trim().toLowerCase();
            for (const k of Object.keys(context)) {
                if (k.trim().toLowerCase() === lowerSource) {
                    entry = context[k];
                    break;
                }
            }
        }
        if (entry == null || Array.isArray(entry)) return undefined;
        const rec = entry as Record<string, unknown>;
        if (Name.includes('.')) {
            return Name.split('.').reduce<unknown>((acc, part) => {
                if (acc == null || typeof acc !== 'object') return undefined;
                return CompositeFilter.readPropertyCaseInsensitive(acc as Record<string, unknown>, part);
            }, rec);
        }
        return CompositeFilter.readPropertyCaseInsensitive(rec, Name);
    }

    private static readPropertyCaseInsensitive(obj: Record<string, unknown>, propName: string): unknown {
        if (propName in obj) {
            return obj[propName];
        }
        const target = propName.trim().toLowerCase();
        for (const key of Object.keys(obj)) {
            if (key.trim().toLowerCase() === target) {
                return obj[key];
            }
        }
        return undefined;
    }

    private static compare(actual: unknown, operator: FilterOperator, expected: unknown): boolean {
        switch (operator) {
            case 'isnull':
                return actual == null;
            case 'isempty':
                return actual == null || actual === '';
            case 'isnotnull':
                return actual != null;
            case 'isnotempty':
                return actual != null && actual !== '';
            case 'eq':
                return CompositeFilter.equals(actual, expected);
            case 'neq':
                if (expected == null) return actual != null;
                return actual != null && !CompositeFilter.equals(actual, expected);
            case 'gt':
                return CompositeFilter.compareOrdered(actual, expected, (c) => c > 0);
            case 'gte':
                return CompositeFilter.compareOrdered(actual, expected, (c) => c >= 0);
            case 'lt':
                return CompositeFilter.compareOrdered(actual, expected, (c) => c < 0);
            case 'lte':
                return CompositeFilter.compareOrdered(actual, expected, (c) => c <= 0);
            case 'contains':
                if (actual == null || expected == null) return false;
                return CompositeFilter.str(actual).includes(CompositeFilter.str(expected));
            case 'doesnotcontain':
                if (actual == null || expected == null) return false;
                return !CompositeFilter.str(actual).includes(CompositeFilter.str(expected));
            case 'startswith':
                if (actual == null || expected == null) return false;
                return CompositeFilter.str(actual).startsWith(CompositeFilter.str(expected));
            case 'endswith':
                if (actual == null || expected == null) return false;
                return CompositeFilter.str(actual).endsWith(CompositeFilter.str(expected));
            case 'in':
                if (actual == null || !Array.isArray(expected) || expected.length === 0) return false;
                return expected.some((item) => item != null && CompositeFilter.equals(actual, item));
            case 'notin':
                if (actual == null || !Array.isArray(expected)) return false;
                if (expected.length === 0) return true;
                if (expected.some((item) => item == null)) return false;
                return !expected.some((item) => CompositeFilter.equals(actual, item));
            case 'between':
                if (actual == null || !Array.isArray(expected) || expected.length !== 2) return false;
                return (
                    CompositeFilter.compareOrdered(actual, expected[0], (c) => c >= 0) &&
                    CompositeFilter.compareOrdered(actual, expected[1], (c) => c <= 0)
                );
            default:
                return false;
        }
    }

    private static compareOrdered(actual: unknown, expected: unknown, predicate: (cmp: number) => boolean): boolean {
        if (actual == null || expected == null) return false;
        const na = CompositeFilter.num(actual);
        const nb = CompositeFilter.num(expected);
        if (!Number.isNaN(na) && !Number.isNaN(nb)) {
            return predicate(na === nb ? 0 : na < nb ? -1 : 1);
        }
        const sa = CompositeFilter.str(actual);
        const sb = CompositeFilter.str(expected);
        return predicate(sa === sb ? 0 : sa < sb ? -1 : 1);
    }

    private static equals(a: unknown, b: unknown): boolean {
        if (a == null && b == null) return true;
        if (a == null || b == null) return false;
        if (typeof a === 'boolean' || typeof b === 'boolean') {
            const toBool = (v: unknown): boolean => v === true || v === 'true' || v === 1 || v === '1';
            return toBool(a) === toBool(b);
        }
        if (
            a instanceof Date ||
            b instanceof Date ||
            (typeof a === 'string' &&
                typeof b === 'string' &&
                CompositeFilter.isISODateCandidate(a) &&
                CompositeFilter.isISODateCandidate(b))
        ) {
            const na = CompositeFilter.num(a);
            const nb = CompositeFilter.num(b);
            if (!Number.isNaN(na) && !Number.isNaN(nb)) {
                return na === nb;
            }
        }
        if (typeof a === 'number' || typeof b === 'number') {
            return CompositeFilter.num(a) === CompositeFilter.num(b);
        }
        return CompositeFilter.str(a) === CompositeFilter.str(b);
    }

    private static isISODateCandidate(v: string): boolean {
        const trimmed = v.trim();
        return /^\d{4}-\d{2}-\d{2}/.test(trimmed) && Number.isFinite(Date.parse(trimmed));
    }

    private static str(v: unknown): string {
        if (v == null) return '';
        return String(v).toLowerCase();
    }

    private static num(v: unknown): number {
        if (v == null || v === '' || typeof v === 'boolean') return NaN;
        if (v instanceof Date) return v.getTime();
        if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
        if (typeof v === 'string') {
            const trimmed = v.trim();
            if (trimmed === '') return NaN;
            const n = Number(trimmed);
            if (Number.isFinite(n)) return n;
            if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
                const parsed = Date.parse(trimmed);
                if (Number.isFinite(parsed)) return parsed;
            }
        }
        return NaN;
    }

    private relatedLabel(node: RelatedFilterDescriptor, options: FilterSummaryOptions): string {
        const ref = node.related;
        const target = ref.kind === 'forward' ? (ref.relatedEntity || ref.field) : ref.relatedEntity;
        return options.SourceLabels?.[target] || target;
    }

    private buildText(filter: CompositeFilterDescriptor, options: FilterSummaryOptions): string {
        const parts: string[] = [];
        for (const item of filter.filters || []) {
            if (IsCompositeFilter(item)) {
                const inner = this.buildText(item, options);
                if (inner) parts.push(`(${inner})`);
            } else if (IsRelatedFilter(item)) {
                const prefix = item.quantifier === 'none' ? 'Has no' : 'Has any';
                const label = this.relatedLabel(item, options);
                const inner = this.buildText(item.where, options);
                parts.push(inner ? `${prefix} ${label} where (${inner})` : `${prefix} ${label}`);
            } else if (IsListFilter(item)) {
                const verb = item.quantifier === 'none' ? 'Is not in list' : 'Is in list';
                const listLabel = options.ListLabels?.[item.list.listId] || item.list.listId;
                parts.push(`${verb} ${listLabel}`);
            } else if (IsSimpleFilter(item)) {
                const rule = this.ruleText(item, options);
                if (rule) parts.push(rule);
            }
        }
        const join = filter.logic === 'or' ? ' OR ' : ' AND ';
        return parts.join(join);
    }

    private buildHtml(filter: CompositeFilterDescriptor, depth: number, options: FilterSummaryOptions): string {
        const parts: string[] = [];
        const indent = '  '.repeat(depth);
        for (const item of filter.filters || []) {
            if (IsCompositeFilter(item)) {
                const inner = this.buildHtml(item, depth + 1, options);
                if (inner) {
                    parts.push(
                        `<span style="${HTML_STYLES.groupBracket}">(</span>\n${inner}\n${indent}<span style="${HTML_STYLES.groupBracket}">)</span>`,
                    );
                }
            } else if (IsRelatedFilter(item)) {
                const prefix = item.quantifier === 'none' ? 'Has no' : 'Has any';
                const label = this.relatedLabel(item, options);
                const inner = this.buildHtml(item.where, depth + 1, options);
                const head = `<span style="${HTML_STYLES.operator}">${prefix}</span> <span style="${HTML_STYLES.source}">${EscapeHtml(label)}</span>`;
                parts.push(
                    inner
                        ? `${head} <span style="${HTML_STYLES.operator}">where</span> <span style="${HTML_STYLES.groupBracket}">(</span>\n${inner}\n${indent}<span style="${HTML_STYLES.groupBracket}">)</span>`
                        : head,
                );
            } else if (IsListFilter(item)) {
                const verb = item.quantifier === 'none' ? 'Is not in list' : 'Is in list';
                const listLabel = options.ListLabels?.[item.list.listId] || item.list.listId;
                parts.push(
                    `<span style="${HTML_STYLES.operator}">${verb}</span> <span style="${HTML_STYLES.valueString}">"${EscapeHtml(listLabel)}"</span>`,
                );
            } else if (IsSimpleFilter(item)) {
                const rule = this.ruleHtml(item, options);
                if (rule) parts.push(rule);
            }
        }
        if (parts.length === 0) return '';
        const logicStyle = filter.logic === 'and' ? HTML_STYLES.logicAnd : HTML_STYLES.logicOr;
        const logicLabel = filter.logic === 'and' ? 'AND' : 'OR';
        const connector = `\n${indent}<span style="${logicStyle}">${logicLabel}</span>\n${indent}`;
        return `${indent}${parts.join(connector)}`;
    }

    private ruleText(rule: FilterDescriptor, options: FilterSummaryOptions): string {
        if (!rule.field) return '';
        const label = this.fieldLabel(rule.field, options);
        const op = OPERATOR_LABELS[rule.operator] || rule.operator;
        if (this.isNullOp(rule.operator)) return `${label} ${op}`;
        if (rule.operator === 'between' && Array.isArray(rule.value) && rule.value.length === 2) {
            return `${label} ${op} ${this.valueText(rule.value[0])} and ${this.valueText(rule.value[1])}`;
        }
        return `${label} ${op} ${this.valueText(rule.value)}`;
    }

    private ruleHtml(rule: FilterDescriptor, options: FilterSummaryOptions): string {
        if (!rule.field) return '';
        const { Source, Name } = ParseFilterField(rule.field);
        const fieldLabel = this.bareFieldLabel(rule.field, Name, options);
        const sourceLabel = Source ? this.sourceLabel(Source, options) : null;
        const fieldHtml = sourceLabel
            ? `<span style="${HTML_STYLES.source}">${EscapeHtml(sourceLabel)}</span> <span style="${HTML_STYLES.fieldName}">${EscapeHtml(fieldLabel)}</span>`
            : `<span style="${HTML_STYLES.fieldName}">${EscapeHtml(fieldLabel)}</span>`;
        const operatorHtml = `<span style="${HTML_STYLES.operator}">${EscapeHtml(OPERATOR_LABELS[rule.operator] || rule.operator)}</span>`;
        if (this.isNullOp(rule.operator)) return `${fieldHtml} ${operatorHtml}`;
        if (rule.operator === 'between' && Array.isArray(rule.value) && rule.value.length === 2) {
            return `${fieldHtml} ${operatorHtml} ${this.valueHtml(rule.value[0])} <span style="${HTML_STYLES.operator}">and</span> ${this.valueHtml(rule.value[1])}`;
        }
        return `${fieldHtml} ${operatorHtml} ${this.valueHtml(rule.value)}`;
    }

    private fieldLabel(stored: string, options: FilterSummaryOptions): string {
        const { Source, Name } = ParseFilterField(stored);
        const bare = this.bareFieldLabel(stored, Name, options);
        if (!Source) return bare;
        return `${this.sourceLabel(Source, options)} ${bare}`;
    }

    private bareFieldLabel(stored: string, name: string, options: FilterSummaryOptions): string {
        const hit = options.Fields?.find((f) => f.Name === stored || f.Name === name);
        return hit?.DisplayName || name;
    }

    private sourceLabel(source: string, options: FilterSummaryOptions): string {
        return options.SourceLabels?.[source] || source;
    }

    private isNullOp(op: FilterOperator | string): boolean {
        return ['isnull', 'isnotnull', 'isempty', 'isnotempty'].includes(op);
    }

    private formatRelativeDateText(val: RelativeDateValue): string {
        const unit = val.amount === 1 ? 'day' : 'days';
        return val.relative === 'last' ? `${val.amount} ${unit} ago` : `${val.amount} ${unit} from now`;
    }

    private valueText(value: unknown): string {
        if (value == null) return '';
        if (IsRelativeDateValue(value)) return this.formatRelativeDateText(value);
        if (Array.isArray(value)) return `[${value.map((v) => this.valueText(v)).join(', ')}]`;
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        return String(value);
    }

    private valueHtml(value: unknown): string {
        if (value == null) return '';
        if (IsRelativeDateValue(value)) {
            return `<span style="${HTML_STYLES.valueDate}">${EscapeHtml(this.formatRelativeDateText(value))}</span>`;
        }
        if (Array.isArray(value)) {
            return `(${value.map((v) => this.valueHtml(v)).join(', ')})`;
        }
        if (typeof value === 'boolean') {
            const style = value ? HTML_STYLES.valueTrue : HTML_STYLES.valueFalse;
            return `<span style="${style}">${value ? 'true' : 'false'}</span>`;
        }
        if (typeof value === 'number') {
            return `<span style="${HTML_STYLES.valueNumber}">${value}</span>`;
        }
        if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
            const d = new Date(value);
            if (!Number.isNaN(d.getTime())) {
                const formatted = d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
                return `<span style="${HTML_STYLES.valueDate}">${EscapeHtml(formatted)}</span>`;
            }
        }
        return `<span style="${HTML_STYLES.valueString}">"${EscapeHtml(String(value))}"</span>`;
    }
}

function EscapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
