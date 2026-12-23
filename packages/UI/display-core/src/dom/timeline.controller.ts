/**
 * Pure L1 Vanilla DOM Timeline Controller (`MJTimelineController`).
 * Wraps L0 `TimelineProjectionEngine` rendering polished chronological feeds
 * with continuous vertical/horizontal spine, collapsible date group pills,
 * Today indicator, alternating or single-sided event cards with expandable
 * details, sort/grouping/layout toolbar, slot hooks, and keyboard reschedule
 * (`Alt+ArrowLeft`/`Alt+ArrowRight`).
 */

import {
  TimelineProjectionEngine,
  type TimelineFeedItem,
  type TimelineFeedProjection,
  type TimelineFeedSegment,
} from '../engines/timeline-projection.engine.js';
import type { DisplayFieldValue, DisplayRecord } from '../types/dataset-schema.js';
import type { TimelineViewConfigSpec, TimelineZoomLevel } from '../types/display-config.js';
import {
  AddDays,
  BARE_DATE_PATTERN,
  DayKey,
  FormatIsoDateLocal,
  StartOfDay,
  ToCalendarDate,
} from '../utils/date-utils.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  NextA11yId,
  FormatPlainValue,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterItemActivateEventArgs,
  AfterStateApplyEventArgs,
  AfterTimelineRescheduleEventArgs,
  BeforeItemActivateEventArgs,
  BeforeTimelineRescheduleEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Extended timeline configuration supporting explicit field bindings and layout chrome. */
