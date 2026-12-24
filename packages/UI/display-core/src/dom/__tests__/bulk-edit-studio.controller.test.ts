// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import {
  CreateDefaultBulkEditDraftRule,
  DraftRequiresDryRunPreview,
  FilterBulkEditPreviewGroups,
  FormatRecordKeyDisplay,
  GroupBulkEditPreviewByRecord,
  type BulkEditStudioDiffItem,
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

  it('groups 3 records x 2 fields into 3 record cards with human names, nested diffs, and record-level filter counts', () => {
    const items: BulkEditStudioDiffItem[] = [
      { RecordKey: 'ID|ef2ac8eb', RecordDisplayName: 'Jarek Ledoux', FieldName: 'MiddleName', FieldDisplayName: 'Middle Name', OldValue: null, NewValue: 'Roberto', Status: 'ready' },
      { RecordKey: 'ID|ef2ac8eb', RecordDisplayName: 'Jarek Ledoux', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'Ledoux', NewValue: 'Ledoux-Y', Status: 'ready' },
      { RecordKey: 'ID|8a1c3f11', RecordDisplayName: 'Quinn Chen', FieldName: 'MiddleName', FieldDisplayName: 'Middle Name', OldValue: '', NewValue: 'Roberto', Status: 'ready' },
      { RecordKey: 'ID|8a1c3f11', RecordDisplayName: 'Quinn Chen', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'Chen', NewValue: 'Chen-Y', Status: 'ready' },
      { RecordKey: 'ID|5d902b44', RecordDisplayName: 'Dario Aguilar-Prado', FieldName: 'MiddleName', FieldDisplayName: 'Middle Name', OldValue: null, NewValue: 'Roberto', Status: 'ready' },
      { RecordKey: 'ID|5d902b44', RecordDisplayName: 'Dario Aguilar-Prado', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'Aguilar-Prado', NewValue: 'Aguilar-Prado-Y', Status: 'ready' },
    ];

    // Pure L0 grouping invariant
    const summary = GroupBulkEditPreviewByRecord(items);
    expect(summary.AllRecords).toBe(3);
    expect(summary.ChangedRecords).toBe(3);
    expect(summary.ErrorRecords).toBe(0);
    expect(summary.UnchangedRecords).toBe(0);
    expect(summary.TotalFieldChanges).toBe(6);
    expect(summary.Groups.map((g) => g.RecordDisplayName)).toEqual([
      'Jarek Ledoux',
      'Quinn Chen',
      'Dario Aguilar-Prado',
    ]);

    // L1 DOM rendering invariant: 3 cards (NOT 6!), 2 field rows per card, ZERO raw ID| keys in visible text
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJBulkEditStudioController({
      Container: host,
      State: makeState({
        Mode: 'rules',
        SelectedCount: 3,
        Preview: {
          IsLoading: false,
          IsStale: false,
          HasCompletedPreview: true,
          ChangedRecordCount: 3,
          TotalRecordCount: 3,
          TotalFieldUpdates: 6,
          ErrorCount: 0,
          PreviewSampled: false,
          PreviewedRecordCount: 3,
          Items: items,
          ValidationErrors: [],
          Warnings: [],
        },
      }),
    });

    const cards = host.querySelectorAll('.mj-bes-rec-card');
    expect(cards.length).toBe(3);
    expect(host.querySelectorAll('.mj-bes-rec-change-row').length).toBe(6);
    expect(host.querySelector('.mj-bes-diff-summary')?.textContent).toContain('6 field changes across 3 records');

    const pillTexts = Array.from(host.querySelectorAll('.mj-bes-pill')).map((el) => el.textContent);
    expect(pillTexts).toEqual(['All (3)', 'Changed (3)', 'Errors (0)', 'Unchanged (0)']);

    const names = Array.from(host.querySelectorAll('[data-testid="bulk-edit-preview-record-pill"]')).map((el) => el.textContent);
    expect(names).toEqual(['Jarek Ledoux', 'Quinn Chen', 'Dario Aguilar-Prado']);
    expect(host.querySelector('.mj-bes-diff-list')?.textContent).not.toContain('ID|ef2ac8eb');
    expect((cards[0]?.querySelector('[data-testid="bulk-edit-preview-record-pill"]') as HTMLElement)?.title).toBe('ID: ef2ac8eb');
    expect(cards[0]?.querySelector('.mj-bes-rec-badge')?.textContent).toBe('✓ 2 changes');

    ctrl.Destroy();
  });

  it('computes aggregate record status priority (error > ready > skipped > unchanged) and renders sampled banner', () => {
    const mixed: BulkEditStudioDiffItem[] = [
      { RecordKey: 'ID|1', RecordDisplayName: 'Alice', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'A', NewValue: 'A-Y', Status: 'ready' },
      { RecordKey: 'ID|1', RecordDisplayName: 'Alice', FieldName: 'Status', FieldDisplayName: 'Status', OldValue: 'Lead', NewValue: null, Status: 'error', Message: 'Invalid value' },
      { RecordKey: 'ID|2', RecordDisplayName: 'Bob', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'B', NewValue: 'B', Status: 'skipped', Message: 'Condition false' },
      { RecordKey: 'ID|3', RecordDisplayName: 'Cara', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'C', NewValue: 'C', Status: 'unchanged' },
    ];
    const summary = GroupBulkEditPreviewByRecord(mixed, new Map([['lastname', 'Family Name']]));
    expect(summary.AllRecords).toBe(3);
    expect(summary.ErrorRecords).toBe(1);
    expect(summary.ChangedRecords).toBe(0);
    expect(summary.UnchangedRecords).toBe(2);
    expect(summary.Groups[0]?.Status).toBe('error');
    expect(summary.Groups[0]?.Changes[0]?.FieldDisplayName).toBe('Family Name');
    expect(summary.Groups[1]?.Status).toBe('skipped');
    expect(summary.Groups[2]?.Status).toBe('unchanged');
    expect(FilterBulkEditPreviewGroups(summary.Groups, 'errors').length).toBe(1);
    expect(FilterBulkEditPreviewGroups(summary.Groups, 'unchanged').length).toBe(2);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJBulkEditStudioController({
      Container: host,
      State: makeState({
        Mode: 'rules',
        SelectedCount: 5000,
        Preview: {
          IsLoading: false,
          IsStale: false,
          HasCompletedPreview: true,
          ChangedRecordCount: 50,
          TotalRecordCount: 5000,
          TotalFieldUpdates: 100,
          ErrorCount: 0,
          PreviewSampled: true,
          PreviewedRecordCount: 50,
          Items: [
            { RecordKey: 'ID|1', RecordDisplayName: 'Alice', FieldName: 'LastName', FieldDisplayName: 'Last Name', OldValue: 'A', NewValue: 'A-Y', Status: 'ready' },
          ],
          ValidationErrors: [],
          Warnings: [],
        },
      }),
    });

    expect(host.querySelector('.mj-bes-diff-summary--sampled')?.textContent).toContain(
      'Showing first 50 of 5,000 records — all 5,000 will be updated on Apply',
    );
    expect(host.querySelector('.mj-bes-action--primary')?.textContent).toContain('Apply to All 5,000 Record(s)');
    ctrl.Destroy();
  });

  it('FormatRecordKeyDisplay formats human names, single UUIDs (short-SHA), non-UUID PKs, and composite PKs cleanly', () => {
    const human = FormatRecordKeyDisplay('Jarek Ledoux', 'ID|EF2AC8EB-D54D-5225-B884-0004DE978652');
    expect(human).toEqual({
      Label: 'Jarek Ledoux',
      IsAbbreviatedKey: false,
      FullKeyTooltip: 'ID: EF2AC8EB-D54D-5225-B884-0004DE978652',
    });

    const singleUuid = FormatRecordKeyDisplay('ID|EF2AC8EB-D54D-5225-B884-0004DE978652', 'ID|EF2AC8EB-D54D-5225-B884-0004DE978652');
    expect(singleUuid).toEqual({
      Label: '#ef2ac8eb',
      IsAbbreviatedKey: true,
      FullKeyTooltip: 'ID: EF2AC8EB-D54D-5225-B884-0004DE978652',
    });

    const bareUuid = FormatRecordKeyDisplay('', 'EF2AC8EB-D54D-5225-B884-0004DE978652');
    expect(bareUuid.Label).toBe('#ef2ac8eb');
    expect(bareUuid.IsAbbreviatedKey).toBe(true);

    const singleInt = FormatRecordKeyDisplay('', 'ID|4281');
    expect(singleInt).toEqual({
      Label: '#4281',
      IsAbbreviatedKey: true,
      FullKeyTooltip: 'ID: 4281',
    });

    const composite = FormatRecordKeyDisplay(
      '',
      'OrgID|EF2AC8EB-D54D-5225-B884-0004DE978652||PersonID|4FF5A9B0-1234-5678-90AB-CDEF12345678',
    );
    expect(composite).toEqual({
      Label: 'OrgID: ef2ac8eb · PersonID: 4ff5a9b0',
      IsAbbreviatedKey: true,
      FullKeyTooltip: 'OrgID: EF2AC8EB-D54D-5225-B884-0004DE978652 · PersonID: 4FF5A9B0-1234-5678-90AB-CDEF12345678',
    });
  });
});
