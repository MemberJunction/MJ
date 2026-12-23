/**
 * Pure L1R `WordCloud` widget powered by `TagCloudEngine`.
 * Supports weighted tag sizing, `brand` / `categorical` / `sequential` `--mj-*` color schemes,
 * keyboard navigation, synchronous cancelable events, custom tag render slot, and a
 * screen-reader `<table>` alternative.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useState, type ReactNode } from 'react';
import {
  TagCloudEngine,
  type TagCloudItem,
  type TagCloudViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_TAG_CLOUD_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterTagSelectEventArgs,
  BeforeExportEventArgs,
  BeforeTagSelectEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { EscapeCsvCell } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, GetSeriesColorToken, ResolveDatasetSchema } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const CLOUD_SOURCE = 'WordCloud';
const MIN_FONT_REM = 0.8; // Minimum readable tag font size
const MAX_FONT_REM = 2.4; // Maximum hero tag font size

/** Props for the pure L1R `WordCloud` widget. */
export interface WordCloudProps extends CommonDisplayWidgetProps {
  Config?: TagCloudViewConfigSpec;
  RenderTag?: (item: TagCloudItem, selected: boolean) => ReactNode;
  OnBeforeTagSelect?: (args: BeforeTagSelectEventArgs) => void;
  OnAfterTagSelect?: (args: AfterTagSelectEventArgs) => void;
}

/** Pure L1R `WordCloud` component powered by L0 `TagCloudEngine`. */
export const WordCloud = forwardRef<DisplayWidgetHandle, WordCloudProps>(function WordCloud(props, ref) {
  const {
    Data,
    Schema,
    Config,
    SelectedKeys,
    RenderTag,
    RenderEmpty,
    EmptyLabel = 'No tags to display.',
    AriaLabel = 'Tag cloud',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeTagSelect,
    OnAfterTagSelect,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<TagCloudViewConfigSpec>(
    () => ({ ...DEFAULT_TAG_CLOUD_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys: selectedTags, CommitSelection } = UseSelectionController(
    CLOUD_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [collapsedToTop, setCollapsedToTop] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);

  const fieldName = mergedConfig.fieldName || resolvedSchema.Fields.find((f) => f.DataType === 'string')?.Name || '';
  const projection = useMemo(
    () =>
      TagCloudEngine.Build(Data, {
        FieldName: fieldName,
        WeightField: mergedConfig.weightField || undefined,
        WeightOp: mergedConfig.weightOp ?? 'count',
        MaxTags: collapsedToTop ? Math.min(10, mergedConfig.maxTags ?? 60) : (mergedConfig.maxTags ?? 60),
        MinFrequency: mergedConfig.minFrequency ?? 1,
        SplitDelimiters: mergedConfig.splitDelimiters,
        ColorScheme: mergedConfig.colorScheme ?? 'brand',
      }),
    [Data, fieldName, mergedConfig, collapsedToTop],
  );

  const selectTag = useCallback(
    (item: TagCloudItem) => {
      const before = new BeforeTagSelectEventArgs(CLOUD_SOURCE, item.Tag, item.Weight, item.RecordCount);
      OnBeforeTagSelect?.(before);
      if (before.Cancel) return;
      const next = new Set(selectedTags);
      if (next.has(item.Tag)) next.delete(item.Tag);
      else next.add(item.Tag);
      if (!CommitSelection(Array.from(next))) return;
      OnAfterTagSelect?.(new AfterTagSelectEventArgs(CLOUD_SOURCE, item.Tag, item.MatchingRecords));
      Announce(`Tag ${item.Tag} selected (${item.RecordCount} records)`);
    },
    [selectedTags, CommitSelection, OnBeforeTagSelect, OnAfterTagSelect, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(CLOUD_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload =
        format === 'json'
          ? `${JSON.stringify(
              projection.Items.map((i) => ({ Tag: i.Tag, Weight: i.Weight, RecordCount: i.RecordCount })),
              null,
              2,
            )}\n`
          : [
              'Tag,Weight,RecordCount',
              ...projection.Items.map((i) => [i.Tag, i.Weight, i.RecordCount].map(EscapeCsvCell).join(',')),
            ].join('\n');
      OnAfterExport?.(new AfterExportEventArgs(CLOUD_SOURCE, format, payload));
      return payload;
    },
    [projection.Items, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.15).toFixed(2)), 0.75, 1.8)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.15).toFixed(2)), 0.75, 1.8)),
      SelectItems: (keys) => { CommitSelection(keys); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setCollapsedToTop(false),
      CollapseAll: () => setCollapsedToTop(true),
      Export: handleExport,
      GetState: () => ({ SelectedTags: Array.from(selectedTags), ZoomScale: zoomScale, CollapsedToTop: collapsedToTop }),
      ApplyState: (state) => {
        if (Array.isArray(state['SelectedTags'])) CommitSelection(state['SelectedTags'] as string[]);
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 1.8));
        if (typeof state['CollapsedToTop'] === 'boolean') setCollapsedToTop(state['CollapsedToTop']);
        OnStateChange?.(new DisplayStateChangeEventArgs(CLOUD_SOURCE, state));
      },
    }),
    [CommitSelection, handleExport, selectedTags, zoomScale, collapsedToTop, OnStateChange],
  );

  const getTagColor = (idx: number, norm: number): string => {
    const scheme = mergedConfig.colorScheme ?? 'brand';
    if (scheme === 'categorical') return GetSeriesColorToken(idx);
    if (scheme === 'sequential') {
      const mixPct = Math.round(40 + norm * 60);
      return `color-mix(in srgb, var(--mj-display-tag-color-primary) ${mixPct}%, var(--mj-display-text-muted))`;
    }
    return 'var(--mj-display-tag-color-primary)';
  };

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      {projection.Items.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-wordcloud-canvas" role="list" aria-label={AriaLabel}>
            {projection.Items.map((item, idx) => {
              const isSelected = selectedTags.has(item.Tag);
              const fontSizeRem = (MIN_FONT_REM + item.NormalizedWeight * (MAX_FONT_REM - MIN_FONT_REM)) * zoomScale;
              return (
                <span key={item.Tag} role="listitem">
                  <button
                    type="button"
                    className="mj-wordcloud-tag"
                    aria-pressed={isSelected}
                    aria-label={`${item.Tag}, weight ${item.Weight}, ${item.RecordCount} records`}
                    style={{
                      fontSize: `${fontSizeRem.toFixed(2)}rem`,
                      fontWeight: item.NormalizedWeight > 0.6 ? 700 : 500,
                      color: getTagColor(idx, item.NormalizedWeight),
                    }}
                    onClick={() => selectTag(item)}
                  >
                    {RenderTag ? RenderTag(item, isSelected) : item.Tag}
                  </button>
                </span>
              );
            })}
          </div>
          <ScreenReaderDataTable
            Caption={`${AriaLabel} tag weights table`}
            Headers={['Tag', 'Weight', 'Records']}
            Rows={projection.Items.map((i) => [i.Tag, i.Weight, i.RecordCount])}
          />
        </>
      )}
    </div>
  );
});
