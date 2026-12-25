/**
 * @fileoverview Pure L0 Bulk Edit Studio state models, helper chip generators, and diff filtering.
 * Zero MemberJunction runtime, zero DOM, and zero framework dependencies.
 */

/** Progressive-disclosure editing mode in the Bulk Edit Studio drawer. */
export type BulkEditStudioMode = 'quick' | 'rules';

/** Value source kind supported in Bulk Edit Studio rule cards. */
export type BulkEditRuleSourceKind = 'static' | 'field' | 'formula' | 'lookup' | 'prompt';

/** Filter applied to the inline Dry-Run Diff Preview table. */
export type BulkEditDiffFilter = 'all' | 'changed' | 'errors' | 'unchanged';

/** FLS-filtered writable field descriptor supplied by the host / L2 core. */
export interface BulkEditStudioFieldOption {
  Name: string;
  DisplayName: string;
  DataType: 'string' | 'number' | 'boolean' | 'date' | 'valuelist';
  AllowsNull: boolean;
  ValueListOptions: readonly string[];
  RelatedEntityName?: string | null;
  MaxLength?: number | null;
}

/** FLS-filtered readable source field descriptor (safe for formulas, copies, and conditions). */
export interface BulkEditStudioReadableField {
  Name: string;
  DisplayName: string;
  DataType: string;
}

/** Metadata descriptor for a targetable lookup entity in Lookup rules. */
export interface BulkEditStudioLookupEntityOption {
  Name: string;
  DisplayName: string;
  Fields: readonly { Name: string; DisplayName: string }[];
}

/** Selectable governed AI Prompt option for per-record AI Prompt rules. */
export interface BulkEditStudioPromptOption {
  ID: string;
  Name: string;
  Description?: string;
  EstimatedCostPerRowUsd?: number;
}

/** Selectable saved Bulk Edit template (backed by `MJ: Record Processes`). */
export interface BulkEditStudioTemplateOption {
  ID: string;
  Name: string;
  Description?: string;
  ScopeLabel: 'Personal' | 'Shared' | 'System' | 'Process';
  RuleSummary: string;
  RulesCount: number;
}

/** Single editable draft field rule inside the Bulk Edit Studio UI. */
export interface BulkEditStudioDraftRule {
  Id: string;
  TargetField: string;
  SourceKind: BulkEditRuleSourceKind;
  StaticValue: string | number | boolean | null;
  SourceField: string;
  FormulaExpression: string;
  LookupEntity: string;
  LookupMatchField: string;
  LookupMatchValueField: string;
  LookupReturnField: string;
  PromptID: string;
  Condition: string;
  Explanation?: string;
}

/** Client-side live Row #1 evaluation preview for a single draft rule. */
export interface BulkEditStudioLiveRowPreview {
  RuleId: string;
  RecordLabel: string;
  OldValue: unknown;
  NewValue: unknown;
  Skipped: boolean;
  Error?: string;
}

/** Resolved user capabilities & guardrail thresholds driving UI progressive disclosure. */
export interface BulkEditStudioCapabilities {
  CanQuickEdit: boolean;
  CanUseRules: boolean;
  CanUseAiRules: boolean;
  CanUseAiAssistant: boolean;
  CanSaveSharedTemplates: boolean;
  CanHighVolume: boolean;
  MaxRecords: number;
  DryRunThreshold: number;
}

/** Single row in the inline Dry-Run Preview Diff table. */
export interface BulkEditStudioDiffItem {
  RecordKey: string;
  RecordDisplayName: string;
  FieldName: string;
  FieldDisplayName: string;
  OldValue: unknown;
  NewValue: unknown;
  Status: 'ready' | 'unchanged' | 'skipped' | 'error';
  Message?: string;
}

