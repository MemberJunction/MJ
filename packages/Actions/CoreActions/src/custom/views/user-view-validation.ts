import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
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
    'enddatefield',
    'latitudefield',
    'longitudefield',
    'latfield',
    'lngfield',
    'locationfield',
    'groupbyfield',
    'tagfield',
    'colorfield',
    'labelfield',
    'titlefield',
    'subtitlefield',
    'field',
    'fieldname',
    'sortfield',
    'dimensionfields',
    'dimensions',
    'displayfields',
    'fields',
    'columns',
    'valuefield',
    'categoryfield',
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

/**
 * Validates and FLS-checks a `FilterState` composite tree, normalizing field names to canonical entity field names.
 */
export function ValidateAndNormalizeFilterState(
    rawFilter: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams
): { filterState: MJUserViewEntity_IFilterState } | { error: ActionResultSimple } {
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

    // Support convenience single-leaf object by wrapping in an 'and' group
    if (typeof rawFilter['field'] === 'string' && !Array.isArray(rawFilter['filters'])) {
        const leafResult = validateFilterNode(
            rawFilter,
            entityInfo,
            deniedReadFields,
            agentDeniedPatterns,
            params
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

    const normalizedChildren: MJUserViewEntity_IFilterItem[] = [];
    for (const child of rawFilters) {
        const checked = validateFilterNode(child, entityInfo, deniedReadFields, agentDeniedPatterns, params);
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

function validateFilterNode(
    node: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams
): { node: MJUserViewEntity_IFilterItem } | { error: ActionResultSimple } {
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
        const children: MJUserViewEntity_IFilterItem[] = [];
        for (const child of nestedFilters) {
            const res = validateFilterNode(child, entityInfo, deniedReadFields, agentDeniedPatterns, params);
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
    let leafValue: MJUserViewEntity_IFilterItem['value'];
    if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
        leafValue = rawValue;
    } else if (rawValue === null) {
        leafValue = null;
    }

    return {
        node: {
            field: fieldMeta.Name,
            operator: rawOperator.trim(),
            ...(leafValue !== undefined ? { value: leafValue } : {}),
        },
    };
}

/**
 * Validates `DisplayStateJson` structure, alternateBaseView usability (if pinned),
 * and ensures no field-referencing properties inside `DisplayState` touch FLS-denied fields.
 */
export function ValidateDisplayState(
    rawDisplayState: UserViewJsonValue | undefined,
    entityInfo: EntityInfo,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    params: RunActionParams
): { displayState: MJUserViewEntity_IDisplayState } | { error: ActionResultSimple } {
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

    const state: UserViewJsonObject = rawDisplayState;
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

    const normalized: MJUserViewEntity_IDisplayState = {
        ...(state as Partial<MJUserViewEntity_IDisplayState>),
        defaultMode: normalizeDefaultMode(state['defaultMode']),
    };
    return { displayState: normalized };
}

function normalizeDefaultMode(rawMode: UserViewJsonValue | undefined): MJUserViewEntity_IDisplayState['defaultMode'] {
    if (typeof rawMode === 'string') {
        const lower = rawMode.trim().toLowerCase();
        if (lower === 'cards' || lower === 'timeline' || lower === 'grid') {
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
                        const candidate = item['Name'] ?? item['field'] ?? item['fieldName'];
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
    filterState: MJUserViewEntity_IFilterState | null | undefined,
    deniedReadFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): boolean {
    if (!filterState || !Array.isArray(filterState.filters)) {
        return false;
    }
    const stack: MJUserViewEntity_IFilterItem[] = [...filterState.filters];
    while (stack.length > 0) {
        const node = stack.pop()!;
        if (typeof node.field === 'string' && IsFieldReadDenied(node.field, deniedReadFields, agentDeniedPatterns)) {
            return true;
        }
        if (Array.isArray(node.filters)) {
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
