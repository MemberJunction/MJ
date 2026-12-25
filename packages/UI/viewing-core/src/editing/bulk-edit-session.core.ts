/**
 * @fileoverview Pure L2 Headless Bulk Edit Studio Session Core (`BulkEditSessionCore`).
 *
 * Zero Angular, zero React, zero DOM — manages the entire Bulk Edit Studio lifecycle:
 * - FLS-filtered writable & readable field catalogs (`BuildEntityFieldEditEligibilityCache`)
 * - Capability & guardrail evaluation (`BulkEditAuthPolicy`)
 * - Multi-field `BulkEditStudioDraftRule[]` <-> `FieldRuleSet` conversion + live `EntityFieldRules.Validate()`
 * - Instant client-side Row #1 live formula preview via `FieldRulesEvaluator` (zero network round-trips)
 * - RO-3 `Entity.BulkExecuteFieldRules` (`Mode: 'preview'` with verifiable `PreviewToken` + `Mode: 'apply'` with progress)
 * - RO-3 `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit" -> hydrate rules + auto-trigger read-only Dry-Run Preview)
 * - Prompt history persisted strictly via `UserInfoEngine.Instance` (zero `localStorage`/`sessionStorage`)
 * - Template Picker over `MJ: Record Processes` (`WorkType = 'FieldRules' AND Status = 'Active'`) + Save as Template
 */

