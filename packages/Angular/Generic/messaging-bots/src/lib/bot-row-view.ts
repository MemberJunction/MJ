import type {
    MessagingBotsBotState,
    MessagingBotsGetSetupInfoOutput,
    MessagingBotsPlatform,
    MessagingBotsPlatformInfo,
    MJMessagingBotEntity,
} from '@memberjunction/core-entities';
import { PLATFORM_TEXTS } from './platform-texts';

/** The setup entry of a platform. The platform is off when the setup has no entry for it. */
export function PlatformInfoFor(setup: MessagingBotsGetSetupInfoOutput | null, platform: MessagingBotsPlatform): MessagingBotsPlatformInfo {
    return setup?.Platforms.find((entry) => entry.Platform === platform) ?? { Platform: platform, Enabled: false, EndpointBaseURL: null, States: [] };
}

/** The state an app row shows. `Active` means the server gave no live state. */
export type BotRowState = 'Running' | 'Failed' | 'Disabled' | 'Active';

/** An action in the per-row menu. `Download` gets the Teams app; `OpenInPlatform` and `DownloadIcon` are for Slack. */
export type BotMenuAction = 'Edit' | 'CopyEndpoint' | 'Download' | 'OpenInPlatform' | 'DownloadIcon' | 'ToggleStatus' | 'Delete';

/** The label of the turn off action and the turn on action. */
export type ToggleLabel = 'Turn off' | 'Turn on';

/** One item of the per-row menu. */
export interface BotMenuItem {
    Action: BotMenuAction;
    Label: string;
}

/** The bot fields a row uses. */
export interface BotRowInput {
    ID: string;
    Name: string;
    AgentID: string | null;
    AppID: string;
    Path: string | null;
    Status: MJMessagingBotEntity['Status'];
    AppVersion: string;
    SendsFiles: boolean;
    /** Slack only: the app connects with Socket Mode and has no request URL. */
    SocketMode: boolean;
}

/** The page data that all rows share. */
export interface BotRowContext {
    Platform: MessagingBotsPlatform;
    /** Null when the platform is off in the server. */
    EndpointBaseURL: string | null;
    States: readonly MessagingBotsBotState[];
    AgentName: (agentID: string) => string;
    CanUpdate: boolean;
    CanDelete: boolean;
}

/** What one row of the bot list shows. */
export interface BotRowView {
    ID: string;
    Name: string;
    AgentID: string | null;
    AppID: string;
    AgentLabel: string;
    IsMain: boolean;
    State: BotRowState;
    Reason: string | null;
    EndpointURL: string | null;
    AppVersion: string;
    SendsFiles: boolean;
    MenuActions: BotMenuAction[];
    MenuItems: BotMenuItem[];
    ToggleLabel: ToggleLabel;
    ShowFixLogin: boolean;
}

/** The agent label of the All agents app. */
export const MAIN_BOT_AGENT_LABEL = 'All agents';

/**
 * The endpoint of an app path: the base URL, plus the path for an agent app. Slack agent apps are under `/apps/`.
 * Null when the platform is off in the server.
 */
export function EndpointFor(baseURL: string | null, path: string | null, platform: MessagingBotsPlatform = 'Teams'): string | null {
    if (!baseURL) {
        return null;
    }
    const base = baseURL.replace(/\/+$/, '');
    if (!path) {
        return base;
    }
    return platform === 'Slack' ? `${base}/apps/${path}` : `${base}/${path}`;
}

/** The Slack page of a Slack app. */
export function SlackAppPageURL(appID: string): string {
    return `https://api.slack.com/apps/${encodeURIComponent(appID.trim())}`;
}

function samePath(a: string | null, b: string | null): boolean {
    if (a === null || b === null) {
        return a === b;
    }
    return a.toLowerCase() === b.toLowerCase();
}

/** The state to show for a bot. A disabled record is always `Disabled`. */
export function LiveState(
    bot: Pick<BotRowInput, 'Path' | 'Status'>,
    states: readonly MessagingBotsBotState[],
): { State: BotRowState; Reason: string | null } {
    if (bot.Status === 'Disabled') {
        return { State: 'Disabled', Reason: null };
    }
    const match = states.find((state) => samePath(state.Path, bot.Path));
    return match ? { State: match.State, Reason: match.Reason ?? null } : { State: 'Active', Reason: null };
}

function menuActions(endpointURL: string | null, context: BotRowContext): BotMenuAction[] {
    const actions: BotMenuAction[] = [];
    if (context.CanUpdate) {
        actions.push('Edit');
    }
    if (endpointURL) {
        actions.push('CopyEndpoint');
    }
    if (context.Platform === 'Slack') {
        actions.push('OpenInPlatform', 'DownloadIcon');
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
export function MenuLabel(platform: MessagingBotsPlatform, action: BotMenuAction, toggleLabel: ToggleLabel): string {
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
        case 'DownloadIcon':
            return 'Download icon';
        case 'ToggleStatus':
            return toggleLabel;
        default:
            return texts.RemoveAction;
    }
}

/** The endpoint of a row. A Slack app with Socket Mode has none. */
function rowEndpoint(bot: BotRowInput, context: BotRowContext): string | null {
    if (context.Platform === 'Slack' && bot.SocketMode) {
        return null;
    }
    return EndpointFor(context.EndpointBaseURL, bot.Path, context.Platform);
}

/** The rows of the app list: the All agents app first, then the agent apps by name. */
export function BuildBotRows(bots: readonly BotRowInput[], context: BotRowContext): BotRowView[] {
    const sorted = [...bots].sort((a, b) => {
        const aMain = a.AgentID ? 1 : 0;
        const bMain = b.AgentID ? 1 : 0;
        return aMain - bMain || a.Name.localeCompare(b.Name);
    });
    return sorted.map((bot) => {
        const live = LiveState(bot, context.States);
        const endpointURL = rowEndpoint(bot, context);
        const actions = menuActions(endpointURL, context);
        const toggleLabel: ToggleLabel = bot.Status === 'Disabled' ? 'Turn on' : 'Turn off';
        return {
            ID: bot.ID,
            Name: bot.Name,
            AgentID: bot.AgentID,
            AppID: bot.AppID,
            AgentLabel: bot.AgentID ? context.AgentName(bot.AgentID) : MAIN_BOT_AGENT_LABEL,
            IsMain: !bot.AgentID,
            State: live.State,
            Reason: live.Reason,
            EndpointURL: endpointURL,
            AppVersion: bot.AppVersion,
            SendsFiles: bot.SendsFiles,
            MenuActions: actions,
            MenuItems: actions.map((action) => ({ Action: action, Label: MenuLabel(context.Platform, action, toggleLabel) })),
            ToggleLabel: toggleLabel,
            ShowFixLogin: live.State === 'Failed' && context.CanUpdate,
        };
    });
}

/** The counts in the setup summary: running apps and failed apps. */
export function SetupCounts(rows: readonly BotRowView[]): { Running: number; NeedAttention: number } {
    return {
        Running: rows.filter((row) => row.State === 'Running').length,
        NeedAttention: rows.filter((row) => row.State === 'Failed').length,
    };
}
