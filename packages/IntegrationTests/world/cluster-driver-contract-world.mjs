/**
 * Deterministic multi-entity domain seed fixtures for verifying the
 * `BaseClusterAlgorithm` / `IClusterAlgorithmDriver` contract and
 * `InProcessClusterDriver` parity against `SimpleVectorService`.
 *
 * Covers 38 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL3_Driver_Operator`, `CL3_Driver_Viewer`, `CL3_Driver_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Operator, Viewer, Restricted) + 4 `UserRole` assignments
 * - 1 `MJ: Cluster Analysis` record + 3 `MJ: Cluster Analysis Clusters` rows
 * - 10 K-Means domain vectors + 7 DBSCAN domain vectors (including 1 outlier)
 */

export const CLUSTER_DRIVER_CONTRACT_WORLD = {
    seedRunTag: 'cl3-driver-contract-world-v1',
    companies: [
        {
            ID: '11000005-7120-4001-8001-000000000001',
            Name: 'Cobalt Cloud Telemetry Corp (CL3 Seed)',
            Description: 'Multi-region observability and embedding clustering workload tenant.',
            Website: 'https://cobalt-telemetry.example.internal',
        },
        {
            ID: '11000005-7120-4001-8001-000000000002',
            Name: 'Helios Robotics Labs (CL3 Seed)',
            Description: 'Sensor trajectory clustering and anomaly outlier detection.',
            Website: 'https://helios-robotics.example.internal',
        },
        {
            ID: '11000005-7120-4001-8001-000000000003',
            Name: 'Cascade Retail Analytics (CL3 Seed)',
            Description: 'Product catalog taxonomy segmentation via pluggable cluster drivers.',
            Website: 'https://cascade-retail.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000005-7120-4001-8001-000000000001',
            Name: 'CL3_Driver_Operator',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000005-7120-4001-8001-000000000002',
            Name: 'CL3_Driver_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000005-7120-4001-8001-000000000003',
            Name: 'CL3_Driver_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000005-7120-4001-8001-000000000001',
            Name: 'Nadia Alvarez (CL3 Owner)',
            FirstName: 'Nadia',
            LastName: 'Alvarez',
            Email: 'cl3.nadia.alvarez@example.com',
            RoleID: '22000005-7120-4001-8001-000000000001',
        },
        {
            ID: '33000005-7120-4001-8001-000000000002',
            Name: 'Devon Brooks (CL3 Operator)',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'cl3.devon.brooks@example.com',
            RoleID: '22000005-7120-4001-8001-000000000001',
        },
        {
            ID: '33000005-7120-4001-8001-000000000003',
            Name: 'Priya Nair (CL3 Viewer)',
            FirstName: 'Priya',
            LastName: 'Nair',
            Email: 'cl3.priya.nair@example.com',
            RoleID: '22000005-7120-4001-8001-000000000002',
        },
        {
            ID: '33000005-7120-4001-8001-000000000004',
            Name: 'Victor Kowalski (CL3 Restricted)',
            FirstName: 'Victor',
            LastName: 'Kowalski',
            Email: 'cl3.victor.kowalski@example.com',
            RoleID: '22000005-7120-4001-8001-000000000003',
        },
    ],
    seededAnalysis: {
        ID: '44000005-7120-4001-8001-000000000001',
        Name: 'InProcess Driver Baseline Analysis',
        Description: 'Seeded analysis validating pluggable InProcessClusterDriver parity.',
        UserID: '33000005-7120-4001-8001-000000000001',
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
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.88,
            ClusterCount: 3,
            ComputationTimeMs: 14,
            RecordCount: 10,
            OutlierCount: 0,
            Seed: 42,
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    seededClusters: [
        {
            ID: '55000005-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000005-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Telemetry Cohort',
            MemberCount: 4,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000005-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000005-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Robotics Cohort',
            MemberCount: 3,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000005-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000005-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Retail Cohort',
            MemberCount: 3,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
    kmeansVectors: [
        { Key: 'tel-1', Label: 'Telemetry Node 1', Vector: [10.0, 0.1, 0.0], Metadata: { domain: 'telemetry' } },
        { Key: 'tel-2', Label: 'Telemetry Node 2', Vector: [10.2, -0.1, 0.1], Metadata: { domain: 'telemetry' } },
        { Key: 'tel-3', Label: 'Telemetry Node 3', Vector: [9.8, 0.0, -0.1], Metadata: { domain: 'telemetry' } },
        { Key: 'tel-4', Label: 'Telemetry Node 4', Vector: [10.1, 0.2, 0.0], Metadata: { domain: 'telemetry' } },
        { Key: 'rob-1', Label: 'Robotics Arm 1', Vector: [0.0, 10.0, 0.1], Metadata: { domain: 'robotics' } },
        { Key: 'rob-2', Label: 'Robotics Arm 2', Vector: [0.1, 10.2, -0.1], Metadata: { domain: 'robotics' } },
        { Key: 'rob-3', Label: 'Robotics Arm 3', Vector: [-0.1, 9.9, 0.0], Metadata: { domain: 'robotics' } },
        { Key: 'ret-1', Label: 'Retail SKU 1', Vector: [0.0, 0.1, 10.0], Metadata: { domain: 'retail' } },
        { Key: 'ret-2', Label: 'Retail SKU 2', Vector: [-0.1, 0.0, 10.2], Metadata: { domain: 'retail' } },
        { Key: 'ret-3', Label: 'Retail SKU 3', Vector: [0.1, -0.1, 9.9], Metadata: { domain: 'retail' } },
    ],
    dbscanVectors: [
        { Key: 'dense-a-1', Label: 'Dense A1', Vector: [1.0, 0.01, 0.0], Metadata: { group: 'A' } },
        { Key: 'dense-a-2', Label: 'Dense A2', Vector: [1.0, -0.01, 0.0], Metadata: { group: 'A' } },
        { Key: 'dense-a-3', Label: 'Dense A3', Vector: [0.99, 0.02, 0.0], Metadata: { group: 'A' } },
        { Key: 'dense-b-1', Label: 'Dense B1', Vector: [0.0, 1.0, 0.01], Metadata: { group: 'B' } },
        { Key: 'dense-b-2', Label: 'Dense B2', Vector: [0.01, 1.0, -0.01], Metadata: { group: 'B' } },
        { Key: 'dense-b-3', Label: 'Dense B3', Vector: [-0.01, 0.99, 0.02], Metadata: { group: 'B' } },
        { Key: 'noise-1', Label: 'Noise Point 1', Vector: [0.0, 0.0, 1.0], Metadata: { group: 'noise' } },
    ],
};

export function countSeededClusterDriverContractWorldRecords() {
    return (
        CLUSTER_DRIVER_CONTRACT_WORLD.companies.length +
        CLUSTER_DRIVER_CONTRACT_WORLD.roles.length * 2 +
        CLUSTER_DRIVER_CONTRACT_WORLD.users.length * 2 +
        1 +
        CLUSTER_DRIVER_CONTRACT_WORLD.seededClusters.length +
        CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors.length +
        CLUSTER_DRIVER_CONTRACT_WORLD.dbscanVectors.length
    );
}
