/**
 * @fileoverview Trusted server scope for the one write erasure makes to a communication log:
 * nulling its personal-data columns.
 *
 * `MJ: Communication Logs` rows with `Direction = 'Receiving'` can otherwise be written only by
 * the inbound ingress pipeline (see `InboundCommsIngressGuard`). Erasing a person who has ever
 * replied has to scrub those rows too, so `CommsActivityWorker` saves each scrubbed log inside
 * this scope, and the server-side log entity allows a save in it that does nothing but null
 * {@link ERASABLE_LOG_COLUMNS}.
 *
 * @module @memberjunction/communication-engine
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { ServerOperationScopeManager } from '@memberjunction/core';
import type { MJCommunicationLogEntity } from '@memberjunction/core-entities';

/** Server operation key registered on `ServerOperationScopeManager` while erasure saves a scrubbed log. */
export const COMMS_ERASURE_OPERATION = 'Communication.Erasure.ScrubLog';

/**
 * The `MJ: Communication Logs` columns erasure may null. A save inside the erasure scope that
 * changes any other column, or sets one of these to a value, is not an erasure scrub.
 */
export const ERASABLE_LOG_COLUMNS = [
    'RecipientAddress',
    'SenderAddress',
    'CorrelationData',
    'DeferredPayload',
    'MessageContent',
] as const satisfies ReadonlyArray<keyof MJCommunicationLogEntity>;

/** Async-local scope naming the exact log instance erasure is saving. */
const TRUSTED_COMMS_ERASURE_STORAGE = new AsyncLocalStorage<MJCommunicationLogEntity>();

/**
 * Runs `fn` inside the erasure scope bound strictly to `log`. A client CRUD boundary masks the
 * scope, so a client mutation can never inherit it.
 */
export function RunWithTrustedCommsErasure<T>(log: MJCommunicationLogEntity, fn: () => Promise<T>): Promise<T> {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: COMMS_ERASURE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Communication Logs'],
        },
        () => TRUSTED_COMMS_ERASURE_STORAGE.run(log, fn),
    );
}

/**
 * True strictly when the current async execution is inside {@link RunWithTrustedCommsErasure}
 * for the exact `log` instance and is not inside a direct client CRUD boundary.
 */
export function IsTrustedCommsErasureActive(log: MJCommunicationLogEntity): boolean {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return false;
    }
    return TRUSTED_COMMS_ERASURE_STORAGE.getStore() === log;
}
