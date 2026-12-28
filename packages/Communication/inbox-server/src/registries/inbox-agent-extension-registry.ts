import { MJGlobal } from '@memberjunction/global';
import {
  BaseInboxAgentExtension,
  type InboxEventName,
  type InboxHookEvent,
  type InboxPrincipalContext,
  type InboxSlotContext,
  type InboxSlotContribution,
  type InboxUISlotName,
  type PrincipalScopedInboxTools,
} from './base-agent-extension.js';

/**
 * Minimal descriptor matching `MJ: Inbox Agent Extensions` rows.
 */
export interface InboxAgentExtensionDescriptor {
  DriverClass: string;
  IsEnabled: boolean;
  Priority: number;
}

/**
 * Axis 4 Plugin Registry resolving enabled `BaseInboxAgentExtension` subclasses
 * via MJ's standard `ClassFactory`. Strictly zero calls when 0 extensions are enabled.
 */
export class InboxAgentExtensionRegistry {
  private readonly driverCache = new Map<string, BaseInboxAgentExtension>();

  /**
   * Resolve a registered extension driver by `DriverClass`.
   */
  public ResolveDriver(driverClass: string): BaseInboxAgentExtension {
    const cached = this.driverCache.get(driverClass);
    if (cached) {
      return cached;
    }
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxAgentExtension>(
      BaseInboxAgentExtension,
      driverClass,
    );
    if (!instance) {
      throw new Error(`Inbox agent extension driver '${driverClass}' is not registered.`);
    }
    this.driverCache.set(driverClass, instance);
    return instance;
  }

  /**
   * Collect declarative slot contributions from enabled extensions only.
   * Returns `{}` immediately without invoking ClassFactory when zero extensions are enabled.
   */
  public async CollectSlotContributions(
    principal: InboxPrincipalContext,
    descriptors: ReadonlyArray<InboxAgentExtensionDescriptor>,
    context: InboxSlotContext,
    slotFilter?: InboxUISlotName,
  ): Promise<Partial<Record<InboxUISlotName, InboxSlotContribution[]>>> {
    const enabled = descriptors
      .filter((d) => d.IsEnabled)
      .sort((a, b) => a.Priority - b.Priority);
    if (enabled.length === 0) {
      return {};
    }

    const result: Partial<Record<InboxUISlotName, InboxSlotContribution[]>> = {};
    for (const descriptor of enabled) {
      const driver = this.ResolveDriver(descriptor.DriverClass);
      const slots = slotFilter ? driver.UISlots.filter((s) => s === slotFilter) : driver.UISlots;
      for (const slot of slots) {
        const contribution = await driver.GetSlotContribution(principal, slot, context);
        if (!contribution) {
          continue;
        }
        const bucket = result[slot] ?? [];
        bucket.push(contribution);
        result[slot] = bucket;
      }
    }
    return result;
  }

  /**
   * Dispatch a lifecycle event to enabled extensions subscribed to that event.
   */
  public async DispatchEvent(
    principal: InboxPrincipalContext,
    descriptors: ReadonlyArray<InboxAgentExtensionDescriptor>,
    event: InboxHookEvent,
    tools: PrincipalScopedInboxTools,
  ): Promise<number> {
    const enabled = descriptors
      .filter((d) => d.IsEnabled)
      .sort((a, b) => a.Priority - b.Priority);
    if (enabled.length === 0) {
      return 0;
    }

    let dispatched = 0;
    for (const descriptor of enabled) {
      const driver = this.ResolveDriver(descriptor.DriverClass);
      if (!driver.SubscribedEvents.includes(event.EventName as InboxEventName)) {
        continue;
      }
      await driver.OnInboxEvent(principal, event, tools);
      dispatched++;
    }
    return dispatched;
  }
}
