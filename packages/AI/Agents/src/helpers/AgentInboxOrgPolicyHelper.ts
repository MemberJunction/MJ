import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import {
    AGENT_INBOX_ORG_POLICY_SETTING_NAME,
    AgentInboxOrgPolicyConfig,
    IsColleagueSenderDomain,
    ParseAgentInboxOrgPolicyConfig,
} from '@memberjunction/ai-core-plus';
import type { AgentChannelSafetyLimits, EvaluateChannelSafetyResult } from '../AgentChannelSafetyGuard';

export interface OrgPolicyLoadResult {
    Ok: boolean;
    Config: AgentInboxOrgPolicyConfig;
    ErrorMessage?: string;
}

/**
 * Loads the persisted org-wide Agent Inbox policy configuration from
 * MJ: Application Settings (AgentInbox.OrgPoliciesJSON).
 * Distinguishes a successful empty lookup (default org settings) from a failed lookup (fail-closed).
 */
export async function LoadAgentInboxOrgPolicy(
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<OrgPolicyLoadResult> {
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const escapedName = AGENT_INBOX_ORG_POLICY_SETTING_NAME.replace(/'/g, "''");
        const res = await rv.RunView<{ Value?: string | null }>(
            {
                EntityName: 'MJ: Application Settings',
                Fields: ['Value'],
                ExtraFilter: `Name = '${escapedName}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            return {
                Ok: false,
                Config: ParseAgentInboxOrgPolicyConfig(null),
                ErrorMessage: res.ErrorMessage || 'Failed to read org-wide Agent Inbox policy setting.',
            };
        }
        const rawValue = res.Results?.[0]?.Value ?? null;
        return {
            Ok: true,
            Config: ParseAgentInboxOrgPolicyConfig(rawValue),
        };
    } catch (err) {
        return {
            Ok: false,
            Config: ParseAgentInboxOrgPolicyConfig(null),
            ErrorMessage: err instanceof Error ? err.message : String(err),
        };
    }
}

/**
 * Enforces the org-wide Agent Inbox emergency pause and merges org-wide spend cap ceilings
 * (never loosening stricter per-agent caps). Fails closed if the org policy cannot be read.
 */
export async function ApplyAgentInboxOrgPolicyGate(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    limits: AgentChannelSafetyLimits,
): Promise<{ BlockedResult?: EvaluateChannelSafetyResult; EffectiveLimits: AgentChannelSafetyLimits }> {
    const loaded = await LoadAgentInboxOrgPolicy(provider, contextUser);
    if (!loaded.Ok) {
        return {
            BlockedResult: {
                Allowed: false,
                BlockedByBucket: 'OrgDailySpend',
                ShouldAlertOwner: false,
                Reason: `Unable to verify org-wide agent inbox policy; failing closed (${loaded.ErrorMessage || 'lookup error'}).`,
            },
            EffectiveLimits: limits,
        };
    }
    const orgPolicy = loaded.Config;
    if (orgPolicy.AllAgentInboxesPaused) {
        return {
            BlockedResult: {
                Allowed: false,
                BlockedByBucket: 'OrgDailySpend',
                ShouldAlertOwner: false,
                Reason: 'All personal agent inboxes are currently paused org-wide by an administrator.',
            },
            EffectiveLimits: limits,
        };
    }
    const effectiveOrgCap =
        typeof limits.OrgDailySpendCapUSD === 'number' && typeof orgPolicy.DailySpendCapUSD === 'number'
            ? Math.min(limits.OrgDailySpendCapUSD, orgPolicy.DailySpendCapUSD)
            : (limits.OrgDailySpendCapUSD ?? orgPolicy.DailySpendCapUSD ?? null);
    const effectiveSenderCap =
        typeof limits.PerSenderDailySpendCapUSD === 'number' && typeof orgPolicy.PerSenderDailySpendCapUSD === 'number'
            ? Math.min(limits.PerSenderDailySpendCapUSD, orgPolicy.PerSenderDailySpendCapUSD)
            : (limits.PerSenderDailySpendCapUSD ?? orgPolicy.PerSenderDailySpendCapUSD ?? null);
    return {
        EffectiveLimits: {
            ...limits,
            OrgDailySpendCapUSD: effectiveOrgCap,
            PerSenderDailySpendCapUSD: effectiveSenderCap,
        },
    };
}


/**
 * Resolves whether an inbound sender qualifies as a colleague according to persisted
 * org-wide `AgentInbox.OrgPoliciesJSON.ColleagueDomains` (default `[]`).
 *
 * Security invariant:
 * - Unauthenticated senders NEVER qualify as colleagues (returns `false`).
 * - Empty `ColleagueDomains` returns `false` (zero hardcoded domains).
 * - Policy read errors fail closed to `false`.
 */
export async function ResolveColleagueStatusForSender(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    senderAddress: string | null | undefined,
    senderAuthVerified: boolean,
): Promise<{ IsColleague: boolean; ConfiguredDomains: ReadonlyArray<string> }> {
    if (!senderAuthVerified) {
        return { IsColleague: false, ConfiguredDomains: [] };
    }
    const loaded = await LoadAgentInboxOrgPolicy(provider, contextUser);
    if (!loaded.Ok) {
        return { IsColleague: false, ConfiguredDomains: [] };
    }
    const domains = loaded.Config.ColleagueDomains;
    return {
        IsColleague: IsColleagueSenderDomain(senderAddress, domains),
        ConfiguredDomains: domains,
    };
}
