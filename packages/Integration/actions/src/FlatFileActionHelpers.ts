import { ActionParam, type RunActionParams } from '@memberjunction/actions-base';
import type {
    FlatFileImportRequest,
    FlatFileInputFile,
} from '@memberjunction/integration-engine';

/** Type alias derived from FlatFileImportRequest to avoid cross-package re-exports. */
type ActionMappingSpec = FlatFileImportRequest['MappingSpec'];

/**
 * Extracts a trimmed non-empty string input parameter by case-insensitive name.
 */
export function GetActionStringParam(params: RunActionParams, name: string): string | undefined {
    const nameLower = name.toLowerCase();
    const param = params.Params?.find(p => p.Name.trim().toLowerCase() === nameLower);
    if (!param || param.Value === null || param.Value === undefined) {
        return undefined;
    }
    const text = String(param.Value).trim();
    return text.length > 0 ? text : undefined;
}

/**
 * Extracts an optional boolean input parameter ('true'/'false', boolean, or '1'/'0').
 */
export function GetActionBooleanParam(params: RunActionParams, name: string): boolean | undefined {
    const nameLower = name.toLowerCase();
    const param = params.Params?.find(p => p.Name.trim().toLowerCase() === nameLower);
    if (!param || param.Value === null || param.Value === undefined) {
        return undefined;
    }
    if (typeof param.Value === 'boolean') {
        return param.Value;
    }
    const text = String(param.Value).trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
    return undefined;
}

/**
 * Appends a strongly-typed output ActionParam onto `params.Params`.
 */
export function AddActionOutputParam(
    params: RunActionParams,
    name: string,
    value: string | number | boolean
): void {
    const outputParam = new ActionParam();
    outputParam.Name = name;
    outputParam.Type = 'Output';
    outputParam.Value = value;
    params.Params.push(outputParam);
}

/**
 * Parses and validates the `FilesJSON` action input parameter into {@link FlatFileInputFile} items.
 */
export function ParseFilesJsonParam(rawJson: string): { Files?: FlatFileInputFile[]; ErrorMessage?: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        return {
            ErrorMessage: `Parameter 'FilesJSON' is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        };
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
        return { ErrorMessage: "Parameter 'FilesJSON' must be a non-empty JSON array of file objects." };
    }

    const files: FlatFileInputFile[] = [];
    for (let i = 0; i < parsed.length; i++) {
        const entry = parseSingleInputFile(parsed[i], i);
        if (entry.ErrorMessage) {
            return { ErrorMessage: entry.ErrorMessage };
        }
        if (entry.File) {
            files.push(entry.File);
        }
    }
    return { Files: files };
}

/**
 * Parses and validates the `MappingSpecJSON` action input parameter.
 */
export function ParseMappingSpecJsonParam(
    rawJson: string
): { MappingSpec?: ActionMappingSpec; ErrorMessage?: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        return {
            ErrorMessage: `Parameter 'MappingSpecJSON' is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ErrorMessage: "Parameter 'MappingSpecJSON' must be a JSON object." };
    }

    const obj = parsed as Record<string, unknown>;
    if (obj['Version'] !== '1.0' || !Array.isArray(obj['EntitySlices'])) {
        return {
            ErrorMessage:
                "Parameter 'MappingSpecJSON' must include Version '1.0' and an EntitySlices array.",
        };
    }

    const slices: ActionMappingSpec['EntitySlices'] = [];
    for (let i = 0; i < obj['EntitySlices'].length; i++) {
        const parsedSlice = parseSliceEntry(obj['EntitySlices'][i], i);
        if (parsedSlice.ErrorMessage) {
            return { ErrorMessage: parsedSlice.ErrorMessage };
        }
        if (parsedSlice.Slice) {
            slices.push(parsedSlice.Slice);
        }
    }

    return {
        MappingSpec: {
            Version: '1.0',
            LayoutFingerprintHash:
                typeof obj['LayoutFingerprintHash'] === 'string' ? obj['LayoutFingerprintHash'] : '',
            Name: typeof obj['Name'] === 'string' ? obj['Name'] : 'Flat File Import',
            EntitySlices: slices,
            RejectOnValidationError: obj['RejectOnValidationError'] !== false,
            SaveLayoutForReuse:
                typeof obj['SaveLayoutForReuse'] === 'boolean' ? obj['SaveLayoutForReuse'] : undefined,
        },
    };
}

