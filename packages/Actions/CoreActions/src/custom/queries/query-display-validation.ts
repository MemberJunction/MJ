import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { EntityInfo } from '@memberjunction/core';
import { UUIDMap } from '@memberjunction/global';
import {
    BUILT_IN_VIEW_TYPE_NAMES,
    NormalizeBuiltInViewTypeName,
    NormalizeViewTypeConfigs,
    UpsertViewTypeConfig,
    ValidateTypedViewConfig,
    VIEW_TYPE_CONFIG_SCHEMAS,
    type BuiltInViewTypeName,
    type IMJDatasetSchema,
    type NormalizedViewTypeConfigEntry,
} from '@memberjunction/viewing-core';
import {
    DisplayStateReferencesDeniedField,
    IsFieldReadDenied,
    type UserViewJsonObject,
    type UserViewJsonValue,
} from '../views/user-view-validation';

/**
 * Strict canonical camelCase `IDisplayConfiguration` persisted on `MJ: Queries.DisplayState`.
 * Matches `@memberjunction/display-core` verbatim (zero runtime key-rewriting).
 */
export interface CanonicalQueryDisplayState {
    enabledViewTypeIds?: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    universalSettings?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
    viewTypeConfigs?: NormalizedViewTypeConfigEntry[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

const ALLOWED_TOP_LEVEL_DISPLAY_KEYS: ReadonlySet<string> = new Set([
    'enabledViewTypeIds',
    'universalSettings',
    'viewTypeConfigs',
]);

const ALLOWED_UNIVERSAL_KEYS: ReadonlySet<string> = new Set([
    'searchText',
    'clientFilter',
    'sort',
    'fieldOverrides',
    'conditionalFormatRules',
]);

const DISPLAY_FIELD_KEYS: ReadonlySet<string> = new Set([
    'fieldname',
    'field',
    'datefieldname',
    'startfieldname',
    'startdatefield',
    'enddatefieldname',
    'endfieldname',
    'enddatefield',
    'baselinestartfield',
    'baselineendfield',
    'titlefield',
    'subtitlefield',
    'descriptionfield',
    'coverfield',
    'metricfield',
    'badgefield',
    'avatarfield',
    'duedatefield',
    'priorityfield',
    'progressfield',
    'effortfield',
    'assigneefield',
    'statusfield',
    'parentfield',
    'dependencyfield',
    'swimlanefield',
    'groupbyfield',
    'colorbyfield',
    'colorfield',
    'categoryfield',
    'valuefield',
    'secondaryvaluefield',
    'seriesfield',
    'weightfield',
    'latitudefield',
    'longitudefield',
    'regionfield',
    'labelfield',
    'sourcefield',
    'targetfield',
    'edgelabelfield',
    'edgeweightfield',
    'nodecategoryfield',
    'nodelabelfield',
    'nodeweightfield',
    'namefield',
    'iconfield',
    'sortbyfield',
    'rowfields',
    'columnfields',
    'footerfields',
    'pinnedleftfields',
    'pinnedrightfields',
    'leftcolumns',
]);

/** Collects lowercased denied field names from an {@link IMJDatasetSchema}. */
export function CollectQueryDeniedFields(
    schema: IMJDatasetSchema | null | undefined,
    agentDeniedPatterns: readonly string[] = []
): Set<string> {
    const denied = new Set<string>();
    if (schema) {
        for (const name of schema.DeniedFieldNames ?? []) {
            const lower = name.trim().toLowerCase();
            if (lower) denied.add(lower);
        }
        for (const field of schema.Fields) {
            if (field.MJ?.IsDeniedByFLS) {
                denied.add(field.Name.trim().toLowerCase());
            }
            if (field.Name && agentDeniedPatterns.length > 0 && IsFieldReadDenied(field.Name, denied, agentDeniedPatterns)) {
                denied.add(field.Name.trim().toLowerCase());
            }
        }
    }
    return denied;
}

/** Extracts field references from any canonical camelCase DisplayState fragment. */
export function ExtractQueryDisplayFieldRefs(node: unknown): string[] {
    const refs: string[] = [];
    if (!node || typeof node !== 'object') {
        return refs;
    }
    if (Array.isArray(node)) {
        for (const item of node) {
            refs.push(...ExtractQueryDisplayFieldRefs(item));
        }
        return refs;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (DISPLAY_FIELD_KEYS.has(key.trim().toLowerCase())) {
            if (typeof value === 'string' && value.trim()) {
                refs.push(value.trim());
            } else if (Array.isArray(value)) {
                for (const item of value) {
                    if (typeof item === 'string' && item.trim()) {
                        refs.push(item.trim());
                    }
                }
            }
        }
        if (key === 'columnSummaries' || key === 'dateBuckets') {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                refs.push(...Object.keys(value as Record<string, unknown>).filter((k) => k.trim().length > 0));
            }
        }
        if (value && typeof value === 'object') {
            refs.push(...ExtractQueryDisplayFieldRefs(value));
        }
    }
    return refs;
}

/** Checks whether a parsed query `DisplayState` mentions any FLS- or policy-denied field. */
export function QueryDisplayStateReferencesDeniedField(
    displayState: Record<string, unknown> | null | undefined,
    deniedFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[]
): boolean {
    if (!displayState) return false;
    if (DisplayStateReferencesDeniedField(displayState, deniedFields, agentDeniedPatterns)) {
        return true;
    }
    const refs = ExtractQueryDisplayFieldRefs(displayState);
    return refs.some((ref) => IsFieldReadDenied(ref, deniedFields, agentDeniedPatterns));
}

/**
 * Validates a canonical camelCase `DisplayStateJson` (`IDisplayConfiguration`) for `MJ: Queries`.
 * Rejects unknown top-level/universal keys, enforces FLS against `deniedFields` + `agentDeniedPatterns`,
 * and validates every `viewTypeConfigs[]` entry against `VIEW_TYPE_CONFIG_SCHEMAS`.
 */
export function ValidateQueryDisplayState(
    rawDisplayState: UserViewJsonValue | undefined,
    options: {
        ActiveViewTypeName?: string;
        ViewTypeNameById?: UUIDMap<string>;
        SourceEntity?: EntityInfo | null;
        DeniedFields: ReadonlySet<string>;
        AgentDeniedPatterns: readonly string[];
        Params: RunActionParams;
    }
): { displayState: CanonicalQueryDisplayState } | { error: ActionResultSimple } {
    if (!rawDisplayState || typeof rawDisplayState !== 'object' || Array.isArray(rawDisplayState)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_DISPLAY_STATE',
                Message: 'DisplayStateJson must be a JSON object matching canonical camelCase IDisplayConfiguration.',
                Params: options.Params.Params,
            },
        };
    }

    const obj = rawDisplayState as UserViewJsonObject;
    for (const key of Object.keys(obj)) {
        if (!ALLOWED_TOP_LEVEL_DISPLAY_KEYS.has(key)) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_DISPLAY_STATE',
                    Message: `Unknown top-level key '${key}' in DisplayStateJson. Allowed keys: enabledViewTypeIds, universalSettings, viewTypeConfigs.`,
                    Params: options.Params.Params,
                },
            };
        }
    }

    const fieldError = assertNoDeniedFields(obj, options.DeniedFields, options.AgentDeniedPatterns, 'DisplayStateJson', options.Params);
    if (fieldError) {
        return { error: fieldError };
    }

    const result: CanonicalQueryDisplayState = {};

    if (obj['enabledViewTypeIds'] !== undefined) {
        if (
            !Array.isArray(obj['enabledViewTypeIds']) ||
            !obj['enabledViewTypeIds'].every((v) => typeof v === 'string' && v.trim().length > 0)
        ) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_DISPLAY_STATE',
                    Message: 'DisplayStateJson.enabledViewTypeIds must be an array of non-empty ViewType ID strings.',
                    Params: options.Params.Params,
                },
            };
        }
        result.enabledViewTypeIds = [...(obj['enabledViewTypeIds'] as string[])];
    }

    if (obj['universalSettings'] !== undefined) {
        const uniErr = validateUniversalSettings(obj['universalSettings'], options.Params);
        if (uniErr) {
            return { error: uniErr };
        }
        result.universalSettings = { ...(obj['universalSettings'] as Record<string, unknown>) };
    }

    if (obj['viewTypeConfigs'] !== undefined) {
        const configsRes = validateQueryViewTypeConfigsArray(obj['viewTypeConfigs'], options);
        if ('error' in configsRes) {
            return configsRes;
        }
        result.viewTypeConfigs = configsRes.entries;
    }

    return { displayState: result };
}

