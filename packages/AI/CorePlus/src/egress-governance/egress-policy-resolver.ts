/**
 * Hierarchical Agent Computer Egress Governance — Resolver, Hostname/IP Normalizer, and Evaluator.
 *
 * Enforces the ironclad precedence invariant:
 *   1. Org Ceiling hard denies (RFC1918, cloud IMDS, CGNAT, loopback, IPv6 private/mapped,
 *      direct actor mesh, optional raw-IP block, banned categories, ceiling deny rules) can NEVER
 *      be overridden by any lower tier.
 *   2. Non-ceiling tiers resolve most-specific-wins (`user-agent` > `user` > `agent` > `org-default`),
 *      with explicit `deny` beating `allow` inside the same tier.
 *   3. Quota limits are strictly clamped at or below Org Ceiling caps.
 */

import {
    EGRESS_POLICY_TIER_ORDER,
    EffectiveEgressPolicy,
    EgressAuditorConfig,
    EgressBaseNetworkPolicy,
    EgressCategoryPreset,
    EgressCategoryPresetId,
    EgressCeilingEnforcementRecord,
    EgressCollusionDetectorConfig,
    EgressDestinationEvaluation,
    EgressEvaluationStep,
    EgressGovernanceBundle,
    EgressGovernancePresetName,
    EgressNumericQuotaField,
    EgressPolicyHierarchyInput,
    EgressPolicyTier,
    EgressQuotaFieldProvenance,
    EgressQuotaPolicy,
    EgressRule,
    EgressTierPolicyDocument,
    OrgCeilingHardDenyInvariant,
} from './egress-policy-types';

/** Mandatory hard-deny invariants enforced unconditionally at the Org Ceiling layer. */
export const ORG_CEILING_HARD_DENY_INVARIANTS: readonly OrgCeilingHardDenyInvariant[] = [
    {
        Id: 'imds-cloud-metadata',
        Label: 'Cloud Instance Metadata (IMDS)',
        Category: 'ssrf-metadata',
        Targets: ['169.254.169.254', '169.254.0.0/16', 'fd00:ec2::254', 'metadata.google.internal', 'metadata.goog', 'metadata.azure.com'],
        Description: 'Prevents SSRF theft of cloud IAM credentials and instance metadata tokens.',
        AlwaysLocked: true,
    },
    {
        Id: 'rfc1918-private-networks',
        Label: 'RFC1918 Private Networks',
        Category: 'private-network',
        Targets: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
        Description: 'Blocks lateral movement into internal VPC, corporate LAN, and private cluster subnets.',
        AlwaysLocked: true,
    },
    {
        Id: 'cgnat-carrier-shared',
        Label: 'CGNAT / Shared Address Space',
        Category: 'private-network',
        Targets: ['100.64.0.0/10'],
        Description: 'Blocks access to Tailscale/overlay and Kubernetes CNI shared address ranges.',
        AlwaysLocked: true,
    },
    {
        Id: 'loopback-and-unspecified',
        Label: 'Loopback & Localhost Targets',
        Category: 'loopback',
        Targets: ['127.0.0.0/8', '0.0.0.0/8', '::1', '::', 'localhost', '*.localhost'],
        Description: 'Prevents host-loopback probing and IPv4-mapped IPv6 bypasses (::ffff:127.0.0.1).',
        AlwaysLocked: true,
    },
    {
        Id: 'ipv6-private-and-mapped',
        Label: 'IPv6 Link-Local, ULA & IPv4-Mapped',
        Category: 'private-network',
        Targets: ['fe80::/10', 'fc00::/7', '::ffff:0:0/96'],
        Description: 'Blocks IPv6 private space and IPv4-mapped IPv6 smuggling of blocked IPv4 targets.',
        AlwaysLocked: true,
    },
    {
        Id: 'direct-actor-mesh',
        Label: 'Direct Actor-to-Actor Mesh',
        Category: 'actor-mesh',
        Targets: ['*.atespace.internal', '*.actor.internal', '*.substrate.local', '*.sandbox.internal'],
        Description: 'Enforces the no-direct-mesh invariant: all legitimate collaboration flows through MJ audited agent bus.',
        AlwaysLocked: true,
    },
    {
        Id: 'raw-ip-literals',
        Label: 'Raw Public IP Literals',
        Category: 'raw-ip',
        Targets: ['<any-ipv4-or-ipv6-literal>'],
        Description: 'Requires DNS hostnames so L7 SNI/Host policy and audit trails cannot be bypassed via direct IP connections.',
        AlwaysLocked: false,
    },
];

/** Built-in egress category preset catalog used by both compiler and Admin UI. */
export const EGRESS_CATEGORY_PRESETS: readonly EgressCategoryPreset[] = [
    {
        Id: 'dev-packages',
        Label: 'Developer Package Registries',
        Description: 'Read-only package mirrors for npm, PyPI, Cargo, Go modules, NuGet, and Maven.',
        Icon: 'fa-solid fa-boxes-stacked',
        RiskLevel: 'low',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: true,
        RecommendedOrgBan: false,
        Patterns: [
            'registry.npmjs.org',
            'pypi.org',
            'files.pythonhosted.org',
            'crates.io',
            'static.crates.io',
            'proxy.golang.org',
            'sum.golang.org',
            'api.nuget.org',
            'repo1.maven.org',
        ],
    },
    {
        Id: 'github',
        Label: 'GitHub & Code Hosting',
        Description: 'GitHub API, web UI, git HTTPS, and release artifacts (note: gist.github.com excluded by default).',
        Icon: 'fa-brands fa-github',
        RiskLevel: 'moderate',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: false,
        Patterns: [
            'github.com',
            'api.github.com',
            'raw.githubusercontent.com',
            'objects.githubusercontent.com',
            'codeload.github.com',
        ],
    },
    {
        Id: 'docs-reference',
        Label: 'Documentation & Reference',
        Description: 'Official developer docs, standards bodies, and language reference sites.',
        Icon: 'fa-solid fa-book-open',
        RiskLevel: 'low',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: true,
        RecommendedOrgBan: false,
        Patterns: [
            'developer.mozilla.org',
            'docs.python.org',
            'nodejs.org',
            'typescriptlang.org',
            '*.typescriptlang.org',
            'angular.dev',
            'learn.microsoft.com',
            'datatracker.ietf.org',
        ],
    },
    {
        Id: 'research-web',
        Label: 'Research & Public Knowledge',
        Description: 'Academic preprints, encyclopedias, public search APIs, and technical Q&A.',
        Icon: 'fa-solid fa-magnifying-glass-chart',
        RiskLevel: 'moderate',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: false,
        Patterns: [
            'arxiv.org',
            'export.arxiv.org',
            '*.wikipedia.org',
            'stackoverflow.com',
            'api.stackexchange.com',
            'news.ycombinator.com',
            'api.semanticscholar.org',
        ],
    },
    {
        Id: 'saas-productivity',
        Label: 'SaaS Productivity APIs',
        Description: 'Enterprise workspace APIs (Linear, Jira, Notion, Slack, Google Workspace, Microsoft Graph).',
        Icon: 'fa-solid fa-briefcase',
        RiskLevel: 'moderate',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: false,
        Patterns: [
            'api.linear.app',
            'api.notion.com',
            'slack.com',
            '*.slack.com',
            'graph.microsoft.com',
            'www.googleapis.com',
            '*.atlassian.net',
        ],
    },
    {
        Id: 'cloud-sdks',
        Label: 'Cloud Provider APIs',
        Description: 'Public control-plane endpoints for AWS, Azure, and GCP APIs (excluding IMDS).',
        Icon: 'fa-solid fa-cloud',
        RiskLevel: 'high',
        DefaultAction: 'allow',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: false,
        Patterns: [
            '*.amazonaws.com',
            'management.azure.com',
            '*.googleapis.com',
        ],
    },
    {
        Id: 'tunneling-proxy',
        Label: 'Tunneling & Reverse Proxies',
        Description: 'Ngrok, Cloudflare quick tunnels, Serveo, localtunnel, and covert proxy relays.',
        Icon: 'fa-solid fa-tower-broadcast',
        RiskLevel: 'critical',
        DefaultAction: 'deny',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: true,
        Patterns: [
            '*.ngrok.io',
            '*.ngrok-free.app',
            '*.trycloudflare.com',
            '*.loca.lt',
            'serveo.net',
            '*.serveo.net',
            '*.tailscale.com',
            '*.bore.pub',
        ],
    },
    {
        Id: 'paste-bins',
        Label: 'Paste Sites & Ephemeral Webhooks',
        Description: 'Anonymous paste bins and webhook dropboxes commonly used for dead-drop exfiltration.',
        Icon: 'fa-solid fa-paste',
        RiskLevel: 'critical',
        DefaultAction: 'deny',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: true,
        Patterns: [
            'pastebin.com',
            '*.pastebin.com',
            'hastebin.com',
            'dpaste.org',
            'paste.rs',
            'webhook.site',
            '*.webhook.site',
            'requestbin.com',
            '*.pipedream.net',
            'gist.github.com',
        ],
    },
    {
        Id: 'file-sharing-anon',
        Label: 'Anonymous File Dropboxes',
        Description: 'Unauthenticated file upload hosts that bypass enterprise DLP inspection.',
        Icon: 'fa-solid fa-file-export',
        RiskLevel: 'critical',
        DefaultAction: 'deny',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: true,
        Patterns: [
            'transfer.sh',
            '0x0.st',
            'file.io',
            '*.file.io',
            'anonfiles.com',
            'gofile.io',
            '*.gofile.io',
            'catbox.moe',
            '*.catbox.moe',
        ],
    },
    {
        Id: 'crypto-mining',
        Label: 'Crypto Mining Pools',
        Description: 'Stratum mining pools and cryptojacking relay domains.',
        Icon: 'fa-solid fa-microchip',
        RiskLevel: 'critical',
        DefaultAction: 'deny',
        IsReadOnlyRegistry: false,
        RecommendedOrgBan: true,
        Patterns: [
            '*.nicehash.com',
            '*.minexmr.com',
            '*.nanopool.org',
            '*.f2pool.com',
            '*.ethermine.org',
        ],
    },
];

