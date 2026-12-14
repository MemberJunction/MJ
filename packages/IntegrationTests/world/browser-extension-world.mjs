/**
 * Deterministic real-world multi-entity domain seed fixtures for Browser Extension
 * cross-stack integration checks (multi-app context braiding, channel metadata,
 * enterprise CDP security ceiling, and brand stamping).
 *
 * Spans organizations (`Company`), roles, entity permissions, users, user roles,
 * AI agent channels (`LocalBrowser`, `ArtifactWorkspace`, `Cards`), applications
 * (`AgentSettings.BrowserExtension`), and user domain-policy settings.
 */

export const BROWSER_EXTENSION_WORLD = {
    seedRunTag: 'browser-extension-world-v1',
    companies: [
        {
            ID: '11000009-7001-4001-8001-000000000001',
            Name: 'Acme Robotics Corp (BX Seed)',
            Description: 'Industrial robotics and autonomous warehouse automation.',
            Website: 'https://acme-robotics.example.com',
        },
        {
            ID: '11000009-7001-4001-8001-000000000002',
            Name: 'Vanguard BioSystems (BX Seed)',
            Description: 'Clinical diagnostics and genomics platform.',
            Website: 'https://vanguard-bio.example.com',
        },
        {
            ID: '11000009-7001-4001-8001-000000000003',
            Name: 'Meridian Financial Partners (BX Seed)',
            Description: 'Institutional advisory and treasury services.',
            Website: 'https://meridian-fin.example.com',
        },
    ],
    roles: [
        {
            ID: '22000009-7001-4001-8001-000000000001',
            Name: 'BX_Extension_PowerUser',
            Description: 'Read + Update permission on MJ: Companies for extension context braiding.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000009-7001-4001-8001-000000000002',
            Name: 'BX_Extension_Reader',
            Description: 'Read-only permission on MJ: Companies for extension context viewing.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000009-7001-4001-8001-000000000003',
            Name: 'BX_Extension_NoAccess',
            Description: 'Zero read permission on MJ: Companies for fail-closed boundary tests.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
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
    people: [
        {
            ID: '44000009-7001-4001-8001-000000000001',
            Name: 'Jane Doe',
            Title: 'Director of Engineering',
            Organization: 'Acme Robotics Corp (BX Seed)',
            LinkedInURL: 'https://www.linkedin.com/in/jane-doe-bx-seed',
            CompanyID: '11000009-7001-4001-8001-000000000001',
        },
        {
            ID: '44000009-7001-4001-8001-000000000002',
            Name: 'Marcus Vance',
            Title: 'VP of Clinical Operations',
            Organization: 'Vanguard BioSystems (BX Seed)',
            LinkedInURL: 'https://www.linkedin.com/in/marcus-vance-bx-seed',
            CompanyID: '11000009-7001-4001-8001-000000000002',
        },
    ],
    facets: {
        jobApplications: [
            {
                ID: '55000009-7001-4001-8001-000000000001',
                PersonID: '44000009-7001-4001-8001-000000000001',
                RequisitionTitle: 'SVP of Platform Engineering',
                Stage: 'Executive Panel',
                Status: 'Active',
            },
        ],
        assessments: [
            {
                ID: '66000009-7001-4001-8001-000000000001',
                PersonID: '44000009-7001-4001-8001-000000000001',
                AssessmentType: 'Systems Architecture Profile',
                SummaryLevel: 'High Readiness',
                OverallScore: '96',
            },
        ],
        memberships: [
            {
                ID: '77000009-7001-4001-8001-000000000001',
                PersonID: '44000009-7001-4001-8001-000000000001',
                MembershipTier: 'Fellow Member',
                ChapterName: 'Midwest Robotics Guild',
                Status: 'Current',
            },
        ],
    },
    expectedChannels: [
        { Name: 'LocalBrowser', ClientPluginClass: 'LocalBrowserChannel' },
        { Name: 'ArtifactWorkspace', ClientPluginClass: 'RealtimeArtifactWorkspaceChannel' },
        { Name: 'Cards', ClientPluginClass: 'CardsChannel' },
    ],
    userSettings: [
        {
            ID: '88000009-7001-4001-8001-000000000001',
            UserID: '33000009-7001-4001-8001-000000000001',
            Setting: 'BrowserExtension.DomainPolicies',
            Value: JSON.stringify({
                'linkedin.com': { ControlMode: 'auto', Exposure: 'pixels' },
                'portal.azure.com': { ControlMode: 'debugger-cdp', Exposure: 'state' },
            }),
        },
    ],
};

export function countSeededBrowserExtensionWorldRecords() {
    return (
        BROWSER_EXTENSION_WORLD.companies.length +
        BROWSER_EXTENSION_WORLD.roles.length +
        BROWSER_EXTENSION_WORLD.roles.length + // EntityPermissions
        BROWSER_EXTENSION_WORLD.users.length +
        BROWSER_EXTENSION_WORLD.users.length + // UserRoles
        BROWSER_EXTENSION_WORLD.people.length +
        BROWSER_EXTENSION_WORLD.facets.jobApplications.length +
        BROWSER_EXTENSION_WORLD.facets.assessments.length +
        BROWSER_EXTENSION_WORLD.facets.memberships.length +
        BROWSER_EXTENSION_WORLD.userSettings.length
    );
}
