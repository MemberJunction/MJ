import { EventEmitter, Input, Output, Directive } from '@angular/core';
import { RequiresSubclass, StampClassName } from '@memberjunction/global';
import type {
  NotificationFeedRecord,
  NotificationNavigationIntent,
  NotificationResolvedBanner,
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
}
StampClassName(BaseNotificationCardComponent, 'BaseNotificationCardComponent');