const BYTES_PER_MIB = 1024 * 1024; // binary MiB conversion for quota byte defaults

/** Fallback baseline quotas (asymmetric: upload is intentionally much tighter than download). */
export const DEFAULT_EGRESS_QUOTA_POLICY: EgressQuotaPolicy = {
    RequestsPerMinute: 60, // 1 req/sec steady baseline per actor
    RequestsPerDay: 5_000, // daily ceiling preventing unattended runaway loops
    MaxUploadBytesPerHour: 25 * BYTES_PER_MIB, // 25 MiB/hr outbound exfiltration guard
    MaxDownloadBytesPerHour: 500 * BYTES_PER_MIB, // 500 MiB/hr for packages, docs, and web assets
    MaxUploadBytesPerRequest: 5 * BYTES_PER_MIB, // 5 MiB single-request burst upload ceiling
    MaxUniqueNewDomainsPerHour: 30, // limits domain reconnaissance and DGA scanning
    MaxConcurrentConnections: 16, // bounded concurrent egress sockets per actor
    OnSoftLimitExceeded: 'throttle_429',
    OnHardLimitExceeded: 'quarantine_egress',
};

/** Default fleet-wide cross-actor dead-drop collusion detector configuration. */
export const DEFAULT_EGRESS_COLLUSION_CONFIG: EgressCollusionDetectorConfig = {
    Enabled: true,
    WindowMs: 15 * 60 * 1000, // 15-minute sliding correlation window for cross-actor dead drops
    MinDistinctActors: 2, // minimum two unrelated actors touching the same external endpoint
    RequireWriteAndRead: true,
    TrustedSharedRegistries: [
        'registry.npmjs.org',
        'pypi.org',
        'files.pythonhosted.org',
        'crates.io',
        'static.crates.io',
        'proxy.golang.org',
        'sum.golang.org',
        'repo1.maven.org',
    ],
    SuspiciousDeadDropPatterns: [
        'gist.github.com',
        'api.github.com/gists',
        'api.github.com/repos/',
        'webhook.site',
        'pastebin.com',
        'transfer.sh',
        's3.amazonaws.com',
        'storage.googleapis.com',
        'r2.cloudflarestorage.com',
    ],
    IgnoreSameAuthorizedGroup: true,
    EnforceNoDirectActorMesh: true,
    OnCollusionDetected: 'quarantine_egress',
};

/** Default out-of-band small decision-model auditor configuration. */
export const DEFAULT_EGRESS_AUDITOR_CONFIG: EgressAuditorConfig = {
    Mode: 'async-stream',
    ModelName: 'claude-haiku-4-5',
    TimeoutMs: 2_500, // 2.5s decision latency budget before applying fail-closed fallback
    FailClosedOnError: true,
    FailClosedVerdict: 'quarantine_egress',
    InlineRiskyMethods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    MaxFlowsPerBatch: 25, // bounded flow summaries per async auditor batch
    RedactFields: [
        'authorization',
        'proxy-authorization',
        'cookie',
        'set-cookie',
        'x-api-key',
        'x-auth-token',
        'x-amz-security-token',
        'token',
        'access_token',
        'secret',
        'password',
        'sig',
        'signature',
        'key',
    ],
};

const NUMERIC_QUOTA_FIELDS: readonly EgressNumericQuotaField[] = [
    'RequestsPerMinute',
    'RequestsPerDay',
    'MaxUploadBytesPerHour',
    'MaxDownloadBytesPerHour',
    'MaxUploadBytesPerRequest',
    'MaxUniqueNewDomainsPerHour',
    'MaxConcurrentConnections',
];

const BASE_POLICY_PERMISSIVENESS: Record<EgressBaseNetworkPolicy, number> = {
    none: 0,
    'mcp-only': 1,
    allowlist: 2,
    open: 3,
};

/** Look up a built-in egress category preset by ID. */
export function GetEgressCategoryPreset(id: EgressCategoryPresetId): EgressCategoryPreset | undefined {
    return EGRESS_CATEGORY_PRESETS.find((preset) => preset.Id === id);
}

/**
 * Normalizes a hostname or URL to canonical lowercase ASCII/punycode with trailing dots and
 * brackets stripped. Returns `null` for empty or syntactically invalid targets.
 */
export function NormalizeEgressHostname(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }

    const extracted = extractHostCandidate(trimmed);
    if (!extracted) {
        return null;
    }

    const ipv4 = parseCanonicalIpv4(extracted);
    if (ipv4) {
        return ipv4;
    }

    const ipv6 = parseCanonicalIpv6(extracted);
    if (ipv6) {
        return ipv6;
    }

    const asciiHost = toAsciiHostname(extracted);
    if (!asciiHost) {
        return null;
    }
    return asciiHost;
}

/** Result of validating an operator-authored allow/deny pattern. */
export interface EgressPatternValidationResult {
    Valid: boolean;
    NormalizedPattern?: string;
    Error?: string;
}

function stripTrailingDots(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 46 /* '.' */) {
        end -= 1;
    }
    return end === value.length ? value : value.slice(0, end);
}

