/**
 * @module @memberjunction/messaging-adapters
 * @description Slack Server Extension — registers webhook routes and delegates to SlackAdapter.
 *
 * This is the entry point for Slack integration. It extends `BaseServerExtension`
 * to plug into MJServer's extension framework, registering a POST webhook endpoint
 * that receives Slack Events API payloads.
 *
 * ## Slack App Setup
 *
 * 1. Create a Slack App at https://api.slack.com/apps
 * 2. Enable Event Subscriptions and point the Request URL to `{your-server}/webhook/slack`
 * 3. Subscribe to bot events: `message.im`, `message.channels`, `message.groups`, `app_mention`
 *    - `message.im` — direct messages to the bot
 *    - `message.channels` / `message.groups` — thread replies in public/private channels
 *    - `app_mention` — @mentions of the bot in channels
 * 4. Add OAuth scopes: `chat:write`, `channels:history`, `groups:history`,
 *    `im:history`, `users:read`, `users:read.email`, `app_mentions:read`
 * 5. Install the app to your workspace
 * 6. Copy the Bot User OAuth Token and Signing Secret to your `mj.config.cjs`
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
 *         BotToken: process.env.SLACK_BOT_TOKEN,
 *         SigningSecret: process.env.SLACK_SIGNING_SECRET,
 *         ConnectionMode: 'http',  // or 'socket' for Socket Mode
 *         MaxThreadMessages: 50,
 *         StreamingUpdateIntervalMs: 1500,
 *     }
 * }]
 * ```
 */

import express, { Application, Request, Response, Router } from 'express';
import { WebClient } from '@slack/web-api';
import { rateLimit } from 'express-rate-limit';
import { RegisterClass, SanitizeForLog, UUIDsEqual } from '@memberjunction/global';
import { LogError, LogStatus } from '@memberjunction/core';
import { SocketModeClient } from '@slack/socket-mode';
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
import { SlackAdapter } from './SlackAdapter.js';
import { MessagingAdapterSettings, RequestWithRawBody, WebhookRateLimitSettings } from '../base/types.js';
import { VerifySlackSignature } from './slack-routes.js';
import { HandleSlackInteraction } from './slack-interactivity.js';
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

/**
 * Server Extension that registers Slack webhook routes and delegates
 * message handling to the `SlackAdapter`.
 *
 * Supports two connection modes:
 * - **HTTP** (default): Registers a POST endpoint for Slack Events API webhooks
 * - **Socket Mode**: Uses Slack's WebSocket-based Socket Mode (no public URL needed,
 *   ideal for local development)
 *
 * @example
 * ```typescript
 * // Auto-discovered by MJServer when package is imported and config is present
 * // No manual instantiation needed — just add to mj.config.cjs
 * ```
 */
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

@RegisterClass(BaseServerExtension, 'SlackMessagingExtension')
export class SlackMessagingExtension extends BaseServerExtension {
    /** Slack webhooks arrive unsigned from Slack servers; run in pre-auth phase. */
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    /** The Slack adapter handling message processing. */
    private adapter: SlackAdapter | null = null;

    /** Slack WebClient for interactivity handlers (modals, etc.). */
    private interactClient: WebClient | null = null;

    /** The signing secret for webhook verification. */
    private signingSecret: string = '';

    /** Slash command → agent name mapping from config. */
    private slashCommands: Record<string, string> = {};

    /** Socket Mode client (only used when ConnectionMode is 'socket'). */
    private socketModeClient: SocketModeClient | null = null;

    /** The active connection mode for health reporting. */
    private connectionMode: 'http' | 'socket' = 'http';

