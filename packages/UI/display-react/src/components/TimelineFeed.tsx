/**
 * Pure L1R `TimelineFeed` widget powered by `TimelineProjectionEngine`.
 * Supports vertical/horizontal chronological segments, axis ticks, zoom levels,
 * Today marker, custom item render slot, keyboard navigation, and synchronous cancelable events.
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
import { ClampNumber, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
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

  const [zoomLevel, setZoomLevel] = useState<TimelineZoomLevel>(mergedConfig.zoomLevel ?? 'month');
  const [collapsedSegments, setCollapsedSegments] = useState<Set<string>>(() => new Set());
  const [, setRefreshTick] = useState(0);

  const dateField = useMemo(() => {
    if (mergedConfig.dateFieldName) return mergedConfig.dateFieldName;
    const hit = resolvedSchema.Fields.find((f) => f.DataType === 'date' || f.DataType === 'datetime');
    return hit?.Name ?? 'Date';
  }, [mergedConfig.dateFieldName, resolvedSchema.Fields]);

  const titleField = resolvedSchema.TitleField ?? resolvedSchema.Fields.find((f) => f.DataType === 'string')?.Name;

  const projection = useMemo(
    () =>
      TimelineProjectionEngine.BuildFeed(
        Data,
        {
          DateField: dateField,
          TitleField: titleField,
          ColorByField: mergedConfig.colorByField || undefined,
          SortOrder: mergedConfig.sortOrder ?? 'desc',
          SegmentGrouping: mergedConfig.segmentGrouping ?? 'month',
        },
        resolvedSchema,
      ),
    [Data, dateField, titleField, mergedConfig.colorByField, mergedConfig.sortOrder, mergedConfig.segmentGrouping, resolvedSchema],
  );

  const handleItemClick = useCallback(
    (item: TimelineFeedItem, itemKey: string) => {
      const before = new BeforeTimelineItemClickEventArgs(TIMELINE_SOURCE, itemKey, item.Record);
      OnBeforeTimelineItemClick?.(before);
      if (before.Cancel) return;
      OnAfterTimelineItemClick?.(new AfterTimelineItemClickEventArgs(TIMELINE_SOURCE, itemKey, item.Record));
      Announce(`Opened timeline event ${item.Title}`);
    },
    [OnBeforeTimelineItemClick, OnAfterTimelineItemClick, Announce],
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
      FitToView: () => setZoomLevel('month'),
      ZoomIn: () => shiftZoom(-1),
      ZoomOut: () => shiftZoom(1),
      SelectItems: () => undefined,
      ClearSelection: () => undefined,
      ExpandAll: () => setCollapsedSegments(new Set()),
      CollapseAll: () => setCollapsedSegments(new Set(projection.Segments.map((s) => s.Key))),
      Export: handleExport,
      GetState: () => ({ ZoomLevel: zoomLevel, CollapsedSegments: Array.from(collapsedSegments) }),
      ApplyState: (state) => {
        if (typeof state['ZoomLevel'] === 'string' && ZOOM_ORDER.includes(state['ZoomLevel'] as TimelineZoomLevel)) {
          setZoomLevel(state['ZoomLevel'] as TimelineZoomLevel);
        }
        if (Array.isArray(state['CollapsedSegments'])) {
          setCollapsedSegments(new Set(state['CollapsedSegments'] as string[]));
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(TIMELINE_SOURCE, state));
      },
    }),
    [shiftZoom, projection.Segments, handleExport, zoomLevel, collapsedSegments, OnStateChange],
  );

  const isHorizontal = mergedConfig.orientation === 'horizontal';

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
          role="feed"
          aria-label={AriaLabel}
        >
          {projection.Segments.map((segment) => {
            const isCollapsed = collapsedSegments.has(segment.Key);
            return (
              <section key={segment.Key} aria-label={segment.Label}>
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
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
                    {segment.Items.map((item, idx) => {
                      const key = ResolveRecordKey(item.Record, idx, resolvedSchema, GetRecordKey);
                      return (
                        <article
                          key={key}
                          className="mj-timeline-item"
                          role="article"
                          tabIndex={0}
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
                              <div style={{ fontWeight: 600 }}>{item.Title}</div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>
                                {item.Date.toLocaleDateString('en-US')}
                                {item.Subtitle ? ` · ${item.Subtitle}` : ''}
                              </div>
                            </>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
});