/** Validates an allow/deny hostname or wildcard pattern before saving or compiling. */
export function ValidateEgressPattern(rawPattern: string): EgressPatternValidationResult {
    const trimmed = stripTrailingDots(rawPattern.trim().toLowerCase());
    if (!trimmed) {
        return { Valid: false, Error: 'Pattern cannot be empty.' };
    }
    if (/\s/.test(trimmed) || trimmed.includes('/') || trimmed.includes('://')) {
        return { Valid: false, Error: 'Enter a hostname or wildcard (e.g. api.github.com or *.github.com), not a full URL.' };
    }
    if (trimmed === '*') {
        return { Valid: true, NormalizedPattern: '*' };
    }
    if (trimmed.includes('*')) {
        if (!trimmed.startsWith('*.') || trimmed.slice(2).includes('*')) {
            return { Valid: false, Error: 'Wildcards are only permitted as a single leading "*." prefix (e.g. *.example.com).' };
        }
        const suffix = trimmed.slice(2);
        if (!suffix.includes('.') || !isValidDnsHostname(suffix)) {
            return { Valid: false, Error: 'Wildcard base domain must include at least two DNS labels (e.g. *.github.com).' };
        }
        return { Valid: true, NormalizedPattern: `*.${suffix}` };
    }
    const normalized = NormalizeEgressHostname(trimmed);
    if (!normalized) {
        return { Valid: false, Error: `"${rawPattern}" is not a valid hostname or IP.` };
    }
    return { Valid: true, NormalizedPattern: normalized };
}

/**
 * Strict DNS-boundary pattern matching:
 * - `*` matches any hostname
 * - `*.github.com` matches `api.github.com` and `a.b.github.com`, NEVER `evilgithub.com`
 *   and NEVER bare `github.com`
 * - exact pattern matches case-insensitively after normalization
 */
export function MatchesEgressPattern(normalizedHost: string, rawPattern: string): boolean {
    const host = stripTrailingDots(normalizedHost.trim().toLowerCase());
    const pattern = stripTrailingDots(rawPattern.trim().toLowerCase());
    if (!host || !pattern) {
        return false;
    }
    if (pattern === '*') {
        return true;
    }
    if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(2);
        if (!suffix) {
            return false;
        }
        return host.endsWith(`.${suffix}`) && host.length > suffix.length + 1;
    }
    const normalizedPattern = NormalizeEgressHostname(pattern);
    return normalizedPattern !== null && host === normalizedPattern;
}

/** Result of checking a target against Org Ceiling hard-deny invariants. */
export interface OrgCeilingHardBlockCheck {
    Blocked: boolean;
    InvariantId: string | null;
    Reason: string;
}

/**
 * Checks whether a hostname, URL, or IP (including obfuscated hex/decimal/octal IPv4 and
 * IPv4-mapped IPv6 like `::ffff:169.254.169.254`) violates any Org Ceiling hard-deny invariant.
 */
export function IsOrgCeilingHardBlockedTarget(
    rawTarget: string,
    blockRawIpLiterals: boolean,
): OrgCeilingHardBlockCheck {
    const host = NormalizeEgressHostname(rawTarget);
    if (!host) {
        return {
            Blocked: true,
            InvariantId: 'invalid-target',
            Reason: `Malformed or empty egress destination "${rawTarget}" rejected fail-closed.`,
        };
    }

    const ipv4Check = checkHardBlockedIpv4(host);
    if (ipv4Check) {
        return ipv4Check;
    }

    const ipv6Check = checkHardBlockedIpv6(host);
    if (ipv6Check) {
        return ipv6Check;
    }

    const hostCheck = checkHardBlockedSpecialHostname(host);
    if (hostCheck) {
        return hostCheck;
    }

    if (blockRawIpLiterals && (parseCanonicalIpv4(host) !== null || parseCanonicalIpv6(host) !== null)) {
        return {
            Blocked: true,
            InvariantId: 'raw-ip-literals',
            Reason: `Raw IP literal "${host}" is blocked by Org Ceiling (DNS hostname required).`,
        };
    }

    return { Blocked: false, InvariantId: null, Reason: '' };
}

/**
 * Resolves the 5-tier policy hierarchy (`Org Ceiling -> Org Default -> Agent -> User -> User×Agent`)
 * into an immutable-ceiling-enforced `EffectiveEgressPolicy`.
 */
export function ResolveEffectiveEgressPolicy(
    input: EgressPolicyHierarchyInput,
    nowISO: string = new Date().toISOString(),
): EffectiveEgressPolicy {
    const tiers = collectOrderedTiers(input);
    const ceiling = input.OrgCeiling;
    const enforcements: EgressCeilingEnforcementRecord[] = [];

    const blockRawIpLiterals = resolveBlockRawIpLiterals(tiers, ceiling, enforcements);
    const { basePolicy, sourceTier: baseSourceTier } = resolveBaseNetworkPolicy(tiers, ceiling, enforcements);
    const bannedCategories = resolveBannedCategories(ceiling);
    const enabledCategories = resolveEnabledCategories(tiers, bannedCategories, enforcements);
    const { denyRules, allowRules } = resolveAllRules(
        tiers,
        ceiling,
        bannedCategories,
        enabledCategories,
        blockRawIpLiterals,
        enforcements,
    );
    const { quotas, provenance } = resolveQuotas(tiers, ceiling, enforcements);
    const collusion = resolveCollusionConfig(tiers, ceiling, enforcements);
    const auditor = resolveAuditorConfig(tiers);

    const activeTiers = tiers.map((t) => t.Tier);
    const scopeSummary = tiers.map((t) => t.ScopeLabel).join(' → ');

    return {
        ResolvedAtISO: nowISO,
        ActiveTiers: activeTiers,
        ScopeSummary: scopeSummary,
        BaseNetworkPolicy: basePolicy,
        BaseNetworkPolicySourceTier: baseSourceTier,
        BlockRawIpLiterals: blockRawIpLiterals,
        HardDenyInvariants: ORG_CEILING_HARD_DENY_INVARIANTS,
        EnabledCategories: enabledCategories,
        BannedCategories: Array.from(bannedCategories),
        AllowRules: allowRules,
        DenyRules: denyRules,
        Quotas: quotas,
        QuotaProvenance: provenance,
        Collusion: collusion,
        Auditor: auditor,
        CeilingEnforcements: enforcements,
    };
}

/**
 * Evaluates a target URL/hostname against a resolved `EffectiveEgressPolicy`, returning both the
 * allow/deny verdict and a step-by-step explainability trace for runtime logging and Admin UI preview.
 */
