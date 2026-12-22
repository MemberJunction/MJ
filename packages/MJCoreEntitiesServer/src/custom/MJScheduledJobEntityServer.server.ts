import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ILocalStorageProvider, LogWarning } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { CronExpressionHelper, PublishScheduledJobChange } from '@memberjunction/scheduling-engine';

interface TransactionalPostCommitProvider {
    TransactionDepth: number;
    CapturePostCommitToken(): unknown;
    RunAfterCommit(callback: () => void | Promise<void>, label: string, token: unknown): void;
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
        const saved = await super.Save(options);
        if (saved) {
            await this.notifyPeersOfChange('save', this.ID);
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        // Capture ID before super.Delete() resets the entity via NewRecord().
        const jobId = this.ID;
        const deleted = await super.Delete(options);
        if (deleted) {
            await this.notifyPeersOfChange('delete', jobId);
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
     * channel. Inside an open entity transaction, defers publication until commit so rolled-back
     * writes never notify peers and committed writes are visible when peers reload.
     */
    private async notifyPeersOfChange(action: 'save' | 'delete', jobId: string | null | undefined): Promise<void> {
        const provider = this.ProviderToUse;
        const storage = this.resolveStorageProvider(provider);
        if (!storage) {
            return;
        }

        if (this.isInsideEntityTransaction(provider)) {
            const token = provider.CapturePostCommitToken();
            provider.RunAfterCommit(
                () => this.publishPeerChangeBestEffort(storage, action, jobId),
                `ScheduledJob cross-process ${action} notification`,
                token
            );
            return;
        }

        await this.publishPeerChangeBestEffort(storage, action, jobId);
    }

    private resolveStorageProvider(provider: unknown): ILocalStorageProvider | undefined {
        if (!provider || typeof provider !== 'object') {
            return undefined;
        }
        const candidate = Reflect.get(provider, 'LocalStorageProvider');
        return candidate && typeof candidate === 'object' ? (candidate as ILocalStorageProvider) : undefined;
    }

    private isInsideEntityTransaction(candidate: unknown): candidate is TransactionalPostCommitProvider {
        if (!candidate || typeof candidate !== 'object') {
            return false;
        }
        const depth = Reflect.get(candidate, 'TransactionDepth');
        return (
            typeof depth === 'number' &&
            depth > 0 &&
            typeof Reflect.get(candidate, 'CapturePostCommitToken') === 'function' &&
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
