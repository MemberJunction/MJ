import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BuildMjdiagArchive, type DiagnosticBundleData } from '@memberjunction/diagnostics';
import { CreateDefaultRedactionProfile } from '../replay/pii-scrubber';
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
            const expectedOrigin = proposal.Evidence.some((e) => e.SourceKind === 'CanaryLoss')
                ? 'CanaryLoss'
                : 'EvalArchitect';
            expect(proposal.SourceAttribution.Origin).toBe(expectedOrigin);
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

    it('PR-1: blocks held-out email and SSN inputs across failing-run, canary, .mjdiag bundle, synthesizer, and custom-profile paths', async () => {
        const piiMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '11111111-1111-4111-8111-111111111111',
                TestName: 'Active case',
                Configuration: { cohort: 'Active' },
            },
            {
                TestId: '77777777-7777-4777-8777-777777777777',
                TestName: 'HeldOut Email Cancellation',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Cancel subscription for jane.doe@acme.com',
            },
            {
                TestId: '88888888-8888-4888-8888-888888888888',
                TestName: 'HeldOut SSN Lookup',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Look up SSN 123-45-6789 for the member',
            },
        ];

        const emailBundle = await BuildMjdiagArchive(
            {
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
                        id: 'f-pii-email',
                        severity: 'critical',
                        category: 'failed_entity_save',
                        title: 'Failure during Cancel subscription for jane.doe@acme.com',
                        summary: 'Bundle reproduces held-out email input',
                        evidence: {},
                        recommendation: 'Block this bundle',
                    },
                ],
            },
            { bundleId: 'diag-heldout-email' }
        );

        const ssnBundle = await BuildMjdiagArchive(
            {
                environment: { mjVersion: '6.3.0-edge.6' },
                repro: {
                    breadcrumbs: [],
                    userComment: 'Repro step: Look up SSN 123-45-6789 for the member',
                },
                clientLogs: [],
                clientWaterfall: [],
                clientTelemetry: [],
                serverTraces: [],
                serverSql: [],
                serverLogs: [],
                findings: [
                    {
                        id: 'f-pii-ssn',
                        severity: 'warning',
                        category: 'failed_entity_save',
                        title: 'SSN lookup crash',
                        summary: 'Bundle reproduces held-out SSN input in repro',
                        evidence: {},
                        recommendation: 'Block this bundle',
                    },
                ],
            },
            { bundleId: 'diag-heldout-ssn' }
        );

        const synthesizer: IEvalProposalSynthesizer = {
            async Synthesize() {
                return [
                    {
                        Kind: 'NewTestCase',
                        Title: 'Synth email leak',
                        Summary: 'Cancel subscription for jane.doe@acme.com',
                        Rationale: 'Should be blocked after scrub',
                        Severity: 'High',
                        TargetCohort: 'Active',
                    },
                    {
                        Kind: 'NewTestCase',
                        Title: 'Synth SSN placeholder leak',
                        Summary: 'Look up SSN __SSN_9__ for the member',
                        Rationale: 'Should be blocked despite placeholder numbering',
                        Severity: 'High',
                        TargetCohort: 'Active',
                    },
                ];
            },
        };

        const orchestrator = new EvalArchitectOrchestrator({ Synthesizer: synthesizer });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-pii',
            CreatedByUserId: 'creator-1',
            SuiteMembers: piiMembers,
            FailingRuns: [
                {
                    RunId: 'fail-email',
                    Title: 'Billing flow',
                    FailureSummary: 'Failed unexpectedly',
                    InputPayload: 'Cancel subscription for jane.doe@acme.com',
                },
                {
                    RunId: 'fail-ssn',
                    Title: 'Member lookup',
                    FailureSummary: 'Failed unexpectedly',
                    InputPayload: 'Look up SSN 123-45-6789 for the member',
                },
            ],
            CanaryLosses: [
                {
                    SplitTestId: 'split-1',
                    RunId: 'canary-email',
                    Title: 'Canary cancel flow',
                    LossReason: 'Wrong decision',
                    InputPayload: 'Cancel subscription for jane.doe@acme.com',
                },
                {
                    SplitTestId: 'split-1',
                    RunId: 'canary-ssn',
                    Title: 'Canary SSN flow',
                    LossReason: 'Wrong decision',
                    InputPayload: 'Look up SSN 123-45-6789 for the member',
                },
            ],
            MjdiagBundles: [emailBundle, ssnBundle],
        });

        expect(result.Proposals.length).toBe(0);
        expect(result.BlockedProposals.length).toBe(8);
        expect(result.RejectedBundles.length).toBe(0);

        // Custom redaction profile propagated through Analyze
        const customProfile = {
            Id: 'custom-acct-v1',
            Rules: [
                {
                    Id: 'acct-id',
                    Category: 'custom' as const,
                    PlaceholderPrefix: 'ACCT',
                    Pattern: /\bACCT-\d{6}\b/g,
                },
            ],
            SensitiveKeys: new Set<string>(),
        };
        const customResult = await new EvalArchitectOrchestrator().Analyze({
            SuiteId: 'suite-custom',
            CreatedByUserId: 'creator-1',
            SuiteMembers: [
                {
                    TestId: '99999999-9999-4999-8999-999999999999',
                    TestName: 'HeldOut Custom Token',
                    Configuration: { cohort: 'HeldOut' },
                    InputDefinition: 'Reconcile ledger for account ACCT-994812 immediately',
                },
            ],
            RedactionProfile: customProfile,
            FailingRuns: [
                {
                    RunId: 'fail-custom',
                    Title: 'Ledger mismatch',
                    FailureSummary: 'Mismatch occurred',
                    InputPayload: 'Reconcile ledger for account ACCT-994812 immediately',
                },
            ],
        });
        expect(customResult.Proposals.length).toBe(0);
        expect(customResult.BlockedProposals.length).toBe(1);
    });

    it('PR-2: quarantines malformed synthesizer drafts without crashing or partially persisting deterministic proposals', async () => {
        const malformedDrafts: unknown[] = [
            null,
            'not-an-object',
            { Kind: 'NewTestCase', Title: 'Missing summary & rationale', Severity: 'High', TargetCohort: 'Active' },
            {
                Kind: 'NewTestCase',
                Title: 'String tags draft',
                Summary: 'Has invalid tags',
                Rationale: 'Tags is not an array',
                Severity: 'Medium',
                TargetCohort: 'Active',
                Tags: 'eval-architect',
            },
            {
                Kind: 'NewTestCase',
                Title: 'Bad ProposedFields draft',
                Summary: 'ProposedFields is array',
                Rationale: 'Should be plain object',
                Severity: 'Medium',
                TargetCohort: 'Active',
                ProposedFields: ['bad'],
            },
            {
                Kind: 'NewTestCase',
                Title: 'Non-string BeforeJson',
                Summary: 'Bad BeforeJson',
                Rationale: 'Must be string',
                Severity: 'Low',
                TargetCohort: 'Active',
                BeforeJson: 123,
            },
            {
                Kind: 'NewTestCase',
                Title: 42,
                Summary: 'Non-string title',
                Rationale: 'Must be string',
                Severity: 'Low',
                TargetCohort: 'Active',
            },
        ];

        const orchestrator = new EvalArchitectOrchestrator({
            Synthesizer: {
                async Synthesize() {
                    return malformedDrafts as Awaited<ReturnType<IEvalProposalSynthesizer['Synthesize']>>;
                },
            },
        });
        const res = await orchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                {
                    RunId: 'run-det-1',
                    Title: 'Deterministic regression',
                    FailureSummary: 'Should survive malformed synthesizer drafts',
                },
            ],
        });

        expect(res.Proposals.length).toBe(1);
        expect(res.BlockedProposals.length).toBe(malformedDrafts.length);
        expect((await orchestrator.ApprovalStore.ListProposals()).length).toBe(1);

        // Non-array synthesizer return value is quarantined safely
        const nonArrayOrchestrator = new EvalArchitectOrchestrator({
            Synthesizer: {
                async Synthesize() {
                    return { bad: true } as unknown as Awaited<ReturnType<IEvalProposalSynthesizer['Synthesize']>>;
                },
            },
        });
        const nonArrayRes = await nonArrayOrchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                { RunId: 'run-det-2', Title: 'Det 2', FailureSummary: 'Still returned' },
            ],
        });
        expect(nonArrayRes.Proposals.length).toBe(1);
        expect(nonArrayRes.BlockedProposals.length).toBe(1);

        // Synthesizer exception returns deterministic drafts and records scrubbed error in BlockedProposals
        const throwingOrchestrator = new EvalArchitectOrchestrator({
            Synthesizer: {
                async Synthesize() {
                    throw new Error('Provider failed for ops@acme.com');
                },
            },
        });
        const throwRes = await throwingOrchestrator.Analyze({
            SuiteId: 'suite-1',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                { RunId: 'run-det-3', Title: 'Det 3', FailureSummary: 'Still returned' },
            ],
        });
        expect(throwRes.Proposals.length).toBe(1);
        expect(throwRes.BlockedProposals.length).toBe(1);
        expect(JSON.stringify(throwRes.BlockedProposals)).not.toContain('ops@acme.com');
    });

    it('PR-5 & PR-7: reports per-proposal RedactionProof counts/paths and CanaryLoss origin', async () => {
        const result = await new EvalArchitectOrchestrator().Analyze({
            SuiteId: 'suite-iso',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                {
                    RunId: 'dirty-fail',
                    Title: 'Crash for alice@example.com and bob@example.org',
                    FailureSummary: 'Two emails present',
                },
                {
                    RunId: 'blocked-heldout-fail',
                    TestId: '22222222-2222-4222-8222-222222222222',
                    Title: 'Secret for hidden@example.com',
                    FailureSummary: 'Should not pollute other proofs',
                },
            ],
            CanaryLosses: [
                {
                    SplitTestId: 'split-1',
                    RunId: 'clean-canary',
                    Title: 'Clean VAT drop',
                    LossReason: 'Missing trailing zero',
                },
            ],
        });

        const dirtyProposal = result.Proposals.find((p) => p.SourceAttribution.SourceRunId === 'dirty-fail');
        const canaryProposal = result.Proposals.find((p) => p.SourceAttribution.SourceRunId === 'clean-canary');

        expect(dirtyProposal).toBeDefined();
        expect(dirtyProposal!.SourceAttribution.Origin).toBe('EvalArchitect');
        expect(dirtyProposal!.RedactionProof.RedactedCount).toBe(2);
        expect(dirtyProposal!.RedactionProof.RedactedPaths).toEqual(['failingRuns[0].title']);

        expect(canaryProposal).toBeDefined();
        expect(canaryProposal!.SourceAttribution.Origin).toBe('CanaryLoss');
        expect(canaryProposal!.RedactionProof.RedactedCount).toBe(0);
        expect(canaryProposal!.RedactionProof.RedactedPaths).toEqual([]);
    });

    it('MR-1: Analyze handles an accepted adversarial .mjdiag archive with 40K underscores in linear time', async () => {
        const padding = randomBytes(20_000).toString('hex');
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
                    id: 'f-redos',
                    severity: 'warning',
                    category: 'slow_sql',
                    title: 'Adversarial underscore run',
                    summary: '_'.repeat(40_000),
                    evidence: { pad: padding },
                    recommendation: 'No stall allowed',
                },
            ],
        };
        const archive = await BuildMjdiagArchive(bundleData, { bundleId: 'diag-redos-1' });
        expect(archive.byteLength).toBeGreaterThan(12_000);

        const orchestrator = new EvalArchitectOrchestrator();
        const start = performance.now();
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-redos',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            MjdiagBundles: [archive],
        });
        const elapsedMs = performance.now() - start;

        expect(result.RejectedBundles.length).toBe(0);
        expect(result.Proposals.length).toBe(1);
        expect(elapsedMs, `Analyze() took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(100);
    });

    it('MR-2: validates, scrubs, verifies clean, and held-out checks synthesizer TargetTestId and TargetRubricId without crashing on non-stringifiable values', async () => {
        const activeTestId = '11111111-1111-4111-8111-111111111111';
        const heldOutTestId = '22222222-2222-4222-8222-222222222222';
        const drafts: unknown[] = [
            {
                Kind: 'RubricAdjustment',
                Title: 'Scrub rubric target ID',
                Summary: 'Valid summary',
                Rationale: 'Valid rationale',
                Severity: 'Medium',
                TargetCohort: 'Calibration',
                TargetTestId: activeTestId,
                TargetRubricId: 'bob@example.com ssn 123-45-6789',
            },
            {
                Kind: 'NewTestCase',
                Title: 'Object TargetTestId',
                Summary: 'Must be blocked without throwing',
                Rationale: 'Invalid type',
                Severity: 'Low',
                TargetCohort: 'Active',
                TargetTestId: { a: 1 },
            },
            {
                Kind: { toString: 1 },
                Title: 'Non-stringifiable Kind',
                Summary: 'Must be blocked without throwing',
                Rationale: 'Invalid enum object',
                Severity: { toString: 1 },
                TargetCohort: { toString: 1 },
                Weight: { toString: 1 },
            },
            {
                Kind: 'NewTestCase',
                Title: 'Unknown TargetTestId',
                Summary: 'Absent from SuiteMembers',
                Rationale: 'Must be blocked',
                Severity: 'Medium',
                TargetCohort: 'Active',
                TargetTestId: '99999999-9999-4999-8999-999999999999',
            },
            {
                Kind: 'NewTestCase',
                Title: 'HeldOut TargetTestId',
                Summary: 'Targets a HeldOut member',
                Rationale: 'Must be blocked',
                Severity: 'Medium',
                TargetCohort: 'Active',
                TargetTestId: heldOutTestId,
            },
            {
                Kind: 'RubricAdjustment',
                Title: 'HeldOut sentinel in TargetRubricId',
                Summary: 'Clean summary',
                Rationale: 'Clean rationale',
                Severity: 'Medium',
                TargetCohort: 'Calibration',
                TargetRubricId: 'UniqueHeldOutSentinelToken98765',
            },
        ];

        const orchestrator = new EvalArchitectOrchestrator({
            Synthesizer: {
                async Synthesize() {
                    return drafts as Awaited<ReturnType<IEvalProposalSynthesizer['Synthesize']>>;
                },
            },
        });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-mr2',
            CreatedByUserId: 'creator-1',
            SuiteMembers: SUITE_MEMBERS,
            FailingRuns: [
                {
                    RunId: 'run-survives',
                    Title: 'Deterministic survivor',
                    FailureSummary: 'Must not be lost',
                },
            ],
        });

        expect(result.Proposals.length).toBe(2);
        const rubricProposal = result.Proposals.find((p) => p.Title === 'Scrub rubric target ID');
        expect(rubricProposal).toBeDefined();
        expect(rubricProposal!.TargetScope.TestId).toBe(activeTestId);
        expect(rubricProposal!.TargetScope.RubricId).not.toContain('bob@example.com');
        expect(rubricProposal!.TargetScope.RubricId).not.toContain('123-45-6789');
        expect(rubricProposal!.RedactionProof.VerifiedClean).toBe(true);
        expect(rubricProposal!.RedactionProof.RedactedCount).toBeGreaterThanOrEqual(2);
        expect(rubricProposal!.RedactionProof.RedactedPaths).toContain('synthesized[0].targetRubricId');
        expect(result.BlockedProposals.length).toBe(5);
    });

    it('MR-3: scrubs VisibleSuite test names and tags with the run PIIScrubber before passing context to Synthesize()', async () => {
        let capturedContextJson = '';
        const piiMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '11111111-1111-4111-8111-111111111111',
                TestName: 'Active for alice@example.com',
                Configuration: { cohort: 'Active', tags: ['owner:bob@example.org', 'acct:ACCT-123456'] },
            },
            {
                TestId: '22222222-2222-4222-8222-222222222222',
                TestName: 'HeldOut secret@example.com',
                Configuration: { cohort: 'HeldOut', tags: ['hidden@example.com'] },
            },
        ];
        const defaultProfile = CreateDefaultRedactionProfile();
        const customProfile = {
            Id: 'custom-acct-mr3',
            Rules: [
                ...defaultProfile.Rules,
                {
                    Id: 'acct-id',
                    Category: 'custom' as const,
                    PlaceholderPrefix: 'ACCT',
                    Pattern: /\bACCT-\d{6}\b/g,
                },
            ],
            SensitiveKeys: defaultProfile.SensitiveKeys,
        };

        const orchestrator = new EvalArchitectOrchestrator({
            Synthesizer: {
                async Synthesize(ctx) {
                    capturedContextJson = JSON.stringify(ctx.VisibleSuite);
                    return [];
                },
            },
        });
        const result = await orchestrator.Analyze({
            SuiteId: 'suite-mr3',
            CreatedByUserId: 'creator-1',
            SuiteMembers: piiMembers,
            RedactionProfile: {
                ...customProfile,
                Rules: [...customProfile.Rules],
            },
        });

        expect(capturedContextJson).not.toContain('alice@example.com');
        expect(capturedContextJson).not.toContain('bob@example.org');
        expect(capturedContextJson).not.toContain('ACCT-123456');
        expect(capturedContextJson).not.toContain('secret@example.com');
        expect(capturedContextJson).not.toContain('hidden@example.com');
        expect(result.VisibleSuite.VisibleMembers[0].Tags).toContain('acct:__ACCT_1__');
    });
});
