/**
 * Step 9 v2: General Organizational Quotient-Graph Canon Compiler — Core Types.
 *
 * Implements the clean fresh-start architecture from `step9_v2_quotient_canon_spec.md`:
 *   - §0 Strict Epistemic Sanitization (`K`, `UK_local`, `UK_valley`, `E`) with taint propagation
 *   - §1 One Fractal, Overlapping Quotient Graph (`A Node IS a Graph`) with first-class Bridges
 *   - §3 Five High-Surprise Discovery & AI Domain-Tagging Engines
 *   - §5 Privacy & Zero-PII LLM Boundary Contract
 *   - §6 True Uniform Recursion (`Resolve(N)`), Attribute-Slice Grain, & Incremental Living Updates
 *   - §7 Downstream Epistemic Utilization & Blind Ablation Proof
 *
 * All exported interfaces use PascalCase member names to comply with MJ repo standards.
 */

import type { DatabaseDocumentation } from '../types/state.js';
import type {
    ProposedCanonConcept,
    ProposedCanonEdge,
    UnstructuredCanonSource,
} from '../generators/CanonEmitter.js';

/** Strictly delineated epistemic tracks — never blurred into a single confidence score. */
export type EpistemicTrack = 'K' | 'UK_local' | 'UK_valley' | 'E';

/** Provenance categories governing what may or may not enter `K` under §0 Sanitization. */
export type EpistemicSourceKind =
    | 'declared-schema'
    | 'verified-statistical-proof'
    | 'report-tomography-unique'
    | 'steward-approved'
    | 'cross-bridge-resolution'
    | 'skeptic-tie'
    | 'ungrounded-regime'
    | 'sibling-transfer'
    | 'top-down-framing'
    | 'connected-component-motif'
    | 'ai-domain-guess'
    | 'evidential-cliff'
    | 'dq-peel';

/** Source kinds mechanically forbidden from writing directly into `K` (§0 Rule 1). */
export const NON_FACT_SOURCE_KINDS: ReadonlySet<EpistemicSourceKind> = new Set<EpistemicSourceKind>([
    'skeptic-tie',
    'ungrounded-regime',
    'sibling-transfer',
    'top-down-framing',
    'connected-component-motif',
    'ai-domain-guess',
    'evidential-cliff',
    'dq-peel',
]);

/** §6.2 Attribute-Slice grain: avoids row-level over-quarantine (e.g., attendance=K, $0 migrated price=UK_valley/E). */
export interface SliceAttributeTarget {
    EntityOrTable: string;
    SlicePredicate?: string;
    Attribute?: string;
    Relation?: string;
}

/** Quantitative zero-PII evidence receipt required on every emitted atom (§3 Signal Gate). */
export interface QuantitativeWitness {
    Summary: string;
    RowCount?: number;
    AffectedShare?: number;
    EffectSize?: number;
    PValueOrStability?: number;
    RatioOrLift?: number;
    CutoffDate?: string;
    ObservedValue?: number;
    ReachableUpperBound?: number;
    SupportingPartIds?: string[];
}

/** Concrete A/B counterfactual witness for `UK_local` competing rules. */
export interface RivalCounterfactual {
    PrimaryRule: string;
    RivalRule: string;
    SeparatingSlice: string;
    PrimaryOutcome: number;
    RivalOutcome: number;
    MetricLabel: string;
    ClauseCountPrimary: number;
    ClauseCountRival: number;
}

/** Pre-shaped Valley Unknown socket (`UK_valley` — Unknown Type 2: Unknowns about Unknowns). */
export interface ValleySocketSpec {
    SocketId: string;
    EntityScope: string;
    PredictedCutoffDate?: string;
    ObservedUpperBound?: number;
    DemandedTarget?: number;
    EstimatedMissingVolume?: number;
    SuspectedOrigin: string;
    CliffEvidence: string[];
    SafeRegionQualification?: string;
}

