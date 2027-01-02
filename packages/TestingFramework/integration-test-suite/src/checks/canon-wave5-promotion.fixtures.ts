/**
 * @fileoverview Shared cross-database (SQL Server + PostgreSQL) fixture & teardown helpers for
 * Canon Wave 5 integration checks (`canon-wave5-promotion`, `IT216`).
 *
 * All SQL queries use bracketed identifiers in `RunView` or dialect-aware quoting via
 * `QuoteTable`/`QuoteIdent`/`ExecDialectSQL` so every helper runs identically on SQL Server
 * and PostgreSQL and leaves zero residual rows after `finally`.
 *
 * @module @memberjunction/integration-test-suite
 */

import {
    CompositeKey,
    FlushPendingVisibilityAuditWrites,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    FormatNeutralProposalReviewRequestText,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RecordCanonProposal,
    WithdrawCanonGovernanceRequest,
    WithdrawCanonProposal,
    type CanonProposalSourceInput,
    type CanonProposalScoringSignals,
    type MJAIAgentEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRunEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJGraphPermissionEntity,
    type MJRoleEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
    type RecordedCanonProposal,
} from '@memberjunction/core-entities';
import { randomUUID } from 'node:crypto';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { PurgeSoftDeletedTestConversations } from './rls-test-assertions.helpers.js';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    GrantTemporaryEntityPermissions,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';
import type { Wave3SeededIds } from './canon-wave3-access-control.fixtures';

export const W5P_FIXTURE_TAG = '(mj-it216-w5p — safe to delete)';

export interface Wave5Lookups {
    readonly CanonGraphTypeID: string;
    readonly TermConceptTypeID: string;
    readonly MetricConceptTypeID: string;
    readonly PolicyConceptTypeID: string;
    readonly ProcessConceptTypeID: string;
    readonly BylawsAuthorityTierID: string;
    readonly SourcedFromEdgeTypeID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly SupersedesEdgeTypeID: string;
    readonly RelatedToEdgeTypeID: string;
    readonly GraphsEntityID: string;
    readonly ConceptsEntityID: string;
    readonly ChunksEntityID: string;
    readonly ConversationDetailsEntityID: string;
    readonly AgentRunsEntityID: string;
    readonly DeveloperRoleID: string;
    readonly UIRoleID: string;
    readonly ModelAID: string;
    readonly ModelBID: string;
    readonly AgentTypeID: string;
    readonly AiNoteTypeID: string;
    readonly Wave3Seeds: Wave3SeededIds;
}

export interface Wave5TeardownTracker {
    readonly GraphIDs: string[];
    readonly ConceptIDs: string[];
    readonly EdgeIDs: string[];
    readonly NoteIDs: string[];
    readonly UserIDs: string[];
    readonly Cleanups: SecurityCleanupFn[];
}

export function CreateWave5TeardownTracker(): Wave5TeardownTracker {
    return { GraphIDs: [], ConceptIDs: [], EdgeIDs: [], NoteIDs: [], UserIDs: [], Cleanups: [] };
}

