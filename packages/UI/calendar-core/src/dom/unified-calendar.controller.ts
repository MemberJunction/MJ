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
  CalendarResponseStatus,
  CalendarRsvpAction,
  CalendarSourceSummary,
  UnifiedCalendarStateSnapshot,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import {
  AddDays,
  CALENDAR_BARE_DATE_PATTERN,
  CalendarDayDelta,
  FormatIsoDateLocal,
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  StartOfDay,
  ToCalendarDate,
} from '../engines/calendar-date.utils.js';
import { ResolveCalendarFeatureVisibility } from '../engines/calendar-capability.engine.js';
import { AnnotateEventsWithConflicts } from '../engines/calendar-conflict.engine.js';
import {
  AddCalendarDays,
  ComputeCurrentTimePercent,
  ComputeWorkweekDateKeys,
  DEFAULT_CALENDAR_GRID_END_HOUR,
  DEFAULT_CALENDAR_GRID_START_HOUR,
  FormatCalendarDateKey,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { CalendarPlacementEngine } from '../engines/calendar-placement.engine.js';
import { ComputeCalendarVisibleWindow } from '../engines/calendar-window-cache.engine.js';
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

const MONTH_YEAR_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const SHORT_MONTH_DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const FULL_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

interface FocusSnapshot {
  Kind: 'event' | 'overflow' | 'testid';
  Value: string;
}

/** Custom DOM slot hooks supported by {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarSlotHooks extends CalendarDataGridSlots {
  RenderToolbar?: (container: HTMLElement) => void;
  RenderDetailPanel?: (container: HTMLElement, event: CalendarEventModel, dossier: CalendarEventDossierModel | null) => void;
}

/** Event callbacks exposed by {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarCallbacks {
  // Navigation & mode lifecycle
  OnBeforeModeChange?: (from: CalendarMode, to: CalendarMode) => boolean;
  OnViewModeChanged?: (mode: CalendarMode) => void;
  OnDateRangeChanged?: (windowStartIso: string, windowEndIso: string, anchorDateKey: string) => void;
  /** Opt-in: renders a Refresh button in the toolbar and invokes this callback on click. */
  OnRefresh?: () => void;

  // Data-Viewing record callbacks
  OnBeforeRecordSelect?: (eventKey: string, item: CalendarItem) => boolean;
  OnRecordSelect?: (eventKey: string, item: CalendarItem) => void;
  OnRecordActivate?: (eventKey: string, item: CalendarItem) => void;
  OnBeforeRecordMove?: (eventKey: string, item: CalendarItem, nextStart: Date, deltaDays: number, patch: Record<string, string>) => boolean;
  OnAfterRecordMove?: (eventKey: string, item: CalendarItem, nextStart: Date, deltaDays: number, patch: Record<string, string>) => void;
  OnBeforeRecordResize?: (eventKey: string, item: CalendarItem, nextEnd: Date, deltaEndDays: number, patch: Record<string, string>) => boolean;
  OnAfterRecordResize?: (eventKey: string, item: CalendarItem, nextEnd: Date, deltaEndDays: number, patch: Record<string, string>) => void;
  OnBeforeQuickCreate?: (day: Date, dateIso: string) => boolean;
  OnAfterQuickCreate?: (day: Date, dateIso: string) => void;

  // Multi-Account / Unified Inbox callbacks (opt-in)
  OnToggleCalendarSource?: (sourceId: string, visible: boolean) => void;
  OnEventClick?: (event: CalendarEventModel) => void;
  OnEventDoubleClick?: (event: CalendarEventModel) => void;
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
  OnEventsChanged?: (events: CalendarEventModel[]) => void;
  OnAfterRefresh?: () => void;
}

/** Configuration options for {@link MJUnifiedCalendarController}. */
export interface UnifiedCalendarOptions {
  Container?: HTMLElement;

  // Data-Viewing mode (default)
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

  // Multi-Account / Unified Inbox features — STRICTLY GATED (all OFF by default!)
  Events?: CalendarEventModel[];
  /** Opt-in: show left calendar sources filter sidebar (default `false`). */
  ShowCalendarSources?: boolean;
  CalendarSources?: CalendarSourceSummary[];
  /** Opt-in: show mini-month date navigator in sidebar (default `false`, or `true` when `ShowCalendarSources` is true). */
  ShowMiniMonth?: boolean;
  /** Opt-in: render conflict/overlap warning badges & incomplete-source banner (default `false`). */
  ShowConflictIndicators?: boolean;
  Conflicts?: CalendarFreeBusyInterval[];
  IncompleteSources?: CalendarIncompleteSourceModel[];
  /** Opt-in: show RSVP status checkmarks & response buttons (default `false`). */
  ShowRsvpIndicators?: boolean;
  /** Opt-in: show live red current-time indicator line in Week/Day grids (default `false`). */
  ShowCurrentTimeLine?: boolean;
  /** Opt-in: render loading skeleton shimmer instead of grid (default `false`). */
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
  private recordKeyMap = new WeakMap<CalendarRecordLike, string>();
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
  private hasSourcesProp = false;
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
  private hasFixedNow: boolean;
  private selectedEventId: string | null = null;
  private overflowPopoverDayIso: string | null = null;
  private pendingOverflowFocusDayIso: string | null = null;
  private draggingState: { Key: string; FirstDay: Date } | null = null;
  private testId: string | undefined;
  private slots: UnifiedCalendarSlotHooks = {};
  private callbacks: UnifiedCalendarCallbacks = {};

  // Async coordination & DOM resources
  private dossierRequestGen = 0;
  private modalSessionGen = 0;
  private rsvpRevisionSeq = 0;
  private readonly pendingRsvpEventIds = new Set<string>();
  private readonly optimisticRsvpByEventId = new Map<string, { Status: CalendarResponseStatus; PreviousStatus: CalendarResponseStatus; Revision: number }>();
  private readonly lastSyncedSourceVisibility = new Map<string, boolean>();
  private readonly rsvpErrorByEventId = new Map<string, string>();
  private liveClockTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new CalendarDomListenerBag();
  private readonly dialogListeners = new CalendarDomListenerBag();
  private modalHostEl: HTMLElement | null = null;
  private editDialogHostEl: HTMLElement | null = null;
  private activeEditDialogOpener: HTMLElement | null = null;
  private activeEditDialogEventKey: string | null = null;
  private activeEditDialogSignature: string | null = null;
  private readonly eventModalCtrl: MJCalendarEventModalController;

  constructor(options: UnifiedCalendarOptions = {}) {
    this.hasFixedNow = Boolean(options.Now);
    this.now = options.Now ?? new Date();
    this.anchorDate = options.AnchorDateKey
      ? ParseCalendarDateKey(options.AnchorDateKey)
      : StartOfDay(options.AnchorDate ?? this.now);

    this.eventModalCtrl = this.createEventModalController();
    this.applyOptions(options, true, true);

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
    return this.getEffectiveEvents();
  }

  public get SelectedEventKey(): string | null {
    return this.selectedEventId;
  }

  public Mount(container: HTMLElement): void {
    if (this.isDestroyed) return;
    this.container = container;
    this.ensureLiveClock();
    this.Refresh();
  }

  /**
   * Full declarative synchronization for framework adapters (React / Angular).
   * Resets omitted declarative props, feature flags, callbacks, and slots so transitioning
   * between Unified Inbox (`Events`) and Data Viewing (`Records`) cleanly removes gated chrome
   * while preserving uncontrolled `Mode` and `AnchorDate` when omitted.
   */
  public Sync(options: UnifiedCalendarOptions): void {
    if (this.isDestroyed) return;
    this.applyOptions(options, false, true);
    this.ensureLiveClock();
    if (this.container) this.Refresh();
  }

  /** Partial imperative update for direct vanilla DOM callers. */
  public Update(options: Partial<UnifiedCalendarOptions>): void {
    if (this.isDestroyed) return;
    this.applyOptions(options, false, false);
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
    this.emitDateRangeChange();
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
    if (this.isDestroyed || this.readOnly || !this.callbacks.OnCreateEvent || !this.hasWritableSource()) return;
    this.modalSessionGen++;
    this.eventModalCtrl.Open({
      Sources: this.sources,
      ExistingEvents: this.getEffectiveEvents(),
      DefaultDateKey: defaultDateKey ?? FormatCalendarDateKey(this.anchorDate),
      DefaultStartHour: defaultStartHour,
    });
  }

  /** Immediately close any open event/reschedule modal and invalidate in-flight modal submissions. */
  public CloseEventModal(): void {
    if (this.isDestroyed) return;
    this.modalSessionGen++;
    this.eventModalCtrl.Close();
    this.closeEditDialog(false);
  }

  /** Programmatically select a Data-Viewing record key; honors `OnBeforeRecordSelect`. */
  public SelectRecord(eventKey: string): boolean {
    if (this.isDestroyed || this.hasRichEvents) return false;
    const fields = this.resolveRecordFields();
    const startField = this.resolveEffectiveStartField(fields.Start);
    if (!startField) return false;
    const idx = this.findRecordIndexByKey(eventKey);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;
    return this.selectDataRecord(eventKey, item);
  }

