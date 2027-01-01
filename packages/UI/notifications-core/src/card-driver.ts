import {
  BuildNavigationIntentFromConfig,
  ParseAgentRequestConfig,
  ParseShareConfig,
} from './deep-link.js';
import { ComputeNotificationBucket } from './feed-grouping.js';
import { ClassifyNotificationMessage, FormatRelativeNotificationTime } from './message-classifier.js';
import type {
  NotificationActionResult,
  NotificationCardAction,
  NotificationCardBadge,
  NotificationCardContext,
  NotificationCardModel,
  NotificationFeedRecord,
} from './types.js';

/**
 * Framework-agnostic L0 base class for Notification Card plugins.
 *
 * BizApps can register a subclass once under its `UserNotificationType.CardDriverClass` key
 * to supply rich structured headers, badges, metadata rows, declarative actions, and compact
 * forms that render identically in Angular Explorer, React, Desktop, and Mobile.
 */
export abstract class BaseNotificationCardDriver {
  /** Driver key matching `MJ: User Notification Types.CardDriverClass`. */
  public abstract readonly DriverKey: string;

  /** Returns true when this driver handles the given notification record. */
  public CanRender(notification: NotificationFeedRecord): boolean {
    return (
      typeof notification.CardDriverClass === 'string' &&
      notification.CardDriverClass.trim().toLowerCase() === this.DriverKey.trim().toLowerCase()
    );
  }

  /** Builds the render-ready {@link NotificationCardModel}. */
  public abstract BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel;

  /**
   * Optional pure action handler returning a declarative {@link NotificationActionResult}.
   * Host layers (L2/L3) perform network persistence for mutations when needed.
   */
  public ResolveAction(
    actionKey: string,
    notification: NotificationFeedRecord,
    _payload?: Record<string, unknown>,
  ): NotificationActionResult {
    if (actionKey === 'mark-done') {
      return { Success: true, MarkActionCompleted: true, MarkRead: true };
    }
    if (actionKey === 'mark-read') {
      return { Success: true, MarkRead: true };
    }
    if (actionKey === 'open-target') {
      const intent = BuildNavigationIntentFromConfig(
        notification.ResourceConfiguration,
        notification.ResourceTypeName,
        notification.ResourceRecordID,
      );
      return {
        Success: Boolean(intent),
        MarkRead: true,
        NavigateIntent: intent,
      };
    }
    return { Success: false, ErrorMessage: `Unsupported card action '${actionKey}'.` };
  }
}

/** Standard fallback notification card rendered for any notification type without a custom driver. */
export class StandardFallbackNotificationCardDriver extends BaseNotificationCardDriver {
  public readonly DriverKey = 'StandardNotificationCard';

  public override CanRender(_notification: NotificationFeedRecord): boolean {
    return true;
  }