/** Atomic sanitized epistemic item tracked by unique Generator ID across overlapping parts. */
export interface EpistemicAtom {
    Id: string;
    Track: EpistemicTrack;
    /** Guaranteed `true` ONLY when `Track === 'K'` — enforced by `EpistemicSanitizer`. */
    IsFact: boolean;
    Category:
        | 'entity-definition'
        | 'relationship-bridge'
        | 'business-rule'
        | 'temporal-clock'
        | 'process-dynamic'
        | 'era-handoff'
        | 'policy-conflict'
        | 'behavioral-regime'
        | 'exploratory-guess'
        | 'missing-source-socket'
        | 'data-hygiene-defect'
        | 'systemic-hygiene-pattern';
    Title: string;
    Statement: string;
    SqlPredicate?: string;
    Target: SliceAttributeTarget;
    SourceKind: EpistemicSourceKind;
    GenericityScore: number;
    ImpactScore: number;
    SurpriseScore: number;
    Witness: QuantitativeWitness;
    Counterfactual?: RivalCounterfactual;
    ValleySocket?: ValleySocketSpec;
    DerivedFromIds: string[];
    TaintTrace: string[];
    RetiredByAtomId?: string;
    ConflictWithAtomId?: string;
    RequiresHumanApproval: boolean;
}

/** Unique-ID state sets carried on every recursive Quotient Node & Bridge (zero double-counting). */
export interface EpistemicStateBundle {
    KIds: string[];
    UKLocalIds: string[];
    UKValleyIds: string[];
    EIds: string[];
}

/** Standalone Valley Unknown node attached at EVERY layer of the Quotient Graph (§1 & §2). */
export interface ValleyUnknownNode {
    Id: string;
    LayerNodeId: string;
    ConnectedPartIds: string[];
    SocketIds: string[];
    Summary: string;
}

/** Underlying FK / organic-key / semantic link crossing a Bridge between two Parts. */
export interface CrossingLink {
    FromTable: string;
    FromColumn: string;
    ToTable: string;
    ToColumn: string;
    ContainmentRatio: number;
    RecentContainmentRatio?: number;
    OldContainmentRatio?: number;
    TargetUniqueness: number;
    FanOutRatio: number;
    IsCurrentStateOnlyTrap: boolean;
    Source: 'declared-fk' | 'organic-key' | 'inferred-overlap' | 'cross-modal-doc';
}

/** Living behavioral / temporal dynamic discovered across a Bridge (*Loom run backwards*). */
export interface BridgeDynamicInsight {
    Id: string;
    BridgeId?: string;
    NodeId: string;
    Kind: 'lag-workflow' | 'renewal-cycle' | 'grace-offset' | 'behavioral-lift' | 'fiscal-clock';
    Headline: string;
    Explanation: string;
    MedianLagDays?: number;
    LiftMultiplier?: number;
    SupportCount: number;
    Track: EpistemicTrack;
    AtomId: string;
}

/** First-class Bridge connecting two overlapping Quotient Parts at any scale. */
export interface QuotientBridge {
    Id: string;
    FromNodeId: string;
    ToNodeId: string;
    Label: string;
    CrossingLinks: CrossingLink[];
    OverlapScore: number;
    MaxFanOut: number;
    TemporalRelation: 'concurrent' | 'era-handoff' | 'lagged-workflow' | 'unknown';
    State: EpistemicStateBundle;
    Dynamics: BridgeDynamicInsight[];
}

/** One Fractal Recursive Node (`A Node IS a Graph`) with dynamic depth and overlapping membership. */
export interface QuotientNode {
    Id: string;
    Label: string;
    Depth: number;
    GenericityScore: number;
    RoleTag: string;
    MemberTables: string[];
    MemberDocIds: string[];
    SpineTable?: string;
    Children: QuotientNode[];
    Bridges: QuotientBridge[];
    ValleyUnknown: ValleyUnknownNode;
    State: EpistemicStateBundle;
    Dynamics: BridgeDynamicInsight[];
}

/** Quantitative external report/slide benchmark target (`y_obs` at `t_asOf`) for Active Skeptic reconciliation. */
export interface ReportBenchmarkTarget {
    BenchmarkId: string;
    SourceTitle: string;
    MetricName: string;
    TargetTableHint?: string;
    AsOfDate?: string;
    TotalObserved: number;
    GroupDimension?: string;
    GroupBreakdown?: Record<string, number>;
    CandidateWorlds?: CandidateWorldEvaluation[];
}

/** Pre-evaluated SQL candidate world (aggregate counts only — zero raw rows!). */
export interface CandidateWorldEvaluation {
    WorldId: string;
    Label: string;
    SqlPredicate: string;
    ClauseCount: number;
    EvaluatedTotal: number;
    EvaluatedBreakdown?: Record<string, number>;
    /** Unfiltered positive upper bound on the underlying table/era (`W_max`). */
    UnfilteredUpperBound?: number;
    EarliestDataDate?: string;
}

