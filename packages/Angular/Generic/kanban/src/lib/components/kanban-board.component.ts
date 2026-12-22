import { NgTemplateOutlet } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ContentChild,
    ElementRef,
    EventEmitter,
    Input,
    Output,
    TemplateRef,
    inject,
} from '@angular/core';
import { KanbanBoardStateMachine } from '@memberjunction/display-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { KanbanIdSet, KanbanIdsEqual } from '../utils/kanban-id.util';
import {
    ComputeKanbanSelection,
    KanbanAfterCardMoveEvent,
    KanbanBeforeCardMoveEvent,
    KanbanBeforeColumnCollapseEvent,
    KanbanBeforeQuickAddEvent,
    KanbanBeforeSwimlaneCollapseEvent,
    KanbanBoardViewState,
    KanbanCardBadgesTemplateContext,
    KanbanCardData,
    KanbanCardMovedEvent,
    KanbanCardTemplateContext,
    KanbanColumnCollapseEvent,
    KanbanColumnDef,
    KanbanColumnFooterTemplateContext,
    KanbanColumnHeaderTemplateContext,
    KanbanColumnSummary,
    KanbanEmptyColumnTemplateContext,
    KanbanQuickAddEvent,
    KanbanSelectionChangeEvent,
    KanbanSwimlaneCollapseEvent,
    KanbanSwimlaneDefinition,
} from '../models/kanban.models';

interface SwimlaneCards<T> {
    Count: number;
    Columns?: Map<string, KanbanCardData<T>[]>;
}

/**
 * Pure L1 generic Kanban board component with calm-surface styling, horizontal swimlanes,
 * WIP limit indicators, column summary metrics, 44px collapsed vertical rails, multi-select
 * with Shift+click range selection, keyboard Left/Right column moves, inline quick-add,
 * `ng-template` customization slots, and cancelable `Before*`/`After*` events.
 *
 * Zero `@memberjunction/core` or `@angular/router` dependencies — renders purely from inputs
 * and delegates persistence to its L2 host.
 */