export async function ResolveWave5Lookups(ctx: IntegrationCheckContext): Promise<Wave5Lookups> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [
        graphTypes,
        conceptTypes,
        edgeTypes,
        roles,
        models,
        agentTypes,
        noteTypes,
        artifactTypes,
        envs,
        contentSourceTypes,
        contentTypes,
        contentFileTypes,
        authorityTiers,
    ] = await rv.RunViews<{ ID: string; Name?: string }>(
        [
            { EntityName: 'MJ: Graph Types', Fields: ['ID', 'Name'], ExtraFilter: '[IsCanon] = 1', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Concept Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] IN ('Term', 'Metric', 'Policy', 'Process')", ResultType: 'simple' },
            { EntityName: 'MJ: Graph Edge Types', Fields: ['ID', 'Name'], ExtraFilter: "[Name] IN ('SourcedFrom', 'Contradicts', 'Supersedes', 'RelatedTo')", ResultType: 'simple' },
            { EntityName: 'MJ: Roles', Fields: ['ID', 'Name'], ExtraFilter: "[Name] IN ('Developer', 'UI')", ResultType: 'simple' },
            { EntityName: 'MJ: AI Models', Fields: ['ID', 'Name'], ExtraFilter: '[IsActive] = 1', OrderBy: 'Name ASC', MaxRows: 2, ResultType: 'simple' },
            { EntityName: 'MJ: AI Agent Types', Fields: ['ID', 'Name'], OrderBy: 'Name ASC', MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: AI Agent Note Types', Fields: ['ID', 'Name'], OrderBy: 'Name ASC', MaxRows: 5, ResultType: 'simple' },
            { EntityName: 'MJ: Artifact Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Environments', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Source Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Content File Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: Graph Authority Tiers', Fields: ['ID', 'Name'], ExtraFilter: "[Name] = 'Bylaws'", MaxRows: 1, ResultType: 'simple' },
        ],
        ctx.User,
    );

    const canonGraphTypeID = graphTypes.Results?.[0]?.ID;
    const ctRows = conceptTypes.Results ?? [];
    const termConceptTypeID = ctRows.find((r) => r.Name === 'Term')?.ID;
    const metricConceptTypeID = ctRows.find((r) => r.Name === 'Metric')?.ID;
    const policyConceptTypeID = ctRows.find((r) => r.Name === 'Policy')?.ID;
    const processConceptTypeID = ctRows.find((r) => r.Name === 'Process')?.ID;
    const bylawsAuthorityTierID = authorityTiers.Results?.[0]?.ID;

    const etRows = edgeTypes.Results ?? [];
    const sourcedFromEdgeTypeID = etRows.find((r) => r.Name === 'SourcedFrom')?.ID;
    const contradictsEdgeTypeID = etRows.find((r) => r.Name === 'Contradicts')?.ID;
    const supersedesEdgeTypeID = etRows.find((r) => r.Name === 'Supersedes')?.ID;
    const relatedToEdgeTypeID = etRows.find((r) => r.Name === 'RelatedTo')?.ID ?? sourcedFromEdgeTypeID;

    const roleRows = roles.Results ?? [];
    const developerRoleID = roleRows.find((r) => r.Name === 'Developer')?.ID;
    const uiRoleID = roleRows.find((r) => r.Name === 'UI')?.ID;

    const modelRows = models.Results ?? [];
    const modelA = modelRows[0]?.ID;
    const modelB = modelRows[1]?.ID;

    const agentTypeID = agentTypes.Results?.[0]?.ID;
    const noteTypeRows = noteTypes.Results ?? [];
    const aiNoteTypeID = noteTypeRows.find((r) => r.Name === 'AI')?.ID ?? noteTypeRows[0]?.ID;

    const graphsEntityID = ctx.Provider.EntityByName('MJ: Graphs')?.ID;
    const conceptsEntityID = ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID;
    const chunksEntityID = ctx.Provider.EntityByName('MJ: Content Item Chunks')?.ID;
    const conversationDetailsEntityID = ctx.Provider.EntityByName('MJ: Conversation Details')?.ID;
    const agentRunsEntityID = ctx.Provider.EntityByName('MJ: AI Agent Runs')?.ID;

    const artifactTypeID = artifactTypes.Results?.[0]?.ID;
    const envID = envs.Results?.[0]?.ID;
    const contentSourceTypeID = contentSourceTypes.Results?.[0]?.ID;
    const contentTypeID = contentTypes.Results?.[0]?.ID;
    const contentFileTypeID = contentFileTypes.Results?.[0]?.ID;

    Assert(
        Boolean(
            canonGraphTypeID &&
                termConceptTypeID &&
                metricConceptTypeID &&
                policyConceptTypeID &&
                processConceptTypeID &&
                bylawsAuthorityTierID &&
                sourcedFromEdgeTypeID &&
                contradictsEdgeTypeID &&
                supersedesEdgeTypeID &&
                relatedToEdgeTypeID &&
                developerRoleID &&
                uiRoleID &&
                modelA &&
                modelB &&
                !UUIDsEqual(modelA, modelB) &&
                agentTypeID &&
                aiNoteTypeID &&
                graphsEntityID &&
                conceptsEntityID &&
                chunksEntityID &&
                conversationDetailsEntityID &&
                agentRunsEntityID &&
                artifactTypeID &&
                envID &&
                contentSourceTypeID &&
                contentTypeID &&
                contentFileTypeID,
        ),
        'Wave 5 checks require seeded Canon types, authority tiers, roles, 2 distinct active AI Models, Agent/Note types, and Content metadata',
    );

    return {
        CanonGraphTypeID: canonGraphTypeID!,
        TermConceptTypeID: termConceptTypeID!,
        MetricConceptTypeID: metricConceptTypeID!,
        PolicyConceptTypeID: policyConceptTypeID!,
        ProcessConceptTypeID: processConceptTypeID!,
        BylawsAuthorityTierID: bylawsAuthorityTierID!,
        SourcedFromEdgeTypeID: sourcedFromEdgeTypeID!,
        ContradictsEdgeTypeID: contradictsEdgeTypeID!,
        SupersedesEdgeTypeID: supersedesEdgeTypeID!,
        RelatedToEdgeTypeID: relatedToEdgeTypeID!,
        GraphsEntityID: graphsEntityID!,
        ConceptsEntityID: conceptsEntityID!,
        ChunksEntityID: chunksEntityID!,
        ConversationDetailsEntityID: conversationDetailsEntityID!,
        AgentRunsEntityID: agentRunsEntityID!,
        DeveloperRoleID: developerRoleID!,
        UIRoleID: uiRoleID!,
        ModelAID: modelA!,
        ModelBID: modelB!,
        AgentTypeID: agentTypeID!,
        AiNoteTypeID: aiNoteTypeID!,
        Wave3Seeds: {
            ConceptTypeID: termConceptTypeID!,
            SourcedFromID: sourcedFromEdgeTypeID!,
            RelatedToID: relatedToEdgeTypeID!,
            ArtifactTypeID: artifactTypeID!,
            EnvID: envID!,
            ContentSourceTypeID: contentSourceTypeID!,
            ContentTypeID: contentTypeID!,
            ContentFileTypeID: contentFileTypeID!,
        },
    };
}

export async function CreateWave5User(
    ctx: IntegrationCheckContext,
    roleID: string,
    roleName: string,
    label: string,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<UserInfo> {
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `${label} ${suffix}`;
    userEntity.FirstName = label;
    userEntity.LastName = suffix;
    userEntity.Email = `${label.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${suffix}@canon-w5p.test`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed creating user '${label}': ${userEntity.LatestResult?.CompleteMessage ?? ''}`);
    tracker.UserIDs.push(userEntity.ID);
    tracker.Cleanups.push(async () => {
        await FlushPendingVisibilityAuditWrites();
        // Finding 1224: delete per-user ActionExecutionLog rows right alongside AuditLog inside
        // the per-user cleanup closure so an earlier cleanup error never leaves FK_ActionExecutionLog_User blocking user delete.
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userEntity.ID)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userEntity.ID)}'`,
        );
        // F1 / B2 (R6): MJ: Conversations uses true MJ Core soft-delete (__mj_DeletedAt, CascadeDeletes=false),
        // so purge soft-deleted test conversations and all their children before deleting the temporary User row.
        if (ctx.Provider instanceof GenericDatabaseProvider) {
            const schema = ctx.Provider.ConfigData.MJCoreSchemaName || '__mj';
            const isPG = ctx.Provider.PlatformKey === 'postgresql';
            const uidCol = ctx.Provider.QuoteIdentifier('UserID');
            const delCol = ctx.Provider.QuoteIdentifier('__mj_DeletedAt');
            await PurgeSoftDeletedTestConversations(
                ctx.Provider,
                ctx.User,
                isPG,
                schema,
                `${uidCol} = '${EscapeSQLString(userEntity.ID)}' AND ${delCol} IS NOT NULL`,
            );
        }
        // Review requests can notify a fixture user. Only System can delete those rows under inbox RLS.
        const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.User);
        await ExecDialectSQL(
            { ...ctx, User: systemUser },
            `DELETE FROM ${QuoteTable(ctx, 'UserNotification')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userEntity.ID)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userEntity.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userEntity.ID);
        Assert(
            await userEntity.Delete(),
            `Teardown failed deleting MJ: Users '${userEntity.ID}' (${label}): ${userEntity.LatestResult?.CompleteMessage ?? ''}`,
        );
    });

    return new UserInfo(ctx.Provider, {
        ID: userEntity.ID,
        Name: userEntity.Name,
        Email: userEntity.Email,
        FirstName: userEntity.FirstName,
        LastName: userEntity.LastName,
        Type: 'User',
        IsActive: true,
        UserRoles: [await assignWave5Role(ctx, userEntity.ID, roleID, roleName, tracker)],
    });
}

async function assignWave5Role(
    ctx: IntegrationCheckContext,
    userID: string,
    roleID: string,
    roleName: string,
    tracker: Wave5TeardownTracker,
): Promise<UserRoleInfo> {
    const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    userRole.NewRecord();
    userRole.UserID = userID;
    userRole.RoleID = roleID;
    Assert(await userRole.Save(), `Failed assigning role '${roleName}': ${userRole.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', userRole.ID);
        Assert(
            await userRole.Delete(),
            `Teardown failed deleting MJ: User Roles '${userRole.ID}' (${roleName}): ${userRole.LatestResult?.CompleteMessage ?? ''}`,
        );
    });

    return new UserRoleInfo({ UserID: userID, RoleID: roleID, Role: roleName });
}

