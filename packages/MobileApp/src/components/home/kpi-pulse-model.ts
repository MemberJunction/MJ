/**
 * @fileoverview Pure L0/L2 KPI pulse strip model for Mobile Home.
 *
 * Reuses `@memberjunction/viewing-core`'s {@link FieldFormatterCore} and
 * `@memberjunction/dashboards-core`'s {@link DeriveWidgetSizeClass} — zero parallel
 * formatting clones and never a crammed desktop dashboard.
 */

import type { EntityFieldInfo } from '@memberjunction/core';
import { DeriveWidgetSizeClass } from '@memberjunction/dashboards-core';
import type { WidgetSizeClass } from '@memberjunction/interactive-component-types';
import { FieldFormatterCore } from '@memberjunction/viewing-core';
import { MJ_APPROVALS_ENTITY_NAME } from '@/components/home/approvals-state';
import type { MobileTabIconName } from '@/host/BaseMobileModulePlugin';

/** Maximum KPI pulse cards rendered on Mobile Home so the strip stays compact and scannable. */
export const MAX_HOME_KPI_PULSE_CARDS = 4; // 2-4 compact high-signal cards on a phone viewport

/** Semantic tone for one compact KPI pulse card. */
export type HomeKpiTone = 'brand' | 'positive' | 'warn' | 'neutral';

/** One compact high-signal KPI card in the Mobile Home pulse strip. */
export interface HomeKpiPulseItem {
    readonly ID: string;
    readonly Label: string;
    readonly FormattedValue: string;
    readonly RawValue: number;
    readonly DeltaHint?: string;
    readonly Tone: HomeKpiTone;
    readonly Icon: MobileTabIconName;
    readonly SizeClass: WidgetSizeClass;
    readonly Route: string;
}

/** Input counters used to build the compact Mobile Home KPI pulse strip. */
export interface HomeKpiPulseInputs {
    readonly UnreadInboxCount: number;
    readonly PendingApprovalsCount: number;
    readonly ActiveConversationsCount: number;
    readonly AvailableAppsCount: number;
    /** Whether the `MJInbox` module is enabled in the active brand manifest (defaults to `true`). */
    readonly IncludeInbox?: boolean;
    /** Whether the `MJApprovals` module is enabled in the active brand manifest (defaults to `true`). */
    readonly IncludeApprovals?: boolean;
}

const INTEGER_FIELD_STUB = {
    Type: 'int',
    Name: 'Count',
} as Pick<EntityFieldInfo, 'Type' | 'Name'> as EntityFieldInfo;

/** Formats a numeric KPI counter via `@memberjunction/viewing-core`'s {@link FieldFormatterCore}. */
export function FormatKpiMetricValue(value: number): string {
    const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
    return FieldFormatterCore.FormatDisplayValue(safe, INTEGER_FIELD_STUB, {
        EmptyPlaceholder: '0',
        MaxTextLength: 0,
    });
}

/**
 * Builds 2–4 compact, high-signal KPI pulse cards for Mobile Home using shared
 * `@memberjunction/viewing-core` formatting and `@memberjunction/dashboards-core` size classes.
 * Omits Inbox and Approvals KPI cards whenever those modules are disabled by the brand manifest.
 */
export function BuildHomeKpiPulseItems(inputs: HomeKpiPulseInputs): HomeKpiPulseItem[] {
    const compactSizeClass = DeriveWidgetSizeClass(3, 2);
    const includeInbox = inputs.IncludeInbox !== false;
    const includeApprovals = inputs.IncludeApprovals !== false;
    const items: HomeKpiPulseItem[] = [];

    if (includeInbox) {
        items.push({
            ID: 'kpi-inbox',
            Label: 'Inbox Unread',
            FormattedValue: FormatKpiMetricValue(inputs.UnreadInboxCount),
            RawValue: inputs.UnreadInboxCount,
            DeltaHint: inputs.UnreadInboxCount > 0 ? 'Needs triage' : 'Caught up',
            Tone: inputs.UnreadInboxCount > 0 ? 'brand' : 'positive',
            Icon: 'Inbox',
            SizeClass: compactSizeClass,
            Route: '/inbox',
        });
    }

    if (includeApprovals) {
        items.push({
            ID: 'kpi-approvals',
            Label: 'Approvals',
            FormattedValue: FormatKpiMetricValue(inputs.PendingApprovalsCount),
            RawValue: inputs.PendingApprovalsCount,
            DeltaHint: inputs.PendingApprovalsCount > 0 ? '1-tap ready' : 'All clear',
            Tone: inputs.PendingApprovalsCount > 0 ? 'warn' : 'positive',
            Icon: 'CheckCircle',
            SizeClass: compactSizeClass,
            Route: `/explorer/entity/${encodeURIComponent(MJ_APPROVALS_ENTITY_NAME)}`,
        });
    }

    items.push(
        {
            ID: 'kpi-chats',
            Label: 'Active Chats',
            FormattedValue: FormatKpiMetricValue(inputs.ActiveConversationsCount),
            RawValue: inputs.ActiveConversationsCount,
            DeltaHint: 'Recent threads',
            Tone: 'neutral',
            Icon: 'MessageSquare',
            SizeClass: compactSizeClass,
            Route: '/conversations',
        },
        {
            ID: 'kpi-apps',
            Label: 'Apps',
            FormattedValue: FormatKpiMetricValue(inputs.AvailableAppsCount),
            RawValue: inputs.AvailableAppsCount,
            DeltaHint: 'Hosted surfaces',
            Tone: 'neutral',
            Icon: 'Grid',
            SizeClass: compactSizeClass,
            Route: '/apps',
        },
    );
    return items.slice(0, MAX_HOME_KPI_PULSE_CARDS);
}
