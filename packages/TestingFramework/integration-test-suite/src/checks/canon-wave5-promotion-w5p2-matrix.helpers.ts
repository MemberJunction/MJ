/**
 * @fileoverview Focused live-DB verification helpers for Wave 5 Slice 5.1/5.3 review findings:
 * - Finding 657: `MJContentSourceEntityServer` authority-overlay guard, direct client refusal on
 *   `MJ: AI Agent Learning Cycle Proposal Sources`, and server-derived `TrustTierAtSnapshot`.
 * - Finding 658: `ProcessDocumentation` Provisional-first settlement enforcement.
 * - Finding 662: D32 refusal matrix across `Auto With Audit`, `Policy` approval mode,
 *   `PublishNonHumanApprovals = true`, `Resolve Graph Contradiction`, and untrusted evidence
 *   reached through all 4 source kinds (Note, Agent Run, Conversation Detail, unapproved Concept).
 *
 * @module @memberjunction/integration-test-suite
 */

import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    ApplyAutomaticProposalPromotion,
    GraphEngine,
    SettleCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphDecisionClassEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import { DeleteRecordChangesForEntityRecord } from './canon-wave2-security.fixtures';
import {
    CreateWave5AgentRun,
    CreateWave5Concept,
    CreateWave5ConversationDetail,
    CreateWave5ThrowawayAgentAndNote,
    RecordConceptProposalWithRequest,
    W5P_FIXTURE_TAG,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    AttemptRawConceptAutoApprovalSave,
    CreateAIReviewedConceptProposal,
    CreateW5P2SourceChunk,
    type W5P2SharedControlSource,
} from './canon-wave5-promotion-w5p2.helpers';

/**
 * Finding 657 live-DB verification:
 * 1. `MJ: Content Sources` refuses authority overlay keys (`SourceTrustTier`) from non-approver
 *    and from steward outside direct human CRUD, while permitting direct human steward on target graph.
 * 2. `MJ: AI Agent Learning Cycle Proposal Sources` refuses direct client create even on a Draft proposal.
 */
export async function VerifyFinding657LiveLocks(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    draftProposalID: string,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const authConfig = JSON.stringify({
        GraphOverlay: { Enabled: true, GraphID: graph.ID, SourceTrustTier: 'Approved Canon' },
    });

    const buildContentSource = async (actor: UserInfo, tag: string): Promise<MJContentSourceEntity> => {
        const cs = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', actor);
        cs.NewRecord();
        cs.ContentSourceTypeID = lookups.Wave3Seeds.ContentSourceTypeID;
        cs.ContentTypeID = lookups.Wave3Seeds.ContentTypeID;
        cs.ContentFileTypeID = lookups.Wave3Seeds.ContentFileTypeID;
        cs.Name = `W5P2 AuthCS ${tag} ${suffix} ${W5P_FIXTURE_TAG}`;
        cs.URL = `https://w5p2-auth-${tag}-${suffix}.local`;
        cs.GraphID = graph.ID;
        cs.Configuration = authConfig;
        return cs;
    };

    // 1a. Non-approver inside direct client CRUD -> REFUSED
    const nonApproverCs = await buildContentSource(proposer, 'nonapprover');
    const nonApproverSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => nonApproverCs.Save());
    AssertEqual(nonApproverSaved, false, 'Finding 657: non-approver setting SourceTrustTier on ContentSource MUST be refused');
    Assert(
        /GraphOverlay authority keys|Approve permission/i.test(nonApproverCs.LatestResult?.CompleteMessage ?? ''),
        `Finding 657: ContentSource refusal must explain authority key guard (got: ${nonApproverCs.LatestResult?.CompleteMessage ?? ''})`,
    );

    // 1b. Steward outside direct client CRUD (agent/background run) -> REFUSED
    const nonClientCs = await buildContentSource(steward, 'nonclient');
    const nonClientSaved = await nonClientCs.Save();
    AssertEqual(nonClientSaved, false, 'Finding 657: steward setting SourceTrustTier outside client boundary MUST be refused');

    // 1c. Steward inside direct client CRUD -> SUCCEEDS (positive control)
    const stewardCs = await buildContentSource(steward, 'steward');
    const stewardSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => stewardCs.Save());
    Assert(
        stewardSaved,
        `Finding 657: direct human steward setting SourceTrustTier on authorized graph must succeed (${stewardCs.LatestResult?.CompleteMessage ?? ''})`,
    );
    tracker.Cleanups.push(async () => {
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Content Sources', stewardCs.ID);
        const delCs = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
        if (await delCs.InnerLoad(CompositeKey.FromID(stewardCs.ID))) { // first-pk-ok: MJ: Content Sources single PK ID
            await delCs.Delete();
        }
    });

    // 2. Direct client create on Proposal Sources even for a Draft proposal -> REFUSED
    const directSrc = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalSourceEntity>(
        'MJ: AI Agent Learning Cycle Proposal Sources',
        proposer,
    );
    directSrc.NewRecord();
    directSrc.ProposalID = draftProposalID;
    directSrc.SourceEntityID = lookups.ConceptsEntityID;
    directSrc.SourceRecordID = graph.ID;
    const directSrcSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => directSrc.Save());
    AssertEqual(directSrcSaved, false, 'Finding 657: direct client create on Proposal Sources MUST be refused even on Draft');
}

