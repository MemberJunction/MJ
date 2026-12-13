/**
 * Deterministic multi-entity domain seed fixtures for verifying
 * `ClusteringEngine` ClassFactory driver resolution (`DriverKey`, `LargeScaleThreshold`,
 * `LargeScaleDriverKey`, `MaxInProcessVectors`, `'InProcess'` fallback) and
 * pipeline preservation (`vectorSource -> driver.Cluster -> UMAP -> persist`).
 *
 * Covers 44 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL4_Driver_Operator`, `CL4_Driver_Viewer`, `CL4_Driver_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Operator, Viewer, Restricted) + 4 `UserRole` assignments
 * - 1 `MJ: Cluster Analysis` baseline record + 3 `MJ: Cluster Analysis Clusters` rows
 * - 18 K-Means domain vectors across 3 cohorts + 7 DBSCAN domain vectors (including 1 outlier)
 */

export const CLUSTERING_DRIVER_SELECTION_WORLD = {
    seedRunTag: 'cl4-driver-selection-world-v1',
    companies: [
        {
            ID: '11000006-7120-4001-8001-000000000001',
            Name: 'Northstar Genomics Inc (CL4 Seed)',
            Description: 'High-dimensional sequence embedding clustering tenant.',
            Website: 'https://northstar-genomics.example.internal',
        },
        {
            ID: '11000006-7120-4001-8001-000000000002',
            Name: 'Meridian Logistics AI (CL4 Seed)',
            Description: 'Fleet telemetry and warehouse SKU vector clustering workload.',
            Website: 'https://meridian-logistics.example.internal',
        },
        {
            ID: '11000006-7120-4001-8001-000000000003',
            Name: 'Harborview FinTech Group (CL4 Seed)',
            Description: 'Transaction anomaly detection and customer segment clustering.',
            Website: 'https://harborview-fintech.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000006-7120-4001-8001-000000000001',
            Name: 'CL4_Driver_Operator',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000006-7120-4001-8001-000000000002',
            Name: 'CL4_Driver_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000006-7120-4001-8001-000000000003',
            Name: 'CL4_Driver_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000006-7120-4001-8001-000000000001',
            Name: 'Elena Vance (CL4 Owner)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'cl4.elena.vance@example.com',
            RoleID: '22000006-7120-4001-8001-000000000001',
        },
        {
            ID: '33000006-7120-4001-8001-000000000002',
            Name: 'Marcus Reid (CL4 Operator)',
            FirstName: 'Marcus',
            LastName: 'Reid',
            Email: 'cl4.marcus.reid@example.com',
            RoleID: '22000006-7120-4001-8001-000000000001',
        },
        {
            ID: '33000006-7120-4001-8001-000000000003',
            Name: 'Hannah Park (CL4 Viewer)',
            FirstName: 'Hannah',
            LastName: 'Park',
            Email: 'cl4.hannah.park@example.com',
            RoleID: '22000006-7120-4001-8001-000000000002',
        },
        {
            ID: '33000006-7120-4001-8001-000000000004',
            Name: 'Owen Gallagher (CL4 Restricted)',
            FirstName: 'Owen',
            LastName: 'Gallagher',
            Email: 'cl4.owen.gallagher@example.com',
            RoleID: '22000006-7120-4001-8001-000000000003',
        },
    ],
    seededAnalysis: {
        ID: '44000006-7120-4001-8001-000000000001',
        Name: 'Threshold Routing Baseline Analysis',
        Description: 'Seeded baseline validating small-n InProcess parity and driver selection reload.',
        UserID: '33000006-7120-4001-8001-000000000001',
        Algorithm: 'KMeans',
        Configuration: JSON.stringify({
            EntityName: 'MJ: Companies',
            Algorithm: 'kmeans',
            K: 3,
            Epsilon: 0.3,
            MinPoints: 3,
            DistanceMetric: 'euclidean',
            MaxRecords: 500,
            Filter: '',
            Dimensions: 2,
            Seed: 42,
            LargeScaleThreshold: 12,
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.91,
            ClusterCount: 3,
            ComputationTimeMs: 11,
            RecordCount: 18,
            OutlierCount: 0,
            Seed: 42,
            DriverKey: 'InProcess',
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    seededClusters: [
        {
            ID: '55000006-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000006-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Genomics Cohort',
            MemberCount: 6,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000006-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000006-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Logistics Cohort',
            MemberCount: 6,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000006-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000006-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'FinTech Cohort',
            MemberCount: 6,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
    kmeansVectors: [
        { Key: 'gen-1', Label: 'Genomics Sample 1', Vector: [10.0, 0.1, 0.0], Metadata: { domain: 'genomics' } },
        { Key: 'gen-2', Label: 'Genomics Sample 2', Vector: [10.2, -0.1, 0.1], Metadata: { domain: 'genomics' } },
        { Key: 'gen-3', Label: 'Genomics Sample 3', Vector: [9.9, 0.0, -0.1], Metadata: { domain: 'genomics' } },
        { Key: 'gen-4', Label: 'Genomics Sample 4', Vector: [10.1, 0.2, 0.0], Metadata: { domain: 'genomics' } },
        { Key: 'gen-5', Label: 'Genomics Sample 5', Vector: [9.8, -0.2, 0.1], Metadata: { domain: 'genomics' } },
        { Key: 'gen-6', Label: 'Genomics Sample 6', Vector: [10.3, 0.0, -0.2], Metadata: { domain: 'genomics' } },
        { Key: 'log-1', Label: 'Logistics Hub 1', Vector: [0.0, 10.0, 0.1], Metadata: { domain: 'logistics' } },
        { Key: 'log-2', Label: 'Logistics Hub 2', Vector: [0.1, 10.2, -0.1], Metadata: { domain: 'logistics' } },
        { Key: 'log-3', Label: 'Logistics Hub 3', Vector: [-0.1, 9.9, 0.0], Metadata: { domain: 'logistics' } },
        { Key: 'log-4', Label: 'Logistics Hub 4', Vector: [0.2, 10.1, 0.0], Metadata: { domain: 'logistics' } },
        { Key: 'log-5', Label: 'Logistics Hub 5', Vector: [-0.2, 9.8, 0.1], Metadata: { domain: 'logistics' } },
        { Key: 'log-6', Label: 'Logistics Hub 6', Vector: [0.0, 10.3, -0.1], Metadata: { domain: 'logistics' } },
        { Key: 'fin-1', Label: 'FinTech Ledger 1', Vector: [0.0, 0.1, 10.0], Metadata: { domain: 'fintech' } },
        { Key: 'fin-2', Label: 'FinTech Ledger 2', Vector: [-0.1, 0.0, 10.2], Metadata: { domain: 'fintech' } },
        { Key: 'fin-3', Label: 'FinTech Ledger 3', Vector: [0.1, -0.1, 9.9], Metadata: { domain: 'fintech' } },
        { Key: 'fin-4', Label: 'FinTech Ledger 4', Vector: [0.0, 0.2, 10.1], Metadata: { domain: 'fintech' } },
        { Key: 'fin-5', Label: 'FinTech Ledger 5', Vector: [0.1, -0.2, 9.8], Metadata: { domain: 'fintech' } },
        { Key: 'fin-6', Label: 'FinTech Ledger 6', Vector: [-0.1, 0.0, 10.3], Metadata: { domain: 'fintech' } },
    ],
    dbscanVectors: [
        { Key: 'db-a-1', Label: 'Dense A1', Vector: [1.0, 0.01, 0.0], Metadata: { group: 'A' } },
        { Key: 'db-a-2', Label: 'Dense A2', Vector: [1.0, -0.01, 0.0], Metadata: { group: 'A' } },
        { Key: 'db-a-3', Label: 'Dense A3', Vector: [0.99, 0.02, 0.0], Metadata: { group: 'A' } },
        { Key: 'db-b-1', Label: 'Dense B1', Vector: [0.0, 1.0, 0.01], Metadata: { group: 'B' } },
        { Key: 'db-b-2', Label: 'Dense B2', Vector: [0.01, 1.0, -0.01], Metadata: { group: 'B' } },
        { Key: 'db-b-3', Label: 'Dense B3', Vector: [-0.01, 0.99, 0.02], Metadata: { group: 'B' } },
        { Key: 'db-noise-1', Label: 'Noise Point 1', Vector: [0.0, 0.0, 1.0], Metadata: { group: 'noise' } },
    ],
};

export function countSeededClusteringDriverSelectionWorldRecords() {
    return (
        CLUSTERING_DRIVER_SELECTION_WORLD.companies.length +
        CLUSTERING_DRIVER_SELECTION_WORLD.roles.length * 2 +
        CLUSTERING_DRIVER_SELECTION_WORLD.users.length * 2 +
        1 +
        CLUSTERING_DRIVER_SELECTION_WORLD.seededClusters.length +
        CLUSTERING_DRIVER_SELECTION_WORLD.kmeansVectors.length +
        CLUSTERING_DRIVER_SELECTION_WORLD.dbscanVectors.length
    );
}
