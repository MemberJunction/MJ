import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJGraphPermissionEntity } from '@memberjunction/core-entities';
import {
    GRAPH_PERMISSION_DEPENDENT_ENTITIES,
    InvalidateDependentGraphCaches,
} from './graphRlsCacheInvalidation';

export { GRAPH_PERMISSION_DEPENDENT_ENTITIES, InvalidateDependentGraphCaches };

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
            await InvalidateDependentGraphCaches(this.ProviderToUse, 'MJGraphPermissionEntityServer');
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const deleted = await super.Delete(options);
        if (deleted) {
            await InvalidateDependentGraphCaches(this.ProviderToUse, 'MJGraphPermissionEntityServer');
        }
        return deleted;
    }
}
