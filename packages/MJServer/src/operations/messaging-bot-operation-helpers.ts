/**
 * Helpers of the `MessagingBots.*` operations: the Teams extension settings, endpoint paths,
 * entity permission checks and the Microsoft login check.
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsGuid, IsValidBotTenant, MESSAGING_BOTS_ENTITY, type MessagingBotsBotState, type MessagingBotsCheckLoginOutput } from '@memberjunction/core-entities';
import type { ServerExtensionConfig } from '../config.js';

/** The `DriverClass` of the Teams entry in `serverExtensions[]`. */
export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';

/** The main bot route when the Teams entry has no `RootPath`. */
export const DEFAULT_TEAMS_ROOT_PATH = '/webhook/teams';

/** The `DriverClass` of the Slack entry in `serverExtensions[]`. */
export const SLACK_EXTENSION_DRIVER_CLASS = 'SlackMessagingExtension';

/** The All agents app route when the Slack entry has no `RootPath`. */
export const DEFAULT_SLACK_ROOT_PATH = '/webhook/slack';

/** The token scope of the Bot Framework. A token for it proves the App ID, tenant and secret work together. */
export const BOT_FRAMEWORK_SCOPE = 'https://api.botframework.com/.default';

/** Microsoft's token endpoint answers within a few seconds; 15 seconds stops a hung request without failing a slow one. */
const LOGIN_CHECK_TIMEOUT_MS = 15_000;

/** The Teams extension settings that the operations use. */
export interface TeamsExtensionInfo {
    RootPath: string;
    ExplorerBaseURL: string | null;
    /** Main bot only. Undefined when the setting is not a list of strings. */
    AllowedAgentIDs: string[] | undefined;
}

/** The Slack extension settings that the operations use. */
export interface SlackExtensionInfo {
    RootPath: string;
}

/** A slash command of the running All agents Slack app. */
export interface SlackSlashCommandInfo {
    Command: string;
    AgentName: string;
}

/** The entity permission an operation needs on `MJ: Messaging Bots`. */
export type MessagingBotsAccess = 'read' | 'create' | 'update' | 'createOrUpdate' | 'delete';

/** A bot login to check. */
export interface BotLoginToCheck {
    AppID: string;
    TenantID: string;
    Secret: string;
}

/** The Teams entry of the server extensions, or null when it is missing or turned off. */
export function FindTeamsExtension(
    extensions: readonly ServerExtensionConfig[],
    env: { MJ_EXPLORER_BASE_URL?: string },
): TeamsExtensionInfo | null {
    const entry = extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    if (!entry || entry.Enabled === false) {
        return null;
    }
    const settings = entry.Settings ?? {};
    const explorer = typeof settings.ExplorerBaseURL === 'string' && settings.ExplorerBaseURL.trim() ? settings.ExplorerBaseURL.trim() : env.MJ_EXPLORER_BASE_URL?.trim() || null;
    const allowed = settings.AllowedAgentIDs;
    return {
        RootPath: entry.RootPath?.trim() || DEFAULT_TEAMS_ROOT_PATH,
        ExplorerBaseURL: explorer,
        AllowedAgentIDs: isStringArray(allowed) ? [...allowed] : undefined,
    };
}

/** The Slack entry of the server extensions, or null when it is missing or turned off. */
export function FindSlackExtension(extensions: readonly ServerExtensionConfig[]): SlackExtensionInfo | null {
    const entry = extensions.find((extension) => extension.DriverClass === SLACK_EXTENSION_DRIVER_CLASS);
    if (!entry || entry.Enabled === false) {
        return null;
    }
    return { RootPath: entry.RootPath?.trim() || DEFAULT_SLACK_ROOT_PATH };
}

/** Narrows a value read from the server extension settings. */
function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The host of a URL as the app's valid domain list. Empty when there is no valid URL. */
export function ValidDomainsFromURL(url: string | null): string[] {
    if (!url) {
        return [];
    }
    try {
        return [new URL(url).host];
    } catch {
        return [];
    }
}

/** The route of a bot under MJAPI's base path: the root path, plus `/<path>` for an agent bot. */
export function BotEndpointSubpath(rootPath: string, botPath: string | null): string {
    const root = rootPath.replace(/\/+$/, '');
    return botPath ? `${root}/${botPath}` : root;
}

/** True when the user has the entity permission on `MJ: Messaging Bots`. */
export function HasMessagingBotsAccess(provider: IMetadataProvider | undefined, user: UserInfo | undefined, access: MessagingBotsAccess): boolean {
    const permissions = user ? provider?.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(user) : undefined;
    if (!permissions) {
        return false;
    }
    switch (access) {
        case 'read':
            return permissions.CanRead;
        case 'create':
            return permissions.CanCreate;
        case 'update':
            return permissions.CanUpdate;
        case 'createOrUpdate':
            return permissions.CanCreate || permissions.CanUpdate;
        case 'delete':
            return permissions.CanDelete;
    }
}

