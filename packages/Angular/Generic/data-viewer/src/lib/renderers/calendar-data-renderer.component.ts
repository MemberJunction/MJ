import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { CalendarViewConfigSpec } from '@memberjunction/display-core';
import { BuildSmartDisplayConfigForModality } from '@memberjunction/display-core';
import {
  MJCalendarComponent,
  type AfterCalendarEventMoveEventArgs,
  type AfterCalendarEventResizeEventArgs,
  type AfterCalendarEventSelectEventArgs,
  type AfterCalendarQuickCreateEventArgs,
  type BeforeCalendarEventMoveEventArgs,
  type BeforeCalendarEventResizeEventArgs,
  type BeforeCalendarEventSelectEventArgs,
  type BeforeCalendarQuickCreateEventArgs,
} from '@memberjunction/ng-calendar';
import {
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerRowEventArgs,
} from '../contracts/data-viewer.events';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Calendar renderer (`CalendarViewType`) powered by pure L1A `<mj-calendar>`. */
@Component({
  standalone: true,
  selector: 'mj-calendar-data-renderer',
  imports: [MJCalendarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-calendar
      [Records]="SafeRows"
      [Schema]="EffectiveSchema"
      [StartField]="ResolvedStartField"
      [EndField]="ResolvedEndField"
      [TitleField]="ResolvedTitleField || TitleField"
      [ColorByField]="Config.colorByField ?? ''"
      [RowKeyField]="RowKeyField"
      [Mode]="Config.mode ?? 'month'"
      [ShowMiniMonth]="Config.showMiniMonth ?? false"
      [AllowDragReschedule]="!ReadOnly && (Config.allowDragReschedule ?? true) && CanMoveEvents"
      [AllowResize]="!ReadOnly && CanResizeEvents"
      [EnableQuickCreate]="!ReadOnly && (Config.enableQuickCreate ?? false) && CanQuickCreate"
      [ReadOnly]="ReadOnly || (!CanMoveEvents && !CanResizeEvents && !CanQuickCreate)"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeEventSelect)="OnBeforeEventSelect($event)"
      (AfterEventSelect)="OnAfterEventSelect($event)"
      (BeforeEventMove)="OnBeforeEventMove($event)"
      (AfterEventMove)="OnAfterEventMove($event)"
      (BeforeEventResize)="OnBeforeEventResize($event)"
      (AfterEventResize)="OnAfterEventResize($event)"
      (BeforeQuickCreate)="OnBeforeQuickCreate($event)"
      (AfterQuickCreate)="OnAfterQuickCreate($event)">
    </mj-calendar>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 360px; }`],
})
export class CalendarDataRendererComponent extends BaseDataRendererComponent<CalendarViewConfigSpec> {
  public readonly ViewTypeName = 'Calendar' as const;

  public ResolvedStartField = '';
  public ResolvedEndField = '';
  public ResolvedTitleField = '';

  /** Move writes start date and (when configured) shifts end date. */
  public get CanMoveEvents(): boolean {
    return (
      this.CanMutateField(this.ResolvedStartField) &&
      (!this.ResolvedEndField || this.CanMutateField(this.ResolvedEndField))
    );
  }

  /** Resize modifies the end date field. */
  public get CanResizeEvents(): boolean {
    return Boolean(this.ResolvedEndField) && this.CanMutateField(this.ResolvedEndField);
  }

  /** Quick-create requires a writable start date field. */
  public get CanQuickCreate(): boolean {
    return this.CanMutateField(this.ResolvedStartField);
  }

  /** @deprecated Use {@link CanMoveEvents} or {@link CanResizeEvents} for operation-specific gating. */
  public get CanReschedule(): boolean {
    return this.CanMoveEvents;
  }

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const smart = BuildSmartDisplayConfigForModality('Calendar', this.EffectiveSchema, this.SafeRows, this.Config as Record<string, unknown>, this.DeniedFieldNames) as CalendarViewConfigSpec;
    this.ResolvedTitleField = smart.titleField ?? this.TitleField;
    this.ResolvedStartField =
      this.Config.startFieldName ??
      fields.find((f) => f.SemanticRole === 'start-date')?.Name ??
      fields.find((f) => f.DataType === 'date' || f.DataType === 'datetime')?.Name ??
      '';
    this.ResolvedEndField =
      this.Config.endFieldName ??
      fields.find((f) => f.SemanticRole === 'end-date')?.Name ??
      '';
  }

  public OnBeforeEventSelect(args: BeforeCalendarEventSelectEventArgs): void {
    const fwd = new DataViewerRowEventArgs(this, args.Item.Record, args.EventKey);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterEventSelect(args: AfterCalendarEventSelectEventArgs): void {
    this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, args.Item.Record, args.EventKey, -1, false, [args.EventKey]));
  }

  public OnBeforeEventMove(args: BeforeCalendarEventMoveEventArgs): void {
    if (!this.CanMoveEvents) {
      args.Cancel = true;
      args.CancelReason = this.buildMoveDeniedReason();
      return;
    }
    const fwd = new DataViewerEventMoveEventArgs(
      this,
      args.EventKey,
      args.TargetDay,
      args.DeltaDays,
      args.Patch,
    );
    this.BeforeEventMove.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterEventMove(args: AfterCalendarEventMoveEventArgs): void {
    this.AfterEventMove.emit(
      new DataViewerEventMoveEventArgs(this, args.EventKey, args.TargetDay, args.DeltaDays, args.Patch),
    );
  }

  public OnBeforeEventResize(args: BeforeCalendarEventResizeEventArgs): void {
    if (!this.CanResizeEvents) {
      args.Cancel = true;
      args.CancelReason = this.ResolvedEndField
        ? `End date field '${this.ResolvedEndField}' is read-only or restricted by field-level security.`
        : 'Calendar event resize requires a writable end date field.';
      return;
    }
    const fwd = new DataViewerEventResizeEventArgs(
      this,
      args.EventKey,
      'end',
      args.DeltaEndDays,
      args.Patch,
    );
    this.BeforeEventResize.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterEventResize(args: AfterCalendarEventResizeEventArgs): void {
    this.AfterEventResize.emit(
      new DataViewerEventResizeEventArgs(this, args.EventKey, 'end', args.DeltaEndDays, args.Patch),
    );
  }

  public OnBeforeQuickCreate(args: BeforeCalendarQuickCreateEventArgs): void {
    if (!this.CanQuickCreate) {
      args.Cancel = true;
      args.CancelReason = `Start date field '${this.ResolvedStartField}' is read-only or restricted by field-level security.`;
      return;
    }
    const fwd = new DataViewerQuickCreateEventArgs(
      this,
      'calendar',
      '',
      this.buildQuickCreateDefaults(args.DateIso),
      undefined,
      undefined,
      null,
      args.Day,
    );
    this.BeforeQuickCreate.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterQuickCreate(args: AfterCalendarQuickCreateEventArgs): void {
    this.AfterQuickCreate.emit(
      new DataViewerQuickCreateEventArgs(
        this,
        'calendar',
        '',
        this.buildQuickCreateDefaults(args.DateIso),
        undefined,
        undefined,
        null,
        args.Day,
      ),
    );
  }

  private buildMoveDeniedReason(): string {
    const blocked: string[] = [];
    if (!this.CanMutateField(this.ResolvedStartField)) {
      blocked.push(this.ResolvedStartField || 'start date');
    }
    if (this.ResolvedEndField && !this.CanMutateField(this.ResolvedEndField)) {
      blocked.push(this.ResolvedEndField);
    }
    return `Date field(s) (${blocked.join(', ')}) are read-only or restricted by field-level security.`;
  }

  private buildQuickCreateDefaults(dateIso: string): Record<string, unknown> {
    return this.ResolvedStartField ? { [this.ResolvedStartField]: dateIso } : {};
  }
}