import {
  EntityFieldRules,
  EntityFieldTSType,
  type EntityFieldInfo,
  type EntityInfo,
  type IMetadataProvider,
  type RemoteOpProgress,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import {
  MJRecordProcessEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import {
  EscapeSQLString,
  FieldRulesEvaluator,
  UUIDMap,
  UUIDsEqual,
  type FieldRule,
  type FieldRuleSet,
} from '@memberjunction/global';
import {
  CreateDefaultBulkEditDraftRule,
  type BulkEditDiffFilter,
  type BulkEditStudioCapabilities,
  type BulkEditStudioDiffItem,
  type BulkEditStudioDraftRule,
  type BulkEditStudioFieldOption,
  type BulkEditStudioLiveRowPreview,
  type BulkEditStudioLookupEntityOption,
  type BulkEditStudioMode,
  type BulkEditStudioPromptOption,
  type BulkEditStudioReadableField,
  type BulkEditStudioTemplateOption,
  type BulkEditStudioViewState,
} from '@memberjunction/display-core';
import {
  BuildEntityFieldEditEligibilityCache,
  CanInlineEditField,
  type GridMutationProvider,
} from './grid-edit-session.util.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';
import { BuildPkString } from '../utils/record.util.js';
import { BulkEditAuthPolicy } from './bulk-edit-auth-policy.js';
import {
  DEFAULT_BULK_EDIT_PREVIEW_LIMIT,
  ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
  type BulkExecuteFieldRulesInput,
  type BulkExecuteFieldRulesOutput,
} from './bulk-execute-field-rules.operation.js';
import {
  BULK_EDIT_SUGGEST_RULES_KEY,
  type BulkEditSuggestRulesInput,
  type BulkEditSuggestRulesOutput,
} from './bulk-edit-suggest-rules.operation.js';

const PROMPT_HISTORY_SETTING_PREFIX = 'mj.bulkEdit.justAsk.history.';
const MAX_PROMPT_HISTORY_ITEMS = 20; // Bounds persisted Just Ask prompt history per entity in MJ: User Settings
const MAX_LOOKUP_ENTITIES_CATALOG = 200; // Caps lookup entity dropdown entries for responsive studio rendering

/** Initialization options for {@link BulkEditSessionCore}. */
export interface BulkEditSessionInitOptions {
  Entity: EntityInfo;
  CurrentUser: UserInfo | null;
  Provider: GridMutationProvider & IMetadataProvider;
  SelectedRows: readonly ViewingRecord[];
  PromptOptions?: readonly BulkEditStudioPromptOption[];
  OnApplyCompleted?: (result: BulkExecuteFieldRulesOutput) => void;
}

interface LoadedTemplateRecord {
  ID: string;
  Name: string;
  Description: string | null;
  Configuration: string | null;
}

/**
 * Pure L2 stateful controller driving Bulk Edit Studio across Angular and React hosts.
 */
export class BulkEditSessionCore {
  private entity: EntityInfo;
  private currentUser: UserInfo | null;
  private provider: GridMutationProvider & IMetadataProvider;
  private selectedRows: readonly ViewingRecord[];
  private selectedKeys: string[];
  private readonly listeners = new Set<(state: BulkEditStudioViewState) => void>();
  private readonly localEvaluator = new FieldRulesEvaluator();
  private readonly loadedTemplates = new UUIDMap<LoadedTemplateRecord>();
  private previewToken: string | undefined;
  private previewTokenKeys: string[] = [];
  private activeTemplateId: string | undefined;
  private nextRuleSeq = 1;
  private state: BulkEditStudioViewState;

  constructor(options: BulkEditSessionInitOptions) {
    this.entity = options.Entity;
    this.currentUser = options.CurrentUser;
    this.provider = options.Provider;
    this.selectedRows = options.SelectedRows;
    this.selectedKeys = this.extractSelectedKeys(options.SelectedRows, options.Entity);
    this.onApplyCompleted = options.OnApplyCompleted;
    this.state = this.buildInitialState(options.PromptOptions ?? []);
    void this.RecomputeLiveRowPreviewsAsync();
  }

  private readonly onApplyCompleted?: (result: BulkExecuteFieldRulesOutput) => void;

  /** Returns the current immutable view state snapshot for L1 DOM / React / Angular hosts. */
  public GetSnapshot(): BulkEditStudioViewState {
    return this.state;
  }

  /** Subscribes to state snapshot transitions; returns an unsubscribe function. */
  public Subscribe(listener: (state: BulkEditStudioViewState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Opens or closes the studio drawer, optionally refreshing target rows. */
  public SetOpen(isOpen: boolean, selectedRows?: readonly ViewingRecord[]): void {
    if (selectedRows) {
      this.selectedRows = selectedRows;
      this.selectedKeys = this.extractSelectedKeys(selectedRows, this.entity);
    }
    this.previewToken = undefined;
    this.previewTokenKeys = [];
    this.updateState({
      IsOpen: isOpen,
      SelectedCount: this.selectedKeys.length,
      Preview: {
        ...this.state.Preview,
        IsStale: true,
        TotalRecordCount: this.selectedKeys.length,
      },
    });
    if (isOpen) {
      void this.RecomputeLiveRowPreviewsAsync();
      void this.LoadCatalogsAsync();
    }
  }

  /** Loads entity templates (`MJ: Record Processes`), active AI Prompts, and persisted Just Ask history. */
  public async LoadCatalogsAsync(): Promise<void> {
    await Promise.all([
      this.loadTemplatesAsync(),
      this.loadPromptHistoryAsync(),
    ]);
  }

  /** Updates the draft rules, invalidates any prior PreviewToken, validates, and recomputes Row #1 live preview. */
  public SetRules(rules: BulkEditStudioDraftRule[]): void {
    this.previewToken = undefined;
    this.previewTokenKeys = [];
    const ruleSet = this.ToFieldRuleSet(rules);
    const validation = this.validateRuleSet(ruleSet);
    this.updateState({
      Rules: rules,
      Preview: {
        ...this.state.Preview,
        IsStale: true,
        ValidationErrors: validation.Errors,
      },
    });
    void this.RecomputeLiveRowPreviewsAsync();
  }

  /** Switches between Quick Edit and Power Rules modes (guarded by capability). */
  public SetMode(mode: BulkEditStudioMode): void {
    const resolved: BulkEditStudioMode =
      mode === 'rules' && !this.state.Capabilities.CanUseRules ? 'quick' : mode;
    if (resolved === this.state.Mode) return;
    if (resolved === 'quick') {
      const staticOnly = this.state.Rules.map((r) =>
        r.SourceKind === 'static' && r.Condition.trim() === ''
          ? r
          : { ...r, SourceKind: 'static' as const, Condition: '' },
      );
      this.previewToken = undefined;
    this.previewTokenKeys = [];
      this.updateState({
        Mode: 'quick',
        Rules: staticOnly,
        Preview: { ...this.state.Preview, IsStale: true },
      });
      void this.RecomputeLiveRowPreviewsAsync();
      return;
    }
    this.updateState({ Mode: 'rules' });
  }

  /** Sets the active filter pill on the Dry-Run Diff Preview table. */
  public SetDiffFilter(filter: BulkEditDiffFilter): void {
    this.updateState({ DiffFilter: filter });
  }

  /** Updates the natural-language prompt text in the Just Ask AI bar. */
  public SetAiPromptText(prompt: string): void {
    this.updateState({ Ai: { ...this.state.Ai, PromptText: prompt, ErrorMessage: undefined } });
  }

  /** Converts UI draft rules into a canonical `@memberjunction/global` {@link FieldRuleSet}. */
  public ToFieldRuleSet(rules: readonly BulkEditStudioDraftRule[] = this.state.Rules): FieldRuleSet {
    const mapped: FieldRule[] = [];
    for (const draft of rules) {
      if (!draft.TargetField) continue;
      const condition = draft.Condition.trim() || undefined;
      switch (draft.SourceKind) {
        case 'static':
          mapped.push({
            TargetField: draft.TargetField,
            Source: { Kind: 'static', Value: draft.StaticValue },
            ...(condition ? { Condition: condition } : {}),
          });
          break;
        case 'field':
          mapped.push({
            TargetField: draft.TargetField,
            Source: { Kind: 'field', Field: draft.SourceField },
            ...(condition ? { Condition: condition } : {}),
          });
          break;
        case 'formula':
          mapped.push({
            TargetField: draft.TargetField,
            Source: { Kind: 'formula', Expression: draft.FormulaExpression },
            ...(condition ? { Condition: condition } : {}),
          });
          break;
        case 'lookup':
          mapped.push({
            TargetField: draft.TargetField,
            Source: {
              Kind: 'lookup',
              Lookup: {
                Entity: draft.LookupEntity,
                MatchField: draft.LookupMatchField,
                MatchValue: { Kind: 'field', Field: draft.LookupMatchValueField },
                ReturnField: draft.LookupReturnField,
              },
            },
            ...(condition ? { Condition: condition } : {}),
          });
          break;
        case 'prompt':
          mapped.push({
            TargetField: draft.TargetField,
            Source: { Kind: 'prompt', Prompt: { PromptID: draft.PromptID } },
            ...(condition ? { Condition: condition } : {}),
          });
          break;
      }
    }
    return { Rules: mapped };
  }

  /** Runs a server-side non-mutating Dry-Run Preview via `Entity.BulkExecuteFieldRules` (`Mode: 'preview'`), optionally scoped to a subset of keys (e.g. partial-failure retry). */
  public async RunPreviewAsync(
    recordKeysOverride?: readonly string[],
    previewLimit: number = DEFAULT_BULK_EDIT_PREVIEW_LIMIT,
  ): Promise<BulkExecuteFieldRulesOutput | null> {
    const targetKeys = recordKeysOverride ? [...recordKeysOverride] : [...this.selectedKeys];
    const ruleSet = this.ToFieldRuleSet();
    const validation = this.validateRuleSet(ruleSet);
    if (!validation.Valid) {
      this.updateState({
        Preview: {
          ...this.state.Preview,
          IsLoading: false,
          IsStale: true,
          ValidationErrors: validation.Errors,
        },
      });
      return null;
    }

    if (typeof this.provider.RouteOperation !== 'function') {
      this.updateState({
        Preview: {
          ...this.state.Preview,
          IsLoading: false,
          ErrorMessage: 'Current data provider does not support Remote Operations for Bulk Edit Preview.',
        },
      });
      return null;
    }

    this.updateState({
      Preview: {
        ...this.state.Preview,
        IsLoading: true,
        ErrorMessage: undefined,
        ValidationErrors: [],
      },
    });

    const input: BulkExecuteFieldRulesInput = {
      EntityName: this.entity.Name,
      RecordKeys: targetKeys,
      RuleSet: ruleSet,
      Mode: 'preview',
      TemplateRecordProcessID: this.activeTemplateId,
      PreviewLimit: previewLimit,
    };

    try {
      const result = await this.provider.RouteOperation<BulkExecuteFieldRulesInput, BulkExecuteFieldRulesOutput>(
        ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
        input,
      );
      if (!result.Success || !result.Output) {
        this.previewToken = undefined;
    this.previewTokenKeys = [];
        this.updateState({
          Preview: {
            ...this.state.Preview,
            IsLoading: false,
            IsStale: true,
            ErrorMessage: result.ErrorMessage ?? 'Dry-run preview failed.',
          },
        });
        return null;
      }

      const out = result.Output;
      this.previewToken = out.PreviewToken;
      this.previewTokenKeys = out.PreviewToken ? [...targetKeys].sort() : [];
      const items = this.mapDiffItems(out.Diffs);
      const changedUpdates = items.filter((i) => i.Status === 'ready').length;
      const errorCount = items.filter((i) => i.Status === 'error').length + out.ValidationErrors.length;

      this.updateState({
        Preview: {
          IsLoading: false,
          IsStale: false,
          HasCompletedPreview: true,
          ChangedRecordCount: out.ChangedRecordCount,
          TotalRecordCount: out.TotalAttempted,
          TotalFieldUpdates: changedUpdates,
          ErrorCount: errorCount,
          PreviewSampled: out.PreviewSampled,
          PreviewedRecordCount: out.PreviewedRecordCount,
          EstimatedAiCostUsd: out.EstimatedAiCostUsd,
          EstimatedAiTokens: out.EstimatedAiTokens,
          Items: items,
          ValidationErrors: out.ValidationErrors,
          Warnings: out.Warnings,
          ErrorMessage: out.ErrorMessage,
        },
      });
      return out;
    } catch (err) {
      this.previewToken = undefined;
    this.previewTokenKeys = [];
      this.updateState({
        Preview: {
          ...this.state.Preview,
          IsLoading: false,
          IsStale: true,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        },
      });
      return null;
    }
  }

  /** Applies the current draft rules via RO-3 `Entity.BulkExecuteFieldRules` (`Mode: 'apply'`). */
  public async ApplyAsync(
    recordKeysOverride?: readonly string[],
    previewTokenOverride?: string,
  ): Promise<BulkExecuteFieldRulesOutput | null> {
    const targetKeys = recordKeysOverride ? [...recordKeysOverride] : [...this.selectedKeys];
    const ruleSet = this.ToFieldRuleSet();
    const validation = this.validateRuleSet(ruleSet);
    if (!validation.Valid) {
      this.updateState({
        Preview: { ...this.state.Preview, ValidationErrors: validation.Errors },
      });
      return null;
    }

    if (typeof this.provider.RouteOperation !== 'function') {
      this.updateState({
        Progress: {
          ...this.state.Progress,
          IsRunning: false,
          ErrorMessage: 'Current data provider does not support Remote Operations.',
        },
      });
      return null;
    }

    this.updateState({
      Progress: {
        IsRunning: true,
        Processed: 0,
        Total: targetKeys.length,
        UpdatedCount: 0,
        FailedCount: 0,
        FailedRecordKeys: [],
        Message: `Applying rules to ${targetKeys.length} ${this.entity.DisplayNameOrName} record(s)…`,
        Completed: false,
      },
    });

    const input: BulkExecuteFieldRulesInput = {
      EntityName: this.entity.Name,
      RecordKeys: targetKeys,
      RuleSet: ruleSet,
      Mode: 'apply',
      PreviewToken: previewTokenOverride ?? (this.matchesPreviewTokenKeys(targetKeys) ? this.previewToken : undefined),
      TemplateRecordProcessID: this.activeTemplateId,
    };

    try {
      const result = await this.provider.RouteOperation<BulkExecuteFieldRulesInput, BulkExecuteFieldRulesOutput>(
        ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
        input,
        {
          onProgress: (progress: RemoteOpProgress) => {
            this.updateState({
              Progress: {
                ...this.state.Progress,
                IsRunning: true,
                Processed: progress.Processed ?? this.state.Progress.Processed,
                Total: progress.Total ?? targetKeys.length,
                Message: progress.Message ?? this.state.Progress.Message,
              },
            });
          },
        },
      );

      if (!result.Success || !result.Output) {
        this.updateState({
          Progress: {
            ...this.state.Progress,
            IsRunning: false,
            Completed: false,
            ErrorMessage: result.ErrorMessage ?? 'Bulk update failed.',
            Message: result.ErrorMessage ?? 'Bulk update failed.',
          },
        });
        return null;
      }

      const out = result.Output;
      const doneMsg = out.FailedCount > 0
        ? `Updated ${out.UpdatedCount} of ${out.TotalAttempted} record(s); ${out.FailedCount} failed.`
        : `Successfully updated ${out.UpdatedCount} record(s).`;

      this.updateState({
        Progress: {
          IsRunning: false,
          Processed: out.TotalAttempted,
          Total: out.TotalAttempted,
          UpdatedCount: out.UpdatedCount,
          FailedCount: out.FailedCount,
          FailedRecordKeys: out.FailedRecordKeys,
          Message: doneMsg,
          Completed: true,
          ProcessRunID: out.ProcessRunID,
          ErrorMessage: out.ErrorMessage,
        },
      });
      this.onApplyCompleted?.(out);
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateState({
        Progress: {
          ...this.state.Progress,
          IsRunning: false,
          Completed: false,
          Message: msg,
          ErrorMessage: msg,
        },
      });
      return null;
    }
  }

  /** Retries only the record keys that failed in the previous Apply pass, obtaining a fresh scoped PreviewToken when required. */
  public async RetryFailedAsync(): Promise<BulkExecuteFieldRulesOutput | null> {
    const failed = this.state.Progress.FailedRecordKeys;
    if (failed.length === 0) return null;
    const ruleSet = this.ToFieldRuleSet();
    const needsPreview = BulkEditAuthPolicy.RequiresDryRunPreview(
      failed.length,
      ruleSet,
      this.state.Capabilities,
    );
    if (needsPreview) {
      const preview = await this.RunPreviewAsync(failed);
      if (!preview || !preview.Success || !preview.PreviewToken) {
        return preview;
      }
      return this.ApplyAsync(failed, preview.PreviewToken);
    }
    return this.ApplyAsync(failed);
  }

  private matchesPreviewTokenKeys(keys: readonly string[]): boolean {
    if (!this.previewToken || this.previewTokenKeys.length !== keys.length) return false;
    const sorted = [...keys].sort();
    return sorted.every((k, i) => k === this.previewTokenKeys[i]);
  }

  /** Invokes `BulkEdit.SuggestRules`, hydrates draft rules, persists history, and auto-runs Dry-Run Preview. */
  public async SuggestRulesFromPromptAsync(promptText: string): Promise<BulkEditSuggestRulesOutput | null> {
    const trimmed = promptText.trim();
    if (!trimmed) return null;
    if (typeof this.provider.RouteOperation !== 'function') {
      this.updateState({
        Ai: { ...this.state.Ai, ErrorMessage: 'Remote Operations unavailable for AI assistant.' },
      });
      return null;
    }

    this.updateState({
      Ai: {
        ...this.state.Ai,
        PromptText: trimmed,
        IsGenerating: true,
        ErrorMessage: undefined,
        Warnings: [],
      },
    });

    const input: BulkEditSuggestRulesInput = {
      EntityName: this.entity.Name,
      Prompt: trimmed,
      ExistingRuleSet: this.ToFieldRuleSet(),
      SampleRowCount: this.selectedKeys.length,
    };

    try {
      const res = await this.provider.RouteOperation<BulkEditSuggestRulesInput, BulkEditSuggestRulesOutput>(
        BULK_EDIT_SUGGEST_RULES_KEY,
        input,
      );
      if (!res.Success || !res.Output || !res.Output.Success) {
        this.updateState({
          Ai: {
            ...this.state.Ai,
            IsGenerating: false,
            ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Could not draft bulk edit rules.',
          },
        });
        return null;
      }

      const out = res.Output;
      const hydrated = this.fromFieldRuleSet(out.RuleSet, out.RuleExplanations);
      const needsPower = hydrated.some((r) => r.SourceKind !== 'static' || r.Condition.trim().length > 0);
      const nextHistory = this.recordPromptHistoryLocal(trimmed);
      void this.persistPromptHistoryAsync(nextHistory);

      this.previewToken = undefined;
    this.previewTokenKeys = [];
      this.updateState({
        Mode: needsPower && this.state.Capabilities.CanUseRules ? 'rules' : this.state.Mode,
        Rules: hydrated.length > 0 ? hydrated : this.state.Rules,
        Ai: {
          ...this.state.Ai,
          IsGenerating: false,
          Summary: out.Summary,
          Warnings: out.Warnings,
          History: nextHistory,
          ErrorMessage: undefined,
        },
        Preview: {
          ...this.state.Preview,
          IsStale: true,
        },
      });
      await this.RecomputeLiveRowPreviewsAsync();
      if (hydrated.length > 0) {
        // Human-in-the-loop safety: auto-run read-only Dry-Run Preview; NEVER auto-apply!
        await this.RunPreviewAsync();
      }
      return out;
    } catch (err) {
      this.updateState({
        Ai: {
          ...this.state.Ai,
          IsGenerating: false,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        },
      });
      return null;
    }
  }

  /** Loads a saved `MJ: Record Processes` FieldRules template into the draft rules. */
  public LoadTemplateById(templateId: string): boolean {
    const tpl = this.loadedTemplates.Get(templateId);
    if (!tpl || !tpl.Configuration) return false;
    try {
      const parsed = JSON.parse(tpl.Configuration) as {
        Rules?: FieldRule[];
        RuleSet?: FieldRuleSet;
        ruleSet?: FieldRuleSet;
        work?: { RuleSet?: FieldRuleSet; ruleSet?: FieldRuleSet };
      };
      const ruleSet: FieldRuleSet | undefined = Array.isArray(parsed.Rules)
        ? { Rules: parsed.Rules }
        : (parsed.RuleSet ?? parsed.ruleSet ?? parsed.work?.RuleSet ?? parsed.work?.ruleSet);
      if (!ruleSet?.Rules?.length) return false;

      const hydrated = this.fromFieldRuleSet(ruleSet);
      const needsPower = hydrated.some((r) => r.SourceKind !== 'static' || r.Condition.trim().length > 0);
      this.activeTemplateId = tpl.ID;
      this.previewToken = undefined;
      this.previewTokenKeys = [];
      this.updateState({
        Mode: needsPower && this.state.Capabilities.CanUseRules ? 'rules' : this.state.Mode,
        Rules: hydrated,
        ActiveTemplateId: tpl.ID,
        TemplateFeedback: {
          IsSaving: false,
          IsLoadingTemplates: false,
          StatusMessage: `Loaded template "${tpl.Name}".`,
        },
        Preview: { ...this.state.Preview, IsStale: true },
      });
      void this.RecomputeLiveRowPreviewsAsync();
      return true;
    } catch {
      return false;
    }
  }

  /** Refreshes the entity's saved `MJ: Record Processes` FieldRules templates non-blockingly. */
  public async RefreshTemplatesAsync(): Promise<void> {
    this.updateState({
      TemplateFeedback: {
        ...(this.state.TemplateFeedback ?? { IsSaving: false, IsLoadingTemplates: false }),
        IsLoadingTemplates: true,
      },
    });
    await this.loadTemplatesAsync();
    this.updateState({
      TemplateFeedback: {
        ...(this.state.TemplateFeedback ?? { IsSaving: false, IsLoadingTemplates: false }),
        IsLoadingTemplates: false,
      },
    });
  }

  /** Persists the current draft rules as a reusable `MJ: Record Processes` (`WorkType = 'FieldRules'`) template. */
  public async SaveAsTemplateAsync(name: string, description?: string): Promise<boolean> {
    const trimmed = name.trim();
    if (!trimmed) {
      this.updateState({
        TemplateFeedback: {
          IsSaving: false,
          IsLoadingTemplates: false,
          ErrorMessage: 'Enter a template name before saving.',
        },
      });
      return false;
    }
    if (!this.state.CanSaveTemplate) {
      this.updateState({
        TemplateFeedback: {
          IsSaving: false,
          IsLoadingTemplates: false,
          ErrorMessage: 'You do not have permission to save shared templates.',
        },
      });
      return false;
    }

    this.updateState({
      TemplateFeedback: {
        IsSaving: true,
        IsLoadingTemplates: false,
      },
    });

    try {
      const rp = await this.provider.GetEntityObject<MJRecordProcessEntity>(
        'MJ: Record Processes',
        this.currentUser ?? undefined,
      );
      rp.NewRecord();
      rp.Name = trimmed;
      rp.Description = description?.trim() ? description.trim() : null;
      rp.EntityID = this.entity.ID;
      const defaultScopeType: MJRecordProcessEntity['ScopeType'] = 'Filter';
      rp.ScopeType = defaultScopeType;
      rp.WorkType = 'FieldRules';
      rp.Status = 'Active';
      rp.OnDemandEnabled = true;
      rp.ScheduleEnabled = false;
      rp.OnChangeEnabled = false;
      // Canonical top-level FieldRuleSet shape required by RecordProcessExecutor.BuildProcessor
      rp.Configuration = JSON.stringify(this.ToFieldRuleSet());
      const saved = await rp.Save();
      if (!saved) {
        const errMsg = rp.LatestResult?.CompleteMessage?.trim() || 'Failed to save template.';
        this.updateState({
          TemplateFeedback: {
            IsSaving: false,
            IsLoadingTemplates: false,
            ErrorMessage: errMsg,
          },
        });
        return false;
      }

      this.activeTemplateId = rp.ID;
      await this.loadTemplatesAsync();
      this.updateState({
        ActiveTemplateId: this.activeTemplateId,
        TemplateFeedback: {
          IsSaving: false,
          IsLoadingTemplates: false,
          StatusMessage: `Saved template "${trimmed}".`,
        },
      });
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.updateState({
        TemplateFeedback: {
          IsSaving: false,
          IsLoadingTemplates: false,
          ErrorMessage: errMsg || 'Failed to save template.',
        },
      });
      return false;
    }
  }

  private buildInitialState(promptOptions: readonly BulkEditStudioPromptOption[]): BulkEditStudioViewState {
    const capabilities = BulkEditAuthPolicy.ResolveCapabilities(this.entity, this.currentUser, this.provider);
    const writableFields = this.buildWritableFields();
    const readableFields = this.buildReadableFields();
    const lookupEntities = this.buildLookupEntitiesCatalog();
    const initialRules = writableFields.length > 0
      ? [CreateDefaultBulkEditDraftRule(writableFields, `rule-${this.nextRuleSeq++}`)]
      : [];

    const rpEntity = typeof this.provider.EntityByName === 'function'
      ? this.provider.EntityByName('MJ: Record Processes')
      : undefined;
    const canSaveTemplate = Boolean(
      rpEntity &&
      this.currentUser &&
      rpEntity.GetUserPermisions(this.currentUser).CanCreate &&
      capabilities.CanSaveSharedTemplates,
    );

    return {
      IsOpen: false,
      EntityDisplayName: this.entity.DisplayNameOrName || this.entity.Name,
      SelectedCount: this.selectedKeys.length,
      Mode: 'quick',
      Capabilities: capabilities,
      WritableFields: writableFields,
      ReadableFields: readableFields,
      LookupEntities: lookupEntities,
      PromptOptions: promptOptions,
      Templates: [],
      ActiveTemplateId: undefined,
      TemplateFeedback: { IsSaving: false, IsLoadingTemplates: false },
      CanSaveTemplate: canSaveTemplate,
      Rules: initialRules,
      LiveRowPreviews: {},
      Preview: {
        IsLoading: false,
        IsStale: true,
        HasCompletedPreview: false,
        ChangedRecordCount: 0,
        TotalRecordCount: this.selectedKeys.length,
        TotalFieldUpdates: 0,
        ErrorCount: 0,
        Items: [],
        ValidationErrors: [],
        Warnings: [],
      },
      Progress: {
        IsRunning: false,
        Processed: 0,
        Total: 0,
        UpdatedCount: 0,
        FailedCount: 0,
        FailedRecordKeys: [],
        Message: '',
        Completed: false,
      },
      Ai: {
        PromptText: '',
        IsGenerating: false,
        Warnings: [],
        History: [],
      },
      DiffFilter: 'all',
    };
  }

  private buildWritableFields(): BulkEditStudioFieldOption[] {
    if (!this.currentUser) return [];
    const eligibilityCache = BuildEntityFieldEditEligibilityCache(this.entity, this.currentUser);
    const options: BulkEditStudioFieldOption[] = [];
    for (const field of this.entity.Fields) {
      if (!CanInlineEditField(eligibilityCache, field.Name).editable) continue;
      options.push(this.toFieldOption(field));
    }
    return options.sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));
  }

  private buildReadableFields(): BulkEditStudioReadableField[] {
    const denied = this.currentUser && typeof this.entity.GetEffectiveDeniedReadFields === 'function'
      ? this.entity.GetEffectiveDeniedReadFields(this.currentUser)
      : new Set<string>();
    const out: BulkEditStudioReadableField[] = [];
    for (const field of this.entity.Fields) {
      if (denied.has(field.Name.toLowerCase())) continue;
      out.push({
        Name: field.Name,
        DisplayName: field.DisplayNameOrName || field.Name,
        DataType: String(field.TSType ?? field.Type ?? 'string'),
      });
    }
    return out.sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));
  }

  private buildLookupEntitiesCatalog(): BulkEditStudioLookupEntityOption[] {
    const entities = this.provider.Entities ?? [];
    const out: BulkEditStudioLookupEntityOption[] = [];
    for (const ent of entities) {
      if (out.length >= MAX_LOOKUP_ENTITIES_CATALOG) break;
      if (this.currentUser && !ent.GetUserPermisions(this.currentUser).CanRead) continue;
      const denied = this.currentUser && typeof ent.GetEffectiveDeniedReadFields === 'function'
        ? ent.GetEffectiveDeniedReadFields(this.currentUser)
        : new Set<string>();
      const fields = ent.Fields
        .filter((f) => !denied.has(f.Name.toLowerCase()))
        .map((f) => ({ Name: f.Name, DisplayName: f.DisplayNameOrName || f.Name }));
      if (fields.length > 0) {
        out.push({ Name: ent.Name, DisplayName: ent.DisplayNameOrName || ent.Name, Fields: fields });
      }
    }
    return out.sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));
  }

  private toFieldOption(field: EntityFieldInfo): BulkEditStudioFieldOption {
    const valueListOptions = Array.isArray(field.EntityFieldValues)
      ? field.EntityFieldValues.map((v) => String(v.Value)).filter((v) => v.length > 0)
      : [];
    let dataType: BulkEditStudioFieldOption['DataType'] = 'string';
    if (valueListOptions.length > 0) {
      dataType = 'valuelist';
    } else if (field.TSType === EntityFieldTSType.Boolean || String(field.Type).toLowerCase() === 'bit') {
      dataType = 'boolean';
    } else if (field.TSType === EntityFieldTSType.Number) {
      dataType = 'number';
    } else if (field.TSType === EntityFieldTSType.Date || String(field.Type).toLowerCase().includes('date')) {
      dataType = 'date';
    }
    return {
      Name: field.Name,
      DisplayName: field.DisplayNameOrName || field.Name,
      DataType: dataType,
      AllowsNull: field.AllowsNull,
      ValueListOptions: valueListOptions,
      RelatedEntityName: field.RelatedEntity ?? null,
      MaxLength: field.Length > 0 ? field.Length : null,
    };
  }

  private extractSelectedKeys(rows: readonly ViewingRecord[], entity: EntityInfo): string[] {
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const row of rows) {
      const key = BuildPkString(row, entity);
      if (key && !seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
    return keys;
  }

  private validateRuleSet(ruleSet: FieldRuleSet): { Valid: boolean; Errors: string[] } {
    if (ruleSet.Rules.length === 0) {
      return { Valid: false, Errors: ['Add at least one field rule.'] };
    }
    return EntityFieldRules.Validate(this.entity.Name, ruleSet, this.provider, this.currentUser ?? undefined);
  }

  public async RecomputeLiveRowPreviewsAsync(): Promise<void> {
    const firstRow = this.selectedRows[0];
    if (!firstRow) return;

    const denied = this.currentUser && typeof this.entity.GetEffectiveDeniedReadFields === 'function'
      ? this.entity.GetEffectiveDeniedReadFields(this.currentUser)
      : new Set<string>();
    const safeRow: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(firstRow)) {
      if (!denied.has(k.toLowerCase())) {
        safeRow[k] = v;
      }
    }

    const recordLabel = this.resolveRowDisplayName(safeRow, this.selectedKeys[0] ?? 'Row 1');

    const previews: Record<string, BulkEditStudioLiveRowPreview> = {};
    for (const draft of this.state.Rules) {
      if (draft.SourceKind === 'lookup' || draft.SourceKind === 'prompt') {
        previews[draft.Id] = {
          RuleId: draft.Id,
          RecordLabel: recordLabel,
          OldValue: safeRow[draft.TargetField],
          NewValue: draft.SourceKind === 'lookup' ? '(Computed on server Dry-Run)' : '(AI output on Dry-Run)',
          Skipped: false,
        };
        continue;
      }
      const singleRuleSet = this.ToFieldRuleSet([draft]);
      if (singleRuleSet.Rules.length === 0) continue;
      const [change] = await this.localEvaluator.ComputeChanges(safeRow, singleRuleSet);
      if (!change) continue;
      previews[draft.Id] = {
        RuleId: draft.Id,
        RecordLabel: recordLabel,
        OldValue: change.OldValue,
        NewValue: change.NewValue,
        Skipped: Boolean(change.SkipReason),
        Error: change.Error,
      };
    }

    this.updateState({ LiveRowPreviews: previews });
  }

  private resolveRowDisplayName(row: Readonly<Record<string, unknown>>, fallbackKey: string): string {
    const denied = this.currentUser && typeof this.entity.GetEffectiveDeniedReadFields === 'function'
      ? this.entity.GetEffectiveDeniedReadFields(this.currentUser)
      : new Set<string>();
    const readSafe = (fieldName: string): string | null => {
      if (denied.has(fieldName.toLowerCase())) return null;
      const raw = row[fieldName];
      if (raw === null || raw === undefined) return null;
      const text = String(raw).trim();
      return text.length > 0 ? text : null;
    };

    const nameFields = this.entity.Fields
      .filter((f) => f.IsNameField)
      .sort((a, b) => (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER));
    const hasLiteralName = nameFields.some((f) => f.Name.trim().toLowerCase() === 'name');
    if (nameFields.length > 1 && !hasLiteralName) {
      const parts = nameFields.map((f) => readSafe(f.Name)).filter((v): v is string => Boolean(v));
      if (parts.length > 0) return parts.join(' ');
    }

    const nameField = this.entity.NameField?.Name;
    if (nameField) {
      const val = readSafe(nameField);
      if (val) return val;
    }

    const firstField = this.entity.Fields.find((f) => f.Name.toLowerCase() === 'firstname');
    const lastField = this.entity.Fields.find((f) => f.Name.toLowerCase() === 'lastname');
    if (firstField || lastField) {
      const parts = [firstField ? readSafe(firstField.Name) : null, lastField ? readSafe(lastField.Name) : null]
        .filter((v): v is string => Boolean(v));
      if (parts.length > 0) return parts.join(' ');
    }

    return fallbackKey;
  }

  private buildSelectedRowDisplayNameMap(): Map<string, string> {
    const map = new Map<string, string>();
    for (const row of this.selectedRows) {
      const key = BuildPkString(row, this.entity);
      if (!key) continue;
      const displayName = this.resolveRowDisplayName(row as Record<string, unknown>, '');
      if (!displayName) continue;
      const normalizedKey = key.trim().toLowerCase();
      map.set(normalizedKey, displayName);
      if (normalizedKey.includes('|') && !normalizedKey.includes('||')) {
        const bare = normalizedKey.slice(normalizedKey.indexOf('|') + 1).trim();
        if (bare) map.set(bare, displayName);
      }
    }
    return map;
  }

  private mapDiffItems(diffs: readonly BulkExecuteFieldRulesOutput['Diffs'][number][]): BulkEditStudioDiffItem[] {
    const displayByField = new Map<string, string>();
    for (const f of this.entity.Fields) {
      displayByField.set(f.Name.toLowerCase(), f.DisplayNameOrName || f.Name);
    }
    const clientNamesByKey = this.buildSelectedRowDisplayNameMap();
    return diffs.map((d) => {
      const trimmedServerName = (d.RecordDisplayName ?? '').trim();
      const keyLower = d.RecordKey.trim().toLowerCase();
      const bareKeyLower = keyLower.includes('|') ? keyLower.slice(keyLower.indexOf('|') + 1) : keyLower;
      const serverNameIsRawKey =
        trimmedServerName.length === 0 ||
        trimmedServerName.toLowerCase() === keyLower ||
        trimmedServerName.toLowerCase() === bareKeyLower;
      const resolvedDisplayName = serverNameIsRawKey
        ? (clientNamesByKey.get(keyLower) ?? clientNamesByKey.get(bareKeyLower) ?? (trimmedServerName || d.RecordKey))
        : trimmedServerName;

      return {
        RecordKey: d.RecordKey,
        RecordDisplayName: resolvedDisplayName,
        FieldName: d.FieldName,
        FieldDisplayName: displayByField.get(d.FieldName.toLowerCase()) ?? d.FieldName,
        OldValue: d.OldValue,
        NewValue: d.NewValue,
        Status: d.Status,
        Message: d.Message,
      };
    });
  }

  private fromFieldRuleSet(ruleSet: FieldRuleSet, explanations: readonly string[] = []): BulkEditStudioDraftRule[] {
    const out: BulkEditStudioDraftRule[] = [];
    ruleSet.Rules.forEach((rule, idx) => {
      const id = `rule-${this.nextRuleSeq++}`;
      const base: BulkEditStudioDraftRule = {
        Id: id,
        TargetField: rule.TargetField,
        SourceKind: 'static',
        StaticValue: '',
        SourceField: rule.TargetField,
        FormulaExpression: '',
        LookupEntity: '',
        LookupMatchField: '',
        LookupMatchValueField: rule.TargetField,
        LookupReturnField: '',
        PromptID: '',
        Condition: rule.Condition ?? '',
        Explanation: explanations[idx],
      };

      switch (rule.Source.Kind) {
        case 'static':
          base.SourceKind = 'static';
          base.StaticValue = (rule.Source.Value as string | number | boolean | null) ?? null;
          break;
        case 'field':
          base.SourceKind = 'field';
          base.SourceField = rule.Source.Field;
          break;
        case 'formula':
          base.SourceKind = 'formula';
          base.FormulaExpression = rule.Source.Expression;
          break;
        case 'lookup':
          base.SourceKind = 'lookup';
          base.LookupEntity = rule.Source.Lookup.Entity;
          base.LookupMatchField = rule.Source.Lookup.MatchField;
          base.LookupReturnField = rule.Source.Lookup.ReturnField;
          base.LookupMatchValueField =
            rule.Source.Lookup.MatchValue.Kind === 'field' ? rule.Source.Lookup.MatchValue.Field : rule.TargetField;
          break;
        case 'prompt':
          base.SourceKind = 'prompt';
          base.PromptID = rule.Source.Prompt.PromptID;
          break;
        default:
          return;
      }
      out.push(base);
    });
    return out;
  }

  private async loadTemplatesAsync(): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.provider);
      const res = await rv.RunView<LoadedTemplateRecord>(
        {
          EntityName: 'MJ: Record Processes',
          ExtraFilter: `EntityID='${EscapeSQLString(this.entity.ID)}' AND WorkType='FieldRules' AND Status='Active'`,
          Fields: ['ID', 'Name', 'Description', 'Configuration'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        },
        this.currentUser ?? undefined,
      );
      if (!res.Success || !Array.isArray(res.Results)) return;

      this.loadedTemplates.Clear();
      const options: BulkEditStudioTemplateOption[] = [];
      for (const row of res.Results) {
        this.loadedTemplates.Set(row.ID, row);
        const summary = this.summarizeTemplateConfig(row.Configuration);
        options.push({
          ID: row.ID,
          Name: row.Name,
          Description: row.Description ?? undefined,
          ScopeLabel: 'Process',
          RuleSummary: summary.Summary,
          RulesCount: summary.Count,
        });
      }
      this.updateState({ Templates: options });
    } catch {
      // Non-fatal: template picker simply remains empty if user cannot read Record Processes
    }
  }

  private summarizeTemplateConfig(configJson: string | null): { Summary: string; Count: number } {
    if (!configJson) return { Summary: '', Count: 0 };
    try {
      const parsed = JSON.parse(configJson) as { Rules?: FieldRule[]; RuleSet?: FieldRuleSet; ruleSet?: FieldRuleSet };
      const rules = Array.isArray(parsed.Rules) ? parsed.Rules : ((parsed.RuleSet ?? parsed.ruleSet)?.Rules ?? []);
      const names = rules.map((r) => r.TargetField).slice(0, 3);
      return {
        Summary: names.length > 0 ? `Updates ${names.join(', ')}${rules.length > 3 ? '…' : ''}` : '',
        Count: rules.length,
      };
    } catch {
      return { Summary: '', Count: 0 };
    }
  }

  private async loadPromptHistoryAsync(): Promise<void> {
    try {
      const key = `${PROMPT_HISTORY_SETTING_PREFIX}${this.entity.Name}`;
      const raw = UserInfoEngine.Instance.GetSetting(key);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const items = parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_PROMPT_HISTORY_ITEMS);
        this.updateState({ Ai: { ...this.state.Ai, History: items } });
      }
    } catch {
      // User settings may be unavailable in restricted sessions
    }
  }

  private recordPromptHistoryLocal(prompt: string): string[] {
    const deduped = [prompt, ...this.state.Ai.History.filter((h) => h.toLowerCase() !== prompt.toLowerCase())];
    return deduped.slice(0, MAX_PROMPT_HISTORY_ITEMS);
  }

  private async persistPromptHistoryAsync(history: readonly string[]): Promise<void> {
    try {
      const key = `${PROMPT_HISTORY_SETTING_PREFIX}${this.entity.Name}`;
      await UserInfoEngine.Instance.SetSetting(key, JSON.stringify(history));
    } catch {
      // Non-fatal in read-only/test environments
    }
  }

  private updateState(patch: Partial<BulkEditStudioViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /** Helper confirming whether two template IDs match across SQL Server/PostgreSQL UUID casing. */
  public IsActiveTemplate(templateId: string): boolean {
    return Boolean(this.activeTemplateId && UUIDsEqual(this.activeTemplateId, templateId));
  }
}
