/**
 * Pure L1R `CardGallery` widget powered by `CardTemplateEngine`.
 * Supports `magazine`, `masonry`, and `compact` layouts, section grouping,
 * multi-select batch bar slot, keyboard selection, and synchronous cancelable events.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useState, type ReactNode } from 'react';
import {
  CardTemplateEngine,
  type CardTemplate,
  type CardsViewConfigSpec,
  type DisplayRecord,
} from '@memberjunction/display-core';
import { DEFAULT_CARDS_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterCardActivateEventArgs,
  AfterCardSelectEventArgs,
  AfterExportEventArgs,
  AfterSelectionChangeEventArgs,
  BeforeCardActivateEventArgs,
  BeforeCardSelectEventArgs,
  BeforeExportEventArgs,
  BeforeSelectionChangeEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, ResolveDatasetSchema, ResolveRecordKey } from '../core/record-utils.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';
import { RecordCard } from './RecordCard.js';

const CARDS_SOURCE = 'CardGallery';

/** Props for the pure L1R `CardGallery` widget. */
export interface CardGalleryProps extends CommonDisplayWidgetProps {
  Config?: CardsViewConfigSpec;
  RenderCardBody?: (record: DisplayRecord, template: CardTemplate | null) => ReactNode;
  RenderCardActions?: (record: DisplayRecord, recordKey: string) => ReactNode;
  RenderBatchActions?: (selectedKeys: readonly string[]) => ReactNode;
  OnBeforeCardActivate?: (args: BeforeCardActivateEventArgs) => void;
  OnAfterCardActivate?: (args: AfterCardActivateEventArgs) => void;
  OnBeforeCardSelect?: (args: BeforeCardSelectEventArgs) => void;
  OnAfterCardSelect?: (args: AfterCardSelectEventArgs) => void;
}

