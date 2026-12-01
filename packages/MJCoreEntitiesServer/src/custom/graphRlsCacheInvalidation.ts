import {
    DatabaseProviderBase,
    IMetadataProvider,
    LocalCacheManager,
    LogError,
    PostCommitToken,
    TransactionGroupBase,
} from '@memberjunction/core';

/**
 * Entities whose row-level security filters read `MJ: Graph Permissions` and `MJ: User Roles`.
 * Any grant, level change, `'None'` deny mutation on `MJ: Graph Permissions`, or role membership
 * change on `MJ: User Roles` invalidates cached RunView slots for these entities immediately so
 * callers neither miss a newly granted row nor see a revoked/denied row within the server cache
 * freshness window (D4 / D70 / Findings 295, 332, 334).
 */
export const GRAPH_PERMISSION_DEPENDENT_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
    'MJ: Graph Permissions',
] as const;

interface PostCommitCapableProvider {
    CapturePostCommitToken(): PostCommitToken | undefined;
    RunAfterCommit(task: () => void | Promise<void>, description?: string, token?: PostCommitToken): void;
}

function isPostCommitCapable(candidate: object | null | undefined): candidate is PostCommitCapableProvider {
    if (!candidate) {
        return false;
    }
    if (candidate instanceof DatabaseProviderBase) {
        return true;
    }
    return (
        'CapturePostCommitToken' in candidate &&
        typeof candidate.CapturePostCommitToken === 'function' &&
        'RunAfterCommit' in candidate &&
        typeof candidate.RunAfterCommit === 'function'
    );
}

/**
 * True when `token` represents an active open transaction frame (as opposed to `undefined` or an
 * idle `{ Epoch: null, FrameIds: [] }` snapshot captured outside any transaction).
 */
export function IsActivePostCommitToken(token: PostCommitToken | undefined): boolean {
    if (!token) {
        return false;
    }
    if (token.Epoch !== null && token.Epoch !== undefined) {
        return true;
    }
    return Array.isArray(token.FrameIds) && token.FrameIds.length > 0;
}

/**
 * Captures the caller's ambient database transaction token synchronously BEFORE `super.Save()` /
 * `super.Delete()` yields (Finding 334). Must be called before the first `await`.
 */
export function CaptureGraphCacheInvalidationToken(
    provider: object | null | undefined,
): PostCommitToken | undefined {
    return isPostCommitCapable(provider) ? provider.CapturePostCommitToken() : undefined;
}

/**
 * Type guard narrowing a provider reference to {@link IMetadataProvider} without falling back to
 * the global metadata provider (Findings 295, 332).
 */
export function IsGraphLinkMetadataProvider(
    candidate: object | null | undefined,
): candidate is IMetadataProvider {
    return (
        candidate != null &&
        'Entities' in candidate &&
        'EntityByID' in candidate &&
        typeof candidate.EntityByID === 'function' &&
        'EntityByName' in candidate &&
        typeof candidate.EntityByName === 'function'
    );
}

/**
 * Invalidates `LocalCacheManager` RunView slots for all four graph RLS entities using the
 * caller's metadata provider directly — never falling back to `undefined` / the global metadata
 * provider (Findings 295, 332). Shared by `MJGraphPermissionEntityServer` and
 * `MJUserRoleEntityServer`.
 */
export async function InvalidateDependentGraphCaches(
    provider: object | null | undefined,
    callerLabel: string,
): Promise<void> {
    if (!IsGraphLinkMetadataProvider(provider)) {
        LogError(
            `${callerLabel}: skipping graph RLS cache invalidation because ProviderToUse is not an IMetadataProvider.`,
        );
        return;
    }
    for (const entityName of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
        try {
            await LocalCacheManager.Instance.InvalidateEntityCaches(entityName, provider);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`${callerLabel}: failed to invalidate cache for "${entityName}": ${msg}`);
        }
    }
}

/**
 * Schedules {@link InvalidateDependentGraphCaches} so writes inside a `TransactionGroup` or an
 * ambient database transaction invalidate caches strictly AFTER commit (and never on rollback,
 * Finding 334), while standalone writes outside any transaction still await invalidation inline.
 */
export async function ScheduleDependentGraphCacheInvalidation(
    provider: object | null | undefined,
    callerLabel: string,
    postCommitToken?: PostCommitToken,
    transactionGroup?: Pick<TransactionGroupBase, 'TransactionNotifications$'> | null,
): Promise<void> {
    const runOrDeferToAmbientTx = (): Promise<void> | void => {
        if (IsActivePostCommitToken(postCommitToken) && isPostCommitCapable(provider)) {
            provider.RunAfterCommit(
                () => InvalidateDependentGraphCaches(provider, callerLabel),
                `${callerLabel}: invalidate dependent graph RLS caches`,
                postCommitToken,
            );
            return;
        }
        return InvalidateDependentGraphCaches(provider, callerLabel);
    };

    if (transactionGroup?.TransactionNotifications$) {
        const sub = transactionGroup.TransactionNotifications$.subscribe((notification) => {
            sub.unsubscribe();
            if (notification.success) {
                const pending = runOrDeferToAmbientTx();
                if (pending) {
                    void pending;
                }
            }
        });
        return;
    }

    const pending = runOrDeferToAmbientTx();
    if (pending) {
        await pending;
    }
}
