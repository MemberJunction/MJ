import type {
    FlatFileColumnSuggestion,
    FlatFileEntitySliceSpec,
    FlatFileFieldMappingEntry,
    FlatFileFormat,
    FlatFileMappingSpec,
    FlatFileReferenceMappingSpec,
    FlatFileRowExpansionRule,
    FlatFileSavedLayout,
} from './types.js';

/** Browser-safe file entry serialized into the Flat File Import action FilesJSON parameter. */
export interface FlatFileActionFilePayload {
    FileName: string;
    ContentText?: string;
    ContentBase64?: string;
    StoragePath?: string;
    StorageAccountID?: string;
    StorageAccountName?: string;
    Format?: FlatFileFormat;
    Delimiter?: string;
    SheetName?: string;
    HasHeaderRow?: boolean;
}

/** Request payload sent to Preview Flat File Import (server-side AI mapping + saved layout lookup). */
export interface FlatFilePreviewActionRequest {
    CompanyIntegrationID?: string;
    Files: FlatFileActionFilePayload[];
    TargetEntityNames?: string[];
    UseAiSuggestions?: boolean;
}

/** Outcome returned by Preview Flat File Import containing matched layout and AI/heuristic suggestions. */
export interface FlatFilePreviewActionOutcome {
    Success: boolean;
    Message: string;
    MatchedSavedLayout: FlatFileSavedLayout | null;
    Suggestions: FlatFileColumnSuggestion[];
}

/** Request payload sent to Run Flat File Import. */
export interface FlatFileRunActionRequest {
    CompanyIntegrationID: string;
    Files: FlatFileActionFilePayload[];
    MappingSpec: FlatFileMappingSpec;
    DryRunOnly?: boolean;
    RetryOfRunID?: string;
    SaveLayoutForReuse?: boolean;
}

/** Input action parameter entry compatible with GraphQLActionClient.RunAction. */
export interface FlatFileActionInputParam {
    Name: string;
    Value: string;
    Type: 'Input';
}

/** Serializes a {@link FlatFilePreviewActionRequest} into the canonical `Preview Flat File Import` input params. */
export function BuildFlatFilePreviewActionParams(
    request: FlatFilePreviewActionRequest
): FlatFileActionInputParam[] {
    const params: FlatFileActionInputParam[] = [
        { Name: 'FilesJSON', Value: JSON.stringify(request.Files), Type: 'Input' },
        { Name: 'UseAiSuggestions', Value: request.UseAiSuggestions !== false ? 'true' : 'false', Type: 'Input' },
    ];
    if (request.CompanyIntegrationID) {
        params.push({ Name: 'CompanyIntegrationID', Value: request.CompanyIntegrationID, Type: 'Input' });
    }
    if (request.TargetEntityNames && request.TargetEntityNames.length > 0) {
        params.push({ Name: 'TargetEntityNames', Value: JSON.stringify(request.TargetEntityNames), Type: 'Input' });
    }
    return params;
}

/** Serializes a {@link FlatFileRunActionRequest} into the canonical `Run Flat File Import` input params. */
export function BuildFlatFileRunActionParams(
    request: FlatFileRunActionRequest
): FlatFileActionInputParam[] {
    const params: FlatFileActionInputParam[] = [
        { Name: 'CompanyIntegrationID', Value: request.CompanyIntegrationID, Type: 'Input' },
        { Name: 'FilesJSON', Value: JSON.stringify(request.Files), Type: 'Input' },
        { Name: 'MappingSpecJSON', Value: JSON.stringify(request.MappingSpec), Type: 'Input' },
        { Name: 'DryRunOnly', Value: request.DryRunOnly ? 'true' : 'false', Type: 'Input' },
    ];
    const saveLayout = request.SaveLayoutForReuse ?? request.MappingSpec.SaveLayoutForReuse;
    if (saveLayout !== undefined) {
        params.push({ Name: 'SaveLayoutForReuse', Value: saveLayout ? 'true' : 'false', Type: 'Input' });
    }
    if (request.RetryOfRunID) {
        params.push({ Name: 'RetryOfRunID', Value: request.RetryOfRunID, Type: 'Input' });
    }
    return params;
}

/** Builds a standardized failed {@link FlatFileImportExecutionOutcome} for pre-flight/transport errors. */
export function BuildFailedFlatFileImportOutcome(message: string): FlatFileImportExecutionOutcome {
    return {
        Success: false,
        Message: message,
        RejectedByPreflight: false,
        DryRunOnly: false,
        RecordsProcessed: 0,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        LayoutSaved: false,
        EntityResults: [],
        Errors: [],
        DurationMs: 0,
    };
}