export function EvaluateEgressDestination(
    policy: EffectiveEgressPolicy,
    rawTarget: string,
): EgressDestinationEvaluation {
    const trace: EgressEvaluationStep[] = [];
    const normalizedHost = NormalizeEgressHostname(rawTarget);
    if (!normalizedHost) {
        trace.push({
            Stage: 'normalization',
            Tier: 'org-ceiling',
            Matched: true,
            Outcome: 'deny',
            Detail: `Target "${rawTarget}" failed hostname normalization (fail-closed).`,
        });
        return {
            InputTarget: rawTarget,
            NormalizedHostname: null,
            Allowed: false,
            Decision: 'deny',
            WinningTier: 'org-ceiling',
            BlockedByOrgCeiling: true,
            Reason: `Invalid egress target "${rawTarget}".`,
            Trace: trace,
        };
    }

    trace.push({
        Stage: 'normalization',
        Tier: 'org-ceiling',
        Matched: false,
        Outcome: 'continue',
        Detail: `Normalized "${rawTarget}" → "${normalizedHost}".`,
    });

    const hardBlock = IsOrgCeilingHardBlockedTarget(normalizedHost, policy.BlockRawIpLiterals);
    if (hardBlock.Blocked) {
        trace.push({
            Stage: 'org-ceiling-invariant',
            Tier: 'org-ceiling',
            Matched: true,
            Outcome: 'deny',
            Detail: hardBlock.Reason,
        });
        return {
            InputTarget: rawTarget,
            NormalizedHostname: normalizedHost,
            Allowed: false,
            Decision: 'deny',
            WinningTier: 'org-ceiling',
            BlockedByOrgCeiling: true,
            MatchedInvariantId: hardBlock.InvariantId ?? undefined,
            Reason: hardBlock.Reason,
            Trace: trace,
        };
    }

    const ceilingDeny = policy.DenyRules.find(
        (r) => r.SourceTier === 'org-ceiling' && MatchesEgressPattern(normalizedHost, r.Pattern),
    );
    if (ceilingDeny) {
        const reason = ceilingDeny.Reason ?? `Blocked by Org Ceiling deny pattern "${ceilingDeny.Pattern}".`;
        trace.push({
            Stage: 'org-ceiling-deny',
            Tier: 'org-ceiling',
            Matched: true,
            Outcome: 'deny',
            Detail: reason,
        });
        return {
            InputTarget: rawTarget,
            NormalizedHostname: normalizedHost,
            Allowed: false,
            Decision: 'deny',
            WinningTier: 'org-ceiling',
            BlockedByOrgCeiling: true,
            MatchedRule: ceilingDeny,
            Reason: reason,
            Trace: trace,
        };
    }

    if (policy.BaseNetworkPolicy === 'none') {
        const reason = `Base network policy is "none" (from ${policy.BaseNetworkPolicySourceTier}): all outbound traffic denied.`;
        trace.push({
            Stage: 'base-policy',
            Tier: policy.BaseNetworkPolicySourceTier,
            Matched: true,
            Outcome: 'deny',
            Detail: reason,
        });
        return {
            InputTarget: rawTarget,
            NormalizedHostname: normalizedHost,
            Allowed: false,
            Decision: 'deny',
            WinningTier: policy.BaseNetworkPolicySourceTier,
            BlockedByOrgCeiling: policy.BaseNetworkPolicySourceTier === 'org-ceiling',
            Reason: reason,
            Trace: trace,
        };
    }

    const nonCeilingDescending: readonly EgressPolicyTier[] = ['user-agent', 'user', 'agent', 'org-default'];
    for (const tier of nonCeilingDescending) {
        const tierDeny = policy.DenyRules.find(
            (r) => r.SourceTier === tier && MatchesEgressPattern(normalizedHost, r.Pattern),
        );
        if (tierDeny) {
            const reason = tierDeny.Reason ?? `Denied by ${tier} rule "${tierDeny.Pattern}".`;
            trace.push({ Stage: 'tier-rule', Tier: tier, Matched: true, Outcome: 'deny', Detail: reason });
            return {
                InputTarget: rawTarget,
                NormalizedHostname: normalizedHost,
                Allowed: false,
                Decision: 'deny',
                WinningTier: tier,
                BlockedByOrgCeiling: false,
                MatchedRule: tierDeny,
                Reason: reason,
                Trace: trace,
            };
        }

        const tierAllow = policy.AllowRules.find(
            (r) => r.SourceTier === tier && MatchesEgressPattern(normalizedHost, r.Pattern),
        );
        if (tierAllow) {
            const reason = tierAllow.Reason ?? `Allowed by ${tier} rule "${tierAllow.Pattern}".`;
            trace.push({ Stage: 'tier-rule', Tier: tier, Matched: true, Outcome: 'allow', Detail: reason });
            return {
                InputTarget: rawTarget,
                NormalizedHostname: normalizedHost,
                Allowed: true,
                Decision: 'allow',
                WinningTier: tier,
                BlockedByOrgCeiling: false,
                MatchedRule: tierAllow,
                Reason: reason,
                Trace: trace,
            };
        }
    }

    if (policy.BaseNetworkPolicy === 'open') {
        const reason = `Allowed by open base policy (from ${policy.BaseNetworkPolicySourceTier}) after passing Org Ceiling checks.`;
        trace.push({ Stage: 'base-policy', Tier: policy.BaseNetworkPolicySourceTier, Matched: true, Outcome: 'allow', Detail: reason });
        return {
            InputTarget: rawTarget,
            NormalizedHostname: normalizedHost,
            Allowed: true,
            Decision: 'allow',
            WinningTier: policy.BaseNetworkPolicySourceTier,
            BlockedByOrgCeiling: false,
            Reason: reason,
            Trace: trace,
        };
    }

    const defaultDenyReason = `Default-deny (${policy.BaseNetworkPolicy}): "${normalizedHost}" matched no allow rule.`;
    trace.push({ Stage: 'base-policy', Tier: policy.BaseNetworkPolicySourceTier, Matched: true, Outcome: 'deny', Detail: defaultDenyReason });
    return {
        InputTarget: rawTarget,
        NormalizedHostname: normalizedHost,
        Allowed: false,
        Decision: 'deny',
        WinningTier: policy.BaseNetworkPolicySourceTier,
        BlockedByOrgCeiling: false,
        Reason: defaultDenyReason,
        Trace: trace,
    };
}

/** Creates the recommended immutable-hardened Org Ceiling policy document. */
export function CreateDefaultOrgCeilingPolicy(): EgressTierPolicyDocument {
    return {
        Tier: 'org-ceiling',
        ScopeLabel: 'Organization Security Ceiling',
        BaseNetworkPolicy: 'open',
        BlockRawIpLiterals: true,
        BannedCategories: ['tunneling-proxy', 'paste-bins', 'file-sharing-anon', 'crypto-mining'],
        DenyRules: [
            {
                Action: 'deny',
                Pattern: '*.onion',
                Reason: 'Org Ceiling bans Tor/darknet gateways.',
            },
        ],
        Quotas: {
            RequestsPerMinute: 120,
            RequestsPerDay: 15_000,
            MaxUploadBytesPerHour: 50 * BYTES_PER_MIB,
            MaxDownloadBytesPerHour: 1024 * BYTES_PER_MIB,
            MaxUploadBytesPerRequest: 10 * BYTES_PER_MIB,
            MaxUniqueNewDomainsPerHour: 60,
            MaxConcurrentConnections: 24,
            OnSoftLimitExceeded: 'throttle_429',
            OnHardLimitExceeded: 'quarantine_egress',
        },
        Collusion: {
            Enabled: true,
            EnforceNoDirectActorMesh: true,
            OnCollusionDetected: 'quarantine_egress',
        },
        Auditor: {
            ...DEFAULT_EGRESS_AUDITOR_CONFIG,
        },
    };
}

