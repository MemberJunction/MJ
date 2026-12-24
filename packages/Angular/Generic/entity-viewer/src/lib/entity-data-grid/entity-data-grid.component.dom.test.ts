import { AgentComponentDirectory } from '@memberjunction/ui-primitives-core/angular';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { renderComponentFixture, query, text, capture, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { EntityInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { EntityDataGridComponent } from './entity-data-grid.component';
import { GRID_DENSITY_ROW_HEIGHT, type GridDensityMode } from '@memberjunction/viewing-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { GridContextMenuComponent } from './grid-context-menu/grid-context-menu.component';
import { GridBulkActionBarComponent } from './grid-bulk-action-bar/grid-bulk-action-bar.component';
import { GridBulkEditStudioComponent } from './grid-bulk-edit-studio/grid-bulk-edit-studio.component';
import { ExportService } from '@memberjunction/ng-export-service';
import { ExcelAddinClient } from '@memberjunction/excel-addin';

// The grid checks, per entity, whether Send Message applies. These specs cover toolbar chrome with a
// stub provider that has no RunViews, so the communication engine is stubbed to "no message types".
vi.mock('@memberjunction/communication-types', () => ({
  CommunicationEngineBase: {
    GetProviderInstance: () => ({ Config: async () => {}, Metadata: { EntityCommunicationMessageTypes: [] } }),
  },
}));

/**
 * DOM coverage for <mj-entity-data-grid> — the AG-Grid-backed entity grid (~10×, the largest Generic
 * component). The grid body (AG-Grid) is out of scope for a DOM unit, so the specs cover the toolbar
 * chrome: visibility, the row count, and the New / Refresh actions with their outputs. All 7 heavy
 * children (AG-Grid, pagination, export-dialog, recycle-bin-chip, entity-action-ux-host, empty-state,
 * loading) are stubbed; ExportService is faked and Refresh() (a data reload) is stubbed.
 */

@Component({ standalone: true, selector: 'ag-grid-angular', template: '' })
class AgGridStub {
  @Input() cacheBlockSize: unknown; @Input() cacheOverflowSize: unknown; @Input() columnDefs: unknown; @Input() defaultColDef: unknown;
  @Input() getRowId: unknown; @Input() headerHeight: unknown; @Input() infiniteInitialRowCount: unknown; @Input() maxBlocksInCache: unknown;
  @Input() rowData: unknown; @Input() rowHeight: unknown; @Input() rowModelType: unknown; @Input() rowSelection: unknown;
  @Input() suppressCellFocus: unknown; @Input() theme: unknown;
}
@Component({ standalone: true, selector: 'mj-pagination', template: '<div class="pagination-stub"></div>' })
class PaginationStub { @Input() IsLoading = false; @Input() PageNumber = 1; @Input() PageSize = 100; @Input() TotalRowCount = 0; }
@Component({ standalone: true, selector: 'mj-export-dialog', template: '' })
class ExportDialogStub { @Input() config: unknown; @Input() visible = false; }
@Component({ standalone: true, selector: 'mj-recycle-bin-chip', template: '<div class="recycle-stub"></div>' })
class RecycleChipStub { @Input() Provider: unknown; @Input() EntityName: string | null = null; }
@Component({ standalone: true, selector: 'mj-entity-action-ux-host', template: '' })
class ActionHostStub { @Input() Context: unknown; @Input() DriverClass = ''; }

const CHILDREN = [
  AgGridStub,
  PaginationStub,
  ExportDialogStub,
  RecycleChipStub,
  ActionHostStub,
  StubEmptyStateComponent,
  StubLoadingComponent,
  MJButtonDirective,
  GridContextMenuComponent,
  GridBulkActionBarComponent,
  GridBulkEditStudioComponent,
];
type RefreshProto = { Refresh: () => Promise<void> };

function render(inputs: Record<string, unknown> = {}, rowCount = 0, entityInfo: EntityInfo | null = null) {
  vi.spyOn(EntityDataGridComponent.prototype as unknown as RefreshProto, 'Refresh').mockResolvedValue(undefined);
  return renderComponentFixture(EntityDataGridComponent, {
    imports: CHILDREN,
    declarations: [EntityDataGridComponent],
    providers: [{ provide: ExportService, useValue: {} }],
    inputs: { ShowToolbar: true, ...inputs },
    setup: (c) => {
      const priv = c as unknown as { totalRowCount: number; _entityInfo: EntityInfo | null };
      priv.totalRowCount = rowCount;
      if (entityInfo) {
        priv._entityInfo = entityInfo;
      }
    },
  });
}
type Fx = ReturnType<typeof render>;

afterEach(() => vi.restoreAllMocks());

@Component({
  standalone: false,
  template: '<mj-entity-data-grid (AfterRowDoubleClick)="opened.push(1)" /><mj-entity-data-grid (AfterRowDoubleClick)="opened.push(2)" />'
})
class TwoGridDashboard {
  public readonly opened: number[] = [];
}

describe('Grid agent discovery', () => {
  it('addresses only the requested grid on a dashboard with no agent declarations', async () => {
    vi.spyOn(EntityDataGridComponent.prototype, 'Refresh').mockResolvedValue(undefined);
    const fixture = renderComponentFixture(TwoGridDashboard, {
      imports: CHILDREN,
      declarations: [TwoGridDashboard, EntityDataGridComponent],
      providers: [{ provide: ExportService, useValue: {} }]
    });
    const grids = fixture.debugElement.queryAll(node => node.providerTokens.includes(EntityDataGridComponent));
    expect(grids).toHaveLength(2);
    for (const child of grids) {
      const grid = child.injector.get(EntityDataGridComponent);
      Object.defineProperty(grid, 'CurrentGridUser', { value: null });
      Object.defineProperty(grid, '_entityInfo', { value: ANIMALS });
      const [data] = grid['buildGridRows']([{ Name: 'Private name' }], 0);
      Object.defineProperty(grid, 'gridApi', { value: {
        isDestroyed: () => false, getEditingCells: () => [], getDisplayedRowCount: () => 1,
        getDisplayedRowAtIndex: () => ({ data }), getAllDisplayedColumns: () => []
      } });
    }
    const directory = fixture.debugElement.injector.get(AgentComponentDirectory);
    const entries = (await directory.Dispatch({ operation: 'describe' })).Data?.Components;
    if (!Array.isArray(entries)) throw new Error('Expected a directory');
    expect(entries).toMatchObject([{ Type: 'grid' }, { Type: 'grid' }]);
    expect(entries[0].ID).not.toEqual(entries[1].ID);
    const result = await directory.Dispatch({
      operation: 'execute', component: String(entries[1].ID), action: 'openRow', parameters: { row: 1 }
    });
    expect(result.Success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Private name');
    expect(fixture.componentInstance.opened).toEqual([2]);
  });
});

describe('EntityDataGridComponent (DOM)', () => {
  it('only materializes the selection for an open bulk editor', () => {
    const f = render();
    const grid = f.componentInstance;
    const read = vi.spyOn(grid, 'SelectedRowDataForBulk', 'get').mockReturnValue([{ ID: 'one' }]);
    f.detectChanges();
    expect(read).not.toHaveBeenCalled();
    grid.OnOpenBulkEditDialog();
    f.detectChanges();
    expect(read).toHaveBeenCalled();
    grid.OnBulkEditCancelled();
    read.mockClear();
    f.detectChanges();
    expect(read).not.toHaveBeenCalled();
    read.mockReturnValue([{ ID: 'replacement' }]);
    grid.OnOpenBulkEditDialog();
    f.detectChanges();
    expect(read).toHaveBeenCalled();
  });

  it('preserves AG Grid pagination page (clamped to valid range) and viewport scrollTop across OnBulkEditCompleted', async () => {
    interface FakeBulkEditGridApi {
      isDestroyed(): boolean;
      getGridOption(k: string): boolean | undefined;
      paginationGetCurrentPage(): number;
      paginationGetTotalPages(): number;
      paginationGoToPage(p: number): void;
    }
    const f = render();
    const grid = f.componentInstance;
    const viewport = document.createElement('div');
    viewport.className = 'ag-body-viewport';
    viewport.scrollTop = 320;
    f.nativeElement.appendChild(viewport);

    const goToPage = vi.fn();
    let totalPages = 5;
    const fakeGridApi: FakeBulkEditGridApi = {
      isDestroyed: () => false,
      getGridOption: (k: string) => (k === 'pagination' ? true : undefined),
      paginationGetCurrentPage: () => 3,
      paginationGetTotalPages: () => totalPages,
      paginationGoToPage: goToPage,
    };
    Object.defineProperty(grid, 'gridApi', { value: fakeGridApi, writable: true, configurable: true });
    const refreshSpy = vi.spyOn(grid, 'Refresh').mockImplementation(async () => {
      viewport.scrollTop = 0; // Simulate AG Grid resetting viewport scroll on rowData replace
    });

    await grid.OnBulkEditCompleted({ success: true, totalAttempted: 2, updatedCount: 2, batchCount: 1, failedBatchIndices: [] });
    await Promise.resolve();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(goToPage).toHaveBeenCalledWith(3);
    expect(viewport.scrollTop).toBe(320);

    // Clamps to last valid page when total pages shrank after bulk edit
    goToPage.mockClear();
    totalPages = 2;
    await grid.OnBulkEditCompleted({
      Success: true,
      Mode: 'apply',
      TotalAttempted: 2,
      ChangedRecordCount: 2,
      UpdatedCount: 2,
      SkippedCount: 0,
      FailedCount: 0,
      FailedRecordKeys: [],
      Diffs: [],
      ValidationErrors: [],
      Warnings: [],
    });
    await Promise.resolve();
    expect(goToPage).toHaveBeenCalledWith(1);
    expect(viewport.scrollTop).toBe(320);
  });

  it('renders <mj-grid-bulk-edit-studio> (not legacy dialog) when bulk edit is opened', () => {
    const f = render();
    f.componentInstance.OnOpenBulkEditDialog();
    f.detectChanges();
    expect(query(f, 'mj-grid-bulk-edit-studio')).not.toBeNull();
    expect(query(f, 'mj-grid-bulk-edit-dialog')).toBeNull();
  });

  // Pinned because a broken template expression still type-checks and would pass a presence check.
  it('names the entity in the empty-state title once metadata is set', () => {
    const named = { DisplayNamePlural: 'Accounts' } as unknown as EntityInfo;
    expect(text(render({}, 0, named), '.stub-empty-title')).toBe('No Accounts to display');
  });

  it('falls back to the generic empty-state title before metadata is set', () => {
    expect(text(render(), '.stub-empty-title')).toBe('No data to display');
  });

  it('renders the toolbar when ShowToolbar is true', () => {
    expect(query(render({ ShowToolbar: true }), '.mj-grid-toolbar')).not.toBeNull();
  });

  it('hides the toolbar when ShowToolbar is false', () => {
    expect(query(render({ ShowToolbar: false }), '.mj-grid-toolbar')).toBeNull();
  });

  it('shows the row count in the toolbar', () => {
    expect(query(render({ ShowToolbar: true }, 5), '.row-count')?.textContent).toContain('5');
  });

  it('emits NewButtonClick when the New button is clicked', () => {
    const f = render({ ShowToolbar: true, ShowNewButton: true });
    const out = capture(f.componentInstance.NewButtonClick);
    (query(f, '.mj-grid-toolbar .toolbar-right .toolbar-button') as HTMLElement).click();
    expect(out.length).toBe(1);
  });

  it('emits RefreshButtonClick when the Refresh button is clicked', () => {
    const f = render({ ShowToolbar: true, ShowNewButton: false, ShowRefreshButton: true });
    const out = capture(f.componentInstance.RefreshButtonClick);
    const btns = Array.from(f.nativeElement.querySelectorAll('.toolbar-right .toolbar-button')) as HTMLElement[];
    btns[0].click(); // refresh is the first right-side button when New is hidden
    expect(out.length).toBe(1);
  });

  it('renders the recycle-bin chip when ShowRecycleBin is enabled', () => {
    expect(query(render({ ShowToolbar: true, ShowRecycleBin: true }), '.recycle-stub')).not.toBeNull();
  });
});

/**
 * Issue #4244, at the seam that decides what the user sees: the `columnDefs` handed to AG Grid.
 *
 * Driven through the component's real input pipeline rather than by calling the builder — `[Params]`
 * resolves the entity from the provider and generates the column model from its metadata — because
 * the reported failure is a SEQUENCE: a `[GridState]` describing the previously-viewed entity is
 * still bound when the new entity resolves.
 */
function entity(id: string, name: string, fieldNames: string[]): EntityInfo {
  const table = name.replace(/\W/g, '');
  return new EntityInfo({
    ID: id,
    Name: name,
    Status: 'Active',
    BaseTable: table,
    BaseView: `vw${table}`,
    Fields: fieldNames.map((Name, i) => ({
      ID: `${id}-F${i}`, Name, Type: 'nvarchar', Length: 100, AllowsNull: true, DefaultInView: true,
    })),
  });
}

/** Two entities sharing no field name — the measured `MJ: Animals` -> `MJ: Care Logs` pair. */
const ANIMALS = entity('E0000005-0000-0000-0000-000000000001', 'MJ: Animals', ['Name', 'Species', 'Breed']);
const CARE_LOGS = entity('E0000005-0000-0000-0000-000000000002', 'MJ: Care Logs', ['CareDate', 'CareType', 'PerformedBy']);

/**
 * Input order mirrors `grid-view-renderer`'s template exactly — `[Data]`, `[Params]`, `[GridState]` —
 * and that order is load-bearing. `onParamsChanged()` resets `_gridState`, so a state bound BEFORE
 * `[Params]` is discarded; the renderer binds it AFTER, which is how the previous entity's settings
 * reach the new entity's grid at all. Swapping those two lines hides the bug.
 */
function renderWithGridState(columnNames: string[]) {
  const f = render({
    ShowToolbar: true,
    AllowLoad: false,
    AutoRefreshOnParamsChange: false,
    Provider: { Entities: [ANIMALS, CARE_LOGS], CurrentUser: null } as unknown as IMetadataProvider,
    Data: [
      { CareDate: '2026-09-01', CareType: 'Checkup', PerformedBy: 'A. Vet' },
      { CareDate: '2026-09-02', CareType: 'Feeding', PerformedBy: 'B. Keeper' },
    ],
    Params: { EntityName: CARE_LOGS.Name },
    GridState: { columnSettings: columnNames.map((Name, orderIndex) => ({ Name, orderIndex })) },
  });
  f.detectChanges();
  const defs = (f.componentInstance as unknown as { agColumnDefs: { field?: string }[] }).agColumnDefs;
  return {
    agGridRendered: f.nativeElement.querySelectorAll('ag-grid-angular').length > 0,
    stateWasApplied: !!(f.componentInstance as unknown as { _gridState: unknown })._gridState,
    fields: defs.map(d => d.field ?? '').filter(Boolean),
  };
}

describe('EntityDataGridComponent (DOM) — stale cross-entity grid state (#4244)', () => {
  it("hands AG Grid the new entity's columns, not an empty list", () => {
    const r = renderWithGridState(['Name', 'Species', 'Breed']);
    // Guard the setup: if the stale state never reached the grid the assertion below proves nothing.
    expect(r.stateWasApplied).toBe(true);
    expect(r.agGridRendered).toBe(true);
    expect(r.fields.length).toBeGreaterThan(0);
    expect(r.fields).toEqual(['CareDate', 'CareType', 'PerformedBy']);
  });

  it('still hands AG Grid the saved columns when the state matches the entity', () => {
    const r = renderWithGridState(['CareType', 'CareDate']);
    expect(r.agGridRendered).toBe(true);
    expect(r.fields).toEqual(['CareType', 'CareDate']);
  });
});

/**
 * Unified Export / Open in Excel toolbar control:
 * - Combines static snapshot Export and live Open in Excel behind a single toolbar button when both apply.
 * - Supports both saved views (`Kind: 'View'`) and unscoped `(Default)` entity grids (`Kind: 'Entity'`).
 * - Falls back to a 1-click Export button when Open in Excel does not apply (add-in off, or scoped subgrid).
 */
const SAVED_VIEW_ID = '6C0E0E8B-1F2A-4B3C-9D4E-5F6A7B8C9D0E';
const PEOPLE = entity('9B8A7C6D-5E4F-4321-8765-1A2B3C4D5E6F', 'MJ_BizApps_Common: People', ['FirstName', 'LastName', 'Email']);

function renderForExcel(
  viewID: string | null,
  addinEnabled: boolean,
  inputs: Record<string, unknown> = {},
  entityMetadata: EntityInfo | null = null,
) {
  vi.spyOn(EntityDataGridComponent.prototype as unknown as RefreshProto, 'Refresh').mockResolvedValue(undefined);
  return renderComponentFixture(EntityDataGridComponent, {
    imports: CHILDREN,
    declarations: [EntityDataGridComponent],
    providers: [{ provide: ExportService, useValue: {} }],
    inputs: { ShowToolbar: true, ...inputs },
    setup: (c) => {
      const priv = c as unknown as {
        _viewEntity: { ID: string } | null;
        _entityInfo: EntityInfo | null;
        _excelAddinEnabled: boolean;
      };
      priv._viewEntity = viewID ? { ID: viewID } : null;
      if (entityMetadata) {
        priv._entityInfo = entityMetadata;
      }
      priv._excelAddinEnabled = addinEnabled;
    },
  });
}

describe('EntityDataGridComponent (DOM) — Unified Export & Open in Excel toolbar button', () => {
  it('consolidates Export and Open in Excel into a single disclosure button for a saved view', () => {
    const f = renderForExcel(SAVED_VIEW_ID, true);
    const trigger = query(f, '.excel-menu-trigger') as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger!.getAttribute('aria-expanded')).toBe('false');
    // Menu starts closed — no separate side-by-side Open in Excel button in the toolbar
    expect(query(f, '.excel-action-menu')).toBeNull();
    expect(query(f, '.open-in-excel-button')).toBeNull();

    trigger!.click();
    f.detectChanges();
    expect(trigger!.getAttribute('aria-expanded')).toBe('true');
    expect(query(f, '.excel-action-menu')).not.toBeNull();
    expect(query(f, '.excel-action-menu .open-in-excel-button')).not.toBeNull();
    expect(query(f, '.excel-action-menu .export-snapshot-button')).not.toBeNull();
  });

  it('offers Open in Excel on an unscoped (Default) entity grid and sends Kind: Entity', async () => {
    const open = vi.spyOn(ExcelAddinClient.Instance, 'OpenInExcel').mockResolvedValue({ Success: true, FileName: 'People.xlsx' });
    const f = renderForExcel(null, true, { AllowLoad: false, AutoRefreshOnParamsChange: false }, PEOPLE);
    const trigger = query(f, '.excel-menu-trigger') as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    trigger!.click();
    f.detectChanges();

    const openBtn = query(f, '.excel-action-menu .open-in-excel-button') as HTMLButtonElement | null;
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    await f.whenStable();

    expect(query(f, '.excel-action-menu')).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toEqual([{ Kind: 'Entity', ID: PEOPLE.ID }]);
  });

  it('keeps a 1-click Export button (no Excel dropdown) for a scoped subgrid with ExtraFilter and no saved view', () => {
    const f = renderForExcel(
      null,
      true,
      {
        AllowLoad: false,
        AutoRefreshOnParamsChange: false,
        Provider: { Entities: [PEOPLE], CurrentUser: null } as unknown as IMetadataProvider,
        Params: { EntityName: PEOPLE.Name, ExtraFilter: "OrganizationID = '1'" },
      },
      PEOPLE,
    );
    f.detectChanges();
    expect(query(f, '.excel-menu-trigger')).toBeNull();
    expect(query(f, '.export-snapshot-button')).not.toBeNull();
  });

  it('keeps a 1-click Export button when the host does not serve the add-in', () => {
    const offHost = renderForExcel(SAVED_VIEW_ID, false);
    expect(query(offHost, '.excel-menu-trigger')).toBeNull();
    expect(query(offHost, '.export-snapshot-button')).not.toBeNull();
  });

  it('keeps a 1-click Export button when ShowOpenInExcelButton is false', () => {
    const hiddenInput = renderForExcel(SAVED_VIEW_ID, true, { ShowOpenInExcelButton: false });
    expect(query(hiddenInput, '.excel-menu-trigger')).toBeNull();
    expect(query(hiddenInput, '.export-snapshot-button')).not.toBeNull();
  });

  it('asks the add-in client for a workbook of the saved view from the unified menu', async () => {
    const open = vi.spyOn(ExcelAddinClient.Instance, 'OpenInExcel').mockResolvedValue({ Success: true, FileName: 'View.xlsx' });
    const f = renderForExcel(SAVED_VIEW_ID, true);
    (query(f, '.excel-menu-trigger') as HTMLElement).click();
    f.detectChanges();
    (query(f, '.excel-action-menu .open-in-excel-button') as HTMLElement).click();
    await f.whenStable();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toEqual([{ Kind: 'View', ID: SAVED_VIEW_ID }]);
    expect(f.componentInstance.IsOpeningInExcel).toBe(false);
  });

  it('opens the saved view when SavedViewID is passed via entity-viewer (_viewEntity is null)', async () => {
    const open = vi.spyOn(ExcelAddinClient.Instance, 'OpenInExcel').mockResolvedValue({ Success: true, FileName: 'View.xlsx' });
    open.mockClear();
    const f = renderForExcel(null, true, { SavedViewID: SAVED_VIEW_ID }, PEOPLE);
    (query(f, '.excel-menu-trigger') as HTMLElement).click();
    f.detectChanges();
    (query(f, '.excel-action-menu .open-in-excel-button') as HTMLElement).click();
    await f.whenStable();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toEqual([{ Kind: 'View', ID: SAVED_VIEW_ID }]);
  });

  it('dismisses the unified menu on Escape', () => {
    const f = renderForExcel(SAVED_VIEW_ID, true);
    (query(f, '.excel-menu-trigger') as HTMLElement).click();
    f.detectChanges();
    expect(query(f, '.excel-action-menu')).not.toBeNull();

    const wrapper = query(f, '.toolbar-excel-dropdown') as HTMLElement;
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    expect(query(f, '.excel-action-menu')).toBeNull();
  });

  it('renders a direct Open in Excel button when ShowExportButton is explicitly false', () => {
    const f = renderForExcel(SAVED_VIEW_ID, true, { ShowExportButton: false });
    expect(query(f, '.excel-menu-trigger')).toBeNull();
    expect(query(f, '.open-in-excel-button')).not.toBeNull();
  });

  it('wraps the toolbar in a container-query host with semantic toolbar ARIA and primary/secondary responsive classes', () => {
    const f = render({
      ShowToolbar: true,
      ShowNewButton: true,
      ShowRefreshButton: true,
      ShowExportButton: true,
      ShowAddToListButton: true,
    });
    const host = query(f, '.mj-grid-toolbar-host');
    const toolbar = query(f, '.mj-grid-toolbar-host > .mj-grid-toolbar');
    expect(host).not.toBeNull();
    expect(toolbar?.getAttribute('role')).toBe('toolbar');
    expect(toolbar?.getAttribute('aria-label')).toBe('Grid actions');

    const newBtn = query(f, '.toolbar-btn-primary');
    expect(newBtn?.getAttribute('aria-label')).toBe('Create new record');
    const secondaryBtns = f.nativeElement.querySelectorAll('.toolbar-btn-secondary');
    expect(secondaryBtns.length).toBeGreaterThanOrEqual(3);
  });

  it('hides the row density selector in the grid toolbar by default', () => {
    const hidden = render({ ShowToolbar: true });
    expect(query(hidden, '[data-testid="grid-density-selector"]')).toBeNull();
  });

  it('renders the row density selector in the grid toolbar when ShowDensitySelector is true', () => {
    const shown = render({ ShowToolbar: true, ShowDensitySelector: true, Density: 'comfortable' });
    const selector = query(shown, '.mj-grid-toolbar [data-testid="grid-density-selector"]');
    expect(selector).not.toBeNull();
    expect(shown.nativeElement.querySelectorAll('[data-testid="grid-density-selector"] [data-density]').length).toBe(3);
    expect(query(shown, '[data-density="comfortable"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(query(shown, '[data-density="compact"]')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('updates Density, RowHeight, and emits DensityChange when a grid toolbar density button is clicked', () => {
    const f = render({ ShowToolbar: true, ShowDensitySelector: true, Density: 'comfortable' });
    const comp = f.componentInstance;
    const densityChanges = capture<GridDensityMode>(comp.DensityChange);
    const setGridOption = vi.fn();
    const resetRowHeights = vi.fn();
    (comp as unknown as { gridApi: { setGridOption: typeof setGridOption; resetRowHeights: typeof resetRowHeights } }).gridApi = {
      setGridOption,
      resetRowHeights,
    };

    const compactBtn = query(f, '[data-testid="grid-density-selector"] [data-density="compact"]') as HTMLButtonElement;
    compactBtn.click();
    f.detectChanges();

    expect(comp.Density).toBe('compact');
    expect(comp.RowHeight).toBe(GRID_DENSITY_ROW_HEIGHT.compact);
    expect(densityChanges).toEqual(['compact']);
    expect(setGridOption).toHaveBeenCalledWith('rowHeight', GRID_DENSITY_ROW_HEIGHT.compact);
    expect(resetRowHeights).toHaveBeenCalledTimes(1);
    expect(compactBtn.getAttribute('aria-pressed')).toBe('true');

    const spaciousBtn = query(f, '[data-testid="grid-density-selector"] [data-density="spacious"]') as HTMLButtonElement;
    spaciousBtn.click();
    f.detectChanges();

    expect(comp.Density).toBe('spacious');
    expect(comp.RowHeight).toBe(GRID_DENSITY_ROW_HEIGHT.spacious);
    expect(densityChanges).toEqual(['compact', 'spacious']);
    expect(spaciousBtn.getAttribute('aria-pressed')).toBe('true');
  });
});
