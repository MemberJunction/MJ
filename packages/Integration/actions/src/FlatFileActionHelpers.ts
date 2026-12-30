import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import { IsValidUUID } from '@memberjunction/global';
import type {
    FlatFileImportRequest,
    FlatFileInputFile,
} from '@memberjunction/integration-engine';

/** Type alias derived from FlatFileImportRequest to avoid cross-package re-exports. */
type ActionMappingSpec = FlatFileImportRequest['MappingSpec'];

/** Maximum inline text/base64 payload size accepted per file and in aggregate over action JSON parameters (50 MiB). */
const MAX_INLINE_FILE_PAYLOAD_CHARS = 50 * 1024 * 1024;

/** Pre-parse raw JSON ceiling for FilesJSON (55 MiB) to prevent V8 heap spikes on malformed huge payloads. */
const MAX_FILES_JSON_CHARS = 55 * 1024 * 1024;

/** Pre-parse raw JSON ceiling for MappingSpecJSON (5 MiB). */
const MAX_MAPPING_SPEC_JSON_CHARS = 5 * 1024 * 1024;

/** Maximum number of files accepted in a single FilesJSON request. */
const MAX_FILES_PER_REQUEST = 50;

/** Maximum compressed byte size allowed for a single `.xlsx` workbook (matches SpreadsheetEngine's 15 MiB ZIP limit). */
const MAX_XLSX_COMPRESSED_BYTES = 15 * 1024 * 1024;

/** Maximum allowed per-row expansion limit accepted from action callers. */
const MAX_ALLOWED_EXPANSION_PER_ROW = 10_000;

/** Maximum entity slices permitted in a single MappingSpecJSON request. */
const MAX_ENTITY_SLICES_PER_SPEC = 50;

/** Maximum field mappings permitted per entity slice in MappingSpecJSON. */
const MAX_FIELD_MAPPINGS_PER_SLICE = 500;

/** Maximum reference mappings permitted per entity slice in MappingSpecJSON. */
const MAX_REFERENCE_MAPPINGS_PER_SLICE = 100;

/** Maximum external key columns permitted per entity slice in MappingSpecJSON. */
const MAX_EXTERNAL_KEY_COLUMNS_PER_SLICE = 20;

/** Maximum length permitted for SliceID values in MappingSpecJSON. */
const MAX_SLICE_ID_LENGTH = 200;

/** Maximum length permitted for MappingSpec.Name. */
const MAX_MAPPING_NAME_LENGTH = 500;

/** Maximum length permitted for MappingSpec.LayoutFingerprintHash. */
const MAX_LAYOUT_FINGERPRINT_HASH_LENGTH = 256;

/** Maximum length permitted for FieldMapping.DefaultValue. */
const MAX_DEFAULT_VALUE_LENGTH = 4_000;

/** Maximum transform pipeline steps permitted per field mapping. */
const MAX_TRANSFORM_PIPELINE_STEPS = 20;

/** Maximum split amount columns permitted on a single slice RowExpansion rule. */
const MAX_SPLIT_AMOUNT_COLUMNS_PER_SLICE = 100;

/**
 * Validates whether a string is a canonical 36-character UUID using `@memberjunction/global`.
 */
export function IsActionUuidParam(value: string): boolean {
    return IsValidUUID(value);
}

/**
 * Extracts a trimmed non-empty string input parameter by case-insensitive name.
 * Serializes pre-parsed JSON object/array parameter values cleanly instead of coercing to `[object Object]`.
 */
export function GetActionStringParam(params: RunActionParams, name: string): string | undefined {
    const nameLower = name.toLowerCase();
    const param = params.Params?.find(p => p.Name.trim().toLowerCase() === nameLower);
    if (!param || param.Value === null || param.Value === undefined) {
        return undefined;
    }
    const raw =
        typeof param.Value === 'object'
            ? JSON.stringify(param.Value)
            : String(param.Value);
    const text = raw.trim();
    return text.length > 0 ? text : undefined;
}

/**
 * Extracts an optional boolean input parameter ('true'/'false', boolean, or '1'/'0').
 */
export function GetActionBooleanParam(params: RunActionParams, name: string): boolean | undefined {
    return ParseActionBooleanParam(params, name).Value;
}

