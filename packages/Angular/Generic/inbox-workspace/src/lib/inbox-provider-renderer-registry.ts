import type { ApplicationRef, EnvironmentInjector } from '@angular/core';
import { MJGlobal, RequiresSubclass } from '@memberjunction/global';
import {
  DefaultInboxProviderRendererRegistry,
  InboxProviderRendererRegistry,
  type InboxProviderDetailRenderContext,
  type InboxProviderDetailRenderResult,
  type InboxProviderDetailRenderer,
  type InboxProviderRowRenderContext,
  type InboxProviderRowRenderer,
} from '@memberjunction/inbox-core/dom';

/**
 * Abstract base class for optional per-provider middle-column thread row renderers.
 *
 * Register custom overrides via MemberJunction's standard `@RegisterClass` decorator keyed by
 * `ChannelDriverClass` (e.g. `'Slack'`, `'TeamsDelegatedChannels'`, `'GoogleChatSpaces'`,
 * or any custom BizApps channel driver):
 *
 * ```ts
 * @RegisterClass(BaseInboxProviderRowRenderer, 'Slack')
 * export class SlackBlockKitRowRenderer extends BaseInboxProviderRowRenderer {
 *   public RenderRow(ctx: InboxProviderRowRenderContext): HTMLElement | null {
 *     // Return custom row element, or null to fall back to default ConversationModel row
 *     return null;
 *   }
 * }
 * ```
 */
@RequiresSubclass()
export abstract class BaseInboxProviderRowRenderer implements InboxProviderRowRenderer {
  public abstract RenderRow(context: InboxProviderRowRenderContext): HTMLElement | null;
}

/**
 * Abstract base class for optional per-provider right-pane detail preview renderers.
 *
 * Register custom overrides via MemberJunction's standard `@RegisterClass` decorator keyed by
 * `ChannelDriverClass` (e.g. `'Slack'`, `'TeamsDelegatedChannels'`, `'MJNotifications'`,
 * or any custom BizApps channel driver) to render Slack Block Kit, Teams Adaptive Cards,
 * Google Chat Cards, or custom Angular components inside the Unified Inbox reading pane
 * without modifying `@memberjunction/inbox-core`.
 *
 * Return `false` or `{ Handled: false }` to fall back cleanly to the default `ConversationModel`
 * detail renderer.
 */
@RequiresSubclass()
export abstract class BaseInboxProviderDetailRenderer implements InboxProviderDetailRenderer {
  protected envInjector: EnvironmentInjector | null = null;
  protected appRef: ApplicationRef | null = null;

  /** Injected by the L3A host so Angular-backed overrides can mount standalone components cleanly. */
  public SetHostContext(
    envInjector: EnvironmentInjector | null,
    appRef: ApplicationRef | null,
  ): void {
    this.envInjector = envInjector;
    this.appRef = appRef;
  }

  public abstract RenderDetail(
    context: InboxProviderDetailRenderContext,
  ): boolean | InboxProviderDetailRenderResult;

  public Destroy(_container: HTMLElement): void {
    // Subclasses mounting stateful DOM or Angular ComponentRefs override this to clean up.
  }
}

/** Handle returned by {@link CreateMJInboxProviderRendererRegistry}. */
export interface MJInboxProviderRendererRegistryHandle {
  Registry: InboxProviderRendererRegistry;
  Destroy: () => void;
}

/**
 * Create an {@link InboxProviderRendererRegistry} that chains:
 * 1. Direct L1 registrations on the returned registry
 * 2. Shared {@link DefaultInboxProviderRendererRegistry} registrations
 * 3. `@RegisterClass(BaseInboxProviderRowRenderer, driverClass)` &
 *    `@RegisterClass(BaseInboxProviderDetailRenderer, driverClass)` via `MJGlobal.Instance.ClassFactory`
 */
export function CreateMJInboxProviderRendererRegistry(
  envInjector: EnvironmentInjector | null,
  appRef: ApplicationRef | null,
  parent: InboxProviderRendererRegistry = DefaultInboxProviderRendererRegistry,
): MJInboxProviderRendererRegistryHandle {
  type RowRendererCtor = new (...args: never[]) => BaseInboxProviderRowRenderer;
  type DetailRendererCtor = new (...args: never[]) => BaseInboxProviderDetailRenderer;
  const rowCache = new Map<string, { Ctor: RowRendererCtor; Instance: BaseInboxProviderRowRenderer }>();
  const detailCache = new Map<
    string,
    { Ctor: DetailRendererCtor; Instance: BaseInboxProviderDetailRenderer }
  >();

  const registry = new InboxProviderRendererRegistry({
    Parent: parent,
    FallbackResolvers: {
      ResolveRowRenderer: (driverClass) => {
        const key = driverClass.trim();
        if (!key) return null;
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseInboxProviderRowRenderer, key);
        if (!reg?.SubClass || reg.SubClass === BaseInboxProviderRowRenderer) {
          return null;
        }
        const cacheKey = key.toLowerCase();
        const cached = rowCache.get(cacheKey);
        if (cached && cached.Ctor === reg.SubClass) {
          return cached.Instance;
        }
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxProviderRowRenderer>(
          BaseInboxProviderRowRenderer,
          key,
        );
        if (!instance) return null;
        rowCache.set(cacheKey, { Ctor: reg.SubClass, Instance: instance });
        return instance;
      },
      ResolveDetailRenderer: (driverClass) => {
        const key = driverClass.trim();
        if (!key) return null;
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseInboxProviderDetailRenderer, key);
        if (!reg?.SubClass || reg.SubClass === BaseInboxProviderDetailRenderer) {
          return null;
        }
        const cacheKey = key.toLowerCase();
        const cached = detailCache.get(cacheKey);
        if (cached && cached.Ctor === reg.SubClass) {
          cached.Instance.SetHostContext(envInjector, appRef);
          return cached.Instance;
        }
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxProviderDetailRenderer>(
          BaseInboxProviderDetailRenderer,
          key,
        );
        if (!instance) return null;
        instance.SetHostContext(envInjector, appRef);
        detailCache.set(cacheKey, { Ctor: reg.SubClass, Instance: instance });
        return instance;
      },
    },
  });

  return {
    Registry: registry,
    Destroy: () => {
      rowCache.clear();
      detailCache.clear();
      registry.Clear();
    },
  };
}
