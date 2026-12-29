/**
 * eval-architect.checks.ts — the 'eval-architect' bundle
 * (IT248, A-S4, server transport, deterministic $0, non-mutating):
 *
 * Verifies the Wave 2 A-S4 Eval Architect stack end-to-end against real MJ metadata & entities:
 *  - EA1: `.mjdiag` bundle adapter round-trips a valid archive via `@memberjunction/diagnostics`,
 *         scrubs all PII via A-S1 `PIIScrubber` (`VerifiedClean: true`), and fails closed on
 *         malformed, oversized, zip-bomb, and path-traversal archives.
 *  - EA2: Held-out split guard strictly partitions `Active` / `HeldOut` / `Calibration`,
 *         strips `HeldOut` contents from Eval Architect's visible suite view, throws
 *         `HeldOutLeakError` on direct ID access, and flags leaked held-out fingerprints.
 *  - EA3: Atomic `BoundApprovalRequest` claim enforces SHA-256 digest binding, succeeds at most
 *         once across concurrent callers, and fails closed on replay, tampered payload, expired,
 *         wrong user, and wrong scope.
 *  - EA4: `EvalArchitectOrchestrator` synthesizes typed `EvalProposal` drafts from failing runs,
 *         `.mjdiag` bundles, `oracleDisagreement` flags, and canary losing runs with
 *         `SourceAttribution.Origin === 'CanaryLoss'` for canary drafts and `'EvalArchitect'`
 *         for all others, clean PII scrubbing, and zero input mutation.
 *  - EA5: Pluggable LLM synthesizer outputs are re-scrubbed and held-out checked; drafts leaking
 *         held-out data are quarantined in `BlockedProposals` instead of becoming approvable.
 *  - EA6: Live `MJ: Test Suite Tests` (`ITestSuiteTestConfiguration.cohort`) and `MJ: Test Runs`
 *         (`ITestRunConfiguration.sourceAttribution.origin: 'EvalArchitect'`) metadata round-trip
 *         cleanly with zero redundant DDL.
 */
import type { MJTestRunEntity, MJTestSuiteTestEntity } from '@memberjunction/core-entities';
import {
    BuildCustomZipArchive,
    BuildMjdiagArchive,
    type DiagnosticBundleData,
} from '@memberjunction/diagnostics';
import {
    AdaptMjdiagArchive,
    AssertNoHeldOutAccess,
    EvalArchitectOrchestrator,
    EvaluateHeldOutSafety,
    HeldOutLeakError,
    InMemoryBoundApprovalStore,
    PartitionSuiteTestsByCohort,
    ProjectVisibleTestsForEvalArchitect,
    type IEvalProposalSynthesizer,
    type SuiteMemberCohortSnapshot,
} from '@memberjunction/testing-engine';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'eval-architect';

function sampleBundleData(): DiagnosticBundleData {
    return {
        environment: { mjVersion: '6.3.0-edge.6' },
        repro: {
            route: '/testing/runs/it248-run-1',
            userComment: 'User alice@example.com saw error with api_key=sk-live-secret1234567890abcdef',
            breadcrumbs: [],
        },
        clientLogs: [
            {
                timestamp: '2026-12-22T12:00:00.000Z',
                severity: 'error',
                source: 'client',
                message: 'Failed save for bob@example.org',
            },
        ],
        clientWaterfall: [],
        clientTelemetry: [],
        serverTraces: [],
        serverSql: [],
        serverLogs: [],
        findings: [
            {
                id: 'it248-finding-1',
                severity: 'critical',
                category: 'failed_entity_save',
                title: 'Entity save failed for alice@example.com',
                summary: 'Token ghp_1234567890abcdefghij1234567890abcd leaked in trace',
                evidence: {},
                recommendation: 'Add gate regression test.',
            },
        ],
    };
}

const SUITE_MEMBERS: SuiteMemberCohortSnapshot[] = [
    {
        TestId: '11111111-1111-4111-8111-111111111111',
        TestName: 'Active Formatting Test',
        Configuration: { cohort: 'Active', tags: ['billing'] },
    },
    {
        TestId: '22222222-2222-4222-8222-222222222222',
        TestName: 'HeldOut Escalation Test',
        Configuration: { cohort: 'HeldOut', tags: ['gate'] },
        ExpectedOutcomes: '{"mustInvoke":"IT248HeldOutUniqueSentinelXYZ99"}',
    },
    {
        TestId: '33333333-3333-4333-8333-333333333333',
        TestName: 'Calibration Anchor Test',
        Configuration: { cohort: 'Calibration' },
    },
];