/** Optional zero-PII aggregate statistical observations computed locally in SQL (for live DB runs). */
export interface AggregateRegimeObservation {
    ObservationId: string;
    TableQualified: string;
    DiscriminatorColumn: string;
    TargetMetricColumn: string;
    SlicePredicate: string;
    /** k-anonymous label (already passed §5 gate or anonymized bucket name). */
    SliceLabel: string;
    SliceRowCount: number;
    TotalRowCount: number;
    SliceMetricMean: number;
    BaselineMetricMean: number;
    NullRateShift?: number;
    EffectSizeEtaSq: number;
    PValue: number;
    IsMentionedInDocs?: boolean;
    /** Optional attribute-slice integrity split (e.g., valid attendance + zeroed migrated price). */
    CorruptedSiblingAttribute?: string;
    ValidSiblingAttribute?: string;
}

/** Optional zero-PII temporal/workflow observation across two tables/modules (for Bridge Dynamics). */
export interface AggregateTemporalObservation {
    ObservationId: string;
    FromTable: string;
    ToTable: string;
    Kind: 'lag-workflow' | 'renewal-cycle' | 'grace-offset' | 'behavioral-lift' | 'fiscal-clock';
    Description: string;
    MedianLagDays?: number;
    SatisfactionRate?: number;
    LiftMultiplier?: number;
    FiscalStartMonth?: number;
    ConcentrationRatio?: number;
    CutoffDate?: string;
    PreCutoffRowCount?: number;
    PostCutoffRowCount?: number;
    SupportCount: number;
}

/** Optional zero-PII error/DQ observation peeled locally in SQL at `(Slice, Attribute)` grain. */
export interface AggregateErrorObservation {
    ObservationId: string;
    TableQualified: string;
    Attribute: string;
    SlicePredicate?: string;
    DefectKind: 'dead-column' | 'sentinel-date' | 'orphan-fk' | 'stale-stored-status' | 'law-outlier' | 'zeroed-migration-cell';
    AffectedRows: number;
    TotalRows: number;
    Detail: string;
    /** Optional sibling attribute that remains clean/valid on the same rows (§6.2). */
    UnaffectedSiblingAttribute?: string;
}

/** Anonymized cross-tenant structural/procedural wiring motif stored in Procedural Memory (§3). */
export interface ProceduralMotif {
    MotifId: string;
    Kind: 'structural' | 'procedural';
    Name: string;
    Description: string;
    RequiredRoles: string[];
    ExpectedBridgePattern: string;
    SuggestedGuessTemplate: string;
    ConfirmationsCount: number;
}

/** Zero-PII aggregate packet handed to the optional AI Domain-Knowledge Tagger (§3 Engine 5 & §5). */
export interface SanitizedDomainAnomalyPacket {
    PacketId: string;
    OrgDomainContext: string;
    NodeLabel: string;
    AnomalyKind:
        | 'cross-part-story'
        | 'missing-component-bridge'
        | 'conditioned-minority-outlier'
        | 'ungrounded-regime'
        | 'valley-cliff';
    AggregateFacts: string[];
    NumericWitness: QuantitativeWitness;
    SafeEnumCodes: string[];
}

/** Response from an AI Domain Tagger — mechanically locked into `UK_local` or `UK_valley` by §0! */
export interface DomainTagSuggestion {
    PacketId: string;
    SuggestedRuleTitle: string;
    SuggestedHypothesis: string;
    CounterfactualImpactNote: string;
    RecommendedTrack: 'UK_local' | 'UK_valley';
    SurpriseScore: number;
}

/** Pluggable zero-PII AI domain tagger callback (optional; compiler ships with deterministic fallback). */
export type DomainTaggerCallback = (
    packets: readonly SanitizedDomainAnomalyPacket[],
) => Promise<DomainTagSuggestion[]>;

// ============================================================================
// GENERALIZED 3-LAYER GRAPH REFINEMENT & AI STRUCTURAL INVESTIGATOR CONTRACTS
// ============================================================================

/** Zero-PII table structure card passed to the AI Pattern-Recognition Refiner & Investigator (§5). */
export interface SanitizedTableCard {
    QualifiedName: string;
    SchemaName: string;
    TableName: string;
    RowCount: number;
    Description?: string;
    Columns: Array<{
        Name: string;
        DataType: string;
        IsPrimaryKey: boolean;
        IsForeignKey: boolean;
        NullPct?: number;
        DistinctCount?: number;
        MinBound?: string;
        MaxBound?: string;
        SafeEnumValues?: string[];
    }>;
}

