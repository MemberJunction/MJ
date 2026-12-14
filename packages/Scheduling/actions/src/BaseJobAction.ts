import { BaseAction } from '@memberjunction/actions';
import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { LogError, Metadata, UserInfo, RunView, IMetadataProvider } from '@memberjunction/core';
import { MJScheduledJobEntity, MJScheduledJobTypeEntity } from '@memberjunction/core-entities';
import cronParser from 'cron-parser';

/**
 * Strongly-typed status union derived from the generated `MJScheduledJobEntity`.
 */
export type ScheduledJobStatus = MJScheduledJobEntity['Status'];

/**
 * Plain lookup projection returned when querying `MJ: Scheduled Job Types`.
 */
export interface ScheduledJobTypeSummary {
    ID: MJScheduledJobTypeEntity['ID'];
    Name: MJScheduledJobTypeEntity['Name'];
    DriverClass: MJScheduledJobTypeEntity['DriverClass'];
}

/**
 * Base class for all Scheduled Job-related actions.
 * Provides common functionality for job operations including validation,
 * filtering, job-type resolution, and entity loading.
 */
@RegisterClass(BaseAction, 'Base Job Action')
export abstract class BaseJobAction extends BaseAction {
    protected static readonly VALID_JOB_STATUSES: readonly ScheduledJobStatus[] = [
        'Active',
        'Disabled',
        'Expired',
        'Paused',
        'Pending'
    ];

    protected get validStatusList(): string {
        return BaseJobAction.VALID_JOB_STATUSES.join(', ');
    }

    /**
     * Validate cron expression format
     *
     * @param cronExpression - The cron expression to validate
     * @returns Object with valid flag and optional error message
     */
    protected validateCronExpression(cronExpression: string): { valid: boolean; error?: string } {
        if (!cronExpression || cronExpression.trim().length === 0) {
            return {
                valid: false,
                error: 'Cron expression cannot be empty'
            };
        }

        try {
            cronParser.parseExpression(cronExpression);
            return { valid: true };
        } catch (error) {
            return {
                valid: false,
                error: `Invalid cron expression: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    }

    /**
     * Load a scheduled job entity by ID with error handling
     *
     * @param jobId - The ID of the job to load
     * @param contextUser - The user context for the operation
     * @returns Object with either the loaded job or an error result
     */
    protected async loadJob(
        jobId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ job?: MJScheduledJobEntity; error?: ActionResultSimple }> {
        if (!jobId) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: 'JobID parameter is required'
                }
            };
        }

        if (!IsValidUUID(jobId)) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Invalid JobID '${jobId}': must be a valid UUID`
                }
            };
        }

        const md = provider ?? new Metadata();
        const job = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', contextUser);

        const loadResult = await job.Load(jobId);