/** Resolved record header badge label & hover tooltip metadata for Dry-Run Preview cards. */
export interface FormattedRecordKeyDisplay {
  /** Human display name (e.g. `Jarek Ledoux`) or sleek abbreviated PK (e.g. `#ef2ac8eb`, `#4281`, `OrgID: ef2ac8eb · PersonID: 4ff5a9b0`). */
  Label: string;
  /** True when `Label` is a formatted primary-key fallback rather than a human display name. */
  IsAbbreviatedKey: boolean;
  /** Full human-readable primary key shown in hover tooltips (`title`). */
  FullKeyTooltip: string;
}

/** Single field-level change nested inside a {@link BulkEditPreviewRecordGroup}. */
export interface BulkEditPreviewFieldChange {
  FieldName: string;
  FieldDisplayName: string;
  OldValue: unknown;
  NewValue: unknown;
  Status: 'ready' | 'unchanged' | 'skipped' | 'error';
  Message?: string;
}

/** Aggregate per-record Dry-Run Preview group (one card/row per record containing all field changes). */
export interface BulkEditPreviewRecordGroup {
  RecordKey: string;
  RecordDisplayName: string;
  Status: 'ready' | 'unchanged' | 'skipped' | 'error';
  Changes: readonly BulkEditPreviewFieldChange[];
  ChangedFieldCount: number;
  ErrorFieldCount: number;
}

/** Record-level filter counts and total field-change tally for the grouped Dry-Run Preview panel. */
export interface BulkEditPreviewGroupSummary {
  Groups: readonly BulkEditPreviewRecordGroup[];
  AllRecords: number;
  ChangedRecords: number;
  ErrorRecords: number;
  UnchangedRecords: number;
  TotalFieldChanges: number;
}

/** Dry-run preview state rendered inside the studio drawer. */
export interface BulkEditStudioPreviewState {
  IsLoading: boolean;
  IsStale: boolean;
  HasCompletedPreview: boolean;
  ChangedRecordCount: number;
  TotalRecordCount: number;
  TotalFieldUpdates: number;
  ErrorCount: number;
  PreviewSampled?: boolean;
  PreviewedRecordCount?: number;
  EstimatedAiCostUsd?: number;
  EstimatedAiTokens?: number;
  Items: readonly BulkEditStudioDiffItem[];
  ValidationErrors: readonly string[];
  Warnings: readonly string[];
  ErrorMessage?: string;
}

/** RO-3 apply execution progress & completion state. */
export interface BulkEditStudioProgressState {
  IsRunning: boolean;
  Processed: number;
  Total: number;
  UpdatedCount: number;
  FailedCount: number;
  FailedRecordKeys: readonly string[];
  Message: string;
  Completed: boolean;
  ProcessRunID?: string;
  ErrorMessage?: string;
}

/** Status and error feedback for saving or loading Bulk Edit templates. */
export interface BulkEditStudioTemplateFeedback {
  IsSaving: boolean;
  IsLoadingTemplates: boolean;
  StatusMessage?: string;
  ErrorMessage?: string;
}

/** State of the "Just Ask for Bulk Edit" AI assistant bar. */
export interface BulkEditStudioAiState {
  PromptText: string;
  IsGenerating: boolean;
  Summary?: string;
  Warnings: readonly string[];
  History: readonly string[];
  ErrorMessage?: string;
}

/** Complete immutable view snapshot rendered by {@link MJBulkEditStudioController} and `<BulkEditStudio />`. */
export interface BulkEditStudioViewState {
  IsOpen: boolean;
  EntityDisplayName: string;
  SelectedCount: number;
  Mode: BulkEditStudioMode;
  Capabilities: BulkEditStudioCapabilities;
  WritableFields: readonly BulkEditStudioFieldOption[];
  ReadableFields: readonly BulkEditStudioReadableField[];
  LookupEntities: readonly BulkEditStudioLookupEntityOption[];
  PromptOptions: readonly BulkEditStudioPromptOption[];
  Templates: readonly BulkEditStudioTemplateOption[];
  ActiveTemplateId?: string;
  TemplateFeedback?: BulkEditStudioTemplateFeedback;
  CanSaveTemplate: boolean;
  Rules: readonly BulkEditStudioDraftRule[];
  LiveRowPreviews: Readonly<Record<string, BulkEditStudioLiveRowPreview>>;
  Preview: BulkEditStudioPreviewState;
  Progress: BulkEditStudioProgressState;
  Ai: BulkEditStudioAiState;
  DiffFilter: BulkEditDiffFilter;
}

