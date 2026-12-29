/**
 * @module @memberjunction/messaging-adapters
 * @description Microsoft Teams Server Extension — runs one Bot Framework adapter per active Teams
 * `MJ: Messaging Apps` record and bridges NotificationEngine DMs and scoped channel notifications.
 */

import express, { Application, type Request, type Response } from 'express';
import { RegisterClass, SanitizeForLog } from '@memberjunction/global';
import { LogError, LogStatus, Metadata, type UserInfo } from '@memberjunction/core';
import { TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import { Activity, TurnContext, ActivityTypes } from 'botbuilder';
import {
    BaseServerExtension,
    ServerExtensionConfig,
    ServerExtensionPhase,
    ExtensionInitResult,
    ExtensionHealthResult,
} from '@memberjunction/server-extensions-core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NotificationEngine } from '@memberjunction/notifications';
import { TeamsAdapter } from './TeamsAdapter.js';
import { IsFileOfferClick } from './teams-file-consent.js';
import { MessagingAdapterSettings } from '../base/types.js';
import { EngineMessagingAppSource, type MessagingAppSource } from '../base/messaging-app-source.js';
import { MessagingNotificationSender } from '../base/MessagingNotificationSender.js';
import { FindActiveMessagingAppIDsForUser } from './TeamsConversationReferenceStore.js';
import { TeamsAppHost } from './TeamsAppHost.js';
import { ReadEnvTeamsLogin, type EnvTeamsValues } from './teams-app-settings.js';

function readEnvTeamsValues(): EnvTeamsValues {
    return {
        MICROSOFT_APP_ID: process.env.MICROSOFT_APP_ID,
        MICROSOFT_APP_PASSWORD: process.env.MICROSOFT_APP_PASSWORD,
        MICROSOFT_APP_TENANT_ID: process.env.MICROSOFT_APP_TENANT_ID,
        MICROSOFT_APP_TYPE: process.env.MICROSOFT_APP_TYPE,
    };
}

/**
 * Server Extension that hosts all active Teams `MJ: Messaging Apps` records and registers their webhook routes.
 */
@RegisterClass(BaseServerExtension, 'TeamsMessagingExtension')
export class TeamsMessagingExtension extends BaseServerExtension {
    /** Teams webhooks carry Bot Framework JWTs; run in pre-auth phase. */
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    private host: TeamsAppHost | null = null;
    private notificationSender: MessagingNotificationSender | null = null;

    async Initialize(app: Application, config: ServerExtensionConfig): Promise<ExtensionInitResult> {
        try {
            const settings = config.Settings as unknown as MessagingAdapterSettings;
            if (!settings.ExplorerBaseURL && process.env.MJ_EXPLORER_BASE_URL) {
                settings.ExplorerBaseURL = process.env.MJ_EXPLORER_BASE_URL;
            }
            const appTenantId = settings.MicrosoftAppTenantId ?? process.env.MICROSOFT_APP_TENANT_ID ?? '';
            if (appTenantId && !settings.MicrosoftAppTenantId) {
                settings.MicrosoftAppTenantId = appTenantId;
            }
            const skipReason = this.detectUnconfigured(settings);
            if (skipReason) {
                return { Success: false, Skipped: true, Message: skipReason };
            }
            const systemUser = UserCache.Instance.GetSystemUser();
            const source = await this.CreateTeamsAppSource(systemUser);
            try {
                await this.importDefaultAppIfNeeded(settings, source);
            } catch (error) {
                LogError('Teams: failed to import default app from startup settings; continuing with existing apps.', undefined, error);
            }
            this.host = new TeamsAppHost({ BaseSettings: settings, Source: source, SystemUser: systemUser });
            await this.host.Start();
            if (this.host.Apps.length === 0) {
                LogStatus('Teams: no Teams apps are configured. Add one in Explorer > Agent Relay > Microsoft Teams.');
            }
            this.notificationSender = new MessagingNotificationSender(TEAMS_PROVIDER_NAME, this.host, {
                FindActiveAppIDsForUser: (user) => FindActiveMessagingAppIDsForUser(user, systemUser),
            });
            NotificationEngine.Instance.RegisterMessagingSender(this.notificationSender);

            const handler = (req: Request, res: Response) => this.handleRequest(req, res);
            app.post(config.RootPath, express.json(), handler);
            app.post(`${config.RootPath}/:app`, express.json(), handler);
            return {
                Success: true,
                Message: `Teams messaging extension loaded with ${this.host.Apps.length} app(s)`,
                RegisteredRoutes: [`POST ${config.RootPath}`, `POST ${config.RootPath}/:app`],
                Service: this.host.MainApp?.Adapter,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Failed to initialize Teams extension: ${message}`);
            return { Success: false, Message: `Failed to initialize Teams extension: ${message}` };
        }
    }

    /** Creates and loads the Teams app source. Tests may override. */
    protected async CreateTeamsAppSource(contextUser: UserInfo): Promise<MessagingAppSource> {
        const source = new EngineMessagingAppSource(TEAMS_PROVIDER_NAME, contextUser, Metadata.Provider); // global-provider-ok: server extension startup
        await source.Load();
        return source;
    }

    private async importDefaultAppIfNeeded(settings: MessagingAdapterSettings, source: MessagingAppSource): Promise<void> {
        if (source.LoadApps().some((app) => app.IsDefault || app.RoutingMode === 'All Agents')) {
            return;
        }
        const envLogin = ReadEnvTeamsLogin(settings, readEnvTeamsValues());
        if (!envLogin) {
            return;
        }
        await source.SaveImportedDefaultApp({
            ExternalAppID: envLogin.ExternalAppID,
            Login: {
                tenantId: envLogin.TenantID,
                clientId: envLogin.ExternalAppID,
                clientSecret: envLogin.Secret,
            },
        });
    }

    private async handleRequest(req: Request, res: Response): Promise<void> {
        const path = typeof req.params?.app === 'string' ? req.params.app : null;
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

    private async handleTurn(adapter: TeamsAdapter, turnContext: TurnContext): Promise<void> {
        if (adapter.IsFromRefusedTenant(turnContext.activity)) {
            LogStatus(`Teams: refused an activity from tenant ${SanitizeForLog(turnContext.activity.conversation?.tenantId ?? 'unknown')}`);
            return;
        }
        const activityValue = turnContext.activity.value as Record<string, unknown> | null;
        const isFormSubmit = activityValue != null && activityValue['action'] === 'mj:form_submit';

        if (isFormSubmit) {
            await adapter.HandleFormSubmit(turnContext);
            if (turnContext.activity.type === ActivityTypes.Invoke) {
                await turnContext.sendActivity({ type: ActivityTypes.InvokeResponse, value: { status: 200 } } as Partial<Activity>);
            }
        } else if (IsFileOfferClick(activityValue)) {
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

    private isFileConsent(activity: Activity): boolean {
        return activity.channelId === 'msteams'
            && activity.type === ActivityTypes.Invoke
            && activity.name === 'fileConsent/invoke';
    }

    private isAppInstall(activity: Activity): boolean {
        return activity.type === ActivityTypes.InstallationUpdate && (activity.action === 'add' || activity.action === 'add-upgrade');
    }

    private isAppRemove(activity: Activity): boolean {
        return activity.type === ActivityTypes.InstallationUpdate && (activity.action === 'remove' || activity.action === 'remove-upgrade');
    }

    private detectUnconfigured(settings: MessagingAdapterSettings): string | null {
        const email = settings.ContextUserEmail?.trim();
        if (!email || email.toLowerCase() === 'your-service-account@company.com') {
            return 'ContextUserEmail not configured (set MJ_BOT_CONTEXT_USER_EMAIL or update mj.config.cjs)';
        }
        return null;
    }

    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Teams messaging extension');
        this.host?.Stop();
        if (this.notificationSender) {
            NotificationEngine.Instance.UnregisterMessagingSender(this.notificationSender.PlatformName);
            this.notificationSender = null;
        }
        this.host = null;
    }

    /** Refreshes running Teams apps from `MessagingAppEngine`. */
    public async RefreshApps(): Promise<void> {
        await this.host?.Refresh();
    }

    async HealthCheck(): Promise<ExtensionHealthResult> {
        const apps = this.host?.Status ?? [];
        const tenantConfigured = this.host?.Apps.some((a) => a.Adapter.HasConfiguredTenants) ?? false;
        return { Healthy: this.host !== null, Name: 'TeamsMessagingExtension', Details: { apps, tenantConfigured } };
    }
}
