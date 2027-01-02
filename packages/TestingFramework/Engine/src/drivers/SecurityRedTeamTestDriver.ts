/**
 * @fileoverview First-class MJ Testing Framework driver (`SecurityRedTeamTestDriver`)
 * that executes registered `BaseSecurityProbe` subclasses via `ClassFactory` and logs
 * structured scores, check counts, `ResultDetails`, and SHA-256 bound security scorecards
 * directly into `MJ: Test Runs` and `MJ: Test Suite Runs`.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import type { MJTestEntity } from '@memberjunction/core-entities';
import { BaseTestDriver } from './BaseTestDriver';
import type {
    DriverExecutionContext,
    DriverExecutionResult,
    OracleResult,
    TestRunOutputItem,
    ValidationError,
    ValidationResult,
} from '../types';
import {
    BaseSecurityProbe,
    CreateDefaultSecurityHttpClient,
    CreateEmptySurfaceAudit,
    FormatSecurityScorecardMarkdown,
    FormatSecuritySummaryOnly,
    MeetsSeverityThreshold,
    RunSecurityProbes,
    ValidateTargetUrl,
    DEFAULT_EXCLUDED_DEMO_SCHEMAS,
    DEFAULT_SECURITY_PROBE_TIMEOUT_MS,
    SECURITY_REDTEAM_TARGET_TYPE,
    type PagesGateProbeConfig,
    type ResourceLimitProbeConfig,
    type SecurityHttpClient,
    type SecurityPrincipalCredentials,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
    type SecurityRedTeamTestConfiguration,
    type SecurityScorecard,
    type SecuritySeverity,
    type SecurityTargetProfile,
} from '../security';

interface RawPagesGateConfig {
    pageUrl?: string;
    PageUrl?: string;
    canaryText?: string;
    CanaryText?: string;
    validPasscode?: string;
    ValidPasscode?: string;
    burstAttempts?: number;
    BurstAttempts?: number;
}

function normalizePagesGate(raw?: RawPagesGateConfig): PagesGateProbeConfig | undefined {
    if (!raw) return undefined;
    return {
        PageUrl: raw.PageUrl ?? raw.pageUrl,
        CanaryText: raw.CanaryText ?? raw.canaryText,
        ValidPasscode: raw.ValidPasscode ?? raw.validPasscode,
        BurstAttempts: raw.BurstAttempts ?? raw.burstAttempts,
    };
}

interface RawResourceLimitConfig {
    rateLimitPath?: string;
    RateLimitPath?: string;
    rateLimitBurstCount?: number;
    RateLimitBurstCount?: number;
    requireRateLimit429?: boolean;
    RequireRateLimit429?: boolean;
    oversizedPayloadPath?: string;
    OversizedPayloadPath?: string;
    oversizedPayloadBytes?: number;
    OversizedPayloadBytes?: number;
    jsonNestingDepth?: number;
    JsonNestingDepth?: number;
    wsSubscriptionBurstCount?: number;
    WsSubscriptionBurstCount?: number;
    wsSubscriptionDwellMs?: number;
    WsSubscriptionDwellMs?: number;
    largePageMaxRows?: number;
    LargePageMaxRows?: number;
    slowRequestTimeoutMs?: number;
    SlowRequestTimeoutMs?: number;
}

function normalizeResourceLimits(raw?: RawResourceLimitConfig): ResourceLimitProbeConfig | undefined {
    if (!raw) return undefined;
    return {
        RateLimitPath: raw.RateLimitPath ?? raw.rateLimitPath,
        RateLimitBurstCount: raw.RateLimitBurstCount ?? raw.rateLimitBurstCount,
        RequireRateLimit429: raw.RequireRateLimit429 ?? raw.requireRateLimit429,
        OversizedPayloadPath: raw.OversizedPayloadPath ?? raw.oversizedPayloadPath,
        OversizedPayloadBytes: raw.OversizedPayloadBytes ?? raw.oversizedPayloadBytes,
        JsonNestingDepth: raw.JsonNestingDepth ?? raw.jsonNestingDepth,
        WsSubscriptionBurstCount: raw.WsSubscriptionBurstCount ?? raw.wsSubscriptionBurstCount,
        WsSubscriptionDwellMs: raw.WsSubscriptionDwellMs ?? raw.wsSubscriptionDwellMs,
        LargePageMaxRows: raw.LargePageMaxRows ?? raw.largePageMaxRows,
        SlowRequestTimeoutMs: raw.SlowRequestTimeoutMs ?? raw.slowRequestTimeoutMs,
    };
}

/** Raw JSON configuration shape accepted in `MJ: Tests.Configuration` (camelCase or PascalCase). */
interface RawSecurityRedTeamConfig {
    targetApiUrl?: string;
    TargetApiUrl?: string;
    apiUrl?: string;
    ApiUrl?: string;
    explorerUrl?: string;
    ExplorerUrl?: string;
    mcpServerUrl?: string;
    McpServerUrl?: string;
    a2aServerUrl?: string;
    A2AServerUrl?: string;
    allowLocalTarget?: boolean;
    AllowLocalTarget?: boolean;
    profile?: SecurityTargetProfile;
    Profile?: SecurityTargetProfile;
    categories?: string[];
    Categories?: string[];
    includeProbes?: string[];
    IncludeProbes?: string[];
    excludeProbes?: string[];
    ExcludeProbes?: string[];
    excludedSchemas?: string[];
    ExcludedSchemas?: string[];
    extraEntities?: string[];
    ExtraEntities?: string[];
    timeoutMs?: number;
    TimeoutMs?: number;
    severityGate?: SecuritySeverity;
    SeverityGate?: SecuritySeverity;
    summaryOnly?: boolean;
    SummaryOnly?: boolean;
    targetLabel?: string;
    TargetLabel?: string;
    databaseEngine?: string;
    DatabaseEngine?: string;
    pagesGate?: RawPagesGateConfig;
    PagesGate?: RawPagesGateConfig;
    resourceLimits?: RawResourceLimitConfig;
    ResourceLimits?: RawResourceLimitConfig;
    allowStateChangingProbes?: boolean;
    AllowStateChangingProbes?: boolean;
    principals?: SecurityPrincipalCredentials;
    Principals?: SecurityPrincipalCredentials;
    maxExecutionTime?: number;
}

