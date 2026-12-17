/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Slack adapter for each active Slack MessagingApp record, with its own routes,
 * signing secret, and optional Socket Mode client.
 */

import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { WebClient } from '@slack/web-api';
import { SocketModeClient } from '@slack/socket-mode';
import { LogError, LogStatus } from '@memberjunction/core';
import { SanitizeForLog } from '@memberjunction/global';
import { MessagingAppHost, type MessagingAppRecord, type MessagingAppStatus } from '../base/messaging-app-host.js';
import type { MessagingAppSource } from '../base/messaging-app-source.js';
import type { MessagingAdapterSettings, RequestWithRawBody } from '../base/types.js';
import { SlackAdapter } from './SlackAdapter.js';
import { IsWellFormedSlackRequest, VerifySlackSignature } from './slack-routes.js';
import { HandleSlackInteraction } from './slack-interactivity.js';

/** The Failed reason of an app whose requests fail the signature check. */
export const SLACK_SIGNATURE_FAILURE = 'Slack requests fail the signature check. Check the signing secret.';

/** The login of one Slack app, from its `Slack App` credential. */
export interface SlackLogin {
    BotToken: string;
    SigningSecret: string;
    /** The app-level token for Socket Mode, or null. */
    AppToken: string | null;
}

/** Reads a Slack login from `Slack App` credential values. */
export function ReadSlackLogin(values: Record<string, string>, options?: { RequireSigningSecret?: boolean }): SlackLogin {
    if (Object.keys(values).length === 0) {
        throw new Error('The credential was not found');
    }
    const requiredKeys = options?.RequireSigningSecret === false ? (['botToken'] as const) : (['botToken', 'signingSecret'] as const);
    const missing = requiredKeys.filter((key) => !values[key]?.trim());
    if (missing.length > 0) {
        throw new Error(`The credential has no ${missing.join(', ')}`);
    }
    return {
        BotToken: values.botToken.trim(),
        SigningSecret: values.signingSecret?.trim() ?? '',
        AppToken: values.appToken?.trim() || null,
    };
}

/** The arguments of a Socket Mode event listener. */
export interface SlackSocketEventArgs {
    event?: Record<string, unknown>;
    body?: Record<string, unknown>;
    ack: (response?: Record<string, unknown>) => Promise<void>;
}

/** The reply to a slash command, as Slack reads it. */
export interface SlackSlashReply {
    response_type: 'ephemeral' | 'in_channel';
    text: string;
}

export type SlackSlashReplyFunction = (reply: SlackSlashReply) => Promise<void>;

export interface SlackSocketClient {
    on(event: string, listener: (args: SlackSocketEventArgs) => Promise<void>): unknown;
    start(): Promise<unknown>;
    disconnect(): Promise<void>;
}

/** One running Slack MessagingApp. A changed app gets a new entry. */
export interface SlackAppEntry {
    Record: MessagingAppRecord;
    Adapter: SlackAdapter;
    Settings: MessagingAdapterSettings;
    SigningSecret: string;
    InteractClient: WebClient;
    SocketClient: SlackSocketClient | null;
}

export interface SlackAppHostOptions {
    BaseSettings: MessagingAdapterSettings;
    Source: MessagingAppSource;
    CreateSocketClient?: (appToken: string) => SlackSocketClient;
    OnMainAppChanged?: (entry: SlackAppEntry | null) => void;
    OnSlashCommand?: (entry: SlackAppEntry, fields: Record<string, string>, reply: SlackSlashReplyFunction) => Promise<void>;
}

const SLASH_COMMAND_FIELDS = [
    'command',
    'text',
    'user_id',
    'user_name',
    'channel_id',
    'channel_name',
    'team_id',
    'team_domain',
    'response_url',
    'trigger_id',
    'api_app_id',
    'enterprise_id',
    'enterprise_name',
    'is_enterprise_install',
    'token',
] as const;

