/**
 * Deterministic multi-entity domain seed fixtures for verifying
 * `RemoteEMeansClusterDriver` (`@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')`),
 * `MJ_EMEANS_SERVICE_URL` / `ClusterConfig.DriverOptions` configuration, chunked binary
 * Float32 streaming via `ClusterStream`, cosine-to-L2 normalization & centroid re-normalization,
 * DB secret redaction, and RLS / SSRF adversarial boundaries across SQL Server and PostgreSQL.
 *
 * Covers 39 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL6_Remote_Operator`, `CL6_Remote_Viewer`, `CL6_Remote_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Operator, Viewer, Restricted) + 4 `UserRole` assignments
 * - 2 compatible vectorized `EntityDocument` descriptors
 * - 12 multi-scale domain vectors across 3 cohorts (binary float32 & JSON)
 * - 1 `MJ: Cluster Analysis` baseline record + 3 `MJ: Cluster Analysis Clusters` rows
 */

function encodeFloat32Base64(values) {
    return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

export const REMOTE_EMEANS_DRIVER_WORLD = {
    seedRunTag: 'cl6-remote-emeans-driver-world-v1',
    companies: [
        {
            ID: '11000008-7120-4001-8001-000000000001',
            Name: 'Vertex Molecular AI (CL6 Seed)',
            Description: 'Large-scale GPU e-means protein embedding clustering tenant.',
            Website: 'https://vertex-molecular.example.internal',
        },
        {
            ID: '11000008-7120-4001-8001-000000000002',
            Name: 'Atlas Clearing House (CL6 Seed)',
            Description: 'Streaming transaction vector clustering over external Faiss service.',
            Website: 'https://atlas-clearing.example.internal',
        },
        {
            ID: '11000008-7120-4001-8001-000000000003',
            Name: 'Gridline Telemetry Labs (CL6 Seed)',
            Description: 'High-throughput industrial sensor vector segmentation tenant.',
            Website: 'https://gridline-labs.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000008-7120-4001-8001-000000000001',
            Name: 'CL6_Remote_Operator',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000008-7120-4001-8001-000000000002',
            Name: 'CL6_Remote_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000008-7120-4001-8001-000000000003',
            Name: 'CL6_Remote_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000008-7120-4001-8001-000000000001',
            Name: 'Nadia Vance (CL6 Owner)',
            FirstName: 'Nadia',
            LastName: 'Vance',
            Email: 'cl6.nadia.vance@example.com',
            RoleID: '22000008-7120-4001-8001-000000000001',
        },
        {
            ID: '33000008-7120-4001-8001-000000000002',
            Name: 'Devon Reyes (CL6 Operator)',
            FirstName: 'Devon',
            LastName: 'Reyes',
            Email: 'cl6.devon.reyes@example.com',
            RoleID: '22000008-7120-4001-8001-000000000001',
        },
        {
            ID: '33000008-7120-4001-8001-000000000003',
            Name: 'Hannah Park (CL6 Viewer)',
            FirstName: 'Hannah',
            LastName: 'Park',
            Email: 'cl6.hannah.park@example.com',
            RoleID: '22000008-7120-4001-8001-000000000002',
        },
        {
            ID: '33000008-7120-4001-8001-000000000004',
            Name: 'Tomas Lind (CL6 Restricted)',
            FirstName: 'Tomas',
            LastName: 'Lind',
            Email: 'cl6.tomas.lind@example.com',
            RoleID: '22000008-7120-4001-8001-000000000003',
        },
    ],
    entityDocuments: [
        {
            ID: '66000008-7120-4001-8001-000000000001',
            Name: 'Companies Remote Embeddings Primary',
            AIModelID: '77000008-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
        {
            ID: '66000008-7120-4001-8001-000000000002',
            Name: 'Companies Remote Embeddings Secondary',
            AIModelID: '77000008-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
    ],
    recordDocuments: [
        {
            ID: '88000008-7120-4001-8001-000000000001',
            RecordID: 'rem-mol-1',
            EntityID: '11000008-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([12.0, 0.3, 0.0, 0.1]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000002',
            RecordID: 'rem-mol-2',
            EntityID: '11000008-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([4.0, 0.1, 0.0, 0.02]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000003',
            RecordID: 'rem-mol-3',
            EntityID: '11000008-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: null,
            VectorJSON: JSON.stringify([9.0, 0.2, -0.05, 0.0]),
        },
        {
            ID: '88000008-7120-4001-8001-000000000004',
            RecordID: 'rem-mol-4',
            EntityID: '11000008-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([6.0, 0.15, 0.0, 0.05]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000005',
            RecordID: 'rem-clr-1',
            EntityID: '11000008-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.1, 14.0, 0.2, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000006',
            RecordID: 'rem-clr-2',
            EntityID: '11000008-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.05, 5.0, 0.08, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000007',
            RecordID: 'rem-clr-3',
            EntityID: '11000008-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([-0.08, 10.0, 0.1, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000008',
            RecordID: 'rem-clr-4',
            EntityID: '11000008-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.02, 7.5, 0.05, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000009',
            RecordID: 'rem-tel-1',
            EntityID: '11000008-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.1, 12.0, 0.2]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000010',
            RecordID: 'rem-tel-2',
            EntityID: '11000008-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.03, 4.0, 0.05]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000011',
            RecordID: 'rem-tel-3',
            EntityID: '11000008-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.05, -0.05, 8.5, 0.1]),
            VectorJSON: null,
        },
        {
            ID: '88000008-7120-4001-8001-000000000012',
            RecordID: 'rem-zero-edge',
            EntityID: '11000008-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000008-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.0, 0.0, 0.0]),
            VectorJSON: null,
        },
    ],
    seededAnalysis: {
        ID: '44000008-7120-4001-8001-000000000001',
        Name: 'Remote E-Means Baseline Analysis',
        Description: 'Seeded baseline validating RemoteEMeansClusterDriver streaming, cosine normalization, and DB persistence.',
        UserID: '33000008-7120-4001-8001-000000000001',
        Algorithm: 'KMeans',
        Configuration: JSON.stringify({
            EntityName: 'MJ: Companies',
            EntityDocumentIDs: [
                '66000008-7120-4001-8001-000000000001',
                '66000008-7120-4001-8001-000000000002',
            ],
            Algorithm: 'kmeans',
            K: 3,
            Epsilon: 0.3,
            MinPoints: 3,
            DistanceMetric: 'cosine',
            MaxRecords: 500,
            Filter: '',
            Dimensions: 2,
            Seed: 42,
            DriverKey: 'RemoteEMeans',
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.89,
            ClusterCount: 3,
            ComputationTimeMs: 24,
            RecordCount: 12,
            OutlierCount: 0,
            Seed: 42,
            DriverKey: 'RemoteEMeans',
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    seededClusters: [
        {
            ID: '55000008-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000008-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Molecular Cohort',
            MemberCount: 4,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000008-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000008-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Clearing Cohort',
            MemberCount: 4,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000008-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000008-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Telemetry Cohort',
            MemberCount: 4,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
};

export function countSeededRemoteEMeansDriverWorldRecords() {
    return (
        REMOTE_EMEANS_DRIVER_WORLD.companies.length +
        REMOTE_EMEANS_DRIVER_WORLD.roles.length * 2 +
        REMOTE_EMEANS_DRIVER_WORLD.users.length * 2 +
        REMOTE_EMEANS_DRIVER_WORLD.entityDocuments.length +
        REMOTE_EMEANS_DRIVER_WORLD.recordDocuments.length +
        1 +
        REMOTE_EMEANS_DRIVER_WORLD.seededClusters.length
    );
}
