/**
 * @module @memberjunction/messaging-adapters
 * @description Microsoft Teams Server Extension — runs one Bot Framework adapter for each Teams
 * bot record and sends each webhook request to its bot.
 *
 * This is the entry point for Teams integration. It extends `BaseServerExtension`
 * to plug into MJServer's extension framework.
 *
 * ## Routes
 *
 * - `POST {RootPath}`: the main bot (no agent). It also sends the DM notifications and job alerts.
 * - `POST {RootPath}/:bot`: the agent bot with that path.
 * - An unknown or disabled path gets 404.
 *
 * ## Bots
 *
 * The bot logins are `MJ: Messaging Bots` records with an Azure Service Principal credential.
 * Add them in Explorer > Communication > Chat Apps. On the first start, when no main bot record
 * exists, the extension saves one from `MicrosoftAppId`, `MicrosoftAppPassword` and
 * `MicrosoftAppTenantId` (or `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD` and
 * `MICROSOFT_APP_TENANT_ID`).
 *
 * ## Configuration
 *
 * ```javascript
 * // mj.config.cjs
 * serverExtensions: [{
 *     Enabled: true,
 *     DriverClass: 'TeamsMessagingExtension',
 *     RootPath: '/webhook/teams',
 *     Settings: {
 *         DefaultAgentName: 'Sage',
 *         ContextUserEmail: 'bot@company.com',
 *         MaxThreadMessages: 50,
 *         StreamingUpdateIntervalMs: 2000,
 *     }
 * }]
 * ```
 */

import express, { Application, type Request, type Response } from 'express';
import { RegisterClass, SanitizeForLog } from '@memberjunction/global';
import { LogError, LogStatus, Metadata, type UserInfo } from '@memberjunction/core';
import { Activity, TurnContext, ActivityTypes } from 'botbuilder';
import {
    BaseServerExtension,
    ServerExtensionConfig,
    ServerExtensionPhase,
    ExtensionInitResult,
    ExtensionHealthResult
} from '@memberjunction/server-extensions-core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NotificationEngine } from '@memberjunction/notifications';
import { TeamsAdapter } from './TeamsAdapter.js';
import { IsFileOfferClick } from './teams-file-consent.js';
import { TeamsJobAlerts } from './TeamsJobAlerts.js';
import { TeamsNotificationSender } from './TeamsNotificationSender.js';
import { MessagingAdapterSettings } from '../base/types.js';
import { TeamsBotHost, type TeamsBotEntry, type TeamsBotSources } from './TeamsBotHost.js';
import { ImportMainBotOnce } from './teams-bot-import.js';
import { EngineTeamsBotSources } from './teams-bot-sources.js';
import type { EnvBotValues } from './teams-bot-settings.js';

/** The main bot app ID, secret, tenant and app type from the environment. */
function readEnvBotValues(): EnvBotValues {
    return {
        MICROSOFT_APP_ID: process.env.MICROSOFT_APP_ID,
        MICROSOFT_APP_PASSWORD: process.env.MICROSOFT_APP_PASSWORD,
        MICROSOFT_APP_TENANT_ID: process.env.MICROSOFT_APP_TENANT_ID,
        MICROSOFT_APP_TYPE: process.env.MICROSOFT_APP_TYPE,
    };
}

/**
 * Server Extension that runs the Teams bots and registers their webhook routes.
 *
 * Each bot has its own Bot Framework `CloudAdapter`, which validates the JWT of each request,
 * and its own `TeamsAdapter`.
 *
 * @example
 * ```typescript
 * // Auto-discovered by MJServer when package is imported and config is present
 * // No manual instantiation needed — just add to mj.config.cjs
 * ```
 */
@RegisterClass(BaseServerExtension, 'TeamsMessagingExtension')
export class TeamsMessagingExtension extends BaseServerExtension {
    /** Teams Bot Framework webhooks arrive pre-authenticated via JWT; run in pre-auth phase. */
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    /** The running bots. */
    private host: TeamsBotHost | null = null;

    /** The extension settings from mj.config.cjs. */
    private settings: MessagingAdapterSettings | null = null;

    /** Posts failed scheduled job runs to Teams channels. Set while the extension runs and the alert user exists. */
    private jobAlerts: TeamsJobAlerts | null = null;

    /** Sends notifications on the Messaging channel as Teams DMs, while registered with the notification engine. */
    private notificationSender: TeamsNotificationSender | null = null;

