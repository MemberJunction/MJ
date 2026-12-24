import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { DisplayRecord, TimelineViewConfigSpec } from '@memberjunction/display-core';
import type { TimelineControllerConfig } from '@memberjunction/display-core/dom';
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
      [Layout]="ResolvedLayout"
      [Config]="TimelineControllerOverride"
      [SortOrder]="Config.sortOrder ?? 'desc'"
      [SegmentGrouping]="Config.segmentGrouping ?? 'month'"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (ConfigChange)="OnTimelineConfigChange($event)" 
      (BeforeEventClick)="OnBeforeEventClick($event)"
      (AfterEventClick)="OnAfterEventClick($event)">
    </mj-timeline>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 260px; }`],
})
export class TimelineDataRendererComponent extends BaseDataRendererComponent<TimelineControllerConfig> {
  public readonly ViewTypeName = 'Timeline' as const;

  public readonly TimelineControllerOverride: Partial<TimelineControllerConfig> = { showToolbar: true };

  public get ResolvedLayout(): 'single' | 'alternating' {
    return this.Config?.layout ?? 'alternating';
  }

  public OnTimelineConfigChange(patch: Partial<TimelineControllerConfig>): void {
    this.ConfigChange.emit({
      ...this.Config,
      ...(patch.orientation ? { orientation: patch.orientation } : {}),
      ...(patch.layout ? { layout: patch.layout } : {}),
      ...(patch.sortOrder ? { sortOrder: patch.sortOrder } : {}),
      ...(patch.segmentGrouping ? { segmentGrouping: patch.segmentGrouping } : {}),
    });
  }

  public Groups: TimelineGroup<DisplayRecord>[] = [];

  protected override OnRendererInputsChanged(): void {
    const schema = this.EffectiveSchema;
    const fields = FilterVisibleSchemaFields(schema);
    const allowIfReadable = (fieldName: string | undefined): string | undefined => {
      const trimmed = fieldName?.trim();
      if (!trimmed) return undefined;
      return this.DeniedFieldNames.has(trimmed.toLowerCase()) ? undefined : trimmed;
    };

    const dateField =
      allowIfReadable(this.Config.dateFieldName) ??
      allowIfReadable(this.Config.dateField) ??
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
    group.TitleFieldName = allowIfReadable(this.Config.titleField) ?? this.TitleField;
    const subtitleField = allowIfReadable(this.Config.subtitleField);
    if (subtitleField) {
      group.SubtitleFieldName = subtitleField;
    }
    const descriptionField = allowIfReadable(this.Config.descriptionField ?? this.Config.bodyField);
    if (descriptionField) {
      group.DescriptionFieldName = descriptionField;
    }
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
