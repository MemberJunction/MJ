import { Type } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { GridDataRendererComponent } from '@memberjunction/ng-data-viewer';
import { GridViewPropSheetComponent } from '../renderers/grid-view-prop-sheet.component';

/**
 * Grid view type — the classic tabular AG-Grid renderer. Available for every entity.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "GridViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'GridViewType')
export class GridViewType extends BaseViewTypeDescriptor {
  readonly Name = 'GridViewType';
  readonly DisplayName = 'Grid';
  readonly Icon = 'fa-solid fa-table';
  readonly RendererComponent: Type<unknown> = GridDataRendererComponent;
  override readonly PropSheetComponent: Type<unknown> = GridViewPropSheetComponent;

  /**
   * The grid renders the view's canonical columns, so its `config.gridState` is backed by the
   * canonical `UserView.GridState` store (shared with `MJUserViewEntity.Columns`, the server-side
   * field list, the config panel, and export) — NOT an opaque per-view-type blob. See
   * {@link IViewTypeDescriptor.UsesCanonicalGridState}.
   */
  override readonly UsesCanonicalGridState = true;

  /**
   * The unified L2A `<mj-grid-data-renderer>` delegates export to its host (`ViewWorkspaceComponent`
   * with full result-set `FetchAllRowsForExport` + `<mj-export-dialog>`), so hosts should display
   * their Export button when Grid view is active. See {@link IViewTypeDescriptor.ProvidesOwnExport}.
   */
  override readonly ProvidesOwnExport = false;

  // IsAvailableFor inherits the base "always available" behavior.
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadGridViewType(): void {
  // no-op
}
