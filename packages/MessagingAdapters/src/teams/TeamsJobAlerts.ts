/**
 * @module @memberjunction/messaging-adapters
 * @description Posts failed scheduled job runs to a Teams channel.
 */

import { BaseEntity, BaseEntityEvent, IMetadataProvider, IRunViewProvider, LogError, LogStatus, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { MJConversationEntity, MJScheduledJobRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, MJEventType, MJGlobal, UUIDSet } from '@memberjunction/global';
import { TeamsAdapter, TeamsChannelThread } from './TeamsAdapter.js';

const JOB_RUNS_ENTITY = 'MJ: Scheduled Job Runs';

/** Run statuses that are posted as alerts. */
const ALERT_STATUSES: ReadonlySet<MJScheduledJobRunEntity['Status']> = new Set<MJScheduledJobRunEntity['Status']>(['Failed', 'Timeout']);

/**
 * Posts each failed scheduled job run as a new thread in a Teams channel.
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
     * @param channelId - Teams channel for the alerts (`19:...@thread.tacv2`).
     * @param alertUser - MJ user that owns the alert conversations, normally the bot's service account.
     * @param provider - Data provider to use. Defaults to the process default provider.
     */
    constructor(
        private readonly poster: Pick<TeamsAdapter, 'StartChannelThread'>,
        private readonly channelId: string,
        private readonly alertUser: UserInfo,
        private readonly provider?: IMetadataProvider & IRunViewProvider
    ) {}

    /** Starts watching for saved job runs. */
    public Start(): void {
        this.subscription ??= MJGlobal.Instance.GetEventListener(false).subscribe((event) => {
            if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
                return;
            }
            const run = this.savedJobRun(event.args as BaseEntityEvent | undefined);
            if (run) {
                this.HandleRunSaved(run).catch((error) => LogError(`Teams: job alert for run ${run.ID} failed`, undefined, error));
            }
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
            const markdown = this.formatAlert(run, lookup.JobName);
            const thread = await this.poster.StartChannelThread(this.channelId, markdown);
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

    /** Returns the run from a save event of a job run, or `null` for any other event. */
    private savedJobRun(event: BaseEntityEvent | undefined): MJScheduledJobRunEntity | null {
        if (event?.type !== 'save' || !event.baseEntity) {
            return null;
        }
        const entityName = event.baseEntity.EntityInfo?.Name ?? event.entityName;
        return entityName?.trim().toLowerCase() === JOB_RUNS_ENTITY.toLowerCase()
            ? event.baseEntity as MJScheduledJobRunEntity
            : null;
    }

    /**
     * Finds whether the run already has an alert conversation, and the name of its job (a saved run
     * does not always carry the job name). Throws when the alert lookup fails.
     */
    private async lookUpRun(
        run: MJScheduledJobRunEntity,
        jobRunsEntityId: string,
        recordId: string
    ): Promise<{ AlreadyAlerted: boolean; JobName: string }> {
        const [alerts, jobs] = await new RunView(this.provider ?? null).RunViews<{ ID: string; Name?: string | null }>([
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
                Fields: ['ID', 'Name'],
                ResultType: 'simple',
                MaxRows: 1,
            },
        ], this.alertUser);
        if (!alerts?.Success) {
            throw new Error(alerts?.ErrorMessage ?? 'Conversations lookup failed');
        }
        const jobName = run.ScheduledJob ?? (jobs?.Success ? jobs.Results[0]?.Name : null) ?? run.ScheduledJobID;
        return { AlreadyAlerted: alerts.Results.length > 0, JobName: jobName };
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
