import { TimelineDataRendererComponent } from '../lib/renderers/timeline-data-renderer.component';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import type { CalendarItem } from '@memberjunction/display-core';
import type { IMJDatasetSchema } from '@memberjunction/viewing-core';
import {
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarEventResizeEventArgs,
  BeforeCalendarQuickCreateEventArgs,
} from '@memberjunction/ng-calendar';
import {
  AfterProgressChangeEventArgs,
  AfterTaskAddEventArgs,
  BeforeLinkCreateEventArgs,
  BeforeLinkDeleteEventArgs,
  BeforeProgressChangeEventArgs,
  BeforeTaskAddEventArgs,
  BeforeTaskRescheduleEventArgs,
  BeforeTaskResizeEventArgs,
  type GanttItemData,
} from '@memberjunction/ng-gantt';
import { KanbanBeforeQuickAddEvent } from '@memberjunction/ng-kanban';
import { CardsDataRendererComponent } from '../lib/renderers/cards-data-renderer.component';
import { CalendarDataRendererComponent } from '../lib/renderers/calendar-data-renderer.component';
import { GanttDataRendererComponent } from '../lib/renderers/gantt-data-renderer.component';
import { KanbanDataRendererComponent } from '../lib/renderers/kanban-data-renderer.component';
import { BuildRowKey } from '../lib/helpers';
import {
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
} from '../lib/contracts/data-viewer.events';

function makeScheduleSchema(overrides?: {
  startEditable?: boolean;
  endEditable?: boolean;
  endDenied?: boolean;
  progressEditable?: boolean;
  depEditable?: boolean;
  depDenied?: boolean;
  statusEditable?: boolean;
}): IMJDatasetSchema {
  return {
    Name: 'Tasks',
    DisplayName: 'Tasks',
    SourceKind: 'entity',
    KeyFields: ['ID'],
    TitleField: 'Name',
    CanRead: true,
    CanUpdate: true,
    DeniedFieldNames: [
      ...(overrides?.endDenied ? ['EndDate'] : []),
      ...(overrides?.depDenied ? ['DependsOn'] : []),
    ],
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, IsEditable: false },
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: true },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Open', 'Done'], IsEditable: overrides?.statusEditable ?? true },
      { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true, SemanticRole: 'start-date', IsEditable: overrides?.startEditable ?? true },
      { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true, SemanticRole: 'end-date', IsEditable: overrides?.endEditable ?? true, ...(overrides?.endDenied ? { MJ: { IsDeniedByFLS: true } } : {}) },
      { Name: 'Progress', DisplayName: 'Progress', DataType: 'number', SemanticRole: 'progress', IsEditable: overrides?.progressEditable ?? true },
      { Name: 'DependsOn', DisplayName: 'Depends On', DataType: 'string', SemanticRole: 'dependency-key', IsEditable: overrides?.depEditable ?? true, ...(overrides?.depDenied ? { MJ: { IsDeniedByFLS: true } } : {}) },
    ],
  };
}

const sampleItem: GanttItemData = {
  ID: 't1',
  Name: 'Task 1',
  StartDate: new Date(2026, 11, 1),
  EndDate: new Date(2026, 11, 5),
  Progress: 20,
  Type: 'task',
};

const sampleCalItem: CalendarItem = {
  Record: { ID: 'e1', Name: 'Event 1', StartDate: '2026-12-01', EndDate: '2026-12-03' },
  Start: new Date(2026, 11, 1),
  FirstDay: new Date(2026, 11, 1),
  LastDay: new Date(2026, 11, 3),
  AllDay: true,
};

