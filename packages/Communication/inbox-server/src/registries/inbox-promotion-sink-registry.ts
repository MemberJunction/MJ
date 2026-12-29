import { MJGlobal } from '@memberjunction/global';
import { BaseInboxPromotionSink } from './base-promotion-sink.js';

/**
 * Axis 3 Plugin Registry resolving `BaseInboxPromotionSink` subclasses via MJ's `ClassFactory`.
 */
export class InboxPromotionSinkRegistry {
  private readonly driverCache = new Map<string, BaseInboxPromotionSink>();

  public ResolveDriver(driverClass: string): BaseInboxPromotionSink {
    const cached = this.driverCache.get(driverClass);
    if (cached) {
      return cached;
    }
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxPromotionSink>(
      BaseInboxPromotionSink,
      driverClass,
    );
    if (!instance) {
      throw new Error(`Inbox promotion sink driver '${driverClass}' is not registered.`);
    }
    this.driverCache.set(driverClass, instance);
    return instance;
  }
}
