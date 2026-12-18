import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { BaseEntity, BaseEntityEvent, EntityInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';

function makeEntityInfo(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000002-0000-0000-0000-000000000099',
    Name: 'Contracts',
    Status: 'Active',
    BaseTable: 'Contract',
    BaseView: 'vwContracts',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, DefaultInView: true },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
      { ID: 'F3', Name: 'Status', Type: 'nvarchar', Length: 20, AllowsNull: false, DefaultInView: true },
    ],
  });
}

function makeLiveGrid(entity: EntityInfo): {
  grid: EntityDataGridComponent;
  applyTransactionSpy: ReturnType<typeof vi.fn>;
} {
  const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
  const elementRef = {
    nativeElement: {
      querySelector: () => null,
      style: { setProperty: () => {}, removeProperty: () => {} },
    },
  } as unknown as ElementRef;
  const exportService = {} as never;
  const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;

  const grid = new EntityDataGridComponent(cdr, elementRef, exportService, ngZone);
  grid.Provider = {} as unknown as IMetadataProvider;

  const applyTransactionSpy = vi.fn();
  const internals = grid as unknown as {
    _entityInfo: EntityInfo;
    _useExternalData: boolean;
    _data: Record<string, unknown>[];
    processData: () => void;
    gridApi: {
      isDestroyed: () => boolean;
      applyTransaction: ReturnType<typeof vi.fn>;
      setGridOption: ReturnType<typeof vi.fn>;
    };
  };
  internals._entityInfo = entity;
  internals._useExternalData = true;
  internals._data = [
    { ID: 'C-101', Name: 'Alpha Agreement', Status: 'Draft' },
    { ID: 'C-102', Name: 'Beta MSA', Status: 'Active' },
  ];
  internals.gridApi = {
    isDestroyed: () => false,
    applyTransaction: applyTransactionSpy,
    setGridOption: vi.fn(),
  };
  internals.processData();
  void grid.ngOnInit();

  return { grid, applyTransactionSpy };
}

