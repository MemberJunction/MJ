import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { CLUSTER_SEED_WORLD, countSeededClusterSeedWorldRecords } from '../world/cluster-seed-reproducibility-world.mjs';
import { EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import { CreateSeededRandom, DEFAULT_SILHOUETTE_SAMPLE_SIZE } from '../../AI/Vectors/Memory/dist/index.js';
import { ClusteringEngine, InMemoryVectorSource, DefaultClusterConfig } from '../../AI/Clustering/dist/index.js';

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

function buildLargeSampleDataset(count, seed) {
    const rng = CreateSeededRandom(seed);
    const centers = [
        [12, 0, 0, 0],
        [0, 12, 0, 0],
        [0, 0, 12, 0],
        [0, 0, 0, 12],
    ];
    const items = [];
    for (let i = 0; i < count; i++) {
        const c = centers[i % centers.length];
        items.push({
            Key: `large-rec-${i}`,
            Label: `Large Record ${i}`,
            Vector: c.map((val) => val + (rng() - 0.5) * 0.6),
            Metadata: { cohort: i % centers.length },
        });
    }
    return items;
}

export async function runClusterSeedReproducibilityCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const allAnalysisIds = [CLUSTER_SEED_WORLD.legacyAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = CLUSTER_SEED_WORLD.legacyClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = CLUSTER_SEED_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = CLUSTER_SEED_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = CLUSTER_SEED_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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
                // ignore best-effort cleanup errors
            }
        }
    };

    try {
        await cleanup();

        // 1. Verify MJ: Cluster Analysis and MJ: Cluster Analysis Clusters entities exist
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Cluster Analysis', 'MJ: Cluster Analysis Clusters', 'MJ: Companies')`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Cluster Analysis'), 'MJ: Cluster Analysis entity must exist in metadata');
        assert.ok(entityByName.has('MJ: Cluster Analysis Clusters'), 'MJ: Cluster Analysis Clusters entity must exist in metadata');
        const analysisEntityId = entityByName.get('MJ: Cluster Analysis').ID;
        const clusterChildEntityId = entityByName.get('MJ: Cluster Analysis Clusters').ID;
        const companiesEntityId = entityByName.get('MJ: Companies')?.ID ?? null;
        recordAssertion('cluster-entity-metadata-verified');

        // 2. Seed organizations, roles, permissions, users, and legacy pre-seed ClusterAnalysis
        for (const c of CLUSTER_SEED_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of CLUSTER_SEED_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            for (const eid of [analysisEntityId, clusterChildEntityId]) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                        `VALUES (${sqlLit(eid)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
                );
            }
        }

        for (const u of CLUSTER_SEED_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            if (u.RoleID) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                        `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
                );
            }
        }

        const la = CLUSTER_SEED_WORLD.legacyAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(la.ID)}, ${sqlLit(la.Name)}, ${sqlLit(la.Description)}, ${sqlLit(la.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(la.Algorithm)}, ${sqlLit(la.Configuration)}, ${sqlLit(la.Metrics)}, ${sqlLit(la.ProjectedPoints)}, ${sqlLit(la.Status)})`
        );
        for (const lc of CLUSTER_SEED_WORLD.legacyClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(lc.ID)}, ${sqlLit(lc.ClusterAnalysisID)}, ${lc.ClusterIndex}, ${sqlLit(lc.Label)}, ${lc.MemberCount}, ${sqlLit(lc.Color)}, ${boolLit(p, lc.IsUserEdited)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededClusterSeedWorldRecords()}-records`);

        // 3. Wire live provider backed by DB queries + EntityPermission enforcement
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(analysisEntityId)}, ${sqlLit(clusterChildEntityId)})`
        );

        const hasPerm = (entityId, user, permField) => {
            if (!user) return false;
            const roleIds = new Set((user.UserRoles ?? []).map((ur) => String(ur.RoleID).toLowerCase()));
            return permRows.some(
                (r) =>
                    String(r.EntityID).toLowerCase() === String(entityId).toLowerCase() &&
                    roleIds.has(String(r.RoleID).toLowerCase()) &&
                    Boolean(r[permField])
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
                                `FROM ${tbl(p, 'ClusterAnalysis')} WHERE ${col(p, 'ID')} = ${sqlLit(id)}`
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
                                `VALUES (${sqlLit(id)}, ${sqlLit(state.Name)}, ${sqlLit(state.UserID)}, ${sqlLit(state.EntityID)}, ${sqlLit(state.Algorithm)}, ${sqlLit(state.Configuration)}, ${sqlLit(state.Metrics)}, ${sqlLit(state.ProjectedPoints)}, ${sqlLit(state.Status ?? 'Complete')})`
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
                                `VALUES (${sqlLit(id)}, ${sqlLit(state.ClusterAnalysisID)}, ${state.ClusterIndex}, ${sqlLit(state.Label)}, ${state.MemberCount}, ${sqlLit(state.Color)}, ${boolLit(p, Boolean(state.IsUserEdited))})`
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
                UserRoles: seedUser.RoleID ? [{ RoleID: seedUser.RoleID, Role: '' }] : [],
            });

        const analyst = makeUserInfo(CLUSTER_SEED_WORLD.users[1]);
        const viewer = makeUserInfo(CLUSTER_SEED_WORLD.users[2]);
        const restricted = makeUserInfo(CLUSTER_SEED_WORLD.users[3]);

        const engine = new ClusteringEngine();
        const domainSource = new InMemoryVectorSource(CLUSTER_SEED_WORLD.domainVectors);

        // 4. Functional Check: Seeded K-Means pipeline + DB persistence + reload re-run parity
        const seededConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Companies',
            EntityID: companiesEntityId ?? undefined,
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'euclidean',
            Seed: 42,
            NameClusters: false,
        };
        const run1 = await engine.RunPipeline(seededConfig, domainSource, analyst);
        assert.equal(run1.Metrics.Seed, 42);
        assert.equal(run1.Metrics.SilhouetteSampled, false);
        assert.equal(run1.Metrics.SilhouetteSampleSize, CLUSTER_SEED_WORLD.domainVectors.length);

        const savedId = await engine.SaveAnalysis(
            run1,
            seededConfig,
            { Name: 'CL1 Seeded K-Means Analysis', UserID: analyst.ID },
            analyst,
            liveProvider
        );
        assert.ok(savedId, 'Analyst with CanCreate must persist ClusterAnalysis row');
        recordAssertion('seeded-kmeans-persisted-to-db');

        const reloadedByViewer = await engine.ReloadAndRunAnalysis(savedId, domainSource, viewer, liveProvider);
        assert.ok(reloadedByViewer, 'Viewer with CanRead must reload and re-run persisted analysis');
        assert.equal(reloadedByViewer.Config.Seed, 42);
        assert.deepEqual(reloadedByViewer.Points, run1.Points);
        assert.deepEqual(reloadedByViewer.Clusters, run1.Clusters);
        assert.equal(reloadedByViewer.Metrics.SilhouetteScore, run1.Metrics.SilhouetteScore);
        recordAssertion('reload-and-rerun-bit-for-bit-identical');

        // 5. Functional Check: Large dataset sampled silhouette (n=3000 > default cap 2500)
        const largeVectors = buildLargeSampleDataset(3000, 9001);
        const largeSource = new InMemoryVectorSource(largeVectors);
        const sampledConfig = {
            ...DefaultClusterConfig(),
            Algorithm: 'kmeans',
            K: 4,
            DistanceMetric: 'euclidean',
            MaxRecords: 5000,
            SkipProjection: true,
            Seed: 42,
            NameClusters: false,
        };
        const largeRun = await engine.RunPipeline(sampledConfig, largeSource, analyst);
        assert.equal(largeRun.Metrics.SilhouetteSampled, true);
        assert.equal(largeRun.Metrics.SilhouetteSampleSize, DEFAULT_SILHOUETTE_SAMPLE_SIZE);
        assert.ok(largeRun.Metrics.SilhouetteScore > 0.5);
        recordAssertion('sampled-silhouette-3000-points-verified');

        // 6. Functional Check: Legacy pre-seed MJ: Cluster Analysis loads gracefully
        const legacyConfig = await engine.LoadAnalysisConfig(CLUSTER_SEED_WORLD.legacyAnalysis.ID, viewer, liveProvider);
        assert.ok(legacyConfig, 'Legacy ClusterAnalysis row must deserialize cleanly');
        assert.equal(legacyConfig.Seed, undefined);
        assert.equal(legacyConfig.K, 3);
        const legacyMetrics = engine.ParsePersistedMetrics(CLUSTER_SEED_WORLD.legacyAnalysis.Metrics);
        assert.equal(legacyMetrics.SilhouetteSampled, false);
        assert.equal(legacyMetrics.SilhouetteScore, 0.78);
        recordAssertion('legacy-pre-seed-deserialization-verified');

        // 7. Adversarial Boundary Check: Restricted user (CanRead=false) fails closed on load/reload
        const deniedConfig = await engine.LoadAnalysisConfig(savedId, restricted, liveProvider);
        assert.equal(deniedConfig, null, 'Restricted user must not read persisted ClusterAnalysis config');
        const deniedReload = await engine.ReloadAndRunAnalysis(savedId, domainSource, restricted, liveProvider);
        assert.equal(deniedReload, null, 'Restricted user must fail closed on ReloadAndRunAnalysis');
        recordAssertion('adversarial-rls-restricted-user-denied');

        // 8. Adversarial Boundary Check: Read-only viewer (CanCreate=false) fails closed on SaveAnalysis
        const deniedSave = await engine.SaveAnalysis(
            run1,
            seededConfig,
            { Name: 'Unauthorized Viewer Save', UserID: viewer.ID },
            viewer,
            liveProvider
        );
        assert.equal(deniedSave, null, 'Read-only viewer must not persist ClusterAnalysis rows');
        recordAssertion('adversarial-viewer-save-denied');

        // 9. Functional Check: Seeded DBSCAN tie-breaking reproducibility across reload
        const dbscanVectors = [
            { Key: 'a1', Label: 'A1', Vector: [-0.8, 0] },
            { Key: 'a2', Label: 'A2', Vector: [-0.8, 0] },
            { Key: 'a3', Label: 'A3', Vector: [-0.8, 0] },
            { Key: 'a4', Label: 'A4', Vector: [0, 0] },
            { Key: 'b1', Label: 'B1', Vector: [2.4, 0] },
            { Key: 'b2', Label: 'B2', Vector: [2.4, 0] },
            { Key: 'b3', Label: 'B3', Vector: [2.4, 0] },
            { Key: 'b4', Label: 'B4', Vector: [1.6, 0] },
            { Key: 'bridge', Label: 'Bridge', Vector: [0.8, 0] },
        ];
        const dbscanSource = new InMemoryVectorSource(dbscanVectors);
        const dbscanConfig = {
            ...DefaultClusterConfig(),
            Algorithm: 'dbscan',
            Epsilon: 0.5,
            MinPoints: 4,
            DistanceMetric: 'euclidean',
            Seed: 77,
            SkipProjection: true,
            NameClusters: false,
        };
        const dbRun1 = await engine.RunPipeline(dbscanConfig, dbscanSource, analyst);
        const dbSavedId = await engine.SaveAnalysis(
            dbRun1,
            dbscanConfig,
            { Name: 'CL1 Seeded DBSCAN Analysis', UserID: analyst.ID },
            analyst,
            liveProvider
        );
        assert.ok(dbSavedId, 'Analyst must persist seeded DBSCAN ClusterAnalysis');
        const dbReloaded = await engine.ReloadAndRunAnalysis(dbSavedId, dbscanSource, viewer, liveProvider);
        assert.ok(dbReloaded);
        assert.equal(dbReloaded.Config.Seed, 77);
        assert.deepEqual(dbReloaded.Points, dbRun1.Points);
        assert.deepEqual(dbReloaded.Clusters, dbRun1.Clusters);
        assert.equal(dbReloaded.Metrics.SilhouetteScore, dbRun1.Metrics.SilhouetteScore);
        recordAssertion('seeded-dbscan-tie-reproducibility-verified');

        // 10. Adversarial Boundary Check: Invalid non-finite Seed is rejected loudly
        await assert.rejects(
            () => engine.RunPipeline({ ...seededConfig, Seed: Number.NaN }, domainSource, analyst),
            /Seed must be a finite number/
        );
        recordAssertion('adversarial-invalid-seed-rejected');

        return {
            check: 'cluster-seed-reproducibility',
            platform: p,
            passed: true,
            seedRecordCount: countSeededClusterSeedWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