/** Clickable helper chip descriptor shown below formula inputs. */
export interface BulkEditFormulaChip {
  Label: string;
  Expression: string;
}

/** Starter prompt chip shown in the "Just Ask for Bulk Edit" bar. */
export interface BulkEditStarterChip {
  Label: string;
  Prompt: string;
}

/** Creates a default empty draft rule targeting the first available writable field. */
export function CreateDefaultBulkEditDraftRule(
  fields: readonly BulkEditStudioFieldOption[],
  ruleId: string,
  excludeFields?: ReadonlySet<string>,
): BulkEditStudioDraftRule {
  const chosen =
    fields.find((f) => !excludeFields?.has(f.Name)) ??
    fields[0];
  const targetName = chosen?.Name ?? '';
  let initialStatic: string | number | boolean | null = '';
  if (chosen?.DataType === 'valuelist' && chosen.ValueListOptions.length > 0) {
    initialStatic = chosen.ValueListOptions[0] ?? '';
  } else if (chosen?.DataType === 'boolean') {
    initialStatic = true;
  }

  return {
    Id: ruleId,
    TargetField: targetName,
    SourceKind: 'static',
    StaticValue: initialStatic,
    SourceField: targetName,
    FormulaExpression: targetName ? `fields.${targetName}` : '',
    LookupEntity: '',
    LookupMatchField: '',
    LookupMatchValueField: targetName,
    LookupReturnField: '',
    PromptID: '',
    Condition: '',
  };
}

/** Builds ergonomic AST-safe formula chips tailored to the target field and readable schema. */
export function GetBulkEditFormulaChips(
  targetField: BulkEditStudioFieldOption | undefined,
  readableFields: readonly BulkEditStudioReadableField[],
): BulkEditFormulaChip[] {
  const fieldName = targetField?.Name || readableFields[0]?.Name || 'Name';
  const chips: BulkEditFormulaChip[] = [];

  if (targetField?.DataType === 'date') {
    chips.push(
      { Label: 'TODAY()', Expression: 'TODAY()' },
      { Label: '+14 days', Expression: 'ADD_DAYS(TODAY(), 14)' },
      { Label: '+1 month', Expression: `ADD_MONTHS(COALESCE(fields.${fieldName}, TODAY()), 1)` },
      { Label: '+1 year', Expression: `ADD_YEARS(COALESCE(fields.${fieldName}, TODAY()), 1)` },
    );
  } else if (targetField?.DataType === 'number') {
    chips.push(
      { Label: 'ROUND(..., 2)', Expression: `ROUND(COALESCE(fields.${fieldName}, 0), 2)` },
      { Label: '+10%', Expression: `ROUND(COALESCE(fields.${fieldName}, 0) * 1.1, 2)` },
      { Label: 'ABS(...)', Expression: `ABS(COALESCE(fields.${fieldName}, 0))` },
      { Label: 'FLOOR(...)', Expression: `FLOOR(COALESCE(fields.${fieldName}, 0))` },
    );
  } else {
    chips.push(
      { Label: `Append '-updated'`, Expression: `CONCAT(COALESCE(fields.${fieldName}, ''), '-updated')` },
      { Label: 'UPPER(...)', Expression: `UPPER(TRIM(fields.${fieldName}))` },
      { Label: 'LOWER(...)', Expression: `LOWER(TRIM(fields.${fieldName}))` },
      { Label: 'COALESCE(...)', Expression: `COALESCE(fields.${fieldName}, 'Default')` },
      { Label: 'TODAY()', Expression: 'TODAY()' },
    );
  }

  return chips;
}

