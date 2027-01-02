import { BaseEntity, type BaseEntityEvent, type IMetadataProvider, RunView, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, ToEpochMs } from '@memberjunction/global';
import { filter, map, type Observable } from 'rxjs';
import { BaseScheduledJob } from './BaseScheduledJob';

/** Read only timestamps from the first matching row, ordered by Field. */
type Timestamp = '__mj_CreatedAt' | '__mj_UpdatedAt' | 'StartedAt' | 'StartTime' | 'EndTime' | 'ExpiresAt';
type Probe = Pick<RunViewParams, 'EntityName' | 'ExtraFilter' | 'Parameters'> & {
    Field?: Timestamp;
    AdditionalFields?: Timestamp[];
    Earliest?: boolean;
};

/**
 * A generic driver with one shipped maintenance schedule. An input event wakes the timer once,
 * then the next poll checks persisted state before taking a lock. Successful runs re-read the
 * checkpoint, including work that arrived during execution. Failures leave the gate open for retry.
 */
export abstract class ActivityScheduledJob extends BaseScheduledJob {
    private dueAt: Date | null | undefined;
    private loadedAt = 0;
    private provider?: IMetadataProvider;
    private loading?: Promise<Date | null>;
    private dirty = false;

    protected abstract IsMaintenanceJob(job: MJScheduledJobEntity): boolean;
    protected abstract get ActivityEntities(): readonly string[];
    protected abstract LoadWorkDueAt(user: UserInfo, provider: IMetadataProvider): Promise<Date | null>;

    public override NextWorkDueAt(job: MJScheduledJobEntity, now: Date): Date | null | undefined {
        return this.IsMaintenanceJob(job) ? (this.dirty ? now : this.dueAt) : undefined;
    }

    public override async PrepareWorkGate(
        user: UserInfo, provider: IMetadataProvider, maxAgeMs: number, jobs: readonly MJScheduledJobEntity[] = []
    ): Promise<void> {
        if (!jobs.some(job => this.IsMaintenanceJob(job))) {
            this.provider = undefined;
            this.dueAt = undefined;
            this.dirty = false;
            this.loading = undefined;
            return;
        }
        // Startup can emit several JobsChanged notifications as it seeds owners and run times.
        // Share their reads unless an input changed while the previous read was in flight.
        if (this.provider === provider && !this.dirty && this.loading) {
            await this.loading;
            return;
        }
        if (this.provider !== provider || this.dirty || this.dueAt === undefined || Date.now() - this.loadedAt >= maxAgeMs) {
            await this.refresh(user, provider);
        }
    }

    public override async RefreshWorkGateAfterRun(job: MJScheduledJobEntity, user: UserInfo, provider: IMetadataProvider): Promise<void> {
        if (this.provider === provider && this.IsMaintenanceJob(job)) {
            await this.refresh(user, provider);
        }
    }

    private async refresh(user: UserInfo, provider: IMetadataProvider): Promise<void> {
        this.provider = provider;
        this.dirty = false;
        this.dueAt = undefined; // Fail open on a failed read, including a failed safety refresh.
        const loading = this.LoadWorkDueAt(user, provider);
        this.loading = loading;
        try {
            const dueAt = await loading;
            if (this.loading === loading) {
                this.dueAt = dueAt;
                this.loadedAt = Date.now();
            }
        } finally {
            if (this.loading === loading) this.loading = undefined;
        }
    }

    public override get WorkGateChanged$(): Observable<void> | null {
        if (!this.provider) return null;
        return MJGlobal.Instance.GetEventListener(false).pipe(
            filter(event => event.event === MJEventType.ComponentEvent && event.eventCode === BaseEntity.BaseEventCode),
            filter(event => this.isActivity(event.args)),
            map(() => { this.dirty = true; })
        );
    }

    private isActivity(change: BaseEntityEvent | undefined): boolean {
        if (!this.provider || this.dirty || !change || !['save', 'delete', 'remote-invalidate'].includes(change.type)) return false;
        const provider = change.baseEntity?.ProviderToUse ?? change.provider;
        // Request-scoped provider objects can share the scheduler's connection.
        if (provider && provider !== this.provider) {
            const connection = 'InstanceConnectionString' in provider && provider.InstanceConnectionString;
            if (!connection || connection !== this.provider.InstanceConnectionString) return false;
        }
        const name = change.baseEntity?.EntityInfo.Name ?? change.entityName;
        return !!name && this.ActivityEntities.includes(name);
    }

    /** Return timestamps in probe and field order. Zero means no match. A failed probe must never look like an empty queue. */
    protected async ReadTimestamps(user: UserInfo, provider: IMetadataProvider, probes: Probe[]): Promise<number[]> {
        const fields = probes.map(({ Field = '__mj_UpdatedAt', AdditionalFields = [] }) => [Field, ...AdditionalFields]);
        const params = probes.map(({ EntityName, ExtraFilter, Parameters, Earliest }, index): RunViewParams => ({
            EntityName, ExtraFilter, Parameters, Fields: fields[index], OrderBy: `${fields[index][0]} ${Earliest ? 'ASC' : 'DESC'}`,
            MaxRows: 1, SkipTotalRowCount: true, ResultType: 'simple', BypassCache: true
        }));
        const results = await RunView.FromMetadataProvider(provider).RunViews<Partial<Record<Timestamp, Date | string>>>(params, user);
        return probes.flatMap(({ EntityName }, index) => {
            const result = results[index];
            if (!result?.Success) throw new Error(`Reading ${EntityName} for the scheduler failed: ${result?.ErrorMessage}`);
            return fields[index].map(field => ToEpochMs(result.Results[0]?.[field]));
        });
    }
}