/**
 * Parses an optional boolean input parameter and returns an explicit ErrorMessage on invalid
 * non-boolean strings (such as `'yes'` or `'tru'`) so callers never silently fall through to defaults.
 */
export function ParseActionBooleanParam(
    params: RunActionParams,
    name: string
): { Value?: boolean; ErrorMessage?: string } {
    const nameLower = name.toLowerCase();
    const param = params.Params?.find(p => p.Name.trim().toLowerCase() === nameLower);
    if (!param || param.Value === null || param.Value === undefined) {
        return {};
    }
    if (typeof param.Value === 'boolean') {
        return { Value: param.Value };
    }
    const text = String(param.Value).trim().toLowerCase();
    if (text.length === 0) {
        return {};
    }
    if (text === 'true' || text === '1') return { Value: true };
    if (text === 'false' || text === '0') return { Value: false };
    return {
        ErrorMessage: `Parameter '${name}' must be a boolean ('true' or 'false'), got '${String(param.Value)}'.`,
    };
}

/**
 * Sets or appends an output ActionParam onto `params.Params` as a plain object literal so
 * `ActionResolver` / `CopyScalarsAndArrays` preserves every output field over GraphQL.
 */
export function AddActionOutputParam(
    params: RunActionParams,
    name: string,
    value: string | number | boolean
): void {
    if (!Array.isArray(params.Params)) {
        params.Params = [];
    }
    const nameLower = name.toLowerCase();
    // Normalize Type via trim().toLowerCase() because SQL Server nchar(10) ActionParam.Type values arrive right-padded (e.g. 'Output    ', 'Both      ').
    const existingIdx = params.Params.findIndex(p => {
        const typeLower = typeof p.Type === 'string' ? p.Type.trim().toLowerCase() : '';
        return p.Name.trim().toLowerCase() === nameLower && (typeLower === 'output' || typeLower === 'both');
    });
    const existingTypeLower =
        existingIdx >= 0 && typeof params.Params[existingIdx].Type === 'string'
            ? params.Params[existingIdx].Type.trim().toLowerCase()
            : 'output';
    const plainParam = {
        Name: name,
        Type: (existingTypeLower === 'both' ? 'Both' : 'Output') as ActionParam['Type'],
        Value: value,
    } as ActionParam;
    if (existingIdx >= 0) {
        params.Params[existingIdx] = plainParam;
    } else {
        params.Params.push(plainParam);
    }
}

/**
 * Parses and validates the `FilesJSON` action input parameter into {@link FlatFileInputFile} items.
 */
