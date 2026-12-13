import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
    CLUSTERING_DRIVER_SELECTION_WORLD,
    countSeededClusteringDriverSelectionWorldRecords,
} from '../world/clustering-driver-selection-world.mjs';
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

const INTEGRATION_LARGE_DRIVER_KEY = 'IntegrationLargeScaleKMeans';

class IntegrationLargeScaleKMeansDriver extends BaseClusterAlgorithm {
    get DriverKey() {
        return INTEGRATION_LARGE_DRIVER_KEY;
    }

    get Capabilities() {
        return {
            SupportedAlgorithms: ['kmeans'],
            SupportedMetrics: ['cosine', 'euclidean'],
            SupportsAutoK: false,
            SupportsStreaming: true,
            SupportsCancellation: true,
            SupportsDeterministicSeed: true,
            ExecutionMode: 'remote',
        };
    }

    async DoCluster(vectors, config, context) {
        context?.OnProgress?.(0, 'Running integration large-scale driver');
        const k = Math.min(Math.max(1, config.K ?? 3), Math.max(1, vectors.length));
        const clusters = new Map();
        for (let i = 0; i < vectors.length; i++) {
            const bucket = i % k;
            const list = clusters.get(bucket) ?? [];
            list.push(vectors[i].Key);
            clusters.set(bucket, list);
        }
        context?.OnProgress?.(1, 'Completed integration large-scale driver');
        return {
            Clusters: clusters,
            Metadata: {
                Metric: config.DistanceMetric,
                Iterations: 2,
                Inertia: 1.0,
                SilhouetteScore: 0.77,
                SilhouetteSampled: false,
                SilhouetteSampleSize: vectors.length,
                ClusterDurationMs: 2.0,
                SilhouetteDurationMs: 0.5,
                ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
            },
        };
    }
}

export async function runClusteringDriverSelectionCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const allAnalysisIds = [CLUSTERING_DRIVER_SELECTION_WORLD.seededAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = CLUSTERING_DRIVER_SELECTION_WORLD.seededClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = CLUSTERING_DRIVER_SELECTION_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = CLUSTERING_DRIVER_SELECTION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = CLUSTERING_DRIVER_SELECTION_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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
        for (const c of CLUSTERING_DRIVER_SELECTION_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`,
            );
        }
        for (const r of CLUSTERING_DRIVER_SELECTION_WORLD.roles) {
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
        for (const u of CLUSTERING_DRIVER_SELECTION_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`,
            );
        }
        const sa = CLUSTERING_DRIVER_SELECTION_WORLD.seededAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sa.ID)}, ${sqlLit(sa.Name)}, ${sqlLit(sa.Description)}, ${sqlLit(sa.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(sa.Algorithm)}, ${sqlLit(sa.Configuration)}, ${sqlLit(sa.Metrics)}, ${sqlLit(sa.ProjectedPoints)}, ${sqlLit(sa.Status)})`,
        );
        for (const sc of CLUSTERING_DRIVER_SELECTION_WORLD.seededClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(sc.ID)}, ${sqlLit(sc.ClusterAnalysisID)}, ${sc.ClusterIndex}, ${sqlLit(sc.Label)}, ${sc.MemberCount}, ${sqlLit(sc.Color)}, ${boolLit(p, sc.IsUserEdited)})`,
            );
        }
        recordAssertion(`world-seeded-${countSeededClusteringDriverSelectionWorldRecords()}-records`);

        // 3. Build permission-enforcing provider & UserInfo principals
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

        const operator = makeUserInfo(CLUSTERING_DRIVER_SELECTION_WORLD.users[1]);
        const viewer = makeUserInfo(CLUSTERING_DRIVER_SELECTION_WORLD.users[2]);
        const restricted = makeUserInfo(CLUSTERING_DRIVER_SELECTION_WORLD.users[3]);

        // 4. Fallback to InProcess before any large-scale driver is registered + small-n parity with SimpleVectorService
        EnsureClusterDriversRegistered();
        const engine = new ClusteringEngine();
        const kmSource = new InMemoryVectorSource(CLUSTERING_DRIVER_SELECTION_WORLD.kmeansVectors);

        const hadIntegrationLargeDriver = Boolean(
            MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, INTEGRATION_LARGE_DRIVER_KEY),
        );
        if (!hadIntegrationLargeDriver) {
            const fallbackAboveThresholdConfig = {
                ...DefaultClusterConfig(),
                Algorithm: 'kmeans',
                K: 3,
                DistanceMetric: 'euclidean',
                LargeScaleThreshold: 10,
                Seed: 42,
                NameClusters: false,
            };
            assert.ok(
                engine.ResolveDriver(fallbackAboveThresholdConfig, 18) instanceof InProcessClusterDriver,
                'Above-threshold run must fall back to InProcessClusterDriver when no large-scale driver is registered',
            );
        }

        const smallNConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Companies',
            EntityID: companiesEntityId ?? undefined,
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'euclidean',
            LargeScaleThreshold: 25, // 18 vectors <= 25 => resolves InProcessClusterDriver
            Seed: 42,
            NameClusters: false,
        };
        assert.ok(engine.ResolveDriver(smallNConfig, 18) instanceof InProcessClusterDriver);
        const smallNRun = await engine.RunPipeline(smallNConfig, kmSource, operator);
        assert.equal(smallNRun.Metrics.DriverKey, 'InProcess');

        const directSvc = new SimpleVectorService();
        directSvc.LoadVectors(
            CLUSTERING_DRIVER_SELECTION_WORLD.kmeansVectors.map((v) => ({
                key: v.Key,
                vector: v.Vector,
                metadata: v.Metadata ?? {},
            })),
        );
        const directResult = await directSvc.KMeansClusterAsync(3, 100, 'euclidean', 0.0001, {
            Seed: 42,
            CollectTimings: true,
        });
        assert.equal(smallNRun.Metrics.SilhouetteScore, directResult.metadata?.silhouetteScore);
        assert.equal(smallNRun.Clusters.length, 3);
        recordAssertion('inprocess-fallback-and-small-n-parity-verified');

        // 5. Register a large-scale ClassFactory driver and verify threshold routing + persistence + reload
        if (!MJGlobal.Instance.ClassFactory.GetRegistration(BaseClusterAlgorithm, INTEGRATION_LARGE_DRIVER_KEY)) {
            MJGlobal.Instance.ClassFactory.Register(
                BaseClusterAlgorithm,
                IntegrationLargeScaleKMeansDriver,
                INTEGRATION_LARGE_DRIVER_KEY,
            );
        }

        const thresholdConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Companies',
            EntityID: companiesEntityId ?? undefined,
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'euclidean',
            LargeScaleThreshold: 12,
            LargeScaleDriverKey: INTEGRATION_LARGE_DRIVER_KEY,
            Seed: 42,
            NameClusters: false,
        };
        // <= 12 uses InProcess; > 12 routes to IntegrationLargeScaleKMeans
        assert.equal(engine.ResolveDriver(thresholdConfig, 12).DriverKey, 'InProcess');
        assert.equal(engine.ResolveDriver(thresholdConfig, 18).DriverKey, INTEGRATION_LARGE_DRIVER_KEY);
        // Explicit DriverKey overrides threshold
        assert.equal(engine.ResolveDriver({ ...thresholdConfig, DriverKey: 'InProcess' }, 18).DriverKey, 'InProcess');

        const routedRun = await engine.RunPipeline(thresholdConfig, kmSource, operator);
        assert.equal(routedRun.Metrics.DriverKey, INTEGRATION_LARGE_DRIVER_KEY);
        assert.equal(routedRun.Points.length, 18);
        assert.equal(routedRun.Clusters.length, 3);
        recordAssertion('threshold-routing-and-pipeline-verified');

        const savedId = await engine.SaveAnalysis(
            routedRun,
            thresholdConfig,
            { Name: 'CL4 Routed Analysis', UserID: operator.ID },
            operator,
            liveProvider,
        );
        assert.ok(savedId, 'Operator with CanCreate must persist routed ClusterAnalysis');

        const reloadedByViewer = await engine.ReloadAndRunAnalysis(savedId, kmSource, viewer, liveProvider);
        assert.ok(reloadedByViewer, 'Viewer with CanRead must reload persisted routed ClusterAnalysis');
        assert.equal(reloadedByViewer.Config.LargeScaleThreshold, 12);
        assert.equal(reloadedByViewer.Config.LargeScaleDriverKey, INTEGRATION_LARGE_DRIVER_KEY);
        assert.equal(reloadedByViewer.Metrics.DriverKey, INTEGRATION_LARGE_DRIVER_KEY);
        assert.deepEqual(reloadedByViewer.Clusters, routedRun.Clusters);
        recordAssertion('cross-stack-persistence-and-reload-verified');

        // 6. Adversarial Boundaries: RLS denial, unregistered DriverKey, DBSCAN fallback, MaxInProcessVectors ceiling
        assert.equal(await engine.LoadAnalysisConfig(savedId, restricted, liveProvider), null);
        assert.equal(
            await engine.SaveAnalysis(routedRun, thresholdConfig, { Name: 'Denied Viewer Save', UserID: viewer.ID }, viewer, liveProvider),
            null,
        );

        assert.throws(
            () => engine.ResolveDriver({ ...thresholdConfig, DriverKey: 'NonExistentIntegrationDriver' }, 18),
            /is not registered/,
        );

        // DBSCAN is not supported by IntegrationLargeScaleKMeans -> falls back to InProcess
        const dbscanConfig = {
            ...DefaultClusterConfig(),
            Algorithm: 'dbscan',
            Epsilon: 0.1,
            MinPoints: 3,
            DistanceMetric: 'cosine',
            LargeScaleThreshold: 4,
            LargeScaleDriverKey: INTEGRATION_LARGE_DRIVER_KEY,
            Seed: 42,
        };
        assert.equal(engine.ResolveDriver(dbscanConfig, 7).DriverKey, 'InProcess');

        // MaxInProcessVectors fails fast when falling back to InProcess above ceiling
        assert.throws(
            () => engine.ResolveDriver({ ...dbscanConfig, MaxInProcessVectors: 5 }, 7),
            /exceeds MaxInProcessVectors \(5\)/,
        );
        recordAssertion('adversarial-rls-and-driver-boundaries-verified');

        return {
            check: 'clustering-driver-selection',
            platform: p,
            passed: true,
            seedRecordCount: countSeededClusteringDriverSelectionWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
