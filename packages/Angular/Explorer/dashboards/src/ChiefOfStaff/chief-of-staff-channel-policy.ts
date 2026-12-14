import { IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import type { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import {
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    DEFAULT_UNTRUSTED_SENDERS_POLICY,
    ResolveAllowInboxOrganization,
    ResolveEffectiveCommunicationChannelPolicy,
    ResolveUntrustedSendersPolicy,
    type CommunicationChannelPolicySettings,
    type ResolvedCommunicationChannelPolicy,
    type UntrustedSendersPolicy,
} from '@memberjunction/ai-core-plus';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { GovernancePolicyDraft } from './chief-of-staff-agent-context';

/** Inbound communication channels governed by Sponsor Ruling R7's `untrustedSenders` setting. */
export type InboundUntrustedChannelKey = 'Email' | 'SMS' | 'Phone';

/** Per-channel editable copy of `Settings.untrustedSenders` (R7) for the My Agents governance UI. */
export type UntrustedSendersPolicyDraft = Record<InboundUntrustedChannelKey, UntrustedSendersPolicy>;

/** Channel metadata binding UI labels to `MJ: Communication Base Message Types` IDs. */
export const INBOUND_UNTRUSTED_CHANNELS: readonly {
    Key: InboundUntrustedChannelKey;
    Label: string;
    IconClass: string;
    BaseMessageTypeID: string;
    HasLegacyChannelDropdown: boolean;
}[] = [
    {
        Key: 'Email',
        Label: 'Email — Non-owner inbound messages',
        IconClass: 'fa-solid fa-envelope',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
        HasLegacyChannelDropdown: true,
    },
    {
        Key: 'SMS',
        Label: 'SMS — Non-owner inbound messages',
        IconClass: 'fa-solid fa-comment-sms',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
        HasLegacyChannelDropdown: false,
    },
    {
        Key: 'Phone',
        Label: 'Phone — Non-owner inbound messages',
        IconClass: 'fa-solid fa-phone',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE,
        HasLegacyChannelDropdown: true,
    },
];

/** Dropdown options for R7 `Settings.untrustedSenders` in My Agents channel settings. */
export const UNTRUSTED_SENDERS_POLICY_OPTIONS: readonly {
    Value: UntrustedSendersPolicy;
    Label: string;
}[] = [
    { Value: 'Ignore', Label: 'Ignore (log only)' },
    { Value: 'NotifyOnly', Label: 'Notify only' },
    { Value: 'DraftForApproval', Label: 'Draft for approval' },
];

const UNTRUSTED_POLICY_PERMISSIVENESS_RANK: Readonly<Record<UntrustedSendersPolicy, number>> = {
    Ignore: 0,
    NotifyOnly: 1,
    DraftForApproval: 2,
};

/**
 * Extracts per-channel R7 `untrustedSenders` settings from a policy's
 * `MJ: AI Agent User Policy Communication Channels` rows, defaulting every unset channel to `'Ignore'`.
 * When both a base-type default row and provider-specific row(s) exist for a channel, reports the
 * most permissive effective setting so the UI never displays `'Ignore'` while a provider-specific
 * override allows `'NotifyOnly'` or `'DraftForApproval'`.
 */
export function BuildUntrustedSendersDraftFromChannelRows(
    rows: readonly Pick<
        MJAIAgentUserPolicyCommunicationChannelEntity,
        'CommunicationBaseMessageTypeID' | 'CommunicationProviderID' | 'SettingsJSON'
    >[] | null | undefined,
): UntrustedSendersPolicyDraft {
    const draft: UntrustedSendersPolicyDraft = {
        Email: DEFAULT_UNTRUSTED_SENDERS_POLICY,
        SMS: DEFAULT_UNTRUSTED_SENDERS_POLICY,
        Phone: DEFAULT_UNTRUSTED_SENDERS_POLICY,
    };
    if (!rows?.length) {
        return draft;
    }
    const maxPolicyByBaseType = new UUIDMap<UntrustedSendersPolicy>();
    for (const r of rows) {
        const resolved = ResolveUntrustedSendersPolicy(r.SettingsJSON);
        const current = maxPolicyByBaseType.Get(r.CommunicationBaseMessageTypeID);
        if (
            !current ||
            UNTRUSTED_POLICY_PERMISSIVENESS_RANK[resolved] > UNTRUSTED_POLICY_PERMISSIVENESS_RANK[current]
        ) {
            maxPolicyByBaseType.Set(r.CommunicationBaseMessageTypeID, resolved);
        }
    }
    for (const ch of INBOUND_UNTRUSTED_CHANNELS) {
        draft[ch.Key] = maxPolicyByBaseType.Get(ch.BaseMessageTypeID) ?? DEFAULT_UNTRUSTED_SENDERS_POLICY;
    }
    return draft;
}

/**
 * Extracts the orthogonal Email channel `allowInboxOrganization` opt-in boolean from a policy's
 * `MJ: AI Agent User Policy Communication Channels` rows, defaulting fail-closed to `false`.
 */
export function BuildAllowInboxOrganizationFromChannelRows(
    rows: readonly Pick<
        MJAIAgentUserPolicyCommunicationChannelEntity,
        'CommunicationBaseMessageTypeID' | 'SettingsJSON'
    >[] | null | undefined,
): boolean {
    if (!rows?.length) {
        return false;
    }
    return rows.some(
        (r) =>
            UUIDsEqual(r.CommunicationBaseMessageTypeID, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL) &&
            ResolveAllowInboxOrganization(r.SettingsJSON),
    );
}

/**
 * Merges a new R7 `untrustedSenders` value (and optional legacy `replyIdentity` /
 * `allowInboxOrganization` updates) into an existing `SettingsJSON` string without clobbering
 * unrelated channel settings keys.
 */
export function MergeUntrustedSendersIntoSettingsJSON(
    existingSettingsJson: string | null | undefined,
    policy: UntrustedSendersPolicy,
    replyIdentityUpdate?: {
        sync: boolean;
        value: CommunicationChannelPolicySettings['replyIdentity'] | null;
    },
    allowInboxOrganization?: boolean,
): string {
    let parsed: Record<string, unknown> = {};
    const trimmed = existingSettingsJson?.trim() ?? '';
    if (trimmed) {
        try {
            const raw: unknown = JSON.parse(trimmed);
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                parsed = { ...(raw as Record<string, unknown>) };
            }
        } catch {
            parsed = {};
        }
    }
    if (replyIdentityUpdate?.sync) {
        if (replyIdentityUpdate.value) {
            parsed['replyIdentity'] = replyIdentityUpdate.value;
        } else {
            delete parsed['replyIdentity'];
        }
    }
    if (typeof allowInboxOrganization === 'boolean') {
        parsed['allowInboxOrganization'] = allowInboxOrganization;
    }
    parsed['untrustedSenders'] = policy;
    return JSON.stringify(parsed);
}

/** Loads all normalized communication channel policy rows for `policyId` using the caller's provider. */
export async function LoadPolicyChannelRowsForPolicy(
    provider: IMetadataProvider,
    policyId: string | null | undefined,
): Promise<MJAIAgentUserPolicyCommunicationChannelEntity[]> {
    if (!policyId) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    if (!rv || typeof rv.RunView !== 'function') {
        return [];
    }
    try {
        const res = await rv.RunView<MJAIAgentUserPolicyCommunicationChannelEntity>({
            EntityName: 'MJ: AI Agent User Policy Communication Channels',
            ExtraFilter: `AgentUserPolicyID='${EscapeSQLString(policyId)}'`,
            ResultType: 'entity_object',
        });
        if (!res.Success) {
            LogError(
                `[ChiefOfStaffChannelPolicy] Failed to load channel policy rows for policy ${policyId}: ${res.ErrorMessage || 'unknown error'}`,
            );
            return [];
        }
        return Array.isArray(res.Results) ? res.Results : [];
    } catch (err) {
        LogError(`[ChiefOfStaffChannelPolicy] Error loading channel policy rows for policy ${policyId}:`, undefined, err);
        return [];
    }
}

function resolveLegacyChannelPolicy(
    baseMessageTypeId: string,
    draftPolicy: Pick<GovernancePolicyDraft, 'EmailChannelMode' | 'PhoneChannelMode'>,
): ResolvedCommunicationChannelPolicy {
    // Delegates directly to AgentUserPolicyEngine's single-source legacy resolver:
    // - Email preserves Mode + Settings.replyIdentity ('Agent' | 'User')
    // - Phone maps PhoneChannelMode
    // - SMS has no legacy column and safely resolves to { Mode: 'Disabled', Settings: null }
    return ResolveEffectiveCommunicationChannelPolicy(draftPolicy, [], baseMessageTypeId);
}

/**
 * Upserts base-type default `MJ: AI Agent User Policy Communication Channels` rows and aligns
 * any existing provider-specific rows for every channel whose R7 `untrustedSenders` setting or
 * legacy `EmailChannelMode`/`PhoneChannelMode` changed in the My Agents UI.
 */
export async function PersistUntrustedSenderChannelPolicies(params: {
    provider: IMetadataProvider;
    policyId: string;
    existingRows: readonly MJAIAgentUserPolicyCommunicationChannelEntity[];
    desiredDraft: UntrustedSendersPolicyDraft;
    policyDraft: Pick<GovernancePolicyDraft, 'EmailChannelMode' | 'PhoneChannelMode'>;
    priorPolicyDraft?: Pick<GovernancePolicyDraft, 'EmailChannelMode' | 'PhoneChannelMode'> | null;
    allowInboxOrganization?: boolean;
}): Promise<MJAIAgentUserPolicyCommunicationChannelEntity[]> {
    const priorDraft = BuildUntrustedSendersDraftFromChannelRows(params.existingRows);
    const priorAllowInboxOrg = BuildAllowInboxOrganizationFromChannelRows(params.existingRows);
    const updatedRows: MJAIAgentUserPolicyCommunicationChannelEntity[] = [...params.existingRows];
    const defaultRowsByBaseType = new UUIDMap<MJAIAgentUserPolicyCommunicationChannelEntity>();
    const allRowsByBaseType = new UUIDMap<MJAIAgentUserPolicyCommunicationChannelEntity[]>();

    for (const r of updatedRows) {
        if (!r.CommunicationProviderID && !defaultRowsByBaseType.Has(r.CommunicationBaseMessageTypeID)) {
            defaultRowsByBaseType.Set(r.CommunicationBaseMessageTypeID, r);
        }
        const bucket = allRowsByBaseType.Get(r.CommunicationBaseMessageTypeID) ?? [];
        bucket.push(r);
        allRowsByBaseType.Set(r.CommunicationBaseMessageTypeID, bucket);
    }

    for (const ch of INBOUND_UNTRUSTED_CHANNELS) {
        const desired = params.desiredDraft[ch.Key];
        const untrustedChanged = desired !== priorDraft[ch.Key];
        const emailInboxOrgOption = ch.Key === 'Email' ? params.allowInboxOrganization : undefined;
        const inboxOrgChanged =
            ch.Key === 'Email' &&
            typeof emailInboxOrgOption === 'boolean' &&
            emailInboxOrgOption !== priorAllowInboxOrg;
        const existingDefault = defaultRowsByBaseType.Get(ch.BaseMessageTypeID);
        const existingChannelRows = allRowsByBaseType.Get(ch.BaseMessageTypeID) ?? [];

        const legacyEffective = resolveLegacyChannelPolicy(ch.BaseMessageTypeID, params.policyDraft);
        const priorLegacyEffective = params.priorPolicyDraft
            ? resolveLegacyChannelPolicy(ch.BaseMessageTypeID, params.priorPolicyDraft)
            : null;
        const legacyChanged =
            ch.HasLegacyChannelDropdown &&
            priorLegacyEffective != null &&
            (priorLegacyEffective.Mode !== legacyEffective.Mode ||
                priorLegacyEffective.Settings?.replyIdentity !== legacyEffective.Settings?.replyIdentity);

        const shouldCreateDefault =
            !existingDefault &&
            existingChannelRows.length === 0 &&
            (desired !== DEFAULT_UNTRUSTED_SENDERS_POLICY || emailInboxOrgOption === true);

        if (!shouldCreateDefault && !untrustedChanged && !legacyChanged && !inboxOrgChanged) {
            continue;
        }

        if (shouldCreateDefault) {
            const target = await params.provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                params.provider.CurrentUser,
            );
            target.NewRecord();
            target.AgentUserPolicyID = params.policyId;
            target.CommunicationBaseMessageTypeID = ch.BaseMessageTypeID;
            target.CommunicationProviderID = null;
            target.Mode = legacyEffective.Mode;
            target.SettingsJSON = MergeUntrustedSendersIntoSettingsJSON(
                null,
                desired,
                {
                    sync: Boolean(legacyEffective.Settings?.replyIdentity),
                    value: legacyEffective.Settings?.replyIdentity,
                },
                emailInboxOrgOption,
            );
            const ok = await target.Save();
            if (!ok) {
                throw new Error(
                    target.LatestResult?.CompleteMessage ||
                        `Failed to save ${ch.Key} non-owner inbound message policy.`,
                );
            }
            updatedRows.push(target);
            continue;
        }

        // Update all existing rows for this base type so R7 untrustedSenders and email inbox
        // organization stay aligned with zero hidden overrides, while syncing legacy Mode/replyIdentity
        // ONLY on rows whose current Mode still matches the prior legacy value.
        for (const row of existingChannelRows) {
            const rowUntrustedNeedsUpdate = ResolveUntrustedSendersPolicy(row.SettingsJSON) !== desired;
            const rowInboxOrgNeedsUpdate =
                ch.Key === 'Email' &&
                typeof emailInboxOrgOption === 'boolean' &&
                ResolveAllowInboxOrganization(row.SettingsJSON) !== emailInboxOrgOption;
            const rowTracksLegacyMode =
                legacyChanged &&
                priorLegacyEffective != null &&
                row.Mode === priorLegacyEffective.Mode;
            if (!rowUntrustedNeedsUpdate && !rowInboxOrgNeedsUpdate && !rowTracksLegacyMode) {
                continue;
            }
            if (rowTracksLegacyMode) {
                row.Mode = legacyEffective.Mode;
            }
            row.SettingsJSON = MergeUntrustedSendersIntoSettingsJSON(
                row.SettingsJSON,
                desired,
                {
                    sync: rowTracksLegacyMode && ch.Key === 'Email',
                    value: legacyEffective.Settings?.replyIdentity,
                },
                emailInboxOrgOption,
            );
            const ok = await row.Save();
            if (!ok) {
                throw new Error(
                    row.LatestResult?.CompleteMessage ||
                        `Failed to save ${ch.Key} non-owner inbound message policy.`,
                );
            }
        }
    }
    return updatedRows;
}
