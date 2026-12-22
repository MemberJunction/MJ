import { By } from '@angular/platform-browser';
import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityResult, EntityInfo, UserInfo } from '@memberjunction/core';
import { AfterZoomChangeEventArgs, ComputeGanttDisplayDurationDays, MjGanttChartComponent } from '@memberjunction/ng-gantt';
import { capture, createFakeProvider, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { ViewingRecord } from '@memberjunction/viewing-core';
import { EntityViewerModule } from '../../../module';
import { TimelineViewRendererComponent } from './timeline-view-renderer.component';

class FakeTimelineEntity extends BaseEntity {
  public readonly LoadFromDataSpy = vi.fn().mockImplementation(async (data: ViewingRecord) => {
    this.Hydrate(data);
    return true;
  });
  public readonly SaveSpy: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  private readonly latestError: string;

  constructor(entity: EntityInfo, saveResult = true, latestError = '') {
    super(entity);
    this.SaveSpy = vi.fn<() => Promise<boolean>>().mockResolvedValue(saveResult);
    this.latestError = latestError;
  }

  public override async LoadFromData(data: ViewingRecord): Promise<boolean> {
    return this.LoadFromDataSpy(data);
  }

  public override CheckPermissions(): boolean {
    return true;
  }

  public override async Save(): Promise<boolean> {
    return this.SaveSpy();
  }

  public override get LatestResult(): BaseEntityResult {
    return new BaseEntityResult(false, this.latestError, 'update');
  }
}

function makeTimelineUser(): UserInfo {
  return new UserInfo(undefined, { ID: 'u-tml-1', Name: 'Timeline User', Email: 'tml@example.com' });
}

function makeTimelineEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TML-01',
    Name: 'Milestones',
    DisplayName: 'Milestones',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'DueDate', DisplayName: 'Due Date', Type: 'datetime', AllowsNull: true, Sequence: 2 },
    ],
  });
}

function makeGanttEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TML-02',
    Name: 'Projects',
    DisplayName: 'Projects',
    Fields: [
      { ID: 'G1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'G2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'G3', Name: 'StartDate', DisplayName: 'Start Date', Type: 'date', AllowsNull: true, Sequence: 2 },
      { ID: 'G4', Name: 'EndDate', DisplayName: 'End Date', Type: 'date', AllowsNull: true, Sequence: 3 },
      { ID: 'G5', Name: 'Team', DisplayName: 'Team', Type: 'nvarchar', AllowsNull: true, Sequence: 4 },
      { ID: 'G6', Name: 'PercentComplete', DisplayName: 'Progress', Type: 'int', AllowsNull: true, Sequence: 5 },
    ],
  });
}

