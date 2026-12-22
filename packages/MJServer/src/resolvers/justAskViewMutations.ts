import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import {
    BUILT_IN_VIEW_TYPE_NAMES,
    NormalizeBuiltInViewTypeName,
    ValidateTypedViewConfig,
    type BuiltInViewTypeName,
} from '@memberjunction/viewing-core';

/**
 * Canonical Data Explorer view types supported by Just Ask view mutations (all 10 built-in ViewTypes).
 */
export const VALID_JUST_ASK_VIEW_TYPES: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

export type JustAskViewTypeName = BuiltInViewTypeName;

/**
 * Raw structured view mutation output returned by the LLM before deterministic validation.
 */
export interface RawJustAskViewMutation {
    WhereClause?: string | null;
    SmartFilterPrompt?: string | null;
    ClearFilter?: boolean | null;
    OrderBy?: string | null;
    Columns?: string[] | null;
    AddColumns?: string[] | null;
    RemoveColumns?: string[] | null;
    ViewTypeName?: string | null;
    GroupByField?: string | null;
    ViewTypeConfigJson?: string | null;
    ViewTypeConfig?: Record<string, unknown> | null;
    UserExplanation?: string | null;
}

/**
 * Deterministically validated and FLS-screened view mutation output safe to return to the client.
 * Every referenced field has been verified to exist on the target entity and to be readable
 * by the authenticated caller under Field-Level Security (FLS).
 */
export interface ValidatedJustAskViewMutation {
    WhereClause: string;
    HasWhereClauseChange: boolean;
    SmartFilterPrompt?: string;
    ClearFilter: boolean;
    OrderBy?: string;
    Columns?: string[];
    AddColumns?: string[];
    RemoveColumns?: string[];
    ViewTypeName?: JustAskViewTypeName;
    GroupByField?: string;
    ViewTypeConfigJson?: string;
    UserExplanation: string;
}

const ORDER_BY_SEGMENT_PATTERN =
    /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(ASC|DESC))?$/i;

function buildDeniedFieldSet(entityInfo: EntityInfo, user: UserInfo): Set<string> {
    const denied = entityInfo.EffectiveReadFieldSecurityApplies
        ? entityInfo.GetEffectiveDeniedReadFields(user)
        : new Set<string>();
    const lower = new Set<string>();
    for (const name of denied) {
        lower.add(name.trim().toLowerCase());
    }
    return lower;
}

function stripIdentifierQuotes(raw: string): string {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        return trimmed.slice(1, -1).trim();
    }
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return trimmed.slice(1, -1).trim();
    }
    if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

function resolveReadableField(
    candidate: string,
    contextLabel: string,
    entityInfo: EntityInfo,
    deniedLower: Set<string>
): EntityFieldInfo {
    const cleaned = stripIdentifierQuotes(candidate);
    if (!cleaned) {
        throw new Error(`Empty field reference in ${contextLabel} on entity '${entityInfo.Name}'.`);
    }
    const lower = cleaned.toLowerCase();
    const matched =
        entityInfo.Fields.find((f) => f.Name.toLowerCase() === lower) ??
        entityInfo.Fields.find((f) => f.DisplayName && f.DisplayName.toLowerCase() === lower);

    if (!matched) {
        throw new Error(
            `Unknown field '${cleaned}' in ${contextLabel} on entity '${entityInfo.Name}'.`
        );
    }
    if (deniedLower.has(matched.Name.toLowerCase())) {
        throw new Error(
            `Field-level security denied access to field '${matched.Name}' on entity '${entityInfo.Name}'.`
        );
    }
    return matched;
}

function validateOrderByClause(
    rawOrderBy: string | null | undefined,
    entityInfo: EntityInfo,
    deniedLower: Set<string>
): string | undefined {
    const trimmed = rawOrderBy?.trim();
    if (!trimmed) {
        return undefined;
    }

    const segments = trimmed.split(',');
    const normalizedSegments: string[] = [];

    for (const segment of segments) {
        const cleanedSegment = segment.trim();
        if (!cleanedSegment) {
            throw new Error(`Invalid OrderBy clause '${trimmed}': empty sort segment.`);
        }
        const match = ORDER_BY_SEGMENT_PATTERN.exec(cleanedSegment);
        if (!match) {
            throw new Error(
                `Invalid OrderBy clause '${trimmed}': only '<FieldName> [ASC|DESC]' clauses are permitted.`
            );
        }
        const fieldToken = match[1] ?? match[2] ?? match[3];
        const direction = match[4]?.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
        const resolved = resolveReadableField(fieldToken, 'OrderBy', entityInfo, deniedLower);
        normalizedSegments.push(`${resolved.Name} ${direction}`);
    }

    return normalizedSegments.length > 0 ? normalizedSegments.join(', ') : undefined;
}

function validateFieldList(
    rawFields: string[] | null | undefined,
    contextLabel: string,
    entityInfo: EntityInfo,
    deniedLower: Set<string>
): string[] | undefined {
    if (rawFields === undefined || rawFields === null) {
        return undefined;
    }
    if (!Array.isArray(rawFields)) {
        throw new Error(`Invalid ${contextLabel}: expected an array of field names.`);
    }

    const seen = new Set<string>();
    const normalized: string[] = [];

    for (const rawItem of rawFields) {
        if (typeof rawItem !== 'string') {
            throw new Error(`Invalid ${contextLabel}: field names must be strings.`);
        }
        const trimmed = rawItem.trim();
        if (!trimmed) {
            continue;
        }
        const resolved = resolveReadableField(trimmed, contextLabel, entityInfo, deniedLower);
        const key = resolved.Name.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            normalized.push(resolved.Name);
        }
    }

    return normalized.length > 0 ? normalized : undefined;
}

