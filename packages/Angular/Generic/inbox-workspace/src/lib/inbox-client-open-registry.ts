import { MJGlobal, RegisterClass, RequiresSubclass } from '@memberjunction/global';
import {
  BaseInboxClientOpenDriver,
  DefaultInboxClientOpenDriverRegistry,
  GmailInboxClientOpenDriver,
  GoogleChatInboxClientOpenDriver,
  OutlookInboxClientOpenDriver,
  SlackInboxClientOpenDriver,
  TeamsInboxClientOpenDriver,
  type InboxClientOpenContext,
  type InboxClientOpenDriverRegistry,
  type InboxClientOpenTarget,
} from '@memberjunction/inbox-core';

/**
 * ClassFactory-anchored base class for Tier 1 "Open in Native Client" drivers in MemberJunction apps.
 *
 * Decorated with `@RequiresSubclass()` so `MJGlobal.Instance.ClassFactory` never instantiates the
 * abstract base directly. Register custom drivers with `@RegisterClass(MJBaseInboxClientOpenDriver, '<DriverKey>')`
 * and reference `<DriverKey>` in `MJ: Inbox Channel Types.Configuration.ClientOpenDriverClassKey`.
 */
@RequiresSubclass()
export abstract class MJBaseInboxClientOpenDriver extends BaseInboxClientOpenDriver {}

/**
 * ClassFactory-registered Tier 1 driver for Microsoft Teams (Chats & Channels).
 * Override in custom applications via `@RegisterClass(MJBaseInboxClientOpenDriver, 'TeamsInboxClientOpenDriver')`.
 */
@RegisterClass(MJBaseInboxClientOpenDriver, 'TeamsInboxClientOpenDriver')
export class MJTeamsInboxClientOpenDriver extends MJBaseInboxClientOpenDriver {
  private readonly inner = new TeamsInboxClientOpenDriver();
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    return this.inner.ResolveOpenTarget(context);
  }
}

/**
 * ClassFactory-registered Tier 1 driver for Slack (Channels, Threads, and DMs).
 * Override in custom applications via `@RegisterClass(MJBaseInboxClientOpenDriver, 'SlackInboxClientOpenDriver')`.
 */
@RegisterClass(MJBaseInboxClientOpenDriver, 'SlackInboxClientOpenDriver')
export class MJSlackInboxClientOpenDriver extends MJBaseInboxClientOpenDriver {
  private readonly inner = new SlackInboxClientOpenDriver();
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    return this.inner.ResolveOpenTarget(context);
  }
}

/**
 * ClassFactory-registered Tier 1 driver for Microsoft Outlook (Graph `webLink` + `ms-outlook://`).
 * Override in custom applications via `@RegisterClass(MJBaseInboxClientOpenDriver, 'OutlookInboxClientOpenDriver')`.
 */
@RegisterClass(MJBaseInboxClientOpenDriver, 'OutlookInboxClientOpenDriver')
export class MJOutlookInboxClientOpenDriver extends MJBaseInboxClientOpenDriver {
  private readonly inner = new OutlookInboxClientOpenDriver();
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    return this.inner.ResolveOpenTarget(context);
  }
}

/**
 * ClassFactory-registered Tier 1 driver for Gmail (`googlegmail://` + `https://mail.google.com`).
 * Override in custom applications via `@RegisterClass(MJBaseInboxClientOpenDriver, 'GmailInboxClientOpenDriver')`.
 */
@RegisterClass(MJBaseInboxClientOpenDriver, 'GmailInboxClientOpenDriver')
export class MJGmailInboxClientOpenDriver extends MJBaseInboxClientOpenDriver {
  private readonly inner = new GmailInboxClientOpenDriver();
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    return this.inner.ResolveOpenTarget(context);
  }
}

/**
 * ClassFactory-registered Tier 1 driver for Google Chat (`gchat://` + `https://chat.google.com`).
 * Override in custom applications via `@RegisterClass(MJBaseInboxClientOpenDriver, 'GoogleChatInboxClientOpenDriver')`.
 */
@RegisterClass(MJBaseInboxClientOpenDriver, 'GoogleChatInboxClientOpenDriver')
export class MJGoogleChatInboxClientOpenDriver extends MJBaseInboxClientOpenDriver {
  private readonly inner = new GoogleChatInboxClientOpenDriver();
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    return this.inner.ResolveOpenTarget(context);
  }
}

/**
 * Tree-shaking prevention loader ensuring all built-in `@RegisterClass(MJBaseInboxClientOpenDriver, ...)`
 * drivers are retained by bundlers and registered with `MJGlobal.Instance.ClassFactory`.
 */
export function LoadInboxClientOpenDrivers(): void {
  // Referencing the constructors guarantees bundlers preserve the @RegisterClass decorator side effects.
  void MJTeamsInboxClientOpenDriver;
  void MJSlackInboxClientOpenDriver;
  void MJOutlookInboxClientOpenDriver;
  void MJGmailInboxClientOpenDriver;
  void MJGoogleChatInboxClientOpenDriver;
}

/**
 * Wire `MJGlobal.Instance.ClassFactory` as the priority Tier 1 driver resolver on an
 * {@link InboxClientOpenDriverRegistry} (defaults to {@link DefaultInboxClientOpenDriverRegistry})
 * so runtime `@RegisterClass(MJBaseInboxClientOpenDriver, key)` plugins and overrides take effect
 * automatically while `@memberjunction/inbox-core` stays pure L0 with zero `@memberjunction/global` dependency.
 */
export function EnsureMJInboxClientOpenClassFactoryBridge(
  registry: InboxClientOpenDriverRegistry = DefaultInboxClientOpenDriverRegistry,
): void {
  LoadInboxClientOpenDrivers();
  registry.SetPriorityResolver((driverClassKey: string): BaseInboxClientOpenDriver | null => {
    const key = driverClassKey.trim();
    if (!key) {
      return null;
    }
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(MJBaseInboxClientOpenDriver, key);
    if (!reg?.SubClass || reg.SubClass === MJBaseInboxClientOpenDriver) {
      return null;
    }
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<MJBaseInboxClientOpenDriver>(
      MJBaseInboxClientOpenDriver,
      key,
    );
    return instance ?? null;
  });
}
