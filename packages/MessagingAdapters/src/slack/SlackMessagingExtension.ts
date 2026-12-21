/**
 * @module @memberjunction/messaging-adapters
 * @description Slack Server Extension — runs one Slack adapter per active Slack `MJ: Messaging Apps` record
 * and bridges NotificationEngine scoped channel notifications.
 */

import express, { Application, Request, Response, Router, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { RegisterClass, SanitizeForLog, UUIDsEqual } from '@memberjunction/global';
import { LogError, LogStatus, Metadata, type UserInfo } from '@memberjunction/core';
import { ReadSlackAppLogin, SLACK_PROVIDER_NAME, type FetchFunction } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NotificationEngine } from '@memberjunction/notifications';
import {
    BaseServerExtension,
    ServerExtensionConfig,
    ServerExtensionPhase,
    ExtensionInitResult,
    ExtensionHealthResult,
    ServerExtensionInitContext,
} from '@memberjunction/server-extensions-core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { GetAgentIcons } from '@memberjunction/teams-app-manifest';
import type { SlackAdapter } from './SlackAdapter.js';
import { MessagingAdapterSettings, WebhookRateLimitSettings } from '../base/types.js';
import { EngineMessagingAppSource, type MessagingAppSource } from '../base/messaging-app-source.js';
import { MessagingNotificationSender } from '../base/MessagingNotificationSender.js';
import { SlackAppHost, type SlackAppEntry, type SlackSlashReplyFunction } from './SlackAppHost.js';
import {
    AGENT_ICON_ROUTE_SEGMENT,
    AgentIconBaseURL,
    CreateAgentIconHandler,
    type AgentIconRouteDeps,
} from './slack-agent-icon-route.js';

function logValue(value: unknown): string {
    return SanitizeForLog(String(value));
}

/** Defaults for {@link WebhookRateLimitSettings}: generous, per IP, one-minute window. */
export const DEFAULT_SLACK_WEBHOOK_RATE_LIMIT: Required<WebhookRateLimitSettings> = { Enabled: true, WindowMs: 60_000, MaxRequests: 1200 };

/** Per-IP Slack webhook rate limiter. */
export function CreateSlackWebhookLimiter(settings?: WebhookRateLimitSettings): express.RequestHandler[] {
    const resolved = { ...DEFAULT_SLACK_WEBHOOK_RATE_LIMIT, ...(settings ?? {}) };
    if (!resolved.Enabled) {
        return [];
    }
    return [
        rateLimit({
            windowMs: resolved.WindowMs,
            limit: resolved.MaxRequests,
            standardHeaders: 'draft-7',
            legacyHeaders: false,
            handler: (_req: Request, res: Response) => {
                res.status(429).json({ error: 'Too many requests' });
            },
        }),
    ];
}

/**
 * Server Extension that hosts all active Slack `MJ: Messaging Apps` records and registers their webhook routes.
 */
@RegisterClass(BaseServerExtension, 'SlackMessagingExtension')
export class SlackMessagingExtension extends BaseServerExtension {
    /** Slack webhooks arrive unsigned from Slack servers; run in pre-auth phase. */
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    private host: SlackAppHost | null = null;
    private hostRouter: Router | null = null;
    private settings: MessagingAdapterSettings | null = null;
    private notificationSender: MessagingNotificationSender | null = null;
    private slashCommands: Record<string, string> = {};
    private iconBaseURL: string | null | undefined = undefined;

