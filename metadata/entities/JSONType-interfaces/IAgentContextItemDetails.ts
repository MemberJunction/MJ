/**
 * Structured telemetry details for an `MJ: AI Agent Context Items` row (`AIAgentContextItem.Details`).
 *
 * Records how the item was selected, which retrieval lane surfaced it, scoring signals,
 * a snapshot of the item's lifecycle/canon status at injection time, holdout bucket assignment,
 * and citation detection source.
 */
export interface IAgentContextItemDetails {
    /** Schema version for forward-compatible evolution; readers branch on it. */
    Version: 1;
    /** How the item was selected for context injection. */
    Strategy?:
        | 'Relevant'
        | 'Recent'
        | 'All'
        | 'Semantic'
        | 'Rated'
        | 'Canon Lane'
        | 'Graph Expansion'
        | 'In-Flight Search'
        | 'Other';
    /** Two-lane retrieval lane (§4.2). */
    Lane?: 'Canon' | 'Dynamic';
    /** Reranker score when a reranker evaluated the item. */
    RerankScore?: number;
    /** Authority-boosted effective score (§4.2). */
    EffectiveScore?: number;
    /** Snapshot of the item's status at injection time (the item itself may change later). */
    StatusAtInjection?: string;
    /** Snapshot of the item's protection tier at injection time. */
    ProtectionTierAtInjection?: string;
    /** Snapshot of whether the item was canonical at injection time. */
    IsCanonicalAtInjection?: boolean;
    /** Scope level at which the item matched (e.g., User, Company, Global). */
    ScopeLevel?: string;
    /** Rule-3 / Frozen Test #7 visibility outcome recorded on every context item telemetry row. */
    VisibilityOutcome?: 'Allowed' | 'Redacted' | 'Hidden';
    /** Optional graph ID owning the concept (for Canon telemetry & Wave 7 scorecard). */
    GraphID?: string;
    /** Optional origin route that contributed the item before deduplication. */
    OriginRoute?: 'Semantic' | 'Seed' | 'RAGGraphLane' | 'Subgraph';
    /** Distinguishes D34 counterfactual random-holdout withholdings from permission-based withholdings. */
    WithholdReason?: 'Permission' | 'Random Holdout';
    /** D34 counterfactual experiment arm recorded on every run where random holdout is enabled. */
    HoldoutArm?: 'Holdout' | 'Control';
    /** Deterministic sample bucket value in [0, 1) so holdout arms can be re-derived. */
    HoldoutBucket?: number;
    /** Decision class key evaluated when D34 random holdout is enabled. */
    HoldoutDecisionClass?: string;
    /** Effective holdout probability in [0, 1] configured when D34 random holdout is enabled. */
    HoldoutRate?: number;
    /** Deterministic bucketing seed (AgentRunID, AgentSessionID, or per-call UUID) for D34 holdout reproducibility. */
    HoldoutSeed?: string;
    /** For Cited rows: where the citation was detected. */
    CitationSource?: 'Agent Response' | 'Post-Session Judge' | 'Other';
}
