/**
 * Deterministic real-world multi-entity domain seed fixtures for Wave 0.2 Canon Metadata
 * dual-DBMS integration checks (SQL Server + PostgreSQL).
 *
 * Covers organizations, roles (UI + test viewer/approver roles), multi-role users,
 * graphs (MJ Canon + new private/team graphs), concepts, content sources & items,
 * AuthoritativeFor edges, and GraphPermission grants across None/Read/Use/Approve levels.
 */
export const CANON_WAVE02_WORLD = {
    seedTag: 'canon-wave02-world-v1',
    company: {
        ID: 'ca020001-7002-4002-8002-000000000001',
        Name: 'Meridian Governance Corp (Canon Wave 0.2 Seed)',
        Description: 'Enterprise fixture organization for Wave 0.2 Canon metadata, D4 permissions, and D30 autonomy checks.',
        Website: 'https://meridian-canon.example.com',
    },
    roles: [
        {
            ID: 'ca020002-7002-4002-8002-000000000001',
            Name: 'Canon_Wave02_Viewer_Role',
            Description: 'Custom viewer role granted Use on Team Graph.',
        },
        {
            ID: 'ca020002-7002-4002-8002-000000000002',
            Name: 'Canon_Wave02_Approver_Role',
            Description: 'Custom approver role granted Approve on Team Graph.',
        },
    ],
    users: {
        uiOnly: {
            ID: 'ca020003-7002-4002-8002-000000000001',
            Name: 'Elena Vance (Wave 0.2 UI User)',
            FirstName: 'Elena',
            LastName: 'Vance',
            Email: 'canon.wave02.elena@example.com',
        },
        uiWithViewerRole: {
            ID: 'ca020003-7002-4002-8002-000000000002',
            Name: 'Marcus Sterling (Wave 0.2 Viewer)',
            FirstName: 'Marcus',
            LastName: 'Sterling',
            Email: 'canon.wave02.marcus@example.com',
        },
        uiWithApproverRole: {
            ID: 'ca020003-7002-4002-8002-000000000003',
            Name: 'Nora Lin (Wave 0.2 Approver)',
            FirstName: 'Nora',
            LastName: 'Lin',
            Email: 'canon.wave02.nora@example.com',
        },
    },
    graphs: {
        privateGraph: {
            ID: 'ca020004-7002-4002-8002-000000000001',
            Name: 'Canon_Wave02_Private_Graph',
            Description: 'Newly created ungranted graph used to prove D4 fail-closed behavior for UI-role users.',
        },
        teamGraph: {
            ID: 'ca020004-7002-4002-8002-000000000002',
            Name: 'Canon_Wave02_Team_Graph',
            Description: 'Newly created team graph used to prove role-based Read/Use/Approve unlocking.',
        },
    },
    graphConcepts: [
        {
            ID: 'ca020005-7002-4002-8002-000000000001',
            GraphID: 'ca020004-7002-4002-8002-000000000001',
            Name: 'Wave02_Revenue_Recognition_Policy',
            Description: 'Policy concept anchored by an AuthoritativeFor content source.',
        },
        {
            ID: 'ca020005-7002-4002-8002-000000000002',
            GraphID: 'ca020004-7002-4002-8002-000000000002',
            Name: 'Wave02_Active_Customer_Metric',
            Description: 'Metric concept anchored by an AuthoritativeFor content item.',
        },
    ],
    contentSource: {
        ID: 'ca020006-7002-4002-8002-000000000001',
        Name: 'Wave02_Corporate_Policy_Handbook',
        Description: 'Authoritative content source fixture for AuthoritativeFor edge endpoint checks.',
        URL: 'https://meridian-canon.example.com/policy-handbook',
    },
    contentItem: {
        ID: 'ca020006-7002-4002-8002-000000000002',
        Name: 'Wave02_Finance_Metric_Spec.md',
        Description: 'Authoritative content item fixture for AuthoritativeFor edge endpoint checks.',
        URL: 'https://meridian-canon.example.com/finance-metric-spec',
    },
    graphEdges: {
        sourceAuthoritativeID: 'ca020008-7002-4002-8002-000000000001',
        itemAuthoritativeID: 'ca020008-7002-4002-8002-000000000002',
    },
    graphPermissions: {
        noneForElenaOnPrivate: 'ca020007-7002-4002-8002-000000000001',
        readForElenaOnPrivate: 'ca020007-7002-4002-8002-000000000002',
        useForViewerRoleOnTeam: 'ca020007-7002-4002-8002-000000000003',
        approveForApproverRoleOnTeam: 'ca020007-7002-4002-8002-000000000004',
    },
};
