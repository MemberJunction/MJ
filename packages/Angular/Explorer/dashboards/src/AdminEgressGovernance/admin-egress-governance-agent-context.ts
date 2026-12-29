/**
 * Pure, vitest-tested read-only agent context builder and tab validators for
 * Admin -> System & Dev -> Agent Egress & Safety (`AdminEgressGovernanceResource`).
 *
 * SAFETY BOUNDARY: Admin surfaces expose ONLY navigational / inspection / simulation tools
 * to the agent. Policy saves, preset switches, and quarantine overrides require explicit human
 * operator confirmation in the UI.
 */

import type {
    EffectiveEgressPolicy,
    EgressGovernancePresetName,
    EgressPolicyTier,
} from '@memberjunction/ai-core-plus';

/** Navigation tabs inside the Agent Computer Egress & Safety panel. */
export type AdminEgressGovernanceTab =
    | 'hierarchy'
    | 'rules'
    | 'quotas'
    | 'safety'
    | 'simulator';

/** Ordered list of valid panel tabs. */
export const ADMIN_EGRESS_GOVERNANCE_TABS: readonly AdminEgressGovernanceTab[] = [
    'hierarchy',
    'rules',
    'quotas',
    'safety',
    'simulator',
];

const VALID_TAB_SET = new Set<string>(ADMIN_EGRESS_GOVERNANCE_TABS);

/** Validates an incoming tab key from query params or agent tool calls. */
export function IsValidAdminEgressGovernanceTab(value: string): value is AdminEgressGovernanceTab {
    return VALID_TAB_SET.has(value);
}

/** Input snapshot for building bounded Admin Egress Governance agent context. */
export interface AdminEgressAgentContextInput {
    ActiveTab: AdminEgressGovernanceTab;
    SelectedTier: EgressPolicyTier;
    ActiveProfile: EgressGovernancePresetName | 'custom';
    HasUnsavedChanges: boolean;
    EffectivePolicy: EffectiveEgressPolicy;
    RecentAlertCount: number;
    LastSimulatedUrl: string;
    LastSimulatedDecision: 'allow' | 'deny' | null;
}

/** Builds a bounded, secret-free context payload for `NavigationService.SetAgentContext`. */
export function BuildAdminEgressGovernanceAgentContext(
    input: AdminEgressAgentContextInput,
): Record<string, unknown> {
    const p = input.EffectivePolicy;
    return {
        Surface: 'AdminEgressGovernance',
        ActiveTab: input.ActiveTab,
        SelectedTier: input.SelectedTier,
        ActiveProfile: input.ActiveProfile,
        HasUnsavedChanges: input.HasUnsavedChanges,
        BaseNetworkPolicy: p.BaseNetworkPolicy,
        BlockRawIpLiterals: p.BlockRawIpLiterals,
        EnabledCategoryCount: p.EnabledCategories.length,
        EnabledCategories: p.EnabledCategories.slice(0, 10),
        BannedCategories: p.BannedCategories.slice(0, 10),
        EffectiveAllowRuleCount: p.AllowRules.length,
        EffectiveDenyRuleCount: p.DenyRules.length,
        CeilingEnforcementCount: p.CeilingEnforcements.length,
        CollusionGuardEnabled: p.Collusion.Enabled,
        AuditorMode: p.Auditor.Mode,
        AuditorFailClosed: p.Auditor.FailClosedOnError,
        RecentAlertCount: input.RecentAlertCount,
        LastSimulatedUrl: input.LastSimulatedUrl,
        LastSimulatedDecision: input.LastSimulatedDecision,
    };
}