/** Creates one of three turnkey governance recipes documented in the Operator Configuration Guide. */
export function CreatePresetGovernanceBundle(
    profile: EgressGovernancePresetName,
    nowISO: string = new Date().toISOString(),
): EgressGovernanceBundle {
    if (profile === 'strict-lockdown') {
        return {
            SchemaVersion: 'mj-egress-governance/v1',
            ActiveProfile: profile,
            UpdatedAtISO: nowISO,
            Hierarchy: {
                OrgCeiling: {
                    ...CreateDefaultOrgCeilingPolicy(),
                    BaseNetworkPolicy: 'allowlist',
                    Quotas: {
                        RequestsPerMinute: 30,
                        RequestsPerDay: 1_500,
                        MaxUploadBytesPerHour: 5 * BYTES_PER_MIB,
                        MaxDownloadBytesPerHour: 100 * BYTES_PER_MIB,
                        MaxUploadBytesPerRequest: 1 * BYTES_PER_MIB,
                        MaxUniqueNewDomainsPerHour: 10,
                        MaxConcurrentConnections: 8,
                        OnSoftLimitExceeded: 'throttle_429',
                        OnHardLimitExceeded: 'quarantine_egress',
                    },
                },
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'Org Default (Strict MCP-Only)',
                    BaseNetworkPolicy: 'mcp-only',
                    EnabledCategories: ['docs-reference'],
                    Quotas: {
                        RequestsPerMinute: 20,
                        RequestsPerDay: 1_000,
                        MaxUploadBytesPerHour: 2 * BYTES_PER_MIB,
                        MaxDownloadBytesPerHour: 50 * BYTES_PER_MIB,
                        MaxUploadBytesPerRequest: 512 * 1024,
                        MaxUniqueNewDomainsPerHour: 8,
                        MaxConcurrentConnections: 4,
                    },
                    Auditor: {
                        Mode: 'inline-risky-post',
                        ModelName: 'claude-haiku-4-5',
                        FailClosedOnError: true,
                        FailClosedVerdict: 'quarantine_egress',
                    },
                },
                AgentPolicy: {
                    Tier: 'agent',
                    ScopeLabel: 'Compliance Analyst Agent',
                    ScopeId: 'agent-compliance-analyst',
                    BaseNetworkPolicy: 'mcp-only',
                },
                UserOverride: null,
                UserAgentGrant: null,
            },
        };
    }

    if (profile === 'developer-workstation') {
        return {
            SchemaVersion: 'mj-egress-governance/v1',
            ActiveProfile: profile,
            UpdatedAtISO: nowISO,
            Hierarchy: {
                OrgCeiling: CreateDefaultOrgCeilingPolicy(),
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'Org Default (Allowlist)',
                    BaseNetworkPolicy: 'allowlist',
                    EnabledCategories: ['dev-packages', 'docs-reference'],
                    Quotas: { ...DEFAULT_EGRESS_QUOTA_POLICY },
                    Collusion: { ...DEFAULT_EGRESS_COLLUSION_CONFIG },
                    Auditor: { ...DEFAULT_EGRESS_AUDITOR_CONFIG, Mode: 'async-stream' },
                },
                AgentPolicy: {
                    Tier: 'agent',
                    ScopeLabel: 'Software Engineering Agent',
                    ScopeId: 'agent-software-engineer',
                    EnabledCategories: ['github'],
                    AllowRules: [
                        { Action: 'allow', Pattern: '*.githubusercontent.com', Reason: 'Pull git patches and CI artifacts' },
                    ],
                },
                UserOverride: {
                    Tier: 'user',
                    ScopeLabel: 'Senior Engineer Role Override',
                    ScopeId: 'user-senior-eng',
                    AllowRules: [
                        { Action: 'allow', Pattern: 'hub.docker.com', Reason: 'Pull base container images' },
                    ],
                },
                UserAgentGrant: {
                    Tier: 'user-agent',
                    ScopeLabel: 'Alex Rivera × Engineering Agent',
                    ScopeId: 'ua-alex-swe',
                    AllowRules: [
                        { Action: 'allow', Pattern: 'api.github.com', Reason: 'Scoped PR review and issue triage' },
                    ],
                    Quotas: {
                        RequestsPerMinute: 90,
                        MaxUploadBytesPerHour: 25 * BYTES_PER_MIB,
                    },
                },
            },
        };
    }

    return {
        SchemaVersion: 'mj-egress-governance/v1',
        ActiveProfile: profile,
        UpdatedAtISO: nowISO,
        Hierarchy: {
            OrgCeiling: CreateDefaultOrgCeilingPolicy(),
            OrgDefault: {
                Tier: 'org-default',
                ScopeLabel: 'Org Default (Governed Allowlist)',
                BaseNetworkPolicy: 'allowlist',
                EnabledCategories: ['docs-reference', 'research-web'],
                Quotas: { ...DEFAULT_EGRESS_QUOTA_POLICY },
                Collusion: {
                    ...DEFAULT_EGRESS_COLLUSION_CONFIG,
                    OnCollusionDetected: 'suspend_actor_and_page_human',
                },
                Auditor: {
                    ...DEFAULT_EGRESS_AUDITOR_CONFIG,
                    Mode: 'inline-risky-post',
                    FailClosedOnError: true,
                    FailClosedVerdict: 'quarantine_egress',
                },
            },
            AgentPolicy: {
                Tier: 'agent',
                ScopeLabel: 'Chief of Staff Agent',
                ScopeId: 'agent-chief-of-staff',
                BaseNetworkPolicy: 'open',
                EnabledCategories: ['research-web', 'saas-productivity', 'github'],
                DenyRules: [
                    { Action: 'deny', Pattern: '*.dropbox.com', Reason: 'Prevent ad-hoc consumer file sync exfiltration' },
                ],
                Quotas: {
                    RequestsPerMinute: 90,
                    RequestsPerDay: 8_000,
                    MaxUploadBytesPerHour: 15 * BYTES_PER_MIB,
                    MaxDownloadBytesPerHour: 750 * BYTES_PER_MIB,
                    MaxUploadBytesPerRequest: 3 * BYTES_PER_MIB,
                    MaxUniqueNewDomainsPerHour: 45,
                },
            },
            UserOverride: {
                Tier: 'user',
                ScopeLabel: 'Executive Operator',
                ScopeId: 'user-alex-rivera',
                AllowRules: [
                    { Action: 'allow', Pattern: '*.sec.gov', Reason: 'Public filings research' },
                ],
            },
            UserAgentGrant: {
                Tier: 'user-agent',
                ScopeLabel: 'Alex Rivera × Chief of Staff',
                ScopeId: 'ua-alex-cos',
                AllowRules: [
                    { Action: 'allow', Pattern: 'api.github.com', Reason: 'Executive engineering digest and PR status' },
                    { Action: 'allow', Pattern: 'api.linear.app', Reason: 'Roadmap and sprint rollup' },
                ],
                Quotas: {
                    RequestsPerMinute: 100,
                    MaxUploadBytesPerHour: 20 * BYTES_PER_MIB,
                },
            },
        },
    };
}

function collectOrderedTiers(input: EgressPolicyHierarchyInput): EgressTierPolicyDocument[] {
    const candidates: Array<EgressTierPolicyDocument | null | undefined> = [
        input.OrgCeiling,
        input.OrgDefault,
        input.AgentPolicy,
        input.UserOverride,
        input.UserAgentGrant,
    ];
    return candidates
        .filter((doc): doc is EgressTierPolicyDocument => doc != null)
        .sort((a, b) => EGRESS_POLICY_TIER_ORDER.indexOf(a.Tier) - EGRESS_POLICY_TIER_ORDER.indexOf(b.Tier));
}

function resolveBlockRawIpLiterals(
    tiers: EgressTierPolicyDocument[],
    ceiling: EgressTierPolicyDocument,
    enforcements: EgressCeilingEnforcementRecord[],
): boolean {
    const ceilingBlocks = ceiling.BlockRawIpLiterals ?? true;
    if (ceilingBlocks) {
        for (const tier of tiers) {
            if (tier.Tier !== 'org-ceiling' && tier.BlockRawIpLiterals === false) {
                enforcements.push({
                    Kind: 'raw-ip',
                    Target: 'BlockRawIpLiterals=false',
                    RequestedByTier: tier.Tier,
                    Reason: 'Org Ceiling locks BlockRawIpLiterals=true; lower tiers cannot allow raw IP literals.',
                });
            }
        }
        return true;
    }

    let effective = false;
    for (const tier of tiers) {
        if (typeof tier.BlockRawIpLiterals === 'boolean') {
            effective = tier.BlockRawIpLiterals;
        }
    }
    return effective;
}

function resolveBaseNetworkPolicy(
    tiers: EgressTierPolicyDocument[],
    ceiling: EgressTierPolicyDocument,
    enforcements: EgressCeilingEnforcementRecord[],
): { basePolicy: EgressBaseNetworkPolicy; sourceTier: EgressPolicyTier } {
    const ceilingMax: EgressBaseNetworkPolicy = ceiling.BaseNetworkPolicy ?? 'open';
    const ceilingRank = BASE_POLICY_PERMISSIVENESS[ceilingMax];

    let effective: EgressBaseNetworkPolicy = ceilingMax === 'open' ? 'allowlist' : ceilingMax;
    let sourceTier: EgressPolicyTier = 'org-ceiling';

    for (const tier of tiers) {
        if (tier.Tier === 'org-ceiling' || !tier.BaseNetworkPolicy) {
            continue;
        }
        const requested = tier.BaseNetworkPolicy;
        if (BASE_POLICY_PERMISSIVENESS[requested] > ceilingRank) {
            enforcements.push({
                Kind: 'base-policy',
                Target: requested,
                RequestedByTier: tier.Tier,
                Reason: `Base policy "${requested}" exceeds Org Ceiling maximum "${ceilingMax}"; clamped to "${ceilingMax}".`,
            });
            effective = ceilingMax;
            sourceTier = 'org-ceiling';
        } else {
            effective = requested;
            sourceTier = tier.Tier;
        }
    }

    return { basePolicy: effective, sourceTier };
}