/** Developer carries global Graph: Approve Edges. Keep UI's filtered reads and add only the creates W5P2 exercises. */
export async function CreateW5P2NoteAuthor(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    kind: 'Proposer' | 'SecondEmployee',
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<UserInfo> {
    const user = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', `W5P2 ${kind}`, suffix, tracker);
    const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
    role.NewRecord();
    role.Name = `IT_W5P2_${kind}_${suffix}`;
    Assert(await role.Save(), `Failed creating W5P2 author role: ${role.LatestResult?.CompleteMessage}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', role.ID);
        Assert(await role.Delete(), `Failed deleting W5P2 author role: ${role.LatestResult?.CompleteMessage}`);
        await ctx.Provider.Refresh();
    });

    const entities = ['MJ: AI Agent Notes'];
    if (kind === 'Proposer') {
        entities.push(PROPOSAL_LEDGER_ENTITY, PROPOSAL_SOURCE_ENTITY);
    }
    await GrantTemporaryEntityPermissions(ctx, tracker.Cleanups, role.ID,
        entities.map(EntityName => ({ EntityName, CanCreate: true, CanRead: false })),
    );
    user.UserRoles.push(await assignWave5Role(ctx, user.ID, role.ID, role.Name, tracker));
    await ctx.Provider.Refresh();
    return user;
}

export async function GrantWave5GraphPermission(
    ctx: IntegrationCheckContext,
    graphID: string,
    userID: string,
    level: MJGraphPermissionEntity['PermissionLevel'],
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const perm = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
    perm.NewRecord();
    perm.GraphID = graphID;
    perm.UserID = userID;
    perm.RoleID = null;
    perm.PermissionLevel = level;
    Assert(await perm.Save(), `Failed granting ${level} on graph: ${perm.LatestResult?.CompleteMessage ?? ''}`);
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Permissions', perm.ID);
        await perm.Delete();
    });
}

export async function CreateWave5Graph(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    name: string,
    tracker: Wave5TeardownTracker,
): Promise<MJGraphEntity> {
    const graph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    graph.NewRecord();
    graph.Name = `${name} ${W5P_FIXTURE_TAG}`;
    graph.GraphTypeID = lookups.CanonGraphTypeID;
    graph.Status = 'Active';
    graph.LoadMode = 'OnDemand';
    graph.PublishNonHumanApprovals = false;
    Assert(await graph.Save(), `Failed creating graph '${name}': ${graph.LatestResult?.CompleteMessage ?? ''}`);
    tracker.GraphIDs.push(graph.ID);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graphs', graph.ID);
        await graph.Delete();
    });
    return graph;
}

export async function CreateWave5Concept(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    opts: {
        readonly GraphID: string;
        readonly ConceptTypeID: string;
        readonly AuthorityTierID?: string | null;
        readonly Name: string;
        readonly Description: string;
        readonly Specification?: string | null;
        readonly Status: MJGraphConceptEntity['Status'];
        readonly Origin: MJGraphConceptEntity['Origin'];
        readonly SourcedFromChunkID?: string;
    },
    tracker: Wave5TeardownTracker,
): Promise<MJGraphConceptEntity> {
    const concept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    concept.NewRecord();
    concept.GraphID = opts.GraphID;
    concept.ConceptTypeID = opts.ConceptTypeID;
    concept.AuthorityTierID = opts.AuthorityTierID ?? null;
    concept.Name = opts.Name;
    concept.Description = opts.Description;
    concept.Specification = opts.Specification ?? null;
    concept.Status = opts.Status;
    concept.Origin = opts.Origin;
    Assert(await concept.Save(), `Failed creating concept '${opts.Name}': ${concept.LatestResult?.CompleteMessage ?? ''}`);
    tracker.ConceptIDs.push(concept.ID);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Concepts', concept.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        if (await reloaded.InnerLoad(CompositeKey.FromID(concept.ID))) { // first-pk-ok: MJ: Graph Concepts single PK ID
            await reloaded.Delete();
        }
    });

    if (opts.SourcedFromChunkID) {
        const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        edge.NewRecord();
        edge.GraphID = opts.GraphID;
        edge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
        edge.SourceEntityID = lookups.ConceptsEntityID;
        edge.SourceRecordID = concept.ID;
        edge.TargetEntityID = lookups.ChunksEntityID;
        edge.TargetRecordID = opts.SourcedFromChunkID;
        edge.Weight = 1.0;
        edge.Origin = 'Inferred';
        edge.Status = opts.Status === 'Approved' ? 'Approved' : 'Proposed';
        Assert(await edge.Save(), `Failed creating SourcedFrom edge for '${opts.Name}': ${edge.LatestResult?.CompleteMessage ?? ''}`);
        tracker.EdgeIDs.push(edge.ID);
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', edge.ID);
            const reloadedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            if (await reloadedEdge.InnerLoad(CompositeKey.FromID(edge.ID))) { // first-pk-ok: MJ: Graph Edges single PK ID
                await reloadedEdge.Delete();
            }
        });
    }

    return concept;
}

export async function RecordConceptProposalWithRequest(
    ctx: IntegrationCheckContext,
    opts: {
        readonly GraphID: string;
        readonly ConceptID: string;
        readonly ProposalType?: MJAIAgentLearningCycleProposalEntity['ProposalType'];
        readonly Title: string;
        readonly Claim: string;
        readonly ProblemKey: string;
        readonly ProposingModelID: string;
        readonly SourceTrustCeiling?: MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];
        readonly Sources?: readonly CanonProposalSourceInput[];
        readonly ScoringSignals?: CanonProposalScoringSignals;
        readonly ProposerUser: UserInfo;
    },
): Promise<RecordedCanonProposal> {
    const proposalType = opts.ProposalType ?? 'Create Canon Concept';
    return RecordCanonProposal(
        {
            ProposalType: proposalType,
            SamplerStrategy: 'Document Extraction',
            GraphID: opts.GraphID,
            Title: opts.Title,
            Claim: opts.Claim,
            Rationale: `Deterministic integration test proposal for ${opts.Title}.`,
            ProblemKey: opts.ProblemKey,
            SourceTrustCeiling: opts.SourceTrustCeiling ?? 'Verified Active',
            Sources: opts.Sources,
            ScoringSignals: opts.ScoringSignals,
            ProposingModelID: opts.ProposingModelID,
            AppliedGraphConceptID: opts.ConceptID,
            ProposedPayload: {
                graphId: opts.GraphID,
                conceptId: opts.ConceptID,
                name: opts.Title,
                proposedByUserId: opts.ProposerUser.ID,
            },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: proposalType,
                    GraphID: opts.GraphID,
                    ConceptID: opts.ConceptID,
                }),
                RequestForUserID: null,
            },
        },
        opts.ProposerUser,
        ctx.Provider,
    );
}

export async function SaveDecisionClassRow(
    ctx: IntegrationCheckContext,
    opts: {
        readonly GraphID: string;
        readonly DecisionClass: string;
        readonly Mode: MJGraphDecisionClassEntity['Mode'];
        readonly ActingUser: UserInfo;
        readonly InsideClientBoundary: boolean;
        readonly InsideServerWork?: boolean;
    },
    tracker: Wave5TeardownTracker,
): Promise<{ readonly Saved: boolean; readonly Entity: MJGraphDecisionClassEntity }> {
    const row = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', opts.ActingUser);
    row.NewRecord();
    row.GraphID = opts.GraphID;
    row.DecisionClass = opts.DecisionClass;
    row.Mode = opts.Mode;

    let saved: boolean;
    if (opts.InsideServerWork) {
        saved = await ServerOperationScopeManager.Instance.RunAsServerWork(() => row.Save());
    } else if (opts.InsideClientBoundary) {
        saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => row.Save());
    } else {
        saved = await row.Save();
    }

    if (saved) {
        const savedId = row.ID;
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Decision Classes', savedId);
            const delObj = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', ctx.User);
            if (await delObj.InnerLoad(CompositeKey.FromID(savedId))) { // first-pk-ok: MJ: Graph Decision Classes single PK ID
                const deleted = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => delObj.Delete());
                if (!deleted) {
                    throw new Error(
                        `Failed deleting MJ: Graph Decision Classes '${savedId}': ${delObj.LatestResult?.CompleteMessage ?? 'Delete() returned false'}`,
                    );
                }
            }
        });
    }
    return { Saved: saved, Entity: row };
}

export async function CreateWave5ContentSource(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    label: string,
    graphOverlay: Readonly<Record<string, unknown>>,
    tracker: Wave5TeardownTracker,
): Promise<string> {
    const srcID = randomUUID().toUpperCase();
    const csTable = QuoteTable(ctx, 'ContentSource');
    const configJson = EscapeSQLString(JSON.stringify({ GraphOverlay: graphOverlay }));
    const insertSql = [
        `INSERT INTO ${csTable} (`,
        `  ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ContentSourceTypeID')},`,
        `  ${QuoteIdent(ctx, 'ContentTypeID')}, ${QuoteIdent(ctx, 'ContentFileTypeID')},`,
        `  ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'URL')}, ${QuoteIdent(ctx, 'Configuration')}`,
        `) VALUES (`,
        `  '${srcID}', '${EscapeSQLString(lookups.Wave3Seeds.ContentSourceTypeID)}',`,
        `  '${EscapeSQLString(lookups.Wave3Seeds.ContentTypeID)}', '${EscapeSQLString(lookups.Wave3Seeds.ContentFileTypeID)}',`,
        `  'W5 Source ${EscapeSQLString(label)} ${W5P_FIXTURE_TAG}',`,
        `  'https://w5-${EscapeSQLString(label)}.local', '${configJson}'`,
        `)`,
    ].join('\n');
    await ExecDialectSQL(ctx, insertSql);
    tracker.Cleanups.push(async () => {
        await ExecDialectSQL(ctx, `DELETE FROM ${csTable} WHERE ${QuoteIdent(ctx, 'ID')} = '${srcID}'`);
    });
    return srcID;
}

export async function CreateWave5Edge(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    opts: {
        readonly GraphID: string;
        readonly EdgeTypeID: string;
        readonly SourceConceptID: string;
        readonly TargetConceptID: string;
        readonly Status: MJGraphEdgeEntity['Status'];
        readonly Origin?: MJGraphEdgeEntity['Origin'];
    },
    tracker: Wave5TeardownTracker,
): Promise<MJGraphEdgeEntity> {
    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    edge.NewRecord();
    edge.GraphID = opts.GraphID;
    edge.EdgeTypeID = opts.EdgeTypeID;
    edge.SourceEntityID = lookups.ConceptsEntityID;
    edge.SourceRecordID = opts.SourceConceptID;
    edge.TargetEntityID = lookups.ConceptsEntityID;
    edge.TargetRecordID = opts.TargetConceptID;
    edge.Weight = 1.0;
    edge.Origin = opts.Origin ?? 'Inferred';
    edge.Status = opts.Status;
    Assert(await edge.Save(), `Failed creating wave 5 edge: ${edge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(edge.ID);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', edge.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        if (await reloaded.InnerLoad(CompositeKey.FromID(edge.ID))) { // first-pk-ok: MJ: Graph Edges single PK ID
            await reloaded.Delete();
        }
    });
    return edge;
}

export async function RecordEdgeProposalWithRequest(
    ctx: IntegrationCheckContext,
    opts: {
        readonly GraphID: string;
        readonly EdgeID: string;
        readonly Title: string;
        readonly Claim: string;
        readonly ProblemKey: string;
        readonly ProposingModelID: string;
        readonly Sources?: readonly CanonProposalSourceInput[];
        readonly ProposerUser: UserInfo;
    },
): Promise<RecordedCanonProposal> {
    return RecordCanonProposal(
        {
            ProposalType: 'Create Graph Edge',
            SamplerStrategy: 'Document Extraction',
            GraphID: opts.GraphID,
            Title: opts.Title,
            Claim: opts.Claim,
            Rationale: `Deterministic integration test edge proposal for ${opts.Title}.`,
            ProblemKey: opts.ProblemKey,
            SourceTrustCeiling: 'Verified Active',
            Sources: opts.Sources,
            ProposingModelID: opts.ProposingModelID,
            AppliedGraphEdgeID: opts.EdgeID,
            ProposedPayload: {
                graphId: opts.GraphID,
                edgeId: opts.EdgeID,
                name: opts.Title,
                proposedByUserId: opts.ProposerUser.ID,
            },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Create Graph Edge',
                    GraphID: opts.GraphID,
                    EdgeID: opts.EdgeID,
                }),
                RequestForUserID: null,
            },
        },
        opts.ProposerUser,
        ctx.Provider,
    );
}

export async function CreateWave5ThrowawayAgentAndNote(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphID: string,
    suffix: string,
    tracker: Wave5TeardownTracker,
    authorUserId?: string | null,
    noteStatus: MJAIAgentNoteEntity['Status'] = 'Pending',
    creatorUser: UserInfo = ctx.User,
): Promise<{ readonly Agent: MJAIAgentEntity; readonly Note: MJAIAgentNoteEntity }> {
    const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
    agent.NewRecord();
    agent.Name = `W5P Note Agent ${suffix} ${W5P_FIXTURE_TAG}`;
    agent.TypeID = lookups.AgentTypeID;
    agent.Status = 'Active';
    Assert(await agent.Save(), `Failed creating throwaway agent: ${agent.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agents', agent.ID);
        await agent.Delete();
    });

    const note = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', creatorUser);
    note.NewRecord();
    note.AgentID = agent.ID;
    note.AgentNoteTypeID = lookups.AiNoteTypeID;
    note.Type = 'Context';
    note.Status = noteStatus;
    note.IsCanonical = false;
    note.UserID = creatorUser.ID;
    note.PrimaryScopeEntityID = lookups.GraphsEntityID;
    note.PrimaryScopeRecordID = graphID;
    note.Note = `W5P2 candidate canonical note for D54/D61 ${suffix}`;
    Assert(await note.Save(), `Failed creating candidate agent note: ${note.LatestResult?.CompleteMessage ?? ''}`);
    tracker.NoteIDs.push(note.ID);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Notes', note.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
        if (await reloaded.InnerLoad(CompositeKey.FromID(note.ID))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
            await reloaded.Delete();
        }
    });

    // D61 varies the personal scope independently of the real Create author. Only System may reassign it.
    if (authorUserId && !UUIDsEqual(authorUserId, creatorUser.ID)) {
        const scoped = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
        Assert(await scoped.InnerLoad(CompositeKey.FromID(note.ID)), 'Failed reloading D61 note for scope change');
        scoped.UserID = authorUserId;
        Assert(await scoped.Save(), `Failed changing D61 note scope: ${scoped.LatestResult?.CompleteMessage}`);
        return { Agent: agent, Note: scoped };
    }
    return { Agent: agent, Note: note };
}

