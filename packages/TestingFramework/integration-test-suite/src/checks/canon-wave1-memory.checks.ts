/**
 * @fileoverview Integration check bundle `'canon-wave1-memory'` (`IT200`) — Real-database deterministic
 * checks for Canon Wave 1 Slice 1.3 running in CI on BOTH SQL Server and PostgreSQL.
 *
 * Registered check IDs:
 *   - `canon-wave1-memory.W1_1` — Relational `MJ: AI Agent Note Sources` persistence (`'Consolidated From'`
 *     and `'Supersedes'`) with `DerivedFromNoteIDs` compatibility, batched `RunView` lineage resolution
 *     (`ResolveOriginalSources`) prioritizing relational rows over legacy JSON, legacy fallback when no
 *     relational rows exist, and cycle/depth termination.
 *   - `canon-wave1-memory.W1_2` — Two-Lane Selection (`AgentContextInjector.GetNotesForContext`) on live
 *     `AIEngine` + DB fixtures: terse canonical rules survive 6 newer/verbose preference notes while
 *     honoring `SharedOnly`, `IsInjectableNoteStatus`, and `SecondaryScopes`.
 *   - `canon-wave1-memory.W1_3` — 5-tier `<memory_policy>` precedence (`FormatNotesForInjection`) ordering
 *     Canonical Constraints (Tier 1) > Current User Message (Tier 2) > Canonical Context (Tier 3) >
 *     Provisional preferences (Tier 4, beating older non-canonical User-authored notes) > Established Active
 *     notes (Tier 5: `User` > `MemoryManager`, scope specificity, recency) and FLS projection of `IsCanonical`.
 */

import { randomUUID } from 'node:crypto';
import { EntityInfo, FieldPermissionAccess, RunView, ServerOperationScopeManager, UserInfo, UserRoleInfo } from '@memberjunction/core';
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    AIAgentNoteCanonMemberAdapter,
    MJAIAgentEntity,
    MJAIAgentNoteEntity,
    MJAIAgentNoteSourceEntity,
    MJCompanyEntity,
    MJUserEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AgentContextInjector,
    PersistNoteSources,
    ResolveOriginalSources,
} from '@memberjunction/ai-agents';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave1-memory';
const FIXTURE_TAG = '(mj-integration-test — safe to delete)';

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

type CleanupFn = () => Promise<void | boolean>;

async function runCleanups(cleanups: CleanupFn[], primaryFailed: boolean): Promise<void> {
    const errors: string[] = [];
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[${BUNDLE}] Cleanup step ${i} failed: ${msg}`);
        }
    }
    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${BUNDLE} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

function getSqlExecProvider(ctx: IntegrationCheckContext): SqlExecProvider {
    return ctx.Provider as IntegrationCheckContext['Provider'] & SqlExecProvider;
}

function isPostgres(ctx: IntegrationCheckContext): boolean {
    return getSqlExecProvider(ctx).PlatformKey === 'postgresql';
}

function qIdent(ctx: IntegrationCheckContext, name: string): string {
    return isPostgres(ctx) ? `"${name}"` : `[${name}]`;
}

function qTable(ctx: IntegrationCheckContext, table: string): string {
    const schema = ctx.Schema || '__mj';
    return isPostgres(ctx) ? `"${schema}"."${table}"` : `[${schema}].[${table}]`;
}

type SqlRow = Record<string, string | number | boolean | Date | null>;

async function execSql<T = SqlRow>(ctx: IntegrationCheckContext, sql: string): Promise<T[]> {
    const p = getSqlExecProvider(ctx);
    Assert(typeof p.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
    return p.ExecuteSQL!<T>(sql);
}

async function deleteRecordChangesForRecord(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
): Promise<void> {
    const entity = ctx.Provider.EntityByName(entityName);
    if (!entity) return;
    const rcTable = qTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(recordId.toLowerCase());
    await execSql(
        ctx,
        `DELETE FROM ${rcTable} WHERE ${qIdent(ctx, 'EntityID')} = '${entity.ID}' AND LOWER(${qIdent(ctx, 'RecordID')}) IN ('${safeId}', 'id|${safeId}')`,
    );
}

async function deleteRecordChangesForUser(ctx: IntegrationCheckContext, userId: string): Promise<void> {
    const rcTable = qTable(ctx, 'RecordChange');
    const safeId = EscapeSQLString(userId.toLowerCase());
    await execSql(ctx, `DELETE FROM ${rcTable} WHERE ${qIdent(ctx, 'UserID')} = '${safeId}'`);
}

async function resolveAiNoteTypeId(ctx: IntegrationCheckContext): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: AI Agent Note Types', ExtraFilter: `Name = 'AI'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(res.Success && res.Results.length === 1, 'Seeded AI AgentNoteType required');
    return res.Results[0].ID;
}

