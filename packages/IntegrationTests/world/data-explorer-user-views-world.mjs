// @world-module core-mj/data-explorer-user-views
/**
 * Deterministic multi-entity domain seed fixtures for Data Explorer & User Views integration tests.
 *
 * Covers 26 domain records spanning:
 * - 3 Organizations (Companies)
 * - 3 Roles + 3 EntityPermission grants on MJ: Companies
 * - 4 Users (Editor, Analyst, Lead Manager, Restricted Contractor) + 4 UserRole assignments
 * - 4 UserViews across Grid/Cards/Timeline/Shared configurations
 * - 3 UserSettings storing mj.dataExplorer.layout.v1 preferences (navWidth, detailWidth, density)
 * - 2 Bulk-edit batch target Companies representing multi-record TransactionGroup updates
 */

export const DATA_EXPLORER_WORLD = {
    seedRunTag: 'dx-user-views-world-v1',
    layoutSettingKey: 'mj.dataExplorer.layout.v1',
    companies: [
        {
            ID: '11000003-7201-4001-8001-000000000001',
            Name: 'Apex Precision Robotics (DX Seed)',
            Description: 'Industrial robotics manufacturer evaluating inline grid editing.',
            Website: 'https://apex-robotics.example.com',
        },
        {
            ID: '11000003-7201-4001-8001-000000000002',
            Name: 'Boreal Clean Energy (DX Seed)',
            Description: 'Grid-scale storage utility with shared executive portfolio views.',
            Website: 'https://boreal-energy.example.com',
        },
        {
            ID: '11000003-7201-4001-8001-000000000003',
            Name: 'Crestline Medical Systems (DX Seed)',
            Description: 'Diagnostic imaging provider with restricted billing fields.',
            Website: 'https://crestline-med.example.com',
        },
        {
            ID: '11000003-7201-4001-8001-000000000004',
            Name: 'Cobalt Freight Network (DX Batch A)',
            Description: 'Batch edit target row A for TransactionGroup verification.',
            Website: 'https://cobalt-freight.example.com',
        },
        {
            ID: '11000003-7201-4001-8001-000000000005',
            Name: 'Sierra Maritime Corp (DX Batch B)',
            Description: 'Batch edit target row B for TransactionGroup verification.',
            Website: 'https://sierra-maritime.example.com',
        },
    ],
    roles: [
        {
            ID: '22000003-7201-4001-8001-000000000001',
            Name: 'DX_World_Data_Editor',
            Description: 'Read + Create + Update access on MJ: Companies for inline/bulk editing.',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: false,
        },
        {
            ID: '22000003-7201-4001-8001-000000000002',
            Name: 'DX_World_ReadOnly_Analyst',
            Description: 'Read-only access on MJ: Companies; inline/bulk edits must be blocked.',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
        {
            ID: '22000003-7201-4001-8001-000000000003',
            Name: 'DX_World_Restricted_Contractor',
            Description: 'Denied access on MJ: Companies for fail-closed RLS boundary verification.',
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        },
    ],
    users: [
        {
            ID: '33000003-7201-4001-8001-000000000001',
            Name: 'Avery Morales (DX Editor)',
            FirstName: 'Avery',
            LastName: 'Morales',
            Email: 'dx.avery.morales@example.com',
            RoleID: '22000003-7201-4001-8001-000000000001',
        },
        {
            ID: '33000003-7201-4001-8001-000000000002',
            Name: 'Jordan Park (DX Analyst)',
            FirstName: 'Jordan',
            LastName: 'Park',
            Email: 'dx.jordan.park@example.com',
            RoleID: '22000003-7201-4001-8001-000000000002',
        },
        {
            ID: '33000003-7201-4001-8001-000000000003',
            Name: 'Nina Lindqvist (DX Manager)',
            FirstName: 'Nina',
            LastName: 'Lindqvist',
            Email: 'dx.nina.lindqvist@example.com',
            RoleID: '22000003-7201-4001-8001-000000000001',
        },
        {
            ID: '33000003-7201-4001-8001-000000000004',
            Name: 'Rafael Costa (DX Restricted)',
            FirstName: 'Rafael',
            LastName: 'Costa',
            Email: 'dx.rafael.costa@example.com',
            RoleID: '22000003-7201-4001-8001-000000000003',
        },
    ],
    userSettings: [
        {
            ID: '44000003-7201-4001-8001-000000000001',
            UserID: '33000003-7201-4001-8001-000000000001',
            Setting: 'mj.dataExplorer.layout.v1',
            Value: JSON.stringify({
                version: 1,
                navWidth: 312,
                navCollapsed: false,
                detailWidth: 460,
                density: 'compact',
            }),
        },
        {
            ID: '44000003-7201-4001-8001-000000000002',
            UserID: '33000003-7201-4001-8001-000000000002',
            Setting: 'mj.dataExplorer.layout.v1',
            Value: JSON.stringify({
                version: 1,
                navWidth: 280,
                navCollapsed: true,
                detailWidth: 420,
                density: 'spacious',
            }),
        },
        {
            ID: '44000003-7201-4001-8001-000000000003',
            UserID: '33000003-7201-4001-8001-000000000003',
            Setting: 'mj.dataExplorer.layout.v1',
            Value: JSON.stringify({
                version: 1,
                navWidth: 340,
                navCollapsed: false,
                detailWidth: 480,
                density: 'comfortable',
            }),
        },
    ],
    userViewCategories: [
        {
            ID: '77000003-7201-4001-8001-000000000001',
            Name: 'Executive Briefings (DX Seed)',
            Description: 'Shared executive analytics and KPI portfolio views.',
            UserID: '33000003-7201-4001-8001-000000000001',
        },
        {
            ID: '77000003-7201-4001-8001-000000000002',
            Name: 'Pipeline Operations (DX Seed)',
            Description: 'Operational triage Kanban and Chart workspace views.',
            UserID: '33000003-7201-4001-8001-000000000003',
        },
    ],
    resourcePermissions: [
        {
            ID: '88000003-7201-4001-8001-000000000001',
            ResourceRecordID: '55000003-7201-4001-8001-000000000001',
            Type: 'Role',
            RoleID: '22000003-7201-4001-8001-000000000002',
            PermissionLevel: 'View',
            Status: 'Approved',
        },
        {
            ID: '88000003-7201-4001-8001-000000000002',
            ResourceRecordID: '55000003-7201-4001-8001-000000000003',
            Type: 'User',
            UserID: '33000003-7201-4001-8001-000000000002',
            PermissionLevel: 'Edit',
            Status: 'Approved',
        },
    ],
    userViews: [
        {
            ID: '55000003-7201-4001-8001-000000000001',
            UserID: '33000003-7201-4001-8001-000000000001',
            CategoryID: '77000003-7201-4001-8001-000000000001',
            Name: 'Active Strategic Partners (DX Seed)',
            Description: 'Primary Data Explorer grid view ordered by company name.',
            IsShared: true,
            IsDefault: true,
            GridState: JSON.stringify({
                columns: [
                    { field: 'Name', hidden: false, width: 240, pinned: 'left' },
                    { field: 'Description', hidden: false, width: 320 },
                    { field: 'Website', hidden: false, width: 220 },
                ],
                sortSettings: [{ field: 'Name', dir: 'asc' }],
            }),
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [
                    { field: 'Name', operator: 'contains', value: 'Apex' },
                    { list: { listId: '66000003-7201-4001-8001-000000000001' }, quantifier: 'any' },
                ],
            }),
        },
        {
            ID: '55000003-7201-4001-8001-000000000002',
            UserID: '33000003-7201-4001-8001-000000000002',
            Name: 'Analyst Read-Only Card Feed (DX Seed)',
            Description: 'Personal analyst view focused on website metadata.',
            IsShared: false,
            IsDefault: false,
            GridState: JSON.stringify({
                columns: [
                    { field: 'Name', hidden: false, width: 220 },
                    { field: 'Website', hidden: false, width: 240 },
                ],
            }),
            FilterState: JSON.stringify({ logic: 'and', filters: [] }),
        },
        {
            ID: '55000003-7201-4001-8001-000000000003',
            UserID: '33000003-7201-4001-8001-000000000003',
            CategoryID: '77000003-7201-4001-8001-000000000002',
            Name: 'Executive Review Queue (DX Seed)',
            Description: 'Shared view for lead review and multi-row bulk status updates.',
            IsShared: true,
            IsDefault: false,
            GridState: JSON.stringify({
                columns: [
                    { field: 'Name', hidden: false, width: 260 },
                    { field: 'Description', hidden: false, width: 360 },
                ],
            }),
            FilterState: JSON.stringify({ logic: 'and', filters: [] }),
        },
        {
            ID: '55000003-7201-4001-8001-000000000004',
            UserID: '33000003-7201-4001-8001-000000000001',
            Name: 'Private Draft Audits (DX Seed)',
            Description: 'Non-shared private view isolated to Editor user.',
            IsShared: false,
            IsDefault: false,
            GridState: JSON.stringify({
                columns: [{ field: 'Name', hidden: false, width: 200 }],
            }),
            FilterState: JSON.stringify({ logic: 'and', filters: [] }),
        },
    ],
    lists: [
        {
            ID: '66000003-7201-4001-8001-000000000001',
            Name: 'Tier-1 Priority Accounts (DX Seed)',
            EntityID: '10000000-0000-0000-0000-000000000001',
            UserID: '33000003-7201-4001-8001-000000000001',
        },
    ],
    smartFilterPreviewProbes: [
        {
            name: 'valid-public-filter',
            clause: "Name LIKE '%Apex%'",
            shouldPassForAnalyst: true,
        },
        {
            name: 'fls-denied-description-column',
            clause: "Description LIKE '%robotics%'",
            shouldPassForAnalyst: false,
        },
        {
            name: 'stacked-statement-injection',
            clause: "Name = 'Apex'; DROP TABLE __mj.Company",
            shouldPassForAnalyst: false,
        },
    ],
};

export function countSeededDataExplorerWorldRecords() {
    return (
        DATA_EXPLORER_WORLD.companies.length +
        DATA_EXPLORER_WORLD.roles.length +
        DATA_EXPLORER_WORLD.roles.length + // EntityPermission grants
        DATA_EXPLORER_WORLD.users.length +
        DATA_EXPLORER_WORLD.users.length + // UserRole assignments
        DATA_EXPLORER_WORLD.userSettings.length +
        DATA_EXPLORER_WORLD.userViewCategories.length +
        DATA_EXPLORER_WORLD.resourcePermissions.length +
        DATA_EXPLORER_WORLD.userViews.length +
        DATA_EXPLORER_WORLD.lists.length
    );
}