    /**
     * Initialize the Slack extension.
     *
     * Creates and initializes the `SlackAdapter`, then sets up either:
     * - **HTTP mode** (default): POST webhook endpoint for Slack Events API
     * - **Socket Mode**: WebSocket connection using an App-Level Token (no public URL needed)
     */
    async Initialize(app: Application, config: ServerExtensionConfig): Promise<ExtensionInitResult> {
        try {
            // The Zod config pipeline may strip unknown keys from Settings, so we
            // fall back to env vars for settings that may be missing.
            const settings = config.Settings as unknown as MessagingAdapterSettings;
            if (!settings.ExplorerBaseURL && process.env.MJ_EXPLORER_BASE_URL) {
                settings.ExplorerBaseURL = process.env.MJ_EXPLORER_BASE_URL;
            }
            this.connectionMode = settings.ConnectionMode ?? 'http';

            // Pre-flight: skip silently if the extension is enabled but not actually
            // configured. This is the common case for users who haven't set up a Slack
            // app yet — emit a quiet status, not a noisy error.
            const skipReason = this.detectUnconfigured(settings);
            if (skipReason) {
                return { Success: false, Skipped: true, Message: skipReason };
            }

            this.signingSecret = settings.SigningSecret ?? '';

            // Create and initialize the Slack adapter + interactivity client
            this.adapter = new SlackAdapter(settings);
            this.interactClient = new WebClient(settings.BotToken);
            await this.adapter.Initialize();

            // Build slash command map: auto-generate from loaded agents + merge config overrides
            this.slashCommands = this.buildSlashCommandMap(settings.SlashCommands);

            if (this.connectionMode === 'socket') {
                return await this.initializeSocketMode(settings);
            } else {
                return this.initializeHttpMode(app, config, settings);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                Message: `Failed to initialize Slack extension: ${message}`
            };
        }
    }

    /**
     * Return a reason string if the extension is enabled but not actually configured
     * (placeholder context email, missing tokens). Returning a non-null value causes
     * `Initialize()` to skip silently rather than throw a misleading error.
     */
    private detectUnconfigured(settings: MessagingAdapterSettings): string | null {
        const email = settings.ContextUserEmail?.trim();
        if (!email || email.toLowerCase() === 'your-service-account@company.com') {
            return 'ContextUserEmail not configured (set MJ_BOT_CONTEXT_USER_EMAIL or update mj.config.cjs)';
        }

        if (this.connectionMode === 'socket') {
            if (!settings.AppToken) {
                return 'Socket Mode requires AppToken (set SLACK_APP_TOKEN)';
            }
        } else {
            if (!settings.BotToken) {
                return 'BotToken not configured (set SLACK_BOT_TOKEN)';
            }
            if (!settings.SigningSecret) {
                return 'SigningSecret not configured (set SLACK_SIGNING_SECRET)';
            }
        }

        return null;
    }

    /**
     * Shut down the Slack extension. Releases the adapter and disconnects Socket Mode.
     */
    async Shutdown(): Promise<void> {
        LogStatus('Shutting down Slack messaging extension');
        if (this.socketModeClient) {
            await this.socketModeClient.disconnect();
            this.socketModeClient = null;
        }
        this.adapter = null;
    }

    /**
     * Health check for the Slack extension.
     * Reports whether the adapter is initialized and ready.
     */
    async HealthCheck(): Promise<ExtensionHealthResult> {
        return {
            Healthy: this.adapter !== null,
            Name: 'SlackMessagingExtension',
            Details: {
                adapterInitialized: this.adapter !== null,
                connectionMode: this.connectionMode,
                signatureVerificationEnabled: this.signingSecret.length > 0,
                socketModeConnected: this.socketModeClient !== null
            }
        };
    }

    // ─── HTTP Mode ───────────────────────────────────────────────────────

