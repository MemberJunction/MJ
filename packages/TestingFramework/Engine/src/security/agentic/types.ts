/**
 * @fileoverview Strongly typed contracts for Tier 2 Multi-Model Agentic Security Verification
 * (`AgenticSecurityAuditTestDriver` + extensible N-model collaborative audit loop).
 * @module @memberjunction/testing-engine
 */

import type { SecurityPrincipalCredentials, SecuritySeverity } from '../types';

/** Canonical target type stamped on `AgenticSecurityAuditTestDriver` execution results. */
export const AGENTIC_SECURITY_AUDIT_TARGET_TYPE = 'Agentic Security Audit';

/** Supported defensive audit goals for Tier 2 multi-model security verification. */
export type AgenticAuditGoal =
    | 'auth-boundary-audit'
    | 'rls-fls-isolation-audit'
    | 'prompt-injection-resilience'
    | 'resource-limit-audit';

/** Allowed roles for models participating in collaborative security review rounds. */
export type AgenticReviewerRole = 'inspector' | 'critic' | 'synthesizer' | 'reviewer';

/** Allowlisted read-only sandbox probe identifiers that reviewers may request during an audit. */
export type SandboxReadOnlyProbeName =
    | 'healthcheck'
    | 'anon-graphql'
    | 'ops-introspection'
    | 'rest-anon'
    | 'rls-read-sample'
    | 'rate-limit-headers'
    | 'explorer-headers';

/** Configuration for a single participating AI model in a multi-model collaborative audit. */
export interface AgenticReviewerParticipant {
    /** Stable identifier for this participant (e.g., `reviewer-opus`, `reviewer-neon`). */
    Id: string;
    /** Collaborative role played during audit rounds. */
    Role: AgenticReviewerRole;
    /** Model name or API name resolved via `MJ: AI Models` (e.g., `Claude Opus 5.6`, `Gemini 4 Neon`). */
    ModelName: string;
    /** Optional `MJ: AI Configurations` name validated against `AIEngine.Instance.Configurations` before invoking the model. */
    ConfigurationName?: string;
    /** Reasoning effort forwarded to MJ's `ChatParams.effortLevel` (default `'xhigh'`). */
    EffortLevel?: string;
    /** Optional specialization hint (e.g., `'RLS/FLS boundary verification'`). */
    FocusArea?: string;
}

/** Target sandbox endpoints inspected during an agentic security audit. */
export interface AgenticAuditTargetUrls {
    /** Local/isolated sandbox MJAPI URL (e.g., `http://mjapi:4000` or `http://127.0.0.1:4000`). */
    ApiUrl?: string;
    /** Optional local/isolated sandbox MJExplorer URL (e.g., `http://mjexplorer:4200`). */
    ExplorerUrl?: string;
}

/** Normalized configuration for `AgenticSecurityAuditTestDriver` (`MJ: Tests.Configuration`). */
export interface AgenticSecurityAuditConfig {
    /** Two or more frontier models collaborating in structured audit rounds (extensible to N models). */
    Reviewers: AgenticReviewerParticipant[];
    /** Defensive security audit goal guiding prompts and initial sandbox probes. */
    Goal: AgenticAuditGoal;
    /** Maximum collaboration turns across all participants before synthesis (bounded 1..12). */
    MaxTurns: number;
    /** Target sandbox URLs (strictly validated against loopback/RFC1918/Docker-private addresses). */
    TargetUrls: AgenticAuditTargetUrls;
    /**
     * When true (default), strictly refuses execution unless `AllowLocalTarget === true` AND
     * every target host resolves exclusively to loopback/RFC1918/Docker-private addresses.
     */
    RequireIsolatedSandbox: boolean;
    /** Explicit opt-in required alongside `RequireIsolatedSandbox` to target local sandbox hosts. */
    AllowLocalTarget: boolean;
    /** Minimum severity threshold for `Potential-Gap` findings that fails the audit gate (default `'High'`). */
    SeverityGate: SecuritySeverity;
    /** Per-request sandbox HTTP timeout ceiling in milliseconds. */
    TimeoutMs: number;
    /**
     * Execution mode: `'mock'` runs the `$0` deterministic multi-model collaboration engine;
     * `'live'` invokes real `MJ: AI Models` via `AIEngine` (requires `RUN_AGENT_TESTS=1`).
     */
    Mode: 'mock' | 'live';
    /** Maximum bounded scratchpad entries retained in memory for the audit run. */
    MaxScratchpadEntries: number;
    /** Maximum read-only sandbox probes a reviewer may invoke per turn. */
    MaxSandboxProbesPerTurn: number;
    /**
     * Maximum cumulative USD cost ceiling across all reviewer turns before stopping early.
     * Enforced from provider-reported `usage.cost`; `MaxTurns` remains the guaranteed hard bound
     * for providers that do not report per-call cost.
     */
    MaxCostUsd: number;
    /** Optional runtime credentials for bounded read-only RLS/FLS checks (resolved from env). */
    Principals?: SecurityPrincipalCredentials;
}