export function ParseFilesJsonParam(rawJson: string): { Files?: FlatFileInputFile[]; ErrorMessage?: string } {
    if (rawJson.length > MAX_FILES_JSON_CHARS) {
        return {
            ErrorMessage: `Parameter 'FilesJSON' exceeds the maximum allowed size (${MAX_FILES_JSON_CHARS} characters). Upload large files to MJ File Storage and pass StoragePath.`,
        };
    }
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
    if (parsed.length > MAX_FILES_PER_REQUEST) {
        return {
            ErrorMessage: `Parameter 'FilesJSON' contains ${parsed.length} files, exceeding the maximum of ${MAX_FILES_PER_REQUEST} files per request.`,
        };
    }

    const files: FlatFileInputFile[] = [];
    let totalInlineChars = 0;
    for (let i = 0; i < parsed.length; i++) {
        const entry = parseSingleInputFile(parsed[i], i);
        if (entry.ErrorMessage) {
            return { ErrorMessage: entry.ErrorMessage };
        }
        if (entry.File) {
            totalInlineChars += (entry.File.ContentText?.length ?? 0) + (entry.File.ContentBase64?.length ?? 0);
            if (totalInlineChars > MAX_INLINE_FILE_PAYLOAD_CHARS) {
                return {
                    ErrorMessage: `Aggregate inline payload across FilesJSON exceeds the maximum allowed size (${MAX_INLINE_FILE_PAYLOAD_CHARS} characters). Upload large files to MJ File Storage and pass StoragePath.`,
                };
            }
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
    if (rawJson.length > MAX_MAPPING_SPEC_JSON_CHARS) {
        return {
            ErrorMessage: `Parameter 'MappingSpecJSON' exceeds the maximum allowed size (${MAX_MAPPING_SPEC_JSON_CHARS} characters).`,
        };
    }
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
    if (obj['Version'] !== '1.0' || !Array.isArray(obj['EntitySlices']) || obj['EntitySlices'].length === 0) {
        return {
            ErrorMessage:
                "Parameter 'MappingSpecJSON' must include Version '1.0' and a non-empty EntitySlices array.",
        };
    }
    if (obj['EntitySlices'].length > MAX_ENTITY_SLICES_PER_SPEC) {
        return {
            ErrorMessage: `Parameter 'MappingSpecJSON' contains ${obj['EntitySlices'].length} entity slices, exceeding the maximum of ${MAX_ENTITY_SLICES_PER_SPEC}.`,
        };
    }
    if (obj['Name'] !== undefined && obj['Name'] !== null) {
        if (typeof obj['Name'] !== 'string' || obj['Name'].length > MAX_MAPPING_NAME_LENGTH) {
            return {
                ErrorMessage: `Parameter 'MappingSpecJSON.Name' must be a string of at most ${MAX_MAPPING_NAME_LENGTH} characters.`,
            };
        }
    }
    if (obj['LayoutFingerprintHash'] !== undefined && obj['LayoutFingerprintHash'] !== null) {
        if (
            typeof obj['LayoutFingerprintHash'] !== 'string' ||
            obj['LayoutFingerprintHash'].length > MAX_LAYOUT_FINGERPRINT_HASH_LENGTH
        ) {
            return {
                ErrorMessage: `Parameter 'MappingSpecJSON.LayoutFingerprintHash' must be a string of at most ${MAX_LAYOUT_FINGERPRINT_HASH_LENGTH} characters.`,
            };
        }
    }
    if (
        obj['RejectOnValidationError'] !== undefined &&
        obj['RejectOnValidationError'] !== null &&
        typeof obj['RejectOnValidationError'] !== 'boolean'
    ) {
        return {
            ErrorMessage: "Parameter 'MappingSpecJSON.RejectOnValidationError' must be a boolean.",
        };
    }
    if (
        obj['SaveLayoutForReuse'] !== undefined &&
        obj['SaveLayoutForReuse'] !== null &&
        typeof obj['SaveLayoutForReuse'] !== 'boolean'
    ) {
        return {
            ErrorMessage: "Parameter 'MappingSpecJSON.SaveLayoutForReuse' must be a boolean.",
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

    const trimmedName = typeof obj['Name'] === 'string' ? obj['Name'].trim() : '';
    return {
        MappingSpec: {
            Version: '1.0',
            LayoutFingerprintHash:
                typeof obj['LayoutFingerprintHash'] === 'string' ? obj['LayoutFingerprintHash'].trim() : '',
            Name: trimmedName.length > 0 ? trimmedName : 'Flat File Import',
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
export function ParseTargetEntityNamesParam(
    raw: string | undefined
): { Names?: string[]; ErrorMessage?: string } {
    if (!raw) {
        return {};
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (!Array.isArray(parsed)) {
                return { ErrorMessage: "Parameter 'TargetEntityNames' JSON must be an array of entity names." };
            }
            if (parsed.some(item => typeof item !== 'string')) {
                return { ErrorMessage: "Parameter 'TargetEntityNames' JSON array must contain only non-empty entity name strings." };
            }
            const names = (parsed as string[])
                .map(s => s.trim())
                .filter(s => s.length > 0);
            if (names.length === 0) {
                return { ErrorMessage: "Parameter 'TargetEntityNames' JSON array cannot be empty; omit the parameter to inspect all accessible entities." };
            }
            return { Names: names };
        } catch (err) {
            return {
                ErrorMessage: `Parameter 'TargetEntityNames' is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }
    const names = trimmed
        .split(',')
        .map(s => s.trim())
        .filter(s => s.length > 0);
    return { Names: names.length > 0 ? names : undefined };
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

    const rawContentText = obj['ContentText'];
    if (rawContentText !== undefined && rawContentText !== null && typeof rawContentText !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'ContentText' must be a string.`,
        };
    }
    const rawContentBase64 = obj['ContentBase64'];
    if (rawContentBase64 !== undefined && rawContentBase64 !== null && typeof rawContentBase64 !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'ContentBase64' must be a string.`,
        };
    }
    const rawStoragePath = obj['StoragePath'];
    if (rawStoragePath !== undefined && rawStoragePath !== null && typeof rawStoragePath !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'StoragePath' must be a string.`,
        };
    }

    const contentText = typeof rawContentText === 'string' ? rawContentText : undefined;
    const contentBase64 = typeof rawContentBase64 === 'string' ? rawContentBase64 : undefined;
    const storagePath =
        typeof rawStoragePath === 'string' && rawStoragePath.trim().length > 0
            ? rawStoragePath.trim()
            : undefined;
    const rawStorageAccountID = obj['StorageAccountID'];
    if (rawStorageAccountID !== undefined && rawStorageAccountID !== null && typeof rawStorageAccountID !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'StorageAccountID' must be a UUID string.`,
        };
    }
    const storageAccountID =
        typeof rawStorageAccountID === 'string' && rawStorageAccountID.trim().length > 0
            ? rawStorageAccountID.trim()
            : undefined;

    const rawStorageAccountName = obj['StorageAccountName'];
    if (rawStorageAccountName !== undefined && rawStorageAccountName !== null && typeof rawStorageAccountName !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'StorageAccountName' must be a string.`,
        };
    }
    const storageAccountName =
        typeof rawStorageAccountName === 'string' && rawStorageAccountName.trim().length > 0
            ? rawStorageAccountName.trim()
            : undefined;

    if (obj['HasHeaderRow'] !== undefined && obj['HasHeaderRow'] !== null && typeof obj['HasHeaderRow'] !== 'boolean') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'HasHeaderRow' must be a boolean.`,
        };
    }
    if (obj['SheetName'] !== undefined && obj['SheetName'] !== null && typeof obj['SheetName'] !== 'string') {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'SheetName' must be a string.`,
        };
    }
    let delimiter: string | undefined;
    if (obj['Delimiter'] !== undefined && obj['Delimiter'] !== null && obj['Delimiter'] !== '') {
        if (
            typeof obj['Delimiter'] !== 'string' ||
            obj['Delimiter'].length !== 1 ||
            obj['Delimiter'] === '"' ||
            obj['Delimiter'] === '\r' ||
            obj['Delimiter'] === '\n'
        ) {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') 'Delimiter' must be a single non-quote, non-newline character.`,
            };
        }
        delimiter = obj['Delimiter'];
    }

    const providedSourceCount = [
        contentText !== undefined,
        contentBase64 !== undefined,
        storagePath !== undefined,
    ].filter(Boolean).length;
    if (providedSourceCount === 0) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') must provide 'ContentText', 'ContentBase64', or 'StoragePath'.`,
        };
    }
    if (providedSourceCount > 1) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') must provide only one of 'ContentText', 'ContentBase64', or 'StoragePath' (not multiple).`,
        };
    }

    let format: FlatFileInputFile['Format'];
    const rawFmt = obj['Format'];
    if (rawFmt !== undefined && rawFmt !== null && rawFmt !== '') {
        if (typeof rawFmt !== 'string') {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') Format must be 'csv', 'tsv', or 'xlsx'.`,
            };
        }
        const normalizedFmt = rawFmt.trim().toLowerCase();
        if (normalizedFmt !== 'csv' && normalizedFmt !== 'tsv' && normalizedFmt !== 'xlsx') {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') has unsupported Format '${rawFmt}'. Expected 'csv', 'tsv', or 'xlsx'.`,
            };
        }
        format = normalizedFmt;
    }

    // Honor explicit Format: 'csv' | 'tsv' even when FileName ends with '.xlsx' (e.g. sampled sheet CSV payloads for AI preview).
    const isXlsx = format === 'xlsx' || (format === undefined && fileName.toLowerCase().endsWith('.xlsx'));
    if (isXlsx && contentText !== undefined) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') is an XLSX workbook and must supply binary 'ContentBase64' or 'StoragePath', not 'ContentText'.`,
        };
    }

    if (contentText !== undefined && contentText.length > MAX_INLINE_FILE_PAYLOAD_CHARS) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') ContentText exceeds maximum inline size (${MAX_INLINE_FILE_PAYLOAD_CHARS} characters). Upload to MJ File Storage and pass StoragePath.`,
        };
    }

    if (contentBase64 !== undefined) {
        if (contentBase64.length > MAX_INLINE_FILE_PAYLOAD_CHARS) {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') ContentBase64 exceeds maximum inline size (${MAX_INLINE_FILE_PAYLOAD_CHARS} characters). Upload to MJ File Storage and pass StoragePath.`,
            };
        }
        const base64Info = inspectBase64Payload(contentBase64);
        if (!base64Info.Valid) {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') contains invalid base64 in 'ContentBase64'.`,
            };
        }
        // Sniff ZIP local-file-header magic (PK\x03\x04) on base64 payloads even after leading whitespace.
        const headBytes = base64Info.Head8.length >= 8 ? Buffer.from(base64Info.Head8, 'base64') : null;
        const hasZipMagic =
            headBytes !== null &&
            headBytes.length >= 4 &&
            headBytes[0] === 0x50 &&
            headBytes[1] === 0x4b &&
            headBytes[2] === 0x03 &&
            headBytes[3] === 0x04;
        if (hasZipMagic && (format === 'csv' || format === 'tsv')) {
            return {
                ErrorMessage: `FilesJSON[${index}] ('${fileName}') contains binary ZIP/XLSX data and cannot be parsed with explicit Format '${format}'.`,
            };
        }
        const isZipBase64 = format === undefined && hasZipMagic;
        if (isZipBase64) {
            format = 'xlsx';
        }
        if (isXlsx || isZipBase64) {
            if (base64Info.DecodedBytes > MAX_XLSX_COMPRESSED_BYTES) {
                return {
                    ErrorMessage: `FilesJSON[${index}] ('${fileName}') exceeds maximum compressed XLSX size (${MAX_XLSX_COMPRESSED_BYTES} bytes).`,
                };
            }
        }
    }

    if (storageAccountID && !IsValidUUID(storageAccountID)) {
        return {
            ErrorMessage: `FilesJSON[${index}] ('${fileName}') has invalid UUID in 'StorageAccountID'.`,
        };
    }

    return {
        File: {
            FileName: fileName,
            ContentText: contentText,
            ContentBase64: contentBase64,
            StoragePath: storagePath,
            StorageAccountID: storageAccountID,
            StorageAccountName: storageAccountName,
            Format: format,
            Delimiter: delimiter,
            SheetName:
                typeof obj['SheetName'] === 'string' && obj['SheetName'].trim().length > 0
                    ? obj['SheetName']
                    : undefined,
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

    if (s['SliceID'] !== undefined && s['SliceID'] !== null && typeof s['SliceID'] !== 'string') {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].SliceID must be a string.`,
        };
    }
    if (s['SourceFileName'] !== undefined && s['SourceFileName'] !== null && typeof s['SourceFileName'] !== 'string') {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].SourceFileName must be a string.`,
        };
    }
    if (s['SourceSheetName'] !== undefined && s['SourceSheetName'] !== null && typeof s['SourceSheetName'] !== 'string') {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].SourceSheetName must be a string.`,
        };
    }
    if (s['TargetEntityID'] !== undefined && s['TargetEntityID'] !== null && typeof s['TargetEntityID'] !== 'string') {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].TargetEntityID must be a UUID string.`,
        };
    }

    const sliceId =
        typeof s['SliceID'] === 'string' && s['SliceID'].trim().length > 0
            ? s['SliceID'].trim()
            : `slice-${index + 1}`;
    if (sliceId.length > MAX_SLICE_ID_LENGTH) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].SliceID exceeds the maximum length of ${MAX_SLICE_ID_LENGTH} characters.`,
        };
    }
    if (
        s['DeduplicateWithinFile'] !== undefined &&
        s['DeduplicateWithinFile'] !== null &&
        typeof s['DeduplicateWithinFile'] !== 'boolean'
    ) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].DeduplicateWithinFile must be a boolean.`,
        };
    }
    if (s['ExternalKeyColumns'] !== undefined && s['ExternalKeyColumns'] !== null) {
        if (
            !Array.isArray(s['ExternalKeyColumns']) ||
            s['ExternalKeyColumns'].some(c => typeof c !== 'string' || c.trim().length === 0)
        ) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].ExternalKeyColumns must be an array of non-empty column name strings.`,
            };
        }
    }
    const extKeyCols = Array.isArray(s['ExternalKeyColumns'])
        ? (s['ExternalKeyColumns'] as string[]).map(c => c.trim())
        : [];
    if (extKeyCols.length > MAX_EXTERNAL_KEY_COLUMNS_PER_SLICE) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}].ExternalKeyColumns contains ${extKeyCols.length} entries, exceeding the maximum of ${MAX_EXTERNAL_KEY_COLUMNS_PER_SLICE}.`,
        };
    }
    const fieldMappings = parseFieldMappingsArray(s['FieldMappings'], index);
    if (fieldMappings.ErrorMessage) {
        return { ErrorMessage: fieldMappings.ErrorMessage };
    }
    const refMappings = parseReferenceMappingsArray(s['ReferenceMappings'], index);
    if (refMappings.ErrorMessage) {
        return { ErrorMessage: refMappings.ErrorMessage };
    }
    const rowExpansion = parseRowExpansionField(s['RowExpansion'], index);
    if (rowExpansion.ErrorMessage) {
        return { ErrorMessage: rowExpansion.ErrorMessage };
    }

    const rawTargetEntityId =
        typeof s['TargetEntityID'] === 'string' && s['TargetEntityID'].trim().length > 0
            ? s['TargetEntityID'].trim()
            : undefined;
    if (rawTargetEntityId && !IsValidUUID(rawTargetEntityId)) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${index}] has invalid UUID in 'TargetEntityID'.`,
        };
    }

    return {
        Slice: {
            SliceID: sliceId,
            SourceFileName: typeof s['SourceFileName'] === 'string' ? s['SourceFileName'].trim() : '',
            SourceSheetName: typeof s['SourceSheetName'] === 'string' ? s['SourceSheetName'] : '',
            TargetEntityName: targetEntityName,
            TargetEntityID: rawTargetEntityId,
            ExternalKeyColumns: extKeyCols,
            FieldMappings: fieldMappings.Entries ?? [],
            ReferenceMappings:
                refMappings.Entries && refMappings.Entries.length > 0 ? refMappings.Entries : undefined,
            RowExpansion: rowExpansion.Rule,
            DeduplicateWithinFile:
                typeof s['DeduplicateWithinFile'] === 'boolean' ? s['DeduplicateWithinFile'] : undefined,
        },
    };
}

function inspectBase64Payload(raw: string): { Valid: boolean; DecodedBytes: number; Head8: string } {
    let nonWhitespaceLen = 0;
    let paddingCount = 0;
    let head8 = '';
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        if (code === 10 || code === 13 || code === 32 || code === 9) {
            continue;
        }
        if (code === 61) { // '='
            paddingCount++;
            if (paddingCount > 2) return { Valid: false, DecodedBytes: 0, Head8: '' };
            nonWhitespaceLen++;
            if (head8.length < 8) {
                head8 += '=';
            }
            continue;
        }
        if (paddingCount > 0) {
            return { Valid: false, DecodedBytes: 0, Head8: '' };
        }
        const valid =
            (code >= 65 && code <= 90) ||
            (code >= 97 && code <= 122) ||
            (code >= 48 && code <= 57) ||
            code === 43 || // '+'
            code === 47;   // '/'
        if (!valid) return { Valid: false, DecodedBytes: 0, Head8: '' };
        nonWhitespaceLen++;
        if (head8.length < 8) {
            head8 += raw[i];
        }
    }
    if (nonWhitespaceLen === 0 || nonWhitespaceLen % 4 !== 0) {
        return { Valid: false, DecodedBytes: 0, Head8: '' };
    }
    return {
        Valid: true,
        DecodedBytes: (nonWhitespaceLen / 4) * 3 - paddingCount,
        Head8: head8,
    };
}

function parseFieldMappingsArray(
    raw: unknown,
    sliceIndex: number
): { Entries?: ActionMappingSpec['EntitySlices'][number]['FieldMappings']; ErrorMessage?: string } {
    if (raw === undefined || raw === null) {
        return { Entries: [] };
    }
    if (!Array.isArray(raw)) {
        return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings must be an array.` };
    }
    if (raw.length > MAX_FIELD_MAPPINGS_PER_SLICE) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings contains ${raw.length} entries, exceeding the maximum of ${MAX_FIELD_MAPPINGS_PER_SLICE}.`,
        };
    }
    const out: ActionMappingSpec['EntitySlices'][number]['FieldMappings'] = [];
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}] must be an object.` };
        }
        const f = item as Record<string, unknown>;
        if (
            typeof f['SourceColumn'] !== 'string' ||
            typeof f['DestinationField'] !== 'string' ||
            f['DestinationField'].trim().length === 0
        ) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}] requires string 'SourceColumn' and non-empty string 'DestinationField'.`,
            };
        }
        let transformPipelineJson: string | null = null;
        if (f['TransformPipelineJson'] !== undefined && f['TransformPipelineJson'] !== null) {
            if (typeof f['TransformPipelineJson'] !== 'string') {
                return {
                    ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].TransformPipelineJson must be a JSON string or null.`,
                };
            }
            const trimmedPipeline = f['TransformPipelineJson'].trim();
            if (trimmedPipeline.length > 0) {
                let parsedPipeline: unknown;
                try {
                    parsedPipeline = JSON.parse(trimmedPipeline);
                } catch (err) {
                    return {
                        ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].TransformPipelineJson is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
                    };
                }
                if (!Array.isArray(parsedPipeline)) {
                    return {
                        ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].TransformPipelineJson must be a JSON array.`,
                    };
                }
                if (parsedPipeline.length > MAX_TRANSFORM_PIPELINE_STEPS) {
                    return {
                        ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].TransformPipelineJson contains ${parsedPipeline.length} steps, exceeding the maximum of ${MAX_TRANSFORM_PIPELINE_STEPS}.`,
                    };
                }
                // Normalize empty '[]' pipeline to null so it does not satisfy synthetic SourceColumn='' mappings.
                transformPipelineJson = parsedPipeline.length > 0 ? trimmedPipeline : null;
            }
        }
        if (f['DefaultValue'] !== undefined && f['DefaultValue'] !== null && typeof f['DefaultValue'] !== 'string') {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].DefaultValue must be a string or null.`,
            };
        }
        const defaultValue = typeof f['DefaultValue'] === 'string' ? f['DefaultValue'] : null;
        if (defaultValue !== null && defaultValue.length > MAX_DEFAULT_VALUE_LENGTH) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].DefaultValue exceeds the maximum length of ${MAX_DEFAULT_VALUE_LENGTH} characters.`,
            };
        }
        if (f['IsKeyField'] !== undefined && f['IsKeyField'] !== null && typeof f['IsKeyField'] !== 'boolean') {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}].IsKeyField must be a boolean.`,
            };
        }
        const normalizedSourceColumn = f['SourceColumn'].trim();
        if (normalizedSourceColumn.length === 0 && defaultValue === null && transformPipelineJson === null) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].FieldMappings[${i}] requires non-empty 'SourceColumn' unless 'DefaultValue' or a non-empty 'TransformPipelineJson' is supplied.`,
            };
        }
        const rawSource = f['Source'];
        const source =
            rawSource === 'saved-layout' ||
            rawSource === 'ai' ||
            rawSource === 'heuristic' ||
            rawSource === 'manual'
                ? rawSource
                : undefined;
        out.push({
            SourceColumn: normalizedSourceColumn,
            DestinationField: f['DestinationField'].trim(),
            TransformPipelineJson: transformPipelineJson,
            IsKeyField: typeof f['IsKeyField'] === 'boolean' ? f['IsKeyField'] : undefined,
            DefaultValue: defaultValue,
            Confidence: typeof f['Confidence'] === 'number' ? f['Confidence'] : undefined,
            Rationale: typeof f['Rationale'] === 'string' ? f['Rationale'] : undefined,
            Source: source,
        });
    }
    return { Entries: out };
}

