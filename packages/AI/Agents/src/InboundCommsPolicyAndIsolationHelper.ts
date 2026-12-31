/**
 * @fileoverview Runtime channel-policy evaluation, org-safety cap resolution, and strict
 * wake-isolation partitioning for inbound communications (`Email`, `SMS`, etc.).
 *
 * Ensures:
 * - Stored `MJ: AI Agent Channel Policy Rules` are evaluated at wake ingress and attached
 *   as a server-enforced `AgentCapabilityEnvelope` + effective numeric safety limits.
 * - Owner wakes (`verified_owner`) and outside-sender wakes (`untrusted_external`, colleague,
 *   external) ALWAYS receive distinct isolation partitions and workstream keys so they can
 *   NEVER coalesce into the same `MJ: User Routines` batch or agent run.
 *
 * @module @memberjunction/ai-agents
 */
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import {
    type AgentCapabilityEnvelope,
    type ChannelPolicyActionMetadata,
    type ChannelPolicyEvaluationContext,
    type ChannelPolicyRuleDefinition,
    type ChannelSenderTrustLevel,
    EvaluateChannelPolicyRules,
    ParseWakeCapabilityEnvelope,
} from '@memberjunction/ai-core-plus';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
import type { AgentChannelSafetyLimits } from './AgentChannelSafetyGuard';

/** Serializable safety-limit snapshot persisted on wake `resumeState.channelSafetyLimits`. */
export interface InboundChannelSafetyLimitsSnapshot {
    readonly MaxAgentTurnsPerThread?: number | null;
    readonly MaxRepliesPerThreadPerHour?: number | null;
    readonly PerSenderDailySpendCapUSD?: number | null;
    readonly AgentDailySpendCapUSD?: number | null;
    readonly OrgDailySpendCapUSD?: number | null;
}

/** Optional org-level policy override / pre-loaded values (`AgentInbox.OrgPoliciesJSON`). */
export interface InboundOrgPolicyConfig {
    readonly DailySpendCapUSD?: number | null;
    readonly PerSenderDailySpendCapUSD?: number | null;
    readonly ColleagueDomains?: readonly string[];
    readonly AllAgentInboxesPaused?: boolean;
}

/** Optional server-observed thread & message signals used for channel policy evaluation. */
export interface InboundThreadPolicyAttributes {
    readonly threadId?: string | null;
    readonly hasExternalParticipants?: boolean;
    readonly participantCount?: number;
    readonly hasQuotedOrForwardedText?: boolean;
    readonly hasAttachments?: boolean;
    readonly trustState?: 'Trusted' | 'Untrusted' | 'Quarantined';
    readonly sanitizerStatus?: 'Clean' | 'Sanitized' | 'Flagged' | 'Held';
}

export interface ResolveInboundChannelPolicyInput {
    readonly channel: string;
    readonly channelPolicyRowID?: string | null;
    readonly senderTrustLevel: 'verified_owner' | 'untrusted_external';
    readonly senderAddress: string;
    readonly senderAuthVerified: boolean;
    readonly subject: string;
    readonly untrustedSendersPolicy: 'Ignore' | 'NotifyOnly' | 'DraftForApproval';
    readonly threadAttributes?: InboundThreadPolicyAttributes;
    readonly policyRules?: readonly ChannelPolicyRuleDefinition[];
    readonly actionCatalog?: readonly ChannelPolicyActionMetadata[];
    readonly orgSafetyLimits?: InboundOrgPolicyConfig;
    readonly contextUser: UserInfo;
    readonly metadataProvider: IMetadataProvider;
}

export interface ResolveInboundChannelPolicyOutput {
    readonly AllAgentInboxesPaused: boolean;
    readonly Envelope?: AgentCapabilityEnvelope;
    readonly MatchedRuleSignatureHash?: string;
    readonly SafetyLimits?: InboundChannelSafetyLimitsSnapshot;
    readonly EvaluatedRuleCount: number;
}

const ORG_POLICY_SETTING_NAME = 'AgentInbox.OrgPoliciesJSON';

function minNullableCap(a: number | null | undefined, b: number | null | undefined): number | null {
    const aValid = typeof a === 'number' && Number.isFinite(a) && a >= 0;
    const bValid = typeof b === 'number' && Number.isFinite(b) && b >= 0;
    if (aValid && bValid) return Math.min(a, b);
    if (aValid) return a;
    if (bValid) return b;
    return null;
}

