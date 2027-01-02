/**
 * @fileoverview Tier 2 Multi-Model Agentic Security Verification Driver (`AgenticSecurityAuditTestDriver`)
 * extending `BaseTestDriver` and registered via `@RegisterClass(BaseTestDriver, 'AgenticSecurityAuditTestDriver')`.
 *
 * Orchestrates 2+ configurable frontier AI models (defaulting to Claude Opus 5.6 XHigh +
 * Gemini 4 Neon XHigh, extensible to N models) in structured white-hat collaborative audit
 * rounds strictly inside an isolated local sandbox, persisting findings & Candidate Tier 1
 * `BaseSecurityProbe` regression specs directly into `MJ: Test Runs` / `MJ: Test Suite Runs`.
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
    CreateDefaultSecurityHttpClient,
    DEFAULT_SECURITY_PROBE_TIMEOUT_MS,
    MeetsSeverityThreshold,
    ValidateLocalSandboxTarget,
    ValidateLocalSandboxTargetAsync,
    type LocalSandboxDnsLookup,
    type SecurityHttpClient,
    type SecurityPrincipalCredentials,
    type SecuritySeverity,
} from '../security';
import {
    AGENTIC_SECURITY_AUDIT_TARGET_TYPE,
    DEFAULT_AGENTIC_MAX_COST_USD,
    DEFAULT_AGENTIC_MAX_TURNS,
    DEFAULT_AGENTIC_SECURITY_REVIEWERS,
    DEFAULT_MAX_SANDBOX_PROBES_PER_TURN,
    DEFAULT_MAX_SCRATCHPAD_ENTRIES,
    DeterministicMockModelAdapter,
    FormatAgenticAuditMarkdown,
    LiveMJModelAdapter,
    MAX_AGENTIC_TURNS,
    MAX_SANDBOX_PROBES_PER_TURN,
    MIN_AGENTIC_REVIEWERS,
    RunAgenticSecurityAudit,
    SandboxReadOnlyProbeExecutor,
    VALID_AGENTIC_AUDIT_GOALS,
    type AgenticAuditGoal,
    type AgenticAuditReport,
    type AgenticAuditTargetUrls,
    type AgenticModelAdapter,
    type AgenticReviewerParticipant,
    type AgenticReviewerRole,
    type AgenticSecurityAuditConfig,
} from '../security/agentic';

interface RawReviewerConfig {
    id?: string;
    Id?: string;
    role?: AgenticReviewerRole;
    Role?: AgenticReviewerRole;
    modelName?: string;
    ModelName?: string;
    model?: string;
    Model?: string;
    configurationName?: string;
    ConfigurationName?: string;
    effortLevel?: string;
    EffortLevel?: string;
    focusArea?: string;
    FocusArea?: string;
}

interface RawTargetUrlsConfig {
    apiUrl?: string;
    ApiUrl?: string;
    explorerUrl?: string;
    ExplorerUrl?: string;
}

interface RawAgenticSecurityAuditConfig {
    reviewers?: RawReviewerConfig[];
    Reviewers?: RawReviewerConfig[];
    participants?: RawReviewerConfig[];
    Participants?: RawReviewerConfig[];
    goal?: AgenticAuditGoal;
    Goal?: AgenticAuditGoal;
    maxTurns?: number;
    MaxTurns?: number;
    targetUrls?: RawTargetUrlsConfig;
    TargetUrls?: RawTargetUrlsConfig;
    apiUrl?: string;
    ApiUrl?: string;
    explorerUrl?: string;
    ExplorerUrl?: string;
    requireIsolatedSandbox?: boolean;
    RequireIsolatedSandbox?: boolean;
    allowLocalTarget?: boolean;
    AllowLocalTarget?: boolean;
    severityGate?: SecuritySeverity;
    SeverityGate?: SecuritySeverity;
    timeoutMs?: number;
    TimeoutMs?: number;
    mode?: 'mock' | 'live';
    Mode?: 'mock' | 'live';
    maxScratchpadEntries?: number;
    MaxScratchpadEntries?: number;
    maxSandboxProbesPerTurn?: number;
    MaxSandboxProbesPerTurn?: number;
    maxCostUsd?: number;
    MaxCostUsd?: number;
    principals?: SecurityPrincipalCredentials;
    Principals?: SecurityPrincipalCredentials;
    maxExecutionTime?: number;
}

const VALID_SEVERITIES: ReadonlySet<string> = new Set(['Critical', 'High', 'Medium', 'Low', 'Info']);
const VALID_ROLES: ReadonlySet<string> = new Set(['inspector', 'critic', 'synthesizer', 'reviewer']);

function isTruthyEnv(value: string | undefined): boolean {
    return value === 'true' || value === '1';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseFiniteInt(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.trunc(value)));
}

function parsePositiveNumber(value: unknown, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return fallback;
    }
    return value;
}

function normalizeReviewers(raw?: RawReviewerConfig[]): AgenticReviewerParticipant[] {
    if (!raw || raw.length === 0) {
        return DEFAULT_AGENTIC_SECURITY_REVIEWERS.map((r) => ({ ...r }));
    }
    return raw.map((item, idx) => {
        const rawRole = item.Role ?? item.role ?? (idx === 0 ? 'inspector' : 'critic');
        const role: AgenticReviewerRole = VALID_ROLES.has(rawRole) ? rawRole : 'reviewer';
        return {
            Id: (item.Id ?? item.id ?? `reviewer-${idx + 1}`).trim(),
            Role: role,
            ModelName: (item.ModelName ?? item.modelName ?? item.Model ?? item.model ?? '').trim(),
            ConfigurationName: item.ConfigurationName ?? item.configurationName,
            EffortLevel: (item.EffortLevel ?? item.effortLevel ?? 'xhigh').trim(),
            FocusArea: item.FocusArea ?? item.focusArea,
        };
    });
}

function normalizeTargetUrls(merged: RawAgenticSecurityAuditConfig): AgenticAuditTargetUrls {
    const rawTargets = merged.TargetUrls ?? merged.targetUrls;
    return {
        ApiUrl:
            rawTargets?.ApiUrl ??
            rawTargets?.apiUrl ??
            merged.ApiUrl ??
            merged.apiUrl ??
            process.env['MJ_API_URL'] ??
            undefined,
        ExplorerUrl:
            rawTargets?.ExplorerUrl ??
            rawTargets?.explorerUrl ??
            merged.ExplorerUrl ??
            merged.explorerUrl ??
            process.env['MJ_EXPLORER_URL'] ??
            undefined,
    };
}

function normalizeAgenticConfig(
    raw: RawAgenticSecurityAuditConfig,
    override?: Record<string, unknown>
): AgenticSecurityAuditConfig {
    const merged: RawAgenticSecurityAuditConfig = isPlainRecord(override)
        ? { ...raw, ...(override as Partial<RawAgenticSecurityAuditConfig>) }
        : { ...raw };
    const rawReviewers =
        merged.Reviewers ?? merged.reviewers ?? merged.Participants ?? merged.participants;

    return {
        Reviewers: normalizeReviewers(rawReviewers),
        Goal: merged.Goal ?? merged.goal ?? 'auth-boundary-audit',
        MaxTurns: parseFiniteInt(merged.MaxTurns ?? merged.maxTurns, DEFAULT_AGENTIC_MAX_TURNS, 1, MAX_AGENTIC_TURNS),
        TargetUrls: normalizeTargetUrls(merged),
        RequireIsolatedSandbox: merged.RequireIsolatedSandbox ?? merged.requireIsolatedSandbox ?? true,
        AllowLocalTarget:
            merged.AllowLocalTarget ??
            merged.allowLocalTarget ??
            isTruthyEnv(process.env['MJ_SECURITY_ALLOW_LOCAL_TARGET']),
        SeverityGate: merged.SeverityGate ?? merged.severityGate ?? 'High',
        TimeoutMs: merged.TimeoutMs ?? merged.timeoutMs ?? DEFAULT_SECURITY_PROBE_TIMEOUT_MS,
        Mode: merged.Mode ?? merged.mode ?? (isTruthyEnv(process.env['RUN_AGENT_TESTS']) ? 'live' : 'mock'),
        MaxScratchpadEntries: parseFiniteInt(
            merged.MaxScratchpadEntries ?? merged.maxScratchpadEntries,
            DEFAULT_MAX_SCRATCHPAD_ENTRIES,
            2,
            200
        ),
        MaxSandboxProbesPerTurn: parseFiniteInt(
            merged.MaxSandboxProbesPerTurn ?? merged.maxSandboxProbesPerTurn,
            DEFAULT_MAX_SANDBOX_PROBES_PER_TURN,
            0,
            MAX_SANDBOX_PROBES_PER_TURN
        ),
        MaxCostUsd: parsePositiveNumber(merged.MaxCostUsd ?? merged.maxCostUsd, DEFAULT_AGENTIC_MAX_COST_USD),
        Principals: merged.Principals ?? merged.principals ?? {
            StandardKey: process.env['MJ_STANDARD_API_KEY'] ?? undefined,
            RestrictedKey: process.env['MJ_RESTRICTED_API_KEY'] ?? undefined,
            OwnerKey: process.env['MJ_OWNER_API_KEY'] ?? undefined,
        },
    };
}

function validateReviewerList(reviewers: ReadonlyArray<AgenticReviewerParticipant>): ValidationError[] {
    const errors: ValidationError[] = [];
    if (reviewers.length < MIN_AGENTIC_REVIEWERS) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.reviewers',
            message: `At least ${MIN_AGENTIC_REVIEWERS} reviewer models are required for multi-model verification (got ${reviewers.length}).`,
        });
    }
    const seenIds = new Set<string>();
    for (const reviewer of reviewers) {
        if (!reviewer.ModelName) {
            errors.push({
                category: 'configuration',
                field: 'Configuration.reviewers',
                message: `Reviewer '${reviewer.Id}' must declare a non-empty ModelName.`,
            });
        }
        if (seenIds.has(reviewer.Id)) {
            errors.push({
                category: 'configuration',
                field: 'Configuration.reviewers',
                message: `Duplicate reviewer ID '${reviewer.Id}' — every participating model must have a unique Id.`,
            });
        }
        seenIds.add(reviewer.Id);
    }
    return errors;
}

function validateAgenticConfigSync(config: AgenticSecurityAuditConfig): ValidationError[] {
    const errors: ValidationError[] = [];
    if (!config.RequireIsolatedSandbox) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.requireIsolatedSandbox',
            message: 'AgenticSecurityAuditTestDriver is strictly sandbox-only and refuses RequireIsolatedSandbox=false.',
        });
    }
    if (!VALID_AGENTIC_AUDIT_GOALS.has(config.Goal)) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.goal',
            message: `Invalid audit goal '${config.Goal}'. Expected one of: ${[...VALID_AGENTIC_AUDIT_GOALS].join(', ')}.`,
        });
    }
    if (!VALID_SEVERITIES.has(config.SeverityGate)) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.severityGate',
            message: `Invalid severityGate '${config.SeverityGate}'.`,
        });
    }
    if (!Number.isFinite(config.TimeoutMs) || config.TimeoutMs <= 0) {
        errors.push({
            category: 'configuration',
            field: 'Configuration.timeoutMs',
            message: 'Configuration.timeoutMs must be a positive finite number.',
        });
    }
    errors.push(...validateReviewerList(config.Reviewers));

    const urlsToCheck: Array<[string, string | undefined]> = [
        ['Configuration.targetUrls.apiUrl', config.TargetUrls.ApiUrl],
        ['Configuration.targetUrls.explorerUrl', config.TargetUrls.ExplorerUrl],
    ];
    for (const [field, urlVal] of urlsToCheck) {
        if (urlVal) {
            const check = ValidateLocalSandboxTarget(urlVal, config.AllowLocalTarget);
            if (!check.Valid) {
                errors.push({ category: 'configuration', field, message: check.Error });
            }
        }
    }
    return errors;
}

/**
 * First-class MJ Testing Framework driver for Tier 2 multi-model agentic security verification.
 */
