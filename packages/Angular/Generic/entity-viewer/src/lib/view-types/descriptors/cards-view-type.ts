import { Type } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseViewTypeDescriptor } from '../view-type.contracts';
import { CardsViewRendererComponent } from '../renderers/cards-view-renderer.component';
import { CardsViewPropSheetComponent } from '../renderers/cards-view-prop-sheet.component';

/**
 * Cards view type — renders each record as a card in a responsive Magazine, Masonry, or Compact
 * gallery with configurable field roles, grouping, quick actions, and multi-select batch bar.
 *
 * Registration key (`DriverClass`) matches the `MJ: View Types` metadata seed:
 * `metadata/view-types/.view-types.json` → "CardsViewType".
 */
@RegisterClass(BaseViewTypeDescriptor, 'CardsViewType')
export class CardsViewType extends BaseViewTypeDescriptor {
  readonly Name = 'CardsViewType';
  readonly DisplayName = 'Cards';
  readonly Icon = 'fa-solid fa-grip';
  readonly RendererComponent: Type<unknown> = CardsViewRendererComponent;
  override readonly PropSheetComponent: Type<unknown> = CardsViewPropSheetComponent;

  // IsAvailableFor inherits the base "always available" behavior.
}

/** Tree-shaking guard — call from a barrel/module to keep the registration alive. */
export function LoadCardsViewType(): void {
  // no-op
}
