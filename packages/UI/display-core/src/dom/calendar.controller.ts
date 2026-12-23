/**
 * Pure L1 Vanilla DOM Calendar Controller (`MJCalendarController`).
 *
 * Lifted from production `CalendarViewRendererComponent`:
 * - Full production toolbar: Prev / Today / Next navigation, formatted active range
 *   heading (e.g. `December 2026`), and segmented view switcher (`Month` | `Week` | `Day` | `Agenda`).
 * - Month grid with 7-day headers, today highlight badge/ring, out-of-month muted days,
 *   semantic token color-coded event pills, multi-day spanning indicators, and an
 *   interactive `"+N more"` overflow chip opening a crisp inline popover listing all day events.
 * - Week & Day time-slot grids (all-day strip + hourly slots) and grouped Agenda list view.
 * - DST-safe drag-to-reschedule (`MoveEvent`), quick-create (`QuickCreate`), double-click
 *   activation (`BeforeItemActivate`), and WCAG 2.1 AA keyboard navigation (`Alt+Arrow` ±1d/±7d).
 */

import {
  CALENDAR_WEEK_DAYS,
  CalendarPlacementEngine,
  type CalendarItem,
} from '../engines/calendar-placement.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { CalendarMode, CalendarViewConfigSpec } from '../types/display-config.js';
import { AddDays, CalendarDayDelta, DayKey, FormatIsoDateLocal, StartOfDay } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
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
  AfterItemActivateEventArgs,
  BeforeCalendarCreateEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeEventMoveEventArgs,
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
  BeforeCalendarCreate: BeforeCalendarCreateEventArgs;
  AfterCalendarCreate: AfterCalendarCreateEventArgs;
  BeforeCalendarModeChange: BeforeCalendarModeChangeEventArgs;
  AfterCalendarModeChange: AfterCalendarModeChangeEventArgs;
}

/** Construction options for {@link MJCalendarController}. */
export interface MJCalendarControllerOptions extends BaseDisplayControllerOptions<CalendarViewConfigSpec> {
  AnchorDate?: Date;
}

/** Semantic token palette for categorical Color-By event pills and legend chips. */
const CALENDAR_COLOR_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-info)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-brand-primary-hover)',
];

const DEFAULT_MAX_EVENTS_PER_CELL = 3; // UX density: keeps month cells legible before "+N more" popover
const MAX_COLOR_LEGEND_ITEMS = 8; // Keeps color legend bar compact above the calendar grid
const TIME_GRID_START_HOUR = 8; // Standard workday morning start hour (8 AM)
const TIME_GRID_END_HOUR = 18; // Standard workday evening end hour (6 PM)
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
const WEEKDAY_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function isSameCalendarDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function formatHourLabel(hour24: number): string {
  if (hour24 === 0) return '12 AM';
  if (hour24 < 12) return `${hour24} AM`;
  if (hour24 === 12) return '12 PM';
  return `${hour24 - 12} PM`;
}

/** Pure L1 vanilla DOM Calendar controller. */
export class MJCalendarController extends BaseDisplayController<
  CalendarViewConfigSpec,
  CalendarControllerState,
  CalendarEventMap
