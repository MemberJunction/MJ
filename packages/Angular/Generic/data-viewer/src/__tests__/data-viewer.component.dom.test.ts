import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DisplayRecord, IDisplayConfiguration } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import type { IViewingDataSource, ViewingDataLoadResult } from '@memberjunction/viewing-core/datasources';
import { MJDataViewerComponent } from '../lib/data-viewer/data-viewer.component';
import {
  DataViewerCellEditEventArgs,
  DataViewerRowEventArgs,
  type BeforeViewTypeSwitchEventArgs,
} from '../lib/contracts/data-viewer.events';
import { GridDataRendererComponent } from '../lib/renderers/grid-data-renderer.component';
import { GanttDataRendererComponent } from '../lib/renderers/gantt-data-renderer.component';
import { KanbanDataRendererComponent } from '../lib/renderers/kanban-data-renderer.component';
import { HierarchyDataRendererComponent } from '../lib/renderers/hierarchy-data-renderer.component';
import {
  BeforeDataGridCellEditEventArgs,
  BeforeDataGridRowSelectEventArgs,
} from '@memberjunction/ng-data-grid';

function makeSchema(): IMJDatasetSchema {
  return {
    Name: 'Tasks',
    DisplayName: 'Tasks',
    SourceKind: 'runtime',
    KeyFields: ['ID'],
    TitleField: 'Name',
    CanRead: true,
    CanUpdate: true,
    DeniedFieldNames: ['InternalNotes'],
    HasSelfReference: true,
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, IsEditable: false },
      { Name: 'Name', DisplayName: 'Task', DataType: 'string', SemanticRole: 'title', IsEditable: true },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Open', 'Done'], IsEditable: true },
      { Name: 'Priority', DisplayName: 'Priority', DataType: 'number', IsEditable: true },
      { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true, SemanticRole: 'start-date', IsEditable: true },
      { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true, SemanticRole: 'end-date', IsEditable: true },
      { Name: 'ParentID', DisplayName: 'Parent', DataType: 'uuid', SemanticRole: 'parent-key', IsEditable: true },
      { Name: 'InternalNotes', DisplayName: 'Internal Notes', DataType: 'string', IsEditable: false, MJ: { IsDeniedByFLS: true } },
    ],
  };
}

function makeRows(): DisplayRecord[] {
  return [
    { ID: 't1', Name: 'Design API', Status: 'Open', Priority: 2, StartDate: '2026-12-01', EndDate: '2026-12-05', ParentID: null, InternalNotes: 'hidden-1' },
    { ID: 't2', Name: 'Build UI', Status: 'Done', Priority: 1, StartDate: '2026-12-06', EndDate: '2026-12-10', ParentID: 't1', InternalNotes: 'hidden-2' },
    { ID: 't3', Name: 'Ship Docs', Status: 'Open', Priority: 3, StartDate: '2026-12-11', EndDate: '2026-12-12', ParentID: 't1', InternalNotes: 'hidden-3' },
  ];
}

