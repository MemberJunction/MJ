/**
 * @fileoverview Deterministic, SHA-256 bound Live Security Certification Scorecard generator
 * and Markdown formatter shared by `SecurityRedTeamTestDriver` and the CLI harness.
 * @module @memberjunction/testing-engine
 */

import { createHash } from 'node:crypto';
import type {
    SecurityCheckCounts,
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
    SecurityScorecard,
    SecurityScorecardSummaryOnly,
    SecuritySeverity,
} from './types';

/** Ordered list of severity levels from highest to lowest. */
export const SECURITY_SEVERITY_ORDER: ReadonlyArray<SecuritySeverity> = Object.freeze([
    'Critical',
    'High',
    'Medium',
    'Low',
    'Info',
]);

const SEVERITY_RANK_MAP: Record<SecuritySeverity, number> = {
    Critical: 4,
    High: 3,
    Medium: 2,
    Low: 1,
    Info: 0,
};

/** Returns numeric rank for a severity (`Critical=4` down to `Info=0`). */
export function SeverityRank(severity: SecuritySeverity): number {
    return SEVERITY_RANK_MAP[severity] ?? 0;
}

/** Returns true when `findingSeverity` is at or above `threshold`. */
export function MeetsSeverityThreshold(findingSeverity: SecuritySeverity, threshold: SecuritySeverity): boolean {
    return SeverityRank(findingSeverity) >= SeverityRank(threshold);
}

function emptyCounts(): SecurityCheckCounts {
    return { Total: 0, Passed: 0, Failed: 0, Skipped: 0 };
}

function incrementCounts(bucket: SecurityCheckCounts, status: SecurityCheckFinding['Status']): void {
    bucket.Total++;
    if (status === 'PASS') {
        bucket.Passed++;
    } else if (status === 'FAIL') {
        bucket.Failed++;
    } else {
        bucket.Skipped++;
    }
}

