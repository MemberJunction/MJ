/**
 * Helpers for the `MessagingApps.*` remote operations: extension config inspection, endpoint URL
 * construction, entity permission checks, and Microsoft Bot Framework token verification.
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    IsGuid,
    IsValidTeamsTenant,
    MESSAGING_APPS_ENTITY,
    type MessagingAppsAppState,
    type MessagingAppsVerifyCredentialsOutput,
} from '@memberjunction/core-entities';
import type { ServerExtensionConfig } from '../config.js';

export const TEAMS_EXTENSION_DRIVER_CLASS = 'TeamsMessagingExtension';
export const DEFAULT_TEAMS_ROOT_PATH = '/webhook/teams';

export const SLACK_EXTENSION_DRIVER_CLASS = 'SlackMessagingExtension';
export const DEFAULT_SLACK_ROOT_PATH = '/webhook/slack';

/** Bot Framework OAuth scope used to verify Microsoft Teams credentials. */
export const BOT_FRAMEWORK_SCOPE = 'https://api.botframework.com/.default';

const LOGIN_CHECK_TIMEOUT_MS = 15_000;

export interface TeamsExtensionInfo {
    RootPath: string;
    ExplorerBaseURL: string | null;
    AllowedAgentIDs: string[] | undefined;
}

export interface SlackExtensionInfo {
    RootPath: string;
}

export interface SlackSlashCommandInfo {
    Command: string;
    AgentName: string;
}

export type MessagingAppsAccess = 'read' | 'create' | 'update' | 'createOrUpdate' | 'delete';

export interface TeamsLoginToCheck {
    ExternalAppID: string;
    TenantID: string;
    Secret: string;
}

function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
        end--;
    }
    return value.slice(0, end);
}

/** Returns enabled Teams extension settings from `serverExtensions[]`, or null when disabled/absent. */
export function FindTeamsExtension(
    extensions: readonly ServerExtensionConfig[],
    env: { MJ_EXPLORER_BASE_URL?: string },
): TeamsExtensionInfo | null {
    const entry = extensions.find((extension) => extension.DriverClass === TEAMS_EXTENSION_DRIVER_CLASS);
    if (!entry || entry.Enabled === false) {
        return null;
    }
    const settings = entry.Settings ?? {};
    const explorer =
        typeof settings.ExplorerBaseURL === 'string' && settings.ExplorerBaseURL.trim()
            ? settings.ExplorerBaseURL.trim()
            : env.MJ_EXPLORER_BASE_URL?.trim() || null;
    const allowed = settings.AllowedAgentIDs;
    return {
        RootPath: entry.RootPath?.trim() || DEFAULT_TEAMS_ROOT_PATH,
        ExplorerBaseURL: explorer,
        AllowedAgentIDs: isStringArray(allowed) ? [...allowed] : undefined,
    };
}

/** Returns enabled Slack extension settings from `serverExtensions[]`, or null when disabled/absent. */
export function FindSlackExtension(extensions: readonly ServerExtensionConfig[]): SlackExtensionInfo | null {
    const entry = extensions.find((extension) => extension.DriverClass === SLACK_EXTENSION_DRIVER_CLASS);
    if (!entry || entry.Enabled === false) {
        return null;
    }
    return { RootPath: entry.RootPath?.trim() || DEFAULT_SLACK_ROOT_PATH };
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Extracts the hostname from a URL for Teams manifest `validDomains`. */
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

/** Builds a Teams webhook subpath under MJAPI's base path. */
export function TeamsAppEndpointSubpath(rootPath: string, webhookPath: string | null): string {
    const root = trimTrailingSlashes(rootPath);
    return webhookPath ? `${root}/${webhookPath}` : root;
}

/** Builds a Slack webhook subpath under MJAPI's base path. */
export function SlackAppEndpointSubpath(rootPath: string, webhookPath: string | null): string {
    const root = trimTrailingSlashes(rootPath);
    return webhookPath ? `${root}/apps/${webhookPath}` : root;
}

/** Checks the caller's entity permission on `MJ: Messaging Apps`. */
export function HasMessagingAppsAccess(provider: IMetadataProvider | undefined, user: UserInfo | undefined, access: MessagingAppsAccess): boolean {
    const permissions = user ? provider?.EntityByName(MESSAGING_APPS_ENTITY)?.GetUserPermisions(user) : undefined;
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
 * Verifies Microsoft Teams app credentials by requesting a Bot Framework OAuth token.
 * The returned message never includes the client secret.
 */
export async function CheckMicrosoftLogin(login: TeamsLoginToCheck, fetchFn: typeof fetch = fetch): Promise<MessagingAppsVerifyCredentialsOutput> {
    if (!IsGuid(login.ExternalAppID)) {
        return { Success: false, Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' };
    }
    if (!IsValidTeamsTenant(login.TenantID)) {
        return { Success: false, Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant app.' };
    }
    const url = `https://login.microsoftonline.com/${encodeURIComponent(login.TenantID.trim())}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: login.ExternalAppID.trim(),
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

const APP_STATE_VALUES: ReadonlySet<string> = new Set(['Running', 'Disabled', 'Failed']);

/** Parses live app states from extension health details (`Details.apps`). */
export function ReadAppStates(details: Record<string, unknown> | undefined): MessagingAppsAppState[] {
    const apps = details?.apps;
    return Array.isArray(apps) ? apps.flatMap((item: unknown) => toAppState(item)) : [];
}

function toAppState(item: unknown): MessagingAppsAppState[] {
    if (typeof item !== 'object' || item === null) {
        return [];
    }
    const { AppID: appID, WebhookPath: webhookPath, State: state, Reason: reason } = item as Record<string, unknown>;
    if (typeof appID !== 'string' || !isWebhookPath(webhookPath) || !isAppStateValue(state)) {
        return [];
    }
    return [{ AppID: appID, WebhookPath: webhookPath, State: state, Reason: typeof reason === 'string' ? reason : null }];
}

function isWebhookPath(value: unknown): value is string | null {
    return value === null || typeof value === 'string';
}

function isAppStateValue(value: unknown): value is MessagingAppsAppState['State'] {
    return typeof value === 'string' && APP_STATE_VALUES.has(value);
}

interface RefreshableAppExtension {
    RefreshApps(): Promise<void>;
}

/** Triggers `RefreshApps()` on a running messaging extension if supported. */
export async function RefreshExtensionApps(extension: object | undefined): Promise<void> {
    if (extension && typeof (extension as Partial<RefreshableAppExtension>).RefreshApps === 'function') {
        await (extension as RefreshableAppExtension).RefreshApps();
    }
}

/** Reads Slack slash commands from extension health details (`Details.SlashCommands`). */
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