/**
 * Validates a single `ViewTypeConfigJson` object for a specific built-in ViewType against
 * `VIEW_TYPE_CONFIG_SCHEMAS` and FLS read-denials across all 13 view types.
 */
export function ValidateQueryViewTypeConfig(
    viewTypeName: string,
    rawConfig: UserViewJsonValue | undefined,
    options: {
        SourceEntity?: EntityInfo | null;
        DeniedFields: ReadonlySet<string>;
        AgentDeniedPatterns: readonly string[];
        Params: RunActionParams;
        ParamName?: string;
    }
): { normalizedConfig: Record<string, unknown>; viewType: BuiltInViewTypeName } | { error: ActionResultSimple } {
    const paramName = options.ParamName ?? 'ViewTypeConfigJson';
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_DISPLAY_STATE',
                Message: `${paramName} must be a JSON object matching the schema for view type '${viewTypeName}'.`,
                Params: options.Params.Params,
            },
        };
    }

    const canonicalType = NormalizeBuiltInViewTypeName(viewTypeName);
    if (!canonicalType) {
        return {
            error: {
                Success: false,
                ResultCode: 'VIEW_TYPE_NOT_FOUND',
                Message: `Unsupported ViewTypeName '${viewTypeName}'. Valid built-in types: ${BUILT_IN_VIEW_TYPE_NAMES.join(', ')}.`,
                Params: options.Params.Params,
            },
        };
    }

    const fieldError = assertNoDeniedFields(rawConfig, options.DeniedFields, options.AgentDeniedPatterns, paramName, options.Params);
    if (fieldError) {
        return { error: fieldError };
    }

    // Validate against canonical 13-modality schema (pass SourceEntity only when single-entity schema applies)
    const validation = ValidateTypedViewConfig(
        canonicalType,
        rawConfig as Record<string, unknown>,
        options.SourceEntity ?? null,
        options.DeniedFields
    );

    for (const ref of validation.ReferencedFields) {
        if (IsFieldReadDenied(ref, options.DeniedFields, options.AgentDeniedPatterns)) {
            return { error: flsDeniedResult(ref, paramName, options.Params) };
        }
    }

    if (!validation.Valid) {
        const hasFlsError = validation.Errors.some((e) => e.toLowerCase().includes('fls-restricted'));
        const validProps = VIEW_TYPE_CONFIG_SCHEMAS[canonicalType].Properties.map((p) => p.Name).join(', ');
        return {
            error: {
                Success: false,
                ResultCode: hasFlsError ? 'PERMISSION_DENIED' : 'INVALID_DISPLAY_STATE',
                Message: `Invalid ${canonicalType} configuration in ${paramName}: ${validation.Errors.join(' ')} Valid keys: ${validProps}.`,
                Params: options.Params.Params,
            },
        };
    }

    return { normalizedConfig: validation.NormalizedConfig, viewType: canonicalType };
}

