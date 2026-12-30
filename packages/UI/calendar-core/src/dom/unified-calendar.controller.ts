/**
 * Canonical L1 Vanilla DOM Unified Calendar Controller (`MJUnifiedCalendarController`).
 *
 * Powers BOTH:
 * 1. **Data Viewing** (`@memberjunction/ng-calendar`, `@memberjunction/display-core`, `@memberjunction/calendar-react`):
 *    Month / Week / Day / Agenda over entity `Records` + `Schema`, continuous multi-day span bars,
 *    Color-By legend, "+N more" overflow popover, DST-safe drag & keyboard reschedule, resize, quick-create.
 * 2. **Unified Inbox / Multi-Account Calendars** (`@memberjunction/inbox-core`, `@memberjunction/inbox-react`, `@memberjunction/ng-inbox-workspace`):
 *    Strictly prop/event-gated (all OFF by default so Data Viewing stays uncluttered):
 *    - `ShowCalendarSources` + `CalendarSources` + `OnToggleCalendarSource`
 *    - `ShowMiniMonth`
 *    - `ShowConflictIndicators` + `Conflicts` + `IncompleteSources`
 *    - `ShowRsvpIndicators` + `OnRespondRsvp` + `OnProposeNewTime`
 *    - `ShowCurrentTimeLine`
 *    - `ShowNewEventButton` + `OnCreateEvent` / `OnUpdateEvent` / `OnCancelEvent`
 *    - `ShowTimeZonePill`
 *    - `ShowDetailDrawer` + `ActiveDossier` + `OnLoadEventDossier` / `RenderDetailPanel`
 *    - `IsLoading` loading skeleton shimmer
 */