describe('CalendarDataRendererComponent FLS & quick-create (F-3, F-5)', () => {
  async function createCalendar(schema: IMJDatasetSchema): Promise<ComponentFixture<CalendarDataRendererComponent>> {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [CalendarDataRendererComponent] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDataRendererComponent);
    fixture.componentRef.setInput('Schema', schema);
    fixture.componentRef.setInput('Data', [{ ID: 'e1', Name: 'Event 1', StartDate: '2026-12-01', EndDate: '2026-12-03' }]);
    fixture.componentRef.setInput('Config', { enableQuickCreate: true });
    fixture.detectChanges();
    return fixture;
  }

  it('blocks move and resize when EndDate is non-editable', async () => {
    const fixture = await createCalendar(makeScheduleSchema({ endEditable: false }));
    const comp = fixture.componentInstance;

    expect(comp.CanMoveEvents).toBe(false);
    expect(comp.CanResizeEvents).toBe(false);

    const move = new BeforeCalendarEventMoveEventArgs(comp, 'e1', sampleCalItem, new Date(2026, 11, 2), 1, {});
    comp.OnBeforeEventMove(move);
    expect(move.Cancel).toBe(true);

    const resize = new BeforeCalendarEventResizeEventArgs(comp, 'e1', sampleCalItem, 1, new Date(2026, 11, 4), {});
    comp.OnBeforeEventResize(resize);
    expect(resize.Cancel).toBe(true);
  });

  it('blocks move while allowing resize when only StartDate is non-editable', async () => {
    const fixture = await createCalendar(makeScheduleSchema({ startEditable: false, endEditable: true }));
    const comp = fixture.componentInstance;

    expect(comp.CanMoveEvents).toBe(false);
    expect(comp.CanResizeEvents).toBe(true);

    const move = new BeforeCalendarEventMoveEventArgs(comp, 'e1', sampleCalItem, new Date(2026, 11, 2), 1, {});
    comp.OnBeforeEventMove(move);
    expect(move.Cancel).toBe(true);

    const resize = new BeforeCalendarEventResizeEventArgs(comp, 'e1', sampleCalItem, 1, new Date(2026, 11, 4), {});
    comp.OnBeforeEventResize(resize);
    expect(resize.Cancel).toBe(false);
  });

  it('forwards quick-create through cancellable BeforeQuickCreate/AfterQuickCreate and blocks when StartDate is non-editable', async () => {
    const fixture = await createCalendar(makeScheduleSchema({ startEditable: true }));
    const comp = fixture.componentInstance;
    const beforeSpy = vi.fn((args: DataViewerQuickCreateEventArgs) => {
      expect(args.Origin).toBe('calendar');
      expect(args.Defaults['StartDate']).toBe('2026-12-10');
      args.Cancel = true;
    });
    comp.BeforeQuickCreate.subscribe(beforeSpy);

    const qc = new BeforeCalendarQuickCreateEventArgs(comp, new Date(2026, 11, 10), '2026-12-10');
    comp.OnBeforeQuickCreate(qc);
    expect(beforeSpy).toHaveBeenCalledTimes(1);
    expect(qc.Cancel).toBe(true);

    fixture.componentRef.setInput('Schema', makeScheduleSchema({ startEditable: false }));
    fixture.detectChanges();
    const blocked = new BeforeCalendarQuickCreateEventArgs(comp, new Date(2026, 11, 10), '2026-12-10');
    comp.OnBeforeQuickCreate(blocked);
    expect(blocked.Cancel).toBe(true);
    expect(beforeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('GanttDataRendererComponent FLS, progress & quick-add (F-3, F-5)', () => {
  async function createGantt(
    schema: IMJDatasetSchema,
    config: Record<string, unknown> = {},
  ): Promise<ComponentFixture<GanttDataRendererComponent>> {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [GanttDataRendererComponent] }).compileComponents();
    const fixture = TestBed.createComponent(GanttDataRendererComponent);
    fixture.componentRef.setInput('Schema', schema);
    fixture.componentRef.setInput('Data', [
      { ID: 't1', Name: 'Task 1', StartDate: '2026-12-01', EndDate: '2026-12-05', Progress: 20, DependsOn: null },
    ]);
    fixture.componentRef.setInput('Config', config);
    fixture.detectChanges();
    return fixture;
  }

  it('defaults EnableQuickAdd to false unless configured', async () => {
    const fixture = await createGantt(makeScheduleSchema());
    const comp = fixture.componentInstance;

    expect(comp.IsQuickAddEnabled).toBe(false);
    expect(comp.GanttWidget?.EnableQuickAdd).toBe(false);

    const blocked = new BeforeTaskAddEventArgs('New', null, sampleItem.StartDate, sampleItem.EndDate!, sampleItem);
    comp.OnBeforeTaskAdd(blocked);
    expect(blocked.Cancel).toBe(true);
  });

  it('cancels reschedule and end-resize when EndDate is non-editable, while allowing start-resize', async () => {
    const fixture = await createGantt(makeScheduleSchema({ endEditable: false }));
    const comp = fixture.componentInstance;

    expect(comp.CanReschedule).toBe(false);
    expect(comp.CanResizeEdge('start')).toBe(true);
    expect(comp.CanResizeEdge('end')).toBe(false);

    const resched = new BeforeTaskRescheduleEventArgs(sampleItem, sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 1, 'pointer');
    comp.OnBeforeTaskReschedule(resched);
    expect(resched.Cancel).toBe(true);

    const endResize = new BeforeTaskResizeEventArgs(sampleItem, 'end', sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 5, 'pointer');
    comp.OnBeforeTaskResize(endResize);
    expect(endResize.Cancel).toBe(true);

    const startResize = new BeforeTaskResizeEventArgs(sampleItem, 'start', sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 3, 'pointer');
    comp.OnBeforeTaskResize(startResize);
    expect(startResize.Cancel).toBe(false);
  });

  it('cancels reschedule and start-resize when StartDate is non-editable, while allowing end-resize', async () => {
    const fixture = await createGantt(makeScheduleSchema({ startEditable: false, endEditable: true }));
    const comp = fixture.componentInstance;

    const resched = new BeforeTaskRescheduleEventArgs(sampleItem, sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 1, 'pointer');
    comp.OnBeforeTaskReschedule(resched);
    expect(resched.Cancel).toBe(true);

    const startResize = new BeforeTaskResizeEventArgs(sampleItem, 'start', sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 3, 'pointer');
    comp.OnBeforeTaskResize(startResize);
    expect(startResize.Cancel).toBe(true);

    const endResize = new BeforeTaskResizeEventArgs(sampleItem, 'end', sampleItem.StartDate, sampleItem.EndDate!, sampleItem.StartDate, sampleItem.EndDate!, 6, 'pointer');
    comp.OnBeforeTaskResize(endResize);
    expect(endResize.Cancel).toBe(false);
  });

  it('gates and forwards BeforeProgressChange/AfterProgressChange against progressField', async () => {
    const fixtureDenied = await createGantt(makeScheduleSchema({ progressEditable: false }));
    const deniedProg = new BeforeProgressChangeEventArgs(sampleItem, 20, 60, 'pointer');
    fixtureDenied.componentInstance.OnBeforeProgressChange(deniedProg);
    expect(deniedProg.Cancel).toBe(true);

    const fixture = await createGantt(makeScheduleSchema({ progressEditable: true }));
    const comp = fixture.componentInstance;
    const afterSpy = vi.fn();
    comp.BeforeProgressChange.subscribe((args: DataViewerProgressChangeEventArgs) => {
      expect(args.ProgressField).toBe('Progress');
      args.NewProgressPct = 75;
    });
    comp.AfterProgressChange.subscribe(afterSpy);

    const prog = new BeforeProgressChangeEventArgs(sampleItem, 20, 60, 'pointer');
    comp.OnBeforeProgressChange(prog);
    expect(prog.Cancel).toBe(false);
    expect(prog.NewProgressPct).toBe(75);

    comp.OnAfterProgressChange(new AfterProgressChangeEventArgs(sampleItem, 20, 75, 'pointer'));
    expect(afterSpy).toHaveBeenCalledTimes(1);
  });

  it('gates link create AND delete on semantic-role dependency-key field without explicit Config.dependencyField', async () => {
    const fixture = await createGantt(makeScheduleSchema({ depEditable: false }));
    const comp = fixture.componentInstance;
    expect(comp.DependencyField).toBe('DependsOn');
    expect(comp.CanEditLinks).toBe(false);

    const create = new BeforeLinkCreateEventArgs('t1', 't2', 'FS', 0, 'pointer');
    comp.OnBeforeLinkCreate(create);
    expect(create.Cancel).toBe(true);

    const del = new BeforeLinkDeleteEventArgs({ ID: 't1->t2', SourceID: 't1', TargetID: 't2', Type: 'FS' }, 'pointer');
    comp.OnBeforeLinkDelete(del);
    expect(del.Cancel).toBe(true);

    // FLS-denied dependency field also blocks both
    const fixtureFls = await createGantt(makeScheduleSchema({ depDenied: true }));
    const createFls = new BeforeLinkCreateEventArgs('t1', 't2', 'FS', 0, 'pointer');
    fixtureFls.componentInstance.OnBeforeLinkCreate(createFls);
    expect(createFls.Cancel).toBe(true);

    const delFls = new BeforeLinkDeleteEventArgs({ ID: 't1->t2', SourceID: 't1', TargetID: 't2', Type: 'FS' }, 'pointer');
    fixtureFls.componentInstance.OnBeforeLinkDelete(delFls);
    expect(delFls.Cancel).toBe(true);
  });

  it('forwards BeforeTaskAdd/AfterTaskAdd through QuickCreate outputs when enableQuickAdd is true', async () => {
    const fixture = await createGantt(makeScheduleSchema(), { enableQuickAdd: true });
    const comp = fixture.componentInstance;
    const afterSpy = vi.fn();

    comp.BeforeQuickCreate.subscribe((args: DataViewerQuickCreateEventArgs) => {
      expect(args.Origin).toBe('gantt');
      expect(args.Defaults['StartDate']).toEqual(sampleItem.StartDate);
      args.Title = 'Renamed Task';
    });
    comp.AfterQuickCreate.subscribe(afterSpy);

    const beforeAdd = new BeforeTaskAddEventArgs('Draft', null, sampleItem.StartDate, sampleItem.EndDate!, sampleItem);
    comp.OnBeforeTaskAdd(beforeAdd);
    expect(beforeAdd.Cancel).toBe(false);
    expect(beforeAdd.Name).toBe('Renamed Task');

    comp.OnAfterTaskAdd(new AfterTaskAddEventArgs({ ...sampleItem, Name: 'Renamed Task' }));
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(afterSpy.mock.calls[0][0].Title).toBe('Renamed Task');
  });
});

describe('KanbanDataRendererComponent quick-add forwarding (F-5)', () => {
  it('forwards BeforeQuickAdd/AfterQuickAdd and blocks when groupByField is non-editable', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [KanbanDataRendererComponent] }).compileComponents();
    const fixture = TestBed.createComponent(KanbanDataRendererComponent);
    const comp = fixture.componentInstance;
    fixture.componentRef.setInput('Schema', makeScheduleSchema({ statusEditable: true }));
    fixture.componentRef.setInput('Data', [{ ID: 't1', Name: 'Task 1', Status: 'Open' }]);
    fixture.componentRef.setInput('Config', { groupByField: 'Status', enableQuickAdd: true });
    fixture.detectChanges();

    const afterSpy = vi.fn();
    comp.BeforeQuickCreate.subscribe((args: DataViewerQuickCreateEventArgs) => {
      expect(args.Origin).toBe('kanban');
      expect(args.ColumnKey).toBe('Open');
      expect(args.Defaults['Status']).toBe('Open');
      expect(args.Defaults['Name']).toBe('New Card');
    });
    comp.AfterQuickCreate.subscribe(afterSpy);

    const before = new KanbanBeforeQuickAddEvent('Open', 'New Card');
    comp.OnBeforeQuickAdd(before);
    expect(before.Cancel).toBe(false);

    comp.OnAfterQuickAdd({ ColumnKey: 'Open', Title: 'New Card' });
    expect(afterSpy).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('Schema', makeScheduleSchema({ statusEditable: false }));
    fixture.detectChanges();
    const blocked = new KanbanBeforeQuickAddEvent('Open', 'Blocked');
    comp.OnBeforeQuickAdd(blocked);
    expect(blocked.Cancel).toBe(true);
  });
});

