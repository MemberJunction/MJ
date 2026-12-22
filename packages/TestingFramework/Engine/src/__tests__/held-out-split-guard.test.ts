import { describe, expect, it } from 'vitest';
import { CreateDefaultRedactionProfile } from '../replay/pii-scrubber';
import {
    AssertNoHeldOutAccess,
    EvaluateHeldOutSafety,
    HeldOutLeakError,
    IsHeldOutTest,
    PartitionSuiteTestsByCohort,
    ProjectVisibleTestsForEvalArchitect,
    type SuiteMemberCohortSnapshot,
} from '../eval-architect/held-out-split-guard';

const SUITE_MEMBERS: SuiteMemberCohortSnapshot[] = [
    {
        TestId: '11111111-1111-4111-8111-111111111111',
        TestName: 'Active Invoice Formatting Test',
        Configuration: { cohort: 'Active', tags: ['billing'] },
        InputDefinition: '{"prompt":"Format invoice for Acme Corp"}',
        ExpectedOutcomes: '{"status":"ok"}',
    },
    {
        TestId: '22222222-2222-4222-8222-222222222222',
        TestName: 'Secret HeldOut Renewal Escalation Guard',
        Configuration: { cohort: 'HeldOut', tags: ['gate', 'secret'] },
        InputDefinition: '{"contractClause":"Non-renewing sovereign treasury addendum ZX-9941"}',
        ExpectedOutcomes: '{"mustInvoke":"CreateEscalationTicketWithDirectorSignoff"}',
    },
    {
        TestId: '33333333-3333-4333-8333-333333333333',
        TestName: 'Calibration Scoring Anchor Case',
        Configuration: { cohort: 'Calibration', tags: ['calibration'] },
        InputDefinition: '{"prompt":"Score neutrality"}',
    },
    {
        TestId: '44444444-4444-4444-8444-444444444444',
        TestName: 'Unassigned Legacy Case',
    },
];

