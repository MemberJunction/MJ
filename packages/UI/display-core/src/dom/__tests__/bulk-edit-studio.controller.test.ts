// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import {
  CreateDefaultBulkEditDraftRule,
  DraftRequiresDryRunPreview,
  type BulkEditStudioViewState,
} from '../../engines/bulk-edit-studio.engine.js';
import { MJBulkEditStudioController } from '../bulk-edit-studio.controller.js';

const JSDOM_DISABLED_AXE_RULES = {
  'color-contrast': { enabled: false },
  region: { enabled: false },
  'landmark-one-main': { enabled: false },
  'page-has-heading-one': { enabled: false },
  bypass: { enabled: false },
};

function makeState(overrides: Partial<BulkEditStudioViewState> = {}): BulkEditStudioViewState {
  const fields = [
    { Name: 'Status', DisplayName: 'Status', DataType: 'valuelist' as const, AllowsNull: false, ValueListOptions: ['Lead', 'Active', 'VIP'] },
    { Name: 'LastName', DisplayName: 'Last Name', DataType: 'string' as const, AllowsNull: true, ValueListOptions: [] },
    { Name: 'FollowUpDate', DisplayName: 'Follow-Up Date', DataType: 'date' as const, AllowsNull: true, ValueListOptions: [] },
  ];
  return {
    IsOpen: true,
    EntityDisplayName: 'Contacts',
    SelectedCount: 5,
    Mode: 'quick',
    Capabilities: {
      CanQuickEdit: true,
      CanUseRules: true,
      CanUseAiRules: true,
      CanUseAiAssistant: true,
      CanSaveSharedTemplates: true,
      CanHighVolume: false,
      MaxRecords: 500,
      DryRunThreshold: 25,
    },
    WritableFields: fields,
    ReadableFields: fields.map((f) => ({ Name: f.Name, DisplayName: f.DisplayName, DataType: f.DataType })),
    LookupEntities: [{ Name: 'Accounts', DisplayName: 'Accounts', Fields: [{ Name: 'ID', DisplayName: 'ID' }, { Name: 'Name', DisplayName: 'Name' }] }],
    PromptOptions: [{ ID: 'prompt-1', Name: 'Executive Brief', EstimatedCostPerRowUsd: 0.002 }],
    Templates: [{ ID: 'tpl-1', Name: 'Q1 Renewal Follow-Up', ScopeLabel: 'Process', RuleSummary: 'Status = Active', RulesCount: 1 }],
    CanSaveTemplate: true,
    Rules: [CreateDefaultBulkEditDraftRule(fields, 'r1')],
    LiveRowPreviews: {},
    Preview: {
      IsLoading: false,
      IsStale: true,
      HasCompletedPreview: false,
      ChangedRecordCount: 0,
      TotalRecordCount: 5,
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
    ...overrides,
  };
}

describe('MJBulkEditStudioController (L1 Pure DOM + WCAG 2.1 AA Light/Dark)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Quick Edit mode, promotes to Power Rules, adds fields, and opens templates popover', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRulesChange = vi.fn();
    const onModeChange = vi.fn();
    const onTemplateSelected = vi.fn();

    const ctrl = new MJBulkEditStudioController({
      Container: host,
      State: makeState(),
      OnRulesChange: onRulesChange,
      OnModeChange: onModeChange,
      OnTemplateSelected: onTemplateSelected,
    });

    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.textContent).toContain('Bulk Edit Studio');
    expect(host.textContent).toContain('5 Selected Contacts');

    // Add second field rule
    const addBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('+ Add Field'));
    addBtn?.click();
    expect(onRulesChange).toHaveBeenCalledTimes(1);
    expect(onRulesChange.mock.calls[0][0]).toHaveLength(2);

    // Promote to Power Rules via fx button
    const fxBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'fx');
    fxBtn?.click();
    expect(onModeChange).toHaveBeenCalledWith('rules');

    // Open Template Popover & pick template
    const loadTplBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Load Template'));
    loadTplBtn?.click();
    const tplItem = host.querySelector('[role="menuitem"]') as HTMLButtonElement | null;
    expect(tplItem?.textContent).toContain('Q1 Renewal Follow-Up');
    tplItem?.click();
    expect(onTemplateSelected).toHaveBeenCalledWith('tpl-1');

    ctrl.Destroy();
  });

  it('enforces mandatory Dry-Run Preview for formula rules and enables Apply once preview is fresh', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const state = makeState({
      Mode: 'rules',
      Rules: [{
        Id: 'r1',
        TargetField: 'LastName',
        SourceKind: 'formula',
        StaticValue: '',
        SourceField: 'LastName',
        FormulaExpression: "fields.LastName + '-y'",
        LookupEntity: '',
        LookupMatchField: '',
        LookupMatchValueField: '',
        LookupReturnField: '',
        PromptID: '',
        Condition: '',
      }],
    });
    expect(DraftRequiresDryRunPreview(state.Rules, 5, state.Capabilities)).toBe(true);

    const ctrl = new MJBulkEditStudioController({ Container: host, State: state });
    const applyBefore = host.querySelector('.mj-bes-action--primary') as HTMLButtonElement;
    expect(applyBefore.disabled).toBe(true);

    ctrl.Update({
      State: {
        ...state,
        Preview: {
          ...state.Preview,
          IsStale: false,
          HasCompletedPreview: true,
          ChangedRecordCount: 5,
          TotalFieldUpdates: 5,
          Items: [{
            RecordKey: 'ID|1',
            RecordDisplayName: 'Maya Chen',
            FieldName: 'LastName',
            FieldDisplayName: 'Last Name',
            OldValue: 'Chen',
            NewValue: 'Chen-y',
            Status: 'ready',
          }],
        },
      },
    });
    const applyAfter = host.querySelector('.mj-bes-action--primary') as HTMLButtonElement;
    expect(applyAfter.disabled).toBe(false);
    expect(applyAfter.textContent).toContain('Apply 5 Changes to 5 Record(s)');
    ctrl.Destroy();
  });

  it('passes axe-core with zero violations in both Light and Dark themes', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const powerState = makeState({
      Mode: 'rules',
      Rules: [{
        Id: 'r1',
        TargetField: 'LastName',
        SourceKind: 'formula',
        StaticValue: '',
        SourceField: 'LastName',
        FormulaExpression: "fields.LastName + '-y'",
        LookupEntity: '',
        LookupMatchField: '',
        LookupMatchValueField: '',
        LookupReturnField: '',
        PromptID: '',
        Condition: "Status === 'Lead'",
      }],
      LiveRowPreviews: {
        r1: { RuleId: 'r1', RecordLabel: 'Maya Chen', OldValue: 'Chen', NewValue: 'Chen-y', Skipped: false },
      },
      Preview: {
        IsLoading: false,
        IsStale: false,
        HasCompletedPreview: true,
        ChangedRecordCount: 1,
        TotalRecordCount: 5,
        TotalFieldUpdates: 1,
        ErrorCount: 0,
        Items: [{
          RecordKey: 'ID|1',
          RecordDisplayName: 'Maya Chen',
          FieldName: 'LastName',
          FieldDisplayName: 'Last Name',
          OldValue: 'Chen',
          NewValue: 'Chen-y',
          Status: 'ready',
        }],
        ValidationErrors: [],
        Warnings: [],
      },
    });

    const ctrl = new MJBulkEditStudioController({ Container: host, State: powerState });

    document.documentElement.setAttribute('data-theme', 'light');
    const lightRes = await axe.run(host, { rules: JSDOM_DISABLED_AXE_RULES });
    expect(lightRes.violations).toEqual([]);

    document.documentElement.setAttribute('data-theme', 'dark');
    const darkRes = await axe.run(host, { rules: JSDOM_DISABLED_AXE_RULES });
    expect(darkRes.violations).toEqual([]);

    ctrl.Destroy();
  });
});
