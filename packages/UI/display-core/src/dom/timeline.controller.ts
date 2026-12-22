/**
 * Pure L1 Vanilla DOM Timeline Controller (`MJTimelineController`).
 * Wraps L0 `TimelineProjectionEngine` rendering chronological segmented feeds
 * with Today marker, zoom granularities, and keyboard reschedule (`Alt+ArrowLeft`/`Alt+ArrowRight`).
 */

import {
  TimelineProjectionEngine,
  type TimelineFeedProjection,
} from '../engines/timeline-projection.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { TimelineViewConfigSpec, TimelineZoomLevel } from '../types/display-config.js';
import { AddDays, BARE_DATE_PATTERN, FormatIsoDateLocal, ToCalendarDate } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterTimelineRescheduleEventArgs,
  BeforeTimelineRescheduleEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Persisted timeline state snapshot. */
export interface TimelineControllerState extends BaseDisplayControllerState<TimelineViewConfigSpec> {
  zoomLevel: TimelineZoomLevel; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Timeline controller event map. */
export interface TimelineEventMap extends BaseDisplayEventMap<TimelineControllerState> {
  BeforeTimelineReschedule: BeforeTimelineRescheduleEventArgs;
  AfterTimelineReschedule: AfterTimelineRescheduleEventArgs;
}

const ZOOM_SEQUENCE: readonly TimelineZoomLevel[] = ['day', 'week', 'month', 'quarter', 'year'];

const DEFAULT_TIMELINE_CONFIG: TimelineViewConfigSpec = {
  layoutMode: 'feed',
  dateFieldName: 'Date',
  segmentGrouping: 'month',
  sortOrder: 'asc',
  zoomLevel: 'month',
  showTodayMarker: true,
  allowDragReschedule: true,
};

/** Pure L1 vanilla DOM Timeline controller. */
export class MJTimelineController extends BaseDisplayController<
  TimelineViewConfigSpec,
  TimelineControllerState,
  TimelineEventMap
> {
  public readonly Modality = 'Timeline';
  private zoomLevel: TimelineZoomLevel;
  private lastProjection: TimelineFeedProjection | null = null;

  constructor(options: BaseDisplayControllerOptions<TimelineViewConfigSpec> = {}) {
    super(DEFAULT_TIMELINE_CONFIG, options);
    this.zoomLevel = this.config.zoomLevel ?? 'month';
    this.MountIfProvided(options.Container);
  }

  public get ZoomLevel(): TimelineZoomLevel {
    return this.zoomLevel;
  }

  public set ZoomLevel(value: TimelineZoomLevel) {
    this.zoomLevel = value;
    this.config = { ...this.config, zoomLevel: value };
    if (this.IsMounted) this.Refresh();
  }

  public get Projection(): TimelineFeedProjection | null {
    return this.lastProjection;
  }

  /** Reschedules a timeline record by `deltaDays`; cancelable via `BeforeTimelineReschedule`. */
  public RescheduleItem(itemKey: string, deltaDays: number): boolean {
    if (this.destroyed || !this.config.allowDragReschedule) return false;
    const dateField = this.config.dateFieldName ?? 'Date';
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), itemKey));
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const rawVal = rec[dateField];
    const meta = this.schema?.Fields.find((f) => f.Name.toLowerCase() === dateField.toLowerCase());
    const dateOnly = Boolean(
      meta?.IsDateOnly ||
      meta?.DataType === 'date' ||
      (typeof rawVal === 'string' && BARE_DATE_PATTERN.test(rawVal.trim())),
    );
    const prevDate = ToCalendarDate(rawVal, dateOnly);
    if (!prevDate) return false;
    const nextDate = AddDays(prevDate, deltaDays);

    const before = new BeforeTimelineRescheduleEventArgs(this, itemKey, prevDate, nextDate);
    if (!this.EmitBefore('BeforeTimelineReschedule', before)) return false;

    this.records[idx] = { ...rec, [dateField]: FormatIsoDateLocal(nextDate) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTimelineReschedule', new AfterTimelineRescheduleEventArgs(this, itemKey, prevDate, nextDate));
    this.Announce(`Rescheduled ${itemKey} to ${FormatIsoDateLocal(nextDate)}.`);
    return true;
  }

  public override ZoomIn(): void {
    const idx = ZOOM_SEQUENCE.indexOf(this.zoomLevel);
    if (idx > 0) this.ZoomLevel = ZOOM_SEQUENCE[idx - 1]!;
    super.ZoomIn();
  }

  public override ZoomOut(): void {
    const idx = ZOOM_SEQUENCE.indexOf(this.zoomLevel);
    if (idx >= 0 && idx < ZOOM_SEQUENCE.length - 1) this.ZoomLevel = ZOOM_SEQUENCE[idx + 1]!;
    super.ZoomOut();
  }

  public override GetState(): TimelineControllerState {
    return {
      ...super.GetState(),
      zoomLevel: this.zoomLevel,
    };
  }

  protected override OnConfigChange(): void {
    this.zoomLevel = this.config.zoomLevel ?? 'month';
  }

  protected override OnStateApply(state: Partial<TimelineControllerState>): void {
    if (state.zoomLevel) this.zoomLevel = state.zoomLevel;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = TimelineProjectionEngine.BuildFeed(
      records,
      {
        DateField: this.config.dateFieldName ?? 'Date',
        TitleField: this.schema?.TitleField ?? 'Name',
        ColorByField: this.config.colorByField,
        SortOrder: this.config.sortOrder,
        SegmentGrouping: this.config.segmentGrouping,
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
    this.lastProjection = projection;

    const feed = CreateHtmlElement(doc, 'div', {
      role: 'feed',
      'aria-label': this.ariaLabel,
      'data-mj-timeline': 'true',
      'data-zoom-level': this.zoomLevel,
    });

    if (projection.RestrictedByFls) {
      feed.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert' }, 'Timeline date field is restricted.'));
      content.appendChild(feed);
      return;
    }

    const itemEls: HTMLElement[] = [];
    for (const seg of projection.Segments) {
      const section = CreateHtmlElement(doc, 'section', { 'data-segment-key': seg.Key, 'aria-label': seg.Label });
      section.appendChild(CreateHtmlElement(doc, 'h3', undefined, seg.Label));
      const list = CreateHtmlElement(doc, 'ol', { role: 'list' });
      seg.Items.forEach((item, idx) => {
        const key = ResolveRecordKey(item.Record, this.keyField, idx);
        const li = CreateHtmlElement(doc, 'li', {
          role: 'article',
          'aria-selected': String(this.IsKeySelected(key)),
          'aria-label': `${item.Title} on ${FormatIsoDateLocal(item.Date)}`,
          'data-timeline-key': key,
        });
        this.RegisterItemElement(key, li);
        li.appendChild(CreateHtmlElement(doc, 'time', { datetime: FormatIsoDateLocal(item.Date) }, FormatIsoDateLocal(item.Date)));
        li.appendChild(CreateHtmlElement(doc, 'span', { 'data-mj-timeline-title': 'true' }, item.Title));
        this.Listen(li, 'click', () => this.SelectItems([key]));
        this.Listen(li, 'keydown', (ev) => {
          if (!this.keyboardNavigation) return;
          const ke = ev as KeyboardEvent;
          if (ShouldIgnoreItemKeydown(ke)) return;
          const pos = itemEls.indexOf(li);
          if (ke.altKey && ke.key === 'ArrowRight') { ke.preventDefault(); this.RescheduleItem(key, 1); }
          else if (ke.altKey && ke.key === 'ArrowLeft') { ke.preventDefault(); this.RescheduleItem(key, -1); }
          else if (ke.key === 'ArrowDown') { ke.preventDefault(); MoveRovingFocus(itemEls, pos, 1); }
          else if (ke.key === 'ArrowUp') { ke.preventDefault(); MoveRovingFocus(itemEls, pos, -1); }
          else if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); this.SelectItems([key]); }
        });
        itemEls.push(li);
        list.appendChild(li);
      });
      section.appendChild(list);
      feed.appendChild(section);
    }

    SetRovingTabIndex(itemEls, 0);
    content.appendChild(feed);
  }
}
