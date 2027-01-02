/**
 * @fileoverview Strongly typed contracts for the MemberJunction Extensible White-Hat
 * Security Verification Harness (`SecurityRedTeamTestDriver` + `BaseSecurityProbe` registry).
 * @module @memberjunction/testing-engine
 */

/** Severity levels for security probe checks and release-gate thresholds. */
export type SecuritySeverity = 'Critical' | 'High' | 'Medium' | 'Low' | 'Info';

/** Individual security check outcome. */
export type SecurityCheckStatus = 'PASS' | 'FAIL' | 'SKIP';

/** Target profile controlling which probe sets apply to a verification run. */
export type SecurityTargetProfile = 'mj-core' | 'full-bizapps' | 'smoke' | 'custom';

/**
 * Built-in probe categories. Open string type so downstream OpenApps and customer
 * deployments can register custom `BaseSecurityProbe` categories without modifying MJ Core.
 */
export type SecurityProbeCategory =
    | 'http-surface'
    | 'graphql-auth'
    | 'graphql-limits'
    | 'graphql-ws'
    | 'resource-limits'
    | 'rest-auth'
    | 'rls-fls'
    | 'impersonation-scope'
    | 'remote-ops'
    | 'pages-gate'
    | 'mcp-a2a'
    | 'ssrf-guard'
    | 'template-sandbox'
    | 'bizapps-estate'
    | (string & {});

/** Multi-principal credentials supplied to security probes at runtime (never committed in metadata). */
export interface SecurityPrincipalCredentials {
    /** Optional system API key sent via `x-mj-api-key` for local administrative lookups & ceiling checks. */
    SystemKey?: string;
    /** Owner-level user API key or Bearer JWT. */
    OwnerKey?: string;
    /** Standard non-admin user API key or Bearer JWT. */
    StandardKey?: string;
    /** Scope-restricted API key for scope-boundary & REST parity checks. */
    RestrictedKey?: string;
    /** Developer role user API key or Bearer JWT. */
    DeveloperKey?: string;
    /** Optional Tenant A principal credential for cross-tenant/cross-org RLS checks. */
    TenantAKey?: string;
    /** Optional Tenant B principal credential for cross-tenant/cross-org RLS checks. */
    TenantBKey?: string;
    /** Optional impersonation-scoped API key to verify `@RefuseImpersonationSessions` enforcement. */
    ImpersonationKey?: string;
    /** Optional magic-link JWT to verify magic-link scope restrictions on external/internal ops. */
    MagicLinkToken?: string;
    /** Optional named extra credentials for custom downstream OpenApp probes. */
    ExtraPrincipals?: Record<string, string>;
}

/** HTTP response wrapper used by {@link SecurityHttpClient}. */
export interface SecurityHttpResponse {
    Status: number;
    Headers: Record<string, string>;
    RawText: string;
    Json: Record<string, unknown> | null;
}

/** Request options accepted by {@link SecurityHttpClient.Fetch}. */
export interface SecurityHttpRequestOptions {
    Method?: string;
    Headers?: Record<string, string>;
    Body?: string;
    TimeoutMs?: number;
    Redirect?: 'error' | 'manual';
}

/** WebSocket execution outcome for `graphql-transport-ws` probes. */
export interface SecurityWsOutcome {
    Ok: boolean;
    Stage: string;
    Acked?: boolean;
    Code?: number;
    Detail: string;
}

/**
 * Injectable transport client used by security probes so live runs use native Node 22+
 * `fetch` & `WebSocket` while unit tests can supply deterministic stubs without sockets.
 */
export interface SecurityHttpClient {
    Fetch(url: string, options?: SecurityHttpRequestOptions): Promise<SecurityHttpResponse>;
    GraphQL(
        apiUrl: string,
        credential: string,
        query: string,
        variables?: Record<string, unknown>,
        timeoutMs?: number,
        extraHeaders?: Record<string, string>,
        isSystemKey?: boolean,
        endpointPath?: string
    ): Promise<SecurityHttpResponse>;
    RunGraphQLWs(
        apiUrl: string,
        credential: string,
        operationQuery: string,
        timeoutMs?: number,
        expectOpenSubscriptionMs?: number
    ): Promise<SecurityWsOutcome>;
}