@RegisterClass(BaseTestDriver, 'AgenticSecurityAuditTestDriver')
export class AgenticSecurityAuditTestDriver extends BaseTestDriver {
    private httpClientOverride: SecurityHttpClient | null = null;
    private modelAdapterOverride: AgenticModelAdapter | null = null;
    private dnsLookupOverride: LocalSandboxDnsLookup | undefined;

    /** Injects a custom HTTP client (primarily for deterministic unit testing). */
    public SetHttpClient(client: SecurityHttpClient | null): void {
        this.httpClientOverride = client;
    }

    /** Injects a custom model adapter (mock or custom test double). */
    public SetModelAdapter(adapter: AgenticModelAdapter | null): void {
        this.modelAdapterOverride = adapter;
    }

    /** Injects a custom DNS lookup function for deterministic sandbox isolation tests. */
    public SetDnsLookup(lookupFn: LocalSandboxDnsLookup | undefined): void {
        this.dnsLookupOverride = lookupFn;
    }

    public override supportsCancellation(): boolean {
        return true;
    }

    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const base = await super.Validate(test);
        if (!base.valid) {
            return base;
        }
        try {
            const raw = test.Configuration ? this.parseConfig<RawAgenticSecurityAuditConfig>(test) : {};
            const config = normalizeAgenticConfig(raw);
            const errors = [...base.errors, ...validateAgenticConfigSync(config)];
            return { valid: errors.length === 0, errors, warnings: base.warnings };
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

    public override async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const startedAt = Date.now();
        const resolved = await this.resolveAndValidateRuntimeConfig(context);
        if (!resolved.Ok) {
            return this.buildErrorResult(context, startedAt, resolved.Error);
        }
        const config = resolved.Config;

        if (config.Mode === 'live' && !this.modelAdapterOverride && !isTruthyEnv(process.env['RUN_AGENT_TESTS'])) {
            return this.buildSkippedLiveOptInResult(context, startedAt, config);
        }

        return await this.runValidatedAudit(context, config, startedAt);
    }