> {
  public readonly Modality = 'Calendar';
  private mode: CalendarMode;
  private anchorDate: Date;
  private draggingEvent: { Key: string; FirstDay: Date } | null = null;
  private overflowPopoverDayIso: string | null = null;

  constructor(options: MJCalendarControllerOptions = {}) {
    super(DEFAULT_CALENDAR_CONFIG, options);
    this.mode = this.config.mode ?? 'month';
    this.anchorDate = StartOfDay(options.AnchorDate ?? new Date());
    this.MountIfProvided(options.Container);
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
    const rawItems = CalendarPlacementEngine.BuildItems([rec], startField, fields.End);
    const item = rawItems[0];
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
    const resolved = CalendarPlacementEngine.ResolveFields(this.schema, this.config.startFieldName, this.config.endFieldName);
    const startField = resolved.Start ?? { Name: this.config.startFieldName ?? 'StartDate', DateOnly: true };
    const items = CalendarPlacementEngine.BuildItems(records, startField, resolved.End);

    const root = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-shell',
      'data-mj-calendar': 'true',
      'data-mode': this.mode,
      'aria-label': this.ariaLabel,
    });

    root.appendChild(this.renderToolbar(doc));

    const legend = this.renderColorLegend(doc, items);
    if (legend) root.appendChild(legend);

    const body = CreateHtmlElement(doc, 'div', { class: 'mj-cal-body' });
    if (this.mode === 'agenda') {
      this.renderAgenda(doc, body, items);
    } else if (this.mode === 'month') {
      this.renderMonthGrid(doc, body, items);
    } else {
      this.renderTimeSlotGrid(doc, body, items);
    }

    if (this.overflowPopoverDayIso) {
      const popover = this.renderOverflowPopover(doc, items, this.overflowPopoverDayIso);
      if (popover) body.appendChild(popover);
    }

    root.appendChild(body);
    content.appendChild(root);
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

  private renderColorLegend(doc: Document, items: readonly CalendarItem[]): HTMLElement | null {
    const colorField = this.config.colorByField?.trim();
    if (!colorField || this.IsFieldDenied(colorField) || items.length === 0) return null;
    const counts = new Map<string, number>();
    for (const item of items) {
      const raw = this.GetAllowedFieldValue(item.Record, colorField);
      const label = raw !== null && raw !== undefined && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const sorted = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_COLOR_LEGEND_ITEMS);
    if (sorted.length === 0) return null;

    const strip = CreateHtmlElement(doc, 'div', { class: 'mj-cal-legend', 'data-mj-cal-legend': 'true' });
    for (const [val, count] of sorted) {
      const chip = CreateHtmlElement(doc, 'span', { class: 'mj-cal-legend-chip' });
      const dot = CreateHtmlElement(doc, 'span', { class: 'mj-cal-legend-dot', 'aria-hidden': 'true' });
      dot.style.background = this.colorTokenForValue(val);
      chip.appendChild(dot);
      chip.appendChild(CreateHtmlElement(doc, 'span', undefined, val));
      chip.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-legend-count' }, `(${count})`));
      strip.appendChild(chip);
    }
    return strip;
  }

  private renderMonthGrid(doc: Document, body: HTMLElement, items: readonly CalendarItem[]): void {
    const today = StartOfDay(new Date());
    const weeks = CalendarPlacementEngine.GetMonthWeeks(this.anchorDate);
    const maxPerCell = this.config.maxEventsPerDayCell ?? DEFAULT_MAX_EVENTS_PER_CELL;

    const tableWrap = CreateHtmlElement(doc, 'div', { class: 'mj-cal-grid-wrap' });
    const table = CreateHtmlElement(doc, 'table', {
      class: 'mj-cal-table mj-cal-month-table',
      role: 'grid',
      'aria-label': `${this.ariaLabel} (month)`,
    });

    const thead = doc.createElement('thead');
    const hRow = CreateHtmlElement(doc, 'tr', { role: 'row' });
    for (const dayName of CALENDAR_WEEK_DAYS) {
      hRow.appendChild(CreateHtmlElement(doc, 'th', { class: 'mj-cal-weekday-th', role: 'columnheader', scope: 'col' }, dayName));
    }
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    const eventEls: HTMLElement[] = [];
    const dayCellEls: HTMLElement[] = [];

    for (const week of weeks) {
      const tr = CreateHtmlElement(doc, 'tr', { class: 'mj-cal-week-tr', role: 'row' });
      const packed = CalendarPlacementEngine.PackWeekSpanLanes(items, week, maxPerCell);

      week.forEach((day, dIdx) => {
        const dayIso = FormatIsoDateLocal(day);
        const isToday = isSameCalendarDay(day, today);
        const isOtherMonth = day.getMonth() !== this.anchorDate.getMonth();

        const td = CreateHtmlElement(doc, 'td', {
          class: `mj-cal-day-cell${isToday ? ' mj-cal-day-today' : ''}${isOtherMonth ? ' mj-cal-day-other-month' : ''}`,
          role: 'gridcell',
          'aria-label': this.config.enableQuickCreate
            ? `${dayIso}. Press Enter or double-click to create an event.`
            : dayIso,
          'data-date': dayIso,
          'data-mj-roving-group': 'calendar-days',
        });

        const dayHeader = CreateHtmlElement(doc, 'div', { class: 'mj-cal-day-header' });
        dayHeader.appendChild(
          CreateHtmlElement(doc, 'span', { class: 'mj-cal-day-num', 'data-mj-day-num': 'true' }, String(day.getDate())),
        );
        if (this.config.enableQuickCreate) {
          const addBtn = CreateHtmlElement(
            doc,
            'button',
            {
              type: 'button',
              class: 'mj-cal-quick-add-btn',
              title: `Create event on ${dayIso}`,
              'aria-label': `Create event on ${dayIso}`,
              'data-mj-cal-quick-add': dayIso,
            },
            '+',
          );
          this.Listen(addBtn, 'click', (e) => {
            e.stopPropagation();
            this.QuickCreate(day);
          });
          dayHeader.appendChild(addBtn);
        }
        td.appendChild(dayHeader);

        const eventsContainer = CreateHtmlElement(doc, 'div', { class: 'mj-cal-day-events' });
        for (const seg of packed.VisibleSegments.filter((s) => s.StartCol === dIdx)) {
          const pill = this.createEventPill(doc, seg.Item, eventEls, {
            SpanCols: seg.SpanCols,
            ContinuesBefore: seg.ContinuesBefore,
            ContinuesAfter: seg.ContinuesAfter,
            ShowTime: !seg.ContinuesBefore && !seg.Item.AllDay,
          });
          eventEls.push(pill);
          eventsContainer.appendChild(pill);
        }
        td.appendChild(eventsContainer);

        const overflow = packed.OverflowByDay.get(DayKey(day));
        if (overflow && overflow.length > 0) {
          const moreBtn = CreateHtmlElement(
            doc,
            'button',
            {
              type: 'button',
              class: 'mj-cal-more-btn',
              'data-mj-cal-overflow': 'true',
              'data-overflow-date': dayIso,
            },
            `+${overflow.length} more`,
          );
          this.Listen(moreBtn, 'click', (e) => {
            e.stopPropagation();
            this.overflowPopoverDayIso = this.overflowPopoverDayIso === dayIso ? null : dayIso;
            this.Refresh();
          });
          td.appendChild(moreBtn);
        }

        this.wireDayCellInteractions(td, day, dayCellEls);
        dayCellEls.push(td);
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    }

    SetRovingTabIndex(dayCellEls, 0);
    SetRovingTabIndex(eventEls, 0);
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    body.appendChild(tableWrap);
  }

  private renderTimeSlotGrid(doc: Document, body: HTMLElement, items: readonly CalendarItem[]): void {
    const today = StartOfDay(new Date());
    const visibleDays = CalendarPlacementEngine.GetVisibleDays(this.mode, this.anchorDate);
    const agendaGroups = CalendarPlacementEngine.GroupItemsForAgenda(items, visibleDays);
    const itemsByDay = new Map(agendaGroups.map((g) => [g.DayKey, g.Items]));

    const tableWrap = CreateHtmlElement(doc, 'div', { class: 'mj-cal-grid-wrap' });
    const table = CreateHtmlElement(doc, 'table', {
      class: `mj-cal-table mj-cal-time-table mj-cal-${this.mode}-table`,
      role: 'grid',
      'aria-label': `${this.ariaLabel} (${this.mode})`,
    });

    const thead = doc.createElement('thead');
    const hRow = CreateHtmlElement(doc, 'tr', { role: 'row' });
    hRow.appendChild(CreateHtmlElement(doc, 'th', { class: 'mj-cal-time-gutter-th', scope: 'col' }, 'Time'));
    for (const day of visibleDays) {
      const isToday = isSameCalendarDay(day, today);
      hRow.appendChild(
        CreateHtmlElement(
          doc,
          'th',
          {
            class: `mj-cal-weekday-th${isToday ? ' mj-cal-day-today' : ''}`,
            role: 'columnheader',
            scope: 'col',
          },
          WEEKDAY_DAY_FMT.format(day),
        ),
      );
    }
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    const tr = CreateHtmlElement(doc, 'tr', { class: 'mj-cal-time-row', role: 'row' });

    // Left time-slot ruler cell
    const rulerTd = CreateHtmlElement(doc, 'th', { class: 'mj-cal-time-ruler', scope: 'row' });
    rulerTd.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cal-allday-label' }, 'All day'));
    for (let h = TIME_GRID_START_HOUR; h <= TIME_GRID_END_HOUR; h++) {
      rulerTd.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cal-hour-label' }, formatHourLabel(h)));
    }
    tr.appendChild(rulerTd);

    const eventEls: HTMLElement[] = [];
    const dayCellEls: HTMLElement[] = [];

    for (const day of visibleDays) {
      const dayIso = FormatIsoDateLocal(day);
      const isToday = isSameCalendarDay(day, today);
      const dayItems = itemsByDay.get(DayKey(day)) ?? [];

      const td = CreateHtmlElement(doc, 'td', {
        class: `mj-cal-day-cell mj-cal-time-col${isToday ? ' mj-cal-day-today' : ''}`,
        role: 'gridcell',
        'aria-label': this.config.enableQuickCreate
          ? `${dayIso}. Press Enter or double-click to create an event.`
          : dayIso,
        'data-date': dayIso,
        'data-mj-roving-group': 'calendar-days',
      });

      // Partition items into all-day/out-of-hours strip vs hourly time slots
      const allDayItems: CalendarItem[] = [];
      const hourlyMap = new Map<number, CalendarItem[]>();
      for (const item of dayItems) {
        const hour = item.Start.getHours();
        if (item.AllDay || hour < TIME_GRID_START_HOUR || hour > TIME_GRID_END_HOUR) {
          allDayItems.push(item);
        } else {
          const list = hourlyMap.get(hour) ?? [];
          list.push(item);
          hourlyMap.set(hour, list);
        }
      }

      const allDayBand = CreateHtmlElement(doc, 'div', { class: 'mj-cal-allday-band' });
      for (const item of allDayItems) {
        const pill = this.createEventPill(doc, item, eventEls, { SpanCols: 1, ShowTime: !item.AllDay });
        eventEls.push(pill);
        allDayBand.appendChild(pill);
      }
      td.appendChild(allDayBand);

      const slotsWrap = CreateHtmlElement(doc, 'div', { class: 'mj-cal-hour-slots' });
      for (let h = TIME_GRID_START_HOUR; h <= TIME_GRID_END_HOUR; h++) {
        const slot = CreateHtmlElement(doc, 'div', { class: 'mj-cal-hour-slot', 'data-hour': String(h) });
        const slotItems = hourlyMap.get(h) ?? [];
        for (const item of slotItems) {
          const pill = this.createEventPill(doc, item, eventEls, { SpanCols: 1, ShowTime: true });
          eventEls.push(pill);
          slot.appendChild(pill);
        }
        slotsWrap.appendChild(slot);
      }
      td.appendChild(slotsWrap);

      this.wireDayCellInteractions(td, day, dayCellEls);
      dayCellEls.push(td);
      tr.appendChild(td);
    }

    tbody.appendChild(tr);
    SetRovingTabIndex(dayCellEls, 0);
    SetRovingTabIndex(eventEls, 0);
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    body.appendChild(tableWrap);
  }

  private renderAgenda(doc: Document, body: HTMLElement, items: readonly CalendarItem[]): void {
    const today = StartOfDay(new Date());
    const visibleDays = CalendarPlacementEngine.GetVisibleDays('agenda', this.anchorDate);
    const groups = CalendarPlacementEngine.GroupItemsForAgenda(items, visibleDays);
    const list = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-agenda',
      role: 'list',
      'aria-label': `${this.ariaLabel} agenda`,
    });

    if (groups.length === 0) {
      list.appendChild(
        CreateHtmlElement(doc, 'div', { class: 'mj-cal-agenda-empty' }, 'No scheduled events in this 30-day window.'),
      );
      body.appendChild(list);
      return;
    }

    const eventEls: HTMLElement[] = [];
    for (const group of groups) {
      const dayIso = FormatIsoDateLocal(group.Day);
      const isToday = isSameCalendarDay(group.Day, today);
      const section = CreateHtmlElement(doc, 'section', {
        class: `mj-cal-agenda-group${isToday ? ' mj-cal-day-today' : ''}`,
        'data-date': dayIso,
      });

      const header = CreateHtmlElement(doc, 'header', { class: 'mj-cal-agenda-header' });
      header.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-agenda-day-badge' }, String(group.Day.getDate())));
      header.appendChild(CreateHtmlElement(doc, 'h3', { class: 'mj-cal-agenda-heading' }, FULL_DAY_FMT.format(group.Day)));
      header.appendChild(
        CreateHtmlElement(
          doc,
          'span',
          { class: 'mj-cal-agenda-count' },
          `${group.Items.length} ${group.Items.length === 1 ? 'event' : 'events'}`,
        ),
      );
      section.appendChild(header);

      const groupList = CreateHtmlElement(doc, 'div', { class: 'mj-cal-agenda-items' });
      for (const item of group.Items) {
        const key = ResolveRecordKey(item.Record, this.keyField, eventEls.length);
        const titleField = this.config.titleField ?? 'Name';
        const title = this.GetAllowedFieldText(item.Record, titleField, key);
        const color = this.colorForItem(item);
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          role: 'listitem',
          class: `mj-cal-event mj-cal-agenda-item${this.IsKeySelected(key) ? ' is-selected' : ''}`,
          'data-event-key': key,
          'aria-selected': String(this.IsKeySelected(key)),
        });
        btn.style.setProperty('--mj-cal-item-color', color);

        const dot = CreateHtmlElement(doc, 'span', { class: 'mj-cal-agenda-dot', 'aria-hidden': 'true' });
        dot.style.background = color;
        btn.appendChild(dot);
        btn.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-cal-event-time' },
            item.AllDay ? 'All day' : TIME_FMT.format(item.Start),
          ),
        );
        btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-event-label' }, title));

        this.RegisterItemElement(key, btn);
        this.Listen(btn, 'click', () => this.SelectItems([key]));
        this.Listen(btn, 'dblclick', () => this.activateItem(key, item.Record));
        this.Listen(btn, 'keydown', (ev) => this.handleEventKeydown(ev as KeyboardEvent, key, eventEls, btn));
        eventEls.push(btn);
        groupList.appendChild(btn);
      }

      section.appendChild(groupList);
      list.appendChild(section);
    }

    SetRovingTabIndex(eventEls, 0);
    body.appendChild(list);
  }

  private renderOverflowPopover(
    doc: Document,
    items: readonly CalendarItem[],
    dayIso: string,
  ): HTMLElement | null {
    const parsed = new Date(`${dayIso}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return null;
    const targetDay = StartOfDay(parsed);
    const dayGroups = CalendarPlacementEngine.GroupItemsForAgenda(items, [targetDay]);
    const dayItems = dayGroups[0]?.Items ?? [];
    if (dayItems.length === 0) return null;

    const popover = CreateHtmlElement(doc, 'div', {
      class: 'mj-cal-overflow-popover',
      role: 'dialog',
      'aria-label': `Events on ${FULL_DAY_FMT.format(targetDay)}`,
      'data-mj-cal-overflow-popover': dayIso,
    });

    const header = CreateHtmlElement(doc, 'div', { class: 'mj-cal-overflow-header' });
    header.appendChild(
      CreateHtmlElement(doc, 'strong', undefined, `${FULL_DAY_FMT.format(targetDay)} (${dayItems.length})`),
    );
    const closeBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-cal-overflow-close', 'aria-label': 'Close overflow list' },
      '×',
    );
    this.Listen(closeBtn, 'click', () => {
      this.overflowPopoverDayIso = null;
      this.Refresh();
    });
    header.appendChild(closeBtn);
    popover.appendChild(header);

    const list = CreateHtmlElement(doc, 'div', { class: 'mj-cal-overflow-list' });
    const dummyEls: HTMLElement[] = [];
    for (const item of dayItems) {
      const pill = this.createEventPill(doc, item, dummyEls, { SpanCols: 1, ShowTime: !item.AllDay });
      dummyEls.push(pill);
      list.appendChild(pill);
    }
    popover.appendChild(list);

    this.Listen(popover, 'keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Escape') {
        this.overflowPopoverDayIso = null;
        this.Refresh();
      }
    });

    return popover;
  }

  private createEventPill(
    doc: Document,
    item: CalendarItem,
    eventEls: HTMLElement[],
    opts: { SpanCols: number; ContinuesBefore?: boolean; ContinuesAfter?: boolean; ShowTime?: boolean },
  ): HTMLButtonElement {
    const evKey = ResolveRecordKey(item.Record, this.keyField, eventEls.length);
    const titleField = this.config.titleField ?? 'Name';
    const title = this.GetAllowedFieldText(item.Record, titleField, evKey);
    const color = this.colorForItem(item);
    const isMultiDay = opts.SpanCols > 1 || Boolean(opts.ContinuesBefore) || Boolean(opts.ContinuesAfter);

    const classes = [
      'mj-cal-event',
      isMultiDay ? 'mj-cal-event-span' : '',
      opts.ContinuesBefore ? 'mj-cal-event-cont-before' : '',
      opts.ContinuesAfter ? 'mj-cal-event-cont-after' : '',
      this.IsKeySelected(evKey) ? 'is-selected' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const pill = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: classes,
      'data-event-key': evKey,
      'data-span-cols': String(opts.SpanCols),
      'aria-selected': String(this.IsKeySelected(evKey)),
      'aria-label': `${title} on ${FormatIsoDateLocal(item.Start)}. Use Alt+Arrow keys to reschedule.`,
      title,
      ...(this.config.allowDragReschedule ? { draggable: 'true' } : {}),
    });
    pill.style.setProperty('--mj-cal-item-color', color);

    if (opts.ShowTime && !item.AllDay) {
      pill.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-event-time' }, TIME_FMT.format(item.Start)));
    }
    pill.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-event-label' }, title));
    if (opts.SpanCols > 1) {
      pill.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cal-span-badge', 'aria-hidden': 'true' }, `${opts.SpanCols}d`));
    }

    this.RegisterItemElement(evKey, pill);
    if (this.config.allowDragReschedule) {
      this.Listen(pill, 'dragstart', (ev) => {
        this.draggingEvent = { Key: evKey, FirstDay: item.FirstDay };
        const de = ev as DragEvent;
        de.dataTransfer?.setData('text/plain', evKey);
      });
      this.Listen(pill, 'dragend', () => {
        this.draggingEvent = null;
      });
    }
    this.Listen(pill, 'click', (e) => {
      e.stopPropagation();
      this.SelectItems([evKey]);
    });
    this.Listen(pill, 'dblclick', (e) => {
      e.stopPropagation();
      this.activateItem(evKey, item.Record);
    });
    this.Listen(pill, 'keydown', (ev) => this.handleEventKeydown(ev as KeyboardEvent, evKey, eventEls, pill));
    return pill;
  }

  private wireDayCellInteractions(td: HTMLTableCellElement, day: Date, dayCellEls: HTMLElement[]): void {
    if (this.config.allowDragReschedule) {
      this.Listen(td, 'dragover', (ev) => {
        ev.preventDefault();
        td.classList.add('mj-cal-drop-target');
      });
      this.Listen(td, 'dragleave', () => {
        td.classList.remove('mj-cal-drop-target');
      });
      this.Listen(td, 'drop', (ev) => {
        ev.preventDefault();
        td.classList.remove('mj-cal-drop-target');
        const drag = this.draggingEvent;
        this.draggingEvent = null;
        if (!drag) return;
        const deltaDays = CalendarDayDelta(drag.FirstDay, StartOfDay(day));
        if (deltaDays !== 0) {
          this.MoveEvent(drag.Key, deltaDays);
        }
      });
    }

    this.Listen(td, 'dblclick', () => this.QuickCreate(day));
    this.Listen(td, 'keydown', (ev) => {
      if (!this.keyboardNavigation) return;
      const ke = ev as KeyboardEvent;
      if (ke.target !== ke.currentTarget) return;
      const pos = dayCellEls.indexOf(td);
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        this.QuickCreate(day);
      } else if (ke.key === 'ArrowRight') {
        ke.preventDefault();
        MoveRovingFocus(dayCellEls, pos, 1);
      } else if (ke.key === 'ArrowLeft') {
        ke.preventDefault();
        MoveRovingFocus(dayCellEls, pos, -1);
      } else if (ke.key === 'ArrowDown' && this.mode !== 'day') {
        ke.preventDefault();
        MoveRovingFocus(dayCellEls, pos, WEEK_DAYS_COUNT);
      } else if (ke.key === 'ArrowUp' && this.mode !== 'day') {
        ke.preventDefault();
        MoveRovingFocus(dayCellEls, pos, -WEEK_DAYS_COUNT);
      }
    });
  }

  private activateItem(key: string, rec: DisplayRecord): void {
    const before = new BeforeItemActivateEventArgs(this, key, rec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, key, rec));
  }

  private handleEventKeydown(ev: KeyboardEvent, evKey: string, eventEls: HTMLElement[], pill: HTMLElement): void {
    if (!this.keyboardNavigation) return;
    if (ev.currentTarget && ev.target && ev.target !== ev.currentTarget) return;
    if (ev.altKey) {
      if (ev.key === 'ArrowRight') { ev.preventDefault(); this.MoveEvent(evKey, 1); return; }
      if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.MoveEvent(evKey, -1); return; }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); this.MoveEvent(evKey, WEEK_DAYS_COUNT); return; }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); this.MoveEvent(evKey, -WEEK_DAYS_COUNT); return; }
    }
    const pos = eventEls.indexOf(pill);
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); MoveRovingFocus(eventEls, pos, 1); }
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); MoveRovingFocus(eventEls, pos, -1); }
    else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.SelectItems([evKey]); }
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

  private colorForItem(item: CalendarItem): string {
    const colorField = this.config.colorByField?.trim();
    if (!colorField || this.IsFieldDenied(colorField)) {
      return CALENDAR_COLOR_PALETTE[0]!;
    }
    const raw = this.GetAllowedFieldValue(item.Record, colorField);
    const label = raw !== null && raw !== undefined && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
    return this.colorTokenForValue(label);
  }

  private colorTokenForValue(val: string): string {
    let hash = 0;
    for (let i = 0; i < val.length; i++) {
      hash = val.charCodeAt(i) + ((hash << 5) - hash);
    }
    return CALENDAR_COLOR_PALETTE[Math.abs(hash) % CALENDAR_COLOR_PALETTE.length] ?? CALENDAR_COLOR_PALETTE[0]!;
  }

  private shiftAnchor(direction: 1 | -1): Date {
    if (this.mode === 'day') return AddDays(this.anchorDate, direction);
    if (this.mode === 'week') return AddDays(this.anchorDate, direction * WEEK_DAYS_COUNT);
    return new Date(this.anchorDate.getFullYear(), this.anchorDate.getMonth() + direction, 1);
  }
}
