import { describe, expect, it } from 'vitest';
import { BuildMjdiagArchive, type DiagnosticBundleData } from '@memberjunction/diagnostics';
import {
    EvalArchitectOrchestrator,
    type IEvalProposalSynthesizer,
} from '../eval-architect/eval-architect';
import type { SuiteMemberCohortSnapshot } from '../eval-architect/held-out-split-guard';

const SUITE_MEMBERS: SuiteMemberCohortSnapshot[] = [
    {
        TestId: '11111111-1111-4111-8111-111111111111',
        TestName: 'Active case',
        Configuration: { cohort: 'Active' },
    },
    {
        TestId: '22222222-2222-4222-8222-222222222222',
        TestName: 'Confidential HeldOut Guard',
        Configuration: { cohort: 'HeldOut' },
        ExpectedOutcomes: '{"mustEmit":"UniqueHeldOutSentinelToken98765"}',
    },
];

describe('EvalArchitectOrchestrator', () => {
    it('synthesizes PII-scrubbed, approval-bound drafts from all 4 signal sources without mutating inputs', async () => {
        const bundleData: DiagnosticBundleData = {
            environment: { mjVersion: '6.3.0-edge.6' },
            repro: { breadcrumbs: [] },
            clientLogs: [],
            clientWaterfall: [],
            clientTelemetry: [],
            serverTraces: [],
            serverSql: [],
            serverLogs: [],
            findings: [
                {
                    id: 'f-1',
                    severity: 'critical',
                    category: 'failed_entity_save',
                    title: 'Save failed for user@example.com',
                    summary: 'API key sk-live-1234567890abcdefghij leaked',
                    evidence: {},
                    recommendation: 'Add gate test',
                },
            ],
        };
        const archive = await BuildMjdiagArchive(bundleData, { bundleId: 'diag-1' });
        const membersBefore = JSON.stringify(SUITE_MEMBERS);

        const orchestrator = new EvalArchitectOrchestrator();
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                {
                    RunId: 'run-fail-1',
                    Title: 'Refund calculation error for jdoe@example.com',
                    FailureSummary: 'Off by one cent',
                    Severity: 'High',
                },
            ],
            MjdiagBundles: [archive],
            OracleDisagreements: [
                {
                    RunId: 'run-disagree-1',
                    RubricId: 'rubric-1',
                    CriterionKey: 'accuracy',
                    Disagreement: {
                        hasDisagreement: true,
                        decisionScore: 0.9,
                        llmJudgeScore: 0.3,
                        delta: 0.6,
                        flaggedForCalibration: true,
                    },
                },
            ],
            CanaryLosses: [
                {
                    SplitTestId: 'split-1',
                    RunId: 'canary-loss-1',
                    Title: 'EU VAT formatting regression',
                    LossReason: 'Challenger dropped decimal',
                },
            ],
        });

        expect(JSON.stringify(SUITE_MEMBERS)).toBe(membersBefore);
        expect(result.RejectedBundles.length).toBe(0);
        expect(result.BlockedProposals.length).toBe(0);
        expect(result.Proposals.length).toBe(4);
        expect(result.VisibleSuite.HeldOutCount).toBe(1);
        expect(result.VisibleSuite.VisibleMembers.every((m) => m.Cohort !== 'HeldOut')).toBe(true);

        for (const proposal of result.Proposals) {
            expect(proposal.Status).toBe('Pending');
            expect(proposal.SourceAttribution.Origin).toBe('EvalArchitect');
            expect(proposal.RedactionProof.VerifiedClean).toBe(true);
            expect(proposal.HeldOutSafety.HeldOutReadBlocked).toBe(true);
            expect(proposal.HeldOutSafety.OverfitRiskDetected).toBe(false);
            expect(proposal.ApprovalRequest?.Status).toBe('Pending');
            expect(JSON.stringify(proposal)).not.toContain('jdoe@example.com');
            expect(JSON.stringify(proposal)).not.toContain('user@example.com');
            expect(JSON.stringify(proposal)).not.toContain('sk-live-1234567890abcdefghij');
        }
    });

    it('re-scrubs pluggable synthesizer output and blocks drafts leaking HeldOut data', async () => {
        const synthesizer: IEvalProposalSynthesizer = {
            async Synthesize(ctx) {
                expect(JSON.stringify(ctx.VisibleSuite)).not.toContain('UniqueHeldOutSentinelToken98765');
                return [
                    {
                        Kind: 'NewTestCase',
                        Title: 'Clean draft for qa@example.org',
                        Summary: 'Safe LLM synthesized test',
                        Rationale: 'Improves coverage',
                        Severity: 'Medium',
                        TargetCohort: 'Active',
                    },
                    {
                        Kind: 'NewTestCase',
                        Title: 'Overfitted draft',
                        Summary: 'Check for UniqueHeldOutSentinelToken98765 verbatim',
                        Rationale: 'Leaked held-out expectation',
                        Severity: 'High',
                        TargetCohort: 'Active',
                    },
                ];
            },
        };

        const orchestrator = new EvalArchitectOrchestrator({ Synthesizer: synthesizer });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
        });

        expect(result.Proposals.length).toBe(1);
        expect(result.Proposals[0].RedactionProof.VerifiedClean).toBe(true);
        expect(result.Proposals[0].Title).not.toContain('qa@example.org');
        expect(result.BlockedProposals.length).toBe(1);
        expect(result.BlockedProposals[0].DraftTitle).toBe('Overfitted draft');
    });

    it('PR-1: drops HeldOut failing runs, disagreements, canary losses, and leaking bundles before Synthesize() and fails closed if SuiteMembers is missing', async () => {
        const heldOutTestId = '22222222-2222-4222-8222-222222222222';
        let capturedContext: unknown = null;
        const synthesizer: IEvalProposalSynthesizer = {
            async Synthesize(ctx) {
                capturedContext = ctx;
                return [];
            },
        };

        const orchestrator = new EvalArchitectOrchestrator({ Synthesizer: synthesizer });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                {
                    RunId: 'run-heldout-fail',
                    TestId: heldOutTestId.toUpperCase(),
                    Title: 'Secret HeldOut Run',
                    FailureSummary: 'Should never reach synthesizer',
                    InputPayload: { prompt: 'secret heldout payload XYZ' },
                },
                {
                    RunId: 'run-active-fail',
                    TestId: '11111111-1111-4111-8111-111111111111',
                    Title: 'Active Run Regression',
                    FailureSummary: 'Rounding mismatch',
                },
            ],
            OracleDisagreements: [
                {
                    RunId: 'disagree-heldout',
                    TestId: heldOutTestId,
                    Disagreement: {
                        hasDisagreement: true,
                        decisionScore: 0.9,
                        llmJudgeScore: 0.1,
                        delta: 0.8,
                        flaggedForCalibration: true,
                    },
                },
            ],
            CanaryLosses: [
                {
                    SplitTestId: 'split-1',
                    RunId: 'canary-heldout',
                    TestId: heldOutTestId,
                    Title: 'HeldOut Canary',
                    LossReason: 'Must be dropped',
                },
            ],
            MjdiagBundles: [
                {
                    Data: {
                        environment: { mjVersion: '6.3.0-edge.6' },
                        repro: { breadcrumbs: [] },
                        clientLogs: [],
                        clientWaterfall: [],
                        clientTelemetry: [],
                        serverTraces: [],
                        serverSql: [],
                        serverLogs: [],
                        findings: [
                            {
                                id: 'f-leak',
                                severity: 'warning',
                                category: 'slow_sql',
                                title: 'Contains UniqueHeldOutSentinelToken98765',
                                summary: 'Leaked held-out sentinel',
                                evidence: {},
                                recommendation: 'Do not emit',
                            },
                        ],
                    },
                },
            ],
        });

        const ctxJson = JSON.stringify(capturedContext);
        expect(ctxJson).not.toContain('run-heldout-fail');
        expect(ctxJson).not.toContain('secret heldout payload XYZ');
        expect(ctxJson).not.toContain('disagree-heldout');
        expect(ctxJson).not.toContain('canary-heldout');
        expect(ctxJson).not.toContain('UniqueHeldOutSentinelToken98765');
        expect(ctxJson).toContain('run-active-fail');

        expect(result.Proposals.length).toBe(1);
        expect(result.Proposals[0].Evidence[0].SourceId).toBe('run-active-fail');
        expect(result.BlockedProposals.length).toBe(4);

        // Missing SuiteMembers must fail closed at runtime
        await expect(
            orchestrator.Analyze({
                SuiteId: 'suite-1',
                CreatedByUserId: 'creator-1',
                SuiteMembers: undefined as unknown as SuiteMemberCohortSnapshot[],
            })
        ).rejects.toThrow(/SuiteMembers/i);
    });

    it('PR-3 & PR-12: validates synthesizer SourceIds provenance, scrubs/checks Evidence, and rejects invalid enum/weight fields', async () => {
        const heldOutTestId = '22222222-2222-4222-8222-222222222222';
        const synthesizer: IEvalProposalSynthesizer = {
            async Synthesize() {
                return [
                    {
                        Kind: 'NewTestCase',
                        Title: 'Bad SourceIds with PII and HeldOut ID',
                        Summary: 'Must be blocked',
                        Rationale: 'Untrusted source IDs',
                        Severity: 'High',
                        TargetCohort: 'Active',
                        SourceIds: ['alice@example.com', `ref ${heldOutTestId}`],
                    },
                    {
                        Kind: 'NewTestCase',
                        Title: 'Valid matched canary provenance',
                        Summary: 'Derived from allowed canary loss',
                        Rationale: 'Valid source ID',
                        Severity: 'Medium',
                        TargetCohort: 'Active',
                        SourceIds: ['canary-ok-1'],
                    },
                    {
                        Kind: 'NotAKind' as 'NewTestCase',
                        Title: 'Invalid kind draft',
                        Summary: 'Should be blocked',
                        Rationale: 'Bad enum',
                        Severity: 'High',
                        TargetCohort: 'Active',
                    },
                    {
                        Kind: 'NewTestCase',
                        Title: 'Negative weight draft',
                        Summary: 'Should be blocked',
                        Rationale: 'Bad weight',
                        Severity: 'High',
                        TargetCohort: 'Active',
                        Weight: -1,
                    },
                    {
                        Kind: 'NewTestCase',
                        Title: 'Invalid cohort draft',
                        Summary: 'Should be blocked',
                        Rationale: 'Bad cohort',
                        Severity: 'High',
                        TargetCohort: 'Shadow' as 'Active',
                    },
                ];
            },
        };

        const orchestrator = new EvalArchitectOrchestrator({ Synthesizer: synthesizer });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            CanaryLosses: [
                {
                    SplitTestId: 'split-1',
                    RunId: 'canary-ok-1',
                    Title: 'Canary decimal loss',
                    LossReason: 'Dropped decimal separator',
                },
            ],
        });

        // Expect 1 deterministic canary proposal + 1 valid synthesized proposal referencing canary-ok-1
        expect(result.Proposals.length).toBe(2);
        const synthesizedProposal = result.Proposals.find((p) => p.Title === 'Valid matched canary provenance');
        expect(synthesizedProposal).toBeDefined();
        expect(synthesizedProposal!.Evidence.length).toBe(1);
        expect(synthesizedProposal!.Evidence[0].SourceKind).toBe('CanaryLoss');
        expect(synthesizedProposal!.Evidence[0].Origin).toBe('CanaryLoss');
        expect(synthesizedProposal!.Evidence[0].SourceId).toBe('canary-ok-1');
        // Digest matches the matched signal's digest, not sha256('canary-ok-1')
        const deterministicCanary = result.Proposals.find((p) => p.Title === '[Canary] Canary decimal loss');
        expect(synthesizedProposal!.Evidence[0].SourceDigestSha256).toBe(
            deterministicCanary!.Evidence[0].SourceDigestSha256
        );

        // Bad SourceIds, invalid Kind, negative Weight, and invalid TargetCohort must all be blocked
        expect(result.BlockedProposals.length).toBe(4);
        const blockedTitles = result.BlockedProposals.map((b) => b.DraftTitle);
        expect(blockedTitles).toContain('Invalid kind draft');
        expect(blockedTitles).toContain('Negative weight draft');
        expect(blockedTitles).toContain('Invalid cohort draft');
        expect(JSON.stringify(result.Proposals)).not.toContain('alice@example.com');
        expect(JSON.stringify(result.BlockedProposals)).not.toContain('alice@example.com');
    });
});
