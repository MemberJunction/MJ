import { ServerOperationScopeManager } from '@memberjunction/core';

/**
 * Operation key for the explicit server authority frame opened by
 * {@link MetadataOverrideApplierService}.
 *
 * Intentionally distinct from any seeded-content operation so D55 pre-edit fingerprint recording
 * remains active for `Approved` records customized by an override, while UI/entity form hooks can
 * detect applier writes via {@link IsMetadataOverrideApplyInProgress} to prevent direct-edit loops.
 */
export const METADATA_OVERRIDE_APPLY_OPERATION_KEY = 'MetadataOverride.Apply';

/**
 * Executes `fn` inside the dedicated `MetadataOverride.Apply` server operation frame.
 */
export function RunAsMetadataOverrideApply<T>(fn: () => T): T {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: METADATA_OVERRIDE_APPLY_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] },
        fn,
    );
}

/**
 * True when currently executing inside {@link RunAsMetadataOverrideApply} and not masked by a
 * nested client CRUD boundary.
 */
export function IsMetadataOverrideApplyInProgress(): boolean {
    return ServerOperationScopeManager.Instance.GetEffectiveAuthorityFrames().some(
        (frame) => frame.operationKey === METADATA_OVERRIDE_APPLY_OPERATION_KEY,
    );
}
