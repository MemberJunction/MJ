import {
    EntityFieldInfo,
    EntityInfo,
    IsRelativeDateValue,
    UserInfo,
    type CompositeFilterDescriptor,
    type FilterDescriptor,
    type FilterNode,
    type ListFilterDescriptor,
    type RelatedFilterDescriptor,
    type RelatedFilterQuantifier,
    type RelatedFilterReference,
} from '@memberjunction/core';
import {
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IFilterItem,
    MJUserViewEntity_IFilterState,
    MJUserViewEntity_IGridColumnSetting,
    MJUserViewEntity_ISortStateItem,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, type OpenResourceCommand } from '@memberjunction/ai-core-plus';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BUILT_IN_VIEW_TYPE_NAMES,
    NormalizeBuiltInViewTypeName,
    ValidateTypedViewConfig,
    VIEW_TYPE_CONFIG_SCHEMAS,
    type BuiltInViewTypeName,
} from '@memberjunction/viewing-core';

/** DisplayState payload preserving all active view-type defaultMode keys (grid, cards, timeline, chart, pivot, kanban, calendar, map, etc.). */
export type ValidatedUserViewDisplayState = Omit<MJUserViewEntity_IDisplayState, 'defaultMode'> & {
    defaultMode: string;
};

/** JSON scalar primitive supported across User View action parameters and filter leaves. */
export type UserViewJsonScalar = string | number | boolean | null;

/** JSON object map used for dynamic User View parameter validation. */
export interface UserViewJsonObject {
    [key: string]: UserViewJsonValue | undefined;
}

/** Recursive JSON value accepted by User View parameter parsers and validators. */
export type UserViewJsonValue = UserViewJsonScalar | UserViewJsonObject | UserViewJsonValue[];

/** Non-exported internal column input accepted by Create/Update User View. */
export type UserViewColumnInput = string | Partial<MJUserViewEntity_IGridColumnSetting>;

/** Non-exported internal sort input accepted by Create/Update User View. */
export type UserViewSortInput =
    | string
    | Array<{ field?: string; direction?: string; dir?: string }>;

/**
 * Known JSON keys inside `DisplayState` (including view-type-specific configs) that hold
 * target entity field name(s) and must therefore be checked against FLS read permissions.
 */
const DISPLAY_STATE_FIELD_KEYS: ReadonlySet<string> = new Set([
    'datefieldname',
    'datefield',
    'startdatefield',
    'startfieldname',
    'enddatefield',
    'enddatefieldname',
    'endfieldname',
    'latitudefield',
    'longitudefield',
    'latfield',
    'lngfield',
    'locationfield',
    'regionfield',
    'groupbyfield',
    'swimlanefield',
    'summaryfield',
    'tagfield',
    'colorfield',
    'colorbyfield',
    'coverfield',
    'labelfield',
    'titlefield',
    'subtitlefield',
    'descriptionfield',
    'field',
    'fieldname',
    'sortfield',
    'sortbyfield',
    'dimensionfields',
    'dimensions',
    'displayfields',
    'footerfields',
    'fields',
    'columns',
    'pinnedleftfields',
    'pinnedrightfields',
    'valuefield',
    'secondaryvaluefield',
    'weightfield',
    'metricfield',
    'categoryfield',
    'seriesfield',
    'rowfields',
    'columnfields',
    'metricfields',
    'values',
    'badgefield',
    'avatarfield',
    'duedatefield',
    'priorityfield',
    'progressfield',
    'cardfields',
    'titlefields',
    'thumbnailfields',
    'xfield',
    'yfield',
    'sizefield',
]);

/**
 * Computes the lowercased set of read-denied field names from role-level FLS (`EntityInfo.GetDeniedReadFields`).
 */
export function CollectDeniedReadFieldNames(entityInfo: EntityInfo, contextUser: UserInfo): Set<string> {
    const denied = new Set<string>();
    if (typeof entityInfo.GetDeniedReadFields === 'function') {
        for (const name of entityInfo.GetDeniedReadFields(contextUser)) {
            const trimmed = name.trim().toLowerCase();
            if (trimmed.length > 0) {
                denied.add(trimmed);
            }
        }
    }
    return denied;
}

/**
 * Returns true if `fieldName` is denied for read access by either role-level FLS
 * (`deniedReadFields`) or active agent policy `deniedFieldPatterns`.
 */
export function IsFieldReadDenied(
    fieldName: string,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): boolean {
    const normalized = fieldName.trim();
    if (!normalized) {
        return false;
    }
    if (deniedReadFields.has(normalized.toLowerCase())) {
        return true;
    }
    if (agentDeniedPatterns.length > 0) {
        const probe: Record<string, number> = { [normalized]: 1 };
        const masked = AgentUserPolicyEngine.Instance.MaskRecordFields(probe, [...agentDeniedPatterns]);
        if (!(normalized in masked)) {
            return true;
        }
    }
    return false;
}

/**
 * Resolves a field name case-insensitively against `entityInfo.Fields`.
 */
export function FindEntityField(entityInfo: EntityInfo, fieldName: string): EntityFieldInfo | undefined {
    const target = fieldName.trim().toLowerCase();
    if (!target) {
        return undefined;
    }
    return entityInfo.Fields.find((f) => f.Name.trim().toLowerCase() === target);
}

/**
 * Builds default visible columns for `entityInfo`, scrubbing any field the caller cannot read.
 */
