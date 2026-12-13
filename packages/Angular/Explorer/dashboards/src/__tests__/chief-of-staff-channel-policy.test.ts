import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import {
    BuildAllowInboxOrganizationFromChannelRows,
    BuildUntrustedSendersDraftFromChannelRows,
    MergeUntrustedSendersIntoSettingsJSON,
    PersistUntrustedSenderChannelPolicies,
} from '../ChiefOfStaff/chief-of-staff-channel-policy';

describe('R7 My Agents non-owner inbound message channel settings helpers', () => {
    it('defaults all inbound channels to Ignore when rows or SettingsJSON are absent and reads explicit settings', () => {
        expect(BuildUntrustedSendersDraftFromChannelRows([])).toEqual({
            Email: 'Ignore',
            SMS: 'Ignore',
            Phone: 'Ignore',
        });

        const draft = BuildUntrustedSendersDraftFromChannelRows([
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                CommunicationProviderID: null,
                SettingsJSON: JSON.stringify({ replyIdentity: 'Agent', untrustedSenders: 'NotifyOnly' }),
            },
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
                CommunicationProviderID: null,
                SettingsJSON: JSON.stringify({ untrustedSenders: 'DraftForApproval' }),
            },
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE,
                CommunicationProviderID: null,
                SettingsJSON: JSON.stringify({ untrustedSenders: 'InvalidValue' }),
            },
        ]);

        expect(draft).toEqual({
            Email: 'NotifyOnly',
            SMS: 'DraftForApproval',
            Phone: 'Ignore',
        });
    });

    it('preserves existing SettingsJSON keys when updating untrustedSenders', () => {
        const merged = MergeUntrustedSendersIntoSettingsJSON(
            JSON.stringify({ replyIdentity: 'Agent', customKey: 42 }),
            'DraftForApproval',
        );
        expect(JSON.parse(merged)).toEqual({
            replyIdentity: 'Agent',
            customKey: 42,
            untrustedSenders: 'DraftForApproval',
        });
    });

    it('upserts only changed channel rows and skips creating default Ignore rows', async () => {
        const createdRows: Array<Record<string, unknown>> = [];
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    AgentUserPolicyID: '',
                    CommunicationBaseMessageTypeID: '',
                    CommunicationProviderID: null,
                    Mode: 'Disabled',
                    SettingsJSON: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        createdRows.push({ ...row });
                        return true;
                    }),
                };
                return row as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;
            }),
        } as unknown as IMetadataProvider;

        const result = await PersistUntrustedSenderChannelPolicies({
            provider,
            policyId: 'policy-1',
            existingRows: [],
            desiredDraft: {
                Email: 'NotifyOnly',
                SMS: 'Ignore',
                Phone: 'Ignore',
            },
            policyDraft: {
                EmailChannelMode: 'SendAsAgent',
                PhoneChannelMode: 'Disabled',
            },
        });

        expect(result).toHaveLength(1);
        expect(createdRows).toHaveLength(1);
        expect(createdRows[0].CommunicationBaseMessageTypeID).toBe(COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL);
        expect(createdRows[0].Mode).toBe('Reply Autonomous');
        expect(JSON.parse(String(createdRows[0].SettingsJSON))).toEqual({
            replyIdentity: 'Agent',
            untrustedSenders: 'NotifyOnly',
        });
    });

    it('keeps SMS Mode Disabled when Phone is enabled, preserves Email SendAsUser replyIdentity, syncs legacy Mode changes onto existing rows, and aligns provider-specific rows', async () => {
        const createdRows: Array<Record<string, unknown>> = [];
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    AgentUserPolicyID: '',
                    CommunicationBaseMessageTypeID: '',
                    CommunicationProviderID: null,
                    Mode: 'Disabled',
                    SettingsJSON: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        createdRows.push({ ...row });
                        return true;
                    }),
                };
                return row as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;
            }),
        } as unknown as IMetadataProvider;

        // 1. SMS row creation MUST default Mode to Disabled (never borrow PhoneChannelMode)
        //    and Email SendAsUser MUST preserve replyIdentity: 'User'.
        const step1 = await PersistUntrustedSenderChannelPolicies({
            provider,
            policyId: 'policy-1',
            existingRows: [],
            desiredDraft: {
                Email: 'NotifyOnly',
                SMS: 'DraftForApproval',
                Phone: 'Ignore',
            },
            policyDraft: {
                EmailChannelMode: 'SendAsUser',
                PhoneChannelMode: 'OutboundAutonomous',
            },
        });
        expect(step1).toHaveLength(2);
        const emailCreated = createdRows.find(
            (r) => r.CommunicationBaseMessageTypeID === COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
        );
        const smsCreated = createdRows.find(
            (r) => r.CommunicationBaseMessageTypeID === COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
        );
        expect(emailCreated?.Mode).toBe('Reply Autonomous');
        expect(JSON.parse(String(emailCreated?.SettingsJSON))).toEqual({
            replyIdentity: 'User',
            untrustedSenders: 'NotifyOnly',
        });
        expect(smsCreated?.Mode).toBe('Disabled');
        expect(JSON.parse(String(smsCreated?.SettingsJSON))).toEqual({
            untrustedSenders: 'DraftForApproval',
        });

        // 2. Later legacy EmailChannelMode change (SendAsUser -> DraftOnly) updates existing row's Mode
        //    and clears stale replyIdentity even when untrustedSenders did not change.
        const existingEmailRow = {
            AgentUserPolicyID: 'policy-1',
            CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
            CommunicationProviderID: null,
            Mode: 'Reply Autonomous',
            SettingsJSON: JSON.stringify({ replyIdentity: 'User', untrustedSenders: 'NotifyOnly' }),
            Save: vi.fn(async () => true),
        } as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;
        const providerSpecificEmailRow = {
            AgentUserPolicyID: 'policy-1',
            CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
            CommunicationProviderID: 'prov-sendgrid-1',
            Mode: 'Reply Autonomous',
            SettingsJSON: JSON.stringify({ replyIdentity: 'User', untrustedSenders: 'DraftForApproval' }),
            Save: vi.fn(async () => true),
        } as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;

        // UI draft must NOT hide a more permissive provider-specific row behind the base-type row
        expect(
            BuildUntrustedSendersDraftFromChannelRows([existingEmailRow, providerSpecificEmailRow]),
        ).toEqual({
            Email: 'DraftForApproval',
            SMS: 'Ignore',
            Phone: 'Ignore',
        });

        await PersistUntrustedSenderChannelPolicies({
            provider,
            policyId: 'policy-1',
            existingRows: [existingEmailRow, providerSpecificEmailRow],
            desiredDraft: {
                Email: 'Ignore',
                SMS: 'Ignore',
                Phone: 'Ignore',
            },
            priorPolicyDraft: {
                EmailChannelMode: 'SendAsUser',
                PhoneChannelMode: 'Disabled',
            },
            policyDraft: {
                EmailChannelMode: 'DraftOnly',
                PhoneChannelMode: 'Disabled',
            },
        });

        expect(existingEmailRow.Mode).toBe('Draft Only');
        expect(JSON.parse(String(existingEmailRow.SettingsJSON))).toEqual({ untrustedSenders: 'Ignore' });
        expect(existingEmailRow.Save).toHaveBeenCalledTimes(1);

        expect(providerSpecificEmailRow.Mode).toBe('Draft Only');
        expect(JSON.parse(String(providerSpecificEmailRow.SettingsJSON))).toEqual({
            untrustedSenders: 'Ignore',
        });
        expect(providerSpecificEmailRow.Save).toHaveBeenCalledTimes(1);

        // 3. Deliberate provider-specific Mode override (e.g. 'Reply With Approval' when legacy was 'Reply Autonomous')
        //    is preserved on legacy EmailChannelMode change while still aligning untrustedSenders.
        const customOverrideProviderRow = {
            AgentUserPolicyID: 'policy-1',
            CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
            CommunicationProviderID: 'prov-custom-override',
            Mode: 'Reply With Approval',
            SettingsJSON: JSON.stringify({ untrustedSenders: 'DraftForApproval' }),
            Save: vi.fn(async () => true),
        } as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;

        await PersistUntrustedSenderChannelPolicies({
            provider,
            policyId: 'policy-1',
            existingRows: [customOverrideProviderRow],
            desiredDraft: {
                Email: 'NotifyOnly',
                SMS: 'Ignore',
                Phone: 'Ignore',
            },
            priorPolicyDraft: {
                EmailChannelMode: 'SendAsUser',
                PhoneChannelMode: 'Disabled',
            },
            policyDraft: {
                EmailChannelMode: 'DraftOnly',
                PhoneChannelMode: 'Disabled',
            },
        });

        expect(customOverrideProviderRow.Mode).toBe('Reply With Approval');
        expect(JSON.parse(String(customOverrideProviderRow.SettingsJSON))).toEqual({
            untrustedSenders: 'NotifyOnly',
        });
        expect(customOverrideProviderRow.Save).toHaveBeenCalledTimes(1);
    });

    it('reads and persists orthogonal Email allowInboxOrganization independently of EmailChannelMode and untrustedSenders', async () => {
        expect(BuildAllowInboxOrganizationFromChannelRows([])).toBe(false);
        expect(
            BuildAllowInboxOrganizationFromChannelRows([
                {
                    CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                    SettingsJSON: JSON.stringify({ allowInboxOrganization: true }),
                },
            ]),
        ).toBe(true);

        const createdRows: Array<Record<string, unknown>> = [];
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    AgentUserPolicyID: '',
                    CommunicationBaseMessageTypeID: '',
                    CommunicationProviderID: null,
                    Mode: 'Disabled',
                    SettingsJSON: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        createdRows.push({ ...row });
                        return true;
                    }),
                };
                return row as unknown as MJAIAgentUserPolicyCommunicationChannelEntity;
            }),
        } as unknown as IMetadataProvider;

        const saved = await PersistUntrustedSenderChannelPolicies({
            provider,
            policyId: 'policy-org-1',
            existingRows: [],
            desiredDraft: {
                Email: 'Ignore',
                SMS: 'Ignore',
                Phone: 'Ignore',
            },
            policyDraft: {
                EmailChannelMode: 'DraftOnly',
                PhoneChannelMode: 'Disabled',
            },
            allowInboxOrganization: true,
        });

        expect(saved).toHaveLength(1);
        expect(createdRows).toHaveLength(1);
        expect(createdRows[0].Mode).toBe('Draft Only');
        expect(JSON.parse(String(createdRows[0].SettingsJSON))).toEqual({
            untrustedSenders: 'Ignore',
            allowInboxOrganization: true,
        });
        expect(BuildAllowInboxOrganizationFromChannelRows(saved)).toBe(true);
    });
});
