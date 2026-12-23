import { describe, it, expect, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJQueryEntityExtended } from '@memberjunction/core-entities';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import { renderComponentFixture, query, text, capture } from '@memberjunction/ng-test-utils';
import {
  DataViewerRelatedRecordEventArgs,
  type AfterViewTypeSwitchEventArgs,
  type BeforeViewTypeSwitchEventArgs,
  type DataViewerDataRequest,
  type DataViewerRowEventArgs,
  type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import { QueryViewerComponent } from './query-viewer.component';
import type {
  QueryEntityLinkClickEvent,
  QueryGridSelectionMode,
  QueryGridStateChangedEvent,
  QueryGridVisualConfig,
} from '../query-data-grid/models/query-grid-types';

/**
 * DOM coverage for <mj-query-viewer>:
 * - Grid view mounts full-featured <mj-query-data-grid> (export provider, multi-select, links, column state).
 * - Non-Grid modalities mount <mj-data-viewer> in read-only mode.
 * - Export() delegates cleanly to the active surface.
 * - Header view-type switcher lists all 13 built-in modalities.
 */

@Component({ standalone: true, selector: 'mj-query-data-grid', template: '' })
class QueryDataGridStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryInfo: MJQueryEntityExtended | null = null;
  @Input() Data: Record<string, unknown>[] = [];
  @Input() ExportDataProvider: (() => Promise<Record<string, unknown>[]>) | null = null;
  @Input() ParameterValues: unknown = null;
  @Input() TotalRowCount = 0;
  @Input() PageNumber = 1;
  @Input() PageSize = 100;
  @Input() SelectionMode: QueryGridSelectionMode = 'single';
  @Input() ShowToolbar = true;
  @Input() VisualConfig: QueryGridVisualConfig = {};
  @Input() IsLoading = false;
  @Output() PageChange = new EventEmitter<unknown>();
  @Output() EntityLinkClick = new EventEmitter<QueryEntityLinkClickEvent>();
  @Output() RowDoubleClick = new EventEmitter<unknown>();
  @Output() SelectionChange = new EventEmitter<unknown>();
  @Output() GridStateChange = new EventEmitter<QueryGridStateChangedEvent>();
  @Output() RefreshRequest = new EventEmitter<void>();

  public Export = vi.fn().mockResolvedValue({ success: true });
}

@Component({ standalone: true, selector: 'mj-data-viewer', template: '' })
class DataViewerStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Schema: unknown = null;
  @Input() Data: unknown = [];
  @Input() DisplayConfiguration: IDisplayConfiguration | null = null;
  @Input() ActiveViewType = 'Grid';
  @Input() ViewTypes: readonly ViewTypeRowLike[] | null = null;
  @Input() SelectedKeys: string[] = [];
  @Input() ReadOnly = true;
  @Input() Loading = false;
  @Input() TotalRowCount = 0;
  @Input() ShowToolbar = true;
  @Input() ShowViewSwitcher = true;
  @Input() ShowSearchBar = true;
  @Input() AllowViewSwitch = true;
  @Input() AriaLabel = '';
  @Output() BeforeViewTypeSwitch = new EventEmitter<BeforeViewTypeSwitchEventArgs>();
  @Output() AfterViewTypeSwitch = new EventEmitter<AfterViewTypeSwitchEventArgs>();
  @Output() DisplayConfigurationChange = new EventEmitter<IDisplayConfiguration>();
  @Output() BeforeRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() BeforeRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() AfterRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() BeforeRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() AfterRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() SelectionChange = new EventEmitter<string[]>();
  @Output() DataRequest = new EventEmitter<DataViewerDataRequest>();
  @Output() RefreshRequested = new EventEmitter<void>();

  public Export = vi.fn().mockResolvedValue(true);
}

@Component({ standalone: true, selector: 'mj-pagination', template: '' })
class PaginationStub {
  @Input() TotalRowCount = 0;
  @Input() PageSize = 100;
  @Input() PageNumber = 1;
  @Output() PageChange = new EventEmitter<unknown>();
}

@Component({ standalone: true, selector: 'mj-query-parameter-form', template: '' })
class ParamFormStub {
  @Input() QueryInfo: MJQueryEntityExtended | null = null;
  @Input() InitialValues: unknown;
  @Input() IsOpen = false;
  @Input() ReadOnlyParameters: string[] = [];
  @Output() ParametersSubmit = new EventEmitter<unknown>();
  @Output() Close = new EventEmitter<void>();
}

@Component({ standalone: true, selector: 'mj-query-info-panel', template: '' })
class InfoPanelStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryInfo: MJQueryEntityExtended | null = null;
  @Input() Visible = false;
  @Output() Close = new EventEmitter<void>();
  @Output() OpenRecord = new EventEmitter<unknown>();
  @Output() CompositionTokenClick = new EventEmitter<unknown>();
}

const CHILDREN = [QueryDataGridStub, DataViewerStub, PaginationStub, ParamFormStub, InfoPanelStub];
const query_ = (params: unknown[] = []) =>
  ({ ID: 'q1', Name: 'Active Members', Category: 'Reports', QueryParameters: params } as unknown as MJQueryEntityExtended);
const QUERY = query_();