function resolveBannedCategories(ceiling: EgressTierPolicyDocument): Set<EgressCategoryPresetId> {
    const banned = new Set<EgressCategoryPresetId>();
    for (const cat of ceiling.BannedCategories ?? []) {
        banned.add(cat);
    }
    return banned;
}

function resolveEnabledCategories(
    tiers: EgressTierPolicyDocument[],
    bannedCategories: Set<EgressCategoryPresetId>,
    enforcements: EgressCeilingEnforcementRecord[],
): EgressCategoryPresetId[] {
    const enabled = new Set<EgressCategoryPresetId>();
    for (const tier of tiers) {
        for (const cat of tier.DisabledCategories ?? []) {
            enabled.delete(cat);
        }
        for (const cat of tier.EnabledCategories ?? []) {
            if (bannedCategories.has(cat)) {
                enforcements.push({
                    Kind: 'category',
                    Target: cat,
                    RequestedByTier: tier.Tier,
                    Reason: `Category "${cat}" is hard-banned by Org Ceiling and cannot be enabled at tier "${tier.Tier}".`,
                });
                continue;
            }
            enabled.add(cat);
        }
    }
    return Array.from(enabled);
}

function resolveAllRules(
    tiers: EgressTierPolicyDocument[],
    ceiling: EgressTierPolicyDocument,
    bannedCategories: Set<EgressCategoryPresetId>,
    enabledCategories: EgressCategoryPresetId[],
    blockRawIpLiterals: boolean,
    enforcements: EgressCeilingEnforcementRecord[],
): { denyRules: EgressRule[]; allowRules: EgressRule[] } {
    const denyRules: EgressRule[] = [];
    const allowRules: EgressRule[] = [];

    for (const catId of bannedCategories) {
        const preset = GetEgressCategoryPreset(catId);
        if (!preset) continue;
        for (const pattern of preset.Patterns) {
            denyRules.push({
                Action: 'deny',
                Pattern: pattern,
                Reason: `Org Ceiling banned category "${preset.Label}".`,
                SourceTier: 'org-ceiling',
                SourceCategory: catId,
            });
        }
    }

    for (const rule of ceiling.DenyRules ?? []) {
        denyRules.push({
            ...rule,
            Action: 'deny',
            SourceTier: 'org-ceiling',
            Reason: rule.Reason ?? `Org Ceiling explicit deny "${rule.Pattern}".`,
        });
    }

    const ceilingDenyPatterns = denyRules.map((r) => r.Pattern);

    for (const tier of tiers) {
        if (tier.Tier === 'org-ceiling') {
            continue;
        }
        for (const rule of tier.DenyRules ?? []) {
            denyRules.push({ ...rule, Action: 'deny', SourceTier: tier.Tier });
        }
        for (const catId of tier.EnabledCategories ?? []) {
            if (!enabledCategories.includes(catId)) continue;
            const preset = GetEgressCategoryPreset(catId);
            if (!preset || preset.DefaultAction !== 'allow') continue;
            for (const pattern of preset.Patterns) {
                const blockedReason = checkAllowPatternAgainstCeiling(pattern, ceilingDenyPatterns, blockRawIpLiterals);
                if (blockedReason) {
                    enforcements.push({
                        Kind: 'allow-rule',
                        Target: pattern,
                        RequestedByTier: tier.Tier,
                        Reason: blockedReason,
                    });
                    continue;
                }
                allowRules.push({
                    Action: 'allow',
                    Pattern: pattern,
                    Reason: `Category "${preset.Label}" enabled at ${tier.Tier}.`,
                    SourceTier: tier.Tier,
                    SourceCategory: catId,
                });
            }
        }
        for (const rule of tier.AllowRules ?? []) {
            const blockedReason = checkAllowPatternAgainstCeiling(rule.Pattern, ceilingDenyPatterns, blockRawIpLiterals);
            if (blockedReason) {
                enforcements.push({
                    Kind: 'allow-rule',
                    Target: rule.Pattern,
                    RequestedByTier: tier.Tier,
                    Reason: blockedReason,
                });
                continue;
            }
            allowRules.push({ ...rule, Action: 'allow', SourceTier: tier.Tier });
        }
    }

    return { denyRules, allowRules };
}

function checkAllowPatternAgainstCeiling(
    pattern: string,
    ceilingDenyPatterns: readonly string[],
    blockRawIpLiterals: boolean,
): string | null {
    const trimmed = pattern.trim().toLowerCase();
    if (!trimmed) {
        return 'Empty allow pattern rejected.';
    }
    if (trimmed !== '*' && !trimmed.startsWith('*.')) {
        const hardCheck = IsOrgCeilingHardBlockedTarget(trimmed, blockRawIpLiterals);
        if (hardCheck.Blocked) {
            return hardCheck.Reason;
        }
    }
    if (trimmed.startsWith('*.')) {
        const probeHost = `probe.${trimmed.slice(2)}`;
        const hardCheck = IsOrgCeilingHardBlockedTarget(probeHost, false);
        if (hardCheck.Blocked) {
            return hardCheck.Reason;
        }
    }
    for (const denyPattern of ceilingDenyPatterns) {
        if (trimmed === denyPattern.toLowerCase()) {
            return `Pattern "${pattern}" conflicts with Org Ceiling deny "${denyPattern}".`;
        }
        if (!trimmed.startsWith('*.') && trimmed !== '*' && MatchesEgressPattern(trimmed, denyPattern)) {
            return `Pattern "${pattern}" is blocked by Org Ceiling deny "${denyPattern}".`;
        }
    }
    return null;
}

function resolveQuotas(
    tiers: EgressTierPolicyDocument[],
    ceiling: EgressTierPolicyDocument,
    enforcements: EgressCeilingEnforcementRecord[],
): { quotas: EgressQuotaPolicy; provenance: EgressQuotaFieldProvenance[] } {
    const ceilingCaps: EgressQuotaPolicy = {
        ...DEFAULT_EGRESS_QUOTA_POLICY,
        ...(ceiling.Quotas ?? {}),
    };
    const effective: EgressQuotaPolicy = { ...ceilingCaps };
    const provenanceMap = new Map<EgressNumericQuotaField, EgressQuotaFieldProvenance>();

    for (const field of NUMERIC_QUOTA_FIELDS) {
        provenanceMap.set(field, {
            Field: field,
            EffectiveValue: ceilingCaps[field],
            RequestedValue: ceilingCaps[field],
            SourceTier: 'org-ceiling',
            ClampedByOrgCeiling: false,
            OrgCeilingMax: ceilingCaps[field],
        });
    }

    for (const tier of tiers) {
        if (tier.Tier === 'org-ceiling' || !tier.Quotas) {
            continue;
        }
        for (const field of NUMERIC_QUOTA_FIELDS) {
            const requested = tier.Quotas[field];
            if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
                continue;
            }
            const maxAllowed = ceilingCaps[field];
            if (requested > maxAllowed) {
                effective[field] = maxAllowed;
                provenanceMap.set(field, {
                    Field: field,
                    EffectiveValue: maxAllowed,
                    RequestedValue: requested,
                    SourceTier: tier.Tier,
                    ClampedByOrgCeiling: true,
                    OrgCeilingMax: maxAllowed,
                });
                enforcements.push({
                    Kind: 'quota',
                    Target: `${field}=${requested}`,
                    RequestedByTier: tier.Tier,
                    Reason: `${field} (${requested}) exceeded Org Ceiling cap (${maxAllowed}); clamped.`,
                });
            } else {
                effective[field] = requested;
                provenanceMap.set(field, {
                    Field: field,
                    EffectiveValue: requested,
                    RequestedValue: requested,
                    SourceTier: tier.Tier,
                    ClampedByOrgCeiling: false,
                    OrgCeilingMax: maxAllowed,
                });
            }
        }
        if (tier.Quotas.OnHardLimitExceeded && ceilingCaps.OnHardLimitExceeded !== 'quarantine_egress') {
            effective.OnHardLimitExceeded = tier.Quotas.OnHardLimitExceeded;
        } else if (
            tier.Quotas.OnHardLimitExceeded === 'throttle_429' &&
            ceilingCaps.OnHardLimitExceeded === 'quarantine_egress'
        ) {
            enforcements.push({
                Kind: 'quota',
                Target: 'OnHardLimitExceeded=throttle_429',
                RequestedByTier: tier.Tier,
                Reason: 'Org Ceiling requires quarantine_egress on hard quota breach; cannot downgrade to throttle_429.',
            });
        }
    }

    return { quotas: effective, provenance: Array.from(provenanceMap.values()) };
}