    /** Sends Slack Web API requests during optional env import. Tests may override. */
    protected SlackFetch: FetchFunction = (url, init) => fetch(url, init);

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
            const source = await this.CreateSlackAppSource(UserCache.Instance.GetSystemUser());
            try {
                await this.importDefaultAppIfNeeded(settings, source);
            } catch (error) {
                LogError('Slack: failed to import default app from startup settings; continuing with existing apps.', undefined, error);
            }
            this.host = new SlackAppHost({
                BaseSettings: settings,
                Source: source,
                OnMainAppChanged: (entry) => this.useMainApp(entry),
                OnSlashCommand: (entry, fields, reply) => this.handleSlashCommand(entry, fields, reply),
            });
            await this.host.Start();
            if (this.host.Apps.length === 0) {
                LogStatus('Slack: no Slack apps are configured. Add one in Explorer > Agent Relay > Slack.');
            }
            this.notificationSender = new MessagingNotificationSender(SLACK_PROVIDER_NAME, this.host);
            NotificationEngine.Instance.RegisterMessagingSender(this.notificationSender);
            return this.mountRoutes(app, config, settings);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Failed to initialize Slack extension: ${message}`);
            return { Success: false, Message: `Failed to initialize Slack extension: ${message}` };
        }
    }

    /** Creates and loads the Slack app source. Tests may override. */
    protected async CreateSlackAppSource(contextUser: UserInfo): Promise<MessagingAppSource> {
        const source = new EngineMessagingAppSource(SLACK_PROVIDER_NAME, contextUser, Metadata.Provider); // global-provider-ok: server extension startup
        await source.Load();
        return source;
    }

    private async importDefaultAppIfNeeded(settings: MessagingAdapterSettings, source: MessagingAppSource): Promise<void> {
        if (source.LoadApps().some((app) => app.IsDefault || app.RoutingMode === 'All Agents')) {
            return;
        }
        const isSocketMode = settings.ConnectionMode === 'socket';
        const botToken = (settings.BotToken ?? process.env.SLACK_BOT_TOKEN ?? '').trim();
        const signingSecret = (settings.SigningSecret ?? process.env.SLACK_SIGNING_SECRET ?? '').trim();
        const appToken = isSocketMode ? ((settings.AppToken ?? process.env.SLACK_APP_TOKEN ?? '').trim() || null) : null;
        if (!botToken) {
            return;
        }
        if (isSocketMode && !appToken) {
            return;
        }
        if (!isSocketMode && !signingSecret) {
            return;
        }
        const login = await ReadSlackAppLogin(botToken, this.SlackFetch);
        if (!login.Success) {
            LogError(`Slack: could not import startup app credentials: ${login.Message}`);
            return;
        }
        const credentials: Record<string, string> = { botToken };
        if (signingSecret) {
            credentials.signingSecret = signingSecret;
        }
        if (appToken) {
            credentials.appToken = appToken;
        }
        await source.SaveImportedDefaultApp({
            ExternalAppID: login.AppID,
            Login: credentials,
            Configuration: isSocketMode ? { SocketMode: true } : null,
        });
    }

    private detectUnconfigured(settings: MessagingAdapterSettings): string | null {
        const email = settings.ContextUserEmail?.trim();
        if (!email || email.toLowerCase() === 'your-service-account@company.com') {
            return 'ContextUserEmail not configured (set MJ_BOT_CONTEXT_USER_EMAIL or update mj.config.cjs)';
        }
        return null;
    }

    private mountRoutes(app: Application, config: ServerExtensionConfig, settings: MessagingAdapterSettings): ExtensionInitResult {
        const limiter = CreateSlackWebhookLimiter(settings.WebhookRateLimit);
        const iconRouter = Router();
        if (limiter.length > 0) {
            iconRouter.use(...limiter);
        }
        iconRouter.get('/:file', CreateAgentIconHandler(this.agentIconDeps()));
        app.use(config.RootPath + AGENT_ICON_ROUTE_SEGMENT, iconRouter);
        this.hostRouter = this.host!.CreateRouter(limiter);
        app.use(config.RootPath, (req: Request, res: Response, next: NextFunction) => this.serveHostRoutes(req, res, next));
        return {
            Success: true,
            Message: `Slack messaging extension loaded with ${this.host!.Apps.length} app(s)`,
            RegisteredRoutes: [
                `POST ${config.RootPath}`,
                `POST ${config.RootPath}/interact`,
                `POST ${config.RootPath}/slash`,
                `POST ${config.RootPath}/apps/:path`,
                `POST ${config.RootPath}/apps/:path/interact`,
                `GET ${config.RootPath}${AGENT_ICON_ROUTE_SEGMENT}/:agentID.png`,
            ],
            Service: this.host!.MainApp?.Adapter,
        };
    }

    private serveHostRoutes(req: Request, res: Response, next: NextFunction): void {
        if (this.hostRouter) {
            this.hostRouter(req, res, next);
        } else {
            res.status(404).send('Not Found');
        }
    }

    private useMainApp(entry: SlackAppEntry | null): void {
        this.slashCommands = entry ? this.buildSlashCommandMap(entry.Adapter, this.settings?.SlashCommands) : {};
        if (entry && this.iconBaseURL !== undefined) {
            void entry.Adapter.UseAgentIconRoute(this.iconBaseURL);
        }
    }

    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Slack messaging extension');
        this.hostRouter = null;
        if (this.notificationSender) {
            NotificationEngine.Instance.UnregisterMessagingSender(this.notificationSender.PlatformName);
            this.notificationSender = null;
        }
        await this.host?.Shutdown();
        this.host = null;
        this.settings = null;
        this.slashCommands = {};
    }

    /** Refreshes running Slack apps from `MessagingAppEngine`. */
    public async RefreshApps(): Promise<void> {
        await this.host?.Refresh();
    }

    async HealthCheck(): Promise<ExtensionHealthResult> {
        const slashCommands = Object.entries(this.slashCommands).map(([Command, AgentName]) => ({ Command, AgentName }));
        return {
            Healthy: this.host !== null,
            Name: 'SlackMessagingExtension',
            Details: { apps: this.host?.Status ?? [], SlashCommands: slashCommands },
        };
    }

    async OnAllExtensionsMounted(context: ServerExtensionInitContext): Promise<void> {
        this.iconBaseURL = AgentIconBaseURL(context.publicUrl, context.apiRootPath, context.config.RootPath);
        await this.host?.MainApp?.Adapter.UseAgentIconRoute(this.iconBaseURL);
    }

    private agentIconDeps(): AgentIconRouteDeps {
        return {
            FindActiveAgent: (agentID) => {
                const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID) && candidate.Status === 'Active');
                return agent ? { ID: agent.ID, Name: agent.Name ?? 'Agent', LogoURL: agent.LogoURL ?? null, IconClass: agent.IconClass ?? null } : null;
            },
            AccentColor: () => this.host?.MainApp?.Adapter.IconAccentColor() ?? null,
            GetIcons: (request) => GetAgentIcons(request),
        };
    }

    private async handleSlashCommand(entry: SlackAppEntry, fields: Record<string, string>, reply: SlackSlashReplyFunction): Promise<void> {
        const { command, text, user_id, user_name, channel_id } = fields;
        LogStatus(`Slack slash command: command=${logValue(command)}, text="${logValue(text)}", user=${logValue(user_id)}, channel=${logValue(channel_id)}`);

        // Look up the agent for this command. Keep immediate ephemeral acks neutral so
        // unmapped or unprivileged users cannot enumerate restricted agent names before
        // HandleMessage performs user mapping and per-user RBAC checks.
        const agentName = this.resolveSlashCommandAgent(command);
        if (!agentName) {
            await reply({ response_type: 'ephemeral', text: `Unknown command \`${command}\`.` });
            return;
        }
        await reply({ response_type: 'ephemeral', text: '_Working on your request..._' });
        this.processSlashCommandAsync(entry, command, agentName, text ?? '', user_id, user_name, channel_id).catch((error) => {
            LogError(`Error processing slash command for agent '${agentName}':`, undefined, error);
        });
    }

    private resolveSlashCommandAgent(command: string): string | null {
        if (this.slashCommands[command]) {
            return this.slashCommands[command];
        }
        const lowerCmd = command.toLowerCase();
        for (const [key, value] of Object.entries(this.slashCommands)) {
            if (key.toLowerCase() === lowerCmd) {
                return value;
            }
        }
        return null;
    }

    private buildSlashCommandMap(adapter: SlackAdapter, configuredCommands?: Record<string, string>): Record<string, string> {
        const autoCommands: Record<string, string> = {};
        for (const name of adapter.AvailableAgentNames) {
            const firstWord = name.split(/\s+/)[0].toLowerCase();
            const cmd = `/${firstWord}`;
            if (!autoCommands[cmd]) {
                autoCommands[cmd] = name;
            }
        }
        const merged = { ...autoCommands, ...(configuredCommands ?? {}) };
        LogStatus(`Slack slash commands: ${Object.keys(merged).length} available (${Object.keys(configuredCommands ?? {}).length} from config, ${Object.keys(autoCommands).length} auto-generated)`);
        return merged;
    }

    /**
     * Post a visible thread-root message for the slash command, then construct
     * an IncomingMessage with that thread's `ts` so all responses appear as replies.
     */
    private async processSlashCommandAsync(
        entry: SlackAppEntry,
        command: string,
        agentName: string,
        text: string,
        userId: string,
        userName: string,
        channelId: string,
    ): Promise<void> {
        const now = new Date();
        let threadRootTs: string | undefined;
        try {
            const displayText = text || '(invoked via slash command)';
            const result = await entry.InteractClient.chat.postMessage({
                channel: channelId,
                text: `*${command}* ${displayText}`,
                blocks: [
                    {
                        type: 'section',
                        text: { type: 'mrkdwn', text: `<@${userId}> used \`${command}\`\n>${displayText}` },
                    },
                ],
            });
            threadRootTs = result.ts ?? undefined;
        } catch (error) {
            LogError('Failed to post slash command thread root:', undefined, error);
        }

        const messageTs = threadRootTs ?? (now.getTime() / 1000).toFixed(6);
        const incomingMessage = {
            MessageID: messageTs,
            Text: text || '(invoked via slash command)',
            SenderID: userId,
            SenderName: userName ?? '',
            ChannelID: channelId,
            ThreadID: threadRootTs ?? null,
            IsDirectMessage: false,
            IsBotMention: true,
            MentionedAgentNames: [agentName],
            Timestamp: now,
            RawEvent: { type: 'slash_command', command: agentName, text },
        };
        entry.Adapter.HandleMessage(incomingMessage).catch((error) => {
            LogError(`Error handling slash command for agent '${agentName}':`, undefined, error);
        });
    }
}