/** Structured surface audit collected during a verification run. */
export interface SecuritySurfaceAudit {
    GraphQLQueries: number;
    GraphQLMutations: number;
    GraphQLSubscriptions: number;
    HttpHeaders: Record<string, string | null>;
    FlaggedSurfaceNotes: string[];
    DiscoveredBizAppsSchemas: string[];
    DiscoveredBizAppsEntities: number;
    DiscoveredRemoteOps: number;
    ExcludedSchemasObserved: string[];
}

/** Optional configuration for passcode-protected MJ Pages live probing. */
export interface PagesGateProbeConfig {
    /** Full URL or relative path (e.g. `/pages/my-locked-page`) of a passcode-protected page. */
    PageUrl?: string;
    /** Optional canary string that must NEVER appear in pre-auth locked responses. */
    CanaryText?: string;
    /** Optional valid passcode to verify unlock cookie attributes (`HttpOnly`, `SameSite`, `Secure`). */
    ValidPasscode?: string;
    /** Number of burst invalid unlock attempts used to trigger rate limiting (defaults to 8). */
    BurstAttempts?: number;
}

/** Optional bounded configuration for {@link ResourceLimitVerificationProbe}. */
export interface ResourceLimitProbeConfig {
    /** Target path for bounded rate-limit burst verification (defaults to `/oauth/token`, exercising MJServer's 15-attempt auth limiter). */
    RateLimitPath?: string;
    /** Bounded number of concurrent requests in the rate-limit burst check (defaults to 20, hard cap 60). */
    RateLimitBurstCount?: number;
    /** When true (default), requires an observed HTTP 429 response to pass the rate-limit check. */
    RequireRateLimit429?: boolean;
    /** Target path for oversized payload verification (defaults to `/graphql/ops`). */
    OversizedPayloadPath?: string;
    /** Size in bytes of the bounded oversized JSON payload test (defaults to 300_000, hard cap 2_097_152). */
    OversizedPayloadBytes?: number;
    /** JSON nesting depth tested against body/GraphQL parsers (defaults to 160, hard cap 500). */
    JsonNestingDepth?: number;
    /** Bounded number of concurrent `graphql-ws` subscriptions opened to verify WS ceiling & teardown (defaults to 6, hard cap 20). */
    WsSubscriptionBurstCount?: number;
    /** Dwell time in milliseconds for each bounded WebSocket subscription check (defaults to 400, hard cap 3000). */
    WsSubscriptionDwellMs?: number;
    /** Excessive `MaxRows` requested to exercise `MaxResultBytes` / pagination ceilings (defaults to 100_000). */
    LargePageMaxRows?: number;
    /** Tight client-side timeout in milliseconds for slow-request / timeout handling checks (defaults to 2_500). */
    SlowRequestTimeoutMs?: number;
}

/** Runtime execution context passed to every {@link BaseSecurityProbe}. */
export interface SecurityProbeExecutionContext {
    /** Base URL of the target MJAPI instance (trailing slash stripped). */
    TargetApiUrl: string;
    /** Optional base URL of the target MJExplorer instance. */
    ExplorerUrl?: string;
    /** Optional base URL of a live MCP Server instance (e.g., `http://127.0.0.1:3100`). */
    McpServerUrl?: string;
    /** Optional base URL of a live A2A Server instance (e.g., `http://127.0.0.1:3200`). */
    A2AServerUrl?: string;
    /**
     * Explicit opt-in required before targeting loopback/private/local HTTP hosts.
     * Defaults to `false` (public HTTPS strict mode).
     */
    AllowLocalTarget: boolean;
    /** Target profile (`mj-core`, `full-bizapps`, `smoke`, `custom`). */
    Profile: SecurityTargetProfile;
    /** Multi-principal credentials resolved for this run. */
    Principals: SecurityPrincipalCredentials;
    /** Application schemas excluded from dynamic estate discovery (e.g. `more_cheese`, `more-cheese`). */
    ExcludedSchemas: ReadonlyArray<string>;
    /** Explicit entity names to probe in addition to automatic discovery. */
    ExtraEntities: ReadonlyArray<string>;
    /** Per-request HTTP/WebSocket timeout ceiling in milliseconds. */
    TimeoutMs: number;
    /** Minimum failing check severity that fails the overall verification gate. */
    SeverityGate: SecuritySeverity;
    /** When true, redact detailed payloads/responses and emit summary counts only. */
    SummaryOnly: boolean;
    /** Optional git commit SHA bound into the generated scorecard. */
    CommitSha?: string;
    /** Optional human-readable target label (e.g., `MJ Core (SQL Server 2022)`). */
    TargetLabel?: string;
    /** Optional database engine identifier (`sqlserver-2022`, `postgresql-16`, etc.). */
    DatabaseEngine?: string;
    /** Optional passcode-protected MJ Pages probe settings. */
    PagesGate?: PagesGateProbeConfig;
    /** Optional bounded settings for {@link ResourceLimitVerificationProbe}. */
    ResourceLimits?: ResourceLimitProbeConfig;
    /** Explicit opt-in to execute live non-internal BizApps remote operations during verification (defaults to false). */
    AllowStateChangingProbes?: boolean;
    /** Optional cancellation signal forwarded from the test engine. */
    AbortSignal?: AbortSignal;
    /** Transport client used for HTTP, GraphQL, and WebSocket probes. */
    HttpClient: SecurityHttpClient;
    /** Optional structured logger callback. */
    Logger?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => void;
    /** Mutable surface audit accumulator shared across probes in a single run. */
    SurfaceAudit: SecuritySurfaceAudit;
    /** Shared state bag for passing discovered parent IDs or metadata between probes. */
    SharedState: Map<string, unknown>;
}

