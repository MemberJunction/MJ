import { describe, expect, it } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import type { IDisplayConfiguration } from '@memberjunction/display-core';
import {
  DataViewerCellEditEventArgs,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
} from '@memberjunction/ng-data-viewer';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import {
  ComputeSafeDisplayConfigSignature,
  MergeFieldOverridesIntoGridState,
  ProjectGridStateToFieldOverrides,
  ShouldMountInDataViewer,
} from './entity-viewer-data-bridge.helper';
import {
  BuildCalendarPatch,
  BuildCellEditPatch,
  BuildGanttDatePatch,
  BuildGanttLinkPatch,
  BuildGanttProgressPatch,
  BuildKanbanMovePatch,
  BuildNodeReparentPatch,
  BuildQuickCreateFieldValues,
} from './entity-viewer-mutation.bridge';

describe('EntityViewer L3A lift-and-shift parity (C1-C5, H1-H2, L2-L1)', () => {
  it('C3: GridViewType.ProvidesOwnExport is false so ViewWorkspace exposes full Export dialog', () => {
    const desc = new GridViewType();
    expect(desc.ProvidesOwnExport).toBe(false);
  });

  it('C5: ShouldMountInDataViewer excludes ClusterViewType so real vector-embedding ClusterViewRendererComponent mounts', () => {
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'ClusterViewType' } }, {}, 'always')).toBe(false);
    expect(ShouldMountInDataViewer({ key: 'Cluster', label: 'Cluster' }, {}, 'always')).toBe(false);
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'GridViewType' } }, {}, 'always')).toBe(true);
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'KanbanViewType' } }, {}, 'always')).toBe(true);
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'PivotViewType' } }, {}, 'always')).toBe(true);
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'ChartViewType' } }, {}, 'always')).toBe(true);
    expect(ShouldMountInDataViewer({ descriptor: { Name: 'MapViewType' } }, {}, 'always')).toBe(true);
  });

  it('C4: projects GridState.columnSettings into fieldOverrides + pinned lists and merges column resize/reorder back', () => {
    const gridState = {
      columnSettings: [
        { Name: 'Name', hidden: false, orderIndex: 0, width: 220, pinned: 'left' as const },
        { Name: 'Status', hidden: false, orderIndex: 1, width: 140, userDisplayName: 'Stage' },
        { Name: 'Notes', hidden: true, orderIndex: 2, width: 300 },
        { Name: 'TotalAmount', hidden: false, orderIndex: 3, width: 150, pinned: 'right' as const },
      ],
    };
    const projected = ProjectGridStateToFieldOverrides(gridState);
    expect(projected.FieldOverrides).toHaveLength(4);
    expect(projected.FieldOverrides[0]).toMatchObject({ fieldName: 'Name', hidden: false, sequence: 0, width: 220 });
    expect(projected.FieldOverrides[1]).toMatchObject({ fieldName: 'Status', displayName: 'Stage' });
    expect(projected.FieldOverrides[2]).toMatchObject({ fieldName: 'Notes', hidden: true });
    expect(projected.PinnedLeftFields).toEqual(['Name']);
    expect(projected.PinnedRightFields).toEqual(['TotalAmount']);

    const resized = [
      { fieldName: 'Status', hidden: false, sequence: 0, width: 140 },
      { fieldName: 'Name', hidden: false, sequence: 1, width: 310 },
      { fieldName: 'Notes', hidden: true, sequence: 2, width: 300 },
    ];
    const merged = MergeFieldOverridesIntoGridState(gridState, resized, null);
    expect(merged.columnSettings?.[0]).toMatchObject({ Name: 'Status', orderIndex: 0 });
    expect(merged.columnSettings?.[1]).toMatchObject({ Name: 'Name', orderIndex: 1, width: 310, pinned: 'left' });
  });

  it('C1: builds accurate field patches for Grid, Kanban, Calendar, Gantt, Hierarchy, and QuickCreate mutations', () => {
    const cellArgs = new DataViewerCellEditEventArgs({}, { ID: '1', Name: 'Old' }, '1', 'Name', 'Old', 'New');
    expect(BuildCellEditPatch(cellArgs)).toEqual({ Name: 'New' });

    const kanbanArgs = new DataViewerKanbanMoveEventArgs({}, '1', 'Status', 'Open', 'Done', 'TeamA', 'TeamB');
    expect(BuildKanbanMovePatch(kanbanArgs, { groupByField: 'Status', swimlaneField: 'Team' })).toEqual({
      Status: 'Done',
      Team: 'TeamB',
    });

    const calMove = new DataViewerEventMoveEventArgs({}, '1', new Date('2026-05-01'), 2, { StartDate: '2026-05-01' });
    expect(BuildCalendarPatch(calMove)).toEqual({ StartDate: '2026-05-01' });
    const calResize = new DataViewerEventResizeEventArgs({}, '1', 'end', 3, { EndDate: '2026-05-04' });
    expect(BuildCalendarPatch(calResize)).toEqual({ EndDate: '2026-05-04' });

    const start = new Date('2026-05-01T00:00:00.000Z');
    const end = new Date('2026-05-10T00:00:00.000Z');
    const ganttCfg = { startDateField: 'StartDate', endDateField: 'DueDate', progressField: 'PctComplete', dependencyField: 'Predecessors' };
    const resched = new DataViewerTaskRescheduleEventArgs({}, 't1', start, end, start, end, 2);
    expect(BuildGanttDatePatch(resched, ganttCfg, null)).toEqual({
      StartDate: start.toISOString(),
      DueDate: end.toISOString(),
    });
    const resize = new DataViewerTaskResizeEventArgs({}, 't1', 'end', start, end, start, end, 9);
    expect(BuildGanttDatePatch(resize, ganttCfg, null)).toEqual({
      StartDate: start.toISOString(),
      DueDate: end.toISOString(),
    });
    const prog = new DataViewerProgressChangeEventArgs({}, 't1', 'PctComplete', 25, 75);
    expect(BuildGanttProgressPatch(prog, ganttCfg, null)).toEqual({ PctComplete: 75 });
    const link = new DataViewerLinkEventArgs({}, 'create', 't0', 't1');
    expect(BuildGanttLinkPatch(link, { ID: 't1', Predecessors: 't-prev' }, ganttCfg, null)).toEqual({
      Predecessors: 't-prev,t0',
    });

    const reparent = new DataViewerNodeReparentEventArgs({}, 'n1', 'ParentID', 'old-p', 'new-p');
    expect(BuildNodeReparentPatch(reparent)).toEqual({ ParentID: 'new-p' });

    const mockEntity = { Name: 'Tasks', NameField: { Name: 'Title' }, Fields: [{ Name: 'Title', IsNameField: true }] } as unknown as EntityInfo;
    const quickArgs = new DataViewerQuickCreateEventArgs({}, 'kanban', 'Ship fix', {}, 'In Progress', 'Core');
    expect(BuildQuickCreateFieldValues(quickArgs, mockEntity, { groupByField: 'Status', swimlaneField: 'Team' }, null)).toEqual({
      Title: 'Ship fix',
      Status: 'In Progress',
      Team: 'Core',
    });
  });

  it('L2-L1: ComputeSafeDisplayConfigSignature preserves shared non-circular sub-objects and survives true cycles', () => {
    const shared = { field: 'Name', direction: 'asc' as const };
    const cfg: IDisplayConfiguration = {
      universalSettings: { sort: [shared, shared] },
      viewTypeConfigs: [],
    };
    const sig = ComputeSafeDisplayConfigSignature(cfg);
    expect(sig).not.toContain('[Circular]');
    expect(sig).toBe(JSON.stringify(cfg));

    const cyclic: Record<string, unknown> = { viewTypeConfigs: [] };
    cyclic['self'] = cyclic;
    const cycSig = ComputeSafeDisplayConfigSignature(cyclic as unknown as IDisplayConfiguration);
    expect(cycSig).toContain('[Circular]');
  });

  it('R2-L1-L3 & L3-L6: ProjectGridStateToFieldOverrides preserves non-grid override props and QuickCreate fails closed without user', async () => {
    const existing = [
      {
        fieldName: 'Revenue',
        format: { Kind: 'currency' as const, CurrencyCode: 'USD' },
        semanticRole: 'currency' as const,
      },
      {
        fieldName: 'Status',
        colorMap: { Open: 'success' },
      },
    ];
    const projected = ProjectGridStateToFieldOverrides(
      {
        columnSettings: [
          { ID: 'c1', Name: 'Revenue', hidden: false, width: 180, orderIndex: 0 },
        ],
      },
      existing,
    );
    const rev = projected.FieldOverrides.find((f) => f.fieldName === 'Revenue');
    expect(rev?.width).toBe(180);
    expect(rev?.format).toEqual({ Kind: 'currency', CurrencyCode: 'USD' });
    expect(rev?.semanticRole).toBe('currency');
    expect(projected.FieldOverrides.find((f) => f.fieldName === 'Status')?.colorMap).toEqual({ Open: 'success' });

    const { PersistEntityViewerQuickCreate } = await import('./entity-viewer-mutation.bridge');
    const entity = { Name: 'Tasks', Fields: [], GetUserPermisions: () => ({ CanCreate: true }) } as unknown as EntityInfo;
    const noUserProvider = { CurrentUser: undefined } as unknown as import('@memberjunction/core').IMetadataProvider;
    const outcome = await PersistEntityViewerQuickCreate({
      Entity: entity,
      Values: { Name: 'Test' },
      Provider: noUserProvider,
    });
    expect(outcome.Success).toBe(false);
    expect(outcome.ErrorMessage).toContain('permission');
  });

  it('R3-L1-LD & L3-L3: QuickCreate rejects FLS-denied create field cleanly without BaseEntity.Set()', async () => {
    const { PersistEntityViewerQuickCreate } = await import('./entity-viewer-mutation.bridge');
    const mockField = {
      Name: 'SecretNote',
      DisplayNameOrName: 'Secret Note',
      ReadOnly: false,
      IsVirtual: false,
      IsPrimaryKey: false,
      HasFieldPermissions: true,
      GetUserFieldPermissions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false }),
    };
    const mockEntity = {
      Name: 'Tasks',
      EnableFieldLevelSecurity: true,
      Fields: [mockField],
      GetUserPermisions: () => ({ CanCreate: true }),
    } as unknown as EntityInfo;
    const setSpy = vi.fn();
    const saveSpy = vi.fn().mockResolvedValue(true);
    const mockProvider = {
      CurrentUser: { ID: 'u-1' },
      GetEntityObject: vi.fn().mockResolvedValue({
        NewRecord: vi.fn(),
        Set: setSpy,
        GetFieldByName: vi.fn().mockReturnValue({ Value: null }),
        Save: saveSpy,
        GetAll: () => ({}),
      }),
    } as unknown as import('@memberjunction/core').IMetadataProvider;

    const outcome = await PersistEntityViewerQuickCreate({
      Entity: mockEntity,
      Values: { SecretNote: 'classified' },
      Provider: mockProvider,
    });
    expect(outcome.Success).toBe(false);
    expect(outcome.ErrorMessage).toContain('Field-level security');
    expect(setSpy).not.toHaveBeenCalled();
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('R3-L1-HA: grid column reorder index maps against cleaned data columns (excluding selection/expander columns)', () => {
    const rawDisplayed = ['ag-Grid-SelectionColumn', '__mjExpand', 'Name', 'Amount', 'Status', 'Owner'];
    const dataCols = rawDisplayed.filter((id) => id !== '__mjExpand' && !id.startsWith('ag-Grid-'));
    // Moving Owner right after Name produces dataCols = ['Name', 'Owner', 'Amount', 'Status']
    const reordered = ['Name', 'Owner', 'Amount', 'Status'];
    const toIndex = Math.max(0, reordered.indexOf('Owner'));
    expect(toIndex).toBe(1);
    const overrides = MergeFieldOverridesIntoGridState(
      { columnSettings: dataCols.map((Name, i) => ({ ID: Name, Name, hidden: false, orderIndex: i })) },
      reordered.map((fieldName, sequence) => ({ fieldName, sequence })),
    );
    expect(overrides.columnSettings?.find((c) => c.Name === 'Owner')?.orderIndex).toBe(1);
    expect(overrides.columnSettings?.find((c) => c.Name === 'Name')?.orderIndex).toBe(0);
  });
});
