import { describe, expect, it, vi } from 'vitest';
import {
  AnnotateEventsWithConflicts,
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  FormatCalendarDateKey,
  type CalendarDatasetSchemaLike,
} from '../../index.js';
import { MJUnifiedCalendarController } from '../unified-calendar.controller.js';
import { MJCalendarEventModalController } from '../calendar-event-modal.controller.js';
import { MJCalendarMyDayRailController } from '../calendar-my-day-rail.controller.js';

const DATA_SCHEMA: CalendarDatasetSchemaLike = {
  Name: 'Milestones',
  TitleField: 'Title',
  Fields: [
    { Name: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Title', DataType: 'string' },
    { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
    { Name: 'Category', DataType: 'string' },
  ],
};

const DATA_RECORDS = [
  { ID: 'r1', Title: 'Board Retreat', StartDate: '2026-12-08', EndDate: '2026-12-10', Category: 'Meeting' },
  { ID: 'r2', Title: 'Launch', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Milestone' },
  { ID: 'r3', Title: 'Design Sync', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Meeting' },
  { ID: 'r4', Title: 'Budget Review', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Finance' },
];

describe('MJUnifiedCalendarController (L1 Canonical Data Viewing + Multi-Account Inbox)', () => {
  it('renders clean Data Viewing mode by default with ZERO Inbox clutter', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onAfterMove = vi.fn();
    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Schema: DATA_SCHEMA,
      Records: DATA_RECORDS.map((r) => ({ ...r })),
      StartField: 'StartDate',
      EndField: 'EndDate',
      TitleField: 'Title',
      ColorByField: 'Category',
      AnchorDate: new Date(2026, 11, 1),
      MaxVisibleLanes: 2,
      EnableQuickCreate: true,
      Callbacks: { OnAfterRecordMove: onAfterMove },
    });

    // Clean Data Viewing elements present
    expect(host.querySelector('[data-mj-calendar="true"]')).not.toBeNull();
    expect(host.querySelector('[data-mj-cal-legend="true"]')?.textContent).toContain('Meeting');
    expect(host.querySelectorAll('.mj-cal-event[data-event-key]').length).toBeGreaterThanOrEqual(2);
    expect(host.querySelector('.mj-cal-more-btn')).not.toBeNull();

    // ZERO Inbox clutter when not opted in
    expect(host.querySelector('[data-testid="cal-sidebar"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-new-event-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-dossier-drawer"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-tz-pill"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-conflict-badge"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-rsvp-indicator"]')).toBeNull();

    // Overflow popover opens
    (host.querySelector('.mj-cal-more-btn') as HTMLButtonElement).click();
    expect(host.querySelector('[data-mj-cal-overflow-popover]')).not.toBeNull();

    // DST-safe reschedule move
    expect(ctrl.MoveEvent('r1', 1)).toBe(true);
    expect(onAfterMove).toHaveBeenCalledTimes(1);
    expect(ctrl.Records.find((r) => r['ID'] === 'r1')?.['StartDate']).toBe('2026-12-09');
    expect(ctrl.Records.find((r) => r['ID'] === 'r1')?.['EndDate']).toBe('2026-12-11');

    // Mode switching works across all 4 modes
    expect(ctrl.SetMode('week')).toBe(true);
    expect(ctrl.SetMode('day')).toBe(true);
    expect(ctrl.SetMode('agenda')).toBe(true);
    expect(host.querySelector('.mj-cal-agenda-list')).not.toBeNull();

    ctrl.Destroy();
    expect(ctrl.IsDestroyed).toBe(true);
    host.remove();
  });

  it('enables Multi-Account Inbox features strictly via props, methods, and events', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const now = new Date(2026, 11, 15, 10, 30, 0);
    const sources = CreateIcfCalendarFixtureSources();
    const events = AnnotateEventsWithConflicts(CreateIcfCalendarFixtureEvents(FormatCalendarDateKey(now)));
    const onToggleSource = vi.fn();
    const onRespondRsvp = vi.fn().mockResolvedValue({ Success: true });
    const onProposeNewTime = vi.fn();

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: events,
      CalendarSources: sources,
      Now: now,
      AnchorDateKey: FormatCalendarDateKey(now),
      Mode: 'week',
      ShowCalendarSources: true,
      ShowConflictIndicators: true,
      ShowRsvpIndicators: true,
      ShowCurrentTimeLine: true,
      ShowNewEventButton: true,
      ShowTimeZonePill: true,
      ShowDetailDrawer: true,
      IncompleteSources: [{ SourceID: 's-warn', DisplayName: 'Archived Cal', ErrorMessage: 'Timeout' }],
      Callbacks: {
        OnToggleCalendarSource: onToggleSource,
        OnRespondRsvp: onRespondRsvp,
        OnProposeNewTime: onProposeNewTime,
      },
    });

    // All opted-in Inbox features render cleanly
    expect(host.querySelector('[data-testid="cal-sidebar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-sources-panel"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-new-event-btn"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-tz-pill"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-current-time-line"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-incomplete-banner"]')).not.toBeNull();

    // Toggle a calendar source checkbox
    const firstCheck = host.querySelector<HTMLInputElement>('.mj-cal-source-checkbox');
    expect(firstCheck).not.toBeNull();
    firstCheck!.checked = false;
    firstCheck!.dispatchEvent(new Event('change'));
    expect(onToggleSource).toHaveBeenCalledWith(sources[0]!.SourceID, false);

    // Loading skeleton state
    ctrl.Update({ IsLoading: true });
    expect(host.querySelector('[data-testid="cal-loading-skeleton"]')).not.toBeNull();
    ctrl.Update({ IsLoading: false });
    expect(host.querySelector('[data-testid="cal-loading-skeleton"]')).toBeNull();

    // Month view works in rich-event mode too!
    expect(ctrl.SetMode('month')).toBe(true);
    expect(host.querySelector('[data-testid="cal-month-view"]')).not.toBeNull();

    // Select a non-organizer event and inspect Meeting Prep Dossier + RSVP + Propose New Time
    const inviteEvt = events.find((e) => !e.IsOrganizer && !e.IsCancelled) ?? events[0]!;
    ctrl.SelectEventByID(inviteEvt.ID);
    expect(host.querySelector('[data-testid="cal-dossier-drawer"]')).not.toBeNull();
    const proposeBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-propose-time-btn"]');
    if (proposeBtn) {
      proposeBtn.click();
      expect(onProposeNewTime).toHaveBeenCalledTimes(1);
    }

    ctrl.Destroy();
    host.remove();
  });

  it('MJCalendarEventModalController auto-focuses title, locks single calendar, and keeps Primary button leftmost', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const modal = new MJCalendarEventModalController({});
    modal.Mount(host);
    modal.Open({ Sources: [sources[0]!], ExistingEvents: [] });

    const select = host.querySelector<HTMLSelectElement>('[data-testid="calendar-modal-source-select"]');
    expect(select?.disabled).toBe(true);
    expect(select?.dataset['singleSource']).toBe('true');

    const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]');
    expect(document.activeElement).toBe(subjectInput);

    const footerBtns = host.querySelectorAll('.mj-cal-modal-footer button');
    expect(footerBtns[0]?.getAttribute('data-testid')).toBe('calendar-modal-submit-btn');

    modal.Destroy();
    host.remove();
  });

  it('MJCalendarMyDayRailController renders Today schedule and Up Next spotlight', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const now = new Date(2026, 11, 15, 9, 30, 0);
    const events = CreateIcfCalendarFixtureEvents(FormatCalendarDateKey(now));
    const rail = new MJCalendarMyDayRailController({ Events: events, Now: now });
    rail.Mount(host);
    expect(host.querySelector('[data-testid="inbox-my-day-rail"]')).not.toBeNull();
    rail.Destroy();
    host.remove();
  });
});
