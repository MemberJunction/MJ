/**
 * Slack parts of the `MessagingBots.*` operations: request URLs, the login check, the path check
 * of a new agent app, the app manifest and the 512 px app icon.
 */
import { LogError, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    BuildSlackAppManifest,
    DEFAULT_ICON_ACCENT,
    IsHexColor,
    IsValidBotPath,
    MakeBotPath,
    MessagingBotEngine,
    ReadMessagingBotLogin,
    ReadSlackAppLogin,
    SLACK_APP_ICON_SIZE,
    SLACK_APP_TOKEN_PREFIX,
    SLACK_BOT_TOKEN_PREFIX,
    SlackCreateAppURL,
    type MessagingBotRow,
    type MessagingBotsCheckLoginInput,
    type MessagingBotsCheckLoginOutput,
    type MessagingBotsFieldError,
    type MessagingBotsGetIconOutput,
    type MessagingBotsGetSlackManifestInput,
    type MessagingBotsGetSlackManifestOutput,
    type MessagingBotsSaveInput,
    type MJMessagingBotEntityExtended,
    type SlackManifestSlashCommand,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { CredentialEngine } from '@memberjunction/credentials';
import { UUIDsEqual } from '@memberjunction/global';
import { GetAgentColorIcon, LoadAgentIconRequest, type AgentIconRequest } from '@memberjunction/teams-app-manifest';
import { DEFAULT_SLACK_ROOT_PATH, ReadSlashCommands } from './messaging-bot-operation-helpers.js';
import { MessagingBotServerContext } from './messaging-bot-server-context.js';

/** The error of `GetSlackManifest` in Request URL mode when MJAPI has no public HTTPS address. */
export const SLACK_NO_HTTPS_MESSAGE = 'MJAPI has no public HTTPS address. Use Socket Mode, or set MJAPI_PUBLIC_URL.';

/** The error of `Save` when the path of a new agent app is not valid or not free. */
export const SLACK_PATH_TAKEN_MESSAGE = 'The path is taken. Make the manifest again.';

/** The request used for the MJ icon, when no agent is given. */
const MJ_ICON_REQUEST: AgentIconRequest = { AgentID: '', AgentName: 'MJ', LogoURL: null, IconClass: null, AccentColor: null };

/** The route of a Slack app under MJAPI's base path: the root path, plus `/apps/<path>` for an agent app. */
export function SlackAppSubpath(rootPath: string, appPath: string | null): string {
    const root = rootPath.replace(/\/+$/, '');
    return appPath ? `${root}/apps/${appPath}` : root;
}

/** The public URL of the All agents app endpoint, or null when Slack is off. */
export function SlackEndpointBaseURL(): string | null {
    const slack = MessagingBotServerContext.Instance.GetSlackExtension();
    return slack ? MessagingBotServerContext.Instance.EndpointURL(slack.RootPath) : null;
}

/** The request URL of a saved Slack app, or null with Socket Mode or when Slack is off. */
export function SlackRequestURL(appPath: string | null, socketMode: boolean): string | null {
    const slack = MessagingBotServerContext.Instance.GetSlackExtension();
    return slack && !socketMode ? MessagingBotServerContext.Instance.EndpointURL(SlackAppSubpath(slack.RootPath, appPath)) : null;
}

/** The path problem of a new Slack agent app. Updates and the All agents app have none. */
export function SlackPathProblems(input: MessagingBotsSaveInput, existing: MessagingBotRow | undefined, bots: readonly MessagingBotRow[]): MessagingBotsFieldError[] {
    if (existing || !input.AgentID) {
        return [];
    }
    const path = input.Path?.trim() ?? '';
    const taken = bots.some((bot) => bot.Platform === 'Slack' && bot.Path?.toLowerCase() === path.toLowerCase());
    return IsValidBotPath(path) && !taken ? [] : [{ Field: 'Path', Message: SLACK_PATH_TAKEN_MESSAGE }];
}

/**
 * The login problems of a Slack update that changes the App ID: the new app needs its own bot token
 * and signing secret, and its app-level token with Socket Mode. Other saves have none.
 */
export function SlackNewAppIDProblems(input: MessagingBotsSaveInput, existing: MessagingBotRow | undefined): MessagingBotsFieldError[] {
    const appID = typeof input.AppID === 'string' ? input.AppID.trim() : '';
    if (!existing || existing.AppID.trim().toUpperCase() === appID.toUpperCase()) {
        return [];
    }
    const errors: MessagingBotsFieldError[] = [];
    if (!input.BotToken) {
        errors.push({ Field: 'BotToken', Message: `Enter the Bot User OAuth Token. It starts with ${SLACK_BOT_TOKEN_PREFIX}.` });
    }
    if (!input.SigningSecret?.trim()) {
        errors.push({ Field: 'SigningSecret', Message: 'Enter the signing secret.' });
    }
    if (input.AppSettings?.SocketMode === true && !input.AppToken) {
        errors.push({ Field: 'AppToken', Message: `Socket Mode needs the app-level token. It starts with ${SLACK_APP_TOKEN_PREFIX}.` });
    }
    return errors;
}

/** The Slack credential values of a save. The app-level token is sent only with Socket Mode or when given. */
export function SlackLoginValues(input: MessagingBotsSaveInput): Record<string, string | null> {
    const login: Record<string, string | null> = { botToken: input.BotToken ?? null, signingSecret: input.SigningSecret ?? null };
    if (input.AppSettings?.SocketMode === true || input.AppToken) {
        login.appToken = input.AppToken ?? null;
    }
    return login;
}

/**
 * Checks a Slack bot token with `auth.test` and `bots.info`. The App ID of the token must equal the App ID.
 * `bot` is the loaded app of `input.BotID`, or null; its stored token and App ID fill empty input values.
 */
export async function CheckSlackAppLogin(
    input: MessagingBotsCheckLoginInput,
    bot: MJMessagingBotEntityExtended | null,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<MessagingBotsCheckLoginOutput> {
    const login = await slackLoginToCheck(input, bot, provider, user);
    if (typeof login === 'string') {
        return { Success: false, Message: login };
    }
    const result = await ReadSlackAppLogin(login.BotToken, (url, init) => fetch(url, init));
    if ('Message' in result) {
        return { Success: false, Message: result.Message };
    }
    if (login.AppID && result.AppID !== login.AppID) {
        return { Success: false, Message: 'The token belongs to another Slack app.' };
    }
    return { Success: true, Message: `Slack accepted the Bot User OAuth Token of app ${result.AppID}.` };
}

/** The token and App ID to check: the input values, with the app's stored values for empty ones. A string is a problem to show. */
async function slackLoginToCheck(
    input: MessagingBotsCheckLoginInput,
    bot: MJMessagingBotEntityExtended | null,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ BotToken: string; AppID: string } | string> {
    let stored: { AppID?: string; BotToken?: string } = {};
    if (bot) {
        await CredentialEngine.Instance.Config(false, user, provider);
        const values = await ReadMessagingBotLogin(bot, user, CredentialEngine.Instance);
        stored = { AppID: bot.AppID, BotToken: values.botToken };
    }
    const botToken = input.BotToken?.trim() || stored.BotToken || '';
    const appID = input.AppID?.trim() || stored.AppID || '';
    return botToken ? { BotToken: botToken, AppID: appID } : 'Enter the Bot User OAuth Token.';
}

/** Builds the Slack app manifest and the Slack link that makes a new app from it. */
export async function BuildSlackManifestOutput(
    input: MessagingBotsGetSlackManifestInput,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<MessagingBotsGetSlackManifestOutput> {
    await MessagingBotEngine.Instance.Config(false, user, provider);
    await AIEngineBase.Instance.Config(false, user, provider);
    const app = manifestApp(input);
    const socketMode = input.SocketMode === true;
    const rootPath = MessagingBotServerContext.Instance.GetSlackExtension()?.RootPath ?? DEFAULT_SLACK_ROOT_PATH;
    const baseURL = MessagingBotServerContext.Instance.EndpointURL(rootPath);
    const appURL = MessagingBotServerContext.Instance.EndpointURL(SlackAppSubpath(rootPath, app.Path));
    if (!socketMode && !(baseURL?.startsWith('https://') && appURL?.startsWith('https://'))) {
        throw new Error(SLACK_NO_HTTPS_MESSAGE);
    }
    const manifest = BuildSlackAppManifest({
        AppName: input.Name.trim(),
        ShortDescription: input.ShortDescription.trim(),
        LongDescription: input.FullDescription?.trim() || null,
        BackgroundColor: accentColor(),
        SendArtifactFiles: input.SendArtifactFiles === true,
        SocketMode: socketMode,
        EventsURL: socketMode ? null : appURL,
        InteractURL: socketMode ? null : `${appURL}/interact`,
        SlashCommands: app.IsMain ? await slashCommands(socketMode ? null : baseURL) : null,
    });
    return { Path: app.Path, ManifestJSON: JSON.stringify(manifest, null, 2), CreateAppURL: SlackCreateAppURL(manifest) };
}

/**
 * The path of the manifest's app and whether it is the All agents app. An existing app keeps its path;
 * a new agent app gets a free path made from the agent name.
 */
function manifestApp(input: MessagingBotsGetSlackManifestInput): { Path: string | null; IsMain: boolean } {
    const bots = MessagingBotEngine.Instance.Bots;
    if (input.BotID) {
        const existing = bots.find((bot) => UUIDsEqual(bot.ID, input.BotID));
        if (!existing) {
            throw new Error('The app was not found.');
        }
        if (existing.Platform !== 'Slack') {
            throw new Error('This app is not a Slack app.');
        }
        return { Path: existing.Path, IsMain: !existing.AgentID };
    }
    if (!input.AgentID) {
        return { Path: null, IsMain: true };
    }
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, input.AgentID));
    if (!agent) {
        throw new Error('The agent was not found.');
    }
    const takenPaths = bots.filter((bot) => bot.Platform === 'Slack' && bot.Path).map((bot) => bot.Path ?? '');
    return { Path: MakeBotPath(agent.Name ?? '', takenPaths), IsMain: false };
}

/** The App listing accent color, else the default accent. */
function accentColor(): string {
    const accent = MessagingBotEngine.Instance.TeamsPublisherDetails?.AccentColor;
    return accent && IsHexColor(accent) ? accent : DEFAULT_ICON_ACCENT;
}

/** The slash commands of the running All agents app, or none when its health cannot be read. A null base URL gives commands without a URL (Socket Mode). */
async function slashCommands(baseURL: string | null): Promise<SlackManifestSlashCommand[]> {
    try {
        const details = (await MessagingBotServerContext.Instance.GetSlackHealth())?.Details;
        return ReadSlashCommands(details).map((command) => ({ Command: command.Command, Description: `Ask ${command.AgentName}`, URL: baseURL ? `${baseURL}/slash` : null }));
    } catch (error) {
        LogError(`MessagingBots.GetSlackManifest: could not read the Slack slash commands: ${error instanceof Error ? error.message : String(error)}`);
        return [];
    }
}

/** The 512 px Slack app icon of an agent, or the MJ icon when no agent is given. */
export async function LoadSlackAppIcon(agentID: string | null | undefined, provider: IMetadataProvider, user: UserInfo): Promise<MessagingBotsGetIconOutput> {
    const request = agentID ? await LoadAgentIconRequest(agentID, user, provider) : MJ_ICON_REQUEST;
    if (!request) {
        throw new Error('The agent was not found.');
    }
    const icon = await GetAgentColorIcon(request, SLACK_APP_ICON_SIZE);
    return { PngBase64: Buffer.from(icon.Png).toString('base64'), Source: icon.Source };
}