/**
 * Finding 697: assigns the real `UI` role (which holds compiled native-RLS `CanCreate`/`CanRead`/
 * `CanDelete` on `MJ: Conversations` and `MJ: Conversation Details` scoped to `UserID = '{{UserID}}'`)
 * to `authorUser` for the duration of the check, and saves both rows as `authorUser` through real
 * product permissions (ZERO raw SQL ownership reassignment, and compatible with default-on native DB RLS).
 */
export async function CreateWave5ConversationDetail(
    ctx: IntegrationCheckContext,
    authorUser: UserInfo,
    message: string,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{
    readonly ConversationID: string;
    readonly ConversationDetailID: string;
    readonly AuthorUserWithConvRole: UserInfo;
}> {
    const uiRole = ctx.Provider.Roles.find((r) => r.Name === 'UI');
    Assert(Boolean(uiRole), "Core 'UI' role must exist in provider metadata");
    const convRole = uiRole!;

    const alreadyHasUI = authorUser.UserRoles.some((ur) => UUIDsEqual(ur.RoleID, convRole.ID));
    if (!alreadyHasUI) {
        const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        userRole.NewRecord();
        userRole.UserID = authorUser.ID;
        userRole.RoleID = convRole.ID;
        Assert(await userRole.Save(), `Failed assigning UI conversation role: ${userRole.LatestResult?.CompleteMessage ?? ''}`);
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', userRole.ID);
            const reloaded = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
            if (await reloaded.InnerLoad(CompositeKey.FromID(userRole.ID))) { // first-pk-ok: MJ: User Roles single PK ID
                Assert(await reloaded.Delete(), `Finding 711: failed deleting temporary UserRole '${userRole.ID}': ${reloaded.LatestResult?.CompleteMessage ?? ''}`);
            }
        });
    }

    const authorWithConvRole = new UserInfo(ctx.Provider, {
        ID: authorUser.ID,
        Name: authorUser.Name,
        Email: authorUser.Email,
        FirstName: authorUser.FirstName,
        LastName: authorUser.LastName,
        Type: authorUser.Type,
        IsActive: true,
        UserRoles: alreadyHasUI
            ? [...authorUser.UserRoles]
            : [
                  ...authorUser.UserRoles,
                  new UserRoleInfo({ UserID: authorUser.ID, RoleID: convRole.ID, Role: convRole.Name }),
              ],
    });

    const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', authorWithConvRole);
    conv.NewRecord();
    conv.Name = `W5P Conv ${suffix} ${W5P_FIXTURE_TAG}`;
    conv.UserID = authorWithConvRole.ID;
    Assert(await conv.Save(), `Failed creating W5P conversation as authorized author: ${conv.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Conversations', conv.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', authorWithConvRole);
        if (await reloaded.InnerLoad(CompositeKey.FromID(conv.ID))) { // first-pk-ok: MJ: Conversations single PK ID
            Assert(await reloaded.Delete(), `Finding 711: failed deleting temporary Conversation '${conv.ID}': ${reloaded.LatestResult?.CompleteMessage ?? ''}`);
        }
    });

    const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', authorWithConvRole);
    detail.NewRecord();
    detail.ConversationID = conv.ID;
    detail.Role = 'User';
    detail.UserID = authorWithConvRole.ID;
    detail.Message = message;
    detail.HiddenToUser = false;
    Assert(await detail.Save(), `Failed creating W5P conversation detail as authorized author: ${detail.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Conversation Details', detail.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', authorWithConvRole);
        if (await reloaded.InnerLoad(CompositeKey.FromID(detail.ID))) { // first-pk-ok: MJ: Conversation Details single PK ID
            Assert(await reloaded.Delete(), `Finding 711: failed deleting temporary ConversationDetail '${detail.ID}': ${reloaded.LatestResult?.CompleteMessage ?? ''}`);
        }
    });
    return { ConversationID: conv.ID, ConversationDetailID: detail.ID, AuthorUserWithConvRole: authorWithConvRole };
}