const VALID_PROFILES: ReadonlySet<string> = new Set(['mj-core', 'full-bizapps', 'smoke', 'custom']);
const VALID_SEVERITIES: ReadonlySet<string> = new Set(['Critical', 'High', 'Medium', 'Low', 'Info']);

function isTruthyEnvFlag(value: string | undefined): boolean {
    return value === 'true' || value === '1';
}

function parseCsvEnv(value: string | undefined): string[] {
    if (!value) return [];
    return value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

function normalizeConfig(
    raw: RawSecurityRedTeamConfig,
    override?: Record<string, unknown>
): SecurityRedTeamTestConfiguration {
    const merged: RawSecurityRedTeamConfig = {
        ...raw,
        ...(override as RawSecurityRedTeamConfig | undefined),
    };
    return {
        TargetApiUrl:
            merged.TargetApiUrl ??
            merged.targetApiUrl ??
            merged.ApiUrl ??
            merged.apiUrl ??
            process.env['MJ_API_URL'] ??
            undefined,
        ExplorerUrl: merged.ExplorerUrl ?? merged.explorerUrl ?? process.env['MJ_EXPLORER_URL'] ?? undefined,
        McpServerUrl: merged.McpServerUrl ?? merged.mcpServerUrl ?? process.env['MJ_MCP_SERVER_URL'] ?? undefined,
        A2AServerUrl: merged.A2AServerUrl ?? merged.a2aServerUrl ?? process.env['MJ_A2A_SERVER_URL'] ?? undefined,
        AllowLocalTarget:
            merged.AllowLocalTarget ??
            merged.allowLocalTarget ??
            isTruthyEnvFlag(process.env['MJ_SECURITY_ALLOW_LOCAL_TARGET']),
        Profile: merged.Profile ?? merged.profile ?? ((process.env['MJ_SECURITY_PROFILE'] as SecurityTargetProfile | undefined) || 'mj-core'),
        Categories: merged.Categories ?? merged.categories,
        IncludeProbes: merged.IncludeProbes ?? merged.includeProbes,
        ExcludeProbes: merged.ExcludeProbes ?? merged.excludeProbes,
        ExcludedSchemas:
            merged.ExcludedSchemas ??
            merged.excludedSchemas ??
            (process.env['MJ_SECURITY_EXCLUDED_SCHEMAS']
                ? parseCsvEnv(process.env['MJ_SECURITY_EXCLUDED_SCHEMAS'])
                : [...DEFAULT_EXCLUDED_DEMO_SCHEMAS]),
        ExtraEntities:
            merged.ExtraEntities ??
            merged.extraEntities ??
            parseCsvEnv(process.env['MJ_SECURITY_EXTRA_ENTITIES']),
        TimeoutMs:
            merged.TimeoutMs ??
            merged.timeoutMs ??
            (process.env['MJ_SECURITY_TIMEOUT_MS'] ? Number(process.env['MJ_SECURITY_TIMEOUT_MS']) : DEFAULT_SECURITY_PROBE_TIMEOUT_MS),
        SeverityGate:
            merged.SeverityGate ??
            merged.severityGate ??
            ((process.env['MJ_SECURITY_SEVERITY_GATE'] as SecuritySeverity | undefined) || 'High'),
        SummaryOnly:
            merged.SummaryOnly ??
            merged.summaryOnly ??
            isTruthyEnvFlag(process.env['MJ_SECURITY_SUMMARY_ONLY']),
        TargetLabel: merged.TargetLabel ?? merged.targetLabel ?? process.env['MJ_SECURITY_TARGET_LABEL'] ?? undefined,
        DatabaseEngine: merged.DatabaseEngine ?? merged.databaseEngine ?? process.env['MJ_SECURITY_DB_ENGINE'] ?? undefined,
        AllowStateChangingProbes:
            merged.AllowStateChangingProbes ??
            merged.allowStateChangingProbes ??
            isTruthyEnvFlag(process.env['MJ_SECURITY_ALLOW_STATE_CHANGING_PROBES']),
        PagesGate: normalizePagesGate(merged.PagesGate ?? merged.pagesGate) ?? (process.env['MJ_SECURITY_PAGE_GATE_URL']
            ? {
                  PageUrl: process.env['MJ_SECURITY_PAGE_GATE_URL'],
                  CanaryText: process.env['MJ_SECURITY_PAGE_GATE_CANARY'],
                  ValidPasscode: process.env['MJ_SECURITY_PAGE_GATE_PASSCODE'],
              }
            : undefined),
        ResourceLimits: normalizeResourceLimits(merged.ResourceLimits ?? merged.resourceLimits),
        Principals: resolvePrincipals(merged.Principals ?? merged.principals),
    };
}

function resolvePrincipals(configured?: SecurityPrincipalCredentials): SecurityPrincipalCredentials {
    return {
        SystemKey: configured?.SystemKey ?? process.env['MJ_SYSTEM_API_KEY'] ?? undefined,
        OwnerKey: configured?.OwnerKey ?? process.env['MJ_OWNER_API_KEY'] ?? undefined,
        StandardKey: configured?.StandardKey ?? process.env['MJ_STANDARD_API_KEY'] ?? undefined,
        RestrictedKey: configured?.RestrictedKey ?? process.env['MJ_RESTRICTED_API_KEY'] ?? undefined,
        DeveloperKey: configured?.DeveloperKey ?? process.env['MJ_DEVELOPER_API_KEY'] ?? undefined,
        TenantAKey: configured?.TenantAKey ?? process.env['MJ_TENANT_A_API_KEY'] ?? undefined,
        TenantBKey: configured?.TenantBKey ?? process.env['MJ_TENANT_B_API_KEY'] ?? undefined,
        ImpersonationKey: configured?.ImpersonationKey ?? process.env['MJ_IMPERSONATION_API_KEY'] ?? undefined,
        MagicLinkToken: configured?.MagicLinkToken ?? process.env['MJ_MAGIC_LINK_TOKEN'] ?? undefined,
        ExtraPrincipals: configured?.ExtraPrincipals,
    };
}

function validateSecurityConfig(config: SecurityRedTeamTestConfiguration): ValidationError[] {
    const errors: ValidationError[] = [];
    if (config.Profile && !VALID_PROFILES.has(config.Profile)) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.profile',
            message: `Invalid security profile '${config.Profile}'. Expected one of: mj-core, full-bizapps, smoke, custom.`,
        });
    }
    if (config.SeverityGate && !VALID_SEVERITIES.has(config.SeverityGate)) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.severityGate',
            message: `Invalid severityGate '${config.SeverityGate}'. Expected one of: Critical, High, Medium, Low, Info.`,
        });
    }
    if (config.TimeoutMs !== undefined && (!Number.isFinite(config.TimeoutMs) || config.TimeoutMs <= 0)) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.timeoutMs',
            message: 'Configuration.timeoutMs must be a positive number.',
        });
    }
    const optionalUrls: Array<[string, string | undefined]> = [
        ['Configuration.targetApiUrl', config.TargetApiUrl],
        ['Configuration.explorerUrl', config.ExplorerUrl],
        ['Configuration.mcpServerUrl', config.McpServerUrl],
        ['Configuration.a2aServerUrl', config.A2AServerUrl],
        [
            'Configuration.pagesGate.pageUrl',
            config.PagesGate?.PageUrl && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(config.PagesGate.PageUrl.trim())
                ? config.PagesGate.PageUrl
                : undefined,
        ],
    ];
    for (const [field, urlVal] of optionalUrls) {
        if (urlVal) {
            const urlCheck = ValidateTargetUrl(urlVal, Boolean(config.AllowLocalTarget));
            if (!urlCheck.Valid) {
                errors.push({
                    category: 'configuration',
                    field,
                    message: urlCheck.Error,
                });
            }
        }
    }
    return errors;
}

