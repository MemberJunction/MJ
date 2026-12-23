import { EventEmitter } from '@angular/core';
import { describe, it, expect, vi } from 'vitest';
import type { IDataRenderer } from '../lib/contracts/data-renderer.contracts';
import {
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
} from '../lib/contracts/data-viewer.events';
import {
  BindLegacyRendererToDataRenderer,
  ResolveLegacyViewTypeDelegation,
  type ILegacyViewRendererLike,
} from '../lib/bridge/legacy-view-renderer.bridge';

function createLegacyHost(): ILegacyViewRendererLike<Record<string, unknown>> {
  return {
    entity: null,
    records: [{ ID: '1', Name: 'Alpha' }],
    selectedRecordId: '1',
    filterText: 'alp',
    config: { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate' },
    provider: null,
    totalRecordCount: 1,
    isLoading: false,
    recordSelected: new EventEmitter<unknown>(),
    recordOpened: new EventEmitter<unknown>(),
    OpenRelatedRecordRequested: new EventEmitter<{ entityName: string; recordKey: unknown }>(),
    configChanged: new EventEmitter<Record<string, unknown>>(),
    dataRequest: new EventEmitter(),
    configureRequested: new EventEmitter<void>(),
    createRecordRequested: new EventEmitter<void>(),
    DrilldownToGridRequested: new EventEmitter(),
  };
}

function createTargetRenderer(viewTypeName: string = 'Timeline'): IDataRenderer<Record<string, unknown>> {
  return {
    ViewTypeName: viewTypeName,
    Schema: null,
    Data: [],
    UniversalSettings: null,
    Config: {},
    SelectedKeys: [],
    Provider: null,
    ReadOnly: false,
    Loading: false,
    TotalRowCount: 0,
    AriaLabel: '',
    BeforeRowSelect: new EventEmitter(),
    AfterRowSelect: new EventEmitter(),
    BeforeRowOpen: new EventEmitter(),
    AfterRowOpen: new EventEmitter(),
    BeforeRelatedRecordOpen: new EventEmitter(),
    AfterRelatedRecordOpen: new EventEmitter(),
    ConfigChange: new EventEmitter(),
    SelectionChange: new EventEmitter(),
    DataRequest: new EventEmitter(),
    ConfigureRequested: new EventEmitter(),
    CreateRecordRequested: new EventEmitter(),
    DrilldownRequested: new EventEmitter(),
  };
}

describe('Legacy IViewRenderer bridge', () => {
  it('delegates saved Timeline views with layoutMode: gantt to GanttViewType', () => {
    const resolved = ResolveLegacyViewTypeDelegation('Timeline', {
      layoutMode: 'gantt',
      dateFieldName: 'BeginDate',
      endDateFieldName: 'DueDate',
    });
    expect(resolved.EffectiveViewType).toBe('Gantt');
    expect(resolved.DelegatedFromTimelineGantt).toBe(true);
    expect(resolved.Config['startDateField']).toBe('BeginDate');
    expect(resolved.Config['endDateField']).toBe('DueDate');
  });

  it('syncs inputs and forwards events to a Gantt target when SourceViewType is Timeline (layoutMode: gantt)', () => {
    const legacy = createLegacyHost();
    const target = createTargetRenderer('Gantt');
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const onRelated = vi.fn();
    const onConfig = vi.fn();
    const onDataReq = vi.fn();
    const onDrill = vi.fn();

    legacy.recordSelected.subscribe(onSelect);
    legacy.recordOpened.subscribe(onOpen);
    legacy.OpenRelatedRecordRequested!.subscribe(onRelated);
    legacy.configChanged.subscribe(onConfig);
    legacy.dataRequest!.subscribe(onDataReq);
    legacy.DrilldownToGridRequested!.subscribe(onDrill);

    const binding = BindLegacyRendererToDataRenderer(legacy, target, { SourceViewType: 'Timeline' });
    expect(binding.DelegatedFromTimelineGantt).toBe(true);
    expect(target.Data).toEqual([{ ID: '1', Name: 'Alpha' }]);
    expect(target.SelectedKeys).toEqual(['1']);
    expect(target.UniversalSettings?.searchText).toBe('alp');
    expect(target.Config['startDateField']).toBe('StartDate');
    expect(target.Config['endDateField']).toBe('EndDate');

    target.AfterRowSelect.emit(new DataViewerRowEventArgs(target, { ID: '1' }, '1'));
    target.AfterRowOpen.emit(new DataViewerRowEventArgs(target, { ID: '1' }, '1'));
    target.AfterRelatedRecordOpen.emit(
      new DataViewerRelatedRecordEventArgs(target, 'Accounts', 'ACC-9', 'AccountID'),
    );
    target.ConfigChange.emit({ density: 'compact' });
    target.DataRequest!.emit({ Sort: [{ field: 'Name', direction: 'asc' }], Page: 2 });
    target.DrilldownRequested!.emit({ Label: 'Open', Filters: [{ Field: 'Status', Value: 'Open' }] });

    expect(onSelect).toHaveBeenCalledWith({ ID: '1' });
    expect(onOpen).toHaveBeenCalledWith({ ID: '1' });
    expect(onRelated).toHaveBeenCalledWith({ entityName: 'Accounts', recordKey: 'ACC-9' });
    expect(onConfig).toHaveBeenCalledWith({ density: 'compact' });
    expect(onDataReq).toHaveBeenCalledWith({ sort: [{ field: 'Name', direction: 'asc' }], page: 2 });
    expect(onDrill).toHaveBeenCalledWith({ Label: 'Open', Filters: [{ Field: 'Status', Value: 'Open' }] });

    binding.Dispose();
    target.AfterRowSelect.emit(new DataViewerRowEventArgs(target, { ID: '2' }, '2'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('does NOT map Timeline config to Gantt keys when targeting a Timeline renderer', () => {
    const legacy = createLegacyHost();
    const timelineTarget = createTargetRenderer('Timeline');

    const withSource = BindLegacyRendererToDataRenderer(legacy, timelineTarget, { SourceViewType: 'Timeline' });
    expect(withSource.DelegatedFromTimelineGantt).toBe(false);
    expect(timelineTarget.Config['dateFieldName']).toBe('StartDate');
    expect(timelineTarget.Config['endDateFieldName']).toBe('EndDate');
    expect(timelineTarget.Config['startDateField']).toBeUndefined();
    withSource.Dispose();

    const withoutSource = BindLegacyRendererToDataRenderer(legacy, timelineTarget);
    expect(withoutSource.DelegatedFromTimelineGantt).toBe(false);
    expect(timelineTarget.Config['dateFieldName']).toBe('StartDate');
    expect(timelineTarget.Config['startDateField']).toBeUndefined();
    withoutSource.Dispose();
  });

  it('passes native Gantt config through intact when SourceViewType is Gantt', () => {
    const legacy = createLegacyHost();
    legacy.config = { startDateField: 'BeginAt', endDateField: 'FinishAt', showCriticalPath: true };
    const ganttTarget = createTargetRenderer('Gantt');

    const binding = BindLegacyRendererToDataRenderer(legacy, ganttTarget, { SourceViewType: 'Gantt' });
    expect(binding.DelegatedFromTimelineGantt).toBe(false);
    expect(ganttTarget.Config['startDateField']).toBe('BeginAt');
    expect(ganttTarget.Config['endDateField']).toBe('FinishAt');
    expect(ganttTarget.Config['showCriticalPath']).toBe(true);
    binding.Dispose();
  });
});