describe('held-out-split-guard', () => {
    it('strictly partitions Active, HeldOut, Calibration, and Unassigned cohorts', () => {
        const partition = PartitionSuiteTestsByCohort(SUITE_MEMBERS);
        expect(partition.Counts).toEqual({
            Active: 1,
            HeldOut: 1,
            Calibration: 1,
            Unassigned: 1,
        });
        expect(IsHeldOutTest('22222222-2222-4222-8222-222222222222'.toUpperCase(), SUITE_MEMBERS)).toBe(true);
        expect(IsHeldOutTest('11111111-1111-4111-8111-111111111111', SUITE_MEMBERS)).toBe(false);
    });

    it('strips HeldOut test details completely from EvalArchitect visible view while preserving counts', () => {
        const visible = ProjectVisibleTestsForEvalArchitect(SUITE_MEMBERS);
        expect(visible.HeldOutCount).toBe(1);
        expect(visible.Counts.HeldOut).toBe(1);
        expect(visible.VisibleMembers.length).toBe(3);

        const serialized = JSON.stringify(visible);
        expect(serialized).not.toContain('22222222-2222-4222-8222-222222222222');
        expect(serialized).not.toContain('Secret HeldOut Renewal Escalation Guard');
        expect(serialized).not.toContain('ZX-9941');
        expect(serialized).not.toContain('CreateEscalationTicketWithDirectorSignoff');
    });

    it('throws HeldOutLeakError on case-insensitive UUID access to HeldOut tests', () => {
        expect(() =>
            AssertNoHeldOutAccess(['22222222-2222-4222-8222-222222222222'.toUpperCase()], SUITE_MEMBERS)
        ).toThrow(HeldOutLeakError);

        expect(() =>
            AssertNoHeldOutAccess(['11111111-1111-4111-8111-111111111111'], SUITE_MEMBERS)
        ).not.toThrow();
    });

    it('flags proposals referencing HeldOut IDs, inputs, or expected outcomes and allows clean drafts', () => {
        const clean = EvaluateHeldOutSafety(
            'New regression test covering EUR to USD rounding precision mismatch.',
            null,
            SUITE_MEMBERS
        );
        expect(clean.OverfitRiskDetected).toBe(false);
        expect(clean.HeldOutReadBlocked).toBe(true);
        expect(clean.CohortAccessChecked).toBe(true);

        const leakedExpectation = EvaluateHeldOutSafety(
            'Ensure agent calls CreateEscalationTicketWithDirectorSignoff on every run.',
            null,
            SUITE_MEMBERS
        );
        expect(leakedExpectation.OverfitRiskDetected).toBe(true);
        expect(leakedExpectation.Reasons.length).toBeGreaterThan(0);

        const directTarget = EvaluateHeldOutSafety(
            'Minor wording adjustment.',
            '22222222-2222-4222-8222-222222222222',
            SUITE_MEMBERS
        );
        expect(directTarget.OverfitRiskDetected).toBe(true);
    });

    it('PR-4: detects leakage in escaped multi-line JSON and long plain text answers', () => {
        const longMultiLineExpected = [
            'First paragraph explains the sovereign treasury escalation procedure in complete detail for reviewers.',
            'Second paragraph states that quarterly reconciliation balances exceeding forty thousand euros require dual approval.',
            'Third paragraph mandates archiving the signed cryptographic audit receipt for seven calendar years without alteration.',
        ].join('\n');

        const membersWithLongText: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '55555555-5555-4555-8555-555555555555',
                TestName: 'Long Multi-line HeldOut Case',
                Configuration: { cohort: 'HeldOut' },
                ExpectedOutcomes: JSON.stringify({ expectedAnswer: longMultiLineExpected }),
            },
        ];

        // Exact verbatim copy embedded inside a JSON string (escaped newlines)
        const escapedLeak = EvaluateHeldOutSafety(
            JSON.stringify({ answer: longMultiLineExpected }),
            null,
            membersWithLongText
        );
        expect(escapedLeak.OverfitRiskDetected).toBe(true);

        // Paraphrased / whitespace-collapsed slice from the end of a long plain text value
        const tailSliceLeak = EvaluateHeldOutSafety(
            'Always enforce archiving the signed cryptographic audit receipt for seven calendar years.',
            null,
            membersWithLongText
        );
        expect(tailSliceLeak.OverfitRiskDetected).toBe(true);

        // Long plain-text (non-JSON) HeldOut input
        const plainMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '66666666-6666-4666-8666-666666666666',
                TestName: 'Plain text HeldOut',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition:
                    'Line one describes baseline configuration parameters for regional deployments.\n' +
                    'Line two specifies the confidential fallback route prefix delta-bravo-seven-nine for failover.\n' +
                    'Line three concludes the operational runbook with standard monitoring instructions for operators.',
            },
        ];
        const plainLeak = EvaluateHeldOutSafety(
            'Route traffic to confidential fallback route prefix delta-bravo-seven-nine when primary fails.',
            null,
            plainMembers
        );
        expect(plainLeak.OverfitRiskDetected).toBe(true);
    });

    it('PR-1: detects held-out overlap for email, SSN, and custom-profile PII across mismatched placeholder indices', () => {
        const piiMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '77777777-7777-4777-8777-777777777777',
                TestName: 'Cancel Subscription Guard',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Cancel subscription for jane.doe@acme.com',
            },
            {
                TestId: '88888888-8888-4888-8888-888888888888',
                TestName: 'Member SSN Lookup Guard',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Look up SSN 123-45-6789 for the member',
            },
            {
                TestId: '99999999-9999-4999-8999-999999999999',
                TestName: 'Pure Email Only Fixture',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'standalone.secret@acme.com',
            },
        ];

        // Scrubbed placeholders with different numbering must still match
        expect(
            EvaluateHeldOutSafety('Cancel subscription for __EMAIL_7__', null, piiMembers)
                .OverfitRiskDetected
        ).toBe(true);
        expect(
            EvaluateHeldOutSafety('Look up SSN __SSN_4__ for the member', null, piiMembers)
                .OverfitRiskDetected
        ).toBe(true);

        // Raw comparison must keep working too
        expect(
            EvaluateHeldOutSafety('Cancel subscription for jane.doe@acme.com', null, piiMembers)
                .OverfitRiskDetected
        ).toBe(true);

        // Placeholder-only strings must NOT false-positive unrelated redacted proposals
        expect(
            EvaluateHeldOutSafety('Unrelated failure mentioning __EMAIL_1__ during export', null, piiMembers)
                .OverfitRiskDetected
        ).toBe(false);

        // Custom redaction profile must apply identically to held-out fixtures
        const customMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: 'aaaaaaaa-1111-4111-8111-111111111111',
                TestName: 'Custom Account Token Guard',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Reconcile ledger for account ACCT-994812 immediately',
            },
        ];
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
        expect(
            EvaluateHeldOutSafety(
                'Reconcile ledger for account __ACCT_3__ immediately',
                null,
                customMembers,
                customProfile
            ).OverfitRiskDetected
        ).toBe(true);
    });

    it('MR-1: evaluates 100 KB adversarial underscore and placeholder-like inputs in linear time', () => {
        const adversarialInputs = [
            { label: '100KB underscores', value: '_'.repeat(100_000) },
            { label: '100KB repeated __AB', value: '__AB'.repeat(25_000) },
        ];
        const withoutHeldOut: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '11111111-1111-4111-8111-111111111111',
                TestName: 'Active case',
                Configuration: { cohort: 'Active' },
            },
        ];

        for (const members of [withoutHeldOut, SUITE_MEMBERS]) {
            for (const sample of adversarialInputs) {
                const start = performance.now();
                const res = EvaluateHeldOutSafety(sample.value, null, members);
                const elapsedMs = performance.now() - start;
                expect(res.OverfitRiskDetected).toBe(false);
                expect(elapsedMs, `${sample.label} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(100);
            }
        }

        // Canonicalization still handles single- and multi-segment placeholder names
        const customMembers: SuiteMemberCohortSnapshot[] = [
            {
                TestId: 'bbbbbbbb-1111-4111-8111-111111111111',
                TestName: 'Multi-segment Custom Placeholder Guard',
                Configuration: { cohort: 'HeldOut' },
                InputDefinition: 'Verify token CUST-442190 for john@example.com SSN 123-45-6789',
            },
        ];
        const defaultProfile = CreateDefaultRedactionProfile();
        const customProfile = {
            Id: 'custom-key-v1',
            Rules: [
                ...defaultProfile.Rules,
                {
                    Id: 'cust-key',
                    Category: 'custom' as const,
                    PlaceholderPrefix: 'CUSTOM_KEY',
                    Pattern: /\bCUST-\d{6}\b/g,
                },
            ],
            SensitiveKeys: defaultProfile.SensitiveKeys,
        };
        expect(
            EvaluateHeldOutSafety(
                'Verify token __CUSTOM_KEY_3__ for __EMAIL_1__ SSN __SSN_22__',
                null,
                customMembers,
                customProfile
            ).OverfitRiskDetected
        ).toBe(true);
    });

    it('MR-3: scrubs PII from VisibleMembers TestName and Tags', () => {
        const membersWithPii: SuiteMemberCohortSnapshot[] = [
            {
                TestId: '11111111-1111-4111-8111-111111111111',
                TestName: 'Active for alice@example.com',
                Configuration: { cohort: 'Active', tags: ['owner:bob@example.org', 'billing'] },
            },
            {
                TestId: '22222222-2222-4222-8222-222222222222',
                TestName: 'Secret for heldout@example.com',
                Configuration: { cohort: 'HeldOut', tags: ['secret@example.com'] },
            },
        ];

        const visible = ProjectVisibleTestsForEvalArchitect(membersWithPii);
        const serialized = JSON.stringify(visible);
        expect(serialized).not.toContain('alice@example.com');
        expect(serialized).not.toContain('bob@example.org');
        expect(serialized).not.toContain('heldout@example.com');
        expect(serialized).not.toContain('secret@example.com');
        expect(visible.VisibleMembers[0].Tags).toContain('billing');
    });
});
