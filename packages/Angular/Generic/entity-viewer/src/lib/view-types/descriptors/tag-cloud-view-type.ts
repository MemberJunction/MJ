import { Type } from '@angular/core';
import { EntityFieldTSType, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { TagCloudViewRendererComponent } from '../renderers/tag-cloud-view-renderer.component';
import { TagCloudViewPropSheetComponent } from '../renderers/tag-cloud-view-prop-sheet.component';

/**
 * Tag Cloud view type — aggregates records by tags (`MJ: Tagged Items`) or any text/categorical
 * entity field into an interactive weighted word cloud with color-matched drill-down tabs.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "TagCloudViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'TagCloudViewType')
export class TagCloudViewType extends BaseViewTypeDescriptor {
  readonly Name = 'TagCloudViewType';
  readonly DisplayName = 'Tag Cloud';
  readonly Icon = 'fa-solid fa-tags';
  readonly RendererComponent: Type<unknown> = TagCloudViewRendererComponent;
  override readonly PropSheetComponent: Type<unknown> = TagCloudViewPropSheetComponent;
  override readonly RequiresAllRecords: boolean = true;

  override IsAvailableFor(entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    if (!entity?.Fields?.length) return false;
    return entity.Fields.some(
      (f) =>
        f.TSType === EntityFieldTSType.String &&
        !f.IsPrimaryKey &&
        !f.Name.toLowerCase().startsWith('__mj_')
    );
  }
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadTagCloudViewType(): void {
  // no-op
}
