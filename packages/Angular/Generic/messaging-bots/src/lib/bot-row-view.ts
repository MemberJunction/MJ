import type { MessagingBotsBotState, MessagingBotsGetSetupInfoOutput, MessagingBotsPlatformInfo, MJMessagingBotEntity } from '@memberjunction/core-entities';

/** The Teams entry of the setup. Teams is off when the setup has no Teams entry. */
export function TeamsPlatformInfo(setup: MessagingBotsGetSetupInfoOutput | null): MessagingBotsPlatformInfo {
    return setup?.Platforms.find((entry) => entry.Platform === 'Teams') ?? { Platform: 'Teams', Enabled: false, EndpointBaseURL: null, States: [] };
}

/** The state a bot row shows. `Active` means the server gave no live state. */
export type BotRowState = 'Running' | 'Failed' | 'Disabled' | 'Active';

/** An action in the per-row menu. */
export type BotMenuAction = 'Edit' | 'CopyEndpoint' | 'Download' | 'ToggleStatus' | 'Delete';

/** The bot fields a row uses. */
export interface BotRowInput {
    ID: string;
    Name: string;
    AgentID: string | null;
    Path: string | null;
    Status: MJMessagingBotEntity['Status'];
    AppVersion: string;
    SendsFiles: boolean;
}

/** The page data that all rows share. */
export interface BotRowContext {
    /** Null when Teams is off in the server. */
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
    AgentLabel: string;
    IsMain: boolean;
    State: BotRowState;
    Reason: string | null;
    EndpointURL: string | null;
    AppVersion: string;
    SendsFiles: boolean;
    MenuActions: BotMenuAction[];
    ToggleLabel: 'Disable' | 'Enable';
    ShowFixLogin: boolean;
}

/** The agent label of the main bot, which answers for all agents. */
export const MAIN_BOT_AGENT_LABEL = 'All agents (main bot)';

/** The messaging endpoint of a bot path. Null when Teams is off in the server. */
export function EndpointFor(baseURL: string | null, path: string | null): string | null {
    if (!baseURL) {
        return null;
    }
    const base = baseURL.replace(/\/+$/, '');
    return path ? `${base}/${path}` : base;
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
    if (context.CanUpdate) {
        actions.push('Download', 'ToggleStatus');
    }
    if (context.CanDelete) {
        actions.push('Delete');
    }
    return actions;
}

/** The rows of the bot list: the main bot first, then the agent bots by name. */
export function BuildBotRows(bots: readonly BotRowInput[], context: BotRowContext): BotRowView[] {
    const sorted = [...bots].sort((a, b) => {
        const aMain = a.AgentID ? 1 : 0;
        const bMain = b.AgentID ? 1 : 0;
        return aMain - bMain || a.Name.localeCompare(b.Name);
    });
    return sorted.map((bot) => {
        const live = LiveState(bot, context.States);
        const endpointURL = EndpointFor(context.EndpointBaseURL, bot.Path);
        return {
            ID: bot.ID,
            Name: bot.Name,
            AgentID: bot.AgentID,
            AgentLabel: bot.AgentID ? context.AgentName(bot.AgentID) : MAIN_BOT_AGENT_LABEL,
            IsMain: !bot.AgentID,
            State: live.State,
            Reason: live.Reason,
            EndpointURL: endpointURL,
            AppVersion: bot.AppVersion,
            SendsFiles: bot.SendsFiles,
            MenuActions: menuActions(endpointURL, context),
            ToggleLabel: bot.Status === 'Disabled' ? 'Enable' : 'Disable',
            ShowFixLogin: live.State === 'Failed' && context.CanUpdate,
        };
    });
}

/** The counts in the setup summary: running bots and failed bots. */
export function SetupCounts(rows: readonly BotRowView[]): { Running: number; NeedAttention: number } {
    return {
        Running: rows.filter((row) => row.State === 'Running').length,
        NeedAttention: rows.filter((row) => row.State === 'Failed').length,
    };
}