export function BuildDefaultColumnSettings(
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): MJUserViewEntity_IGridColumnSetting[] {
    const settings: MJUserViewEntity_IGridColumnSetting[] = [];
    for (const f of entityInfo.Fields) {
        if (!f.DefaultInView) {
            continue;
        }
        if (IsFieldReadDenied(f.Name, deniedReadFields, agentDeniedPatterns)) {
            continue;
        }
        settings.push({
            ID: f.ID,
            DisplayName: f.DisplayNameOrName,
            Name: f.Name,
            hidden: false,
            width: f.DefaultColumnWidth,
            orderIndex: settings.length,
        });
    }
    return settings;
}

/**
 * Scrubs any FLS-denied columns out of an existing `columnSettings` array.
 */
export function ScrubDeniedColumnSettings(
    columns: readonly MJUserViewEntity_IGridColumnSetting[],
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): MJUserViewEntity_IGridColumnSetting[] {
    return columns.filter((col) => {
        if (!col?.Name) {
            return false;
        }
        return !IsFieldReadDenied(col.Name, deniedReadFields, agentDeniedPatterns);
    });
}

/**
 * Parses, validates, and FLS-checks explicit `Columns` input into canonical `MJUserViewEntity_IGridColumnSetting[]`.
 */
export function ValidateAndBuildColumns(
    rawColumns: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams
): { columns: MJUserViewEntity_IGridColumnSetting[] } | { error: ActionResultSimple } {
    if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'Columns must be a non-empty array of field names or column setting objects.',
                Params: params.Params,
            },
        };
    }

    const result: MJUserViewEntity_IGridColumnSetting[] = [];
    for (let i = 0; i < rawColumns.length; i++) {
        const entry = rawColumns[i] as UserViewColumnInput | null | undefined;
        const rawName = typeof entry === 'string' ? entry : entry && typeof entry === 'object' ? entry.Name : undefined;
        if (typeof rawName !== 'string' || rawName.trim().length === 0) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: `Columns[${i}] must specify a valid field Name.`,
                    Params: params.Params,
                },
            };
        }

        const trimmedName = rawName.trim();
        if (IsFieldReadDenied(trimmedName, deniedReadFields, agentDeniedPatterns)) {
            return {
                error: flsDeniedError(trimmedName, entityInfo.Name, 'Columns', params),
            };
        }

        const fieldMeta = FindEntityField(entityInfo, trimmedName);
        if (!fieldMeta) {
            return {
                error: unknownFieldError(trimmedName, entityInfo.Name, 'Columns', params),
            };
        }

        const customSetting = typeof entry === 'object' && entry !== null ? entry : undefined;
        result.push({
            ...customSetting,
            ID: customSetting?.ID ?? fieldMeta.ID,
            Name: fieldMeta.Name,
            DisplayName: customSetting?.DisplayName ?? fieldMeta.DisplayNameOrName,
            hidden: customSetting?.hidden ?? false,
            width: customSetting?.width ?? fieldMeta.DefaultColumnWidth,
            orderIndex: customSetting?.orderIndex ?? result.length,
        });
    }

    return { columns: result };
}

/**
 * Parses, validates, and FLS-checks `SortBy` input into canonical `MJUserViewEntity_ISortStateItem[]`.
 */
export function ValidateAndNormalizeSortBy(
    rawSortBy: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams
): { sortItems: MJUserViewEntity_ISortStateItem[] } | { error: ActionResultSimple } {
    const parsedItems = parseSortByItems(rawSortBy);
    if ('error' in parsedItems) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: parsedItems.error,
                Params: params.Params,
            },
        };
    }

    const normalized: MJUserViewEntity_ISortStateItem[] = [];
    for (const item of parsedItems.items) {
        if (IsFieldReadDenied(item.field, deniedReadFields, agentDeniedPatterns)) {
            return {
                error: flsDeniedError(item.field, entityInfo.Name, 'SortBy', params),
            };
        }
        const fieldMeta = FindEntityField(entityInfo, item.field);
        if (!fieldMeta) {
            return {
                error: unknownFieldError(item.field, entityInfo.Name, 'SortBy', params),
            };
        }
        normalized.push({
            field: fieldMeta.Name,
            direction: item.direction,
        });
    }
    return { sortItems: normalized };
}

function parseSortByItems(
    rawSortBy: UserViewJsonValue | undefined
): { items: Array<{ field: string; direction: 'asc' | 'desc' }> } | { error: string } {
    if (typeof rawSortBy === 'string') {
        const trimmed = rawSortBy.trim();
        if (!trimmed) {
            return { items: [] };
        }
        const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
        const items: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
        for (const part of parts) {
            const tokens = part.split(/\s+/);
            if (tokens.length > 2) {
                return { error: `Invalid SortBy clause '${part}'. Expected 'FieldName [ASC|DESC]'.` };
            }
            const field = tokens[0].replace(/^[\["]|[\]"]$/g, '');
            const rawDir = (tokens[1] ?? 'asc').toLowerCase();
            if (rawDir !== 'asc' && rawDir !== 'desc') {
                return { error: `Invalid sort direction '${tokens[1]}' for field '${field}'. Use 'asc' or 'desc'.` };
            }
            items.push({ field, direction: rawDir });
        }
        return { items };
    }

    if (Array.isArray(rawSortBy)) {
        const items: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
        for (let i = 0; i < rawSortBy.length; i++) {
            const raw = rawSortBy[i];
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return { error: `SortBy[${i}] must be an object with a non-empty 'field' string.` };
            }
            const rawField = raw['field'];
            if (typeof rawField !== 'string' || !rawField.trim()) {
                return { error: `SortBy[${i}] must be an object with a non-empty 'field' string.` };
            }
            const rawDirection = raw['direction'];
            const rawDir = raw['dir'];
            const dirCandidate =
                typeof rawDirection === 'string'
                    ? rawDirection
                    : typeof rawDir === 'string'
                      ? rawDir
                      : 'asc';
            const dirLower = dirCandidate.trim().toLowerCase();
            if (dirLower !== 'asc' && dirLower !== 'desc') {
                return { error: `SortBy[${i}] has invalid direction '${dirCandidate}'. Use 'asc' or 'desc'.` };
            }
            items.push({ field: rawField.trim(), direction: dirLower });
        }
        return { items };
    }

    return { error: 'SortBy must be an array of { field, direction } items or a comma-separated sort string.' };
}

