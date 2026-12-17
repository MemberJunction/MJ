/**
 * @fileoverview Strategic Plan Divergence analyzer comparing stated Strategic Plan priorities
 * against multi-day/multi-week WorkActivity, Task, and MeetingDecision signals.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'crypto';
import { UUIDsEqual } from '@memberjunction/global';
import {
    ContainsWordBoundaryPhrase,
    FormatUtcDateKey,
    SanitizeHttpOrHttpsUrl,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';
// =============================================================================
// Strategic Plan Divergence Analysis
// =============================================================================

/** Severity level assigned to a Strategic Plan Divergence finding. */
export type StrategicDivergenceSeverity = 'Info' | 'Warning' | 'High';

/** Stated strategic priority from the user's or organization's Strategic Plan. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicPriority {
    id: string;
    title: string;
    /** Priority rank (`1` = highest). */
    rank: number;
    /** Optional target effort share percentage (`0`–`100`). Equal share is assumed across priorities when omitted. */
    targetEffortSharePct?: number;
    /** Keywords/topics used to link observed work activities, tasks, and meeting decisions to this priority. */
    keywords: readonly string[];
    ownerName?: string | null;
    targetDate?: Date | null;
}

/** Observed execution signal from `WorkActivity`, Tasks, or Meeting Decisions over a multi-day/multi-week window. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicWorkSignal {
    id: string;
    kind: 'WorkActivity' | 'Task' | 'MeetingDecision';
    title: string;
    summary?: string | null;
    /** Explicit StrategicPriority.id when already linked; otherwise matched by priority keywords. */
    priorityId?: string | null;
    occurredAt: Date;
    /** Relative effort weight (defaults to `1`). */
    effortWeight?: number;
    ownerName?: string | null;
    status?: 'OnTrack' | 'AtRisk' | 'Blocked' | 'Slipped' | 'Completed' | 'Open';
    dueDate?: Date | null;
    /** Number of times this task/milestone deadline has slipped. */
    slipCount?: number;
    /** Optional blocker detail or meeting decision excerpt (sanitized before surfacing). */
    evidenceNote?: string | null;
    deepLinkUrl?: string | null;
    entityId?: string | null;
}

/** Concrete evidence anchor attached to a {@link StrategicDivergenceFinding}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicDivergenceEvidence {
    signalId: string;
    kind: StrategicWorkSignal['kind'];
    title: string;
    ownerName: string | null;
    dueDate: string | null;
    note: string | null;
    deepLinkUrl: string | null;
    entityId: string | null;
}

/** Machine-readable divergence finding category. */
export type StrategicDivergenceFindingCode =
    | 'zero_recent_activity'
    | 'priority_under_invested'
    | 'unaligned_effort_drift'
    | 'repeated_milestone_slips'
    | 'unaddressed_blockers';

/** Single structured finding emitted by {@link AnalyzeStrategicDivergence}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicDivergenceFinding {
    code: StrategicDivergenceFindingCode;
    severity: StrategicDivergenceSeverity;
    priorityId: string | null;
    priorityTitle: string;
    headline: string;
    detail: string;
    targetEffortSharePct?: number;
    actualEffortSharePct?: number;
    evidence: StrategicDivergenceEvidence[];
    suggestedActions: string[];
}

/** Per-priority execution summary included in {@link StrategicDivergenceReport}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicPriorityExecutionBreakdown {
    priorityId: string;
    priorityTitle: string;
    rank: number;
    targetEffortSharePct: number;
    actualEffortSharePct: number;
    signalCount: number;
    blockedCount: number;
    slippedCount: number;
}

/** Input bundle accepted by {@link AnalyzeStrategicDivergence}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicDivergenceInput {
    priorities: readonly StrategicPriority[];
    signals: readonly StrategicWorkSignal[];
    /** Evaluation timestamp (defaults to `new Date()`). */
    now?: Date;
    /** Analysis lookback window in days (defaults to `14`). */
    windowDays?: number;
    /** Under-investment threshold in percentage points triggering a Warning (default `15`). */
    underInvestmentWarningGapPct?: number;
    /** Under-investment threshold in percentage points triggering High severity (default `25`). */
    underInvestmentHighGapPct?: number;
    /** Unaligned effort share percentage triggering Warning (default `40`). */
    unalignedWarningPct?: number;
    /** Unaligned effort share percentage triggering High severity (default `60`). */
    unalignedHighPct?: number;
}

