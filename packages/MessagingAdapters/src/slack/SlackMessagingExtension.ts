/**
 * @module @memberjunction/messaging-adapters
 * @description Slack Server Extension — runs one Slack adapter for each Slack app record and sends each request to its app.
 *
 * ## Routes
 *
 * - `POST {RootPath}`, `POST {RootPath}/interact`, `POST {RootPath}/slash`: the All agents app (no agent).
 * - `POST {RootPath}/apps/:path`, `POST {RootPath}/apps/:path/interact`: the agent app with that path.
 * - `GET {RootPath}/agent-icons/:agentID.png`: the public agent icons.
 * - Each request is checked with the signing secret of its app. A `url_verification` request for a
 *   path with no running app gets its challenge back; other requests for that path get 404.
 * - An app with Socket Mode connects its own Socket Mode client and uses no route.
 *
 * ## Apps
 *
 * The app logins are `MJ: Messaging Bots` records with a Slack App credential. On the first start,
 * when no All agents app record exists, the extension saves one from `BotToken`, `SigningSecret`
 * and `AppToken` (or `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` and `SLACK_APP_TOKEN`).
 *
 * ## Configuration
 *
 * ```javascript
 * // mj.config.cjs
 * serverExtensions: [{
 *     Enabled: true,
 *     DriverClass: 'SlackMessagingExtension',
 *     RootPath: '/webhook/slack',
 *     Settings: {
 *         DefaultAgentName: 'Sage',
 *         ContextUserEmail: 'bot@company.com',
 *         MaxThreadMessages: 50,
 *         StreamingUpdateIntervalMs: 1500,
 *     }
 * }]
 * ```
 */

import express, { Application, Request, Response, Router, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { RegisterClass, SanitizeForLog, UUIDsEqual } from '@memberjunction/global';
import { LogError, LogStatus, Metadata, type UserInfo } from '@memberjunction/core';
import type { FetchFunction } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    BaseServerExtension,
    ServerExtensionConfig,
    ServerExtensionPhase,
    ExtensionInitResult,
    ExtensionHealthResult,
    ServerExtensionInitContext
} from '@memberjunction/server-extensions-core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { GetAgentIcons } from '@memberjunction/teams-app-manifest';
import type { SlackAdapter } from './SlackAdapter.js';
import { MessagingAdapterSettings, WebhookRateLimitSettings } from '../base/types.js';
import { SlackAppHost, type SlackAppEntry, type SlackAppSources, type SlackSlashReplyFunction } from './SlackAppHost.js';
import { EngineSlackAppSources } from './slack-app-sources.js';
import { ImportMainSlackAppOnce, type EnvSlackValues } from './slack-app-import.js';
import {
    AGENT_ICON_ROUTE_SEGMENT,
    AgentIconBaseURL,
    CreateAgentIconHandler,
    type AgentIconRouteDeps,
} from './slack-agent-icon-route.js';

/** Returns a request-supplied value as one length-capped line for a log message. */
function logValue(value: unknown): string {
    return SanitizeForLog(String(value));
}

/** The All agents app login from the environment. */
function readEnvSlackValues(): EnvSlackValues {
    return {
        SLACK_BOT_TOKEN: process.env.SLACK_BOT_TOKEN,
        SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
        SLACK_APP_TOKEN: process.env.SLACK_APP_TOKEN,
    };
}

/** Defaults for {@link WebhookRateLimitSettings}: generous, per IP, one-minute window. */
export const DEFAULT_SLACK_WEBHOOK_RATE_LIMIT: Required<WebhookRateLimitSettings> = { Enabled: true, WindowMs: 60_000, MaxRequests: 1200 };

/**
 * The Slack webhook limiter as a list to spread into `router.use`: one `express-rate-limit`
 * handler, or none when disabled. Over the limit the route answers 429 (Slack retries).
 */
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
 * Server Extension that runs the Slack apps and registers their webhook routes.
 *
 * @example
 * ```typescript
 * // Auto-discovered by MJServer when package is imported and config is present
 * // No manual instantiation needed — just add to mj.config.cjs
 * ```
 */
