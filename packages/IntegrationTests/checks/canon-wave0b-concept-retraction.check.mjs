import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CANON_WAVE0B_CONCEPT_RETRACTION_WORLD } from '../world/canon-wave0b-concept-retraction-world.mjs';
import {
    CompositeKey,
    Metadata,
    RunView,
    ServerOperationScopeManager,
    SetProvider,
} from '../../MJCore/dist/index.js';
import { GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION } from '../../MJCoreEntities/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { GraphEvidenceRetractor } from '../../ContentPipeline/engine/dist/index.js';
import '../../MJCoreEntitiesServer/dist/index.js';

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

export async function runCanonWave0bConceptRetractionCheck(dbOverride = null) {
    const cfg = resolveConnectionConfig();
    const db = dbOverride ?? createRawDbClient(cfg);
    const p = db.platform;
    const w = CANON_WAVE0B_CONCEPT_RETRACTION_WORLD;
    const assertions = [];
    const recordAssertion = (label) => assertions.push(label);

    const cleanup = async () => {
        const edgeIds = Object.values(w.edges).map(sqlLit).join(',');
        const conceptIds = Object.values(w.concepts).map((c) => sqlLit(c.ID)).join(',');
        const graphIds = [sqlLit(w.graphs.knowledge.ID), sqlLit(w.graphs.canon.ID)].join(',');
        const permIds = Object.values(w.graphPermissions).map(sqlLit).join(',');
        const epIds = Object.values(w.entityPermissions).map(sqlLit).join(',');
        const chunkIds = Object.values(w.contentItemChunks).map((c) => sqlLit(c.ID)).join(',');
        const itemIds = Object.values(w.contentItems).map((i) => sqlLit(i.ID)).join(',');
        const userIds = Object.values(w.users).map((u) => sqlLit(u.ID)).join(',');
        const stmts = [
            `DELETE FROM ${tbl(p, 'RecordChange')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'AuditLog')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'GraphEdge')} WHERE ${col(p, 'ID')} IN (${edgeIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'ID')} IN (${conceptIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'GraphPermission')} WHERE ${col(p, 'ID')} IN (${permIds}) OR ${col(p, 'GraphID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'ContentItemChunk')} WHERE ${col(p, 'ID')} IN (${chunkIds})`,
            `DELETE FROM ${tbl(p, 'ContentItem')} WHERE ${col(p, 'ID')} IN (${itemIds})`,
            `DELETE FROM ${tbl(p, 'ContentSource')} WHERE ${col(p, 'ID')} = ${sqlLit(w.contentSource.ID)}`,
            `DELETE FROM ${tbl(p, 'Graph')} WHERE ${col(p, 'ID')} IN (${graphIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'ID')} IN (${epIds}) OR ${col(p, 'RoleID')} = ${sqlLit(w.roles.contributor.ID)}`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} = ${sqlLit(w.roles.contributor.ID)}`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} = ${sqlLit(w.company.ID)}`,
        ];
        for (const stmt of stmts) {
            try {
                await db.query(stmt);
            } catch {
                // ignore best-effort cleanup when rows do not exist
            }
        }
    };

    const origMetadataProvider = Metadata.Provider;
    const origRunViewProvider = RunView.Provider;

    try {
        await cleanup();

        // 1. Seed prerequisite metadata lookups & multi-entity domain world
        const roleRows = await db.query(`SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Role')}`);
        const uiRole = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'ui');
        const developerRole = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'developer');
        assert.ok(uiRole && developerRole, 'UI and Developer roles must exist in database');

        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Graphs', 'MJ: Graph Types', 'MJ: Graph Concepts', 'MJ: Graph Edges', 'MJ: Content Items', 'MJ: Content Item Chunks')`,
        );
        const entityIdByName = new Map(entityRows.map((r) => [r.Name, r.ID]));
        const graphsEntityId = entityIdByName.get('MJ: Graphs');
        const graphTypesEntityId = entityIdByName.get('MJ: Graph Types');
        const conceptsEntityId = entityIdByName.get('MJ: Graph Concepts');
        const edgesEntityId = entityIdByName.get('MJ: Graph Edges');
        const contentItemsEntityId = entityIdByName.get('MJ: Content Items');
        const contentChunksEntityId = entityIdByName.get('MJ: Content Item Chunks');
        assert.ok(
            graphsEntityId && graphTypesEntityId && conceptsEntityId && edgesEntityId && contentItemsEntityId && contentChunksEntityId,
            'Core Graph and Content Pipeline entities must exist',
        );

        const graphTypes = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'IsCanon')} AS "IsCanon" FROM ${tbl(p, 'GraphType')} ORDER BY ${col(p, 'ID')}`,
        );
        const knowledgeTypeRow = graphTypes.find((t) => !t.IsCanon);
        const canonTypeRow = graphTypes.find((t) => Boolean(t.IsCanon));
        assert.ok(knowledgeTypeRow && canonTypeRow, 'Both non-Canon and Canon GraphType metadata rows must exist');

        const [conceptTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphConceptType')} ORDER BY ${col(p, 'ID')}`);
        const edgeTypes = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'GraphEdgeType')} WHERE ${col(p, 'Name')} IN ('SourcedFrom', 'Mentions')`,
        );
        const edgeTypeByName = new Map(edgeTypes.map((r) => [r.Name, r.ID]));
        const sourcedFromTypeId = edgeTypeByName.get('SourcedFrom');
        const mentionsTypeId = edgeTypeByName.get('Mentions');
        assert.ok(conceptTypeRow && sourcedFromTypeId && mentionsTypeId, 'GraphConceptType, SourcedFrom, and Mentions edge types must exist');

        const [contentTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentType')} ORDER BY ${col(p, 'ID')}`);
        const [contentSourceTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentSourceType')} ORDER BY ${col(p, 'ID')}`);
        const [contentFileTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ContentFileType')} ORDER BY ${col(p, 'ID')}`);
        assert.ok(contentTypeRow && contentSourceTypeRow && contentFileTypeRow, 'Content lookup metadata must exist');

        await db.query(
            `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(w.company.ID)}, ${sqlLit(w.company.Name)}, ${sqlLit(w.company.Description)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(w.roles.contributor.ID)}, ${sqlLit(w.roles.contributor.Name)}, ${sqlLit(w.roles.contributor.Description)})`,
        );

        const epSpecs = [
            { id: w.entityPermissions.contributorConcepts, entityId: conceptsEntityId },
            { id: w.entityPermissions.contributorEdges, entityId: edgesEntityId },
            { id: w.entityPermissions.contributorGraphs, entityId: graphsEntityId },
            { id: w.entityPermissions.contributorGraphTypes, entityId: graphTypesEntityId },
            { id: w.entityPermissions.contributorContentItems, entityId: contentItemsEntityId },
            { id: w.entityPermissions.contributorContentChunks, entityId: contentChunksEntityId },
        ];
        for (const ep of epSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) VALUES (${sqlLit(ep.id)}, ${sqlLit(ep.entityId)}, ${sqlLit(w.roles.contributor.ID)}, ${boolLit(p, true)}, ${boolLit(p, true)}, ${boolLit(p, true)}, ${boolLit(p, true)})`,
            );
        }

        const userSpecs = [
            { user: w.users.contributor, roleIds: [uiRole.ID, w.roles.contributor.ID] },
            { user: w.users.steward, roleIds: [uiRole.ID, developerRole.ID, w.roles.contributor.ID] },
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

        // Seed Knowledge & Canon graphs + permissions
        await db.query(
            `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphs.knowledge.ID)}, ${sqlLit(w.graphs.knowledge.Name)}, ${sqlLit(w.graphs.knowledge.Description)}, ${sqlLit(knowledgeTypeRow.ID)}, 'Preload', 'Active')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graphs.canon.ID)}, ${sqlLit(w.graphs.canon.Name)}, ${sqlLit(w.graphs.canon.Description)}, ${sqlLit(canonTypeRow.ID)}, 'Preload', 'Active')`,
        );

        const permInserts = [
            { id: w.graphPermissions.contributorKnowledgeApprove, graphId: w.graphs.knowledge.ID, roleId: w.roles.contributor.ID, level: 'Approve' },
            { id: w.graphPermissions.contributorCanonUse, graphId: w.graphs.canon.ID, roleId: w.roles.contributor.ID, level: 'Use' },
            { id: w.graphPermissions.stewardKnowledgeApprove, graphId: w.graphs.knowledge.ID, roleId: developerRole.ID, level: 'Approve' },
            { id: w.graphPermissions.stewardCanonApprove, graphId: w.graphs.canon.ID, roleId: developerRole.ID, level: 'Approve' },
        ];
        for (const gp of permInserts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(gp.id)}, ${sqlLit(gp.graphId)}, NULL, ${sqlLit(gp.roleId)}, ${sqlLit(gp.level)})`,
            );
        }

        // Seed ContentSource, ContentItems, ContentItemChunks
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentSource')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}) VALUES (${sqlLit(w.contentSource.ID)}, ${sqlLit(w.contentSource.Name)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(w.contentSource.URL)})`,
        );
        for (const item of Object.values(w.contentItems)) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ContentItem')} (${col(p, 'ID')}, ${col(p, 'ContentSourceID')}, ${col(p, 'Name')}, ${col(p, 'ContentTypeID')}, ${col(p, 'ContentSourceTypeID')}, ${col(p, 'ContentFileTypeID')}, ${col(p, 'URL')}) VALUES (${sqlLit(item.ID)}, ${sqlLit(w.contentSource.ID)}, ${sqlLit(item.Name)}, ${sqlLit(contentTypeRow.ID)}, ${sqlLit(contentSourceTypeRow.ID)}, ${sqlLit(contentFileTypeRow.ID)}, ${sqlLit(item.URL)})`,
            );
        }
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItemChunk')} (${col(p, 'ID')}, ${col(p, 'ContentItemID')}, ${col(p, 'Sequence')}, ${col(p, 'Text')}) VALUES (${sqlLit(w.contentItemChunks.singleSourceChunk.ID)}, ${sqlLit(w.contentItems.singleSourceDoc.ID)}, 0, ${sqlLit(w.contentItemChunks.singleSourceChunk.Text)})`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ContentItemChunk')} (${col(p, 'ID')}, ${col(p, 'ContentItemID')}, ${col(p, 'Sequence')}, ${col(p, 'Text')}) VALUES (${sqlLit(w.contentItemChunks.survivingChunk.ID)}, ${sqlLit(w.contentItems.survivingDoc.ID)}, 0, ${sqlLit(w.contentItemChunks.survivingChunk.Text)})`,
        );

        // Seed GraphConcepts across Knowledge and Canon graphs
        const conceptSpecs = [
            { ...w.concepts.pipelineApprovedSingleSource, graphId: w.graphs.knowledge.ID },
            { ...w.concepts.pipelineProvisionalSingleSource, graphId: w.graphs.knowledge.ID },
            { ...w.concepts.canonApprovedInferred, graphId: w.graphs.canon.ID },
            { ...w.concepts.curatedDeclaredApproved, graphId: w.graphs.knowledge.ID },
            { ...w.concepts.multiSourceApproved, graphId: w.graphs.knowledge.ID },
            { ...w.concepts.deprecatedTombstone, graphId: w.graphs.knowledge.ID },
        ];
        for (const c of conceptSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphConcept')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'ConceptTypeID')}, ${col(p, 'Origin')}, ${col(p, 'Status')}) VALUES (${sqlLit(c.ID)}, ${sqlLit(c.graphId)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(conceptTypeRow.ID)}, ${sqlLit(c.Origin)}, ${sqlLit(c.Status)})`,
            );
        }

        // Seed GraphEdges linking concepts to source docs/chunks
        const edgeSpecs = [
            { id: w.edges.singleApprovedSourced, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.pipelineApprovedSingleSource.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.singleApprovedMentions, graphId: w.graphs.knowledge.ID, typeId: mentionsTypeId, srcE: contentItemsEntityId, srcR: w.contentItems.singleSourceDoc.ID, tgtE: conceptsEntityId, tgtR: w.concepts.pipelineApprovedSingleSource.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.singleProvisionalSourced, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.pipelineProvisionalSingleSource.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.canonSourced, graphId: w.graphs.canon.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.canonApprovedInferred.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.declaredSourced, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.curatedDeclaredApproved.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.declaredSurvivingMentions, graphId: w.graphs.knowledge.ID, typeId: mentionsTypeId, srcE: contentItemsEntityId, srcR: w.contentItems.survivingDoc.ID, tgtE: conceptsEntityId, tgtR: w.concepts.curatedDeclaredApproved.ID, origin: 'Declared', status: 'Approved' },
            { id: w.edges.multiSourced1, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.multiSourceApproved.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.multiSourced2, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.multiSourceApproved.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.survivingChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.deprecatedSourced, graphId: w.graphs.knowledge.ID, typeId: sourcedFromTypeId, srcE: conceptsEntityId, srcR: w.concepts.deprecatedTombstone.ID, tgtE: contentChunksEntityId, tgtR: w.contentItemChunks.singleSourceChunk.ID, origin: 'Inferred', status: 'Approved' },
            { id: w.edges.deprecatedSurvivingMentions, graphId: w.graphs.knowledge.ID, typeId: mentionsTypeId, srcE: contentItemsEntityId, srcR: w.contentItems.survivingDoc.ID, tgtE: conceptsEntityId, tgtR: w.concepts.deprecatedTombstone.ID, origin: 'Inferred', status: 'Approved' },
        ];
        for (const e of edgeSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphEdge')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'EdgeTypeID')}, ${col(p, 'SourceEntityID')}, ${col(p, 'SourceRecordID')}, ${col(p, 'TargetEntityID')}, ${col(p, 'TargetRecordID')}, ${col(p, 'Origin')}, ${col(p, 'Status')}) VALUES (${sqlLit(e.id)}, ${sqlLit(e.graphId)}, ${sqlLit(e.typeId)}, ${sqlLit(e.srcE)}, ${sqlLit(e.srcR)}, ${sqlLit(e.tgtE)}, ${sqlLit(e.tgtR)}, ${sqlLit(e.origin)}, ${sqlLit(e.status)})`,
            );
        }
        recordAssertion('Seeded Wave 0.3 multi-entity world (Company, Roles, EntityPermissions, Users, Knowledge & Canon Graphs, ContentSource/Items/Chunks, 6 Concepts, 10 Edges)');

        // 2. Boot live DataProvider & resolve users
        const provider = await setupLiveDataProvider(cfg, db);
        const contributorUser = UserCache.Instance.UserByID(w.users.contributor.ID);
        const stewardUser = UserCache.Instance.UserByID(w.users.steward.ID);
        assert.ok(contributorUser && stewardUser, 'Seeded Contributor and Steward users must resolve from UserCache');

        // 3. S1-AC-1 (live DB): Inverted field governance on MJGraphConceptEntityServer
        const curatedConcept = await provider.GetEntityObject('MJ: Graph Concepts', contributorUser);
        assert.equal(await curatedConcept.InnerLoad(CompositeKey.FromID(w.concepts.curatedDeclaredApproved.ID)), true);
        // Attempt to edit EffectiveFrom (a column outside the legacy CONCEPT_GOVERNED_FIELDS allowlist) without Graph: Approve Edges
        curatedConcept.EffectiveFrom = new Date('2026-01-01T00:00:00Z');
        assert.equal(await curatedConcept.Save(), false, 'Contributor without Graph: Approve Edges must not edit EffectiveFrom on Approved concept');
        assert.match(curatedConcept.LatestResult?.CompleteMessage ?? '', /Graph: Approve Edges/);

        // Attempt to edit Origin on Provisional concept without Graph: Approve Edges
        const provisionalConcept = await provider.GetEntityObject('MJ: Graph Concepts', contributorUser);
        assert.equal(await provisionalConcept.InnerLoad(CompositeKey.FromID(w.concepts.pipelineProvisionalSingleSource.ID)), true);
        provisionalConcept.Origin = 'Declared';
        assert.equal(await provisionalConcept.Save(), false, 'Contributor without Graph: Approve Edges must not edit Origin on Provisional concept');
        assert.match(provisionalConcept.LatestResult?.CompleteMessage ?? '', /Graph: Approve Edges/);

        // Attempt to edit Description on Deprecated concept without Graph: Approve Edges
        const deprecatedConcept = await provider.GetEntityObject('MJ: Graph Concepts', contributorUser);
        assert.equal(await deprecatedConcept.InnerLoad(CompositeKey.FromID(w.concepts.deprecatedTombstone.ID)), true);
        deprecatedConcept.Description = 'Unauthorized tombstone edit';
        assert.equal(await deprecatedConcept.Save(), false, 'Contributor without Graph: Approve Edges must not edit Deprecated concept');

        // Steward WITH Graph: Approve Edges CAN edit EffectiveFrom on Approved concept
        const curatedAsSteward = await provider.GetEntityObject('MJ: Graph Concepts', stewardUser);
        assert.equal(await curatedAsSteward.InnerLoad(CompositeKey.FromID(w.concepts.curatedDeclaredApproved.ID)), true);
        curatedAsSteward.EffectiveFrom = new Date('2026-01-01T00:00:00Z');
        assert.equal(await curatedAsSteward.Save(), true, 'Steward with Graph: Approve Edges must be able to update EffectiveFrom on Approved concept');
        recordAssertion('S1-AC-1 (live DB): MJGraphConceptEntityServer blocked non-allowlisted EffectiveFrom/Origin/Description edits on Approved/Provisional/Deprecated concepts for Contributor and allowed Steward');

        // 4. S1-AC-2 (live DB): Unauthorized Delete() checks on MJGraphConceptEntityServer
        const pipelineConceptOutOfScope = await provider.GetEntityObject('MJ: Graph Concepts', contributorUser);
        assert.equal(await pipelineConceptOutOfScope.InnerLoad(CompositeKey.FromID(w.concepts.pipelineApprovedSingleSource.ID)), true);
        assert.equal(await pipelineConceptOutOfScope.Delete(), false, 'Deleting Inferred Approved concept outside retraction scope must fail');
        assert.match(pipelineConceptOutOfScope.LatestResult?.CompleteMessage ?? '', /Graph: Approve Edges/);

        const curatedTampered = await provider.GetEntityObject('MJ: Graph Concepts', contributorUser);
        assert.equal(await curatedTampered.InnerLoad(CompositeKey.FromID(w.concepts.curatedDeclaredApproved.ID)), true);
        curatedTampered.Origin = 'Inferred'; // in-memory tampering without save must not bypass stored OldValue check
        const curatedDeleteInScope = await ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Concepts'], userId: contributorUser.ID },
            () => curatedTampered.Delete(),
        );
        assert.equal(curatedDeleteInScope, false, 'Deleting Declared Approved concept inside retraction scope (even with in-memory Origin tamper) must fail');
        recordAssertion('S1-AC-2 (live DB): MJGraphConceptEntityServer.Delete() refused out-of-scope Inferred delete and refused Declared delete even with in-memory Origin tampering');

        // 5. S1-AC-2 & S1-AC-3 (live DB): Full source document retraction via GraphEvidenceRetractor
        const retractor = new GraphEvidenceRetractor(provider, contributorUser);
        const itemRetractResult = await retractor.RetractContentItems([w.contentItems.singleSourceDoc.ID]);
        assert.equal(itemRetractResult.EdgesRemoved, 1, 'RetractContentItems removes Mentions edge from singleSourceDoc');
        assert.equal(itemRetractResult.ConceptsRemoved, 0, 'Concept still has SourcedFrom edge to singleSourceChunk until chunk retraction runs');

        const chunkRetractResult = await retractor.RetractChunks([w.contentItemChunks.singleSourceChunk.ID]);
        assert.equal(chunkRetractResult.ConceptsRemoved, 2, 'Both pipelineApprovedSingleSource and pipelineProvisionalSingleSource are deleted');
        assert.equal(chunkRetractResult.EdgesRemoved, 6, '6 Inferred edges touching singleSourceChunk are deleted while surviving edges remain');

        // Verify in live DB: pipelineApprovedSingleSource & pipelineProvisionalSingleSource are gone
        const survivingConceptRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'Status')} AS "Status" FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'GraphID')} IN (${sqlLit(w.graphs.knowledge.ID)}, ${sqlLit(w.graphs.canon.ID)})`,
        );
        const survivingConceptIds = new Set(survivingConceptRows.map((r) => String(r.ID).toLowerCase()));
        assert.equal(survivingConceptIds.has(w.concepts.pipelineApprovedSingleSource.ID), false, 'Pipeline-approved single-source concept must be deleted');
        assert.equal(survivingConceptIds.has(w.concepts.pipelineProvisionalSingleSource.ID), false, 'Pipeline-provisional single-source concept must be deleted');
        assert.equal(survivingConceptIds.has(w.concepts.canonApprovedInferred.ID), true, 'Canon-graph Approved concept must be preserved');
        assert.equal(survivingConceptIds.has(w.concepts.curatedDeclaredApproved.ID), true, 'Curated Declared concept must be preserved');
        assert.equal(survivingConceptIds.has(w.concepts.multiSourceApproved.ID), true, 'Multi-source Approved concept must be preserved');
        assert.equal(survivingConceptIds.has(w.concepts.deprecatedTombstone.ID), true, 'Deprecated tombstone concept must be preserved');

        // Verify Deprecated tombstone's non-retracted edge was preserved (pre-validation prevented premature strip)
        const tombstoneEdges = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphEdge')} WHERE ${col(p, 'ID')} = ${sqlLit(w.edges.deprecatedSurvivingMentions)}`,
        );
        assert.equal(tombstoneEdges.length, 1, 'Deprecated tombstone non-retracted edge must be preserved');

        // S1-AC-3: Zero edgeless Approved concepts in Knowledge graph!
        const edgelessApprovedRows = await db.query(
            `SELECT c.${col(p, 'ID')} AS "ID", c.${col(p, 'Name')} AS "Name"
             FROM ${tbl(p, 'GraphConcept')} c
             WHERE c.${col(p, 'GraphID')} = ${sqlLit(w.graphs.knowledge.ID)}
               AND c.${col(p, 'Status')} = 'Approved'
               AND NOT EXISTS (
                   SELECT 1 FROM ${tbl(p, 'GraphEdge')} e
                   WHERE (e.${col(p, 'SourceEntityID')} = ${sqlLit(conceptsEntityId)} AND LOWER(e.${col(p, 'SourceRecordID')}) = LOWER(CAST(c.${col(p, 'ID')} AS ${p === 'postgresql' ? 'text' : 'nvarchar(400)'})))
                      OR (e.${col(p, 'TargetEntityID')} = ${sqlLit(conceptsEntityId)} AND LOWER(e.${col(p, 'TargetRecordID')}) = LOWER(CAST(c.${col(p, 'ID')} AS ${p === 'postgresql' ? 'text' : 'nvarchar(400)'})))
               )`,
        );
        assert.equal(edgelessApprovedRows.length, 0, `Expected 0 edgeless Approved concepts in Knowledge graph, found: ${JSON.stringify(edgelessApprovedRows)}`);
        recordAssertion('S1-AC-3 (live DB): Deleting single-source document retracted all Inferred evidence + concepts in GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION leaving 0 edgeless Approved concepts');

        // 6. Live DB idempotency check
        const secondChunkRetract = await retractor.RetractChunks([w.contentItemChunks.singleSourceChunk.ID]);
        assert.deepEqual(secondChunkRetract, { EdgesRemoved: 0, ConceptsRemoved: 0 });
        recordAssertion('Idempotency verified: second GraphEvidenceRetractor.RetractChunks call removed 0 edges and 0 concepts');

        return {
            check: 'canon-wave0b-concept-retraction',
            platform: p,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        Metadata.Provider = origMetadataProvider;
        RunView.Provider = origRunViewProvider;
        await cleanup();
        if (!dbOverride) {
            await db.close();
        }
    }
}