async function seedTenantFixtures(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    label: string,
): Promise<{
    company: MJCompanyEntity;
    alice: MJUserEntity;
    bob: MJUserEntity;
    agent: MJAIAgentEntity;
    aiNoteTypeId: string;
}> {
    const suffix = randomUUID().slice(0, 8);

    const company = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
    company.NewRecord();
    company.Name = `${label} Co ${suffix}`;
    company.Description = `Canon Wave 1 memory fixture ${FIXTURE_TAG}`;
    Assert(await company.Save(), `Failed saving company: ${company.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => company.Delete());

    const createUser = async (userLabel: string): Promise<MJUserEntity> => {
        const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
        u.NewRecord();
        u.Name = `${label.toLowerCase()}-${userLabel}-${suffix}`;
        u.FirstName = label;
        u.LastName = `${userLabel}-${suffix}`;
        u.Email = `${label.toLowerCase()}-${userLabel}-${suffix}@integration.test`;
        u.Type = 'User';
        u.IsActive = true;
        Assert(await u.Save(), `Failed saving user ${userLabel}: ${u.LatestResult?.CompleteMessage}`);
        cleanups.push(async () => {
            await deleteRecordChangesForUser(ctx, u.ID);
            await deleteRecordChangesForRecord(ctx, 'MJ: Users', u.ID);
            await u.Delete();
        });
        return u;
    };
    const alice = await createUser('alice');
    const bob = await createUser('bob');

    const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
    agent.NewRecord();
    agent.Name = `${label} Agent ${suffix} ${FIXTURE_TAG}`;
    agent.Status = 'Active';
    agent.InjectNotes = true;
    Assert(await agent.Save(), `Failed saving agent: ${agent.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await deleteRecordChangesForRecord(ctx, 'MJ: AI Agents', agent.ID);
        await agent.Delete();
    });

    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    await AIEngine.Instance.RefreshNoteEmbeddings(ctx.User);
    const aiNoteTypeId = await resolveAiNoteTypeId(ctx);
    return { company, alice, bob, agent, aiNoteTypeId };
}

async function createNoteRecord(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    fields: Partial<{
        AgentID: string | null;
        UserID: string | null;
        CompanyID: string | null;
        AgentNoteTypeID: string;
        Type: MJAIAgentNoteEntity['Type'];
        Note: string;
        Status: MJAIAgentNoteEntity['Status'];
        IsCanonical: boolean;
        AuthorType: MJAIAgentNoteEntity['AuthorType'];
        ConsolidationCount: number;
        DerivedFromNoteIDs: string | null;
        ConsolidatedIntoNoteID: string | null;
        PrimaryScopeRecordID: string | null;
        SecondaryScopes: string | null;
        ControlledVector: number[] | null;
        EmbeddingModelID: string | null;
    }>,
): Promise<MJAIAgentNoteEntity> {
    const note = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
    note.NewRecord();
    note.AgentID = fields.AgentID ?? null;
    note.UserID = fields.UserID ?? null;
    note.CompanyID = fields.CompanyID ?? null;
    if (fields.AgentNoteTypeID) note.AgentNoteTypeID = fields.AgentNoteTypeID;
    note.Type = fields.Type ?? 'Preference';
    note.Note = fields.Note ?? 'Integration fixture note';
    note.Status = fields.Status ?? 'Active';
    note.IsAutoGenerated = true;
    note.ProtectionTier = 'Standard';
    note.IsCanonical = fields.IsCanonical ?? false;
    note.AuthorType = fields.AuthorType ?? 'MemoryManager';
    note.ConsolidationCount = fields.ConsolidationCount ?? 0;
    note.DerivedFromNoteIDs = fields.DerivedFromNoteIDs ?? null;
    note.ConsolidatedIntoNoteID = fields.ConsolidatedIntoNoteID ?? null;
    note.PrimaryScopeRecordID = fields.PrimaryScopeRecordID ?? null;
    note.SecondaryScopes = fields.SecondaryScopes ?? null;

    cleanups.push(async () => {
        if (!note.ID) return;
        await deleteRecordChangesForRecord(ctx, 'MJ: AI Agent Notes', note.ID);
        if (note.IsSaved) {
            await note.Delete();
        } else {
            const noteTable = qTable(ctx, 'AIAgentNote');
            await execSql(ctx, `DELETE FROM ${noteTable} WHERE ${qIdent(ctx, 'ID')} = '${EscapeSQLString(note.ID)}'`);
        }
    });
    const saveInitial = (): Promise<boolean> =>
        fields.IsCanonical === true
            ? ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: ['MJ: AI Agent Notes'],
                    userId: ctx.User.ID,
                },
                () => note.Save(),
            )
            : note.Save();
    const saved = await saveInitial();
    Assert(saved, `Failed saving note: ${note.LatestResult?.CompleteMessage}`);
    if (fields.IsCanonical === true && (fields.Status ?? 'Active') === 'Active') {
        Assert(
            UUIDsEqual(note.CanonApprovedByUserID, ctx.User.ID) && note.CanonApprovedAt != null,
            'D54: server-scoped promotion of an Active canonical note must stamp CanonApprovedByUserID and CanonApprovedAt',
        );
    }
    if (fields.ControlledVector && fields.ControlledVector.length > 0) {
        // Apply controlled unit vectors on a post-insert save so MJAIAgentNoteEntityServer's
        // insert-time auto-embedding does not overwrite the deterministic test cosine similarity.
        note.EmbeddingVector = JSON.stringify(fields.ControlledVector);
        note.EmbeddingVectorBinary = Buffer.from(new Float32Array(fields.ControlledVector).buffer).toString('base64');
        if (fields.EmbeddingModelID !== undefined) {
            note.EmbeddingModelID = fields.EmbeddingModelID;
        }
        const savedVec = await note.Save();
        Assert(savedVec, `Failed saving controlled embedding for note: ${note.LatestResult?.CompleteMessage}`);
    }
    return note;
}