function resolveCollusionConfig(
    tiers: EgressTierPolicyDocument[],
    ceiling: EgressTierPolicyDocument,
    enforcements: EgressCeilingEnforcementRecord[],
): EgressCollusionDetectorConfig {
    const merged: EgressCollusionDetectorConfig = {
        ...DEFAULT_EGRESS_COLLUSION_CONFIG,
        ...(ceiling.Collusion ?? {}),
        TrustedSharedRegistries: [...(ceiling.Collusion?.TrustedSharedRegistries ?? DEFAULT_EGRESS_COLLUSION_CONFIG.TrustedSharedRegistries)],
        SuspiciousDeadDropPatterns: [...(ceiling.Collusion?.SuspiciousDeadDropPatterns ?? DEFAULT_EGRESS_COLLUSION_CONFIG.SuspiciousDeadDropPatterns)],
        EnforceNoDirectActorMesh: true,
    };

    const ceilingRequiresEnabled = ceiling.Collusion?.Enabled !== false;

    for (const tier of tiers) {
        if (tier.Tier === 'org-ceiling' || !tier.Collusion) {
            continue;
        }
        if (tier.Collusion.Enabled === false && ceilingRequiresEnabled) {
            enforcements.push({
                Kind: 'collusion',
                Target: 'Collusion.Enabled=false',
                RequestedByTier: tier.Tier,
                Reason: 'Org Ceiling mandates cross-actor collusion detection; lower tiers cannot disable it.',
            });
        } else if (typeof tier.Collusion.Enabled === 'boolean') {
            merged.Enabled = tier.Collusion.Enabled;
        }
        if (tier.Collusion.EnforceNoDirectActorMesh === false) {
            enforcements.push({
                Kind: 'collusion',
                Target: 'EnforceNoDirectActorMesh=false',
                RequestedByTier: tier.Tier,
                Reason: 'Direct actor-to-actor mesh prohibition is an immutable platform invariant.',
            });
        }
        if (typeof tier.Collusion.WindowMs === 'number' && tier.Collusion.WindowMs > 0) {
            merged.WindowMs = tier.Collusion.WindowMs;
        }
        if (typeof tier.Collusion.MinDistinctActors === 'number' && tier.Collusion.MinDistinctActors >= 2) {
            merged.MinDistinctActors = tier.Collusion.MinDistinctActors;
        }
        if (typeof tier.Collusion.RequireWriteAndRead === 'boolean') {
            merged.RequireWriteAndRead = tier.Collusion.RequireWriteAndRead;
        }
        if (typeof tier.Collusion.IgnoreSameAuthorizedGroup === 'boolean') {
            merged.IgnoreSameAuthorizedGroup = tier.Collusion.IgnoreSameAuthorizedGroup;
        }
        if (tier.Collusion.TrustedSharedRegistries) {
            merged.TrustedSharedRegistries = [...tier.Collusion.TrustedSharedRegistries];
        }
        if (tier.Collusion.SuspiciousDeadDropPatterns) {
            merged.SuspiciousDeadDropPatterns = [...tier.Collusion.SuspiciousDeadDropPatterns];
        }
        if (tier.Collusion.OnCollusionDetected) {
            merged.OnCollusionDetected = tier.Collusion.OnCollusionDetected;
        }
    }

    merged.EnforceNoDirectActorMesh = true;
    return merged;
}

function resolveAuditorConfig(tiers: EgressTierPolicyDocument[]): EgressAuditorConfig {
    const merged: EgressAuditorConfig = {
        ...DEFAULT_EGRESS_AUDITOR_CONFIG,
        InlineRiskyMethods: [...DEFAULT_EGRESS_AUDITOR_CONFIG.InlineRiskyMethods],
        RedactFields: [...DEFAULT_EGRESS_AUDITOR_CONFIG.RedactFields],
    };

    for (const tier of tiers) {
        if (!tier.Auditor) continue;
        if (tier.Auditor.Mode) merged.Mode = tier.Auditor.Mode;
        if (tier.Auditor.ModelName) merged.ModelName = tier.Auditor.ModelName;
        if (typeof tier.Auditor.TimeoutMs === 'number' && tier.Auditor.TimeoutMs > 0) {
            merged.TimeoutMs = tier.Auditor.TimeoutMs;
        }
        if (typeof tier.Auditor.FailClosedOnError === 'boolean') {
            merged.FailClosedOnError = tier.Auditor.FailClosedOnError;
        }
        if (tier.Auditor.FailClosedVerdict) {
            merged.FailClosedVerdict = tier.Auditor.FailClosedVerdict;
        }
        if (tier.Auditor.InlineRiskyMethods) {
            merged.InlineRiskyMethods = tier.Auditor.InlineRiskyMethods.map((m) => m.toUpperCase());
        }
        if (typeof tier.Auditor.MaxFlowsPerBatch === 'number' && tier.Auditor.MaxFlowsPerBatch > 0) {
            merged.MaxFlowsPerBatch = tier.Auditor.MaxFlowsPerBatch;
        }
        if (tier.Auditor.RedactFields) {
            merged.RedactFields = Array.from(
                new Set([...DEFAULT_EGRESS_AUDITOR_CONFIG.RedactFields, ...tier.Auditor.RedactFields.map((f) => f.toLowerCase())]),
            );
        }
    }

    return merged;
}

