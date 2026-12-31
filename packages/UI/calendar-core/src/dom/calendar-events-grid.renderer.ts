/**
 * Focused L1 DOM renderer for rich `CalendarEventModel` schedules across Month, Week, Day,
 * and Agenda views, plus the semantic-token loading skeleton shimmer.
 * Conflict badges, RSVP checkmarks, and current-time indicators are strictly prop-gated.
 */

import type { CalendarEventModel, CalendarMode } from '../types/calendar-models.js';
import { CalendarIdsEqual } from '../engines/calendar-ids.js';
import {
  AddCalendarDays,
  BuildAgendaDayGroups,
  ComputeCurrentTimePercent,
  ComputeWorkweekDateKeys,
  DEFAULT_AGENDA_DAYS,
  DEFAULT_CALENDAR_GRID_END_HOUR,
  DEFAULT_CALENDAR_GRID_START_HOUR,
  ExtractAllDayCivilDateKey,
  ExtractAllDayEventsForDay,
  FormatCalendarDateKey,
  LayoutTimedEventsForDay,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { CALENDAR_WEEK_DAYS, CalendarPlacementEngine } from '../engines/calendar-placement.engine.js';
import {
  CalendarDomListenerBag,
  CreateBtn,
  CreateEl,
  FormatClockHour,
  FormatEventTimeSpan,
  FormatShortClock,
} from './dom-helpers.js';

const MAX_MONTH_EVENT_PILLS = 3; // Compact month cell density before "+N more" chip
const SKELETON_COL_COUNT = 5; // Workweek skeleton column count during initial fetch
const SKELETON_ROWS_PER_COL = 3; // Placeholder event shimmer blocks per column
const MILLIS_PER_DAY = 86_400_000; // Time invariant: 24h in ms for day-interval intersection

/** Parameters for rendering rich event grids. */
export interface CalendarEventsGridRenderParams {
  Doc: Document;
  Mode: CalendarMode;
  AnchorDateKey: string;
  TodayKey: string;
  Now: Date;
  WorkweekOnly: boolean;
  VisibleEvents: readonly CalendarEventModel[];
  SelectedEvent: CalendarEventModel | null;
  OverflowPopoverDayIso: string | null;
  ShowConflictIndicators: boolean;
  ShowRsvpIndicators: boolean;
  ShowCurrentTimeLine: boolean;
  IsLoading: boolean;
  EmptyMessage: string;
  Listeners: CalendarDomListenerBag;
  OnSelectEvent: (event: CalendarEventModel) => void;
  OnEventDoubleClick?: (event: CalendarEventModel) => void;
  OnSlotClick?: (dateKey: string, startHour?: number) => void;
  OnToggleOverflowPopover?: (dayIso: string | null) => void;
}

/** Render the loading skeleton shimmer for the calendar schedule area. */
export function RenderCalendarLoadingSkeleton(doc: Document): HTMLElement {
  const wrap = CreateEl(doc, 'div', 'mj-cal-skeleton');
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');
  wrap.setAttribute('aria-busy', 'true');
  wrap.dataset['testid'] = 'cal-loading-skeleton';

  const headerRow = CreateEl(doc, 'div', 'mj-cal-skeleton-header');
  for (let c = 0; c < SKELETON_COL_COUNT; c++) {
    headerRow.appendChild(CreateEl(doc, 'div', 'mj-cal-skeleton-bar mj-cal-skeleton-head-bar'));
  }
  wrap.appendChild(headerRow);

  const grid = CreateEl(doc, 'div', 'mj-cal-skeleton-grid');
  for (let c = 0; c < SKELETON_COL_COUNT; c++) {
    const col = CreateEl(doc, 'div', 'mj-cal-skeleton-col');
    for (let r = 0; r < SKELETON_ROWS_PER_COL; r++) {
      const card = CreateEl(doc, 'div', 'mj-cal-skeleton-card');
      card.style.marginTop = `${(c + r) % 2 === 0 ? 12 : 28}px`;
      col.appendChild(card);
    }
    grid.appendChild(col);
  }
  wrap.appendChild(grid);
  return wrap;
}

/** Render the active rich-event view (`month` | `week` | `day` | `agenda`) inside a stage wrapper with loading overlay & skeletons. */
export function RenderCalendarEventsView(params: CalendarEventsGridRenderParams): HTMLElement {
  const doc = params.Doc;
  const stage = CreateEl(doc, 'div', 'mj-cal-stage-wrap');
  stage.dataset['loading'] = String(params.IsLoading);
  if (params.IsLoading) {
    stage.setAttribute('aria-busy', 'true');
  }

  let content: HTMLElement;
  if (params.Mode === 'agenda') {
    content = buildEventsAgendaView(params);
  } else if (params.Mode === 'month') {
    content = buildEventsMonthView(params);
  } else {
    const dateKeys = resolveTimeGridDateKeys(params.Mode, params.AnchorDateKey, params.WorkweekOnly);
    content = buildEventsTimeGridView(params, dateKeys);
  }
  if (params.IsLoading) {
    content.setAttribute('inert', '');
  }
  stage.appendChild(content);

  if (params.IsLoading) {
    const overlay = CreateEl(doc, 'div', 'mj-cal-loading-overlay');
    overlay.dataset['testid'] = 'cal-loading-overlay';

    const skLayer = CreateEl(doc, 'div', 'mj-cal-skeleton-layer');
    skLayer.dataset['testid'] = 'cal-loading-skeleton';
    if (params.Mode === 'agenda') {
      const agSk = CreateEl(doc, 'div', 'mj-cal-skeleton-agenda');
      for (let i = 0; i < 4; i++) {
        agSk.appendChild(CreateEl(doc, 'div', 'mj-cal-skeleton-agenda-card'));
      }
      skLayer.appendChild(agSk);
    } else {
      const skGrid = CreateEl(doc, 'div', 'mj-cal-skeleton-grid');
      const colCount = params.Mode === 'day' ? 1 : params.WorkweekOnly ? SKELETON_COL_COUNT : 7;
      skGrid.style.setProperty('--mj-cal-col-count', String(colCount));
      for (let c = 0; c < colCount; c++) {
        const col = CreateEl(doc, 'div', 'mj-cal-skeleton-col');
        for (let r = 0; r < SKELETON_ROWS_PER_COL; r++) {
          const blk = CreateEl(doc, 'div', 'mj-cal-skeleton-block');
          blk.style.top = `${12 + r * 26 + (c % 2) * 5}%`;
          blk.style.height = '14%';
          col.appendChild(blk);
        }
        skGrid.appendChild(col);
      }
      skLayer.appendChild(skGrid);
    }
    overlay.appendChild(skLayer);

    const pill = CreateEl(doc, 'div', 'mj-cal-loading-pill');
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.dataset['testid'] = 'cal-loading-indicator';
    pill.append(CreateEl(doc, 'span', 'mj-cal-spinner'), CreateEl(doc, 'span', '', 'Loading calendar...'));
    overlay.appendChild(pill);
    stage.appendChild(overlay);
  }

  return stage;
}

function resolveTimeGridDateKeys(mode: CalendarMode, anchorDateKey: string, workweekOnly: boolean): string[] {
  if (mode === 'day') return [anchorDateKey];
  const workweek = ComputeWorkweekDateKeys(anchorDateKey);
  if (workweekOnly) return workweek;
  const mon = workweek[0] ?? anchorDateKey;
  return [
    mon,
    AddCalendarDays(mon, 1),
    AddCalendarDays(mon, 2),
    AddCalendarDays(mon, 3),
    AddCalendarDays(mon, 4),
    AddCalendarDays(mon, 5),
    AddCalendarDays(mon, 6),
  ];
}

function buildEventsMonthView(params: CalendarEventsGridRenderParams): HTMLElement {
  const { Doc, AnchorDateKey, TodayKey, VisibleEvents, SelectedEvent, Listeners } = params;
  const anchorDate = ParseCalendarDateKey(AnchorDateKey);
  const weeks = CalendarPlacementEngine.GetMonthWeeks(anchorDate);

  const wrap = CreateEl(Doc, 'div', 'mj-cal-events-month');
  wrap.dataset['testid'] = 'cal-month-view';

  const headerRow = CreateEl(Doc, 'div', 'mj-cal-events-month-head');
  for (const label of CALENDAR_WEEK_DAYS) {
    headerRow.appendChild(CreateEl(Doc, 'div', 'mj-cal-events-month-dow', label));
  }
  wrap.appendChild(headerRow);

  const body = CreateEl(Doc, 'div', 'mj-cal-events-month-grid');
  for (const week of weeks) {
    for (const day of week) {
      const dayKey = FormatCalendarDateKey(day);
      const isOtherMonth = day.getMonth() !== anchorDate.getMonth();
      const cell = CreateEl(Doc, 'div', 'mj-cal-events-month-cell');
      cell.dataset['dateKey'] = dayKey;
      cell.dataset['today'] = String(dayKey === TodayKey);
      cell.dataset['otherMonth'] = String(isOtherMonth);

      const numRow = CreateEl(Doc, 'div', 'mj-cal-events-month-num-row');
      numRow.appendChild(CreateEl(Doc, 'span', 'mj-cal-day-num', String(day.getDate())));
      cell.appendChild(numRow);

      const dayEvents = collectEventsForDay(VisibleEvents, dayKey);
      const list = CreateEl(Doc, 'div', 'mj-cal-events-month-list');
      const visibleSlice = dayEvents.slice(0, MAX_MONTH_EVENT_PILLS);
      for (const evt of visibleSlice) {
        list.appendChild(buildMonthEventPill(params, evt));
      }
      if (dayEvents.length > MAX_MONTH_EVENT_PILLS) {
        const overflowCount = dayEvents.length - MAX_MONTH_EVENT_PILLS;
        const moreBtn = CreateBtn(Doc, 'mj-cal-month-more mj-cal-month-overflow-btn', `+${overflowCount} more`, `cal-month-more-${dayKey}`);
        moreBtn.dataset['overflowDate'] = dayKey;
        const isOpen = params.OverflowPopoverDayIso === dayKey;
        moreBtn.setAttribute('aria-expanded', String(isOpen));
        moreBtn.setAttribute('aria-haspopup', 'dialog');
        Listeners.Add(moreBtn, 'click', (e) => {
          e.stopPropagation();
          params.OnToggleOverflowPopover?.(isOpen ? null : dayKey);
        });
        list.appendChild(moreBtn);
      }
      cell.appendChild(list);

      if (params.OverflowPopoverDayIso === dayKey && dayEvents.length > 0) {
        cell.appendChild(buildRichMonthOverflowPopover(params, dayKey, day, dayEvents));
      }

      if (params.OnSlotClick) {
        Listeners.Add(cell, 'click', (e) => {
          if (e.target === cell || e.target === numRow || e.target === list) {
            params.OnSlotClick?.(dayKey);
          }
        });
      }
      body.appendChild(cell);
    }
  }
  wrap.appendChild(body);
  return wrap;
}

function buildMonthEventPill(params: CalendarEventsGridRenderParams, evt: CalendarEventModel, dismissOverflow = false): HTMLButtonElement {
  const { Doc, SelectedEvent, Listeners } = params;
  const pill = CreateBtn(Doc, 'mj-cal-month-event-pill', '', `cal-event-${evt.ExternalEventID}`);
  pill.dataset['eventKey'] = evt.ID;
  pill.dataset['slot'] = evt.ColorSlot;
  pill.dataset['selected'] = String(CalendarIdsEqual(SelectedEvent?.ID, evt.ID));
  pill.dataset['conflict'] = String(params.ShowConflictIndicators && (evt.ConflictEventIDs?.length ?? 0) > 0);
  const timePrefix = evt.IsAllDay ? '' : `${FormatShortClock(evt.StartIso)} `;
  pill.appendChild(CreateEl(Doc, 'span', 'mj-cal-month-event-text', `${timePrefix}${evt.Subject}`));
  appendEventMetaBadges(Doc, pill, evt, params.ShowConflictIndicators, params.ShowRsvpIndicators, true);
  Listeners.Add(pill, 'click', (e) => {
    e.stopPropagation();
    if (dismissOverflow) {
      params.OnToggleOverflowPopover?.(null);
    }
    params.OnSelectEvent(evt);
  });
  if (params.OnEventDoubleClick) {
    Listeners.Add(pill, 'dblclick', (e) => {
      e.stopPropagation();
      params.OnEventDoubleClick?.(evt);
    });
  }
  return pill;
}

function buildRichMonthOverflowPopover(
  params: CalendarEventsGridRenderParams,
  dayKey: string,
  day: Date,
  dayEvents: readonly CalendarEventModel[],
): HTMLElement {
  const { Doc, Listeners } = params;
  const popover = CreateEl(Doc, 'div', 'mj-cal-overflow-popover');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', `Events on ${day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`);
  popover.dataset['testid'] = `cal-month-overflow-popover-${dayKey}`;

  const header = CreateEl(Doc, 'div', 'mj-cal-overflow-header');
  header.appendChild(CreateEl(Doc, 'span', 'mj-cal-overflow-title', `${day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} (${dayEvents.length})`));
  const closeBtn = CreateBtn(Doc, 'mj-cal-overflow-close', '×', `cal-month-overflow-close-${dayKey}`);
  closeBtn.setAttribute('aria-label', 'Close day events popover');
  Listeners.Add(closeBtn, 'click', (e) => {
    e.stopPropagation();
    params.OnToggleOverflowPopover?.(null);
  });
  header.appendChild(closeBtn);
  popover.appendChild(header);

  const list = CreateEl(Doc, 'div', 'mj-cal-overflow-list');
  for (const evt of dayEvents) {
    const pill = buildMonthEventPill(params, evt, true);
    list.appendChild(pill);
  }
  popover.appendChild(list);

  Listeners.Add(popover, 'keydown', (ev: Event) => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      params.OnToggleOverflowPopover?.(null);
    }
  });
  return popover;
}

