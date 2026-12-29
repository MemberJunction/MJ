import { Type } from '@angular/core';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { EntitySchemaAdapter, EvaluateMJDisplayAvailability } from '@memberjunction/viewing-core';
import { GraphDataRendererComponent } from '@memberjunction/ng-data-viewer';
import { BaseViewTypeDescriptor } from '../view-type.contracts';

/**
 * Graph view type — renders node-link networks via L2A `<mj-data-viewer>`
 * (`GraphDataRendererComponent`).
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "GraphViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'GraphViewType')
export class GraphViewType extends BaseViewTypeDescriptor {
  readonly Name = 'GraphViewType';
  readonly DisplayName = 'Graph';
  readonly Icon = 'fa-solid fa-circle-nodes';
  readonly RendererComponent: Type<unknown> = GraphDataRendererComponent;
  override readonly RequiresAllRecords = true;

  override IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    try {
      const schema = EntitySchemaAdapter.FromEntity(entity, { User: provider?.CurrentUser ?? undefined });
      return EvaluateMJDisplayAvailability(schema).Graph.Available;
    } catch {
      return false;
    }
  }
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadGraphViewType(): void {
  // no-op
}