/**
 * Finding 658 live-DB verification: `ProcessDocumentation` Content Source refuses direct `'Approved'`
 * settlement while target concept is `'Proposed'`, and permits `'Provisional'` first.
 */
export async function VerifyFinding658ProcessDocumentationProvisionalFirst(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const procDocSource = await CreateW5P2SourceChunk(
        ctx,
        lookups,
        `procdoc-${suffix}`,
        { Enabled: true, SourceKind: 'ProcessDocumentation', SourceTrustTier: 'Verified Active' },
        tracker,
        [proposer, steward],
    );
    const procDocConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D61 ProcessDoc Term ${suffix}`,
            Description: 'Derived from ProcessDocumentation; must be Provisional before Approved.',
            Status: 'Proposed',
            Origin: 'Inferred',
            SourcedFromChunkID: procDocSource.ChunkID,
        },
        tracker,
    );
    const recorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graph.ID,
        ConceptID: procDocConcept.ID,
        Title: procDocConcept.Name,
        Claim: 'Operational SOP step from ProcessDocumentation.',
        ProblemKey: `w5p2:d61:procdoc:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [procDocSource.SourceInput],
        ProposerUser: proposer,
    });
    const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        'MJ: AI Agent Learning Cycle Proposals',
        ctx.User,
    );
    Assert(await prop.InnerLoad(CompositeKey.FromID(recorded.ProposalID)), 'Finding 658: ProcessDoc proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID

    let directApproveErr = '';
    try {
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            SettleCanonProposal(prop, 'Approved', steward, ctx.Provider),
        );
    } catch (err: unknown) {
        directApproveErr = err instanceof Error ? err.message : String(err);
    }
    Assert(
        /must be settled as 'Provisional' before ratification to 'Approved'/i.test(directApproveErr),
        `Finding 658: ProcessDocumentation direct Approved before Provisional MUST fail (got: ${directApproveErr})`,
    );

    const provSettled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(prop, 'Provisional', steward, ctx.Provider),
    );
    AssertEqual(provSettled.Settled, true, 'Finding 658: ProcessDocumentation Provisional settlement must succeed');
    const provConceptReloaded = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await provConceptReloaded.InnerLoad(CompositeKey.FromID(procDocConcept.ID)), 'Finding 658: ProcessDoc concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(provConceptReloaded.Status, 'Provisional', 'Finding 658: ProcessDoc concept status must be Provisional');
}

/**
 * Finding 662 live-DB verification:
 * 1. D32 Policy block still fires under `Mode = 'Auto With Audit'`, `PreferredNonHumanApprovalMode = 'Policy'`,
 *    AND `PublishNonHumanApprovals = true`.
 * 2. `Resolve Graph Contradiction` proposal type is refused by D32 even under `Mode = 'Auto'`.
 * 3. Untrusted evidence blocks auto-promotion through ALL 4 non-chunk source kinds:
 *    Note, Agent Run, Conversation Detail, and upstream unapproved Concept.
 */
export async function VerifyFinding662D32MatrixAndSourceKinds(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    policyConceptID: string,
    policyProposal: MJAIAgentLearningCycleProposalEntity,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    await verifyD32UnderAuditPolicyAndPublishModes(ctx, graph, policyConceptID, policyProposal, proposer, steward);
    await verifyD32ResolveContradictionBranch(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);
    await verifyD32UntrustedAllFourSourceKinds(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);
}