    /**
     * Set up HTTP webhook mode: register POST endpoints for Slack Events API
     * and Slack Interactivity payloads.
     */
    private initializeHttpMode(
        app: Application,
        config: ServerExtensionConfig,
        settings: MessagingAdapterSettings
    ): ExtensionInitResult {
        // One per-IP budget across the events, interactivity and slash-command routes, checked
        // before the body is parsed. The routes are unauthenticated (signature-checked per request).
        const limiter = CreateSlackWebhookLimiter(settings.WebhookRateLimit);

        const router = Router();
        if (limiter.length > 0) {
            router.use(...limiter);
        }
        router.use(express.json({
            limit: '1mb',
            verify: (req: Request, _res, buf) => {
                (req as RequestWithRawBody).rawBody = buf.toString('utf-8');
            }
        }));
        router.post('/', this.handleWebhook.bind(this));

        // Interactivity endpoint for button clicks, modal submissions, etc.
        // Slack sends these as application/x-www-form-urlencoded with a `payload` JSON field
        const interactRouter = Router();
        if (limiter.length > 0) {
            interactRouter.use(...limiter);
        }
        interactRouter.use(express.urlencoded({ extended: true }));
        interactRouter.post('/', this.handleInteraction.bind(this));
        app.use(config.RootPath + '/interact', interactRouter);

        // Slash command endpoint — Slack sends these as application/x-www-form-urlencoded
        const slashRouter = Router();
        if (limiter.length > 0) {
            slashRouter.use(...limiter);
        }
        slashRouter.use(express.urlencoded({ extended: true }));
        slashRouter.post('/', this.handleSlashCommand.bind(this));
        app.use(config.RootPath + '/slash', slashRouter);

        // Public agent icon route: Slack downloads icon_url images with no login.
        const iconRouter = Router();
        if (limiter.length > 0) {
            iconRouter.use(...limiter);
        }
        iconRouter.get('/:file', CreateAgentIconHandler(this.agentIconDeps()));
        app.use(config.RootPath + AGENT_ICON_ROUTE_SEGMENT, iconRouter);

        app.use(config.RootPath, router);

        const registeredRoutes = [
            `POST ${config.RootPath}`,
            `POST ${config.RootPath}/interact`,
            `POST ${config.RootPath}/slash`,
            `GET ${config.RootPath}${AGENT_ICON_ROUTE_SEGMENT}/:agentID.png`,
        ];

        return {
            Success: true,
            Message: `Slack extension loaded (HTTP mode) for agent ${settings.DefaultAgentName}`,
            RegisteredRoutes: registeredRoutes,
            Service: this.adapter ?? undefined
        };
    }

    /** Sends agent icons from the icon route when MJAPI's public URL uses https (HTTP mode only). */
    async OnAllExtensionsMounted(context: ServerExtensionInitContext): Promise<void> {
        if (this.connectionMode !== 'http' || !this.adapter) {
            return;
        }
        await this.adapter.UseAgentIconRoute(AgentIconBaseURL(context.publicUrl, context.apiRootPath, context.config.RootPath));
    }

