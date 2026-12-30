import { InboxIdsEqual } from '../engines/inbox-ids.js';
import type {
  CalendarAttendeeOption,
  CalendarEventDossierModel,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarSourceSummary,
  CalendarViewMode,
} from '../types/calendar-models.js';
import {
  AddCalendarDays,
  BuildAgendaDayGroups,
  ComputeCurrentTimePercent,
  ComputeMiniMonthGrid,
  ComputeWorkweekDateKeys,
  ExtractAllDayCivilDateKey,
  DEFAULT_CALENDAR_GRID_END_HOUR,
  DEFAULT_CALENDAR_GRID_START_HOUR,
  ExtractAllDayEventsForDay,
  FormatCalendarDateKey,
  LayoutTimedEventsForDay,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import {
  FormatJoinMeetingButtonLabel,
  ResolveCalendarFeatureVisibility,
} from '../engines/calendar-capability.engine.js';
import { ValidateSafeMeetingJoinUrl } from '../engines/meeting-invite.engine.js';
import { MJInboxCalendarEventModalController } from './calendar-event-modal.controller.js';
import { ClearEl, CreateBtn, CreateEl, InboxDomListenerBag } from './dom-helpers.js';

/** Callbacks exposed by {@link MJInboxCalendarWorkspaceController}. */
export interface InboxCalendarWorkspaceCallbacks {
  OnViewModeChanged?: (mode: CalendarViewMode) => void;
  OnDateRangeChanged?: (windowStartIso: string, windowEndIso: string, anchorDateKey: string) => void;
  OnSelectEvent?: (event: CalendarEventModel) => void;
  OnLoadEventDossier?: (event: CalendarEventModel) => Promise<CalendarEventDossierModel | null>;
  OnCreateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnUpdateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnCancelEvent?: (event: CalendarEventModel) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnRespondToEvent?: (
    event: CalendarEventModel,
    response: 'Accept' | 'TentativelyAccept' | 'Decline',
  ) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnAttachEventToRecord?: (event: CalendarEventModel) => void;
  OnOpenRecord?: (entityName: string, recordId: string) => void;
  OnOpenThread?: (threadId: string) => void;
  OnSearchAttendees?: (query: string) => Promise<CalendarAttendeeOption[]>;
  OnToggleSourceVisibility?: (sourceId: string, visible: boolean) => void;
}

/** Configuration for {@link MJInboxCalendarWorkspaceController}. */
export interface InboxCalendarWorkspaceOptions {
  Sources: CalendarSourceSummary[];
  Events: CalendarEventModel[];
  IncompleteSources?: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  /** True while calendar sources/events for the active window are being fetched. */
  IsLoading?: boolean;
  ViewMode?: CalendarViewMode;
  AnchorDateKey?: string;
  Now?: Date;
  SelectedEventID?: string | null;
  InitialDossier?: CalendarEventDossierModel | null;
  Callbacks?: InboxCalendarWorkspaceCallbacks;
}

/**
 * L1 Vanilla DOM controller for the full Unified Inbox Calendar workspace.
 * Supports Day / Week / Agenda views, mini-month & multi-calendar sidebar, minute-accurate
 * side-by-side overlap layout, Meeting Prep Dossier drawer, and Create/Edit Event modal.
 */
// mj-ui-layers-allow: child L1 controller mounted by MJInboxWorkspaceController in @memberjunction/ng-inbox-workspace and @memberjunction/inbox-react
export class MJInboxCalendarWorkspaceController {
  private container: HTMLElement | null = null;
  private sources: CalendarSourceSummary[];
  private events: CalendarEventModel[];
  private incompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  private isLoading: boolean;
  private viewMode: CalendarViewMode;
  private anchorDateKey: string;
  private now: Date;
  private selectedEventId: string | null;
  private activeDossier: CalendarEventDossierModel | null;
  private isLoadingDossier = false;
  private dossierRequestGen = 0;
  private readonly pendingRsvpEventIds = new Set<string>();
  private readonly rsvpErrorByEventId = new Map<string, string>();
  private readonly hasFixedNow: boolean;
  private liveClockTimer: ReturnType<typeof setInterval> | null = null;
  private isWorkspaceDestroyed = false;
  private callbacks: InboxCalendarWorkspaceCallbacks;
  private readonly listeners = new InboxDomListenerBag();
  private modalHostEl: HTMLElement | null = null;
  private readonly eventModalCtrl: MJInboxCalendarEventModalController;

  constructor(options: InboxCalendarWorkspaceOptions) {
    this.sources = options.Sources.map((s) => ({ ...s }));
    this.events = [...options.Events];
    this.incompleteSources = [...(options.IncompleteSources ?? [])];
    this.isLoading = Boolean(options.IsLoading);
    this.viewMode = options.ViewMode ?? 'week';
    this.hasFixedNow = Boolean(options.Now);
    this.now = options.Now ?? new Date();
    this.anchorDateKey = options.AnchorDateKey ?? FormatCalendarDateKey(this.now);
    this.selectedEventId = options.SelectedEventID ?? null;
    this.activeDossier = options.InitialDossier ?? null;
    this.callbacks = options.Callbacks ?? {};
    this.eventModalCtrl = new MJInboxCalendarEventModalController({
      OnSearchAttendees: (q) => this.callbacks.OnSearchAttendees?.(q) ?? Promise.resolve([]),
      OnSubmit: async (draft) => {
        const handler = draft.ExistingEventID ? this.callbacks.OnUpdateEvent : this.callbacks.OnCreateEvent;
        if (!handler) {
          return {
            Success: false,
            ErrorMessage: draft.ExistingEventID
              ? 'Updating calendar events is not configured.'
              : 'Creating calendar events is not configured.',
          };
        }
        const res = await handler(draft);
        if (res.Success && res.Event) {
          // H4: invalidate any in-flight dossier fetch from before the mutation so it cannot overwrite freshly saved state
          this.dossierRequestGen++;
          this.isLoadingDossier = false;
          const savedEvent = res.Event;
          const idx = this.events.findIndex((e) => InboxIdsEqual(e.ID, savedEvent.ID));
          if (idx >= 0) this.events[idx] = savedEvent;
          else this.events.push(savedEvent);
          this.selectedEventId = savedEvent.ID;
          if (this.activeDossier && InboxIdsEqual(this.activeDossier.Event.ID, savedEvent.ID)) {
            const isPriv = Boolean(savedEvent.IsPrivate || this.activeDossier.Event.IsPrivate);
            this.activeDossier = {
              ...this.activeDossier,
              Event: {
                ...savedEvent,
                IsPrivate: isPriv,
                IsEditableComplete: isPriv ? false : (savedEvent.IsEditableComplete ?? true),
              },
            };
            this.render();
          } else if (this.callbacks.OnLoadEventDossier) {
            this.activeDossier = null;
            void this.selectEvent(savedEvent);
          } else {
            this.activeDossier = null;
            this.render();
          }
        }
        return { Success: res.Success, ErrorMessage: res.ErrorMessage };
      },
    });
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    if (!this.hasFixedNow && !this.liveClockTimer) {
      const liveClockIntervalMs = 60_000; // keep current-time indicator fresh every minute
      this.liveClockTimer = setInterval(() => {
        if (this.isWorkspaceDestroyed || !this.container) return;
        this.now = new Date();
        this.render();
      }, liveClockIntervalMs);
    }
    this.render();
  }

  public Update(options: Partial<InboxCalendarWorkspaceOptions>): void {
    if (options.Sources) {
      const prevVis = new Map(this.sources.map((s) => [s.SourceID, s.Visible]));
      this.sources = options.Sources.map((s) => ({
        ...s,
        Visible: prevVis.has(s.SourceID) ? prevVis.get(s.SourceID)! : s.Visible,
      }));
    }
    if (options.Events) this.events = [...options.Events];
    if (options.IncompleteSources) this.incompleteSources = [...options.IncompleteSources];
    if (options.IsLoading !== undefined) this.isLoading = Boolean(options.IsLoading);
    if (options.ViewMode) this.viewMode = options.ViewMode;
    if (options.AnchorDateKey) this.anchorDateKey = options.AnchorDateKey;
    if (options.Now) this.now = options.Now;
    if (options.SelectedEventID !== undefined) this.selectedEventId = options.SelectedEventID;
    if (options.InitialDossier !== undefined) this.activeDossier = options.InitialDossier;
    if (options.Callbacks) this.callbacks = { ...this.callbacks, ...options.Callbacks };
    this.render();
  }

  public OpenCreateModal(defaultDateKey?: string, defaultStartHour?: number): void {
    this.eventModalCtrl.Open({
      Sources: this.sources,
      ExistingEvents: this.events,
      DefaultDateKey: defaultDateKey ?? this.anchorDateKey,
      DefaultStartHour: defaultStartHour,
    });
  }

  public SelectEventByID(eventId: string | null): void {
    this.selectedEventId = eventId;
    const evt = eventId ? this.events.find((e) => InboxIdsEqual(e.ID, eventId)) ?? null : null;
    if (evt) {
      void this.selectEvent(evt);
    } else {
      this.activeDossier = null;
      this.render();
    }
  }

  public Destroy(): void {
    this.isWorkspaceDestroyed = true;
    this.dossierRequestGen++;
    if (this.liveClockTimer) {
      clearInterval(this.liveClockTimer);
      this.liveClockTimer = null;
    }
    this.eventModalCtrl.Destroy();
    this.listeners.Clear();
    if (this.container) ClearEl(this.container);
    this.container = null;
    this.modalHostEl = null;
  }

  private getVisibleEvents(): CalendarEventModel[] {
    const visibleSourceIds = new Set(this.sources.filter((s) => s.Visible).map((s) => s.SourceID));
    if (visibleSourceIds.size === 0 && this.sources.length === 0) return this.events;
    return this.events.filter((e) => visibleSourceIds.has(e.SourceID));
  }

  private async selectEvent(evt: CalendarEventModel): Promise<void> {
    const reqGen = ++this.dossierRequestGen;
    this.selectedEventId = evt.ID;
    this.callbacks.OnSelectEvent?.(evt);
    if (this.callbacks.OnLoadEventDossier) {
      this.isLoadingDossier = true;
      this.render();
      try {
        const dossier = await this.callbacks.OnLoadEventDossier(evt);
        if (!this.isWorkspaceDestroyed && reqGen === this.dossierRequestGen && InboxIdsEqual(this.selectedEventId, evt.ID)) {
          if (dossier) {
            const mergedPrivate = Boolean(dossier.Event.IsPrivate || evt.IsPrivate);
            this.activeDossier = {
              ...dossier,
              Event: {
                ...dossier.Event,
                IsPrivate: mergedPrivate,
                IsEditableComplete: mergedPrivate ? false : (dossier.Event.IsEditableComplete ?? !dossier.Event.IsCancelled),
              },
            };
          } else {
            this.activeDossier = null;
          }
          this.isLoadingDossier = false;
          this.render();
        }
      } catch {
        if (!this.isWorkspaceDestroyed && reqGen === this.dossierRequestGen && InboxIdsEqual(this.selectedEventId, evt.ID)) {
          this.isLoadingDossier = false;
          this.render();
        }
      }
    } else {
      this.activeDossier = null;
      this.render();
    }
  }

  private emitDateRangeChange(): void {
    const d = ParseCalendarDateKey(this.anchorDateKey);
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7);
    const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 21);
    this.callbacks.OnDateRangeChanged?.(start.toISOString(), end.toISOString(), this.anchorDateKey);
  }

  private render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const todayKey = FormatCalendarDateKey(this.now);
    const visibleEvents = this.getVisibleEvents();
    const selectedEvent = this.selectedEventId
      ? visibleEvents.find((e) => InboxIdsEqual(e.ID, this.selectedEventId)) ??
        this.events.find((e) => InboxIdsEqual(e.ID, this.selectedEventId)) ??
        null
      : null;

    const host = CreateEl(doc, 'div', 'mj-cal-host');
    const workspace = CreateEl(doc, 'div', 'mj-cal-workspace');
    workspace.dataset['testid'] = 'inbox-calendar-workspace';
    workspace.dataset['dossierOpen'] = String(Boolean(selectedEvent));

    workspace.appendChild(this.buildSidebar(doc, todayKey, visibleEvents));
    workspace.appendChild(this.buildMainStage(doc, todayKey, visibleEvents, selectedEvent));
    if (selectedEvent) {
      workspace.appendChild(this.buildDossierDrawer(doc, selectedEvent));
    }

    host.appendChild(workspace);

    this.modalHostEl = CreateEl(doc, 'div');
    host.appendChild(this.modalHostEl);
    this.eventModalCtrl.Mount(this.modalHostEl);

    this.container.appendChild(host);
  }

  private buildSidebar(
    doc: Document,
    todayKey: string,
    visibleEvents: CalendarEventModel[],
  ): HTMLElement {
    const sidebar = CreateEl(doc, 'aside', 'mj-cal-sidebar');
    sidebar.setAttribute('aria-label', 'Calendar Navigation and Sources');

    // Mini month picker
    const anchorDate = ParseCalendarDateKey(this.anchorDateKey);
    const miniWrap = CreateEl(doc, 'div');
    const miniHead = CreateEl(doc, 'div', 'mj-cal-mini-header');
    const miniTitle = CreateEl(
      doc,
      'span',
      'mj-cal-mini-title',
      anchorDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    );
    const navWrap = CreateEl(doc, 'div', 'mj-cal-mini-nav');
    const prevMo = CreateBtn(doc, 'mj-cal-icon-btn', '‹', 'cal-mini-prev-month');
    prevMo.setAttribute('aria-label', 'Previous month');
    const nextMo = CreateBtn(doc, 'mj-cal-icon-btn', '›', 'cal-mini-next-month');
    nextMo.setAttribute('aria-label', 'Next month');
    this.listeners.Add(prevMo, 'click', () => {
      const d = ParseCalendarDateKey(this.anchorDateKey);
      this.anchorDateKey = FormatCalendarDateKey(new Date(d.getFullYear(), d.getMonth() - 1, 1));
      this.emitDateRangeChange();
      this.render();
    });
    this.listeners.Add(nextMo, 'click', () => {
      const d = ParseCalendarDateKey(this.anchorDateKey);
      this.anchorDateKey = FormatCalendarDateKey(new Date(d.getFullYear(), d.getMonth() + 1, 1));
      this.emitDateRangeChange();
      this.render();
    });
    navWrap.append(prevMo, nextMo);
    miniHead.append(miniTitle, navWrap);
    miniWrap.appendChild(miniHead);

    const weekdaysRow = CreateEl(doc, 'div', 'mj-cal-mini-weekdays');
    for (const wd of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) {
      weekdaysRow.appendChild(CreateEl(doc, 'span', 'mj-cal-mini-weekday', wd));
    }
    miniWrap.appendChild(weekdaysRow);

    const miniGrid = CreateEl(doc, 'div', 'mj-cal-mini-grid');
    const cells = ComputeMiniMonthGrid(this.anchorDateKey, this.anchorDateKey, todayKey, visibleEvents, 1);
    for (const cell of cells) {
      const btn = CreateBtn(doc, 'mj-cal-mini-cell', '', `cal-mini-day-${cell.DateKey}`);
      btn.dataset['otherMonth'] = String(!cell.IsCurrentMonth);
      btn.dataset['today'] = String(cell.IsToday);
      btn.dataset['selected'] = String(cell.IsSelected);
      btn.appendChild(CreateEl(doc, 'span', '', String(cell.DayOfMonth)));
      if (cell.EventCount > 0) {
        btn.appendChild(CreateEl(doc, 'span', 'mj-cal-mini-dot'));
      }
      this.listeners.Add(btn, 'click', () => {
        this.anchorDateKey = cell.DateKey;
        this.emitDateRangeChange();
        this.render();
      });
      miniGrid.appendChild(btn);
    }
    miniWrap.appendChild(miniGrid);
    sidebar.appendChild(miniWrap);

    // My Calendars sources list
    const srcWrap = CreateEl(doc, 'div');
    srcWrap.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', 'My Calendars'));
    const srcList = CreateEl(doc, 'div', 'mj-cal-sources');
    if (this.isLoading && this.sources.length === 0) {
      for (let i = 0; i < 2; i++) {
        const skelRow = CreateEl(doc, 'div', 'mj-cal-source-skeleton');
        skelRow.setAttribute('aria-hidden', 'true');
        skelRow.append(
          CreateEl(doc, 'span', 'mj-cal-skeleton-dot'),
          CreateEl(doc, 'span', 'mj-cal-skeleton-line'),
        );
        srcList.appendChild(skelRow);
      }
    }
    for (const src of this.sources) {
      const row = CreateEl(doc, 'label', 'mj-cal-source-row');
      row.dataset['testid'] = `cal-source-${src.SourceID}`;
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'mj-cal-source-check';
      cb.checked = src.Visible;
      this.listeners.Add(cb, 'change', () => {
        src.Visible = cb.checked;
        this.callbacks.OnToggleSourceVisibility?.(src.SourceID, src.Visible);
        this.render();
      });
      const dot = CreateEl(doc, 'span', 'mj-cal-source-dot');
      dot.dataset['slot'] = src.ColorSlot;
      const meta = CreateEl(doc, 'div', 'mj-cal-source-meta');
      meta.append(
        CreateEl(doc, 'span', 'mj-cal-source-name', src.DisplayName),
        CreateEl(doc, 'span', 'mj-cal-source-email', src.AccountEmail),
      );
      if (src.HealthStatus === 'ReadOnly') {
        meta.appendChild(CreateEl(doc, 'span', 'mj-cal-source-status', 'Read-only'));
      } else if (src.HealthStatus === 'ReauthRequired' || src.HealthStatus === 'Disconnected') {
        meta.appendChild(CreateEl(doc, 'span', 'mj-cal-source-status', 'Reconnect required'));
      }
      row.append(cb, dot, meta);
      srcList.appendChild(row);
    }
    srcWrap.appendChild(srcList);
    sidebar.appendChild(srcWrap);

    return sidebar;
  }

  private buildMainStage(
    doc: Document,
    todayKey: string,
    visibleEvents: CalendarEventModel[],
    selectedEvent: CalendarEventModel | null,
  ): HTMLElement {
    const main = CreateEl(doc, 'section', 'mj-cal-main');
    main.setAttribute('aria-label', 'Calendar Schedule');

    // Toolbar
    const toolbar = CreateEl(doc, 'div', 'mj-cal-toolbar');
    const left = CreateEl(doc, 'div', 'mj-cal-toolbar-left');

    const hasWritableSource = this.sources.some(
      (s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy',
    );
    // Primary Action Button leftmost!
    const newEventBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-primary', '+ New Event', 'cal-new-event-btn');
    newEventBtn.disabled = !hasWritableSource;
    this.listeners.Add(newEventBtn, 'click', () => this.OpenCreateModal());
    left.appendChild(newEventBtn);

    const todayBtn = CreateBtn(doc, 'mj-cal-btn', 'Today', 'cal-today-btn');
    this.listeners.Add(todayBtn, 'click', () => {
      this.anchorDateKey = todayKey;
      this.emitDateRangeChange();
      this.render();
    });
    const prevBtn = CreateBtn(doc, 'mj-cal-icon-btn', '‹', 'cal-prev-period-btn');
    prevBtn.setAttribute('aria-label', 'Previous period');
    const nextBtn = CreateBtn(doc, 'mj-cal-icon-btn', '›', 'cal-next-period-btn');
    nextBtn.setAttribute('aria-label', 'Next period');
    const stepDays = this.viewMode === 'day' ? 1 : 7;
    this.listeners.Add(prevBtn, 'click', () => {
      this.anchorDateKey = AddCalendarDays(this.anchorDateKey, -stepDays);
      this.emitDateRangeChange();
      this.render();
    });
    this.listeners.Add(nextBtn, 'click', () => {
      this.anchorDateKey = AddCalendarDays(this.anchorDateKey, stepDays);
      this.emitDateRangeChange();
      this.render();
    });

    const titleEl = CreateEl(doc, 'h2', 'mj-cal-range-title', this.formatRangeTitle());
    left.append(todayBtn, prevBtn, nextBtn, titleEl);

    const right = CreateEl(doc, 'div', 'mj-cal-toolbar-right');
    const seg = CreateEl(doc, 'div', 'mj-cal-segmented');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Calendar view mode');
    for (const mode of ['week', 'day', 'agenda'] as const) {
      const label = mode === 'week' ? 'Week' : mode === 'day' ? 'Day' : 'Agenda';
      const btn = CreateBtn(doc, 'mj-cal-seg-btn', label, `cal-view-${mode}-btn`);
      btn.setAttribute('aria-pressed', String(this.viewMode === mode));
      this.listeners.Add(btn, 'click', () => {
        if (this.viewMode !== mode) {
          this.viewMode = mode;
          this.callbacks.OnViewModeChanged?.(mode);
          this.render();
        }
      });
      seg.appendChild(btn);
    }

    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const tzPill = CreateEl(doc, 'span', 'mj-cal-tz-pill', tzName);
    right.append(seg, tzPill);
    toolbar.append(left, right);
    main.appendChild(toolbar);

    // Honest incomplete-coverage notice if any blocking source failed to load
    if (this.incompleteSources.length > 0) {
      const banner = CreateEl(
        doc,
        'div',
        'mj-cal-incomplete-banner',
        `Coverage incomplete — unable to refresh: ${this.incompleteSources.map((s) => s.DisplayName).join(', ')}`,
      );
      banner.dataset['testid'] = 'cal-incomplete-banner';
      main.appendChild(banner);
    }

    const stageWrap = CreateEl(doc, 'div', 'mj-cal-stage-wrap');
    if (this.isLoading) {
      stageWrap.dataset['loading'] = 'true';
      stageWrap.setAttribute('aria-busy', 'true');
    }
    const contentEl =
      this.viewMode === 'agenda'
        ? this.buildAgendaView(doc, todayKey, visibleEvents, selectedEvent)
        : this.buildTimeGridView(
            doc,
            this.viewMode === 'day' ? [this.anchorDateKey] : ComputeWorkweekDateKeys(this.anchorDateKey),
            todayKey,
            visibleEvents,
            selectedEvent,
          );
    if (this.isLoading) {
      // Prevent keyboard focus & Enter activation on covered stale event controls while loading (M8).
      contentEl.setAttribute('inert', '');
      (contentEl as HTMLElement & { inert?: boolean }).inert = true;
    }
    stageWrap.appendChild(contentEl);
    if (this.isLoading) {
      stageWrap.appendChild(this.buildLoadingOverlay(doc));
    }
    main.appendChild(stageWrap);

    return main;
  }

  private buildLoadingOverlay(doc: Document): HTMLElement {
    const overlay = CreateEl(doc, 'div', 'mj-cal-loading-overlay');
    overlay.dataset['testid'] = 'cal-loading-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.setAttribute('aria-label', 'Loading calendar...');

    const skeletonWrap = CreateEl(doc, 'div', 'mj-cal-skeleton-layer');
    skeletonWrap.setAttribute('aria-hidden', 'true');
    if (this.viewMode === 'agenda') {
      const agendaSkel = CreateEl(doc, 'div', 'mj-cal-skeleton-agenda');
      for (let i = 0; i < 4; i++) {
        agendaSkel.appendChild(CreateEl(doc, 'div', 'mj-cal-skeleton-agenda-card'));
      }
      skeletonWrap.appendChild(agendaSkel);
    } else {
      const colCount = this.viewMode === 'day' ? 1 : 5;
      const gridSkel = CreateEl(doc, 'div', 'mj-cal-skeleton-grid');
      gridSkel.style.setProperty('--mj-cal-col-count', String(colCount));
      const blockSpecs: ReadonlyArray<ReadonlyArray<{ TopPct: number; HeightPct: number }>> = [
        [
          { TopPct: 12, HeightPct: 14 },
          { TopPct: 44, HeightPct: 18 },
        ],
        [
          { TopPct: 24, HeightPct: 16 },
          { TopPct: 62, HeightPct: 13 },
        ],
        [
          { TopPct: 16, HeightPct: 20 },
          { TopPct: 52, HeightPct: 14 },
        ],
        [
          { TopPct: 30, HeightPct: 15 },
          { TopPct: 66, HeightPct: 16 },
        ],
        [
          { TopPct: 18, HeightPct: 14 },
          { TopPct: 48, HeightPct: 17 },
        ],
      ];
      for (let c = 0; c < colCount; c++) {
        const col = CreateEl(doc, 'div', 'mj-cal-skeleton-col');
        const specs = blockSpecs[c % blockSpecs.length] ?? [];
        for (const spec of specs) {
          const blk = CreateEl(doc, 'div', 'mj-cal-skeleton-block');
          blk.style.top = `${spec.TopPct}%`;
          blk.style.height = `${spec.HeightPct}%`;
          col.appendChild(blk);
        }
        gridSkel.appendChild(col);
      }
      skeletonWrap.appendChild(gridSkel);
    }

    const pill = CreateEl(doc, 'div', 'mj-cal-loading-pill');
    pill.dataset['testid'] = 'cal-loading-indicator';
    const spinner = CreateEl(doc, 'span', 'mj-cal-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    pill.append(spinner, CreateEl(doc, 'span', 'mj-cal-loading-text', 'Loading calendar...'));

    overlay.append(skeletonWrap, pill);
    return overlay;
  }

  private buildTimeGridView(
    doc: Document,
    dateKeys: string[],
    todayKey: string,
    visibleEvents: CalendarEventModel[],
    selectedEvent: CalendarEventModel | null,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-cal-grid-wrap');
    wrap.style.setProperty('--mj-cal-col-count', String(dateKeys.length));

    // Day column headers
    const headers = CreateEl(doc, 'div', 'mj-cal-day-headers');
    headers.appendChild(CreateEl(doc, 'div', 'mj-cal-allday-label', ''));
    for (const dayKey of dateKeys) {
      const d = ParseCalendarDateKey(dayKey);
      const cell = CreateEl(doc, 'div', 'mj-cal-day-header');
      cell.dataset['today'] = String(dayKey === todayKey);
      cell.append(
        CreateEl(doc, 'span', '', d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()),
        CreateEl(doc, 'span', 'mj-cal-day-num', String(d.getDate())),
      );
      headers.appendChild(cell);
    }
    wrap.appendChild(headers);

    // All-day strip
    const anyAllDay = dateKeys.some((k) => ExtractAllDayEventsForDay(visibleEvents, k).length > 0);
    if (anyAllDay) {
      const allDayRow = CreateEl(doc, 'div', 'mj-cal-allday-row');
      allDayRow.appendChild(CreateEl(doc, 'div', 'mj-cal-allday-label', 'All day'));
      for (const dayKey of dateKeys) {
        const cell = CreateEl(doc, 'div', 'mj-cal-allday-cell');
        for (const evt of ExtractAllDayEventsForDay(visibleEvents, dayKey)) {
          const pill = CreateBtn(doc, 'mj-cal-allday-pill', evt.Subject, `cal-allday-${evt.ExternalEventID}`);
          this.listeners.Add(pill, 'click', () => {
            void this.selectEvent(evt);
          });
          cell.appendChild(pill);
        }
        allDayRow.appendChild(cell);
      }
      wrap.appendChild(allDayRow);
    }

    // Scrollable time-slot grid
    const scroll = CreateEl(doc, 'div', 'mj-cal-scroll');
    const grid = CreateEl(doc, 'div', 'mj-cal-time-grid');

    const startH = DEFAULT_CALENDAR_GRID_START_HOUR;
    const endH = DEFAULT_CALENDAR_GRID_END_HOUR;
    const totalHours = endH - startH;

    // Hour labels gutter
    const gutter = CreateEl(doc, 'div', 'mj-cal-hour-gutter');
    for (let h = startH; h < endH; h++) {
      const pct = ((h - startH) / totalHours) * 100;
      const lbl = CreateEl(doc, 'span', 'mj-cal-hour-label', formatHourLabel(h));
      if (h === startH) {
        lbl.style.top = '8px';
        lbl.style.transform = 'none';
      } else {
        lbl.style.top = `${pct}%`;
      }
      gutter.appendChild(lbl);
    }
    grid.appendChild(gutter);

    // Day columns
    for (const dayKey of dateKeys) {
      const col = CreateEl(doc, 'div', 'mj-cal-day-col');
      col.dataset['dateKey'] = dayKey;
      col.dataset['today'] = String(dayKey === todayKey);

      for (let h = startH; h <= endH; h++) {
        const line = CreateEl(doc, 'div', 'mj-cal-hour-line');
        line.style.top = `${((h - startH) / totalHours) * 100}%`;
        col.appendChild(line);
      }

      const nowPct = ComputeCurrentTimePercent(dayKey, this.now, startH, endH);
      if (nowPct !== null) {
        const nowLine = CreateEl(doc, 'div', 'mj-cal-now-line');
        nowLine.style.top = `${nowPct}%`;
        nowLine.appendChild(CreateEl(doc, 'span', 'mj-cal-now-dot'));
        col.appendChild(nowLine);
      }

      const positioned = LayoutTimedEventsForDay(visibleEvents, dayKey, startH, endH);
      for (const item of positioned) {
        const evt = item.Event;
        const card = CreateBtn(doc, 'mj-cal-event-card', '', `cal-event-${evt.ExternalEventID}`);
        card.dataset['slot'] = evt.ColorSlot;
        card.dataset['selected'] = String(InboxIdsEqual(selectedEvent?.ID, evt.ID));
        card.dataset['conflict'] = String((evt.ConflictEventIDs?.length ?? 0) > 0);
        const widthPct = 100 / item.ColumnCount;
        const leftPct = item.ColumnIndex * widthPct;
        card.style.top = `${item.TopPercent}%`;
        card.style.height = `${item.HeightPercent}%`;
        card.style.left = `calc(${leftPct}% + 3px)`;
        card.style.width = `calc(${widthPct}% - 6px)`;

        card.appendChild(CreateEl(doc, 'div', 'mj-cal-event-title', evt.Subject));
        const meta = CreateEl(doc, 'div', 'mj-cal-event-meta');
        meta.appendChild(CreateEl(doc, 'span', '', formatShortClock(evt.StartIso)));
        if ((evt.ConflictEventIDs?.length ?? 0) > 0) {
          const warnTag = CreateEl(
            doc,
            'span',
            'mj-cal-conflict-tag',
            item.ColumnCount > 1 ? '⚠' : '⚠ Overlap',
          );
          warnTag.title = 'Overlaps another meeting';
          meta.appendChild(warnTag);
        } else if (evt.ResponseStatus === 'Accepted') {
          meta.appendChild(CreateEl(doc, 'span', '', '✓'));
        } else if (evt.ResponseStatus === 'None' && !evt.IsOrganizer) {
          meta.appendChild(CreateEl(doc, 'span', '', 'Pending'));
        }
        card.appendChild(meta);

        this.listeners.Add(card, 'click', () => {
          void this.selectEvent(evt);
        });
        col.appendChild(card);
      }

      grid.appendChild(col);
    }

    scroll.appendChild(grid);
    wrap.appendChild(scroll);
    return wrap;
  }

  private buildAgendaView(
    doc: Document,
    todayKey: string,
    visibleEvents: CalendarEventModel[],
    selectedEvent: CalendarEventModel | null,
  ): HTMLElement {
    const agenda = CreateEl(doc, 'div', 'mj-cal-agenda');
    agenda.dataset['testid'] = 'cal-agenda-view';
    const groups = BuildAgendaDayGroups(visibleEvents, this.anchorDateKey, 7, todayKey);
    const nonEmpty = groups.filter((g) => g.AllDayEvents.length > 0 || g.TimedEvents.length > 0);

    if (nonEmpty.length === 0) {
      agenda.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No upcoming meetings in this 7-day range.'));
      return agenda;
    }

    for (const group of nonEmpty) {
      const grpEl = CreateEl(doc, 'div', 'mj-cal-agenda-group');
      const dayHead = CreateEl(doc, 'div', 'mj-cal-agenda-day-header', group.DayLabel);
      dayHead.dataset['today'] = String(group.IsToday);
      grpEl.appendChild(dayHead);

      for (const evt of [...group.AllDayEvents, ...group.TimedEvents]) {
        const card = CreateBtn(doc, 'mj-cal-agenda-card', '', `cal-agenda-event-${evt.ExternalEventID}`);
        card.dataset['slot'] = evt.ColorSlot;
        card.dataset['selected'] = String(InboxIdsEqual(selectedEvent?.ID, evt.ID));
        const info = CreateEl(doc, 'div', 'mj-cal-source-meta');
        info.append(
          CreateEl(doc, 'span', 'mj-cal-card-primary', evt.Subject),
          CreateEl(
            doc,
            'span',
            'mj-cal-card-secondary',
            `${evt.IsAllDay ? 'All day' : formatTimeSpan(evt)} · ${evt.ProviderLabel}${evt.Location ? ` · ${evt.Location}` : ''}`,
          ),
        );
        const badges = CreateEl(doc, 'div', 'mj-cal-toolbar-right');
        if ((evt.ConflictEventIDs?.length ?? 0) > 0) {
          badges.appendChild(CreateEl(doc, 'span', 'mj-cal-conflict-tag', '⚠ Conflict'));
        }
        if ((evt.LinkedRecordCount ?? 0) > 0) {
          badges.appendChild(CreateEl(doc, 'span', 'mj-cal-provider-pill', `${evt.LinkedRecordCount} linked`));
        }
        card.append(info, badges);
        this.listeners.Add(card, 'click', () => {
          void this.selectEvent(evt);
        });
        grpEl.appendChild(card);
      }

      agenda.appendChild(grpEl);
    }

    return agenda;
  }

  private buildDossierDrawer(doc: Document, event: CalendarEventModel): HTMLElement {
    const drawer = CreateEl(doc, 'aside', 'mj-cal-dossier');
    drawer.setAttribute('aria-label', 'Meeting Prep Dossier');
    drawer.dataset['testid'] = 'cal-dossier-drawer';

    const source = this.sources.find((s) => s.SourceID === event.SourceID);
    const vis = ResolveCalendarFeatureVisibility(source, event);
    const dossier = this.activeDossier && InboxIdsEqual(this.activeDossier.Event.ID, event.ID) ? this.activeDossier : null;

    const head = CreateEl(doc, 'div', 'mj-cal-dossier-header');
    head.appendChild(CreateEl(doc, 'span', 'mj-cal-dossier-kicker', 'Meeting Prep Dossier'));
    const closeBtn = CreateBtn(doc, 'mj-cal-icon-btn', '×', 'cal-dossier-close-btn');
    closeBtn.setAttribute('aria-label', 'Close dossier');
    this.listeners.Add(closeBtn, 'click', () => {
      this.selectedEventId = null;
      this.activeDossier = null;
      this.render();
    });
    head.appendChild(closeBtn);
    drawer.appendChild(head);

    drawer.appendChild(CreateEl(doc, 'h3', 'mj-cal-dossier-title', event.Subject));

    const sub = CreateEl(doc, 'div', 'mj-cal-dossier-sub');
    let scheduleSummary: string;
    if (event.IsAllDay) {
      const civilStart = ExtractAllDayCivilDateKey(event.StartIso);
      const civilExclEnd = ExtractAllDayCivilDateKey(event.EndIso);
      const startDt = civilStart ? ParseCalendarDateKey(civilStart) : new Date(event.StartIso);
      const startTxt = startDt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
      const inclusiveEnd = civilStart && civilExclEnd && civilExclEnd > civilStart ? AddCalendarDays(civilExclEnd, -1) : civilStart;
      if (civilStart && inclusiveEnd && inclusiveEnd > civilStart) {
        const endTxt = ParseCalendarDateKey(inclusiveEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        scheduleSummary = `${startTxt} – ${endTxt} · All day`;
      } else {
        scheduleSummary = `${startTxt} · All day`;
      }
    } else {
      const dateLabel = new Date(event.StartIso).toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });
      scheduleSummary = `${dateLabel} · ${formatTimeSpan(event)}`;
    }
    sub.appendChild(CreateEl(doc, 'span', '', scheduleSummary));
    sub.appendChild(CreateEl(doc, 'span', 'mj-cal-provider-pill', event.ProviderLabel));
    if (vis.ShowRecurrenceBadge && event.RecurrenceSummary) {
      sub.appendChild(CreateEl(doc, 'span', 'mj-cal-tz-pill', event.RecurrenceSummary));
    }
    drawer.appendChild(sub);

    // Primary Actions Row — Primary Action Button ALWAYS leftmost!
    const actionsRow = CreateEl(doc, 'div', 'mj-cal-dossier-actions');
    const safeJoin = ValidateSafeMeetingJoinUrl(event.OnlineMeetingUrl);
    if (safeJoin) {
      const joinBtn = CreateBtn(
        doc,
        'mj-cal-btn mj-cal-btn-primary',
        FormatJoinMeetingButtonLabel(event.OnlineMeetingProvider),
        'cal-dossier-join-btn',
      );
      this.listeners.Add(joinBtn, 'click', () => {
        doc.defaultView?.open(safeJoin, '_blank', 'noopener,noreferrer');
      });
      actionsRow.appendChild(joinBtn);
    }
    const hasAuthoritativeDossier = Boolean(dossier && InboxIdsEqual(dossier.Event.ID, event.ID));
    const authoritativeEvent = hasAuthoritativeDossier ? dossier!.Event : event;
    const isEffectivelyPrivate = Boolean(authoritativeEvent.IsPrivate || event.IsPrivate);
    const awaitingAuthoritativeDossier =
      Boolean(this.callbacks.OnLoadEventDossier) && (this.isLoadingDossier || !hasAuthoritativeDossier);
    const canSafelyEdit =
      vis.CanEditEvent &&
      Boolean(this.callbacks.OnUpdateEvent) &&
      !isEffectivelyPrivate &&
      authoritativeEvent.IsEditableComplete !== false;
    if (canSafelyEdit) {
      const editBtn = CreateBtn(
        doc,
        safeJoin ? 'mj-cal-btn' : 'mj-cal-btn mj-cal-btn-primary',
        awaitingAuthoritativeDossier ? 'Loading…' : 'Edit Event',
        'cal-dossier-edit-btn',
      );
      editBtn.disabled = awaitingAuthoritativeDossier;
      if (awaitingAuthoritativeDossier) {
        editBtn.title = 'Loading full event details before editing';
      }
      this.listeners.Add(editBtn, 'click', () => {
        if (editBtn.disabled) return;
        this.eventModalCtrl.Open({
          Sources: this.sources,
          ExistingEvents: this.events,
          EventToEdit: authoritativeEvent,
        });
      });
      actionsRow.appendChild(editBtn);
    }
    if (vis.CanCancelEvent && this.callbacks.OnCancelEvent) {
      const cancelBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-danger', 'Cancel', 'cal-dossier-cancel-btn');
      this.listeners.Add(cancelBtn, 'click', () => {
        if (!this.callbacks.OnCancelEvent) return;
        void this.callbacks.OnCancelEvent(event).then((res) => {
          if (this.isWorkspaceDestroyed || !res.Success) return;
          this.dossierRequestGen++;
          this.isLoadingDossier = false;
          this.events = this.events.filter((e) => !InboxIdsEqual(e.ID, event.ID));
          if (InboxIdsEqual(this.selectedEventId, event.ID)) {
            this.selectedEventId = null;
            this.activeDossier = null;
          }
          this.render();
        });
      });
      actionsRow.appendChild(cancelBtn);
    }
    if (actionsRow.childElementCount > 0) drawer.appendChild(actionsRow);

    // Capability-gated RSVP bar for non-organizer invitations
    if (vis.CanRespondRSVP && this.callbacks.OnRespondToEvent) {
      const rsvpRow = CreateEl(doc, 'div', 'mj-cal-rsvp-row');
      rsvpRow.dataset['testid'] = 'cal-dossier-rsvp-bar';
      const evtKey = event.ID.toLowerCase();
      const isPending = this.pendingRsvpEventIds.has(evtKey);
      const choices: Array<{ Label: string; Value: 'Accept' | 'TentativelyAccept' | 'Decline'; Status: CalendarEventModel['ResponseStatus'] }> = [
        { Label: 'Accept', Value: 'Accept', Status: 'Accepted' },
        { Label: 'Tentative', Value: 'TentativelyAccept', Status: 'Tentative' },
        { Label: 'Decline', Value: 'Decline', Status: 'Declined' },
      ];
      for (const ch of choices) {
        const btn = CreateBtn(doc, 'mj-cal-rsvp-btn', ch.Label, `cal-dossier-rsvp-${ch.Value}`);
        btn.dataset['rsvp'] = ch.Value;
        btn.setAttribute('aria-pressed', String(event.ResponseStatus === ch.Status));
        btn.disabled = isPending;
        this.listeners.Add(btn, 'click', () => {
          if (!this.callbacks.OnRespondToEvent || this.pendingRsvpEventIds.has(evtKey)) return;
          const previousStatus = event.ResponseStatus;
          this.pendingRsvpEventIds.add(evtKey);
          this.rsvpErrorByEventId.delete(evtKey);
          event.ResponseStatus = ch.Status;
          this.render();
          void Promise.resolve(this.callbacks.OnRespondToEvent(event, ch.Value))
            .then((res) => {
              if (this.isWorkspaceDestroyed) return;
              if (!res || !res.Success) {
                event.ResponseStatus = previousStatus;
                this.rsvpErrorByEventId.set(evtKey, res?.ErrorMessage ?? 'Unable to update RSVP.');
              }
            })
            .catch((err) => {
              if (this.isWorkspaceDestroyed) return;
              event.ResponseStatus = previousStatus;
              this.rsvpErrorByEventId.set(evtKey, err instanceof Error ? err.message : 'Unable to update RSVP.');
            })
            .finally(() => {
              this.pendingRsvpEventIds.delete(evtKey);
              if (!this.isWorkspaceDestroyed) this.render();
            });
        });
        rsvpRow.appendChild(btn);
      }
      drawer.appendChild(rsvpRow);
      const rsvpErr = this.rsvpErrorByEventId.get(evtKey);
      if (rsvpErr) {
        const errEl = CreateEl(doc, 'div', 'mj-cal-conflict-alert', rsvpErr);
        errEl.dataset['testid'] = 'cal-dossier-rsvp-error';
        drawer.appendChild(errEl);
      }
    }

    // Conflict warning block
    const conflicts = dossier?.Conflicts ?? [];
    if (conflicts.length > 0 || (event.ConflictEventIDs?.length ?? 0) > 0) {
      const conflictNames =
        conflicts.length > 0
          ? conflicts.map((c) => c.Subject || 'Busy').join(', ')
          : this.events
              .filter((other) => (event.ConflictEventIDs ?? []).some((cid) => InboxIdsEqual(cid, other.ID)))
              .map((other) => other.Subject)
              .join(', ');
      const alertEl = CreateEl(
        doc,
        'div',
        'mj-cal-conflict-alert',
        `Schedule overlap: conflicts with ${conflictNames || 'another meeting'}.`,
      );
      alertEl.dataset['testid'] = 'cal-dossier-conflict-alert';
      drawer.appendChild(alertEl);
    }

    // Attendees section
    if (event.Attendees.length > 0) {
      const attSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
      attSec.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Attendees (${event.Attendees.length})`));
      for (const att of event.Attendees) {
        const row = CreateEl(doc, 'div', 'mj-cal-attendee-row');
        const label = att.DisplayName ? `${att.DisplayName}` : att.Email;
        row.appendChild(
          CreateEl(doc, 'span', 'mj-cal-attendee-name', att.IsOrganizer ? `${label} (Organizer)` : label),
        );
        const status = CreateEl(
          doc,
          'span',
          'mj-cal-attendee-rsvp',
          att.Response === 'None' ? 'Pending' : att.Response,
        );
        status.dataset['status'] = att.Response;
        row.appendChild(status);
        attSec.appendChild(row);
      }
      drawer.appendChild(attSec);
    }

    // Connected Records (MJ: Calendar Event Links)
    const recSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
    const recHead = CreateEl(doc, 'div', 'mj-cal-dossier-section-head');
    const linkedRecords = dossier?.LinkedRecords ?? [];
    recHead.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Connected Records (${linkedRecords.length})`));
    if (this.callbacks.OnAttachEventToRecord) {
      const attachBtn = CreateBtn(doc, 'mj-cal-myday-link', '+ Attach', 'cal-dossier-attach-btn');
      this.listeners.Add(attachBtn, 'click', () => this.callbacks.OnAttachEventToRecord?.(event));
      recHead.appendChild(attachBtn);
    }
    recSec.appendChild(recHead);
    if (this.isLoadingDossier) {
      recSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'Loading linked records...'));
    } else if (linkedRecords.length === 0) {
      recSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No linked MJ records yet.'));
    } else {
      for (const rec of linkedRecords) {
        const card = CreateBtn(doc, 'mj-cal-record-card', '', `cal-dossier-record-${rec.RecordID}`);
        card.append(
          CreateEl(doc, 'span', 'mj-cal-card-primary', rec.DisplayName),
          CreateEl(doc, 'span', 'mj-cal-card-secondary', rec.Subtitle ?? `${rec.EntityName} · ${rec.RecordID}`),
        );
        this.listeners.Add(card, 'click', () => this.callbacks.OnOpenRecord?.(rec.EntityName, rec.RecordID));
        recSec.appendChild(card);
      }
    }
    drawer.appendChild(recSec);

    // Related Inbox Threads
    const thSec = CreateEl(doc, 'div', 'mj-cal-dossier-section');
    const relatedThreads = dossier?.RelatedThreads ?? [];
    thSec.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', `Related Inbox Threads (${relatedThreads.length})`));
    if (relatedThreads.length === 0) {
      thSec.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No related Inbox conversations found.'));
    } else {
      for (const th of relatedThreads) {
        const card = CreateBtn(doc, 'mj-cal-thread-card', '', `cal-dossier-thread-${th.ThreadID}`);
        card.append(
          CreateEl(doc, 'span', 'mj-cal-card-primary', th.Subject),
          CreateEl(doc, 'span', 'mj-cal-card-secondary', `${th.ParticipantSummary} · ${th.ChannelName}`),
        );
        this.listeners.Add(card, 'click', () => this.callbacks.OnOpenThread?.(th.ThreadID));
        thSec.appendChild(card);
      }
    }
    drawer.appendChild(thSec);

    return drawer;
  }

  private formatRangeTitle(): string {
    const anchor = ParseCalendarDateKey(this.anchorDateKey);
    if (this.viewMode === 'day') {
      return anchor.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    }
    let first: Date;
    let last: Date;
    if (this.viewMode === 'agenda') {
      first = anchor;
      last = ParseCalendarDateKey(AddCalendarDays(this.anchorDateKey, 6));
    } else {
      const week = ComputeWorkweekDateKeys(this.anchorDateKey);
      first = ParseCalendarDateKey(week[0]!);
      last = ParseCalendarDateKey(week[week.length - 1]!);
    }
    const sameMonth = first.getMonth() === last.getMonth();
    const startLabel = first.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    const endLabel = sameMonth
      ? `${last.getDate()}, ${last.getFullYear()}`
      : last.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    return `${startLabel} – ${endLabel}`;
  }
}

function formatHourLabel(hour24: number): string {
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${h12}:00 ${suffix}`;
}

function formatShortClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function formatTimeSpan(evt: CalendarEventModel): string {
  return `${formatShortClock(evt.StartIso)} – ${formatShortClock(evt.EndIso)}`;
}