  public BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel {
    const classified = ClassifyNotificationMessage(notification.Message);
    const bucket = ComputeNotificationBucket(notification.NeedsAction, notification.ActionCompletedAt);
    const intent = BuildNavigationIntentFromConfig(
      notification.ResourceConfiguration,
      notification.ResourceTypeName,
      notification.ResourceRecordID,
    );

    const badges: NotificationCardBadge[] = [];
    if (notification.NotificationTypeName) {
      badges.push({ Label: notification.NotificationTypeName, Tone: 'info' });
    }
    if (notification.EffectivePriority === 'High') {
      badges.push({ Label: 'High priority', Tone: 'danger', IconClass: 'fa-solid fa-arrow-up' });
    }
    if (bucket === 'needsYou') {
      badges.push({ Label: 'Needs you', Tone: 'warning', IconClass: 'fa-solid fa-circle-exclamation' });
    } else if (notification.ActionCompletedAt) {
      badges.push({ Label: 'Done', Tone: 'success', IconClass: 'fa-solid fa-check' });
    }

    const metadataRows: Array<{ Label: string; Value: string }> = [];
    if (notification.SourceApplicationName) {
      metadataRows.push({ Label: 'App', Value: notification.SourceApplicationName });
    }
    if (notification.SourceAgentName) {
      metadataRows.push({ Label: 'Agent', Value: notification.SourceAgentName });
    }

    const primaryAction: NotificationCardAction | null = intent
      ? {
          Key: 'open-target',
          Label: 'Open item',
          IconClass: 'fa-solid fa-arrow-up-right-from-square',
          Variant: 'primary',
          NavigateIntent: intent,
        }
      : null;

    const secondaryActions: NotificationCardAction[] = [];
    if (bucket === 'needsYou') {
      secondaryActions.push({
        Key: 'mark-done',
        Label: 'Mark done',
        IconClass: 'fa-solid fa-check',
        Variant: 'secondary',
      });
    }
    secondaryActions.push({
      Key: notification.Unread ? 'mark-read' : 'mark-unread',
      Label: notification.Unread ? 'Mark read' : 'Mark unread',
      IconClass: notification.Unread ? 'fa-regular fa-envelope-open' : 'fa-regular fa-envelope',
      Variant: 'ghost',
    });

    return {
      NotificationID: notification.ID,
      DriverKey: this.DriverKey,
      Title: notification.Title?.trim() || notification.NotificationTypeName || 'Notification',
      Subtitle: notification.SourceApplicationName || notification.NotificationTypeName || null,
      MessageKind: classified.Kind,
      Body: classified.Body,
      Preview: classified.Preview,
      IconClass: notification.NotificationTypeIcon?.trim() || 'fa-solid fa-bell',
      AccentColor: notification.NotificationTypeColor ?? null,
      Priority: notification.EffectivePriority,
      Bucket: bucket,
      IsUnread: notification.Unread,
      ActionCompletedAt: notification.ActionCompletedAt,
      RelativeTime: FormatRelativeNotificationTime(notification.CreatedAt, context?.NowMs),
      Badges: badges,
      MetadataRows: metadataRows,
      PrimaryAction: primaryAction,
      SecondaryActions: secondaryActions,
      ResolvedBanner: context?.ResolvedBanner ?? null,
      AgentRequestForm: null,
    };
  }
}

/** Built-in L0 Share Card driver (`CardDriverClass = 'ShareNotificationCard'`). */
export class ShareNotificationCardDriver extends BaseNotificationCardDriver {
  public readonly DriverKey = 'ShareNotificationCard';

  public BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel {
    const base = new StandardFallbackNotificationCardDriver().BuildCardModel(notification, context);
    const share = ParseShareConfig(notification.ResourceConfiguration, notification.ResourceRecordID);
    const intent = BuildNavigationIntentFromConfig(
      notification.ResourceConfiguration,
      share.ResourceTypeName ?? notification.ResourceTypeName,
      share.ResourceRecordID ?? notification.ResourceRecordID,
    );

    const badges: NotificationCardBadge[] = [
      { Label: share.DomainName, Tone: 'info', IconClass: 'fa-solid fa-share-nodes' },
    ];
    if (share.PermissionLevel) {
      badges.push({ Label: share.PermissionLevel, Tone: 'neutral' });
    }
    if (notification.EffectivePriority === 'High') {
      badges.push({ Label: 'High priority', Tone: 'danger' });
    }

    const metadataRows: Array<{ Label: string; Value: string }> = [...base.MetadataRows];
    if (share.GrantorName) {
      metadataRows.unshift({ Label: 'Shared by', Value: share.GrantorName });
    }
    if (share.ResourceName) {
      metadataRows.push({ Label: 'Shared item', Value: share.ResourceName });
    }
    if (share.PermissionLevel) {
      metadataRows.push({ Label: 'Access', Value: share.PermissionLevel });
    }

    const openLabel = share.ResourceName ? `Open ${share.DomainName}` : 'Open shared item';
    return {
      ...base,
      DriverKey: this.DriverKey,
      IconClass: notification.NotificationTypeIcon?.trim() || 'fa-solid fa-share-nodes',
      Badges: badges,
      MetadataRows: metadataRows,
      PrimaryAction: intent
        ? {
            Key: 'open-target',
            Label: openLabel,
            IconClass: 'fa-solid fa-arrow-up-right-from-square',
            Variant: 'primary',
            NavigateIntent: intent,
          }
        : base.PrimaryAction,
    };
  }
}

