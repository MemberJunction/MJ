import type { IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  BuildEntityDescriptorFromEntityInfo,
  BuildFlatFileSheetKey,
  ComputeLayoutFingerprint,
  NormalizeColumnName,
  ResolveSavedLayoutSheetAssignments,
  type FlatFileColumnSuggestion,
  type FlatFileEntityDescriptor,
  type FlatFileEntityFieldDescriptor,
  type FlatFileEntitySliceSpec,
  type FlatFileFieldMappingEntry,
  type FlatFileFormat,
  type FlatFileMappingSpec,
  type FlatFileParsedSheet,
  type FlatFileReferenceMappingSpec,
  type FlatFileRowExpansionRule,
  type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';

/** Configuration JSON key on MJCompanyIntegrationEntity storing reusable flat-file layouts. */
export const FLAT_FILE_SAVED_LAYOUTS_KEY = 'flatFileLayouts';

/** Chunk size in bytes for browser-safe base64 encoding without exceeding argument stack limits. */
const BASE64_ENCODE_CHUNK_BYTES = 8192;

/** Bytes per kilobyte for human-readable file size formatting. */
const BYTES_PER_KB = 1024;

/** Inline preview character threshold above which CSV/TSV AI previews send sampled rows instead of full files. */
const MAX_INLINE_PREVIEW_SAMPLE_CHARS = 16_384;

/** Maximum data rows included when constructing a compact inline CSV preview for AI column mapping. */
const MAX_PREVIEW_SAMPLE_ROWS = 25;

/** Step numbers in the 4-step flat-file import wizard. */
export type FlatFileWizardStep = 1 | 2 | 3 | 4;

/** Filter options for the Step 3 pre-flight validation issues list. */
export type FlatFileValidationFilter = 'all' | 'error' | 'warning';

/** Visual confidence badge category for a mapped source column. */
export type FlatFileMappingBadgeKind = 'saved-layout' | 'ai' | 'exact' | 'smart' | 'manual' | 'unmapped';

/** Raw uploaded file plus all sheets parsed from it in the browser. */
export interface FlatFileUploadedSource {
  FileName: string;
  Format: FlatFileFormat;
  SizeBytes: number;
  ContentText?: string;
  ContentBase64?: string;
  StoragePath?: string;
  StorageAccountID?: string;
  StorageAccountName?: string;
  Sheets: FlatFileParsedSheet[];
}

/** Storage upload result returned by a host-supplied MJ File Storage upload callback. */
export interface FlatFileStorageUploadResult {
  StoragePath: string;
  StorageAccountID?: string;
  StorageAccountName?: string;
}

/** Optional host callback uploading a browser File into MJ File Storage prior to import. */
export type FlatFileStorageUploader = (file: File) => Promise<FlatFileStorageUploadResult>;

/** Generic company integration option displayed in the wizard connection picker. */
export interface FlatFileIntegrationOption {
  ID: string;
  Name: string;
  IntegrationTypeName?: string | null;
  IsActive: boolean;
  Configuration?: string | null;
}

/** Status badge color category for recent flat-file import runs. */
export type FlatFileRunStatusColor = 'success' | 'error' | 'warning' | 'info' | 'muted';

/** Generic summary of a past flat-file import run displayed in Step 4 history. */
export interface FlatFileRecentRunSummary {
  RunID: string;
  CompanyIntegrationID?: string;
  IntegrationName: string;
  Status: string;
  StatusColor: FlatFileRunStatusColor;
  TotalRecords: number;
  RelativeTime: string;
  RunByUser: string;
  CanRetry?: boolean;
}

/** Returns true when a run status represents a failed, interrupted, or partial run eligible for retry. */
export function IsRetryableFlatFileRunStatus(status: string): boolean {
  const lower = status.trim().toLowerCase();
  if (!lower || lower.includes('success') || lower.includes('complete')) {
    return false;
  }
  return lower.includes('fail') || lower.includes('error') || lower.includes('progress') || lower.includes('partial') || lower.includes('warn');
}

/** Live wizard state snapshot emitted by `<mj-flat-file-import-wizard>` for host/agent integration. */
export interface FlatFileWizardStateSnapshot {
  IsLoading: boolean;
  CurrentStep: FlatFileWizardStep;
  SelectedIntegrationID: string | null;
  SelectedIntegrationName: string | null;
  UploadedFileNames: string[];
  TargetEntityNames: string[];
  MatchedSavedLayoutName: string | null;
  PlannedRecordCount: number;
  ValidationErrorCount: number;
  ValidationWarningCount: number;
  RecentRunCount: number;
}

/** Editable row in Step 2 binding one source sheet column to a destination entity field. */
export interface FlatFileEditableColumnMapping {
  SourceColumn: string;
  InferredType: string;
  SampleValue: string;
  DestinationField: string;
  IsExternalKey: boolean;
  /** Editable column mapping preserving optional transform pipeline JSON across saved-layout round-trips. */
  TransformPipelineJson?: string | null;
  /** Optional default value preserved across saved-layout round-trips. */
  DefaultValue?: string | null;
  Confidence?: number;
  Rationale?: string;
  BadgeKind: FlatFileMappingBadgeKind;
}

/** Editable cross-entity parent foreign-key reference binding on an entity slice. */
export interface FlatFileEditableReferenceMapping {
  DestinationField: string;
  ParentEntityName: string;
  SourceParentKeyColumn: string;
  IsRequired: boolean;
}

/** Editable entity extraction slice in Step 2 of the flat-file import wizard. */
export interface FlatFileEditableSlice {
  SliceID: string;
  SourceFileName: string;
  SourceSheetName: string;
  TargetEntityName: string;
  TargetEntityID?: string;
  ColumnMappings: FlatFileEditableColumnMapping[];
  ReferenceMappings: FlatFileEditableReferenceMapping[];
  ExpansionEnabled: boolean;
  QuantityColumn: string;
  SplitAmountColumns: string[];
  SequenceFieldName: string;
  /** Optional row expansion cap preserved across saved-layout round-trips. */
  MaxExpansionPerRow?: number;
  /** Optional expanded external-ID suffix format preserved across saved-layout round-trips. */
  ExternalIdSuffixFormat?: string;
  DeduplicateWithinFile?: boolean;
}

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

/** Injectable preview callback allowing server-side AI mapping suggestions or test doubles. */
export type FlatFilePreviewExecutor = (
  request: FlatFilePreviewActionRequest
) => Promise<FlatFilePreviewActionOutcome>;

/** Request payload sent to IntegrationDataService.RunFlatFileImport or an injected test executor. */
export interface FlatFileRunActionRequest {
  CompanyIntegrationID: string;
  Files: FlatFileActionFilePayload[];
  MappingSpec: FlatFileMappingSpec;
  DryRunOnly?: boolean;
  RetryOfRunID?: string;
  SaveLayoutForReuse?: boolean;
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

/** Aggregate execution outcome displayed in Step 4 of the flat-file import wizard. */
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

/** Injectable executor signature allowing deterministic unit testing without live GraphQL calls. */
export type FlatFileImportExecutor = (
  request: FlatFileRunActionRequest
) => Promise<FlatFileImportExecutionOutcome>;

/** Persisted user preferences for the flat-file import wizard (stored via UserInfoEngine). */
export interface FlatFileWizardPreferences {
  LastCompanyIntegrationID?: string;
  SaveLayoutForReuse?: boolean;
  RejectOnValidationError?: boolean;
}

/** Detects flat-file format from a filename extension, defaulting to CSV. */
export function DetectFlatFileFormat(fileName: string): FlatFileFormat {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.tsv') || lower.endsWith('.tab')) return 'tsv';
  return 'csv';
}

/** Formats a byte count into a compact human-readable label. */
export function FormatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_KB) return `${bytes} B`;
  const kb = bytes / BYTES_PER_KB;
  if (kb < BYTES_PER_KB) return `${kb.toFixed(1)} KB`;
  return `${(kb / BYTES_PER_KB).toFixed(1)} MB`;
}

