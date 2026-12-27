// @world-module core-mj/room-observation-intervention
/**
 * Deterministic multi-entity domain seed fixtures for Room Observation, Intervention,
 * Fail-Closed Observer Authorization, and Interaction Lifecycle Auditing cross-stack checks.
 *
 * Covers 27 domain records spanning:
 * - 4 Organizations (Companies)
 * - 3 Roles + 6 EntityPermission grants (`MJ: Interactions`, `MJ: Interaction Events`)
 * - 4 Users + 4 UserRole assignments
 * - 3 UserSettings storing per-user room observation preferences (`mj.realtime.observationPolicy`)
 * - 3 Interaction records across Phone (SIP), Web, and Meeting rooms
 */

export const ROOM_OBSERVATION_INTERVENTION_WORLD = {
    seedRunTag: 'room-observation-intervention-world-v1',
    observationSettingKey: 'mj.realtime.observationPolicy',
    companies: [
        {
            ID: '11000006-7301-4001-8001-000000000001',
            Name: 'Northwind Clinical Intake (OBS Seed)',
            Description: 'Inbound SIP voice triage rooms with quality observation policies.',
            Website: 'https://northwind-intake.example.com',
        },
        {
            ID: '11000006-7301-4001-8001-000000000002',
            Name: 'Oakridge Advisory Partners (OBS Seed)',
            Description: 'Web realtime consultation rooms with controlled intervention transitions.',
            Website: 'https://oakridge-advisory.example.com',
        },
        {
            ID: '11000006-7301-4001-8001-000000000003',
            Name: 'Redwood Field Logistics (OBS Seed)',
            Description: 'Multi-party dispatch meeting rooms with audit trail tracking.',
            Website: 'https://redwood-logistics.example.com',
        },
        {
            ID: '11000006-7301-4001-8001-000000000004',
            Name: 'Cedarview Compliance Sandbox (OBS Seed)',
            Description: 'Restricted tenant used for fail-closed boundary checks.',
            Website: 'https://cedarview-sandbox.example.com',
        },
    ],
    roles: [
        {
            ID: '22000006-7301-4001-8001-000000000001',
            Name: 'OBS_World_Interaction_Admin',
            Description: 'Full read/create/update access on MJ: Interactions and MJ: Interaction Events.',
            InteractionPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            EventPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000006-7301-4001-8001-000000000002',
            Name: 'OBS_World_Authorized_Observer',
            Description: 'Read access on MJ: Interactions and append access on MJ: Interaction Events.',
            InteractionPerms: { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            EventPerms: { CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false },
        },
        {
            ID: '22000006-7301-4001-8001-000000000003',
            Name: 'OBS_World_Restricted_Visitor',
            Description: 'Denied read and write access on interactions and audit events.',
            InteractionPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
            EventPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        },
    ],
    users: [
        {
            ID: '33000006-7301-4001-8001-000000000001',
            Name: 'Avery Brooks (OBS Admin)',
            FirstName: 'Avery',
            LastName: 'Brooks',
            Email: 'obs.avery.brooks@example.com',
            RoleID: '22000006-7301-4001-8001-000000000001',
        },
        {
            ID: '33000006-7301-4001-8001-000000000002',
            Name: 'Jordan Reyes (OBS Observer)',
            FirstName: 'Jordan',
            LastName: 'Reyes',
            Email: 'obs.jordan.reyes@example.com',
            RoleID: '22000006-7301-4001-8001-000000000002',
        },
        {
            ID: '33000006-7301-4001-8001-000000000003',
            Name: 'Samira Patel (OBS Observer)',
            FirstName: 'Samira',
            LastName: 'Patel',
            Email: 'obs.samira.patel@example.com',
            RoleID: '22000006-7301-4001-8001-000000000002',
        },
        {
            ID: '33000006-7301-4001-8001-000000000004',
            Name: 'Taylor Quinn (OBS Restricted)',
            FirstName: 'Taylor',
            LastName: 'Quinn',
            Email: 'obs.taylor.quinn@example.com',
            RoleID: '22000006-7301-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000006-7301-4001-8001-000000000001',
            UserID: '33000006-7301-4001-8001-000000000001',
            Setting: 'mj.realtime.observationPolicy',
            Value: JSON.stringify({ allowObserve: true, allowBarge: true, allowWhisper: false }),
        },
        {
            ID: '44000006-7301-4001-8001-000000000002',
            UserID: '33000006-7301-4001-8001-000000000002',
            Setting: 'mj.realtime.observationPolicy',
            Value: JSON.stringify({ allowObserve: true, allowBarge: true, allowWhisper: false }),
        },
        {
            ID: '44000006-7301-4001-8001-000000000003',
            UserID: '33000006-7301-4001-8001-000000000003',
            Setting: 'mj.realtime.observationPolicy',
            Value: JSON.stringify({ allowObserve: true, allowBarge: false, allowWhisper: false }),
        },
    ],
    interactions: [
        {
            ID: '55000006-7301-4001-8001-000000000001',
            Channel: 'Phone',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'call-obs-world-sip-1',
            RemoteAddress: '+14155550101',
            ExternalID: 'obs-sip-ext-1',
        },
        {
            ID: '55000006-7301-4001-8001-000000000002',
            Channel: 'Web',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'web-obs-world-2',
            RemoteAddress: 'web://session-2',
            ExternalID: 'obs-web-ext-2',
        },
        {
            ID: '55000006-7301-4001-8001-000000000003',
            Channel: 'Meeting',
            Direction: 'Outbound',
            Status: 'Ended',
            RoomName: 'mtg-obs-world-ended-3',
            RemoteAddress: 'meeting://room-3',
            ExternalID: 'obs-mtg-ext-3',
        },
    ],
};

export function countSeededRoomObservationWorldRecords() {
    const w = ROOM_OBSERVATION_INTERVENTION_WORLD;
    return (
        w.companies.length +
        w.roles.length +
        w.roles.length * 2 + // EntityPermissions (Interactions + Interaction Events)
        w.users.length +
        w.users.length + // UserRole
        w.userSettings.length +
        w.interactions.length
    );
}