/** Per-entity execution result returned by the Run Flat File Import action. */
export interface FlatFileEntityImportOutcome {
    EntityName: string;
    Layer: number;
    RecordsProcessed: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsSkipped: number;
    RecordsErrored: number;
    Success: boolean;
}

/** Record-level error returned by the Run Flat File Import action. */
export interface FlatFileImportErrorEntry {
    EntityName: string;
    ExternalID: string;
    SourceRowNumber: number;
    ErrorCode: string;
    ErrorMessage: string;
}

/** Aggregate execution outcome returned by Run Flat File Import. */
export interface FlatFileImportExecutionOutcome {
    Success: boolean;
    Message: string;
    RunID?: string;
    RetryOfRunID?: string;
    RejectedByPreflight: boolean;
    DryRunOnly: boolean;
    RecordsProcessed: number;
    RecordsCreated: number;
    RecordsUpdated: number;
    RecordsSkipped: number;
    RecordsErrored: number;
    LayoutSaved: boolean;
    EntityResults: FlatFileEntityImportOutcome[];
    Errors: FlatFileImportErrorEntry[];
    DurationMs: number;
}

/**
 * Parses the output payload returned by `Preview Flat File Import` (whether a raw
 * `ActionParam[]` array, `{ Params: ... }` wrapper, JSON string, or the numeric-keyed
 * plain object emitted by `ActionResolver` / `CopyScalarsAndArrays`) into typed suggestions.
 */
export function ParseFlatFilePreviewActionResult(
    success: boolean,
    message: string | undefined,
    rawResultData: unknown
): FlatFilePreviewActionOutcome {
    const outputParams = extractOutputParamMap(rawResultData);
    const rawSuggestionsJson = outputParams.get('suggestionsjson');
    const parsed =
        typeof rawSuggestionsJson === 'string'
            ? parseJsonRecord(rawSuggestionsJson)
            : isPlainObject(rawSuggestionsJson)
              ? rawSuggestionsJson
              : null;
    const matchedSavedLayout = parsed ? ParseFlatFileSavedLayout(parsed['MatchedSavedLayout']) : null;
    const suggestions: FlatFileColumnSuggestion[] = [];
    if (parsed && Array.isArray(parsed['Suggestions'])) {
        for (const item of parsed['Suggestions']) {
            if (!isPlainObject(item)) continue;
            const sourceCol = readStringValue(item['SourceColumn']);
            const targetEntity = readStringValue(item['SuggestedEntityName']);
            const targetField = readStringValue(item['SuggestedFieldName']);
            if (!sourceCol || !targetEntity || !targetField) continue;
            const rawMatchedBy = readStringValue(item['MatchedBy']);
            const matchedBy: FlatFileColumnSuggestion['MatchedBy'] =
                rawMatchedBy === 'saved-layout' ||
                rawMatchedBy === 'ai' ||
                rawMatchedBy === 'exact' ||
                rawMatchedBy === 'normalized' ||
                rawMatchedBy === 'synonym' ||
                rawMatchedBy === 'token' ||
                rawMatchedBy === 'type-hint'
                    ? rawMatchedBy
                    : 'ai';
            const clampedConfidence = Math.max(0, Math.min(1, readNumberValue(item['Confidence'], 0.75)));
            suggestions.push({
                SourceFileName: readStringValue(item['SourceFileName']) || undefined,
                SourceSheetName: readRawStringValue(item['SourceSheetName']) || undefined,
                SourceColumn: sourceCol,
                SuggestedEntityName: targetEntity,
                SuggestedFieldName: targetField,
                Confidence: clampedConfidence,
                Rationale: readStringValue(item['Rationale']) || 'Suggested by AI prompt',
                MatchedBy: matchedBy,
            });
        }
    }
    return {
        Success: success,
        Message: message ?? (success ? 'Preview completed.' : 'Preview failed.'),
        MatchedSavedLayout: matchedSavedLayout,
        Suggestions: suggestions,
    };
}

/**
 * Parses the output payload returned by `Run Flat File Import` (supporting raw arrays,
 * `{ Params }`, JSON strings, and `CopyScalarsAndArrays` numeric-keyed plain objects)
 * into a typed execution outcome.
 */