  /** Clear the active selection (both Data-Viewing and Rich Event surfaces). */
  public ClearSelection(): void {
    if (this.isDestroyed) return;
    this.invalidateDossierRequests();
    this.selectedEventId = null;
    if (this.container) this.Refresh();
  }

  public SelectEventByID(eventId: string | null): void {
    if (this.isDestroyed) return;
    this.invalidateDossierRequests();
    if (this.hasRichEvents) {
      const visible = this.getVisibleEvents();
      const evt = eventId ? visible.find((e) => CalendarIdsEqual(e.ID, eventId)) ?? null : null;
      if (evt) {
        void this.selectRichEvent(evt);
        return;
      }
      this.selectedEventId = null;
      if (this.container) this.Refresh();
      return;
    }
    if (eventId === null) {
      this.selectedEventId = null;
      if (this.container) this.Refresh();
      return;
    }
    this.SelectRecord(eventId);
  }

  public MoveEvent(eventKey: string, deltaDays: number): boolean {
    if (this.isDestroyed || this.readOnly || !this.allowDragReschedule || deltaDays === 0) return false;
    const fields = this.resolveRecordFields();
    const startField = this.resolveEffectiveStartField(fields.Start);
    if (!startField) return false;
    const idx = this.findRecordIndexByKey(eventKey);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;

    const nextStart = AddDays(item.Start, deltaDays);
    const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(item, nextStart, startField, fields.End);
    if (this.callbacks.OnBeforeRecordMove && !this.callbacks.OnBeforeRecordMove(eventKey, item, nextStart, deltaDays, patch)) {
      return false;
    }
    const updatedRec: CalendarRecordLike = { ...rec, ...patch };
    this.records[idx] = updatedRec;
    this.recordKeyMap.set(updatedRec, eventKey);
    if (this.container) this.Refresh();
    this.callbacks.OnAfterRecordMove?.(eventKey, item, nextStart, deltaDays, patch);
    return true;
  }

  public ResizeEvent(eventKey: string, nextEndDate: Date): boolean {
    if (this.isDestroyed || this.readOnly || !this.allowResize) return false;
    const fields = this.resolveRecordFields();
    const startField = fields.Start ?? { Name: this.startField || 'StartDate', DateOnly: true };
    // Require a distinct writable end field; never overwrite the start field during resize.
    if (!fields.End || fields.End.Name.toLowerCase() === startField.Name.toLowerCase()) return false;
    const idx = this.findRecordIndexByKey(eventKey);
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;

    let clampedEnd: Date;
    if (fields.End.DateOnly) {
      const targetDay = StartOfDay(nextEndDate);
      const minDay = StartOfDay(item.Start);
      clampedEnd = targetDay < minDay ? minDay : targetDay;
    } else {
      const isDateOnlyInput =
        nextEndDate.getHours() === 0 &&
        nextEndDate.getMinutes() === 0 &&
        nextEndDate.getSeconds() === 0 &&
        nextEndDate.getMilliseconds() === 0;
      const origEnd = ToCalendarDate(rec[fields.End.Name], fields.End.DateOnly) ?? item.LastDay;
      let candidate: Date;
      if (isDateOnlyInput) {
        const deltaEndDays = CalendarDayDelta(StartOfDay(item.LastDay), StartOfDay(nextEndDate));
        candidate = ShiftDatePreservingTime(origEnd, deltaEndDays, false);
      } else {
        candidate = new Date(nextEndDate.getTime());
      }
      clampedEnd = candidate.getTime() < item.Start.getTime() ? new Date(item.Start.getTime()) : candidate;
    }

    const deltaEndDays = CalendarDayDelta(StartOfDay(item.LastDay), StartOfDay(clampedEnd));
    const patch: Record<string, string> = {
      [fields.End.Name]: FormatRescheduledDateValue(clampedEnd, fields.End.DateOnly),
    };
    if (this.callbacks.OnBeforeRecordResize && !this.callbacks.OnBeforeRecordResize(eventKey, item, clampedEnd, deltaEndDays, patch)) {
      return false;
    }
    const updatedRec: CalendarRecordLike = { ...rec, ...patch };
    this.records[idx] = updatedRec;
    this.recordKeyMap.set(updatedRec, eventKey);
    if (this.container) this.Refresh();
    this.callbacks.OnAfterRecordResize?.(eventKey, item, clampedEnd, deltaEndDays, patch);
    return true;
  }

  public QuickCreate(day: Date): boolean {
    if (this.isDestroyed || this.readOnly || !this.enableQuickCreate) return false;
    const normalized = StartOfDay(day);
    const dateIso = FormatIsoDateLocal(normalized);
    if (this.callbacks.OnBeforeQuickCreate && !this.callbacks.OnBeforeQuickCreate(normalized, dateIso)) {
      return false;
    }
    this.callbacks.OnAfterQuickCreate?.(normalized, dateIso);
    return true;
  }

  /**
   * Accessible keyboard reschedule dialog for Data-Viewing records (triggered by Enter).
   * Restores focus to `opener` upon Escape, Cancel, or Save.
   */
  public OpenEventEditDialog(eventKey: string, opener?: HTMLElement): void {
    if (this.isDestroyed || this.hasRichEvents || this.readOnly || (!this.allowDragReschedule && !this.allowResize)) {
      return;
    }
    if (!this.container) return;
    const fields = this.resolveRecordFields();
    const startField = this.resolveEffectiveStartField(fields.Start);
    if (!startField) return;
    const idx = this.findRecordIndexByKey(eventKey);
    if (idx < 0) return;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return;

    this.closeEditDialog(false);
    this.activeEditDialogOpener = opener ?? (this.container.ownerDocument.activeElement as HTMLElement | null);
    this.activeEditDialogEventKey = eventKey;
    this.activeEditDialogSignature = this.computeEditDialogConfigSignature();

    const doc = this.container.ownerDocument;
    if (!this.editDialogHostEl) {
      this.editDialogHostEl = CreateEl(doc, 'div', 'mj-cal-edit-dialog-host');
    }
    if (this.editDialogHostEl.parentElement !== this.container) {
      this.container.appendChild(this.editDialogHostEl);
    }
    ClearEl(this.editDialogHostEl);

    const hasEndField = Boolean(fields.End && fields.End.Name.toLowerCase() !== startField.Name.toLowerCase());
    const backdrop = CreateEl(doc, 'div', 'mj-cal-modal-backdrop');
    const dialog = CreateEl(doc, 'div', 'mj-cal-modal mj-cal-edit-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Reschedule calendar item');
    dialog.dataset['testid'] = 'cal-record-edit-dialog';

    const title = CreateEl(doc, 'h3', 'mj-cal-modal-title', 'Reschedule Event');
    const form = CreateEl(doc, 'form', 'mj-cal-modal-form');

    const startId = `mj-cal-edit-start-${eventKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const startLabel = CreateHtmlEl(doc, 'label', { for: startId, class: 'mj-cal-field-label' }, 'Start date');
    const startInput = CreateHtmlEl(doc, 'input', {
      id: startId,
      type: 'date',
      class: 'mj-cal-input',
      value: FormatIsoDateLocal(item.Start),
    }) as HTMLInputElement;
    if (!this.allowDragReschedule) startInput.disabled = true;
    form.append(startLabel, startInput);

    let endInput: HTMLInputElement | null = null;
    if (hasEndField && this.allowResize) {
      const endId = `mj-cal-edit-end-${eventKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const endLabel = CreateHtmlEl(doc, 'label', { for: endId, class: 'mj-cal-field-label' }, 'End date');
      endInput = CreateHtmlEl(doc, 'input', {
        id: endId,
        type: 'date',
        class: 'mj-cal-input',
        value: FormatIsoDateLocal(item.LastDay),
      }) as HTMLInputElement;
      form.append(endLabel, endInput);
    }

    const actions = CreateEl(doc, 'div', 'mj-cal-modal-actions');
    const saveBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-primary', 'Save', 'cal-edit-dialog-save');
    saveBtn.type = 'submit';
    const cancelBtn = CreateBtn(doc, 'mj-cal-btn', 'Cancel', 'cal-edit-dialog-cancel');
    actions.append(saveBtn, cancelBtn);
    form.appendChild(actions);

    this.dialogListeners.Add(cancelBtn, 'click', () => this.closeEditDialog(true));
    this.dialogListeners.Add(backdrop, 'click', (e) => {
      if (e.target === backdrop) this.closeEditDialog(true);
    });
    this.dialogListeners.Add(dialog, 'keydown', (ev: Event) => {
      if ((ev as KeyboardEvent).key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeEditDialog(true);
      }
    });
    const initialStartIso = FormatIsoDateLocal(item.Start);
    const initialEndIso = FormatIsoDateLocal(item.LastDay);
    this.dialogListeners.Add(form, 'submit', (e) => {
      e.preventDefault();
      let movedDelta = 0;
      if (this.allowDragReschedule && startInput.value && startInput.value !== initialStartIso) {
        const nextStartVal = ToCalendarDate(startInput.value, true);
        if (nextStartVal) {
          const delta = CalendarDayDelta(StartOfDay(item.Start), nextStartVal);
          if (delta !== 0 && this.MoveEvent(eventKey, delta)) {
            movedDelta = delta;
          }
        }
      }
      if (endInput && hasEndField && this.allowResize && endInput.value && endInput.value !== initialEndIso) {
        const expectedMovedEndIso = FormatIsoDateLocal(AddDays(item.LastDay, movedDelta));
        if (endInput.value !== expectedMovedEndIso) {
          const nextEndVal = ToCalendarDate(endInput.value, true);
          if (nextEndVal) {
            this.ResizeEvent(eventKey, nextEndVal);
          }
        }
      }
      this.closeEditDialog(true);
    });

    dialog.append(title, form);
    backdrop.appendChild(dialog);
    this.editDialogHostEl.appendChild(backdrop);
    if (!startInput.disabled) {
      startInput.focus();
    } else if (endInput && !endInput.disabled) {
      endInput.focus();
    } else {
      saveBtn.focus();
    }
  }

