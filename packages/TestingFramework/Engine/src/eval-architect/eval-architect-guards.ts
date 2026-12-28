/**
 * @fileoverview Pure validation, held-out signal filtering, PII evidence verification,
 * and provenance-registry helpers used by {@link EvalArchitectOrchestrator}.
 *
 * @module @memberjunction/testing-engine
 */

import { createHash } from 'node:crypto';
import type {
    BlockedEvalProposalSummary,
    EvalCohort,
    EvalProposalKind,
    EvalProposalSeverity,
    EvalProposalSourceEvidence,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import type { PIIScrubber, RedactionProfile } from '../replay/pii-scrubber';
import type {
    CanaryLossSignal,
    FailingRunSignal,
    OracleDisagreementSignal,
} from './eval-architect';
import {
    EvaluateHeldOutSafety,
    IsHeldOutTest,
    type SuiteMemberCohortSnapshot,
} from './held-out-split-guard';
import type { AdaptedMjdiagBundle } from './mjdiag-bundle-adapter';

const VALID_PROPOSAL_KINDS: ReadonlySet<EvalProposalKind> = new Set([
    'NewTestCase',
    'RubricAdjustment',
    'CalibrationCase',
    'SuiteCohortRecommendation',
]);

const VALID_PROPOSAL_SEVERITIES: ReadonlySet<EvalProposalSeverity> = new Set([
    'Critical',
    'High',
    'Medium',
    'Low',
]);

const VALID_COHORTS: ReadonlySet<EvalCohort> = new Set([
    'Active',
    'HeldOut',
    'Calibration',
]);

/** Lowercase 64-character SHA-256 hex digest helper. */
export function ComputeSha256Hex(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Checks whether a runtime value is an allow-listed {@link EvalProposalKind}. */
export function IsValidProposalKind(value: unknown): value is EvalProposalKind {
    return typeof value === 'string' && VALID_PROPOSAL_KINDS.has(value as EvalProposalKind);
}

/** Checks whether a runtime value is an allow-listed {@link EvalProposalSeverity}. */
export function IsValidProposalSeverity(value: unknown): value is EvalProposalSeverity {
    return typeof value === 'string' && VALID_PROPOSAL_SEVERITIES.has(value as EvalProposalSeverity);
}

/** Checks whether a runtime value is an allow-listed {@link EvalCohort}. */
export function IsValidCohort(value: unknown): value is EvalCohort {
    return typeof value === 'string' && VALID_COHORTS.has(value as EvalCohort);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** Validates untrusted shape, string, enum, array, boolean, and weight fields on a synthesized draft. */
export function ValidateSynthesizedDraftFields(draft: unknown): string[] {
    if (!isPlainObject(draft)) {
        return ['Synthesized draft must be a non-null plain object.'];
    }
    const errors: string[] = [];
    if (!IsValidProposalKind(draft.Kind)) {
        errors.push('Invalid proposal Kind; must be an allow-listed EvalProposalKind.');
    }
    if (typeof draft.Title !== 'string') {
        errors.push('Invalid proposal Title; must be a string.');
    }
    if (typeof draft.Summary !== 'string') {
        errors.push('Invalid proposal Summary; must be a string.');
    }
    if (typeof draft.Rationale !== 'string') {
        errors.push('Invalid proposal Rationale; must be a string.');
    }
    if (!IsValidProposalSeverity(draft.Severity)) {
        errors.push('Invalid proposal Severity; must be an allow-listed EvalProposalSeverity.');
    }
    if (!IsValidCohort(draft.TargetCohort)) {
        errors.push('Invalid proposal TargetCohort; must be an allow-listed EvalCohort.');
    }
    if (
        draft.TargetTestId !== undefined &&
        draft.TargetTestId !== null &&
        typeof draft.TargetTestId !== 'string'
    ) {
        errors.push('Invalid proposal TargetTestId; must be a string, null, or undefined.');
    }
    if (
        draft.TargetRubricId !== undefined &&
        draft.TargetRubricId !== null &&
        typeof draft.TargetRubricId !== 'string'
    ) {
        errors.push('Invalid proposal TargetRubricId; must be a string, null, or undefined.');
    }
    if (draft.BeforeJson !== undefined && typeof draft.BeforeJson !== 'string') {
        errors.push('Invalid proposal BeforeJson; must be a string when provided.');
    }
    if (draft.AfterJson !== undefined && typeof draft.AfterJson !== 'string') {
        errors.push('Invalid proposal AfterJson; must be a string when provided.');
    }
    if (draft.ProposedFields !== undefined && !isPlainObject(draft.ProposedFields)) {
        errors.push('Invalid proposal ProposedFields; must be a plain object when provided.');
    }
    if (
        draft.Tags !== undefined &&
        (!Array.isArray(draft.Tags) || !draft.Tags.every((t) => typeof t === 'string'))
    ) {
        errors.push('Invalid proposal Tags; must be an array of strings when provided.');
    }
    if (
        draft.Weight !== undefined &&
        (typeof draft.Weight !== 'number' || !Number.isFinite(draft.Weight) || draft.Weight < 0)
    ) {
        errors.push('Invalid proposal Weight; must be a finite non-negative number.');
    }
    if (draft.IsGate !== undefined && typeof draft.IsGate !== 'boolean') {
        errors.push('Invalid proposal IsGate; must be a boolean.');
    }
    if (draft.IsAdvisory !== undefined && typeof draft.IsAdvisory !== 'boolean') {
        errors.push('Invalid proposal IsAdvisory; must be a boolean.');
    }
    return errors;
}

/** Verifies that every field on every provenance evidence record passes post-scrub PII checks. */
export function VerifyEvidenceClean(
    scrubber: PIIScrubber,
    evidence: readonly EvalProposalSourceEvidence[]
): boolean {
    return evidence.every(
        (e) =>
            scrubber.VerifyClean(e.Origin) &&
            scrubber.VerifyClean(e.SourceKind) &&
            scrubber.VerifyClean(e.SourceId) &&
            scrubber.VerifyClean(e.SourceDigestSha256) &&
            scrubber.VerifyClean(e.Summary) &&
            scrubber.VerifyClean(e.Timestamp) &&
            scrubber.VerifyClean(e.FindingCategory ?? null)
    );
}

function buildEvidenceCorpus(evidence: readonly EvalProposalSourceEvidence[]): string {
    return evidence
        .map((e) =>
            [
                e.Origin,
                e.SourceKind,
                e.SourceId,
                e.SourceDigestSha256,
                e.Summary,
                e.Timestamp,
                e.FindingCategory ?? '',
            ].join(' ')
        )
        .join('\n');
}

/** Builds the full text corpus scanned against HeldOut test fingerprints (including Evidence fields). */
export function BuildProposalCorpus(draft: {
    Title: string;
    Summary: string;
    Rationale: string;
    TargetTestId?: string | null;
    TargetRubricId?: string | null;
    BeforeJson: string;
    AfterJson: string;
    ProposedFields: Record<string, RunTapeValue>;
    Tags: string[];
    Evidence: readonly EvalProposalSourceEvidence[];
}): string {
    return [
        draft.Title,
        draft.Summary,
        draft.Rationale,
        draft.TargetTestId ?? '',
        draft.TargetRubricId ?? '',
        draft.BeforeJson,
        draft.AfterJson,
        JSON.stringify(draft.ProposedFields),
        draft.Tags.join(' '),
        buildEvidenceCorpus(draft.Evidence),
    ].join('\n');
}

function buildBundleCorpus(bundle: AdaptedMjdiagBundle): string {
    return [
        bundle.BundleId,
        bundle.CaptureReason,
        ...bundle.Findings.map(
            (f) =>
                `${f.Id} ${f.Title} ${f.Summary} ${f.Recommendation} ${JSON.stringify(f.Evidence)} ${f.RelatedTraceIds.join(' ')}`
        ),
        ...bundle.ErrorTraces.map(
            (t) => `${t.TraceId} ${t.SpanId} ${t.Name} ${t.ErrorMessage} ${JSON.stringify(t.Attributes)}`
        ),
        ...bundle.ErrorLogs.map((l) => `${l.Message} ${l.Category ?? ''} ${l.Stack ?? ''} ${JSON.stringify(l.Data)}`),
        ...bundle.SqlIssues.map((s) => `${s.Sql} ${s.ErrorMessage ?? ''}`),
        bundle.Repro.Route ?? '',
        bundle.Repro.UserComment ?? '',
        ...bundle.Repro.Breadcrumbs.map((b) => `${b.Target} ${b.Detail ?? ''}`),
    ].join('\n');
}

/** Filtered, HeldOut-safe evidence signals ready for candidate generation and synthesis. */
export interface FilteredEvalSignals {
    FailingRuns: FailingRunSignal[];
    Disagreements: OracleDisagreementSignal[];
    CanaryLosses: CanaryLossSignal[];
    Bundles: AdaptedMjdiagBundle[];
}

/** Drops every signal or `.mjdiag` bundle whose `TestId` or content hits the HeldOut cohort. */
export function FilterSignalsAgainstHeldOut(
    scrubbed: {
        failingRuns: FailingRunSignal[];
        disagreements: OracleDisagreementSignal[];
        canaryLosses: CanaryLossSignal[];
    },
    bundles: readonly AdaptedMjdiagBundle[],
    members: readonly SuiteMemberCohortSnapshot[],
    blockedProposals: BlockedEvalProposalSummary[],
    redactionProfile?: RedactionProfile
): FilteredEvalSignals {
    const allowedFailingRuns: FailingRunSignal[] = [];
    for (const run of scrubbed.failingRuns) {
        if (run.Severity !== undefined && !IsValidProposalSeverity(run.Severity)) {
            blockedProposals.push({
                DraftTitle: run.Title,
                Kind: 'NewTestCase',
                SourceIds: [run.RunId],
                Reasons: ['Invalid Severity on failing run signal.'],
            });
            continue;
        }
        const heldOutTest = IsHeldOutTest(run.TestId, members);
        const corpus = [
            run.RunId,
            run.TestId ?? '',
            run.Title,
            run.FailureSummary,
            run.ErrorMessage ?? '',
            run.InputPayload !== undefined ? JSON.stringify(run.InputPayload) : '',
        ].join('\n');
        const safety = EvaluateHeldOutSafety(corpus, run.TestId, members, redactionProfile);
        if (heldOutTest || safety.OverfitRiskDetected) {
            blockedProposals.push({
                DraftTitle: 'Blocked HeldOut failing run signal',
                Kind: 'NewTestCase',
                SourceIds: [run.RunId],
                Reasons: heldOutTest
                    ? Array.from(new Set(['Signal originates from a HeldOut cohort test.', ...safety.Reasons]))
                    : safety.Reasons,
            });
            continue;
        }
        allowedFailingRuns.push(run);
    }

    const allowedDisagreements: OracleDisagreementSignal[] = [];
    for (const item of scrubbed.disagreements) {
        const heldOutTest = IsHeldOutTest(item.TestId, members);
        const corpus = [
            item.RunId,
            item.TestId ?? '',
            item.RubricId ?? '',
            item.CriterionKey ?? '',
            item.Summary ?? '',
        ].join('\n');
        const safety = EvaluateHeldOutSafety(corpus, item.TestId, members, redactionProfile);
        if (heldOutTest || safety.OverfitRiskDetected) {
            blockedProposals.push({
                DraftTitle: 'Blocked HeldOut oracle disagreement signal',
                Kind: item.RubricId ? 'RubricAdjustment' : 'CalibrationCase',
                SourceIds: [item.RunId],
                Reasons: heldOutTest
                    ? Array.from(new Set(['Signal originates from a HeldOut cohort test.', ...safety.Reasons]))
                    : safety.Reasons,
            });
            continue;
        }
        allowedDisagreements.push(item);
    }

    const allowedCanaryLosses: CanaryLossSignal[] = [];
    for (const loss of scrubbed.canaryLosses) {
        if (loss.Severity !== undefined && !IsValidProposalSeverity(loss.Severity)) {
            blockedProposals.push({
                DraftTitle: loss.Title,
                Kind: 'NewTestCase',
                SourceIds: [loss.RunId],
                Reasons: ['Invalid Severity on canary loss signal.'],
            });
            continue;
        }
        const heldOutTest = IsHeldOutTest(loss.TestId, members);
        const corpus = [
            loss.SplitTestId,
            loss.RunId,
            loss.TestId ?? '',
            loss.Title,
            loss.LossReason,
            loss.ExpectedBehavior ?? '',
            loss.InputPayload !== undefined ? JSON.stringify(loss.InputPayload) : '',
        ].join('\n');
        const safety = EvaluateHeldOutSafety(corpus, loss.TestId, members, redactionProfile);
        if (heldOutTest || safety.OverfitRiskDetected) {
            blockedProposals.push({
                DraftTitle: 'Blocked HeldOut canary loss signal',
                Kind: 'NewTestCase',
                SourceIds: [loss.RunId],
                Reasons: heldOutTest
                    ? Array.from(new Set(['Signal originates from a HeldOut cohort test.', ...safety.Reasons]))
                    : safety.Reasons,
            });
            continue;
        }
        allowedCanaryLosses.push(loss);
    }

    const allowedBundles: AdaptedMjdiagBundle[] = [];
    for (const bundle of bundles) {
        const safety = EvaluateHeldOutSafety(buildBundleCorpus(bundle), null, members, redactionProfile);
        if (safety.OverfitRiskDetected) {
            blockedProposals.push({
                DraftTitle: 'Blocked HeldOut diagnostic bundle',
                Kind: 'NewTestCase',
                SourceIds: [bundle.BundleId],
                Reasons: safety.Reasons,
            });
            continue;
        }
        allowedBundles.push(bundle);
    }

    return {
        FailingRuns: allowedFailingRuns,
        Disagreements: allowedDisagreements,
        CanaryLosses: allowedCanaryLosses,
        Bundles: allowedBundles,
    };
}

/** Builds a lookup map of allowed, scrubbed input signals so synthesizer `SourceIds` resolve to real provenance. */
export function BuildProvenanceRegistry(
    filtered: FilteredEvalSignals,
    nowIso: string
): Map<string, EvalProposalSourceEvidence> {
    const registry = new Map<string, EvalProposalSourceEvidence>();
    const register = (evidence: EvalProposalSourceEvidence): void => {
        if (!registry.has(evidence.SourceId)) {
            registry.set(evidence.SourceId, evidence);
        }
    };

    for (const run of filtered.FailingRuns) {
        register({
            Origin: 'EvalArchitect',
            SourceKind: 'FailingRun',
            SourceId: run.RunId,
            SourceDigestSha256: ComputeSha256Hex(JSON.stringify(run)),
            Summary: run.FailureSummary,
            Timestamp: run.Timestamp ?? nowIso,
        });
    }

    for (const bundle of filtered.Bundles) {
        const coveredTraceIds = new Set<string>();
        for (const finding of bundle.Findings) {
            for (const tid of finding.RelatedTraceIds) {
                coveredTraceIds.add(tid);
            }
            register({
                Origin: 'EvalArchitect',
                SourceKind: 'MjdiagBundle',
                SourceId: `${bundle.BundleId}:${finding.Id}`,
                SourceDigestSha256: bundle.BundleDigestSha256,
                Summary: finding.Summary,
                Timestamp: bundle.CreatedAt,
                FindingCategory: finding.Category,
            });
        }
        for (const trace of bundle.ErrorTraces) {
            if (!trace.ErrorMessage || coveredTraceIds.has(trace.TraceId)) {
                continue;
            }
            register({
                Origin: 'EvalArchitect',
                SourceKind: 'MjdiagBundle',
                SourceId: `${bundle.BundleId}:${trace.SpanId}`,
                SourceDigestSha256: bundle.BundleDigestSha256,
                Summary: trace.ErrorMessage,
                Timestamp: bundle.CreatedAt,
            });
        }
    }

    for (const item of filtered.Disagreements) {
        const delta = Math.abs(item.Disagreement.delta ?? 0);
        register({
            Origin: 'EvalArchitect',
            SourceKind: 'OracleDisagreement',
            SourceId: item.RunId,
            SourceDigestSha256: ComputeSha256Hex(JSON.stringify(item)),
            Summary: item.Summary ?? `Delta ${delta.toFixed(2)}`,
            Timestamp: item.Timestamp ?? nowIso,
        });
    }

    for (const loss of filtered.CanaryLosses) {
        register({
            Origin: 'CanaryLoss',
            SourceKind: 'CanaryLoss',
            SourceId: loss.RunId,
            SourceDigestSha256: ComputeSha256Hex(JSON.stringify(loss)),
            Summary: loss.LossReason,
            Timestamp: loss.Timestamp ?? nowIso,
        });
    }

    return registry;
}
