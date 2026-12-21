/**
 * DOM coverage for <mj-calendar-view-renderer>: what it asks the host for, where records land on
 * screen, the click/open outputs, and the mode switch and settings sheet persisting config.
 * Placement rules themselves are covered in `__tests__/calendar-placement.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { BaseEntity, BaseEntityResult, EntityInfo, UserInfo } from '@memberjunction/core';
import { MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { Capture, CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { ViewDataRequest } from '../view-type.contracts';
import { CalendarViewConfig, ViewingRecord } from '@memberjunction/viewing-core';
import { EntityViewerModule } from '../../../module';
import { CalendarViewRendererComponent } from './calendar-view-renderer.component';

class FakeCalendarEntity extends BaseEntity {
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

function makeCalendarUser(): UserInfo {
  return new UserInfo(undefined, { ID: 'u-cal-1', Name: 'Calendar User', Email: 'cal@example.com' });
}

function meetings(withDates = true): EntityInfo {
  return new EntityInfo({
    ID: 'E0000011-0000-0000-0000-000000000011',
    Name: 'Meetings',
    Status: 'Active',
    BaseTable: 'Meeting',
    BaseView: 'vwMeetings',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, Sequence: 1 },
      ...(withDates
        ? [
            { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, Sequence: 2 },
            { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, Sequence: 3 },
          ]
        : []),
    ],
  });
}

const STANDUP = { ID: 'm1', Title: 'Standup', StartsAt: new Date(2026, 10, 16, 9, 0), EndsAt: new Date(2026, 10, 16, 9, 15) };
const OFFSITE = { ID: 'm2', Title: 'Offsite', StartsAt: new Date(2026, 10, 17, 9, 0), EndsAt: new Date(2026, 10, 19, 17, 0) };

function render(config: CalendarViewConfig, entity = meetings(), requests: ViewDataRequest[] = []): ComponentFixture<CalendarViewRendererComponent> {
  return RenderComponentFixture(CalendarViewRendererComponent, {
    imports: [EntityViewerModule],
    setup: (instance, ref) => {
      instance.dataRequest.subscribe((r) => requests.push(r));
      instance.Anchor = new Date(2026, 10, 18); // a Wednesday; set before the inputs lay the calendar out
      ref.setInput('entity', entity);
      ref.setInput('records', [STANDUP, OFFSITE]);
      ref.setInput('config', config);
    },
  });
}

/** Item labels per column of the day/week layout. */
function columnLabels(fixture: ComponentFixture<unknown>): string[][] {
  return QueryAll(fixture, '.calendar-column').map((col) =>
    Array.from(col.querySelectorAll('.calendar-item-label')).map((el) => el.textContent?.trim() ?? ''),
  );
}