/** Built-in L0 Agent Request Card driver (`CardDriverClass = 'AgentRequestNotificationCard'`). */
export class AgentRequestNotificationCardDriver extends BaseNotificationCardDriver {
  public readonly DriverKey = 'AgentRequestNotificationCard';

  public BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel {
    const base = new StandardFallbackNotificationCardDriver().BuildCardModel(notification, context);
    const cfg = ParseAgentRequestConfig(notification.ResourceConfiguration, notification.ResourceRecordID);
    const form = context?.AgentRequestForm ?? null;
    const isResolved = Boolean(notification.ActionCompletedAt) || (form !== null && !form.IsOpen);

    const badges: NotificationCardBadge[] = [
      {
        Label: isResolved ? (form?.Status ?? 'Handled') : 'Needs your decision',
        Tone: isResolved ? 'success' : 'warning',
        IconClass: isResolved ? 'fa-solid fa-circle-check' : 'fa-solid fa-comment-dots',
      },
    ];
    if (cfg.AgentName || notification.SourceAgentName) {
      badges.push({
        Label: cfg.AgentName ?? notification.SourceAgentName ?? 'AI Agent',
        Tone: 'info',
        IconClass: 'fa-solid fa-robot',
      });
    }

    const conversationId = form?.FallbackConversationID ?? cfg.ConversationID;
    const secondaryActions: NotificationCardAction[] = [];
    if (conversationId) {
      secondaryActions.push({
        Key: 'open-conversation',
        Label: 'Open conversation',
        IconClass: 'fa-solid fa-comments',
        Variant: 'secondary',
        NavigateIntent: {
          Kind: 'conversation',
          ConversationID: conversationId,
        },
      });
    }
    secondaryActions.push({
      Key: notification.Unread ? 'mark-read' : 'mark-unread',
      Label: notification.Unread ? 'Mark read' : 'Mark unread',
      IconClass: notification.Unread ? 'fa-regular fa-envelope-open' : 'fa-regular fa-envelope',
      Variant: 'ghost',
    });

    return {
      ...base,
      DriverKey: this.DriverKey,
      IconClass: notification.NotificationTypeIcon?.trim() || 'fa-solid fa-comment-dots',
      Bucket: isResolved ? 'fyi' : 'needsYou',
      Badges: badges,
      PrimaryAction: null,
      SecondaryActions: secondaryActions,
      AgentRequestForm: form,
    };
  }
}

/**
 * Pure L0 registry mapping `CardDriverClass` keys to {@link BaseNotificationCardDriver} instances,
 * always falling back to {@link StandardFallbackNotificationCardDriver}.
 */
export class NotificationCardDriverRegistry {
  private readonly drivers = new Map<string, BaseNotificationCardDriver>();
  private readonly fallback = new StandardFallbackNotificationCardDriver();

  constructor() {
    this.Register(new ShareNotificationCardDriver());
    this.Register(new AgentRequestNotificationCardDriver());
  }

  public Register(driver: BaseNotificationCardDriver): void {
    this.drivers.set(driver.DriverKey.trim().toLowerCase(), driver);
  }

  public Resolve(notification: NotificationFeedRecord): BaseNotificationCardDriver {
    const key = notification.CardDriverClass?.trim().toLowerCase();
    if (key) {
      const exact = this.drivers.get(key);
      if (exact) {
        return exact;
      }
    }
    for (const driver of this.drivers.values()) {
      if (driver.CanRender(notification)) {
        return driver;
      }
    }
    return this.fallback;
  }

  public BuildCardModel(
    notification: NotificationFeedRecord,
    context?: NotificationCardContext,
  ): NotificationCardModel {
    return this.Resolve(notification).BuildCardModel(notification, context);
  }
}

/** Shared default registry preloaded with Share, Agent Request, and Standard Fallback drivers. */
export const DefaultNotificationCardRegistry = new NotificationCardDriverRegistry();
