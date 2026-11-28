import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CANON_WAVE0B_MEMORY_ACTION_WORLD } from '../world/canon-wave0b-memory-action-world.mjs';
import { Metadata, RunView, SetProvider } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { AIEngine } from '../../AI/Engine/dist/index.js';
import { MemoryManagerAgent } from '../../AI/Agents/dist/index.js';
import { RuntimeActionExecutor } from '../../Actions/Runtime/dist/index.js';
import { ValidateSandboxFetchUrl } from '../../Actions/CodeExecution/dist/index.js';
import { BaseFindActionsAction } from '../../Actions/CoreActions/dist/custom/ai/base-find-actions.action.js';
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

export async function runCanonWave0bMemoryActionCheck(dbOverride = null) {
    const cfg = resolveConnectionConfig();
    const db = dbOverride ?? createRawDbClient(cfg);
    const p = db.platform;
    const w = CANON_WAVE0B_MEMORY_ACTION_WORLD;
    const assertions = [];
    const recordAssertion = (label) => assertions.push(label);

    const cleanup = async () => {
        const noteIds = Object.values(w.notes).map(sqlLit).join(',');
        const agentIds = Object.values(w.agents).map((a) => sqlLit(a.ID)).join(',');
        const userIds = Object.values(w.users).map((u) => sqlLit(u.ID)).join(',');
        const companyIds = Object.values(w.companies).map((c) => sqlLit(c.ID)).join(',');
        const actionIds = [sqlLit(w.actions.runtimeActionID), sqlLit(w.actions.generatedActionID)].join(',');
        const stmts = [
            `DELETE FROM ${tbl(p, 'AIAgentRequest')} WHERE ${col(p, 'AgentID')} IN (${agentIds}) OR ${col(p, 'Comments')} LIKE '%PendingNoteReview:ca040004-%'`,
            `DELETE FROM ${tbl(p, 'AIAgentNote')} WHERE ${col(p, 'ID')} IN (${noteIds})`,
            `DELETE FROM ${tbl(p, 'ConversationDetail')} WHERE ${col(p, 'ID')} = ${sqlLit(w.conversation.detailID)}`,
            `DELETE FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} = ${sqlLit(w.conversation.ID)}`,
            `DELETE FROM ${tbl(p, 'Action')} WHERE ${col(p, 'ID')} IN (${actionIds})`,
            `DELETE FROM ${tbl(p, 'AIAgent')} WHERE ${col(p, 'ID')} IN (${agentIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${companyIds})`,
        ];
        for (const stmt of stmts) {
            try {
                await db.query(stmt);
            } catch {
                // ignore cleanup errors if record was not created yet
            }
        }
    };

    const origMetadataProvider = Metadata.Provider;
    const origRunViewProvider = RunView.Provider;

    try {
        await cleanup();

        // 1. Seed domain companies, users, agents, conversation & ratings
        for (const comp of Object.values(w.companies)) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) VALUES (${sqlLit(comp.ID)}, ${sqlLit(comp.Name)}, ${sqlLit(comp.Description)})`,
            );
        }
        for (const u of Object.values(w.users)) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`,
            );
        }
        for (const ag of Object.values(w.agents)) {
            await db.query(
                `INSERT INTO ${tbl(p, 'AIAgent')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Status')}, ${col(p, 'InjectNotes')}) VALUES (${sqlLit(ag.ID)}, ${sqlLit(ag.Name)}, ${sqlLit(ag.Description)}, 'Active', ${boolLit(p, true)})`,
            );
        }

        const [aiNoteTypeRow] = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'AIAgentNoteType')} WHERE ${col(p, 'Name')} = 'AI'`,
        );
        assert.ok(aiNoteTypeRow, 'AIAgentNoteType "AI" must exist in DB');

        const noteSpecs = [
            { id: w.notes.globalActive, agentId: null, userId: null, companyId: null, status: 'Active', tier: 'Standard', expiresAt: null, text: 'S04 Global Active Note' },
            { id: w.notes.aliceAcmeActive, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.acme.ID, status: 'Active', tier: 'Ephemeral', expiresAt: null, text: 'S04 Alice Acme Active Note' },
            { id: w.notes.aliceAcmeProvisional, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.acme.ID, status: 'Provisional', tier: 'Ephemeral', expiresAt: null, text: 'S04 Alice Acme Provisional Note' },
            { id: w.notes.bobAcmeActive, agentId: w.agents.alpha.ID, userId: w.users.bob.ID, companyId: w.companies.acme.ID, status: 'Active', tier: 'Ephemeral', expiresAt: null, text: 'S04 Bob Acme Active Note' },
            { id: w.notes.aliceBetaActive, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.beta.ID, status: 'Active', tier: 'Ephemeral', expiresAt: null, text: 'S04 Alice Beta Active Note' },
            { id: w.notes.pendingExpired, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.acme.ID, status: 'Pending', tier: 'Standard', expiresAt: new Date(Date.now() - 3600 * 1000).toISOString(), text: 'S04 Expired Pending Note' },
            { id: w.notes.pendingActiveReview, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.acme.ID, status: 'Pending', tier: 'Standard', expiresAt: new Date(Date.now() + 7200 * 1000).toISOString(), text: 'S04 Pending Review Note' },
        ];
        for (const n of noteSpecs) {
            await db.query(
                `INSERT INTO ${tbl(p, 'AIAgentNote')} (${col(p, 'ID')}, ${col(p, 'AgentID')}, ${col(p, 'UserID')}, ${col(p, 'CompanyID')}, ${col(p, 'AgentNoteTypeID')}, ${col(p, 'Type')}, ${col(p, 'Note')}, ${col(p, 'Status')}, ${col(p, 'ProtectionTier')}, ${col(p, 'IsAutoGenerated')}, ${col(p, 'ExpiresAt')}) VALUES (${sqlLit(n.id)}, ${sqlLit(n.agentId)}, ${sqlLit(n.userId)}, ${sqlLit(n.companyId)}, ${sqlLit(aiNoteTypeRow.ID)}, 'Preference', ${sqlLit(n.text)}, ${sqlLit(n.status)}, ${sqlLit(n.tier)}, ${boolLit(p, true)}, ${sqlLit(n.expiresAt)})`,
            );
        }

        await db.query(
            `INSERT INTO ${tbl(p, 'Conversation')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Name')}) VALUES (${sqlLit(w.conversation.ID)}, ${sqlLit(w.users.alice.ID)}, 'Slice 0.4 Rating Conversation')`,
        );
        await db.query(
            `INSERT INTO ${tbl(p, 'ConversationDetail')} (${col(p, 'ID')}, ${col(p, 'ConversationID')}, ${col(p, 'Role')}, ${col(p, 'Message')}, ${col(p, 'UserRating')}, ${col(p, 'UserFeedback')}) VALUES (${sqlLit(w.conversation.detailID)}, ${sqlLit(w.conversation.ID)}, 'AI', 'Here is your concise report.', 9, 'Concise and accurate')`,
        );
        recordAssertion('Seeded multi-tenant companies, users, agents, scoped AI agent notes, and ConversationDetail UserRating row');

        // 2. Boot DataProvider + AIEngine
        const provider = await setupLiveDataProvider(cfg, db);
        const systemUser = UserCache.Instance.GetSystemUser();
        assert.ok(systemUser, 'System user must resolve from UserCache');

        await AIEngine.Instance.Config(true, systemUser, provider);

        // S2-AC-2: _agentNotes startup filter excludes Pending/Archived and loads Active/Provisional
        const cachedNoteIds = new Set(AIEngine.Instance.AgentNotes.map((n) => n.ID.toLowerCase()));
        assert.equal(cachedNoteIds.has(w.notes.aliceAcmeActive), true);
        assert.equal(cachedNoteIds.has(w.notes.aliceAcmeProvisional), true);
        assert.equal(cachedNoteIds.has(w.notes.pendingExpired), false, 'Pending expired note must not preload into _agentNotes');
        assert.equal(cachedNoteIds.has(w.notes.pendingActiveReview), false, 'Pending review note must not preload into _agentNotes');

        // Create Pending note via entity -> stays out of cache; transition -> Active -> in cache; transition -> Archived -> evicted
        const lifecycleNote = await provider.GetEntityObject('MJ: AI Agent Notes', systemUser);
        lifecycleNote.ID = w.notes.transitionLifecycle;
        lifecycleNote.AgentID = w.agents.alpha.ID;
        lifecycleNote.UserID = w.users.alice.ID;
        lifecycleNote.CompanyID = w.companies.acme.ID;
        lifecycleNote.AgentNoteTypeID = aiNoteTypeRow.ID;
        lifecycleNote.Type = 'Preference';
        lifecycleNote.Note = 'S04 Cache Lifecycle Probe';
        lifecycleNote.Status = 'Pending';
        assert.equal(await lifecycleNote.Save(), true);
        assert.equal(AIEngine.Instance.AgentNotes.some((n) => n.ID.toLowerCase() === w.notes.transitionLifecycle), false);

        lifecycleNote.Status = 'Active';
        assert.equal(await lifecycleNote.Save(), true);
        assert.equal(AIEngine.Instance.AgentNotes.some((n) => n.ID.toLowerCase() === w.notes.transitionLifecycle), true);

        lifecycleNote.Status = 'Archived';
        assert.equal(await lifecycleNote.Save(), true);
        assert.equal(AIEngine.Instance.AgentNotes.some((n) => n.ID.toLowerCase() === w.notes.transitionLifecycle), false);
        recordAssertion('S2-AC-2: BaseAIEngine._agentNotes preloaded Active/Provisional only and mutated in-place across Pending -> Active -> Archived');

        // S2-AC-1: Scope isolation on composeNoteFilters + fallbackGetNotesFromCache
        const filterNoCompany = AIEngine.Instance['composeNoteFilters'](w.agents.alpha.ID, w.users.alice.ID, undefined);
        assert.equal(filterNoCompany({ id: w.notes.aliceAcmeActive, agentId: w.agents.alpha.ID, userId: w.users.alice.ID, companyId: w.companies.acme.ID, type: 'Preference', noteText: '', noteEntity: {} }), false);
        assert.equal(filterNoCompany({ id: w.notes.globalActive, agentId: null, userId: null, companyId: null, type: 'Preference', noteText: '', noteEntity: {} }), true);

        const fallbackIds = new Set(
            AIEngine.Instance['fallbackGetNotesFromCache'](w.agents.alpha.ID, w.users.alice.ID, w.companies.acme.ID, 50).map((m) => m.note.ID.toLowerCase()),
        );
        assert.equal(fallbackIds.has(w.notes.aliceAcmeActive), true);
        assert.equal(fallbackIds.has(w.notes.aliceAcmeProvisional), true);
        assert.equal(fallbackIds.has(w.notes.bobAcmeActive), false, 'Bob note must not leak to Alice');
        assert.equal(fallbackIds.has(w.notes.aliceBetaActive), false, 'Beta company note must not leak to Acme');
        recordAssertion('S2-AC-1: AIEngine.composeNoteFilters & fallbackGetNotesFromCache enforced omitted-dimension and cross-tenant isolation against live DB cache');

        // S2-AC-3: MemoryManagerAgent Pending routing/expiration + UserRating reconciliation
        const mmAgent = new MemoryManagerAgent();
        const archiveRes = await mmAgent['archiveExpiredItems'](systemUser);
        assert.equal(archiveRes.notesExpired >= 1, true, 'Expired Pending note must be archived from DB');

        const routeRes = await mmAgent['routePendingNotes'](systemUser, w.agents.alpha.ID);
        assert.equal(routeRes.routed >= 1, true, 'Non-expired Pending note must be routed to MJ: AI Agent Requests');

        const routeResIdempotent = await mmAgent['routePendingNotes'](systemUser, w.agents.alpha.ID);
        assert.equal(routeResIdempotent.routed, 0, 'Already-routed Pending note must not duplicate requests');

        const convRecords = [
            {
                conversationId: w.conversation.ID,
                userId: w.users.alice.ID,
                agentRunId: null,
                messages: [
                    { id: w.conversation.detailID, role: 'AI', message: 'Here is your concise report.', createdAt: new Date(), rating: null, ratingComment: null },
                ],
                hasPositiveRating: false,
                hasNegativeRating: false,
                isUnrated: true,
            },
        ];
        await mmAgent['reconcileConversationDetailRatings'](convRecords, systemUser);
        assert.equal(convRecords[0].messages[0].rating, 9);
        assert.equal(convRecords[0].messages[0].ratingComment, 'Concise and accurate');
        assert.equal(convRecords[0].hasPositiveRating, true);
        assert.equal(convRecords[0].isUnrated, false);
        recordAssertion('S2-AC-3: MemoryManagerAgent archived expired Pending note, idempotently routed active Pending note, and reconciled ConversationDetail.UserRating');

        // S2-AC-4: MJActionEntityServer server-side approval stamping & invalidation + FindCandidateActions + RuntimeActionExecutor limits
        const [actionCat] = await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'ActionCategory')} ORDER BY ${col(p, 'ID')}`);
        assert.ok(actionCat, 'At least one ActionCategory must exist');

        const runtimeAction = await provider.GetEntityObject('MJ: Actions', systemUser);
        runtimeAction.ID = w.actions.runtimeActionID;
        runtimeAction.Name = 'Slice04_Runtime_Action_Test';
        runtimeAction.CategoryID = actionCat.ID;
        runtimeAction.Type = 'Runtime';
        runtimeAction.Status = 'Active';
        // Attempt self-approval during initial creation -> server must force 'Pending'
        runtimeAction.CodeApprovalStatus = 'Approved';
        runtimeAction.CodeApprovedByUserID = w.users.bob.ID;
        runtimeAction.Code = 'return { value: 1 };';
        runtimeAction.RuntimeActionConfiguration = JSON.stringify({
            permissions: { allowedActions: [], allowedAgents: [], allowedEntities: [] },
            limits: { maxMemoryMB: 64, networkAccess: false },
        });
        assert.equal(await runtimeAction.Save(), true);
        assert.equal(runtimeAction.CodeApprovalStatus, 'Pending');
        assert.equal(runtimeAction.CodeApprovedByUserID, null);
        assert.equal(runtimeAction.CodeApprovedAt, null);

        // Brand-new Generated action with CodeLocked=true and pre-populated Code must also start 'Pending'
        const generatedAction = await provider.GetEntityObject('MJ: Actions', systemUser);
        generatedAction.ID = w.actions.generatedActionID;
        generatedAction.Name = 'Slice04_Generated_Action_Test';
        generatedAction.CategoryID = actionCat.ID;
        generatedAction.Type = 'Generated';
        generatedAction.CodeLocked = true;
        generatedAction.Status = 'Active';
        generatedAction.Code = 'return { Success: true };';
        generatedAction.CodeApprovalStatus = 'Approved';
        assert.equal(await generatedAction.Save(), true);
        assert.equal(generatedAction.CodeApprovalStatus, 'Pending');
        assert.equal(generatedAction.CodeApprovedByUserID, null);
        assert.equal(generatedAction.CodeApprovedAt, null);

        // Transition Pending -> Approved (with spoofed approver fields) -> server stamps systemUser.ID + Date
        runtimeAction.CodeApprovalStatus = 'Approved';
        runtimeAction.CodeApprovedByUserID = w.users.bob.ID;
        runtimeAction.CodeApprovedAt = new Date('2019-01-01T00:00:00Z');
        assert.equal(await runtimeAction.Save(), true);
        assert.equal(runtimeAction.CodeApprovedByUserID.toLowerCase(), systemUser.ID.toLowerCase());
        assert.equal(runtimeAction.CodeApprovedAt.getFullYear() >= 2026, true);
        assert.equal(BaseFindActionsAction.IsExecutableAction(runtimeAction), true);

        // Edit Code + try simultaneous Approved -> server resets CodeApprovalStatus='Pending' & clears stamp
        runtimeAction.Code = 'return { value: 2 };';
        runtimeAction.CodeApprovalStatus = 'Approved';
        assert.equal(await runtimeAction.Save(), true);
        assert.equal(runtimeAction.CodeApprovalStatus, 'Pending');
        assert.equal(runtimeAction.CodeApprovedByUserID, null);
        assert.equal(runtimeAction.CodeApprovedAt, null);
        assert.equal(BaseFindActionsAction.IsExecutableAction(runtimeAction), false);

        // Also check RuntimeActionExecutor picks up limits.maxMemoryMB and limits.networkAccess
        let capturedSandboxParams = null;
        const stubService = {
            async execute(execParams) {
                capturedSandboxParams = execParams;
                return { success: true, output: { ok: true } };
            },
        };
        const origGetService = RuntimeActionExecutor.Instance['getCodeExecutionService'];
        RuntimeActionExecutor.Instance['getCodeExecutionService'] = () => stubService;
        try {
            runtimeAction.CodeApprovalStatus = 'Approved';
            assert.equal(await runtimeAction.Save(), true);
            const execRes = await RuntimeActionExecutor.Instance.execute({
                action: runtimeAction,
                params: [],
                contextUser: systemUser,
            });
            assert.equal(execRes.success, true);
            assert.equal(capturedSandboxParams.memoryLimitMB, 64);
            assert.equal(capturedSandboxParams.networkAccess, false);
        } finally {
            RuntimeActionExecutor.Instance['getCodeExecutionService'] = origGetService;
        }

        await assert.rejects(
            () => ValidateSandboxFetchUrl('http://169.254.169.254/latest/meta-data/'),
            /Security Error/
        );
        await assert.rejects(
            () => ValidateSandboxFetchUrl('http://127.0.0.1:4000/graphql'),
            /Security Error/
        );
        recordAssertion('S2-AC-4: MJActionEntityServer stamped/invalidated approvals (including creation-time self-approval prevention) in live DB, BaseFindActionsAction enforced Approved status, RuntimeActionExecutor wired limits, and sandbox fetch blocked SSRF targets');

        return {
            check: 'canon-wave0b-memory-action',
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