interface State {
  QueryInfo?: MJQueryEntityExtended | null;
  queryId?: string;
  LastError?: string | null;
  HasRun?: boolean;
  QueryTotalRowCount?: number;
  ActiveViewType?: string;
  SelectionMode?: QueryGridSelectionMode;
  PersistState?: boolean;
}
const render = (state: State = {}) =>
  renderComponentFixture(QueryViewerComponent, {
    imports: CHILDREN,
    declarations: [QueryViewerComponent],
    setup: (c) => {
      const priv = c as unknown as { _queryId: string | null };
      if (state.queryId !== undefined) priv._queryId = state.queryId;
      if (state.QueryInfo !== undefined) c.QueryInfo = state.QueryInfo;
      if (state.LastError !== undefined) c.LastError = state.LastError;
      if (state.HasRun !== undefined) c.HasRun = state.HasRun;
      if (state.QueryTotalRowCount !== undefined) c.QueryTotalRowCount = state.QueryTotalRowCount;
      if (state.ActiveViewType !== undefined) c.ActiveViewType = state.ActiveViewType;
      if (state.SelectionMode !== undefined) c.SelectionMode = state.SelectionMode;
      if (state.PersistState !== undefined) c.PersistState = state.PersistState;
    },
  });
type Fx = ReturnType<typeof render>;
const gridStub = (f: Fx) => f.debugElement.query(By.directive(QueryDataGridStub))?.componentInstance as QueryDataGridStub | undefined;
const viewerStub = (f: Fx) => f.debugElement.query(By.directive(DataViewerStub))?.componentInstance as DataViewerStub | undefined;
const actionBtns = (f: Fx) => Array.from(f.nativeElement.querySelectorAll('.query-actions .btn')) as HTMLElement[];

describe('QueryViewerComponent (DOM)', () => {
  it('shows the no-query state when no query is selected', () => {
    const f = render({});
    expect(query(f, '.no-query-state')).not.toBeNull();
    expect(text(f, '.no-query-state .state-message')).toContain('Select a query');
  });

  it('renders the header with the query name, view-type switcher, and WCAG region semantics', () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1' });
    expect(text(f, '.query-name')).toBe('Active Members');
    expect(query(f, '.query-viewer-container')?.getAttribute('role')).toBe('region');
    expect(query(f, '.query-viewer-container')?.getAttribute('aria-label')).toBe('Active Members');
    expect(query(f, '.mj-qv-sr-only')?.getAttribute('aria-live')).toBe('polite');
    const select = query(f, 'select.view-type-select') as HTMLSelectElement | null;
    expect(select).not.toBeNull();
    expect(select!.options.length).toBe(13);
  });

  it('mounts <mj-query-data-grid> for Grid view with multi-select and ExportDataProvider bound', async () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1', SelectionMode: 'multiple', QueryTotalRowCount: 42 });
    const grid = gridStub(f);
    expect(grid).toBeTruthy();
    expect(viewerStub(f)).toBeUndefined();
    expect(grid!.SelectionMode).toBe('multiple');
    expect(grid!.ExportDataProvider).toBe(f.componentInstance.FetchAllRowsForExport);
    expect(grid!.TotalRowCount).toBe(42);

    f.componentInstance.DataGrid = grid as unknown as typeof f.componentInstance.DataGrid;
    const exported = await f.componentInstance.Export('csv', 'members');
    expect(exported).toBe(true);
    expect(grid!.Export).toHaveBeenCalledWith({ format: 'csv', fileName: 'members' }, true);
  });

  it('mounts <mj-data-viewer> in read-only mode for non-Grid views and bridges EntityLinkClick & Export', async () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1', ActiveViewType: 'Chart', QueryTotalRowCount: 42, PersistState: false });
    const dv = viewerStub(f);
    expect(dv).toBeTruthy();
    expect(gridStub(f)).toBeUndefined();
    expect(dv!.ReadOnly).toBe(true);
    expect(dv!.AriaLabel).toBe('Active Members');
    expect(dv!.TotalRowCount).toBe(42);
    expect(dv!.ActiveViewType).toBe('Chart');

    f.componentInstance.QueryData = [{ MemberID: 'm-1', FullName: 'Ada' }];
    const out = capture<QueryEntityLinkClickEvent>(f.componentInstance.EntityLinkClick);
    const args = new DataViewerRelatedRecordEventArgs(null, 'Members', 'm-1', 'MemberID', false);
    dv!.BeforeRelatedRecordOpen.emit(args);
    expect(out).toEqual([
      {
        entityName: 'Members',
        recordId: 'm-1',
        column: null,
        rowData: { MemberID: 'm-1', FullName: 'Ada' },
      },
    ]);

    f.componentInstance.DataViewer = dv as unknown as typeof f.componentInstance.DataViewer;
    const exported = await f.componentInstance.Export('svg');
    expect(exported).toBe(true);
    expect(dv!.Export).toHaveBeenCalledWith('svg');
  });

  it('shows the load-error state with role="alert" when a query id has no resolvable query', () => {
    const f = render({ queryId: 'q1', QueryInfo: null, LastError: 'Query not found' });
    const err = query(f, '.error-state');
    expect(err).not.toBeNull();
    expect(err?.getAttribute('role')).toBe('alert');
    expect(text(f, '.error-state .state-message')).toBe('Query not found');
  });

  it('shows the execution-error banner when a run fails', () => {
    const err = query(render({ QueryInfo: QUERY, queryId: 'q1', LastError: 'boom', HasRun: true }), '.execution-error');
    expect(err).not.toBeNull();
    expect(err?.getAttribute('role')).toBe('alert');
  });

  it('shows only the info button when the query has no parameters', () => {
    expect(actionBtns(render({ QueryInfo: query_([]), queryId: 'q1' })).length).toBe(1);
  });

  it('shows the parameters button when the query has parameters', () => {
    expect(actionBtns(render({ QueryInfo: query_([{ Name: 'p1' }]), queryId: 'q1' })).length).toBeGreaterThanOrEqual(2);
  });
});
