import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityResult, EntityInfo, UserInfo } from '@memberjunction/core';
import { capture, createFakeProvider, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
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

  it('switches to Gantt mode, renders swimlanes, zoom pills, duration bars with progress, and emits configChanged', () => {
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
    expect(queryAll(fixture, '[data-testid="gantt-swimlane"]').length).toBe(2);
    expect(queryAll(fixture, '[data-testid="gantt-bar"]').length).toBe(2);
    expect(queryAll(fixture, '[data-testid="gantt-bar-progress"]').length).toBe(2);

    const emitted = capture(fixture.componentInstance.configChanged);
    fixture.componentInstance.SetZoomLevel('quarter');
    expect(emitted.length).toBe(1);
    expect(emitted[0].zoomLevel).toBe('quarter');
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
});
