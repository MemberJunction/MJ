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
import {
    CreateDefaultRedactionProfile,
    PIIScrubber,
    type RedactionProfile,
} from '../replay/pii-scrubber';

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
/** Maximum whole-string length stored directly before relying on sentence/shingle fingerprints. */
const MAX_WHOLE_FINGERPRINT_LENGTH = 240; // Caps single literal match length while sentence/shingle coverage handles longer text
/** Word window size for sliding n-gram shingles over long plain text. */
const SHINGLE_WORD_COUNT = 5; // 5-word overlap balances recall on copied passages against prose false positives
/** Character window length for unbroken long tokens (no spaces, e.g. identifiers or encoded blobs). */
const LONG_TOKEN_CHUNK_LENGTH = 32; // Matches distinctive substring length for unbroken tokens
/** Step size between sliding character windows on unbroken long tokens. */
const LONG_TOKEN_CHUNK_STEP = 16; // 50% overlap guarantees any 32-char copied slice contains a full window
/** Maximum JSON recursion depth when walking decoded leaf strings in test fixtures. */
const MAX_JSON_WALK_DEPTH = 24; // Bounds recursive parsing depth for untrusted or deeply nested fixtures
/** Minimum non-placeholder alphanumeric characters required for a scrubbed fingerprint to be distinctive. */
const MIN_NON_PLACEHOLDER_LENGTH = 6; // Prevents placeholder-only strings from matching unrelated redacted text
/** Canonical token replacing any `__PREFIX_N__` placeholder so cross-instance numbering matches. */
const CANONICAL_PII_PLACEHOLDER = '__PII__';
const CANONICAL_PII_PLACEHOLDER_LOWER = CANONICAL_PII_PLACEHOLDER.toLowerCase();
const PII_PLACEHOLDER_GLOBAL_REGEX = /__[A-Z]+(?:_[A-Z]+)*_\d+__/g;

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
 * Strips ALL `'HeldOut'` entries completely and scrubs remaining member names/tags for PII
 * before passing suite context to `EvalArchitect` or any pluggable LLM synthesizer.
 * Only aggregate cohort counts are returned for held-out tests.
 */