function logValue(value: unknown): string {
    return SanitizeForLog(String(value));
}

/** Extracts known Slack slash-command string fields from the request body. */
function slashFields(body: unknown): Record<string, string> {
    const entries: Array<[string, string]> = [];
    if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        for (const field of SLASH_COMMAND_FIELDS) {
            const value = Object.prototype.hasOwnProperty.call(record, field) ? record[field] : undefined;
            if (typeof value === 'string') {
                entries.push([field, value]);
            }
        }
    }
    return Object.fromEntries(entries);
}

function keepRawBody(req: Request, _res: Response, buf: Buffer): void {
    (req as RequestWithRawBody).rawBody = buf.toString('utf-8');
}

/**
 * Builds `SlackAdapter` settings for one MessagingApp record. Secrets are never placed on the returned object.
 */
export function BuildSlackAppSettings(
    base: MessagingAdapterSettings,
    app: MessagingAppRecord,
    assignedAgentIDs: readonly string[],
    defaultAgentName: string | null,
    login: SlackLogin,
): MessagingAdapterSettings {
    const common: MessagingAdapterSettings = {
        ...base,
        BotToken: login.BotToken,
        SigningSecret: undefined,
        AppToken: undefined,
        SendArtifactFiles: app.ConfigurationObject?.SendArtifactFiles === true,
    };
    if (app.RoutingMode === 'All Agents') {
        return common;
    }
    if (assignedAgentIDs.length === 0 || !defaultAgentName) {
        throw new Error(`Assigned Agents Slack app "${app.Name}" has no valid assigned agent.`);
    }
    if (assignedAgentIDs.length === 1) {
        return {
            ...common,
            DefaultAgentName: defaultAgentName,
            LockToDefaultAgent: true,
            AllowedAgentIDs: undefined,
            SlashCommands: undefined,
            DisableDelegation: false,
            JobAlertChannelID: undefined,
        };
    }
    return {
        ...common,
        DefaultAgentName: defaultAgentName,
        LockToDefaultAgent: false,
        AllowedAgentIDs: [...assignedAgentIDs],
        SlashCommands: undefined,
        DisableDelegation: false,
        JobAlertChannelID: undefined,
    };
}

/** Fields whose change triggers rebuilding a Slack MessagingApp entry. */
export function SlackAppSnapshot(app: MessagingAppRecord, assignedAgentIDs: readonly string[] = []): string {
    const config = app.ConfigurationObject;
    return JSON.stringify([
        app.Name,
        app.ExternalAppID,
        app.CredentialID,
        app.WebhookPath,
        app.RoutingMode,
        app.IsDefault,
        app.Status,
        config?.SendArtifactFiles === true,
        config?.SocketMode === true,
        assignedAgentIDs,
    ]);
}

/** Sends one Slack message or mention event to the adapter. Skips other events, bot messages, and edits. */
export async function ProcessSlackEvent(adapter: SlackAdapter, event: Record<string, unknown> | undefined): Promise<void> {
    if (!event) {
        LogStatus('Slack webhook: no event in payload');
        return;
    }
    const eventType = event.type as string;
    LogStatus(`Slack event received: type=${logValue(eventType)}, channel=${logValue(event.channel)}, user=${logValue(event.user)}`);
    if (eventType !== 'message' && eventType !== 'app_mention') {
        LogStatus(`Slack: ignoring event type '${logValue(eventType)}'`);
        return;
    }
    if (event.bot_id || event.subtype) {
        LogStatus(`Slack: skipping bot/subtype message (bot_id=${logValue(event.bot_id)}, subtype=${logValue(event.subtype)})`);
        return;
    }
    try {
        await adapter.HandleMessage(adapter.MapSlackEvent(event));
    } catch (error) {
        LogError('Error handling Slack event:', undefined, error);
    }
}

