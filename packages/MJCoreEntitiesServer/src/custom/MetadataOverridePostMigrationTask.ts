import {
    BasePostMigrationTask,
    type PostMigrationTaskContext,
    type PostMigrationTaskExecutionOutcome,
} from '@memberjunction/core';
import { RegisterClassEx } from '@memberjunction/global';
import { MetadataOverrideApplierService } from './MetadataOverrideApplierService';

/**
 * Core post-migration task (order `100`) that reconciles and applies `MJ: Metadata Overrides`
 * immediately after database migrations (`mj migrate`, `mj app install`, `mj app upgrade`,
 * `mj app remove`) — ahead of Open App post-migration tasks (`order: 200+`) and shared cache clear.
 */
@RegisterClassEx(BasePostMigrationTask, {
    key: 'MetadataOverrideApplier',
    metadata: { order: 100 },
})
export class MetadataOverridePostMigrationTask extends BasePostMigrationTask {
    public readonly Name = 'Metadata Override Applier';

    public override async Execute(
        context: PostMigrationTaskContext,
    ): Promise<PostMigrationTaskExecutionOutcome> {
        const summary = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
            context.Provider,
            context.ContextUser,
            {
                Trigger: context.Trigger,
                Verbose: context.Verbose,
                Log: context.Log,
                Warn: context.Warn,
            },
        );

        return {
            Success: summary.Success,
            Summary: summary.LogSummary,
            MutatedEntityNames: summary.MutatedEntityNames,
            ErrorMessage: summary.Errors.length > 0 ? summary.Errors.join('; ') : undefined,
        };
    }
}
