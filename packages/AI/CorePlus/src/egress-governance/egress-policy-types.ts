/**
 * Hierarchical Agent Computer Egress Governance & Swarm-Collusion Guard — Core Schema Types.
 *
 * Lives in `@memberjunction/ai-core-plus` (browser- and server-safe, zero Node built-ins) so both
 * the server runtime (`@memberjunction/ai-agent-harness`) and the Explorer Admin UI
 * (`@memberjunction/ng-dashboards`) share a single strongly-typed source of truth without
 * cross-package re-exports or browser-bundle server leakage.
 */

/** Ordered policy inheritance tiers from highest authority (hard ceiling) to most specific grant. */
export type EgressPolicyTier =
    | 'org-ceiling'
    | 'org-default'
    | 'agent'
    | 'user'
    | 'user-agent';

/** Canonical top-to-bottom resolution order (Org Ceiling is always authoritative). */
export const EGRESS_POLICY_TIER_ORDER: readonly EgressPolicyTier[] = [
    'org-ceiling',
    'org-default',
    'agent',
    'user',
    'user-agent',
];

/** Base network posture inherited from `#7312` (`HarnessNetworkPolicy`). */
export type EgressBaseNetworkPolicy = 'none' | 'mcp-only' | 'allowlist' | 'open';

/** Built-in domain category preset identifiers. */
export type EgressCategoryPresetId =
    | 'dev-packages'
    | 'research-web'
    | 'github'
    | 'saas-productivity'
    | 'docs-reference'
    | 'cloud-sdks'
    | 'tunneling-proxy'
    | 'paste-bins'
    | 'file-sharing-anon'
    | 'crypto-mining';

/** Risk classification for a built-in egress category preset. */
export type EgressCategoryRiskLevel = 'low' | 'moderate' | 'high' | 'critical';

/** Action taken when an egress rule matches a destination hostname. */
export type EgressRuleAction = 'allow' | 'deny';

/** Metadata and hostname patterns for a built-in category preset. */
export interface EgressCategoryPreset {
    Id: EgressCategoryPresetId;
    Label: string;
    Description: string;
    Icon: string;
    RiskLevel: EgressCategoryRiskLevel;
    DefaultAction: EgressRuleAction;
    /** True for trusted read-only package registries (exempt from dead-drop read-only alerts). */
    IsReadOnlyRegistry: boolean;
    /** True when the category is recommended for Org Ceiling hard-ban by default. */
    RecommendedOrgBan: boolean;
    Patterns: readonly string[];
}

/** Single allow or deny egress rule targeting a hostname or wildcard pattern. */
export interface EgressRule {
    Action: EgressRuleAction;
    /** Exact hostname (`api.github.com`) or subdomain wildcard (`*.github.com`). */
    Pattern: string;
    /** Optional allowed TCP ports (defaults to `[443]`). */
    Ports?: number[];
    /** Human-readable operator rationale shown in provenance and audit trails. */
    Reason?: string;
    /** Tier that introduced this rule (populated during resolution). */
    SourceTier?: EgressPolicyTier;
    /** Category preset that expanded into this rule, if any. */
    SourceCategory?: EgressCategoryPresetId;
}

/** Immutable Org Ceiling invariant that no lower tier may ever disable or override. */
export interface OrgCeilingHardDenyInvariant {
    Id: string;
    Label: string;
    Category: 'ssrf-metadata' | 'private-network' | 'loopback' | 'actor-mesh' | 'raw-ip';
    Targets: readonly string[];
    Description: string;
    /** Always true for mandatory invariants; `raw-ip` can be toggled at Org Ceiling only. */
    AlwaysLocked: boolean;
}

/** Circuit-breaker action when a hard quota limit is breached. */
export type EgressQuotaCircuitBreakerAction = 'throttle_429' | 'quarantine_egress';

/** Per-actor sliding-window egress quota and circuit-breaker configuration. */
export interface EgressQuotaPolicy {
    /** Sliding 60-second outbound request cap per actor. */
    RequestsPerMinute: number;
    /** Sliding 24-hour outbound request cap per actor. */
    RequestsPerDay: number;
    /** Sliding 1-hour outbound upload byte cap (intentionally stricter than download). */
    MaxUploadBytesPerHour: number;
    /** Sliding 1-hour inbound download byte cap. */
    MaxDownloadBytesPerHour: number;
    /** Hard single-request upload byte cap to halt sudden exfiltration bursts. */
    MaxUploadBytesPerRequest: number;
    /** Sliding 1-hour cap on newly contacted unique destination hostnames per actor. */
    MaxUniqueNewDomainsPerHour: number;
    /** Maximum concurrent active outbound connections per actor. */
    MaxConcurrentConnections: number;
    /** Action on soft/rate-limit threshold breach (HTTP 429 with Retry-After). */
    OnSoftLimitExceeded: 'throttle_429';
    /** Action on hard threshold or upload-exfil breach (suspends egress without destroying actor state). */
    OnHardLimitExceeded: EgressQuotaCircuitBreakerAction;
}

