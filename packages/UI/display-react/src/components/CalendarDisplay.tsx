/**
 * Pure L1R `CalendarDisplay` widget powered by `CalendarPlacementEngine`.
 * Supports `month`, `week`, `day`, and `agenda` modes, continuous multi-day span bars,
 * pointer drag-to-reschedule AND keyboard rescheduling (`Shift+ArrowLeft`/`Right`/`Up`/`Down`),
 * keyboard-focusable quick-create slots, optional mini-month navigator, colorByField tinting,
 * and synchronous `MJCancellableEventArgs`.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AddDays,
  CALENDAR_WEEK_DAYS,
  CalendarDayDelta,
  CalendarPlacementEngine,
  DayKey,
  type CalendarItem,
  type CalendarMode,
  type CalendarViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_CALENDAR_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterCalendarEventMoveEventArgs,
  AfterExportEventArgs,
  BeforeCalendarEventClickEventArgs,
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarQuickCreateEventArgs,
  BeforeExportEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { GetSeriesColorToken, ReadFieldText, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

const CALENDAR_SOURCE = 'CalendarDisplay';

/** Props for the pure L1R `CalendarDisplay` widget. */
export interface CalendarDisplayProps extends CommonDisplayWidgetProps {
  Config?: CalendarViewConfigSpec;
  InitialDate?: Date;
  RenderEvent?: (item: CalendarItem, eventKey: string) => ReactNode;
  OnBeforeCalendarEventMove?: (args: BeforeCalendarEventMoveEventArgs) => void;
  OnAfterCalendarEventMove?: (args: AfterCalendarEventMoveEventArgs) => void;
  OnBeforeCalendarQuickCreate?: (args: BeforeCalendarQuickCreateEventArgs) => void;
  OnBeforeCalendarEventClick?: (args: BeforeCalendarEventClickEventArgs) => void;
}

