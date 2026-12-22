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
});
