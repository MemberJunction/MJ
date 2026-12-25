import { Type } from '@angular/core';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { EntitySchemaAdapter, EvaluateMJDisplayAvailability } from '@memberjunction/viewing-core';
import { HierarchyDataRendererComponent } from '@memberjunction/ng-data-viewer';
import { BaseViewTypeDescriptor } from '../view-type.contracts';

/**
 * Hierarchy view type — renders self-referencing trees and org charts via L2A
 * `<mj-data-viewer>` (`HierarchyDataRendererComponent`).
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "HierarchyViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'HierarchyViewType')
export class HierarchyViewType extends BaseViewTypeDescriptor {
  readonly Name = 'HierarchyViewType';
  readonly DisplayName = 'Hierarchy';
  readonly Icon = 'fa-solid fa-sitemap';
  readonly RendererComponent: Type<unknown> = HierarchyDataRendererComponent;
  override readonly RequiresAllRecords = true;

  override IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    try {
      const schema = EntitySchemaAdapter.FromEntity(entity, { User: provider?.CurrentUser ?? undefined });
      return EvaluateMJDisplayAvailability(schema).Hierarchy.Available;
    } catch {
      return false;
    }
  }
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadHierarchyViewType(): void {
  // no-op
}