/** Deterministic mathematical partition prior (`Q_0^prior`) handed to the AI Pattern-Recognition Refiner. */
export interface GraphPriorSummary {
    OrganizationName: string;
    DomainHint: string;
    Tables: SanitizedTableCard[];
    PriorParts: Array<{
        Id: string;
        Label: string;
        Tables: string[];
    }>;
    KnownLinks: Array<{
        FromTable: string;
        FromColumn: string;
        ToTable: string;
        ToColumn: string;
        ContainmentRatio: number;
    }>;
    DocTitlesAndSnippets: Array<{ Title: string; Snippet: string }>;
}

/** Output of Step 2: AI Pattern-Recognition Graph Refiner (overlapping Parts + candidate Bridges to verify in SQL). */
export interface GraphRefinementProposal {
    RefinedParts: Array<{
        Name: string;
        RoleTag: string;
        Rationale: string;
        /** Tables belonging to this Part — tables MAY appear in multiple overlapping Parts! */
        Tables: string[];
        SpineTable?: string;
    }>;
    CandidateBridges: Array<{
        FromTable: string;
        FromColumn: string;
        ToTable: string;
        ToColumn: string;
        RelationHint: 'fk' | 'polymorphic' | 'era-handoff' | 'workflow';
        Rationale: string;
    }>;
}

/** Pluggable zero-PII AI Pattern-Recognition Graph Refiner callback (Step 2). */
export type GraphRefinerCallback = (
    prior: GraphPriorSummary,
) => Promise<GraphRefinementProposal>;

/** Zero-PII aggregate SQL probe proposed by the AI Structural Investigator for one Quotient Node/Bridge. */
export interface InvestigatorProbeProposal {
    ProbeId: string;
    NotionTitle: string;
    WhyInteresting: string;
    TargetTable: string;
    TargetAttribute?: string;
    /** Strictly read-only aggregate SELECT SQL (COUNT/SUM/AVG/MIN/MAX + GROUP BY). */
    AggregateSql: string;
    IntendedTrackIfConfirmed: 'K' | 'UK_local' | 'UK_valley' | 'E';
}

/** Sanitized zero-PII aggregate result returned by the Locked Read-Only SQL Sandbox. */
export interface AggregateProbeExecutionResult {
    ProbeId: string;
    Executed: boolean;
    RejectedReason?: string;
    ErrorMessage?: string;
    RowCountReturned: number;
    SuppressedSmallBuckets: number;
    /** Strictly k-anonymous, PII-scrubbed aggregate rows (max 25 rows). */
    AggregateRows: Array<Record<string, string | number | boolean | null>>;
    DurationMs: number;
}

/** Verified finding synthesized by the AI Structural Investigator from SQL aggregate receipts. */
export interface InvestigatorFinding {
    ProbeId: string;
    Track: EpistemicTrack;
    Category: EpistemicAtom['Category'];
    Title: string;
    Statement: string;
    SqlPredicate?: string;
    TargetTable: string;
    TargetAttribute?: string;
    TargetSlicePredicate?: string;
    ImpactScore: number;
    SurpriseScore: number;
    WitnessSummary: string;
    CounterfactualNote?: string;
    CutoffDate?: string;
    SuspectedMissingOrigin?: string;
    /** True ONLY when the SQL aggregate proved a deterministic >=98% invariant or unique match. */
    IsDeterministicProof?: boolean;
}

/** Zero-PII context of one recursive Quotient Node handed to the AI Structural Investigator. */
export interface NodeInvestigationContext {
    OrganizationName: string;
    DomainHint: string;
    NodeId: string;
    NodeLabel: string;
    Depth: number;
    Tables: SanitizedTableCard[];
    Bridges: Array<{
        Label: string;
        FromNode: string;
        ToNode: string;
        CrossingLinks: Array<{
            From: string;
            To: string;
            ContainmentRatio: number;
            IsTimeDecayTrap: boolean;
        }>;
    }>;
    ParentKnownSummaries: string[];
    RelevantDocExcerpts: string[];
    DatabaseDialect: 'sqlserver' | 'postgresql';
}