/** Partial quota overrides supplied by a policy tier. */
export type PartialEgressQuotaPolicy = Partial<EgressQuotaPolicy>;

/** Enforcement action emitted when cross-actor dead-drop collusion is detected. */
export type EgressCollusionAction =
    | 'alert_only'
    | 'quarantine_egress'
    | 'suspend_actor_and_page_human';

/** Fleet-wide cross-actor dead-drop and direct-mesh collusion detector configuration. */
export interface EgressCollusionDetectorConfig {
    Enabled: boolean;
    /** Correlation sliding window in milliseconds. */
    WindowMs: number;
    /** Minimum distinct unrelated actors touching the same external endpoint to trigger an alert. */
    MinDistinctActors: number;
    /** When true, requires at least one write (`POST`/`PUT`/`PATCH`) plus a read or second write. */
    RequireWriteAndRead: boolean;
    /** Read-only shared hosts (package registries, public mirrors) never flagged for benign shared reads. */
    TrustedSharedRegistries: string[];
    /** Host/path substrings indicating high-risk dead-drop channels (gists, webhooks, pastebins, buckets). */
    SuspiciousDeadDropPatterns: string[];
    /** When true, actors explicitly sharing an authorized MJ agent-bus group are not flagged as colluding. */
    IgnoreSameAuthorizedGroup: boolean;
    /** Always enforced: direct actor-to-actor mesh traffic outside MJ audited agent bus is prohibited. */
    EnforceNoDirectActorMesh: boolean;
    /** Action recommended/executed when collusion is confirmed. */
    OnCollusionDetected: EgressCollusionAction;
}

/** Partial collusion config overrides supplied by a policy tier. */
export type PartialEgressCollusionDetectorConfig = Partial<EgressCollusionDetectorConfig>;

/** Operating mode for the optional out-of-band small decision-model auditor. */
export type EgressAuditorMode = 'off' | 'async-stream' | 'inline-risky-post';

/** Strongly typed verdict emitted by the small decision-model auditor. */
export type EgressAuditorVerdict =
    | 'allow'
    | 'throttle'
    | 'quarantine_egress'
    | 'suspend_actor_and_page_human';

/** Out-of-band small decision-model auditor configuration (never runs inside the sandbox). */
export interface EgressAuditorConfig {
    Mode: EgressAuditorMode;
    /** Small fast model identifier used by the sidecar/collector (e.g. `claude-haiku-4-5`, `gpt-4o-mini`, `gemini-2.5-flash-lite`). */
    ModelName: string;
    /** Hard per-decision timeout in milliseconds before applying fail-closed/fail-open fallback. */
    TimeoutMs: number;
    /** When true, malformed JSON, unknown verdicts, errors, or timeouts trigger `FailClosedVerdict`. */
    FailClosedOnError: boolean;
    /** Verdict enforced when `FailClosedOnError` is true and the auditor cannot produce a valid decision. */
    FailClosedVerdict: Exclude<EgressAuditorVerdict, 'allow'>;
    /** HTTP methods that require synchronous inline inspection when `Mode === "inline-risky-post"`. */
    InlineRiskyMethods: string[];
    /** Maximum sanitized flow summaries bundled per async audit batch. */
    MaxFlowsPerBatch: number;
    /** Header/field names guaranteed to be stripped before any flow summary leaves the host collector. */
    RedactFields: string[];
}

/** Partial auditor config overrides supplied by a policy tier. */
export type PartialEgressAuditorConfig = Partial<EgressAuditorConfig>;

/** Policy document authored at one tier of the 5-tier hierarchy. */
export interface EgressTierPolicyDocument {
    Tier: EgressPolicyTier;
    /** Human-readable scope label (e.g. `"Org Security Ceiling"`, `"Chief of Staff Agent"`, `"Amith × CoS"`). */
    ScopeLabel: string;
    /** Optional entity/record identifier for Agent, User, or User×Agent scope. */
    ScopeId?: string;
    /** Base Substrate network mode (`none`, `mcp-only`, `allowlist`, `open`). */
    BaseNetworkPolicy?: EgressBaseNetworkPolicy;
    /** Category presets explicitly enabled at this tier. */
    EnabledCategories?: EgressCategoryPresetId[];
    /** Category presets explicitly disabled at this tier. */
    DisabledCategories?: EgressCategoryPresetId[];
    /** Category presets hard-banned (honored immutably when declared at `org-ceiling`). */
    BannedCategories?: EgressCategoryPresetId[];
    /** Explicit allow rules added at this tier. */
    AllowRules?: EgressRule[];
    /** Explicit deny rules added at this tier. */
    DenyRules?: EgressRule[];
    /** Partial quota limits (at `org-ceiling`, these act as unbreakable upper bounds). */
    Quotas?: PartialEgressQuotaPolicy;
    /** Partial collusion detector settings. */
    Collusion?: PartialEgressCollusionDetectorConfig;
    /** Partial small decision-model auditor settings. */
    Auditor?: PartialEgressAuditorConfig;
    /** When true at Org Ceiling, raw IP literals (`https://1.2.3.4`) are blocked for all lower tiers. */
    BlockRawIpLiterals?: boolean;
    /** ISO-8601 timestamp of last modification. */
    UpdatedAtISO?: string;
    /** Display name or email of last operator who edited this tier. */
    UpdatedBy?: string;
}

