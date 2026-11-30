/**
 * Deterministic real-world multi-entity domain seed fixtures for LeafSlice R3-B
 * (`D52 Graph-Scoped Lookups, Engine Scope & FindPath Consistency`).
 *
 * Covers 28 realistic domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles + 3 EntityPermission sets
 * - 3 Users + 3 UserRole assignments (Full Analyst, Finance-Only Analyst, Restricted No-Access)
 * - 2 QueryCategories + 3 Approved Queries
 * - 3 Graphs (R3B Finance Canon, R3B Sales Canon, R3B Archived Canon)
 * - 6 GraphConcepts across graphs (exact vs partial, ambiguous partials vs exact, shared name, archived)
 * - 5 GraphEdges (Measures & Describes)
 */

export const CANON_GRAPH_SCOPED_WORLD = {
    seedRunTag: 'r3b-canon-graph-scoped-world-v1',
    companies: [
        {
            ID: '11000004-7301-4001-8001-000000000001',
            Name: 'Apex Financial Group (R3B Seed)',
            Description: 'Institutional revenue accounting and treasury analytics.',
            Website: 'https://apex-fin.example.com',
        },
        {
            ID: '11000004-7301-4001-8001-000000000002',
            Name: 'Horizon Revenue Ops (R3B Seed)',
            Description: 'Enterprise CRM pipeline and booking intelligence.',
            Website: 'https://horizon-revops.example.com',
        },
        {
            ID: '11000004-7301-4001-8001-000000000003',
            Name: 'Meridian Capital Holdings (R3B Seed)',
            Description: 'Multi-entity holding governance and compliance.',
            Website: 'https://meridian-cap.example.com',
        },
    ],
    roles: [
        {
            ID: '22000004-7301-4001-8001-000000000001',
            Name: 'R3B_Canon_Full_Reader',
            Description: 'Read access across Graphs, Graph Concepts, Graph Edges, Queries, and Entities.',
            CanReadGraphs: true,
        },
        {
            ID: '22000004-7301-4001-8001-000000000002',
            Name: 'R3B_Canon_Finance_Only',
            Description: 'Read access limited to Finance Canon graph (Sales Canon hidden by graph access).',
            CanReadGraphs: true,
        },
        {
            ID: '22000004-7301-4001-8001-000000000003',
            Name: 'R3B_Canon_NoAccess',
            Description: 'Zero read permission on MJ: Graphs for fail-closed boundary tests.',
            CanReadGraphs: false,
        },
    ],
    users: [
        {
            ID: '33000004-7301-4001-8001-000000000001',
            Name: 'Elena Ortiz (R3B Full Analyst)',
            FirstName: 'Elena',
            LastName: 'Ortiz',
            Email: 'r3b.elena.ortiz@example.com',
            RoleID: '22000004-7301-4001-8001-000000000001',
        },
        {
            ID: '33000004-7301-4001-8001-000000000002',
            Name: 'Marcus Reed (R3B Finance Only)',
            FirstName: 'Marcus',
            LastName: 'Reed',
            Email: 'r3b.marcus.reed@example.com',
            RoleID: '22000004-7301-4001-8001-000000000002',
        },
        {
            ID: '33000004-7301-4001-8001-000000000003',
            Name: 'Priya Nair (R3B Restricted)',
            FirstName: 'Priya',
            LastName: 'Nair',
            Email: 'r3b.priya.nair@example.com',
            RoleID: '22000004-7301-4001-8001-000000000003',
        },
    ],
    queryCategories: [
        {
            ID: '44000004-7301-4001-8001-000000000001',
            Name: 'R3B Finance Queries',
            Description: 'Finance Canon governed queries.',
        },
        {
            ID: '44000004-7301-4001-8001-000000000002',
            Name: 'R3B Sales Queries',
            Description: 'Sales Canon governed queries.',
        },
    ],
    queries: [
        {
            ID: '55000004-7301-4001-8001-000000000001',
            Name: 'R3B GAAP Revenue Summary',
            Description: 'Recognized GAAP revenue by quarter.',
            CategoryID: '44000004-7301-4001-8001-000000000001',
            SQL: 'SELECT 1000 AS RecognizedRevenue',
            Status: 'Approved',
        },
        {
            ID: '55000004-7301-4001-8001-000000000002',
            Name: 'R3B Sales Pipeline Forecast',
            Description: 'Weighted open pipeline forecast.',
            CategoryID: '44000004-7301-4001-8001-000000000002',
            SQL: 'SELECT 2000 AS OpenPipeline',
            Status: 'Approved',
        },
        {
            ID: '55000004-7301-4001-8001-000000000003',
            Name: 'R3B Finance AR Ledger',
            Description: 'Open receivables aging summary.',
            CategoryID: '44000004-7301-4001-8001-000000000001',
            SQL: 'SELECT 500 AS OpenAR',
            Status: 'Approved',
        },
    ],
    graphs: [
        {
            ID: '66000004-7301-4001-8001-000000000001',
            Name: 'R3B Finance Canon',
            Description: 'Finance governed Canon graph.',
            LoadMode: 'OnDemand',
            Status: 'Active',
        },
        {
            ID: '66000004-7301-4001-8001-000000000002',
            Name: 'R3B Sales Canon',
            Description: 'Sales governed Canon graph.',
            LoadMode: 'OnDemand',
            Status: 'Active',
        },
        {
            ID: '66000004-7301-4001-8001-000000000003',
            Name: 'R3B Archived Canon',
            Description: 'Disabled Canon graph for fail-closed tests.',
            LoadMode: 'OnDemand',
            Status: 'Disabled',
        },
    ],
    concepts: [
        {
            ID: '77000004-7301-4001-8001-000000000001',
            GraphID: '66000004-7301-4001-8001-000000000001',
            Name: 'R3BRevenue',
            Description: 'Finance recognized GAAP revenue',
            Specification: 'ASC 606 recognized revenue',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000002',
            GraphID: '66000004-7301-4001-8001-000000000002',
            Name: 'R3BRevenue Recognition',
            Description: 'Sales contract recognition stage',
            Specification: 'Sales contract recognition policy',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000003',
            GraphID: '66000004-7301-4001-8001-000000000001',
            Name: 'R3BSharedKPI',
            Description: 'Finance gross margin KPI',
            Specification: 'Finance gross margin formula',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000004',
            GraphID: '66000004-7301-4001-8001-000000000002',
            Name: 'R3BSharedKPI',
            Description: 'Sales net retention KPI',
            Specification: 'Sales net retention formula',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000005',
            GraphID: '66000004-7301-4001-8001-000000000001',
            Name: 'R3BOpen AR',
            Description: 'Finance unpaid receivables',
            Specification: 'Invoices past due',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000006',
            GraphID: '66000004-7301-4001-8001-000000000001',
            Name: 'R3BOpen Orders',
            Description: 'Finance unbilled orders',
            Specification: 'Backlog orders',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000007',
            GraphID: '66000004-7301-4001-8001-000000000002',
            Name: 'R3BOpen',
            Description: 'Sales active opportunity state',
            Specification: 'Open CRM stage',
            Status: 'Approved',
        },
        {
            ID: '77000004-7301-4001-8001-000000000008',
            GraphID: '66000004-7301-4001-8001-000000000003',
            Name: 'R3BSharedKPI',
            Description: 'Archived KPI definition',
            Specification: 'Deprecated KPI',
            Status: 'Approved',
        },
    ],
    edges: [
        {
            ID: '88000004-7301-4001-8001-000000000001',
            GraphID: '66000004-7301-4001-8001-000000000001',
            EdgeTypeName: 'Measures',
            SourceEntity: 'MJ: Queries',
            SourceRecordID: '55000004-7301-4001-8001-000000000001',
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: '77000004-7301-4001-8001-000000000001',
            Weight: 0.95,
        },
        {
            ID: '88000004-7301-4001-8001-000000000002',
            GraphID: '66000004-7301-4001-8001-000000000002',
            EdgeTypeName: 'Measures',
            SourceEntity: 'MJ: Queries',
            SourceRecordID: '55000004-7301-4001-8001-000000000002',
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: '77000004-7301-4001-8001-000000000002',
            Weight: 0.95,
        },
        {
            ID: '88000004-7301-4001-8001-000000000003',
            GraphID: '66000004-7301-4001-8001-000000000001',
            EdgeTypeName: 'Measures',
            SourceEntity: 'MJ: Queries',
            SourceRecordID: '55000004-7301-4001-8001-000000000003',
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: '77000004-7301-4001-8001-000000000003',
            Weight: 0.9,
        },
        {
            ID: '88000004-7301-4001-8001-000000000004',
            GraphID: '66000004-7301-4001-8001-000000000002',
            EdgeTypeName: 'Measures',
            SourceEntity: 'MJ: Queries',
            SourceRecordID: '55000004-7301-4001-8001-000000000002',
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: '77000004-7301-4001-8001-000000000004',
            Weight: 0.9,
        },
        {
            ID: '88000004-7301-4001-8001-000000000005',
            GraphID: '66000004-7301-4001-8001-000000000002',
            EdgeTypeName: 'Measures',
            SourceEntity: 'MJ: Queries',
            SourceRecordID: '55000004-7301-4001-8001-000000000002',
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: '77000004-7301-4001-8001-000000000007',
            Weight: 0.9,
        },
    ],
};

export function countSeededCanonGraphWorldRecords() {
    const userRoleAssignments = CANON_GRAPH_SCOPED_WORLD.users.length;
    const entityPermissions = CANON_GRAPH_SCOPED_WORLD.roles.length;
    return (
        CANON_GRAPH_SCOPED_WORLD.companies.length +
        CANON_GRAPH_SCOPED_WORLD.roles.length +
        CANON_GRAPH_SCOPED_WORLD.users.length +
        userRoleAssignments +
        entityPermissions +
        CANON_GRAPH_SCOPED_WORLD.queryCategories.length +
        CANON_GRAPH_SCOPED_WORLD.queries.length +
        CANON_GRAPH_SCOPED_WORLD.graphs.length +
        CANON_GRAPH_SCOPED_WORLD.concepts.length +
        CANON_GRAPH_SCOPED_WORLD.edges.length
    );
}
