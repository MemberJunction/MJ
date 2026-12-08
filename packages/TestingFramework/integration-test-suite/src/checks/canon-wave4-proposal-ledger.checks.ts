/**
 * @fileoverview Integration check bundle `'canon-wave4-proposal-ledger'` (`IT213`) — Real-database
 * deterministic verification for Canon Factory Run Wave 4 Slice 4.2, D43, D68, Frozen Test #8,
 * and Review 2 Findings 412–426:
 *
 * - `W4L1`: Every proposer writes `Proposed` rows through `MJ: AI Agent Learning Cycle Proposals`
 *   with exclusive-arc `Proposal Sources` and unassigned neutral review requests (`RequestForUserID = null`,
 *   no hidden concept names in request text) in the same transaction; obeys Frozen Test #8 (no
 *   `Approved` writes, unconditional `Propose Canon Domains` dry-run writes 0 concepts/edges/ledger rows);
 *   and enforces A36 (`Use` required with plain refusal for `Read`-only user, while `Use` user ingests
 *   a section with concept-to-concept edges and `SourcedFrom` written first).
 * - `W4L2`: `MJAIAgentRequestEntityServer` + `LearningCycleProposalMaterializer` settle answered
 *   `Learning Cycle Proposal Approval` requests synchronously as a restricted steward holding per-graph
 *   `Approve` (NOT the proposer, wrapped in `RunInClientCrudBoundary`): refuses proposer self-settlement,
 *   refuses non-client/agent settlement, `Rejected` marks linked concept `Rejected` (D68), `Approved`
 *   promotes concept + its `Proposed` `SourcedFrom` edges (A35) with D42 server stamps + steward edits,
 *   and NEVER wakes or re-runs any agent.
 * - `W4L3`: D43 end-to-end — `EntityGraphOverlayStore` -> restricted steward approves -> retract
 *   replaces zero-source deletion with keeping the `Approved` Canon concept + raising 1 neutral
 *   `Source Retraction` review request -> re-retract as restricted user keeps 1 review request total ->
 *   `attach_source` refused without a live `SourcedFrom` edge and succeeds once replacement source is attached.
 *
 * @module @memberjunction/integration-test-suite
 */

import { BaseEntity, CompositeKey, RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CANON_PROPOSAL_WITHDRAWN_REASON,
    CANON_REVIEWER_AGENT_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    FindProposalsForGraphConcept,
    FindProposalsForGraphEdge,
    GraphEngine,
    LoadGraphEdgeProviders,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RaiseCanonSourceRetractionReview,
    ResolveAuthoritativeProposalFacts,
    SaveDomainProposals,
    SettleCanonProposal,
    WithdrawCanonGovernanceRequest,
    WithdrawCanonProposal,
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
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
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
    RelatedToEdgeTypeName: string;
    ConceptsEntityID: string;
    ChunksEntityID: string;
    ContentTypeID: string;
    ContentSourceTypeID: string;
    ContentFileTypeID: string;
    DeveloperRoleID: string;
    UIRoleID: string;
}

