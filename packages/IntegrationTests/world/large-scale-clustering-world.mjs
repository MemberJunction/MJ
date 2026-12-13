/**
 * Deterministic multi-entity domain seed fixtures for verifying sampled UMAP projection
 * (`UmapSampleSize`, `ProjectionSampled`), bounded-memory centroid-nearest representative
 * naming (`BoundedClusterTopMSelector`), streaming Auto-K, and end-to-end persistence
 * across SQL Server and PostgreSQL.
 *
 * Covers 36 realistic domain records spanning:
 * - 3 Organizations (Companies) across FinOps, Security, and Knowledge domains
 * - 3 Roles (`CL7_LargeScale_Operator`, `CL7_LargeScale_Viewer`, `CL7_LargeScale_NoAccess`)
 *   + 6 `EntityPermission` grants on `MJ: Cluster Analysis` & `MJ: Cluster Analysis Clusters`
 * - 4 Users + 4 `UserRole` assignments
 * - 3 vectorized `EntityDocument` descriptors across 3 domain entities
 * - 12 multi-domain seed vectors + 1 seeded `MJ: Cluster Analysis` + 3 cluster rows
 */

function encodeFloat32Base64(values) {
    return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

export const LARGE_SCALE_CLUSTERING_WORLD = {
    seedRunTag: 'cl7-large-scale-clustering-world-v1',
    companies: [
        {
            ID: '11000009-7120-4001-8001-000000000001',
            Name: 'Helios Cloud Infrastructure (CL7 Seed)',
            Description: 'Enterprise cloud infrastructure and FinOps corpus.',
            Website: 'https://helios-cloud.example.internal',
        },
        {
            ID: '11000009-7120-4001-8001-000000000002',
            Name: 'Aegis Security Graph (CL7 Seed)',
            Description: 'Compliance, identity, and security telemetry graph.',
            Website: 'https://aegis-sec.example.internal',
        },
        {
            ID: '11000009-7120-4001-8001-000000000003',
            Name: 'Meridian Knowledge Hub (CL7 Seed)',
            Description: '100K+ knowledge article semantic indexing and clustering.',
            Website: 'https://meridian-kb.example.internal',
        },
    ],
    roles: [
        {
            ID: '22000009-7120-4001-8001-000000000001',
            Name: 'CL7_LargeScale_Operator',
            Description: 'Read, Create, and Update permissions on Cluster Analysis entities.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000009-7120-4001-8001-000000000002',
            Name: 'CL7_LargeScale_Viewer',
            Description: 'Read-only access to Cluster Analysis entities.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000009-7120-4001-8001-000000000003',
            Name: 'CL7_LargeScale_NoAccess',
            Description: 'Zero read/write access for fail-closed RLS verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000009-7120-4001-8001-000000000001',
            Name: 'Elena Vance (CL7 Owner)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'cl7.elena.vance@example.com',
            RoleID: '22000009-7120-4001-8001-000000000001',
        },
        {
            ID: '33000009-7120-4001-8001-000000000002',
            Name: 'Marcus Reid (CL7 Operator)',
            FirstName: 'Marcus',
            LastName: 'Reid',
            Email: 'cl7.marcus.reid@example.com',
            RoleID: '22000009-7120-4001-8001-000000000001',
        },
        {
            ID: '33000009-7120-4001-8001-000000000003',
            Name: 'Priya Nair (CL7 Viewer)',
            FirstName: 'Priya',
            LastName: 'Nair',
            Email: 'cl7.priya.nair@example.com',
            RoleID: '22000009-7120-4001-8001-000000000002',
        },
        {
            ID: '33000009-7120-4001-8001-000000000004',
            Name: 'Devon Brooks (CL7 Restricted)',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'cl7.devon.brooks@example.com',
            RoleID: '22000009-7120-4001-8001-000000000003',
        },
    ],
    entityDocuments: [
        {
            ID: '66000009-7120-4001-8001-000000000001',
            Name: 'Organizations Multi-Domain Embeddings',
            AIModelID: '77000009-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
        {
            ID: '66000009-7120-4001-8001-000000000002',
            Name: 'Contacts Multi-Domain Embeddings',
            AIModelID: '77000009-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
        {
            ID: '66000009-7120-4001-8001-000000000003',
            Name: 'Knowledge Articles Multi-Domain Embeddings',
            AIModelID: '77000009-7120-4001-8001-000000000001',
            AIModel: 'text-embedding-3-small',
        },
    ],
    recordDocuments: [
        {
            ID: '88000009-7120-4001-8001-000000000001',
            RecordID: 'org-finops-1',
            EntityID: '11000009-7120-4001-8001-000000000001',
            Entity: 'MJ: Organizations',
            EntityDocumentID: '66000009-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([1.0, 0.02, 0.0, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000009-7120-4001-8001-000000000002',
            RecordID: 'org-finops-2',
            EntityID: '11000009-7120-4001-8001-000000000001',
            Entity: 'MJ: Organizations',
            EntityDocumentID: '66000009-7120-4001-8001-000000000001',
            VectorBinary: encodeFloat32Base64([0.99, 0.05, 0.0, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000009-7120-4001-8001-000000000003',
            RecordID: 'contact-sec-1',
            EntityID: '11000009-7120-4001-8001-000000000002',
            Entity: 'MJ: Contacts',
            EntityDocumentID: '66000009-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.0, 1.0, 0.02, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000009-7120-4001-8001-000000000004',
            RecordID: 'contact-sec-2',
            EntityID: '11000009-7120-4001-8001-000000000002',
            Entity: 'MJ: Contacts',
            EntityDocumentID: '66000009-7120-4001-8001-000000000002',
            VectorBinary: encodeFloat32Base64([0.02, 0.99, 0.03, 0.0]),
            VectorJSON: null,
        },
        {
            ID: '88000009-7120-4001-8001-000000000005',
            RecordID: 'kb-vec-1',
            EntityID: '11000009-7120-4001-8001-000000000003',
            Entity: 'MJ: Knowledge Articles',
            EntityDocumentID: '66000009-7120-4001-8001-000000000003',
            VectorBinary: encodeFloat32Base64([0.0, 0.01, 1.0, 0.02]),
            VectorJSON: null,
        },
        {
            ID: '88000009-7120-4001-8001-000000000006',
            RecordID: 'kb-vec-2',
            EntityID: '11000009-7120-4001-8001-000000000003',
            Entity: 'MJ: Knowledge Articles',
            EntityDocumentID: '66000009-7120-4001-8001-000000000003',
            VectorBinary: encodeFloat32Base64([0.0, 0.02, 0.98, 0.05]),
            VectorJSON: null,
        },
    ],
    seededAnalysis: {
        ID: '44000009-7120-4001-8001-000000000001',
        Name: 'Large-Scale Sampled Baseline Analysis',
        Description: 'Seeded baseline validating UmapSampleSize, ProjectionSampled, and multi-domain persistence.',
        UserID: '33000009-7120-4001-8001-000000000001',
        Algorithm: 'KMeans',
        Configuration: JSON.stringify({
            EntityName: 'MJ: Knowledge Articles',
            EntityDocumentIDs: [
                '66000009-7120-4001-8001-000000000001',
                '66000009-7120-4001-8001-000000000002',
                '66000009-7120-4001-8001-000000000003',
            ],
            Algorithm: 'kmeans',
            AutoK: true,
            Strategy: 'xmeans',
            DistanceMetric: 'cosine',
            UmapSampleSize: 5000,
            RepresentativeSampleSize: 12,
            Seed: 42,
        }),
        Metrics: JSON.stringify({
            SilhouetteScore: 0.91,
            SilhouetteSampled: true,
            SilhouetteSampleSize: 2500,
            ProjectionSampled: true,
            ProjectionSampleSize: 5000,
            ClusterCount: 3,
            ComputationTimeMs: 420,
            RecordCount: 100000,
            OutlierCount: 0,
            Seed: 42,
            DriverKey: 'RemoteEMeans',
        }),
        ProjectedPoints: JSON.stringify({ Dimensions: 2, Points: [] }),
        Status: 'Complete',
    },
    seededClusters: [
        {
            ID: '55000009-7120-4001-8001-000000000001',
            ClusterAnalysisID: '44000009-7120-4001-8001-000000000001',
            ClusterIndex: 0,
            Label: 'Cloud FinOps Organizations',
            MemberCount: 33334,
            Color: '#5b8def',
            IsUserEdited: false,
        },
        {
            ID: '55000009-7120-4001-8001-000000000002',
            ClusterAnalysisID: '44000009-7120-4001-8001-000000000001',
            ClusterIndex: 1,
            Label: 'Security Contacts',
            MemberCount: 33333,
            Color: '#34d399',
            IsUserEdited: false,
        },
        {
            ID: '55000009-7120-4001-8001-000000000003',
            ClusterAnalysisID: '44000009-7120-4001-8001-000000000001',
            ClusterIndex: 2,
            Label: 'Vector Search Runbooks',
            MemberCount: 33333,
            Color: '#fbbf24',
            IsUserEdited: false,
        },
    ],
};

export function countSeededLargeScaleClusteringWorldRecords() {
    return (
        LARGE_SCALE_CLUSTERING_WORLD.companies.length +
        LARGE_SCALE_CLUSTERING_WORLD.roles.length * 2 +
        LARGE_SCALE_CLUSTERING_WORLD.users.length * 2 +
        LARGE_SCALE_CLUSTERING_WORLD.entityDocuments.length +
        LARGE_SCALE_CLUSTERING_WORLD.recordDocuments.length +
        1 +
        LARGE_SCALE_CLUSTERING_WORLD.seededClusters.length
    );
}