/** Returns contextual "Just Ask" starter prompts based on available writable fields. */
export function GetBulkEditStarterChips(
  fields: readonly BulkEditStudioFieldOption[],
): BulkEditStarterChip[] {
  const firstText = fields.find((f) => f.DataType === 'string')?.Name;
  const firstList = fields.find((f) => f.DataType === 'valuelist');
  const firstDate = fields.find((f) => f.DataType === 'date')?.Name;
  const chips: BulkEditStarterChip[] = [];

  if (firstList && firstList.ValueListOptions.length > 0) {
    chips.push({
      Label: `Set ${firstList.DisplayName}`,
      Prompt: `Set ${firstList.Name} to ${firstList.ValueListOptions[0]}`,
    });
  }
  if (firstText) {
    chips.push({
      Label: `Normalize ${firstText}`,
      Prompt: `Trim whitespace and standardize casing on ${firstText}`,
    });
  }
  if (firstDate) {
    chips.push({
      Label: `${firstDate} +14d`,
      Prompt: `Set ${firstDate} to 14 days from today`,
    });
  }
  if (chips.length === 0) {
    chips.push({
      Label: 'Standardize values',
      Prompt: 'Trim whitespace on text fields and fill empty values',
    });
  }
  return chips;
}

/**
 * Groups flat per-field dry-run diff items into one {@link BulkEditPreviewRecordGroup} per record,
 * preserving first-seen record order and computing record-level filter counts (`error` > `ready` > `skipped` > `unchanged`).
 */
export function GroupBulkEditPreviewByRecord(
  diffs: readonly BulkEditStudioDiffItem[],
  fieldMetaMap?: ReadonlyMap<string, string>,
): BulkEditPreviewGroupSummary {
  const byRecord = new Map<
    string,
    {
      RecordKey: string;
      RecordDisplayName: string;
      Changes: BulkEditPreviewFieldChange[];
      ChangedFieldCount: number;
      ErrorFieldCount: number;
      HasSkipped: boolean;
    }
  >();

  for (const item of diffs) {
    const key = item.RecordKey;
    let bucket = byRecord.get(key);
    const trimmedName = (item.RecordDisplayName ?? '').trim();
    const hasHumanName = trimmedName.length > 0 && trimmedName.toLowerCase() !== key.trim().toLowerCase();

    if (!bucket) {
      bucket = {
        RecordKey: key,
        RecordDisplayName: trimmedName || key,
        Changes: [],
        ChangedFieldCount: 0,
        ErrorFieldCount: 0,
        HasSkipped: false,
      };
      byRecord.set(key, bucket);
    } else if (hasHumanName && bucket.RecordDisplayName.toLowerCase() === key.trim().toLowerCase()) {
      bucket.RecordDisplayName = trimmedName;
    }

    const fieldDisplayName =
      fieldMetaMap?.get(item.FieldName.toLowerCase()) ??
      fieldMetaMap?.get(item.FieldName) ??
      item.FieldDisplayName ??
      item.FieldName;

    bucket.Changes.push({
      FieldName: item.FieldName,
      FieldDisplayName: fieldDisplayName,
      OldValue: item.OldValue,
      NewValue: item.NewValue,
      Status: item.Status,
      Message: item.Message,
    });

    if (item.Status === 'ready') bucket.ChangedFieldCount++;
    else if (item.Status === 'error') bucket.ErrorFieldCount++;
    else if (item.Status === 'skipped') bucket.HasSkipped = true;
  }

  const groups: BulkEditPreviewRecordGroup[] = [];
  let changedRecords = 0;
  let errorRecords = 0;
  let unchangedRecords = 0;
  let totalFieldChanges = 0;

  for (const bucket of byRecord.values()) {
    const status: BulkEditPreviewRecordGroup['Status'] =
      bucket.ErrorFieldCount > 0
        ? 'error'
        : bucket.ChangedFieldCount > 0
          ? 'ready'
          : bucket.HasSkipped
            ? 'skipped'
            : 'unchanged';

    if (status === 'error') errorRecords++;
    else if (status === 'ready') changedRecords++;
    else unchangedRecords++;
    totalFieldChanges += bucket.ChangedFieldCount;

    groups.push({
      RecordKey: bucket.RecordKey,
      RecordDisplayName: bucket.RecordDisplayName,
      Status: status,
      Changes: bucket.Changes,
      ChangedFieldCount: bucket.ChangedFieldCount,
      ErrorFieldCount: bucket.ErrorFieldCount,
    });
  }

  return {
    Groups: groups,
    AllRecords: groups.length,
    ChangedRecords: changedRecords,
    ErrorRecords: errorRecords,
    UnchangedRecords: unchangedRecords,
    TotalFieldChanges: totalFieldChanges,
  };
}

