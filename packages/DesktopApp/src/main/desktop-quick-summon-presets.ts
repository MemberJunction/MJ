/**
 * @fileoverview Pure Quick Summon navigation presets, workspace capability filtering, and
 * submit-payload builder for `@memberjunction/desktop-app`.
 *
 * Built-in Explorer presets target existing Connected Explorer routes (`chat`, `dashboards`,
 * `/app/Notetaker`, `/app/Data%20Explorer`, and the `MJ: AI Agent Requests` dynamic view).
 * The `jump-inbox` preset (`/app/inbox`) is pre-wired for the Unified Inbox Explorer app
 * (path `inbox`, shipped outside `packages/DesktopApp`). It is hidden when the companion
 * summary reports `InboxAvailable: false` (currently computed only by the bundled desktop shell
 * from the workspace application catalog; Connected Explorer's `DesktopCompanionSyncService` in
 * `@memberjunction/ng-explorer-core` does not yet publish `InboxAvailable`, so in Connected
 * Explorer mode the value remains `undefined` and the preset stays visible until `explorer-core`
 * publishes it).
 */

import type { QuickSummonSubmitPayload } from './desktop-app-shell.js';

/** JSON-serializable payload produced from a {@link QuickJumpPreset}. */
export type QuickJumpSubmitPayload = {
    readonly Route: 'chat' | 'dashboards' | 'explorer';
    readonly AppSlug?: string;
    readonly WebPath?: string;
    readonly EntityName?: string;
};

/** Optional workspace capability required for a quick-jump preset to be shown. */
export type QuickJumpRequiredCapability = 'inbox';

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
    readonly RequiresCapability?: QuickJumpRequiredCapability;
}

/** Minimal application descriptor inspected to detect whether a workspace ships Unified Inbox. */
export interface DesktopWorkspaceAppDescriptor {
    readonly Name?: string | null;
    readonly Path?: string | null;
    readonly Status?: string | null;
}

/** Capability options controlling which quick-jump presets are surfaced in Quick Summon. */
export interface FilterQuickJumpOptions {
    /**
     * Whether the active workspace exposes the Unified Inbox Explorer application (`/app/inbox`).
     * When `false`, presets requiring `'inbox'` are hidden; when `true` or `undefined`
     * (disconnected, capabilities not yet reported, or Connected Explorer mode where
     * `DesktopCompanionSyncService` does not yet publish `InboxAvailable`), they remain visible.
     */
    readonly InboxAvailable?: boolean;
}

/**
 * Default Quick Summon actions surfaced in `DesktopQuickSummonComponent`.
 *
 * `jump-chat`, `jump-approvals`, `jump-notetaker`, `jump-dashboards`, and `jump-explorer`
 * target shipped MemberJunction Explorer routes (`chat`, `dashboards`, `/app/Notetaker`,
 * `/app/Data%20Explorer`, and the live `MJ: AI Agent Requests` dynamic view).
 * `jump-inbox` targets `/app/inbox` (matching `<scheme>://inbox` and `<scheme>://inbox/:threadKey`)
 * for workspaces that ship the Unified Inbox Explorer app, and is omitted by
 * {@link FilterQuickJumpPresets} when `InboxAvailable === false` (reported by the bundled shell;
 * pending `explorer-core` `DesktopCompanionSyncService` wiring for Connected Explorer mode).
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
        RequiresCapability: 'inbox',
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

/**
 * Returns `true` when the workspace's application catalog includes an active Unified Inbox
 * application (`Path` or `Name` matching `'inbox'`, case-insensitively).
 */
export function HasInboxApplication(applications: readonly DesktopWorkspaceAppDescriptor[]): boolean {
    return applications.some((app) => {
        const status = app.Status?.trim().toLowerCase();
        if (status && status !== 'active') {
            return false;
        }
        const path = app.Path?.trim().toLowerCase();
        const name = app.Name?.trim().toLowerCase();
        return path === 'inbox' || name === 'inbox';
    });
}

/** Filters Quick Summon presets by connected workspace capabilities and optional search text. */
export function FilterQuickJumpPresets(
    presets: readonly QuickJumpPreset[],
    query: string = '',
    options: FilterQuickJumpOptions = {}
): readonly QuickJumpPreset[] {
    const normalizedQuery = query.trim().toLowerCase();
    return presets.filter((preset) => {
        if (preset.RequiresCapability === 'inbox' && options.InboxAvailable === false) {
            return false;
        }
        if (!normalizedQuery) {
            return true;
        }
        return (
            preset.Label.toLowerCase().includes(normalizedQuery) ||
            preset.Description.toLowerCase().includes(normalizedQuery)
        );
    });
}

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
