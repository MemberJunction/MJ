/**
 * @fileoverview Abstract base class for pluggable white-hat security verification probes.
 *
 * Any MJ package or downstream OpenApp can extend `BaseSecurityProbe` and register
 * its subclass via `@RegisterClass(BaseSecurityProbe, '<key>')`. The `SecurityRedTeamTestDriver`
 * and CLI harness automatically discover and execute every matching registered probe via
 * `MJGlobal.Instance.ClassFactory`.
 * @module @memberjunction/testing-engine
 */

import { RequiresSubclass } from '@memberjunction/global';
import type {
    SecurityCheckFinding,
    SecurityCheckStatus,
    SecurityProbeCategory,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
    SecuritySeverity,
} from './types';

/** Default execution order for probes that do not override {@link BaseSecurityProbe.Order}. */
const DEFAULT_PROBE_ORDER = 100; // Places custom downstream probes cleanly after core surface checks (10-90)

/** Outcome returned by an individual check callback passed to {@link BaseSecurityProbe.RunCheck}. */
export interface SecurityCheckOutcome {
    Status: SecurityCheckStatus;
    Detail: string;
    Severity?: SecuritySeverity;
    Surface?: string;
    Remediation?: string;
}

/**
 * Abstract base class for pluggable security verification probes.
 *
 * @example
 * ```typescript
 * import { RegisterClass } from '@memberjunction/global';
 * import { BaseSecurityProbe, SecurityProbeExecutionContext, SecurityProbeResult } from '@memberjunction/testing-engine';
 *
 * @RegisterClass(BaseSecurityProbe, 'OrdersTenantIsolationProbe')
 * export class OrdersTenantIsolationProbe extends BaseSecurityProbe {
 *     public readonly ProbeId = 'bizapps-orders-tenant-isolation';
 *     public readonly Name = 'Orders Cross-Tenant Isolation';
 *     public readonly Description = 'Verifies Tenant B cannot read or mutate Tenant A orders.';
 *     public readonly Category = 'bizapps-estate';
 *     public readonly Severity = 'Critical' as const;
 *
 *     public override AppliesTo(context: SecurityProbeExecutionContext): boolean {
 *         return context.Profile === 'full-bizapps';
 *     }
 *
 *     public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
 *         const startedAt = Date.now();
 *         const checks = [
 *             await this.RunCheck(context, 'ORD-RLS-01', 'TenantB', async () => ({
 *                 Status: 'PASS',
 *                 Detail: 'Cross-tenant order read refused',
 *             })),
 *         ];
 *         return this.BuildResult(startedAt, checks);
 *     }
 * }
 * ```
 */
@RequiresSubclass()
export abstract class BaseSecurityProbe {
    /** Stable, globally unique identifier for this probe (kebab-case recommended). */
    public abstract readonly ProbeId: string;

    /** Human-readable display name shown in reports and MJ Explorer Testing UI. */
    public abstract readonly Name: string;

    /** Brief description of the security boundary verified by this probe. */
    public abstract readonly Description: string;

    /** Logical category used for filtering via `Test.Configuration.categories`. */
    public abstract readonly Category: SecurityProbeCategory;

    /** Default severity assigned to checks emitted by this probe unless overridden per check. */
    public abstract readonly Severity: SecuritySeverity;

    /** Deterministic ordering priority (lower executes first). */
    public readonly Order: number = DEFAULT_PROBE_ORDER;

    /**
     * When true, marks this probe as an in-process harness self-test (e.g., local SSRFGuard
     * or NunjucksSandbox verification) so its passes cannot mask a live-target run where all
     * network checks skipped.
     */
    public readonly IsLocalSelfTest: boolean = false;

    /**
     * Determines whether this probe should execute for the given run context.
     * Override to scope probes to specific profiles (e.g., `full-bizapps`) or optional services.
     */
    public AppliesTo(_context: SecurityProbeExecutionContext): boolean {
        return true;
    }

    /** Executes all deterministic security checks owned by this probe. */
    public abstract Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult>;

    /**
     * Helper that runs a single check with timing, error containment, and optional logging.
     * Never throws; unhandled errors are recorded as `FAIL` findings.
     */
    protected async RunCheck(
        context: SecurityProbeExecutionContext,
        checkId: string,
        principal: string,
        fn: () => Promise<SecurityCheckOutcome>,
        defaultSeverity?: SecuritySeverity,
        defaultSurface?: string
    ): Promise<SecurityCheckFinding> {
        const startedAt = Date.now();
        const severity = defaultSeverity ?? this.Severity;
        try {
            const outcome = await fn();
            const finding: SecurityCheckFinding = {
                CheckId: checkId,
                ProbeId: this.ProbeId,
                Category: this.Category,
                Severity: outcome.Severity ?? severity,
                Principal: principal,
                Status: outcome.Status,
                Detail: outcome.Detail,
                DurationMs: Date.now() - startedAt,
                Surface: outcome.Surface ?? defaultSurface,
                Remediation: outcome.Remediation,
            };
            this.logFinding(context, finding);
            return finding;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const finding: SecurityCheckFinding = {
                CheckId: checkId,
                ProbeId: this.ProbeId,
                Category: this.Category,
                Severity: severity,
                Principal: principal,
                Status: 'FAIL',
                Detail: `Unhandled probe error: ${message}`,
                DurationMs: Date.now() - startedAt,
                Surface: defaultSurface,
            };
            this.logFinding(context, finding);
            return finding;
        }
    }

    /** Creates a `SKIP` finding cleanly without executing network calls. */
    protected CreateSkipFinding(
        context: SecurityProbeExecutionContext,
        checkId: string,
        principal: string,
        reason: string,
        severity?: SecuritySeverity,
        surface?: string
    ): SecurityCheckFinding {
        const finding: SecurityCheckFinding = {
            CheckId: checkId,
            ProbeId: this.ProbeId,
            Category: this.Category,
            Severity: severity ?? this.Severity,
            Principal: principal,
            Status: 'SKIP',
            Detail: reason,
            DurationMs: 0,
            Surface: surface,
        };
        this.logFinding(context, finding);
        return finding;
    }

    /** Packages collected check findings into a {@link SecurityProbeResult}. */
    protected BuildResult(
        startedAt: number,
        checks: SecurityCheckFinding[],
        surfaceNotes?: string[]
    ): SecurityProbeResult {
        return {
            ProbeId: this.ProbeId,
            ProbeName: this.Name,
            Category: this.Category,
            Severity: this.Severity,
            Checks: checks,
            DurationMs: Date.now() - startedAt,
            SurfaceNotes: surfaceNotes,
            IsLocalSelfTest: this.IsLocalSelfTest,
        };
    }

    private logFinding(context: SecurityProbeExecutionContext, finding: SecurityCheckFinding): void {
        if (!context.Logger || context.SummaryOnly) {
            return;
        }
        const level = finding.Status === 'FAIL' ? 'error' : finding.Status === 'SKIP' ? 'warn' : 'info';
        context.Logger(level, `[${finding.Status}] ${finding.CheckId} (${finding.Principal}) — ${finding.Detail}`);
    }
}