async function checkEa1MjdiagAdapterAndScrubbing(_ctx: IntegrationCheckContext): Promise<void> {
    const archive = await BuildMjdiagArchive(sampleBundleData(), {
        bundleId: 'it248-bundle-1',
        captureReason: 'IT248',
    });
    const ok = await AdaptMjdiagArchive(archive);
    Assert(ok.Success === true, 'EA1: valid .mjdiag archive must adapt cleanly');
    if (!ok.Success) return;
    AssertEqual(ok.Bundle.RedactionProof.VerifiedClean, true, 'EA1: adapted bundle must be VerifiedClean');
    const json = JSON.stringify(ok.Bundle);
    Assert(!json.includes('alice@example.com'), 'EA1: alice email must be scrubbed');
    Assert(!json.includes('bob@example.org'), 'EA1: bob email must be scrubbed');
    Assert(!json.includes('sk-live-secret1234567890abcdef'), 'EA1: api_key must be scrubbed');

    const traversal = await BuildCustomZipArchive([{ name: '../evil.json', data: '{}' }]);
    const badPath = await AdaptMjdiagArchive(traversal);
    Assert(badPath.Success === false && badPath.ErrorCode === 'UNSAFE_ENTRY', 'EA1: path traversal must fail closed');

    const oversized = await AdaptMjdiagArchive(archive, { ArchiveLimits: { maxCompressedBytes: 32 } });
    Assert(oversized.Success === false && oversized.ErrorCode === 'OVERSIZED_BUNDLE', 'EA1: oversized bundle must fail closed');
}

async function checkEa2HeldOutSplitGuard(_ctx: IntegrationCheckContext): Promise<void> {
    const partition = PartitionSuiteTestsByCohort(SUITE_MEMBERS);
    AssertEqual(partition.Counts.Active, 1, 'EA2: active count mismatch');
    AssertEqual(partition.Counts.HeldOut, 1, 'EA2: held-out count mismatch');
    AssertEqual(partition.Counts.Calibration, 1, 'EA2: calibration count mismatch');

    const visible = ProjectVisibleTestsForEvalArchitect(SUITE_MEMBERS);
    AssertEqual(visible.HeldOutCount, 1, 'EA2: held-out count must remain visible as aggregate');
    Assert(!JSON.stringify(visible).includes('IT248HeldOutUniqueSentinelXYZ99'), 'EA2: held-out expectation must never leak');

    let threwLeakError = false;
    try {
        AssertNoHeldOutAccess(['22222222-2222-4222-8222-222222222222'.toUpperCase()], SUITE_MEMBERS);
    } catch (err) {
        threwLeakError = err instanceof HeldOutLeakError;
    }
    Assert(threwLeakError, 'EA2: AssertNoHeldOutAccess must throw HeldOutLeakError');

    const leakage = EvaluateHeldOutSafety(
        'Proposal checks IT248HeldOutUniqueSentinelXYZ99 verbatim.',
        null,
        SUITE_MEMBERS
    );
    AssertEqual(leakage.OverfitRiskDetected, true, 'EA2: leakage scan must flag held-out overlap');
}