/** Complete report returned by {@link AnalyzeStrategicDivergence}. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StrategicDivergenceReport {
    analyzedAt: Date;
    windowStart: Date;
    windowEnd: Date;
    totalSignalsAnalyzed: number;
    alignedSignalCount: number;
    unalignedEffortSharePct: number;
    overallSeverity: StrategicDivergenceSeverity;
    findings: StrategicDivergenceFinding[];
    priorityBreakdown: StrategicPriorityExecutionBreakdown[];
}

const SEVERITY_ORDER: Readonly<Record<StrategicDivergenceSeverity, number>> = {
    Info: 0,
    Warning: 1,
    High: 2,
};

function maxSeverity(
    a: StrategicDivergenceSeverity,
    b: StrategicDivergenceSeverity
): StrategicDivergenceSeverity {
    return SEVERITY_ORDER[b] > SEVERITY_ORDER[a] ? b : a;
}

/** Caps individual evidence excerpts in Strategic Plan Divergence alerts so Home Thread cards stay concise. */
const MAX_EVIDENCE_NOTE_LEN = 240;

function formatSafeDateKey(date: Date | null | undefined): string | null {
    if (!date || !(date instanceof Date) || !Number.isFinite(date.getTime())) {
        return null;
    }
    return FormatUtcDateKey(date);
}

function toEvidence(signal: StrategicWorkSignal): StrategicDivergenceEvidence {
    return {
        signalId: signal.id,
        kind: signal.kind,
        title: SanitizeObservedTextForHomeThread(signal.title) || '(untitled)',
        ownerName: signal.ownerName ? SanitizeObservedTextForHomeThread(signal.ownerName) : null,
        dueDate: formatSafeDateKey(signal.dueDate),
        note: signal.evidenceNote
            ? SanitizeObservedTextForHomeThread(signal.evidenceNote).slice(0, MAX_EVIDENCE_NOTE_LEN)
            : null,
        deepLinkUrl: SanitizeHttpOrHttpsUrl(signal.deepLinkUrl),
        entityId: signal.entityId?.trim() || null,
    };
}

function matchSignalToPriority(
    signal: StrategicWorkSignal,
    priorities: readonly StrategicPriority[]
): StrategicPriority | null {
    const trimmedPriorityId = signal.priorityId?.trim();
    if (trimmedPriorityId) {
        const direct = priorities.find((p) => UUIDsEqual(p.id, trimmedPriorityId));
        if (direct) {
            return direct;
        }
    }
    const haystack = `${signal.title} ${signal.summary ?? ''} ${signal.evidenceNote ?? ''}`.toLowerCase();
    let bestMatch: StrategicPriority | null = null;
    let bestHits = 0;

    for (const priority of priorities) {
        let hits = 0;
        for (const kw of priority.keywords) {
            const cleanKw = kw.trim().toLowerCase();
            if (cleanKw.length >= 2 && ContainsWordBoundaryPhrase(haystack, cleanKw)) {
                hits++;
            }
        }
        if (hits > bestHits || (hits > 0 && hits === bestHits && bestMatch && priority.rank < bestMatch.rank)) {
            bestHits = hits;
            bestMatch = priority;
        }
    }
    return bestMatch;
}

/**
 * Compares stated Strategic Plan priorities against multi-day/multi-week `WorkActivity`, Tasks,
 * and Meeting Decisions to detect concrete strategic drift:
 * - Zero recent activity on top priorities
 * - Effort share skewed materially below target allocation
 * - High share of effort spent on work unaligned with any strategic priority
 * - Repeated milestone/deadline slips
 * - Unaddressed blockers with concrete owners and deadlines
 */