export function ParseFlatFileActionResult(
    success: boolean,
    message: string | undefined,
    rawResultData: unknown
): FlatFileImportExecutionOutcome {
    const outputParams = extractOutputParamMap(rawResultData);
    const rawImportJson = outputParams.get('importresultjson');
    const parsedObj =
        typeof rawImportJson === 'string'
            ? parseJsonRecord(rawImportJson)
            : isPlainObject(rawImportJson)
              ? rawImportJson
              : null;
    const parsedOutcome = parseExecutionOutcomeObject(parsedObj, success, message);
    if (parsedOutcome) {
        return parsedOutcome;
    }

    return {
        Success: success,
        Message: message ?? (success ? 'Import completed.' : 'Import failed.'),
        RejectedByPreflight: readBooleanValue(outputParams.get('rejectedbypreflight'), false),
        DryRunOnly: false,
        RecordsProcessed: readNumberValue(outputParams.get('recordsprocessed'), 0),
        RecordsCreated: readNumberValue(outputParams.get('recordscreated'), 0),
        RecordsUpdated: readNumberValue(outputParams.get('recordsupdated'), 0),
        RecordsSkipped: readNumberValue(outputParams.get('recordsskipped'), 0),
        RecordsErrored: readNumberValue(outputParams.get('recordserrored'), 0),
        LayoutSaved: false,
        EntityResults: [],
        Errors: [],
        DurationMs: 0,
    };
}

/** Validates and parses an unknown JSON value into a {@link FlatFileSavedLayout}, or null if invalid. */
export function ParseFlatFileSavedLayout(raw: unknown): FlatFileSavedLayout | null {
    if (!isPlainObject(raw)) return null;
    const layoutID = readStringValue(raw['LayoutID']);
    const name = readStringValue(raw['Name']);
    const fingerprintHash = readStringValue(raw['FingerprintHash']);
    const mappingSpec = parseSavedMappingSpec(raw['MappingSpec']);
    if (!layoutID || !name || !fingerprintHash || !mappingSpec) {
        return null;
    }
    const normalizedHeaders = Array.isArray(raw['NormalizedHeaders'])
        ? raw['NormalizedHeaders'].filter((h): h is string => typeof h === 'string')
        : [];
    const createdByUserID = readStringValue(raw['CreatedByUserID']) || undefined;
    const updatedByUserID = readStringValue(raw['UpdatedByUserID']) || undefined;
    return {
        LayoutID: layoutID,
        Name: name,
        CompanyIntegrationID: readStringValue(raw['CompanyIntegrationID']) || undefined,
        FingerprintHash: fingerprintHash,
        NormalizedHeaders: normalizedHeaders,
        MappingSpec: mappingSpec,
        UpdatedAt: readStringValue(raw['UpdatedAt']) || new Date().toISOString(),
        UsageCount: readNumberValue(raw['UsageCount'], 1),
        ...(createdByUserID ? { CreatedByUserID: createdByUserID } : {}),
        ...(updatedByUserID ? { UpdatedByUserID: updatedByUserID } : {}),
    };
}

// ─── Internal Helpers ────────────────────────────────────────────────

function extractOutputParamMap(rawResultData: unknown): Map<string, unknown> {
    const map = new Map<string, unknown>();
    const entries = resolveOutputParamArray(rawResultData);
    for (const item of entries) {
        if (!isPlainObject(item)) continue;
        const name = readStringValue(item['Name']);
        if (!name) continue;
        const typeLower = readStringValue(item['Type']).toLowerCase();
        const key = name.toLowerCase();
        // Prefer Output / Both entries so an Input param of the same name cannot shadow an Output param.
        if (typeLower === 'output' || typeLower === 'both' || !map.has(key)) {
            if (typeLower !== 'input' || !map.has(key)) {
                map.set(key, item['Value']);
            }
        }
    }
    return map;
}

function resolveOutputParamArray(rawResultData: unknown): unknown[] {
    if (typeof rawResultData === 'string') {
        const trimmed = rawResultData.trim();
        if (!trimmed) return [];
        try {
            return resolveOutputParamArray(JSON.parse(trimmed));
        } catch {
            return [];
        }
    }
    if (Array.isArray(rawResultData)) {
        return rawResultData;
    }
    if (isPlainObject(rawResultData)) {
        if ('Params' in rawResultData && rawResultData['Params'] !== undefined) {
            return resolveOutputParamArray(rawResultData['Params']);
        }
        // GraphQL ActionResolver serializes ActionParam[] through CopyScalarsAndArrays,
        // which converts arrays into numeric-keyed plain objects: { "0": {...}, "1": {...} }.
        const keys = Object.keys(rawResultData);
        if (keys.length > 0 && keys.every(k => isNonNegativeIntegerKey(k))) {
            return keys
                .sort((a, b) => Number(a) - Number(b))
                .map(k => rawResultData[k]);
        }
    }
    return [];
}