/** Encodes raw binary bytes (such as XLSX uploads) to Base64 in browser and Node environments. */
export function EncodeUint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_ENCODE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_ENCODE_CHUNK_BYTES, bytes.length));
    for (let i = 0; i < chunk.length; i++) {
      binary += String.fromCharCode(chunk[i]);
    }
  }
  return btoa(binary);
}

/** Builds an injective, case-insensitive composite key identifying a parsed sheet within an uploaded file. */
export function BuildSheetKey(fileName: string, sheetName: string): string {
  return BuildFlatFileSheetKey(fileName, sheetName);
}

/** Extracts FlatFileEntityDescriptor records from a live MJ IMetadataProvider, sorted by name. */
export function ExtractEntityDescriptorsFromMetadata(
  provider: IMetadataProvider | null | undefined
): FlatFileEntityDescriptor[] {
  const entities = provider?.Entities ?? [];
  return entities
    .map(entity => BuildEntityDescriptorFromEntityInfo(entity))
    .sort((a, b) => a.Name.localeCompare(b.Name));
}

/** Maps suggestion provenance / match kind onto a compact UI badge kind. */
export function MapSuggestionBadgeKind(
  matchedBy: string | undefined,
  source: string | undefined,
  hasDestination: boolean
): FlatFileMappingBadgeKind {
  if (!hasDestination) return 'unmapped';
  if (matchedBy === 'saved-layout' || source === 'saved-layout') return 'saved-layout';
  if (matchedBy === 'ai' || source === 'ai') return 'ai';
  if (matchedBy === 'exact') return 'exact';
  if (source === 'manual') return 'manual';
  return 'smart';
}

/**
 * Browser-safe reader extracting saved flat-file layouts from `CompanyIntegration.Configuration`.
 * Never imports server-only packages and safely tolerates null, malformed, or unrelated JSON.
 */
export function ReadSavedLayoutsFromConfig(
  configJson: string | null | undefined
): FlatFileSavedLayout[] {
  const configObj = parseJsonRecord(configJson);
  if (!configObj) return [];
  const rawList = configObj[FLAT_FILE_SAVED_LAYOUTS_KEY];
  if (!Array.isArray(rawList)) return [];

  const layouts: FlatFileSavedLayout[] = [];
  for (const item of rawList) {
    const parsed = parseSavedLayout(item);
    if (parsed) {
      layouts.push(parsed);
    }
  }
  return layouts;
}

