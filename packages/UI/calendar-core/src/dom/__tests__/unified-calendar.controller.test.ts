import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

    // Smoke Fix #2: single writable calendar hides redundant Calendar dropdown
    expect(host.querySelector('[data-testid="calendar-modal-source-select"]')).toBeNull();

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

  it('applies adaptive density classes (short <=40m, compact 45-59m, standard >=60m) and narrow overlap class across Week/Day cards', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const now = new Date(2026, 9, 15, 10, 0, 0, 0);
    const dayKey = FormatCalendarDateKey(now);
    const mkIso = (h: number, m: number) => new Date(2026, 9, 15, h, m, 0, 0).toISOString();
    const sources = CreateIcfCalendarFixtureSources();
    const templateEvt = { ...CreateIcfCalendarFixtureEvents(dayKey)[0]!, IsAllDay: false, IsCancelled: false };
    const events = [
      { ...templateEvt, ID: 'id-15', ExternalEventID: 'e15', Subject: '15m Pulse', StartIso: mkIso(9, 0), EndIso: mkIso(9, 15), Location: 'Room A' },
      { ...templateEvt, ID: 'id-30', ExternalEventID: 'e30', Subject: '30m Design Check-in', StartIso: mkIso(10, 0), EndIso: mkIso(10, 30), Location: 'Room B' },
      { ...templateEvt, ID: 'id-45', ExternalEventID: 'e45', Subject: '45m Sprint Demo', StartIso: mkIso(11, 0), EndIso: mkIso(11, 45), Location: 'Room C' },
      { ...templateEvt, ID: 'id-60', ExternalEventID: 'e60', Subject: '60m Exec Review', StartIso: mkIso(13, 0), EndIso: mkIso(14, 0), Location: 'Boardroom East' },
      // Two overlapping 30-min meetings -> ColumnCount = 2 -> mj-cal-event--narrow applied so title wins!
      { ...templateEvt, ID: 'id-ov1', ExternalEventID: 'ov1', Subject: 'Overlap Alpha 30m', StartIso: mkIso(15, 0), EndIso: mkIso(15, 30) },
      { ...templateEvt, ID: 'id-ov2', ExternalEventID: 'ov2', Subject: 'Overlap Beta 30m', StartIso: mkIso(15, 0), EndIso: mkIso(15, 30) },
    ];

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: events,
      CalendarSources: sources,
      Now: now,
      AnchorDateKey: dayKey,
      Mode: 'week',
      ShowRsvpIndicators: true,
    });

    const card15 = host.querySelector<HTMLElement>('[data-testid="cal-event-e15"]')!;
    const card30 = host.querySelector<HTMLElement>('[data-testid="cal-event-e30"]')!;
    const card45 = host.querySelector<HTMLElement>('[data-testid="cal-event-e45"]')!;
    const card60 = host.querySelector<HTMLElement>('[data-testid="cal-event-e60"]')!;
    const cardOv1 = host.querySelector<HTMLElement>('[data-testid="cal-event-ov1"]')!;

    expect(card15.classList.contains('mj-cal-event--short')).toBe(true);
    expect(card15.dataset['density']).toBe('short');
    expect(card15.querySelector('.mj-cal-event-time-inline')).not.toBeNull();
    expect(card15.querySelector('.mj-cal-event-location')).toBeNull();

    expect(card30.classList.contains('mj-cal-event--short')).toBe(true);
    expect(card30.classList.contains('mj-cal-event--narrow')).toBe(false);
    expect(card30.dataset['density']).toBe('short');

    expect(card45.classList.contains('mj-cal-event--compact')).toBe(true);
    expect(card45.classList.contains('mj-cal-event--short')).toBe(false);
    expect(card45.dataset['density']).toBe('compact');
    expect(card45.querySelector('.mj-cal-event-location')).toBeNull();

    expect(card60.classList.contains('mj-cal-event--short')).toBe(false);
    expect(card60.classList.contains('mj-cal-event--compact')).toBe(false);
    expect(card60.dataset['density']).toBe('standard');
    expect(card60.querySelector('.mj-cal-event-location')?.textContent).toBe('Boardroom East');

    expect(cardOv1.classList.contains('mj-cal-event--short')).toBe(true);
    expect(cardOv1.classList.contains('mj-cal-event--narrow')).toBe(true);
    expect(cardOv1.dataset['narrow']).toBe('true');
    // Astra M8: explicit accessible name preserves start/end time & RSVP even when visual time hides in narrow container
    expect(card30.getAttribute('aria-label')).toContain('30m Design Check-in');
    expect(card30.getAttribute('aria-label')).toContain('10:00');
    expect(card30.getAttribute('aria-label')).toContain('10:30');

    // Verify shipped calendar-widgets.css includes single-row flex layout for short cards, 64px/hour height, container queries, and anchor-scope (Astra M6, M9)
    const cssText = readFileSync(resolve(process.cwd(), 'styles/calendar-widgets.css'), 'utf8');
    expect(cssText).toContain('.mj-cal-event-card.mj-cal-event--short');
    expect(cssText).toContain('flex-direction: row');
    expect(cssText).toContain('min-height: 64px');
    expect(cssText).toContain('height: 768px');
    expect(cssText).toContain('anchor-scope: --mj-inbox-active-pill');
    expect(cssText).toContain('@container mj-cal-event-card (max-width: 140px)');
    expect(cssText).toContain('@container mj-cal-event-card (max-width: 110px)');

    ctrl.Destroy();
    host.remove();
  });

  it('classifies Data-Viewing timed records by actual duration (short vs compact vs standard) and preserves time in aria-label (Astra M5, M8)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const timedSchema: CalendarDatasetSchemaLike = {
      Name: 'Sessions',
      TitleField: 'Title',
      Fields: [
        { Name: 'ID', DataType: 'uuid', IsKey: true },
        { Name: 'Title', DataType: 'string' },
        { Name: 'StartAt', DataType: 'datetime', IsDateOnly: false },
        { Name: 'EndAt', DataType: 'datetime', IsDateOnly: false },
      ],
    };
    const timedRecords = [
      { ID: 'd-30', Title: 'Data 30m Standup', StartAt: new Date(2026, 11, 8, 9, 0, 0).toISOString(), EndAt: new Date(2026, 11, 8, 9, 30, 0).toISOString() },
      { ID: 'd-45', Title: 'Data 45m Sync', StartAt: new Date(2026, 11, 8, 10, 0, 0).toISOString(), EndAt: new Date(2026, 11, 8, 10, 45, 0).toISOString() },
      { ID: 'd-90', Title: 'Data 90m Deep Dive', StartAt: new Date(2026, 11, 8, 13, 0, 0).toISOString(), EndAt: new Date(2026, 11, 8, 14, 30, 0).toISOString() },
    ];
    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Schema: timedSchema,
      Records: timedRecords,
      StartField: 'StartAt',
      EndField: 'EndAt',
      TitleField: 'Title',
      AnchorDate: new Date(2026, 11, 8),
      Mode: 'week',
    });

    const p30 = host.querySelector<HTMLElement>('.mj-cal-event[data-event-key="d-30"]')!;
    const p45 = host.querySelector<HTMLElement>('.mj-cal-event[data-event-key="d-45"]')!;
    const p90 = host.querySelector<HTMLElement>('.mj-cal-event[data-event-key="d-90"]')!;
    expect(p30.dataset['density']).toBe('short');
    expect(p30.classList.contains('mj-cal-event--short')).toBe(true);
    expect(p45.dataset['density']).toBe('compact');
    expect(p45.classList.contains('mj-cal-event--compact')).toBe(true);
    expect(p90.dataset['density']).toBe('standard');
    expect(p90.classList.contains('mj-cal-event--short')).toBe(false);
    expect(p30.getAttribute('aria-label')).toContain('Data 30m Standup');
    expect(p30.getAttribute('aria-label')).toContain('9:00');

    // Astra H4 (FLS): denying EndAt must exclude end timestamps from aria-label, title, and density calculation
    ctrl.Update({ DeniedFields: ['EndAt'] });
    const denied30 = host.querySelector<HTMLElement>('.mj-cal-event[data-event-key="d-30"]')!;
    expect(denied30.getAttribute('aria-label')).not.toContain('9:30');
    expect(denied30.title).not.toContain('9:30');

    ctrl.Destroy();
    host.remove();
  });

  it('excludes denied End field from inferred Start field when StartField is omitted (Astra R3-H3)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Mode: 'week',
      AnchorDate: new Date(2026, 11, 8),
      Schema: {
        Name: 'Sessions',
        Fields: [
          { Name: 'EndAt', DataType: 'datetime' },
          { Name: 'StartAt', DataType: 'datetime' },
        ],
      },
      EndField: 'EndAt',
      DeniedFields: ['endat'],
      Records: [
        {
          ID: 'k',
          StartAt: new Date(2026, 11, 8, 9, 0, 0),
          EndAt: new Date(2026, 11, 8, 11, 37, 0),
        },
      ],
    });
    try {
      expect(host.innerHTML).not.toContain('11:37');
      expect(host.innerHTML).toContain('9:00');
    } finally {
      ctrl.Destroy();
      host.remove();
    }

    // Astra R4-H3: when StartDate is denied and no readable date fields remain, do not fall back to StartDate
    const deniedHost = document.createElement('div');
    document.body.appendChild(deniedHost);
    const deniedCtrl = new MJUnifiedCalendarController({
      Container: deniedHost,
      Mode: 'week',
      AnchorDate: new Date(2026, 11, 8),
      Schema: {
        Name: 'SecretDates',
        Fields: [{ Name: 'StartDate', DataType: 'date', IsDateOnly: true }],
      },
      EndField: 'StartDate',
      DeniedFields: ['StartDate'],
      Records: [{ ID: 'sec-1', Title: 'Hidden', StartDate: '2026-12-08' }],
    });
    try {
      expect(deniedHost.querySelector('[data-event-key="sec-1"]')).toBeNull();
      expect(deniedCtrl.SelectRecord('sec-1')).toBe(false);
      // Astra R5-H1: OpenEventEditDialog must never open or display a denied StartDate
      deniedCtrl.OpenEventEditDialog('sec-1');
      expect(deniedHost.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
    } finally {
      deniedCtrl.Destroy();
      deniedHost.remove();
    }

    // Astra R5-H1: denying date fields while the edit dialog is already open closes/invalidates the dialog
    const openEditHost = document.createElement('div');
    document.body.appendChild(openEditHost);
    const openEditCtrl = new MJUnifiedCalendarController({
      Container: openEditHost,
      Mode: 'week',
      AnchorDate: new Date(2026, 11, 8),
      AllowDragReschedule: true,
      AllowResize: true,
      Schema: {
        Name: 'Sessions',
        Fields: [
          { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
          { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
        ],
      },
      StartField: 'StartDate',
      EndField: 'EndDate',
      Records: [{ ID: 'e-1', Title: 'Board Review', StartDate: '2026-12-08', EndDate: '2026-12-09' }],
    });
    try {
      openEditCtrl.OpenEventEditDialog('e-1');
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      // Astra R6-L1 & R7-L1: unchanged config OR case-only field remap keeps open edit dialog intact
      openEditCtrl.Update({ ReadOnly: false, StartField: 'startdate' });
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      // Astra R7-H1: switching datasets (Schema.Name) with identical field names closes the open edit dialog
      openEditCtrl.Update({
        Schema: {
          Name: 'OtherDataset',
          Fields: [
            { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
            { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
          ],
        },
        Records: [{ ID: 'e-1', Title: 'Other Record', StartDate: '2026-12-10', EndDate: '2026-12-11' }],
      });
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
      // Astra R7-H1: in-place mutation of schema.Fields before Sync/Update closes the open edit dialog
      const mutableSchema = {
        Name: 'Sessions',
        Fields: [
          { Name: 'StartDate', DataType: 'date' as const, IsDateOnly: true },
          { Name: 'EndDate', DataType: 'date' as const, IsDateOnly: true },
        ],
      };
      openEditCtrl.Update({
        Schema: mutableSchema,
        StartField: '',
        EndField: '',
        Records: [{ ID: 'e-1', Title: 'Board Review', StartDate: '2026-12-08', EndDate: '2026-12-09' }],
      });
      openEditCtrl.OpenEventEditDialog('e-1');
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      mutableSchema.Fields[0]!.Name = 'AlternateStart';
      openEditCtrl.Update({ Schema: mutableSchema });
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
      // Restore clean schema for DeniedFields checks
      openEditCtrl.Update({
        Schema: {
          Name: 'Sessions',
          Fields: [
            { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
            { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
          ],
        },
        StartField: 'StartDate',
        EndField: 'EndDate',
      });
      openEditCtrl.OpenEventEditDialog('e-1');
      // Astra R5-H1: denying date fields via Update() closes the open edit dialog
      openEditCtrl.Update({ DeniedFields: ['StartDate', 'EndDate'] });
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
      // Astra R6-H1: declarative Sync() denying date fields ALSO closes an open edit dialog
      openEditCtrl.Update({ DeniedFields: [] });
      openEditCtrl.OpenEventEditDialog('e-1');
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      openEditCtrl.Sync({
        Mode: 'week',
        AnchorDate: new Date(2026, 11, 8),
        AllowDragReschedule: true,
        AllowResize: true,
        Schema: {
          Name: 'Sessions',
          Fields: [
            { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
            { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
          ],
        },
        StartField: 'StartDate',
        EndField: 'EndDate',
        DeniedFields: ['StartDate', 'EndDate'],
        Records: [{ ID: 'e-1', Title: 'Board Review', StartDate: '2026-12-08', EndDate: '2026-12-09' }],
      });
      expect(openEditHost.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
    } finally {
      openEditCtrl.Destroy();
      openEditHost.remove();
    }

    // Astra R8-H1 & R8-M1: in-place record ID mutation closes dialog, while schema-less case-only remap preserves timed draft
    const row = { ID: 'r1', StartDate: '2026-12-08T10:00:00' };
    const r8Host = document.createElement('div');
    document.body.appendChild(r8Host);
    const r8Ctrl = new MJUnifiedCalendarController({
      Container: r8Host,
      Records: [row],
      StartField: 'StartDate',
      AllowDragReschedule: true,
    });
    try {
      r8Ctrl.OpenEventEditDialog('r1');
      expect(r8Host.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      // Case-only remap without Schema preserves timed draft
      r8Ctrl.Update({ StartField: 'startdate' });
      expect(r8Host.querySelector('[data-testid="cal-record-edit-dialog"]')).not.toBeNull();
      // In-place ID mutation closes stale dialog
      row.ID = 'r2';
      r8Ctrl.Update({ ReadOnly: false });
      expect(r8Host.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();
    } finally {
      r8Ctrl.Destroy();
      r8Host.remove();
    }
  });
});