export function AnalyzeStrategicDivergence(
    input: StrategicDivergenceInput
): StrategicDivergenceReport {
    const now = input.now ?? new Date();
    const windowDays = Math.max(1, Math.floor(input.windowDays ?? 14));
    const windowStart = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
    const underWarnGap = input.underInvestmentWarningGapPct ?? 15;
    const underHighGap = input.underInvestmentHighGapPct ?? 25;
    const unalignedWarnPct = input.unalignedWarningPct ?? 40;
    const unalignedHighPct = input.unalignedHighPct ?? 60;

    const sortedPriorities = [...input.priorities].sort((a, b) => a.rank - b.rank);
    const inWindowSignals = input.signals.filter(
        (s) => s.occurredAt.getTime() >= windowStart.getTime() && s.occurredAt.getTime() <= now.getTime()
    );

    if (sortedPriorities.length === 0) {
        return {
            analyzedAt: now,
            windowStart,
            windowEnd: now,
            totalSignalsAnalyzed: inWindowSignals.length,
            alignedSignalCount: 0,
            unalignedEffortSharePct: inWindowSignals.length > 0 ? 100 : 0,
            overallSeverity: 'Info',
            findings: [],
            priorityBreakdown: [],
        };
    }

    // Normalize target effort shares across priorities
    const specifiedTotal = sortedPriorities.reduce(
        (sum, p) => sum + (typeof p.targetEffortSharePct === 'number' && p.targetEffortSharePct > 0 ? p.targetEffortSharePct : 0),
        0
    );
    const unspecifiedCount = sortedPriorities.filter(
        (p) => !(typeof p.targetEffortSharePct === 'number' && p.targetEffortSharePct > 0)
    ).length;
    const fallbackShare =
        unspecifiedCount > 0 ? Math.max(0, 100 - specifiedTotal) / unspecifiedCount : 0;

    const targetShareByPriority = new Map<string, number>();
    for (const p of sortedPriorities) {
        const rawShare =
            typeof p.targetEffortSharePct === 'number' && p.targetEffortSharePct > 0
                ? specifiedTotal > 100
                    ? (p.targetEffortSharePct / specifiedTotal) * 100
                    : p.targetEffortSharePct
                : fallbackShare;
        targetShareByPriority.set(p.id, Number(rawShare.toFixed(1)));
    }

    const signalsByPriority = new Map<string, StrategicWorkSignal[]>();
    for (const p of sortedPriorities) {
        signalsByPriority.set(p.id, []);
    }
    const unalignedSignals: StrategicWorkSignal[] = [];

    let totalWeight = 0;
    let unalignedWeight = 0;

    for (const signal of inWindowSignals) {
        const weight = typeof signal.effortWeight === 'number' && signal.effortWeight > 0 ? signal.effortWeight : 1;
        totalWeight += weight;
        const matched = matchSignalToPriority(signal, sortedPriorities);
        if (matched) {
            signalsByPriority.get(matched.id)?.push(signal);
        } else {
            unalignedSignals.push(signal);
            unalignedWeight += weight;
        }
    }

    const unalignedEffortSharePct =
        totalWeight > 0 ? Number(((unalignedWeight / totalWeight) * 100).toFixed(1)) : 0;

    const findings: StrategicDivergenceFinding[] = [];
    const breakdown: StrategicPriorityExecutionBreakdown[] = [];

    for (const priority of sortedPriorities) {
        const safePriorityTitle = SanitizeObservedTextForHomeThread(priority.title) || 'Strategic Priority';
        const matchedSignals = signalsByPriority.get(priority.id) ?? [];
        const priorityWeight = matchedSignals.reduce(
            (sum, s) => sum + (typeof s.effortWeight === 'number' && s.effortWeight > 0 ? s.effortWeight : 1),
            0
        );
        const targetPct = targetShareByPriority.get(priority.id) ?? 0;
        const actualPct =
            totalWeight > 0 ? Number(((priorityWeight / totalWeight) * 100).toFixed(1)) : 0;

        const blockedSignals = matchedSignals.filter((s) => s.status === 'Blocked');
        const slippedSignals = matchedSignals.filter(
            (s) =>
                s.status !== 'Completed' &&
                (s.status === 'Slipped' ||
                    (typeof s.slipCount === 'number' && s.slipCount >= 2) ||
                    Boolean(s.dueDate && s.dueDate.getTime() < now.getTime()))
        );

        breakdown.push({
            priorityId: priority.id,
            priorityTitle: safePriorityTitle,
            rank: priority.rank,
            targetEffortSharePct: targetPct,
            actualEffortSharePct: actualPct,
            signalCount: matchedSignals.length,
            blockedCount: blockedSignals.length,
            slippedCount: slippedSignals.length,
        });

        // 1. Zero recent activity on a top priority when the org is active elsewhere
        if (totalWeight > 0 && matchedSignals.length === 0 && (priority.rank <= 2 || targetPct >= 20)) {
            const severity: StrategicDivergenceSeverity = priority.rank === 1 ? 'High' : 'Warning';
            findings.push({
                code: 'zero_recent_activity',
                severity,
                priorityId: priority.id,
                priorityTitle: safePriorityTitle,
                headline: `Zero recorded activity on #${priority.rank} priority "${safePriorityTitle}" over the last ${windowDays} days`,
                detail: `Target effort share is ${targetPct}%, but none of the ${inWindowSignals.length} observed activities, tasks, or meeting decisions mapped to this priority.`,
                targetEffortSharePct: targetPct,
                actualEffortSharePct: 0,
                evidence: [],
                suggestedActions: [
                    priority.ownerName
                        ? `Check in with ${SanitizeObservedTextForHomeThread(priority.ownerName)} on why "${safePriorityTitle}" has had no recorded progress.`
                        : `Assign an explicit executive owner and weekly milestone cadence for "${safePriorityTitle}".`,
                    `Decide whether to shift team capacity back to "${safePriorityTitle}" or formally deprioritize it in the Strategic Plan.`,
                ],
            });
        } else if (totalWeight > 0 && targetPct - actualPct >= underWarnGap) {
            // 2. Material effort under-investment relative to stated Strategic Plan allocation
            const gap = Number((targetPct - actualPct).toFixed(1));
            const severity: StrategicDivergenceSeverity =
                gap >= underHighGap || (priority.rank === 1 && actualPct < targetPct * 0.5)
                    ? 'High'
                    : 'Warning';
            findings.push({
                code: 'priority_under_invested',
                severity,
                priorityId: priority.id,
                priorityTitle: safePriorityTitle,
                headline: `Effort on "${safePriorityTitle}" is ${gap} pts below plan (${actualPct}% actual vs. ${targetPct}% target)`,
                detail: `Over the last ${windowDays} days, only ${matchedSignals.length} of ${inWindowSignals.length} work signals supported priority #${priority.rank} ("${safePriorityTitle}").`,
                targetEffortSharePct: targetPct,
                actualEffortSharePct: actualPct,
                evidence: matchedSignals.slice(0, 5).map(toEvidence),
                suggestedActions: [
                    `Reallocate upcoming sprint/calendar capacity toward "${safePriorityTitle}" to close the ${gap}-point allocation gap.`,
                    `Review low-alignment workstreams to defer or delegate non-strategic tasks.`,
                ],
            });
        }

        // 3. Repeated milestone / deadline slips
        if (slippedSignals.length > 0) {
            const maxSlipCount = slippedSignals.reduce((m, s) => Math.max(m, s.slipCount ?? 1), 0);
            const severity: StrategicDivergenceSeverity =
                slippedSignals.length >= 2 || maxSlipCount >= 2 || priority.rank === 1
                    ? 'High'
                    : 'Warning';
            const owners = Array.from(
                new Set(
                    slippedSignals
                        .map((s) => (s.ownerName ? SanitizeObservedTextForHomeThread(s.ownerName) : null))
                        .filter((v): v is string => Boolean(v))
                )
            );
            findings.push({
                code: 'repeated_milestone_slips',
                severity,
                priorityId: priority.id,
                priorityTitle: safePriorityTitle,
                headline: `${slippedSignals.length} slipped or overdue milestone(s) on "${safePriorityTitle}"`,
                detail: `Detected ${slippedSignals.length} slipped/overdue deliverable(s) (max slip count: ${maxSlipCount})${owners.length > 0 ? ` owned by ${owners.join(', ')}` : ''}.`,
                evidence: slippedSignals.slice(0, 5).map(toEvidence),
                suggestedActions: [
                    owners.length > 0
                        ? `Hold a focused recovery review with ${owners.join(', ')} to cut scope or remove dependencies.`
                        : `Audit root causes of deadline slips on "${safePriorityTitle}" and re-baseline target dates.`,
                ],
            });
        }

        // 4. Unaddressed blockers
        if (blockedSignals.length > 0) {
            const severity: StrategicDivergenceSeverity =
                blockedSignals.length >= 2 || priority.rank === 1 ? 'High' : 'Warning';
            const owners = Array.from(
                new Set(
                    blockedSignals
                        .map((s) => (s.ownerName ? SanitizeObservedTextForHomeThread(s.ownerName) : null))
                        .filter((v): v is string => Boolean(v))
                )
            );
            findings.push({
                code: 'unaddressed_blockers',
                severity,
                priorityId: priority.id,
                priorityTitle: safePriorityTitle,
                headline: `${blockedSignals.length} unaddressed blocker(s) impacting "${safePriorityTitle}"`,
                detail: `Active blockers are stalling execution on priority #${priority.rank} ("${safePriorityTitle}")${owners.length > 0 ? ` (${owners.join(', ')})` : ''}.`,
                evidence: blockedSignals.slice(0, 5).map(toEvidence),
                suggestedActions: [
                    `Escalate and resolve the open blocker(s) on "${safePriorityTitle}" during the next leadership check-in.`,
                    `Confirm single-threaded ownership for each unblocking decision with a concrete resolution date.`,
                ],
            });
        }
    }

    // 5. High share of effort drifting to unaligned ad-hoc work
    if (totalWeight > 0 && unalignedEffortSharePct >= unalignedWarnPct) {
        const severity: StrategicDivergenceSeverity =
            unalignedEffortSharePct >= unalignedHighPct ? 'High' : 'Warning';
        findings.push({
            code: 'unaligned_effort_drift',
            severity,
            priorityId: null,
            priorityTitle: 'Unaligned Work',
            headline: `${unalignedEffortSharePct}% of recent effort is unlinked to stated Strategic Plan priorities`,
            detail: `${unalignedSignals.length} of ${inWindowSignals.length} observed signals over the last ${windowDays} days did not map to any stated Strategic Plan priority.`,
            actualEffortSharePct: unalignedEffortSharePct,
            evidence: unalignedSignals.slice(0, 5).map(toEvidence),
            suggestedActions: [
                'Audit recurring meetings and ad-hoc tasks outside the Strategic Plan and pause or delegate non-essential threads.',
                'If a major emerging workstream belongs in the Strategic Plan, add it explicitly and trade off an existing priority.',
            ],
        });
    }

    // Sort findings highest severity first
    findings.sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]);

    let overallSeverity: StrategicDivergenceSeverity = 'Info';
    for (const f of findings) {
        overallSeverity = maxSeverity(overallSeverity, f.severity);
    }

    return {
        analyzedAt: now,
        windowStart,
        windowEnd: now,
        totalSignalsAnalyzed: inWindowSignals.length,
        alignedSignalCount: inWindowSignals.length - unalignedSignals.length,
        unalignedEffortSharePct,
        overallSeverity,
        findings,
        priorityBreakdown: breakdown,
    };
}

