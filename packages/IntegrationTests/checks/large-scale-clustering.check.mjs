import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import {
    LARGE_SCALE_CLUSTERING_WORLD,
    countSeededLargeScaleClusteringWorldRecords,
} from '../world/large-scale-clustering-world.mjs';
import { EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import { CreateSeededRandom } from '../../AI/Vectors/Memory/dist/index.js';
import {
    BoundedClusterTopMSelector,
    ClusteringEngine,
    DEFAULT_UMAP_SAMPLE_SIZE,
    DefaultClusterConfig,
    EnsureClusterDriversRegistered,
    EntityDocumentVectorSource,
    MJ_EMEANS_SERVICE_URL_ENV,
    NormalizeVectorL2,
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

function readHttpBody(req) {
    return new Promise((resolve, reject) => {
        const parts = [];
        req.on('data', (chunk) => parts.push(chunk));
        req.on('end', () => resolve(Buffer.concat(parts)));
        req.on('error', reject);
    });
}

async function startCompactEMeansServer() {
    const sessions = new Map();
    let nextId = 1;

    const server = http.createServer(async (req, res) => {
        const urlPath = (req.url ?? '/').split('?')[0];
        const body = await readHttpBody(req);

        if (req.method === 'POST' && urlPath === '/v1/sessions') {
            const payload = JSON.parse(body.toString('utf8'));
            const sid = `cl7-sess-${nextId++}`;
            sessions.set(sid, { k: Math.max(1, Math.trunc(payload.k)), metric: payload.metric, dims: payload.dimensions ?? 0, chunks: [], total: 0 });
            res.writeHead(201, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ session_id: sid }));
            return;
        }

        const chunkMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/chunks$/);
        if (req.method === 'POST' && chunkMatch) {
            const sid = decodeURIComponent(chunkMatch[1]);
            const sess = sessions.get(sid);
            if (!sess) {
                res.writeHead(404);
                res.end();
                return;
            }
            const count = body.readUInt32LE(0);
            const dims = body.readUInt32LE(4);
            if (sess.dims === 0) sess.dims = dims;
            const f32 = new Float32Array(count * dims);
            for (let i = 0; i < f32.length; i++) {
                f32[i] = body.readFloatLE(8 + i * 4);
            }
            sess.chunks.push(f32);
            sess.total += count;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ session_id: sid, chunk_vectors: count, total_vectors: sess.total }));
            return;
        }

        const finalizeMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)\/finalize$/);
        if (req.method === 'POST' && finalizeMatch) {
            const sid = decodeURIComponent(finalizeMatch[1]);
            const sess = sessions.get(sid);
            if (!sess) {
                res.writeHead(404);
                res.end();
                return;
            }
            const n = sess.total;
            const dims = sess.dims;
            const k = Math.min(sess.k, Math.max(1, n));
            const centroids = Array.from({ length: k }, (_, cIdx) => {
                const c = new Array(dims).fill(0);
                c[(cIdx * 3) % dims] = 1.0;
                return c;
            });
            const assignments = new Array(n);
            const distances = new Array(n);
            let idx = 0;
            for (const f32 of sess.chunks) {
                const rows = f32.length / dims;
                for (let r = 0; r < rows; r++) {
                    const base = r * dims;
                    let bestC = 0;
                    let bestDot = -Infinity;
                    for (let c = 0; c < k; c++) {
                        const dot = f32[base + ((c * 3) % dims)];
                        if (dot > bestDot) {
                            bestDot = dot;
                            bestC = c;
                        }
                    }
                    assignments[idx] = bestC;
                    distances[idx] = Math.max(0, 1 - bestDot);
                    idx++;
                }
            }
            sess.chunks.length = 0;
            sessions.delete(sid);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                session_id: sid,
                centroids,
                assignments,
                distances,
                iterations: 3,
                inertia: 2.5,
                cluster_duration_ms: 5.0,
            }));
            return;
        }

        const delMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)$/);
        if (req.method === 'DELETE' && delMatch) {
            sessions.delete(decodeURIComponent(delMatch[1]));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ deleted: true }));
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    return {
        url: `http://127.0.0.1:${addr.port}`,
        async stop() {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}

class MultiDomainLazySource {
    constructor(totalCount, dims = 12, seed = 2026) {
        this.totalCount = totalCount;
        this.dims = dims;
        this.seed = seed;
        this.domains = ['MJ: Organizations', 'MJ: Contacts', 'MJ: Knowledge Articles'];
    }

    async CountVectors(config) {
        return config.MaxVectors !== undefined ? Math.min(config.MaxVectors, this.totalCount) : this.totalCount;
    }

    async FetchVectors(config) {
        const cap = config.MaxRecords && config.MaxRecords > 0 ? Math.min(config.MaxRecords, this.totalCount) : this.totalCount;
        const out = new Array(cap);
        for (let i = 0; i < cap; i++) out[i] = this.makeVector(i);
        return out;
    }

    async *StreamVectors(config, pageSize = 2500) {
        const limit = config.MaxVectors !== undefined ? Math.min(config.MaxVectors, this.totalCount) : this.totalCount;
        for (let offset = 0; offset < limit; offset += pageSize) {
            const end = Math.min(offset + pageSize, limit);
            const chunk = new Array(end - offset);
            for (let i = offset; i < end; i++) chunk[i - offset] = this.makeVector(i);
            yield chunk;
        }
    }

    makeVector(index) {
        const cohort = index % 3;
        const rng = CreateSeededRandom((this.seed + Math.imul(index + 1, 2654435761)) >>> 0);
        const vec = new Array(this.dims).fill(0).map(() => (rng() - 0.5) * 0.08);
        vec[(cohort * 3) % this.dims] += 1.0;
        return {
            Key: `md-rec-${index}`,
            Label: `${this.domains[cohort]} Record ${index}`,
            Vector: NormalizeVectorL2(vec),
            Metadata: { EntityName: this.domains[cohort], Cohort: cohort },
        };
    }
}

export async function runLargeScaleClusteringCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const prevServiceUrl = process.env[MJ_EMEANS_SERVICE_URL_ENV];
    const remoteServer = await startCompactEMeansServer();

    const cleanup = async () => {
        const allAnalysisIds = [LARGE_SCALE_CLUSTERING_WORLD.seededAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = LARGE_SCALE_CLUSTERING_WORLD.seededClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = LARGE_SCALE_CLUSTERING_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = LARGE_SCALE_CLUSTERING_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = LARGE_SCALE_CLUSTERING_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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
        delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
        await cleanup();

        // 1. Verify metadata
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Cluster Analysis', 'MJ: Cluster Analysis Clusters', 'MJ: Companies', 'MJ: Entity Record Documents')`,
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        const analysisEntityId = entityByName.get('MJ: Cluster Analysis').ID;
        const clusterChildEntityId = entityByName.get('MJ: Cluster Analysis Clusters').ID;
        const companiesEntityId = entityByName.get('MJ: Companies')?.ID ?? null;
        recordAssertion('entity-metadata-verified');

        // 2. Seed world
        for (const c of LARGE_SCALE_CLUSTERING_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`,
            );
        }
        for (const r of LARGE_SCALE_CLUSTERING_WORLD.roles) {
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
        for (const u of LARGE_SCALE_CLUSTERING_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`,
            );
        }
        const sa = LARGE_SCALE_CLUSTERING_WORLD.seededAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sa.ID)}, ${sqlLit(sa.Name)}, ${sqlLit(sa.Description)}, ${sqlLit(sa.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(sa.Algorithm)}, ${sqlLit(sa.Configuration)}, ${sqlLit(sa.Metrics)}, ${sqlLit(sa.ProjectedPoints)}, ${sqlLit(sa.Status)})`,
        );
        for (const sc of LARGE_SCALE_CLUSTERING_WORLD.seededClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(sc.ID)}, ${sqlLit(sc.ClusterAnalysisID)}, ${sc.ClusterIndex}, ${sqlLit(sc.Label)}, ${sc.MemberCount}, ${sqlLit(sc.Color)}, ${boolLit(p, sc.IsUserEdited)})`,
            );
        }
        recordAssertion(`world-seeded-${countSeededLargeScaleClusteringWorldRecords()}-records`);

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

        const operator = makeUserInfo(LARGE_SCALE_CLUSTERING_WORLD.users[1]);
        const viewer = makeUserInfo(LARGE_SCALE_CLUSTERING_WORLD.users[2]);
        const restricted = makeUserInfo(LARGE_SCALE_CLUSTERING_WORLD.users[3]);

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
                            latestResult.CompleteMessage = 'Permission denied: CanRead=false';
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
                            latestResult.CompleteMessage = 'Permission denied: CanCreate=false';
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
                            latestResult.CompleteMessage = 'Permission denied: CanCreate=false';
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

        const liveProvider = {
            ProviderType: 'Network',
            Entities: [analysisEntityInfo, docEntityInfo],
            EntityByID: (id) => (String(id).toLowerCase() === String(analysisEntityId).toLowerCase() ? analysisEntityInfo : undefined),
            EntityByName: (name) => {
                const lower = name.toLowerCase();
                if (lower === 'mj: cluster analysis') return analysisEntityInfo;
                if (lower === 'mj: entity record documents') return docEntityInfo;
                return undefined;
            },
            ScreenClientClause() {},
            async GetEntityObject(entityName, contextUser) {
                const eid = entityName === 'MJ: Cluster Analysis Clusters' ? clusterChildEntityId : analysisEntityId;
                return createDbEntityProxy(entityName, eid, contextUser);
            },
            async RunView(params) {
                if (params.EntityName === 'MJ: Entity Documents') {
                    const filter = String(params.ExtraFilter ?? '');
                    const docs = LARGE_SCALE_CLUSTERING_WORLD.entityDocuments.filter((d) => filter.includes(d.ID));
                    return { Success: true, Results: docs, RowCount: docs.length, TotalRowCount: docs.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    const filter = String(params.ExtraFilter ?? '');
                    const matching = LARGE_SCALE_CLUSTERING_WORLD.recordDocuments
                        .filter((r) => filter.includes(r.EntityDocumentID))
                        .sort((a, b) => a.ID.localeCompare(b.ID));
                    if (params.ResultType === 'count_only') {
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: matching.length, ExecutionTime: 1, ErrorMessage: '' };
                    }
                    const afterVal = params.AfterKey?.KeyValuePairs?.[0]?.Value ?? null;
                    const afterFiltered = afterVal ? matching.filter((r) => r.ID.localeCompare(String(afterVal)) > 0) : matching;
                    const max = params.MaxRows && params.MaxRows > 0 ? params.MaxRows : 5000;
                    const page = afterFiltered.slice(0, max);
                    return { Success: true, Results: page, RowCount: page.length, TotalRowCount: matching.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
        };

        // 3. Verify EntityDocumentVectorSource.CountVectors + small-n unchanged
        EnsureClusterDriversRegistered();
        const engine = new ClusteringEngine();
        const docSource = new EntityDocumentVectorSource(operator, liveProvider);
        const docIds = LARGE_SCALE_CLUSTERING_WORLD.entityDocuments.map((d) => d.ID);
        assert.equal(await docSource.CountVectors({ ...DefaultClusterConfig(), EntityDocumentIDs: docIds }), 6);

        process.env[MJ_EMEANS_SERVICE_URL_ENV] = remoteServer.url;

        // 4. 100K streaming run with Auto-K, sampled UMAP, bounded representative selector, DB persistence, and reload
        const lazy100K = new MultiDomainLazySource(100_000, 12, 2026);
        const autoK100KConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Knowledge Articles',
            EntityID: companiesEntityId ?? undefined,
            Algorithm: 'kmeans',
            K: undefined,
            AutoK: true,
            Strategy: 'xmeans',
            MinK: 2,
            MaxK: 6,
            DistanceMetric: 'cosine',
            LargeScaleThreshold: 50_000,
            UmapSampleSize: 250,
            SilhouetteSampleSize: 600,
            RepresentativeSampleSize: 12,
            Seed: 42,
            NameClusters: false,
            DriverOptions: { BatchSize: 2_500 },
        };
        assert.equal(DEFAULT_UMAP_SAMPLE_SIZE, 5_000);

        const result100K = await engine.RunPipeline(autoK100KConfig, lazy100K, operator);
        assert.equal(result100K.Metrics.DriverKey, 'RemoteEMeans');
        assert.equal(result100K.Metrics.RecordCount, 100_000);
        assert.equal(result100K.Metrics.ClusterCount, 3);
        assert.equal(result100K.Metrics.ProjectionSampled, true);
        assert.equal(result100K.Metrics.ProjectionSampleSize, 250);
        assert.equal(result100K.Points.length, 250);
        recordAssertion('100k-streaming-autok-and-sampled-umap-verified');

        // Bounded top-m selector sanity check
        const selector = new BoundedClusterTopMSelector(4);
        for (let i = 0; i < 500; i++) {
            selector.Offer({ Key: `k-${i}`, Label: `Label ${i}`, ClusterIndex: i % 3, Distance: 500 - i, Metadata: {} });
        }
        assert.equal(selector.TotalRetainedCount, 12);
        recordAssertion('bounded-representative-selector-verified');

        // Save to DB & verify round-trip + RLS
        const savedId = await engine.SaveAnalysis(
            result100K,
            autoK100KConfig,
            { Name: 'CL7 100K Sampled Analysis', UserID: operator.ID },
            operator,
            liveProvider,
        );
        assert.ok(savedId, 'Operator with CanCreate must save 100K sampled analysis');

        const loadedConfig = await engine.LoadAnalysisConfig(savedId, viewer, liveProvider);
        assert.equal(loadedConfig?.UmapSampleSize, 250);
        assert.equal(loadedConfig?.RepresentativeSampleSize, 12);
        assert.equal(await engine.LoadAnalysisConfig(savedId, restricted, liveProvider), null);
        assert.equal(
            await engine.SaveAnalysis(result100K, autoK100KConfig, { Name: 'Denied', UserID: viewer.ID }, viewer, liveProvider),
            null,
        );
        recordAssertion('db-persistence-and-rls-verified');

        return {
            check: 'large-scale-clustering',
            platform: p,
            passed: true,
            seedRecordCount: countSeededLargeScaleClusteringWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        if (prevServiceUrl === undefined) delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
        else process.env[MJ_EMEANS_SERVICE_URL_ENV] = prevServiceUrl;
        await remoteServer.stop();
        await cleanup();
        await db.close();
    }
}
