/**
 * Pure L1R `KanbanBoard` widget powered by `KanbanGroupingEngine` and `KanbanBoardStateMachine`.
 * Supports drag-and-drop AND full keyboard card movement (`Shift+ArrowLeft`/`Shift+ArrowRight`
 * between columns, `Shift+ArrowUp`/`Shift+ArrowDown` between swimlanes), WIP limits, collapsible
 * rails, optimistic moves with synchronous rollback on `OnBeforeCardMove` cancel, and quick-add.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  KanbanBoardStateMachine,
  KanbanGroupingEngine,
  type DisplayRecord,
  type KanbanColumn,
  type KanbanViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_KANBAN_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterCardActivateEventArgs,
  AfterCardMoveEventArgs,
  AfterExportEventArgs,
  AfterSelectionChangeEventArgs,
  BeforeCardActivateEventArgs,
  BeforeCardMoveEventArgs,
  BeforeColumnToggleEventArgs,
  BeforeExportEventArgs,
  BeforeQuickAddCardEventArgs,
  BeforeSelectionChangeEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, ReadFieldText, ReadFieldValue, ResolveDatasetSchema, ResolveRecordKey, ToFiniteNumber } from '../core/record-utils.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

function formatKanbanSummary(value: number | null | undefined, format: KanbanViewConfigSpec['summaryFormat']): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  switch (format) {
    case 'currency':
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
    case 'percent':
      return `${value.toFixed(1)}%`;
    case 'compact':
      return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
    case 'integer':
      return Math.round(value).toLocaleString('en-US');
    default:
      return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
  }
}

const KANBAN_SOURCE = 'KanbanBoard';

/** Props for the pure L1R `KanbanBoard` widget. */
export interface KanbanBoardProps extends CommonDisplayWidgetProps {
  Config?: KanbanViewConfigSpec;
  RenderCard?: (record: DisplayRecord, cardId: string, column: KanbanColumn) => ReactNode;
  RenderColumnHeader?: (column: KanbanColumn) => ReactNode;
  OnBeforeCardActivate?: (args: BeforeCardActivateEventArgs) => void;
  OnAfterCardActivate?: (args: AfterCardActivateEventArgs) => void;
  OnBeforeCardMove?: (args: BeforeCardMoveEventArgs) => void;
  OnAfterCardMove?: (args: AfterCardMoveEventArgs) => void;
  OnBeforeColumnToggle?: (args: BeforeColumnToggleEventArgs) => void;
  OnBeforeQuickAddCard?: (args: BeforeQuickAddCardEventArgs) => void;
}

