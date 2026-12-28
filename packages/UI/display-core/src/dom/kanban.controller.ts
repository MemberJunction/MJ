/**
 * Pure L1 Vanilla DOM Kanban Controller (`MJKanbanController`).
 * Wraps L0 `KanbanGroupingEngine` & `KanbanBoardStateMachine`.
 *
 * Features:
 * - Calm-surface columns with colored top accent strips & single crisp count badge
 * - Collapsible 44px column rails & optional collapsible horizontal swimlanes
 * - WIP limit progress bar + over-limit warning styling & ARIA alert
 * - Strict card overflow protection, semantic priority/category pills, clean date/number formatting
 * - Inline quick-add footer (`BeforeQuickAdd` / `AfterQuickAdd`)
 * - Optimistic `MoveCard` with synchronous `BeforeCardMove` veto & rollback
 * - HTML5 drag-and-drop with drop-target visual highlight
 * - Full WCAG 2.1 AA keyboard card move: `Alt+ArrowRight`/`Alt+ArrowLeft` across columns,
 *   `Alt+ArrowDown`/`Alt+ArrowUp` across swimlanes, with live-region announcements.
 */

import { KanbanBoardStateMachine } from '../engines/kanban-board-state.engine.js';
import {
  KanbanGroupingEngine,
  type KanbanBoardProjection,
  type KanbanColumn,
  type KanbanSwimlane,
} from '../engines/kanban-grouping.engine.js';
import type { DisplayFieldValue, DisplayRecord } from '../types/dataset-schema.js';
import type { KanbanViewConfigSpec, PivotNumberFormat } from '../types/display-config.js';
import { BARE_DATE_PATTERN, DayKey, StartOfDay, ToCalendarDate } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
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
  AfterCardMoveEventArgs,
  AfterColumnToggleEventArgs,
  AfterItemActivateEventArgs,
  AfterQuickAddEventArgs,
  BeforeCardMoveEventArgs,
  BeforeColumnToggleEventArgs,
  BeforeItemActivateEventArgs,
  BeforeQuickAddEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Optional Kanban DOM mount slots. */
export interface KanbanSlotHooks extends DisplaySlotHooks {
  RenderKanbanCard?: (container: HTMLElement, record: DisplayRecord, cardId: string) => void;
  RenderCard?: (container: HTMLElement, record: DisplayRecord, cardId: string) => void;
  RenderColumnHeader?: (container: HTMLElement, column: KanbanColumn, swimlaneKey?: string) => void;
  RenderColumnFooter?: (container: HTMLElement, column: KanbanColumn, swimlaneKey?: string) => void;
}

/** Persisted Kanban controller state. */
export interface KanbanControllerState extends BaseDisplayControllerState<KanbanViewConfigSpec> {}

/** Kanban controller event map. */
export interface KanbanEventMap extends BaseDisplayEventMap<KanbanControllerState> {
  BeforeCardMove: BeforeCardMoveEventArgs;
  AfterCardMove: AfterCardMoveEventArgs;
  BeforeColumnToggle: BeforeColumnToggleEventArgs;
  AfterColumnToggle: AfterColumnToggleEventArgs;
  BeforeQuickAdd: BeforeQuickAddEventArgs;
  AfterQuickAdd: AfterQuickAddEventArgs;
}

/** Constructor options for {@link MJKanbanController}. */
export interface MJKanbanControllerOptions extends BaseDisplayControllerOptions<KanbanViewConfigSpec> {
  Slots?: Partial<KanbanSlotHooks>;
}

const DEFAULT_KANBAN_CONFIG: KanbanViewConfigSpec = {
  groupByField: 'Status',
  includeUnassignedColumn: true,
  allowCardDrag: true,
  enableQuickAdd: true,
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const MIDNIGHT_UTC_RE = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$/;

/** Semantic CSS token cycle for column top accent strips (zero hardcoded colors). */
const COLUMN_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-warning)',
  'var(--mj-status-success)',
  'var(--mj-status-error)',
];

const MAX_PERCENT = 100; // Upper bound for progress & WIP bar fill percentage
const COMPACT_MILLION = 1_000_000; // Threshold for M compact suffix
const COMPACT_THOUSAND = 1_000; // Threshold for K compact suffix
const MAX_AVATAR_INITIALS = 2; // Standard two-letter monogram initials for avatar circles

/** Pure L1 vanilla DOM Kanban board controller. */
export class MJKanbanController extends BaseDisplayController<
  KanbanViewConfigSpec,
  KanbanControllerState,
  KanbanEventMap
