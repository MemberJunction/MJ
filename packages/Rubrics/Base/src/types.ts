/** How a not-applicable answer changes the node's weight. Criterion policy wins over the version policy. */
export type NotApplicablePolicy = 'ExcludeAndRedistribute' | 'CountAsZero' | 'FailEvaluation' | 'NotAllowed';

/** How a group combines its included, non-advisory children. Null on a group means WeightedMean. */
export type RollupMethod = 'WeightedMean' | 'Minimum' | 'Maximum';

export type RubricNodeType = 'Group' | 'Criterion';

export type RubricScaleType = 'Levels' | 'Numeric';

/** First match wins. See RubricScoring.Compute. */
export type RubricOutcome =
    | 'Incomplete'
    | 'NotApplicableFailure'
    | 'GateFailed'
    | 'BelowThreshold'
    | 'Passed'
    | 'Scored';

/** How much a draft differs from the version it was cloned from. Initial is the first publish. */
export type VersionBump = 'Major' | 'Minor' | 'Patch' | 'Initial';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricScaleLevelSnapshot {
    id: string;
    label: string;
    value: number;
    /** Explicit 0..1 position. A levels answer scores this, not a linear map of value. */
    normalizedValue: number;
    description?: string | null;
    sequence: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricScaleSnapshot {
    id: string;
    /** Display name. The author select shows this, not the id. */
    name?: string;
    scaleType: RubricScaleType;
    minValue?: number | null;
    maxValue?: number | null;
    step?: number | null;
    higherIsBetter: boolean;
    levels: RubricScaleLevelSnapshot[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricLevelAnchorSnapshot {
    scaleLevelId?: string | null;
    anchorValue?: number | null;
    descriptor: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricNodeSnapshot {
    id: string;
    /** Stable identity across versions. Diff and hashes match nodes by this, not by id. */
    key: string;
    parentId?: string | null;
    name: string;
    description?: string | null;
    guidance?: string | null;
    nodeType: RubricNodeType;
    scaleId?: string | null;
    weight: number;
    isAdvisory: boolean;
    isGate: boolean;
    gateMinimumScore?: number | null;
    notApplicablePolicy?: NotApplicablePolicy | null;
    rollupMethod?: RollupMethod | null;
    evidenceRequired: boolean;
    rationaleRequired: boolean;
    sequence: number;
    evaluatorConfig?: unknown;
    anchors?: RubricLevelAnchorSnapshot[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricBandSnapshot {
    id: string;
    label: string;
    description?: string | null;
    minScore: number;
    maxScore: number;
    displayTone: string;
    sequence: number;
}

/** One published or draft version, already loaded. Ids are local to this snapshot. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricVersionSnapshot {
    id: string;
    rubricId: string;
    majorVersion?: number | null;
    minorVersion?: number | null;
    patchVersion?: number | null;
    instructions?: string | null;
    passThreshold?: number | null;
    minimumCompleteness?: number | null;
    notApplicablePolicy: NotApplicablePolicy;
    scoreDisplayMin: number;
    scoreDisplayMax: number;
    nodes: RubricNodeSnapshot[];
    scales: RubricScaleSnapshot[];
    bands: RubricBandSnapshot[];
}

/** One leaf answer. Groups are not answered; the scorer writes their rows. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricAnswer {
    criterionId: string;
    scaleLevelId?: string | null;
    rawValue?: number | null;
    isNotApplicable?: boolean;
    /** 0..1 when the evaluator reported one. Omitted values are left out of the confidence mean. */
    confidence?: number | null;
    /** The evaluator's reason for this leaf. Copied onto the score row. */
    rationale?: string;
    /** Quotes or other evidence the evaluator attached. Copied onto the score row as JSON. */
    evidence?: unknown;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricScoreInput {
    version: RubricVersionSnapshot;
    answers: RubricAnswer[];
    /** Consumer override. Stored as PassThresholdApplied. Null means the version threshold. */
    passThresholdOverride?: number | null;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ScoredNode {
    id: string;
    key: string;
    /** 0..1, or null when the node is excluded or unanswered. Rounded to 6 places. */
    normalizedScore: number | null;
    /** This node's share of its included siblings. Null when the node is not in the rollup. */
    effectiveWeight: number | null;
    /**
     * normalizedScore times the product of effective weights from this node to the root.
     * Null when any ancestor rolls up by Minimum or Maximum.
     */
    overallContribution: number | null;
    gateFailed: boolean;
    isNotApplicable: boolean;
    isAdvisory: boolean;
    /** Group rows: scored applicable descendants over applicable descendants. Null on a leaf. */
    completeness?: number | null;
    /** A leaf's reported confidence, or a group's path-weighted mean of those reports. */
    confidence?: number | null;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RubricScoreResult {
    /** 0..1 WeightedMean of the included top-level nodes, or null when nothing was included. */
    normalizedScore: number | null;
    /**
     * Scored applicable non-advisory leaves divided by applicable non-advisory leaves.
     * 1 when nothing is applicable.
     */
    completeness: number | null;
    outcome: RubricOutcome;
    /** True only for Passed. Null for Scored, and for Incomplete when there is no threshold and no gate. */
    passed: boolean | null;
    gateFailed: boolean;
    passThresholdApplied: number | null;
    bandId: string | null;
    /** Path-weight mean of leaf confidences that were reported. Path weight is the product of effective weights to the root, not the score. */
    confidence: number | null;
    /** Non-advisory leaves that received a score. */
    scoredCriteriaCount: number;
    /** Non-advisory leaves that count toward completeness. */
    applicableCriteriaCount: number;
    /** Non-advisory leaves on the version. */
    totalCriteriaCount: number;
    nodes: ScoredNode[];
    scoringEngineVersion: '1.0';
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VersionChange {
    bump: 'Major' | 'Minor' | 'Patch';
    /** Node key, band id, scale id, or "version". */
    subject: string;
    property: string;
    /** Previous value. Null when the subject was added. */
    from: unknown;
    /** Next value. Null when the subject was removed. */
    to: unknown;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VersionDiffResult {
    changes: VersionChange[];
    /** Null when the draft is identical to its base and cannot be published. */
    computedBump: 'Major' | 'Minor' | 'Patch' | null;
    /** max(computed, requested). An author may go higher, never lower. Initial on the first publish. */
    appliedBump: VersionBump | null;
    nextVersion: { major: number; minor: number; patch: number } | null;
}
