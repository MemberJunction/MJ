/**
 * @fileoverview Pure Quick Summon navigation presets and submit-payload builder for
 * `@memberjunction/desktop-app`, ensuring every preset resolves to a real Connected Explorer
 * route or entity handled by `DispatchDesktopMainNavigateEvent`.
 */

import type { QuickSummonSubmitPayload } from './desktop-app-shell.js';

/** JSON-serializable payload produced from a {@link QuickJumpPreset}. */
export type QuickJumpSubmitPayload = {
    readonly Route: 'chat' | 'dashboards' | 'explorer';
    readonly AppSlug?: string;
    readonly WebPath?: string;
    readonly EntityName?: string;
};

/** Descriptor for a built-in Quick Summon quick-jump action. */
export interface QuickJumpPreset {
    readonly Id: string;
    readonly Label: string;
    readonly Description: string;
    readonly Icon: string;
    readonly Route: 'chat' | 'dashboards' | 'explorer';
    readonly AppSlug?: string;
    readonly WebPath?: string;
    readonly EntityName?: string;
}

/**
 * Default Quick Summon actions surfaced in `DesktopQuickSummonComponent`.
 * Every entry targets a real MemberJunction Explorer route (`chat`, `dashboards`, `/app/inbox`,
 * `/app/Notetaker`, `/app/Data%20Explorer`, or the live `MJ: AI Agent Requests` dynamic view).
 */
export const DEFAULT_QUICK_JUMPS: readonly QuickJumpPreset[] = Object.freeze([
    {
        Id: 'jump-chat',
        Label: 'New Agent Conversation',
        Description: 'Open a fresh conversation thread in the main workspace',
        Icon: 'fa-solid fa-comments',
        Route: 'chat',
    },
    {
        Id: 'jump-inbox',
        Label: 'Open Inbox',
        Description: 'Review unified inbox threads, mentions, and desktop handoffs',
        Icon: 'fa-solid fa-inbox',
        Route: 'explorer',
        AppSlug: 'inbox',
        WebPath: '/app/inbox',
    },
    {
        Id: 'jump-approvals',
        Label: 'Review Approvals',
        Description: 'Inspect pending agent requests and approvals awaiting your decision',
        Icon: 'fa-solid fa-check-double',
        Route: 'explorer',
        AppSlug: 'Data Explorer',
        WebPath: '/app/Data%20Explorer/view/dynamic/MJ%3A%20AI%20Agent%20Requests',
        EntityName: 'MJ: AI Agent Requests',
    },
    {
        Id: 'jump-notetaker',
        Label: 'Open Notetaker',
        Description: 'Review private meeting notes and capture sessions',
        Icon: 'fa-solid fa-note-sticky',
        Route: 'explorer',
        AppSlug: 'Notetaker',
        WebPath: '/app/Notetaker',
        EntityName: 'MJ: Notetaker Sessions',
    },
    {
        Id: 'jump-dashboards',
        Label: 'Open Dashboards',
        Description: 'Jump to live KPI dashboards and multi-window views',
        Icon: 'fa-solid fa-gauge-high',
        Route: 'dashboards',
    },
    {
        Id: 'jump-explorer',
        Label: 'Browse Data Explorer',
        Description: 'Search and inspect workspace entity records',
        Icon: 'fa-solid fa-table-cells-large',
        Route: 'explorer',
        AppSlug: 'Data Explorer',
        WebPath: '/app/Data%20Explorer',
    },
]);

/** Converts a {@link QuickJumpPreset} into the IPC payload forwarded to `DesktopAppShell.SubmitQuickSummon`. */
export function BuildQuickJumpSubmitPayload(preset: QuickJumpPreset): QuickJumpSubmitPayload {
    const payload = {
        Route: preset.Route,
        ...(preset.AppSlug ? { AppSlug: preset.AppSlug } : {}),
        ...(preset.WebPath ? { WebPath: preset.WebPath } : {}),
        ...(preset.EntityName ? { EntityName: preset.EntityName } : {}),
    } satisfies QuickSummonSubmitPayload;
    return payload;
}
