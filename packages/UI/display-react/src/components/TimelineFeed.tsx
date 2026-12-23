/**
 * Pure L1R `TimelineFeed` widget powered by `TimelineProjectionEngine`.
 * Supports vertical/horizontal chronological segments, zoom-driven grouping granularity,
 * Today reference marker, swimlanes, progress bars, end-date spans, custom item render slot,
 * keyboard navigation, and synchronous cancelable events.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useState, type ReactNode } from 'react';
import {
  TimelineProjectionEngine,
  type TimelineFeedItem,
  type TimelineViewConfigSpec,
  type TimelineZoomLevel,
} from '@memberjunction/display-core';
import { DEFAULT_TIMELINE_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterTimelineItemClickEventArgs,
  BeforeExportEventArgs,
  BeforeTimelineItemClickEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  ClampNumber,
  ReadFieldText,
  ReadFieldValue,
  ResolveDatasetSchema,
  ResolveRecordKey,
  ToFiniteNumber,
} from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

const TIMELINE_SOURCE = 'TimelineFeed';
const ZOOM_ORDER: readonly TimelineZoomLevel[] = ['day', 'week', 'month', 'quarter', 'year'];

/** Props for the pure L1R `TimelineFeed` widget. */
export interface TimelineFeedProps extends CommonDisplayWidgetProps {
  Config?: TimelineViewConfigSpec;
  RenderItem?: (item: TimelineFeedItem, itemKey: string) => ReactNode;
  OnBeforeTimelineItemClick?: (args: BeforeTimelineItemClickEventArgs) => void;
  OnAfterTimelineItemClick?: (args: AfterTimelineItemClickEventArgs) => void;
}