/** Five-tier input bundle fed into `ResolveEffectiveEgressPolicy`. */
export interface EgressPolicyHierarchyInput {
    OrgCeiling: EgressTierPolicyDocument;
    OrgDefault?: EgressTierPolicyDocument | null;
    AgentPolicy?: EgressTierPolicyDocument | null;
    UserOverride?: EgressTierPolicyDocument | null;
    UserAgentGrant?: EgressTierPolicyDocument | null;
}

/** Numeric quota field keys tracked in provenance and ceiling clamping. */
export type EgressNumericQuotaField = keyof Pick<
    EgressQuotaPolicy,
    | 'RequestsPerMinute'
    | 'RequestsPerDay'
    | 'MaxUploadBytesPerHour'
    | 'MaxDownloadBytesPerHour'
    | 'MaxUploadBytesPerRequest'
    | 'MaxUniqueNewDomainsPerHour'
    | 'MaxConcurrentConnections'
>;

/** Records where a resolved quota value originated and whether Org Ceiling clamped it. */
export interface EgressQuotaFieldProvenance {
    Field: EgressNumericQuotaField;
    EffectiveValue: number;
    RequestedValue: number;
    SourceTier: EgressPolicyTier;
    ClampedByOrgCeiling: boolean;
    OrgCeilingMax: number;
}

/** Records a lower-tier request that was rejected or stripped because of Org Ceiling enforcement. */
export interface EgressCeilingEnforcementRecord {
    Kind: 'category' | 'allow-rule' | 'quota' | 'raw-ip' | 'collusion' | 'base-policy';
    Target: string;
    RequestedByTier: EgressPolicyTier;
    Reason: string;
}

/** Fully resolved, immutable-ceiling-enforced effective egress policy. */
export interface EffectiveEgressPolicy {
    ResolvedAtISO: string;
    ActiveTiers: EgressPolicyTier[];
    ScopeSummary: string;
    BaseNetworkPolicy: EgressBaseNetworkPolicy;
    BaseNetworkPolicySourceTier: EgressPolicyTier;
    BlockRawIpLiterals: boolean;
    HardDenyInvariants: readonly OrgCeilingHardDenyInvariant[];
    EnabledCategories: EgressCategoryPresetId[];
    BannedCategories: EgressCategoryPresetId[];
    /** Effective allow rules after ceiling filtering and precedence resolution. */
    AllowRules: EgressRule[];
    /** Effective deny rules ordered from highest authority (`org-ceiling`) to lowest. */
    DenyRules: EgressRule[];
    /** Effective quotas with Org Ceiling upper bounds enforced. */
    Quotas: EgressQuotaPolicy;
    QuotaProvenance: EgressQuotaFieldProvenance[];
    Collusion: EgressCollusionDetectorConfig;
    Auditor: EgressAuditorConfig;
    /** Audit log of every lower-tier override blocked or clamped by Org Ceiling. */
    CeilingEnforcements: EgressCeilingEnforcementRecord[];
}

/** Single step in the explainable destination evaluation trace. */
export interface EgressEvaluationStep {
    Stage: 'normalization' | 'org-ceiling-invariant' | 'org-ceiling-deny' | 'tier-rule' | 'base-policy';
    Tier: EgressPolicyTier;
    Matched: boolean;
    Outcome: 'allow' | 'deny' | 'continue';
    Detail: string;
}

/** Full explanation of why a destination URL/host is allowed or blocked. */
export interface EgressDestinationEvaluation {
    InputTarget: string;
    NormalizedHostname: string | null;
    Allowed: boolean;
    Decision: 'allow' | 'deny';
    WinningTier: EgressPolicyTier;
    BlockedByOrgCeiling: boolean;
    MatchedRule?: EgressRule;
    MatchedInvariantId?: string;
    Reason: string;
    Trace: EgressEvaluationStep[];
}

/** Named turnkey operator governance profiles. */
export type EgressGovernancePresetName =
    | 'strict-lockdown'
    | 'developer-workstation'
    | 'permissive-research-cos';

/** Persisted Admin UI bundle storing the 5-tier policy hierarchy plus operator metadata. */
export interface EgressGovernanceBundle {
    SchemaVersion: 'mj-egress-governance/v1';
    ActiveProfile: EgressGovernancePresetName | 'custom';
    Hierarchy: EgressPolicyHierarchyInput;
    UpdatedAtISO: string;
    UpdatedBy?: string;
}