        if (!loadResult) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'NOT_FOUND',
                    Message: `Scheduled job with ID ${jobId} not found`
                }
            };
        }

        return { job };
    }

    /**
     * Extracts the job type parameter from `JobTypeID`, falling back to optional
     * `JobType` or `JobTypeName` aliases so callers can supply either a UUID or a name.
     */
    protected getJobTypeInput(params: RunActionParams): string | undefined {
        return (
            this.getParamValue(params, 'JobTypeID') ??
            this.getParamValue(params, 'JobType') ??
            this.getParamValue(params, 'JobTypeName')
        );
    }

    /**
     * Resolves and validates a job type identifier (UUID, `Name`, or `DriverClass`) against
     * `MJ: Scheduled Job Types`, preventing invalid GUIDs from reaching SQL Server.
     */
    protected async resolveJobTypeId(
        jobTypeInput: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<{ jobTypeId?: string; error?: ActionResultSimple }> {
        const trimmed = jobTypeInput.trim();
        if (trimmed.length === 0) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: 'JobTypeID cannot be empty'
                }
            };
        }

        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const result = await rv.RunView<ScheduledJobTypeSummary>({
            EntityName: 'MJ: Scheduled Job Types',
            Fields: ['ID', 'Name', 'DriverClass'],
            ResultType: 'simple'
        }, contextUser);

        if (!result.Success) {
            LogError(`BaseJobAction.resolveJobTypeId: failed to load scheduled job types: ${result.ErrorMessage}`);
            return {
                error: {
                    Success: false,
                    ResultCode: 'FAILED',
                    Message: 'Failed to load scheduled job types'
                }
            };
        }

        const jobTypes = result.Results || [];
        const validTypesSummary = this.formatValidJobTypes(jobTypes);

        if (IsValidUUID(trimmed)) {
            const matchedById = jobTypes.find(jt => UUIDsEqual(jt.ID, trimmed));
            if (matchedById) {
                return { jobTypeId: matchedById.ID };
            }
            return {
                error: {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: `Scheduled job type with ID '${trimmed}' was not found. Valid MJ: Scheduled Job Types: ${validTypesSummary}`
                }
            };
        }

        const lower = trimmed.toLowerCase();
        const matchedByName =
            jobTypes.find(jt => jt.Name?.trim().toLowerCase() === lower) ??
            jobTypes.find(jt => jt.DriverClass?.trim().toLowerCase() === lower);

        if (matchedByName) {
            return { jobTypeId: matchedByName.ID };
        }

        return {
            error: {
                Success: false,
                ResultCode: 'VALIDATION_ERROR',
                Message: `Invalid JobTypeID '${trimmed}': not a valid UUID or recognized job type name. Valid MJ: Scheduled Job Types: ${validTypesSummary}`
            }
        };
    }

    private formatValidJobTypes(jobTypes: ReadonlyArray<ScheduledJobTypeSummary>): string {
        if (jobTypes.length === 0) {
            return '(none configured)';
        }
        return jobTypes.map(jt => `'${jt.Name}' (${jt.ID})`).join(', ');
    }

    /**
     * Validate job status value
     *
     * @param status - The status value to validate
     * @returns True if the status is valid
     */
    protected isValidStatus(status: string): status is ScheduledJobStatus {
        return (BaseJobAction.VALID_JOB_STATUSES as readonly string[]).includes(status);
    }

    /**
     * Build filter expression for job queries
     *
     * @param filters - Object containing optional filter criteria
     * @returns SQL WHERE clause string
     */
    protected buildJobFilter(filters: {
        status?: string;
        jobTypeId?: string;
        isActive?: boolean;
        createdAfter?: Date;
        createdBefore?: Date;
    }): string {
        const conditions: string[] = [];

        if (filters.status) {
            conditions.push(`Status = '${filters.status}'`);
        }

        if (filters.jobTypeId) {
            conditions.push(`JobTypeID = '${filters.jobTypeId}'`);
        }

        if (filters.createdAfter) {
            conditions.push(`__mj_CreatedAt >= '${filters.createdAfter.toISOString()}'`);
        }

        if (filters.createdBefore) {
            conditions.push(`__mj_CreatedAt <= '${filters.createdBefore.toISOString()}'`);
        }

        return conditions.join(' AND ');
    }

    /**
     * Get parameter value by name (case-insensitive)
     *
     * @param params - The action parameters
     * @param name - Parameter name to find
     * @returns The parameter value or undefined
     */
    protected getParamValue(params: RunActionParams, name: string): string | undefined {
        const param = params.Params.find(p => p.Name.toLowerCase() === name.toLowerCase());
        return param?.Value;
    }

    /**
     * Get numeric parameter with default value
     *
     * @param params - The action parameters
     * @param name - Parameter name to find
     * @param defaultValue - Default value if parameter is missing or invalid
     * @returns The numeric parameter value or default
     */
    protected getNumericParam(params: RunActionParams, name: string, defaultValue: number): number {
        const value = this.getParamValue(params, name);
        if (value === undefined || value === null) {
            return defaultValue;
        }
        const num = Number(value);
        return isNaN(num) ? defaultValue : num;
    }

    /**
     * Get boolean parameter with default value
     *
     * @param params - The action parameters
     * @param name - Parameter name to find
     * @param defaultValue - Default value if parameter is missing
     * @returns The boolean parameter value or default
     */
    protected getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
        const value = this.getParamValue(params, name);
        if (value === undefined || value === null) {
            return defaultValue;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        const strValue = String(value).toLowerCase();
        return strValue === 'true' || strValue === '1' || strValue === 'yes';
    }

    /**
     * Get date parameter
     *
     * @param params - The action parameters
     * @param name - Parameter name to find
     * @returns The date value or undefined
     */
    protected getDateParam(params: RunActionParams, name: string): Date | undefined {
        const value = this.getParamValue(params, name);
        if (!value) {
            return undefined;
        }
        const date = new Date(value);
        return isNaN(date.getTime()) ? undefined : date;
    }

    /**
     * Add an output parameter to the result
     *
     * @param params - The action parameters
     * @param name - Output parameter name
     * @param value - Output parameter value
     */
    protected addOutputParam<T>(params: RunActionParams, name: string, value: T): void {
        params.Params.push({
            Name: name,
            Value: value,
            Type: 'Output'
        });
    }
}