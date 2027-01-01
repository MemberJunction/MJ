/**
 * Independent OS-process worker for R2-H15 verification.
 * Connects independently to PostgreSQL or SQL Server with a fresh V8 heap,
 * initializes InboxSemanticVectorService strictly through production EnsureVectorDbConfigured
 * (querying live MJ: Vector Databases -> MJGlobal.ClassFactory), and drains Alice's
 * persisted MJ: User Settings pending vector-delete outbox.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { SetProvider } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '../../PostgreSQLDataProvider/dist/index.js';
import {
    SQLServerDataProvider,
    SQLServerProviderConfigData,
    setupSQLServerClient,
} from '../../SQLServerDataProvider/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { VectorDBBase } from '../../AI/Vectors/Database/dist/index.js';
import '../../ServerBootstrapLite/dist/index.js';
import {
    InboxSemanticVectorService,
    LoadInboxServer,
} from '../../Communication/inbox-server/dist/index.js';

LoadInboxServer();

const vecStoreFile = process.env.MJ_IT_VECTOR_STORE_FILE;
if (!vecStoreFile) {
    throw new Error('MJ_IT_VECTOR_STORE_FILE is required.');
}
const aliceId = process.env.MJ_IT_ALICE_ID;
if (!aliceId) {
    throw new Error('MJ_IT_ALICE_ID is required.');
}

class IntegrationFileBackedVectorDB extends VectorDBBase {
    constructor(apiKey) {
        super(apiKey || 'it-file-vector-db');
    }
    get RequiresAPIKey() { return false; }
    readStore() {
        try {
            const raw = fs.readFileSync(vecStoreFile, 'utf8');
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }
    writeStore(obj) {
        fs.writeFileSync(vecStoreFile, JSON.stringify(obj), 'utf8');
    }
    ListIndexes() { return { indexes: [] }; }
    GetIndex() { return { success: true, message: '', data: null }; }
    CreateIndex() { return { success: true, message: '', data: null }; }
    DeleteIndex() { return { success: true, message: '', data: null }; }
    EditIndex() { return { success: true, message: '', data: null }; }
    CreateRecord(r) {
        const s = this.readStore();
        s[r.id] = r;
        this.writeStore(s);
        return { success: true, message: '', data: null };
    }
    CreateRecords(rs) {
        const s = this.readStore();
        for (const r of rs) s[r.id] = r;
        this.writeStore(s);
        return { success: true, message: '', data: null };
    }
    GetRecord(p) { return { success: true, message: '', data: this.readStore()[p.id] ?? null }; }
    GetRecords(p) { return { success: true, message: '', data: this.readStore()[p.id] ?? null }; }
    UpdateRecord(r) { return this.CreateRecord(r); }
    UpdateRecords(rs) { return this.CreateRecords(Array.isArray(rs) ? rs : [rs]); }
    DeleteRecord(r) {
        const s = this.readStore();
        delete s[typeof r === 'string' ? r : r.id];
        this.writeStore(s);
        return { success: true, message: '', data: null };
    }
    DeleteRecords(rs) {
        const failFlag = process.env.MJ_IT_VECTOR_FAIL_DELETE_FILE;
        if (failFlag && fs.existsSync(failFlag)) {
            return { success: false, message: 'Simulated file vector DB delete outage', data: null };
        }
        const s = this.readStore();
        for (const r of rs) delete s[typeof r === 'string' ? r : r.id];
        this.writeStore(s);
        return { success: true, message: '', data: null };
    }
    DeleteAllRecords() {
        this.writeStore({});
        return { success: true, message: '', data: null };
    }
    async ListVectorIDs() { return { ids: Object.keys(this.readStore()), hasMore: false }; }
    QueryIndex() { return { success: true, message: '', data: { matches: [] } }; }
}

MJGlobal.Instance.ClassFactory.Register(
    VectorDBBase,
    IntegrationFileBackedVectorDB,
    'IntegrationFileBackedVectorDB',
    100,
    true,
);

async function connectIndependentProvider() {
    const platform = (process.env.DB_PLATFORM || process.env.DB_TYPE || 'sqlserver').trim().toLowerCase();
    const coreSchema = (process.env.MJ_CORE_SCHEMA || '__mj').trim() || '__mj';
    const localRequire = createRequire(import.meta.url);

    if (platform === 'postgresql' || platform === 'pg') {
        const cfg = new PostgreSQLProviderConfigData(
            {
                Host: process.env.PG_HOST || process.env.DB_HOST || '127.0.0.1',
                Port: Number(process.env.PG_PORT || process.env.DB_PORT || 5432),
                Database: process.env.PG_DATABASE || process.env.DB_DATABASE,
                User: process.env.PG_USER || process.env.DB_USERNAME || 'postgres',
                Password: process.env.PG_PASSWORD || process.env.DB_PASSWORD,
            },
            coreSchema,
            60,
            undefined,
            undefined,
            true,
        );
        cfg.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
        const provider = new PostgreSQLDataProvider();
        const ok = await provider.Config(cfg);
        if (!ok) throw new Error('Child PostgreSQLDataProvider.Config failed');
        SetProvider(provider);
        await UserCache.Instance.Refresh(provider, true);
        return {
            provider,
            close: async () => {
                if (typeof provider.Dispose === 'function') await provider.Dispose();
            },
        };
    }

    const mssql = localRequire('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
        server: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 1433),
        database: process.env.DB_DATABASE,
        user: process.env.DB_USERNAME || 'sa',
        password: process.env.DB_PASSWORD,
        options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    const cfg = new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false);
    cfg.RLSEnforcementRolloutConfig = { Mode: 'sensitive' };
    const provider = await setupSQLServerClient(cfg, { awaitDeferred: true });
    SetProvider(provider);
    await UserCache.Instance.Refresh(provider, true);
    return { provider, close: async () => pool.close() };
}

const { provider, close } = await connectIndependentProvider();
try {
    const alice = UserCache.Instance.Users.find((u) => u.ID.toLowerCase() === aliceId.toLowerCase());
    if (!alice) {
        throw new Error(`Child worker could not find Alice user '${aliceId}' in UserCache.`);
    }
    const worker = new InboxSemanticVectorService();
    // Strictly ZERO Configure({ VectorDB }) injection: prove production MJ: Vector Databases + ClassFactory resolution!
    const ensuredProdVectorDb = await worker.EnsureVectorDbConfigured(provider, alice);
    const drain = await worker.DrainPendingVectorDeletes(provider, alice);
    console.log(JSON.stringify({ __mjChildResult: true, ensuredProdVectorDb, drain }));
} finally {
    await close();
}