export async function CreateWave5AgentRun(
    ctx: IntegrationCheckContext,
    agentID: string,
    runUser: UserInfo,
    tracker: Wave5TeardownTracker,
): Promise<string> {
    const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
    run.NewRecord();
    run.AgentID = agentID;
    run.UserID = runUser.ID;
    run.Status = 'Completed';
    run.StartedAt = new Date();
    run.CompletedAt = new Date();
    Assert(await run.Save(), `Failed creating W5P agent run: ${run.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Runs', run.ID);
        const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
        if (await reloaded.InnerLoad(CompositeKey.FromID(run.ID))) { // first-pk-ok: MJ: AI Agent Runs single PK ID
            await reloaded.Delete();
        }
    });
    return run.ID;
}

export async function CleanupWave5Fixtures(
    bundleName: string,
    ctx: IntegrationCheckContext,
    tracker: Wave5TeardownTracker,
    primaryFailed: boolean,
): Promise<void> {
    const errors: string[] = [];
    try {
        await cleanupProposalsRequestsAndSweepEdges(ctx, tracker);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`proposals/requests/edges cleanup: ${msg}`);
        console.error(`[${bundleName}] Proposal/request teardown error: ${msg}`);
    }

    for (let i = tracker.Cleanups.length - 1; i >= 0; i--) {
        try {
            await tracker.Cleanups[i]();
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`cleanup[${i}]: ${msg}`);
            console.error(`[${bundleName}] Cleanup step ${i} failed: ${msg}`);
        }
    }

    if (errors.length > 0 && !primaryFailed) {
        throw new Error(`${bundleName} teardown encountered ${errors.length} error(s): ${errors.join('; ')}`);
    }
}

async function cleanupProposalsRequestsAndSweepEdges(
    ctx: IntegrationCheckContext,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    // 1. Break mutual FK AIAgentNote.OriginProposalID -> AIAgentLearningCycleProposal.ID before deleting proposals
    if (tracker.NoteIDs.length > 0) {
        const noteList = tracker.NoteIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentNote')} SET ${QuoteIdent(ctx, 'OriginProposalID')} = NULL WHERE ${QuoteIdent(ctx, 'ID')} IN (${noteList})`,
        );
    }

    // 2. Collect every proposal referencing any tracked graph, concept, edge, or note
    const filters: string[] = [];
    if (tracker.GraphIDs.length > 0) {
        filters.push(`[PrimaryScopeRecordID] IN (${tracker.GraphIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (tracker.ConceptIDs.length > 0) {
        filters.push(`[AppliedGraphConceptID] IN (${tracker.ConceptIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (tracker.EdgeIDs.length > 0) {
        filters.push(`[AppliedGraphEdgeID] IN (${tracker.EdgeIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (tracker.NoteIDs.length > 0) {
        filters.push(`[AppliedNoteID] IN (${tracker.NoteIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    const requestIDs: string[] = [];
    if (filters.length > 0) {
        const propRes = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status' | 'ApprovalRequestID'>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID', 'Status', 'ApprovalRequestID'],
                ExtraFilter: filters.join(' OR '),
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        const propRows = propRes.Results ?? [];
        const proposalIDs = propRows.map((p) => p.ID).filter((id): id is string => Boolean(id));
        for (const p of propRows) {
            if (p.ApprovalRequestID) {
                requestIDs.push(p.ApprovalRequestID);
            }
            if (p.ID && (p.Status === 'Draft' || p.Status === 'Awaiting Approval')) {
                await WithdrawCanonProposal(p.ID, ctx.User, ctx.Provider);
            }
        }
        if (proposalIDs.length > 0) {
            for (const propId of proposalIDs) {
                await DeleteRecordChangesForEntityRecord(ctx, PROPOSAL_LEDGER_ENTITY, propId);
            }
            const idList = proposalIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentProposalBlindReview')} WHERE ${QuoteIdent(ctx, 'ProposalID')} IN (${idList})`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposalSource')} WHERE ${QuoteIdent(ctx, 'ProposalID')} IN (${idList})`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'ID')} IN (${idList})`,
            );
        }
    }

    // 3. Delete linked review requests (withdrawing any still-Requested rows first)
    for (const reqID of requestIDs) {
        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        if (await req.InnerLoad(CompositeKey.FromID(reqID))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
            if (req.Status === 'Requested') {
                await WithdrawCanonGovernanceRequest(req.ID, ctx.User, ctx.Provider);
                if (!(await req.InnerLoad(CompositeKey.FromID(reqID)))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
                    continue;
                }
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Requests', req.ID);
            Assert(
                await req.Delete(),
                `Teardown failed deleting MJ: AI Agent Requests '${req.ID}': ${req.LatestResult?.CompleteMessage ?? ''}`,
            );
        }
    }

    // 4. Delete any edges still attached to tracked graphs (e.g., sweep-created Proposed Contradicts edges)
    if (tracker.GraphIDs.length > 0) {
        const graphList = tracker.GraphIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const edgeRes = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `[GraphID] IN (${graphList})`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            ctx.User,
        );
        for (const edge of edgeRes.Results ?? []) {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', edge.ID);
            await edge.Delete();
        }
    }
}