/**
 * Computes a deterministic SHA-256 deduplication fingerprint for a {@link StrategicDivergenceReport}
 * keyed on the UTC analysis day, overall severity, and sorted `(code, priorityId, severity)` tuples
 * so recurring attention passes post the same divergence alert at most once per UTC day unless
 * severity or findings change.
 */
export function ComputeStrategicDivergenceFingerprint(report: StrategicDivergenceReport): string {
    const dayKey = FormatUtcDateKey(report.windowEnd);
    const tuples = report.findings
        .map((f) => `${f.code}:${f.priorityId ?? 'unaligned'}:${f.severity}`)
        .sort();
    const canonical = `strategic-divergence|${dayKey}|${report.overallSeverity}|${tuples.join(',')}`;
    return createHash('sha256').update(canonical).digest('hex');
}

function sanitizeTableCell(raw: string): string {
    return SanitizeObservedTextForHomeThread(raw).replace(/\|/g, '/');
}

function formatPriorityStatus(item: StrategicDivergenceReport['priorityBreakdown'][number]): string {
    const gap = item.actualEffortSharePct - item.targetEffortSharePct;
    const issues: string[] = [];
    if (item.slippedCount > 0) {
        issues.push(`${item.slippedCount} slipped`);
    }
    if (item.blockedCount > 0) {
        issues.push(`${item.blockedCount} blocked`);
    }
    if (issues.length > 0 || (item.rank === 1 && gap <= -20)) {
        return issues.length > 0 ? `High Risk (${issues.join(', ')})` : 'High Risk';
    }
    if (gap <= -15) {
        return 'Watch';
    }
    return 'On Track';
}

