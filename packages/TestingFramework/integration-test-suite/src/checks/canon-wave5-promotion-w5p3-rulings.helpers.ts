/**
 * @fileoverview Real-database Slice 5.4 ruling verification helpers for Findings `773` / `1123` / `1150`
 * (server-side blind `CaseFor`/`CaseAgainst` withholding through the real `PersistCanonAIReviewStampAtomically`
 * writer + steward direct `RunView` before/after settlement) and `841` / `1157` (Provisional extension cap
 * `canon.provisional.maxExtensions` = 2 from stored rows + group Provisional extension amending A54).
 */

import { CompositeKey, RunView, type UserInfo } from '@memberjunction/core';
import {
    CANON_REVIEWER_AGENT_ID,
    PROPOSAL_LEDGER_ENTITY,
    ProcessExpiredProvisionalProposals,
    type MJAIAgentContextItemEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRunEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    ApplyRandomHoldout,
    BuildCanonReviewBrief,
    FormatConceptCitationToken,
    PersistCanonAIReviewStampAtomically,
    PersistCanonContextItems,
    type CanonResolvedConceptItem,
} from '@memberjunction/ai-agents';
// Subpath import avoids loading `@memberjunction/server` barrel (`LoadConfig()` + top-level
// `EnsureImpersonationDataHooksRegistered()`) when DB-less unit-test shards load the check registry (Finding 1168).
import { CanonStewardResolver } from '@memberjunction/server/canon-steward-resolver';
import type { AppContext } from '@memberjunction/server';
import { UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateWave5Concept,
    RecordConceptProposalWithRequest,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import type { W5P2SharedControlSource } from './canon-wave5-promotion-w5p2.helpers';

export interface RulingCheckActors {
    readonly Steward: UserInfo;
    readonly StewardCtx: AppContext;
    readonly Proposer: UserInfo;
}

interface ParsedBatchItemResult {
    readonly RequestID: string;
    readonly Succeeded: boolean;
    readonly ErrorMessage: string | null;
}

async function assertRequestStillOpen(ctx: IntegrationCheckContext, requestId: string, label: string): Promise<void> {
    const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await req.InnerLoad(CompositeKey.FromID(requestId)), `${label}: request '${requestId}' must reload`); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(req.Status, 'Requested', `${label}: refused request must remain Status='Requested'`);
}

/**
 * Findings 773, 1123 & 1150 real-DB check: stamps a blind proposal through the REAL
 * `PersistCanonAIReviewStampAtomically` writer, proves a steward's direct `RunView` AND
 * `CanonReviewQueueGroups` payload omit `CaseFor` and `CaseAgainst` before settlement,
 * and proves both are present in direct `RunView` immediately after settlement.
 */
