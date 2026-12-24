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

/** Dry-run preview state rendered inside the studio drawer. */
export interface BulkEditStudioPreviewState {
  IsLoading: boolean;
  IsStale: boolean;
  HasCompletedPreview: boolean;
  ChangedRecordCount: number;
  TotalRecordCount: number;
  TotalFieldUpdates: number;
  ErrorCount: number;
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