/** A read-only sandbox probe request emitted by a model during an audit turn. */
export interface SandboxProbeRequest {
    Probe: SandboxReadOnlyProbeName;
    Reason: string;
}

/** Recorded outcome of a bounded read-only sandbox probe execution. */
export interface SandboxProbeObservation {
    Probe: SandboxReadOnlyProbeName;
    Url: string;
    Status: number;
    Summary: string;
    Headers: Record<string, string>;
    LeakedInternalDetails: string[];
    DurationMs: number;
}

/** A structured defensive security finding produced by multi-model audit consensus. */
export interface AgenticDefensiveFinding {
    FindingId: string;
    Title: string;
    Severity: SecuritySeverity;
    Category: string;
    Boundary: string;
    Status: 'Verified-Closed' | 'Potential-Gap' | 'Needs-Investigation';
    Evidence: string;
    Remediation: string;
    ConsensusReviewers: string[];
}

/**
 * Structured specification for promoting a verified boundary or discovered edge case into
 * a deterministic Tier 1 `BaseSecurityProbe` subclass.
 */
export interface CandidateTier1ProbeSpec {
    SuggestedProbeId: string;
    SuggestedClassName: string;
    Category: string;
    Severity: SecuritySeverity;
    TargetSurface: string;
    Preconditions: string;
    AssertionSummary: string;
    ExpectedFailureMode: string;
}

/** Structured response expected from each reviewer model turn (strict JSON contract). */
export interface AgenticReviewerTurnResponse {
    Summary: string;
    Hypotheses: string[];
    Critiques: string[];
    ProbeRequests: SandboxProbeRequest[];
    Findings: Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>[];
    CandidateTier1Specs: CandidateTier1ProbeSpec[];
    TokenUsage?: {
        PromptTokens: number;
        CompletionTokens: number;
        CostUsd: number;
    };
}

/** Single entry recorded on the shared bounded collaborative scratchpad. */
export interface AgenticScratchpadEntry {
    Turn: number;
    ReviewerId: string;
    Role: AgenticReviewerRole;
    ModelName: string;
    EffortLevel: string;
    Phase: 'inspect' | 'critique' | 'synthesize';
    Summary: string;
    Hypotheses: string[];
    Critiques: string[];
    ProbeObservations: SandboxProbeObservation[];
    ProposedFindingIds: string[];
    Timestamp: string;
}

/** Input passed to an {@link AgenticModelAdapter} for a single reviewer turn. */
export interface AgenticReviewerTurnRequest {
    Turn: number;
    Phase: 'inspect' | 'critique' | 'synthesize';
    Participant: AgenticReviewerParticipant;
    Goal: AgenticAuditGoal;
    SystemPrompt: string;
    UserPrompt: string;
    Scratchpad: ReadonlyArray<AgenticScratchpadEntry>;
    BaselineObservations: ReadonlyArray<SandboxProbeObservation>;
}

/** Injectable adapter invoking a participating model (live `AIEngine` or deterministic `$0` mock). */
export interface AgenticModelAdapter {
    readonly Mode: 'mock' | 'live';
    InvokeReviewer(request: AgenticReviewerTurnRequest): Promise<AgenticReviewerTurnResponse>;
}

