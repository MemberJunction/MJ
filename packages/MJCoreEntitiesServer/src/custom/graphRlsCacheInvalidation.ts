import { IMetadataProvider, LocalCacheManager, LogError } from '@memberjunction/core';

/**
 * Entities whose row-level security filters read `MJ: Graph Permissions` and `MJ: User Roles`.
 * Any grant, level change, `'None'` deny mutation on `MJ: Graph Permissions`, or role membership
 * change on `MJ: User Roles` invalidates cached RunView slots for these entities immediately so
 * callers neither miss a newly granted row nor see a revoked/denied row within the server cache
 * freshness window (D4 / D70 / Findings 295, 332).
 */
export const GRAPH_PERMISSION_DEPENDENT_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
] as const;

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
