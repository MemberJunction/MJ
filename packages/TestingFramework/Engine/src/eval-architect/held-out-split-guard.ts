/**
 * @fileoverview Strict cohort boundary enforcement separating `'Active'`, `'HeldOut'`, and
 * `'Calibration'` members (`ITestSuiteTestConfiguration.cohort`).
 *
 * Prevents `EvalArchitect` from reading, optimizing against, or leaking `'HeldOut'` test
 * inputs, expected outcomes, names, or configurations when drafting proposals.
 *
 * @module @memberjunction/testing-engine
 */

import type { MJTestSuiteTestEntity_ITestSuiteTestConfiguration } from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    CohortCounts,
    EvalCohort,
    EvalProposalHeldOutSafety,
} from '@memberjunction/testing-engine-base';

/** Minimal suite-member snapshot needed for cohort partitioning and leakage checks. */
export interface SuiteMemberCohortSnapshot {
    TestId: string;
    TestName?: string;
    /** Optional typed configuration matching `MJ: Test Suite Tests.ConfigurationObject`. */
    Configuration?: MJTestSuiteTestEntity_ITestSuiteTestConfiguration | null;
    /** Optional direct cohort override when already resolved from entity metadata. */
    Cohort?: EvalCohort | null;
    InputDefinition?: string | null;
    ExpectedOutcomes?: string | null;
}

/** Partitioned suite members by cohort. */
export interface CohortPartition {
    Active: SuiteMemberCohortSnapshot[];
    HeldOut: SuiteMemberCohortSnapshot[];
    Calibration: SuiteMemberCohortSnapshot[];
    Unassigned: SuiteMemberCohortSnapshot[];
    Counts: CohortCounts;
}

/** Redacted view of suite membership safe to pass to `EvalArchitect` / LLM synthesizers. */
export interface EvalArchitectVisibleSuiteView {
    VisibleMembers: Array<{
        TestId: string;
        TestName?: string;
        Cohort: EvalCohort | 'Unassigned';
        Tags: string[];
    }>;
    HeldOutCount: number;
    Counts: CohortCounts;
}

/** Minimum normalized string length considered distinctive for leakage fingerprinting. */
const MIN_FINGERPRINT_LENGTH = 16; // Avoids false positives on common short words or generic JSON tokens
/** Minimum unique held-out fingerprint tokens to scan per test entry. */
const MAX_FINGERPRINTS_PER_TEST = 40; // Caps scanning cost on very large test fixtures

const GENERIC_JSON_MARKERS: ReadonlySet<string> = new Set([
    'expectedoutcomes',
    'inputdefinition',
    'schemaversion',
    'passatvalue',
    'deterministic',
]);

/** Error thrown when a caller attempts to read or optimize against a `'HeldOut'` test. */
export class HeldOutLeakError extends Error {
    public readonly Code = 'HELD_OUT_ACCESS_BLOCKED' as const;
    public readonly BlockedTestIds: string[];

    constructor(message: string, blockedTestIds: string[]) {
        super(message);
        this.name = 'HeldOutLeakError';
        this.BlockedTestIds = blockedTestIds;
    }
}

/** Resolves a member's cohort safely without throwing on malformed configuration getters. */
export function ResolveMemberCohort(
    member: SuiteMemberCohortSnapshot
): EvalCohort | 'Unassigned' {
    if (member.Cohort === 'Active' || member.Cohort === 'HeldOut' || member.Cohort === 'Calibration') {
        return member.Cohort;
    }
    try {
        const cfgCohort = member.Configuration?.cohort;
        if (cfgCohort === 'Active' || cfgCohort === 'HeldOut' || cfgCohort === 'Calibration') {
            return cfgCohort;
        }
    } catch {
        return 'Unassigned';
    }
    return 'Unassigned';
}

/** Partitions suite members strictly into `'Active'`, `'HeldOut'`, `'Calibration'`, and `'Unassigned'`. */
export function PartitionSuiteTestsByCohort(
    members: readonly SuiteMemberCohortSnapshot[]
): CohortPartition {
    const active: SuiteMemberCohortSnapshot[] = [];
    const heldOut: SuiteMemberCohortSnapshot[] = [];
    const calibration: SuiteMemberCohortSnapshot[] = [];
    const unassigned: SuiteMemberCohortSnapshot[] = [];

    for (const member of members) {
        const cohort = ResolveMemberCohort(member);
        switch (cohort) {
            case 'Active':
                active.push(member);
                break;
            case 'HeldOut':
                heldOut.push(member);
                break;
            case 'Calibration':
                calibration.push(member);
                break;
            default:
                unassigned.push(member);
                break;
        }
    }

    return {
        Active: active,
        HeldOut: heldOut,
        Calibration: calibration,
        Unassigned: unassigned,
        Counts: {
            Active: active.length,
            HeldOut: heldOut.length,
            Calibration: calibration.length,
            Unassigned: unassigned.length,
        },
    };
}