import type {
  CalendarAttendeeOption,
  CalendarDatasetSchemaLike,
  CalendarEventDossierModel,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarField,
  CalendarFreeBusyInterval,
  CalendarIncompleteSourceModel,
  CalendarItem,
  CalendarMode,
  CalendarRecordLike,
  CalendarRsvpAction,
  CalendarSourceSummary,
  UnifiedCalendarStateSnapshot,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import {
  AddDays,
  CalendarDayDelta,
  FormatIsoDateLocal,
  FormatRescheduledDateValue,
  StartOfDay,
} from '../engines/calendar-date.utils.js';
import {
  AddCalendarDays,
  ComputeWorkweekDateKeys,
  FormatCalendarDateKey,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { CalendarPlacementEngine } from '../engines/calendar-placement.engine.js';
import { MJCalendarEventModalController } from './calendar-event-modal.controller.js';
import {
  RenderDataCalendarBody,
  RenderDataCalendarColorLegend,
  type CalendarDataGridSlots,
} from './calendar-data-grid.renderer.js';
import { RenderCalendarDossierDrawer } from './calendar-dossier.renderer.js';
import {
  RenderCalendarEventsView,
  RenderCalendarLoadingSkeleton,
} from './calendar-events-grid.renderer.js';
import { RenderCalendarSidebar } from './calendar-sidebar.renderer.js';
import {
  CalendarDomListenerBag,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateHtmlEl,
  ResolveCalendarRecordKey,
} from './dom-helpers.js';

const DEFAULT_MAX_VISIBLE_LANES = 3; // Standard month cell visible event rows before "+N more"
const LIVE_CLOCK_REFRESH_MS = 60_000; // Refresh live current-time red indicator every 60 seconds
const DEFAULT_ENABLED_MODES: readonly CalendarMode[] = ['month', 'week', 'day', 'agenda'];
const WORKWEEK_STEP_DAYS = 7; // Weekly navigation increment for Week and Agenda modes
const AGENDA_LOOKAHEAD_DAYS = 6; // Rolling 7-day inclusive end offset for Agenda range headers
const WINDOW_BUFFER_DAYS = 7; // Pre/post lookaround window emitted on date-range changes

const MONTH_YEAR_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const SHORT_MONTH_DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const FULL_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** Custom DOM slot hooks supported by {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarSlotHooks extends CalendarDataGridSlots {
  RenderToolbar?: (container: HTMLElement) => void;
  RenderDetailPanel?: (container: HTMLElement, event: CalendarEventModel, dossier: CalendarEventDossierModel | null) => void;
}

/** Event callbacks exposed by {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarCallbacks {
  OnViewModeChanged?: (mode: CalendarMode) => void;
  OnBeforeModeChange?: (currentMode: CalendarMode, nextMode: CalendarMode) => boolean;
  OnDateRangeChanged?: (windowStartIso: string, windowEndIso: string, anchorDateKey: string) => void;
  OnToggleCalendarSource?: (sourceId: string, visible: boolean) => void;
  OnEventClick?: (event: CalendarEventModel) => void;
  OnEventDoubleClick?: (event: CalendarEventModel) => void;
  OnRecordSelect?: (eventKey: string, item: CalendarItem) => void;
  OnRecordActivate?: (eventKey: string, item: CalendarItem) => void;
  OnBeforeRecordMove?: (eventKey: string, item: CalendarItem, targetDay: Date, deltaDays: number, patch: Readonly<Record<string, string>>) => boolean;
  OnAfterRecordMove?: (eventKey: string, item: CalendarItem, targetDay: Date, deltaDays: number, patch: Readonly<Record<string, string>>) => void;
  OnBeforeRecordResize?: (eventKey: string, item: CalendarItem, nextEndDate: Date, deltaEndDays: number, patch: Readonly<Record<string, string>>) => boolean;
  OnAfterRecordResize?: (eventKey: string, item: CalendarItem, nextEndDate: Date, deltaEndDays: number, patch: Readonly<Record<string, string>>) => void;
  OnBeforeQuickCreate?: (day: Date, dateIso: string) => boolean;
  OnAfterQuickCreate?: (day: Date, dateIso: string) => void;
  OnSlotClick?: (dateKey: string, startHour?: number) => void;
  OnLoadEventDossier?: (event: CalendarEventModel) => Promise<CalendarEventDossierModel | null>;
  OnCreateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnUpdateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnCancelEvent?: (event: CalendarEventModel) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnRespondRsvp?: (event: CalendarEventModel, response: CalendarRsvpAction) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnProposeNewTime?: (event: CalendarEventModel) => void;
  OnAttachEventToRecord?: (event: CalendarEventModel) => void;
  OnOpenRecord?: (entityName: string, recordId: string) => void;
  OnOpenThread?: (threadId: string) => void;
  OnSearchAttendees?: (query: string) => Promise<CalendarAttendeeOption[]>;
  OnAfterRefresh?: () => void;
}

/** Configuration options for {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarOptions {
  /** Optional container to mount immediately on construction. */
  Container?: HTMLElement;
  /** Data-Viewing records (clean entity calendar mode when `Events` is omitted). */
  Records?: CalendarRecordLike[];
  Schema?: CalendarDatasetSchemaLike | null;
  StartField?: string;
  EndField?: string;
  TitleField?: string;
  ColorByField?: string;
  RowKeyField?: string;
  DeniedFields?: readonly string[];
  MaxVisibleLanes?: number;
  ShowColorLegend?: boolean;
  AllowDragReschedule?: boolean;
  AllowResize?: boolean;
  EnableQuickCreate?: boolean;
  ReadOnly?: boolean;
  KeyboardNavigation?: boolean;
  AriaLabel?: string;
  EmptyMessage?: string;

  /** Rich Multi-Account / Inbox Calendar events (enables timed overlap layout & multi-source mode). */
  Events?: CalendarEventModel[];
  /** Opt-in: show multi-account calendar sources sidebar (default `false`). */
  ShowCalendarSources?: boolean;
  CalendarSources?: CalendarSourceSummary[];
  /** Opt-in: show 6x7 mini-month navigator in sidebar (default `false`, or `true` when `ShowCalendarSources` is true unless set `false`). */
  ShowMiniMonth?: boolean;
  /** Opt-in: show conflict overlap tags & incomplete-coverage banner (default `false`). */
  ShowConflictIndicators?: boolean;
  Conflicts?: CalendarFreeBusyInterval[];
  IncompleteSources?: CalendarIncompleteSourceModel[];
  /** Opt-in: show RSVP checkmarks on cards & RSVP action bar in detail drawer (default `false`). */
  ShowRsvpIndicators?: boolean;
  /** Opt-in: show live red current-time indicator on Week/Day grids (default `false`). */
  ShowCurrentTimeLine?: boolean;
  /** Opt-in: show loading skeleton shimmer (default `false`). */
  IsLoading?: boolean;
  /** Opt-in: show leftmost primary "+ New Event" button & built-in event modal (default `false`). */
  ShowNewEventButton?: boolean;
  /** Opt-in: show active IANA timezone indicator pill in toolbar (default `false`). */
  ShowTimeZonePill?: boolean;
  /** Opt-in: show Meeting Prep Dossier / Detail drawer when an event is selected (default `false`). */
  ShowDetailDrawer?: boolean;
  ActiveDossier?: CalendarEventDossierModel | null;
  IsLoadingDossier?: boolean;

  /** Active view mode (`month` | `week` | `day` | `agenda`). */
  Mode?: CalendarMode;
  /** Mode buttons displayed in toolbar switcher. */
  EnabledModes?: readonly CalendarMode[];
  /** Display 5-day Mon-Fri workweek in rich-events Week mode (default `true` for rich events, `false` for records). */
  WorkweekOnly?: boolean;
  AnchorDate?: Date;
  AnchorDateKey?: string;
  Now?: Date;
  SelectedEventID?: string | null;
  TestId?: string;
  Slots?: UnifiedCalendarSlotHooks;
  Callbacks?: UnifiedCalendarCallbacks;
}

/**
 * Canonical L1 Vanilla DOM Calendar controller powering both Data Viewing and Unified Inbox.
 */
export class MJUnifiedCalendarController {
  private container: HTMLElement | null = null;
  private isDestroyed = false;

  // Data-Viewing inputs
  private records: CalendarRecordLike[] = [];
  private schema: CalendarDatasetSchemaLike | null = null;
  private startField = '';
  private endField = '';
  private titleField = 'Name';
  private colorByField = '';
  private rowKeyField = 'ID';
  private deniedFields = new Set<string>();
  private maxVisibleLanes = DEFAULT_MAX_VISIBLE_LANES;
  private showColorLegend = true;
  private allowDragReschedule = true;
  private allowResize = true;
  private enableQuickCreate = false;
  private readOnly = false;
  private keyboardNavigation = true;
  private ariaLabel = 'Calendar';
  private emptyMessage = 'No dated records to display.';

  // Rich Event / Multi-Account gated features (all OFF by default!)
  private hasRichEvents = false;
  private events: CalendarEventModel[] = [];
  private sources: CalendarSourceSummary[] = [];
  private showCalendarSources = false;
  private showMiniMonth: boolean | undefined;
  private showConflictIndicators = false;
  private externalConflicts: CalendarFreeBusyInterval[] = [];
  private incompleteSources: CalendarIncompleteSourceModel[] = [];
  private showRsvpIndicators = false;
  private showCurrentTimeLine = false;
  private isLoading = false;
  private showNewEventButton = false;
  private showTimeZonePill = false;
  private showDetailDrawer = false;
  private activeDossier: CalendarEventDossierModel | null = null;
  private isLoadingDossier = false;

  // Shared navigation & interaction state
  private mode: CalendarMode = 'month';
  private enabledModes: readonly CalendarMode[] = DEFAULT_ENABLED_MODES;
  private workweekOnly: boolean | undefined;
  private anchorDate: Date;
  private now: Date;
  private readonly hasFixedNow: boolean;
  private selectedEventId: string | null = null;
  private overflowPopoverDayIso: string | null = null;
  private draggingState: { Key: string; FirstDay: Date } | null = null;
  private testId: string | undefined;
  private slots: UnifiedCalendarSlotHooks = {};
  private callbacks: UnifiedCalendarCallbacks = {};

  // Async coordination & DOM resources
  private dossierRequestGen = 0;
  private readonly pendingRsvpEventIds = new Set<string>();
  private readonly rsvpErrorByEventId = new Map<string, string>();
  private liveClockTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new CalendarDomListenerBag();
  private modalHostEl: HTMLElement | null = null;
  private readonly eventModalCtrl: MJCalendarEventModalController;

  constructor(options: UnifiedCalendarOptions = {}) {
    this.hasFixedNow = Boolean(options.Now);
    this.now = options.Now ?? new Date();
    this.anchorDate = options.AnchorDateKey
      ? ParseCalendarDateKey(options.AnchorDateKey)
      : StartOfDay(options.AnchorDate ?? this.now);

    this.eventModalCtrl = this.createEventModalController();
    this.applyOptions(options, true);

    if (options.Container) {
      this.Mount(options.Container);
    }
  }

  public get IsMounted(): boolean {
    return this.container !== null && !this.isDestroyed;
  }

  public get IsDestroyed(): boolean {
    return this.isDestroyed;
  }

  public get Mode(): CalendarMode {
    return this.mode;
  }

  public get AnchorDate(): Date {
    return new Date(this.anchorDate.getTime());
  }

  public get Records(): CalendarRecordLike[] {
    return this.records;
  }

  public get Events(): CalendarEventModel[] {
    return this.events;
  }

  public Mount(container: HTMLElement): void {
    if (this.isDestroyed) return;
    this.container = container;
    this.ensureLiveClock();
    this.Refresh();
  }

  public Update(options: Partial<UnifiedCalendarOptions>): void {
    if (this.isDestroyed) return;
    this.applyOptions(options, false);
    this.ensureLiveClock();
    if (this.container) this.Refresh();
  }

  public Refresh(): void {
    if (!this.container || this.isDestroyed) return;
    this.render();
    this.callbacks.OnAfterRefresh?.();
  }

  public SetMode(nextMode: CalendarMode): boolean {
    if (this.isDestroyed) return false;
    if (nextMode === this.mode) return true;
    if (this.callbacks.OnBeforeModeChange && !this.callbacks.OnBeforeModeChange(this.mode, nextMode)) {
      return false;
    }
    this.mode = nextMode;
    this.overflowPopoverDayIso = null;
    this.callbacks.OnViewModeChanged?.(nextMode);
    if (this.container) this.Refresh();
    return true;
  }

  public Today(): void {
    if (this.isDestroyed) return;
    this.anchorDate = StartOfDay(this.now);
    this.overflowPopoverDayIso = null;
    this.emitDateRangeChange();
    if (this.container) this.Refresh();
  }

  public Next(): void {
    if (this.isDestroyed) return;
    this.stepPeriod(1);
  }

  public Previous(): void {
    if (this.isDestroyed) return;
    this.stepPeriod(-1);
  }

  public SelectDate(dateKey: string): void {
    if (this.isDestroyed) return;
    this.anchorDate = ParseCalendarDateKey(dateKey);
    this.overflowPopoverDayIso = null;
    this.emitDateRangeChange();
    if (this.container) this.Refresh();
  }

  public OpenCreateModal(defaultDateKey?: string, defaultStartHour?: number): void {
    if (this.isDestroyed) return;
    this.eventModalCtrl.Open({
      Sources: this.sources,
      ExistingEvents: this.events,
      DefaultDateKey: defaultDateKey ?? FormatCalendarDateKey(this.anchorDate),
      DefaultStartHour: defaultStartHour,
    });
  }

  public SelectEventByID(eventId: string | null): void {
    if (this.isDestroyed) return;
    this.selectedEventId = eventId;
    if (this.hasRichEvents) {
      const evt = eventId ? this.events.find((e) => CalendarIdsEqual(e.ID, eventId)) ?? null : null;
      if (evt) {
        void this.selectRichEvent(evt);
        return;
      }
      this.activeDossier = null;
    }
    if (this.container) this.Refresh();
  }

  public MoveEvent(eventKey: string, deltaDays: number): boolean {
    if (this.isDestroyed || this.readOnly || !this.allowDragReschedule || deltaDays === 0) return false;
    const fields = this.resolveRecordFields();
    const startField = fields.Start ?? { Name: this.startField || 'StartDate', DateOnly: true };
    const idx = this.records.findIndex((r, i) => CalendarIdsEqual(ResolveCalendarRecordKey(r, this.rowKeyField, i), eventKey));
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;

    const nextStart = AddDays(item.Start, deltaDays);
    const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(item, nextStart, startField, fields.End);
    if (this.callbacks.OnBeforeRecordMove && !this.callbacks.OnBeforeRecordMove(eventKey, item, nextStart, deltaDays, patch)) {
      return false;
    }
    this.records[idx] = { ...rec, ...patch };
    const hadFocus = Boolean(this.container && this.container.contains(this.container.ownerDocument.activeElement));
    if (this.container) {
      this.Refresh();
      if (hadFocus) {
        const movedPill = this.container.querySelector<HTMLElement>(`[data-event-key="${eventKey}"]`);
        movedPill?.focus();
      }
    }
    this.callbacks.OnAfterRecordMove?.(eventKey, item, nextStart, deltaDays, patch);
    return true;
  }

  public ResizeEvent(eventKey: string, nextEndDate: Date): boolean {
    if (this.isDestroyed || this.readOnly || !this.allowResize || !this.allowDragReschedule) return false;
    const fields = this.resolveRecordFields();
    const startField = fields.Start ?? { Name: this.startField || 'StartDate', DateOnly: true };
    const endField = fields.End ?? { Name: this.endField || startField.Name, DateOnly: startField.DateOnly };
    const idx = this.records.findIndex((r, i) => CalendarIdsEqual(ResolveCalendarRecordKey(r, this.rowKeyField, i), eventKey));
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;

    const clampedEnd = StartOfDay(nextEndDate) < item.FirstDay ? item.FirstDay : StartOfDay(nextEndDate);
    const deltaEndDays = CalendarDayDelta(item.LastDay, clampedEnd);
    const patch: Record<string, string> = {
      [endField.Name]: FormatRescheduledDateValue(clampedEnd, endField.DateOnly),
    };
    if (this.callbacks.OnBeforeRecordResize && !this.callbacks.OnBeforeRecordResize(eventKey, item, clampedEnd, deltaEndDays, patch)) {
      return false;
    }
    this.records[idx] = { ...rec, ...patch };
    if (this.container) this.Refresh();
    this.callbacks.OnAfterRecordResize?.(eventKey, item, clampedEnd, deltaEndDays, patch);
    return true;
  }

  public QuickCreate(day: Date): boolean {
    if (this.isDestroyed || this.readOnly || !this.enableQuickCreate) return false;
    const dateIso = FormatIsoDateLocal(day);
    if (this.callbacks.OnBeforeQuickCreate && !this.callbacks.OnBeforeQuickCreate(day, dateIso)) {
      return false;
    }
    this.callbacks.OnAfterQuickCreate?.(day, dateIso);
    return true;
  }

  public GetState(): UnifiedCalendarStateSnapshot {
    return {
      Mode: this.mode,
      AnchorDateIso: FormatIsoDateLocal(this.anchorDate),
      SelectedEventID: this.selectedEventId,
    };
  }

  public RestoreState(state: Partial<UnifiedCalendarStateSnapshot> | null | undefined): void {
    if (!state || this.isDestroyed) return;
    if (state.Mode) this.mode = state.Mode;
    if (state.AnchorDateIso) this.anchorDate = ParseCalendarDateKey(state.AnchorDateIso);
    if (state.SelectedEventID !== undefined) this.selectedEventId = state.SelectedEventID;
    if (this.container) this.Refresh();
  }

  public Destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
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

  private applyOptions(options: Partial<UnifiedCalendarOptions>, isInit: boolean): void {
    if (options.Records !== undefined) this.records = [...options.Records];
    if (options.Schema !== undefined) this.schema = options.Schema ?? null;
    if (options.StartField !== undefined) this.startField = options.StartField;
    if (options.EndField !== undefined) this.endField = options.EndField;
    if (options.TitleField !== undefined) this.titleField = options.TitleField || 'Name';
    if (options.ColorByField !== undefined) this.colorByField = options.ColorByField;
    if (options.RowKeyField !== undefined) this.rowKeyField = options.RowKeyField || 'ID';
    if (options.DeniedFields !== undefined) {
      this.deniedFields = new Set(options.DeniedFields.map((f) => f.trim().toLowerCase()));
    }
    if (typeof options.MaxVisibleLanes === 'number') this.maxVisibleLanes = options.MaxVisibleLanes;
    if (typeof options.ShowColorLegend === 'boolean') this.showColorLegend = options.ShowColorLegend;
    if (typeof options.AllowDragReschedule === 'boolean') this.allowDragReschedule = options.AllowDragReschedule;
    if (typeof options.AllowResize === 'boolean') this.allowResize = options.AllowResize;
    if (typeof options.EnableQuickCreate === 'boolean') this.enableQuickCreate = options.EnableQuickCreate;
    if (typeof options.ReadOnly === 'boolean') this.readOnly = options.ReadOnly;
    if (typeof options.KeyboardNavigation === 'boolean') this.keyboardNavigation = options.KeyboardNavigation;
    if (options.AriaLabel !== undefined) this.ariaLabel = options.AriaLabel;
    if (options.EmptyMessage !== undefined) this.emptyMessage = options.EmptyMessage;

    if (options.Events !== undefined) {
      this.hasRichEvents = true;
      this.events = [...options.Events];
    }
    if (options.CalendarSources !== undefined) {
      const prevVis = new Map(this.sources.map((s) => [s.SourceID, s.Visible]));
      this.sources = options.CalendarSources.map((s) => ({
        ...s,
        Visible: !isInit && prevVis.has(s.SourceID) ? prevVis.get(s.SourceID)! : s.Visible,
      }));
    }
    if (typeof options.ShowCalendarSources === 'boolean') this.showCalendarSources = options.ShowCalendarSources;
    if (options.ShowMiniMonth !== undefined) this.showMiniMonth = options.ShowMiniMonth;
    if (typeof options.ShowConflictIndicators === 'boolean') this.showConflictIndicators = options.ShowConflictIndicators;
    if (options.Conflicts !== undefined) this.externalConflicts = [...options.Conflicts];
    if (options.IncompleteSources !== undefined) this.incompleteSources = [...options.IncompleteSources];
    if (typeof options.ShowRsvpIndicators === 'boolean') this.showRsvpIndicators = options.ShowRsvpIndicators;
    if (typeof options.ShowCurrentTimeLine === 'boolean') this.showCurrentTimeLine = options.ShowCurrentTimeLine;
    if (typeof options.IsLoading === 'boolean') this.isLoading = options.IsLoading;
    if (typeof options.ShowNewEventButton === 'boolean') this.showNewEventButton = options.ShowNewEventButton;
    if (typeof options.ShowTimeZonePill === 'boolean') this.showTimeZonePill = options.ShowTimeZonePill;
    if (typeof options.ShowDetailDrawer === 'boolean') this.showDetailDrawer = options.ShowDetailDrawer;
    if (options.ActiveDossier !== undefined) this.activeDossier = options.ActiveDossier;
    if (typeof options.IsLoadingDossier === 'boolean') this.isLoadingDossier = options.IsLoadingDossier;

    if (options.EnabledModes) this.enabledModes = [...options.EnabledModes];
    if (options.WorkweekOnly !== undefined) this.workweekOnly = options.WorkweekOnly;
    if (options.Mode) {
      this.mode = options.Mode;
    } else if (isInit && this.hasRichEvents) {
      this.mode = 'week';
    }
    if (options.Now) this.now = options.Now;
    if (options.AnchorDateKey) this.anchorDate = ParseCalendarDateKey(options.AnchorDateKey);
    else if (options.AnchorDate) this.anchorDate = StartOfDay(options.AnchorDate);
    if (options.SelectedEventID !== undefined) this.selectedEventId = options.SelectedEventID;
    if (options.TestId !== undefined) this.testId = options.TestId;
    if (options.Slots) this.slots = { ...this.slots, ...options.Slots };
    if (options.Callbacks) this.callbacks = { ...this.callbacks, ...options.Callbacks };
  }

  private ensureLiveClock(): void {
    if (!this.showCurrentTimeLine || this.hasFixedNow || this.liveClockTimer || !this.container) return;
    this.liveClockTimer = setInterval(() => {
      if (this.isDestroyed || !this.container) return;
      this.now = new Date();
      this.Refresh();
    }, LIVE_CLOCK_REFRESH_MS);
  }

  private stepPeriod(direction: -1 | 1): void {
    if (this.hasRichEvents && this.mode !== 'month') {
      const stepDays = this.mode === 'day' ? 1 : WORKWEEK_STEP_DAYS;
      this.anchorDate = ParseCalendarDateKey(AddCalendarDays(FormatCalendarDateKey(this.anchorDate), stepDays * direction));
    } else {
      this.anchorDate = CalendarPlacementEngine.ShiftAnchor(this.mode, this.anchorDate, direction);
    }
    this.overflowPopoverDayIso = null;
    this.emitDateRangeChange();
    if (this.container) this.Refresh();
  }

  private emitDateRangeChange(): void {
    if (!this.callbacks.OnDateRangeChanged) return;
    const anchorKey = FormatCalendarDateKey(this.anchorDate);
    const startKey = AddCalendarDays(anchorKey, -WINDOW_BUFFER_DAYS);
    const endKey = AddCalendarDays(anchorKey, WINDOW_BUFFER_DAYS * 2);
    this.callbacks.OnDateRangeChanged(
      ParseCalendarDateKey(startKey).toISOString(),
      ParseCalendarDateKey(endKey).toISOString(),
      anchorKey,
    );
  }

  private resolveRecordFields(): { Start: CalendarField | null; End: CalendarField | null } {
    if (this.startField) {
      const schemaStart = this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.startField.toLowerCase());
      const schemaEnd = this.endField
        ? this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.endField.toLowerCase())
        : undefined;
      const start: CalendarField = {
        Name: schemaStart?.Name ?? this.startField,
        DateOnly: Boolean(schemaStart?.IsDateOnly || schemaStart?.DataType === 'date'),
      };
      const end: CalendarField | null =
        this.endField && this.endField.toLowerCase() !== this.startField.toLowerCase()
          ? {
              Name: schemaEnd?.Name ?? this.endField,
              DateOnly: Boolean(schemaEnd?.IsDateOnly || schemaEnd?.DataType === 'date'),
            }
          : null;
      return { Start: start, End: end };
    }
    return CalendarPlacementEngine.ResolveFields(this.schema, undefined, this.endField || undefined);
  }

  private getVisibleRichEvents(): CalendarEventModel[] {
    if (this.sources.length === 0) return this.events.filter((e) => !e.IsCancelled);
    const hidden = new Set(this.sources.filter((s) => !s.Visible).map((s) => s.SourceID.toLowerCase()));
    return this.events.filter((e) => !e.IsCancelled && !hidden.has(e.SourceID.toLowerCase()));
  }

  private getSelectedRichEvent(): CalendarEventModel | null {
    if (!this.selectedEventId) return null;
    return this.events.find((e) => CalendarIdsEqual(e.ID, this.selectedEventId)) ?? null;
  }

  private async selectRichEvent(event: CalendarEventModel): Promise<void> {
    this.selectedEventId = event.ID;
    this.callbacks.OnEventClick?.(event);
    if (!this.showDetailDrawer) {
      this.Refresh();
      return;
    }
    if (this.callbacks.OnLoadEventDossier) {
      const reqGen = ++this.dossierRequestGen;
      this.isLoadingDossier = true;
      this.Refresh();
      try {
        const dossier = await this.callbacks.OnLoadEventDossier(event);
        if (!this.isDestroyed && reqGen === this.dossierRequestGen) {
          this.activeDossier = dossier;
        }
      } finally {
        if (!this.isDestroyed && reqGen === this.dossierRequestGen) {
          this.isLoadingDossier = false;
          this.Refresh();
        }
      }
    } else {
      this.Refresh();
    }
  }

  private handleRsvpResponse(event: CalendarEventModel, action: CalendarRsvpAction): void {
    const handler = this.callbacks.OnRespondRsvp;
    const evtKey = event.ID.toLowerCase();
    if (!handler || this.pendingRsvpEventIds.has(evtKey)) return;

    const previousStatus = event.ResponseStatus;
    const nextStatus = action === 'Accept' ? 'Accepted' : action === 'TentativelyAccept' ? 'Tentative' : 'Declined';
    this.pendingRsvpEventIds.add(evtKey);
    this.rsvpErrorByEventId.delete(evtKey);
    event.ResponseStatus = nextStatus;
    this.Refresh();

    void Promise.resolve(handler(event, action))
      .then((res) => {
        if (this.isDestroyed) return;
        if (!res || !res.Success) {
          event.ResponseStatus = previousStatus;
          this.rsvpErrorByEventId.set(evtKey, res?.ErrorMessage ?? 'Unable to update RSVP.');
        }
      })
      .catch((err) => {
        if (this.isDestroyed) return;
        event.ResponseStatus = previousStatus;
        this.rsvpErrorByEventId.set(evtKey, err instanceof Error ? err.message : 'Unable to update RSVP.');
      })
      .finally(() => {
        this.pendingRsvpEventIds.delete(evtKey);
        if (!this.isDestroyed) this.Refresh();
      });
  }

  private createEventModalController(): MJCalendarEventModalController {
    return new MJCalendarEventModalController({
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
          this.dossierRequestGen++;
          this.isLoadingDossier = false;
          const savedEvent = res.Event;
          const idx = this.events.findIndex((e) => CalendarIdsEqual(e.ID, savedEvent.ID));
          if (idx >= 0) this.events[idx] = savedEvent;
          else this.events.push(savedEvent);
          this.selectedEventId = savedEvent.ID;
          if (this.activeDossier && CalendarIdsEqual(this.activeDossier.Event.ID, savedEvent.ID)) {
            const isPriv = Boolean(savedEvent.IsPrivate || this.activeDossier.Event.IsPrivate);
            this.activeDossier = {
              ...this.activeDossier,
              Event: {
                ...savedEvent,
                IsPrivate: isPriv,
                IsEditableComplete: isPriv ? false : (savedEvent.IsEditableComplete ?? true),
              },
            };
            this.Refresh();
          } else if (this.callbacks.OnLoadEventDossier) {
            this.activeDossier = null;
            void this.selectRichEvent(savedEvent);
          } else {
            this.activeDossier = null;
            this.Refresh();
          }
        }
        return { Success: res.Success, ErrorMessage: res.ErrorMessage };
      },
    });
  }

  private render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const today = StartOfDay(this.now);
    const todayKey = FormatCalendarDateKey(today);
    const anchorDateKey = FormatCalendarDateKey(this.anchorDate);

    const wantSidebar = this.showCalendarSources || this.showMiniMonth === true;
    const showMiniMonth = this.showMiniMonth !== undefined ? this.showMiniMonth : this.showCalendarSources;

    const rootClass = this.hasRichEvents || wantSidebar ? 'mj-cal-shell mj-cal-workspace' : 'mj-cal-shell';
    const root = CreateHtmlEl(doc, 'div', {
      class: rootClass,
      'data-mj-calendar': 'true',
      'data-mj-calendar-mode': this.mode,
      'data-mj-calendar-surface': this.hasRichEvents ? 'events' : 'data',
    });
    if (this.testId) {
      root.dataset['testid'] = this.testId;
    }

    // Optional left sidebar (strictly gated)
    if (wantSidebar) {
      root.appendChild(
        RenderCalendarSidebar({
          Doc: doc,
          AnchorDateKey: anchorDateKey,
          TodayKey: todayKey,
          ShowMiniMonth: showMiniMonth,
          ShowCalendarSources: this.showCalendarSources,
          Sources: this.sources,
          Events: this.events,
          Listeners: this.listeners,
          OnSelectDate: (dateKey) => this.SelectDate(dateKey),
          OnToggleSource: (sourceId, visible) => {
            const target = this.sources.find((s) => CalendarIdsEqual(s.SourceID, sourceId));
            if (target) target.Visible = visible;
            this.callbacks.OnToggleCalendarSource?.(sourceId, visible);
            this.Refresh();
          },
        }),
      );
    }

    // Main stage
    const main = CreateEl(doc, 'section', 'mj-cal-main');
    main.setAttribute('aria-label', this.ariaLabel);

    // Toolbar (custom slot or canonical unified toolbar)
    if (this.slots.RenderToolbar) {
      const slotHost = CreateHtmlEl(doc, 'div', { class: 'mj-cal-toolbar-slot', 'data-mj-cal-toolbar': 'true' });
      this.slots.RenderToolbar(slotHost);
      main.appendChild(slotHost);
    } else {
      main.appendChild(this.renderToolbar(doc));
    }

    // Optional incomplete-coverage warning banner (strictly gated by ShowConflictIndicators)
    if (this.showConflictIndicators && this.incompleteSources.length > 0) {
      const banner = CreateEl(
        doc,
        'div',
        'mj-cal-incomplete-banner',
        `Coverage incomplete — unable to refresh: ${this.incompleteSources.map((s) => s.DisplayName).join(', ')}`,
      );
      banner.dataset['testid'] = 'cal-incomplete-banner';
      main.appendChild(banner);
    }

    if (this.hasRichEvents) {
      const visibleEvents = this.getVisibleRichEvents();
      const selectedEvent = this.getSelectedRichEvent();
      main.appendChild(
        RenderCalendarEventsView({
          Doc: doc,
          Mode: this.mode,
          AnchorDateKey: anchorDateKey,
          TodayKey: todayKey,
          Now: this.now,
          WorkweekOnly: this.workweekOnly ?? true,
          VisibleEvents: visibleEvents,
          SelectedEvent: selectedEvent,
          ShowConflictIndicators: this.showConflictIndicators,
          ShowRsvpIndicators: this.showRsvpIndicators,
          ShowCurrentTimeLine: this.showCurrentTimeLine,
          IsLoading: this.isLoading,
          EmptyMessage: this.emptyMessage || 'No events scheduled in this period.',
          Listeners: this.listeners,
          OnSelectEvent: (evt) => { void this.selectRichEvent(evt); },
          OnEventDoubleClick: this.callbacks.OnEventDoubleClick,
          OnSlotClick: this.callbacks.OnSlotClick,
        }),
      );
      root.appendChild(main);

      // Optional Meeting Prep Dossier / Detail drawer (strictly gated)
      if (this.showDetailDrawer && selectedEvent) {
        if (this.slots.RenderDetailPanel) {
          const detailHost = CreateEl(doc, 'aside', 'mj-cal-dossier');
          detailHost.dataset['testid'] = 'cal-dossier-drawer';
          this.slots.RenderDetailPanel(detailHost, selectedEvent, this.activeDossier);
          root.appendChild(detailHost);
        } else {
          root.appendChild(
            RenderCalendarDossierDrawer({
              Doc: doc,
              Event: selectedEvent,
              Sources: this.sources,
              AllEvents: this.events,
              Dossier: this.activeDossier,
              IsLoadingDossier: this.isLoadingDossier,
              ShowConflictIndicators: this.showConflictIndicators,
              ShowRsvpIndicators: this.showRsvpIndicators,
              ExternalConflicts: this.externalConflicts,
              PendingRsvpEventIds: this.pendingRsvpEventIds,
              RsvpErrorByEventId: this.rsvpErrorByEventId,
              Listeners: this.listeners,
              OnClose: () => {
                this.selectedEventId = null;
                this.activeDossier = null;
                this.Refresh();
              },
              OnEditEvent: this.callbacks.OnUpdateEvent ? (evt) => {
                this.eventModalCtrl.Open({
                  Sources: this.sources,
                  ExistingEvents: this.events,
                  EventToEdit: this.activeDossier?.Event ?? evt,
                });
              } : undefined,
              OnCancelEvent: this.callbacks.OnCancelEvent ? (evt) => {
                void this.callbacks.OnCancelEvent!(evt).then((res) => {
                  if (this.isDestroyed || !res.Success) return;
                  this.dossierRequestGen++;
                  this.isLoadingDossier = false;
                  this.events = this.events.filter((e) => !CalendarIdsEqual(e.ID, evt.ID));
                  if (CalendarIdsEqual(this.selectedEventId, evt.ID)) {
                    this.selectedEventId = null;
                    this.activeDossier = null;
                  }
                  this.Refresh();
                });
              } : undefined,
              OnRespondRsvp: this.callbacks.OnRespondRsvp
                ? (evt, action) => this.handleRsvpResponse(evt, action)
                : undefined,
              OnProposeNewTime: this.callbacks.OnProposeNewTime,
              OnAttachEventToRecord: this.callbacks.OnAttachEventToRecord,
              OnOpenRecord: this.callbacks.OnOpenRecord,
              OnOpenThread: this.callbacks.OnOpenThread,
            }),
          );
        }
      }
    } else {
      // Data-Viewing records path (clean, zero Inbox chrome!)
      if (this.isLoading) {
        main.appendChild(RenderCalendarLoadingSkeleton(doc));
      } else {
        const resolved = this.resolveRecordFields();
        const startField = resolved.Start ?? { Name: this.startField || 'StartDate', DateOnly: true };
        const items = CalendarPlacementEngine.BuildItems(this.records, startField, resolved.End);
        const gridParams = {
          Doc: doc,
          Mode: this.mode,
          AnchorDate: this.anchorDate,
          Today: today,
          Now: this.now,
          AriaLabel: this.ariaLabel,
          EmptyMessage: this.emptyMessage,
          Items: items,
          TitleField: this.titleField,
          ColorByField: this.colorByField,
          RowKeyField: this.rowKeyField,
          DeniedFields: this.deniedFields,
          MaxVisibleLanes: this.maxVisibleLanes,
          ShowColorLegend: this.showColorLegend,
          ShowCurrentTimeLine: this.showCurrentTimeLine,
          AllowDragReschedule: this.allowDragReschedule,
          EnableQuickCreate: this.enableQuickCreate,
          ReadOnly: this.readOnly,
          KeyboardNavigation: this.keyboardNavigation,
          SelectedEventKey: this.selectedEventId,
          OverflowPopoverDayIso: this.overflowPopoverDayIso,
          GetDragging: () => this.draggingState,
          Slots: this.slots,
          Listeners: this.listeners,
          OnSetDragging: (st: { Key: string; FirstDay: Date } | null) => { this.draggingState = st; },
          OnSelectEvent: (key: string, item: CalendarItem) => {
            this.selectedEventId = key;
            this.callbacks.OnRecordSelect?.(key, item);
            this.Refresh();
          },
          OnActivateEvent: (key: string, item: CalendarItem) => {
            this.callbacks.OnRecordActivate?.(key, item);
          },
          OnMoveEvent: (key: string, delta: number) => {
            this.MoveEvent(key, delta);
          },
          OnQuickCreate: (day: Date) => {
            this.QuickCreate(day);
          },
          OnToggleOverflowPopover: (dayIso: string | null) => {
            this.overflowPopoverDayIso = dayIso;
            this.Refresh();
          },
          OnNavigateStep: (dir: -1 | 1) => {
            this.stepPeriod(dir);
          },
        };
        const legend = RenderDataCalendarColorLegend(gridParams);
        if (legend) main.appendChild(legend);
        main.appendChild(RenderDataCalendarBody(gridParams));
      }
      root.appendChild(main);
    }

    if (this.showNewEventButton || this.hasRichEvents) {
      this.modalHostEl = CreateEl(doc, 'div');
      root.appendChild(this.modalHostEl);
      this.eventModalCtrl.Mount(this.modalHostEl);
    }

    this.container.appendChild(root);
  }

  private renderToolbar(doc: Document): HTMLElement {
    const toolbar = CreateHtmlEl(doc, 'div', {
      class: 'mj-cal-toolbar',
      role: 'toolbar',
      'aria-label': `${this.ariaLabel} controls`,
      'data-mj-cal-toolbar': 'true',
    });

    const left = CreateEl(doc, 'div', 'mj-cal-toolbar-left');

    if (this.showNewEventButton) {
      const hasWritableSource =
        this.sources.length === 0 ||
        this.sources.some((s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy');
      const newBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-primary', '+ New Event', 'cal-new-event-btn');
      newBtn.disabled = !hasWritableSource;
      this.listeners.Add(newBtn, 'click', () => this.OpenCreateModal());
      left.appendChild(newBtn);
    }

    const navGroup = CreateEl(doc, 'div', 'mj-cal-nav-group');
    const prevBtn = CreateHtmlEl(doc, 'button', {
      type: 'button',
      class: 'mj-cal-nav-btn',
      'aria-label': 'Previous period',
      title: 'Previous',
      'data-mj-cal-prev': 'true',
      'data-testid': 'cal-prev-period-btn',
    }, '‹');
    const todayBtn = CreateHtmlEl(doc, 'button', {
      type: 'button',
      class: 'mj-cal-nav-btn mj-cal-today-btn',
      'data-mj-cal-today': 'true',
      'data-testid': 'cal-today-btn',
    }, 'Today');
    const nextBtn = CreateHtmlEl(doc, 'button', {
      type: 'button',
      class: 'mj-cal-nav-btn',
      'aria-label': 'Next period',
      title: 'Next',
      'data-mj-cal-next': 'true',
      'data-testid': 'cal-next-period-btn',
    }, '›');
    this.listeners.Add(prevBtn, 'click', () => this.Previous());
    this.listeners.Add(todayBtn, 'click', () => this.Today());
    this.listeners.Add(nextBtn, 'click', () => this.Next());
    navGroup.append(prevBtn, todayBtn, nextBtn);
    left.appendChild(navGroup);

    const heading = CreateHtmlEl(
      doc,
      'h2',
      {
        class: this.hasRichEvents ? 'mj-cal-range-title' : 'mj-cal-title',
        'data-mj-cal-title': 'true',
      },
      this.formatRangeHeading(),
    );

    const right = CreateEl(doc, 'div', 'mj-cal-toolbar-right');
    const switcher = CreateHtmlEl(doc, 'div', {
      class: 'mj-cal-mode-switcher',
      role: 'group',
      'aria-label': 'Calendar view mode',
      'data-mj-cal-mode-switcher': 'true',
    });
    const modeLabels: Record<CalendarMode, string> = {
      month: 'Month',
      week: 'Week',
      day: 'Day',
      agenda: 'Agenda',
    };
    for (const m of this.enabledModes) {
      const active = this.mode === m;
      const btn = CreateHtmlEl(doc, 'button', {
        type: 'button',
        class: `mj-cal-seg-btn${active ? ' active' : ''}`,
        'aria-pressed': String(active),
        'data-cal-mode': m,
        'data-testid': `cal-view-${m}-btn`,
      }, modeLabels[m]);
      this.listeners.Add(btn, 'click', () => this.SetMode(m));
      switcher.appendChild(btn);
    }
    right.appendChild(switcher);

    if (this.showTimeZonePill) {
      const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const tzPill = CreateEl(doc, 'span', 'mj-cal-tz-pill', tzName);
      tzPill.dataset['testid'] = 'cal-tz-pill';
      right.appendChild(tzPill);
    }

    if (this.hasRichEvents) {
      left.appendChild(heading);
      toolbar.append(left, right);
    } else {
      toolbar.append(left, heading, right);
    }
    return toolbar;
  }

  private formatRangeHeading(): string {
    if (this.mode === 'month') {
      return MONTH_YEAR_FMT.format(this.anchorDate);
    }
    if (this.mode === 'day') {
      return this.hasRichEvents
        ? this.anchorDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : FULL_DAY_FMT.format(this.anchorDate);
    }
    if (this.hasRichEvents) {
      const anchorKey = FormatCalendarDateKey(this.anchorDate);
      const first = this.mode === 'agenda'
        ? this.anchorDate
        : ParseCalendarDateKey(ComputeWorkweekDateKeys(anchorKey)[0]!);
      const last = this.mode === 'agenda'
        ? ParseCalendarDateKey(AddCalendarDays(anchorKey, AGENDA_LOOKAHEAD_DAYS))
        : ParseCalendarDateKey(ComputeWorkweekDateKeys(anchorKey)[4]!);
      const sameMonth = first.getMonth() === last.getMonth();
      const startLabel = first.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
      const endLabel = sameMonth
        ? `${last.getDate()}, ${last.getFullYear()}`
        : last.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      return `${startLabel} – ${endLabel}`;
    }
    if (this.mode === 'week') {
      const days = CalendarPlacementEngine.GetVisibleDays('week', this.anchorDate);
      const first = days[0] ?? this.anchorDate;
      const last = days[days.length - 1] ?? this.anchorDate;
      return `${SHORT_MONTH_DAY_FMT.format(first)} – ${SHORT_MONTH_DAY_FMT.format(last)}, ${last.getFullYear()}`;
    }
    return `Agenda · ${MONTH_YEAR_FMT.format(this.anchorDate)}`;
  }
}
