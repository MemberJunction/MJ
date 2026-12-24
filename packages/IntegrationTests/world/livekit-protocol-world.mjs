// @world-module core-mj/livekit-protocol
/**
 * Deterministic multi-entity meeting world fixtures for cross-stack LiveKit protocol,
 * token security, meeting controls, and transcript sink integration verification.
 */

export const LIVEKIT_PROTOCOL_WORLD = {
    Companies: [
        { ID: '11111111-1111-4111-8111-111111110001', Name: 'Northwind Advisory Group' },
        { ID: '11111111-1111-4111-8111-111111110002', Name: 'Contoso Clinical Ops' },
    ],
    Roles: [
        { ID: '22222222-2222-4222-8222-222222220001', Name: 'Meeting Host' },
        { ID: '22222222-2222-4222-8222-222222220002', Name: 'Participant' },
        { ID: '22222222-2222-4222-8222-222222220003', Name: 'Agent Facilitator' },
    ],
    Users: [
        {
            ID: '33333333-3333-4333-8333-333333330001',
            CompanyID: '11111111-1111-4111-8111-111111110001',
            Name: 'Elena Vance',
            Email: 'elena.vance@northwind.example.com',
            Role: 'host',
        },
        {
            ID: '33333333-3333-4333-8333-333333330002',
            CompanyID: '11111111-1111-4111-8111-111111110001',
            Name: 'Marcus Chen',
            Email: 'marcus.chen@northwind.example.com',
            Role: 'participant',
        },
        {
            ID: '33333333-3333-4333-8333-333333330003',
            CompanyID: '11111111-1111-4111-8111-111111110002',
            Name: 'Priya Nair',
            Email: 'priya.nair@contoso.example.com',
            Role: 'participant',
        },
        {
            ID: '33333333-3333-4333-8333-333333330004',
            CompanyID: '11111111-1111-4111-8111-111111110002',
            Name: 'Devon Brooks',
            Email: 'devon.brooks@contoso.example.com',
            Role: 'participant',
        },
        {
            ID: '33333333-3333-4333-8333-333333330005',
            CompanyID: '11111111-1111-4111-8111-111111110001',
            Name: 'Clara Park',
            Email: 'clara.park@northwind.example.com',
            Role: 'participant',
        },
        {
            ID: '33333333-3333-4333-8333-333333330006',
            CompanyID: '11111111-1111-4111-8111-111111110002',
            Name: 'Samir Patel',
            Email: 'samir.patel@contoso.example.com',
            Role: 'host',
        },
    ],
    Agents: [
        {
            ID: '44444444-4444-4444-8444-444444440001',
            Name: 'Sage Executive Facilitator',
            SessionID: '55555555-5555-4555-8555-555555550001',
        },
        {
            ID: '44444444-4444-4444-8444-444444440002',
            Name: 'Atlas Financial Analyst',
            SessionID: '55555555-5555-4555-8555-555555550002',
        },
    ],
    Providers: [
        {
            ID: '66666666-6666-4666-8666-666666660001',
            Name: 'LiveKit',
            DriverClass: 'LiveKitBridge',
            SupportedFeatures: {
                OnDemandJoin: true,
                AudioIn: true,
                AudioOut: true,
                VideoIn: true,
                VideoOut: true,
                ScreenIn: true,
                SpeakerDiarization: true,
            },
        },
    ],
    Rooms: [
        {
            ID: '77777777-7777-4777-8777-777777770001',
            RoomName: 'northwind-q3-planning',
            CompanyID: '11111111-1111-4111-8111-111111110001',
            E2EEEnabled: false,
            ApplicationName: 'Meet',
        },
        {
            ID: '77777777-7777-4777-8777-777777770002',
            RoomName: 'contoso-hipaa-e2ee-consult',
            CompanyID: '11111111-1111-4111-8111-111111110002',
            E2EEEnabled: true,
            ApplicationName: 'Meet',
        },
    ],
    TranscriptSequence: [
        {
            Kind: 'normal',
            IsAgentSpeech: false,
            UserIndex: 0,
            Text: 'Let us review the Q3',
            ReplacesPrevious: false,
            IsThought: false,
            UtteranceStartMs: 1000,
            UtteranceEndMs: 1400,
        },
        {
            Kind: 'normal',
            IsAgentSpeech: false,
            UserIndex: 0,
            Text: 'Let us review the Q3 pipeline targets together.',
            ReplacesPrevious: true,
            IsThought: false,
            UtteranceStartMs: 1000,
            UtteranceEndMs: 2100,
        },
        {
            Kind: 'narration',
            IsAgentSpeech: true,
            UserIndex: null,
            Text: 'Pulling Q3 pipeline metrics now.',
            ReplacesPrevious: false,
            IsThought: false,
            UtteranceStartMs: 2200,
            UtteranceEndMs: 2800,
        },
        {
            Kind: 'normal',
            IsAgentSpeech: true,
            UserIndex: null,
            Text: 'Private model chain-of-thought that must stay unpersisted.',
            ReplacesPrevious: false,
            IsThought: true,
            UtteranceStartMs: 2850,
            UtteranceEndMs: 2900,
        },
        {
            Kind: 'normal',
            IsAgentSpeech: false,
            UserIndex: 1,
            Text: 'Looks aligned with our hiring plan.',
            ReplacesPrevious: false,
            IsThought: false,
            UtteranceStartMs: 3000,
            UtteranceEndMs: 3600,
        },
    ],
};

export function countLiveKitProtocolWorldRecords() {
    return (
        LIVEKIT_PROTOCOL_WORLD.Companies.length +
        LIVEKIT_PROTOCOL_WORLD.Roles.length +
        LIVEKIT_PROTOCOL_WORLD.Users.length +
        LIVEKIT_PROTOCOL_WORLD.Agents.length +
        LIVEKIT_PROTOCOL_WORLD.Providers.length +
        LIVEKIT_PROTOCOL_WORLD.Rooms.length +
        LIVEKIT_PROTOCOL_WORLD.TranscriptSequence.length
    );
}
