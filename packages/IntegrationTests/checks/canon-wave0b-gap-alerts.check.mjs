import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CANON_WAVE0B_GAP_ALERTS_WORLD } from '../world/canon-wave0b-gap-alerts-world.mjs';
import {
    Metadata,
    RunView,
    SetProvider,
} from '../../MJCore/dist/index.js';
import {
    CanonGraphEngine,
    GraphEngine,
} from '../../MJCoreEntities/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import { GetGraphContextAction } from '../../Actions/CoreActions/dist/index.js';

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

export async function runCanonWave0bGapAlertsCheck(dbOverride = null) {
    const cfg = resolveConnectionConfig();
    const db = dbOverride ?? createRawDbClient(cfg);
    const p = db.platform;
    const w = CANON_WAVE0B_GAP_ALERTS_WORLD;
    const assertions = [];
    const recordAssertion = (label) => assertions.push(label);

    const cleanup = async () => {
        const conceptIds = w.graphConcepts.map((c) => sqlLit(c.ID)).join(',');
        const permIds = Object.values(w.graphPermissions).map(sqlLit).join(',');
        const epIds = Object.values(w.entityPermissions).map(sqlLit).join(',');
        const userIds = Object.values(w.users).map((u) => sqlLit(u.ID)).join(',');
        const roleIds = Object.values(w.roles).map((r) => sqlLit(r.ID)).join(',');
        const stmts = [
            `DELETE FROM ${tbl(p, 'AuditLog')} WHERE ${col(p, 'RecordID')} = ${sqlLit(w.graph.ID)} OR ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'GraphConcept')} WHERE ${col(p, 'ID')} IN (${conceptIds})`,
            `DELETE FROM ${tbl(p, 'GraphPermission')} WHERE ${col(p, 'ID')} IN (${permIds}) OR ${col(p, 'GraphID')} = ${sqlLit(w.graph.ID)}`,
            `DELETE FROM ${tbl(p, 'Graph')} WHERE ${col(p, 'ID')} = ${sqlLit(w.graph.ID)}`,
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
                // ignore best-effort cleanup when rows do not exist
            }
        }
    };

    const origMetadataProvider = Metadata.Provider;
    const origRunViewProvider = RunView.Provider;

    try {
        await cleanup();

        // 1. Seed multi-entity world (Company, Roles, EntityPermissions, Users, Graph, GraphPermissions, Concepts)
        const roleRows = await db.query(`SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Role')}`);
        const uiRole = roleRows.find((r) => String(r.Name).trim().toLowerCase() === 'ui');
        assert.ok(uiRole, 'UI role must exist in database');

        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Audit Logs', 'MJ: Graphs', 'MJ: Graph Concepts', 'MJ: Graph Edges')`,
        );
        const entityIdByName = new Map(entityRows.map((r) => [r.Name, r.ID]));
        const auditLogsEntityId = entityIdByName.get('MJ: Audit Logs');
        const graphsEntityId = entityIdByName.get('MJ: Graphs');
        const conceptsEntityId = entityIdByName.get('MJ: Graph Concepts');
        const edgesEntityId = entityIdByName.get('MJ: Graph Edges');
        assert.ok(auditLogsEntityId && graphsEntityId && conceptsEntityId && edgesEntityId, 'Core AuditLog and Graph entities must exist');

        const [canonTypeRow] = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphType')} WHERE ${col(p, 'IsCanon')} = ${boolLit(p, true)} ORDER BY ${col(p, 'ID')}`,
        );
        const [conceptTypeRow] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'GraphConceptType')} ORDER BY ${col(p, 'ID')}`);
        assert.ok(canonTypeRow && conceptTypeRow, 'GraphType (Canon) and GraphConceptType metadata must exist');

        await db.query(
            `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) VALUES (${sqlLit(w.company.ID)}, ${sqlLit(w.company.Name)}, ${sqlLit(w.company.Description)}, ${sqlLit(w.company.Website)})`,
        );

        for (const role of Object.values(w.roles)) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(role.ID)}, ${sqlLit(role.Name)}, ${sqlLit(role.Description)})`,
            );
        }

        // Grant Steward Read on MJ: Audit Logs; grant Analyst Read on Graph entities (NOT on MJ: Audit Logs)
        const epInserts = [
            { id: w.entityPermissions.stewardReadAuditLogs, entityId: auditLogsEntityId, roleId: w.roles.steward.ID },
            { id: w.entityPermissions.analystReadGraphs, entityId: graphsEntityId, roleId: w.roles.analyst.ID },
            { id: w.entityPermissions.analystReadConcepts, entityId: conceptsEntityId, roleId: w.roles.analyst.ID },
            { id: w.entityPermissions.analystReadEdges, entityId: edgesEntityId, roleId: w.roles.analyst.ID },
        ];
        for (const ep of epInserts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'ID')}, ${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) VALUES (${sqlLit(ep.id)}, ${sqlLit(ep.entityId)}, ${sqlLit(ep.roleId)}, ${boolLit(p, true)}, ${boolLit(p, false)}, ${boolLit(p, false)}, ${boolLit(p, false)})`,
            );
        }

        const userSpecs = [
            { user: w.users.analyst, roleIds: [uiRole.ID, w.roles.analyst.ID] },
            { user: w.users.steward, roleIds: [uiRole.ID, w.roles.steward.ID] },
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
            `INSERT INTO ${tbl(p, 'Graph')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'GraphTypeID')}, ${col(p, 'LoadMode')}, ${col(p, 'Status')}) VALUES (${sqlLit(w.graph.ID)}, ${sqlLit(w.graph.Name)}, ${sqlLit(w.graph.Description)}, ${sqlLit(canonTypeRow.ID)}, 'Preload', 'Active')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.analystUse)}, ${sqlLit(w.graph.ID)}, NULL, ${sqlLit(w.roles.analyst.ID)}, 'Use')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'GraphPermission')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'UserID')}, ${col(p, 'RoleID')}, ${col(p, 'PermissionLevel')}) VALUES (${sqlLit(w.graphPermissions.stewardApprove)}, ${sqlLit(w.graph.ID)}, NULL, ${sqlLit(w.roles.steward.ID)}, 'Approve')`,
        );

        for (const concept of w.graphConcepts) {
            await db.query(
                `INSERT INTO ${tbl(p, 'GraphConcept')} (${col(p, 'ID')}, ${col(p, 'GraphID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'ConceptTypeID')}, ${col(p, 'Status')}) VALUES (${sqlLit(concept.ID)}, ${sqlLit(w.graph.ID)}, ${sqlLit(concept.Name)}, ${sqlLit(concept.Description)}, ${sqlLit(conceptTypeRow.ID)}, ${sqlLit(concept.Status)})`,
            );
        }
        recordAssertion('Multi-entity Wave 0b gap alert world seeded (Company, Roles, EntityPermissions, Users, Graph, GraphPermissions, 3 Concepts)');

        // 2. Boot real DataProvider + UserCache + GraphEngine + CanonGraphEngine
        const provider = await setupLiveDataProvider(cfg, db);
        const systemUser = UserCache.Instance.GetSystemUser();
        const analystUser = UserCache.Instance.UserByID(w.users.analyst.ID);
        const stewardUser = UserCache.Instance.UserByID(w.users.steward.ID);
        assert.ok(systemUser, 'System user must be present in UserCache');
        assert.ok(analystUser && stewardUser, 'Seeded Analyst and Steward users must resolve from UserCache');

        await GraphEngine.Instance.Config(true, systemUser, provider);
        await CanonGraphEngine.Instance.EnsureConfigured(systemUser, provider);

        // 3. S3-AC-1: Verify seeded AuditLogType records exist in provider metadata
        const noMatchAuditType = provider.AuditLogTypes.find(
            (t) => (t.Name ?? '').trim().toLowerCase() === w.auditLogTypeNames.noMatch.toLowerCase(),
        );
        const ambiguousAuditType = provider.AuditLogTypes.find(
            (t) => (t.Name ?? '').trim().toLowerCase() === w.auditLogTypeNames.ambiguousConcept.toLowerCase(),
        );
        assert.ok(noMatchAuditType, `AuditLogType '${w.auditLogTypeNames.noMatch}' must be synced into ${cfg.database}`);
        assert.ok(ambiguousAuditType, `AuditLogType '${w.auditLogTypeNames.ambiguousConcept}' must be synced into ${cfg.database}`);
        assert.equal(noMatchAuditType.ID.toUpperCase(), w.auditLogTypeIDs.noMatch);
        assert.equal(ambiguousAuditType.ID.toUpperCase(), w.auditLogTypeIDs.ambiguousConcept);
        recordAssertion('S3-AC-1: Graph Context No Match and Graph Context Ambiguous Concept AuditLogTypes verified in live DB metadata');

        // 4. Resolve Get Graph Context action via ClassFactory
        void GetGraphContextAction;
        const action = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Get Graph Context');
        assert.ok(action, 'Get Graph Context action must resolve from MJGlobal ClassFactory');

        // 5. Execute Get Graph Context for NO_MATCH, AMBIGUOUS_CONCEPT, and SUCCESS as non-admin Analyst user
        const noMatchRes = await action.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graph.Name },
                { Name: 'Question', Type: 'Input', Value: w.questions.noMatch },
            ],
        });
        assert.equal(noMatchRes.Success, true);
        assert.equal(noMatchRes.ResultCode, 'NO_MATCH');

        const ambiguousRes = await action.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graph.Name },
                { Name: 'Question', Type: 'Input', Value: w.questions.ambiguous },
            ],
        });
        assert.equal(ambiguousRes.Success, true);
        assert.equal(ambiguousRes.ResultCode, 'AMBIGUOUS_CONCEPT');

        const matchedRes = await action.Run({
            ContextUser: analystUser,
            Provider: provider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graph.Name },
                { Name: 'Question', Type: 'Input', Value: w.questions.matched },
            ],
        });
        assert.equal(matchedRes.Success, true);
        assert.equal(matchedRes.ResultCode, 'SUCCESS');
        recordAssertion('S3-AC-2 (live execution): Get Graph Context returned NO_MATCH, AMBIGUOUS_CONCEPT, and SUCCESS for Analyst caller');

        // 6. S3-AC-3 & S3-AC-2: Steward (distinct from Analyst) lists MJ: Audit Logs via RunView (ResultType: 'simple')
        const rv = new RunView();
        const stewardLogsRes = await rv.RunView(
            {
                EntityName: 'MJ: Audit Logs',
                ExtraFilter: `RecordID = '${w.graph.ID}'`,
                OrderBy: '__mj_CreatedAt ASC',
                ResultType: 'simple',
            },
            stewardUser,
        );
        assert.equal(stewardLogsRes.Success, true, `Steward RunView on MJ: Audit Logs failed: ${stewardLogsRes.ErrorMessage}`);
        assert.equal(stewardLogsRes.Results.length, 2, 'Expected exactly 2 audit rows (NO_MATCH + AMBIGUOUS_CONCEPT) and 0 for SUCCESS');

        const parsedRows = stewardLogsRes.Results.map((r) => ({
            ...r,
            parsedDetails: JSON.parse(r.Details),
        }));
        const noMatchRow = parsedRows.find((r) => String(r.AuditLogTypeID).toUpperCase() === w.auditLogTypeIDs.noMatch);
        const ambiguousRow = parsedRows.find((r) => String(r.AuditLogTypeID).toUpperCase() === w.auditLogTypeIDs.ambiguousConcept);
        assert.ok(noMatchRow, 'Steward must find the NO_MATCH audit log row');
        assert.ok(ambiguousRow, 'Steward must find the AMBIGUOUS_CONCEPT audit log row');

        assert.deepEqual(noMatchRow.parsedDetails, {
            graphName: w.graph.Name,
            question: w.questions.noMatch,
            resolution: 'NO_MATCH',
            candidates: [],
            userId: analystUser.ID,
        });
        assert.equal(String(noMatchRow.UserID).toLowerCase(), analystUser.ID.toLowerCase());
        assert.equal(String(noMatchRow.EntityID).toLowerCase(), String(graphsEntityId).toLowerCase());

        assert.equal(ambiguousRow.parsedDetails.graphName, w.graph.Name);
        assert.equal(ambiguousRow.parsedDetails.question, w.questions.ambiguous);
        assert.equal(ambiguousRow.parsedDetails.resolution, 'AMBIGUOUS_CONCEPT');
        assert.equal(ambiguousRow.parsedDetails.userId, analystUser.ID);
        assert.equal(ambiguousRow.parsedDetails.candidates.length, 2);
        const candidateNames = ambiguousRow.parsedDetails.candidates.map((c) => c.Name).sort();
        assert.deepEqual(candidateNames, ['Quarterly Churn Rate', 'Quarterly Renewal Rate']);
        recordAssertion('S3-AC-3: Steward listed NO_MATCH & AMBIGUOUS_CONCEPT MJ: Audit Logs rows via RunView (ResultType: simple) with full payloads and zero SUCCESS alerts');

        // 7. S3-AC-2 fault isolation: simulate missing AuditLogType / broken provider and verify action still succeeds
        const brokenProvider = {
            Entities: provider.Entities,
            Roles: provider.Roles,
            AuditLogTypes: [],
            EntityByName: (name) => provider.EntityByName(name),
            GetEntityObject: async () => {
                throw new Error('simulated audit write failure');
            },
            RunView: (params, u) => provider.RunView(params, u),
        };
        const faultIsolatedRes = await action.Run({
            ContextUser: analystUser,
            Provider: brokenProvider,
            Params: [
                { Name: 'GraphName', Type: 'Input', Value: w.graph.Name },
                { Name: 'Question', Type: 'Input', Value: 'fault isolation probe question' },
            ],
        });
        assert.equal(faultIsolatedRes.Success, true);
        assert.equal(faultIsolatedRes.ResultCode, 'NO_MATCH');
        recordAssertion('S3-AC-2 (fault isolation): Get Graph Context succeeded normally when audit logging metadata/persistence failed');

        return {
            check: 'canon-wave0b-gap-alerts',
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