async function resolveLookups(ctx: Parameters<NamedCheck['Fn']>[0]): Promise<LookupIDs> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [graphTypes, conceptTypes, sourcedFromTypes, conceptEdgeTypes, contentTypes, sourceTypes, fileTypes, roles] = await rv.RunViews(
        [
            { EntityName: 'MJ: Graph Types', Fields: ['ID', 'Name', 'IsCanon'], ExtraFilter: '[IsCanon] = 1', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Concept Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'Term'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'SourcedFrom'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] IN ('Related To', 'RelatedTo', 'Broader Than', 'BroaderThan')", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Source Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content File Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Roles', Fields: ['ID', 'Name'], ExtraFilter: "[Name] IN ('Developer', 'UI')", ResultType: 'simple' },
        ],
        ctx.User,
    );
    const canonGraphTypeID = (graphTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const termConceptTypeID = (conceptTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const sourcedFromEdgeTypeID = (sourcedFromTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const relatedToEdgeTypeName = (conceptEdgeTypes.Results?.[0] as { Name?: string } | undefined)?.Name ?? 'Broader Than';
    const contentTypeID = (contentTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const contentSourceTypeID = (sourceTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const contentFileTypeID = (fileTypes.Results?.[0] as { ID?: string } | undefined)?.ID;
    const roleRows = (roles.Results ?? []) as Array<{ ID: string; Name: string }>;
    const developerRoleID = roleRows.find((r) => r.Name === 'Developer')?.ID;
    const uiRoleID = roleRows.find((r) => r.Name === 'UI')?.ID ?? developerRoleID;
    const conceptsEntityID = ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID;
    const chunksEntityID = ctx.Provider.EntityByName('MJ: Content Item Chunks')?.ID;
    Assert(Boolean(canonGraphTypeID && termConceptTypeID && sourcedFromEdgeTypeID && contentTypeID && contentSourceTypeID && contentFileTypeID && developerRoleID && uiRoleID && conceptsEntityID && chunksEntityID), 'Required Canon/Content metadata rows must exist');
    return {
        CanonGraphTypeID: canonGraphTypeID!,
        TermConceptTypeID: termConceptTypeID!,
        SourcedFromEdgeTypeID: sourcedFromEdgeTypeID!,
        RelatedToEdgeTypeName: relatedToEdgeTypeName,
        ConceptsEntityID: conceptsEntityID!,
        ChunksEntityID: chunksEntityID!,
        ContentTypeID: contentTypeID!,
        ContentSourceTypeID: contentSourceTypeID!,
        ContentFileTypeID: contentFileTypeID!,
        DeveloperRoleID: developerRoleID!,
        UIRoleID: uiRoleID!,
    };
}

async function createRestrictedUser(
    ctx: Parameters<NamedCheck['Fn']>[0],
    roleID: string,
    roleName: string,
    label: string,
    suffix: string,
    created: BaseEntity[],
): Promise<UserInfo> {
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `${label} ${suffix}`;
    userEntity.FirstName = label;
    userEntity.LastName = suffix;
    userEntity.Email = `${label.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${suffix}@example.test`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed creating test user ${label}: ${userEntity.LatestResult?.CompleteMessage ?? ''}`);
    created.push(userEntity);

    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    ur.NewRecord();
    ur.UserID = userEntity.ID;
    ur.RoleID = roleID;
    Assert(await ur.Save(), `Failed assigning ${roleName} role: ${ur.LatestResult?.CompleteMessage ?? ''}`);
    created.push(ur);

    return {
        ID: userEntity.ID,
        Name: userEntity.Name,
        Email: userEntity.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ RoleID: roleID, Role: roleName, UserID: userEntity.ID }],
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

async function deleteProposalsAndRequestsForGraph(
    ctx: Parameters<NamedCheck['Fn']>[0],
    graphID: string,
    conceptIDs: readonly string[],
    edgeIDs: readonly string[],
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const filters: string[] = [`[PrimaryScopeRecordID] = '${EscapeSQLString(graphID)}'`];
    if (conceptIDs.length > 0) {
        filters.push(`[AppliedGraphConceptID] IN (${conceptIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (edgeIDs.length > 0) {
        filters.push(`[AppliedGraphEdgeID] IN (${edgeIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    const propRes = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: filters.join(' OR '), ResultType: 'simple', BypassCache: true },
        ctx.User,
    );
    const propRows = propRes.Results ?? [];
    const proposalIDs = propRows.map((p) => p.ID).filter((id): id is string => Boolean(id));
    const requestIDs = propRows
        .map((p) => p.ApprovalRequestID)
        .filter((id): id is string => Boolean(id));

    // Findings 519 (Ruling A41) & 522: withdraw every open proposal through the real product
    // WithdrawCanonProposal path BEFORE fixture SQL cleanup so open proposals transition to
    // 'Rolled Back' and their linked open review requests transition to 'Canceled' atomically
    // without faking any server operation scope in test code.
    for (const proposal of propRows) {
        if (proposal.ID && (proposal.Status === 'Draft' || proposal.Status === 'Awaiting Approval')) {
            await WithdrawCanonProposal(proposal.ID, ctx.User, ctx.Provider);
        }
    }

    // Proposal ledger rows and sources refuse entity Delete() (Finding 451); clean up throwaway
    // fixture rows directly via the provider SQL channel during test teardown using configured schema (Finding 494).
    const sqlProvider = ctx.Provider as {
        PlatformKey?: string;
        ConfigData?: { MJCoreSchemaName?: string };
        ExecuteSQL?: (sql: string, params?: unknown[], options?: unknown, contextUser?: unknown) => Promise<unknown>;
    };
    if (sqlProvider.ExecuteSQL && proposalIDs.length > 0) {
        const isPg = sqlProvider.PlatformKey === 'postgresql';
        const schemaName = (sqlProvider.ConfigData?.MJCoreSchemaName || '__mj').replace(/[^a-zA-Z0-9_]/g, '');
        const idList = proposalIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const q = (ident: string): string => (isPg ? `"${ident}"` : `[${ident}]`);
        const tbl = (name: string): string => `${q(schemaName)}.${q(name)}`;
        try {
            await sqlProvider.ExecuteSQL(
                `DELETE FROM ${tbl('AIAgentLearningCycleProposalSource')} WHERE ${q('ProposalID')} IN (${idList})`,
                undefined,
                undefined,
                ctx.User,
            );
            await sqlProvider.ExecuteSQL(
                `DELETE FROM ${tbl('AIAgentLearningCycleProposal')} WHERE ${q('ID')} IN (${idList})`,
                undefined,
                undefined,
                ctx.User,
            );
        } catch (err: unknown) {
            throw new Error(
                `[canon-wave4-proposal-ledger] fixture proposal cleanup SQL failed: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }
    for (const reqID of requestIDs) {
        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        if (await req.InnerLoad(CompositeKey.FromID(reqID))) {
            // Finding 522: any remaining standalone open Canon governance request (not already canceled
            // by WithdrawCanonProposal above) must be withdrawn via WithdrawCanonGovernanceRequest first.
            if (req.Status === 'Requested') {
                await WithdrawCanonGovernanceRequest(req.ID, ctx.User, ctx.Provider);
                const reloaded = await req.InnerLoad(CompositeKey.FromID(reqID));
                if (!reloaded) {
                    continue;
                }
            }
            const deleted = await req.Delete();
            Assert(
                deleted,
                `Finding 519 teardown: failed deleting terminal review request '${req.ID}' (status='${req.Status}'): ${req.LatestResult?.CompleteMessage ?? ''}`,
            );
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
    // W4L1: Every proposer writes through ledger + Frozen Test #8 + A36
    //
    // Finding 525 (501): `W4L1` (along with `W4L2` and `W4L3`) is the live
    // integration check proving `MJAIAgentLearningCycleProposalEntityServer.verifyBindApprovalRequestAsync`
    // sees the uncommitted `MJ: AI Agent Requests` row inside the active
    // `RunInEntityTransaction` on BOTH SQL Server and PostgreSQL: every call to
    // `EntityGraphOverlayStore.UpsertConcept`, `UpsertEdges`, and
    // `SaveDomainProposals` invokes `RecordCanonProposal` with `ReviewRequest`,
    // which inserts the `MJ: AI Agent Requests` row and then saves the linked
    // proposal with `ApprovalRequestID` in the same database transaction.
    // =========================================================================
    {
        Id: `${CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE}.W4L1`,
        Name: 'W4L1: Slice 4.2 + Frozen Test #8 + A36 — proposers write Proposed rows + neutral review requests atomically, refuse Read-only users, support Use users with concept-to-concept edges, and dry-run writes 0 rows',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];
            const edgeIDs: string[] = [];
            let proposerUserID: string | null = null;
            let graphID = '';

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L1 Ledger Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating test graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                graphID = graph.ID;
                created.push(graph);

                // Restricted non-Owner user with Use (not Approve) + a Read-only user (lacking Use, A36)
                const proposerUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L1 Proposer', suffix, created);
                proposerUserID = proposerUser.ID;
                await grantGraphPermission(ctx, graph.ID, proposerUser.ID, 'Use', created);

                const readOnlyUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L1 Reader', suffix, created);
                await grantGraphPermission(ctx, graph.ID, readOnlyUser.ID, 'Read', created);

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
                item.Text = 'Renewal Window is 30 days. Late Fee applies after Renewal Window.';
                item.Checksum = `chk-${suffix}`;
                Assert(await item.Save(), `Failed creating content item: ${item.LatestResult?.CompleteMessage ?? ''}`);
                created.push(item);

                const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
                chunk.NewRecord();
                chunk.ContentItemID = item.ID;
                chunk.Sequence = 0;
                chunk.Text = 'Renewal Window is 30 days. Late Fee applies after Renewal Window.';
                Assert(await chunk.Save(), `Failed creating content chunk: ${chunk.LatestResult?.CompleteMessage ?? ''}`);
                created.push(chunk);

                const overlayStore = new EntityGraphOverlayStore();

                // 0. Finding 420 (A36): run user without Use permission gets a plain refusal
                let readOnlyRefused = false;
                try {
                    await overlayStore.UpsertConcept(
                        graph.ID,
                        {
                            Name: `Unauthorized Term ${suffix}`,
                            ConceptType: 'Term',
                            AuthorityTier: null,
                            Confidence: 0.9,
                            Description: 'Must be refused for Read-only user.',
                            Specification: '',
                            Synonyms: [],
                            Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Renewal Window' }],
                        },
                        'Proposed',
                        readOnlyUser,
                        ctx.Provider,
                    );
                } catch (err) {
                    readOnlyRefused = String(err).includes('do not have permission to write');
                }
                Assert(readOnlyRefused, 'Finding 420 (A36): run user without Use permission must get a plain refusal');

                // 1. Frozen Test #8: EntityGraphOverlayStore refuses Approved writes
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

                // 2. Pipeline proposer with Use writes Proposed concept + initial SourcedFrom edge + ledger + review request atomically (414/417/418)
                const conceptName = `Renewal Window ${suffix}`;
                const extractedConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: conceptName,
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
                Assert(Boolean(conceptProposals[0].ApprovalRequestID), 'Finding 414: concept proposal must have ApprovalRequestID stamped in the same tx');

                const conceptReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(await conceptReq.InnerLoad(CompositeKey.FromID(conceptProposals[0].ApprovalRequestID!)), 'Concept review request must load');
                AssertEqual(conceptReq.RequestForUserID, null, 'Finding 416: Canon review request must be unassigned (RequestForUserID = null)');
                Assert(!String(conceptReq.Request ?? '').includes(conceptName), 'Finding 417: review request text must NOT contain hidden concept name');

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
                Assert(edgeRowsRes.Success && edgeRowsRes.Results.length === 1, 'Finding 418: UpsertConcept with citation must atomically persist 1 initial SourcedFrom edge');
                const persistedEdge = edgeRowsRes.Results[0];
                edgeIDs.push(persistedEdge.ID);
                created.push(persistedEdge);
                AssertEqual(persistedEdge.Status, 'Proposed', 'Pipeline SourcedFrom edge must be Proposed');

                const edgeProposals = await FindProposalsForGraphEdge(persistedEdge.ID, ctx.User, ctx.Provider);
                AssertEqual(edgeProposals.length, 1, 'Pipeline edge must appear in proposal ledger linked via AppliedGraphEdgeID');
                AssertEqual(edgeProposals[0].ProposalType, 'Create Graph Edge', 'Edge ProposalType must be Create Graph Edge');
                Assert(Boolean(edgeProposals[0].ApprovalRequestID), 'Finding 414: edge proposal must have ApprovalRequestID stamped in the same tx');

                // Finding 420 (A36): run user with Use ingests a second concept AND writes a concept-to-concept edge!
                const secondConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Late Fee ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.88,
                        Description: 'Fee charged after the renewal window closes.',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Late Fee applies after Renewal Window.' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(secondConceptID);
                const secondConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await secondConcept.InnerLoad(CompositeKey.FromID(secondConceptID)), 'Second concept must load');
                created.push(secondConcept);

                const c2cWritten = await overlayStore.UpsertEdges(
                    graph.ID,
                    secondConceptID,
                    [
                        {
                            EdgeTypeName: lookups.RelatedToEdgeTypeName,
                            SourceEntityName: 'MJ: Graph Concepts',
                            SourceRecordID: secondConceptID,
                            TargetEntityName: 'MJ: Graph Concepts',
                            TargetRecordID: extractedConceptID,
                            Weight: 0.8,
                            Confidence: 0.85,
                            Origin: 'Inferred',
                            Description: 'Late Fee follows Renewal Window',
                        },
                    ],
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                AssertEqual(c2cWritten, 1, 'Finding 420 (A36): run user with Use must successfully write concept-to-concept edges');

                const secondEdgesRes = await rv.RunView<MJGraphEdgeEntity>(
                    {
                        EntityName: 'MJ: Graph Edges',
                        ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [SourceRecordID] = '${EscapeSQLString(secondConceptID)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const se of secondEdgesRes.Results ?? []) {
                    edgeIDs.push(se.ID);
                    created.push(se);
                }

                // 3. Finding 421 / Frozen Test #8: Propose Canon Domains MUST exist unconditionally & dry run writes 0 concepts, 0 edges, 0 ledger rows
                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                const proposeAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Propose Canon Domains');
                Assert(Boolean(proposeAction), 'Finding 421: Propose Canon Domains action must exist in ActionEngineServer');

                const [conceptsBefore, edgesBefore, ledgerBefore] = await rv.RunViews(
                    [
                        { EntityName: 'MJ: Graph Concepts', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Graph Edges', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        { EntityName: PROPOSAL_LEDGER_ENTITY, Fields: ['ID'], ExtraFilter: `[PrimaryScopeRecordID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                    ],
                    ctx.User,
                );
                const dryRunResult = await ActionEngineServer.Instance.RunAction({
                    Action: proposeAction!,
                    ContextUser: proposerUser,
                    Filters: [],
                    Params: [{ Name: 'GraphName', Type: 'Input', Value: graph.Name }],
                });
                Assert(dryRunResult.Success, `Propose Canon Domains dry run must succeed: ${dryRunResult.Message}`);
                const [conceptsAfter, edgesAfter, ledgerAfter] = await rv.RunViews(
                    [
                        { EntityName: 'MJ: Graph Concepts', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        { EntityName: 'MJ: Graph Edges', Fields: ['ID'], ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                        { EntityName: PROPOSAL_LEDGER_ENTITY, Fields: ['ID'], ExtraFilter: `[PrimaryScopeRecordID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple', BypassCache: true },
                    ],
                    ctx.User,
                );
                AssertEqual(conceptsAfter.Results.length, conceptsBefore.Results.length, 'Frozen Test #8 / 421: dry run must write 0 concepts');
                AssertEqual(edgesAfter.Results.length, edgesBefore.Results.length, 'Frozen Test #8 / 421: dry run must write 0 edges');
                AssertEqual(ledgerAfter.Results.length, ledgerBefore.Results.length, 'Frozen Test #8 / 421: dry run must write 0 ledger rows');

                // Finding 727: also run ONE real non-dry run of Propose Canon Domains (DryRun=false)
                // end-to-end through ActionEngineServer and verify its stored requests carry canonDomainWriterVerified.
                const liveActionResult = await ActionEngineServer.Instance.RunAction({
                    Action: proposeAction!,
                    ContextUser: proposerUser,
                    Filters: [],
                    Params: [
                        { Name: 'GraphName', Type: 'Input', Value: graph.Name },
                        { Name: 'DryRun', Type: 'Input', Value: false },
                        { Name: 'MaxDomains', Type: 'Input', Value: 1 },
                    ],
                });
                Assert(liveActionResult.Success, `Finding 727: Propose Canon Domains live run (DryRun=false) must succeed: ${liveActionResult.Message}`);
                const liveConceptsRes = await rv.RunView<MJGraphConceptEntity>(
                    { EntityName: 'MJ: Graph Concepts', ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                Assert(liveConceptsRes.Success, `Finding 751: querying live concepts failed: ${liveConceptsRes.ErrorMessage}`);
                const existingConceptSet = new UUIDSet(conceptIDs);
                const newlyCreatedDomainConcepts = (liveConceptsRes.Results ?? []).filter(
                    (c) => !existingConceptSet.Has(c.ID),
                );
                Assert(
                    newlyCreatedDomainConcepts.length >= 1,
                    `Finding 727: Propose Canon Domains (DryRun=false) must create at least 1 Proposed Domain concept, got ${newlyCreatedDomainConcepts.length}`,
                );
                for (const lc of newlyCreatedDomainConcepts) {
                    conceptIDs.push(lc.ID);
                    created.push(lc);
                    AssertEqual(lc.Status, 'Proposed', 'Finding 727: action-created domain concept must be Proposed');
                }
                const liveEdgesRes = await rv.RunView<MJGraphEdgeEntity>(
                    { EntityName: 'MJ: Graph Edges', ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                Assert(liveEdgesRes.Success, `Finding 751: querying live edges failed: ${liveEdgesRes.ErrorMessage}`);
                const existingEdgeSet = new UUIDSet(edgeIDs);
                for (const le of liveEdgesRes.Results ?? []) {
                    if (!existingEdgeSet.Has(le.ID)) {
                        existingEdgeSet.Add(le.ID);
                        edgeIDs.push(le.ID);
                        created.push(le);
                    }
                }
                const actionDomainProps = await FindProposalsForGraphConcept(newlyCreatedDomainConcepts[0].ID, ctx.User, ctx.Provider);
                AssertEqual(actionDomainProps.length, 1, 'Finding 727: action-created domain concept must link 1 ledger proposal');
                Assert(Boolean(actionDomainProps[0].ApprovalRequestID), 'Finding 727: action-created domain concept must link an ApprovalRequestID');
                const actionDomainReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(
                    await actionDomainReq.InnerLoad(CompositeKey.FromID(actionDomainProps[0].ApprovalRequestID!)),
                    'Finding 727: action-created domain review request must load',
                );
                const actionDomainSchema = JSON.parse(String(actionDomainReq.ResponseSchema ?? '{}')) as Record<string, unknown>;
                AssertEqual(
                    actionDomainSchema['canonDomainWriterVerified'],
                    true,
                    'Finding 727: action-created domain review request must carry canonDomainWriterVerified=true',
                );

                // 4. DomainProposalWriter (SaveDomainProposals) writes Proposed concept + edge + ledger + review requests atomically
                const targetEntity = ctx.Provider.EntityByName('MJ: Graphs')!;
                const domainName = `Billing Domain ${suffix}`;
                const savedDomains = await SaveDomainProposals(
                    graph,
                    [
                        {
                            Name: domainName,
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
                AssertEqual(savedDomains.ConceptApprovalRequestIDs?.length ?? 0, 1, 'Finding 414: Domain concept proposal must raise 1 review request');
                AssertEqual(savedDomains.EdgeApprovalRequestIDs?.length ?? 0, 1, 'Finding 414: Describes edge proposal must raise 1 review request');

                const domainConceptID = savedDomains.ConceptIDs[0];
                conceptIDs.push(domainConceptID);
                const domainConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await domainConcept.InnerLoad(CompositeKey.FromID(domainConceptID)), 'Domain concept must load');
                created.push(domainConcept);
                AssertEqual(domainConcept.Status, 'Proposed', 'Domain proposer must write Status = Proposed');

                const domainProposals = await FindProposalsForGraphConcept(domainConceptID, ctx.User, ctx.Provider);
                AssertEqual(domainProposals.length, 1, 'Domain concept must link back to its ledger proposal');
                AssertEqual(domainProposals[0].SamplerStrategy, 'DBAutoDoc', 'Domain proposer SamplerStrategy must be DBAutoDoc');
                Assert(Boolean(domainProposals[0].ApprovalRequestID), 'Domain concept proposal must link ApprovalRequestID');

                const domainReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(await domainReq.InnerLoad(CompositeKey.FromID(domainProposals[0].ApprovalRequestID!)), 'Domain review request must load');
                AssertEqual(domainReq.RequestForUserID, null, 'Domain review request must be unassigned');
                Assert(!String(domainReq.Request ?? '').includes(domainName), 'Finding 417: Domain review request text must omit concept name');
                // Finding 715: real DB row from SaveDomainProposals MUST carry serverCreated + canonDomainWriterVerified,
                // and re-resolving the stored proposal's facts must yield Verified Active / GeneralReference (not EmployeeStatement).
                const domainReqSchema = JSON.parse(String(domainReq.ResponseSchema ?? '{}')) as Record<string, unknown>;
                AssertEqual(domainReqSchema['serverCreated'], true, 'Finding 715: Domain review request schema must carry serverCreated=true');
                AssertEqual(
                    domainReqSchema['canonDomainWriterVerified'],
                    true,
                    'Finding 715: Domain review request schema must carry canonDomainWriterVerified=true on real DB save',
                );
                const domainEdgeReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(
                    await domainEdgeReq.InnerLoad(CompositeKey.FromID(savedDomains.EdgeApprovalRequestIDs![0])),
                    'Domain edge review request must load',
                );
                const domainEdgeReqSchema = JSON.parse(String(domainEdgeReq.ResponseSchema ?? '{}')) as Record<string, unknown>;
                AssertEqual(
                    domainEdgeReqSchema['canonDomainWriterVerified'],
                    true,
                    'Finding 715: Domain edge review request schema must carry canonDomainWriterVerified=true on real DB save',
                );
                const resolvedDomainFacts = await ResolveAuthoritativeProposalFacts(
                    {
                        ProposalID: domainProposals[0].ID,
                        ProposalType: domainProposals[0].ProposalType,
                        GraphID: graph.ID,
                        AppliedGraphConceptID: domainConceptID,
                        ProposerUserID: proposerUser.ID,
                        ProposerUser: proposerUser,
                    },
                    ctx.Provider,
                );
                AssertEqual(
                    resolvedDomainFacts.DerivedSourceTrustCeiling,
                    'Verified Active',
                    'Finding 715: stored domain proposal trust ceiling must be Verified Active',
                );
                Assert(
                    resolvedDomainFacts.SourceKind !== 'EmployeeStatement',
                    `Finding 715: stored domain proposal SourceKind must not fall back to EmployeeStatement, got '${resolvedDomainFacts.SourceKind}'`,
                );
                AssertEqual(
                    resolvedDomainFacts.SourceKind,
                    'GeneralReference',
                    'Finding 715: stored domain proposal SourceKind must be GeneralReference',
                );
                AssertEqual(
                    resolvedDomainFacts.SourcesVerifiedFromDb,
                    true,
                    'Finding 715: stored domain proposal sources must verify from DB',
                );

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
                if (graphID) {
                    await deleteProposalsAndRequestsForGraph(ctx, graphID, conceptIDs, edgeIDs);
                }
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
        Name: 'W4L2: Slice 4.2 + D68 + §5.3 + 415/416/419/424 — restricted steward settles proposal via client boundary (refusing self-settlement & non-client settlement), approves SourcedFrom edge in same tx, never wakes any agent',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];
            const edgeIDs: string[] = [];
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            let graphID = '';

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L2 Settlement Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                graphID = graph.ID;
                created.push(graph);

                // Separate proposer (Use) and restricted steward (Approve, UI/Developer role, NOT Owner, NOT proposer!)
                const proposerUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L2 Proposer', suffix, created);
                await grantGraphPermission(ctx, graph.ID, proposerUser.ID, 'Use', created);

                const stewardUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L2 Steward', suffix, created);
                await grantGraphPermission(ctx, graph.ID, stewardUser.ID, 'Approve', created);

                // Finding 477: non-Owner user WITHOUT Approve (UI role — NOT Developer which holds global Graph: Approve Edges — plus Read only on graph) must be refused when attempting to settle
                const readerOnlyUser = await createRestrictedUser(ctx, lookups.UIRoleID, 'UI', 'W4L2 ReaderOnly', suffix, created);
                await grantGraphPermission(ctx, graph.ID, readerOnlyUser.ID, 'Read', created);

                const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                source.NewRecord();
                source.Name = `W4L2 Source ${suffix}`;
                source.URL = `https://example.test/w4l2/${suffix}`;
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
                item.Name = `W4L2 Item ${suffix}`;
                item.URL = `https://example.test/w4l2/${suffix}/doc`;
                item.Text = 'Approve Me and Reject Me concepts.';
                item.Checksum = `chk-w4l2-${suffix}`;
                Assert(await item.Save(), `Failed creating content item: ${item.LatestResult?.CompleteMessage ?? ''}`);
                created.push(item);

                const chunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
                chunk.NewRecord();
                chunk.ContentItemID = item.ID;
                chunk.Sequence = 0;
                chunk.Text = 'Approve Me and Reject Me concepts.';
                Assert(await chunk.Save(), `Failed creating content chunk: ${chunk.LatestResult?.CompleteMessage ?? ''}`);
                created.push(chunk);

                const overlayStore = new EntityGraphOverlayStore();
                const rejectConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Reject Me ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Should become Rejected',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Reject Me' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(rejectConceptID);
                const rejectConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await rejectConceptRef.InnerLoad(CompositeKey.FromID(rejectConceptID)), 'Reject concept must load');
                created.push(rejectConceptRef);

                const approveConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Approve Me ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Initial description',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Approve Me' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(approveConceptID);
                const approveConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await approveConceptRef.InnerLoad(CompositeKey.FromID(approveConceptID)), 'Approve concept must load');
                created.push(approveConceptRef);

                // Finding 503: non-Owner WITH Approve on the graph who proposes a concept must ALSO be
                // refused when attempting to approve their own proposal!
                const stewardSelfConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Steward Self Proposed ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Proposed by non-Owner steward with Approve',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Steward Self Proposed' }],
                    },
                    'Proposed',
                    stewardUser,
                    ctx.Provider,
                );
                conceptIDs.push(stewardSelfConceptID);
                const stewardSelfConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await stewardSelfConceptRef.InnerLoad(CompositeKey.FromID(stewardSelfConceptID)), 'Steward self-proposed concept must load');
                created.push(stewardSelfConceptRef);

                // Finding 499: dedicated concept for live concurrent settlement across two independent DB connections
                const concurrentConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Concurrent Settle ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Target for live concurrent settlement check',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Concurrent Settle' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(concurrentConceptID);
                const concurrentConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await concurrentConceptRef.InnerLoad(CompositeKey.FromID(concurrentConceptID)), 'Concurrent settle concept must load');
                created.push(concurrentConceptRef);

                // Finding 533: dedicated concept for live concurrent withdraw-versus-approve across two DB connections
                const withdrawRaceConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Withdraw Race ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Target for live concurrent withdraw-vs-approve check',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Withdraw Race' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(withdrawRaceConceptID);
                const withdrawRaceConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await withdrawRaceConceptRef.InnerLoad(CompositeKey.FromID(withdrawRaceConceptID)), 'Withdraw race concept must load');
                created.push(withdrawRaceConceptRef);

                // Finding 535: dedicated concepts for live direct SettleCanonProposal Approved AND Rejected request-close parity
                const directApproveConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Direct Approve ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Target for direct SettleCanonProposal Approved request-close parity',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Direct Approve' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(directApproveConceptID);
                const directApproveConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await directApproveConceptRef.InnerLoad(CompositeKey.FromID(directApproveConceptID)), 'Direct approve concept must load');
                created.push(directApproveConceptRef);

                const directRejectConceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: `Direct Reject ${suffix}`,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.9,
                        Description: 'Target for direct SettleCanonProposal Rejected request-close parity',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Direct Reject' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(directRejectConceptID);
                const directRejectConceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await directRejectConceptRef.InnerLoad(CompositeKey.FromID(directRejectConceptID)), 'Direct reject concept must load');
                created.push(directRejectConceptRef);

                const allEdgesRes = await rv.RunView<MJGraphEdgeEntity>(
                    { EntityName: 'MJ: Graph Edges', ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}'`, ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                for (const e of allEdgesRes.Results ?? []) {
                    edgeIDs.push(e.ID);
                    created.push(e);
                }

                const [rejectProp] = await FindProposalsForGraphConcept(rejectConceptID, ctx.User, ctx.Provider);
                const [approveProp] = await FindProposalsForGraphConcept(approveConceptID, ctx.User, ctx.Provider);
                const [stewardSelfProp] = await FindProposalsForGraphConcept(stewardSelfConceptID, ctx.User, ctx.Provider);
                const [concurrentProp] = await FindProposalsForGraphConcept(concurrentConceptID, ctx.User, ctx.Provider);
                const [withdrawRaceProp] = await FindProposalsForGraphConcept(withdrawRaceConceptID, ctx.User, ctx.Provider);
                const [directApproveProp] = await FindProposalsForGraphConcept(directApproveConceptID, ctx.User, ctx.Provider);
                const [directRejectProp] = await FindProposalsForGraphConcept(directRejectConceptID, ctx.User, ctx.Provider);
                Assert(
                    Boolean(
                        rejectProp?.ApprovalRequestID &&
                            approveProp?.ApprovalRequestID &&
                            stewardSelfProp?.ApprovalRequestID &&
                            concurrentProp?.ApprovalRequestID &&
                            withdrawRaceProp?.ApprovalRequestID &&
                            directApproveProp?.ApprovalRequestID &&
                            directRejectProp?.ApprovalRequestID,
                    ),
                    'All concepts must have linked proposals and review requests from proposer',
                );

                // Finding 503: capture a stale 'Awaiting Approval' handle BEFORE the first settlement so we can
                // verify SettleCanonProposal's own DB status guard refuses a direct second call even with a stale handle.
                const staleApprovePropHandle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                Assert(await staleApprovePropHandle.InnerLoad(CompositeKey.FromID(approveProp.ID)), 'Stale approve proposal handle must load');
                AssertEqual(staleApprovePropHandle.Status, 'Awaiting Approval', 'Stale handle must start Awaiting Approval');

                // Finding 424: attempting to settle OUTSIDE RunInClientCrudBoundary must be refused and return false
                const nonClientReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await nonClientReq.InnerLoad(CompositeKey.FromID(rejectProp.ApprovalRequestID!)), 'Reject request must load for steward');
                nonClientReq.Status = 'Rejected';
                nonClientReq.Response = 'Automated attempt';
                AssertEqual(await nonClientReq.Save(), false, 'Finding 424: settling outside client CRUD boundary must be refused');

                // Finding 416: proposer attempting to settle their own proposal must be refused
                const selfReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', proposerUser);
                Assert(await selfReq.InnerLoad(CompositeKey.FromID(approveProp.ApprovalRequestID!)), 'Approve request must load for proposer');
                selfReq.Status = 'Approved';
                const selfSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => selfReq.Save());
                AssertEqual(selfSaved, false, 'Finding 416: proposer must NEVER be allowed to settle their own proposal');

                // Finding 503: non-Owner WITH Approve permission who proposed a concept must ALSO be refused self-approval!
                const stewardSelfReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await stewardSelfReq.InnerLoad(CompositeKey.FromID(stewardSelfProp.ApprovalRequestID!)), 'Steward self-proposed request must load for steward');
                stewardSelfReq.Status = 'Approved';
                const stewardSelfSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => stewardSelfReq.Save());
                AssertEqual(stewardSelfSaved, false, 'Finding 503: non-Owner holding Approve on the graph must STILL be refused from approving their own proposal');
                const [stewardSelfPropAfter] = await FindProposalsForGraphConcept(stewardSelfConceptID, ctx.User, ctx.Provider);
                AssertEqual(stewardSelfPropAfter.Status, 'Awaiting Approval', 'Finding 503: steward self-proposed proposal must remain Awaiting Approval after refusal');
                const stewardSelfConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await stewardSelfConceptAfter.InnerLoad(CompositeKey.FromID(stewardSelfConceptID)), 'Steward self-proposed concept must still exist');
                AssertEqual(stewardSelfConceptAfter.Status, 'Proposed', 'Finding 503: steward self-proposed concept must remain Proposed after refusal');

                // Finding 477: non-Owner without Approve (Read only) attempting to approve must be refused
                const noApproveReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', readerOnlyUser);
                Assert(await noApproveReq.InnerLoad(CompositeKey.FromID(approveProp.ApprovalRequestID!)), 'Approve request must load for reader-only user');
                noApproveReq.Status = 'Approved';
                const noApproveSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => noApproveReq.Save());
                AssertEqual(noApproveSaved, false, 'Finding 477: non-Owner without Approve on the graph must be refused when settling a proposal');

                // Snapshot agent runs & AgentWake routines before steward settlement
                const runsBefore = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID'], ExtraFilter: `[AgentID] = '${CANON_REVIEWER_AGENT_ID}'`, ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );
                const wakesBefore = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: User Routines', Fields: ['ID'], ExtraFilter: "[RoutineType] = 'AgentWake'", ResultType: 'simple', BypassCache: true },
                    ctx.User,
                );

                // 1. Restricted steward rejects via MJAIAgentRequestEntityServer.Save() inside RunInClientCrudBoundary
                const rejectReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await rejectReq.InnerLoad(CompositeKey.FromID(rejectProp.ApprovalRequestID!)), 'Reject request must load for steward');
                rejectReq.Status = 'Rejected';
                rejectReq.Response = 'Duplicate of existing concept';
                const rejectedSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => rejectReq.Save());
                Assert(rejectedSaved, `Failed rejecting request as steward: ${rejectReq.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(rejectReq.ResumingAgentRunID, null, 'Settling proposal request must NEVER populate ResumingAgentRunID');

                const rejectedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await rejectedConcept.InnerLoad(CompositeKey.FromID(rejectConceptID)), 'Reloaded reject concept must exist');
                AssertEqual(rejectedConcept.Status, 'Rejected', 'D68: rejecting proposal via request must leave graph concept Rejected');

                const [reloadedRejectProp] = await FindProposalsForGraphConcept(rejectConceptID, ctx.User, ctx.Provider);
                AssertEqual(reloadedRejectProp.Status, 'Rejected', 'Proposal status must transition to Rejected');

                // 2. Restricted steward approves with wording edit via MJAIAgentRequestEntityServer.Save() inside RunInClientCrudBoundary
                const approveReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await approveReq.InnerLoad(CompositeKey.FromID(approveProp.ApprovalRequestID!)), 'Approve request must load for steward');
                approveReq.Status = 'Approved';
                approveReq.ResponseData = JSON.stringify({ description: `Steward refined description ${suffix}` });
                const approvedSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => approveReq.Save());
                Assert(approvedSaved, `Failed approving request as steward: ${approveReq.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(approveReq.ResumingAgentRunID, null, 'Approving proposal request must NEVER populate ResumingAgentRunID');

                const approvedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await approvedConcept.InnerLoad(CompositeKey.FromID(approveConceptID)), 'Reloaded approve concept must exist');
                AssertEqual(approvedConcept.Status, 'Approved', 'Approving proposal via request must transition graph concept to Approved');
                AssertEqual(approvedConcept.Description, `Steward refined description ${suffix}`, 'Human wording edit must apply on approval');
                AssertEqual(approvedConcept.ApprovalMode, 'Person', 'D42: ApprovalMode must be stamped Person');
                Assert(UUIDsEqual(approvedConcept.ApprovedByUserID, stewardUser.ID), 'D42: ApprovedByUserID must match restricted steward');

                // Finding 419 (A35): approving the concept must ALSO approve its Inferred+Proposed SourcedFrom edge in the same tx
                const approvedSourcedRes = await rv.RunView<MJGraphEdgeEntity>(
                    {
                        EntityName: 'MJ: Graph Edges',
                        ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [SourceRecordID] = '${EscapeSQLString(approveConceptID)}' AND [EdgeType] = 'SourcedFrom'`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                Assert(approvedSourcedRes.Success && approvedSourcedRes.Results.length === 1, 'Expected 1 SourcedFrom edge on approved concept');
                AssertEqual(approvedSourcedRes.Results[0].Status, 'Approved', 'Finding 419 (A35): approving concept must approve its Proposed SourcedFrom edge');

                const [reloadedApproveProp] = await FindProposalsForGraphConcept(approveConceptID, ctx.User, ctx.Provider);
                AssertEqual(reloadedApproveProp.Status, 'Applied', 'Proposal status must transition to Applied');
                Assert(reloadedApproveProp.AppliedAt != null, 'Proposal AppliedAt must be stamped');

                // Findings 477, 480 & 503: attempting a second settlement on the already-Applied proposal/request must be refused!
                const secondSettleReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await secondSettleReq.InnerLoad(CompositeKey.FromID(approveProp.ApprovalRequestID!)), 'Already-approved request must load for double-settle check');
                secondSettleReq.Status = 'Rejected';
                const secondSettleSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => secondSettleReq.Save());
                AssertEqual(secondSettleSaved, false, 'Findings 477 & 480: second settlement of an already-Applied proposal request must be refused');

                // Finding 503: call SettleCanonProposal DIRECTLY a second time (both on the reloaded Applied proposal AND
                // on the stale pre-captured Awaiting Approval handle!) to prove the proposal status guard + SQL lock itself refuses!
                let directReloadedRefused = false;
                try {
                    await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        SettleCanonProposal(reloadedApproveProp, 'Rejected', stewardUser, ctx.Provider),
                    );
                } catch (err) {
                    directReloadedRefused = String(err).includes("only proposals in 'Awaiting Approval' status may be settled");
                }
                Assert(directReloadedRefused, 'Finding 503: direct SettleCanonProposal on already-Applied proposal must be refused by proposal status guard');

                let directStaleRefused = false;
                try {
                    await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        SettleCanonProposal(staleApprovePropHandle, 'Rejected', stewardUser, ctx.Provider),
                    );
                } catch (err) {
                    directStaleRefused = String(err).includes("only proposals in 'Awaiting Approval' status may be settled");
                }
                Assert(directStaleRefused, 'Finding 503: direct SettleCanonProposal with stale Awaiting Approval handle must be refused by locked DB status read');

                const [propAfterSecondSettle] = await FindProposalsForGraphConcept(approveConceptID, ctx.User, ctx.Provider);
                AssertEqual(propAfterSecondSettle.Status, 'Applied', 'Proposal must remain Applied after refused second settlement');

                // Findings 499 & 524: live concurrent settlement against the real DB using two independent
                // provider instances (separate physical DB connections/transactions contending on
                // WITH (UPDLOCK, ROWLOCK) / FOR UPDATE): EXACTLY ONE succeeds, EXACTLY ONE is refused
                // specifically with `"only proposals in 'Awaiting Approval'"`, and the graph holds
                // EXACTLY ONE applied change afterwards. Dispose the second provider in `finally` on
                // both SQL Server and PostgreSQL.
                let secondProvider: IMetadataProvider | null = null;
                let secondDisposableProvider: { Dispose: () => Promise<void> } | null = null;
                try {
                    if (ctx.Provider instanceof SQLServerDataProvider) {
                        const mssqlSecond = new SQLServerDataProvider();
                        secondDisposableProvider = mssqlSecond;
                        await mssqlSecond.Config(
                            new SQLServerProviderConfigData(
                                ctx.Provider.ConfigData.ConnectionPool,
                                ctx.Schema ?? ctx.Provider.ConfigData.MJCoreSchemaName ?? '__mj',
                                0,
                                undefined,
                                undefined,
                                false,
                            ),
                            ctx.Provider,
                        );
                        secondProvider = mssqlSecond;
                    } else if (ctx.Provider instanceof PostgreSQLDataProvider) {
                        const pgSecond = new PostgreSQLDataProvider();
                        secondDisposableProvider = pgSecond;
                        await pgSecond.Config(
                            new PostgreSQLProviderConfigData(
                                ctx.Provider.ConfigData.ConnectionConfig,
                                ctx.Schema ?? ctx.Provider.ConfigData.MJCoreSchemaName ?? '__mj',
                                0,
                                undefined,
                                undefined,
                                false,
                            ),
                            ctx.Provider,
                        );
                        secondProvider = pgSecond;
                    }
                    const concurrentProviderB = secondProvider ?? ctx.Provider;
                    const concHandleA = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                    Assert(await concHandleA.InnerLoad(CompositeKey.FromID(concurrentProp.ID)), 'Concurrent proposal handle A must load');
                    const concHandleB = await concurrentProviderB.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                    Assert(await concHandleB.InnerLoad(CompositeKey.FromID(concurrentProp.ID)), 'Concurrent proposal handle B must load');

                    const concurrentOutcomes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        Promise.allSettled([
                            SettleCanonProposal(concHandleA, 'Approved', stewardUser, ctx.Provider),
                            SettleCanonProposal(concHandleB, 'Rejected', stewardUser, concurrentProviderB),
                        ]),
                    );
                    const fulfilledConc = concurrentOutcomes.filter((o) => o.status === 'fulfilled');
                    const rejectedConc = concurrentOutcomes.filter((o) => o.status === 'rejected');
                    AssertEqual(fulfilledConc.length, 1, 'Finding 499/524: concurrent SettleCanonProposal calls against real DB must have EXACTLY 1 winner');
                    AssertEqual(rejectedConc.length, 1, 'Finding 499/524: concurrent SettleCanonProposal calls against real DB must refuse the losing caller');

                    const loserMessage =
                        rejectedConc[0].status === 'rejected'
                            ? rejectedConc[0].reason instanceof Error
                                ? rejectedConc[0].reason.message
                                : String(rejectedConc[0].reason)
                            : '';
                    Assert(
                        loserMessage.includes("only proposals in 'Awaiting Approval'"),
                        `Finding 524: losing concurrent settlement must fail with the "only proposals in 'Awaiting Approval'" refusal, got: ${loserMessage}`,
                    );

                    const winningDecision = fulfilledConc[0].status === 'fulfilled' ? fulfilledConc[0].value.Decision : null;
                    const concProposalsAfter = await FindProposalsForGraphConcept(concurrentConceptID, ctx.User, ctx.Provider);
                    AssertEqual(concProposalsAfter.length, 1, 'Finding 524: graph concept must have exactly 1 proposal row after concurrent settlement');
                    const [concPropAfter] = concProposalsAfter;
                    const concConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                    Assert(await concConceptAfter.InnerLoad(CompositeKey.FromID(concurrentConceptID)), 'Concurrent concept must load after settlement');
                    const concEdgesAfterRes = await rv.RunView<MJGraphEdgeEntity>(
                        {
                            EntityName: 'MJ: Graph Edges',
                            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [SourceRecordID] = '${EscapeSQLString(concurrentConceptID)}' AND [EdgeType] = 'SourcedFrom'`,
                            ResultType: 'simple',
                            BypassCache: true,
                        },
                        ctx.User,
                    );
                    Assert(concEdgesAfterRes.Success && concEdgesAfterRes.Results.length === 1, 'Finding 524: concurrent concept must hold exactly 1 SourcedFrom edge');
                    if (winningDecision === 'Approved') {
                        AssertEqual(concPropAfter.Status, 'Applied', 'Finding 499/524: winning Approved settlement must leave proposal Applied');
                        Assert(concPropAfter.AppliedAt != null, 'Finding 524: winning Approved settlement must stamp AppliedAt on the single proposal');
                        AssertEqual(concConceptAfter.Status, 'Approved', 'Finding 499/524: winning Approved settlement must leave concept Approved');
                        Assert(concConceptAfter.ApprovedAt != null, 'Finding 524: winning Approved settlement must stamp ApprovedAt once');
                        Assert(UUIDsEqual(concConceptAfter.ApprovedByUserID, stewardUser.ID), 'Finding 524: winning Approved settlement must record steward as ApprovedByUserID');
                        AssertEqual(concEdgesAfterRes.Results[0].Status, 'Approved', 'Finding 524: winning Approved settlement must approve the single SourcedFrom edge');
                    } else {
                        AssertEqual(concPropAfter.Status, 'Rejected', 'Finding 499/524: winning Rejected settlement must leave proposal Rejected');
                        AssertEqual(concPropAfter.AppliedAt, null, 'Finding 524: winning Rejected settlement must NOT stamp AppliedAt');
                        AssertEqual(concConceptAfter.Status, 'Rejected', 'Finding 499/524: winning Rejected settlement must leave concept Rejected');
                        AssertEqual(concConceptAfter.ApprovedAt, null, 'Finding 524: winning Rejected settlement must NOT stamp ApprovedAt');
                        AssertEqual(concEdgesAfterRes.Results[0].Status, 'Proposed', 'Finding 524: winning Rejected settlement must leave SourcedFrom edge unapproved (losing Approved did not apply)');
                    }

                    // Finding 535: direct SettleCanonProposal closes the linked review request with matching
                    // responded status (Approved / Rejected) and ResponseByUserID = settling steward!
                    const directApproveHandle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                    Assert(await directApproveHandle.InnerLoad(CompositeKey.FromID(directApproveProp.ID)), 'Direct approve proposal must load');
                    const directApproveRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        SettleCanonProposal(directApproveHandle, 'Approved', stewardUser, ctx.Provider),
                    );
                    AssertEqual(directApproveRes.Settled, true, 'Finding 535: direct SettleCanonProposal Approved must settle');
                    const directApproveReqAfter = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                    Assert(await directApproveReqAfter.InnerLoad(CompositeKey.FromID(directApproveProp.ApprovalRequestID!)), 'Direct approve linked request must load');
                    AssertEqual(directApproveReqAfter.Status, 'Approved', 'Finding 535: direct Approved settlement must close linked request as Approved');
                    Assert(UUIDsEqual(directApproveReqAfter.ResponseByUserID, stewardUser.ID), 'Finding 535: direct Approved settlement must stamp ResponseByUserID = settling steward');

                    const directRejectHandle = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                    Assert(await directRejectHandle.InnerLoad(CompositeKey.FromID(directRejectProp.ID)), 'Direct reject proposal must load');
                    const directRejectRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        SettleCanonProposal(directRejectHandle, 'Rejected', stewardUser, ctx.Provider),
                    );
                    AssertEqual(directRejectRes.Settled, true, 'Finding 535: direct SettleCanonProposal Rejected must settle');
                    const directRejectReqAfter = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                    Assert(await directRejectReqAfter.InnerLoad(CompositeKey.FromID(directRejectProp.ApprovalRequestID!)), 'Direct reject linked request must load');
                    AssertEqual(directRejectReqAfter.Status, 'Rejected', 'Finding 535: direct Rejected settlement must close linked request as Rejected');
                    Assert(UUIDsEqual(directRejectReqAfter.ResponseByUserID, stewardUser.ID), 'Finding 535: direct Rejected settlement must stamp ResponseByUserID = settling steward');

                    // Finding 533: live concurrent withdraw-versus-approve across two independent DB connections —
                    // EXACTLY ONE wins and the graph concept + proposal row + linked request agree afterwards!
                    const withdrawRaceHandleB = await concurrentProviderB.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, stewardUser);
                    Assert(await withdrawRaceHandleB.InnerLoad(CompositeKey.FromID(withdrawRaceProp.ID)), 'Withdraw race proposal handle B must load');
                    const withdrawVsApproveOutcomes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                        Promise.allSettled([
                            WithdrawCanonProposal(withdrawRaceProp.ID, proposerUser, ctx.Provider),
                            SettleCanonProposal(withdrawRaceHandleB, 'Approved', stewardUser, concurrentProviderB),
                        ]),
                    );
                    const fulfilledWva = withdrawVsApproveOutcomes.filter((o) => o.status === 'fulfilled');
                    const rejectedWva = withdrawVsApproveOutcomes.filter((o) => o.status === 'rejected');
                    AssertEqual(fulfilledWva.length, 1, 'Finding 533: concurrent withdraw-vs-approve must have EXACTLY 1 winner');
                    AssertEqual(rejectedWva.length, 1, 'Finding 533: concurrent withdraw-vs-approve must refuse the losing operation');

                    const [wvaPropAfter] = await FindProposalsForGraphConcept(withdrawRaceConceptID, ctx.User, ctx.Provider);
                    const wvaConceptAfter = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                    Assert(await wvaConceptAfter.InnerLoad(CompositeKey.FromID(withdrawRaceConceptID)), 'Withdraw race concept must load after race');
                    const wvaReqAfter = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                    Assert(await wvaReqAfter.InnerLoad(CompositeKey.FromID(withdrawRaceProp.ApprovalRequestID!)), 'Withdraw race request must load after race');

                    if (withdrawVsApproveOutcomes[0].status === 'fulfilled') {
                        // Withdraw won
                        AssertEqual(wvaPropAfter.Status, 'Rolled Back', 'Finding 533: winning withdraw must leave proposal Rolled Back');
                        AssertEqual(wvaPropAfter.HumanOverruleReason, CANON_PROPOSAL_WITHDRAWN_REASON, 'Finding 539: winning withdraw must stamp HumanOverruleReason = Withdrawn');
                        AssertEqual(wvaConceptAfter.Status, 'Proposed', 'Finding 533: winning withdraw must leave graph concept Proposed');
                        AssertEqual(wvaReqAfter.Status, 'Canceled', 'Finding 533: winning withdraw must cancel linked approval request');
                    } else {
                        // Approve won
                        AssertEqual(wvaPropAfter.Status, 'Applied', 'Finding 533: winning approve must leave proposal Applied (never overwritten by concurrent withdraw)');
                        AssertEqual(wvaConceptAfter.Status, 'Approved', 'Finding 533: winning approve must leave graph concept Approved');
                        AssertEqual(wvaReqAfter.Status, 'Approved', 'Finding 533/535: winning approve must close linked approval request as Approved');
                        Assert(UUIDsEqual(wvaReqAfter.ResponseByUserID, stewardUser.ID), 'Finding 535: winning approve must record steward as ResponseByUserID');
                    }
                } finally {
                    if (secondDisposableProvider) {
                        await secondDisposableProvider.Dispose();
                    }
                }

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
                if (graphID) {
                    await deleteProposalsAndRequestsForGraph(ctx, graphID, conceptIDs, edgeIDs);
                }
                await cleanupEntities(created);
            }
        },
    },

    // =========================================================================
    // W4L3: D43 Source Retraction end-to-end through EntityGraphOverlayStore
    // =========================================================================
    {
        Id: `${CANON_WAVE4_PROPOSAL_LEDGER_BUNDLE}.W4L3`,
        Name: 'W4L3: D43 + A34/A35 end-to-end — overlay store -> steward approve -> retract -> re-retract as restricted user keeps Approved Canon concept with 1 neutral review request, and attach_source requires a live SourcedFrom edge',
        Fn: async (ctx) => {
            LoadGraphEdgeProviders();
            await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const lookups = await resolveLookups(ctx);
            const suffix = Math.random().toString(36).slice(2, 10);
            const created: BaseEntity[] = [];
            const conceptIDs: string[] = [];
            const edgeIDs: string[] = [];
            let graphID = '';

            try {
                const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
                graph.NewRecord();
                graph.Name = `W4L3 D43 Canon Graph ${suffix}`;
                graph.GraphTypeID = lookups.CanonGraphTypeID;
                graph.Status = 'Active';
                Assert(await graph.Save(), `Failed creating Canon graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
                graphID = graph.ID;
                created.push(graph);

                // Separate proposer (Use), steward (Approve), and restricted user (Use) for re-retraction
                const proposerUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L3 Proposer', suffix, created);
                await grantGraphPermission(ctx, graph.ID, proposerUser.ID, 'Use', created);

                const stewardUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L3 Steward', suffix, created);
                await grantGraphPermission(ctx, graph.ID, stewardUser.ID, 'Approve', created);

                const restrictedUser = await createRestrictedUser(ctx, lookups.DeveloperRoleID, 'Developer', 'W4L3 Restricted', suffix, created);
                await grantGraphPermission(ctx, graph.ID, restrictedUser.ID, 'Use', created);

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

                const replacementChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
                replacementChunk.NewRecord();
                replacementChunk.ContentItemID = item.ID;
                replacementChunk.Sequence = 1;
                replacementChunk.Text = '2026 Bylaws §4.2 confirms Board Quorum is a simple majority.';
                Assert(await replacementChunk.Save(), `Failed creating replacement chunk: ${replacementChunk.LatestResult?.CompleteMessage ?? ''}`);
                created.push(replacementChunk);

                // 1. End-to-end creation through EntityGraphOverlayStore as proposerUser
                const conceptName = `Board Quorum ${suffix}`;
                const overlayStore = new EntityGraphOverlayStore();
                const conceptID = await overlayStore.UpsertConcept(
                    graph.ID,
                    {
                        Name: conceptName,
                        ConceptType: 'Term',
                        AuthorityTier: null,
                        Confidence: 0.92,
                        Description: 'Simple majority of seated directors.',
                        Specification: '',
                        Synonyms: [],
                        Citations: [{ ContentItemID: item.ID, ChunkID: chunk.ID, AuthorityTier: null, Excerpt: 'Board Quorum is 50 percent plus one.' }],
                    },
                    'Proposed',
                    proposerUser,
                    ctx.Provider,
                );
                conceptIDs.push(conceptID);
                const conceptRef = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await conceptRef.InnerLoad(CompositeKey.FromID(conceptID)), 'Proposed concept must load');
                created.push(conceptRef);

                // 2. Restricted steward with Approve (NOT proposer!) approves via client CRUD boundary -> approves concept + SourcedFrom edge
                const [creationProposal] = await FindProposalsForGraphConcept(conceptID, ctx.User, ctx.Provider);
                Assert(Boolean(creationProposal?.ApprovalRequestID), 'Creation proposal must have ApprovalRequestID');
                const approveReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await approveReq.InnerLoad(CompositeKey.FromID(creationProposal.ApprovalRequestID!)), 'Creation review request must load for steward');
                approveReq.Status = 'Approved';
                const approvedOk = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => approveReq.Save());
                Assert(approvedOk, `Steward approval must succeed: ${approveReq.LatestResult?.CompleteMessage ?? ''}`);

                // 3. Retract the sole chunk as proposerUser -> edge deleted, concept KEPT Approved, 1 D43 review request raised
                const retractor = new GraphEvidenceRetractor(ctx.Provider, proposerUser);
                const result = await retractor.RetractChunks([chunk.ID]);
                AssertEqual(result.EdgesRemoved, 1, 'D43: SourcedFrom evidence edge must be removed');
                AssertEqual(result.ConceptsRemoved, 0, 'D43: Approved Canon concept must NEVER be auto-deleted');
                AssertEqual(result.ReviewRequestsRaised, 1, 'D43: exactly 1 Source Retraction review request must be raised');

                // 4. Re-retract / re-invoke as restrictedUser -> idempotent, STILL 1 review request total!
                const secondRetract = await new GraphEvidenceRetractor(ctx.Provider, restrictedUser).RetractChunks([chunk.ID]);
                AssertEqual(secondRetract.ReviewRequestsRaised, 0, 'Re-retracting as restricted user must raise 0 additional review requests');
                const dupCheck = await RaiseCanonSourceRetractionReview(
                    {
                        GraphID: graph.ID,
                        ConceptID: conceptID,
                        ConceptName: conceptName,
                        RetractedEntityName: 'MJ: Content Item Chunks',
                        RetractedRecordIDs: [chunk.ID],
                    },
                    restrictedUser,
                    ctx.Provider,
                );
                AssertEqual(dupCheck.AlreadyExisted, true, 'Duplicate D43 check as restricted user must deduplicate against existing open review');

                // Reload concept: must still be Approved (never auto-deprecated)
                const reloadedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await reloadedConcept.InnerLoad(CompositeKey.FromID(conceptID)), 'Approved Canon concept must still exist');
                AssertEqual(reloadedConcept.Status, 'Approved', 'D43: Approved Canon concept must remain Approved after retraction');

                // Verify exactly 1 Source Retraction proposal & neutral non-waking review request (417)
                const proposals = (await FindProposalsForGraphConcept(conceptID, ctx.User, ctx.Provider)).filter(
                    (p) => p.SamplerStrategy === 'Source Retraction',
                );
                AssertEqual(proposals.length, 1, 'D43 must have exactly 1 Source Retraction proposal total');
                AssertEqual(proposals[0].ProposalType, 'Deprecate Concept', 'D43 ProposalType must be Deprecate Concept');
                Assert(Boolean(proposals[0].ApprovalRequestID), 'D43 proposal must link an ApprovalRequestID');

                const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await req.InnerLoad(CompositeKey.FromID(proposals[0].ApprovalRequestID!)), 'D43 review request must load for steward');
                Assert(UUIDsEqual(req.AgentID, CANON_REVIEWER_AGENT_ID), 'D43 request must be owned by Canon Reviewer');
                Assert(UUIDsEqual(req.RequestTypeID, CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID), 'D43 request must use Canon Source Retraction Review type');
                AssertEqual(req.OriginatingAgentRunID, null, 'D43 request must have OriginatingAgentRunID = null');
                AssertEqual(req.RequestForUserID, null, 'Finding 416: D43 request must be unassigned');
                Assert(!String(req.Request ?? '').includes(conceptName), 'Finding 417: D43 request text must omit concept name');
                Assert(!String(req.ResponseSchema ?? '').includes(conceptName), 'Finding 417: D43 response schema title must omit concept name');

                // 5. Finding 416 (A34): attach_source without a live SourcedFrom edge MUST be refused
                req.Status = 'Responded';
                req.ResponseData = JSON.stringify({ action: 'attach_source', replacementSourceNote: 'No edge attached yet' });
                const prematureAttach = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => req.Save());
                AssertEqual(prematureAttach, false, 'Finding 416 (A34): attach_source must be refused when concept has no live SourcedFrom edge');

                // Attach a live replacement SourcedFrom edge pointing to replacementChunk
                const replacementEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', stewardUser);
                replacementEdge.NewRecord();
                replacementEdge.GraphID = graph.ID;
                replacementEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
                replacementEdge.SourceEntityID = lookups.ConceptsEntityID;
                replacementEdge.SourceRecordID = conceptID;
                replacementEdge.TargetEntityID = lookups.ChunksEntityID;
                replacementEdge.TargetRecordID = replacementChunk.ID;
                replacementEdge.Origin = 'Declared';
                replacementEdge.Status = 'Approved';
                replacementEdge.Weight = 1.0;
                const savedReplacementEdge = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => replacementEdge.Save());
                Assert(savedReplacementEdge, `Failed saving replacement SourcedFrom edge: ${replacementEdge.LatestResult?.CompleteMessage ?? ''}`);
                edgeIDs.push(replacementEdge.ID);
                created.push(replacementEdge);

                // Reload request and answer attach_source now that a live replacement SourcedFrom edge exists
                const req2 = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', stewardUser);
                Assert(await req2.InnerLoad(CompositeKey.FromID(proposals[0].ApprovalRequestID!)), 'D43 review request must still be Requested after rollback');
                AssertEqual(req2.Status, 'Requested', 'Finding 415: failed attach_source must roll back request Status to Requested');
                req2.Status = 'Responded';
                req2.ResponseData = JSON.stringify({ action: 'attach_source', replacementSourceNote: 'Replaced by 2026 Bylaws §4.2' });
                const attachOk = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => req2.Save());
                Assert(attachOk, `Failed answering D43 review request after attaching replacement source: ${req2.LatestResult?.CompleteMessage ?? ''}`);
                AssertEqual(req2.ResumingAgentRunID, null, 'Settling D43 request must never resume an agent');

                const afterDecisionConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                Assert(await afterDecisionConcept.InnerLoad(CompositeKey.FromID(conceptID)), 'Concept must still exist after attach_source');
                AssertEqual(afterDecisionConcept.Status, 'Approved', 'attach_source disposition must keep concept Approved');
            } finally {
                if (graphID) {
                    await deleteProposalsAndRequestsForGraph(ctx, graphID, conceptIDs, edgeIDs);
                }
                await cleanupEntities(created);
            }
        },
    },
];

for (const check of CanonWave4ProposalLedgerChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
