// @world-module core-mj/brand-core
/**
 * Deterministic multi-brand domain seed fixtures for Slice 1 cross-stack verification:
 * BrandKitEngine multi-entity caching + versioning + pin-vs-follow-latest resolution,
 * ThemeEngine BrandKit CSS token synchronization, CommunicationSender BrandKit inheritance,
 * and CanonGraphEngine polymorphic scope filtering.
 */

export const BRAND_CORE_WORLD = {
    seedRunTag: 'brand-core-slice1-world-v1',
    entities: {
        Brands: '10000001-5ca5-4098-8001-000000000001',
        BrandKits: '10000001-5ca5-4098-8001-000000000002',
        BrandKitAssets: '10000001-5ca5-4098-8001-000000000003',
        BrandKitVersions: '10000001-5ca5-4098-8001-000000000004',
        Graphs: '10000001-5ca5-4098-8001-000000000005',
        GraphTypes: '10000001-5ca5-4098-8001-000000000006',
        GraphPermissions: '10000001-5ca5-4098-8001-000000000007',
        CommunicationSenders: '10000001-5ca5-4098-8001-000000000008',
        CommunicationSenderTypes: '10000001-5ca5-4098-8001-000000000009',
        Themes: '10000001-5ca5-4098-8001-00000000000a',
    },
    companies: [
        {
            ID: '20000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Financial Group (BC Seed)',
        },
        {
            ID: '20000001-5ca5-4098-8001-000000000002',
            Name: 'Apex Healthcare Systems (BC Seed)',
        },
    ],
    roles: [
        { ID: '30000001-5ca5-4098-8001-000000000001', Name: 'BrandEditor' },
        { ID: '30000001-5ca5-4098-8001-000000000002', Name: 'RestrictedPartner' },
    ],
    users: [
        {
            ID: '40000001-5ca5-4098-8001-000000000001',
            Name: 'Maya Lin (Brand Editor)',
            Email: 'bc.maya.lin@meridian.example',
            Type: 'User',
            IsActive: true,
            Roles: [{ RoleID: '30000001-5ca5-4098-8001-000000000001', Role: 'BrandEditor' }],
        },
        {
            ID: '40000001-5ca5-4098-8001-000000000002',
            Name: 'Jordan Vance (Restricted Partner)',
            Email: 'bc.jordan.vance@partner.example',
            Type: 'User',
            IsActive: true,
            Roles: [{ RoleID: '30000001-5ca5-4098-8001-000000000002', Role: 'RestrictedPartner' }],
        },
    ],
    brands: [
        {
            ID: '50000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Corp',
            Slug: 'meridian-corp',
            ParentBrandID: null,
            Status: 'Active',
        },
        {
            ID: '50000001-5ca5-4098-8001-000000000002',
            Name: 'Meridian Annual Summit',
            Slug: 'meridian-summit',
            ParentBrandID: '50000001-5ca5-4098-8001-000000000001',
            Status: 'Active',
        },
        {
            ID: '50000001-5ca5-4098-8001-000000000003',
            Name: 'Apex Health',
            Slug: 'apex-health',
            ParentBrandID: null,
            Status: 'Active',
        },
    ],
    brandKits: [
        {
            ID: '60000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Master Brand Kit',
            CompanyID: '20000001-5ca5-4098-8001-000000000001',
            BrandID: '50000001-5ca5-4098-8001-000000000001',
            CurrentPublishedVersionID: '70000001-5ca5-4098-8001-000000000001',
            IsDefault: true,
            Status: 'Active',
            Style: JSON.stringify({
                Palette: [
                    { Name: 'Primary', Value: '#1D4ED8' },
                    { Name: 'Accent', Value: '#06B6D4' },
                ],
                Typography: [
                    { Role: 'Body', FontFamily: 'Inter, sans-serif' },
                    { Role: 'Headline', FontFamily: 'Merriweather, serif' },
                ],
            }),
            Voice: JSON.stringify({
                Provider: 'ElevenLabs',
                VoiceID: 'meridian-tts-v1',
                PronunciationNotes: 'Meridian pronounced meh-RIH-dee-an',
            }),
            Configuration: JSON.stringify({
                EditorialVoice: {
                    ToneTraits: ['Grounded', 'Analytical'],
                    BannedPhrases: ['guaranteed return'],
                },
                WebTokens: {
                    BorderRadiusPx: 8,
                    ButtonStyle: 'rounded',
                    Density: 'comfortable',
                },
            }),
            NeverInvent: JSON.stringify(['Audited AUM figures']),
            GenerationPolicy: JSON.stringify({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: ['stock handshakes'],
            }),
        },
        {
            ID: '60000001-5ca5-4098-8001-000000000002',
            Name: 'Meridian Summit Kit',
            CompanyID: '20000001-5ca5-4098-8001-000000000001',
            BrandID: '50000001-5ca5-4098-8001-000000000002',
            CurrentPublishedVersionID: '70000001-5ca5-4098-8001-000000000002',
            IsDefault: true,
            Status: 'Active',
            Style: JSON.stringify({
                Palette: [
                    { Name: 'Primary', Value: '#7C3AED' },
                    { Name: 'Accent', Value: '#F43F5E' },
                ],
                Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
            }),
            Voice: JSON.stringify({ Provider: 'OpenAI', VoiceID: 'nova' }),
            Configuration: JSON.stringify({
                EditorialVoice: { ToneTraits: ['Energetic', 'Forward-Looking'] },
                WebTokens: { BorderRadiusPx: 14, ButtonStyle: 'pill', Density: 'spacious' },
            }),
            NeverInvent: JSON.stringify(['Unconfirmed keynote speakers']),
        },
    ],
    brandKitAssets: [
        {
            ID: '80000001-5ca5-4098-8001-000000000001',
            BrandKitID: '60000001-5ca5-4098-8001-000000000001',
            FileID: '81000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Mark',
            AssetType: 'LogoMark',
            IsPrimary: true,
            Sequence: 1,
            IsGenerationReference: true,
            Configuration: JSON.stringify({ PublicURL: 'https://cdn.meridian.example/mark-v1.svg', AltText: 'Meridian Mark' }),
        },
        {
            ID: '80000001-5ca5-4098-8001-000000000002',
            BrandKitID: '60000001-5ca5-4098-8001-000000000002',
            FileID: '81000001-5ca5-4098-8001-000000000002',
            Name: 'Summit Mark',
            AssetType: 'LogoMark',
            IsPrimary: true,
            Sequence: 1,
            IsGenerationReference: true,
            Configuration: JSON.stringify({ PublicURL: 'https://cdn.meridian.example/summit-mark.svg', AltText: 'Summit Mark' }),
        },
    ],
    brandKitVersions: [
        {
            ID: '70000001-5ca5-4098-8001-000000000001',
            BrandKitID: '60000001-5ca5-4098-8001-000000000001',
            VersionNumber: 1,
            Status: 'Published',
            ChangeSummary: 'Initial Meridian Master v1',
            PublishedAt: new Date('2026-10-01T00:00:00Z'),
            Configuration: JSON.stringify({
                Style: {
                    Palette: [
                        { Name: 'Primary', Value: '#1D4ED8' },
                        { Name: 'Accent', Value: '#06B6D4' },
                    ],
                    Typography: [{ Role: 'Body', FontFamily: 'Inter, sans-serif' }],
                },
                TTSVoice: { Provider: 'ElevenLabs', VoiceID: 'meridian-tts-v1' },
                EditorialVoice: { ToneTraits: ['Grounded', 'Analytical'], BannedPhrases: ['guaranteed return'] },
                NeverInvent: ['Audited AUM figures'],
                WebTokens: { BorderRadiusPx: 8, ButtonStyle: 'rounded', Density: 'comfortable' },
            }),
            AssetSnapshot: JSON.stringify([
                {
                    AssetID: '80000001-5ca5-4098-8001-000000000001',
                    FileID: '81000001-5ca5-4098-8001-000000000001',
                    Name: 'Meridian Mark',
                    AssetType: 'LogoMark',
                    IsPrimary: true,
                    PublicURL: 'https://cdn.meridian.example/mark-v1.svg',
                    AltText: 'Meridian Mark',
                },
            ]),
        },
        {
            ID: '70000001-5ca5-4098-8001-000000000002',
            BrandKitID: '60000001-5ca5-4098-8001-000000000002',
            VersionNumber: 1,
            Status: 'Published',
            ChangeSummary: 'Initial Summit v1',
            PublishedAt: new Date('2026-10-05T00:00:00Z'),
            Configuration: JSON.stringify({
                Style: {
                    Palette: [
                        { Name: 'Primary', Value: '#7C3AED' },
                        { Name: 'Accent', Value: '#F43F5E' },
                    ],
                    Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
                },
                TTSVoice: { Provider: 'OpenAI', VoiceID: 'nova' },
                EditorialVoice: { ToneTraits: ['Energetic', 'Forward-Looking'] },
                NeverInvent: ['Unconfirmed keynote speakers'],
                WebTokens: { BorderRadiusPx: 14, ButtonStyle: 'pill', Density: 'spacious' },
            }),
            AssetSnapshot: JSON.stringify([
                {
                    AssetID: '80000001-5ca5-4098-8001-000000000002',
                    FileID: '81000001-5ca5-4098-8001-000000000002',
                    Name: 'Summit Mark',
                    AssetType: 'LogoMark',
                    IsPrimary: true,
                    PublicURL: 'https://cdn.meridian.example/summit-mark.svg',
                    AltText: 'Summit Mark',
                },
            ]),
        },
    ],
    themes: [
        {
            ID: '90000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Brand Synced Theme',
            BrandKitID: '60000001-5ca5-4098-8001-000000000001',
            Seeds: JSON.stringify({ primary: '#0076b6' }),
            Overrides: null,
        },
        {
            ID: '90000001-5ca5-4098-8001-000000000002',
            Name: 'Standalone Unlinked Theme',
            BrandKitID: null,
            Seeds: JSON.stringify({ primary: '#0f766e', radius: 6 }),
            Overrides: JSON.stringify({ '--mj-border-focus': '#0f766e' }),
        },
    ],
    senders: [
        {
            ID: 'a0000001-5ca5-4098-8001-000000000001',
            Name: 'Meridian Parent Sender',
            ParentSenderID: null,
            CommunicationSenderTypeID: 'a1000001-5ca5-4098-8001-000000000001',
            BrandKitID: '60000001-5ca5-4098-8001-000000000001',
            TemplateContext: JSON.stringify({ ComplianceEntity: 'Meridian Financial Group LLC' }),
            Status: 'Active',
            IsDefault: true,
        },
        {
            ID: 'a0000001-5ca5-4098-8001-000000000002',
            Name: 'Summit Child Sender',
            ParentSenderID: 'a0000001-5ca5-4098-8001-000000000001',
            CommunicationSenderTypeID: 'a1000001-5ca5-4098-8001-000000000001',
            BrandKitID: '60000001-5ca5-4098-8001-000000000002',
            TemplateContext: JSON.stringify({ EventCode: 'SUMMIT-2026' }),
            Status: 'Active',
            IsDefault: false,
        },
        {
            ID: 'a0000001-5ca5-4098-8001-000000000003',
            Name: 'Meridian Inheriting Child Sender',
            ParentSenderID: 'a0000001-5ca5-4098-8001-000000000001',
            CommunicationSenderTypeID: 'a1000001-5ca5-4098-8001-000000000001',
            BrandKitID: null,
            TemplateContext: JSON.stringify({ CampaignTag: 'quarterly-digest' }),
            Status: 'Active',
            IsDefault: false,
        },
    ],
    graphTypes: [
        { ID: 'b1000001-5ca5-4098-8001-000000000001', Name: 'Canon', IsCanon: true },
    ],
    graphs: [
        {
            ID: 'b0000001-5ca5-4098-8001-000000000001',
            Name: 'Org Global Canon',
            GraphTypeID: 'b1000001-5ca5-4098-8001-000000000001',
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
            ScopeEntityID: null,
            ScopeRecordID: null,
        },
        {
            ID: 'b0000001-5ca5-4098-8001-000000000002',
            Name: 'Meridian Corp Brand Canon',
            GraphTypeID: 'b1000001-5ca5-4098-8001-000000000001',
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
            ScopeEntityID: '10000001-5ca5-4098-8001-000000000001',
            ScopeRecordID: '50000001-5ca5-4098-8001-000000000001',
        },
        {
            ID: 'b0000001-5ca5-4098-8001-000000000003',
            Name: 'Meridian Summit Brand Canon',
            GraphTypeID: 'b1000001-5ca5-4098-8001-000000000001',
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
            ScopeEntityID: '10000001-5ca5-4098-8001-000000000001',
            ScopeRecordID: '50000001-5ca5-4098-8001-000000000002',
        },
        {
            ID: 'b0000001-5ca5-4098-8001-000000000004',
            Name: 'Apex Clinical Brand Canon',
            GraphTypeID: 'b1000001-5ca5-4098-8001-000000000001',
            GraphType: 'Canon',
            LoadMode: 'Preload',
            Status: 'Active',
            ScopeEntityID: '10000001-5ca5-4098-8001-000000000001',
            ScopeRecordID: '50000001-5ca5-4098-8001-000000000003',
        },
    ],
    graphPermissions: [
        {
            ID: 'c0000001-5ca5-4098-8001-000000000001',
            GraphID: 'b0000001-5ca5-4098-8001-000000000001',
            RoleID: '30000001-5ca5-4098-8001-000000000001',
            UserID: null,
            PermissionLevel: 'Read',
        },
        {
            ID: 'c0000001-5ca5-4098-8001-000000000002',
            GraphID: 'b0000001-5ca5-4098-8001-000000000002',
            RoleID: '30000001-5ca5-4098-8001-000000000001',
            UserID: null,
            PermissionLevel: 'Read',
        },
        {
            ID: 'c0000001-5ca5-4098-8001-000000000003',
            GraphID: 'b0000001-5ca5-4098-8001-000000000003',
            RoleID: '30000001-5ca5-4098-8001-000000000001',
            UserID: null,
            PermissionLevel: 'Read',
        },
        {
            ID: 'c0000001-5ca5-4098-8001-000000000004',
            GraphID: 'b0000001-5ca5-4098-8001-000000000003',
            RoleID: '30000001-5ca5-4098-8001-000000000002',
            UserID: null,
            PermissionLevel: 'Read',
        },
        {
            ID: 'c0000001-5ca5-4098-8001-000000000005',
            GraphID: 'b0000001-5ca5-4098-8001-000000000004',
            RoleID: '30000001-5ca5-4098-8001-000000000001',
            UserID: null,
            PermissionLevel: 'Read',
        },
    ],
};

export function countSeededBrandCoreWorldRecords() {
    return (
        BRAND_CORE_WORLD.companies.length +
        BRAND_CORE_WORLD.roles.length +
        BRAND_CORE_WORLD.users.length +
        BRAND_CORE_WORLD.brands.length +
        BRAND_CORE_WORLD.brandKits.length +
        BRAND_CORE_WORLD.brandKitAssets.length +
        BRAND_CORE_WORLD.brandKitVersions.length +
        BRAND_CORE_WORLD.themes.length +
        BRAND_CORE_WORLD.senders.length +
        BRAND_CORE_WORLD.graphTypes.length +
        BRAND_CORE_WORLD.graphs.length +
        BRAND_CORE_WORLD.graphPermissions.length
    );
}