> {
  public readonly Modality = 'Kanban';
  private readonly kanbanSlots: Partial<KanbanSlotHooks>;
  private lastProjection: KanbanBoardProjection | null = null;
  private collapsedColumns: string[];
  private collapsedSwimlanes: string[];
  private draggingCardId: string | null = null;
  private grabbedCardId: string | null = null;
  private grabbedTargetColKey: string | null = null;
  private columnLabelMap = new Map<string, string>();
  private grabbedOriginColKey: string | null = null;
  private activeQuickAddCellKey: string | null = null;

  constructor(options: MJKanbanControllerOptions = {}) {
    super(DEFAULT_KANBAN_CONFIG, options);
    this.kanbanSlots = { ...(options.Slots ?? {}) };
    this.collapsedColumns = [...(this.config.collapsedColumns ?? [])];
    this.collapsedSwimlanes = [...(this.config.collapsedSwimlanes ?? [])];
    this.MountIfProvided(options.Container);
  }

  public get Projection(): KanbanBoardProjection | null {
    return this.lastProjection;
  }

  /** Activates a card item; cancelable via `BeforeItemActivate`. */
  public ActivateItem(cardId: string): boolean {
    if (this.destroyed) return false;
    const rawRec = this.FindRecordByKey(cardId);
    const safeRec = rawRec ? this.StripDeniedFields(rawRec) : null;
    const before = new BeforeItemActivateEventArgs(this, cardId, safeRec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return false;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, cardId, safeRec));
    return true;
  }

  /** Moves a card across columns (and optional swimlane); cancelable via `BeforeCardMove`. */
  public MoveCard(cardId: string, toColumnKey: string, toSwimlaneKey?: string): boolean {
    if (this.destroyed) return false;
    const groupByField = this.config.groupByField ?? 'Status';
    const current = this.FindRecordByKey(cardId);
    if (!current) return false;

    const fromColumnKey = String(current[groupByField] ?? '__unassigned__');
    const swimField = this.config.swimlaneField ?? undefined;
    const fromSwimlaneKey = swimField ? String(current[swimField] ?? '__unassigned__') : undefined;

    const before = new BeforeCardMoveEventArgs(
      this,
      cardId,
      fromColumnKey,
      toColumnKey,
      fromSwimlaneKey,
      toSwimlaneKey,
    );
    if (!this.EmitBefore('BeforeCardMove', before)) {
      this.Announce(`Move canceled${before.CancelReason ? `: ${before.CancelReason}` : '.'}`);
      return false;
    }

    const snapshot = KanbanBoardStateMachine.ApplyOptimisticMove(
      this.records,
      {
        CardId: cardId,
        GroupByField: groupByField,
        FromColumnKey: fromColumnKey,
        ToColumnKey: toColumnKey,
        SwimlaneField: swimField,
        FromSwimlaneKey: fromSwimlaneKey,
        ToSwimlaneKey: toSwimlaneKey,
      },
      (rec) => ResolveRecordKey(rec, this.keyField, this.records.indexOf(rec)),
    );

    if (!snapshot.Changed) return false;
    this.records = snapshot.NextRecords;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter(
      'AfterCardMove',
      new AfterCardMoveEventArgs(this, cardId, fromColumnKey, toColumnKey, snapshot.FieldPatches, fromSwimlaneKey, toSwimlaneKey),
    );
    this.Announce(`Moved card ${cardId} to column ${toColumnKey}${toSwimlaneKey ? ` in swimlane ${toSwimlaneKey}` : ''}.`);
    return true;
  }

  /** Collapses or expands a Kanban column; cancelable via `BeforeColumnToggle`. */
  public ToggleColumn(columnKey: string): boolean {
    if (this.destroyed) return false;
    const isCollapsed = this.collapsedColumns.some((k) => k.toLowerCase() === columnKey.toLowerCase());
    const before = new BeforeColumnToggleEventArgs(this, columnKey, !isCollapsed);
    if (!this.EmitBefore('BeforeColumnToggle', before)) return false;

    this.collapsedColumns = KanbanBoardStateMachine.ToggleCollapsedKey(this.collapsedColumns, columnKey);
    this.config = { ...this.config, collapsedColumns: [...this.collapsedColumns] };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterColumnToggle', new AfterColumnToggleEventArgs(this, columnKey, !isCollapsed));
    this.Announce(`Column ${columnKey} ${!isCollapsed ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  /** Collapses or expands a horizontal Kanban swimlane. */
  public ToggleSwimlane(swimlaneKey: string): boolean {
    if (this.destroyed) return false;
    this.collapsedSwimlanes = KanbanBoardStateMachine.ToggleCollapsedKey(this.collapsedSwimlanes, swimlaneKey);
    this.config = { ...this.config, collapsedSwimlanes: [...this.collapsedSwimlanes] };
    if (this.IsMounted) this.Refresh();
    return true;
  }

  /** Adds a new card inline into `columnKey`; cancelable via `BeforeQuickAdd`. */
  public QuickAddCard(columnKey: string, title: string, swimlaneKey?: string): boolean {
    if (this.destroyed || !title.trim()) return false;
    const groupByField = this.config.groupByField ?? 'Status';
    const titleField = this.config.titleField ?? 'Name';
    const payload = KanbanBoardStateMachine.BuildQuickAddPayload({
      GroupByField: groupByField,
      ColumnKey: columnKey,
      TitleField: titleField,
      TitleValue: title.trim(),
      SwimlaneField: this.config.swimlaneField ?? undefined,
      SwimlaneKey: swimlaneKey,
    });

    const before = new BeforeQuickAddEventArgs(this, columnKey, title.trim(), payload, swimlaneKey);
    if (!this.EmitBefore('BeforeQuickAdd', before)) return false;

    const cardId = `quick-${this.records.length + 1}`;
    const newRecord: DisplayRecord = { [this.keyField]: cardId, ...before.Payload };
    this.records = [...this.records, newRecord];
    this.activeQuickAddCellKey = null;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterQuickAdd', new AfterQuickAddEventArgs(this, cardId, columnKey, newRecord, swimlaneKey));
    this.Announce(`Added card "${title.trim()}" to ${columnKey}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedColumns = [];
    this.collapsedSwimlanes = [];
    this.config = { ...this.config, collapsedColumns: [], collapsedSwimlanes: [] };
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    if (this.lastProjection) {
      this.collapsedColumns = this.lastProjection.Columns.map((c) => c.Key);
      this.config = { ...this.config, collapsedColumns: [...this.collapsedColumns] };
    }
    super.CollapseAll();
  }

  protected override OnConfigChange(): void {
    this.collapsedColumns = [...(this.config.collapsedColumns ?? [])];
    this.collapsedSwimlanes = [...(this.config.collapsedSwimlanes ?? [])];
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = KanbanGroupingEngine.Group(
      records,
      {
        GroupByField: this.config.groupByField ?? 'Status',
        ColumnOrder: this.config.columnOrder,
        IncludeUnassignedColumn: this.config.includeUnassignedColumn,
        UnassignedLabel: this.config.unassignedLabel,
        WipLimits: this.config.wipLimits,
        SortByField: this.config.sortByField,
        SortDirection: this.config.sortDirection,
        SwimlaneField: this.config.swimlaneField ?? undefined,
        SummaryField: this.config.summaryField ?? undefined,
        SummaryOp: this.config.summaryOp,
        CollapsedColumns: this.collapsedColumns,
        CollapsedSwimlanes: this.collapsedSwimlanes,
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
    this.lastProjection = projection;

    const board = CreateHtmlElement(doc, 'div', {
      class: `mj-kb-shell${this.config.compactMode ? ' mj-kb-shell--compact' : ''}`,
      role: 'group',
      'aria-label': this.ariaLabel,
      'data-mj-kanban': 'true',
    });

    if (projection.RestrictedByFls) {
      board.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-kb-alert' }, 'Kanban grouping field is restricted.'));
      content.appendChild(board);
      return;
    }

    const allCards: HTMLElement[] = [];
    const columnKeys = projection.Columns.map((c) => c.Key);
    this.columnLabelMap = new Map(projection.Columns.map((c) => [c.Key.toLowerCase(), c.Label || c.Key]));
    const swimlaneKeys = projection.Swimlanes.map((s) => s.Key);

    if (projection.Swimlanes.length > 0) {
      const lanesWrap = CreateHtmlElement(doc, 'div', { class: 'mj-kb-swimlanes' });
      for (const lane of projection.Swimlanes) {
        lanesWrap.appendChild(this.renderSwimlane(doc, lane, columnKeys, swimlaneKeys, allCards));
      }
      board.appendChild(lanesWrap);
    } else {
      const colsWrap = CreateHtmlElement(doc, 'div', {
        class: 'mj-kb-board',
        'data-mj-kanban-columns': 'true',
      });
      projection.Columns.forEach((col, colIdx) => {
        colsWrap.appendChild(this.renderColumn(doc, col, colIdx, columnKeys, swimlaneKeys, undefined, allCards));
      });
      board.appendChild(colsWrap);
    }

    SetRovingTabIndex(allCards, 0);
    content.appendChild(board);
  }

  private renderSwimlane(
    doc: Document,
    lane: KanbanSwimlane,
    columnKeys: readonly string[],
    swimlaneKeys: readonly string[],
    allCards: HTMLElement[],
  ): HTMLElement {
    const laneEl = CreateHtmlElement(doc, 'section', {
      class: `mj-kb-swimlane${lane.IsCollapsed ? ' is-collapsed' : ''}`,
      'data-swimlane-key': lane.Key,
      'aria-label': lane.Label,
    });

    const header = CreateHtmlElement(doc, 'header', { class: 'mj-kb-swimlane-header' });
    const toggleBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-kb-swimlane-toggle',
      'aria-expanded': String(!lane.IsCollapsed),
      'aria-label': `${lane.IsCollapsed ? 'Expand' : 'Collapse'} ${lane.Label} swimlane`,
    });
    toggleBtn.appendChild(CreateHtmlElement(doc, 'i', {
      class: `fa-solid ${lane.IsCollapsed ? 'fa-chevron-right' : 'fa-chevron-down'}`,
      'aria-hidden': 'true',
    }));
    toggleBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-swimlane-title' }, lane.Label));
    this.Listen(toggleBtn, 'click', () => this.ToggleSwimlane(lane.Key));
    header.appendChild(toggleBtn);

    const meta = CreateHtmlElement(doc, 'div', { class: 'mj-kb-swimlane-meta' });
    meta.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-count-pill' }, String(lane.TotalRecords)));
    if (lane.SummaryValue != null) {
      meta.appendChild(
        CreateHtmlElement(
          doc,
          'span',
          { class: 'mj-kb-summary-chip' },
          this.formatSummaryNumber(lane.SummaryValue, this.config.summaryFormat),
        ),
      );
    }
    header.appendChild(meta);
    laneEl.appendChild(header);

    if (!lane.IsCollapsed) {
      const colsWrap = CreateHtmlElement(doc, 'div', {
        class: 'mj-kb-board mj-kb-board--in-lane',
        'data-mj-kanban-columns': 'true',
      });
      lane.Columns.forEach((col, colIdx) => {
        colsWrap.appendChild(this.renderColumn(doc, col, colIdx, columnKeys, swimlaneKeys, lane.Key, allCards));
      });
      laneEl.appendChild(colsWrap);
    }

    return laneEl;
  }

  private renderColumn(
    doc: Document,
    col: KanbanColumn,
    colIdx: number,
    columnKeys: readonly string[],
    swimlaneKeys: readonly string[],
    swimlaneKey: string | undefined,
    allCards: HTMLElement[],
  ): HTMLElement {
    const isAtWip = col.WipLimit !== undefined && col.WipLimit > 0 && col.Count === col.WipLimit;
    const colClasses = [
      'mj-kb-col',
      col.IsCollapsed ? 'mj-kb-col--collapsed' : '',
      col.IsOverWipLimit ? 'mj-kb-col--wip-over' : (isAtWip ? 'mj-kb-col--wip-at' : ''),
    ].filter(Boolean).join(' ');

    const colEl = CreateHtmlElement(doc, 'section', {
      class: colClasses,
      role: 'group',
      'aria-label': `${col.Label} (${col.Count} cards)`,
      'data-column-key': col.Key,
      'data-collapsed': String(col.IsCollapsed),
      ...(this.grabbedCardId && this.grabbedTargetColKey && IdsEqual(this.grabbedTargetColKey, col.Key)
        ? { 'data-mj-drop-target': 'true' }
        : {}),
    });

    const accentToken = col.IsUnassigned
      ? 'var(--mj-text-muted)'
      : COLUMN_ACCENT_TOKENS[colIdx % COLUMN_ACCENT_TOKENS.length]!;
    colEl.style.setProperty('--mj-kb-col-accent', accentToken);

    // Drag & drop wiring on column section (works for collapsed rails and open columns alike)
    if (this.config.allowCardDrag !== false) {
      this.Listen(colEl, 'dragenter', (ev) => {
        ev.preventDefault();
        colEl.classList.add('is-drag-over');
      });
      this.Listen(colEl, 'dragover', (ev) => {
        ev.preventDefault();
        colEl.classList.add('is-drag-over');
      });
      this.Listen(colEl, 'dragleave', (ev) => {
        const de = ev as DragEvent;
        const related = de.relatedTarget as Node | null;
        if (!related || !colEl.contains(related)) {
          colEl.classList.remove('is-drag-over');
        }
      });
      this.Listen(colEl, 'drop', (ev) => {
        ev.preventDefault();
        colEl.classList.remove('is-drag-over');
        const de = ev as DragEvent;
        const cardId = this.draggingCardId ?? de.dataTransfer?.getData('text/plain') ?? '';
        this.draggingCardId = null;
        if (cardId) {
          this.MoveCard(cardId, col.Key, swimlaneKey);
        }
      });
    }

    // Collapsed 44px vertical rail
    if (col.IsCollapsed) {
      const railBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-kb-rail-btn',
        'aria-expanded': 'false',
        'aria-label': `Expand ${col.Label} (${col.Count})`,
        'data-mj-column-toggle': col.Key,
      });
      railBtn.appendChild(CreateHtmlElement(doc, 'i', {
        class: 'fa-solid fa-chevron-right mj-kb-rail-icon',
        'aria-hidden': 'true',
      }));
      railBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-count-pill' }, this.formatColumnCount(col)));
      railBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-rail-title' }, col.Label));
      this.Listen(railBtn, 'click', () => this.ToggleColumn(col.Key));
      colEl.appendChild(railBtn);
      return colEl;
    }

    // Colored top accent strip
    colEl.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-accent', 'aria-hidden': 'true' }));

    // Column header (custom slot or default with SINGLE crisp count badge)
    const header = CreateHtmlElement(doc, 'header', { class: 'mj-kb-col-header' });
    if (this.kanbanSlots.RenderColumnHeader) {
      this.kanbanSlots.RenderColumnHeader(header, col, swimlaneKey);
    } else {
      const topRow = CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-header-top' });
      const titleGroup = CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-title-group' });
      titleGroup.appendChild(CreateHtmlElement(doc, 'span', {
        class: `mj-kb-stage-dot${col.IsUnassigned ? ' is-hollow' : ''}`,
        'aria-hidden': 'true',
      }));
      titleGroup.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-title', title: col.Label }, col.Label));
      topRow.appendChild(titleGroup);

      const actions = CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-actions' });
      const countClass = col.IsOverWipLimit
        ? 'mj-kb-count-pill is-wip-over'
        : isAtWip
          ? 'mj-kb-count-pill is-wip-at'
          : 'mj-kb-count-pill';
      actions.appendChild(CreateHtmlElement(doc, 'span', { class: countClass, 'data-mj-col-count': 'true' }, this.formatColumnCount(col)));

      const toggleBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-kb-col-toggle',
        'aria-expanded': 'true',
        'aria-label': `Collapse ${col.Label} column`,
        title: `Collapse ${col.Label}`,
        'data-mj-column-toggle': col.Key,
      });
      toggleBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-chevron-left', 'aria-hidden': 'true' }));
      this.Listen(toggleBtn, 'click', () => this.ToggleColumn(col.Key));
      actions.appendChild(toggleBtn);
      topRow.appendChild(actions);
      header.appendChild(topRow);

      // WIP progress meter
      if (col.WipLimit !== undefined && col.WipLimit > 0) {
        const pct = Math.min(MAX_PERCENT, Math.round((col.Count / col.WipLimit) * MAX_PERCENT));
        const meter = CreateHtmlElement(doc, 'div', {
          class: 'mj-kb-wip-meter',
          'aria-label': `WIP ${col.Count} of ${col.WipLimit}`,
        });
        const fill = CreateHtmlElement(doc, 'div', { class: 'mj-kb-wip-meter-fill' });
        fill.style.width = `${pct}%`;
        meter.appendChild(fill);
        header.appendChild(meter);
      }

      // Column summary metric row
      if (col.SummaryValue != null) {
        const summaryRow = CreateHtmlElement(doc, 'div', { class: 'mj-kb-col-summary' });
        const label = this.config.summaryField ?? 'Total';
        summaryRow.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-col-summary-label' }, label));
        summaryRow.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-kb-col-summary-value' },
            this.formatSummaryNumber(col.SummaryValue, this.config.summaryFormat),
          ),
        );
        header.appendChild(summaryRow);
      }
    }
    colEl.appendChild(header);

    // Over-WIP ARIA alert banner
    if (col.IsOverWipLimit) {
      colEl.appendChild(
        CreateHtmlElement(
          doc,
          'span',
          { class: 'mj-kb-wip-alert', 'data-mj-wip-alert': 'true' },
          `WIP limit exceeded (${col.Count}/${col.WipLimit})`,
        ),
      );
    }

    // Cards list
    const list = CreateHtmlElement(doc, 'div', {
      class: 'mj-kb-cards',
      role: 'list',
      'aria-label': `${col.Label} cards`,
    });

    if (col.Records.length === 0) {
      list.appendChild(
        CreateHtmlElement(
          doc,
          'div',
          { class: 'mj-kb-empty-col' },
          this.config.allowCardDrag !== false ? 'Drop cards here' : 'No cards',
        ),
      );
    } else {
      col.Records.forEach((rec, idx) => {
        const cardId = ResolveRecordKey(rec, this.keyField, idx);
        const cardEl = this.renderCard(doc, rec, cardId, col.Key, columnKeys, swimlaneKey, swimlaneKeys, allCards);
        allCards.push(cardEl);
        list.appendChild(cardEl);
      });
    }
    colEl.appendChild(list);

    // Column footer (custom slot or optional inline quick-add)
    const cellKey = `${swimlaneKey ?? '__root__'}::${col.Key}`;
    if (this.kanbanSlots.RenderColumnFooter || this.config.enableQuickAdd !== false) {
      const footer = CreateHtmlElement(doc, 'footer', { class: 'mj-kb-col-footer' });
      if (this.kanbanSlots.RenderColumnFooter) {
        this.kanbanSlots.RenderColumnFooter(footer, col, swimlaneKey);
      } else if (this.activeQuickAddCellKey === cellKey) {
        footer.appendChild(this.renderQuickAddForm(doc, col, swimlaneKey));
      } else {
        const addBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-kb-quick-add-btn',
          'data-mj-quick-add-trigger': col.Key,
        });
        addBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-plus', 'aria-hidden': 'true' }));
        addBtn.appendChild(CreateHtmlElement(doc, 'span', undefined, 'Add card'));
        this.Listen(addBtn, 'click', () => {
          this.activeQuickAddCellKey = cellKey;
          this.Refresh();
          const escapedColKey = col.Key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          const input = this.contentElement?.querySelector<HTMLInputElement>(`[data-mj-quick-add-input="${escapedColKey}"]`);
          input?.focus();
        });
        footer.appendChild(addBtn);
      }
      colEl.appendChild(footer);
    }

    return colEl;
  }

  private renderQuickAddForm(doc: Document, col: KanbanColumn, swimlaneKey?: string): HTMLElement {
    const form = CreateHtmlElement(doc, 'div', { class: 'mj-kb-quick-add-box' });
    const input = CreateHtmlElement(doc, 'input', {
      type: 'text',
      class: 'mj-kb-quick-add-input',
      placeholder: `Add to ${col.Label}…`,
      'aria-label': `Quick add card to ${col.Label}`,
      'data-mj-quick-add-input': col.Key,
    });
    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-kb-quick-add-actions' });
    const submitBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-kb-quick-add-submit',
    }, 'Add');
    const cancelBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-kb-quick-add-cancel',
    }, 'Cancel');

    const submit = (): void => {
      const trimmed = input.value.trim();
      if (trimmed) {
        this.QuickAddCard(col.Key, trimmed, swimlaneKey);
      }
    };

    this.Listen(submitBtn, 'click', submit);
    this.Listen(cancelBtn, 'click', () => {
      this.activeQuickAddCellKey = null;
      this.Refresh();
    });
    this.Listen(input, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Enter') {
        ke.preventDefault();
        submit();
      } else if (ke.key === 'Escape') {
        ke.preventDefault();
        this.activeQuickAddCellKey = null;
        this.Refresh();
      }
    });

    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    form.appendChild(input);
    form.appendChild(actions);
    return form;
  }

  private renderCard(
    doc: Document,
    rec: DisplayRecord,
    cardId: string,
    columnKey: string,
    columnKeys: readonly string[],
    swimlaneKey: string | undefined,
    swimlaneKeys: readonly string[],
    allCards: HTMLElement[],
  ): HTMLElement {
    const titleField = this.config.titleField ?? this.schema?.TitleField ?? 'Name';
    const title = this.formatCleanField(rec, titleField) || cardId;
    const isSelected = this.IsKeySelected(cardId);
    const draggable = this.config.allowCardDrag !== false;

    const isGrabbed = this.grabbedCardId !== null && IdsEqual(this.grabbedCardId, cardId);
    const card = CreateHtmlElement(doc, 'div', {
      class: `mj-kb-card${isSelected ? ' is-selected' : ''}`,
      role: 'listitem',
      'data-selected': String(isSelected),
      'data-mj-grabbed': String(isGrabbed),
      'aria-label': `${title}, in column ${this.resolveColumnLabel(columnKey)}`,
      'data-card-id': cardId,
      'data-column-key': columnKey,
      ...(draggable ? { draggable: 'true' } : {}),
    });
    this.RegisterItemElement(cardId, card);

    const customCardRenderer = this.kanbanSlots.RenderCard ?? this.kanbanSlots.RenderKanbanCard;
    if (customCardRenderer) {
      customCardRenderer(card, this.StripDeniedFields(rec), cardId);
    } else {
      this.renderDefaultCardBody(doc, card, rec, title, draggable);
    }

    if (draggable && columnKeys.length > 1) {
      const a11yMoveBar = CreateHtmlElement(doc, 'div', {
        class: 'mj-a11y-bar-actions',
        'data-mj-kb-move-controls': cardId,
      });

      const grabBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-a11y-grab-btn',
        tabindex: '-1',
        'aria-pressed': String(isGrabbed),
        'aria-label': isGrabbed
          ? `Drop ${title} in ${this.resolveColumnLabel(this.grabbedTargetColKey ?? columnKey)}`
          : `Pick up ${title} to move across columns`,
        'data-mj-grab-btn': cardId,
      }, isGrabbed ? 'Drop' : 'Grab');

      this.Listen(grabBtn, 'click', (e) => {
        e.stopPropagation();
        this.toggleGrabCard(cardId, title, columnKey, columnKeys, swimlaneKey);
      });
      this.Listen(grabBtn, 'keydown', (e) => {
        const ke = e as KeyboardEvent;
        ke.stopPropagation();
        this.handleGrabKeydown(ke, cardId, title, columnKey, columnKeys, swimlaneKey);
      });
      a11yMoveBar.appendChild(grabBtn);

      const moveSelect = CreateHtmlElement(doc, 'select', {
        class: 'mj-a11y-move-select',
        tabindex: '-1',
        'aria-label': `Move ${title} to column`,
        'data-mj-move-select': cardId,
      });
      for (const colKey of columnKeys) {
        const opt = CreateHtmlElement(doc, 'option', { value: colKey }, this.resolveColumnLabel(colKey));
        if (IdsEqual(colKey, columnKey)) opt.selected = true;
        moveSelect.appendChild(opt);
      }
      this.Listen(moveSelect, 'click', (e) => e.stopPropagation());
      this.Listen(moveSelect, 'keydown', (e) => {
        const ke = e as KeyboardEvent;
        ke.stopPropagation();
        if (ke.key === 'Escape') {
          ke.preventDefault();
          FocusElementWithClearance(card);
        }
      });
      this.Listen(moveSelect, 'change', (e) => {
        e.stopPropagation();
        const nextCol = moveSelect.value;
        if (nextCol && !IdsEqual(nextCol, columnKey)) {
          this.RequestFocusKey(cardId);
          this.MoveCard(cardId, nextCol, swimlaneKey);
        }
      });
      a11yMoveBar.appendChild(moveSelect);
      card.appendChild(a11yMoveBar);
    }

    if (draggable) {
      this.Listen(card, 'dragstart', (ev) => {
        this.draggingCardId = cardId;
        card.classList.add('is-dragging');
        const de = ev as DragEvent;
        de.dataTransfer?.setData('text/plain', cardId);
      });
      this.Listen(card, 'dragend', () => {
        this.draggingCardId = null;
        card.classList.remove('is-dragging');
        this.contentElement?.querySelectorAll('.mj-kb-col.is-drag-over').forEach((el) => {
          el.classList.remove('is-drag-over');
        });
      });
    }

    this.Listen(card, 'click', () => this.SelectItems([cardId]));
    this.Listen(card, 'dblclick', () => this.ActivateItem(cardId));
    this.Listen(card, 'keydown', (ev) =>
      this.handleCardKeydown(ev as KeyboardEvent, cardId, columnKey, columnKeys, swimlaneKey, swimlaneKeys, allCards, card),
    );
    return card;
  }

  private renderDefaultCardBody(
    doc: Document,
    card: HTMLElement,
    rec: DisplayRecord,
    title: string,
    draggable: boolean,
  ): void {
    const priorityText = this.config.priorityField ? this.formatCleanField(rec, this.config.priorityField) : '';
    const badgeText = this.config.badgeField ? this.formatCleanField(rec, this.config.badgeField) : '';
    const subtitleText = this.config.subtitleField ? this.formatCleanField(rec, this.config.subtitleField) : '';
    const avatarText = this.config.avatarField ? this.formatCleanField(rec, this.config.avatarField) : '';
    const metricRaw = this.config.summaryField ? this.GetAllowedFieldValue(rec, this.config.summaryField) : undefined;
    const metricNum = typeof metricRaw === 'number' && Number.isFinite(metricRaw)
      ? metricRaw
      : (typeof metricRaw === 'string' && metricRaw.trim() !== '' && Number.isFinite(Number(metricRaw)) ? Number(metricRaw) : null);

    // Top row: subtle drag handle + priority / category pill
    if (draggable || priorityText || badgeText) {
      const topRow = CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-top' });
      const pills = CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-pills' });
      if (priorityText) {
        pills.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: `mj-kb-pill mj-kb-pill--${this.resolveSemanticTone(priorityText)}`, title: priorityText },
            priorityText,
          ),
        );
      }
      if (badgeText) {
        pills.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-kb-pill mj-kb-pill--brand', title: badgeText },
            badgeText,
          ),
        );
      }
      topRow.appendChild(pills);

      if (draggable) {
        const grip = CreateHtmlElement(doc, 'span', {
          class: 'mj-kb-drag-handle',
          'aria-hidden': 'true',
          title: 'Drag card to move',
        });
        grip.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-grip-vertical' }));
        topRow.appendChild(grip);
      }
      card.appendChild(topRow);
    }

    // Card title (strict overflow protection)
    card.appendChild(
      CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-title', 'data-mj-kanban-card-title': 'true', title }, title),
    );

    // Optional subtitle
    if (subtitleText) {
      card.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-subtitle', title: subtitleText }, subtitleText));
    }

    // Optional progress bar
    if (this.config.progressField) {
      const rawProg = this.GetAllowedFieldValue(rec, this.config.progressField);
      const progNum = typeof rawProg === 'number' ? rawProg : Number(rawProg);
      if (Number.isFinite(progNum)) {
        const clamped = Math.max(0, Math.min(MAX_PERCENT, Math.round(progNum)));
        const bar = CreateHtmlElement(doc, 'div', {
          class: 'mj-kb-card-progress',
          role: 'progressbar',
          'aria-valuenow': String(clamped),
          'aria-valuemin': '0',
          'aria-valuemax': String(MAX_PERCENT),
        });
        const fill = CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-progress-fill' });
        fill.style.width = `${clamped}%`;
        bar.appendChild(fill);
        card.appendChild(bar);
      }
    }

    // Optional due date, metric, and avatar footer
    const dueInfo = this.config.dueDateField ? this.formatDueDate(rec, this.config.dueDateField) : null;
    if (dueInfo || metricNum !== null || avatarText) {
      const footer = CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-footer' });
      const left = CreateHtmlElement(doc, 'div', { class: 'mj-kb-card-footer-left' });
      if (metricNum !== null) {
        left.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-kb-card-metric' },
            this.formatSummaryNumber(metricNum, this.config.summaryFormat),
          ),
        );
      }
      if (dueInfo) {
        const dueEl = CreateHtmlElement(doc, 'span', {
          class: `mj-kb-card-due${dueInfo.IsOverdue ? ' is-overdue' : ''}`,
          title: dueInfo.Label,
        });
        dueEl.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-regular fa-calendar', 'aria-hidden': 'true' }));
        dueEl.appendChild(CreateHtmlElement(doc, 'span', undefined, dueInfo.Label));
        left.appendChild(dueEl);
      }
      footer.appendChild(left);

      if (avatarText) {
        const avatarGroup = CreateHtmlElement(doc, 'span', { class: 'mj-kb-avatar-group', title: avatarText });
        avatarGroup.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-avatar-circle' }, this.extractInitials(avatarText)));
        avatarGroup.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-kb-avatar-name' }, avatarText));
        footer.appendChild(avatarGroup);
      }
      card.appendChild(footer);
    }
  }

  private resolveColumnLabel(colKey: string): string {
    return this.columnLabelMap.get(colKey.toLowerCase()) ?? colKey;
  }

  private toggleGrabCard(
    cardId: string,
    title: string,
    columnKey: string,
    columnKeys: readonly string[],
    swimlaneKey: string | undefined,
  ): void {
    if (this.grabbedCardId && IdsEqual(this.grabbedCardId, cardId)) {
      const target = this.grabbedTargetColKey ?? columnKey;
      this.grabbedCardId = null;
      this.grabbedTargetColKey = null;
      this.grabbedOriginColKey = null;
      if (!IdsEqual(target, columnKey)) {
        this.RequestFocusKey(cardId);
        this.MoveCard(cardId, target, swimlaneKey);
      } else {
        this.RequestFocusKey(cardId, 'data-mj-grab-btn', cardId);
        if (this.IsMounted) this.Refresh();
        this.Announce(`Dropped ${title} in ${this.resolveColumnLabel(target)}.`);
      }
      return;
    }
    this.grabbedCardId = cardId;
    this.grabbedOriginColKey = columnKey;
    this.grabbedTargetColKey = columnKey;
    this.RequestFocusKey(cardId, 'data-mj-grab-btn', cardId);
    if (this.IsMounted) this.Refresh();
    const colIdx = columnKeys.findIndex((k) => IdsEqual(k, columnKey));
    this.Announce(
      `Picked up ${title} from ${this.resolveColumnLabel(columnKey)} (column ${colIdx + 1} of ${columnKeys.length}). Use Left or Right arrow to choose a column, Space to drop, Escape to cancel.`,
    );
  }

  private handleGrabKeydown(
    ev: KeyboardEvent,
    cardId: string,
    title: string,
    columnKey: string,
    columnKeys: readonly string[],
    swimlaneKey: string | undefined,
  ): void {
    const isGrabbed = this.grabbedCardId !== null && IdsEqual(this.grabbedCardId, cardId);
    if (ev.key === ' ') {
      ev.preventDefault();
      this.toggleGrabCard(cardId, title, columnKey, columnKeys, swimlaneKey);
      return;
    }
    if (!isGrabbed) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.grabbedCardId = null;
      this.grabbedTargetColKey = null;
      this.grabbedOriginColKey = null;
      this.RequestFocusKey(cardId, 'data-mj-grab-btn', cardId);
      if (this.IsMounted) this.Refresh();
      this.Announce(`Move canceled for ${title}.`);
      return;
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      const activeCol = this.grabbedTargetColKey ?? columnKey;
      const idx = columnKeys.findIndex((k) => IdsEqual(k, activeCol));
      const nextIdx = Math.max(0, Math.min(columnKeys.length - 1, idx + (ev.key === 'ArrowRight' ? 1 : -1)));
      const targetCol = columnKeys[nextIdx];
      if (targetCol) {
        this.grabbedTargetColKey = targetCol;
        const colEls = this.rootElement?.querySelectorAll<HTMLElement>('[data-column-key]') ?? [];
        for (const el of colEls) {
          if (IdsEqual(el.getAttribute('data-column-key') ?? '', targetCol)) {
            el.setAttribute('data-mj-drop-target', 'true');
          } else {
            el.removeAttribute('data-mj-drop-target');
          }
        }
        this.Announce(`${title} over column ${this.resolveColumnLabel(targetCol)} (column ${nextIdx + 1} of ${columnKeys.length}). Press Space to drop.`);
      }
    }
  }

  private handleCardKeydown(
    ev: KeyboardEvent,
    cardId: string,
    columnKey: string,
    columnKeys: readonly string[],
    swimlaneKey: string | undefined,
    swimlaneKeys: readonly string[],
    allCards: HTMLElement[],
    card: HTMLElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    if (ev.altKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      ev.preventDefault();
      const idx = columnKeys.findIndex((k) => IdsEqual(k, columnKey));
      const nextIdx = ev.key === 'ArrowRight' ? idx + 1 : idx - 1;
      const targetCol = columnKeys[nextIdx];
      if (targetCol) this.MoveCard(cardId, targetCol, swimlaneKey);
      return;
    }
    if (ev.altKey && swimlaneKeys.length > 0 && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault();
      const idx = swimlaneKeys.findIndex((k) => IdsEqual(k, swimlaneKey));
      const nextIdx = ev.key === 'ArrowDown' ? idx + 1 : idx - 1;
      const targetLane = swimlaneKeys[nextIdx];
      if (targetLane) this.MoveCard(cardId, columnKey, targetLane);
      return;
    }

    if ((ev.key === 'm' || ev.key === 'M') && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      const sel = card.querySelector<HTMLElement>('[data-mj-move-select]');
      if (sel) {
        ev.preventDefault();
        FocusElementWithClearance(sel);
        return;
      }
    }
    const colCards = allCards.filter((el) => IdsEqual(el.getAttribute('data-column-key') ?? '', columnKey));
    const colPos = colCards.indexOf(card);

    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (colCards.length > 0) {
        const nextColPos = Math.max(0, Math.min(colCards.length - 1, colPos + (ev.key === 'ArrowDown' ? 1 : -1)));
        const target = colCards[nextColPos];
        if (target) {
          SetRovingTabIndex(allCards, allCards.indexOf(target));
          FocusElementWithClearance(target);
        }
      }
    } else if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      const curColIdx = columnKeys.findIndex((k) => IdsEqual(k, columnKey));
      const step = ev.key === 'ArrowRight' ? 1 : -1;
      for (let i = curColIdx + step; i >= 0 && i < columnKeys.length; i += step) {
        const candidateCards = allCards.filter((el) => IdsEqual(el.getAttribute('data-column-key') ?? '', columnKeys[i]!));
        if (candidateCards.length > 0) {
          const target = candidateCards[Math.min(Math.max(0, colPos), candidateCards.length - 1)]!;
          SetRovingTabIndex(allCards, allCards.indexOf(target));
          FocusElementWithClearance(target);
          break;
        }
      }
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      const target = colCards[0];
      if (target) {
        SetRovingTabIndex(allCards, allCards.indexOf(target));
        FocusElementWithClearance(target);
      }
    } else if (ev.key === 'End') {
      ev.preventDefault();
      const target = colCards[colCards.length - 1];
      if (target) {
        SetRovingTabIndex(allCards, allCards.indexOf(target));
        FocusElementWithClearance(target);
      }
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      this.SelectItems([cardId]);
      this.ActivateItem(cardId);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      if ((ev.shiftKey || (this.grabbedCardId && IdsEqual(this.grabbedCardId, cardId))) && columnKeys.length > 1) {
        const cardTitle = card.getAttribute('aria-label')?.split(', in column ')[0] ?? cardId;
        this.toggleGrabCard(cardId, cardTitle, columnKey, columnKeys, swimlaneKey);
      } else {
        this.SelectItems([cardId]);
      }
    } else if (ev.key === 'Escape' && this.grabbedCardId) {
      ev.preventDefault();
      this.grabbedCardId = null;
      this.grabbedTargetColKey = null;
      this.grabbedOriginColKey = null;
      this.Refresh();
      this.Announce('Card move canceled.');
    }
  }

  private formatColumnCount(col: KanbanColumn): string {
    return col.WipLimit !== undefined && col.WipLimit > 0
      ? `${col.Count}/${col.WipLimit}`
      : String(col.Count);
  }

  private formatCleanField(rec: DisplayRecord, fieldName: string): string {
    const raw = this.GetAllowedFieldValue(rec, fieldName);
    if (raw === null || raw === undefined) return '';
    if (raw instanceof Date) {
      return Number.isNaN(raw.getTime()) ? '' : this.formatShortDate(raw);
    }
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw.toLocaleString() : '';
    }
    const text = FormatPlainValue(raw).trim();
    if (!text) return '';
    if (ISO_TIMESTAMP_RE.test(text)) {
      const parsed = ToCalendarDate(text, BARE_DATE_PATTERN.test(text) || MIDNIGHT_UTC_RE.test(text));
      if (parsed) return this.formatShortDate(parsed);
    }
    return text;
  }

  private formatDueDate(rec: DisplayRecord, fieldName: string): { Label: string; IsOverdue: boolean } | null {
    const raw: DisplayFieldValue = this.GetAllowedFieldValue(rec, fieldName);
    if (raw === null || raw === undefined || raw === '') return null;
    const dateOnly = typeof raw === 'string' && (BARE_DATE_PATTERN.test(raw.trim()) || MIDNIGHT_UTC_RE.test(raw.trim()));
    const dt = ToCalendarDate(raw, dateOnly);
    if (!dt) return null;
    const todayNum = DayKey(StartOfDay(new Date()));
    const dueNum = DayKey(StartOfDay(dt));
    return {
      Label: this.formatShortDate(dt),
      IsOverdue: dueNum < todayNum,
    };
  }

  private formatShortDate(dt: Date): string {
    return `${SHORT_MONTHS[dt.getMonth()] ?? 'Jan'} ${dt.getDate()}, ${dt.getFullYear()}`;
  }

  private formatSummaryNumber(value: number, fmt?: PivotNumberFormat): string {
    if (!Number.isFinite(value)) return '0';
    switch (fmt) {
      case 'currency':
        return `$${this.formatCompactOrFixed(value)}`;
      case 'percent':
        return `${Math.round(value * MAX_PERCENT)}%`;
      case 'integer':
        return Math.round(value).toLocaleString();
      case 'compact':
        return this.formatCompactOrFixed(value);
      default:
        return Math.abs(value) >= COMPACT_THOUSAND ? this.formatCompactOrFixed(value) : value.toLocaleString();
    }
  }

  private formatCompactOrFixed(value: number): string {
    const abs = Math.abs(value);
    if (abs >= COMPACT_MILLION) return `${(value / COMPACT_MILLION).toFixed(1)}M`;
    if (abs >= COMPACT_THOUSAND) return `${(value / COMPACT_THOUSAND).toFixed(1)}K`;
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  private resolveSemanticTone(text: string): 'error' | 'warning' | 'info' | 'success' | 'neutral' {
    const lower = text.trim().toLowerCase();
    if (/^(urgent|critical|blocker|high|p0|p1|overdue|failed|error)$/.test(lower)) return 'error';
    if (/^(medium|med|normal|p2|warning|pending|review)$/.test(lower)) return 'warning';
    if (/^(low|minor|p3|p4|info|backlog|open)$/.test(lower)) return 'info';
    if (/^(done|complete|completed|shipped|resolved|approved|active)$/.test(lower)) return 'success';
    return 'neutral';
  }

  private extractInitials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0]!.slice(0, MAX_AVATAR_INITIALS).toUpperCase();
    return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
  }
}
