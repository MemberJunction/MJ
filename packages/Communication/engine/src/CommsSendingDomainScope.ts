/**
 * @fileoverview Trusted server scope for the two status changes a sending domain cannot get from
 * an ordinary save: becoming `Verified`, and leaving `Revoked`.
 *
 * The send pipeline accepts a sender's domain when its `MJ: Communication Sending Domains` row is
 * `Verified`, so that status has to mean a verification actually ran. The server-side entity
 * refuses a save that sets it, and a save that changes a `Revoked` row, unless the save runs
 * inside this scope: `Communications.VerifySendingDomain` enters it as `'Verify'`, and
 * `Communications.ReinstateSendingDomain` as `'Reinstate'`.
 *
 * @module @memberjunction/communication-engine
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { ServerOperationScopeManager } from '@memberjunction/core';
import type { MJCommunicationSendingDomainEntity } from '@memberjunction/core-entities';

/** Server operation key registered on `ServerOperationScopeManager` while a trusted transition is saved. */
export const COMMS_SENDING_DOMAIN_TRANSITION_OPERATION = 'Communication.SendingDomain.Transition';

/** `'Verify'` may set `Verified`; `'Reinstate'` may move a `Revoked` row to `Pending`. */
export type TrustedSendingDomainTransition = 'Verify' | 'Reinstate';

interface TrustedSendingDomainTransitionStore {
    Domain: MJCommunicationSendingDomainEntity;
    Transition: TrustedSendingDomainTransition;
}

/** Async-local scope naming the exact domain instance being saved and the transition allowed on it. */
const TRUSTED_SENDING_DOMAIN_STORAGE = new AsyncLocalStorage<TrustedSendingDomainTransitionStore>();

/**
 * Runs `fn` inside the scope for `transition`, bound strictly to `domain`. A client CRUD boundary
 * masks the scope, so a client mutation can never inherit it.
 */
export function RunWithTrustedSendingDomainTransition<T>(
    domain: MJCommunicationSendingDomainEntity,
    transition: TrustedSendingDomainTransition,
    fn: () => Promise<T>,
): Promise<T> {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: COMMS_SENDING_DOMAIN_TRANSITION_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Communication Sending Domains'],
        },
        () => TRUSTED_SENDING_DOMAIN_STORAGE.run({ Domain: domain, Transition: transition }, fn),
    );
}

/**
 * The transition the current async execution may make on the exact `domain` instance, or
 * `undefined` outside {@link RunWithTrustedSendingDomainTransition} and inside a direct client
 * CRUD boundary.
 */
export function GetTrustedSendingDomainTransition(
    domain: MJCommunicationSendingDomainEntity,
): TrustedSendingDomainTransition | undefined {
    if (ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
        return undefined;
    }
    const store = TRUSTED_SENDING_DOMAIN_STORAGE.getStore();
    return store?.Domain === domain ? store.Transition : undefined;
}
