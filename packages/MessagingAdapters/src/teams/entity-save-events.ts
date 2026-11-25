/**
 * @module @memberjunction/messaging-adapters
 * @description Watches for saves of one entity in this process.
 */

import { BaseEntity, BaseEntityEvent } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';

/**
 * Calls `handler` after each save of a record of `entityName` in this process.
 *
 * @param entityName - Entity name, for example `MJ: User Notifications`. Case is ignored.
 * @param handler - Receives the save event. `event.baseEntity` is the saved record.
 * @returns Call `unsubscribe()` to stop watching.
 */
export function OnEntitySaved(entityName: string, handler: (event: BaseEntityEvent) => void): { unsubscribe(): void } {
    const wanted = entityName.trim().toLowerCase();
    return MJGlobal.Instance.GetEventListener(false).subscribe((mjEvent) => {
        if (mjEvent.event !== MJEventType.ComponentEvent || mjEvent.eventCode !== BaseEntity.BaseEventCode) {
            return;
        }
        const event = mjEvent.args as BaseEntityEvent | undefined;
        if (event?.type !== 'save' || !event.baseEntity) {
            return;
        }
        const savedName = event.baseEntity.EntityInfo?.Name ?? event.entityName;
        if (savedName?.trim().toLowerCase() === wanted) {
            handler(event);
        }
    });
}