/**
 * Strips ALL `'HeldOut'` entries completely before passing suite context to `EvalArchitect`
 * or any pluggable LLM synthesizer. Only aggregate cohort counts are returned for held-out tests.
 */
export function ProjectVisibleTestsForEvalArchitect(
    members: readonly SuiteMemberCohortSnapshot[]
): EvalArchitectVisibleSuiteView {
    const partition = PartitionSuiteTestsByCohort(members);
    const nonHeldOut = [...partition.Active, ...partition.Calibration, ...partition.Unassigned];

    const visibleMembers = nonHeldOut.map((member) => {
        let tags: string[] = [];
        try {
            tags = Array.isArray(member.Configuration?.tags) ? [...member.Configuration.tags] : [];
        } catch {
            tags = [];
        }
        return {
            TestId: member.TestId,
            TestName: member.TestName,
            Cohort: ResolveMemberCohort(member),
            Tags: tags,
        };
    });

    return {
        VisibleMembers: visibleMembers,
        HeldOutCount: partition.HeldOut.length,
        Counts: partition.Counts,
    };
}

/**
 * Asserts that none of `requestedTestIds` belongs to the `'HeldOut'` cohort.
 * Uses `UUIDSet` for case-insensitive cross-database UUID matching.
 */
export function AssertNoHeldOutAccess(
    requestedTestIds: readonly string[],
    members: readonly SuiteMemberCohortSnapshot[]
): void {
    const partition = PartitionSuiteTestsByCohort(members);
    const heldOutIds = new UUIDSet(partition.HeldOut.map((m) => m.TestId));
    const blocked = requestedTestIds.filter((id) => heldOutIds.Has(id));
    if (blocked.length > 0) {
        throw new HeldOutLeakError(
            `EvalArchitect is strictly forbidden from reading or optimizing against ${blocked.length} HeldOut test(s).`,
            blocked
        );
    }
}

/** Returns `true` when `testId` belongs to the `'HeldOut'` cohort. */
export function IsHeldOutTest(
    testId: string | null | undefined,
    members: readonly SuiteMemberCohortSnapshot[]
): boolean {
    if (!testId) {
        return false;
    }
    return members.some(
        (m) => ResolveMemberCohort(m) === 'HeldOut' && UUIDsEqual(m.TestId, testId)
    );
}

function extractFingerprintsFromText(raw: string | null | undefined): string[] {
    if (!raw || typeof raw !== 'string') {
        return [];
    }
    const candidates = new Set<string>();
    const quotedMatches = raw.match(/"([^"\\]{16,160})"/g) ?? [];
    for (const quoted of quotedMatches) {
        const inner = quoted.slice(1, -1).trim().toLowerCase();
        if (inner.length >= MIN_FINGERPRINT_LENGTH && !GENERIC_JSON_MARKERS.has(inner)) {
            candidates.add(inner);
            if (candidates.size >= MAX_FINGERPRINTS_PER_TEST) {
                return Array.from(candidates);
            }
        }
    }
    const normalizedWhole = raw.trim().toLowerCase();
    if (
        normalizedWhole.length >= MIN_FINGERPRINT_LENGTH &&
        normalizedWhole.length <= 240 &&
        !GENERIC_JSON_MARKERS.has(normalizedWhole)
    ) {
        candidates.add(normalizedWhole);
    }
    return Array.from(candidates);
}

/**
 * Scans a proposed payload/rationale/text against `'HeldOut'` test IDs, names, inputs,
 * and expected outcomes to prevent accidental leakage or overfitting into proposals.
 */
export function EvaluateHeldOutSafety(
    proposalCorpus: string,
    targetTestId: string | null | undefined,
    members: readonly SuiteMemberCohortSnapshot[]
): EvalProposalHeldOutSafety {
    const partition = PartitionSuiteTestsByCohort(members);
    const normalizedCorpus = proposalCorpus.toLowerCase();
    const reasons: string[] = [];

    if (targetTestId && partition.HeldOut.some((m) => UUIDsEqual(m.TestId, targetTestId))) {
        reasons.push('Proposal targets an existing HeldOut test directly.');
    }

    for (const heldOutMember of partition.HeldOut) {
        if (heldOutMember.TestId && normalizedCorpus.includes(heldOutMember.TestId.toLowerCase())) {
            reasons.push('Proposal references a HeldOut test identifier.');
        }
        const fingerprints = [
            ...extractFingerprintsFromText(heldOutMember.TestName),
            ...extractFingerprintsFromText(heldOutMember.InputDefinition),
            ...extractFingerprintsFromText(heldOutMember.ExpectedOutcomes),
        ];
        if (fingerprints.some((fp) => normalizedCorpus.includes(fp))) {
            reasons.push('Proposal overlaps with HeldOut test input or expected outcome content.');
        }
    }

    const uniqueReasons = Array.from(new Set(reasons));
    return {
        CohortAccessChecked: true,
        HeldOutReadBlocked: true,
        OverfitRiskDetected: uniqueReasons.length > 0,
        Reasons: uniqueReasons,
        CheckedCohortCounts: partition.Counts,
    };
}
