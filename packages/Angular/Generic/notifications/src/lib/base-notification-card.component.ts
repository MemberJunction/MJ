import { EventEmitter, Input, Output, Directive } from '@angular/core';
import { RequiresSubclass, StampClassName } from '@memberjunction/global';
import type {
  NotificationFeedRecord,
  NotificationNavigationIntent,
  NotificationResolvedBanner,
  PrimaryNotificationNavigationTarget,
} from '@memberjunction/notifications-core';

/**
 * Abstract Angular base class for `@RegisterClass(BaseNotificationCardComponent, '<CardDriverClass>')`
 * custom notification card overrides rendered inside Unified Inbox.
 *
 * Packages that want a custom Angular detail card for a specific `MJ: User Notification Types.CardDriverClass`
 * extend this class and decorate it with `@RegisterClass(BaseNotificationCardComponent, 'MyCustomCard')`.
 * When no Angular override is registered for a driver key, Unified Inbox falls back cleanly to the
 * L0/L1 `DefaultNotificationCardRegistry` (`MJNotificationCardController`).
 */
@RequiresSubclass()
@Directive()
export abstract class BaseNotificationCardComponent {
  @Input() Notification!: NotificationFeedRecord;
  @Input() ResolvedBanner: NotificationResolvedBanner | null = null;
  @Input() Busy = false;

  @Output() Navigate = new EventEmitter<NotificationNavigationIntent>();
  @Output() MarkReadChange = new EventEmitter<{ NotificationID: string; Unread: boolean }>();
  @Output() MarkDone = new EventEmitter<{ NotificationID: string }>();
  @Output() ActionCompleted = new EventEmitter<{ NotificationID: string }>();

  /**
   * Optional event emitted when a custom card resolves or updates its primary jump target
   * asynchronously (e.g., after loading domain data in `ngOnInit`). Emit `false` to explicitly
   * suppress the header jump button, or `null` to fall back to L0 `ResolvePrimaryNotificationNavigationIntent`.
   */
  @Output() PrimaryNavigationTargetChange =
    new EventEmitter<PrimaryNotificationNavigationTarget | false | null>();

  /**
   * Optional hook allowing a custom Angular card to provide a domain-specific primary jump
   * target for the unified right-pane header `Open` button when `ResourceConfiguration` uses
   * an app-private schema not directly parseable by L0 `ResolvePrimaryNotificationNavigationIntent`.
   * Return `false` to explicitly suppress the header button, or `null`/`undefined` to fall back
   * to the shared L0 resolver.
   */
  public GetPrimaryNavigationTarget?(): PrimaryNotificationNavigationTarget | false | null;
}
StampClassName(BaseNotificationCardComponent, 'BaseNotificationCardComponent');