describe('MJDataViewerComponent (DOM & Integration)', () => {
  let fixture: ComponentFixture<MJDataViewerComponent>;
  let component: MJDataViewerComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MJDataViewerComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(MJDataViewerComponent);
    component = fixture.componentInstance;
  });

  it('renders ARIA toolbar, tablist switcher, tabpanel, and live region in raw Data + Schema mode', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban', 'Gantt', 'Hierarchy'],
    };
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(el.querySelector('[role="tablist"]')).not.toBeNull();
    expect(el.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(el.querySelector('[aria-live="polite"]')).not.toBeNull();
    const tabs = el.querySelectorAll('[role="tab"]');
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    expect(component.ActiveRendererInstance).toBeInstanceOf(GridDataRendererComponent);
  });

  it('persists universal search, clientFilter, and sort across view switches', () => {
    const schema = makeSchema();
    component.Schema = schema;
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban', 'Gantt', 'Hierarchy'],
      universalSettings: {
        sort: [{ field: 'Priority', direction: 'desc' }],
      },
      viewTypeConfigs: [
        { viewTypeId: 'Grid', config: { density: 'compact' } },
        { viewTypeId: 'Kanban', config: { groupByField: 'Status' } },
      ],
    };
    fixture.detectChanges();

    expect(component.SetClientFilter({ logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Open' }] })).toBe(true);
    expect(component.RefinedData.map((r) => r['ID'])).toEqual(['t3', 't1']);

    expect(component.SwitchViewType('Kanban')).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveRendererInstance).toBeInstanceOf(KanbanDataRendererComponent);
    expect(component.ActiveRendererInstance?.Data.map((r) => r['ID'])).toEqual(['t3', 't1']);
    expect(component.GetActiveViewConfig()['groupByField']).toBe('Status');

    expect(component.SwitchViewType('Hierarchy')).toBe(true);
    fixture.detectChanges();
    expect(component.ActiveRendererInstance).toBeInstanceOf(HierarchyDataRendererComponent);
    expect(component.ActiveRendererInstance?.Data.map((r) => r['ID'])).toEqual(['t3', 't1']);
  });

  it('propagates synchronous MJCancellableEventArgs veto for view switch, row select, and FLS-blocked cell edit', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = { enabledViewTypeIds: ['Grid', 'Cards'] };
    fixture.detectChanges();

    component.BeforeViewTypeSwitch.subscribe((args: BeforeViewTypeSwitchEventArgs) => {
      args.Cancel = true;
      args.CancelReason = 'Unsaved edits';
    });
    expect(component.SwitchViewType('Cards')).toBe(false);
    expect(component.ActiveViewType).toBe('Grid');
    expect(component.LiveAnnouncement).toContain('Unsaved edits');

    const gridRenderer = component.ActiveRendererInstance as GridDataRendererComponent;
    const afterSelectSpy = vi.fn();
    component.AfterRowSelect.subscribe(afterSelectSpy);
    component.BeforeRowSelect.subscribe((args: DataViewerRowEventArgs) => {
      args.Cancel = true;
    });

    const l1Select = new BeforeDataGridRowSelectEventArgs(gridRenderer, { ID: 't1' }, 't1', 0, false);
    gridRenderer.OnBeforeRowSelect(l1Select);
    expect(l1Select.Cancel).toBe(true);
    expect(afterSelectSpy).not.toHaveBeenCalled();

    const flsEdit = new BeforeDataGridCellEditEventArgs(
      gridRenderer,
      { ID: 't1' },
      't1',
      0,
      'InternalNotes',
      'old',
      'new',
    );
    gridRenderer.OnBeforeCellEdit(flsEdit);
    expect(flsEdit.Cancel).toBe(true);
    expect(flsEdit.CancelReason).toContain('field-level security');

    const beforeCellSpy = vi.fn((args: DataViewerCellEditEventArgs) => {
      args.ModifiedValue = 'Sanitized';
    });
    component.BeforeCellEdit.subscribe(beforeCellSpy);
    const allowedEdit = new BeforeDataGridCellEditEventArgs(
      gridRenderer,
      { ID: 't1' },
      't1',
      0,
      'Name',
      'old',
      'raw',
    );
    gridRenderer.OnBeforeCellEdit(allowedEdit);
    expect(allowedEdit.Cancel).toBe(false);
    expect(allowedEdit.ModifiedValue).toBe('Sanitized');
  });

  it('delegates saved Timeline views with layoutMode: gantt cleanly to GanttDataRendererComponent', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    const cfg: IDisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Timeline', 'Gantt'],
      viewTypeConfigs: [
        {
          viewTypeId: 'Timeline',
          config: { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate' },
        },
      ],
    };
    component.DisplayConfiguration = cfg;
    component.ActiveViewType = 'Timeline';
    fixture.detectChanges();

    expect(component.ActiveViewType).toBe('Gantt');
    expect(component.DelegatedFromTimeline).toBe(true);
    expect(component.ActiveRendererInstance).toBeInstanceOf(GanttDataRendererComponent);
    expect(component.GetActiveViewConfig()['startDateField']).toBe('StartDate');
  });

  it('supports keyboard tab switcher navigation (ArrowRight / ArrowLeft / Home / End)', () => {
    component.Schema = makeSchema();
    component.Data = makeRows();
    component.DisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Cards', 'Kanban'],
    };
    fixture.detectChanges();

    const rightEvt = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    component.OnTabKeyDown(rightEvt, 0);
    expect(rightEvt.defaultPrevented).toBe(true);
    expect(component.ActiveViewType).toBe('Cards');

    const endEvt = new KeyboardEvent('keydown', { key: 'End', cancelable: true });
    component.OnTabKeyDown(endEvt, 1);
    expect(component.ActiveViewType).toBe('Kanban');

    const homeEvt = new KeyboardEvent('keydown', { key: 'Home', cancelable: true });
    component.OnTabKeyDown(homeEvt, 2);
    expect(component.ActiveViewType).toBe('Grid');
  });

  it('loads data from any IViewingDataSource seamlessly', async () => {
    const schema = makeSchema();
    const rows = makeRows();
    const mockSource: IViewingDataSource<DisplayRecord> = {
      SourceKind: 'runtime',
      Schema: schema,
      Capabilities: {
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        SupportsPagination: false,
        SupportsServerSort: false,
        SupportsServerFilter: false,
        SupportsSearch: true,
        SupportsParameters: false,
      },
      Load: vi.fn(async (): Promise<ViewingDataLoadResult<DisplayRecord>> => ({
        Success: true,
        Rows: rows,
        RowCount: rows.length,
        TotalRowCount: rows.length,
        Schema: schema,
      })),
      GetDisplayConfiguration: () => ({ enabledViewTypeIds: ['Grid', 'Cards'] }),
    };

    component.DataSource = mockSource;
    fixture.detectChanges();
    await fixture.whenStable();

    expect(mockSource.Load).toHaveBeenCalled();
    expect(component.RefinedData.length).toBe(3);
    expect('InternalNotes' in component.RefinedData[0]).toBe(false);
  });
});