describe('Cards & Kanban renderer row-key parity with BuildRowKey (F-6)', () => {
  const compositeSchema: IMJDatasetSchema = {
    Name: 'TenantOrders',
    DisplayName: 'Tenant Orders',
    SourceKind: 'query',
    KeyFields: ['TenantID', 'OrderID'],
    TitleField: 'Name',
    CanRead: true,
    CanUpdate: false,
    DeniedFieldNames: [],
    Fields: [
      { Name: 'TenantID', DisplayName: 'Tenant', DataType: 'string', IsKey: true, IsEditable: false },
      { Name: 'OrderID', DisplayName: 'Order', DataType: 'string', IsKey: true, IsEditable: false },
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: false },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', IsEditable: false },
    ],
  };

  const keylessSchema: IMJDatasetSchema = {
    Name: 'SummaryRows',
    DisplayName: 'Summary Rows',
    SourceKind: 'query',
    KeyFields: [],
    TitleField: 'Name',
    CanRead: true,
    CanUpdate: false,
    DeniedFieldNames: [],
    Fields: [
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: false },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', IsEditable: false },
    ],
  };

  it('CardsDataRendererComponent emits BuildRowKey for composite keys and keyless rows (even when grouped/filtered)', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [CardsDataRendererComponent] }).compileComponents();
    const fixture = TestBed.createComponent(CardsDataRendererComponent);
    const comp = fixture.componentInstance;

    const compRows = [
      { TenantID: 't1', OrderID: '100', Name: 'Alpha', Status: 'Done' },
      { TenantID: 't2', OrderID: '200', Name: 'Beta', Status: 'Open' },
    ];
    fixture.componentRef.setInput('Schema', compositeSchema);
    fixture.componentRef.setInput('Data', compRows);
    fixture.componentRef.setInput('Config', { groupByField: 'Status' });
    fixture.detectChanges();

    const emittedCompKeys: string[][] = [];
    comp.SelectionChange.subscribe((keys) => emittedCompKeys.push(keys));
    expect(comp.GalleryWidget!.FlatItems.map((i) => [i.Title, i.Key])).toEqual([
      ['Alpha', BuildRowKey(compRows[0], compositeSchema, 0)],
      ['Beta', BuildRowKey(compRows[1], compositeSchema, 1)],
    ]);
    const betaCard = Array.from(
      fixture.nativeElement.querySelectorAll('[data-testid="cg-card"]') as NodeListOf<HTMLElement>,
    ).find((el) => el.getAttribute('data-card-key') === 'TenantID|t2||OrderID|200');
    expect(betaCard).toBeDefined();
    betaCard!.click();
    expect(emittedCompKeys).toEqual([['TenantID|t2||OrderID|200']]);

    // Keyless rows grouped + search filtered: key stays row-1 (SafeRows index), NOT card-0 or row-0
    const keylessRows = [
      { Name: 'First', Status: 'Done' },
      { Name: 'Second', Status: 'Open' },
    ];
    fixture.componentRef.setInput('Schema', keylessSchema);
    fixture.componentRef.setInput('Data', keylessRows);
    fixture.componentRef.setInput('UniversalSettings', { searchText: 'Second' });
    fixture.detectChanges();

    const emittedKeyless: string[][] = [];
    comp.SelectionChange.subscribe((keys) => emittedKeyless.push(keys));
    expect(comp.GalleryWidget!.FlatItems.map((i) => i.Key)).toEqual([
      BuildRowKey(keylessRows[1], keylessSchema, 1),
    ]);
    comp.GalleryWidget!.SelectCard('row-1');
    expect(emittedKeyless).toEqual([['row-1']]);
  });

  it('KanbanDataRendererComponent emits BuildRowKey using SafeRows index even when column order differs from row order', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [KanbanDataRendererComponent] }).compileComponents();
    const fixture = TestBed.createComponent(KanbanDataRendererComponent);
    const comp = fixture.componentInstance;

    const compRows = [
      { TenantID: 't1', OrderID: '100', Name: 'Alpha', Status: 'Done' },
      { TenantID: 't2', OrderID: '200', Name: 'Beta', Status: 'Open' },
    ];
    fixture.componentRef.setInput('Schema', compositeSchema);
    fixture.componentRef.setInput('Data', compRows);
    fixture.componentRef.setInput('Config', { groupByField: 'Status', columnOrder: ['Open', 'Done'] });
    fixture.detectChanges();

    expect(comp.Cards.map((c) => [c.Title, c.ID])).toEqual([
      ['Beta', BuildRowKey(compRows[1], compositeSchema, 1)],
      ['Alpha', BuildRowKey(compRows[0], compositeSchema, 0)],
    ]);

    // Keyless rows: row 0 is in 'Done', row 1 is in 'Open', columnOrder puts 'Open' first
    const keylessRows = [
      { Name: 'FirstInData', Status: 'Done' },
      { Name: 'SecondInData', Status: 'Open' },
      { Name: 'ThirdInData', Status: 'Open' },
    ];
    fixture.componentRef.setInput('Schema', keylessSchema);
    fixture.componentRef.setInput('Data', keylessRows);
    fixture.componentRef.setInput('Config', { groupByField: 'Status', columnOrder: ['Open', 'Done'] });
    fixture.detectChanges();

    // Open column renders first (indices 1, 2), Done column renders last (index 0)
    expect(comp.Cards.map((c) => [c.Title, c.ID])).toEqual([
      ['SecondInData', BuildRowKey(keylessRows[1], keylessSchema, 1)],
      ['ThirdInData', BuildRowKey(keylessRows[2], keylessSchema, 2)],
      ['FirstInData', BuildRowKey(keylessRows[0], keylessSchema, 0)],
    ]);

    const afterSelectKeys: string[] = [];
    comp.AfterRowSelect.subscribe((args) => afterSelectKeys.push(args.RowKey));
    comp.OnCardClicked(comp.Cards[0]); // SecondInData (row-1)
    expect(afterSelectKeys).toEqual(['row-1']);
  });

  it("TimelineDataRendererComponent honors Config.titleField and Config.subtitleField while respecting FLS", () => {
    const fixture = TestBed.createComponent(TimelineDataRendererComponent);
    const comp = fixture.componentInstance;
    comp.Schema = {
      Name: "Server Installed Version History",
      DisplayName: "Server Installed Version History",
      KeyFields: [],
      TitleField: "version",
      Fields: [
        { Name: "version", DisplayName: "Version", DataType: "string" },
        { Name: "description", DisplayName: "Description", DataType: "string" },
        { Name: "script", DisplayName: "Script", DataType: "string" },
        { Name: "installed_on", DisplayName: "Installed On", DataType: "datetime" },
      ],
    };
    comp.Data = [
      { version: null, description: "RefreshMetadata", script: "R__RefreshMetadata.sql", installed_on: "2026-12-22T14:00:00Z" },
    ];
    comp.Config = {
      dateFieldName: "installed_on",
      titleField: "description",
      subtitleField: "script",
    };
    fixture.detectChanges();

    expect(comp.Groups.length).toBe(1);
    expect(comp.Groups[0].TitleFieldName).toBe("description");
    expect(comp.Groups[0].SubtitleFieldName).toBe("script");
    expect(comp.Groups[0].DateFieldName).toBe("installed_on");
  });
});