/** Collect all-day and timed events intersecting `[dayStart, dayEnd)` including overnight spans. */
function collectEventsForDay(events: readonly CalendarEventModel[], dayKey: string): CalendarEventModel[] {
  const allDay = ExtractAllDayEventsForDay(events, dayKey);
  const dayStart = ParseCalendarDateKey(dayKey);
  const dayStartMs = dayStart.getTime();
  const nextDay = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1);
  const dayEndMs = Number.isNaN(nextDay.getTime()) ? dayStartMs + MILLIS_PER_DAY : nextDay.getTime();

  const timed = events.filter((evt) => {
    if (evt.IsAllDay || evt.IsCancelled) return false;
    const startMs = new Date(evt.StartIso).getTime();
    if (Number.isNaN(startMs)) return false;
    const rawEndMs = new Date(evt.EndIso).getTime();
    const endMs = Number.isNaN(rawEndMs) || rawEndMs <= startMs ? startMs + 1 : rawEndMs;
    return startMs < dayEndMs && endMs > dayStartMs;
  });
  timed.sort((a, b) => new Date(a.StartIso).getTime() - new Date(b.StartIso).getTime());
  return [...allDay, ...timed];
}

function buildEventsTimeGridView(params: CalendarEventsGridRenderParams, dateKeys: string[]): HTMLElement {
  const { Doc, TodayKey, VisibleEvents, SelectedEvent, Listeners } = params;
  const wrap = CreateEl(Doc, 'div', 'mj-cal-grid-wrap');
  wrap.style.setProperty('--mj-cal-col-count', String(dateKeys.length));

  const headers = CreateEl(Doc, 'div', 'mj-cal-day-headers');
  headers.appendChild(CreateEl(Doc, 'div', 'mj-cal-allday-label', ''));
  for (const dayKey of dateKeys) {
    const d = ParseCalendarDateKey(dayKey);
    const cell = CreateEl(Doc, 'div', 'mj-cal-day-header');
    cell.dataset['today'] = String(dayKey === TodayKey);
    cell.append(
      CreateEl(Doc, 'span', '', d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()),
      CreateEl(Doc, 'span', 'mj-cal-day-num', String(d.getDate())),
    );
    headers.appendChild(cell);
  }
  wrap.appendChild(headers);

  appendAllDayStrip(Doc, wrap, dateKeys, VisibleEvents, Listeners, params.OnSelectEvent);

  const scroll = CreateEl(Doc, 'div', 'mj-cal-scroll');
  const grid = CreateEl(Doc, 'div', 'mj-cal-time-grid');

  const startH = DEFAULT_CALENDAR_GRID_START_HOUR;
  const endH = DEFAULT_CALENDAR_GRID_END_HOUR;
  const totalHours = endH - startH;

  const gutter = CreateEl(Doc, 'div', 'mj-cal-hour-gutter');
  for (let h = startH; h < endH; h++) {
    const pct = ((h - startH) / totalHours) * 100;
    const lbl = CreateEl(Doc, 'span', 'mj-cal-hour-label', FormatClockHour(h));
    if (h === startH) {
      lbl.style.top = '8px';
      lbl.style.transform = 'none';
    } else {
      lbl.style.top = `${pct}%`;
    }
    gutter.appendChild(lbl);
  }
  grid.appendChild(gutter);

  for (const dayKey of dateKeys) {
    grid.appendChild(buildTimedDayColumn(params, dayKey, startH, endH, totalHours, SelectedEvent));
  }

  scroll.appendChild(grid);
  wrap.appendChild(scroll);
  return wrap;
}

