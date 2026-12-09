/**
 * @module @memberjunction/messaging-adapters
 * @description Runs one Slack adapter for each Slack app record, with its own routes, signing secret and Socket Mode client.
 */

import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { WebClient } from '@slack/web-api';
import { SocketModeClient } from '@slack/socket-mode';
import { LogError, LogStatus } from '@memberjunction/core';
import { SanitizeForLog } from '@memberjunction/global';
import { MessagingAppHost, type MessagingAppRecord, type MessagingAppRecordSource, type MessagingAppStatus } from '../base/messaging-app-host.js';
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

/** The All agents app that the import saves from the extension settings. */
export interface ImportedSlackApp extends SlackLogin {
    AppID: string;
    SocketMode: boolean;
}

/** Where the host gets Slack app records, logins and agent names. */
export interface SlackAppSources extends MessagingAppRecordSource {
    /** The app's login from its credential. Throws when it is missing or cannot be read. */
    ReadLogin(app: MessagingAppRecord): Promise<SlackLogin>;
    /** The agent's name, or null when it was not found. */
    AgentName(agentID: string): string | null;
    /** Saves the All agents app record and its credential. */
    SaveImportedMainApp(app: ImportedSlackApp): Promise<void>;
}

/** The arguments of a Socket Mode event listener. */
export interface SlackSocketEventArgs {
    event?: Record<string, unknown>;
    body?: Record<string, unknown>;
    /** Acknowledges the envelope. A slash command can send its reply as the response. */
    ack: (response?: Record<string, unknown>) => Promise<void>;
}

/** The reply to a slash command, as Slack reads it. */
export interface SlackSlashReply {
    response_type: 'ephemeral' | 'in_channel';
    text: string;
}

/** Sends the reply to a slash command: the HTTP response, or the Socket Mode ack. */
export type SlackSlashReplyFunction = (reply: SlackSlashReply) => Promise<void>;

/** The part of `SocketModeClient` that the host uses. */
export interface SlackSocketClient {
    on(event: string, listener: (args: SlackSocketEventArgs) => Promise<void>): unknown;
    start(): Promise<unknown>;
    disconnect(): Promise<void>;
}

/** One running Slack app. A changed app gets a new entry. */
export interface SlackAppEntry {
    Record: MessagingAppRecord;
    Adapter: SlackAdapter;
    /** The adapter settings, with the bot token. */
    Settings: MessagingAdapterSettings;
    SigningSecret: string;
    /** The Web API client for interactivity (modals). */
    InteractClient: WebClient;
    /** The Socket Mode client, or null for an app that uses the routes. */
    SocketClient: SlackSocketClient | null;
}

export interface SlackAppHostOptions {
    /** The Slack extension settings from mj.config.cjs. */
    BaseSettings: MessagingAdapterSettings;
    Sources: SlackAppSources;
    /** Makes a Socket Mode client for an app-level token. Default: `new SocketModeClient({ appToken })`. */
    CreateSocketClient?: (appToken: string) => SlackSocketClient;
    /** Called with the new All agents app after it starts, changes or stops (null). */
    OnMainAppChanged?: (entry: SlackAppEntry | null) => void;
    /**
     * Handles a slash command of the All agents app, from the slash route (after the signature check) or
     * from Socket Mode. `fields` are the Slack slash command fields. Without it, the slash route answers 404.
     */
    OnSlashCommand?: (entry: SlackAppEntry, fields: Record<string, string>, reply: SlackSlashReplyFunction) => Promise<void>;
}

/** The value of a request field as one short line for a log message. */
function logValue(value: unknown): string {
    return SanitizeForLog(String(value));
}

/** The string fields of a slash command body. */
function slashFields(body: unknown): Record<string, string> {
    const fields: Record<string, string> = {};
    if (body && typeof body === 'object') {
        for (const [key, value] of Object.entries(body)) {
            if (typeof value === 'string') {
                fields[key] = value;
            }
        }
    }
    return fields;
}

/** Keeps the raw body for the signature check. */
function keepRawBody(req: Request, _res: Response, buf: Buffer): void {
    (req as RequestWithRawBody).rawBody = buf.toString('utf-8');
}

/**
 * The `SlackAdapter` settings of one app. They hold the bot token, and no signing secret or app token.
 * - All apps: `SendArtifactFiles` comes from the record only.
 * - All agents app (no agent): the extension settings.
 * - Agent app: locked to its agent (`LockToDefaultAgent`), with no `AllowedAgentIDs`, no slash
 *   commands, delegation on, and no job alert channel.
 * @throws Error when the agent of an agent app was not found.
 */
export function BuildSlackAppSettings(
    base: MessagingAdapterSettings,
    app: MessagingAppRecord,
    agentName: string | null,
    login: SlackLogin,
): MessagingAdapterSettings {
    const common: MessagingAdapterSettings = {
        ...base,
        BotToken: login.BotToken,
        SigningSecret: undefined,
        AppToken: undefined,
        SendArtifactFiles: app.AppSettingsObject?.SendArtifactFiles === true,
    };
    if (!app.AgentID) {
        return common;
    }
    if (!agentName) {
        throw new Error(`The agent ${app.AgentID} of app "${app.Name}" was not found`);
    }
    return {
        ...common,
        DefaultAgentName: agentName,
        LockToDefaultAgent: true,
        AllowedAgentIDs: undefined,
        SlashCommands: undefined,
        DisableDelegation: false,
        JobAlertChannelID: undefined,
    };
}

