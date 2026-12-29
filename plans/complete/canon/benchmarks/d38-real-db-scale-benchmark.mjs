#!/usr/bin/env node
/**
 * Reproducible D38 real-database scale benchmark (250,000 concepts / 2,000,000 edges)
 * for PostgreSQL 16+ and SQL Server 2022 (Canon Follow-up Slice 7, Finding 1399).
 *
 * Usage (from repository root after `pnpm run build` and migrating a clean DB):
 *   DB_HOST=127.0.0.1 DB_PORT=5474 DB_DATABASE=MJ_Slice7 DB_USERNAME=postgres DB_PASSWORD=... \
 *     node plans/complete/canon/benchmarks/d38-real-db-scale-benchmark.mjs postgresql
 *
 *   DB_HOST=127.0.0.1 DB_PORT=1474 DB_DATABASE=MJ_Slice7 DB_USERNAME=sa DB_PASSWORD=... \
 *     node plans/complete/canon/benchmarks/d38-real-db-scale-benchmark.mjs sqlserver
 *
 * Pass `--skip-seed` to re-run timings against an already-seeded 250k/2M database.
 * Pass `--out <path>` to write the structured JSON result (with hardware + raw sample timings).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cwd = process.cwd();
const require = createRequire(import.meta.url);

// Optionally hydrate MJ_BASE_ENCRYPTION_KEY from repo-local packages/MJAPI/.env if unset.
const apiEnvPath = path.join(cwd, 'packages/MJAPI/.env');
if (!process.env.MJ_BASE_ENCRYPTION_KEY && existsSync(apiEnvPath)) {
    const dotenv = require(path.join(cwd, 'packages/TestingFramework/integration-test-suite/node_modules/dotenv'));
    const parsedEnv = dotenv.parse(readFileSync(apiEnvPath, 'utf8'));
    if (parsedEnv.MJ_BASE_ENCRYPTION_KEY) {
        process.env.MJ_BASE_ENCRYPTION_KEY = parsedEnv.MJ_BASE_ENCRYPTION_KEY;
    }
}
delete process.env.AI_VENDOR_API_KEY__AnthropicLLM;
delete process.env.ANTHROPIC_API_KEY;

const platform = process.argv[2] === 'sqlserver' ? 'sqlserver' : 'postgresql';
const skipSeed = process.argv.includes('--skip-seed');
const outFlagIdx = process.argv.indexOf('--out');
const outPath = outFlagIdx >= 0 ? process.argv[outFlagIdx + 1] : null;

const TARGET_CONCEPTS = 250_000;
const TARGET_EDGES = 2_000_000;
const SAMPLE_SIZE = 20;
const LARGE_GRAPH_ID = '20000000-0000-4000-8000-000000000001';
const UNREQUESTED_GRAPH_ID = '20000000-0000-4000-8000-000000000002';

function makeConceptUuid(i) {
    return `c0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
}
function percentile(values, p) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
    return sorted[idx];
}

await import(pathToFileURL(path.join(cwd, 'packages/ServerBootstrap/dist/index.js')).href);
const { SetProvider, StartupManager } = await import(pathToFileURL(path.join(cwd, 'packages/MJCore/dist/index.js')).href);
const { GraphEngine } = await import(pathToFileURL(path.join(cwd, 'packages/MJCoreEntities/dist/index.js')).href);
const { SQLServerProviderConfigData, setupSQLServerClient, UserCache } = await import(
    pathToFileURL(path.join(cwd, 'packages/SQLServerDataProvider/dist/index.js')).href
);
const { PostgreSQLDataProvider, PostgreSQLProviderConfigData } = await import(
    pathToFileURL(path.join(cwd, 'packages/PostgreSQLDataProvider/dist/index.js')).href
);

let provider;
let execSql;
if (platform === 'postgresql') {
    const pgProvider = new PostgreSQLDataProvider();
    const cfg = new PostgreSQLProviderConfigData(
        {
            Host: process.env.DB_HOST || '127.0.0.1',
            Port: Number(process.env.DB_PORT || '5432'),
            Database: process.env.DB_DATABASE || 'MJ_Slice7',
            User: process.env.DB_USERNAME || 'postgres',
            Password: process.env.DB_PASSWORD || '',
        },
        '__mj',
        1,
    );
    await pgProvider.Config(cfg);
    SetProvider(pgProvider);
    await UserCache.Instance.Refresh(pgProvider);
    const sysUser = UserCache.Instance.Users.find((u) => u.Type?.trim() === 'Owner') ?? UserCache.Instance.GetSystemUser();
    await StartupManager.Instance.Startup(false, sysUser, pgProvider, { awaitDeferred: true });
    await StartupManager.Instance.FlushDeferredEngines();
    provider = pgProvider;
    execSql = async (sql) => pgProvider.ExecuteSQL(sql);
} else {
    const sqlMod = require(path.join(cwd, 'packages/SQLServerDataProvider/node_modules/mssql/index.js'));
    const pool = await new sqlMod.ConnectionPool({
        server: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT || '1433'),
        database: process.env.DB_DATABASE || 'MJ_Slice7',
        user: process.env.DB_USERNAME || 'sa',
        password: process.env.DB_PASSWORD || '',
        requestTimeout: 600_000,
        connectionTimeout: 60_000,
        options: { encrypt: false, trustServerCertificate: true },
        pool: { max: 10, min: 1 },
    }).connect();
    const cfg = new SQLServerProviderConfigData(pool, '__mj', 1);
    provider = await setupSQLServerClient(cfg);
    SetProvider(provider);
    await UserCache.Instance.Refresh(provider);
    const sysUser = UserCache.Instance.Users.find((u) => u.Type?.trim() === 'Owner') ?? UserCache.Instance.GetSystemUser();
    await StartupManager.Instance.Startup(false, sysUser, provider, { awaitDeferred: true });
    await StartupManager.Instance.FlushDeferredEngines();
    execSql = async (sql) => pool.request().query(sql);
}

const ownerUser = UserCache.Instance.Users.find((u) => u.Type?.trim() === 'Owner') ?? UserCache.Instance.GetSystemUser();
await GraphEngine.Instance.Config(true, ownerUser, provider);

const canonGraphType = GraphEngine.Instance.GraphTypes.find((gt) => gt.IsCanon);
const relatedEdgeType = GraphEngine.Instance.EdgeTypes.find((et) => et.Name === 'Related To') ?? GraphEngine.Instance.EdgeTypes[0];
const conceptEntityId = provider.EntityByName('MJ: Graph Concepts').ID;
const conceptType = GraphEngine.Instance.ConceptTypes[0];
if (!canonGraphType || !relatedEdgeType || !conceptEntityId || !conceptType) {
    throw new Error('Missing seeded GraphType / EdgeType / ConceptType / GraphConcept entity metadata');
}

let seedMs = 0;
if (!skipSeed) {
    const seedStart = Date.now();
    console.log(`[${platform}] Seeding ${TARGET_CONCEPTS.toLocaleString()} concepts and ${TARGET_EDGES.toLocaleString()} edges...`);
    const offsets = [1, 2, 3, 7, 13, 31, 97, 251];
    if (platform === 'postgresql') {
        await execSql(`DELETE FROM "__mj"."GraphEdge" WHERE "GraphID" IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`DELETE FROM "__mj"."GraphConcept" WHERE "GraphID" IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`DELETE FROM "__mj"."Graph" WHERE "ID" IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`
            INSERT INTO "__mj"."Graph" ("ID", "Name", "GraphTypeID", "LoadMode", "Status")
            VALUES
                ('${LARGE_GRAPH_ID}', 'D38 Real DB Scale Graph', '${canonGraphType.ID}', 'Preload', 'Active'),
                ('${UNREQUESTED_GRAPH_ID}', 'D38 Real DB Unrequested Graph', '${canonGraphType.ID}', 'Preload', 'Active')
        `);
        await execSql(`
            INSERT INTO "__mj"."GraphConcept" ("ID", "GraphID", "Name", "ConceptTypeID", "Description", "Status")
            SELECT
                ('c0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                '${LARGE_GRAPH_ID}'::uuid,
                'Concept ' || i::text,
                '${conceptType.ID}'::uuid,
                'D38 scale benchmark concept ' || i::text,
                'Approved'
            FROM generate_series(0, ${TARGET_CONCEPTS - 1}) AS s(i)
        `);
        await execSql(`
            INSERT INTO "__mj"."GraphConcept" ("ID", "GraphID", "Name", "ConceptTypeID", "Description", "Status")
            SELECT
                ('d0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
                '${UNREQUESTED_GRAPH_ID}'::uuid,
                'Unrequested Concept ' || i::text,
                '${conceptType.ID}'::uuid,
                'Unrequested graph concept ' || i::text,
                'Approved'
            FROM generate_series(0, 99) AS s(i)
        `);
        for (let k = 0; k < offsets.length; k++) {
            const hop = offsets[k];
            const baseIdx = k * TARGET_CONCEPTS;
            await execSql(`
                INSERT INTO "__mj"."GraphEdge" ("ID", "GraphID", "EdgeTypeID", "SourceEntityID", "SourceRecordID", "TargetEntityID", "TargetRecordID", "Weight", "Status")
                SELECT
                    ('e0000000-0000-4000-8000-' || lpad((${baseIdx} + i)::text, 12, '0'))::uuid,
                    '${LARGE_GRAPH_ID}'::uuid,
                    '${relatedEdgeType.ID}'::uuid,
                    '${conceptEntityId}'::uuid,
                    'c0000000-0000-4000-8000-' || lpad(i::text, 12, '0'),
                    '${conceptEntityId}'::uuid,
                    'c0000000-0000-4000-8000-' || lpad(((i + ${hop}) % ${TARGET_CONCEPTS})::text, 12, '0'),
                    0.85,
                    'Approved'
                FROM generate_series(0, ${TARGET_CONCEPTS - 1}) AS s(i)
            `);
        }
        await execSql(`ANALYZE "__mj"."GraphConcept"; ANALYZE "__mj"."GraphEdge";`);
    } else {
        await execSql(`DELETE FROM [__mj].[GraphEdge] WHERE [GraphID] IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`DELETE FROM [__mj].[GraphConcept] WHERE [GraphID] IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`DELETE FROM [__mj].[Graph] WHERE [ID] IN ('${LARGE_GRAPH_ID}', '${UNREQUESTED_GRAPH_ID}')`);
        await execSql(`
            INSERT INTO [__mj].[Graph] ([ID], [Name], [GraphTypeID], [LoadMode], [Status])
            VALUES
                ('${LARGE_GRAPH_ID}', N'D38 Real DB Scale Graph', '${canonGraphType.ID}', N'Preload', N'Active'),
                ('${UNREQUESTED_GRAPH_ID}', N'D38 Real DB Unrequested Graph', '${canonGraphType.ID}', N'Preload', N'Active')
        `);
        await execSql(`
            WITH nums AS (
                SELECT TOP (${TARGET_CONCEPTS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1 AS i
                FROM sys.all_objects a CROSS JOIN sys.all_objects b
            )
            INSERT INTO [__mj].[GraphConcept] ([ID], [GraphID], [Name], [ConceptTypeID], [Description], [Status])
            SELECT
                CAST('c0000000-0000-4000-8000-' + RIGHT('000000000000' + CAST(i AS VARCHAR(12)), 12) AS UNIQUEIDENTIFIER),
                '${LARGE_GRAPH_ID}',
                N'Concept ' + CAST(i AS NVARCHAR(20)),
                '${conceptType.ID}',
                N'D38 scale benchmark concept ' + CAST(i AS NVARCHAR(20)),
                N'Approved'
            FROM nums
        `);
        await execSql(`
            WITH nums AS (
                SELECT TOP (100) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1 AS i
                FROM sys.all_objects a
            )
            INSERT INTO [__mj].[GraphConcept] ([ID], [GraphID], [Name], [ConceptTypeID], [Description], [Status])
            SELECT
                CAST('d0000000-0000-4000-8000-' + RIGHT('000000000000' + CAST(i AS VARCHAR(12)), 12) AS UNIQUEIDENTIFIER),
                '${UNREQUESTED_GRAPH_ID}',
                N'Unrequested Concept ' + CAST(i AS NVARCHAR(20)),
                '${conceptType.ID}',
                N'Unrequested graph concept ' + CAST(i AS NVARCHAR(20)),
                N'Approved'
            FROM nums
        `);
        for (let k = 0; k < offsets.length; k++) {
            const hop = offsets[k];
            const baseIdx = k * TARGET_CONCEPTS;
            await execSql(`
                WITH nums AS (
                    SELECT TOP (${TARGET_CONCEPTS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1 AS i
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [__mj].[GraphEdge] ([ID], [GraphID], [EdgeTypeID], [SourceEntityID], [SourceRecordID], [TargetEntityID], [TargetRecordID], [Weight], [Status])
                SELECT
                    CAST('e0000000-0000-4000-8000-' + RIGHT('000000000000' + CAST(${baseIdx} + i AS VARCHAR(12)), 12) AS UNIQUEIDENTIFIER),
                    '${LARGE_GRAPH_ID}',
                    '${relatedEdgeType.ID}',
                    '${conceptEntityId}',
                    'c0000000-0000-4000-8000-' + RIGHT('000000000000' + CAST(i AS VARCHAR(12)), 12),
                    '${conceptEntityId}',
                    'c0000000-0000-4000-8000-' + RIGHT('000000000000' + CAST((i + ${hop}) % ${TARGET_CONCEPTS} AS VARCHAR(12)), 12),
                    0.85,
                    N'Approved'
                FROM nums
            `);
        }
        await execSql(`UPDATE STATISTICS [__mj].[GraphConcept]; UPDATE STATISTICS [__mj].[GraphEdge];`);
    }
    seedMs = Date.now() - seedStart;
    console.log(`[${platform}] Seed complete in ${seedMs}ms`);
}

// Re-init GraphEngine cleanly (lazy metadata load ONLY; cold graph cache)
await GraphEngine.Instance.Config(true, ownerUser, provider);
const lazyBefore = {
    LargeLoaded: GraphEngine.Instance.IsGraphLoaded(LARGE_GRAPH_ID),
    UnrequestedLoaded: GraphEngine.Instance.IsGraphLoaded(UNREQUESTED_GRAPH_ID),
};

// 1. Cold First Load (250k concepts + 2M edges + first 2-hop Expand)
const tFirstLoad = Date.now();
const tConceptsStart = Date.now();
const loadedConcepts = await GraphEngine.Instance.EnsureGraphConceptsLoaded(LARGE_GRAPH_ID, ownerUser, provider);
const conceptsLoadMs = Date.now() - tConceptsStart;

const tFirstExpandStart = Date.now();
const seed0 = { EntityName: 'MJ: Graph Concepts', RecordID: makeConceptUuid(0) };
const firstExpand = await GraphEngine.Instance.Expand('D38 Real DB Scale Graph', [seed0], { Depth: 2, MaxNodes: 50 }, ownerUser, provider);
const edgesAndFirstExpandMs = Date.now() - tFirstExpandStart;
const totalFirstLoadMs = Date.now() - tFirstLoad;

if (loadedConcepts.length !== TARGET_CONCEPTS) {
    throw new Error(`Expected ${TARGET_CONCEPTS} loaded concepts, got ${loadedConcepts.length}`);
}
if (!firstExpand.Nodes || firstExpand.Nodes.length <= 1 || !firstExpand.Edges || firstExpand.Edges.length === 0) {
    throw new Error(`First Expand returned insufficient nodes/edges`);
}
const preloadedEdgeCache = GraphEngine.Instance.preloadedEdges?.Get?.(LARGE_GRAPH_ID);
const loadedEdgeCount = preloadedEdgeCache?.EdgeIds?.Size ?? null;

// 2. Warm 2-hop Expand context requests (N = SAMPLE_SIZE)
const expandTimes = [];
for (let s = 0; s < SAMPLE_SIZE; s++) {
    const idx = (s * 12_347) % TARGET_CONCEPTS;
    const seed = { EntityName: 'MJ: Graph Concepts', RecordID: makeConceptUuid(idx) };
    const t0 = performance.now();
    const res = await GraphEngine.Instance.Expand('D38 Real DB Scale Graph', [seed], { Depth: 2, MaxNodes: 50 }, ownerUser, provider);
    expandTimes.push(Number((performance.now() - t0).toFixed(2)));
    if (!res.Nodes || res.Nodes.length < 2) {
        throw new Error(`Expand sample ${s} returned <2 nodes`);
    }
}

// 3. Warm FindPath searches (N = SAMPLE_SIZE, 2-hop target via offsets 97 + 251 = 348)
const pathTimes = [];
for (let s = 0; s < SAMPLE_SIZE; s++) {
    const srcIdx = (s * 9_973) % (TARGET_CONCEPTS - 500);
    const tgtIdx = (srcIdx + 348) % TARGET_CONCEPTS;
    const fromNode = { EntityName: 'MJ: Graph Concepts', RecordID: makeConceptUuid(srcIdx) };
    const toNode = { EntityName: 'MJ: Graph Concepts', RecordID: makeConceptUuid(tgtIdx) };
    const t0 = performance.now();
    const res = await GraphEngine.Instance.FindPath('D38 Real DB Scale Graph', fromNode, toNode, { Depth: 3, MaxNodes: 200 }, ownerUser, provider);
    pathTimes.push(Number((performance.now() - t0).toFixed(2)));
    if (!res.Found) {
        throw new Error(`FindPath sample ${s} (${srcIdx} -> ${tgtIdx}) did not find a path`);
    }
}

const unrequestedAfter = GraphEngine.Instance.IsGraphLoaded(UNREQUESTED_GRAPH_ID);
const heapMB = Math.round(process.memoryUsage().heapUsed / (1024 * 1024));

const summary = {
    Benchmark: 'Canon D38 Real-Database Scale (250k concepts / 2M edges)',
    EvaluatedAtIso: new Date().toISOString(),
    Platform: platform,
    Hardware: {
        CpuModel: os.cpus()[0]?.model ?? 'unknown',
        CpuCores: os.cpus().length,
        TotalMemoryGB: Math.round(os.totalmem() / (1024 ** 3)),
        OsPlatform: `${os.platform()} ${os.release()} ${os.arch()}`,
        NodeVersion: process.version,
    },
    Protocol: {
        FirstLoadMode: 'cold-graph-cache-after-Config(true)',
        QueryMode: 'warm-preloaded-graph',
        ExpandSampleSize: SAMPLE_SIZE,
        FindPathSampleSize: SAMPLE_SIZE,
        ExpandOptions: { Depth: 2, MaxNodes: 50 },
        FindPathOptions: { Depth: 3, MaxNodes: 200 },
        SeedMs: seedMs,
    },
    ConceptCount: loadedConcepts.length,
    LoadedEdgeCount: loadedEdgeCount,
    TargetEdges: TARGET_EDGES,
    LazyBefore: lazyBefore,
    UnrequestedLoadedAfter: unrequestedAfter,
    ConceptsLoadMs: conceptsLoadMs,
    EdgesAndFirstExpandMs: edgesAndFirstExpandMs,
    TotalFirstLoadMs: totalFirstLoadMs,
    ExpandP50Ms: Number(percentile(expandTimes, 0.5).toFixed(2)),
    ExpandP95Ms: Number(percentile(expandTimes, 0.95).toFixed(2)),
    ExpandMaxMs: Number(Math.max(...expandTimes).toFixed(2)),
    RawExpandTimesMs: expandTimes,
    FindPathP50Ms: Number(percentile(pathTimes, 0.5).toFixed(2)),
    FindPathP95Ms: Number(percentile(pathTimes, 0.95).toFixed(2)),
    FindPathMaxMs: Number(Math.max(...pathTimes).toFixed(2)),
    RawFindPathTimesMs: pathTimes,
    HeapUsedMB: heapMB,
    MeetsFirstLoadTarget: totalFirstLoadMs < 30_000,
    MeetsExpandP95Target: percentile(expandTimes, 0.95) < 1_000,
    MeetsFindPathP95Target: percentile(pathTimes, 0.95) < 1_000,
};

if (outPath) {
    writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
}
console.log('BENCHMARK_JSON=' + JSON.stringify(summary));
process.exit(0);
