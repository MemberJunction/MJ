import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { EntityViewerComponent } from './entity-viewer.component';

function createViewerForSelectionTest(): {
  viewer: EntityViewerComponent;
  refreshInPlaceSpy: ReturnType<typeof vi.fn>;
  refreshSpy: ReturnType<typeof vi.fn>;
  recordSelectedSpy: ReturnType<typeof vi.fn>;
} {
  const viewer = Object.create(EntityViewerComponent.prototype) as EntityViewerComponent;
  const mockEntity = {
    ID: 'ent-people-1',
    Name: 'MJ_BizApps_Common: People',
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
    Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'LastName', IsPrimaryKey: false }],
  } as unknown as EntityInfo;

  const rows = [
    { ID: '11111111-1111-4111-8111-111111111111', LastName: 'Dubois' },
    { ID: '22222222-2222-4222-8222-222222222222', LastName: 'Dubois' },
    { ID: '33333333-3333-4333-8333-333333333333', LastName: 'Dubois' },
  ];

  Object.defineProperty(viewer, 'EffectiveEntity', { get: () => mockEntity, configurable: true });
  Object.defineProperty(viewer, 'DisplayRows', { get: () => rows, configurable: true });
  Object.defineProperty(viewer, 'UseDataViewerHost', { get: () => true, configurable: true });
  Object.defineProperty(viewer, 'DataViewerActiveViewType', { get: () => 'Grid', configurable: true });
  Object.defineProperty(viewer, 'EffectiveConfig', {
    get: () => ({ gridShowBulkActionBar: true, gridShowDensitySelector: true }),
    configurable: true,
  });

  const priv = viewer as unknown as {
    DataViewerSelectedKeys: string[];
    IsMultiSelectMode: boolean;
    ShowBulkEditDialog: boolean;
    EntitySchema: null;
    cachedSelectedRows: Record<string, unknown>[];
    cachedSelectedRowsKey: string;
    cachedSelectedRowsSource: unknown;
    cdr: { markForCheck: ReturnType<typeof vi.fn> };
    pushDynamicRendererInputs: ReturnType<typeof vi.fn>;
    getActiveDataViewerViewConfig: ReturnType<typeof vi.fn>;
    onDynamicRecordSelected: ReturnType<typeof vi.fn>;
  };

  priv.DataViewerSelectedKeys = [];
  priv.IsMultiSelectMode = false;
  priv.ShowBulkEditDialog = false;
  priv.EntitySchema = null;
  priv.cachedSelectedRows = [];
  priv.cachedSelectedRowsKey = '';
  priv.cachedSelectedRowsSource = null;
  priv.cdr = { markForCheck: vi.fn() };
  priv.pushDynamicRendererInputs = vi.fn();
  priv.getActiveDataViewerViewConfig = vi.fn().mockReturnValue({});
  const recordSelectedSpy = vi.fn();
  priv.onDynamicRecordSelected = recordSelectedSpy;

  const refreshInPlaceSpy = vi.fn();
  const refreshSpy = vi.fn();
  (viewer as unknown as { RefreshInPlace: ReturnType<typeof vi.fn> }).RefreshInPlace = refreshInPlaceSpy;
  (viewer as unknown as { Refresh: ReturnType<typeof vi.fn> }).Refresh = refreshSpy;

  return { viewer, refreshInPlaceSpy, refreshSpy, recordSelectedSpy };
}

describe('EntityViewerComponent multi-select mode and Bulk Edit regression guards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves all 3 selected rows when host re-binds SelectedRecordID and blocks drawer open in Select mode', () => {
    const { viewer, recordSelectedSpy } = createViewerForSelectionTest();

    expect(viewer.AllowGridMultiSelect).toBe(true);
    expect(viewer.IsMultiSelectMode).toBe(false);
    expect(viewer.ShowL3GridBulkActionBar).toBe(false);

    // Clicking a single row at rest does not pop open the Bulk Action Bar
    viewer.SelectedRecordID = 'ID|11111111-1111-4111-8111-111111111111';
    expect(viewer.ShowL3GridBulkActionBar).toBe(false);

    // Enter Select mode and select 3 rows
    viewer.ToggleGridMultiSelectMode();
    expect(viewer.IsMultiSelectMode).toBe(true);

    viewer.OnDataViewerSelectionChange([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]);
    viewer.OnDataViewerRowSelect({
      Row: { ID: '33333333-3333-4333-8333-333333333333', LastName: 'Dubois' },
    } as never);
    expect(recordSelectedSpy).not.toHaveBeenCalled();

    // Simulate parent ViewWorkspace re-binding [SelectedRecordID] back into EntityViewerComponent
    viewer.SelectedRecordID = 'ID|33333333-3333-4333-8333-333333333333';

    expect(viewer.DataViewerSelectedKeys).toHaveLength(3);
    expect(viewer.SelectedDisplayRecords).toHaveLength(3);
    expect(viewer.ShowL3GridBulkActionBar).toBe(true);

    // Exiting Select mode clears selection cleanly
    viewer.ToggleGridMultiSelectMode();
    expect(viewer.IsMultiSelectMode).toBe(false);
    expect(viewer.DataViewerSelectedKeys).toEqual([]);
    expect(viewer.ShowL3GridBulkActionBar).toBe(false);
  });

  it('calls RefreshInPlace() instead of Refresh() on Bulk Edit completion to preserve page position', () => {
    const { viewer, refreshInPlaceSpy, refreshSpy } = createViewerForSelectionTest();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: vi.fn(),
    } as unknown as MJNotificationService);

    viewer.ToggleGridMultiSelectMode();
    viewer.OnDataViewerSelectionChange([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]);

    viewer.OnBulkEditCompleted({
      success: true,
      totalAttempted: 3,
      updatedCount: 3,
      batchCount: 1,
      failedBatchIndices: [],
      executedRemotely: true,
    });

    expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(viewer.DataViewerSelectedKeys).toEqual([]);
    expect(viewer.IsMultiSelectMode).toBe(false);
  });
});
