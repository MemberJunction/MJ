/**
 * @fileoverview Deterministic + pluggable-LLM `EvalArchitectOrchestrator`.
 *
 * Consumes failing runs, `.mjdiag` diagnostic bundles, `oracleDisagreement` flags, and canary
 * losing runs, strictly enforces PII scrubbing (via A-S1 `PIIScrubber`) and held-out cohort
 * separation (`ProjectVisibleTestsForEvalArchitect` + `EvaluateHeldOutSafety`), and persists
 * every emitted draft as a `'Pending'` digest-bound `BoundEvalApprovalRequest`.
 *
 * NEVER auto-mutates active `MJ: Tests` or `MJ: Test Suites`.
 *
 * @module @memberjunction/testing-engine
 */

import { randomUUID } from 'node:crypto';
import type {
    DiagnosticBundleData,
    DiagnosticBundleManifest,
} from '@memberjunction/diagnostics';
import type {
    BlockedEvalProposalSummary,
    EvalCohort,
    EvalProposal,
    EvalProposalKind,
    EvalProposalRedactionProof,
    EvalProposalSeverity,
    EvalProposalSourceEvidence,
    OracleDisagreementPayload,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import {
    CreateDefaultRedactionProfile,
    PIIScrubber,
    type RedactionProfile,
} from '../replay/pii-scrubber';
import {
    ComputeProposalDigestSha256,
    DEFAULT_APPROVAL_TTL_MS,
    InMemoryBoundApprovalStore,
    type IBoundApprovalStore,
} from './bound-approval-store';
import {
    BuildProposalCorpus,
    BuildProvenanceRegistry,
    ComputeSha256Hex,
    FilterSignalsAgainstHeldOut,
    IsValidProposalKind,
    ValidateSynthesizedDraftFields,
    VerifyEvidenceClean,
} from './eval-architect-guards';
import {
    AssertNoHeldOutAccess,
    EvaluateHeldOutSafety,
    HeldOutLeakError,
    IsHeldOutTest,
    ProjectVisibleTestsForEvalArchitect,
    type EvalArchitectVisibleSuiteView,
    type SuiteMemberCohortSnapshot,
} from './held-out-split-guard';
import {
    AdaptMjdiagArchive,
    AdaptMjdiagBundleData,
    type AdaptedMjdiagBundle,
    type MjdiagAdapterOptions,
} from './mjdiag-bundle-adapter';

/** Signal describing a failing test or agent run eligible for Eval Architect analysis. */
export interface FailingRunSignal {
    RunId: string;
    TestId?: string;
    Title: string;
    FailureSummary: string;
    InputPayload?: RunTapeValue;
    ErrorMessage?: string;
    Severity?: EvalProposalSeverity;
    Timestamp?: string;
}

/** Signal describing an `oracleDisagreement` flag emitted by A-S3 calibration. */
export interface OracleDisagreementSignal {
    RunId: string;
    /** Optional originating test ID checked against the HeldOut cohort guard. */
    TestId?: string;
    RubricId?: string;
    CriterionKey?: string;
    Disagreement: OracleDisagreementPayload;
    Summary?: string;
    Timestamp?: string;
}

/** Signal describing a losing live production canary run (`origin: 'CanaryLoss'`). */
export interface CanaryLossSignal {
    SplitTestId: string;
    RunId: string;
    /** Optional originating test ID checked against the HeldOut cohort guard. */
    TestId?: string;
    Title: string;
    LossReason: string;
    InputPayload?: RunTapeValue;
    ExpectedBehavior?: string;
    Severity?: EvalProposalSeverity;
    Timestamp?: string;
}

/** `.mjdiag` input accepted either as raw ZIP bytes or pre-parsed `DiagnosticBundleData`. */
export type MjdiagBundleInput =
    | Uint8Array
    | { Data: DiagnosticBundleData; Manifest?: DiagnosticBundleManifest };

/** Draft emitted by an optional pluggable LLM synthesizer before re-scrubbing & held-out gating. */
export interface SynthesizedProposalDraft {
    Kind: EvalProposalKind;
    Title: string;
    Summary: string;
    Rationale: string;
    Severity: EvalProposalSeverity;
    TargetCohort: EvalCohort;
    TargetTestId?: string | null;
    TargetRubricId?: string | null;
    BeforeJson?: string;
    AfterJson?: string;
    ProposedFields?: Record<string, RunTapeValue>;
    Tags?: string[];
    IsGate?: boolean;
    IsAdvisory?: boolean;
    Weight?: number;
    SourceIds?: string[];
}

/** Context handed to a pluggable synthesizer — guaranteed PII-scrubbed and HeldOut-stripped. */
export interface EvalArchitectSynthesizerContext {
    SuiteId: string;
    VisibleSuite: EvalArchitectVisibleSuiteView;
    FailingRuns: FailingRunSignal[];
    MjdiagBundles: AdaptedMjdiagBundle[];
    OracleDisagreements: OracleDisagreementSignal[];
    CanaryLosses: CanaryLossSignal[];
    DraftProposals: EvalProposal[];
}

/** Optional pluggable LLM synthesizer hook (100% model-agnostic; zero hardcoded models). */
export interface IEvalProposalSynthesizer {
    Synthesize(context: EvalArchitectSynthesizerContext): Promise<SynthesizedProposalDraft[]>;
}

/** Input bundle consumed by {@link EvalArchitectOrchestrator.Analyze}. */
export interface EvalArchitectInput {
    SuiteId: string;
    CreatedByUserId: string;
    /** Required suite membership snapshot used for fail-closed HeldOut cohort enforcement. */
    SuiteMembers: readonly SuiteMemberCohortSnapshot[];
    /** Optional explicit test IDs requested for inspection (checked against HeldOut guard). */
    RequestedTestIds?: readonly string[];
    FailingRuns?: readonly FailingRunSignal[];
    MjdiagBundles?: readonly MjdiagBundleInput[];
    OracleDisagreements?: readonly OracleDisagreementSignal[];
    CanaryLosses?: readonly CanaryLossSignal[];
    ApprovalTtlMs?: number;
    NowMs?: number;
    RedactionProfile?: RedactionProfile;
    MjdiagOptions?: MjdiagAdapterOptions;
    /** Explicit allowlist (`[]` = deny-all; `null`/`undefined` = unrestricted). */
    AllowedApproverUserIds?: readonly string[] | null;
    /** Policy forbidding creator from approving/claiming their own proposals (defaults to `true`). */
    BlockSelfApproval?: boolean;
}

/** Result returned by {@link EvalArchitectOrchestrator.Analyze}. */
export interface EvalArchitectRunResult {
    Proposals: EvalProposal[];
    BlockedProposals: BlockedEvalProposalSummary[];
    RejectedBundles: Array<{ Index: number; ErrorCode: string; Message: string }>;
    VisibleSuite: EvalArchitectVisibleSuiteView;
}

const EVAL_PROPOSAL_SCHEMA_VERSION = 1; // Initial EvalProposal JSON schema version
const DEFAULT_CALIBRATION_WEIGHT = 1; // Standard equal weight for drafted calibration cases
const DISAGREEMENT_HIGH_DELTA = 0.4; // Normalized [0, 1] delta classifying disagreement severity as High

function mapFindingSeverity(severity: 'info' | 'warning' | 'critical'): EvalProposalSeverity {
    switch (severity) {
        case 'critical':
            return 'Critical';
        case 'warning':
            return 'High';
        default:
            return 'Medium';
    }
}

function scrubEvidenceSignals(
    input: EvalArchitectInput,
    scrubber: PIIScrubber
): {
    failingRuns: FailingRunSignal[];
    disagreements: OracleDisagreementSignal[];
    canaryLosses: CanaryLossSignal[];
} {
    const failingRuns = (input.FailingRuns ?? []).map((run, idx) => ({
        ...run,
        Title: scrubber.ScrubString(run.Title, `failingRuns[${idx}].title`),
        FailureSummary: scrubber.ScrubString(run.FailureSummary, `failingRuns[${idx}].summary`),
        ErrorMessage: run.ErrorMessage
            ? scrubber.ScrubString(run.ErrorMessage, `failingRuns[${idx}].error`)
            : undefined,
        InputPayload: run.InputPayload !== undefined
            ? scrubber.ScrubJsonValue(run.InputPayload, `failingRuns[${idx}].input`)
            : undefined,
    }));

    const disagreements = (input.OracleDisagreements ?? []).map((d, idx) => ({
        ...d,
        CriterionKey: d.CriterionKey
            ? scrubber.ScrubString(d.CriterionKey, `oracleDisagreements[${idx}].criterionKey`)
            : undefined,
        Summary: d.Summary
            ? scrubber.ScrubString(d.Summary, `oracleDisagreements[${idx}].summary`)
            : undefined,
    }));

    const canaryLosses = (input.CanaryLosses ?? []).map((c, idx) => ({
        ...c,
        Title: scrubber.ScrubString(c.Title, `canaryLosses[${idx}].title`),
        LossReason: scrubber.ScrubString(c.LossReason, `canaryLosses[${idx}].lossReason`),
        ExpectedBehavior: c.ExpectedBehavior
            ? scrubber.ScrubString(c.ExpectedBehavior, `canaryLosses[${idx}].expectedBehavior`)
            : undefined,
        InputPayload: c.InputPayload !== undefined
            ? scrubber.ScrubJsonValue(c.InputPayload, `canaryLosses[${idx}].input`)
            : undefined,
    }));

    return { failingRuns, disagreements, canaryLosses };
}

function buildRedactionProof(
    scrubber: PIIScrubber,
    extraRedactedCount: number,
    extraPaths: readonly string[],
    clean: boolean
): EvalProposalRedactionProof {
    const hits = scrubber.GetHits();
    const mergedPaths = Array.from(new Set([...scrubber.GetRedactedPaths(), ...extraPaths])).sort();
    return {
        ProfileId: scrubber.ProfileId,
        RedactedCount: hits.Total + extraRedactedCount,
        VerifiedClean: clean,
        RedactedPaths: mergedPaths,
    };
}

/**
 * Orchestrates deterministic and optional pluggable-LLM proposal generation with strict
 * `.mjdiag` adapter validation, A-S1 PII scrubbing, held-out cohort enforcement, and atomic
 * `BoundApprovalRequest` persistence.
 */
export class EvalArchitectOrchestrator {
    private readonly store: IBoundApprovalStore;
    private readonly synthesizer?: IEvalProposalSynthesizer;

    constructor(options?: {
        ApprovalStore?: IBoundApprovalStore;
        Synthesizer?: IEvalProposalSynthesizer;
    }) {
        this.store = options?.ApprovalStore ?? new InMemoryBoundApprovalStore();
        this.synthesizer = options?.Synthesizer;
    }

    /** Exposes the underlying approval store for review and atomic claim operations. */
    public get ApprovalStore(): IBoundApprovalStore {
        return this.store;
    }

    /** Runs the full fail-closed Eval Architect proposal pipeline without mutating active tests or suites. */
    public async Analyze(input: EvalArchitectInput): Promise<EvalArchitectRunResult> {
        if (!Array.isArray(input.SuiteMembers)) {
            throw new HeldOutLeakError(
                'EvalArchitect requires SuiteMembers for fail-closed HeldOut cohort enforcement.',
                []
            );
        }
        const members = input.SuiteMembers;
        if (input.RequestedTestIds && input.RequestedTestIds.length > 0) {
            AssertNoHeldOutAccess(input.RequestedTestIds, members);
        }

        const visibleSuite = ProjectVisibleTestsForEvalArchitect(members);
        const nowMs = input.NowMs ?? Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const profile = input.RedactionProfile ?? CreateDefaultRedactionProfile();
        const scrubber = new PIIScrubber(profile);
        const blockedProposals: BlockedEvalProposalSummary[] = [];

        // Stage 1: Adapt and strictly PII-scrub all .mjdiag bundles
        const adaptedBundles: AdaptedMjdiagBundle[] = [];
        const rejectedBundles: Array<{ Index: number; ErrorCode: string; Message: string }> = [];
        for (let i = 0; i < (input.MjdiagBundles ?? []).length; i++) {
            const rawBundle = input.MjdiagBundles![i];
            const adapterOpts: MjdiagAdapterOptions = {
                ...input.MjdiagOptions,
                RedactionProfile: profile,
            };
            const adapted = rawBundle instanceof Uint8Array
                ? await AdaptMjdiagArchive(rawBundle, adapterOpts)
                : AdaptMjdiagBundleData(rawBundle.Data, rawBundle.Manifest, adapterOpts);
            if (adapted.Success) {
                adaptedBundles.push(adapted.Bundle);
            } else {
                rejectedBundles.push({
                    Index: i,
                    ErrorCode: adapted.ErrorCode,
                    Message: adapted.Message,
                });
            }
        }

        // Stage 2: Scrub all non-bundle signals, then drop ANY HeldOut/leaking signal or bundle
        // BEFORE building candidates or synthesizer context.
        const rawFailingRunsToScrub: FailingRunSignal[] = [];
        for (const run of input.FailingRuns ?? []) {
            if (IsHeldOutTest(run.TestId, members)) {
                blockedProposals.push({
                    DraftTitle: 'Blocked HeldOut failing run signal',
                    Kind: 'NewTestCase',
                    SourceIds: [run.RunId],
                    Reasons: ['Signal originates from a HeldOut cohort test.'],
                });
                continue;
            }
            rawFailingRunsToScrub.push(run);
        }
        const rawDisagreementsToScrub: OracleDisagreementSignal[] = [];
        for (const item of input.OracleDisagreements ?? []) {
            if (IsHeldOutTest(item.TestId, members)) {
                blockedProposals.push({
                    DraftTitle: 'Blocked HeldOut oracle disagreement signal',
                    Kind: item.RubricId ? 'RubricAdjustment' : 'CalibrationCase',
                    SourceIds: [item.RunId],
                    Reasons: ['Signal originates from a HeldOut cohort test.'],
                });
                continue;
            }
            rawDisagreementsToScrub.push(item);
        }
        const rawCanaryLossesToScrub: CanaryLossSignal[] = [];
        for (const loss of input.CanaryLosses ?? []) {
            if (IsHeldOutTest(loss.TestId, members)) {
                blockedProposals.push({
                    DraftTitle: 'Blocked HeldOut canary loss signal',
                    Kind: 'NewTestCase',
                    SourceIds: [loss.RunId],
                    Reasons: ['Signal originates from a HeldOut cohort test.'],
                });
                continue;
            }
            rawCanaryLossesToScrub.push(loss);
        }

        const scrubbed = scrubEvidenceSignals(
            {
                ...input,
                FailingRuns: rawFailingRunsToScrub,
                OracleDisagreements: rawDisagreementsToScrub,
                CanaryLosses: rawCanaryLossesToScrub,
            },
            scrubber
        );
        const filtered = FilterSignalsAgainstHeldOut(scrubbed, adaptedBundles, members, blockedProposals);
        const provenanceRegistry = BuildProvenanceRegistry(filtered, nowIso);

        // Stage 3: Build deterministic candidate drafts solely from allowed, scrubbed signals
        const candidates: Array<{
            Kind: EvalProposalKind;
            Title: string;
            Summary: string;
            Rationale: string;
            Severity: EvalProposalSeverity;
            TargetCohort: EvalCohort;
            TargetTestId: string | null;
            TargetRubricId: string | null;
            BeforeJson: string;
            AfterJson: string;
            ProposedFields: Record<string, RunTapeValue>;
            Tags: string[];
            IsGate?: boolean;
            IsAdvisory?: boolean;
            Weight?: number;
            Evidence: EvalProposalSourceEvidence[];
            ExtraRedactedCount: number;
            ExtraRedactedPaths: string[];
            SourceRunId?: string;
        }> = [];

        for (const run of filtered.FailingRuns) {
            const severity = run.Severity ?? 'High';
            const isGate = severity === 'Critical' || severity === 'High';
            const proposedFields: Record<string, RunTapeValue> = {
                name: run.Title,
                sourceRunId: run.RunId,
                failureSummary: run.FailureSummary,
                inputDefinition: run.InputPayload ?? {},
                errorMessage: run.ErrorMessage ?? null,
                isGate,
            };
            candidates.push({
                Kind: 'NewTestCase',
                Title: `Regression test: ${run.Title}`,
                Summary: run.FailureSummary,
                Rationale: 'Synthesized from a failing run to prevent future regressions.',
                Severity: severity,
                TargetCohort: isGate ? 'HeldOut' : 'Active',
                TargetTestId: null,
                TargetRubricId: null,
                BeforeJson: '// No existing test case covers this failing run.',
                AfterJson: JSON.stringify(proposedFields, null, 2),
                ProposedFields: proposedFields,
                Tags: ['eval-architect', 'regression'],
                IsGate: isGate,
                Evidence: [
                    {
                        Origin: 'EvalArchitect',
                        SourceKind: 'FailingRun',
                        SourceId: run.RunId,
                        SourceDigestSha256: ComputeSha256Hex(JSON.stringify(run)),
                        Summary: run.FailureSummary,
                        Timestamp: run.Timestamp ?? nowIso,
                    },
                ],
                ExtraRedactedCount: 0,
                ExtraRedactedPaths: [],
                SourceRunId: run.RunId,
            });
        }

        for (const bundle of filtered.Bundles) {
            const coveredTraceIds = new Set<string>();
            for (const finding of bundle.Findings) {
                for (const tid of finding.RelatedTraceIds) {
                    coveredTraceIds.add(tid);
                }
                const severity = mapFindingSeverity(finding.Severity);
                const proposedFields: Record<string, RunTapeValue> = {
                    name: finding.Title,
                    findingCategory: finding.Category,
                    bundleId: bundle.BundleId,
                    bundleDigestSha256: bundle.BundleDigestSha256,
                    recommendation: finding.Recommendation,
                };
                candidates.push({
                    Kind: finding.Category === 'n_plus_one_sql' || finding.Category === 'slow_sql'
                        ? 'SuiteCohortRecommendation'
                        : 'NewTestCase',
                    Title: `[.mjdiag] ${finding.Title}`,
                    Summary: finding.Summary,
                    Rationale: finding.Recommendation,
                    Severity: severity,
                    TargetCohort: severity === 'Critical' ? 'HeldOut' : 'Active',
                    TargetTestId: null,
                    TargetRubricId: null,
                    BeforeJson: `// Diagnostic finding ${finding.Id} from bundle ${bundle.BundleId}`,
                    AfterJson: JSON.stringify(proposedFields, null, 2),
                    ProposedFields: proposedFields,
                    Tags: ['eval-architect', 'mjdiag', finding.Category],
                    IsGate: severity === 'Critical',
                    Evidence: [
                        {
                            Origin: 'EvalArchitect',
                            SourceKind: 'MjdiagBundle',
                            SourceId: `${bundle.BundleId}:${finding.Id}`,
                            SourceDigestSha256: bundle.BundleDigestSha256,
                            Summary: finding.Summary,
                            Timestamp: bundle.CreatedAt,
                            FindingCategory: finding.Category,
                        },
                    ],
                    ExtraRedactedCount: bundle.RedactionProof.RedactedCount,
                    ExtraRedactedPaths: bundle.RedactionProof.RedactedPaths,
                });
            }

            // Also capture uncovered error trace spans so trace-only .mjdiag bundles yield drafts
            for (const trace of bundle.ErrorTraces) {
                if (!trace.ErrorMessage || coveredTraceIds.has(trace.TraceId)) {
                    continue;
                }
                const proposedFields: Record<string, RunTapeValue> = {
                    name: trace.Name,
                    traceId: trace.TraceId,
                    spanId: trace.SpanId,
                    layer: trace.Layer,
                    errorMessage: trace.ErrorMessage,
                    bundleId: bundle.BundleId,
                    bundleDigestSha256: bundle.BundleDigestSha256,
                };
                candidates.push({
                    Kind: 'NewTestCase',
                    Title: `[.mjdiag] Error trace: ${trace.Name}`,
                    Summary: trace.ErrorMessage,
                    Rationale: `Reproduces failing ${trace.Layer} span observed in .mjdiag bundle ${bundle.BundleId}.`,
                    Severity: 'High',
                    TargetCohort: 'Active',
                    TargetTestId: null,
                    TargetRubricId: null,
                    BeforeJson: `// Uncovered error span ${trace.SpanId} in bundle ${bundle.BundleId}`,
                    AfterJson: JSON.stringify(proposedFields, null, 2),
                    ProposedFields: proposedFields,
                    Tags: ['eval-architect', 'mjdiag', 'trace-error'],
                    IsGate: true,
                    Evidence: [
                        {
                            Origin: 'EvalArchitect',
                            SourceKind: 'MjdiagBundle',
                            SourceId: `${bundle.BundleId}:${trace.SpanId}`,
                            SourceDigestSha256: bundle.BundleDigestSha256,
                            Summary: trace.ErrorMessage,
                            Timestamp: bundle.CreatedAt,
                        },
                    ],
                    ExtraRedactedCount: bundle.RedactionProof.RedactedCount,
                    ExtraRedactedPaths: bundle.RedactionProof.RedactedPaths,
                });
            }
        }

        for (const item of filtered.Disagreements) {
            const delta = Math.abs(item.Disagreement.delta ?? 0);
            const severity: EvalProposalSeverity = delta >= DISAGREEMENT_HIGH_DELTA ? 'High' : 'Medium';
            const kind: EvalProposalKind = item.RubricId ? 'RubricAdjustment' : 'CalibrationCase';
            const proposedFields: Record<string, RunTapeValue> = {
                runId: item.RunId,
                criterionKey: item.CriterionKey ?? null,
                decisionScore: item.Disagreement.decisionScore ?? null,
                llmJudgeScore: item.Disagreement.llmJudgeScore ?? null,
                delta,
            };
            candidates.push({
                Kind: kind,
                Title: kind === 'RubricAdjustment'
                    ? `Rubric calibration: ${item.CriterionKey ?? item.RunId}`
                    : `Calibration case: ${item.RunId}`,
                Summary: item.Summary ?? `Judge disagreement detected (delta ${delta.toFixed(2)}).`,
                Rationale: 'DecisionJudge and reference LLMJudge diverged beyond calibration threshold.',
                Severity: severity,
                TargetCohort: 'Calibration',
                TargetTestId: null,
                TargetRubricId: item.RubricId ?? null,
                BeforeJson: JSON.stringify({
                    decisionScore: item.Disagreement.decisionScore ?? null,
                    llmJudgeScore: item.Disagreement.llmJudgeScore ?? null,
                }, null, 2),
                AfterJson: JSON.stringify(proposedFields, null, 2),
                ProposedFields: proposedFields,
                Tags: ['eval-architect', 'calibration', 'oracle-disagreement'],
                Weight: DEFAULT_CALIBRATION_WEIGHT,
                Evidence: [
                    {
                        Origin: 'EvalArchitect',
                        SourceKind: 'OracleDisagreement',
                        SourceId: item.RunId,
                        SourceDigestSha256: ComputeSha256Hex(JSON.stringify(item)),
                        Summary: item.Summary ?? `Delta ${delta.toFixed(2)}`,
                        Timestamp: item.Timestamp ?? nowIso,
                    },
                ],
                ExtraRedactedCount: 0,
                ExtraRedactedPaths: [],
                SourceRunId: item.RunId,
            });
        }

        for (const loss of filtered.CanaryLosses) {
            const severity = loss.Severity ?? 'High';
            const proposedFields: Record<string, RunTapeValue> = {
                name: loss.Title,
                splitTestId: loss.SplitTestId,
                sourceRunId: loss.RunId,
                lossReason: loss.LossReason,
                inputDefinition: loss.InputPayload ?? {},
                expectedBehavior: loss.ExpectedBehavior ?? null,
                origin: 'CanaryLoss',
            };
            candidates.push({
                Kind: 'NewTestCase',
                Title: `[Canary] ${loss.Title}`,
                Summary: loss.LossReason,
                Rationale: 'Promoted draft from a losing live canary run for offline regression gating.',
                Severity: severity,
                TargetCohort: 'HeldOut',
                TargetTestId: null,
                TargetRubricId: null,
                BeforeJson: `// Live canary ${loss.SplitTestId} observation ${loss.RunId}`,
                AfterJson: JSON.stringify(proposedFields, null, 2),
                ProposedFields: proposedFields,
                Tags: ['eval-architect', 'canary-loss', 'regression'],
                IsGate: true,
                Evidence: [
                    {
                        Origin: 'CanaryLoss',
                        SourceKind: 'CanaryLoss',
                        SourceId: loss.RunId,
                        SourceDigestSha256: ComputeSha256Hex(JSON.stringify(loss)),
                        Summary: loss.LossReason,
                        Timestamp: loss.Timestamp ?? nowIso,
                    },
                ],
                ExtraRedactedCount: 0,
                ExtraRedactedPaths: [],
                SourceRunId: loss.RunId,
            });
        }

        // Stage 4: Optional pluggable LLM synthesizer (output is ALWAYS validated, re-scrubbed & held-out checked)
        if (this.synthesizer) {
            const draftPreview: EvalProposal[] = candidates.map((c) => {
                const payload = {
                    BeforeJson: c.BeforeJson,
                    AfterJson: c.AfterJson,
                    ProposedFields: c.ProposedFields,
                    Tags: c.Tags,
                    IsGate: c.IsGate,
                    IsAdvisory: c.IsAdvisory,
                    Weight: c.Weight,
                };
                const targetScope = {
                    SuiteId: input.SuiteId,
                    TestId: c.TargetTestId,
                    RubricId: c.TargetRubricId,
                    TargetCohort: c.TargetCohort,
                };
                const sourceAttribution = { Origin: 'EvalArchitect' as const, SourceRunId: c.SourceRunId };
                return {
                    Id: randomUUID(),
                    SchemaVersion: EVAL_PROPOSAL_SCHEMA_VERSION,
                    Kind: c.Kind,
                    Title: c.Title,
                    Summary: c.Summary,
                    Rationale: c.Rationale,
                    Severity: c.Severity,
                    Status: 'Pending',
                    CreatedAt: nowIso,
                    CreatedByUserId: input.CreatedByUserId,
                    TargetScope: targetScope,
                    SourceAttribution: sourceAttribution,
                    Evidence: c.Evidence,
                    Payload: payload,
                    PayloadDigestSha256: ComputeProposalDigestSha256({
                        Kind: c.Kind,
                        TargetScope: targetScope,
                        Payload: payload,
                        SourceAttribution: sourceAttribution,
                        VerifiedClean: true,
                    }),
                    RedactionProof: buildRedactionProof(scrubber, c.ExtraRedactedCount, c.ExtraRedactedPaths, true),
                    HeldOutSafety: {
                        CohortAccessChecked: true,
                        HeldOutReadBlocked: true,
                        OverfitRiskDetected: false,
                        Reasons: [],
                        CheckedCohortCounts: visibleSuite.Counts,
                    },
                };
            });

            const synthesized = await this.synthesizer.Synthesize({
                SuiteId: input.SuiteId,
                VisibleSuite: visibleSuite,
                FailingRuns: filtered.FailingRuns,
                MjdiagBundles: filtered.Bundles,
                OracleDisagreements: filtered.Disagreements,
                CanaryLosses: filtered.CanaryLosses,
                DraftProposals: draftPreview,
            });

            for (let idx = 0; idx < synthesized.length; idx++) {
                const draft = synthesized[idx];
                const scrubbedTitle = scrubber.ScrubString(draft.Title, `synthesized[${idx}].title`);
                const fieldErrors = ValidateSynthesizedDraftFields(draft);
                const resolvedEvidence: EvalProposalSourceEvidence[] = [];
                const unknownSourceIds: string[] = [];

                if (draft.SourceIds !== undefined) {
                    if (!Array.isArray(draft.SourceIds)) {
                        fieldErrors.push('Invalid proposal SourceIds; must be an array of strings.');
                    } else {
                        for (let sIdx = 0; sIdx < draft.SourceIds.length; sIdx++) {
                            const rawId = draft.SourceIds[sIdx];
                            if (typeof rawId !== 'string') {
                                fieldErrors.push(`Invalid SourceIds[${sIdx}]; must be a string.`);
                                continue;
                            }
                            const matched = provenanceRegistry.get(rawId);
                            if (!matched) {
                                unknownSourceIds.push(scrubber.ScrubString(rawId, `synthesized[${idx}].sourceIds[${sIdx}]`));
                            } else {
                                resolvedEvidence.push({ ...matched });
                            }
                        }
                    }
                }

                if (unknownSourceIds.length > 0) {
                    fieldErrors.push(`Synthesized draft references ${unknownSourceIds.length} unknown or blocked SourceId(s).`);
                }

                if (fieldErrors.length > 0) {
                    const safeKind = IsValidProposalKind(draft.Kind) ? draft.Kind : 'NewTestCase';
                    blockedProposals.push({
                        DraftTitle: scrubbedTitle,
                        Kind: safeKind,
                        SourceIds: resolvedEvidence.map((e) => e.SourceId),
                        Reasons: fieldErrors,
                    });
                    continue;
                }

                const scrubbedSummary = scrubber.ScrubString(draft.Summary, `synthesized[${idx}].summary`);
                const scrubbedRationale = scrubber.ScrubString(draft.Rationale, `synthesized[${idx}].rationale`);
                const scrubbedBefore = scrubber.ScrubString(draft.BeforeJson ?? '', `synthesized[${idx}].beforeJson`);
                const scrubbedAfter = scrubber.ScrubString(draft.AfterJson ?? '', `synthesized[${idx}].afterJson`);
                const scrubbedFields = scrubber.ScrubJsonValue(
                    draft.ProposedFields ?? {},
                    `synthesized[${idx}].proposedFields`
                ) as Record<string, RunTapeValue>;
                const scrubbedTags = (draft.Tags ?? ['eval-architect']).map((t, tIdx) =>
                    scrubber.ScrubString(t, `synthesized[${idx}].tags[${tIdx}]`)
                );

                candidates.push({
                    Kind: draft.Kind,
                    Title: scrubbedTitle,
                    Summary: scrubbedSummary,
                    Rationale: scrubbedRationale,
                    Severity: draft.Severity,
                    TargetCohort: draft.TargetCohort,
                    TargetTestId: draft.TargetTestId ?? null,
                    TargetRubricId: draft.TargetRubricId ?? null,
                    BeforeJson: scrubbedBefore,
                    AfterJson: scrubbedAfter,
                    ProposedFields: scrubbedFields,
                    Tags: scrubbedTags,
                    IsGate: draft.IsGate,
                    IsAdvisory: draft.IsAdvisory,
                    Weight: draft.Weight,
                    Evidence: resolvedEvidence,
                    ExtraRedactedCount: 0,
                    ExtraRedactedPaths: [],
                });
            }
        }

        // Stage 5 & 6: Final PII verify, held-out leakage gate, and atomic BoundApprovalRequest wrapping
        const proposals: EvalProposal[] = [];

        for (const candidate of candidates) {
            const payload = {
                BeforeJson: candidate.BeforeJson,
                AfterJson: candidate.AfterJson,
                ProposedFields: candidate.ProposedFields,
                Tags: candidate.Tags,
                IsGate: candidate.IsGate,
                IsAdvisory: candidate.IsAdvisory,
                Weight: candidate.Weight,
            };

            const isClean =
                scrubber.VerifyClean(candidate.Title) &&
                scrubber.VerifyClean(candidate.Summary) &&
                scrubber.VerifyClean(candidate.Rationale) &&
                scrubber.VerifyClean(candidate.BeforeJson) &&
                scrubber.VerifyClean(candidate.AfterJson) &&
                scrubber.VerifyClean(candidate.ProposedFields) &&
                VerifyEvidenceClean(scrubber, candidate.Evidence);

            const redactionProof = buildRedactionProof(
                scrubber,
                candidate.ExtraRedactedCount,
                candidate.ExtraRedactedPaths,
                isClean
            );

            const corpus = BuildProposalCorpus(candidate);
            const heldOutSafety = EvaluateHeldOutSafety(corpus, candidate.TargetTestId, members);

            if (!isClean || heldOutSafety.OverfitRiskDetected) {
                const reasons: string[] = [];
                if (!isClean) {
                    reasons.push('Proposal failed post-scrub PII verification.');
                }
                reasons.push(...heldOutSafety.Reasons);
                blockedProposals.push({
                    DraftTitle: candidate.Title,
                    Kind: candidate.Kind,
                    SourceIds: candidate.Evidence.map((e) => e.SourceId),
                    Reasons: reasons,
                });
                continue;
            }

            const targetScope = {
                SuiteId: input.SuiteId,
                TestId: candidate.TargetTestId,
                RubricId: candidate.TargetRubricId,
                TargetCohort: candidate.TargetCohort,
            };
            const sourceAttribution = {
                Origin: 'EvalArchitect' as const,
                SourceRunId: candidate.SourceRunId,
            };

            const draftProposal: EvalProposal = {
                Id: randomUUID(),
                SchemaVersion: EVAL_PROPOSAL_SCHEMA_VERSION,
                Kind: candidate.Kind,
                Title: candidate.Title,
                Summary: candidate.Summary,
                Rationale: candidate.Rationale,
                Severity: candidate.Severity,
                Status: 'Pending',
                CreatedAt: nowIso,
                CreatedByUserId: input.CreatedByUserId,
                TargetScope: targetScope,
                SourceAttribution: sourceAttribution,
                Evidence: candidate.Evidence,
                Payload: payload,
                PayloadDigestSha256: ComputeProposalDigestSha256({
                    Kind: candidate.Kind,
                    TargetScope: targetScope,
                    Payload: payload,
                    SourceAttribution: sourceAttribution,
                    VerifiedClean: true,
                }),
                RedactionProof: redactionProof,
                HeldOutSafety: heldOutSafety,
            };

            const bound = await this.store.SaveProposalWithApproval(draftProposal, {
                CreatedByUserId: input.CreatedByUserId,
                TtlMs: input.ApprovalTtlMs ?? DEFAULT_APPROVAL_TTL_MS,
                NowMs: nowMs,
                AllowedApproverUserIds: input.AllowedApproverUserIds,
                BlockSelfApproval: input.BlockSelfApproval,
            });
            proposals.push(bound);
        }

        return {
            Proposals: proposals,
            BlockedProposals: blockedProposals,
            RejectedBundles: rejectedBundles,
            VisibleSuite: visibleSuite,
        };
    }
}