/**
 * Computes a deterministic wake-isolation partition key from a wake's `resumeState`.
 *
 * Security invariant:
 * - Verified owner wakes (`senderTrustLevel === 'verified_owner'`) NEVER share a partition
 *   with external / unverified / non-owner wakes (or `CleanContext` wakes).
 * - Wakes with different `CapabilityEnvelope` rule signatures NEVER share a partition.
 * - Corrupt serialized `capabilityEnvelope` values map to an `'invalid'` partition so they
 *   never coalesce with valid wakes.
 */
export function ComputeWakeIsolationPartition(
    resumeState: Record<string, unknown> | null | undefined
): string {
    if (!resumeState || typeof resumeState !== 'object') {
        return 'default::sig:none';
    }
    const rawTrust =
        typeof resumeState.senderTrustLevel === 'string'
            ? resumeState.senderTrustLevel.trim().toLowerCase()
            : '';

    let sigHash =
        typeof resumeState.matchedRuleSignatureHash === 'string'
            ? resumeState.matchedRuleSignatureHash.trim().toLowerCase()
            : '';

    let isCleanContext = false;
    if (resumeState.capabilityEnvelope !== undefined && resumeState.capabilityEnvelope !== null) {
        const parsed = ParseWakeCapabilityEnvelope(resumeState.capabilityEnvelope);
        if (parsed.Ok && parsed.Envelope) {
            if (!sigHash) {
                sigHash = parsed.Envelope.MatchedRuleSignatureHash.trim().toLowerCase();
            }
            if (parsed.Envelope.IsolationMode === 'CleanContext') {
                isCleanContext = true;
            }
        } else {
            return 'invalid::sig:invalid';
        }
    }

    // Also inspect coalesced pendingEvents defensively so a legacy row carrying any non-owner event
    // can never be classified in the owner partition.
    let hasExternalPending = false;
    const pending = resumeState.pendingEvents;
    if (Array.isArray(pending)) {
        for (const ev of pending) {
            if (!ev || typeof ev !== 'object') continue;
            const evTrust = typeof (ev as Record<string, unknown>).senderTrustLevel === 'string'
                ? String((ev as Record<string, unknown>).senderTrustLevel).trim().toLowerCase()
                : '';
            if (evTrust && evTrust !== 'verified_owner') {
                hasExternalPending = true;
                break;
            }
        }
    }

    let trustPartition: string;
    if (hasExternalPending || (rawTrust && rawTrust !== 'verified_owner')) {
        trustPartition = `external:${rawTrust || 'untrusted_external'}`;
    } else if (rawTrust === 'verified_owner') {
        trustPartition = isCleanContext ? 'owner-cleancontext' : 'owner';
    } else if (isCleanContext) {
        trustPartition = 'cleancontext';
    } else {
        trustPartition = 'default';
    }

    return `${trustPartition}::sig:${sigHash || 'none'}`;
}

/**
 * Produces a strictly trust-partitioned `workstreamKey` for inbound communication wakes.
 * Owner wakes keep `baseWorkstreamKey` when untainted/HomeThread (preserving existing owner
 * routing continuity), whereas outside-sender wakes ALWAYS receive a distinct `::external::`
 * workstream suffix so owner and outside messages can never coalesce into the same routine.
 */
export function BuildIsolatedInboundWorkstreamKey(
    baseWorkstreamKey: string,
    senderTrustLevel: 'verified_owner' | 'untrusted_external',
    matchedRuleSignatureHash?: string | null,
    isolationMode?: 'HomeThread' | 'CleanContext'
): string {
    const cleanBase = baseWorkstreamKey.trim() || 'inbound-comms';
    const shortSig = matchedRuleSignatureHash?.trim()
        ? matchedRuleSignatureHash.trim().toLowerCase().slice(0, 12)
        : '';
    if (senderTrustLevel !== 'verified_owner') {
        return shortSig
            ? `${cleanBase}::external::${senderTrustLevel}::sig:${shortSig}`
            : `${cleanBase}::external::${senderTrustLevel}`;
    }
    if (isolationMode === 'CleanContext') {
        return shortSig ? `${cleanBase}::owner-isolated::sig:${shortSig}` : `${cleanBase}::owner-isolated`;
    }
    return cleanBase;
}

