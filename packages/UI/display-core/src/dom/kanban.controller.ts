/**
 * Pure L1 Vanilla DOM Kanban Controller (`MJKanbanController`).
 * Wraps L0 `KanbanGroupingEngine` & `KanbanBoardStateMachine`.
 *
 * Features:
 * - Columns + optional horizontal swimlanes, WIP limits & summary chips
 * - Optimistic `MoveCard` with synchronous `BeforeCardMove` veto & rollback
 * - Inline quick-add (`BeforeQuickAdd` / `AfterQuickAdd`) & collapsible columns
 * - Full WCAG 2.1 AA keyboard card move: `Alt+ArrowRight`/`Alt+ArrowLeft` moves focused card
 *   across columns, `Alt+ArrowDown`/`Alt+ArrowUp` across swimlanes, with live-region announcements!
 */

import { KanbanBoardStateMachine } from '../engines/kanban-board-state.engine.js';
import {
  KanbanGroupingEngine,
  type KanbanBoardProjection,
  type KanbanColumn,
} from '../engines/kanban-grouping.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { KanbanViewConfigSpec } from '../types/display-config.js';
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
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterCardMoveEventArgs,
  AfterColumnToggleEventArgs,
  AfterQuickAddEventArgs,
  BeforeCardMoveEventArgs,
  BeforeColumnToggleEventArgs,
  BeforeQuickAddEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Optional Kanban DOM mount slots. */
export interface KanbanSlotHooks extends DisplaySlotHooks {
  RenderKanbanCard?: (container: HTMLElement, record: DisplayRecord, cardId: string) => void;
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
  private draggingCardId: string | null = null;

  constructor(options: MJKanbanControllerOptions = {}) {
    super(DEFAULT_KANBAN_CONFIG, options);
    this.kanbanSlots = { ...(options.Slots ?? {}) };
    this.collapsedColumns = [...(this.config.collapsedColumns ?? [])];
    this.MountIfProvided(options.Container);
  }