function appendAllDayStrip(
  doc: Document,
  wrap: HTMLElement,
  dateKeys: string[],
  visibleEvents: readonly CalendarEventModel[],
  listeners: CalendarDomListenerBag,
  onSelectEvent: (event: CalendarEventModel) => void,
): void {
  const anyAllDay = dateKeys.some((k) => ExtractAllDayEventsForDay(visibleEvents, k).length > 0);
  if (!anyAllDay) return;
  const allDayRow = CreateEl(doc, 'div', 'mj-cal-allday-row');
  allDayRow.appendChild(CreateEl(doc, 'div', 'mj-cal-allday-label', 'All day'));
  for (const dayKey of dateKeys) {
    const cell = CreateEl(doc, 'div', 'mj-cal-allday-cell');
    for (const evt of ExtractAllDayEventsForDay(visibleEvents, dayKey)) {
      const pill = CreateBtn(doc, 'mj-cal-allday-pill', evt.Subject, `cal-allday-${evt.ExternalEventID}`);
      pill.dataset['eventKey'] = evt.ID;
      listeners.Add(pill, 'click', () => onSelectEvent(evt));
      cell.appendChild(pill);
    }
    allDayRow.appendChild(cell);
  }
  wrap.appendChild(allDayRow);
}

function buildTimedDayColumn(
  params: CalendarEventsGridRenderParams,
  dayKey: string,
  startH: number,
  endH: number,
  totalHours: number,
  selectedEvent: CalendarEventModel | null,
): HTMLElement {
  const { Doc, TodayKey, Now, VisibleEvents, Listeners } = params;
  const col = CreateEl(Doc, 'div', 'mj-cal-day-col');
  col.dataset['dateKey'] = dayKey;
  col.dataset['today'] = String(dayKey === TodayKey);
  col.dataset['startHour'] = String(startH);
  col.dataset['endHour'] = String(endH);

  for (let h = startH; h <= endH; h++) {
    const line = CreateEl(Doc, 'div', 'mj-cal-hour-line');
    line.style.top = `${((h - startH) / totalHours) * 100}%`;
    col.appendChild(line);
  }

  if (params.OnSlotClick) {
    for (let h = startH; h < endH; h++) {
      const hit = CreateBtn(Doc, 'mj-cal-slot-hit', '', `cal-slot-${dayKey}-${h}`);
      hit.setAttribute('aria-label', `Create event on ${dayKey} at ${FormatClockHour(h)}`);
      hit.style.top = `${((h - startH) / totalHours) * 100}%`;
      hit.style.height = `${(1 / totalHours) * 100}%`;
      Listeners.Add(hit, 'click', () => params.OnSlotClick?.(dayKey, h));
      col.appendChild(hit);
    }
  }

  if (params.ShowCurrentTimeLine && dayKey === TodayKey) {
    const nowPct = ComputeCurrentTimePercent(dayKey, Now, startH, endH);
    const nowLine = CreateEl(Doc, 'div', 'mj-cal-now-line');
    nowLine.dataset['mjCalNowLine'] = 'true';
    nowLine.dataset['testid'] = 'cal-current-time-line';
    if (nowPct !== null) {
      nowLine.style.top = `${nowPct}%`;
    } else {
      nowLine.style.display = 'none';
    }
    col.appendChild(nowLine);
  }

  const laidOut = LayoutTimedEventsForDay(VisibleEvents, dayKey, startH, endH);
  for (const item of laidOut) {
    const evt = item.Event;
    const isNarrow = item.ColumnCount >= 2;
    const cardClasses = ['mj-cal-event-card'];
    if (item.CardDensity === 'short') {
      cardClasses.push('mj-cal-event--short');
    } else if (item.CardDensity === 'compact') {
      cardClasses.push('mj-cal-event--compact');
    }
    if (isNarrow) {
      cardClasses.push('mj-cal-event--narrow');
    }
    const card = CreateBtn(Doc, cardClasses.join(' '), '', `cal-event-${evt.ExternalEventID}`);
    card.dataset['eventKey'] = evt.ID;
    card.dataset['slot'] = evt.ColorSlot;
    card.dataset['density'] = item.CardDensity;
    card.dataset['narrow'] = String(isNarrow);
    card.dataset['selected'] = String(CalendarIdsEqual(selectedEvent?.ID, evt.ID));
    card.dataset['conflict'] = String(params.ShowConflictIndicators && (evt.ConflictEventIDs?.length ?? 0) > 0);
    card.dataset['rsvp'] = evt.ResponseStatus;
    const shortStartClock = FormatShortClock(evt.StartIso);
    const shortEndClock = FormatShortClock(evt.EndIso);
    const statusNotes: string[] = [];
    if (params.ShowConflictIndicators && (evt.ConflictEventIDs?.length ?? 0) > 0) {
      statusNotes.push('Overlaps another meeting');
    } else if (params.ShowRsvpIndicators) {
      if (evt.ResponseStatus === 'Accepted') statusNotes.push('Accepted');
      else if (evt.ResponseStatus === 'Tentative') statusNotes.push('Tentative');
      else if (evt.ResponseStatus === 'None' && !evt.IsOrganizer) statusNotes.push('Response pending');
    }
    const accessibleLabel = [
      evt.Subject,
      `${shortStartClock} – ${shortEndClock}`,
      ...statusNotes,
    ].join(', ');
    card.setAttribute('aria-label', accessibleLabel);
    card.title = accessibleLabel;
    card.style.top = `${item.TopPercent}%`;
    card.style.height = `${item.HeightPercent}%`;
    const colWidth = 100 / item.ColumnCount;
    card.style.left = `calc(${item.ColumnIndex * colWidth}% + 2px)`;
    card.style.width = `calc(${colWidth}% - 4px)`;

    card.appendChild(CreateEl(Doc, 'div', 'mj-cal-event-title', evt.Subject));
    const meta = CreateEl(Doc, 'div', 'mj-cal-event-meta');
    meta.appendChild(CreateEl(Doc, 'span', 'mj-cal-event-time-inline', shortStartClock));
    appendEventMetaBadges(Doc, meta, evt, params.ShowConflictIndicators, params.ShowRsvpIndicators, isNarrow);
    card.appendChild(meta);
    const trimmedLocation = evt.Location?.trim();
    if (item.CardDensity === 'standard' && trimmedLocation) {
      card.appendChild(CreateEl(Doc, 'div', 'mj-cal-event-location', trimmedLocation));
    }

    Listeners.Add(card, 'click', (e) => {
      e.stopPropagation();
      params.OnSelectEvent(evt);
    });
    if (params.OnEventDoubleClick) {
      Listeners.Add(card, 'dblclick', (e) => {
        e.stopPropagation();
        params.OnEventDoubleClick?.(evt);
      });
    }
    col.appendChild(card);
  }
  return col;
}

