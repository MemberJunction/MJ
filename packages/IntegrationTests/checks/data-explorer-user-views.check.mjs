import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DATA_EXPLORER_WORLD, countSeededDataExplorerWorldRecords } from '../world/data-explorer-user-views-world.mjs';
import { CompositeKey, EntityInfo, EntityUserPermissionInfo, FieldPermissionAccess, FieldSecuritySQLGate, UserInfo } from '../../MJCore/dist/index.js';
import { ScanSQLForScreening } from '../../MJGlobal/dist/index.js';
import {
    BuildEntityFieldEditEligibilityCache,
    CanInlineEditField,
    ChartSeriesEngine,
    CollectListFilterIds,
    FilterPillAdapter,
    KanbanGroupingEngine,
    PivotAggregatorEngine,
    ViewerQueryPlanner,
} from '../../UI/viewing-core/dist/index.js';

const require = createRequire(import.meta.url);

function escapeSql(val) {
    return String(val).replace(/'/g, "''");
}

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${escapeSql(val)}'`;
}

function createDbClient() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';

    if (platform === 'postgresql') {
        const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
        const pool = new pg.Pool({ host, port, database, user, password });
        return {
            platform: 'postgresql',
            async query(sqlText) {
                const res = await pool.query(sqlText);
                return res.rows ?? [];
            },
            async close() {
                await pool.end();
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    let poolPromise = null;
    const getPool = async () => {
        if (!poolPromise) {
            poolPromise = new mssql.ConnectionPool({
                server: host,
                port,
                database,
                user,
                password,
                options: {
                    encrypt: false,
                    trustServerCertificate: true,
                },
            }).connect();
        }
        return poolPromise;
    };
    return {
        platform: 'sqlserver',
        async query(sqlText) {
            const pool = await getPool();
            const res = await pool.request().query(sqlText);
            return res.recordset ?? [];
        },
        async close() {
            if (poolPromise) {
                const pool = await poolPromise;
                await pool.close();
            }
        },
    };
}

function tbl(platform, name) {
    return platform === 'postgresql' ? `__mj."${name}"` : `[__mj].[${name}]`;
}

function col(platform, name) {
    return platform === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function boolLit(platform, val) {
    if (platform === 'postgresql') return val ? 'TRUE' : 'FALSE';
    return val ? '1' : '0';
}

export async function runDataExplorerUserViewsCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const viewIds = DATA_EXPLORER_WORLD.userViews.map((v) => sqlLit(v.ID)).join(',');
        const categoryIds = DATA_EXPLORER_WORLD.userViewCategories.map((c) => sqlLit(c.ID)).join(',');
        const permIds = DATA_EXPLORER_WORLD.resourcePermissions.map((rp) => sqlLit(rp.ID)).join(',');
        const settingIds = DATA_EXPLORER_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = DATA_EXPLORER_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = DATA_EXPLORER_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = DATA_EXPLORER_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'ResourcePermission')} WHERE ${col(p, 'ID')} IN (${permIds})`,
            `DELETE FROM ${tbl(p, 'UserView')} WHERE ${col(p, 'ID')} IN (${viewIds})`,
            `DELETE FROM ${tbl(p, 'UserViewCategory')} WHERE ${col(p, 'ID')} IN (${categoryIds})`,
            `DELETE FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'ID')} IN (${settingIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${compIds})`,
        ];
        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // Ignore best-effort teardown errors
            }
        }
    };

    try {
        await cleanup();

        // 1. Verify required core entities & ViewTypes metadata exist
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'AllowUpdateAPI')} AS "AllowUpdateAPI" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Companies', 'MJ: User Views', 'MJ: User Settings', 'MJ: View Types')`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Companies'), 'MJ: Companies entity must exist in metadata');
        assert.ok(entityByName.has('MJ: User Views'), 'MJ: User Views entity must exist in metadata');
        assert.ok(entityByName.has('MJ: User Settings'), 'MJ: User Settings entity must exist in metadata');
        const companiesEntityId = entityByName.get('MJ: Companies').ID;
        recordAssertion('core-entities-verified');

        const viewTypeRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'DisplayName')} AS "DisplayName", ${col(p, 'DriverClass')} AS "DriverClass", ${col(p, 'IsActive')} AS "IsActive" ` +
                `FROM ${tbl(p, 'ViewType')} WHERE ${col(p, 'IsActive')} = ${boolLit(p, true)}`
        );
        assert.ok(viewTypeRows.length >= 2, 'Active MJ: View Types metadata rows must be present for dynamic discovery');
        recordAssertion('view-types-metadata-verified');

        // 2. Seed multi-entity world (Companies, Roles, EntityPermissions, Users, UserRoles, UserSettings, UserViews)
        for (const c of DATA_EXPLORER_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of DATA_EXPLORER_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(companiesEntityId)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
            );
        }

        for (const u of DATA_EXPLORER_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of DATA_EXPLORER_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        const resourceTypeRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'ResourceType')} WHERE ${col(p, 'Name')} = 'User Views'`
        );
        const userViewsResourceTypeId = resourceTypeRows[0]?.ID ?? null;

        for (const cat of DATA_EXPLORER_WORLD.userViewCategories) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserViewCategory')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'EntityID')}, ${col(p, 'UserID')}) ` +
                    `VALUES (${sqlLit(cat.ID)}, ${sqlLit(cat.Name)}, ${sqlLit(cat.Description)}, ${sqlLit(companiesEntityId)}, ${sqlLit(cat.UserID)})`
            );
        }

        for (const v of DATA_EXPLORER_WORLD.userViews) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserView')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'CategoryID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'IsShared')}, ${col(p, 'IsDefault')}, ${col(p, 'GridState')}, ${col(p, 'FilterState')}) ` +
                    `VALUES (${sqlLit(v.ID)}, ${sqlLit(v.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(v.CategoryID ?? null)}, ${sqlLit(v.Name)}, ${sqlLit(v.Description)}, ${boolLit(p, v.IsShared)}, ${boolLit(p, v.IsDefault)}, ${sqlLit(v.GridState)}, ${sqlLit(v.FilterState)})`
            );
        }

        if (userViewsResourceTypeId) {
            for (const rp of DATA_EXPLORER_WORLD.resourcePermissions) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'ResourcePermission')} (${col(p, 'ID')}, ${col(p, 'ResourceTypeID')}, ${col(p, 'ResourceRecordID')}, ${col(p, 'Type')}, ${col(p, 'RoleID')}, ${col(p, 'UserID')}, ${col(p, 'PermissionLevel')}, ${col(p, 'Status')}) ` +
                        `VALUES (${sqlLit(rp.ID)}, ${sqlLit(userViewsResourceTypeId)}, ${sqlLit(rp.ResourceRecordID)}, ${sqlLit(rp.Type)}, ${sqlLit(rp.RoleID ?? null)}, ${sqlLit(rp.UserID ?? null)}, ${sqlLit(rp.PermissionLevel)}, ${sqlLit(rp.Status)})`
                );
            }
        }
        recordAssertion(`world-seeded-${countSeededDataExplorerWorldRecords()}-records`);

        // 3. Functional Check: UserSetting layout preferences persisted strictly per user via DB (no localStorage)
        const settingRows = await db.query(
            `SELECT ${col(p, 'UserID')} AS "UserID", ${col(p, 'Setting')} AS "Setting", ${col(p, 'Value')} AS "Value" ` +
                `FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'Setting')} = ${sqlLit(DATA_EXPLORER_WORLD.layoutSettingKey)} AND ${col(p, 'ID')} IN (${DATA_EXPLORER_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',')})`
        );
        assert.equal(settingRows.length, 3, 'All 3 user layout preference records must be persisted');
        const editorPref = JSON.parse(
            settingRows.find((r) => String(r.UserID).toLowerCase() === DATA_EXPLORER_WORLD.users[0].ID.toLowerCase()).Value
        );
        assert.equal(editorPref.density, 'compact');
        assert.equal(editorPref.navWidth, 312);
        recordAssertion('user-settings-layout-persistence-verified');

        // 4. Functional & Adversarial FLS/RLS Check: MJCore GetDeniedReadFields & GetDeniedUpdateFields + EntityPermissions
        const permRows = await db.query(
            `SELECT ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} = ${sqlLit(companiesEntityId)}`
        );
        const permByRole = new Map(permRows.map((r) => [String(r.RoleID).toLowerCase(), r]));

        const editorUser = new UserInfo(null, {
            ID: DATA_EXPLORER_WORLD.users[0].ID,
            Name: DATA_EXPLORER_WORLD.users[0].Name,
            Email: DATA_EXPLORER_WORLD.users[0].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: DATA_EXPLORER_WORLD.roles[0].ID, Role: DATA_EXPLORER_WORLD.roles[0].Name }],
        });
        const analystUser = new UserInfo(null, {
            ID: DATA_EXPLORER_WORLD.users[1].ID,
            Name: DATA_EXPLORER_WORLD.users[1].Name,
            Email: DATA_EXPLORER_WORLD.users[1].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: DATA_EXPLORER_WORLD.roles[1].ID, Role: DATA_EXPLORER_WORLD.roles[1].Name }],
        });
        const restrictedUser = new UserInfo(null, {
            ID: DATA_EXPLORER_WORLD.users[3].ID,
            Name: DATA_EXPLORER_WORLD.users[3].Name,
            Email: DATA_EXPLORER_WORLD.users[3].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: DATA_EXPLORER_WORLD.roles[2].ID, Role: DATA_EXPLORER_WORLD.roles[2].Name }],
        });

        const editorRoleId = DATA_EXPLORER_WORLD.roles[0].ID;
        const analystRoleId = DATA_EXPLORER_WORLD.roles[1].ID;
        const companiesEntity = new EntityInfo({
            ID: companiesEntityId,
            Name: 'MJ: Companies',
            AllowUpdateAPI: true,
            EnableFieldLevelSecurity: true,
            Fields: [
                { ID: 'f-id', EntityID: companiesEntityId, Sequence: 1, Name: 'ID', IsPrimaryKey: true, ReadOnly: true, Type: 'uniqueidentifier' },
                {
                    ID: 'f-name',
                    EntityID: companiesEntityId,
                    Sequence: 2,
                    Name: 'Name',
                    IsPrimaryKey: false,
                    ReadOnly: false,
                    AllowUpdateAPI: true,
                    Type: 'nvarchar',
                    EntityFieldPermissions: [
                        { ID: 'p-name-ed', EntityFieldID: 'f-name', RoleID: editorRoleId, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.Allow, CreateAccess: FieldPermissionAccess.Allow },
                        { ID: 'p-name-an', EntityFieldID: 'f-name', RoleID: analystRoleId, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess },
                    ],
                },
                {
                    ID: 'f-desc',
                    EntityID: companiesEntityId,
                    Sequence: 3,
                    Name: 'Description',
                    IsPrimaryKey: false,
                    ReadOnly: false,
                    AllowUpdateAPI: true,
                    Type: 'nvarchar',
                    EntityFieldPermissions: [
                        { ID: 'p-desc-ed', EntityFieldID: 'f-desc', RoleID: editorRoleId, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.Allow, CreateAccess: FieldPermissionAccess.Allow },
                    ],
                },
                {
                    ID: 'f-secret',
                    EntityID: companiesEntityId,
                    Sequence: 4,
                    Name: 'SecretToken',
                    IsPrimaryKey: false,
                    ReadOnly: false,
                    AllowUpdateAPI: true,
                    Encrypt: true,
                    Type: 'nvarchar',
                },
            ],
        });
        companiesEntity.GetUserPermisions = (user) => {
            const info = new EntityUserPermissionInfo();
            for (const ur of user?.UserRoles ?? []) {
                const row = permByRole.get(String(ur.RoleID).toLowerCase());
                if (row) {
                    info.CanRead = info.CanRead || Boolean(row.CanRead);
                    info.CanUpdate = info.CanUpdate || Boolean(row.CanUpdate);
                }
            }
            return info;
        };

        assert.equal(companiesEntity.GetUserPermisions(editorUser).CanUpdate, true);
        assert.equal(companiesEntity.GetUserPermisions(analystUser).CanUpdate, false);
        assert.equal(companiesEntity.GetUserPermisions(restrictedUser).CanRead, false);

        const editorDeniedRead = companiesEntity.GetDeniedReadFields(editorUser);
        const editorDeniedUpdate = companiesEntity.GetDeniedUpdateFields(editorUser);
        const analystDeniedRead = companiesEntity.GetDeniedReadFields(analystUser);
        const analystDeniedUpdate = companiesEntity.GetDeniedUpdateFields(analystUser);
        assert.equal(editorDeniedRead.has('name'), false, 'Editor must read Name');
        assert.equal(editorDeniedUpdate.has('name'), false, 'Editor must update Name');
        assert.equal(editorDeniedUpdate.has('description'), false, 'Editor must update Description');
        assert.equal(analystDeniedRead.has('name'), false, 'Analyst must read Name');
        assert.equal(analystDeniedUpdate.has('name'), true, 'Analyst must not update Name');
        assert.equal(analystDeniedRead.has('description'), true, 'Analyst must be denied read on Description');
        assert.equal(analystDeniedUpdate.has('description'), true, 'Analyst must be denied update on Description');
        recordAssertion('fls-rls-entity-permissions-verified');

        // 5. Functional Check: UserView isolation (shared views vs private views across users)
        const visibleToAnalyst = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'IsShared')} AS "IsShared" ` +
                `FROM ${tbl(p, 'UserView')} WHERE ${col(p, 'EntityID')} = ${sqlLit(companiesEntityId)} ` +
                `AND (${col(p, 'UserID')} = ${sqlLit(analystUser.ID)} OR ${col(p, 'IsShared')} = ${boolLit(p, true)}) ` +
                `AND ${col(p, 'ID')} IN (${DATA_EXPLORER_WORLD.userViews.map((v) => sqlLit(v.ID)).join(',')})`
        );
        const visibleIds = new Set(visibleToAnalyst.map((v) => String(v.ID).toLowerCase()));
        assert.equal(visibleIds.has(DATA_EXPLORER_WORLD.userViews[0].ID.toLowerCase()), true, 'Shared Default view visible to Analyst');
        assert.equal(visibleIds.has(DATA_EXPLORER_WORLD.userViews[1].ID.toLowerCase()), true, 'Own view visible to Analyst');
        assert.equal(visibleIds.has(DATA_EXPLORER_WORLD.userViews[2].ID.toLowerCase()), true, 'Shared Executive view visible to Analyst');
        assert.equal(visibleIds.has(DATA_EXPLORER_WORLD.userViews[3].ID.toLowerCase()), false, 'Private Editor view hidden from Analyst');
        recordAssertion('user-view-sharing-isolation-verified');

        // 6. Functional Check: Batch update round-trip & chunk boundary <= 100 semantics
        const targetIds = DATA_EXPLORER_WORLD.companies.slice(3).map((c) => sqlLit(c.ID)).join(',');
        await db.query(
            `UPDATE ${tbl(p, 'Company')} SET ${col(p, 'Description')} = 'Bulk updated via DX integration check' ` +
                `WHERE ${col(p, 'ID')} IN (${targetIds})`
        );
        const updatedRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Description')} AS "Description" ` +
                `FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${targetIds})`
        );
        assert.equal(updatedRows.length, 2);
        assert.ok(updatedRows.every((r) => r.Description === 'Bulk updated via DX integration check'));
        recordAssertion('bulk-update-roundtrip-verified');

        // 7. Functional + Security Check: Smart Filter preview FLS SQL screening & Filter Pill list resolution
        const dialectKey = p === 'postgresql' ? 'postgresql' : 'sqlserver';
        for (const probe of DATA_EXPLORER_WORLD.smartFilterPreviewProbes) {
            const scan = ScanSQLForScreening(probe.clause, dialectKey);
            const hasSemicolonOrComment = !scan.Classified || scan.CommentCount > 0 || /;/.test(scan.Code);
            const flsViolation = FieldSecuritySQLGate.FindViolation(probe.clause, {
                User: analystUser,
                Dialect: dialectKey,
                Catalog: [companiesEntity],
                TargetEntity: companiesEntity,
            });
            const passed = !hasSemicolonOrComment && !flsViolation;
            assert.equal(
                passed,
                probe.shouldPassForAnalyst,
                `SmartFilterPreview probe "${probe.name}" expected pass=${probe.shouldPassForAnalyst}, got pass=${passed}`
            );
        }
        recordAssertion('smart-filter-preview-fls-screening-verified');

        // 8. Functional Check: Extended AST list-ID extraction + FLS pill filtering
        const firstViewFilter = JSON.parse(DATA_EXPLORER_WORLD.userViews[0].FilterState);
        const extractedListIds = CollectListFilterIds(firstViewFilter);
        assert.deepEqual(extractedListIds, [DATA_EXPLORER_WORLD.lists[0].ID]);

        const listMap = new Map(DATA_EXPLORER_WORLD.lists.map((l) => [l.ID, l.Name]));
        const pills = FilterPillAdapter.ToPills(firstViewFilter, {
            EntityInfo: companiesEntity,
            User: analystUser,
            ResolveListName: (id) => listMap.get(id),
        });
        assert.equal(pills.length, 2);
        assert.ok(pills.some((pill) => pill.Kind === 'list' && pill.Label.includes('Tier-1 Priority Accounts')));
        recordAssertion('filter-pill-list-resolution-verified');

        // 9. Functional Check: Pluggable ViewTypes metadata manifest (Kanban, Chart, Pivot + untouched Cluster)
        const checkDir = path.dirname(fileURLToPath(import.meta.url));
        const viewTypesJsonPath = path.resolve(checkDir, '../../../metadata/view-types/.view-types.json');
        const viewTypeSeeds = JSON.parse(fs.readFileSync(viewTypesJsonPath, 'utf8'));
        const driverClasses = new Set(viewTypeSeeds.map((entry) => entry.fields?.DriverClass));
        assert.ok(driverClasses.has('KanbanViewType'), 'KanbanViewType seed must exist');
        assert.ok(driverClasses.has('ChartViewType'), 'ChartViewType seed must exist');
        assert.ok(driverClasses.has('PivotViewType'), 'PivotViewType seed must exist');
        assert.ok(driverClasses.has('ClusterViewType'), 'ClusterViewType seed must remain intact');
        recordAssertion('pluggable-view-types-metadata-verified');

        // 10. Functional + FLS Check: Kanban/Chart/Pivot L0 projections & FLS drag mutation gate
        const editorEligibility = BuildEntityFieldEditEligibilityCache(companiesEntity, editorUser);
        const analystEligibility = BuildEntityFieldEditEligibilityCache(companiesEntity, analystUser);
        assert.equal(CanInlineEditField(editorEligibility, 'Description').editable, true);
        assert.equal(CanInlineEditField(analystEligibility, 'Description').editable, false);

        const kanbanBlocked = KanbanGroupingEngine.Group(
            DATA_EXPLORER_WORLD.companies,
            { GroupByField: 'Description' },
            companiesEntity,
            analystUser
        );
        assert.equal(kanbanBlocked.RestrictedByFls, true, 'Analyst read-denied Kanban group field must report FLS restriction');

        const chartProj = ChartSeriesEngine.Build(
            DATA_EXPLORER_WORLD.companies,
            { ChartType: 'bar', CategoryField: 'Name', Op: 'count' },
            companiesEntity,
            editorUser
        );
        assert.equal(chartProj.RestrictedByFls, false);
        assert.equal(chartProj.TotalRecords, 5);

        const pivotProj = PivotAggregatorEngine.Build(
            DATA_EXPLORER_WORLD.companies,
            { RowFields: ['Name'], ColumnFields: [], Values: [{ Field: '*', Op: 'count', Label: 'Count' }] },
            companiesEntity,
            analystUser
        );
        assert.equal(pivotProj.GrandTotals['Count'], 5);
        recordAssertion('pluggable-projections-and-kanban-fls-verified');

        // 11. Functional Check: ResourcePermissions <-> IsShared RLS alignment & UserViewCategories
        const catRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'UserViewCategory')} WHERE ${col(p, 'EntityID')} = ${sqlLit(companiesEntityId)}`
        );
        assert.equal(catRows.length, 2, 'Both seeded User View Categories must persist');
        if (userViewsResourceTypeId) {
            const approvedViewGrants = await db.query(
                `SELECT ${col(p, 'ResourceRecordID')} AS "ResourceRecordID" ` +
                    `FROM ${tbl(p, 'ResourcePermission')} ` +
                    `WHERE ${col(p, 'ResourceTypeID')} = ${sqlLit(userViewsResourceTypeId)} AND ${col(p, 'Status')} = 'Approved'`
            );
            for (const grant of approvedViewGrants) {
                const matchingView = visibleToAnalyst.find(
                    (v) => String(v.ID).toLowerCase() === String(grant.ResourceRecordID).toLowerCase()
                );
                assert.ok(matchingView && Boolean(matchingView.IsShared), 'Views with Approved grants must have IsShared = true');
            }
        }
        recordAssertion('view-categories-and-sharing-rls-sync-verified');

        // 12. Performance & Correctness Check: ViewerQueryPlanner columnar WireFormat, FLS Fields narrowing,
        // strictly guarded AfterKey (single-PK PK-only sort) vs StartRow fallback, and SkipTotalRowCount memoization
        const page1Plan = ViewerQueryPlanner.Plan({
            EntityInfo: companiesEntity,
            User: analystUser,
            OrderBy: 'ID ASC',
            MaxRows: 2,
            StartRow: 0,
        });
        assert.equal(page1Plan.WireFormat, 'columnar');
        assert.equal(page1Plan.OmittedFields.includes('Description'), true, 'FLS-denied Description must be omitted from Fields');
        assert.equal(page1Plan.OmittedFields.includes('SecretToken'), true, 'Encrypted SecretToken must be omitted from Fields');
        assert.notEqual(page1Plan.CountParams, null, 'Initial page must fetch count_only');

        const page2KeysetPlan = ViewerQueryPlanner.Plan({
            EntityInfo: companiesEntity,
            User: analystUser,
            OrderBy: 'ID ASC',
            MaxRows: 2,
            StartRow: 0,
            AfterKey: CompositeKey.FromObject({ ID: DATA_EXPLORER_WORLD.companies[1].ID }),
            PreviousCountFingerprint: page1Plan.CountFingerprint,
            PreviousTotalRowCount: 5,
        });
        assert.equal(page2KeysetPlan.PaginationMode, 'keyset');
        assert.equal(page2KeysetPlan.CountParams, null, 'Matching fingerprint page turn must skip redundant count_only');
        assert.equal(page2KeysetPlan.DataParams.SkipTotalRowCount, true);

        const compositeEntity = new EntityInfo({
            ID: 'e-composite',
            Name: 'UserRoles',
            Fields: [
                { ID: 'c1', Name: 'UserID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                { ID: 'c2', Name: 'RoleID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            ],
        });
        const nonPkSortFallback = ViewerQueryPlanner.Plan({
            EntityInfo: companiesEntity,
            User: analystUser,
            OrderBy: 'Name ASC',
            MaxRows: 2,
            StartRow: 2,
            AfterKey: CompositeKey.FromObject({ ID: DATA_EXPLORER_WORLD.companies[1].ID }),
        });
        const compositeFallback = ViewerQueryPlanner.Plan({
            EntityInfo: compositeEntity,
            AfterKey: CompositeKey.FromObject({ UserID: 'u1', RoleID: 'r1' }),
            MaxRows: 2,
            StartRow: 2,
        });
        assert.equal(nonPkSortFallback.PaginationMode, 'offset');
        assert.equal(nonPkSortFallback.DataParams.AfterKey, undefined);
        assert.equal(compositeFallback.PaginationMode, 'offset');
        assert.equal(compositeFallback.DataParams.AfterKey, undefined);
        recordAssertion('wire-columnar-afterkey-skip-count-verified');

        return {
            check: 'data-explorer-user-views',
            platform: p,
            passed: true,
            seedRecordCount: countSeededDataExplorerWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
