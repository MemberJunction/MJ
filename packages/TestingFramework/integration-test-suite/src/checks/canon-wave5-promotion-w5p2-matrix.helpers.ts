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
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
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
    CreateWave5User,
    GrantWave5GraphPermission,
    RecordConceptProposalWithRequest,
    W5P_FIXTURE_TAG,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    AttemptRawConceptAutoApprovalSave,
    AttemptRawEdgeAutoApprovalSave,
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

    // 1b. Steward outside direct client CRUD (agent/background run) -> REFUSED with explicit authority-key message
    const nonClientCs = await buildContentSource(steward, 'nonclient');
    const nonClientSaved = await nonClientCs.Save();
    AssertEqual(nonClientSaved, false, 'Finding 657: steward setting SourceTrustTier outside client boundary MUST be refused');
    Assert(
        /GraphOverlay authority keys|Approve permission/i.test(nonClientCs.LatestResult?.CompleteMessage ?? ''),
        `Finding 657/691: non-client ContentSource refusal must explain authority key guard (got: ${nonClientCs.LatestResult?.CompleteMessage ?? ''})`,
    );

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

    // 2. Proposal Sources: positive control (server-managed RecordCanonProposal DID persist the row) + direct client refusal
    const srcCheckRv = RunView.FromMetadataProvider(ctx.Provider);
    const existingSrcRes = await srcCheckRv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
            Fields: ['ID'],
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(draftProposalID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(
        existingSrcRes.Success && existingSrcRes.Results.length >= 1,
        'Finding 657/691 positive control: server-managed RecordCanonProposal must persist Proposal Sources on the Draft proposal',
    );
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
    Assert(
        /server-managed|cannot be created directly/i.test(directSrc.LatestResult?.CompleteMessage ?? ''),
        `Finding 657/691: direct Proposal Sources refusal must cite server-managed lock (got: ${directSrc.LatestResult?.CompleteMessage ?? ''})`,
    );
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

export interface W5P2D32MatrixTargets {
    readonly Policy: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly Process: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly ContradictsConcept: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly SupersedesConcept: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly ContradictsEdge: { readonly EdgeID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
    readonly Untrusted: { readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity };
}

interface D32FloorMatrixCase {
    readonly Label: string;
    readonly TargetKind: 'concept' | 'edge';
    readonly TargetID: string;
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly DecisionClass: string;
    readonly ExpectedPattern: RegExp;
    readonly RequireExternalReviewMode?: boolean;
}

/**
 * Findings 662, 680 & 686 live-DB verification:
 * 1. EVERY D32 hard floor (Policy, Process, Contradicts/Supersedes, Untrusted, ExternalAudience) is
 *    verified across ALL 3 cells (`PreferredNonHumanApprovalMode = 'Policy'`, `Mode = 'Auto With Audit'`,
 *    and `PublishNonHumanApprovals = true`) via BOTH the router AND raw entity-server saves.
 * 2. Untrusted evidence blocks auto-promotion through ALL 4 non-chunk source kinds:
 *    Note, Agent Run, Conversation Detail, and upstream unapproved Concept.
 * 3. Entity-server guard refuses a Read-only acting user lacking `Use` permission on the graph (Finding 686).
 */
export async function VerifyFinding662D32MatrixAndSourceKinds(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    targets: W5P2D32MatrixTargets,
    proposer: UserInfo,
    steward: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const resolveTarget = await verifyD32ResolveContradictionBranch(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);
    const extMatrixConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P2 D32 Matrix ExtAudience ${suffix}`,
            Description: 'External-audience Term concept for full settings matrix.',
            Status: 'Proposed',
            Origin: 'Inferred',
        },
        tracker,
    );
    const { Proposal: extMatrixProp } = await CreateAIReviewedConceptProposal(ctx, lookups, {
        GraphID: graph.ID,
        ConceptID: extMatrixConcept.ID,
        Title: extMatrixConcept.Name,
        Claim: 'External-audience matrix claim.',
        ProblemKey: `w5p2:d32:matrix-ext:${suffix}`,
        Sources: [trustedSource.SourceInput],
        ProposerUser: proposer,
    });

    const cases: readonly D32FloorMatrixCase[] = [
        {
            Label: 'Policy',
            TargetKind: 'concept',
            TargetID: targets.Policy.ConceptID,
            Proposal: targets.Policy.Proposal,
            DecisionClass: 'Create Canon Concept:Policy',
            ExpectedPattern: /D32 hard floor: concept type 'Policy'/i,
        },
        {
            Label: 'Process',
            TargetKind: 'concept',
            TargetID: targets.Process.ConceptID,
            Proposal: targets.Process.Proposal,
            DecisionClass: 'Create Canon Concept:Process',
            ExpectedPattern: /D32 hard floor: concept type 'Process'/i,
        },
        {
            Label: 'ResolveContradiction',
            TargetKind: 'concept',
            TargetID: resolveTarget.ConceptID,
            Proposal: resolveTarget.Proposal,
            DecisionClass: 'Resolve Graph Contradiction',
            ExpectedPattern: /D32 hard floor: proposals contradicting or superseding/i,
        },
        {
            Label: 'ContradictsConcept',
            TargetKind: 'concept',
            TargetID: targets.ContradictsConcept.ConceptID,
            Proposal: targets.ContradictsConcept.Proposal,
            DecisionClass: 'Create Canon Concept:Term',
            ExpectedPattern: /D32 hard floor: proposals contradicting or superseding/i,
        },
        {
            Label: 'SupersedesConcept',
            TargetKind: 'concept',
            TargetID: targets.SupersedesConcept.ConceptID,
            Proposal: targets.SupersedesConcept.Proposal,
            DecisionClass: 'Create Canon Concept:Term',
            ExpectedPattern: /D32 hard floor: proposals contradicting or superseding/i,
        },
        {
            Label: 'ContradictsEdge',
            TargetKind: 'edge',
            TargetID: targets.ContradictsEdge.EdgeID,
            Proposal: targets.ContradictsEdge.Proposal,
            DecisionClass: 'Create Graph Edge',
            ExpectedPattern: /D32 hard floor: proposals contradicting or superseding/i,
        },
        {
            Label: 'Untrusted',
            TargetKind: 'concept',
            TargetID: targets.Untrusted.ConceptID,
            Proposal: targets.Untrusted.Proposal,
            DecisionClass: 'Create Canon Concept:Term',
            ExpectedPattern: /Untrusted External/i,
        },
        {
            Label: 'ExternalAudience',
            TargetKind: 'concept',
            TargetID: extMatrixConcept.ID,
            Proposal: extMatrixProp,
            DecisionClass: 'Create Canon Concept:Term',
            ExpectedPattern: /Graph:ExternalAudience/i,
            RequireExternalReviewMode: true,
        },
    ];

    await verifyAllFloorsAcrossSettingsCells(ctx, graph, cases, proposer, steward);
    await verifyEntityServerUsePermissionRefusal(ctx, lookups, graph, extMatrixConcept.ID, extMatrixProp.ID, suffix, tracker);
    await verifyD32UntrustedAllFourSourceKinds(ctx, lookups, graph, trustedSource, proposer, suffix, tracker);
}

interface SwitchedDecisionClassHandle {
    readonly DecisionClass: string;
    readonly Row: MJGraphDecisionClassEntity;
    readonly PreviousMode: MJGraphDecisionClassEntity['Mode'];
}

async function setDecisionClassModeForSteward(
    ctx: IntegrationCheckContext,
    graphID: string,
    decisionClass: string,
    mode: MJGraphDecisionClassEntity['Mode'],
    steward: UserInfo,
): Promise<SwitchedDecisionClassHandle> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const dcRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Graph Decision Classes',
            Fields: ['ID'],
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graphID)}' AND [DecisionClass] = '${EscapeSQLString(decisionClass)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(dcRes.Success && dcRes.Results.length === 1, `Finding 680: decision class '${decisionClass}' row must exist`);
    const dcRow = await ctx.Provider.GetEntityObject<MJGraphDecisionClassEntity>('MJ: Graph Decision Classes', steward);
    Assert(await dcRow.InnerLoad(CompositeKey.FromID(dcRes.Results[0].ID)), `Finding 680: decision class '${decisionClass}' must load`); // first-pk-ok: MJ: Graph Decision Classes single PK ID
    const previousMode = dcRow.Mode;
    dcRow.Mode = mode;
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => dcRow.Save()),
        `Finding 680: switching '${decisionClass}' to '${mode}' failed: ${dcRow.LatestResult?.CompleteMessage ?? ''}`,
    );
    return { DecisionClass: decisionClass, Row: dcRow, PreviousMode: previousMode };
}

async function restoreDecisionClassHandles(handles: readonly SwitchedDecisionClassHandle[]): Promise<void> {
    const failures: string[] = [];
    for (let i = handles.length - 1; i >= 0; i--) {
        const entry = handles[i];
        try {
            entry.Row.Mode = entry.PreviousMode;
            const saved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => entry.Row.Save());
            if (!saved) {
                failures.push(`'${entry.DecisionClass}' -> '${entry.PreviousMode}': ${entry.Row.LatestResult?.CompleteMessage ?? 'save returned false'}`);
            }
        } catch (err: unknown) {
            failures.push(`'${entry.DecisionClass}' -> '${entry.PreviousMode}': ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    Assert(failures.length === 0, `Finding 703: failed restoring decision class modes: ${failures.join('; ')}`);
}

async function assertMatrixCaseBlocked(
    ctx: IntegrationCheckContext,
    graphID: string,
    c: D32FloorMatrixCase,
    proposer: UserInfo,
    steward: UserInfo,
    cellLabel: string,
    approvalMode: 'AI Reviewer' | 'Policy' = 'AI Reviewer',
): Promise<void> {
    const runAssertion = async (): Promise<void> => {
        const promo = await ApplyAutomaticProposalPromotion(
            { Proposal: c.Proposal, ...(approvalMode === 'Policy' ? { PreferredNonHumanApprovalMode: 'Policy' } : {}) },
            proposer,
            ctx.Provider,
        );
        AssertEqual(promo.Promoted, false, `Finding 680/696 [${cellLabel} / ${c.Label}]: router MUST enforce D32`);
        Assert(
            c.ExpectedPattern.test(promo.Route.Reasons.join(' ')),
            `Finding 680/696 [${cellLabel} / ${c.Label}]: router reason mismatch (got: ${promo.Route.Reasons.join(' ')})`,
        );
        const raw =
            c.TargetKind === 'edge'
                ? await AttemptRawEdgeAutoApprovalSave(ctx, c.TargetID, c.Proposal.ID, proposer.ID, approvalMode)
                : await AttemptRawConceptAutoApprovalSave(ctx, c.TargetID, c.Proposal.ID, proposer.ID, approvalMode);
        AssertEqual(raw.Saved, false, `Finding 680/696 [${cellLabel} / ${c.Label}]: raw entity-server save MUST enforce D32`);
        Assert(
            c.ExpectedPattern.test(raw.Message),
            `Finding 680/696 [${cellLabel} / ${c.Label}]: raw entity-server refusal mismatch (got: ${raw.Message})`,
        );
    };

    if (!c.RequireExternalReviewMode) {
        await runAssertion();
        return;
    }
    const extHandles: SwitchedDecisionClassHandle[] = [];
    try {
        extHandles.push(
            await setDecisionClassModeForSteward(ctx, graphID, GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS, 'Review', steward),
        );
        await runAssertion();
    } finally {
        await restoreDecisionClassHandles(extHandles);
    }
}

async function verifyAllFloorsAcrossSettingsCells(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    cases: readonly D32FloorMatrixCase[],
    proposer: UserInfo,
    steward: UserInfo,
): Promise<void> {
    // Cell 1: PreferredNonHumanApprovalMode = 'Policy' — ALL D32 floors (incl. stored Contradicts, Supersedes & edge)
    for (const c of cases) {
        await assertMatrixCaseBlocked(ctx, graph.ID, c, proposer, steward, 'PolicyApprovalMode', 'Policy');
    }

    // Cell 2: Mode = 'Auto With Audit' on every decision class (Finding 703: switch inside try, restore captured previous modes per-row)
    const distinctClasses = Array.from(new Set(cases.map((c) => c.DecisionClass)));
    const switchedHandles: SwitchedDecisionClassHandle[] = [];
    try {
        for (const cls of distinctClasses) {
            switchedHandles.push(await setDecisionClassModeForSteward(ctx, graph.ID, cls, 'Auto With Audit', steward));
        }
        for (const c of cases) {
            await assertMatrixCaseBlocked(ctx, graph.ID, c, proposer, steward, 'AutoWithAudit');
        }
    } finally {
        await restoreDecisionClassHandles(switchedHandles);
    }

    // Cell 3: PublishNonHumanApprovals = true — ALL D32 floors (router + raw entity-server save)
    const graphHandle = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', ctx.User);
    Assert(await graphHandle.InnerLoad(CompositeKey.FromID(graph.ID)), 'Finding 680: graph must reload'); // first-pk-ok: MJ: Graphs single PK ID
    const prevPublish = graphHandle.PublishNonHumanApprovals;
    let publishMutated = false;
    try {
        graphHandle.PublishNonHumanApprovals = true;
        Assert(await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save()), 'Finding 680: setting PublishNonHumanApprovals=true must succeed');
        publishMutated = true;
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
        for (const c of cases) {
            await assertMatrixCaseBlocked(ctx, graph.ID, c, proposer, steward, 'PublishNonHumanApprovals');
        }
    } finally {
        if (publishMutated) {
            graphHandle.PublishNonHumanApprovals = prevPublish;
            const restored = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => graphHandle.Save());
            Assert(restored, 'Finding 680/672/703: restoring PublishNonHumanApprovals must succeed');
            await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
        }
    }
}

