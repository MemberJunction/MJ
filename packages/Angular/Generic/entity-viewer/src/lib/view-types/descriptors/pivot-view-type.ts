import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { PivotViewRendererComponent } from '../renderers/pivot-view-renderer.component';
import { PivotViewPropSheetComponent } from '../renderers/pivot-view-prop-sheet.component';

/**
 * Pivot view type — computes 2D cross-tabulations over entity records using
 * `@memberjunction/viewing-core`'s {@link PivotAggregatorEngine}.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` -> `"PivotViewType"`.
 */
@RegisterClass(BaseViewTypeDescriptor, 'PivotViewType')
export class PivotViewType extends BaseViewTypeDescriptor {
  readonly Name = 'PivotViewType';
  readonly DisplayName = 'Pivot';
  readonly Icon = 'fa-solid fa-table-cells';
  readonly RendererComponent: BaseViewTypeDescriptor['RendererComponent'] = PivotViewRendererComponent;
  override readonly PropSheetComponent: NonNullable<BaseViewTypeDescriptor['PropSheetComponent']> = PivotViewPropSheetComponent;
  /** Pivots cross-tabulate across the full dataset; load all records on the very first RunView. */
  override readonly RequiresAllRecords = true;

  override IsAvailableFor(entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    return entity.Fields.some((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'));
  }
}

/** Tree-shaking guard preserving {@link PivotViewType} registration. */
export function LoadPivotViewType(): void {
  // no-op
}
