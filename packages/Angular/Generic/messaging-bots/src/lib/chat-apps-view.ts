import type { BotRowView } from './bot-row-view';

/** How many agents the "Ready to publish" card shows before "Show all agents". */
export const READY_AGENTS_PREVIEW_COUNT = 3; // the approved page design shows three

/** The text under "Teams is on": the running bots, then the bots that need attention. */
export function SetupSummaryText(counts: { Running: number; NeedAttention: number }): string {
    const running =
        counts.Running === 0 ? 'No bots running' : `${counts.Running} ${counts.Running === 1 ? 'bot' : 'bots'} running`;
    if (counts.NeedAttention === 0) {
        return running;
    }
    return `${running} · ${counts.NeedAttention} ${counts.NeedAttention === 1 ? 'needs' : 'need'} attention`;
}

/** A URL with no protocol and no last slash, to show as a link text. */
export function ShortURL(url: string | null | undefined): string {
    return (url ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

/** The agents that the "Ready to publish" card shows. */
export function ReadyAgentsShown<T>(agents: readonly T[], showAll: boolean): T[] {
    return showAll ? [...agents] : agents.slice(0, READY_AGENTS_PREVIEW_COUNT);
}

/** The line under the bot name in a bot row. */
export function BotRowSubtitle(row: Pick<BotRowView, 'IsMain' | 'AgentLabel'>): string {
    return row.IsMain ? 'Reaches all agents' : `Agent: ${row.AgentLabel}`;
}