/** Filters grouped per-record dry-run preview entries according to the active diff tab filter. */
export function FilterBulkEditPreviewGroups(
  groups: readonly BulkEditPreviewRecordGroup[],
  filter: BulkEditDiffFilter,
): BulkEditPreviewRecordGroup[] {
  switch (filter) {
    case 'changed':
      return groups.filter((group) => group.Status === 'ready');
    case 'errors':
      return groups.filter((group) => group.Status === 'error');
    case 'unchanged':
      return groups.filter((group) => group.Status === 'unchanged' || group.Status === 'skipped');
    case 'all':
    default:
      return [...groups];
  }
}

const UUID_KEY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_SHA_UUID_LENGTH = 8; // Standard git short-SHA prefix length for compact UUID primary-key pills

function abbreviateKeyValue(value: string): string {
  const trimmed = value.trim();
  return UUID_KEY_REGEX.test(trimmed) ? trimmed.slice(0, SHORT_SHA_UUID_LENGTH).toLowerCase() : trimmed;
}

function parseCompositeKeySegments(recordKey: string): Array<{ Field?: string; Value: string }> {
  const trimmed = recordKey.trim();
  if (!trimmed) return [];
  return trimmed
    .split('||')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const pipeIdx = part.indexOf('|');
      if (pipeIdx > 0) {
        return {
          Field: part.slice(0, pipeIdx).trim(),
          Value: part.slice(pipeIdx + 1).trim(),
        };
      }
      return { Value: part };
    });
}

/**
 * Formats a record's display name and composite primary key for UI pills & badges so internal
 * `ID|<uuid>` URL segments are never exposed verbatim:
 * - Real human name → `{ Label: 'Jarek Ledoux', IsAbbreviatedKey: false, FullKeyTooltip: 'ID: ...' }`
 * - Single UUID PK → `{ Label: '#ef2ac8eb', IsAbbreviatedKey: true, FullKeyTooltip: 'ID: EF2AC8EB-...' }`
 * - Single non-UUID PK → `{ Label: '#4281', IsAbbreviatedKey: true, FullKeyTooltip: 'ID: 4281' }`
 * - Composite PK → `{ Label: 'OrgID: ef2ac8eb · PersonID: 4ff5a9b0', IsAbbreviatedKey: true, FullKeyTooltip: '...' }`
 */
