import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import {
    REMOTE_EMEANS_DRIVER_WORLD,
    countSeededRemoteEMeansDriverWorldRecords,
} from '../world/remote-emeans-driver-world.mjs';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { CompositeKey, EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import {
    BaseClusterAlgorithm,
    ClusteringEngine,
    DefaultClusterConfig,
    EntityDocumentVectorSource,
    EnsureClusterDriversRegistered,
    InMemoryVectorSource,
    InProcessClusterDriver,
    MJ_EMEANS_ALLOWED_HOSTS_ENV,
    MJ_EMEANS_API_KEY_ENV,
    MJ_EMEANS_SERVICE_URL_ENV,
    RemoteEMeansClusterDriver,
    RemoteEMeansError,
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

function readHttpBody(req) {
    return new Promise((resolve, reject) => {
        const parts = [];
        req.on('data', (chunk) => parts.push(chunk));
        req.on('end', () => resolve(Buffer.concat(parts)));
        req.on('error', reject);
    });
}

function decodeBinaryFrame(buf) {
    const count = buf.readUInt32LE(0);
    const dims = buf.readUInt32LE(4);
    const vectors = [];
    let offset = 8;
    for (let r = 0; r < count; r++) {
        const row = [];
        for (let c = 0; c < dims; c++) {
            row.push(buf.readFloatLE(offset));
            offset += 4;
        }
        vectors.push(row);
    }
    return vectors;
}

async function startIntegrationEMeansServer(expectedApiKey) {
    const sessions = new Map();
    const deletedIds = [];
    let nextId = 1;
    let hangFinalize = false;

    const server = http.createServer(async (req, res) => {
        const urlPath = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && (urlPath === '/health' || urlPath === '/v1/health')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'ok', service: 'mj-emeans-integration-harness' }));
            return;
        }

        const auth = req.headers.authorization;
        if (expectedApiKey && auth !== `Bearer ${expectedApiKey}`) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ detail: 'Unauthorized' }));
            return;
        }

        const body = await readHttpBody(req);
        if (req.method === 'POST' && urlPath === '/v1/sessions') {
            const payload = JSON.parse(body.toString('utf8'));
            const sid = `int-sess-${nextId++}`;
            sessions.set(sid, { payload, chunks: [] });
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
            const ct = String(req.headers['content-type'] ?? '');
            const vectors = ct.includes('application/octet-stream')
                ? decodeBinaryFrame(body)
                : JSON.parse(body.toString('utf8')).vectors;
            sess.chunks.push(vectors);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ session_id: sid, chunk_vectors: vectors.length }));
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
            if (hangFinalize) {
                await new Promise((r) => setTimeout(r, 300));
            }
            const allVecs = sess.chunks.flat();
            const k = Math.min(Math.max(1, Number(sess.payload.k ?? 3)), Math.max(1, allVecs.length));
            const dims = allVecs[0]?.length ?? 4;
            const centroids = Array.from({ length: k }, (_, cIdx) => {
                const c = new Array(dims).fill(0);
                c[cIdx % dims] = 4.0; // Non-unit on purpose to exercise NormalizeCentroidsL2
                return c;
            });
            const assignments = allVecs.map((v) => {
                let bestIdx = 0;
                let bestMag = -1;
                for (let d = 0; d < Math.min(k, v.length); d++) {
                    if (Math.abs(v[d]) > bestMag) {
                        bestMag = Math.abs(v[d]);
                        bestIdx = d;
                    }
                }
                return bestIdx;
            });
            const distances = allVecs.map(() => 0.04);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    session_id: sid,
                    centroids,
                    assignments,
                    distances,
                    iterations: 5,
                    inertia: 1.2,
                    cluster_duration_ms: 3.4,
                }),
            );
            return;
        }

        const delMatch = urlPath.match(/^\/v1\/sessions\/([^/]+)$/);
        if (req.method === 'DELETE' && delMatch) {
            const sid = decodeURIComponent(delMatch[1]);
            sessions.delete(sid);
            deletedIds.push(sid);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ deleted: true, session_id: sid }));
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    return {
        url: `http://127.0.0.1:${addr.port}`,
        sessions,
        deletedIds,
        setHangFinalize(val) {
            hangFinalize = val;
        },
        async stop() {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}

export async function runRemoteEMeansDriverCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const createdAnalysisIds = [];
    const recordAssertion = (name) => assertions.push(name);

    const prevServiceUrl = process.env[MJ_EMEANS_SERVICE_URL_ENV];
    const prevApiKey = process.env[MJ_EMEANS_API_KEY_ENV];
    const prevAllowedHosts = process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];
    const secretApiKey = 'cl6-integration-secret-token';
    const remoteServer = await startIntegrationEMeansServer(secretApiKey);

    const cleanup = async () => {
        const allAnalysisIds = [REMOTE_EMEANS_DRIVER_WORLD.seededAnalysis.ID, ...createdAnalysisIds];
        const analysisIdsSql = allAnalysisIds.map((id) => sqlLit(id)).join(',');
        const clusterIdsSql = REMOTE_EMEANS_DRIVER_WORLD.seededClusters.map((c) => sqlLit(c.ID)).join(',');
        const userIdsSql = REMOTE_EMEANS_DRIVER_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIdsSql = REMOTE_EMEANS_DRIVER_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIdsSql = REMOTE_EMEANS_DRIVER_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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
        delete process.env[MJ_EMEANS_API_KEY_ENV];
        delete process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];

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

        // 2. Seed multi-entity world
        for (const c of REMOTE_EMEANS_DRIVER_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`,
            );
        }
        for (const r of REMOTE_EMEANS_DRIVER_WORLD.roles) {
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
        for (const u of REMOTE_EMEANS_DRIVER_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`,
            );
        }
        const sa = REMOTE_EMEANS_DRIVER_WORLD.seededAnalysis;
        await db.query(
            `INSERT INTO ${tbl(p, 'ClusterAnalysis')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'UserID')}, ${col(p, 'EntityID')}, ${col(p, 'Algorithm')}, ${col(p, 'Configuration')}, ${col(p, 'Metrics')}, ${col(p, 'ProjectedPoints')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sa.ID)}, ${sqlLit(sa.Name)}, ${sqlLit(sa.Description)}, ${sqlLit(sa.UserID)}, ${sqlLit(companiesEntityId)}, ${sqlLit(sa.Algorithm)}, ${sqlLit(sa.Configuration)}, ${sqlLit(sa.Metrics)}, ${sqlLit(sa.ProjectedPoints)}, ${sqlLit(sa.Status)})`,
        );
        for (const sc of REMOTE_EMEANS_DRIVER_WORLD.seededClusters) {
            await db.query(
                `INSERT INTO ${tbl(p, 'ClusterAnalysisCluster')} (${col(p, 'ID')}, ${col(p, 'ClusterAnalysisID')}, ${col(p, 'ClusterIndex')}, ${col(p, 'Label')}, ${col(p, 'MemberCount')}, ${col(p, 'Color')}, ${col(p, 'IsUserEdited')}) ` +
                    `VALUES (${sqlLit(sc.ID)}, ${sqlLit(sc.ClusterAnalysisID)}, ${sc.ClusterIndex}, ${sqlLit(sc.Label)}, ${sc.MemberCount}, ${sqlLit(sc.Color)}, ${boolLit(p, sc.IsUserEdited)})`,
            );
        }
        recordAssertion(`world-seeded-${countSeededRemoteEMeansDriverWorldRecords()}-records`);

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

        const makeUserInfo = (seedUser) =>
            new UserInfo(null, {
                ID: seedUser.ID,
                Name: seedUser.Name,
                Email: seedUser.Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: seedUser.RoleID, Role: '' }],
            });

        const operator = makeUserInfo(REMOTE_EMEANS_DRIVER_WORLD.users[1]);
        const viewer = makeUserInfo(REMOTE_EMEANS_DRIVER_WORLD.users[2]);
        const restricted = makeUserInfo(REMOTE_EMEANS_DRIVER_WORLD.users[3]);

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
                    const docs = REMOTE_EMEANS_DRIVER_WORLD.entityDocuments.filter((d) => filter.includes(d.ID));
                    return { Success: true, Results: docs, RowCount: docs.length, TotalRowCount: docs.length, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    const filter = String(params.ExtraFilter ?? '');
                    const matching = REMOTE_EMEANS_DRIVER_WORLD.recordDocuments
                        .filter((r) => filter.includes(r.EntityDocumentID))
                        .sort((a, b) => a.ID.localeCompare(b.ID));
                    const afterVal = params.AfterKey?.KeyValuePairs?.[0]?.Value ?? null;
                    const afterFiltered = afterVal ? matching.filter((r) => r.ID.localeCompare(String(afterVal)) > 0) : matching;
                    const max = params.MaxRows && params.MaxRows > 0 ? params.MaxRows : 5000;
                    const page = afterFiltered.slice(0, max);
                    return { Success: true, Results: page, RowCount: page.length, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            },
        };

        // 4. ClassFactory registration & URL-configured threshold routing
        EnsureClusterDriversRegistered();
        const engine = new ClusteringEngine();
        const baseConfig = {
            ...DefaultClusterConfig(),
            EntityName: 'MJ: Companies',
            EntityID: companiesEntityId ?? undefined,
            EntityDocumentIDs: [
                REMOTE_EMEANS_DRIVER_WORLD.entityDocuments[0].ID,
                REMOTE_EMEANS_DRIVER_WORLD.entityDocuments[1].ID,
            ],
            Algorithm: 'kmeans',
            K: 3,
            DistanceMetric: 'cosine',
            LargeScaleThreshold: 5,
            SkipProjection: true,
            Seed: 42,
        };

        // Without MJ_EMEANS_SERVICE_URL, ResolveDriver falls back to InProcess
        assert.ok(engine.ResolveDriver(baseConfig, 12) instanceof InProcessClusterDriver);

        // With MJ_EMEANS_SERVICE_URL set, ResolveDriver automatically routes to RemoteEMeansClusterDriver
        process.env[MJ_EMEANS_SERVICE_URL_ENV] = remoteServer.url;
        process.env[MJ_EMEANS_API_KEY_ENV] = secretApiKey;
        const resolved = engine.ResolveDriver(baseConfig, 12);
        assert.ok(resolved instanceof RemoteEMeansClusterDriver);
        assert.equal(resolved.DriverKey, 'RemoteEMeans');
        recordAssertion('classfactory-and-env-url-routing-verified');

        // 5. Keyset StreamVectors -> ClusterStream binary upload -> L2 normalization & centroid re-normalization
        const vectorSource = new EntityDocumentVectorSource(operator, liveProvider);
        const streamResult = await resolved.ClusterStream(
            vectorSource.StreamVectors(baseConfig, 4),
            baseConfig,
            { ContextUser: operator, Provider: liveProvider },
        );
        assert.equal(streamResult.DistanceKeys?.length, REMOTE_EMEANS_DRIVER_WORLD.recordDocuments.length);
        assert.ok(streamResult.DistancesToCentroid instanceof Float32Array);
        assert.equal(streamResult.Metadata?.Seed, 42);
        assert.equal(streamResult.Centroids?.size, 3);
        streamResult.Centroids.forEach((centroid) => {
            const norm = VectorNormL2(centroid);
            assert.ok(Math.abs(norm - 1) < 1e-5, `Returned centroid must be unit-normalized, got ${norm}`);
        });

        const firstSession = Array.from(remoteServer.sessions.values())[0];
        assert.equal(firstSession.chunks.length, 4); // 6 rows per EntityDocument at pageSize=4 -> 2 + 2 = 4 streamed chunks
        for (const chunk of firstSession.chunks) {
            for (const vec of chunk) {
                const norm = VectorNormL2(vec);
                assert.ok(norm === 0 || Math.abs(norm - 1) < 1e-5, `Uploaded cosine vector must be unit or zero norm, got ${norm}`);
            }
        }
        recordAssertion('streaming-chunked-binary-cosine-normalization-verified');

        // 6. Full ClusteringEngine pipeline + persistence + ApiKey secret redaction + reload
        const vectors = await vectorSource.FetchVectors(baseConfig);
        const pipelineConfig = {
            ...baseConfig,
            DriverOptions: {
                ServiceUrl: remoteServer.url,
                ApiKey: secretApiKey,
                BatchSize: 5,
                Epochs: 5,
            },
        };
        const memSource = new InMemoryVectorSource(vectors);
        const pipelineResult = await engine.RunPipeline(pipelineConfig, memSource, operator);
        assert.equal(pipelineResult.Metrics.DriverKey, 'RemoteEMeans');

        const savedId = await engine.SaveAnalysis(
            pipelineResult,
            pipelineConfig,
            { Name: 'CL6 Remote E-Means Run', UserID: operator.ID },
            operator,
            liveProvider,
        );
        assert.ok(savedId, 'Operator with CanCreate must save analysis');

        const persistedRows = await db.query(
            `SELECT ${col(p, 'Configuration')} AS "Configuration" FROM ${tbl(p, 'ClusterAnalysis')} WHERE ${col(p, 'ID')} = ${sqlLit(savedId)}`,
        );
        assert.equal(persistedRows.length, 1);
        assert.ok(!String(persistedRows[0].Configuration).includes(secretApiKey), 'ApiKey must be redacted before DB persistence');

        const reloadedByViewer = await engine.ReloadAndRunAnalysis(savedId, memSource, viewer, liveProvider);
        assert.ok(reloadedByViewer, 'Viewer with CanRead must reload and re-run analysis');
        assert.equal(reloadedByViewer.Metrics.DriverKey, 'RemoteEMeans');
        recordAssertion('pipeline-persistence-secret-redaction-and-reload-verified');

        // 7. Adversarial Boundaries: RLS denial, SSRF metadata host rejection, timeout & DELETE cleanup
        assert.equal(await engine.LoadAnalysisConfig(savedId, restricted, liveProvider), null);
        assert.equal(
            await engine.SaveAnalysis(pipelineResult, pipelineConfig, { Name: 'Denied Save', UserID: viewer.ID }, viewer, liveProvider),
            null,
        );

        await assert.rejects(
            () =>
                resolved.Cluster(vectors, {
                    ...baseConfig,
                    DriverOptions: { ServiceUrl: 'http://169.254.169.254/latest/meta-data' },
                }),
            (err) => err instanceof RemoteEMeansError && err.Code === 'UNSAFE_SERVICE_URL',
        );

        remoteServer.setHangFinalize(true);
        await assert.rejects(
            () =>
                resolved.Cluster(
                    vectors.slice(0, 4),
                    { ...baseConfig, DriverOptions: { MaxRetries: 0 } },
                    { TimeoutMs: 50 },
                ),
            (err) => err instanceof RemoteEMeansError && err.Code === 'TIMEOUT',
        );
        assert.ok(remoteServer.deletedIds.length >= 1, 'Timeout must trigger best-effort DELETE /v1/sessions/:id cleanup');
        recordAssertion('adversarial-rls-ssrf-timeout-cleanup-verified');

        return {
            check: 'remote-emeans-driver',
            platform: p,
            passed: true,
            seedRecordCount: countSeededRemoteEMeansDriverWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        if (prevServiceUrl === undefined) delete process.env[MJ_EMEANS_SERVICE_URL_ENV];
        else process.env[MJ_EMEANS_SERVICE_URL_ENV] = prevServiceUrl;

        if (prevApiKey === undefined) delete process.env[MJ_EMEANS_API_KEY_ENV];
        else process.env[MJ_EMEANS_API_KEY_ENV] = prevApiKey;

        if (prevAllowedHosts === undefined) delete process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV];
        else process.env[MJ_EMEANS_ALLOWED_HOSTS_ENV] = prevAllowedHosts;

        await remoteServer.stop();
        await cleanup();
        await db.close();
    }
}
