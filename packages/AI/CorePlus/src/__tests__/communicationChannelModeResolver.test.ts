import { describe, it, expect } from 'vitest';
import {
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    LEGACY_CALENDAR_CHANNEL_MODE_MAP,
    LEGACY_EMAIL_CHANNEL_MODE_MAP,
    LEGACY_EMAIL_CHANNEL_POLICY_MAP,
    LEGACY_MESSAGING_CHANNEL_MODE_MAP,
    LEGACY_PHONE_CHANNEL_MODE_MAP,
    ResolveEffectiveCommunicationChannelMode,
    ResolveEffectiveCommunicationChannelPolicy,
    type CommunicationChannelPolicyRow,
    type LegacyPolicyChannelColumns,
} from '../AgentUserPolicyEngine';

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
