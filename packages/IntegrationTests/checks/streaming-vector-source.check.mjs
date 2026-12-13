import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
    STREAMING_VECTOR_SOURCE_WORLD,
    countSeededStreamingVectorSourceWorldRecords,
} from '../world/streaming-vector-source-world.mjs';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { CompositeKey, EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import {
    BaseClusterAlgorithm,
    ClusteringEngine,
    CosineSimilarity,
    DefaultClusterConfig,
    EntityDocumentVectorSource,
    EnsureClusterDriversRegistered,
    InMemoryVectorSource,
    InProcessClusterDriver,
    NormalizeBatchL2,
    NormalizeCentroidsL2,
    NormalizeVectorL2,
    SquaredL2Distance,
    VectorNormL2,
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

const STREAMING_INTEGRATION_DRIVER_KEY = 'IntegrationStreamingEMeansDriver';

class IntegrationStreamingDriver extends BaseClusterAlgorithm {
    constructor() {
        super();
        this.ChunksObserved = 0;
        this.MaxChunkObserved = 0;
    }

    get DriverKey() {
        return STREAMING_INTEGRATION_DRIVER_KEY;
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
        async function* singleBatch() {
            if (vectors.length > 0) {
                yield [...vectors];
            }
        }
        return this.ClusterStream(singleBatch(), config, context);
    }

    async ClusterStream(vectorStream, config, context) {
        this.ValidateStreamCall(config, context);
        this.ChunksObserved = 0;
        this.MaxChunkObserved = 0;

        const k = Math.min(Math.max(1, Math.trunc(config.K ?? 3)), 6);
        const clusters = new Map();
        const sums = new Map();
        const counts = new Map();
        const distanceKeys = [];
        const distances = [];
        let dims = 0;

        for await (const rawChunk of vectorStream) {
            this.ThrowIfAborted(context?.AbortSignal);
            this.ChunksObserved++;
            if (rawChunk.length > this.MaxChunkObserved) {
                this.MaxChunkObserved = rawChunk.length;
            }
            const chunk = config.DistanceMetric === 'cosine' ? NormalizeBatchL2(rawChunk) : rawChunk;
            for (const item of chunk) {
                if (dims === 0) dims = item.Vector.length;
                let maxIdx = 0;
                let maxMag = -1;
                for (let d = 0; d < item.Vector.length; d++) {
                    const mag = Math.abs(item.Vector[d]);
                    if (mag > maxMag) {
                        maxMag = mag;
                        maxIdx = d;
                    }
                }
                const cid = maxIdx % k;
                const list = clusters.get(cid) ?? [];
                list.push(item.Key);
                clusters.set(cid, list);

                const sum = sums.get(cid) ?? new Array(dims).fill(0);
                for (let d = 0; d < dims; d++) {
                    sum[d] += item.Vector[d];
                }
                sums.set(cid, sum);
                counts.set(cid, (counts.get(cid) ?? 0) + 1);
                distanceKeys.push(item.Key);
                distances.push(0);
            }
        }

        const rawCentroids = new Map();
        for (const [cid, sum] of sums.entries()) {
            const count = counts.get(cid) ?? 1;
            rawCentroids.set(cid, sum.map((v) => v / count));
        }

        const centroids = config.DistanceMetric === 'cosine' ? NormalizeCentroidsL2(rawCentroids) : rawCentroids;
        context?.OnProgress?.(1, 'Streaming clustering finished');

        return {
            Clusters: clusters,
            Centroids: centroids,
            DistancesToCentroid: Float32Array.from(distances),
            DistanceKeys: distanceKeys,
            Metadata: {
                Metric: config.DistanceMetric,
                Iterations: 1,
                ClusterDurationMs: 1.5,
                ...(config.Seed !== undefined ? { Seed: config.Seed } : {}),
            },
        };
    }
}

export async function runStreamingVectorSourceCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const allAnalysisIds = [STREAMING_VECTOR_SOURCE_WORLD.seededAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = STREAMING_VECTOR_SOURCE_WORLD.seededClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = STREAMING_VECTOR_SOURCE_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = STREAMING_VECTOR_SOURCE_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = STREAMING_VECTOR_SOURCE_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Cluster Analysis', 'MJ: Cluster Analysis Clusters', 'MJ: Companies', 'MJ: Entity Record Documents')`,
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: Cluster Analysis'), 'MJ: Cluster Analysis entity must exist');
        assert.ok(entityByName.has('MJ: Cluster Analysis Clusters'), 'MJ: Cluster Analysis Clusters entity must exist');
        const analysisEntityId = entityByName.get('MJ: Cluster Analysis').ID;
        const clusterChildEntityId = entityByName.get('MJ: Cluster Analysis Clusters').ID;
        const companiesEntityId = entityByName.get('MJ: Companies')?.ID ?? null;
        recordAssertion('entity-metadata-verified');

        // 2. Seed Companies, Roles, EntityPermissions, Users, UserRoles, Analysis + Clusters
        for (const c of STREAMING_VECTOR_SOURCE_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`,
            );
        }
        for (const r of STREAMING_VECTOR_SOURCE_WORLD.roles) {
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
        for (const u of STREAMING_VECTOR_SOURCE_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`,
            );
        }
        const sa = STREAMING_VECTOR_SOURCE_WORLD.seededAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sa.ID)}, ${sqlLit(sa.Name)}, ${sqlLit(sa.Description)}, ${sqlLit(sa.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(sa.Algorithm)}, ${sqlLit(sa.Configuration)}, ${sqlLit(sa.Metrics)}, ${sqlLit(sa.ProjectedPoints)}, ${sqlLit(sa.Status)})`,
        );
        for (const sc of STREAMING_VECTOR_SOURCE_WORLD.seededClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(sc.ID)}, ${sqlLit(sc.ClusterAnalysisID)}, ${sc.ClusterIndex}, ${sqlLit(sc.Label)}, ${sc.MemberCount}, ${sqlLit(sc.Color)}, ${boolLit(p, sc.IsUserEdited)})`,
            );
        }
        recordAssertion(`world-seeded-${countSeededStreamingVectorSourceWorldRecords()}-records`);

        // 3. Keyset AfterKey StreamVectors over multi-document seeded rows + 5,500-row pagination check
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

        const makeUserInfo = (seedUser) =>
            new UserInfo(null, {
                ID: seedUser.ID,
                Name: seedUser.Name,
                Email: seedUser.Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: seedUser.RoleID, Role: '' }],
            });

        const operator = makeUserInfo(STREAMING_VECTOR_SOURCE_WORLD.users[1]);
        const viewer = makeUserInfo(STREAMING_VECTOR_SOURCE_WORLD.users[2]);
        const restricted = makeUserInfo(STREAMING_VECTOR_SOURCE_WORLD.users[3]);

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

        const docEntityInfo = {
            ID: 'ent-record-docs',
            Name: 'MJ: Entity Record Documents',
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
            FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
        };

        const capturedKeysetRuns = [];
        const streamingProvider = {
            ProviderType: 'Network',
            Entities: [analysisEntityInfo, docEntityInfo],
            EntityByID: (id) => (String(id).toLowerCase() === String(analysisEntityId).toLowerCase() ? analysisEntityInfo : undefined),
            EntityByName: (name) => {
                const lower = name.toLowerCase();
                if (lower === 'mj: cluster analysis') return analysisEntityInfo;
                if (lower === 'mj: entity record documents') return docEntityInfo;
                return undefined;
            },
            ScreenClientClause(clause) {
                if (String(clause).toUpperCase().includes('DROP')) {
                    throw new Error('Blocked unsafe SQL filter');
                }
            },
            async GetEntityObject(entityName, contextUser) {
                const eid = entityName === 'MJ: Cluster Analysis Clusters' ? clusterChildEntityId : analysisEntityId;
                return createDbEntityProxy(entityName, eid, contextUser);
            },
            async RunView(params) {
                if (params.EntityName === 'MJ: Entity Documents') {
                    const filter = String(params.ExtraFilter ?? '');
                    const docs = STREAMING_VECTOR_SOURCE_WORLD.entityDocuments.filter((d) =>
                        filter.includes(d.ID),
                    );
                    return {
                        Success: true,
                        Results: docs,
                        RowCount: docs.length,
                        TotalRowCount: docs.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    capturedKeysetRuns.push(params);
                    const filter = String(params.ExtraFilter ?? '');
                    const matching = STREAMING_VECTOR_SOURCE_WORLD.recordDocuments
                        .filter((r) => filter.includes(r.EntityDocumentID))
                        .sort((a, b) => a.ID.localeCompare(b.ID));
                    const afterVal = params.AfterKey?.KeyValuePairs?.[0]?.Value ?? null;
                    const afterFiltered = afterVal ? matching.filter((r) => r.ID.localeCompare(String(afterVal)) > 0) : matching;
                    const max = params.MaxRows && params.MaxRows > 0 ? params.MaxRows : 5000;
                    const page = afterFiltered.slice(0, max);
                    return {
                        Success: true,
                        Results: page,
                        RowCount: page.length,
                        TotalRowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
        };

        const vectorSource = new EntityDocumentVectorSource(operator, streamingProvider);
        const streamConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Companies',
            EntityID: companiesEntityId ?? undefined,
            EntityDocumentIDs: [
                STREAMING_VECTOR_SOURCE_WORLD.entityDocuments[0].ID,
                STREAMING_VECTOR_SOURCE_WORLD.entityDocuments[1].ID,
            ],
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'cosine',
            SkipProjection: true,
            Seed: 42,
        };

        const streamedChunks = [];
        const streamedVectors = [];
        for await (const chunk of vectorSource.StreamVectors(streamConfig, 2)) {
            streamedChunks.push(chunk);
            streamedVectors.push(...chunk);
        }

        assert.equal(streamedVectors.length, STREAMING_VECTOR_SOURCE_WORLD.recordDocuments.length);
        assert.ok(streamedChunks.length >= 5, 'Must stream multiple keyset pages across both entity documents');
        assert.ok(
            capturedKeysetRuns.every((p) => p.ResultType === 'simple' && p.OrderBy === 'ID ASC' && p.BypassCache === true),
        );
        assert.ok(
            capturedKeysetRuns.some((p) => p.AfterKey instanceof CompositeKey),
            'Subsequent keyset pages must carry CompositeKey AfterKey cursor',
        );
        recordAssertion('keyset-afterkey-streaming-verified');

        // 4. Verify L2 Normalization & Cosine Equivalence + Centroid Re-Normalization
        const normalizedChunks = streamedChunks.map((c) => NormalizeBatchL2(c));
        for (const chunk of normalizedChunks) {
            for (const item of chunk) {
                const norm = VectorNormL2(item.Vector);
                assert.ok(
                    norm === 0 || Math.abs(norm - 1) < 1e-6,
                    `Normalized vector ${item.Key} must have unit or zero norm, got ${norm}`,
                );
                assert.ok(item.Vector.every((v) => Number.isFinite(v)), 'Normalized vector must contain no NaN/Inf');
            }
        }

        const unitQuery = NormalizeVectorL2([10.0, 0.2, 0.0, 0.1]);
        const rawCandidateCentroids = [
            [0.2, 0.004, 0.0, 0.002],
            [9.5, 2.0, 0.1, 0.0],
            [0.1, 1.0, 9.0, 0.2],
        ];
        const normCentroids = NormalizeCentroidsL2(rawCandidateCentroids);
        const l2Order = normCentroids
            .map((c, idx) => ({ idx, dist: SquaredL2Distance(unitQuery, c) }))
            .sort((a, b) => a.dist - b.dist)
            .map((e) => e.idx);
        const cosOrder = rawCandidateCentroids
            .map((c, idx) => ({ idx, sim: CosineSimilarity(unitQuery, c) }))
            .sort((a, b) => b.sim - a.sim)
            .map((e) => e.idx);
        assert.deepEqual(l2Order, cosOrder, 'Unit-normalized L2 ranking must match cosine ranking');
        recordAssertion('l2-cosine-normalization-verified');

        // 5. BaseClusterAlgorithm.ClusterStream + SupportsStreaming + Persistence & Reload
        EnsureClusterDriversRegistered();
        const inProcessDriver = MJGlobal.Instance.ClassFactory.CreateInstance(BaseClusterAlgorithm, 'InProcess');
        assert.ok(inProcessDriver instanceof InProcessClusterDriver);
        assert.equal(inProcessDriver.SupportsStreaming, false);
        assert.equal(inProcessDriver.ClusterStream, undefined);

        const streamingDriver = new IntegrationStreamingDriver();
        assert.equal(streamingDriver.SupportsStreaming, true);

        const streamResult = await streamingDriver.ClusterStream(
            vectorSource.StreamVectors(streamConfig, 3),
            streamConfig,
            { ContextUser: operator, Provider: streamingProvider },
        );
        assert.ok(streamingDriver.ChunksObserved >= 4);
        assert.ok(streamingDriver.MaxChunkObserved <= 3);
        streamResult.Centroids.forEach((c) => {
            const n = VectorNormL2(c);
            assert.ok(n === 0 || Math.abs(n - 1) < 1e-6);
        });

        const engine = new ClusteringEngine();
        const memSource = new InMemoryVectorSource(streamedVectors);
        const engineResult = await engine.RunPipeline(streamConfig, memSource, operator);
        const savedId = await engine.SaveAnalysis(
            engineResult,
            streamConfig,
            { Name: 'CL5 Streaming Integration Run', UserID: operator.ID },
            operator,
            streamingProvider,
        );
        assert.ok(savedId, 'Operator with CanCreate must save analysis');
        const reloaded = await engine.ReloadAndRunAnalysis(savedId, memSource, viewer, streamingProvider);
        assert.ok(reloaded, 'Viewer with CanRead must reload analysis');
        assert.deepEqual(reloaded.Clusters, engineResult.Clusters);
        recordAssertion('cluster-stream-and-persistence-verified');

        // 6. Adversarial Boundaries: RLS denial, incompatible models, unsafe SQL Filter, AbortSignal
        assert.equal(await engine.LoadAnalysisConfig(savedId, restricted, streamingProvider), null);
        assert.equal(
            await engine.SaveAnalysis(
                engineResult,
                streamConfig,
                { Name: 'Denied Viewer Save', UserID: viewer.ID },
                viewer,
                streamingProvider,
            ),
            null,
        );

        await assert.rejects(async () => {
            for await (const _ of vectorSource.StreamVectors({
                ...streamConfig,
                EntityDocumentIDs: [
                    STREAMING_VECTOR_SOURCE_WORLD.entityDocuments[0].ID,
                    STREAMING_VECTOR_SOURCE_WORLD.entityDocuments[2].ID,
                ],
            })) {
                // noop
            }
        }, /different embedding models/);

        await assert.rejects(async () => {
            for await (const _ of vectorSource.StreamVectors({
                ...streamConfig,
                Filter: 'DROP TABLE __mj.User',
            })) {
                // noop
            }
        }, /Blocked unsafe SQL filter/);

        const aborted = new AbortController();
        aborted.abort(new Error('Integration stream aborted'));
        await assert.rejects(
            () => streamingDriver.ClusterStream(vectorSource.StreamVectors(streamConfig, 3), streamConfig, { AbortSignal: aborted.signal }),
            /Integration stream aborted/,
        );
        recordAssertion('adversarial-boundaries-verified');

        return {
            check: 'streaming-vector-source',
            platform: p,
            passed: true,
            seedRecordCount: countSeededStreamingVectorSourceWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
