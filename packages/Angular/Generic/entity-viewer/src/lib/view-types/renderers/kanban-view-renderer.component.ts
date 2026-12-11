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
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { KanbanCardData, KanbanCardMovedEvent, KanbanColumnDef } from '@memberjunction/ng-kanban';
import {
  BuildEntityFieldEditEligibilityCache,
  BuildPkString,
  CanInlineEditField,
  EntityFieldEditEligibilityCache,
  GridMutationProvider,
  IsEligibilityCacheValidFor,
  KANBAN_UNASSIGNED_KEY,
  KanbanBoardProjection,
  KanbanGroupingEngine,
  ResolveSmartViewDefaults,
  SaveInlineCellEdit,
} from '@memberjunction/viewing-core';
import { IViewRenderer, ViewDataRequest } from '../view-type.contracts';
import { KanbanViewConfig } from './kanban-view-prop-sheet.component';

const COLUMN_ACCENT_PALETTE = [
  'var(--mj-viz-1)',
  'var(--mj-viz-2)',
  'var(--mj-viz-3)',
  'var(--mj-viz-4)',
  'var(--mj-viz-5)',
  'var(--mj-viz-6)',
] as const;

/**
 * Kanban board view renderer (`KanbanViewType`) implementing {@link IViewRenderer}.
 * Delegates grouping, WIP limit evaluation, value ordering, and FLS checks directly to
 * `@memberjunction/viewing-core`'s {@link KanbanGroupingEngine}, renders via
 * `<mj-kanban-board>`, and persists drag-and-drop column transitions with permission/FLS
 * verification and automatic rollback when a move is denied or fails to save.
 */