function validateViewTypeName(rawViewType: string | null | undefined): JustAskViewTypeName | undefined {
    const trimmed = rawViewType?.trim();
    if (!trimmed) {
        return undefined;
    }
    const canonical = NormalizeBuiltInViewTypeName(trimmed);
    if (!canonical) {
        throw new Error(
            `Unsupported view type '${trimmed}'. Supported view types: ${VALID_JUST_ASK_VIEW_TYPES.join(', ')}.`
        );
    }
    return canonical;
}

function validateViewTypeConfigJson(
    raw: RawJustAskViewMutation,
    targetViewType: JustAskViewTypeName | undefined,
    entityInfo: EntityInfo,
    deniedLower: Set<string>
): string | undefined {
    let parsedConfig: Record<string, unknown> | null = null;
    if (raw.ViewTypeConfig && typeof raw.ViewTypeConfig === 'object' && !Array.isArray(raw.ViewTypeConfig)) {
        parsedConfig = raw.ViewTypeConfig;
    } else if (typeof raw.ViewTypeConfigJson === 'string' && raw.ViewTypeConfigJson.trim().length > 0) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw.ViewTypeConfigJson);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`Invalid ViewTypeConfigJson: ${msg}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid ViewTypeConfigJson: expected a JSON object.');
        }
        parsedConfig = parsed as Record<string, unknown>;
    }

    if (!parsedConfig || Object.keys(parsedConfig).length === 0) {
        return undefined;
    }

    const effectiveType = targetViewType ?? 'Grid';
    const result = ValidateTypedViewConfig(effectiveType, parsedConfig, entityInfo, deniedLower);
    if (!result.Valid) {
        throw new Error(`Invalid ${effectiveType} ViewTypeConfigJson: ${result.Errors.join(' ')}`);
    }
    if (Object.keys(result.NormalizedConfig).length === 0) {
        return undefined;
    }
    return JSON.stringify(result.NormalizedConfig);
}

function normalizeWhereClause(rawWhere: string | null | undefined): string {
    const trimmed = rawWhere?.trim() ?? '';
    if (!trimmed) {
        return '';
    }
    return trimmed.toLowerCase().startsWith('where ')
        ? trimmed.substring(6).trim()
        : trimmed;
}

/**
 * Deterministically validates and normalizes an LLM-generated Just Ask view mutation payload
 * against the target entity's metadata and the authenticated caller's Field-Level Security (FLS)
 * read permissions. Fails closed on any unknown field, FLS-denied field, invalid sort syntax,
 * or unsupported view type.
 */
export function ValidateJustAskViewMutationResult(
    raw: RawJustAskViewMutation,
    entityInfo: EntityInfo,
    user: UserInfo,
    currentViewType?: string
): ValidatedJustAskViewMutation {
    const deniedLower = buildDeniedFieldSet(entityInfo, user);

    const whereClause = normalizeWhereClause(raw.WhereClause);
    const clearFilter = whereClause.length === 0 && raw.ClearFilter === true;
    const hasWhereClauseChange = whereClause.length > 0 || clearFilter;
    const smartFilterPrompt = whereClause.length > 0 ? raw.SmartFilterPrompt?.trim() || undefined : undefined;

    const orderBy = validateOrderByClause(raw.OrderBy, entityInfo, deniedLower);
    const columns = validateFieldList(raw.Columns, 'Columns', entityInfo, deniedLower);
    const addColumns = validateFieldList(raw.AddColumns, 'AddColumns', entityInfo, deniedLower);
    const removeColumns = validateFieldList(raw.RemoveColumns, 'RemoveColumns', entityInfo, deniedLower);
    const viewTypeName = validateViewTypeName(raw.ViewTypeName);
    const groupByField = raw.GroupByField?.trim()
        ? resolveReadableField(raw.GroupByField, 'GroupByField', entityInfo, deniedLower).Name
        : undefined;
    const effectiveTypeForConfig = viewTypeName ?? (currentViewType ? NormalizeBuiltInViewTypeName(currentViewType) ?? undefined : undefined);
    const viewTypeConfigJson = validateViewTypeConfigJson(raw, effectiveTypeForConfig, entityInfo, deniedLower);
    const userExplanation = raw.UserExplanation?.trim() ?? '';

    return {
        WhereClause: whereClause,
        HasWhereClauseChange: hasWhereClauseChange,
        ...(smartFilterPrompt ? { SmartFilterPrompt: smartFilterPrompt } : {}),
        ClearFilter: clearFilter,
        ...(orderBy ? { OrderBy: orderBy } : {}),
        ...(columns ? { Columns: columns } : {}),
        ...(addColumns ? { AddColumns: addColumns } : {}),
        ...(removeColumns ? { RemoveColumns: removeColumns } : {}),
        ...(viewTypeName ? { ViewTypeName: viewTypeName } : {}),
        ...(groupByField ? { GroupByField: groupByField } : {}),
        ...(viewTypeConfigJson ? { ViewTypeConfigJson: viewTypeConfigJson } : {}),
        UserExplanation: userExplanation,
    };
}
