/**
 * @module @memberjunction/messaging-adapters
 * @description Microsoft Teams Server Extension — registers Bot Framework webhook
 * route and delegates to TeamsAdapter.
 *
 * This is the entry point for Teams integration. It extends `BaseServerExtension`
 * to plug into MJServer's extension framework, registering a POST webhook endpoint
 * that receives Bot Framework activities.
 *
 * ## Azure Bot Setup
 *
 * 1. Register a bot in the Azure Bot Service
 * 2. Set the messaging endpoint to `{your-server}/webhook/teams`
 * 3. Note the Microsoft App ID and Password
 * 4. Create a Teams app manifest pointing to the bot registration
 * 5. Install the app in your Teams organization
 * 6. Configure the App ID and Password in `mj.config.cjs`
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
 *         MicrosoftAppId: process.env.MICROSOFT_APP_ID,
 *         MicrosoftAppPassword: process.env.MICROSOFT_APP_PASSWORD,
 *         MaxThreadMessages: 50,
 *         StreamingUpdateIntervalMs: 2000,
 *     }
 * }]
 * ```
 */

import express, { Application } from 'express';
import { RegisterClass, SanitizeForLog } from '@memberjunction/global';
import { LogError, LogStatus } from '@memberjunction/core';
import {
    Activity,
    CloudAdapter,
    ConfigurationBotFrameworkAuthentication,
    TurnContext,
    ActivityTypes,
} from 'botbuilder';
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

/**
 * Server Extension that registers the Bot Framework webhook route and delegates
 * message handling to the `TeamsAdapter`.
 *
 * Uses the Bot Framework SDK's `CloudAdapter` for authentication and activity
 * processing, which handles JWT token validation automatically.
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

    /** The Teams adapter handling message processing. */
    private adapter: TeamsAdapter | null = null;

    /** The Bot Framework cloud adapter for JWT validation and activity processing. */
    private cloudAdapterInstance: CloudAdapter | null = null;

    /** Posts failed scheduled job runs to Teams channels. Set while the extension runs and the alert user exists. */
    private jobAlerts: TeamsJobAlerts | null = null;

    /** Sends notifications on the Messaging channel as Teams DMs, while registered with the notification engine. */
    private notificationSender: TeamsNotificationSender | null = null;

    /**
     * Initialize the Teams extension.
     *
     * Creates the Bot Framework `CloudAdapter` for authentication,
     * initializes the `TeamsAdapter`, and registers the webhook route.
     */
    async Initialize(app: Application, config: ServerExtensionConfig): Promise<ExtensionInitResult> {
        try {
            const settings = config.Settings as unknown as MessagingAdapterSettings;
            if (!settings.ExplorerBaseURL && process.env.MJ_EXPLORER_BASE_URL) {
                settings.ExplorerBaseURL = process.env.MJ_EXPLORER_BASE_URL;
            }

            const appId = settings.MicrosoftAppId ?? process.env.MICROSOFT_APP_ID ?? '';
            const appPassword = settings.MicrosoftAppPassword ?? process.env.MICROSOFT_APP_PASSWORD ?? '';
            const appTenantId = settings.MicrosoftAppTenantId ?? process.env.MICROSOFT_APP_TENANT_ID ?? '';
            const appType = settings.MicrosoftAppType ?? process.env.MICROSOFT_APP_TYPE ?? (appTenantId ? 'SingleTenant' : 'MultiTenant');

            // Pre-flight: skip silently if the extension is enabled but not actually
            // configured. This is the common case for users who haven't set up an Azure
            // Bot yet — emit a quiet status, not a noisy error.
            const skipReason = this.detectUnconfigured(settings, appId, appPassword);
            if (skipReason) {
                return { Success: false, Skipped: true, Message: skipReason };
            }

            // Create Bot Framework authentication
            const botFrameworkAuth = new ConfigurationBotFrameworkAuthentication({
                MicrosoftAppId: appId,
                MicrosoftAppPassword: appPassword,
                MicrosoftAppType: appType,
                MicrosoftAppTenantId: appTenantId,
            });

            this.cloudAdapterInstance = new CloudAdapter(botFrameworkAuth);

            // Set up error handler for the cloud adapter
            this.cloudAdapterInstance.onTurnError = async (context: TurnContext, error: Error) => {
                LogError(`Teams Bot Framework error: ${error.message}`, undefined, error);
                await context.sendActivity('Sorry, an error occurred processing your message.');
            };

            // Create and initialize the Teams adapter
            this.adapter = new TeamsAdapter(settings, { BotAdapter: this.cloudAdapterInstance });
            await this.adapter.Initialize();
            this.startJobAlerts(settings, this.adapter);
            this.registerNotificationSender(this.adapter);

            // Register the Bot Framework webhook route
            const adapter = this.adapter;
            const cloudAdapter = this.cloudAdapterInstance;

            app.post(config.RootPath, express.json(), async (req, res) => {
                try {
                    await cloudAdapter.process(req, res, async (turnContext: TurnContext) => {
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
                                } as Partial<import('botbuilder').Activity>);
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
                    });
                } catch (error) {
                    LogError('Error processing Teams webhook:', undefined, error);
                    if (!res.headersSent) {
                        res.status(500).send('Internal Server Error');
                    }
                }
            });

            return {
                Success: true,
                Message: `Teams messaging extension loaded for agent ${settings.DefaultAgentName}`,
                RegisteredRoutes: [`POST ${config.RootPath}`],
                Service: this.adapter ?? undefined
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                Message: `Failed to initialize Teams extension: ${message}`
            };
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
     * (placeholder context email, missing app credentials). Returning a non-null value
     * causes `Initialize()` to skip silently rather than throw a misleading error.
     */
    private detectUnconfigured(
        settings: MessagingAdapterSettings,
        appId: string,
        appPassword: string
    ): string | null {
        const email = settings.ContextUserEmail?.trim();
        if (!email || email.toLowerCase() === 'your-service-account@company.com') {
            return 'ContextUserEmail not configured (set MJ_BOT_CONTEXT_USER_EMAIL or update mj.config.cjs)';
        }

        if (!appId) {
            return 'MicrosoftAppId not configured (set MICROSOFT_APP_ID)';
        }
        if (!appPassword) {
            return 'MicrosoftAppPassword not configured (set MICROSOFT_APP_PASSWORD)';
        }

        return null;
    }

    /**
     * Shut down the Teams extension. Releases the adapter and cloud adapter.
     */
    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Teams messaging extension');
        this.jobAlerts?.Stop();
        this.jobAlerts = null;
        if (this.notificationSender) {
            NotificationEngine.Instance.UnregisterMessagingSender(this.notificationSender.PlatformName);
            this.notificationSender = null;
        }
        this.adapter = null;
        this.cloudAdapterInstance = null;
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

    /**
     * Health check for the Teams extension.
     * Reports whether the adapter and cloud adapter are initialized.
     */
    async HealthCheck(): Promise<ExtensionHealthResult> {
        return {
            Healthy: this.adapter !== null && this.cloudAdapterInstance !== null,
            Name: 'TeamsMessagingExtension',
            Details: {
                adapterInitialized: this.adapter !== null,
                cloudAdapterInitialized: this.cloudAdapterInstance !== null
            }
        };
    }
}
