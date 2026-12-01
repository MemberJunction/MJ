/**
 * @fileoverview Integration check bundle `'canon-wave4-proposal-ledger'` (`IT213`) — Real-database
 * deterministic verification for Canon Factory Run Wave 4 Slice 4.2, D43, D68, and Frozen Test #8:
 *
 * - `W4L1`: Every proposer writes `Proposed` rows through `MJ: AI Agent Learning Cycle Proposals`
 *   with exclusive-arc `Proposal Sources` linked back from the graph concept/edge (`AppliedGraphConceptID`
 *   / `AppliedGraphEdgeID`), and obeys Frozen Test #8 (no proposer writes `Approved` rows, and no
 *   proposer writes at all unless asked to).
 * - `W4L2`: `MJAIAgentRequestEntityServer` + `LearningCycleProposalMaterializer` settle answered
 *   `Learning Cycle Proposal Approval` requests synchronously — `Rejected` leaves the linked graph
 *   concept `Rejected` (D68), `Approved` promotes with D42 server stamps + steward edits, and
 *   settling NEVER wakes or re-runs any agent (`ResumingAgentRunID == null`, zero `AgentWake` routines).
 * - `W4L3`: D43 — when an `Approved` concept in a Canon graph loses its last `SourcedFrom` chunk
 *   via `GraphEvidenceRetractor.RetractChunks`, the evidence edge is removed, the concept is KEPT
 *   (`Approved`), and in the same transaction a `'Source Retraction'` proposal + non-waking
 *   `Canon Source Retraction Review` request is raised; answering `attach_source` keeps it `Approved`.
 *
 * @module @memberjunction/integration-test-suite
 */