  public GetState(): UnifiedCalendarStateSnapshot {
    return {
      Mode: this.mode,
      AnchorDateIso: FormatCalendarDateKey(this.anchorDate),
      SelectedEventID: this.selectedEventId,
      HiddenSourceIDs: this.sources.filter((s) => !s.Visible).map((s) => s.SourceID),
    };
  }

  public RestoreState(state: Partial<UnifiedCalendarStateSnapshot>): void {
    if (this.isDestroyed) return;
    let rangeChanged = false;
    if (state.Mode && state.Mode !== this.mode) {
      this.mode = state.Mode;
      rangeChanged = true;
    }
    if (state.AnchorDateIso) {
      const nextAnchor = ParseCalendarDateKey(state.AnchorDateIso);
      if (FormatCalendarDateKey(nextAnchor) !== FormatCalendarDateKey(this.anchorDate)) {
        this.anchorDate = nextAnchor;
        rangeChanged = true;
      }
    }
    if (state.SelectedEventID !== undefined) {
      this.invalidateDossierRequests();
      this.selectedEventId = state.SelectedEventID;
    }
    if (state.HiddenSourceIDs) {
      const hidden = new Set(state.HiddenSourceIDs.map((id) => id.toLowerCase()));
      this.sources = this.sources.map((s) => ({
        ...s,
        Visible: !hidden.has(s.SourceID.toLowerCase()),
      }));
      this.reconcileSelectedEventVisibility();
    }
    if (rangeChanged) {
      this.emitDateRangeChange();
    }
    if (this.container) this.Refresh();
  }

