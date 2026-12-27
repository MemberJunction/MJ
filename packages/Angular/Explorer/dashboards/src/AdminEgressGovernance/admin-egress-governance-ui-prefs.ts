/**
 * Persisted UI preferences for `AdminEgressGovernanceResourceComponent` & `<mj-admin-egress-governance-panel>`.
 *
 * Stored exclusively via `UserInfoEngine.Instance` (`MJ: User Settings`) — NEVER `localStorage` or `sessionStorage`.
 */

import { EGRESS_POLICY_TIER_ORDER, type EgressPolicyTier } from '@memberjunction/ai-core-plus';
import {
    AdminEgressGovernanceTab,
    IsValidAdminEgressGovernanceTab,
} from './admin-egress-governance-agent-context';

/** Canonical `MJ: User Settings` key for Agent Egress & Safety operator UI preferences. */
export const EGRESS_GOVERNANCE_UI_PREFS_KEY = 'mj.admin.agent-egress-governance.ui-prefs.v1';

/** Filter values for the Recent Alerts telemetry table. */
export type AdminEgressAlertSeverityFilter = 'all' | 'critical' | 'high';

/** Simulator HTTP verb options. */
export type AdminEgressSimulatorMethod = 'GET' | 'POST' | 'PUT';

/** Full per-user UI state persisted through `UserInfoEngine.Instance`. */
export interface AdminEgressGovernanceUiPrefs {
    ActiveTab: AdminEgressGovernanceTab;
    SelectedTier: EgressPolicyTier;
    RulesSearchQuery: string;
    AlertSeverityFilter: AdminEgressAlertSeverityFilter;
    InvariantsCollapsed: boolean;
    ShowSampleTelemetry: boolean;
    ExplainerTargetUrl: string;
    SimActorId: string;
    SimMethod: AdminEgressSimulatorMethod;
    SimTargetUrl: string;
    SimUploadKb: number;
    SimPeerDeadDrop: boolean;
}

const VALID_TIERS = new Set<string>(EGRESS_POLICY_TIER_ORDER);
const VALID_SEVERITIES = new Set<string>(['all', 'critical', 'high']);
const VALID_METHODS = new Set<string>(['GET', 'POST', 'PUT']);

/** Returns the default synthetic-demo UI preferences for a first-time visitor. */
export function CreateDefaultAdminEgressUiPrefs(): AdminEgressGovernanceUiPrefs {
    return {
        ActiveTab: 'hierarchy',
        SelectedTier: 'user-agent',
        RulesSearchQuery: '',
        AlertSeverityFilter: 'all',
        InvariantsCollapsed: false,
        ShowSampleTelemetry: true,
        ExplainerTargetUrl: 'https://api.github.com/repos/MemberJunction/MJ/pulls',
        SimActorId: 'au-chief-of-staff-alex',
        SimMethod: 'GET',
        SimTargetUrl: 'https://api.github.com/repos/MemberJunction/MJ/pulls',
        SimUploadKb: 12,
        SimPeerDeadDrop: false,
    };
}

/** Serializes UI preferences into compact JSON for `UserInfoEngine.Instance.SetSettingDebounced`. */
export function SerializeAdminEgressUiPrefs(prefs: AdminEgressGovernanceUiPrefs): string {
    return JSON.stringify(prefs);
}

/** Parses persisted UI preferences safely, validating every field and falling back to defaults on drift. */
export function ParseAdminEgressUiPrefs(rawJson: string | null | undefined): AdminEgressGovernanceUiPrefs {
    const defaults = CreateDefaultAdminEgressUiPrefs();
    if (!rawJson || !rawJson.trim()) {
        return defaults;
    }

    try {
        const parsed = JSON.parse(rawJson) as Partial<AdminEgressGovernanceUiPrefs>;
        if (!parsed || typeof parsed !== 'object') {
            return defaults;
        }

        return {
            ActiveTab:
                typeof parsed.ActiveTab === 'string' && IsValidAdminEgressGovernanceTab(parsed.ActiveTab)
                    ? parsed.ActiveTab
                    : defaults.ActiveTab,
            SelectedTier:
                typeof parsed.SelectedTier === 'string' && VALID_TIERS.has(parsed.SelectedTier)
                    ? (parsed.SelectedTier as EgressPolicyTier)
                    : defaults.SelectedTier,
            RulesSearchQuery:
                typeof parsed.RulesSearchQuery === 'string' ? parsed.RulesSearchQuery : defaults.RulesSearchQuery,
            AlertSeverityFilter:
                typeof parsed.AlertSeverityFilter === 'string' && VALID_SEVERITIES.has(parsed.AlertSeverityFilter)
                    ? (parsed.AlertSeverityFilter as AdminEgressAlertSeverityFilter)
                    : defaults.AlertSeverityFilter,
            InvariantsCollapsed:
                typeof parsed.InvariantsCollapsed === 'boolean'
                    ? parsed.InvariantsCollapsed
                    : defaults.InvariantsCollapsed,
            ShowSampleTelemetry:
                typeof parsed.ShowSampleTelemetry === 'boolean'
                    ? parsed.ShowSampleTelemetry
                    : defaults.ShowSampleTelemetry,
            ExplainerTargetUrl:
                typeof parsed.ExplainerTargetUrl === 'string' && parsed.ExplainerTargetUrl.trim().length > 0
                    ? parsed.ExplainerTargetUrl
                    : defaults.ExplainerTargetUrl,
            SimActorId:
                typeof parsed.SimActorId === 'string' && parsed.SimActorId.trim().length > 0
                    ? parsed.SimActorId
                    : defaults.SimActorId,
            SimMethod:
                typeof parsed.SimMethod === 'string' && VALID_METHODS.has(parsed.SimMethod)
                    ? (parsed.SimMethod as AdminEgressSimulatorMethod)
                    : defaults.SimMethod,
            SimTargetUrl:
                typeof parsed.SimTargetUrl === 'string' && parsed.SimTargetUrl.trim().length > 0
                    ? parsed.SimTargetUrl
                    : defaults.SimTargetUrl,
            SimUploadKb:
                typeof parsed.SimUploadKb === 'number' && Number.isFinite(parsed.SimUploadKb) && parsed.SimUploadKb >= 0
                    ? parsed.SimUploadKb
                    : defaults.SimUploadKb,
            SimPeerDeadDrop:
                typeof parsed.SimPeerDeadDrop === 'boolean' ? parsed.SimPeerDeadDrop : defaults.SimPeerDeadDrop,
        };
    } catch {
        return defaults;
    }
}
