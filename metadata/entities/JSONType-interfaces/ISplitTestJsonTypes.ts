/**
 * JSON shapes for Core Split Tests (`MJ: Split Test Groups`, `MJ: Split Tests`,
 * `MJ: Split Test Variants`, and `MJ: Split Test Goals`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** `SplitTestGroup.Configuration` — cross-channel carryover token settings and fallback policies. */
export interface ISplitTestGroupConfiguration {
    /** Lifetime in hours of HMAC-signed `?mj_stg=` cross-channel carryover tokens. */
    CarryoverTokenTTLHours?: number;
    /** Behavior when a carried-over VariantKey does not exist on a downstream test. */
    MissingVariantFallback?: 'control' | 'reassign' | 'none';
    /** Extensible split test group settings. */
    Custom?: Record<string, unknown>;
}

/** `SplitTest.AudienceSourceJSON` — persisted AudienceSource definition for pre-partitioned tests. */
export interface ISplitTestAudienceSource {
    /** Source kind matching Core AudienceResolver. */
    Kind: 'list' | 'view' | 'adhoc';
    /** Target entity name (for example MJ: Users or MJ_BizApps_Common: People). */
    EntityName: string;
    /** `MJ: Lists` ID when Kind is list. */
    ListID?: string;
    /** `MJ: User Views` ID when Kind is view. */
    ViewID?: string;
    /** Optional extra SQL filter when Kind is adhoc or view. */
    ExtraFilter?: string;
    /** Explicit record IDs when Kind is adhoc. */
    RecordIDs?: string[];
}