/** Optional metadata context enabling multi-entity FLS and CanRead validation inside `related` filter nodes. */
export interface FilterValidationContext {
    Entities?: readonly EntityInfo[];
    ContextUser?: UserInfo;
}

/**
 * Validates and FLS-checks a `FilterState` composite tree (including PR #7481 `related`, `list`,
 * and rolling-date nodes), normalizing field names to canonical entity field names.
 */
export function ValidateAndNormalizeFilterState(
    rawFilter: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    context?: FilterValidationContext
): { filterState: CompositeFilterDescriptor } | { error: ActionResultSimple } {
    if (!rawFilter || typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'FilterStateJson must be a JSON object matching { logic: "and" | "or", filters: [...] }.',
                Params: params.Params,
            },
        };
    }

    // Support convenience single-leaf object (simple, related, or list) by wrapping in an 'and' group
    if (
        !Array.isArray(rawFilter['filters']) &&
        (typeof rawFilter['field'] === 'string' || 'related' in rawFilter || 'list' in rawFilter)
    ) {
        const leafResult = validateFilterNode(
            rawFilter,
            entityInfo,
            deniedReadFields,
            agentDeniedPatterns,
            params,
            context
        );
        if ('error' in leafResult) {
            return leafResult;
        }
        return { filterState: { logic: 'and', filters: [leafResult.node] } };
    }

    const rawLogic = typeof rawFilter['logic'] === 'string' ? rawFilter['logic'].trim().toLowerCase() : 'and';
    if (rawLogic !== 'and' && rawLogic !== 'or') {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `FilterStateJson logic must be 'and' or 'or' (received '${String(rawFilter['logic'])}').`,
                Params: params.Params,
            },
        };
    }
    const rawFilters = rawFilter['filters'];
    if (!Array.isArray(rawFilters)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'FilterStateJson must contain a "filters" array.',
                Params: params.Params,
            },
        };
    }

    const normalizedChildren: FilterNode[] = [];
    for (const child of rawFilters) {
        const checked = validateFilterNode(child, entityInfo, deniedReadFields, agentDeniedPatterns, params, context);
        if ('error' in checked) {
            return checked;
        }
        normalizedChildren.push(checked.node);
    }

    return {
        filterState: {
            logic: rawLogic,
            filters: normalizedChildren,
        },
    };
}

function isListFilterCandidate(node: UserViewJsonObject): boolean {
    return 'list' in node && 'quantifier' in node && !('where' in node);
}

function isRelatedFilterCandidate(node: UserViewJsonObject): boolean {
    return 'related' in node && 'quantifier' in node && 'where' in node;
}

function validateFilterNode(
    node: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    context?: FilterValidationContext
): { node: FilterNode } | { error: ActionResultSimple } {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'Each node in FilterStateJson.filters must be an object.',
                Params: params.Params,
            },
        };
    }

    if (isListFilterCandidate(node)) {
        return validateListFilterNode(node, params);
    }
    if (isRelatedFilterCandidate(node)) {
        return validateRelatedFilterNode(node, entityInfo, deniedReadFields, agentDeniedPatterns, params, context);
    }

    const nestedFilters = node['filters'];
    const nestedLogic = node['logic'];
    if (Array.isArray(nestedFilters) || typeof nestedLogic === 'string') {
        const rawLogic = typeof nestedLogic === 'string' ? nestedLogic.trim().toLowerCase() : 'and';
        if (rawLogic !== 'and' && rawLogic !== 'or') {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: `Nested filter group logic must be 'and' or 'or'.`,
                    Params: params.Params,
                },
            };
        }
        if (!Array.isArray(nestedFilters)) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: 'Nested filter group must include a "filters" array.',
                    Params: params.Params,
                },
            };
        }
        const children: FilterNode[] = [];
        for (const child of nestedFilters) {
            const res = validateFilterNode(child, entityInfo, deniedReadFields, agentDeniedPatterns, params, context);
            if ('error' in res) {
                return res;
            }
            children.push(res.node);
        }
        return { node: { logic: rawLogic, filters: children } };
    }

    const rawField = node['field'];
    if (typeof rawField !== 'string' || !rawField.trim()) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'Filter leaf node must specify a non-empty "field" string.',
                Params: params.Params,
            },
        };
    }
    const rawOperator = node['operator'];
    if (typeof rawOperator !== 'string' || !rawOperator.trim()) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `Filter leaf node for field '${rawField}' must specify a non-empty "operator" string.`,
                Params: params.Params,
            },
        };
    }

    const fieldName = rawField.trim();
    if (IsFieldReadDenied(fieldName, deniedReadFields, agentDeniedPatterns)) {
        return {
            error: flsDeniedError(fieldName, entityInfo.Name, 'FilterStateJson', params),
        };
    }

    const fieldMeta = FindEntityField(entityInfo, fieldName);
    if (!fieldMeta) {
        return {
            error: unknownFieldError(fieldName, entityInfo.Name, 'FilterStateJson', params),
        };
    }

    const rawValue = node['value'];
    let leafValue: FilterDescriptor['value'] = undefined;
    if (
        typeof rawValue === 'string' ||
        typeof rawValue === 'number' ||
        typeof rawValue === 'boolean' ||
        rawValue === null ||
        Array.isArray(rawValue) ||
        IsRelativeDateValue(rawValue)
    ) {
        leafValue = rawValue;
    }

    return {
        node: {
            field: fieldMeta.Name,
            operator: rawOperator.trim() as FilterDescriptor['operator'],
            value: leafValue,
        },
    };
}

