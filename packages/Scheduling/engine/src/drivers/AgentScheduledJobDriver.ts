/**
 * @fileoverview Driver for executing scheduled AI Agent jobs
 * @module @memberjunction/scheduling-engine
 */

import { RegisterClass, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { ValidationResult, UserInfo, Metadata, ValidationErrorInfo, ValidationErrorType, IMetadataProvider } from '@memberjunction/core';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AgentRunner, EXTRACTED_PENDING_NOTE_TTL_DAYS, GetMemoryManagerSchedule } from '@memberjunction/ai-agents';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { ActivityScheduledJob } from '../ActivityScheduledJob';
import {
    ScheduledJobResult,
    NotificationContent,
    AgentJobConfiguration
} from '@memberjunction/scheduling-base-types';

// The shipped job and agent primary keys in metadata/scheduled-jobs and metadata/agents.
// Match both so a renamed job stays gated, but a repurposed job or a custom schedule keeps its cron.
const MEMORY_JOB_ID = 'DDFB765D-9266-4C25-B6B1-49BD42185FB2';
const MEMORY_AGENT_ID = 'A1575099-1576-45E9-A6FD-88102FB7E510';
const DAY_MS = 24 * 60 * 60_000; // Convert the Memory Manager pending-note TTL from days.

/**
 * Driver for executing scheduled AI Agent jobs
 *
 * Configuration schema (stored in ScheduledJob.Configuration):
 * {
 *   AgentID: string,
 *   ConversationID?: string,
 *   StartingPayload?: any,
 *   InitialMessage?: string,
 *   ConfigurationID?: string,
 *   CompanyID?: string,
 *   OverrideModelID?: string
 * }
 *
 * All four optional ID fields (`ConfigurationID`, `CompanyID`, `ConversationID`,
 * `OverrideModelID`) are validated as UUIDs by `ValidateConfiguration` and
 * forwarded to `AgentRunner.RunAgent` (`configurationId`, `companyId`,
 * `conversationId`, and `override: { modelId }`).
 *
 * Execution result details (stored in ScheduledJobRun.Details):
 * {
 *   AgentRunID: string,
 *   TokensUsed: number,
 *   Cost: number,
 *   ConversationID?: string
 * }
 */
@RegisterClass(BaseScheduledJob, 'AgentScheduledJobDriver')
export class AgentScheduledJobDriver extends ActivityScheduledJob {
    protected override IsMaintenanceJob(job: MJScheduledJobEntity): boolean {
        return UUIDsEqual(job.ID, MEMORY_JOB_ID) &&
            UUIDsEqual(this.parseConfiguration<AgentJobConfiguration>(job).AgentID, MEMORY_AGENT_ID);
    }

    protected override get ActivityEntities(): readonly string[] {
        return ['MJ: AI Agents', 'MJ: Conversation Details', 'MJ: Conversation Detail Ratings', 'MJ: Artifact Uses',
            'MJ: AI Agent Runs', 'MJ: AI Agent Notes', 'MJ: AI Agent Examples'];
    }