describe('TimelineViewRendererComponent (DOM)', () => {
  it('renders timeline chrome and groups records by date field in Feed mode', () => {
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeTimelineEntity();
        c.records = [{ ID: 'T1', Title: 'Launch', DueDate: '2026-06-01T00:00:00Z' }];
      },
    });
    expect(query(fixture, '.timeline-view-chrome')).not.toBeNull();
    expect(query(fixture, '.date-field-label')?.textContent?.trim()).toBe('Due Date');
  });

  it('switches to Gantt mode, renders <mj-gantt-chart> with grouped swimlane items, zoom, ReadOnly, and syncs AfterZoomChange', () => {
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeGanttEntity();
        c.records = [
          { ID: 'P1', Title: 'Design', StartDate: '2026-06-01', EndDate: '2026-06-12', Team: 'UX', PercentComplete: 80 },
          { ID: 'P2', Title: 'Build', StartDate: '2026-06-10', EndDate: '2026-06-28', Team: 'Eng', PercentComplete: 45 },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartDate',
          endDateFieldName: 'EndDate',
          swimlaneField: 'Team',
          progressField: 'PercentComplete',
          zoomLevel: 'week',
        };
      },
    });

    expect(query(fixture, '[data-testid="timeline-gantt-canvas"]')).not.toBeNull();
    const chartDebugEl = fixture.debugElement.query(By.directive(MjGanttChartComponent));
    expect(chartDebugEl).not.toBeNull();

    const chart = chartDebugEl.componentInstance as MjGanttChartComponent;
    // 2 swimlane parent rows ('__lane__Eng', '__lane__UX') + 2 task rows = 4 chart items
    expect(chart.Items).toHaveLength(4);
    expect(chart.Items.filter((i) => i.Type === 'project' && i.ReadOnly === true)).toHaveLength(2);
    expect(chart.Items.filter((i) => i.Type === 'task' && typeof i.Progress === 'number')).toHaveLength(2);
    expect(chart.ZoomLevel).toBe('week');
    expect(chart.ReadOnly).toBe(true);
    expect(chart.ShowProgress).toBe(true);

    const selected = capture(fixture.componentInstance.recordSelected);
    const opened = capture(fixture.componentInstance.recordOpened);
    const laneItem = chart.Items.find((i) => i.Type === 'project')!;
    const taskItem = chart.Items.find((i) => i.Name === 'Design')!;

    // Clicking/double-clicking a swimlane group parent does NOT select/open a record
    chart.ItemClicked.emit({ Item: laneItem });
    chart.ItemDoubleClicked.emit({ Item: laneItem });
    expect(selected).toHaveLength(0);
    expect(opened).toHaveLength(0);

    // Clicking/double-clicking a task bar selects/opens the underlying record
    chart.ItemClicked.emit({ Item: taskItem });
    chart.ItemDoubleClicked.emit({ Item: taskItem });
    expect(selected).toHaveLength(1);
    expect((selected[0] as ViewingRecord)['ID']).toBe('P1');
    expect(opened).toHaveLength(1);
    expect((opened[0] as ViewingRecord)['ID']).toBe('P1');

    const emitted = capture(fixture.componentInstance.configChanged);
    fixture.componentInstance.SetZoomLevel('quarter');
    expect(emitted).toHaveLength(1);
    expect(emitted[0].zoomLevel).toBe('quarter');
    expect(chart.ZoomLevel).toBe('quarter');

    // Syncing (AfterZoomChange) from <mj-gantt-chart> updates toolbar zoom + emits configChanged
    chart.AfterZoomChange.emit(new AfterZoomChangeEventArgs('month', 75, 'quarter'));
    expect(fixture.componentInstance.ZoomLevel).toBe('month');
    expect(emitted).toHaveLength(2);
    expect(emitted[1].zoomLevel).toBe('month');
  });

  it('wires <mj-gantt-chart> (ItemChanged) through atomic save and snaps GanttChartItems back on save rejection', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-06',
      Name: 'Deployments',
      DisplayName: 'Deployments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'D1', Name: 'ID', Type: 'nvarchar', Length: 20, AllowsNull: false, IsPrimaryKey: true },
        { ID: 'D2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'D3', Name: 'StartDate', DisplayName: 'Start', Type: 'date', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'D4', Name: 'EndDate', DisplayName: 'End', Type: 'date', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml-chart', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const rejecting = new FakeTimelineEntity(entity, true);
      rejecting.SaveSpy.mockRejectedValue(new Error('Backend rejected drag'));
      return rejecting as unknown as T;
    };

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [{ ID: 'ORD-1', Title: 'Release', StartDate: '2026-06-01', EndDate: '2026-06-05' }];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'EndDate', zoomLevel: 'week' };
      },
    });

    const chart = fixture.debugElement.query(By.directive(MjGanttChartComponent)).componentInstance as MjGanttChartComponent;
    expect(chart.ReadOnly).toBe(false);
    const itemsBefore = fixture.componentInstance.GanttChartItems;
    const item = itemsBefore.find((i) => i.Type === 'task')!;
    expect(item).toBeDefined();

    const ok = await fixture.componentInstance.OnGanttItemChanged({
      Item: item,
      NewStartDate: new Date(2026, 5, 4),
      NewEndDate: new Date(2026, 5, 8),
      NewDuration: 4,
    });

    expect(ok).toBe(false);
    expect(fixture.componentInstance.GanttNotice).toContain('Backend rejected drag');
    expect(fixture.componentInstance.records[0]['StartDate']).toBe('2026-06-01');
    expect(fixture.componentInstance.records[0]['EndDate']).toBe('2026-06-05');
    // Fresh array reference guarantees <mj-gantt-chart> ngOnChanges snaps the dragged bar back
    expect(fixture.componentInstance.GanttChartItems).not.toBe(itemsBefore);
    const snappedTask = fixture.componentInstance.GanttChartItems.find((i) => i.Type === 'task')!;
    expect(snappedTask.StartDate.getDate()).toBe(1);
    expect(chart.Items.find((i) => i.Type === 'task')!.StartDate.getDate()).toBe(1);
  });

  it('P0 #3 & #4: preserves time-of-day on datetime Gantt drags, saves atomically from unmutated snapshot, and never synthesizes milestone EndDate', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-03',
      Name: 'Deployments',
      DisplayName: 'Deployments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'D1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'D2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'D3', Name: 'StartAt', DisplayName: 'Start', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'D4', Name: 'EndAt', DisplayName: 'End', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    const savedEntities: FakeTimelineEntity[] = [];
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = vi.fn().mockImplementation(async <T extends BaseEntity>(): Promise<T> => {
      const fake = new FakeTimelineEntity(entity, true);
      savedEntities.push(fake);
      return fake as unknown as T;
    });

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          { ID: 'R1', Title: 'Window', StartAt: '2026-03-02T09:30:00.000Z', EndAt: '2026-03-02T10:15:00.000Z' },
          { ID: 'R2', Title: 'Milestone', StartAt: '2026-03-05T14:00:00.000Z', EndAt: null },
        ];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartAt', endDateFieldName: 'EndAt', zoomLevel: 'week' };
      },
    });

    const allBars = fixture.componentInstance.GanttProjection.Swimlanes.flatMap((l) => l.Bars);
    const windowBar = allBars.find((b) => b.Title === 'Window')!;
    const milestoneBar = allBars.find((b) => b.Title === 'Milestone')!;
    expect(milestoneBar.HasExplicitEndDate).toBe(false);

    // 1. Move duration bar +1 day: single atomic Save(), preserves 09:30-10:15, hydrates original snapshot
    const movedDuration = await fixture.componentInstance.RescheduleGanttBar(windowBar, 1, 'move');
    expect(movedDuration).toBe(true);
    expect(savedEntities).toHaveLength(1);
    expect(savedEntities[0].SaveSpy).toHaveBeenCalledTimes(1);
    expect(savedEntities[0].LoadFromDataSpy.mock.calls[0][0]).toMatchObject({
      ID: 'R1',
      StartAt: '2026-03-02T09:30:00.000Z',
      EndAt: '2026-03-02T10:15:00.000Z',
    });
    expect(savedEntities[0].Fields.find((f) => f.Name === 'StartAt')?.Value).toBe('2026-03-03T09:30:00.000Z');
    expect(savedEntities[0].Fields.find((f) => f.Name === 'EndAt')?.Value).toBe('2026-03-03T10:15:00.000Z');

    // 2. Move milestone bar +2 days: ONLY StartAt patched, EndAt remains null (NEVER synthesized!)
    const movedMilestone = await fixture.componentInstance.RescheduleGanttBar(milestoneBar, 2, 'move');
    expect(movedMilestone).toBe(true);
    expect(savedEntities).toHaveLength(2);
    expect(savedEntities[1].Fields.find((f) => f.Name === 'StartAt')?.Value).toBe('2026-03-07T14:00:00.000Z');
    expect(savedEntities[1].Fields.find((f) => f.Name === 'EndAt')?.Value).toBeNull();
  });

  it('P0 #4: preflights EndAt FLS eligibility on Gantt move and rolls back only affected record on save failure', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-04',
      Name: 'Deployments',
      DisplayName: 'Deployments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'D1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'D2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'D3', Name: 'StartAt', DisplayName: 'Start', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'D4', Name: 'EndAt', DisplayName: 'End', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml2', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedUpdateFields').mockReturnValue(new Set(['endat']));

    const getEntitySpy = vi.fn();
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = getEntitySpy;

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [{ ID: 'R1', Title: 'Locked End', StartAt: '2026-03-02T09:30:00.000Z', EndAt: '2026-03-02T10:15:00.000Z' }];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartAt', endDateFieldName: 'EndAt', zoomLevel: 'week' };
      },
    });

    const bar = fixture.componentInstance.GanttProjection.Swimlanes[0].Bars[0];
    const ok = await fixture.componentInstance.RescheduleGanttBar(bar, 1, 'move');
    expect(ok).toBe(false);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(fixture.componentInstance.records[0]['StartAt']).toBe('2026-03-02T09:30:00.000Z');
    expect(fixture.componentInstance.GanttNotice).toContain('EndAt');
  });

  it('P1-D: rolls back optimistic Gantt drag on rejected save, preserves newer move on same bar, and isolates PK "A" vs "a"', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-05',
      Name: 'Deployments',
      DisplayName: 'Deployments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'D1', Name: 'ID', Type: 'nvarchar', Length: 20, AllowsNull: false, IsPrimaryKey: true },
        { ID: 'D2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'D3', Name: 'StartAt', DisplayName: 'Start', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'D4', Name: 'EndAt', DisplayName: 'End', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml3', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const rejecting = new FakeTimelineEntity(entity, true);
      rejecting.SaveSpy.mockRejectedValue(new Error('Gantt save rejected'));
      return rejecting as unknown as T;
    };

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          { ID: 'A', Title: 'Upper A', StartAt: origStart, EndAt: origEnd },
          { ID: 'a', Title: 'Lower a', StartAt: origStart, EndAt: origEnd },
        ];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartAt', endDateFieldName: 'EndAt', zoomLevel: 'week' };
      },
    });

    // (a) Rejected promise triggers rollback + notice
    const barA = fixture.componentInstance.GanttProjection.Swimlanes.flatMap((l) => l.Bars).find((b) => b.Title === 'Upper A')!;
    const rejectedOk = await fixture.componentInstance.RescheduleGanttBar(barA, 2, 'move');
    expect(rejectedOk).toBe(false);
    expect(fixture.componentInstance.records.find((r) => r['ID'] === 'A')?.['StartAt']).toBe(origStart);
    expect(fixture.componentInstance.GanttNotice).toContain('Gantt save rejected');

    // (b) & (c) Older failed move on 'A' does not revert newer successful move on 'A', and 'a' stays untouched
    let resolveFirstSave!: (ok: boolean) => void;
    let callIdx = 0;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIdx++;
      const fake = new FakeTimelineEntity(entity, true, 'Old Gantt save failed');
      if (callIdx === 1) {
        fake.SaveSpy.mockImplementation(
          () => new Promise<boolean>((resolve) => { resolveFirstSave = resolve; }),
        );
      }
      return fake as unknown as T;
    };

    const firstBarA = fixture.componentInstance.GanttProjection.Swimlanes.flatMap((l) => l.Bars).find((b) => b.Title === 'Upper A')!;
    const firstMovePromise = fixture.componentInstance.RescheduleGanttBar(firstBarA, 1, 'move');

    const movedBarA = fixture.componentInstance.GanttProjection.Swimlanes.flatMap((l) => l.Bars).find((b) => b.Title === 'Upper A')!;
    const secondOk = await fixture.componentInstance.RescheduleGanttBar(movedBarA, 3, 'move');
    expect(secondOk).toBe(true);

    resolveFirstSave(false);
    await firstMovePromise;

    const updatedStartA = fixture.componentInstance.records.find((r) => r['ID'] === 'A')?.['StartAt'];
    const isoStartA = updatedStartA instanceof Date ? updatedStartA.toISOString() : String(updatedStartA);
    expect(isoStartA).toBe('2026-03-06T09:30:00.000Z');
    expect(fixture.componentInstance.records.find((r) => r['ID'] === 'a')?.['StartAt']).toBe(origStart);
  });

  it('P1-1: two overlapping rejected Gantt moves roll back to the last confirmed date (March 2)', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-06',
      Name: 'Deployments',
      DisplayName: 'Deployments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'D1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'D2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'D3', Name: 'StartAt', DisplayName: 'Start', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'D4', Name: 'EndAt', DisplayName: 'End', Type: 'datetimeoffset', AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml4', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    let resolveMove1!: (ok: boolean) => void;
    let resolveMove2!: (ok: boolean) => void;
    const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
    const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
    let callIdx = 0;
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIdx++;
      const idx = callIdx;
      const fake = new FakeTimelineEntity(entity, true, `Move ${idx} rejected`);
      fake.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
      return fake as unknown as T;
    };

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [{ ID: 'R1', Title: 'Window', StartAt: origStart, EndAt: origEnd }];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartAt', endDateFieldName: 'EndAt', zoomLevel: 'week' };
      },
    });

    // Move 1: March 2 -> March 3 (in flight)
    const bar1 = fixture.componentInstance.GanttProjection.Swimlanes[0].Bars[0];
    const move1 = fixture.componentInstance.RescheduleGanttBar(bar1, 1, 'move');

    // Move 2 (overlapping): March 3 -> March 6 (in flight)
    const bar2 = fixture.componentInstance.GanttProjection.Swimlanes[0].Bars[0];
    const move2 = fixture.componentInstance.RescheduleGanttBar(bar2, 3, 'move');

    // Reject Move 2 FIRST, then reject Move 1 -> final displayed date MUST be March 2
    resolveMove2(false);
    await move2;
    resolveMove1(false);
    await move1;
    fixture.detectChanges();

    expect(fixture.componentInstance.records[0]['StartAt']).toBe(origStart);
    expect(fixture.componentInstance.records[0]['EndAt']).toBe(origEnd);
    const finalBar = fixture.componentInstance.GanttProjection.Swimlanes[0].Bars[0];
    expect(finalBar.StartDate.getDate()).toBe(2);
  });

  it('P1-6a: preserves explicit empty Milestone/All Items choices across Gantt config round-trips', () => {
    const entity = new EntityInfo({
      ID: 'E-TML-07',
      Name: 'Projects',
      DisplayName: 'Projects',
      Fields: [
        { ID: 'P1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'P2', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, Sequence: 1 },
        { ID: 'P3', Name: 'StartDate', Type: 'date', AllowsNull: false, DefaultInView: true, Sequence: 2 },
        { ID: 'P4', Name: 'DueDate', Type: 'date', AllowsNull: true, DefaultInView: true, Sequence: 3 },
        { ID: 'P5', Name: 'Department', Type: 'nvarchar', AllowsNull: true, DefaultInView: true, Sequence: 4 },
      ],
    });
    const records = [
      { ID: 'p1', Name: 'Launch', StartDate: '2026-06-01', DueDate: '2026-06-10', Department: 'Product' },
    ];

    // Explicit empty string for endDateFieldName ('') and swimlaneField ('') must NOT be overwritten by smart defaults
    const ganttFixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: '', swimlaneField: '' };
      },
    });
    const ganttComp = ganttFixture.componentInstance;
    expect(ganttComp.SelectedEndDateField).toBe('');
    expect(ganttComp.SelectedSwimlaneField).toBe('');
    expect(ganttComp.GanttProjection.Swimlanes[0]?.Bars[0]?.IsMilestone).toBe(true);

    // Re-applying config round-trip keeps both empty
    ganttComp.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: '', swimlaneField: '' };
    ganttFixture.detectChanges();
    expect(ganttComp.SelectedEndDateField).toBe('');
    expect(ganttComp.SelectedSwimlaneField).toBe('');
  });

  it('P1-6b: rebinds initialized Feed renderer dateFieldName immediately when config changes', () => {
    const entity = new EntityInfo({
      ID: 'E-TML-07B',
      Name: 'Projects',
      DisplayName: 'Projects',
      Fields: [
        { ID: 'P1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'P2', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, Sequence: 1 },
        { ID: 'P3', Name: 'StartDate', Type: 'date', AllowsNull: false, DefaultInView: true, Sequence: 2 },
        { ID: 'P4', Name: 'DueDate', Type: 'date', AllowsNull: true, DefaultInView: true, Sequence: 3 },
      ],
    });
    const records = [
      { ID: 'p1', Name: 'Launch', StartDate: '2026-06-01', DueDate: '2026-06-10' },
    ];

    const feedFixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = { layoutMode: 'feed', dateFieldName: 'StartDate' };
      },
    });
    const feedComp = feedFixture.componentInstance;
    expect(feedComp.SelectedTimelineDateField).toBe('StartDate');
    expect(feedComp.TimelineGroups[0]?.DateFieldName).toBe('StartDate');

    feedComp.config = { layoutMode: 'feed', dateFieldName: 'DueDate' };
    feedFixture.detectChanges();
    expect(feedComp.SelectedTimelineDateField).toBe('DueDate');
    expect(feedComp.TimelineGroups[0]?.DateFieldName).toBe('DueDate');
  });

  it('P1-8, P1-9, P1-10: aligns right-edge resize with DHTMLX exclusive end date, passes ProgressScale="percent", and suppresses FLS-denied Title field', async () => {
    const entity = new EntityInfo({
      ID: 'E-TML-08',
      Name: 'Releases',
      DisplayName: 'Releases',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'R1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'R2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'R3', Name: 'PublicCode', Type: 'nvarchar', Length: 50, AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'R4', Name: 'StartAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
        { ID: 'R5', Name: 'EndAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 4 },
        { ID: 'R6', Name: 'Progress', Type: 'decimal', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 5 },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-tml8', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    // P1-10: Deny read on Title field
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['title']));

    const savedEntities: FakeTimelineEntity[] = [];
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const fake = new FakeTimelineEntity(entity, true);
      savedEntities.push(fake);
      return fake as unknown as T;
    };

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          {
            ID: 'rel-1',
            Title: 'TOP SECRET LAUNCH',
            PublicCode: 'REL-2026',
            StartAt: '2026-06-01T09:30:00.000Z',
            EndAt: '2026-06-01T10:15:00.000Z',
            Progress: 0.01,
          },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartAt',
          endDateFieldName: 'EndAt',
          progressField: 'Progress',
          swimlaneField: '',
          zoomLevel: 'week',
        };
      },
    });
    const comp = fixture.componentInstance;

    // P1-10: Denied Title must NEVER leak into Gantt item names or Feed group TitleFieldName
    expect(comp.GanttChartItems).toHaveLength(1);
    expect(comp.GanttChartItems[0].Name).not.toContain('TOP SECRET LAUNCH');
    expect(comp.GanttChartItems[0].Name).toBe('REL-2026');
    expect(comp.TimelineGroups[0]?.TitleFieldName).toBe('PublicCode');

    // P1-9: 0.01 (1%) emits Progress: 1 with ProgressScale: 'percent'
    expect(comp.GanttChartItems[0].Progress).toBe(1);
    expect(comp.GanttChartItems[0].ProgressScale).toBe('percent');

    // P1-8: Resizing Jun 1 09:30-10:15 right edge from 1 day -> 2 days (DHTMLX exclusive end Jun 3 00:00)
    // computes DeltaDays: 1 -> persists Jun 2 10:15 -> on rebuild spans 2 inclusive days!
    const ok = await comp.OnGanttItemChanged({
      Item: comp.GanttChartItems[0],
      NewStartDate: new Date(2026, 5, 1, 0, 0, 0),
      NewEndDate: new Date(2026, 5, 3, 0, 0, 0),
      NewDuration: 2,
    });
    expect(ok).toBe(true);
    expect(savedEntities).toHaveLength(1);
    expect(savedEntities[0].Fields.find((f) => f.Name === 'EndAt')?.Value).toBe('2026-06-02T10:15:00.000Z');

    const rebuiltBar = comp.GanttProjection.Swimlanes[0].Bars[0];
    const rebuiltEnd = rebuiltBar.PersistedEndDate ?? rebuiltBar.EndDate;
    const inclusiveDays =
      Math.round(
        (Date.UTC(rebuiltEnd.getFullYear(), rebuiltEnd.getMonth(), rebuiltEnd.getDate()) -
          Date.UTC(rebuiltBar.StartDate.getFullYear(), rebuiltBar.StartDate.getMonth(), rebuiltBar.StartDate.getDate())) /
          86_400_000,
      ) + 1;
    expect(inclusiveDays).toBe(2);
    expect(ComputeGanttDisplayDurationDays(rebuiltBar.StartDate, rebuiltEnd)).toBe(2);
  });

  it('P1-3 (Mixed Out-of-Order Gantt Drag): Move 2 rejects first then Move 1 succeeds -> reconciles displayed bar to Move 1 confirmed dates', async () => {
    const entity = new EntityInfo({
      ID: 'ent-timeline-r4-p13',
      Name: 'Tasks',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'f2', Name: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, AllowUpdateAPI: true },
        { ID: 'f3', Name: 'StartDate', Type: 'date', SQLFullType: 'date', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
        { ID: 'f4', Name: 'DueDate', Type: 'date', SQLFullType: 'date', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-r4-13', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set<string>());

    let resolveMove1!: (ok: boolean) => void;
    let resolveMove2!: (ok: boolean) => void;
    const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
    const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
    let callIndex = 0;

    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIndex++;
      const idx = callIndex;
      const fake = new FakeTimelineEntity(entity, true, idx === 2 ? 'Move 2 rejected' : '');
      fake.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
      return fake as unknown as T;
    };

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          { ID: 'g-1', Title: 'Build UI', StartDate: '2026-06-01', DueDate: '2026-06-03' },
        ];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'DueDate', swimlaneField: '' };
      },
    });
    const comp = fixture.componentInstance;

    const bar1 = comp.GanttProjection.Swimlanes[0].Bars[0];
    // Move 1: +1 day (Jun 1-3 -> Jun 2-4, gen 1)
    const move1 = comp.RescheduleGanttBar(bar1, 1, 'move');

    const bar2 = comp.GanttProjection.Swimlanes[0].Bars[0];
    expect(comp.records[0]['StartDate']).toBe('2026-06-02');
    // Move 2: +2 days (Jun 2-4 -> Jun 4-6, gen 2)
    const move2 = comp.RescheduleGanttBar(bar2, 2, 'move');

    // Reject Move 2 FIRST, then resolve Move 1 as SUCCESS -> final displayed record MUST be Jun 2-4!
    resolveMove2(false);
    await move2;
    resolveMove1(true);
    await move1;
    fixture.detectChanges();

    const toIsoDay = (v: unknown): string =>
      v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10);
    expect(toIsoDay(comp.records[0]['StartDate'])).toBe('2026-06-02');
    expect(toIsoDay(comp.records[0]['DueDate'])).toBe('2026-06-04');
  });

  it('P1-10 (Shared Exclusive-Midnight Duration Helper): date-only June 1-3 supports extend +1d, move +1d, and shorten -1d without off-by-one drift', async () => {
    const entity = new EntityInfo({
      ID: 'ent-timeline-r4-p10',
      Name: 'Tasks',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'f2', Name: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, AllowUpdateAPI: true },
        { ID: 'f3', Name: 'StartDate', Type: 'date', SQLFullType: 'date', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
        { ID: 'f4', Name: 'DueDate', Type: 'date', SQLFullType: 'date', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-r4-10', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set<string>());

    const savedEntities: FakeTimelineEntity[] = [];
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const fake = new FakeTimelineEntity(entity, true);
      savedEntities.push(fake);
      return fake as unknown as T;
    };

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [{ ID: 'd-1', Title: 'Sprint', StartDate: '2026-06-01', DueDate: '2026-06-03' }];
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'DueDate', swimlaneField: '' };
      },
    });
    const comp = fixture.componentInstance;
    const toIsoDay = (v: unknown): string =>
      v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10);

    // 1. Date-only Jun 1-3 (exclusive midnight end -> duration 2): extend right edge +1d -> Jun 1-4
    const okExtend = await comp.OnGanttItemChanged({
      Item: comp.GanttChartItems[0],
      NewStartDate: new Date(2026, 5, 1, 0, 0, 0),
      NewEndDate: new Date(2026, 5, 4, 0, 0, 0),
      NewDuration: 3,
    });
    expect(okExtend).toBe(true);
    expect(toIsoDay(comp.records[0]['StartDate'])).toBe('2026-06-01');
    expect(toIsoDay(comp.records[0]['DueDate'])).toBe('2026-06-04');

    // 2. Reset to Jun 1-3: move entire task +1d (Jun 2-4) -> saves Jun 2-4 (NOT Jun 2-3!)
    comp.records = [{ ID: 'd-1', Title: 'Sprint', StartDate: '2026-06-01', DueDate: '2026-06-03' }];
    fixture.detectChanges();
    const okMove = await comp.OnGanttItemChanged({
      Item: comp.GanttChartItems[0],
      NewStartDate: new Date(2026, 5, 2, 0, 0, 0),
      NewEndDate: new Date(2026, 5, 4, 0, 0, 0),
      NewDuration: 2,
    });
    expect(okMove).toBe(true);
    expect(toIsoDay(comp.records[0]['StartDate'])).toBe('2026-06-02');
    expect(toIsoDay(comp.records[0]['DueDate'])).toBe('2026-06-04');

    // 3. Reset to Jun 1-3: shorten right edge -1d (Jun 1-2) -> delta -1 -> saves Jun 1-2!
    comp.records = [{ ID: 'd-1', Title: 'Sprint', StartDate: '2026-06-01', DueDate: '2026-06-03' }];
    fixture.detectChanges();
    const okShorten = await comp.OnGanttItemChanged({
      Item: comp.GanttChartItems[0],
      NewStartDate: new Date(2026, 5, 1, 0, 0, 0),
      NewEndDate: new Date(2026, 5, 2, 0, 0, 0),
      NewDuration: 1,
    });
    expect(okShorten).toBe(true);
    expect(toIsoDay(comp.records[0]['StartDate'])).toBe('2026-06-01');
    expect(toIsoDay(comp.records[0]['DueDate'])).toBe('2026-06-02');
    expect(savedEntities).toHaveLength(3);
  });

  it('S7A F-1: driving the real <mj-gantt-chart> via keyboard on datetime fields saves accurate move and end-resize patches', async () => {
    const entity = new EntityInfo({
      ID: 'ent-timeline-s7a-f1',
      Name: 'Windows',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'f2', Name: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, AllowUpdateAPI: true },
        { ID: 'f3', Name: 'StartAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
        { ID: 'f4', Name: 'EndAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-s7a-f1', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set<string>());

    const savedEntities: FakeTimelineEntity[] = [];
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const fake = new FakeTimelineEntity(entity, true);
      savedEntities.push(fake);
      return fake as unknown as T;
    };

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          {
            ID: 'win-1',
            Title: 'Deploy Window',
            StartAt: '2026-06-01T09:30:00.000Z',
            EndAt: '2026-06-03T10:15:00.000Z',
          },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartAt',
          endDateFieldName: 'EndAt',
          swimlaneField: '',
          zoomLevel: 'week',
        };
      },
    });
    fixture.detectChanges();

    const getRow = (): HTMLElement => query(fixture, '.mj-gantt-grid-row') as HTMLElement;
    const flushAsync = async (): Promise<void> => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      fixture.detectChanges();
    };

    const toIso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
    const fieldVal = (idx: number, name: string): string => toIso(savedEntities[idx].Fields.find((f) => f.Name === name)?.Value);

    // 1. Keyboard move +1 day (Shift+ArrowRight) on Jun 1 09:30 -> Jun 3 10:15
    getRow().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    await flushAsync();
    expect(savedEntities).toHaveLength(1);
    expect(fieldVal(0, 'StartAt')).toBe('2026-06-02T09:30:00.000Z');
    expect(fieldVal(0, 'EndAt')).toBe('2026-06-04T10:15:00.000Z');

    // 2. Keyboard end-resize +1 day (Alt+ArrowRight) on Jun 2 09:30 -> Jun 4 10:15
    getRow().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    await flushAsync();
    expect(savedEntities).toHaveLength(2);
    expect(fieldVal(1, 'StartAt')).toBe('2026-06-02T09:30:00.000Z');
    expect(fieldVal(1, 'EndAt')).toBe('2026-06-05T10:15:00.000Z');

    // 3. Keyboard end-resize +1 day again (Alt+ArrowRight) -> total +2 from moved end = Jun 6 10:15
    getRow().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    await flushAsync();
    expect(savedEntities).toHaveLength(3);
    expect(fieldVal(2, 'StartAt')).toBe('2026-06-02T09:30:00.000Z');
    expect(fieldVal(2, 'EndAt')).toBe('2026-06-06T10:15:00.000Z');
  });

  it('S7A N-1: hides quick-add controls when CanDragReschedule is true and cancels progress nudges without unsaved state', () => {
    const entity = new EntityInfo({
      ID: 'ent-timeline-s7a-n1',
      Name: 'Initiatives',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'n1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'n2', Name: 'Title', Type: 'nvarchar', AllowsNull: false, IsNameField: true, DefaultInView: true, AllowUpdateAPI: true },
        { ID: 'n3', Name: 'StartDate', Type: 'date', SQLFullType: 'date', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
        { ID: 'n4', Name: 'EndDate', Type: 'date', SQLFullType: 'date', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
        { ID: 'n5', Name: 'PercentComplete', Type: 'int', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, ReadOnly: false },
      ],
    });
    const user = makeTimelineUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-s7a-n1', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set<string>());

    const getEntitySpy = vi.fn();
    const provider = createFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = getEntitySpy;

    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Provider = provider;
        c.entity = entity;
        c.records = [
          {
            ID: 'init-1',
            Title: 'Roadmap Item',
            StartDate: '2026-06-01',
            EndDate: '2026-06-05',
            PercentComplete: 40,
          },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartDate',
          endDateFieldName: 'EndDate',
          progressField: 'PercentComplete',
          swimlaneField: '',
          zoomLevel: 'week',
        };
      },
    });
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    const chart = fixture.debugElement.query(By.directive(MjGanttChartComponent)).componentInstance as MjGanttChartComponent;
    expect(comp.CanDragReschedule).toBe(true);
    expect(chart.ReadOnly).toBe(false);
    expect(chart.EnableQuickAdd).toBe(false);

    // No quick-add or subtask-add controls rendered
    expect(query(fixture, '[data-testid="mj-gantt-quick-add-input"]')).toBeNull();
    expect(query(fixture, '[data-testid="mj-gantt-quick-add-btn"]')).toBeNull();
    expect(query(fixture, '.mj-gantt-add-subtask-btn')).toBeNull();

    // Progress nudges via ] and [ must be canceled with zero phantom state and zero saves
    const afterProgress = capture(chart.AfterProgressChange);
    const rowEl = query(fixture, '.mj-gantt-grid-row') as HTMLElement;
    rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    fixture.detectChanges();
    rowEl.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    fixture.detectChanges();

    expect(afterProgress).toHaveLength(0);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(chart.Items[0].Progress).toBe(40);
    expect(chart.VisibleRows[0].ProgressPct).toBe(40);
    expect(comp.records[0]['PercentComplete']).toBe(40);
    expect(query(fixture, '[data-testid="mj-gantt-live-region"]')?.textContent).toContain('Progress editing is not enabled');
  });

  it('S7A N-4: cancels BeforeLinkCreate so users cannot create unsaved dependency links in the renderer', () => {
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeGanttEntity();
        c.records = [
          { ID: 'P1', Title: 'Design', StartDate: '2026-06-01', EndDate: '2026-06-05' },
          { ID: 'P2', Title: 'Build', StartDate: '2026-06-08', EndDate: '2026-06-12' },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartDate',
          endDateFieldName: 'EndDate',
          swimlaneField: '',
          zoomLevel: 'week',
        };
      },
    });
    fixture.detectChanges();

    const chart = fixture.debugElement.query(By.directive(MjGanttChartComponent)).componentInstance as MjGanttChartComponent;
    const afterLinkCreate = capture(chart.AfterLinkCreate);
    const created = chart.CreateLink('P1', 'P2', 'FS', 0, 'pointer');
    expect(created).toBeNull();
    expect(chart.Links).toHaveLength(0);
    expect(afterLinkCreate).toHaveLength(0);
    expect(chart.LiveAnnouncement).toContain('Dependency link creation is not enabled');
  });
});
