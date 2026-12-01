import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    LocalCacheManager,
    LogError,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJGraphPermissionEntity } from '@memberjunction/core-entities';
import { IsGraphLinkMetadataProvider } from './MJGraphLinkEntityServer.server';

/**
 * Entities whose row-level security filters read `MJ: Graph Permissions` and `MJ: User Roles`.
 * Any grant, level change, `'None'` deny mutation on `MJ: Graph Permissions`, or role membership
 * change on `MJ: User Roles` invalidates cached RunView slots for these entities immediately so
 * callers neither miss a newly granted row nor see a revoked/denied row within the server cache
 * freshness window (D4 / D70 / Finding 295).
 */
export const GRAPH_PERMISSION_DEPENDENT_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
] as const;

/**
 * Server-side entity class for `MJ: Graph Permissions`.
 * Invalidates `LocalCacheManager` RunView slots for graph entities whose RLS predicates depend on
 * `GraphPermission` rows whenever a permission row is created, updated, or deleted.
 *
 * When deployed with a shared `RedisLocalStorageProvider` / `TwoTierCacheStorageProvider` and
 * pub/sub enabled, `LocalCacheManager.Instance.InvalidateEntityCaches` resolves cluster-wide
 * fingerprints from the shared per-entity Redis index, removes them from L1 + L2 Redis, and
 * publishes `removed` events over Redis pub/sub so peer API nodes evict their L1 caches and
 * reset verification timestamps immediately.
 */
@RegisterClass(BaseEntity, 'MJ: Graph Permissions')
export class MJGraphPermissionEntityServer extends MJGraphPermissionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const saved = await super.Save(options);
        if (saved) {
            await this.invalidateDependentGraphCaches();
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const deleted = await super.Delete(options);
        if (deleted) {
            await this.invalidateDependentGraphCaches();
        }
        return deleted;
    }

    private async invalidateDependentGraphCaches(): Promise<void> {
        const provider = IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        for (const entityName of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
            try {
                await LocalCacheManager.Instance.InvalidateEntityCaches(entityName, provider);
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`MJGraphPermissionEntityServer: failed to invalidate cache for "${entityName}": ${msg}`);
            }
        }
    }
}