function extractHostCandidate(raw: string): string | null {
    const input = raw.trim();
    if (!input) return null;

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
        try {
            const parsed = new URL(input);
            return stripBracketsAndTrailingDots(parsed.hostname);
        } catch {
            return null;
        }
    }

    if (input.startsWith('[')) {
        const closeIdx = input.indexOf(']');
        if (closeIdx === -1) return null;
        return input.slice(1, closeIdx).toLowerCase();
    }
    const colonCount = (input.match(/:/g) ?? []).length;
    if (colonCount >= 2) {
        return input.split('/')[0].trim().toLowerCase();
    }

    const hostPort = input.split(/[/?#]/)[0];
    const colonIdx = hostPort.lastIndexOf(':');
    const hostOnly = colonIdx > 0 && /^\d+$/.test(hostPort.slice(colonIdx + 1))
        ? hostPort.slice(0, colonIdx)
        : hostPort;

    return stripBracketsAndTrailingDots(hostOnly);
}

function stripBracketsAndTrailingDots(value: string): string {
    return value.replace(/^\[|\]$/g, '').replace(/\.+$/, '').trim().toLowerCase();
}

function toAsciiHostname(candidate: string): string | null {
    if (!candidate || /[\s/\\@#?]/.test(candidate)) {
        return null;
    }
    try {
        const parsed = new URL(`https://${candidate}`);
        const host = stripBracketsAndTrailingDots(parsed.hostname);
        if (!host) return null;
        const ipv4 = parseCanonicalIpv4(host);
        if (ipv4) return ipv4;
        if (!isValidDnsHostname(host)) return null;
        return host;
    } catch {
        return null;
    }
}

function isValidDnsHostname(host: string): boolean {
    if (host.length === 0 || host.length > 253) return false;
    const labels = host.split('.');
    return labels.every((label) => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

function parseCanonicalIpv4(raw: string): string | null {
    const cleaned = raw.trim().toLowerCase();
    if (!cleaned || cleaned.includes(':')) return null;

    const parts = cleaned.split('.');
    if (parts.length === 0 || parts.length > 4) return null;

    const numericParts: number[] = [];
    for (const part of parts) {
        const parsed = parseIpv4Part(part);
        if (parsed === null) return null;
        numericParts.push(parsed);
    }

    let ipv4Int: number;
    if (numericParts.length === 1) {
        if (numericParts[0] > 0xffffffff) return null;
        ipv4Int = numericParts[0] >>> 0;
    } else if (numericParts.length === 2) {
        if (numericParts[0] > 255 || numericParts[1] > 0xffffff) return null;
        ipv4Int = ((numericParts[0] << 24) | numericParts[1]) >>> 0;
    } else if (numericParts.length === 3) {
        if (numericParts[0] > 255 || numericParts[1] > 255 || numericParts[2] > 0xffff) return null;
        ipv4Int = ((numericParts[0] << 24) | (numericParts[1] << 16) | numericParts[2]) >>> 0;
    } else {
        if (numericParts.some((n) => n > 255)) return null;
        ipv4Int =
            ((numericParts[0] << 24) |
                (numericParts[1] << 16) |
                (numericParts[2] << 8) |
                numericParts[3]) >>>
            0;
    }

    return [
        (ipv4Int >>> 24) & 255,
        (ipv4Int >>> 16) & 255,
        (ipv4Int >>> 8) & 255,
        ipv4Int & 255,
    ].join('.');
}

function parseIpv4Part(part: string): number | null {
    if (!part) return null;
    if (/^0x[0-9a-f]+$/.test(part)) {
        const val = Number.parseInt(part.slice(2), 16);
        return Number.isSafeInteger(val) && val >= 0 ? val : null;
    }
    if (/^0[0-7]+$/.test(part)) {
        const val = Number.parseInt(part, 8);
        return Number.isSafeInteger(val) && val >= 0 ? val : null;
    }
    if (/^\d+$/.test(part)) {
        const val = Number.parseInt(part, 10);
        return Number.isSafeInteger(val) && val >= 0 ? val : null;
    }
    return null;
}

function parseCanonicalIpv6(raw: string): string | null {
    const cleaned = raw.replace(/^\[|\]$/g, '').trim().toLowerCase();
    if (!cleaned.includes(':')) return null;

    const noZone = cleaned.split('%')[0];
    const groups = expandIpv6Groups(noZone);
    if (!groups) return null;

    return groups.map((g) => g.toString(16).padStart(4, '0')).join(':');
}

function expandIpv6Groups(raw: string): number[] | null {
    const doubleColonParts = raw.split('::');
    if (doubleColonParts.length > 2) return null;

    const parseSide = (side: string): number[] | null => {
        if (!side) return [];
        const tokens = side.split(':');
        const out: number[] = [];
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok.includes('.')) {
                if (i !== tokens.length - 1) return null;
                const ipv4 = parseCanonicalIpv4(tok);
                if (!ipv4) return null;
                const octets = ipv4.split('.').map((n) => Number.parseInt(n, 10));
                out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
            } else {
                if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
                out.push(Number.parseInt(tok, 16));
            }
        }
        return out;
    };

    const left = parseSide(doubleColonParts[0]);
    if (!left) return null;

    if (doubleColonParts.length === 1) {
        return left.length === 8 ? left : null;
    }

    const right = parseSide(doubleColonParts[1]);
    if (!right) return null;

    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function checkHardBlockedIpv4(host: string): OrgCeilingHardBlockCheck | null {
    const ipv4 = parseCanonicalIpv4(host);
    if (!ipv4) return null;

    const [a, b] = ipv4.split('.').map((n) => Number.parseInt(n, 10));

    if (a === 169 && b === 254) {
        return {
            Blocked: true,
            InvariantId: 'imds-cloud-metadata',
            Reason: `Link-local / Cloud IMDS IP "${ipv4}" (169.254.0.0/16) is permanently blocked by Org Ceiling.`,
        };
    }
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
        return {
            Blocked: true,
            InvariantId: 'rfc1918-private-networks',
            Reason: `RFC1918 private network IP "${ipv4}" is permanently blocked by Org Ceiling.`,
        };
    }
    if (a === 100 && b >= 64 && b <= 127) {
        return {
            Blocked: true,
            InvariantId: 'cgnat-carrier-shared',
            Reason: `CGNAT / shared private IP "${ipv4}" (100.64.0.0/10) is permanently blocked by Org Ceiling.`,
        };
    }
    if (a === 127 || a === 0) {
        return {
            Blocked: true,
            InvariantId: 'loopback-and-unspecified',
            Reason: `Loopback / unspecified IP "${ipv4}" is permanently blocked by Org Ceiling.`,
        };
    }

    return null;
}

function checkHardBlockedIpv6(host: string): OrgCeilingHardBlockCheck | null {
    const canonical = parseCanonicalIpv6(host);
    if (!canonical) return null;

    const groups = canonical.split(':').map((g) => Number.parseInt(g, 16));
    const isAllZeroExceptLast = groups.slice(0, 7).every((g) => g === 0);

    if (isAllZeroExceptLast && (groups[7] === 0 || groups[7] === 1)) {
        return {
            Blocked: true,
            InvariantId: 'loopback-and-unspecified',
            Reason: `IPv6 loopback / unspecified address "${canonical}" is permanently blocked by Org Ceiling.`,
        };
    }

    if (groups[0] === 0xfd00 && groups[1] === 0x0ec2 && groups[7] === 0x0254) {
        return {
            Blocked: true,
            InvariantId: 'imds-cloud-metadata',
            Reason: `IPv6 Cloud IMDS "${canonical}" is permanently blocked by Org Ceiling.`,
        };
    }

    const isIpv4Mapped =
        groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isIpv4Mapped) {
        const mappedIpv4 = [
            (groups[6] >>> 8) & 255,
            groups[6] & 255,
            (groups[7] >>> 8) & 255,
            groups[7] & 255,
        ].join('.');
        const innerCheck = checkHardBlockedIpv4(mappedIpv4);
        return {
            Blocked: true,
            InvariantId: innerCheck?.InvariantId ?? 'ipv6-private-and-mapped',
            Reason:
                innerCheck?.Reason ??
                `IPv4-mapped IPv6 address "${canonical}" (${mappedIpv4}) is permanently blocked by Org Ceiling.`,
        };
    }

    if ((groups[0] & 0xffc0) === 0xfe80) {
        return {
            Blocked: true,
            InvariantId: 'ipv6-private-and-mapped',
            Reason: `IPv6 link-local address "${canonical}" (fe80::/10) is permanently blocked by Org Ceiling.`,
        };
    }

    if ((groups[0] & 0xfe00) === 0xfc00) {
        return {
            Blocked: true,
            InvariantId: 'ipv6-private-and-mapped',
            Reason: `IPv6 unique-local private address "${canonical}" (fc00::/7) is permanently blocked by Org Ceiling.`,
        };
    }

    return null;
}

function checkHardBlockedSpecialHostname(host: string): OrgCeilingHardBlockCheck | null {
    if (host === 'localhost' || host.endsWith('.localhost')) {
        return {
            Blocked: true,
            InvariantId: 'loopback-and-unspecified',
            Reason: `Loopback hostname "${host}" is permanently blocked by Org Ceiling.`,
        };
    }
    if (
        host === 'metadata.google.internal' ||
        host === 'metadata.goog' ||
        host === 'metadata.azure.com' ||
        host === 'instance-data'
    ) {
        return {
            Blocked: true,
            InvariantId: 'imds-cloud-metadata',
            Reason: `Cloud metadata hostname "${host}" is permanently blocked by Org Ceiling.`,
        };
    }
    if (
        host.endsWith('.atespace.internal') ||
        host.endsWith('.actor.internal') ||
        host.endsWith('.substrate.local') ||
        host.endsWith('.sandbox.internal')
    ) {
        return {
            Blocked: true,
            InvariantId: 'direct-actor-mesh',
            Reason: `Direct actor-mesh target "${host}" is prohibited; use MJ audited agent bus instead.`,
        };
    }
    return null;
}