describe('EntityDataGridComponent — live row patching & pending changes pill', () => {
  let entity: EntityInfo;
  let currentGrid: EntityDataGridComponent | null = null;

  beforeEach(() => {
    entity = makeEntityInfo();
  });

  afterEach(() => {
    currentGrid?.ngOnDestroy();
    currentGrid = null;
    vi.restoreAllMocks();
  });

  it('keeps wide rows independent, including absent fields, state and absolute scroll indices', () => {
    const fields = Array.from({ length: 80 }, (_, i) => ({ Name: 'Field' + i, Type: 'nvarchar' }));
    const info = new EntityInfo({
      Name: 'Contracts', EntityFields: [{ Name: 'ID', Type: 'int', IsPrimaryKey: true }, ...fields]
    });
    const { grid } = makeLiveGrid(info);
    currentGrid = grid;
    const rows = Array.from({ length: 100 }, (_, i) => ({ ID: i + 1, Field0: 'value' + i }));
    const key = grid['getRowKey'](rows[0]);
    const next = grid['getRowKey'](rows[1]);
    grid['_selectedKeys'] = [key, next];
    grid['_editingRowKey'] = next;
    grid['_pendingChanges'] = ['Field0', 'Field1'].map(field => ({
      rowKey: key, row: rows[0], field, changeType: 'update', oldValue: '', newValue: 'new'
    }));
    grid['_striped'] = true;
    const page = grid['buildGridRows'](rows, 101);
    expect(Object.keys(page[0])).toEqual(['__pk', 'ID', ...fields.map(field => field.Name)]);
    expect(page[0].__pk).toBe(key);
    expect(page[1].__pk).toBe(next);
    expect(page[0].Field79).toBeUndefined();
    page[0].Field0 = 'changed';
    expect(page[1].Field0).toBe('value1');
    expect(rows[0].Field0).toBe('value0');
    expect(grid['_rowDataMap'].get(key)).toMatchObject({
      index: 101, selected: true, dirty: true, editing: false, cssClasses: ['grid-row-alt']
    });
    expect(grid['_rowDataMap'].get(next)).toMatchObject({
      index: 102, selected: true, dirty: false, editing: true, cssClasses: []
    });

    grid['_pendingChanges'] = [];
    grid['_selectedKeys'] = [];
    grid['_data'] = rows;
    grid['processData']();
    expect(grid.RowData[0].Field0).toBe('value0');
    expect(grid['_rowDataMap'].get(key)).toMatchObject({ index: 0, selected: false, dirty: false });
    expect(grid['_rowDataMap'].size).toBe(rows.length);
  });

  it('preserves ordered selection events, mutable input refresh and independent snapshots', () => {
    const { grid } = makeLiveGrid(entity);
    currentGrid = grid;
    const keys = grid.RowData.map(row => String(row.__pk));
    const mutable = [keys[0], 'extra'];
    grid.SelectedKeys = mutable;
    expect(grid['_rowDataMap'].get(keys[0])?.selected).toBe(true);
    mutable[0] = keys[1];
    grid.SelectedKeys = mutable;
    expect(grid['_rowDataMap'].get(keys[0])?.selected).toBe(false);
    expect(grid['_rowDataMap'].get(keys[1])?.selected).toBe(true);

    const steps: string[] = [];
    grid.BeforeRowDeselect.subscribe(e => {
      steps.push('remove ' + e.rowKey);
      e.currentSelection.length = 0;
      grid.BeforeRowSelect.subscribe(add => steps.push('add ' + add.rowKey));
    });
    grid.AfterRowDeselect.subscribe(e => {
      steps.push('removed ' + e.rowKey);
      e.newSelection.length = 0;
    });
    grid.AfterRowSelect.subscribe(e => {
      steps.push('added ' + e.rowKey);
      expect(e.previousSelection).toEqual([keys[1], 'extra']);
      expect(e.newSelection).toEqual([keys[0], 'EXTRA']);
    });
    grid.SelectionChange.subscribe(value => steps.push(value.join(',')));
    grid['applyGridSelection']([keys[0], 'EXTRA']);
    expect(steps).toEqual(['remove ' + keys[1], 'add ' + keys[0], 'removed ' + keys[1],
      'added ' + keys[0], keys[0] + ',EXTRA']);
    expect(grid.SelectedKeys).toEqual([keys[0], 'EXTRA']);
    expect(grid['_rowDataMap'].get(keys[0])?.selected).toBe(true);
    expect(grid['_rowDataMap'].get(keys[1])?.selected).toBe(false);
  });

  it('updates the final selection even without per-row subscribers', () => {
    const { grid } = makeLiveGrid(entity);
    currentGrid = grid;
    const keys = grid.RowData.map(row => String(row.__pk));
    const changed = vi.fn();
    grid.SelectionChange.subscribe(changed);
    const emit = vi.spyOn(grid.AfterRowSelect, 'emit');
    grid['applyGridSelection'](keys);
    expect(changed).toHaveBeenCalledWith(keys);
    expect(emit).not.toHaveBeenCalled();
    expect(grid.GetSelectedRows()).toHaveLength(keys.length);
    grid['applyGridSelection']([]);
    expect(grid.GetSelectedRows()).toHaveLength(0);
  });

  it('patches an existing visible row in place via gridApi.applyTransaction when saved', () => {
    const { grid, applyTransactionSpy } = makeLiveGrid(entity);
    currentGrid = grid;

    const savedEntity = {
      EntityInfo: { Name: 'Contracts' },
      GetAll: () => ({ ID: 'C-101', Name: 'Alpha Agreement (Amended)', Status: 'Executed' }),
    } as unknown as BaseEntity;

    const evt = new BaseEntityEvent();
    evt.type = 'save';
    evt.baseEntity = savedEntity;
    MJGlobal.Instance.RaiseEvent({
      component: savedEntity,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: evt,
    });

    expect(applyTransactionSpy).toHaveBeenCalledTimes(1);
    expect(applyTransactionSpy).toHaveBeenCalledWith({
      update: [
        {
          __pk: 'ID|C-101',
          ID: 'C-101',
          Name: 'Alpha Agreement (Amended)',
          Status: 'Executed',
        },
      ],
    });
    expect(grid.RowData[0]['Name']).toBe('Alpha Agreement (Amended)');
    expect(grid.RowData[0]['Status']).toBe('Executed');
    expect(grid.LastPatchedRowKey).toBe('ID|C-101');
    expect(grid.LivePendingChangesCount).toBe(0);
  });

  it('increments LivePendingChangesCount when a new record is created or a record is deleted, and clears on dismiss', () => {
    const { grid, applyTransactionSpy } = makeLiveGrid(entity);
    currentGrid = grid;

    const remoteCreateEvt = new BaseEntityEvent();
    remoteCreateEvt.type = 'remote-invalidate';
    remoteCreateEvt.payload = { entityName: 'Contracts', key: 'ID|C-999', action: 'save' };
    MJGlobal.Instance.RaiseEvent({
      component: grid,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: remoteCreateEvt,
    });

    expect(applyTransactionSpy).not.toHaveBeenCalled();
    expect(grid.LivePendingChangesCount).toBe(1);

    const remoteDeleteEvt = new BaseEntityEvent();
    remoteDeleteEvt.type = 'remote-invalidate';
    remoteDeleteEvt.payload = { entityName: 'Contracts', key: 'ID|C-102', action: 'delete' };
    MJGlobal.Instance.RaiseEvent({
      component: grid,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: remoteDeleteEvt,
    });

    expect(grid.LivePendingChangesCount).toBe(2);

    grid.OnDismissLiveGridPill({ stopPropagation: () => {} } as unknown as MouseEvent);
    expect(grid.LivePendingChangesCount).toBe(0);
  });
});
