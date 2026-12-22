import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import {
  ToCalendarDate,
  type DisplayRecord,
  type GanttDependencyType,
  type GanttViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MjGanttChartComponent,
  type AfterLinkCreateEventArgs,
  type AfterLinkDeleteEventArgs,
  type AfterTaskRescheduleEventArgs,
  type AfterTaskResizeEventArgs,
  type BeforeLinkCreateEventArgs,
  type BeforeLinkDeleteEventArgs,
  type BeforeTaskRescheduleEventArgs,
  type BeforeTaskResizeEventArgs,
  type GanttItemClickedEvent,
  type GanttItemData,
  type GanttLinkData,
  type GanttZoomLevelName,
} from '@memberjunction/ng-gantt';
import {
  DataViewerLinkEventArgs,
  DataViewerRowEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
} from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/**
 * L2A Gantt renderer (`GanttViewType`) powered strictly by pure L1A `<mj-gantt-chart>`
 * (100% MJ-owned pure L0/L1 engine — ZERO `dhtmlx-gantt`).
 * Enforces FLS gates on start/end/dependency mutations and propagates synchronous
 * `MJCancellableEventArgs` (`BeforeTaskReschedule`, `BeforeTaskResize`, `BeforeLinkCreate`, `BeforeLinkDelete`).
 */