/** Merges a validated ViewType config into canonical `IDisplayConfiguration.viewTypeConfigs[]`. */
export function MergeQueryViewTypeConfig(
    existing: CanonicalQueryDisplayState | null,
    viewTypeId: string | null,
    viewTypeName: string,
    normalizedConfig: Record<string, unknown>
): CanonicalQueryDisplayState {
    const base: CanonicalQueryDisplayState = existing ? { ...existing } : {};
    const targetId = viewTypeId ?? viewTypeName;
    base.viewTypeConfigs = UpsertViewTypeConfig(
        base.viewTypeConfigs,
        targetId,
        normalizedConfig,
        'merge',
        viewTypeName ? [viewTypeName] : undefined
    );
    if (viewTypeId) {
        const ids = new Set(base.enabledViewTypeIds ?? []);
        ids.add(viewTypeId);
        base.enabledViewTypeIds = Array.from(ids);
    }
    return base;
}

function validateUniversalSettings(value: UserViewJsonValue | undefined, params: RunActionParams): ActionResultSimple | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {
            Success: false,
            ResultCode: 'INVALID_DISPLAY_STATE',
            Message: 'DisplayStateJson.universalSettings must be a JSON object.',
            Params: params.Params,
        };
    }
    for (const key of Object.keys(value)) {
        if (!ALLOWED_UNIVERSAL_KEYS.has(key)) {
            return {
                Success: false,
                ResultCode: 'INVALID_DISPLAY_STATE',
                Message: `Unknown key '${key}' in DisplayStateJson.universalSettings. Allowed keys: ${Array.from(ALLOWED_UNIVERSAL_KEYS).join(', ')}.`,
                Params: params.Params,
            };
        }
    }
    return null;
}