function validateQuantifier(raw: UserViewJsonValue | undefined): RelatedFilterQuantifier | null {
    if (raw === 'any' || raw === 'none') {
        return raw;
    }
    return null;
}

function validateListFilterNode(
    node: UserViewJsonObject,
    params: RunActionParams
): { node: ListFilterDescriptor } | { error: ActionResultSimple } {
    const quantifier = validateQuantifier(node['quantifier']);
    if (!quantifier) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `List filter node must specify quantifier 'any' or 'none'.`,
                Params: params.Params,
            },
        };
    }
    const rawList = node['list'];
    if (!rawList || typeof rawList !== 'object' || Array.isArray(rawList)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'List filter node must specify a "list" object with a non-empty "listId".',
                Params: params.Params,
            },
        };
    }
    const rawListId = rawList['listId'];
    if (typeof rawListId !== 'string' || !rawListId.trim()) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'List filter node must specify a non-empty "list.listId" string.',
                Params: params.Params,
            },
        };
    }
    return {
        node: {
            list: { listId: rawListId.trim() },
            quantifier,
        },
    };
}

function validateRelatedFilterNode(
    node: UserViewJsonObject,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    context?: FilterValidationContext
): { node: RelatedFilterDescriptor } | { error: ActionResultSimple } {
    const quantifier = validateQuantifier(node['quantifier']);
    if (!quantifier) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `Related filter node must specify quantifier 'any' or 'none'.`,
                Params: params.Params,
            },
        };
    }
    const rawRelated = node['related'];
    if (!rawRelated || typeof rawRelated !== 'object' || Array.isArray(rawRelated)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'Related filter node must specify a "related" relationship object.',
                Params: params.Params,
            },
        };
    }

    const kind = rawRelated['kind'];
    let normalizedRelated: RelatedFilterReference;
    let targetEntityName: string | undefined;

    if (kind === 'forward') {
        const rawField = rawRelated['field'];
        if (typeof rawField !== 'string' || !rawField.trim()) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: 'Forward related filter must specify a non-empty "field" string.',
                    Params: params.Params,
                },
            };
        }
        const fieldName = rawField.trim();
        if (IsFieldReadDenied(fieldName, deniedReadFields, agentDeniedPatterns)) {
            return { error: flsDeniedError(fieldName, entityInfo.Name, 'FilterStateJson', params) };
        }
        const fieldMeta = FindEntityField(entityInfo, fieldName);
        if (!fieldMeta) {
            return { error: unknownFieldError(fieldName, entityInfo.Name, 'FilterStateJson', params) };
        }
        const rawRelEntity = typeof rawRelated['relatedEntity'] === 'string' ? rawRelated['relatedEntity'].trim() : '';
        targetEntityName = rawRelEntity || fieldMeta.RelatedEntity?.trim() || undefined;
        normalizedRelated = {
            kind: 'forward',
            field: fieldMeta.Name,
            ...(targetEntityName ? { relatedEntity: targetEntityName } : {}),
        };
    } else if (kind === 'reverse') {
        const rawRelEntity = rawRelated['relatedEntity'];
        const rawJoinField = rawRelated['joinField'];
        if (typeof rawRelEntity !== 'string' || !rawRelEntity.trim() || typeof rawJoinField !== 'string' || !rawJoinField.trim()) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: 'Reverse related filter must specify non-empty "relatedEntity" and "joinField" strings.',
                    Params: params.Params,
                },
            };
        }
        const rawKeyField = typeof rawRelated['entityKeyField'] === 'string' ? rawRelated['entityKeyField'].trim() : '';
        if (rawKeyField) {
            if (IsFieldReadDenied(rawKeyField, deniedReadFields, agentDeniedPatterns)) {
                return { error: flsDeniedError(rawKeyField, entityInfo.Name, 'FilterStateJson', params) };
            }
            if (!FindEntityField(entityInfo, rawKeyField)) {
                return { error: unknownFieldError(rawKeyField, entityInfo.Name, 'FilterStateJson', params) };
            }
        }
        targetEntityName = rawRelEntity.trim();
        normalizedRelated = {
            kind: 'reverse',
            relatedEntity: targetEntityName,
            joinField: rawJoinField.trim(),
            ...(rawKeyField ? { entityKeyField: rawKeyField } : {}),
        };
    } else if (kind === 'polymorphic') {
        const rawRelEntity = rawRelated['relatedEntity'];
        const rawRecordIdField = rawRelated['recordIdField'];
        if (typeof rawRelEntity !== 'string' || !rawRelEntity.trim() || typeof rawRecordIdField !== 'string' || !rawRecordIdField.trim()) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: 'Polymorphic related filter must specify non-empty "relatedEntity" and "recordIdField" strings.',
                    Params: params.Params,
                },
            };
        }
        targetEntityName = rawRelEntity.trim();
        normalizedRelated = {
            kind: 'polymorphic',
            relatedEntity: targetEntityName,
            recordIdField: rawRecordIdField.trim(),
        };
    } else {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `Related filter "kind" must be 'forward', 'reverse', or 'polymorphic'.`,
                Params: params.Params,
            },
        };
    }

    const rawWhere = node['where'];
    const targetEntityInfo = targetEntityName && context?.Entities
        ? context.Entities.find((e) => e.Name.trim().toLowerCase() === targetEntityName!.trim().toLowerCase())
        : undefined;
    if (targetEntityInfo && context?.ContextUser) {
        if (!targetEntityInfo.GetUserPermisions(context.ContextUser)?.CanRead) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `User does not have read permission on related entity '${targetEntityInfo.Name}'.`,
                    Params: params.Params,
                },
            };
        }
        const targetDenied = CollectDeniedReadFieldNames(targetEntityInfo, context.ContextUser);
        if (normalizedRelated.kind === 'reverse') {
            if (IsFieldReadDenied(normalizedRelated.joinField, targetDenied, agentDeniedPatterns)) {
                return { error: flsDeniedError(normalizedRelated.joinField, targetEntityInfo.Name, 'FilterStateJson', params) };
            }
            if (!FindEntityField(targetEntityInfo, normalizedRelated.joinField)) {
                return { error: unknownFieldError(normalizedRelated.joinField, targetEntityInfo.Name, 'FilterStateJson', params) };
            }
        } else if (normalizedRelated.kind === 'polymorphic') {
            if (IsFieldReadDenied(normalizedRelated.recordIdField, targetDenied, agentDeniedPatterns)) {
                return { error: flsDeniedError(normalizedRelated.recordIdField, targetEntityInfo.Name, 'FilterStateJson', params) };
            }
            if (!FindEntityField(targetEntityInfo, normalizedRelated.recordIdField)) {
                return { error: unknownFieldError(normalizedRelated.recordIdField, targetEntityInfo.Name, 'FilterStateJson', params) };
            }
        }
        const checkedWhere = ValidateAndNormalizeFilterState(
            rawWhere,
            targetEntityInfo,
            targetDenied,
            agentDeniedPatterns,
            params,
            context
        );
        if ('error' in checkedWhere) {
            return checkedWhere;
        }
        return {
            node: {
                related: normalizedRelated,
                quantifier,
                where: checkedWhere.filterState,
            },
        };
    }

    // When target entity metadata is unavailable (e.g. lightweight validation unit test without catalog),
    // verify the `where` clause is structurally a valid composite filter group and check each leaf for
    // denied field patterns so restricted field names cannot slip through unvalidated.
    const structuralWhere = validateStructuralCompositeFilter(rawWhere, deniedReadFields, agentDeniedPatterns, entityInfo.Name, params);
    if ('error' in structuralWhere) {
        return structuralWhere;
    }
    return {
        node: {
            related: normalizedRelated,
            quantifier,
            where: structuralWhere.filterState,
        },
    };
}

