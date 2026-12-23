import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { DisplayRecord, TimelineViewConfigSpec } from '@memberjunction/display-core';
import {
  TimelineModule,
  TimelineGroup,
  type AfterEventClickArgs,
  type BeforeEventClickArgs,
} from '@memberjunction/ng-timeline';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/**
 * L2A Timeline renderer (`TimelineViewType`) powered by pure L1A `<mj-timeline>`.
 * Note: Saved `Timeline` views with `layoutMode: 'gantt'` are automatically delegated
 * by `<mj-data-viewer>` and the legacy bridge to {@link GanttDataRendererComponent}.
 */
@Component({
  standalone: true,
  selector: 'mj-timeline-data-renderer',
  imports: [TimelineModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-timeline
      [Groups]="Groups"
      [Orientation]="Config.orientation ?? 'vertical'"
      [SortOrder]="Config.sortOrder ?? 'desc'"
      [SegmentGrouping]="Config.segmentGrouping ?? 'month'"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeEventClick)="OnBeforeEventClick($event)"
      (AfterEventClick)="OnAfterEventClick($event)">
    </mj-timeline>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 260px; }`],
})
export class TimelineDataRendererComponent extends BaseDataRendererComponent<TimelineViewConfigSpec> {
  public readonly ViewTypeName = 'Timeline' as const;

  public Groups: TimelineGroup<DisplayRecord>[] = [];

  protected override OnRendererInputsChanged(): void {
    const schema = this.EffectiveSchema;
    const fields = FilterVisibleSchemaFields(schema);
    const dateField =
      this.Config.dateFieldName ??
      fields.find((f) => f.SemanticRole === 'start-date')?.Name ??
      fields.find((f) => f.DataType === 'date' || f.DataType === 'datetime')?.Name ??
      '';

    if (!dateField) {
      this.Groups = [];
      return;
    }

    const group = new TimelineGroup<DisplayRecord>();
    group.DataSourceType = 'array';
    group.EntityObjects = this.SafeRows;
    group.DateFieldName = dateField;
    group.TitleFieldName = this.TitleField;
    group.IdFieldName = this.RowKeyField;
    group.GroupLabel = schema?.DisplayName ?? schema?.Name ?? 'Events';
    group.DateOnlyFieldNames = fields
      .filter((f) => f.IsDateOnly || f.DataType === 'date')
      .map((f) => f.Name);
    this.Groups = [group];
  }

  public OnBeforeEventClick(args: BeforeEventClickArgs<DisplayRecord>): void {
    const rec = args.Event.entity ?? {};
    const key = args.Event.id || this.GetRowKey(rec);
    const fwd = new DataViewerRowEventArgs(this, rec, key, args.Index);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterEventClick(args: AfterEventClickArgs<DisplayRecord>): void {
    const rec = args.Event.entity ?? {};
    const key = args.Event.id || this.GetRowKey(rec);
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, key, args.Index, false, [key]));
  }
}