/** The record fields that make a Slack app rebuild when they change. */
export function SlackAppSnapshot(app: MessagingAppRecord): string {
    const settings = app.AppSettingsObject;
    return JSON.stringify([app.Name, app.AgentID, app.AppID, app.CredentialID, app.Path, app.Status, settings?.SendArtifactFiles === true, settings?.SocketMode === true]);
}

/** Sends one Slack message or mention event to the adapter. Skips other events, bot messages and edits. */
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

/** Sends one interaction payload (a JSON string) to the app. */
async function processInteraction(entry: Pick<SlackAppEntry, 'Adapter' | 'InteractClient'>, payload: string): Promise<void> {
    try {
        await HandleSlackInteraction(payload, entry.InteractClient, entry.Adapter);
    } catch (error) {
        LogError('Error handling Slack interaction:', undefined, error);
    }
}

/**
 * The map of running Slack apps, keyed by record ID and found by path. Each app checks its own
 * requests with its own signing secret. An app with `AppSettings.SocketMode` connects its own Socket Mode client.
 */
export class SlackAppHost extends MessagingAppHost<SlackAppEntry> {
    constructor(private readonly options: SlackAppHostOptions) {
        super(options.Sources, 'Slack');
    }

    /** The state of each app record. */
    public get Status(): MessagingAppStatus[] {
        return this.AppStatuses();
    }

    /** Shows the running app of `path` as Failed, because its requests fail the signature check. */
    public ReportSignatureFailure(path: string | null): void {
        const entry = this.Find(path);
        if (entry) {
            this.MarkFailed(entry.Record.ID, SLACK_SIGNATURE_FAILURE);
        }
    }

    /** Stops following changes, waits for the running update, disconnects the Socket Mode clients and removes the apps. */
    public async Shutdown(): Promise<void> {
        this.Stop();
        await this.WhenIdle();
        await Promise.all(this.Apps.map((entry) => entry.SocketClient?.disconnect()));
        this.ClearApps();
    }

    /**
     * The routes, for mounting at the extension RootPath: `POST /`, `/interact` and `/slash` for the
     * All agents app, and `POST /apps/:path` and `/apps/:path/interact` for agent apps.
     */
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
        const login = await this.options.Sources.ReadLogin(record);
        const agentName = record.AgentID ? this.options.Sources.AgentName(record.AgentID) : null;
        const settings = BuildSlackAppSettings(this.options.BaseSettings, record, agentName, login);
        const adapter = new SlackAdapter(settings, { SendsAgentIdentity: !record.AgentID });
        await adapter.Initialize();
        const parts = { Record: record, Adapter: adapter, Settings: settings, SigningSecret: login.SigningSecret, InteractClient: new WebClient(login.BotToken) };
        if (record.AppSettingsObject?.SocketMode !== true) {
            return { ...parts, SocketClient: null };
        }
        if (!login.AppToken) {
            throw new Error('The app uses Socket Mode, but its credential has no appToken');
        }
        return { ...parts, SocketClient: await this.connectSocket(parts, login.AppToken) };
    }

    protected Snapshot(record: MessagingAppRecord): string {
        return SlackAppSnapshot(record);
    }

    protected override OnMainChanged(entry: SlackAppEntry | null): void {
        this.options.OnMainAppChanged?.(entry);
    }

    protected override DisposeEntry(entry: SlackAppEntry): void {
        entry.SocketClient?.disconnect().catch((error: unknown) => LogError(`Slack: could not disconnect app "${entry.Record.Name}"`, undefined, error));
    }

    /** Connects a Socket Mode client that sends the app's events and interactions to its adapter. */
    private async connectSocket(entry: Pick<SlackAppEntry, 'Record' | 'Adapter' | 'InteractClient'>, appToken: string): Promise<SlackSocketClient> {
        const client = this.options.CreateSocketClient?.(appToken) ?? new SocketModeClient({ appToken });
        const onEvent = async ({ event, ack }: SlackSocketEventArgs) => {
            await ack();
            await ProcessSlackEvent(entry.Adapter, event);
        };
        client.on('message', onEvent);
        client.on('app_mention', onEvent);
        // Slack sends every block action and view submission in an `interactive` envelope.
        client.on('interactive', async ({ body, ack }: SlackSocketEventArgs) => {
            await ack();
            const payload = body?.['payload'];
            await processInteraction(entry, typeof payload === 'string' ? payload : JSON.stringify(payload ?? body ?? {}));
        });
        if (!entry.Record.AgentID) {
            client.on('slash_commands', (args: SlackSocketEventArgs) => this.handleSocketSlash(entry, args));
        }
        await client.start();
        LogStatus(`Slack: app "${entry.Record.Name}" connected with Socket Mode`);
        return client;
    }

    /** The running app of a path that uses the routes (not Socket Mode). */
    private findRoutedApp(path: string | null): SlackAppEntry | undefined {
        const entry = this.Find(path);
        return entry && !entry.SocketClient ? entry : undefined;
    }

    /**
     * True when the request passes the app's signature check. Else answers 401. The app shows as Failed
     * only when a well-formed, current Slack request fails the check.
     */
    private checkSignature(entry: SlackAppEntry, req: Request, res: Response): boolean {
        if (!VerifySlackSignature(req, entry.SigningSecret)) {
            if (IsWellFormedSlackRequest(req)) {
                this.ReportSignatureFailure(entry.Record.Path);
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

    /** Sends a Socket Mode slash command to the slash handler. The reply goes in the ack; with no reply, an empty ack. */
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
