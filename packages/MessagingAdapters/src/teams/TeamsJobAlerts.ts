/**
 * @module @memberjunction/messaging-adapters
 * @description Posts failed scheduled job runs to a Teams channel.
 */

import { IMetadataProvider, IRunViewProvider, LogError, LogStatus, LogWarning, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { MJConversationEntity, MJScheduledJobEntity, MJScheduledJobRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { TeamsAdapter, TeamsChannelThread } from './TeamsAdapter.js';
import { OnEntitySaved } from './entity-save-events.js';

const JOB_RUNS_ENTITY = 'MJ: Scheduled Job Runs';

/** Start of a `ScheduledJob.AlertChannel` value that names a Teams channel, for example `teams:19:abc@thread.tacv2`. */
const TEAMS_CHANNEL_PREFIX = 'teams:';

/** Run statuses that are posted as alerts. */
const ALERT_STATUSES: ReadonlySet<MJScheduledJobRunEntity['Status']> = new Set<MJScheduledJobRunEntity['Status']>(['Failed', 'Timeout']);

/**
 * Posts each failed scheduled job run as a new thread in a Teams channel.
 *
 * The channel is the job's `AlertChannel` when it holds a Teams value (`teams:<channel id>`).
 * Otherwise it is the default alert channel. A run is not posted when there is neither.
 *
 * Each alert thread is saved as an `MJ: Conversations` record owned by the alert user:
 * `ExternalID` is the Teams thread ID, `Description` is the alert text, and
 * `LinkedEntityID`/`LinkedRecordID` point to the run. `TeamsAdapter` reads this record to give
 * the agent the alert when someone replies in the thread. Only runs saved in this process are seen.
 */
export class TeamsJobAlerts {
    /** Longest error text put in an alert. Keeps the card far below the Teams message size limit (about 28 KB). */
    private static readonly MAX_ERROR_LENGTH = 2000;

    private subscription: { unsubscribe(): void } | null = null;

    /** Runs being posted now, so a second save of the same run cannot post it twice. */
    private readonly inFlightRunIds = new UUIDSet();

    /**
     * @param poster - Teams adapter that starts the alert threads.
     * @param defaultChannelId - Teams channel (`19:...@thread.tacv2`) for jobs that do not name one, or `null` for none.
     * @param alertUser - MJ user that owns the alert conversations, normally the bot's service account.
     * @param provider - Data provider to use. Defaults to the process default provider.
     */
    constructor(
        private readonly poster: Pick<TeamsAdapter, 'StartChannelThread'>,
        private readonly defaultChannelId: string | null,
        private readonly alertUser: UserInfo,
        private readonly provider?: IMetadataProvider & IRunViewProvider
    ) {}

    /** Starts watching for saved job runs. */
    public Start(): void {
        this.subscription ??= OnEntitySaved(JOB_RUNS_ENTITY, (event) => {
            const run = event.baseEntity as MJScheduledJobRunEntity;
            this.HandleRunSaved(run).catch((error) => LogError(`Teams: job alert for run ${run.ID} failed`, undefined, error));
        });
    }

    /** Stops watching for saved job runs. */
    public Stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }

    /**
     * Posts the run as an alert thread when it failed or timed out and has no alert yet.
     *
     * @param run - The saved job run.
     */
    public async HandleRunSaved(run: MJScheduledJobRunEntity): Promise<void> {
        if (!ALERT_STATUSES.has(run.Status) || this.inFlightRunIds.Has(run.ID)) {
            return;
        }
        this.inFlightRunIds.Add(run.ID);
        try {
            const jobRunsEntityId = this.md.EntityByName(JOB_RUNS_ENTITY)?.ID;
            if (!jobRunsEntityId) {
                throw new Error(`Entity ${JOB_RUNS_ENTITY} not found in metadata`);
            }
            const recordId = run.PrimaryKey.ToCompactURLSegment();
            const lookup = await this.lookUpRun(run, jobRunsEntityId, recordId);
            if (lookup.AlreadyAlerted) {
                return;
            }
            const channelId = this.resolveChannel(run.ScheduledJobID, lookup.AlertChannel);
            if (!channelId) {
                return;
            }
            const markdown = this.formatAlert(run, lookup.JobName);
            const thread = await this.poster.StartChannelThread(channelId, markdown);
            if (thread) {
                await this.saveAlertThread(run, lookup.JobName, thread, markdown, jobRunsEntityId, recordId);
            }
        } finally {
            this.inFlightRunIds.Delete(run.ID);
        }
    }

    private get md(): IMetadataProvider {
        return this.provider ?? Metadata.Provider;
    }

    /**
     * Returns the Teams channel for a run of the job: the job's own channel, else the default channel.
     * Logs a warning when the job names a channel that Teams cannot use.
     */
    private resolveChannel(jobId: string, alertChannel: MJScheduledJobEntity['AlertChannel']): string | null {
        const value = alertChannel?.trim();
        if (!value) {
            return this.defaultChannelId;
        }
        const channelId = TeamsJobAlerts.parseTeamsChannel(value);
        if (channelId) {
            return channelId;
        }
        const fallback = this.defaultChannelId ? 'the alert goes to the default alert channel' : 'the alert is not posted';
        LogWarning(`Teams: job ${jobId} has alert channel "${value}", which is not a Teams value (${TEAMS_CHANNEL_PREFIX}<channel id>), so ${fallback}`);
        return this.defaultChannelId;
    }

    /** Returns the channel ID of a `teams:<channel id>` value, or `null` when the value is not one. */
    private static parseTeamsChannel(value: string): string | null {
        if (value.slice(0, TEAMS_CHANNEL_PREFIX.length).toLowerCase() !== TEAMS_CHANNEL_PREFIX) {
            return null;
        }
        return value.slice(TEAMS_CHANNEL_PREFIX.length).trim() || null;
    }

    /**
     * Finds whether the run already has an alert conversation, and the name and alert channel of its
     * job (a saved run does not always carry the job name). Throws when the alert lookup fails.
     */
    private async lookUpRun(
        run: MJScheduledJobRunEntity,
        jobRunsEntityId: string,
        recordId: string
    ): Promise<{ AlreadyAlerted: boolean; JobName: string; AlertChannel: MJScheduledJobEntity['AlertChannel'] }> {
        type LookupRow = { ID: string; Name?: string | null; AlertChannel?: MJScheduledJobEntity['AlertChannel'] };
        const [alerts, jobs] = await new RunView(this.provider ?? null).RunViews<LookupRow>([
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `UserID='${EscapeSQLString(this.alertUser.ID)}' AND LinkedEntityID='${EscapeSQLString(jobRunsEntityId)}' ` +
                    `AND LinkedRecordID='${EscapeSQLString(recordId)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            {
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `ID='${EscapeSQLString(run.ScheduledJobID)}'`,
                Fields: ['ID', 'Name', 'AlertChannel'],
                ResultType: 'simple',
                MaxRows: 1,
            },
        ], this.alertUser);
        if (!alerts?.Success) {
            throw new Error(alerts?.ErrorMessage ?? 'Conversations lookup failed');
        }
        const job = jobs?.Success ? jobs.Results[0] : undefined;
        const jobName = run.ScheduledJob ?? job?.Name ?? run.ScheduledJobID;
        return { AlreadyAlerted: alerts.Results.length > 0, JobName: jobName, AlertChannel: job?.AlertChannel ?? null };
    }

    /** The alert text, in Markdown. */
    private formatAlert(run: MJScheduledJobRunEntity, jobName: string): string {
        const verb = run.Status === 'Timeout' ? 'timed out' : 'failed';
        const lines = [
            `**Scheduled job ${verb}:** ${jobName}`,
            '',
            `- Started: ${new Date(run.StartedAt).toISOString()}`,
            ...(run.CompletedAt ? [`- Ended: ${new Date(run.CompletedAt).toISOString()}`] : []),
            `- Job ID: ${run.ScheduledJobID}`,
            `- Run ID: ${run.ID}`,
        ];
        if (run.ErrorMessage) {
            lines.push('', `**Error:** ${this.truncate(run.ErrorMessage)}`);
        }
        lines.push('', 'Mention the bot in a reply to ask about this run.');
        return lines.join('\n');
    }

    private truncate(text: string): string {
        return text.length > TeamsJobAlerts.MAX_ERROR_LENGTH ? `${text.slice(0, TeamsJobAlerts.MAX_ERROR_LENGTH)}…` : text;
    }

    /** Saves the alert thread as a conversation of the alert user, linked to the run. */
    private async saveAlertThread(
        run: MJScheduledJobRunEntity,
        jobName: string,
        thread: TeamsChannelThread,
        markdown: string,
        jobRunsEntityId: string,
        recordId: string
    ): Promise<void> {
        const conversation = await this.md.GetEntityObject<MJConversationEntity>('MJ: Conversations', this.alertUser);
        conversation.Name = `Job alert: ${jobName}`;
        conversation.Description = markdown;
        conversation.UserID = this.alertUser.ID;
        conversation.Status = 'Available';
        conversation.ExternalID = thread.ThreadID;
        conversation.LinkedEntityID = jobRunsEntityId;
        conversation.LinkedRecordID = recordId;
        if (await conversation.Save()) {
            LogStatus(`Teams: posted the alert for job run ${run.ID} to thread ${thread.ThreadID}`);
        } else {
            LogError(`Teams: could not save the alert thread for job run ${run.ID}: ${conversation.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }
}