export async function VerifyFinding773BlindCaseWithholdingAndReveal(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: RulingCheckActors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const blindConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 Finding 773 Blind Term ${suffix}`,
            Description: 'Blind-sample CaseFor/CaseAgainst withholding test concept',
            Status: 'Proposed',
            Origin: 'Declared',
        },
        tracker,
    );
    const blindRecorded = await RecordConceptProposalWithRequest(ctx, {
        GraphID: graphA.ID,
        ConceptID: blindConcept.ID,
        Title: blindConcept.Name,
        Claim: 'Finding 773 blind-sample withholding claim.',
        ProblemKey: `w5p3:f773-blind:${suffix}`,
        ProposingModelID: lookups.ModelAID,
        Sources: [trustedSource.SourceInput],
        ProposerUser: actors.Proposer,
    });
    const secretCaseFor = `F773-SECRET-CASE-FOR-${suffix}`;
    const secretCaseAgainst = `F773-SECRET-CASE-AGAINST-${suffix}`;
    const blindBrief = BuildCanonReviewBrief({
        ProposalID: blindRecorded.ProposalID,
        ProposalType: 'Create Canon Concept',
        Title: blindConcept.Name,
        Claim: 'Finding 773 blind-sample withholding claim.',
        TargetSummary: `Graph: ${graphA.Name} -> Concept: ${blindConcept.Name}`,
        EvidenceLinks: [],
        Dependents: [],
        CaseFor: [secretCaseFor],
        CaseAgainst: [secretCaseAgainst],
        ImpactLevel: 'Low',
        ConfidenceScore: 0.91,
        ForceHideRecommendation: true,
        BlindSampleRate: 1.0,
        Recommendation: {
            Decision: 'Approve',
            Rationale: 'F773 blind rationale',
            Confidence: 0.91,
            CalibratedConfidence: 0.91,
            ReviewerModelID: lookups.ModelBID,
        },
    });

    // Findings 1123 & 1150: stamp via REAL PersistCanonAIReviewStampAtomically writer (unredacted Brief input!)
    const propEntity = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await propEntity.InnerLoad(CompositeKey.FromID(blindRecorded.ProposalID)), 'Finding 773: blind proposal must load'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    await PersistCanonAIReviewStampAtomically({
        Proposal: propEntity,
        Brief: blindBrief,
        EffectiveReviewerModelID: lookups.ModelBID,
        Decision: 'Approve',
        Rationale: 'F773 blind rationale',
        CalibratedConfidence: 0.91,
        ReviewedAt: new Date(),
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });

    // Findings 773, 1123 & 1150: steward's DIRECT RunView of ReviewBrief MUST have neither CaseFor nor CaseAgainst before settlement!
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const directBefore = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ReviewBrief'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'ReviewBrief'],
            ExtraFilter: `[ID] = '${blindRecorded.ProposalID}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        actors.Steward,
    );
    Assert(directBefore.Success && (directBefore.Results?.length ?? 0) === 1, `Finding 1123: steward direct RunView before settlement failed: ${directBefore.ErrorMessage ?? ''}`);
    const directBriefBeforeRaw = directBefore.Results![0].ReviewBrief ?? '';
    Assert(!directBriefBeforeRaw.includes(secretCaseFor), 'Finding 1123: steward direct RunView MUST NOT see CaseFor before settlement');
    Assert(!directBriefBeforeRaw.includes(secretCaseAgainst), 'Finding 1123: steward direct RunView MUST NOT see CaseAgainst before settlement');
    const directBriefBefore = JSON.parse(directBriefBeforeRaw) as Record<string, unknown>;
    Assert(!('CaseFor' in directBriefBefore), 'Finding 1123: CaseFor key must be absent in direct RunView ReviewBrief before settlement');
    Assert(!('CaseAgainst' in directBriefBefore), 'Finding 1123: CaseAgainst key must be absent in direct RunView ReviewBrief before settlement');

    // Before settlement: CanonReviewQueueGroups payload MUST also omit CaseFor and CaseAgainst completely
    const queueBefore = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, actors.StewardCtx);
    Assert(queueBefore.Success, `Finding 773: CanonReviewQueueGroups failed: ${queueBefore.ErrorMessage ?? ''}`);
    Assert(!queueBefore.ItemsJSON.includes(secretCaseFor), 'Finding 773: secret CaseFor MUST NOT appear in queue payload before settlement');
    Assert(!queueBefore.ItemsJSON.includes(secretCaseAgainst), 'Finding 773: secret CaseAgainst MUST NOT appear in queue payload before settlement');
    const queueItems = JSON.parse(queueBefore.ItemsJSON) as Array<{ RequestID: string; IsBlindSample: boolean; ReviewBrief: string | null }>;
    const blindQueueItem = queueItems.find((i) => UUIDsEqual(i.RequestID, blindRecorded.ApprovalRequestID!));
    Assert(Boolean(blindQueueItem) && blindQueueItem!.IsBlindSample === true, 'Finding 773: blind item must appear in queue as IsBlindSample=true');
    const parsedBefore = JSON.parse(blindQueueItem!.ReviewBrief ?? '{}') as Record<string, unknown>;
    Assert(!('CaseFor' in parsedBefore), 'Finding 773: CaseFor key must be absent from unsettled blind queue ReviewBrief');
    Assert(!('CaseAgainst' in parsedBefore), 'Finding 773: CaseAgainst key must be absent from unsettled blind queue ReviewBrief');

    // Settle blind item -> CaseFor, CaseAgainst, and Recommendation are revealed on persisted proposal
    const settledBlind = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [blindRecorded.ApprovalRequestID!], Decision: 'Approved' },
        actors.StewardCtx,
    );
    Assert(settledBlind.Success && settledBlind.SucceededCount === 1, `Finding 773: blind settlement failed: ${settledBlind.ErrorMessage ?? ''}`);

    // Steward's DIRECT RunView after settlement MUST see BOTH CaseFor and CaseAgainst!
    const directAfter = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ReviewBrief'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'ReviewBrief'],
            ExtraFilter: `[ID] = '${blindRecorded.ProposalID}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        actors.Steward,
    );
    Assert(directAfter.Success && (directAfter.Results?.length ?? 0) === 1, `Finding 1123: steward direct RunView after settlement failed: ${directAfter.ErrorMessage ?? ''}`);
    const parsedAfter = JSON.parse(directAfter.Results![0].ReviewBrief ?? '{}') as { CaseFor?: string[]; CaseAgainst?: string[]; Recommendation?: { Decision?: string } };
    AssertEqual(parsedAfter.CaseFor?.[0], secretCaseFor, 'Finding 773/1123: CaseFor must be present in direct RunView after settlement');
    AssertEqual(parsedAfter.CaseAgainst?.[0], secretCaseAgainst, 'Finding 773/1123: CaseAgainst must be present in direct RunView after settlement');
    AssertEqual(parsedAfter.Recommendation?.Decision, 'Approve', 'Finding 773: Recommendation must be revealed after settlement');
}

/**
 * Finding 841 & 1157 real-DB check (amending A54): proves at most 2 extensions per Provisional item
 * (`canon.provisional.maxExtensions` = 2 counted from stored rows), queue payload exposes extensions
 * used/remaining, group settlement MAY extend Provisional items with per-item cap enforcement, and
 * Approve still ratifies at-cap items.
 */
export async function VerifyFinding841ProvisionalExtensionCapAndGroupSettle(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    resolver: CanonStewardResolver,
    actors: RulingCheckActors,
    graphA: MJGraphEntity,
    trustedSource: W5P2SharedControlSource,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const createProvisionalConcept = async (
        label: string,
    ): Promise<{ readonly Concept: MJGraphConceptEntity; readonly InitialProposalID: string }> => {
        const c = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `W5P3 F841 ${label} ${suffix}`,
                Description: `Finding 841 provisional cap test (${label})`,
                Status: 'Proposed',
                Origin: 'Declared',
            },
            tracker,
        );
        const rec = await RecordConceptProposalWithRequest(ctx, {
            GraphID: graphA.ID,
            ConceptID: c.ID,
            Title: c.Name,
            Claim: `Initial provisional claim for ${label}`,
            ProblemKey: `w5p3:f841-${label}:${suffix}`,
            ProposingModelID: lookups.ModelAID,
            Sources: [trustedSource.SourceInput],
            ProposerUser: actors.Proposer,
        });
        const provSettle = await resolver.CanonBatchSettleReviewRequests(
            { RequestIDs: [rec.ApprovalRequestID!], Decision: 'Provisional' },
            actors.StewardCtx,
        );
        Assert(provSettle.Success && provSettle.SucceededCount === 1, `Finding 841 setup (${label}): initial Provisional settlement failed: ${provSettle.ErrorMessage ?? ''}`);
        return { Concept: c, InitialProposalID: rec.ProposalID };
    };

    const loadReviewByAfterMs = async (proposalId: string): Promise<Date> => {
        const p = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
        Assert(await p.InnerLoad(CompositeKey.FromID(proposalId)), `Finding 841: failed reloading proposal '${proposalId}' for ReviewByDate`); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        Assert(p.ReviewByDate instanceof Date, `Finding 841: expected persisted ReviewByDate on proposal '${proposalId}'`);
        return new Date(p.ReviewByDate!.getTime() + 60_000);
    };

    const atCapSetup = await createProvisionalConcept('AtCap');
    const underCapSetup = await createProvisionalConcept('UnderCap');
    const conceptAtCap = atCapSetup.Concept;
    const conceptUnderCap = underCapSetup.Concept;
    const scan1Now = new Date(
        Math.max(
            (await loadReviewByAfterMs(atCapSetup.InitialProposalID)).getTime(),
            (await loadReviewByAfterMs(underCapSetup.InitialProposalID)).getTime(),
        ),
    );

    const scan1 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: scan1Now });
    Assert(scan1.RaisedProposalIDs.length >= 2, `Finding 841: expected >=2 expiry ratifications raised, got ${scan1.RaisedProposalIDs.length}`);

    const findRaisedProposalForConcept = async (
        proposalIds: readonly string[],
        conceptId: string,
    ): Promise<{ ProposalID: string; RequestID: string }> => {
        for (const pid of proposalIds) {
            const p = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
            if ((await p.InnerLoad(CompositeKey.FromID(pid))) && UUIDsEqual(p.AppliedGraphConceptID, conceptId) && p.ApprovalRequestID) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                return { ProposalID: pid, RequestID: p.ApprovalRequestID };
            }
        }
        throw new Error(`Finding 841: could not locate raised ratification request for concept '${conceptId}'`);
    };

    const atCap1 = await findRaisedProposalForConcept(scan1.RaisedProposalIDs, conceptAtCap.ID);
    const underCap1 = await findRaisedProposalForConcept(scan1.RaisedProposalIDs, conceptUnderCap.ID);
    const reqAtCap1 = atCap1.RequestID;
    const reqUnderCap1 = underCap1.RequestID;

    // Extension #1 on conceptAtCap -> succeeds (1/2)
    const ext1 = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [reqAtCap1], Decision: 'Provisional', ExtensionReason: 'Finding 841 extension 1 of 2' },
        actors.StewardCtx,
    );
    Assert(ext1.Success && ext1.SucceededCount === 1, `Finding 841: extension 1/2 must succeed: ${ext1.ErrorMessage ?? ''}`);

    // Raise 2nd expiry ratification for conceptAtCap & extend -> succeeds (2/2)
    const scan2Now = await loadReviewByAfterMs(atCap1.ProposalID);
    const scan2 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: scan2Now });
    const atCap2 = await findRaisedProposalForConcept(scan2.RaisedProposalIDs, conceptAtCap.ID);
    const ext2 = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [atCap2.RequestID], Decision: 'Provisional', ExtensionReason: 'Finding 841 extension 2 of 2' },
        actors.StewardCtx,
    );
    Assert(ext2.Success && ext2.SucceededCount === 1, `Finding 841: extension 2/2 must succeed: ${ext2.ErrorMessage ?? ''}`);

    // Raise 3rd expiry ratification for conceptAtCap (now 2/2 = AT CAP!) & verify queue wire counts (Finding 1157)
    const scan3Now = await loadReviewByAfterMs(atCap2.ProposalID);
    const scan3 = await ProcessExpiredProvisionalProposals(graphA.ID, ctx.User, ctx.Provider, { Now: scan3Now });
    const atCap3 = await findRaisedProposalForConcept(scan3.RaisedProposalIDs, conceptAtCap.ID);
    const reqAtCap3 = atCap3.RequestID;

    const queueRes = await resolver.CanonReviewQueueGroups({ GraphID: graphA.ID, ImpactFilter: 'All' }, actors.StewardCtx);
    Assert(queueRes.Success, `Finding 1157: queue load failed: ${queueRes.ErrorMessage ?? ''}`);
    const queueItems = JSON.parse(queueRes.ItemsJSON) as Array<{
        RequestID: string;
        ProvisionalExtensionsUsed?: number | null;
        ProvisionalExtensionsRemaining?: number | null;
        MaxProvisionalExtensions?: number | null;
    }>;
    const atCapWire = queueItems.find((i) => UUIDsEqual(i.RequestID, reqAtCap3));
    const underCapWire = queueItems.find((i) => UUIDsEqual(i.RequestID, reqUnderCap1));
    AssertEqual(atCapWire?.ProvisionalExtensionsUsed, 2, 'Finding 1157: at-cap item must report ProvisionalExtensionsUsed=2');
    AssertEqual(atCapWire?.ProvisionalExtensionsRemaining, 0, 'Finding 1157: at-cap item must report ProvisionalExtensionsRemaining=0');
    AssertEqual(underCapWire?.ProvisionalExtensionsUsed, 0, 'Finding 1157: under-cap item must report ProvisionalExtensionsUsed=0');
    AssertEqual(underCapWire?.ProvisionalExtensionsRemaining, 2, 'Finding 1157: under-cap item must report ProvisionalExtensionsRemaining=2');

    // Group settlement with [reqAtCap3, reqUnderCap1] -> reqUnderCap1 succeeds, reqAtCap3 refused per-item!
    const groupExt = await resolver.CanonBatchSettleReviewRequests(
        {
            RequestIDs: [reqAtCap3, reqUnderCap1],
            Decision: 'Provisional',
            ExtensionReason: 'Finding 841 group extension test',
        },
        actors.StewardCtx,
    );
    Assert(
        !groupExt.Success && groupExt.SucceededCount === 1 && groupExt.FailedCount === 1,
        `Finding 841: group Provisional extension expected Succeeded=1 Failed=1, got Succeeded=${groupExt.SucceededCount} Failed=${groupExt.FailedCount} Error='${groupExt.ErrorMessage ?? ''}'`,
    );
    const groupItems = JSON.parse(groupExt.ResultsJSON) as ParsedBatchItemResult[];
    const underRes = groupItems.find((r) => UUIDsEqual(r.RequestID, reqUnderCap1));
    const atCapRes = groupItems.find((r) => UUIDsEqual(r.RequestID, reqAtCap3));
    Assert(underRes?.Succeeded === true, 'Finding 841: under-cap Provisional item MUST succeed in group extension (amending A54)');
    Assert(
        atCapRes?.Succeeded === false && (atCapRes.ErrorMessage ?? '').includes('reaching the maximum of 2 extensions'),
        `Finding 841: at-cap Provisional item must be refused with cap reason, got '${atCapRes?.ErrorMessage ?? ''}'`,
    );
    await assertRequestStillOpen(ctx, reqAtCap3, 'Finding 841 at-cap refused extension');

    // Ratifying at-cap item with Approved MUST still succeed!
    const ratifyAtCap = await resolver.CanonBatchSettleReviewRequests(
        { RequestIDs: [reqAtCap3], Decision: 'Approved' },
        actors.StewardCtx,
    );
    Assert(ratifyAtCap.Success && ratifyAtCap.SucceededCount === 1, `Finding 841: ratifying at-cap item as Approved must succeed: ${ratifyAtCap.ErrorMessage ?? ''}`);
    const reloadedAtCap = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await reloadedAtCap.InnerLoad(CompositeKey.FromID(conceptAtCap.ID)), 'Finding 841: ratified concept must reload'); // first-pk-ok: MJ: Graph Concepts single PK ID
    AssertEqual(reloadedAtCap.Status, 'Approved', 'Finding 841: ratified concept must transition to Approved');
}

/**
 * Finding 597 / D34 real-database integration verification (SQL Server & PostgreSQL):
 * Persists a live D34 random-holdout run to `MJ: AI Agent Context Items` with a real human-approved
 * `Policy` concept (protected, persisted as `EventType = 'Injected'`) and a real `Term` concept
 * (withheld at rate 1.0, persisted as `EventType = 'Withheld'` with `Details.WithholdReason = 'Random Holdout'`,
 * `HoldoutDecisionClass`, `HoldoutRate`, and `HoldoutSeed`), then reloads both rows from the database.
 */
export async function VerifyFinding597RandomHoldoutTelemetryPersistence(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    graphA: MJGraphEntity,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const policyConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 F597 Policy ${suffix}`,
            Description: 'Human-approved policy never withheld by D34 random holdout.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const termConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graphA.ID,
            ConceptTypeID: lookups.TermConceptTypeID,
            Name: `W5P3 F597 Term ${suffix}`,
            Description: 'Non-policy term withheld at 100% holdout rate for D34 verification.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );

    const agentRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
    agentRun.NewRecord();
    agentRun.AgentID = CANON_REVIEWER_AGENT_ID;
    agentRun.Status = 'Running';
    agentRun.StartedAt = new Date();
    agentRun.UserID = ctx.User.ID;
    Assert(await agentRun.Save(), `Finding 597 setup: failed creating AI Agent Run: ${agentRun.LatestResult?.CompleteMessage ?? ''}`);

    const createdContextItemIds: string[] = [];
    try {
        const makeItem = (c: MJGraphConceptEntity, conceptType: string, isPolicy: boolean): CanonResolvedConceptItem => ({
            ConceptID: c.ID,
            Name: c.Name,
            ConceptType: conceptType,
            Description: c.Description,
            Specification: null,
            Synonyms: [],
            Status: 'Approved',
            AuthorityTier: null,
            AuthorityRank: 50,
            GraphID: graphA.ID,
            GraphName: graphA.Name,
            Score: 0.92,
            CitationToken: FormatConceptCitationToken(c.ID, c.Name),
            VisibilityOutcome: 'Allowed',
            OriginRoute: 'Semantic',
            EffectiveFrom: null,
            EffectiveTo: null,
            IsConstraintPolicy: isPolicy,
            ApprovalMode: 'Person',
        });
        const policyItem = makeItem(policyConcept, 'Policy', true);
        const termItem = makeItem(termConcept, 'Term', false);
        const holdout = ApplyRandomHoldout([policyItem, termItem], {
            Enabled: true,
            HoldoutRate: 1.0,
            RunID: agentRun.ID,
            DecisionClass: 'Create Canon Concept:Term',
        });
        AssertEqual(holdout.HoldoutApplied, true, 'Finding 597: holdout at rate 1.0 must fire');
        AssertEqual(holdout.KeptConcepts.length, 1, 'Finding 597: D34 Policy must remain kept');
        Assert(UUIDsEqual(holdout.KeptConcepts[0].ConceptID, policyConcept.ID), 'Finding 597: kept concept must be Policy');

        const persistedIds = await PersistCanonContextItems({
            AgentRunID: agentRun.ID,
            InjectedConcepts: holdout.KeptConcepts,
            WithheldConcepts: [],
            RandomHoldout: {
                WithheldConcepts: [termItem],
                DecisionClass: holdout.DecisionClass,
                HoldoutRate: 1.0,
                Seed: agentRun.ID,
            },
            RecordRetrieved: false,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        createdContextItemIds.push(...persistedIds);
        AssertEqual(persistedIds.length, 2, `Finding 597: expected 2 persisted context item rows, got ${persistedIds.length}`);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const rowsRes = await rv.RunView<MJAIAgentContextItemEntity>(
            {
                EntityName: 'MJ: AI Agent Context Items',
                ExtraFilter: `[AgentRunID] = '${agentRun.ID}'`,
                ResultType: 'entity_object',
            },
            ctx.User,
        );
        Assert(rowsRes.Success, `Finding 597: failed querying MJ: AI Agent Context Items: ${rowsRes.ErrorMessage ?? ''}`);
        const injectedRow = rowsRes.Results.find((r) => r.EventType === 'Injected' && UUIDsEqual(r.GraphConceptID, policyConcept.ID));
        const holdoutRow = rowsRes.Results.find((r) => r.EventType === 'Withheld' && UUIDsEqual(r.GraphConceptID, termConcept.ID));
        Assert(Boolean(injectedRow), 'Finding 597: D34-protected Policy concept must persist as EventType=Injected');
        Assert(Boolean(holdoutRow), 'Finding 597: held-out Term concept must persist as EventType=Withheld');
        const details = JSON.parse(holdoutRow!.Details ?? '{}') as Record<string, unknown>;
        AssertEqual(details['VisibilityOutcome'], 'Allowed', 'Finding 597: holdout row must record VisibilityOutcome=Allowed');
        AssertEqual(details['WithholdReason'], 'Random Holdout', 'Finding 597: holdout row must record WithholdReason=Random Holdout');
        AssertEqual(details['HoldoutDecisionClass'], 'Create Canon Concept:Term', 'Finding 597: holdout row must record HoldoutDecisionClass');
        AssertEqual(details['HoldoutRate'], 1, 'Finding 597: holdout row must record HoldoutRate=1');
        Assert(UUIDsEqual(String(details['HoldoutSeed'] ?? ''), agentRun.ID), 'Finding 597: holdout row must record HoldoutSeed=AgentRunID');
    } finally {
        for (const id of createdContextItemIds) {
            const row = await ctx.Provider.GetEntityObject<MJAIAgentContextItemEntity>('MJ: AI Agent Context Items', ctx.User);
            if (await row.InnerLoad(CompositeKey.FromID(id))) { // first-pk-ok: MJ: AI Agent Context Items single PK ID
                await row.Delete();
            }
        }
        await agentRun.Delete();
    }
}