function parseReferenceMappingsArray(
    raw: unknown,
    sliceIndex: number
): { Entries?: NonNullable<ActionMappingSpec['EntitySlices'][number]['ReferenceMappings']>; ErrorMessage?: string } {
    if (raw === undefined || raw === null) {
        return { Entries: [] };
    }
    if (!Array.isArray(raw)) {
        return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].ReferenceMappings must be an array.` };
    }
    if (raw.length > MAX_REFERENCE_MAPPINGS_PER_SLICE) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].ReferenceMappings contains ${raw.length} entries, exceeding the maximum of ${MAX_REFERENCE_MAPPINGS_PER_SLICE}.`,
        };
    }
    const out: NonNullable<ActionMappingSpec['EntitySlices'][number]['ReferenceMappings']> = [];
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].ReferenceMappings[${i}] must be an object.` };
        }
        const r = item as Record<string, unknown>;
        if (
            typeof r['DestinationField'] !== 'string' ||
            r['DestinationField'].trim().length === 0 ||
            typeof r['ParentEntityName'] !== 'string' ||
            r['ParentEntityName'].trim().length === 0 ||
            typeof r['SourceParentKeyColumn'] !== 'string' ||
            r['SourceParentKeyColumn'].trim().length === 0
        ) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].ReferenceMappings[${i}] requires non-empty string 'DestinationField', 'ParentEntityName', and 'SourceParentKeyColumn'.`,
            };
        }
        if (r['IsRequired'] !== undefined && r['IsRequired'] !== null && typeof r['IsRequired'] !== 'boolean') {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].ReferenceMappings[${i}].IsRequired must be a boolean.`,
            };
        }
        out.push({
            DestinationField: r['DestinationField'].trim(),
            ParentEntityName: r['ParentEntityName'].trim(),
            SourceParentKeyColumn: r['SourceParentKeyColumn'].trim(),
            IsRequired: r['IsRequired'] === true,
        });
    }
    return { Entries: out };
}

function parseRowExpansionField(
    raw: unknown,
    sliceIndex: number
): { Rule?: ActionMappingSpec['EntitySlices'][number]['RowExpansion']; ErrorMessage?: string } {
    if (raw === undefined || raw === null) {
        return {};
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion must be an object.` };
    }
    const obj = raw as Record<string, unknown>;
    const quantityColumn = typeof obj['QuantityColumn'] === 'string' ? obj['QuantityColumn'].trim() : '';
    if (quantityColumn.length === 0) {
        return { ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion requires non-empty string 'QuantityColumn'.` };
    }
    let maxExpansionPerRow: number | undefined;
    if (obj['MaxExpansionPerRow'] !== undefined && obj['MaxExpansionPerRow'] !== null) {
        const candidate = obj['MaxExpansionPerRow'];
        if (
            typeof candidate !== 'number' ||
            !Number.isInteger(candidate) ||
            candidate < 1 ||
            candidate > MAX_ALLOWED_EXPANSION_PER_ROW
        ) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.MaxExpansionPerRow must be an integer between 1 and ${MAX_ALLOWED_EXPANSION_PER_ROW}.`,
            };
        }
        maxExpansionPerRow = candidate;
    }
    let splitCols: string[] | undefined;
    if (obj['SplitAmountColumns'] !== undefined && obj['SplitAmountColumns'] !== null) {
        if (!Array.isArray(obj['SplitAmountColumns'])) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.SplitAmountColumns must be an array of non-empty column names.`,
            };
        }
        if (obj['SplitAmountColumns'].length > MAX_SPLIT_AMOUNT_COLUMNS_PER_SLICE) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.SplitAmountColumns contains ${obj['SplitAmountColumns'].length} entries, exceeding the maximum of ${MAX_SPLIT_AMOUNT_COLUMNS_PER_SLICE}.`,
            };
        }
        if (obj['SplitAmountColumns'].some(c => typeof c !== 'string' || c.trim().length === 0)) {
            return {
                ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.SplitAmountColumns must contain only non-empty strings.`,
            };
        }
        splitCols = (obj['SplitAmountColumns'] as string[]).map(c => c.trim());
    }
    if (
        obj['SequenceFieldName'] !== undefined &&
        obj['SequenceFieldName'] !== null &&
        typeof obj['SequenceFieldName'] !== 'string'
    ) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.SequenceFieldName must be a string.`,
        };
    }
    if (
        obj['ExternalIdSuffixFormat'] !== undefined &&
        obj['ExternalIdSuffixFormat'] !== null &&
        typeof obj['ExternalIdSuffixFormat'] !== 'string'
    ) {
        return {
            ErrorMessage: `MappingSpecJSON.EntitySlices[${sliceIndex}].RowExpansion.ExternalIdSuffixFormat must be a string.`,
        };
    }
    return {
        Rule: {
            QuantityColumn: quantityColumn,
            MaxExpansionPerRow: maxExpansionPerRow,
            SplitAmountColumns: splitCols,
            SequenceFieldName:
                typeof obj['SequenceFieldName'] === 'string' && obj['SequenceFieldName'].trim().length > 0
                    ? obj['SequenceFieldName'].trim()
                    : undefined,
            ExternalIdSuffixFormat:
                typeof obj['ExternalIdSuffixFormat'] === 'string'
                    ? obj['ExternalIdSuffixFormat']
                    : undefined,
        },
    };
}
