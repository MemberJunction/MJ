import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CANON_WAVE0C_GUIDE_WORLD } from '../world/canon-wave0c-guide-world.mjs';
import {
    CompositeKey,
    Metadata,
    RunView,
    SetProvider,
} from '../../MJCore/dist/index.js';
import {
    CanonGraphEngine,
    GraphEngine,
    GraphFindPathOperation,
    LoadGraphEdgeProviders,
    NeutralGraphNodeLabel,
} from '../../MJCoreEntities/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { FindGraphPathAction, GetGraphContextAction } from '../../Actions/CoreActions/dist/index.js';
import { LoadGraphFindPathServerOperation } from '../../MJCoreEntitiesServer/dist/index.js';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${String(val).replace(/'/g, "''")}'`;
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

function resolveConnectionConfig() {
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
        return {
            platform: 'postgresql',
            host: process.env.PG_HOST ?? preDotenv.DB_HOST ?? 'localhost',
            port: Number(process.env.PG_PORT ?? preDotenv.DB_PORT ?? 5432),
            database: process.env.PG_DATABASE ?? preDotenv.DB_DATABASE ?? 'mj_sf_canon_pg',
            user: process.env.PG_USERNAME ?? preDotenv.DB_USERNAME ?? 'mj_admin',
            password: process.env.PG_PASSWORD ?? preDotenv.DB_PASSWORD ?? '',
        };
    }

    const mjConfig = require(path.join(REPO_ROOT, 'mj.config.cjs'));
    return {
        platform: 'sqlserver',
        host: preDotenv.DB_HOST ?? mjConfig.dbHost ?? process.env.DB_HOST ?? 'localhost',
        port: Number(preDotenv.DB_PORT ?? mjConfig.dbPort ?? process.env.DB_PORT ?? 1433),
        database: preDotenv.DB_DATABASE ?? process.env.DB_DATABASE ?? mjConfig.dbDatabase ?? 'MJ_SF_Canon_20261128',
        user: preDotenv.DB_USERNAME ?? process.env.DB_USERNAME ?? mjConfig.dbUsername,
        password: preDotenv.DB_PASSWORD ?? process.env.DB_PASSWORD ?? mjConfig.dbPassword,
        coreSchema: mjConfig.mjCoreSchema ?? '__mj',
    };
}

function createRawDbClient(cfg) {
    if (cfg.platform === 'postgresql') {
        const pg = require(path.join(REPO_ROOT, 'packages/PostgreSQLDataProvider/node_modules/pg'));
        const pool = new pg.Pool({
            host: cfg.host,
            port: cfg.port,
            database: cfg.database,
            user: cfg.user,
            password: cfg.password,
        });
        return {
            platform: 'postgresql',
            pool,
            async query(sqlText) {
                const res = await pool.query(sqlText);
                return res.rows ?? [];
            },
            async close() {
                await pool.end();
            },
        };
    }

    const mssql = require(path.join(REPO_ROOT, 'packages/SQLServerDataProvider/node_modules/mssql'));
    let poolPromise = null;
    const getPool = async () => {
        if (!poolPromise) {
            poolPromise = new mssql.ConnectionPool({
                server: cfg.host,
                port: cfg.port,
                database: cfg.database,
                user: cfg.user,
                password: cfg.password,
                options: { encrypt: false, trustServerCertificate: true },
            }).connect();
        }
        return poolPromise;
    };
    return {
        platform: 'sqlserver',
        getPool,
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

async function setupLiveDataProvider(cfg, rawClient) {
    if (cfg.platform === 'postgresql') {
        const {
            PostgreSQLDataProvider,
            PostgreSQLProviderConfigData,
        } = await import('../../PostgreSQLDataProvider/dist/index.js');
        const pgConfigData = new PostgreSQLProviderConfigData(
            {
                Host: cfg.host,
                Port: cfg.port,
                Database: cfg.database,
                User: cfg.user,
                Password: cfg.password,
                MaxConnections: 5,
                MinConnections: 1,
            },
            cfg.coreSchema ?? '__mj',
            0,
        );
        const provider = new PostgreSQLDataProvider();
        const ok = await provider.ConfigWithSharedPool(pgConfigData, rawClient.pool);
        assert.equal(ok, true, 'PostgreSQLDataProvider failed to configure');
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider);
        return provider;
    }

    const {
        SQLServerProviderConfigData,
        setupSQLServerClient,
    } = await import('../../SQLServerDataProvider/dist/index.js');
    const pool = await rawClient.getPool();
    const providerConfig = new SQLServerProviderConfigData(pool, cfg.coreSchema ?? '__mj', 0);
    return await setupSQLServerClient(providerConfig, { mode: 'task' });
}

export async function runCanonWave0cGuideCheck(dbOverride = null) {
    const cfg = resolveConnectionConfig();
    const db = dbOverride ?? createRawDbClient(cfg);
    const p = db.platform;
    const w = CANON_WAVE0C_GUIDE_WORLD;
    const assertions = [];
    const recordAssertion = (label) => assertions.push(label);

    const cleanup = async () => {
        const graphIds = [w.graphs.canon.ID, w.graphs.knowledge.ID].map(sqlLit).join(',');
        const conceptIds = [
            ...Object.values(w.concepts).map((c) => c.ID),
            w.ephemeral.unauthorizedConceptId,
            w.ephemeral.stewardApprovedConceptId,
        ].map(sqlLit).join(',');
        const edgeIds = [...Object.values(w.edges), w.ephemeral.reversedEdgeId].map(sqlLit).join(',');
        const chunkIds = Object.values(w.contentItemChunks).map((c) => sqlLit(c.ID)).join(',');
        const itemIds = Object.values(w.contentItems).map((i) => sqlLit(i.ID)).join(',');
        const docIds = Object.values(w.entityRecordDocuments).map(sqlLit).join(',');
        const permIds = Object.values(w.graphPermissions).map(sqlLit).join(',');
        const epIds = Object.values(w.entityPermissions).map(sqlLit).join(',');
        const userIds = Object.values(w.users).map((u) => sqlLit(u.ID)).join(',');
        const roleIds = Object.values(w.roles).map((r) => sqlLit(r.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'RecordChange')} WHERE ${col(p, 'UserID')} IN (${userIds}) OR ${col(p, 'RecordID')} IN (${conceptIds})`,
            `DELETE FROM ${tbl(p, 'AuditLog')} WHERE ${col(p, 'RecordID')} IN (${graphIds}) OR ${col(p, 'UserID')} IN (${userIds}) OR ${col(p, 'ID')} = ${sqlLit(w.auditLog.ID)}`,
            `DELETE FROM ${tbl(p, 'GraphEdge')} WHERE ${col(p, 'ID')} IN (${edgeIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'ID')} IN (${conceptIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'ContentItemChunk')} WHERE ${col(p, 'ID')} IN (${chunkIds})`,
            `DELETE FROM ${tbl(p, 'ContentItem')} WHERE ${col(p, 'ID')} IN (${itemIds})`,
            `DELETE FROM ${tbl(p, 'ContentSource')} WHERE ${col(p, 'ID')} = ${sqlLit(w.contentSource.ID)}`,
            `DELETE FROM ${tbl(p, 'EntityRecordDocument')} WHERE ${col(p, 'ID')} IN (${docIds})`,
            `DELETE FROM ${tbl(p, 'GraphPermission')} WHERE ${col(p, 'ID')} IN (${permIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'Graph')} WHERE ${col(p, 'ID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'ID')} IN (${epIds}) OR ${col(p, 'RoleID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} = ${sqlLit(w.company.ID)}`,
        ];
        for (const stmt of stmts) {
            try {
                await db.query(stmt);
            } catch {
                // best-effort teardown
            }
        }
    };

    const origMetadataProvider = Metadata.Provider;
    const origRunViewProvider = RunView.Provider;

    try {
        await cleanup();

        // 1. Resolve core lookup rows & entity IDs
        const roleRows = await db.query(`SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Role')}`);
        const uiRole = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'ui');
        const developerRole = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'developer');
        assert.ok(uiRole && developerRole, 'UI and Developer roles must exist');

        const neededEntities = [
            'MJ: Companies',
            'MJ: Audit Logs',
            'MJ: Graphs',
            'MJ: Graph Concepts',
            'MJ: Graph Edges',
            'MJ: Content Items',
            'MJ: Content Item Chunks',
            'MJ: Entity Record Documents',
            'MJ: Entities',
            'MJ: Record Processes',
        ];
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN (${neededEntities.map(sqlLit).join(',')})`,
        );
        const entityIdByName = new Map(entityRows.map((r) => [r.Name, r.ID]));
        for (const name of neededEntities) {
            assert.ok(entityIdByName.get(name), `Core entity '${name}' must exist`);
        }

        const [canonTypeRow] = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphType')} WHERE ${col(p, 'IsCanon')} = ${boolLit(p, true)} ORDER BY ${col(p, 'ID')}`,
        );
        const [knowledgeTypeRow] = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphType')} WHERE ${col(p, 'IsCanon')} = ${boolLit(p, false)} ORDER BY ${col(p, 'ID')}`,
        );
        const [conceptTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphConceptType')} ORDER BY ${col(p, 'ID')}`);
        const [contentTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentType')} ORDER BY ${col(p, 'ID')}`);
        const [contentSourceTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentSourceType')} ORDER BY ${col(p, 'ID')}`);
        const [contentFileTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentFileType')} ORDER BY ${col(p, 'ID')}`);
        const [auditLogTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'AuditLogType')} ORDER BY ${col(p, 'ID')}`);
        const [entityDocRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'EntityDocument')} ORDER BY ${col(p, 'ID')}`);
        const [vectorIndexRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'VectorIndex')} ORDER BY ${col(p, 'ID')}`);
        assert.ok(
            canonTypeRow && knowledgeTypeRow && conceptTypeRow && contentTypeRow && contentSourceTypeRow && contentFileTypeRow && auditLogTypeRow && entityDocRow && vectorIndexRow,
            'Core graph, content, vector, and audit lookup metadata must exist',
        );

        const edgeTypeRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'GraphEdgeType')} WHERE ${col(p, 'Name')} IN ('Describes', 'BroaderThan', 'Preferred Over', 'SourcedFrom')`,
        );
        const edgeTypeIdByName = new Map(edgeTypeRows.map((r) => [r.Name, r.ID]));
        for (const et of ['Describes', 'BroaderThan', 'Preferred Over', 'SourcedFrom']) {
            assert.ok(edgeTypeIdByName.get(et), `GraphEdgeType '${et}' must exist`);
        }

        // 2. Seed Company, Roles, EntityPermissions, Users, Graphs, GraphPermissions, AuditLog, EntityRecordDocuments, Content, Concepts, Edges
        await db.query(
            `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) VALUES (${sqlLit(w.company.ID)}, ${sqlLit(w.company.Name)}, ${sqlLit(w.company.Description)}, ${sqlLit(w.company.Website)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(w.roles.analyst.ID)}, ${sqlLit(w.roles.analyst.Name)}, ${sqlLit(w.roles.analyst.Description)})`,
        );

        // Analyst gets Read + Create/Update on Graph Concepts/Edges (to test Workstream 5a gate), NO AuditLog read, NO Graph: Approve Edges
        const analystPerms = [
            { id: w.entityPermissions.analystCompanies, entity: 'MJ: Companies', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystGraphs, entity: 'MJ: Graphs', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystConcepts, entity: 'MJ: Graph Concepts', crud: [true, true, true, true] },
            { id: w.entityPermissions.analystEdges, entity: 'MJ: Graph Edges', crud: [true, true, true, true] },
            { id: w.entityPermissions.analystContentItems, entity: 'MJ: Content Items', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystContentChunks, entity: 'MJ: Content Item Chunks', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystRecordDocs, entity: 'MJ: Entity Record Documents', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystEntities, entity: 'MJ: Entities', crud: [true, false, false, false] },
            { id: w.entityPermissions.analystRecordProcesses, entity: 'MJ: Record Processes', crud: [true, false, false, false] },
        ];
        for (const ep of analystPerms) {
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) VALUES (${sqlLit(ep.id)}, ${sqlLit(entityIdByName.get(ep.entity))}, ${sqlLit(w.roles.analyst.ID)}, ${boolLit(p, ep.crud[0])}, ${boolLit(p, ep.crud[1])}, ${boolLit(p, ep.crud[2])}, ${boolLit(p, ep.crud[3])})`,
            );
        }

        const userSpecs = [
            { user: w.users.analyst, roleIds: [w.roles.analyst.ID] },
            { user: w.users.steward, roleIds: [uiRole.ID, developerRole.ID, w.roles.analyst.ID] },
        ];
        for (const spec of userSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) VALUES (${sqlLit(spec.user.ID)}, ${sqlLit(spec.user.Name)}, ${sqlLit(spec.user.FirstName)}, ${sqlLit(spec.user.LastName)}, ${sqlLit(spec.user.Email)}, 'User', ${boolLit(p, true)})`,
            );
            for (const rid of spec.roleIds) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) VALUES (${sqlLit(spec.user.ID)}, ${sqlLit(rid)})`,
                );
            }
        }

        await db.query(
            `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphs.canon.ID)}, ${sqlLit(w.graphs.canon.Name)}, ${sqlLit(w.graphs.canon.Description)}, ${sqlLit(canonTypeRow.ID)}, 'Preload', 'Active')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphs.knowledge.ID)}, ${sqlLit(w.graphs.knowledge.Name)}, ${sqlLit(w.graphs.knowledge.Description)}, ${sqlLit(knowledgeTypeRow.ID)}, 'Preload', 'Active')`,
        );

        const graphPerms = [
            { id: w.graphPermissions.analystCanonUse, graphId: w.graphs.canon.ID, roleId: w.roles.analyst.ID, level: 'Use' },
            { id: w.graphPermissions.analystKnowledgeUse, graphId: w.graphs.knowledge.ID, roleId: w.roles.analyst.ID, level: 'Use' },
            { id: w.graphPermissions.stewardCanonApprove, graphId: w.graphs.canon.ID, roleId: developerRole.ID, level: 'Approve' },
            { id: w.graphPermissions.stewardKnowledgeApprove, graphId: w.graphs.knowledge.ID, roleId: developerRole.ID, level: 'Approve' },
        ];
        for (const gp of graphPerms) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(gp.id)}, ${sqlLit(gp.graphId)}, NULL, ${sqlLit(gp.roleId)}, ${sqlLit(gp.level)})`,
            );
        }

        // Seed restricted AuditLog row (Steward can read via Developer role; Analyst has no AuditLog read permission)
        await db.query(
            `INSERT INTO ${tbl(p, 'AuditLog')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'AuditLogTypeID')}, ${col(p, 'Status')}, ${col(p, 'Description')}) VALUES (${sqlLit(w.auditLog.ID)}, ${sqlLit(w.users.steward.ID)}, ${sqlLit(auditLogTypeRow.ID)}, 'Success', ${sqlLit(w.auditLog.Description)})`,
        );

        const nowIso = new Date().toISOString();
        await db.query(
            `INSERT INTO ${tbl(p, 'EntityRecordDocument')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RecordID')}, ${col(p, 'EntityDocumentID')}, ${col(p, 'VectorIndexID')}, ${col(p, 'EntityRecordUpdatedAt')}, ${col(p, 'DocumentText')}) VALUES (${sqlLit(w.entityRecordDocuments.publicDoc)}, ${sqlLit(entityIdByName.get('MJ: Companies'))}, ${sqlLit(w.company.ID)}, ${sqlLit(entityDocRow.ID)}, ${sqlLit(vectorIndexRow.ID)}, ${sqlLit(nowIso)}, 'Public company treasury policy document')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'EntityRecordDocument')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RecordID')}, ${col(p, 'EntityDocumentID')}, ${col(p, 'VectorIndexID')}, ${col(p, 'EntityRecordUpdatedAt')}, ${col(p, 'DocumentText')}) VALUES (${sqlLit(w.entityRecordDocuments.restrictedDoc)}, ${sqlLit(entityIdByName.get('MJ: Audit Logs'))}, ${sqlLit(w.auditLog.ID)}, ${sqlLit(entityDocRow.ID)}, ${sqlLit(vectorIndexRow.ID)}, ${sqlLit(nowIso)}, 'Confidential audit log document')`,
        );

        await db.query(
            `INSERT INTO ${tbl(p, 'ContentSource')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}) VALUES (${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentSource.Name)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(w.contentSource.URL)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItem')} (${col(p, 'ID')}, ${col(p, 'ContentSourceID')}, ${col(p, 'Name')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}, ${col(p, 'EntityRecordDocumentID')}) VALUES (${sqlLit(w.contentItems.publicItem.ID)}, ${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentItems.publicItem.Name)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(w.contentItems.publicItem.URL)}, ${sqlLit(w.entityRecordDocuments.publicDoc)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItem')} (${col(p, 'ID')}, ${col(p, 'ContentSourceID')}, ${col(p, 'Name')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}, ${col(p, 'EntityRecordDocumentID')}) VALUES (${sqlLit(w.contentItems.restrictedItem.ID)}, ${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentItems.restrictedItem.Name)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(w.contentItems.restrictedItem.URL)}, ${sqlLit(w.entityRecordDocuments.restrictedDoc)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItemChunk')} (${col(p, 'ID')}, ${col(p, 'ContentItemID')}, ${col(p, 'Sequence')}, ${col(p, 'Text')}) VALUES (${sqlLit(w.contentItemChunks.publicChunk.ID)}, ${sqlLit(w.contentItems.publicItem.ID)}, 0, ${sqlLit(w.contentItemChunks.publicChunk.Text)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItemChunk')} (${col(p, 'ID')}, ${col(p, 'ContentItemID')}, ${col(p, 'Sequence')}, ${col(p, 'Text')}) VALUES (${sqlLit(w.contentItemChunks.restrictedChunk.ID)}, ${sqlLit(w.contentItems.restrictedItem.ID)}, 0, ${sqlLit(w.contentItemChunks.restrictedChunk.Text)})`,
        );

        const conceptInserts = [
            { ...w.concepts.liquidityReserve, graphId: w.graphs.canon.ID },
            { ...w.concepts.quarterlyLiquidityRatio, graphId: w.graphs.canon.ID },
            { ...w.concepts.quarterlyLeverageRatio, graphId: w.graphs.canon.ID },
            { ...w.concepts.mixedProvenanceConcept, graphId: w.graphs.knowledge.ID },
            { ...w.concepts.restrictedOnlyConcept, graphId: w.graphs.knowledge.ID },
        ];
        for (const c of conceptInserts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphConcept')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Specification')}, ${col(p, 'Synonyms')}, ${col(p, 'ConceptTypeID')}, ${col(p, 'Origin')}, ${col(p, 'Status')}) VALUES (${sqlLit(c.ID)}, ${sqlLit(c.graphId)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Specification)}, ${sqlLit(c.Synonyms)}, ${sqlLit(conceptTypeRow.ID)}, ${sqlLit(c.Origin)}, ${sqlLit(c.Status)})`,
            );
        }

        const conceptsEntityId = entityIdByName.get('MJ: Graph Concepts');
        const entitiesEntityId = entityIdByName.get('MJ: Entities');
        const chunksEntityId = entityIdByName.get('MJ: Content Item Chunks');
        const companiesEntityId = entityIdByName.get('MJ: Companies');

        const edgeInserts = [
            // Artifact -> Concept (Companies entity --Describes--> Operating Liquidity Reserve)
            {
                id: w.edges.entityDescribesLiquidity,
                graphId: w.graphs.canon.ID,
                typeId: edgeTypeIdByName.get('Describes'),
                srcE: entitiesEntityId,
                srcR: companiesEntityId,
                tgtE: conceptsEntityId,
                tgtR: w.concepts.liquidityReserve.ID,
                desc: 'Companies entity stores legal entity accounts backing liquidity reserves.',
            },
            // Concept -> Concept (Operating Liquidity Reserve --BroaderThan--> Quarterly Liquidity Ratio)
            {
                id: w.edges.liquidityBroaderThanQuarterly,
                graphId: w.graphs.canon.ID,
                typeId: edgeTypeIdByName.get('BroaderThan'),
                srcE: conceptsEntityId,
                srcR: w.concepts.liquidityReserve.ID,
                tgtE: conceptsEntityId,
                tgtR: w.concepts.quarterlyLiquidityRatio.ID,
                desc: 'Umbrella liquidity reserve governs quarterly ratio.',
            },
            // Precedence: Quarterly Liquidity Ratio --Preferred Over--> Quarterly Leverage Ratio
            {
                id: w.edges.preferredOverLiquidity,
                graphId: w.graphs.canon.ID,
                typeId: edgeTypeIdByName.get('Preferred Over'),
                srcE: conceptsEntityId,
                srcR: w.concepts.quarterlyLiquidityRatio.ID,
                tgtE: conceptsEntityId,
                tgtR: w.concepts.quarterlyLeverageRatio.ID,
                desc: 'Prefer Liquidity Ratio for short-term solvency checks.',
            },
            // Provenance edges in Knowledge graph
            {
                id: w.edges.mixedPublicSourcedFrom,
                graphId: w.graphs.knowledge.ID,
                typeId: edgeTypeIdByName.get('SourcedFrom'),
                srcE: conceptsEntityId,
                srcR: w.concepts.mixedProvenanceConcept.ID,
                tgtE: chunksEntityId,
                tgtR: w.contentItemChunks.publicChunk.ID,
                desc: null,
            },
            {
                id: w.edges.mixedRestrictedSourcedFrom,
                graphId: w.graphs.knowledge.ID,
                typeId: edgeTypeIdByName.get('SourcedFrom'),
                srcE: conceptsEntityId,
                srcR: w.concepts.mixedProvenanceConcept.ID,
                tgtE: chunksEntityId,
                tgtR: w.contentItemChunks.restrictedChunk.ID,
                desc: null,
            },
            {
                id: w.edges.restrictedOnlySourcedFrom,
                graphId: w.graphs.knowledge.ID,
                typeId: edgeTypeIdByName.get('SourcedFrom'),
                srcE: conceptsEntityId,
                srcR: w.concepts.restrictedOnlyConcept.ID,
                tgtE: chunksEntityId,
                tgtR: w.contentItemChunks.restrictedChunk.ID,
                desc: null,
            },
        ];
        for (const e of edgeInserts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphEdge')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'EdgeTypeID')}, ${col(p, 'SourceEntityID')}, ${col(p, 'SourceRecordID')}, ${col(p, 'TargetEntityID')}, ${col(p, 'TargetRecordID')}, ${col(p, 'Description')}, ${col(p, 'Origin')}, ${col(p, 'Status')}) VALUES (${sqlLit(e.id)}, ${sqlLit(e.graphId)}, ${sqlLit(e.typeId)}, ${sqlLit(e.srcE)}, ${sqlLit(e.srcR)}, ${sqlLit(e.tgtE)}, ${sqlLit(e.tgtR)}, ${sqlLit(e.desc)}, 'Declared', 'Approved')`,
            );
        }
        recordAssertion('Seeded Wave 0c Slice 0.8 multi-entity world (Company, Roles, EntityPermissions, Users, Canon & Knowledge Graphs, AuditLog, EntityRecordDocuments, Content, 5 Concepts, 6 Edges)');

        // 3. Boot DataProvider, ClassFactory registrations, GraphEngine, CanonGraphEngine
        const provider = await setupLiveDataProvider(cfg, db);
        LoadGraphEdgeProviders();
        LoadGraphFindPathServerOperation();
        void FindGraphPathAction;
        void GetGraphContextAction;

        const systemUser = UserCache.Instance.GetSystemUser();
        const analystUser = UserCache.Instance.UserByID(w.users.analyst.ID);
        const stewardUser = UserCache.Instance.UserByID(w.users.steward.ID);
        assert.ok(systemUser && analystUser && stewardUser, 'System, Analyst, and Steward users must resolve from UserCache');

        // Ensure GraphEngine does not retain a closed provider from an earlier check in the same process
        if (GraphEngine.Instance.ProviderToUse !== provider) {
            GraphEngine.Instance['_provider'] = null;
            GraphEngine.Instance['_loaded'] = false;
        }
        await GraphEngine.Instance.Config(true, systemUser, provider);
        await CanonGraphEngine.Instance.EnsureConfigured(systemUser, provider);

        // 4. Verify Find Graph Path (CanonGraphEngine.FindPathBetween, FindGraphPathAction, Graph.FindPath remote op)
        const pathAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Find Graph Path');
        assert.ok(pathAction, 'Find Graph Path action must resolve from ClassFactory');
        const pathRes = await pathAction.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graphs.canon.Name },
                { Name: 'From', Type: 'Input', Value: { EntityName: 'MJ: Entities', RecordID: companiesEntityId } },
                { Name: 'To', Type: 'Input', Value: w.concepts.quarterlyLiquidityRatio.Name },
            ],
        });
        assert.equal(pathRes.Success, true, `Find Graph Path failed: ${pathRes.Message}`);
        assert.equal(pathRes.ResultCode, 'SUCCESS');
        assert.equal(pathRes.HopCount, 2, 'Expected 2-hop path Companies -> Operating Liquidity Reserve -> Quarterly Liquidity Ratio');

        const remoteOpRes = await new GraphFindPathOperation().Execute(
            {
                GraphName: w.graphs.canon.Name,
                From: { Concept: w.concepts.liquidityReserve.Name },
                To: { Concept: w.concepts.quarterlyLiquidityRatio.Name },
            },
            { provider, user: analystUser },
        );
        assert.equal(remoteOpRes.Success, true, `Graph.FindPath remote op failed: ${remoteOpRes.ErrorMessage ?? ''}`);
        assert.equal(remoteOpRes.Output?.Status, 'Found');
        assert.equal(remoteOpRes.Output?.Edges.length, 1);

        // Adversarial boundary: restricted concept in Knowledge graph yields EndpointNotFound to Analyst
        const hiddenEndpointOp = await new GraphFindPathOperation().Execute(
            {
                GraphName: w.graphs.knowledge.Name,
                From: { Concept: w.concepts.restrictedOnlyConcept.Name },
                To: { Concept: w.concepts.mixedProvenanceConcept.Name },
                IncludeProposed: true,
            },
            { provider, user: analystUser },
        );
        assert.equal(hiddenEndpointOp.Success, true);
        assert.equal(hiddenEndpointOp.Output?.Status, 'EndpointNotFound');
        recordAssertion('Verified Find Graph Path action, Graph.FindPath remote op, and hidden-endpoint non-leakage');

        // 5. Verify Get Graph Context ambiguity codes (AMBIGUOUS_CONCEPT, NO_MATCH)
        const ctxAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Get Graph Context');
        assert.ok(ctxAction, 'Get Graph Context action must resolve from ClassFactory');

        const ambigRes = await ctxAction.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graphs.canon.Name },
                { Name: 'Question', Type: 'Input', Value: 'Quarterly' },
            ],
        });
        assert.equal(ambigRes.Success, true);
        assert.equal(ambigRes.ResultCode, 'AMBIGUOUS_CONCEPT');
        assert.equal(ambigRes.Candidates?.length, 2);

        const noMatchRes = await ctxAction.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graphs.canon.Name },
                { Name: 'Question', Type: 'Input', Value: 'Unindexed Phantom Metric' },
            ],
        });
        assert.equal(noMatchRes.Success, true);
        assert.equal(noMatchRes.ResultCode, 'NO_MATCH');
        recordAssertion('Verified Get Graph Context AMBIGUOUS_CONCEPT and NO_MATCH result codes');

        // 6. Verify Provenance Access Policies (Redacted / Hidden for Analyst vs Visible for Steward) and RenderCanonDocument
        const filteredForAnalyst = await GraphEngine.Instance.FilterNodesForUser(
            [
                { EntityName: 'MJ: Graph Concepts', RecordID: w.concepts.mixedProvenanceConcept.ID },
                { EntityName: 'MJ: Graph Concepts', RecordID: w.concepts.restrictedOnlyConcept.ID },
            ],
            analystUser,
            undefined,
            { IncludeProposed: true, Provider: provider },
        );
        const mixedViewForAnalyst = filteredForAnalyst.get(
            GraphEngine.Instance.GetNodeKey({ EntityName: 'MJ: Graph Concepts', RecordID: w.concepts.mixedProvenanceConcept.ID }),
        );
        assert.ok(mixedViewForAnalyst, 'Mixed-provenance concept should stay in topology as Redacted for Analyst');
        assert.equal(
            mixedViewForAnalyst.Label,
            NeutralGraphNodeLabel('MJ: Graph Concepts', w.concepts.mixedProvenanceConcept.ID),
            'Mixed-provenance concept must use NeutralGraphNodeLabel when Redacted',
        );
        assert.equal(mixedViewForAnalyst.Description, null, 'Redacted concept must clear Description');

        const hiddenKey = GraphEngine.Instance.GetNodeKey({ EntityName: 'MJ: Graph Concepts', RecordID: w.concepts.restrictedOnlyConcept.ID });
        assert.equal(filteredForAnalyst.has(hiddenKey), false, 'Restricted-only concept must be Hidden from Analyst');

        const canonMarkdown = await CanonGraphEngine.Instance.RenderCanonDocument(analystUser, {
            GraphName: w.graphs.canon.Name,
        });
        assert.match(canonMarkdown, /## 1\. Precedence & Deprecation Rules/);
        assert.match(canonMarkdown, /is PREFERRED OVER/);
        assert.match(canonMarkdown, /## 2\. Domain Concepts & Definitions/);
        assert.match(canonMarkdown, /Operating Liquidity Reserve/);
        assert.match(canonMarkdown, /Grounded By:.*Companies \(Describes\)/);

        const knowledgeMarkdownForAnalyst = await CanonGraphEngine.Instance.RenderCanonDocument(analystUser, {
            GraphName: w.graphs.knowledge.Name,
            IncludeProposed: true,
        });
        assert.equal(
            knowledgeMarkdownForAnalyst.includes(w.concepts.mixedProvenanceConcept.Name),
            false,
            'RenderCanonDocument must redact mixed-provenance concept Name',
        );
        assert.equal(
            knowledgeMarkdownForAnalyst.includes(w.concepts.restrictedOnlyConcept.Name),
            false,
            'RenderCanonDocument must hide restricted-only concept',
        );
        assert.equal(
            knowledgeMarkdownForAnalyst.includes('Secret covenant trigger details'),
            false,
            'RenderCanonDocument must strip Specification of Redacted concept',
        );
        recordAssertion('Verified GraphConceptProvenancePolicy Redacted/Hidden rules and CanonGraphEngine.RenderCanonDocument');

        // 7. Verify Workstream 5a Approval Gate (MJGraphConceptEntityServer) & Artifact -> Concept Edge Direction (MJGraphEdgeEntityServer)
        const unauthConcept = await provider.GetEntityObject('MJ: Graph Concepts', analystUser);
        unauthConcept.ID = w.ephemeral.unauthorizedConceptId;
        unauthConcept.GraphID = w.graphs.canon.ID;
        unauthConcept.Name = 'Slice08_Unauthorized_Approved_Concept';
        unauthConcept.Description = 'Attempt to create Approved concept without Graph: Approve Edges.';
        unauthConcept.ConceptTypeID = conceptTypeRow.ID;
        unauthConcept.Status = 'Approved';
        assert.equal(await unauthConcept.Save(), false, 'Analyst without Graph: Approve Edges must be blocked from creating Approved concept');
        assert.match(unauthConcept.LatestResult?.CompleteMessage ?? '', /Graph: Approve Edges/);

        const stewardConcept = await provider.GetEntityObject('MJ: Graph Concepts', stewardUser);
        stewardConcept.ID = w.ephemeral.stewardApprovedConceptId;
        stewardConcept.GraphID = w.graphs.canon.ID;
        stewardConcept.Name = 'Slice08_Steward_Approved_Concept';
        stewardConcept.Description = 'Steward-approved concept verifying Workstream 5a gate.';
        stewardConcept.ConceptTypeID = conceptTypeRow.ID;
        stewardConcept.Status = 'Approved';
        assert.equal(await stewardConcept.Save(), true, `Steward with Graph: Approve Edges must be allowed to create Approved concept: ${stewardConcept.LatestResult?.CompleteMessage}`);
        assert.equal(await stewardConcept.Delete(), true, 'Steward must be able to clean up Approved concept');

        const reversedEdge = await provider.GetEntityObject('MJ: Graph Edges', stewardUser);
        reversedEdge.ID = w.ephemeral.reversedEdgeId;
        reversedEdge.GraphID = w.graphs.canon.ID;
        reversedEdge.EdgeTypeID = edgeTypeIdByName.get('Describes');
        reversedEdge.SourceEntityID = conceptsEntityId;
        reversedEdge.SourceRecordID = w.concepts.liquidityReserve.ID;
        reversedEdge.TargetEntityID = companiesEntityId;
        reversedEdge.TargetRecordID = w.company.ID;
        reversedEdge.Origin = 'Declared';
        reversedEdge.Status = 'Proposed';
        assert.equal(await reversedEdge.Save(), false, 'MJGraphEdgeEntityServer must reject reversed Concept -> Entity Describes edge');
        recordAssertion('Verified Workstream 5a concept approval gate and Artifact -> Concept edge direction enforcement');

        // 8. Verify both post-upgrade edge-flip Record Processes exist in live DB metadata
        const rv = new RunView();
        const rpRes = await rv.RunView(
            {
                EntityName: 'MJ: Record Processes',
                ExtraFilter: `ID IN ('${w.recordProcessIDs.flipConceptEdges}', '${w.recordProcessIDs.retypeNarrowerThan}')`,
                ResultType: 'simple',
            },
            analystUser,
        );
        assert.equal(rpRes.Success, true, `RunView on MJ: Record Processes failed: ${rpRes.ErrorMessage}`);
        assert.equal(rpRes.Results.length, 2, 'Both post-upgrade edge-flip Record Processes must be seeded in database');
        for (const proc of rpRes.Results) {
            assert.equal(proc.WorkType, 'FieldRules');
            assert.equal(proc.Status, 'Active');
        }
        recordAssertion('Verified both post-upgrade edge-flip Record Processes in live MJ: Record Processes metadata');

        return {
            check: 'canon-wave0c-guide',
            platform: p,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        Metadata.Provider = origMetadataProvider;
        RunView.Provider = origRunViewProvider;
        if (GraphEngine.Instance.ProviderToUse && GraphEngine.Instance.ProviderToUse !== origMetadataProvider) {
            GraphEngine.Instance['_provider'] = null;
            GraphEngine.Instance['_loaded'] = false;
        }
        await cleanup();
        if (!dbOverride) {
            await db.close();
        }
    }
}
