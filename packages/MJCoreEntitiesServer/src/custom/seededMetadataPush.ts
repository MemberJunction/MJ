/**
 * @fileoverview The explicit server operation that marks a metadata push (`mj sync push`).
 *
 * Content a metadata push writes is seeded content under D55, not an edit: an `Approved` row with no
 * stored fingerprint that a push changes is not recorded before the write (the run gate records the
 * pushed definition the first time the row is evaluated). Writes made for a user — a client's own
 * request, or an agent's action — are still recorded before the write.
 *
 * The push is identified by this operation frame, never by the acting user. The check reads only the
 * effective authority frames, so a client CRUD boundary entered inside the push masks it.
 */
import { ServerOperationScopeManager } from '@memberjunction/core';

/** Operation key of the frame {@link RunAsMetadataPush} enters. No entity policy allows it, so it grants no write authority. */
export const METADATA_PUSH_OPERATION_KEY = 'MetadataSync.Push';

/** Runs `fn` as a metadata push: saves it makes (and work it awaits) read {@link IsMetadataPushInProgress} as true. */
export function RunAsMetadataPush<T>(fn: () => T): T {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: METADATA_PUSH_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] },
        fn,
    );
}

/** True when the code running now is inside {@link RunAsMetadataPush} and not inside a client CRUD boundary entered since. */
export function IsMetadataPushInProgress(): boolean {
    return ServerOperationScopeManager.Instance.GetEffectiveAuthorityFrames().some((frame) => frame.operationKey === METADATA_PUSH_OPERATION_KEY);
}