function validateStructuralCompositeFilter(
    rawWhere: UserViewJsonValue | undefined,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    entityName: string,
    params: RunActionParams
): { filterState: CompositeFilterDescriptor } | { error: ActionResultSimple } {
    if (!rawWhere || typeof rawWhere !== 'object' || Array.isArray(rawWhere) || !Array.isArray(rawWhere['filters'])) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'Related filter node must specify a "where" composite filter object with a "filters" array.',
                Params: params.Params,
            },
        };
    }
    const whereLogic = typeof rawWhere['logic'] === 'string' ? rawWhere['logic'].trim().toLowerCase() : 'and';
    if (whereLogic !== 'and' && whereLogic !== 'or') {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `Related filter "where.logic" must be 'and' or 'or'.`,
                Params: params.Params,
            },
        };
    }
    const children: FilterNode[] = [];
    for (const item of rawWhere['filters']) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: 'Each node in a related filter "where.filters" must be an object.',
                    Params: params.Params,
                },
            };
        }
        if (isListFilterCandidate(item)) {
            const listRes = validateListFilterNode(item, params);
            if ('error' in listRes) return listRes;
            children.push(listRes.node);
        } else if (Array.isArray(item['filters']) || typeof item['logic'] === 'string') {
            const nested = validateStructuralCompositeFilter(item, deniedReadFields, agentDeniedPatterns, entityName, params);
            if ('error' in nested) return nested;
            children.push(nested.filterState);
        } else {
            const rawField = item['field'];
            const rawOperator = item['operator'];
            if (typeof rawField !== 'string' || !rawField.trim() || typeof rawOperator !== 'string' || !rawOperator.trim()) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'INVALID_FILTER',
                        Message: 'Each leaf in a related filter "where.filters" must specify non-empty "field" and "operator".',
                        Params: params.Params,
                    },
                };
            }
            if (IsFieldReadDenied(rawField.trim(), deniedReadFields, agentDeniedPatterns)) {
                return { error: flsDeniedError(rawField.trim(), entityName, 'FilterStateJson', params) };
            }
            children.push({
                field: rawField.trim(),
                operator: rawOperator.trim() as FilterDescriptor['operator'],
                value: item['value'],
            });
        }
    }
    return {
        filterState: {
            logic: whereLogic,
            filters: children,
        },
    };
}

/** Optional context allowing `ValidateDisplayState` to type-check `viewTypeConfigs` entries against `VIEW_TYPE_CONFIG_SCHEMAS`. */
export interface DisplayStateValidationContext {
    ActiveViewTypeName?: string;
    ViewTypeNameById?: UUIDMap<string>;
}

/**
 * Validates and normalizes a strongly-typed `ViewTypeConfigJson` object for a specific built-in
 * ViewType against `VIEW_TYPE_CONFIG_SCHEMAS`, enforcing enum constraints, entity field existence,
 * role-level FLS read-denials, and active agent policy `deniedFieldPatterns`.
 */