/** Pluggable zero-PII AI Structural Investigator callback (proposes probes -> interprets SQL aggregate receipts). */
export interface StructuralInvestigatorCallback {
    ProposeProbes(ctx: NodeInvestigationContext): Promise<InvestigatorProbeProposal[]>;
    SynthesizeFindings(
        ctx: NodeInvestigationContext,
        probesAndResults: ReadonlyArray<{
            Proposal: InvestigatorProbeProposal;
            Result: AggregateProbeExecutionResult;
        }>,
    ): Promise<InvestigatorFinding[]>;
}

/** Result of SQL-verifying a candidate Bridge edge in the Locked Aggregate Sandbox (zero raw rows). */
export interface BridgeVerificationResult {
    Verified: boolean;
    ContainmentRatio: number;
    OldContainmentRatio?: number;
    RecentContainmentRatio?: number;
    IsCurrentStateOnlyTrap: boolean;
    SampledRows: number;
    MatchedRows: number;
    FanOutRatio: number;
}

/** Locked Read-Only Aggregate SQL Sandbox interface (works on live SQL Server, Postgres, or test mocks). */
export interface SafeAggregateSqlExecutor {
    Dialect: 'sqlserver' | 'postgresql';
    ExecuteAggregateProbe(
        probe: InvestigatorProbeProposal,
        privacy: CompilerPrivacyConfig,
    ): Promise<AggregateProbeExecutionResult>;
    VerifyCandidateBridge(params: {
        FromTable: string;
        FromColumn: string;
        ToTable: string;
        ToColumn: string;
        DateColumn?: string;
        Privacy: CompilerPrivacyConfig;
    }): Promise<BridgeVerificationResult>;
}

/** Input privacy configuration aligned with Skip's fail-closed `SkipDataSharingLevel` (§5). */
export interface CompilerPrivacyConfig {
    DataSharingLevel: 'schema' | 'schema-and-profiles' | 'full';
    KAnonymityFloor: number;
    MaxEnumCardinality: number;
    ExcludedSchemas?: string[];
    HiddenFieldsByTable?: Record<string, string[]>;
}

/** Unified Input $I$ for `CanonCompilerV2.Compile(...)`. */
export interface CanonCompilerV2Input {
    OrganizationName?: string;
    DomainHint?: string;
    /** Accept existing DBAutoDoc output directly OR output from `ProfileLiveSqlServerForCanonV2`! */
    DatabaseDoc: DatabaseDocumentation;
    UnstructuredSources?: readonly UnstructuredCanonSource[];
    ReportBenchmarks?: readonly ReportBenchmarkTarget[];
    RegimeObservations?: readonly AggregateRegimeObservation[];
    TemporalObservations?: readonly AggregateTemporalObservation[];
    ErrorObservations?: readonly AggregateErrorObservation[];
    ProceduralMotifs?: readonly ProceduralMotif[];
    /** Optional Step 2 AI Pattern-Recognition Graph Refiner (zero-PII). */
    GraphRefiner?: GraphRefinerCallback;
    /** Optional Step 3 AI Structural Investigator (proposes notions & aggregate SQL probes, zero-PII). */
    StructuralInvestigator?: StructuralInvestigatorCallback;
    /** Optional Locked Read-Only Aggregate SQL Sandbox (executes AI probes & verifies candidate bridges). */
    SqlSandbox?: SafeAggregateSqlExecutor;
    /** Optional lightweight tagger fallback when not running live SQL probes. */
    DomainTagger?: DomainTaggerCallback;
    PrivacyConfig?: Partial<CompilerPrivacyConfig>;
    MaxSweeps?: number;
    TopGuessesLimit?: number;
    NowIso?: string;
}

/** Incremental Living Update delta (§6.3 `ΔQ`) — snaps new evidence into existing sockets/forks. */
export interface IncrementalEvidenceDelta {
    DeltaId: string;
    Kind: 'steward-approve-guess' | 'steward-reject-guess' | 'attach-legacy-bridge' | 'add-benchmark' | 'add-unstructured-source';
    TargetAtomId?: string;
    ChosenRule?: string;
    NewSource?: UnstructuredCanonSource;
    NewBenchmark?: ReportBenchmarkTarget;
    BridgeResolution?: {
        ValleySocketAtomId: string;
        ResolvingTableOrSystem: string;
        JoinPredicate: string;
        OverlapRatio: number;
    };
}