    private async resolveAndValidateRuntimeConfig(
        context: DriverExecutionContext
    ): Promise<{ Ok: true; Config: AgenticSecurityAuditConfig } | { Ok: false; Error: string }> {
        let config: AgenticSecurityAuditConfig;
        try {
            const raw = context.test.Configuration
                ? this.parseConfig<RawAgenticSecurityAuditConfig>(context.test)
                : {};
            config = normalizeAgenticConfig(raw, context.options.configOverride);
        } catch (error) {
            return { Ok: false, Error: error instanceof Error ? error.message : String(error) };
        }

        if (!config.TargetUrls.ApiUrl) {
            return {
                Ok: false,
                Error: 'TargetUrls.ApiUrl is required (configure Configuration.targetUrls.apiUrl, configOverride, or MJ_API_URL).',
            };
        }

        const syncErrors = validateAgenticConfigSync(config);
        if (syncErrors.length > 0) {
            return { Ok: false, Error: syncErrors.map((e) => e.message).join('; ') };
        }

        const isolationError = await this.verifySandboxUrlsAsync(config);
        if (isolationError) {
            return { Ok: false, Error: isolationError };
        }
        return { Ok: true, Config: config };
    }

    private async runValidatedAudit(
        context: DriverExecutionContext,
        config: AgenticSecurityAuditConfig,
        startedAt: number
    ): Promise<DriverExecutionResult> {
        const adapter: AgenticModelAdapter =
            this.modelAdapterOverride ??
            (config.Mode === 'live'
                ? new LiveMJModelAdapter(context.contextUser)
                : new DeterministicMockModelAdapter());

        const httpClient = this.httpClientOverride ?? CreateDefaultSecurityHttpClient(config.TimeoutMs);
        const sandboxExecutor = new SandboxReadOnlyProbeExecutor({
            TargetUrls: config.TargetUrls,
            AllowLocalTarget: config.AllowLocalTarget,
            TimeoutMs: config.TimeoutMs,
            HttpClient: httpClient,
            Principals: config.Principals,
            DnsLookup: this.dnsLookupOverride,
        });

        try {
            const report = await RunAgenticSecurityAudit({
                Config: config,
                ModelAdapter: adapter,
                SandboxExecutor: sandboxExecutor,
                AbortSignal: context.options.abortSignal,
                Logger: (level, message) => this.logToTestRun(context, level, message),
            });
            return this.mapReportToDriverResult(context, startedAt, report);
        } catch (error) {
            return this.buildErrorResult(context, startedAt, error instanceof Error ? error.message : String(error));
        }
    }