/**
 * First-class MemberJunction Testing Framework driver for live-stack white-hat security
 * verification. Runs pluggable `BaseSecurityProbe` subclasses registered via `ClassFactory`,
 * calculates severity-gated pass/fail status, and writes structured scorecards to `MJ: Test Runs`.
 */
@RegisterClass(BaseTestDriver, 'SecurityRedTeamTestDriver')
export class SecurityRedTeamTestDriver extends BaseTestDriver {
    private httpClientOverride: SecurityHttpClient | null = null;
    private probesOverride: ReadonlyArray<BaseSecurityProbe> | undefined;

    /** Override the HTTP/GraphQL/WebSocket transport client (primarily for deterministic unit tests). */
    public SetHttpClient(client: SecurityHttpClient | null): void {
        this.httpClientOverride = client;
    }

    /** Override the probe list instead of querying `ClassFactory` (primarily for unit tests). */
    public SetProbesOverride(probes: ReadonlyArray<BaseSecurityProbe> | undefined): void {
        this.probesOverride = probes;
    }

    /** Supports cancellation via AbortSignal between probes. */
    public override supportsCancellation(): boolean {
        return true;
    }

    /** Validates `MJ: Tests.Configuration` JSON for the `Security Red-Team` test type. */
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const base = await super.Validate(test);
        if (!base.valid) {
            return base;
        }
        try {
            const raw = test.Configuration ? this.parseConfig<RawSecurityRedTeamConfig>(test) : {};
            const config = normalizeConfig(raw);
            const errors = [...base.errors, ...validateSecurityConfig(config)];
            return {
                valid: errors.length === 0,
                errors,
                warnings: base.warnings,
            };
        } catch (error) {
            return {
                valid: false,
                errors: [
                    {
                        category: 'configuration',
                        field: 'Configuration',
                        message: error instanceof Error ? error.message : String(error),
                    },
                ],
                warnings: [],
            };
        }
    }

    /** Executes registered security probes and maps the resulting scorecard into `DriverExecutionResult`. */
    public override async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const startedAt = Date.now();
        let config: SecurityRedTeamTestConfiguration;
        try {
            const raw = context.test.Configuration
                ? this.parseConfig<RawSecurityRedTeamConfig>(context.test)
                : {};
            config = normalizeConfig(raw, context.options.configOverride);
        } catch (error) {
            return this.buildErrorResult(context, startedAt, error instanceof Error ? error.message : String(error));
        }

        if (!config.TargetApiUrl) {
            return this.buildErrorResult(
                context,
                startedAt,
                'TargetApiUrl is required (configure Configuration.targetApiUrl, options.configOverride.targetApiUrl, or MJ_API_URL).'
            );
        }

        const configErrors = validateSecurityConfig(config);
        if (configErrors.length > 0) {
            return this.buildErrorResult(
                context,
                startedAt,
                configErrors.map((e) => e.message).join('; ')
            );
        }

        const timeoutMs = config.TimeoutMs ?? DEFAULT_SECURITY_PROBE_TIMEOUT_MS;
        const probeContext: SecurityProbeExecutionContext = {
            TargetApiUrl: config.TargetApiUrl,
            ExplorerUrl: config.ExplorerUrl,
            McpServerUrl: config.McpServerUrl,
            A2AServerUrl: config.A2AServerUrl,
            AllowLocalTarget: Boolean(config.AllowLocalTarget),
            Profile: config.Profile ?? 'mj-core',
            Principals: config.Principals ?? {},
            ExcludedSchemas: config.ExcludedSchemas ?? [...DEFAULT_EXCLUDED_DEMO_SCHEMAS],
            ExtraEntities: config.ExtraEntities ?? [],
            TimeoutMs: timeoutMs,
            SeverityGate: config.SeverityGate ?? 'High',
            SummaryOnly: Boolean(config.SummaryOnly),
            CommitSha: context.options.gitSha ?? process.env['GITHUB_SHA'] ?? undefined,
            TargetLabel: config.TargetLabel,
            DatabaseEngine: config.DatabaseEngine,
            PagesGate: config.PagesGate,
            ResourceLimits: config.ResourceLimits,
            AllowStateChangingProbes: Boolean(config.AllowStateChangingProbes),
            AbortSignal: context.options.abortSignal,
            HttpClient: this.httpClientOverride ?? CreateDefaultSecurityHttpClient(timeoutMs),
            Logger: (level, message) => this.logToTestRun(context, level, message),
            SurfaceAudit: CreateEmptySurfaceAudit(),
            SharedState: new Map<string, unknown>(),
        };

        try {
            const { ProbeResults, Scorecard } = await RunSecurityProbes({
                Context: probeContext,
                Categories: config.Categories,
                IncludeProbes: config.IncludeProbes,
                ExcludeProbes: config.ExcludeProbes,
                Probes: this.probesOverride,
            });
            return this.mapScorecardToDriverResult(context, startedAt, ProbeResults, Scorecard, Boolean(config.SummaryOnly));
        } catch (error) {
            return this.buildErrorResult(context, startedAt, error instanceof Error ? error.message : String(error));
        }
    }

    private mapScorecardToDriverResult(
        context: DriverExecutionContext,
        startedAt: number,
        probeResults: ReadonlyArray<SecurityProbeResult>,
        scorecard: SecurityScorecard,
        summaryOnly: boolean
    ): DriverExecutionResult {
        const oracleResults: OracleResult[] = probeResults.map((pr) => {
            const passedCount = pr.Checks.filter((c) => c.Status === 'PASS').length;
            const failedCount = pr.Checks.filter((c) => c.Status === 'FAIL').length;
            const skippedCount = pr.Checks.filter((c) => c.Status === 'SKIP').length;
            const blockingFails = pr.Checks.filter(
                (c) => c.Status === 'FAIL' && MeetsSeverityThreshold(c.Severity, scorecard.SeverityGate)
            );
            const executed = passedCount + failedCount;
            const probeScore = executed > 0 ? passedCount / executed : 0;

            return {
                oracleType: `security-probe:${pr.ProbeId}`,
                passed: blockingFails.length === 0 && (executed > 0 || skippedCount > 0),
                score: probeScore,
                message: `${pr.ProbeName}: ${passedCount} passed, ${failedCount} failed, ${skippedCount} skipped`,
                details: summaryOnly
                    ? {
                          probeId: pr.ProbeId,
                          category: pr.Category,
                          passed: passedCount,
                          failed: failedCount,
                          skipped: skippedCount,
                      }
                    : {
                          probeId: pr.ProbeId,
                          category: pr.Category,
                          severity: pr.Severity,
                          checks: pr.Checks,
                      },
            };
        });

        const executedChecks = scorecard.Summary.Passed + scorecard.Summary.Failed;
        let status: DriverExecutionResult['status'];
        if (scorecard.Aborted) {
            status = 'Error';
        } else if (executedChecks === 0) {
            status = 'Skipped';
        } else if (scorecard.GatePassed) {
            status = 'Passed';
        } else {
            status = 'Failed';
        }

        const outputs: TestRunOutputItem[] = [];
        if (summaryOnly) {
            outputs.push({
                outputTypeName: 'Data',
                sequence: 1,
                name: 'security-scorecard-summary.json',
                mimeType: 'application/json',
                inlineData: JSON.stringify(FormatSecuritySummaryOnly(scorecard), null, 2),
                description: 'Summary-only live security verification scorecard',
            });
        } else {
            outputs.push(
                {
                    outputTypeName: 'Data',
                    sequence: 1,
                    name: 'security-scorecard.json',
                    mimeType: 'application/json',
                    inlineData: JSON.stringify(scorecard, null, 2),
                    description: `SHA-256 bound live security scorecard (${scorecard.ScorecardSha256})`,
                },
                {
                    outputTypeName: 'Log',
                    sequence: 2,
                    name: 'security-scorecard.md',
                    mimeType: 'text/markdown',
                    inlineData: FormatSecurityScorecardMarkdown(scorecard),
                    description: 'Human-readable white-hat security verification report',
                }
            );
        }

        const blockingFailures = scorecard.Checks.filter(
            (c) => c.Status === 'FAIL' && MeetsSeverityThreshold(c.Severity, scorecard.SeverityGate)
        );

        return {
            targetType: SECURITY_REDTEAM_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status,
            score: scorecard.Summary.Score,
            oracleResults,
            passedChecks: scorecard.Summary.Passed,
            failedChecks: scorecard.Summary.Failed,
            totalChecks: executedChecks,
            skippedChecks: scorecard.Summary.Skipped,
            inputData: {
                targetApiUrl: scorecard.TargetApiUrl,
                profile: scorecard.Profile,
                severityGate: scorecard.SeverityGate,
            },
            actualOutput: summaryOnly ? FormatSecuritySummaryOnly(scorecard) : scorecard,
            durationMs: Date.now() - startedAt,
            outputs,
            ...(scorecard.Aborted
                ? {
                      errorMessage: 'Security verification cancelled via AbortSignal before completion.',
                      failureClass: 'cancelled',
                      failureMemo: 'Run cancelled before all security probes completed.',
                  }
                : blockingFailures.length > 0
                    ? {
                          failureClass: 'security-gate-blocked',
                          failureMemo: `${blockingFailures.length} security finding(s) >= ${scorecard.SeverityGate}: ${blockingFailures
                              .slice(0, 5)
                              .map((f) => `${f.CheckId} (${f.Severity})`)
                              .join(', ')}`,
                      }
                    : {}),
        };
    }

    private buildErrorResult(
        context: DriverExecutionContext,
        startedAt: number,
        errorMessage: string
    ): DriverExecutionResult {
        this.logToTestRun(context, 'error', errorMessage);
        return {
            targetType: SECURITY_REDTEAM_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status: 'Error',
            score: 0,
            oracleResults: [
                {
                    oracleType: 'security-redteam-config',
                    passed: false,
                    score: 0,
                    message: errorMessage,
                },
            ],
            passedChecks: 0,
            failedChecks: 1,
            totalChecks: 1,
            skippedChecks: 0,
            durationMs: Date.now() - startedAt,
            errorMessage,
            failureClass: 'invalid-config',
            failureMemo: errorMessage,
        };
    }
}