@Component({
  standalone: true,
  selector: 'mj-gantt-data-renderer',
  imports: [MjGanttChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-gantt-chart
      [Items]="Items"
      [Links]="Links"
      [ReadOnly]="ReadOnly || !CanEditSchedule"
      [ShowCriticalPath]="Config.showCriticalPath ?? true"
      [ShowBaselines]="Config.showBaselines ?? true"
      [ShowDependencies]="Config.showDependencies ?? true"
      [ShowTodayMarker]="Config.showTodayMarker ?? true"
      [ShowResourceLoad]="Config.showResourceLoad ?? false"
      [AutoSchedule]="Config.autoSchedule ?? false"
      [ZoomLevel]="ResolvedZoomLevel"
      [AriaLabel]="AriaLabel"
      [ShowZoomControls]="true"
      (ItemClicked)="OnItemClicked($event)"
      (ItemDoubleClicked)="OnItemDoubleClicked($event)"
      (BeforeTaskReschedule)="OnBeforeTaskReschedule($event)"
      (AfterTaskReschedule)="OnAfterTaskReschedule($event)"
      (BeforeTaskResize)="OnBeforeTaskResize($event)"
      (AfterTaskResize)="OnAfterTaskResize($event)"
      (BeforeLinkCreate)="OnBeforeLinkCreate($event)"
      (AfterLinkCreate)="OnAfterLinkCreate($event)"
      (BeforeLinkDelete)="OnBeforeLinkDelete($event)"
      (AfterLinkDelete)="OnAfterLinkDelete($event)">
    </mj-gantt-chart>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 360px; }`],
})
export class GanttDataRendererComponent extends BaseDataRendererComponent<GanttViewConfigSpec> {
  public readonly ViewTypeName = 'Gantt' as const;

  @ViewChild(MjGanttChartComponent) public GanttWidget?: MjGanttChartComponent;

  public Items: GanttItemData<DisplayRecord>[] = [];
  public Links: GanttLinkData[] = [];
  public ResolvedZoomLevel: GanttZoomLevelName = 'week';
  public StartDateField = '';
  public EndDateField = '';

  public get CanEditSchedule(): boolean {
    return this.CanMutateField(this.StartDateField) || this.CanMutateField(this.EndDateField);
  }

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const startField =
      this.Config.startDateField ??
      fields.find((f) => f.SemanticRole === 'start-date')?.Name ??
      fields.find((f) => f.DataType === 'date' || f.DataType === 'datetime')?.Name ??
      '';
    const endField =
      this.Config.endDateField ??
      fields.find((f) => f.SemanticRole === 'end-date')?.Name ??
      '';
    const baselineStartField =
      this.Config.baselineStartField ??
      fields.find((f) => f.SemanticRole === 'baseline-start')?.Name ??
      '';
    const baselineEndField =
      this.Config.baselineEndField ??
      fields.find((f) => f.SemanticRole === 'baseline-end')?.Name ??
      '';
    const parentField =
      this.Config.parentField ??
      fields.find((f) => f.SemanticRole === 'parent-key')?.Name ??
      '';
    const depField =
      this.Config.dependencyField ??
      fields.find((f) => f.SemanticRole === 'dependency-key')?.Name ??
      '';
    const progressField =
      this.Config.progressField ??
      fields.find((f) => f.SemanticRole === 'progress')?.Name ??
      '';
    const assigneeField =
      this.Config.assigneeField ??
      fields.find((f) => f.SemanticRole === 'assignee')?.Name ??
      '';
    const statusField =
      this.Config.statusField ??
      fields.find((f) => f.SemanticRole === 'status')?.Name ??
      '';
    const effortField =
      this.Config.effortField ??
      fields.find((f) => f.SemanticRole === 'effort')?.Name ??
      '';
    const titleField = this.Config.titleField ?? this.TitleField;

    this.StartDateField = startField;
    this.EndDateField = endField;
    this.ResolvedZoomLevel = this.normalizeZoom(this.Config.zoomLevel);

    if (!startField) {
      this.Items = [];
      this.Links = [];
      return;
    }

    const startMeta = fields.find((f) => f.Name.toLowerCase() === startField.toLowerCase());
    const startDateOnly = Boolean(startMeta?.IsDateOnly || startMeta?.DataType === 'date');
    const collapsed = new Set((this.Config.collapsedTaskIds ?? []).map((id) => id.toLowerCase()));

    const items: GanttItemData<DisplayRecord>[] = [];
    const links: GanttLinkData[] = [];

    this.SafeRows.forEach((rec, idx) => {
      const start = ToCalendarDate(rec[startField], startDateOnly);
      if (!start) return;
      const id = this.GetRowKey(rec, idx);
      const end = endField ? ToCalendarDate(rec[endField], startDateOnly) : null;
      const baseStart = baselineStartField ? ToCalendarDate(rec[baselineStartField], startDateOnly) : null;
      const baseEnd = baselineEndField ? ToCalendarDate(rec[baselineEndField], startDateOnly) : null;
      const rawParent = parentField ? rec[parentField] : null;
      const rawProgress = progressField ? Number(rec[progressField]) : undefined;
      const rawEffort = effortField ? Number(rec[effortField]) : undefined;
      const isMilestone = Boolean(end && end.getTime() === start.getTime());

      items.push({
        ID: id,
        Name: String(rec[titleField] ?? `Task ${idx + 1}`),
        StartDate: start,
        ...(end ? { EndDate: end } : { Duration: 1 }),
        ...(baseStart ? { BaselineStartDate: baseStart } : {}),
        ...(baseEnd ? { BaselineEndDate: baseEnd } : {}),
        ...(rawProgress !== undefined && Number.isFinite(rawProgress) ? { Progress: rawProgress } : {}),
        ...(rawParent != null && String(rawParent).trim() ? { ParentID: String(rawParent).trim() } : {}),
        Open: !collapsed.has(id.toLowerCase()),
        Type: isMilestone ? 'milestone' : 'task',
        Assignee: assigneeField && rec[assigneeField] != null ? String(rec[assigneeField]) : null,
        Status: statusField && rec[statusField] != null ? String(rec[statusField]) : null,
        ...(rawEffort !== undefined && Number.isFinite(rawEffort) ? { EffortHours: rawEffort } : {}),
        ReadOnly: this.ReadOnly || !this.CanEditSchedule,
        Data: rec,
      });

      if (depField && rec[depField] != null) {
        const rawDep = String(rec[depField]).trim();
        if (rawDep) {
          for (const part of rawDep.split(',').map((s) => s.trim()).filter(Boolean)) {
            links.push({
              ID: `${part}->${id}`,
              SourceID: part,
              TargetID: id,
              Type: 'FS' as GanttDependencyType,
            });
          }
        }
      }
    });

    this.Items = items;
    this.Links = links;
  }

  private normalizeZoom(zoom: GanttViewConfigSpec['zoomLevel']): GanttZoomLevelName {
    switch (zoom) {
      case 'hour':
      case 'day':
      case 'week':
      case 'month':
      case 'quarter':
      case 'year':
        return zoom;
      default:
        return 'week';
    }
  }

  public OnItemClicked(event: GanttItemClickedEvent): void {
    const rec = (event.Item.Data as DisplayRecord | undefined) ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, event.Item.ID);
    this.BeforeRowSelect.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, event.Item.ID, -1, false, [event.Item.ID]));
    }
  }

  public OnItemDoubleClicked(event: GanttItemClickedEvent): void {
    const rec = (event.Item.Data as DisplayRecord | undefined) ?? {};
    const fwd = new DataViewerRowEventArgs(this, rec, event.Item.ID);
    this.BeforeRowOpen.emit(fwd);
    if (!fwd.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, event.Item.ID));
    }
  }

  public OnBeforeTaskReschedule(args: BeforeTaskRescheduleEventArgs): void {
    if (!this.CanEditSchedule) {
      args.Cancel = true;
      args.CancelReason = 'Schedule fields are read-only or restricted by field-level security.';
      return;
    }
    const fwd = new DataViewerTaskRescheduleEventArgs(
      this,
      args.Item.ID,
      args.PreviousStartDate,
      args.PreviousEndDate,
      args.NewStartDate,
      args.NewEndDate,
      args.DeltaDays,
    );
    this.BeforeTaskReschedule.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterTaskReschedule(args: AfterTaskRescheduleEventArgs): void {
    this.AfterTaskReschedule.emit(
      new DataViewerTaskRescheduleEventArgs(
        this,
        args.Item.ID,
        args.PreviousStartDate,
        args.PreviousEndDate,
        args.NewStartDate,
        args.NewEndDate,
        args.DeltaDays,
      ),
    );
  }

  public OnBeforeTaskResize(args: BeforeTaskResizeEventArgs): void {
    if (!this.CanEditSchedule) {
      args.Cancel = true;
      args.CancelReason = 'Schedule fields are read-only or restricted by field-level security.';
      return;
    }
    const fwd = new DataViewerTaskResizeEventArgs(
      this,
      args.Item.ID,
      args.Edge,
      args.PreviousStartDate,
      args.PreviousEndDate,
      args.NewStartDate,
      args.NewEndDate,
      args.NewDuration,
    );
    this.BeforeTaskResize.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterTaskResize(args: AfterTaskResizeEventArgs): void {
    this.AfterTaskResize.emit(
      new DataViewerTaskResizeEventArgs(
        this,
        args.Item.ID,
        args.Edge,
        args.PreviousStartDate,
        args.PreviousEndDate,
        args.NewStartDate,
        args.NewEndDate,
        args.NewDuration,
      ),
    );
  }

  public OnBeforeLinkCreate(args: BeforeLinkCreateEventArgs): void {
    const depField = this.Config.dependencyField;
    if (depField && !this.CanMutateField(depField)) {
      args.Cancel = true;
      args.CancelReason = `Dependency field '${depField}' is read-only or restricted by FLS.`;
      return;
    }
    const fwd = new DataViewerLinkEventArgs(this, 'create', args.SourceID, args.TargetID, undefined, args.Type);
    this.BeforeLinkCreate.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterLinkCreate(args: AfterLinkCreateEventArgs): void {
    this.AfterLinkCreate.emit(
      new DataViewerLinkEventArgs(this, 'create', args.Link.SourceID, args.Link.TargetID, args.Link.ID, args.Link.Type),
    );
  }

  public OnBeforeLinkDelete(args: BeforeLinkDeleteEventArgs): void {
    const fwd = new DataViewerLinkEventArgs(this, 'delete', args.Link.SourceID, args.Link.TargetID, args.Link.ID, args.Link.Type);
    this.BeforeLinkDelete.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterLinkDelete(args: AfterLinkDeleteEventArgs): void {
    this.AfterLinkDelete.emit(
      new DataViewerLinkEventArgs(this, 'delete', args.Link.SourceID, args.Link.TargetID, args.Link.ID, args.Link.Type),
    );
  }
}
