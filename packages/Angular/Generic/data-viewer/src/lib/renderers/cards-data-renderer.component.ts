import { ChangeDetectionStrategy, Component, ViewChild } from '@angular/core';
import type { CardsViewConfigSpec, DisplayRecord } from '@memberjunction/display-core';
import {
  MJCardGalleryComponent,
  type AfterCardOpenEventArgs,
  type AfterCardSelectEventArgs,
  type BeforeCardOpenEventArgs,
  type BeforeCardSelectEventArgs,
} from '@memberjunction/ng-card-gallery';
import { DataViewerRowEventArgs } from '../contracts/data-viewer.events';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A Cards renderer (`CardsViewType`) powered by pure L1A `<mj-card-gallery>`. */
@Component({
  standalone: true,
  selector: 'mj-cards-data-renderer',
  imports: [MJCardGalleryComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-card-gallery
      [Records]="SafeRows"
      [Schema]="EffectiveSchema"
      [RowKeyField]="RowKeyField"
      [GetRowKey]="RowKeyFn"
      [Config]="Config"
      [Layout]="Config.layout ?? 'magazine'"
      [GroupByField]="Config.groupByField ?? null"
      [SearchText]="UniversalSettings?.searchText ?? ''"
      [SelectionMode]="Config.enableMultiSelect ? 'multiple' : 'single'"
      [SelectedKeys]="SelectedKeys"
      [Loading]="Loading"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (BeforeCardSelect)="OnBeforeCardSelect($event)"
      (AfterCardSelect)="OnAfterCardSelect($event)"
      (BeforeCardOpen)="OnBeforeCardOpen($event)"
      (AfterCardOpen)="OnAfterCardOpen($event)"
      (SelectionChanged)="SelectionChange.emit($event)">
    </mj-card-gallery>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; }`],
})
export class CardsDataRendererComponent extends BaseDataRendererComponent<CardsViewConfigSpec> {
  public readonly ViewTypeName = 'Cards' as const;

  @ViewChild(MJCardGalleryComponent) public GalleryWidget?: MJCardGalleryComponent;

  public readonly RowKeyFn = (record: DisplayRecord, index: number): string =>
    this.GetRowKey(record, index);

  public OnBeforeCardSelect(args: BeforeCardSelectEventArgs): void {
    const fwd = new DataViewerRowEventArgs(this, args.Record, args.CardKey, -1, args.IsAdditive);
    this.BeforeRowSelect.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterCardSelect(args: AfterCardSelectEventArgs): void {
    this.AfterRowSelect.emit(
      new DataViewerRowEventArgs(this, args.Record, args.CardKey, -1, false, args.SelectedKeys),
    );
  }

  public OnBeforeCardOpen(args: BeforeCardOpenEventArgs): void {
    const fwd = new DataViewerRowEventArgs(this, args.Record, args.CardKey);
    this.BeforeRowOpen.emit(fwd);
    if (fwd.Cancel) {
      args.Cancel = true;
      args.CancelReason = fwd.CancelReason;
    }
  }

  public OnAfterCardOpen(args: AfterCardOpenEventArgs): void {
    this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, args.Record, args.CardKey));
  }

  public override Refresh(): void {
    super.Refresh();
    this.GalleryWidget?.Refresh();
  }
}