  public get Projection(): KanbanBoardProjection | null {
    return this.lastProjection;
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
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterQuickAdd', new AfterQuickAddEventArgs(this, cardId, columnKey, newRecord, swimlaneKey));
    this.Announce(`Added card "${title.trim()}" to ${columnKey}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedColumns = [];
    this.config = { ...this.config, collapsedColumns: [] };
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
        CollapsedSwimlanes: this.config.collapsedSwimlanes,
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
    this.lastProjection = projection;

    const board = CreateHtmlElement(doc, 'div', {
      role: 'region',
      'aria-label': this.ariaLabel,
      'data-mj-kanban': 'true',
    });

    if (projection.RestrictedByFls) {
      board.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert' }, 'Kanban grouping field is restricted.'));
      content.appendChild(board);
      return;
    }

    const allCards: HTMLElement[] = [];
    const columnKeys = projection.Columns.map((c) => c.Key);
    const swimlaneKeys = projection.Swimlanes.map((s) => s.Key);

    if (projection.Swimlanes.length > 0) {
      for (const lane of projection.Swimlanes) {
        const laneEl = CreateHtmlElement(doc, 'section', { 'data-swimlane-key': lane.Key, 'aria-label': lane.Label });
        laneEl.appendChild(CreateHtmlElement(doc, 'h3', undefined, `${lane.Label} (${lane.TotalRecords})`));
        const colsWrap = CreateHtmlElement(doc, 'div', { 'data-mj-kanban-columns': 'true' });
        for (const col of lane.Columns) {
          colsWrap.appendChild(this.renderColumn(doc, col, columnKeys, swimlaneKeys, lane.Key, allCards));
        }
        laneEl.appendChild(colsWrap);
        board.appendChild(laneEl);
      }
    } else {
      const colsWrap = CreateHtmlElement(doc, 'div', { 'data-mj-kanban-columns': 'true' });
      for (const col of projection.Columns) {
        colsWrap.appendChild(this.renderColumn(doc, col, columnKeys, [], undefined, allCards));
      }
      board.appendChild(colsWrap);
    }

    SetRovingTabIndex(allCards, 0);
    content.appendChild(board);
  }

  private renderColumn(
    doc: Document,
    col: KanbanColumn,
    columnKeys: readonly string[],
    swimlaneKeys: readonly string[],
    swimlaneKey: string | undefined,
    allCards: HTMLElement[],
  ): HTMLElement {
    const colEl = CreateHtmlElement(doc, 'section', {
      role: 'group',
      'aria-label': `${col.Label} (${col.Count}${col.WipLimit ? ` of ${col.WipLimit}` : ''})`,
      'data-column-key': col.Key,
      'data-wip-over': String(col.IsOverWipLimit),
      'data-collapsed': String(col.IsCollapsed),
    });

    const headerBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      'aria-expanded': String(!col.IsCollapsed),
      'data-mj-column-toggle': col.Key,
    }, `${col.Label} (${col.Count}${col.WipLimit ? `/${col.WipLimit}` : ''})`);
    this.Listen(headerBtn, 'click', () => this.ToggleColumn(col.Key));
    colEl.appendChild(headerBtn);

    if (this.config.allowCardDrag !== false) {
      this.Listen(colEl, 'dragover', (ev) => {
        ev.preventDefault();
      });
      this.Listen(colEl, 'drop', (ev) => {
        ev.preventDefault();
        const de = ev as DragEvent;
        const cardId = this.draggingCardId ?? de.dataTransfer?.getData('text/plain') ?? '';
        this.draggingCardId = null;
        if (cardId) {
          this.MoveCard(cardId, col.Key, swimlaneKey);
        }
      });
    }

    if (col.IsOverWipLimit) {
      colEl.appendChild(CreateHtmlElement(doc, 'span', { role: 'alert', 'data-mj-wip-alert': 'true' }, 'WIP limit exceeded'));
    }

    if (!col.IsCollapsed) {
      const list = CreateHtmlElement(doc, 'div', { role: 'list', 'aria-label': `${col.Label} cards` });
      col.Records.forEach((rec, idx) => {
        const cardId = ResolveRecordKey(rec, this.keyField, idx);
        const cardEl = this.renderCard(doc, rec, cardId, col.Key, columnKeys, swimlaneKey, swimlaneKeys, allCards);
        allCards.push(cardEl);
        list.appendChild(cardEl);
      });
      colEl.appendChild(list);
    }
    return colEl;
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
    const titleField = this.config.titleField ?? 'Name';
    const title = this.GetAllowedFieldText(rec, titleField, cardId);
    const isSelected = this.IsKeySelected(cardId);
    const card = CreateHtmlElement(doc, 'article', {
      role: 'listitem',
      'aria-selected': String(isSelected),
      'aria-label': `${title}. Use Alt+Left or Alt+Right to move across columns.`,
      'data-card-id': cardId,
      'data-column-key': columnKey,
      'data-selected': String(isSelected),
      ...(this.config.allowCardDrag !== false ? { draggable: 'true' } : {}),
    });
    this.RegisterItemElement(cardId, card);

    if (this.kanbanSlots.RenderKanbanCard) {
      this.kanbanSlots.RenderKanbanCard(card, this.StripDeniedFields(rec), cardId);
    } else {
      card.appendChild(CreateHtmlElement(doc, 'div', { 'data-mj-kanban-card-title': 'true' }, title));
    }

    if (this.config.allowCardDrag !== false) {
      this.Listen(card, 'dragstart', (ev) => {
        this.draggingCardId = cardId;
        const de = ev as DragEvent;
        de.dataTransfer?.setData('text/plain', cardId);
      });
      this.Listen(card, 'dragend', () => {
        this.draggingCardId = null;
      });
    }

    this.Listen(card, 'click', () => this.SelectItems([cardId]));
    this.Listen(card, 'keydown', (ev) =>
      this.handleCardKeydown(ev as KeyboardEvent, cardId, columnKey, columnKeys, swimlaneKey, swimlaneKeys, allCards, card),
    );
    return card;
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
    const pos = allCards.indexOf(card);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      MoveRovingFocus(allCards, pos, 1);
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      MoveRovingFocus(allCards, pos, -1);
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      this.SelectItems([cardId]);
    }
  }
}