async function loadOrgPolicyConfig(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    explicit?: InboundOrgPolicyConfig
): Promise<InboundOrgPolicyConfig> {
    if (explicit) {
        return explicit;
    }
    if (provider.ProviderType !== 'Database') {
        return {};
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ Value?: string | null }>(
            {
                EntityName: 'MJ: Application Settings',
                ExtraFilter: `Name='${EscapeSQLString(ORG_POLICY_SETTING_NAME)}'`,
                Fields: ['Value'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return {};
        }
        const parsed = SafeJSONParse<InboundOrgPolicyConfig>(res.Results[0]?.Value ?? '');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
        LogError('[InboundCommsPolicyAndIsolationHelper] Failed to load org policy settings:', undefined, err);
        return {};
    }
}

async function loadChannelPolicyRules(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    channelPolicyRowID: string | null | undefined,
    explicitRules?: readonly ChannelPolicyRuleDefinition[]
): Promise<readonly ChannelPolicyRuleDefinition[]> {
    if (explicitRules !== undefined) {
        return explicitRules;
    }
    if (!channelPolicyRowID || provider.ProviderType !== 'Database') {
        return [];
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<ChannelPolicyRuleDefinition>(
            {
                EntityName: 'MJ: AI Agent Channel Policy Rules',
                ExtraFilter: `AgentUserPolicyCommunicationChannelID='${EscapeSQLString(channelPolicyRowID)}' AND IsActive=1`,
                OrderBy: 'RuleOrder ASC',
                Fields: [
                    'ID',
                    'Name',
                    'RuleOrder',
                    'IsActive',
                    'FilterJSON',
                    'AllowedActionIDsJSON',
                    'AllowedSubAgentIDsJSON',
                    'AllowedSkillIDsJSON',
                    'BoundActionParamsJSON',
                    'RequiresApproval',
                    'AllowExternalSend',
                    'MaxAgentTurnsPerThread',
                    'MaxRepliesPerThreadPerHour',
                    'DailySpendCapUSD',
                    'PerSenderDailySpendCapUSD',
                    'IsolationMode',
                ],
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            return [];
        }
        return res.Results;
    } catch (err) {
        LogError('[InboundCommsPolicyAndIsolationHelper] Failed to load channel policy rules:', undefined, err);
        return [];
    }
}

function classifySenderForPolicy(
    senderTrustLevel: 'verified_owner' | 'untrusted_external',
    senderAddress: string,
    senderAuthVerified: boolean,
    colleagueDomains: readonly string[]
): { trustLevel: ChannelSenderTrustLevel; isOwner: boolean; isColleague: boolean; domain: string } {
    const normalized = senderAddress.trim().toLowerCase();
    const atIdx = normalized.lastIndexOf('@');
    const domain = atIdx >= 0 ? normalized.slice(atIdx + 1) : '';
    if (senderTrustLevel === 'verified_owner') {
        return { trustLevel: 'owner', isOwner: true, isColleague: false, domain };
    }
    const isColleague =
        senderAuthVerified &&
        domain.length > 0 &&
        colleagueDomains.some((d) => d.trim().toLowerCase() === domain);
    if (isColleague) {
        return { trustLevel: 'colleague', isOwner: false, isColleague: true, domain };
    }
    return {
        trustLevel: senderAuthVerified ? 'external' : 'untrusted',
        isOwner: false,
        isColleague: false,
        domain,
    };
}

/**
 * Resolves org settings + stored `MJ: AI Agent Channel Policy Rules` for an inbound comms wake
 * and computes the runtime `AgentCapabilityEnvelope` and `InboundChannelSafetyLimitsSnapshot`.
 */
export async function ResolveInboundChannelPolicyAndEnvelope(
    input: ResolveInboundChannelPolicyInput
): Promise<ResolveInboundChannelPolicyOutput> {
    const orgConfig = await loadOrgPolicyConfig(
        input.metadataProvider,
        input.contextUser,
        input.orgSafetyLimits
    );
    if (orgConfig.AllAgentInboxesPaused === true) {
        return { AllAgentInboxesPaused: true, EvaluatedRuleCount: 0 };
    }

    const rules = await loadChannelPolicyRules(
        input.metadataProvider,
        input.contextUser,
        input.channelPolicyRowID,
        input.policyRules
    );

    const hasRules = rules.length > 0;
    const isNonOwner = input.senderTrustLevel !== 'verified_owner';
    const hasTaintedOwnerSignals =
        input.threadAttributes?.hasExternalParticipants === true ||
        input.threadAttributes?.hasQuotedOrForwardedText === true ||
        (input.threadAttributes?.trustState !== undefined && input.threadAttributes.trustState !== 'Trusted');

    const hasOrgSpendCaps =
        (typeof orgConfig.DailySpendCapUSD === 'number' && Number.isFinite(orgConfig.DailySpendCapUSD)) ||
        (typeof orgConfig.PerSenderDailySpendCapUSD === 'number' && Number.isFinite(orgConfig.PerSenderDailySpendCapUSD));

    // If clean verified owner with zero configured rules, preserve default owner capability behavior
    // while still carrying any configured org spend caps.
    if (!hasRules && !isNonOwner && !hasTaintedOwnerSignals) {
        const orgOnlyLimits: InboundChannelSafetyLimitsSnapshot | undefined = hasOrgSpendCaps
            ? {
                  ...(typeof orgConfig.DailySpendCapUSD === 'number'
                      ? { OrgDailySpendCapUSD: orgConfig.DailySpendCapUSD }
                      : {}),
                  ...(typeof orgConfig.PerSenderDailySpendCapUSD === 'number'
                      ? { PerSenderDailySpendCapUSD: orgConfig.PerSenderDailySpendCapUSD }
                      : {}),
              }
            : undefined;
        return {
            AllAgentInboxesPaused: false,
            ...(orgOnlyLimits ? { SafetyLimits: orgOnlyLimits } : {}),
            EvaluatedRuleCount: 0,
        };
    }

    const colleagueDomains = Array.isArray(orgConfig.ColleagueDomains) ? orgConfig.ColleagueDomains : [];
    const senderInfo = classifySenderForPolicy(
        input.senderTrustLevel,
        input.senderAddress,
        input.senderAuthVerified,
        colleagueDomains
    );

    const evalContext: ChannelPolicyEvaluationContext = {
        Sender: {
            TrustLevel: senderInfo.trustLevel,
            Address: input.senderAddress.trim().toLowerCase(),
            Domain: senderInfo.domain,
            IsOwner: senderInfo.isOwner,
            IsColleague: senderInfo.isColleague,
            IsAuthenticated: input.senderTrustLevel === 'verified_owner' || input.senderAuthVerified,
        },
        Thread: {
            HasExternalParticipants: input.threadAttributes?.hasExternalParticipants ?? isNonOwner,
            ParticipantCount: input.threadAttributes?.participantCount ?? 2,
            IsOwnerAndAgentOnly:
                input.threadAttributes?.hasExternalParticipants === true ? false : !isNonOwner,
            Channel: input.channel,
        },
        Message: {
            HasQuotedOrForwardedText: input.threadAttributes?.hasQuotedOrForwardedText ?? false,
            HasAttachments: input.threadAttributes?.hasAttachments ?? false,
            TrustState: input.threadAttributes?.trustState ?? (isNonOwner ? 'Untrusted' : 'Trusted'),
            SanitizerStatus: input.threadAttributes?.sanitizerStatus ?? 'Clean',
            Subject: input.subject,
        },
    };

    const evalResult = EvaluateChannelPolicyRules(rules, evalContext, {
        ActionCatalog: input.actionCatalog,
        AllowDraftForApproval: input.untrustedSendersPolicy === 'DraftForApproval',
    });

    const effectivePerSenderCap = minNullableCap(
        evalResult.EffectivePerSenderDailySpendCapUSD,
        orgConfig.PerSenderDailySpendCapUSD
    );
    const safetyLimits: AgentChannelSafetyLimits = {
        MaxAgentTurnsPerThread: evalResult.EffectiveMaxAgentTurnsPerThread,
        MaxRepliesPerThreadPerHour: evalResult.EffectiveMaxRepliesPerThreadPerHour,
        AgentDailySpendCapUSD: evalResult.EffectiveDailySpendCapUSD,
        PerSenderDailySpendCapUSD: effectivePerSenderCap,
        OrgDailySpendCapUSD:
            typeof orgConfig.DailySpendCapUSD === 'number' && Number.isFinite(orgConfig.DailySpendCapUSD)
                ? orgConfig.DailySpendCapUSD
                : null,
    };

    return {
        AllAgentInboxesPaused: false,
        Envelope: evalResult.Envelope,
        MatchedRuleSignatureHash: evalResult.Envelope.MatchedRuleSignatureHash,
        SafetyLimits: safetyLimits,
        EvaluatedRuleCount: rules.length,
    };
}