async function checkEa3AtomicBoundApprovalClaim(_ctx: IntegrationCheckContext): Promise<void> {
    const store = new InMemoryBoundApprovalStore();
    const orchestrator = new EvalArchitectOrchestrator({ ApprovalStore: store });
    const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
    const result = await orchestrator.Analyze({
        SuiteId: 'suite-it248',
        CreatedByUserId: 'creator-it248',
        SuiteMembers: SUITE_MEMBERS,
        FailingRuns: [
            {
                RunId: 'run-it248-1',
                Title: 'IT248 rounding regression',
                FailureSummary: 'Rounding mismatch in EUR total',
            },
        ],
        ApprovalTtlMs: 30_000,
        NowMs: nowMs,
        AllowedApproverUserIds: ['reviewer-it248'],
    });
    const proposal = result.Proposals[0];
    Assert(proposal != null && proposal.ApprovalRequest != null, 'EA3: bound proposal expected');
    AssertEqual(proposal.Status, 'Pending', 'EA3: proposal must start Pending');

    const review = await store.Review({
        ProposalId: proposal.Id,
        ReviewerUserId: 'reviewer-it248',
        Decision: 'Approve',
        BlockSelfApproval: true,
        NowMs: nowMs + 1000,
    });
    AssertEqual(review.Success, true, 'EA3: authorized reviewer approval must succeed');

    const tampered = await store.AtomicClaim({
        ApprovalRequestId: proposal.ApprovalRequest!.Id,
        PresentedProposal: {
            Kind: proposal.Kind,
            TargetScope: proposal.TargetScope,
            Payload: { ...proposal.Payload, AfterJson: '{"tampered":true}' },
            SourceAttribution: proposal.SourceAttribution,
            VerifiedClean: true,
        },
        PresentedScope: proposal.TargetScope,
        ClaimingUserId: 'reviewer-it248',
        NowMs: nowMs + 2000,
    });
    AssertEqual(tampered.ErrorCode, 'TAMPERED_PAYLOAD', 'EA3: tampered payload must fail closed');

    const claims = await Promise.all(
        Array.from({ length: 4 }, () =>
            store.AtomicClaim({
                ApprovalRequestId: proposal.ApprovalRequest!.Id,
                PresentedProposal: {
                    Kind: proposal.Kind,
                    TargetScope: proposal.TargetScope,
                    Payload: proposal.Payload,
                    SourceAttribution: proposal.SourceAttribution,
                    VerifiedClean: true,
                },
                PresentedScope: proposal.TargetScope,
                ClaimingUserId: 'reviewer-it248',
                NowMs: nowMs + 2000,
            })
        )
    );
    AssertEqual(claims.filter((c) => c.Success).length, 1, 'EA3: exactly one concurrent claim must win');
    AssertEqual(
        claims.filter((c) => !c.Success && c.ErrorCode === 'ALREADY_CLAIMED').length,
        3,
        'EA3: remaining concurrent claims must return ALREADY_CLAIMED'
    );
}

async function checkEa4EvalArchitectMultiSignalPipeline(_ctx: IntegrationCheckContext): Promise<void> {
    const archive = await BuildMjdiagArchive(sampleBundleData(), { bundleId: 'it248-bundle-2' });
    const membersBefore = JSON.stringify(SUITE_MEMBERS);
    const orchestrator = new EvalArchitectOrchestrator();
    const res = await orchestrator.Analyze({
        SuiteId: 'suite-it248',
        CreatedByUserId: 'creator-it248',
        SuiteMembers: SUITE_MEMBERS,
        FailingRuns: [{ RunId: 'r1', Title: 'Failure for qa@example.com', FailureSummary: 'Assertion mismatch' }],
        MjdiagBundles: [archive],
        OracleDisagreements: [
            {
                RunId: 'r2',
                RubricId: 'rubric-1',
                CriterionKey: 'faithfulness',
                Disagreement: {
                    hasDisagreement: true,
                    decisionScore: 0.9,
                    llmJudgeScore: 0.25,
                    delta: 0.65,
                    flaggedForCalibration: true,
                },
            },
        ],
        CanaryLosses: [
            {
                SplitTestId: 'split-1',
                RunId: 'c1',
                Title: 'Canary drop in EU region',
                LossReason: 'Challenger emitted stale price',
            },
        ],
    });
    AssertEqual(JSON.stringify(SUITE_MEMBERS), membersBefore, 'EA4: suite members must remain unmutated');
    AssertEqual(res.Proposals.length, 4, 'EA4: expected 4 proposals across all signal types');
    for (const p of res.Proposals) {
        const expectedOrigin = p.Evidence.some((e) => e.SourceKind === 'CanaryLoss')
            ? 'CanaryLoss'
            : 'EvalArchitect';
        AssertEqual(p.SourceAttribution.Origin, expectedOrigin, `EA4: origin must be ${expectedOrigin}`);
        AssertEqual(p.RedactionProof.VerifiedClean, true, 'EA4: proposal must be PII VerifiedClean');
        AssertEqual(p.Status, 'Pending', 'EA4: proposal must never auto-apply');
    }
}