/** Hydrates editable UI slices from a matched saved layout, rebinding sheet names when filenames differ. */
export function BuildEditableSlicesFromSavedLayout(
  layout: FlatFileSavedLayout,
  sheets: readonly FlatFileParsedSheet[],
  entities: readonly FlatFileEntityDescriptor[]
): FlatFileEditableSlice[] {
  const sheetAssignments = ResolveSavedLayoutSheetAssignments(layout, sheets);
  return layout.MappingSpec.EntitySlices.map((savedSlice, index) => {
    const savedKey = BuildFlatFileSheetKey(savedSlice.SourceFileName, savedSlice.SourceSheetName);
    const sheet = sheetAssignments?.get(savedKey) ?? resolveSheetForSavedSlice(savedSlice, sheets);
    const entity = findEntityDescriptor(entities, savedSlice.TargetEntityName, savedSlice.TargetEntityID);
    const columnMappings = buildSavedColumnMappings(sheet, savedSlice);
    const refMappings = (savedSlice.ReferenceMappings ?? []).map(ref => ({ ...ref }));
    const expansion = savedSlice.RowExpansion;

    return {
      SliceID: savedSlice.SliceID || `slice-${index + 1}`,
      SourceFileName: sheet ? sheet.FileName : savedSlice.SourceFileName,
      SourceSheetName: sheet ? sheet.SheetName : savedSlice.SourceSheetName,
      TargetEntityName: savedSlice.TargetEntityName,
      TargetEntityID: entity?.ID ?? savedSlice.TargetEntityID,
      ColumnMappings: columnMappings,
      ReferenceMappings: refMappings,
      ExpansionEnabled: Boolean(expansion && expansion.QuantityColumn),
      QuantityColumn: expansion?.QuantityColumn ?? '',
      SplitAmountColumns: [...(expansion?.SplitAmountColumns ?? [])],
      SequenceFieldName: expansion?.SequenceFieldName ?? '',
      MaxExpansionPerRow: expansion?.MaxExpansionPerRow,
      ExternalIdSuffixFormat: expansion?.ExternalIdSuffixFormat,
      DeduplicateWithinFile: savedSlice.DeduplicateWithinFile,
    };
  });
}

/** Builds initial editable slices from heuristic column suggestions grouped by sheet and entity. */
export function BuildEditableSlicesFromSuggestions(
  sheets: readonly FlatFileParsedSheet[],
  suggestions: readonly FlatFileColumnSuggestion[],
  entities: readonly FlatFileEntityDescriptor[]
): FlatFileEditableSlice[] {
  const groupedBySheet = sheets.map(sheet => ({
    Sheet: sheet,
    Groups: groupSuggestionsByEntity(suggestions.filter(s => matchesSuggestionToSheet(s, sheet))),
  }));
  const primaryOwnerByEntity = computePrimaryEntityOwners(groupedBySheet);

  const slices: FlatFileEditableSlice[] = [];
  let counter = 1;

  for (const entry of groupedBySheet) {
    const keptGroups = filterCrossFileFkGroups(entry.Sheet, entry.Groups, primaryOwnerByEntity);
    if (keptGroups.length === 0) {
      const fallbackEntity = pickFallbackEntityForSheet(entry.Sheet, entities);
      slices.push(CreateEmptyEditableSlice(`slice-${counter++}`, entry.Sheet, fallbackEntity));
      continue;
    }

    for (const [entityName, entitySuggestions] of keptGroups) {
      const entity = findEntityDescriptor(entities, entityName);
      slices.push(buildSuggestedSlice(`slice-${counter++}`, entry.Sheet, entity, entityName, entitySuggestions));
    }
  }

  autoWireInScopeReferences(slices, entities);
  assignDefaultKeysForSlices(slices, sheets);
  return slices;
}

/** Creates an unmapped editable slice for a sheet and optional target entity. */
export function CreateEmptyEditableSlice(
  sliceID: string,
  sheet: FlatFileParsedSheet,
  entity: FlatFileEntityDescriptor | undefined
): FlatFileEditableSlice {
  const columnMappings: FlatFileEditableColumnMapping[] = sheet.Columns.map(col => ({
    SourceColumn: col.Name,
    InferredType: col.InferredType,
    SampleValue: col.SampleValues[0] ?? '',
    DestinationField: '',
    IsExternalKey: false,
    BadgeKind: 'unmapped',
  }));
  markDefaultExternalKey(columnMappings, sheet);

  return {
    SliceID: sliceID,
    SourceFileName: sheet.FileName,
    SourceSheetName: sheet.SheetName,
    TargetEntityName: entity?.Name ?? '',
    TargetEntityID: entity?.ID,
    ColumnMappings: columnMappings,
    ReferenceMappings: [],
    ExpansionEnabled: false,
    QuantityColumn: '',
    SplitAmountColumns: [],
    SequenceFieldName: '',
  };
}