    /** Mirror extraction's successful start-time checkpoint, never the scheduler's completion time. */
    protected override async LoadWorkDueAt(user: UserInfo, provider: IMetadataProvider): Promise<Date | null> {
        const { Eligible, MaintenanceAt } = await GetMemoryManagerSchedule(MEMORY_AGENT_ID, user, provider);
        if (!Eligible) return null;
        const pendingFilter = "Status='Pending' AND OriginProposalID IS NULL";
        const [checkpoint, expires, pending, ...activity] = await this.ReadTimestamps(user, provider, [
            { EntityName: 'MJ: AI Agent Runs', Field: 'StartedAt', ExtraFilter: `AgentID='${MEMORY_AGENT_ID}' AND Status='Completed'` },
            { EntityName: 'MJ: AI Agent Notes', Field: 'ExpiresAt', Earliest: true, ExtraFilter: `${pendingFilter} AND ExpiresAt IS NOT NULL` },
            { EntityName: 'MJ: AI Agent Notes', Field: '__mj_CreatedAt', Earliest: true, ExtraFilter: `${pendingFilter} AND ExpiresAt IS NULL` },
            { EntityName: 'MJ: Conversation Details', Field: '__mj_CreatedAt' },
            { EntityName: 'MJ: Conversation Detail Ratings' },
            { EntityName: 'MJ: Artifact Uses', Field: '__mj_CreatedAt' },
            { EntityName: 'MJ: AI Agent Runs', Field: '__mj_CreatedAt',
                ExtraFilter: `AgentID<>'${MEMORY_AGENT_ID}' AND ((Status IN ('Failed','Cancelled') AND ErrorMessage IS NOT NULL) OR (Success=@failed AND Status NOT IN ('Running','Paused')))`, Parameters: { failed: false } },
        ]);
        if (activity.some(time => time > 0 && time >= checkpoint)) return new Date();

        const deadlines: number[] = [];
        if (MaintenanceAt) deadlines.push(MaintenanceAt.getTime());
        if (expires) deadlines.push(expires);
        if (pending) deadlines.push(pending + EXTRACTED_PENDING_NOTE_TTL_DAYS * DAY_MS);
        return deadlines.length ? new Date(Math.min(...deadlines)) : null;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        // Parse agent-specific configuration
        const config = this.parseConfiguration<AgentJobConfiguration>(context.Schedule);

        // Resolve the schedule owner's UserInfo when OwnerUserID is specified
        const executionUser = await this.resolveScheduleOwnerUser(context.Schedule, context.ContextUser);

        // Load the agent entity
        const agent = await this.loadAgent(config.AgentID, executionUser);

        // A workflow SUBMITS and detaches — it returns a handle as soon as its steps are scheduled,
        // not a result. A scheduled job that ran one would record success the moment the graph was
        // written, before any of the work happened: the job history would show a clean run every
        // time regardless of whether the workflow later succeeded, failed or stalled. That is worse
        // than not running it, because it looks like it worked.
        //
        // Refused here rather than at submission because this is where the caller's expectation
        // lives: the job expects a completed unit of work, and nothing downstream of this point can
        // supply one until an await path exists.
        if ((agent.Type ?? '').trim().toLowerCase() === 'flow') {
            const message =
                `'${agent.Name}' is a workflow and cannot be run on a schedule yet. A workflow returns ` +
                `as soon as its steps are scheduled, so this job would report success before any of the ` +
                `work had happened. Schedule the steps individually, or start the workflow by hand.`;
            this.log(message);
            return { Success: false, ErrorMessage: message, Details: { AgentID: config.AgentID } };
        }

        // Verbose-only: the engine's always-on "▶️ Starting / ✅ Completed" pair already frames this
        // run. This per-agent detail is redundant noise on routine (often no-op) scheduled runs.
        this.log(`Executing agent: ${agent.Name}`, true);

        // Execute the agent
        const runner = new AgentRunner();

        // Build conversation messages - if initial message provided, add it as user message
        const conversationMessages = config.InitialMessage
            ? [{ role: 'user' as const, content: config.InitialMessage }]
            : [];

        const result = await runner.RunAgent({
            agent: agent,
            conversationMessages: conversationMessages,
            payload: config.StartingPayload,
            contextUser: executionUser,
            ...(config.ConfigurationID !== undefined ? { configurationId: config.ConfigurationID } : {}),
            ...(config.CompanyID !== undefined ? { companyId: config.CompanyID } : {}),
            ...(config.ConversationID !== undefined ? { conversationId: config.ConversationID } : {}),
            ...(config.OverrideModelID !== undefined ? { override: { modelId: config.OverrideModelID } } : {}),
            // Heartbeat the lease on every agent step (prompt / action / sub-agent /
            // decision) so a healthy long-running agent keeps its concurrency slot
            // (GH #2749). Fire-and-forget is safe — context.heartbeat never throws
            // and self-throttles to an effective beat at most every ~5 min.
            onProgress: () => { void context.heartbeat?.(); }
        });

        // Link agent run back to scheduled job run
        if (result.agentRun.ID && context.Run.ID) {
            result.agentRun.ScheduledJobRunID = context.Run.ID;
            await result.agentRun.Save();
        }

        // Build result with agent-specific details
        return {
            Success: result.success,
            ErrorMessage: result.agentRun.ErrorMessage || undefined,
            Details: {
                AgentRunID: result.agentRun.ID,
                TokensUsed: result.agentRun.TotalTokensUsed,
                Cost: result.agentRun.TotalCost,
                ConversationID: result.agentRun.ConversationID,
                Status: result.agentRun.Status
            }
        };
    }