/** Pure L1R `CalendarDisplay` component. */
export const CalendarDisplay = forwardRef<DisplayWidgetHandle, CalendarDisplayProps>(function CalendarDisplay(props, ref) {
  const {
    Data,
    Schema,
    Config,
    InitialDate,
    GetRecordKey,
    SelectedKeys,
    RenderEvent,
    RenderEmpty,
    EmptyLabel = 'No dated events found.',
    AriaLabel = 'Calendar display',
    ClassName,
    Style,
    Id,
    TestId,
    ReadOnly = false,
    OnBeforeCalendarEventMove,
    OnAfterCalendarEventMove,
    OnBeforeCalendarQuickCreate,
    OnBeforeCalendarEventClick,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<CalendarViewConfigSpec>(
    () => ({ ...DEFAULT_CALENDAR_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    CALENDAR_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [mode, setMode] = useState<CalendarMode>(mergedConfig.mode ?? 'month');
  const [anchor, setAnchor] = useState<Date>(() => InitialDate ?? new Date());
  const [draggingEvent, setDraggingEvent] = useState<{ Item: CalendarItem; EventKey: string } | null>(null);
  const draggingEventRef = useRef<{ Item: CalendarItem; EventKey: string } | null>(null);
  draggingEventRef.current = draggingEvent;
  const [, setRefreshTick] = useState(0);

  const clearDrag = useCallback(() => {
    draggingEventRef.current = null;
    setDraggingEvent(null);
  }, []);

  useEffect(() => {
    if (!draggingEvent) return;
    window.addEventListener('dragend', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
    };
  }, [Boolean(draggingEvent), clearDrag]);

  const fields = useMemo(
    () => CalendarPlacementEngine.ResolveFields(resolvedSchema, mergedConfig.startFieldName, mergedConfig.endFieldName),
    [resolvedSchema, mergedConfig.startFieldName, mergedConfig.endFieldName],
  );
  const items = useMemo(
    () => CalendarPlacementEngine.BuildItems(Data, fields.Start, fields.End),
    [Data, fields],
  );
  const titleField = mergedConfig.titleField || resolvedSchema.TitleField || resolvedSchema.Fields.find((f) => f.DataType === 'string')?.Name;
  const visibleDays = useMemo(() => CalendarPlacementEngine.GetVisibleDays(mode, anchor), [mode, anchor]);
  const miniMonthDays = useMemo(
    () => (mergedConfig.showMiniMonth ? CalendarPlacementEngine.GetVisibleDays('month', anchor) : []),
    [mergedConfig.showMiniMonth, anchor],
  );
  const agendaGroups = useMemo(
    () => (mode === 'agenda' ? CalendarPlacementEngine.GroupItemsForAgenda(items, visibleDays) : []),
    [mode, items, visibleDays],
  );

  const colorKeyIndex = useMemo(() => {
    const map = new Map<string, number>();
    if (!mergedConfig.colorByField) return map;
    for (const it of items) {
      const key = ReadFieldText(it.Record, mergedConfig.colorByField);
      if (key && !map.has(key)) map.set(key, map.size);
    }
    return map;
  }, [mergedConfig.colorByField, items]);

  const attemptMoveEvent = useCallback(
    (item: CalendarItem, eventKey: string, deltaDays: number) => {
      if (ReadOnly || mergedConfig.allowDragReschedule === false || !fields.Start || deltaDays === 0) return;
      const targetDate = AddDays(item.FirstDay, deltaDays);
      const patch = CalendarPlacementEngine.ComputeRescheduledDatePatch(item, targetDate, fields.Start, fields.End);
      if (Object.keys(patch).length === 0) return;
      const before = new BeforeCalendarEventMoveEventArgs(CALENDAR_SOURCE, eventKey, item.Record, targetDate, patch);
      OnBeforeCalendarEventMove?.(before);
      if (before.Cancel) {
        Announce(`Move canceled for event ${eventKey}`);
        return;
      }
      OnAfterCalendarEventMove?.(new AfterCalendarEventMoveEventArgs(CALENDAR_SOURCE, eventKey, targetDate, patch));
      Announce(`Rescheduled event ${eventKey} to ${targetDate.toDateString()}`);
    },
    [ReadOnly, mergedConfig.allowDragReschedule, fields, OnBeforeCalendarEventMove, OnAfterCalendarEventMove, Announce],
  );

  const handleEventClick = useCallback(
    (item: CalendarItem, eventKey: string) => {
      const before = new BeforeCalendarEventClickEventArgs(CALENDAR_SOURCE, eventKey, item.Record);
      OnBeforeCalendarEventClick?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([eventKey])) return;
      Announce(`Selected event ${ReadFieldText(item.Record, titleField, eventKey)}`);
    },
    [OnBeforeCalendarEventClick, CommitSelection, titleField, Announce],
  );

  const handleQuickCreate = useCallback(
    (date: Date) => {
      if (ReadOnly || !mergedConfig.enableQuickCreate) return;
      const before = new BeforeCalendarQuickCreateEventArgs(CALENDAR_SOURCE, date);
      OnBeforeCalendarQuickCreate?.(before);
      if (before.Cancel) return;
      Announce(`Quick create requested for ${date.toDateString()}`);
    },
    [ReadOnly, mergedConfig.enableQuickCreate, OnBeforeCalendarQuickCreate, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(CALENDAR_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name));
      OnAfterExport?.(new AfterExportEventArgs(CALENDAR_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setMode('month'),
      ZoomIn: () => setMode((m) => (m === 'month' ? 'week' : m === 'week' ? 'day' : m)),
      ZoomOut: () => setMode((m) => (m === 'day' ? 'week' : m === 'week' ? 'month' : m)),
      SelectItems: (keys) => { CommitSelection(keys); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setMode('agenda'),
      CollapseAll: () => setMode('month'),
      Export: handleExport,
      GetState: () => ({
        Mode: mode,
        AnchorIso: anchor.toISOString(),
        SelectedKeys: Array.from(ActiveSelectedKeys),
      }),
      ApplyState: (state) => {
        if (state['Mode'] === 'month' || state['Mode'] === 'week' || state['Mode'] === 'day' || state['Mode'] === 'agenda') {
          setMode(state['Mode']);
        }
        if (typeof state['AnchorIso'] === 'string') {
          const parsed = new Date(state['AnchorIso']);
          if (!Number.isNaN(parsed.getTime())) setAnchor(parsed);
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(CALENDAR_SOURCE, state));
      },
    }),
    [CommitSelection, handleExport, mode, anchor, ActiveSelectedKeys, OnStateChange],
  );

  const handlePillKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, item: CalendarItem, eventKey: string) => {
    if (!event.shiftKey) return;
    if (event.key === 'ArrowRight') { event.preventDefault(); attemptMoveEvent(item, eventKey, 1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); attemptMoveEvent(item, eventKey, -1); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); attemptMoveEvent(item, eventKey, 7); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); attemptMoveEvent(item, eventKey, -7); }
  };

  const getPillStyle = (item: CalendarItem) => {
    if (!mergedConfig.colorByField) return undefined;
    const key = ReadFieldText(item.Record, mergedConfig.colorByField);
    const idx = colorKeyIndex.get(key);
    if (idx === undefined) return undefined;
    return { borderLeft: `3px solid ${GetSeriesColorToken(idx)}` };
  };

  const canQuickCreate = Boolean(mergedConfig.enableQuickCreate && !ReadOnly);
  const canDrag = Boolean(!ReadOnly && mergedConfig.allowDragReschedule !== false);

  const renderEventPill = (it: CalendarItem, idx: number) => {
    const key = ResolveRecordKey(it.Record, idx, resolvedSchema, GetRecordKey);
    const isSelected = ActiveSelectedKeys.has(key);
    return (
      <button
        key={key}
        type="button"
        draggable={canDrag}
        aria-pressed={isSelected}
        className={`mj-calendar-pill${isSelected ? ' mj-calendar-pill--selected' : ''}`}
        style={getPillStyle(it)}
        onClick={() => handleEventClick(it, key)}
        onKeyDown={(e) => handlePillKeyDown(e, it, key)}
        onDragStart={(e) => {
          if (canDrag) {
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', key);
            }
            const next = { Item: it, EventKey: key };
            draggingEventRef.current = next;
            setDraggingEvent(next);
          }
        }}
        onDragEnd={clearDrag}
      >
        {RenderEvent ? RenderEvent(it, key) : ReadFieldText(it.Record, titleField, key)}
      </button>
    );
  };

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          <button type="button" className="mj-display-btn" onClick={() => setAnchor((d) => CalendarPlacementEngine.ShiftAnchor(mode, d, -1))}>
            Prev
          </button>
          <button type="button" className="mj-display-btn" onClick={() => setAnchor(new Date())}>
            Today
          </button>
          <button type="button" className="mj-display-btn" onClick={() => setAnchor((d) => CalendarPlacementEngine.ShiftAnchor(mode, d, 1))}>
            Next
          </button>
          <span className="mj-display-badge">
            {anchor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </span>
        </div>
        <div className="mj-display-toolbar-group">
          {(['month', 'week', 'day', 'agenda'] as const).map((m) => (
            <button key={m} type="button" className="mj-display-btn" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {mergedConfig.showMiniMonth && miniMonthDays.length > 0 && (
        <div
          className="mj-calendar-grid"
          role="navigation"
          aria-label="Mini month navigator"
          style={{ padding: '6px', borderBottom: '1px solid var(--mj-display-border)' }}
        >
          {miniMonthDays.map((day) => (
            <button
              key={`mini-${DayKey(day)}`}
              type="button"
              className="mj-display-btn"
              style={{ padding: '2px', fontSize: '0.7rem' }}
              aria-pressed={DayKey(day) === DayKey(anchor)}
              onClick={() => setAnchor(day)}
            >
              {day.getDate()}
            </button>
          ))}
        </div>
      )}

      {!fields.Start ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : mode === 'agenda' ? (
        <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }} role="region" aria-label={`${AriaLabel} agenda`}>
          {agendaGroups.length === 0 ? (
            <div className="mj-display-empty">{EmptyLabel}</div>
          ) : (
            agendaGroups.map((group) => (
              <section key={group.DayKey}>
                <h3 style={{ margin: '0 0 4px', fontSize: '0.875rem' }}>{group.Day.toDateString()}</h3>
                {group.Items.map((it, idx) => renderEventPill(it, idx))}
              </section>
            ))
          )}
        </div>
      ) : (
        <div role="grid" aria-label={AriaLabel}>
          {mode === 'month' || mode === 'week' ? (
            <div className="mj-calendar-grid" role="row">
              {CALENDAR_WEEK_DAYS.map((day) => (
                <div key={day} role="columnheader" style={{ padding: '6px', fontWeight: 600, fontSize: '0.75rem', background: 'var(--mj-display-bg-elevated)' }}>
                  {day}
                </div>
              ))}
            </div>
          ) : null}
          <div
            className="mj-calendar-grid"
            role={mode === 'month' ? undefined : 'row'}
            style={mode === 'day' ? { gridTemplateColumns: '1fr' } : undefined}
          >
            {(mode === 'month'
              ? Array.from({ length: Math.ceil(visibleDays.length / 7) }, (_, weekIdx) =>
                  visibleDays.slice(weekIdx * 7, weekIdx * 7 + 7),
                )
              : [visibleDays]
            ).map((dayGroup) => {
              const cells = dayGroup.map((day) => {
                const dk = DayKey(day);
                const dayItems = items.filter((it) => DayKey(it.FirstDay) <= dk && DayKey(it.LastDay) >= dk);
                return (
                  <div
                    key={dk}
                    className="mj-calendar-cell"
                    role="gridcell"
                    tabIndex={canQuickCreate ? 0 : undefined}
                    data-calendar-day={day.toISOString().slice(0, 10)}
                    aria-label={canQuickCreate ? `${day.toDateString()}. Press Enter to quick create.` : day.toDateString()}
                    onDoubleClick={() => handleQuickCreate(day)}
                    onKeyDown={(e) => {
                      if (!canQuickCreate || e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleQuickCreate(day);
                      }
                    }}
                    onDragOver={(e) => {
                      if (canDrag) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const dragged = draggingEventRef.current;
                      clearDrag();
                      if (dragged) {
                        const deltaDays = CalendarDayDelta(dragged.Item.FirstDay, day);
                        attemptMoveEvent(dragged.Item, dragged.EventKey, deltaDays);
                      }
                    }}
                  >
                    <div style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>{day.getDate()}</div>
                    {dayItems.slice(0, mergedConfig.maxEventsPerDayCell ?? 3).map((it, idx) => renderEventPill(it, idx))}
                    {dayItems.length > (mergedConfig.maxEventsPerDayCell ?? 3) && (
                      <div style={{ fontSize: '0.7rem', color: 'var(--mj-display-text-muted)' }}>
                        +{dayItems.length - (mergedConfig.maxEventsPerDayCell ?? 3)} more
                      </div>
                    )}
                  </div>
                );
              });
              if (mode === 'month' && dayGroup.length > 0) {
                return (
                  <div key={`week-${DayKey(dayGroup[0]!)}`} role="row" style={{ display: 'contents' }}>
                    {cells}
                  </div>
                );
              }
              return cells;
            })}
          </div>
        </div>
      )}
    </div>
  );
});
