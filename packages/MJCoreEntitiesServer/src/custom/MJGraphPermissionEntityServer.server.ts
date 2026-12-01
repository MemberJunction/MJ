import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJGraphPermissionEntity } from '@memberjunction/core-entities';
import {
    CaptureGraphCacheInvalidationToken,
    GRAPH_PERMISSION_DEPENDENT_ENTITIES,
    InvalidateDependentGraphCaches,
    ScheduleDependentGraphCacheInvalidation,
} from './graphRlsCacheInvalidation';

export { GRAPH_PERMISSION_DEPENDENT_ENTITIES, InvalidateDependentGraphCaches };

/**
 * Server-side entity class for `MJ: Graph Permissions`.
 * Invalidates `LocalCacheManager` RunView slots for graph entities whose RLS predicates depend on
 * `GraphPermission` rows whenever a permission row is created, updated, or deleted.
 *
 * Writes inside a `TransactionGroup` or ambient DB transaction defer invalidation until commit
 * via {@link ScheduleDependentGraphCacheInvalidation} (Finding 334).
 */
@RegisterClass(BaseEntity, 'MJ: Graph Permissions')
export class MJGraphPermissionEntityServer extends MJGraphPermissionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const saved = await super.Save(options);
        if (saved) {
            await ScheduleDependentGraphCacheInvalidation(
                this.ProviderToUse,
                'MJGraphPermissionEntityServer',
                postCommitToken,
                this.TransactionGroup,
            );
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const deleted = await super.Delete(options);
        if (deleted) {
            await ScheduleDependentGraphCacheInvalidation(
                this.ProviderToUse,
                'MJGraphPermissionEntityServer',
                postCommitToken,
                this.TransactionGroup,
            );
        }
        return deleted;
    }
}