    private async verifySandboxUrlsAsync(config: AgenticSecurityAuditConfig): Promise<string | null> {
        const urls = [config.TargetUrls.ApiUrl, config.TargetUrls.ExplorerUrl].filter(
            (u): u is string => Boolean(u)
        );
        for (const url of urls) {
            const check = await ValidateLocalSandboxTargetAsync(
                url,
                config.AllowLocalTarget,
                this.dnsLookupOverride
            );
            if (!check.Valid) {
                return check.Error;
            }
        }
        return null;
    }

    private mapReportToDriverResult(
        context: DriverExecutionContext,
        startedAt: number,
        report: AgenticAuditReport
    ): DriverExecutionResult {
        const oracleResults = this.buildOracleResults(report);
        const outputs = this.buildReportOutputs(report);
        const evaluated = report.Summary.VerifiedClosed + report.Summary.PotentialGaps;
        const status: DriverExecutionResult['status'] = report.Aborted
            ? 'Error'
            : report.TurnErrors.length > 0 || !report.GatePassed
              ? 'Failed'
              : 'Passed';

        return {
            targetType: AGENTIC_SECURITY_AUDIT_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status,
            score: report.Summary.Score,
            oracleResults,
            passedChecks: report.Summary.VerifiedClosed,
            failedChecks: report.Summary.BlockingGaps + report.TurnErrors.length,
            totalChecks: Math.max(evaluated, 1),
            skippedChecks: report.Summary.NeedsInvestigation,
            totalCost: report.Summary.TotalCostUsd,
            inputData: {
                goal: report.Goal,
                mode: report.Mode,
                participants: report.Participants.map((p) => `${p.Id}:${p.ModelName}@${p.EffortLevel ?? 'xhigh'}`),
                targetUrls: report.TargetUrls,
            },
            actualOutput: report,
            durationMs: Date.now() - startedAt,
            outputs,
            ...this.buildFailureMetadata(report, evaluated),
        };
    }

