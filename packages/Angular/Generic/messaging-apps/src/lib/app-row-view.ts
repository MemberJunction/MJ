import {
    NormalizeMessagingProviderName,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppsAppState,
    type MessagingAppsGetStatusOutput,
    type MessagingAppsPlatform,
    type MessagingAppsProviderInfo,
    type MJMessagingAppEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { PLATFORM_TEXTS } from './platform-texts';

/** Removes trailing forward slashes in linear time. */
function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
        end--;
    }
    return value.slice(0, end);
}

/** The status entry of a platform. The platform is off when the status has no entry for it. */
export function ProviderInfoFor(status: MessagingAppsGetStatusOutput | null, platform: MessagingAppsPlatform): MessagingAppsProviderInfo {
    return (
        status?.Providers.find((entry) => NormalizeMessagingProviderName(entry.ProviderName) === platform) ?? {
            ProviderID: '',
            ProviderName: platform,
            Enabled: false,
            EndpointBaseURL: null,
            States: [],
        }
    );
}

/** The state an app row shows. `Active` means the server gave no live state. */
export type AppRowState = 'Running' | 'Failed' | 'Disabled' | 'Active';

/** An action in the per-row menu. `Download` gets the Teams app; `OpenInPlatform` is for Slack. */
export type AppMenuAction = 'Edit' | 'CopyEndpoint' | 'Download' | 'OpenInPlatform' | 'ToggleStatus' | 'Delete';

/** The label of the turn off action and the turn on action. */
export type ToggleLabel = 'Turn off' | 'Turn on';

/** One item of the per-row menu. */
export interface AppMenuItem {
    Action: AppMenuAction;
    Label: string;
}

/** The app fields a row uses. */
export interface AppRowInput {
    ID: string;
    Name: string;
    RoutingMode: MJMessagingAppEntity['RoutingMode'];
    AgentIDs: string[];
    ExternalAppID: string;
    WebhookPath: string | null;
    Status: MJMessagingAppEntity['Status'];
    AppVersion: string;
    SendsFiles: boolean;
    /** Slack only: the app connects with Socket Mode and has no request URL. */
    SocketMode: boolean;
}

/** The page data that all rows share. */
export interface AppRowContext {
    Platform: MessagingAppsPlatform;
    /** Null when the platform is off in the server. */
    EndpointBaseURL: string | null;
    States: readonly MessagingAppsAppState[];
    AgentName: (agentID: string) => string;
    CanUpdate: boolean;
    CanDelete: boolean;
}

/** What one row of the app list shows. */
export interface AppRowView {
    ID: string;
    Name: string;
    PrimaryAgentID: string | null;
    AgentIDs: string[];
    ExternalAppID: string;
    AgentLabel: string;
    IsAllAgents: boolean;
    State: AppRowState;
    Reason: string | null;
    EndpointURL: string | null;
    AppVersion: string;
    SendsFiles: boolean;
    MenuActions: AppMenuAction[];
    MenuItems: AppMenuItem[];
    ToggleLabel: ToggleLabel;
    ShowFixLogin: boolean;
}

/** The agent label of the All agents app. */
export const ALL_AGENTS_LABEL = 'All agents';

/**
 * The endpoint of an app path: the base URL, plus the path for an assigned-agents app. Slack apps with a path are under `/apps/`.
 * Null when the platform is off in the server.
 */
export function EndpointFor(baseURL: string | null, webhookPath: string | null, platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME): string | null {
    if (!baseURL) {
        return null;
    }
    const base = trimTrailingSlashes(baseURL);
    if (!webhookPath) {
        return base;
    }
    return platform === SLACK_PROVIDER_NAME ? `${base}/apps/${webhookPath}` : `${base}/${webhookPath}`;
}

/** The Slack page of a Slack app. */
export function SlackAppPageURL(externalAppID: string): string {
    return `https://api.slack.com/apps/${encodeURIComponent(externalAppID.trim())}`;
}

function samePath(a: string | null, b: string | null): boolean {
    if (a === null || b === null) {
        return a === b;
    }
    return a.toLowerCase() === b.toLowerCase();
}

