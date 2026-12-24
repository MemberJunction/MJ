import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { MJUserViewEntityExtended, MJViewTypeEntity } from '@memberjunction/core-entities';
import { createFakeProvider, renderComponentFixture, query, text, StubEmptyStateComponent, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { ApplyUniversalRefinements } from '@memberjunction/ng-data-viewer';
import { EntityViewerComponent } from './entity-viewer.component';
import { GridBulkEditStudioComponent } from '../entity-data-grid/grid-bulk-edit-studio/grid-bulk-edit-studio.component';
import { ViewTypeEngine } from '../view-types/view-type.engine';
import { GanttViewType } from '../view-types/descriptors/gantt-view-type';
import { GraphViewType } from '../view-types/descriptors/graph-view-type';
import { HierarchyViewType } from '../view-types/descriptors/hierarchy-view-type';
import { BaseViewTypeDescriptor, type IViewTypeDescriptor, type ViewRelatedRecordNavigation,
  type ViewDataRequest, type ViewDrilldownFilterRequest } from '../view-types/view-type.contracts';

/**
 * DOM coverage for <mj-entity-viewer> — the container that renders an entity's records through a
 * pluggable view type, with a header (filter / view-type switcher / record count) + recycle bin (~7×).
 * The plug-in view rendering + data loading run in ngOnInit (stubbed) and via ViewTypeEngine/provider;
 * these cover the container's own chrome by driving public state: the no-entity empty state, the header
 * + record count, the view-type switcher, the recycle-bin chip, the loading state, and the no-records
 * empty state. The switcher / recycle-chip children are stubbed.
 */

@Component({ standalone: true, selector: 'mj-view-type-switcher', template: '<div class="switcher-stub"></div>' })
class SwitcherStub { @Input() ActiveViewTypeID: string | null = null; @Input() Entity: EntityInfo | null = null; @Input() Provider: unknown;
  @Input() GeoResolver: unknown;
  @Output() ViewTypeSelected = new EventEmitter<unknown>(); }
@Component({ standalone: true, selector: 'mj-recycle-bin-chip', template: '<div class="recycle-stub"></div>' })
class RecycleChipStub { @Input() Provider: unknown; @Input() EntityName: string | null = null; }
@Component({ standalone: true, selector: 'mj-data-viewer', template: '<div class="data-viewer-stub"></div>' })
class DataViewerStub {
  @Input() AllowDrilldownNavigation?: boolean;
  @Input() Provider: unknown;
  @Input() GeoResolver: unknown;
  @Input() Schema: unknown;
  @Input() Data: unknown;
  @Input() DisplayConfiguration: unknown;
  @Input() ActiveViewType = 'Grid';
  @Input() ViewTypes: unknown;
  @Input() SelectedKeys: unknown;
  @Input() ReadOnly = true;
  @Input() Loading = false;
  @Input() TotalRowCount = 0;
  @Input() ShowToolbar = false;
  @Input() ShowViewSwitcher = false;
  @Input() ShowSearchBar = false;
  @Input() AriaLabel = '';
  @Input() DetailRowHeightPx: number | null = null;
  @Input() AllowMultiSelect: boolean | undefined = undefined;
  @Input() MultiSelectActive = false;
}

const CHILDREN = [SwitcherStub, RecycleChipStub, DataViewerStub, StubEmptyStateComponent, StubLoadingComponent, GridBulkEditStudioComponent];
const ENTITY = { Name: 'Accounts' } as unknown as EntityInfo;
type OnInitProto = { ngOnInit: () => void };

interface State { entity?: EntityInfo | null; IsLoading?: boolean; ShowRecycleBin?: boolean; records?: Record<string, unknown>[]; filteredCount?: number; totalCount?: number; config?: Record<string, unknown>;
  view?: { PropertiesObject: unknown[] | null }; properties?: Record<string, unknown> | null; runError?: string | null }
function render(state: State = {}) {
  vi.spyOn(EntityViewerComponent.prototype as unknown as OnInitProto, 'ngOnInit').mockImplementation(() => undefined);
  return renderComponentFixture(EntityViewerComponent, {
    imports: CHILDREN,
    declarations: [EntityViewerComponent],
    inputs: { Records: state.records ?? [] },
    setup: (c) => {
      const priv = c as unknown as { _entity: EntityInfo | null; IsLoading: boolean; ShowRecycleBin: boolean; FilteredRecordCount: number; TotalRecordCount: number; Config: Record<string, unknown> };
      priv._entity = state.entity ?? null;
      priv.IsLoading = state.IsLoading ?? false;
      priv.ShowRecycleBin = state.ShowRecycleBin ?? false;
      priv.FilteredRecordCount = state.filteredCount ?? 0;
      priv.TotalRecordCount = state.totalCount ?? 0;
      if (state.config) {
        priv.Config = state.config;
      }
      const viewPriv = c as unknown as { _viewEntity: unknown; _properties: unknown; ViewRunError: string | null };
      viewPriv._viewEntity = state.view ?? null;
      viewPriv._properties = state.properties ?? null;
      viewPriv.ViewRunError = state.runError ?? null;
    },
  });
}
type Fx = ReturnType<typeof render>;

afterEach(() => vi.restoreAllMocks());

@Component({ standalone: true, template: '' })
class LifecycleRenderer {
  readonly recordSelected = new EventEmitter<object>();
  readonly recordOpened = new EventEmitter<object>();
  readonly configChanged = new EventEmitter<object>();
  readonly OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
  readonly DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();
  readonly createRecordRequested = new EventEmitter<void>();
  readonly dataRequest = new EventEmitter<ViewDataRequest>();
  readonly configureRequested = new EventEmitter<void>();

  get ObservedOutputs(): number {
    return [this.recordSelected, this.recordOpened, this.configChanged, this.OpenRelatedRecordRequested,
      this.DrilldownToGridRequested, this.createRecordRequested, this.dataRequest, this.configureRequested]
      .filter(output => output.observed).length;
  }
}

class LifecycleDescriptor extends BaseViewTypeDescriptor {
  readonly Name = 'LifecycleRenderer';
  readonly DisplayName = 'Lifecycle';
  readonly Icon = 'fa-table';
  readonly RendererComponent = LifecycleRenderer;
}

describe('Entity viewer renderer lifetime', () => {
  const grid = '11111111-1111-4111-8111-111111111111';
  const cards = '22222222-2222-4222-8222-222222222222';
  function show(viewer: EntityViewerComponent, viewTypeId: string): LifecycleRenderer {
    const descriptor = new LifecycleDescriptor();
    viewer['selectDynamicRenderer']({
      viewTypeId, descriptor, key: descriptor.Name, label: descriptor.DisplayName,
      icon: descriptor.Icon, mode: null, isDynamic: true,
    });
    const instance = viewer['dynamicRendererRef']?.instance;
    if (!(instance instanceof LifecycleRenderer)) throw new Error('Renderer was not mounted');
    return instance;
  }

  it('keeps cached renderers wired once and detaches all outputs on a context change', () => {
    const viewer = render({ entity: ENTITY }).componentInstance;
    const onCreate = vi.fn();
    viewer.CreateRecordRequested.subscribe(onCreate);
    const first = show(viewer, grid);
    const second = show(viewer, cards);
    expect(first.ObservedOutputs).toBe(8);
    expect(show(viewer, grid)).toBe(first);
    first.createRecordRequested.emit();
    expect(onCreate).toHaveBeenCalledTimes(1);

    viewer['clearDynamicRendererCache']();
    expect(first.ObservedOutputs).toBe(0);
    expect(second.ObservedOutputs).toBe(0);
    first.createRecordRequested.emit();
    second.createRecordRequested.emit();
    expect(onCreate).toHaveBeenCalledTimes(1);
    const next = show(viewer, grid);
    expect(next).not.toBe(first);
    next.createRecordRequested.emit();
    expect(onCreate).toHaveBeenCalledTimes(2);
  });

  it('releases only the destroyed component and releases the rest on viewer teardown', () => {
    const fixture = render({ entity: ENTITY });
    const viewer = fixture.componentInstance;
    const first = show(viewer, grid);
    const second = show(viewer, cards);
    viewer['dynamicRendererRef']!.destroy();
    expect(second.ObservedOutputs).toBe(0);
    expect(first.ObservedOutputs).toBe(8);
    expect(viewer['dynamicRendererRef']).toBeNull();
    const replacement = show(viewer, cards);
    expect(replacement).not.toBe(second);
    expect(show(viewer, grid)).toBe(first);
    fixture.destroy();
    expect(first.ObservedOutputs).toBe(0);
    expect(replacement.ObservedOutputs).toBe(0);
  });
});

/** Renderer exposing only the canonical PascalCase related-record output. */
@Component({ standalone: true, selector: 'test-pascal-related-renderer', template: '' })
class PascalRelatedRecordRenderer {
  readonly OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
}

/** External plug-in still written against the deprecated camelCase contract member. */
@Component({ standalone: true, selector: 'test-legacy-related-renderer', template: '' })
class LegacyRelatedRecordRenderer {
  readonly openRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>(); // case-violation-ok-legacy-back-compat: simulates a pre-rename external plug-in
}

/** Renderer aliasing one emitter under both names (GridViewRendererComponent's shape). */
@Component({ standalone: true, selector: 'test-aliased-related-renderer', template: '' })
class AliasedRelatedRecordRenderer {
  readonly OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();
  /** @deprecated Use {@link OpenRelatedRecordRequested}. */
  readonly openRelatedRecordRequested = this.OpenRelatedRecordRequested;
}

type RelatedRecordRendererType =
  | typeof PascalRelatedRecordRenderer | typeof LegacyRelatedRecordRenderer | typeof AliasedRelatedRecordRenderer;

describe('Entity viewer related-record routing from dynamic renderers', () => {
  const NAV: ViewRelatedRecordNavigation = { entityName: 'Persons', recordKey: 'A1B2C3D4-0000-0000-0000-00000000F00D' };

  function mount<T extends RelatedRecordRendererType>(rendererType: T): { viewer: EntityViewerComponent; renderer: InstanceType<T> } {
    const viewer = render({ entity: ENTITY }).componentInstance;
    const descriptor = new (class extends BaseViewTypeDescriptor {
      readonly Name = rendererType.name;
      readonly DisplayName = rendererType.name;
      readonly Icon = 'fa-table';
      readonly RendererComponent = rendererType;
    })();
    viewer['selectDynamicRenderer']({
      viewTypeId: '33333333-3333-4333-8333-333333333333', descriptor, key: descriptor.Name,
      label: descriptor.DisplayName, icon: descriptor.Icon, mode: null, isDynamic: true,
    });
    const instance = viewer['dynamicRendererRef']?.instance;
    if (!(instance instanceof rendererType)) throw new Error('Renderer was not mounted');
    return { viewer, renderer: instance as InstanceType<T> };
  }

  it('forwards a PascalCase OpenRelatedRecordRequested emission', () => {
    const { viewer, renderer } = mount(PascalRelatedRecordRenderer);
    const onNav = vi.fn();
    viewer.OpenRelatedRecordRequested.subscribe(onNav);
    renderer.OpenRelatedRecordRequested.emit(NAV);
    expect(onNav).toHaveBeenCalledTimes(1);
    expect(onNav).toHaveBeenCalledWith(NAV);
  });

  it('still forwards the deprecated camelCase openRelatedRecordRequested from legacy plug-ins', () => {
    const { viewer, renderer } = mount(LegacyRelatedRecordRenderer);
    const onNav = vi.fn();
    viewer.OpenRelatedRecordRequested.subscribe(onNav);
    renderer.openRelatedRecordRequested.emit(NAV);
    expect(onNav).toHaveBeenCalledTimes(1);
    expect(onNav).toHaveBeenCalledWith(NAV);
  });

  it('subscribes once when a renderer aliases one emitter under both names (no double emission)', () => {
    const { viewer, renderer } = mount(AliasedRelatedRecordRenderer);
    const onNav = vi.fn();
    viewer.OpenRelatedRecordRequested.subscribe(onNav);
    expect(renderer.OpenRelatedRecordRequested.observers.length).toBe(1);
    renderer.OpenRelatedRecordRequested.emit(NAV);
    expect(onNav).toHaveBeenCalledTimes(1);
  });
});

describe('EntityViewerComponent (DOM)', () => {
  it('shows the "select an entity" empty state when no entity is set', () => {
    expect(query(render({ entity: null }), 'mj-empty-state')).not.toBeNull();
  });

  it('renders the header when an entity is set', () => {
    expect(query(render({ entity: ENTITY }), '.viewer-header')).not.toBeNull();
  });

  it('hides the header when chrome is embedded', () => {
    const f = render({ entity: ENTITY, config: { chrome: 'embedded' } });
    expect(query(f, '.viewer-header')).toBeNull();
    expect(query(f, '.filter-input')).toBeNull();
  });

  it('renders the view-type switcher in the header for an entity', () => {
    expect(query(render({ entity: ENTITY }), '.switcher-stub')).not.toBeNull();
  });

  it('renders the recycle-bin chip when ShowRecycleBin is enabled', () => {
    expect(query(render({ entity: ENTITY, ShowRecycleBin: true }), '.recycle-stub')).not.toBeNull();
  });

  it('shows the loading indicator when loading with no records yet', () => {
    const f = render({ entity: ENTITY, IsLoading: true, records: [] });
    expect(query(f, '.loading-container mj-loading')).not.toBeNull();
  });

  it('shows the no-records empty state when the entity has zero records and is not loading', () => {
    const f = render({ entity: ENTITY, IsLoading: false, records: [] });
    // both the entity header AND the no-records empty state render (the "select an entity" one does not)
    expect(query(f, '.empty-state-fill')).not.toBeNull();
  });

  it('keeps the page for an in-place refresh that waits on a load, but not once another reload also waits', () => {
    const f = render({ entity: ENTITY, IsLoading: true });
    const c = f.componentInstance as unknown as {
      Records: unknown; _pendingReload: boolean; _pendingReloadKeepsPage: boolean; RefreshInPlace(): void; LoadData(): Promise<void>;
    };
    c.Records = null;

    c.RefreshInPlace();
    expect([c._pendingReload, c._pendingReloadKeepsPage]).toEqual([true, true]);

    void c.LoadData(); // a sort/filter/entity change while still loading: that one starts at page 1
    expect([c._pendingReload, c._pendingReloadKeepsPage]).toEqual([true, false]);

    c.RefreshInPlace();
    expect(c._pendingReloadKeepsPage).toBe(false);
  });

  it('Refresh({ PreservePage: true }) stays on the current page while default Refresh() resets to page 1', () => {
    const f = render({ entity: ENTITY });
    const c = f.componentInstance;
    c.Records = null;
    c.Pagination.currentPage = 2;
    const loadSpy = vi.spyOn(c, 'LoadData').mockResolvedValue();

    c.Refresh({ PreservePage: true });
    expect(c.Pagination.currentPage).toBe(2);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    c.Refresh();
    expect(c.Pagination.currentPage).toBe(0);
    expect(loadSpy).toHaveBeenCalledTimes(2);
  });

  it('clamps an out-of-range page after an in-place refresh shrinks TotalRowCount without emitting an empty DataLoaded flash', async () => {
    const realEntity = new EntityInfo({
      ID: 'E-ACC-CLAMP',
      Name: 'Accounts',
      DisplayName: 'Accounts',
      Fields: [
        { ID: 'F-ID', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F-NAME', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true },
      ],
    });
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    const runViewProvider = fakeProvider as IMetadataProvider & {
      RunView: (params: RunViewParams) => Promise<RunViewResult<Record<string, string>>>;
      RunViews: (params: RunViewParams[]) => Promise<RunViewResult<Record<string, string>>[]>;
    };
    let callNum = 0;
    const nextResult = (): RunViewResult<Record<string, string>> => {
      callNum++;
      if (callNum === 1) {
        return { Success: true, Results: [], TotalRowCount: 40, RowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
      }
      return { Success: true, Results: [{ ID: 'row-1', Name: 'Remaining' }], TotalRowCount: 40, RowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
    };
    runViewProvider.RunView = vi.fn(async () => nextResult());
    runViewProvider.RunViews = vi.fn(async (params: RunViewParams[]) => {
      const res = nextResult();
      return params.map(() => res);
    });

    const f = render({ entity: realEntity });
    const c = f.componentInstance;
    c.Provider = fakeProvider;
    c.Records = null;
    c.Pagination.pageSize = 50;
    c.Pagination.currentPage = 2; // Page 3 (0-based 2), beyond the 1 remaining page

    const emittedCounts: number[] = [];
    c.DataLoaded.subscribe((e) => emittedCounts.push(e.loadedRowCount));

    await c.LoadData();
    // Allow queued clamped LoadData triggered in finally to settle
    await new Promise((r) => setTimeout(r, 10));

    expect(c.Pagination.currentPage).toBe(0);
    expect(emittedCounts).not.toContain(0);
    expect(emittedCounts).toEqual([1]);
  });
});

describe('EntityViewerComponent (DOM) — view property chips', () => {
  const view = { PropertiesObject: [
    { Name: 'Chapter', Type: 'uuid', AllowOverride: false, Target: { Field: 'ChapterID', Operator: '=' } },
    { Name: 'Region', Type: 'string', Target: { Field: 'Region', Operator: '=' } },
  ] };

  it('lists each property read-only above the content; a server-set one reads "set by server"', () => {
    const f = render({ entity: ENTITY, view, properties: { Region: 'East' } });
    const chips = f.nativeElement.querySelectorAll('.view-property-chip');
    expect(chips.length).toBe(2);
    expect(text(f, '.view-property-chip.server-set')).toContain('set by server');
    expect(chips[1].textContent).toContain('East');
    expect(f.nativeElement.querySelector('.view-properties-row input, .view-properties-row button')).toBeNull();
  });

  it('shows the server refusal in the row', () => {
    const f = render({ entity: ENTITY, view, runError: 'View property "Chapter" is set by the server' });
    expect(text(f, '.view-properties-error')).toContain('is set by the server');
  });

  it('renders no row for a view without properties', () => {
    expect(query(render({ entity: ENTITY, view: { PropertiesObject: null } }), '.view-properties-row')).toBeNull();
  });

  it('renders no row without a view', () => {
    expect(query(render({ entity: ENTITY }), '.view-properties-row')).toBeNull();
  });
});

describe('EntityViewerComponent.NoRecordsTitle', () => {
  // The title speaks the entity's own plural ("No Contacts to display") and only falls back to the
  // generic "records" wording when no entity is in scope. Pinned because the interpolation
  // is easy to lose silently — a broken template literal still type-checks.
  const CONTACT = { Name: 'Contact', DisplayNamePlural: 'Contacts' } as unknown as EntityInfo;

  it('uses the entity display-name plural when an entity is in scope and no filter is active', () => {
    expect(render({ entity: CONTACT }).componentInstance.NoRecordsTitle).toBe('No Contacts to display');
  });

  it('falls back to the generic wording when no entity is in scope', () => {
    expect(render({ entity: null }).componentInstance.NoRecordsTitle).toBe('No records found');
  });

  it('reports "No matching records" while a filter is active, regardless of entity', () => {
    const f = render({ entity: CONTACT });
    (f.componentInstance as unknown as { DebouncedFilterText: string }).DebouncedFilterText = 'zz';
    expect(f.componentInstance.NoRecordsTitle).toBe('No matching records');
  });
});

describe('EntityViewerComponent — view persistence target', () => {
  type PersistenceAccessor = {
    _viewEntity: { ID: string; UserCanEdit: boolean } | null;
    persistenceTarget(): 'record' | 'user-settings' | 'none';
  };

  it('targets the UserView record when the loaded view has an ID and UserCanEdit is true', () => {
    const f = render({ entity: ENTITY });
    const c = f.componentInstance as unknown as PersistenceAccessor;
    c._viewEntity = { ID: 'V-1', UserCanEdit: true };
    expect(c.persistenceTarget()).toBe('record');
  });

  it('falls back to user-settings when the loaded view is read-only (UserCanEdit is false)', () => {
    const f = render({ entity: ENTITY });
    const c = f.componentInstance as unknown as PersistenceAccessor;
    c._viewEntity = { ID: 'V-1', UserCanEdit: false };
    expect(c.persistenceTarget()).toBe('user-settings');
  });
});

describe('EntityViewerComponent — EffectiveSavedViewID', () => {
  type SavedViewAccessor = {
    _viewEntity: { ID: string; IsSaved?: boolean } | null;
    EffectiveSavedViewID: string | null;
  };

  it('exposes the saved view ID only when a persisted UserView record is loaded', () => {
    const f = render({ entity: ENTITY });
    const c = f.componentInstance as unknown as SavedViewAccessor;
    expect(c.EffectiveSavedViewID).toBeNull();

    c._viewEntity = { ID: '9CB0CCEC-6A37-EF11-86D4-000D3A4E707E', IsSaved: true };
    expect(c.EffectiveSavedViewID).toBe('9CB0CCEC-6A37-EF11-86D4-000D3A4E707E');

    c._viewEntity = { ID: '9CB0CCEC-6A37-EF11-86D4-000D3A4E707E', IsSaved: false };
    expect(c.EffectiveSavedViewID).toBeNull();
  });
});

describe('EntityViewerComponent (DOM) — view-type resolution anti-flash', () => {
  it('hides dynamic-view-host behind loading state while IsResolvingViewType is true so Grid never flashes before Chart/Kanban/Pivot', () => {
    const f = render({ entity: ENTITY, IsLoading: false, records: [] });
    const comp = f.componentInstance;
    const cdr = (comp as unknown as { cdr: { markForCheck(): void } }).cdr;

    comp.IsResolvingViewType = true;
    cdr.markForCheck();
    f.detectChanges();

    const loadingEl = query(f, '[data-testid="viewer-loading-container"]') as HTMLElement;
    const hostEl = query(f, '[data-testid="dynamic-view-host"]') as HTMLElement;
    expect(loadingEl.hidden).toBe(false);
    expect(hostEl.hidden).toBe(true);
    expect(query(f, '.empty-state-fill')).toBeNull();

    // Once ViewTypeEngine resolves the target renderer, dynamic host reveals cleanly
    comp.IsResolvingViewType = false;
    cdr.markForCheck();
    f.detectChanges();
    expect(loadingEl.hidden).toBe(true);
    expect(hostEl.hidden).toBe(false);
  });
});

describe('EntityViewerComponent — P1 #10 viewTypeConfigs array & keyed-object restoration', () => {
  type ConfigRestoreAccessor = {
    _viewEntity: {
      ID?: string;
      UserCanEdit?: boolean;
      DisplayStateObject?: { defaultMode?: string; viewTypeConfigs?: unknown };
      Save?: () => Promise<boolean>;
    } | null;
    seedViewTypeConfigsIfEmpty(): void;
    persistViewTypeConfig(viewTypeId: string): Promise<void>;
    GetActiveViewTypeConfigs(): Array<{ viewTypeId: string; config: Record<string, unknown> }>;
  };

  it('restores keyed-object DisplayState.viewTypeConfigs without dropping entries', () => {
    const pivotId = '11111111-1111-4111-8111-111111111111';
    const kanbanId = '22222222-2222-4222-8222-222222222222';
    const f = render({ entity: ENTITY });
    const comp = f.componentInstance as unknown as ConfigRestoreAccessor;
    comp._viewEntity = {
      ID: 'V-KEYED',
      UserCanEdit: true,
      DisplayStateObject: {
        defaultMode: 'grid',
        viewTypeConfigs: {
          [pivotId]: { rowFields: ['Region'], cellVisualization: 'heatmap' },
          [kanbanId]: { groupByField: 'Status' },
        },
      },
    };

    comp.seedViewTypeConfigsIfEmpty();
    const restored = comp.GetActiveViewTypeConfigs();
    expect(restored).toHaveLength(2);
    expect(restored.find((c) => c.viewTypeId === pivotId)?.config).toEqual({
      rowFields: ['Region'],
      cellVisualization: 'heatmap',
    });
    expect(restored.find((c) => c.viewTypeId === kanbanId)?.config).toEqual({
      groupByField: 'Status',
    });
  });

  it('restores canonical array DisplayState.viewTypeConfigs and preserves sibling keyed-object entries when persisting', async () => {
    const pivotId = '11111111-1111-4111-8111-111111111111';
    const kanbanId = '22222222-2222-4222-8222-222222222222';
    const f = render({ entity: ENTITY });
    const comp = f.componentInstance as unknown as ConfigRestoreAccessor;
    const saveSpy = vi.fn().mockResolvedValue(true);
    const displayState: { defaultMode?: string; viewTypeConfigs?: unknown } = {
      defaultMode: 'grid',
      viewTypeConfigs: {
        [kanbanId]: { groupByField: 'Stage' },
      },
    };
    comp._viewEntity = {
      ID: 'V-MERGE',
      UserCanEdit: true,
      DisplayStateObject: displayState,
      Save: saveSpy,
    };

    f.componentInstance.ViewTypeConfigs = [
      { viewTypeId: pivotId, config: { rowFields: ['Category'] } },
    ];
    await comp.persistViewTypeConfig(pivotId);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const savedConfigs = displayState.viewTypeConfigs as Array<{ viewTypeId: string; config: Record<string, unknown> }>;
    expect(Array.isArray(savedConfigs)).toBe(true);
    expect(savedConfigs).toHaveLength(2);
    expect(savedConfigs.find((c) => c.viewTypeId === kanbanId)?.config).toEqual({ groupByField: 'Stage' });
    expect(savedConfigs.find((c) => c.viewTypeId === pivotId)?.config).toEqual({ rowFields: ['Category'] });
  });

  it('P1-H: collapses name-alias entry ("Chart") into canonical UUID entry on persist so later updates reload cleanly', async () => {
    const chartId = '33333333-3333-4333-8333-333333333333';
    const f = render({ entity: ENTITY });
    type AliasPersistAccessor = ConfigRestoreAccessor & {
      AvailableViewTypes: Array<{
        key: string;
        mode: null;
        label: string;
        icon: string;
        isDynamic: boolean;
        descriptor: { Name: string; DisplayName: string };
        viewTypeId: string;
      }>;
      viewTypeConfigById: { Clear(): void; Set(k: string, v: { viewTypeId: string; config: Record<string, unknown> }): void };
      resolveStoredConfigForOption(option: AliasPersistAccessor['AvailableViewTypes'][number]): Record<string, unknown>;
    };
    const comp = f.componentInstance as unknown as AliasPersistAccessor;
    const chartOption = {
      key: 'ChartViewType',
      mode: null,
      label: 'Chart',
      icon: 'fa-chart-column',
      isDynamic: true,
      descriptor: { Name: 'ChartViewType', DisplayName: 'Chart' },
      viewTypeId: chartId,
    };
    comp.AvailableViewTypes = [chartOption];

    const saveSpy = vi.fn().mockResolvedValue(true);
    const displayState: { defaultMode?: string; viewTypeConfigs?: unknown } = {
      defaultMode: 'grid',
      viewTypeConfigs: { Chart: { topN: 2 } },
    };
    comp._viewEntity = {
      ID: 'V-ALIAS',
      UserCanEdit: true,
      DisplayStateObject: displayState,
      Save: saveSpy,
    };

    // 1. Seed initial legacy alias { Chart: { topN: 2 } }
    comp.seedViewTypeConfigsIfEmpty();
    expect(comp.resolveStoredConfigForOption(chartOption)).toEqual({ topN: 2 });

    // 2. Viewer saves topN: 7 under Chart's canonical UUID -> MUST drop the 'Chart' alias!
    comp.viewTypeConfigById.Set(chartId, { viewTypeId: chartId, config: { topN: 7 } });
    await comp.persistViewTypeConfig(chartId);

    const savedConfigs = displayState.viewTypeConfigs as Array<{ viewTypeId: string; config: Record<string, unknown> }>;
    expect(savedConfigs).toHaveLength(1);
    expect(savedConfigs[0]).toEqual({ viewTypeId: chartId, config: { topN: 7 } });

    // 3. Subsequent Action update sets topN: 3 under Chart's UUID -> reloads as 3 (never shadowed by stale 'Chart' alias!)
    displayState.viewTypeConfigs = [{ viewTypeId: chartId, config: { topN: 3 } }];
    comp.viewTypeConfigById.Clear();
    comp.seedViewTypeConfigsIfEmpty();
    expect(comp.resolveStoredConfigForOption(chartOption)).toEqual({ topN: 3 });
  });
});

describe('EntityViewerComponent — Bug #1 cross-entity ViewTypeID resolution', () => {
  it('resolves Map ViewType (not Grid) when initialized Entity A in Grid switches to Entity B + Map ViewEntity with uppercase ViewTypeID even when ViewEntity is set before Entity', () => {
    const gridId = '11111111-1111-4111-8111-111111111111';
    const mapIdLower = '44444444-4444-4444-8444-444444444444';
    const mapIdUpper = mapIdLower.toUpperCase();

    const entityA = { ID: 'aaaa1111-1111-4111-8111-111111111111', Name: 'Orders', Fields: [], PrimaryKeys: [] } as unknown as EntityInfo;
    const entityB = { ID: 'bbbb2222-2222-4222-8222-222222222222', Name: 'People', Fields: [], PrimaryKeys: [] } as unknown as EntityInfo;

    const gridDescriptor = {
      Name: 'GridViewType',
      DisplayName: 'Grid',
      Icon: 'fa-table',
      RendererComponent: null,
      RequiresAllRecords: false,
    } as unknown as IViewTypeDescriptor;
    const mapDescriptor = {
      Name: 'MapViewType',
      DisplayName: 'Map',
      Icon: 'fa-map',
      RendererComponent: null,
      RequiresAllRecords: false,
    } as unknown as IViewTypeDescriptor;

    const makeViewTypeStub = (id: string): MJViewTypeEntity =>
      ({ ID: id } satisfies Pick<MJViewTypeEntity, 'ID'> as unknown as MJViewTypeEntity);

    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockImplementation((ent: EntityInfo) => {
      if (ent.ID === entityB.ID) {
        return [
          { ViewType: makeViewTypeStub(gridId), Descriptor: gridDescriptor },
          { ViewType: makeViewTypeStub(mapIdLower), Descriptor: mapDescriptor },
        ];
      }
      return [{ ViewType: makeViewTypeStub(gridId), Descriptor: gridDescriptor }];
    });

    const f = render({ entity: entityA, records: [] });
    const comp = f.componentInstance;
    const priv = comp as unknown as {
      _initialized: boolean;
      refreshAvailableViewTypes(forceReselect?: boolean): void;
      deferReload(): void;
    };
    vi.spyOn(priv, 'deferReload').mockImplementation(() => undefined);
    priv._initialized = true;
    priv.refreshAvailableViewTypes(true);

    // Starts initialized on Entity A in Grid
    expect(comp.ActiveViewTypeId).toBe(gridId);
    expect(comp.ActiveViewTypeKey).toBe('GridViewType');

    // Switch to Entity B + Map ViewEntity (uppercase ViewTypeID matching lowercase option ID),
    // setting ViewEntity BEFORE Entity!
    const mapView = {
      ID: 'cccc3333-3333-4333-8333-333333333333',
      EntityID: entityB.ID,
      ViewTypeID: mapIdUpper,
      DisplayStateObject: { defaultMode: 'map' },
      GridStateObject: null,
      PropertiesObject: null,
      WhereClause: '',
    } as unknown as MJUserViewEntityExtended;

    comp.ViewEntity = mapView;
    comp.Entity = entityB;

    expect(comp.ActiveViewTypeId).toBe(mapIdLower);
    expect(comp.ActiveViewTypeKey).toBe('MapViewType');
  });
});

describe('EntityViewerComponent — Gantt/Graph/Hierarchy <mj-data-viewer> mounting (F-2)', () => {
  it('registers GanttViewType, GraphViewType, and HierarchyViewType descriptors and mounts <mj-data-viewer> when Gantt ViewTypeID is selected', () => {
    const gridId = '11111111-1111-4111-8111-111111111111';
    const ganttId = '63588076-B0E1-4D0A-8B9C-298D0B412E32';

    const taskEntity = new EntityInfo({
      ID: 'EEEE1111-1111-4111-8111-111111111111',
      Name: 'Tasks',
      DisplayName: 'Tasks',
      BaseTable: 'Task',
      BaseView: 'vwTasks',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
        { ID: 'F3', Name: 'StartDate', Type: 'datetime', DefaultInView: true, Sequence: 3 },
        { ID: 'F4', Name: 'EndDate', Type: 'datetime', DefaultInView: true, Sequence: 4 },
      ],
    });

    const ganttDesc = new GanttViewType();
    expect(ganttDesc.IsAvailableFor(taskEntity)).toBe(true);
    expect(new GraphViewType().Name).toBe('GraphViewType');
    expect(new HierarchyViewType().Name).toBe('HierarchyViewType');

    const gridDesc = {
      Name: 'GridViewType',
      DisplayName: 'Grid',
      Icon: 'fa-table',
      RendererComponent: LifecycleRenderer,
      RequiresAllRecords: false,
    } as unknown as IViewTypeDescriptor;

    const makeViewType = (id: string): MJViewTypeEntity => ({ ID: id } as unknown as MJViewTypeEntity);
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([
      { ViewType: makeViewType(gridId), Descriptor: gridDesc },
      { ViewType: makeViewType(ganttId), Descriptor: ganttDesc },
    ]);

    const f = render({ entity: taskEntity, records: [{ ID: 't1', Name: 'Kickoff', StartDate: '2026-01-01', EndDate: '2026-01-05' }] });
    const comp = f.componentInstance;
    const priv = comp as unknown as {
      _initialized: boolean;
      refreshAvailableViewTypes(forceReselect?: boolean): void;
      deferReload(): void;
      IsResolvingViewType: boolean;
    };
    vi.spyOn(priv, 'deferReload').mockImplementation(() => undefined);
    priv._initialized = true;
    priv.IsResolvingViewType = false;
    priv.refreshAvailableViewTypes(true);

    // Selecting the Gantt ViewTypeID must mount <mj-data-viewer> and hide #dynamicViewHost
    comp.SelectViewTypeById(ganttId);
    f.detectChanges();

    expect(comp.UseDataViewerHost).toBe(true);
    expect(comp.DataViewerActiveViewType).toBe('Gantt');
    expect(comp.EntitySchema).not.toBeNull();

    const dvDebug = f.debugElement.query(By.directive(DataViewerStub));
    expect(dvDebug).not.toBeNull();
    expect((dvDebug!.componentInstance as DataViewerStub).ActiveViewType).toBe('Gantt');
    const legacyHost = query(f, '[data-testid="dynamic-view-host"]') as HTMLElement | null;
    expect(legacyHost?.hidden).toBe(true);
  });

  it('F-10: does not copy FilterText into CanonicalDisplayConfig.universalSettings.searchText or persist searchText to MJ: User Views', async () => {
    const ganttId = '22222222-2222-4222-8222-222222222222';
    const gridId = '11111111-1111-4111-8111-111111111111';
    const taskEntity = new EntityInfo({
      ID: 'E3333333-3333-4333-8333-333333333333',
      Name: 'Tasks',
      DisplayName: 'Tasks',
      BaseTable: 'Task',
      BaseView: 'vwTasks',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
        { ID: 'F3', Name: 'StartDate', Type: 'datetime', DefaultInView: true, Sequence: 3 },
        { ID: 'F4', Name: 'EndDate', Type: 'datetime', DefaultInView: true, Sequence: 4 },
      ],
    });
    const gridDesc = {
      Name: 'GridViewType',
      DisplayName: 'Grid',
      Icon: 'fa-table',
      RendererComponent: LifecycleRenderer,
      RequiresAllRecords: false,
    } as unknown as IViewTypeDescriptor;
    const makeViewType = (id: string): MJViewTypeEntity => ({ ID: id } as unknown as MJViewTypeEntity);
    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([
      { ViewType: makeViewType(gridId), Descriptor: gridDesc },
      { ViewType: makeViewType(ganttId), Descriptor: new GanttViewType() },
    ]);

    const savedDisplayStates: Array<Record<string, unknown>> = [];
    const viewEntity = {
      ID: 'v-f10',
      EntityID: taskEntity.ID,
      ViewTypeID: gridId,
      DisplayStateObject: {
        defaultMode: 'grid',
        universalSettings: { searchText: 'stale-search', sort: [{ field: 'Name', direction: 'asc' }] },
        viewTypeConfigs: [],
      },
      CheckPermissions: () => true,
      Save: vi.fn(async () => {
        savedDisplayStates.push(viewEntity.DisplayStateObject as unknown as Record<string, unknown>);
        return true;
      }),
    } as unknown as MJUserViewEntityExtended;

    const rows = [
      { ID: 't1', Name: 'Alpha Launch', StartDate: '2026-01-01', EndDate: '2026-01-05' },
      { ID: 't2', Name: 'Beta Review', StartDate: '2026-01-06', EndDate: '2026-01-10' },
    ];
    const f = render({ entity: taskEntity, records: rows });
    const comp = f.componentInstance;
    const priv = comp as unknown as {
      _initialized: boolean;
      _viewEntity: MJUserViewEntityExtended | null;
      refreshAvailableViewTypes(forceReselect?: boolean): void;
      deferReload(): void;
      persistenceTarget(): string;
      persistCanonicalDisplayConfig(config: unknown): Promise<boolean>;
      IsResolvingViewType: boolean;
    };
    vi.spyOn(priv, 'deferReload').mockImplementation(() => undefined);
    vi.spyOn(priv, 'persistenceTarget').mockReturnValue('record');
    priv._viewEntity = viewEntity;
    priv._initialized = true;
    priv.IsResolvingViewType = false;
    priv.refreshAvailableViewTypes(true);

    // Filter to Alpha, then select Gantt (mounts <mj-data-viewer>)
    comp.FilterText = 'Alpha';
    comp.SelectViewTypeById(ganttId);
    f.detectChanges();

    expect(comp.UseDataViewerHost).toBe(true);
    expect(comp.CanonicalDisplayConfig?.universalSettings?.searchText).toBeUndefined();
    expect(comp.CanonicalDisplayConfig?.universalSettings?.sort).toEqual([{ field: 'Name', direction: 'asc' }]);

    // Clear FilterText: all rows must reappear (no stale searchText in CanonicalDisplayConfig)
    comp.FilterText = '';
    f.detectChanges();
    const refinedAfterClear = ApplyUniversalRefinements(
      comp.DisplayRows,
      comp.CanonicalDisplayConfig?.universalSettings,
      comp.EntitySchema,
    );
    expect(refinedAfterClear.length).toBe(2);

    // Persisting a config that contains searchText must strip it before saving MJ: User Views.DisplayState
    await priv.persistCanonicalDisplayConfig({
      universalSettings: { searchText: 'Alpha', sort: [{ field: 'Name', direction: 'desc' }] },
      viewTypeConfigs: [{ viewTypeId: ganttId, config: { zoomLevel: 'week' } }],
    });
    expect(savedDisplayStates.length).toBe(1);
    expect(JSON.stringify(savedDisplayStates[0])).not.toContain('searchText');
    expect(savedDisplayStates[0]['universalSettings']).toEqual({ sort: [{ field: 'Name', direction: 'desc' }] });
  });
});


describe('EntityViewerComponent — unified 13-modality <mj-data-viewer> routing (Phase 3)', () => {
  it('defaults DataViewerMode to always, routes ALL 13 built-in modalities through <mj-data-viewer>, and keeps custom plugins on #dynamicViewHost', () => {
    const taskEntity = new EntityInfo({
      ID: 'EEEE2222-2222-4222-8222-222222222222',
      Name: 'Tasks',
      DisplayName: 'Tasks',
      BaseTable: 'Task',
      BaseView: 'vwTasks',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
        { ID: 'F3', Name: 'StartDate', Type: 'datetime', DefaultInView: true, Sequence: 3 },
        { ID: 'F4', Name: 'EndDate', Type: 'datetime', DefaultInView: true, Sequence: 4 },
      ],
    });

    const modalities: Array<[string, string, string, boolean]> = [
      ['10000000-0000-4000-8000-000000000001', 'GridViewType', 'Grid', false],
      ['10000000-0000-4000-8000-000000000002', 'CardsViewType', 'Cards', false],
      ['10000000-0000-4000-8000-000000000003', 'KanbanViewType', 'Kanban', false],
      ['10000000-0000-4000-8000-000000000004', 'PivotViewType', 'Pivot', true],
      ['10000000-0000-4000-8000-000000000005', 'ChartViewType', 'Chart', true],
      ['10000000-0000-4000-8000-000000000006', 'TimelineViewType', 'Timeline', false],
      ['10000000-0000-4000-8000-000000000007', 'GanttViewType', 'Gantt', true],
      ['10000000-0000-4000-8000-000000000008', 'CalendarViewType', 'Calendar', false],
      ['10000000-0000-4000-8000-000000000009', 'MapViewType', 'Map', false],
      ['10000000-0000-4000-8000-000000000010', 'ClusterViewType', 'Cluster', true],
      ['10000000-0000-4000-8000-000000000011', 'TagCloudViewType', 'TagCloud', true],
      ['10000000-0000-4000-8000-000000000012', 'GraphViewType', 'Graph', true],
      ['10000000-0000-4000-8000-000000000013', 'HierarchyViewType', 'Hierarchy', true],
    ];
    const customId = '10000000-0000-4000-8000-000000000099';
    const makeViewType = (id: string): MJViewTypeEntity => ({ ID: id } as unknown as MJViewTypeEntity);

    vi.spyOn(ViewTypeEngine.Instance, 'GetAvailableViewTypeRows').mockReturnValue([
      ...modalities.map(([id, driver, display, requiresAll]) => ({
        ViewType: makeViewType(id),
        Descriptor: {
          Name: driver,
          DisplayName: display,
          Icon: 'fa-solid fa-shapes',
          RendererComponent: LifecycleRenderer,
          RequiresAllRecords: requiresAll,
        } as unknown as IViewTypeDescriptor,
      })),
      {
        ViewType: makeViewType(customId),
        Descriptor: new LifecycleDescriptor(),
      },
    ]);

    const f = render({ entity: taskEntity, records: [{ ID: 't1', Name: 'Task 1' }] });
    const comp = f.componentInstance;
    expect(comp.DataViewerMode).toBe('always');

    const priv = comp as unknown as {
      _initialized: boolean;
      _loadAllRecords: boolean;
      refreshAvailableViewTypes(forceReselect?: boolean): void;
      deferReload(): void;
      IsResolvingViewType: boolean;
    };
    vi.spyOn(priv, 'deferReload').mockImplementation(() => undefined);
    priv._initialized = true;
    priv.IsResolvingViewType = false;
    priv.refreshAvailableViewTypes(true);

    // 12 built-in modalities mount in <mj-data-viewer>; ClusterViewType intentionally routes
    // to the specialized vector-embedding ClusterViewRendererComponent on #dynamicViewHost.
    for (const [id, driver, expectedViewType, requiresAll] of modalities) {
      comp.SelectViewTypeById(id);
      f.detectChanges();
      if (driver === 'ClusterViewType') {
        expect(comp.UseDataViewerHost).toBe(false);
      } else {
        expect(comp.UseDataViewerHost).toBe(true);
        expect(comp.DataViewerActiveViewType).toBe(expectedViewType);
      }
      expect(priv._loadAllRecords).toBe(requiresAll);
    }

    // SelectedRecordID syncs DataViewerSelectedKeys
    comp.SelectedRecordID = 'ID|t1';
    expect(comp.DataViewerSelectedKeys).toEqual(['ID|t1']);
    comp.SelectedRecordID = null;
    expect(comp.DataViewerSelectedKeys).toEqual([]);

    // Custom non-built-in plugin falls back cleanly to #dynamicViewHost
    comp.SelectViewTypeById(customId);
    f.detectChanges();
    expect(comp.UseDataViewerHost).toBe(false);
    const legacyHost = query(f, '[data-testid="dynamic-view-host"]') as HTMLElement | null;
    expect(legacyHost?.hidden).toBe(false);
  });

  it('mounts <mj-grid-bulk-edit-studio> (not legacy <mj-grid-bulk-edit-dialog>) when Bulk Edit is open', () => {
    const studioEntity = new EntityInfo({
      ID: 'ent-accounts-studio',
      Name: 'Accounts',
      AllowUpdateAPI: true,
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
        { Name: 'Name', Type: 'nvarchar', Length: 100, AllowsNull: false, AllowUpdateAPI: true },
      ],
    });
    studioEntity.GetUserPermisions = vi.fn().mockReturnValue({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false });
    studioEntity.GetDeniedReadFields = vi.fn().mockReturnValue(new Set<string>());
    studioEntity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set<string>());

    const fakeProvider = createFakeProvider({ entities: [studioEntity] });
    vi.spyOn(EntityViewerComponent.prototype as unknown as OnInitProto, 'ngOnInit').mockImplementation(() => undefined);
    const f = renderComponentFixture(EntityViewerComponent, {
      imports: CHILDREN,
      declarations: [EntityViewerComponent],
      inputs: { Provider: fakeProvider, Records: [{ ID: '1', Name: 'Acme' }] },
      setup: (c) => {
        const priv = c as unknown as { _entity: EntityInfo | null };
        priv._entity = studioEntity;
        c.UseDataViewerHost = true;
        c.ShowBulkEditDialog = true;
      },
    });
    f.detectChanges();

    expect(query(f, 'mj-grid-bulk-edit-studio')).not.toBeNull();
    expect(query(f, 'mj-grid-bulk-edit-studio [role="dialog"]')).not.toBeNull();
    expect(query(f, 'mj-grid-bulk-edit-dialog')).toBeNull();
  });
});