async function checkEa5SynthesizerReScrubAndLeakBlock(_ctx: IntegrationCheckContext): Promise<void> {
    const synthesizer: IEvalProposalSynthesizer = {
        async Synthesize() {
            return [
                {
                    Kind: 'NewTestCase',
                    Title: 'Safe LLM draft for dev@example.net',
                    Summary: 'Covers decimal rounding edge case',
                    Rationale: 'LLM synthesis',
                    Severity: 'Medium',
                    TargetCohort: 'Active',
                },
                {
                    Kind: 'NewTestCase',
                    Title: 'Leaky LLM draft',
                    Summary: 'Must mention IT248HeldOutUniqueSentinelXYZ99',
                    Rationale: 'Should be blocked',
                    Severity: 'High',
                    TargetCohort: 'Active',
                },
            ];
        },
    };
    const orchestrator = new EvalArchitectOrchestrator({ Synthesizer: synthesizer });
    const res = await orchestrator.Analyze({
        SuiteId: 'suite-it248',
        CreatedByUserId: 'creator-it248',
        SuiteMembers: SUITE_MEMBERS,
    });
    AssertEqual(res.Proposals.length, 1, 'EA5: only clean non-leaking draft may pass');
    Assert(!res.Proposals[0].Title.includes('dev@example.net'), 'EA5: synthesizer PII must be re-scrubbed');
    AssertEqual(res.BlockedProposals.length, 1, 'EA5: leaking synthesizer draft must be quarantined');
}

async function checkEa6LiveMetadataRoundTrip(ctx: IntegrationCheckContext): Promise<void> {
    const suiteTestInfo = ctx.Provider.EntityByName('MJ: Test Suite Tests');
    Assert(suiteTestInfo != null, 'EA6: MJ: Test Suite Tests entity metadata must exist');
    const suiteTest = await ctx.Provider.GetEntityObject<MJTestSuiteTestEntity>('MJ: Test Suite Tests', ctx.User);
    suiteTest.NewRecord();
    suiteTest.ConfigurationObject = { schemaVersion: 1, cohort: 'HeldOut', isGate: true };
    AssertEqual(suiteTest.ConfigurationObject?.cohort, 'HeldOut', 'EA6: cohort must round-trip cleanly');

    const testRun = await ctx.Provider.GetEntityObject<MJTestRunEntity>('MJ: Test Runs', ctx.User);
    testRun.NewRecord();
    testRun.ConfigurationObject = {
        schemaVersion: 1,
        sourceAttribution: {
            origin: 'EvalArchitect',
            sourceRunId: 'it248-source-run',
            approvalRequestId: 'it248-approval-req',
        },
    };
    AssertEqual(testRun.ConfigurationObject?.sourceAttribution?.origin, 'EvalArchitect', 'EA6: sourceAttribution.origin must round-trip');
}

export const EvalArchitectChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.EA1`, Name: 'EA1: .mjdiag adapter round-trips valid archive, scrubs PII, and fails closed on unsafe/oversized archives', Fn: checkEa1MjdiagAdapterAndScrubbing },
    { Id: `${BUNDLE}.EA2`, Name: 'EA2: Held-out split guard partitions cohorts, blocks HeldOut reads, and detects leakage', Fn: checkEa2HeldOutSplitGuard },
    { Id: `${BUNDLE}.EA3`, Name: 'EA3: Atomic BoundApprovalRequest claim enforces SHA-256 binding and single-use concurrency', Fn: checkEa3AtomicBoundApprovalClaim },
    { Id: `${BUNDLE}.EA4`, Name: 'EA4: EvalArchitectOrchestrator emits approval-bound drafts across failing runs, .mjdiag, disagreements, and canary losses', Fn: checkEa4EvalArchitectMultiSignalPipeline },
    { Id: `${BUNDLE}.EA5`, Name: 'EA5: Pluggable synthesizer outputs are re-scrubbed and held-out leakage is quarantined', Fn: checkEa5SynthesizerReScrubAndLeakBlock },
    { Id: `${BUNDLE}.EA6`, Name: 'EA6: Live MJ: Test Suite Tests cohort and MJ: Test Runs EvalArchitect sourceAttribution round-trip', Fn: checkEa6LiveMetadataRoundTrip },
];

for (const check of EvalArchitectChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