  public Destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.invalidateDossierRequests();
    this.modalSessionGen++;
    this.stopLiveClock();
    this.listeners.Clear();
    this.dialogListeners.Clear();
    this.eventModalCtrl.Destroy();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
    this.modalHostEl = null;
    this.editDialogHostEl = null;
    this.activeEditDialogOpener = null;
  }

  // ---------------------------------------------------------------------------
  // Private: options application & helpers
  // ---------------------------------------------------------------------------

  private applyOptions(options: Partial<UnifiedCalendarOptions>, isInit: boolean, isFullSync: boolean): void {
    const prevHasRich = this.hasRichEvents;
    const prevMode = this.mode;
    const prevAnchorKey = FormatCalendarDateKey(this.anchorDate);

    if (isFullSync) {
      this.records = options.Records ? [...options.Records] : [];
      this.schema = options.Schema ?? null;
      this.startField = options.StartField ?? '';
      this.endField = options.EndField ?? '';
      this.titleField = options.TitleField ?? 'Name';
      this.colorByField = options.ColorByField ?? '';
      this.rowKeyField = options.RowKeyField ?? 'ID';
      this.deniedFields = new Set((options.DeniedFields ?? []).map((f) => f.toLowerCase()));
      this.maxVisibleLanes = options.MaxVisibleLanes ?? DEFAULT_MAX_VISIBLE_LANES;
      this.showColorLegend = options.ShowColorLegend ?? true;
      this.allowDragReschedule = options.AllowDragReschedule ?? true;
      this.allowResize = options.AllowResize ?? true;
      this.enableQuickCreate = options.EnableQuickCreate ?? false;
      this.readOnly = options.ReadOnly ?? false;
      this.keyboardNavigation = options.KeyboardNavigation ?? true;
      this.ariaLabel = options.AriaLabel ?? 'Calendar';
      this.emptyMessage = options.EmptyMessage ?? 'No dated records to display.';

      this.hasRichEvents = options.Events !== undefined;
      this.events = options.Events ? [...options.Events] : [];
      this.hasSourcesProp = options.CalendarSources !== undefined;
      this.sources = this.mergeIncomingSources(options.CalendarSources);
      this.showCalendarSources = Boolean(options.ShowCalendarSources);
      this.showMiniMonth = options.ShowMiniMonth;
      this.showConflictIndicators = Boolean(options.ShowConflictIndicators);
      this.externalConflicts = options.Conflicts ? [...options.Conflicts] : [];
      this.incompleteSources = options.IncompleteSources ? [...options.IncompleteSources] : [];
      this.showRsvpIndicators = Boolean(options.ShowRsvpIndicators);
      this.showCurrentTimeLine = Boolean(options.ShowCurrentTimeLine);
      this.isLoading = Boolean(options.IsLoading);
      this.showNewEventButton = Boolean(options.ShowNewEventButton);
      this.showTimeZonePill = Boolean(options.ShowTimeZonePill);
      this.showDetailDrawer = Boolean(options.ShowDetailDrawer);

      if (options.Mode !== undefined) {
        this.mode = options.Mode;
      } else if (isInit || prevHasRich !== this.hasRichEvents) {
        this.mode = this.hasRichEvents ? 'week' : 'month';
      }
      this.enabledModes = options.EnabledModes && options.EnabledModes.length > 0 ? options.EnabledModes : DEFAULT_ENABLED_MODES;
      this.workweekOnly = options.WorkweekOnly;
      if (options.AnchorDateKey) {
        this.anchorDate = ParseCalendarDateKey(options.AnchorDateKey);
      } else if (options.AnchorDate) {
        this.anchorDate = StartOfDay(options.AnchorDate);
      }
      if (options.Now !== undefined) {
        this.hasFixedNow = true;
        this.now = options.Now;
      } else if (!isInit) {
        this.hasFixedNow = false;
        this.now = new Date();
      }
      // H7: Apply SelectedEventID & invalidate stale requests BEFORE applying simultaneously supplied ActiveDossier!
      if (options.SelectedEventID !== undefined) {
        if (!CalendarIdsEqual(this.selectedEventId, options.SelectedEventID)) {
          this.invalidateDossierRequests();
        }
        this.selectedEventId = options.SelectedEventID;
      }
      if (!isInit && prevHasRich !== this.hasRichEvents) {
        this.invalidateDossierRequests();
        this.modalSessionGen++;
        this.selectedEventId = options.SelectedEventID ?? null;
        this.overflowPopoverDayIso = null;
        this.optimisticRsvpByEventId.clear();
        this.pendingRsvpEventIds.clear();
        this.rsvpErrorByEventId.clear();
        this.closeEditDialog(false);
        this.eventModalCtrl.Close();
      }
      if (options.ActiveDossier !== undefined) {
        this.activeDossier = options.ActiveDossier;
      } else if (!this.hasRichEvents) {
        this.activeDossier = null;
      }
      if (options.IsLoadingDossier !== undefined) {
        this.isLoadingDossier = options.IsLoadingDossier;
      } else if (!this.hasRichEvents) {
        this.isLoadingDossier = false;
      }
      this.testId = options.TestId;
      this.slots = options.Slots ? { ...options.Slots } : {};
      this.callbacks = options.Callbacks ? { ...options.Callbacks } : {};

      this.rebuildRecordKeyMap();
      this.invalidateEditDialogIfConfigChanged();
      this.eventModalCtrl.SyncSources(this.sources, this.readOnly);
      if (this.hasRichEvents) {
        this.reconcileSelectedEventVisibility();
        if (!isInit && (this.mode !== prevMode || FormatCalendarDateKey(this.anchorDate) !== prevAnchorKey)) {
          this.emitDateRangeChange();
        }
      }
      return;
    }

    // Partial imperative Update() path
    if (options.Records !== undefined) {
      this.records = [...options.Records];
      this.rebuildRecordKeyMap();
    }
    if (options.Schema !== undefined) this.schema = options.Schema;
    if (options.StartField !== undefined) this.startField = options.StartField;
    if (options.EndField !== undefined) this.endField = options.EndField;
    if (options.TitleField !== undefined) this.titleField = options.TitleField;
    if (options.ColorByField !== undefined) this.colorByField = options.ColorByField;
    if (options.RowKeyField !== undefined) {
      this.rowKeyField = options.RowKeyField;
      this.rebuildRecordKeyMap();
    }
    if (options.DeniedFields !== undefined) {
      this.deniedFields = new Set(options.DeniedFields.map((f) => f.toLowerCase()));
    }
    if (options.MaxVisibleLanes !== undefined) this.maxVisibleLanes = options.MaxVisibleLanes;
    if (options.ShowColorLegend !== undefined) this.showColorLegend = options.ShowColorLegend;
    if (options.AllowDragReschedule !== undefined) this.allowDragReschedule = options.AllowDragReschedule;
    if (options.AllowResize !== undefined) this.allowResize = options.AllowResize;
    if (options.EnableQuickCreate !== undefined) this.enableQuickCreate = options.EnableQuickCreate;
    if (options.ReadOnly !== undefined) this.readOnly = options.ReadOnly;
    if (options.KeyboardNavigation !== undefined) this.keyboardNavigation = options.KeyboardNavigation;
    if (options.AriaLabel !== undefined) this.ariaLabel = options.AriaLabel;
    if (options.EmptyMessage !== undefined) this.emptyMessage = options.EmptyMessage;

    if ('Events' in options) {
      if (options.Events !== undefined) {
        this.hasRichEvents = true;
        this.events = [...options.Events];
      } else {
        this.hasRichEvents = false;
        this.events = [];
        this.invalidateDossierRequests();
        this.selectedEventId = null;
      }
    }
    if ('CalendarSources' in options) {
      if (options.CalendarSources !== undefined) {
        this.hasSourcesProp = true;
        this.sources = this.mergeIncomingSources(options.CalendarSources);
      } else {
        this.hasSourcesProp = false;
        this.sources = [];
        this.lastSyncedSourceVisibility.clear();
      }
    }
    if (options.ShowCalendarSources !== undefined) this.showCalendarSources = options.ShowCalendarSources;
    if (options.ShowMiniMonth !== undefined) this.showMiniMonth = options.ShowMiniMonth;
    if (options.ShowConflictIndicators !== undefined) this.showConflictIndicators = options.ShowConflictIndicators;
    if (options.Conflicts !== undefined) this.externalConflicts = [...options.Conflicts];
    if (options.IncompleteSources !== undefined) this.incompleteSources = [...options.IncompleteSources];
    if (options.ShowRsvpIndicators !== undefined) this.showRsvpIndicators = options.ShowRsvpIndicators;
    if (options.ShowCurrentTimeLine !== undefined) this.showCurrentTimeLine = options.ShowCurrentTimeLine;
    if (options.IsLoading !== undefined) this.isLoading = options.IsLoading;
    if (options.ShowNewEventButton !== undefined) this.showNewEventButton = options.ShowNewEventButton;
    if (options.ShowTimeZonePill !== undefined) this.showTimeZonePill = options.ShowTimeZonePill;
    if (options.ShowDetailDrawer !== undefined) this.showDetailDrawer = options.ShowDetailDrawer;

    if (options.Mode !== undefined) {
      this.mode = options.Mode;
    } else if (isInit && this.hasRichEvents) {
      this.mode = 'week';
    }
    if (options.EnabledModes !== undefined && options.EnabledModes.length > 0) {
      this.enabledModes = options.EnabledModes;
    }
    if (options.WorkweekOnly !== undefined) this.workweekOnly = options.WorkweekOnly;
    if (options.AnchorDateKey) this.anchorDate = ParseCalendarDateKey(options.AnchorDateKey);
    else if (options.AnchorDate) this.anchorDate = StartOfDay(options.AnchorDate);
    if (options.Now) {
      this.hasFixedNow = true;
      this.now = options.Now;
    }
    // H7: SelectedEventID change & invalidation BEFORE applying simultaneously supplied ActiveDossier!
    if (options.SelectedEventID !== undefined) {
      if (!CalendarIdsEqual(this.selectedEventId, options.SelectedEventID)) {
        this.invalidateDossierRequests();
      }
      this.selectedEventId = options.SelectedEventID;
    }
    if (!isInit && prevHasRich !== this.hasRichEvents) {
      this.modalSessionGen++;
      this.eventModalCtrl.Close();
    }
    if (options.ActiveDossier !== undefined) this.activeDossier = options.ActiveDossier;
    if (options.IsLoadingDossier !== undefined) this.isLoadingDossier = options.IsLoadingDossier;
    if (options.TestId !== undefined) this.testId = options.TestId;
    if (options.Slots) this.slots = { ...this.slots, ...options.Slots };
    if (options.Callbacks) this.callbacks = { ...this.callbacks, ...options.Callbacks };

    this.invalidateEditDialogIfConfigChanged();
    this.eventModalCtrl.SyncSources(this.sources, this.readOnly);
    if (this.hasRichEvents) {
      this.reconcileSelectedEventVisibility();
      if (!isInit && (this.mode !== prevMode || FormatCalendarDateKey(this.anchorDate) !== prevAnchorKey)) {
        this.emitDateRangeChange();
      }
    }
  }

  private mergeIncomingSources(incoming?: CalendarSourceSummary[]): CalendarSourceSummary[] {
    if (!incoming) {
      this.lastSyncedSourceVisibility.clear();
      return [];
    }
    const existingById = new Map<string, CalendarSourceSummary>();
    for (const s of this.sources) {
      existingById.set(s.SourceID.toLowerCase(), s);
    }
    const nextSyncedVis = new Map<string, boolean>();
    const merged = incoming.map((src) => {
      const key = src.SourceID.toLowerCase();
      const incomingVis = src.Visible !== false;
      nextSyncedVis.set(key, incomingVis);
      const prevSyncedVis = this.lastSyncedSourceVisibility.get(key);
      const existing = existingById.get(key);
      // If caller did NOT change Visible from its last synced value, preserve user local checkbox toggle!
      const effectiveVis =
        existing && prevSyncedVis !== undefined && incomingVis === prevSyncedVis
          ? existing.Visible
          : incomingVis;
      return { ...src, Visible: effectiveVis };
    });
    this.lastSyncedSourceVisibility.clear();
    for (const [k, v] of nextSyncedVis.entries()) {
      this.lastSyncedSourceVisibility.set(k, v);
    }
    return merged;
  }

  private rebuildRecordKeyMap(): void {
    const nextMap = new WeakMap<CalendarRecordLike, string>();
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i]!;
      nextMap.set(rec, ResolveCalendarRecordKey(rec, this.rowKeyField, i));
    }
    this.recordKeyMap = nextMap;
  }

  private resolveRecordItemKey(rec: CalendarRecordLike, fallbackIndex: number): string {
    return this.recordKeyMap.get(rec) ?? ResolveCalendarRecordKey(rec, this.rowKeyField, fallbackIndex);
  }

  private findRecordIndexByKey(eventKey: string): number {
    for (let i = 0; i < this.records.length; i++) {
      const key = this.resolveRecordItemKey(this.records[i]!, i);
      if (CalendarIdsEqual(key, eventKey)) return i;
    }
    return -1;
  }

  private selectDataRecord(eventKey: string, item: CalendarItem): boolean {
    if (this.callbacks.OnBeforeRecordSelect && !this.callbacks.OnBeforeRecordSelect(eventKey, item)) {
      return false;
    }
    this.selectedEventId = eventKey;
    this.callbacks.OnRecordSelect?.(eventKey, item);
    if (this.container) this.Refresh();
    return true;
  }

  private invalidateDossierRequests(): void {
    this.dossierRequestGen++;
    this.activeDossier = null;
    this.isLoadingDossier = false;
  }

  private ensureLiveClock(): void {
    if (this.hasFixedNow || !this.showCurrentTimeLine || this.isDestroyed) {
      this.stopLiveClock();
      return;
    }
    if (this.liveClockTimer) return;
    this.liveClockTimer = setInterval(() => {
      if (this.isDestroyed) {
        this.stopLiveClock();
        return;
      }
      const prevTodayKey = FormatCalendarDateKey(this.now);
      const prevHour = this.now.getHours();
      this.now = new Date();
      const nextTodayKey = FormatCalendarDateKey(this.now);
      if (prevTodayKey !== nextTodayKey || (!this.hasRichEvents && this.now.getHours() !== prevHour)) {
        if (this.container) this.Refresh();
        return;
      }
      this.updateLiveTimeLineInPlace();
    }, LIVE_CLOCK_REFRESH_MS);
  }

  private stopLiveClock(): void {
    if (this.liveClockTimer) {
      clearInterval(this.liveClockTimer);
      this.liveClockTimer = null;
    }
  }

  private updateLiveTimeLineInPlace(): void {
    if (!this.container) return;
    const lines = this.container.querySelectorAll<HTMLElement>('[data-mj-cal-now-line="true"]');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const col = line.parentElement;
      const slotHour = col?.dataset['hour'];
      const startH = slotHour !== undefined ? Number(slotHour) : Number(col?.dataset['startHour'] ?? DEFAULT_CALENDAR_GRID_START_HOUR);
      const endH = slotHour !== undefined ? startH + 1 : Number(col?.dataset['endHour'] ?? DEFAULT_CALENDAR_GRID_END_HOUR);
      const colDateKey = col?.dataset['dateKey'] ?? col?.closest<HTMLElement>('[data-date]')?.dataset['date'] ?? FormatCalendarDateKey(this.now);
      const pct = ComputeCurrentTimePercent(colDateKey, this.now, startH, endH);
      if (pct !== null) {
        line.style.display = '';
        line.style.top = `${pct}%`;
      } else {
        line.style.display = 'none';
      }
    }
  }

  private stepPeriod(direction: -1 | 1): void {
    if (this.mode === 'month') {
      this.anchorDate = new Date(this.anchorDate.getFullYear(), this.anchorDate.getMonth() + direction, 1);
    } else if (this.mode === 'week' || this.mode === 'agenda') {
      this.anchorDate = AddDays(this.anchorDate, direction * WORKWEEK_STEP_DAYS);
    } else {
      this.anchorDate = AddDays(this.anchorDate, direction);
    }
    this.overflowPopoverDayIso = null;
    this.emitDateRangeChange();
    if (this.container) this.Refresh();
  }

  private computeVisibleDateWindow(): { StartIso: string; EndIso: string; AnchorDateKey: string } {
    const anchorKey = FormatCalendarDateKey(this.anchorDate);
    const win = ComputeCalendarVisibleWindow(this.mode, this.anchorDate);
    return {
      StartIso: win.StartIso,
      EndIso: win.EndIso,
      AnchorDateKey: anchorKey,
    };
  }

  private emitDateRangeChange(): void {
    if (!this.callbacks.OnDateRangeChanged) return;
    const win = this.computeVisibleDateWindow();
    this.callbacks.OnDateRangeChanged(win.StartIso, win.EndIso, win.AnchorDateKey);
  }

  private resolveRecordFields(): { Start: CalendarField | null; End: CalendarField | null } {
    const inferDateOnly = (fieldName: string, schemaField?: { IsDateOnly?: boolean; DataType?: string }): boolean => {
      if (schemaField) {
        return Boolean(schemaField.IsDateOnly || schemaField.DataType === 'date');
      }
      for (const rec of this.records) {
        const val = rec[fieldName];
        if (val === null || val === undefined || val === '') continue;
        if (typeof val === 'string') {
          return CALENDAR_BARE_DATE_PATTERN.test(val.trim());
        }
        return false;
      }
      return true;
    };

    const isDenied = (name: string | null | undefined): boolean =>
      Boolean(name && this.deniedFields.has(name.trim().toLowerCase()));
    const filterDeniedEnd = (end: CalendarField | null): CalendarField | null =>
      end && !isDenied(end.Name) ? end : null;
    const resolveActualFieldName = (requested: string, schemaField?: { Name: string }): string => {
      if (schemaField) return schemaField.Name;
      if (this.records.some((rec) => Object.prototype.hasOwnProperty.call(rec, requested))) {
        return requested;
      }
      const target = requested.toLowerCase();
      for (const rec of this.records) {
        const match = Object.keys(rec).find((k) => k.toLowerCase() === target);
        if (match) return match;
      }
      return requested;
    };

    if (this.startField) {
      if (isDenied(this.startField)) {
        return { Start: null, End: null };
      }
      const sf = this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.startField.toLowerCase());
      const ef = this.endField
        ? this.schema?.Fields.find((f) => f.Name.toLowerCase() === this.endField.toLowerCase())
        : undefined;
      const resolvedStartName = resolveActualFieldName(this.startField, sf);
      const resolvedEndName = this.endField ? resolveActualFieldName(this.endField, ef) : '';
      const start: CalendarField = {
        Name: resolvedStartName,
        DateOnly: inferDateOnly(resolvedStartName, sf),
      };
      const rawEnd: CalendarField | null =
        this.endField && this.endField.toLowerCase() !== this.startField.toLowerCase()
          ? {
              Name: resolvedEndName,
              DateOnly: inferDateOnly(resolvedEndName, ef),
            }
          : null;
      return { Start: start, End: filterDeniedEnd(rawEnd) };
    }
    // Exclude denied fields from schema BEFORE resolving Start or End so a denied End field can never become inferred Start (Astra R3-H3).
    const allowedSchema = this.schema
      ? {
          ...this.schema,
          Fields: this.schema.Fields.filter((f) => !isDenied(f.Name)),
        }
      : this.schema;
    const allowedEndField = this.endField && !isDenied(this.endField) ? this.endField : undefined;
    const resolved = CalendarPlacementEngine.ResolveFields(allowedSchema, undefined, allowedEndField);
    return { Start: resolved.Start, End: filterDeniedEnd(resolved.End) };
  }

  /**
   * Deterministic fingerprint of effective dataset identity, resolved date fields,
   * permissions, and editability captured when an edit dialog opens (Astra R6-H1/L1, R7-H1/L1).
   */
  private computeEditDialogConfigSignature(): string {
    const fields = this.resolveRecordFields();
    const startField = this.resolveEffectiveStartField(fields.Start);
    const endField =
      fields.End && startField && fields.End.Name.toLowerCase() !== startField.Name.toLowerCase()
        ? fields.End
        : null;
    const startSig = startField ? `${startField.Name.toLowerCase()}:${startField.DateOnly ? '1' : '0'}` : 'none';
    const endSig = endField ? `${endField.Name.toLowerCase()}:${endField.DateOnly ? '1' : '0'}` : 'none';
    const recordExists =
      this.activeEditDialogEventKey !== null && this.findRecordIndexByKey(this.activeEditDialogEventKey) >= 0;
    return [
      this.schema?.Name ?? '',
      startSig,
      endSig,
      this.rowKeyField.trim().toLowerCase(),
      this.readOnly ? '1' : '0',
      this.allowDragReschedule ? '1' : '0',
      this.allowResize ? '1' : '0',
      recordExists ? '1' : '0',
    ].join('|');
  }

  /** Close an open Data-Viewing edit dialog when effective dataset/permissions/resolved fields change. */
  private invalidateEditDialogIfConfigChanged(): void {
    if (this.activeEditDialogSignature === null || this.activeEditDialogEventKey === null) return;
    // Rebuild live key map so in-place record ID mutations cannot keep a stale dialog open (Astra R8-H1).
    this.rebuildRecordKeyMap();
    if (this.hasRichEvents || this.computeEditDialogConfigSignature() !== this.activeEditDialogSignature) {
      this.closeEditDialog(false);
    }
  }

  /** Resolve a permission-safe Start field, refusing fallback to any denied column (Astra R4-H3). */
  private resolveEffectiveStartField(resolvedStart: CalendarField | null): CalendarField | null {
    if (resolvedStart) {
      return this.deniedFields.has(resolvedStart.Name.trim().toLowerCase()) ? null : resolvedStart;
    }
    const fallbackName = this.startField || 'StartDate';
    if (this.deniedFields.has(fallbackName.trim().toLowerCase())) {
      return null;
    }
    // If the schema declared date fields and all of them were denied, do not fall back to a guessed column.
    const schemaHasAnyDateField = Boolean(
      this.schema?.Fields.some(
        (f) => (f.DataType === 'date' || f.DataType === 'datetime') && !f.Name.startsWith('__mj_'),
      ),
    );
    if (schemaHasAnyDateField) {
      return null;
    }
    return { Name: fallbackName, DateOnly: true };
  }

  private getEffectiveEvents(): CalendarEventModel[] {
    if (this.optimisticRsvpByEventId.size === 0) return this.events;
    return this.events.map((evt) => {
      const opt = this.optimisticRsvpByEventId.get(evt.ID.toLowerCase());
      return opt ? { ...evt, ResponseStatus: opt.Status } : evt;
    });
  }

  private getVisibleEvents(): CalendarEventModel[] {
    const effective = this.getEffectiveEvents();
    if (!this.hasSourcesProp) return effective;
    const visibleSourceIds = new Set(
      this.sources.filter((s) => s.Visible !== false).map((s) => s.SourceID.toLowerCase()),
    );
    return effective.filter((evt) => visibleSourceIds.has(evt.SourceID.toLowerCase()));
  }

  private reconcileSelectedEventVisibility(): void {
    if (!this.selectedEventId) return;
    const visible = this.getVisibleEvents();
    const stillVisible = visible.some((e) => CalendarIdsEqual(e.ID, this.selectedEventId));
    if (!stillVisible) {
      this.invalidateDossierRequests();
      this.selectedEventId = null;
    }
  }

  private hasWritableSource(): boolean {
    return this.sources.some((s) => ResolveCalendarFeatureVisibility(s, null).CanCreateEvent);
  }

  private recomputeLocalConflicts(): void {
    const blockingSourceIds = this.hasSourcesProp
      ? new Set(this.sources.filter((s) => s.BlocksAvailability !== false).map((s) => s.SourceID))
      : undefined;
    this.events = AnnotateEventsWithConflicts(this.events, blockingSourceIds);
  }

  private toggleSource(sourceId: string): void {
    let nextVisible = true;
    this.sources = this.sources.map((s) => {
      if (CalendarIdsEqual(s.SourceID, sourceId)) {
        nextVisible = !s.Visible;
        return { ...s, Visible: nextVisible };
      }
      return s;
    });
    this.reconcileSelectedEventVisibility();
    this.callbacks.OnToggleCalendarSource?.(sourceId, nextVisible);
    if (this.container) this.Refresh();
  }

  private async selectRichEvent(event: CalendarEventModel): Promise<void> {
    const sameSelection = CalendarIdsEqual(this.selectedEventId, event.ID);
    const hasMatchingDossier =
      this.activeDossier !== null && CalendarIdsEqual(this.activeDossier.Event.ID, event.ID);
    this.selectedEventId = event.ID;
    this.rsvpErrorByEventId.delete(event.ID.toLowerCase());
    this.callbacks.OnEventClick?.(event);

    const loader = this.callbacks.OnLoadEventDossier;
    if (loader || !sameSelection || !hasMatchingDossier) {
      this.invalidateDossierRequests();
    }
    if (loader && this.showDetailDrawer) {
      const reqGen = this.dossierRequestGen;
      this.isLoadingDossier = true;
      if (this.container) this.Refresh();
      try {
        const dossier = await loader(event);
        if (this.isDestroyed || reqGen !== this.dossierRequestGen) return;
        if (!CalendarIdsEqual(this.selectedEventId, event.ID)) return;
        if (dossier && !CalendarIdsEqual(dossier.Event.ID, event.ID)) {
          this.activeDossier = null;
        } else {
          this.activeDossier = dossier;
        }
        this.isLoadingDossier = false;
        if (this.container) this.Refresh();
      } catch {
        if (this.isDestroyed || reqGen !== this.dossierRequestGen) return;
        this.activeDossier = null;
        this.isLoadingDossier = false;
        if (this.container) this.Refresh();
      }
      return;
    }
    if (this.container) this.Refresh();
  }

  private async handleRsvpResponse(event: CalendarEventModel, action: CalendarRsvpAction): Promise<void> {
    const handler = this.callbacks.OnRespondRsvp;
    if (this.readOnly || !handler) return;
    const key = event.ID.toLowerCase();
    if (this.pendingRsvpEventIds.has(key)) return;

    const currentBase = this.events.find((e) => CalendarIdsEqual(e.ID, event.ID));
    const prevStatus: CalendarResponseStatus = currentBase?.ResponseStatus ?? event.ResponseStatus;
    const nextStatus: CalendarResponseStatus =
      action === 'Accept' ? 'Accepted' : action === 'TentativelyAccept' ? 'Tentative' : 'Declined';
    const revision = ++this.rsvpRevisionSeq;
    this.pendingRsvpEventIds.add(key);
    this.rsvpErrorByEventId.delete(key);
    this.optimisticRsvpByEventId.set(key, { Status: nextStatus, PreviousStatus: prevStatus, Revision: revision });
    if (this.container) this.Refresh();

    const rollbackIfNeeded = (): void => {
      // Also restore base array if caller cloned ctrl.Events containing our optimistic status mid-flight!
      this.events = this.events.map((e) =>
        CalendarIdsEqual(e.ID, event.ID) && e.ResponseStatus === nextStatus
          ? { ...e, ResponseStatus: prevStatus }
          : e,
      );
    };

    try {
      const res = await handler(event, action);
      if (this.isDestroyed) return;
      const currentOpt = this.optimisticRsvpByEventId.get(key);
      if (currentOpt?.Revision !== revision) return;
      this.optimisticRsvpByEventId.delete(key);

      if (!res?.Success) {
        rollbackIfNeeded();
        this.rsvpErrorByEventId.set(key, res?.ErrorMessage ?? 'Could not save RSVP response.');
      } else {
        this.events = this.events.map((e) =>
          CalendarIdsEqual(e.ID, event.ID) ? { ...e, ResponseStatus: nextStatus } : e,
        );
        if (this.activeDossier && CalendarIdsEqual(this.activeDossier.Event.ID, event.ID)) {
          this.activeDossier = {
            ...this.activeDossier,
            Event: { ...this.activeDossier.Event, ResponseStatus: nextStatus },
          };
        }
        this.recomputeLocalConflicts();
        this.callbacks.OnEventsChanged?.(this.events);
      }
    } catch (err) {
      if (this.isDestroyed) return;
      const currentOpt = this.optimisticRsvpByEventId.get(key);
      if (currentOpt?.Revision === revision) {
        this.optimisticRsvpByEventId.delete(key);
        rollbackIfNeeded();
      }
      this.rsvpErrorByEventId.set(
        key,
        err instanceof Error ? err.message : 'Could not save RSVP response.',
      );
    } finally {
      this.pendingRsvpEventIds.delete(key);
      if (!this.isDestroyed && this.container) this.Refresh();
    }
  }

  private createEventModalController(): MJCalendarEventModalController {
    return new MJCalendarEventModalController({
      OnSubmit: async (draft) => {
        if (this.isDestroyed || this.readOnly) {
          return { Success: false, ErrorMessage: 'Calendar is read-only.' };
        }
        // H10: Verify target source still exists and is writable at submission time!
        const targetSourceValid = this.sources.some(
          (s) =>
            CalendarIdsEqual(s.SourceID, draft.SourceID) &&
            s.CanEdit &&
            s.Capabilities.SupportsCalendarWrite &&
            s.HealthStatus === 'Healthy',
        );
        if (!targetSourceValid) {
          return { Success: false, ErrorMessage: 'The selected calendar is no longer available or writable.' };
        }
        const sessionGen = this.modalSessionGen;
        const isEdit = Boolean(draft.ExistingEventID);
        const handler = isEdit ? this.callbacks.OnUpdateEvent : this.callbacks.OnCreateEvent;
        if (!handler) {
          return { Success: false, ErrorMessage: 'Event saving is not configured.' };
        }
        const res = await handler(draft);
        // M4: Guard against destruction, modal close, or surface switch while async submit was in flight!
        if (this.isDestroyed || !this.hasRichEvents || sessionGen !== this.modalSessionGen) {
          return res;
        }
        if (res.Success && res.Event) {
          const saved = res.Event;
          // R2-M1: Idempotent upsert by event identity so upstream reconciliation + controller never duplicate!
          const exists = this.events.some((e) => CalendarIdsEqual(e.ID, saved.ID));
          this.events = exists
            ? this.events.map((e) => (CalendarIdsEqual(e.ID, saved.ID) ? saved : e))
            : [...this.events, saved];
          this.recomputeLocalConflicts();
          this.callbacks.OnEventsChanged?.(this.events);
          this.selectedEventId = saved.ID;
          // H6: Keep activeDossier synchronized with the saved event when no dossier loader refreshes it!
          if (this.activeDossier && CalendarIdsEqual(this.activeDossier.Event.ID, saved.ID)) {
            this.activeDossier = { ...this.activeDossier, Event: saved };
          } else if (this.activeDossier && !CalendarIdsEqual(this.activeDossier.Event.ID, saved.ID)) {
            this.activeDossier = null;
          }
          if (this.callbacks.OnLoadEventDossier && this.showDetailDrawer) {
            void this.selectRichEvent(saved);
          } else if (this.container) {
            this.Refresh();
          }
        }
        return res;
      },
      OnSearchAttendees: (q) => this.callbacks.OnSearchAttendees?.(q) ?? Promise.resolve([]),
      OnClose: () => {
        this.modalSessionGen++;
      },
    });
  }

  private closeEditDialog(restoreFocus: boolean): void {
    this.dialogListeners.Clear();
    if (this.editDialogHostEl) {
      ClearEl(this.editDialogHostEl);
    }
    const opener = this.activeEditDialogOpener;
    const savedKey = this.activeEditDialogEventKey;
    this.activeEditDialogOpener = null;
    this.activeEditDialogEventKey = null;
    this.activeEditDialogSignature = null;
    if (restoreFocus) {
      if (opener && opener.isConnected) {
        opener.focus();
      } else if (savedKey && this.container) {
        const nodes = this.container.querySelectorAll<HTMLElement>('[data-event-key]');
        for (let i = 0; i < nodes.length; i++) {
          if (CalendarIdsEqual(nodes[i]!.dataset['eventKey'], savedKey)) {
            nodes[i]!.focus();
            break;
          }
        }
      }
    }
  }

  private captureFocusSnapshot(): FocusSnapshot | null {
    if (!this.container) return null;
    const active = this.container.ownerDocument.activeElement as HTMLElement | null;
    if (!active || !this.container.contains(active)) return null;
    if (this.modalHostEl && this.modalHostEl.contains(active)) return null;
    if (this.editDialogHostEl && this.editDialogHostEl.contains(active)) return null;

    const eventKey = active.dataset['eventKey'];
    if (eventKey) return { Kind: 'event', Value: eventKey };
    const overflowDate = active.dataset['overflowDate'];
    if (overflowDate) return { Kind: 'overflow', Value: overflowDate };
    const testId = active.dataset['testid'];
    if (testId) return { Kind: 'testid', Value: testId };
    return null;
  }

  private restoreFocusSnapshot(snapshot: FocusSnapshot | null): void {
    if (!this.container) return;
    if (this.pendingOverflowFocusDayIso) {
      const dayIso = this.pendingOverflowFocusDayIso;
      this.pendingOverflowFocusDayIso = null;
      const chip = this.container.querySelector<HTMLElement>(`[data-overflow-date="${dayIso}"]`);
      if (chip) {
        chip.focus();
        return;
      }
    }
    if (!snapshot) return;
    let target: HTMLElement | null = null;
    if (snapshot.Kind === 'event') {
      const nodes = this.container.querySelectorAll<HTMLElement>('[data-event-key]');
      for (let i = 0; i < nodes.length; i++) {
        if (CalendarIdsEqual(nodes[i]!.dataset['eventKey'], snapshot.Value)) {
          target = nodes[i]!;
          break;
        }
      }
    } else if (snapshot.Kind === 'overflow') {
      target = this.container.querySelector<HTMLElement>(`[data-overflow-date="${snapshot.Value}"]`);
    } else if (snapshot.Kind === 'testid') {
      target = this.container.querySelector<HTMLElement>(`[data-testid="${snapshot.Value}"]`);
    }
    if (target && target.isConnected) {
      target.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Private: DOM rendering
  // ---------------------------------------------------------------------------

  private render(): void {
    if (!this.container) return;
    const focusSnap = this.captureFocusSnapshot();
    const doc = this.container.ownerDocument;
    this.listeners.Clear();

    // Preserve active modal & edit dialog hosts in-place in DOM so unrelated refreshes NEVER detach an open modal or drop its focus!
    const existingModalHost = this.modalHostEl;
    const existingEditHost = this.editDialogHostEl;
    for (const child of Array.from(this.container.childNodes)) {
      if (child !== existingModalHost && child !== existingEditHost) {
        this.container.removeChild(child);
      }
    }

    const anchorKey = FormatCalendarDateKey(this.anchorDate);
    const today = StartOfDay(this.now);
    const todayKey = FormatCalendarDateKey(today);

    const visibleEvents = this.hasRichEvents ? this.getVisibleEvents() : [];
    const selectedEvent =
      this.hasRichEvents && this.selectedEventId
        ? visibleEvents.find((e) => CalendarIdsEqual(e.ID, this.selectedEventId)) ?? null
        : null;

    const showMini = this.showMiniMonth ?? this.showCalendarSources;
    const hasSidebar = this.showCalendarSources || showMini;
    const isDossierOpen = this.hasRichEvents && this.showDetailDrawer && selectedEvent !== null;

    const root = CreateHtmlEl(doc, 'section', {
      class: hasSidebar || this.hasRichEvents ? 'mj-cal-shell mj-cal-workspace' : 'mj-cal-shell',
      'data-mj-ui-layer': 'L1',
      'data-mj-ui-name': 'mj-calendar',
      'data-mj-calendar': 'true',
      'data-mode': this.mode,
      'data-surface': this.hasRichEvents ? 'events' : 'data',
      'data-has-sidebar': String(hasSidebar),
      'data-dossier-open': String(isDossierOpen),
      role: 'region',
      'aria-label': this.ariaLabel,
    });
    if (this.testId) root.dataset['testid'] = this.testId;

    // 1. Optional left sidebar (Mini-Month + Calendar Sources) — gated OFF by default
    if (hasSidebar) {
      root.appendChild(
        RenderCalendarSidebar({
          Doc: doc,
          AnchorDateKey: anchorKey,
          TodayKey: todayKey,
          Events: visibleEvents,
          Sources: this.sources,
          ShowMiniMonth: showMini,
          ShowCalendarSources: this.showCalendarSources,
          IsLoading: this.isLoading,
          Listeners: this.listeners,
          OnSelectDate: (k) => this.SelectDate(k),
          OnToggleSource: (id) => this.toggleSource(id),
        }),
      );
    }

    // 2. Center main column (Toolbar + Incomplete Banner + Legend + Active View)
    const main = CreateEl(doc, 'div', 'mj-cal-main');
    main.appendChild(this.buildToolbar(doc, anchorKey));

    if (this.showConflictIndicators && this.incompleteSources.length > 0) {
      const banner = CreateEl(doc, 'div', 'mj-cal-incomplete-banner');
      banner.dataset['testid'] = 'cal-incomplete-banner';
      const names = this.incompleteSources.map((s) => s.DisplayName).join(', ');
      banner.textContent = `⚠ Partial schedule — unable to load events from: ${names}.`;
      main.appendChild(banner);
    }

    if (this.hasRichEvents) {
      main.appendChild(
        RenderCalendarEventsView({
          Doc: doc,
          Mode: this.mode,
          AnchorDateKey: anchorKey,
          TodayKey: todayKey,
          Now: this.now,
          WorkweekOnly: this.workweekOnly ?? true,
          VisibleEvents: visibleEvents,
          SelectedEvent: selectedEvent,
          OverflowPopoverDayIso: this.overflowPopoverDayIso,
          ShowConflictIndicators: this.showConflictIndicators,
          ShowRsvpIndicators: this.showRsvpIndicators,
          ShowCurrentTimeLine: this.showCurrentTimeLine,
          IsLoading: this.isLoading,
          EmptyMessage: this.emptyMessage,
          Listeners: this.listeners,
          OnSelectEvent: (evt) => void this.selectRichEvent(evt),
          OnEventDoubleClick: this.callbacks.OnEventDoubleClick,
          OnToggleOverflowPopover: (dayIso) => {
            if (dayIso === null && this.overflowPopoverDayIso) {
              this.pendingOverflowFocusDayIso = this.overflowPopoverDayIso;
            }
            this.overflowPopoverDayIso = dayIso;
            this.Refresh();
          },
          OnSlotClick:
            !this.readOnly &&
            (Boolean(this.callbacks.OnSlotClick) ||
              (this.showNewEventButton && Boolean(this.callbacks.OnCreateEvent) && this.hasWritableSource()))
              ? (dateKey, startHour) => {
                  if (this.callbacks.OnSlotClick) {
                    this.callbacks.OnSlotClick(dateKey, startHour);
                  } else if (this.showNewEventButton && this.callbacks.OnCreateEvent && this.hasWritableSource()) {
                    this.OpenCreateModal(dateKey, startHour);
                  }
                }
              : undefined,
        }),
      );
      root.appendChild(main);

      // 3. Optional right detail/dossier drawer — gated OFF by default
      if (isDossierOpen && selectedEvent) {
        const matchingDossier =
          this.activeDossier && CalendarIdsEqual(this.activeDossier.Event.ID, selectedEvent.ID)
            ? this.activeDossier
            : null;
        if (this.slots.RenderDetailPanel) {
          const customSlot = CreateEl(doc, 'aside', 'mj-cal-dossier');
          customSlot.dataset['testid'] = 'cal-detail-slot';
          this.slots.RenderDetailPanel(customSlot, selectedEvent, matchingDossier);
          root.appendChild(customSlot);
        } else {
          const hasDossierLoader = Boolean(this.callbacks.OnLoadEventDossier);
          const canEditThis = !this.readOnly && Boolean(this.callbacks.OnUpdateEvent);

          root.appendChild(
            RenderCalendarDossierDrawer({
              Doc: doc,
              Event: selectedEvent,
              Sources: this.sources,
              AllEvents: visibleEvents,
              Dossier: matchingDossier,
              IsLoadingDossier: this.isLoadingDossier,
              HasDossierLoader: hasDossierLoader,
              ReadOnly: this.readOnly,
              ShowConflictIndicators: this.showConflictIndicators,
              ShowRsvpIndicators: this.showRsvpIndicators,
              ExternalConflicts: this.externalConflicts,
              PendingRsvpEventIds: this.pendingRsvpEventIds,
              RsvpErrorByEventId: this.rsvpErrorByEventId,
              Listeners: this.listeners,
              OnClose: () => {
                this.invalidateDossierRequests();
                this.selectedEventId = null;
                this.Refresh();
              },
              OnEditEvent: canEditThis
                ? (evt) => {
                    const authoritativeEvent = matchingDossier?.Event ?? evt;
                    if (!CalendarIdsEqual(authoritativeEvent.ID, selectedEvent.ID)) return;
                    if (hasDossierLoader && (!matchingDossier || matchingDossier.CanEdit === false)) return;
                    if (selectedEvent.IsPrivate || authoritativeEvent.IsPrivate || authoritativeEvent.IsEditableComplete === false) return;
                    this.modalSessionGen++;
                    this.eventModalCtrl.Open({
                      Sources: this.sources,
                      ExistingEvents: this.getEffectiveEvents(),
                      EventToEdit: authoritativeEvent,
                    });
                  }
                : undefined,
              OnCancelEvent:
                !this.readOnly && this.callbacks.OnCancelEvent
                  ? (evt) => {
                      const cancelHandler = this.callbacks.OnCancelEvent!;
                      void Promise.resolve()
                        .then(() => cancelHandler(evt))
                        .then((res) => {
                          if (this.isDestroyed || !res?.Success) return;
                          this.events = this.events.filter((e) => !CalendarIdsEqual(e.ID, evt.ID));
                          this.recomputeLocalConflicts();
                          this.callbacks.OnEventsChanged?.(this.events);
                          if (CalendarIdsEqual(this.selectedEventId, evt.ID)) {
                            this.invalidateDossierRequests();
                            this.selectedEventId = null;
                          }
                          this.Refresh();
                        })
                        .catch(() => {
                          // Failure handled silently without breaking UI state
                        });
                    }
                  : undefined,
              OnRespondRsvp:
                !this.readOnly && this.callbacks.OnRespondRsvp
                  ? (evt, action) => void this.handleRsvpResponse(evt, action)
                  : undefined,
              OnProposeNewTime: this.callbacks.OnProposeNewTime,
              OnAttachEventToRecord: !this.readOnly ? this.callbacks.OnAttachEventToRecord : undefined,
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
        const startField = this.resolveEffectiveStartField(resolved.Start);
        const items = startField
          ? CalendarPlacementEngine.BuildItems(this.records, startField, resolved.End)
          : [];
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
          ResolveItemKey: (item: CalendarItem, idx: number) => this.resolveRecordItemKey(item.Record, idx),
          DeniedFields: this.deniedFields,
          MaxVisibleLanes: this.maxVisibleLanes,
          ShowColorLegend: this.showColorLegend,
          ShowCurrentTimeLine: this.showCurrentTimeLine,
          AllowDragReschedule: this.allowDragReschedule,
          AllowResize: this.allowResize,
          EnableQuickCreate: this.enableQuickCreate,
          ReadOnly: this.readOnly,
          KeyboardNavigation: this.keyboardNavigation,
          SelectedEventKey: this.selectedEventId,
          OverflowPopoverDayIso: this.overflowPopoverDayIso,
          GetDragging: () => this.draggingState,
          Slots: this.slots,
          Listeners: this.listeners,
          OnSetDragging: (st: { Key: string; FirstDay: Date } | null) => {
            this.draggingState = st;
          },
          OnSelectEvent: (key: string, item: CalendarItem) => {
            this.selectDataRecord(key, item);
          },
          OnActivateEvent: (key: string, item: CalendarItem) => {
            this.callbacks.OnRecordActivate?.(key, item);
          },
          OnMoveEvent: (key: string, delta: number) => {
            this.MoveEvent(key, delta);
          },
          OnOpenEventEditDialog: (key: string, opener: HTMLElement) => {
            this.OpenEventEditDialog(key, opener);
          },
          OnQuickCreate: (day: Date) => {
            this.QuickCreate(day);
          },
          OnToggleOverflowPopover: (dayIso: string | null) => {
            if (dayIso === null && this.overflowPopoverDayIso) {
              this.pendingOverflowFocusDayIso = this.overflowPopoverDayIso;
            }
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

    // Insert workspace shell BEFORE existing modal/dialog hosts so modal DOM nodes stay untouched and never lose focus!
    if (existingModalHost && existingModalHost.parentElement === this.container) {
      this.container.insertBefore(root, existingModalHost);
    } else if (existingEditHost && existingEditHost.parentElement === this.container) {
      this.container.insertBefore(root, existingEditHost);
    } else {
      this.container.appendChild(root);
    }

    // Mount built-in event modal host as a sibling OUTSIDE the .mj-cal-workspace grid (H16)!
    if (!existingModalHost) {
      this.modalHostEl = CreateEl(doc, 'div', 'mj-cal-modal-host');
      this.eventModalCtrl.Mount(this.modalHostEl);
      this.container.appendChild(this.modalHostEl);
    } else if (existingModalHost.parentElement !== this.container) {
      this.container.appendChild(existingModalHost);
    }

    if (existingEditHost && existingEditHost.childElementCount > 0 && existingEditHost.parentElement !== this.container) {
      this.container.appendChild(existingEditHost);
    }

    this.restoreFocusSnapshot(focusSnap);
  }

  private buildToolbar(doc: Document, anchorKey: string): HTMLElement {
    const bar = CreateEl(doc, 'header', 'mj-cal-toolbar');

    const left = CreateEl(doc, 'div', 'mj-cal-toolbar-left');
    // Primary action button ALWAYS leftmost when enabled
    if (this.showNewEventButton) {
      const canCreate = !this.readOnly && Boolean(this.callbacks.OnCreateEvent) && this.hasWritableSource();
      const newBtn = CreateBtn(doc, 'mj-cal-btn mj-cal-btn-primary', '+ New Event', 'cal-new-event-btn');
      newBtn.disabled = !canCreate;
      this.listeners.Add(newBtn, 'click', () => this.OpenCreateModal(anchorKey));
      left.appendChild(newBtn);
    }

    const navGroup = CreateEl(doc, 'div', 'mj-cal-nav-group');
    const prevBtn = CreateBtn(doc, 'mj-cal-btn', '‹', 'cal-nav-prev');
    prevBtn.setAttribute('aria-label', `Previous ${this.mode}`);
    const todayBtn = CreateBtn(doc, 'mj-cal-btn', 'Today', 'cal-nav-today');
    const nextBtn = CreateBtn(doc, 'mj-cal-btn', '›', 'cal-nav-next');
    nextBtn.setAttribute('aria-label', `Next ${this.mode}`);
    this.listeners.Add(prevBtn, 'click', () => this.Previous());
    this.listeners.Add(todayBtn, 'click', () => this.Today());
    this.listeners.Add(nextBtn, 'click', () => this.Next());
    navGroup.append(prevBtn, todayBtn, nextBtn);
    if (this.callbacks.OnRefresh) {
      const refreshBtn = CreateBtn(doc, 'mj-cal-btn', '↻', 'cal-nav-refresh');
      refreshBtn.setAttribute('aria-label', 'Refresh calendar');
      refreshBtn.title = 'Refresh calendar';
      this.listeners.Add(refreshBtn, 'click', () => this.callbacks.OnRefresh?.());
      navGroup.appendChild(refreshBtn);
    }
    left.appendChild(navGroup);

    const heading = CreateEl(doc, 'h2', 'mj-cal-title mj-cal-range-title', this.formatToolbarRangeLabel(anchorKey));
    heading.dataset['testid'] = 'cal-range-label';
    left.appendChild(heading);
    bar.appendChild(left);

    const right = CreateEl(doc, 'div', 'mj-cal-toolbar-right');
    if (this.showTimeZonePill) {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const tzPill = CreateEl(doc, 'span', 'mj-cal-tz-pill', tz);
      tzPill.title = `Displaying times in ${tz}`;
      tzPill.dataset['testid'] = 'cal-tz-pill';
      right.appendChild(tzPill);
    }

    const modes = CreateEl(doc, 'div', 'mj-cal-mode-switcher');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Calendar view mode');
    for (const m of this.enabledModes) {
      const label = m === 'month' ? 'Month' : m === 'week' ? 'Week' : m === 'day' ? 'Day' : 'Agenda';
      const btn = CreateBtn(doc, 'mj-cal-seg-btn', label, `cal-view-${m}-btn`);
      btn.setAttribute('aria-pressed', String(this.mode === m));
      if (this.mode === m) btn.classList.add('mj-cal-seg-btn--active');
      this.listeners.Add(btn, 'click', () => this.SetMode(m));
      modes.appendChild(btn);
    }
    right.appendChild(modes);

    if (this.slots.RenderToolbar) {
      const customToolbarHost = CreateEl(doc, 'div', 'mj-cal-toolbar-custom');
      this.slots.RenderToolbar(customToolbarHost);
      right.appendChild(customToolbarHost);
    }
    bar.appendChild(right);
    return bar;
  }

  private formatToolbarRangeLabel(anchorKey: string): string {
    if (this.mode === 'month') {
      return MONTH_YEAR_FMT.format(this.anchorDate);
    }
    if (this.mode === 'day') {
      return FULL_DAY_FMT.format(this.anchorDate);
    }
    if (this.mode === 'week') {
      const wk = ComputeWorkweekDateKeys(anchorKey);
      const start = ParseCalendarDateKey(wk[0] ?? anchorKey);
      const endOffset = (this.workweekOnly ?? this.hasRichEvents) ? 4 : 6;
      const end = AddDays(start, endOffset);
      return `${SHORT_MONTH_DAY_FMT.format(start)} – ${SHORT_MONTH_DAY_FMT.format(end)}, ${end.getFullYear()}`;
    }
    const end = AddDays(this.anchorDate, AGENDA_LOOKAHEAD_DAYS);
    return `${SHORT_MONTH_DAY_FMT.format(this.anchorDate)} – ${SHORT_MONTH_DAY_FMT.format(end)}, ${end.getFullYear()}`;
  }
}