/** The state to show for an app. A disabled record is always `Disabled`. */
export function LiveState(
    app: Pick<AppRowInput, 'ID' | 'WebhookPath' | 'Status'>,
    states: readonly MessagingAppsAppState[],
): { State: AppRowState; Reason: string | null } {
    if (app.Status === 'Disabled') {
        return { State: 'Disabled', Reason: null };
    }
    const match =
        (app.ID ? states.find((state) => UUIDsEqual(state.AppID, app.ID)) : undefined) ??
        states.find((state) => samePath(state.WebhookPath, app.WebhookPath));
    return match ? { State: match.State, Reason: match.Reason ?? null } : { State: 'Active', Reason: null };
}

function menuActions(endpointURL: string | null, context: AppRowContext): AppMenuAction[] {
    const actions: AppMenuAction[] = [];
    if (context.CanUpdate) {
        actions.push('Edit');
    }
    if (endpointURL) {
        actions.push('CopyEndpoint');
    }
    if (context.Platform === SLACK_PROVIDER_NAME) {
        actions.push('OpenInPlatform');
    } else if (context.CanUpdate) {
        actions.push('Download');
    }
    if (context.CanUpdate) {
        actions.push('ToggleStatus');
    }
    if (context.CanDelete) {
        actions.push('Delete');
    }
    return actions;
}

/** The label of a menu action on a platform. */
export function MenuLabel(platform: MessagingAppsPlatform, action: AppMenuAction, toggleLabel: ToggleLabel): string {
    const texts = PLATFORM_TEXTS[platform];
    switch (action) {
        case 'Edit':
            return 'Edit';
        case 'CopyEndpoint':
            return texts.CopyEndpointLabel;
        case 'Download':
            return 'Download Teams app';
        case 'OpenInPlatform':
            return `Open in ${texts.Name}`;
        case 'ToggleStatus':
            return toggleLabel;
        default:
            return texts.RemoveAction;
    }
}

/** The endpoint of a row. A Slack app with Socket Mode has none. */
function rowEndpoint(app: AppRowInput, context: AppRowContext): string | null {
    if (context.Platform === SLACK_PROVIDER_NAME && app.SocketMode) {
        return null;
    }
    return EndpointFor(context.EndpointBaseURL, app.WebhookPath, context.Platform);
}

/** The rows of the app list: All agents apps first, then assigned-agent apps by name. */
export function BuildAppRows(apps: readonly AppRowInput[], context: AppRowContext): AppRowView[] {
    const sorted = [...apps].sort((a, b) => {
        const aRank = a.RoutingMode === 'All Agents' ? 0 : 1;
        const bRank = b.RoutingMode === 'All Agents' ? 0 : 1;
        return aRank - bRank || a.Name.localeCompare(b.Name);
    });
    return sorted.map((app) => {
        const live = LiveState(app, context.States);
        const endpointURL = rowEndpoint(app, context);
        const actions = menuActions(endpointURL, context);
        const toggleLabel: ToggleLabel = app.Status === 'Disabled' ? 'Turn on' : 'Turn off';
        const isAllAgents = app.RoutingMode === 'All Agents';
        const agentIDs = isAllAgents ? [] : [...app.AgentIDs];
        const agentLabel = isAllAgents || agentIDs.length === 0 ? ALL_AGENTS_LABEL : agentIDs.map((id) => context.AgentName(id)).join(', ');
        return {
            ID: app.ID,
            Name: app.Name,
            PrimaryAgentID: agentIDs[0] ?? null,
            AgentIDs: agentIDs,
            ExternalAppID: app.ExternalAppID,
            AgentLabel: agentLabel,
            IsAllAgents: isAllAgents,
            State: live.State,
            Reason: live.Reason,
            EndpointURL: endpointURL,
            AppVersion: app.AppVersion,
            SendsFiles: app.SendsFiles,
            MenuActions: actions,
            MenuItems: actions.map((action) => ({ Action: action, Label: MenuLabel(context.Platform, action, toggleLabel) })),
            ToggleLabel: toggleLabel,
            ShowFixLogin: live.State === 'Failed' && context.CanUpdate,
        };
    });
}

/** The counts in the setup summary: running apps and failed apps. */
export function SetupCounts(rows: readonly AppRowView[]): { Running: number; NeedAttention: number } {
    return {
        Running: rows.filter((row) => row.State === 'Running').length,
        NeedAttention: rows.filter((row) => row.State === 'Failed').length,
    };
}
