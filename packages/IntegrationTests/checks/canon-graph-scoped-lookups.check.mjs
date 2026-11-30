import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CANON_GRAPH_SCOPED_WORLD, countSeededCanonGraphWorldRecords } from '../world/canon-graph-scoped-lookups-world.mjs';
import { BaseRemotableOperation, EntityInfo, EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import {
    CanonGraphEngine,
    GraphEngine,
    LoadGraphEdgeProviders,
    MJQueryEntityExtended,
    QueryEngine,
} from '../../MJCoreEntities/dist/index.js';
import { LoadGraphFindPathServerOperation } from '../../MJCoreEntitiesServer/dist/index.js';
import { FindGraphPathAction, GetGraphContextAction } from '../../Actions/CoreActions/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';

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
        pg.types.setTypeParser(1700, (val) => parseFloat(val));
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

function translateFilterOutsideStrings(rawFilter, platform) {
    if (!rawFilter || !rawFilter.trim()) return '1=1';
    return rawFilter
        .split(/('(?:''|[^'])*')/g)
        .map((part, idx) => {
            if (idx % 2 === 1) return part;
            if (platform === 'postgresql') {
                return part.replace(/\[([A-Za-z0-9_]+)\]/g, '"$1"');
            }
            return part;
        })
        .join('');
}

export async function runCanonGraphScopedLookupsCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const edgeIds = CANON_GRAPH_SCOPED_WORLD.edges.map((e) => sqlLit(e.ID)).join(',');
        const conceptIds = CANON_GRAPH_SCOPED_WORLD.concepts.map((c) => sqlLit(c.ID)).join(',');
        const graphIds = CANON_GRAPH_SCOPED_WORLD.graphs.map((g) => sqlLit(g.ID)).join(',');
        const queryIds = CANON_GRAPH_SCOPED_WORLD.queries.map((q) => sqlLit(q.ID)).join(',');
        const catIds = CANON_GRAPH_SCOPED_WORLD.queryCategories.map((c) => sqlLit(c.ID)).join(',');
        const userIds = CANON_GRAPH_SCOPED_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = CANON_GRAPH_SCOPED_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = CANON_GRAPH_SCOPED_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'AuditLog')} WHERE LOWER(${col(p, 'RecordID')}) IN (${CANON_GRAPH_SCOPED_WORLD.graphs.map((g) => sqlLit(g.ID.toLowerCase())).join(',')})`,
            `DELETE FROM ${tbl(p, 'GraphEdge')} WHERE ${col(p, 'ID')} IN (${edgeIds})`,
            `DELETE FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'ID')} IN (${conceptIds})`,
            `DELETE FROM ${tbl(p, 'Graph')} WHERE ${col(p, 'ID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'Query')} WHERE ${col(p, 'ID')} IN (${queryIds})`,
            `DELETE FROM ${tbl(p, 'QueryCategory')} WHERE ${col(p, 'ID')} IN (${catIds})`,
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
                // ignore best-effort cleanup errors
            }
        }
    };

    try {
        await cleanup();

        // 1. Lookup seeded metadata types & entities from live DB
        const entityNames = [
            'MJ: Graphs',
            'MJ: Graph Types',
            'MJ: Graph Edge Types',
            'MJ: Graph Edge Type Endpoints',
            'MJ: Graph Edge Providers',
            'MJ: Graph Concepts',
            'MJ: Graph Concept Types',
            'MJ: Graph Authority Tiers',
            'MJ: Graph Edges',
            'MJ: Queries',
            'MJ: Query Categories',
            'MJ: Query Fields',
            'MJ: Query Parameters',
            'MJ: Query Entities',
            'MJ: Query Permissions',
            'MJ: Query Dependencies',
            'MJ: Query SQLs',
            'MJ: SQL Dialects',
            'MJ: Entities',
            'MJ: Record Changes',
        ];
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'BaseView')} AS "BaseView" ` +
                `FROM ${tbl(p, 'vwEntities')} WHERE ${col(p, 'Name')} IN (${entityNames.map((n) => sqlLit(n)).join(',')})`
        );
        const entityIdsList = entityRows.map((r) => sqlLit(r.ID)).join(',');
        const nameFieldRows = entityRows.length > 0
            ? await db.query(
                `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'Name')} AS "Name" ` +
                    `FROM ${tbl(p, 'vwEntityFields')} WHERE ${col(p, 'EntityID')} IN (${entityIdsList}) AND ${col(p, 'IsNameField')} = ${boolLit(p, true)}`
            )
            : [];
        const nameFieldByEntityId = new Map(nameFieldRows.map((f) => [String(f.EntityID).toLowerCase(), f.Name]));
        for (const r of entityRows) {
            r.NameField = nameFieldByEntityId.get(String(r.ID).toLowerCase()) ?? 'Name';
        }
        const entityMap = new Map(entityRows.map((r) => [r.Name, r]));
        const graphsEntityId = entityMap.get('MJ: Graphs')?.ID;
        const conceptsEntityId = entityMap.get('MJ: Graph Concepts')?.ID;
        const edgesEntityId = entityMap.get('MJ: Graph Edges')?.ID;
        const queriesEntityId = entityMap.get('MJ: Queries')?.ID;
        const entitiesEntityId = entityMap.get('MJ: Entities')?.ID;
        assert.ok(graphsEntityId && conceptsEntityId && edgesEntityId && queriesEntityId && entitiesEntityId, 'Graph & core entity metadata must exist');

        const graphTypes = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphType')} WHERE ${col(p, 'Name')} = 'Canon'`);
        const conceptTypes = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphConceptType')} WHERE ${col(p, 'Name')} = 'Term'`);
        const edgeTypes = await db.query(`SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'GraphEdgeType')} WHERE ${col(p, 'Name')} = 'Measures'`);
        assert.ok(graphTypes.length > 0 && conceptTypes.length > 0 && edgeTypes.length > 0, 'Canon GraphType, Term ConceptType, and Measures EdgeType must exist');
        const canonTypeId = graphTypes[0].ID;
        const termTypeId = conceptTypes[0].ID;
        const measuresEdgeTypeId = edgeTypes[0].ID;

        // 2. Seed real-world multi-entity world (32 records)
        for (const c of CANON_GRAPH_SCOPED_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        const rolePermEntities = entityRows.map((r) => r.ID);
        for (const r of CANON_GRAPH_SCOPED_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            for (const eid of rolePermEntities) {
                const canRead = eid === graphsEntityId || eid === conceptsEntityId ? r.CanReadGraphs : r.CanReadGraphs;
                await db.query(
                    `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                        `VALUES (${sqlLit(eid)}, ${sqlLit(r.ID)}, ${boolLit(p, canRead)}, ${boolLit(p, false)}, ${boolLit(p, false)}, ${boolLit(p, false)})`
                );
            }
        }

        for (const u of CANON_GRAPH_SCOPED_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        const queryOwnerId = CANON_GRAPH_SCOPED_WORLD.users[0].ID;
        for (const cat of CANON_GRAPH_SCOPED_WORLD.queryCategories) {
            await db.query(
                `INSERT INTO ${tbl(p, 'QueryCategory')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}) ` +
                    `VALUES (${sqlLit(cat.ID)}, ${sqlLit(cat.Name)}, ${sqlLit(cat.Description)}, ${sqlLit(queryOwnerId)})`
            );
        }

        for (const q of CANON_GRAPH_SCOPED_WORLD.queries) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Query')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'CategoryID')}, ${col(p, 'SQL')}, ${col(p, 'Status')}) ` +
                    `VALUES (${sqlLit(q.ID)}, ${sqlLit(q.Name)}, ${sqlLit(q.Description)}, ${sqlLit(q.CategoryID)}, ${sqlLit(q.SQL)}, ${sqlLit(q.Status)})`
            );
        }

        for (const g of CANON_GRAPH_SCOPED_WORLD.graphs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) ` +
                    `VALUES (${sqlLit(g.ID)}, ${sqlLit(g.Name)}, ${sqlLit(g.Description)}, ${sqlLit(canonTypeId)}, ${sqlLit(g.LoadMode)}, ${sqlLit(g.Status)})`
            );
        }

        for (const c of CANON_GRAPH_SCOPED_WORLD.concepts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphConcept')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'ConceptTypeID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Specification')}, ${col(p, 'Status')}, ${col(p, 'Origin')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.GraphID)}, ${sqlLit(termTypeId)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Specification)}, ${sqlLit(c.Status)}, 'Declared')`
            );
        }

        for (const e of CANON_GRAPH_SCOPED_WORLD.edges) {
            const srcEid = e.SourceEntity === 'MJ: Queries' ? queriesEntityId : conceptsEntityId;
            const tgtEid = conceptsEntityId;
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphEdge')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'EdgeTypeID')}, ${col(p, 'SourceEntityID')}, ${col(p, 'SourceRecordID')}, ${col(p, 'TargetEntityID')}, ${col(p, 'TargetRecordID')}, ${col(p, 'Weight')}, ${col(p, 'Origin')}, ${col(p, 'Status')}) ` +
                    `VALUES (${sqlLit(e.ID)}, ${sqlLit(e.GraphID)}, ${sqlLit(measuresEdgeTypeId)}, ${sqlLit(srcEid)}, ${sqlLit(e.SourceRecordID)}, ${sqlLit(tgtEid)}, ${sqlLit(e.TargetRecordID)}, ${e.Weight}, 'Declared', 'Approved')`
            );
        }
        recordAssertion(`world-seeded-${countSeededCanonGraphWorldRecords()}-records`);

        // 3. Build a real DB-backed provider honoring EntityPermission + Finance-Only graph visibility
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${CANON_GRAPH_SCOPED_WORLD.roles.map((r) => sqlLit(r.ID)).join(',')})`
        );
        const makeEntityInfo = (row) => {
            const ent = new EntityInfo({
                ID: row.ID,
                Name: row.Name,
                DisplayName: row.Name,
                BaseView: row.BaseView,
                Status: 'Active',
                EntityFields: [
                    { ID: `${row.ID}-pk`, EntityID: row.ID, Name: 'ID', IsPrimaryKey: true, IsNameField: row.NameField === 'ID', Type: 'uniqueidentifier' },
                    ...(row.NameField && row.NameField !== 'ID'
                        ? [{ ID: `${row.ID}-nm`, EntityID: row.ID, Name: row.NameField, IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar' }]
                        : []),
                ],
            });
            ent.GetUserPermisions = (user) => {
                const info = new EntityUserPermissionInfo();
                info.Entity = ent;
                info.User = user;
                for (const ur of user?.UserRoles ?? []) {
                    const pr = permRows.find(
                        (x) =>
                            String(x.EntityID).toLowerCase() === String(row.ID).toLowerCase() &&
                            String(x.RoleID).toLowerCase() === String(ur.RoleID).toLowerCase(),
                    );
                    if (pr && pr.CanRead) {
                        info.CanRead = true;
                    }
                }
                return info;
            };
            ent.UserExemptFromRowLevelSecurity = () => false;
            return ent;
        };

        const entities = entityRows.map(makeEntityInfo);
        const financeOnlyUserId = CANON_GRAPH_SCOPED_WORLD.users[1].ID.toLowerCase();
        const salesGraphId = CANON_GRAPH_SCOPED_WORLD.graphs[1].ID.toLowerCase();

        const liveProvider = {
            ProviderType: 'Database',
            Entities: entities,
            AuditLogTypes: [],
            EntityByName: (name) => entities.find((e) => e.Name.toLowerCase() === String(name).trim().toLowerCase()),
            EntityByID: (id) => entities.find((e) => e.ID.toLowerCase() === String(id).trim().toLowerCase()),
            async RunView(params, contextUser) {
                const ent = liveProvider.EntityByName(params.EntityName);
                if (!ent) return { Success: false, Results: [], ErrorMessage: `Unknown entity ${params.EntityName}` };
                if (contextUser && !ent.GetUserPermisions(contextUser).CanRead) {
                    return { Success: false, Results: [], ErrorMessage: `Read denied on ${ent.Name}` };
                }
                const where = translateFilterOutsideStrings(params.ExtraFilter, p);
                const rows = await db.query(`SELECT * FROM ${tbl(p, ent.BaseView)} WHERE ${where}`);
                const filtered =
                    ent.Name === 'MJ: Graphs' && contextUser && String(contextUser.ID).toLowerCase() === financeOnlyUserId
                        ? rows.filter((r) => String(r.ID).toLowerCase() !== salesGraphId)
                        : rows;
                let finalResults = filtered;
                if (params.ResultType === 'entity_object' && ent.Name === 'MJ: Queries') {
                    finalResults = await Promise.all(
                        filtered.map(async (row) => {
                            const entity = new MJQueryEntityExtended(ent);
                            await entity.LoadFromData(row);
                            return entity;
                        })
                    );
                }
                return { Success: true, Results: finalResults, RowCount: finalResults.length, TotalRowCount: finalResults.length, ExecutionTime: 1, ErrorMessage: '' };
            },
            async RunViews(paramsList, contextUser) {
                return Promise.all(paramsList.map((item) => liveProvider.RunView(item, contextUser)));
            },
            async RunQuery() {
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
            async RunQueries(paramsList) {
                return Promise.all(paramsList.map(() => liveProvider.RunQuery()));
            },
            async GetEntityObject() {
                return null;
            },
            async RouteOperation(operationKey, input, options) {
                const serverOp = MJGlobal.Instance.ClassFactory.CreateInstance(BaseRemotableOperation, operationKey);
                if (!serverOp) {
                    return { Success: false, ResultCode: 'UNKNOWN_OPERATION', ErrorMessage: `Unknown operation ${operationKey}` };
                }
                return serverOp.ExecuteServer(input, {
                    provider: options?.provider ?? liveProvider,
                    user: options?.user,
                });
            },
        };

        const makeUserInfo = (u) =>
            new UserInfo(liveProvider, {
                ID: u.ID,
                Name: u.Name,
                Email: u.Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ UserID: u.ID, RoleID: u.RoleID, Role: '' }],
            });

        const fullUser = makeUserInfo(CANON_GRAPH_SCOPED_WORLD.users[0]);
        const financeOnlyUser = makeUserInfo(CANON_GRAPH_SCOPED_WORLD.users[1]);
        const noAccessUser = makeUserInfo(CANON_GRAPH_SCOPED_WORLD.users[2]);

        LoadGraphEdgeProviders();
        await GraphEngine.Instance.Config(true, fullUser, liveProvider);
        await QueryEngine.Instance.Config(true, fullUser, liveProvider);

        // 4. Finding 67: Exact match in Finance Canon beats lone partial in Sales Canon across FindPathAcrossGraphs & ResolveConcepts
        const revPath = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'R3BRevenue' },
            { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[0].ID },
            { Depth: 2, Direction: 'Both' },
            fullUser,
            liveProvider,
        );
        assert.equal(revPath.Status, 'Found', 'Exact R3BRevenue must beat partial R3BRevenue Recognition across graphs');
        assert.equal(revPath.GraphName, 'R3B Finance Canon');
        recordAssertion('finding-67-exact-beats-partial-across-graphs');

        const openPath = await CanonGraphEngine.Instance.FindPathAcrossGraphs(
            undefined,
            { Concept: 'R3BOpen' },
            { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[1].ID },
            { Depth: 2, Direction: 'Both' },
            fullUser,
            liveProvider,
        );
        assert.equal(openPath.Status, 'Found', 'Exact R3BOpen in Sales Canon must beat ambiguous partials in Finance Canon');
        assert.equal(openPath.GraphName, 'R3B Sales Canon');
        recordAssertion('finding-67-ambiguous-partials-resolved-by-exact-in-other-graph');

        // 5. Finding 64: Graph.FindPath remote op returns GraphName/GraphID/Status and fails closed on blank GraphName
        LoadGraphFindPathServerOperation();
        const remoteOp = MJGlobal.Instance.ClassFactory.CreateInstance(BaseRemotableOperation, 'Graph.FindPath');
        assert.ok(remoteOp, 'Graph.FindPath remote op must be registered');
        const blankRemote = await remoteOp.Execute(
            { GraphName: '   ', From: { Concept: 'R3BSharedKPI' }, To: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID } },
            { provider: liveProvider, user: fullUser },
        );
        assert.equal(blankRemote.Output?.Status, 'GraphNotFound');
        recordAssertion('finding-64-remote-op-blank-graph-fail-closed');

        const ambigRemote = await remoteOp.Execute(
            { From: { Concept: 'R3BSharedKPI' }, To: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID } },
            { provider: liveProvider, user: fullUser },
        );
        assert.equal(ambigRemote.Output?.Status, 'AmbiguousEndpoint');
        const remoteCands = ambigRemote.Output?.Candidates ?? [];
        assert.ok(
            remoteCands.some((c) => c.GraphName === 'R3B Finance Canon' && c.Status === 'Approved' && Boolean(c.GraphID)) &&
                remoteCands.some((c) => c.GraphName === 'R3B Sales Canon' && c.Status === 'Approved' && Boolean(c.GraphID)),
            'Graph.FindPath candidates must carry GraphName, GraphID, and Status',
        );
        recordAssertion('finding-64-remote-op-candidate-graph-metadata');

        // 6. Finding 65: CoreActions ambiguity messages + candidate-ID retry
        class RunnableFindGraphPath extends FindGraphPathAction {
            Run(params) {
                return this.InternalRunAction(params);
            }
        }
        class RunnableGetGraphContext extends GetGraphContextAction {
            Run(params) {
                return this.InternalRunAction(params);
            }
        }
        const findAction = new RunnableFindGraphPath();
        const ctxAction = new RunnableGetGraphContext();

        const ambigAction = await findAction.Run({
            ContextUser: fullUser,
            Provider: liveProvider,
            Params: [
                { Name: 'From', Value: 'R3BSharedKPI', Type: 'Input' },
                { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID }, Type: 'Input' },
            ],
        });
        assert.equal(ambigAction.ResultCode, 'AMBIGUOUS_ENDPOINT');
        assert.ok(ambigAction.Message?.includes('RecordID') && ambigAction.Message?.includes('GraphName'));
        assert.equal(ambigAction.Message?.includes('exact name'), false);

        const retryFind = await findAction.Run({
            ContextUser: fullUser,
            Provider: liveProvider,
            Params: [
                { Name: 'From', Value: CANON_GRAPH_SCOPED_WORLD.concepts[2].ID, Type: 'Input' },
                { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID }, Type: 'Input' },
            ],
        });
        assert.equal(retryFind.ResultCode, 'SUCCESS');
        recordAssertion('finding-65-action-ambiguity-and-record-id-retry');

        // 7. Finding 66: Finance-Only caller sees only Finance Canon; Restricted caller gets NO_MATCH/NO_PATH with zero leaked names
        const finOnlyPath = await findAction.Run({
            ContextUser: financeOnlyUser,
            Provider: liveProvider,
            Params: [
                { Name: 'From', Value: 'R3BSharedKPI', Type: 'Input' },
                { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID }, Type: 'Input' },
            ],
        });
        assert.equal(finOnlyPath.ResultCode, 'SUCCESS', 'Caller reading 1 of 2 graphs must resolve strictly inside Finance Canon without false ambiguity');
        recordAssertion('finding-66-single-readable-graph-no-false-ambiguity');

        const noAccessCtx = await ctxAction.Run({
            ContextUser: noAccessUser,
            Provider: liveProvider,
            Params: [{ Name: 'Question', Value: 'R3BSharedKPI', Type: 'Input' }],
        });
        assert.equal(noAccessCtx.ResultCode, 'NO_MATCH');
        assert.equal(noAccessCtx.Message?.includes('R3B Finance Canon'), false);
        assert.equal(noAccessCtx.Message?.includes('R3B Sales Canon'), false);

        const noAccessPath = await findAction.Run({
            ContextUser: noAccessUser,
            Provider: liveProvider,
            Params: [
                { Name: 'From', Value: 'R3BSharedKPI', Type: 'Input' },
                { Name: 'To', Value: { EntityName: 'MJ: Queries', RecordID: CANON_GRAPH_SCOPED_WORLD.queries[2].ID }, Type: 'Input' },
            ],
        });
        assert.equal(noAccessPath.ResultCode, 'NO_PATH');
        assert.equal(noAccessPath.Message?.includes('R3B Finance Canon'), false);
        assert.equal(noAccessPath.Message?.includes('R3B Sales Canon'), false);
        recordAssertion('finding-66-zero-readable-graphs-no-leak');

        return {
            check: 'canon-graph-scoped-lookups',
            platform: p,
            passed: true,
            seedRecordCount: countSeededCanonGraphWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