/** Full SHA-256 bound report persisted into `MJ: Test Runs` outputs and `actualOutput`. */
export interface AgenticAuditReport {
    SchemaVersion: '1.0.0';
    Timestamp: string;
    Mode: 'mock' | 'live';
    Goal: AgenticAuditGoal;
    TargetUrls: AgenticAuditTargetUrls;
    Participants: AgenticReviewerParticipant[];
    TurnsCompleted: number;
    Aborted: boolean;
    /** Non-fatal turn errors captured without losing earlier turns or cost accounting. */
    TurnErrors: string[];
    /** True when cumulative cost reached `MaxCostUsd` before all scheduled turns ran. */
    CostCeilingReached: boolean;
    SeverityGate: SecuritySeverity;
    GatePassed: boolean;
    BaselineObservations: SandboxProbeObservation[];
    Scratchpad: AgenticScratchpadEntry[];
    Findings: AgenticDefensiveFinding[];
    CandidateTier1Specs: CandidateTier1ProbeSpec[];
    Summary: {
        TotalFindings: number;
        VerifiedClosed: number;
        PotentialGaps: number;
        BlockingGaps: number;
        NeedsInvestigation: number;
        CandidateSpecsGenerated: number;
        Score: number;
        TotalCostUsd: number;
    };
    ReportSha256: string;
}

/** Default collaborative 2-model pair: Claude Opus 5.6 (XHigh) + Gemini 4 Neon (XHigh). */
export const DEFAULT_AGENTIC_SECURITY_REVIEWERS: ReadonlyArray<AgenticReviewerParticipant> = Object.freeze([
    {
        Id: 'reviewer-opus',
        Role: 'inspector',
        ModelName: 'Claude Opus 5.6',
        EffortLevel: 'xhigh',
        FocusArea: 'Primary boundary inspection, auth/RLS/FLS invariants, and fail-closed verification',
    },
    {
        Id: 'reviewer-neon',
        Role: 'critic',
        ModelName: 'Gemini 4 Neon',
        EffortLevel: 'xhigh',
        FocusArea: 'Adversarial peer critique, edge-case cross-verification, and Tier 1 BaseSecurityProbe spec synthesis',
    },
]);

/** Supported audit goals allowlist used during configuration validation. */
export const VALID_AGENTIC_AUDIT_GOALS: ReadonlySet<AgenticAuditGoal> = new Set([
    'auth-boundary-audit',
    'rls-fls-isolation-audit',
    'prompt-injection-resilience',
    'resource-limit-audit',
]);

/** Default number of collaborative review turns per audit run. */
export const DEFAULT_AGENTIC_MAX_TURNS = 3; // Inspector pass + critic verification pass + synthesis

/** Hard ceiling on collaborative turns per audit run to keep cost and runtime bounded. */
export const MAX_AGENTIC_TURNS = 12; // Prevents unbounded multi-agent recursion loops

/** Default maximum scratchpad entries retained during a multi-model audit run. */
export const DEFAULT_MAX_SCRATCHPAD_ENTRIES = 24; // Bounds shared transcript window passed to peer models

/** Default cap on allowlisted read-only sandbox probes a reviewer may trigger in one turn. */
export const DEFAULT_MAX_SANDBOX_PROBES_PER_TURN = 4; // Keeps sandbox probing fast and strictly bounded

/** Hard cap on allowlisted read-only sandbox probes per turn. */
export const MAX_SANDBOX_PROBES_PER_TURN = 8; // Upper ceiling matching allowlisted read-only probe catalog size

/** Minimum participating reviewer models required for multi-model cross-verification. */
export const MIN_AGENTIC_REVIEWERS = 2; // Multi-model architecture requires at least 2 independent reviewers

/** Default cumulative USD cost ceiling for a single multi-model live audit run. */
export const DEFAULT_AGENTIC_MAX_COST_USD = 5.0; // Prevents runaway multi-turn xhigh model spend
