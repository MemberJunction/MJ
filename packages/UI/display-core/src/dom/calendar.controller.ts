/**
 * Thin L1 `BaseDisplayController` Calendar Adapter (`MJCalendarController`).
 *
 * Delegates 100% of Month / Week / Day / Agenda DOM rendering, Color-By legend,
 * overflow popover, multi-day span indicators, drag-to-reschedule, and WCAG 2.1 AA
 * keyboard navigation to the canonical `@memberjunction/calendar-core/dom` renderer.
 */

import {
  FormatRescheduledDateValue,
  ShiftDatePreservingTime,
  ToCalendarDate,
  type CalendarItem as CanonicalCalendarItem,
} from '@memberjunction/calendar-core';
import {
  CalendarDomListenerBag,
  RenderDataCalendarBody,
  RenderDataCalendarColorLegend,
  type CalendarDataGridRenderParams,
} from '@memberjunction/calendar-core/dom';
import {
  CalendarPlacementEngine,
  type CalendarItem,
} from '../engines/calendar-placement.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { CalendarMode, CalendarViewConfigSpec } from '../types/display-config.js';
import { AddDays, CalendarDayDelta, FormatIsoDateLocal, StartOfDay } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  NextA11yId,
  OpenAccessibleModalDialog,
  ResolveRecordKey,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterCalendarCreateEventArgs,
  AfterCalendarModeChangeEventArgs,
  AfterEventMoveEventArgs,
  AfterEventResizeEventArgs,
  AfterItemActivateEventArgs,
  BeforeCalendarCreateEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeEventMoveEventArgs,
  BeforeEventResizeEventArgs,
  BeforeItemActivateEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Persisted calendar controller state. */