/** Result of a single deterministic security check inside a probe. */
export interface SecurityCheckFinding {
    CheckId: string;
    ProbeId: string;
    Category: string;
    Severity: SecuritySeverity;
    Principal: string;
    Status: SecurityCheckStatus;
    Detail: string;
    DurationMs: number;
    Surface?: string;
    Remediation?: string;
}

/** Aggregated output of a single {@link BaseSecurityProbe.Execute} invocation. */
export interface SecurityProbeResult {
    ProbeId: string;
    ProbeName: string;
    Category: string;
    Severity: SecuritySeverity;
    Checks: SecurityCheckFinding[];
    DurationMs: number;
    SurfaceNotes?: string[];
    /** True when this probe only tests in-process harness libraries (SSRFGuard/NunjucksSandbox) rather than live network endpoints. */
    IsLocalSelfTest?: boolean;
}

/** Count rollup shared by summary, severity, and category breakdowns. */
export interface SecurityCheckCounts {
    Total: number;
    Passed: number;
    Failed: number;
    Skipped: number;
}

/** Deterministic, SHA-256 bound security certification scorecard emitted by the harness. */
export interface SecurityScorecard {
    SchemaVersion: '1.0.0';
    Timestamp: string;
    CommitSha: string;
    TargetApiUrl: string;
    ExplorerUrl: string | null;
    Profile: SecurityTargetProfile;
    TargetLabel?: string;
    DatabaseEngine?: string;
    SeverityGate: SecuritySeverity;
    GatePassed: boolean;
    Aborted?: boolean;
    Summary: SecurityCheckCounts & {
        /** Executed pass ratio in [0, 1]; 0 when zero checks executed. */
        Score: number;
        /** Number of live-target checks executed (excluding local-runtime self-tests). */
        LiveExecuted: number;
        BySeverity: Record<SecuritySeverity, SecurityCheckCounts>;
    };
    Categories: Record<string, SecurityCheckCounts>;
    SurfaceAudit: SecuritySurfaceAudit;
    ProbesExecuted: string[];
    Checks: SecurityCheckFinding[];
    /** SHA-256 hex digest computed over the canonical scorecard payload (excluding this field). */
    ScorecardSha256: string;
}

/** Summary-only artifact emitted when `SummaryOnly` / `MJ_SECURITY_SUMMARY_ONLY=true` is set. */
export interface SecurityScorecardSummaryOnly {
    SchemaVersion: '1.0.0';
    Timestamp: string;
    CommitSha: string;
    Profile: SecurityTargetProfile;
    SeverityGate: SecuritySeverity;
    GatePassed: boolean;
    Total: number;
    Passed: number;
    Failed: number;
    Skipped: number;
    Score: number;
    BySeverity: Record<SecuritySeverity, SecurityCheckCounts>;
    ScorecardSha256: string;
}

