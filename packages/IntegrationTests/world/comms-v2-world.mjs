/**
 * Deterministic multi-entity domain seed fixture for cross-stack Comms V2 & ConsentBridge
 * verification (SQL Server & PostgreSQL parity). Zero OpenApp references.
 */

export const COMMS_V2_WORLD = {
    seedRunTag: 'comms-v2-world-v1',
    entities: {
        Contacts: '10000002-5ca5-4098-8002-000000000001',
        Agents: '10000002-5ca5-4098-8002-000000000002',
        Users: '10000002-5ca5-4098-8002-000000000003',
    },
    users: [
        {
            ID: '40000002-5ca5-4098-8002-000000000001',
            Name: 'Marketing Ops Lead',
            Email: 'ops.lead@example.org',
            Type: 'Owner',
            IsActive: true,
        },
        {
            ID: '40000002-5ca5-4098-8002-000000000002',
            Name: 'Comms System User',
            Email: 'comms.system@example.org',
            Type: 'System',
            IsActive: true,
        },
    ],
    roles: [
        { ID: '30000002-5ca5-4098-8002-000000000001', Name: 'CommsDispatcher' },
    ],
    channels: [
        { ID: 'c1000002-5ca5-4098-8002-000000000001', Name: 'Email', DriverClass: 'Email' },
        { ID: 'c1000002-5ca5-4098-8002-000000000002', Name: 'SMS', DriverClass: 'SMS' },
    ],
    providers: [
        {
            ID: 'p1000002-5ca5-4098-8002-000000000001',
            Name: 'IntegrationMockESP',
            Status: 'Active',
            DeliveryGuarantee: 'At Least Once',
        },
        {
            ID: 'p1000002-5ca5-4098-8002-000000000002',
            Name: 'Twilio',
            Status: 'Active',
            DeliveryGuarantee: 'At Most Once',
        },
    ],
    providerMessageTypes: [
        {
            ID: 'pm100002-5ca5-4098-8002-000000000001',
            CommunicationProviderID: 'p1000002-5ca5-4098-8002-000000000001',
            CommunicationBaseMessageTypeID: 'c1000002-5ca5-4098-8002-000000000001',
            Name: 'SingleEmail',
            Status: 'Active',
        },
        {
            ID: 'pm100002-5ca5-4098-8002-000000000002',
            CommunicationProviderID: 'p1000002-5ca5-4098-8002-000000000002',
            CommunicationBaseMessageTypeID: 'c1000002-5ca5-4098-8002-000000000002',
            Name: 'SMS',
            Status: 'Active',
        },
    ],
    senders: [
        {
            ID: 's1000002-5ca5-4098-8002-000000000001',
            Name: 'Enterprise Product Dispatch',
            CommunicationProviderID: 'p1000002-5ca5-4098-8002-000000000001',
            FromEmail: 'dispatch@example.org',
            FromName: 'Enterprise Dispatch',
            PostalAddress: '100 Market St, San Francisco, CA 94105',
            Status: 'Active',
            IsDefault: true,
            EnforcementMode: 'Enforce',
        },
    ],
    preferences: [
        {
            ID: 'pr100002-5ca5-4098-8002-000000000001',
            Name: 'Product Announcements',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted In',
            CommunicationSenderID: null,
        },
        {
            ID: 'pr100002-5ca5-4098-8002-000000000002',
            Name: 'Security Advisories',
            Status: 'Active',
            MessageClass: 'Operational',
            DefaultState: 'Opted In',
            CommunicationSenderID: null,
        },
    ],
    lists: [
        {
            ID: 'l1000002-5ca5-4098-8002-000000000001',
            Name: 'Q4 Launch Audience',
            EntityID: '10000002-5ca5-4098-8002-000000000001',
        },
        {
            ID: 'l1000002-5ca5-4098-8002-000000000002',
            Name: 'Split Test Holdout Cell',
            EntityID: '10000002-5ca5-4098-8002-000000000001',
        },
        {
            ID: 'l1000002-5ca5-4098-8002-000000000003',
            Name: 'Compliance Do-Not-Email List',
            EntityID: '10000002-5ca5-4098-8002-000000000001',
        },
    ],
    suppressionLists: [
        {
            ID: 'sl100002-5ca5-4098-8002-000000000001',
            Name: 'Synced DNE List',
            ListID: 'l1000002-5ca5-4098-8002-000000000003',
            Reason: 'Admin Block',
            CommunicationSenderID: 's1000002-5ca5-4098-8002-000000000001',
            CommunicationPreferenceID: null,
            BaseMessageTypeID: null,
            AutoSync: true,
            Status: 'Active',
        },
    ],
    contacts: [
        { ID: 'contact-alice', Name: 'Alice Mercer', Email: 'alice.mercer@example.org', Segment: 'Enterprise' },
        { ID: 'contact-bob', Name: 'Bob Vance', Email: 'bob.vance@example.org', Segment: 'Enterprise' },
        { ID: 'contact-carol', Name: 'Carol Reyes', Email: 'carol.reyes@example.org', Segment: 'MidMarket' },
        { ID: 'contact-dave', Name: 'Dave Park', Email: 'dave.park@example.org', Segment: 'Holdout' },
        { ID: 'contact-eve', Name: 'Eve Patel', Email: 'eve.patel@example.org', Segment: 'DNE' },
    ],
    agentEndpoints: [
        {
            ID: 'ep-agent-alice',
            Address: 'research-agent@agents.example.org',
            EndpointKind: 'Agent',
            AgentProtocol: 'A2A',
            OwnerPrincipalEntityID: '10000002-5ca5-4098-8002-000000000001',
            OwnerPrincipalRecordID: 'contact-alice',
            AgentCardURL: 'https://agents.example.org/research/.well-known/agent.json',
        },
        {
            ID: 'ep-agent-bob',
            Address: 'ops-agent@agents.example.org',
            EndpointKind: 'Agent',
            AgentProtocol: 'A2A',
            OwnerPrincipalEntityID: '10000002-5ca5-4098-8002-000000000001',
            OwnerPrincipalRecordID: 'contact-bob',
            AgentCardURL: 'https://agents.example.org/ops/.well-known/agent.json',
        },
    ],
};

export function countSeededCommsV2WorldRecords() {
    return (
        COMMS_V2_WORLD.users.length +
        COMMS_V2_WORLD.roles.length +
        COMMS_V2_WORLD.channels.length +
        COMMS_V2_WORLD.providers.length +
        COMMS_V2_WORLD.providerMessageTypes.length +
        COMMS_V2_WORLD.senders.length +
        COMMS_V2_WORLD.preferences.length +
        COMMS_V2_WORLD.lists.length +
        COMMS_V2_WORLD.suppressionLists.length +
        COMMS_V2_WORLD.contacts.length +
        COMMS_V2_WORLD.agentEndpoints.length
    );
}