describe('CalendarViewRendererComponent (DOM)', () => {
  it('asks the host for the full record set on init', () => {
    const requests: ViewDataRequest[] = [];
    render({ mode: 'week' }, meetings(), requests);
    expect(requests).toEqual([{ loadAll: true }]);
  });

  it('places records on a Monday-first week, spanning by their end field', () => {
    const fixture = render({ mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
    expect(columnLabels(fixture)).toEqual([['Standup'], ['Offsite'], ['Offsite'], ['Offsite'], [], [], []]);
  });

  it('keeps every record on its start day without an end field', () => {
    const fixture = render({ mode: 'week' });
    expect(columnLabels(fixture)).toEqual([['Standup'], ['Offsite'], [], [], [], [], []]);
  });

  it('emits the raw record on click (select) and double-click (open)', () => {
    const fixture = render({ mode: 'week' });
    const selected = Capture(fixture.componentInstance.recordSelected);
    const opened = Capture(fixture.componentInstance.recordOpened);
    const chip = Query(fixture, '.calendar-item') as HTMLElement;
    chip.click();
    chip.dispatchEvent(new MouseEvent('dblclick'));
    expect(selected).toEqual([STANDUP]);
    expect(opened).toEqual([STANDUP]);
  });

  it('renders a Monday-first month grid', () => {
    const fixture = render({});
    expect(QueryAll(fixture, '.calendar-weekday').map((el) => el.textContent?.trim())).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']);
    expect(QueryAll(fixture, '.calendar-cell').length % 7).toBe(0);
  });

  it('persists a mode switch as config', () => {
    const fixture = render({ mode: 'month' });
    const changes = Capture(fixture.componentInstance.configChanged);
    const weekButton = QueryAll(fixture, '.mj-view-toggle-btn').find((b) => b.textContent?.trim() === 'Week') as HTMLElement;
    weekButton.click();
    fixture.detectChanges();
    expect(changes).toEqual([{ mode: 'week' }]);
    expect(QueryAll(fixture, '.calendar-column')).toHaveLength(7);
  });

  it('picks the end field from the settings sheet and persists it', () => {
    const fixture = render({ mode: 'week' });
    const changes = Capture(fixture.componentInstance.configChanged);
    (Query(fixture, 'button[title="Calendar settings"]') as HTMLElement).click();
    fixture.detectChanges();
    const dropdowns = fixture.debugElement.queryAll(By.directive(MJDropdownComponent));
    expect(dropdowns.length).toBeGreaterThanOrEqual(2);
    const endDropdown = dropdowns[1].componentInstance as MJDropdownComponent;
    expect(endDropdown.Filterable).toBe(true);
    endDropdown.ValueChange.emit('EndsAt');
    fixture.detectChanges();
    expect(changes).toEqual([{ mode: 'week', endFieldName: 'EndsAt' }]);
    expect(columnLabels(fixture)[3]).toEqual(['Offsite']);
  });

  it('shows an empty state for an entity with no date fields', () => {
    const fixture = render({}, meetings(false));
    expect(Query(fixture, 'mj-empty-state')).not.toBeNull();
    expect(Query(fixture, '.calendar-view-chrome')).toBeNull();
  });

  it('renders continuous multi-day spanning bars in Month mode, supports Agenda mode, Mini-Month, and Quick Create', () => {
    const fixture = render({
      mode: 'month',
      startFieldName: 'StartsAt',
      endFieldName: 'EndsAt',
      showMiniMonth: true,
    });

    const spanBars = QueryAll(fixture, '[data-testid="calendar-span-bar"]');
    expect(spanBars.length).toBe(2);
    expect(Query(fixture, '[data-testid="calendar-mini-month"]')).not.toBeNull();

    // Switch to Agenda mode
    fixture.componentInstance.SetMode('agenda');
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="calendar-agenda"]')).not.toBeNull();
    expect(QueryAll(fixture, '[data-testid="calendar-agenda-group"]').length).toBeGreaterThan(0);

    // Quick create emits target date and createRecordRequested
    const created = Capture(fixture.componentInstance.QuickCreateRequested);
    fixture.componentInstance.TriggerQuickCreate(new Date(2026, 10, 20));
    expect(created.length).toBe(1);
    expect(created[0].StartFieldName).toBe('StartsAt');
  });

  it('P0 #3 & #4: drag-reschedule preserves time-of-day and saves atomically from the unmutated original snapshot', async () => {
    const entity = new EntityInfo({
      ID: 'E0000011-0000-0000-0000-000000000099',
      Name: 'Appointments',
      Status: 'Active',
      BaseTable: 'Appointment',
      BaseView: 'vwAppointments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeCalendarUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-1', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    const fakeEntity = new FakeCalendarEntity(entity, true);
    const provider = CreateFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    const getEntitySpy = vi.fn().mockImplementation(async <T extends BaseEntity>(): Promise<T> => fakeEntity as unknown as T);
    provider.GetEntityObject = getEntitySpy;

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = RenderComponentFixture(CalendarViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (instance, ref) => {
        instance.Anchor = new Date(2026, 2, 2);
        ref.setInput('Provider', provider);
        ref.setInput('entity', entity);
        ref.setInput('records', [{ ID: 'a1', Title: 'Sync', StartsAt: origStart, EndsAt: origEnd }]);
        ref.setInput('config', { mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
      },
    });

    const item = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2))[0];
    expect(item).toBeDefined();
    const ok = await fixture.componentInstance.RescheduleItemToDay(item, new Date(2026, 2, 3));
    expect(ok).toBe(true);

    // Single atomic Save() hydrated from UNMUTATED original snapshot
    expect(getEntitySpy).toHaveBeenCalledTimes(1);
    expect(fakeEntity.SaveSpy).toHaveBeenCalledTimes(1);
    expect(fakeEntity.LoadFromDataSpy.mock.calls[0][0]).toMatchObject({
      ID: 'a1',
      StartsAt: origStart,
      EndsAt: origEnd,
    });
    // Exact time-of-day preserved (09:30 and 10:15, NEVER 00:00!)
    expect(fakeEntity.Fields.find((f) => f.Name === 'StartsAt')?.Value).toBe('2026-03-03T09:30:00.000Z');
    expect(fakeEntity.Fields.find((f) => f.Name === 'EndsAt')?.Value).toBe('2026-03-03T10:15:00.000Z');
  });

  it('P0 #4: preflights EndsAt FLS eligibility before mutating or calling provider, and rolls back only affected record on save failure', async () => {
    const entity = new EntityInfo({
      ID: 'E0000011-0000-0000-0000-000000000098',
      Name: 'Appointments',
      Status: 'Active',
      BaseTable: 'Appointment',
      BaseView: 'vwAppointments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeCalendarUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-2', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });
    vi.spyOn(entity, 'GetDeniedUpdateFields').mockReturnValue(new Set(['endsat']));

    const getEntitySpy = vi.fn();
    const provider = CreateFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = getEntitySpy;

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = RenderComponentFixture(CalendarViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (instance, ref) => {
        instance.Anchor = new Date(2026, 2, 2);
        ref.setInput('Provider', provider);
        ref.setInput('entity', entity);
        ref.setInput('records', [{ ID: 'a1', Title: 'Protected', StartsAt: origStart, EndsAt: origEnd }]);
        ref.setInput('config', { mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
      },
    });

    const item = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2))[0];
    const ok = await fixture.componentInstance.RescheduleItemToDay(item, new Date(2026, 2, 4));
    expect(ok).toBe(false);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(fixture.componentInstance.records[0]['StartsAt']).toBe(origStart);
    expect(fixture.componentInstance.records[0]['EndsAt']).toBe(origEnd);
    expect(fixture.componentInstance.RescheduleNotice).toContain('EndsAt');
  });

  it('P1-D: rolls back optimistic calendar reschedule when save rejects, preserves newer move on same record, and isolates PK "A" vs "a"', async () => {
    const entity = new EntityInfo({
      ID: 'E0000011-0000-0000-0000-000000000097',
      Name: 'Appointments',
      Status: 'Active',
      BaseTable: 'Appointment',
      BaseView: 'vwAppointments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'nvarchar', Length: 20, AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeCalendarUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-3', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    const provider = CreateFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;

    // (a) Rejected save promise rolls back optimistic reschedule cleanly
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      const rejecting = new FakeCalendarEntity(entity, true);
      rejecting.SaveSpy.mockRejectedValue(new Error('Calendar save rejected'));
      return rejecting as unknown as T;
    };

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = RenderComponentFixture(CalendarViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (instance, ref) => {
        instance.Anchor = new Date(2026, 2, 2);
        ref.setInput('Provider', provider);
        ref.setInput('entity', entity);
        ref.setInput('records', [
          { ID: 'A', Title: 'Upper A', StartsAt: origStart, EndsAt: origEnd },
          { ID: 'a', Title: 'Lower a', StartsAt: origStart, EndsAt: origEnd },
        ]);
        ref.setInput('config', { mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
      },
    });

    const itemA = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2)).find((i) => i.Record['Title'] === 'Upper A')!;
    const rejectedOk = await fixture.componentInstance.RescheduleItemToDay(itemA, new Date(2026, 2, 4));
    expect(rejectedOk).toBe(false);
    expect(fixture.componentInstance.records.find((r) => r['ID'] === 'A')?.['StartsAt']).toBe(origStart);
    expect(fixture.componentInstance.RescheduleNotice).toContain('Calendar save rejected');

    // (b) & (c) Older failed move on 'A' never reverts newer successful move on 'A', and 'a' is untouched!
    let resolveFirstSave!: (ok: boolean) => void;
    let callIdx = 0;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIdx++;
      const fake = new FakeCalendarEntity(entity, true, 'Old calendar save failed');
      if (callIdx === 1) {
        fake.SaveSpy.mockImplementation(
          () => new Promise<boolean>((resolve) => { resolveFirstSave = resolve; }),
        );
      }
      return fake as unknown as T;
    };

    const firstItemA = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2)).find((i) => i.Record['Title'] === 'Upper A')!;
    const firstMovePromise = fixture.componentInstance.RescheduleItemToDay(firstItemA, new Date(2026, 2, 3));

    const movedItemA = fixture.componentInstance.ItemsFor(new Date(2026, 2, 3)).find((i) => i.Record['Title'] === 'Upper A')!;
    const secondOk = await fixture.componentInstance.RescheduleItemToDay(movedItemA, new Date(2026, 2, 5));
    expect(secondOk).toBe(true);

    resolveFirstSave(false);
    await firstMovePromise;

    const updatedStartA = fixture.componentInstance.records.find((r) => r['ID'] === 'A')?.['StartsAt'];
    const isoStartA = updatedStartA instanceof Date ? updatedStartA.toISOString() : String(updatedStartA);
    expect(isoStartA).toBe('2026-03-05T09:30:00.000Z');
    expect(fixture.componentInstance.records.find((r) => r['ID'] === 'a')?.['StartsAt']).toBe(origStart);
  });

  it('P1-1: two overlapping rejected calendar moves roll back to the last confirmed date (March 2)', async () => {
    const entity = new EntityInfo({
      ID: 'E0000011-0000-0000-0000-000000000096',
      Name: 'Appointments',
      Status: 'Active',
      BaseTable: 'Appointment',
      BaseView: 'vwAppointments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeCalendarUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-4', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    let resolveMove1!: (ok: boolean) => void;
    let resolveMove2!: (ok: boolean) => void;
    const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
    const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
    let callIdx = 0;
    const provider = CreateFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIdx++;
      const idx = callIdx;
      const fake = new FakeCalendarEntity(entity, true, `Move ${idx} rejected`);
      fake.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
      return fake as unknown as T;
    };

    const origStart = '2026-03-02T09:30:00.000Z';
    const origEnd = '2026-03-02T10:15:00.000Z';
    const fixture = RenderComponentFixture(CalendarViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (instance, ref) => {
        instance.Anchor = new Date(2026, 2, 2);
        ref.setInput('Provider', provider);
        ref.setInput('entity', entity);
        ref.setInput('records', [{ ID: 'a1', Title: 'Kickoff', StartsAt: origStart, EndsAt: origEnd }]);
        ref.setInput('config', { mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
      },
    });

    // Move 1: March 2 -> March 3 (in flight)
    const itemDay2 = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2))[0];
    const move1 = fixture.componentInstance.RescheduleItemToDay(itemDay2, new Date(2026, 2, 3));

    // Move 2 (overlapping): March 3 -> March 5 (in flight)
    const itemDay3 = fixture.componentInstance.ItemsFor(new Date(2026, 2, 3))[0];
    expect(itemDay3).toBeDefined();
    const move2 = fixture.componentInstance.RescheduleItemToDay(itemDay3, new Date(2026, 2, 5));

    // Reject Move 2 FIRST, then reject Move 1 -> final displayed date MUST be March 2
    resolveMove2(false);
    await move2;
    resolveMove1(false);
    await move1;
    fixture.detectChanges();

    expect(fixture.componentInstance.records[0]['StartsAt']).toBe(origStart);
    expect(fixture.componentInstance.records[0]['EndsAt']).toBe(origEnd);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 2)).map((i) => i.Record['ID'])).toEqual(['a1']);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 3))).toHaveLength(0);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 5))).toHaveLength(0);
  });

  it('P1-3 (Mixed Out-of-Order Drag): Move 2 rejects first then Move 1 succeeds -> reconciles displayed date to Move 1 confirmed day', async () => {
    const entity = new EntityInfo({
      ID: 'E-CAL-R4-P13',
      Name: 'Appointments',
      Status: 'Active',
      BaseTable: 'Appointment',
      BaseView: 'vwAppointments',
      AllowUpdateAPI: true,
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
        { ID: 'F3', Name: 'StartsAt', Type: 'datetimeoffset', AllowsNull: false, DefaultInView: true, AllowUpdateAPI: true, Sequence: 2 },
        { ID: 'F4', Name: 'EndsAt', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true, AllowUpdateAPI: true, Sequence: 3 },
      ],
    });
    const user = makeCalendarUser();
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
      ID: 'p-r4-13', Entity: entity, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false,
    });

    let resolveMove1!: (ok: boolean) => void;
    let resolveMove2!: (ok: boolean) => void;
    const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
    const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
    let callIndex = 0;

    const provider = CreateFakeProvider({ entities: [entity] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = user;
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      callIndex++;
      const idx = callIndex;
      const fake = new FakeCalendarEntity(entity, true, idx === 2 ? 'Move 2 rejected' : '');
      fake.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
      return fake as unknown as T;
    };

    const origStart = new Date(2026, 2, 2, 10, 0, 0).toISOString();
    const origEnd = new Date(2026, 2, 2, 11, 0, 0).toISOString();
    const expectedDay3Start = new Date(2026, 2, 3, 10, 0, 0).toISOString();
    const expectedDay3End = new Date(2026, 2, 3, 11, 0, 0).toISOString();

    const fixture = RenderComponentFixture(CalendarViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (instance, ref) => {
        instance.Anchor = new Date(2026, 2, 2);
        ref.setInput('Provider', provider);
        ref.setInput('entity', entity);
        ref.setInput('records', [
          { ID: 'a1', Title: 'Sync', StartsAt: origStart, EndsAt: origEnd },
        ]);
        ref.setInput('config', { mode: 'week', startFieldName: 'StartsAt', endFieldName: 'EndsAt' });
      },
    });

    // Move 1: March 2 -> March 3 (gen 1)
    const itemDay2 = fixture.componentInstance.ItemsFor(new Date(2026, 2, 2))[0];
    const move1 = fixture.componentInstance.RescheduleItemToDay(itemDay2, new Date(2026, 2, 3));

    // Move 2: March 3 -> March 5 (gen 2)
    const itemDay3 = fixture.componentInstance.ItemsFor(new Date(2026, 2, 3))[0];
    const move2 = fixture.componentInstance.RescheduleItemToDay(itemDay3, new Date(2026, 2, 5));

    // Reject Move 2 FIRST, then resolve Move 1 as SUCCESS -> final displayed date MUST be March 3!
    resolveMove2(false);
    await move2;
    resolveMove1(true);
    await move1;
    fixture.detectChanges();

    expect(new Date(String(fixture.componentInstance.records[0]['StartsAt'])).toISOString()).toBe(expectedDay3Start);
    expect(new Date(String(fixture.componentInstance.records[0]['EndsAt'])).toISOString()).toBe(expectedDay3End);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 3)).map((i) => i.Record['ID'])).toEqual(['a1']);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 2))).toHaveLength(0);
    expect(fixture.componentInstance.ItemsFor(new Date(2026, 2, 5))).toHaveLength(0);
  });
});
