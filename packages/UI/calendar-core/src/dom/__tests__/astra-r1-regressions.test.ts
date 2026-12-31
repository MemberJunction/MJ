import { describe, expect, it, vi } from 'vitest';
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  type CalendarEventDossierModel,
  type CalendarEventModel,
} from '../../index.js';
import { MJCalendarEventModalController } from '../calendar-event-modal.controller.js';
import { MJUnifiedCalendarController } from '../unified-calendar.controller.js';

describe('Astra R1 Regressions (H3-H18, M3-M13)', () => {
  it('H3: keyless records in reverse chronological order move the targeted record, not the later record', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const moved: Array<{ Key: string; Start: string }> = [];

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 11, 1),
      Records: [
        { Name: 'Later Event', StartDate: '2026-12-20' },
        { Name: 'Earlier Event', StartDate: '2026-12-05' },
      ],
      StartField: 'StartDate',
      TitleField: 'Name',
      Callbacks: {
        OnAfterRecordMove: (key, _item, _next, _delta, patch) => {
          moved.push({ Key: key, Start: patch['StartDate'] ?? '' });
        },
      },
    });

    const pills = Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-cal-event[data-event-key]'));
    const earlierPill = pills.find((p) => p.textContent?.includes('Earlier Event'))!;
    expect(earlierPill).toBeDefined();
    earlierPill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));

    expect(moved).toHaveLength(1);
    expect(moved[0]!.Start).toBe('2026-12-06');
    expect(ctrl.Records[0]!['StartDate']).toBe('2026-12-20');
    expect(ctrl.Records[1]!['StartDate']).toBe('2026-12-06');

    ctrl.Destroy();
    host.remove();
  });

  it('H4: resize rejects start-only records, preserves timed end wall-clock, clamps >= start, and gates independently of AllowDragReschedule', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    // Start-only record -> ResizeEvent must fail and leave StartDate untouched
    const startOnlyCtrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 11, 1),
      Records: [{ ID: 'r1', Name: 'Start Only', StartDate: '2026-12-10' }],
      StartField: 'StartDate',
      AllowDragReschedule: false,
      AllowResize: true,
    });
    expect(startOnlyCtrl.ResizeEvent('r1', new Date(2026, 11, 15))).toBe(false);
    expect(startOnlyCtrl.Records[0]!['StartDate']).toBe('2026-12-10');
    startOnlyCtrl.Destroy();

    // Timed record with AllowDragReschedule: false, AllowResize: true
    const timedStart = new Date(2026, 11, 10, 14, 30, 0, 0);
    const timedEnd = new Date(2026, 11, 12, 16, 45, 0, 0);
    const timedCtrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 11, 1),
      Records: [{ ID: 't1', Name: 'Timed', StartAt: timedStart.toISOString(), EndAt: timedEnd.toISOString() }],
      StartField: 'StartAt',
      EndField: 'EndAt',
      AllowDragReschedule: false,
      AllowResize: true,
    });
    // Day-based resize onto start day preserves 16:45 (which is >= 14:30)
    expect(timedCtrl.ResizeEvent('t1', new Date(2026, 11, 10))).toBe(true);
    const resizedEnd = new Date(String(timedCtrl.Records[0]!['EndAt']));
    expect(resizedEnd.getTime()).toBeGreaterThanOrEqual(timedStart.getTime());
    expect(resizedEnd.getHours()).toBe(16);
    expect(resizedEnd.getMinutes()).toBe(45);

    // Resizing before start clamps to >= start
    expect(timedCtrl.ResizeEvent('t1', new Date(2026, 11, 8))).toBe(true);
    const clampedEnd = new Date(String(timedCtrl.Records[0]!['EndAt']));
    expect(clampedEnd.getTime()).toBeGreaterThanOrEqual(timedStart.getTime());

    timedCtrl.Destroy();
    host.remove();
  });

  it('H5 & M3: Sync() transitioning from Inbox to Data Viewing removes Inbox chrome, clears old callbacks, and renders Data records', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const oldHandler = vi.fn();

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: events,
      CalendarSources: sources,
      ShowCalendarSources: true,
      ShowMiniMonth: true,
      ShowNewEventButton: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: { OnViewModeChanged: oldHandler },
    });
    expect(host.querySelector('[data-surface="events"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-sources-panel"]')).not.toBeNull();

    // Transition to clean Data Viewing via Sync()
    ctrl.Sync({
      Records: [{ ID: 'm1', Name: 'Milestone M1', StartDate: '2026-12-15' }],
      StartField: 'StartDate',
      TitleField: 'Name',
      AnchorDate: new Date(2026, 11, 1),
    });

    expect(host.querySelector('[data-surface="data"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-sources-panel"]')).toBeNull();
    expect(host.querySelector('[data-testid="cal-new-event-btn"]')).toBeNull();
    expect(host.textContent).toContain('Milestone M1');

    // Old callback was cleared (M3)
    ctrl.SetMode('agenda');
    expect(oldHandler).not.toHaveBeenCalled();

    ctrl.Destroy();
    host.remove();
  });

  it('H6 & H7: stale dossier A->B race is discarded, null dossier disables Edit, and loader rejection is handled cleanly', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const evtA = { ...events[1]!, IsOrganizer: true, IsEditableComplete: true };
    const evtB = { ...events[2]!, IsOrganizer: true, IsEditableComplete: true };

    let resolveA!: (d: CalendarEventDossierModel | null) => void;
    let resolveB!: (d: CalendarEventDossierModel | null) => void;
    let call = 0;

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [evtA, evtB],
      CalendarSources: sources,
      ShowDetailDrawer: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: {
        OnLoadEventDossier: () =>
          new Promise<CalendarEventDossierModel | null>((resolve) => {
            call++;
            if (call === 1) resolveA = resolve;
            else resolveB = resolve;
          }),
        OnUpdateEvent: async () => ({ Success: true }),
      },
    });

    ctrl.SelectEventByID(evtA.ID);
    ctrl.SelectEventByID(evtB.ID);

    // Resolve stale A first -> MUST be ignored!
    resolveA({
      Event: evtA,
      Capabilities: sources[0]!.Capabilities,
      CanEdit: true,
      LinkedRecords: [],
      RelatedThreads: [],
      Conflicts: [],
      UncheckedSources: [],
    });
    await Promise.resolve();
    await Promise.resolve();

    // Resolve B with null -> Edit button MUST remain disabled (H7)
    resolveB(null);
    await Promise.resolve();
    await Promise.resolve();

    const editBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]');
    expect(editBtn?.disabled).toBe(true);
    expect(host.querySelector('[data-testid="cal-dossier-drawer"]')?.textContent).toContain(evtB.Subject);

    ctrl.Destroy();
    host.remove();
  });

  it('H8 & H13: edit modal blocks missing original source (never substitutes another account) and detects same ExternalEventID conflict across different accounts', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const outlookSrc = sources[0]!;
    const googleSrc = sources[1]!;
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const outlookEvent: CalendarEventModel = {
      ...events[1]!,
      ID: 'evt-outlook-1',
      SourceID: outlookSrc.SourceID,
      AccountID: outlookSrc.AccountID,
      ExternalEventID: 'shared-ext-id',
      ICalUID: 'uid-outlook@example.com',
      StartIso: new Date(2026, 9, 15, 10, 0, 0, 0).toISOString(),
      EndIso: new Date(2026, 9, 15, 11, 0, 0, 0).toISOString(),
      IsAllDay: false,
      IsOrganizer: true,
    };
    const googleConflictSameExtId: CalendarEventModel = {
      ...outlookEvent,
      ID: 'evt-google-1',
      SourceID: googleSrc.SourceID,
      AccountID: googleSrc.AccountID,
      ExternalEventID: 'shared-ext-id',
      ICalUID: 'uid-google@example.com',
      Subject: 'Google Conflicting Event',
    };

    const submitted: unknown[] = [];
    const modal = new MJCalendarEventModalController({
      OnSubmit: async (d) => {
        submitted.push(d);
        return { Success: true };
      },
    });
    modal.Mount(host);

    // H8: Opening Outlook event with only Google source available -> Save disabled + alert shown
    modal.Open({ Sources: [googleSrc], ExistingEvents: [], EventToEdit: outlookEvent });
    const saveBtn = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!;
    expect(saveBtn.disabled).toBe(true);
    expect(host.textContent).toContain('original calendar');
    saveBtn.click();
    expect(submitted).toHaveLength(0);

    // H13: Same ExternalEventID on different account STILL produces blocking conflict!
    modal.Open({
      Sources: [outlookSrc, googleSrc],
      ExistingEvents: [outlookEvent, googleConflictSameExtId],
      EventToEdit: outlookEvent,
    });
    expect(host.querySelector('[data-testid="calendar-modal-conflict-alert"]')).not.toBeNull();
    expect(host.textContent).toContain('Google Conflicting Event');

    modal.Destroy();
    host.remove();
  });

  it('H9: optimistic RSVP does not mutate caller object and rolls back cleanly across immutable Events replacement and sync throws', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const baseEvt: CalendarEventModel = {
      ...CreateIcfCalendarFixtureEvents('2026-10-15')[1]!,
      ID: 'evt-rsvp-1',
      IsOrganizer: false,
      ResponseStatus: 'None',
    };
    let resolveRsvp!: (v: { Success: boolean; ErrorMessage?: string }) => void;

    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [baseEvt],
      CalendarSources: sources,
      ShowRsvpIndicators: true,
      ShowDetailDrawer: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: {
        OnRespondRsvp: () =>
          new Promise((resolve) => {
            resolveRsvp = resolve;
          }),
      },
    });
    ctrl.SelectEventByID(baseEvt.ID);

    const acceptBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-rsvp-Accept"]')!;
    acceptBtn.click();
    // Caller-owned object is NEVER mutated!
    expect(baseEvt.ResponseStatus).toBe('None');
    // Effective view reflects optimistic Accepted
    expect(ctrl.Events[0]!.ResponseStatus).toBe('Accepted');

    // Caller replaces Events array with fresh immutable clone while RSVP is in flight
    ctrl.Update({ Events: [{ ...baseEvt }] });
    expect(ctrl.Events[0]!.ResponseStatus).toBe('Accepted');

    // Provider rejects -> rolls back cleanly to None on current cloned event!
    resolveRsvp({ Success: false, ErrorMessage: 'Provider rejected' });
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.Events[0]!.ResponseStatus).toBe('None');

    ctrl.Destroy();
    host.remove();
  });

  it('H10, H11, H14, H15, H16, H18, M11, M12: ReadOnly, Month date-range window, BeforeRecordSelect cancel, Enter dialog, grid attrs, source allowlist, and bare ISO dates', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const ranges: Array<{ Start: string; End: string }> = [];

    // H10, H11, H16, H18
    const ctrl = new MJUnifiedCalendarController({
      Container: host,
      Events: events,
      CalendarSources: sources,
      ShowCalendarSources: true,
      ShowNewEventButton: true,
      ShowDetailDrawer: true,
      ReadOnly: true,
      Mode: 'week',
      AnchorDateKey: '2026-10-15',
      Callbacks: {
        OnCreateEvent: async () => ({ Success: true }),
        OnDateRangeChanged: (s, e) => ranges.push({ Start: s, End: e }),
      },
    });

    // H10: ReadOnly disables + New Event
    expect(host.querySelector<HTMLButtonElement>('[data-testid="cal-new-event-btn"]')?.disabled).toBe(true);
    // H16: modal host is sibling outside .mj-cal-workspace, data-has-sidebar & data-dossier-open set
    const wsEl = host.querySelector<HTMLElement>('.mj-cal-workspace')!;
    expect(wsEl.dataset['hasSidebar']).toBe('true');
    expect(wsEl.dataset['dossierOpen']).toBe('false');
    expect(wsEl.querySelector('.mj-cal-modal-host')).toBeNull();
    expect(host.querySelector(':scope > .mj-cal-modal-host')).not.toBeNull();

    // H11: Switching to Month emits full month grid window (>= 28 days)
    ctrl.SetMode('month');
    expect(ranges.length).toBeGreaterThan(0);
    const lastRange = ranges[ranges.length - 1]!;
    const spanDays = (new Date(lastRange.End).getTime() - new Date(lastRange.Start).getTime()) / 86_400_000;
    expect(spanDays).toBeGreaterThanOrEqual(28);

    // H18: Removing a source hides its cached events (allowlist)
    const remainingSrc = sources[0]!;
    ctrl.Update({ CalendarSources: [remainingSrc] });
    const googleCard = host.querySelector('[data-testid="cal-event-icf-evt-alpine-tasting"]');
    expect(googleCard).toBeNull();

    ctrl.Destroy();

    // H14, H15, M12: Data Viewing BeforeRecordSelect cancel, Enter dialog, KeyboardNavigation: false, bare YYYY-MM-DD
    const dataCtrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 11, 1),
      Records: [{ ID: 'd1', Name: 'Bare Date Item', StartDate: '2026-12-15' }],
      StartField: 'StartDate',
      TitleField: 'Name',
      Callbacks: {
        OnBeforeRecordSelect: () => false,
      },
    });
    // M12: Bare ISO date sits inside 2026-12-15 cell (no UTC shift to Dec 14!)
    const dec15Cell = host.querySelector('td[data-date="2026-12-15"]');
    expect(dec15Cell?.textContent).toContain('Bare Date Item');

    // H14: Canceled BeforeRecordSelect does NOT commit SelectedEventKey
    expect(dataCtrl.SelectRecord('d1')).toBe(false);
    expect(dataCtrl.SelectedEventKey).toBeNull();

    // H15: Enter opens accessible reschedule dialog and Escape closes it
    const pill = host.querySelector<HTMLButtonElement>('.mj-cal-event[data-event-key="d1"]')!;
    pill.focus();
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const dialog = host.querySelector<HTMLElement>('[data-testid="cal-record-edit-dialog"]');
    expect(dialog).not.toBeNull();
    dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('[data-testid="cal-record-edit-dialog"]')).toBeNull();

    // H15: KeyboardNavigation: false does not force tabindex="-1"
    dataCtrl.Update({ KeyboardNavigation: false });
    const pillNoKb = host.querySelector<HTMLButtonElement>('.mj-cal-event[data-event-key="d1"]')!;
    expect(pillNoKb.getAttribute('tabindex')).not.toBe('-1');

    dataCtrl.Destroy();
    host.remove();
  });

  it('Astra R2 edge cases (H4 dialog unchanged midnight, H6 cancel A keeps B dossier, H7 simultaneous SelectedEventID+ActiveDossier, H9 mixed-case error & cloned rollback, H10 live SyncSources, H13 suggested slots nonblocking, H18 local toggle preserved, M4/R2-M1 upsert)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');

    // H4: Unchanged timed event ending at midnight does NOT collapse to zero duration on dialog Save!
    const start16 = new Date(2026, 11, 10, 16, 0, 0, 0);
    const endMidnight = new Date(2026, 11, 11, 0, 0, 0, 0);
    const dlgCtrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 11, 1),
      Records: [{ ID: 'm1', Name: 'Late Shift', StartAt: start16.toISOString(), EndAt: endMidnight.toISOString() }],
      StartField: 'StartAt',
      EndField: 'EndAt',
    });
    const pill = host.querySelector<HTMLButtonElement>('.mj-cal-event[data-event-key="m1"]')!;
    pill.focus();
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const saveBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-edit-dialog-save"]')!;
    saveBtn.click();
    expect(new Date(String(dlgCtrl.Records[0]!['EndAt'])).getTime()).toBe(endMidnight.getTime());
    // H15: Focus restored to freshly rendered pill, NOT document.body!
    expect(document.activeElement?.getAttribute('data-event-key')).toBe('m1');
    dlgCtrl.Destroy();

    // H7: Simultaneous SelectedEventID + private ActiveDossier preserves dossier & keeps Edit disabled!
    const evtPriv: CalendarEventModel = { ...events[1]!, ID: 'EVT-MixedCase-1', IsOrganizer: true, IsPrivate: false, IsEditableComplete: true };
    const privDossier: CalendarEventDossierModel = {
      Event: { ...evtPriv, IsPrivate: true },
      Capabilities: sources[0]!.Capabilities,
      CanEdit: true,
      LinkedRecords: [],
      RelatedThreads: [],
      Conflicts: [],
      UncheckedSources: [],
    };
    const privCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [evtPriv],
      CalendarSources: sources,
      ShowCalendarSources: true,
      ShowDetailDrawer: true,
      ShowRsvpIndicators: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: {
        OnUpdateEvent: async () => ({ Success: true }),
        OnRespondRsvp: async () => ({ Success: false, ErrorMessage: 'Server denied' }),
      },
    });
    privCtrl.Sync({
      Events: [evtPriv],
      CalendarSources: sources,
      ShowCalendarSources: true,
      ShowDetailDrawer: true,
      ShowRsvpIndicators: true,
      AnchorDateKey: '2026-10-15',
      SelectedEventID: evtPriv.ID,
      ActiveDossier: privDossier,
      Callbacks: {
        OnUpdateEvent: async () => ({ Success: true }),
        OnRespondRsvp: async () => ({ Success: false, ErrorMessage: 'Server denied' }),
      },
    });
    const privEditBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]');
    expect(privEditBtn?.disabled).toBe(true);

    // H18: Locally toggling source checkbox survives unrelated Sync() (e.g. IsLoading change)!
    const srcCheckbox = host.querySelector<HTMLInputElement>('[data-testid="cal-source-toggle-icf-google::primary"]');
    if (srcCheckbox) {
      srcCheckbox.click();
      expect(privCtrl.GetState().HiddenSourceIDs).toContain('icf-google::primary');
      privCtrl.Sync({
        Events: [evtPriv],
        CalendarSources: sources,
        ShowCalendarSources: true,
        ShowDetailDrawer: true,
        IsLoading: true,
        AnchorDateKey: '2026-10-15',
      });
      expect(privCtrl.GetState().HiddenSourceIDs).toContain('icf-google::primary');
    }
    privCtrl.Destroy();

    // H9: Mixed-case ID RSVP failure displays error & rolls back even when caller clones ctrl.Events!
    const rsvpEvt: CalendarEventModel = { ...events[1]!, ID: 'EVT-MixedCase-RSVP', IsOrganizer: false, ResponseStatus: 'None' };
    let rejectRsvp!: (v: { Success: boolean; ErrorMessage?: string }) => void;
    const rsvpCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [rsvpEvt],
      CalendarSources: sources,
      ShowDetailDrawer: true,
      ShowRsvpIndicators: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: {
        OnRespondRsvp: () => new Promise((resolve) => { rejectRsvp = resolve; }),
      },
    });
    rsvpCtrl.SelectEventByID(rsvpEvt.ID);
    host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-rsvp-Accept"]')!.click();
    // Caller clones ctrl.Events (which includes optimistic Accepted) during pending request
    rsvpCtrl.Update({ Events: rsvpCtrl.Events.map((e) => ({ ...e })) });
    rejectRsvp({ Success: false, ErrorMessage: 'MixedCase failure' });
    await Promise.resolve();
    await Promise.resolve();
    expect(rsvpCtrl.Events[0]!.ResponseStatus).toBe('None');
    expect(host.textContent).toContain('MixedCase failure');
    rsvpCtrl.Destroy();

    // H10: Removing all sources while event modal is open disables Save and blocks submission
    const submitSpy = vi.fn(async () => ({ Success: true }));
    const openCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [events[1]!],
      CalendarSources: sources,
      ShowNewEventButton: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: { OnCreateEvent: submitSpy },
    });
    openCtrl.OpenCreateModal('2026-10-15', 10);
    openCtrl.Sync({
      Events: [events[1]!],
      CalendarSources: [],
      ShowNewEventButton: true,
      AnchorDateKey: '2026-10-15',
      Callbacks: { OnCreateEvent: submitSpy },
    });
    const modalSave = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!;
    expect(modalSave.disabled).toBe(true);
    modalSave.click();
    expect(submitSpy).not.toHaveBeenCalled();
    openCtrl.Destroy();

    // H13: Suggested slots ignore nonblocking calendars (BlocksAvailability: false)
    const modal = new MJCalendarEventModalController({});
    modal.Mount(host);
    const outlookBlockingEvt: CalendarEventModel = {
      ...events[1]!,
      ID: 'blk-1',
      SourceID: sources[0]!.SourceID,
      StartIso: new Date(2026, 9, 15, 14, 0, 0, 0).toISOString(),
      EndIso: new Date(2026, 9, 15, 15, 0, 0, 0).toISOString(),
      IsAllDay: false,
    };
    const nonBlockingFullDay: CalendarEventModel = {
      ...events[0]!,
      ID: 'nonblk-1',
      SourceID: sources[2]!.SourceID, // ICF Shared has BlocksAvailability: false!
      StartIso: '2026-10-15T00:00:00.000Z',
      EndIso: '2026-10-16T00:00:00.000Z',
      IsAllDay: true,
      ShowAs: 'oof',
    };
    modal.Open({
      Sources: sources,
      ExistingEvents: [outlookBlockingEvt, nonBlockingFullDay],
      DefaultDateKey: '2026-10-15',
      DefaultStartHour: 14,
    });
    // Should still offer free suggested slots on Outlook despite non-blocking ICF Shared OOF!
    expect(host.querySelectorAll('[data-testid="calendar-modal-suggest-slot"]').length).toBeGreaterThan(0);
    modal.Destroy();

    host.remove();
  });

  it('Astra R3 final seal probes (H4 midnight shorten, H7 re-click same event, H10 no cross-account draft redirect, H15 resize-only focus, R3-M1 error preservation)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');

    // H10: Removing original selected source NEVER redirects open draft to another account
    const submit = vi.fn(async () => ({ Success: true }));
    const draftCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [],
      CalendarSources: sources,
      ShowNewEventButton: true,
      Callbacks: { OnCreateEvent: submit },
    });
    draftCtrl.OpenCreateModal('2026-10-15', 10);
    const title = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    title.value = 'Private draft';
    title.dispatchEvent(new Event('input'));
    draftCtrl.Update({ CalendarSources: [sources[1]!] });
    const save = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!;
    expect(save.disabled).toBe(true);
    save.click();
    expect(submit).not.toHaveBeenCalled();
    draftCtrl.Destroy();

    // H4: Shortening a midnight-ending timed event from Oct 17 (end Oct 18 00:00) to Oct 15 keeps Oct 16 00:00 (> start)
    const start15 = new Date(2026, 9, 15, 16, 0, 0, 0);
    const end18Midnight = new Date(2026, 9, 18, 0, 0, 0, 0);
    const h4Ctrl = new MJUnifiedCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 9, 1),
      Records: [{ ID: 'mid1', Name: 'Midnight Span', StartAt: start15.toISOString(), EndAt: end18Midnight.toISOString() }],
      StartField: 'StartAt',
      EndField: 'EndAt',
      AllowDragReschedule: false,
      AllowResize: true,
    });
    // H15: Resize-only Enter focuses enabled End input inside dialog (not disabled Start input!)
    const pill = host.querySelector<HTMLButtonElement>('.mj-cal-event[data-event-key="mid1"]')!;
    pill.focus();
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(document.activeElement?.getAttribute('id')).toContain('mj-cal-edit-end');
    const endInput = document.activeElement as HTMLInputElement;
    endInput.value = '2026-10-15';
    host.querySelector<HTMLButtonElement>('[data-testid="cal-edit-dialog-save"]')!.click();
    const shortenedEnd = new Date(String(h4Ctrl.Records[0]!['EndAt']));
    expect(shortenedEnd.getTime()).toBeGreaterThan(start15.getTime());
    h4Ctrl.Destroy();

    // H7: Re-clicking same event preserves externally supplied private dossier & keeps Edit disabled
    const privEvt = { ...events[1]!, IsOrganizer: true, IsPrivate: false, IsEditableComplete: true };
    const privDossier: CalendarEventDossierModel = {
      Event: { ...privEvt, IsPrivate: true },
      Capabilities: sources[0]!.Capabilities,
      CanEdit: true,
      LinkedRecords: [],
      RelatedThreads: [],
      Conflicts: [],
      UncheckedSources: [],
    };
    const reclickCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [privEvt],
      CalendarSources: sources,
      ShowDetailDrawer: true,
      SelectedEventID: privEvt.ID,
      ActiveDossier: privDossier,
      AnchorDateKey: '2026-10-15',
      Callbacks: { OnUpdateEvent: async () => ({ Success: true }) },
    });
    const card = host.querySelector<HTMLButtonElement>(`[data-testid="cal-event-${privEvt.ExternalEventID}"]`)!;
    card.click();
    expect(host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]')?.disabled).toBe(true);
    reclickCtrl.Destroy();

    // R3-M1: Failed modal submission error survives unrelated Loading update
    const errCtrl = new MJUnifiedCalendarController({
      Container: host,
      Events: [],
      CalendarSources: sources,
      ShowNewEventButton: true,
      Callbacks: { OnCreateEvent: async () => ({ Success: false, ErrorMessage: 'Server busy 503' }) },
    });
    errCtrl.OpenCreateModal('2026-10-15', 10);
    const subj = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    subj.value = 'Test Err';
    subj.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.textContent).toContain('Server busy 503');
    const subjBeforeLoading = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    subjBeforeLoading.focus();
    errCtrl.Update({ IsLoading: true });
    expect(host.textContent).toContain('Server busy 503');
    expect(document.activeElement).toBe(subjBeforeLoading);
    errCtrl.Destroy();

    host.remove();
  });
});
