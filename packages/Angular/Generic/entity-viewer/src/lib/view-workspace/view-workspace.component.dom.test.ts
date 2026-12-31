import { ViewSelectorComponent, type ViewListItem } from '../view-selector/view-selector.component';
import { WorkspaceAgent } from '../agent/view-agent';
import { AgentComponentDirectory } from '@memberjunction/ui-primitives-core/angular';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Component } from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { MJUserViewEntityExtended, MJViewTypeEntity } from '@memberjunction/core-entities';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import { ViewTypeEngine } from '../view-types';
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
  GRID_DENSITY_ROW_HEIGHT,
} from '@memberjunction/viewing-core';
import { WORKSPACE_FAVORITE_VIEWS_SETTING_KEY } from './pinned-views.helper';
import { ViewWorkspaceComponent, type WorkspaceFavoriteViewToggledEvent } from './view-workspace.component';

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

  it('registers the inner viewer beneath its workspace and drops both on destroy', async () => {
    const fixture = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: makeEntity(), Provider: createFakeProvider(), FilterText: 'private search' }
    });
    const directory = fixture.debugElement.injector.get(AgentComponentDirectory);
    const result = await directory.Dispatch({ operation: 'describe' });
    const entries = result.Data?.Components;
    if (!Array.isArray(entries)) throw new Error('Expected a component directory');
    const workspace = entries.find(entry => entry.Type === 'viewWorkspace');
    expect(workspace?.ID).toBeTruthy();
    expect(entries.find(entry => entry.Type === 'entityViewer')?.ParentID).toBe(workspace.ID);
    const state = await directory.Dispatch({ operation: 'inspect', component: workspace.ID });
    expect(state.Success).toBe(true);
    expect(JSON.stringify(state)).not.toContain('private search');
    fixture.destroy();
    expect((await directory.Dispatch({ operation: 'describe' })).Data?.Components).toEqual([]);
  });

  it('opens the Excel export dialog from the view selector when the unified Grid resolves', async () => {
    vi.spyOn(ViewSelectorComponent.prototype, 'LoadViews').mockResolvedValue(undefined);
    const fixture = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: makeEntity(), Provider: createFakeProvider() },
    });
    const workspace = fixture.componentInstance;
    const viewer = workspace.InnerEntityViewerRef!;
    const grid = new GridViewType();
    viewer.ActiveDynamicOption = {
      key: grid.Name, label: grid.DisplayName, icon: grid.Icon, mode: null,
      descriptor: grid, isDynamic: true, viewTypeId: 'grid',
    };
    const rows = [{ ID: '1', Name: 'Ada' }];
    const fetchRows = vi.spyOn(viewer, 'FetchAllRowsForExport').mockResolvedValue(rows);
    viewer.ActiveViewTypeResolved.emit();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const button = host.querySelector<HTMLButtonElement>('.vs-export-btn');
    expect(button).toBeTruthy();
    button!.click();
    await Promise.resolve();
    expect(fetchRows).toHaveBeenCalledOnce();
    expect(workspace.ShowExportDialog).toBe(true);
    expect(workspace.ExportDialogConfig).toMatchObject({
      data: rows, defaultFormat: 'excel', availableFormats: ['excel', 'csv', 'json'],
    });
  });

  it('pages only permitted saved views and rejects switching while drafts or saves are pending', async () => {
    // Prevent the selector's asynchronous engine refresh replacing these controlled access lists.
    vi.spyOn(ViewSelectorComponent.prototype, 'LoadViews').mockResolvedValue(undefined);
    const entity = makeEntity();
    const fixture = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule], inputs: { Entity: entity, Provider: createFakeProvider() }
    });
    const workspace = fixture.componentInstance;
    const selector = fixture.debugElement.query(node => node.providerTokens.includes(ViewSelectorComponent))
      .injector.get(ViewSelectorComponent);
    const item = (index: number, readable = true, entityID = entity.ID): ViewListItem => ({
      id: '22222222-2222-4222-8222-' + String(index).padStart(12, '0'), name: 'View ' + index,
      isOwned: false, isShared: true, isDefault: false, userCanEdit: false,
      categoryId: null, categoryName: null,
      entity: { EntityID: entityID, UserCanView: readable, WhereClause: 'private' } as MJUserViewEntityExtended
    });
    selector.IsLoading = false;
    selector.MyViews = [];
    selector.SharedViews = [...Array.from({ length: 16 }, (_, i) => item(i)),
      item(16, false), item(17, true, '33333333-3333-4333-8333-333333333333'), item(18)];
    const actions = WorkspaceAgent(workspace, () => selector).Actions();
    const list = actions.find(a => a.Name === 'listSavedViews')!;
    const select = actions.find(a => a.Name === 'switchView')!;
    expect(list.Available?.()).toBe(true);
    expect((await list.Execute({ offset: 16 })).Data).toEqual({
      savedViews: [{ id: item(18).id, name: 'View 18', selected: false }], nextOffset: null
    });
    expect((await list.Execute({ offset: 17 })).Success).toBe(false);
    selector.SharedViews = selector.SharedViews.slice(0, 16);
    expect(list.Available?.()).toBe(false);
    selector.IsLoading = false;
    workspace.InnerEntityViewerRef!.IsLoading = false;
    const change = vi.spyOn(selector, 'SelectView').mockImplementation(() => {});
    workspace.ViewModified = true;
    expect((await select.Execute({ view: item(1).id })).Success).toBe(false);
    workspace.ViewModified = false;
    workspace.IsSavingView = true;
    expect((await select.Execute({ view: item(1).id })).Success).toBe(false);
    expect(change).not.toHaveBeenCalled();
    workspace.IsSavingView = false;
    expect(select.Available?.()).toBe(true);
    expect(await select.Execute({ view: item(1).id })).toEqual({ Success: true });
    expect(change).toHaveBeenCalledOnce();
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
    expect(comp.InnerViewerConfig.gridDensity).toBe('spacious');
    expect(comp.InnerViewerConfig.gridShowDensitySelector).toBe(true);
    expect(comp.InnerViewerConfig.gridRowHeight).toBe(52);
  });

  it('does NOT render density buttons in the outer workspace toolbar and syncs Grid plugin density changes via OnAfterViewTypeConfigChange', async () => {
    const entity = makeEntity();
    const savedView = {
      ID: '12345678-1234-4123-8123-1234567890ab',
      EntityID: entity.ID,
      Name: 'Grid View',
      UserCanEdit: true,
    } as unknown as MJUserViewEntityExtended;
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: entity, SelectedView: savedView, Density: 'comfortable', Provider: createFakeProvider() },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const densityChanges = capture(comp.DensityChange);

    // Outer workspace toolbar must NOT contain grid density controls
    expect(query(f, '.workspace-toolbar .workspace-density-group')).toBeNull();
    expect(query(f, '.workspace-toolbar [data-density]')).toBeNull();

    // Grid plugin renderer emits configChanged with density + rowHeight -> workspace syncs without dirtying saved view
    comp.OnAfterViewTypeConfigChange({
      ViewTypeID: 'grid-type-id',
      Config: { density: 'compact', rowHeight: GRID_DENSITY_ROW_HEIGHT.compact },
      Cancel: false,
    });
    f.detectChanges(false);

    expect(comp.Density).toBe('compact');
    expect(comp.InnerViewerConfig.gridDensity).toBe('compact');
    expect(comp.InnerViewerConfig.gridRowHeight).toBe(28);
    expect(densityChanges).toEqual(['compact']);
    expect(comp.ViewModified).toBe(false);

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
    expect(query(f, '.workspace-toolbar .workspace-density-group')).toBeNull();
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

    // 5. Switch to Chart grouped by Status routes categoryField config patch to inner viewer in draft mode
    const selectSpy = vi.spyOn(comp['entityViewerRef']!, 'SelectViewTypeByName').mockReturnValue(true);
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'switch to a chart grouped by Status',
      WhereClause: '',
      HasWhereClauseChange: false,
      ViewTypeName: 'Chart',
      GroupByField: 'Status',
      UserExplanation: 'Switched to Chart grouped by Status.',
    });
    expect(selectSpy).toHaveBeenCalledWith('Chart', { categoryField: 'Status' }, { persist: false });

    // 6. Translucent overlay remains visible during LLM round-trip
    comp.OnJustAskGeneratingChanged(true);
    f.detectChanges(false);
    expect(comp.IsJustAskUpdating).toBe(true);
    expect(query(f, '[data-workspace-updating-overlay]')).not.toBeNull();
    comp.OnJustAskGeneratingChanged(false);
    f.detectChanges(false);
    expect(comp.IsJustAskUpdating).toBe(false);
  });

  it('persists all Just Ask mutations (columns, sort, SmartFilterWhereClause, ViewTypeID, viewTypeConfigs) on Quick Save, ClearFilter, Save As New, View Studio Save, and Default Layout Save', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const CHART_VIEW_TYPE_ID = '22222222-2222-2222-2222-222222222222';
    const GRID_VIEW_TYPE_ID = '33333333-3333-3333-3333-333333333333';

    type MockViewRecord = {
      ID: string;
      Name: string;
      Description: string;
      EntityID: string;
      UserID: string;
      IsShared: boolean;
      IsDefault: boolean;
      CategoryID: string | null;
      UserCanEdit: boolean;
      GridState: string | null;
      GridStateObject: Record<string, unknown> | null;
      SortState: string | null;
      SortStateObject: Array<{ field: string; direction: string }> | null;
      FilterState: string | null;
      FilterStateObject: Record<string, unknown> | null;
      SmartFilterEnabled: boolean;
      SmartFilterPrompt: string;
      SmartFilterWhereClause: string | null;
      SmartFilterExplanation: string | null;
      CustomWhereClause: boolean;
      WhereClause: string;
      AlternateBaseView: string | null;
      ViewTypeID: string | null;
      DisplayState: string | null;
      DisplayStateObject: Record<string, unknown> | null;
      ParsedDisplayState: Record<string, unknown> | null;
      CardStateObject: Record<string, unknown> | null;
      PropertiesObject: unknown[] | null;
      Columns: Array<{ Name: string; hidden?: boolean; orderIndex?: number }>;
      ViewSortInfo: Array<{ field: string; direction: string }>;
      LatestResult: { CompleteMessage: string } | null;
      Save: ReturnType<typeof vi.fn>;
    };

    function createMockView(overrides: Partial<MockViewRecord> = {}): MockViewRecord {
      const rec: MockViewRecord = {
        ID: '44444444-4444-4444-4444-444444444444',
        Name: 'My Contacts View',
        Description: 'Original desc',
        EntityID: '11111111-1111-1111-1111-111111111111',
        UserID: 'user-1',
        IsShared: false,
        IsDefault: false,
        CategoryID: null,
        UserCanEdit: true,
        GridState: null,
        GridStateObject: null,
        SortState: null,
        SortStateObject: null,
        FilterState: JSON.stringify({ logic: 'and', filters: [] }),
        FilterStateObject: { logic: 'and', filters: [] },
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        SmartFilterWhereClause: null,
        SmartFilterExplanation: null,
        CustomWhereClause: false,
        WhereClause: '',
        AlternateBaseView: null,
        ViewTypeID: GRID_VIEW_TYPE_ID,
        DisplayState: null,
        DisplayStateObject: { defaultMode: 'grid' },
        ParsedDisplayState: { defaultMode: 'grid' },
        CardStateObject: null,
        PropertiesObject: null,
        Columns: [
          { Name: 'ID', hidden: false, orderIndex: 0 },
          { Name: 'Name', hidden: false, orderIndex: 1 },
          { Name: 'Status', hidden: false, orderIndex: 2 },
        ],
        ViewSortInfo: [],
        LatestResult: null,
        Save: vi.fn().mockImplementation(async () => {
          if (rec.GridStateObject) {
            rec.GridState = JSON.stringify(rec.GridStateObject);
          }
          if (rec.SortStateObject) {
            rec.SortState = JSON.stringify(rec.SortStateObject);
          }
          if (rec.DisplayStateObject) {
            rec.DisplayState = JSON.stringify(rec.DisplayStateObject);
            rec.ParsedDisplayState = rec.DisplayStateObject;
          }
          return true;
        }),
        ...overrides,
      };
      return rec;
    }

    const createdViews: MockViewRecord[] = [];
    const fakeProvider = createFakeProvider();
    Object.assign(fakeProvider, {
      CurrentUser: { ID: 'user-1', Email: 'owner@example.com', Type: 'Owner' },
      GetEntityObject: vi.fn().mockImplementation(async () => {
        const v = createMockView({ ID: `new-view-${createdViews.length + 1}` });
        createdViews.push(v);
        return v;
      }),
    });

    const existingView = createMockView();
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntity(),
        Provider: fakeProvider,
        AutoSaveView: true,
        SelectedView: existingView as unknown as ViewWorkspaceComponent['CurrentViewEntity'],
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewerRef = comp['entityViewerRef']!;
    vi.spyOn(viewerRef, 'LoadData').mockResolvedValue();
    vi.spyOn(viewerRef, 'Refresh').mockImplementation(() => {});
    vi.spyOn(viewerRef, 'SelectViewTypeByName').mockReturnValue(true);
    vi.spyOn(viewerRef, 'ActiveViewTypeId', 'get').mockReturnValue(CHART_VIEW_TYPE_ID);
    vi.spyOn(viewerRef, 'GetActiveViewTypeConfigs').mockReturnValue([
      { viewTypeId: CHART_VIEW_TYPE_ID, config: { categoryField: 'Status' } },
    ]);

    // --- 1. Quick Save on existing view after Just Ask mutations ---
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'add Description, hide ID, sort newest first, filter to Active, chart grouped by Status',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      AddColumns: ['Description'],
      RemoveColumns: ['ID'],
      OrderBy: '__mj_UpdatedAt DESC',
      ViewTypeName: 'Chart',
      GroupByField: 'Status',
      UserExplanation: 'Updated view with Description, newest sort, Active filter, and Chart by Status.',
    });

    await comp.OnQuickSaveFromPillBar();

    expect(existingView.Save).toHaveBeenCalledTimes(1);
    const savedCols = (existingView.GridStateObject as { columnSettings: Array<{ Name: string; hidden: boolean }> }).columnSettings;
    expect(savedCols.find(c => c.Name === 'Description')?.hidden).toBe(false);
    expect(savedCols.find(c => c.Name === 'ID')?.hidden).toBe(true);
    expect(existingView.SortStateObject).toEqual([{ field: '__mj_UpdatedAt', direction: 'desc' }]);
    expect(existingView.SmartFilterEnabled).toBe(true);
    expect(existingView.SmartFilterWhereClause).toBe("Status = 'Active'");
    expect(existingView.WhereClause).toBe("Status = 'Active'");
    expect(existingView.ViewTypeID).toBe(CHART_VIEW_TYPE_ID);
    expect(
      (existingView.DisplayStateObject as { viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }> }).viewTypeConfigs
    ).toEqual([{ viewTypeId: CHART_VIEW_TYPE_ID, config: { categoryField: 'Status' } }]);

    // --- 2. Quick Save after Just Ask ClearFilter: true ---
    existingView.CustomWhereClause = true;
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'clear all filters',
      WhereClause: '',
      HasWhereClauseChange: true,
      ClearFilter: true,
      UserExplanation: 'Cleared all filters.',
    });
    await comp.OnQuickSaveFromPillBar();
    expect(existingView.Save).toHaveBeenCalledTimes(2);
    expect(existingView.SmartFilterEnabled).toBe(false);
    expect(existingView.SmartFilterPrompt).toBe('');
    expect(existingView.SmartFilterWhereClause).toBe('');
    expect(existingView.CustomWhereClause).toBe(false);
    expect(existingView.WhereClause).toBe('');
    expect(existingView.FilterState).toBe(JSON.stringify({ logic: 'and', filters: [] }));

    // --- 3. View Studio Save on existing view preserves Just Ask sort + filter + columns ---
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'filter to Active and sort by Name desc',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      OrderBy: 'Name DESC',
      UserExplanation: 'Filtered to Active and sorted by Name desc.',
    });
    comp.OnSaveViewRequested({ SaveAsNew: false });
    f.detectChanges(false);
    const panel = comp['viewConfigPanelRef']!;
    expect(panel.SortItems).toEqual([{ field: 'Name', direction: 'desc' }]);
    expect(panel.SmartFilterEnabled).toBe(true);
    expect(panel.SmartFilterPrompt).toBe('filter to Active and sort by Name desc');
    panel.OnSave();
    await Promise.resolve();
    await Promise.resolve();
    expect(existingView.Save).toHaveBeenCalledTimes(3);
    expect(existingView.SortStateObject).toEqual([{ field: 'Name', direction: 'desc' }]);
    expect(existingView.SmartFilterWhereClause).toBe("Status = 'Active'");

    // --- 4. Save As New from Default View carries all Just Ask mutations ---
    comp.SelectedView = null;
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'active contacts sorted newest first in chart by Status',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      AddColumns: ['Description'],
      OrderBy: '__mj_UpdatedAt DESC',
      ViewTypeName: 'Chart',
      GroupByField: 'Status',
      UserExplanation: 'Applied Just Ask on default view.',
    });
    comp.OnSaveAsNewFromPillBar();
    await comp.OnQuickSave({
      Name: 'Just Ask Chart View',
      Description: 'Created from default view',
      IsShared: false,
      SaveAsNew: true,
    });
    expect(createdViews).toHaveLength(1);
    const newView = createdViews[0];
    expect(newView.Save).toHaveBeenCalledTimes(1);
    expect(newView.SortStateObject).toEqual([{ field: '__mj_UpdatedAt', direction: 'desc' }]);
    expect(newView.SmartFilterWhereClause).toBe("Status = 'Active'");
    expect(newView.ViewTypeID).toBe(CHART_VIEW_TYPE_ID);
    expect(
      (newView.DisplayStateObject as { viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }> }).viewTypeConfigs
    ).toEqual([{ viewTypeId: CHART_VIEW_TYPE_ID, config: { categoryField: 'Status' } }]);

    // --- 5. Default Layout Save without filter also persists default view-type settings ---
    const saveDefaultTypeSpy = vi.spyOn(viewerRef, 'SaveDefaultViewTypeSettings').mockImplementation(() => {});
    comp.SelectedView = null;
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'add Description and sort newest first',
      WhereClause: '',
      HasWhereClauseChange: false,
      AddColumns: ['Description'],
      OrderBy: '__mj_UpdatedAt DESC',
      UserExplanation: 'Updated default columns and sort.',
    });
    await comp.OnSaveDefaultViewSettings({
      Name: '',
      Description: '',
      IsShared: false,
      SaveAsNew: false,
      Columns: [],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
    });
    expect(saveDefaultTypeSpy).toHaveBeenCalledTimes(1);
    const savedDefaultJson = settingsStore.get('default-view-setting/Contacts');
    expect(savedDefaultJson).toBeTruthy();
    const savedDefault = JSON.parse(savedDefaultJson!);
    expect(savedDefault.sortSettings).toEqual([{ field: '__mj_UpdatedAt', dir: 'desc' }]);
    expect(savedDefault.columnSettings.find((c: { Name: string }) => c.Name === 'Description')?.hidden).toBe(false);
  });

  it('syncs SelectedViewId on cold URL load, preserves matching view when Entity arrives, and handles rapid saved<->Default switching cleanly', () => {
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Provider: createFakeProvider() },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const entity = makeEntity();

    const savedView = {
      ID: 'E77F5566-979A-408F-AEA0-3B888A03560C',
      EntityID: entity.ID,
      Name: 'abc',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: "LOWER(Name) NOT LIKE '%rerank%'",
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'exclude rerank',
      SmartFilterWhereClause: "LOWER(Name) NOT LIKE '%rerank%'",
      CustomWhereClause: false,
      FilterState: null,
      GridState: JSON.stringify({
        columnSettings: [
          { ID: 'c1', Name: 'Name', hidden: false, orderIndex: 0 },
          { ID: 'c2', Name: 'Description', hidden: false, orderIndex: 1 },
        ],
        sortSettings: [{ field: 'Name', dir: 'desc' }],
      }),
      GridStateObject: {
        columnSettings: [
          { ID: 'c1', Name: 'Name', hidden: false, orderIndex: 0 },
          { ID: 'c2', Name: 'Description', hidden: false, orderIndex: 1 },
        ],
        sortSettings: [{ field: 'Name', dir: 'desc' }],
      },
      SortState: JSON.stringify([{ field: 'Name', direction: 'desc' }]),
      SortStateObject: [{ field: 'Name', direction: 'desc' }],
      ViewTypeID: null,
      DisplayState: null,
      DisplayStateObject: {},
    } as unknown as MJUserViewEntityExtended;

    // 1. Cold load where SelectedView is bound alongside/before Entity
    comp.SelectedView = savedView;
    comp.Entity = entity;
    f.detectChanges(false);

    expect(comp.SelectedViewId).toBe(savedView.ID);
    expect(comp.CurrentViewEntity).toBe(savedView);
    expect(comp.CurrentGridState?.sortSettings).toEqual([{ field: 'Name', dir: 'desc' }]);

    // 2. Host echoing the same SelectedView reference back must be a no-op (must not wipe draft state)
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'add Status',
      WhereClause: '',
      HasWhereClauseChange: false,
      AddColumns: ['Status'],
      UserExplanation: 'Added Status column.',
    });
    expect(comp.ViewModified).toBe(true);
    comp.SelectedView = savedView;
    expect(comp.ViewModified).toBe(true);
    expect(comp.SelectedViewId).toBe(savedView.ID);

    // 3. Rapid switching: savedView -> Default (null) -> savedView
    const emitted: Array<MJUserViewEntityExtended | null> = [];
    comp.SelectedViewChange.subscribe((v) => emitted.push(v));

    comp.OnViewSelected({ ViewID: null, View: null });
    expect(comp.SelectedViewId).toBeNull();
    expect(comp.CurrentViewEntity).toBeNull();
    expect(comp.ViewModified).toBe(false);
    expect(comp.DraftSmartFilterPreview).toBeNull();

    comp.OnViewSelected({ ViewID: savedView.ID, View: savedView });
    expect(comp.SelectedViewId).toBe(savedView.ID);
    expect(comp.CurrentViewEntity).toBe(savedView);
    expect(comp.CurrentGridState?.sortSettings).toEqual([{ field: 'Name', dir: 'desc' }]);
    expect(emitted).toEqual([null, savedView]);
  });

  it('marks saved view modified on drill-down tab/splitter changes when Auto-Save is OFF, saves DisplayState.viewTypeConfigs, and resets drilldown tabs on filter change while preserving split size', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const CHART_VIEW_TYPE_ID = '22222222-2222-4222-8222-222222222222';
    const entity = makeEntity();
    const provider = createFakeProvider();

    const savedView = {
      ID: '99999999-9999-4999-8999-999999999999',
      EntityID: entity.ID,
      Name: 'Status Chart View',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] as Array<{ viewTypeId: string; config: Record<string, unknown> }> },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: savedView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewerRef = comp['entityViewerRef']!;
    expect(viewerRef).toBeDefined();

    // Simulate Chart renderer emitting drill-down tabs + splitter height via configChanged
    const drilldownConfig = {
      chartType: 'bar',
      categoryField: 'Status',
      drilldownTabs: [
        {
          id: 'status=active',
          label: 'Status: Active',
          filterPredicates: [{ Field: 'Status', FieldLabel: 'Status', Value: 'Active', IsBlank: false }],
        },
      ],
      activeDrilldownTabId: 'status=active',
      drilldownSplitSize: 56,
    };
    (viewerRef as unknown as { onDynamicConfigChanged: (id: string, cfg: Record<string, unknown>) => void }).onDynamicConfigChanged(
      CHART_VIEW_TYPE_ID,
      drilldownConfig
    );
    f.detectChanges(false);

    // Saved view must be marked modified (and NOT silently auto-saved behind the user's back)
    expect(comp.ViewModified).toBe(true);
    expect(savedView.Save).not.toHaveBeenCalled();

    // Clicking Quick Save persists the drilldown tabs + active tab + splitter size into DisplayState.viewTypeConfigs
    await comp.OnQuickSaveFromPillBar();
    expect(savedView.Save).toHaveBeenCalledTimes(1);
    const savedConfigs = (savedView.DisplayStateObject as {
      viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
    }).viewTypeConfigs;
    expect(savedConfigs).toEqual([{ viewTypeId: CHART_VIEW_TYPE_ID, config: drilldownConfig }]);

    // Applying a filter change (via Just Ask / OverrideWhereClause) automatically closes open
    // drilldown tabs in viewer config while preserving drilldownSplitSize (56)
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'only Active contacts',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      UserExplanation: 'Filtered to Active.',
    });
    f.detectChanges(false);

    const configsAfterFilter = viewerRef.GetActiveViewTypeConfigs();
    const chartAfterFilter = configsAfterFilter.find((c) => c.viewTypeId === CHART_VIEW_TYPE_ID)?.config;
    expect(chartAfterFilter?.['drilldownTabs']).toEqual([]);
    expect(chartAfterFilter?.['activeDrilldownTabId']).toBeNull();
    expect(chartAfterFilter?.['drilldownSplitSize']).toBe(56);
  });

  it('restores saved chartType=pie on cold reload even when ViewTypeID casing differs and default UserInfoEngine has a Grid config', () => {
    const CHART_VIEW_TYPE_ID = '22222222-2222-4222-8222-222222222222';
    const entity = makeEntity();
    const provider = createFakeProvider();

    settingsStore.set(
      `mj.entityViewer.${entity.ID.toLowerCase()}.view`,
      JSON.stringify({
        viewTypeId: '11111111-1111-4111-8111-111111111111',
        viewTypeConfigs: [{ viewTypeId: '11111111-1111-4111-8111-111111111111', config: {} }],
      })
    );
    const reloadedPieView = {
      ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
      EntityID: entity.ID,
      Name: 'Pie Chart View',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID.toUpperCase(),
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          {
            viewTypeId: CHART_VIEW_TYPE_ID.toUpperCase(),
            config: { chartType: 'pie', categoryField: 'Status' },
          },
        ],
      },
    } as unknown as MJUserViewEntityExtended;

    const f2 = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: reloadedPieView,
      },
    });
    const viewer2 = (f2.componentInstance as ViewWorkspaceComponent)['entityViewerRef']!;
    const restoredConfigs = viewer2.GetActiveViewTypeConfigs();
    const restoredChart = restoredConfigs.find(
      (c) => c.viewTypeId.toLowerCase() === CHART_VIEW_TYPE_ID.toLowerCase()
    );
    expect(restoredChart?.config['chartType']).toBe('pie');
    expect(restoredChart?.config['categoryField']).toBe('Status');
  });

  it('uses cumulative filter-only SmartFilterPrompt across multi-turn Just Ask refinement, preserves it across non-filter edits, and saves it cleanly', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const entity = makeEntity();
    const provider = createFakeProvider();
    const savedView = {
      ID: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB',
      EntityID: entity.ID,
      Name: 'Cumulative Filter View',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: null,
      DisplayState: null,
      DisplayStateObject: {},
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: savedView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;

    // Turn 1: Filter + layout mutation -> SmartFilterPrompt strips layout words
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'active contacts sorted newest first',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      SmartFilterPrompt: 'Active contacts',
      OrderBy: '__mj_UpdatedAt DESC',
      UserExplanation: 'Filtered to Active contacts and sorted newest first.',
    });
    f.detectChanges(false);
    expect(comp.EffectiveSmartFilterPrompt).toBe('Active contacts');

    // Turn 2: Contextual refinement -> cumulative filter-only SmartFilterPrompt
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'created in 2026',
      WhereClause: "(Status = 'Active') AND (YEAR(__mj_UpdatedAt) = 2026)",
      HasWhereClauseChange: true,
      SmartFilterPrompt: 'Active contacts updated in 2026',
      UserExplanation: 'Refined to Active contacts updated in 2026.',
    });
    f.detectChanges(false);
    expect(comp.EffectiveSmartFilterPrompt).toBe('Active contacts updated in 2026');

    // Turn 3: Non-filter mutation ("add Description column") preserves cumulative SmartFilterPrompt
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'add Description column',
      WhereClause: '',
      HasWhereClauseChange: false,
      AddColumns: ['Description'],
      UserExplanation: 'Added Description column.',
    });
    f.detectChanges(false);
    expect(comp.EffectiveSmartFilterPrompt).toBe('Active contacts updated in 2026');

    // Quick Save persists the clean cumulative filter-only SmartFilterPrompt
    await comp.OnQuickSaveFromPillBar();
    expect(savedView.Save).toHaveBeenCalledTimes(1);
    expect(savedView.SmartFilterEnabled).toBe(true);
    expect(savedView.SmartFilterPrompt).toBe('Active contacts updated in 2026');
    expect(savedView.SmartFilterWhereClause).toBe("(Status = 'Active') AND (YEAR(__mj_UpdatedAt) = 2026)");
  });

  it('persists empty drilldownTabs on saved-view Save after closing all chart drilldown tabs and reloads with 0 tabs', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const CHART_VIEW_TYPE_ID = 'c0000001-0000-4000-8000-000000000009';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const savedView = {
      ID: 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC',
      EntityID: entity.ID,
      Name: 'Pie With Drilldown',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          {
            viewTypeId: CHART_VIEW_TYPE_ID,
            config: {
              chartType: 'pie',
              categoryField: 'Status',
              drilldownTabs: [
                {
                  id: 'status=active',
                  label: 'Status: Active',
                  filterPredicates: [{ Field: 'Status', FieldLabel: 'Status', Value: 'Active', IsBlank: false }],
                },
              ],
              activeDrilldownTabId: 'status=active',
              drilldownSplitSize: 45,
            },
          },
        ],
      },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f1 = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: savedView,
      },
    });
    const comp1 = f1.componentInstance as ViewWorkspaceComponent;
    const viewer1 = comp1['entityViewerRef']!;

    // Simulate Chart renderer emitting configChanged after closing the last drill-down tab
    const closedConfig = {
      chartType: 'pie',
      categoryField: 'Status',
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: 45,
    };
    viewer1['onDynamicConfigChanged'](CHART_VIEW_TYPE_ID, closedConfig);
    f1.detectChanges(false);

    expect(comp1.ViewModified).toBe(true);

    // Save the view -> DisplayState.viewTypeConfigs must overwrite old drilldownTabs with []
    await comp1.OnQuickSaveFromPillBar();
    expect(savedView.Save).toHaveBeenCalledTimes(1);
    const savedChartEntry = savedView.DisplayStateObject?.viewTypeConfigs?.find(
      (c) => c.viewTypeId.toLowerCase() === CHART_VIEW_TYPE_ID.toLowerCase()
    );
    expect(savedChartEntry?.config['drilldownTabs']).toEqual([]);
    expect(savedChartEntry?.config['activeDrilldownTabId']).toBeNull();
    expect(savedChartEntry?.config['drilldownCategory']).toBeNull();
    expect(savedChartEntry?.config['drilldownSplitSize']).toBe(45);
  });

  it('reloads a saved view with saved empty drilldownTabs and restores 0 tabs', () => {
    const CHART_VIEW_TYPE_ID = 'c0000001-0000-4000-8000-000000000009';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const reloadedView = {
      ID: 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC',
      EntityID: entity.ID,
      Name: 'Pie With Drilldown',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          {
            viewTypeId: CHART_VIEW_TYPE_ID,
            config: {
              chartType: 'pie',
              categoryField: 'Status',
              drilldownCategory: null,
              drilldownTabs: [],
              activeDrilldownTabId: null,
              drilldownSplitSize: 45,
            },
          },
        ],
      },
    } as unknown as MJUserViewEntityExtended;

    const f2 = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: reloadedView,
      },
    });
    const viewer2 = (f2.componentInstance as ViewWorkspaceComponent)['entityViewerRef']!;
    const reloadedChart = viewer2.GetActiveViewTypeConfigs().find(
      (c) => c.viewTypeId.toLowerCase() === CHART_VIEW_TYPE_ID.toLowerCase()
    );
    expect(reloadedChart?.config['drilldownTabs']).toEqual([]);
    expect(reloadedChart?.config['activeDrilldownTabId']).toBeNull();
    expect(reloadedChart?.config['drilldownSplitSize']).toBe(45);
  });

  it('clears legacy drilldownCategory ("x.ai") without drilldownTabs array on saved-view Save and preserves 0 tabs', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const CHART_VIEW_TYPE_ID = 'c0000001-0000-4000-8000-000000000009';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const legacySavedView = {
      ID: 'E77F5566-979A-408F-AEA0-3B888A03560C',
      EntityID: entity.ID,
      Name: 'abc',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          {
            viewTypeId: CHART_VIEW_TYPE_ID,
            config: {
              groupByField: 'Status',
              categoryField: 'Status',
              drilldownCategory: 'x.ai',
              chartType: 'pie',
            },
          },
        ],
      },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: legacySavedView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;

    // Closing the migrated legacy x.ai tab emits drilldownCategory: null + drilldownTabs: []
    viewer['onDynamicConfigChanged'](CHART_VIEW_TYPE_ID, {
      groupByField: 'Status',
      categoryField: 'Status',
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: 40,
      chartType: 'pie',
    });
    f.detectChanges(false);

    expect(comp.ViewModified).toBe(true);
    expect(comp.HasAnyDraftChanges).toBe(true);

    // Save persists cleared legacy drilldownCategory + empty drilldownTabs into DisplayStateObject
    await comp.OnQuickSaveFromPillBar();
    expect(legacySavedView.Save).toHaveBeenCalledTimes(1);
    const savedCfg = legacySavedView.DisplayStateObject?.viewTypeConfigs?.find(
      (c) => c.viewTypeId.toLowerCase() === CHART_VIEW_TYPE_ID.toLowerCase()
    )?.config;
    expect(savedCfg?.['drilldownCategory']).toBeNull();
    expect(savedCfg?.['drilldownTabs']).toEqual([]);
    expect(savedCfg?.['activeDrilldownTabId']).toBeNull();
    expect(savedCfg?.['chartType']).toBe('pie');
  });

  it('auto-saves personal unshared saved views by default when closing a drilldown tab, persists Auto-save toggle preference, and places filter pill bar below Just Ask', async () => {
    const CHART_VIEW_TYPE_ID = 'c0000001-0000-4000-8000-000000000009';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const personalView = {
      ID: 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD',
      EntityID: entity.ID,
      Name: 'Personal Chart',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          {
            viewTypeId: CHART_VIEW_TYPE_ID,
            config: {
              categoryField: 'Status',
              drilldownCategory: 'x.ai',
              chartType: 'pie',
            },
          },
        ],
      },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: personalView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;

    // 1. Auto-save defaults ON for personal unshared saved view, and <mj-filter-pill-bar> sits BELOW <mj-ai-filter-bar>
    expect(comp.AutoSavePersonalViews).toBe(true);
    expect(comp.IsPersonalAutoSaveActive).toBe(true);
    expect(query(f, '[data-testid="workspace-autosave-toggle"]')).not.toBeNull();
    const aiBar = query(f, 'mj-ai-filter-bar')!;
    const pillBar = query(f, 'mj-filter-pill-bar')!;
    expect(Boolean(aiBar.compareDocumentPosition(pillBar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(query(f, '[data-filter-action="open-builder"]')).toBeNull();

    // 2. Closing a drilldown tab triggers immediate auto-save without requiring manual Save banner click
    viewer['onDynamicConfigChanged'](CHART_VIEW_TYPE_ID, {
      categoryField: 'Status',
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: 40,
      chartType: 'pie',
    });
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges(false);

    expect(personalView.Save).toHaveBeenCalledTimes(1);
    expect(comp.ShowManualDraftBanner).toBe(false);
    expect(comp.PersonalAutoSaveStatus).toBe('saved');
    const savedCfg = personalView.DisplayStateObject?.viewTypeConfigs?.find(
      (c) => c.viewTypeId.toLowerCase() === CHART_VIEW_TYPE_ID.toLowerCase()
    )?.config;
    expect(savedCfg?.['drilldownCategory']).toBeNull();
    expect(savedCfg?.['drilldownTabs']).toEqual([]);

    // 3. Toggling Auto-save OFF persists preference and switches to explicit Save/Discard mode
    comp.OnAutoSavePersonalViewsChanged(false);
    f.detectChanges(false);
    expect(settingsStore.get('mj.view.autoSavePersonalViews')).toBe('false');
    expect(comp.IsPersonalAutoSaveActive).toBe(false);

    viewer['onDynamicConfigChanged'](CHART_VIEW_TYPE_ID, {
      categoryField: 'Status',
      drilldownCategory: null,
      drilldownTabs: [{ id: 'status=active', label: 'Status: Active', filterPredicates: [] }],
      activeDrilldownTabId: 'status=active',
      drilldownSplitSize: 40,
      chartType: 'pie',
    });
    f.detectChanges(false);
    expect(personalView.Save).toHaveBeenCalledTimes(1); // still 1 — no silent save when OFF
    expect(comp.ShowManualDraftBanner).toBe(true);
  });

  it('never auto-saves shared views (IsShared=true) even when personal Auto-save preference is ON', () => {
    const CHART_VIEW_TYPE_ID = 'c0000001-0000-4000-8000-000000000009';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const sharedView = {
      ID: 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE',
      EntityID: entity.ID,
      Name: 'Team Shared Chart',
      Description: '',
      IsShared: true,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: CHART_VIEW_TYPE_ID,
      DisplayState: null,
      DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: sharedView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;

    expect(comp.AutoSavePersonalViews).toBe(true);
    expect(comp.IsPersonalUnsharedSavedView).toBe(false);
    expect(comp.IsPersonalAutoSaveActive).toBe(false);
    expect(query(f, '[data-testid="workspace-autosave-toggle"]')).toBeNull();

    viewer['onDynamicConfigChanged'](CHART_VIEW_TYPE_ID, {
      categoryField: 'Status',
      drilldownCategory: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      chartType: 'pie',
    });
    f.detectChanges(false);

    expect(sharedView.Save).not.toHaveBeenCalled();
    expect(comp.ShowManualDraftBanner).toBe(true);
  });

  it('clears FilterDialogState across view/entity switches and filter clears so View A filters never overwrite View B (F1)', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const entityA = makeEntity();
    const entityB = new EntityInfo({
      ID: 'E-B-1',
      Name: 'Accounts',
      DisplayName: 'Accounts',
      BaseTable: 'Account',
      BaseView: 'vwAccounts',
      Fields: [
        { ID: 'fb1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'fb2', Name: 'AccountName', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
      ],
    });
    const makeMockView = (id: string, name: string, statusVal: string) => ({
      ID: id,
      EntityID: entityA.ID,
      Name: name,
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: `Status = '${statusVal}'`,
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      CustomWhereClause: false,
      FilterState: JSON.stringify({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: statusVal }] }),
      FilterStateObject: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: statusVal }] },
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: null,
      DisplayState: null,
      DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
      Save: vi.fn(async () => true),
    }) as unknown as MJUserViewEntityExtended;

    const viewA = makeMockView('11111111-1111-4111-8111-111111111111', 'View A', 'Active');
    const viewB = makeMockView('22222222-2222-4222-8222-222222222222', 'View B', 'Closed');

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entityA,
        Provider: createFakeProvider(),
        AutoSaveView: true,
        SelectedView: viewA,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;

    // 1. Apply filter in Filter Builder on View A -> sets FilterDialogState
    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'contains', value: 'LeakFromA' }] });
    expect(comp.FilterDialogState).not.toBeNull();

    // 2. Switch to View B via OnViewSelected -> FilterDialogState MUST be cleared
    comp.OnViewSelected({ View: viewB, ViewID: viewB.ID });
    expect(comp.FilterDialogState).toBeNull();

    // Quick-saving View B (with no filter edits on View B) MUST keep View B's own filter, never View A's
    await comp.OnQuickSave({ Name: 'View B', Description: '', IsShared: false, SaveAsNew: false });
    expect(viewB.Save).toHaveBeenCalledTimes(1);
    expect(viewB.FilterState).toContain('Closed');
    expect(viewB.FilterState).not.toContain('LeakFromA');

    // 3. Clearing pills / custom filter / pill change / discard / entity change all clear FilterDialogState
    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Temp' }] });
    expect(comp.FilterDialogState).not.toBeNull();
    comp.OnClearAllFilterPills();
    expect(comp.FilterDialogState).toBeNull();

    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Temp2' }] });
    comp.OnClearCustomOrSmartFilter();
    expect(comp.FilterDialogState).toBeNull();

    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Temp3' }] });
    comp.OnFilterPillChanged({ logic: 'and', filters: [] });
    expect(comp.FilterDialogState).toBeNull();

    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Temp4' }] });
    f.componentRef.setInput('Entity', entityB);
    f.detectChanges(false);
    expect(comp.FilterDialogState).toBeNull();
  });

  it('cancels pending auto-save on view switch, guards mid-flight persistExistingView against clobbering, rolls back on veto/failure, and clears IsSavingView on error (F2)', async () => {
    vi.useFakeTimers();
    try {
      settingsStore.set('mj.view.autoSavePersonalViews', 'true');
      const entity = makeEntity();

      let resolveSlowSaveA: ((ok: boolean) => void) | null = null;
      const viewA = {
        ID: 'AAAAAAAA-1111-4111-8111-111111111111',
        EntityID: entity.ID,
        Name: 'Personal A',
        Description: 'Original A',
        IsShared: false,
        IsDefault: false,
        UserCanEdit: true,
        UserCanView: true,
        WhereClause: '',
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        SmartFilterWhereClause: '',
        SmartFilterExplanation: '',
        CustomWhereClause: false,
        FilterState: null,
        GridState: JSON.stringify({ columnSettings: [{ Name: 'Name', hidden: false, orderIndex: 0 }] }),
        GridStateObject: { columnSettings: [{ Name: 'Name', hidden: false, orderIndex: 0 }] },
        SortState: null,
        SortStateObject: [],
        ViewTypeID: null,
        DisplayState: null,
        DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
        CardState: null,
        Properties: null,
        AlternateBaseView: null,
        Save: vi.fn(() => new Promise<boolean>((resolve) => { resolveSlowSaveA = resolve; })),
      } as unknown as MJUserViewEntityExtended;

      const viewB = {
        ID: 'BBBBBBBB-2222-4222-8222-222222222222',
        EntityID: entity.ID,
        Name: 'Personal B',
        Description: 'Original B',
        IsShared: false,
        IsDefault: false,
        UserCanEdit: true,
        UserCanView: true,
        WhereClause: '',
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        SmartFilterWhereClause: '',
        SmartFilterExplanation: '',
        CustomWhereClause: false,
        FilterState: null,
        GridState: JSON.stringify({ columnSettings: [{ Name: 'Status', hidden: false, orderIndex: 0 }] }),
        GridStateObject: { columnSettings: [{ Name: 'Status', hidden: false, orderIndex: 0 }] },
        SortState: null,
        SortStateObject: [],
        ViewTypeID: null,
        DisplayState: null,
        DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
        CardState: null,
        Properties: null,
        AlternateBaseView: null,
        Save: vi.fn(async () => true),
      } as unknown as MJUserViewEntityExtended;

      const f = renderComponentFixture(ViewWorkspaceComponent, {
        imports: [EntityViewerModule],
        inputs: {
          Entity: entity,
          Provider: createFakeProvider(),
          AutoSaveView: true,
          SelectedView: viewA,
        },
      });
      const comp = f.componentInstance as ViewWorkspaceComponent;

      // 1. Pending debounced auto-save timer on View A is cancelled when switching to View B
      comp['schedulePersonalAutoSave']('debounced');
      comp.OnViewSelected({ View: viewB, ViewID: viewB.ID });
      vi.advanceTimersByTime(2000);
      expect(viewB.Save).not.toHaveBeenCalled();

      // 2. Mid-flight persistExistingView on View A completing after switch to View B must NOT clobber View B
      comp.OnViewSelected({ View: viewA, ViewID: viewA.ID });
      const savePromise = comp.OnSaveView({
        Name: 'Personal A Updated',
        Description: 'Updated A',
        IsShared: false,
        SaveAsNew: false,
        Columns: [],
        SortField: null,
        SortDirection: 'asc',
        SortItems: [],
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        FilterState: null,
        AggregatesConfig: null,
      });

      // Switch to View B and make a local edit while View A's Save() is still pending
      comp.OnViewSelected({ View: viewB, ViewID: viewB.ID });
      comp.ViewModified = true;
      resolveSlowSaveA!(true);
      await savePromise;

      expect(comp.CurrentViewEntity?.ID).toBe(viewB.ID);
      expect(comp.ViewModified).toBe(true);
      expect(comp.CurrentGridState?.columnSettings?.[0]?.Name).toBe('Status');

      // 3. BeforeViewSave veto rolls back live mutations on cached View B
      const vetoSub = comp.BeforeViewSave.subscribe((ev) => {
        ev.Cancel = true;
      });
      const vetoed = await comp.OnSaveView({
        Name: 'Vetoed Name',
        Description: 'Should Roll Back',
        IsShared: true,
        SaveAsNew: false,
        Columns: [],
        SortField: null,
        SortDirection: 'asc',
        SortItems: [],
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        FilterState: null,
        AggregatesConfig: null,
      });
      vetoSub.unsubscribe();
      expect(vetoed).toBe(false);
      expect(viewB.Name).toBe('Personal B');
      expect(viewB.Description).toBe('Original B');
      expect(viewB.IsShared).toBe(false);

      // 4. Throwing Save() rolls back live mutations AND releases IsSavingView via finally
      (viewB.Save as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('DB offline'));
      await expect(
        comp.OnSaveView({
          Name: 'Exploding Save',
          Description: 'Should Roll Back Too',
          IsShared: false,
          SaveAsNew: false,
          Columns: [],
          SortField: null,
          SortDirection: 'asc',
          SortItems: [],
          SmartFilterEnabled: false,
          SmartFilterPrompt: '',
          FilterState: null,
          AggregatesConfig: null,
        })
      ).rejects.toThrow('DB offline');
      expect(comp.IsSavingView).toBe(false);
      expect(viewB.Name).toBe('Personal B');
    } finally {
      vi.useRealTimers();
    }
  });

  it('supersedes Smart Filter / Custom SQL views on Clear and on Rule-Builder filter edits at runtime and on save (F5)', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const entity = makeEntity();
    const smartView = {
      ID: '55555555-5555-4555-8555-555555555555',
      EntityID: entity.ID,
      Name: 'AI Active Contacts',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: "Status = 'Active'",
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'Active contacts',
      SmartFilterWhereClause: "Status = 'Active'",
      SmartFilterExplanation: 'Active contacts',
      CustomWhereClause: false,
      FilterState: null,
      FilterStateObject: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: null,
      DisplayState: null,
      DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
      PropertiesObject: null,
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: createFakeProvider(),
        AutoSaveView: true,
        SelectedView: smartView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;

    // 1. Clearing AI Smart Filter sets ReplaceViewWhereClauseForViewer=true and drops ViewID/WhereClause at runtime
    comp.OnClearCustomOrSmartFilter();
    f.detectChanges(false);
    expect(comp.ReplaceViewWhereClauseForViewer).toBe(true);
    const clearedParams = viewer.BuildViewTargetParams(entity);
    expect(clearedParams.ViewID).toBeUndefined();
    expect(clearedParams.ExtraFilter).toBeUndefined();

    // 2. Applying Rule-Builder filter on a Smart Filter view sets SupersededCustomOrSmartFilter=true,
    // drops stale ViewID at runtime, and persists SmartFilterEnabled=false with new FilterState on save
    comp.OnViewSelected({ View: smartView, ViewID: smartView.ID });
    comp.OnFilterApplied({ logic: 'and', filters: [{ field: 'Name', operator: 'startswith', value: 'Ada' }] });
    f.detectChanges(false);

    expect(comp.SupersededCustomOrSmartFilter).toBe(true);
    expect(comp.EffectiveSmartFilterEnabled).toBe(false);
    expect(comp.ReplaceViewWhereClauseForViewer).toBe(true);

    const ruleParams = viewer.BuildViewTargetParams(entity);
    expect(ruleParams.ViewID).toBeUndefined();
    expect(ruleParams.Filter).toEqual({ logic: 'and', filters: [{ field: 'Name', operator: 'startswith', value: 'Ada' }] });
    expect(ruleParams.ExtraFilter).toBeUndefined();

    await comp.OnQuickSave({ Name: 'AI Active Contacts', Description: '', IsShared: false, SaveAsNew: false });
    expect(smartView.SmartFilterEnabled).toBe(false);
    expect(smartView.CustomWhereClause).toBe(false);
    expect(smartView.FilterState).toContain('Ada');
  });

  it('defers PersistSharingChanges until after BeforeViewSave and view.Save() succeed, and never writes permissions on veto/failure (F8)', async () => {
    settingsStore.set('mj.view.autoSavePersonalViews', 'false');
    const entity = makeEntity();
    const callOrder: string[] = [];
    const view = {
      ID: '88888888-8888-4888-8888-888888888888',
      EntityID: entity.ID,
      Name: 'Shared Candidate',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      SmartFilterExplanation: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: null,
      DisplayState: null,
      DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
      Save: vi.fn(async () => {
        callOrder.push(`save:IsShared=${String(view.IsShared)}`);
        return true;
      }),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: createFakeProvider(),
        AutoSaveView: true,
        SelectedView: view,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const persistSharingMock = vi.fn(async () => {
      callOrder.push('persist-sharing');
      return true;
    });

    // 1. Vetoed save MUST NOT call PersistSharingChanges
    const vetoSub = comp.BeforeViewSave.subscribe((ev) => {
      ev.Cancel = true;
    });
    await comp.OnSaveView({
      Name: 'Shared Candidate',
      Description: '',
      IsShared: true,
      SaveAsNew: false,
      Columns: [],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
      PersistSharingChanges: persistSharingMock,
    });
    vetoSub.unsubscribe();
    expect(persistSharingMock).not.toHaveBeenCalled();

    // 2. Successful save persists IsShared=true FIRST, then PersistSharingChanges AFTER view.Save()
    await comp.OnSaveView({
      Name: 'Shared Candidate',
      Description: '',
      IsShared: true,
      SaveAsNew: false,
      Columns: [],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
      PersistSharingChanges: persistSharingMock,
    });
    expect(persistSharingMock).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['save:IsShared=true', 'persist-sharing']);
  });

  it('serializes overlapping runPersonalAutoSave and OnSaveView so view.Save() never runs concurrently and manual edits win (R2-F2 & P2)', async () => {
    vi.useFakeTimers();
    try {
      settingsStore.set('mj.view.autoSavePersonalViews', 'true');
      const entity = makeEntity();
      let activeSaveCount = 0;
      let maxConcurrentSaves = 0;
      const savedNames: string[] = [];
      let resolveFirstSave: ((ok: boolean) => void) | null = null;
      let callIdx = 0;

      const personalView = {
        ID: '99999999-9999-4999-8999-999999999999',
        EntityID: entity.ID,
        Name: 'Personal Pipeline',
        Description: 'Original',
        IsShared: false,
        IsDefault: false,
        UserCanEdit: true,
        UserCanView: true,
        WhereClause: '',
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        SmartFilterWhereClause: '',
        SmartFilterExplanation: '',
        CustomWhereClause: false,
        FilterState: null,
        GridState: null,
        GridStateObject: null,
        SortState: null,
        SortStateObject: [],
        ViewTypeID: null,
        DisplayState: null,
        DisplayStateObject: { defaultMode: 'grid' as const, viewTypeConfigs: [] },
        CardState: null,
        Properties: null,
        AlternateBaseView: null,
        Save: vi.fn(async () => {
          activeSaveCount++;
          maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaveCount);
          callIdx++;
          const currentCall = callIdx;
          if (currentCall === 1) {
            await new Promise<boolean>((resolve) => {
              resolveFirstSave = resolve;
            });
          }
          savedNames.push(personalView.Name);
          activeSaveCount--;
          return true;
        }),
      } as unknown as MJUserViewEntityExtended;

      const f = renderComponentFixture(ViewWorkspaceComponent, {
        imports: [EntityViewerModule],
        inputs: {
          Entity: entity,
          Provider: createFakeProvider(),
          AutoSaveView: true,
          SelectedView: personalView,
        },
      });
      const comp = f.componentInstance as ViewWorkspaceComponent;
      f.detectChanges(false);

      // 1. Debounced auto-save timer is cancelled immediately when OnSaveView() is called
      comp['schedulePersonalAutoSave']('debounced');
      const manualFirst = comp.OnSaveView({
        Name: 'Manual Before Debounce',
        Description: 'Manual desc',
        IsShared: false,
        SaveAsNew: false,
        Columns: [],
        SortField: null,
        SortDirection: 'asc',
        SortItems: [],
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        FilterState: null,
        AggregatesConfig: null,
      });
      f.detectChanges(false);
      vi.advanceTimersByTime(2000);
      resolveFirstSave!(true);
      await manualFirst;
      f.detectChanges(false);
      expect(personalView.Save).toHaveBeenCalledTimes(1);
      expect(personalView.Name).toBe('Manual Before Debounce');

      // 2. Overlapping in-flight runPersonalAutoSave() + OnSaveView() MUST serialize (zero concurrent Save() calls)
      callIdx = 0;
      savedNames.length = 0;
      (personalView.Save as ReturnType<typeof vi.fn>).mockClear();

      const autoSavePromise = comp['runPersonalAutoSave']();
      expect(personalView.Save).toHaveBeenCalledTimes(1);

      const manualDuringInFlight = comp.OnSaveView({
        Name: 'Manual Final Name',
        Description: 'Final description',
        IsShared: false,
        SaveAsNew: false,
        Columns: [],
        SortField: null,
        SortDirection: 'asc',
        SortItems: [],
        SmartFilterEnabled: false,
        SmartFilterPrompt: '',
        FilterState: null,
        AggregatesConfig: null,
      });

      // Manual save must wait until the in-flight auto-save finishes before starting its own Save()
      await Promise.resolve();
      expect(personalView.Save).toHaveBeenCalledTimes(1);

      resolveFirstSave!(true);
      await Promise.all([autoSavePromise, manualDuringInFlight]);

      expect(maxConcurrentSaves).toBe(1);
      expect(personalView.Save).toHaveBeenCalledTimes(2);
      expect(savedNames).toEqual(['Manual Before Debounce', 'Manual Final Name']);
      expect(personalView.Name).toBe('Manual Final Name');

      // 3. P2: OnAiFilterPreviewCleared() clears FilterDialogState as well
      comp.FilterDialogState = { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Stale' }] };
      comp.OnAiFilterPreviewCleared();
      expect(comp.FilterDialogState).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the Favorite View star button only for saved views, persists DataExplorer.PinnedViews.v1, emits FavoriteViewToggled, and rolls back on failure', async () => {
    const entity = makeEntity();
    const viewId = 'F1111111-1111-4111-8111-111111111111';
    const savedView = {
      ID: viewId,
      EntityID: entity.ID,
      Name: 'Quarterly Revenue Chart',
      UserCanEdit: true,
    } as unknown as MJUserViewEntityExtended;

    // 1. Default (unsaved) view hides the favorite star button
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: { Entity: entity, Provider: createFakeProvider() },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    expect(query(f, '[data-testid="workspace-favorite-view-btn"]')).toBeNull();

    // 2. Selecting a saved view renders the star button in unfavorited state
    comp.SelectedView = savedView;
    f.detectChanges(false);

    const favBtn = query(f, '[data-testid="workspace-favorite-view-btn"]') as HTMLButtonElement | null;
    expect(favBtn).not.toBeNull();
    expect(favBtn!.getAttribute('aria-pressed')).toBe('false');
    expect(favBtn!.classList.contains('is-favorited')).toBe(false);

    // 3. Clicking favorite persists to UserInfoEngine ('DataExplorer.PinnedViews.v1') and emits FavoriteViewToggled
    const events = capture<WorkspaceFavoriteViewToggledEvent>(comp.FavoriteViewToggled);
    favBtn!.click();
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges(false);

    expect(comp.IsCurrentViewFavorited).toBe(true);
    expect(favBtn!.getAttribute('aria-pressed')).toBe('true');
    expect(favBtn!.classList.contains('is-favorited')).toBe(true);
    expect(JSON.parse(settingsStore.get(WORKSPACE_FAVORITE_VIEWS_SETTING_KEY) ?? '[]')).toEqual([viewId.toLowerCase()]);
    expect(events).toEqual([{ ViewID: viewId, IsFavorited: true }]);

    // 4. Case-insensitive UUID check on reload/re-selection restores favorited state
    settingsStore.set(WORKSPACE_FAVORITE_VIEWS_SETTING_KEY, JSON.stringify([viewId.toLowerCase()]));
    comp.SelectedView = null;
    f.detectChanges(false);
    expect(query(f, '[data-testid="workspace-favorite-view-btn"]')).toBeNull();
    comp.SelectedView = { ...savedView, ID: viewId.toUpperCase() } as unknown as MJUserViewEntityExtended;
    f.detectChanges(false);
    expect(comp.IsCurrentViewFavorited).toBe(true);

    // 5. Clicking again unfavorites cleanly
    const favBtn2 = query(f, '[data-testid="workspace-favorite-view-btn"]') as HTMLButtonElement;
    favBtn2.click();
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges(false);

    expect(comp.IsCurrentViewFavorited).toBe(false);
    expect(favBtn2.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(settingsStore.get(WORKSPACE_FAVORITE_VIEWS_SETTING_KEY) ?? '[]')).toEqual([]);
    expect(events).toEqual([
      { ViewID: viewId, IsFavorited: true },
      { ViewID: viewId.toUpperCase(), IsFavorited: false },
    ]);

    // 6. Persistence failure rolls back optimistic state and does not emit FavoriteViewToggled
    vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockResolvedValueOnce(false);
    favBtn2.click();
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges(false);

    expect(comp.IsCurrentViewFavorited).toBe(false);
    expect(events).toHaveLength(2);

    // 7. ShowFavoriteButton=false hides the button even for a saved view
    f.componentRef.setInput('ShowFavoriteButton', false);
    f.detectChanges(false);
    expect(query(f, '[data-testid="workspace-favorite-view-btn"]')).toBeNull();
  });

  it('applies validated Just Ask ViewTypeConfigJson into the active ViewType while preserving existing filter pills', () => {
    const entity = makeEntity();
    const provider = createFakeProvider();
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;
    const selectSpy = vi.spyOn(viewer, 'SelectViewTypeByName');

    // First set an active AI filter
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'active contacts',
      WhereClause: "Status = 'Active'",
      HasWhereClauseChange: true,
      SmartFilterPrompt: 'Active contacts',
      UserExplanation: 'Filtered to Active contacts.',
    });

    // Then apply a complex Pivot ViewTypeConfigJson without modifying the filter
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'pivot by status with heatmap',
      WhereClause: '',
      HasWhereClauseChange: false,
      ViewTypeName: 'Pivot',
      ViewTypeConfigJson: JSON.stringify({
        rowFields: ['Status'],
        cellVisualization: 'heatmap',
        showGrandTotals: true,
        showSubtotals: true,
      }),
      UserExplanation: 'Switched to Pivot grouped by Status with heatmap shading.',
    });

    // Filter pill stays intact while Pivot typed config is forwarded cleanly
    expect(comp.EffectiveSmartFilterPrompt).toBe('Active contacts');
    expect(selectSpy).toHaveBeenLastCalledWith(
      'Pivot',
      {
        rowFields: ['Status'],
        cellVisualization: 'heatmap',
        showGrandTotals: true,
        showSubtotals: true,
      },
      { persist: false }
    );
  });

  it('converts date-bucketed DateRanges in OnDrilldownToGridRequested into gte/lt CompositeFilterDescriptor filters and switches to Grid', () => {
    const entity = makeEntity();
    const provider = createFakeProvider();
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    const viewer = comp['entityViewerRef']!;
    const selectSpy = vi.spyOn(viewer, 'SelectViewTypeByName');

    // Combined categorical + date-bucketed slice (e.g., Pivot cell Status = 'Active' AND OrderDate = '2025-10')
    comp.OnDrilldownToGridRequested({
      Filters: [
        { Field: 'Status', Value: 'Active', IsBlank: false },
        { Field: 'OrderDate', Value: '2025-10', IsBlank: false },
      ],
      DateRanges: [
        { Field: 'OrderDate', StartDate: '2025-10-01', EndExclusiveDate: '2025-11-01' },
      ],
      SqlFilter: "[Status] = 'Active' AND ([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')",
      Label: 'Active · 2025-10',
    });

    expect(comp.ActiveDraftFilter).toEqual({
      logic: 'and',
      filters: [
        { field: 'Status', operator: 'eq', value: 'Active' },
        { field: 'OrderDate', operator: 'gte', value: '2025-10-01' },
        { field: 'OrderDate', operator: 'lt', value: '2025-11-01' },
      ],
    });
    expect(selectSpy).toHaveBeenLastCalledWith('Grid');

    // Negated date range (e.g. excluding a rolled-up date bucket) emits an OR outside-range group
    comp.OnDrilldownToGridRequested({
      Filters: [],
      DateRanges: [
        { Field: 'OrderDate', StartDate: '2025-10-01', EndExclusiveDate: '2025-11-01', Negate: true },
      ],
      Label: 'Other',
    });

    expect(comp.ActiveDraftFilter).toEqual({
      logic: 'and',
      filters: [
        {
          logic: 'or',
          filters: [
            { field: 'OrderDate', operator: 'lt', value: '2025-10-01' },
            { field: 'OrderDate', operator: 'gte', value: '2025-11-01' },
          ],
        },
      ],
    });
  });

  it('P1-3: OnSaveDefaultViewSettings applies Chart ViewTypeID + Donut config onto live viewer and writes them to UserInfoEngine.SetSetting', async () => {
    const chartViewTypeId = '01F114F2-FABF-4873-B278-93CD1C6C45FB';
    const entity = makeEntity();
    const provider = createFakeProvider();
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSetting');

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    f.detectChanges(false);

    await comp.OnSaveDefaultViewSettings({
      Name: 'Default',
      Description: '',
      IsShared: false,
      SaveAsNew: false,
      Columns: [{ fieldId: 'f2', fieldName: 'Name', displayName: 'Name', visible: true, width: null, orderIndex: 0, field: entity.Fields[1] }],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
      ViewTypeID: chartViewTypeId,
      ViewTypeConfigs: [
        { viewTypeId: chartViewTypeId, config: { chartType: 'donut', categoryField: 'Status' } },
      ],
    });

    const viewerSettingKey = `mj.entityViewer.${entity.ID.toLowerCase()}.view`;
    const viewerWriteCall = [...setSettingSpy.mock.calls].reverse().find(([key]) => key === viewerSettingKey);
    expect(viewerWriteCall).toBeDefined();
    const persisted = JSON.parse(viewerWriteCall![1] as string) as {
      viewTypeId: string | null;
      viewTypeConfigs: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
    };
    expect(persisted.viewTypeId?.toLowerCase()).toBe(chartViewTypeId.toLowerCase());
    const chartCfg = persisted.viewTypeConfigs.find(
      (c) => c.viewTypeId.toLowerCase() === chartViewTypeId.toLowerCase()
    );
    expect(chartCfg?.config['chartType']).toBe('donut');
    expect(chartCfg?.config['categoryField']).toBe('Status');
  });

  it('P1-12 & P2: compiles negated date-bucket Other without scalar neq and deduplicates legacy alias + UUID viewTypeConfigs on save', async () => {
    const chartViewTypeId = '01F114F2-FABF-4873-B278-93CD1C6C45FB';
    const chartViewTypeStub = {
      ID: chartViewTypeId,
      Name: 'Chart',
      DisplayName: 'Chart',
      DriverClass: 'ChartViewType',
    } satisfies Pick<MJViewTypeEntity, 'ID' | 'Name' | 'DisplayName' | 'DriverClass'> as unknown as MJViewTypeEntity;
    vi.spyOn(ViewTypeEngine.Instance, 'ViewTypes', 'get').mockReturnValue([chartViewTypeStub]);

    const entity = makeEntity();
    const provider = createFakeProvider();
    const savedView = {
      ID: 'D2222222-2222-4222-8222-222222222222',
      EntityID: entity.ID,
      Name: 'Alias Dedup View',
      Description: '',
      IsShared: false,
      IsDefault: false,
      UserCanEdit: true,
      UserCanView: true,
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      SmartFilterWhereClause: '',
      SmartFilterExplanation: '',
      CustomWhereClause: false,
      FilterState: null,
      GridState: null,
      GridStateObject: null,
      SortState: null,
      SortStateObject: [],
      ViewTypeID: chartViewTypeId,
      DisplayState: null,
      DisplayStateObject: {
        defaultMode: 'grid' as const,
        viewTypeConfigs: [
          { viewTypeId: 'ChartViewType', config: { chartType: 'bar', categoryField: 'Status' } },
        ],
      },
      Save: vi.fn(async () => true),
    } as unknown as MJUserViewEntityExtended;

    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
        AutoSaveView: true,
        SelectedView: savedView,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    f.detectChanges(false);

    // P1-12: Even if Filters carries ExcludeValues alongside negated DateRanges for the same field,
    // no invalid scalar `neq` filter is emitted!
    comp.OnDrilldownToGridRequested({
      Filters: [{ Field: 'OrderDate', Value: null, IsBlank: false, ExcludeValues: ['2026-Q1'] }],
      DateRanges: [
        { Field: 'OrderDate', StartDate: '2026-01-01', EndExclusiveDate: '2026-04-01', Negate: true },
      ],
      Label: 'Other',
    });
    expect(comp.ActiveDraftFilter).toEqual({
      logic: 'and',
      filters: [
        {
          logic: 'or',
          filters: [
            { field: 'OrderDate', operator: 'lt', value: '2026-01-01' },
            { field: 'OrderDate', operator: 'gte', value: '2026-04-01' },
          ],
        },
      ],
    });

    // P2: Saving Studio config with canonical UUID deduplicates the legacy 'ChartViewType' alias entry
    await comp.OnSaveView({
      Name: 'Alias Dedup View',
      Description: '',
      IsShared: false,
      SaveAsNew: false,
      Columns: [],
      SortField: null,
      SortDirection: 'asc',
      SortItems: [],
      SmartFilterEnabled: false,
      SmartFilterPrompt: '',
      FilterState: null,
      AggregatesConfig: null,
      ViewTypeID: chartViewTypeId,
      ViewTypeConfigs: [
        { viewTypeId: chartViewTypeId, config: { chartType: 'donut' } },
      ],
    });

    const savedConfigs = savedView.DisplayStateObject?.viewTypeConfigs ?? [];
    expect(savedConfigs).toHaveLength(1);
    expect(savedConfigs[0].viewTypeId.toLowerCase()).toBe(chartViewTypeId.toLowerCase());
    expect(savedConfigs[0].config['chartType']).toBe('donut');
    expect(savedConfigs[0].config['categoryField']).toBe('Status');
  });

  it("restores pre-drilldown view type (Chart) when Clear all dismisses a drilldown filter", () => {
    const entity = makeEntity();
    const provider = createFakeProvider();
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    f.detectChanges(false);

    const selectedViews: string[] = [];
    const mockViewer = {
      ActiveViewTypeKey: "chart",
      GetExportColumns: () => [],
      SelectViewTypeByName: vi.fn((name: string) => {
        selectedViews.push(name);
        mockViewer.ActiveViewTypeKey = name.toLowerCase();
        return true;
      }),
    };
    (comp as unknown as { entityViewerRef: unknown }).entityViewerRef = mockViewer;

    comp.OnDrilldownToGridRequested({
      Filters: [],
      DateRanges: [{ Field: "OrderDate", StartDate: "2025-12-01", EndExclusiveDate: "2026-01-01" }],
      Label: "2025-12",
    });
    expect(selectedViews).toEqual(["Grid"]);

    comp.OnClearAllFilterPills();
    expect(selectedViews).toEqual(["Grid", "chart"]);
  });

  it('clears Just Ask explanation when removing the AI filter pill, clearing all pills, or removing the last filter pill', () => {
    const entity = makeEntity();
    const provider = createFakeProvider();
    const f = renderComponentFixture(ViewWorkspaceComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: entity,
        Provider: provider,
      },
    });
    const comp = f.componentInstance as ViewWorkspaceComponent;
    f.detectChanges(false);

    // 1. Removing the AI Smart Filter pill clears LastJustAskExplanation & DraftSmartFilterPreview
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'Orders over $100',
      WhereClause: 'Total > 100',
      UserExplanation: 'Refined the search to specifically require orders over $100.',
    });
    f.detectChanges(false);
    expect(comp.LastJustAskExplanation).toBe('Refined the search to specifically require orders over $100.');

    comp.OnClearCustomOrSmartFilter();
    f.detectChanges(false);
    expect(comp.LastJustAskExplanation).toBe('');
    expect(comp.LastJustAskPrompt).toBe('');
    expect(comp.DraftSmartFilterPreview).toBeNull();

    // 2. Clicking Clear All clears LastJustAskExplanation
    comp.OnAiFilterPreviewGenerated({
      Prompt: 'Active people',
      WhereClause: "Status = 'Active'",
      UserExplanation: 'Filtered to active people.',
    });
    expect(comp.LastJustAskExplanation).toBe('Filtered to active people.');
    comp.OnClearAllFilterPills();
    expect(comp.LastJustAskExplanation).toBe('');
    expect(comp.LastJustAskPrompt).toBe('');

    // 3. Removing the last structured filter pill clears LastJustAskExplanation
    comp.LastJustAskPrompt = 'Active people';
    comp.LastJustAskExplanation = 'Filtered to active people.';
    comp.OnFilterPillChanged({ logic: 'and', filters: [] });
    expect(comp.LastJustAskExplanation).toBe('');
    expect(comp.LastJustAskPrompt).toBe('');
  });
});
