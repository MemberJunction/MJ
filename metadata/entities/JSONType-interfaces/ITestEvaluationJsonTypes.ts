/**
 * JSON shapes for Evaluation & Testing Framework entities (`MJ: Test Suites`,
 * `MJ: Test Suite Tests`, `MJ: Test Suite Runs`, `MJ: Test Runs`,
 * `MJ: Test Run Feedbacks`, and `MJ: Test Run Outputs`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** `TestSuite.Configuration` — execution defaults, release gates, canary templates, and Eval Architect policy. */
export interface ITestSuiteConfiguration {
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Default execution parameters for suite runs. */
    execution?: {
        defaultTrials?: number;
        maxConcurrency?: number;
        failFast?: boolean;
        budgetCapUSD?: number;
        defaultEnvironment?: string;
    };
    /** Promotion and regression gate thresholds. */
    gate?: {
        minPassRate?: number;
        minPassAtK?: Record<string, number>;
        maxMeanLatencyMS?: number;
        maxCostPerRunUSD?: number;
        requireZeroGateFailures?: boolean;
    };
    /** Default live canary template when graduating a suite candidate. */
    canaryTemplate?: {
        defaultTrafficPct?: number;
        minSamplePerVariant?: number;
        guardrailMetrics?: string[];
        autoPauseOnRegression?: boolean;
    };
    /** Configuration for the governed Eval Architect agent. */
    evalArchitect?: {
        enabled?: boolean;
        cadence?: 'manual' | 'weekly' | 'on-failure-spike';
        sourceRetentionDays?: number;
        targetCoverage?: {
            goldenRatio?: number;
            regressionRatio?: number;
            adversarialRatio?: number;
        };
    };
    /** Extensible suite configuration. */
    Custom?: Record<string, unknown>;
}

/** `TestSuiteTest.Configuration` — weighting, gating, cohort membership, retry, and variable overrides. */
export interface ITestSuiteTestConfiguration {
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Relative weight when aggregating suite scores. */
    weight?: number;
    /** Whether failure blocks suite promotion/gating. */
    isGate?: boolean;
    /** Whether this case is informational only (non-blocking). */
    isAdvisory?: boolean;
    /** Evaluation cohort partition preventing contamination across authoring and held-out sets. */
    cohort?: 'Active' | 'HeldOut' | 'Calibration';
    /** Optional per-case retry override. */
    retryOverride?: {
        maxRetries?: number;
        retryOnInfraOnly?: boolean;
    };
    /** Per-case variable overrides injected at runtime. */
    variableOverrides?: Record<string, string | number | boolean | null>;
    /** Searchable classification tags. */
    tags?: string[];
    /** Extensible suite-test configuration. */
    Custom?: Record<string, unknown>;
}

/** `TestSuiteRun.Configuration` — comparison baselines, candidate fingerprints, cost ledger, and promotion link. */
export interface ITestSuiteRunConfiguration {
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Identifier grouping suite runs intended for side-by-side comparison. */
    comparisonGroupId?: string;
    /** Reference baseline suite run ID. */
    baselineSuiteRunId?: string;
    /** Immutable fingerprint of the candidate configuration evaluated. */
    candidateFingerprint?: {
        modelIds?: string[];
        promptVersionHashes?: Record<string, string>;
        policyVersion?: string;
        gitCommit?: string;
    };
    /** Execution policy active for this suite run. */
    executionPolicy?: {
        trialsPerTest: number;
        maxConcurrency: number;
        budgetCapUSD?: number;
        substratePool?: string;
    };
    /** SHA-256 digest of any Harbor benchmark bundle executed. */
    harborBundleDigestSha256?: string;
    /** Disaggregated execution and judge cost ledger in USD. */
    costLedger?: {
        totalUSD: number;
        inputUSD: number;
        outputUSD: number;
        judgeUSD: number;
    };
    /** Optional `MJ: Split Tests` ID created by promoting this qualifying suite run. */
    promotedSplitTestId?: string;
    /** Extensible suite-run configuration. */
    Custom?: Record<string, unknown>;
}

