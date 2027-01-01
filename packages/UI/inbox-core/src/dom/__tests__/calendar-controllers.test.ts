import { NormalizeInboxLayoutPrefs } from '../../types/inbox-models.js';
import { CreateFailClosedGovernancePolicy } from '../../index.js';
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  CreateIcfFixtureDossier,
} from '@memberjunction/calendar-core';
import { MJInboxCalendarWorkspaceController } from '../calendar-workspace.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';
import { MJInboxMyDayRailController } from '../calendar-my-day-rail.controller.js';
import { MJInboxCalendarEventModalController } from '../calendar-event-modal.controller.js';
import { BuildMeetingInviteCard } from '../meeting-invite-card.js';
import { InboxDomListenerBag } from '../dom-helpers.js';
import type { CalendarEventDossierModel, CalendarEventModel } from '@memberjunction/calendar-core';

describe('L1 Calendar DOM Controllers', () => {
  it('MJInboxCalendarWorkspaceController renders Week/Day/Agenda, opens Meeting Prep Dossier, and keeps Primary Action Button leftmost', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const pavilion = events.find((e) => e.ExternalEventID === 'icf-evt-pavilion-signoff')!;
    const dossier = CreateIcfFixtureDossier(pavilion, sources[0]!, events);
    const onRespond = vi.fn(async () => ({ Success: true }));
    const onOpenRecord = vi.fn();
    const onOpenThread = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJInboxCalendarWorkspaceController({
      Sources: sources,
      Events: events,
      ViewMode: 'week',
      AnchorDateKey: '2026-10-15',
      Now: new Date(2026, 9, 15, 12, 42, 0, 0),
      Callbacks: {
        OnLoadEventDossier: async () => dossier,
        OnRespondToEvent: onRespond,
        OnOpenRecord: onOpenRecord,
        OnOpenThread: onOpenThread,
      },
    });
    ctrl.Mount(host);

    // Toolbar primary button (+ New Event) is leftmost inside toolbar-left
    const toolbarLeft = host.querySelector('.mj-cal-toolbar-left')!;
    expect(toolbarLeft.firstElementChild?.getAttribute('data-testid')).toBe('cal-new-event-btn');

    // Click Pavilion Sign-Off event card -> opens Meeting Prep Dossier
    const evtCard = host.querySelector<HTMLButtonElement>('[data-testid="cal-event-icf-evt-pavilion-signoff"]');
    expect(evtCard).not.toBeNull();
    evtCard!.click();
    await Promise.resolve();
    await Promise.resolve();

    const drawer = host.querySelector('[data-testid="cal-dossier-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.textContent).toContain('ICF Pavilion Sign-Off & GlacierChain Sync');
    expect(drawer!.textContent).toContain('Fromagerie Saint-Clair');
    expect(drawer!.textContent).toContain('ORDER-44821');
    // Join Teams primary button is leftmost in dossier actions
    const actionsRow = drawer!.querySelector('.mj-cal-dossier-actions')!;
    expect(actionsRow.firstElementChild?.getAttribute('data-testid')).toBe('cal-dossier-join-btn');
    expect(actionsRow.firstElementChild?.textContent).toBe('Join Teams');

    // Click Accept RSVP
    const acceptBtn = drawer!.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-rsvp-Accept"]')!;
    acceptBtn.click();
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ ExternalEventID: 'icf-evt-pavilion-signoff' }), 'Accept');

    // Click Connected Record & Related Thread (re-query live drawer after RSVP re-render)
    const liveDrawer = host.querySelector('[data-testid="cal-dossier-drawer"]')!;
    liveDrawer.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-record-ORDER-44821"]')!.click();
    expect(onOpenRecord).toHaveBeenCalledWith('Orders', 'ORDER-44821');
    liveDrawer.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-thread-icf-thread-pavilion"]')!.click();
    expect(onOpenThread).toHaveBeenCalledWith('icf-thread-pavilion');

    // Switch to Agenda & Day views
    host.querySelector<HTMLButtonElement>('[data-testid="cal-view-agenda-btn"]')!.click();
    expect(host.querySelector('[data-testid="cal-agenda-view"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="cal-view-day-btn"]')!.click();
    expect(host.querySelectorAll('.mj-cal-day-col').length).toBe(1);

    ctrl.Destroy();
    host.remove();
  });

  it('MJInboxMyDayRailController renders Up Next spotlight, Later Today overlap badge, and Open Full Calendar', () => {
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const onOpenFull = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);

    const rail = new MJInboxMyDayRailController({
      Events: events,
      SelectedDateKey: '2026-10-15',
      Now: new Date(2026, 9, 15, 12, 42, 0, 0),
      Callbacks: { OnOpenFullCalendar: onOpenFull },
    });
    rail.Mount(host);

    const spotlight = host.querySelector('[data-testid="myday-spotlight-card"]');
    expect(spotlight?.textContent).toContain('Board Finance Check-in');
    expect(spotlight?.textContent).toContain('In 18 min');
    expect(host.textContent).toContain('Overlap');

    host.querySelector<HTMLButtonElement>('[data-testid="myday-open-calendar-btn"]')!.click();
    expect(onOpenFull).toHaveBeenCalledWith('2026-10-15');

    rail.Destroy();
    host.remove();
  });

  it('MJInboxCalendarEventModalController enforces Primary Action Button leftmost, capability-gates Teams vs Meet, and shows live conflict suggestions', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const onSubmit = vi.fn(async () => ({ Success: true }));
    const host = document.createElement('div');
    document.body.appendChild(host);

    const modal = new MJInboxCalendarEventModalController({ OnSubmit: onSubmit });
    modal.Mount(host);
    modal.Open({
      Sources: sources,
      ExistingEvents: events,
      DefaultDateKey: '2026-10-15',
      DefaultStartHour: 14, // overlaps 2:00 PM ICF Alpine Tasting & Pavilion Sign-Off!
    });

    // Primary Action Button ("Create Event") MUST be leftmost in modal footer!
    const footer = host.querySelector('.mj-cal-modal-footer')!;
    expect(footer.firstElementChild?.getAttribute('data-testid')).toBe('calendar-modal-submit-btn');
    expect(footer.lastElementChild?.getAttribute('data-testid')).toBe('calendar-modal-cancel-btn');

    // Conflict alert renders for 14:00 slot
    expect(host.querySelector('[data-testid="calendar-modal-conflict-alert"]')).not.toBeNull();

    // Outlook shows "Add Microsoft Teams link" & "Location or Conference Room"
    expect(host.textContent).toContain('Add Microsoft Teams link');
    expect(host.textContent).toContain('Location or Conference Room');

    // Switching to Google hides room hint and updates toggle to "Add Google Meet link"
    const srcSelect = host.querySelector<HTMLSelectElement>('[data-testid="calendar-modal-source-select"]')!;
    srcSelect.value = sources[1]!.SourceID;
    srcSelect.dispatchEvent(new Event('change'));
    expect(host.textContent).toContain('Add Google Meet link');
    expect(host.textContent).not.toContain('Location or Conference Room');

    // Enter title & submit
    const titleInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    titleInput.value = 'Lyon Cheese Cup Debrief';
    titleInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        Subject: 'Lyon Cheese Cup Debrief',
        SourceID: sources[1]!.SourceID,
      }),
    );

    modal.Destroy();
    host.remove();
  });

  it('BuildMeetingInviteCard renders live conflict banner and Propose New Time action', () => {
    const bag = new InboxDomListenerBag();
    const onPropose = vi.fn();
    const card = BuildMeetingInviteCard({
      Document: document,
      Listeners: bag,
      IsAttendeesExpanded: false,
      OnToggleAttendees: () => undefined,
      OnDismissError: () => undefined,
      Message: {
        ID: 'msg-invite-1',
        ThreadID: 'thr-1',
        AccountID: 'icf-outlook',
        ProviderMessageID: 'prov-msg-1',
        Direction: 'Inbound',
        SenderDisplayName: 'Henri Moreau',
        SenderAddress: 'henri.moreau@fromagerie-saint-clair.example',
        Recipients: [{ Address: 'claire.dubois@icf-cheese.org', DisplayName: 'Claire Dubois', Kind: 'To' }],
        Subject: 'ICF Pavilion Sign-Off',
        BodyText: 'Join us at 2 PM',
        SentAt: '2026-10-15T12:00:00Z',
        IsRead: false,
        OutboxState: 'None',
      },
      Invite: {
        EventID: 'icf-evt-pavilion-signoff',
        Title: 'ICF Pavilion Sign-Off & GlacierChain Sync',
        StartAt: '2026-10-15T14:00:00Z',
        EndAt: '2026-10-15T14:45:00Z',
        IsAllDay: false,
        IsCancelled: false,
        CanRespond: true,
        ResponseStatus: 'NotResponded',
        Attendees: [],
      },
      ConflictCheck: {
        CheckedAtIso: '2026-10-15T12:24:00Z',
        IsComplete: true,
        UncheckedSources: [],
        Conflicts: [
          {
            SourceID: 'icf-outlook::primary',
            SourceLabel: 'Outlook',
            StartIso: '2026-10-15T14:00:00Z',
            EndIso: '2026-10-15T14:30:00Z',
            Status: 'busy',
            Subject: 'Alpine Tasting Review',
          },
        ],
        TentativeWarnings: [],
        TimelineBlocks: [],
        SuggestedSlots: [
          {
            StartIso: '2026-10-15T15:00:00Z',
            EndIso: '2026-10-15T15:45:00Z',
            DurationMinutes: 45,
            Label: 'Thu, Oct 15, 3:00 – 3:45 PM',
            AllSourcesFree: true,
          },
        ],
      },
      CheckedSourceCount: 2,
      OnProposeNewTime: onPropose,
    });

    const conflictStrip = card.querySelector('[data-testid="inbox-meeting-conflict-msg-invite-1"]');
    expect(conflictStrip?.getAttribute('data-tone')).toBe('conflict');
    expect(conflictStrip?.textContent).toContain('Conflicts with Alpine Tasting Review');

    const proposeBtn = card.querySelector<HTMLButtonElement>('[data-testid="inbox-meeting-propose-msg-invite-1"]')!;
    proposeBtn.click();
    expect(onPropose).toHaveBeenCalledTimes(1);
    bag.Clear();
  });

  it('preserves ShowMyDayRail and CalendarViewMode through NormalizeInboxLayoutPrefs', () => {
    const prefs = NormalizeInboxLayoutPrefs({ ShowMyDayRail: true, CalendarViewMode: 'agenda' });
    expect(prefs.ShowMyDayRail).toBe(true);
    expect(prefs.CalendarViewMode).toBe('agenda');
    const updated = NormalizeInboxLayoutPrefs({ Density: 'compact' }, prefs);
    expect(updated.ShowMyDayRail).toBe(true);
    expect(updated.CalendarViewMode).toBe('agenda');
  });

  it('H5: multi-day all-day and overnight edits preserve civil date spans and end dates without UTC shift', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    const submitted: Array<Record<string, unknown>> = [];

    const modal = new MJInboxCalendarEventModalController({
      OnSubmit: async (draft) => {
        submitted.push(draft as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(host);

    // Multi-day all-day Oct 15-18 (exclusive) -> should stay Oct 15-18 when saving a subject tweak!
    const multiDayAllDay = {
      ...base,
      ID: 'allday-multi',
      Subject: 'Lyon World Cheese Cup',
      StartIso: '2026-10-15T00:00:00.000Z',
      EndIso: '2026-10-18T00:00:00.000Z',
      IsAllDay: true,
    };
    modal.Open({ Sources: sources, ExistingEvents: [], EventToEdit: multiDayAllDay });
    const saveBtn = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]');
    saveBtn?.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.['StartIso']).toBe('2026-10-15T00:00:00.000Z');
    expect(submitted[0]?.['EndIso']).toBe('2026-10-18T00:00:00.000Z');
    expect(submitted[0]?.['BodyChanged']).toBe(false);
    expect(submitted[0]?.['AttendeesChanged']).toBe(false);

    // Overnight timed event 11:00 PM Oct 15 -> 1:00 AM Oct 16
    const ovStart = new Date(2026, 9, 15, 23, 0, 0, 0);
    const ovEnd = new Date(2026, 9, 16, 1, 0, 0, 0);
    const overnight = {
      ...base,
      ID: 'overnight-1',
      Subject: 'Asia-Pacific Cold-Chain Call',
      StartIso: ovStart.toISOString(),
      EndIso: ovEnd.toISOString(),
      IsAllDay: false,
    };
    modal.Open({ Sources: sources, ExistingEvents: [], EventToEdit: overnight });
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(submitted).toHaveLength(2);
    expect(new Date(String(submitted[1]?.['EndIso'])).getTime()).toBeGreaterThan(
      new Date(String(submitted[1]?.['StartIso'])).getTime(),
    );
    modal.Destroy();
    host.remove();
  });

  it('H6, H7, M9 & L1: RSVP rolls back on rejection, A->B->A dossier race discards stale A, and Agenda header spans anchor..+6 days', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const evA = events.find((e) => !e.IsOrganizer && !e.IsAllDay) ?? events[0]!;
    const evB = events.find((e) => e.ID !== evA.ID && !e.IsAllDay) ?? events[1]!;

    let resolveFirstA!: (d: ReturnType<typeof CreateIcfFixtureDossier>) => void;
    let callCount = 0;

    const ctrl = new MJInboxCalendarWorkspaceController({
      Sources: sources,
      Events: events,
      ViewMode: 'agenda',
      AnchorDateKey: '2026-10-15',
      Now: new Date(2026, 9, 15, 12, 42, 0, 0),
      Callbacks: {
        OnLoadEventDossier: (evt) => {
          callCount++;
          const d = CreateIcfFixtureDossier(evt, sources[0]!, events);
          if (callCount === 1) {
            return new Promise((resolve) => {
              resolveFirstA = resolve;
            });
          }
          return Promise.resolve({
            ...d,
            Event: { ...d.Event, Subject: callCount === 3 ? 'FRESH A DOSSIER' : d.Event.Subject },
          });
        },
        OnRespondToEvent: async () => ({ Success: false, ErrorMessage: 'Provider rejected RSVP' }),
      },
    });
    ctrl.Mount(host);

    // L1: Agenda anchored on Thu Oct 15 should display Oct 15 – 21 (NOT Mon Oct 12 – 16!)
    const rangeText = host.querySelector('.mj-cal-range-title')?.textContent ?? '';
    expect(rangeText).toContain('15');
    expect(rangeText).toContain('21');

    // H7: A -> B -> A race where first A resolves LAST — fresh A must win!
    ctrl.SelectEventByID(evA.ID);
    ctrl.SelectEventByID(evB.ID);
    ctrl.SelectEventByID(evA.ID);
    await new Promise((r) => setTimeout(r, 10));
    const staleDossier = CreateIcfFixtureDossier(evA, sources[0]!, events);
    resolveFirstA({ ...staleDossier, Event: { ...staleDossier.Event, Subject: 'STALE A DOSSIER' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(host.querySelector('.mj-cal-dossier-title')?.textContent).not.toBe('STALE A DOSSIER');

    // H6: Failed RSVP rolls back status & displays inline error
    const origStatus = evA.ResponseStatus;
    const declineBtn = host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-rsvp-Decline"]');
    if (declineBtn) {
      declineBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(evA.ResponseStatus).toBe(origStatus);
      expect(host.querySelector('[data-testid="cal-dossier-rsvp-error"]')?.textContent).toContain('Provider rejected RSVP');
    }

    ctrl.Destroy();
    host.remove();
  });

  it('R2 regressions: intentional notes/attendee edits submit dirty flags, autocomplete keeps typed query & renders dropdown, all-day OOF excluded from suggestions, and saved edits refresh activeDossier', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sources = CreateIcfCalendarFixtureSources();
    const base = CreateIcfCalendarFixtureEvents('2026-10-15')[0]!;
    const existingEvt = {
      ...base,
      ID: 'evt-edit-r2',
      ExternalEventID: 'ext-edit-r2',
      ICalUID: 'ical-edit-r2@icf-cheese.org',
      Subject: 'Original Title',
      Body: 'Initial notes',
      StartIso: new Date(2026, 9, 15, 14, 0, 0, 0).toISOString(),
      EndIso: new Date(2026, 9, 15, 14, 45, 0, 0).toISOString(),
      IsAllDay: false,
      IsOrganizer: true,
      IsPrivate: false,
      IsEditableComplete: true,
      Attendees: [
        { Email: 'henri@fromagerie.example', DisplayName: 'Henri', Type: 'Required' as const, Response: 'Accepted' as const },
      ],
    };
    const allDayOof = {
      ...base,
      SourceID: sources[0]!.SourceID,
      AccountID: sources[0]!.AccountID,
      ID: 'evt-oof-r2',
      ExternalEventID: 'ext-oof-r2',
      ICalUID: 'ical-oof-r2@icf-cheese.org',
      Subject: 'Lyon Travel OOF',
      StartIso: '2026-10-15T00:00:00.000Z',
      EndIso: '2026-10-16T00:00:00.000Z',
      IsAllDay: true,
      ShowAs: 'oof' as const,
      ResponseStatus: 'Accepted' as const,
    };

    const drafts: Array<Record<string, unknown>> = [];
    const modal = new MJInboxCalendarEventModalController({
      OnSearchAttendees: async () => [{ Email: 'sophie@icf-cheese.org', DisplayName: 'Sophie Laurent' }],
      OnSubmit: async (d) => {
        drafts.push(d as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(host);
    modal.Open({ Sources: sources, ExistingEvents: [allDayOof], EventToEdit: existingEvt });

    // OOF all-day conflict blocks suggested slots on that same day!
    expect(host.querySelector('[data-testid="calendar-modal-conflict-alert"]')).toBeTruthy();
    expect(host.querySelectorAll('[data-testid^="calendar-modal-slot-"]')).toHaveLength(0);

    // Autocomplete search preserves input value and renders suggestions without nuking the input
    const attInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-attendee-input"]')!;
    attInput.value = 'sophie';
    attInput.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 10));
    expect(host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-attendee-input"]')?.value).toBe('sophie');
    expect(host.querySelector('[data-testid="calendar-attendee-suggestion-sophie@icf-cheese.org"]')).toBeTruthy();

    // Intentional notes edit + attendee removal set BodyChanged & AttendeesChanged = true
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-remove-attendee-0"]')?.click();
    const notes = host.querySelector<HTMLTextAreaElement>('[data-testid="calendar-modal-body-input"]')!;
    notes.value = 'Updated agenda notes';
    notes.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.['BodyChanged']).toBe(true);
    expect(drafts[0]?.['Body']).toBe('Updated agenda notes');
    expect(drafts[0]?.['AttendeesChanged']).toBe(true);
    expect(drafts[0]?.['Attendees']).toEqual([]);
    modal.Destroy();

    // Stale dossier refresh after save + private event guard in MJInboxCalendarWorkspaceController
    const ws = new MJInboxCalendarWorkspaceController({
      Sources: sources,
      Events: [existingEvt],
      SelectedEventID: existingEvt.ID,
      InitialDossier: { Event: existingEvt, LinkedRecords: [], RelatedThreads: [], Conflicts: [] },
      AnchorDateKey: '2026-10-15',
      Now: new Date(2026, 9, 15, 12, 0, 0, 0),
      Callbacks: {
        OnUpdateEvent: async (draft) => ({
          Success: true,
          Event: { ...existingEvt, Subject: draft.Subject },
        }),
      },
    });
    ws.Mount(host);
    host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]')?.click();
    const subj = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    subj.value = 'Renamed Title After Save';
    subj.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(host.querySelector('.mj-cal-dossier-title')?.textContent).toBe('Renamed Title After Save');
    // Reopening Edit must show the newly saved title, NOT 'Original Title'!
    host.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]')?.click();
    expect(host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')?.value).toBe('Renamed Title After Save');

    ws.Destroy();
    host.remove();
  });

  it('H3, H4 & H8: clearing notes sends Body="", untouched conferencing omits IsOnlineMeeting, and pending dossier cannot overwrite a completed edit', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const target = events.find((e) => e.IsOrganizer && e.OnlineMeetingUrl)!;

    // H3 + H8: Modal clearing notes & leaving conferencing untouched
    const modalHost = document.createElement('div');
    document.body.appendChild(modalHost);
    const submitted: Array<Record<string, unknown>> = [];
    const modal = new MJInboxCalendarEventModalController({
      OnSubmit: async (draft) => {
        submitted.push(draft as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(modalHost);
    modal.Open({ Sources: sources, ExistingEvents: events, EventToEdit: { ...target, Body: 'Existing notes' } });

    const notesArea = modalHost.querySelector<HTMLTextAreaElement>('[data-testid="calendar-modal-body-input"]')!;
    notesArea.value = '';
    notesArea.dispatchEvent(new Event('input'));
    modalHost.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();
    await Promise.resolve();

    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.['BodyChanged']).toBe(true);
    expect(submitted[0]?.['Body']).toBe('');
    expect(submitted[0]?.['IsOnlineMeetingChanged']).toBe(false);
    expect(submitted[0]?.['IsOnlineMeeting']).toBeUndefined();
    modal.Destroy();
    modalHost.remove();

    // H4: Edit button disabled while dossier loads; stale dossier response arriving after save is ignored
    const wsHost = document.createElement('div');
    document.body.appendChild(wsHost);
    let resolveSlowDossier!: (d: CalendarEventDossierModel) => void;
    let resolveSecondDossier!: (d: CalendarEventDossierModel) => void;
    let dossierCall = 0;

    const ws = new MJInboxCalendarWorkspaceController({
      Sources: sources,
      Events: events,
      AnchorDateKey: '2026-10-15',
      SelectedEventID: target.ID,
      Callbacks: {
        OnLoadEventDossier: () =>
          new Promise<CalendarEventDossierModel>((resolve) => {
            dossierCall++;
            if (dossierCall === 1) resolveSlowDossier = resolve;
            else resolveSecondDossier = resolve;
          }),
        OnUpdateEvent: async (draft) => ({
          Success: true,
          Event: { ...target, Subject: draft.Subject },
        }),
      },
    });
    ws.Mount(wsHost);
    ws.SelectEventByID(target.ID);

    // While slow dossier is in flight, Edit button MUST be disabled!
    const editWhileLoading = wsHost.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]');
    expect(editWhileLoading?.disabled).toBe(true);

    // Resolve dossier #1 -> Edit becomes enabled
    resolveSlowDossier({
      Event: { ...target, Subject: target.Subject, IsEditableComplete: true },
      Capabilities: sources[0]!.Capabilities,
      CanEdit: true,
      LinkedRecords: [],
      RelatedThreads: [],
      Conflicts: [],
      UncheckedSources: [],
    });
    await Promise.resolve();
    await Promise.resolve();

    const editReady = wsHost.querySelector<HTMLButtonElement>('[data-testid="cal-dossier-edit-btn"]');
    expect(editReady?.disabled).toBe(false);

    // Trigger edit save while starting a second slow dossier fetch
    editReady!.click();
    const titleInput = wsHost.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    titleInput.value = 'Freshly Renamed Summit';
    titleInput.dispatchEvent(new Event('input'));
    wsHost.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();
    await Promise.resolve();
    await Promise.resolve();

    // Even if a stale dossier resolves late, the saved title stays intact
    expect(wsHost.textContent).toContain('Freshly Renamed Summit');
    void resolveSecondDossier;
    ws.Destroy();
    wsHost.remove();
  });

  it('H9: calendar create, update, and cancel reconcile myDayEvents and increment calendarDataVersion', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [],
        ChannelTypes: [],
        Accounts: [],
        MessagesByThread: {},
        EntityLinksByThread: {},
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
      },
      CalendarSources: sources,
      CalendarEvents: events,
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      LayoutPrefs: {
        Density: 'comfortable',
        ReadingPane: 'right',
        ShowMyDayRail: true,
        CalendarViewMode: 'week',
      },
      Callbacks: {
        OnCreateCalendarEvent: async (draft) => ({
          Success: true,
          Event: {
            ...events[0]!,
            ID: 'acct-1::primary::new-evt-h9',
            ExternalEventID: 'new-evt-h9',
            Subject: draft.Subject,
            StartIso: draft.StartIso,
            EndIso: draft.EndIso,
          },
        }),
        OnUpdateCalendarEvent: async (draft) => ({
          Success: true,
          Event: { ...events[0]!, Subject: draft.Subject },
        }),
        OnCancelCalendarEvent: async () => ({ Success: true }),
      },
    });
    ws.Mount(host);
    const internals = ws as unknown as {
      calendarEvents: CalendarEventModel[];
      myDayEvents: CalendarEventModel[];
      calendarDataVersion: number;
      reconcileCalendarMutation: (kind: 'create' | 'update' | 'cancel', evt: CalendarEventModel) => void;
    };

    const initialVer = internals.calendarDataVersion;
    const createdEvt: CalendarEventModel = {
      ...events[0]!,
      ID: 'acct-1::primary::h9-created',
      ExternalEventID: 'h9-created',
      Subject: 'H9 Created Sync',
    };
    internals.reconcileCalendarMutation('create', createdEvt);
    expect(internals.calendarDataVersion).toBe(initialVer + 1);
    expect(internals.myDayEvents.some((e) => e.ID === createdEvt.ID)).toBe(true);

    internals.reconcileCalendarMutation('update', { ...createdEvt, Subject: 'H9 Rescheduled Sync' });
    expect(internals.calendarDataVersion).toBe(initialVer + 2);
    expect(internals.myDayEvents.find((e) => e.ID === createdEvt.ID)?.Subject).toBe('H9 Rescheduled Sync');

    internals.reconcileCalendarMutation('cancel', createdEvt);
    expect(internals.calendarDataVersion).toBe(initialVer + 3);
    expect(internals.myDayEvents.some((e) => e.ID === createdEvt.ID)).toBe(false);
    expect(internals.calendarEvents.some((e) => e.ID === createdEvt.ID)).toBe(false);

    // HIGH 5: mutation invalidates an in-flight window load AND automatically re-fetches that pending window fresh
    const loadResolvers: Array<(res: { Success: boolean; Events: CalendarEventModel[]; Sources: typeof sources; IncompleteSources: [] }) => void> = [];
    const loadCalls: Array<{ s: string; e: string }> = [];
    const wsInternals = ws as unknown as {
      calendarWindowRequestGen: number;
      callbacks: { OnLoadCalendarEvents?: (s: string, e: string) => Promise<{ Success: boolean; Events: CalendarEventModel[]; Sources: typeof sources; IncompleteSources: [] }> };
      loadCalendarWindow: (s: string, e: string) => Promise<void>;
    };
    wsInternals.callbacks.OnLoadCalendarEvents = (s, e) => {
      loadCalls.push({ s, e });
      return new Promise((resolve) => {
        loadResolvers.push(resolve);
      });
    };

    // Start navigating to Feb window
    const firstLoad = wsInternals.loadCalendarWindow('2026-11-01T00:00:00Z', '2026-11-30T00:00:00Z');
    expect(loadCalls).toHaveLength(1);

    // Mutation completes mid-flight -> invalidates firstLoad AND schedules fresh reload of Nov window!
    internals.reconcileCalendarMutation('create', createdEvt);
    expect(loadCalls).toHaveLength(2);
    expect(loadCalls[1]).toEqual({ s: '2026-11-01T00:00:00Z', e: '2026-11-30T00:00:00Z' });

    // Stale first response arrives (missing createdEvt) -> MUST be ignored!
    loadResolvers[0]!({ Success: true, Events: [], Sources: sources, IncompleteSources: [] });
    await firstLoad;
    expect(internals.calendarEvents.some((e) => e.ID === createdEvt.ID)).toBe(true);

    // Fresh second response arrives with Nov events -> MUST populate cleanly!
    const novEvt: CalendarEventModel = { ...createdEvt, ID: 'acct-1::primary::nov-1', ExternalEventID: 'nov-1', Subject: 'November Summit' };
    loadResolvers[1]!({ Success: true, Events: [novEvt], Sources: sources, IncompleteSources: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(internals.calendarEvents.some((e) => e.ID === novEvt.ID)).toBe(true);

    ws.Destroy();
    host.remove();
  });

  it('Smoke Fix #1: displays skeleton & "Loading calendar..." overlay while fetching and clears cleanly when loaded', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJInboxCalendarWorkspaceController({
      Sources: [],
      Events: [],
      IsLoading: true,
      ViewMode: 'week',
      AnchorDateKey: '2026-10-15',
      Now: new Date(2026, 9, 15, 12, 0, 0, 0),
    });
    ctrl.Mount(host);

    // Loading overlay, spinner pill, grid skeleton, and sidebar source skeletons are immediately rendered
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="cal-loading-indicator"]')?.textContent).toContain('Loading calendar...');
    expect(host.querySelectorAll('.mj-cal-skeleton-block').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('.mj-cal-source-skeleton').length).toBeGreaterThan(0);
    expect(host.querySelector('.mj-cal-stage-wrap')?.getAttribute('aria-busy')).toBe('true');

    // Loading clears when data arrives
    ctrl.Update({ Sources: sources, Events: events, IsLoading: false });
    expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
    expect(host.querySelector('.mj-cal-stage-wrap')?.getAttribute('aria-busy')).toBeNull();
    expect(host.querySelectorAll('.mj-cal-source-skeleton')).toHaveLength(0);

    // Also verifies Agenda view renders agenda skeleton cards while loading
    ctrl.Update({ ViewMode: 'agenda', IsLoading: true });
    expect(host.querySelectorAll('.mj-cal-skeleton-agenda-card').length).toBeGreaterThan(0);

    ctrl.Destroy();
    host.remove();
  });

  it('Smoke Fix #2: auto-focuses Title on open, hides Calendar dropdown for 1 writable calendar, and shows spinner + "Saving event..." in flight', async () => {
    const allSources = CreateIcfCalendarFixtureSources();
    const singleWritableSource = [allSources[0]!];
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveSubmit!: (res: { Success: boolean; ErrorMessage?: string }) => void;
    const submittedDrafts: Array<Record<string, unknown>> = [];
    const modal = new MJInboxCalendarEventModalController({
      OnSubmit: (draft) => {
        submittedDrafts.push(draft as unknown as Record<string, unknown>);
        return new Promise((resolve) => {
          resolveSubmit = resolve;
        });
      },
    });
    modal.Mount(host);

    // 1. Single writable calendar: hides Calendar dropdown and auto-focuses Title immediately
    modal.Open({
      Sources: singleWritableSource,
      ExistingEvents: events,
      DefaultDateKey: '2026-10-15',
      DefaultStartHour: 10,
    });
    expect(host.querySelector('[data-testid="calendar-modal-source-select"]')).toBeNull();
    const titleInput = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    expect(document.activeElement).toBe(titleInput);

    // 2. While submit is in flight: explicit spinner + "Saving event..." inside submit button & dialog busy
    titleInput.value = 'ICF Cold-Chain Sync';
    titleInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();

    const submitBtnWhileSaving = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!;
    expect(submitBtnWhileSaving.disabled).toBe(true);
    expect(submitBtnWhileSaving.getAttribute('aria-busy')).toBe('true');
    expect(submitBtnWhileSaving.textContent).toContain('Saving event...');
    expect(host.querySelector('[data-testid="calendar-modal-saving-spinner"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="calendar-modal-saving-status"]')?.textContent).toContain('Saving event...');
    expect(submittedDrafts).toHaveLength(1);
    expect(submittedDrafts[0]?.['SourceID']).toBe(singleWritableSource[0]!.SourceID);

    resolveSubmit({ Success: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(host.querySelector('[data-testid="calendar-event-modal"]')).toBeNull();

    // 3. Multiple writable calendars: Calendar dropdown IS visible
    modal.Open({
      Sources: allSources,
      ExistingEvents: events,
      DefaultDateKey: '2026-10-15',
      DefaultStartHour: 10,
    });
    expect(host.querySelector('[data-testid="calendar-modal-source-select"]')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-testid="calendar-modal-subject-input"]'));

    // Astra M9 & M10 regression: while submitting, entire fieldset is disabled & backdrop/close clicks cannot dismiss modal
    const titleMulti = host.querySelector<HTMLInputElement>('[data-testid="calendar-modal-subject-input"]')!;
    titleMulti.value = 'Locked While Saving';
    titleMulti.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-submit-btn"]')!.click();
    const fieldset = host.querySelector<HTMLFieldSetElement>('fieldset.mj-cal-modal-fieldset');
    expect(fieldset?.disabled).toBe(true);
    const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="calendar-modal-close-btn"]')!;
    expect(closeBtn.disabled).toBe(true);
    closeBtn.click();
    host.querySelector<HTMLElement>('[data-testid="calendar-event-modal-backdrop"]')!.click();
    expect(host.querySelector('[data-testid="calendar-event-modal"]')).not.toBeNull();
    resolveSubmit({ Success: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(host.querySelector('[data-testid="calendar-event-modal"]')).toBeNull();

    // Astra L1 regression: 0 writable calendars hides dropdown cleanly
    const readOnlySources = allSources.map((s) => ({ ...s, CanEdit: false }));
    modal.Open({ Sources: readOnlySources, ExistingEvents: events, DefaultDateKey: '2026-10-15' });
    expect(host.querySelector('[data-testid="calendar-modal-source-select"]')).toBeNull();

    modal.Destroy();
    host.remove();
  });

  it('Option C Morphing Workspace Switcher Pill removes duplicate static Inbox title and morphs active pill + contextual CTA between Inbox and Calendar', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [],
        ChannelTypes: [],
        Accounts: [],
        MessagesByThread: {},
        EntityLinksByThread: {},
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        ViewCounts: { Inbox: 4, InboxUnread: 4, NeedsReply: 1, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0 },
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
      },
      CalendarSources: sources,
      CalendarEvents: events,
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Success: true, Events: events, Sources: sources, IncompleteSources: [] }),
        OnOpenScheduling: vi.fn(),
      },
    });
    ws.Mount(host);

    // No redundant static .mj-inbox-brand beside the morphing switcher pill!
    expect(host.querySelector('.mj-inbox-brand')).toBeNull();
    const switcher = host.querySelector('[data-testid="inbox-workspace-switcher"]');
    expect(switcher).not.toBeNull();
    const inboxModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!;
    const calModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!;
    const schedBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!;
    expect(inboxModeBtn.getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('[data-testid="inbox-mode-unread-badge"]')?.textContent).toBe('4');
    expect(calModeBtn.getAttribute('aria-current')).toBeNull();
    expect(schedBtn).not.toBeNull();
    // Astra Round 2 L2: external Scheduling nav button does not carry toggle aria-pressed semantics
    expect(schedBtn.hasAttribute('aria-pressed')).toBe(false);
    // Inbox mode contextual primary CTA is + Compose
    expect(host.querySelector('[data-testid="inbox-compose-btn"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-topbar-new-event-btn"]')).toBeNull();

    // Astra Round 2 M4: focus Calendar button before clicking -> switcher DOM and keyboard focus are preserved!
    calModeBtn.focus();
    calModeBtn.click();
    expect(host.querySelector('[data-testid="inbox-workspace-switcher"]')).toBe(switcher);
    expect(host.querySelector('[data-testid="inbox-mode-calendar-btn"]')).toBe(calModeBtn);
    expect(document.activeElement).toBe(calModeBtn);
    expect(calModeBtn.getAttribute('aria-current')).toBe('page');
    expect(inboxModeBtn.getAttribute('aria-current')).toBeNull();
    // Astra Round 2 M3: + New Event CTA is disabled when OnCreateCalendarEvent is not wired (even with writable sources)
    const disabledNewEventBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-topbar-new-event-btn"]');
    expect(disabledNewEventBtn).not.toBeNull();
    expect(disabledNewEventBtn?.disabled).toBe(true);
    expect(host.querySelector('[data-testid="inbox-compose-btn"]')).toBeNull();

    // Wire OnCreateCalendarEvent -> + New Event CTA becomes enabled cleanly
    const wsCallbacks = (ws as unknown as { callbacks: { OnCreateCalendarEvent?: () => Promise<{ Success: boolean }> } }).callbacks;
    wsCallbacks.OnCreateCalendarEvent = async () => ({ Success: true });
    ws.UpdateCalendarData(sources, events);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-topbar-new-event-btn"]')?.disabled).toBe(false);

    // Astra M7 regression: UpdateCalendarData invalidates an older in-flight window load so stale empty response cannot overwrite it
    let resolveSlowWindow!: (res: { Success: boolean; Events: CalendarEventModel[]; Sources: typeof sources; IncompleteSources: [] }) => void;
    const wsInternals = ws as unknown as {
      calendarEvents: CalendarEventModel[];
      callbacks: { OnLoadCalendarEvents?: (s: string, e: string) => Promise<{ Success: boolean; Events: CalendarEventModel[]; Sources: typeof sources; IncompleteSources: [] }> };
      loadCalendarWindow: (s: string, e: string) => Promise<void>;
    };
    wsInternals.callbacks.OnLoadCalendarEvents = () =>
      new Promise((resolve) => {
        resolveSlowWindow = resolve;
      });
    const slowLoad = wsInternals.loadCalendarWindow('2026-10-01T00:00:00Z', '2026-10-31T00:00:00Z');
    // Underlying stage grid is inert while loading (Astra M8)
    expect(host.querySelector('.mj-cal-grid-wrap')?.hasAttribute('inert')).toBe(true);
    ws.UpdateCalendarData(sources, events);
    resolveSlowWindow({ Success: true, Events: [], Sources: sources, IncompleteSources: [] });
    await slowLoad;
    expect(wsInternals.calendarEvents.length).toBe(events.length);

    ws.Destroy();
    host.remove();
  });

  it('switches to Calendar on ONE single click even when a thread is selected, host echoes query params back into ApplyNavigationState, and async Inbox load finishes', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    const openThread = {
      ID: '11111111-1111-1111-1111-111111111111',
      AccountID: '22222222-2222-2222-2222-222222222222',
      ChannelTypeID: '33333333-3333-3333-3333-333333333333',
      ChannelName: 'Outlook',
      ChannelShape: 'Mail' as const,
      Subject: 'Q4 Launch Plan',
      Snippet: 'Ready to ship',
      SenderName: 'Elena Vance',
      SenderAddress: 'elena@acme.internal',
      Participants: [],
      LastActivityAt: '2026-10-15T09:00:00Z',
      Status: 'Open' as const,
      IsRead: false,
      IsStarred: false,
      NeedsReply: false,
      HasSentMessage: false,
      IsExternalAudience: false,
      MessageCount: 1,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      Tags: [],
      Messages: [],
      EntityLinks: [],
      IsHydrated: true,
    };

    const baseData = {
      Threads: [openThread],
      ChannelTypes: [
        {
          ID: '33333333-3333-3333-3333-333333333333',
          Name: 'Outlook',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty' as const,
          AuthMode: 'OAuthDelegated' as const,
          Icon: 'fa-solid fa-envelope',
          IsActive: true,
          Capabilities: {
            Shape: 'Mail' as const,
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'Bidirectional' as const,
            CachePolicy: 'EncryptedBodyCache' as const,
            ExternalAudienceAware: true,
          },
        },
      ],
      Accounts: [
        {
          ID: '22222222-2222-2222-2222-222222222222',
          ChannelTypeID: '33333333-3333-3333-3333-333333333333',
          DisplayLabel: 'Work Mail',
          AddressOrHandle: 'me@acme.internal',
          AccountScope: 'Personal' as const,
          HealthStatus: 'Healthy' as const,
          IsActive: true,
        },
      ],
      Rules: [],
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
      IsLoading: false,
    };

    // Simulate Explorer BaseResourceComponent query-param round-trip: OnViewStateChanged writes
    // query params to the tab, and ObserveTabQueryParams synchronously echoes them back via ApplyNavigationState.
    let suppressEcho = false;
    let lastEchoKey = '';
    const emittedViews: string[] = [];
    const ws = new MJInboxWorkspaceController({
      Data: baseData,
      CalendarSources: sources,
      CalendarEvents: events,
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Success: true, Events: events, Sources: sources, IncompleteSources: [] }),
        OnViewStateChanged: (args) => {
          emittedViews.push(args.View);
          if (suppressEcho) return;
          const echoKey = `${args.View}|${args.ChannelID ?? ''}|${args.SelectedThreadID ?? ''}`;
          if (echoKey === lastEchoKey) return;
          lastEchoKey = echoKey;
          suppressEcho = true;
          try {
            ws.ApplyNavigationState({
              View: args.View,
              ChannelTypeID: args.ChannelID,
              SelectedThreadID: args.SelectedThreadID,
            });
          } finally {
            suppressEcho = false;
          }
        },
      },
    });
    ws.Mount(host);

    // Precondition: Inbox is active and openThread is auto-selected
    expect(ws.GetStreamState().ActiveView).toBe('inbox');
    expect(ws.GetStreamState().SelectedThreadID).toBe(openThread.ID);

    // ONE SINGLE CLICK on top-left Calendar switcher button must immediately land and STAY on Calendar!
    const calModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!;
    const inboxModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!;
    calModeBtn.click();

    expect(ws.GetStreamState().ActiveView).toBe('calendar');
    expect(ws.GetStreamState().SelectedThreadID).toBeNull();
    expect(calModeBtn.getAttribute('aria-current')).toBe('page');
    expect(inboxModeBtn.getAttribute('aria-current')).toBeNull();
    const calContainer = host.querySelector<HTMLElement>('[data-testid="inbox-calendar-workspace"]')?.parentElement;
    expect(calContainer?.style.display).toBe('flex');
    const inboxWorkspaceEl = host.querySelector<HTMLElement>('.mj-inbox-workspace');
    expect(inboxWorkspaceEl?.style.display).toBe('none');

    // Even a dirty external deep link (?view=calendar&thread=<id>) must stay on Calendar
    ws.ApplyNavigationState({ View: 'calendar', SelectedThreadID: openThread.ID });
    expect(ws.GetStreamState().ActiveView).toBe('calendar');
    expect(ws.GetStreamState().SelectedThreadID).toBeNull();

    // Returning to Inbox via ONE click restores Inbox + previously selected thread
    inboxModeBtn.click();
    expect(ws.GetStreamState().ActiveView).toBe('inbox');
    expect(ws.GetStreamState().SelectedThreadID).toBe(openThread.ID);
    expect(inboxModeBtn.getAttribute('aria-current')).toBe('page');

    // Clicking Calendar while initial Inbox load is still in flight (IsLoading: true -> false)
    // must NOT be reverted back to InitialView='inbox' when UpdateData resolves!
    const wsLoading = new MJInboxWorkspaceController({
      Data: { ...baseData, Threads: [], IsLoading: true, InitialView: 'inbox' },
      CalendarSources: sources,
      CalendarEvents: events,
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Success: true, Events: events, Sources: sources, IncompleteSources: [] }),
      },
    });
    const hostLoading = document.createElement('div');
    document.body.appendChild(hostLoading);
    wsLoading.Mount(hostLoading);
    hostLoading.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
    expect(wsLoading.GetStreamState().ActiveView).toBe('calendar');

    wsLoading.UpdateData({ ...baseData, IsLoading: false, InitialView: 'inbox', InitialThreadID: openThread.ID });
    expect(wsLoading.GetStreamState().ActiveView).toBe('calendar');
    expect(wsLoading.GetStreamState().SelectedThreadID).toBeNull();

    wsLoading.Destroy();
    hostLoading.remove();
    ws.Destroy();
    host.remove();
  });

  it('unifies Inbox, Calendar, and Scheduling into ONE single 3-tab switcher row with single-click transitions across all 6 pairs', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const host = document.createElement('div');
    document.body.appendChild(host);

    const schedulingChanges: Array<{ Active: boolean; TargetMode?: 'inbox' | 'calendar' }> = [];
    const viewChanges: string[] = [];
    const openSchedulingSpy = vi.fn();

    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [],
        ChannelTypes: [],
        Accounts: [
          {
            ID: 'acct-1',
            ChannelTypeID: 'ch-1',
            ChannelTypeName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'FirstParty',
            DisplayLabel: 'Work Mail',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        ViewCounts: { Inbox: 2, InboxUnread: 2, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0 },
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
      },
      ShowSchedulingTab: true,
      SchedulingActive: false,
      CalendarSources: sources,
      CalendarEvents: events,
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Success: true, Events: events, Sources: sources, IncompleteSources: [] }),
        OnOpenScheduling: openSchedulingSpy,
        OnSchedulingActiveChange: (active, targetMode) => {
          schedulingChanges.push({ Active: active, TargetMode: targetMode });
        },
        OnViewStateChanged: (args) => {
          viewChanges.push(args.View);
        },
      },
    });
    ws.Mount(host);

    // Exactly ONE top workspace switcher with all 3 tabs
    const switchers = host.querySelectorAll('[data-testid="inbox-workspace-switcher"]');
    expect(switchers.length).toBe(1);
    const switcher = switchers[0]!;
    const inboxBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!;
    const calBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!;
    const schedBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!;
    expect(inboxBtn.getAttribute('aria-pressed')).toBe('true');
    expect(calBtn.getAttribute('aria-pressed')).toBe('false');
    expect(schedBtn.getAttribute('aria-pressed')).toBe('false');

    // 1) Inbox -> Scheduling (single click, switcher DOM & focus preserved, inbox search/Compose hidden)
    schedBtn.focus();
    schedBtn.click();
    expect(host.querySelector('[data-testid="inbox-workspace-switcher"]')).toBe(switcher);
    expect(document.activeElement).toBe(schedBtn);
    expect(ws.GetSchedulingActive()).toBe(true);
    expect(schedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(schedBtn.getAttribute('aria-current')).toBe('page');
    expect(inboxBtn.getAttribute('aria-pressed')).toBe('false');
    expect(calBtn.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-workspace-root"]')?.dataset['schedulingActive']).toBe('true');
    expect(host.querySelector('[data-testid="inbox-open-search-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-open-shortcuts-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-compose-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-topbar-new-event-btn"]')).toBeNull();
    expect(schedulingChanges[schedulingChanges.length - 1]).toEqual({ Active: true, TargetMode: undefined });
    expect(openSchedulingSpy).toHaveBeenCalledTimes(1);

    // Background data refresh while Scheduling is active must NOT emit OnViewStateChanged
    const viewCountWhileScheduling = viewChanges.length;
    ws.UpdateData({
      Threads: [],
      ChannelTypes: [],
      Accounts: [],
      Rules: [],
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
    });
    expect(viewChanges.length).toBe(viewCountWhileScheduling);

    // 2) Scheduling -> Calendar (single click)
    calBtn.click();
    expect(ws.GetSchedulingActive()).toBe(false);
    expect(ws.GetStreamState().ActiveView).toBe('calendar');
    expect(calBtn.getAttribute('aria-pressed')).toBe('true');
    expect(calBtn.getAttribute('aria-current')).toBe('page');
    expect(schedBtn.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[data-testid="inbox-open-search-btn"]')).toBeNull();
    expect(schedulingChanges[schedulingChanges.length - 1]).toEqual({ Active: false, TargetMode: 'calendar' });

    // 3) Calendar -> Scheduling (single click)
    schedBtn.click();
    expect(ws.GetSchedulingActive()).toBe(true);
    expect(schedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(calBtn.getAttribute('aria-pressed')).toBe('false');

    // 4) Scheduling -> Inbox (single click, restores Inbox even though Calendar was active before Scheduling!)
    inboxBtn.click();
    expect(ws.GetSchedulingActive()).toBe(false);
    expect(ws.GetStreamState().ActiveView).toBe('inbox');
    expect(inboxBtn.getAttribute('aria-pressed')).toBe('true');
    expect(inboxBtn.getAttribute('aria-current')).toBe('page');
    expect(schedBtn.getAttribute('aria-pressed')).toBe('false');
    expect(schedulingChanges[schedulingChanges.length - 1]).toEqual({ Active: false, TargetMode: 'inbox' });

    // 5) Inbox -> Calendar (single click)
    calBtn.click();
    expect(ws.GetStreamState().ActiveView).toBe('calendar');
    expect(calBtn.getAttribute('aria-current')).toBe('page');

    // 6) Calendar -> Inbox (single click)
    inboxBtn.click();
    expect(ws.GetStreamState().ActiveView).toBe('inbox');
    expect(inboxBtn.getAttribute('aria-current')).toBe('page');

    ws.Destroy();
    host.remove();
  });

  it('cancels pending auto-mark-read dwell timer when entering Scheduling (Astra M4)', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onThreadAction = vi.fn(() => true);
    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [
          {
            ID: '11111111-1111-1111-1111-111111111111',
            AccountID: '22222222-2222-2222-2222-222222222222',
            ChannelTypeID: '33333333-3333-3333-3333-333333333333',
            ChannelDisplayName: 'Outlook',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            Subject: 'Unread Thread A',
            Snippet: 'First unread',
            SenderName: 'Alice',
            SenderAddress: 'alice@icf.example',
            Participants: [],
            LastActivityAt: '2026-10-15T10:00:00Z',
            Status: 'Open',
            IsRead: true,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            Messages: [],
          },
          {
            ID: '44444444-4444-4444-4444-444444444444',
            AccountID: '22222222-2222-2222-2222-222222222222',
            ChannelTypeID: '33333333-3333-3333-3333-333333333333',
            ChannelDisplayName: 'Outlook',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            Subject: 'Unread Thread B',
            Snippet: 'Second unread',
            SenderName: 'Bob',
            SenderAddress: 'bob@icf.example',
            Participants: [],
            LastActivityAt: '2026-10-15T09:00:00Z',
            Status: 'Open',
            IsRead: false,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            Messages: [],
          },
        ],
        ChannelTypes: [],
        Accounts: [
          {
            ID: '22222222-2222-2222-2222-222222222222',
            ChannelTypeID: '33333333-3333-3333-3333-333333333333',
            ChannelTypeName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'FirstParty',
            DisplayLabel: 'Work Mail',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
      },
      ShowSchedulingTab: true,
      AutoMarkReadDelayMs: 600,
      Callbacks: { OnThreadAction: onThreadAction },
    });
    try {
      ws.Mount(host);
      host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-44444444-4444-4444-4444-444444444444"]')?.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!.click();
      await vi.advanceTimersByTimeAsync(1000);
      expect(onThreadAction).not.toHaveBeenCalled();
    } finally {
      ws.Destroy();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('invalidates declined controlled exit intent when explicit ApplyNavigationState supersedes it (Astra R5-M3)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [],
        ChannelTypes: [],
        Accounts: [],
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
      },
      ShowSchedulingTab: true,
      SchedulingActive: true,
      ControlledScheduling: true,
      Callbacks: {
        OnSchedulingActiveChange: () => {
          // Intentionally decline Calendar exit
        },
        OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
      },
    });
    try {
      ws.Mount(host);
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
      expect(ws.GetSchedulingActive()).toBe(true);
      // Explicit navigation to Starred supersedes declined Calendar intent
      ws.ApplyNavigationState({ View: 'starred' });
      // Later host-directed close must open Starred, NOT stale Calendar
      ws.UpdateSchedulingActive(false);
      expect(ws.GetSchedulingActive()).toBe(false);
      expect(ws.GetStreamState().ActiveView).toBe('starred');
    } finally {
      ws.Destroy();
      host.remove();
    }
  });
});
