import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityFieldInfo, EntityInfo, type CompositeFilterDescriptor } from '@memberjunction/core';
import { MJUserViewEntityExtended, UserInfoEngine, type ViewGridState } from '@memberjunction/core-entities';
import { WorkspaceDraftState } from './workspace-draft-state.js';
import {
  CancelDataExplorerLayoutPrefs,
  DATA_EXPLORER_LAYOUT_PREFS_KEY,
  DEFAULT_DATA_EXPLORER_LAYOUT_PREFS,
  FlushDataExplorerLayoutPrefs,
  MAX_DETAIL_DRAWER_WIDTH,
  MAX_NAV_PANEL_WIDTH,
  MIN_DETAIL_DRAWER_WIDTH,
  NormalizeDataExplorerLayoutPrefs,
  ReadDataExplorerLayoutPrefs,
  WriteDataExplorerLayoutPrefsDebounced,
} from './workspace-preferences.js';

function createEntity(id = 'ent-1'): EntityInfo {
  return new EntityInfo({ ID: id, Name: 'Orders' });
}

function createSavedView(opts: {
  id?: string;
  filter?: CompositeFilterDescriptor;
  gridState?: ViewGridState;
  alternateBaseView?: string;
  viewTypeId?: string;
} = {}): MJUserViewEntityExtended {
  const uvEntity = new EntityInfo({ ID: 'uv-ent', Name: 'MJ: User Views' });
  Object.defineProperty(uvEntity, 'Fields', {
    value: [
      new EntityFieldInfo({ ID: 'u1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      new EntityFieldInfo({ ID: 'u2', Name: 'FilterState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u3', Name: 'GridState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u4', Name: 'SortState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u5', Name: 'DisplayState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u6', Name: 'ViewTypeID', Type: 'uniqueidentifier' }),
    ],
    configurable: true,
  });
  const view = new MJUserViewEntityExtended(uvEntity);
  view.ID = opts.id ?? 'view-1';
  view.FilterStateObject = opts.filter ?? { logic: 'and', filters: [] };
  view.GridStateObject = opts.gridState ?? { columnSettings: [], sortSettings: [] };
  view.SortStateObject = (opts.gridState?.sortSettings ?? []).map((s) => ({
    field: s.field,
    direction: s.dir === 'desc' ? 'DESC' : 'ASC',
  }));
  view.AlternateBaseView = opts.alternateBaseView ?? null;
  view.ViewTypeID = opts.viewTypeId ?? null;
  return view;
}

describe('WorkspaceDraftState', () => {
  it('initializes clean state from a saved view and detects immutable draft transitions', () => {
    const entity = createEntity();
    const savedFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Open' }],
    };
    const view = createSavedView({
      filter: savedFilter,
      gridState: {
        columnSettings: [{ Name: 'Name', hidden: false, orderIndex: 0 }],
        sortSettings: [{ field: 'Name', dir: 'asc' }],
      },
      alternateBaseView: 'vwOrdersSummary',
      viewTypeId: 'vt-grid',
    });

    const initial = WorkspaceDraftState.FromView(entity, view);
    expect(initial.IsDirty).toBe(false);
    expect(initial.HasFilterChanges).toBe(false);
    expect(initial.GetFilterCount()).toBe(1);
    expect(initial.GetVisibleColumnCount()).toBe(1);

    const nextFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Status', operator: 'eq', value: 'Open' },
        { field: 'Priority', operator: 'gte', value: 2 },
      ],
    };

    const withFilter = initial.WithFilter(nextFilter);
    expect(initial.IsDirty).toBe(false); // original instance unchanged
    expect(withFilter.IsDirty).toBe(true);
    expect(withFilter.HasFilterChanges).toBe(true);
    expect(withFilter.GetFilterCount()).toBe(2);

    const withCols = withFilter.WithColumns([
      { Name: 'Name', hidden: false, orderIndex: 0 },
      { Name: 'Amount', hidden: true, orderIndex: 1 },
    ]);
    expect(withCols.HasColumnChanges).toBe(true);
    expect(withCols.GetVisibleColumnCount()).toBe(1);

    const withSort = withCols.WithSort([{ field: 'Amount', dir: 'desc' }]);
    expect(withSort.HasSortChanges).toBe(true);

    const withAlt = withSort.WithAlternateBaseView('vwOrdersDetailed');
    expect(withAlt.HasAlternateBaseViewChanges).toBe(true);

    const withViewType = withAlt.WithViewTypeID('vt-kanban');
    expect(withViewType.HasViewTypeChanges).toBe(true);

    const gridState = withViewType.ToGridState();
    expect(gridState.sortSettings).toEqual([{ field: 'Amount', dir: 'desc' }]);
    expect(gridState.columnSettings).toHaveLength(2);

    const reverted = withViewType.Revert();
    expect(reverted.IsDirty).toBe(false);
    expect(reverted.DraftFilter).toEqual(savedFilter);
    expect(reverted.DraftAlternateBaseView).toBe('vwOrdersSummary');

    const saved = withViewType.MarkSaved('view-1');
    expect(saved.IsDirty).toBe(false);
    expect(saved.DraftAlternateBaseView).toBe('vwOrdersDetailed');
    expect(saved.DraftViewTypeID).toBe('vt-kanban');
  });

  it('supports starting from null view with defaultGridState', () => {
    const state = WorkspaceDraftState.FromView(createEntity(), null, {
      columnSettings: [{ Name: 'Title', hidden: false, orderIndex: 0 }],
    });
    expect(state.ViewID).toBeNull();
    expect(state.IsDirty).toBe(false);
    expect(state.DraftColumns).toHaveLength(1);
    const dirty = state.WithViewTypeID('vt-cards');
    expect(dirty.HasViewTypeChanges).toBe(true);
    expect(dirty.MarkSaved('new-view-id').ViewID).toBe('new-view-id');
  });
});

