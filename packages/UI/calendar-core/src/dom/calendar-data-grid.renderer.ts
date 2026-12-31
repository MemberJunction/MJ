/**
 * Focused L1 DOM renderer for Data-Viewing entity/record calendars (`Month`, `Week`, `Day`, `Agenda`).
 * Supports multi-day continuous span bars, Color-By legend chips, "+N more" overflow popover,
 * DST-safe drag-to-reschedule, WCAG 2.1 AA roving keyboard navigation, and custom template slots.
 * Zero Inbox clutter (no sources sidebar, no RSVP/conflict tags unless explicitly opted in).
 */

import type {
  CalendarItem,
  CalendarMode,
  CalendarRecordLike,
} from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import {
  CalendarDayDelta,
  DayKey,
  FormatIsoDateLocal,
  StartOfDay,
} from '../engines/calendar-date.utils.js';
import {
  ComputeCurrentTimePercent,
  FormatCalendarDateKey,
  ResolveCalendarEventCardDensity,
  type CalendarEventCardDensity,
} from '../engines/calendar-layout.engine.js';
import { CALENDAR_WEEK_DAYS, CalendarPlacementEngine } from '../engines/calendar-placement.engine.js';
import {
  CalendarDomListenerBag,
  CreateHtmlEl,
  FormatClockHour,
  MoveRovingFocus,
  ResolveCalendarRecordKey,
  SetRovingTabIndex,
} from './dom-helpers.js';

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
const DATA_GRID_START_HOUR = 8; // Standard workday morning start hour (8 AM)
const DATA_GRID_END_HOUR = 18; // Standard workday evening end hour (6 PM)
const WEEK_DAYS_COUNT = 7; // Calendar invariant: 7 days per week

const FULL_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const WEEKDAY_DAY_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** Custom DOM slot hooks for Data-Viewing templates (Angular TemplateRef / React Portal). */
export interface CalendarDataGridSlots {
  RenderEvent?: (container: HTMLElement, item: CalendarItem, eventKey: string, title: string, colorToken: string) => void;
  RenderAgendaItem?: (container: HTMLElement, item: CalendarItem, eventKey: string, title: string, colorToken: string) => void;
  RenderEmpty?: (container: HTMLElement) => void;
}