async function processInteraction(entry: Pick<SlackAppEntry, 'Adapter' | 'InteractClient'>, payload: string): Promise<void> {
    try {
        await HandleSlackInteraction(payload, entry.InteractClient, entry.Adapter);
    } catch (error) {
        LogError('Error handling Slack interaction:', undefined, error);
    }
}

/**
 * Map of running Slack MessagingApps, keyed by record ID and resolved by webhook path.
 */
export class SlackAppHost extends MessagingAppHost<SlackAppEntry> {
    constructor(private readonly options: SlackAppHostOptions) {
        super(options.Source, 'Slack');
    }

    public get Status(): MessagingAppStatus[] {
        return this.AppStatuses();
    }

    public ReportSignatureFailure(path: string | null): void {
        const entry = this.Find(path);
        if (entry) {
            this.MarkFailed(entry.Record.ID, SLACK_SIGNATURE_FAILURE);
        }
    }

    public async Shutdown(): Promise<void> {
        this.Stop();
        await this.WhenIdle();
        await Promise.all(this.Apps.map((entry) => entry.SocketClient?.disconnect()));
        this.ClearApps();
    }

    public CreateRouter(limiter: RequestHandler[] = []): Router {
        const router = Router();
        if (limiter.length > 0) {
            router.use(...limiter);
        }
        const json = express.json({ limit: '1mb', verify: keepRawBody });
        const form = express.urlencoded({ extended: true, verify: keepRawBody });
        router.post('/', json, (req, res) => this.handleEvents(null, req, res));
        router.post('/interact', form, (req, res) => this.handleInteraction(null, req, res));
        router.post('/slash', form, (req, res) => this.handleSlash(req, res));
        router.post('/apps/:path', json, (req, res) => this.handleEvents(String(req.params.path), req, res));
        router.post('/apps/:path/interact', form, (req, res) => this.handleInteraction(String(req.params.path), req, res));
        return router;
    }

    protected async BuildEntry(record: MessagingAppRecord): Promise<SlackAppEntry> {
        const values = await this.options.Source.ReadCredentialValues(record);
        const isSocketMode = record.ConfigurationObject?.SocketMode === true;
        const login = ReadSlackLogin(values, { RequireSigningSecret: !isSocketMode });
        const assignedIDs = record.RoutingMode === 'Assigned Agents' ? this.options.Source.AgentIDsForApp(record.ID) : [];
        const defaultAgentName = assignedIDs.length > 0 ? this.options.Source.AgentName(assignedIDs[0]) : null;
        const settings = BuildSlackAppSettings(this.options.BaseSettings, record, assignedIDs, defaultAgentName, login);
        const adapter = new SlackAdapter(settings, { SendsAgentIdentity: record.RoutingMode === 'All Agents' || assignedIDs.length > 1 });
        await adapter.Initialize();
        const parts = {
            Record: record,
            Adapter: adapter,
            Settings: settings,
            SigningSecret: login.SigningSecret,
            InteractClient: new WebClient(login.BotToken),
        };
        if (record.ConfigurationObject?.SocketMode !== true) {
            return { ...parts, SocketClient: null };
        }
        if (!login.AppToken) {
            throw new Error('The app uses Socket Mode, but its credential has no appToken');
        }
        return { ...parts, SocketClient: await this.connectSocket(parts, login.AppToken) };
    }

    protected Snapshot(record: MessagingAppRecord): string {
        const assignedIDs = record.RoutingMode === 'Assigned Agents' ? this.options.Source.AgentIDsForApp(record.ID) : [];
        return SlackAppSnapshot(record, assignedIDs);
    }

    protected override OnMainChanged(entry: SlackAppEntry | null): void {
        this.options.OnMainAppChanged?.(entry);
    }

    protected override DisposeEntry(entry: SlackAppEntry): void {
        entry.SocketClient?.disconnect().catch((error: unknown) => LogError(`Slack: could not disconnect app "${entry.Record.Name}"`, undefined, error));
    }

