// @world-module core-mj/room-handoff-context
/**
 * Deterministic multi-entity domain seed fixtures for Room HandoffContext propagation,
 * Raw Transcript Array Runtime Guard, HumanHandoffResolver, and GraphQLHandoffClient
 * cross-stack checks.
 *
 * Covers 29 domain records spanning:
 * - 4 Organizations (Companies)
 * - 3 Roles + 6 EntityPermission grants (`MJ: Interactions`, `MJ: Interaction Offers`)
 * - 4 Users + 4 UserRole assignments
 * - 3 UserSettings storing per-user handoff context preferences (`mj.realtime.handoffContextPolicy`)
 * - 3 Interaction records across Phone (SIP), Web, and Meeting rooms
 * - 2 Conversation records linked to active caller/agent sessions
 */

export const ROOM_HANDOFF_CONTEXT_WORLD = {
    seedRunTag: 'room-handoff-context-world-v1',
    settingKey: 'mj.realtime.handoffContextPolicy',
    companies: [
        {
            ID: '11000007-7401-4001-8001-000000000001',
            Name: 'Northstar Financial Services (HCTX Seed)',
            Description: 'Primary contact center organization for verified caller escalations.',
            Website: 'https://northstar-financial.example.com',
        },
        {
            ID: '11000007-7401-4001-8001-000000000002',
            Name: 'Harborview Health Systems (HCTX Seed)',
            Description: 'Patient intake organization requiring identity verification flags.',
            Website: 'https://harborview-health.example.com',
        },
        {
            ID: '11000007-7401-4001-8001-000000000003',
            Name: 'Summit Industrial Supply (HCTX Seed)',
            Description: 'B2B order support rooms with conversation-linked handoffs.',
            Website: 'https://summit-industrial.example.com',
        },
        {
            ID: '11000007-7401-4001-8001-000000000004',
            Name: 'Vanguard Sandbox Tenant (HCTX Seed)',
            Description: 'Restricted tenant used to verify cross-user offer isolation.',
            Website: 'https://vanguard-sandbox.example.com',
        },
    ],
    roles: [
        {
            ID: '22000007-7401-4001-8001-000000000001',
            Name: 'HCTX_World_Supervisor',
            Description: 'Full read/create/update access on MJ: Interactions and MJ: Interaction Offers.',
            InteractionPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            OfferPerms: { CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000007-7401-4001-8001-000000000002',
            Name: 'HCTX_World_Agent',
            Description: 'Read access on MJ: Interactions and read/update access on MJ: Interaction Offers.',
            InteractionPerms: { CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
            OfferPerms: { CanRead: true, CanCreate: false, CanUpdate: true, CanDelete: false },
        },
        {
            ID: '22000007-7401-4001-8001-000000000003',
            Name: 'HCTX_World_Restricted',
            Description: 'Denied read and write access on interactions and handoff offers.',
            InteractionPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
            OfferPerms: { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
        },
    ],
    users: [
        {
            ID: '33000007-7401-4001-8001-000000000001',
            Name: 'Elena Vance (HCTX Supervisor)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'hctx.elena.vance@example.com',
            RoleID: '22000007-7401-4001-8001-000000000001',
        },
        {
            ID: '33000007-7401-4001-8001-000000000002',
            Name: 'Marcus Chen (HCTX Agent)',
            FirstName: 'Marcus',
            LastName: 'Chen',
            Email: 'hctx.marcus.chen@example.com',
            RoleID: '22000007-7401-4001-8001-000000000002',
        },
        {
            ID: '33000007-7401-4001-8001-000000000003',
            Name: 'Priya Nair (HCTX Agent)',
            FirstName: 'Priya',
            LastName: 'Nair',
            Email: 'hctx.priya.nair@example.com',
            RoleID: '22000007-7401-4001-8001-000000000002',
        },
        {
            ID: '33000007-7401-4001-8001-000000000004',
            Name: 'Devon Ortiz (HCTX Restricted)',
            FirstName: 'Devon',
            LastName: 'Ortiz',
            Email: 'hctx.devon.ortiz@example.com',
            RoleID: '22000007-7401-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000007-7401-4001-8001-000000000001',
            UserID: '33000007-7401-4001-8001-000000000001',
            Setting: 'mj.realtime.handoffContextPolicy',
            Value: JSON.stringify({ showPersonLink: true, requireVerificationBadge: true }),
        },
        {
            ID: '44000007-7401-4001-8001-000000000002',
            UserID: '33000007-7401-4001-8001-000000000002',
            Setting: 'mj.realtime.handoffContextPolicy',
            Value: JSON.stringify({ showPersonLink: true, requireVerificationBadge: true }),
        },
        {
            ID: '44000007-7401-4001-8001-000000000003',
            UserID: '33000007-7401-4001-8001-000000000003',
            Setting: 'mj.realtime.handoffContextPolicy',
            Value: JSON.stringify({ showPersonLink: true, requireVerificationBadge: false }),
        },
    ],
    interactions: [
        {
            ID: '55000007-7401-4001-8001-000000000001',
            Channel: 'Phone',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'call-hctx-world-sip-1',
            RemoteAddress: '+14155550171',
            ExternalID: 'hctx-sip-ext-1',
        },
        {
            ID: '55000007-7401-4001-8001-000000000002',
            Channel: 'Web',
            Direction: 'Inbound',
            Status: 'Active',
            RoomName: 'web-hctx-world-2',
            RemoteAddress: 'web://hctx-session-2',
            ExternalID: 'hctx-web-ext-2',
        },
        {
            ID: '55000007-7401-4001-8001-000000000003',
            Channel: 'Meeting',
            Direction: 'Outbound',
            Status: 'Ended',
            RoomName: 'mtg-hctx-world-ended-3',
            RemoteAddress: 'meeting://hctx-room-3',
            ExternalID: 'hctx-mtg-ext-3',
        },
    ],
    conversations: [
        {
            ID: '66000007-7401-4001-8001-000000000001',
            Name: 'SIP Escalation Conversation (HCTX Seed)',
            UserID: '33000007-7401-4001-8001-000000000001',
        },
        {
            ID: '66000007-7401-4001-8001-000000000002',
            Name: 'Web Support Conversation (HCTX Seed)',
            UserID: '33000007-7401-4001-8001-000000000002',
        },
    ],
    persons: [
        {
            ID: '77000007-7401-4001-8001-000000000001',
            OrganizationID: '11000007-7401-4001-8001-000000000001',
            DisplayName: 'Alex Mercer',
        },
        {
            ID: '77000007-7401-4001-8001-000000000002',
            OrganizationID: '11000007-7401-4001-8001-000000000002',
            DisplayName: 'Morgan Taylor',
        },
    ],
};

export function countSeededRoomHandoffContextWorldRecords() {
    const w = ROOM_HANDOFF_CONTEXT_WORLD;
    return (
        w.companies.length +
        w.roles.length +
        w.roles.length * 2 + // EntityPermissions (Interactions + Interaction Offers)
        w.users.length +
        w.users.length + // UserRole
        w.userSettings.length +
        w.interactions.length +
        w.conversations.length
    );
}