function appendEventMetaBadges(
  doc: Document,
  container: HTMLElement,
  evt: CalendarEventModel,
  showConflict: boolean,
  showRsvp: boolean,
  compact: boolean,
): void {
  if (showConflict && (evt.ConflictEventIDs?.length ?? 0) > 0) {
    const warnTag = CreateEl(doc, 'span', 'mj-cal-conflict-tag', compact ? '⚠' : '⚠ Overlap');
    warnTag.title = 'Overlaps another meeting';
    warnTag.dataset['testid'] = 'cal-conflict-badge';
    container.appendChild(warnTag);
    return;
  }
  if (!showRsvp) return;
  if (evt.ResponseStatus === 'Accepted') {
    const ok = CreateEl(doc, 'span', 'mj-cal-rsvp-check', '✓');
    ok.title = 'Accepted';
    ok.dataset['testid'] = 'cal-rsvp-indicator';
    container.appendChild(ok);
  } else if (evt.ResponseStatus === 'Tentative') {
    const tent = CreateEl(doc, 'span', 'mj-cal-rsvp-tentative', '?');
    tent.title = 'Tentative';
    tent.dataset['testid'] = 'cal-rsvp-indicator';
    container.appendChild(tent);
  } else if (evt.ResponseStatus === 'None' && !evt.IsOrganizer) {
    const pend = CreateEl(doc, 'span', 'mj-cal-rsvp-pending', 'Pending');
    pend.dataset['testid'] = 'cal-rsvp-indicator';
    container.appendChild(pend);
  }
}

