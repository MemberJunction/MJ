/**
 * Deterministic real-world multi-entity domain seed fixtures for Slice 1.1
 * (Seeded PRNG reproducibility, sampled silhouette scoring, and ClusterConfig Seed
 * persistence on `MJ: Cluster Analysis`).
 *
 * Covers 26 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL1_Cluster_Analyst`, `CL1_Cluster_Viewer`, `CL1_Cluster_NoAccess`)
 *   + EntityPermission grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Analyst, Viewer, Restricted) + UserRole assignments
 * - 2 Saved `MJ: Cluster Analysis` records (1 legacy pre-seed record + 1 seeded record)
 * - 5 Child `MJ: Cluster Analysis Clusters` rows
 * - 6 Deterministic domain vector records (spanning 3 distinct semantic clusters)
 */

export const CLUSTER_SEED_WORLD = {
    seedRunTag: 'cl1-cluster-seed-world-v1',
    companies: [
        {
            ID: '11000004-7110-4001-8001-000000000001',
            Name: 'Apex Telemetry Corp (CL1 Seed)',
            Description: 'Industrial IoT telemetry and anomaly clustering tenant.',
            Website: 'https://apex-telemetry.example.internal',
        },
        {
            ID: '11000004-7110-4001-8001-000000000002',
            Name: 'Beacon Health Analytics (CL1 Seed)',
            Description: 'Clinical cohort stratification and diagnostic vector analytics.',
            Website: 'https://beacon-health.example.internal',
        },
        {
            ID: '11000004-7110-4001-8001-000000000003',
            Name: 'Crestline Logistics Group (CL1 Seed)',
            Description: 'Supply-chain route optimization and carrier clustering.',
            Website: 'https://crestline-logistics.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000004-7110-4001-8001-000000000001',
            Name: 'CL1_Cluster_Analyst',
            Description: 'Full Read + Create + Update access to MJ: Cluster Analysis.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000004-7110-4001-8001-000000000002',
            Name: 'CL1_Cluster_Viewer',
            Description: 'Read-only access to MJ: Cluster Analysis (cannot persist or overwrite).',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000004-7110-4001-8001-000000000003',
            Name: 'CL1_Cluster_NoAccess',
            Description: 'Zero read/write access to MJ: Cluster Analysis for fail-closed RLS boundary checks.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000004-7110-4001-8001-000000000001',
            Name: 'Nadia Patel (CL1 Owner)',
            FirstName: 'Nadia',
            LastName: 'Patel',
            Email: 'cl1.nadia.patel@example.com',
            RoleID: '22000004-7110-4001-8001-000000000001',
        },
        {
            ID: '33000004-7110-4001-8001-000000000002',
            Name: 'Devon Brooks (CL1 Analyst)',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'cl1.devon.brooks@example.com',
            RoleID: '22000004-7110-4001-8001-000000000001',
        },
        {
            ID: '33000004-7110-4001-8001-000000000003',
            Name: 'Claire Novak (CL1 Viewer)',
            FirstName: 'Claire',
            LastName: 'Novak',
            Email: 'cl1.claire.novak@example.com',
            RoleID: '22000004-7110-4001-8001-000000000002',
        },
        {
            ID: '33000004-7110-4001-8001-000000000004',
            Name: 'Tariq Hassan (CL1 Restricted)',
            FirstName: 'Tariq',
            LastName: 'Hassan',
            Email: 'cl1.tariq.hassan@example.com',
            RoleID: '22000004-7110-4001-8001-000000000003',
        },
    ],
    legacyAnalysis: {
        ID: '44000004-7110-4001-8001-000000000001',
        Name: 'Legacy Pre-Seed Cohort Analysis',
        Description: 'Pre-seed saved analysis lacking Seed and SilhouetteSampled properties.',
        UserID: '33000004-7110-4001-8001-000000000001',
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
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.78,
            ClusterCount: 3,
            ComputationTimeMs: 14,
            RecordCount: 6,
            OutlierCount: 0,
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    legacyClusters: [
        {
            ID: '55000004-7110-4001-8001-000000000001',
            ClusterAnalysisID: '44000004-7110-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Cluster 1',
            MemberCount: 2,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000004-7110-4001-8001-000000000002',
            ClusterAnalysisID: '44000004-7110-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Cluster 2',
            MemberCount: 2,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000004-7110-4001-8001-000000000003',
            ClusterAnalysisID: '44000004-7110-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Cluster 3',
            MemberCount: 2,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
    domainVectors: [
        { Key: '11000004-7110-4001-8001-000000000001', Label: 'Apex Telemetry A', Vector: [10.0, 0.1, 0.0], Metadata: { org: 'Apex' } },
        { Key: '11000004-7110-4001-8001-000000000011', Label: 'Apex Telemetry B', Vector: [10.2, -0.1, 0.0], Metadata: { org: 'Apex' } },
        { Key: '11000004-7110-4001-8001-000000000002', Label: 'Beacon Health A', Vector: [0.0, 10.0, 0.1], Metadata: { org: 'Beacon' } },
        { Key: '11000004-7110-4001-8001-000000000012', Label: 'Beacon Health B', Vector: [-0.1, 10.2, 0.0], Metadata: { org: 'Beacon' } },
        { Key: '11000004-7110-4001-8001-000000000003', Label: 'Crestline Logistics A', Vector: [0.1, 0.0, 10.0], Metadata: { org: 'Crestline' } },
        { Key: '11000004-7110-4001-8001-000000000013', Label: 'Crestline Logistics B', Vector: [0.0, 0.1, 10.3], Metadata: { org: 'Crestline' } },
    ],
};

export function countSeededClusterSeedWorldRecords() {
    return (
        CLUSTER_SEED_WORLD.companies.length +
        CLUSTER_SEED_WORLD.roles.length * 2 + // roles + EntityPermission grants
        CLUSTER_SEED_WORLD.users.length * 2 + // users + UserRole assignments
        1 + // legacyAnalysis
        CLUSTER_SEED_WORLD.legacyClusters.length +
        CLUSTER_SEED_WORLD.domainVectors.length
    );
}
