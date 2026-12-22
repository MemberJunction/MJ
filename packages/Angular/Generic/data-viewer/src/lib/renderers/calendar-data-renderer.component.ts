import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { CalendarViewConfigSpec } from '@memberjunction/display-core';
import {
  MJCalendarComponent,
  type AfterCalendarEventMoveEventArgs,
  type AfterCalendarEventResizeEventArgs,
  type AfterCalendarEventSelectEventArgs,
  type BeforeCalendarEventMoveEventArgs,
  type BeforeCalendarEventResizeEventArgs,
  type BeforeCalendarEventSelectEventArgs,
} from '@memberjunction/ng-calendar';
import {
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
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
      [TitleField]="Config.titleField ?? TitleField"
      [ColorByField]="Config.colorByField ?? ''"
      [RowKeyField]="RowKeyField"
      [Mode]="Config.mode ?? 'month'"
      [ShowMiniMonth]="Config.showMiniMonth ?? false"
      [AllowDragReschedule]="!ReadOnly && (Config.allowDragReschedule ?? true) && CanReschedule"
      [AllowResize]="!ReadOnly && CanReschedule"
      [EnableQuickCreate]="!ReadOnly && (Config.enableQuickCreate ?? false)"
      [ReadOnly]="ReadOnly || !CanReschedule"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      (BeforeEventSelect)="OnBeforeEventSelect($event)"
      (AfterEventSelect)="OnAfterEventSelect($event)"
      (BeforeEventMove)="OnBeforeEventMove($event)"
      (AfterEventMove)="OnAfterEventMove($event)"
      (BeforeEventResize)="OnBeforeEventResize($event)"
      (AfterEventResize)="OnAfterEventResize($event)">
    </mj-calendar>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 360px; }`],
})
export class CalendarDataRendererComponent extends BaseDataRendererComponent<CalendarViewConfigSpec> {
  public readonly ViewTypeName = 'Calendar' as const;

  public ResolvedStartField = '';
  public ResolvedEndField = '';

  public get CanReschedule(): boolean {
    return this.CanMutateField(this.ResolvedStartField);
  }

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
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
    if (!this.CanReschedule) {
      args.Cancel = true;
      args.CancelReason = 'Date field is read-only or restricted by field-level security.';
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
    if (!this.CanReschedule) {
      args.Cancel = true;
      args.CancelReason = 'Date field is read-only or restricted by field-level security.';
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
}
