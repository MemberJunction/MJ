import { describe, expect, it } from 'vitest';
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
});