/** Converts the editable wizard slices into a complete FlatFileMappingSpec ready for dry-run or execution. */
export function BuildMappingSpecFromEditableSlices(
  slices: readonly FlatFileEditableSlice[],
  sheets: readonly FlatFileParsedSheet[],
  layoutName: string,
  rejectOnValidationError: boolean,
  saveLayoutForReuse: boolean
): FlatFileMappingSpec {
  const primarySheet = sheets[0];
  const fingerprintHash = primarySheet
    ? primarySheet.Fingerprint.Hash || ComputeLayoutFingerprint(primarySheet.Headers, primarySheet.SheetName).Hash
    : '';

  const entitySlices: FlatFileEntitySliceSpec[] = slices
    .filter(slice => slice.TargetEntityName.trim().length > 0)
    .map(slice => convertEditableSliceToSpec(slice));

  return {
    Version: '1.0',
    LayoutFingerprintHash: fingerprintHash,
    Name: layoutName.trim() || (primarySheet ? `${primarySheet.SheetName} Import` : 'Flat File Import'),
    EntitySlices: entitySlices,
    RejectOnValidationError: rejectOnValidationError,
    SaveLayoutForReuse: saveLayoutForReuse,
  };
}

/** Converts uploaded sources into the FilesJSON payload accepted by Preview / Run Flat File Import. */
export function BuildActionFilesPayload(
  sources: readonly FlatFileUploadedSource[],
  options?: { SampleRowsOnly?: boolean }
): FlatFileActionFilePayload[] {
  const sampleOnly = Boolean(options?.SampleRowsOnly);
  return sources.map(src => {
    if (src.StoragePath) {
      return {
        FileName: src.FileName,
        Format: src.Format,
        StoragePath: src.StoragePath,
        StorageAccountID: src.StorageAccountID,
        StorageAccountName: src.StorageAccountName,
      };
    }
    if (
      sampleOnly &&
      src.Format !== 'xlsx' &&
      src.ContentText !== undefined &&
      src.ContentText.length > MAX_INLINE_PREVIEW_SAMPLE_CHARS &&
      src.Sheets.length === 1
    ) {
      const sheet = src.Sheets[0];
      return {
        FileName: src.FileName,
        ContentText: serializeSampleCsv(sheet, MAX_PREVIEW_SAMPLE_ROWS),
        Format: 'csv',
        SheetName: sheet.SheetName,
        HasHeaderRow: true,
      };
    }
    return {
      FileName: src.FileName,
      ContentText: src.ContentText,
      ContentBase64: src.ContentBase64,
      Format: src.Format,
    };
  });
}

function serializeSampleCsv(sheet: FlatFileParsedSheet, maxRows: number): string {
  const lines: string[] = [sheet.Headers.map(escapeCsvCell).join(',')];
  const limit = Math.min(sheet.Rows.length, maxRows);
  for (let i = 0; i < limit; i++) {
    const row = sheet.Rows[i];
    lines.push(
      sheet.Headers.map(h => {
        const v = row[h];
        return escapeCsvCell(v === null || v === undefined ? '' : String(v));
      }).join(',')
    );
  }
  return lines.join('\n');
}