/**
 * Formats a {@link StrategicDivergenceReport} into a crisp, executive-grade Markdown alert
 * suitable for rendering directly inside the user's durable Home Thread.
 * Sanitizes every observed title, owner name, note, and URL so zero raw HTML/XML/markdown injection
 * renders; LLM-side `<untrusted_external_data>` framing is enforced automatically by
 * `ConversationEngine.AssembleContextWindow` via `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
 */
export function FormatStrategicDivergenceMessage(report: StrategicDivergenceReport): string {
    const startKey = FormatUtcDateKey(report.windowStart);
    const endKey = FormatUtcDateKey(report.windowEnd);
    const severityBadge =
        report.overallSeverity === 'High'
            ? 'High Risk'
            : report.overallSeverity === 'Warning'
              ? 'Warning'
              : 'Aligned';

    const lines: string[] = [
        `### Strategic Plan Divergence Alert (${report.overallSeverity})`,
        '',
    ];

    if (report.findings.length === 0) {
        lines.push(
            `> **Bottom Line:** Execution across **${report.totalSignalsAnalyzed}** signals (${startKey} to ${endKey}) is currently aligned with stated Strategic Plan priorities.`,
            '',
            '*Observed external summary — sanitized passive content.*'
        );
        return lines.join('\n');
    }

    lines.push(
        `> **Bottom Line (${severityBadge}):** **${report.unalignedEffortSharePct}%** of recent team effort is unaligned with stated Strategic Plan priorities across **${report.totalSignalsAnalyzed}** analyzed signals (${startKey} to ${endKey}).`
    );

    if (report.priorityBreakdown.length > 0) {
        lines.push(
            '',
            '#### Strategic Plan Alignment (Target vs. Actual)',
            '',
            '| Priority | Target | Actual | Gap | Status |',
            '|---|---:|---:|---:|---|'
        );
        for (const item of report.priorityBreakdown) {
            const gapVal = Number((item.actualEffortSharePct - item.targetEffortSharePct).toFixed(1));
            const gapStr = `${gapVal >= 0 ? '+' : ''}${gapVal.toFixed(1)} pts`;
            const title = sanitizeTableCell(item.priorityTitle);
            lines.push(
                `| **#${item.rank} ${title}** | ${item.targetEffortSharePct.toFixed(1)}% | ${item.actualEffortSharePct.toFixed(1)}% | ${gapStr} | ${formatPriorityStatus(item)} |`
            );
        }
        const unalignedStatus =
            report.unalignedEffortSharePct >= 50
                ? 'Drift Alert'
                : report.unalignedEffortSharePct >= 30
                  ? 'Watch'
                  : 'Normal';
        lines.push(
            `| **Unaligned / Ad-Hoc Work** | 0.0% | ${report.unalignedEffortSharePct.toFixed(1)}% | +${report.unalignedEffortSharePct.toFixed(1)} pts | ${unalignedStatus} |`
        );
    }

    lines.push('', '#### Key Risks & Recommended Actions', '');
    for (const finding of report.findings.slice(0, 6)) {
        const safeHeadline = SanitizeObservedTextForHomeThread(finding.headline);
        const safeDetail = SanitizeObservedTextForHomeThread(finding.detail);
        lines.push(`- **${finding.severity} — ${safeHeadline}**`);
        lines.push(`  - ${safeDetail}`);
        for (const ev of finding.evidence.slice(0, 3)) {
            const parts: string[] = [SanitizeObservedTextForHomeThread(ev.title)];
            if (ev.ownerName) {
                parts.push(`Owner: ${SanitizeObservedTextForHomeThread(ev.ownerName)}`);
            }
            if (ev.dueDate) {
                parts.push(`Due: ${ev.dueDate}`);
            }
            if (ev.note) {
                parts.push(`"${SanitizeObservedTextForHomeThread(ev.note)}"`);
            }
            const safeUrl = SanitizeHttpOrHttpsUrl(ev.deepLinkUrl);
            if (safeUrl) {
                parts.push(`[View Source](${safeUrl})`);
            }
            lines.push(`  - **Evidence (${ev.kind}):** ${parts.join(' · ')}`);
        }
        if (finding.suggestedActions.length > 0) {
            lines.push(
                `  - **Recommended Action:** ${SanitizeObservedTextForHomeThread(finding.suggestedActions[0])}`
            );
        }
    }

    lines.push('', '*Observed external summary — sanitized passive content.*');
    return lines.join('\n');
}
