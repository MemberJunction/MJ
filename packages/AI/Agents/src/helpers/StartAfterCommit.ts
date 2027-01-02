import type { DatabaseProviderBase, IMetadataProvider } from '@memberjunction/core';

/**
 * Starts `effect` once the caller's open transaction on `provider` commits. A rollback drops it.
 * With no transaction open, or on a provider that does not track transactions, it starts straight away.
 *
 * Use it for work a save sets off that reaches outside the save: a notification, an agent run, a
 * call to another system. `effect` is started, not awaited, because the committer waits for its
 * post-commit tasks. It must handle its own errors.
 */
export function StartAfterCommit(provider: IMetadataProvider | null | undefined, effect: () => void, description: string): void {
    if (hasPostCommitQueue(provider)) {
        provider.RunAfterCommit(async () => effect(), description);
    } else {
        effect();
    }
}

/** True when `provider` can defer work until its transaction commits. Checked by shape, so a wrapped provider counts too. */
function hasPostCommitQueue(
    provider: IMetadataProvider | null | undefined,
): provider is IMetadataProvider & Pick<DatabaseProviderBase, 'RunAfterCommit'> {
    return !!provider && 'RunAfterCommit' in provider && typeof provider.RunAfterCommit === 'function';
}