/** Computes a deterministic SHA-256 digest over a JSON-serializable payload with sorted keys. */
export function ComputeCanonicalSha256(payload: unknown): string {
    const canonical = canonicalizeJson(payload);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function canonicalizeJson(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(',')}}`;
}

/**
 * Aggregates probe results into a deterministic, SHA-256 bound {@link SecurityScorecard}.
 */
export function GenerateSecurityScorecard(
    probeResults: ReadonlyArray<SecurityProbeResult>,
    context: SecurityProbeExecutionContext,
    timestamp: string = new Date().toISOString(),
    aborted: boolean = false
): SecurityScorecard {
    const allChecks: SecurityCheckFinding[] = [];
    const probesExecuted: string[] = [];
    const surfaceNotes = [...context.SurfaceAudit.FlaggedSurfaceNotes];
    let liveExecuted = 0;
    let hasLiveProbe = false;

    for (const pr of probeResults) {
        probesExecuted.push(pr.ProbeId);
        allChecks.push(...pr.Checks);
        if (!pr.IsLocalSelfTest) {
            hasLiveProbe = true;
            liveExecuted += pr.Checks.filter((c) => c.Status === 'PASS' || c.Status === 'FAIL').length;
        }
        if (pr.SurfaceNotes && pr.SurfaceNotes.length > 0) {
            for (const note of pr.SurfaceNotes) {
                if (!surfaceNotes.includes(note)) {
                    surfaceNotes.push(note);
                }
            }
        }
    }

    const summaryCounts = emptyCounts();
    const bySeverity: Record<SecuritySeverity, SecurityCheckCounts> = {
        Critical: emptyCounts(),
        High: emptyCounts(),
        Medium: emptyCounts(),
        Low: emptyCounts(),
        Info: emptyCounts(),
    };
    const categories: Record<string, SecurityCheckCounts> = {};

    for (const check of allChecks) {
        incrementCounts(summaryCounts, check.Status);
        incrementCounts(bySeverity[check.Severity], check.Status);
        if (!categories[check.Category]) {
            categories[check.Category] = emptyCounts();
        }
        incrementCounts(categories[check.Category], check.Status);
    }

    const executed = summaryCounts.Passed + summaryCounts.Failed;
    const score = executed > 0 ? Number((summaryCounts.Passed / executed).toFixed(4)) : 0;

    const blockingFailures = allChecks.filter(
        (c) => c.Status === 'FAIL' && MeetsSeverityThreshold(c.Severity, context.SeverityGate)
    );
    // Fail closed if aborted, if zero checks executed, or if live probes were scheduled but 0 live checks executed.
    const liveCoverageSatisfied = !hasLiveProbe || liveExecuted > 0;
    const gatePassed = !aborted && executed > 0 && liveCoverageSatisfied && blockingFailures.length === 0;

    const scorecardWithoutHash: Omit<SecurityScorecard, 'ScorecardSha256'> = {
        SchemaVersion: '1.0.0',
        Timestamp: timestamp,
        CommitSha: context.CommitSha || 'unknown',
        TargetApiUrl: context.TargetApiUrl,
        ExplorerUrl: context.ExplorerUrl || null,
        Profile: context.Profile,
        ...(context.TargetLabel ? { TargetLabel: context.TargetLabel } : {}),
        ...(context.DatabaseEngine ? { DatabaseEngine: context.DatabaseEngine } : {}),
        SeverityGate: context.SeverityGate,
        GatePassed: gatePassed,
        ...(aborted ? { Aborted: true } : {}),
        Summary: {
            ...summaryCounts,
            Score: score,
            LiveExecuted: liveExecuted,
            BySeverity: bySeverity,
        },
        Categories: categories,
        SurfaceAudit: {
            ...context.SurfaceAudit,
            FlaggedSurfaceNotes: surfaceNotes,
        },
        ProbesExecuted: probesExecuted,
        Checks: allChecks,
    };

    const scorecardSha256 = ComputeCanonicalSha256(scorecardWithoutHash);
    return {
        ...scorecardWithoutHash,
        ScorecardSha256: scorecardSha256,
    };
}

/** Projects a full scorecard down to summary counts only (safe for public CI artifact logs). */
export function FormatSecuritySummaryOnly(scorecard: SecurityScorecard): SecurityScorecardSummaryOnly {
    return {
        SchemaVersion: scorecard.SchemaVersion,
        Timestamp: scorecard.Timestamp,
        CommitSha: scorecard.CommitSha,
        Profile: scorecard.Profile,
        SeverityGate: scorecard.SeverityGate,
        GatePassed: scorecard.GatePassed,
        Total: scorecard.Summary.Total,
        Passed: scorecard.Summary.Passed,
        Failed: scorecard.Summary.Failed,
        Skipped: scorecard.Summary.Skipped,
        Score: scorecard.Summary.Score,
        BySeverity: scorecard.Summary.BySeverity,
        ScorecardSha256: scorecard.ScorecardSha256,
    };
}

function escapeMarkdownCell(text: string): string {
    return String(text).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Formats a {@link SecurityScorecard} as a structured Markdown certification report. */
export function FormatSecurityScorecardMarkdown(scorecard: SecurityScorecard): string {
    const verdict = scorecard.GatePassed ? 'PASS (Gate Met)' : 'FAIL (Gate Blocked)';
    const lines: string[] = [
        '# MemberJunction Live-Stack White-Hat Security Verification Scorecard',
        '',
        `- **Verdict:** **${verdict}** (Severity Gate: \`>= ${scorecard.SeverityGate}\`)`,
        `- **Timestamp:** ${scorecard.Timestamp}`,
        `- **Commit SHA:** \`${scorecard.CommitSha}\``,
        `- **Scorecard SHA-256:** \`${scorecard.ScorecardSha256}\``,
        `- **Profile:** \`${scorecard.Profile}\``,
        ...(scorecard.TargetLabel ? [`- **Target:** ${scorecard.TargetLabel}`] : []),
        ...(scorecard.DatabaseEngine ? [`- **Database Engine:** \`${scorecard.DatabaseEngine}\``] : []),
        `- **API URL:** \`${scorecard.TargetApiUrl}\``,
        ...(scorecard.ExplorerUrl ? [`- **Explorer URL:** \`${scorecard.ExplorerUrl}\``] : []),
        `- **Summary:** **${scorecard.Summary.Passed} passed**, **${scorecard.Summary.Failed} failed**, **${scorecard.Summary.Skipped} skipped** (${scorecard.Summary.Total} total, Score: ${(scorecard.Summary.Score * 100).toFixed(1)}%)`,
        `- **GraphQL Surface:** ${scorecard.SurfaceAudit.GraphQLQueries} queries, ${scorecard.SurfaceAudit.GraphQLMutations} mutations, ${scorecard.SurfaceAudit.GraphQLSubscriptions} subscriptions`,
    ];

    if (scorecard.SurfaceAudit.DiscoveredBizAppsSchemas.length > 0) {
        lines.push(
            `- **BizApps Estate Discovered:** ${scorecard.SurfaceAudit.DiscoveredBizAppsSchemas.length} schema(s) (${scorecard.SurfaceAudit.DiscoveredBizAppsSchemas.join(', ')}), ${scorecard.SurfaceAudit.DiscoveredBizAppsEntities} entities, ${scorecard.SurfaceAudit.DiscoveredRemoteOps} remote operation(s)`
        );
    }

    lines.push(
        '',
        '## Severity Breakdown',
        '',
        '| Severity | Total | Passed | Failed | Skipped |',
        '|---|---:|---:|---:|---:|'
    );
    for (const sev of SECURITY_SEVERITY_ORDER) {
        const b = scorecard.Summary.BySeverity[sev];
        lines.push(`| **${sev}** | ${b.Total} | ${b.Passed} | ${b.Failed} | ${b.Skipped} |`);
    }

    lines.push(
        '',
        '## Category Breakdown',
        '',
        '| Category | Total | Passed | Failed | Skipped |',
        '|---|---:|---:|---:|---:|'
    );
    for (const [cat, b] of Object.entries(scorecard.Categories).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`| \`${cat}\` | ${b.Total} | ${b.Passed} | ${b.Failed} | ${b.Skipped} |`);
    }

    const failures = scorecard.Checks.filter((c) => c.Status === 'FAIL');
    if (failures.length > 0) {
        lines.push('', '## Findings Requiring Attention', '');
        lines.push('| Check ID | Severity | Surface | Principal | Detail | Remediation |');
        lines.push('|---|---|---|---|---|---|');
        for (const f of failures) {
            lines.push(
                `| \`${f.CheckId}\` | **${f.Severity}** | ${escapeMarkdownCell(f.Surface || f.Category)} | ${escapeMarkdownCell(f.Principal)} | ${escapeMarkdownCell(f.Detail)} | ${escapeMarkdownCell(f.Remediation || 'Investigate and enforce fail-closed boundary')} |`
            );
        }
    }

    lines.push(
        '',
        '## Detailed Check Results',
        '',
        '| Check ID | Probe | Category | Severity | Principal | Status | Detail |',
        '|---|---|---|---|---|---|---|'
    );
    for (const c of scorecard.Checks) {
        lines.push(
            `| \`${c.CheckId}\` | \`${c.ProbeId}\` | \`${c.Category}\` | ${c.Severity} | ${escapeMarkdownCell(c.Principal)} | **${c.Status}** | ${escapeMarkdownCell(c.Detail)} |`
        );
    }

    if (scorecard.SurfaceAudit.FlaggedSurfaceNotes.length > 0) {
        lines.push('', '## Surface Audit Notes', '');
        for (const note of scorecard.SurfaceAudit.FlaggedSurfaceNotes) {
            lines.push(`- ${note}`);
        }
    }

    lines.push('');
    return lines.join('\n');
}
