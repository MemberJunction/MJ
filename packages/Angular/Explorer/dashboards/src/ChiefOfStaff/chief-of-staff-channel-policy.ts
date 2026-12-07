import { IMetadataProvider, RunView } from '@memberjunction/core';
import type { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import {
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    DEFAULT_UNTRUSTED_SENDERS_POLICY,
    LEGACY_EMAIL_CHANNEL_MODE_MAP,
    LEGACY_PHONE_CHANNEL_MODE_MAP,
    ResolveUntrustedSendersPolicy,
    type NormalizedCommunicationChannelMode,
    type UntrustedSendersPolicy,
} from '@memberjunction/ai-core-plus';
import { EscapeSQLString, UUIDMap } from '@memberjunction/global';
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
}[] = [
    {
        Key: 'Email',
        Label: 'Email — Non-owner inbound messages',
        IconClass: 'fa-solid fa-envelope',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
    },
    {
        Key: 'SMS',
        Label: 'SMS — Non-owner inbound messages',
        IconClass: 'fa-solid fa-comment-sms',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
    },
    {
        Key: 'Phone',
        Label: 'Phone — Non-owner inbound messages',
        IconClass: 'fa-solid fa-phone',
        BaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE,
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

/**
 * Extracts per-channel R7 `untrustedSenders` settings from a policy's
 * `MJ: AI Agent User Policy Communication Channels` rows, defaulting every unset channel to `'Ignore'`.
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
    const defaultByBaseType = new UUIDMap<(typeof rows)[number]>();
    const fallbackByBaseType = new UUIDMap<(typeof rows)[number]>();
    for (const r of rows) {
        if (!r.CommunicationProviderID && !defaultByBaseType.Has(r.CommunicationBaseMessageTypeID)) {
            defaultByBaseType.Set(r.CommunicationBaseMessageTypeID, r);
        }
        if (!fallbackByBaseType.Has(r.CommunicationBaseMessageTypeID)) {
            fallbackByBaseType.Set(r.CommunicationBaseMessageTypeID, r);
        }
    }
    for (const ch of INBOUND_UNTRUSTED_CHANNELS) {
        const matchedRow =
            defaultByBaseType.Get(ch.BaseMessageTypeID) ??
            fallbackByBaseType.Get(ch.BaseMessageTypeID);
        draft[ch.Key] = ResolveUntrustedSendersPolicy(matchedRow?.SettingsJSON);
    }
    return draft;
}

/**
 * Merges a new R7 `untrustedSenders` value into an existing `SettingsJSON` string without
 * clobbering any other channel settings keys (e.g., `replyIdentity`).
 */
export function MergeUntrustedSendersIntoSettingsJSON(
    existingSettingsJson: string | null | undefined,
    policy: UntrustedSendersPolicy,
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
        return res.Success && Array.isArray(res.Results) ? res.Results : [];
    } catch {
        return [];
    }
}

function resolveChannelModeForKey(
    key: InboundUntrustedChannelKey,
    draftPolicy: Pick<GovernancePolicyDraft, 'EmailChannelMode' | 'PhoneChannelMode'>,
): NormalizedCommunicationChannelMode {
    if (key === 'Email') {
        return LEGACY_EMAIL_CHANNEL_MODE_MAP[draftPolicy.EmailChannelMode] ?? 'Disabled';
    }
    return LEGACY_PHONE_CHANNEL_MODE_MAP[draftPolicy.PhoneChannelMode] ?? 'Disabled';
}

/**
 * Upserts base-type default `MJ: AI Agent User Policy Communication Channels` rows for every
 * channel whose R7 `untrustedSenders` setting changed in the My Agents UI.
 */
export async function PersistUntrustedSenderChannelPolicies(params: {
    provider: IMetadataProvider;
    policyId: string;
    existingRows: readonly MJAIAgentUserPolicyCommunicationChannelEntity[];
    desiredDraft: UntrustedSendersPolicyDraft;
    policyDraft: Pick<GovernancePolicyDraft, 'EmailChannelMode' | 'PhoneChannelMode'>;
}): Promise<MJAIAgentUserPolicyCommunicationChannelEntity[]> {
    const priorDraft = BuildUntrustedSendersDraftFromChannelRows(params.existingRows);
    const updatedRows: MJAIAgentUserPolicyCommunicationChannelEntity[] = [...params.existingRows];
    const defaultRowsByBaseType = new UUIDMap<MJAIAgentUserPolicyCommunicationChannelEntity>();
    for (const r of updatedRows) {
        if (!r.CommunicationProviderID && !defaultRowsByBaseType.Has(r.CommunicationBaseMessageTypeID)) {
            defaultRowsByBaseType.Set(r.CommunicationBaseMessageTypeID, r);
        }
    }

    for (const ch of INBOUND_UNTRUSTED_CHANNELS) {
        const desired = params.desiredDraft[ch.Key];
        const existing = defaultRowsByBaseType.Get(ch.BaseMessageTypeID);
        if (!existing && desired === priorDraft[ch.Key] && desired === DEFAULT_UNTRUSTED_SENDERS_POLICY) {
            continue;
        }
        if (existing && desired === priorDraft[ch.Key]) {
            continue;
        }
        const target =
            existing ??
            (await params.provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                params.provider.CurrentUser,
            ));
        if (!existing) {
            target.NewRecord();
            target.AgentUserPolicyID = params.policyId;
            target.CommunicationBaseMessageTypeID = ch.BaseMessageTypeID;
            target.CommunicationProviderID = null;
            target.Mode = resolveChannelModeForKey(ch.Key, params.policyDraft);
        }
        target.SettingsJSON = MergeUntrustedSendersIntoSettingsJSON(target.SettingsJSON, desired);
        const ok = await target.Save();
        if (!ok) {
            throw new Error(
                target.LatestResult?.CompleteMessage ||
                    `Failed to save ${ch.Key} non-owner inbound message policy.`,
            );
        }
        if (!existing) {
            updatedRows.push(target);
        }
    }
    return updatedRows;
}