    /**
     * Initialize the Teams extension.
     *
     * Saves the main bot from the app ID and secret settings once, starts one adapter for each
     * active bot record, and registers the main bot route and the agent bot route.
     */
    async Initialize(app: Application, config: ServerExtensionConfig): Promise<ExtensionInitResult> {
        try {
            const settings = config.Settings as unknown as MessagingAdapterSettings;
            if (!settings.ExplorerBaseURL && process.env.MJ_EXPLORER_BASE_URL) {
                settings.ExplorerBaseURL = process.env.MJ_EXPLORER_BASE_URL;
            }
            const skipReason = this.detectUnconfigured(settings);
            if (skipReason) {
                return { Success: false, Skipped: true, Message: skipReason };
            }
            this.settings = settings;
            const sources = await this.CreateTeamsBotSources(UserCache.Instance.GetSystemUser());
            const fallback = await ImportMainBotOnce(settings, readEnvBotValues(), sources);
            this.host = new TeamsBotHost({ BaseSettings: settings, Sources: sources, FallbackMainLogin: fallback, OnMainBotChanged: (entry) => this.useMainBot(entry) });
            await this.host.Start();
            if (this.host.Bots.length === 0) {
                LogStatus('Teams: no Teams bots are set up. Add one in Explorer > Communication > Chat Apps.');
            }
            const handler = (req: Request, res: Response) => this.handleRequest(req, res);
            app.post(config.RootPath, express.json(), handler);
            app.post(`${config.RootPath}/:bot`, express.json(), handler);
            return {
                Success: true,
                Message: `Teams messaging extension loaded with ${this.host.Bots.length} bot(s)`,
                RegisteredRoutes: [`POST ${config.RootPath}`, `POST ${config.RootPath}/:bot`],
                Service: this.host.MainBot?.Adapter,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Failed to initialize Teams extension: ${message}`);
            return { Success: false, Message: `Failed to initialize Teams extension: ${message}` };
        }
    }

    /** The bot records, logins and changes. Tests override it. */
    protected async CreateTeamsBotSources(contextUser: UserInfo): Promise<TeamsBotSources> {
        const sources = new EngineTeamsBotSources(contextUser, Metadata.Provider); // global-provider-ok: server extensions start once per process, before any request provider exists
        await sources.Load();
        return sources;
    }

    /** Sends the request to the bot of its path, or answers 404 when no running bot has the path. */
    private async handleRequest(req: Request, res: Response): Promise<void> {
        const path = typeof req.params?.bot === 'string' ? req.params.bot : null;
        const entry = this.host?.Find(path);
        if (!entry) {
            res.status(404).send('Not Found');
            return;
        }
        try {
            await entry.CloudAdapter.process(req, res, (turnContext: TurnContext) => this.handleTurn(entry.Adapter, turnContext));
        } catch (error) {
            LogError('Error processing Teams webhook:', undefined, error);
            if (!res.headersSent) {
                res.status(500).send('Internal Server Error');
            }
        }
    }

    /** Handles one Bot Framework activity with the adapter of the bot that received it. */
    private async handleTurn(adapter: TeamsAdapter, turnContext: TurnContext): Promise<void> {
        if (adapter.IsFromRefusedTenant(turnContext.activity)) {
            LogStatus(`Teams: refused an activity from tenant ${SanitizeForLog(turnContext.activity.conversation?.tenantId ?? 'unknown')}`);
            return;
        }
        const activityValue = turnContext.activity.value as Record<string, unknown> | null;
        const isFormSubmit = activityValue != null &&
            activityValue['action'] === 'mj:form_submit';

        if (isFormSubmit) {
            // Action.Submit from an Adaptive Card form.
            // Web Chat sends this as a Message; real Teams sends
            // an Invoke. Handle both here, then send InvokeResponse
            // if this was an invoke activity.
            await adapter.HandleFormSubmit(turnContext);
            if (turnContext.activity.type === ActivityTypes.Invoke) {
                await turnContext.sendActivity({
                    type: ActivityTypes.InvokeResponse,
                    value: { status: 200 },
                } as Partial<Activity>);
            }
        } else if (IsFileOfferClick(activityValue)) {
            // A click on a file button of a reply card.
            await adapter.HandleFileOfferClick(turnContext);
            if (turnContext.activity.type === ActivityTypes.Invoke) {
                await turnContext.sendActivity({ type: ActivityTypes.InvokeResponse, value: { status: 200 } } as Partial<Activity>);
            }
        } else if (this.isFileConsent(turnContext.activity)) {
            await adapter.HandleFileConsent(turnContext);
            await turnContext.sendActivity({ type: ActivityTypes.InvokeResponse, value: { status: 200 } } as Partial<Activity>);
        } else if (turnContext.activity.type === ActivityTypes.Message) {
            await adapter.RememberConversation(turnContext);
            const incomingMessage = adapter.MapTeamsActivity(turnContext);
            await adapter.HandleMessage(incomingMessage);
        } else if (this.isAppInstall(turnContext.activity)) {
            await adapter.RememberConversation(turnContext);
        } else if (this.isAppRemove(turnContext.activity)) {
            await adapter.ForgetConversation(turnContext);
        }
    }

    /** True for the invoke Teams sends when a user clicks Allow or Decline on a file consent card. */
    private isFileConsent(activity: Activity): boolean {
        return activity.type === ActivityTypes.Invoke && activity.name === 'fileConsent/invoke';
    }

    /** True for the `installationUpdate` Teams sends when a user adds or upgrades the app. */
    private isAppInstall(activity: Activity): boolean {
        return activity.type === ActivityTypes.InstallationUpdate
            && (activity.action === 'add' || activity.action === 'add-upgrade');
    }

    /** True for the `installationUpdate` Teams sends when a user removes the app. */
    private isAppRemove(activity: Activity): boolean {
        return activity.type === ActivityTypes.InstallationUpdate
            && (activity.action === 'remove' || activity.action === 'remove-upgrade');
    }

    /**
     * Return a reason string if the extension is enabled but not actually configured
     * (placeholder context email). Returning a non-null value causes `Initialize()` to skip
     * silently rather than throw a misleading error.
     */
    private detectUnconfigured(settings: MessagingAdapterSettings): string | null {
        const email = settings.ContextUserEmail?.trim();
        if (!email || email.toLowerCase() === 'your-service-account@company.com') {
            return 'ContextUserEmail not configured (set MJ_BOT_CONTEXT_USER_EMAIL or update mj.config.cjs)';
        }
        return null;
    }

    /**
     * Shut down the Teams extension. Stops the bots, the DM sender and the job alerts.
     */
    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Teams messaging extension');
        this.host?.Stop();
        this.stopMainBotServices();
        this.host = null;
        this.settings = null;
    }

    /** Moves the DM sender and the job alerts to the new main bot, or stops them when there is none. */
    private useMainBot(entry: TeamsBotEntry | null): void {
        this.stopMainBotServices();
        if (!entry || !this.settings) {
            return;
        }
        this.startJobAlerts(this.settings, entry.Adapter);
        this.registerNotificationSender(entry.Adapter);
    }

    /** Stops the job alerts and removes Teams from the Messaging notification channel. */
    private stopMainBotServices(): void {
        this.jobAlerts?.Stop();
        this.jobAlerts = null;
        if (this.notificationSender) {
            NotificationEngine.Instance.UnregisterMessagingSender(this.notificationSender.PlatformName);
            this.notificationSender = null;
        }
    }

    /**
     * Starts posting failed scheduled job runs. A run goes to the channel its job names, else to
     * `JobAlertChannelID`. Without either, the run is not posted.
     */
    private startJobAlerts(settings: MessagingAdapterSettings, adapter: TeamsAdapter): void {
        const alertUser = UserCache.Instance.UserByEmail(settings.ContextUserEmail);
        if (!alertUser) {
            LogError('Teams: job alerts are off: no MJ user has the ContextUserEmail address');
            return;
        }
        const defaultChannelId = settings.JobAlertChannelID?.trim() || null;
        this.jobAlerts = new TeamsJobAlerts(adapter, defaultChannelId, alertUser);
        this.jobAlerts.Start();
        LogStatus(defaultChannelId
            ? `Teams: posting failed scheduled job runs to the channel of each job, else to channel ${defaultChannelId}`
            : 'Teams: posting failed scheduled job runs to the channel of each job that names one');
    }

    /** Adds Teams as a chat app of the Messaging notification channel. */
    private registerNotificationSender(adapter: TeamsAdapter): void {
        this.notificationSender = new TeamsNotificationSender(adapter);
        NotificationEngine.Instance.RegisterMessagingSender(this.notificationSender);
        LogStatus('Teams: sending notifications on the Messaging channel as Teams DMs');
    }

    /** Loads the current bot records now and resolves when the bots are up to date. Does nothing when the extension is not running. */
    public async RefreshBots(): Promise<void> {
        await this.host?.Refresh();
    }

    /**
     * Health check for the Teams extension. Lists each bot and its state.
     */
    async HealthCheck(): Promise<ExtensionHealthResult> {
        const bots = this.host?.Status ?? [];
        return { Healthy: this.host !== null, Name: 'TeamsMessagingExtension', Details: { bots } };
    }
}