export interface TimelineControllerConfig extends TimelineViewConfigSpec {
  titleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  subtitleField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  dateField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  descriptionField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  bodyField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  colorField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  iconField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  groupByField?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  layout?: 'single' | 'alternating'; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showToolbar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsibleSegments?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  collapsibleCards?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Optional DOM mount slots for customizing timeline cards and group headers. */
export interface TimelineSlotHooks extends DisplaySlotHooks {
  RenderEventCard?: (container: HTMLElement, record: DisplayRecord, itemKey: string, date: Date) => void;
  RenderGroupHeader?: (container: HTMLElement, segmentKey: string, label: string, count: number) => void;
}

/** Constructor options for {@link MJTimelineController}. */
export interface MJTimelineControllerOptions extends BaseDisplayControllerOptions<TimelineControllerConfig> {
  Slots?: Partial<TimelineSlotHooks>;
}

/** Persisted timeline state snapshot. */
export interface TimelineControllerState extends BaseDisplayControllerState<TimelineControllerConfig> {
  zoomLevel: TimelineZoomLevel; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Timeline controller event map. */
export interface TimelineEventMap extends BaseDisplayEventMap<TimelineControllerState> {
  BeforeTimelineReschedule: BeforeTimelineRescheduleEventArgs;
  AfterTimelineReschedule: AfterTimelineRescheduleEventArgs;
}

const ZOOM_SEQUENCE: readonly TimelineZoomLevel[] = ['day', 'week', 'month', 'quarter', 'year'];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const LONG_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const YEAR_MONTH_RE = /^(\d{4})-(\d{2})$/;
const YEAR_QUARTER_RE = /^(\d{4})-Q([1-4])$/i;
const YEAR_WEEK_RE = /^(\d{4})-W(\d{2})$/i;
const CSS_VAR_RE = /^var\(--[a-zA-Z0-9-]+\)$/;
const FA_ICON_CLASS_RE = /^(?:fa-(?:solid|regular|light|thin|duotone|brands)\s+)?fa-[a-z0-9-]+(?:\s+fa-[a-z0-9-]+)*$/i;

const TITLE_CANDIDATE_FIELDS: readonly string[] = [
  'name', 'title', 'subject', 'label', 'headline', 'displayname', 'summary', 'eventname', 'activityname',
];
const SUBTITLE_CANDIDATE_FIELDS: readonly string[] = [
  'subtitle', 'category', 'type', 'status', 'stage', 'owner', 'author', 'assignee',
];
const DESCRIPTION_CANDIDATE_FIELDS: readonly string[] = [
  'description', 'body', 'details', 'notes', 'content', 'comments', 'message',
];
const DATE_CANDIDATE_FIELDS: readonly string[] = [
  'date', 'eventdate', 'startdate', 'createdat', '__mj_createdat', 'timestamp', 'occurredat', 'updatedat', 'duedate',
];

/** Semantic token palette cycled deterministically for category accents (zero hardcoded colors). */
const SEMANTIC_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
];

const MAX_DETAIL_META_FIELDS = 4; // Keeps expanded timeline detail cards crisp and scannable
const MAX_INLINE_VALUE_LEN = 120; // Prevents long text fields from overflowing metadata chips
const HOURS_PER_HALF_DAY = 12; // Standard 12-hour clock meridian conversion
const RELATIVE_DAY_OFFSET = 1; // Calendar day offset for Yesterday / Tomorrow labels
const FNV1A_OFFSET_BASIS = 2166136261; // Standard 32-bit FNV-1a hash offset basis for deterministic accents
const FNV1A_PRIME = 16777619; // Standard 32-bit FNV-1a prime multiplier

const DEFAULT_TIMELINE_CONFIG: TimelineControllerConfig = {
  layoutMode: 'feed',
  segmentGrouping: 'month',
  sortOrder: 'asc',
  zoomLevel: 'month',
  orientation: 'vertical',
  layout: 'alternating',
  showTodayMarker: true,
  allowDragReschedule: true,
  showToolbar: true,
  collapsibleSegments: true,
  collapsibleCards: true,
};

/** Pure L1 vanilla DOM Timeline controller. */
export class MJTimelineController extends BaseDisplayController<
  TimelineControllerConfig,
  TimelineControllerState,
  TimelineEventMap
> {
  public readonly Modality = 'Timeline';
  private readonly timelineSlots: Partial<TimelineSlotHooks>;
  private zoomLevel: TimelineZoomLevel;
  private lastProjection: TimelineFeedProjection | null = null;
  private collapsedSegments: Set<string> = new Set();
  private expandedCardKeys: Set<string> = new Set();

  constructor(options: MJTimelineControllerOptions = {}) {
    super(DEFAULT_TIMELINE_CONFIG, options);
    this.timelineSlots = { ...(options.Slots ?? {}) };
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

  /** Activates a timeline event item; cancelable via `BeforeItemActivate`. */
  public ActivateItem(itemKey: string): boolean {
    if (this.destroyed) return false;
    const rawRec = this.FindRecordByKey(itemKey);
    const safeRec = rawRec ? this.StripDeniedFields(rawRec) : null;
    const before = new BeforeItemActivateEventArgs(this, itemKey, safeRec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return false;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, itemKey, safeRec));
    return true;
  }

  /** Reschedules a timeline record by `deltaDays`; cancelable via `BeforeTimelineReschedule`. */
  public RescheduleItem(itemKey: string, deltaDays: number): boolean {
    if (this.destroyed || !this.config.allowDragReschedule) return false;
    const dateField = this.resolveDateField(this.records);
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), itemKey));
    if (idx < 0) return false;
    const rec = this.records[idx]!;
    const rawVal = this.readCaseInsensitiveField(rec, dateField);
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

    const targetKey = this.findRecordKeyCased(rec, dateField) ?? dateField;
    this.records[idx] = { ...rec, [targetKey]: FormatIsoDateLocal(nextDate) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterTimelineReschedule', new AfterTimelineRescheduleEventArgs(this, itemKey, prevDate, nextDate));
    this.Announce(`Rescheduled ${itemKey} to ${FormatIsoDateLocal(nextDate)}.`);
    return true;
  }

  /** Toggles collapse state of a timeline date/category group segment. */
  public ToggleSegment(segmentKey: string): void {
    if (this.destroyed) return;
    if (this.collapsedSegments.has(segmentKey)) {
      this.collapsedSegments.delete(segmentKey);
    } else {
      this.collapsedSegments.add(segmentKey);
    }
    if (this.IsMounted) this.Refresh();
  }

  /** Toggles expanded detail body for an event card. */
  public ToggleEventExpand(itemKey: string): void {
    if (this.destroyed) return;
    const norm = NormalizeIdKey(itemKey);
    if (this.expandedCardKeys.has(norm)) {
      this.expandedCardKeys.delete(norm);
    } else {
      this.expandedCardKeys.add(norm);
    }
    if (this.IsMounted) this.Refresh();
  }

  public override ExpandAll(): void {
    this.collapsedSegments.clear();
    if (this.lastProjection) {
      for (const seg of this.lastProjection.Segments) {
        for (let i = 0; i < seg.Items.length; i++) {
          const item = seg.Items[i]!;
          this.expandedCardKeys.add(NormalizeIdKey(ResolveRecordKey(item.Record, this.keyField, i)));
        }
      }
    }
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    this.expandedCardKeys.clear();
    if (this.lastProjection) {
      this.collapsedSegments = new Set(this.lastProjection.Segments.map((s) => s.Key));
    }
    super.CollapseAll();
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
    const dateField = this.resolveDateField(records);
    const titleField = this.resolveTitleField(records, dateField);
    const subtitleField = this.resolveOptionalField(
      this.config.subtitleField,
      'subtitle',
      SUBTITLE_CANDIDATE_FIELDS,
      records,
      new Set([dateField.toLowerCase(), (titleField ?? '').toLowerCase(), this.keyField.toLowerCase()]),
    );
    const descriptionField = this.resolveOptionalField(
      this.config.descriptionField ?? this.config.bodyField,
      'description',
      DESCRIPTION_CANDIDATE_FIELDS,
      records,
      new Set([
        dateField.toLowerCase(),
        (titleField ?? '').toLowerCase(),
        (subtitleField ?? '').toLowerCase(),
        this.keyField.toLowerCase(),
      ]),
    );
    const colorField = this.resolveExplicitField(this.config.colorField ?? this.config.colorByField, records);
    const iconField = this.resolveExplicitField(this.config.iconField, records);
    const groupByField = this.resolveExplicitField(this.config.groupByField, records);

    const baseProjection = TimelineProjectionEngine.BuildFeed(
      records,
      {
        DateField: dateField,
        TitleField: titleField ?? undefined,
        SubtitleField: subtitleField ?? undefined,
        ColorByField: colorField ?? undefined,
        SortOrder: this.config.sortOrder ?? 'asc',
        SegmentGrouping: groupByField ? 'none' : (this.config.segmentGrouping ?? 'month'),
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );

    const projection = groupByField
      ? this.regroupByField(baseProjection, groupByField)
      : baseProjection;
    this.lastProjection = projection;

    const orientation = this.config.orientation ?? 'vertical';
    const layout = this.config.layout ?? 'alternating';
    const grouping = this.config.segmentGrouping ?? 'month';
    const dateMeta = this.schema?.Fields.find((f) => f.Name.toLowerCase() === dateField.toLowerCase());
    const schemaDateOnly = Boolean(dateMeta?.IsDateOnly || dateMeta?.DataType === 'date');

    const shell = CreateHtmlElement(doc, 'div', {
      class: `mj-tl-shell mj-tl--${orientation} mj-tl--${layout}`,
      'data-orientation': orientation,
      'data-layout': layout,
    });

    if (this.config.showToolbar !== false) {
      shell.appendChild(this.renderToolbar(doc, projection.TotalItems, orientation, layout, grouping));
    }

    const feed = CreateHtmlElement(doc, 'div', {
      class: 'mj-tl-feed',
      role: 'group',
      'aria-label': this.ariaLabel,
      'data-mj-timeline': 'true',
      'data-zoom-level': this.zoomLevel,
    });

    if (projection.RestrictedByFls) {
      feed.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-tl-alert', role: 'alert' }, 'Timeline date field is restricted.'));
      shell.appendChild(feed);
      content.appendChild(shell);
      return;
    }

    if (projection.TotalItems === 0) {
      feed.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-tl-empty', role: 'status' }, this.emptyMessage));
      shell.appendChild(feed);
      content.appendChild(shell);
      return;
    }

    const todayKey = DayKey(StartOfDay(new Date()));
    const showToday = this.config.showTodayMarker !== false && !groupByField;
    let todayInserted = false;
    const sortAsc = (this.config.sortOrder ?? 'asc') === 'asc';
    const itemEls: HTMLElement[] = [];
    let globalIndex = 0;

    for (const seg of projection.Segments) {
      const isCollapsed = this.collapsedSegments.has(seg.Key);
      const displayLabel = groupByField ? seg.Label : this.formatSegmentLabel(seg.Key, grouping);
      const section = CreateHtmlElement(doc, 'section', {
        class: `mj-tl-segment${isCollapsed ? ' mj-tl-segment--collapsed' : ''}`,
        'data-segment-key': seg.Key,
        'aria-label': displayLabel,
      });

      if (grouping !== 'none' || Boolean(groupByField)) {
        const headerRow = CreateHtmlElement(doc, 'div', { class: 'mj-tl-segment-header-wrap' });
        if (this.timelineSlots.RenderGroupHeader) {
          this.timelineSlots.RenderGroupHeader(headerRow, seg.Key, displayLabel, seg.Items.length);
        } else {
          const collapsible = this.config.collapsibleSegments !== false;
          const headerBtn = CreateHtmlElement(doc, 'button', {
            type: 'button',
            class: 'mj-tl-segment-pill',
            'aria-expanded': String(!isCollapsed),
            'data-mj-segment-toggle': seg.Key,
          });
          if (collapsible) {
            const chev = CreateHtmlElement(doc, 'i', {
              class: `fa-solid ${isCollapsed ? 'fa-chevron-right' : 'fa-chevron-down'} mj-tl-segment-chevron`,
              'aria-hidden': 'true',
            });
            headerBtn.appendChild(chev);
            this.Listen(headerBtn, 'click', () => this.ToggleSegment(seg.Key));
          }
          headerBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-segment-label' }, displayLabel));
          headerBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-segment-count' }, String(seg.Items.length)));
          headerRow.appendChild(headerBtn);
        }
        section.appendChild(headerRow);
      }

      if (!isCollapsed) {
        const list = CreateHtmlElement(doc, 'ol', {
          class: 'mj-tl-axis',
          role: 'list',
        });

        seg.Items.forEach((item) => {
          const itemDayKey = DayKey(item.Date);
          if (showToday && !todayInserted) {
            const shouldInsertBefore = sortAsc ? itemDayKey >= todayKey : itemDayKey <= todayKey;
            if (shouldInsertBefore && globalIndex > 0) {
              list.appendChild(this.renderTodayMarker(doc));
              todayInserted = true;
            }
          }

          const key = ResolveRecordKey(item.Record, this.keyField, globalIndex);
          const resolvedTitle = this.resolveItemTitle(item, titleField, dateField, key);
          const resolvedSubtitle = subtitleField ? this.readCleanFieldText(item.Record, subtitleField) : (item.Subtitle ?? '');
          const resolvedDesc = descriptionField ? this.readCleanFieldText(item.Record, descriptionField) : '';
          const accent = this.resolveAccentColor(item.Record, colorField, item.ColorKey);
          const iconClass = this.resolveIconClass(item.Record, iconField);
          const rawDateVal = this.readCaseInsensitiveField(item.Record, dateField);
          const isDateOnly = schemaDateOnly || (typeof rawDateVal === 'string' && BARE_DATE_PATTERN.test(rawDateVal.trim()));
          const formattedDate = this.formatHumanDate(item.Date, isDateOnly);
          const isOdd = globalIndex % 2 === 1;
          const isSelected = this.IsKeySelected(key);
          const isExpanded = this.expandedCardKeys.has(NormalizeIdKey(key));
          const detailMeta = this.collectDetailMetadata(
            item.Record,
            new Set([
              this.keyField.toLowerCase(),
              dateField.toLowerCase(),
              (titleField ?? '').toLowerCase(),
              (subtitleField ?? '').toLowerCase(),
              (descriptionField ?? '').toLowerCase(),
              (colorField ?? '').toLowerCase(),
              (iconField ?? '').toLowerCase(),
            ]),
          );
          const hasExpandableBody = resolvedDesc.length > 0 || detailMeta.length > 0;

          const liClasses = [
            'mj-tl-event',
            isOdd ? 'mj-tl-event--odd' : 'mj-tl-event--even',
            isSelected ? 'mj-tl-event--selected' : '',
            isExpanded ? 'mj-tl-event--expanded' : '',
          ].filter(Boolean).join(' ');

          const li = CreateHtmlElement(doc, 'li', {
            class: liClasses,
            role: 'listitem',
            'data-selected': String(isSelected),
          });
          const article = CreateHtmlElement(doc, 'article', {
            class: 'mj-tl-article',
            'aria-label': `${formattedDate}: ${resolvedTitle}${resolvedSubtitle ? `, ${resolvedSubtitle}` : ''}`,
            ...(isSelected ? { 'aria-current': 'true' } : {}),
            'data-timeline-key': key,
            'data-timeline-article': key,
          });
          li.appendChild(article);
          this.RegisterItemElement(key, article);

          // Circular marker node on the spine
          const marker = CreateHtmlElement(doc, 'div', {
            class: 'mj-tl-marker',
            'aria-hidden': 'true',
          });
          marker.style.setProperty('--mj-tl-item-accent', accent);
          marker.appendChild(CreateHtmlElement(doc, 'i', { class: `${iconClass} mj-tl-marker-icon` }));
          article.appendChild(marker);

          // Opposite-side date callout (visible in alternating vertical mode)
          if (layout === 'alternating' && orientation === 'vertical') {
            const sideDate = CreateHtmlElement(doc, 'div', { class: 'mj-tl-side-date' }, formattedDate);
            article.appendChild(sideDate);
          }

          // Event card
          const card = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card' });
          card.style.setProperty('--mj-tl-item-accent', accent);

          if (this.timelineSlots.RenderEventCard) {
            this.timelineSlots.RenderEventCard(card, this.StripDeniedFields(item.Record), key, item.Date);
          } else {
            const cardHeader = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-header' });
            const titleBlock = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-titles' });

            const topMeta = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-top-meta' });
            const timeEl = CreateHtmlElement(
              doc,
              'time',
              { class: 'mj-tl-card-date', datetime: FormatIsoDateLocal(item.Date) },
              formattedDate,
            );
            topMeta.appendChild(timeEl);

            if (item.ColorKey) {
              const catPill = CreateHtmlElement(doc, 'span', { class: 'mj-tl-category-pill' }, item.ColorKey);
              catPill.style.setProperty('--mj-tl-item-accent', accent);
              topMeta.appendChild(catPill);
            }
            titleBlock.appendChild(topMeta);

            titleBlock.appendChild(
              CreateHtmlElement(doc, 'span', { class: 'mj-tl-card-title', 'data-mj-timeline-title': 'true' }, resolvedTitle),
            );

            if (resolvedSubtitle) {
              titleBlock.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-card-subtitle' }, resolvedSubtitle));
            }
            cardHeader.appendChild(titleBlock);

            if (hasExpandableBody && this.config.collapsibleCards !== false) {
              const toggleBtn = CreateHtmlElement(doc, 'button', {
                type: 'button',
                class: 'mj-tl-card-toggle',
                'aria-expanded': String(isExpanded),
                'aria-label': isExpanded ? `Collapse details for ${resolvedTitle}` : `Expand details for ${resolvedTitle}`,
                'data-mj-expand-btn': key,
              });
              toggleBtn.appendChild(CreateHtmlElement(doc, 'i', {
                class: `fa-solid ${isExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}`,
                'aria-hidden': 'true',
              }));
              this.Listen(toggleBtn, 'click', (ev) => {
                ev.stopPropagation();
                this.ToggleEventExpand(key);
              });
              cardHeader.appendChild(toggleBtn);
            }

            card.appendChild(cardHeader);

            if (hasExpandableBody && (isExpanded || this.config.collapsibleCards === false)) {
              const body = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-body' });
              if (resolvedDesc) {
                body.appendChild(CreateHtmlElement(doc, 'p', { class: 'mj-tl-card-description' }, resolvedDesc));
              }
              if (detailMeta.length > 0) {
                const fieldsWrap = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-fields' });
                for (const metaPair of detailMeta) {
                  const chip = CreateHtmlElement(doc, 'div', { class: 'mj-tl-card-field' });
                  chip.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-card-field-label' }, `${metaPair.Label}:`));
                  chip.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-card-field-value' }, metaPair.Value));
                  fieldsWrap.appendChild(chip);
                }
                body.appendChild(fieldsWrap);
              }
              card.appendChild(body);
            } else if (resolvedDesc && this.config.collapsibleCards !== false) {
              const preview = CreateHtmlElement(doc, 'p', { class: 'mj-tl-card-preview' }, resolvedDesc);
              card.appendChild(preview);
            }
          }

          article.appendChild(card);

          this.Listen(li, 'click', () => {
            this.SelectItems([key]);
          });
          this.Listen(li, 'dblclick', () => {
            this.ActivateItem(key);
          });
          this.Listen(article, 'keydown', (ev) => {
            if (!this.keyboardNavigation) return;
            const ke = ev as KeyboardEvent;
            if (ShouldIgnoreItemKeydown(ke)) return;
            const pos = itemEls.indexOf(article);
            if (ke.altKey && ke.key === 'ArrowRight') {
              ke.preventDefault();
              this.RescheduleItem(key, 1);
            } else if (ke.altKey && ke.key === 'ArrowLeft') {
              ke.preventDefault();
              this.RescheduleItem(key, -1);
            } else if (ke.key === 'ArrowDown' || (orientation === 'horizontal' && ke.key === 'ArrowRight')) {
              ke.preventDefault();
              MoveRovingFocus(itemEls, pos, 1);
            } else if (ke.key === 'ArrowUp' || (orientation === 'horizontal' && ke.key === 'ArrowLeft')) {
              ke.preventDefault();
              MoveRovingFocus(itemEls, pos, -1);
            } else if (ke.key === 'Enter') {
              ke.preventDefault();
              this.SelectItems([key]);
              this.ActivateItem(key);
            } else if (ke.key === ' ') {
              ke.preventDefault();
              this.SelectItems([key]);
            }
          });

          itemEls.push(article);
          list.appendChild(li);
          globalIndex++;
        });

        section.appendChild(list);
      }

      feed.appendChild(section);
    }

    SetRovingTabIndex(itemEls, 0);
    shell.appendChild(feed);
    content.appendChild(shell);
  }

  private renderToolbar(
    doc: Document,
    totalItems: number,
    orientation: 'vertical' | 'horizontal',
    layout: 'single' | 'alternating',
    grouping: 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year',
  ): HTMLElement {
    const bar = CreateHtmlElement(doc, 'div', {
      class: 'mj-tl-toolbar',
      role: 'toolbar',
      'aria-label': 'Timeline controls',
    });

    const summary = CreateHtmlElement(
      doc,
      'span',
      { class: 'mj-tl-toolbar-summary' },
      `${totalItems} ${totalItems === 1 ? 'event' : 'events'}`,
    );
    bar.appendChild(summary);

    const controls = CreateHtmlElement(doc, 'div', { class: 'mj-tl-toolbar-controls' });

    // Sort order toggle
    const sortAsc = (this.config.sortOrder ?? 'asc') === 'asc';
    const sortBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-tl-tool-btn',
      'data-mj-timeline-sort': sortAsc ? 'asc' : 'desc',
      title: sortAsc ? 'Oldest first (click for newest first)' : 'Newest first (click for oldest first)',
    });
    sortBtn.appendChild(CreateHtmlElement(doc, 'i', {
      class: `fa-solid ${sortAsc ? 'fa-arrow-up-short-wide' : 'fa-arrow-down-wide-short'}`,
      'aria-hidden': 'true',
    }));
    sortBtn.appendChild(CreateHtmlElement(doc, 'span', undefined, sortAsc ? 'Oldest' : 'Newest'));
    this.Listen(sortBtn, 'click', () => {
      this.config = { ...this.config, sortOrder: sortAsc ? 'desc' : 'asc' };
      this.Refresh();
      this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs(this, this.GetState()));
    });
    controls.appendChild(sortBtn);

    // Grouping select
    if (!this.config.groupByField) {
      const groupSelect = CreateHtmlElement(doc, 'select', {
        class: 'mj-tl-tool-select',
        'aria-label': 'Timeline grouping',
        'data-mj-timeline-grouping': grouping,
      });
      const opts: Array<{ Value: TimelineControllerConfig['segmentGrouping']; Label: string }> = [
        { Value: 'month', Label: 'By Month' },
        { Value: 'quarter', Label: 'By Quarter' },
        { Value: 'year', Label: 'By Year' },
        { Value: 'week', Label: 'By Week' },
        { Value: 'day', Label: 'By Day' },
        { Value: 'none', Label: 'Flat' },
      ];
      for (const opt of opts) {
        const optionEl = CreateHtmlElement(doc, 'option', { value: opt.Value ?? 'month' }, opt.Label);
        if (opt.Value === grouping) optionEl.selected = true;
        groupSelect.appendChild(optionEl);
      }
      this.Listen(groupSelect, 'change', () => {
        const nextVal = groupSelect.value as TimelineControllerConfig['segmentGrouping'];
        this.collapsedSegments.clear();
        this.config = { ...this.config, segmentGrouping: nextVal };
        this.Refresh();
        this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs(this, this.GetState()));
      });
      controls.appendChild(groupSelect);
    }

    // Layout mode toggle group
    const layoutGroup = CreateHtmlElement(doc, 'div', { class: 'mj-tl-segmented', role: 'group', 'aria-label': 'Timeline layout' });
    const modes: Array<{ Key: string; Label: string; Active: boolean; Apply: () => void }> = [
      {
        Key: 'single',
        Label: 'Feed',
        Active: orientation === 'vertical' && layout === 'single',
        Apply: () => { this.config = { ...this.config, orientation: 'vertical', layout: 'single' }; this.Refresh(); this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs(this, this.GetState())); },
      },
      {
        Key: 'alternating',
        Label: 'Split',
        Active: orientation === 'vertical' && layout === 'alternating',
        Apply: () => { this.config = { ...this.config, orientation: 'vertical', layout: 'alternating' }; this.Refresh(); this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs(this, this.GetState())); },
      },
      {
        Key: 'horizontal',
        Label: 'Horizontal',
        Active: orientation === 'horizontal',
        Apply: () => { this.config = { ...this.config, orientation: 'horizontal' }; this.Refresh(); this.EmitAfter('AfterStateApply', new AfterStateApplyEventArgs(this, this.GetState())); },
      },
    ];
    for (const m of modes) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-tl-seg-btn${m.Active ? ' is-active' : ''}`,
        'aria-pressed': String(m.Active),
        'data-mj-timeline-mode': m.Key,
      }, m.Label);
      this.Listen(btn, 'click', m.Apply);
      layoutGroup.appendChild(btn);
    }
    controls.appendChild(layoutGroup);

    bar.appendChild(controls);
    return bar;
  }

  private renderTodayMarker(doc: Document): HTMLElement {
    const markerRow = CreateHtmlElement(doc, 'li', {
      class: 'mj-tl-today-row',
      role: 'separator',
      'aria-label': 'Today',
      'data-mj-timeline-today': 'true',
    });
    markerRow.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-today-pill' }, 'Today'));
    markerRow.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tl-today-line', 'aria-hidden': 'true' }));
    return markerRow;
  }

  private regroupByField(base: TimelineFeedProjection, groupByField: string): TimelineFeedProjection {
    if (base.RestrictedByFls) return base;
    const allItems: TimelineFeedItem[] = [];
    for (const seg of base.Segments) {
      allItems.push(...seg.Items);
    }
    const groups = new Map<string, TimelineFeedItem[]>();
    for (const item of allItems) {
      const val = this.readCleanFieldText(item.Record, groupByField) || 'Unassigned';
      let bucket = groups.get(val);
      if (!bucket) {
        bucket = [];
        groups.set(val, bucket);
      }
      bucket.push(item);
    }
    const segments: TimelineFeedSegment[] = Array.from(groups.entries()).map(([key, items]) => ({
      Key: key,
      Label: key,
      Items: items,
    }));
    return {
      Segments: segments,
      TotalItems: allItems.length,
      RestrictedByFls: false,
    };
  }

  private resolveDateField(records: readonly DisplayRecord[]): string {
    const explicitCandidates = [this.config.dateField?.trim(), this.config.dateFieldName?.trim()].filter((v): v is string => Boolean(v));
    for (const cand of explicitCandidates) {
      const matched = this.matchSchemaOrRecordField(cand, records);
      if (matched) return matched;
    }
    if (explicitCandidates.length > 0) {
      return explicitCandidates[0]!;
    }
    const schemaDate = this.schema?.Fields.find(
      (f) => !this.IsFieldDenied(f.Name) && (f.SemanticRole === 'start-date' || f.DataType === 'date' || f.DataType === 'datetime'),
    );
    if (schemaDate) return schemaDate.Name;
    const fromRecords = this.findCandidateField(DATE_CANDIDATE_FIELDS, records, new Set());
    return fromRecords ?? 'Date';
  }

  private resolveTitleField(records: readonly DisplayRecord[], dateField: string): string | null {
    const explicit = this.config.titleField?.trim();
    if (explicit && !this.IsFieldDenied(explicit)) {
      return this.matchSchemaOrRecordField(explicit, records) ?? explicit;
    }
    if (this.schema?.TitleField && !this.IsFieldDenied(this.schema.TitleField)) {
      return this.matchSchemaOrRecordField(this.schema.TitleField, records) ?? this.schema.TitleField;
    }
    const roleTitle = this.schema?.Fields.find((f) => !this.IsFieldDenied(f.Name) && f.SemanticRole === 'title');
    if (roleTitle) return roleTitle.Name;

    const exclude = new Set([dateField.toLowerCase(), this.keyField.toLowerCase()]);
    const candidate = this.findCandidateField(TITLE_CANDIDATE_FIELDS, records, exclude);
    if (candidate) return candidate;

    if (this.schema) {
      for (const f of this.schema.Fields) {
        if (this.IsFieldDenied(f.Name) || f.IsKey || exclude.has(f.Name.toLowerCase())) continue;
        if (f.DataType === 'string') return f.Name;
      }
    }
    const sample = records[0];
    if (sample) {
      for (const [k, v] of Object.entries(sample)) {
        if (this.IsFieldDenied(k) || exclude.has(k.toLowerCase())) continue;
        if (typeof v === 'string' && v.trim().length > 0 && !ISO_TIMESTAMP_RE.test(v.trim())) {
          return k;
        }
      }
    }
    return null;
  }

  private resolveOptionalField(
    explicit: string | undefined,
    semanticRole: string,
    candidates: readonly string[],
    records: readonly DisplayRecord[],
    excludeLower: ReadonlySet<string>,
  ): string | null {
    const trimmed = explicit?.trim();
    if (trimmed) {
      if (this.IsFieldDenied(trimmed)) return null;
      return this.matchSchemaOrRecordField(trimmed, records) ?? trimmed;
    }
    const byRole = this.schema?.Fields.find(
      (f) => !this.IsFieldDenied(f.Name) && !excludeLower.has(f.Name.toLowerCase()) && f.SemanticRole === semanticRole,
    );
    if (byRole) return byRole.Name;
    return this.findCandidateField(candidates, records, excludeLower);
  }

  private resolveExplicitField(explicit: string | undefined, records: readonly DisplayRecord[]): string | null {
    const trimmed = explicit?.trim();
    if (!trimmed || this.IsFieldDenied(trimmed)) return null;
    return this.matchSchemaOrRecordField(trimmed, records) ?? trimmed;
  }

  private matchSchemaOrRecordField(name: string, records: readonly DisplayRecord[]): string | null {
    const lower = name.toLowerCase();
    const schemaMatch = this.schema?.Fields.find((f) => f.Name.toLowerCase() === lower);
    if (schemaMatch) return schemaMatch.Name;
    const sample = records[0];
    if (sample) {
      const recKey = Object.keys(sample).find((k) => k.toLowerCase() === lower);
      if (recKey) return recKey;
    }
    return null;
  }

  private findCandidateField(
    candidates: readonly string[],
    records: readonly DisplayRecord[],
    excludeLower: ReadonlySet<string>,
  ): string | null {
    const available = new Map<string, string>();
    if (this.schema) {
      for (const f of this.schema.Fields) {
        if (!this.IsFieldDenied(f.Name) && !excludeLower.has(f.Name.toLowerCase())) {
          available.set(f.Name.toLowerCase(), f.Name);
        }
      }
    }
    const sample = records[0];
    if (sample) {
      for (const k of Object.keys(sample)) {
        const lower = k.toLowerCase();
        if (!this.IsFieldDenied(k) && !excludeLower.has(lower) && !available.has(lower)) {
          available.set(lower, k);
        }
      }
    }
    for (const cand of candidates) {
      const hit = available.get(cand);
      if (hit) return hit;
    }
    return null;
  }

  private resolveItemTitle(
    item: TimelineFeedItem,
    titleField: string | null,
    dateField: string,
    fallbackKey: string,
  ): string {
    if (titleField) {
      const text = this.readCleanFieldText(item.Record, titleField);
      if (text && !ISO_TIMESTAMP_RE.test(text)) return text;
    }
    const exclude = new Set([dateField.toLowerCase(), this.keyField.toLowerCase()]);
    for (const cand of TITLE_CANDIDATE_FIELDS) {
      for (const [k, v] of Object.entries(item.Record)) {
        if (k.toLowerCase() === cand && !this.IsFieldDenied(k) && !exclude.has(k.toLowerCase())) {
          const text = this.formatCleanValue(v);
          if (text && !ISO_TIMESTAMP_RE.test(text)) return text;
        }
      }
    }
    if (item.Title && item.Title !== 'Event' && !ISO_TIMESTAMP_RE.test(item.Title)) {
      return item.Title;
    }
    for (const [k, v] of Object.entries(item.Record)) {
      if (this.IsFieldDenied(k) || exclude.has(k.toLowerCase())) continue;
      if (typeof v === 'string' && v.trim().length > 0 && !ISO_TIMESTAMP_RE.test(v.trim())) {
        return v.trim();
      }
    }
    return fallbackKey;
  }

  private readCaseInsensitiveField(rec: DisplayRecord, fieldName: string): DisplayFieldValue {
    if (this.IsFieldDenied(fieldName)) return undefined;
    if (Object.prototype.hasOwnProperty.call(rec, fieldName)) return rec[fieldName];
    const lower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
      if (k.toLowerCase() === lower) return v;
    }
    return undefined;
  }

  private findRecordKeyCased(rec: DisplayRecord, fieldName: string): string | null {
    if (Object.prototype.hasOwnProperty.call(rec, fieldName)) return fieldName;
    const lower = fieldName.toLowerCase();
    return Object.keys(rec).find((k) => k.toLowerCase() === lower) ?? null;
  }

  private readCleanFieldText(rec: DisplayRecord, fieldName: string): string {
    const raw = this.readCaseInsensitiveField(rec, fieldName);
    return this.formatCleanValue(raw);
  }

  private formatCleanValue(raw: DisplayFieldValue): string {
    if (raw === null || raw === undefined) return '';
    if (raw instanceof Date) {
      return Number.isNaN(raw.getTime()) ? '' : this.formatHumanDate(raw, false);
    }
    if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw.toLocaleString() : '';
    const text = FormatPlainValue(raw).trim();
    if (!text) return '';
    if (ISO_TIMESTAMP_RE.test(text)) {
      const dateOnly = BARE_DATE_PATTERN.test(text);
      const parsed = ToCalendarDate(text, dateOnly);
      if (parsed) return this.formatHumanDate(parsed, dateOnly);
    }
    return text;
  }

  private formatHumanDate(date: Date, dateOnly: boolean): string {
    const today = StartOfDay(new Date());
    const targetDay = StartOfDay(date);
    const todayNum = DayKey(today);
    const targetNum = DayKey(targetDay);
    const yesterdayNum = DayKey(AddDays(today, -RELATIVE_DAY_OFFSET));
    const tomorrowNum = DayKey(AddDays(today, RELATIVE_DAY_OFFSET));

    let datePart: string;
    if (targetNum === todayNum) {
      datePart = 'Today';
    } else if (targetNum === yesterdayNum) {
      datePart = 'Yesterday';
    } else if (targetNum === tomorrowNum) {
      datePart = 'Tomorrow';
    } else {
      datePart = `${SHORT_MONTHS[date.getMonth()] ?? 'Jan'} ${date.getDate()}, ${date.getFullYear()}`;
    }

    if (!dateOnly) {
      const h = date.getHours();
      const m = date.getMinutes();
      if (h !== 0 || m !== 0) {
        const meridiem = h >= HOURS_PER_HALF_DAY ? 'PM' : 'AM';
        const h12 = h % HOURS_PER_HALF_DAY || HOURS_PER_HALF_DAY;
        const mm = String(m).padStart(2, '0');
        return `${datePart} · ${h12}:${mm} ${meridiem}`;
      }
    }
    return datePart;
  }

  private formatSegmentLabel(
    segKey: string,
    grouping: 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year',
  ): string {
    if (grouping === 'none') return 'All Events';
    const ym = YEAR_MONTH_RE.exec(segKey);
    if (ym) {
      const monthIdx = Number(ym[2]) - 1;
      const monthName = LONG_MONTHS[monthIdx];
      if (monthName) return `${monthName} ${ym[1]}`;
    }
    const yq = YEAR_QUARTER_RE.exec(segKey);
    if (yq) return `Q${yq[2]} ${yq[1]}`;
    const yw = YEAR_WEEK_RE.exec(segKey);
    if (yw) return `Week ${Number(yw[2])}, ${yw[1]}`;
    if (BARE_DATE_PATTERN.test(segKey)) {
      const parsed = ToCalendarDate(segKey, true);
      if (parsed) return this.formatHumanDate(parsed, true);
    }
    return segKey;
  }

  private resolveAccentColor(rec: DisplayRecord, colorField: string | null, colorKey: string | null): string {
    if (colorField) {
      const raw = this.readCaseInsensitiveField(rec, colorField);
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text && CSS_VAR_RE.test(text)) return text;
      const seed = text || colorKey || '';
      if (seed) return this.hashToSemanticAccent(seed);
    }
    if (colorKey) return this.hashToSemanticAccent(colorKey);
    return SEMANTIC_ACCENT_TOKENS[0]!;
  }

  private hashToSemanticAccent(seed: string): string {
    let hash = FNV1A_OFFSET_BASIS;
    const normalized = seed.toLowerCase();
    for (let i = 0; i < normalized.length; i++) {
      hash ^= normalized.charCodeAt(i);
      hash = Math.imul(hash, FNV1A_PRIME);
    }
    const idx = Math.abs(hash) % SEMANTIC_ACCENT_TOKENS.length;
    return SEMANTIC_ACCENT_TOKENS[idx]!;
  }

  private resolveIconClass(rec: DisplayRecord, iconField: string | null): string {
    if (iconField) {
      const raw = this.readCaseInsensitiveField(rec, iconField);
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (FA_ICON_CLASS_RE.test(trimmed)) {
          return trimmed.includes(' ') ? trimmed : `fa-solid ${trimmed}`;
        }
      }
    }
    return 'fa-solid fa-circle-dot';
  }

  private collectDetailMetadata(
    rec: DisplayRecord,
    skipFieldsLower: ReadonlySet<string>,
  ): Array<{ Label: string; Value: string }> {
    const pairs: Array<{ Label: string; Value: string }> = [];
    const schemaFields = this.schema?.Fields ?? [];
    const displayMap = new Map<string, string>();
    for (const f of schemaFields) {
      displayMap.set(f.Name.toLowerCase(), f.DisplayName || f.Name);
    }

    for (const [key, val] of Object.entries(rec)) {
      if (pairs.length >= MAX_DETAIL_META_FIELDS) break;
      const lower = key.toLowerCase();
      if (skipFieldsLower.has(lower) || this.IsFieldDenied(key) || lower.startsWith('__mj_')) continue;
      if (val === null || val === undefined || val === '') continue;
      const formatted = this.formatCleanValue(val);
      if (!formatted) continue;
      const clipped = formatted.length > MAX_INLINE_VALUE_LEN
        ? `${formatted.slice(0, MAX_INLINE_VALUE_LEN - 1)}…`
        : formatted;
      pairs.push({
        Label: displayMap.get(lower) ?? key,
        Value: clipped,
      });
    }
    return pairs;
  }
}