import { BaseEntity, CompositeKey, RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    CANON_REVIEWER_AGENT_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CreateProposalReviewRequest,
    FindProposalsForGraphConcept,
    FindProposalsForGraphEdge,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    LoadGraphEdgeProviders,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    SaveDomainProposals,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJGraphPermissionEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import {
    EntityGraphOverlayStore,
    GraphEvidenceRetractor,
} from '@memberjunction/content-pipeline';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';

export const CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE = 'canon-wave4-proposal-ledger';

interface LookupIDs {
    CanonGraphTypeID: string;
    TermConceptTypeID: string;
    SourcedFromEdgeTypeID: string;
    ConceptsEntityID: string;
    ChunksEntityID: string;
    ContentTypeID: string;
    ContentSourceTypeID: string;
    ContentFileTypeID: string;
    DeveloperRoleID: string;
}

async function resolveLookups(ctx: Parameters<NamedCheck['Fn']>[0]): Promise<LookupIDs> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [graphTypes, conceptTypes, edgeTypes, contentTypes, sourceTypes, fileTypes, roles] = await rv.RunViews(
        [
            { EntityName: 'MJ: Graph Types', Fields: ['ID', 'Name', 'IsCanon'], ExtraFilter: '[IsCanon] = 1', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Concept Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'Term'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'SourcedFrom'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Source Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content File Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Roles', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'Developer'", MaxRows: 1, ResultType: 'simple' },
        ],
        ctx.User,
    );
    const canonGraphTypeID = (graphTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const termConceptTypeID = (conceptTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const sourcedFromEdgeTypeID = (edgeTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const contentTypeID = (contentTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const contentSourceTypeID = (sourceTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const contentFileTypeID = (fileTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const developerRoleID = (roles.Results?.[0] as { ID?: string } | undefined)?.ID;
    const conceptsEntityID = ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID;
    const chunksEntityID = ctx.Provider.EntityByName('MJ: Content Item Chunks')?.ID;
    Assert(Boolean(canonGraphTypeID && termConceptTypeID && sourcedFromEdgeTypeID && contentTypeID && contentSourceTypeID && contentFileTypeID && developerRoleID && conceptsEntityID && chunksEntityID), 'Required Canon/Content metadata rows must exist');
    return {
        CanonGraphTypeID: canonGraphTypeID!,
        TermConceptTypeID: termConceptTypeID!,
        SourcedFromEdgeTypeID: sourcedFromEdgeTypeID!,
        ConceptsEntityID: conceptsEntityID!,
        ChunksEntityID: chunksEntityID!,
        ContentTypeID: contentTypeID!,
        ContentSourceTypeID: contentSourceTypeID!,
        ContentFileTypeID: contentFileTypeID!,
        DeveloperRoleID: developerRoleID!,
    };
}

async function createRestrictedDeveloperUser(
    ctx: Parameters<NamedCheck['Fn']>[0],
    roleID: string,
    suffix: string,
    created: BaseEntity[],
): Promise<UserInfo> {
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `W4L2 Proposer ${suffix}`;
    userEntity.FirstName = 'W4L2';
    userEntity.LastName = suffix;
    userEntity.Email = `w4l2-proposer-${suffix}@example.test`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed creating test user: ${userEntity.LatestResult?.CompleteMessage ?? ''}`);
    created.push(userEntity);

    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    ur.NewRecord();
    ur.UserID = userEntity.ID;
    ur.RoleID = roleID;
    Assert(await ur.Save(), `Failed assigning Developer role: ${ur.LatestResult?.CompleteMessage ?? ''}`);
    created.push(ur);

    return {
        ID: userEntity.ID,
        Name: userEntity.Name,
        Email: userEntity.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ RoleID: roleID, Role: 'Developer', UserID: userEntity.ID }],
    } as unknown as UserInfo;
}

async function grantGraphPermission(
    ctx: Parameters<NamedCheck['Fn']>[0],
    graphID: string,
    userID: string,
    accessLevel: MJGraphPermissionEntity['PermissionLevel'],
    created: BaseEntity[],
): Promise<void> {
    const perm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
    perm.NewRecord();
    perm.GraphID = graphID;
    perm.UserID = userID;
    perm.PermissionLevel = accessLevel;
    Assert(await perm.Save(), `Failed granting ${accessLevel} on graph: ${perm.LatestResult?.CompleteMessage ?? ''}`);
    created.push(perm);
}

async function deleteProposalsAndRequestsForConceptsAndEdges(
    ctx: Parameters<NamedCheck['Fn']>[0],
    conceptIDs: readonly string[],
    edgeIDs: readonly string[],
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const filters: string[] = [];
    if (conceptIDs.length > 0) {
        filters.push(`[AppliedGraphConceptID] IN (${conceptIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (edgeIDs.length > 0) {
        filters.push(`[AppliedGraphEdgeID] IN (${edgeIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (filters.length === 0) {
        return;
    }
    const propRes = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: filters.join(' OR '), ResultType: 'entity_object', BypassCache: true },
        ctx.User,
    );
    const requestIDs: string[] = [];
    for (const prop of propRes.Results ?? []) {
        const srcRes = await rv.RunView<BaseEntity>(
            { EntityName: PROPOSAL_SOURCE_ENTITY, ExtraFilter: `[ProposalID] = '${EscapeSQLString(prop.ID)}'`, ResultType: 'entity_object', BypassCache: true },
            ctx.User,
        );
        for (const src of srcRes.Results ?? []) {
            await src.Delete();
        }
        if (prop.ApprovalRequestID) {
            requestIDs.push(prop.ApprovalRequestID);
        }
        await prop.Delete();
    }
    for (const reqID of requestIDs) {
        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        if (await req.InnerLoad(CompositeKey.FromID(reqID))) {
            await req.Delete();
        }
    }
}

async function deleteActionLogsForUser(
    ctx: Parameters<NamedCheck['Fn']>[0],
    userID: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const logs = await rv.RunView<BaseEntity>(
        { EntityName: 'MJ: Action Execution Logs', ExtraFilter: `[UserID] = '${EscapeSQLString(userID)}'`, ResultType: 'entity_object', BypassCache: true },
        ctx.User,
    );
    for (const log of logs.Results ?? []) {
        await log.Delete();
    }
}

async function cleanupEntities(created: readonly BaseEntity[]): Promise<void> {
    for (let i = created.length - 1; i >= 0; i--) {
        const entity = created[i];
        try {
            const deleted = await entity.Delete();
            if (!deleted && entity.LatestResult?.CompleteMessage) {
                console.warn(`[canon-wave4-proposal-ledger] cleanup warning (${entity.EntityInfo.Name}): ${entity.LatestResult.CompleteMessage}`);
            }
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            if (!msg.includes('Record not found')) {
                console.warn(`[canon-wave4-proposal-ledger] cleanup error (${entity.EntityInfo.Name}): ${msg}`);
            }
        }
    }
}

export const CanonWave4ProposalLedgerChecks: NamedCheck[] = [
    // =========================================================================
    // W4L1: Every proposer writes through ledger + Frozen Test #8
    // =========================================================================
    {
        Id: `${CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE}.W4L1`,
        Name: 'W4L1: Slice 4.2 + Frozen Test #8 — proposers write Proposed rows through ledger, never Approved, and write nothing on dry run',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];
            const edgeIDs: string[] = [];
            let proposerUserID: string | null = null;

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L1 Ledger Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating test graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                created.push(graph);

                // Restricted non-Owner user with Use (not Approve) permission on the test graph
                const proposerUser = await createRestrictedDeveloperUser(ctx, lookups.DeveloperRoleID, suffix, created);
                proposerUserID = proposerUser.ID;
                await grantGraphPermission(ctx, graph.ID, proposerUser.ID, 'Use', created);

                // Create a Content Source -> Item -> Chunk for realistic citation/SourcedFrom provenance
                const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                source.NewRecord();
                source.Name = `W4L1 Source ${suffix}`;
                source.URL = `https://example.test/w4l1/${suffix}`;
                source.ContentTypeID = lookups.ContentTypeID;
                source.ContentSourceTypeID = lookups.ContentSourceTypeID;
                source.ContentFileTypeID = lookups.ContentFileTypeID;
                Assert(await source.Save(), `Failed creating content source: ${source.LatestResult?.CompleteMessage ?? ''}`);
                created.push(source);

                const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                item.NewRecord();
                item.ContentSourceID = source.ID;
                item.ContentTypeID = lookups.ContentTypeID;
                item.ContentSourceTypeID = lookups.ContentSourceTypeID;
                item.ContentFileTypeID = lookups.ContentFileTypeID;
                item.Name = `W4L1 Item ${suffix}`;
                item.URL = `https://example.test/w4l1/${suffix}/doc`;
                item.Text = 'Renewal Window is 30 days.';
                item.Checksum = `chk-${suffix}`;
                Assert(await item.Save(), `Failed creating content item: ${item.LatestResult?.CompleteMessage ?? ''}`);
                created.push(item);

                const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
                chunk.NewRecord();
                chunk.ContentItemID = item.ID;
                chunk.Sequence = 0;
                chunk.Text = 'Renewal Window is 30 days.';
                Assert(await chunk.Save(), `Failed creating content chunk: ${chunk.LatestResult?.CompleteMessage ?? ''}`);
                created.push(chunk);

                // 1. Frozen Test #8: EntityGraphOverlayStore refuses Approved writes
                const overlayStore = new EntityGraphOverlayStore();
                let approvedRefused = false;
                try {
                    await overlayStore.UpsertConcept(
                        graph.ID,
                        {
                            Name: `Forbidden Approved ${suffix}`,
                            ConceptType: 'Term',
                            AuthorityTier: null,
                            Confidence: 0.9,
                            Description: 'Must never be written Approved by a proposer.',
                            Specification: '',
                            Synonyms: [],
                            Citations: [],
                        },
                        'Approved',
                        proposerUser,
                        ctx.Provider,
                    );
                } catch (err) {
                    approvedRefused = String(err).includes('Frozen Test #8');
                }
                Assert(approvedRefused, 'Frozen Test #8: EntityGraphOverlayStore.UpsertConcept must refuse Approved status');

                // 2. Pipeline proposer writes Proposed concept + Proposed SourcedFrom edge through ledger
                const extractedConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Renewal Window ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: '30-day renewal window extracted from test doc.',
                        Specification: '',
                        Synonyms: ['Grace Window'],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Renewal Window is 30 days.' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(extractedConceptID);

                const extractedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await extractedConcept.InnerLoad(CompositeKey.FromID(extractedConceptID)), 'Extracted concept must load');
                created.push(extractedConcept);
                AssertEqual(extractedConcept.Status, 'Proposed', 'Pipeline proposer must write Status = Proposed');
                AssertEqual(extractedConcept.Origin, 'Inferred', 'Pipeline proposer must write Origin = Inferred');

                const conceptProposals = await FindProposalsForGraphConcept(extractedConceptID, ctx.User, ctx.Provider);
                AssertEqual(conceptProposals.length, 1, 'Pipeline concept must appear in proposal ledger linked via AppliedGraphConceptID');
                AssertEqual(conceptProposals[0].ProposalType, 'Create Canon Concept', 'ProposalType must be Create Canon Concept');
                AssertEqual(conceptProposals[0].SamplerStrategy, 'Document Extraction', 'SamplerStrategy must be Document Extraction');
                AssertEqual(conceptProposals[0].Status, 'Awaiting Approval', 'Proposal status must be Awaiting Approval');

                const edgesWritten = await overlayStore.UpsertEdges(
                    graph.ID,
                    extractedConceptID,
                    [
                        {
                            EdgeTypeName: 'SourcedFrom',
                            SourceEntityName: 'MJ: Graph Concepts',
                            SourceRecordID: extractedConceptID,
                            TargetEntityName: 'MJ: Content Item Chunks',
                            TargetRecordID: chunk.ID,
                            Weight: 0.9,
                            Confidence: 0.85,
                            Origin: 'Inferred',
                            Description: 'Sourced from test chunk',
                        },
                    ],
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                AssertEqual(edgesWritten, 1, 'Expected 1 SourcedFrom edge written');

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const edgeRowsRes = await rv.RunView<MJGraphEdgeEntity>(
                    {
                        EntityName: 'MJ: Graph Edges',
                        ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [SourceRecordID] = '${EscapeSQLString(extractedConceptID)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                Assert(edgeRowsRes.Success && edgeRowsRes.Results.length === 1, 'Expected 1 persisted SourcedFrom edge');
                const persistedEdge = edgeRowsRes.Results[0];
                edgeIDs.push(persistedEdge.ID);
                created.push(persistedEdge);
                AssertEqual(persistedEdge.Status, 'Proposed', 'Pipeline edge must be Proposed');

                const edgeProposals = await FindProposalsForGraphEdge(persistedEdge.ID, ctx.User, ctx.Provider);
                AssertEqual(edgeProposals.length, 1, 'Pipeline edge must appear in proposal ledger linked via AppliedGraphEdgeID');
                AssertEqual(edgeProposals[0].ProposalType, 'Create Graph Edge', 'Edge ProposalType must be Create Graph Edge');

                // 3. Frozen Test #8: Propose Canon Domains dry-run by default writes ZERO rows
                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                const proposeAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Propose Canon Domains');
                if (proposeAction) {
                    const beforeCountRes = await rv.RunView<{ ID: string }>(
                        { EntityName: 'MJ: Graph Concepts', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        ctx.User,
                    );
                    const dryRunResult = await ActionEngineServer.Instance.RunAction({
                        Action: proposeAction,
                        ContextUser: proposerUser,
                        Filters: [],
                        Params: [{ Name: 'GraphName', Type: 'Input', Value: graph.Name }],
                    });
                    Assert(dryRunResult.Success, `Propose Canon Domains dry run must succeed: ${dryRunResult.Message}`);
                    const afterCountRes = await rv.RunView<{ ID: string }>(
                        { EntityName: 'MJ: Graph Concepts', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        ctx.User,
                    );
                    AssertEqual(afterCountRes.Results.length, beforeCountRes.Results.length, 'Frozen Test #8: default dry run must write zero concepts');
                }

                // 4. DomainProposalWriter (SaveDomainProposals) writes Proposed concept + edge through ledger
                const targetEntity = ctx.Provider.EntityByName('MJ: Graphs')!;
                const savedDomains = await SaveDomainProposals(
                    graph,
                    [
                        {
                            Name: `Billing Domain ${suffix}`,
                            Description: 'Clustered billing entities',
                            Cohesion: 0.9,
                            Members: [{ EntityID: targetEntity.ID, EntityName: targetEntity.Name, Confidence: 0.88 }],
                        },
                    ],
                    proposerUser,
                    ctx.Provider,
                );
                AssertEqual(savedDomains.ConceptIDs.length, 1, 'Expected 1 proposed Domain concept');
                AssertEqual(savedDomains.EdgeCount, 1, 'Expected 1 proposed Describes edge');
                AssertEqual(savedDomains.ConceptProposalIDs?.length ?? 0, 1, 'Expected 1 Domain concept ledger proposal');
                AssertEqual(savedDomains.EdgeProposalIDs?.length ?? 0, 1, 'Expected 1 Describes edge ledger proposal');

                const domainConceptID = savedDomains.ConceptIDs[0];
                conceptIDs.push(domainConceptID);
                const domainConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await domainConcept.InnerLoad(CompositeKey.FromID(domainConceptID)), 'Domain concept must load');
                created.push(domainConcept);
                AssertEqual(domainConcept.Status, 'Proposed', 'Domain proposer must write Status = Proposed');

                const domainProposals = await FindProposalsForGraphConcept(domainConceptID, ctx.User, ctx.Provider);
                AssertEqual(domainProposals.length, 1, 'Domain concept must link back to its ledger proposal');
                AssertEqual(domainProposals[0].SamplerStrategy, 'DBAutoDoc', 'Domain proposer SamplerStrategy must be DBAutoDoc');

                const domainEdgesRes = await rv.RunView<MJGraphEdgeEntity>(
                    { EntityName: 'MJ: Graph Edges', ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [TargetRecordID] = '${EscapeSQLString(domainConceptID)}'`, ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                for (const de of domainEdgesRes.Results ?? []) {
                    edgeIDs.push(de.ID);
                    created.push(de);
                    AssertEqual(de.Status, 'Proposed', 'Domain edge must be Proposed');
                }
            } finally {
                await deleteProposalsAndRequestsForConceptsAndEdges(ctx, conceptIDs, edgeIDs);
                if (proposerUserID) {
                    await deleteActionLogsForUser(ctx, proposerUserID);
                }
                await cleanupEntities(created);
            }
        },
    },

    // =========================================================================
    // W4L2: Settling a request rejects/approves linked row & NEVER wakes an agent
    // =========================================================================
    {
        Id: `${CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE}.W4L2`,
        Name: 'W4L2: Slice 4.2 + D68 + §5.3 — answering proposal request settles linked concept (Reject -> Rejected, Approve -> Approved) without waking/re-running any agent',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L2 Settlement Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                created.push(graph);

                const overlayStore = new EntityGraphOverlayStore();
                const rejectConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    { Name: `Reject Me ${suffix}`, ConceptType: 'Term', AuthorityTier: null, Confidence: 0.9, Description: 'Should become Rejected', Specification: '', Synonyms: [], Citations: [] },
                    'Proposed',
                    ctx.User,
                    ctx.Provider,
                );
                conceptIDs.push(rejectConceptID);
                const rejectConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await rejectConceptRef.InnerLoad(CompositeKey.FromID(rejectConceptID)), 'Reject concept must load');
                created.push(rejectConceptRef);

                const approveConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    { Name: `Approve Me ${suffix}`, ConceptType: 'Term', AuthorityTier: null, Confidence: 0.9, Description: 'Initial description', Specification: '', Synonyms: [], Citations: [] },
                    'Proposed',
                    ctx.User,
                    ctx.Provider,
                );
                conceptIDs.push(approveConceptID);
                const approveConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await approveConceptRef.InnerLoad(CompositeKey.FromID(approveConceptID)), 'Approve concept must load');
                created.push(approveConceptRef);

                const [rejectProp] = await FindProposalsForGraphConcept(rejectConceptID, ctx.User, ctx.Provider);
                const [approveProp] = await FindProposalsForGraphConcept(approveConceptID, ctx.User, ctx.Provider);
                Assert(Boolean(rejectProp && approveProp), 'Both concepts must have linked ledger proposals');

                const rejectReq = await CreateProposalReviewRequest(
                    rejectProp,
                    graph.ID,
                    { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: `Review Reject Me ${suffix}` },
                    ctx.User,
                    ctx.Provider,
                );
                const approveReq = await CreateProposalReviewRequest(
                    approveProp,
                    graph.ID,
                    { RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME, RequestText: `Review Approve Me ${suffix}` },
                    ctx.User,
                    ctx.Provider,
                );

                // Snapshot agent runs & AgentWake routines before settling
                const runsBefore = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                const wakesBefore = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: User Routines', Fields: ['ID'], ExtraFilter: "[RoutineType] = 'AgentWake'", ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );

                // 1. Reject via MJAIAgentRequestEntityServer.Save()
                rejectReq.Status = 'Rejected';
                rejectReq.Response = 'Duplicate of existing concept';
                Assert(await rejectReq.Save(), `Failed rejecting request: ${rejectReq.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(rejectReq.ResumingAgentRunID, null, 'Settling proposal request must NEVER populate ResumingAgentRunID');

                const rejectedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await rejectedConcept.InnerLoad(CompositeKey.FromID(rejectConceptID)), 'Reloaded reject concept must exist');
                AssertEqual(rejectedConcept.Status, 'Rejected', 'D68: rejecting proposal via request must leave graph concept Rejected');

                const [reloadedRejectProp] = await FindProposalsForGraphConcept(rejectConceptID, ctx.User, ctx.Provider);
                AssertEqual(reloadedRejectProp.Status, 'Rejected', 'Proposal status must transition to Rejected');

                // 2. Approve with wording edit via MJAIAgentRequestEntityServer.Save()
                approveReq.Status = 'Approved';
                approveReq.ResponseData = JSON.stringify({ description: `Steward refined description ${suffix}` });
                Assert(await approveReq.Save(), `Failed approving request: ${approveReq.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(approveReq.ResumingAgentRunID, null, 'Approving proposal request must NEVER populate ResumingAgentRunID');

                const approvedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await approvedConcept.InnerLoad(CompositeKey.FromID(approveConceptID)), 'Reloaded approve concept must exist');
                AssertEqual(approvedConcept.Status, 'Approved', 'Approving proposal via request must transition graph concept to Approved');
                AssertEqual(approvedConcept.Description, `Steward refined description ${suffix}`, 'Human wording edit must apply on approval');
                AssertEqual(approvedConcept.ApprovalMode, 'Person', 'D42: ApprovalMode must be stamped Person');
                Assert(UUIDsEqual(approvedConcept.ApprovedByUserID, ctx.User.ID), 'D42: ApprovedByUserID must match steward');

                const [reloadedApproveProp] = await FindProposalsForGraphConcept(approveConceptID, ctx.User, ctx.Provider);
                AssertEqual(reloadedApproveProp.Status, 'Applied', 'Proposal status must transition to Applied');
                Assert(reloadedApproveProp.AppliedAt != null, 'Proposal AppliedAt must be stamped');

                // Verify ZERO agent runs or wake routines were spawned
                const runsAfter = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                const wakesAfter = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: User Routines', Fields: ['ID'], ExtraFilter: "[RoutineType] = 'AgentWake'", ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                AssertEqual(runsAfter.Results.length, runsBefore.Results.length, 'Settling Canon proposal requests must spawn ZERO Canon Reviewer agent runs');
                AssertEqual(wakesAfter.Results.length, wakesBefore.Results.length, 'Settling Canon proposal requests must schedule ZERO AgentWake routines');
            } finally {
                await deleteProposalsAndRequestsForConceptsAndEdges(ctx, conceptIDs, []);
                await cleanupEntities(created);
            }
        },
    },

    // =========================================================================
    // W4L3: D43 Source Retraction keeps Approved Canon concept & raises review request
    // =========================================================================
    {
        Id: `${CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE}.W4L3`,
        Name: 'W4L3: D43 — retracting last SourcedFrom chunk of an Approved Canon concept keeps it Approved and raises a non-waking Source Retraction review request in the same transaction',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L3 D43 Canon Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating Canon graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                created.push(graph);

                const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                source.NewRecord();
                source.Name = `W4L3 Source ${suffix}`;
                source.URL = `https://example.test/w4l3/${suffix}`;
                source.ContentTypeID = lookups.ContentTypeID;
                source.ContentSourceTypeID = lookups.ContentSourceTypeID;
                source.ContentFileTypeID = lookups.ContentFileTypeID;
                Assert(await source.Save(), `Failed creating content source: ${source.LatestResult?.CompleteMessage ?? ''}`);
                created.push(source);

                const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                item.NewRecord();
                item.ContentSourceID = source.ID;
                item.ContentTypeID = lookups.ContentTypeID;
                item.ContentSourceTypeID = lookups.ContentSourceTypeID;
                item.ContentFileTypeID = lookups.ContentFileTypeID;
                item.Name = `W4L3 Item ${suffix}`;
                item.URL = `https://example.test/w4l3/${suffix}/doc`;
                item.Text = 'Board Quorum is 50 percent plus one.';
                item.Checksum = `chk-d43-${suffix}`;
                Assert(await item.Save(), `Failed creating content item: ${item.LatestResult?.CompleteMessage ?? ''}`);
                created.push(item);

                const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
                chunk.NewRecord();
                chunk.ContentItemID = item.ID;
                chunk.Sequence = 0;
                chunk.Text = 'Board Quorum is 50 percent plus one.';
                Assert(await chunk.Save(), `Failed creating content chunk: ${chunk.LatestResult?.CompleteMessage ?? ''}`);
                created.push(chunk);

                const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                concept.NewRecord();
                concept.GraphID = graph.ID;
                concept.Name = `Board Quorum ${suffix}`;
                concept.ConceptTypeID = lookups.TermConceptTypeID;
                concept.Description = 'Simple majority of seated directors.';
                concept.Origin = 'Inferred';
                concept.Status = 'Approved';
                Assert(await concept.Save(), `Failed creating Approved Canon concept: ${concept.LatestResult?.CompleteMessage ?? ''}`);
                conceptIDs.push(concept.ID);
                created.push(concept);

                const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                edge.NewRecord();
                edge.GraphID = graph.ID;
                edge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
                edge.SourceEntityID = lookups.ConceptsEntityID;
                edge.SourceRecordID = concept.ID;
                edge.TargetEntityID = lookups.ChunksEntityID;
                edge.TargetRecordID = chunk.ID;
                edge.Origin = 'Inferred';
                edge.Status = 'Approved';
                edge.Weight = 1.0;
                Assert(await edge.Save(), `Failed creating SourcedFrom edge: ${edge.LatestResult?.CompleteMessage ?? ''}`);
                let edgeRetracted = false;

                // Retract the sole chunk — D43 requires edge deleted, concept KEPT Approved, and 1 review request raised
                try {
                    const retractor = new GraphEvidenceRetractor(ctx.Provider, ctx.User);
                    const result = await retractor.RetractChunks([chunk.ID]);
                    edgeRetracted = result.EdgesRemoved >= 1;
                    AssertEqual(result.EdgesRemoved, 1, 'D43: SourcedFrom evidence edge must be removed');
                    AssertEqual(result.ConceptsRemoved, 0, 'D43: Approved Canon concept must NEVER be auto-deleted');
                    AssertEqual(result.ReviewRequestsRaised, 1, 'D43: exactly 1 Source Retraction review request must be raised');
                } finally {
                    if (!edgeRetracted) {
                        created.push(edge);
                    }
                }

                // Reload concept: must still be Approved (never auto-deprecated)
                const reloadedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await reloadedConcept.InnerLoad(CompositeKey.FromID(concept.ID)), 'Approved Canon concept must still exist');
                AssertEqual(reloadedConcept.Status, 'Approved', 'D43: Approved Canon concept must remain Approved after retraction');

                // Verify ledger proposal & non-waking Canon Source Retraction Review request
                const proposals = await FindProposalsForGraphConcept(concept.ID, ctx.User, ctx.Provider);
                AssertEqual(proposals.length, 1, 'D43 must create 1 Source Retraction proposal');
                AssertEqual(proposals[0].SamplerStrategy, 'Source Retraction', 'D43 SamplerStrategy must be Source Retraction');
                AssertEqual(proposals[0].ProposalType, 'Deprecate Concept', 'D43 ProposalType must be Deprecate Concept');
                Assert(Boolean(proposals[0].ApprovalRequestID), 'D43 proposal must link an ApprovalRequestID');

                const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(await req.InnerLoad(CompositeKey.FromID(proposals[0].ApprovalRequestID!)), 'D43 review request must load');
                Assert(UUIDsEqual(req.AgentID, CANON_REVIEWER_AGENT_ID), 'D43 request must be owned by Canon Reviewer');
                Assert(UUIDsEqual(req.RequestTypeID, CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID), 'D43 request must use Canon Source Retraction Review type');
                AssertEqual(req.OriginatingAgentRunID, null, 'D43 request must have OriginatingAgentRunID = null');

                // Steward chooses attach_source -> keeps concept Approved and settles proposal cleanly
                req.Status = 'Responded';
                req.ResponseData = JSON.stringify({ action: 'attach_source', replacementSourceNote: 'Replaced by 2026 Bylaws §4.2' });
                Assert(await req.Save(), `Failed answering D43 review request: ${req.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(req.ResumingAgentRunID, null, 'Settling D43 request must never resume an agent');

                const afterDecisionConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await afterDecisionConcept.InnerLoad(CompositeKey.FromID(concept.ID)), 'Concept must still exist after attach_source');
                AssertEqual(afterDecisionConcept.Status, 'Approved', 'attach_source disposition must keep concept Approved');
            } finally {
                await deleteProposalsAndRequestsForConceptsAndEdges(ctx, conceptIDs, []);
                await cleanupEntities(created);
            }
        },
    },
];

for (const check of CanonWave4ProposalLedgerChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