/**
 * Parses `TargetEntityNames` from either a JSON string array or a comma-separated list.
 */
export function ParseTargetEntityNamesParam(raw: string | undefined): string[] | undefined {
    if (!raw) {
        return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                const names = parsed
                    .filter((item): item is string => typeof item === 'string')
                    .map(s => s.trim())
                    .filter(s => s.length > 0);
                return names.length > 0 ? names : undefined;
            }
        } catch {
            // Fall through to comma-separated parsing
        }
    }
    const names = trimmed
        .split(',')
        .map(s => s.trim())
        .filter(s => s.length > 0);
    return names.length > 0 ? names : undefined;
}

// ─── Internal Helpers ────────────────────────────────────────────────

function parseSingleInputFile(
    raw: unknown,
    index: number
): { File?: FlatFileInputFile; ErrorMessage?: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ErrorMessage: `FilesJSON[${index}] must be a JSON object.` };
    }
    const obj = raw as Record<string, unknown>;
    const fileName = typeof obj['FileName'] === 'string' ? obj['FileName'].trim() : '';
    if (fileName.length === 0) {
        return { ErrorMessage: `FilesJSON[${index}] is missing required string property 'FileName'.` };
    }

    const contentText = typeof obj['ContentText'] === 'string' ? obj['ContentText'] : undefined;
    const contentBase64 = typeof obj['ContentBase64'] === 'string' ? obj['ContentBase64'] : undefined;
    const storagePath =
        typeof obj['StoragePath'] === 'string' && obj['StoragePath'].trim().length > 0
            ? obj['StoragePath'].trim()
            : undefined;
    const storageAccountID =
        typeof obj['StorageAccountID'] === 'string' && obj['StorageAccountID'].trim().length > 0
            ? obj['StorageAccountID'].trim()
            : undefined;
    const storageAccountName =
        typeof obj['StorageAccountName'] === 'string' && obj['StorageAccountName'].trim().length > 0
            ? obj['StorageAccountName'].trim()
            : undefined;

    if (contentText === undefined && contentBase64 === undefined && storagePath === undefined) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') must provide 'ContentText', 'ContentBase64', or 'StoragePath'.`,
        };
    }

    const rawFmt = obj['Format'];
    const format: FlatFileInputFile['Format'] =
        rawFmt === 'csv' || rawFmt === 'tsv' || rawFmt === 'xlsx' ? rawFmt : undefined;

    return {
        File: {
            FileName: fileName,
            ContentText: contentText,
            ContentBase64: contentBase64,
            StoragePath: storagePath,
            StorageAccountID: storageAccountID,
            StorageAccountName: storageAccountName,
            Format: format,
            Delimiter: typeof obj['Delimiter'] === 'string' ? obj['Delimiter'] : undefined,
            SheetName: typeof obj['SheetName'] === 'string' ? obj['SheetName'] : undefined,
            HasHeaderRow: typeof obj['HasHeaderRow'] === 'boolean' ? obj['HasHeaderRow'] : undefined,
        },
    };
}