function validateQueryViewTypeConfigsArray(
    rawConfigs: UserViewJsonValue | undefined,
    options: {
        ActiveViewTypeName?: string;
        ViewTypeNameById?: UUIDMap<string>;
        SourceEntity?: EntityInfo | null;
        DeniedFields: ReadonlySet<string>;
        AgentDeniedPatterns: readonly string[];
        Params: RunActionParams;
    }
): { entries: NormalizedViewTypeConfigEntry[] } | { error: ActionResultSimple } {
    if (!Array.isArray(rawConfigs)) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_DISPLAY_STATE',
                Message: 'DisplayStateJson.viewTypeConfigs must be a canonical array of { viewTypeId, config } objects.',
                Params: options.Params.Params,
            },
        };
    }

    const entries = NormalizeViewTypeConfigs(rawConfigs);
    if (rawConfigs.length > 0 && entries.length !== rawConfigs.length) {
        return {
            error: {
                Success: false,
                ResultCode: 'INVALID_DISPLAY_STATE',
                Message: 'Each entry in DisplayStateJson.viewTypeConfigs must be an object with non-empty string viewTypeId and object config.',
                Params: options.Params.Params,
            },
        };
    }

    const validated: NormalizedViewTypeConfigEntry[] = [];
    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const byId = options.ViewTypeNameById?.Get(entry.viewTypeId);
        const typeName = byId ?? NormalizeBuiltInViewTypeName(entry.viewTypeId) ?? options.ActiveViewTypeName;
        if (!typeName) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'VIEW_TYPE_NOT_FOUND',
                    Message: `Cannot resolve ViewType for DisplayStateJson.viewTypeConfigs[${i}].viewTypeId='${entry.viewTypeId}'.`,
                    Params: options.Params.Params,
                },
            };
        }
        const cfgRes = ValidateQueryViewTypeConfig(typeName, entry.config as UserViewJsonValue, {
            SourceEntity: options.SourceEntity,
            DeniedFields: options.DeniedFields,
            AgentDeniedPatterns: options.AgentDeniedPatterns,
            Params: options.Params,
            ParamName: `DisplayStateJson.viewTypeConfigs[${i}].config`,
        });
        if ('error' in cfgRes) {
            return cfgRes;
        }
        validated.push({ viewTypeId: entry.viewTypeId, config: cfgRes.normalizedConfig });
    }
    return { entries: validated };
}

function assertNoDeniedFields(
    value: unknown,
    deniedFields: ReadonlySet<string>,
    agentDeniedPatterns: readonly string[],
    paramName: string,
    params: RunActionParams
): ActionResultSimple | null {
    if (deniedFields.size === 0 && agentDeniedPatterns.length === 0) {
        return null;
    }
    const refs = ExtractQueryDisplayFieldRefs(value);
    for (const ref of refs) {
        if (IsFieldReadDenied(ref, deniedFields, agentDeniedPatterns)) {
            return flsDeniedResult(ref, paramName, params);
        }
    }
    return null;
}

function flsDeniedResult(fieldName: string, paramName: string, params: RunActionParams): ActionResultSimple {
    return {
        Success: false,
        ResultCode: 'PERMISSION_DENIED',
        Message: `Field '${fieldName}' referenced in ${paramName} is denied by field-level security.`,
        Params: params.Params,
    };
}
