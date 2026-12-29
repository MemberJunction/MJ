import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import { KanbanIdSet, KanbanIdsEqual } from '../utils/kanban-id.util';

/**
 * Aggregated numeric summary displayed in a Kanban column or swimlane header.
 */
export interface KanbanColumnSummary {
    /** Optional metric label (e.g. `"Sum(Total)"`, `"Est. Hours"`). */
    Label?: string;
    /** Pre-formatted display string (e.g. `"$42.5K"`, `"16.5h"`). */
    FormattedValue: string;
    /** Optional raw numeric value for consumer tooling or sorting. */
    RawValue?: number | null;
}

/**
 * A single card displayed on the Kanban board.
 *
 * @typeParam T Strongly-typed consumer payload attached to `Data`.
 */
export interface KanbanCardData<T = Record<string, unknown>> {
    /** Unique identifier for this card. */
    ID: string;
    /** Primary text displayed on the card. */
    Title: string;
    /** Secondary text displayed below the title. */
    Subtitle?: string;
    /** Optional semantic accent color (CSS custom property or color value). */
    Color?: string;
    /** Small badge text, e.g. priority level or category. */
    BadgeText?: string;
    /** Semantic color for the badge. */
    BadgeColor?: string;
    /** Text shown in the card footer, e.g. a due date or summary string. */
    FooterText?: string;
    /** The column key this card belongs to. */
    ColumnKey: string;
    /** Optional horizontal swimlane key when swimlanes are active. */
    SwimlaneKey?: string;
    /** Optional short record code / identifier shown above the title (e.g. `"ORD-4821"`). */
    MetadataID?: string;
    /** Optional priority label for semantic pill styling in default card layout. */
    Priority?: string;
    /** Optional primary KPI/metric text shown in the card footer (e.g. `"$21,400"`). */
    MetricText?: string;
    /** Optional due date display string shown in the card footer. */
    DueDateText?: string;
    /** Marks the due date indicator as overdue when true. */
    IsOverdue?: boolean;
    /** Optional 1-2 character avatar initials displayed in the card footer. */
    AvatarText?: string;
    /** Optional owner/assignee display label paired with `AvatarText`. */
    AvatarLabel?: string;
    /** Optional completion percentage (`0` to `100`) rendered as a slim progress bar. */
    ProgressPercent?: number | null;
    /** Strongly-typed consumer payload passed through with all card events. */
    Data?: T;
}

/**
 * Defines a single column on the Kanban board.
 */
export interface KanbanColumnDef {
    /** Unique key identifying this column. Cards with matching `ColumnKey` appear here. */
    Key: string;
    /** Display label shown in the column header. */
    Label: string;
    /** Semantic stage dot color (CSS custom property or color value). */
    Color?: string;
    /** When true, renders an outlined hollow 8px stage dot (e.g. Open / Backlog). */
    HollowDot?: boolean;
    /** Optional Work-In-Progress limit ceiling for warning / over-limit styling. */
    WipLimit?: number;
    /** Optional column header metric summary chip (e.g. `"$78,900"`). */
    Summary?: KanbanColumnSummary;
    /** Whether cards may be dropped into this column (defaults to `true`). */
    CanDrop?: boolean;
    /** Optional initial collapsed flag when consumer manages collapse per column definition. */
    Collapsed?: boolean;
}

/**
 * Defines a horizontal swimlane row slicing the Kanban board by a secondary dimension.
 */
export interface KanbanSwimlaneDefinition {
    /** Unique swimlane key matching `KanbanCardData.SwimlaneKey`. */
    Key: string;
    /** Display title rendered in the swimlane header bar. */
    Label: string;
    /** Optional semantic color dot rendered beside the swimlane title. */
    Color?: string;
    /** Optional short subtitle shown beside the swimlane title. */
    Subtitle?: string;
    /** Optional status/SLA pill badge rendered in the swimlane header. */
    BadgeText?: string;
    /** Visual semantic tone for `BadgeText`. */
    BadgeTone?: 'neutral' | 'brand' | 'info' | 'success' | 'warning' | 'error';
    /** Optional aggregate summary metric for the entire swimlane row. */
    Summary?: KanbanColumnSummary;
    /** Optional per-column summary overrides scoped to this swimlane (keyed by column `Key`). */
    ColumnSummaries?: Readonly<Record<string, KanbanColumnSummary>>;
    /** Optional initial collapsed flag. */
    Collapsed?: boolean;
}

