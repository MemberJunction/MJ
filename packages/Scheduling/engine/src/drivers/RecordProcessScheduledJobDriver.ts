/**
 * @fileoverview Scheduled-job driver that runs a Record Process on its cron schedule — sibling to
 * AgentScheduledJobDriver / ActionScheduledJobDriver. Delegates to the RecordProcessExecutor and
 * renews the job lease via the scheduler heartbeat each batch.
 * @module @memberjunction/scheduling-engine
 */

import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { type IMetadataProvider, type UserInfo, ValidationResult, ValidationErrorInfo, ValidationErrorType } from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { ActivityScheduledJob } from '../ActivityScheduledJob';
import { RecordProcessExecutor } from '@memberjunction/record-set-processor';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { ScheduledJobResult, NotificationContent, ScheduledJobConfiguration } from '@memberjunction/scheduling-base-types';

// Match the shipped process itself, as MJRecordProcessEntityServer can recreate its schedule with a new job ID.
const STEWARD_PROCESS_ID = 'A6E7D1B2-5439-4E8B-9C1D-7F3E2A1B4C5D';
// FeaturePipelineVersionSteward.RunningProcessRun considers a backfill abandoned after 30 minutes.
const STALE_BACKFILL_MS = 30 * 60_000;
const PIN_INPUTS = ['MJ: AI Prompts', 'MJ: AI Prompt Models',
    'MJ: Template Contents', 'MJ: AI Models', 'MJ: Tests'];

/** Configuration stored in `ScheduledJob.Configuration` for this driver. */
interface RecordProcessJobConfiguration extends ScheduledJobConfiguration {
    RecordProcessID: string;
}

/**
 * Driver for executing a scheduled Record Process.
 *
 * Configuration schema: `{ "RecordProcessID": "<id>" }`
 */
@RegisterClass(BaseScheduledJob, 'RecordProcessScheduledJobDriver')
export class RecordProcessScheduledJobDriver extends ActivityScheduledJob {
    protected override IsMaintenanceJob(job: MJScheduledJobEntity): boolean {
        const target = SafeJSONParse<RecordProcessJobConfiguration>(job.Configuration ?? '')?.RecordProcessID;
        return typeof target === 'string' && UUIDsEqual(target, STEWARD_PROCESS_ID);
    }

    protected override get ActivityEntities(): readonly string[] {
        return ['MJ: Record Processes', 'MJ: Process Runs', 'MJ: Feature Pipeline Versions', ...PIN_INPUTS];
    }

    /** An idle pipeline stays asleep until a pin input changes or a deferred backfill can continue. */
    protected override async LoadWorkDueAt(user: UserInfo, provider: IMetadataProvider): Promise<Date | null> {
        const processes = provider.EntityByName('MJ: Record Processes');
        if (!processes) throw new Error('Missing MJ: Record Processes metadata');
        // PostgreSQL resolves bare field names only against the outer RunView entity.
        const activeFilter = "[WorkType]='Infer' AND [Status]='Active'";
        const pipeline = `[RecordProcessID] IN (SELECT [ID] FROM [${processes.SchemaName}].[${processes.BaseView}] WHERE ${activeFilter})`;
        const [active, completedAt, startedAt, running, backfill, version, ...inputs] = await this.ReadTimestamps(user, provider, [
            { EntityName: 'MJ: Record Processes', ExtraFilter: activeFilter },
            { EntityName: 'MJ: Process Runs', Field: 'EndTime', AdditionalFields: ['StartTime'],
                ExtraFilter: `RecordProcessID='${STEWARD_PROCESS_ID}' AND Status='Completed' AND ErrorCount=0 AND ScheduledJobRunID IS NOT NULL AND EndTime IS NOT NULL` },
            { EntityName: 'MJ: Process Runs', ExtraFilter: `${pipeline} AND DryRun=@dryRun AND Status='Running'`, Parameters: { dryRun: false } },
            { EntityName: 'MJ: Process Runs', ExtraFilter: `${pipeline} AND DryRun=@dryRun AND Status<>'Running'`, Parameters: { dryRun: false } },
            { EntityName: 'MJ: Feature Pipeline Versions', ExtraFilter: pipeline },
            ...PIN_INPUTS.map(EntityName => ({ EntityName })),
        ]);
        if (!active) return null;
        // Keep concurrent pin/config changes pending. The Steward itself writes backfills
        // and versions through completion, including writes in the same millisecond.
        if (Math.max(active, ...inputs) >= startedAt || Math.max(backfill, version) > completedAt) return new Date();
        // A crashed runner will never emit a completion event. Revisit once, after its lease goes stale.
        const staleAt = running + STALE_BACKFILL_MS;
        return running && staleAt > startedAt ? new Date(staleAt) : null;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.parseConfiguration<RecordProcessJobConfiguration>(context.Schedule);
        if (!config.RecordProcessID) {
            throw new Error('RecordProcessID is required in the scheduled job configuration');
        }

        void context.heartbeat?.();
        const result = await new RecordProcessExecutor().RunByID(config.RecordProcessID, {
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            TriggeredBy: 'Schedule',
            // Link the Process Run back to this ScheduledJobRun so the scheduling UI can join them.
            ScheduledJobRunID: context.Run?.ID,
            // Renew the lease as each batch reports progress.
            OnProgress: () => { void context.heartbeat?.(); },
        });

        return {
            Success: result.Status === 'Completed',
            ErrorMessage: result.ErrorMessage,
            Details: {
                ProcessRunID: result.ProcessRunID,
                Status: result.Status,
                Processed: result.Processed,
                SuccessCount: result.Success,
                ErrorCount: result.Error,
                SkippedCount: result.Skipped,
            },
        };
    }

    public ValidateConfiguration(schedule: Parameters<RecordProcessScheduledJobDriver['parseConfiguration']>[0]): ValidationResult {
        const result = new ValidationResult();
        try {
            const config = this.parseConfiguration<RecordProcessJobConfiguration>(schedule);
            if (!config.RecordProcessID) {
                result.Errors.push(new ValidationErrorInfo(
                    'Configuration.RecordProcessID',
                    'RecordProcessID is required',
                    config.RecordProcessID,
                    ValidationErrorType.Failure,
                ));
            }
        } catch (error) {
            result.Errors.push(new ValidationErrorInfo(
                'Configuration',
                error instanceof Error ? error.message : 'Invalid configuration',
                schedule.Configuration,
                ValidationErrorType.Failure,
            ));
        }
        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(context: ScheduledJobExecutionContext, result: ScheduledJobResult): NotificationContent {
        const d = result.Details as Record<string, unknown> | undefined;
        return {
            Subject: result.Success
                ? `Record Process Completed: ${context.Schedule.Name}`
                : `Record Process Failed: ${context.Schedule.Name}`,
            Body: result.Success
                ? `Processed ${d?.Processed ?? 0} records — ${d?.SuccessCount ?? 0} succeeded, ${d?.ErrorCount ?? 0} failed, ${d?.SkippedCount ?? 0} skipped. Run ${d?.ProcessRunID ?? ''}.`
                : `Failed: ${result.ErrorMessage ?? 'unknown error'}`,
            Priority: result.Success ? 'Normal' : 'High',
        };
    }
}