export function ValidateAndNormalizeViewTypeConfig(
    viewTypeName: string,
    rawConfig: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    paramName: string = 'ViewTypeConfigJson'
): { normalizedConfig: Record<string, unknown>; viewType: BuiltInViewTypeName } | { error: ActionResultSimple } {
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `${paramName} must be a JSON object matching the schema for view type '${viewTypeName}'.`,
                Params: params.Params,
            },
        };
    }

    const canonicalType = NormalizeBuiltInViewTypeName(viewTypeName);
    if (!canonicalType) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: `Unsupported view type '${viewTypeName}' in ${paramName}. Valid built-in types: ${BUILT_IN_VIEW_TYPE_NAMES.join(', ')}.`,
                Params: params.Params,
            },
        };
    }

    // Check role FLS + agent-policy denied patterns over any field references first so restricted fields fail with PERMISSION_DENIED
    const deepFieldRefs = extractDisplayStateFieldRefs(rawConfig);
    for (const fieldRef of deepFieldRefs) {
        if (IsFieldReadDenied(fieldRef, deniedReadFields, agentDeniedPatterns)) {
            return { error: flsDeniedError(fieldRef, entityInfo.Name, paramName, params) };
        }
    }

    const validation = ValidateTypedViewConfig(
        canonicalType,
        rawConfig as Record<string, unknown>,
        entityInfo,
        deniedReadFields
    );

    // Also verify all schema-resolved field references against agent-policy patterns
    for (const fieldRef of validation.ReferencedFields) {
        if (IsFieldReadDenied(fieldRef, deniedReadFields, agentDeniedPatterns)) {
            return { error: flsDeniedError(fieldRef, entityInfo.Name, paramName, params) };
        }
    }

    if (!validation.Valid) {
        const hasFlsError = validation.Errors.some((e) => e.toLowerCase().includes('fls-restricted'));
        const validProps = VIEW_TYPE_CONFIG_SCHEMAS[canonicalType].Properties.map((p) => p.Name).join(', ');
        return {
            error: {
                Success: false,
                ResultCode: hasFlsError ? 'PERMISSION_DENIED' : 'INVALID_FILTER',
                Message: `Invalid ${canonicalType} configuration in ${paramName}: ${validation.Errors.join(' ')}`,
                Params: params.Params,
                ErrorRecovery: {
                    Retryable: true,
                    RecoverySuggestion: `Fix the ${canonicalType} properties and retry. Valid ${canonicalType} keys: ${validProps}.`,
                    InvalidParams: [
                        {
                            ParamName: paramName,
                            Reason: validation.Errors.join('; '),
                        },
                    ],
                },
            },
        };
    }

    return {
        normalizedConfig: validation.NormalizedConfig,
        viewType: canonicalType,
    };
}

/**
 * Merges a validated, normalized view-type configuration object into `DisplayState.viewTypeConfigs`
 * for the target ViewType (preserving other ViewTypes' configs and shallow-merging existing keys).
 */
export function MergeViewTypeConfigIntoDisplayState(
    existingDisplayState: ValidatedUserViewDisplayState | null,
    viewTypeId: string | null,
    viewTypeName: string,
    normalizedConfig: Record<string, unknown>,
    updateDefaultMode: boolean = true
): ValidatedUserViewDisplayState {
    const base: ValidatedUserViewDisplayState = existingDisplayState
        ? { ...existingDisplayState }
        : { defaultMode: normalizeDefaultMode(viewTypeName) };

    if (updateDefaultMode) {
        base.defaultMode = normalizeDefaultMode(viewTypeName);
    }

    const configKey = viewTypeId ?? viewTypeName;
    const rawEntries = (base as Record<string, unknown>)['viewTypeConfigs'];
    const entries: Array<{ viewTypeId: string; config: Record<string, unknown> }> = Array.isArray(rawEntries)
        ? rawEntries
              .filter((e): e is { viewTypeId: string; config: Record<string, unknown> } =>
                  Boolean(e && typeof e === 'object' && typeof (e as Record<string, unknown>)['viewTypeId'] === 'string')
              )
              .map((e) => ({ viewTypeId: e.viewTypeId, config: { ...(e.config ?? {}) } }))
        : [];

    const existingIdx = entries.findIndex(
        (e) =>
            UUIDsEqual(e.viewTypeId, configKey) ||
            e.viewTypeId.trim().toLowerCase() === viewTypeName.trim().toLowerCase()
    );
    if (existingIdx >= 0) {
        entries[existingIdx] = {
            viewTypeId: configKey,
            config: {
                ...entries[existingIdx].config,
                ...normalizedConfig,
            },
        };
    } else {
        entries.push({
            viewTypeId: configKey,
            config: { ...normalizedConfig },
        });
    }

    (base as Record<string, unknown>)['viewTypeConfigs'] = entries;
    return base;
}

/**
 * Validates `DisplayStateJson` structure, alternateBaseView usability (if pinned),
 * per-view-type `viewTypeConfigs` against `VIEW_TYPE_CONFIG_SCHEMAS`,
 * and ensures no field-referencing properties inside `DisplayState` touch FLS-denied fields.
 */
