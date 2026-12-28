// @world-module core-mj/visitors-engagement
/**
 * Deterministic multi-organization, multi-jurisdiction, multi-channel domain seed fixtures
 * for cross-stack Visitor Lifecycle & High-Throughput Engagement Event verification.
 *
 * Spans organizations, users/principals, roles, legal jurisdictions (US, DE, EU, GB),
 * public endpoints (active, paused, bot-blocking), widget applications, anonymous device
 * visitors, and behavioral events across human browsers, search crawlers, and link scanners.
 */

export const VISITORS_ENGAGEMENT_WORLD = {
    seedRunTag: 'visitors-engagement-world-v1',
    entities: {
        Users: 'a1000001-5ca5-4098-8003-000000000001',
        Visitors: 'a1000001-5ca5-4098-8003-000000000002',
        EngagementEvents: 'a1000001-5ca5-4098-8003-000000000003',
        Jurisdictions: 'a1000001-5ca5-4098-8003-000000000004',
        PublicEndpoints: 'a1000001-5ca5-4098-8003-000000000005',
        Conversations: 'a1000001-5ca5-4098-8003-000000000006',
        AgentNotes: 'a1000001-5ca5-4098-8003-000000000007',
        Pages: 'a1000001-5ca5-4098-8003-000000000008',
    },
    organizations: [
        { ID: 'a2000001-5ca5-4098-8003-000000000001', Name: 'Northstar Analytics Corp' },
        { ID: 'a2000001-5ca5-4098-8003-000000000002', Name: 'Rheinland MedTech GmbH' },
    ],
    roles: [
        { ID: 'a3000001-5ca5-4098-8003-000000000001', Name: 'MarketingOps' },
        { ID: 'a3000001-5ca5-4098-8003-000000000002', Name: 'WidgetGuest' },
    ],
    users: [
        {
            ID: 'a4000001-5ca5-4098-8003-000000000001',
            Name: 'System Service',
            Email: 'system.visitors@northstar.example',
            Type: 'Owner',
            IsActive: true,
            Roles: [{ RoleID: 'a3000001-5ca5-4098-8003-000000000001', Role: 'MarketingOps' }],
        },
        {
            ID: 'a4000001-5ca5-4098-8003-000000000002',
            Name: 'Elena Rostova',
            Email: 'elena.rostova@northstar.example',
            Type: 'User',
            IsActive: true,
            Roles: [{ RoleID: 'a3000001-5ca5-4098-8003-000000000001', Role: 'MarketingOps' }],
        },
        {
            ID: 'a4000001-5ca5-4098-8003-000000000003',
            Name: 'Lukas Weber',
            Email: 'lukas.weber@rheinland.example',
            Type: 'User',
            IsActive: true,
            Roles: [{ RoleID: 'a3000001-5ca5-4098-8003-000000000002', Role: 'WidgetGuest' }],
        },
    ],
    jurisdictions: [
        {
            ID: 'a5000001-5ca5-4098-8003-000000000001',
            Code: 'US',
            Name: 'United States',
            Type: 'Country',
            Status: 'Active',
        },
        {
            ID: 'a5000001-5ca5-4098-8003-000000000002',
            Code: 'DE',
            Name: 'Germany',
            Type: 'Country',
            Status: 'Active',
        },
        {
            ID: 'a5000001-5ca5-4098-8003-000000000003',
            Code: 'EU',
            Name: 'European Union',
            Type: 'Group',
            Status: 'Active',
        },
        {
            ID: 'a5000001-5ca5-4098-8003-000000000004',
            Code: 'GB',
            Name: 'United Kingdom',
            Type: 'Country',
            Status: 'Active',
        },
    ],
    publicEndpoints: [
        {
            ID: 'a6000001-5ca5-4098-8003-000000000001',
            PublicKey: 'pk_live_northstar_web_beacon',
            Slug: 'northstar-web-beacon',
            ResourceType: 'Page',
            ResourceEntityID: 'a1000001-5ca5-4098-8003-000000000008',
            ResourceRecordID: 'a8000001-5ca5-4098-8003-000000000001',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://www.northstar.example', 'https://app.northstar.example']),
            AllowedFrameDomains: JSON.stringify(['https://www.northstar.example']),
            RequireTurnstile: false,
            Configuration: JSON.stringify({
                MaxBodyBytes: 32768,
                RateLimit: { WindowMs: 60000, MaxRequests: 50 },
                Honeypot: { Enabled: true, FieldName: '_mj_hp' },
            }),
        },
        {
            ID: 'a6000001-5ca5-4098-8003-000000000002',
            PublicKey: 'pk_live_paused_campaign',
            Slug: 'paused-campaign',
            ResourceType: 'Page',
            ResourceEntityID: 'a1000001-5ca5-4098-8003-000000000008',
            ResourceRecordID: 'a8000001-5ca5-4098-8003-000000000002',
            Status: 'Paused',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://www.northstar.example']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: null,
        },
    ],
    widgetApplicationID: 'a7000001-5ca5-4098-8003-000000000001',
    widgetConversations: [
        {
            ID: 'a7100001-5ca5-4098-8003-000000000001',
            ApplicationID: 'a7000001-5ca5-4098-8003-000000000001',
            VisitorKey: 'mj_vid_elena_desktop_token_v1',
            LinkedEntityID: null,
            LinkedRecordID: null,
        },
    ],
    widgetNotes: [
        {
            ID: 'a7200001-5ca5-4098-8003-000000000001',
            PrimaryScopeEntityID: 'a1000001-5ca5-4098-8003-000000000006',
            PrimaryScopeRecordID: 'a7100001-5ca5-4098-8003-000000000001',
            SourceConversationID: 'a7100001-5ca5-4098-8003-000000000001',
            IsAutoGenerated: true,
            Status: 'Active',
        },
    ],
    cookies: {
        elenaDesktop: 'mj_vid_elena_desktop_token_v1',
        elenaMobile: 'mj_vid_elena_mobile_token_v1',
        lukasEuOptIn: 'mj_vid_lukas_de_optin_token_v1',
    },
    enrichmentProfiles: {
        elenaIntentProfile: {
            Provider: 'NorthstarIntent',
            MatchedAt: '2026-12-10T11:30:00.000Z',
            Confidence: 0.91,
            Email: 'elena.rostova@northstar.example',
            FullName: 'Elena Rostova',
            Title: 'VP of Data Engineering',
            CompanyName: 'Northstar Analytics Corp',
            CompanyDomain: 'northstar.example',
        },
    },
};

export function countSeededVisitorWorldRecords() {
    return (
        VISITORS_ENGAGEMENT_WORLD.organizations.length +
        VISITORS_ENGAGEMENT_WORLD.roles.length +
        VISITORS_ENGAGEMENT_WORLD.users.length +
        VISITORS_ENGAGEMENT_WORLD.jurisdictions.length +
        VISITORS_ENGAGEMENT_WORLD.publicEndpoints.length +
        VISITORS_ENGAGEMENT_WORLD.widgetConversations.length +
        VISITORS_ENGAGEMENT_WORLD.widgetNotes.length
    );
}
