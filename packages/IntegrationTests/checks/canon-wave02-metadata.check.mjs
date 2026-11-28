import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CANON_WAVE02_WORLD } from '../world/canon-wave02-world.mjs';
import {
    EntityInfo,
    EntityPermissionType,
    Metadata,
    PermissionProviderBase,
    RowLevelSecurityFilterInfo,
    RunView,
    UserInfo,
} from '../../MJCore/dist/index.js';
import {
    GraphEdgeEndpointAllows,
    LoadPermissionProviders,
} from '../../MJCoreEntities/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${String(val).replace(/'/g, "''")}'`;
}

function createDbClient() {
    const preDotenv = {
        DB_HOST: process.env.DB_HOST,
        DB_PORT: process.env.DB_PORT,
        DB_DATABASE: process.env.DB_DATABASE,
        DB_USERNAME: process.env.DB_USERNAME,
        DB_PASSWORD: process.env.DB_PASSWORD,
    };
    require(path.join(REPO_ROOT, 'packages/MJCLI/node_modules/dotenv')).config({
        path: path.join(REPO_ROOT, '.env'),
        quiet: true,
    });

    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    if (platform === 'postgresql') {
        const pg = require(path.join(REPO_ROOT, 'packages/PostgreSQLDataProvider/node_modules/pg'));
        const host = process.env.PG_HOST ?? preDotenv.DB_HOST ?? 'localhost';
        const port = Number(process.env.PG_PORT ?? preDotenv.DB_PORT ?? 5432);
        const database = process.env.PG_DATABASE ?? preDotenv.DB_DATABASE ?? 'mj_sf_canon_pg';
        const user = process.env.PG_USERNAME ?? preDotenv.DB_USERNAME ?? 'mj_admin';
        const password = process.env.PG_PASSWORD ?? preDotenv.DB_PASSWORD ?? '';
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

    const mjConfig = require(path.join(REPO_ROOT, 'mj.config.cjs'));
    const mssql = require(path.join(REPO_ROOT, 'packages/SQLServerDataProvider/node_modules/mssql'));
    const host = mjConfig.dbHost ?? process.env.DB_HOST ?? 'localhost';
    const port = Number(mjConfig.dbPort ?? process.env.DB_PORT ?? 1433);
    const database = process.env.DB_DATABASE ?? mjConfig.dbDatabase ?? 'MJ_SF_Canon_20261128';
    const user = process.env.DB_USERNAME ?? mjConfig.dbUsername;
    const password = process.env.DB_PASSWORD ?? mjConfig.dbPassword;

    let poolPromise = null;
    const getPool = async () => {
        if (!poolPromise) {
            poolPromise = new mssql.ConnectionPool({
                server: host,
                port,
                database,
                user,
                password,
                options: { encrypt: false, trustServerCertificate: true },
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

function tbl(p, name) {
    return p === 'postgresql' ? `__mj."${name}"` : `[__mj].[${name}]`;
}

function col(p, name) {
    return p === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function boolLit(p, val) {
    return p === 'postgresql' ? (val ? 'TRUE' : 'FALSE') : (val ? '1' : '0');
}

function quoteFilterIdentifiers(p, filter) {
    if (!filter) return '';
    if (p !== 'postgresql') return filter;
    return filter.replace(
        /\b(ID|Name|GraphID|UserID|RoleID|ApplicationID|EdgeTypeID|PermissionLevel)\b(?=\s*(=|IN\b|IS\b))/g,
        (_m, ident) => `"${ident}"`
    );
}

const ENTITY_VIEW_MAP = {
    'MJ: Graphs': 'vwGraphs',
    'MJ: Graph Types': 'vwGraphTypes',
    'MJ: Graph Concept Types': 'vwGraphConceptTypes',
    'MJ: Graph Authority Tiers': 'vwGraphAuthorityTiers',
    'MJ: Graph Edge Types': 'vwGraphEdgeTypes',
    'MJ: Graph Edge Type Endpoints': 'vwGraphEdgeTypeEndpoints',
    'MJ: Graph Permissions': 'vwGraphPermissions',
    'MJ: Permission Domains': 'vwPermissionDomains',
    'MJ: Application Settings': 'vwApplicationSettings',
    'MJ: Applications': 'vwApplications',
};

export async function runCanonWave02MetadataCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const w = CANON_WAVE02_WORLD;
    const assertions = [];
    const recordAssertion = (label) => assertions.push(label);

    const cleanup = async () => {
        const edgeIds = Object.values(w.graphEdges).map(sqlLit).join(',');
        const permIds = Object.values(w.graphPermissions).map(sqlLit).join(',');
        const conceptIds = w.graphConcepts.map((c) => sqlLit(c.ID)).join(',');
        const graphIds = [w.graphs.privateGraph.ID, w.graphs.teamGraph.ID].map(sqlLit).join(',');
        const userIds = Object.values(w.users).map((u) => sqlLit(u.ID)).join(',');
        const roleIds = w.roles.map((r) => sqlLit(r.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'GraphEdge')} WHERE ${col(p, 'ID')} IN (${edgeIds})`,
            `DELETE FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'ID')} IN (${conceptIds})`,
            `DELETE FROM ${tbl(p, 'GraphPermission')} WHERE ${col(p, 'ID')} IN (${permIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'ContentItem')} WHERE ${col(p, 'ID')} = ${sqlLit(w.contentItem.ID)}`,
            `DELETE FROM ${tbl(p, 'ContentSource')} WHERE ${col(p, 'ID')} = ${sqlLit(w.contentSource.ID)}`,
            `DELETE FROM ${tbl(p, 'Graph')} WHERE ${col(p, 'ID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} = ${sqlLit(w.company.ID)}`,
        ];
        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // ignore cleanup on non-existent rows
            }
        }
    };

    const origRunViewProvider = RunView.Provider;
    const origMetadataProvider = Metadata.Provider;

    try {
        await cleanup();

        // 1. Load real entity, entity-permission, RLS filter, and role metadata from DB
        const entityNames = Object.keys(ENTITY_VIEW_MAP);
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'SchemaName')} AS "SchemaName", ${col(p, 'BaseTable')} AS "BaseTable", ${col(p, 'BaseView')} AS "BaseView" FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN (${entityNames.map(sqlLit).join(',')})`
        );
        const entityIds = entityRows.map((e) => e.ID);
        const permRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'Type')} AS "Type", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate", ${col(p, 'CanDelete')} AS "CanDelete", ${col(p, 'ReadRLSFilterID')} AS "ReadRLSFilterID", ${col(p, 'CreateRLSFilterID')} AS "CreateRLSFilterID", ${col(p, 'UpdateRLSFilterID')} AS "UpdateRLSFilterID", ${col(p, 'DeleteRLSFilterID')} AS "DeleteRLSFilterID" FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${entityIds.map(sqlLit).join(',')})`
        );
        const rlsRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'Description')} AS "Description", ${col(p, 'FilterText')} AS "FilterText", ${col(p, 'PlatformVariants')} AS "PlatformVariants" FROM ${tbl(p, 'RowLevelSecurityFilter')}`
        );
        const roleRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Role')}`
        );

        const rlsFilters = rlsRows.map((r) => new RowLevelSecurityFilterInfo(r));
        const permsByEntity = new Map();
        for (const pr of permRows) {
            const k = String(pr.EntityID).toLowerCase();
            if (!permsByEntity.has(k)) permsByEntity.set(k, []);
            permsByEntity.get(k).push(pr);
        }

        const liveProvider = {
            PlatformKey: p,
            RowLevelSecurityFilters: rlsFilters,
            Roles: roleRows,
            Entities: [],
            EntityByName(name) {
                return this.Entities.find((e) => e.Name.toLowerCase() === String(name).toLowerCase());
            },
            async RunView(params, contextUser) {
                const entityInfo = this.EntityByName(params.EntityName);
                const viewName = entityInfo?.BaseView ?? ENTITY_VIEW_MAP[params.EntityName];
                assert.ok(viewName, `Unknown entity in RunView: ${params.EntityName}`);

                const clauses = [];
                if (contextUser && entityInfo) {
                    const userPerms = entityInfo.GetUserPermisions(contextUser);
                    if (!userPerms.CanRead) {
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: '' };
                    }
                    const rlsClause = entityInfo.GetEffectiveRowFilterWhereClause(
                        contextUser,
                        EntityPermissionType.Read,
                        '',
                        undefined,
                        p
                    );
                    if (rlsClause) {
                        clauses.push(`(${rlsClause})`);
                    }
                }
                if (params.ExtraFilter && params.ExtraFilter.trim().length > 0) {
                    clauses.push(`(${quoteFilterIdentifiers(p, params.ExtraFilter)})`);
                }

                const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
                const fieldsSql =
                    Array.isArray(params.Fields) && params.Fields.length > 0
                        ? params.Fields.map((f) => `${col(p, f)} AS "${f}"`).join(', ')
                        : '*';
                const rows = await db.query(`SELECT ${fieldsSql} FROM ${tbl(p, viewName)} ${whereSql}`);
                return {
                    Success: true,
                    Results: rows,
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
        };

        liveProvider.Entities = entityRows.map(
            (er) =>
                new EntityInfo(
                    {
                        ...er,
                        Permissions: permsByEntity.get(String(er.ID).toLowerCase()) ?? [],
                        Fields: [],
                    },
                    liveProvider
                )
        );

        Metadata.Provider = liveProvider;
        RunView.Provider = liveProvider;

        const rv = new RunView();

        // 2. AC-2.1: AuthoritativeFor edge type + Content Sources / Content Items -> Graph Concepts endpoints
        const edgeTypeRes = await rv.RunView({
            EntityName: 'MJ: Graph Edge Types',
            ExtraFilter: "Name='AuthoritativeFor'",
            ResultType: 'simple',
        });
        assert.equal(edgeTypeRes.Success, true);
        assert.equal(edgeTypeRes.Results.length, 1, 'AuthoritativeFor edge type must be seeded');
        const authEdgeType = edgeTypeRes.Results[0];
        assert.equal(Boolean(authEdgeType.IsDirected), true);
        assert.equal(Boolean(authEdgeType.AllowStored), true);
        assert.equal(authEdgeType.GraphID, null);

        const endpointsRes = await rv.RunView({
            EntityName: 'MJ: Graph Edge Type Endpoints',
            ExtraFilter: `EdgeTypeID='${authEdgeType.ID}'`,
            ResultType: 'simple',
        });
        assert.equal(endpointsRes.Success, true);
        assert.equal(endpointsRes.Results.length, 3, 'AuthoritativeFor must have 3 endpoint rows');

        const contentMetaRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Content Sources', 'MJ: Content Items', 'MJ: Graph Concepts')`
        );
        const metaIdByName = new Map(contentMetaRows.map((r) => [r.Name, r.ID]));
        const contentSourcesEntityId = metaIdByName.get('MJ: Content Sources');
        const contentItemsEntityId = metaIdByName.get('MJ: Content Items');
        const graphConceptsEntityId = metaIdByName.get('MJ: Graph Concepts');
        assert.ok(contentSourcesEntityId && contentItemsEntityId && graphConceptsEntityId);

        assert.equal(GraphEdgeEndpointAllows(endpointsRes.Results, authEdgeType.ID, 'Source', contentSourcesEntityId), true);
        assert.equal(GraphEdgeEndpointAllows(endpointsRes.Results, authEdgeType.ID, 'Source', contentItemsEntityId), true);
        assert.equal(GraphEdgeEndpointAllows(endpointsRes.Results, authEdgeType.ID, 'Target', graphConceptsEntityId), true);
        assert.equal(GraphEdgeEndpointAllows(endpointsRes.Results, authEdgeType.ID, 'Source', graphConceptsEntityId), false);
        assert.equal(GraphEdgeEndpointAllows(endpointsRes.Results, authEdgeType.ID, 'Target', contentSourcesEntityId), false);
        recordAssertion('AC-2.1 AuthoritativeFor edge type and Content Sources/Items -> Graph Concepts endpoints verified');

        // 3. AC-2.2 (D3): Graph Permissions domain + MJGraphPermissionProvider ClassFactory parity
        const domainRes = await rv.RunView({
            EntityName: 'MJ: Permission Domains',
            ExtraFilter: "Name='Graph Permissions'",
            ResultType: 'simple',
        });
        assert.equal(domainRes.Success, true);
        assert.equal(domainRes.Results.length, 1, 'Graph Permissions domain must be registered');
        const domainRow = domainRes.Results[0];
        assert.equal(domainRow.ProviderClassName, 'MJGraphPermissionProvider');
        assert.equal(domainRow.SupportedGranteeTypes, 'User,Role');
        assert.equal(domainRow.SupportedActions, 'Read,Execute,Admin');
        assert.equal(Boolean(domainRow.IsActive), true);

        LoadPermissionProviders();
        const providerResolution = MJGlobal.Instance.ClassFactory.TryCreateInstance(
            PermissionProviderBase,
            domainRow.ProviderClassName
        );
        assert.equal(providerResolution.Resolved, true, 'MJGraphPermissionProvider must resolve via ClassFactory');
        const graphPermProvider = providerResolution.Instance;
        assert.equal(graphPermProvider.DomainName, 'Graph Permissions');
        recordAssertion('AC-2.2 Graph Permissions domain & MJGraphPermissionProvider ClassFactory resolution verified');

        // 4. Seed multi-entity world (Company, Roles, Users, Graphs, Concepts, ContentSource/Item, AuthoritativeFor edges)
        const uiRoleRow = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'ui');
        assert.ok(uiRoleRow, 'UI role must exist in database');

        const [canonTypeRow] = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphType')} WHERE ${col(p, 'IsCanon')} = ${boolLit(p, true)} ORDER BY ${col(p, 'ID')}`
        );
        const [conceptTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphConceptType')} ORDER BY ${col(p, 'ID')}`);
        const [contentSourceTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentSourceType')} ORDER BY ${col(p, 'ID')}`);
        const [contentTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentType')} ORDER BY ${col(p, 'ID')}`);
        const [contentFileTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentFileType')} ORDER BY ${col(p, 'ID')}`);
        assert.ok(canonTypeRow && conceptTypeRow && contentSourceTypeRow && contentTypeRow && contentFileTypeRow);

        await db.query(
            `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) VALUES (${sqlLit(w.company.ID)}, ${sqlLit(w.company.Name)}, ${sqlLit(w.company.Description)}, ${sqlLit(w.company.Website)})`
        );
        for (const r of w.roles) {
            await db.query(`INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`);
        }

        const userSpecs = [
            { user: w.users.uiOnly, roleIds: [uiRoleRow.ID] },
            { user: w.users.uiWithViewerRole, roleIds: [uiRoleRow.ID, w.roles[0].ID] },
            { user: w.users.uiWithApproverRole, roleIds: [uiRoleRow.ID, w.roles[1].ID] },
        ];
        for (const spec of userSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) VALUES (${sqlLit(spec.user.ID)}, ${sqlLit(spec.user.Name)}, ${sqlLit(spec.user.FirstName)}, ${sqlLit(spec.user.LastName)}, ${sqlLit(spec.user.Email)}, 'User', ${boolLit(p, true)})`
            );
            for (const rid of spec.roleIds) {
                await db.query(`INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) VALUES (${sqlLit(spec.user.ID)}, ${sqlLit(rid)})`);
            }
        }

        for (const g of [w.graphs.privateGraph, w.graphs.teamGraph]) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(g.ID)}, ${sqlLit(g.Name)}, ${sqlLit(g.Description)}, ${sqlLit(canonTypeRow.ID)}, 'OnDemand', 'Active')`
            );
        }

        for (const c of w.graphConcepts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphConcept')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'Name')}, ${col(p, 'ConceptTypeID')}, ${col(p, 'Description')}, ${col(p, 'Status')}) VALUES (${sqlLit(c.ID)}, ${sqlLit(c.GraphID)}, ${sqlLit(c.Name)}, ${sqlLit(conceptTypeRow.ID)}, ${sqlLit(c.Description)}, 'Approved')`
            );
        }

        await db.query(
            `INSERT INTO ${tbl(p, 'ContentSource')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}, ${col(p, 'GraphID')}) VALUES (${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentSource.Name)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(w.contentSource.URL)}, ${sqlLit(w.graphs.privateGraph.ID)})`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItem')} (${col(p, 'ID')}, ${col(p, 'ContentSourceID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'URL')}, ${col(p, 'Checksum')}, ${col(p, 'Text')}) VALUES (${sqlLit(w.contentItem.ID)}, ${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentItem.Name)}, ${sqlLit(w.contentItem.Description)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(w.contentItem.URL)}, 'wave02-checksum', 'Authoritative finance metric specification.')`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphEdge')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'EdgeTypeID')}, ${col(p, 'SourceEntityID')}, ${col(p, 'SourceRecordID')}, ${col(p, 'TargetEntityID')}, ${col(p, 'TargetRecordID')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphEdges.sourceAuthoritativeID)}, ${sqlLit(w.graphs.privateGraph.ID)}, ${sqlLit(authEdgeType.ID)}, ${sqlLit(contentSourcesEntityId)}, ${sqlLit(w.contentSource.ID)}, ${sqlLit(graphConceptsEntityId)}, ${sqlLit(w.graphConcepts[0].ID)}, 'Approved')`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphEdge')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'EdgeTypeID')}, ${col(p, 'SourceEntityID')}, ${col(p, 'SourceRecordID')}, ${col(p, 'TargetEntityID')}, ${col(p, 'TargetRecordID')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphEdges.itemAuthoritativeID)}, ${sqlLit(w.graphs.teamGraph.ID)}, ${sqlLit(authEdgeType.ID)}, ${sqlLit(contentItemsEntityId)}, ${sqlLit(w.contentItem.ID)}, ${sqlLit(graphConceptsEntityId)}, ${sqlLit(w.graphConcepts[1].ID)}, 'Approved')`
        );
        recordAssertion('Multi-entity world seeded (company, roles, users, graphs, concepts, content source/item, AuthoritativeFor edges)');

        const makeUserInfo = (spec) =>
            new UserInfo(liveProvider, {
                ID: spec.user.ID,
                Name: spec.user.Name,
                Email: spec.user.Email,
                Type: 'User',
                IsActive: true,
                UserRoles: spec.roleIds.map((rid) => ({
                    UserID: spec.user.ID,
                    RoleID: rid,
                    Role: roleRows.find((r) => r.ID.toLowerCase() === rid.toLowerCase())?.Name ?? '',
                })),
            });

        const elenaUser = makeUserInfo(userSpecs[0]);
        const marcusUser = makeUserInfo(userSpecs[1]);
        const noraUser = makeUserInfo(userSpecs[2]);

        // 5. AC-2.2 (D4): UI user reads MJ Canon & all 5 graph type tables, but CANNOT read new ungranted graphs
        const canonRead = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: "Name='MJ Canon'", ResultType: 'simple' },
            elenaUser
        );
        assert.equal(canonRead.Success, true);
        assert.equal(canonRead.Results.length, 1, 'UI-role user must read MJ Canon by default');
        const mjCanonId = canonRead.Results[0].ID;

        for (const typeEntity of [
            'MJ: Graph Types',
            'MJ: Graph Concept Types',
            'MJ: Graph Authority Tiers',
            'MJ: Graph Edge Types',
            'MJ: Graph Edge Type Endpoints',
        ]) {
            const typeRes = await rv.RunView({ EntityName: typeEntity, ResultType: 'simple' }, elenaUser);
            assert.equal(typeRes.Success, true, `${typeEntity} RunView must succeed`);
            assert.ok(typeRes.Results.length > 0, `UI-role user must read ${typeEntity}`);
        }

        const ungrantedPrivate = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.privateGraph.ID}'`, ResultType: 'simple' },
            elenaUser
        );
        assert.equal(ungrantedPrivate.Results.length, 0, 'New ungranted private graph MUST be unreadable to UI user');

        const ungrantedTeam = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.teamGraph.ID}'`, ResultType: 'simple' },
            elenaUser
        );
        assert.equal(ungrantedTeam.Results.length, 0, 'New ungranted team graph MUST be unreadable to UI user');
        recordAssertion('D4 baseline verified: UI user reads MJ Canon and 5 graph type tables, denied on new ungranted graphs');

        // 6. AC-2.2 (D4): PermissionLevel='None' stays denied; explicit Read / Use / Approve unlocks cleanly
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.noneForElenaOnPrivate)}, ${sqlLit(w.graphs.privateGraph.ID)}, ${sqlLit(w.users.uiOnly.ID)}, NULL, 'None')`
        );
        const noneBlocked = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.privateGraph.ID}'`, ResultType: 'simple' },
            elenaUser
        );
        assert.equal(noneBlocked.Results.length, 0, "GraphPermission PermissionLevel='None' must remain unreadable");

        await db.query(
            `DELETE FROM ${tbl(p, 'GraphPermission')} WHERE ${col(p, 'ID')} = ${sqlLit(w.graphPermissions.noneForElenaOnPrivate)}`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.readForElenaOnPrivate)}, ${sqlLit(w.graphs.privateGraph.ID)}, ${sqlLit(w.users.uiOnly.ID)}, NULL, 'Read')`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.useForViewerRoleOnTeam)}, ${sqlLit(w.graphs.teamGraph.ID)}, NULL, ${sqlLit(w.roles[0].ID)}, 'Use')`
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.approveForApproverRoleOnTeam)}, ${sqlLit(w.graphs.teamGraph.ID)}, NULL, ${sqlLit(w.roles[1].ID)}, 'Approve')`
        );

        const elenaPrivateUnlocked = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.privateGraph.ID}'`, ResultType: 'simple' },
            elenaUser
        );
        assert.equal(elenaPrivateUnlocked.Results.length, 1, 'Explicit User Read grant unlocks private graph');

        const elenaTeamStillDenied = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.teamGraph.ID}'`, ResultType: 'simple' },
            elenaUser
        );
        assert.equal(elenaTeamStillDenied.Results.length, 0, 'Team graph remains unreadable to Elena without grant');

        const marcusTeamUnlocked = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID='${w.graphs.teamGraph.ID}'`, ResultType: 'simple' },
            marcusUser
        );
        assert.equal(marcusTeamUnlocked.Results.length, 1, 'Role Use grant unlocks team graph for Marcus');

        // Verify GraphPermissionProvider evaluations over live DB
        assert.equal((await graphPermProvider.CheckPermission(elenaUser, 'Graphs', mjCanonId, 'Read')).Allowed, true);
        assert.equal((await graphPermProvider.CheckPermission(elenaUser, 'Graphs', mjCanonId, 'Execute')).Allowed, false);
        assert.equal((await graphPermProvider.CheckPermission(elenaUser, 'Graphs', w.graphs.privateGraph.ID, 'Read')).Allowed, true);
        assert.equal((await graphPermProvider.CheckPermission(marcusUser, 'Graphs', w.graphs.teamGraph.ID, 'Execute')).Allowed, true);
        assert.equal((await graphPermProvider.CheckPermission(marcusUser, 'Graphs', w.graphs.teamGraph.ID, 'Admin')).Allowed, false);
        assert.equal((await graphPermProvider.CheckPermission(noraUser, 'Graphs', w.graphs.teamGraph.ID, 'Admin')).Allowed, true);
        recordAssertion('D4 explicit Read/Use/Approve grants unlock target graphs while keeping ungranted graphs isolated');

        // 7. AC-2.3 (D30): Knowledge Hub autonomy settings default to Review and switched-off controls remain OFF
        const khAppRes = await rv.RunView({
            EntityName: 'MJ: Applications',
            ExtraFilter: "Name='Knowledge Hub'",
            ResultType: 'simple',
        });
        assert.equal(khAppRes.Results.length, 1, 'Knowledge Hub application must exist');
        const khAppId = khAppRes.Results[0].ID;

        const settingsRes = await rv.RunView({
            EntityName: 'MJ: Application Settings',
            ExtraFilter: `ApplicationID='${khAppId}'`,
            ResultType: 'simple',
        });
        assert.equal(settingsRes.Success, true);
        const settingByName = new Map(settingsRes.Results.map((s) => [s.Name, s.Value]));

        assert.equal(settingByName.get('canon.autonomy.defaultMode'), 'Review');
        const classesJson = JSON.parse(settingByName.get('canon.autonomy.classes'));
        assert.equal(classesJson.defaultMode, 'Review');
        assert.equal(classesJson.systemMayAutoPromote, false);
        for (const [k, v] of Object.entries(classesJson.conceptTypes)) {
            assert.equal(v, 'Review', `Concept class ${k} must initialize to Review`);
        }
        for (const [k, v] of Object.entries(classesJson.proposalTypes)) {
            assert.equal(v, 'Review', `Proposal class ${k} must initialize to Review`);
        }
        for (const [name, val] of settingByName.entries()) {
            if (name.startsWith('canon.autonomy.class.')) {
                assert.equal(val, 'Review', `Setting ${name} must equal Review`);
            }
        }
        for (const flagName of [
            'canon.autonomy.policyApprovalEnabled',
            'canon.autonomy.aiReviewerApprovalEnabled',
            'canon.autonomy.publishNonHumanApprovals',
            'canon.autonomy.randomHoldoutEnabled',
            'canon.autonomy.dreamingEnabled',
            'canon.autonomy.harnessRefinerEnabled',
            'canon.autonomy.contextResolverEnabled',
            'canon.autonomy.retrospectiveProposalsEnabled',
        ]) {
            assert.equal(settingByName.get(flagName), 'false', `${flagName} must ship switched OFF ('false')`);
        }
        recordAssertion('AC-2.3 D30 Knowledge Hub autonomy classes initialized to Review and all switched-off controls OFF verified');

        return {
            check: 'canon-wave02-metadata',
            platform: p,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        RunView.Provider = origRunViewProvider;
        Metadata.Provider = origMetadataProvider;
        await cleanup();
        if (!dbOverride) {
            await db.close();
        }
    }
}