async function verifyEntityServerUsePermissionRefusal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    conceptID: string,
    proposalID: string,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const readOnlyUser = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'W5P2 ReadOnlyGuard', suffix, tracker);
    await GrantWave5GraphPermission(ctx, graph.ID, readOnlyUser.ID, 'Read', tracker);
    const raw = await AttemptRawConceptAutoApprovalSave(ctx, conceptID, proposalID, readOnlyUser.ID);
    AssertEqual(raw.Saved, false, 'Finding 686: Read-only acting user lacking Use permission MUST be refused at the entity-server guard');
    Assert(
        /Use permission/i.test(raw.Message),
        `Finding 686: entity-server guard refusal must cite Use permission (got: ${raw.Message})`,
    );
}

async function verifyD32ResolveContradictionBranch(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graph: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    proposer: UserInfo,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<{ readonly ConceptID: string; readonly Proposal: MJAIAgentLearningCycleProposalEntity }> {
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
    return { ConceptID: resolveConcept.ID, Proposal: resolveProp };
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
    const { ConversationDetailID, AuthorUserWithConvRole } = await CreateWave5ConversationDetail(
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
        readonly ActingProposer: UserInfo;
        readonly ExpectedDistinctUserCount?: number;
    }> = [
        { Key: 'note', ExtraSource: { Kind: 'Note', NoteID: pendingNote.ID, Role: 'Supporting Note', TrustTier: 'Approved Canon' }, ActingProposer: proposer },
        { Key: 'agentrun', ExtraSource: { Kind: 'AgentRun', AgentRunID: agentRunID, Role: 'Exemplar Run', TrustTier: 'Approved Canon' }, ActingProposer: proposer },
        {
            Key: 'convdetail',
            ExtraSource: { Kind: 'ConversationDetail', ConversationDetailID, Role: 'Other', TrustTier: 'Approved Canon' },
            ActingProposer: AuthorUserWithConvRole,
            ExpectedDistinctUserCount: 1,
        },
        { Key: 'upstream-concept', ExtraSource: { Kind: 'GraphConcept', GraphConceptID: upstreamProposed.ID, Role: 'Other', TrustTier: 'Approved Canon' }, ActingProposer: proposer },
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
            ProposerUser: c.ActingProposer,
        });
        AssertEqual(
            Proposal.SourceTrustCeiling,
            'Untrusted External',
            `Finding 662 (${c.Key}): server must derive Untrusted External trust ceiling`,
        );
        if (c.ExpectedDistinctUserCount != null) {
            AssertEqual(
                Proposal.DistinctUserCount,
                c.ExpectedDistinctUserCount,
                `Finding 697 (${c.Key}): proposer readability on real product-owned ConversationDetail must count ${c.ExpectedDistinctUserCount} distinct human author`,
            );
        }
        const promo = await ApplyAutomaticProposalPromotion({ Proposal }, c.ActingProposer, ctx.Provider);
        AssertEqual(promo.Promoted, false, `Finding 662 (${c.Key}): router MUST refuse untrusted ${c.Key}`);
        Assert(
            /Untrusted External/i.test(promo.Route.Reasons.join(' ')),
            `Finding 662 (${c.Key}): router refusal must cite Untrusted External (got: ${promo.Route.Reasons.join(' ')})`,
        );
        const raw = await AttemptRawConceptAutoApprovalSave(ctx, target.ID, Proposal.ID, c.ActingProposer.ID);
        AssertEqual(raw.Saved, false, `Finding 662 (${c.Key}): raw entity server MUST refuse untrusted ${c.Key}`);
        Assert(
            /Untrusted External/i.test(raw.Message),
            `Finding 662 (${c.Key}): entity server refusal must cite Untrusted External (got: ${raw.Message})`,
        );
    }
}