function isNonNegativeIntegerKey(key: string): boolean {
    if (key.length === 0) return false;
    for (let i = 0; i < key.length; i++) {
        const code = key.charCodeAt(i);
        if (code < 48 || code > 57) return false;
    }
    return true;
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw || raw.trim().length === 0) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSavedMappingSpec(raw: unknown): FlatFileMappingSpec | null {
    if (!isPlainObject(raw) || raw['Version'] !== '1.0' || !Array.isArray(raw['EntitySlices'])) {
        return null;
    }
    const slices: FlatFileEntitySliceSpec[] = [];
    for (let i = 0; i < raw['EntitySlices'].length; i++) {
        const slice = parseSavedSlice(raw['EntitySlices'][i], i);
        if (slice) slices.push(slice);
    }
    if (slices.length === 0) {
        return null;
    }
    return {
        Version: '1.0',
        LayoutFingerprintHash: readStringValue(raw['LayoutFingerprintHash']),
        Name: readStringValue(raw['Name']) || 'Saved Layout',
        EntitySlices: slices,
        RejectOnValidationError: raw['RejectOnValidationError'] !== false,
        SaveLayoutForReuse: typeof raw['SaveLayoutForReuse'] === 'boolean' ? raw['SaveLayoutForReuse'] : undefined,
    };
}

function parseSavedSlice(raw: unknown, index: number): FlatFileEntitySliceSpec | null {
    if (!isPlainObject(raw)) return null;
    const targetEntityName = readStringValue(raw['TargetEntityName']);
    if (!targetEntityName) return null;

    const externalKeys = Array.isArray(raw['ExternalKeyColumns'])
        ? raw['ExternalKeyColumns'].filter((c): c is string => typeof c === 'string')
        : [];

    return {
        SliceID: readStringValue(raw['SliceID']) || `slice-${index + 1}`,
        SourceFileName: readStringValue(raw['SourceFileName']),
        SourceSheetName: readRawStringValue(raw['SourceSheetName']),
        TargetEntityName: targetEntityName,
        TargetEntityID: readStringValue(raw['TargetEntityID']) || undefined,
        ExternalKeyColumns: externalKeys,
        FieldMappings: parseSavedFieldMappings(raw['FieldMappings']),
        ReferenceMappings: parseSavedReferenceMappings(raw['ReferenceMappings']),
        RowExpansion: parseSavedRowExpansion(raw['RowExpansion']),
        DeduplicateWithinFile: typeof raw['DeduplicateWithinFile'] === 'boolean' ? raw['DeduplicateWithinFile'] : undefined,
    };
}

function parseSavedFieldMappings(raw: unknown): FlatFileFieldMappingEntry[] {
    if (!Array.isArray(raw)) return [];
    const entries: FlatFileFieldMappingEntry[] = [];
    for (const item of raw) {
        if (!isPlainObject(item)) continue;
        const sourceColumn = readStringValue(item['SourceColumn']);
        const destField = readStringValue(item['DestinationField']);
        const transformPipelineJson =
            typeof item['TransformPipelineJson'] === 'string' ? item['TransformPipelineJson'] : null;
        const defaultValue = typeof item['DefaultValue'] === 'string' ? item['DefaultValue'] : null;
        let hasNonEmptyTransform = false;
        if (transformPipelineJson !== null && transformPipelineJson.trim().length > 0) {
            try {
                const parsedPipeline: unknown = JSON.parse(transformPipelineJson);
                hasNonEmptyTransform = Array.isArray(parsedPipeline) && parsedPipeline.length > 0;
            } catch {
                hasNonEmptyTransform = false;
            }
        }
        const hasSyntheticSource = defaultValue !== null || hasNonEmptyTransform;
        if (!destField || (!sourceColumn && !hasSyntheticSource)) continue;
        entries.push({
            SourceColumn: sourceColumn,
            DestinationField: destField,
            TransformPipelineJson: transformPipelineJson,
            IsKeyField: typeof item['IsKeyField'] === 'boolean' ? item['IsKeyField'] : undefined,
            DefaultValue: defaultValue,
            Confidence: typeof item['Confidence'] === 'number' ? item['Confidence'] : undefined,
            Rationale: readStringValue(item['Rationale']) || undefined,
            Source: 'saved-layout',
        });
    }
    return entries;
}

function parseSavedReferenceMappings(raw: unknown): FlatFileReferenceMappingSpec[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const refs: FlatFileReferenceMappingSpec[] = [];
    for (const item of raw) {
        if (!isPlainObject(item)) continue;
        const dest = readStringValue(item['DestinationField']);
        const parent = readStringValue(item['ParentEntityName']);
        const sourceCol = readStringValue(item['SourceParentKeyColumn']);
        if (!dest || !parent || !sourceCol) continue;
        refs.push({
            DestinationField: dest,
            ParentEntityName: parent,
            SourceParentKeyColumn: sourceCol,
            IsRequired: Boolean(item['IsRequired']),
        });
    }
    return refs.length > 0 ? refs : undefined;
}