    private async connectSocket(entry: Pick<SlackAppEntry, 'Record' | 'Adapter' | 'InteractClient'>, appToken: string): Promise<SlackSocketClient> {
        const client = this.options.CreateSocketClient?.(appToken) ?? new SocketModeClient({ appToken });
        const onEvent = async ({ event, ack }: SlackSocketEventArgs) => {
            await ack();
            await ProcessSlackEvent(entry.Adapter, event);
        };
        client.on('message', onEvent);
        client.on('app_mention', onEvent);
        client.on('interactive', async ({ body, ack }: SlackSocketEventArgs) => {
            await ack();
            const payload = body?.['payload'];
            await processInteraction(entry, typeof payload === 'string' ? payload : JSON.stringify(payload ?? body ?? {}));
        });
        if (entry.Record.RoutingMode === 'All Agents') {
            client.on('slash_commands', (args: SlackSocketEventArgs) => this.handleSocketSlash(entry, args));
        }
        await client.start();
        LogStatus(`Slack: app "${entry.Record.Name}" connected with Socket Mode`);
        return client;
    }

    private findRoutedApp(path: string | null): SlackAppEntry | undefined {
        const entry = this.Find(path);
        return entry && !entry.SocketClient ? entry : undefined;
    }

    private checkSignature(entry: SlackAppEntry, req: Request, res: Response): boolean {
        if (!entry.SigningSecret || !VerifySlackSignature(req, entry.SigningSecret)) {
            if (IsWellFormedSlackRequest(req)) {
                LogStatus(`Slack: rejected request for app "${entry.Record.Name}" due to invalid signature`);
            }
            res.status(401).send('Invalid signature');
            return false;
        }
        this.ClearFailed(entry.Record.ID);
        return true;
    }

    private async handleEvents(path: string | null, req: Request, res: Response): Promise<void> {
        const entry = this.findRoutedApp(path);
        const isVerification = req.body?.type === 'url_verification';
        if (!entry) {
            if (isVerification) {
                res.json({ challenge: req.body.challenge });
            } else {
                res.status(404).send('Not Found');
            }
            return;
        }
        if (!this.checkSignature(entry, req, res)) {
            return;
        }
        if (isVerification) {
            res.json({ challenge: req.body.challenge });
            return;
        }
        res.status(200).send();
        await ProcessSlackEvent(entry.Adapter, req.body?.event as Record<string, unknown> | undefined);
    }

    private async handleInteraction(path: string | null, req: Request, res: Response): Promise<void> {
        const entry = this.findRoutedApp(path);
        if (!entry) {
            res.status(404).send('Not Found');
            return;
        }
        if (!this.checkSignature(entry, req, res)) {
            return;
        }
        res.status(200).send();
        const payload = req.body?.payload as string | undefined;
        if (!payload) {
            LogStatus('Slack interact: no payload in request');
            return;
        }
        await processInteraction(entry, payload);
    }

    private async handleSlash(req: Request, res: Response): Promise<void> {
        const entry = this.findRoutedApp(null);
        if (!entry || !this.options.OnSlashCommand) {
            res.status(404).send('Not Found');
            return;
        }
        if (this.checkSignature(entry, req, res)) {
            await this.options.OnSlashCommand(entry, slashFields(req.body), async (reply) => {
                res.json(reply);
            });
        }
    }

    private async handleSocketSlash(entry: Pick<SlackAppEntry, 'Record'>, { body, ack }: SlackSocketEventArgs): Promise<void> {
        const running = this.Find(null);
        if (!running || running.Record !== entry.Record || !this.options.OnSlashCommand) {
            await ack();
            return;
        }
        let acked = false;
        const reply: SlackSlashReplyFunction = async (message) => {
            acked = true;
            await ack({ ...message });
        };
        try {
            await this.options.OnSlashCommand(running, slashFields(body), reply);
        } catch (error) {
            LogError('Error handling Slack slash command:', undefined, error);
        }
        if (!acked) {
            await ack();
        }
    }
}
