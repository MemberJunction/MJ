/**
 * @fileoverview Real-database Slice 5.4 ruling verification helpers for Findings `773` / `1123` / `1150`
 * (server-side blind `CaseFor`/`CaseAgainst` withholding through the real `PersistCanonAIReviewStampAtomically`
 * writer + steward direct `RunView` before/after settlement) and `841` / `1157` (Provisional extension cap
 * `canon.provisional.maxExtensions` = 2 from stored rows + group Provisional extension amending A54).
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, type UserInfo } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    CANON_REVIEWER_AGENT_ID,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    ProcessExpiredProvisionalProposals,
    type MJAIAgentContextItemEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRunEntity,
    type MJApplicationSettingEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    BuildCanonReviewBrief,
    CANON_CONTEXT_SETTING_KEYS,
    CanonContextResolver,
    ComputeRandomHoldoutBucket,
    PersistCanonAIReviewStampAtomically,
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
async function upsertKnowledgeHubSetting(
    ctx: IntegrationCheckContext,
    khAppId: string,
    name: string,
    value: string,
): Promise<{ readonly RowID: string; readonly WasCreated: boolean; readonly OriginalValue: string | null }> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existing = await rv.RunView<MJApplicationSettingEntity>(
        {
            EntityName: 'MJ: Application Settings',
            ExtraFilter: `[ApplicationID] = '${khAppId}' AND [Name] = '${name}'`,
            ResultType: 'entity_object',
        },
        ctx.User,
    );
    Assert(existing.Success, `Finding 1171 setup: failed querying setting '${name}': ${existing.ErrorMessage ?? ''}`);
    if (existing.Results.length > 0) {
        const row = existing.Results[0];
        const orig = row.Value ?? null;
        row.Value = value;
        Assert(await row.Save(), `Finding 1171 setup: failed updating setting '${name}': ${row.LatestResult?.CompleteMessage ?? ''}`);
        return { RowID: row.ID, WasCreated: false, OriginalValue: orig };
    }
    const created = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
    created.NewRecord();
    created.ApplicationID = khAppId;
    created.Name = name;
    created.Value = value;
    Assert(await created.Save(), `Finding 1171 setup: failed creating setting '${name}': ${created.LatestResult?.CompleteMessage ?? ''}`);
    return { RowID: created.ID, WasCreated: true, OriginalValue: null };
}

async function restoreKnowledgeHubSetting(
    ctx: IntegrationCheckContext,
    saved: { readonly RowID: string; readonly WasCreated: boolean; readonly OriginalValue: string | null },
    label: string,
): Promise<void> {
    const row = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
    if (!(await row.InnerLoad(CompositeKey.FromID(saved.RowID)))) { // first-pk-ok: MJ: Application Settings single PK ID
        return;
    }
    if (saved.WasCreated) {
        Assert(await row.Delete(), `${label}: failed deleting temporary Application Setting '${saved.RowID}'`);
    } else {
        row.Value = saved.OriginalValue ?? '';
        Assert(await row.Save(), `${label}: failed restoring Application Setting '${saved.RowID}'`);
    }
}

function findRunIdForBucketSide(decisionClass: string, wantHoldout: boolean, rate: number): { readonly RunID: string; readonly Bucket: number } {
    for (let i = 0; i < 200; i++) {
        const candidate = randomUUID();
        const bucket = ComputeRandomHoldoutBucket(candidate, decisionClass);
        if (wantHoldout ? bucket < rate : bucket >= rate) {
            return { RunID: candidate, Bucket: bucket };
        }
    }
    throw new Error(`Finding 1171: could not find deterministic RunID on side wantHoldout=${wantHoldout} for rate=${rate}.`);
}

/**
 * Findings 597, 1171, 1172 & 1175: real-path dual-DB verification through `CanonContextResolver.Resolve`
 * with Knowledge Hub settings enabled (`rate = 0.5`) and TWO real `MJ: AI Agent Runs` chosen on
 * opposite sides of `0.5` (`Holdout` arm vs `Control` arm), reading persisted `MJ: AI Agent Context Items`
 * rows back from the DB and asserting cleanup `Delete()` results.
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
            Description: 'Non-policy term withheld on Holdout arm and injected on Control arm.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const khApp = (ctx.Provider.Applications ?? []).find((a) => a.Name?.trim().toLowerCase() === 'knowledge hub');
    Assert(Boolean(khApp?.ID), 'Finding 1171 setup: Knowledge Hub application must exist in metadata');
    const decisionClass = 'Create Canon Concept:Term';
    const rate = 0.5;
    const holdoutTarget = findRunIdForBucketSide(decisionClass, true, rate);
    const controlTarget = findRunIdForBucketSide(decisionClass, false, rate);

    const createRun = async (explicitId: string): Promise<MJAIAgentRunEntity> => {
        const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
        run.NewRecord();
        run.ID = explicitId;
        run.AgentID = CANON_REVIEWER_AGENT_ID;
        run.Status = 'Running';
        run.StartedAt = new Date();
        run.UserID = ctx.User.ID;
        Assert(await run.Save(), `Finding 1171 setup: failed creating AI Agent Run '${explicitId}': ${run.LatestResult?.CompleteMessage ?? ''}`);
        return run;
    };

    const holdoutRun = await createRun(holdoutTarget.RunID);
    const controlRun = await createRun(controlTarget.RunID);
    const savedEnabled = await upsertKnowledgeHubSetting(ctx, khApp!.ID, CANON_CONTEXT_SETTING_KEYS.RandomHoldoutEnabled, 'true');
    const savedRate = await upsertKnowledgeHubSetting(ctx, khApp!.ID, CANON_CONTEXT_SETTING_KEYS.RandomHoldoutRate, String(rate));
    await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const createdContextItemIds: string[] = [];
    const conceptsEntityId = ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID;
    Assert(Boolean(conceptsEntityId), 'Finding 1171: MJ: Graph Concepts entity ID required');
    const seeds = [
        { EntityName: 'MJ: Graph Concepts', EntityID: conceptsEntityId!, RecordID: policyConcept.ID },
        { EntityName: 'MJ: Graph Concepts', EntityID: conceptsEntityId!, RecordID: termConcept.ID },
    ];
    try {
        const resolver = new CanonContextResolver();
        const holdoutRes = await resolver.Resolve({
            Seeds: seeds,
            GraphNames: [graphA.Name],
            AgentRunID: holdoutRun.ID,
            DecisionClass: decisionClass,
            EmitGapAlerts: false,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        createdContextItemIds.push(...holdoutRes.ContextItemIDs);
        AssertEqual(holdoutRes.RandomHoldoutArm, 'Holdout', 'Finding 1171/1172: Holdout-arm run must report RandomHoldoutArm=Holdout');
        AssertEqual(holdoutRes.RandomHoldoutBucket, holdoutTarget.Bucket, 'Finding 1172: Holdout-arm bucket must match deterministic hash');
        AssertEqual(holdoutRes.Concepts.length, 1, 'Finding 1171: Holdout-arm Resolve must keep ONLY D34-protected Policy');
        Assert(UUIDsEqual(holdoutRes.Concepts[0].ConceptID, policyConcept.ID), 'Finding 1171: kept concept on Holdout arm must be Policy');

        const controlRes = await resolver.Resolve({
            Seeds: seeds,
            GraphNames: [graphA.Name],
            AgentRunID: controlRun.ID,
            DecisionClass: decisionClass,
            EmitGapAlerts: false,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        createdContextItemIds.push(...controlRes.ContextItemIDs);
        AssertEqual(controlRes.RandomHoldoutArm, 'Control', 'Finding 1171/1172: Control-arm run must report RandomHoldoutArm=Control');
        AssertEqual(controlRes.RandomHoldoutBucket, controlTarget.Bucket, 'Finding 1172: Control-arm bucket must match deterministic hash');
        AssertEqual(controlRes.Concepts.length, 2, 'Finding 1171: Control-arm Resolve must inject BOTH Policy and Term');

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const [holdoutRowsRes, controlRowsRes] = await rv.RunViews(
            [
                { EntityName: 'MJ: AI Agent Context Items', ExtraFilter: `[AgentRunID] = '${holdoutRun.ID}'`, ResultType: 'entity_object' },
                { EntityName: 'MJ: AI Agent Context Items', ExtraFilter: `[AgentRunID] = '${controlRun.ID}'`, ResultType: 'entity_object' },
            ],
            ctx.User,
        );
        Assert(holdoutRowsRes.Success && controlRowsRes.Success, 'Finding 1171: failed querying persisted context items');
        const holdoutRows = holdoutRowsRes.Results as MJAIAgentContextItemEntity[];
        const controlRows = controlRowsRes.Results as MJAIAgentContextItemEntity[];

        // Holdout arm DB assertions: Policy Injected with Holdout arm/bucket; Term Withheld with Random Holdout
        const hPolicyRow = holdoutRows.find((r) => r.EventType === 'Injected' && UUIDsEqual(r.GraphConceptID, policyConcept.ID));
        const hTermRow = holdoutRows.find((r) => r.EventType === 'Withheld' && UUIDsEqual(r.GraphConceptID, termConcept.ID));
        Assert(Boolean(hPolicyRow), 'Finding 1171: Holdout arm must persist D34-protected Policy as EventType=Injected');
        Assert(Boolean(hTermRow), 'Finding 1171: Holdout arm must persist withheld Term as EventType=Withheld');
        const hPolicyDetails = JSON.parse(hPolicyRow!.Details ?? '{}') as Record<string, unknown>;
        AssertEqual(hPolicyDetails['HoldoutArm'], 'Holdout', 'Finding 1172: Holdout-arm Injected row must record HoldoutArm=Holdout');
        AssertEqual(hPolicyDetails['HoldoutBucket'], holdoutTarget.Bucket, 'Finding 1172: Holdout-arm Injected row must record HoldoutBucket');
        const hTermDetails = JSON.parse(hTermRow!.Details ?? '{}') as Record<string, unknown>;
        AssertEqual(hTermDetails['VisibilityOutcome'], 'Allowed', 'Finding 597: holdout row must record VisibilityOutcome=Allowed');
        AssertEqual(hTermDetails['WithholdReason'], 'Random Holdout', 'Finding 597: holdout row must record WithholdReason=Random Holdout');
        AssertEqual(hTermDetails['HoldoutArm'], 'Holdout', 'Finding 1172: holdout row must record HoldoutArm=Holdout');
        AssertEqual(hTermDetails['HoldoutBucket'], holdoutTarget.Bucket, 'Finding 1172: holdout row must record HoldoutBucket');
        AssertEqual(hTermDetails['HoldoutDecisionClass'], decisionClass, 'Finding 597: holdout row must record HoldoutDecisionClass');
        AssertEqual(hTermDetails['HoldoutRate'], rate, 'Finding 597: holdout row must record HoldoutRate=0.5');
        Assert(UUIDsEqual(String(hTermDetails['HoldoutSeed'] ?? ''), holdoutRun.ID), 'Finding 597: holdout row must record HoldoutSeed=holdoutRun.ID');

        // Control arm DB assertions: BOTH Policy and Term Injected with HoldoutArm='Control' and ZERO Random Holdout Withheld rows!
        const cWithheldRows = controlRows.filter((r) => r.EventType === 'Withheld');
        AssertEqual(cWithheldRows.length, 0, 'Finding 1171: Control-arm run must write ZERO Random Holdout Withheld rows');
        const cPolicyRow = controlRows.find((r) => r.EventType === 'Injected' && UUIDsEqual(r.GraphConceptID, policyConcept.ID));
        const cTermRow = controlRows.find((r) => r.EventType === 'Injected' && UUIDsEqual(r.GraphConceptID, termConcept.ID));
        Assert(Boolean(cPolicyRow && cTermRow), 'Finding 1171: Control-arm run must persist BOTH Policy and Term as Injected');
        const cTermDetails = JSON.parse(cTermRow!.Details ?? '{}') as Record<string, unknown>;
        AssertEqual(cTermDetails['HoldoutArm'], 'Control', 'Finding 1172: Control-arm Injected row must record HoldoutArm=Control');
        AssertEqual(cTermDetails['HoldoutBucket'], controlTarget.Bucket, 'Finding 1172: Control-arm Injected row must record HoldoutBucket');
        AssertEqual(cTermDetails['HoldoutRate'], rate, 'Finding 1172: Control-arm Injected row must record HoldoutRate=0.5');
        Assert(UUIDsEqual(String(cTermDetails['HoldoutSeed'] ?? ''), controlRun.ID), 'Finding 1172: Control-arm Injected row must record HoldoutSeed=controlRun.ID');
    } finally {
        await restoreKnowledgeHubSetting(ctx, savedEnabled, 'Finding 1171 cleanup');
        await restoreKnowledgeHubSetting(ctx, savedRate, 'Finding 1171 cleanup');
        await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        for (const id of createdContextItemIds) {
            const row = await ctx.Provider.GetEntityObject<MJAIAgentContextItemEntity>('MJ: AI Agent Context Items', ctx.User);
            if (await row.InnerLoad(CompositeKey.FromID(id))) { // first-pk-ok: MJ: AI Agent Context Items single PK ID
                Assert(await row.Delete(), `Finding 1175: failed deleting context item '${id}': ${row.LatestResult?.CompleteMessage ?? ''}`);
            }
        }
        Assert(await holdoutRun.Delete(), `Finding 1175: failed deleting holdout AI Agent Run '${holdoutRun.ID}'`);
        Assert(await controlRun.Delete(), `Finding 1175: failed deleting control AI Agent Run '${controlRun.ID}'`);
    }
}