async function verifyD32UnderAuditPolicyAndPublishModes(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    policyConceptID: string,
    policyProposal: MJAIAgentLearningCycleProposalEntity,
    proposer: UserInfo,
    steward: UserInfo,
): Promise<void> {
    const policyFloorPattern = /D32 hard floor: concept type 'Policy'/i;

    // 1. PreferredNonHumanApprovalMode = 'Policy' -> STILL blocked by D32
    const policyModePromo = await ApplyAutomaticProposalPromotion(
        { Proposal: policyProposal, PreferredNonHumanApprovalMode: 'Policy' },
        proposer,
        ctx.Provider,
    );
    AssertEqual(policyModePromo.Promoted, false, 'Finding 662: Policy approval mode MUST still enforce D32');
    Assert(policyFloorPattern.test(policyModePromo.Route.Reasons.join(' ')), 'Finding 662: Policy approval mode must cite Policy D32 floor');
    const rawPolicyMode = await AttemptRawConceptAutoApprovalSave(ctx, policyConceptID, policyProposal.ID, proposer.ID, 'Policy');
    AssertEqual(rawPolicyMode.Saved, false, 'Finding 662: raw Policy entity-server frame MUST still enforce D32');
    Assert(policyFloorPattern.test(rawPolicyMode.Message), `Finding 662: raw Policy refusal mismatch (got: ${rawPolicyMode.Message})`);

    // 2. Mode = 'Auto With Audit' on Create Canon Concept:Policy -> STILL blocked by D32
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const dcRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Graph Decision Classes',
            Fields: ['ID'],
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [DecisionClass] = 'Create Canon Concept:Policy'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(dcRes.Success && dcRes.Results.length === 1, 'Finding 662: Policy decision class row must exist');
    const dcRow = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', steward);
    Assert(await dcRow.InnerLoad(CompositeKey.FromID(dcRes.Results[0].ID)), 'Finding 662: Policy decision class must load'); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    dcRow.Mode = 'Auto With Audit';
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dcRow.Save()),
        `Finding 662: switching Policy class to Auto With Audit failed: ${dcRow.LatestResult?.CompleteMessage ?? ''}`,
    );
    try {
        const auditPromo = await ApplyAutomaticProposalPromotion({ Proposal: policyProposal }, proposer, ctx.Provider);
        AssertEqual(auditPromo.Promoted, false, 'Finding 662: Auto With Audit MUST still enforce D32');
        Assert(policyFloorPattern.test(auditPromo.Route.Reasons.join(' ')), 'Finding 662: Auto With Audit must cite Policy D32 floor');
    } finally {
        dcRow.Mode = 'Auto';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dcRow.Save()),
            'Finding 662: restoring Policy class to Auto must succeed',
        );
    }

    // 3. PublishNonHumanApprovals = true -> STILL blocked by D32
    const graphHandle = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    Assert(await graphHandle.InnerLoad(CompositeKey.FromID(graph.ID)), 'Finding 662: graph must reload'); // first-pk-ok: MJ: Graphs single PK ID
    graphHandle.PublishNonHumanApprovals = true;
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save()),
        'Finding 662: setting PublishNonHumanApprovals=true must succeed',
    );
    try {
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
        const pubPromo = await ApplyAutomaticProposalPromotion({ Proposal: policyProposal }, proposer, ctx.Provider);
        AssertEqual(pubPromo.Promoted, false, 'Finding 662: PublishNonHumanApprovals=true MUST still enforce D32');
        Assert(policyFloorPattern.test(pubPromo.Route.Reasons.join(' ')), 'Finding 662: published graph must still cite Policy D32 floor');
    } finally {
        graphHandle.PublishNonHumanApprovals = false;
        const restored = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save());
        Assert(restored, 'Finding 662/672: restoring PublishNonHumanApprovals=false must succeed');
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    }
}

