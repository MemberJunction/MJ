import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    ILocalStorageProvider,
    LogWarning,
    Metadata,
    PostCommitToken,
    TransactionGroupBase,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { CronExpressionHelper, PublishScheduledJobChange } from '@memberjunction/scheduling-engine';
import { CaptureGraphCacheInvalidationToken, IsActivePostCommitToken } from './graphRlsCacheInvalidation';

interface PostCommitRunner {
    RunAfterCommit(callback: () => void | Promise<void>, label: string, token?: PostCommitToken): void;
}

/**
 * Server-side `MJ: Scheduled Jobs` entity. Keeps a saved job's `NextRunAt` in step with its
 * schedule and notifies peer scheduler instances across processes after every committed Save/Delete.
 *
 * On Save of an existing job whose cron or time zone changed, recomputes `NextRunAt` as the next
 * occurrence of the new schedule from now:
 * - A `NextRunAt` the caller set on this save wins (dirty and non-null).
 * - New jobs are left alone so the scheduler seeds them honouring `RunImmediatelyIfNeverRun`.
 * - An invalid cron or time zone leaves `NextRunAt` untouched; the save proceeds as before.
 */
@RegisterClass(BaseEntity, 'MJ: Scheduled Jobs')
export class MJScheduledJobEntityServer extends MJScheduledJobEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.recomputeNextRunAtIfScheduleChanged();
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const transactionGroup = this.TransactionGroup;
        const saved = await super.Save(options);
        if (saved) {
            await this.notifyPeersOfChange('save', this.ID, postCommitToken, transactionGroup);
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        // Capture ID, ambient transaction token, and TransactionGroup before super.Delete() resets the entity.
        const jobId = this.ID;
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const transactionGroup = this.TransactionGroup;
        const deleted = await super.Delete(options);
        if (deleted) {
            await this.notifyPeersOfChange('delete', jobId, postCommitToken, transactionGroup);
        }
        return deleted;
    }

    /** Recompute NextRunAt from the new schedule when an existing job's cron or time zone changed. */
    private recomputeNextRunAtIfScheduleChanged(): void {
        if (!this.IsSaved || !this.scheduleChanged() || this.nextRunAtSetByCaller()) {
            return;
        }
        try {
            this.NextRunAt = CronExpressionHelper.GetNextRunTime(this.CronExpression, this.Timezone || 'UTC', new Date());
        } catch {
            // Invalid cron or time zone: keep the stored NextRunAt rather than guess.
        }
    }

    private scheduleChanged(): boolean {
        return ['CronExpression', 'Timezone'].some(fieldName => this.GetFieldByName(fieldName)?.Dirty === true);
    }

    private nextRunAtSetByCaller(): boolean {
        return this.NextRunAt != null && this.GetFieldByName('NextRunAt')?.Dirty === true;
    }

    /**
     * Announces a scheduled-job save/delete to peer scheduler processes on the shared pub/sub
     * channel strictly after commit. Inside a TransactionGroup or ambient database transaction,
     * defers publication until commit and skips publication on rollback.
     */
    private async notifyPeersOfChange(
        action: 'save' | 'delete',
        jobId: string | null | undefined,
        postCommitToken?: PostCommitToken,
        transactionGroup?: Pick<TransactionGroupBase, 'TransactionNotifications$'> | null
    ): Promise<void> {
        const provider = this.ProviderToUse;
        const storage = this.resolveStorageProvider(provider);
        if (!storage) {
            return;
        }

        const publish = (): Promise<void> => this.publishPeerChangeBestEffort(
            storage,
            action,
            action === 'save' ? (this.ID || jobId) : jobId
        );
        const runOrDeferToAmbientTx = (): Promise<void> | void => {
            if (IsActivePostCommitToken(postCommitToken) && this.isPostCommitRunner(provider)) {
                provider.RunAfterCommit(
                    publish,
                    `ScheduledJob cross-process ${action} notification`,
                    postCommitToken
                );
                return;
            }
            return publish();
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

    private resolveStorageProvider(provider: unknown): ILocalStorageProvider | undefined {
        const entityStorage = this.extractSharedPubSubStorage(provider);
        if (entityStorage) {
            return entityStorage;
        }
        return this.extractSharedPubSubStorage(Metadata.Provider); // global-provider-ok: per-request GraphQL providers use in-memory storage; fall back to process-wide shared storage
    }

    private extractSharedPubSubStorage(provider: unknown): ILocalStorageProvider | undefined {
        if (!provider || typeof provider !== 'object') {
            return undefined;
        }
        const candidate = Reflect.get(provider, 'LocalStorageProvider');
        if (!candidate || typeof candidate !== 'object') {
            return undefined;
        }
        const storage = candidate as Partial<ILocalStorageProvider>;
        if (
            storage.SharedAcrossProcesses !== true ||
            storage.IsPubSubEnabled !== true ||
            typeof storage.PublishMessageAndWait !== 'function'
        ) {
            return undefined;
        }
        return storage as ILocalStorageProvider;
    }

    private isPostCommitRunner(candidate: unknown): candidate is PostCommitRunner {
        return (
            candidate != null &&
            typeof candidate === 'object' &&
            typeof Reflect.get(candidate, 'RunAfterCommit') === 'function'
        );
    }

    private async publishPeerChangeBestEffort(
        storage: ILocalStorageProvider,
        action: 'save' | 'delete',
        jobId: string | null | undefined
    ): Promise<void> {
        try {
            await PublishScheduledJobChange(storage, action, jobId ?? undefined);
        } catch (error) {
            LogWarning(
                `[MJScheduledJobEntityServer] Cross-process ${action} notification failed (non-fatal): ` +
                `${error instanceof Error ? error.message : String(error)}`,
                'Cache'
            );
        }
    }
}
