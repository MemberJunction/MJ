import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import {
    NotificationContent,
    ScheduledJobConfiguration,
    ScheduledJobResult,
} from '@memberjunction/scheduling-base-types';
import {
    DEFAULT_ATTENTION_PASS_MAX_USERS,
    RunWorkActivityAttentionPass,
} from '@memberjunction/ai-agents';

export interface WorkActivityAttentionPassJobConfiguration extends ScheduledJobConfiguration {
    MaxUsersPerRun?: number;
    MaxItemsPerSurface?: number;
    MaxPendingActivitiesPerUser?: number;
    AgentID?: string;
}

/**
 * Scheduled job driver running the Chief of Staff background Work Activity Attention Pass
 * (Master Plan §8A / Wave 9). Ships Disabled/opt-in via `metadata/scheduled-jobs/`.
 *
 * Syncs opted-in user work surfaces and runs attention evaluation strictly under each user's
 * own identity while enforcing per-user daily USD cost caps.
 */
@RegisterClass(BaseScheduledJob, 'WorkActivityAttentionPassDriver')
export class WorkActivityAttentionPassDriver extends BaseScheduledJob {
    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.readConfiguration(context.Schedule);
        try {
            const pass = await RunWorkActivityAttentionPass(context.ContextUser, {
                MaxUsersPerRun: config.MaxUsersPerRun ?? DEFAULT_ATTENTION_PASS_MAX_USERS,
                MaxItemsPerSurface: config.MaxItemsPerSurface,
                MaxPendingActivitiesPerUser: config.MaxPendingActivitiesPerUser,
                AgentID: config.AgentID,
            });
            return {
                Success: pass.Failures.length === 0,
                ErrorMessage: pass.Failures.length > 0 ? pass.Failures.join('; ') : undefined,
                Details: {
                    UsersProcessed: pass.UsersProcessed,
                    SurfacesSynced: pass.SurfacesSynced,
                    ActivitiesEvaluated: pass.ActivitiesEvaluated,
                    ActivitiesSurfaced: pass.ActivitiesSurfaced,
                    ActivitiesSkippedCap: pass.ActivitiesSkippedCap,
                    Failures: pass.Failures,
                },
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return { Success: false, ErrorMessage: msg };
        }
    }

    public ValidateConfiguration(schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        const config = this.readConfiguration(schedule);
        if (config.AgentID !== undefined && config.AgentID !== null && config.AgentID.trim() !== '') {
            if (!IsValidUUID(config.AgentID.trim())) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'Configuration',
                        'AgentID must be a valid UUID when specified.',
                        config.AgentID,
                        ValidationErrorType.Failure
                    )
                );
            }
        }
        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(
        _context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const d = (result.Details ?? {}) as {
            UsersProcessed?: number;
            SurfacesSynced?: number;
            ActivitiesEvaluated?: number;
            ActivitiesSurfaced?: number;
            ActivitiesSkippedCap?: number;
            Failures?: string[];
        };
        const failureCount = d.Failures?.length ?? 0;
        return {
            Subject: `Work Activity Attention Pass: ${d.ActivitiesSurfaced ?? 0} surfaced across ${d.UsersProcessed ?? 0} user(s)`,
            Body: failureCount
                ? `Completed with ${failureCount} failure(s): ${d.Failures?.join('; ')}`
                : `Synced ${d.SurfacesSynced ?? 0} surface(s), evaluated ${d.ActivitiesEvaluated ?? 0} item(s), surfaced ${d.ActivitiesSurfaced ?? 0}, skipped ${d.ActivitiesSkippedCap ?? 0} due to daily cap.`,
            Priority: failureCount > 0 ? 'High' : 'Low',
        };
    }

    private readConfiguration(
        schedule: MJScheduledJobEntity
    ): WorkActivityAttentionPassJobConfiguration {
        const raw = schedule?.Configuration;
        if (!raw || typeof raw !== 'string') {
            return {};
        }
        try {
            const parsed = JSON.parse(raw) as WorkActivityAttentionPassJobConfiguration;
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }
}
