// @world-module core-mj/realtime-wait-for-ready
/**
 * Deterministic multi-entity domain seed fixtures for Realtime WaitForReady cross-stack
 * integration checks (`IRealtimeSession`, `BaseRealtimeBridge`, `BaseTelephonyBridge`, and `LiveKitBridge`).
 *
 * Covers 24 domain records spanning:
 * - 4 Organizations (Companies)
 * - 3 Roles + 3 EntityPermission grants on `MJ: AI Bridge Providers`
 * - 4 Users + 4 UserRole assignments
 * - 3 UserSettings storing per-user readiness timeout preferences (`mj.realtime.readinessTimeoutMs`)
 * - 3 AIBridgeProvider records (Active LiveKit, Active Telephony, Disabled LiveKit)
 */

export const REALTIME_READY_WORLD = {
    seedRunTag: 'realtime-wait-for-ready-world-v1',
    timeoutSettingKey: 'mj.realtime.readinessTimeoutMs',
    companies: [
        {
            ID: '11000004-7301-4001-8001-000000000001',
            Name: 'Northstar Health Systems (RT Seed)',
            Description: 'Clinical triage voice bridge deployment.',
            Website: 'https://northstar-health.example.com',
        },
        {
            ID: '11000004-7301-4001-8001-000000000002',
            Name: 'Meridian Financial Advisory (RT Seed)',
            Description: 'Multi-agent advisory room deployment.',
            Website: 'https://meridian-advisory.example.com',
        },
        {
            ID: '11000004-7301-4001-8001-000000000003',
            Name: 'Cascade Field Operations (RT Seed)',
            Description: 'Dispatch and field telephony voice deployment.',
            Website: 'https://cascade-field.example.com',
        },
        {
            ID: '11000004-7301-4001-8001-000000000004',
            Name: 'Harbor Logistics Group (RT Seed)',
            Description: 'Restricted sandbox tenant for boundary verification.',
            Website: 'https://harbor-logistics.example.com',
        },
    ],
    roles: [
        {
            ID: '22000004-7301-4001-8001-000000000001',
            Name: 'RT_World_Bridge_Admin',
            Description: 'Read + Create + Update access on MJ: AI Bridge Providers.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000004-7301-4001-8001-000000000002',
            Name: 'RT_World_Bridge_Operator',
            Description: 'Read-only access on MJ: AI Bridge Providers for launching sessions.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000004-7301-4001-8001-000000000003',
            Name: 'RT_World_Restricted_Guest',
            Description: 'Denied access on MJ: AI Bridge Providers for fail-closed boundary tests.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000004-7301-4001-8001-000000000001',
            Name: 'Elena Vance (RT Admin)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'rt.elena.vance@example.com',
            RoleID: '22000004-7301-4001-8001-000000000001',
        },
        {
            ID: '33000004-7301-4001-8001-000000000002',
            Name: 'Marcus Chen (RT Operator)',
            FirstName: 'Marcus',
            LastName: 'Chen',
            Email: 'rt.marcus.chen@example.com',
            RoleID: '22000004-7301-4001-8001-000000000002',
        },
        {
            ID: '33000004-7301-4001-8001-000000000003',
            Name: 'Priya Nair (RT Operator)',
            FirstName: 'Priya',
            LastName: 'Nair',
            Email: 'rt.priya.nair@example.com',
            RoleID: '22000004-7301-4001-8001-000000000002',
        },
        {
            ID: '33000004-7301-4001-8001-000000000004',
            Name: 'Devon Brooks (RT Restricted)',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'rt.devon.brooks@example.com',
            RoleID: '22000004-7301-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000004-7301-4001-8001-000000000001',
            UserID: '33000004-7301-4001-8001-000000000001',
            Setting: 'mj.realtime.readinessTimeoutMs',
            Value: JSON.stringify({ timeoutMs: 2500 }),
        },
        {
            ID: '44000004-7301-4001-8001-000000000002',
            UserID: '33000004-7301-4001-8001-000000000002',
            Setting: 'mj.realtime.readinessTimeoutMs',
            Value: JSON.stringify({ timeoutMs: 120 }),
        },
        {
            ID: '44000004-7301-4001-8001-000000000003',
            UserID: '33000004-7301-4001-8001-000000000003',
            Setting: 'mj.realtime.readinessTimeoutMs',
            Value: JSON.stringify({ timeoutMs: 1500 }),
        },
    ],
    bridgeProviders: [
        {
            ID: '55000004-7301-4001-8001-000000000001',
            Name: 'RT Seed LiveKit Primary',
            Description: 'Active LiveKit multi-party bridge provider for readiness integration.',
            BridgeType: 'Meeting',
            DriverClass: 'LiveKitBridge',
            Status: 'Active',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
                SpeakerDiarization: true,
            }),
            Configuration: JSON.stringify({ roomRegion: 'us-central' }),
        },
        {
            ID: '55000004-7301-4001-8001-000000000002',
            Name: 'RT Seed LiveKit Standby',
            Description: 'Secondary LiveKit provider used for timeout and abort boundary checks.',
            BridgeType: 'Meeting',
            DriverClass: 'LiveKitBridge',
            Status: 'Active',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
                SpeakerDiarization: false,
            }),
            Configuration: JSON.stringify({ roomRegion: 'us-east' }),
        },
        {
            ID: '55000004-7301-4001-8001-000000000003',
            Name: 'RT Seed LiveKit Disabled',
            Description: 'Disabled provider verifying inactive providers cannot be dispatched.',
            BridgeType: 'Meeting',
            DriverClass: 'LiveKitBridge',
            Status: 'Disabled',
            SupportedFeatures: JSON.stringify({
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
            }),
            Configuration: JSON.stringify({ roomRegion: 'eu-west' }),
        },
    ],
};

export function countSeededRealtimeReadyWorldRecords() {
    return (
        REALTIME_READY_WORLD.companies.length +
        REALTIME_READY_WORLD.roles.length +
        REALTIME_READY_WORLD.roles.length + // EntityPermissions
        REALTIME_READY_WORLD.users.length +
        REALTIME_READY_WORLD.users.length + // UserRoles
        REALTIME_READY_WORLD.userSettings.length +
        REALTIME_READY_WORLD.bridgeProviders.length
    );
}
