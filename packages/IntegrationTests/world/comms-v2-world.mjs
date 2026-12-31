// @world-module core-mj/comms-v2
/**
 * Deterministic multi-entity domain seed fixtures for cross-stack Communications V2
 * and generic BaseCommunicationConsentBridge integration verification.
 */

export const COMMS_V2_WORLD = {
    seedRunTag: 'comms-v2-consent-bridge-world-v1',
    entities: {
        Contacts: '55555555-5555-4555-8555-555555555555',
        Lists: '55555555-5555-4555-8555-555555555501',
        ListDetails: '55555555-5555-4555-8555-555555555502',
        CommunicationSenders: '55555555-5555-4555-8555-555555555503',
        CommunicationEndpoints: '55555555-5555-4555-8555-555555555504',
        CommunicationSuppressions: '55555555-5555-4555-8555-555555555505',
        CommunicationSuppressionLists: '55555555-5555-4555-8555-555555555506',
        CommunicationPreferences: '55555555-5555-4555-8555-555555555507',
        CommunicationPrincipalPreferences: '55555555-5555-4555-8555-555555555508',
        CommunicationConsentAuditLogs: '55555555-5555-4555-8555-555555555509',
        CommunicationLogs: '55555555-5555-4555-8555-55555555550a',
        CommunicationRuns: '55555555-5555-4555-8555-55555555550b',
        CommunicationActivities: '55555555-5555-4555-8555-55555555550c',
    },
    channels: {
        Email: '11111111-1111-4111-8111-111111111111',
    },
    providers: {
        PrimaryEmail: '22222222-2222-4222-8222-222222222222',
        PrimaryEmailMessageType: '33333333-3333-4333-8333-333333333333',
    },
    senders: [
        {
            ID: '44444444-4444-4444-8444-444444444444',
            Name: 'Meridian Communications',
            FromEmail: 'news@meridian.example',
            FromName: 'Meridian Updates',
            CommunicationProviderID: '22222222-2222-4222-8222-222222222222',
            Status: 'Active',
            IsDefault: true,
            EnforcementMode: 'Enforce',
            ParentSenderID: null,
            JurisdictionID: null,
            CredentialID: null,
            PostalAddress: '100 Market St, Austin, TX 78701',
        },
    ],
    preferences: [
        {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'Product Insights Newsletter',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted Out',
            CommunicationSenderID: null,
        },
    ],
    users: [
        {
            ID: '66666666-6666-4666-8666-666666666666',
            Name: 'Comms Ops Admin',
            Email: 'comms.admin@meridian.example',
            Type: 'Owner',
            IsActive: true,
        },
    ],
    contacts: [
        { ID: 'c-101', Email: 'elena.rodriguez@acme.example', FullName: 'Elena Rodriguez', Segment: 'Enterprise' },
        { ID: 'c-102', Email: 'marcus.chen@globex.example', FullName: 'Marcus Chen', Segment: 'Enterprise' },
        { ID: 'c-103', Email: 'priya.patel@initech.example', FullName: 'Priya Patel', Segment: 'MidMarket' },
        { ID: 'c-104', Email: 'david.kim@umbrella.example', FullName: 'David Kim', Segment: 'SMB' },
        { ID: 'c-105', Email: 'owner.optedout@meridian.example', FullName: 'Owner OptedOut', Segment: 'Enterprise' },
        { ID: 'c-106', Email: 'owner.optedin@meridian.example', FullName: 'Owner OptedIn', Segment: 'Enterprise' },
    ],
    lists: {
        AudienceListID: '70000001-aaaa-4aaa-8aaa-000000000001',
        HoldoutListID: '70000001-aaaa-4aaa-8aaa-000000000002',
        SuppressionSourceListID: '70000001-aaaa-4aaa-8aaa-000000000003',
        ManagedSuppressionListID: '70000001-aaaa-4aaa-8aaa-000000000004',
        OtherManagedSuppressionListID: '70000001-aaaa-4aaa-8aaa-000000000005',
    },
};

export function countSeededCommsV2WorldRecords() {
    return (
        COMMS_V2_WORLD.senders.length +
        COMMS_V2_WORLD.preferences.length +
        COMMS_V2_WORLD.users.length +
        COMMS_V2_WORLD.contacts.length +
        Object.keys(COMMS_V2_WORLD.lists).length
    );
}