/** Pure L1R `KanbanBoard` component with full keyboard drag-move equivalence. */
export const KanbanBoard = forwardRef<DisplayWidgetHandle, KanbanBoardProps>(function KanbanBoard(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
    SelectedKeys,
    RenderCard,
    RenderColumnHeader,
    RenderEmpty,
    EmptyLabel = 'Configure a groupByField or provide records to display the Kanban board.',
    AriaLabel = 'Kanban board',
    ClassName,
    Style,
    Id,
    TestId,
    ReadOnly = false,
    OnBeforeCardActivate,
    OnAfterCardActivate,
    OnBeforeCardMove,
    OnAfterCardMove,
    OnBeforeColumnToggle,
    OnBeforeQuickAddCard,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<KanbanViewConfigSpec>(
    () => ({ ...DEFAULT_KANBAN_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);

  const [localRecords, setLocalRecords] = useState<DisplayRecord[]>(() => [...Data]);
  useEffect(() => {
    setLocalRecords([...Data]);
  }, [Data]);

  const [collapsedCols, setCollapsedCols] = useState<string[]>(() => [...(mergedConfig.collapsedColumns ?? [])]);
  const [collapsedLanes, setCollapsedLanes] = useState<string[]>(() => [...(mergedConfig.collapsedSwimlanes ?? [])]);
  const [internalSelected, setInternalSelected] = useState<Set<string>>(() => new Set(SelectedKeys ?? []));
  const [draggingCard, setDraggingCard] = useState<{ CardId: string; FromCol: string; FromLane?: string } | null>(null);
  const [quickAddDrafts, setQuickAddDrafts] = useState<Record<string, string>>({});

  const activeSelected = SelectedKeys ? new Set(SelectedKeys) : internalSelected;
  const groupByField = useMemo(() => {
    if (mergedConfig.groupByField) return mergedConfig.groupByField;
    return KanbanGroupingEngine.ResolveGroupableFields(resolvedSchema)[0]?.Name ?? '';
  }, [mergedConfig.groupByField, resolvedSchema]);

  const titleField = mergedConfig.titleField || resolvedSchema.TitleField || resolvedSchema.Fields[0]?.Name || 'Name';

  const projection = useMemo(
    () =>
      KanbanGroupingEngine.Group(
        localRecords,
        {
          GroupByField: groupByField,
          ColumnOrder: mergedConfig.columnOrder,
          IncludeUnassignedColumn: mergedConfig.includeUnassignedColumn,
          UnassignedLabel: mergedConfig.unassignedLabel,
          WipLimits: mergedConfig.wipLimits,
          SortByField: mergedConfig.sortByField,
          SortDirection: mergedConfig.sortDirection,
          SwimlaneField: mergedConfig.swimlaneField ?? undefined,
          SummaryField: mergedConfig.summaryField ?? undefined,
          SummaryOp: mergedConfig.summaryOp,
          CollapsedColumns: collapsedCols,
          CollapsedSwimlanes: collapsedLanes,
        },
        resolvedSchema,
      ),
    [localRecords, groupByField, mergedConfig, collapsedCols, collapsedLanes, resolvedSchema],
  );

  const getKey = useCallback(
    (rec: DisplayRecord, idx: number = 0) => ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
    [resolvedSchema, GetRecordKey],
  );

  const attemptMoveCard = useCallback(
    (
      cardId: string,
      fromCol: string,
      toCol: string,
      fromLane?: string,
      toLane?: string,
    ) => {
      if (ReadOnly || mergedConfig.allowCardDrag === false) return;
      const snapshot = KanbanBoardStateMachine.ApplyOptimisticMove(
        localRecords,
        {
          CardId: cardId,
          GroupByField: groupByField,
          FromColumnKey: fromCol,
          ToColumnKey: toCol,
          SwimlaneField: mergedConfig.swimlaneField ?? undefined,
          FromSwimlaneKey: fromLane,
          ToSwimlaneKey: toLane,
        },
        (rec) => getKey(rec, 0),
      );
      if (!snapshot.Changed) return;

      const before = new BeforeCardMoveEventArgs(
        KANBAN_SOURCE,
        cardId,
        fromCol,
        toCol,
        snapshot.FieldPatches,
        fromLane,
        toLane,
      );
      OnBeforeCardMove?.(before);
      if (before.Cancel) {
        setLocalRecords(KanbanBoardStateMachine.RevertOptimisticMove(snapshot));
        Announce(`Move canceled for card ${cardId}`);
        return;
      }
      setLocalRecords(snapshot.NextRecords);
      OnAfterCardMove?.(
        new AfterCardMoveEventArgs(KANBAN_SOURCE, cardId, fromCol, toCol, snapshot.FieldPatches, fromLane, toLane),
      );
      Announce(`Moved card ${cardId} to column ${toCol}${toLane ? ` in swimlane ${toLane}` : ''}`);
    },
    [ReadOnly, mergedConfig.allowCardDrag, mergedConfig.swimlaneField, localRecords, groupByField, getKey, OnBeforeCardMove, OnAfterCardMove, Announce],
  );

  const toggleColumn = useCallback(
    (colKey: string) => {
      const collapsing = !collapsedCols.includes(colKey);
      const before = new BeforeColumnToggleEventArgs(KANBAN_SOURCE, colKey, collapsing);
      OnBeforeColumnToggle?.(before);
      if (before.Cancel) return;
      setCollapsedCols((prev) => KanbanBoardStateMachine.ToggleCollapsedKey(prev, colKey));
      Announce(`Column ${colKey} ${collapsing ? 'collapsed' : 'expanded'}`);
    },
    [collapsedCols, OnBeforeColumnToggle, Announce],
  );

  const handleQuickAdd = useCallback(
    (colKey: string, laneKey?: string) => {
      const draftKey = `${laneKey ?? '__all__'}::${colKey}`;
      const text = (quickAddDrafts[draftKey] ?? '').trim();
      if (!text) return;
      const payload = KanbanBoardStateMachine.BuildQuickAddPayload({
        GroupByField: groupByField,
        ColumnKey: colKey,
        TitleField: titleField,
        TitleValue: text,
        SwimlaneField: mergedConfig.swimlaneField ?? undefined,
        SwimlaneKey: laneKey,
      });
      const before = new BeforeQuickAddCardEventArgs(KANBAN_SOURCE, colKey, payload, laneKey);
      OnBeforeQuickAddCard?.(before);
      if (before.Cancel) return;
      setQuickAddDrafts((prev) => ({ ...prev, [draftKey]: '' }));
      Announce(`Added card ${text} to ${colKey}`);
    },
    [quickAddDrafts, groupByField, titleField, mergedConfig.swimlaneField, OnBeforeQuickAddCard, Announce],
  );

  const commitSelection = useCallback(
    (keys: readonly string[]) => {
      const before = new BeforeSelectionChangeEventArgs(KANBAN_SOURCE, Array.from(activeSelected), keys);
      OnBeforeSelectionChange?.(before);
      if (before.Cancel) return;
      setInternalSelected(new Set(keys));
      OnAfterSelectionChange?.(new AfterSelectionChangeEventArgs(KANBAN_SOURCE, keys));
    },
    [activeSelected, OnBeforeSelectionChange, OnAfterSelectionChange],
  );

  const activateCard = useCallback(
    (record: DisplayRecord, cardId: string) => {
      const before = new BeforeCardActivateEventArgs(KANBAN_SOURCE, cardId, record);
      OnBeforeCardActivate?.(before);
      if (before.Cancel) return;
      commitSelection([cardId]);
      OnAfterCardActivate?.(new AfterCardActivateEventArgs(KANBAN_SOURCE, cardId, record));
      Announce(`Opened card ${cardId}`);
    },
    [OnBeforeCardActivate, OnAfterCardActivate, commitSelection, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(KANBAN_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, localRecords, resolvedSchema.Fields.map((f) => f.Name));
      OnAfterExport?.(new AfterExportEventArgs(KANBAN_SOURCE, format, payload));
      return payload;
    },
    [localRecords, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setLocalRecords([...Data]),
      FitToView: () => undefined,
      ZoomIn: () => undefined,
      ZoomOut: () => undefined,
      SelectItems: commitSelection,
      ClearSelection: () => commitSelection([]),
      ExpandAll: () => { setCollapsedCols([]); setCollapsedLanes([]); },
      CollapseAll: () => setCollapsedCols(projection.Columns.map((c) => c.Key)),
      Export: handleExport,
      GetState: () => ({
        CollapsedColumns: collapsedCols,
        CollapsedSwimlanes: collapsedLanes,
        SelectedKeys: Array.from(activeSelected),
      }),
      ApplyState: (state) => {
        if (Array.isArray(state['CollapsedColumns'])) setCollapsedCols(state['CollapsedColumns'] as string[]);
        if (Array.isArray(state['CollapsedSwimlanes'])) setCollapsedLanes(state['CollapsedSwimlanes'] as string[]);
        if (Array.isArray(state['SelectedKeys'])) setInternalSelected(new Set(state['SelectedKeys'] as string[]));
        OnStateChange?.(new DisplayStateChangeEventArgs(KANBAN_SOURCE, state));
      },
    }),
    [Data, commitSelection, projection.Columns, handleExport, collapsedCols, collapsedLanes, activeSelected, OnStateChange],
  );

  const handleCardKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    record: DisplayRecord,
    cardId: string,
    colIdx: number,
    columns: readonly KanbanColumn[],
    laneIdx?: number,
  ) => {
    if (event.target !== event.currentTarget) return;
    if (!event.shiftKey && event.key === 'Enter') {
      event.preventDefault();
      activateCard(record, cardId);
      return;
    }
    if (event.shiftKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      const targetIdx = colIdx + (event.key === 'ArrowRight' ? 1 : -1);
      const fromCol = columns[colIdx];
      const toCol = columns[targetIdx];
      if (fromCol && toCol) {
        const laneKey = laneIdx !== undefined ? projection.Swimlanes[laneIdx]?.Key : undefined;
        attemptMoveCard(cardId, fromCol.Key, toCol.Key, laneKey, laneKey);
      }
      return;
    }
    if (event.shiftKey && laneIdx !== undefined && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const nextLaneIdx = laneIdx + (event.key === 'ArrowDown' ? 1 : -1);
      const fromLane = projection.Swimlanes[laneIdx];
      const toLane = projection.Swimlanes[nextLaneIdx];
      const col = columns[colIdx];
      if (fromLane && toLane && col) {
        attemptMoveCard(cardId, col.Key, col.Key, fromLane.Key, toLane.Key);
      }
    }
  };

  const renderColumns = (columns: readonly KanbanColumn[], laneKey?: string, laneIdx?: number) => (
    <div className="mj-kanban-columns">
      {columns.map((col, colIdx) => {
        const draftKey = `${laneKey ?? '__all__'}::${col.Key}`;
        return (
          <section
            key={col.Key}
            className={`mj-kanban-column${col.IsCollapsed ? ' mj-kanban-column--collapsed' : ''}${col.IsOverWipLimit ? ' mj-kanban-column--over-wip' : ''}`}
            aria-label={`${col.Label} column (${col.Count}${col.WipLimit ? ` of ${col.WipLimit}` : ''})`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (draggingCard) {
                attemptMoveCard(draggingCard.CardId, draggingCard.FromCol, col.Key, draggingCard.FromLane, laneKey);
                setDraggingCard(null);
              }
            }}
          >
            {RenderColumnHeader ? (
              RenderColumnHeader(col)
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
                <button
                  type="button"
                  className="mj-display-btn"
                  aria-expanded={!col.IsCollapsed}
                  onClick={() => toggleColumn(col.Key)}
                >
                  {col.IsCollapsed ? '▸' : '▾'} {col.Label}
                </button>
                <span className={`mj-display-badge${col.IsOverWipLimit ? ' mj-display-badge--error' : ''}`}>
                  {col.Count}
                  {col.WipLimit !== undefined ? `/${col.WipLimit}` : ''}
                </span>
                {mergedConfig.summaryField && col.SummaryValue !== undefined && col.SummaryValue !== null && (
                  <span className="mj-display-badge mj-display-badge--info" data-testid={`kanban-summary-${col.Key}`}>
                    {formatKanbanSummary(col.SummaryValue, mergedConfig.summaryFormat)}
                  </span>
                )}
              </div>
            )}
            {!col.IsCollapsed && (
              <>
                {col.Records.map((rec, rIdx) => {
                  const cardId = getKey(rec, rIdx);
                  const cardTitle = ReadFieldText(rec, titleField, cardId);
                  const subtitle = mergedConfig.subtitleField ? ReadFieldText(rec, mergedConfig.subtitleField) : '';
                  const badge = mergedConfig.badgeField ? ReadFieldText(rec, mergedConfig.badgeField) : '';
                  const avatar = mergedConfig.avatarField ? ReadFieldText(rec, mergedConfig.avatarField) : '';
                  const dueDate = mergedConfig.dueDateField ? ReadFieldText(rec, mergedConfig.dueDateField) : '';
                  const priority = mergedConfig.priorityField ? ReadFieldText(rec, mergedConfig.priorityField) : '';
                  const progressRaw = mergedConfig.progressField ? ToFiniteNumber(ReadFieldValue(rec, mergedConfig.progressField)) : null;
                  const progressPct = progressRaw !== null ? ClampNumber(Math.round(progressRaw), 0, 100) : null;
                  return (
                    <div
                      key={cardId}
                      className={`mj-kanban-card${mergedConfig.compactMode ? ' mj-kanban-card--compact' : ''}`}
                      role="article"
                      tabIndex={0}
                      draggable={!ReadOnly && mergedConfig.allowCardDrag !== false}
                      aria-label={`${cardTitle}. Press Shift+Arrow keys to move.`}
                      aria-current={activeSelected.has(cardId) ? 'true' : undefined}
                      onClick={(e) => {
                        const target = e.target as HTMLElement | null;
                        if (target && target.closest('button, input, select, textarea, a')) return;
                        activateCard(rec, cardId);
                      }}
                      onDragStart={() => setDraggingCard({ CardId: cardId, FromCol: col.Key, FromLane: laneKey })}
                      onKeyDown={(e) => handleCardKeyDown(e, rec, cardId, colIdx, columns, laneIdx)}
                    >
                      {RenderCard ? (
                        RenderCard(rec, cardId, col)
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontWeight: 600 }}>{cardTitle}</span>
                            {avatar && <span className="mj-display-badge" aria-label={`Assignee ${avatar}`}>{avatar}</span>}
                          </div>
                          {subtitle && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>{subtitle}</div>
                          )}
                          {(badge || priority || dueDate) && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                              {badge && <span className="mj-display-badge">{badge}</span>}
                              {priority && <span className="mj-display-badge mj-display-badge--warning">{priority}</span>}
                              {dueDate && <span className="mj-display-badge mj-display-badge--info">{dueDate}</span>}
                            </div>
                          )}
                          {progressPct !== null && (
                            <div className="mj-grid-progress-track" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
                              <div className="mj-grid-progress-fill" style={{ width: `${progressPct}%` }} />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {mergedConfig.enableQuickAdd && !ReadOnly && (
                  <div className="mj-display-toolbar-group">
                    <input
                      type="text"
                      className="mj-display-input"
                      placeholder="Add card..."
                      aria-label={`Add card to ${col.Label}`}
                      value={quickAddDrafts[draftKey] ?? ''}
                      onChange={(e) => setQuickAddDrafts((prev) => ({ ...prev, [draftKey]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleQuickAdd(col.Key, laneKey);
                      }}
                    />
                    <button type="button" className="mj-display-btn" onClick={() => handleQuickAdd(col.Key, laneKey)}>
                      +
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <span className="mj-display-badge">{projection.TotalRecords} cards</span>
        <span style={{ fontSize: '0.75rem', color: 'var(--mj-display-text-muted)' }}>
          Keyboard: Shift + Arrow keys move focused card
        </span>
      </div>

      {!groupByField || projection.Columns.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div className="mj-kanban-scroll" role="region" aria-label={AriaLabel}>
          {projection.Swimlanes.length > 0
            ? projection.Swimlanes.map((lane, laneIdx) => (
                <div key={lane.Key}>
                  <button
                    type="button"
                    className="mj-display-btn"
                    aria-expanded={!lane.IsCollapsed}
                    onClick={() => setCollapsedLanes((prev) => KanbanBoardStateMachine.ToggleCollapsedKey(prev, lane.Key))}
                    style={{ marginBottom: '6px' }}
                  >
                    {lane.IsCollapsed ? '▸' : '▾'} {lane.Label} ({lane.TotalRecords})
                  </button>
                  {!lane.IsCollapsed && renderColumns(lane.Columns, lane.Key, laneIdx)}
                </div>
              ))
            : renderColumns(projection.Columns)}
        </div>
      )}
    </div>
  );
});