/** Parameters for rendering Data-Viewing calendar grids. */
export interface CalendarDataGridRenderParams {
  Doc: Document;
  Mode: CalendarMode;
  AnchorDate: Date;
  Today: Date;
  Now: Date;
  AriaLabel: string;
  EmptyMessage: string;
  Items: readonly CalendarItem[];
  TitleField: string;
  ColorByField: string;
  RowKeyField: string;
  ResolveItemKey: (item: CalendarItem, fallbackIndex: number) => string;
  DeniedFields: ReadonlySet<string>;
  MaxVisibleLanes: number;
  ShowColorLegend: boolean;
  ShowCurrentTimeLine: boolean;
  AllowDragReschedule: boolean;
  AllowResize?: boolean;
  EnableQuickCreate: boolean;
  ReadOnly: boolean;
  KeyboardNavigation: boolean;
  SelectedEventKey: string | null;
  OverflowPopoverDayIso: string | null;
  GetDragging: () => { Key: string; FirstDay: Date } | null;
  Slots?: CalendarDataGridSlots;
  Listeners: CalendarDomListenerBag;
  OnSetDragging: (state: { Key: string; FirstDay: Date } | null) => void;
  OnSelectEvent: (eventKey: string, item: CalendarItem) => void;
  OnActivateEvent: (eventKey: string, item: CalendarItem) => void;
  OnMoveEvent: (eventKey: string, deltaDays: number) => void;
  OnOpenEventEditDialog?: (eventKey: string, opener: HTMLElement) => void;
  OnQuickCreate: (day: Date) => void;
  OnToggleOverflowPopover: (dayIso: string | null) => void;
  OnNavigateStep: (direction: -1 | 1) => void;
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function isFieldDenied(denied: ReadonlySet<string>, fieldName: string): boolean {
  return denied.has(fieldName.trim().toLowerCase());
}

function getAllowedFieldText(
  record: CalendarRecordLike,
  fieldName: string,
  denied: ReadonlySet<string>,
  fallback: string,
): string {
  if (!fieldName || isFieldDenied(denied, fieldName)) return fallback;
  const raw = record[fieldName];
  if (raw === null || raw === undefined) return fallback;
  const str = String(raw).trim();
  return str.length > 0 ? str : fallback;
}

function colorTokenForValue(val: string): string {
  let hash = 0;
  for (let i = 0; i < val.length; i++) {
    hash = val.charCodeAt(i) + ((hash << 5) - hash);
  }
  return CALENDAR_COLOR_PALETTE[Math.abs(hash) % CALENDAR_COLOR_PALETTE.length] ?? CALENDAR_COLOR_PALETTE[0]!;
}

function colorForItem(item: CalendarItem, colorByField: string, denied: ReadonlySet<string>): string {
  const field = colorByField.trim();
  if (!field || isFieldDenied(denied, field)) return CALENDAR_COLOR_PALETTE[0]!;
  const raw = item.Record[field];
  const label = raw !== null && raw !== undefined && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
  return colorTokenForValue(label);
}

/** Render optional categorical Color-By legend strip above the data grid. */
export function RenderDataCalendarColorLegend(params: CalendarDataGridRenderParams): HTMLElement | null {
  const colorField = params.ColorByField.trim();
  if (!params.ShowColorLegend || !colorField || isFieldDenied(params.DeniedFields, colorField) || params.Items.length === 0) {
    return null;
  }
  const counts = new Map<string, number>();
  for (const item of params.Items) {
    const raw = item.Record[colorField];
    const label = raw !== null && raw !== undefined && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const sorted = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_COLOR_LEGEND_ITEMS);
  if (sorted.length === 0) return null;

  const strip = CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-legend', 'data-mj-cal-legend': 'true' });
  for (const [val, count] of sorted) {
    const chip = CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-legend-chip' });
    const dot = CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-legend-dot', 'aria-hidden': 'true' });
    dot.style.background = colorTokenForValue(val);
    chip.appendChild(dot);
    chip.appendChild(CreateHtmlEl(params.Doc, 'span', undefined, val));
    chip.appendChild(CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-legend-count' }, `(${count})`));
    strip.appendChild(chip);
  }
  return strip;
}

/** Render the active Data-Viewing calendar body (`month`, `week`, `day`, or `agenda`). */
export function RenderDataCalendarBody(params: CalendarDataGridRenderParams): HTMLElement {
  const body = CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-body' });

  if (params.Items.length === 0 && params.Mode === 'agenda') {
    if (params.Slots?.RenderEmpty) {
      const slotHost = CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-empty' });
      params.Slots.RenderEmpty(slotHost);
      body.appendChild(slotHost);
    } else {
      body.appendChild(CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-empty' }, params.EmptyMessage));
    }
    return body;
  }

  if (params.Mode === 'agenda') {
    renderDataAgenda(params, body);
  } else if (params.Mode === 'month') {
    renderDataMonthGrid(params, body);
  } else {
    renderDataTimeSlotGrid(params, body);
  }

  if (params.OverflowPopoverDayIso) {
    const popover = renderOverflowPopover(params, params.OverflowPopoverDayIso);
    if (popover) body.appendChild(popover);
  }

  return body;
}

function renderDataMonthGrid(params: CalendarDataGridRenderParams, body: HTMLElement): void {
  const { Doc, AnchorDate, Today, Items, Listeners } = params;
  const weeks = CalendarPlacementEngine.GetMonthWeeks(AnchorDate);
  const maxPerCell = params.MaxVisibleLanes > 0 ? params.MaxVisibleLanes : DEFAULT_MAX_EVENTS_PER_CELL;

  const tableWrap = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-grid-wrap mj-cal-data-grid-wrap' });
  const table = CreateHtmlEl(Doc, 'table', {
    class: 'mj-cal-table mj-cal-month-table',
    role: 'grid',
    'aria-label': `${params.AriaLabel} (month)`,
  });

  const thead = Doc.createElement('thead');
  const hRow = CreateHtmlEl(Doc, 'tr', { role: 'row' });
  for (const dayName of CALENDAR_WEEK_DAYS) {
    hRow.appendChild(CreateHtmlEl(Doc, 'th', { class: 'mj-cal-weekday-th', role: 'columnheader', scope: 'col' }, dayName));
  }
  thead.appendChild(hRow);
  table.appendChild(thead);

  const tbody = Doc.createElement('tbody');
  const eventEls: HTMLElement[] = [];
  const dayCellEls: HTMLElement[] = [];

  for (const week of weeks) {
    const tr = CreateHtmlEl(Doc, 'tr', { class: 'mj-cal-week-tr', role: 'row' });
    const packed = CalendarPlacementEngine.PackWeekSpanLanes(Items, week, maxPerCell);

    week.forEach((day, dIdx) => {
      const dayIso = FormatIsoDateLocal(day);
      const isToday = isSameCalendarDay(day, Today);
      const isOtherMonth = day.getMonth() !== AnchorDate.getMonth();
      const daySegments = packed.VisibleSegments.filter((s) => s.StartCol <= dIdx && s.StartCol + s.SpanCols > dIdx);
      const dayOverflowCount = packed.OverflowByDay.get(DayKey(day))?.length ?? 0;
      const totalDayEvents = daySegments.length + dayOverflowCount;
      const countText = `${totalDayEvents} ${totalDayEvents === 1 ? 'event' : 'events'}`;
      const fullDayLabel = `${FULL_DAY_FMT.format(day)}, ${countText}`;

      const td = CreateHtmlEl(Doc, 'td', {
        class: `mj-cal-day-cell${isToday ? ' mj-cal-day-today' : ''}${isOtherMonth ? ' mj-cal-day-other-month' : ''}`,
        role: 'gridcell',
        ...(isToday ? { 'aria-current': 'date' } : {}),
        'aria-label': params.EnableQuickCreate && !params.ReadOnly
          ? `${fullDayLabel}. Press Enter to create an event.`
          : fullDayLabel,
        'data-date': dayIso,
        'data-mj-roving-group': 'calendar-days',
      });

      const dayHeader = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-data-day-header' });
      dayHeader.appendChild(CreateHtmlEl(Doc, 'span', { class: 'mj-cal-day-num', 'data-mj-day-num': 'true' }, String(day.getDate())));
      if (params.EnableQuickCreate && !params.ReadOnly) {
        const addBtn = CreateHtmlEl(Doc, 'button', {
          type: 'button',
          class: 'mj-cal-quick-add-btn',
          title: `Create event on ${dayIso}`,
          'aria-label': `Create event on ${dayIso}`,
          'data-mj-cal-quick-add': dayIso,
        }, '+');
        Listeners.Add(addBtn, 'click', (e) => {
          e.stopPropagation();
          params.OnQuickCreate(day);
        });
        dayHeader.appendChild(addBtn);
      }
      td.appendChild(dayHeader);

      const eventsContainer = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-day-events' });
      for (const seg of packed.VisibleSegments.filter((s) => s.StartCol === dIdx)) {
        const pill = createDataEventPill(params, seg.Item, eventEls, {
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
        const moreBtn = CreateHtmlEl(Doc, 'button', {
          type: 'button',
          class: 'mj-cal-more-btn',
          'aria-haspopup': 'dialog',
          'aria-expanded': String(params.OverflowPopoverDayIso === dayIso),
          'aria-label': `Show ${overflow.length} more events on ${FULL_DAY_FMT.format(day)}`,
          'data-mj-cal-overflow': 'true',
          'data-overflow-date': dayIso,
        }, `+${overflow.length} more`);
        Listeners.Add(moreBtn, 'click', (e) => {
          e.stopPropagation();
          params.OnToggleOverflowPopover(params.OverflowPopoverDayIso === dayIso ? null : dayIso);
        });
        td.appendChild(moreBtn);
      }

      wireDayCellInteractions(params, td, day, dayCellEls);
      dayCellEls.push(td);
      tr.appendChild(td);
    });

    tbody.appendChild(tr);
  }

  if (params.KeyboardNavigation) {
    SetRovingTabIndex(dayCellEls, 0);
    if (params.KeyboardNavigation) {
    SetRovingTabIndex(eventEls, 0);
  }
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  body.appendChild(tableWrap);
}

function renderDataTimeSlotGrid(params: CalendarDataGridRenderParams, body: HTMLElement): void {
  const { Doc, Mode, AnchorDate, Today, Now, Items } = params;
  const visibleDays = CalendarPlacementEngine.GetVisibleDays(Mode, AnchorDate);
  const agendaGroups = CalendarPlacementEngine.GroupItemsForAgenda(Items, visibleDays);
  const itemsByDay = new Map<number, CalendarItem[]>();
  for (const grp of agendaGroups) itemsByDay.set(grp.DayKey, grp.Items);

  const tableWrap = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-grid-wrap mj-cal-time-wrap' });
  const table = CreateHtmlEl(Doc, 'table', {
    class: `mj-cal-table mj-cal-time-table mj-cal-${Mode}-table`,
    role: 'grid',
    'aria-label': `${params.AriaLabel} (${Mode})`,
  });

  const thead = Doc.createElement('thead');
  const hRow = CreateHtmlEl(Doc, 'tr', { role: 'row' });
  hRow.appendChild(CreateHtmlEl(Doc, 'th', { class: 'mj-cal-gutter-th', role: 'columnheader', scope: 'col' }, 'Time'));
  for (const day of visibleDays) {
    const isToday = isSameCalendarDay(day, Today);
    const th = CreateHtmlEl(Doc, 'th', {
      class: `mj-cal-weekday-th${isToday ? ' mj-cal-day-today' : ''}`,
      role: 'columnheader',
      scope: 'col',
      ...(isToday ? { 'aria-current': 'date' } : {}),
    }, WEEKDAY_DAY_FMT.format(day));
    hRow.appendChild(th);
  }
  thead.appendChild(hRow);
  table.appendChild(thead);

  const tbody = Doc.createElement('tbody');
  const eventEls: HTMLElement[] = [];
  const dayCellEls: HTMLElement[] = [];

  const row = CreateHtmlEl(Doc, 'tr', { role: 'row' });
  const ruler = CreateHtmlEl(Doc, 'th', { class: 'mj-cal-time-ruler', scope: 'row' });
  ruler.appendChild(CreateHtmlEl(Doc, 'div', { class: 'mj-cal-allday-label' }, 'All day'));
  for (let hour = DATA_GRID_START_HOUR; hour <= DATA_GRID_END_HOUR; hour++) {
    ruler.appendChild(CreateHtmlEl(Doc, 'div', { class: 'mj-cal-hour-label' }, FormatClockHour(hour, true)));
  }
  row.appendChild(ruler);

  for (const day of visibleDays) {
    const dayIso = FormatIsoDateLocal(day);
    const isToday = isSameCalendarDay(day, Today);
    const td = CreateHtmlEl(Doc, 'td', {
      class: `mj-cal-day-cell mj-cal-time-col${isToday ? ' mj-cal-day-today' : ''}`,
      role: 'gridcell',
      'data-date': dayIso,
      ...(isToday ? { 'aria-current': 'date' } : {}),
    });

    const allDayBand = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-allday-band' });
    const dayAllDay = (itemsByDay.get(DayKey(day)) ?? []).filter((it) => it.AllDay);
    for (const item of dayAllDay) {
      const pill = createDataEventPill(params, item, eventEls, { SpanCols: 1, ShowTime: false });
      eventEls.push(pill);
      allDayBand.appendChild(pill);
    }
    td.appendChild(allDayBand);

    const hourSlots = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-hour-slots' });
    for (let hour = DATA_GRID_START_HOUR; hour <= DATA_GRID_END_HOUR; hour++) {
      const slot = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-hour-slot', 'data-hour': String(hour) });
      if (params.ShowCurrentTimeLine && isToday && Now.getHours() === hour) {
        const pct = ComputeCurrentTimePercent(FormatCalendarDateKey(day), Now, hour, hour + 1);
        if (pct !== null) {
          const line = CreateHtmlEl(Doc, 'div', {
            class: 'mj-cal-now-line',
            'data-mj-cal-now-line': 'true',
            'data-testid': 'cal-current-time-line',
          });
          line.style.top = `${pct}%`;
          line.appendChild(CreateHtmlEl(Doc, 'span', { class: 'mj-cal-now-dot' }));
          slot.appendChild(line);
        }
      }
      const slotItems = (itemsByDay.get(DayKey(day)) ?? []).filter((it) => {
        if (it.AllDay) return false;
        const h = it.Start.getHours();
        return hour === DATA_GRID_START_HOUR
          ? h <= DATA_GRID_START_HOUR
          : hour === DATA_GRID_END_HOUR
            ? h >= DATA_GRID_END_HOUR
            : h === hour;
      });
      for (const item of slotItems) {
        const pill = createDataEventPill(params, item, eventEls, { SpanCols: 1, ShowTime: true, TimedGrid: true });
        eventEls.push(pill);
        slot.appendChild(pill);
      }
      hourSlots.appendChild(slot);
    }
    td.appendChild(hourSlots);
    wireDayCellInteractions(params, td, day, dayCellEls);
    dayCellEls.push(td);
    row.appendChild(td);
  }
  tbody.appendChild(row);

  if (params.KeyboardNavigation) {
    SetRovingTabIndex(dayCellEls, 0);
    SetRovingTabIndex(eventEls, 0);
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  body.appendChild(tableWrap);
}

function renderDataAgenda(params: CalendarDataGridRenderParams, body: HTMLElement): void {
  const { Doc, AnchorDate, Items, Listeners } = params;
  const visibleDays = CalendarPlacementEngine.GetVisibleDays('agenda', AnchorDate);
  const groups = CalendarPlacementEngine.GroupItemsForAgenda(Items, visibleDays);

  if (groups.length === 0) {
    body.appendChild(CreateHtmlEl(Doc, 'div', { class: 'mj-cal-empty' }, params.EmptyMessage));
    return;
  }

  const list = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-agenda mj-cal-agenda-list', role: 'list', 'aria-label': `${params.AriaLabel} agenda` });
  const eventEls: HTMLElement[] = [];

  for (const group of groups) {
    const section = CreateHtmlEl(Doc, 'section', { class: 'mj-cal-agenda-day-section' });
    const header = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-agenda-header' });
    header.appendChild(CreateHtmlEl(Doc, 'span', { class: 'mj-cal-agenda-day-badge' }, String(group.Day.getDate())));
    header.appendChild(CreateHtmlEl(Doc, 'h3', { class: 'mj-cal-agenda-heading' }, FULL_DAY_FMT.format(group.Day)));
    header.appendChild(
      CreateHtmlEl(Doc, 'span', { class: 'mj-cal-agenda-count' }, `${group.Items.length} ${group.Items.length === 1 ? 'event' : 'events'}`),
    );
    section.appendChild(header);

    const groupList = CreateHtmlEl(Doc, 'div', { class: 'mj-cal-agenda-items' });
    for (const item of group.Items) {
      const key = params.ResolveItemKey(item, eventEls.length);
      const title = getAllowedFieldText(item.Record, params.TitleField, params.DeniedFields, key);
      const color = colorForItem(item, params.ColorByField, params.DeniedFields);
      const selected = CalendarIdsEqual(params.SelectedEventKey, key);
      const btn = CreateHtmlEl(Doc, 'button', {
        type: 'button',
        class: `mj-cal-event mj-cal-agenda-item${selected ? ' is-selected' : ''}`,
        'data-event-key': key,
        'aria-pressed': String(selected),
      });
      btn.style.setProperty('--mj-cal-item-color', color);

      if (params.Slots?.RenderAgendaItem) {
        params.Slots.RenderAgendaItem(btn, item, key, title, color);
      } else {
        const dot = CreateHtmlEl(Doc, 'span', { class: 'mj-cal-agenda-dot', 'aria-hidden': 'true' });
        dot.style.background = color;
        btn.appendChild(dot);
        btn.appendChild(CreateHtmlEl(Doc, 'span', { class: 'mj-cal-event-time' }, item.AllDay ? 'All day' : TIME_FMT.format(item.Start)));
        btn.appendChild(CreateHtmlEl(Doc, 'span', { class: 'mj-cal-event-label' }, title));
      }

      Listeners.Add(btn, 'click', () => params.OnSelectEvent(key, item));
      Listeners.Add(btn, 'dblclick', () => params.OnActivateEvent(key, item));
      Listeners.Add(btn, 'keydown', (ev) => handleEventKeydown(params, ev as KeyboardEvent, key, item, eventEls, btn));
      eventEls.push(btn);
      groupList.appendChild(btn);
    }

    section.appendChild(groupList);
    list.appendChild(section);
  }

  if (params.KeyboardNavigation) {
    SetRovingTabIndex(eventEls, 0);
  }
  body.appendChild(list);
}

function renderOverflowPopover(params: CalendarDataGridRenderParams, dayIso: string): HTMLElement | null {
  const parsed = new Date(`${dayIso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  const targetDay = StartOfDay(parsed);
  const dayGroups = CalendarPlacementEngine.GroupItemsForAgenda(params.Items, [targetDay]);
  const dayItems = dayGroups[0]?.Items ?? [];
  if (dayItems.length === 0) return null;

  const popover = CreateHtmlEl(params.Doc, 'div', {
    class: 'mj-cal-overflow-popover',
    role: 'dialog',
    'aria-label': `Events on ${FULL_DAY_FMT.format(targetDay)}`,
    'data-mj-cal-overflow-popover': dayIso,
  });

  const header = CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-overflow-header' });
  header.appendChild(CreateHtmlEl(params.Doc, 'strong', undefined, `${FULL_DAY_FMT.format(targetDay)} (${dayItems.length})`));
  const closeBtn = CreateHtmlEl(params.Doc, 'button', {
    type: 'button',
    class: 'mj-cal-overflow-close',
    'aria-label': 'Close overflow list',
  }, '×');
  params.Listeners.Add(closeBtn, 'click', () => params.OnToggleOverflowPopover(null));
  header.appendChild(closeBtn);
  popover.appendChild(header);

  const list = CreateHtmlEl(params.Doc, 'div', { class: 'mj-cal-overflow-list' });
  const dummyEls: HTMLElement[] = [];
  for (const item of dayItems) {
    const pill = createDataEventPill(params, item, dummyEls, { SpanCols: 1, ShowTime: !item.AllDay });
    dummyEls.push(pill);
    list.appendChild(pill);
  }
  popover.appendChild(list);

  params.Listeners.Add(popover, 'keydown', (ev) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      params.OnToggleOverflowPopover(null);
    }
  });
  return popover;
}

function createDataEventPill(
  params: CalendarDataGridRenderParams,
  item: CalendarItem,
  eventEls: HTMLElement[],
  opts: { SpanCols: number; ContinuesBefore?: boolean; ContinuesAfter?: boolean; ShowTime?: boolean; TimedGrid?: boolean },
): HTMLButtonElement {
  const evKey = params.ResolveItemKey(item, eventEls.length);
  const title = getAllowedFieldText(item.Record, params.TitleField, params.DeniedFields, evKey);
  const color = colorForItem(item, params.ColorByField, params.DeniedFields);
  const selected = CalendarIdsEqual(params.SelectedEventKey, evKey);
  const canDrag = params.AllowDragReschedule && !params.ReadOnly;

  const classes = ['mj-cal-event'];
  let density: CalendarEventCardDensity | null = null;
  if (opts.TimedGrid && !item.AllDay && opts.ShowTime) {
    if (item.End && item.End.getTime() > item.Start.getTime()) {
      const durationMin = Math.max(1, Math.round((item.End.getTime() - item.Start.getTime()) / 60_000));
      density = ResolveCalendarEventCardDensity(durationMin);
    } else {
      density = 'short';
    }
    if (density === 'short') classes.push('mj-cal-event--short');
    else if (density === 'compact') classes.push('mj-cal-event--compact');
  }
  if (selected) classes.push('is-selected');
  if (opts.SpanCols > 1 || opts.ContinuesBefore || opts.ContinuesAfter) classes.push('mj-cal-event-span');
  if (opts.ContinuesBefore) classes.push('mj-cal-event-cont-before');
  if (opts.ContinuesAfter) classes.push('mj-cal-event-cont-after');

  const startTimeText = !item.AllDay && opts.ShowTime ? TIME_FMT.format(item.Start) : null;
  const endTimeText =
    startTimeText && item.End && item.End.getTime() > item.Start.getTime()
      ? TIME_FMT.format(item.End)
      : null;
  const timeRangeText = startTimeText ? (endTimeText ? `${startTimeText} – ${endTimeText}` : startTimeText) : null;
  const accessibleTitle = timeRangeText ? `${title}, ${timeRangeText}` : title;

  const pill = CreateHtmlEl(params.Doc, 'button', {
    type: 'button',
    class: classes.join(' '),
    draggable: String(canDrag),
    'data-event-key': evKey,
    'data-span-cols': String(opts.SpanCols),
    ...(density ? { 'data-density': density } : {}),
    'aria-pressed': String(selected),
    'aria-label': accessibleTitle,
    title: accessibleTitle,
  });
  pill.style.setProperty('--mj-cal-item-color', color);

  if (params.Slots?.RenderEvent) {
    params.Slots.RenderEvent(pill, item, evKey, title, color);
  } else {
    if (opts.ShowTime && !item.AllDay) {
      pill.appendChild(CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-event-time' }, TIME_FMT.format(item.Start)));
    }
    pill.appendChild(CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-event-label' }, title));
    if (opts.SpanCols > 1) {
      pill.appendChild(CreateHtmlEl(params.Doc, 'span', { class: 'mj-cal-event-span-badge', 'aria-label': `${opts.SpanCols} days` }, `${opts.SpanCols}d`));
    }
  }

  params.Listeners.Add(pill, 'click', (e) => {
    e.stopPropagation();
    params.OnSelectEvent(evKey, item);
  });
  params.Listeners.Add(pill, 'dblclick', (e) => {
    e.stopPropagation();
    params.OnActivateEvent(evKey, item);
  });
  params.Listeners.Add(pill, 'keydown', (ev) => handleEventKeydown(params, ev as KeyboardEvent, evKey, item, eventEls, pill));

  if (canDrag) {
    params.Listeners.Add(pill, 'dragstart', (ev) => {
      params.OnSetDragging({ Key: evKey, FirstDay: item.FirstDay });
      const de = ev as DragEvent;
      try {
        de.dataTransfer?.setData('text/plain', evKey);
      } catch {
        // jsdom DragEvent may omit dataTransfer
      }
      pill.classList.add('is-dragging');
    });
    params.Listeners.Add(pill, 'dragend', () => {
      params.OnSetDragging(null);
      pill.classList.remove('is-dragging');
    });
  }
  return pill;
}

function wireDayCellInteractions(
  params: CalendarDataGridRenderParams,
  td: HTMLElement,
  day: Date,
  dayCellEls: HTMLElement[],
): void {
  const canDrag = params.AllowDragReschedule && !params.ReadOnly;
  if (canDrag) {
    params.Listeners.Add(td, 'dragover', (ev) => {
      ev.preventDefault();
      td.classList.add('is-drop-target');
    });
    params.Listeners.Add(td, 'dragleave', () => {
      td.classList.remove('is-drop-target');
    });
    params.Listeners.Add(td, 'drop', (ev) => {
      ev.preventDefault();
      td.classList.remove('is-drop-target');
      const drag = params.GetDragging();
      if (!drag) return;
      const delta = CalendarDayDelta(drag.FirstDay, StartOfDay(day));
      params.OnSetDragging(null);
      if (delta !== 0) params.OnMoveEvent(drag.Key, delta);
    });
  }

  if (params.EnableQuickCreate && !params.ReadOnly) {
    params.Listeners.Add(td, 'dblclick', () => params.OnQuickCreate(day));
  }

  params.Listeners.Add(td, 'keydown', (ev) => {
    if (!params.KeyboardNavigation) return;
    const ke = ev as KeyboardEvent;
    if (ke.target !== ke.currentTarget) return;
    const pos = dayCellEls.indexOf(td);
    if (ke.key === 'Enter' || ke.key === ' ') {
      ke.preventDefault();
      if (params.EnableQuickCreate && !params.ReadOnly) params.OnQuickCreate(day);
    } else if (ke.key === 'ArrowRight') {
      ke.preventDefault();
      MoveRovingFocus(dayCellEls, pos, 1);
    } else if (ke.key === 'ArrowLeft') {
      ke.preventDefault();
      MoveRovingFocus(dayCellEls, pos, -1);
    } else if (ke.key === 'ArrowDown' && params.Mode !== 'day') {
      ke.preventDefault();
      MoveRovingFocus(dayCellEls, pos, WEEK_DAYS_COUNT);
    } else if (ke.key === 'ArrowUp' && params.Mode !== 'day') {
      ke.preventDefault();
      MoveRovingFocus(dayCellEls, pos, -WEEK_DAYS_COUNT);
    } else if (ke.key === 'PageUp') {
      ke.preventDefault();
      params.OnNavigateStep(-1);
    } else if (ke.key === 'PageDown') {
      ke.preventDefault();
      params.OnNavigateStep(1);
    }
  });
}

function handleEventKeydown(
  params: CalendarDataGridRenderParams,
  ev: KeyboardEvent,
  evKey: string,
  item: CalendarItem,
  eventEls: HTMLElement[],
  pill: HTMLElement,
): void {
  if (!params.KeyboardNavigation) return;
  if (ev.currentTarget && ev.target && ev.target !== ev.currentTarget) return;
  if (ev.altKey && params.AllowDragReschedule && !params.ReadOnly) {
    if (ev.key === 'ArrowRight') { ev.preventDefault(); params.OnMoveEvent(evKey, 1); return; }
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); params.OnMoveEvent(evKey, -1); return; }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); params.OnMoveEvent(evKey, WEEK_DAYS_COUNT); return; }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); params.OnMoveEvent(evKey, -WEEK_DAYS_COUNT); return; }
  }
  const pos = eventEls.indexOf(pill);
  if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
    ev.preventDefault();
    MoveRovingFocus(eventEls, pos, 1);
  } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    MoveRovingFocus(eventEls, pos, -1);
  } else if (ev.key === 'Enter' && (params.AllowDragReschedule || params.AllowResize) && !params.ReadOnly && params.OnOpenEventEditDialog) {
    ev.preventDefault();
    params.OnOpenEventEditDialog(evKey, pill);
  } else if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    params.OnSelectEvent(evKey, item);
  }
}