    private buildOracleResults(report: AgenticAuditReport): OracleResult[] {
        const results: OracleResult[] = report.Findings.map((finding) => {
            const isBlockingGap =
                finding.Status === 'Potential-Gap' &&
                MeetsSeverityThreshold(finding.Severity, report.SeverityGate);
            return {
                oracleType: `agentic-security:${finding.FindingId}`,
                passed: finding.Status === 'Verified-Closed' || (!isBlockingGap && finding.Status !== 'Needs-Investigation'),
                score: finding.Status === 'Verified-Closed' ? 1 : isBlockingGap ? 0 : 0.5,
                message: `[${finding.Status}] ${finding.Title} (consensus: ${finding.ConsensusReviewers.join(', ')})`,
                details: {
                    findingId: finding.FindingId,
                    severity: finding.Severity,
                    boundary: finding.Boundary,
                    evidence: finding.Evidence,
                    remediation: finding.Remediation,
                    consensusReviewers: finding.ConsensusReviewers,
                },
            };
        });
        for (const err of report.TurnErrors) {
            results.push({ oracleType: 'agentic-turn-error', passed: false, score: 0, message: err });
        }
        return results;
    }

    private buildReportOutputs(report: AgenticAuditReport): TestRunOutputItem[] {
        return [
            {
                outputTypeName: 'Data',
                sequence: 1,
                name: 'agentic-security-audit-report.json',
                mimeType: 'application/json',
                inlineData: JSON.stringify(report, null, 2),
                description: `SHA-256 bound Tier 2 multi-model security audit report (${report.ReportSha256})`,
            },
            {
                outputTypeName: 'Log',
                sequence: 2,
                name: 'agentic-security-audit-report.md',
                mimeType: 'text/markdown',
                inlineData: FormatAgenticAuditMarkdown(report),
                description: 'Human-readable Tier 2 multi-model defensive audit findings and Candidate Tier 1 specs',
            },
        ];
    }