export function ValidateDisplayState(
    rawDisplayState: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    context?: DisplayStateValidationContext
): { displayState: ValidatedUserViewDisplayState } | { error: ActionResultSimple } {
    if (!rawDisplayState || typeof rawDisplayState !== 'object' || Array.isArray(rawDisplayState)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_FILTER',
                Message: 'DisplayStateJson must be a JSON object.',
                Params: params.Params,
            },
        };
    }

    const state: UserViewJsonObject = { ...rawDisplayState };
    const altBaseView = state['alternateBaseView'] ?? state['AlternateBaseView'];
    if (typeof altBaseView === 'string' && altBaseView.trim().length > 0) {
        const abv = entityInfo.GetAlternateBaseView?.(altBaseView.trim());
        if (!abv || !abv.IsUsable) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: `AlternateBaseView '${altBaseView.trim()}' is not registered or not usable on entity '${entityInfo.Name}'.`,
                    Params: params.Params,
                },
            };
        }
    }

    const referencedFields = extractDisplayStateFieldRefs(state);
    for (const fieldRef of referencedFields) {
        if (IsFieldReadDenied(fieldRef, deniedReadFields, agentDeniedPatterns)) {
            return {
                error: flsDeniedError(fieldRef, entityInfo.Name, 'DisplayStateJson', params),
            };
        }
    }

    const normalizedMode = normalizeDefaultMode(state['defaultMode']);
    const fallbackViewType = context?.ActiveViewTypeName ?? normalizedMode;
    const configValidationError = validateDisplayStateViewTypeConfigs(
        state,
        entityInfo,
        deniedReadFields,
        agentDeniedPatterns,
        params,
        fallbackViewType,
        context?.ViewTypeNameById
    );
    if (configValidationError) {
        return { error: configValidationError };
    }

    const normalized: ValidatedUserViewDisplayState = {
        ...(state as Partial<ValidatedUserViewDisplayState>),
        defaultMode: normalizedMode,
    };
    return { displayState: normalized };
}

function validateDisplayStateViewTypeConfigs(
    state: UserViewJsonObject,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams,
    fallbackViewType: string,
    viewTypeNameById?: UUIDMap<string>
): ActionResultSimple | null {
    const rawConfigs = state['viewTypeConfigs'];
    if (!rawConfigs || typeof rawConfigs !== 'object') {
        return null;
    }

    if (Array.isArray(rawConfigs)) {
        const normalizedEntries: UserViewJsonValue[] = [];
        for (let i = 0; i < rawConfigs.length; i++) {
            const entry = rawConfigs[i];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                normalizedEntries.push(entry);
                continue;
            }
            const rawId = typeof entry['viewTypeId'] === 'string' ? entry['viewTypeId'].trim() : '';
            const rawCfg = entry['config'];
            const resolvedType = resolveViewTypeForConfigEntry(rawId, fallbackViewType, viewTypeNameById, rawConfigs.length === 1);
            if (resolvedType && rawCfg && typeof rawCfg === 'object' && !Array.isArray(rawCfg)) {
                const checked = ValidateAndNormalizeViewTypeConfig(
                    resolvedType,
                    rawCfg,
                    entityInfo,
                    deniedReadFields,
                    agentDeniedPatterns,
                    params,
                    `DisplayStateJson.viewTypeConfigs[${i}].config`
                );
                if ('error' in checked) {
                    return checked.error;
                }
                normalizedEntries.push({
                    ...entry,
                    config: checked.normalizedConfig as UserViewJsonObject,
                });
            } else {
                normalizedEntries.push(entry);
            }
        }
        state['viewTypeConfigs'] = normalizedEntries;
        return null;
    }

    // Also support keyed object map format `{ [viewTypeIdOrName]: config }`
    const mapEntries: UserViewJsonObject = { ...rawConfigs };
    for (const [key, value] of Object.entries(rawConfigs)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            continue;
        }
        const resolvedType = resolveViewTypeForConfigEntry(key, fallbackViewType, viewTypeNameById, Object.keys(rawConfigs).length === 1);
        if (resolvedType) {
            const checked = ValidateAndNormalizeViewTypeConfig(
                resolvedType,
                value,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params,
                `DisplayStateJson.viewTypeConfigs['${key}']`
            );
            if ('error' in checked) {
                return checked.error;
            }
            mapEntries[key] = checked.normalizedConfig as UserViewJsonObject;
        }
    }
    state['viewTypeConfigs'] = mapEntries;
    return null;
}

function resolveViewTypeForConfigEntry(
    keyOrId: string,
    fallbackViewType: string,
    viewTypeNameById: UUIDMap<string> | undefined,
    allowFallback: boolean
): BuiltInViewTypeName | null {
    if (keyOrId) {
        const direct = NormalizeBuiltInViewTypeName(keyOrId);
        if (direct) {
            return direct;
        }
        const fromId = viewTypeNameById?.Get(keyOrId);
        if (fromId) {
            return NormalizeBuiltInViewTypeName(fromId);
        }
    }
    if (allowFallback) {
        return NormalizeBuiltInViewTypeName(fallbackViewType);
    }
    return null;
}

const KNOWN_DISPLAY_MODES: ReadonlySet<string> = new Set(
    BUILT_IN_VIEW_TYPE_NAMES.map((name) => name.toLowerCase())
);

function normalizeDefaultMode(rawMode: UserViewJsonValue | undefined): string {
    if (typeof rawMode === 'string') {
        const lower = rawMode.trim().toLowerCase();
        if (KNOWN_DISPLAY_MODES.has(lower) || /^[a-z][a-z0-9_-]*$/.test(lower)) {
            return lower;
        }
    }
    return 'grid';
}