/** Output Track 2: Ranked SME A/B Card + Skip `HypothesisStore` seed (`IsFact: false`). */
export interface SMEGuessAndHypothesisCard {
    AtomId: string;
    Rank: number;
    Title: string;
    QuestionForSME: string;
    WhyItMatters: string;
    ImpactScore: number;
    SurpriseScore: number;
    Witness: QuantitativeWitness;
    Counterfactual?: RivalCounterfactual;
    HypothesisSeed: {
        IsFact: false;
        SourceKind: EpistemicSourceKind;
        Statement: string;
        TargetEntity: string;
        Plausibility: number;
    };
}

/** Output Track 3: Valley Socket spec + hard runtime guardrail fence for Skip/Betty/PS. */
export interface ValleyGuardrailCard {
    AtomId: string;
    Socket: ValleySocketSpec;
    OnboardingRequest: string;
    RuntimeFenceInstruction: string;
}

/** Output Track 4: Steward DQ ticket + defensive Canon shield (`E` track). */
export interface StewardHygieneTicket {
    AtomId: string;
    Scope: 'local-slice' | 'systemic-rollup';
    Target: SliceAttributeTarget;
    DefectSummary: string;
    DefensiveShieldSql?: string;
    AffectedRows?: number;
    AffectedShare?: number;
    UnaffectedSiblingAttribute?: string;
}

/** Audit log proving §0 Sanitization & §5 Privacy invariants held with zero violations. */
export interface SanitizationAuditReport {
    BlockedDirectKPromotions: number;
    DemotedConflictsCount: number;
    TaintedDerivationsContained: number;
    PiiStringsScrubbed: number;
    HiddenFieldsExcluded: number;
    EnumValuesSuppressedByKAnonymity: number;
    ZeroRollupDoubleCountVerified: boolean;
    ZeroFactContaminationVerified: boolean;
}

/** Complete output bundle of `CanonCompilerV2`. */
export interface CanonCompilerV2Result {
    DatabaseName: string;
    OrganizationName: string;
    GeneratedAt: string;
    SweepsExecuted: number;
    Converged: boolean;
    RootNode: QuotientNode;
    AtomsById: Record<string, EpistemicAtom>;
    /** Track 1 (`K` ONLY): Timeless MJ Canon proposals (`Rank 20`, `Status='Proposed'`). */
    CanonProposals: {
        Concepts: ProposedCanonConcept[];
        Edges: ProposedCanonEdge[];
    };
    /** Track 2 (`UK_local` ONLY): Top-K high-surprise guesses & A/B questions (`IsFact: false`). */
    SMECardsAndHypotheses: SMEGuessAndHypothesisCard[];
    /** Track 3 (`UK_valley` ONLY): Pre-shaped missing-source sockets & runtime cliff fences. */
    ValleySocketsAndGuardrails: ValleyGuardrailCard[];
    /** Track 4 (`E` ONLY): Local + rolled-up systemic hygiene tickets & defensive shields. */
    StewardHygieneQueue: StewardHygieneTicket[];
    /** Non-Canon Day-1 Executive Brief synthesized strictly from Bridge Dynamics & Spine `K`. */
    ExecutiveBrief: {
        HeadlineInsights: BridgeDynamicInsight[];
        SummaryBullets: string[];
    };
    /** Anonymized confirmed motifs ready to compound in Cross-Tenant Procedural Memory. */
    LearnedProceduralMotifs: ProceduralMotif[];
    SanitizationAudit: SanitizationAuditReport;
    Summary: {
        TablesScanned: number;
        UnstructuredSourcesScanned: number;
        QuotientNodesCount: number;
        BridgesCount: number;
        KnownCount: number;
        UKLocalCount: number;
        UKValleyCount: number;
        ErrorCount: number;
    };
}

/** Ground-truth oracle specification for §7 Blind Ablation scoring. */
export interface BlindAblationGroundTruth {
    ExpectedKnownPredicates: string[];
    ExpectedBusinessRuleGuessKeywords: string[];
    ExpectedMissingSourceCutoffDates: string[];
    ExpectedValidNullColumnsNotInError: string[];
}

/** Objective 4-track scorecard from `CanonCompilerV2.RunBlindAblation(...)`. */
export interface BlindAblationScorecard {
    KnownFactPrecision: number;
    KnownFactRecall: number;
    UKLocalGuessHitRate: number;
    UKValleySocketAccuracy: number;
    ErrorZeroFalseAlarmRate: number;
    ZeroPiiLeaks: boolean;
    ZeroFactContamination: boolean;
    PassedAllGates: boolean;
}
