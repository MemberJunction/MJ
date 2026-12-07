import { describe, it, expect } from 'vitest';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    LEGACY_CALENDAR_CHANNEL_MODE_MAP,
    LEGACY_EMAIL_CHANNEL_MODE_MAP,
    LEGACY_EMAIL_CHANNEL_POLICY_MAP,
    LEGACY_MESSAGING_CHANNEL_MODE_MAP,
    LEGACY_PHONE_CHANNEL_MODE_MAP,
    ResolveAllowInboxDelete,
    ResolveAllowInboxOrganization,
    ResolveEffectiveCommunicationChannelMode,
    ResolveEffectiveCommunicationChannelPolicy,
    type CommunicationChannelPolicyRow,
    type LegacyPolicyChannelColumns,
} from '../AgentUserPolicyEngine';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';

const PROVIDER_TWILIO = '11111111-1111-4111-8111-111111111111';
const PROVIDER_GMAIL = '22222222-2222-4222-8222-222222222222';

describe('ResolveEffectiveCommunicationChannelMode', () => {
    it('enforces exact precedence: provider row -> type default row -> deprecated column -> Disabled', () => {
        const legacyPolicy: LegacyPolicyChannelColumns = {
            EmailChannelMode: 'DraftOnly',
            PhoneChannelMode: 'InboundOnly',
            MessagingChannelMode: 'Enabled',
            CalendarChannelMode: 'ProposeWithApproval',
        };
        const rows: CommunicationChannelPolicyRow[] = [
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                CommunicationProviderID: null,
                Mode: 'Receive Only',
            },
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                CommunicationProviderID: PROVIDER_GMAIL,
                Mode: 'Reply With Approval',
            },
        ];

        // 1. Provider-specific override wins over type default and legacy column
        expect(
            ResolveEffectiveCommunicationChannelMode(
                legacyPolicy,
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                PROVIDER_GMAIL
            )
        ).toBe('Reply With Approval');

        // 2. Type-default row wins over legacy column when provider has no specific row
        expect(
            ResolveEffectiveCommunicationChannelMode(
                legacyPolicy,
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                PROVIDER_TWILIO
            )
        ).toBe('Receive Only');

        // 3. Deprecated legacy column used when no normalized row exists for that channel
        expect(
            ResolveEffectiveCommunicationChannelMode(
                legacyPolicy,
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE
            )
        ).toBe('Receive Only');

        // 4. SMS (no legacy column) defaults strictly to Disabled when no normalized row exists
        expect(
            ResolveEffectiveCommunicationChannelMode(
                legacyPolicy,
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS
            )
        ).toBe('Disabled');

        // 5. Missing policy & empty rows defaults strictly to Disabled
        expect(
            ResolveEffectiveCommunicationChannelMode(
                null,
                [],
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL
            )
        ).toBe('Disabled');
    });

    it('maps every legacy EmailChannelMode value accurately and preserves replyIdentity in Settings', () => {
        expect(LEGACY_EMAIL_CHANNEL_MODE_MAP).toEqual({
            Disabled: 'Disabled',
            ReadOnly: 'Receive Only',
            DraftOnly: 'Draft Only',
            SendAsAgent: 'Reply Autonomous',
            SendAsUser: 'Reply Autonomous',
        });
        expect(LEGACY_EMAIL_CHANNEL_POLICY_MAP).toEqual({
            Disabled: { Mode: 'Disabled', Settings: null },
            ReadOnly: { Mode: 'Receive Only', Settings: null },
            DraftOnly: { Mode: 'Draft Only', Settings: null },
            SendAsAgent: { Mode: 'Reply Autonomous', Settings: { replyIdentity: 'Agent' } },
            SendAsUser: { Mode: 'Reply Autonomous', Settings: { replyIdentity: 'User' } },
        });
        for (const [legacy, expected] of Object.entries(LEGACY_EMAIL_CHANNEL_POLICY_MAP)) {
            const resolved = ResolveEffectiveCommunicationChannelPolicy(
                { EmailChannelMode: legacy as LegacyPolicyChannelColumns['EmailChannelMode'] },
                [],
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL
            );
            expect(resolved).toEqual(expected);
            expect(
                ResolveEffectiveCommunicationChannelMode(
                    { EmailChannelMode: legacy as LegacyPolicyChannelColumns['EmailChannelMode'] },
                    [],
                    COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL
                )
            ).toBe(expected.Mode);
        }
    });

    it('parses SettingsJSON from normalized rows and ignores malformed JSON safely', () => {
        const rows: CommunicationChannelPolicyRow[] = [
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                CommunicationProviderID: null,
                Mode: 'Reply Autonomous',
                SettingsJSON: JSON.stringify({ replyIdentity: 'User', maxDailyOutboundCount: 25 }),
            },
            {
                CommunicationBaseMessageTypeID: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                CommunicationProviderID: PROVIDER_GMAIL,
                Mode: 'Reply Autonomous',
                SettingsJSON: '{invalid-json',
            },
        ];

        expect(
            ResolveEffectiveCommunicationChannelPolicy(
                { EmailChannelMode: 'SendAsAgent' },
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL
            )
        ).toEqual({
            Mode: 'Reply Autonomous',
            Settings: { replyIdentity: 'User', maxDailyOutboundCount: 25 },
        });

        expect(
            ResolveEffectiveCommunicationChannelPolicy(
                { EmailChannelMode: 'SendAsAgent' },
                rows,
                COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                PROVIDER_GMAIL
            )
        ).toEqual({
            Mode: 'Reply Autonomous',
            Settings: null,
        });
    });

    it('maps every legacy PhoneChannelMode value accurately', () => {
        expect(LEGACY_PHONE_CHANNEL_MODE_MAP).toEqual({
            Disabled: 'Disabled',
            InboundOnly: 'Receive Only',
            OutboundWithApproval: 'Reply With Approval',
            OutboundAutonomous: 'Reply Autonomous',
        });
        for (const [legacy, expected] of Object.entries(LEGACY_PHONE_CHANNEL_MODE_MAP)) {
            expect(
                ResolveEffectiveCommunicationChannelMode(
                    { PhoneChannelMode: legacy as LegacyPolicyChannelColumns['PhoneChannelMode'] },
                    [],
                    COMMUNICATION_BASE_MESSAGE_TYPE_IDS.PHONE
                )
            ).toBe(expected);
        }
    });

    it('maps every legacy MessagingChannelMode value accurately', () => {
        expect(LEGACY_MESSAGING_CHANNEL_MODE_MAP).toEqual({
            Disabled: 'Disabled',
            Enabled: 'Reply Autonomous',
        });
        for (const [legacy, expected] of Object.entries(LEGACY_MESSAGING_CHANNEL_MODE_MAP)) {
            expect(
                ResolveEffectiveCommunicationChannelMode(
                    { MessagingChannelMode: legacy as LegacyPolicyChannelColumns['MessagingChannelMode'] },
                    [],
                    COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING
                )
            ).toBe(expected);
        }
    });

    it('maps every legacy CalendarChannelMode value accurately', () => {
        expect(LEGACY_CALENDAR_CHANNEL_MODE_MAP).toEqual({
            Disabled: 'Disabled',
            ReadOnly: 'Receive Only',
            ProposeWithApproval: 'Reply With Approval',
            Autonomous: 'Reply Autonomous',
        });
        for (const [legacy, expected] of Object.entries(LEGACY_CALENDAR_CHANNEL_MODE_MAP)) {
            expect(
                ResolveEffectiveCommunicationChannelMode(
                    { CalendarChannelMode: legacy as LegacyPolicyChannelColumns['CalendarChannelMode'] },
                    [],
                    COMMUNICATION_BASE_MESSAGE_TYPE_IDS.CALENDAR
                )
            ).toBe(expected);
        }
    });
});

