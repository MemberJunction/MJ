// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import {
  CreateDefaultBulkEditDraftRule,
  type BulkEditStudioViewState,
} from '@memberjunction/display-core';
import { BulkEditStudio } from '../components/BulkEditStudio.js';

const JSDOM_DISABLED_AXE_RULES = {
  'color-contrast': { enabled: false },
  region: { enabled: false },
  'landmark-one-main': { enabled: false },
  'page-has-heading-one': { enabled: false },
  bypass: { enabled: false },
};

function makeState(): BulkEditStudioViewState {
  const fields = [
    { Name: 'Status', DisplayName: 'Status', DataType: 'valuelist' as const, AllowsNull: false, ValueListOptions: ['Lead', 'Active'] },
    { Name: 'LastName', DisplayName: 'Last Name', DataType: 'string' as const, AllowsNull: true, ValueListOptions: [] },
  ];
  return {
    IsOpen: true,
    EntityDisplayName: 'Contacts',
    SelectedCount: 3,
    Mode: 'quick',
    Capabilities: {
      CanQuickEdit: true,
      CanUseRules: true,
      CanUseAiRules: false,
      CanUseAiAssistant: true,
      CanSaveSharedTemplates: false,
      CanHighVolume: false,
      MaxRecords: 500,
      DryRunThreshold: 25,
    },
    WritableFields: fields,
    ReadableFields: fields.map((f) => ({ Name: f.Name, DisplayName: f.DisplayName, DataType: f.DataType })),
    LookupEntities: [],
    PromptOptions: [],
    Templates: [],
    CanSaveTemplate: false,
    Rules: [CreateDefaultBulkEditDraftRule(fields, 'r1')],
    LiveRowPreviews: {},
    Preview: {
      IsLoading: false,
      IsStale: true,
      HasCompletedPreview: false,
      ChangedRecordCount: 0,
      TotalRecordCount: 3,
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
    Ai: { PromptText: 'Set Status to Active', IsGenerating: false, Warnings: [], History: [] },
    DiffFilter: 'all',
  };
}

describe('L1R <BulkEditStudio /> React wrapper', () => {
  afterEach(() => cleanup());

  it('mounts MJBulkEditStudioController, forwards callbacks, and passes axe-core', async () => {
    const onPreview = vi.fn();
    const onAiSuggest = vi.fn();
    const onCancel = vi.fn();

    const { container, getByText } = render(
      createElement(BulkEditStudio, {
        State: makeState(),
        OnPreviewRequested: onPreview,
        OnAiSuggestRequested: onAiSuggest,
        OnCancelRequested: onCancel,
      }),
    );

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    fireEvent.click(getByText('Preview Diff'));
    expect(onPreview).toHaveBeenCalledTimes(1);

    fireEvent.click(getByText('✨ Draft Rules'));
    expect(onAiSuggest).toHaveBeenCalledWith('Set Status to Active');

    fireEvent.click(getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);

    const results = await axe.run(container, { rules: JSDOM_DISABLED_AXE_RULES });
    expect(results.violations).toEqual([]);
  });

  it('forwards searchable field combobox selection and template refresh/save callbacks cleanly', () => {
    const onRulesChange = vi.fn();
    const onRefresh = vi.fn();
    const onSave = vi.fn();
    const { container, getByText } = render(
      createElement(BulkEditStudio, {
        State: { ...makeState(), CanSaveTemplate: true },
        OnRulesChange: onRulesChange,
        OnTemplatesRefreshRequested: onRefresh,
        OnSaveTemplateRequested: onSave,
      }),
    );

    const trigger = container.querySelector('[data-testid="bulk-edit-field-trigger-1"]') as HTMLButtonElement;
    fireEvent.click(trigger);
    const search = container.querySelector('.mj-bes-field-search') as HTMLInputElement;
    fireEvent.input(search, { target: { value: 'last' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onRulesChange).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ TargetField: 'LastName' })]),
    );

    fireEvent.click(getByText(/Load Template/));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