export interface CalendarControllerState extends BaseDisplayControllerState<CalendarViewConfigSpec> {
  mode: CalendarMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  anchorDate: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Calendar controller event map. */
export interface CalendarEventMap extends BaseDisplayEventMap<CalendarControllerState> {
  BeforeEventMove: BeforeEventMoveEventArgs;
  AfterEventMove: AfterEventMoveEventArgs;
  BeforeEventResize: BeforeEventResizeEventArgs;
  AfterEventResize: AfterEventResizeEventArgs;
  BeforeCalendarCreate: BeforeCalendarCreateEventArgs;
  AfterCalendarCreate: AfterCalendarCreateEventArgs;
  BeforeCalendarModeChange: BeforeCalendarModeChangeEventArgs;
  AfterCalendarModeChange: AfterCalendarModeChangeEventArgs;
}

/** Construction options for {@link MJCalendarController}. */
export interface MJCalendarControllerOptions extends BaseDisplayControllerOptions<CalendarViewConfigSpec> {
  AnchorDate?: Date;
}

const DEFAULT_MAX_EVENTS_PER_CELL = 3; // UX density: keeps month cells legible before "+N more" popover
const WEEK_DAYS_COUNT = 7; // Calendar invariant: 7 days per week

const DEFAULT_CALENDAR_CONFIG: CalendarViewConfigSpec = {
  startFieldName: 'StartDate',
  mode: 'month',
  allowDragReschedule: true,
  enableQuickCreate: true,
  maxEventsPerDayCell: DEFAULT_MAX_EVENTS_PER_CELL,
};

const MONTH_YEAR_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const SHORT_MONTH_DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const FULL_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/**
 * Pure L1 Vanilla DOM Calendar Controller extending {@link BaseDisplayController}
 * and delegating all calendar grid & legend rendering to `@memberjunction/calendar-core/dom`.
 */
// mj-ui-layers-allow: Angular (@memberjunction/ng-calendar) lifted to canonical MJUnifiedCalendarController in @memberjunction/calendar-core/dom; MJCalendarController remains as the BaseDisplayController adapter for @memberjunction/display-react CalendarDisplay & display catalog
export class MJCalendarController extends BaseDisplayController<
  CalendarViewConfigSpec,
  CalendarControllerState,
  CalendarEventMap
> {
  public readonly Modality = 'calendar' as const;
  private mode: CalendarMode;
  private anchorDate: Date;
  private draggingEvent: { Key: string; FirstDay: Date } | null = null;
  private overflowPopoverDayIso: string | null = null;
  private readonly gridListeners = new CalendarDomListenerBag();

  constructor(options: MJCalendarControllerOptions = {}) {
    super(DEFAULT_CALENDAR_CONFIG, options);
    this.mode = this.config.mode ?? 'month';
    this.anchorDate = StartOfDay(options.AnchorDate ?? new Date());
    if (options.Container) {
      this.Mount(options.Container);
    }
  }

  public get Mode(): CalendarMode {
    return this.mode;
  }

  public get AnchorDate(): Date {
    return this.anchorDate;
  }

  /** Switches calendar layout mode (`day` | `week` | `month` | `agenda`); cancelable. */
  public SetMode(nextMode: CalendarMode): boolean {
    if (this.destroyed) return false;
    if (nextMode === this.mode) return true;
    const before = new BeforeCalendarModeChangeEventArgs(this, this.mode, nextMode);
    if (!this.EmitBefore('BeforeCalendarModeChange', before)) return false;
    this.mode = nextMode;
    this.overflowPopoverDayIso = null;
    this.config = { ...this.config, mode: nextMode };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterCalendarModeChange', new AfterCalendarModeChangeEventArgs(this, nextMode));
    this.Announce(`Calendar switched to ${nextMode} view.`);
    return true;
  }

  /** Navigates anchor date back to today. */
  public Today(): void {
    this.anchorDate = StartOfDay(new Date());
    this.overflowPopoverDayIso = null;
    if (this.IsMounted) this.Refresh();
    this.Announce('Navigated to today.');
  }

  /** Advances the active month/week/day window forward. */
  public Next(): void {
    this.anchorDate = this.shiftAnchor(1);
    this.overflowPopoverDayIso = null;
    if (this.IsMounted) this.Refresh();
  }

  /** Moves the active month/week/day window backward. */
  public Previous(): void {
    this.anchorDate = this.shiftAnchor(-1);
    this.overflowPopoverDayIso = null;
    if (this.IsMounted) this.Refresh();
  }

  /** Moves an event by `deltaDays`; cancelable via `BeforeEventMove`. */
  public MoveEvent(eventKey: string, deltaDays: number): boolean {
    if (this.destroyed || !this.config.allowDragReschedule || deltaDays === 0) return false;
    const fields = CalendarPlacementEngine.ResolveFields(this.schema, this.config.startFieldName, this.config.endFieldName);
    const startField = fields.Start ?? { Name: this.config.startFieldName ?? 'StartDate', DateOnly: true };
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), eventKey));
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    if (!item) return false;

    const nextStart = AddDays(item.Start, deltaDays);
    const before = new BeforeEventMoveEventArgs(this, eventKey, deltaDays, item.Start, nextStart);
    if (!this.EmitBefore('BeforeEventMove', before)) return false;

    const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(item, nextStart, startField, fields.End);
    this.records[idx] = { ...rec, ...patch };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterEventMove', new AfterEventMoveEventArgs(this, eventKey, deltaDays, nextStart));
    this.Announce(`Moved event ${eventKey} to ${FormatIsoDateLocal(nextStart)}.`);
    return true;
  }

  /** Resizes an event's end date; cancelable via `BeforeEventResize`. Requires a distinct end field. */
  public ResizeEvent(eventKey: string, nextEndDate: Date): boolean {
    if (this.destroyed || !this.config.allowDragReschedule) return false;
    const fields = CalendarPlacementEngine.ResolveFields(this.schema, this.config.startFieldName, this.config.endFieldName);
    const startField = fields.Start ?? { Name: this.config.startFieldName ?? 'StartDate', DateOnly: true };
    if (!fields.End || fields.End.Name.toLowerCase() === startField.Name.toLowerCase()) return false;
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), eventKey));
    if (idx < 0) return false;
    const target = this.records[idx]!;
    const item = CalendarPlacementEngine.BuildItems([target], startField, fields.End)[0];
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
      const candidate = isDateOnlyInput
        ? ShiftDatePreservingTime(
            ToCalendarDate(target[fields.End.Name], fields.End.DateOnly) ?? item.LastDay,
            CalendarDayDelta(StartOfDay(item.LastDay), StartOfDay(nextEndDate)),
            false,
          )
        : new Date(nextEndDate.getTime());
      clampedEnd = candidate.getTime() < item.Start.getTime() ? new Date(item.Start.getTime()) : candidate;
    }

    const before = new BeforeEventResizeEventArgs(this, eventKey, item.LastDay, clampedEnd);
    if (!this.EmitBefore('BeforeEventResize', before)) return false;

    this.records[idx] = { ...target, [fields.End.Name]: FormatRescheduledDateValue(clampedEnd, fields.End.DateOnly) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterEventResize', new AfterEventResizeEventArgs(this, eventKey, item.LastDay, clampedEnd));
    this.Announce(`Resized event ${eventKey} to end on ${FormatIsoDateLocal(clampedEnd)}.`);
    return true;
  }

  /**
   * Opens an accessible event edit dialog (Start/End date inputs) invoking the exact same
   * `MoveEvent` / `ResizeEvent` (`BeforeEventMove` / `BeforeEventResize`) path as pointer drag.
   */
  public OpenEventEditDialog(eventKey: string, opener?: HTMLElement | null): void {
    if (this.destroyed || !this.rootElement) return;
    const rec = this.records.find((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), eventKey));
    if (!rec) return;
    const fields = CalendarPlacementEngine.ResolveFields(this.schema, this.config.startFieldName, this.config.endFieldName);
    const startField = fields.Start ?? { Name: this.config.startFieldName ?? 'StartDate', DateOnly: true };
    const item = CalendarPlacementEngine.BuildItems([rec], startField, fields.End)[0];
    const titleField = this.config.titleField ?? 'Name';
    const title = this.GetAllowedFieldText(rec, titleField, eventKey);
    const startDate = item?.Start ?? StartOfDay(new Date());
    const endDate = item?.LastDay ?? startDate;
    const doc = this.rootElement.ownerDocument;

    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: `Edit event: ${title}`,
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => {
        untrackOverlay?.();
        untrackOverlay = null;
      },
      RestoreFocus: () => this.FocusItemOrContainer(eventKey),
      RenderBody: (body, dismiss) => {
        const startId = NextA11yId('cal-start');
        const endId = NextA11yId('cal-end');

        const sf = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        sf.appendChild(CreateHtmlElement(doc, 'label', { for: startId }, 'Start date'));
        const startInput = CreateHtmlElement(doc, 'input', {
          id: startId,
          type: 'date',
          'data-mj-cal-edit-start': eventKey,
        });
        startInput.value = FormatIsoDateLocal(startDate);
        sf.appendChild(startInput);
        body.appendChild(sf);

        const ef = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        ef.appendChild(CreateHtmlElement(doc, 'label', { for: endId }, 'End date'));
        const endInput = CreateHtmlElement(doc, 'input', {
          id: endId,
          type: 'date',
          'data-mj-cal-edit-end': eventKey,
        });
        endInput.value = FormatIsoDateLocal(endDate);
        ef.appendChild(endInput);
        body.appendChild(ef);

        const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
        const saveBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
          'data-mj-cal-edit-save': eventKey,
        }, 'Save');
        const cancelBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
        }, 'Cancel');

        const initialEndIso = FormatIsoDateLocal(endDate);
        saveBtn.addEventListener('click', () => {
          let movedDelta = 0;
          const parsedStart = startInput.value ? new Date(`${startInput.value}T00:00:00`) : null;
          if (parsedStart && !Number.isNaN(parsedStart.getTime())) {
            const deltaDays = CalendarDayDelta(StartOfDay(startDate), StartOfDay(parsedStart));
            if (deltaDays !== 0 && this.MoveEvent(eventKey, deltaDays)) {
              movedDelta = deltaDays;
            }
          }
          const parsedEnd = endInput.value ? new Date(`${endInput.value}T00:00:00`) : null;
          const expectedEndIso = FormatIsoDateLocal(AddDays(endDate, movedDelta));
          if (
            parsedEnd &&
            !Number.isNaN(parsedEnd.getTime()) &&
            endInput.value !== initialEndIso &&
            endInput.value !== expectedEndIso
          ) {
            this.ResizeEvent(eventKey, parsedEnd);
          }
          dismiss();
        });
        cancelBtn.addEventListener('click', dismiss);

        footer.appendChild(saveBtn);
        footer.appendChild(cancelBtn);
        body.appendChild(footer);
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
  }

  /** Requests quick creation on `date`; cancelable via `BeforeCalendarCreate`. */
  public QuickCreate(date: Date): boolean {
    if (this.destroyed || !this.config.enableQuickCreate) return false;
    const normalized = StartOfDay(date);
    const before = new BeforeCalendarCreateEventArgs(this, normalized);
    if (!this.EmitBefore('BeforeCalendarCreate', before)) return false;
    this.EmitAfter('AfterCalendarCreate', new AfterCalendarCreateEventArgs(this, normalized));
    this.Announce(`Quick-create requested for ${FormatIsoDateLocal(normalized)}.`);
    return true;
  }

  public override GetState(): CalendarControllerState {
    return {
      ...super.GetState(),
      mode: this.mode,
      anchorDate: FormatIsoDateLocal(this.anchorDate),
    };
  }

  public override Destroy(): void {
    this.gridListeners.Clear();
    super.Destroy();
  }

  protected override OnConfigChange(): void {
    this.mode = this.config.mode ?? 'month';
  }

  protected override OnStateApply(state: Partial<CalendarControllerState>): void {
    if (state.mode) this.mode = state.mode;
    if (state.anchorDate) {
      const parsed = new Date(`${state.anchorDate}T00:00:00`);
      if (!Number.isNaN(parsed.getTime())) this.anchorDate = StartOfDay(parsed);
    }
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    this.gridListeners.Clear();
    const resolved = CalendarPlacementEngine.ResolveFields(this.schema, this.config.startFieldName, this.config.endFieldName);
    const startField = resolved.Start ?? { Name: this.config.startFieldName ?? 'StartDate', DateOnly: true };
    const items = CalendarPlacementEngine.BuildItems(records, startField, resolved.End);

    // H3: Key against unfiltered this.records so filtered views never mutate the wrong record!
    const recordKeyMap = new WeakMap<DisplayRecord, string>();
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i]!;
      recordKeyMap.set(rec, ResolveRecordKey(rec, this.keyField, i));
    }

    const root = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-shell',
      'data-mj-calendar': 'true',
      'data-mode': this.mode,
      'aria-label': this.ariaLabel,
    });

    root.appendChild(this.renderToolbar(doc));

    const firstSelectedKey = this.selectedKeys.size > 0 ? Array.from(this.selectedKeys)[0] ?? null : null;
    const gridParams: CalendarDataGridRenderParams = {
      Doc: doc,
      Mode: this.mode,
      AnchorDate: this.anchorDate,
      Today: StartOfDay(new Date()),
      Now: new Date(),
      AriaLabel: this.ariaLabel,
      EmptyMessage: 'No scheduled items in this period.',
      Items: items as unknown as readonly CanonicalCalendarItem[],
      TitleField: this.config.titleField ?? 'Name',
      ColorByField: this.config.colorByField ?? '',
      RowKeyField: this.keyField,
      ResolveItemKey: (item, idx) =>
        recordKeyMap.get(item.Record as DisplayRecord) ?? ResolveRecordKey(item.Record as DisplayRecord, this.keyField, idx),
      DeniedFields: this.deniedFields,
      MaxVisibleLanes: this.config.maxEventsPerDayCell ?? DEFAULT_MAX_EVENTS_PER_CELL,
      ShowColorLegend: true,
      ShowCurrentTimeLine: false,
      AllowDragReschedule: this.config.allowDragReschedule !== false,
      EnableQuickCreate: this.config.enableQuickCreate !== false,
      ReadOnly: false,
      KeyboardNavigation: this.keyboardNavigation,
      SelectedEventKey: firstSelectedKey,
      OverflowPopoverDayIso: this.overflowPopoverDayIso,
      GetDragging: () => this.draggingEvent,
      Listeners: this.gridListeners,
      OnSetDragging: (st) => {
        this.draggingEvent = st;
      },
      OnSelectEvent: (key) => {
        this.SelectItems([key]);
      },
      OnActivateEvent: (key, item) => {
        this.activateItem(key, item.Record as DisplayRecord);
      },
      OnMoveEvent: (key, delta) => {
        this.MoveEvent(key, delta);
      },
      OnOpenEventEditDialog: (key, opener) => {
        this.OpenEventEditDialog(key, opener);
      },
      OnQuickCreate: (day) => {
        this.QuickCreate(day);
      },
      OnToggleOverflowPopover: (dayIso) => {
        const closingDay = dayIso === null ? this.overflowPopoverDayIso : null;
        this.overflowPopoverDayIso = dayIso;
        this.Refresh();
        if (closingDay) {
          const trigger = this.contentElement?.querySelector<HTMLElement>(`[data-overflow-date="${closingDay}"]`);
          FocusElementWithClearance(trigger);
        }
      },
      OnNavigateStep: (dir) => {
        if (dir < 0) this.Previous();
        else this.Next();
      },
    };

    const legend = RenderDataCalendarColorLegend(gridParams);
    if (legend) root.appendChild(legend);

    const body = RenderDataCalendarBody(gridParams);
    root.appendChild(body);
    content.appendChild(root);

    // Register rendered pills with BaseDisplayController so FocusItemOrContainer works seamlessly
    const renderedPills = root.querySelectorAll<HTMLElement>('[data-event-key]');
    for (let i = 0; i < renderedPills.length; i++) {
      const pill = renderedPills[i]!;
      const evKey = pill.dataset['eventKey'];
      if (evKey) {
        this.RegisterItemElement(evKey, pill);
      }
    }
  }

  private renderToolbar(doc: Document): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-toolbar',
      role: 'toolbar',
      'aria-label': `${this.ariaLabel} controls`,
      'data-mj-cal-toolbar': 'true',
    });

    const navGroup = CreateHtmlElement(doc, 'div', { class: 'mj-cal-nav-group' });
    const prevBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-cal-nav-btn', 'aria-label': 'Previous period', title: 'Previous', 'data-mj-cal-prev': 'true' },
      '‹',
    );
    const todayBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-cal-nav-btn mj-cal-today-btn', 'data-mj-cal-today': 'true' },
      'Today',
    );
    const nextBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-cal-nav-btn', 'aria-label': 'Next period', title: 'Next', 'data-mj-cal-next': 'true' },
      '›',
    );
    this.Listen(prevBtn, 'click', () => this.Previous());
    this.Listen(todayBtn, 'click', () => this.Today());
    this.Listen(nextBtn, 'click', () => this.Next());
    navGroup.appendChild(prevBtn);
    navGroup.appendChild(todayBtn);
    navGroup.appendChild(nextBtn);

    const title = CreateHtmlElement(
      doc,
      'h2',
      { class: 'mj-cal-title', 'data-mj-cal-title': 'true' },
      this.formatRangeHeading(),
    );

    const modeGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-mode-switcher',
      role: 'group',
      'aria-label': 'Calendar view mode',
      'data-mj-cal-mode-switcher': 'true',
    });
    const modes: ReadonlyArray<{ Key: CalendarMode; Label: string }> = [
      { Key: 'month', Label: 'Month' },
      { Key: 'week', Label: 'Week' },
      { Key: 'day', Label: 'Day' },
      { Key: 'agenda', Label: 'Agenda' },
    ];
    for (const m of modes) {
      const btn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-cal-mode-btn${this.mode === m.Key ? ' active' : ''}`,
          'aria-pressed': String(this.mode === m.Key),
          'data-cal-mode': m.Key,
        },
        m.Label,
      );
      this.Listen(btn, 'click', () => this.SetMode(m.Key));
      modeGroup.appendChild(btn);
    }

    toolbar.appendChild(navGroup);
    toolbar.appendChild(title);
    toolbar.appendChild(modeGroup);
    return toolbar;
  }

  private activateItem(key: string, rec: DisplayRecord): void {
    const before = new BeforeItemActivateEventArgs(this, key, rec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, key, rec));
  }

  private formatRangeHeading(): string {
    if (this.mode === 'month') {
      return MONTH_YEAR_FMT.format(this.anchorDate);
    }
    if (this.mode === 'day') {
      return FULL_DAY_FMT.format(this.anchorDate);
    }
    if (this.mode === 'week') {
      const days = CalendarPlacementEngine.GetVisibleDays('week', this.anchorDate);
      const first = days[0] ?? this.anchorDate;
      const last = days[days.length - 1] ?? this.anchorDate;
      return `${SHORT_MONTH_DAY_FMT.format(first)} – ${SHORT_MONTH_DAY_FMT.format(last)}, ${last.getFullYear()}`;
    }
    return `Agenda · ${MONTH_YEAR_FMT.format(this.anchorDate)}`;
  }

  private shiftAnchor(direction: 1 | -1): Date {
    if (this.mode === 'day') return AddDays(this.anchorDate, direction);
    if (this.mode === 'week') return AddDays(this.anchorDate, direction * WEEK_DAYS_COUNT);
    return new Date(this.anchorDate.getFullYear(), this.anchorDate.getMonth() + direction, 1);
  }
}
