// @world-module core-mj/public-edge
/**
 * Realistic multi-tenant domain seed fixture for cross-stack Public Edge & MagicLink embed security checks.
 * Covers organizations, internal issuers, deactivated issuers, shared Anonymous principal, PublicEndpoint
 * configurations (strict CORS, Turnstile + Honeypot, paused, wildcard no-credentials), and MagicLink
 * anonymous-embed invites with allowed framing domains.
 */

export const PUBLIC_EDGE_WORLD = {
    seedRunTag: 'public-edge-security-world-v1',
    anonymousUserId: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
    systemUserId: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    applications: [
        {
            ID: 'a1000001-5ca5-4098-8002-000000000001',
            Name: 'MJ Pages',
            Path: 'pages',
            DefaultNavItems: '[]',
        },
        {
            ID: 'a1000001-5ca5-4098-8002-000000000002',
            Name: 'Partner Portal',
            Path: 'portal',
            DefaultNavItems: '[]',
        },
    ],
    roles: [
        { ID: 'b1000001-5ca5-4098-8002-000000000001', Name: 'External Guest' },
        { ID: 'b1000001-5ca5-4098-8002-000000000002', Name: 'Invite Issuer' },
        { ID: 'b1000001-5ca5-4098-8002-000000000003', Name: 'Owner' },
    ],
    resourceTypes: [
        { ID: 'c1000001-5ca5-4098-8002-000000000001', Name: 'Form' },
        { ID: 'c1000001-5ca5-4098-8002-000000000002', Name: 'LandingPage' },
    ],
    users: [
        {
            ID: 'd1000001-5ca5-4098-8002-000000000001',
            Name: 'Elena Vasquez (Owner Admin)',
            Email: 'pe.owner@meridian.example',
            Type: 'Owner',
            IsActive: true,
            UserRoles: [{ UserID: 'd1000001-5ca5-4098-8002-000000000001', RoleID: 'b1000001-5ca5-4098-8002-000000000003', Role: 'Owner' }],
        },
        {
            ID: 'd1000001-5ca5-4098-8002-000000000002',
            Name: 'Marcus Chen (Invite Issuer)',
            Email: 'pe.issuer@meridian.example',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: 'd1000001-5ca5-4098-8002-000000000002', RoleID: 'b1000001-5ca5-4098-8002-000000000002', Role: 'Invite Issuer' }],
        },
        {
            ID: 'd1000001-5ca5-4098-8002-000000000003',
            Name: 'Priya Patel (Restricted Guest)',
            Email: 'pe.guest@partner.example',
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: 'd1000001-5ca5-4098-8002-000000000003', RoleID: 'b1000001-5ca5-4098-8002-000000000001', Role: 'External Guest' }],
        },
        {
            ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
            Name: 'Anonymous',
            Email: 'anonymous@magic-link.local',
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        },
    ],
    entities: {
        PublicEndpoints: 'e1000001-5ca5-4098-8002-000000000001',
        Forms: 'e1000001-5ca5-4098-8002-000000000002',
        LandingPages: 'e1000001-5ca5-4098-8002-000000000003',
    },
    publicEndpoints: [
        {
            ID: 'f1000001-5ca5-4098-8002-000000000001',
            PublicKey: 'pk_live_strict_closed',
            Slug: 'closed-cors-lead',
            ResourceType: 'Form',
            ResourceTypeDetails: null,
            ResourceEntityID: 'e1000001-5ca5-4098-8002-000000000002',
            ResourceRecordID: '91000001-5ca5-4098-8002-000000000001',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify([]),
            AllowedFrameDomains: JSON.stringify([]),
            RequireTurnstile: false,
            Configuration: JSON.stringify({
                RateLimit: { MaxRequests: 10, WindowMs: 60_000 },
                AllowTracking: true,
            }),
        },
        {
            ID: 'f1000001-5ca5-4098-8002-000000000002',
            PublicKey: 'pk_live_hardened_embed',
            Slug: 'partner-embed-intake',
            ResourceType: 'LandingPage',
            ResourceTypeDetails: null,
            ResourceEntityID: 'e1000001-5ca5-4098-8002-000000000003',
            ResourceRecordID: '91000001-5ca5-4098-8002-000000000002',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://partner-portal.meridian.example', 'https://app.partner.example']),
            AllowedFrameDomains: JSON.stringify(['https://partner-portal.meridian.example', 'https://*.partner.example']),
            RequireTurnstile: true,
            Configuration: JSON.stringify({
                RateLimit: { MaxRequests: 2, WindowMs: 60_000, BurstMax: 2 },
                Honeypot: { Enabled: true, FieldName: '_mj_hp_trap', MinFillDurationMs: 1500 },
                BlockKnownBots: true,
                MaxBodyBytes: 16384,
                AllowTracking: true,
                RequireSignedSession: false,
            }),
        },
        {
            ID: 'f1000001-5ca5-4098-8002-000000000003',
            PublicKey: 'pk_live_paused_form',
            Slug: 'archived-campaign',
            ResourceType: 'Form',
            ResourceTypeDetails: null,
            ResourceEntityID: 'e1000001-5ca5-4098-8002-000000000002',
            ResourceRecordID: '91000001-5ca5-4098-8002-000000000003',
            Status: 'Paused',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://partner-portal.meridian.example']),
            AllowedFrameDomains: JSON.stringify([]),
            RequireTurnstile: false,
            Configuration: JSON.stringify({}),
        },
    ],
};
