import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnInit,
    Output,
    ViewEncapsulation,
    inject,
} from '@angular/core';
import { BaseEntity, EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type {
    KanbanAfterCardMoveEvent,
    KanbanBeforeCardMoveEvent,
    KanbanCardData,
    KanbanCardMovedEvent,
    KanbanColumnDef,
    KanbanColumnSummary,
    KanbanQuickAddEvent,
    KanbanSwimlaneDefinition,
} from '@memberjunction/ng-kanban';
import {
    BuildEntityFieldEditEligibilityCache,
    BuildPkString,
    CanInlineEditField,
    DescribeFieldReadonlyReason,
    EntityFieldEditEligibilityCache,
    GridMutationProvider,
    IsEligibilityCacheValidFor,
    KANBAN_UNASSIGNED_KEY,
    KanbanBoardProjection,
    KanbanBoardStateMachine,
    KanbanGroupingEngine,
    KanbanSummaryOp,
    PivotNumberFormat,
    ResolveSmartViewDefaults,
    CreateCurrencyFormatter,
    SaveInlineRecordPatch,
    ViewingFieldValue,
    ViewingRecord,
} from '@memberjunction/viewing-core';
import { IViewRenderer, ViewDataRequest } from '../view-type.contracts';
import { KanbanViewConfig } from './kanban-view-prop-sheet.component';
import { NormalizeRecordKey } from './record-key.helper';

const COLUMN_ACCENT_PALETTE = [
    'var(--mj-viz-1)',
    'var(--mj-viz-2)',
    'var(--mj-viz-3)',
    'var(--mj-viz-4)',
    'var(--mj-viz-5)',
    'var(--mj-viz-6)',
] as const;

/** Built once for the current entity, user and board settings. */
interface CardDisplay {
    Title: string;
    Subtitle?: string;
    Badge?: string;
    DueDate?: string;
    Avatar?: string;
    DateFormat?: Intl.DateTimeFormat;
    Numbers: SummaryFormatters;
}

interface SummaryFormatters {
    LargeCurrency?: (value: number) => string;
    SmallCurrency?: (value: number) => string;
    Number?: Intl.NumberFormat;
    Compact?: Intl.NumberFormat;
}

interface KanbanCardPayload {
    Record: ViewingRecord;
    SummaryValueText?: string;
}

/**
 * Kanban board view renderer (`KanbanViewType`) implementing {@link IViewRenderer}.
 * Connects L0 {@link KanbanGroupingEngine} + {@link KanbanBoardStateMachine} to the upgraded
 * L1 `<mj-kanban-board>`, supporting horizontal swimlanes, numeric column summaries, WIP limits,
 * 44px collapsed rails, inline quick-add, multi-select batch column moves, FLS read-only guards,
 * and optimistic drag persistence with instant rollback.
 */
@Component({
    standalone: false,
    selector: 'mj-kanban-view-renderer',
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @let boardReadOnly = IsBoardReadOnly;
        <div class="kanban-view-shell">
            <div class="kanban-view-toolbar">
                <div class="kanban-toolbar-left">
                    @if (EffectiveGroupByLabel) {
                        <span class="kanban-pill">
                            <i class="fa-solid fa-table-columns" aria-hidden="true"></i>
                            <span>Columns:</span>
                            <strong>{{ EffectiveGroupByLabel }}</strong>
                        </span>
                    }
                    @if (EffectiveSwimlaneLabel) {
                        <span class="kanban-pill kanban-pill--active">
                            <i class="fa-solid fa-bars-staggered" aria-hidden="true"></i>
                            <span>Swimlanes:</span>
                            <strong>{{ EffectiveSwimlaneLabel }}</strong>
                        </span>
                    }
                    @if (EffectiveSummaryPillText) {
                        <span class="kanban-pill">
                            <i class="fa-solid fa-calculator" aria-hidden="true"></i>
                            <span>Summary:</span>
                            <strong>{{ EffectiveSummaryPillText }}</strong>
                        </span>
                    }
                    @if (ActiveWipCount > 0) {
                        <span class="kanban-pill">
                            <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
                            <span>WIP:</span>
                            <strong>{{ ActiveWipCount }}</strong>
                        </span>
                    }
                    @if (IsSavingMove) {
                        <span class="kanban-saving-indicator">
                            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                            Saving...
                        </span>
                    }
                    @if (boardReadOnly && EffectiveGroupByField) {
                        <span
                            class="kanban-readonly-badge"
                            title="Group field is read-only for the current user">
                            <i class="fa-solid fa-lock" aria-hidden="true"></i>
                            Read-only
                        </span>
                    }
                </div>

                <div class="kanban-toolbar-right">
                    <span class="kanban-kpi-chip">
                        <span>{{ Projection.TotalRecords }} records</span>
                        @let boardSummary = FormattedBoardSummary;
                        @if (boardSummary) {
                            <span class="kanban-kpi-sep">·</span>
                            <strong>{{ boardSummary }}</strong>
                        }
                    </span>

                    @if (OverWipColumnCount > 0) {
                        <span class="kanban-wip-alert-chip" role="status">
                            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                            {{ OverWipColumnCount }} {{ OverWipColumnCount === 1 ? 'Column' : 'Columns' }} Over WIP
                        </span>
                    }

                    @if (CanCreateRecord && EffectiveGroupByField) {
                        <button
                            mjButton
                            type="button"
                            Variant="outline"
                            Size="sm"
                            AriaLabel="Toggle quick add"
                            [Toggleable]="true"
                            [Selected]="EffectiveQuickAddEnabled"
                            (click)="ToggleQuickAdd()">
                            <i class="fa-solid fa-plus" aria-hidden="true"></i>
                            <span>Quick Add</span>
                        </button>
                    }

                    <button
                        mjButton
                        type="button"
                        Variant="outline"
                        Size="sm"
                        AriaLabel="Kanban settings"
                        [Toggleable]="true"
                        [(Selected)]="ShowSettings"
                        (click)="Cdr.markForCheck()">
                        <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                        <span>Configure</span>
                    </button>
                </div>
            </div>

            @if (ErrorBanner) {
                <div class="kanban-error-banner" role="alert">
                    <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
                    <span>{{ ErrorBanner }}</span>
                    <button
                        mjButton
                        type="button"
                        Variant="icon"
                        Size="sm"
                        AriaLabel="Dismiss error"
                        (click)="DismissError()">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
            }

            @if (ShowSettings) {
                <div class="kanban-settings-popover" role="region" aria-label="Kanban configuration">
                    <div class="kanban-settings-popover-head">
                        <span class="kanban-settings-popover-title">
                            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                            Board Settings
                        </span>
                        <button
                            mjButton
                            type="button"
                            Variant="icon"
                            Size="sm"
                            AriaLabel="Close settings"
                            (click)="ToggleSettings()">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </div>
                    <mj-kanban-view-prop-sheet
                        [Provider]="Provider"
                        [entity]="entity"
                        [config]="config"
                        [ActiveColumnKeys]="ActiveColumnKeys"
                        (configChange)="OnPropSheetConfigChange($event)">
                    </mj-kanban-view-prop-sheet>
                </div>
            }

            @if (Projection.RestrictedByFls) {
                <div class="kanban-empty-wrap">
                    <mj-empty-state
                        Icon="fa-solid fa-shield-halved"
                        Title="Grouping restricted by field security"
                        Message="Your role does not have read permission for the selected Kanban grouping field." />
                </div>
            } @else if (!EffectiveGroupByField) {
                <div class="kanban-empty-wrap">
                    <mj-empty-state
                        Icon="fa-solid fa-columns"
                        Title="No groupable field available"
                        Message="Select an entity with a picklist, status, category, or foreign-key field to display a Kanban board." />
                </div>
            } @else {
                <div class="kanban-board-wrap">
                    <mj-kanban-board
                        [Columns]="BoardColumns"
                        [Cards]="BoardCards"
                        [Swimlanes]="BoardSwimlanes"
                        [ReadOnly]="boardReadOnly"
                        [EnableSelection]="!boardReadOnly"
                        [SelectedIDs]="SelectedCardIDs"
                        [CollapsedColumns]="EffectiveCollapsedColumns"
                        [CollapsedSwimlanes]="EffectiveCollapsedSwimlanes"
                        [EnableQuickAdd]="EffectiveQuickAddEnabled"
                        [QuickAddPlaceholder]="'Enter ' + EffectiveTitleFieldLabel + '...'"
                        QuickAddButtonLabel="Add card"
                        (BeforeCardMove)="OnBeforeCardMove($event)"
                        (AfterCardMove)="OnAfterCardMove($event)"
                        (CardClicked)="OnCardClicked($event)"
                        (CardDoubleClicked)="OnCardDoubleClicked($event)"
                        (AfterQuickAdd)="OnQuickAdd($event)"
                        (SelectedIDsChange)="OnSelectedIDsChange($event)"
                        (CollapsedColumnsChange)="OnCollapsedColumnsChange($event)"
                        (CollapsedSwimlanesChange)="OnCollapsedSwimlanesChange($event)">
                        <ng-template #cardTemplate let-card let-selected="selected" let-toggleSelect="toggleSelect">
                            <div class="kv-card-inner">
                                <div class="kv-card-top">
                                    <div class="kv-card-pills">
                                        @if (card.Priority) {
                                            <span class="kv-pill" [class]="'kv-pill ' + PriorityPillTone(card.Priority)">
                                                {{ card.Priority }}
                                            </span>
                                        }
                                        @if (card.BadgeText && card.BadgeText !== card.Priority) {
                                            <span class="kv-pill kv-pill--neutral">{{ card.BadgeText }}</span>
                                        }
                                    </div>
                                    @if (!boardReadOnly) {
                                        <input
                                            type="checkbox"
                                            class="mj-kanban-card-checkbox"
                                            [checked]="selected"
                                            [attr.aria-label]="'Select ' + card.Title"
                                            (click)="toggleSelect($event)" />
                                    }
                                </div>

                                <div class="card-title">{{ card.Title }}</div>

                                @if (card.Subtitle) {
                                    <div class="card-subtitle">{{ card.Subtitle }}</div>
                                }

                                @if (card.ProgressPercent != null) {
                                    <div class="kv-progress-wrap">
                                        <div class="kv-progress-track">
                                            <div
                                                class="kv-progress-bar"
                                                [style.width.%]="ClampPercent(card.ProgressPercent)"></div>
                                        </div>
                                        <span class="kv-progress-label">{{ ClampPercent(card.ProgressPercent) }}%</span>
                                    </div>
                                }

                                @if (card.MetricText || card.DueDateText || card.AvatarText) {
                                    <div class="kv-card-foot">
                                        <div class="kv-card-foot-left">
                                            @if (card.MetricText) {
                                                <span class="kv-card-metric">{{ card.MetricText }}</span>
                                            }
                                            @if (card.DueDateText) {
                                                <span class="kv-card-due" [class.is-overdue]="card.IsOverdue">
                                                    <i class="fa-regular fa-calendar" aria-hidden="true"></i>
                                                    {{ card.DueDateText }}
                                                </span>
                                            }
                                        </div>
                                        @if (card.AvatarText) {
                                            <span class="kv-card-avatar-wrap" [attr.title]="card.AvatarLabel || card.AvatarText">
                                                <span class="kv-card-avatar">{{ card.AvatarText }}</span>
                                                @if (card.AvatarLabel) {
                                                    <span class="kv-card-avatar-name">{{ card.AvatarLabel }}</span>
                                                }
                                            </span>
                                        }
                                    </div>
                                }
                            </div>
                        </ng-template>
                    </mj-kanban-board>

                    @if (SelectedCardIDs.length > 0 && !boardReadOnly) {
                        <div class="kanban-batch-bar" role="region" aria-label="Bulk actions">
                            <span class="kanban-batch-count">
                                <strong>{{ SelectedCardIDs.length }}</strong> selected
                            </span>
                            <span class="kanban-batch-label">Move to:</span>
                            <div class="kanban-batch-targets">
                                @for (col of BoardColumns; track col.Key) {
                                    <button
                                        mjButton
                                        type="button"
                                        Variant="outline"
                                        Size="sm"
                                        [disabled]="IsSavingMove"
                                        (click)="MoveSelectedCardsToColumn(col.Key)">
                                        {{ col.Label }}
                                    </button>
                                }
                            </div>
                            <button
                                mjButton
                                type="button"
                                Variant="icon"
                                Size="sm"
                                AriaLabel="Clear selection"
                                (click)="ClearSelection()">
                                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                            </button>
                        </div>
                    }
                </div>
            }
        </div>
    `,
    styles: [`
        .kanban-view-shell {
            display: flex;
            flex-direction: column;
            height: 100%;
            min-height: 0;
            position: relative;
            background: var(--mj-bg-page, var(--mj-bg-surface));
        }
        .kanban-view-toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            padding: 8px 12px;
            background: var(--mj-bg-surface-card);
            border-bottom: 1px solid var(--mj-border-default);
            flex: 0 0 auto;
        }
        .kanban-toolbar-left,
        .kanban-toolbar-right {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .kanban-pill {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 10px;
            border-radius: 7px;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .kanban-pill strong {
            color: var(--mj-text-primary);
            font-weight: 600;
        }
        .kanban-pill--active {
            border-color: var(--mj-brand-primary);
            background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
        }
        .kanban-pill--active strong {
            color: var(--mj-brand-primary);
        }
        .kanban-kpi-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 10px;
            border-radius: 999px;
            font-size: 11.5px;
            font-weight: 600;
            background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            font-variant-numeric: tabular-nums;
        }
        .kanban-kpi-sep {
            opacity: 0.6;
        }
        .kanban-wip-alert-chip {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 10px;
            border-radius: 999px;
            font-size: 11.5px;
            font-weight: 600;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
        }
        .kanban-readonly-badge {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: 600;
            background: var(--mj-bg-surface-sunken);
            color: var(--mj-text-secondary);
        }
        .kanban-saving-indicator {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            color: var(--mj-brand-primary);
        }
        .kanban-error-banner {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 12px;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border-bottom: 1px solid var(--mj-border-default);
            font-size: 12.5px;
        }
        .kanban-error-banner span {
            flex: 1 1 auto;
        }
        .kanban-settings-popover {
            background: var(--mj-bg-surface-elevated);
            border-bottom: 1px solid var(--mj-border-strong);
            box-shadow: var(--mj-shadow-md);
            z-index: 10;
        }
        .kanban-settings-popover-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 14px;
            border-bottom: 1px solid var(--mj-border-subtle);
            background: var(--mj-bg-surface);
        }
        .kanban-settings-popover-title {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: 12.5px;
            font-weight: 700;
            color: var(--mj-text-primary);
        }
        .kanban-board-wrap {
            flex: 1 1 auto;
            min-height: 0;
            overflow: auto;
            padding: 12px 14px 64px;
            position: relative;
        }
        .kanban-empty-wrap {
            flex: 1 1 auto;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
        }
        .kv-card-inner {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .kv-card-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            min-height: 16px;
        }
        .kv-card-pills {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            flex-wrap: wrap;
        }
        .kv-pill {
            display: inline-flex;
            align-items: center;
            padding: 1px 7px;
            border-radius: 999px;
            font-size: 10.5px;
            font-weight: 600;
            border: 1px solid transparent;
        }
        .kv-pill--error {
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border-color: color-mix(in srgb, var(--mj-status-error) 28%, transparent);
        }
        .kv-pill--warning {
            background: var(--mj-status-warning-bg);
            color: var(--mj-status-warning-text);
            border-color: color-mix(in srgb, var(--mj-status-warning) 30%, transparent);
        }
        .kv-pill--info {
            background: var(--mj-status-info-bg);
            color: var(--mj-status-info-text);
            border-color: color-mix(in srgb, var(--mj-status-info) 28%, transparent);
        }
        .kv-pill--neutral {
            background: var(--mj-bg-surface-sunken);
            color: var(--mj-text-secondary);
            border-color: var(--mj-border-default);
        }
        .kv-progress-wrap {
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .kv-progress-track {
            flex: 1 1 auto;
            height: 4px;
            border-radius: 999px;
            background: var(--mj-bg-surface-sunken);
            overflow: hidden;
        }
        .kv-progress-bar {
            height: 100%;
            background: var(--mj-brand-primary);
            border-radius: 999px;
        }
        .kv-progress-label {
            font-size: 10.5px;
            font-family: var(--mj-font-family-mono, monospace);
            color: var(--mj-text-muted);
        }
        .kv-card-foot {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            flex-wrap: wrap;
            padding-top: 6px;
            border-top: 1px solid var(--mj-border-subtle);
            font-size: 11px;
            color: var(--mj-text-muted);
        }
        .kv-card-foot-left {
            display: inline-flex;
            align-items: center;
            gap: 8px;
        }
        .kv-card-metric {
            font-family: var(--mj-font-family-mono, monospace);
            font-size: 12px;
            font-weight: 700;
            color: var(--mj-text-primary);
        }
        .kv-card-due {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            white-space: nowrap;
        }
        .kv-card-due.is-overdue {
            color: var(--mj-status-error-text);
            font-weight: 600;
        }
        .kv-card-avatar-wrap {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            min-width: 0;
        }
        .kv-card-avatar {
            width: 20px;
            height: 20px;
            border-radius: 50%;
            background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            font-size: 9.5px;
            font-weight: 700;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .kv-card-avatar-name {
            font-size: 11px;
            color: var(--mj-text-secondary);
            max-width: 105px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .kanban-batch-bar {
            position: sticky;
            bottom: 12px;
            margin: 12px auto 0;
            width: fit-content;
            max-width: 100%;
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
            padding: 8px 14px;
            border-radius: 999px;
            background: var(--mj-bg-surface-elevated);
            border: 1px solid var(--mj-brand-primary);
            box-shadow: var(--mj-shadow-lg);
            z-index: 8;
        }
        .kanban-batch-count {
            font-size: 12px;
            color: var(--mj-brand-primary);
        }
        .kanban-batch-label {
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .kanban-batch-targets {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
        }
    `],
})
export class KanbanViewRendererComponent
    extends BaseAngularComponent
    implements IViewRenderer<KanbanViewConfig>, OnInit
{
    protected readonly Cdr = inject(ChangeDetectorRef);

    private _entity: EntityInfo | null = null;
    private _records: ViewingRecord[] = [];
    private _config: KanbanViewConfig = {};
    private _totalRecordCount?: number;
    private _requestedLoadAllForEntityId: string | null = null;
    private _eligibilityCache: EntityFieldEditEligibilityCache | null = null;
    private activeMoveCount = 0;
    private entityEpoch = 0;
    private readonly moveGenerationByRecordKey = new Map<string, number>();
    private readonly confirmedRecordSnapshotByKey = new Map<string, ViewingRecord>();
    private readonly confirmedGenerationByKey = new Map<string, number>();
    private readonly inFlightMovesByKey = new Map<string, number>();
    private readonly cardRecordMap = new Map<string, ViewingRecord>();

    @Input()
    set entity(value: EntityInfo | null) {
        const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
        this._entity = value;
        this._eligibilityCache = null;
        if (changed) {
            this.entityEpoch++;
            this._requestedLoadAllForEntityId = null;
            this.SelectedCardIDs = [];
            this.moveGenerationByRecordKey.clear();
            this.confirmedRecordSnapshotByKey.clear();
            this.confirmedGenerationByKey.clear();
            this.inFlightMovesByKey.clear();
        }
        this.rebuildProjection();
        if (changed) {
            this.maybeRequestLoadAll();
        }
    }
    get entity(): EntityInfo | null {
        return this._entity;
    }

    @Input()
    set records(value: IViewRenderer['records']) {
        this._records = Array.isArray(value) ? (value as ViewingRecord[]).map((r) => ({ ...r })) : [];
        this.rebuildProjection();
    }
    get records(): IViewRenderer['records'] {
        return this._records;
    }

    @Input() selectedRecordId: string | null = null;
    @Input() filterText: string | null = null;

    @Input()
    set config(value: KanbanViewConfig) {
        this._config = value ?? {};
        this.rebuildProjection();
    }
    get config(): KanbanViewConfig {
        return this._config;
    }

    @Input()
    set totalRecordCount(value: number | undefined) {
        this._totalRecordCount = value;
        this.maybeRequestLoadAll();
    }
    get totalRecordCount(): number | undefined {
        return this._totalRecordCount;
    }

    @Input() page?: number;
    @Input() pageSize?: number;
    @Input() isLoading?: boolean;
    @Input() alternateBaseView: string | null = null;

    @Output() recordSelected: IViewRenderer['recordSelected'] = new EventEmitter();
    @Output() recordOpened: IViewRenderer['recordOpened'] = new EventEmitter();
    @Output() configChanged = new EventEmitter<KanbanViewConfig>();
    @Output() dataRequest = new EventEmitter<ViewDataRequest>();

    /** Latest Kanban projection computed by {@link KanbanGroupingEngine}. */
    public Projection: KanbanBoardProjection = {
        GroupByField: '',
        Columns: [],
        Swimlanes: [],
        TotalRecords: 0,
        RestrictedByFls: false,
    };

    /** Column definitions bound to `<mj-kanban-board>`. */
    public BoardColumns: KanbanColumnDef[] = [];

    /** Card definitions bound to `<mj-kanban-board>`. */
    public BoardCards: KanbanCardData<KanbanCardPayload>[] = [];

    /** Swimlane definitions bound to `<mj-kanban-board>`. */
    public BoardSwimlanes: KanbanSwimlaneDefinition[] = [];

    /** Currently selected card IDs for multi-select batch operations. */
    public SelectedCardIDs: string[] = [];

    /** True while the floating Kanban settings popover is open. */
    public ShowSettings = false;

    /** True while a drag, batch move, or quick-add save operation is in flight. */
    public IsSavingMove = false;

    /** Non-null when an FLS/permission/save error forced a rollback. */
    public ErrorBanner: string | null = null;

    public ngOnInit(): void {
        this.rebuildProjection();
        this.maybeRequestLoadAll();
    }

    /** Effective grouping field name resolved from config or smart entity defaults. */
    get EffectiveGroupByField(): string {
        if (this._config.groupByField) {
            return this._config.groupByField;
        }
        const smart = ResolveSmartViewDefaults(this._entity, this.currentUser);
        if (smart.KanbanGroupByField) {
            return smart.KanbanGroupByField;
        }
        const groupable = KanbanGroupingEngine.ResolveGroupableFields(this._entity, this.currentUser);
        return groupable[0]?.Name ?? '';
    }

    /** Display label for the active grouping field. */
    get EffectiveGroupByLabel(): string {
        return this.resolveFieldDisplayName(this.EffectiveGroupByField);
    }

    /** Active swimlane field name, if configured. */
    get EffectiveSwimlaneField(): string {
        return this._config.swimlaneField?.trim() ?? '';
    }

    /** Display label for the active swimlane field. */
    get EffectiveSwimlaneLabel(): string {
        return this.resolveFieldDisplayName(this.EffectiveSwimlaneField);
    }

    /** Display label for the card title field (used in quick-add placeholder). */
    get EffectiveTitleFieldLabel(): string {
        if (!this._entity) return 'title';
        return this.resolveFieldDisplayName(this.resolveTitleField(this._entity)) || 'title';
    }

    /** Human-readable pill text for active column summary metric (e.g. `Sum(TotalAmount)`). */
    get EffectiveSummaryPillText(): string {
        if (!this.Projection.SummaryField) return '';
        const op = this.Projection.SummaryOp ?? 'sum';
        const opLabel = op.charAt(0).toUpperCase() + op.slice(1);
        const fieldLabel = this.resolveFieldDisplayName(this.Projection.SummaryField);
        return `${opLabel}(${fieldLabel})`;
    }

    /** Formatted board-wide summary aggregate displayed in the KPI chip. */
    get FormattedBoardSummary(): string {
        if (this.Projection.TotalSummaryValue == null) return '';
        return this.formatSummaryNumber(this.Projection.TotalSummaryValue);
    }

    /** Count of columns with configured WIP limits. */
    get ActiveWipCount(): number {
        return Object.keys(this._config.wipLimits ?? {}).length;
    }

    /** Count of top-level columns currently exceeding their WIP ceiling. */
    get OverWipColumnCount(): number {
        return this.Projection.Columns.filter((c) => c.IsOverWipLimit).length;
    }

    /** Non-unassigned column keys currently rendered on the board. */
    get ActiveColumnKeys(): string[] {
        return this.Projection.Columns.filter((c) => !c.IsUnassigned).map((c) => c.Key);
    }

    get EffectiveCollapsedColumns(): string[] {
        return this._config.collapsedColumns ?? [];
    }

    get EffectiveCollapsedSwimlanes(): string[] {
        return this._config.collapsedSwimlanes ?? [];
    }

    get EffectiveQuickAddEnabled(): boolean {
        return this._config.enableQuickAdd === true && this.CanCreateRecord;
    }

    /** True when the user can create new records of this entity. */
    get CanCreateRecord(): boolean {
        if (!this._entity) return false;
        const user = this.currentUser;
        if (!user) return true;
        return Boolean(this._entity.GetUserPermisions(user)?.CanCreate);
    }

    /**
     * True when the board cannot accept persisted drags because the user lacks update
     * permission on the entity or the active grouping field fails FLS/readonly checks.
     */
    get IsBoardReadOnly(): boolean {
        if (this._config.allowCardDrag === false || !this._entity) {
            return true;
        }
        const groupByField = this.EffectiveGroupByField;
        if (!groupByField) return true;
        const user = this.currentUser;
        if (!user) {
            return false;
        }
        const cache = this.ensureEligibilityCache(this._entity, user);
        return !CanInlineEditField(cache, groupByField).editable;
    }

    /** True when the active swimlane field is editable under FLS/entity permissions. */
    get IsSwimlaneEditable(): boolean {
        if (!this._entity || !this.EffectiveSwimlaneField) return false;
        const user = this.currentUser;
        if (!user) return true;
        const cache = this.ensureEligibilityCache(this._entity, user);
        return CanInlineEditField(cache, this.EffectiveSwimlaneField).editable;
    }

    /** Handles property-sheet edits and propagates updated config up to the workspace host. */
    public OnPropSheetConfigChange(updated: KanbanViewConfig): void {
        this._config = { ...updated };
        this.configChanged.emit(this._config);
        this.rebuildProjection();
    }

    /** Toggles inline quick-add mode and persists into view config. */
    public ToggleQuickAdd(): void {
        this.OnPropSheetConfigChange({
            ...this._config,
            enableQuickAdd: !this._config.enableQuickAdd,
        });
    }

    /** Persists collapsed column keys when a column rail is toggled. */
    public OnCollapsedColumnsChange(collapsed: string[]): void {
        this.OnPropSheetConfigChange({ ...this._config, collapsedColumns: collapsed });
    }

    /** Persists collapsed swimlane keys when a swimlane is toggled. */
    public OnCollapsedSwimlanesChange(collapsed: string[]): void {
        this.OnPropSheetConfigChange({ ...this._config, collapsedSwimlanes: collapsed });
    }

    /** Tracks selected card IDs emitted by `<mj-kanban-board>`. */
    public OnSelectedIDsChange(ids: string[]): void {
        this.SelectedCardIDs = ids;
        this.Cdr.markForCheck();
    }

    /** Clears current multi-select selection. */
    public ClearSelection(): void {
        this.SelectedCardIDs = [];
        this.Cdr.markForCheck();
    }

    /** Handles card selection click. */
    public OnCardClicked(card: KanbanCardData<KanbanCardPayload>): void {
        const record = this.cardRecordMap.get(card.ID);
        if (record) {
            this.recordSelected.emit(record);
        }
    }

    /** Handles card double-click to open the full record. */
    public OnCardDoubleClicked(card: KanbanCardData<KanbanCardPayload>): void {
        const record = this.cardRecordMap.get(card.ID);
        if (record) {
            this.recordOpened.emit(record);
        }
    }

    /** Dismisses the error banner after a rolled-back drag. */
    public DismissError(): void {
        this.ErrorBanner = null;
        this.Cdr.markForCheck();
    }

    /** Toggles the floating Kanban settings popover cleanly under OnPush. */
    public ToggleSettings(): void {
        this.ShowSettings = !this.ShowSettings;
        this.Cdr.markForCheck();
    }

    /**
     * Synchronous FLS pre-flight check invoked before a drag/keyboard move completes.
     * Vetoes moves targeting an FLS-protected group-by or swimlane field.
     */
    public OnBeforeCardMove(event: KanbanBeforeCardMoveEvent<KanbanCardPayload>): void {
        if (!this._entity || !this.EffectiveGroupByField) {
            event.Cancel = true;
            return;
        }
        const user = this.currentUser;
        if (!user) return;
        const cache = this.ensureEligibilityCache(this._entity, user);

        if (event.FromColumn !== event.ToColumn) {
            const groupCheck = CanInlineEditField(cache, this.EffectiveGroupByField);
            if (!groupCheck.editable) {
                event.Cancel = true;
                event.CancelReason = `Cannot update "${this.EffectiveGroupByLabel}" (${groupCheck.reason ?? 'permission denied'}).`;
                this.showError(event.CancelReason);
                return;
            }
        }

        const swimlaneChanged =
            Boolean(this.EffectiveSwimlaneField) &&
            event.ToSwimlane !== undefined &&
            event.ToSwimlane !== event.FromSwimlane;
        if (swimlaneChanged && this.EffectiveSwimlaneField) {
            const laneCheck = CanInlineEditField(cache, this.EffectiveSwimlaneField);
            if (!laneCheck.editable) {
                event.Cancel = true;
                event.CancelReason = `Cannot update swimlane field "${this.EffectiveSwimlaneLabel}" (${laneCheck.reason ?? 'permission denied'}).`;
                this.showError(event.CancelReason);
            }
        }
    }

    /** Handles `<mj-kanban-board>`'s `AfterCardMove` event. */
    public async OnAfterCardMove(event: KanbanAfterCardMoveEvent<KanbanCardPayload>): Promise<void> {
        await this.OnCardMoved({
            Card: event.Card,
            FromColumn: event.FromColumn,
            ToColumn: event.ToColumn,
            FromSwimlane: event.FromSwimlane,
            ToSwimlane: event.ToSwimlane,
        });
    }

    /**
     * Handles drag-and-drop card moves across columns and/or swimlanes using a single atomic
     * {@link SaveInlineRecordPatch} call against the unmutated original record snapshot,
     * with per-record rollback on failure so concurrent moves of other cards are preserved.
     */
    public async OnCardMoved(event: KanbanCardMovedEvent<KanbanCardPayload>): Promise<void> {
        if (!this._entity || !this.EffectiveGroupByField) {
            return;
        }

        const record = this.cardRecordMap.get(event.Card.ID);
        if (!record) {
            return;
        }

        const patch = this.buildKanbanMovePatch(event);
        const patchedFields = Object.keys(patch);
        if (patchedFields.length === 0) {
            return;
        }

        const user = this.currentUser;
        if (!user) {
            this.showError('Cannot update card without an authenticated user.');
            return;
        }

        const entity = this._entity;
        const cache = this.ensureEligibilityCache(entity, user);
        for (const fieldName of patchedFields) {
            const eligibility = CanInlineEditField(cache, fieldName);
            if (!eligibility.editable) {
                const label = this.resolveFieldDisplayName(fieldName);
                this.showError(
                    `Cannot update "${label}" (${eligibility.reason ?? 'permission denied'}). Reverted card move.`,
                );
                return;
            }
        }

        // Capture unmutated original snapshot BEFORE optimistic UI update.
        // Only record the server-confirmed baseline when no other move is in flight for this card,
        // so an overlapping second optimistic move never overwrites the last server-confirmed state.
        const originalRecord: ViewingRecord = { ...record };
        const targetKey = NormalizeRecordKey(event.Card.ID);
        if (!this.confirmedRecordSnapshotByKey.has(targetKey)) {
            this.confirmedRecordSnapshotByKey.set(targetKey, { ...originalRecord });
        }

        const optimisticApplied = this.patchSingleRecordInPlace(entity, targetKey, patch);
        if (!optimisticApplied) {
            if ((this.inFlightMovesByKey.get(targetKey) ?? 0) === 0) {
                this.confirmedRecordSnapshotByKey.delete(targetKey);
                this.confirmedGenerationByKey.delete(targetKey);
            }
            return;
        }

        const moveGeneration = (this.moveGenerationByRecordKey.get(targetKey) ?? 0) + 1;
        this.moveGenerationByRecordKey.set(targetKey, moveGeneration);
        this.inFlightMovesByKey.set(targetKey, (this.inFlightMovesByKey.get(targetKey) ?? 0) + 1);

        const epoch = this.entityEpoch;
        this.ErrorBanner = null;
        this.activeMoveCount++;
        this.IsSavingMove = true;
        this.rebuildProjection();

        try {
            const mutationProvider = (this.ProviderToUse as GridMutationProvider) ?? null;
            const result = await SaveInlineRecordPatch({
                EntityInfo: entity,
                Record: originalRecord,
                Patch: patch,
                Provider: mutationProvider,
                ContextUser: user,
                EligibilityCache: cache,
            });

            if (epoch !== this.entityEpoch) {
                return;
            }

            const isLatestGeneration = this.moveGenerationByRecordKey.get(targetKey) === moveGeneration;

            if (!result.Success) {
                if (isLatestGeneration) {
                    const detail =
                        result.ErrorMessage ||
                        (result.FailedFieldName
                            ? DescribeFieldReadonlyReason(result.FailedFieldName, 'fls-update-denied')
                            : `Failed to move card to "${event.ToColumn}".`);
                    // Roll back ONLY the affected record to the last server-confirmed snapshot so
                    // overlapping rejected moves never strand unconfirmed intermediate values.
                    const rollbackSnapshot = this.confirmedRecordSnapshotByKey.get(targetKey) ?? originalRecord;
                    this.replaceSingleRecordInPlace(entity, targetKey, rollbackSnapshot);
                    this.showError(detail);
                    this.rebuildProjection();
                }
                return;
            }

            const reconciledValues: Record<string, ViewingFieldValue> = result.UpdatedRecord
                ? result.UpdatedRecord
                : patch;
            if (moveGeneration > (this.confirmedGenerationByKey.get(targetKey) ?? 0)) {
                const baseline = this.confirmedRecordSnapshotByKey.get(targetKey) ?? originalRecord;
                this.confirmedRecordSnapshotByKey.set(targetKey, { ...baseline, ...reconciledValues });
                this.confirmedGenerationByKey.set(targetKey, moveGeneration);
            }

            if (!isLatestGeneration) {
                return;
            }

            this.patchSingleRecordInPlace(entity, targetKey, reconciledValues);
            this.rebuildProjection();
        } catch (err) {
            if (epoch !== this.entityEpoch) {
                return;
            }
            if (this.moveGenerationByRecordKey.get(targetKey) === moveGeneration) {
                const detail =
                    err instanceof Error && err.message.trim().length > 0
                        ? err.message
                        : `Failed to move card to "${event.ToColumn}".`;
                const rollbackSnapshot = this.confirmedRecordSnapshotByKey.get(targetKey) ?? originalRecord;
                this.replaceSingleRecordInPlace(entity, targetKey, rollbackSnapshot);
                this.showError(detail);
                this.rebuildProjection();
            }
        } finally {
            if (epoch === this.entityEpoch) {
                const remaining = Math.max(0, (this.inFlightMovesByKey.get(targetKey) ?? 1) - 1);
                if (remaining === 0) {
                    const latestGen = this.moveGenerationByRecordKey.get(targetKey) ?? 0;
                    const confirmedGen = this.confirmedGenerationByKey.get(targetKey) ?? 0;
                    const confirmedSnapshot = this.confirmedRecordSnapshotByKey.get(targetKey);
                    if (confirmedGen !== latestGen && confirmedSnapshot) {
                        this.replaceSingleRecordInPlace(entity, targetKey, confirmedSnapshot);
                        this.rebuildProjection();
                    }
                    this.inFlightMovesByKey.delete(targetKey);
                    this.confirmedRecordSnapshotByKey.delete(targetKey);
                    this.confirmedGenerationByKey.delete(targetKey);
                } else {
                    this.inFlightMovesByKey.set(targetKey, remaining);
                }
            }
            this.activeMoveCount = Math.max(0, this.activeMoveCount - 1);
            this.IsSavingMove = this.activeMoveCount > 0;
            this.Cdr.markForCheck();
        }
    }

    private replaceSingleRecordInPlace(entity: EntityInfo, targetKey: string, snapshot: ViewingRecord): void {
        this._records = this._records.map((rec) => {
            const recKey = NormalizeRecordKey(BuildPkString(rec, entity));
            if (recKey !== targetKey) {
                return rec;
            }
            return { ...snapshot };
        });
    }

    private buildKanbanMovePatch(
        event: KanbanCardMovedEvent<KanbanCardPayload>,
    ): Record<string, ViewingFieldValue> {
        const patch: Record<string, ViewingFieldValue> = {};
        const groupField = this.EffectiveGroupByField;
        const swimlaneField = this.EffectiveSwimlaneField || undefined;

        if (event.FromColumn !== event.ToColumn) {
            patch[groupField] = KanbanGroupingEngine.ResolveTargetValueForColumn(event.ToColumn);
        }

        const swimlaneChanged =
            Boolean(swimlaneField) &&
            event.ToSwimlane !== undefined &&
            event.ToSwimlane !== event.FromSwimlane;
        if (swimlaneChanged && swimlaneField && event.ToSwimlane !== undefined) {
            patch[swimlaneField] = KanbanGroupingEngine.ResolveTargetValueForColumn(event.ToSwimlane);
        }

        return patch;
    }

    private patchSingleRecordInPlace(
        entity: EntityInfo,
        targetKey: string,
        fieldValues: Readonly<Record<string, ViewingFieldValue>>,
    ): boolean {
        let matched = false;
        this._records = this._records.map((rec) => {
            if (NormalizeRecordKey(BuildPkString(rec, entity)) !== targetKey) {
                return rec;
            }
            matched = true;
            return { ...rec, ...fieldValues };
        });
        return matched;
    }

    /** Moves all currently selected cards into `targetColumnKey` via FLS-guarded saves. */
    public async MoveSelectedCardsToColumn(targetColumnKey: string): Promise<void> {
        if (this.SelectedCardIDs.length === 0 || this.IsBoardReadOnly) return;
        const epoch = this.entityEpoch;
        const selectedSet = new Set(this.SelectedCardIDs.map((id) => NormalizeRecordKey(id)));
        const selectedCards = this.BoardCards.filter(
            (c) => selectedSet.has(NormalizeRecordKey(c.ID)) && c.ColumnKey !== targetColumnKey,
        );
        for (const card of selectedCards) {
            if (epoch !== this.entityEpoch) {
                return;
            }
            await this.OnCardMoved({
                Card: card,
                FromColumn: card.ColumnKey,
                ToColumn: targetColumnKey,
                FromSwimlane: card.SwimlaneKey,
                ToSwimlane: card.SwimlaneKey,
            });
        }
        if (epoch === this.entityEpoch) {
            this.ClearSelection();
        }
    }

    /** Creates a new record inline from `<mj-kanban-board>`'s quick-add input. */
    public async OnQuickAdd(event: KanbanQuickAddEvent): Promise<void> {
        if (!this._entity || !this.EffectiveGroupByField || !this.CanCreateRecord) {
            return;
        }
        const entity = this._entity;
        const epoch = this.entityEpoch;
        const provider = this.ProviderToUse;
        const user = this.currentUser;
        const titleField = this.resolveTitleField(entity);
        const payload = KanbanBoardStateMachine.BuildQuickAddPayload({
            GroupByField: this.EffectiveGroupByField,
            ColumnKey: event.ColumnKey,
            TitleField: titleField,
            TitleValue: event.Title,
            SwimlaneField: this.EffectiveSwimlaneField || undefined,
            SwimlaneKey: event.SwimlaneKey,
        });

        this.activeMoveCount++;
        this.IsSavingMove = true;
        this.ErrorBanner = null;
        this.Cdr.markForCheck();

        try {
            const newEntity = await provider.GetEntityObject<BaseEntity>(entity.Name, user);
            if (epoch !== this.entityEpoch) {
                return;
            }
            newEntity.NewRecord();
            for (const [fieldName, value] of Object.entries(payload)) {
                const field = newEntity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
                if (field) {
                    field.Value = value;
                }
            }
            const saved = await newEntity.Save();
            if (epoch !== this.entityEpoch) {
                return;
            }
            if (!saved) {
                const msg = newEntity.LatestResult?.CompleteMessage || 'Failed to create record.';
                this.showError(msg);
                return;
            }
            const createdRow = newEntity.GetAll() as ViewingRecord;
            this._records = [...this._records, createdRow];
            this.rebuildProjection();
        } catch (err) {
            if (epoch !== this.entityEpoch) {
                return;
            }
            const msg = err instanceof Error ? err.message : 'Failed to create record.';
            this.showError(msg);
        } finally {
            this.activeMoveCount = Math.max(0, this.activeMoveCount - 1);
            this.IsSavingMove = this.activeMoveCount > 0;
            this.Cdr.markForCheck();
        }
    }

    /** Maps priority text to a semantic pill tone class. */
    public PriorityPillTone(priority: string): string {
        const lower = priority.trim().toLowerCase();
        if (lower === 'critical' || lower === 'urgent') return 'kv-pill--error';
        if (lower === 'high') return 'kv-pill--warning';
        if (lower === 'medium' || lower === 'normal') return 'kv-pill--info';
        return 'kv-pill--neutral';
    }

    /** Clamps a numeric progress value into `[0, 100]`. */
    public ClampPercent(value: number): number {
        return Math.max(0, Math.min(100, Math.round(value)));
    }

    private showError(message: string): void {
        this.ErrorBanner = message;
        MJNotificationService.Instance?.CreateSimpleNotification(message, 'warning', 4500);
        this.Cdr.markForCheck();
    }

    private rebuildProjection(): void {
        this.cardRecordMap.clear();

        if (!this._entity || !this.EffectiveGroupByField) {
            this.Projection = {
                GroupByField: '',
                Columns: [],
                Swimlanes: [],
                TotalRecords: 0,
                RestrictedByFls: false,
            };
            this.BoardColumns = [];
            this.BoardCards = [];
            this.BoardSwimlanes = [];
            this.Cdr.markForCheck();
            return;
        }

        const smartDefaults = ResolveSmartViewDefaults(this._entity, this.currentUser);
        const effectiveSummaryField = this.resolveEffectiveSummaryField(smartDefaults.ChartMeasureField);

        this.Projection = KanbanGroupingEngine.Group(
            this._records,
            {
                GroupByField: this.EffectiveGroupByField,
                SwimlaneField: this.EffectiveSwimlaneField || undefined,
                SummaryField: effectiveSummaryField || undefined,
                SummaryOp: this._config.summaryOp ?? (effectiveSummaryField ? 'sum' : undefined),
                IncludeUnassignedColumn: this._config.includeUnassignedColumn ?? true,
                UnassignedLabel: this._config.unassignedLabel,
                WipLimits: this._config.wipLimits,
                ColumnOrder: this._config.columnOrder,
                CollapsedColumns: this._config.collapsedColumns,
                CollapsedSwimlanes: this._config.collapsedSwimlanes,
                SortByField: this._config.sortByField,
                SortDirection: this._config.sortDirection,
            },
            this._entity,
            this.currentUser,
        );

        const summaryLabel = this.EffectiveSummaryPillText || undefined;
        // Column, lane and cell summaries share this rebuild's format and currency.
        const numbers: SummaryFormatters = {};
        this.BoardColumns = this.Projection.Columns.map((col, idx) => ({
            Key: col.Key,
            Label: col.Label,
            Color: col.IsUnassigned
                ? 'var(--mj-border-strong)'
                : COLUMN_ACCENT_PALETTE[idx % COLUMN_ACCENT_PALETTE.length],
            HollowDot: idx === 0 && !col.IsUnassigned,
            WipLimit: col.WipLimit,
            Collapsed: col.IsCollapsed,
            Summary: this.buildSummaryDescriptor(col.SummaryValue, numbers, summaryLabel),
        }));

        this.BoardSwimlanes = this.Projection.Swimlanes.map((lane, idx) => {
            const columnSummaries: Record<string, KanbanColumnSummary> = {};
            for (const laneCol of lane.Columns) {
                const desc = this.buildSummaryDescriptor(laneCol.SummaryValue, numbers, summaryLabel);
                if (desc) {
                    columnSummaries[laneCol.Key] = desc;
                }
            }
            return {
                Key: lane.Key,
                Label: lane.Label,
                Color: lane.IsUnassigned
                    ? 'var(--mj-border-strong)'
                    : COLUMN_ACCENT_PALETTE[idx % COLUMN_ACCENT_PALETTE.length],
                Collapsed: lane.IsCollapsed,
                Summary: this.buildSummaryDescriptor(lane.SummaryValue, numbers, summaryLabel),
                ColumnSummaries: Object.keys(columnSummaries).length > 0 ? columnSummaries : undefined,
            };
        });

        this.BoardCards = this.buildBoardCards(this._entity);
        this.Cdr.markForCheck();
    }

    private resolveCardDisplay(entity: EntityInfo): CardDisplay {
        const titleField = this.resolveTitleField(entity);
        const subtitleField = this.resolveEffectiveSubtitleField(entity, titleField);
        const badgeField = this.resolveEffectiveBadgeField(entity, titleField, subtitleField);
        const dueDateField = this.resolveEffectiveDueDateField(entity);
        const avatarField = this.resolveEffectiveAvatarField(entity, titleField, subtitleField);

        return { Title: titleField, Subtitle: subtitleField, Badge: badgeField, DueDate: dueDateField, Avatar: avatarField, Numbers: {} };
    }

    private buildBoardCards(entity: EntityInfo): KanbanCardData<KanbanCardPayload>[] {
        const cards: KanbanCardData<KanbanCardPayload>[] = [];
        if (this.Projection.TotalRecords === 0) return cards;
        // The next rebuild rechecks field permissions, config and the local time zone.
        const display = this.resolveCardDisplay(entity);
        const hasSwimlanes = this.Projection.Swimlanes.length > 0;

        if (hasSwimlanes) {
            this.Projection.Swimlanes.forEach((lane, laneIdx) => {
                lane.Columns.forEach((col, colIdx) => {
                    col.Records.forEach((rec, recIdx) => {
                        cards.push(this.mapRecordToCard(rec, entity, display, col.Key, colIdx, laneIdx * 1000 + recIdx, lane.Key));
                    });
                });
            });
            return cards;
        }

        this.Projection.Columns.forEach((col, colIdx) => {
            col.Records.forEach((rec, recIdx) => {
                cards.push(this.mapRecordToCard(rec, entity, display, col.Key, colIdx, recIdx));
            });
        });
        return cards;
    }

    private mapRecordToCard(
        rec: ViewingRecord,
        entity: EntityInfo,
        display: CardDisplay,
        colKey: string,
        colIdx: number,
        recIdx: number,
        swimlaneKey?: string,
    ): KanbanCardData<KanbanCardPayload> {
        const cardId = this.resolveCardId(rec, entity, colIdx, recIdx);
        this.cardRecordMap.set(cardId, rec);

        const titleStr = this.readNonEmptyString(rec, display.Title) || cardId;
        const subtitleStr = this.readNonEmptyString(rec, display.Subtitle);
        const badgeStr = this.readNonEmptyString(rec, display.Badge);
        const priorityStr = this.readNonEmptyString(rec, this._config.priorityField);
        const avatarRaw = this.readNonEmptyString(rec, display.Avatar);
        const dueDateInfo = this.formatDueDate(display.DueDate ? rec[display.DueDate] : undefined, display);
        const progressNum = this.readNumericValue(rec, this._config.progressField);
        const summaryMetricText = this.formatRecordMetric(rec, display.Numbers);
        const colColor =
            colKey === KANBAN_UNASSIGNED_KEY
                ? 'var(--mj-border-strong)'
                : COLUMN_ACCENT_PALETTE[colIdx % COLUMN_ACCENT_PALETTE.length];

        return {
            ID: cardId,
            ColumnKey: colKey,
            ...(swimlaneKey !== undefined ? { SwimlaneKey: swimlaneKey } : {}),
            Title: titleStr,
            ...(subtitleStr ? { Subtitle: subtitleStr } : {}),
            ...(badgeStr ? { BadgeText: badgeStr, BadgeColor: colColor } : {}),
            ...(priorityStr ? { Priority: priorityStr } : {}),
            ...(summaryMetricText ? { MetricText: summaryMetricText } : {}),
            ...(dueDateInfo ? { DueDateText: dueDateInfo.Text, IsOverdue: dueDateInfo.IsOverdue } : {}),
            ...(avatarRaw ? { AvatarText: this.computeInitials(avatarRaw), AvatarLabel: avatarRaw } : {}),
            ...(progressNum !== null ? { ProgressPercent: progressNum } : {}),
            Color: colColor,
            Data: { Record: rec, SummaryValueText: summaryMetricText },
        };
    }

    private isReadableNonGuidField(field: EntityFieldInfo, denied: ReadonlySet<string>): boolean {
        if (field.IsPrimaryKey || field.Name.startsWith('__mj_')) return false;
        if (denied.has(field.Name.toLowerCase())) return false;
        const sqlType = (field.Type ?? '').trim().toLowerCase();
        if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') return false;
        if (field.RelatedEntityID && !field.IsVirtual) return false;
        return true;
    }

    private resolveEffectiveSummaryField(smartMeasureField: string | null): string | null {
        if (this._config.summaryField !== undefined) {
            return this._config.summaryField?.trim() || null;
        }
        return smartMeasureField;
    }

    private resolveEffectiveSubtitleField(entity: EntityInfo, titleField: string): string | undefined {
        if (this._config.subtitleField !== undefined) {
            return this._config.subtitleField || undefined;
        }
        const user = this.currentUser;
        const denied = user ? entity.GetDeniedReadFields(user) : new Set<string>();
        const excluded = new Set([titleField.toLowerCase(), this.EffectiveGroupByField.toLowerCase()]);
        const readableStrings = entity.Fields.filter(
            (f) => f.TSType === 'string' && !excluded.has(f.Name.toLowerCase()) && this.isReadableNonGuidField(f, denied),
        );
        const preferred = ['company', 'billto', 'customer', 'account', 'organization', 'client', 'ordertype', 'category', 'description'];
        for (const kw of preferred) {
            const match = readableStrings.find((f) => f.Name.toLowerCase().includes(kw) && f.DefaultInView)
                ?? readableStrings.find((f) => f.Name.toLowerCase().includes(kw));
            if (match) return match.Name;
        }
        return readableStrings.find((f) => f.DefaultInView)?.Name;
    }

    private resolveEffectiveBadgeField(
        entity: EntityInfo,
        titleField: string,
        subtitleField?: string,
    ): string | undefined {
        if (this._config.badgeField !== undefined) {
            return this._config.badgeField || undefined;
        }
        const user = this.currentUser;
        const denied = user ? entity.GetDeniedReadFields(user) : new Set<string>();
        const excluded = new Set(
            [titleField, subtitleField, this.EffectiveGroupByField]
                .filter((v): v is string => Boolean(v))
                .map((v) => v.toLowerCase()),
        );
        const preferred = ['priority', 'tier', 'ordertype', 'type', 'category', 'stage', 'severity'];
        const readableStrings = entity.Fields.filter(
            (f) => f.TSType === 'string' && !excluded.has(f.Name.toLowerCase()) && this.isReadableNonGuidField(f, denied),
        );
        for (const kw of preferred) {
            const match = readableStrings.find((f) => f.Name.toLowerCase().includes(kw));
            if (match) return match.Name;
        }
        return undefined;
    }

    private resolveEffectiveDueDateField(entity: EntityInfo): string | undefined {
        if (this._config.dueDateField !== undefined) {
            return this._config.dueDateField || undefined;
        }
        const user = this.currentUser;
        const denied = user ? entity.GetDeniedReadFields(user) : new Set<string>();
        const dateFields = entity.Fields.filter(
            (f) => f.TSType === 'Date' && this.isReadableNonGuidField(f, denied),
        );
        const preferred = ['due', 'target', 'delivery', 'orderdate', 'scheduled', 'start'];
        for (const kw of preferred) {
            const match = dateFields.find((f) => f.Name.toLowerCase().includes(kw));
            if (match) return match.Name;
        }
        return dateFields.find((f) => f.DefaultInView)?.Name ?? dateFields[0]?.Name;
    }

    private resolveEffectiveAvatarField(
        entity: EntityInfo,
        titleField: string,
        subtitleField?: string,
    ): string | undefined {
        if (this._config.avatarField !== undefined) {
            return this._config.avatarField || undefined;
        }
        const user = this.currentUser;
        const denied = user ? entity.GetDeniedReadFields(user) : new Set<string>();
        const excluded = new Set(
            [titleField, subtitleField, this.EffectiveGroupByField]
                .filter((v): v is string => Boolean(v))
                .map((v) => v.toLowerCase()),
        );
        const preferred = ['assignee', 'owner', 'billto', 'contact', 'person', 'assignedto'];
        const readableStrings = entity.Fields.filter(
            (f) => f.TSType === 'string' && !excluded.has(f.Name.toLowerCase()) && this.isReadableNonGuidField(f, denied),
        );
        for (const kw of preferred) {
            const match = readableStrings.find((f) => f.Name.toLowerCase().includes(kw));
            if (match) return match.Name;
        }
        return undefined;
    }

    private buildSummaryDescriptor(
        value: number | null | undefined,
        numbers: SummaryFormatters,
        label?: string,
    ): KanbanColumnSummary | undefined {
        if (value == null) return undefined;
        return {
            Label: label,
            FormattedValue: this.formatSummaryNumber(value, numbers),
            RawValue: value,
        };
    }

    private formatSummaryNumber(value: number, numbers: SummaryFormatters = {}): string {
        const format: PivotNumberFormat = this._config.summaryFormat ?? this.inferSummaryFormat();
        const configCurrencyCode = (this._config as KanbanViewConfig & { currencyCode?: string }).currencyCode;
        switch (format) {
            case 'currency': {
                if (!Number.isFinite(value)) return '—';
                const large = Math.abs(value) >= 100;
                const key = large ? 'LargeCurrency' : 'SmallCurrency';
                numbers[key] ??= CreateCurrencyFormatter(configCurrencyCode, 'en-US', large ? 0 : 2);
                return numbers[key]?.(value) ?? value.toLocaleString('en-US');
            }
            case 'percent':
                return `${(value * (Math.abs(value) <= 1 ? 100 : 1)).toFixed(1)}%`;
            case 'integer':
                return Math.round(value).toLocaleString('en-US');
            case 'compact':
                numbers.Compact ??= new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
                return numbers.Compact.format(value);
            default:
                numbers.Number ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
                return numbers.Number.format(value);
        }
    }

    private inferSummaryFormat(): PivotNumberFormat {
        const fieldName = (this._config.summaryField ?? this.Projection.SummaryField ?? '').toLowerCase();
        if (
            fieldName.includes('amount') ||
            fieldName.includes('price') ||
            fieldName.includes('total') ||
            fieldName.includes('gross') ||
            fieldName.includes('net') ||
            fieldName.includes('revenue') ||
            fieldName.includes('cost')
        ) {
            return 'currency';
        }
        return 'compact';
    }

    private formatRecordMetric(rec: ViewingRecord, numbers: SummaryFormatters): string | undefined {
        const summaryField = this._config.summaryField ?? this.Projection.SummaryField;
        if (!summaryField) return undefined;
        const num = this.readNumericValue(rec, summaryField);
        return num !== null ? this.formatSummaryNumber(num, numbers) : undefined;
    }

    private readNonEmptyString(rec: ViewingRecord, fieldName?: string | null): string | undefined {
        if (!fieldName) return undefined;
        const raw = rec[fieldName];
        if (raw == null) return undefined;
        const str = String(raw).trim();
        return str || undefined;
    }

    private readNumericValue(rec: ViewingRecord, fieldName?: string | null): number | null {
        if (!fieldName) return null;
        const raw = rec[fieldName];
        if (raw == null || raw === '') return null;
        const num = typeof raw === 'number' ? raw : Number(raw);
        return Number.isFinite(num) ? num : null;
    }

    private formatDueDate(raw: ViewingRecord[string], display: CardDisplay): { Text: string; IsOverdue: boolean } | null {
        if (raw == null || raw === '') return null;
        const date = raw instanceof Date ? raw : new Date(String(raw));
        if (Number.isNaN(date.getTime())) return null;
        display.DateFormat ??= new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
        const text = display.DateFormat.format(date);
        return { Text: text, IsOverdue: date.getTime() < Date.now() };
    }

    private computeInitials(name: string): string {
        const parts = name.trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }

    private resolveFieldDisplayName(fieldName: string): string {
        if (!fieldName) return '';
        if (!this._entity) return fieldName;
        const field = this._entity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
        return field?.DisplayNameOrName ?? fieldName;
    }

    private resolveTitleField(entity: EntityInfo): string {
        if (this._config.titleField) {
            return this._config.titleField;
        }
        if (entity.NameField?.Name) {
            return entity.NameField.Name;
        }
        const candidate: EntityFieldInfo | undefined = entity.Fields.find(
            (f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'),
        );
        return candidate?.Name ?? '';
    }

    private resolveCardId(
        record: ViewingRecord,
        entity: EntityInfo,
        colIdx: number,
        recIdx: number,
    ): string {
        const pkStr = BuildPkString(record, entity);
        return pkStr || `kanban-card-${colIdx}-${recIdx}`;
    }

    private maybeRequestLoadAll(): void {
        if (!this._entity) {
            return;
        }
        if (this._requestedLoadAllForEntityId === this._entity.ID) {
            return;
        }
        const hasMoreRows = this._totalRecordCount != null && this._totalRecordCount > this._records.length;
        if (this._records.length === 0 || hasMoreRows) {
            this._requestedLoadAllForEntityId = this._entity.ID;
            this.dataRequest.emit({ loadAll: true });
        }
    }

    private ensureEligibilityCache(entity: EntityInfo, user: UserInfo): EntityFieldEditEligibilityCache {
        if (!IsEligibilityCacheValidFor(this._eligibilityCache, entity, user)) {
            this._eligibilityCache = BuildEntityFieldEditEligibilityCache(entity, user);
        }
        return this._eligibilityCache;
    }

    private get currentUser(): UserInfo | undefined {
        return this.ProviderToUse?.CurrentUser;
    }
}

/** Tree-shaking guard keeping {@link KanbanViewRendererComponent} and {@link KanbanViewPropSheetComponent} active. */
export function LoadKanbanViewRenderer(): void {
    // no-op
}