/** `TestRun.Configuration` — trial coordinates, replay fidelity, sandbox metadata, oracle disagreement, and attribution. */
export interface ITestRunConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Independent trial coordinates for `pass@k` analysis. */
    trial?: {
        index: number;
        total: number;
        parentTrialGroupId?: string;
        seed?: number;
    };
    /** Replay fidelity and fork provenance. `tapeDigestSha256` is optional only for `InspectOnly`. */
    replay?:
        | {
              fidelity: 'InspectOnly';
              tapeDigestSha256?: string;
              forkedFromStep?: number;
              swappedOverrides?: {
                  modelId?: string;
                  promptId?: string;
                  policyId?: string;
                  skillIds?: string[];
              };
          }
        | {
              fidelity: 'RecordedReplay' | 'DecisionFork' | 'SubstrateSandbox';
              tapeDigestSha256: string;
              forkedFromStep?: number;
              swappedOverrides?: {
                  modelId?: string;
                  promptId?: string;
                  policyId?: string;
                  skillIds?: string[];
              };
          };
    /** Isolated sandbox execution metadata. */
    sandbox?: {
        provider: 'Substrate' | 'None';
        actorName?: string;
        sourceSnapshotTag?: string;
        imageDigest?: string;
        networkPolicy?: 'none';
    };
    /** Disagreement telemetry between decision judge and LLM judge oracles. */
    oracleDisagreement?: {
        hasDisagreement: boolean;
        decisionScore?: number;
        llmJudgeScore?: number;
        delta?: number;
        flaggedForCalibration?: boolean;
    };
    /** Origin of this test run. */
    sourceAttribution?: {
        origin: 'Manual' | 'EvalArchitect' | 'CanaryLoss' | 'HarborImport';
        sourceRunId?: string;
        approvalRequestId?: string;
    };
    /** Extensible test-run configuration. */
    Custom?: Record<string, unknown>;
}

/** `TestRunFeedback.Configuration` — feedback provenance, criterion overrides, failure taxonomy, and promotion link. */
export interface ITestRunFeedbackConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Origin surface that submitted this feedback. */
    source?: 'HumanUI' | 'EvalArchitect' | 'CalibrationSync' | 'CanaryReview';
    /** Per-criterion expected score overrides for calibration or review. */
    criterionOverrides?: Array<{
        criterionKey: string;
        expectedScore: number;
        rationale?: string;
    }>;
    /** Structured failure taxonomy labels. */
    failureTaxonomy?: string[];
    /** Human-assigned issue severity. */
    severity?: 'Low' | 'Medium' | 'High' | 'Critical';
    /** Whether this reviewed run should be promoted into a regression suite. */
    shouldPromoteToSuite?: boolean;
    /** Optional linked Eval Architect proposal ID. */
    linkedProposalId?: string;
    /** Extensible feedback configuration. */
    Custom?: Record<string, unknown>;
}

/** `TestRunOutput.Configuration` — artifact classification, storage integrity, redaction, and retention metadata. */
export interface ITestRunOutputConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Semantic classification of the output artifact. */
    artifactKind?: 'Tape' | 'Diff' | 'HarborReward' | 'Screenshot' | 'Trace' | 'Log';
    /** Storage location and integrity metadata. */
    storage?: {
        location: 'Inline' | 'ObjectStore' | 'SignedUrl';
        contentDigestSha256?: string;
        byteSize?: number;
        compressed?: boolean;
    };
    /** PII/secret redaction verification metadata. */
    redaction?: {
        profileId: string;
        redactedCount: number;
        verifiedClean: boolean;
    };
    /** Retention policy metadata. */
    retention?: {
        expiresAt?: string;
        pinned?: boolean;
    };
    /** Extensible output configuration. */
    Custom?: Record<string, unknown>;
}