/** Pure L1R `CardGallery` component with layout switching and collapsible group sections. */
export const CardGallery = forwardRef<DisplayWidgetHandle, CardGalleryProps>(function CardGallery(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
    SelectedKeys,
    RenderCardBody,
    RenderCardActions,
    RenderBatchActions,
    RenderEmpty,
    EmptyLabel = 'No cards to display.',
    AriaLabel = 'Card gallery',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeCardActivate,
    OnAfterCardActivate,
    OnBeforeCardSelect,
    OnAfterCardSelect,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<CardsViewConfigSpec>(
    () => ({ ...DEFAULT_CARDS_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);

  const [layout, setLayout] = useState(mergedConfig.layout ?? 'magazine');
  const [internalSelected, setInternalSelected] = useState<Set<string>>(() => new Set(SelectedKeys ?? []));
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);

  const activeSelected = SelectedKeys ? new Set(SelectedKeys) : internalSelected;
  const template = useMemo(
    () => CardTemplateEngine.ApplyRoleConfig(resolvedSchema, null, mergedConfig),
    [resolvedSchema, mergedConfig],
  );
  const groups = useMemo(
    () => CardTemplateEngine.GroupCardsByField(Data, mergedConfig.groupByField),
    [Data, mergedConfig.groupByField],
  );

  const commitSelection = useCallback(
    (keys: readonly string[]) => {
      const before = new BeforeSelectionChangeEventArgs(CARDS_SOURCE, Array.from(activeSelected), keys);
      OnBeforeSelectionChange?.(before);
      if (before.Cancel) return false;
      setInternalSelected(new Set(keys));
      OnAfterSelectionChange?.(new AfterSelectionChangeEventArgs(CARDS_SOURCE, keys));
      return true;
    },
    [activeSelected, OnBeforeSelectionChange, OnAfterSelectionChange],
  );

  const handleActivate = useCallback(
    (record: DisplayRecord, key: string) => {
      const before = new BeforeCardActivateEventArgs(CARDS_SOURCE, key, record);
      OnBeforeCardActivate?.(before);
      if (before.Cancel) return;
      OnAfterCardActivate?.(new AfterCardActivateEventArgs(CARDS_SOURCE, key, record));
      Announce(`Opened card ${key}`);
    },
    [OnBeforeCardActivate, OnAfterCardActivate, Announce],
  );

  const handleToggleSelect = useCallback(
    (record: DisplayRecord, key: string) => {
      const selecting = !activeSelected.has(key);
      const before = new BeforeCardSelectEventArgs(CARDS_SOURCE, key, record, selecting);
      OnBeforeCardSelect?.(before);
      if (before.Cancel) return;
      const next = new Set(activeSelected);
      if (selecting) next.add(key);
      else next.delete(key);
      if (!commitSelection(Array.from(next))) return;
      OnAfterCardSelect?.(new AfterCardSelectEventArgs(CARDS_SOURCE, key, record, selecting));
      Announce(`Card ${key} ${selecting ? 'selected' : 'deselected'}`);
    },
    [activeSelected, OnBeforeCardSelect, OnAfterCardSelect, commitSelection, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(CARDS_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(
        format,
        Data,
        resolvedSchema.Fields.map((f) => f.Name),
      );
      OnAfterExport?.(new AfterExportEventArgs(CARDS_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.1).toFixed(2)), 0.75, 1.4)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.1).toFixed(2)), 0.75, 1.4)),
      SelectItems: (keys) => { commitSelection(keys); },
      ClearSelection: () => { commitSelection([]); },
      ExpandAll: () => setCollapsedGroups(new Set()),
      CollapseAll: () => setCollapsedGroups(new Set(groups.map((g) => g.Key))),
      Export: handleExport,
      GetState: () => ({
        Layout: layout,
        SelectedKeys: Array.from(activeSelected),
        CollapsedGroups: Array.from(collapsedGroups),
        ZoomScale: zoomScale,
      }),
      ApplyState: (state) => {
        if (state['Layout'] === 'magazine' || state['Layout'] === 'masonry' || state['Layout'] === 'compact') {
          setLayout(state['Layout']);
        }
        if (Array.isArray(state['SelectedKeys'])) setInternalSelected(new Set(state['SelectedKeys'] as string[]));
        if (Array.isArray(state['CollapsedGroups'])) setCollapsedGroups(new Set(state['CollapsedGroups'] as string[]));
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 1.4));
        OnStateChange?.(new DisplayStateChangeEventArgs(CARDS_SOURCE, state));
      },
    }),
    [commitSelection, groups, handleExport, layout, activeSelected, collapsedGroups, zoomScale, OnStateChange],
  );

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          {(['magazine', 'masonry', 'compact'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className="mj-display-btn"
              aria-pressed={layout === mode}
              onClick={() => setLayout(mode)}
            >
              {mode[0]!.toUpperCase() + mode.slice(1)}
            </button>
          ))}
        </div>
        <div className="mj-display-toolbar-group">
          {activeSelected.size > 0 && RenderBatchActions?.(Array.from(activeSelected))}
          <span className="mj-display-badge">{Data.length} cards</span>
        </div>
      </div>

      {Data.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div role="region" aria-label={AriaLabel} style={{ fontSize: `${zoomScale}em` }}>
          {groups.map((group) => {
            const isCollapsed = collapsedGroups.has(group.Key);
            const showHeader = groups.length > 1 || Boolean(mergedConfig.groupByField);
            return (
              <section key={group.Key}>
                {showHeader && (
                  <div className="mj-display-toolbar">
                    <button
                      type="button"
                      className="mj-display-btn"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(group.Key)) next.delete(group.Key);
                          else next.add(group.Key);
                          return next;
                        })
                      }
                    >
                      {isCollapsed ? '▸' : '▾'} {group.Label} ({group.Records.length})
                    </button>
                  </div>
                )}
                {!isCollapsed && (
                  <div className={`mj-card-gallery-grid mj-card-gallery-grid--${layout}`}>
                    {group.Records.map((rec, idx) => {
                      const key = ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey);
                      return (
                        <RecordCard
                          key={key}
                          Record={rec}
                          RecordKey={key}
                          Schema={resolvedSchema}
                          Template={template}
                          Selected={activeSelected.has(key)}
                          ShowQuickActions={mergedConfig.showQuickActions}
                          RenderCardBody={RenderCardBody}
                          RenderCardActions={RenderCardActions}
                          OnActivate={handleActivate}
                          OnToggleSelect={mergedConfig.enableMultiSelect ? handleToggleSelect : undefined}
                        />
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