function parseSliceEntry(
    raw: unknown,
    index: number
): { Slice?: ActionMappingSpec['EntitySlices'][number]; ErrorMessage?: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ErrorMessage: `MappingSpecJSON.EntitySlices[${index}] must be an object.` };
    }
    const s = raw as Record<string, unknown>;
    const targetEntityName = typeof s['TargetEntityName'] === 'string' ? s['TargetEntityName'].trim() : '';
    if (targetEntityName.length === 0) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}] is missing required 'TargetEntityName'.`,
        };
    }

    const sliceId =
        typeof s['SliceID'] === 'string' && s['SliceID'].trim().length > 0
            ? s['SliceID'].trim()
            : `slice-${index + 1}`;
    const extKeyCols = Array.isArray(s['ExternalKeyColumns'])
        ? s['ExternalKeyColumns'].filter((c): c is string => typeof c === 'string')
        : [];
    const fieldMappings = parseFieldMappingsArray(s['FieldMappings']);
    const refMappings = parseReferenceMappingsArray(s['ReferenceMappings']);
    const rowExpansion = parseRowExpansionField(s['RowExpansion']);

    return {
        Slice: {
            SliceID: sliceId,
            SourceFileName: typeof s['SourceFileName'] === 'string' ? s['SourceFileName'] : '',
            SourceSheetName: typeof s['SourceSheetName'] === 'string' ? s['SourceSheetName'] : '',
            TargetEntityName: targetEntityName,
            TargetEntityID: typeof s['TargetEntityID'] === 'string' ? s['TargetEntityID'] : undefined,
            ExternalKeyColumns: extKeyCols,
            FieldMappings: fieldMappings,
            ReferenceMappings: refMappings.length > 0 ? refMappings : undefined,
            RowExpansion: rowExpansion,
            DeduplicateWithinFile:
                typeof s['DeduplicateWithinFile'] === 'boolean' ? s['DeduplicateWithinFile'] : undefined,
        },
    };
}

function parseFieldMappingsArray(
    raw: unknown
): ActionMappingSpec['EntitySlices'][number]['FieldMappings'] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: ActionMappingSpec['EntitySlices'][number]['FieldMappings'] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const f = item as Record<string, unknown>;
        if (typeof f['SourceColumn'] !== 'string' || typeof f['DestinationField'] !== 'string') continue;
        const rawSource = f['Source'];
        const source =
            rawSource === 'saved-layout' ||
            rawSource === 'ai' ||
            rawSource === 'heuristic' ||
            rawSource === 'manual'
                ? rawSource
                : undefined;
        out.push({
            SourceColumn: f['SourceColumn'],
            DestinationField: f['DestinationField'],
            TransformPipelineJson:
                typeof f['TransformPipelineJson'] === 'string' ? f['TransformPipelineJson'] : null,
            IsKeyField: typeof f['IsKeyField'] === 'boolean' ? f['IsKeyField'] : undefined,
            DefaultValue: typeof f['DefaultValue'] === 'string' ? f['DefaultValue'] : null,
            Confidence: typeof f['Confidence'] === 'number' ? f['Confidence'] : undefined,
            Rationale: typeof f['Rationale'] === 'string' ? f['Rationale'] : undefined,
            Source: source,
        });
    }
    return out;
}

function parseReferenceMappingsArray(
    raw: unknown
): NonNullable<ActionMappingSpec['EntitySlices'][number]['ReferenceMappings']> {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: NonNullable<ActionMappingSpec['EntitySlices'][number]['ReferenceMappings']> = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const r = item as Record<string, unknown>;
        if (
            typeof r['DestinationField'] !== 'string' ||
            typeof r['ParentEntityName'] !== 'string' ||
            typeof r['SourceParentKeyColumn'] !== 'string'
        ) {
            continue;
        }
        out.push({
            DestinationField: r['DestinationField'],
            ParentEntityName: r['ParentEntityName'],
            SourceParentKeyColumn: r['SourceParentKeyColumn'],
            IsRequired: Boolean(r['IsRequired']),
        });
    }
    return out;
}

function parseRowExpansionField(
    raw: unknown
): ActionMappingSpec['EntitySlices'][number]['RowExpansion'] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const obj = raw as Record<string, unknown>;
    const quantityColumn = typeof obj['QuantityColumn'] === 'string' ? obj['QuantityColumn'] : '';
    if (quantityColumn.length === 0) {
        return undefined;
    }
    const splitCols = Array.isArray(obj['SplitAmountColumns'])
        ? obj['SplitAmountColumns'].filter((c): c is string => typeof c === 'string')
        : undefined;
    return {
        QuantityColumn: quantityColumn,
        MaxExpansionPerRow:
            typeof obj['MaxExpansionPerRow'] === 'number' ? obj['MaxExpansionPerRow'] : undefined,
        SplitAmountColumns: splitCols,
        SequenceFieldName:
            typeof obj['SequenceFieldName'] === 'string' ? obj['SequenceFieldName'] : undefined,
        ExternalIdSuffixFormat:
            typeof obj['ExternalIdSuffixFormat'] === 'string'
                ? obj['ExternalIdSuffixFormat']
                : undefined,
    };
}
