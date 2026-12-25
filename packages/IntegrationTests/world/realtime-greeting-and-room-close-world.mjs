// @world-module core-mj/realtime-greeting-and-room-close
/**
 * Deterministic multi-entity domain seed fixtures for Realtime Greeting Audio Suppression &
 * LiveKit Room-Close Self-Termination cross-stack integration checks.
 *
 * Covers 27 domain records spanning:
 * - 4 Organizations (Companies)
 * - 3 Roles + 6 EntityPermission grants (`MJ: AI Bridge Providers`, `MJ: AI Agent Session Bridges`)
 * - 4 Users + 4 UserRole assignments
 * - 3 UserSettings storing per-user greeting suppression preferences (`mj.realtime.greetingSuppression`)
 * - 3 AIBridgeProvider records (Active LiveKit, Active Loopback, Disabled LiveKit)
 */

export const REALTIME_GREETING_CLOSE_WORLD = {
    seedRunTag: 'realtime-greeting-and-room-close-world-v1',
    greetingSettingKey: 'mj.realtime.greetingSuppression',
    companies: [
        {
            ID: '11000005-7301-4001-8001-000000000001',
            Name: 'Summit Voice Care (RG Seed)',
            Description: 'Patient intake voice room with greeting suppression.',
            Website: 'https://summit-voice.example.com',
        },
        {
            ID: '11000005-7301-4001-8001-000000000002',
            Name: 'Crestline Wealth Advisors (RG Seed)',
            Description: 'Client briefing voice room with buffered inbound greeting window.',
            Website: 'https://crestline-wealth.example.com',
        },
        {
            ID: '11000005-7301-4001-8001-000000000003',
            Name: 'Beacon Dispatch Group (RG Seed)',
            Description: 'Field dispatch room lifecycle management.',
            Website: 'https://beacon-dispatch.example.com',
        },
        {
            ID: '11000005-7301-4001-8001-000000000004',
            Name: 'Harborview Holdings (RG Seed)',
            Description: 'Restricted sandbox tenant for RBAC boundary checks.',
            Website: 'https://harborview-holdings.example.com',
        },
    ],
    roles: [
        {
            ID: '22000005-7301-4001-8001-000000000001',
            Name: 'RG_World_Bridge_Admin',
            Description: 'Full management access on MJ: AI Bridge Providers and MJ: AI Agent Session Bridges.',
            ProviderPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            SessionBridgePerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000005-7301-4001-8001-000000000002',
            Name: 'RG_World_Room_Operator',
            Description: 'Read providers, create/update own agent session bridges.',
            ProviderPerms: { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            SessionBridgePerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000005-7301-4001-8001-000000000003',
            Name: 'RG_World_Restricted_Guest',
            Description: 'Denied access on both bridge providers and session bridges.',
            ProviderPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
            SessionBridgePerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        },
    ],
    users: [
        {
            ID: '33000005-7301-4001-8001-000000000001',
            Name: 'Nadia Patel (RG Admin)',
            FirstName: 'Nadia',
            LastName: 'Patel',
            Email: 'rg.nadia.patel@example.com',
            RoleID: '22000005-7301-4001-8001-000000000001',
        },
        {
            ID: '33000005-7301-4001-8001-000000000002',
            Name: 'Owen Mercer (RG Operator)',
            FirstName: 'Owen',
            LastName: 'Mercer',
            Email: 'rg.owen.mercer@example.com',
            RoleID: '22000005-7301-4001-8001-000000000002',
        },
        {
            ID: '33000005-7301-4001-8001-000000000003',
            Name: 'Clara Lin (RG Operator)',
            FirstName: 'Clara',
            LastName: 'Lin',
            Email: 'rg.clara.lin@example.com',
            RoleID: '22000005-7301-4001-8001-000000000002',
        },
        {
            ID: '33000005-7301-4001-8001-000000000004',
            Name: 'Julian Reed (RG Restricted)',
            FirstName: 'Julian',
            LastName: 'Reed',
            Email: 'rg.julian.reed@example.com',
            RoleID: '22000005-7301-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000005-7301-4001-8001-000000000001',
            UserID: '33000005-7301-4001-8001-000000000001',
            Setting: 'mj.realtime.greetingSuppression',
            Value: JSON.stringify({ Mode: 'drop', MaxDurationMs: 5000 }),
        },
        {
            ID: '44000005-7301-4001-8001-000000000002',
            UserID: '33000005-7301-4001-8001-000000000002',
            Setting: 'mj.realtime.greetingSuppression',
            Value: JSON.stringify({ Mode: 'buffer', MaxDurationMs: 4000 }),
        },
        {
            ID: '44000005-7301-4001-8001-000000000003',
            UserID: '33000005-7301-4001-8001-000000000003',
            Setting: 'mj.realtime.greetingSuppression',
            Value: JSON.stringify({ Mode: 'drop', MaxDurationMs: 2500 }),
        },
    ],
    bridgeProviders: [
        {
            ID: '55000005-7301-4001-8001-000000000001',
            Name: 'RG Seed LiveKit Room',
            Description: 'Active LiveKit provider for greeting suppression and room-close checks.',
            BridgeType: 'Meeting',
            DriverClass: 'LiveKitBridge',
            Status: 'Active',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
                SpeakerDiarization: true,
            }),
            Configuration: JSON.stringify({ roomRegion: 'us-west' }),
        },
        {
            ID: '55000005-7301-4001-8001-000000000002',
            Name: 'RG Seed Loopback Bridge',
            Description: 'Active loopback provider for mid-window recovery greeting checks.',
            BridgeType: 'Meeting',
            DriverClass: 'LoopbackBridge',
            Status: 'Active',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
                SpeakerDiarization: true,
            }),
            Configuration: JSON.stringify({ mode: 'loopback' }),
        },
        {
            ID: '55000005-7301-4001-8001-000000000003',
            Name: 'RG Seed LiveKit Disabled',
            Description: 'Disabled provider verifying inactive rows cannot be dispatched.',
            BridgeType: 'Meeting',
            DriverClass: 'LiveKitBridge',
            Status: 'Disabled',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
            }),
            Configuration: JSON.stringify({ roomRegion: 'eu-central' }),
        },
    ],
};

export function countSeededRealtimeGreetingCloseWorldRecords() {
    return (
        REALTIME_GREETING_CLOSE_WORLD.companies.length +
        REALTIME_GREETING_CLOSE_WORLD.roles.length +
        REALTIME_GREETING_CLOSE_WORLD.roles.length * 2 + // EntityPermissions across 2 entities
        REALTIME_GREETING_CLOSE_WORLD.users.length +
        REALTIME_GREETING_CLOSE_WORLD.users.length + // UserRoles
        REALTIME_GREETING_CLOSE_WORLD.userSettings.length +
        REALTIME_GREETING_CLOSE_WORLD.bridgeProviders.length
    );
}
