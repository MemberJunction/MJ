/**
 * Deterministic multi-entity domain seed fixtures for verifying keyset-paged
 * `EntityDocumentVectorSource.StreamVectors` (`AfterKey`, `ResultType: 'simple'`),
 * `VectorNormalization` (`NormalizeVectorL2`, `NormalizeBatchL2`, `NormalizeCentroidsL2`),
 * and `BaseClusterAlgorithm.ClusterStream` / `SupportsStreaming` across SQL Server and PostgreSQL.
 *
 * Covers 36 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles (`CL5_Streaming_Operator`, `CL5_Streaming_Viewer`, `CL5_Streaming_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users (Owner, Operator, Viewer, Restricted) + 4 `UserRole` assignments
 * - 2 compatible vectorized `EntityDocument` descriptors + 1 incompatible model descriptor
 * - 12 multi-scale domain vectors across 3 cohorts (encoded as binary float32 & JSON)
 * - 1 `MJ: Cluster Analysis` baseline record + 3 `MJ: Cluster Analysis Clusters` rows
 */

function encodeFloat32Base64(values) {
    return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

export const STREAMING_VECTOR_SOURCE_WORLD = {
    seedRunTag: 'cl5-streaming-vector-source-world-v1',
    companies: [
        {
            ID: '11000007-7120-4001-8001-000000000001',
            Name: 'Vanguard BioCompute Systems (CL5 Seed)',
            Description: 'Multi-million protein embedding streaming corpus tenant.',
            Website: 'https://vanguard-biocompute.example.internal',
        },
        {
            ID: '11000007-7120-4001-8001-000000000002',
            Name: 'Aurora Financial Graph (CL5 Seed)',
            Description: 'Cross-entity fraud and merchant embedding clustering workload.',
            Website: 'https://aurora-fintech.example.internal',
        },
        {
            ID: '11000007-7120-4001-8001-000000000003',
            Name: 'Summit Industrial IoT (CL5 Seed)',
            Description: 'High-volume telemetry vector streaming and cosine normalization.',
            Website: 'https://summit-iot.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000007-7120-4001-8001-000000000001',
            Name: 'CL5_Streaming_Operator',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000007-7120-4001-8001-000000000002',
            Name: 'CL5_Streaming_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000007-7120-4001-8001-000000000003',
            Name: 'CL5_Streaming_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000007-7120-4001-8001-000000000001',
            Name: 'Sonia Patel (CL5 Owner)',
            FirstName: 'Sonia',
            LastName: 'Patel',
            Email: 'cl5.sonia.patel@example.com',
            RoleID: '22000007-7120-4001-8001-000000000001',
        },
        {
            ID: '33000007-7120-4001-8001-000000000002',
            Name: 'Liam OConnor (CL5 Operator)',
            FirstName: 'Liam',
            LastName: 'OConnor',
            Email: 'cl5.liam.oconnor@example.com',
            RoleID: '22000007-7120-4001-8001-000000000001',
        },
        {
            ID: '33000007-7120-4001-8001-000000000003',
            Name: 'Clara Kim (CL5 Viewer)',
            FirstName: 'Clara',
            LastName: 'Kim',
            Email: 'cl5.clara.kim@example.com',
            RoleID: '22000007-7120-4001-8001-000000000002',
        },
        {
            ID: '33000007-7120-4001-8001-000000000004',
            Name: 'Jonas Berg (CL5 Restricted)',
            FirstName: 'Jonas',
            LastName: 'Berg',
            Email: 'cl5.jonas.berg@example.com',
            RoleID: '22000007-7120-4001-8001-000000000003',
        },
    ],
    entityDocuments: [
        {
            ID: '66000007-7120-4001-8001-000000000001',
            Name: 'Companies Embeddings Primary',
            AIModelID: '77000007-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
        {
            ID: '66000007-7120-4001-8001-000000000002',
            Name: 'Companies Embeddings Secondary',
            AIModelID: '77000007-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
        {
            ID: '66000007-7120-4001-8001-000000000003',
            Name: 'Incompatible Model Document',
            AIModelID: '77000007-7120-4001-8001-000000000099',
            AIModel: 'cohere-embed-v3',
        },
    ],
    recordDocuments: [
        {
            ID: '88000007-7120-4001-8001-000000000001',
            RecordID: 'comp-bio-1',
            EntityID: '11000007-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([10.0, 0.2, 0.0, 0.1]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000002',
            RecordID: 'comp-bio-2',
            EntityID: '11000007-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.5, 0.01, 0.0, 0.005]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000003',
            RecordID: 'comp-bio-3',
            EntityID: '11000007-7120-4001-8001-000000000001',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: null,
            VectorJSON: JSON.stringify([8.0, 0.3, -0.1, 0.0]),
        },
        {
            ID: '88000007-7120-4001-8001-000000000004',
            RecordID: 'comp-fin-1',
            EntityID: '11000007-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.1, 12.0, 0.2, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000005',
            RecordID: 'comp-fin-2',
            EntityID: '11000007-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.02, 2.5, 0.04, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000006',
            RecordID: 'comp-fin-3',
            EntityID: '11000007-7120-4001-8001-000000000002',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([-0.1, 9.0, 0.1, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000007',
            RecordID: 'comp-iot-1',
            EntityID: '11000007-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.1, 11.0, 0.2]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000008',
            RecordID: 'comp-iot-2',
            EntityID: '11000007-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.02, 3.0, 0.05]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000009',
            RecordID: 'comp-iot-3',
            EntityID: '11000007-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.1, -0.1, 7.5, 0.1]),
            VectorJSON: null,
        },
        {
            ID: '88000007-7120-4001-8001-000000000010',
            RecordID: 'comp-zero-edge',
            EntityID: '11000007-7120-4001-8001-000000000003',
            Entity: 'MJ: Companies',
            EntityDocumentID: '66000007-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 0.0, 0.0, 0.0]),
            VectorJSON: null,
        },
    ],
    seededAnalysis: {
        ID: '44000007-7120-4001-8001-000000000001',
        Name: 'Streaming Vector Source Baseline Analysis',
        Description: 'Seeded baseline validating keyset AfterKey streaming, L2 normalization, and ClusterStream.',
        UserID: '33000007-7120-4001-8001-000000000001',
        Algorithm: 'KMeans',
        Configuration: JSON.stringify({
            EntityName: 'MJ: Companies',
            EntityDocumentIDs: [
                '66000007-7120-4001-8001-000000000001',
                '66000007-7120-4001-8001-000000000002',
            ],
            Algorithm: 'kmeans',
            K: 3,
            Epsilon: 0.3,
            MinPoints: 3,
            DistanceMetric: 'cosine',
            MaxRecords: 500,
            MaxVectors: 10000,
            Filter: '',
            Dimensions: 2,
            Seed: 42,
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.86,
            ClusterCount: 3,
            ComputationTimeMs: 18,
            RecordCount: 10,
            OutlierCount: 0,
            Seed: 42,
            DriverKey: 'IntegrationStreamingDriver',
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    seededClusters: [
        {
            ID: '55000007-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000007-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'BioCompute Cohort',
            MemberCount: 3,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000007-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000007-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'FinTech Cohort',
            MemberCount: 3,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000007-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000007-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Industrial IoT Cohort',
            MemberCount: 4,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
};

export function countSeededStreamingVectorSourceWorldRecords() {
    return (
        STREAMING_VECTOR_SOURCE_WORLD.companies.length +
        STREAMING_VECTOR_SOURCE_WORLD.roles.length * 2 +
        STREAMING_VECTOR_SOURCE_WORLD.users.length * 2 +
        STREAMING_VECTOR_SOURCE_WORLD.entityDocuments.length +
        STREAMING_VECTOR_SOURCE_WORLD.recordDocuments.length +
        1 +
        STREAMING_VECTOR_SOURCE_WORLD.seededClusters.length
    );
}
