import type { IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  BuildEntityDescriptorFromEntityInfo,
  BuildFlatFileSheetKey,
  ComputeLayoutFingerprint,
  DetectFlatFileFormat as EngineDetectFlatFileFormat,
  NormalizeColumnName,
  ParseFlatFileSavedLayout,
  ResolveSavedLayoutSheetAssignments,
  type FlatFileActionFilePayload,
  type FlatFileColumnSuggestion,
  type FlatFileEntityDescriptor,
  type FlatFileEntityFieldDescriptor,
  type FlatFileEntitySliceSpec,
  type FlatFileFieldMappingEntry,
  type FlatFileFormat,
  type FlatFileImportExecutionOutcome,
  type FlatFileMappingSpec,
  type FlatFileParsedSheet,
  type FlatFilePreviewActionOutcome,
  type FlatFilePreviewActionRequest,
  type FlatFileReferenceMappingSpec,
  type FlatFileRowExpansionRule,
  type FlatFileRunActionRequest,
  type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';

/** Configuration JSON key on MJCompanyIntegrationEntity storing reusable flat-file layouts. */
export const FLAT_FILE_SAVED_LAYOUTS_KEY = 'flatFileLayouts';

/** Canonical `MJ: Integrations` ID for the built-in Flat File Import connector. */
export const FLAT_FILE_INTEGRATION_ID = 'FE2F3E69-96D2-4D83-893D-7DE42AFDFED5';

/** Canonical `MJ: Integrations.ClassName` for the built-in Flat File Import connector. */
export const FLAT_FILE_CONNECTOR_CLASS_NAME = 'FlatFileIntegrationConnector';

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
  /** Underlying `MJ: Integrations.ID` when available (used for strict flat-file connection matching). */
  IntegrationID?: string | null;
  /** Underlying `MJ: Integrations.ClassName` when available (e.g. 'FlatFileIntegrationConnector'). */
  IntegrationClassName?: string | null;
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

/**
 * Returns true when a run status represents a terminal failed, cancelled, or partial-error run
 * eligible for idempotent retry. Active/in-progress/queued/successful runs are NEVER retryable.
 */
export function IsRetryableFlatFileRunStatus(status: string): boolean {
  const lower = status.trim().toLowerCase();
  if (!lower) {
    return false;
  }
  if (lower.includes('progress') || lower === 'queued' || lower === 'pending') {
    return false;
  }
  // Check error/failure/partial/warning/cancel markers BEFORE success/complete
  // so statuses like "Completed with Errors" remain retryable.
  if (
    lower.includes('fail') ||
    lower.includes('error') ||
    lower.includes('partial') ||
    lower.includes('warn') ||
    lower.includes('cancel')
  ) {
    return true;
  }
  return false;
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
  /** True when the user explicitly cleared/unmapped this column so AI suggestions do not re-map it. */
  ManuallyCleared?: boolean;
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
  /**
   * Preserved saved-layout field mappings that do not map 1:1 to a unique uploaded sheet column
   * (synthetic `SourceColumn: ''` default/transform constants and fan-out mappings where one source
   * column populates multiple destination fields) so round-tripping through Step 2 never drops them.
   */
  AdditionalFieldMappings?: FlatFileFieldMappingEntry[];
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

/** Injectable preview callback allowing server-side AI mapping suggestions or test doubles. */
export type FlatFilePreviewExecutor = (
  request: FlatFilePreviewActionRequest
) => Promise<FlatFilePreviewActionOutcome>;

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

/** Detects flat-file format from a filename extension, delegating to `@memberjunction/integration-engine-base`. */
export function DetectFlatFileFormat(fileName: string): FlatFileFormat {
  return EngineDetectFlatFileFormat(fileName);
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
    const parsed = ParseFlatFileSavedLayout(item);
    if (parsed) {
      layouts.push(parsed);
    }
  }
  return layouts;
}

/** Sanitizes a SliceID into a DOM-safe identifier fragment (alphanumeric, '-', '_') in linear O(n) time without backtracking regexes. */
export function SanitizeSliceDomId(rawId: string, fallback = 'slice'): string {
  const trimmed = rawId.trim();
  let out = '';
  let prevWasDash = false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const isAlphaNumOrUnderscore =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95;
    if (isAlphaNumOrUnderscore) {
      out += trimmed[i];
      prevWasDash = false;
    } else if (out.length > 0 && !prevWasDash) {
      out += '-';
      prevWasDash = true;
    }
  }
  let end = out.length;
  while (end > 0 && out.charCodeAt(end - 1) === 45) {
    end--;
  }
  const cleaned = end < out.length ? out.slice(0, end) : out;
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Classifies whether a Company Integration option represents a flat-file import connection.
 * Evaluates explicit `IntegrationID` and `IntegrationClassName` on the row itself first so a sibling
 * connector with a driver class never hides a built-in `'Flat File Import'` row, while a non-flat-file
 * driver class can never spoof flat-file classification by type label alone.
 */
export function IsFlatFileIntegrationOption(
  summary: FlatFileIntegrationOption,
  allSummaries: readonly FlatFileIntegrationOption[]
): boolean {
  const trimmedId = (summary.IntegrationID ?? '').trim();
  const trimmedClass = (summary.IntegrationClassName ?? '').trim();
  if (trimmedId.length > 0 && UUIDsEqual(trimmedId, FLAT_FILE_INTEGRATION_ID)) {
    return true;
  }
  if (trimmedClass.length > 0 && trimmedClass.toLowerCase() === FLAT_FILE_CONNECTOR_CLASS_NAME.toLowerCase()) {
    return true;
  }
  if (trimmedClass.length > 0) {
    return false;
  }
  const typeLower = (summary.IntegrationTypeName ?? '').trim().toLowerCase();
  if (typeLower === 'flat file import') {
    return true;
  }
  if (trimmedId.length > 0 || typeLower.length > 0) {
    return false;
  }
  const hasAnyMetadata = allSummaries.some(
    s =>
      Boolean((s.IntegrationID ?? '').trim()) ||
      Boolean((s.IntegrationClassName ?? '').trim()) ||
      Boolean((s.IntegrationTypeName ?? '').trim())
  );
  return !hasAnyMetadata;
}

/** Hydrates editable UI slices from a matched saved layout, rebinding sheet names and header casing. */
export function BuildEditableSlicesFromSavedLayout(
  layout: FlatFileSavedLayout,
  sheets: readonly FlatFileParsedSheet[],
  entities: readonly FlatFileEntityDescriptor[]
): FlatFileEditableSlice[] {
  const sheetAssignments = ResolveSavedLayoutSheetAssignments(layout, sheets);
  const slices: FlatFileEditableSlice[] = [];
  const usedSliceIdsLower = new Set<string>();
  for (let index = 0; index < layout.MappingSpec.EntitySlices.length; index++) {
    const savedSlice = layout.MappingSpec.EntitySlices[index];
    const entity = findEntityDescriptor(entities, savedSlice.TargetEntityName, savedSlice.TargetEntityID);
    // Respect entity allowlists (e.g. TargetEntityNames) when metadata descriptors are provided.
    if (entities.length > 0 && !entity) {
      continue;
    }
    const savedKey = BuildFlatFileSheetKey(savedSlice.SourceFileName, savedSlice.SourceSheetName);
    const sheet = sheetAssignments?.get(savedKey) ?? resolveSheetForSavedSlice(savedSlice, sheets);
    const colExactSet = new Set<string>();
    const colByLower = new Map<string, string>();
    const colByNorm = new Map<string, string>();
    if (sheet) {
      for (const col of sheet.Columns) {
        colExactSet.add(col.Name);
        const colLower = col.Name.toLowerCase();
        if (!colByLower.has(colLower)) {
          colByLower.set(colLower, col.Name);
        }
        if (col.NormalizedName.length > 0 && !colByNorm.has(col.NormalizedName)) {
          colByNorm.set(col.NormalizedName, col.Name);
        }
      }
    }
    const rebindCol = (colName: string): string => {
      if (colExactSet.has(colName)) return colName;
      const byLower = colByLower.get(colName.toLowerCase());
      if (byLower !== undefined) return byLower;
      const norm = NormalizeColumnName(colName);
      return norm.length > 0 ? (colByNorm.get(norm) ?? colName) : colName;
    };

    const { ColumnMappings: columnMappings, AdditionalFieldMappings: additionalFieldMappings } =
      buildSavedColumnMappings(sheet, savedSlice, entity);
    const refMappings = (savedSlice.ReferenceMappings ?? []).map(ref => ({
      ...ref,
      SourceParentKeyColumn: rebindCol(ref.SourceParentKeyColumn),
    }));
    const expansion = savedSlice.RowExpansion;

    // Preserve persisted SliceID verbatim (never mutating e.g. 'Bill To' -> 'Bill-To') so
    // SyncFlatFileLayoutToEntityMaps keeps matching FlatFileSliceID on re-save; deduplicate case-insensitively.
    const trimmedSavedId = (savedSlice.SliceID || '').trim();
    const baseId = trimmedSavedId.length > 0 ? trimmedSavedId : `slice-${index + 1}`;
    let uniqueSliceId = baseId;
    let suffix = 2;
    while (usedSliceIdsLower.has(uniqueSliceId.toLowerCase())) {
      uniqueSliceId = `${baseId}-${suffix++}`;
    }
    usedSliceIdsLower.add(uniqueSliceId.toLowerCase());

    slices.push({
      SliceID: uniqueSliceId,
      SourceFileName: sheet ? sheet.FileName : savedSlice.SourceFileName,
      SourceSheetName: sheet ? sheet.SheetName : savedSlice.SourceSheetName,
      TargetEntityName: entity?.Name ?? savedSlice.TargetEntityName,
      TargetEntityID: entity?.ID ?? savedSlice.TargetEntityID,
      ColumnMappings: columnMappings,
      AdditionalFieldMappings: additionalFieldMappings.length > 0 ? additionalFieldMappings : undefined,
      ReferenceMappings: refMappings,
      ExpansionEnabled: Boolean(expansion && expansion.QuantityColumn),
      QuantityColumn: expansion?.QuantityColumn ? rebindCol(expansion.QuantityColumn) : '',
      SplitAmountColumns: (expansion?.SplitAmountColumns ?? []).map(rebindCol),
      SequenceFieldName: expansion?.SequenceFieldName ?? '',
      MaxExpansionPerRow: expansion?.MaxExpansionPerRow,
      ExternalIdSuffixFormat: expansion?.ExternalIdSuffixFormat,
      DeduplicateWithinFile: savedSlice.DeduplicateWithinFile,
    });
  }
  return slices;
}

/** Builds initial editable slices from heuristic column suggestions grouped by sheet and entity. */
export function BuildEditableSlicesFromSuggestions(
  sheets: readonly FlatFileParsedSheet[],
  suggestions: readonly FlatFileColumnSuggestion[],
  entities: readonly FlatFileEntityDescriptor[],
  existingParentEntityNames?: ReadonlySet<string>
): FlatFileEditableSlice[] {
  const groupedBySheet = sheets.map(sheet => ({
    Sheet: sheet,
    Groups: groupSuggestionsByEntity(suggestions.filter(s => matchesSuggestionToSheet(s, sheet))),
  }));
  const primaryOwnerByEntity = computePrimaryEntityOwners(groupedBySheet, existingParentEntityNames);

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

  autoWireInScopeReferences(slices, entities, existingParentEntityNames);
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
  const entitySlices: FlatFileEntitySliceSpec[] = slices
    .filter(slice => slice.TargetEntityName.trim().length > 0)
    .map(slice => convertEditableSliceToSpec(slice));

  // Anchor LayoutFingerprintHash and default Name on the first mapped slice's sheet so an unmapped
  // cover/notes worksheet at index 0 does not poison saved-layout fingerprints on reload.
  const sheetByKey = new Map(sheets.map(s => [BuildFlatFileSheetKey(s.FileName, s.SheetName), s]));
  let primarySheet: FlatFileParsedSheet | undefined;
  for (const es of entitySlices) {
    const matched = sheetByKey.get(BuildFlatFileSheetKey(es.SourceFileName, es.SourceSheetName));
    if (matched) {
      primarySheet = matched;
      break;
    }
  }
  if (!primarySheet) {
    primarySheet = sheets[0];
  }

  const fingerprintHash = primarySheet
    ? primarySheet.Fingerprint.Hash || ComputeLayoutFingerprint(primarySheet.Headers, primarySheet.SheetName).Hash
    : '';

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
  return sources.flatMap((src): FlatFileActionFilePayload[] => {
    if (src.StoragePath) {
      return [
        {
          FileName: src.FileName,
          Format: src.Format,
          StoragePath: src.StoragePath,
          StorageAccountID: src.StorageAccountID,
          StorageAccountName: src.StorageAccountName,
        },
      ];
    }
    const isLargeText =
      src.Format !== 'xlsx' &&
      src.ContentText !== undefined &&
      src.ContentText.length > MAX_INLINE_PREVIEW_SAMPLE_CHARS;
    const isLargeXlsx =
      src.Format === 'xlsx' &&
      src.ContentBase64 !== undefined &&
      src.ContentBase64.length > MAX_INLINE_PREVIEW_SAMPLE_CHARS;
    if (sampleOnly && (isLargeText || isLargeXlsx) && src.Sheets.length > 0) {
      return src.Sheets.map(sheet => ({
        FileName: src.FileName,
        ContentText: serializeSampleCsv(sheet, MAX_PREVIEW_SAMPLE_ROWS),
        Format: 'csv' as const,
        Delimiter: ',',
        SheetName: sheet.SheetName,
        HasHeaderRow: true,
      }));
    }
    return [
      {
        FileName: src.FileName,
        ContentText: src.ContentText,
        ContentBase64: src.ContentBase64,
        Format: src.Format,
      },
    ];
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
  // when column headers actually cover every non-synthetic mapped column in the saved slice.
  if (sheets.length === 1 && (slice.FieldMappings.length > 0 || slice.ExternalKeyColumns.length > 0)) {
    const uploadedNorm = new Set(sheets[0].Columns.map(c => c.NormalizedName));
    const nonSyntheticMappings = slice.FieldMappings.filter(fm => fm.SourceColumn.trim().length > 0);
    const coversMappedCols =
      nonSyntheticMappings.length > 0
        ? nonSyntheticMappings.every(fm => uploadedNorm.has(NormalizeColumnName(fm.SourceColumn)))
        : slice.ExternalKeyColumns.length > 0 &&
          slice.ExternalKeyColumns.every(col => uploadedNorm.has(NormalizeColumnName(col)));
    if (coversMappedCols) return sheets[0];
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
  savedSlice: FlatFileEntitySliceSpec,
  _entity?: FlatFileEntityDescriptor
): {
  ColumnMappings: FlatFileEditableColumnMapping[];
  AdditionalFieldMappings: FlatFileFieldMappingEntry[];
} {
  const additionalFieldMappings: FlatFileFieldMappingEntry[] = [];
  const columns = sheet?.Columns ?? [];

  if (columns.length === 0) {
    const keyColsExact = new Set(savedSlice.ExternalKeyColumns);
    const keyColsLower = new Set(savedSlice.ExternalKeyColumns.map(c => c.toLowerCase()));
    const keyColsNorm = new Set(
      savedSlice.ExternalKeyColumns.map(c => NormalizeColumnName(c)).filter(n => n.length > 0)
    );
    const isKeyHeader = (headerName: string, normalizedHeader: string): boolean =>
      keyColsExact.has(headerName) ||
      keyColsLower.has(headerName.toLowerCase()) ||
      (normalizedHeader.length > 0 && keyColsNorm.has(normalizedHeader));

    const savedByKey = new Map<string, FlatFileFieldMappingEntry>();
    for (const fm of savedSlice.FieldMappings) {
      if (fm.SourceColumn.trim().length === 0) {
        additionalFieldMappings.push({ ...fm });
        continue;
      }
      const key = fm.SourceColumn.toLowerCase();
      if (savedByKey.has(key)) {
        additionalFieldMappings.push({ ...fm });
      } else {
        savedByKey.set(key, fm);
      }
    }
    return {
      ColumnMappings: Array.from(savedByKey.values()).map(fm => ({
        SourceColumn: fm.SourceColumn,
        InferredType: 'string',
        SampleValue: '',
        DestinationField: fm.DestinationField,
        IsExternalKey: isKeyHeader(fm.SourceColumn, NormalizeColumnName(fm.SourceColumn)),
        TransformPipelineJson: fm.TransformPipelineJson ?? null,
        DefaultValue: fm.DefaultValue ?? null,
        Confidence: 1,
        Rationale: 'Loaded from saved layout',
        BadgeKind: 'saved-layout',
      })),
      AdditionalFieldMappings: additionalFieldMappings,
    };
  }

  // Match exact header names first, then case-insensitive exact names, then non-empty normalized names
  // (storing all indices per normalized name so sibling headers sharing a normalized key never collide
  // onto the first column, and each ExternalKeyColumns entry resolves to at most one column index).
  const exactIndexByName = new Map<string, number>();
  const lowerIndexByName = new Map<string, number>();
  const normIndicesByName = new Map<string, number[]>();
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (!exactIndexByName.has(col.Name)) {
      exactIndexByName.set(col.Name, i);
    }
    const lower = col.Name.toLowerCase();
    if (!lowerIndexByName.has(lower)) {
      lowerIndexByName.set(lower, i);
    }
    if (col.NormalizedName.length > 0) {
      const list = normIndicesByName.get(col.NormalizedName) ?? [];
      list.push(i);
      normIndicesByName.set(col.NormalizedName, list);
    }
  }

  const keyColIndices = new Set<number>();
  for (const keyCol of savedSlice.ExternalKeyColumns) {
    const exactIdx = exactIndexByName.get(keyCol) ?? lowerIndexByName.get(keyCol.toLowerCase());
    if (exactIdx !== undefined) {
      keyColIndices.add(exactIdx);
      continue;
    }
    const norm = NormalizeColumnName(keyCol);
    const normIndices = norm.length > 0 ? normIndicesByName.get(norm) : undefined;
    if (normIndices && normIndices.length > 0) {
      const unclaimed = normIndices.find(idx => !keyColIndices.has(idx));
      keyColIndices.add(unclaimed ?? normIndices[0]);
    }
  }

  const matchedByColIndex = new Map<number, FlatFileFieldMappingEntry>();
  const unresolvedForNormPass: FlatFileFieldMappingEntry[] = [];

  for (const fm of savedSlice.FieldMappings) {
    if (fm.SourceColumn.trim().length === 0) {
      // Synthetic constant/default/transform mapping with no source column.
      additionalFieldMappings.push({ ...fm });
      continue;
    }
    const exactIdx = exactIndexByName.get(fm.SourceColumn) ?? lowerIndexByName.get(fm.SourceColumn.toLowerCase());
    if (exactIdx !== undefined) {
      if (!matchedByColIndex.has(exactIdx)) {
        matchedByColIndex.set(exactIdx, fm);
      } else {
        // Fan-out mapping sharing an already-claimed source column; rebind SourceColumn to the uploaded header.
        additionalFieldMappings.push({ ...fm, SourceColumn: columns[exactIdx].Name });
      }
    } else {
      unresolvedForNormPass.push(fm);
    }
  }

  for (const fm of unresolvedForNormPass) {
    const norm = NormalizeColumnName(fm.SourceColumn);
    const normIndices = norm.length > 0 ? normIndicesByName.get(norm) : undefined;
    if (normIndices && normIndices.length > 0) {
      const unclaimedIdx = normIndices.find(idx => !matchedByColIndex.has(idx));
      if (unclaimedIdx !== undefined) {
        matchedByColIndex.set(unclaimedIdx, fm);
      } else {
        additionalFieldMappings.push({ ...fm, SourceColumn: columns[normIndices[0]].Name });
      }
    } else {
      // Retain absent-column saved mappings only when they carry a DefaultValue or TransformPipelineJson
      // (preventing unremovable MISSING_SOURCE_COLUMN warnings or null overwrites on bare absent columns).
      const hasDefault = fm.DefaultValue !== undefined && fm.DefaultValue !== null;
      const hasTransform =
        typeof fm.TransformPipelineJson === 'string' && fm.TransformPipelineJson.trim().length > 0;
      if (hasDefault || hasTransform) {
        additionalFieldMappings.push({ ...fm });
      }
    }
  }

  return {
    ColumnMappings: columns.map((col, idx) => {
      const matched = matchedByColIndex.get(idx);
      return {
        SourceColumn: col.Name,
        InferredType: col.InferredType,
        SampleValue: col.SampleValues[0] ?? '',
        DestinationField: matched?.DestinationField ?? '',
        IsExternalKey: keyColIndices.has(idx),
        TransformPipelineJson: matched?.TransformPipelineJson ?? null,
        DefaultValue: matched?.DefaultValue ?? null,
        Confidence: matched ? 1 : undefined,
        Rationale: matched ? (matched.Rationale ?? 'Loaded from saved layout') : undefined,
        BadgeKind: matched ? 'saved-layout' : 'unmapped',
      };
    }),
    AdditionalFieldMappings: additionalFieldMappings,
  };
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
  const fkFieldNames = new Set(
    (entity?.Fields ?? [])
      .filter(f => Boolean(f.RelatedEntityName))
      .map(f => f.Name.toLowerCase())
  );

  // Deduplicate by both SourceColumn and SuggestedFieldName (highest confidence first) so two columns
  // are never auto-mapped to the same destination field on a single slice.
  const colOrderByName = new Map(sheet.Columns.map((col, idx) => [col.Name, idx]));
  const eligible = suggestions
    .filter(s => !fkFieldNames.has(s.SuggestedFieldName.toLowerCase()))
    .sort((a, b) => {
      if (b.Confidence !== a.Confidence) return b.Confidence - a.Confidence;
      return (colOrderByName.get(a.SourceColumn) ?? Number.MAX_SAFE_INTEGER) -
        (colOrderByName.get(b.SourceColumn) ?? Number.MAX_SAFE_INTEGER);
    });

  const suggestionByCol = new Map<string, FlatFileColumnSuggestion>();
  const claimedDestFieldsLower = new Set<string>();
  for (const s of eligible) {
    const destLower = s.SuggestedFieldName.toLowerCase();
    if (suggestionByCol.has(s.SourceColumn) || claimedDestFieldsLower.has(destLower)) {
      continue;
    }
    suggestionByCol.set(s.SourceColumn, s);
    claimedDestFieldsLower.add(destLower);
  }

  const columnMappings: FlatFileEditableColumnMapping[] = sheet.Columns.map(col => {
    const hit = suggestionByCol.get(col.Name);
    const destField = hit ? hit.SuggestedFieldName : '';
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
  groupedBySheet: ReadonlyArray<{ Sheet: FlatFileParsedSheet; Groups: Map<string, FlatFileColumnSuggestion[]> }>,
  existingParentEntityNames?: ReadonlySet<string>
): Map<string, { SheetKey: string; Count: number }> {
  const owners = new Map<string, { SheetKey: string; Count: number }>();
  // Pre-seed parent entities already owned by saved-layout or preserved slices so uncovered child sheets
  // carrying only a lone FK key column do not spawn duplicate bogus parent slices.
  if (existingParentEntityNames) {
    for (const entityLower of existingParentEntityNames) {
      if (entityLower.trim().length > 0) {
        owners.set(entityLower.trim().toLowerCase(), { SheetKey: '__existing_owner__', Count: Number.MAX_SAFE_INTEGER });
      }
    }
  }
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
  entities: readonly FlatFileEntityDescriptor[],
  existingParentEntityNames?: ReadonlySet<string>
): void {
  const inScopeNames = new Set(slices.map(s => s.TargetEntityName.toLowerCase()).filter(Boolean));
  if (existingParentEntityNames) {
    for (const name of existingParentEntityNames) {
      const lower = name.trim().toLowerCase();
      if (lower.length > 0) {
        inScopeNames.add(lower);
      }
    }
  }
  for (const slice of slices) {
    const entity = findEntityDescriptor(entities, slice.TargetEntityName, slice.TargetEntityID);
    if (!entity) continue;
    const wiredFields = new Set(slice.ReferenceMappings.map(r => r.DestinationField.toLowerCase()));
    for (const field of entity.Fields) {
      if (!field.RelatedEntityName) continue;
      if (!inScopeNames.has(field.RelatedEntityName.toLowerCase())) continue;
      if (field.RelatedEntityName.toLowerCase() === entity.Name.toLowerCase()) continue;
      if (wiredFields.has(field.Name.toLowerCase())) continue;

      const matchingCol = findSourceColumnForForeignKey(slice, field);
      if (!matchingCol) continue;

      slice.ReferenceMappings.push({
        DestinationField: field.Name,
        ParentEntityName: field.RelatedEntityName,
        SourceParentKeyColumn: matchingCol.SourceColumn,
        IsRequired: !field.AllowsNull,
      });
      wiredFields.add(field.Name.toLowerCase());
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
  entities: readonly FlatFileEntityDescriptor[],
  forcePreserveExisting = false
): FlatFileEditableSlice[] {
  const existingParentNames = new Set(
    existingSlices.map(s => s.TargetEntityName.trim().toLowerCase()).filter(Boolean)
  );
  const aiSlices = BuildEditableSlicesFromSuggestions(sheets, suggestions, entities, existingParentNames);
  if (existingSlices.length === 0) {
    return aiSlices;
  }

  // Only treat explicit user edits (manual/saved-layout column overrides, explicitly cleared columns,
  // row expansion, or forcePreserveExisting) as customization — auto-wired heuristic ReferenceMappings
  // should not block AI from improving slice mappings.
  const hasUserCustomization =
    forcePreserveExisting ||
    existingSlices.some(
      s =>
        s.ExpansionEnabled ||
        (s.AdditionalFieldMappings?.length ?? 0) > 0 ||
        s.ColumnMappings.some(
          cm => cm.BadgeKind === 'manual' || cm.BadgeKind === 'saved-layout' || cm.ManuallyCleared === true
        )
    );
  if (!hasUserCustomization) {
    return aiSlices;
  }

  const aiSlicesBySheetKey = new Map<string, FlatFileEditableSlice[]>();
  for (const aiSlice of aiSlices) {
    if (aiSlice.TargetEntityName.trim().length === 0) continue;
    const sheetKey = BuildFlatFileSheetKey(aiSlice.SourceFileName, aiSlice.SourceSheetName);
    const list = aiSlicesBySheetKey.get(sheetKey) ?? [];
    list.push(aiSlice);
    aiSlicesBySheetKey.set(sheetKey, list);
  }

  const existingKeys = new Set<string>();
  const usedSliceIdsLower = new Set(existingSlices.map(s => s.SliceID.toLowerCase()));
  const merged: FlatFileEditableSlice[] = [];
  for (const slice of existingSlices) {
    const sheetKey = BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName);
    const entityLower = slice.TargetEntityName.trim().toLowerCase();
    // Replace completely unmapped placeholder slices when AI identified one or more target entities for that sheet.
    const isUnmappedPlaceholder =
      entityLower.length === 0 &&
      !slice.ExpansionEnabled &&
      slice.ReferenceMappings.length === 0 &&
      (slice.AdditionalFieldMappings?.length ?? 0) === 0 &&
      slice.ColumnMappings.every(
        cm => cm.BadgeKind !== 'manual' && cm.BadgeKind !== 'saved-layout' && cm.ManuallyCleared !== true
      );
    if (isUnmappedPlaceholder && (aiSlicesBySheetKey.get(sheetKey)?.length ?? 0) > 0) {
      continue;
    }

    const entityKey = `${sheetKey}::${entityLower}`;
    existingKeys.add(entityKey);

    const matching = suggestions.filter(s => matchesSuggestionToEditableSlice(s, slice, entityLower));
    if (matching.length === 0) {
      merged.push(slice);
      continue;
    }
    const entity = findEntityDescriptor(entities, slice.TargetEntityName, slice.TargetEntityID);
    const fkFieldNames = new Set(
      (entity?.Fields ?? [])
        .filter(f => Boolean(f.RelatedEntityName))
        .map(f => f.Name.toLowerCase())
    );
    // Avoid proposing destination fields already claimed by manual/saved-layout mappings, AdditionalFieldMappings,
    // untouched existing mappings, or higher-confidence AI suggestions on another column in the same slice.
    const claimedDestFieldsLower = new Set<string>();
    for (const fm of slice.AdditionalFieldMappings ?? []) {
      const destLower = fm.DestinationField.trim().toLowerCase();
      if (destLower.length > 0) claimedDestFieldsLower.add(destLower);
    }
    const lockedColIndices = new Set<number>();
    for (let i = 0; i < slice.ColumnMappings.length; i++) {
      const cm = slice.ColumnMappings[i];
      if (cm.BadgeKind === 'manual' || cm.BadgeKind === 'saved-layout' || cm.ManuallyCleared === true) {
        lockedColIndices.add(i);
        const destLower = cm.DestinationField.trim().toLowerCase();
        if (destLower.length > 0) {
          claimedDestFieldsLower.add(destLower);
        }
      }
    }
    const byCol = new Map<string, FlatFileColumnSuggestion>();
    for (const s of matching) {
      const suggestedFieldLower = s.SuggestedFieldName.toLowerCase();
      if (fkFieldNames.has(suggestedFieldLower) || claimedDestFieldsLower.has(suggestedFieldLower)) continue;
      const colKey = s.SourceColumn.toLowerCase();
      const prev = byCol.get(colKey);
      if (!prev || s.Confidence > prev.Confidence) {
        byCol.set(colKey, s);
      }
    }
    // Unlocked columns that have no replacement suggestion keep their existing mapping; reserve those fields too.
    const eligibleCandidates: Array<{ Index: number; Hit: FlatFileColumnSuggestion }> = [];
    for (let i = 0; i < slice.ColumnMappings.length; i++) {
      if (lockedColIndices.has(i)) continue;
      const col = slice.ColumnMappings[i];
      const hit = byCol.get(col.SourceColumn.toLowerCase());
      if (hit) {
        eligibleCandidates.push({ Index: i, Hit: hit });
      } else {
        const existingDest = col.DestinationField.trim().toLowerCase();
        if (existingDest.length > 0) {
          claimedDestFieldsLower.add(existingDest);
        }
      }
    }
    eligibleCandidates.sort((a, b) =>
      b.Hit.Confidence !== a.Hit.Confidence ? b.Hit.Confidence - a.Hit.Confidence : a.Index - b.Index
    );
    const assignedByIndex = new Map<number, FlatFileColumnSuggestion>();
    for (const candidate of eligibleCandidates) {
      const destLower = candidate.Hit.SuggestedFieldName.toLowerCase();
      if (claimedDestFieldsLower.has(destLower)) {
        continue;
      }
      claimedDestFieldsLower.add(destLower);
      assignedByIndex.set(candidate.Index, candidate.Hit);
    }
    const updatedCols = slice.ColumnMappings.map((col, idx) => {
      const hit = assignedByIndex.get(idx);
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
    merged.push({ ...slice, ColumnMappings: updatedCols });
  }

  let addedSeq = existingSlices.length + 1;
  const newlyAppended: FlatFileEditableSlice[] = [];
  for (const aiSlice of aiSlices) {
    // Never append blank placeholder slices when AI returned suggestions only for a subset of sheets.
    if (aiSlice.TargetEntityName.trim().length === 0) {
      continue;
    }
    const aiKey = `${BuildFlatFileSheetKey(aiSlice.SourceFileName, aiSlice.SourceSheetName)}::${aiSlice.TargetEntityName.toLowerCase()}`;
    if (existingKeys.has(aiKey)) {
      continue;
    }
    existingKeys.add(aiKey);
    let nextId = aiSlice.SliceID;
    while (usedSliceIdsLower.has(nextId.toLowerCase())) {
      nextId = `slice-ai-${addedSeq++}`;
    }
    usedSliceIdsLower.add(nextId.toLowerCase());
    const appended = { ...aiSlice, SliceID: nextId };
    merged.push(appended);
    newlyAppended.push(appended);
  }
  if (newlyAppended.length > 0) {
    const allEntityNames = new Set(merged.map(s => s.TargetEntityName.trim().toLowerCase()).filter(Boolean));
    autoWireInScopeReferences(newlyAppended, entities, allEntityNames);
  }
  return merged;
}

function matchesSuggestionToEditableSlice(
  suggestion: FlatFileColumnSuggestion,
  slice: FlatFileEditableSlice,
  entityLower: string
): boolean {
  if (suggestion.SuggestedEntityName.toLowerCase() !== entityLower) {
    return false;
  }
  if (
    suggestion.SourceFileName &&
    suggestion.SourceFileName.toLowerCase() !== slice.SourceFileName.toLowerCase()
  ) {
    return false;
  }
  if (
    suggestion.SourceSheetName &&
    suggestion.SourceSheetName.toLowerCase() !== slice.SourceSheetName.toLowerCase()
  ) {
    return false;
  }
  return slice.ColumnMappings.some(
    cm => cm.SourceColumn.toLowerCase() === suggestion.SourceColumn.toLowerCase()
  );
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

  for (const extra of slice.AdditionalFieldMappings ?? []) {
    if (extra.DestinationField.trim().length > 0) {
      fieldMappings.push({ ...extra });
    }
  }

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
