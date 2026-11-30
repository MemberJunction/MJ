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
 *   - `canon-wave1b-extraction.W1B_V4`: Matcher verdicts + Rejected suppression (`Status='Rejected'`
 *     proposal row) + `proposedSynonym` in edge `Attributes` + idempotent re-run.
 *   - `canon-wave1b-extraction.W1B_V5`: Zero whole-graph load — `GraphStage` over a 12-concept
 *     graph issues zero unfiltered `GraphID`-only / `IgnoreMaxRows` queries against
 *     `MJ: Graph Concepts`, `MJ: Queries`, or `MJ: Actions`.
 *   - `canon-wave1b-extraction.W1B_V6`: D44 `CoverageScore` via `CanonGraphEngine.ResolveConceptsSemantic`
 *     on real DB: `CoverageScore > 0` for visible match, `CoverageScore === 0` and `NoMatch` for
 *     hidden-only match (zero leak).
 */

import { randomUUID } from 'node:crypto';
import { IMetadataProvider, IRunViewProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    MJAIAgentEntity,
    MJAIAgentLearningCycleEntity,
    MJAIAgentLearningCycleProposalEntity,
    MJGraphConceptTypeEntity,
    MJUserNotificationEntity,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import {
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    IGraphModelExtractor,
} from '@memberjunction/content-pipeline-base';
import {
    CANON_EMBEDDING_NOTIFICATION_TYPE_NAME,
    CANON_VECTOR_SETTING_KEYS,
    CanonEmbeddingConfigResolver,
    ContentReaderRoleIDs,
    EntityGraphOverlayStore,
    GRAPH_STAGE,
    GraphStage,
    IsCanonEmbeddingConfigResolved,
    PROPOSED_SYNONYM_ATTRIBUTE_KEY,
    RenderConceptEmbeddingText,
    ResetCanonAdminNoticeThrottleForTests,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext,
    BuildWorkingRecord,
    CANON_WAVE1B_BUNDLE,
    type CleanupFn,
    CreateDbFixture,
    CreateFixtureGraph,
    CreateThrowawayUser,
    DeleteEntitiesByFilter,
    DeleteRecordChangesForRecord,
    FIXTURE_TAG,
    GrantGraphPermission,
    ModelConcept,
    ModelSourcedFromSection,
    ReadGraphConcepts,
    ReadGraphEdges,
    RunCleanups,
    SeedConcept,
    SeedSourcedFrom,
    SnapshotConcept,
} from './canon-wave1b-extraction.fixtures';
import {
    BuildDeterministicDbVectorAdapter,
    DeterministicHashEmbedding,
} from './canon-wave1b-extraction-vector-adapter';

const BUNDLE = CANON_WAVE1B_BUNDLE;

async function policyConceptTypeID(ctx: IntegrationCheckContext): Promise<string> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJGraphConceptTypeEntity, 'ID'>>(
        { EntityName: 'MJ: Graph Concept Types', Fields: ['ID'], ExtraFilter: `Name = 'Policy'`, ResultType: 'simple', MaxRows: 1 },
        ctx.User,
    );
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
                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-d64`,
                    chunkTexts: ['D64 unconfigured embedding test section.'],
                });
                cleanups.push(async () => {
                    await DeleteEntitiesByFilter(
                        ctx,
                        'MJ: User Notifications',
                        `ResourceRecordID = '${EscapeSQLString(fixture.Graph.ID)}'`,
                    );
                });

                // On hosts where Canon embedding happens to be configured, override vectorIndexId to a missing GUID so D64 triggers deterministically.
                const probe = await CanonEmbeddingConfigResolver.Resolve(ctx.User, ctx.Provider);
                const unconfiguredOverride = IsCanonEmbeddingConfigResolved(probe)
                    ? { [CANON_VECTOR_SETTING_KEYS.VectorIndexID]: randomUUID() }
                    : {};

                let extractorCalls = 0;
                const guardExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async () => {
                        extractorCalls++;
                        return { Concepts: [ModelConcept(`Should Not Persist ${s}`)], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                    },
                };

                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const outcome = await stage.Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(
                        ctx,
                        { EnableGraphOverlay: true, GraphID: fixture.Graph.ID },
                        {
                            CanonVectorAdapter: undefined,
                            RequireCanonEmbeddingConfig: true,
                            ModelExtractor: guardExtractor,
                            [CANON_VECTOR_SETTING_KEYS.AdminNoticeCooldownMinutes]: 0,
                            ...unconfiguredOverride,
                        },
                    ),
                );

                AssertEqual(outcome.Status, 'Failed', `Unconfigured Canon embedding must return Failed (Outcome.Fatal), got ${outcome.Status}: ${outcome.Message ?? ''}`);
                const msg = (outcome.Message ?? '').toLowerCase();
                Assert(
                    msg.includes('canon') && (msg.includes('embedding') || msg.includes('vector') || msg.includes('configured')),
                    `Outcome message must explain unconfigured Canon embedding clearly, got '${outcome.Message ?? ''}'`,
                );
                AssertEqual(extractorCalls, 0, 'Unconfigured Canon embedding must make ZERO extraction LLM calls');
                AssertEqual((await ReadGraphConcepts(ctx, fixture.Graph.ID)).length, 0, 'Zero concepts may be written on D64 stop');
                AssertEqual((await ReadGraphEdges(ctx, fixture.Graph.ID)).length, 0, 'Zero edges may be written on D64 stop');

                const notifRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJUserNotificationEntity>(
                    {
                        EntityName: 'MJ: User Notifications',
                        ExtraFilter: `ResourceRecordID = '${EscapeSQLString(fixture.Graph.ID)}' AND NotificationType = '${EscapeSQLString(CANON_EMBEDDING_NOTIFICATION_TYPE_NAME)}'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(notifRes.Success, `RunView MJ: User Notifications failed: ${notifRes.ErrorMessage}`);
                Assert(
                    notifRes.Results.length >= 1,
                    `Expected at least one '${CANON_EMBEDDING_NOTIFICATION_TYPE_NAME}' notification row for an Administrator, got ${notifRes.Results.length}`,
                );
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
                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-inrun`,
                    chunkTexts: [chunk1Text, chunk2Text],
                });

                const embedder = new DeterministicHashEmbedding();
                const preStoredChunks = new Map<string, number[]>([
                    [fixture.Chunks[0].VectorRecordID!, embedder.EmbedTextSync(chunk1Text)],
                    [fixture.Chunks[1].VectorRecordID!, embedder.EmbedTextSync(chunk2Text)],
                ]);

                const store = new EntityGraphOverlayStore();
                const harness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: false,
                    ChunkVectors: preStoredChunks,
                    SettingsOverrides: { PromptConceptMinScore: 0.35, ConceptMatchMinScore: 0.50 },
                });

                const sec1ConceptName = `Dues Grace Period ${s}`;
                const sec2ConceptName = `Annual Renewal Notice ${s}`;
                let offeredToSection2: string[] = [];

                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                        if (req.Section.Sequence === 0) {
                            return {
                                Concepts: [ModelConcept(sec1ConceptName, { Description: 'Dues grace period for lapsed members.' })],
                                Edges: [ModelSourcedFromSection(sec1ConceptName)],
                                ModelResolved: true,
                                CostUSD: 0.002,
                            };
                        }
                        offeredToSection2 = req.ExistingConcepts.map((c) => c.Name);
                        return {
                            Concepts: [ModelConcept(sec2ConceptName, { Description: 'Notice dispatched prior to renewal.' })],
                            Edges: [ModelSourcedFromSection(sec2ConceptName)],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const outcome = await stage.Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(
                        ctx,
                        { EnableGraphOverlay: true, GraphID: fixture.Graph.ID },
                        { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor },
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage should complete: ${outcome.Message ?? ''}`);
                AssertEqual(harness.FetchCalls.length, 1, 'Stored chunk vectors must be batch-fetched once per item');
                AssertEqual(harness.FetchCalls[0].length, 2, 'Both chunk vector record IDs must be requested in one batch');
                Assert(
                    !harness.EmbeddedTexts.includes(chunk1Text) && !harness.EmbeddedTexts.includes(chunk2Text),
                    `Chunks must never be re-embedded; embedded texts: ${JSON.stringify(harness.EmbeddedTexts)}`,
                );
                AssertEqual(harness.SyncedConceptIDs.length, 2, 'Both newly created concepts must sync into the vector index');
                Assert(
                    offeredToSection2.includes(sec1ConceptName),
                    `Section 1 concept '${sec1ConceptName}' must be visible to section 2 via InRunConceptVectors, got ${JSON.stringify(offeredToSection2)}`,
                );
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

                const fixtureA = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-va`,
                    chunkTexts: [`${secretName}: ${secretText}`],
                });
                const fixtureB = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-vb`,
                    graph: fixtureA.Graph,
                    chunkTexts: [`Dues Grace Period rules for Source B ${s}.`],
                });

                const policyType = await policyConceptTypeID(ctx);
                const conceptA = await SeedConcept(ctx, fixtureA.Graph, {
                    Name: secretName,
                    Status: 'Proposed',
                    Origin: 'Inferred',
                    Description: secretText,
                    ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixtureA.Graph, conceptA.ID, fixtureA.Chunks[0].ID);

                const conceptB = await SeedConcept(ctx, fixtureA.Graph, {
                    Name: visibleName,
                    Status: 'Proposed',
                    Origin: 'Inferred',
                    Description: visibleText,
                    ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixtureA.Graph, conceptB.ID, fixtureB.Chunks[0].ID);

                const embedder = new DeterministicHashEmbedding();
                const chunkBVec = embedder.EmbedTextSync(fixtureB.Chunks[0].Text ?? '');
                const store = new EntityGraphOverlayStore();
                const harness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: false,
                    ChunkVectors: new Map([[fixtureB.Chunks[0].VectorRecordID!, chunkBVec]]),
                    // Force Source A's hidden concept to score 0.96 (higher than Source B's visible concept at 0.88).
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
                            Concepts: [
                                ModelConcept(childAttemptName, { ParentConceptName: secretName }),
                                ModelConcept(paraphraseCandidate, { Description: 'Paraphrase triggering concept matcher.' }),
                            ],
                            Edges: [ModelSourcedFromSection(paraphraseCandidate)],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixtureB, []),
                    BuildLiveStageContext(
                        ctx,
                        { EnableGraphOverlay: true, GraphID: fixtureA.Graph.ID },
                        { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor },
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage over Source B must complete: ${outcome.Message ?? ''}`);
                AssertEqual(offeredToExtraction.length, 1, 'One extraction prompt call expected');
                Assert(offeredToExtraction[0].includes(visibleName), 'Control: Source B visible concept must be offered');
                Assert(!offeredToExtraction[0].includes(secretName) && !offeredToExtraction[0].includes(secretText), 'Source A 0.96 concept must NOT leak into extraction prompt');

                // Matcher must have run against visibleConceptB (control) and NEVER received secretConceptA.
                Assert(harness.MatcherRequests.length >= 1, 'Matcher must have been invoked for Source B new concepts');
                for (const mReq of harness.MatcherRequests) {
                    const serializedNeighbors = JSON.stringify(mReq.OfferedNeighbors);
                    const offeredIDs = new UUIDSet(mReq.OfferedNeighbors.map((n) => n.ConceptID));
                    Assert(
                        !serializedNeighbors.includes(secretName) && !serializedNeighbors.includes(secretText) && !offeredIDs.Has(conceptA.ID),
                        `Source A 0.96 concept must NOT leak into matcher prompt: ${serializedNeighbors}`,
                    );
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

    // W1B_V4: Matcher verdicts + Rejected suppression + proposedSynonym + idempotent re-run
    {
        Id: `${BUNDLE}.W1B_V4`,
        Name: 'W1B_V4: Matcher same verdict on Approved concept writes edges-only with proposedSynonym in Attributes, Rejected proposal suppresses all writes, and two runs leave identical concept rows',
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

                // Grant Read on the graph to every content reader role so the Approved concept is offered/matchable.
                for (const roleID of ContentReaderRoleIDs(ctx.Provider)) {
                    await GrantGraphPermission(ctx, cleanups, fixture.Graph, { RoleID: roleID });
                }

                const policyType = await policyConceptTypeID(ctx);
                const approvedName = `Dues Grace Period ${s}`;
                const approvedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: approvedName,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Official 60-day dues grace period.',
                    Specification: '60 calendar days after invoice date.',
                    Synonyms: ['DGP'],
                    ConceptTypeID: policyType,
                });

                const rejectedName = `Rejected Penalty Rule ${s}`;
                const rejectedConcept = await SeedConcept(ctx, fixture.Graph, {
                    Name: rejectedName,
                    Status: 'Proposed',
                    Origin: 'Inferred',
                    Description: 'Previously rejected penalty concept.',
                    ConceptTypeID: policyType,
                });
                await SeedSourcedFrom(ctx, fixture.Graph, rejectedConcept.ID, fixture.Chunks[0].ID);

                // Seed a throwaway learning cycle + Status = 'Rejected' MJ: AI Agent Learning Cycle Proposals row pointing to rejectedConcept.
                const agentRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJAIAgentEntity, 'ID'>>(
                    { EntityName: 'MJ: AI Agents', Fields: ['ID'], ResultType: 'simple', MaxRows: 1 },
                    ctx.User,
                );
                Assert(agentRes.Success && agentRes.Results.length === 1, 'At least one seeded MJ: AI Agents row is required');
                const cycle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
                    'MJ: AI Agent Learning Cycles',
                    ctx.User,
                );
                cycle.NewRecord();
                cycle.AgentID = agentRes.Results[0].ID;
                cycle.Status = 'Complete';
                cycle.CycleType = 'Mixed';
                cycle.AgentSummary = `W1B_V4 throwaway cycle ${s}`;
                Assert(await cycle.Save(), `Failed saving throwaway learning cycle: ${cycle.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForRecord(ctx, 'MJ: AI Agent Learning Cycles', cycle.ID);
                    await cycle.Delete();
                });

                const proposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    'MJ: AI Agent Learning Cycle Proposals',
                    ctx.User,
                );
                proposal.NewRecord();
                proposal.LearningCycleID = cycle.ID;
                proposal.ProposalType = 'Create Canon Concept';
                proposal.SamplerStrategy = 'Taxonomy Import';
                proposal.Title = `W1B Rejected Proposal ${s} ${FIXTURE_TAG}`;
                proposal.Claim = `Reject ${rejectedName}`;
                proposal.ProposedPayload = JSON.stringify({ conceptId: rejectedConcept.ID });
                proposal.ClaimHash = `w1b-rej-${s}`;
                proposal.ProblemKey = `w1b-rej-pk-${s}`;
                proposal.Rationale = 'Integration test rejection suppression';
                proposal.SourceTrustCeiling = 'Verified Active';
                proposal.Status = 'Rejected';
                proposal.AppliedGraphConceptID = rejectedConcept.ID;
                Assert(await proposal.Save(), `Failed saving Rejected proposal: ${proposal.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForRecord(ctx, 'MJ: AI Agent Learning Cycle Proposals', proposal.ID);
                    await proposal.Delete();
                });

                const approvedSnapshotBefore = JSON.stringify(SnapshotConcept(approvedConcept));
                const embedder = new DeterministicHashEmbedding();
                const chunk1Vec = embedder.EmbedTextSync(fixture.Chunks[1].Text ?? '');
                const store = new EntityGraphOverlayStore();

                const paraphraseName = `Late Payment Suspension Window ${s}`;
                const rejectedVariantName = `Penalty Rejection Variant ${s}`;

                const makeHarness = () =>
                    BuildDeterministicDbVectorAdapter(ctx, store, {
                        AutoIndexGraphConcepts: false,
                        ChunkVectors: new Map([
                            [fixture.Chunks[0].VectorRecordID!, embedder.EmbedTextSync(fixture.Chunks[0].Text ?? '')],
                            [fixture.Chunks[1].VectorRecordID!, chunk1Vec],
                        ]),
                        ConceptVectors: [
                            { GraphID: fixture.Graph.ID, ConceptID: approvedConcept.ID, Vector: embedder.EmbedTextSync(RenderConceptEmbeddingText({ Name: approvedName, ConceptType: 'Policy', Description: approvedConcept.Description })), ForcedScore: 0.93 },
                            { GraphID: fixture.Graph.ID, ConceptID: rejectedConcept.ID, Vector: chunk1Vec, ForcedScore: 0.91 },
                        ],
                        SettingsOverrides: { PromptConceptMinScore: 0.35, ConceptMatchMinScore: 0.50 },
                        ResolveConceptVerdict: (req) => {
                            if (req.Candidate.Name === paraphraseName) {
                                return {
                                    RawPayload: {
                                        decision: 'same',
                                        matchedConceptId: approvedConcept.ID,
                                        confidence: 0.95,
                                        reason: 'Same policy under alternate surface name',
                                    },
                                    CostUSD: 0.001,
                                    PromptRunID: null,
                                };
                            }
                            if (req.Candidate.Name === rejectedVariantName) {
                                return {
                                    RawPayload: {
                                        decision: 'same',
                                        matchedConceptId: rejectedConcept.ID,
                                        confidence: 0.92,
                                        reason: 'Matches a previously rejected concept',
                                    },
                                    CostUSD: 0.001,
                                    PromptRunID: null,
                                };
                            }
                            return {
                                RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' },
                                CostUSD: 0.001,
                                PromptRunID: null,
                            };
                        },
                    });

                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req) => {
                        if (req.Section.Sequence === 0) {
                            return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                        }
                        return {
                            Concepts: [
                                ModelConcept(paraphraseName, { Description: 'Paraphrased grace window.' }),
                                ModelConcept(rejectedVariantName, { Description: 'Re-extracted rejected penalty.' }),
                            ],
                            Edges: [
                                ModelSourcedFromSection(paraphraseName),
                                ModelSourcedFromSection(rejectedVariantName),
                            ],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const overlay = { EnableGraphOverlay: true, GraphID: fixture.Graph.ID };

                // Run 1
                const run1 = await stage.Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, overlay, { GraphOverlayStore: store, CanonVectorAdapter: makeHarness().Adapter, ModelExtractor: extractor }),
                );
                AssertEqual(run1.Status, 'Complete', `Run 1 must complete: ${run1.Message ?? ''}`);

                const conceptsAfterRun1 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(conceptsAfterRun1.length, 2, `Neither Approved 'same' nor Rejected 'same' may create new concept rows, got ${JSON.stringify(conceptsAfterRun1.map((c) => c.Name))}`);
                const approvedNow = conceptsAfterRun1.find((c) => UUIDsEqual(c.ID, approvedConcept.ID));
                Assert(approvedNow != null, 'Approved concept must still exist');
                AssertEqual(JSON.stringify(SnapshotConcept(approvedNow!)), approvedSnapshotBefore, 'Approved concept row must remain byte-for-byte unchanged');

                const edgesAfterRun1 = await ReadGraphEdges(ctx, fixture.Graph.ID);
                const approvedChunk1Edge = edgesAfterRun1.find(
                    (e) =>
                        e.EdgeType === 'SourcedFrom' &&
                        UUIDsEqual(e.SourceRecordID, approvedConcept.ID) &&
                        UUIDsEqual(e.TargetRecordID, fixture.Chunks[1].ID),
                );
                Assert(approvedChunk1Edge != null, 'Approved same match must write SourcedFrom edge to existing Approved concept');
                const edgeAttrs = approvedChunk1Edge!.Attributes ? SafeJSONParse<Record<string, string>>(approvedChunk1Edge!.Attributes) : null;
                AssertEqual(
                    edgeAttrs?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY],
                    paraphraseName,
                    `SourcedFrom edge Attributes must record '${PROPOSED_SYNONYM_ATTRIBUTE_KEY}' = '${paraphraseName}', got ${approvedChunk1Edge!.Attributes ?? 'null'}`,
                );

                const rejectedChunk1Edges = edgesAfterRun1.filter(
                    (e) => UUIDsEqual(e.SourceRecordID, rejectedConcept.ID) && UUIDsEqual(e.TargetRecordID, fixture.Chunks[1].ID),
                );
                AssertEqual(rejectedChunk1Edges.length, 0, 'Rejected concept match must write ZERO edges');

                // Run 2 (remove hashes so section re-runs) — idempotent!
                const snapshotConceptsRun1 = JSON.stringify(
                    conceptsAfterRun1.map(SnapshotConcept).sort((a, b) => a.ID.localeCompare(b.ID)),
                );
                const edgeCountRun1 = edgesAfterRun1.length;
                await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(fixture.Item.ID)}' AND Name LIKE 'GraphHash:%'`);

                const run2 = await stage.Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(ctx, overlay, { GraphOverlayStore: store, CanonVectorAdapter: makeHarness().Adapter, ModelExtractor: extractor }),
                );
                AssertEqual(run2.Status, 'Complete', `Run 2 must complete: ${run2.Message ?? ''}`);
                const conceptsAfterRun2 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                const snapshotConceptsRun2 = JSON.stringify(
                    conceptsAfterRun2.map(SnapshotConcept).sort((a, b) => a.ID.localeCompare(b.ID)),
                );
                AssertEqual(snapshotConceptsRun2, snapshotConceptsRun1, 'Two runs must leave identical concept rows');
                AssertEqual((await ReadGraphEdges(ctx, fixture.Graph.ID)).length, edgeCountRun1, 'Two runs must not duplicate edges');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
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
                    sourceConfiguration: { GraphOverlay: { EnableGraphOverlay: true, GroundingMode: 'full-canon' } },
                });

                const policyType = await policyConceptTypeID(ctx);
                const seededIDs: string[] = [];
                for (let i = 0; i < 12; i++) {
                    const c = await SeedConcept(ctx, fixture.Graph, {
                        Name: `Populated Concept ${i} ${s}`,
                        Status: 'Proposed',
                        Origin: 'Inferred',
                        Description: `Seeded concept number ${i}.`,
                        ConceptTypeID: policyType,
                    });
                    seededIDs.push(c.ID);
                }

                // Spy on every RunView call made during GraphStage.Run.
                const observedQueries: Array<{ EntityName: string; ExtraFilter: string; IgnoreMaxRows: boolean }> = [];
                const formatFilter = (filter: RunViewParams['ExtraFilter']): string => {
                    if (typeof filter === 'string') return filter;
                    if (!filter) return '';
                    return JSON.stringify(filter);
                };
                const baseRunViewProvider = ctx.Provider as IMetadataProvider & IRunViewProvider;
                const spyingProvider = Object.create(baseRunViewProvider) as IMetadataProvider & IRunViewProvider;
                spyingProvider.RunView = async <T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> => {
                    observedQueries.push({
                        EntityName: params.EntityName ?? '',
                        ExtraFilter: formatFilter(params.ExtraFilter),
                        IgnoreMaxRows: params.IgnoreMaxRows === true,
                    });
                    return baseRunViewProvider.RunView<T>(params, contextUser);
                };
                spyingProvider.RunViews = async (paramsList: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult[]> => {
                    for (const params of paramsList) {
                        observedQueries.push({
                            EntityName: params.EntityName ?? '',
                            ExtraFilter: formatFilter(params.ExtraFilter),
                            IgnoreMaxRows: params.IgnoreMaxRows === true,
                        });
                    }
                    return baseRunViewProvider.RunViews(paramsList, contextUser);
                };

                const embedder = new DeterministicHashEmbedding();
                const chunkVec = embedder.EmbedTextSync(fixture.Chunks[0].Text ?? '');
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
                    ExtractSection: async () => ({
                        Concepts: [ModelConcept(`Targeted Concept ${s}`)],
                        Edges: [ModelSourcedFromSection(`Targeted Concept ${s}`)],
                        ModelResolved: true,
                        CostUSD: 0.002,
                    }),
                };

                const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
                    BuildWorkingRecord(fixture, []),
                    BuildLiveStageContext(
                        ctx,
                        { EnableGraphOverlay: true, GraphID: fixture.Graph.ID, GroundingMode: 'full-canon' },
                        { GraphOverlayStore: store, CanonVectorAdapter: harness.Adapter, ModelExtractor: extractor },
                        spyingProvider,
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage should complete: ${outcome.Message ?? ''}`);

                const targetedConceptFilterRe = /(\[?id\]?\s*(=|in\b)|\[?name\]?\s*(=|in\b))/i;
                const badConceptQueries = observedQueries.filter((q) => {
                    if (q.EntityName !== 'MJ: Graph Concepts') return false;
                    if (q.IgnoreMaxRows) return true;
                    return !targetedConceptFilterRe.test(q.ExtraFilter);
                });
                AssertEqual(
                    badConceptQueries.length,
                    0,
                    `GraphStage must NEVER issue an unfiltered GraphID-only or IgnoreMaxRows query on MJ: Graph Concepts, saw: ${JSON.stringify(badConceptQueries)}`,
                );

                const targetedIdFilterRe = /\[?id\]?\s*(=|in\b)/i;
                const badCatalogQueries = observedQueries.filter((q) => {
                    if (q.EntityName !== 'MJ: Queries' && q.EntityName !== 'MJ: Actions') return false;
                    if (q.IgnoreMaxRows) return true;
                    return !targetedIdFilterRe.test(q.ExtraFilter);
                });
                AssertEqual(
                    badCatalogQueries.length,
                    0,
                    `GraphStage must NEVER issue an unfiltered full-catalog query on MJ: Queries or MJ: Actions, saw: ${JSON.stringify(badCatalogQueries)}`,
                );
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
                const visibleConcept = await SeedConcept(ctx, visibleGraph, {
                    Name: `Visible Grace Rule ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Visible approved Canon policy.',
                    ConceptTypeID: policyType,
                });
                const hiddenDraftConcept = await SeedConcept(ctx, visibleGraph, {
                    Name: `Hidden Draft Rule ${s}`,
                    Status: 'Draft',
                    Origin: 'Declared',
                    Description: 'Unpublished draft policy that must never match or leak coverage.',
                    ConceptTypeID: policyType,
                });

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const deterministicSearchProvider: ISemanticConceptSearchProvider = {
                    SearchConcepts: async (params) => {
                        if (params.QueryText.includes('visible-probe')) {
                            return {
                                Ok: true,
                                Hits: [{ ConceptID: visibleConcept.ID, GraphID: visibleGraph.ID, Score: 0.89 }],
                            };
                        }
                        if (params.QueryText.includes('hidden-draft-probe')) {
                            return {
                                Ok: true,
                                Hits: [{ ConceptID: hiddenDraftConcept.ID, GraphID: visibleGraph.ID, Score: 0.96 }],
                            };
                        }
                        return { Ok: true, Hits: [] };
                    },
                };
                CanonGraphEngine.RegisterSemanticSearchProvider(deterministicSearchProvider);

                // 1. Visible Approved concept -> Matched with CoverageScore > 0
                const visibleRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
                    `visible-probe-${s}`,
                    ctx.User,
                    ctx.Provider,
                    { GraphNames: [visibleGraph.Name] },
                );
                AssertEqual(visibleRes.Status, 'Matched', `Visible concept must resolve as Matched, got ${JSON.stringify(visibleRes)}`);
                Assert(
                    (visibleRes.CoverageScore ?? 0) > 0,
                    `Visible match must produce CoverageScore > 0, got ${String(visibleRes.CoverageScore)}`,
                );
                Assert(
                    visibleRes.Matches.some((m) => UUIDsEqual(m.Node.RecordID, visibleConcept.ID)),
                    'Visible match must return visibleConcept',
                );

                // 2. Hidden Draft concept returned at 0.96 -> filtered by FilterNodesForUser -> NoMatch & CoverageScore === 0
                const hiddenDraftRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
                    `hidden-draft-probe-${s}`,
                    ctx.User,
                    ctx.Provider,
                    { GraphNames: [visibleGraph.Name] },
                );
                AssertEqual(hiddenDraftRes.Status, 'NoMatch', `Hidden Draft concept must resolve as NoMatch (D44 zero-leak), got ${JSON.stringify(hiddenDraftRes)}`);
                AssertEqual(hiddenDraftRes.Matches.length, 0, 'Hidden Draft concept must return 0 matches');
                AssertEqual(hiddenDraftRes.CoverageScore, 0, `Hidden Draft concept must produce CoverageScore === 0, got ${String(hiddenDraftRes.CoverageScore)}`);

                // 3. Visible concept queried with a restricted audience reader who cannot read MJ: Graph Concepts -> NoMatch & CoverageScore === 0
                const audienceHiddenRes = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
                    `visible-probe-${s}`,
                    ctx.User,
                    ctx.Provider,
                    { GraphNames: [visibleGraph.Name], AudienceReaders: [restrictedAudience] },
                );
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
];

for (const check of CanonWave1bVectorChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
