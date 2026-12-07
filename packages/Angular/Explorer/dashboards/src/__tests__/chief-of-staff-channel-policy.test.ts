import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentUserPolicyCommunicationChannelEntity } from '@memberjunction/core-entities';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import {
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
        expect(JSON.parse(String(createdRows[0].SettingsJSON))).toEqual({ untrustedSenders: 'NotifyOnly' });
    });
});
