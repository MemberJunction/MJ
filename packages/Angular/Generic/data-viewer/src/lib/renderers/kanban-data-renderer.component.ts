import { ChangeDetectionStrategy, Component } from '@angular/core';
import {
  BuildSmartDisplayConfigForModality,
  KanbanGroupingEngine,
  type DisplayRecord,
  type KanbanViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MjKanbanBoardComponent,
  type KanbanAfterCardMoveEvent,
  type KanbanBeforeCardMoveEvent,
  type KanbanBeforeQuickAddEvent,
  type KanbanCardData,
  type KanbanColumnDef,
  type KanbanQuickAddEvent,
  type KanbanSwimlaneDefinition,
} from '@memberjunction/ng-kanban';
import {
  DataViewerKanbanMoveEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerRowEventArgs,
} from '../contracts/data-viewer.events';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Kanban renderer (`KanbanViewType`) powered by pure L1A `<mj-kanban-board>`. */
@Component({
  standalone: true,
  selector: 'mj-kanban-data-renderer',
  imports: [MjKanbanBoardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-kanban-board
      [Columns]="Columns"
      [Cards]="Cards"
      [Swimlanes]="Swimlanes"
      [ReadOnly]="ReadOnly || Config.allowCardDrag === false || !CanMoveCards"
      [EnableSelection]="true"
      [SelectedIDs]="SelectedKeys"
      [CollapsedColumns]="Config.collapsedColumns ?? []"
      [CollapsedSwimlanes]="Config.collapsedSwimlanes ?? []"
      [EnableQuickAdd]="(Config.enableQuickAdd ?? false) && !ReadOnly"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeCardMove)="OnBeforeCardMove($event)"
      (AfterCardMove)="OnAfterCardMove($event)"
      (BeforeQuickAdd)="OnBeforeQuickAdd($event)"
      (AfterQuickAdd)="OnAfterQuickAdd($event)"
      (CardClicked)="OnCardClicked($event)"
      (CardDoubleClicked)="OnCardDoubleClicked($event)"
      (SelectedIDsChange)="SelectionChange.emit($event)">
    </mj-kanban-board>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; }`],
})
export class KanbanDataRendererComponent extends BaseDataRendererComponent<KanbanViewConfigSpec> {
  public readonly ViewTypeName = 'Kanban' as const;

  public Columns: KanbanColumnDef[] = [];
  public Cards: KanbanCardData<DisplayRecord>[] = [];
  public Swimlanes: KanbanSwimlaneDefinition[] = [];
  public ActiveGroupByField = '';

  public get CanMoveCards(): boolean {
    return this.CanMutateField(this.ActiveGroupByField);
  }

  protected override OnRendererInputsChanged(): void {
    const schema = this.EffectiveSchema;
    const denied = this.DeniedFieldNames;
    const smart = BuildSmartDisplayConfigForModality(
      'Kanban',
      schema,
      this.SafeRows,
      this.Config as Record<string, unknown>,
      denied,
    ) as KanbanViewConfigSpec;
    const groupByField =
      smart.groupByField ??
      KanbanGroupingEngine.ResolveGroupableFields(schema, denied)[0]?.Name ??
      '';
    this.ActiveGroupByField = groupByField;

    if (!groupByField) {
      this.Columns = [];
      this.Cards = [];
      this.Swimlanes = [];
      return;
    }

    const projection = KanbanGroupingEngine.Group(
      this.SafeRows,
      {
        GroupByField: groupByField,
        ColumnOrder: this.Config.columnOrder,
        IncludeUnassignedColumn: this.Config.includeUnassignedColumn,
        UnassignedLabel: this.Config.unassignedLabel,
        WipLimits: this.Config.wipLimits,
        SortByField: this.Config.sortByField,
        SortDirection: this.Config.sortDirection,
        SwimlaneField: this.Config.swimlaneField ?? undefined,
        SummaryField: this.Config.summaryField ?? undefined,
        SummaryOp: this.Config.summaryOp,
        CollapsedColumns: this.Config.collapsedColumns,
        CollapsedSwimlanes: this.Config.collapsedSwimlanes,
      },
      schema,
      denied,
    );

    this.Columns = projection.Columns.map((col) => ({
      Key: col.Key,
      Label: col.Label,
      WipLimit: col.WipLimit,
      Collapsed: col.IsCollapsed,
      Summary:
        col.SummaryValue != null
          ? { FormattedValue: String(col.SummaryValue), RawValue: col.SummaryValue }
          : undefined,
    }));

    this.Swimlanes = projection.Swimlanes.map((lane) => ({
      Key: lane.Key,
      Label: lane.Label,
      Collapsed: lane.IsCollapsed,
      Summary:
        lane.SummaryValue != null
          ? { FormattedValue: String(lane.SummaryValue), RawValue: lane.SummaryValue }
          : undefined,
    }));

    const titleField = this.Config.titleField ?? this.TitleField;
    const subtitleField = this.Config.subtitleField;
    const badgeField = this.Config.badgeField;
    const priorityField = this.Config.priorityField;
    const progressField = this.Config.progressField;

    const cards: KanbanCardData<DisplayRecord>[] = [];
    const sourceColumns =
      projection.Swimlanes.length > 0
        ? projection.Swimlanes.flatMap((lane) =>
            lane.Columns.map((col) => ({ col, swimlaneKey: lane.Key })),
          )
        : projection.Columns.map((col) => ({ col, swimlaneKey: undefined }));

    const safeRowIndices = new Map<DisplayRecord, number[]>();
    this.SafeRows.forEach((row, rowIndex) => {
      const existing = safeRowIndices.get(row);
      if (existing) {
        existing.push(rowIndex);
      } else {
        safeRowIndices.set(row, [rowIndex]);
      }
    });

    for (const { col, swimlaneKey } of sourceColumns) {
      for (const rec of col.Records) {
        const rawProgress = progressField ? Number(rec[progressField]) : null;
        const sourceIndex = safeRowIndices.get(rec)?.shift() ?? 0;
        cards.push({
          ID: this.GetRowKey(rec, sourceIndex),
          Title: String(rec[titleField] ?? 'Untitled'),
          Subtitle: subtitleField && rec[subtitleField] != null ? String(rec[subtitleField]) : undefined,
          BadgeText: badgeField && rec[badgeField] != null ? String(rec[badgeField]) : undefined,
          Priority: priorityField && rec[priorityField] != null ? String(rec[priorityField]) : undefined,
          ProgressPercent:
            rawProgress !== null && Number.isFinite(rawProgress) ? rawProgress : null,
          ColumnKey: col.Key,
          SwimlaneKey: swimlaneKey,
          Data: rec,
        });
      }
    }
    this.Cards = cards;
  }

  public OnBeforeCardMove(args: KanbanBeforeCardMoveEvent<DisplayRecord>): void {
    if (!this.CanMutateField(this.ActiveGroupByField)) {
      args.Cancel = true;
      args.CancelReason = `Field '${this.ActiveGroupByField}' is read-only or restricted by field-level security.`;
      return;
    }
    const fwd = new DataViewerKanbanMoveEventArgs(
      this,
      args.Card.ID,
      this.ActiveGroupByField,
      args.FromColumn,
      args.ToColumn,
      args.FromSwimlane,
      args.ToSwimlane,
    );
    this.BeforeCardMove.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterCardMove(args: KanbanAfterCardMoveEvent<DisplayRecord>): void {
    this.AfterCardMove.emit(
      new DataViewerKanbanMoveEventArgs(
        this,
        args.Card.ID,
        this.ActiveGroupByField,
        args.FromColumn,
        args.ToColumn,
        args.FromSwimlane,
        args.ToSwimlane,
      ),
    );
  }

  public OnCardClicked(card: KanbanCardData<DisplayRecord>): void {
    const rec = card.Data ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, card.ID);
    this.BeforeRowSelect.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, card.ID, -1, false, [card.ID]));
    }
  }

  public OnCardDoubleClicked(card: KanbanCardData<DisplayRecord>): void {
    const rec = card.Data ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, card.ID);
    this.BeforeRowOpen.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, card.ID));
    }
  }

  public OnBeforeQuickAdd(args: KanbanBeforeQuickAddEvent): void {
    if (!this.CanMutateField(this.ActiveGroupByField)) {
      args.Cancel = true;
      args.CancelReason = `Field '${this.ActiveGroupByField}' is read-only or restricted by field-level security.`;
      return;
    }
    const fwd = new DataViewerQuickCreateEventArgs(
      this,
      'kanban',
      args.Title,
      this.buildQuickAddDefaults(args.Title, args.ColumnKey, args.SwimlaneKey),
      args.ColumnKey,
      args.SwimlaneKey,
    );
    this.BeforeQuickCreate.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterQuickAdd(args: KanbanQuickAddEvent): void {
    this.AfterQuickCreate.emit(
      new DataViewerQuickCreateEventArgs(
        this,
        'kanban',
        args.Title,
        this.buildQuickAddDefaults(args.Title, args.ColumnKey, args.SwimlaneKey),
        args.ColumnKey,
        args.SwimlaneKey,
      ),
    );
  }

  private buildQuickAddDefaults(
    title: string,
    columnKey: string,
    swimlaneKey?: string,
  ): Record<string, unknown> {
    const titleField = this.Config.titleField ?? this.TitleField;
    const swimlaneField = this.Config.swimlaneField;
    return {
      ...(this.ActiveGroupByField ? { [this.ActiveGroupByField]: columnKey } : {}),
      ...(titleField ? { [titleField]: title } : {}),
      ...(swimlaneField && swimlaneKey !== undefined ? { [swimlaneField]: swimlaneKey } : {}),
    };
  }
}
