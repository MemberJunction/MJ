import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
    CLUSTER_DRIVER_CONTRACT_WORLD,
    countSeededClusterDriverContractWorldRecords,
} from '../world/cluster-driver-contract-world.mjs';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import { SimpleVectorService } from '../../AI/Vectors/Memory/dist/index.js';
import {
    BaseClusterAlgorithm,
    ClusteringEngine,
    DefaultClusterConfig,
    EnsureClusterDriversRegistered,
    InMemoryVectorSource,
    InProcessClusterDriver,
} from '../../AI/Clustering/dist/index.js';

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

export async function runClusterDriverContractCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const allAnalysisIds = [CLUSTER_DRIVER_CONTRACT_WORLD.seededAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = CLUSTER_DRIVER_CONTRACT_WORLD.seededClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = CLUSTER_DRIVER_CONTRACT_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = CLUSTER_DRIVER_CONTRACT_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = CLUSTER_DRIVER_CONTRACT_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'ClusterAnalysisCluster')} WHERE ${col(p, 'ID')} IN (${clusterIdsSql}) OR ${col(p, 'ClusterAnalysisID')} IN (${analysisIdsSql})`,
            `DELETE FROM ${tbl(p, 'ClusterAnalysis')} WHERE ${col(p, 'ID')} IN (${analysisIdsSql})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${roleIdsSql})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIdsSql})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIdsSql})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIdsSql})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${compIdsSql})`,
        ];
        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // ignore cleanup errors
            }
        }
    };

    try {
        await cleanup();

        // 1. Verify entity metadata exists
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Cluster Analysis', 'MJ: Cluster Analysis Clusters', 'MJ: Companies')`,
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Cluster Analysis'), 'MJ: Cluster Analysis entity must exist');
        assert.ok(entityByName.has('MJ: Cluster Analysis Clusters'), 'MJ: Cluster Analysis Clusters entity must exist');
        const analysisEntityId = entityByName.get('MJ: Cluster Analysis').ID;
        const clusterChildEntityId = entityByName.get('MJ: Cluster Analysis Clusters').ID;
        const companiesEntityId = entityByName.get('MJ: Companies')?.ID ?? null;
        recordAssertion('entity-metadata-verified');

        // 2. Seed Companies, Roles, EntityPermissions, Users, UserRoles, Seeded Analysis + Clusters
        for (const c of CLUSTER_DRIVER_CONTRACT_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`,
            );
        }
        for (const r of CLUSTER_DRIVER_CONTRACT_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`,
            );
            for (const eid of [analysisEntityId, clusterChildEntityId]) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                        `VALUES (${sqlLit(eid)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`,
                );
            }
        }
        for (const u of CLUSTER_DRIVER_CONTRACT_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`,
            );
        }
        const sa = CLUSTER_DRIVER_CONTRACT_WORLD.seededAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sa.ID)}, ${sqlLit(sa.Name)}, ${sqlLit(sa.Description)}, ${sqlLit(sa.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(sa.Algorithm)}, ${sqlLit(sa.Configuration)}, ${sqlLit(sa.Metrics)}, ${sqlLit(sa.ProjectedPoints)}, ${sqlLit(sa.Status)})`,
        );
        for (const sc of CLUSTER_DRIVER_CONTRACT_WORLD.seededClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(sc.ID)}, ${sqlLit(sc.ClusterAnalysisID)}, ${sc.ClusterIndex}, ${sqlLit(sc.Label)}, ${sc.MemberCount}, ${sqlLit(sc.Color)}, ${boolLit(p, sc.IsUserEdited)})`,
            );
        }
        recordAssertion(`world-seeded-${countSeededClusterDriverContractWorldRecords()}-records`);

        // 3. Resolve InProcessClusterDriver via ClassFactory and verify capabilities
        EnsureClusterDriversRegistered();
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance(BaseClusterAlgorithm, 'InProcess');
        assert.ok(driver instanceof InProcessClusterDriver, 'ClassFactory must instantiate InProcessClusterDriver');
        assert.ok(driver instanceof BaseClusterAlgorithm, 'InProcessClusterDriver must extend BaseClusterAlgorithm');
        assert.equal(driver.DriverKey, 'InProcess');
        assert.deepEqual(driver.Capabilities.SupportedAlgorithms, ['kmeans', 'dbscan']);
        assert.equal(driver.Capabilities.ExecutionMode, 'in-process');
        recordAssertion('classfactory-inprocess-driver-resolved');

        // 4. Functional Parity: K-Means and DBSCAN match direct SimpleVectorService
        const kmConfig = {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'euclidean',
            Seed: 42,
        };
        const driverKm = await driver.Cluster(CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors, kmConfig);
        const directKmSvc = new SimpleVectorService();
        directKmSvc.LoadVectors(
            CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors.map((v) => ({
                key: v.Key,
                vector: v.Vector,
                metadata: v.Metadata ?? {},
            })),
        );
        const directKm = await directKmSvc.KMeansClusterAsync(3, 100, 'euclidean', 0.0001, {
            Seed: 42,
            CollectTimings: true,
        });
        assert.deepEqual(driverKm.Clusters, directKm.clusters, 'K-Means clusters must match SimpleVectorService');
        assert.deepEqual(driverKm.Centroids, directKm.centroids, 'K-Means centroids must match SimpleVectorService');
        assert.equal(driverKm.Metadata?.Inertia, directKm.metadata?.inertia);
        assert.equal(driverKm.Metadata?.SilhouetteScore, directKm.metadata?.silhouetteScore);
        recordAssertion('inprocess-kmeans-parity-verified');

        const dbConfig = {
            ...DefaultClusterConfig(),
            Algorithm: 'dbscan',
            Epsilon: 0.1,
            MinPoints: 3,
            DistanceMetric: 'cosine',
            Seed: 42,
        };
        const driverDb = await driver.Cluster(CLUSTER_DRIVER_CONTRACT_WORLD.dbscanVectors, dbConfig);
        const directDbSvc = new SimpleVectorService();
        directDbSvc.LoadVectors(
            CLUSTER_DRIVER_CONTRACT_WORLD.dbscanVectors.map((v) => ({
                key: v.Key,
                vector: v.Vector,
                metadata: v.Metadata ?? {},
            })),
        );
        const directDb = await directDbSvc.DBSCANClusterAsync(0.1, 3, 'cosine', undefined, {
            Seed: 42,
            CollectTimings: true,
        });
        assert.deepEqual(driverDb.Clusters, directDb.clusters, 'DBSCAN clusters must match SimpleVectorService');
        assert.deepEqual(driverDb.Outliers, directDb.outliers, 'DBSCAN outliers must match SimpleVectorService');
        assert.equal(driverDb.Metadata?.SilhouetteScore, directDb.metadata?.silhouetteScore);
        recordAssertion('inprocess-dbscan-parity-verified');

        // 5. Cross-stack persistence & RLS checks via ClusteringEngine
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(analysisEntityId)}, ${sqlLit(clusterChildEntityId)})`,
        );
        const hasPerm = (entityId, user, permField) => {
            if (!user) return false;
            const roleIds = new Set((user.UserRoles ?? []).map((ur) => String(ur.RoleID).toLowerCase()));
            return permRows.some(
                (r) =>
                    String(r.EntityID).toLowerCase() === String(entityId).toLowerCase() &&
                    roleIds.has(String(r.RoleID).toLowerCase()) &&
                    Boolean(r[permField]),
            );
        };

        const createDbEntityProxy = (entityName, entityId, contextUser) => {
            const state = {};
            const latestResult = { CompleteMessage: '' };
            if (entityName === 'MJ: Cluster Analysis') {
                return {
                    get ID() { return state.ID; },
                    set ID(v) { state.ID = v; },
                    get Name() { return state.Name; },
                    set Name(v) { state.Name = v; },
                    get UserID() { return state.UserID; },
                    set UserID(v) { state.UserID = v; },
                    get EntityID() { return state.EntityID ?? null; },
                    set EntityID(v) { state.EntityID = v; },
                    get Algorithm() { return state.Algorithm; },
                    set Algorithm(v) { state.Algorithm = v; },
                    get Configuration() { return state.Configuration ?? null; },
                    set Configuration(v) { state.Configuration = v; },
                    get Metrics() { return state.Metrics ?? null; },
                    set Metrics(v) { state.Metrics = v; },
                    get ProjectedPoints() { return state.ProjectedPoints ?? null; },
                    set ProjectedPoints(v) { state.ProjectedPoints = v; },
                    get ViewportState() { return state.ViewportState ?? null; },
                    set ViewportState(v) { state.ViewportState = v; },
                    get Status() { return state.Status; },
                    set Status(v) { state.Status = v; },
                    get LatestResult() { return latestResult; },
                    async Load(id) {
                        if (!hasPerm(entityId, contextUser, 'CanRead')) {
                            latestResult.CompleteMessage = 'Permission denied: CanRead=false on MJ: Cluster Analysis';
                            return false;
                        }
                        const rows = await db.query(
                            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'UserID')} AS "UserID", ` +
                                `${col(p, 'EntityID')} AS "EntityID", ${col(p, 'Algorithm')} AS "Algorithm", ` +
                                `${col(p, 'Configuration')} AS "Configuration", ${col(p, 'Metrics')} AS "Metrics", ` +
                                `${col(p, 'ProjectedPoints')} AS "ProjectedPoints", ${col(p, 'Status')} AS "Status" ` +
                                `FROM ${tbl(p, 'ClusterAnalysis')} WHERE ${col(p, 'ID')} = ${sqlLit(id)}`,
                        );
                        if (rows.length === 0) return false;
                        Object.assign(state, rows[0]);
                        return true;
                    },
                    async Save() {
                        if (!hasPerm(entityId, contextUser, 'CanCreate')) {
                            latestResult.CompleteMessage = 'Permission denied: CanCreate=false on MJ: Cluster Analysis';
                            return false;
                        }
                        const id = state.ID ?? crypto.randomUUID();
                        state.ID = id;
                        createdAnalysisIds.push(id);
                        await db.query(
                            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                                `VALUES (${sqlLit(id)}, ${sqlLit(state.Name)}, ${sqlLit(state.UserID)}, ${sqlLit(state.EntityID)}, ${sqlLit(state.Algorithm)}, ${sqlLit(state.Configuration)}, ${sqlLit(state.Metrics)}, ${sqlLit(state.ProjectedPoints)}, ${sqlLit(state.Status ?? 'Complete')})`,
                        );
                        return true;
                    },
                };
            }
            if (entityName === 'MJ: Cluster Analysis Clusters') {
                return {
                    get ID() { return state.ID; },
                    set ID(v) { state.ID = v; },
                    get ClusterAnalysisID() { return state.ClusterAnalysisID; },
                    set ClusterAnalysisID(v) { state.ClusterAnalysisID = v; },
                    get ClusterIndex() { return state.ClusterIndex; },
                    set ClusterIndex(v) { state.ClusterIndex = v; },
                    get Label() { return state.Label ?? null; },
                    set Label(v) { state.Label = v; },
                    get MemberCount() { return state.MemberCount; },
                    set MemberCount(v) { state.MemberCount = v; },
                    get Color() { return state.Color ?? null; },
                    set Color(v) { state.Color = v; },
                    get IsUserEdited() { return Boolean(state.IsUserEdited); },
                    set IsUserEdited(v) { state.IsUserEdited = v; },
                    get LatestResult() { return latestResult; },
                    async Save() {
                        if (!hasPerm(entityId, contextUser, 'CanCreate')) {
                            latestResult.CompleteMessage = 'Permission denied: CanCreate=false on MJ: Cluster Analysis Clusters';
                            return false;
                        }
                        const id = state.ID ?? crypto.randomUUID();
                        state.ID = id;
                        await db.query(
                            `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                                `VALUES (${sqlLit(id)}, ${sqlLit(state.ClusterAnalysisID)}, ${state.ClusterIndex}, ${sqlLit(state.Label)}, ${state.MemberCount}, ${sqlLit(state.Color)}, ${boolLit(p, Boolean(state.IsUserEdited))})`,
                        );
                        return true;
                    },
                };
            }
            throw new Error(`Unsupported entity: ${entityName}`);
        };

        const analysisEntityInfo = {
            ID: analysisEntityId,
            Name: 'MJ: Cluster Analysis',
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
            FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
            GetUserPermisions(user) {
                const info = new EntityUserPermissionInfo();
                info.CanRead = hasPerm(analysisEntityId, user, 'CanRead');
                info.CanCreate = hasPerm(analysisEntityId, user, 'CanCreate');
                info.CanUpdate = hasPerm(analysisEntityId, user, 'CanUpdate');
                return info;
            },
        };

        const liveProvider = {
            ProviderType: 'Network',
            Entities: [analysisEntityInfo],
            EntityByID: (id) => (String(id).toLowerCase() === String(analysisEntityId).toLowerCase() ? analysisEntityInfo : undefined),
            EntityByName: (name) => (name.toLowerCase() === 'mj: cluster analysis' ? analysisEntityInfo : undefined),
            async GetEntityObject(entityName, contextUser) {
                const eid = entityName === 'MJ: Cluster Analysis Clusters' ? clusterChildEntityId : analysisEntityId;
                return createDbEntityProxy(entityName, eid, contextUser);
            },
        };

        const makeUserInfo = (seedUser) =>
            new UserInfo(null, {
                ID: seedUser.ID,
                Name: seedUser.Name,
                Email: seedUser.Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: seedUser.RoleID, Role: '' }],
            });

        const operator = makeUserInfo(CLUSTER_DRIVER_CONTRACT_WORLD.users[1]);
        const viewer = makeUserInfo(CLUSTER_DRIVER_CONTRACT_WORLD.users[2]);
        const restricted = makeUserInfo(CLUSTER_DRIVER_CONTRACT_WORLD.users[3]);

        const engine = new ClusteringEngine();
        const kmSource = new InMemoryVectorSource(CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors);
        const engineRun = await engine.RunPipeline(
            {
                ...kmConfig,
                EntityName: 'MJ: Companies',
                EntityID: companiesEntityId ?? undefined,
                SkipProjection: true,
            },
            kmSource,
            operator,
        );
        const savedId = await engine.SaveAnalysis(
            engineRun,
            kmConfig,
            { Name: 'CL3 Driver Contract Verification Run', UserID: operator.ID },
            operator,
            liveProvider,
        );
        assert.ok(savedId, 'Operator with CanCreate must save ClusterAnalysis');

        const reloadedByViewer = await engine.ReloadAndRunAnalysis(savedId, kmSource, viewer, liveProvider);
        assert.ok(reloadedByViewer, 'Viewer with CanRead must reload ClusterAnalysis');
        assert.deepEqual(reloadedByViewer.Clusters, engineRun.Clusters);
        recordAssertion('cross-stack-persistence-and-reload-verified');

        // 6. Adversarial Boundaries: RLS denial, unregistered driver key, AbortSignal, invalid Seed/TimeoutMs
        assert.equal(await engine.LoadAnalysisConfig(savedId, restricted, liveProvider), null);
        assert.equal(
            await engine.SaveAnalysis(engineRun, kmConfig, { Name: 'Denied Viewer Save', UserID: viewer.ID }, viewer, liveProvider),
            null,
        );

        assert.throws(
            () => MJGlobal.Instance.ClassFactory.CreateInstance(BaseClusterAlgorithm, 'MissingDriverKey'),
            /RequiresSubclass/,
        );
        const tryMissing = MJGlobal.Instance.ClassFactory.TryCreateInstance(BaseClusterAlgorithm, 'MissingDriverKey');
        assert.equal(tryMissing.Resolved, false);
        assert.equal(tryMissing.Instance, null);

        const aborted = new AbortController();
        aborted.abort(new Error('Integration test abort'));
        await assert.rejects(
            () => driver.Cluster(CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors, kmConfig, { AbortSignal: aborted.signal }),
            /Integration test abort/,
        );
        await assert.rejects(
            () => driver.Cluster(CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors, { ...kmConfig, Seed: Number.NaN }),
            /Seed/,
        );
        await assert.rejects(
            () => driver.Cluster(CLUSTER_DRIVER_CONTRACT_WORLD.kmeansVectors, kmConfig, { TimeoutMs: -1 }),
            /TimeoutMs/,
        );
        recordAssertion('adversarial-rls-and-driver-boundaries-verified');

        return {
            check: 'cluster-driver-contract',
            platform: p,
            passed: true,
            seedRecordCount: countSeededClusterDriverContractWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
