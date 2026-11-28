/**
 * Deterministic real-world multi-entity domain seed fixtures for Wave 0b Slice 0.7
 * (Get Graph Context gap alerts -> MJ: Audit Logs) dual-DBMS integration checks.
 *
 * Covers organization, roles (Analyst + Canon Steward), users with role grants,
 * a dedicated Canon graph with GraphPermission grants, and approved GraphConcepts
 * supporting exact match (SUCCESS), ambiguous tie (AMBIGUOUS_CONCEPT), and
 * miss (NO_MATCH) retrieval paths.
 */
export const CANON_WAVE0B_GAP_ALERTS_WORLD = {
    seedTag: 'canon-wave0b-gap-alerts-v1',
    auditLogTypeIDs: {
        noMatch: 'F2E5EE87-3E3D-457C-A2EB-C9A6F1159FAE',
        ambiguousConcept: '92ECF642-462D-4795-B38E-73645C92F77E',
    },
    auditLogTypeNames: {
        noMatch: 'Graph Context No Match',
        ambiguousConcept: 'Graph Context Ambiguous Concept',
    },
    company: {
        ID: 'ca0b0001-7002-4007-8007-000000000001',
        Name: 'Meridian Canon Analytics Corp (Slice 0.7 Seed)',
        Description: 'Enterprise fixture organization for Wave 0b Slice 0.7 Canon gap alert integration verification.',
        Website: 'https://meridian-gap-alerts.example.com',
    },
    roles: {
        analyst: {
            ID: 'ca0b0002-7002-4007-8007-000000000001',
            Name: 'Canon_GapAlert_Analyst_Role',
            Description: 'Analyst role granted Use on the Wave 0b gap alert test graph (no direct AuditLog write access).',
        },
        steward: {
            ID: 'ca0b0002-7002-4007-8007-000000000002',
            Name: 'Canon_GapAlert_Steward_Role',
            Description: 'Canon steward role granted Read on MJ: Audit Logs and Approve on the Wave 0b gap alert test graph.',
        },
    },
    entityPermissions: {
        stewardReadAuditLogs: 'ca0b0008-7002-4007-8007-000000000001',
        analystReadGraphs: 'ca0b0008-7002-4007-8007-000000000002',
        analystReadConcepts: 'ca0b0008-7002-4007-8007-000000000003',
        analystReadEdges: 'ca0b0008-7002-4007-8007-000000000004',
    },
    users: {
        analyst: {
            ID: 'ca0b0003-7002-4007-8007-000000000001',
            Name: 'Aria Chen (Slice 0.7 Analyst)',
            FirstName: 'Aria',
            LastName: 'Chen',
            Email: 'canon.slice07.aria@example.com',
        },
        steward: {
            ID: 'ca0b0003-7002-4007-8007-000000000002',
            Name: 'Devon Brooks (Slice 0.7 Steward)',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'canon.slice07.devon@example.com',
        },
    },
    graph: {
        ID: 'ca0b0004-7002-4007-8007-000000000001',
        Name: 'Canon_Wave0b_GapAlerts_Graph',
        Description: 'Dedicated Canon graph for testing Get Graph Context NO_MATCH, AMBIGUOUS_CONCEPT, and SUCCESS gap alert logging.',
    },
    graphPermissions: {
        analystUse: 'ca0b0005-7002-4007-8007-000000000001',
        stewardApprove: 'ca0b0005-7002-4007-8007-000000000002',
    },
    graphConcepts: [
        {
            ID: 'ca0b0006-7002-4007-8007-000000000001',
            Name: 'Open Receivables',
            Description: 'All unpaid customer invoices past issue date.',
            Status: 'Approved',
        },
        {
            ID: 'ca0b0006-7002-4007-8007-000000000002',
            Name: 'Quarterly Renewal Rate',
            Description: 'Percentage of expiring contracts renewed within a fiscal quarter.',
            Status: 'Approved',
        },
        {
            ID: 'ca0b0006-7002-4007-8007-000000000003',
            Name: 'Quarterly Churn Rate',
            Description: 'Percentage of recurring revenue lost within a fiscal quarter.',
            Status: 'Approved',
        },
    ],
    questions: {
        noMatch: 'What is Phantom Royalty Velocity?',
        ambiguous: 'Quarterly',
        matched: 'Open Receivables',
    },
};