function buildEventsAgendaView(params: CalendarEventsGridRenderParams): HTMLElement {
  const { Doc, AnchorDateKey, TodayKey, VisibleEvents, SelectedEvent, Listeners } = params;
  const agenda = CreateEl(Doc, 'div', 'mj-cal-agenda');
  agenda.dataset['testid'] = 'cal-agenda-view';

  const groups = BuildAgendaDayGroups(VisibleEvents, AnchorDateKey, DEFAULT_AGENDA_DAYS, TodayKey);
  const nonEmpty = groups.filter((g) => g.AllDayEvents.length > 0 || g.TimedEvents.length > 0);
  if (nonEmpty.length === 0) {
    agenda.appendChild(CreateEl(Doc, 'div', 'mj-cal-card-secondary', params.EmptyMessage));
    return agenda;
  }

  for (const grp of nonEmpty) {
    const section = CreateEl(Doc, 'section', 'mj-cal-agenda-group');
    const head = CreateEl(Doc, 'div', 'mj-cal-agenda-day', grp.DayLabel);
    head.dataset['today'] = String(grp.IsToday);
    section.appendChild(head);

    const ordered = [...grp.AllDayEvents, ...grp.TimedEvents];
    for (const evt of ordered) {
      const row = CreateBtn(Doc, 'mj-cal-agenda-row', '', `cal-agenda-event-${evt.ExternalEventID}`);
      row.dataset['eventKey'] = evt.ID;
      row.dataset['selected'] = String(CalendarIdsEqual(SelectedEvent?.ID, evt.ID));
      const dot = CreateEl(Doc, 'span', 'mj-cal-source-dot');
      dot.dataset['slot'] = evt.ColorSlot;
      const timeLabel = evt.IsAllDay
        ? 'All day'
        : FormatEventTimeSpan(evt.StartIso, evt.EndIso);
      const timeEl = CreateEl(Doc, 'span', 'mj-cal-agenda-time', timeLabel);
      const body = CreateEl(Doc, 'div', 'mj-cal-agenda-body');
      body.appendChild(CreateEl(Doc, 'div', 'mj-cal-agenda-subject', evt.Subject));
      const subParts = [evt.ProviderLabel, evt.Location ?? ''].filter(Boolean);
      if (params.ShowConflictIndicators && (evt.ConflictEventIDs?.length ?? 0) > 0) {
        subParts.push('⚠ Conflict');
      }
      if (params.ShowRsvpIndicators && evt.ResponseStatus !== 'None') {
        subParts.push(evt.ResponseStatus);
      }
      body.appendChild(CreateEl(Doc, 'div', 'mj-cal-agenda-meta', subParts.join(' · ')));
      row.append(dot, timeEl, body);

      Listeners.Add(row, 'click', () => params.OnSelectEvent(evt));
      section.appendChild(row);
    }
    agenda.appendChild(section);
  }
  return agenda;
}

/** Resolve all-day civil start date label helper (kept internal-friendly). */
export function FormatAllDayCivilTag(iso: string): string {
  return ExtractAllDayCivilDateKey(iso) ?? '';
}