export function FormatRecordKeyDisplay(
  recordDisplayName: string | null | undefined,
  recordKey: string,
): FormattedRecordKeyDisplay {
  const segments = parseCompositeKeySegments(recordKey);
  const fullKeyTooltip =
    segments.length > 0
      ? segments.map((s) => (s.Field ? `${s.Field}: ${s.Value}` : s.Value)).join(' · ')
      : recordKey.trim();

  const trimmedName = (recordDisplayName ?? '').trim();
  const rawKeyLower = recordKey.trim().toLowerCase();
  const singleValLower = segments.length === 1 ? (segments[0]?.Value.toLowerCase() ?? '') : '';
  const nameIsRawKey =
    trimmedName.length === 0 ||
    trimmedName.toLowerCase() === rawKeyLower ||
    (singleValLower.length > 0 && trimmedName.toLowerCase() === singleValLower) ||
    UUID_KEY_REGEX.test(trimmedName) ||
    /^[A-Za-z0-9_]+\|[0-9a-f-]{8,}$/i.test(trimmedName);

  if (!nameIsRawKey) {
    return {
      Label: trimmedName,
      IsAbbreviatedKey: false,
      FullKeyTooltip: fullKeyTooltip,
    };
  }

  if (segments.length === 1) {
    const val = segments[0]?.Value ?? recordKey.trim();
    return {
      Label: `#${abbreviateKeyValue(val)}`,
      IsAbbreviatedKey: true,
      FullKeyTooltip: fullKeyTooltip,
    };
  }

  if (segments.length > 1) {
    const label = segments
      .map((s) => (s.Field ? `${s.Field}: ${abbreviateKeyValue(s.Value)}` : abbreviateKeyValue(s.Value)))
      .join(' · ');
    return {
      Label: label,
      IsAbbreviatedKey: true,
      FullKeyTooltip: fullKeyTooltip,
    };
  }

  return {
    Label: '(record)',
    IsAbbreviatedKey: true,
    FullKeyTooltip: fullKeyTooltip,
  };
}

/** Filters dry-run diff rows according to the active diff tab filter. */
export function FilterBulkEditDiffItems(
  items: readonly BulkEditStudioDiffItem[],
  filter: BulkEditDiffFilter,
): BulkEditStudioDiffItem[] {
  switch (filter) {
    case 'changed':
      return items.filter((item) => item.Status === 'ready');
    case 'errors':
      return items.filter((item) => item.Status === 'error');
    case 'unchanged':
      return items.filter((item) => item.Status === 'unchanged' || item.Status === 'skipped');
    case 'all':
    default:
      return [...items];
  }
}

/** Determines whether the current draft requires a fresh server Dry-Run Preview before Apply is enabled. */
export function DraftRequiresDryRunPreview(
  rules: readonly BulkEditStudioDraftRule[],
  selectedCount: number,
  capabilities: BulkEditStudioCapabilities,
): boolean {
  if (selectedCount > capabilities.DryRunThreshold) {
    return true;
  }
  return rules.some(
    (rule) =>
      rule.SourceKind !== 'static' ||
      rule.Condition.trim().length > 0,
  );
}

/** Returns a concise human-readable type chip label for a writable field option. */
export function GetBulkEditFieldTypeLabel(field: BulkEditStudioFieldOption | undefined): string {
  if (!field) return 'Text';
  if (field.RelatedEntityName) return 'Link';
  switch (field.DataType) {
    case 'valuelist':
      return 'Choice';
    case 'date':
      return 'Date';
    case 'number':
      return 'Number';
    case 'boolean':
      return 'Boolean';
    case 'string':
    default:
      return 'Text';
  }
}

/** Filters writable fields by case-insensitive substring match on DisplayName or technical Name. */
export function FilterBulkEditFieldOptions(
  fields: readonly BulkEditStudioFieldOption[],
  query: string,
): BulkEditStudioFieldOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...fields];
  return fields.filter(
    (f) => f.DisplayName.toLowerCase().includes(q) || f.Name.toLowerCase().includes(q),
  );
}

/** Filters saved templates by case-insensitive substring match on Name, Description, or RuleSummary. */
export function FilterBulkEditTemplates(
  templates: readonly BulkEditStudioTemplateOption[],
  query: string,
): BulkEditStudioTemplateOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...templates];
  return templates.filter(
    (t) =>
      t.Name.toLowerCase().includes(q) ||
      (t.Description ?? '').toLowerCase().includes(q) ||
      t.RuleSummary.toLowerCase().includes(q),
  );
}

/** Formats any field value into a concise human-readable string for diff tables and previews. */
export function FormatBulkEditDisplayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '(empty)';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '(invalid date)' : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'boolean') {
    return value ? 'True' : 'False';
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
