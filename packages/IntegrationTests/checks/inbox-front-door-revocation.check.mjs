import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
    AgentExecutionContext,
    RunView,
    SetProvider,
} from '../../MJCore/dist/index.js';
import { GraphEngine } from '../../MJCoreEntities/dist/index.js';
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
import { EscapeSQLString, MJEventType, MJGlobal, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { BaseEmbeddings } from '../../AI/Core/dist/index.js';
import { VectorDBBase } from '../../AI/Vectors/Database/dist/index.js';
// Normal production bootstrap: importing ServerBootstrapLite MUST auto-register Personal Graph
// security hooks and Inbox revocation listeners WITHOUT any manual test-only registration call (R1-C1).
import '../../ServerBootstrapLite/dist/index.js';
import {
    BuildDraftGroundingFromFrontDoorContext,
    CreatePrincipalContext,
    DeleteInboxUserView,
    DeterministicT0Resolver,
    ExtractIndexedVectorIdsFromMetadata,
    ExtractSenderCandidatesFromMetadata,
    GetInboxSemanticVectorService,
    InboxSemanticVectorService,
    INBOX_ATTACHMENT_VECTOR_ROUTING_METADATA_KEYS,
    INBOX_SPACE_GRANT_REVOKED_EVENT_CODE,
    INBOX_VECTOR_ROUTING_METADATA_KEYS,
    InboxAIService,
    InboxService,
    LoadInboxServer,
    RunInInboxServerWriteScope,
    SaveInboxUserView,
    WaitForPendingInboxRevocationTasks,
} from '../../Communication/inbox-server/dist/index.js';

LoadInboxServer();

const TEST_HMAC_SECRET = 'it-inbox-front-door-revocation-hmac-secret';

class InMemoryPreFilteringVectorDB extends VectorDBBase {
    constructor() {
        super('it-memory-vector-db');
        this.records = new Map();
    }
    ListIndexes() { return { indexes: [] }; }
    GetIndex() { return { success: true, message: '', data: null }; }
    CreateIndex() { return { success: true, message: '', data: null }; }
    DeleteIndex() { return { success: true, message: '', data: null }; }
    EditIndex() { return { success: true, message: '', data: null }; }
    CreateRecord(r) { this.records.set(r.id, r); return { success: true, message: '', data: null }; }
    CreateRecords(rs) { for (const r of rs) this.records.set(r.id, r); return { success: true, message: '', data: null }; }
    GetRecord(p) { return { success: true, message: '', data: this.records.get(p.id) ?? null }; }
    GetRecords(p) { return { success: true, message: '', data: this.records.get(p.id) ?? null }; }
    UpdateRecord(r) {
        const cur = this.records.get(r.id);
        if (cur) this.records.set(r.id, { ...cur, ...r });
        return { success: true, message: '', data: null };
    }
    UpdateRecords(rs) { for (const r of Array.isArray(rs) ? rs : [rs]) this.UpdateRecord(r); return { success: true, message: '', data: null }; }
    DeleteRecord(r) { this.records.delete(r.id); return { success: true, message: '', data: null }; }
    failDelete = false;
    DeleteRecords(rs) { if (this.failDelete) return { success: false, message: 'simulated vector-store outage', data: null }; for (const r of rs) this.records.delete(r.id); return { success: true, message: '', data: null }; }
    DeleteAllRecords() { this.records.clear(); return { success: true, message: '', data: null }; }
    async ListVectorIDs() { return { ids: [...this.records.keys()], hasMore: false }; }
    QueryIndex(params) {
        const qVec = Array.isArray(params.vector) ? params.vector : [0, 0, 1];
        const matches = [];
        for (const rec of this.records.values()) {
            const meta = rec.metadata ?? {};
            if (params.filter && !evalFilter(meta, params.filter)) continue;
            const rVec = Array.isArray(rec.values) ? rec.values : [0, 0, 1];
            let dot = 0, qNorm = 0, rNorm = 0;
            for (let i = 0; i < Math.max(qVec.length, rVec.length); i++) {
                const a = Number(qVec[i] ?? 0);
                const b = Number(rVec[i] ?? 0);
                dot += a * b;
                qNorm += a * a;
                rNorm += b * b;
            }
            const score = qNorm > 0 && rNorm > 0 ? dot / (Math.sqrt(qNorm) * Math.sqrt(rNorm)) : 0;
            if (score <= 0.2) continue;
            matches.push({ id: rec.id, score, metadata: meta });
        }
        matches.sort((a, b) => b.score - a.score);
        return { success: true, message: '', data: { matches: matches.slice(0, params.topK ?? 10) } };
    }
}

function evalFilter(meta, filter) {
    if (Array.isArray(filter.$and)) return filter.$and.every((sub) => evalFilter(meta, sub));
    if (Array.isArray(filter.$or)) return filter.$or.some((sub) => evalFilter(meta, sub));
    for (const [k, cond] of Object.entries(filter)) {
        const val = String(meta[k] ?? '').toLowerCase();
        if (cond && typeof cond === 'object') {
            if ('$eq' in cond) {
                if (val !== String(cond.$eq ?? '').toLowerCase()) return false;
            } else if (Array.isArray(cond.$in)) {
                const s = new Set(cond.$in.map((x) => String(x ?? '').toLowerCase()));
                if (!s.has(val)) return false;
            }
        } else if (val !== String(cond ?? '').toLowerCase()) {
            return false;
        }
    }
    return true;
}

async function createLiveProvider() {
    const platform = (process.env.DB_PLATFORM || 'sqlserver').trim().toLowerCase();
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
        assert.equal(ok, true, 'PostgreSQLDataProvider.Config must succeed');
        SetProvider(provider);
        return {
            provider,
            platform: 'postgresql',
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
    return { provider, platform: 'sqlserver', close: async () => pool.close() };
}

/**
 * Runs deterministic real-DB integration checks for Inbox Front Door Phase 1 & Phase 2:
 * 1. Normal production bootstrap auto-registration (R1-C1) + Personal Graph strict user RLS,
 *    GraphEngine non-leakage (R1-C2), immutable scope (R1-H2), directed outbound-only boundary (R1-H3),
 *    Concept delete guard (R1-H5), explicit Deny precedence (R1-H7), and Agent Binding Guard.
 * 2. MJ: User Views backed Inbox standard & custom views (including effective-snooze behavior).
 * 3. True Two-Principal Live Revocation Killer Test (R1-H22):
 *    - Real persisted supporting record (`MJ: Graph Concepts` in `orgGraph`, gated by real `MJ: Graph Permissions`)
 *      AND real `Org Shared` Inbox channel message (gated by real `MJ: Inbox Accounts.SyncPolicyJSON`)
 *      both holding a unique per-run sentinel fact (`SENTINEL_REVOCATION_FACT_<suffix>`).
 *    - Verify BEFORE revocation across FrontDoorContext, real `InboxService.Search`, Personal Graph, and unconditional `DraftReply`.
 *    - Actually revoke BOTH real DB grants in PostgreSQL/SQL Server + fire `HandleSpaceGrantRevoked`.
 *    - Reopen thread, execute real `InboxService.Search`, inspect Personal Graph, and generate a fresh unconditional `DraftReply`:
 *      assert sentinel disappears from ALL FOUR surfaces while Bob retains shared channel search (R1-H18)!
 */
export async function runInboxFrontDoorLiveCheck() {
    const { provider, platform, close } = await createLiveProvider();
    const cleanup = [];
    const results = { platform, checksPassed: [] };

    try {
        await UserCache.Instance.Refresh(provider);
        const sysUser = UserCache.Instance.GetSystemUser();
        assert.ok(sysUser, 'System user must be present in UserCache');

        const rv = RunView.FromMetadataProvider(provider);
        const usersEntity = provider.EntityByName('MJ: Users');
        const graphsEntity = provider.EntityByName('MJ: Graphs');
        const conceptsEntity = provider.EntityByName('MJ: Graph Concepts');
        const aiAgentsEntity = provider.EntityByName('MJ: AI Agents');
        assert.ok(usersEntity && graphsEntity && conceptsEntity && aiAgentsEntity, 'Core entities must exist');

        const graphTypesRes = await rv.RunView(
            { EntityName: 'MJ: Graph Types', ExtraFilter: `Name = 'Personal'`, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(graphTypesRes.Success && graphTypesRes.Results.length >= 1, 'Personal GraphType must be seeded');
        const personalGraphTypeId = graphTypesRes.Results[0].ID;

        const directedEdgeTypeRes = await rv.RunView(
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: "Name = 'Mentions' AND AllowStored = 1", MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(directedEdgeTypeRes.Success && directedEdgeTypeRes.Results.length >= 1, 'Mentions directed edge type must be seeded');
        const directedEdgeTypeId = directedEdgeTypeRes.Results[0].ID;

        const undirectedEdgeTypeRes = await rv.RunView(
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: "Name = 'RelatedTo' AND AllowStored = 1", MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(undirectedEdgeTypeRes.Success && undirectedEdgeTypeRes.Results.length >= 1, 'RelatedTo undirected edge type must be seeded');
        const undirectedEdgeTypeId = undirectedEdgeTypeRes.Results[0].ID;

        const conceptTypeRes = await rv.RunView(
            { EntityName: 'MJ: Graph Concept Types', ExtraFilter: '', MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(conceptTypeRes.Success && conceptTypeRes.Results.length >= 1, 'At least one MJ: Graph Concept Type must be seeded');
        const defaultConceptTypeId = conceptTypeRes.Results[0].ID;

        const resolverRes = await rv.RunView(
            { EntityName: 'MJ: Inbox Entity Resolvers', ExtraFilter: "DriverClass = 'DeterministicT0'", MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(resolverRes.Success && resolverRes.Results.length >= 1, 'DeterministicT0 MJ: Inbox Entity Resolver must be seeded');
        const defaultResolverId = resolverRes.Results[0].ID;

        const existingAgentRes = await rv.RunView(
            { EntityName: 'MJ: AI Agents', ExtraFilter: '', MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(existingAgentRes.Success && existingAgentRes.Results.length >= 1, 'At least one MJ: AI Agent must exist');
        const testAgentId = existingAgentRes.Results[0].ID;

        // Provision 3 isolated real users (Alice = UI User, Bob = Owner+Dev, Elena = external sender)
        const suffix = randomUUID().slice(0, 8);
        const sentinelFact = `SENTINEL_REVOCATION_FACT_${suffix}`;
        const uiRoleRes = await rv.RunView({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, ResultType: 'simple' }, sysUser);
        const devRoleRes = await rv.RunView({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Developer'`, ResultType: 'simple' }, sysUser);
        const uiRoleId = uiRoleRes.Results[0]?.ID;
        const devRoleId = devRoleRes.Results[0]?.ID;
        assert.ok(uiRoleId && devRoleId, 'UI and Developer roles must exist');

        const createTestUser = async (first, last, email, type, roleIds) => {
            const u = await provider.GetEntityObject('MJ: Users', sysUser);
            u.Name = `${first} ${last}`;
            u.FirstName = first;
            u.LastName = last;
            u.Email = email;
            u.Type = type;
            u.IsActive = true;
            assert.ok(await u.Save(), `Failed to create test user ${email}: ${u.LatestResult?.CompleteMessage}`);
            cleanup.push(async () => {
                if (await u.Delete()) return;
                // Record Changes and other history keep a user from being deleted, so deactivate instead.
                // The save is refused for the last active Owner besides the system user, which is fine here.
                const leftover = await provider.GetEntityObject('MJ: Users', sysUser);
                if (await leftover.Load(u.ID)) {
                    leftover.IsActive = false;
                    await leftover.Save();
                }
            });

            for (const roleId of roleIds) {
                const ur = await provider.GetEntityObject('MJ: User Roles', sysUser);
                ur.UserID = u.ID;
                ur.RoleID = roleId;
                assert.ok(await ur.Save(), `Failed to assign role to ${email}`);
                cleanup.push(async () => { await ur.Delete(); });
            }
            return u;
        };

        const aliceRow = await createTestUser('Alice', `FrontDoor_${suffix}`, `alice.fd.${suffix}@meridian.example`, 'User', [uiRoleId]);
        const bobRow = await createTestUser('Bob', `Owner_${suffix}`, `bob.owner.${suffix}@meridian.example`, 'Owner', [uiRoleId, devRoleId]);
        // Elena's mail domain differs from Alice's: an account's own domain counts as internal, and Elena must be external
        const elenaRow = await createTestUser('Elena', `Sender_${suffix}`, `elena.sender.${suffix}@northstar-partner.example`, 'User', [uiRoleId]);

        await UserCache.Instance.Refresh(provider);
        const alice = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, aliceRow.ID));
        const bob = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, bobRow.ID));
        assert.ok(alice && bob, 'Test users must refresh into UserCache');

        // =========================================================================
        // CHECK 1: Personal Graph Strict User RLS + Boundary + Binding Guard
        //          (Proves R1-C1 auto-bootstrap, R1-C2, R1-H2, R1-H3, R1-H5, R1-H7)
        // =========================================================================
        const personalGraph = await provider.GetEntityObject('MJ: Graphs', alice);
        personalGraph.Name = `Alice Personal Graph ${suffix}`;
        personalGraph.GraphTypeID = personalGraphTypeId;
        personalGraph.ScopeEntityID = usersEntity.ID;
        personalGraph.ScopeRecordID = alice.ID;
        personalGraph.LoadMode = 'OnDemand';
        assert.ok(await personalGraph.Save(), `Alice must be able to create her own Personal Graph: ${personalGraph.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const g = await provider.GetEntityObject('MJ: Graphs', alice);
            if (await g.Load(personalGraph.ID)) await g.Delete();
        });

        // Prove UI-only Alice is DENIED from creating a shared Org Graph by strict UI: Own Personal Graphs Only RLS
        const forbiddenShared = await provider.GetEntityObject('MJ: Graphs', alice);
        forbiddenShared.Name = `Forbidden Shared Graph ${suffix}`;
        forbiddenShared.GraphTypeID = personalGraphTypeId;
        forbiddenShared.ScopeEntityID = null;
        forbiddenShared.ScopeRecordID = null;
        forbiddenShared.LoadMode = 'OnDemand';
        assert.equal(await forbiddenShared.Save(), false, 'UI-only user MUST be denied from creating a shared Org graph');

        // Create a shared Org graph (as Bob Owner+Developer)
        const orgGraph = await provider.GetEntityObject('MJ: Graphs', bob);
        orgGraph.Name = `Org Graph ${suffix}`;
        orgGraph.GraphTypeID = personalGraphTypeId;
        orgGraph.ScopeEntityID = null;
        orgGraph.ScopeRecordID = null;
        orgGraph.LoadMode = 'OnDemand';
        assert.ok(await orgGraph.Save(), `Org graph creation failed: ${orgGraph.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const g = await provider.GetEntityObject('MJ: Graphs', bob);
            if (await g.Load(orgGraph.ID)) await g.Delete();
        });

        // R1-H2: Promoting an existing Shared graph into a Personal Graph MUST be rejected!
        const promoteShared = await provider.GetEntityObject('MJ: Graphs', bob);
        assert.ok(await promoteShared.Load(orgGraph.ID));
        promoteShared.ScopeEntityID = usersEntity.ID;
        promoteShared.ScopeRecordID = bob.ID;
        assert.equal(await promoteShared.Save(), false, 'Promoting a Shared graph into a Personal Graph MUST be rejected (R1-H2)');

        // 1a. Alice sees her Personal Graph; Bob (EVEN AS OWNER!) sees ZERO rows via live SQL/PG RLS!
        const aliceGraphs = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${EscapeSQLString(personalGraph.ID)}'`, ResultType: 'simple' },
            alice,
        );
        assert.equal(aliceGraphs.Results.length, 1, 'Alice must see her own Personal Graph');

        const bobGraphs = await rv.RunView(
            { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${EscapeSQLString(personalGraph.ID)}'`, ResultType: 'simple' },
            bob,
        );
        assert.equal(bobGraphs.Results.length, 0, 'Bob (even as Owner!) MUST see 0 rows of Alice Personal Graph under strict RLS');

        // R1-C2: GraphEngine shared cache MUST NEVER expose Alice's Personal Graph or concepts to Bob!
        await GraphEngine.Instance.Config(true, sysUser, provider);
        assert.equal(
            GraphEngine.Instance.Graphs.some((g) => UUIDsEqual(g.ID, personalGraph.ID)),
            false,
            'GraphEngine.Graphs shared cache MUST exclude Personal Graphs (R1-C2)',
        );
        const bobEngineConcepts = await GraphEngine.Instance.ConceptsForGraph(personalGraph.ID, bob, provider);
        assert.equal(bobEngineConcepts.length, 0, 'GraphEngine.ConceptsForGraph MUST return 0 concepts to non-owner Bob (R1-C2)');

        // 1b. Sharing Alice's Personal Graph via MJ: Graph Permissions MUST be rejected!
        const forbiddenPerm = await provider.GetEntityObject('MJ: Graph Permissions', alice);
        forbiddenPerm.GraphID = personalGraph.ID;
        forbiddenPerm.UserID = bob.ID;
        forbiddenPerm.PermissionLevel = 'Read';
        assert.equal(await forbiddenPerm.Save(), false, 'Sharing a Personal Graph via MJ: Graph Permissions must be rejected');

        // 1c. Directed outbound edge from Alice's Personal Graph -> shared record (Elena user) SUCCEEDS
        const outboundEdge = await provider.GetEntityObject('MJ: Graph Edges', alice);
        outboundEdge.GraphID = personalGraph.ID;
        outboundEdge.EdgeTypeID = directedEdgeTypeId;
        outboundEdge.SourceEntityID = usersEntity.ID;
        outboundEdge.SourceRecordID = alice.ID;
        outboundEdge.TargetEntityID = usersEntity.ID;
        outboundEdge.TargetRecordID = elenaRow.ID;
        outboundEdge.Origin = 'Inferred';
        outboundEdge.Status = 'Approved';
        assert.ok(await outboundEdge.Save(), `Directed outbound personal edge must succeed: ${outboundEdge.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const e = await provider.GetEntityObject('MJ: Graph Edges', alice);
            if (await e.Load(outboundEdge.ID)) await e.Delete();
        });

        // R1-H3: Undirected edge crossing Personal Graph boundary MUST be blocked!
        const undirectedEdge = await provider.GetEntityObject('MJ: Graph Edges', alice);
        undirectedEdge.GraphID = personalGraph.ID;
        undirectedEdge.EdgeTypeID = undirectedEdgeTypeId;
        undirectedEdge.SourceEntityID = usersEntity.ID;
        undirectedEdge.SourceRecordID = alice.ID;
        undirectedEdge.TargetEntityID = usersEntity.ID;
        undirectedEdge.TargetRecordID = elenaRow.ID;
        undirectedEdge.Origin = 'Inferred';
        undirectedEdge.Status = 'Approved';
        assert.equal(await undirectedEdge.Save(), false, 'Undirected edge crossing Personal Graph boundary MUST be rejected (R1-H3)');

        // R1-H3: Moving an existing Personal edge into a Shared Org graph MUST be blocked!
        const moveEdge = await provider.GetEntityObject('MJ: Graph Edges', alice);
        assert.ok(await moveEdge.Load(outboundEdge.ID));
        moveEdge.GraphID = orgGraph.ID;
        assert.equal(await moveEdge.Save(), false, 'Moving a Personal Graph edge into a Shared graph MUST be rejected (R1-H3)');

        // Bob (even as Owner) MUST see 0 edges of Alice's Personal Graph!
        const bobEdges = await rv.RunView(
            { EntityName: 'MJ: Graph Edges', ExtraFilter: `ID = '${EscapeSQLString(outboundEdge.ID)}'`, ResultType: 'simple' },
            bob,
        );
        assert.equal(bobEdges.Results.length, 0, 'Bob (even as Owner!) MUST see 0 edges from Alice Personal Graph');

        // 1d. Inbound edge from Org Graph -> Alice's Personal Graph node MUST be blocked!
        const inboundEdge = await provider.GetEntityObject('MJ: Graph Edges', bob);
        inboundEdge.GraphID = orgGraph.ID;
        inboundEdge.EdgeTypeID = directedEdgeTypeId;
        inboundEdge.SourceEntityID = usersEntity.ID;
        inboundEdge.SourceRecordID = bob.ID;
        inboundEdge.TargetEntityID = graphsEntity.ID;
        inboundEdge.TargetRecordID = personalGraph.ID;
        inboundEdge.Origin = 'Declared';
        inboundEdge.Status = 'Approved';
        assert.equal(await inboundEdge.Save(), false, 'Shared/Org graph MUST NOT create inbound edge targeting a Personal Graph');

        // 1e. Unbound agent inside AgentExecutionContext (auto-registered without manual EnsurePersonalGraphSecurityRegistered!):
        const unboundAgentId = randomUUID();
        await assert.rejects(
            () =>
                AgentExecutionContext.Instance.Run({ AgentID: unboundAgentId, AgentName: 'Unbound Test Agent' }, async () => {
                    return rv.RunView(
                        { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${EscapeSQLString(personalGraph.ID)}'`, ResultType: 'simple' },
                        alice,
                    );
                }),
            (err) => err && err.ErrorCode === 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            'Unbound agent explicitly targeting Personal Graph must fail with AGENT_PERSONAL_GRAPH_NOT_BOUND (R1-C1)',
        );
        const unboundBroadRead = await AgentExecutionContext.Instance.Run({ AgentID: unboundAgentId, AgentName: 'Unbound Test Agent' }, async () => {
            return rv.RunView({ EntityName: 'MJ: Graphs', ExtraFilter: '', ResultType: 'simple' }, alice);
        });
        assert.equal(
            unboundBroadRead.Results.some((g) => UUIDsEqual(g.ID, personalGraph.ID)),
            false,
            'Unbound agent broad query MUST exclude Alice Personal Graph',
        );

        // R1-H5: Personal Concept delete by ReadOnly-bound agent MUST fail with AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND!
        const personalConcept = await provider.GetEntityObject('MJ: Graph Concepts', alice);
        personalConcept.GraphID = personalGraph.ID;
        personalConcept.Name = `Alice Private Note ${suffix}`;
        personalConcept.Description = 'Private note for ReadOnly delete test';
        personalConcept.ConceptTypeID = defaultConceptTypeId;
        personalConcept.Status = 'Approved';
        personalConcept.Origin = 'Declared';
        assert.ok(await personalConcept.Save(), `Alice personal concept save failed: ${personalConcept.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const c = await provider.GetEntityObject('MJ: Graph Concepts', alice);
            if (await c.Load(personalConcept.ID)) await c.Delete();
        });

        const agentPolicy = await provider.GetEntityObject('MJ: AI Agent User Policies', sysUser);
        agentPolicy.AgentID = testAgentId;
        agentPolicy.UserID = alice.ID;
        agentPolicy.Status = 'Active';
        agentPolicy.Settings = JSON.stringify({ UserPolicySettings: { personalGraphAccess: 'ReadOnly' } });
        assert.ok(await agentPolicy.Save(), `Agent user policy save failed: ${agentPolicy.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const p = await provider.GetEntityObject('MJ: AI Agent User Policies', sysUser);
            if (await p.Load(agentPolicy.ID)) await p.Delete();
        });

        // The authorized agent can read the concept; an agent Alice never authorized cannot, by query or by Load.
        const readConceptAsAgent = (agentId, agentName) =>
            AgentExecutionContext.Instance.Run({ AgentID: agentId, AgentName: agentName }, async () => {
                const byQuery = await rv.RunView(
                    { EntityName: 'MJ: Graph Concepts', ExtraFilter: `ID = '${EscapeSQLString(personalConcept.ID)}'`, ResultType: 'simple', BypassCache: true },
                    alice,
                );
                const c = await provider.GetEntityObject('MJ: Graph Concepts', alice);
                return { QueryRows: byQuery.Results.length, Loaded: await c.Load(personalConcept.ID) };
            });
        assert.deepEqual(
            await readConceptAsAgent(testAgentId, 'ReadOnly Bound Agent'),
            { QueryRows: 1, Loaded: true },
            'ReadOnly agent authorized by Alice MUST be able to read her Personal Graph Concept',
        );
        const isNotBoundError = (err) => err?.ErrorCode === 'AGENT_PERSONAL_GRAPH_NOT_BOUND';
        await assert.rejects(
            () => readConceptAsAgent(unboundAgentId, 'Unbound Test Agent'),
            isNotBoundError,
            'Unbound agent MUST NOT read a Personal Graph Concept',
        );

        await assert.rejects(
            () =>
                AgentExecutionContext.Instance.Run({ AgentID: testAgentId, AgentName: 'ReadOnly Bound Agent' }, async () => {
                    const c = await provider.GetEntityObject('MJ: Graph Concepts', alice);
                    assert.ok(await c.Load(personalConcept.ID));
                    await c.Delete();
                }),
            (err) => err && err.ErrorCode === 'AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND',
            'ReadOnly agent MUST be blocked from deleting a Personal Graph Concept (R1-H5)',
        );

        // R1-H7: Explicit policy 'Deny' MUST override BOTH EntityAccessRules AND an enabled connected-account binding!
        let ucaTypeId = null;
        const ucaTypeRes = await rv.RunView(
            { EntityName: 'MJ: User Connected Account Types', ExtraFilter: "IsEnabledForOrg = 1 AND Status = 'Active'", MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        if (ucaTypeRes.Success && ucaTypeRes.Results.length > 0) {
            ucaTypeId = ucaTypeRes.Results[0].ID;
        } else {
            const tempType = await provider.GetEntityObject('MJ: User Connected Account Types', sysUser);
            tempType.Name = `FrontDoor Test Type ${suffix}`;
            tempType.Code = `fd_test_${suffix}`;
            tempType.Category = 'Communication';
            tempType.AuthFlow = 'API Key';
            tempType.FieldSchemaJSON = JSON.stringify({ fields: [{ name: 'apiKey', label: 'API Key', type: 'password', required: true }] });
            tempType.IsEnabledForOrg = true;
            tempType.AllowMultiplePerUser = true;
            tempType.Status = 'Active';
            assert.ok(await tempType.Save(), `Temp UCA type save failed: ${tempType.LatestResult?.CompleteMessage}`);
            ucaTypeId = tempType.ID;
            cleanup.push(async () => {
                const t = await provider.GetEntityObject('MJ: User Connected Account Types', sysUser);
                if (await t.Load(tempType.ID)) await t.Delete();
            });
        }
        {
            const uca = await provider.GetEntityObject('MJ: User Connected Accounts', sysUser);
            uca.UserID = alice.ID;
            uca.TypeID = ucaTypeId;
            uca.ExternalAccountID = `ext-fd-${suffix}`;
            uca.ExternalEmail = aliceRow.Email;
            uca.DisplayName = `Alice Connected ${suffix}`;
            uca.Status = 'Connected';
            uca.ConnectedAt = new Date();
            assert.ok(await uca.Save(), `Connected account save failed: ${uca.LatestResult?.CompleteMessage}`);
            cleanup.push(async () => {
                const a = await provider.GetEntityObject('MJ: User Connected Accounts', sysUser);
                if (await a.Load(uca.ID)) await a.Delete();
            });

            const connectedBinding = await provider.GetEntityObject('MJ: User Connected Account Bindings', sysUser);
            connectedBinding.UserConnectedAccountID = uca.ID;
            connectedBinding.UserID = alice.ID;
            connectedBinding.TargetEntityID = aiAgentsEntity.ID;
            connectedBinding.TargetRecordID = testAgentId;
            connectedBinding.IsEnabled = true;
            connectedBinding.AllowedScopesJSON = JSON.stringify(['personal_graph:write']);
            assert.ok(await connectedBinding.Save(), `Connected account binding save failed: ${connectedBinding.LatestResult?.CompleteMessage}`);
            cleanup.push(async () => {
                const b = await provider.GetEntityObject('MJ: User Connected Account Bindings', sysUser);
                if (await b.Load(connectedBinding.ID)) await b.Delete();
            });
        }

        agentPolicy.EntityAccessRules = JSON.stringify([{ Entity: 'MJ: Graphs', Access: 'ReadWrite', Scope: 'PersonalGraph' }]);
        agentPolicy.Settings = JSON.stringify({ UserPolicySettings: { personalGraphAccess: 'Deny' } });
        assert.ok(await agentPolicy.Save(), `Updating policy to Deny failed: ${agentPolicy.LatestResult?.CompleteMessage}`);

        await assert.rejects(
            () =>
                AgentExecutionContext.Instance.Run({ AgentID: testAgentId, AgentName: 'Explicitly Denied Agent' }, async () => {
                    return rv.RunView(
                        { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${EscapeSQLString(personalGraph.ID)}'`, ResultType: 'simple' },
                        alice,
                    );
                }),
            (err) => err && err.ErrorCode === 'AGENT_PERSONAL_GRAPH_DENIED',
            'Explicit Deny policy MUST override enabled connected-account binding (R1-H7)',
        );

        results.checksPassed.push('personal_graph_rls_outbound_only_and_agent_binding_guard');

        // =========================================================================
        // CHECK 2: MJ: User Views Backed Standard & Custom Inbox Views
        // =========================================================================
        const svc = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
        const stdViews = await svc.ListInboxUserViews(provider, alice);
        const stdNames = stdViews.map((v) => v.Name);
        for (const expected of ['Inbox', 'Needs Reply', 'Starred', 'Snoozed', 'Archive', 'Sent']) {
            assert.ok(stdNames.includes(expected), `Standard Inbox MJ: User View '${expected}' must be present (got ${stdNames.join(', ')})`);
        }

        const customSave = await SaveInboxUserView(provider, alice, {
            Name: `Urgent Action ${suffix}`,
            Description: 'Real DB custom view test',
            FilterSpec: {
                Logic: 'and',
                Filters: [
                    { Field: 'TriagePriority', Operator: 'eq', Value: 'Urgent' },
                    { Field: 'NeedsReply', Operator: 'eq', Value: true },
                ],
            },
            SortItems: [{ Field: 'LastMessageAt', Direction: 'desc' }],
        });
        assert.ok(customSave.Success && customSave.View, `Custom view save failed: ${customSave.ErrorMessage}`);
        cleanup.push(async () => { await DeleteInboxUserView(provider, alice, customSave.View.ID); });

        // Auto-provision Alice's personal Inbox account through the real InboxService flow
        const discovered = await svc.ListChannels(provider, alice);
        assert.ok(discovered.Accounts.length > 0, 'InboxService.ListChannels must auto-provision Alice native account');
        const nativeAcct = discovered.Accounts[0];

        // Threads on the native MJ Collaboration account are visible only when they point at a conversation the user can read.
        const createConversation = async (ownerUser, name) => {
            const conv = await provider.GetEntityObject('MJ: Conversations', ownerUser);
            conv.Name = name;
            conv.UserID = ownerUser.ID;
            assert.ok(await conv.Save(), `Conversation save failed: ${conv.LatestResult?.CompleteMessage}`);
            cleanup.push(async () => {
                const c = await provider.GetEntityObject('MJ: Conversations', ownerUser);
                if (await c.Load(conv.ID)) await c.Delete();
            });
            return conv.ID;
        };

        const createThread = async (ownerUser, accountId, subject, priority, needsReply, opts = {}) => {
            const writeUser = opts.writeUser ?? ownerUser;
            const t = await provider.GetEntityObject('MJ: Inbox Threads', writeUser);
            t.OwnerUserID = ownerUser.ID;
            t.AccountID = accountId;
            t.ProviderThreadID = opts.providerThreadId ?? `thr-it-${randomUUID()}`;
            t.Subject = subject;
            t.Snippet = opts.snippet ?? 'Are we still on?';
            t.Status = opts.status ?? 'Open';
            t.DeletionState = 'Active';
            t.TriagePriority = priority;
            t.NeedsReply = needsReply;
            t.IsRead = false;
            t.IsStarred = false;
            t.IsArchived = false;
            t.IsExternalAudience = opts.isExternal ?? true;
            t.LastMessageAt = new Date();
            if (opts.snoozedUntil) t.SnoozedUntil = opts.snoozedUntil;
            assert.ok(
                await RunInInboxServerWriteScope(writeUser.ID, ['MJ: Inbox Threads'], () => t.Save()),
                `Thread save failed: ${t.LatestResult?.CompleteMessage}`,
            );
            cleanup.push(async () => {
                const del = await provider.GetEntityObject('MJ: Inbox Threads', writeUser);
                if (await del.Load(t.ID)) await RunInInboxServerWriteScope(writeUser.ID, ['MJ: Inbox Threads'], () => del.Delete());
            });
            return t;
        };

        const nativeUrgentThread = await createThread(alice, nativeAcct.ID, `Urgent Collaboration Thread ${suffix}`, 'Urgent', true, {
            isExternal: false,
            providerThreadId: await createConversation(alice, `Urgent Collaboration ${suffix}`),
        });
        const nativeNormalThread = await createThread(alice, nativeAcct.ID, `Casual Collaboration Thread ${suffix}`, 'Low', false, {
            providerThreadId: await createConversation(alice, `Casual Collaboration ${suffix}`),
        });
        // Matches the view's filter, but has no conversation behind it, so it must stay hidden.
        const nativeOrphanThread = await createThread(alice, nativeAcct.ID, `Orphan Collaboration Thread ${suffix}`, 'Urgent', true, { isExternal: false });

        const nativeListRes = await svc.ListThreads(provider, alice, { Limit: 25 });
        const nativeListedIds = nativeListRes.Threads.map((t) => t.ID);
        assert.ok(
            nativeListedIds.some((id) => UUIDsEqual(id, nativeNormalThread.ID)),
            'Low priority conversation thread must be listed without the custom view, so the view below is what filters it',
        );
        const viewListRes = await svc.ListThreads(provider, alice, { UserViewID: customSave.View.ID });
        assert.equal(viewListRes.Threads.length, 1, 'Custom MJ: User View must filter strictly to Urgent + NeedsReply thread');
        assert.ok(UUIDsEqual(viewListRes.Threads[0].ID, nativeUrgentThread.ID));
        assert.equal(
            nativeListedIds.some((id) => UUIDsEqual(id, nativeOrphanThread.ID)),
            false,
            'Collaboration thread without a readable conversation MUST stay hidden',
        );
        results.checksPassed.push('mj_user_views_standard_and_custom_inbox_views');

        // The email part below indexes message text, which the native account's NoCache policy forbids, so it runs on
        // accounts of the LocalJsonMultiSource channel (EncryptedBodyCache), with mailboxes in a temporary folder.
        const localChannelRes = await rv.RunView(
            {
                EntityName: 'MJ: Inbox Channel Types',
                ExtraFilter: "DriverClass = 'LocalJsonMultiSource'",
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            sysUser,
        );
        assert.ok(
            localChannelRes.Success && localChannelRes.Results.length > 0,
            'LocalJsonMultiSource channel type required for production SyncAccount check (R2-H15)',
        );
        const localChannelEnt = await provider.GetEntityObject('MJ: Inbox Channel Types', sysUser);
        assert.ok(await localChannelEnt.Load(localChannelRes.Results[0].ID));
        const origLocalChannelActive = Boolean(localChannelEnt.IsActive);
        if (!origLocalChannelActive) {
            localChannelEnt.IsActive = true;
            assert.ok(await localChannelEnt.Save(), 'Failed activating LocalJsonMultiSource channel type for live test');
            cleanup.push(async () => {
                const ch = await provider.GetEntityObject('MJ: Inbox Channel Types', sysUser);
                if (await ch.Load(localChannelRes.Results[0].ID)) {
                    ch.IsActive = origLocalChannelActive;
                    await ch.Save();
                }
            });
        }
        const mockCommDir = fs.mkdtempSync(path.join(os.tmpdir(), `mj-inbox-r2h15-${suffix}-`));
        const prevMockCommDir = process.env.MJ_MOCK_COMM_DIR;
        process.env.MJ_MOCK_COMM_DIR = mockCommDir;
        cleanup.push(async () => {
            if (prevMockCommDir === undefined) delete process.env.MJ_MOCK_COMM_DIR;
            else process.env.MJ_MOCK_COMM_DIR = prevMockCommDir;
            try { fs.rmSync(mockCommDir, { recursive: true, force: true }); } catch { /* ignore */ }
        });
        const createLocalAccount = async (ownerUser, scope, label, address, syncPolicyJson = null) => {
            const a = await provider.GetEntityObject('MJ: Inbox Accounts', sysUser);
            a.ChannelTypeID = localChannelRes.Results[0].ID;
            a.OwnerUserID = ownerUser.ID;
            a.AccountScope = scope;
            a.DisplayLabel = label;
            a.AddressOrHandle = address;
            if (syncPolicyJson) a.SyncPolicyJSON = syncPolicyJson;
            a.HealthStatus = 'Healthy';
            a.IsActive = true;
            assert.ok(await a.Save(), `${scope} account save failed: ${a.LatestResult?.CompleteMessage}`);
            cleanup.push(async () => {
                const del = await provider.GetEntityObject('MJ: Inbox Accounts', sysUser);
                if (await del.Load(a.ID)) await del.Delete();
            });
            return a;
        };
        const acct = await createLocalAccount(alice, 'Personal', `Alice Mail ${suffix}`, `alice-mail-${suffix}@meridian.example`);
        const urgentThread = await createThread(alice, acct.ID, `Urgent Board Renewal ${suffix}`, 'Urgent', true, { isExternal: false });
        const normalThread = await createThread(alice, acct.ID, `Casual FYI ${suffix}`, 'Low', false);

        // =========================================================================
        // CHECK 3: One-Line Email Resolution + True Two-Principal Live Revocation Killer (R1-H22)
        // =========================================================================
        const msg = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        msg.ThreadID = urgentThread.ID;
        msg.AccountID = acct.ID;
        msg.OwnerUserID = alice.ID;
        msg.ProviderMessageID = `msg-it-${randomUUID()}`;
        msg.Direction = 'Inbound';
        msg.MessageKind = 'Original';
        msg.SourceChannelKind = 'Email';
        msg.SenderName = elenaRow.Name;
        msg.SenderAddress = elenaRow.Email;
        msg.Subject = urgentThread.Subject;
        msg.BodyPlainText = 'Are we still on?';
        msg.ReceivedAt = new Date();
        msg.IsDraft = false;
        msg.IsRead = false;
        msg.OutboxState = 'None';
        msg.AuthoredBy = 'External Sender';
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => msg.Save()),
            `Message save failed: ${msg.LatestResult?.CompleteMessage}`,
        );
        cleanup.push(async () => {
            const m = await provider.GetEntityObject('MJ: Inbox Messages', alice);
            if (await m.Load(msg.ID)) await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => m.Delete());
        });

        // Metadata-driven ExtendedType='Email' resolves Elena from From alone (zero body mention!)
        const t0 = new DeterministicT0Resolver();
        const resolved = await t0.ResolveCandidatesWithDisambiguation(
            provider,
            CreatePrincipalContext(alice),
            'Are we still on?',
            TEST_HMAC_SECRET,
            [{ Address: elenaRow.Email, Name: elenaRow.Name }],
            [],
            new Map(),
            { SenderAddress: elenaRow.Email, SenderName: elenaRow.Name },
        );
        assert.equal(resolved.SenderAmbiguous, false);
        assert.ok(
            resolved.Links.some((l) => UUIDsEqual(l.TargetEntityID, usersEntity.ID) && UUIDsEqual(l.TargetRecordID, elenaRow.ID)),
            'Dynamic ExtendedType=Email discovery must match Elena from From header alone',
        );

        // R2-H1: Same display name with a contradictory email MUST produce 0 active links!
        const contradictoryResolved = await t0.ResolveCandidatesWithDisambiguation(
            provider,
            CreatePrincipalContext(alice),
            `Hi ${elenaRow.Name}, checking in.`,
            TEST_HMAC_SECRET,
            [{ Address: `contradict-${suffix}@other.example`, Name: elenaRow.Name }],
            [],
            new Map(),
            { SenderAddress: `contradict-${suffix}@other.example`, SenderName: elenaRow.Name },
        );
        assert.equal(
            contradictoryResolved.Links.some((l) => UUIDsEqual(l.TargetRecordID, elenaRow.ID)),
            false,
            'Contradictory email MUST NOT create an active link via display name fallback (R2-H1)',
        );

        // --- Supporting Source 1: Persisted MJ: Graph Concepts row in Bob's orgGraph holding sentinelFact ---
        const orgConcept = await provider.GetEntityObject('MJ: Graph Concepts', bob);
        orgConcept.GraphID = orgGraph.ID;
        orgConcept.Name = `Settlement Guidance ${sentinelFact}`;
        orgConcept.Description = `Confidential settlement terms: ${sentinelFact}`;
        orgConcept.ConceptTypeID = defaultConceptTypeId;
        orgConcept.Status = 'Approved';
        orgConcept.Origin = 'Declared';
        assert.ok(await orgConcept.Save(), `Org concept save failed: ${orgConcept.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const c = await provider.GetEntityObject('MJ: Graph Concepts', bob);
            if (await c.Load(orgConcept.ID)) await c.Delete();
        });

        // Grant Alice REAL DB Read permission on orgGraph via MJ: Graph Permissions
        const aliceOrgPerm = await provider.GetEntityObject('MJ: Graph Permissions', bob);
        aliceOrgPerm.GraphID = orgGraph.ID;
        aliceOrgPerm.UserID = alice.ID;
        aliceOrgPerm.PermissionLevel = 'Read';
        assert.ok(await aliceOrgPerm.Save(), `Granting Alice Read on orgGraph failed: ${aliceOrgPerm.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const p = await provider.GetEntityObject('MJ: Graph Permissions', bob);
            if (await p.Load(aliceOrgPerm.ID)) await p.Delete();
        });

        // Verify Alice CAN read orgConcept via real DB RLS before revocation
        const aliceConceptBefore = await rv.RunView(
            { EntityName: 'MJ: Graph Concepts', ExtraFilter: `ID = '${EscapeSQLString(orgConcept.ID)}'`, ResultType: 'simple' },
            alice,
        );
        assert.equal(aliceConceptBefore.Results.length, 1, 'Alice must read orgConcept via real GraphPermission grant before revocation');

        // Link orgConcept onto Alice's thread AND create an Inferred edge in Alice's Personal Graph
        const conceptLink = await provider.GetEntityObject('MJ: Inbox Entity Links', alice);
        conceptLink.ThreadID = urgentThread.ID;
        conceptLink.MessageID = msg.ID;
        conceptLink.ResolvedForUserID = alice.ID;
        conceptLink.TargetEntityID = conceptsEntity.ID;
        conceptLink.TargetRecordID = orgConcept.ID;
        conceptLink.TargetDisplayName = orgConcept.Name;
        conceptLink.LinkKind = 'Private Link';
        conceptLink.ResolverID = defaultResolverId;
        conceptLink.Confidence = 0.99;
        conceptLink.State = 'Confirmed';
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Entity Links'], () => conceptLink.Save()),
            `Entity link save failed: ${conceptLink.LatestResult?.CompleteMessage}`,
        );
        cleanup.push(async () => {
            const l = await provider.GetEntityObject('MJ: Inbox Entity Links', alice);
            if (await l.Load(conceptLink.ID)) await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Entity Links'], () => l.Delete());
        });

        const conceptPersonalEdge = await provider.GetEntityObject('MJ: Graph Edges', alice);
        conceptPersonalEdge.GraphID = personalGraph.ID;
        conceptPersonalEdge.EdgeTypeID = directedEdgeTypeId;
        conceptPersonalEdge.SourceEntityID = usersEntity.ID;
        conceptPersonalEdge.SourceRecordID = alice.ID;
        conceptPersonalEdge.TargetEntityID = conceptsEntity.ID;
        conceptPersonalEdge.TargetRecordID = orgConcept.ID;
        conceptPersonalEdge.Origin = 'Inferred';
        conceptPersonalEdge.Status = 'Approved';
        assert.ok(await conceptPersonalEdge.Save(), `Personal edge to orgConcept failed: ${conceptPersonalEdge.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const e = await provider.GetEntityObject('MJ: Graph Edges', alice);
            if (await e.Load(conceptPersonalEdge.ID)) await e.Delete();
        });

        // --- Supporting Source 2: Real Org Shared Inbox Account + Thread + Message carrying sentinelFact ---
        const sharedAcct = await createLocalAccount(
            bob,
            'Org Shared',
            `Deal Desk Shared ${suffix}`,
            `deal-desk-${suffix}@meridian.example`,
            JSON.stringify({ AuthorizedUserIDs: [alice.ID] }),
        );

        const sharedThread = await createThread(bob, sharedAcct.ID, `Deal Desk Briefing ${sentinelFact}`, 'High', false, {
            snippet: `Internal brief: ${sentinelFact}`,
            isExternal: false,
            writeUser: sysUser,
        });
        const sharedMsg = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
        sharedMsg.ThreadID = sharedThread.ID;
        sharedMsg.AccountID = sharedAcct.ID;
        sharedMsg.OwnerUserID = bob.ID;
        sharedMsg.ProviderMessageID = `shared-msg-it-${randomUUID()}`;
        sharedMsg.Direction = 'Inbound';
        sharedMsg.MessageKind = 'Original';
        sharedMsg.SourceChannelKind = 'Email';
        sharedMsg.SenderName = bobRow.Name;
        sharedMsg.SenderAddress = bobRow.Email;
        sharedMsg.Subject = sharedThread.Subject;
        sharedMsg.BodyPlainText = `Privileged channel note containing ${sentinelFact}`;
        sharedMsg.ReceivedAt = new Date();
        const sharedAttachmentId = `att-shared-${suffix}`;
        sharedMsg.IsDraft = false;
        sharedMsg.IsRead = false;
        sharedMsg.OutboxState = 'None';
        sharedMsg.AuthoredBy = 'External Sender';
        sharedMsg.MetadataJSON = JSON.stringify({
            attachments: [{ id: sharedAttachmentId, fileName: 'deal-desk-annex.pdf', mimeType: 'application/pdf' }],
        });
        assert.ok(
            await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => sharedMsg.Save()),
            `Shared message save failed: ${sharedMsg.LatestResult?.CompleteMessage}`,
        );
        cleanup.push(async () => {
            const m = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
            if (await m.Load(sharedMsg.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => m.Delete());
        });

        // Index BOTH Alice's personal message and Bob's Org Shared message + 9,500-char multi-segment attachment holding a
        // semantic-only sentinel (ABSENT from Subject, Snippet, and BodyPlainText!) -> verify ZERO prose metadata (R2-H5, R2-H15)!
        const semanticOnlySentinel = `ATTACHMENT_SEMANTIC_ONLY_${suffix.toUpperCase()}`;
        const bobDraftSecret = `BOB_PRIVATE_UNSENT_DRAFT_${suffix}`;
        const tokenEmbedder = async (text) => {
            const s = String(text ?? '');
            return [
                s.includes(sentinelFact) ? 1 : 0,
                s.includes(semanticOnlySentinel) ? 1 : 0,
                s.includes(bobDraftSecret) ? 1 : 0,
                s.includes('Q3 renewal') ? 1 : 0,
            ];
        };
        // Create a REAL push-only MJ: Content Sources record bound to an active non-Off RedactionModeID (R2-H5, R2-H15)!
        const uploadSourceTypeRes = await rv.RunView(
            { EntityName: 'MJ: Content Source Types', ExtraFilter: "DriverClass = 'AutotagUpload'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        const contentTypeRes = await rv.RunView(
            { EntityName: 'MJ: Content Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        const fileTypeRes = await rv.RunView(
            { EntityName: 'MJ: Content File Types', ExtraFilter: "Name = 'Other'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        const redactionModeRes = await rv.RunView(
            { EntityName: 'MJ: Redaction Modes', ExtraFilter: "Status = 'Active' AND Name = 'Redact'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(uploadSourceTypeRes.Success && uploadSourceTypeRes.Results[0]?.ID, 'AutotagUpload ContentSourceType must be seeded');
        assert.ok(contentTypeRes.Success && contentTypeRes.Results[0]?.ID, 'ContentType must be seeded');
        assert.ok(fileTypeRes.Success && fileTypeRes.Results[0]?.ID, 'ContentFileType must be seeded');
        assert.ok(redactionModeRes.Success && redactionModeRes.Results[0]?.ID, 'Active Redact RedactionMode must be seeded');

        const [docTypeRes, tmplRes, vecIdxRes] = await Promise.all([
            rv.RunView({ EntityName: 'MJ: Entity Document Types', ExtraFilter: "Name = 'Search'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, sysUser),
            rv.RunView({ EntityName: 'MJ: Templates', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, sysUser),
            rv.RunView({ EntityName: 'MJ: Vector Indexes', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, sysUser),
        ]);
        const inboxMsgEntity = provider.EntityByName('MJ: Inbox Messages');
        assert.ok(inboxMsgEntity, 'MJ: Inbox Messages metadata required');
        assert.ok(docTypeRes.Success && docTypeRes.Results.length > 0, 'MJ: Entity Document Types Search row required');
        assert.ok(tmplRes.Success && tmplRes.Results.length > 0, 'MJ: Templates row required');
        assert.ok(vecIdxRes.Success && vecIdxRes.Results.length > 0, 'MJ: Vector Indexes row required');

        const inboxEntityDoc = await provider.GetEntityObject('MJ: Entity Documents', sysUser);
        inboxEntityDoc.Name = `Inbox Front Door Live Messages Doc ${suffix}`;
        inboxEntityDoc.TypeID = docTypeRes.Results[0].ID;
        inboxEntityDoc.EntityID = inboxMsgEntity.ID;
        inboxEntityDoc.TemplateID = tmplRes.Results[0].ID;
        inboxEntityDoc.VectorIndexID = vecIdxRes.Results[0].ID;
        inboxEntityDoc.Status = 'Active';
        inboxEntityDoc.PotentialMatchThreshold = 0.7;
        inboxEntityDoc.AbsoluteMatchThreshold = 0.95;
        assert.ok(await inboxEntityDoc.Save(), `Failed saving live MJ: Entity Documents: ${inboxEntityDoc.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const erds = await rv.RunView({ EntityName: 'MJ: Entity Record Documents', ExtraFilter: `EntityDocumentID = '${inboxEntityDoc.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
            for (const row of erds.Results ?? []) {
                const erd = await provider.GetEntityObject('MJ: Entity Record Documents', sysUser);
                if (await erd.Load(row.ID)) await erd.Delete();
            }
            const ed = await provider.GetEntityObject('MJ: Entity Documents', sysUser);
            if (await ed.Load(inboxEntityDoc.ID)) await ed.Delete();
        });

        const inboxContentSource = await provider.GetEntityObject('MJ: Content Sources', sysUser);
        inboxContentSource.Name = `Inbox Front Door Live Attachments ${suffix}`;
        inboxContentSource.ContentTypeID = contentTypeRes.Results[0].ID;
        inboxContentSource.ContentSourceTypeID = uploadSourceTypeRes.Results[0].ID;
        inboxContentSource.ContentFileTypeID = fileTypeRes.Results[0].ID;
        inboxContentSource.EntityDocumentID = inboxEntityDoc.ID;
        inboxContentSource.VectorIndexID = vecIdxRes.Results[0].ID;
        inboxContentSource.URL = `mj://inbox-attachments/${suffix}`;
        inboxContentSource.RedactionModeID = redactionModeRes.Results[0].ID;
        assert.ok(await inboxContentSource.Save(), `Failed saving live MJ: Content Sources: ${inboxContentSource.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const items = await rv.RunView({ EntityName: 'MJ: Content Items', ExtraFilter: `ContentSourceID = '${inboxContentSource.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
            for (const itemRow of items.Results ?? []) {
                const attrs = await rv.RunView({ EntityName: 'MJ: Content Item Attributes', ExtraFilter: `ContentItemID = '${itemRow.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
                for (const attrRow of attrs.Results ?? []) {
                    const at = await provider.GetEntityObject('MJ: Content Item Attributes', sysUser);
                    if (await at.Load(attrRow.ID)) await at.Delete();
                }
                const chunks = await rv.RunView({ EntityName: 'MJ: Content Item Chunks', ExtraFilter: `ContentItemID = '${itemRow.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
                for (const chunkRow of chunks.Results ?? []) {
                    const ch = await provider.GetEntityObject('MJ: Content Item Chunks', sysUser);
                    if (await ch.Load(chunkRow.ID)) await ch.Delete();
                }
                const ci = await provider.GetEntityObject('MJ: Content Items', sysUser);
                if (await ci.Load(itemRow.ID)) await ci.Delete();
            }
            const cs = await provider.GetEntityObject('MJ: Content Sources', sysUser);
            if (await cs.Load(inboxContentSource.ID)) await cs.Delete();
        });

        const vecDb = new InMemoryPreFilteringVectorDB();
        const semSvc = GetInboxSemanticVectorService();
        // R2-H5: Verify IndexAttachment FAILS CLOSED without a configured ContentSourceID!
        semSvc.Configure({ VectorDB: vecDb, Embedder: tokenEmbedder, ContentSourceID: null });
        const longSharedAttachmentText =
            Array.from(
                { length: 20 },
                (_, i) => `Clause ${i + 1}: ` + 'Detailed shared deal desk annex terms. '.repeat(12),
            ).join('\n\n') + `\n\nFinal Addendum: ${semanticOnlySentinel}`;
        assert.ok(longSharedAttachmentText.length > 9500, 'Attachment fixture must exceed 9,500 chars (R2-H5)');
        await assert.rejects(
            () =>
                semSvc.IndexAttachment(provider, bob, {
                    AttachmentID: sharedAttachmentId,
                    MessageID: sharedMsg.ID,
                    ThreadID: sharedThread.ID,
                    AccountID: sharedAcct.ID,
                    OwnerUserID: '',
                    FileName: 'deal-desk-annex.pdf',
                    ExtractedText: longSharedAttachmentText,
                }),
            /ContentSourceID/,
            'IndexAttachment MUST fail closed when ContentSourceID is omitted (R2-H5)',
        );
        assert.equal(vecDb.records.size, 0, 'Refused IndexAttachment MUST NOT write any vector (R2-H5)');

        semSvc.Configure({ VectorDB: vecDb, Embedder: tokenEmbedder, ContentSourceID: inboxContentSource.ID });

        // The same call for the native NoCache account is skipped, and nothing may be stored for it: no vector, no content item.
        const countContentItems = async () => {
            const res = await rv.RunView(
                { EntityName: 'MJ: Content Items', ExtraFilter: `ContentSourceID = '${inboxContentSource.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                sysUser,
            );
            assert.ok(res.Success, `Content item count failed: ${res.ErrorMessage}`);
            return res.Results.length;
        };
        const noCacheAtt = await semSvc.IndexAttachment(provider, alice, {
            AttachmentID: `att-native-${suffix}`,
            MessageID: randomUUID(),
            ThreadID: nativeUrgentThread.ID,
            AccountID: nativeAcct.ID,
            OwnerUserID: alice.ID,
            FileName: 'native-annex.pdf',
            ExtractedText: longSharedAttachmentText,
        });
        assert.equal(noCacheAtt.Indexed, false, 'NoCache account attachment MUST NOT be indexed');
        assert.equal(noCacheAtt.RedactionModeID, 'NoCacheBlocked', 'NoCache account attachment must be skipped because of its cache policy');
        assert.equal(noCacheAtt.SegmentCount, 0);
        assert.deepEqual(noCacheAtt.VectorIDs, []);
        assert.equal(noCacheAtt.ContentItemID, null);
        assert.equal(vecDb.records.size, 0, 'NoCache account attachment MUST NOT write any vector');
        assert.equal(await countContentItems(), 0, 'NoCache account attachment MUST NOT persist a content item');

        const idxPersonal = await semSvc.IndexMessage(provider, alice, msg);
        assert.equal(idxPersonal.Indexed, true);
        const idxShared = await semSvc.IndexMessage(provider, bob, sharedMsg);
        assert.equal(idxShared.Indexed, true);

        const idxSharedAtt = await semSvc.IndexAttachment(provider, bob, {
            AttachmentID: sharedAttachmentId,
            MessageID: sharedMsg.ID,
            ThreadID: sharedThread.ID,
            AccountID: sharedAcct.ID,
            OwnerUserID: '',
            FileName: 'deal-desk-annex.pdf',
            ExtractedText: longSharedAttachmentText,
        });
        assert.equal(idxSharedAtt.Indexed, true);
        assert.ok(idxSharedAtt.ContentItemID, 'Real ContentPipeline ingestion MUST return persisted ContentItemID (R2-H5, R2-H15)');
        assert.ok(idxSharedAtt.SegmentCount >= 4, `9,500-char attachment must split into >=4 segments, got ${idxSharedAtt.SegmentCount} (R2-H5)`);
        assert.equal(idxSharedAtt.VectorIDs.length, idxSharedAtt.SegmentCount);
        // Persist server-controlled indexedVectorIds & indexedContentItemIds onto sharedMsg for R2-H6 live segment-currency verification!
        sharedMsg.MetadataJSON = JSON.stringify({
            attachments: [{ id: sharedAttachmentId, fileName: 'deal-desk-annex.pdf', mimeType: 'application/pdf' }],
            indexedVectorIds: [...(idxShared.VectorIDs ?? []), ...idxSharedAtt.VectorIDs],
            indexedContentItemIds: [idxSharedAtt.ContentItemID],
        });
        assert.ok(
            await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => sharedMsg.Save()),
            `Persisting sharedMsg cleanup inventory failed: ${sharedMsg.LatestResult?.CompleteMessage}`,
        );

        for (const rec of vecDb.records.values()) {
            const allowedKeys =
                rec.metadata?.EntityName === 'MJ: Inbox Message Attachments'
                    ? INBOX_ATTACHMENT_VECTOR_ROUTING_METADATA_KEYS
                    : INBOX_VECTOR_ROUTING_METADATA_KEYS;
            for (const key of Object.keys(rec.metadata ?? {})) {
                assert.ok(allowedKeys.has(key), `Forbidden vector metadata key: ${key}`);
            }
            const serializedMeta = JSON.stringify(rec.metadata ?? {});
            assert.equal(serializedMeta.includes(sentinelFact), false, 'Vector metadata MUST NEVER contain prose sentinelFact');
            assert.equal(serializedMeta.includes(semanticOnlySentinel), false, 'Vector metadata MUST NEVER contain prose semanticOnlySentinel');
        }

        // R2-H7: Prove fresh-worker deletion removes EVERY multi-segment attachment vector using durable MetadataJSON.indexedVectorIds!
        const attDelMsg = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        attDelMsg.ThreadID = urgentThread.ID;
        attDelMsg.AccountID = acct.ID;
        attDelMsg.OwnerUserID = alice.ID;
        attDelMsg.ProviderMessageID = `msg-attdel-${randomUUID()}`;
        attDelMsg.Direction = 'Inbound';
        attDelMsg.MessageKind = 'Reply';
        attDelMsg.SourceChannelKind = 'Email';
        attDelMsg.SenderName = elenaRow.Name;
        attDelMsg.SenderAddress = elenaRow.Email;
        attDelMsg.Subject = 'Temporary Attachment';
        attDelMsg.BodyPlainText = 'See attached annex.';
        attDelMsg.ReceivedAt = new Date();
        attDelMsg.IsDraft = false;
        attDelMsg.IsRead = true;
        attDelMsg.OutboxState = 'None';
        attDelMsg.AuthoredBy = 'External Sender';
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => attDelMsg.Save()),
            `Temp attachment message save failed: ${attDelMsg.LatestResult?.CompleteMessage}`,
        );
        const personalAttIdx = await semSvc.IndexAttachment(provider, alice, {
            AttachmentID: `att-personal-${suffix}`,
            MessageID: attDelMsg.ID,
            ThreadID: urgentThread.ID,
            AccountID: acct.ID,
            OwnerUserID: alice.ID,
            FileName: 'personal-annex.pdf',
            ExtractedText: longSharedAttachmentText,
        });
        assert.ok(personalAttIdx.VectorIDs.length >= 4);
        assert.ok(personalAttIdx.ContentItemID, 'Personal attachment indexing MUST persist real ContentItemID');
        attDelMsg.MetadataJSON = JSON.stringify({
            indexedVectorIds: personalAttIdx.VectorIDs,
            indexedContentItemIds: [personalAttIdx.ContentItemID],
        });
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => attDelMsg.Save()),
            `Persisting indexedVectorIds on attDelMsg failed: ${attDelMsg.LatestResult?.CompleteMessage}`,
        );
        // Simulate fresh worker restart (empty process-local vectorIdsByThread map!)
        semSvc.Reset();
        const unconfiguredRes = await semSvc.DeleteMessageVector(attDelMsg.ID, alice.ID, personalAttIdx.VectorIDs);
        assert.equal(unconfiguredRes.Success, false, 'Unconfigured worker MUST fail closed on vector delete (R2-H7)');
        semSvc.Configure({ VectorDB: vecDb, Embedder: tokenEmbedder });
        const freshDelMsg = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        assert.ok(await freshDelMsg.Load(attDelMsg.ID));
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => freshDelMsg.Delete()),
            `Deleting attDelMsg on fresh worker failed: ${freshDelMsg.LatestResult?.CompleteMessage}`,
        );
        for (const vid of personalAttIdx.VectorIDs) {
            assert.equal(vecDb.records.has(vid), false, `Fresh-worker message delete MUST remove persisted segment vector ${vid} (R2-H7)`);
        }

        // Build DraftReply-enabled InboxService whose AI executor faithfully projects params.data (NEVER constant prose!)
        const capturedDraftData = [];
        const draftSvc = new InboxService({
            HmacSecret: TEST_HMAC_SECRET,
            AIService: new InboxAIService(() => ({
                async ExecutePrompt(params) {
                    const data = { ...(params.data ?? {}) };
                    capturedDraftData.push(data);
                    const verifiedFacts = String(data.verifiedFacts ?? '');
                    const internalOnly = String(data.internalOnlyDoNotDisclose ?? '');
                    return {
                        success: true,
                        result: {
                            subject: `Re: ${String(data.subject ?? '')}`,
                            bodyPlainText: `Grounded reply facts:\n${verifiedFacts}`,
                            cautions: internalOnly ? [internalOnly] : [],
                        },
                    };
                },
            })),
        });

        // --- PHASE A: BEFORE REVOCATION (UNCONDITIONAL ASSERTIONS ON ALL 4 SURFACES) ---
        const beforeList = await draftSvc.ListThreads(provider, alice, { Limit: 25 });
        const beforeThread = await draftSvc.GetThread(provider, alice, urgentThread.ID);
        assert.ok(beforeThread.FrontDoorContext, 'GetThread must return deterministic FrontDoorContext');
        assert.ok(
            beforeThread.FrontDoorContext.VerifiedRecords.some((r) => UUIDsEqual(r.RecordID, orgConcept.ID)),
            'FrontDoorContext.VerifiedRecords must include orgConcept BEFORE revocation',
        );
        assert.ok(
            JSON.stringify(beforeThread.FrontDoorContext).includes(sentinelFact),
            'FrontDoorContext must surface sentinelFact BEFORE revocation',
        );

        const beforeSearch = await draftSvc.Search(provider, alice, { Query: sentinelFact });
        assert.ok(
            beforeSearch.Threads.some((t) => UUIDsEqual(t.ID, sharedThread.ID)),
            'Real InboxService.Search must return authorized Org Shared thread containing sentinelFact BEFORE revocation',
        );

        // Pure semantic-only search BEFORE revocation: semanticOnlySentinel exists ONLY in multi-segment attachment vectors!
        const beforeSemanticOnly = await draftSvc.Search(provider, alice, { Query: semanticOnlySentinel });
        assert.ok(
            beforeSemanticOnly.Threads.some((t) => UUIDsEqual(t.ID, sharedThread.ID)),
            'Real InboxService.Search MUST retrieve sharedThread strictly via multi-segment attachment vector BEFORE revocation (R2-H5, R2-H15)',
        );

        // R3-C1: Two-principal live verification — Alice CANNOT tamper draft indexedVectorIds or delete Bob's vector!
        const aliceDraftTamper = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        aliceDraftTamper.ThreadID = urgentThread.ID;
        aliceDraftTamper.AccountID = acct.ID;
        aliceDraftTamper.OwnerUserID = alice.ID;
        aliceDraftTamper.ProviderMessageID = `draft-r3c1-${randomUUID()}`;
        aliceDraftTamper.Direction = 'Outbound';
        aliceDraftTamper.MessageKind = 'Reply';
        aliceDraftTamper.SourceChannelKind = 'Email';
        aliceDraftTamper.SenderName = alice.Name;
        aliceDraftTamper.SenderAddress = alice.Email;
        aliceDraftTamper.Subject = 'Draft';
        aliceDraftTamper.BodyPlainText = 'Normal draft';
        aliceDraftTamper.IsDraft = true;
        aliceDraftTamper.IsRead = true;
        aliceDraftTamper.OutboxState = 'None';
        aliceDraftTamper.AuthoredBy = 'Human';
        const sharedMsgVid = (idxShared.VectorID || `inbox-msg:${sharedMsg.ID.toLowerCase()}`).toLowerCase();
        aliceDraftTamper.MetadataJSON = JSON.stringify({ indexedVectorIds: [sharedMsgVid] });
        const tamperSaved = await aliceDraftTamper.Save();
        assert.equal(tamperSaved, false, 'Client draft create carrying indexedVectorIds MUST be refused (R3-C1)');
        await semSvc.DeleteMessageVector(msg.ID, alice.ID, [sharedMsgVid], { Provider: provider, User: alice });
        assert.equal(vecDb.records.has(sharedMsgVid), true, 'Alice DeleteMessageVector MUST NEVER delete Bob\'s shared vector (R3-C1)');
        // Re-index Alice's own personal message vector after the R3-C1 cross-delete probe
        await semSvc.IndexMessage(provider, alice, msg);

        // R2-M1: Verify V202612280605-stripped opaque {EntityID, RecordID} (no EntityName) survives load -> save round-trip!
        const r2m1Msg = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        assert.ok(await r2m1Msg.Load(msg.ID));
        const origMeta = r2m1Msg.MetadataJSON;
        r2m1Msg.MetadataJSON = JSON.stringify({
            senderCandidates: [{ EntityID: conceptsEntity.ID, RecordID: orgConcept.ID, MatchedBy: 'DisplayName' }],
        });
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => r2m1Msg.Save()),
            `Opaque senderCandidates save failed (R2-M1): ${r2m1Msg.LatestResult?.CompleteMessage}`,
        );
        const r2m1Reloaded = await provider.GetEntityObject('MJ: Inbox Messages', alice);
        assert.ok(await r2m1Reloaded.Load(msg.ID));
        const parsedOpaque = ExtractSenderCandidatesFromMetadata(r2m1Reloaded.MetadataJSON);
        assert.equal(parsedOpaque.length, 1, 'Migrated opaque {EntityID, RecordID} candidate without EntityName MUST survive load/save round-trip (R2-M1)');
        assert.ok(UUIDsEqual(parsedOpaque[0].EntityID, conceptsEntity.ID));
        r2m1Reloaded.MetadataJSON = origMeta;
        await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => r2m1Reloaded.Save());

        // R3-H1 (Part 1): Bob's unsent draft on sharedThread MUST be hidden from Alice during GetThread!
        const bobSharedDraft = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
        bobSharedDraft.ThreadID = sharedThread.ID;
        bobSharedDraft.AccountID = sharedAcct.ID;
        bobSharedDraft.OwnerUserID = bob.ID;
        bobSharedDraft.ProviderMessageID = `draft-bob-${randomUUID()}`;
        bobSharedDraft.Direction = 'Outbound';
        bobSharedDraft.MessageKind = 'Reply';
        bobSharedDraft.SourceChannelKind = 'Email';
        bobSharedDraft.SenderName = bob.Name;
        bobSharedDraft.SenderAddress = bob.Email;
        bobSharedDraft.Subject = 'Re: Shared';
        bobSharedDraft.BodyPlainText = `BOB_PRIVATE_UNSENT_DRAFT_${suffix}`;
        bobSharedDraft.IsDraft = true;
        bobSharedDraft.IsRead = true;
        bobSharedDraft.OutboxState = 'None';
        bobSharedDraft.AuthoredBy = 'Human';
        assert.ok(
            await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => bobSharedDraft.Save()),
            `Bob unsent shared draft save failed: ${bobSharedDraft.LatestResult?.CompleteMessage}`,
        );
        cleanup.push(async () => {
            const d = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
            if (await d.Load(bobSharedDraft.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => d.Delete());
        });
        const aliceSharedView = await draftSvc.GetThread(provider, alice, sharedThread.ID);
        assert.equal(
            aliceSharedView.Messages.some((m) => (m.BodyPlainText ?? '').includes(`BOB_PRIVATE_UNSENT_DRAFT_${suffix}`)),
            false,
            'Alice reading sharedThread MUST NOT see Bob\'s unsent draft (R3-H1)',
        );
        const aliceSharedDraftSearch = await draftSvc.Search(provider, alice, { Query: `BOB_PRIVATE_UNSENT_DRAFT_${suffix}` });
        assert.equal(
            aliceSharedDraftSearch.Threads.length,
            0,
            'Alice shared keyword Search MUST NOT match Bob\'s unsent draft (R3-H1)',
        );

        // R2-H15: Actual GraphEngine.Instance.Subgraph live traversal BEFORE revocation
        await GraphEngine.Instance.Config(true, sysUser, provider);
        const beforeSubgraph = await GraphEngine.Instance.Subgraph(
            personalGraph.ID,
            [{ EntityName: 'MJ: Users', RecordID: alice.ID }],
            { Depth: 2, Direction: 'Out' },
            alice,
            provider,
        );
        assert.ok(
            beforeSubgraph.Edges.some((e) => UUIDsEqual(e.Target?.RecordID ?? '', orgConcept.ID)),
            `Live GraphEngine.Subgraph MUST traverse personal edge to orgConcept BEFORE revocation (R2-H15); got=${JSON.stringify(beforeSubgraph)}`,
        );

        // R3-H1 (Part 2): Persist generated draft BEFORE revocation -> stamps draftSourceManifest!
        const beforeDraft = await draftSvc.DraftReply(provider, alice, { ThreadID: urgentThread.ID, PersistDraft: true });
        assert.equal(beforeDraft.Success, true, `DraftReply BEFORE revocation MUST succeed unconditionally: ${beforeDraft.ErrorMessage}`);
        assert.ok(beforeDraft.DraftMessageID, 'PersistDraft must return DraftMessageID');
        cleanup.push(async () => {
            const d = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
            if (await d.Load(beforeDraft.DraftMessageID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => d.Delete());
        });
        assert.equal(capturedDraftData.length, 1);
        assert.equal(
            String(capturedDraftData[0].verifiedFacts ?? '').includes(sentinelFact),
            false,
            'External DraftReply verifiedFacts MUST NOT leak internal org concept prose to external recipient (R2-M3)',
        );
        assert.ok(
            String(capturedDraftData[0].internalOnlyDoNotDisclose ?? '').includes(sentinelFact),
            'DraftReply internalOnlyDoNotDisclose prompt grounding MUST contain sentinelFact BEFORE revocation',
        );
        assert.ok(
            (beforeDraft.Cautions ?? []).some((c) => String(c).includes(sentinelFact)),
            'DraftReply output Cautions MUST derive from grounded sentinelFact BEFORE revocation',
        );

        // --- PHASE B: REAL AUTOMATIC LIVE DATABASE REVOCATION (ZERO MANUAL HandleSpaceGrantRevoked CALL! R2-H8, R2-H15) ---
        const revokedBroadcastUserIds = [];
        const revEventSub = MJGlobal.Instance.GetEventListener().subscribe((ev) => {
            if (ev?.event === MJEventType.ComponentEvent && ev.eventCode === INBOX_SPACE_GRANT_REVOKED_EVENT_CODE) {
                if (ev.args?.UserID) revokedBroadcastUserIds.push(String(ev.args.UserID));
            }
        });
        try {
            // 1. Delete Alice's real MJ: Graph Permissions row on orgGraph -> MUST automatically trigger HandleSpaceGrantRevoked!
            const permToDelete = await provider.GetEntityObject('MJ: Graph Permissions', bob);
            assert.ok(await permToDelete.Load(aliceOrgPerm.ID), 'Permission row must load before delete');
            assert.ok(await permToDelete.Delete(), `Deleting Alice GraphPermission failed: ${permToDelete.LatestResult?.CompleteMessage}`);

            // Confirm real DB RLS immediately denies Alice from reading orgConcept
            const aliceConceptAfter = await rv.RunView(
                { EntityName: 'MJ: Graph Concepts', ExtraFilter: `ID = '${EscapeSQLString(orgConcept.ID)}'`, ResultType: 'simple' },
                alice,
            );
            assert.equal(aliceConceptAfter.Results.length, 0, 'Real DB RLS MUST return 0 rows for orgConcept after GraphPermission delete');

            // 2. Revoke Alice's real grant on the Org Shared Inbox account -> MUST automatically trigger HandleSpaceGrantRevoked!
            const sharedAcctToRevoke = await provider.GetEntityObject('MJ: Inbox Accounts', sysUser);
            assert.ok(await sharedAcctToRevoke.Load(sharedAcct.ID));
            sharedAcctToRevoke.SyncPolicyJSON = JSON.stringify({ AuthorizedUserIDs: [] });
            assert.ok(await sharedAcctToRevoke.Save(), `Revoking Alice on Org Shared account failed: ${sharedAcctToRevoke.LatestResult?.CompleteMessage}`);

            // Drain async revocation tasks triggered AUTOMATICALLY by BaseEntityEvent (NO manual HandleSpaceGrantRevoked call!)
            await WaitForPendingInboxRevocationTasks();
        } finally {
            revEventSub.unsubscribe();
        }
        assert.ok(
            revokedBroadcastUserIds.some((uid) => UUIDsEqual(uid, alice.ID)),
            'Committed DB revocation MUST automatically broadcast INBOX_SPACE_GRANT_REVOKED_EVENT_CODE for Alice (R2-H8, R2-H10)',
        );

        // R1-H18: Prove Alice revoking access did NOT destroy Bob's shared channel or attachment vectors!
        const bobSearchAfter = await draftSvc.Search(provider, bob, { Query: sentinelFact });
        assert.ok(
            bobSearchAfter.Threads.some((t) => UUIDsEqual(t.ID, sharedThread.ID)),
            'Bob (Org Shared owner) MUST still find sharedThread after Alice revocation (R1-H18)',
        );
        const bobSemanticAfter = await draftSvc.Search(provider, bob, { Query: semanticOnlySentinel });
        assert.ok(
            bobSemanticAfter.Threads.some((t) => UUIDsEqual(t.ID, sharedThread.ID)),
            'Bob MUST still find sharedThread via semantic-only attachment vector after Alice revocation',
        );

        // --- PHASE C: AFTER REVOCATION (UNCONDITIONAL ASSERTIONS ON ALL 4 SURFACES!) ---
        // Surface 1: Reopened thread FrontDoorContext & verified records
        const afterList = await draftSvc.ListThreads(provider, alice, { Limit: 25 });
        const afterThread = await draftSvc.GetThread(provider, alice, urgentThread.ID);
        assert.ok(afterThread.FrontDoorContext, 'GetThread must still return deterministic FrontDoorContext');
        assert.equal(
            afterThread.FrontDoorContext.VerifiedRecords.some((r) => UUIDsEqual(r.RecordID, orgConcept.ID)),
            false,
            'Revoked orgConcept MUST disappear from FrontDoorContext.VerifiedRecords',
        );
        assert.equal(
            JSON.stringify(afterThread.FrontDoorContext).includes(sentinelFact),
            false,
            'FrontDoorContext MUST completely omit sentinelFact AFTER revocation',
        );
        // R3-H1: Persisted draft stamped with draftSourceManifest MUST be scrubbed on GetThread AFTER revocation!
        const persistedDraftAfter = afterThread.Messages.find((m) => UUIDsEqual(m.ID, beforeDraft.DraftMessageID));
        assert.ok(persistedDraftAfter, 'Persisted draft record should exist on thread');
        assert.equal(
            (persistedDraftAfter.BodyPlainText ?? '').includes(sentinelFact),
            false,
            'Persisted draft BodyPlainText MUST be scrubbed of sentinelFact AFTER source revocation (R3-H1)',
        );
        assert.equal(
            persistedDraftAfter.BodyPlainText,
            null,
            'Stale persisted draft BodyPlainText MUST be nulled after source revocation (R3-H1)',
        );
        assert.equal(
            persistedDraftAfter.Subject,
            null,
            'Stale persisted draft Subject MUST be nulled after source revocation (R3-H1)',
        );
        const afterGrounding = BuildDraftGroundingFromFrontDoorContext(afterThread.FrontDoorContext);
        assert.equal(
            JSON.stringify(afterGrounding).includes(sentinelFact),
            false,
            'BuildDraftGroundingFromFrontDoorContext MUST completely omit sentinelFact AFTER revocation',
        );

        // Surface 2: Real InboxService.Search (SQL + pre-filtered semantic-only attachment search + live hydration)
        const afterSearch = await draftSvc.Search(provider, alice, { Query: sentinelFact });
        assert.equal(
            afterSearch.Threads.length,
            0,
            'Real InboxService.Search MUST return 0 threads for sentinelFact AFTER revocation',
        );
        const afterSemanticOnly = await draftSvc.Search(provider, alice, { Query: semanticOnlySentinel });
        assert.equal(
            afterSemanticOnly.Threads.length,
            0,
            'Real InboxService.Search MUST return 0 threads for semantic-only attachment sentinel AFTER revocation (R2-H15)',
        );

        // Surface 3: Personal Graph inferred edge retracted
        const afterPersonalEdges = await rv.RunView(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `GraphID = '${EscapeSQLString(personalGraph.ID)}' AND TargetRecordID = '${EscapeSQLString(orgConcept.ID)}'`,
                ResultType: 'simple',
            },
            alice,
        );
        assert.equal(
            afterPersonalEdges.Results.length,
            0,
            'Personal Graph inferred edge referencing revoked orgConcept MUST be retracted',
        );
        // R2-H15: Live GraphEngine.Subgraph traversal AFTER automatic revocation MUST return 0 edges to orgConcept!
        const afterSubgraph = await GraphEngine.Instance.Subgraph(
            personalGraph.ID,
            [{ EntityName: 'MJ: Users', RecordID: alice.ID }],
            { Depth: 2, Direction: 'Out' },
            alice,
            provider,
        );
        assert.equal(
            afterSubgraph.Edges.some((e) => UUIDsEqual(e.Target?.RecordID ?? '', orgConcept.ID)),
            false,
            'Live GraphEngine.Subgraph MUST return 0 edges to revoked orgConcept AFTER automatic revocation (R2-H15)',
        );

        // Surface 4: Fresh unconditional DraftReply prompt & prose completely omit sentinelFact!
        const afterDraft = await draftSvc.DraftReply(provider, alice, { ThreadID: urgentThread.ID });
        assert.equal(afterDraft.Success, true, `Fresh DraftReply AFTER revocation MUST succeed unconditionally: ${afterDraft.ErrorMessage}`);
        assert.equal(capturedDraftData.length, 2);
        assert.equal(
            JSON.stringify(capturedDraftData[1]).includes(sentinelFact),
            false,
            'Fresh DraftReply prompt payload MUST completely omit sentinelFact AFTER revocation',
        );
        assert.equal(
            (afterDraft.BodyPlainText ?? '').includes(sentinelFact),
            false,
            'Fresh DraftReply prose MUST completely omit sentinelFact AFTER revocation',
        );
        assert.equal(
            JSON.stringify(afterDraft.Cautions ?? []).includes(sentinelFact),
            false,
            'Fresh DraftReply cautions MUST completely omit sentinelFact AFTER revocation',
        );

        // R2-L1: Seed a representative multi-message (10 messages) + 3-attachment thread for realistic latency measurement
        const repThread = await provider.GetEntityObject('MJ: Inbox Threads', sysUser);
        repThread.AccountID = acct.ID;
        repThread.OwnerUserID = alice.ID;
        repThread.ProviderThreadID = `rep-thr-${suffix}`;
        repThread.Subject = `Representative Multi-Message Thread ${suffix}`;
        repThread.Snippet = 'Quarterly architecture review and annex attachments';
        repThread.Status = 'Open';
        repThread.TriagePriority = 'Normal';
        repThread.MessageCount = 10;
        repThread.UnreadCount = 1;
        repThread.LastMessageAt = new Date();
        assert.ok(await repThread.Save(), `Failed saving representative thread: ${repThread.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const ms = await rv.RunView({ EntityName: 'MJ: Inbox Messages', ExtraFilter: `ThreadID = '${repThread.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
            for (const r of ms.Results ?? []) {
                const me = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
                if (await me.Load(r.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => me.Delete());
            }
            const te = await provider.GetEntityObject('MJ: Inbox Threads', sysUser);
            if (await te.Load(repThread.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Threads'], () => te.Delete());
        });
        const repBaseTime = Date.now() - 10 * 60_000;
        for (let mi = 0; mi < 10; mi++) {
            const rm = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
            rm.ThreadID = repThread.ID;
            rm.AccountID = acct.ID;
            rm.OwnerUserID = alice.ID;
            rm.ProviderMessageID = `rep-msg-${mi}-${suffix}`;
            rm.Direction = mi % 2 === 0 ? 'Inbound' : 'Outbound';
            rm.MessageKind = mi === 0 ? 'Original' : 'Reply';
            rm.SourceChannelKind = 'Email';
            rm.SenderName = mi % 2 === 0 ? elenaRow.Name : alice.Name;
            rm.SenderAddress = mi % 2 === 0 ? elenaRow.Email : alice.Email;
            rm.Subject = repThread.Subject;
            rm.BodyPlainText = `Message #${mi + 1}: ` + 'Detailed discussion of enterprise renewal deliverables, milestones, and SLA checkpoints. '.repeat(8);
            rm.ReceivedAt = new Date(repBaseTime + mi * 60_000);
            rm.SentAt = new Date(repBaseTime + mi * 60_000);
            rm.IsDraft = false;
            rm.IsRead = mi < 9;
            rm.OutboxState = 'None';
            rm.AuthoredBy = 'Human';
            if (mi === 9) {
                const repAtts = [
                    { ID: 'rep-att-1', FileName: 'renewal-schedule.pdf', ContentType: 'application/pdf', SizeBytes: 184320 },
                    { ID: 'rep-att-2', FileName: 'security-addendum.docx', ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', SizeBytes: 92160 },
                    { ID: 'rep-att-3', FileName: 'pricing-matrix.xlsx', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', SizeBytes: 45056 },
                ];
                rm.AttachmentsJSON = JSON.stringify(repAtts);
                rm.MetadataJSON = JSON.stringify({
                    attachments: [
                        { id: 'rep-att-1', fileName: 'renewal-schedule.pdf', mimeType: 'application/pdf', sizeBytes: 184320, extractedText: 'Annual schedule and milestone payment table. '.repeat(15) },
                        { id: 'rep-att-2', fileName: 'security-addendum.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 92160, extractedText: 'SOC2 Type II and data residency commitments. '.repeat(15) },
                        { id: 'rep-att-3', fileName: 'pricing-matrix.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 45056, extractedText: 'Tiered seat pricing breakdown across regions. '.repeat(15) },
                    ],
                });
            }
            assert.ok(await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => rm.Save()), `Failed saving rep message ${mi}`);
        }
        const repThreadPayload = await draftSvc.GetThread(provider, alice, repThread.ID);
        assert.equal(repThreadPayload.Messages.length, 10, 'Representative thread must return all 10 messages');

        // R2-L1: Representative 20-sample warm deterministic thread-open p50/p95 benchmark across urgent, normal, AND 10-msg/3-att threads (< 150ms locked budget)
        const latenciesMs = [];
        const benchmarkThreadIds = [urgentThread.ID, normalThread.ID, repThread.ID];
        for (let i = 0; i < 20; i++) {
            const tid = benchmarkThreadIds[i % benchmarkThreadIds.length];
            const t0Ms = performance.now();
            const openRes = await draftSvc.GetThread(provider, alice, tid);
            const dtMs = performance.now() - t0Ms;
            assert.ok(openRes.FrontDoorContext, 'Warm GetThread must include deterministic FrontDoorContext in single call');
            latenciesMs.push(dtMs);
        }
        latenciesMs.sort((a, b) => a - b);
        const p50Ms = Number(latenciesMs[Math.floor(latenciesMs.length * 0.5)].toFixed(2));
        const p95Ms = Number(latenciesMs[Math.min(latenciesMs.length - 1, Math.ceil(latenciesMs.length * 0.95) - 1)].toFixed(2));
        results.frontDoorP50Ms = p50Ms;
        results.frontDoorP95Ms = p95Ms;
        assert.ok(p95Ms < 150, `Deterministic thread-open p95 latency ${p95Ms}ms (p50=${p50Ms}ms, n=20) exceeded 150ms locked budget (R2-L1)`);

        // R2-L1: Representative concurrent thread-open benchmark (2 waves x 10 parallel GetThread calls = 20 concurrent samples)
        const concurrentLatenciesMs = [];
        for (let wave = 0; wave < 2; wave++) {
            const waveResults = await Promise.all(
                Array.from({ length: 10 }, (_, idx) => {
                    const tid = benchmarkThreadIds[(wave * 10 + idx) % benchmarkThreadIds.length];
                    const t0 = performance.now();
                    return draftSvc.GetThread(provider, alice, tid).then((res) => {
                        assert.ok(res.FrontDoorContext, 'Concurrent GetThread must include deterministic FrontDoorContext');
                        return performance.now() - t0;
                    });
                }),
            );
            concurrentLatenciesMs.push(...waveResults);
        }
        concurrentLatenciesMs.sort((a, b) => a - b);
        const concurrentP50Ms = Number(concurrentLatenciesMs[Math.floor(concurrentLatenciesMs.length * 0.5)].toFixed(2));
        const concurrentP95Ms = Number(
            concurrentLatenciesMs[Math.min(concurrentLatenciesMs.length - 1, Math.ceil(concurrentLatenciesMs.length * 0.95) - 1)].toFixed(2),
        );
        results.frontDoorConcurrentP50Ms = concurrentP50Ms;
        results.frontDoorConcurrentP95Ms = concurrentP95Ms;
        assert.ok(
            concurrentP95Ms < 150,
            `Concurrent thread-open p95 latency ${concurrentP95Ms}ms (p50=${concurrentP50Ms}ms, 2x10 parallel) exceeded 150ms locked budget (R2-L1)`,
        );

        // =========================================================================
        // 4. R2-H15: Production SyncAccount Ingestion + Fresh Independent Worker
        //    Recovery + Live V202612280605 Migration Execution on PG & SQL Server
        // =========================================================================

        const ingestMailbox = `alice-ingest-${suffix}@meridian.example`;
        const ingestProviderMsgId = `prod-ingest-msg-${suffix}`;
        fs.writeFileSync(
            path.join(mockCommDir, `${ingestMailbox}.json`),
            JSON.stringify({
                Mailbox: ingestMailbox,
                Messages: [
                    {
                        ID: ingestProviderMsgId,
                        ExternalID: ingestProviderMsgId,
                        ThreadID: `prod-ingest-thr-${suffix}`,
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: elenaRow.Email,
                        FromName: elenaRow.Name,
                        To: ingestMailbox,
                        ToRecipients: [ingestMailbox],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: `Production Ingestion Check ${suffix}`,
                        Body: 'Can we confirm the renewal timeline today?',
                        CreatedAt: new Date().toISOString(),
                        ReceivedAt: new Date().toISOString(),
                        IsRead: false,
                    },
                ],
                Events: [],
            }),
            'utf8',
        );

        const ingestAcct = await provider.GetEntityObject('MJ: Inbox Accounts', sysUser);
        ingestAcct.OwnerUserID = alice.ID;
        ingestAcct.ChannelTypeID = localChannelRes.Results[0].ID;
        ingestAcct.AccountScope = 'Personal';
        ingestAcct.DisplayLabel = `Alice Prod Ingest ${suffix}`;
        ingestAcct.AddressOrHandle = ingestMailbox;
        ingestAcct.HealthStatus = 'Healthy';
        ingestAcct.IsActive = true;
        assert.ok(await ingestAcct.Save(), `Failed saving prod ingest account: ${ingestAcct.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const a = await provider.GetEntityObject('MJ: Inbox Accounts', sysUser);
            if (await a.Load(ingestAcct.ID)) await a.Delete();
        });

        // R2-H15: Register ONE shared file-backed VectorDB + real BaseEmbeddings driver via MJGlobal.ClassFactory,
        // seed live MJ: Vector Databases + MJ: AI Models rows, Reset() InboxSemanticVectorService (ZERO Configure() injection!),
        // and execute production SyncAccount -> EnsureAutoConfigured -> soft-delete outage -> independent OS child worker drain
        // against the EXACT SAME backing vector store!
        const tempVecStoreFile = path.join(mockCommDir, `shared-vector-store-${suffix}.json`);
        const tempFailDeleteFile = path.join(mockCommDir, `fail-delete-${suffix}.flag`);
        fs.writeFileSync(tempVecStoreFile, '{}', 'utf8');

        class ParentSharedFileVectorDB extends VectorDBBase {
            constructor(apiKey) { super(apiKey || 'it-file-vector-db'); }
            get RequiresAPIKey() { return false; }
            readStore() {
                try {
                    const p = JSON.parse(fs.readFileSync(tempVecStoreFile, 'utf8'));
                    return p && typeof p === 'object' ? p : {};
                } catch { return {}; }
            }
            writeStore(obj) { fs.writeFileSync(tempVecStoreFile, JSON.stringify(obj), 'utf8'); }
            ListIndexes() { return { indexes: [] }; }
            GetIndex() { return { success: true, message: '', data: null }; }
            CreateIndex() { return { success: true, message: '', data: null }; }
            DeleteIndex() { return { success: true, message: '', data: null }; }
            EditIndex() { return { success: true, message: '', data: null }; }
            CreateRecord(r) { const s = this.readStore(); s[r.id] = r; this.writeStore(s); return { success: true, message: '', data: null }; }
            CreateRecords(rs) { const s = this.readStore(); for (const r of rs) s[r.id] = r; this.writeStore(s); return { success: true, message: '', data: null }; }
            GetRecord(p) { return { success: true, message: '', data: this.readStore()[p.id] ?? null }; }
            GetRecords(p) { return { success: true, message: '', data: this.readStore()[p.id] ?? null }; }
            UpdateRecord(r) { return this.CreateRecord(r); }
            UpdateRecords(rs) { return this.CreateRecords(Array.isArray(rs) ? rs : [rs]); }
            DeleteRecord(r) {
                if (fs.existsSync(tempFailDeleteFile)) return { success: false, message: 'Simulated outage', data: null };
                const s = this.readStore(); delete s[typeof r === 'string' ? r : r.id]; this.writeStore(s);
                return { success: true, message: '', data: null };
            }
            DeleteRecords(rs) {
                if (fs.existsSync(tempFailDeleteFile)) return { success: false, message: 'Simulated outage', data: null };
                const s = this.readStore(); for (const r of rs) delete s[typeof r === 'string' ? r : r.id]; this.writeStore(s);
                return { success: true, message: '', data: null };
            }
            DeleteAllRecords() { this.writeStore({}); return { success: true, message: '', data: null }; }
            async ListVectorIDs() { return { ids: Object.keys(this.readStore()), hasMore: false }; }
            QueryIndex() { return { success: true, message: '', data: { matches: [] } }; }
        }
        class IntegrationDeterministicEmbedding extends BaseEmbeddings {
            constructor(apiKey) { super(apiKey || 'it-local-embed'); }
            async EmbedText(params) {
                const vec = await tokenEmbedder(params?.text ?? '');
                return { object: 'object', model: params?.model ?? 'it-det-embed-v1', vector: vec, ModelUsage: { promptTokens: 1, completionTokens: 0 } };
            }
            async EmbedTexts(params) {
                const vectors = await Promise.all((params?.texts ?? []).map((t) => tokenEmbedder(t)));
                return { object: 'list', model: params?.model ?? 'it-det-embed-v1', vectors, ModelUsage: { promptTokens: vectors.length, completionTokens: 0 } };
            }
            async GetEmbeddingModels() { return ['it-det-embed-v1']; }
        }
        MJGlobal.Instance.ClassFactory.Register(VectorDBBase, ParentSharedFileVectorDB, 'IntegrationFileBackedVectorDB', 100, true);
        MJGlobal.Instance.ClassFactory.Register(BaseEmbeddings, IntegrationDeterministicEmbedding, 'IntegrationDeterministicEmbedding', 100, true);

        const testVdb = await provider.GetEntityObject('MJ: Vector Databases', sysUser);
        testVdb.Name = `IT File Vector DB ${suffix}`;
        testVdb.ClassKey = 'IntegrationFileBackedVectorDB';
        testVdb.Description = 'Temporary file-backed VectorDB driver for R2-H15 end-to-end production auto-configure & cross-process gate';
        assert.ok(await testVdb.Save(), `Failed saving temporary MJ: Vector Databases row: ${testVdb.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const v = await provider.GetEntityObject('MJ: Vector Databases', sysUser);
            if (await v.Load(testVdb.ID)) await v.Delete();
        });

        const embTypeRes = await rv.RunView(
            { EntityName: 'MJ: AI Model Types', ExtraFilter: "Name = 'Embeddings'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            sysUser,
        );
        assert.ok(embTypeRes.Success && embTypeRes.Results.length > 0, 'Embeddings AI Model Type must exist in MJ metadata');
        const testEmbModel = await provider.GetEntityObject('MJ: AI Models', sysUser);
        testEmbModel.Name = `IT Deterministic Embedding ${suffix}`;
        testEmbModel.AIModelTypeID = embTypeRes.Results[0].ID;
        testEmbModel.IsActive = true;
        assert.ok(await testEmbModel.Save(), `Failed saving temporary MJ: AI Models row: ${testEmbModel.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const m = await provider.GetEntityObject('MJ: AI Models', sysUser);
            if (await m.Load(testEmbModel.ID)) await m.Delete();
        });
        // The driver and API name of a model come from its inference vendor row
        const [vendorRes, vendorTypeRes] = await rv.RunViews(
            [
                { EntityName: 'MJ: AI Vendors', ExtraFilter: "Name = 'LocalEmbeddings'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
                { EntityName: 'MJ: AI Vendor Type Definitions', ExtraFilter: "Name = 'Inference Provider'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            ],
            sysUser,
        );
        assert.ok(vendorRes.Success && vendorRes.Results.length > 0, 'LocalEmbeddings AI Vendor must be seeded');
        assert.ok(vendorTypeRes.Success && vendorTypeRes.Results.length > 0, 'Inference Provider vendor type must be seeded');
        const testEmbVendor = await provider.GetEntityObject('MJ: AI Model Vendors', sysUser);
        testEmbVendor.ModelID = testEmbModel.ID;
        testEmbVendor.VendorID = vendorRes.Results[0].ID;
        testEmbVendor.TypeID = vendorTypeRes.Results[0].ID;
        testEmbVendor.DriverClass = 'IntegrationDeterministicEmbedding';
        testEmbVendor.APIName = 'it-det-embed-v1';
        testEmbVendor.Status = 'Active';
        assert.ok(await testEmbVendor.Save(), `Failed saving temporary MJ: AI Model Vendors row: ${testEmbVendor.LatestResult?.CompleteMessage}`);
        cleanup.push(async () => {
            const v = await provider.GetEntityObject('MJ: AI Model Vendors', sysUser);
            if (await v.Load(testEmbVendor.ID)) await v.Delete();
        });

        const prevVdbEnv = process.env.MJ_INBOX_VECTOR_DB_CLASS_KEY;
        const prevEmbEnv = process.env.MJ_INBOX_EMBEDDER_CLASS_KEY;
        process.env.MJ_INBOX_VECTOR_DB_CLASS_KEY = 'IntegrationFileBackedVectorDB';
        process.env.MJ_INBOX_EMBEDDER_CLASS_KEY = 'IntegrationDeterministicEmbedding';
        cleanup.push(async () => {
            if (prevVdbEnv === undefined) delete process.env.MJ_INBOX_VECTOR_DB_CLASS_KEY;
            else process.env.MJ_INBOX_VECTOR_DB_CLASS_KEY = prevVdbEnv;
            if (prevEmbEnv === undefined) delete process.env.MJ_INBOX_EMBEDDER_CLASS_KEY;
            else process.env.MJ_INBOX_EMBEDDER_CLASS_KEY = prevEmbEnv;
        });

        // ZERO Configure(...) injection: force full production EnsureAutoConfigured(MJ: Vector Databases + MJ: AI Models)!
        semSvc.Reset();
        assert.equal(semSvc.IsConfigured, false, 'semSvc must start completely unconfigured before production SyncAccount');

        // Execute REAL production InboxService.SyncAccount -> runIngestionPipeline -> EnsureAutoConfigured!
        const syncRes = await draftSvc.SyncAccount(provider, alice, ingestAcct.ID);
        assert.equal(syncRes.Success, true, `Production SyncAccount MUST succeed (R2-H15): ${syncRes.ErrorMessage}`);
        assert.ok(syncRes.SyncedMessages >= 1, `Production SyncAccount must ingest >=1 message, got ${syncRes.SyncedMessages}`);
        assert.equal(semSvc.IsConfigured, true, 'Production SyncAccount MUST auto-configure VectorDB + BaseEmbeddings from live DB metadata (R2-H15)');
        assert.equal(
            semSvc.GetConfiguredVectorDatabaseIdentity().ClassKey,
            'IntegrationFileBackedVectorDB',
            'EnsureAutoConfigured MUST resolve IntegrationFileBackedVectorDB deterministically (R7-H2, R2-H15)',
        );

        const syncedThreadsRes = await rv.RunView(
            { EntityName: 'MJ: Inbox Threads', ExtraFilter: `AccountID = '${ingestAcct.ID}'`, ResultType: 'entity_object', BypassCache: true },
            alice,
        );
        assert.ok(syncedThreadsRes.Success && syncedThreadsRes.Results.length >= 1, 'Production SyncAccount must persist MJ: Inbox Threads row');
        const syncedThread = syncedThreadsRes.Results[0];
        cleanup.push(async () => {
            const msgsToDel = await rv.RunView({ EntityName: 'MJ: Inbox Messages', ExtraFilter: `ThreadID = '${syncedThread.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
            const linksToDel = await rv.RunView({ EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `ThreadID = '${syncedThread.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, sysUser);
            for (const l of linksToDel.Results ?? []) {
                const le = await provider.GetEntityObject('MJ: Inbox Entity Links', sysUser);
                if (await le.Load(l.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Entity Links'], () => le.Delete());
            }
            for (const m of msgsToDel.Results ?? []) {
                const me = await provider.GetEntityObject('MJ: Inbox Messages', sysUser);
                if (await me.Load(m.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => me.Delete());
            }
            const te = await provider.GetEntityObject('MJ: Inbox Threads', sysUser);
            if (await te.Load(syncedThread.ID)) await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Threads'], () => te.Delete());
        });

        const syncedMsgsRes = await rv.RunView(
            { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ThreadID = '${syncedThread.ID}'`, Fields: ['ID', 'MetadataJSON'], ResultType: 'simple', BypassCache: true },
            alice,
        );
        assert.ok(syncedMsgsRes.Success && syncedMsgsRes.Results.length >= 1, 'Production SyncAccount must persist MJ: Inbox Messages row');
        const syncedMsg = syncedMsgsRes.Results[0];
        const syncedMeta = syncedMsg.MetadataJSON ? JSON.parse(syncedMsg.MetadataJSON) : {};
        const syncedIndexedVids = ExtractIndexedVectorIdsFromMetadata(syncedMsg.MetadataJSON).map((v) => v.toLowerCase());
        const syncedVecId = syncedIndexedVids.find((v) => v.startsWith(`inbox-msg:${syncedMsg.ID.toLowerCase()}`));
        assert.ok(
            Boolean(syncedVecId && syncedVecId.includes(':v:')),
            `Production SyncAccount must persist versioned indexedVectorIds for ${syncedMsg.ID}, got ${JSON.stringify(syncedIndexedVids)} (R3-C1, R2-H15)`,
        );
        assert.ok(
            syncedMeta.indexGenerationByVectorId && syncedMeta.indexGenerationByVectorId[syncedVecId] > 0,
            'Production SyncAccount must persist durable indexGenerationByVectorId (R3-C1, R2-H15)',
        );
        const storeAfterSync = JSON.parse(fs.readFileSync(tempVecStoreFile, 'utf8'));
        assert.ok(
            Object.prototype.hasOwnProperty.call(storeAfterSync, syncedVecId),
            'Production SyncAccount MUST physically upsert syncedVecId into the shared file-backed vector store (ZERO manual seeding, R2-H15)!',
        );

        const syncedLinksRes = await rv.RunView(
            { EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `ThreadID = '${syncedThread.ID}'`, Fields: ['ID', 'TargetRecordID', 'State'], ResultType: 'simple', BypassCache: true },
            alice,
        );
        assert.ok(
            syncedLinksRes.Success && syncedLinksRes.Results.some((l) => UUIDsEqual(l.TargetRecordID, elenaRow.ID)),
            'Production SyncAccount T0 resolver must automatically create ExtendedType=Email sender link for Elena (R2-H15)',
        );

        // Soft-delete during vector-store outage on the SAME backing store -> durable Inbox/PVD/* row queued!
        fs.writeFileSync(tempFailDeleteFile, '1', 'utf8');
        syncedThread.DeletionState = 'Hidden Pending Confirm';
        assert.ok(
            await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Threads'], () => syncedThread.Save()),
            `Soft-deleting synced thread failed: ${syncedThread.LatestResult?.CompleteMessage}`,
        );
        const storeDuringOutage = JSON.parse(fs.readFileSync(tempVecStoreFile, 'utf8'));
        assert.ok(Object.prototype.hasOwnProperty.call(storeDuringOutage, syncedVecId), 'Vector remains in shared store during simulated outage');
        const softDelMsgCheck = await rv.RunView(
            { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ID = '${syncedMsg.ID}'`, Fields: ['MetadataJSON'], MaxRows: 1, ResultType: 'simple', BypassCache: true },
            alice,
        );
        const softDelMeta = JSON.parse(softDelMsgCheck.Results[0].MetadataJSON);
        assert.ok(
            Array.isArray(softDelMeta.pendingDeletionVectorIds) &&
                softDelMeta.pendingDeletionVectorIds.map((v) => String(v).toLowerCase()).includes(syncedVecId),
            'Soft-delete must transition indexedVectorIds into pendingDeletionVectorIds (R2-H7)',
        );

        // Outage clears -> spawn REAL independent OS child process targeting the EXACT SAME shared file-backed store!
        try { fs.unlinkSync(tempFailDeleteFile); } catch { /* ignore */ }
        const childWorkerPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'inbox-front-door-worker-child.mjs');
        const childStdout = execFileSync(process.execPath, [childWorkerPath], {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: {
                ...process.env,
                MJ_INBOX_VECTOR_DB_CLASS_KEY: 'IntegrationFileBackedVectorDB',
                MJ_IT_VECTOR_STORE_FILE: tempVecStoreFile,
                MJ_IT_ALICE_ID: alice.ID,
            },
            timeout: 60000,
        });
        const childLine = childStdout
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.startsWith('{') && l.includes('__mjChildResult'))
            .pop();
        assert.ok(childLine, `Independent OS child worker must emit structured JSON result, stdout=${childStdout.slice(-400)}`);
        const childResult = JSON.parse(childLine);
        assert.equal(childResult.ensuredProdVectorDb, true, 'Child worker MUST initialize VectorDB through production EnsureVectorDbConfigured (R2-H15)');
        assert.ok(
            childResult.drain.DrainedCount >= 1,
            `Independent OS child worker must drain >=1 soft-deleted vector, got ${JSON.stringify(childResult.drain)} (R2-H7, R2-H15)`,
        );
        assert.equal(childResult.drain.RemainingCount, 0, 'Child worker outbox must be empty after recovery');
        assert.equal(childResult.drain.SupersededCount, 0, 'Soft-deleted thread vector MUST NOT be misclassified as superseded');
        const remainingStoreAfterChild = JSON.parse(fs.readFileSync(tempVecStoreFile, 'utf8'));
        assert.equal(
            Object.prototype.hasOwnProperty.call(remainingStoreAfterChild, syncedVecId),
            false,
            'Independent OS child worker MUST delete the EXACT vector produced by parent SyncAccount from the SAME shared vector store (R2-H15)!',
        );
        const persistedOutboxAfterChild = await rv.RunView(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${alice.ID}' AND (Setting LIKE 'Inbox/PVD/%' OR Setting LIKE 'Inbox/PCID/%' OR Setting = 'Inbox/PendingVectorDeletes')`,
                Fields: ['ID', 'Setting', 'Value'],
                ResultType: 'simple',
                BypassCache: true,
            },
            alice,
        );
        assert.ok(persistedOutboxAfterChild.Success, 'Failed checking persisted outbox after child worker drain');
        const remainingNonEmptyOutbox = (persistedOutboxAfterChild.Results ?? []).filter((r) => {
            if (!r.Value || !String(r.Value).trim()) return false;
            try {
                const p = JSON.parse(r.Value);
                return Array.isArray(p) ? p.length > 0 : true;
            } catch { return false; }
        });
        assert.equal(remainingNonEmptyOutbox.length, 0, 'Persisted DB outbox MUST be empty after independent OS child worker recovery (R2-H15)');

        // Execute ACTUAL checked-in V202612280605 migration SQL against a seeded legacy enriched senderCandidates row (R2-M1, R2-H15)!
        const legacyMetaJson = JSON.stringify({
            senderCandidates: [
                {
                    EntityID: usersEntity.ID,
                    RecordID: elenaRow.ID,
                    DisplayName: 'LEGACY_LEAKED_DISPLAY_NAME',
                    Email: 'legacy.leak@meridian.example',
                    Subtitle: 'LEGACY_SUBTITLE',
                    Fields: { SecretCap: '999K' },
                },
            ],
        });
        const coreSchema = (process.env.MJ_CORE_SCHEMA || '__mj').trim() || '__mj';
        const escapedLegacy = legacyMetaJson.replace(/'/g, "''");
        if (platform === 'postgresql') {
            await provider.ExecuteSQL(
                `UPDATE "${coreSchema}"."InboxMessage" SET "MetadataJSON" = '${escapedLegacy}' WHERE "ID" = '${syncedMsg.ID}'`,
            );
            const pgMigSql = fs.readFileSync(
                path.resolve(process.cwd(), 'migrations-pg/v6/V202612280605__v6.3.x__Inbox_Strip_Legacy_Sender_Candidate_Snapshots.pg.sql'),
                'utf8',
            );
            await provider.ExecuteSQL(pgMigSql);
        } else {
            await provider.ExecuteSQL(
                `UPDATE [${coreSchema}].[InboxMessage] SET [MetadataJSON] = N'${escapedLegacy}' WHERE [ID] = '${syncedMsg.ID}'`,
            );
            const sqlMigRaw = fs.readFileSync(
                path.resolve(process.cwd(), 'migrations/v6/V202612280605__v6.3.x__Inbox_Strip_Legacy_Sender_Candidate_Snapshots.sql'),
                'utf8',
            );
            const batches = sqlMigRaw
                .replace(/\$\{flyway:defaultSchema\}/g, () => coreSchema)
                .split(/^\s*GO\s*$/gim)
                .map((b) => b.trim())
                .filter(Boolean);
            for (const batch of batches) {
                await provider.ExecuteSQL(batch);
            }
        }
        const afterMigCheck = await rv.RunView(
            { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ID = '${syncedMsg.ID}'`, Fields: ['MetadataJSON'], MaxRows: 1, ResultType: 'simple', BypassCache: true },
            sysUser,
        );
        const afterMigRaw = afterMigCheck.Results[0].MetadataJSON;
        assert.equal(afterMigRaw.includes('LEGACY_LEAKED_DISPLAY_NAME'), false, 'V202612280605 migration MUST strip DisplayName');
        assert.equal(afterMigRaw.includes('legacy.leak@meridian.example'), false, 'V202612280605 migration MUST strip Email');
        assert.equal(afterMigRaw.includes('SecretCap'), false, 'V202612280605 migration MUST strip Fields');
        const afterMigParsed = JSON.parse(afterMigRaw);
        assert.equal(afterMigParsed.senderCandidates.length, 1);
        assert.ok(UUIDsEqual(afterMigParsed.senderCandidates[0].EntityID, usersEntity.ID));
        assert.ok(UUIDsEqual(afterMigParsed.senderCandidates[0].RecordID, elenaRow.ID));
        results.checksPassed.push('production_ingestion_fresh_worker_recovery_and_v202612280605_migration');

        // R2-H15 & R2-L1: UNCONDITIONALLY execute rendered browser Angular DOM verification fed with ACTUAL
        // live DB pre-revocation, post-revocation, and 10-message/3-attachment representative thread payloads!
        const liveDomFixturePath = path.join(mockCommDir, `live-dom-fixture-${suffix}.json`);
        const serializeEntity = (obj) => (obj && typeof obj.GetAll === 'function' ? obj.GetAll() : obj);
        const serializeGetThreadPayload = (gt) => ({
            Thread: serializeEntity(gt.Thread),
            Messages: (gt.Messages ?? []).map(serializeEntity),
            Links: (gt.Links ?? []).map(serializeEntity),
            ReanchoredLinks: gt.ReanchoredLinks ?? [],
            Tags: gt.Tags ?? [],
            AudienceHash: gt.AudienceHash ?? null,
            FrontDoorContext: gt.FrontDoorContext ?? null,
        });
        fs.writeFileSync(
            liveDomFixturePath,
            JSON.stringify({
                sentinelFact,
                accountId: acct.ID,
                channelTypeId: acct.ChannelTypeID,
                urgentThreadId: urgentThread.ID,
                normalThreadId: normalThread.ID,
                repThreadId: repThread.ID,
                beforeThreads: (beforeList.Threads ?? []).map(serializeEntity),
                beforeThread: serializeGetThreadPayload(beforeThread),
                afterThreads: (afterList.Threads ?? []).map(serializeEntity),
                afterThread: serializeGetThreadPayload(afterThread),
                repThread: serializeGetThreadPayload(repThreadPayload),
            }),
            'utf8',
        );
        // R2-L1: Start an ephemeral loopback HTTP bridge backed directly by LIVE draftSvc.GetThread(provider, alice, repThread.ID)
        // so every timed sample in the Angular DOM test traverses REAL navigation -> HTTP transport -> live DB -> DOM render!
        let liveRepServerHits = 0;
        const liveBridgeServer = http.createServer(async (req, res) => {
            try {
                if (req.url && req.url.startsWith('/rep-thread')) {
                    liveRepServerHits++;
                    const livePayload = await draftSvc.GetThread(provider, alice, repThread.ID);
                    const serialized = serializeGetThreadPayload(livePayload);
                    const body = JSON.stringify(serialized);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(body);
                    return;
                }
                res.writeHead(404);
                res.end('Not Found');
            } catch (bridgeErr) {
                console.error('[inbox-front-door-revocation] live bridge error:', bridgeErr);
                res.writeHead(500);
                res.end('Internal bridge error');
            }
        });
        await new Promise((resolve, reject) => {
            liveBridgeServer.once('error', reject);
            liveBridgeServer.listen(0, '127.0.0.1', () => resolve());
        });
        const bridgeAddr = liveBridgeServer.address();
        const liveGetThreadUrl = `http://127.0.0.1:${bridgeAddr.port}/rep-thread`;
        let domStdout = '';
        try {
            domStdout = await new Promise((resolve, reject) => {
                const child = spawn(
                    'pnpm',
                    [
                        '--filter',
                        '@memberjunction/ng-inbox-workspace',
                        'exec',
                        'vitest',
                        'run',
                        'src/lib/mj-inbox-connected-workspace.component.dom.test.ts',
                    ],
                    {
                        cwd: process.cwd(),
                        env: {
                            ...process.env,
                            MJ_IT_LIVE_DOM_FIXTURE: liveDomFixturePath,
                            MJ_IT_LIVE_GET_THREAD_URL: liveGetThreadUrl,
                        },
                    },
                );
                let out = '';
                let errOut = '';
                const timer = setTimeout(() => {
                    child.kill('SIGKILL');
                    reject(new Error('Live Angular DOM test timed out after 90000ms'));
                }, 90000);
                child.stdout.on('data', (chunk) => { out += String(chunk); });
                child.stderr.on('data', (chunk) => { errOut += String(chunk); });
                child.on('error', (e) => { clearTimeout(timer); reject(e); });
                child.on('close', (code) => {
                    clearTimeout(timer);
                    if (code === 0) resolve(out);
                    else reject(new Error(`Live Angular DOM test exited with code ${code}: ${errOut || out}`));
                });
            });
        } finally {
            await new Promise((resolve) => liveBridgeServer.close(() => resolve()));
        }
        assert.ok(liveRepServerHits >= 10, `Expected >= 10 live HTTP GetThread hits for true E2E p95, got ${liveRepServerHits} (R2-L1)`);
        const domMetricMatch = /MJ_IT_BROWSER_OPEN_RENDER_P95_MS=([0-9.]+)/.exec(domStdout);
        assert.ok(domMetricMatch, 'Live Angular DOM test must report MJ_IT_BROWSER_OPEN_RENDER_P95_MS (R2-L1)');
        const trueE2eMatch = /MJ_IT_TRUE_E2E_OPEN_RENDER_P95_MS=([0-9.]+)/.exec(domStdout);
        assert.ok(trueE2eMatch, 'Live Angular DOM test must report true single-sample MJ_IT_TRUE_E2E_OPEN_RENDER_P95_MS (R2-L1)');
        results.browserOpenRenderP95Ms = Number(domMetricMatch[1]);
        results.combinedEndToEndOpenRenderP95Ms = Number(trueE2eMatch[1]);
        results.liveE2EServerHits = liveRepServerHits;
        assert.ok(
            results.combinedEndToEndOpenRenderP95Ms < 150,
            `True single-sample end-to-end representative open-to-DOM-render p95 ${results.combinedEndToEndOpenRenderP95Ms}ms (hits=${liveRepServerHits}) exceeded 150ms locked budget (R2-L1)`,
        );
        results.checksPassed.push('rendered_browser_dom_revocation_and_reselection');

        results.checksPassed.push('one_line_email_zero_prose_vector_and_revocation_killer');

        return results;
    } finally {
        GetInboxSemanticVectorService().Reset();
        for (let i = cleanup.length - 1; i >= 0; i--) {
            try {
                await cleanup[i]();
            } catch {
                // best-effort test row cleanup
            }
        }
        await WaitForPendingInboxRevocationTasks();
        await close();
    }
}