@Component({
    selector: 'mj-kanban-board',
    standalone: true,
    imports: [NgTemplateOutlet, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @let selection = IndexSelection();
        @let lanes = IndexSwimlanes();
        <div
            class="mj-kanban-shell"
            [class.has-selection]="SelectedIDs.length > 0"
            [class.selection-enabled]="EnableSelection"
            [attr.aria-label]="AriaLabel || 'Kanban board'"
            [attr.aria-describedby]="KeyboardHelpId">
            <span class="mj-sr-only" [attr.id]="KeyboardHelpId">
                Use Arrow Left and Arrow Right to move the focused card between columns, Arrow Up and Arrow Down to move focus between cards, Enter to open, and Space to toggle selection.
            </span>
            <div class="mj-sr-only" aria-live="polite">{{ LiveAnnouncement }}</div>
            @if (Swimlanes.length > 0) {
                <div class="mj-kanban-swimlanes" role="region" aria-label="Kanban board swimlanes">
                    @for (lane of Swimlanes; track lane.Key) {
                        @let laneCollapsed = IsSwimlaneCollapsed(lane);
                        @let laneCards = lanes?.get(lane.Key);
                        <section
                            class="mj-kanban-swimlane"
                            [class.is-collapsed]="laneCollapsed"
                            [attr.data-swimlane-key]="lane.Key">
                            <header class="mj-kanban-swimlane-header">
                                <button
                                    mjButton
                                    type="button"
                                    Variant="flat"
                                    Size="sm"
                                    [AriaLabel]="(laneCollapsed ? 'Expand ' : 'Collapse ') + lane.Label + ' swimlane'"
                                    (click)="ToggleSwimlaneCollapsed(lane.Key)">
                                    <i
                                        class="fa-solid"
                                        [class.fa-chevron-right]="laneCollapsed"
                                        [class.fa-chevron-down]="!laneCollapsed"
                                        aria-hidden="true"></i>
                                    @if (lane.Color) {
                                        <span
                                            class="mj-kanban-stage-dot"
                                            [style.background]="lane.Color"
                                            aria-hidden="true"></span>
                                    }
                                    <span class="mj-kanban-swimlane-title">{{ lane.Label }}</span>
                                </button>
                                @if (lane.BadgeText) {
                                    <span
                                        class="mj-kanban-lane-badge"
                                        [class]="'mj-kanban-lane-badge tone-' + (lane.BadgeTone || 'neutral')">
                                        {{ lane.BadgeText }}
                                    </span>
                                }
                                @if (lane.Subtitle) {
                                    <span class="mj-kanban-swimlane-subtitle">{{ lane.Subtitle }}</span>
                                }
                                <div class="mj-kanban-swimlane-meta">
                                    <span class="mj-kanban-lane-count">{{ laneCards?.Count ?? 0 }}</span>
                                    @if (lane.Summary) {
                                        <span class="mj-kanban-lane-summary">
                                            @if (lane.Summary.Label) {
                                                <span class="mj-kanban-summary-label">{{ lane.Summary.Label }}:</span>
                                            }
                                            <strong>{{ lane.Summary.FormattedValue }}</strong>
                                        </span>
                                    }
                                </div>
                            </header>

                            @if (!laneCollapsed) {
                                <div class="mj-kanban-board mj-kanban-board--in-lane">
                                    @for (col of Columns; track col.Key) {
                                        <ng-container
                                            [ngTemplateOutlet]="columnTpl"
                                            [ngTemplateOutletContext]="{ $implicit: col, lane: lane }">
                                        </ng-container>
                                    }
                                </div>
                            }
                        </section>
                    }
                </div>
            } @else {
                <div class="mj-kanban-board" role="region" aria-label="Kanban board">
                    @for (col of Columns; track col.Key) {
                        <ng-container
                            [ngTemplateOutlet]="columnTpl"
                            [ngTemplateOutletContext]="{ $implicit: col, lane: undefined }">
                        </ng-container>
                    }
                </div>
            }
        </div>

        <ng-template #columnTpl let-col let-lane="lane">
            @let colCards = lanes && lane ? (lanes.get(lane.Key)?.Columns?.get(col.Key) ?? []) : GetColumnCards(col.Key);
            @let colCollapsed = IsColumnCollapsed(col);
            @let isOverWip = IsColumnOverWip(col, colCards.length);
            @let isAtWip = IsColumnAtWip(col, colCards.length);
            @let summary = ResolveColumnSummary(col, lane);
            @let cellKey = BuildCellKey(col.Key, lane?.Key);

            @if (colCollapsed) {
                <div
                    class="mj-kanban-column mj-kanban-column--collapsed"
                    [class.drag-over]="IsDragOverCell(col.Key, lane?.Key)"
                    [class.is-over-wip]="isOverWip"
                    [class.is-at-wip]="isAtWip"
                    [attr.data-column-key]="col.Key"
                    role="button"
                    tabindex="0"
                    [attr.aria-label]="'Expand ' + col.Label + ' column (' + colCards.length + ' items)'"
                    (click)="ToggleColumnCollapsed(col.Key)"
                    (keydown.enter)="ToggleColumnCollapsed(col.Key)"
                    (keydown.space)="$event.preventDefault(); ToggleColumnCollapsed(col.Key)"
                    (dragover)="OnDragOver($event, col.Key, lane?.Key)"
                    (dragleave)="OnDragLeave(col.Key, lane?.Key)"
                    (drop)="OnDrop($event, col.Key, lane?.Key)">
                    <span
                        class="mj-kanban-stage-dot"
                        [class.is-hollow]="col.HollowDot"
                        [style.background]="col.HollowDot ? 'transparent' : (col.Color || 'var(--mj-brand-primary)')"
                        [style.border-color]="col.Color || 'var(--mj-text-muted)'"
                        aria-hidden="true"></span>
                    <span class="column-count" [class.wip-over]="isOverWip" [class.wip-at]="isAtWip">
                        {{ colCards.length }}
                    </span>
                    <span class="column-title mj-kanban-rail-title">{{ col.Label }}</span>
                    @if (summary) {
                        <span class="mj-kanban-rail-summary">{{ summary.FormattedValue }}</span>
                    }
                </div>
            } @else {
                <div
                    class="mj-kanban-column"
                    [class.drag-over]="IsDragOverCell(col.Key, lane?.Key)"
                    [class.is-over-wip]="isOverWip"
                    [class.is-at-wip]="isAtWip"
                    [attr.data-column-key]="col.Key"
                    (dragover)="OnDragOver($event, col.Key, lane?.Key)"
                    (dragleave)="OnDragLeave(col.Key, lane?.Key)"
                    (drop)="OnDrop($event, col.Key, lane?.Key)">
                    <div class="column-header">
                        @if (EffectiveColumnHeaderTemplate) {
                            <ng-container
                                [ngTemplateOutlet]="EffectiveColumnHeaderTemplate"
                                [ngTemplateOutletContext]="{
                                    $implicit: col,
                                    column: col,
                                    cards: colCards,
                                    count: colCards.length,
                                    isOverWip: isOverWip,
                                    isAtWip: isAtWip,
                                    summary: summary,
                                    collapsed: false,
                                    toggleCollapse: GetColumnCollapseHandler(col.Key)
                                }">
                            </ng-container>
                        } @else {
                            <div class="column-header-top">
                                <div class="column-title-group">
                                    <span
                                        class="mj-kanban-stage-dot"
                                        [class.is-hollow]="col.HollowDot"
                                        [style.background]="col.HollowDot ? 'transparent' : (col.Color || 'var(--mj-brand-primary)')"
                                        [style.border-color]="col.Color || 'var(--mj-text-muted)'"
                                        aria-hidden="true"></span>
                                    <span class="column-title" [title]="col.Label">{{ col.Label }}</span>
                                </div>
                                <div class="column-header-actions">
                                    <span
                                        class="column-count"
                                        [class.wip-over]="isOverWip"
                                        [class.wip-at]="isAtWip">
                                        @if (col.WipLimit && col.WipLimit > 0) {
                                            {{ colCards.length }} / {{ col.WipLimit }}
                                        } @else {
                                            {{ colCards.length }}
                                        }
                                    </span>
                                    @if (EnableColumnCollapse) {
                                        <button
                                            mjButton
                                            type="button"
                                            Variant="icon"
                                            Size="sm"
                                            [AriaLabel]="'Collapse ' + col.Label"
                                            (click)="ToggleColumnCollapsed(col.Key)">
                                            <i class="fa-solid fa-angles-left" aria-hidden="true"></i>
                                        </button>
                                    }
                                </div>
                            </div>

                            @if (summary) {
                                <div class="column-summary-row">
                                    @if (summary.Label) {
                                        <span class="column-summary-label">{{ summary.Label }}</span>
                                    }
                                    <span class="column-summary-value">{{ summary.FormattedValue }}</span>
                                </div>
                            }

                            @if (isOverWip) {
                                <div class="column-wip-banner column-wip-banner--over" role="status">
                                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                                    <span>Over WIP limit ({{ colCards.length }} / {{ col.WipLimit }})</span>
                                </div>
                            } @else if (isAtWip) {
                                <div class="column-wip-banner column-wip-banner--at" role="status">
                                    <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                                    <span>At WIP limit ({{ colCards.length }} / {{ col.WipLimit }})</span>
                                </div>
                            }
                        }
                    </div>

                    <div
                        class="column-body"
                        [attr.role]="colCards.length > 0 ? 'list' : null"
                        [attr.aria-label]="colCards.length > 0 ? col.Label + ' cards' : null">
                        @for (card of colCards; track card.ID) {
                            @let cardSelected = selection && card.ID != null ? selection.Has(card.ID) : IsCardSelected(card.ID);
                            <div
                                class="mj-kanban-card"
                                [class.dragging]="IsDragging(card.ID)"
                                [class.is-selected]="cardSelected"
                                [attr.data-card-id]="card.ID"
                                [attr.role]="'listitem'"
                                [attr.aria-label]="card.Title + ' in ' + col.Label + (EnableSelection && cardSelected ? ', selected' : '')"
                                [draggable]="!ReadOnly"
                                tabindex="0"
                                (dragstart)="OnDragStart($event, card, col.Key, lane?.Key)"
                                (dragend)="OnDragEnd()"
                                (click)="OnCardClick($event, card)"
                                (dblclick)="CardDoubleClicked.emit(card)"
                                (keydown)="OnCardKeydown($event, card, col.Key, lane?.Key)">
                                @if (EffectiveCardTemplate) {
                                    <ng-container
                                        [ngTemplateOutlet]="EffectiveCardTemplate"
                                        [ngTemplateOutletContext]="{
                                            $implicit: card,
                                            card: card,
                                            column: col,
                                            swimlane: lane,
                                            selected: cardSelected,
                                            toggleSelect: GetCardSelectHandler(card)
                                        }">
                                    </ng-container>
                                } @else {
                                    @if (card.MetadataID || card.Priority || EnableSelection) {
                                        <div class="card-top-row">
                                            <div class="card-top-left">
                                                @if (card.MetadataID) {
                                                    <span class="card-meta-id">{{ card.MetadataID }}</span>
                                                }
                                                @if (card.Priority) {
                                                    <span class="card-priority-pill" [class]="'card-priority-pill ' + PriorityToneClass(card.Priority)">
                                                        {{ card.Priority }}
                                                    </span>
                                                }
                                            </div>
                                            @if (EnableSelection) {
                                                <input
                                                    type="checkbox"
                                                    class="mj-kanban-card-checkbox"
                                                    [checked]="cardSelected"
                                                    [attr.aria-label]="'Select ' + card.Title"
                                                    (click)="OnSelectionCheckboxClick($event, card)" />
                                            }
                                        </div>
                                    }

                                    <div class="card-title">{{ card.Title }}</div>

                                    @if (card.Subtitle) {
                                        <div class="card-subtitle">{{ card.Subtitle }}</div>
                                    }

                                    @if (EffectiveCardBadgesTemplate) {
                                        <div class="card-badges-slot" (click)="$event.stopPropagation()">
                                            <ng-container
                                                [ngTemplateOutlet]="EffectiveCardBadgesTemplate"
                                                [ngTemplateOutletContext]="{ $implicit: card, card: card, column: col }">
                                            </ng-container>
                                        </div>
                                    }

                                    @if (card.ProgressPercent != null && card.ProgressPercent >= 0) {
                                        <div class="card-progress" [attr.aria-label]="card.ProgressPercent + '% complete'">
                                            <div
                                                class="card-progress-fill"
                                                [style.width.%]="ClampPercent(card.ProgressPercent)"></div>
                                        </div>
                                    }

                                    @if (card.BadgeText || card.FooterText || card.MetricText || card.DueDateText || card.AvatarText) {
                                        <div class="card-footer">
                                            <div class="card-footer-left">
                                                @if (card.BadgeText) {
                                                    <span
                                                        class="card-badge"
                                                        [style.background]="card.BadgeColor || 'var(--mj-bg-surface-sunken)'"
                                                        [style.color]="card.BadgeColor ? 'var(--mj-text-inverse)' : 'var(--mj-text-secondary)'">
                                                        {{ card.BadgeText }}
                                                    </span>
                                                }
                                                @if (card.MetricText) {
                                                    <span class="card-metric">{{ card.MetricText }}</span>
                                                }
                                                @if (card.FooterText) {
                                                    <span class="card-footer-text">{{ card.FooterText }}</span>
                                                }
                                            </div>
                                            <div class="card-footer-right">
                                                @if (card.DueDateText) {
                                                    <span class="card-due-date" [class.is-overdue]="card.IsOverdue">
                                                        <i class="fa-regular fa-calendar" aria-hidden="true"></i>
                                                        {{ card.DueDateText }}
                                                    </span>
                                                }
                                                @if (card.AvatarText) {
                                                    <span class="card-avatar-group" [attr.title]="card.AvatarLabel || card.AvatarText">
                                                        <span class="card-avatar">{{ card.AvatarText }}</span>
                                                        @if (card.AvatarLabel) {
                                                            <span class="card-avatar-label">{{ card.AvatarLabel }}</span>
                                                        }
                                                    </span>
                                                }
                                            </div>
                                        </div>
                                    }
                                }
                            </div>
                        }

                        @if (colCards.length === 0) {
                            @if (EffectiveEmptyColumnTemplate) {
                                <ng-container
                                    [ngTemplateOutlet]="EffectiveEmptyColumnTemplate"
                                    [ngTemplateOutletContext]="{
                                        $implicit: col,
                                        column: col,
                                        swimlane: lane,
                                        readOnly: ReadOnly
                                    }">
                                </ng-container>
                            } @else {
                                <div class="empty-column">
                                    @if (!ReadOnly) {
                                        {{ EmptyColumnText }}
                                    } @else {
                                        {{ EmptyColumnReadOnlyText }}
                                    }
                                </div>
                            }
                        }
                    </div>

                    @if (EffectiveColumnFooterTemplate || (EnableQuickAdd && !ReadOnly)) {
                        <div class="column-footer">
                            @if (EffectiveColumnFooterTemplate) {
                                <ng-container
                                    [ngTemplateOutlet]="EffectiveColumnFooterTemplate"
                                    [ngTemplateOutletContext]="{
                                        $implicit: col,
                                        column: col,
                                        swimlane: lane,
                                        cards: colCards
                                    }">
                                </ng-container>
                            } @else if (EnableQuickAdd && !ReadOnly) {
                                @if (ActiveQuickAddCellKey === cellKey) {
                                    <div class="mj-kanban-quick-add-box">
                                        <input
                                            type="text"
                                            class="mj-kanban-quick-add-input"
                                            [placeholder]="QuickAddPlaceholder"
                                            [value]="QuickAddDraftTitle"
                                            [attr.aria-label]="'Quick add to ' + col.Label"
                                            (input)="OnQuickAddInput($event)"
                                            (keydown.enter)="SubmitQuickAdd(col.Key, lane?.Key)"
                                            (keydown.escape)="CancelQuickAdd()" />
                                        <div class="mj-kanban-quick-add-actions">
                                            <button
                                                mjButton
                                                type="button"
                                                Variant="primary"
                                                Size="sm"
                                                [disabled]="!QuickAddDraftTitle.trim()"
                                                (click)="SubmitQuickAdd(col.Key, lane?.Key)">
                                                <i class="fa-solid fa-plus" aria-hidden="true"></i>
                                                Add
                                            </button>
                                            <button
                                                mjButton
                                                type="button"
                                                Variant="flat"
                                                Size="sm"
                                                (click)="CancelQuickAdd()">
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                } @else {
                                    <button
                                        mjButton
                                        type="button"
                                        Variant="flat"
                                        Size="sm"
                                        class="mj-kanban-quick-add-trigger"
                                        (click)="OpenQuickAdd(col.Key, lane?.Key)">
                                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                                        <span>{{ QuickAddButtonLabel }}</span>
                                    </button>
                                }
                            }
                        </div>
                    }
                </div>
            }
        </ng-template>
    `,
    styles: [`
        :host {
            display: block;
            font-family: var(--mj-font-family);
            min-width: 0;
        }

        .mj-kanban-shell {
            display: flex;
            flex-direction: column;
            gap: var(--mj-space-3, 12px);
            min-width: 0;
        }

        .mj-kanban-swimlanes {
            display: flex;
            flex-direction: column;
            gap: var(--mj-space-3, 12px);
        }

        .mj-kanban-swimlane {
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            border-radius: var(--mj-radius-lg, 10px);
            overflow: hidden;
        }

        .mj-kanban-swimlane-header {
            display: flex;
            align-items: center;
            gap: var(--mj-space-2, 8px);
            padding: var(--mj-space-2, 8px) var(--mj-space-3, 12px);
            background: var(--mj-bg-surface-card);
            border-bottom: 1px solid var(--mj-border-default);
            flex-wrap: wrap;
        }

        .mj-kanban-swimlane.is-collapsed .mj-kanban-swimlane-header {
            border-bottom: none;
        }

        .mj-kanban-swimlane-title {
            font-size: var(--mj-text-sm, 13px);
            font-weight: var(--mj-font-bold, 700);
            color: var(--mj-text-primary);
        }

        .mj-kanban-swimlane-subtitle {
            font-size: var(--mj-text-xs, 12px);
            color: var(--mj-text-muted);
        }

        .mj-kanban-lane-badge {
            display: inline-flex;
            align-items: center;
            padding: 1px 8px;
            border-radius: var(--mj-radius-full, 999px);
            font-size: 11px;
            font-weight: var(--mj-font-semibold, 600);
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface-sunken);
            color: var(--mj-text-secondary);
        }

        .mj-kanban-lane-badge.tone-brand {
            background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            border-color: color-mix(in srgb, var(--mj-brand-primary) 26%, transparent);
        }

        .mj-kanban-lane-badge.tone-info {
            background: var(--mj-status-info-bg);
            color: var(--mj-status-info-text);
            border-color: color-mix(in srgb, var(--mj-status-info) 26%, transparent);
        }

        .mj-kanban-lane-badge.tone-success {
            background: var(--mj-status-success-bg);
            color: var(--mj-status-success-text);
            border-color: color-mix(in srgb, var(--mj-status-success) 26%, transparent);
        }

        .mj-kanban-lane-badge.tone-warning {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
            border-color: color-mix(in srgb, var(--mj-status-warning) 30%, transparent);
        }

        .mj-kanban-lane-badge.tone-error {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border-color: color-mix(in srgb, var(--mj-status-error) 28%, transparent);
        }

        .mj-kanban-swimlane-meta {
            margin-left: auto;
            display: inline-flex;
            align-items: center;
            gap: var(--mj-space-2-5, 10px);
            font-size: var(--mj-text-xs, 12px);
            color: var(--mj-text-muted);
            font-variant-numeric: tabular-nums;
        }

        .mj-kanban-lane-count {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 11px;
            font-weight: var(--mj-font-semibold, 600);
            padding: 1px 7px;
            border-radius: var(--mj-radius-full, 999px);
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            color: var(--mj-text-secondary);
        }

        .mj-kanban-lane-summary {
            display: inline-flex;
            align-items: center;
            gap: 4px;
        }

        .mj-kanban-lane-summary strong {
            color: var(--mj-text-primary);
            font-family: var(--mj-font-family-mono, monospace);
        }

        .mj-kanban-board {
            display: flex;
            align-items: stretch;
            gap: var(--mj-space-3, 12px);
            overflow-x: auto;
            padding: var(--mj-space-1, 4px) 0 var(--mj-space-2, 8px) 0;
            min-height: 280px;
        }

        .mj-kanban-board--in-lane {
            padding: var(--mj-space-3, 12px);
            min-height: 160px;
        }

        .mj-kanban-column {
            flex: 1 0 264px;
            max-width: 340px;
            min-width: 248px;
            background: var(--mj-bg-surface-sunken);
            border: 1px solid var(--mj-border-default);
            border-radius: var(--mj-radius-lg, 10px);
            display: flex;
            flex-direction: column;
            transition: background var(--mj-transition-fast, 140ms ease), border-color var(--mj-transition-fast, 140ms ease);
        }

        .mj-kanban-column.is-at-wip {
            border-color: color-mix(in srgb, var(--mj-status-warning) 55%, var(--mj-border-default));
            background: color-mix(in srgb, var(--mj-status-warning) 5%, var(--mj-bg-surface-sunken));
        }

        .mj-kanban-column.is-over-wip {
            border-color: color-mix(in srgb, var(--mj-status-error) 55%, var(--mj-border-default));
            background: color-mix(in srgb, var(--mj-status-error) 4%, var(--mj-bg-surface-sunken));
        }

        .mj-kanban-column.drag-over {
            border: 1.5px dashed var(--mj-brand-primary);
            background: color-mix(in srgb, var(--mj-brand-primary) 7%, var(--mj-bg-surface-sunken));
        }

        .mj-kanban-column--collapsed {
            flex: 0 0 44px;
            min-width: 44px;
            max-width: 44px;
            padding: 10px 4px;
            align-items: center;
            justify-content: flex-start;
            gap: 10px;
            background: var(--mj-bg-surface-card);
            cursor: pointer;
        }

        .mj-kanban-column--collapsed:hover {
            border-color: var(--mj-brand-primary);
            background: var(--mj-bg-surface-hover);
        }

        .mj-kanban-rail-title {
            writing-mode: vertical-rl;
            transform: rotate(180deg);
            font-size: 12px;
            font-weight: var(--mj-font-bold, 700);
            color: var(--mj-text-secondary);
            white-space: nowrap;
        }

        .mj-kanban-rail-summary {
            writing-mode: vertical-rl;
            transform: rotate(180deg);
            font-size: 11px;
            font-family: var(--mj-font-family-mono, monospace);
            font-weight: var(--mj-font-semibold, 600);
            color: var(--mj-text-primary);
            margin-top: auto;
        }

        .column-header {
            padding: 10px 12px 8px;
            border-bottom: 1px solid var(--mj-border-subtle);
            display: flex;
            flex-direction: column;
            gap: 6px;
        }

        .column-header-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }

        .column-title-group {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
        }

        .mj-kanban-stage-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            flex-shrink: 0;
            box-sizing: border-box;
        }

        .mj-kanban-stage-dot.is-hollow {
            border: 2px solid var(--mj-text-muted);
        }

        .column-title {
            font-size: 12.5px;
            font-weight: var(--mj-font-bold, 700);
            color: var(--mj-text-primary);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .column-header-actions {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            flex-shrink: 0;
        }

        .column-count {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 11px;
            font-weight: var(--mj-font-bold, 700);
            padding: 1px 7px;
            border-radius: var(--mj-radius-full, 999px);
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            color: var(--mj-text-secondary);
            white-space: nowrap;
        }

        .column-count.wip-at {
            background: var(--mj-status-warning-bg);
            border-color: color-mix(in srgb, var(--mj-status-warning) 45%, transparent);
            color: var(--mj-status-warning-text);
        }

        .column-count.wip-over {
            background: var(--mj-status-error-bg);
            border-color: color-mix(in srgb, var(--mj-status-error) 45%, transparent);
            color: var(--mj-status-error-text);
        }

        .column-summary-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            font-size: 11px;
            color: var(--mj-text-muted);
            font-variant-numeric: tabular-nums;
        }

        .column-summary-value {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 11.5px;
            font-weight: var(--mj-font-bold, 700);
            color: var(--mj-text-primary);
            margin-left: auto;
        }

        .column-wip-banner {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 3px 8px;
            border-radius: var(--mj-radius-sm, 5px);
            font-size: 11px;
            font-weight: var(--mj-font-semibold, 600);
        }

        .column-wip-banner--at {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
        }

        .column-wip-banner--over {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
        }

        .column-body {
            flex: 1 1 auto;
            padding: 10px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            min-height: 84px;
        }

        .mj-kanban-card {
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            border-radius: var(--mj-radius-md, 8px);
            padding: 10px 12px;
            display: flex;
            flex-direction: column;
            gap: 6px;
            cursor: grab;
            transition: border-color var(--mj-transition-fast, 140ms ease),
                box-shadow var(--mj-transition-fast, 140ms ease),
                opacity var(--mj-transition-fast, 140ms ease),
                background var(--mj-transition-fast, 140ms ease);
        }

        .mj-kanban-card:hover {
            border-color: var(--mj-brand-primary);
            box-shadow: var(--mj-shadow-sm);
        }

        .mj-kanban-card:focus-visible {
            outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
            outline-offset: 1px;
        }

        .mj-kanban-card:active {
            cursor: grabbing;
        }

        .mj-kanban-card.is-selected {
            border-color: var(--mj-brand-primary);
            background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface));
            box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
        }

        .mj-kanban-card.dragging {
            opacity: 0.45;
        }

        .card-top-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
        }

        .card-top-left {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
        }

        .card-meta-id {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 10.5px;
            font-weight: var(--mj-font-semibold, 600);
            color: var(--mj-text-muted);
        }

        .mj-kanban-card-checkbox {
            width: 15px;
            height: 15px;
            margin: 0;
            accent-color: var(--mj-brand-primary);
            cursor: pointer;
            opacity: 0;
            transition: opacity var(--mj-transition-fast, 140ms ease);
        }

        .mj-kanban-card:hover .mj-kanban-card-checkbox,
        .mj-kanban-card:focus-within .mj-kanban-card-checkbox,
        .mj-kanban-shell.has-selection .mj-kanban-card-checkbox,
        .mj-kanban-card-checkbox:checked {
            opacity: 1;
        }

        .card-priority-pill {
            display: inline-flex;
            align-items: center;
            padding: 1px 7px;
            border-radius: var(--mj-radius-full, 999px);
            font-size: 10.5px;
            font-weight: var(--mj-font-semibold, 600);
            border: 1px solid transparent;
        }

        .card-priority-pill.tone-error {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border-color: color-mix(in srgb, var(--mj-status-error) 28%, transparent);
        }

        .card-priority-pill.tone-warning {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
            border-color: color-mix(in srgb, var(--mj-status-warning) 30%, transparent);
        }

        .card-priority-pill.tone-info {
            background: var(--mj-status-info-bg);
            color: var(--mj-status-info-text);
            border-color: color-mix(in srgb, var(--mj-status-info) 28%, transparent);
        }

        .card-priority-pill.tone-neutral {
            background: var(--mj-bg-surface-sunken);
            color: var(--mj-text-secondary);
            border-color: var(--mj-border-default);
        }

        .card-title {
            font-size: var(--mj-text-sm, 13px);
            font-weight: var(--mj-font-semibold, 600);
            color: var(--mj-text-primary);
            line-height: var(--mj-leading-snug, 1.35);
        }

        .card-subtitle {
            font-size: var(--mj-text-xs, 12px);
            color: var(--mj-text-muted);
            line-height: var(--mj-leading-snug, 1.4);
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
        }

        .card-badges-slot {
            display: flex;
            align-items: center;
            gap: 5px;
            flex-wrap: wrap;
        }

        .card-progress {
            height: 4px;
            border-radius: var(--mj-radius-full, 999px);
            background: var(--mj-bg-surface-sunken);
            overflow: hidden;
        }

        .card-progress-fill {
            height: 100%;
            background: var(--mj-brand-primary);
            border-radius: var(--mj-radius-full, 999px);
            transition: width var(--mj-transition-fast, 140ms ease);
        }

        .card-footer {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
            padding-top: 6px;
            border-top: 1px solid var(--mj-border-subtle);
        }

        .card-footer-left,
        .card-footer-right {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
        }

        .card-badge {
            font-size: 11px;
            font-weight: var(--mj-font-semibold, 600);
            padding: 1px 8px;
            border-radius: var(--mj-radius-full, 999px);
        }

        .card-metric {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 12px;
            font-weight: var(--mj-font-bold, 700);
            color: var(--mj-text-primary);
        }

        .card-footer-text {
            font-size: 11px;
            color: var(--mj-text-muted);
        }

        .card-due-date {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-size: 11px;
            color: var(--mj-text-muted);
            white-space: nowrap;
        }

        .card-due-date.is-overdue {
            color: var(--mj-status-error-text);
            font-weight: var(--mj-font-semibold, 600);
        }

        .card-avatar-group {
            display: inline-flex;
            align-items: center;
            gap: 5px;
        }

        .card-avatar {
            width: 20px;
            height: 20px;
            border-radius: 50%;
            background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            font-size: 9.5px;
            font-weight: var(--mj-font-bold, 700);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        .card-avatar-label {
            font-size: 11px;
            color: var(--mj-text-secondary);
            max-width: 110px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .empty-column {
            text-align: center;
            color: var(--mj-text-disabled);
            font-size: var(--mj-text-xs, 12px);
            padding: var(--mj-space-5, 20px) var(--mj-space-2, 8px);
            border: 1.5px dashed var(--mj-border-default);
            border-radius: var(--mj-radius-md, 8px);
        }

        .column-footer {
            padding: 0 10px 10px;
        }

        .mj-kanban-quick-add-trigger {
            width: 100%;
            justify-content: flex-start;
        }

        .mj-kanban-quick-add-box {
            background: var(--mj-bg-surface);
            border: 1.5px solid var(--mj-brand-primary);
            border-radius: var(--mj-radius-md, 8px);
            padding: 8px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            box-shadow: var(--mj-shadow-sm);
        }

        .mj-kanban-quick-add-input {
            width: 100%;
            border: none;
            outline: none;
            background: transparent;
            color: var(--mj-text-primary);
            font-family: inherit;
            font-size: var(--mj-text-xs, 12px);
            box-sizing: border-box;
        }

        .mj-kanban-quick-add-actions {
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .mj-sr-only {
            position: absolute;
            width: 1px;
            height: 1px;
            padding: 0;
            margin: -1px;
            overflow: hidden;
            clip: rect(0, 0, 0, 0);
            white-space: nowrap;
            border: 0;
        }

        @media (prefers-reduced-motion: reduce) {
            .mj-kanban-column,
            .mj-kanban-card,
            .mj-kanban-card-checkbox,
            .card-progress-fill {
                transition: none !important;
                animation: none !important;
            }
        }
    `],
})
export class MjKanbanBoardComponent<T = Record<string, unknown>> {
    /** Column definitions. Order determines display order. */
    @Input() Columns: KanbanColumnDef[] = [];

    /** All cards to display. Each card's `ColumnKey` (and optional `SwimlaneKey`) determines placement. */
    @Input() Cards: KanbanCardData<T>[] = [];

    /** Optional horizontal swimlanes slicing the board into collapsible rows. */
    @Input() Swimlanes: KanbanSwimlaneDefinition[] = [];

    /** Disables drag-and-drop, keyboard column moves, and inline quick-add when true. */
    @Input() ReadOnly = false;

    /** Enables hover-reveal card checkboxes and Shift+click range multi-select. */
    @Input() EnableSelection = false;

    /** Controlled list of currently selected card IDs. */
    @Input() SelectedIDs: string[] = [];

    /** Controlled list of column keys collapsed into 44px vertical rails. */
    @Input() CollapsedColumns: string[] = [];

    /** Controlled list of swimlane keys currently collapsed. */
    @Input() CollapsedSwimlanes: string[] = [];

    /** Shows column collapse affordance on expanded column headers. */
    @Input() EnableColumnCollapse = true;

    /** Enables inline `+ Add card` quick-add footer inside each column when editable. */
    @Input() EnableQuickAdd = false;

    /** Placeholder text for the inline quick-add input. */
    @Input() QuickAddPlaceholder = 'Enter title...';

    /** Label shown on the collapsed quick-add trigger button. */
    @Input() QuickAddButtonLabel = 'Add card';

    /** Empty column message when editable. */
    @Input() EmptyColumnText = 'Drop here';

    /** Empty column message when read-only. */
    @Input() EmptyColumnReadOnlyText = 'No items';

    /** Accessible label for the board region. */
    @Input() AriaLabel = 'Kanban board';

    /** Enables keyboard card navigation and Left/Right column moves. */
    @Input() KeyboardNavigation = true;

    /** Optional imperative template input overriding `#cardTemplate`. */
    @Input() CardTemplateInput: TemplateRef<KanbanCardTemplateContext<T>> | null = null;

    /** Optional imperative template input overriding `#cardBadgesTemplate`. */
    @Input() CardBadgesTemplateInput: TemplateRef<KanbanCardBadgesTemplateContext<T>> | null = null;

    /** Optional imperative template input overriding `#columnHeaderTemplate`. */
    @Input() ColumnHeaderTemplateInput: TemplateRef<KanbanColumnHeaderTemplateContext<T>> | null = null;

    /** Optional imperative template input overriding `#columnFooterTemplate`. */
    @Input() ColumnFooterTemplateInput: TemplateRef<KanbanColumnFooterTemplateContext<T>> | null = null;

    /** Optional imperative template input overriding `#emptyColumnTemplate`. */
    @Input() EmptyColumnTemplateInput: TemplateRef<KanbanEmptyColumnTemplateContext> | null = null;

    @ContentChild('cardTemplate') public ContentCardTemplate?: TemplateRef<KanbanCardTemplateContext<T>>;
    @ContentChild('cardBadgesTemplate') public ContentCardBadgesTemplate?: TemplateRef<KanbanCardBadgesTemplateContext<T>>;
    @ContentChild('cardBadges') public ContentCardBadgesAlias?: TemplateRef<KanbanCardBadgesTemplateContext<T>>;
    @ContentChild('columnHeaderTemplate') public ContentColumnHeaderTemplate?: TemplateRef<KanbanColumnHeaderTemplateContext<T>>;
    @ContentChild('columnFooterTemplate') public ContentColumnFooterTemplate?: TemplateRef<KanbanColumnFooterTemplateContext<T>>;
    @ContentChild('emptyColumnTemplate') public ContentEmptyColumnTemplate?: TemplateRef<KanbanEmptyColumnTemplateContext>;

    /** Cancelable event fired BEFORE a card moves. Set `Cancel = true` to veto. */
    @Output() BeforeCardMove = new EventEmitter<KanbanBeforeCardMoveEvent<T>>();

    /** Fired AFTER a non-canceled card move completes. */
    @Output() AfterCardMove = new EventEmitter<KanbanAfterCardMoveEvent<T>>();

    /** Backward-compatible event emitted alongside {@link AfterCardMove}. */
    @Output() CardMoved = new EventEmitter<KanbanCardMovedEvent<T>>();

    /** Emitted when a card is clicked. */
    @Output() CardClicked = new EventEmitter<KanbanCardData<T>>();

    /** Emitted when a card is double-clicked (or Enter pressed while focused). */
    @Output() CardDoubleClicked = new EventEmitter<KanbanCardData<T>>();

    /** Cancelable event fired BEFORE an inline quick-add submission completes. */
    @Output() BeforeQuickAdd = new EventEmitter<KanbanBeforeQuickAddEvent>();

    /** Fired AFTER a non-canceled inline quick-add submission completes. */
    @Output() AfterQuickAdd = new EventEmitter<KanbanQuickAddEvent>();

    /** Emitted when a user submits an inline quick-add card title. */
    @Output() QuickAdd = new EventEmitter<KanbanQuickAddEvent>();

    /** Emitted when multi-select card selection changes with full card objects. */
    @Output() SelectionChange = new EventEmitter<KanbanSelectionChangeEvent<T>>();

    /** Two-way bindable selection IDs change emitter. */
    @Output() SelectedIDsChange = new EventEmitter<string[]>();

    /** Cancelable event fired BEFORE a column collapses or expands. */
    @Output() BeforeColumnCollapse = new EventEmitter<KanbanBeforeColumnCollapseEvent<MjKanbanBoardComponent<T>>>();

    /** Two-way bindable collapsed columns list change emitter. */
    @Output() CollapsedColumnsChange = new EventEmitter<string[]>();

    /** Detailed column collapse toggle event. */
    @Output() ColumnCollapseToggle = new EventEmitter<KanbanColumnCollapseEvent>();

    /** Cancelable event fired BEFORE a swimlane collapses or expands. */
    @Output() BeforeSwimlaneCollapse = new EventEmitter<KanbanBeforeSwimlaneCollapseEvent<MjKanbanBoardComponent<T>>>();

    /** Two-way bindable collapsed swimlanes list change emitter. */
    @Output() CollapsedSwimlanesChange = new EventEmitter<string[]>();

    /** Detailed swimlane collapse toggle event. */
    @Output() SwimlaneCollapseToggle = new EventEmitter<KanbanSwimlaneCollapseEvent>();

    /** @internal */
    public DragCardID: string | null = null;
    /** @internal */
    public DragCard: KanbanCardData<T> | null = null;
    /** @internal */
    public DragSourceColumn: string | null = null;
    /** @internal */
    public DragSourceSwimlane: string | undefined = undefined;
    /** @internal */
    public DragOverColumn: string | null = null;
    /** @internal */
    public DragOverSwimlane: string | undefined = undefined;
    /** @internal */
    public ActiveQuickAddCellKey: string | null = null;
    /** @internal */
    public QuickAddDraftTitle = '';
    /** Polite screen-reader live-region message announcing moves, toggles, and selection. */
    public LiveAnnouncement = '';
    private static nextInstanceId = 0;
    public readonly KeyboardHelpId = `mj-kanban-help-${++MjKanbanBoardComponent.nextInstanceId}`;

    private selectionAnchorID: string | null = null;
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

    // --- Deprecated legacy accessors preserved for backward compatibility ---
    /** @deprecated Use {@link DragCardID}. */
    get dragCardID(): string | null { return this.DragCardID; }
    /** @deprecated Use {@link DragCardID}. */
    set dragCardID(value: string | null) { this.DragCardID = value; }
    /** @deprecated Use {@link DragCard}. */
    get dragCard(): KanbanCardData<T> | null { return this.DragCard; }
    /** @deprecated Use {@link DragCard}. */
    set dragCard(value: KanbanCardData<T> | null) { this.DragCard = value; }
    /** @deprecated Use {@link DragSourceColumn}. */
    get dragSourceColumn(): string | null { return this.DragSourceColumn; }
    /** @deprecated Use {@link DragSourceColumn}. */
    set dragSourceColumn(value: string | null) { this.DragSourceColumn = value; }
    /** @deprecated Use {@link DragOverColumn}. */
    get dragOverColumn(): string | null { return this.DragOverColumn; }
    /** @deprecated Use {@link DragOverColumn}. */
    set dragOverColumn(value: string | null) { this.DragOverColumn = value; }

    public get EffectiveCardTemplate(): TemplateRef<KanbanCardTemplateContext<T>> | null {
        return this.CardTemplateInput ?? this.ContentCardTemplate ?? null;
    }

    public get EffectiveCardBadgesTemplate(): TemplateRef<KanbanCardBadgesTemplateContext<T>> | null {
        return this.CardBadgesTemplateInput ?? this.ContentCardBadgesTemplate ?? this.ContentCardBadgesAlias ?? null;
    }

    public get EffectiveColumnHeaderTemplate(): TemplateRef<KanbanColumnHeaderTemplateContext<T>> | null {
        return this.ColumnHeaderTemplateInput ?? this.ContentColumnHeaderTemplate ?? null;
    }

    public get EffectiveColumnFooterTemplate(): TemplateRef<KanbanColumnFooterTemplateContext<T>> | null {
        return this.ColumnFooterTemplateInput ?? this.ContentColumnFooterTemplate ?? null;
    }

    public get EffectiveEmptyColumnTemplate(): TemplateRef<KanbanEmptyColumnTemplateContext> | null {
        return this.EmptyColumnTemplateInput ?? this.ContentEmptyColumnTemplate ?? null;
    }

    /** Returns true if the given card is currently being dragged. */
    public IsDragging(cardID: string): boolean {
        return this.DragCardID != null && KanbanIdsEqual(this.DragCardID, cardID);
    }

    /** @deprecated Use {@link IsDragging}. */
    public isDragging(cardID: string): boolean {
        return this.IsDragging(cardID);
    }

    /** Returns cards belonging to a specific column (flat board). */
    public GetColumnCards(columnKey: string): KanbanCardData<T>[] {
        return this.Cards.filter((c) => c.ColumnKey === columnKey);
    }

    /** @deprecated Use {@link GetColumnCards}. */
    public getColumnCards(columnKey: string): KanbanCardData<T>[] {
        return this.GetColumnCards(columnKey);
    }

    /** Returns cards belonging to a specific swimlane across all columns. */
    public GetSwimlaneCards(swimlaneKey: string): KanbanCardData<T>[] {
        return this.Cards.filter((c) => c.SwimlaneKey === swimlaneKey);
    }

    /** Returns cards belonging to a column (optionally filtered to a swimlane). */
    public GetCellCards(columnKey: string, swimlaneKey?: string | null): KanbanCardData<T>[] {
        if (swimlaneKey == null) {
            return this.GetColumnCards(columnKey);
        }
        return this.Cards.filter((c) => c.ColumnKey === columnKey && c.SwimlaneKey === swimlaneKey);
    }

    /** Returns true when a column exceeds its configured WIP ceiling. */
    public IsColumnOverWip(col: KanbanColumnDef, cardCount: number): boolean {
        return col.WipLimit != null && col.WipLimit > 0 && cardCount > col.WipLimit;
    }

    /** Returns true when a column is exactly at its configured WIP ceiling. */
    public IsColumnAtWip(col: KanbanColumnDef, cardCount: number): boolean {
        return col.WipLimit != null && col.WipLimit > 0 && cardCount === col.WipLimit;
    }

    /** Resolves column summary metadata (swimlane-specific override takes precedence). */
    public ResolveColumnSummary(
        col: KanbanColumnDef,
        lane?: KanbanSwimlaneDefinition,
    ): KanbanColumnSummary | undefined {
        return lane?.ColumnSummaries?.[col.Key] ?? col.Summary;
    }

    /** Returns true when a column is currently collapsed into a vertical rail. */
    public IsColumnCollapsed(col: KanbanColumnDef): boolean {
        const lower = col.Key.toLowerCase();
        if (this.CollapsedColumns.some((k) => k.toLowerCase() === lower)) {
            return true;
        }
        return Boolean(col.Collapsed);
    }

    /** Returns true when a swimlane is currently collapsed. */
    public IsSwimlaneCollapsed(lane: KanbanSwimlaneDefinition): boolean {
        const lower = lane.Key.toLowerCase();
        if (this.CollapsedSwimlanes.some((k) => k.toLowerCase() === lower)) {
            return true;
        }
        return Boolean(lane.Collapsed);
    }

    /** Toggles collapsed vertical rail state for a column and emits updates. */
    public ToggleColumnCollapsed(columnKey: string): void {
        const lower = columnKey.toLowerCase();
        const currentlyCollapsed = this.CollapsedColumns.some((k) => k.toLowerCase() === lower);
        const before = new KanbanBeforeColumnCollapseEvent(columnKey, !currentlyCollapsed, this);
        this.BeforeColumnCollapse.emit(before);
        if (before.Cancel) {
            return;
        }
        const next = KanbanBoardStateMachine.ToggleCollapsedKey(this.CollapsedColumns, columnKey);

        this.CollapsedColumns = next;
        this.CollapsedColumnsChange.emit(next);
        this.ColumnCollapseToggle.emit({
            ColumnKey: columnKey,
            Collapsed: !currentlyCollapsed,
            CollapsedColumns: next,
        });
        const label = this.Columns.find((c) => c.Key === columnKey)?.Label ?? columnKey;
        this.announce(`${label} column ${!currentlyCollapsed ? 'collapsed' : 'expanded'}.`);
    }

    /** Toggles collapsed state for a horizontal swimlane row. */
    public ToggleSwimlaneCollapsed(swimlaneKey: string): void {
        const lower = swimlaneKey.toLowerCase();
        const currentlyCollapsed = this.CollapsedSwimlanes.some((k) => k.toLowerCase() === lower);
        const before = new KanbanBeforeSwimlaneCollapseEvent(swimlaneKey, !currentlyCollapsed, this);
        this.BeforeSwimlaneCollapse.emit(before);
        if (before.Cancel) {
            return;
        }
        const next = KanbanBoardStateMachine.ToggleCollapsedKey(this.CollapsedSwimlanes, swimlaneKey);

        this.CollapsedSwimlanes = next;
        this.CollapsedSwimlanesChange.emit(next);
        this.SwimlaneCollapseToggle.emit({
            SwimlaneKey: swimlaneKey,
            Collapsed: !currentlyCollapsed,
            CollapsedSwimlanes: next,
        });
        const label = this.Swimlanes.find((l) => l.Key === swimlaneKey)?.Label ?? swimlaneKey;
        this.announce(`${label} swimlane ${!currentlyCollapsed ? 'collapsed' : 'expanded'}.`);
    }

    /** Triggers a change detection refresh. */
    public Refresh(): void {
        this.cdr.markForCheck();
    }

    /** Programmatically moves a card across columns and/or swimlanes through cancelable Before/After events. */
    public MoveCard(cardID: string, toColumn: string, toSwimlane?: string): boolean {
        const card = this.Cards.find((c) => KanbanIdsEqual(c.ID, cardID));
        if (!card || this.ReadOnly || !this.canDropInColumn(toColumn)) {
            return false;
        }
        const targetLane = toSwimlane ?? card.SwimlaneKey;
        if (card.ColumnKey === toColumn && card.SwimlaneKey === targetLane) {
            return false;
        }
        return this.executeCardMove(card, card.ColumnKey, toColumn, card.SwimlaneKey, targetLane);
    }

    /** Programmatically selects the specified card IDs. */
    public SelectCards(ids: readonly string[]): void {
        this.SelectedIDs = [...ids];
        const selectedSet = new KanbanIdSet(this.SelectedIDs);
        const selectedCards = this.Cards.filter((c) => selectedSet.Has(c.ID));
        this.SelectedIDsChange.emit([...this.SelectedIDs]);
        this.SelectionChange.emit({
            SelectedIDs: [...this.SelectedIDs],
            SelectedCards: selectedCards,
            AnchorID: this.selectionAnchorID,
        });
        this.announce(`${this.SelectedIDs.length} card${this.SelectedIDs.length === 1 ? '' : 's'} selected.`);
    }

    /** Clears all selected cards. */
    public ClearSelection(): void {
        this.selectionAnchorID = null;
        this.SelectCards([]);
    }

    /** Expands all collapsed columns and swimlanes. */
    public ExpandAll(): void {
        this.CollapsedColumns = [];
        this.CollapsedSwimlanes = [];
        this.CollapsedColumnsChange.emit([]);
        this.CollapsedSwimlanesChange.emit([]);
        this.announce('All columns and swimlanes expanded.');
    }

    /** Collapses all columns and swimlanes. */
    public CollapseAll(): void {
        const allCols = this.Columns.map((c) => c.Key);
        const allLanes = this.Swimlanes.map((l) => l.Key);
        this.CollapsedColumns = allCols;
        this.CollapsedSwimlanes = allLanes;
        this.CollapsedColumnsChange.emit(allCols);
        this.CollapsedSwimlanesChange.emit(allLanes);
        this.announce('All columns and swimlanes collapsed.');
    }

    /** Captures serializable selection and collapse state. */
    public GetState(): KanbanBoardViewState {
        return {
            SelectedIDs: [...this.SelectedIDs],
            CollapsedColumns: [...this.CollapsedColumns],
            CollapsedSwimlanes: [...this.CollapsedSwimlanes],
        };
    }

    /** Restores selection and collapse state. */
    public ApplyState(state: Partial<KanbanBoardViewState>): void {
        if (state.SelectedIDs) this.SelectedIDs = [...state.SelectedIDs];
        if (state.CollapsedColumns) this.CollapsedColumns = [...state.CollapsedColumns];
        if (state.CollapsedSwimlanes) this.CollapsedSwimlanes = [...state.CollapsedSwimlanes];
        this.cdr.markForCheck();
    }

    /** Returns a bound collapse callback for `#columnHeaderTemplate` contexts. */
    public GetColumnCollapseHandler(columnKey: string): () => void {
        return () => this.ToggleColumnCollapsed(columnKey);
    }

    /** Rebuild on each checked render so parent arrays can be edited in place.
     * UUIDSet maps nullish values to the empty string. Use UUIDsEqual for them. */
    protected IndexSelection(): KanbanIdSet | undefined {
        const ids = this.SelectedIDs;
        if (ids.length < 2) return;
        for (const id of ids) {
            if (id == null) return;
        }
        return new KanbanIdSet(ids);
    }

    /** Group once for all visible cells. Hidden lanes only need their count,
     * including cards from columns absent from this board. Keep key casing exact. */
    protected IndexSwimlanes(): Map<string, SwimlaneCards<T>> | undefined {
        if (!this.Swimlanes.length) return;
        const lanes = new Map<string, SwimlaneCards<T>>();
        for (const lane of this.Swimlanes) {
            lanes.set(lane.Key, { Count: 0, Columns: this.IsSwimlaneCollapsed(lane) ? undefined : new Map() });
        }
        for (const card of this.Cards) {
            if (card?.SwimlaneKey == null) continue;
            const lane = lanes.get(card.SwimlaneKey);
            if (!lane) continue;
            lane.Count++;
            if (!lane.Columns) continue;
            const cards = lane.Columns.get(card.ColumnKey);
            if (cards) cards.push(card);
            else lane.Columns.set(card.ColumnKey, [card]);
        }
        return lanes;
    }

    /** Returns true if a card ID is currently selected. */
    public IsCardSelected(cardID: string): boolean {
        return this.SelectedIDs.some((id) => KanbanIdsEqual(id, cardID));
    }

    /** Returns a bound selection toggle callback for `#cardTemplate` contexts. */
    public GetCardSelectHandler(card: KanbanCardData<T>): (event: MouseEvent) => void {
        return (event: MouseEvent) => this.OnSelectionCheckboxClick(event, card);
    }

    /** Handles card checkbox click with Shift+click range selection support. */
    public OnSelectionCheckboxClick(event: MouseEvent, card: KanbanCardData<T>): void {
        event.stopPropagation();
        this.applyCardSelectionToggle(card, Boolean(event.shiftKey));
    }

    /** Handles card click (Shift/Meta/Ctrl click selects when selection is enabled). */
    public OnCardClick(event: MouseEvent, card: KanbanCardData<T>): void {
        if (this.EnableSelection && (event.shiftKey || event.metaKey || event.ctrlKey)) {
            this.applyCardSelectionToggle(card, Boolean(event.shiftKey));
            return;
        }
        this.CardClicked.emit(card);
    }

    /** Handles keyboard navigation and Left/Right column moves on a focused card. */
    public OnCardKeydown(
        event: KeyboardEvent,
        card: KanbanCardData<T>,
        columnKey: string,
        swimlaneKey?: string | null,
    ): void {
        if (!this.KeyboardNavigation) {
            return;
        }
        const laneKey = swimlaneKey ?? undefined;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON')) {
            return;
        }

        if (event.key === 'Enter') {
            event.preventDefault();
            this.CardDoubleClicked.emit(card);
            return;
        }

        if (event.key === ' ' && this.EnableSelection) {
            event.preventDefault();
            this.applyCardSelectionToggle(card, Boolean(event.shiftKey));
            return;
        }

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            this.moveFocusToAdjacentCard(card.ID, columnKey, laneKey, event.key === 'ArrowDown' ? 1 : -1);
            return;
        }

        if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !this.ReadOnly) {
            const delta = event.key === 'ArrowRight' ? 1 : -1;
            const targetCol = this.findAdjacentDropColumn(columnKey, delta);
            if (targetCol) {
                event.preventDefault();
                this.executeCardMove(card, columnKey, targetCol.Key, laneKey, laneKey);
            }
        }
    }

    /** Builds a composite key for column+swimlane drag-over and quick-add tracking. */
    public BuildCellKey(columnKey: string, swimlaneKey?: string | null): string {
        return swimlaneKey != null ? `${swimlaneKey}::${columnKey}` : columnKey;
    }

    /** Returns true when the given column/swimlane cell is the active drag-over target. */
    public IsDragOverCell(columnKey: string, swimlaneKey?: string | null): boolean {
        return this.DragOverColumn === columnKey && this.DragOverSwimlane === (swimlaneKey ?? undefined);
    }

    /** Opens the inline quick-add editor for a column/swimlane cell. */
    public OpenQuickAdd(columnKey: string, swimlaneKey?: string | null): void {
        if (this.ReadOnly) {
            return;
        }
        this.ActiveQuickAddCellKey = this.BuildCellKey(columnKey, swimlaneKey);
        this.QuickAddDraftTitle = '';
        this.cdr.markForCheck();
    }

    /** Updates draft title as the user types in the quick-add input. */
    public OnQuickAddInput(event: Event): void {
        const input = event.target as HTMLInputElement | null;
        this.QuickAddDraftTitle = input?.value ?? '';
    }

    /** Submits the inline quick-add draft through cancelable Before/After events. */
    public SubmitQuickAdd(columnKey: string, swimlaneKey?: string | null): void {
        const title = this.QuickAddDraftTitle.trim();
        if (!title || this.ReadOnly) {
            return;
        }
        const laneKey = swimlaneKey ?? undefined;

        const before = new KanbanBeforeQuickAddEvent(columnKey, title, laneKey, this);
        this.BeforeQuickAdd.emit(before);
        if (before.Cancel) {
            return;
        }

        const payload: KanbanQuickAddEvent = {
            ColumnKey: columnKey,
            Title: title,
            ...(laneKey !== undefined ? { SwimlaneKey: laneKey } : {}),
        };
        this.AfterQuickAdd.emit(payload);
        this.QuickAdd.emit(payload);
        this.QuickAddDraftTitle = '';
        this.ActiveQuickAddCellKey = null;
        this.announce(`Added card "${title}" to ${columnKey}.`);
    }

    /** Cancels and closes the inline quick-add input. */
    public CancelQuickAdd(): void {
        this.ActiveQuickAddCellKey = null;
        this.QuickAddDraftTitle = '';
        this.cdr.markForCheck();
    }

    /** Maps a priority label to a semantic CSS tone class. */
    public PriorityToneClass(priority: string): string {
        const normalized = priority.trim().toLowerCase();
        if (normalized === 'critical' || normalized === 'urgent') {
            return 'tone-error';
        }
        if (normalized === 'high') {
            return 'tone-warning';
        }
        if (normalized === 'medium' || normalized === 'normal') {
            return 'tone-info';
        }
        return 'tone-neutral';
    }

    /** Clamps a numeric progress value into `[0, 100]`. */
    public ClampPercent(value: number): number {
        return Math.max(0, Math.min(100, value));
    }

    /** @internal */
    public OnDragStart(
        event: DragEvent,
        card: KanbanCardData<T>,
        columnKey: string,
        swimlaneKey?: string | null,
    ): void {
        if (this.ReadOnly) {
            event.preventDefault();
            return;
        }
        this.DragCardID = card.ID;
        this.DragCard = card;
        this.DragSourceColumn = columnKey;
        this.DragSourceSwimlane = swimlaneKey ?? undefined;
        event.dataTransfer?.setData('text/plain', card.ID);
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
        }
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnDragStart}. */
    public onDragStart(event: DragEvent, card: KanbanCardData<T>, columnKey: string): void {
        this.OnDragStart(event, card, columnKey);
    }

    /** @internal */
    public OnDragEnd(): void {
        this.DragCardID = null;
        this.DragCard = null;
        this.DragSourceColumn = null;
        this.DragSourceSwimlane = undefined;
        this.DragOverColumn = null;
        this.DragOverSwimlane = undefined;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnDragEnd}. */
    public onDragEnd(): void {
        this.OnDragEnd();
    }

    /** @internal */
    public OnDragOver(event: DragEvent, columnKey: string, swimlaneKey?: string | null): void {
        if (this.ReadOnly || !this.canDropInColumn(columnKey)) {
            return;
        }
        event.preventDefault();
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'move';
        }
        const laneKey = swimlaneKey ?? undefined;
        if (this.DragOverColumn !== columnKey || this.DragOverSwimlane !== laneKey) {
            this.DragOverColumn = columnKey;
            this.DragOverSwimlane = laneKey;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link OnDragOver}. */
    public onDragOver(event: DragEvent, columnKey: string): void {
        this.OnDragOver(event, columnKey);
    }

    /** @internal */
    public OnDragLeave(columnKey: string, swimlaneKey?: string | null): void {
        const laneKey = swimlaneKey ?? undefined;
        if (this.DragOverColumn === columnKey && this.DragOverSwimlane === laneKey) {
            this.DragOverColumn = null;
            this.DragOverSwimlane = undefined;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link OnDragLeave}. */
    public onDragLeave(columnKey: string): void {
        this.OnDragLeave(columnKey);
    }

    /** @internal */
    public OnDrop(event: DragEvent, targetColumn: string, targetSwimlane?: string | null): void {
        event.preventDefault();
        const draggedCard = this.DragCard;
        const fromColumn = this.DragSourceColumn;
        const fromSwimlane = this.DragSourceSwimlane;
        const toSwimlane = targetSwimlane ?? undefined;
        this.OnDragEnd();

        if (!draggedCard || !fromColumn || this.ReadOnly || !this.canDropInColumn(targetColumn)) {
            return;
        }

        const sameColumn = fromColumn === targetColumn;
        const sameSwimlane = fromSwimlane === toSwimlane;
        if (sameColumn && sameSwimlane) {
            return;
        }

        this.executeCardMove(draggedCard, fromColumn, targetColumn, fromSwimlane, toSwimlane);
    }

    /** @deprecated Use {@link OnDrop}. */
    public onDrop(event: DragEvent, targetColumn: string): void {
        this.OnDrop(event, targetColumn);
    }

    private executeCardMove(
        card: KanbanCardData<T>,
        fromColumn: string,
        toColumn: string,
        fromSwimlane?: string,
        toSwimlane?: string,
    ): boolean {
        const before = new KanbanBeforeCardMoveEvent<T>(card, fromColumn, toColumn, fromSwimlane, toSwimlane, this);
        this.BeforeCardMove.emit(before);
        if (before.Cancel) {
            this.announce(`Move canceled for ${card.Title}${before.CancelReason ? ': ' + before.CancelReason : '.'}`);
            return false;
        }

        const after = new KanbanAfterCardMoveEvent<T>(card, fromColumn, toColumn, fromSwimlane, toSwimlane, this);
        this.AfterCardMove.emit(after);
        this.CardMoved.emit({
            Card: card,
            FromColumn: fromColumn,
            ToColumn: toColumn,
            ...(fromSwimlane !== undefined ? { FromSwimlane: fromSwimlane } : {}),
            ...(toSwimlane !== undefined ? { ToSwimlane: toSwimlane } : {}),
        });
        const toLabel = this.Columns.find((c) => c.Key === toColumn)?.Label ?? toColumn;
        const fromLabel = this.Columns.find((c) => c.Key === fromColumn)?.Label ?? fromColumn;
        this.announce(`Moved ${card.Title} from ${fromLabel} to ${toLabel}.`);
        return true;
    }

    private applyCardSelectionToggle(card: KanbanCardData<T>, shiftKey: boolean): void {
        const orderedIDs = shiftKey && this.selectionAnchorID ? this.getOrderedVisibleCardIDs() : [];
        const result = ComputeKanbanSelection(orderedIDs, this.SelectedIDs, this.selectionAnchorID, card.ID, {
            ShiftKey: shiftKey,
            Toggle: true,
        });
        this.SelectedIDs = result.SelectedIDs;
        this.selectionAnchorID = result.NextAnchorID;
        const selectedSet = new KanbanIdSet(result.SelectedIDs);
        const selectedCards = this.Cards.filter((c) => selectedSet.Has(c.ID));

        this.SelectedIDsChange.emit([...result.SelectedIDs]);
        this.SelectionChange.emit({
            SelectedIDs: [...result.SelectedIDs],
            SelectedCards: selectedCards,
            AnchorID: this.selectionAnchorID,
        });
        this.announce(`${result.SelectedIDs.length} card${result.SelectedIDs.length === 1 ? '' : 's'} selected.`);
    }

    private moveFocusToAdjacentCard(
        cardID: string,
        columnKey: string,
        swimlaneKey: string | undefined,
        delta: -1 | 1,
    ): void {
        const cellCards = this.GetCellCards(columnKey, swimlaneKey);
        const idx = cellCards.findIndex((c) => KanbanIdsEqual(c.ID, cardID));
        if (idx < 0) return;
        const next = cellCards[idx + delta];
        if (!next) return;
        const el = this.hostRef.nativeElement.querySelector<HTMLElement>(`[data-card-id="${next.ID}"]`);
        el?.focus();
    }

    private announce(message: string): void {
        this.LiveAnnouncement = message;
        this.cdr.markForCheck();
    }

    private getOrderedVisibleCardIDs(): string[] {
        const ids: string[] = [];
        const lanes = this.IndexSwimlanes();
        if (lanes) {
            for (const lane of this.Swimlanes) {
                if (this.IsSwimlaneCollapsed(lane)) continue;
                for (const col of this.Columns) {
                    if (this.IsColumnCollapsed(col)) continue;
                    for (const card of lanes.get(lane.Key)?.Columns?.get(col.Key) ?? []) {
                        ids.push(card.ID);
                    }
                }
            }
            return ids;
        }
        for (const col of this.Columns) {
            if (this.IsColumnCollapsed(col)) continue;
            for (const card of this.GetColumnCards(col.Key)) {
                ids.push(card.ID);
            }
        }
        return ids;
    }

    private findAdjacentDropColumn(currentColumnKey: string, delta: -1 | 1): KanbanColumnDef | null {
        const idx = this.Columns.findIndex((c) => c.Key === currentColumnKey);
        if (idx < 0) return null;
        for (let i = idx + delta; i >= 0 && i < this.Columns.length; i += delta) {
            const candidate = this.Columns[i];
            if (!this.IsColumnCollapsed(candidate) && this.canDropInColumn(candidate.Key)) {
                return candidate;
            }
        }
        return null;
    }

    private canDropInColumn(columnKey: string): boolean {
        const col = this.Columns.find((c) => c.Key === columnKey);
        return col ? col.CanDrop !== false : true;
    }
}