    public ValidateConfiguration(schedule: any): ValidationResult {
        const result = new ValidationResult();

        try {
            const config = this.parseConfiguration<AgentJobConfiguration>(schedule);

            // Validate required fields
            if (!config.AgentID) {
                result.Errors.push(new ValidationErrorInfo(
                    'Configuration.AgentID',
                    'AgentID is required',
                    config.AgentID,
                    ValidationErrorType.Failure
                ));
            }

            // Validate optional UUID fields
            const optionalUuidFields: Array<keyof Pick<
                AgentJobConfiguration,
                'ConfigurationID' | 'CompanyID' | 'ConversationID' | 'OverrideModelID'
            >> = ['ConfigurationID', 'CompanyID', 'ConversationID', 'OverrideModelID'];

            for (const field of optionalUuidFields) {
                const value = config[field];
                if (value !== undefined && (typeof value !== 'string' || !IsValidUUID(value))) {
                    result.Errors.push(new ValidationErrorInfo(
                        `Configuration.${field}`,
                        `${field} must be a valid UUID when provided (received "${String(value)}")`,
                        value,
                        ValidationErrorType.Failure
                    ));
                }
            }

            // Validate StartingPayload is valid JSON if provided
            if (config.StartingPayload) {
                try {
                    JSON.stringify(config.StartingPayload);
                } catch {
                    result.Errors.push(new ValidationErrorInfo(
                        'Configuration.StartingPayload',
                        'StartingPayload must be valid JSON',
                        config.StartingPayload,
                        ValidationErrorType.Failure
                    ));
                }
            }

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Invalid configuration';
            result.Errors.push(new ValidationErrorInfo(
                'Configuration',
                errorMessage,
                schedule.Configuration,
                ValidationErrorType.Failure
            ));
        }

        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(
        context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const config = this.parseConfiguration<AgentJobConfiguration>(context.Schedule);
        const details = result.Details as any;

        const subject = result.Success
            ? `Scheduled Agent Completed: ${context.Schedule.Name}`
            : `Scheduled Agent Failed: ${context.Schedule.Name}`;

        const body = result.Success
            ? `The scheduled agent "${context.Schedule.Name}" completed successfully.\n\n` +
              `Tokens Used: ${details?.TokensUsed || 'N/A'}\n` +
              `Cost: $${details?.Cost?.toFixed(6) || 'N/A'}\n` +
              `Agent Run ID: ${details?.AgentRunID}`
            : `The scheduled agent "${context.Schedule.Name}" failed.\n\n` +
              `Error: ${result.ErrorMessage}\n` +
              `Agent Run ID: ${details?.AgentRunID || 'N/A'}`;

        return {
            Subject: subject,
            Body: body,
            Priority: result.Success ? 'Normal' : 'High',
            Metadata: {
                ScheduleID: context.Schedule.ID,
                JobType: 'Agent',
                AgentID: config.AgentID,
                AgentRunID: details?.AgentRunID
            }
        };
    }

    private async loadAgent(agentId: string, contextUser: UserInfo, provider?: IMetadataProvider): Promise<MJAIAgentEntityExtended> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const agent = await md.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', contextUser);
        const loaded = await agent.Load(agentId);

        if (!loaded) {
            throw new Error(`Agent with ID ${agentId} not found`);
        }

        return agent;
    }
}