function extractDisplayStateFieldRefs(node: UserViewJsonValue | undefined): string[] {
    const refs: string[] = [];
    if (!node || typeof node !== 'object') {
        return refs;
    }
    if (Array.isArray(node)) {
        for (const item of node) {
            refs.push(...extractDisplayStateFieldRefs(item));
        }
        return refs;
    }

    for (const [key, value] of Object.entries(node)) {
        const keyLower = key.trim().toLowerCase();
        if (DISPLAY_STATE_FIELD_KEYS.has(keyLower)) {
            if (typeof value === 'string' && value.trim()) {
                refs.push(value.trim());
            } else if (Array.isArray(value)) {
                for (const item of value) {
                    if (typeof item === 'string' && item.trim()) {
                        refs.push(item.trim());
                    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
                        const candidate = item['Name'] ?? item['field'] ?? item['fieldName'] ?? item['FieldName'];
                        if (typeof candidate === 'string' && candidate.trim()) {
                            refs.push(candidate.trim());
                        }
                    }
                }
            }
        }
        if (value && typeof value === 'object') {
            refs.push(...extractDisplayStateFieldRefs(value));
        }
    }
    return refs;
}

/**
 * Validates that a raw SQL `WhereClause` does not reference any FLS-denied read fields.
 */
export function CheckWhereClauseForDeniedFields(
    whereClause: string,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    dialect: SQLParserDialect,
    params: RunActionParams
): ActionResultSimple | null {
    const trimmed = whereClause.trim();
    if (!trimmed) {
        return null;
    }
    const tokens = ClientClauseScreen.ExtractStatementIdentifierTokens(trimmed, dialect);
    for (const token of tokens) {
        if (IsFieldReadDenied(token, deniedReadFields, agentDeniedPatterns)) {
            return flsDeniedError(token, entityInfo.Name, 'WhereClause', params);
        }
    }
    return null;
}

/**
 * Checks whether a persisted FilterState, SortState, or GridState references any FLS-denied field.
 * Used by `List User Views` to redact denied field references before returning view DTOs.
 */
export function CollectDeniedFieldsInFilterState(
    filterState: MJUserViewEntity_IFilterState | CompositeFilterDescriptor | null | undefined,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): boolean {
    if (!filterState || !Array.isArray(filterState.filters)) {
        return false;
    }
    const stack: Array<MJUserViewEntity_IFilterItem | FilterNode> = [...filterState.filters];
    while (stack.length > 0) {
        const node = stack.pop()!;
        if ('field' in node && typeof node.field === 'string' && IsFieldReadDenied(node.field, deniedReadFields, agentDeniedPatterns)) {
            return true;
        }
        if ('related' in node && node.related && typeof node.related === 'object') {
            if (node.related.kind === 'forward' && IsFieldReadDenied(node.related.field, deniedReadFields, agentDeniedPatterns)) {
                return true;
            }
            if (node.related.kind === 'reverse' && node.related.entityKeyField && IsFieldReadDenied(node.related.entityKeyField, deniedReadFields, agentDeniedPatterns)) {
                return true;
            }
            if (node.where && Array.isArray(node.where.filters)) {
                stack.push(...node.where.filters);
            }
        }
        if ('filters' in node && Array.isArray(node.filters)) {
            stack.push(...node.filters);
        }
    }
    return false;
}

/**
 * Builds the canonical Data Explorer deep link, direct view URL, and `OpenResourceCommand` payload.
 */
export function BuildViewNavigationOutputs(
    viewId: string,
    viewName: string,
    entityName: string
): {
    DeepLinkUrl: string;
    DirectViewUrl: string;
    OpenResourceCommand: OpenResourceCommand;
} {
    const encodedEntity = encodeURIComponent(entityName);
    const encodedViewId = encodeURIComponent(viewId);
    const deepLinkUrl = `/app/data-explorer?entity=${encodedEntity}&viewId=${encodedViewId}`;
    const directViewUrl = `/resource/view/${encodedViewId}`;
    const openResourceCommand: OpenResourceCommand = {
        type: 'open:resource',
        label: `Open "${viewName}" View`,
        icon: 'fa-solid fa-table-columns',
        resourceType: 'View',
        entityName,
        resourceId: viewId,
        mode: 'view',
        parameters: {
            entity: entityName,
            viewId,
            deepLinkUrl,
            directViewUrl,
        },
    };
    return {
        DeepLinkUrl: deepLinkUrl,
        DirectViewUrl: directViewUrl,
        OpenResourceCommand: openResourceCommand,
    };
}

function flsDeniedError(
    fieldName: string,
    entityName: string,
    paramName: string,
    params: RunActionParams
): ActionResultSimple {
    return {
        Success: false,
        ResultCode: 'PERMISSION_DENIED',
        Message: `Field '${fieldName}' on entity '${entityName}' in ${paramName} is denied by field-level security.`,
        Params: params.Params,
        ErrorRecovery: {
            Retryable: true,
            RecoverySuggestion: `Remove restricted field '${fieldName}' from ${paramName} and retry with readable fields on '${entityName}'.`,
            InvalidParams: [
                {
                    ParamName: paramName,
                    Reason: `Field '${fieldName}' is not readable by the current user.`,
                },
            ],
        },
    };
}

function unknownFieldError(
    fieldName: string,
    entityName: string,
    paramName: string,
    params: RunActionParams
): ActionResultSimple {
    return {
        Success: false,
        ResultCode: 'INVALID_FILTER',
        Message: `Field '${fieldName}' does not exist on entity '${entityName}' (${paramName}).`,
        Params: params.Params,
        ErrorRecovery: {
            Retryable: true,
            RecoverySuggestion: `Inspect '${entityName}' fields via Get Entity Details and replace '${fieldName}' with a valid field name.`,
            InvalidParams: [
                {
                    ParamName: paramName,
                    Reason: `Unknown field '${fieldName}' on '${entityName}'.`,
                },
            ],
        },
    };
}
