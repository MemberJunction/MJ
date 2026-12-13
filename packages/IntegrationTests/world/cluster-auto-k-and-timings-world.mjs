/**
 * Deterministic multi-entity domain seed fixtures for Auto-K (sampled silhouette
 * & BIC-guided X-means) and per-stage latency telemetry on `MJ: Cluster Analysis`.
 *
 * Covers 36 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL2_AutoK_Analyst`, `CL2_AutoK_Viewer`, `CL2_AutoK_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Analyst, Viewer, Restricted) + 4 `UserRole` assignments
 * - 1 Legacy `MJ: Cluster Analysis` record + 4 `MJ: Cluster Analysis Clusters` rows
 * - 12 Deterministic domain vector records spanning 4 distinct semantic cohorts
 */

export const CLUSTER_AUTO_K_WORLD = {
    seedRunTag: 'cl2-auto-k-and-timings-world-v1',
    companies: [
        {
            ID: '11000004-7120-4001-8001-000000000001',
            Name: 'Northstar FinOps Inc (CL2 Seed)',
            Description: 'Enterprise cloud spend anomaly and budget clustering tenant.',
            Website: 'https://northstar-finops.example.internal',
        },
        {
            ID: '11000004-7120-4001-8001-000000000002',
            Name: 'Vanguard BioLabs LLC (CL2 Seed)',
            Description: 'Genomic assay similarity and experimental cohort grouping.',
            Website: 'https://vanguard-biolabs.example.internal',
        },
        {
            ID: '11000004-7120-4001-8001-000000000003',
            Name: 'Meridian Grid Systems (CL2 Seed)',
            Description: 'Smart-grid telemetry clustering and outage triage.',
            Website: 'https://meridian-grid.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000004-7120-4001-8001-000000000001',
            Name: 'CL2_AutoK_Analyst',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000004-7120-4001-8001-000000000002',
            Name: 'CL2_AutoK_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000004-7120-4001-8001-000000000003',
            Name: 'CL2_AutoK_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000004-7120-4001-8001-000000000001',
            Name: 'Elena Rostova (CL2 Owner)',
            FirstName: 'Elena',
            LastName: 'Rostova',
            Email: 'cl2.elena.rostova@example.com',
            RoleID: '22000004-7120-4001-8001-000000000001',
        },
        {
            ID: '33000004-7120-4001-8001-000000000002',
            Name: 'Marcus Chen (CL2 Analyst)',
            FirstName: 'Marcus',
            LastName: 'Chen',
            Email: 'cl2.marcus.chen@example.com',
            RoleID: '22000004-7120-4001-8001-000000000001',
        },
        {
            ID: '33000004-7120-4001-8001-000000000003',
            Name: 'Hannah Park (CL2 Viewer)',
            FirstName: 'Hannah',
            LastName: 'Park',
            Email: 'cl2.hannah.park@example.com',
            RoleID: '22000004-7120-4001-8001-000000000002',
        },
        {
            ID: '33000004-7120-4001-8001-000000000004',
            Name: 'Omar Farooq (CL2 Restricted)',
            FirstName: 'Omar',
            LastName: 'Farooq',
            Email: 'cl2.omar.farooq@example.com',
            RoleID: '22000004-7120-4001-8001-000000000003',
        },
    ],
    legacyAnalysis: {
        ID: '44000004-7120-4001-8001-000000000001',
        Name: 'Legacy Fixed-K Pre-Timings Analysis',
        Description: 'Saved analysis created before AutoK and StageTimingsMs fields existed.',
        UserID: '33000004-7120-4001-8001-000000000001',
        Algorithm: 'KMeans',
        Configuration: JSON.stringify({
            EntityName: 'MJ: Companies',
            Algorithm: 'kmeans',
            K: 4,
            Epsilon: 0.3,
            MinPoints: 3,
            DistanceMetric: 'euclidean',
            MaxRecords: 500,
            Filter: '',
            Dimensions: 2,
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.81,
            ClusterCount: 4,
            ComputationTimeMs: 22,
            RecordCount: 12,
            OutlierCount: 0,
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    legacyClusters: [
        {
            ID: '55000004-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000004-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Cluster 1',
            MemberCount: 3,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000004-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000004-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Cluster 2',
            MemberCount: 3,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000004-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000004-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Cluster 3',
            MemberCount: 3,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
        {
            ID: '55000004-7120-4001-8001-000000000004',
            ClusterAnalysisID: '44000004-7120-4001-8001-000000000001',
            ClusterIndex: 3,
            Label: 'Cluster 4',
            MemberCount: 3,
            Color: '#f472b6',
            IsUserEdited: false,
        },
    ],
    domainVectors: [
        { Key: 'cohort-a-1', Label: 'FinOps Compute A1', Vector: [12.0, 0.1, 0.0, 0.0], Metadata: { cohort: 'FinOps' } },
        { Key: 'cohort-a-2', Label: 'FinOps Compute A2', Vector: [12.2, -0.1, 0.1, 0.0], Metadata: { cohort: 'FinOps' } },
        { Key: 'cohort-a-3', Label: 'FinOps Compute A3', Vector: [11.9, 0.0, -0.1, 0.1], Metadata: { cohort: 'FinOps' } },
        { Key: 'cohort-b-1', Label: 'BioLab Assay B1', Vector: [0.0, 12.0, 0.1, 0.0], Metadata: { cohort: 'BioLab' } },
        { Key: 'cohort-b-2', Label: 'BioLab Assay B2', Vector: [-0.1, 12.1, 0.0, 0.1], Metadata: { cohort: 'BioLab' } },
        { Key: 'cohort-b-3', Label: 'BioLab Assay B3', Vector: [0.1, 11.8, -0.1, 0.0], Metadata: { cohort: 'BioLab' } },
        { Key: 'cohort-c-1', Label: 'Grid Feeder C1', Vector: [0.0, 0.1, 12.0, 0.0], Metadata: { cohort: 'Grid' } },
        { Key: 'cohort-c-2', Label: 'Grid Feeder C2', Vector: [0.1, 0.0, 12.2, -0.1], Metadata: { cohort: 'Grid' } },
        { Key: 'cohort-c-3', Label: 'Grid Feeder C3', Vector: [-0.1, 0.0, 11.9, 0.1], Metadata: { cohort: 'Grid' } },
        { Key: 'cohort-d-1', Label: 'Logistics Hub D1', Vector: [0.0, 0.0, 0.1, 12.0], Metadata: { cohort: 'Logistics' } },
        { Key: 'cohort-d-2', Label: 'Logistics Hub D2', Vector: [0.1, -0.1, 0.0, 12.1], Metadata: { cohort: 'Logistics' } },
        { Key: 'cohort-d-3', Label: 'Logistics Hub D3', Vector: [-0.1, 0.1, 0.0, 11.9], Metadata: { cohort: 'Logistics' } },
    ],
};

export function countSeededClusterAutoKWorldRecords() {
    return (
        CLUSTER_AUTO_K_WORLD.companies.length +
        CLUSTER_AUTO_K_WORLD.roles.length * 2 +
        CLUSTER_AUTO_K_WORLD.users.length * 2 +
        1 +
        CLUSTER_AUTO_K_WORLD.legacyClusters.length +
        CLUSTER_AUTO_K_WORLD.domainVectors.length
    );
}
