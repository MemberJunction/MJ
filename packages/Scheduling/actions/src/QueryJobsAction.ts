import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import { LogError, RunView } from '@memberjunction/core';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { BaseJobAction } from './BaseJobAction';

/**
 * Plain JSON-serializable projection of a scheduled job returned by `Query Scheduled Jobs`.
 * Every field type is derived directly from `MJScheduledJobEntity`.
 */
export interface ScheduledJobSummary {
    ID: MJScheduledJobEntity['ID'];
    Name: MJScheduledJobEntity['Name'];
    Description: MJScheduledJobEntity['Description'];
    JobTypeID: MJScheduledJobEntity['JobTypeID'];
    JobType: MJScheduledJobEntity['JobType'];
    CronExpression: MJScheduledJobEntity['CronExpression'];
    Timezone: MJScheduledJobEntity['Timezone'];
    Status: MJScheduledJobEntity['Status'];
    OwnerUserID: MJScheduledJobEntity['OwnerUserID'];
    NextRunAt: MJScheduledJobEntity['NextRunAt'];
    LastRunAt: MJScheduledJobEntity['LastRunAt'];
    RunCount: MJScheduledJobEntity['RunCount'];
    SuccessCount: MJScheduledJobEntity['SuccessCount'];
    FailureCount: MJScheduledJobEntity['FailureCount'];
    ConcurrencyMode: MJScheduledJobEntity['ConcurrencyMode'];
    MissedRunPolicy: MJScheduledJobEntity['MissedRunPolicy'];
    Configuration: MJScheduledJobEntity['Configuration'];
}

const SCHEDULED_JOB_SUMMARY_FIELDS: ReadonlyArray<keyof ScheduledJobSummary> = [
    'ID',
    'Name',
    'Description',
    'JobTypeID',
    'JobType',
    'CronExpression',
    'Timezone',
    'Status',
    'OwnerUserID',
    'NextRunAt',
    'LastRunAt',
    'RunCount',
    'SuccessCount',
    'FailureCount',
    'ConcurrencyMode',
    'MissedRunPolicy',
    'Configuration'
];

/**
 * Query Scheduled Jobs action.
 * Searches for scheduled jobs based on filter criteria including Status, JobTypeID,
 * IsActive flag, and creation date ranges.
 *
 * @example
 * ```typescript
 * await RunAction({
 *   ActionName: 'Query Scheduled Jobs',
 *   Params: [
 *     { Name: 'Status', Value: 'Active' },
 *     { Name: 'IsActive', Value: 'true' },
 *     { Name: 'MaxResults', Value: '50' }
 *   ]
 * });
 * ```
 */
@RegisterClass(BaseAction, 'Query Scheduled Jobs')
export class QueryScheduledJobsAction extends BaseJobAction {
    /**
     * Executes the scheduled job query with the provided filter parameters
     *
     * @param params - The action parameters containing:
     *   - Status (optional): Job status filter (Active, Disabled, Expired, Paused, Pending)
     *   - JobTypeID / JobType / JobTypeName (optional): Filter by job type UUID or name
     *   - IsActive (optional): Filter by active flag
     *   - CreatedAfter (optional): Filter jobs created after this date
     *   - CreatedBefore (optional): Filter jobs created before this date
     *   - MaxResults (optional): Limit number of results (default: 100)
     *
     * @returns ActionResultSimple with:
     *   - Success: true if query executed successfully
     *   - ResultCode: SUCCESS, VALIDATION_ERROR, or FAILED
     *   - Params: Output parameter 'Jobs' contains array of plain JSON-serializable ScheduledJobSummary objects
     */
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            // Extract filter parameters
            const status = this.getParamValue(params, 'Status');
            const jobTypeInput = this.getJobTypeInput(params);
            const isActiveStr = this.getParamValue(params, 'IsActive');
            const createdAfter = this.getDateParam(params, 'CreatedAfter');
            const createdBefore = this.getDateParam(params, 'CreatedBefore');
            const maxResults = this.getNumericParam(params, 'MaxResults', 100);

            // Validate status if provided
            if (status && !this.isValidStatus(status)) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Invalid status: ${status}. Valid values are: ${this.validStatusList}`
                };
            }

            // Resolve JobTypeID (UUID or name) if provided
            let resolvedJobTypeId: string | undefined;
            if (jobTypeInput) {
                const resolved = await this.resolveJobTypeId(jobTypeInput, params.ContextUser, params.Provider);
                if (resolved.error) {
                    return resolved.error;
                }
                if (resolved.jobTypeId && !IsValidUUID(resolved.jobTypeId)) {
                    return {
                        Success: false,
                        ResultCode: 'VALIDATION_ERROR',
                        Message: 'JobTypeID must be a UUID'
                    };
                }
                resolvedJobTypeId = resolved.jobTypeId;
            }

            // Parse IsActive
            let isActive: boolean | undefined;
            if (isActiveStr !== undefined && isActiveStr !== null) {
                isActive = this.getBooleanParam(params, 'IsActive', true);
            }

            // Build filter expression
            const filterExpression = this.buildJobFilter({
                status,
                jobTypeId: resolvedJobTypeId,
                isActive,
                createdAfter,
                createdBefore
            });

            // Execute query with ResultType: 'simple' so results are plain serializable objects
            const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
            const result = await rv.RunView<ScheduledJobSummary>({
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: filterExpression,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: maxResults,
                Fields: [...SCHEDULED_JOB_SUMMARY_FIELDS],
                ResultType: 'simple'
            }, params.ContextUser);

            // Check for query errors
            if (!result.Success) {
                LogError(`Query Scheduled Jobs: query failed: ${result.ErrorMessage}`);
                return {
                    Success: false,
                    ResultCode: 'FAILED',
                    Message: 'Failed to query scheduled jobs'
                };
            }

            const jobs = (result.Results || []).map(row => this.toScheduledJobSummary(row));

            // Add output parameter with the plain-object job array
            this.addOutputParam(params, 'Jobs', jobs);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Found ${jobs.length} scheduled job(s)`,
                Params: params.Params
            };

        } catch (error) {
            return {
                Success: false,
                ResultCode: 'FAILED',
                Message: `Error querying scheduled jobs: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    }

    /**
     * Projects a row into a plain object so JSON serialization always exposes all scheduled job fields
     * rather than a BaseEntity class tag.
     */
    private toScheduledJobSummary(row: ScheduledJobSummary): ScheduledJobSummary {
        return {
            ID: row.ID,
            Name: row.Name,
            Description: row.Description ?? null,
            JobTypeID: row.JobTypeID,
            JobType: row.JobType ?? null,
            CronExpression: row.CronExpression,
            Timezone: row.Timezone,
            Status: row.Status,
            OwnerUserID: row.OwnerUserID ?? null,
            NextRunAt: row.NextRunAt ?? null,
            LastRunAt: row.LastRunAt ?? null,
            RunCount: row.RunCount ?? 0,
            SuccessCount: row.SuccessCount ?? 0,
            FailureCount: row.FailureCount ?? 0,
            ConcurrencyMode: row.ConcurrencyMode,
            MissedRunPolicy: row.MissedRunPolicy,
            Configuration: row.Configuration ?? null
        };
    }
}