function parseSavedRowExpansion(raw: unknown): FlatFileRowExpansionRule | undefined {
    if (!isPlainObject(raw)) return undefined;
    const qtyCol = readStringValue(raw['QuantityColumn']);
    if (!qtyCol) return undefined;
    const splitCols = Array.isArray(raw['SplitAmountColumns'])
        ? raw['SplitAmountColumns'].filter((c): c is string => typeof c === 'string')
        : undefined;
    return {
        QuantityColumn: qtyCol,
        SplitAmountColumns: splitCols,
        SequenceFieldName: readStringValue(raw['SequenceFieldName']) || undefined,
        MaxExpansionPerRow: typeof raw['MaxExpansionPerRow'] === 'number' ? raw['MaxExpansionPerRow'] : undefined,
        ExternalIdSuffixFormat: readRawStringValue(raw['ExternalIdSuffixFormat']) || undefined,
    };
}

function parseExecutionOutcomeObject(
    obj: Record<string, unknown> | null,
    fallbackSuccess: boolean,
    fallbackMessage: string | undefined
): FlatFileImportExecutionOutcome | null {
    if (!obj) return null;
    const entityResults = parseEntityOutcomes(obj['EntityResults']);
    const errors = parseImportErrors(obj['Errors']);
    const success = fallbackSuccess ? readBooleanValue(obj['Success'], true) : false;

    return {
        Success: success,
        Message: fallbackMessage ?? (success ? 'Flat file import completed.' : 'Flat file import completed with errors.'),
        RunID: readStringValue(obj['RunID']) || undefined,
        RetryOfRunID: readStringValue(obj['RetryOfRunID']) || undefined,
        RejectedByPreflight: readBooleanValue(obj['RejectedByPreflight'], false),
        DryRunOnly: readBooleanValue(obj['DryRunOnly'], false),
        RecordsProcessed: readNumberValue(obj['RecordsProcessed'], 0),
        RecordsCreated: readNumberValue(obj['RecordsCreated'], 0),
        RecordsUpdated: readNumberValue(obj['RecordsUpdated'], 0),
        RecordsSkipped: readNumberValue(obj['RecordsSkipped'], 0),
        RecordsErrored: readNumberValue(obj['RecordsErrored'], 0),
        LayoutSaved: readBooleanValue(obj['LayoutSaved'], false),
        EntityResults: entityResults,
        Errors: errors,
        DurationMs: readNumberValue(obj['DurationMs'], 0),
    };
}

function parseEntityOutcomes(raw: unknown): FlatFileEntityImportOutcome[] {
    if (!Array.isArray(raw)) return [];
    const results: FlatFileEntityImportOutcome[] = [];
    for (const item of raw) {
        if (!isPlainObject(item)) continue;
        results.push({
            EntityName: readStringValue(item['EntityName']),
            Layer: readNumberValue(item['Layer'], 0),
            RecordsProcessed: readNumberValue(item['RecordsProcessed'], 0),
            RecordsCreated: readNumberValue(item['RecordsCreated'], 0),
            RecordsUpdated: readNumberValue(item['RecordsUpdated'], 0),
            RecordsSkipped: readNumberValue(item['RecordsSkipped'], 0),
            RecordsErrored: readNumberValue(item['RecordsErrored'], 0),
            Success: readBooleanValue(item['Success'], true),
        });
    }
    return results;
}

function parseImportErrors(raw: unknown): FlatFileImportErrorEntry[] {
    if (!Array.isArray(raw)) return [];
    const errors: FlatFileImportErrorEntry[] = [];
    for (const item of raw) {
        if (!isPlainObject(item)) continue;
        errors.push({
            EntityName: readStringValue(item['EntityName']),
            ExternalID: readStringValue(item['ExternalID']),
            SourceRowNumber: readNumberValue(item['SourceRowNumber'], 0),
            ErrorCode: readStringValue(item['ErrorCode']) || 'WRITE_ERROR',
            ErrorMessage: readStringValue(item['ErrorMessage']),
        });
    }
    return errors;
}

function readStringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function readRawStringValue(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function readNumberValue(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length === 0) return fallback;
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) return parsed;
    }
    return fallback;
}

function readBooleanValue(value: unknown, fallback: boolean): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const lower = value.trim().toLowerCase();
        if (lower === 'true' || lower === '1') return true;
        if (lower === 'false' || lower === '0') return false;
    }
    return fallback;
}
