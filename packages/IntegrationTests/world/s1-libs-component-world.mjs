// @world-module core-mj/s1-libs-component
/**
 * Deterministic real-world multi-entity domain seed fixtures for Wave S1-Libs
 * (`P7 Host Asset Base Resolver`, `G10 SRI Integrity Verification`, `React 19 Runtime Config`,
 * and `ComponentMetadataEngine.FindComponent` Version/Approval Filtering).
 *
 * Covers 27 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles + 3 EntityPermission grants on `MJ: Components`
 * - 4 Users (Reviewer, App Author, Viewer, Restricted NoAccess) + 4 UserRole assignments
 * - 2 ComponentRegistries (Internal Enterprise Registry, Partner Curated Registry)
 * - 4 ComponentLibraries (ApexCharts, ag-grid, leaflet, mapbox-gl)
 * - 4 Component versions across Approved (v1.0.0, v2.0.0), Pending (v3.0.0-rc.1), and Rejected (v4.0.0-alpha)
 */

export const S1_LIBS_WORLD = {
    seedRunTag: 's1-libs-component-world-v1',
    companies: [
        {
            ID: '11000002-7101-4001-8001-000000000001',
            Name: 'Vanguard Financial Systems (S1L Seed)',
            Description: 'Air-gapped institutional treasury analytics host.',
            Website: 'https://vanguard-fin.example.internal',
        },
        {
            ID: '11000002-7101-4001-8001-000000000002',
            Name: 'Helios Aerospace Telemetry (S1L Seed)',
            Description: 'Packaged Electron mission-control console.',
            Website: 'https://helios-aero.example.internal',
        },
        {
            ID: '11000002-7101-4001-8001-000000000003',
            Name: 'Cascadia Health Network (S1L Seed)',
            Description: 'Regional hospital operations dashboard host.',
            Website: 'https://cascadia-health.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000002-7101-4001-8001-000000000001',
            Name: 'S1L_Component_Approver',
            Description: 'Read + Update permission on MJ: Components for security reviewers.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000002-7101-4001-8001-000000000002',
            Name: 'S1L_Component_Viewer',
            Description: 'Read-only permission on MJ: Components for runtime dashboard hosts.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000002-7101-4001-8001-000000000003',
            Name: 'S1L_Component_NoAccess',
            Description: 'Zero read permission on MJ: Components for fail-closed boundary tests.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000002-7101-4001-8001-000000000001',
            Name: 'Sonia Alvarez (S1L Reviewer)',
            FirstName: 'Sonia',
            LastName: 'Alvarez',
            Email: 's1l.sonia.alvarez@example.com',
            RoleID: '22000002-7101-4001-8001-000000000001',
        },
        {
            ID: '33000002-7101-4001-8001-000000000002',
            Name: 'Liam OConnor (S1L Author)',
            FirstName: 'Liam',
            LastName: 'OConnor',
            Email: 's1l.liam.oconnor@example.com',
            RoleID: '22000002-7101-4001-8001-000000000002',
        },
        {
            ID: '33000002-7101-4001-8001-000000000003',
            Name: 'Hannah Sato (S1L Viewer)',
            FirstName: 'Hannah',
            LastName: 'Sato',
            Email: 's1l.hannah.sato@example.com',
            RoleID: '22000002-7101-4001-8001-000000000002',
        },
        {
            ID: '33000002-7101-4001-8001-000000000004',
            Name: 'Owen Brooks (S1L Restricted)',
            FirstName: 'Owen',
            LastName: 'Brooks',
            Email: 's1l.owen.brooks@example.com',
            RoleID: '22000002-7101-4001-8001-000000000003',
        },
    ],
    registries: [
        {
            ID: '44000002-7101-4001-8001-000000000001',
            Name: 'S1L Enterprise Internal Registry',
            Description: 'Air-gapped internal registry for approved financial & telemetry widgets.',
            URI: 'https://registry.vanguard-fin.example.internal',
            Type: 'Internal',
            APIVersion: '1.0.0',
            Status: 'Active',
        },
        {
            ID: '44000002-7101-4001-8001-000000000002',
            Name: 'S1L Partner Sandbox Registry',
            Description: 'Secondary staging registry for disambiguation checks.',
            URI: 'https://staging-registry.helios-aero.example.internal',
            Type: 'Private',
            APIVersion: '1.0.0',
            Status: 'Active',
        },
    ],
    componentLibraries: [
        {
            ID: '55000002-7101-4001-8001-000000000001',
            Name: 'S1L_ApexCharts',
            DisplayName: 'ApexCharts (S1L Seed)',
            Version: '3.45.1',
            GlobalVariable: 'ApexCharts',
            Category: 'Charting',
            CDNUrl: '/assets/mj-libs/apexcharts/3.45.1/dist/apexcharts.min.js',
            CDNCssUrl: '/assets/mj-libs/apexcharts/3.45.1/dist/apexcharts.css',
            Description: 'Pinned ApexCharts bundle for S1L world integration checks.',
        },
        {
            ID: '55000002-7101-4001-8001-000000000002',
            Name: 'S1L_AGGrid',
            DisplayName: 'AG Grid (S1L Seed)',
            Version: '31.0.1',
            GlobalVariable: 'agGrid',
            Category: 'UI',
            CDNUrl: '/assets/mj-libs/ag-grid/31.0.1/dist/ag-grid-community.min.js',
            CDNCssUrl: '/assets/mj-libs/ag-grid/31.0.1/styles/ag-grid.css',
            Description: 'Pinned AG Grid bundle for S1L world integration checks.',
        },
        {
            ID: '55000002-7101-4001-8001-000000000003',
            Name: 'S1L_Leaflet',
            DisplayName: 'Leaflet (S1L Seed)',
            Version: '1.9.4',
            GlobalVariable: 'L',
            Category: 'UI',
            CDNUrl: '/assets/mj-libs/leaflet/1.9.4/dist/leaflet.js',
            CDNCssUrl: '/assets/mj-libs/leaflet/1.9.4/dist/leaflet.css',
            Description: 'Pinned Leaflet bundle for S1L world integration checks.',
        },
        {
            ID: '55000002-7101-4001-8001-000000000004',
            Name: 'S1L_MapboxGL',
            DisplayName: 'Mapbox GL JS (S1L Seed)',
            Version: '3.0.1',
            GlobalVariable: 'mapboxgl',
            Category: 'UI',
            CDNUrl: '/assets/mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl.js',
            CDNCssUrl: '/assets/mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl.css',
            Description: 'Pinned Mapbox GL bundle for S1L world integration checks.',
        },
    ],
    components: [
        {
            ID: '66000002-7101-4001-8001-000000000001',
            Namespace: 'dashboards/finance',
            Name: 'S1L Treasury Liquidity Matrix',
            Version: '1.0.0',
            VersionSequence: 1,
            Title: 'Treasury Liquidity Matrix v1',
            Description: 'Initial approved baseline version.',
            Type: 'Widget',
            Status: 'Published',
            SourceRegistryID: '44000002-7101-4001-8001-000000000001',
            SourceRegistry: 'S1L Enterprise Internal Registry',
            ApprovalStatus: 'Approved',
            ApprovedByUserID: '33000002-7101-4001-8001-000000000001',
            Specification: JSON.stringify({
                name: 'S1L Treasury Liquidity Matrix',
                namespace: 'dashboards/finance',
                version: '1.0.0',
                language: 'tsx',
                description: 'Initial approved baseline version.',
                libraries: ['ApexCharts'],
            }),
        },
        {
            ID: '66000002-7101-4001-8001-000000000002',
            Namespace: 'dashboards/finance',
            Name: 'S1L Treasury Liquidity Matrix',
            Version: '2.0.0',
            VersionSequence: 2,
            Title: 'Treasury Liquidity Matrix v2',
            Description: 'Latest approved version with multi-currency drilldown.',
            Type: 'Widget',
            Status: 'Published',
            SourceRegistryID: '44000002-7101-4001-8001-000000000001',
            SourceRegistry: 'S1L Enterprise Internal Registry',
            ApprovalStatus: 'Approved',
            ApprovedByUserID: '33000002-7101-4001-8001-000000000001',
            Specification: JSON.stringify({
                name: 'S1L Treasury Liquidity Matrix',
                namespace: 'dashboards/finance',
                version: '2.0.0',
                language: 'tsx',
                description: 'Latest approved version with multi-currency drilldown.',
                libraries: ['ApexCharts', 'ag-grid'],
            }),
        },
        {
            ID: '66000002-7101-4001-8001-000000000003',
            Namespace: 'dashboards/finance',
            Name: 'S1L Treasury Liquidity Matrix',
            Version: '3.0.0-rc.1',
            VersionSequence: 3,
            Title: 'Treasury Liquidity Matrix v3 RC',
            Description: 'Pending security review release candidate — must NOT win Approved lookup.',
            Type: 'Widget',
            Status: 'Draft',
            SourceRegistryID: '44000002-7101-4001-8001-000000000001',
            SourceRegistry: 'S1L Enterprise Internal Registry',
            ApprovalStatus: 'Pending',
            ApprovedByUserID: null,
            Specification: JSON.stringify({
                name: 'S1L Treasury Liquidity Matrix',
                namespace: 'dashboards/finance',
                version: '3.0.0-rc.1',
                language: 'tsx',
                description: 'Pending security review release candidate.',
                libraries: ['ApexCharts'],
            }),
        },
        {
            ID: '66000002-7101-4001-8001-000000000004',
            Namespace: 'dashboards/finance',
            Name: 'S1L Treasury Liquidity Matrix',
            Version: '4.0.0-alpha',
            VersionSequence: 4,
            Title: 'Treasury Liquidity Matrix v4 Rejected',
            Description: 'Rejected build with unpinned dependency — must NOT win Approved lookup.',
            Type: 'Widget',
            Status: 'Deprecated',
            SourceRegistryID: '44000002-7101-4001-8001-000000000002',
            SourceRegistry: 'S1L Partner Sandbox Registry',
            ApprovalStatus: 'Rejected',
            ApprovedByUserID: null,
            Specification: JSON.stringify({
                name: 'S1L Treasury Liquidity Matrix',
                namespace: 'dashboards/finance',
                version: '4.0.0-alpha',
                language: 'tsx',
                description: 'Rejected build.',
                libraries: ['leaflet', 'mapbox-gl'],
            }),
        },
    ],
};

export function countSeededS1LibsWorldRecords() {
    const userRoleAssignments = S1_LIBS_WORLD.users.filter((u) => u.RoleID !== null).length;
    const entityPermissions = S1_LIBS_WORLD.roles.length;
    return (
        S1_LIBS_WORLD.companies.length +
        S1_LIBS_WORLD.roles.length +
        S1_LIBS_WORLD.users.length +
        userRoleAssignments +
        entityPermissions +
        S1_LIBS_WORLD.registries.length +
        S1_LIBS_WORLD.componentLibraries.length +
        S1_LIBS_WORLD.components.length
    );
}