    private buildFailureMetadata(
        report: AgenticAuditReport,
        evaluated: number
    ): Partial<Pick<DriverExecutionResult, 'errorMessage' | 'failureClass' | 'failureMemo'>> {
        if (report.Aborted) {
            return {
                errorMessage: 'Agentic security audit cancelled via AbortSignal.',
                failureClass: 'cancelled',
                failureMemo: 'Audit cancelled before all collaborative turns completed.',
            };
        }
        if (report.TurnErrors.length > 0) {
            return {
                errorMessage: report.TurnErrors.join('; '),
                failureClass: 'agentic-turn-error',
                failureMemo: `${report.TurnErrors.length} reviewer turn(s) failed during multi-model audit.`,
            };
        }
        if (report.Summary.BlockingGaps > 0) {
            return {
                failureClass: 'agentic-security-gap',
                failureMemo: `${report.Summary.BlockingGaps} potential security gap(s) >= ${report.SeverityGate} reported by multi-model audit.`,
            };
        }
        if (evaluated === 0 || report.Summary.VerifiedClosed === 0) {
            return {
                failureClass: 'insufficient-audit-evidence',
                failureMemo: 'Multi-model audit produced zero quorum-verified defensive findings.',
            };
        }
        return {};
    }

    private buildSkippedLiveOptInResult(
        context: DriverExecutionContext,
        startedAt: number,
        config: AgenticSecurityAuditConfig
    ): DriverExecutionResult {
        const message =
            'Live multi-model agentic security audit skipped because RUN_AGENT_TESTS=1 is not set (set RUN_AGENT_TESTS=1 for live LLM runs or mode="mock" for $0 deterministic verification).';
        this.logToTestRun(context, 'warn', message);
        return {
            targetType: AGENTIC_SECURITY_AUDIT_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status: 'Skipped',
            score: 0,
            oracleResults: [{ oracleType: 'agentic-live-opt-in', passed: true, score: 0, message }],
            passedChecks: 0,
            failedChecks: 0,
            totalChecks: 0,
            skippedChecks: 1,
            inputData: { goal: config.Goal, mode: config.Mode },
            durationMs: Date.now() - startedAt,
        };
    }

    private buildErrorResult(
        context: DriverExecutionContext,
        startedAt: number,
        errorMessage: string
    ): DriverExecutionResult {
        this.logToTestRun(context, 'error', errorMessage);
        return {
            targetType: AGENTIC_SECURITY_AUDIT_TARGET_TYPE,
            targetLogId: context.testRun.ID,
            status: 'Error',
            score: 0,
            oracleResults: [{ oracleType: 'agentic-security-config', passed: false, score: 0, message: errorMessage }],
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
