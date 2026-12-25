import { Type } from '@angular/core';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { EntitySchemaAdapter, EvaluateMJDisplayAvailability } from '@memberjunction/viewing-core';
import { GanttDataRendererComponent } from '@memberjunction/ng-data-viewer';
import { BaseViewTypeDescriptor } from '../view-type.contracts';

/**
 * Gantt view type — renders scheduled records with WBS hierarchy, duration bars, milestones,
 * and dependencies via L2A `<mj-data-viewer>` (`GanttDataRendererComponent`).
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "GanttViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'GanttViewType')
export class GanttViewType extends BaseViewTypeDescriptor {
  readonly Name = 'GanttViewType';
  readonly DisplayName = 'Gantt';
  readonly Icon = 'fa-solid fa-chart-gantt';
  readonly RendererComponent: Type<unknown> = GanttDataRendererComponent;
  override readonly RequiresAllRecords = true;

  override IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    try {
      const schema = EntitySchemaAdapter.FromEntity(entity, { User: provider?.CurrentUser ?? undefined });
      return EvaluateMJDisplayAvailability(schema).Gantt.Available;
    } catch {
      return false;
    }
  }
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadGanttViewType(): void {
  // no-op
}