@RegisterClass(BaseServerExtension, 'SlackMessagingExtension')
export class SlackMessagingExtension extends BaseServerExtension {
    /** Slack webhooks arrive unsigned from Slack servers; run in pre-auth phase. */
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    /** The running apps. */
    private host: SlackAppHost | null = null;

    /** The routes of the running apps. Null after shutdown, so the mounted routes answer 404. */
    private hostRouter: Router | null = null;

    /** The extension settings from mj.config.cjs. */
    private settings: MessagingAdapterSettings | null = null;

    /** Slash command → agent name map of the All agents app. */
    private slashCommands: Record<string, string> = {};

    /** The public URL of the agent icon route, null when there is none, or undefined before all extensions are mounted. */
    private iconBaseURL: string | null | undefined = undefined;

    /** Sends the Slack Web API requests of the import. Tests override it. */
    protected SlackFetch: FetchFunction = (url, init) => fetch(url, init);

    /**
     * Initialize the Slack extension.
     *
     * Saves the All agents app from the bot token settings once, starts one adapter for each
     * active Slack app record, and registers the routes.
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
            const sources = await this.CreateSlackAppSources(UserCache.Instance.GetSystemUser());
            await ImportMainSlackAppOnce(settings, readEnvSlackValues(), sources, this.SlackFetch);
            this.host = new SlackAppHost({
                BaseSettings: settings,
                Sources: sources,
                OnMainAppChanged: (entry) => this.useMainApp(entry),
                OnSlashCommand: (entry, fields, reply) => this.handleSlashCommand(entry, fields, reply),
            });
            await this.host.Start();
            if (this.host.Apps.length === 0) {
                LogStatus('Slack: no Slack apps are set up. Add one in Explorer > Agent Relay > Slack.');
            }
            return this.mountRoutes(app, config, settings);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Failed to initialize Slack extension: ${message}`);
            return { Success: false, Message: `Failed to initialize Slack extension: ${message}` };
        }
    }

    /** The app records, logins and changes. Tests override it. */
    protected async CreateSlackAppSources(contextUser: UserInfo): Promise<SlackAppSources> {
        const sources = new EngineSlackAppSources(contextUser, Metadata.Provider); // global-provider-ok: server extensions start once per process, before any request provider exists
        await sources.Load();
        return sources;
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

    /** Mounts the public icon route and the app routes. */
    private mountRoutes(app: Application, config: ServerExtensionConfig, settings: MessagingAdapterSettings): ExtensionInitResult {
        // One per-IP budget across the routes, checked before the body is parsed. The routes are
        // unauthenticated (signature-checked per request).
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

    /** Sends a request to the routes of the running apps, or answers 404 after shutdown. */
    private serveHostRoutes(req: Request, res: Response, next: NextFunction): void {
        if (this.hostRouter) {
            this.hostRouter(req, res, next);
        } else {
            res.status(404).send('Not Found');
        }
    }

    /** Builds the slash command map of the new All agents app and gives it the icon route. */
    private useMainApp(entry: SlackAppEntry | null): void {
        this.slashCommands = entry ? this.buildSlashCommandMap(entry.Adapter, this.settings?.SlashCommands) : {};
        if (entry && this.iconBaseURL !== undefined) {
            void entry.Adapter.UseAgentIconRoute(this.iconBaseURL);
        }
    }

    /** Stops the apps and disconnects their Socket Mode clients. */
    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Slack messaging extension');
        this.hostRouter = null;
        await this.host?.Shutdown();
        this.host = null;
        this.settings = null;
        this.slashCommands = {};
    }

    /** Loads the current app records now and resolves when the apps are up to date. Does nothing when the extension is not running. */
    public async RefreshApps(): Promise<void> {
        await this.host?.Refresh();
    }

    /** Health check for the Slack extension. Lists each app and its state, and the slash commands of the All agents app. */
    async HealthCheck(): Promise<ExtensionHealthResult> {
        const slashCommands = Object.entries(this.slashCommands).map(([Command, AgentName]) => ({ Command, AgentName }));
        return {
            Healthy: this.host !== null,
            Name: 'SlackMessagingExtension',
            Details: { bots: this.host?.Status ?? [], SlashCommands: slashCommands },
        };
    }

    /** The All agents app sends agent icons from the icon route when MJAPI's public URL uses https. */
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

    // ─── Slash Commands ─────────────────────────────────────────────────

    /**
     * Handle a slash command of the All agents app (e.g., `/research what is quantum computing?`).
     *
     * The fields come from the slash route (`application/x-www-form-urlencoded`) or from Socket Mode:
     * `command`, `text`, `user_id`, `user_name`, `channel_id`, `channel_name`, `trigger_id`.
     *
     * Must respond within 3 seconds. We reply immediately with a brief message,
     * then route to the agent pipeline asynchronously (which posts results to the channel).
     */
    private async handleSlashCommand(entry: SlackAppEntry, fields: Record<string, string>, reply: SlackSlashReplyFunction): Promise<void> {
        const { command, text, user_id, user_name, channel_id } = fields;

        LogStatus(`Slack slash command: command=${logValue(command)}, text="${logValue(text)}", user=${logValue(user_id)}, channel=${logValue(channel_id)}`);

        // The sender is not checked yet, so these replies name no agent.
        const agentName = this.resolveSlashCommandAgent(command);
        if (!agentName) {
            await reply({
                response_type: 'ephemeral',
                text: `Unknown command \`${command}\`.`
            });
            return;
        }

        // Acknowledge within 3 seconds — visible only to the user
        await reply({
            response_type: 'ephemeral',
            text: '_Working on your request..._'
        });

        // Process asynchronously — post a thread-root message first, then route to the agent
        this.processSlashCommandAsync(entry, command, agentName, text ?? '', user_id, user_name, channel_id).catch(error => {
            LogError(`Error processing slash command for agent '${agentName}':`, undefined, error);
        });
    }

    /**
     * Resolve a slash command string (e.g., `/research`) to an agent name.
     * Tries exact match first, then strips the leading `/` and matches case-insensitively.
     */
    private resolveSlashCommandAgent(command: string): string | null {
        // Exact match (e.g., `/research` → 'Research Agent')
        if (this.slashCommands[command]) {
            return this.slashCommands[command];
        }

        // Case-insensitive match
        const lowerCmd = command.toLowerCase();
        for (const [key, value] of Object.entries(this.slashCommands)) {
            if (key.toLowerCase() === lowerCmd) {
                return value;
            }
        }

        return null;
    }

    /**
     * Build the slash command → agent name map.
     * Auto-generates a command for every loaded agent using its first word
     * (e.g., "Research Agent" → `/research`). Explicit config overrides take precedence.
     */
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
     * Post a visible thread-root message that shows the command as typed, then construct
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

        // Post a visible message to serve as the thread root
        let threadRootTs: string | undefined;
        try {
            const displayText = text || `(invoked via slash command)`;
            const result = await entry.InteractClient.chat.postMessage({
                channel: channelId,
                text: `*${command}* ${displayText}`,
                blocks: [
                    {
                        type: 'section',
                        text: {
                            type: 'mrkdwn',
                            text: `<@${userId}> used \`${command}\`\n>${displayText}`
                        }
                    }
                ]
            });
            threadRootTs = result.ts ?? undefined;
        } catch (error) {
            LogError('Failed to post slash command thread root:', undefined, error);
        }

        const messageTs = threadRootTs ?? (now.getTime() / 1000).toFixed(6);

        const incomingMessage = {
            MessageID: messageTs,
            Text: text || `(invoked via slash command)`,
            SenderID: userId,
            SenderName: userName ?? '',
            ChannelID: channelId,
            ThreadID: threadRootTs ?? null, // Thread under the root message if we posted one
            IsDirectMessage: false,
            IsBotMention: true, // Treat slash commands like @mentions so shouldRespond passes
            MentionedAgentNames: [agentName],
            Timestamp: now,
            RawEvent: { type: 'slash_command', command: agentName, text }
        };

        entry.Adapter.HandleMessage(incomingMessage).catch(error => {
            LogError(`Error handling slash command for agent '${agentName}':`, undefined, error);
        });
    }
}