/** Pure L1R `TimelineFeed` component. */
export const TimelineFeed = forwardRef<DisplayWidgetHandle, TimelineFeedProps>(function TimelineFeed(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
    SelectedKeys,
    RenderItem,
    RenderEmpty,
    EmptyLabel = 'No timeline events to display.',
    AriaLabel = 'Timeline feed',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeTimelineItemClick,
    OnAfterTimelineItemClick,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<TimelineViewConfigSpec>(
    () => ({ ...DEFAULT_TIMELINE_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    TIMELINE_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [zoomLevel, setZoomLevel] = useState<TimelineZoomLevel>(mergedConfig.zoomLevel ?? 'month');
  const [hasZoomed, setHasZoomed] = useState(false);
  const [collapsedSegments, setCollapsedSegments] = useState<Set<string>>(() => new Set());
  const [, setRefreshTick] = useState(0);

  const dateField = useMemo(() => {
    if (mergedConfig.dateFieldName) return mergedConfig.dateFieldName;
    const hit = resolvedSchema.Fields.find((f) => f.DataType === 'date' || f.DataType === 'datetime');
    return hit?.Name ?? 'Date';
  }, [mergedConfig.dateFieldName, resolvedSchema.Fields]);

  const titleField = resolvedSchema.TitleField ?? resolvedSchema.Fields.find((f) => f.DataType === 'string')?.Name;
  const effectiveGrouping = hasZoomed ? zoomLevel : (mergedConfig.segmentGrouping ?? zoomLevel);

  const projection = useMemo(
    () =>
      TimelineProjectionEngine.BuildFeed(
        Data,
        {
          DateField: dateField,
          TitleField: titleField,
          ColorByField: mergedConfig.colorByField || undefined,
          SortOrder: mergedConfig.sortOrder ?? 'desc',
          SegmentGrouping: effectiveGrouping,
        },
        resolvedSchema,
      ),
    [Data, dateField, titleField, mergedConfig.colorByField, mergedConfig.sortOrder, effectiveGrouping, resolvedSchema],
  );

  const today = useMemo(() => new Date(), []);
  const todaySegmentIndex = useMemo(() => {
    if (mergedConfig.showTodayMarker === false || projection.Segments.length === 0) return -1;
    const desc = (mergedConfig.sortOrder ?? 'desc') === 'desc';
    const todayMs = today.getTime();
    for (let i = 0; i < projection.Segments.length; i++) {
      const segDate = projection.Segments[i]?.Items[0]?.Date.getTime() ?? 0;
      if ((desc && segDate <= todayMs) || (!desc && segDate >= todayMs)) return i;
    }
    return projection.Segments.length;
  }, [mergedConfig.showTodayMarker, mergedConfig.sortOrder, projection.Segments, today]);

  const handleItemClick = useCallback(
    (item: TimelineFeedItem, itemKey: string) => {
      const before = new BeforeTimelineItemClickEventArgs(TIMELINE_SOURCE, itemKey, item.Record);
      OnBeforeTimelineItemClick?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([itemKey])) return;
      OnAfterTimelineItemClick?.(new AfterTimelineItemClickEventArgs(TIMELINE_SOURCE, itemKey, item.Record));
      Announce(`Opened timeline event ${item.Title}`);
    },
    [OnBeforeTimelineItemClick, CommitSelection, OnAfterTimelineItemClick, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(TIMELINE_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name));
      OnAfterExport?.(new AfterExportEventArgs(TIMELINE_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  const shiftZoom = useCallback((delta: -1 | 1) => {
    setHasZoomed(true);
    setZoomLevel((current) => {
      const idx = ZOOM_ORDER.indexOf(current);
      const nextIdx = ClampNumber((idx < 0 ? 2 : idx) + delta, 0, ZOOM_ORDER.length - 1);
      return ZOOM_ORDER[nextIdx] ?? 'month';
    });
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => { setHasZoomed(true); setZoomLevel('month'); },
      ZoomIn: () => shiftZoom(-1),
      ZoomOut: () => shiftZoom(1),
      SelectItems: (keys) => { CommitSelection(keys); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setCollapsedSegments(new Set()),
      CollapseAll: () => setCollapsedSegments(new Set(projection.Segments.map((s) => s.Key))),
      Export: handleExport,
      GetState: () => ({
        ZoomLevel: zoomLevel,
        SegmentGrouping: effectiveGrouping,
        CollapsedSegments: Array.from(collapsedSegments),
        SelectedKeys: Array.from(ActiveSelectedKeys),
      }),
      ApplyState: (state) => {
        if (typeof state['ZoomLevel'] === 'string' && ZOOM_ORDER.includes(state['ZoomLevel'] as TimelineZoomLevel)) {
          setHasZoomed(true);
          setZoomLevel(state['ZoomLevel'] as TimelineZoomLevel);
        }
        if (Array.isArray(state['CollapsedSegments'])) {
          setCollapsedSegments(new Set(state['CollapsedSegments'] as string[]));
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(TIMELINE_SOURCE, state));
      },
    }),
    [shiftZoom, CommitSelection, projection.Segments, handleExport, zoomLevel, effectiveGrouping, collapsedSegments, ActiveSelectedKeys, OnStateChange],
  );

  const isHorizontal = mergedConfig.orientation === 'horizontal';
  const zoomGapPx = zoomLevel === 'day' ? 14 : zoomLevel === 'week' ? 10 : zoomLevel === 'month' ? 8 : zoomLevel === 'quarter' ? 6 : 4;

  const renderTodayMarker = (key: string) => (
    <div key={key} className="mj-timeline-today-marker" data-testid="timeline-today-marker" role="separator" aria-label="Today">
      Today ({today.toLocaleDateString('en-US')})
    </div>
  );

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          <span className="mj-display-badge">{projection.TotalItems} events</span>
          <span className="mj-display-badge">{zoomLevel}</span>
        </div>
        <div className="mj-display-toolbar-group">
          <button type="button" className="mj-display-btn" onClick={() => shiftZoom(-1)} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="mj-display-btn" onClick={() => shiftZoom(1)} aria-label="Zoom out">
            −
          </button>
        </div>
      </div>

      {projection.TotalItems === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div
          className={`mj-timeline-feed${isHorizontal ? ' mj-timeline-feed--horizontal' : ''}`}
          style={{ gap: `${zoomGapPx * 2}px` }}
          role="region"
          aria-label={AriaLabel}
          data-zoom-grouping={effectiveGrouping}
        >
          {projection.Segments.map((segment, segIdx) => {
            const isCollapsed = collapsedSegments.has(segment.Key);
            return (
              <div key={segment.Key} style={{ display: 'contents' }}>
                {todaySegmentIndex === segIdx && renderTodayMarker(`today-before-${segment.Key}`)}
                <section aria-label={segment.Label}>
                  <button
                    type="button"
                    className="mj-display-btn"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsedSegments((prev) => {
                        const next = new Set(prev);
                        if (next.has(segment.Key)) next.delete(segment.Key);
                        else next.add(segment.Key);
                        return next;
                      })
                    }
                  >
                    {isCollapsed ? '▸' : '▾'} {segment.Label} ({segment.Items.length})
                  </button>
                  {!isCollapsed && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: `${zoomGapPx}px`, marginTop: '8px' }}>
                      {segment.Items.map((item, idx) => {
                        const key = ResolveRecordKey(item.Record, idx, resolvedSchema, GetRecordKey);
                        const isSelected = ActiveSelectedKeys.has(key);
                        const swimlane = mergedConfig.swimlaneField ? ReadFieldText(item.Record, mergedConfig.swimlaneField) : '';
                        const endText = mergedConfig.endDateFieldName ? ReadFieldText(item.Record, mergedConfig.endDateFieldName) : '';
                        const progressRaw = mergedConfig.progressField ? ToFiniteNumber(ReadFieldValue(item.Record, mergedConfig.progressField)) : null;
                        const progressPct = progressRaw !== null ? ClampNumber(Math.round(progressRaw), 0, 100) : null;
                        return (
                          <article
                            key={key}
                            className={`mj-timeline-item${isSelected ? ' mj-timeline-item--selected' : ''}`}
                            role="article"
                            tabIndex={0}
                            aria-current={isSelected ? 'true' : undefined}
                            onClick={() => handleItemClick(item, key)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleItemClick(item, key);
                              }
                            }}
                          >
                            {RenderItem ? (
                              RenderItem(item, key)
                            ) : (
                              <>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                                  <span style={{ fontWeight: 600 }}>{item.Title}</span>
                                  {swimlane && <span className="mj-display-badge">{swimlane}</span>}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>
                                  {item.Date.toLocaleDateString('en-US')}
                                  {endText ? ` → ${endText}` : ''}
                                  {item.Subtitle ? ` · ${item.Subtitle}` : ''}
                                </div>
                                {progressPct !== null && (
                                  <div className="mj-grid-progress-track" style={{ marginTop: '6px' }} role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
                                    <div className="mj-grid-progress-fill" style={{ width: `${progressPct}%` }} />
                                  </div>
                                )}
                              </>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            );
          })}
          {todaySegmentIndex === projection.Segments.length && renderTodayMarker('today-end')}
        </div>
      )}
    </div>
  );
});
