// @world-module core-mj/browser-extension
/**
 * Deterministic real-world multi-entity domain seed fixtures for Browser Extension
 * cross-stack integration checks (multi-app context braiding, channel metadata,
 * enterprise CDP security ceiling, and brand stamping).
 *
 * Spans organizations (`Company`), roles, entity permissions, users, user roles,
 * user domain-policy settings, tasks (`Task`), linked conversations (`Conversation`),
 * artifacts (`Artifact` / `RecordArtifact`), AI agent channels (`LocalBrowser`,
 * `ArtifactWorkspace`, `Cards`), MDM policies, and white-label brand profiles.
 * Every record counted by {@link countSeededBrowserExtensionWorldRecords} is inserted
 * into and cleaned up from the target database.
 */

export const BROWSER_EXTENSION_WORLD = {
    seedRunTag: 'browser-extension-world-v2',
    companies: [
        {
            ID: '11000009-7001-4001-8001-000000000001',
            Name: 'Acme Robotics Corp (BX Seed)',
            Description: 'Industrial robotics and autonomous warehouse automation.',
            Website: 'https://acme-robotics.com',
        },
        {
            ID: '11000009-7001-4001-8001-000000000002',
            Name: 'Vanguard BioSystems (BX Seed)',
            Description: 'Clinical diagnostics and genomics platform.',
            Website: 'https://vanguard-bio.org',
        },
        {
            ID: '11000009-7001-4001-8001-000000000003',
            Name: 'Meridian Financial Partners (BX Seed)',
            Description: 'Institutional advisory and treasury services.',
            Website: 'https://meridian-fin.net',
        },
    ],
    roles: [
        {
            ID: '22000009-7001-4001-8001-000000000001',
            Name: 'BX_Extension_PowerUser',
            Description: 'Read + Update permission on MJ: Companies and cross-app facets for extension context braiding.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
            FacetEntities: [
                'MJ: Users',
                'MJ: User Settings',
                'MJ: User Roles',
                'MJ: Tasks',
                'MJ: Conversations',
                'MJ: Record Artifacts',
            ],
        },
        {
            ID: '22000009-7001-4001-8001-000000000002',
            Name: 'BX_Extension_Reader',
            Description: 'Read-only permission on MJ: Companies and cross-app facets for extension context viewing.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            FacetEntities: [
                'MJ: Users',
                'MJ: User Settings',
                'MJ: User Roles',
                'MJ: Tasks',
                'MJ: Conversations',
                'MJ: Record Artifacts',
            ],
        },
        {
            ID: '22000009-7001-4001-8001-000000000003',
            Name: 'BX_Extension_NoAccess',
            Description: 'Zero read permission on MJ: Companies for fail-closed boundary tests.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            FacetEntities: [],
        },
    ],
    users: [
        {
            ID: '33000009-7001-4001-8001-000000000001',
            Name: 'Jane Doe (BX PowerUser)',
            FirstName: 'Jane',
            LastName: 'Doe',
            Email: 'bx.jane.doe@example.com',
            RoleID: '22000009-7001-4001-8001-000000000001',
        },
        {
            ID: '33000009-7001-4001-8001-000000000002',
            Name: 'Marcus Vance (BX Reader)',
            FirstName: 'Marcus',
            LastName: 'Vance',
            Email: 'bx.marcus.vance@example.com',
            RoleID: '22000009-7001-4001-8001-000000000002',
        },
        {
            ID: '33000009-7001-4001-8001-000000000003',
            Name: 'Noah Patel (BX NoAccess)',
            FirstName: 'Noah',
            LastName: 'Patel',
            Email: 'bx.noah.patel@example.com',
            RoleID: '22000009-7001-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '88000009-7001-4001-8001-000000000001',
            UserID: '33000009-7001-4001-8001-000000000001',
            Setting: 'mj.browserExtension.domainPolicy.v1',
            Value: JSON.stringify({
                'acme-robotics.com': { ControlBackend: 'auto', Exposure: 'pixels', SupportPermissionLevel: 'ActSupervised' },
            }),
        },
        {
            ID: '88000009-7001-4001-8001-000000000002',
            UserID: '33000009-7001-4001-8001-000000000002',
            Setting: 'mj.browserExtension.domainPolicy.v1',
            Value: JSON.stringify({
                'acme-robotics.com': { ControlBackend: 'content-script', Exposure: 'state', SupportPermissionLevel: 'SeeOnly' },
            }),
        },
    ],
    tasks: [
        {
            ID: '99000009-7001-4001-8001-000000000001',
            UserID: '33000009-7001-4001-8001-000000000001',
            Name: 'Review Acme Robotics Fleet SLA (BX Seed)',
            Description: 'Verify quarterly telemetry SLA terms with Acme Robotics.',
            Status: 'In Progress',
            PercentComplete: 50,
        },
        {
            ID: '99000009-7001-4001-8001-000000000002',
            UserID: '33000009-7001-4001-8001-000000000001',
            Name: 'Approve Acme Security Questionnaire (BX Seed)',
            Description: 'Complete SOC2 vendor review checklist.',
            Status: 'Pending',
            PercentComplete: 0,
        },
    ],
    conversations: [
        {
            ID: 'aa000009-7001-4001-8001-000000000001',
            UserID: '33000009-7001-4001-8001-000000000001',
            Name: 'Acme Robotics Account Briefing (BX Seed)',
            Description: 'Executive context summary linked to Acme Robotics Corp.',
            CompanyID: '11000009-7001-4001-8001-000000000001',
        },
        {
            ID: 'aa000009-7001-4001-8001-000000000002',
            UserID: '33000009-7001-4001-8001-000000000001',
            Name: 'Acme Integration Rollout Plan (BX Seed)',
            Description: 'Technical rollout checklist for Acme Robotics Corp.',
            CompanyID: '11000009-7001-4001-8001-000000000001',
        },
    ],
    artifacts: [
        {
            ID: 'bb000009-7001-4001-8001-000000000001',
            UserID: '33000009-7001-4001-8001-000000000001',
            Name: 'Acme Robotics Platform Brief (BX Seed)',
            Description: 'Linked document artifact for Acme Robotics Corp.',
        },
    ],
    recordArtifacts: [
        {
            ID: 'cc000009-7001-4001-8001-000000000001',
            RecordID: '11000009-7001-4001-8001-000000000001',
            ArtifactID: 'bb000009-7001-4001-8001-000000000001',
            Sequence: 1,
            ContextDescription: 'Primary technical dossier for Acme Robotics Corp.',
            LinkedByUserID: '33000009-7001-4001-8001-000000000001',
        },
    ],
    expectedChannels: [
        { Name: 'LocalBrowser', ClientPluginClass: 'LocalBrowserChannel' },
        { Name: 'ArtifactWorkspace', ClientPluginClass: 'RealtimeArtifactWorkspaceChannel' },
        { Name: 'Cards', ClientPluginClass: 'CardsChannel' },
    ],
    enterpriseManagedPolicies: [
        {
            TenantOrganizationID: 'org-acme-001',
            LockedServerUrl: 'https://api.acme-robotics.com/graphql',
            AllowedServerUrls: ['https://api.acme-robotics.com/graphql'],
            LockedSupportPermissionCeiling: 'CoBrowseHighlight',
            LockedExposureCeiling: 'state',
        },
        {
            TenantOrganizationID: 'org-vanguard-002',
            AllowedServerUrls: [
                'https://api.vanguard-bio.org/graphql',
                'https://staging-api.vanguard-bio.org/graphql',
            ],
            LockedSupportPermissionCeiling: 'SeeOnly',
            LockedExposureCeiling: 'none',
        },
    ],
    whiteLabelBrandProfiles: [
        {
            BrandSlug: 'acme-robotics-assist',
            BrandName: 'Acme Robotics Companion',
            ShortName: 'Acme',
            Version: '2.4.0',
            Description: 'Enterprise robotics operations assistant',
            AssistantDisplayName: 'Acme Assist',
            Tagline: 'Enterprise Robotics Operations',
            PortalDisplayName: 'Acme Operations Portal',
            PlatformDisplayName: 'Acme Cloud',
            HeaderLogoUrl: 'https://acme-robotics.com/assets/mark.svg',
            DefaultServerUrl: 'https://api.acme-robotics.com/graphql',
            DefaultAuthProvider: 'msal',
            UseChromeIdentityRedirect: true,
            OAuthProviders: [
                {
                    Type: 'msal',
                    DisplayName: 'Acme Microsoft Entra ID',
                    ClientId: '11111111-2222-4333-8444-555555555551',
                    Authority: 'https://login.microsoftonline.com/common',
                    Scopes: ['openid', 'profile', 'email'],
                },
            ],
            PrivacyPolicyURL: 'https://acme-robotics.com/privacy',
            SupportURL: 'https://acme-robotics.com/support',
            HomepageURL: 'https://acme-robotics.com',
            MinimumChromeVersion: '122',
            RunPrivacyMode: 'EphemeralPayload',
            DefaultControlBackend: 'content-script',
            IncludeDebuggerPermission: false,
            HostPermissions: ['<all_urls>'],
            ExternallyConnectableMatches: ['https://acme-robotics.com/*'],
            BlockedDomains: ['*.1password.com'],
            ThemeSeeds: { primary: '#0f766e', accent: '#14b8a6', tertiary: '#134e4a', radius: 8 },
            Icons: {
                Icon16: 'icons/icon-16.png',
                Icon32: 'icons/icon-32.png',
                Icon48: 'icons/icon-48.png',
                Icon128: 'icons/icon-128.png',
            },
        },
    ],
};

export function countSeededBrowserExtensionWorldRecords() {
    const entityPermissionCount = BROWSER_EXTENSION_WORLD.roles.reduce(
        (sum, role) => sum + 1 + role.FacetEntities.length,
        0
    );
    return (
        BROWSER_EXTENSION_WORLD.companies.length +
        BROWSER_EXTENSION_WORLD.roles.length +
        entityPermissionCount +
        BROWSER_EXTENSION_WORLD.users.length +
        BROWSER_EXTENSION_WORLD.users.length + // UserRoles
        BROWSER_EXTENSION_WORLD.userSettings.length +
        BROWSER_EXTENSION_WORLD.tasks.length +
        BROWSER_EXTENSION_WORLD.conversations.length +
        BROWSER_EXTENSION_WORLD.artifacts.length +
        BROWSER_EXTENSION_WORLD.recordArtifacts.length
    );
}
