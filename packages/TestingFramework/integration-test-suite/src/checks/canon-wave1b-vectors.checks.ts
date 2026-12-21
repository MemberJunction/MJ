/**
 * @fileoverview Slice 6.1 real-database integration checks registered into the
 * `'canon-wave1b-extraction'` bundle (`IT201`), running deterministically on BOTH SQL Server
 * and PostgreSQL without live LLM or embedding API calls:
 *
 *   - `canon-wave1b-extraction.W1B_V1`: D64 unconfigured fail-closed stop + real Administrator
 *     `MJ: User Notifications` row (verified via `RunView` and cleaned up) + zero writes/LLM calls.
 *   - `canon-wave1b-extraction.W1B_V2`: Stored chunk vector reuse (0 chunk re-embeds) + in-run
 *     concept visibility (`InRunConceptVectors` surfaces section 1 concept to section 2).
 *   - `canon-wave1b-extraction.W1B_V3`: W1B_6 readability under high-similarity (0.96) vector
 *     candidates — Source A concept filtered post-search by `EntityGraphOverlayStore`, zero leak
 *     into extraction prompt, matcher prompt, parent link, or written rows.
 *   - `canon-wave1b-extraction.W1B_V4`: D68 real `Status = 'Rejected'` + matcher verdicts (all 4
 *     verdicts + exact-name match write ZERO rows/edges; `Deprecated` is NOT treated as rejected) +
 *     `proposedSynonym` in edge `Attributes` + idempotent re-run.
 *   - `canon-wave1b-extraction.W1B_V5`: Zero whole-graph load — `GraphStage` over a 12-concept
 *     graph issues zero unfiltered `GraphID`-only / `IgnoreMaxRows` queries against
 *     `MJ: Graph Concepts`, `MJ: Queries`, or `MJ: Actions`.
 *   - `canon-wave1b-extraction.W1B_V6`: D44 `CoverageScore` via `CanonGraphEngine.ResolveConceptsSemantic`
 *     on real DB: `CoverageScore > 0` for visible match, `CoverageScore === 0` and `NoMatch` for
 *     hidden-only match (zero leak).
 *   - `canon-wave1b-extraction.W1B_V7`: Deterministic test-embedder wiring verification against the
 *     real vector store (NO stub adapter, NOT semantic meaning) — concept sync, `DocumentText = null`
 *     privacy, edit re-sync, `Delete()` cleanup, failure isolation, grounding sync, and empty warning.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { BaseEntity, IMetadataProvider, IRunViewProvider, LogStatus, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { BaseLLM, ChatResult, ModelUsage, type ChatParams, type ClassifyResult, type SummarizeResult } from '@memberjunction/ai';
import type { AIPromptParams, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CanonGraphEngine, GraphEngine, MJAIModelEntity, MJAIModelTypeEntity, MJAIModelVendorEntity,
    MJAIPromptEntity, MJAIPromptModelEntity, MJAIPromptRunEntity, MJEntityRecordDocumentEntity,
    MJGraphConceptTypeEntity, MJRoleEntity, MJUserEntity, MJUserNotificationEntity, MJUserRoleEntity,
    MJVectorDatabaseEntity, MJVectorIndexEntity, type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import { BasePipelineStage, ExtractSectionConceptsRequest, ExtractSectionConceptsResult, IGraphModelExtractor, type ResolvedGraphOverlayConfig } from '@memberjunction/content-pipeline-base';
import {
    BuildEntityDocumentVectorID, CANON_EMBEDDING_NOTIFICATION_TYPE_NAME, CANON_VECTOR_SETTING_KEYS,
    CanonEmbeddingConfigResolver, ContentReaderRoleIDs, CreateGraphExtractionCostTracker, DeleteCanonConceptVector,
    EMBED_FAILED_VECTOR_ID_PREFIX, EnsureCanonConceptsIndexedForGraph, EnsureCanonGroundingTargetsIndexed,
    EntityGraphOverlayStore, FetchStoredVectors, GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY, GRAPH_STAGE, GraphStage,
    InvalidateCanonVectorSyncCache, IsCanonEmbeddingConfigResolved, LoadRejectedConceptIDs,
    ManagedPromptConceptResolutionModel, MatchSectionConcepts, NewExtractionRunState, PROPOSED_SYNONYM_ATTRIBUTE_KEY,
    QueryGroundingCandidatesByVector, RegisterCanonGraphConceptVectorSyncHook, ResetCanonAdminNoticeThrottleForTests,
    ResetCanonConceptEmbedFailureCooldownForTests, ResolveCanonConceptsEntityDocument, ResolveCanonGroundingEntityDocuments,
    type ConceptResolutionModelRequest, type IConceptResolutionModel, type MatchSectionConceptsParams,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext, BuildWorkingRecord, CANON_WAVE1B_BUNDLE, type CleanupFn, CreateDbFixture,
    CreateFixtureGraph, CreateThrowawayUser, DeleteEntitiesByFilter, DeleteRecordChangesForRecord, FIXTURE_TAG,
    GrantGraphPermission, ModelConcept, ModelSourcedFromSection, ReadGraphConcepts, ReadGraphEdges,
    RunCleanups, SeedConcept, SeedSourcedFrom, SnapshotConcept,
} from './canon-wave1b-extraction.fixtures';
import { BuildDeterministicDbVectorAdapter, DEFAULT_TEST_EMBEDDING_DIMENSIONS, DeterministicHashEmbedding } from './canon-wave1b-extraction-vector-adapter';
import {
    CanonW1BV7DeterministicEmbeddings, CanonW1BV7WritableVectorDB, CreateW1BV7DeterministicEmbedder,
    ProbeColocatedVectorSupport, SharedNormalizedTokens, W1B_V7_EMBEDDING_DRIVER, W1B_V7_VECTOR_DB_CLASS,
} from './canon-wave1b-vector-db.helper';

const BUNDLE = CANON_WAVE1B_BUNDLE;
const W1B_V4_ISOLATED_LLM_DRIVER = 'CanonW1BV4IsolatedMatcherLLM';
/** Prompt-run finalize UPDATEs are queued fire-and-forget, so W1B_V4 re-reads until they land: 40 x 250 ms = 10 s ceiling. */
const W1B_V4_RUN_SETTLE_MAX_ATTEMPTS = 40; // 40 polls x 250 ms; a finalize that has not landed in 10 s is a failure, not slowness
const W1B_V4_RUN_SETTLE_POLL_MS = 250; // poll interval while waiting for queued prompt-run UPDATEs
let w1bV4IsolatedResponseFn: ((promptText: string) => string) | null = null;
@RegisterClass(BaseLLM, W1B_V4_ISOLATED_LLM_DRIVER)
class CanonW1BV4IsolatedMatcherLLM extends BaseLLM {
    protected override async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const promptText = params.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
        const content = w1bV4IsolatedResponseFn ? w1bV4IsolatedResponseFn(promptText) : JSON.stringify({ decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' });
        const now = new Date();
        const result = new ChatResult(true, now, now);
        result.statusText = 'OK';
        const usage = new ModelUsage(20, 10);
        usage.cost = 0.001;
        result.data = { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop', index: 0 }], usage };
        return result;
    }
    public override async ClassifyText(): Promise<ClassifyResult> { throw new Error('Not used'); }
    public override async SummarizeText(): Promise<SummarizeResult> { throw new Error('Not used'); }
    protected override async createStreamingRequest(): Promise<never> { throw new Error('Not used'); }
    protected override processStreamingChunk(): { content: string } { return { content: '' }; }
    protected override finalizeStreamingResponse(): ChatResult { return new ChatResult(false, new Date(), new Date()); }
}
void CanonW1BV4IsolatedMatcherLLM;
void CanonW1BV7DeterministicEmbeddings;
void CanonW1BV7WritableVectorDB;

async function saveThrowawayEntity<T extends BaseEntity & { ID: string }>(
    ctx: IntegrationCheckContext, cleanups: CleanupFn[], entityName: string, populate: (entity: T) => void, extraCleanup?: (entity: T) => Promise<void>,
): Promise<T> {
    const entity = await ctx.Provider.GetEntityObject<T>(entityName, ctx.User);
    entity.NewRecord();
    populate(entity);
    Assert(await entity.Save(), `Failed saving throwaway ${entityName}: ${entity.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => { if (extraCleanup) await extraCleanup(entity); await DeleteRecordChangesForRecord(ctx, entityName, entity.ID); await entity.Delete(); });
    return entity;
}

async function policyConceptTypeID(ctx: IntegrationCheckContext): Promise<string> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJGraphConceptTypeEntity, 'ID'>>({ EntityName: 'MJ: Graph Concept Types', Fields: ['ID'], ExtraFilter: `Name = 'Policy'`, ResultType: 'simple', MaxRows: 1 }, ctx.User);
    Assert(res.Success && res.Results.length === 1, 'Seeded Policy concept type must exist');
    return res.Results[0].ID;
}

export const CanonWave1bVectorChecks: NamedCheck[] = [
    // W1B_V1: D64 unconfigured fail-closed stop + real Administrator notification row
    {
        Id: `${BUNDLE}.W1B_V1`,
        Name: 'W1B_V1: D64 unconfigured Canon embedding stops with Failed (Outcome.Fatal), writes zero rows, makes zero LLM calls, and creates a real Administrator MJ: User Notifications row',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                ResetCanonAdminNoticeThrottleForTests();
                const fixture = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-d64`, chunkTexts: ['D64 unconfigured embedding test section.'] });
                cleanups.push(async () => {
                    await DeleteEntitiesByFilter(ctx, 'MJ: User Notifications', `ResourceRecordID = '${EscapeSQLString(fixture.Graph.ID)}'`);
                });

                const probe = await CanonEmbeddingConfigResolver.Resolve(ctx.User, ctx.Provider);
                const unconfiguredOverride = IsCanonEmbeddingConfigResolved(probe) ? { [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: randomUUID() } : {};
                let extractorCalls = 0;
                const guardExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async () => {
                        extractorCalls++;
                        return { Concepts: [ModelConcept(`Should Not Persist ${s}`)], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                    },
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, { Enabled: true, GraphID: fixture.Graph.ID }, {
                        CanonVectorAdapter: undefined,
                        RequireCanonEmbeddingConfig: true,
                        ModelExtractor: guardExtractor,
                        [CANON_VECTOR_SETTING_KEYS.AdminNoticeCooldownMinutes]: 0,
                        ...unconfiguredOverride,
                    }),
                );

                AssertEqual(outcome.Status, 'Failed', `Unconfigured Canon embedding must return Failed (Outcome.Fatal), got ${outcome.Status}: ${outcome.Message ?? ''}`);
                const msg = (outcome.Message ?? '').toLowerCase();
                Assert(msg.includes('canon') && (msg.includes('embedding') || msg.includes('vector') || msg.includes('configured')), `Outcome message must explain unconfigured Canon embedding clearly, got '${outcome.Message ?? ''}'`);
                AssertEqual(extractorCalls, 0, 'Unconfigured Canon embedding must make ZERO extraction LLM calls');
                AssertEqual((await ReadGraphConcepts(ctx, fixture.Graph.ID)).length, 0, 'Zero concepts may be written on D64 stop');
                AssertEqual((await ReadGraphEdges(ctx, fixture.Graph.ID)).length, 0, 'Zero edges may be written on D64 stop');

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const notifRes = await rv.RunView<MJUserNotificationEntity>(
                    { EntityName: 'MJ: User Notifications', ExtraFilter: `ResourceRecordID = '${EscapeSQLString(fixture.Graph.ID)}' AND NotificationType = '${EscapeSQLString(CANON_EMBEDDING_NOTIFICATION_TYPE_NAME)}'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(notifRes.Success, `RunView MJ: User Notifications failed: ${notifRes.ErrorMessage}`);
                Assert(notifRes.Results.length >= 1, `Expected at least one '${CANON_EMBEDDING_NOTIFICATION_TYPE_NAME}' notification row, got ${notifRes.Results.length}`);

                const [ownerUsersRes, adminRolesRes] = await Promise.all([
                    rv.RunView<Pick<MJUserEntity, 'ID' | 'IsActive'>>({ EntityName: 'MJ: Users', Fields: ['ID', 'IsActive'], ExtraFilter: `Type = 'Owner' AND IsActive = 1`, ResultType: 'simple' }, ctx.User),
                    rv.RunView<Pick<MJRoleEntity, 'ID'>>({ EntityName: 'MJ: Roles', Fields: ['ID'], ExtraFilter: `Name IN ('Administrator', 'Developer')`, ResultType: 'simple' }, ctx.User),
                ]);
                Assert(ownerUsersRes.Success, `RunView Owner MJ: Users failed: ${ownerUsersRes.ErrorMessage}`);
                Assert(adminRolesRes.Success, `RunView admin MJ: Roles failed: ${adminRolesRes.ErrorMessage}`);
                const activeAdminIDs = new UUIDSet(ownerUsersRes.Results.filter((u) => u.IsActive).map((u) => u.ID));
                if (adminRolesRes.Results.length > 0) {
                    const roleFilter = adminRolesRes.Results.map((r) => `RoleID = '${EscapeSQLString(r.ID)}'`).join(' OR ');
                    const urRes = await rv.RunView<Pick<MJUserRoleEntity, 'UserID'>>({ EntityName: 'MJ: User Roles', Fields: ['UserID'], ExtraFilter: roleFilter, ResultType: 'simple' }, ctx.User);
                    Assert(urRes.Success, `RunView MJ: User Roles failed: ${urRes.ErrorMessage}`);
                    const roleUserIDs = [...new UUIDSet(urRes.Results.map((r) => r.UserID))];
                    if (roleUserIDs.length > 0) {
                        const roleUsersRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'IsActive'>>({ EntityName: 'MJ: Users', Fields: ['ID', 'IsActive'], ExtraFilter: roleUserIDs.map((id) => `ID = '${EscapeSQLString(id)}'`).join(' OR '), ResultType: 'simple' }, ctx.User);
                        Assert(roleUsersRes.Success, `RunView role MJ: Users failed: ${roleUsersRes.ErrorMessage}`);
                        for (const u of roleUsersRes.Results) { if (u.IsActive) activeAdminIDs.Add(u.ID); }
                    }
                }
                Assert(activeAdminIDs.Size > 0, 'At least one active Owner or Administrator/Developer user must exist');
                for (const notif of notifRes.Results) { Assert(activeAdminIDs.Has(notif.UserID), `Notification recipient UserID '${notif.UserID}' must belong to an active administrator user`); }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                ResetCanonAdminNoticeThrottleForTests();
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V2: Stored chunk vector reuse (0 chunk re-embeds) + in-run concept visibility
    {
        Id: `${BUNDLE}.W1B_V2`,
        Name: 'W1B_V2: Stored chunk vectors are fetched once with zero chunk re-embeds, and a concept created in section 1 is offered to section 2 via InRunConceptVectors',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const chunk1Text = `Dues Grace Period gives lapsed members 60 calendar days to renew ${s}.`;
                const chunk2Text = `Late Payment Suspension Window pauses cancellation during renewal ${s}.`;
                const fixture = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-inrun`, chunkTexts: [chunk1Text, chunk2Text] });
                const embedder = new DeterministicHashEmbedding();
                const store = new EntityGraphOverlayStore();
                const harness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: false,
                    ChunkVectors: new Map([[fixture.Chunks[0].VectorRecordID!, embedder.EmbedTextSync(chunk1Text)], [fixture.Chunks[1].VectorRecordID!, embedder.EmbedTextSync(chunk2Text)]]),
                    SettingsOverrides: { PromptConceptMinScore: 0.35, ConceptMatchMinScore: 0.50 },
                });

                const sec1ConceptName = `Dues Grace Period ${s}`;
                const sec2ConceptName = `Annual Renewal Notice ${s}`;
                let offeredToSection2: string[] = [];
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                        if (req.Section.Sequence === 0) {
                            return { Concepts: [ModelConcept(sec1ConceptName, { Description: 'Dues grace period for lapsed members.' })], Edges: [ModelSourcedFromSection(sec1ConceptName)], ModelResolved: true, CostUSD: 0.002 };
                        }
                        offeredToSection2 = req.ExistingConcepts.map((c) => c.Name);
                        return { Concepts: [ModelConcept(sec2ConceptName, { Description: 'Notice dispatched prior to renewal.' })], Edges: [ModelSourcedFromSection(sec2ConceptName)], ModelResolved: true, CostUSD: 0.002 };
                    },
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, { Enabled: true, GraphID: fixture.Graph.ID }, { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor }),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage should complete: ${outcome.Message ?? ''}`);
                AssertEqual(harness.FetchCalls.length, 1, 'Stored chunk vectors must be batch-fetched once per item');
                AssertEqual(harness.FetchCalls[0].length, 2, 'Both chunk vector record IDs must be requested in one batch');
                Assert(!harness.EmbeddedTexts.includes(chunk1Text) && !harness.EmbeddedTexts.includes(chunk2Text), `Chunks must never be re-embedded; embedded texts: ${JSON.stringify(harness.EmbeddedTexts)}`);
                AssertEqual(harness.SyncedConceptIDs.length, 2, 'Both newly created concepts must sync into the vector index');
                Assert(offeredToSection2.includes(sec1ConceptName), `Section 1 concept '${sec1ConceptName}' must be visible to section 2 via InRunConceptVectors, got ${JSON.stringify(offeredToSection2)}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V3: W1B_6 readability under high-similarity (0.96) vector candidates
    {
        Id: `${BUNDLE}.W1B_V3`,
        Name: 'W1B_V3: A Source A concept returned by vector search at score 0.96 for a Source B chunk is filtered post-search by EntityGraphOverlayStore with zero leak into extraction prompt, matcher prompt, parent link, or written rows',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const secretName = `Source A Confidential Formula ${s}`;
                const secretText = `TOP-SECRET-FORMULA-${s}`;
                const visibleName = `Source B Visible Rule ${s}`;
                const visibleText = `VISIBLE-B-RULE-${s}`;
                const fixtureA = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-va`, chunkTexts: [`${secretName}: ${secretText}`] });
                const fixtureB = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-vb`, graph: fixtureA.Graph, chunkTexts: [`Dues Grace Period rules for Source B ${s}.`] });

                const policyType = await policyConceptTypeID(ctx);
                const conceptA = await SeedConcept(ctx, fixtureA.Graph, { Name: secretName, Status: 'Proposed', Origin: 'Inferred', Description: secretText, ConceptTypeID: policyType });
                await SeedSourcedFrom(ctx, fixtureA.Graph, conceptA.ID, fixtureA.Chunks[0].ID);
                const conceptB = await SeedConcept(ctx, fixtureA.Graph, { Name: visibleName, Status: 'Proposed', Origin: 'Inferred', Description: visibleText, ConceptTypeID: policyType });
                await SeedSourcedFrom(ctx, fixtureA.Graph, conceptB.ID, fixtureB.Chunks[0].ID);

                const chunkBVec = new DeterministicHashEmbedding().EmbedTextSync(fixtureB.Chunks[0].Text ?? '');
                const store = new EntityGraphOverlayStore();
                const harness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: false,
                    ChunkVectors: new Map([[fixtureB.Chunks[0].VectorRecordID!, chunkBVec]]),
                    ConceptVectors: [
                        { GraphID: fixtureA.Graph.ID, ConceptID: conceptA.ID, Vector: chunkBVec, ForcedScore: 0.96 },
                        { GraphID: fixtureA.Graph.ID, ConceptID: conceptB.ID, Vector: chunkBVec, ForcedScore: 0.88 },
                    ],
                    SettingsOverrides: { PromptConceptMinScore: 0.35, ConceptMatchMinScore: 0.50 },
                });

                const offeredToExtraction: string[] = [];
                const childAttemptName = `Child Attempting Secret Parent ${s}`;
                const paraphraseCandidate = `Late Payment Suspension Window ${s}`;
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req) => {
                        offeredToExtraction.push(JSON.stringify(req.ExistingConcepts));
                        return {
                            Concepts: [ModelConcept(childAttemptName, { ParentConceptName: secretName }), ModelConcept(paraphraseCandidate, { Description: 'Paraphrase triggering concept matcher.' })],
                            Edges: [ModelSourcedFromSection(paraphraseCandidate)],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixtureB, []),
                    BuildLiveStageContext(ctx, { Enabled: true, GraphID: fixtureA.Graph.ID }, { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor }),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage over Source B must complete: ${outcome.Message ?? ''}`);
                AssertEqual(offeredToExtraction.length, 1, 'One extraction prompt call expected');
                Assert(offeredToExtraction[0].includes(visibleName), 'Control: Source B visible concept must be offered');
                Assert(!offeredToExtraction[0].includes(secretName) && !offeredToExtraction[0].includes(secretText), 'Source A 0.96 concept must NOT leak into extraction prompt');
                Assert(harness.MatcherRequests.length >= 1, 'Matcher must have been invoked for Source B new concepts');
                for (const mReq of harness.MatcherRequests) {
                    const serializedNeighbors = JSON.stringify(mReq.OfferedNeighbors);
                    const offeredIDs = new UUIDSet(mReq.OfferedNeighbors.map((n) => n.ConceptID));
                    Assert(!serializedNeighbors.includes(secretName) && !serializedNeighbors.includes(secretText) && !offeredIDs.Has(conceptA.ID), `Source A 0.96 concept must NOT leak into matcher prompt: ${serializedNeighbors}`);
                }

                const afterConcepts = await ReadGraphConcepts(ctx, fixtureA.Graph.ID);
                const childRow = afterConcepts.find((c) => c.Name === childAttemptName);
                Assert(childRow != null, `New concept '${childAttemptName}' should persist`);
                AssertEqual(childRow!.ParentID, null, 'Parent link to hidden 0.96 Source A concept must remain null');
                for (const row of afterConcepts.filter((c) => !UUIDsEqual(c.ID, conceptA.ID))) {
                    const text = `${row.Name} ${row.Description ?? ''} ${row.Specification ?? ''} ${row.Synonyms ?? ''}`;
                    Assert(!text.includes(secretName) && !text.includes(secretText), `Written row '${row.Name}' must not leak Source A secret text`);
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V4: D68/D63/D50 real Rejected status, bidirectional synonyms, isolated unreadable-rejected matcher verdicts, uniform author-visible outcome, and idempotent re-run
    {
        Id: `${BUNDLE}.W1B_V4`,
        Name: 'W1B_V4: Approved same writes edges-only with proposedSynonym; Rejected blocks all 4 verdicts, bidirectional name/synonym matches, and isolated unreadable-rejected non-distinct verdicts with uniform author-visible outcome (isolated prompt text is stored and hidden from UI-role authors by UI: Own AI Prompt Runs RLS filter E1AF0003-0000-4000-B000-000000000003 because content-pipeline prompt runs are steps of no agent run; distinct unreadable-rejected proceeds and Deprecated != Rejected); two runs are idempotent',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-matcher`,
                    chunkTexts: [
                        `Seed anchor chunk for rejected concept provenance ${s}.`,
                        `Late Payment Suspension Window and Penalty Rejection Variant ${s}.`,
                    ],
                });
                for (const roleID of ContentReaderRoleIDs(ctx.Provider)) await GrantGraphPermission(ctx, cleanups, fixture.Graph, { RoleID: roleID });

                const policyType = await policyConceptTypeID(ctx);
                const approvedName = `Dues Grace Period ${s}`;
                const approvedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: approvedName, Status: 'Approved', Origin: 'Declared', Description: 'Official 60-day dues grace period.',
                    Specification: '60 calendar days after invoice date.', Synonyms: ['DGP'], ConceptTypeID: policyType,
                });

                // D68: REAL Status='Rejected' with Synonyms in DB (zero stubbing of LoadRejectedConceptIDs!)
                const rejectedName = `Rejected Penalty Rule ${s}`;
                const rejectedSynonym = `Banned Penalty Alias ${s}`;
                const rejectedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: rejectedName, Status: 'Rejected', Origin: 'Inferred', Synonyms: [rejectedSynonym],
                    Description: 'Previously rejected penalty concept.', ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixture.Graph, rejectedConcept.ID, fixture.Chunks[0].ID);

                // D68(b) + Finding 172: Seed an UNREADABLE Rejected concept + UNREADABLE Active concept (provenance in restricted Source A).
                const restrictedFixture = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-rej-hidden`, graph: fixture.Graph, chunkTexts: [`Hidden restricted anchor ${s}.`] });
                const hiddenRejectedName = `Hidden Secret Rejected ${s}`;
                const hiddenRejectedDesc = `SECRET-REJECTED-TEXT-${s}`;
                const hiddenRejectedSyn = `SECRET-REJECTED-SYN-${s}`;
                const hiddenRejectedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: hiddenRejectedName, Status: 'Rejected', Origin: 'Inferred', Description: hiddenRejectedDesc, Synonyms: [hiddenRejectedSyn], ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixture.Graph, hiddenRejectedConcept.ID, restrictedFixture.Chunks[0].ID);
                const hiddenActiveName = `Hidden Active Collision ${s}`;
                const hiddenActiveConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: hiddenActiveName, Status: 'Proposed', Origin: 'Inferred', Description: `SECRET-ACTIVE-TEXT-${s}`, ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixture.Graph, hiddenActiveConcept.ID, restrictedFixture.Chunks[0].ID);

                // D68 control: Deprecated concept must NEVER be treated as Rejected by LoadRejectedConceptIDs!
                const deprecatedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: `Deprecated Legacy Rule ${s}`, Status: 'Deprecated', Origin: 'Declared',
                    Description: 'Retired policy (deprecated, not rejected).', ConceptTypeID: policyType,
                });
                const dbRejectedCheck = await LoadRejectedConceptIDs(
                    fixture.Graph.ID, [rejectedConcept.ID, hiddenRejectedConcept.ID, deprecatedConcept.ID, approvedConcept.ID], ctx.Provider, ctx.User,
                );
                Assert(dbRejectedCheck.Has(rejectedConcept.ID) && dbRejectedCheck.Has(hiddenRejectedConcept.ID), 'Real LoadRejectedConceptIDs must detect DB Status=Rejected');
                Assert(!dbRejectedCheck.Has(deprecatedConcept.ID), 'Real LoadRejectedConceptIDs must NEVER treat Status=Deprecated as Rejected (D68)');
                Assert(!dbRejectedCheck.Has(approvedConcept.ID), 'Real LoadRejectedConceptIDs must not flag Approved concept');

                const approvedSnapshotBefore = JSON.stringify(SnapshotConcept(approvedConcept));
                const embedder = new DeterministicHashEmbedding();
                const chunk1Vec = embedder.EmbedTextSync(fixture.Chunks[1].Text ?? '');
                const store = new EntityGraphOverlayStore();

                const paraphraseName = `Late Payment Suspension Window ${s}`;
                const rejectedSameName = `Penalty Rejection Variant ${s}`;
                const rejectedBroaderName = `Penalty Umbrella ${s}`;
                const rejectedNarrowerName = `Penalty Subtype ${s}`;
                const rejectedConflictsName = `Penalty Counter Rule ${s}`;
                const candCarryingRejSyn = `Novel Wrapper Carrying Rejected Name ${s}`;
                const hiddenRejectedSameCand = `Unreadable Rejected Same ${s}`;
                const hiddenRejectedDistinctCand = `Unreadable Rejected Distinct ${s}`;
                const sharedHiddenVec = embedder.EmbedTextSync(`unreadable rejected similarity anchor ${s}`);

                const makeHarness = () =>
                    BuildDeterministicDbVectorAdapter(ctx, store, {
                        AutoIndexGraphConcepts: false,
                        ChunkVectors: new Map([
                            [fixture.Chunks[0].VectorRecordID!, embedder.EmbedTextSync(fixture.Chunks[0].Text ?? '')],
                            [fixture.Chunks[1].VectorRecordID!, chunk1Vec],
                        ]),
                        ConceptVectors: [
                            { GraphID: fixture.Graph.ID, ConceptID: approvedConcept.ID, Vector: embedder.EmbedTextSync(`${approvedName} ${approvedConcept.Description ?? ''}`), ForcedScore: 0.93 },
                            { GraphID: fixture.Graph.ID, ConceptID: rejectedConcept.ID, Vector: chunk1Vec, ForcedScore: 0.91 },
                            // ForcedScore 0.94 guarantees BOTH hiddenRejectedSameCand & hiddenRejectedDistinctCand trigger the isolated check!
                            { GraphID: fixture.Graph.ID, ConceptID: hiddenRejectedConcept.ID, Vector: sharedHiddenVec, ForcedScore: 0.94 },
                        ],
                        SettingsOverrides: { PromptConceptMinScore: 0.35, ConceptMatchMinScore: 0.50 },
                        ResolveConceptVerdict: (req) => {
                            if (req.IsIsolatedRejectedCheck) {
                                // Finding 172 (D63): isolated check returns 'same' for hiddenRejectedSameCand, 'distinct' for all others!
                                if (req.Candidate.Name === hiddenRejectedSameCand) {
                                    return { RawPayload: { decision: 'same', matchedConceptId: hiddenRejectedConcept.ID, confidence: 0.93, reason: 'Isolated match' }, CostUSD: 0.001, PromptRunID: null };
                                }
                                return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'Distinct from hidden rejected' }, CostUSD: 0.001, PromptRunID: null };
                            }
                            if (req.Candidate.Name === paraphraseName) return { RawPayload: { decision: 'same', matchedConceptId: approvedConcept.ID, confidence: 0.95, reason: 'Same policy' }, CostUSD: 0.001, PromptRunID: null };
                            if (req.Candidate.Name === rejectedSameName) return { RawPayload: { decision: 'same', matchedConceptId: rejectedConcept.ID, confidence: 0.92, reason: 'Matches rejected' }, CostUSD: 0.001, PromptRunID: null };
                            if (req.Candidate.Name === rejectedBroaderName) return { RawPayload: { decision: 'broader', matchedConceptId: rejectedConcept.ID, confidence: 0.88, reason: 'Broader' }, CostUSD: 0.001, PromptRunID: null };
                            if (req.Candidate.Name === rejectedNarrowerName) return { RawPayload: { decision: 'narrower', matchedConceptId: rejectedConcept.ID, confidence: 0.88, reason: 'Narrower' }, CostUSD: 0.001, PromptRunID: null };
                            if (req.Candidate.Name === rejectedConflictsName) return { RawPayload: { decision: 'conflicts', matchedConceptId: rejectedConcept.ID, confidence: 0.88, reason: 'Conflicts' }, CostUSD: 0.001, PromptRunID: null };
                            return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' }, CostUSD: 0.001, PromptRunID: null };
                        },
                    });

                const upperRejectedName = rejectedName.toUpperCase();
                const mixedCaseSynonym = rejectedSynonym.toLowerCase();
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req) => {
                        if (req.Section.Sequence === 0) {
                            return {
                                Concepts: [
                                    ModelConcept(upperRejectedName, { Description: 'Case-varied rejected name.' }),
                                    ModelConcept(mixedCaseSynonym, { Description: 'Case-varied rejected synonym.' }),
                                    ModelConcept(candCarryingRejSyn, { Description: 'Carries rejected name in Synonyms.', Synonyms: [rejectedName.toLowerCase()] }),
                                    ModelConcept(hiddenActiveName, { Description: 'Exact collision with unreadable active concept.' }),
                                    ModelConcept(hiddenRejectedSameCand, { Description: 'Unreadable rejected isolated same.' }),
                                    ModelConcept(hiddenRejectedDistinctCand, { Description: 'Unreadable rejected isolated distinct (D63 allow).' }),
                                ],
                                Edges: [upperRejectedName, mixedCaseSynonym, candCarryingRejSyn, hiddenActiveName, hiddenRejectedSameCand, hiddenRejectedDistinctCand].map((n) => ModelSourcedFromSection(n)),
                                ModelResolved: true, CostUSD: 0.001,
                            };
                        }
                        return {
                            Concepts: [
                                ModelConcept(paraphraseName, { Description: 'Paraphrased grace window.' }),
                                ModelConcept(rejectedSameName, { Description: 'Re-extracted rejected penalty.' }),
                                ModelConcept(rejectedBroaderName, { Description: 'Broader policy over rejected penalty.' }),
                                ModelConcept(rejectedNarrowerName, { Description: 'Narrower policy under rejected penalty.' }),
                                ModelConcept(rejectedConflictsName, { Description: 'Conflicting rule against rejected penalty.' }),
                            ],
                            Edges: [paraphraseName, rejectedSameName, rejectedBroaderName, rejectedNarrowerName, rejectedConflictsName].map((n) => ModelSourcedFromSection(n)),
                            ModelResolved: true, CostUSD: 0.002,
                        };
                    },
                };

                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const overlay = { Enabled: true, GraphID: fixture.Graph.ID };

                // Run 1
                const run1Harness = makeHarness();
                const run1Logs: string[] = [];
                const run1Record = BuildWorkingRecord(fixture, []);
                const run1Ctx = BuildLiveStageContext(ctx, overlay, { GraphOverlayStore: store, CanonVectorAdapter: run1Harness.Adapter, ModelExtractor: extractor });
                run1Ctx.Log = { Info: (m) => run1Logs.push(m), Warning: (m) => run1Logs.push(m), Error: (m) => run1Logs.push(m) };
                const run1 = await stage.Run(run1Record, run1Ctx);
                AssertEqual(run1.Status, 'Complete', `Run 1 must complete: ${run1.Message ?? ''}`);

                const conceptsAfterRun1 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                // 5 pre-seeded concepts + ONLY hiddenRejectedDistinctCand (allowed via isolated 'distinct' verdict per D63) = 6!
                AssertEqual(conceptsAfterRun1.length, 6, `Expected 5 seeded + 1 distinct-allowed concept, got ${JSON.stringify(conceptsAfterRun1.map((c) => c.Name))}`);
                Assert(conceptsAfterRun1.some((c) => c.Name === hiddenRejectedDistinctCand), 'D63: high-similarity unreadable rejected neighbor with distinct verdict MUST allow concept write');
                const expectedBlockedNames = [upperRejectedName, mixedCaseSynonym, candCarryingRejSyn, hiddenActiveName, hiddenRejectedSameCand, rejectedSameName, rejectedBroaderName, rejectedNarrowerName, rejectedConflictsName];
                const nonHiddenActiveNames = new Set(conceptsAfterRun1.filter((c) => !UUIDsEqual(c.ID, hiddenActiveConcept.ID)).map((c) => c.Name));
                for (const forbidden of [paraphraseName, ...expectedBlockedNames]) {
                    Assert(!nonHiddenActiveNames.has(forbidden), `Concept '${forbidden}' must NOT be written (D68/171/172)`);
                }

                // Finding 172: Readable matcher calls NEVER include unreadable rejected details; isolated calls ONLY include unreadable rejected neighbor(s).
                const readableMatcherReqs = run1Harness.MatcherRequests.filter((r) => !r.IsIsolatedRejectedCheck);
                const isolatedMatcherReqs = run1Harness.MatcherRequests.filter((r) => r.IsIsolatedRejectedCheck === true);
                const hiddenRejectedIDSet = new UUIDSet([hiddenRejectedConcept.ID]);
                Assert(isolatedMatcherReqs.length >= 2, 'Isolated unreadable-rejected matcher must run for both high-similarity candidates');
                for (const isoReq of isolatedMatcherReqs) {
                    Assert(isoReq.OfferedNeighbors.every((n) => hiddenRejectedIDSet.Has(n.ConceptID)), 'Isolated check must ONLY offer unreadable rejected neighbor(s)');
                }
                const readableLeakCheck = JSON.stringify(readableMatcherReqs.map((req) => ({ Candidate: req.Candidate, OfferedNeighbors: req.OfferedNeighbors, SectionContext: req.SectionContext })));
                const logsLeakCheck = run1Logs.join('\n');
                const summary = run1Record.GetExtension<{ RejectedEntryCount: number; RejectionReasons: string[] }>(GRAPH_STAGE, 'summary');
                const reasonsLeakCheck = (summary?.RejectionReasons ?? []).join('\n');
                const hiddenIdToken = hiddenRejectedConcept.ID.toLowerCase();
                Assert(!readableLeakCheck.includes(hiddenRejectedName) && !readableLeakCheck.includes(hiddenRejectedDesc) && !readableLeakCheck.toLowerCase().includes(hiddenIdToken), 'D68(b): unreadable Rejected concept must NEVER leak into readable matcher prompt');
                Assert(!logsLeakCheck.includes(hiddenRejectedName) && !logsLeakCheck.includes(hiddenRejectedDesc) && !logsLeakCheck.toLowerCase().includes(hiddenIdToken), 'D68(b): unreadable Rejected concept must NEVER leak into author logs');
                Assert(!reasonsLeakCheck.includes(hiddenRejectedName) && !reasonsLeakCheck.includes(hiddenRejectedDesc) && !reasonsLeakCheck.toLowerCase().includes(hiddenIdToken), 'D68(b): unreadable Rejected concept must NEVER leak into RejectionReasons');
                Assert(!/matched\s+(a\s+)?rejected/i.test(logsLeakCheck) && !/matched\s+(a\s+)?rejected/i.test(reasonsLeakCheck), 'Finding 172: author-visible logs and RejectionReasons must NEVER reveal rejected status');
                AssertEqual(summary?.RejectedEntryCount, expectedBlockedNames.length, `Finding 172: all ${expectedBlockedNames.length} suppressed concepts must increment RejectedEntryCount uniformly`);
                for (const blockedName of expectedBlockedNames) {
                    const expectedReason = `concept '${blockedName}': not written`;
                    Assert((summary?.RejectionReasons ?? []).some((r) => r.endsWith(`: ${expectedReason}`)), `Finding 172: expected uniform RejectionReason '${expectedReason}'`);
                }

                const approvedNow = conceptsAfterRun1.find((c) => UUIDsEqual(c.ID, approvedConcept.ID));
                Assert(approvedNow != null, 'Approved concept must still exist');
                AssertEqual(JSON.stringify(SnapshotConcept(approvedNow!)), approvedSnapshotBefore, 'Approved concept row must remain byte-for-byte unchanged');

                const edgesAfterRun1 = await ReadGraphEdges(ctx, fixture.Graph.ID);
                const approvedChunk1Edge = edgesAfterRun1.find((e) => e.EdgeType === 'SourcedFrom' && UUIDsEqual(e.SourceRecordID, approvedConcept.ID) && UUIDsEqual(e.TargetRecordID, fixture.Chunks[1].ID));
                Assert(approvedChunk1Edge != null, 'Approved same match must write SourcedFrom edge to existing Approved concept');
                const edgeAttrs = approvedChunk1Edge!.Attributes ? SafeJSONParse<Record<string, string>>(approvedChunk1Edge!.Attributes) : null;
                AssertEqual(edgeAttrs?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY], paraphraseName, `SourcedFrom edge Attributes must record '${PROPOSED_SYNONYM_ATTRIBUTE_KEY}' = '${paraphraseName}'`);

                // 3 pre-seeded SourcedFrom edges + 1 Approved Chunk[1] edge + 1 hiddenRejectedDistinctCand Chunk[0] edge = 5 edges (ZERO edges for all 9 blocked concepts!)
                AssertEqual(edgesAfterRun1.length, 5, `D68: suppressed concepts must write ZERO edges, got ${JSON.stringify(edgesAfterRun1.map((e) => `${e.EdgeType}:${e.SourceRecordID}->${e.TargetRecordID}`))}`);

                // Run 2 (remove hashes so section re-runs on the SAME content) — idempotent!
                const snapshotConceptsRun1 = JSON.stringify(conceptsAfterRun1.map(SnapshotConcept).sort((a, b) => a.ID.localeCompare(b.ID)));
                const edgeCountRun1 = edgesAfterRun1.length;
                await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(fixture.Item.ID)}' AND Name LIKE 'GraphHash:%'`);

                const run2 = await stage.Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, overlay, { GraphOverlayStore: store, CanonVectorAdapter: makeHarness().Adapter, ModelExtractor: extractor }),
                );
                AssertEqual(run2.Status, 'Complete', `Run 2 must complete: ${run2.Message ?? ''}`);
                const conceptsAfterRun2 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(JSON.stringify(conceptsAfterRun2.map(SnapshotConcept).sort((a, b) => a.ID.localeCompare(b.ID))), snapshotConceptsRun1, 'Two runs must leave identical concept rows');
                AssertEqual((await ReadGraphEdges(ctx, fixture.Graph.ID)).length, edgeCountRun1, 'Two runs must not duplicate edges');

                // Finding 179 & D50: real UI-role author running real ManagedPromptConceptResolutionModel (NO user switching).
                // Prompt text is stored like any other call, and UI-role authors cannot read it because `UI: Own AI Prompt Runs`
                // RLS (`E1AF0003-0000-4000-B000-000000000003`) hides standalone prompt runs belonging to no agent run.
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const [uiRoleRes, llmTypeRes, mvRes] = await Promise.all([
                    rv.RunView<Pick<MJRoleEntity, 'ID' | 'Name'>>({ EntityName: 'MJ: Roles', Fields: ['ID', 'Name'], ExtraFilter: `Name = 'UI'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIModelTypeEntity, 'ID'>>({ EntityName: 'MJ: AI Model Types', Fields: ['ID'], ExtraFilter: `Name = 'LLM'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIModelVendorEntity, 'VendorID' | 'TypeID'>>({ EntityName: 'MJ: AI Model Vendors', Fields: ['VendorID', 'TypeID'], ExtraFilter: `Type = 'Inference Provider'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                ]);
                Assert(uiRoleRes.Success && uiRoleRes.Results.length === 1 && llmTypeRes.Success && llmTypeRes.Results.length === 1 && mvRes.Success && mvRes.Results.length === 1, 'UI role, LLM model type, and inference vendor must exist');
                const uiBaseUser = await CreateThrowawayUser(ctx, `${s}-ui-author`, cleanups);
                await saveThrowawayEntity<MJUserRoleEntity>(ctx, cleanups, 'MJ: User Roles', (e) => { e.UserID = uiBaseUser.ID; e.RoleID = uiRoleRes.Results[0].ID; });
                const uiAuthorUser = new UserInfo(ctx.Provider, { ID: uiBaseUser.ID, Name: uiBaseUser.Name, Email: uiBaseUser.Email, FirstName: uiBaseUser.FirstName, LastName: uiBaseUser.LastName, Type: 'User', IsActive: true, UserRoles: [{ UserID: uiBaseUser.ID, RoleID: uiRoleRes.Results[0].ID, Role: 'UI' }] });
                const isoLlmModel = await saveThrowawayEntity<MJAIModelEntity>(ctx, cleanups, 'MJ: AI Models', (e) => { e.Name = `W1B V4 Iso LLM ${s}`; e.AIModelTypeID = llmTypeRes.Results[0].ID; e.IsActive = true; });
                cleanups.push(async () => { await DeleteEntitiesByFilter(ctx, 'MJ: AI Prompt Runs', `ModelID = '${EscapeSQLString(isoLlmModel.ID)}'`); });
                await saveThrowawayEntity<MJAIModelVendorEntity>(ctx, cleanups, 'MJ: AI Model Vendors', (e) => { e.ModelID = isoLlmModel.ID; e.VendorID = mvRes.Results[0].VendorID; e.TypeID = mvRes.Results[0].TypeID; e.Priority = 1; e.Status = 'Active'; e.APIName = 'w1b-v4-iso'; e.DriverClass = W1B_V4_ISOLATED_LLM_DRIVER; });
                const isoEnvKey = `AI_VENDOR_API_KEY__${W1B_V4_ISOLATED_LLM_DRIVER}`;
                const prevIsoKey = process.env[isoEnvKey];
                process.env[isoEnvKey] = 'w1b-v4-local-no-network';
                cleanups.push(async () => { if (prevIsoKey === undefined) delete process.env[isoEnvKey]; else process.env[isoEnvKey] = prevIsoKey; await AIEngine.Instance.Config(true, ctx.User, ctx.Provider); });
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const uiIsoSameCand = `UI Author Iso Same ${s}`, uiIsoInvalidCand = `UI Author Iso Invalid Verdict ${s}`;
                w1bV4IsolatedResponseFn = (promptText) => promptText.includes(uiIsoInvalidCand)
                    ? JSON.stringify({ decision: 'bogus-verdict', matchedConceptId: '00000000-0000-0000-0000-000000000000', confidence: 0.5, reason: 'invalid' })
                    : JSON.stringify({ decision: 'same', matchedConceptId: hiddenRejectedConcept.ID, confidence: 0.94, reason: 'isolated match' });
                class W1BV4RealResolutionModel extends ManagedPromptConceptResolutionModel {
                    public override BuildPromptParams(p: MJAIPromptEntityExtended, r: ConceptResolutionModelRequest): AIPromptParams {
                        const out = super.BuildPromptParams(p, r);
                        out.override = { modelId: isoLlmModel.ID, vendorId: mvRes.Results[0].VendorID };
                        return out;
                    }
                }
                const realModel = new W1BV4RealResolutionModel();
                const uiStageCtx = { ...BuildLiveStageContext(ctx, overlay, { GraphOverlayStore: store }), ContextUser: uiAuthorUser };
                const isoOverlayCfg = { GraphID: fixture.Graph.ID, IsCanon: true, EnableGraphOverlay: true, ConceptTaxonomyMode: 'propose-only', GroundingMode: 'none', MaxCostPerRunUSD: 5 } as ResolvedGraphOverlayConfig;
                const isoRunState: MatchSectionConceptsParams['Run'] = NewExtractionRunState({});
                const isoMatchRes = await MatchSectionConcepts({
                    Section: { SectionID: fixture.Chunks[1].ID, ContentItemID: fixture.Item.ID, ContentSourceID: fixture.Source.ID, Sequence: 1, Text: fixture.Chunks[1].Text ?? '', ContentHash: 'w1b-v4-iso', Hints: { Title: fixture.Item.Name ?? '', HeadingPath: null, Tags: [], AuthorityTier: null, URL: null, FileType: null } },
                    Concepts: [ModelConcept(uiIsoSameCand, { Description: 'Triggers real isolated prompt run.' }), ModelConcept(uiIsoInvalidCand, { Description: 'Triggers invalid verdict uniformity.' })],
                    Edges: [ModelSourcedFromSection(uiIsoSameCand), ModelSourcedFromSection(uiIsoInvalidCand)],
                    OfferedExistingConcepts: [], OverlayConfig: isoOverlayCfg, Run: isoRunState, Store: store, Context: uiStageCtx,
                    CostTracker: CreateGraphExtractionCostTracker(), SpendKey: fixture.Graph.ID, ConceptMatchTopK: 5, ConceptMatchMinScore: 0.5, ConceptMatchOverfetchFactor: 2,
                    EmbedConceptText: async () => sharedHiddenVec, RenderConceptText: async (c) => c.Name,
                    QueryNearestConcepts: async () => [{ Seed: { ConceptID: hiddenRejectedConcept.ID, Name: hiddenRejectedName, ConceptType: 'Policy', Synonyms: [hiddenRejectedSyn], Description: hiddenRejectedDesc, Status: 'Rejected' }, Score: 0.94, FromInRun: false }],
                    ResolutionModel: realModel,
                });
                AssertEqual(isoMatchRes.Failed, false, `Finding 179: invalid verdict in isolated check must NOT fail section, got ${JSON.stringify(isoMatchRes.FailureReasons)}`);
                AssertEqual(isoMatchRes.Concepts.length + isoMatchRes.Edges.length, 0, 'Finding 179: isolated-blocked candidates must yield 0 concepts and 0 edges');
                Assert(isoMatchRes.RejectedReasons.includes(`concept '${uiIsoSameCand}': not written`) && isoMatchRes.RejectedReasons.includes(`concept '${uiIsoInvalidCand}': not written`), 'Finding 179: isolated match & invalid verdict must yield identical not-written reasons');

                type IsoRunRow = Pick<MJAIPromptRunEntity, 'ID' | 'UserID' | 'Status' | 'Messages' | 'Result' | 'ErrorMessage' | 'ErrorDetails' | 'ValidationSummary' | 'TokensPrompt' | 'TokensCompletion' | 'TokensUsed'>;
                const isoRunQuery = { EntityName: 'MJ: AI Prompt Runs', Fields: ['ID', 'UserID', 'Status', 'Messages', 'Result', 'ErrorMessage', 'ErrorDetails', 'ValidationSummary', 'TokensPrompt', 'TokensCompletion', 'TokensUsed'], ExtraFilter: `ModelID = '${EscapeSQLString(isoLlmModel.ID)}'`, ResultType: 'simple' as const, BypassCache: true };
                // MJ#7634: the UI author's prompt runs must be fully saved, not only inserted. Before the fix the INSERT
                // committed but its read-back was hidden by the same RLS filter, so the save failed and the finalize
                // UPDATE never landed: the rows stayed 'Running'. The INSERT and the finalize are both queued, so wait
                // (bounded) until both rows exist and neither is still 'Running'.
                let adminPromptRuns = await rv.RunView<IsoRunRow>(isoRunQuery, ctx.User);
                for (let attempt = 1; attempt < W1B_V4_RUN_SETTLE_MAX_ATTEMPTS && adminPromptRuns.Success && (adminPromptRuns.Results.length < 2 || adminPromptRuns.Results.some((r) => r.Status === 'Running')); attempt++) {
                    await new Promise((r) => setTimeout(r, W1B_V4_RUN_SETTLE_POLL_MS));
                    adminPromptRuns = await rv.RunView<IsoRunRow>(isoRunQuery, ctx.User);
                }
                const uiReadableRuns = await rv.RunView<IsoRunRow>(isoRunQuery, uiAuthorUser);
                Assert(adminPromptRuns.Success && adminPromptRuns.Results.length >= 2, `Expected >=2 real persisted isolated MJ: AI Prompt Runs rows, got ${adminPromptRuns.Results.length} (${adminPromptRuns.ErrorMessage})`);
                const unfinishedRuns = adminPromptRuns.Results.filter((r) => r.Status !== 'Completed');
                AssertEqual(unfinishedRuns.length, 0, `MJ#7634: every isolated prompt run of the UI-role author must be saved through to 'Completed' after ${W1B_V4_RUN_SETTLE_MAX_ATTEMPTS} polls; not completed: ${JSON.stringify(unfinishedRuns.map((r) => ({ ID: r.ID, Status: r.Status, ErrorMessage: r.ErrorMessage })))}`);
                Assert(adminPromptRuns.Results.every((r) => UUIDsEqual(r.UserID, uiAuthorUser.ID)), 'MJ#7634: isolated prompt runs written as the system user must still be attributed to the UI-role author (UserID)');
                Assert(adminPromptRuns.Results.some((r) => String(r.Messages ?? '').includes(hiddenRejectedName)), 'Admin control read must see stored isolated prompt text (hiddenRejectedName in Messages), proving UI: Own AI Prompt Runs RLS (E1AF0003-...) is what protects UI authors');
                Assert(uiReadableRuns.Success, `RunView MJ: AI Prompt Runs as UI author failed: ${uiReadableRuns.ErrorMessage}`);
                AssertEqual(uiReadableRuns.Results.length, 0, `D50: UI-role author must receive ZERO rows for standalone isolated MJ: AI Prompt Runs under UI: Own AI Prompt Runs RLS (E1AF0003-0000-4000-B000-000000000003), got ${uiReadableRuns.Results.length}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                w1bV4IsolatedResponseFn = null;
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V5: Zero whole-graph load over a 12-concept graph
    {
        Id: `${BUNDLE}.W1B_V5`,
        Name: 'W1B_V5: GraphStage over a 12-concept graph issues zero unfiltered GraphID-only or IgnoreMaxRows whole-graph/catalog queries against MJ: Graph Concepts, MJ: Queries, or MJ: Actions',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-nowhole`,
                    chunkTexts: [`Dues Grace Period rules in a populated 12-concept graph ${s}.`],
                    sourceConfiguration: { GraphOverlay: { Enabled: true, GroundingMode: 'full-canon' } },
                });
                const policyType = await policyConceptTypeID(ctx);
                const seededIDs: string[] = [];
                for (let i = 0; i < 12; i++) {
                    const c = await SeedConcept(ctx, fixture.Graph, { Name: `Populated Concept ${i} ${s}`, Status: 'Proposed', Origin: 'Inferred', Description: `Seeded concept number ${i}.`, ConceptTypeID: policyType });
                    seededIDs.push(c.ID);
                }

                const observedQueries: Array<{ EntityName: string; ExtraFilter: string; IgnoreMaxRows: boolean }> = [];
                const formatFilter = (filter: RunViewParams['ExtraFilter']): string => (typeof filter === 'string' ? filter : filter ? JSON.stringify(filter) : '');
                const baseRunViewProvider = ctx.Provider as IMetadataProvider & IRunViewProvider;
                // Finding 467 & 474: spy directly on baseRunViewProvider (so ambient entity transactions
                // keep `this === baseRunViewProvider` instead of splitting tx state across an Object.create
                // child wrapper) AND gate recording via AsyncLocalStorage so parallel checks are never observed.
                const spyScope = new AsyncLocalStorage<boolean>();
                const origRunView = baseRunViewProvider.RunView.bind(baseRunViewProvider);
                const origRunViews = baseRunViewProvider.RunViews.bind(baseRunViewProvider);
                const hadOwnRunView = Object.prototype.hasOwnProperty.call(baseRunViewProvider, 'RunView');
                const hadOwnRunViews = Object.prototype.hasOwnProperty.call(baseRunViewProvider, 'RunViews');
                const savedOwnRunView = baseRunViewProvider.RunView;
                const savedOwnRunViews = baseRunViewProvider.RunViews;
                baseRunViewProvider.RunView = async <T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> => {
                    if (spyScope.getStore() === true) {
                        observedQueries.push({ EntityName: params.EntityName ?? '', ExtraFilter: formatFilter(params.ExtraFilter), IgnoreMaxRows: params.IgnoreMaxRows === true });
                    }
                    return origRunView<T>(params, contextUser);
                };
                baseRunViewProvider.RunViews = async (paramsList: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult[]> => {
                    if (spyScope.getStore() === true) {
                        for (const params of paramsList) {
                            observedQueries.push({ EntityName: params.EntityName ?? '', ExtraFilter: formatFilter(params.ExtraFilter), IgnoreMaxRows: params.IgnoreMaxRows === true });
                        }
                    }
                    return origRunViews(paramsList, contextUser);
                };
                const spyingProvider = baseRunViewProvider;
                cleanups.push(async () => {
                    if (hadOwnRunView) {
                        baseRunViewProvider.RunView = savedOwnRunView;
                    } else {
                        delete (baseRunViewProvider as Partial<IRunViewProvider>).RunView;
                    }
                    if (hadOwnRunViews) {
                        baseRunViewProvider.RunViews = savedOwnRunViews;
                    } else {
                        delete (baseRunViewProvider as Partial<IRunViewProvider>).RunViews;
                    }
                });

                const chunkVec = new DeterministicHashEmbedding().EmbedTextSync(fixture.Chunks[0].Text ?? '');
                const store = new EntityGraphOverlayStore();
                const harness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: false,
                    Provider: spyingProvider,
                    ChunkVectors: new Map([[fixture.Chunks[0].VectorRecordID!, chunkVec]]),
                    ConceptVectors: [
                        { GraphID: fixture.Graph.ID, ConceptID: seededIDs[0], Vector: chunkVec, ForcedScore: 0.86 },
                        { GraphID: fixture.Graph.ID, ConceptID: seededIDs[1], Vector: chunkVec, ForcedScore: 0.81 },
                    ],
                });
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async () => ({ Concepts: [ModelConcept(`Targeted Concept ${s}`)], Edges: [ModelSourcedFromSection(`Targeted Concept ${s}`)], ModelResolved: true, CostUSD: 0.002 }),
                };

                const outcome = await spyScope.run(true, () =>
                    (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                        BuildWorkingRecord(fixture, []),
                        BuildLiveStageContext(ctx, { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'full-canon' }, { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor }, spyingProvider),
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage should complete: ${outcome.Message ?? ''}`);

                // Finding 171: require identifier boundary before id/name/synonyms so whole-graph GraphID = '...' NEVER passes!
                const targetedConceptFilterRe = /(?:(?:^|[\s(])(?:"id"|\[id\]|\bid\b)\s*(?:=|in\b)|(?:^|[\s(])(?:lower\((?:ltrim\(rtrim\(|btrim\(|trim\()?)?(?:"name"|\[name\]|\bname\b)\){0,3}\s*(?:=|in\b)|(?:^|[\s(])(?:lower\()?(?:"synonyms"|\[synonyms\]|\bsynonyms\b)\)?\s*like\b)/i;
                Assert(!targetedConceptFilterRe.test("GraphID = '00000000-0000-0000-0000-000000000001'"), 'W1B_V5 self-test: whole-graph GraphID-only filter must FAIL targetedConceptFilterRe');
                Assert(!targetedConceptFilterRe.test("[GraphID] = '00000000-0000-0000-0000-000000000001' AND Status = 'Approved'"), 'W1B_V5 self-test: bracketed whole-graph GraphID filter must FAIL targetedConceptFilterRe');
                Assert(targetedConceptFilterRe.test("GraphID = '00000000-0000-0000-0000-000000000001' AND (LOWER(LTRIM(RTRIM([Name]))) IN ('policy'))"), 'W1B_V5 self-test: SQL Server trimmed Name filter must PASS targetedConceptFilterRe');
                Assert(targetedConceptFilterRe.test(`GraphID = '00000000-0000-0000-0000-000000000001' AND (LOWER(BTRIM("Name")) IN ('policy'))`), 'W1B_V5 self-test: PostgreSQL trimmed Name filter must PASS targetedConceptFilterRe');
                const badConceptQueries = observedQueries.filter((q) => q.EntityName === 'MJ: Graph Concepts' && (q.IgnoreMaxRows || !targetedConceptFilterRe.test(q.ExtraFilter)));
                AssertEqual(badConceptQueries.length, 0, `GraphStage must NEVER issue an unfiltered GraphID-only or IgnoreMaxRows query on MJ: Graph Concepts, saw: ${JSON.stringify(badConceptQueries)}`);

                const targetedIdFilterRe = /(?:^|[\s(])(?:"id"|\[id\]|\bid\b)\s*(?:=|in\b)/i;
                const badCatalogQueries = observedQueries.filter((q) => (q.EntityName === 'MJ: Queries' || q.EntityName === 'MJ: Actions') && (q.IgnoreMaxRows || !targetedIdFilterRe.test(q.ExtraFilter)));
                AssertEqual(badCatalogQueries.length, 0, `GraphStage must NEVER issue an unfiltered full-catalog query on MJ: Queries or MJ: Actions, saw: ${JSON.stringify(badCatalogQueries)}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V6: D44 CoverageScore via CanonGraphEngine.ResolveConceptsSemantic on real DB
    {
        Id: `${BUNDLE}.W1B_V6`,
        Name: 'W1B_V6: CanonGraphEngine.ResolveConceptsSemantic computes CoverageScore > 0 for visible match and CoverageScore === 0 with NoMatch for hidden-only match on real DB (D44 zero-leak)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            const previousProvider = CanonGraphEngine.GetSemanticSearchProvider();
            try {
                const s = randomUUID().slice(0, 8);
                const visibleGraph = await CreateFixtureGraph(ctx, cleanups, `${s}-d44-vis`);
                const restrictedAudience = await CreateThrowawayUser(ctx, `${s}-d44-restricted`, cleanups);
                const policyType = await policyConceptTypeID(ctx);
                const visibleConcept = await SeedConcept(ctx, visibleGraph, { Name: `Visible Grace Rule ${s}`, Status: 'Approved', Origin: 'Declared', Description: 'Visible approved Canon policy.', ConceptTypeID: policyType });
                const hiddenDraftConcept = await SeedConcept(ctx, visibleGraph, { Name: `Hidden Draft Rule ${s}`, Status: 'Draft', Origin: 'Declared', Description: 'Unpublished draft policy that must never match or leak coverage.', ConceptTypeID: policyType });
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const deterministicSearchProvider: ISemanticConceptSearchProvider = {
                    SearchConcepts: async (params) => {
                        if (params.QueryText.includes('visible-probe')) return { Ok: true, Hits: [{ ConceptID: visibleConcept.ID, GraphID: visibleGraph.ID, Score: 0.89 }] };
                        if (params.QueryText.includes('hidden-draft-probe')) return { Ok: true, Hits: [{ ConceptID: hiddenDraftConcept.ID, GraphID: visibleGraph.ID, Score: 0.96 }] };
                        return { Ok: true, Hits: [] };
                    },
                };
                CanonGraphEngine.RegisterSemanticSearchProvider(deterministicSearchProvider);

                const visibleRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(`visible-probe-${s}`, ctx.User, ctx.Provider, { GraphNames: [visibleGraph.Name] });
                AssertEqual(visibleRes.Status, 'Matched', `Visible concept must resolve as Matched, got ${JSON.stringify(visibleRes)}`);
                Assert((visibleRes.CoverageScore ?? 0) > 0, `Visible match must produce CoverageScore > 0, got ${String(visibleRes.CoverageScore)}`);
                Assert(visibleRes.Matches.some((m) => UUIDsEqual(m.Node.RecordID, visibleConcept.ID)), 'Visible match must return visibleConcept');

                const hiddenDraftRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(`hidden-draft-probe-${s}`, ctx.User, ctx.Provider, { GraphNames: [visibleGraph.Name] });
                AssertEqual(hiddenDraftRes.Status, 'NoMatch', `Hidden Draft concept must resolve as NoMatch (D44 zero-leak), got ${JSON.stringify(hiddenDraftRes)}`);
                AssertEqual(hiddenDraftRes.Matches.length, 0, 'Hidden Draft concept must return 0 matches');
                AssertEqual(hiddenDraftRes.CoverageScore, 0, `Hidden Draft concept must produce CoverageScore === 0, got ${String(hiddenDraftRes.CoverageScore)}`);

                const audienceHiddenRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(`visible-probe-${s}`, ctx.User, ctx.Provider, { GraphNames: [visibleGraph.Name], AudienceReaders: [restrictedAudience] });
                AssertEqual(audienceHiddenRes.Status, 'NoMatch', `Concept hidden from AudienceReaders must resolve as NoMatch (D44 zero-leak), got ${JSON.stringify(audienceHiddenRes)}`);
                AssertEqual(audienceHiddenRes.Matches.length, 0, 'Audience-hidden concept must return 0 matches');
                AssertEqual(audienceHiddenRes.CoverageScore, 0, `Audience-hidden concept must produce CoverageScore === 0, got ${String(audienceHiddenRes.CoverageScore)}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                CanonGraphEngine.RegisterSemanticSearchProvider(previousProvider);
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_V7: Deterministic test-embedder vector store wiring verification (NOT semantic meaning — Finding 121/168)
    {
        Id: `${BUNDLE}.W1B_V7`,
        Name: 'W1B_V7: Vector store wiring with deterministic test embedder (uses host colocated store when available, otherwise in-memory VectorDBBase fallback; no stub adapter, not semantic meaning) verifies index sync, null concept DocumentText privacy, edit re-sync, Delete() cleanup, durable embed-failure marker, and grounding sync',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            const poisonToken = `W1B_V7_POISON_${randomUUID().slice(0, 8)}`;
            try {
                const s = randomUUID().slice(0, 8);
                const safeTag = s.replace(/[^a-z0-9]/gi, '').toLowerCase();
                const isPg = (ctx.Provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
                const targetClassKey = isPg ? 'PgVectorColocated' : 'SQLServerVectorDatabase';
                const indexName = `w1b_v7_idx_${safeTag}`;
                const rv = RunView.FromMetadataProvider(ctx.Provider);

                // 1. Probe host colocated vector support BEFORE saving any MJ: Vector Indexes row so
                // MJVectorIndexEntityServer's detached createIndexInProvider() never races on fallback (Finding 168).
                const colocatedProbe = await ProbeColocatedVectorSupport(targetClassKey, ctx.Provider, `w1b_v7_probe_${safeTag}`);
                const vectorBackend: 'colocated-native' | 'fallback-in-memory-vector-db' = colocatedProbe.Supported
                    ? 'colocated-native'
                    : 'fallback-in-memory-vector-db';
                const expectedClassKey = colocatedProbe.Supported ? targetClassKey : W1B_V7_VECTOR_DB_CLASS;

                let vectorDBRow: MJVectorDatabaseEntity;
                if (colocatedProbe.Supported) {
                    const dbRes = await rv.RunView<MJVectorDatabaseEntity>(
                        { EntityName: 'MJ: Vector Databases', ExtraFilter: `ClassKey = '${EscapeSQLString(targetClassKey)}'`, ResultType: 'entity_object', MaxRows: 1 },
                        ctx.User,
                    );
                    Assert(dbRes.Success, `RunView MJ: Vector Databases failed: ${dbRes.ErrorMessage}`);
                    vectorDBRow = dbRes.Results[0] ?? (await saveThrowawayEntity<MJVectorDatabaseEntity>(ctx, cleanups, 'MJ: Vector Databases', (e) => { e.Name = `W1B V7 ${targetClassKey} ${s} ${FIXTURE_TAG}`; e.ClassKey = targetClassKey; }));
                } else {
                    // Saved BEFORE vectorIndex so LIFO teardown deletes vectorIndex BEFORE fallbackDB (zero PG FK error!).
                    vectorDBRow = await saveThrowawayEntity<MJVectorDatabaseEntity>(
                        ctx, cleanups, 'MJ: Vector Databases',
                        (e) => { e.Name = `W1B V7 InMemory VectorDB ${s} ${FIXTURE_TAG}`; e.ClassKey = W1B_V7_VECTOR_DB_CLASS; },
                    );
                }

                const [mtRes, mvTemplateRes, promptTemplateRes] = await Promise.all([
                    rv.RunView<Pick<MJAIModelTypeEntity, 'ID'>>({ EntityName: 'MJ: AI Model Types', Fields: ['ID'], ExtraFilter: `Name = 'Embeddings'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIModelVendorEntity, 'VendorID' | 'TypeID'>>({ EntityName: 'MJ: AI Model Vendors', Fields: ['VendorID', 'TypeID'], ExtraFilter: `Type = 'Inference Provider'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIPromptEntity, 'TemplateID' | 'TypeID'>>({ EntityName: 'MJ: AI Prompts', Fields: ['TemplateID', 'TypeID'], ExtraFilter: `Name = 'Canon Embedding'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                ]);
                Assert(mtRes.Success && mtRes.Results.length === 1 && mvTemplateRes.Success && mvTemplateRes.Results.length === 1 && promptTemplateRes.Success && promptTemplateRes.Results.length === 1, 'Embeddings type, model vendor, and Canon Embedding prompt must exist');

                const model = await saveThrowawayEntity<MJAIModelEntity>(ctx, cleanups, 'MJ: AI Models', (e) => { e.Name = `W1B V7 Embed ${s}`; e.AIModelTypeID = mtRes.Results[0].ID; e.IsActive = true; });
                await saveThrowawayEntity<MJAIModelVendorEntity>(ctx, cleanups, 'MJ: AI Model Vendors', (e) => { e.ModelID = model.ID; e.VendorID = mvTemplateRes.Results[0].VendorID; e.TypeID = mvTemplateRes.Results[0].TypeID; e.Priority = 1; e.Status = 'Active'; e.APIName = 'w1b-v7-det'; e.DriverClass = W1B_V7_EMBEDDING_DRIVER; });
                const prompt = await saveThrowawayEntity<MJAIPromptEntity>(ctx, cleanups, 'MJ: AI Prompts', (e) => { e.Name = `W1B V7 Canon Embed ${s}`; e.TemplateID = promptTemplateRes.Results[0].TemplateID; e.TypeID = promptTemplateRes.Results[0].TypeID; e.Status = 'Active'; e.SelectionStrategy = 'Specific'; e.RequireSpecificModels = true; });

                const envKeyName = `AI_VENDOR_API_KEY__${W1B_V7_EMBEDDING_DRIVER}`;
                const vecEnvKeyName = `AI_VENDOR_API_KEY__${W1B_V7_VECTOR_DB_CLASS}`;
                const prevEnvKey = process.env[envKeyName];
                const prevVecEnvKey = process.env[vecEnvKeyName];
                process.env[envKeyName] = 'w1b-v7-local-no-network';
                process.env[vecEnvKeyName] = 'w1b-v7-local-no-network';
                cleanups.push(async () => {
                    if (prevEnvKey === undefined) delete process.env[envKeyName]; else process.env[envKeyName] = prevEnvKey;
                    if (prevVecEnvKey === undefined) delete process.env[vecEnvKeyName]; else process.env[vecEnvKeyName] = prevVecEnvKey;
                });

                await saveThrowawayEntity<MJAIPromptModelEntity>(ctx, cleanups, 'MJ: AI Prompt Models', (e) => { e.PromptID = prompt.ID; e.ModelID = model.ID; e.VendorID = mvTemplateRes.Results[0].VendorID; e.Priority = 10; e.Status = 'Active'; });

                // Set ExternalID = indexName so MJVectorIndexEntityServer adopts the row without spawning a detached CreateIndex race.
                const vectorIndex = await saveThrowawayEntity<MJVectorIndexEntity>(
                    ctx, cleanups, 'MJ: Vector Indexes',
                    (e) => { e.Name = indexName; e.ExternalID = indexName; e.VectorDatabaseID = vectorDBRow.ID; e.EmbeddingModelID = model.ID; e.Dimensions = DEFAULT_TEST_EMBEDDING_DIMENSIONS; },
                    async (e) => { await DeleteEntitiesByFilter(ctx, 'MJ: Entity Record Documents', `VectorIndexID = '${EscapeSQLString(e.ID)}'`); },
                );
                cleanups.push(async () => { InvalidateCanonVectorSyncCache(); await AIEngine.Instance.Config(true, ctx.User, ctx.Provider); });

                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                InvalidateCanonVectorSyncCache();

                const settingOverrides: Record<string, string | number> = {
                    [CANON_VECTOR_SETTING_KEYS.EmbeddingPromptName]: prompt.Name,
                    [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: vectorIndex.ID,
                    [CANON_VECTOR_SETTING_KEYS.PromptConceptMinScore]: 0.35,
                    [CANON_VECTOR_SETTING_KEYS.ConceptMatchMinScore]: 0.50,
                    [CANON_VECTOR_SETTING_KEYS.PromptGroundingMinScore]: 0.01,
                };
                const resolved = await CanonEmbeddingConfigResolver.Resolve(ctx.User, ctx.Provider, settingOverrides);
                Assert(IsCanonEmbeddingConfigResolved(resolved), `[backend=${vectorBackend}] W1B_V7 resolver must resolve on ${expectedClassKey}: ${!IsCanonEmbeddingConfigResolved(resolved) ? `${resolved.Code}: ${resolved.AdminDetail}` : ''}`);
                if (!IsCanonEmbeddingConfigResolved(resolved)) return;
                AssertEqual(resolved.VectorDatabase.ClassKey, expectedClassKey, `[backend=${vectorBackend}] Expected VectorDB ClassKey '${expectedClassKey}', got '${resolved.VectorDatabase.ClassKey}'`);

                const createIdxRes = await resolved.VectorDB.CreateIndex({ id: resolved.IndexName, dimension: DEFAULT_TEST_EMBEDDING_DIMENSIONS, metric: 'cosine' });
                Assert(createIdxRes.success, `[backend=${vectorBackend}] CreateIndex('${resolved.IndexName}') on ${resolved.VectorDatabase.ClassKey} failed: ${createIdxRes.message}`);
                const backendBanner = `[W1B_V7] vectorBackend=${vectorBackend} (target=${targetClassKey}, actualClassKey=${resolved.VectorDatabase.ClassKey}${colocatedProbe.Reason ? `, fallbackReason=${colocatedProbe.Reason}` : ''})`;
                LogStatus(backendBanner);
                console.log(backendBanner);

                const activeVectorDB = resolved.VectorDB;
                const activeIndexName = resolved.IndexName;
                cleanups.push(async () => { await activeVectorDB.DeleteIndex({ id: activeIndexName }); });

                // 2. Zero-shared-token paraphrase fixture ("Dues Grace Period" vs "Arrears Tolerance Interval").
                const seedName = 'Dues Grace Period';
                const seedDesc = 'Sixty calendar days permitted following invoice issuance.';
                const paraphraseName = 'Arrears Tolerance Interval';
                const paraphraseDesc = 'Post-billing forbearance span preceding account suspension.';
                const chunkText = 'Under the Arrears Tolerance Interval, accounts retain active standing during post-billing forbearance.';
                const overlap = SharedNormalizedTokens(`${seedName} ${seedDesc}`, `${paraphraseName} ${paraphraseDesc} ${chunkText}`);
                AssertEqual(overlap.length, 0, `[backend=${vectorBackend}] Paraphrase fixture must have ZERO shared tokens, got: ${JSON.stringify(overlap)}`);

                const fixture = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-realvec`, chunkTexts: [chunkText] });
                for (const roleID of ContentReaderRoleIDs(ctx.Provider)) await GrantGraphPermission(ctx, cleanups, fixture.Graph, { RoleID: roleID });
                const policyType = await policyConceptTypeID(ctx);
                const approvedConcept = await SeedConcept(ctx, fixture.Graph, { Name: seedName, Status: 'Approved', Origin: 'Declared', Description: seedDesc, ConceptTypeID: policyType });

                const embedder = CreateW1BV7DeterministicEmbedder();
                const chunkVector = embedder.EmbedTextSync(chunkText);
                const chunkUpsert = await resolved.VectorDB.CreateRecords([{ id: fixture.Chunks[0].VectorRecordID!, values: chunkVector, metadata: { Entity: 'MJ: Content Item Chunks', RecordID: fixture.Chunks[0].ID } }], resolved.IndexName, resolved.ProviderConfig);
                Assert(chunkUpsert.success, `[backend=${vectorBackend}] Chunk vector upsert failed: ${chunkUpsert.message}`);

                // 3. Run GraphStage with ZERO stub adapter -> pre-existing Approved concept auto-indexed & retrieved with ZERO shared tokens.
                let matcherOfferedIDs: string[] = [];
                const resolutionModel: IConceptResolutionModel = {
                    ResolveConcept: async (req) => {
                        matcherOfferedIDs = req.OfferedNeighbors.map((n) => n.ConceptID);
                        const matched = req.OfferedNeighbors.find((n) => UUIDsEqual(n.ConceptID, approvedConcept.ID));
                        if (matched && req.Candidate.Name === paraphraseName) {
                            return { RawPayload: { decision: 'same', matchedConceptId: matched.ConceptID, confidence: 0.94, reason: 'Zero-token paraphrase match' }, CostUSD: 0.001, PromptRunID: null };
                        }
                        return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' }, CostUSD: 0.001, PromptRunID: null };
                    },
                };
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async () => ({ Concepts: [ModelConcept(paraphraseName, { Description: paraphraseDesc })], Edges: [ModelSourcedFromSection(paraphraseName)], ModelResolved: true, CostUSD: 0.002 }),
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' }, {
                        CanonVectorAdapter: undefined,
                        RequireCanonEmbeddingConfig: true,
                        GraphOverlayStore: new EntityGraphOverlayStore(),
                        ModelExtractor: extractor,
                        ConceptResolutionModel: resolutionModel,
                        ...settingOverrides,
                    }),
                );
                AssertEqual(outcome.Status, 'Complete', `[backend=${vectorBackend}] GraphStage must complete: ${outcome.Message ?? ''}`);
                Assert(matcherOfferedIDs.some((id) => UUIDsEqual(id, approvedConcept.ID)), `[backend=${vectorBackend}] Zero-token paraphrase must retrieve '${approvedConcept.ID}' from real vector index`);
                AssertEqual((await ReadGraphConcepts(ctx, fixture.Graph.ID)).length, 1, `[backend=${vectorBackend}] Zero duplicate concepts may be created`);
                Assert((await ReadGraphEdges(ctx, fixture.Graph.ID)).some((e) => e.EdgeType === 'SourcedFrom' && UUIDsEqual(e.SourceRecordID, approvedConcept.ID) && UUIDsEqual(e.TargetRecordID, fixture.Chunks[0].ID)), `[backend=${vectorBackend}] SourcedFrom edge must attach to pre-existing Approved concept`);

                const steadyRes = await EnsureCanonConceptsIndexedForGraph(fixture.Graph.ID, resolved, ctx.User, ctx.Provider, undefined, { Force: true });
                AssertEqual(steadyRes.SyncedCount, 0, `[backend=${vectorBackend}] Steady-state sync must return 0 rows`);

                // 4. Edit description -> stale detected & re-synced.
                const conceptsDoc = await ResolveCanonConceptsEntityDocument(ctx.User, ctx.Provider);
                Assert(conceptsDoc != null, 'Canon Graph Concepts Entity Document must exist');
                const erdFilter = `EntityDocumentID = '${EscapeSQLString(conceptsDoc!.ID)}' AND VectorIndexID = '${EscapeSQLString(vectorIndex.ID)}' AND LOWER(RecordID) = '${EscapeSQLString(approvedConcept.ID.toLowerCase())}'`;
                const erdBefore = await rv.RunView<Pick<MJEntityRecordDocumentEntity, 'DocumentText' | 'VectorJSON'>>({ EntityName: 'MJ: Entity Record Documents', Fields: ['DocumentText', 'VectorJSON'], ExtraFilter: erdFilter, ResultType: 'simple', MaxRows: 1 }, ctx.User);
                Assert(erdBefore.Success && erdBefore.Results.length === 1, 'Initial ERD row must exist');
                AssertEqual(erdBefore.Results[0].DocumentText, null, `[backend=${vectorBackend}] Canon Graph Concepts ERD DocumentText must be null (Finding 147 privacy)`);

                const updatedDesc = `Ninety calendar days permitted following updated invoice rule ${s}.`;
                await new Promise((r) => setTimeout(r, 30));
                approvedConcept.Description = updatedDesc;
                Assert(await approvedConcept.Save(), `Failed updating concept description: ${approvedConcept.LatestResult?.CompleteMessage}`);
                const editSyncRes = await EnsureCanonConceptsIndexedForGraph(fixture.Graph.ID, resolved, ctx.User, ctx.Provider, undefined, { Force: true });
                AssertEqual(editSyncRes.SyncedCount, 1, `[backend=${vectorBackend}] Edited concept must be re-synced`);
                const erdAfter = await rv.RunView<Pick<MJEntityRecordDocumentEntity, 'DocumentText' | 'VectorJSON'>>({ EntityName: 'MJ: Entity Record Documents', Fields: ['DocumentText', 'VectorJSON'], ExtraFilter: erdFilter, ResultType: 'simple', MaxRows: 1 }, ctx.User);
                Assert(erdAfter.Success && erdAfter.Results.length === 1 && erdAfter.Results[0].DocumentText === null && erdAfter.Results[0].VectorJSON !== erdBefore.Results[0].VectorJSON, `[backend=${vectorBackend}] Edited concept ERD must keep DocumentText = null (Finding 147) and update VectorJSON`);

                // 5. Finding 121: 1 bad/unembeddable concept writes durable ERD marker (zero retry after restart) & does NOT block healthy sibling + concept Delete() cleans up!
                CanonW1BV7DeterministicEmbeddings.FailOnSubstrings.add(poisonToken);
                const poisonConcept = await SeedConcept(ctx, fixture.Graph, { Name: `Unembeddable Poison Concept ${s}`, Status: 'Proposed', Origin: 'Inferred', Description: `Triggers embed failure ${poisonToken}`, ConceptTypeID: policyType });
                const healthySibling = await SeedConcept(ctx, fixture.Graph, { Name: `Healthy Sibling Concept ${s}`, Status: 'Proposed', Origin: 'Inferred', Description: 'Standard governance policy for healthy sync.', ConceptTypeID: policyType });

                const resilientRes = await EnsureCanonConceptsIndexedForGraph(fixture.Graph.ID, resolved, ctx.User, ctx.Provider, undefined, { Force: true });
                AssertEqual(resilientRes.SyncedCount, 1, `[backend=${vectorBackend}] Healthy sibling must still sync when 1 bad concept fails`);
                AssertEqual(resilientRes.FailedCount, 1, `[backend=${vectorBackend}] Exactly 1 bad concept must be recorded as failed`);
                const poisonERD = await rv.RunView<Pick<MJEntityRecordDocumentEntity, 'VectorID' | 'VectorJSON' | 'DocumentText'>>(
                    { EntityName: 'MJ: Entity Record Documents', Fields: ['VectorID', 'VectorJSON', 'DocumentText'], ExtraFilter: `EntityDocumentID = '${EscapeSQLString(conceptsDoc!.ID)}' AND VectorIndexID = '${EscapeSQLString(vectorIndex.ID)}' AND LOWER(RecordID) = '${EscapeSQLString(poisonConcept.ID.toLowerCase())}'`, ResultType: 'simple', MaxRows: 1, BypassCache: true },
                    ctx.User,
                );
                Assert(poisonERD.Success && poisonERD.Results.length === 1 && poisonERD.Results[0].VectorJSON === null && poisonERD.Results[0].DocumentText === null && (poisonERD.Results[0].VectorID ?? '').startsWith(EMBED_FAILED_VECTOR_ID_PREFIX), `[backend=${vectorBackend}] Failed concept must persist durable ERD marker with null VectorJSON & DocumentText`);
                ResetCanonConceptEmbedFailureCooldownForTests();
                const restartRes = await EnsureCanonConceptsIndexedForGraph(fixture.Graph.ID, resolved, ctx.User, ctx.Provider, undefined, { Force: true });
                AssertEqual(restartRes.SyncedCount, 0, `[backend=${vectorBackend}] Durable ERD marker must prevent retry after restart`);
                AssertEqual(restartRes.FailedCount, 0, `[backend=${vectorBackend}] Durable ERD marker must prevent re-failing after restart`);

                const siblingVectorID = BuildEntityDocumentVectorID(conceptsDoc!.ID, healthySibling.ID, conceptsDoc!.VectorIdStrategy);
                const siblingBeforeVecs = await FetchStoredVectors(resolved.VectorDB, resolved.IndexName, [siblingVectorID], resolved.ProviderConfig);
                Assert(siblingBeforeVecs.has(siblingVectorID), `[backend=${vectorBackend}] Healthy sibling vector must exist before Delete()`);

                // Wire delete hook with W1B_V7's resolved config so MJGraphConceptEntityServer.Delete() exercises DeleteCanonConceptVector end-to-end.
                const globalStore = GetGlobalObjectStore();
                Assert(globalStore != null, `[backend=${vectorBackend}] Global object store must be available`);
                globalStore![GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY] = async (conceptID: string, graphID: string, user: UserInfo, provider: IMetadataProvider) => {
                    await DeleteCanonConceptVector(conceptID, graphID, user, provider, resolved);
                };
                Assert(await healthySibling.Delete(), `[backend=${vectorBackend}] Deleting Proposed sibling concept must succeed: ${healthySibling.LatestResult?.CompleteMessage}`);
                const siblingAfterVecs = await FetchStoredVectors(resolved.VectorDB, resolved.IndexName, [siblingVectorID], resolved.ProviderConfig);
                AssertEqual(siblingAfterVecs.size, 0, `[backend=${vectorBackend}] Deleting concept must remove its vector from index '${resolved.IndexName}'`);
                const siblingAfterERD = await rv.RunView<Pick<MJEntityRecordDocumentEntity, 'ID'>>(
                    { EntityName: 'MJ: Entity Record Documents', Fields: ['ID'], ExtraFilter: `EntityDocumentID = '${EscapeSQLString(conceptsDoc!.ID)}' AND VectorIndexID = '${EscapeSQLString(vectorIndex.ID)}' AND LOWER(RecordID) = '${EscapeSQLString(healthySibling.ID.toLowerCase())}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                Assert(siblingAfterERD.Success && siblingAfterERD.Results.length === 0, `[backend=${vectorBackend}] Deleting concept must remove its MJ: Entity Record Documents row`);

                // 6. Empty grounding index warning (finding 122) + real grounding sync & query hit.
                const groundingDocs = await ResolveCanonGroundingEntityDocuments('schema-and-queries', ctx.User, ctx.Provider);
                const entityGroundingDoc = groundingDocs.find((d) => d.EntityName === 'MJ: Entities');
                Assert(entityGroundingDoc != null, 'Canon Grounding — Entities Entity Document must exist');
                const warnings: string[] = [];
                const emptyGroundingRes = await QueryGroundingCandidatesByVector({ Vector: chunkVector, GroundingMode: 'schema-and-queries', TopK: 5, OverfetchFactor: 2, MinScore: 0.01, Config: resolved, GroundingDocuments: [entityGroundingDoc!], ContextUser: ctx.User, Provider: ctx.Provider, LogWarning: (m) => warnings.push(m) });
                AssertEqual(emptyGroundingRes.IndexEmpty, true, `[backend=${vectorBackend}] Empty grounding index MUST report IndexEmpty === true`);
                Assert(Boolean(emptyGroundingRes.WarningMessage) && warnings.length >= 1, `[backend=${vectorBackend}] Empty grounding index MUST emit warning`);

                const groundSyncRes = await EnsureCanonGroundingTargetsIndexed('schema-and-queries', resolved, ctx.User, ctx.Provider, undefined, { EntityDocumentNames: [entityGroundingDoc!.Name], MaxRecordsPerDocument: 5 });
                Assert(groundSyncRes.SyncedCount >= 1, `[backend=${vectorBackend}] Grounding sync must index >= 1 row`);
                const syncedGroundRes = await rv.RunView<Pick<MJEntityRecordDocumentEntity, 'DocumentText'>>({ EntityName: 'MJ: Entity Record Documents', Fields: ['DocumentText'], ExtraFilter: `EntityDocumentID = '${EscapeSQLString(entityGroundingDoc!.ID)}' AND VectorIndexID = '${EscapeSQLString(vectorIndex.ID)}'`, ResultType: 'simple', MaxRows: 1 }, ctx.User);
                Assert(syncedGroundRes.Success && syncedGroundRes.Results.length === 1, 'Synced grounding ERD row must exist');
                const populatedGroundingRes = await QueryGroundingCandidatesByVector({ Vector: embedder.EmbedTextSync(syncedGroundRes.Results[0].DocumentText ?? ''), GroundingMode: 'schema-and-queries', TopK: 5, OverfetchFactor: 2, MinScore: 0.01, Config: resolved, GroundingDocuments: [entityGroundingDoc!], ContextUser: ctx.User, Provider: ctx.Provider });
                Assert(populatedGroundingRes.Selected.length >= 1 && populatedGroundingRes.IndexEmpty !== true, `[backend=${vectorBackend}] Populated grounding index must return hits without IndexEmpty warning`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                CanonW1BV7DeterministicEmbeddings.FailOnSubstrings.delete(poisonToken);
                RegisterCanonGraphConceptVectorSyncHook();
                await RunCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave1bVectorChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
