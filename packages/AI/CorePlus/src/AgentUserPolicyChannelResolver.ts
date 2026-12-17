/**
 * @fileoverview Runtime loader + resolver for `MJ: AI Agent User Policy Communication Channels`
 * backed by {@link ResolveEffectiveCommunicationChannelPolicy}.
 *
 * Security invariant: strictly fail-closed. If the parent policy is absent, non-Active, or
 * loading normalized channel rows fails, returns `{ Mode: 'Disabled', Settings: null }`.
 *
 * @module @memberjunction/ai-core-plus
 */

import { IMetadataProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    CommunicationChannelPolicyRow,
    LegacyPolicyChannelColumns,
    ResolveEffectiveCommunicationChannelPolicy,
    ResolvedCommunicationChannelPolicy,
} from './AgentUserPolicyEngine';

/** Minimal policy shape required to resolve normalized or legacy communication channel policy. */
export type ChannelPolicyHost = LegacyPolicyChannelColumns & {
    readonly ID?: string | null;
    readonly Status?: MJAIAgentUserPolicyEntity['Status'] | null;
};

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface LoadEffectiveChannelPolicyOptions {
    provider?: IMetadataProvider | null;
    /** Optional pre-loaded channel rows (avoids DB query in tests or callers that already loaded them). */
    channelRows?: readonly CommunicationChannelPolicyRow[] | null;
}

/**
 * Loads `MJ: AI Agent User Policy Communication Channels` rows for `policy.ID` and resolves the
 * effective channel policy (`Mode` + `Settings`) for `(baseMessageTypeId, providerId?)` with
 * legacy column fallback when no normalized row exists. Fails closed to `'Disabled'` on errors
 * or non-Active policies.
 */
export async function LoadAndResolveEffectiveChannelPolicy(
    policy: ChannelPolicyHost | null | undefined,
    baseMessageTypeId: string,
    providerId: string | null | undefined,
    contextUser: UserInfo,
    options?: LoadEffectiveChannelPolicyOptions
): Promise<ResolvedCommunicationChannelPolicy> {
    if (!policy || policy.Status !== 'Active') {
        return { Mode: 'Disabled', Settings: null };
    }

    if (options?.channelRows != null) {
        return ResolveEffectiveCommunicationChannelPolicy(
            policy,
            options.channelRows,
            baseMessageTypeId,
            providerId
        );
    }

    if (!policy.ID) {
        return ResolveEffectiveCommunicationChannelPolicy(policy, [], baseMessageTypeId, providerId);
    }

    const md: IMetadataProvider | null = options?.provider ?? Metadata.Provider ?? null;
    if (!md) {
        return { Mode: 'Disabled', Settings: null };
    }

    try {
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<CommunicationChannelPolicyRow>(
            {
                EntityName: 'MJ: AI Agent User Policy Communication Channels',
                ExtraFilter: `AgentUserPolicyID='${EscapeSQLString(policy.ID)}'`,
                Fields: ['CommunicationBaseMessageTypeID', 'CommunicationProviderID', 'Mode', 'SettingsJSON'],
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) {
            LogError(
                `LoadAndResolveEffectiveChannelPolicy: failed to load channel policy rows for policy '${policy.ID}': ${res.ErrorMessage ?? 'unknown error'}`
            );
            return { Mode: 'Disabled', Settings: null };
        }
        const rows: readonly CommunicationChannelPolicyRow[] = Array.isArray(res.Results)
            ? (res.Results as MJAIAgentUserPolicyCommunicationChannelEntity[])
            : [];
        return ResolveEffectiveCommunicationChannelPolicy(policy, rows, baseMessageTypeId, providerId);
    } catch (err) {
        LogError(
            `LoadAndResolveEffectiveChannelPolicy: exception loading channel rows for policy '${policy.ID}': ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        return { Mode: 'Disabled', Settings: null };
    }
}