async function verifyD32ResolveContradictionBranch(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const resolveConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 ResolveContradiction ${suffix}`,
            Description: 'Resolve Graph Contradiction proposal must never auto-promote.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: resolveProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: resolveConcept.ID,
        ProposalType: 'Resolve Graph Contradiction',
        Title: resolveConcept.Name,
        Claim: 'Resolve contradiction between competing definitions.',
        ProblemKey: `w5p2:d32:resolve-contradiction:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });
    const promo = await ApplyAutomaticProposalPromotion({ Proposal: resolveProp }, proposer, ctx.Provider);
    AssertEqual(promo.Promoted, false, 'Finding 662: Resolve Graph Contradiction MUST never auto-promote');
    Assert(
        /D32 hard floor: proposals contradicting or superseding/i.test(promo.Route.Reasons.join(' ')),
        `Finding 662: router must cite Resolve Graph Contradiction D32 floor (got: ${promo.Route.Reasons.join(' ')})`,
    );
    const raw = await AttemptRawConceptAutoApprovalSave(ctx, resolveConcept.ID, resolveProp.ID, proposer.ID);
    AssertEqual(raw.Saved, false, 'Finding 662: raw entity server MUST refuse Resolve Graph Contradiction');
    Assert(
        /D32 hard floor: proposals contradicting or superseding/i.test(raw.Message),
        `Finding 662: entity server must cite Resolve Graph Contradiction D32 floor (got: ${raw.Message})`,
    );
}

async function verifyD32UntrustedAllFourSourceKinds(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const { Agent: noteAgent, Note: pendingNote } = await CreateWave5ThrowawayAgentAndNote(
        ctx,
        lookups,
        graph.ID,
        `${suffix}-d32-note`,
        tracker,
        proposer.ID,
        'Pending',
        proposer,
    );
    const agentRunID = await CreateWave5AgentRun(ctx, noteAgent.ID, proposer, tracker);
    const { ConversationDetailID } = await CreateWave5ConversationDetail(
        ctx,
        proposer,
        `D32 untrusted conversation statement ${suffix}`,
        `${suffix}-d32-conv`,
        tracker,
    );
    const upstreamProposed = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Upstream Proposed ${suffix}`,
            Description: 'Unapproved upstream concept cited as source.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );

    const cases: Array<{
        readonly Key: string;
        readonly ExtraSource: Parameters<typeof CreateAIReviewedConceptProposal>[2]['Sources'][number];
    }> = [
        { Key: 'note', ExtraSource: { Kind: 'Note', NoteID: pendingNote.ID, Role: 'Supporting Note', TrustTier: 'Approved Canon' } },
        { Key: 'agentrun', ExtraSource: { Kind: 'AgentRun', AgentRunID: agentRunID, Role: 'Exemplar Run', TrustTier: 'Approved Canon' } },
        { Key: 'convdetail', ExtraSource: { Kind: 'ConversationDetail', ConversationDetailID, Role: 'Other', TrustTier: 'Approved Canon' } },
        { Key: 'upstream-concept', ExtraSource: { Kind: 'GraphConcept', GraphConceptID: upstreamProposed.ID, Role: 'Other', TrustTier: 'Approved Canon' } },
    ];

    for (const c of cases) {
        const target = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P2 D32 Untrusted ${c.Key} ${suffix}`,
                Description: `Backed by trusted chunk + untrusted ${c.Key}.`,
                Status: 'Proposed',
                Origin: 'Inferred',
            },
            tracker,
        );
        const { Proposal } = await CreateAIReviewedConceptProposal(ctx, lookups, {
            GraphID: graph.ID,
            ConceptID: target.ID,
            Title: target.Name,
            Claim: `Claim citing untrusted ${c.Key}.`,
            ProblemKey: `w5p2:d32:src-${c.Key}:${suffix}`,
            Sources: [trustedSource.SourceInput, c.ExtraSource],
            ProposerUser: proposer,
        });
        AssertEqual(
            Proposal.SourceTrustCeiling,
            'Untrusted External',
            `Finding 662 (${c.Key}): server must derive Untrusted External trust ceiling`,
        );
        const promo = await ApplyAutomaticProposalPromotion({ Proposal }, proposer, ctx.Provider);
        AssertEqual(promo.Promoted, false, `Finding 662 (${c.Key}): router MUST refuse untrusted ${c.Key}`);
        Assert(
            /Untrusted External/i.test(promo.Route.Reasons.join(' ')),
            `Finding 662 (${c.Key}): router refusal must cite Untrusted External (got: ${promo.Route.Reasons.join(' ')})`,
        );
        const raw = await AttemptRawConceptAutoApprovalSave(ctx, target.ID, Proposal.ID, proposer.ID);
        AssertEqual(raw.Saved, false, `Finding 662 (${c.Key}): raw entity server MUST refuse untrusted ${c.Key}`);
        Assert(
            /Untrusted External/i.test(raw.Message),
            `Finding 662 (${c.Key}): entity server refusal must cite Untrusted External (got: ${raw.Message})`,
        );
    }
}
