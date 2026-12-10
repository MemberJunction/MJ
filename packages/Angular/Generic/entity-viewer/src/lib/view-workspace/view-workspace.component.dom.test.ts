import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Component } from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { createFakeProvider, renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import {
  BaseRecordDrawerDriver,
  RECORD_DRAWER_DRIVER_KEY,
} from '../entity-record-detail-panel/record-drawer-driver';
import {
  CancelDataExplorerLayoutPrefs,
  DATA_EXPLORER_LAYOUT_PREFS_KEY,
} from '@memberjunction/viewing-core';
import { ViewWorkspaceComponent } from './view-workspace.component';

@Component({
  standalone: true,
  template: `<div class="custom-drawer-driver">{{ Record?.['Name'] }}</div>`,
})
class MockRecordDrawerDriverComponent extends BaseRecordDrawerDriver {}

function makeEntity(): EntityInfo {
  const e = new EntityInfo({
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Contacts',
    DisplayName: 'Contacts',
    Fields: [
      { ID: 'f-id', EntityID: '11111111-1111-1111-1111-111111111111', Sequence: 1, Name: 'ID', Entity: 'Contacts', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: true },
      { ID: 'f-name', EntityID: '11111111-1111-1111-1111-111111111111', Sequence: 2, Name: 'Name', Entity: 'Contacts', Type: 'nvarchar', DefaultInView: true, IsNameField: true },
      { ID: 'f-status', EntityID: '11111111-1111-1111-1111-111111111111', Sequence: 3, Name: 'Status', Entity: 'Contacts', Type: 'nvarchar', DefaultInView: true },
      { ID: 'f-desc', EntityID: '11111111-1111-1111-1111-111111111111', Sequence: 4, Name: 'Description', Entity: 'Contacts', Type: 'nvarchar', DefaultInView: false },
      { ID: 'f-upd', EntityID: '11111111-1111-1111-1111-111111111111', Sequence: 5, Name: '__mj_UpdatedAt', Entity: 'Contacts', Type: 'datetimeoffset', DefaultInView: false },
    ],
  });
  Object.defineProperties(e, {
    DisplayNamePlural: { value: 'Contacts', configurable: true },
    Icon: { value: 'fa-solid fa-users', configurable: true },
  });
  return e;
}

describe('ViewWorkspaceComponent (DOM)', () => {
  let settingsStore: Map<string, string>;

  beforeEach(() => {
    vi.useFakeTimers();
    settingsStore = new Map<string, string>();
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = (k: string) => settingsStore.get(k);
    mockEngine.SetSetting = async (k: string, v: string) => {
      settingsStore.set(k, v);
      return true;
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);
  });

  afterEach(() => {
    CancelDataExplorerLayoutPrefs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads persisted density & detailWidth from UserInfoEngine and updates InnerViewerConfig', () => {
    settingsStore.set(
      DATA_EXPLORER_LAYOUT_PREFS_KEY,
      JSON.stringify({
        version: 1,
        navWidth: 300,
        navCollapsed: false,
        detailWidth: 510,
        density: 'spacious',
      })
    );

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: makeEntity(), Provider: createFakeProvider() },
    });

    const comp = f.componentInstance as ViewWorkspaceComponent;
    expect(comp.Density).toBe('spacious');
    expect(comp.DetailWidth).toBe(510);
    expect(comp.InnerViewerConfig.gridRowHeight).toBe(52);
  });

  it('switches grid density via toolbar pill buttons and persists debounced layout settings to UserInfoEngine', async () => {
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: makeEntity(), Density: 'comfortable', Provider: createFakeProvider() },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const densityChanges = capture(comp.DensityChange);

    const compactBtn = query(f, '[data-density="compact"]') as HTMLButtonElement;
    expect(compactBtn).not.toBeNull();
    compactBtn.click();
    f.detectChanges(false);

    expect(comp.Density).toBe('compact');
    expect(comp.InnerViewerConfig.gridRowHeight).toBe(28);
    expect(densityChanges).toEqual(['compact']);

    await vi.advanceTimersByTimeAsync(450);
    const saved = JSON.parse(settingsStore.get(DATA_EXPLORER_LAYOUT_PREFS_KEY) ?? '{}');
    expect(saved.density).toBe('compact');
  });

  it('renders <mj-split-pane> drawer and resolves ClassFactory BaseRecordDrawerDriver with fallback', async () => {
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockReturnValue({
      SubClass: MockRecordDrawerDriverComponent,
    } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntity(),
        Provider: createFakeProvider(),
        EnableDetailDrawer: true,
        DetailPanelOpen: true,
        SelectedRecord: { ID: '1', Name: 'Ada Lovelace' },
      },
    });
    await Promise.resolve();
    f.detectChanges(false);

    expect(query(f, 'mj-split-pane')).not.toBeNull();
    expect(query(f, '.custom-drawer-driver')?.textContent).toContain('Ada Lovelace');
  });

  it('exposes optional Save as List and New Record toolbar action buttons via Resource parity inputs', () => {
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntity(),
        Provider: createFakeProvider(),
        SelectedView: { ID: 'view-1', Name: 'All Contacts' } as ViewWorkspaceComponent['CurrentViewEntity'],
        ShowSaveAsListButton: true,
        ShowNewInStandardFormButton: true,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;

    const saveAsListSpy = capture(comp.SaveAsListRequested);
    const newStdSpy = capture(comp.CreateNewRecordInStandardFormRequested);

    const listBtn = query(f, '[data-workspace-action="save-as-list"]') as HTMLButtonElement;
    const newBtn = query(f, '[data-workspace-action="new-standard-form"]') as HTMLButtonElement;
    expect(listBtn).not.toBeNull();
    expect(newBtn).not.toBeNull();

    listBtn.click();
    newBtn.click();
    expect(saveAsListSpy.length).toBe(1);
    expect(newStdSpy.length).toBe(1);
    expect(queryAll(f, '.workspace-density-group button').length).toBe(3);
  });

  it('handles Just Ask AddColumns, RemoveColumns, ClearFilter, OrderBy, and Chart/Pivot GroupBy while preserving existing filters', () => {
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntity(),
        Provider: createFakeProvider(),
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;

    // 1. Apply an active Smart Filter
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'active contacts',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      UserExplanation: 'Filtered to Active contacts.',
    });
    expect(comp.OverrideWhereClauseForViewer).toBe("Status = 'Active'");

    // 2. Add Description column without changing filter — MUST preserve existing filter and existing visible columns
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'add the Description column',
      WhereClause: '',
      HasWhereClauseChange: false,
      AddColumns: ['Description'],
      UserExplanation: 'Added the Description column.',
    });
    expect(comp.OverrideWhereClauseForViewer).toBe("Status = 'Active'");
    expect(comp.LastJustAskExplanation).toBe('Added the Description column.');
    expect(comp.CurrentJustAskColumns).toContain('Name');
    expect(comp.CurrentJustAskColumns).toContain('Description');

    // 3. Hide ID column and sort newest first — keeps Description visible, hides ID, updates sortSettings
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'hide the ID column and sort newest first',
      WhereClause: '',
      HasWhereClauseChange: false,
      RemoveColumns: ['ID'],
      OrderBy: '__mj_UpdatedAt DESC',
      UserExplanation: 'Hid ID and sorted newest first.',
    });
    expect(comp.CurrentJustAskColumns).not.toContain('ID');
    expect(comp.CurrentJustAskColumns).toContain('Description');
    expect(comp.CurrentGridState?.sortSettings).toEqual([{ field: '__mj_UpdatedAt', dir: 'desc' }]);
    expect(comp.OverrideWhereClauseForViewer).toBe("Status = 'Active'");

    // 4. Clear filters explicitly clears DraftSmartFilterPreview and sets SupersededCustomOrSmartFilter
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'clear all filters',
      WhereClause: '',
      HasWhereClauseChange: true,
      ClearFilter: true,
      UserExplanation: 'Cleared all filters.',
    });
    expect(comp.DraftSmartFilterPreview).toBeNull();
    expect(comp.SupersededCustomOrSmartFilter).toBe(true);
    expect(comp.OverrideWhereClauseForViewer).toBe('');

    // 5. Switch to Chart grouped by Status routes categoryField config patch to inner viewer
    const selectSpy = vi.spyOn(comp['entityViewerRef']!, 'SelectViewTypeByName').mockReturnValue(true);
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'switch to a chart grouped by Status',
      WhereClause: '',
      HasWhereClauseChange: false,
      ViewTypeName: 'Chart',
      GroupByField: 'Status',
      UserExplanation: 'Switched to Chart grouped by Status.',
    });
    expect(selectSpy).toHaveBeenCalledWith('Chart', { categoryField: 'Status' });

    // 6. Translucent overlay remains visible during LLM round-trip
    comp.OnJustAskGeneratingChanged(true);
    f.detectChanges(false);
    expect(comp.IsJustAskUpdating).toBe(true);
    expect(query(f, '[data-workspace-updating-overlay]')).not.toBeNull();
    comp.OnJustAskGeneratingChanged(false);
    f.detectChanges(false);
    expect(comp.IsJustAskUpdating).toBe(false);
  });
});