/**
 * Base class for cancelable Kanban widget events.
 * Extends L0 `MJCancellableEventArgs` so `instanceof MJCancellableEventArgs` holds across L0 → L3.
 * Listeners set `Cancel = true` synchronously to veto the action; the paired `After*` event will not fire.
 */
export class CancellableKanbanEventArgs<TSource = unknown> extends MJCancellableEventArgs<TSource | null> {
    constructor(source: TSource | null = null) {
        super(source);
    }
}

/**
 * Cancelable event emitted BEFORE a card move completes (via drag-drop or keyboard navigation).
 * Set `Cancel = true` to veto the move.
 */
export class KanbanBeforeCardMoveEvent<T = Record<string, unknown>, TSource = unknown> extends CancellableKanbanEventArgs<TSource> {
    constructor(
        public readonly Card: KanbanCardData<T>,
        public readonly FromColumn: string,
        public readonly ToColumn: string,
        public readonly FromSwimlane?: string,
        public readonly ToSwimlane?: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Event emitted AFTER a non-canceled card move completes across columns and/or swimlanes.
 */
export class KanbanAfterCardMoveEvent<T = Record<string, unknown>, TSource = unknown> extends MJEventArgs<TSource | null> {
    constructor(
        public readonly Card: KanbanCardData<T>,
        public readonly FromColumn: string,
        public readonly ToColumn: string,
        public readonly FromSwimlane?: string,
        public readonly ToSwimlane?: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Backward-compatible card-moved payload emitted on `(CardMoved)`.
 */
export interface KanbanCardMovedEvent<T = Record<string, unknown>> {
    /** The card that was moved. */
    Card: KanbanCardData<T>;
    /** The column key the card was dragged from. */
    FromColumn: string;
    /** The column key the card was dropped into. */
    ToColumn: string;
    /** Source swimlane key when swimlanes are active. */
    FromSwimlane?: string;
    /** Target swimlane key when swimlanes are active. */
    ToSwimlane?: string;
}

/**
 * Cancelable event emitted BEFORE an inline quick-add submission completes.
 */
export class KanbanBeforeQuickAddEvent<TSource = unknown> extends CancellableKanbanEventArgs<TSource> {
    constructor(
        public readonly ColumnKey: string,
        public readonly Title: string,
        public readonly SwimlaneKey?: string,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Cancelable event emitted BEFORE a column collapses or expands.
 */
export class KanbanBeforeColumnCollapseEvent<TSource = unknown> extends CancellableKanbanEventArgs<TSource> {
    constructor(
        public readonly ColumnKey: string,
        public readonly NextCollapsed: boolean,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Cancelable event emitted BEFORE a swimlane collapses or expands.
 */
export class KanbanBeforeSwimlaneCollapseEvent<TSource = unknown> extends CancellableKanbanEventArgs<TSource> {
    constructor(
        public readonly SwimlaneKey: string,
        public readonly NextCollapsed: boolean,
        source: TSource | null = null,
    ) {
        super(source);
    }
}

/**
 * Serializable snapshot of Kanban view state for `GetState()` / `ApplyState()`.
 */
export interface KanbanBoardViewState {
    SelectedIDs: string[];
    CollapsedColumns: string[];
    CollapsedSwimlanes: string[];
}

/**
 * Event emitted when the user submits the inline quick-add input inside a column.
 */
export interface KanbanQuickAddEvent {
    /** Target column key where the card is being added. */
    ColumnKey: string;
    /** Trimmed title entered by the user. */
    Title: string;
    /** Optional target swimlane key when swimlanes are active. */
    SwimlaneKey?: string;
}

/**
 * Event emitted when multi-select card selection changes.
 */
export interface KanbanSelectionChangeEvent<T = Record<string, unknown>> {
    /** Selected card IDs in selection order. */
    SelectedIDs: string[];
    /** Selected card objects matching `SelectedIDs`. */
    SelectedCards: KanbanCardData<T>[];
    /** Most recently anchored card ID for Shift+click range selection. */
    AnchorID: string | null;
}

/**
 * Event emitted when a column is collapsed into or expanded from a 44px vertical rail.
 */
export interface KanbanColumnCollapseEvent {
    /** Column key that was toggled. */
    ColumnKey: string;
    /** True when the column is now collapsed. */
    Collapsed: boolean;
    /** Updated full list of collapsed column keys. */
    CollapsedColumns: string[];
}

/**
 * Event emitted when a horizontal swimlane row is collapsed or expanded.
 */
export interface KanbanSwimlaneCollapseEvent {
    /** Swimlane key that was toggled. */
    SwimlaneKey: string;
    /** True when the swimlane is now collapsed. */
    Collapsed: boolean;
    /** Updated full list of collapsed swimlane keys. */
    CollapsedSwimlanes: string[];
}

/** Template context provided to `#cardTemplate`. */
export interface KanbanCardTemplateContext<T = Record<string, unknown>> {
    $implicit: KanbanCardData<T>;
    card: KanbanCardData<T>; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    column: KanbanColumnDef; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    swimlane?: KanbanSwimlaneDefinition; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    selected: boolean; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    toggleSelect: (event: MouseEvent) => void; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
}

/** Template context provided to `#cardBadgesTemplate` / `#cardBadges`. */
export interface KanbanCardBadgesTemplateContext<T = Record<string, unknown>> {
    $implicit: KanbanCardData<T>;
    card: KanbanCardData<T>; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    column: KanbanColumnDef; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
}

/** Template context provided to `#columnHeaderTemplate`. */
export interface KanbanColumnHeaderTemplateContext<T = Record<string, unknown>> {
    $implicit: KanbanColumnDef;
    column: KanbanColumnDef; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    cards: KanbanCardData<T>[]; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    count: number; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    isOverWip: boolean; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    isAtWip: boolean; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    summary?: KanbanColumnSummary; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    collapsed: boolean; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    toggleCollapse: () => void; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
}

/** Template context provided to `#columnFooterTemplate`. */
export interface KanbanColumnFooterTemplateContext<T = Record<string, unknown>> {
    $implicit: KanbanColumnDef;
    column: KanbanColumnDef; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    swimlane?: KanbanSwimlaneDefinition; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    cards: KanbanCardData<T>[]; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
}

/** Template context provided to `#emptyColumnTemplate`. */
export interface KanbanEmptyColumnTemplateContext {
    $implicit: KanbanColumnDef;
    column: KanbanColumnDef; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    swimlane?: KanbanSwimlaneDefinition; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
    readOnly: boolean; // case-violation-ok-legacy-back-compat: Angular ngTemplateOutlet context variable
}

/**
 * Pure UUID-aware multi-select helper supporting toggle and Shift+click range selection
 * without requiring `@memberjunction/core`.
 */
export function ComputeKanbanSelection(
    orderedCardIDs: readonly string[],
    currentSelectedIDs: readonly string[],
    anchorCardID: string | null,
    targetCardID: string,
    options: { ShiftKey?: boolean; Toggle?: boolean } = {},
): { SelectedIDs: string[]; NextAnchorID: string } {
    if (options.ShiftKey && anchorCardID) {
        const anchorIdx = orderedCardIDs.findIndex((id) => KanbanIdsEqual(id, anchorCardID));
        const targetIdx = orderedCardIDs.findIndex((id) => KanbanIdsEqual(id, targetCardID));
        if (anchorIdx >= 0 && targetIdx >= 0) {
            const start = Math.min(anchorIdx, targetIdx);
            const end = Math.max(anchorIdx, targetIdx);
            const merged = [...currentSelectedIDs];
            const seen = new KanbanIdSet(merged);
            for (let i = start; i <= end; i++) {
                const candidate = orderedCardIDs[i];
                if (!seen.Has(candidate)) {
                    seen.Add(candidate);
                    merged.push(candidate);
                }
            }
            return { SelectedIDs: merged, NextAnchorID: anchorCardID };
        }
    }

    if (options.Toggle) {
        const exists = currentSelectedIDs.some((id) => KanbanIdsEqual(id, targetCardID));
        const next = exists
            ? currentSelectedIDs.filter((id) => !KanbanIdsEqual(id, targetCardID))
            : [...currentSelectedIDs, targetCardID];
        return { SelectedIDs: next, NextAnchorID: targetCardID };
    }

    return { SelectedIDs: [targetCardID], NextAnchorID: targetCardID };
}