describe('DataExplorerLayoutPrefsV1 (UserInfoEngine persistence)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    CancelDataExplorerLayoutPrefs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('normalizes malformed prefs safely and clamps widths within valid bounds', () => {
    const normalized = NormalizeDataExplorerLayoutPrefs({
      navWidth: 9999,
      detailWidth: 10,
      density: 'ultra-dense',
      navCollapsed: 'yes',
    });

    expect(normalized.version).toBe(1);
    expect(normalized.navWidth).toBe(MAX_NAV_PANEL_WIDTH);
    expect(normalized.detailWidth).toBe(MIN_DETAIL_DRAWER_WIDTH);
    expect(normalized.detailWidth).toBeLessThanOrEqual(MAX_DETAIL_DRAWER_WIDTH);
    expect(normalized.density).toBe('comfortable');
    expect(normalized.navCollapsed).toBe(false);
  });

  it('reads, debounces, and flushes preferences through UserInfoEngine.Instance settings store', async () => {
    const store = new Map<string, string>();
    const getSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((k: string) => store.get(k));
    const setSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSetting')
      .mockImplementation(async (k: string, v: string) => {
        store.set(k, v);
        return true;
      });

    const initial = ReadDataExplorerLayoutPrefs();
    expect(initial).toEqual(DEFAULT_DATA_EXPLORER_LAYOUT_PREFS);
    expect(getSpy).toHaveBeenCalledWith(DATA_EXPLORER_LAYOUT_PREFS_KEY);

    WriteDataExplorerLayoutPrefsDebounced({ ...initial, density: 'compact', navWidth: 260 }, 500);
    expect(setSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0][0]).toBe(DATA_EXPLORER_LAYOUT_PREFS_KEY);

    const reloaded = ReadDataExplorerLayoutPrefs();
    expect(reloaded.density).toBe('compact');
    expect(reloaded.navWidth).toBe(260);

    WriteDataExplorerLayoutPrefsDebounced({ ...reloaded, navCollapsed: true }, 1000);
    await FlushDataExplorerLayoutPrefs();
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(ReadDataExplorerLayoutPrefs().navCollapsed).toBe(true);
  });
});