function escapeCsvCell(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Parses the output payload returned by Preview Flat File Import into typed mapping suggestions. */
export function ParseFlatFilePreviewActionResult(
  success: boolean,
  message: string | undefined,
  rawResultData: unknown
): FlatFilePreviewActionOutcome {
  const outputParams = extractOutputParamMap(rawResultData);
  const rawSuggestionsJson = outputParams.get('suggestionsjson');
  const parsed = typeof rawSuggestionsJson === 'string' ? parseJsonRecord(rawSuggestionsJson) : null;
  const matchedSavedLayout = parsed ? parseSavedLayout(parsed['MatchedSavedLayout']) : null;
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
      suggestions.push({
        SourceFileName: readStringValue(item['SourceFileName']),
        SourceSheetName: readStringValue(item['SourceSheetName']),
        SourceColumn: sourceCol,
        SuggestedEntityName: targetEntity,
        SuggestedFieldName: targetField,
        Confidence: readNumberValue(item['Confidence'], 0.75),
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

/** Parses the output payload returned by GraphQLActionClient.RunAction into a typed import outcome. */
export function ParseFlatFileActionResult(
  success: boolean,
  message: string | undefined,
  rawResultData: unknown
): FlatFileImportExecutionOutcome {
  const outputParams = extractOutputParamMap(rawResultData);
  const rawImportJson = outputParams.get('importresultjson');
  const parsedOutcome = typeof rawImportJson === 'string'
    ? parseExecutionOutcomeObject(parseJsonRecord(rawImportJson), success, message)
    : null;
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

// ─── Internal Helpers ────────────────────────────────────────────────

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

function parseSavedLayout(raw: unknown): FlatFileSavedLayout | null {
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
  return {
    LayoutID: layoutID,
    Name: name,
    CompanyIntegrationID: readStringValue(raw['CompanyIntegrationID']) || undefined,
    FingerprintHash: fingerprintHash,
    NormalizedHeaders: normalizedHeaders,
    MappingSpec: mappingSpec,
    UpdatedAt: readStringValue(raw['UpdatedAt']) || new Date().toISOString(),
    UsageCount: readNumberValue(raw['UsageCount'], 1),
  };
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
    SourceSheetName: readStringValue(raw['SourceSheetName']),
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
    if (!sourceColumn || !destField) continue;
    entries.push({
      SourceColumn: sourceColumn,
      DestinationField: destField,
      TransformPipelineJson:
        typeof item['TransformPipelineJson'] === 'string' ? item['TransformPipelineJson'] : null,
      IsKeyField: typeof item['IsKeyField'] === 'boolean' ? item['IsKeyField'] : undefined,
      DefaultValue: typeof item['DefaultValue'] === 'string' ? item['DefaultValue'] : null,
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
    ExternalIdSuffixFormat: readStringValue(raw['ExternalIdSuffixFormat']) || undefined,
  };
}

function resolveSheetForSavedSlice(
  slice: FlatFileEntitySliceSpec,
  sheets: readonly FlatFileParsedSheet[]
): FlatFileParsedSheet | undefined {
  const exact = sheets.find(
    s =>
      s.FileName.toLowerCase() === slice.SourceFileName.toLowerCase() &&
      s.SheetName.toLowerCase() === slice.SourceSheetName.toLowerCase()
  );
  if (exact) return exact;

  // Allow filename rebinding for single-file uploads (e.g. jan_customers.csv -> feb_customers.csv)
  // when column headers actually cover every mapped column in the saved slice.
  if (sheets.length === 1 && slice.FieldMappings.length > 0) {
    const uploadedNorm = new Set(sheets[0].Columns.map(c => c.NormalizedName));
    const coversAll = slice.FieldMappings.every(fm => uploadedNorm.has(NormalizeColumnName(fm.SourceColumn)));
    if (coversAll) return sheets[0];
  }

  const bySheetName = sheets.filter(
    s => s.SheetName.toLowerCase() === slice.SourceSheetName.toLowerCase()
  );
  if (bySheetName.length === 1 && !slice.SourceFileName) {
    return bySheetName[0];
  }

  return undefined;
}

function buildSavedColumnMappings(
  sheet: FlatFileParsedSheet | undefined,
  savedSlice: FlatFileEntitySliceSpec
): FlatFileEditableColumnMapping[] {
  const savedByNorm = new Map<string, FlatFileFieldMappingEntry>();
  for (const fm of savedSlice.FieldMappings) {
    savedByNorm.set(NormalizeColumnName(fm.SourceColumn), fm);
  }
  const keyColsNorm = new Set(savedSlice.ExternalKeyColumns.map(c => NormalizeColumnName(c)));
  const columns = sheet?.Columns ?? [];

  if (columns.length === 0) {
    return savedSlice.FieldMappings.map(fm => ({
      SourceColumn: fm.SourceColumn,
      InferredType: 'string',
      SampleValue: '',
      DestinationField: fm.DestinationField,
      IsExternalKey: keyColsNorm.has(NormalizeColumnName(fm.SourceColumn)),
      TransformPipelineJson: fm.TransformPipelineJson ?? null,
      DefaultValue: fm.DefaultValue ?? null,
      Confidence: 1,
      Rationale: 'Loaded from saved layout',
      BadgeKind: 'saved-layout',
    }));
  }

  return columns.map(col => {
    const matched = savedByNorm.get(col.NormalizedName);
    return {
      SourceColumn: col.Name,
      InferredType: col.InferredType,
      SampleValue: col.SampleValues[0] ?? '',
      DestinationField: matched?.DestinationField ?? '',
      IsExternalKey: keyColsNorm.has(col.NormalizedName),
      TransformPipelineJson: matched?.TransformPipelineJson ?? null,
      DefaultValue: matched?.DefaultValue ?? null,
      Confidence: matched ? 1 : undefined,
      Rationale: matched ? (matched.Rationale ?? 'Loaded from saved layout') : undefined,
      BadgeKind: matched ? 'saved-layout' : 'unmapped',
    };
  });
}

function matchesSuggestionToSheet(
  suggestion: FlatFileColumnSuggestion,
  sheet: FlatFileParsedSheet
): boolean {
  if (
    suggestion.SourceFileName &&
    suggestion.SourceFileName.toLowerCase() !== sheet.FileName.toLowerCase()
  ) {
    return false;
  }
  if (
    suggestion.SourceSheetName &&
    suggestion.SourceSheetName.toLowerCase() !== sheet.SheetName.toLowerCase()
  ) {
    return false;
  }
  return sheet.Headers.includes(suggestion.SourceColumn);
}

function groupSuggestionsByEntity(
  suggestions: readonly FlatFileColumnSuggestion[]
): Map<string, FlatFileColumnSuggestion[]> {
  const grouped = new Map<string, FlatFileColumnSuggestion[]>();
  for (const suggestion of suggestions) {
    const list = grouped.get(suggestion.SuggestedEntityName) ?? [];
    list.push(suggestion);
    grouped.set(suggestion.SuggestedEntityName, list);
  }
  return grouped;
}

function buildSuggestedSlice(
  sliceID: string,
  sheet: FlatFileParsedSheet,
  entity: FlatFileEntityDescriptor | undefined,
  entityName: string,
  suggestions: readonly FlatFileColumnSuggestion[]
): FlatFileEditableSlice {
  const suggestionByCol = new Map<string, FlatFileColumnSuggestion>();
  for (const s of suggestions) {
    const existing = suggestionByCol.get(s.SourceColumn);
    if (!existing || s.Confidence > existing.Confidence) {
      suggestionByCol.set(s.SourceColumn, s);
    }
  }

  const fkFieldNames = new Set(
    (entity?.Fields ?? [])
      .filter(f => Boolean(f.RelatedEntityName))
      .map(f => f.Name.toLowerCase())
  );

  const columnMappings: FlatFileEditableColumnMapping[] = sheet.Columns.map(col => {
    const hit = suggestionByCol.get(col.Name);
    const destField = hit && !fkFieldNames.has(hit.SuggestedFieldName.toLowerCase())
      ? hit.SuggestedFieldName
      : '';
    return {
      SourceColumn: col.Name,
      InferredType: col.InferredType,
      SampleValue: col.SampleValues[0] ?? '',
      DestinationField: destField,
      IsExternalKey: false,
      Confidence: destField ? hit?.Confidence : undefined,
      Rationale: destField ? hit?.Rationale : undefined,
      BadgeKind: MapSuggestionBadgeKind(hit?.MatchedBy, undefined, destField.length > 0),
    };
  });

  return {
    SliceID: sliceID,
    SourceFileName: sheet.FileName,
    SourceSheetName: sheet.SheetName,
    TargetEntityName: entity?.Name ?? entityName,
    TargetEntityID: entity?.ID,
    ColumnMappings: columnMappings,
    ReferenceMappings: [],
    ExpansionEnabled: false,
    QuantityColumn: '',
    SplitAmountColumns: [],
    SequenceFieldName: '',
  };
}

function computePrimaryEntityOwners(
  groupedBySheet: ReadonlyArray<{ Sheet: FlatFileParsedSheet; Groups: Map<string, FlatFileColumnSuggestion[]> }>
): Map<string, { SheetKey: string; Count: number }> {
  const owners = new Map<string, { SheetKey: string; Count: number }>();
  for (const entry of groupedBySheet) {
    const sheetKey = BuildSheetKey(entry.Sheet.FileName, entry.Sheet.SheetName);
    for (const [entityName, list] of entry.Groups.entries()) {
      const lower = entityName.toLowerCase();
      const prev = owners.get(lower);
      if (!prev || list.length > prev.Count) {
        owners.set(lower, { SheetKey: sheetKey, Count: list.length });
      }
    }
  }
  return owners;
}

function filterCrossFileFkGroups(
  sheet: FlatFileParsedSheet,
  groups: Map<string, FlatFileColumnSuggestion[]>,
  primaryOwners: ReadonlyMap<string, { SheetKey: string; Count: number }>
): Array<[string, FlatFileColumnSuggestion[]]> {
  const sheetKey = BuildSheetKey(sheet.FileName, sheet.SheetName);
  const all = Array.from(groups.entries());
  if (all.length <= 1) return all;

  const filtered = all.filter(([entityName, list]) => {
    const owner = primaryOwners.get(entityName.toLowerCase());
    if (!owner || owner.SheetKey === sheetKey) return true;
    // A lone matched column on a child sheet whose entity is owned by another sheet is an FK reference key
    return list.length > 1;
  });
  return filtered.length > 0 ? filtered : all;
}

function assignDefaultKeysForSlices(
  slices: FlatFileEditableSlice[],
  sheets: readonly FlatFileParsedSheet[]
): void {
  const sheetByKey = new Map(sheets.map(s => [BuildSheetKey(s.FileName, s.SheetName), s]));
  for (const slice of slices) {
    const hasKey = slice.ColumnMappings.some(cm => cm.IsExternalKey);
    if (hasKey) continue;
    const sheet = sheetByKey.get(BuildSheetKey(slice.SourceFileName, slice.SourceSheetName));
    if (!sheet) continue;
    const refCols = new Set(slice.ReferenceMappings.map(r => r.SourceParentKeyColumn));
    markDefaultExternalKey(slice.ColumnMappings, sheet, refCols);
  }
}

function autoWireInScopeReferences(
  slices: FlatFileEditableSlice[],
  entities: readonly FlatFileEntityDescriptor[]
): void {
  const inScopeNames = new Set(slices.map(s => s.TargetEntityName.toLowerCase()).filter(Boolean));
  for (const slice of slices) {
    const entity = findEntityDescriptor(entities, slice.TargetEntityName, slice.TargetEntityID);
    if (!entity) continue;
    for (const field of entity.Fields) {
      if (!field.RelatedEntityName) continue;
      if (!inScopeNames.has(field.RelatedEntityName.toLowerCase())) continue;
      if (field.RelatedEntityName.toLowerCase() === entity.Name.toLowerCase()) continue;

      const matchingCol = findSourceColumnForForeignKey(slice, field);
      if (!matchingCol) continue;

      slice.ReferenceMappings.push({
        DestinationField: field.Name,
        ParentEntityName: field.RelatedEntityName,
        SourceParentKeyColumn: matchingCol.SourceColumn,
        IsRequired: !field.AllowsNull,
      });
      if (matchingCol.DestinationField.toLowerCase() === field.Name.toLowerCase()) {
        matchingCol.DestinationField = '';
        matchingCol.BadgeKind = 'unmapped';
      }
    }
  }
}

function findSourceColumnForForeignKey(
  slice: FlatFileEditableSlice,
  fkField: FlatFileEntityFieldDescriptor
): FlatFileEditableColumnMapping | undefined {
  const fieldNorm = NormalizeColumnName(fkField.Name);
  const parentNorm = NormalizeColumnName(fkField.RelatedEntityName ?? '');
  const singularParent = parentNorm.endsWith('s') ? parentNorm.slice(0, -1) : parentNorm;

  return slice.ColumnMappings.find(col => {
    const colNorm = NormalizeColumnName(col.SourceColumn);
    return (
      colNorm === fieldNorm ||
      (singularParent.length > 0 &&
        (colNorm === `${singularParent}_id` ||
          colNorm === `${singularParent}_code` ||
          colNorm === `${singularParent}_key` ||
          colNorm === `${singularParent}_number` ||
          colNorm === `${singularParent}_external_id`))
    );
  });
}

function markDefaultExternalKey(
  columnMappings: FlatFileEditableColumnMapping[],
  sheet: FlatFileParsedSheet,
  excludedCols: ReadonlySet<string> = new Set()
): void {
  const candidates = columnMappings.filter(col => !excludedCols.has(col.SourceColumn));
  const pool = candidates.length > 0 ? candidates : columnMappings;
  const preferred = pool.find(col => {
    const norm = NormalizeColumnName(col.SourceColumn);
    return (
      norm === 'external_id' ||
      norm === 'id' ||
      norm.endsWith('_id') ||
      norm.endsWith('_code') ||
      norm.endsWith('_key') ||
      norm.endsWith('_number') ||
      norm === 'sku' ||
      norm === 'email'
    );
  });
  if (preferred) {
    preferred.IsExternalKey = true;
    return;
  }
  const uniqueCol = sheet.Columns.find(
    c => !excludedCols.has(c.Name) && c.NullCount === 0 && c.DistinctCount === sheet.RowCount && sheet.RowCount > 0
  );
  if (uniqueCol) {
    const match = pool.find(cm => cm.SourceColumn === uniqueCol.Name);
    if (match) match.IsExternalKey = true;
  }
}

function pickFallbackEntityForSheet(
  sheet: FlatFileParsedSheet,
  entities: readonly FlatFileEntityDescriptor[]
): FlatFileEntityDescriptor | undefined {
  const normSheet = NormalizeColumnName(sheet.SheetName);
  return entities.find(e => NormalizeColumnName(e.Name) === normSheet);
}

function findEntityDescriptor(
  entities: readonly FlatFileEntityDescriptor[],
  entityName: string,
  entityID?: string
): FlatFileEntityDescriptor | undefined {
  if (entityID) {
    const byId = entities.find(e => UUIDsEqual(e.ID, entityID));
    if (byId) return byId;
  }
  const lower = entityName.trim().toLowerCase();
  return entities.find(e => e.Name.toLowerCase() === lower);
}

/**
 * Merges server AI column mapping suggestions into existing editable slices while preserving
 * user-configured manual column mappings, external key selections, parent references, and
 * grouped-row expansion rules.
 */
export function MergeAiSuggestionsIntoSlices(
  existingSlices: readonly FlatFileEditableSlice[],
  sheets: readonly FlatFileParsedSheet[],
  suggestions: readonly FlatFileColumnSuggestion[],
  entities: readonly FlatFileEntityDescriptor[]
): FlatFileEditableSlice[] {
  const aiSlices = BuildEditableSlicesFromSuggestions(sheets, suggestions, entities);
  if (existingSlices.length === 0) {
    return aiSlices;
  }

  const hasUserCustomization = existingSlices.some(
    s =>
      s.ReferenceMappings.length > 0 ||
      s.ExpansionEnabled ||
      s.ColumnMappings.some(cm => cm.BadgeKind === 'manual' || cm.BadgeKind === 'saved-layout')
  );
  if (!hasUserCustomization) {
    return aiSlices;
  }

  const aiBySheetAndEntity = new Map<string, FlatFileColumnSuggestion[]>();
  for (const s of suggestions) {
    const key = `${BuildFlatFileSheetKey(s.SourceFileName ?? '', s.SourceSheetName ?? '')}::${s.SuggestedEntityName.toLowerCase()}`;
    const list = aiBySheetAndEntity.get(key) ?? [];
    list.push(s);
    aiBySheetAndEntity.set(key, list);
  }

  const existingKeys = new Set<string>();
  const usedSliceIds = new Set(existingSlices.map(s => s.SliceID));
  const merged = existingSlices.map(slice => {
    const entityKey = `${BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName)}::${slice.TargetEntityName.toLowerCase()}`;
    existingKeys.add(entityKey);
    const matching = aiBySheetAndEntity.get(entityKey) ?? [];
    if (matching.length === 0) {
      return slice;
    }
    const byCol = new Map(matching.map(s => [s.SourceColumn.toLowerCase(), s]));
    const updatedCols = slice.ColumnMappings.map(col => {
      if (col.BadgeKind === 'manual' || col.BadgeKind === 'saved-layout') {
        return col;
      }
      const hit = byCol.get(col.SourceColumn.toLowerCase());
      if (!hit) {
        return col;
      }
      return {
        ...col,
        DestinationField: hit.SuggestedFieldName,
        Confidence: hit.Confidence,
        Rationale: hit.Rationale,
        BadgeKind: MapSuggestionBadgeKind(hit.MatchedBy, undefined, true),
      };
    });
    return { ...slice, ColumnMappings: updatedCols };
  });

  let addedSeq = existingSlices.length + 1;
  for (const aiSlice of aiSlices) {
    const aiKey = `${BuildFlatFileSheetKey(aiSlice.SourceFileName, aiSlice.SourceSheetName)}::${aiSlice.TargetEntityName.toLowerCase()}`;
    if (existingKeys.has(aiKey)) {
      continue;
    }
    existingKeys.add(aiKey);
    let nextId = aiSlice.SliceID;
    while (usedSliceIds.has(nextId)) {
      nextId = `slice-ai-${addedSeq++}`;
    }
    usedSliceIds.add(nextId);
    merged.push({ ...aiSlice, SliceID: nextId });
  }
  return merged;
}

function convertEditableSliceToSpec(slice: FlatFileEditableSlice): FlatFileEntitySliceSpec {
  const fieldMappings: FlatFileFieldMappingEntry[] = slice.ColumnMappings
    .filter(cm => cm.DestinationField.trim().length > 0)
    .map(cm => ({
      SourceColumn: cm.SourceColumn,
      DestinationField: cm.DestinationField,
      TransformPipelineJson: cm.TransformPipelineJson ?? null,
      DefaultValue: cm.DefaultValue ?? null,
      IsKeyField: cm.IsExternalKey,
      Confidence: cm.Confidence,
      Rationale: cm.Rationale,
      Source:
        cm.BadgeKind === 'saved-layout'
          ? 'saved-layout'
          : cm.BadgeKind === 'ai'
            ? 'ai'
            : cm.BadgeKind === 'manual'
              ? 'manual'
              : 'heuristic',
    }));

  const externalKeyColumns = slice.ColumnMappings
    .filter(cm => cm.IsExternalKey)
    .map(cm => cm.SourceColumn);

  const referenceMappings: FlatFileReferenceMappingSpec[] = slice.ReferenceMappings
    .filter(
      ref =>
        ref.DestinationField.trim().length > 0 &&
        ref.ParentEntityName.trim().length > 0 &&
        ref.SourceParentKeyColumn.trim().length > 0
    )
    .map(ref => ({ ...ref }));

  const rowExpansion: FlatFileRowExpansionRule | undefined =
    slice.ExpansionEnabled && slice.QuantityColumn.trim().length > 0
      ? {
          QuantityColumn: slice.QuantityColumn,
          SplitAmountColumns: slice.SplitAmountColumns.length > 0 ? [...slice.SplitAmountColumns] : undefined,
          SequenceFieldName: slice.SequenceFieldName.trim() || undefined,
          MaxExpansionPerRow: slice.MaxExpansionPerRow,
          ExternalIdSuffixFormat: slice.ExternalIdSuffixFormat,
        }
      : undefined;

  return {
    SliceID: slice.SliceID,
    SourceFileName: slice.SourceFileName,
    SourceSheetName: slice.SourceSheetName,
    TargetEntityName: slice.TargetEntityName,
    TargetEntityID: slice.TargetEntityID,
    ExternalKeyColumns: externalKeyColumns,
    FieldMappings: fieldMappings,
    ReferenceMappings: referenceMappings.length > 0 ? referenceMappings : undefined,
    RowExpansion: rowExpansion,
    DeduplicateWithinFile: slice.DeduplicateWithinFile,
  };
}

function extractOutputParamMap(rawResultData: unknown): Map<string, unknown> {
  const map = new Map<string, unknown>();
  const entries = resolveOutputParamArray(rawResultData);
  for (const item of entries) {
    if (!isPlainObject(item)) continue;
    const name = readStringValue(item['Name']);
    if (name) {
      map.set(name.toLowerCase(), item['Value']);
    }
  }
  return map;
}

function resolveOutputParamArray(rawResultData: unknown): unknown[] {
  if (Array.isArray(rawResultData)) return rawResultData;
  if (isPlainObject(rawResultData) && Array.isArray(rawResultData['Params'])) {
    return rawResultData['Params'];
  }
  return [];
}

function parseExecutionOutcomeObject(
  obj: Record<string, unknown> | null,
  fallbackSuccess: boolean,
  fallbackMessage: string | undefined
): FlatFileImportExecutionOutcome | null {
  if (!obj) return null;
  const entityResults = parseEntityOutcomes(obj['EntityResults']);
  const errors = parseImportErrors(obj['Errors']);
  const success = readBooleanValue(obj['Success'], fallbackSuccess);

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

function readNumberValue(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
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