/** `SplitTest.Configuration` — bandit tuning, burn-in, predictive model links, and test controls. */
export interface ISplitTestConfiguration {
    /** Minimum traffic weight floor (0..1) retained per active arm during bandit exploration. */
    BanditMinWeightFloor?: number;
    /** Snapshot recomputation cadence in minutes. */
    SnapshotIntervalMinutes?: number;
    /** Optional `MJ: ML Models` ID used to pre-score variants in Predictive Studio. */
    PredictiveModelID?: string;
    /** Optional deterministic hash salt overriding default Slug-based hashing. */
    HashSalt?: string;
    /** Whether to automatically promote a winner once ConfidenceThreshold and MinSampleSizePerVariant are met. */
    AutoPromoteWinner?: boolean;
    /** Whether to automatically trigger kill-switch when any Guardrail goal breaches GuardrailKillThreshold. */
    AutoKillOnGuardrailBreach?: boolean;
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Optional live production AI canary experiment configuration. */
    aiExperiment?: {
        targetType: 'Prompt' | 'Agent';
        targetId: string;
        eligibilitySuiteRunId: string;
        baselineModelId?: string;
        challengerModelId?: string;
        sampleRatePct: number;
        stickinessScope: 'User' | 'Conversation' | 'Run';
        excludeSharedConversations: boolean;
        authoritativeKillCheck: true;
        budgetCapUSD?: number;
        stopConditions?: {
            maxErrorRatePct?: number;
            maxLatencyP95MS?: number;
            maxCostIncreasePct?: number;
        };
    };
    /** Extensible split test settings. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestVariant.Configuration` — surface-specific payload overrides and variant metadata. */
export interface ISplitTestVariantConfiguration {
    /** Surface-specific payload overrides (page block diffs, email subject/template IDs, prompt versions, tour steps). */
    Payload?: Record<string, unknown>;
    /** Optional `MJ: Templates` ID override for email/comms tests. */
    TemplateID?: string;
    /** Optional subject line override for email tests. */
    SubjectOverride?: string;
    /** Optional `MJ: AI Prompts` ID override for prompt tests. */
    PromptID?: string;
    /** Optional `MJ: Page Versions` ID or block override map for page tests. */
    PageVersionID?: string;
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Optional AI model/vendor/policy override for canary arms. */
    aiOverride?: {
        modelId?: string;
        vendorId?: string;
        configurationId?: string;
        promptVersionHash?: string;
        effortLevel?: number;
        maxTokens?: number;
        policyOverrides?: Record<string, string | number | boolean>;
    };
    /** Extensible variant configuration. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestGoal.Configuration` — event, comms activity, or entity condition matching rules. */
export interface ISplitTestGoalConfiguration {
    /** Matching `EngagementEvent.EventType` when GoalKind is Engagement Event. */
    EventType?: string;
    /** Optional matching `EngagementEvent.Channel`. */
    Channel?: string;
    /** Optional matching `EngagementEvent.SourceEntityID`. */
    SourceEntityID?: string;
    /** Optional matching `EngagementEvent.SourceRecordID`. */
    SourceRecordID?: string;
    /** Matching `CommunicationActivity.EventType` when GoalKind is Comms Activity. */
    CommsEventType?: string;
    /** Entity name and filter expression when GoalKind is Entity Condition. */
    EntityName?: string;
    /** Filter expression evaluated against EntityName. */
    EntityFilter?: string;
    /** Optional JSON property path extracting a numeric conversion value (for example revenue). */
    ValuePropertyPath?: string;
    /** Optional schema version for forward-compatible evolution. */
    schemaVersion?: number;
    /** Optional marker identifying goals owned by asynchronous AI experiment scoring. */
    managedBy?: 'AIExperimentScoring';
    /** Optional oracle scoring configuration for AI canary goals. */
    oracleScoring?: {
        oracleType: 'Rubric' | 'DecisionJudge' | 'LLMJudge' | 'Cost' | 'Latency' | 'UserFeedback';
        rubricVersionId?: string;
        passThreshold?: number;
        sampleRatePct?: number;
        evaluatorConfigurationId?: string;
        direction: 'HigherIsBetter' | 'LowerIsBetter';
    };
    /** Extensible goal matching configuration. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestSnapshot.Configuration` — denominator policy, SRM diagnostics, and AI canary metrics. */
export interface ISplitTestSnapshotConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Denominator policy applied when computing conversion rates and hypothesis tests. */
    denominatorPolicy?: 'Full Cohort' | 'Evaluated Only';
    /** Pre-sampling Sample-Ratio Mismatch diagnostics over assignments. */
    srm?: {
        preSamplingChiSquare?: number;
        pValue?: number;
        alertTriggered?: boolean;
    };
    /** Aggregate AI canary telemetry for the snapshot window. */
    aiMetrics?: {
        meanCostUSD?: number;
        p50LatencyMS?: number;
        p95LatencyMS?: number;
        errorRatePct?: number;
        judgeDisagreementRatePct?: number;
    };
    /** Content hash of the frozen score cohort used to build this snapshot. */
    frozenScoreCohortHash?: string;
    /** Marker identifying snapshots owned by asynchronous AI experiment scoring. */
    managedBy?: 'AIExperimentScoring';
    /** Extensible snapshot configuration. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestAssignment.Configuration` — stickiness, assignment rationale, and eligibility provenance. */
export interface ISplitTestAssignmentConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Stickiness scope and conversation isolation metadata. */
    stickiness?: {
        scope: 'User' | 'Conversation' | 'Run';
        conversationId?: string;
        sharedConversationExcluded?: boolean;
    };
    /** Reason this variant assignment was chosen or fell back. */
    assignmentReason?: 'HashBucket' | 'StickyReuse' | 'AuthoritativeFallbackBaseline' | 'KillSwitchFallback';
    /** Snapshot of the eligibility check performed at assignment time. */
    eligibilityCheck?: {
        passed: boolean;
        checkedAt: string;
        lifecycleState?: string;
    };
    /** Extensible assignment configuration. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestRunObservation.Configuration` — routing, execution, and sampling metadata. */
export interface ISplitTestRunObservationConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Root execution entry point and run lineage. */
    routing?: {
        entryPoint: 'AgentRunner' | 'AIPromptRunner';
        rootRunId: string;
        parentRunId?: string;
        originExcludedReason?: string;
    };
    /** Observed runtime resolution and outcome summary. */
    execution?: {
        resolvedModelId?: string;
        resolvedVendorId?: string;
        costUSD?: number;
        durationMS?: number;
        outcome?: string;
    };
    /** Sampling decision details. */
    sampling?: {
        bucketValue?: number;
        ruleId?: string;
    };
    /** Extensible observation configuration. */
    Custom?: Record<string, unknown>;
}

/** `SplitTestRunScore.Configuration` — evaluator provenance, lease timing, reconciliation, and evidence. */
export interface ISplitTestRunScoreConfiguration {
    /** Schema version for forward-compatible evolution. */
    schemaVersion: number;
    /** Evaluator configuration and calibration fit used for scoring. */
    evaluator?: {
        oracleType: string;
        rubricVersionId?: string;
        modelName?: string;
        resolvedModel?: string;
        calibrationFitId?: string;
    };
    /** Queue/execution timing and attempt count. */
    timing?: {
        queuedAt?: string;
        startedAt?: string;
        finishedAt?: string;
        attemptCount?: number;
    };
    /** Crash/lease reconciliation metadata for ambiguous paid dispatches. */
    reconciliation?: {
        ambiguousDispatch?: boolean;
        reconciledBy?: string;
        reconciledAt?: string;
    };
    /** Criterion-level normalized evidence and concise rationale. */
    evidence?: {
        criterionScores?: Array<{
            key: string;
            normalizedScore: number;
            gateFailed?: boolean;
        }>;
        rationale?: string;
    };
    /** Extensible score configuration. */
    Custom?: Record<string, unknown>;
}
