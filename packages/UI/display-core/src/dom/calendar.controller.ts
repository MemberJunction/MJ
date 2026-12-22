/**
 * Pure L1 Vanilla DOM Calendar Controller (`MJCalendarController`).
 * Wraps L0 `CalendarPlacementEngine` with Month/Week/Day/Agenda modes,
 * multi-day span bars, DST-safe `MoveEvent`, quick-create, and WCAG 2.1 AA
 * keyboard navigation (`Alt+ArrowLeft/Right` ±1d, `Alt+ArrowUp/Down` ±7d).
 */

import {
  CALENDAR_WEEK_DAYS,
  CalendarPlacementEngine,
} from '../engines/calendar-placement.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { CalendarMode, CalendarViewConfigSpec } from '../types/display-config.js';
import { AddDays, CalendarDayDelta, FormatIsoDateLocal, StartOfDay } from '../utils/date-utils.js';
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
  BeforeCalendarCreateEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeEventMoveEventArgs,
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

const DEFAULT_CALENDAR_CONFIG: CalendarViewConfigSpec = {
  startFieldName: 'StartDate',
  mode: 'month',
  allowDragReschedule: true,
  enableQuickCreate: true,
  maxEventsPerDayCell: 3,
};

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
    this.config = { ...this.config, mode: nextMode };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterCalendarModeChange', new AfterCalendarModeChangeEventArgs(this, nextMode));
    this.Announce(`Calendar switched to ${nextMode} view.`);
    return true;
  }

  /** Navigates anchor date back to today. */
  public Today(): void {
    this.anchorDate = StartOfDay(new Date());
    if (this.IsMounted) this.Refresh();
    this.Announce('Navigated to today.');
  }

  /** Advances the active month/week/day window forward. */
  public Next(): void {
    this.anchorDate = this.shiftAnchor(1);
    if (this.IsMounted) this.Refresh();
  }

  /** Moves the active month/week/day window backward. */
  public Previous(): void {
    this.anchorDate = this.shiftAnchor(-1);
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
      'data-mj-calendar': 'true',
      'data-mode': this.mode,
      'aria-label': this.ariaLabel,
    });

    if (this.mode === 'agenda') {
      this.renderAgenda(doc, root, items);
    } else {
      this.renderPeriodGrid(doc, root, items);
    }
    content.appendChild(root);
  }

  private renderPeriodGrid(
    doc: Document,
    root: HTMLElement,
    items: ReturnType<typeof CalendarPlacementEngine.BuildItems>,
  ): void {
    const visibleDays = CalendarPlacementEngine.GetVisibleDays(this.mode, this.anchorDate);
    const weeks = this.mode === 'month'
      ? CalendarPlacementEngine.GetMonthWeeks(this.anchorDate)
      : [visibleDays];
    const headers = this.mode === 'day' && visibleDays[0]
      ? [CALENDAR_WEEK_DAYS[(visibleDays[0].getDay() + 6) % 7] ?? 'Day']
      : CALENDAR_WEEK_DAYS;

    const table = CreateHtmlElement(doc, 'table', { role: 'grid', 'aria-label': `${this.ariaLabel} (${this.mode})` });
    const thead = doc.createElement('thead');
    const hRow = CreateHtmlElement(doc, 'tr', { role: 'row' });
    for (const dayName of headers) {
      hRow.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col' }, dayName));
    }
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = doc.createElement('tbody');
    const eventEls: HTMLElement[] = [];
    const dayCellEls: HTMLElement[] = [];

    for (const week of weeks) {
      const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
      const packed = CalendarPlacementEngine.PackWeekSpanLanes(
        items,
        week,
        this.config.maxEventsPerDayCell ?? 3,
      );
      week.forEach((day, dIdx) => {
        const dayIso = FormatIsoDateLocal(day);
        const td = CreateHtmlElement(doc, 'td', {
          role: 'gridcell',
          'aria-label': this.config.enableQuickCreate
            ? `${dayIso}. Press Enter or double-click to create an event.`
            : dayIso,
          'data-date': dayIso,
          'data-mj-roving-group': 'calendar-days',
        });
        td.appendChild(CreateHtmlElement(doc, 'span', { 'data-mj-day-num': 'true' }, String(day.getDate())));

        for (const seg of packed.VisibleSegments.filter((s) => s.StartCol === dIdx)) {
          const evKey = ResolveRecordKey(seg.Item.Record, this.keyField, eventEls.length);
          const titleField = this.config.titleField ?? 'Name';
          const title = this.GetAllowedFieldText(seg.Item.Record, titleField, evKey);
          const pill = CreateHtmlElement(doc, 'button', {
            type: 'button',
            'data-event-key': evKey,
            'data-span-cols': String(seg.SpanCols),
            'aria-selected': String(this.IsKeySelected(evKey)),
            'aria-label': `${title} on ${FormatIsoDateLocal(seg.Item.Start)}. Use Alt+Arrow keys to reschedule.`,
            ...(this.config.allowDragReschedule ? { draggable: 'true' } : {}),
          }, title);
          this.RegisterItemElement(evKey, pill);
          if (this.config.allowDragReschedule) {
            this.Listen(pill, 'dragstart', (ev) => {
              this.draggingEvent = { Key: evKey, FirstDay: seg.Item.FirstDay };
              const de = ev as DragEvent;
              de.dataTransfer?.setData('text/plain', evKey);
            });
            this.Listen(pill, 'dragend', () => {
              this.draggingEvent = null;
            });
          }
          this.Listen(pill, 'click', (e) => { e.stopPropagation(); this.SelectItems([evKey]); });
          this.Listen(pill, 'keydown', (ev) => this.handleEventKeydown(ev as KeyboardEvent, evKey, eventEls, pill));
          eventEls.push(pill);
          td.appendChild(pill);
        }

        const overflow = packed.OverflowByDay.get(dIdx);
        if (overflow && overflow.length > 0) {
          td.appendChild(CreateHtmlElement(doc, 'span', { 'data-mj-cal-overflow': 'true' }, `+${overflow.length} more`));
        }

        if (this.config.allowDragReschedule) {
          this.Listen(td, 'dragover', (ev) => { ev.preventDefault(); });
          this.Listen(td, 'drop', (ev) => {
            ev.preventDefault();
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
            MoveRovingFocus(dayCellEls, pos, 7);
          } else if (ke.key === 'ArrowUp' && this.mode !== 'day') {
            ke.preventDefault();
            MoveRovingFocus(dayCellEls, pos, -7);
          }
        });
        dayCellEls.push(td);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }

    SetRovingTabIndex(dayCellEls, 0);
    SetRovingTabIndex(eventEls, 0);
    table.appendChild(tbody);
    root.appendChild(table);
  }

  private renderAgenda(
    doc: Document,
    root: HTMLElement,
    items: ReturnType<typeof CalendarPlacementEngine.BuildItems>,
  ): void {
    const visibleDays = CalendarPlacementEngine.GetVisibleDays('agenda', this.anchorDate);
    const groups = CalendarPlacementEngine.GroupItemsForAgenda(items, visibleDays);
    const list = CreateHtmlElement(doc, 'div', { role: 'list', 'aria-label': `${this.ariaLabel} agenda` });
    const eventEls: HTMLElement[] = [];
    for (const group of groups) {
      const section = CreateHtmlElement(doc, 'section', { 'data-date': FormatIsoDateLocal(group.Day) });
      section.appendChild(CreateHtmlElement(doc, 'h3', undefined, FormatIsoDateLocal(group.Day)));
      for (const item of group.Items) {
        const key = ResolveRecordKey(item.Record, this.keyField, eventEls.length);
        const titleField = this.config.titleField ?? 'Name';
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          role: 'listitem',
          'data-event-key': key,
        }, this.GetAllowedFieldText(item.Record, titleField, key));
        this.RegisterItemElement(key, btn);
        this.Listen(btn, 'click', () => this.SelectItems([key]));
        this.Listen(btn, 'keydown', (ev) => this.handleEventKeydown(ev as KeyboardEvent, key, eventEls, btn));
        eventEls.push(btn);
        section.appendChild(btn);
      }
      list.appendChild(section);
    }
    SetRovingTabIndex(eventEls, 0);
    root.appendChild(list);
  }

  private handleEventKeydown(ev: KeyboardEvent, evKey: string, eventEls: HTMLElement[], pill: HTMLElement): void {
    if (!this.keyboardNavigation) return;
    if (ev.currentTarget && ev.target && ev.target !== ev.currentTarget) return;
    if (ev.altKey) {
      if (ev.key === 'ArrowRight') { ev.preventDefault(); this.MoveEvent(evKey, 1); return; }
      if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.MoveEvent(evKey, -1); return; }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); this.MoveEvent(evKey, 7); return; }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); this.MoveEvent(evKey, -7); return; }
    }
    const pos = eventEls.indexOf(pill);
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); MoveRovingFocus(eventEls, pos, 1); }
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); MoveRovingFocus(eventEls, pos, -1); }
    else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.SelectItems([evKey]); }
  }

  private shiftAnchor(direction: 1 | -1): Date {
    if (this.mode === 'day') return AddDays(this.anchorDate, direction);
    if (this.mode === 'week') return AddDays(this.anchorDate, direction * 7);
    return new Date(this.anchorDate.getFullYear(), this.anchorDate.getMonth() + direction, 1);
  }
}
