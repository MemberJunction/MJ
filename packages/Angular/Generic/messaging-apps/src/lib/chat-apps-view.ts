import type { AppRowView } from './app-row-view';

/** How many agents the "not in yet" card shows before "Show all agents". */
export const READY_AGENTS_PREVIEW_COUNT = 3; // the approved page design shows three

/** Removes trailing forward slashes in linear time. */
function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
        end--;
    }
    return value.slice(0, end);
}

/** The text under "Teams is on": the running apps, then the apps that need attention. */
export function SetupSummaryText(counts: { Running: number; NeedAttention: number }): string {
    const running =
        counts.Running === 0 ? 'No apps running' : `${counts.Running} ${counts.Running === 1 ? 'app' : 'apps'} running`;
    if (counts.NeedAttention === 0) {
        return running;
    }
    return `${running} · ${counts.NeedAttention} ${counts.NeedAttention === 1 ? 'needs' : 'need'} attention`;
}

/** A URL with no protocol and no last slash, to show as a link text. */
export function ShortURL(url: string | null | undefined): string {
    return trimTrailingSlashes((url ?? '').trim().replace(/^https?:\/\//i, ''));
}

/** The agents that the "not in yet" card shows. */
export function ReadyAgentsShown<T>(agents: readonly T[], showAll: boolean): T[] {
    return showAll ? [...agents] : agents.slice(0, READY_AGENTS_PREVIEW_COUNT);
}

/** The line under the app name in an app row. */
export function AppRowSubtitle(row: Pick<AppRowView, 'IsAllAgents' | 'AgentLabel' | 'AgentIDs'>): string {
    if (row.IsAllAgents) {
        return 'Reaches all agents';
    }
    return row.AgentIDs.length > 1 ? `Agents: ${row.AgentLabel}` : `Agent: ${row.AgentLabel}`;
}

/** What the Agent Relay platform page has loaded. */
export interface ChatAppsLoadState {
    /** The last app load succeeded. */
    AppsLoaded: boolean;
    /** The last status load succeeded. */
    SetupLoaded: boolean;
    AppCount: number;
    HasPublisher: boolean;
    MissingPublisherFieldCount: number;
}

/** The empty states and the download state of the Agent Relay platform page. */
export interface ChatAppsEmptyStates {
    /** Show "No apps yet". */
    ShowNoApps: boolean;
    /** Show "No App listing is saved." */
    ShowNoPublisher: boolean;
    /** "Download Teams app" is on: the publisher details are known and complete. */
    CanDownload: boolean;
}

/** The empty states show only after a good load. The download stays off while the publisher state is unknown. */
export function ChatAppsEmptyStatesFor(state: ChatAppsLoadState): ChatAppsEmptyStates {
    const loaded = state.AppsLoaded && state.SetupLoaded;
    return {
        ShowNoApps: loaded && state.AppCount === 0,
        ShowNoPublisher: state.SetupLoaded && !state.HasPublisher,
        CanDownload: state.SetupLoaded && state.MissingPublisherFieldCount === 0,
    };
}

/** What the user may do with the apps of the page. */
export interface AppPermissions {
    CanCreate: boolean;
    CanUpdate: boolean;
}

/** The line that tells the user why the add buttons are not shown, or null when the user can add apps. */
export function PermissionNoticeText(permissions: AppPermissions): string | null {
    if (permissions.CanCreate) {
        return null;
    }
    return permissions.CanUpdate
        ? 'You can change the apps, but you cannot add them. Ask an admin for permission.'
        : 'You can see the apps, but you cannot add or change them. Ask an admin for permission.';
}

/** True when the user may save the App listing: the first save creates the setting, later saves update it. */
export function AppListingEditable(state: AppPermissions & { Saved: boolean }): boolean {
    return state.Saved ? state.CanUpdate : state.CanCreate;
}
