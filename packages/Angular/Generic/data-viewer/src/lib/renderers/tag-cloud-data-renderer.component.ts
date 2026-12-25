import { ChangeDetectionStrategy, Component } from '@angular/core';
import { BuildSmartDisplayConfigForModality,
  TagCloudEngine, type TagCloudViewConfigSpec } from '@memberjunction/display-core';
import {
  MJWordCloudComponent,
  type WordCloudItem,
  type WordSelectedEventArgs,
} from '@memberjunction/ng-word-cloud';
import { FilterVisibleSchemaFields } from '../helpers';
import { BaseDataRendererComponent } from './base-data-renderer.directive';

/** L2A TagCloud renderer (`TagCloudViewType`) powered by pure L1A `<mj-word-cloud>`. */
@Component({
  standalone: true,
  selector: 'mj-tag-cloud-data-renderer',
  imports: [MJWordCloudComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-word-cloud
      [Items]="Items"
      [ColorMode]="MappedColorMode"
      [MaxItems]="Config.maxTags ?? 60"
      [AriaLabel]="AriaLabel"
      [AriaLabelledBy]="AriaLabelledBy"
      [Summary]="Summary"
      [HideTableToggle]="HideTableToggle"
      (AfterWordSelect)="OnWordSelected($event)">
    </mj-word-cloud>
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; min-height: 260px; }`],
})
export class TagCloudDataRendererComponent extends BaseDataRendererComponent<TagCloudViewConfigSpec> {
  public readonly ViewTypeName = 'TagCloud' as const;

  public Items: WordCloudItem[] = [];
  public ActiveFieldName = '';

  public get MappedColorMode(): 'brand' | 'categorical' | 'weight-gradient' {
    if (this.Config.colorScheme === 'categorical') return 'categorical';
    if (this.Config.colorScheme === 'sequential') return 'weight-gradient';
    return 'brand';
  }

  protected override OnRendererInputsChanged(): void {
    const fields = FilterVisibleSchemaFields(this.EffectiveSchema);
    const smart = BuildSmartDisplayConfigForModality(
      'TagCloud',
      this.EffectiveSchema,
      this.SafeRows,
      this.Config as Record<string, unknown>,
      this.DeniedFieldNames,
    ) as TagCloudViewConfigSpec;
    const fieldName =
      smart.fieldName ??
      fields.find((f) => f.SemanticRole === 'tags')?.Name ??
      fields.find((f) => f.SemanticRole === 'category')?.Name ??
      fields.find((f) => f.DataType === 'string' && !f.IsKey)?.Name ??
      '';
    this.ActiveFieldName = fieldName;

    if (!fieldName) {
      this.Items = [];
      return;
    }

    const projection = TagCloudEngine.Build(
      this.SafeRows,
      {
        FieldName: fieldName,
        WeightField: this.Config.weightField,
        WeightOp: this.Config.weightOp,
        MaxTags: this.Config.maxTags,
        MinFrequency: this.Config.minFrequency,
        SplitDelimiters: this.Config.splitDelimiters,
        ColorScheme: this.Config.colorScheme,
      },
      this.DeniedFieldNames,
    );

    this.Items = projection.Items.map((entry) => ({
      Text: entry.Tag,
      Weight: entry.NormalizedWeight,
      Category: entry.Tag,
      Metadata: { Count: entry.RecordCount, RawWeight: entry.Weight },
    }));
  }

  public OnWordSelected(args: WordSelectedEventArgs<MJWordCloudComponent>): void {
    if (!this.ActiveFieldName) return;
    this.DrilldownRequested.emit({
      Label: args.Item.Text,
      Filters: [{ Field: this.ActiveFieldName, Value: args.Item.Text }],
    });
  }
}
