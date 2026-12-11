import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { KanbanGroupingEngine } from '@memberjunction/viewing-core';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { KanbanViewRendererComponent } from '../renderers/kanban-view-renderer.component';
import { KanbanViewPropSheetComponent } from '../renderers/kanban-view-prop-sheet.component';

/**
 * Kanban view type — buckets records into drag-and-drop columns grouped by status, picklist, or
 * category fields using `@memberjunction/viewing-core`'s {@link KanbanGroupingEngine}.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` -> `"KanbanViewType"`.
 */
@RegisterClass(BaseViewTypeDescriptor, 'KanbanViewType')
export class KanbanViewType extends BaseViewTypeDescriptor {
  readonly Name = 'KanbanViewType';
  readonly DisplayName = 'Kanban';
  readonly Icon = 'fa-solid fa-columns';
  readonly RendererComponent: BaseViewTypeDescriptor['RendererComponent'] = KanbanViewRendererComponent;
  override readonly PropSheetComponent: NonNullable<BaseViewTypeDescriptor['PropSheetComponent']> = KanbanViewPropSheetComponent;

  override IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean {
    if (!entity) {
      return false;
    }
    return KanbanGroupingEngine.ResolveGroupableFields(entity, provider?.CurrentUser).length > 0;
  }
}

/** Tree-shaking guard preserving {@link KanbanViewType} registration. */
export function LoadKanbanViewType(): void {
  // no-op
}