const CanonWave1MemoryChecks: NamedCheck[] = [
    // =========================================================================
    // W1_1: Relational Note Sources Persistence, Batched Lineage & Fallback
    // =========================================================================
    {
        Id: `${BUNDLE}.W1_1`,
        Name: 'W1_1: Relational MJ: AI Agent Note Sources persistence, batched ResolveOriginalSources with cycle guard, and DerivedFromNoteIDs fallback',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            let failed = false;

            try {
                const { company, alice, agent, aiNoteTypeId } = await seedTenantFixtures(ctx, cleanups, 'W1_1');

                // Create gen-0 originals and consolidated/superseding notes
                const origA = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Gen-0 original source A', Status: 'Revoked',
                });
                const origB = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Gen-0 original source B', Status: 'Revoked',
                });
                const staleGhost = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Stale JSON ghost note that must be ignored when relational rows exist', Status: 'Active',
                });

                const consolidated = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Gen-1 consolidated note', Status: 'Active', ConsolidationCount: 1,
                    DerivedFromNoteIDs: JSON.stringify([staleGhost.ID]),
                });

                const supLoser = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Superseded preference', Status: 'Revoked',
                });
                const supWinner = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Winning superseding preference', Status: 'Active',
                });

                // Legacy-only note (no MJ: AI Agent Note Sources rows)
                const legacyNote = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Legacy consolidated note', Status: 'Active', ConsolidationCount: 1,
                    DerivedFromNoteIDs: JSON.stringify([origA.ID]),
                });

                // Cyclic pair in relational table
                const cyc1 = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Cycle node 1', Status: 'Active', ConsolidationCount: 1,
                });
                const cyc2 = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Note: 'Cycle node 2', Status: 'Active', ConsolidationCount: 1,
                });

                // Register cleanup for all AIAgentNoteSource rows created during this check BEFORE deleting notes
                const noteSourceTable = qTable(ctx, 'AIAgentNoteSource');
                const trackedParentIds = [consolidated.ID, supWinner.ID, cyc1.ID, cyc2.ID];
                cleanups.push(async () => {
                    const idList = trackedParentIds.map(id => `'${EscapeSQLString(id)}'`).join(',');
                    await execSql(ctx, `DELETE FROM ${noteSourceTable} WHERE ${qIdent(ctx, 'NoteID')} IN (${idList})`);
                });

                const consPersist = await PersistNoteSources({
                    NoteID: consolidated.ID,
                    SourceNoteIDs: [origA.ID, origB.ID, origA.ID], // duplicate A deduplicated
                    RelationshipType: 'Consolidated From',
                    MetadataProvider: ctx.Provider,
                    ContextUser: ctx.User,
                });
                AssertEqual(consPersist.Created, 2, 'PersistNoteSources must create 2 Consolidated From rows');
                AssertEqual(consPersist.Failed, 0, 'PersistNoteSources must have 0 failures');

                const supPersist = await PersistNoteSources({
                    NoteID: supWinner.ID,
                    SourceNoteIDs: [supLoser.ID],
                    RelationshipType: 'Supersedes',
                    MetadataProvider: ctx.Provider,
                    ContextUser: ctx.User,
                });
                AssertEqual(supPersist.Created, 1, 'PersistNoteSources must create 1 Supersedes row');

                // Verify persisted relational rows in DB
                const persistedRes = await rv.RunView<MJAIAgentNoteSourceEntity>({
                    EntityName: 'MJ: AI Agent Note Sources',
                    ExtraFilter: `NoteID = '${EscapeSQLString(consolidated.ID)}'`,
                    OrderBy: 'Sequence ASC',
                    ResultType: 'entity_object',
                }, ctx.User);
                Assert(persistedRes.Success && persistedRes.Results.length === 2, 'Expected 2 relational rows for consolidated note');
                Assert(UUIDsEqual(persistedRes.Results[0].SourceNoteID, origA.ID), 'Sequence 0 must point to origA');
                Assert(UUIDsEqual(persistedRes.Results[1].SourceNoteID, origB.ID), 'Sequence 1 must point to origB');
                AssertEqual(persistedRes.Results[0].RelationshipType, 'Consolidated From', 'RelationshipType must be Consolidated From');

                // Verify ResolveOriginalSources follows relational rows and ignores staleGhost in DerivedFromNoteIDs
                const resolvedRelational = await ResolveOriginalSources([consolidated.ID], ctx.User, ctx.Provider);
                AssertEqual(resolvedRelational.length, 2, 'Relational resolution must return origA and origB');
                Assert(resolvedRelational.some(r => UUIDsEqual(r.ID, origA.ID)), 'Resolved originals must include origA');
                Assert(resolvedRelational.some(r => UUIDsEqual(r.ID, origB.ID)), 'Resolved originals must include origB');
                Assert(!resolvedRelational.some(r => UUIDsEqual(r.ID, staleGhost.ID)), 'Must NOT fall back to DerivedFromNoteIDs when relational rows exist');

                // Verify Supersedes edges are NOT walked during consolidation lineage resolution (never resurrect revoked superseded notes)
                const resolvedSuperseder = await ResolveOriginalSources([supWinner.ID], ctx.User, ctx.Provider);
                AssertEqual(resolvedSuperseder.length, 1, 'ResolveOriginalSources on superseding note must keep the current note terminal');
                Assert(UUIDsEqual(resolvedSuperseder[0].ID, supWinner.ID), 'ResolveOriginalSources must return supWinner, not revoked supLoser');
                Assert(!resolvedSuperseder.some(r => UUIDsEqual(r.ID, supLoser.ID)), 'ResolveOriginalSources must never resurrect a revoked Supersedes source');

                // Verify legacy fallback when no relational rows exist
                const resolvedLegacy = await ResolveOriginalSources([legacyNote.ID], ctx.User, ctx.Provider);
                AssertEqual(resolvedLegacy.length, 1, 'Legacy fallback must resolve origA');
                Assert(UUIDsEqual(resolvedLegacy[0].ID, origA.ID), 'Legacy fallback must match origA');

                // Verify cycle guard on cyclic relational edges
                await PersistNoteSources({
                    NoteID: cyc1.ID, SourceNoteIDs: [cyc2.ID], RelationshipType: 'Consolidated From',
                    MetadataProvider: ctx.Provider, ContextUser: ctx.User,
                });
                await PersistNoteSources({
                    NoteID: cyc2.ID, SourceNoteIDs: [cyc1.ID], RelationshipType: 'Consolidated From',
                    MetadataProvider: ctx.Provider, ContextUser: ctx.User,
                });
                const resolvedCycle = await ResolveOriginalSources([cyc1.ID], ctx.User, ctx.Provider);
                AssertEqual(resolvedCycle.length, 0, 'Cycle guard must terminate cleanly without infinite recursion');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W1_2: Two-Lane Selection on Live AIEngine & DB Fixtures
    // =========================================================================
    {
        Id: `${BUNDLE}.W1_2`,
        Name: 'W1_2: Two-Lane Selection guarantees terse canonical rules survive 6 higher-similarity preference notes, fresh Provisional beats older personal User note for 1 slot, and unapproved flagged notes are not canonical',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const { company, alice, bob, agent, aiNoteTypeId } = await seedTenantFixtures(ctx, cleanups, 'W1_2');
                await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const queryText = `financial summary query terms ${suffix}`;
                const sampleEmbed = await AIEngine.Instance.EmbedTextLocal(queryText);
                const baseVec: number[] = sampleEmbed?.result?.vector?.length
                    ? sampleEmbed.result.vector
                    : [1, 0, 0, 0];
                const embedModelId = sampleEmbed?.model?.ID ?? null;

                // Construct unit vectors with exact controlled cosine similarity `targetCos` to `baseVec`
                // so W1_2 exercises differing cosine similarities on a real database (Finding 42 / non-blocking).
                const norm = Math.sqrt(baseVec.reduce((acc, v) => acc + v * v, 0)) || 1;
                const unitBase = baseVec.map((v) => v / norm);
                const orthoRaw = unitBase.map((v, i) => (i === 0 ? -unitBase[1] : i === 1 ? unitBase[0] : 0));
                const orthoNorm = Math.sqrt(orthoRaw.reduce((acc, v) => acc + v * v, 0)) || 1;
                const unitOrtho = orthoRaw.map((v) => v / orthoNorm);
                const vecAtCosine = (targetCos: number): number[] => {
                    const sin = Math.sqrt(Math.max(0, 1 - targetCos * targetCos));
                    return unitBase.map((v, i) => Number((v * targetCos + unitOrtho[i] * sin).toFixed(6)));
                };

                // Seed 1 terse canonical agent-scoped Constraint (low cosine sim, always-on in Lane 1)
                const canonConstraint = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Constraint', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Never fabricate SQL rows ${suffix}`,
                    PrimaryScopeRecordID: company.ID, SecondaryScopes: '{"Region":"NA"}',
                    ControlledVector: vecAtCosine(0.20), EmbeddingModelID: embedModelId,
                });

                // Seed 1 terse canonical non-Constraint behaviour rule (sim 0.52 > 0.45 Canon floor, lower than all 6 preferences)
                const terseCanonRule = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Context', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Always cite query IDs in totals ${suffix}`,
                    PrimaryScopeRecordID: company.ID, SecondaryScopes: '{"Region":"NA"}',
                    ControlledVector: vecAtCosine(0.52), EmbeddingModelID: embedModelId,
                });

                // Seed 1 Pending canonical note (must never inject; server clears approval stamps when not Active)
                const pendingCanon = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Constraint', Status: 'Pending', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Pending constraint ${suffix}`,
                    ControlledVector: vecAtCosine(0.95), EmbeddingModelID: embedModelId,
                });
                Assert(
                    pendingCanon.CanonApprovedByUserID == null && pendingCanon.CanonApprovedAt == null,
                    'D54: Pending canonical note must have null approval stamps',
                );

                // Seed 1 private user canonical note (must exclude under SharedOnly=true;
                // non-Constraint with low cosine so it does not consume the default 2-slot Lane 1 budget)
                const alicePrivateCanon = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Context', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Alice private canon ${suffix}`,
                    ControlledVector: vecAtCosine(0.30), EmbeddingModelID: embedModelId,
                });

                // Seed Bob's private preference (must never leak to Alice)
                const bobPrivate = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: bob.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Active', IsCanonical: false, AuthorType: 'User',
                    Note: `W1_2 Bob private preference ${suffix}`,
                    ControlledVector: vecAtCosine(0.98), EmbeddingModelID: embedModelId,
                });

                // Seed 6 newer/verbose non-canonical preference notes at higher cosine similarity (0.94..0.84)
                const sixPrefs: MJAIAgentNoteEntity[] = [];
                for (let i = 0; i < 6; i++) {
                    const pref = await createNoteRecord(ctx, cleanups, {
                        AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                        Type: 'Preference', Status: i === 0 ? 'Provisional' : 'Active', IsCanonical: false, AuthorType: 'MemoryManager',
                        Note: `W1_2 Verbose preference #${i} ${suffix} matching financial summary query terms`,
                        ControlledVector: vecAtCosine(0.94 - i * 0.02), EmbeddingModelID: embedModelId,
                    });
                    sixPrefs.push(pref);
                }

                // Finding 42 live-DB 1-slot competition fixtures under Bob + separate agent scope:
                // Older personal User-authored Active note (sim 0.73 -> effective 0.78) vs
                // Fresh in-conversation Provisional preference (sim 0.70 -> effective 0.80).
                const competeAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
                competeAgent.NewRecord();
                competeAgent.Name = `W1_2 Compete Agent ${suffix} ${FIXTURE_TAG}`;
                competeAgent.Status = 'Active';
                competeAgent.InjectNotes = true;
                Assert(await competeAgent.Save(), `Failed saving competeAgent: ${competeAgent.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await deleteRecordChangesForRecord(ctx, 'MJ: AI Agents', competeAgent.ID);
                    await competeAgent.Delete();
                });

                const oldPersonalNote = await createNoteRecord(ctx, cleanups, {
                    AgentID: competeAgent.ID, UserID: bob.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Active', IsCanonical: false, AuthorType: 'User',
                    Note: `W1_2 Bob older personal pie chart preference ${suffix}`,
                    ControlledVector: vecAtCosine(0.73), EmbeddingModelID: embedModelId,
                });
                const freshProvisionalPref = await createNoteRecord(ctx, cleanups, {
                    AgentID: competeAgent.ID, UserID: bob.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Provisional', IsCanonical: false, AuthorType: 'Agent',
                    Note: `W1_2 Bob new in-conversation bar chart preference ${suffix}`,
                    ControlledVector: vecAtCosine(0.70), EmbeddingModelID: embedModelId,
                });

                cleanups.push(async () => {
                    await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                });
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                await AIEngine.Instance.RefreshNoteEmbeddings(ctx.User);

                const injector = new AgentContextInjector();

                // Cache / scoping path (Recent) with maxNotes=5
                const recentSelected = await injector.GetNotesForContext({
                    agentId: agent.ID, userId: alice.ID, companyId: company.ID,
                    strategy: 'Recent', maxNotes: 5,
                    primaryScopeRecordId: company.ID, secondaryScopes: { Region: 'NA' },
                    contextUser: ctx.User,
                });
                AssertEqual(recentSelected.length, 5, 'Recent Two-Lane must return maxNotes=5');
                Assert(recentSelected.some(n => UUIDsEqual(n.ID, canonConstraint.ID)), 'Recent Lane 1 must retain terse canonical Constraint over 6 newer preferences');
                Assert(!recentSelected.some(n => UUIDsEqual(n.ID, pendingCanon.ID)), 'Pending note must never inject');
                Assert(!recentSelected.some(n => UUIDsEqual(n.ID, bobPrivate.ID)), 'Bob note must never leak to Alice');

                // SharedOnly=true must exclude alicePrivateCanon and sixPrefs (UserID != null)
                const sharedSelected = await injector.GetNotesForContext({
                    agentId: agent.ID, userId: alice.ID, companyId: company.ID,
                    strategy: 'Recent', maxNotes: 5, SharedOnly: true,
                    primaryScopeRecordId: company.ID, secondaryScopes: { Region: 'NA' },
                    contextUser: ctx.User,
                });
                const sixPrefIds = new UUIDSet(sixPrefs.map(p => p.ID));
                Assert(sharedSelected.some(n => UUIDsEqual(n.ID, canonConstraint.ID)), 'SharedOnly must still include shared canonical Constraint');
                Assert(sharedSelected.some(n => UUIDsEqual(n.ID, terseCanonRule.ID)), 'SharedOnly must still include shared terse canonical rule');
                Assert(!sharedSelected.some(n => UUIDsEqual(n.ID, alicePrivateCanon.ID)), 'SharedOnly must exclude Alice private canonical note');
                Assert(!sharedSelected.some(n => sixPrefIds.Has(n.ID)), 'SharedOnly must exclude Alice user-scoped preferences');

                // Semantic path (Relevant) with maxNotes=5: BOTH terse canonical rules survive 6 higher-cosine (0.94..0.84) preferences!
                const relevantSelected = await injector.GetNotesForContext({
                    agentId: agent.ID, userId: alice.ID, companyId: company.ID,
                    currentInput: queryText,
                    strategy: 'Relevant', maxNotes: 5,
                    primaryScopeRecordId: company.ID, secondaryScopes: { Region: 'NA' },
                    contextUser: ctx.User,
                });
                Assert(relevantSelected.length <= 5 && relevantSelected.length > 0, 'Relevant Two-Lane must return bounded non-empty selection');
                Assert(relevantSelected.some(n => UUIDsEqual(n.ID, canonConstraint.ID)), 'Semantic Lane 1 must guarantee always-on canonical Constraint (sim 0.20)');
                Assert(relevantSelected.some(n => UUIDsEqual(n.ID, terseCanonRule.ID)), 'Semantic Lane 1 must retain terse canonical rule (sim 0.52) against 6 preferences at 0.84-0.94');
                Assert(!relevantSelected.some(n => UUIDsEqual(n.ID, pendingCanon.ID)), 'Semantic path must exclude Pending note');
                Assert(!relevantSelected.some(n => UUIDsEqual(n.ID, bobPrivate.ID)), 'Semantic path must exclude Bob note');

                // Finding 42: 1-slot competition on real DB — fresh Provisional (sim 0.70, +0.10 = 0.80) beats older personal User note (sim 0.73, +0.05 = 0.78)
                const oneSlotSelected = await injector.GetNotesForContext({
                    agentId: competeAgent.ID, userId: bob.ID, companyId: company.ID,
                    currentInput: queryText,
                    strategy: 'Relevant', maxNotes: 1,
                    contextUser: ctx.User,
                });
                AssertEqual(oneSlotSelected.length, 1, '1-slot competition must return exactly 1 note');
                Assert(
                    UUIDsEqual(oneSlotSelected[0].ID, freshProvisionalPref.ID),
                    `Finding 42: fresh Provisional preference must beat older personal User note for 1 slot (got ${oneSlotSelected[0].ID}, old=${oldPersonalNote.ID}, fresh=${freshProvisionalPref.ID})`,
                );

                // D54: server-only governance on IsCanonical / CanonApprovedByUserID / CanonApprovedAt
                const clientForgedCanon = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
                clientForgedCanon.NewRecord();
                clientForgedCanon.AgentID = agent.ID;
                clientForgedCanon.CompanyID = company.ID;
                clientForgedCanon.AgentNoteTypeID = aiNoteTypeId;
                clientForgedCanon.Type = 'Constraint';
                clientForgedCanon.Status = 'Active';
                clientForgedCanon.Note = `W1_2 Client forged canon ${suffix}`;
                clientForgedCanon.IsCanonical = true;
                const clientForgedSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => clientForgedCanon.Save());
                Assert(!clientForgedSaved, 'D54: client create with IsCanonical = true must be refused');

                const clientForgedStamp = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
                clientForgedStamp.NewRecord();
                clientForgedStamp.AgentID = agent.ID;
                clientForgedStamp.CompanyID = company.ID;
                clientForgedStamp.AgentNoteTypeID = aiNoteTypeId;
                clientForgedStamp.Type = 'Preference';
                clientForgedStamp.Status = 'Active';
                clientForgedStamp.Note = `W1_2 Client forged stamp ${suffix}`;
                clientForgedStamp.IsCanonical = false;
                clientForgedStamp.CanonApprovedByUserID = ctx.User.ID;
                const clientStampSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => clientForgedStamp.Save());
                Assert(!clientStampSaved, 'D54: client create setting CanonApprovedByUserID must be refused');

                // Client update attempting to flip IsCanonical false -> true must be refused
                oldPersonalNote.IsCanonical = true;
                const clientPromoteSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => oldPersonalNote.Save());
                Assert(!clientPromoteSaved, 'D54: client update flipping IsCanonical false -> true must be refused');
                oldPersonalNote.IsCanonical = false;

                // Leaving Active clears stamps; re-activating outside scope leaves stamps null -> Proposed (NOT Approved)
                const lifecycleNote = await createNoteRecord(ctx, cleanups, {
                    AgentID: competeAgent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Context', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Lifecycle canon note ${suffix}`,
                });
                lifecycleNote.Status = 'Archived';
                Assert(await lifecycleNote.Save(), `Archiving canonical note must succeed: ${lifecycleNote.LatestResult?.CompleteMessage}`);
                Assert(
                    lifecycleNote.CanonApprovedByUserID == null && lifecycleNote.CanonApprovedAt == null,
                    'Leaving Active must clear CanonApprovedByUserID and CanonApprovedAt (server class rule; D54 requires Active and stamped for Approved)',
                );
                lifecycleNote.Status = 'Active';
                Assert(await lifecycleNote.Save(), `Re-activating note outside promotion scope must succeed: ${lifecycleNote.LatestResult?.CompleteMessage}`);
                Assert(
                    lifecycleNote.CanonApprovedByUserID == null && lifecycleNote.CanonApprovedAt == null,
                    'D54: re-activating outside scope must not stamp approval',
                );
                const noteAdapter = new AIAgentNoteCanonMemberAdapter();
                AssertEqual(
                    noteAdapter.EvaluateSync(lifecycleNote).State,
                    'Proposed',
                    'D54: Active note with IsCanonical=true but missing approval stamps must evaluate as Proposed, not Approved',
                );
                Assert(
                    !injector.FormatNotesForInjection([lifecycleNote], false).includes('(canonical)'),
                    'D54: unapproved flagged note must not be formatted as (canonical)',
                );

                // Finding 58 / 69c: a client edit to an approved canonical note's text demotes it to Proposed on a real database
                const approvedNote = await createNoteRecord(ctx, cleanups, {
                    AgentID: competeAgent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Context', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: `W1_2 Approved canon text ${suffix}`,
                });
                AssertEqual(noteAdapter.EvaluateSync(approvedNote).State, 'Approved', 'Fixture: the server-promoted canonical note must start Approved');
                approvedNote.Note = `W1_2 Approved canon text EDITED ${suffix}`;
                const editSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => approvedNote.Save());
                Assert(editSaved, `A client edit to the note text must save: ${approvedNote.LatestResult?.CompleteMessage}`);
                const reloadedEdited = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
                Assert(await reloadedEdited.Load(approvedNote.ID), 'Failed reloading the edited canonical note');
                Assert(
                    reloadedEdited.CanonApprovedByUserID == null && reloadedEdited.CanonApprovedAt == null,
                    'Finding 58: editing an approved canonical note\'s text must clear its approval stamps in the database',
                );
                AssertEqual(noteAdapter.EvaluateSync(reloadedEdited).State, 'Proposed', 'Finding 58: an edited canonical note must no longer be Approved');

                // Server-scoped demotion clears stamps cleanly
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: ['MJ: AI Agent Notes'],
                        userId: ctx.User.ID,
                    },
                    async () => {
                        lifecycleNote.IsCanonical = false;
                        Assert(await lifecycleNote.Save(), `Scoped demotion must succeed: ${lifecycleNote.LatestResult?.CompleteMessage}`);
                    },
                );
                Assert(
                    lifecycleNote.IsCanonical === false && lifecycleNote.CanonApprovedByUserID == null && lifecycleNote.CanonApprovedAt == null,
                    'D54: server-scoped demotion must clear IsCanonical and approval stamps',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W1_3: 5-Tier <memory_policy> Precedence & FLS Projection
    // =========================================================================
    {
        Id: `${BUNDLE}.W1_3`,
        Name: 'W1_3: 5-tier <memory_policy> precedence ranks Tier 1 > Tier 2 > Tier 3 (Canonical Behavioural Rules) > Tier 4 (Provisional) > Tier 5 (User > MemoryManager) and projects IsCanonical through FLS',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;

            try {
                const { company, alice, agent, aiNoteTypeId } = await seedTenantFixtures(ctx, cleanups, 'W1_3');

                const tier1Constraint = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Constraint', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: 'W1_3 Tier 1 Canonical Constraint',
                });
                const tier3CanonRule = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: null, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Context', Status: 'Active', IsCanonical: true, AuthorType: 'User',
                    Note: 'W1_3 Tier 3 Confirm before exporting more than 100 rows',
                });
                const tier4Provisional = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Provisional', IsCanonical: false, AuthorType: 'Agent',
                    Note: 'W1_3 Tier 4 Provisional Preference',
                });
                const tier5UserActive = await createNoteRecord(ctx, cleanups, {
                    AgentID: agent.ID, UserID: alice.ID, CompanyID: company.ID, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Active', IsCanonical: false, AuthorType: 'User',
                    Note: 'W1_3 Tier 5 Older Personal User Note',
                });
                const tier5MmActive = await createNoteRecord(ctx, cleanups, {
                    AgentID: null, UserID: null, CompanyID: null, AgentNoteTypeID: aiNoteTypeId,
                    Type: 'Preference', Status: 'Active', IsCanonical: false, AuthorType: 'MemoryManager',
                    Note: 'W1_3 Tier 5 MemoryManager Global Note',
                });

                const injector = new AgentContextInjector();
                const rendered = injector.FormatNotesForInjection(
                    [tier5MmActive, tier5UserActive, tier4Provisional, tier3CanonRule, tier1Constraint],
                    true,
                );

                Assert(rendered.includes('1) Canonical Constraints'), '5-tier policy must include Tier 1 Canonical Constraints');
                Assert(rendered.includes('2) The current user message'), '5-tier policy must include Tier 2 current user message');
                Assert(rendered.includes('3) Canonical Behavioural Rules'), '5-tier policy must include Tier 3 Canonical Behavioural Rules (D27)');
                Assert(!rendered.includes('Domain Canon') && !rendered.includes('ground truth'), 'Tier 3 must not claim Domain Canon / ground truth (D27)');
                Assert(rendered.includes('4) Provisional notes'), '5-tier policy must include Tier 4 Provisional notes');
                Assert(rendered.includes('5) Established non-canonical Active notes'), '5-tier policy must include Tier 5 Established notes');

                const i1 = rendered.indexOf('W1_3 Tier 1 Canonical Constraint');
                const i3 = rendered.indexOf('W1_3 Tier 3 Confirm before exporting more than 100 rows');
                const i4 = rendered.indexOf('W1_3 Tier 4 Provisional Preference');
                const i5User = rendered.indexOf('W1_3 Tier 5 Older Personal User Note');
                const i5Mm = rendered.indexOf('W1_3 Tier 5 MemoryManager Global Note');

                Assert(i1 > -1 && i1 < i3 && i3 < i4 && i4 < i5User && i5User < i5Mm,
                    `Expected strict 5-tier rendering order (1<3<4<5User<5MM), got indices ${[i1, i3, i4, i5User, i5Mm].join(',')}`);

                // FLS check: synthetic restricted reader without IsCanonical/CanonApproved* read permission must not see (canonical) badge
                const stewardRole = 'A0000000-0000-0000-0000-000000000101';
                const readerRole = 'A0000000-0000-0000-0000-000000000102';
                const flsInfo = new EntityInfo({
                    ID: 'E-W1-3-FLS',
                    Name: 'MJ: AI Agent Notes',
                    SchemaName: '__mj',
                    BaseTable: 'AIAgentNote',
                    BaseView: 'vwAIAgentNotes',
                    EnableFieldLevelSecurity: true,
                    Permissions: [stewardRole, readerRole].map(RoleID => ({ EntityID: 'E-W1-3-FLS', RoleID, CanRead: true })),
                    Fields: [
                        { ID: 'F-ID', EntityID: 'E-W1-3-FLS', Sequence: 1, Name: 'ID', Entity: 'MJ: AI Agent Notes', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: [stewardRole, readerRole].map((RoleID, idx) => ({ ID: `P-ID-${idx}`, EntityFieldID: 'F-ID', RoleID, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess })) },
                        ...['Type', 'Status', 'Note', 'AgentID', 'UserID', 'CompanyID', 'PrimaryScopeRecordID', 'SecondaryScopes', '__mj_CreatedAt'].map((name, idx) => ({
                            ID: `F-${name}`, EntityID: 'E-W1-3-FLS', Sequence: idx + 2, Name: name, Entity: 'MJ: AI Agent Notes', Type: 'nvarchar',
                            EntityFieldPermissions: [stewardRole, readerRole].map((RoleID, rIdx) => ({ ID: `P-${name}-${rIdx}`, EntityFieldID: `F-${name}`, RoleID, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess })),
                        })),
                        ...['IsCanonical', 'CanonApprovedByUserID', 'CanonApprovedAt'].map((name, idx) => ({
                            ID: `F-${name}`, EntityID: 'E-W1-3-FLS', Sequence: 20 + idx, Name: name, Entity: 'MJ: AI Agent Notes', Type: name === 'IsCanonical' ? 'bit' : 'nvarchar',
                            EntityFieldPermissions: [{ ID: `P-${name}-0`, EntityFieldID: `F-${name}`, RoleID: stewardRole, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess }],
                        })),
                    ],
                });
                const flsNote = new MJAIAgentNoteEntity(flsInfo);
                flsNote.LoadFromData({ ...tier1Constraint.GetAll() });

                const restrictedUser = new UserInfo();
                restrictedUser.ID = 'w1-3-restricted';
                Reflect.set(restrictedUser, '_UserRoles', [new UserRoleInfo({ UserID: restrictedUser.ID, RoleID: readerRole, Role: 'Reader' })]);

                const flsOutput = injector.FormatNotesForInjection([flsNote], false, restrictedUser);
                Assert(!flsOutput.includes('(canonical)'), 'Restricted user denied IsCanonical must not see (canonical) badge');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await runCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave1MemoryChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
