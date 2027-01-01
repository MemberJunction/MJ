import { Directive, EventEmitter, Input, Output, Type } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { ProjectContentItem } from '@memberjunction/core-entities';
import { MJGlobal, StampClassName } from '@memberjunction/global';

/**
 * Optional plugin base class for downstream MJ Open Apps (e.g., `bizapps-tasks`, `bizapps-planning`,
 * CRM, Sales) to register custom card renderers for specific entities inside a Cross-App Project hub.
 *
 * Register via `@RegisterClass(BaseProjectItemCard, '<EntityName>')`.
 * Entities without a registered custom card automatically fall back to the default Inbox-styled item card.
 */
@Directive()
export abstract class BaseProjectItemCard {
  @Input() public Item!: ProjectContentItem;
  @Input() public CanEdit = false;
  @Input() public Provider?: IMetadataProvider | null;
  @Output() public OpenRequested = new EventEmitter<ProjectContentItem>();
  @Output() public UnlinkRequested = new EventEmitter<ProjectContentItem>();
  @Output() public PinToggled = new EventEmitter<ProjectContentItem>();
}

StampClassName(BaseProjectItemCard, 'BaseProjectItemCard');

/**
 * Resolves a registered custom {@link BaseProjectItemCard} Angular component class for `entityName`,
 * or returns `null` when no custom plugin card is registered for that entity.
 */
export function ResolveCustomProjectItemCard(entityName: string): Type<BaseProjectItemCard> | null {
  const trimmed = (entityName ?? '').trim();
  if (!trimmed) {
    return null;
  }
  const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseProjectItemCard, trimmed);
  if (!reg || typeof reg.SubClass !== 'function') {
    return null;
  }
  return reg.SubClass as Type<BaseProjectItemCard>;
}
