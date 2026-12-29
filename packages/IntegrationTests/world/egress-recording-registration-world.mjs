// @world-module core-mj/egress-recording-registration
/**
 * Deterministic multi-entity domain seed fixtures for LiveKit Egress Audio/Track
 * Primitives (`LiveKitEgressService`) and Canonical MJStorage Recording Registration
 * (`RegisterEgressRecordingFile`, `RegisterMeetingRecordingFile`, `meetingRecordingStorage`).
 *
 * Covers 26 domain records spanning:
 * - 4 Organizations (Companies)
 * - 3 Roles + 6 EntityPermission grants (`MJ: Files`, `MJ: Conversations`)
 * - 4 Users + 4 UserRole assignments
 * - 3 UserSettings storing per-user recording retention policies (`mj.realtime.recordingPolicy`)
 * - 2 FileStorageProviders (Egress S3 Sink + Canonical Archive Provider)
 * - 3 Interaction records (Inbound Phone SIP, Web Voice, Meeting Room)
 * - 2 Conversation records linked to voice/meeting rooms
 */

export const EGRESS_RECORDING_REGISTRATION_WORLD = {
    seedRunTag: 'egress-recording-registration-world-v1',
    settingKey: 'mj.realtime.recordingPolicy',
    companies: [
        {
            ID: '11000008-7501-4001-8001-000000000001',
            Name: 'Crestline Claims Group (EGR Seed)',
            Description: 'Regulated voice claims intake requiring per-track and audio-only archival.',
            Website: 'https://crestline-claims.example.com',
        },
        {
            ID: '11000008-7501-4001-8001-000000000002',
            Name: 'Bluewater Telehealth Network (EGR Seed)',
            Description: 'Clinical video/audio consultations using canonical storage registration.',
            Website: 'https://bluewater-telehealth.example.com',
        },
        {
            ID: '11000008-7501-4001-8001-000000000003',
            Name: 'Meridian Freight Dispatch (EGR Seed)',
            Description: 'Multi-channel dispatch rooms with automatic recording correlation.',
            Website: 'https://meridian-freight.example.com',
        },
        {
            ID: '11000008-7501-4001-8001-000000000004',
            Name: 'Ironwood Restricted Tenant (EGR Seed)',
            Description: 'Restricted tenant used to verify fail-closed permission boundaries.',
            Website: 'https://ironwood-restricted.example.com',
        },
    ],
    roles: [
        {
            ID: '22000008-7501-4001-8001-000000000001',
            Name: 'EGR_World_Supervisor',
            Description: 'Full read/create/update access on MJ: Files and MJ: Conversations.',
            FilePerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            ConversationPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000008-7501-4001-8001-000000000002',
            Name: 'EGR_World_Agent',
            Description: 'Read/create access on MJ: Files and read/update access on MJ: Conversations.',
            FilePerms: { CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false },
            ConversationPerms: { CanRead: true, CanCreate: false, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000008-7501-4001-8001-000000000003',
            Name: 'EGR_World_Restricted',
            Description: 'Denied read and write access on recording files and conversations.',
            FilePerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
            ConversationPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        },
    ],
    users: [
        {
            ID: '33000008-7501-4001-8001-000000000001',
            Name: 'Hannah Sterling (EGR Supervisor)',
            FirstName: 'Hannah',
            LastName: 'Sterling',
            Email: 'egr.hannah.sterling@example.com',
            RoleID: '22000008-7501-4001-8001-000000000001',
        },
        {
            ID: '33000008-7501-4001-8001-000000000002',
            Name: 'Daniel Park (EGR Agent)',
            FirstName: 'Daniel',
            LastName: 'Park',
            Email: 'egr.daniel.park@example.com',
            RoleID: '22000008-7501-4001-8001-000000000002',
        },
        {
            ID: '33000008-7501-4001-8001-000000000003',
            Name: 'Nadia Alvarez (EGR Agent)',
            FirstName: 'Nadia',
            LastName: 'Alvarez',
            Email: 'egr.nadia.alvarez@example.com',
            RoleID: '22000008-7501-4001-8001-000000000002',
        },
        {
            ID: '33000008-7501-4001-8001-000000000004',
            Name: 'Victor Hale (EGR Restricted)',
            FirstName: 'Victor',
            LastName: 'Hale',
            Email: 'egr.victor.hale@example.com',
            RoleID: '22000008-7501-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000008-7501-4001-8001-000000000001',
            UserID: '33000008-7501-4001-8001-000000000001',
            Setting: 'mj.realtime.recordingPolicy',
            Value: JSON.stringify({ audioOnlyDefault: true, perTrackCapture: true }),
        },
        {
            ID: '44000008-7501-4001-8001-000000000002',
            UserID: '33000008-7501-4001-8001-000000000002',
            Setting: 'mj.realtime.recordingPolicy',
            Value: JSON.stringify({ audioOnlyDefault: true, perTrackCapture: false }),
        },
        {
            ID: '44000008-7501-4001-8001-000000000003',
            UserID: '33000008-7501-4001-8001-000000000003',
            Setting: 'mj.realtime.recordingPolicy',
            Value: JSON.stringify({ audioOnlyDefault: false, perTrackCapture: true }),
        },
    ],
    storageProviders: [
        {
            ID: '99000008-7501-4001-8001-000000000001',
            Name: 'EGR_World_S3_Sink',
            Description: 'Seeded S3 egress sink storage provider for recording registration checks.',
            ServerDriverKey: 'AWS S3 Storage',
            ClientDriverKey: 'AWS S3 Storage',
            Priority: 910,
            IsActive: true,
            SupportsSearch: false,
            RequiresOAuth: false,
        },
        {
            ID: '99000008-7501-4001-8001-000000000002',
            Name: 'EGR_World_Canonical_Archive',
            Description: 'Seeded canonical archive provider for copy-to-canonical recording checks.',
            ServerDriverKey: 'Box.com Storage',
            ClientDriverKey: 'Box.com Storage',
            Priority: 920,
            IsActive: true,
            SupportsSearch: true,
            RequiresOAuth: false,
        },
    ],
    interactions: [
        {
            ID: '55000008-7501-4001-8001-000000000001',
            Channel: 'Phone',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'call-egr-world-sip-1',
            RemoteAddress: '+14155550191',
            ExternalID: 'egr-sip-ext-1',
        },
        {
            ID: '55000008-7501-4001-8001-000000000002',
            Channel: 'Web',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'web-egr-world-voice-2',
            RemoteAddress: 'web://egr-session-2',
            ExternalID: 'egr-web-ext-2',
        },
        {
            ID: '55000008-7501-4001-8001-000000000003',
            Channel: 'Meeting',
            Direction: 'Outbound',
            Status: 'Active',
            RoomName: 'mtg-egr-world-room-3',
            RemoteAddress: 'meeting://egr-room-3',
            ExternalID: 'egr-mtg-ext-3',
        },
    ],
    conversations: [
        {
            ID: '66000008-7501-4001-8001-000000000001',
            Name: 'Voice Claim Conversation (EGR Seed)',
            UserID: '33000008-7501-4001-8001-000000000001',
            ExternalID: 'call-egr-world-sip-1',
        },
        {
            ID: '66000008-7501-4001-8001-000000000002',
            Name: 'Meeting Room — mtg-egr-world-room-3',
            UserID: '33000008-7501-4001-8001-000000000002',
            ExternalID: 'mtg-egr-world-room-3',
        },
    ],
};

export function countSeededEgressRecordingWorldRecords() {
    const w = EGRESS_RECORDING_REGISTRATION_WORLD;
    return (
        w.companies.length +
        w.roles.length +
        w.roles.length * 2 + // EntityPermissions (MJ: Files + MJ: Conversations)
        w.users.length +
        w.users.length + // UserRole
        w.userSettings.length +
        w.storageProviders.length +
        w.interactions.length +
        w.conversations.length
    );
}
