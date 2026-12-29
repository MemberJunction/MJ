import { RunInEntityTransaction, RunView, ValidationResult, WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity, MJScheduledJobTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '@memberjunction/scheduling-engine';
import type { NotificationContent, ScheduledJobResult } from '@memberjunction/scheduling-base-types';
import { IsPagesDataProvider, SaveOrThrow } from '../pages/actions/BasePagesAction.js';
import type { PagesDataProvider } from '../pages/pagesData.js';
import { ArtifactSnapshotService } from './ArtifactSnapshotService.js';

const DRIVER = 'ArtifactSnapshotRefreshJob';
const NAME = 'MJ Pages Artifact Snapshot Refresh';
const CRON = '0 */5 * * * *';
const JOB_TYPE_ID = 'c3fd2d50-15fa-40f5-baf3-68c8ca980d5e';
const JOB_ID = '7fcb3b53-b657-4f4c-b7d4-13c08b776b28';

@RegisterClass(BaseScheduledJob, DRIVER)
export class ArtifactSnapshotRefreshJob extends BaseScheduledJob {
    public override async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        if (!IsPagesDataProvider(context.Provider)) return { Success: false, ErrorMessage: 'Database provider required.' };
        const totals = await new ArtifactSnapshotService().SweepAndRefreshActiveSnapshots(context.Provider, new Date(), context.heartbeat);
        return { Success: totals.Failed === 0, Details: { ...totals } };
    }

    public override ValidateConfiguration(): ValidationResult {
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    public override FormatNotification(_context: ScheduledJobExecutionContext, result: ScheduledJobResult): NotificationContent {
        return { Subject: NAME, Body: result.Success ? 'Authorization checks completed.' : 'Review failed page authorizations.',
            Priority: result.Success ? 'Low' : 'High' };
    }
}

/** One-time deployment step before enabling the scheduling worker. Never called by a page request. */
export async function ProvisionArtifactSnapshotRefresh(provider: PagesDataProvider, owner: UserInfo): Promise<void> {
    const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!owner.IsActive || !system?.IsActive || !UUIDsEqual(owner.ID, system.ID)) throw new Error('Active scheduling system owner required.');
    await RunInEntityTransaction(provider, async () => {
        const [types, jobs] = await RunView.FromMetadataProvider(provider).RunViews<MJScheduledJobTypeEntity | MJScheduledJobEntity>([
            { EntityName: 'MJ: Scheduled Job Types', ExtraFilter: "Name='" + NAME + "' OR ID='" + JOB_TYPE_ID + "' OR DriverClass='" + DRIVER + "'",
                ResultType: 'entity_object', BypassCache: true },
            { EntityName: 'MJ: Scheduled Jobs', ExtraFilter: "Name='" + NAME + "' OR ID='" + JOB_ID + "' OR JobTypeID='" + JOB_TYPE_ID + "'",
                ResultType: 'entity_object', BypassCache: true }
        ], owner);
        if (!types.Success || !jobs.Success || types.Results.length > 1 || jobs.Results.length > 1) throw new Error('Cannot identify refresh job.');
        const type = types.Results[0] as MJScheduledJobTypeEntity | undefined;
        if (type && (!UUIDsEqual(type.ID, JOB_TYPE_ID) || type.Name !== NAME || type.DriverClass !== DRIVER)) throw new Error('Conflicting job type.');
        if (!type) {
            const record = await provider.GetEntityObject<MJScheduledJobTypeEntity>('MJ: Scheduled Job Types', owner);
            record.NewRecord();
            record.ID = JOB_TYPE_ID;
            record.Name = NAME;
            record.DriverClass = DRIVER;
            await SaveOrThrow(record, 'MJ: Scheduled Job Types');
        }
        const existing = jobs.Results[0] as MJScheduledJobEntity | undefined;
        if (existing) {
            if (!UUIDsEqual(existing.ID, JOB_ID) || !UUIDsEqual(existing.JobTypeID, JOB_TYPE_ID) || existing.Name !== NAME ||
                existing.Configuration?.trim() !== '{}' || existing.CronExpression !== CRON || existing.Timezone !== 'UTC' || existing.ConcurrencyMode !== 'Skip' ||
                existing.MissedRunPolicy !== 'RunOnce' || !existing.RunImmediatelyIfNeverRun || !UUIDsEqual(existing.OwnerUserID, owner.ID)) {
                throw new Error('Conflicting refresh job.');
            }
            return;
        }
        const job = await provider.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', owner);
        job.NewRecord();
        job.ID = JOB_ID;
        job.Name = NAME;
        job.JobTypeID = JOB_TYPE_ID;
        job.OwnerUserID = owner.ID;
        job.Configuration = '{}';
        job.Status = 'Active';
        job.CronExpression = CRON;
        job.Timezone = 'UTC';
        job.ConcurrencyMode = 'Skip';
        job.MissedRunPolicy = 'RunOnce';
        job.RunImmediatelyIfNeverRun = true;
        await SaveOrThrow(job, 'MJ: Scheduled Jobs');
    });
}