@Component({
  standalone: false,
  selector: 'mj-kanban-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="kanban-view-shell">
      <div class="kanban-view-toolbar">
        <div class="kanban-toolbar-left">
          <i class="fa-solid fa-columns" aria-hidden="true"></i>
          @if (EffectiveGroupByLabel) {
            <span class="kanban-grouping-label">Grouped by <strong>{{ EffectiveGroupByLabel }}</strong></span>
          }
          <span class="kanban-count-badge">{{ Projection.TotalRecords }} records</span>
          @if (IsSavingMove) {
            <span class="kanban-saving-indicator">
              <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              Saving move...
            </span>
          }
          @if (IsBoardReadOnly && EffectiveGroupByField) {
            <span class="kanban-readonly-badge" title="Group field is read-only for the current user">
              <i class="fa-solid fa-lock" aria-hidden="true"></i>
              Read-only
            </span>
          }
        </div>
        <div class="kanban-toolbar-right">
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
            <span>Settings</span>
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
        <mj-kanban-view-prop-sheet
          [entity]="entity"
          [config]="config"
          (configChange)="OnPropSheetConfigChange($event)">
        </mj-kanban-view-prop-sheet>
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
            [ReadOnly]="IsBoardReadOnly"
            (CardMoved)="OnCardMoved($event)"
            (CardClicked)="OnCardClicked($event)"
            (CardDoubleClicked)="OnCardDoubleClicked($event)">
          </mj-kanban-board>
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
      background: var(--mj-bg-surface);
    }
    .kanban-view-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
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
    }
    .kanban-grouping-label {
      font-size: 13px;
      color: var(--mj-text-secondary);
    }
    .kanban-count-badge,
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
      color: var(--mj-status-error);
      border-bottom: 1px solid var(--mj-border-default);
      font-size: 13px;
    }
    .kanban-error-banner span {
      flex: 1 1 auto;
    }
    .kanban-board-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
    }
    .kanban-empty-wrap {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
  `],
})
export class KanbanViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<KanbanViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: KanbanViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;
  private _eligibilityCache: EntityFieldEditEligibilityCache | null = null;
  private readonly cardRecordMap = new Map<string, IViewRenderer['records'][number]>();

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    this._eligibilityCache = null;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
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
    this._records = Array.isArray(value) ? [...value] : [];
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
    TotalRecords: 0,
    RestrictedByFls: false,
  };

  /** Column definitions bound to `<mj-kanban-board>`. */
  public BoardColumns: KanbanColumnDef[] = [];

  /** Card definitions bound to `<mj-kanban-board>`. */
  public BoardCards: KanbanCardData[] = [];

  /** True while the inline Kanban settings prop sheet is open. */
  public ShowSettings = false;

  /** Non-empty while a drag persistence operation is in progress. */
  public IsSavingMove = false;

  /** Non-null when an FLS/permission/save error forced a rollback. */
  public ErrorBanner: string | null = null;

  ngOnInit(): void {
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
    const fieldName = this.EffectiveGroupByField;
    if (!fieldName || !this._entity) {
      return '';
    }
    const field = this._entity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    return field?.DisplayNameOrName ?? fieldName;
  }

  /**
   * True when the board cannot accept persisted drags because the current user lacks update
   * permission on the entity or the active grouping field fails FLS/readonly checks.
   */
  get IsBoardReadOnly(): boolean {
    if (!this._entity || !this.EffectiveGroupByField) {
      return true;
    }
    const user = this.currentUser;
    if (!user) {
      return false;
    }
    const cache = this.ensureEligibilityCache(this._entity, user);
    return !CanInlineEditField(cache, this.EffectiveGroupByField).editable;
  }

  /** Handles property-sheet edits and propagates updated config up to the workspace host. */
  public OnPropSheetConfigChange(updated: KanbanViewConfig): void {
    this._config = { ...updated };
    this.configChanged.emit(this._config);
    this.rebuildProjection();
  }

  /** Handles card selection click. */
  public OnCardClicked(card: KanbanCardData): void {
    const record = this.cardRecordMap.get(card.ID);
    if (record) {
      this.recordSelected.emit(record);
    }
  }

  /** Handles card double-click to open the full record. */
  public OnCardDoubleClicked(card: KanbanCardData): void {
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

  /** Toggles the inline Kanban property sheet cleanly under OnPush. */
  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  /**
   * Handles drag-and-drop card column movement via `@memberjunction/viewing-core`'s
   * {@link SaveInlineCellEdit} helper. Optimistically updates the local column projection,
   * verifies FLS + entity update permissions, and rolls back to the original column value on refusal.
   */
  public async OnCardMoved(event: KanbanCardMovedEvent): Promise<void> {
    if (!this._entity || !this.EffectiveGroupByField) {
      return;
    }

    const record = this.cardRecordMap.get(event.Card.ID);
    if (!record) {
      return;
    }

    const groupField = this.EffectiveGroupByField;
    const originalValue = record[groupField];
    const targetValue = KanbanGroupingEngine.ResolveTargetValueForColumn(event.ToColumn);

    if (event.FromColumn === event.ToColumn) {
      return;
    }

    const user = this.currentUser;
    if (!user) {
      this.rollbackCardMove(record, groupField, originalValue, 'Cannot update card without an authenticated user.');
      return;
    }

    const cache = this.ensureEligibilityCache(this._entity, user);
    const eligibility = CanInlineEditField(cache, groupField);
    if (!eligibility.editable) {
      const reasonMsg = `Cannot update "${this.EffectiveGroupByLabel}" (${eligibility.reason ?? 'permission denied'}). Reverted card move.`;
      this.rollbackCardMove(record, groupField, originalValue, reasonMsg);
      return;
    }

    // Optimistic UI update before awaiting persistence.
    record[groupField] = targetValue;
    this.ErrorBanner = null;
    this.IsSavingMove = true;
    this.rebuildProjection();

    const mutationProvider = (this.ProviderToUse as GridMutationProvider) ?? null;
    const result = await SaveInlineCellEdit({
      entityInfo: this._entity,
      user,
      provider: mutationProvider,
      eligibilityCache: cache,
      rowSnapshot: record,
      fieldName: groupField,
      newValue: targetValue,
      originalValue,
    });

    this.IsSavingMove = false;
    if (!result.success) {
      const detail = result.errorMessage || `Failed to move card to "${event.ToColumn}".`;
      this.rollbackCardMove(record, groupField, result.rollbackValue, detail);
      return;
    }

    if (result.updatedRowData) {
      Object.assign(record, result.updatedRowData);
    }
    this.rebuildProjection();
  }

  private rollbackCardMove(
    record: IViewRenderer['records'][number],
    fieldName: string,
    rollbackValue: IViewRenderer['records'][number][string],
    message: string
  ): void {
    record[fieldName] = rollbackValue;
    this.ErrorBanner = message;
    this.IsSavingMove = false;
    MJNotificationService.Instance?.CreateSimpleNotification(message, 'warning', 4500);
    this.rebuildProjection();
  }

  private rebuildProjection(): void {
    this.cardRecordMap.clear();

    if (!this._entity || !this.EffectiveGroupByField) {
      this.Projection = {
        GroupByField: '',
        Columns: [],
        TotalRecords: 0,
        RestrictedByFls: false,
      };
      this.BoardColumns = [];
      this.BoardCards = [];
      this.Cdr.markForCheck();
      return;
    }

    this.Projection = KanbanGroupingEngine.Group(
      this._records,
      {
        GroupByField: this.EffectiveGroupByField,
        IncludeUnassignedColumn: this._config.includeUnassignedColumn ?? true,
        WipLimits: this._config.wipLimits,
        SortByField: this._config.sortByField,
        SortDirection: this._config.sortDirection,
      },
      this._entity,
      this.currentUser
    );

    this.BoardColumns = this.Projection.Columns.map((col, idx) => ({
      Key: col.Key,
      Label: col.WipLimit != null ? `${col.Label} (${col.Count}/${col.WipLimit})` : col.Label,
      Color: col.IsOverWipLimit
        ? 'var(--mj-status-error)'
        : COLUMN_ACCENT_PALETTE[idx % COLUMN_ACCENT_PALETTE.length],
    }));

    const titleField = this.resolveTitleField(this._entity);
    const subtitleField = this._config.subtitleField;
    const badgeField = this._config.badgeField;
    const cards: KanbanCardData[] = [];

    this.Projection.Columns.forEach((col, colIdx) => {
      const colColor = col.IsUnassigned
        ? 'var(--mj-border-strong)'
        : COLUMN_ACCENT_PALETTE[colIdx % COLUMN_ACCENT_PALETTE.length];

      col.Records.forEach((rec, recIdx) => {
        const cardId = this.resolveCardId(rec, this._entity!, colIdx, recIdx);
        this.cardRecordMap.set(cardId, rec);
        const titleRaw = titleField ? rec[titleField] : undefined;
        const subtitleRaw = subtitleField ? rec[subtitleField] : undefined;
        const badgeRaw = badgeField ? rec[badgeField] : undefined;
        const titleStr = titleRaw != null && String(titleRaw).trim() !== ''
          ? String(titleRaw)
          : cardId;

        cards.push({
          ID: cardId,
          ColumnKey: col.Key === KANBAN_UNASSIGNED_KEY ? KANBAN_UNASSIGNED_KEY : col.Key,
          Title: titleStr,
          ...(subtitleRaw != null && String(subtitleRaw).trim() !== ''
            ? { Subtitle: String(subtitleRaw) }
            : {}),
          ...(badgeRaw != null && String(badgeRaw).trim() !== ''
            ? { BadgeText: String(badgeRaw), BadgeColor: colColor }
            : {}),
          Color: colColor,
        });
      });
    });

    this.BoardCards = cards;
    this.Cdr.markForCheck();
  }

  private resolveTitleField(entity: EntityInfo): string {
    if (this._config.titleField) {
      return this._config.titleField;
    }
    if (entity.NameField?.Name) {
      return entity.NameField.Name;
    }
    const candidate: EntityFieldInfo | undefined = entity.Fields.find(
      (f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_')
    );
    return candidate?.Name ?? '';
  }

  private resolveCardId(
    record: IViewRenderer['records'][number],
    entity: EntityInfo,
    colIdx: number,
    recIdx: number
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
