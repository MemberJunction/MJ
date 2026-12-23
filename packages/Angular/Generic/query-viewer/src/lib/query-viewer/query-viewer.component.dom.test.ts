import { describe, it, expect } from 'vitest';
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
import type { QueryEntityLinkClickEvent } from '../query-data-grid/models/query-grid-types';

/**
 * DOM coverage for <mj-query-viewer> (L3A wrapper over <mj-data-viewer> + SavedQueryDataSource).
 * Covers the no-query state, header, <mj-data-viewer> mount + input pass-through + output bridging,
 * both error states, WCAG region/toolbar semantics, and the parameters-button gate.
 */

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

const CHILDREN = [DataViewerStub, PaginationStub, ParamFormStub, InfoPanelStub];
const query_ = (params: unknown[] = []) =>
  ({ ID: 'q1', Name: 'Active Members', Category: 'Reports', QueryParameters: params } as unknown as MJQueryEntityExtended);
const QUERY = query_();

interface State {
  QueryInfo?: MJQueryEntityExtended | null;
  queryId?: string;
  LastError?: string | null;
  HasRun?: boolean;
  QueryTotalRowCount?: number;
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
    },
  });
type Fx = ReturnType<typeof render>;
const viewerStub = (f: Fx) => f.debugElement.query(By.directive(DataViewerStub))?.componentInstance as DataViewerStub | undefined;
const actionBtns = (f: Fx) => Array.from(f.nativeElement.querySelectorAll('.query-actions .btn')) as HTMLElement[];

describe('QueryViewerComponent (DOM)', () => {
  it('shows the no-query state when no query is selected', () => {
    const f = render({});
    expect(query(f, '.no-query-state')).not.toBeNull();
    expect(text(f, '.no-query-state .state-message')).toContain('Select a query');
  });

  it('renders the header with the query name and WCAG region semantics', () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1' });
    expect(text(f, '.query-name')).toBe('Active Members');
    expect(query(f, '.query-viewer-container')?.getAttribute('role')).toBe('region');
    expect(query(f, '.query-viewer-container')?.getAttribute('aria-label')).toBe('Active Members');
    expect(query(f, '.mj-qv-sr-only')?.getAttribute('aria-live')).toBe('polite');
  });

  it('mounts <mj-data-viewer> in read-only mode with QueryInfo AriaLabel and total count', () => {
    const dv = viewerStub(render({ QueryInfo: QUERY, queryId: 'q1', QueryTotalRowCount: 42 }));
    expect(dv).toBeTruthy();
    expect(dv!.ReadOnly).toBe(true);
    expect(dv!.AriaLabel).toBe('Active Members');
    expect(dv!.TotalRowCount).toBe(42);
    expect(dv!.ActiveViewType).toBe('Grid');
  });

  it('translates <mj-data-viewer> BeforeRelatedRecordOpen into EntityLinkClick', () => {
    const f = render({ QueryInfo: QUERY, queryId: 'q1' });
    f.componentInstance.QueryData = [{ MemberID: 'm-1', FullName: 'Ada' }];
    const out = capture<QueryEntityLinkClickEvent>(f.componentInstance.EntityLinkClick);
    const args = new DataViewerRelatedRecordEventArgs(null, 'Members', 'm-1', 'MemberID', false);
    viewerStub(f)!.BeforeRelatedRecordOpen.emit(args);
    expect(out).toEqual([
      {
        entityName: 'Members',
        recordId: 'm-1',
        column: null,
        rowData: { MemberID: 'm-1', FullName: 'Ada' },
      },
    ]);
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