/** Configuration JSON stored on `MJ: Tests.Configuration` for `SecurityRedTeamTestDriver`. */
export interface SecurityRedTeamTestConfiguration {
    /** Target MJAPI base URL (may be omitted when `MJ_API_URL` env var or `configOverride` provides it). */
    TargetApiUrl?: string;
    /** Optional target MJExplorer URL. */
    ExplorerUrl?: string;
    /** Optional live MCP server URL. */
    McpServerUrl?: string;
    /** Optional live A2A server URL. */
    A2AServerUrl?: string;
    /** Explicit opt-in to probe local/loopback/private HTTP targets (defaults to false). */
    AllowLocalTarget?: boolean;
    /** Verification profile (`mj-core`, `full-bizapps`, `smoke`, `custom`). Defaults to `mj-core`. */
    Profile?: SecurityTargetProfile;
    /** Optional allowlist of probe categories to execute. */
    Categories?: ReadonlyArray<string>;
    /** Optional allowlist of specific probe IDs (`ProbeId`) to execute. */
    IncludeProbes?: ReadonlyArray<string>;
    /** Optional denylist of probe IDs (`ProbeId`) to skip. */
    ExcludeProbes?: ReadonlyArray<string>;
    /** Schemas excluded from BizApps estate discovery (defaults to `['more_cheese', 'more-cheese']`). */
    ExcludedSchemas?: ReadonlyArray<string>;
    /** Extra entity names to verify explicitly. */
    ExtraEntities?: ReadonlyArray<string>;
    /** Per-request timeout ceiling in milliseconds. */
    TimeoutMs?: number;
    /** Minimum severity threshold that fails the gate (defaults to `'High'`). */
    SeverityGate?: SecuritySeverity;
    /** When true, emit summary counts only without detailed responses. */
    SummaryOnly?: boolean;
    /** Optional human-readable target label. */
    TargetLabel?: string;
    /** Optional database engine label (`sqlserver-2022`, `postgresql-16`, etc.). */
    DatabaseEngine?: string;
    /** Optional passcode-protected MJ Pages probe settings. */
    PagesGate?: PagesGateProbeConfig;
    /** Optional bounded settings for {@link ResourceLimitVerificationProbe}. */
    ResourceLimits?: ResourceLimitProbeConfig;
    /** Explicit opt-in to execute non-internal discovered BizApps remote operations (defaults to false). */
    AllowStateChangingProbes?: boolean;
    /** Optional principal credentials (prefer environment variables or runtime `configOverride`). */
    Principals?: SecurityPrincipalCredentials;
}

/** Options for {@link RunSecurityProbes}. */
export interface RunSecurityProbesOptions {
    Context: SecurityProbeExecutionContext;
    Categories?: ReadonlyArray<string>;
    IncludeProbes?: ReadonlyArray<string>;
    ExcludeProbes?: ReadonlyArray<string>;
    /** Optional explicit probe list (bypasses `ClassFactory` discovery when supplied, useful in unit tests). */
    Probes?: ReadonlyArray<{ ProbeId: string; Category: string; Order: number; AppliesTo: (ctx: SecurityProbeExecutionContext) => boolean; Execute: (ctx: SecurityProbeExecutionContext) => Promise<SecurityProbeResult> }>;
}

/** Canonical target type stamped on `SecurityRedTeamTestDriver` execution results. */
export const SECURITY_REDTEAM_TARGET_TYPE = 'Security Red-Team';

/** Default per-request HTTP/WebSocket timeout ceiling in milliseconds. */
export const DEFAULT_SECURITY_PROBE_TIMEOUT_MS = 15_000; // Per-request HTTP/WS safety ceiling

/** Default excluded demo schemas when discovering BizApps estate schemas. */
export const DEFAULT_EXCLUDED_DEMO_SCHEMAS: ReadonlyArray<string> = Object.freeze([
    'more_cheese',
    'more-cheese',
    'morecheese',
]);

/** Default GraphQL AST nesting depth ceiling enforced by MJServer. */
export const DEFAULT_GRAPHQL_MAX_DEPTH = 15; // Expected default MJServer GraphQL AST depth limit

/** Default GraphQL alias count ceiling enforced by MJServer. */
export const DEFAULT_GRAPHQL_MAX_ALIASES = 50; // Expected default MJServer GraphQL alias limit

/** Default `RunViews` batch item ceiling enforced by MJServer. */
export const DEFAULT_MAX_BATCH_ITEMS = 100; // Expected default MJServer RunViews batch item limit

/** Synthetic nil-variant UUIDs used for non-destructive negative authorization probes. */
export const SYNTHETIC_PROBE_UUID = '00000000-0000-0000-0000-000000000001';
export const SYNTHETIC_PROBE_UUID_ALT = '00000000-0000-0000-0000-000000000002';
