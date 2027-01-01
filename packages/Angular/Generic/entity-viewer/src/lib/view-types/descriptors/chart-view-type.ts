import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { ResolveViewTypeRequiredFields } from '@memberjunction/viewing-core';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { ChartDataRendererComponent } from '@memberjunction/ng-data-viewer';
import { ChartViewPropSheetComponent } from '../renderers/chart-view-prop-sheet.component';

/**
 * Chart view type — aggregates records into bar, line, area, pie, donut, or scatter charts via
 * `@memberjunction/viewing-core`'s {@link ChartSeriesEngine} and `@memberjunction/ng-charts`.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` -> `"ChartViewType"`.
 */
@RegisterClass(BaseViewTypeDescriptor, 'ChartViewType')
export class ChartViewType extends BaseViewTypeDescriptor {
  readonly Name = 'ChartViewType';
  readonly DisplayName = 'Chart';
  readonly Icon = 'fa-solid fa-chart-column';
  readonly RendererComponent: BaseViewTypeDescriptor['RendererComponent'] = ChartDataRendererComponent;
  override readonly PropSheetComponent: NonNullable<BaseViewTypeDescriptor['PropSheetComponent']> = ChartViewPropSheetComponent;
  /** Charts aggregate across the full dataset; load all records on the very first RunView. */
  override readonly RequiresAllRecords = true;

  override IsAvailableFor(entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    return entity.Fields.some((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'));
  }

  override GetRequiredFields(entity: EntityInfo, config: Record<string, unknown>): string[] | null {
    return ResolveViewTypeRequiredFields(entity, this.Name, config);
  }
}

/** Tree-shaking guard preserving {@link ChartViewType} registration. */
export function LoadChartViewType(): void {
  // no-op
}