describe('Email inbox organization policy resolution and evaluation', () => {
    it('fails closed for allowInboxOrganization and allowInboxDelete when absent or malformed', () => {
        expect(ResolveAllowInboxOrganization(null)).toBe(false);
        expect(ResolveAllowInboxOrganization(undefined)).toBe(false);
        expect(ResolveAllowInboxOrganization('{bad-json')).toBe(false);
        expect(ResolveAllowInboxOrganization({})).toBe(false);
        expect(ResolveAllowInboxOrganization({ allowInboxOrganization: false })).toBe(false);
        expect(ResolveAllowInboxOrganization({ allowInboxOrganization: true })).toBe(true);
        expect(ResolveAllowInboxOrganization(JSON.stringify({ allowInboxOrganization: true }))).toBe(true);

        expect(ResolveAllowInboxDelete(null)).toBe(false);
        expect(ResolveAllowInboxDelete({ allowInboxDelete: false })).toBe(false);
        expect(ResolveAllowInboxDelete({ allowInboxDelete: true })).toBe(true);
        expect(ResolveAllowInboxDelete(JSON.stringify({ allowInboxDelete: true }))).toBe(true);
    });

    it('permits Organize orthogonally when EmailChannelMode is DraftOnly or ReadOnly and allowInboxOrganization is true', () => {
        const engine = AgentUserPolicyEngine.Instance;
        const draftOnlyPolicy = {
            Status: 'Active',
            EmailChannelMode: 'DraftOnly',
            RequireApprovalForDestructiveActions: true,
        } as MJAIAgentUserPolicyEntity;

        const denied = engine.EvaluateEmailInboxOrganization(draftOnlyPolicy, null, 'Organize');
        expect(denied.verdict).toBe('Deny');
        expect(denied.policyField).toBe('allowInboxOrganization');

        const allowedDraftOnly = engine.EvaluateEmailInboxOrganization(
            draftOnlyPolicy,
            { allowInboxOrganization: true },
            'Organize'
        );
        expect(allowedDraftOnly.verdict).toBe('Allow');
        expect(allowedDraftOnly.mode).toBe('DraftOnly');

        const readOnlyPolicy = {
            Status: 'Active',
            EmailChannelMode: 'ReadOnly',
        } as MJAIAgentUserPolicyEntity;
        expect(
            engine.EvaluateEmailInboxOrganization(readOnlyPolicy, { allowInboxOrganization: true }, 'Organize').verdict
        ).toBe('Allow');

        const disabledPolicy = {
            Status: 'Active',
            EmailChannelMode: 'Disabled',
        } as MJAIAgentUserPolicyEntity;
        expect(
            engine.EvaluateEmailInboxOrganization(disabledPolicy, { allowInboxOrganization: true }, 'Organize').verdict
        ).toBe('Deny');
        expect(
            engine.EvaluateEmailInboxOrganization(
                disabledPolicy,
                { allowInboxOrganization: true, allowInboxDelete: true },
                'Delete'
            ).verdict
        ).toBe('Deny');
    });

    it('fails closed for Delete (Trash) unless allowInboxDelete is explicitly true and gates behind approval by default', () => {
        const engine = AgentUserPolicyEngine.Instance;
        const defaultPolicy = {
            Status: 'Active',
            EmailChannelMode: 'DraftOnly',
            RequireApprovalForDestructiveActions: true,
        } as MJAIAgentUserPolicyEntity;

        expect(engine.EvaluateEmailInboxOrganization(defaultPolicy, null, 'Delete').verdict).toBe('Deny');
        const orgOnlyDelete = engine.EvaluateEmailInboxOrganization(
            defaultPolicy,
            { allowInboxOrganization: true },
            'Delete'
        );
        expect(orgOnlyDelete.verdict).toBe('Deny');
        expect(orgOnlyDelete.policyField).toBe('allowInboxDelete');

        expect(
            engine.EvaluateEmailInboxOrganization(defaultPolicy, { allowInboxDelete: true }, 'Delete').verdict
        ).toBe('RequireApproval');

        const autonomousDeletePolicy = {
            Status: 'Active',
            EmailChannelMode: 'DraftOnly',
            RequireApprovalForDestructiveActions: false,
        } as MJAIAgentUserPolicyEntity;
        expect(
            engine.EvaluateEmailInboxOrganization(autonomousDeletePolicy, { allowInboxDelete: true }, 'Delete').verdict
        ).toBe('Allow');
    });
});