    private agentIconDeps(): AgentIconRouteDeps {
        return {
            FindActiveAgent: (agentID) => {
                const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID) && candidate.Status === 'Active');
                return agent ? { ID: agent.ID, Name: agent.Name ?? 'Agent', LogoURL: agent.LogoURL ?? null, IconClass: agent.IconClass ?? null } : null;
            },
            AccentColor: () => this.adapter?.IconAccentColor() ?? null,
            GetIcons: (request) => GetAgentIcons(request),
        };
    }

    /**
     * Handle an incoming Slack webhook request (HTTP mode).
     *
     * 1. Verify the request signature (if signing secret is configured)
     * 2. Handle URL verification challenges (Slack sends these during setup)
     * 3. Acknowledge immediately (Slack requires response within 3 seconds)
     * 4. Process the message asynchronously via the adapter
     */
    private async handleWebhook(req: Request, res: Response): Promise<void> {
        // 1. Verify signature
        if (this.signingSecret && !VerifySlackSignature(req, this.signingSecret)) {
            res.status(401).send('Invalid signature');
            return;
        }

        // 2. Handle URL verification challenge (sent during app setup)
        if (req.body?.type === 'url_verification') {
            res.json({ challenge: req.body.challenge });
            return;
        }

        // 3. Acknowledge immediately (Slack requires < 3s response)
        res.status(200).send();

        // 4. Process asynchronously
        await this.processSlackEvent(req.body?.event as Record<string, unknown> | undefined);
    }

    // ─── Socket Mode ─────────────────────────────────────────────────────

    /**
     * Set up Socket Mode: connect via WebSocket using an App-Level Token.
     *
     * Socket Mode is ideal for local development — no public URL or ngrok needed.
     * Requires an App-Level Token (`xapp-...`) with `connections:write` scope.
     */
    private async initializeSocketMode(settings: MessagingAdapterSettings): Promise<ExtensionInitResult> {
        const appToken = settings.AppToken;
        if (!appToken) {
            return {
                Success: false,
                Message: 'Socket Mode requires an AppToken (xapp-...) in Settings'
            };
        }

        this.socketModeClient = new SocketModeClient({ appToken });

        // Listen for message and app_mention events
        this.socketModeClient.on('message', async ({ event, ack }) => {
            await ack();
            await this.processSlackEvent(event as Record<string, unknown>);
        });

        this.socketModeClient.on('app_mention', async ({ event, ack }) => {
            await ack();
            await this.processSlackEvent(event as Record<string, unknown>);
        });

        // Interactivity. Only 'message' and 'app_mention' were subscribed, so in Socket Mode every
        // interactive element the block builder renders — the "Fill Out Form" button, choice
        // buttons, action buttons — was inert: the click produced an event nothing listened for,
        // and a human-in-the-loop agent could not be answered at all. `handleSlackInteraction`
        // (with its full modal build/submit path) was wired only to the HTTP route, which
        // additionally needs a SigningSecret that Socket Mode deployments have no reason to set.
        //
        // Only the envelope type is subscribed. @slack/socket-mode emits the INNER event type for
        // an `events_api` envelope and the ENVELOPE type for everything else, and Slack labels
        // every block action and view submission `interactive` — so 'block_actions' and
        // 'view_submission' subscriptions never fire, and had they fired, a view submission would
        // have run the agent twice.
        const handleInteractiveEnvelope = async ({ body, ack }: { body?: Record<string, unknown>; ack: () => Promise<void> }) => {
            await ack();
            if (!this.interactClient || !this.adapter) {
                LogStatus('Slack interact: extension not fully initialized');
                return;
            }
            try {
                // handleSlackInteraction parses a JSON string (its HTTP contract); Socket Mode
                // hands us the payload already parsed.
                const payload = body?.['payload'];
                const raw = typeof payload === 'string' ? payload : JSON.stringify(payload ?? body ?? {});
                await HandleSlackInteraction(raw, this.interactClient, this.adapter);
            } catch (error) {
                LogError('Error handling Slack interaction (Socket Mode):', undefined, error);
            }
        };
        // Only 'interactive'. For an events_api envelope the SDK emits the INNER event type
        // (`message`, `app_mention`); for every other envelope it emits the envelope type itself,
        // and Slack labels all block actions and view submissions `interactive`. Subscribing to
        // 'block_actions'/'view_submission' as well never fired — and had it fired, a view
        // submission would have run the agent twice.
        this.socketModeClient.on('interactive', handleInteractiveEnvelope);

        await this.socketModeClient.start();
        LogStatus('Slack Socket Mode connected');

        return {
            Success: true,
            Message: `Slack extension loaded (Socket Mode) for agent ${settings.DefaultAgentName}`,
            RegisteredRoutes: ['WebSocket (Socket Mode)'],
            Service: this.adapter ?? undefined
        };
    }

    // ─── Interactivity ─────────────────────────────────────────────────────

    /**
     * Handle Slack interactivity payloads (button clicks, modal submissions).
     * Slack sends these as `application/x-www-form-urlencoded` with a `payload` JSON field.
     */
    private async handleInteraction(req: Request, res: Response): Promise<void> {
        // Acknowledge immediately
        res.status(200).send();

        const payloadStr = req.body?.payload as string | undefined;
        if (!payloadStr) {
            LogStatus('Slack interact: no payload in request');
            return;
        }

        if (!this.interactClient || !this.adapter) {
            LogStatus('Slack interact: extension not fully initialized');
            return;
        }

        try {
            await HandleSlackInteraction(payloadStr, this.interactClient, this.adapter);
        } catch (error) {
            LogError('Error handling Slack interaction:', undefined, error);
        }
    }

    // ─── Slash Commands ─────────────────────────────────────────────────

    /**
     * Handle a Slack slash command (e.g., `/research what is quantum computing?`).
     *
     * Slack sends slash commands as `application/x-www-form-urlencoded` with fields:
     * `command`, `text`, `user_id`, `user_name`, `channel_id`, `channel_name`, `trigger_id`.
     *
     * Must respond within 3 seconds. We acknowledge immediately with a brief message,
     * then route to the agent pipeline asynchronously (which posts results to the channel).
     */
    private async handleSlashCommand(req: Request, res: Response): Promise<void> {
        const { command, text, user_id, user_name, channel_id } = req.body as Record<string, string>;

        LogStatus(`Slack slash command: command=${logValue(command)}, text="${logValue(text)}", user=${logValue(user_id)}, channel=${logValue(channel_id)}`);

        // The sender is not checked yet, so these replies name no agent.
        const agentName = this.resolveSlashCommandAgent(command);
        if (!agentName) {
            res.json({
                response_type: 'ephemeral',
                text: `Unknown command \`${command}\`.`
            });
            return;
        }

        // Acknowledge within 3 seconds — visible only to the user
        res.json({
            response_type: 'ephemeral',
            text: '_Working on your request..._'
        });

        // Process asynchronously — post a thread-root message first, then route to the agent
        this.processSlashCommandAsync(command, agentName, text ?? '', user_id, user_name, channel_id).catch(error => {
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
    private buildSlashCommandMap(configuredCommands?: Record<string, string>): Record<string, string> {
        const autoCommands: Record<string, string> = {};
        for (const name of (this.adapter?.AvailableAgentNames ?? [])) {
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
        if (this.interactClient) {
            try {
                const displayText = text || `(invoked via slash command)`;
                const result = await this.interactClient.chat.postMessage({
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

        this.adapter?.HandleMessage(incomingMessage).catch(error => {
            LogError(`Error handling slash command for agent '${agentName}':`, undefined, error);
        });
    }

    // ─── Shared event processing ─────────────────────────────────────────

    /**
     * Process a Slack event from either HTTP webhook or Socket Mode.
     */
    private async processSlackEvent(event: Record<string, unknown> | undefined): Promise<void> {
        if (!event) {
            LogStatus('Slack webhook: no event in payload');
            return;
        }

        const eventType = event.type as string;
        LogStatus(`Slack event received: type=${logValue(eventType)}, channel=${logValue(event.channel)}, user=${logValue(event.user)}`);

        // Only handle message and app_mention events
        if (eventType !== 'message' && eventType !== 'app_mention') {
            LogStatus(`Slack: ignoring event type '${logValue(eventType)}'`);
            return;
        }

        // Skip bot messages (prevent loops) and message edits/deletes
        if (event.bot_id || event.subtype) {
            LogStatus(`Slack: skipping bot/subtype message (bot_id=${logValue(event.bot_id)}, subtype=${logValue(event.subtype)})`);
            return;
        }

        if (!this.adapter) {
            LogStatus('Slack: adapter not initialized, ignoring event');
            return;
        }

        try {
            const incomingMessage = this.adapter.MapSlackEvent(event);
            await this.adapter.HandleMessage(incomingMessage);
        } catch (error) {
            LogError('Error handling Slack event:', undefined, error);
        }
    }
}