/**
 * Asks Microsoft for a Bot Framework token with the login. Returns Microsoft's first error line
 * when the login fails. The result never holds the secret.
 */
export async function CheckMicrosoftLogin(login: BotLoginToCheck, fetchFn: typeof fetch = fetch): Promise<MessagingBotsCheckLoginOutput> {
    if (!IsGuid(login.AppID)) {
        return { Success: false, Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' };
    }
    if (!IsValidBotTenant(login.TenantID)) {
        return { Success: false, Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant bot.' };
    }
    const url = `https://login.microsoftonline.com/${encodeURIComponent(login.TenantID.trim())}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: login.AppID.trim(),
        client_secret: login.Secret,
        scope: BOT_FRAMEWORK_SCOPE,
    });
    try {
        const response = await fetchFn(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: AbortSignal.timeout(LOGIN_CHECK_TIMEOUT_MS),
        });
        if (response.ok) {
            return { Success: true, Message: 'Microsoft accepted the App ID, tenant ID and client secret.' };
        }
        return { Success: false, Message: await microsoftErrorText(response) };
    } catch (error) {
        return { Success: false, Message: `Could not reach Microsoft: ${error instanceof Error ? error.message : String(error)}` };
    }
}

async function microsoftErrorText(response: Response): Promise<string> {
    const parsed: { error?: string; error_description?: string } | null = await response.json().catch(() => null);
    const firstLine = parsed?.error_description?.split(/\r?\n/)[0]?.trim();
    return firstLine || parsed?.error || `Microsoft returned HTTP ${response.status}.`;
}

const BOT_STATE_VALUES: ReadonlySet<string> = new Set(['Running', 'Disabled', 'Failed']);

/** The app states in the Teams or Slack extension health details (`Details.bots`). Items with a wrong shape are skipped. */
export function ReadBotStates(details: Record<string, unknown> | undefined): MessagingBotsBotState[] {
    const bots = details?.bots;
    return Array.isArray(bots) ? bots.flatMap((item: unknown) => toBotState(item)) : [];
}

function toBotState(item: unknown): MessagingBotsBotState[] {
    if (typeof item !== 'object' || item === null) {
        return [];
    }
    const { Path: path, State: state, Reason: reason } = item as Record<string, unknown>;
    if (!isBotPath(path) || !isBotStateValue(state)) {
        return [];
    }
    return [{ Path: path, State: state, Reason: typeof reason === 'string' ? reason : null }];
}

function isBotPath(value: unknown): value is string | null {
    return value === null || typeof value === 'string';
}

function isBotStateValue(value: unknown): value is MessagingBotsBotState['State'] {
    return typeof value === 'string' && BOT_STATE_VALUES.has(value);
}

/** An extension that can load its bot records again on request. */
interface RefreshableBotExtension {
    RefreshBots(): Promise<void>;
}

function isRefreshableBotExtension(extension: object): extension is RefreshableBotExtension {
    return typeof (extension as Partial<RefreshableBotExtension>).RefreshBots === 'function';
}

/** Waits for the extension to load its bot records again. Does nothing when the extension is missing or cannot do this. */
export async function RefreshExtensionBots(extension: object | undefined): Promise<void> {
    if (extension && isRefreshableBotExtension(extension)) {
        await extension.RefreshBots();
    }
}

/** An extension that can load its app records again on request. */
interface RefreshableAppExtension {
    RefreshApps(): Promise<void>;
}

function isRefreshableAppExtension(extension: object): extension is RefreshableAppExtension {
    return typeof (extension as Partial<RefreshableAppExtension>).RefreshApps === 'function';
}

/** Waits for the extension to load its app records again. Does nothing when the extension is missing or cannot do this. */
export async function RefreshExtensionApps(extension: object | undefined): Promise<void> {
    if (extension && isRefreshableAppExtension(extension)) {
        await extension.RefreshApps();
    }
}

/** The slash commands in the Slack extension health details (`Details.SlashCommands`). Items with a wrong shape are skipped. */
export function ReadSlashCommands(details: Record<string, unknown> | undefined): SlackSlashCommandInfo[] {
    const commands = details?.SlashCommands;
    return Array.isArray(commands) ? commands.flatMap((item: unknown) => toSlashCommand(item)) : [];
}

function toSlashCommand(item: unknown): SlackSlashCommandInfo[] {
    if (typeof item !== 'object' || item === null) {
        return [];
    }
    const { Command: command, AgentName: agentName } = item as Record<string, unknown>;
    return typeof command === 'string' && typeof agentName === 'string' ? [{ Command: command, AgentName: agentName }] : [];
}