export function ProjectVisibleTestsForEvalArchitect(
    members: readonly SuiteMemberCohortSnapshot[],
    scrubber?: PIIScrubber
): EvalArchitectVisibleSuiteView {
    const partition = PartitionSuiteTestsByCohort(members);
    const nonHeldOut = [...partition.Active, ...partition.Calibration, ...partition.Unassigned];
    const activeScrubber = scrubber ?? new PIIScrubber(CreateDefaultRedactionProfile());

    const visibleMembers = nonHeldOut.map((member, idx) => {
        let tags: string[] = [];
        try {
            tags = Array.isArray(member.Configuration?.tags) ? [...member.Configuration.tags] : [];
        } catch {
            tags = [];
        }
        const scrubbedName =
            typeof member.TestName === 'string'
                ? activeScrubber.ScrubString(member.TestName, `visibleSuite[${idx}].testName`)
                : member.TestName;
        const scrubbedTags = tags.map((tag, tIdx) =>
            typeof tag === 'string'
                ? activeScrubber.ScrubString(tag, `visibleSuite[${idx}].tags[${tIdx}]`)
                : tag
        );
        return {
            TestId: member.TestId,
            TestName: scrubbedName,
            Cohort: ResolveMemberCohort(member),
            Tags: scrubbedTags,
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

function normalizeWhitespace(text: string): string {
    return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeCorpusText(text: string): string {
    return text
        .replace(/\\(?:r\\n|n|r|t)/g, ' ')
        .replace(/\\(["'\\])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function collectDecodedStringLeaves(
    value: unknown,
    depth: number,
    seen: WeakSet<object>,
    out: string[]
): void {
    if (value === null || value === undefined || depth > MAX_JSON_WALK_DEPTH) {
        return;
    }
    if (typeof value === 'string') {
        out.push(value);
        return;
    }
    if (typeof value !== 'object') {
        return;
    }
    if (seen.has(value)) {
        return;
    }
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            for (const item of value) {
                collectDecodedStringLeaves(item, depth + 1, seen, out);
            }
            return;
        }
        const record = value as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            collectDecodedStringLeaves(record[key], depth + 1, seen, out);
        }
    } finally {
        seen.delete(value);
    }
}

function canonicalizePlaceholders(text: string): string {
    return text.replace(PII_PLACEHOLDER_GLOBAL_REGEX, CANONICAL_PII_PLACEHOLDER);
}

function isDistinctiveRawFingerprint(normalized: string): boolean {
    return normalized.length >= MIN_FINGERPRINT_LENGTH && !GENERIC_JSON_MARKERS.has(normalized);
}

function isDistinctiveScrubbedFingerprint(normalized: string): boolean {
    if (!isDistinctiveRawFingerprint(normalized)) {
        return false;
    }
    const withoutPlaceholders = normalized
        .replaceAll(CANONICAL_PII_PLACEHOLDER_LOWER, '')
        .replace(/[^a-z0-9]/g, '');
    return withoutPlaceholders.length >= MIN_NON_PLACEHOLDER_LENGTH;
}

function addTextFingerprints(
    text: string,
    candidates: Set<string>,
    isDistinctive: (normalized: string) => boolean
): void {
    const normalizedFull = normalizeWhitespace(text);
    if (!isDistinctive(normalizedFull)) {
        return;
    }
    if (normalizedFull.length <= MAX_WHOLE_FINGERPRINT_LENGTH) {
        candidates.add(normalizedFull);
    }

    const segments = text.split(/[.!?;:\r\n]+/);
    for (const seg of segments) {
        const normalizedSeg = normalizeWhitespace(seg);
        if (!isDistinctive(normalizedSeg)) {
            continue;
        }
        if (normalizedSeg.length <= MAX_WHOLE_FINGERPRINT_LENGTH) {
            candidates.add(normalizedSeg);
        }
        addShinglesForSegment(normalizedSeg, candidates, isDistinctive);
    }

    if (normalizedFull.length > MAX_WHOLE_FINGERPRINT_LENGTH) {
        addShinglesForSegment(normalizedFull, candidates, isDistinctive);
    }
}

function addShinglesForSegment(
    normalized: string,
    candidates: Set<string>,
    isDistinctive: (normalized: string) => boolean
): void {
    const words = normalized.split(' ').filter((w) => w.length > 0);
    if (words.length >= SHINGLE_WORD_COUNT) {
        for (let i = 0; i <= words.length - SHINGLE_WORD_COUNT; i++) {
            const shingle = words.slice(i, i + SHINGLE_WORD_COUNT).join(' ');
            if (isDistinctive(shingle)) {
                candidates.add(shingle);
            }
        }
    }
    // Cover long unbroken tokens (no spaces, e.g., identifiers or encoded payloads)
    for (const word of words) {
        if (word.length <= LONG_TOKEN_CHUNK_LENGTH) {
            continue;
        }
        for (let i = 0; i <= word.length - LONG_TOKEN_CHUNK_LENGTH; i += LONG_TOKEN_CHUNK_STEP) {
            const chunk = word.slice(i, i + LONG_TOKEN_CHUNK_LENGTH);
            if (isDistinctive(chunk)) {
                candidates.add(chunk);
            }
        }
        const tail = word.slice(word.length - LONG_TOKEN_CHUNK_LENGTH);
        if (isDistinctive(tail)) {
            candidates.add(tail);
        }
    }
}

function extractStringLeaves(raw: string | null | undefined): string[] {
    if (!raw || typeof raw !== 'string') {
        return [];
    }
    const trimmed = raw.trim();
    const leaves: string[] = [];
    if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('"')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            collectDecodedStringLeaves(parsed, 0, new WeakSet<object>(), leaves);
        } catch {
            leaves.push(raw);
        }
    } else {
        leaves.push(raw);
    }
    return leaves;
}

function extractFingerprintsFromText(
    raw: string | null | undefined,
    scrubber?: PIIScrubber
): { raw: string[]; scrubbed: string[] } {
    const leaves = extractStringLeaves(raw);
    const rawCandidates = new Set<string>();
    const scrubbedCandidates = new Set<string>();

    for (const leaf of leaves) {
        addTextFingerprints(leaf, rawCandidates, isDistinctiveRawFingerprint);
        if (scrubber) {
            const canonicalScrubbed = canonicalizePlaceholders(scrubber.ScrubString(leaf));
            addTextFingerprints(canonicalScrubbed, scrubbedCandidates, isDistinctiveScrubbedFingerprint);
        }
    }
    return {
        raw: Array.from(rawCandidates),
        scrubbed: Array.from(scrubbedCandidates),
    };
}

/**
 * Scans a proposed payload/rationale/text against `'HeldOut'` test IDs, names, inputs,
 * and expected outcomes to prevent accidental leakage or overfitting into proposals.
 *
 * Compares both raw fingerprints and PII-scrubbed canonicalized fingerprints (using
 * `redactionProfile` or the default profile) so placeholder substitutions such as
 * `__EMAIL_1__` or `__SSN_1__` cannot bypass the held-out guard.
 */
export function EvaluateHeldOutSafety(
    proposalCorpus: string,
    targetTestId: string | null | undefined,
    members: readonly SuiteMemberCohortSnapshot[],
    redactionProfile?: RedactionProfile
): EvalProposalHeldOutSafety {
    const partition = PartitionSuiteTestsByCohort(members);
    const normalizedCorpus = normalizeCorpusText(proposalCorpus);
    const rawLowerCorpus = proposalCorpus.toLowerCase();
    const canonicalCorpus = canonicalizePlaceholders(proposalCorpus);
    const normalizedCanonicalCorpus = normalizeCorpusText(canonicalCorpus);
    const rawLowerCanonicalCorpus = canonicalCorpus.toLowerCase();
    const scrubber =
        partition.HeldOut.length > 0
            ? new PIIScrubber(redactionProfile ?? CreateDefaultRedactionProfile())
            : undefined;
    const reasons: string[] = [];

    if (targetTestId && partition.HeldOut.some((m) => UUIDsEqual(m.TestId, targetTestId))) {
        reasons.push('Proposal targets an existing HeldOut test directly.');
    }

    for (const heldOutMember of partition.HeldOut) {
        if (heldOutMember.TestId) {
            const idLower = heldOutMember.TestId.toLowerCase();
            if (rawLowerCorpus.includes(idLower) || normalizedCorpus.includes(idLower)) {
                reasons.push('Proposal references a HeldOut test identifier.');
            }
        }
        const extracted = [
            extractFingerprintsFromText(heldOutMember.TestName, scrubber),
            extractFingerprintsFromText(heldOutMember.InputDefinition, scrubber),
            extractFingerprintsFromText(heldOutMember.ExpectedOutcomes, scrubber),
        ];
        const rawFingerprints = extracted.flatMap((e) => e.raw);
        const scrubbedFingerprints = extracted.flatMap((e) => e.scrubbed);
        const matchesRaw = rawFingerprints.some(
            (fp) => normalizedCorpus.includes(fp) || rawLowerCorpus.includes(fp)
        );
        const matchesScrubbed = scrubbedFingerprints.some(
            (fp) => normalizedCanonicalCorpus.includes(fp) || rawLowerCanonicalCorpus.includes(fp)
        );
        if (matchesRaw || matchesScrubbed) {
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
