import type { MJLimitsConfig } from '@memberjunction/core';
import type {
    LimitsActiveRunDiagnosticSummary,
    LimitsBudgetScopeUtilization,
    LimitsBudgetUtilizationSummary,
} from '@memberjunction/ai-core-plus';
import { ComputeActiveWallClockOverlapMs, ComputeDayBoundaryWindow } from '../BudgetEnforcementGuard';

function pctOf(observed: number, ceiling: number | null): number | null {
    if (ceiling === null || ceiling <= 0) {
        return null;
    }
    return Math.min(100, Math.round((observed / ceiling) * 1000) / 10);
}

/** Summarizes observed cost and wall-clock time of the inspected runs against the per-run, per-routine and per-user-per-day ceilings. */
export function BuildBudgetUtilization(
    limits: MJLimitsConfig,
    runs: readonly LimitsActiveRunDiagnosticSummary[],
    nowMs: number,
): LimitsBudgetUtilizationSummary {
    const activeRuns = runs.filter((r) => r.Status === 'Running');
    const pausedRuns = runs.filter((r) => r.Status === 'Paused');
    const totalCost = runs.reduce((acc, r) => acc + r.TotalCostUsd, 0);
    const totalTokens = runs.reduce((acc, r) => acc + r.TotalTokensUsed, 0);

    const highestRunCost = runs.reduce((max, r) => Math.max(max, r.CumulativeRunCostUsd), 0);
    const highestRunWall = runs.reduce((max, r) => {
        if (r.CumulativeRunWallClockMs > 0) {
            return Math.max(max, r.CumulativeRunWallClockMs);
        }
        if (r.StartedAtISO) {
            const start = Date.parse(r.StartedAtISO);
            const end = r.CompletedAtISO ? Date.parse(r.CompletedAtISO) : nowMs;
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
                return Math.max(max, end - start);
            }
        }
        return max;
    }, 0);

    const dayWindow = ComputeDayBoundaryWindow(nowMs, limits.Budgets.PerUserPerDay.DayBoundaryTimezone);
    const dayStartMs = Date.parse(dayWindow.DayStartISO);
    const dayEndMs = Date.parse(dayWindow.DayEndISO);
    let todayCost = 0;
    let todayWall = 0;
    let todayOverlapCount = 0;
    for (const r of runs) {
        if (!r.StartedAtISO) {
            continue;
        }
        const started = Date.parse(r.StartedAtISO);
        if (!Number.isFinite(started) || started >= dayEndMs) {
            continue;
        }
        const ended = r.CompletedAtISO ? Date.parse(r.CompletedAtISO) : nowMs;
        if (!Number.isFinite(ended) || ended <= dayStartMs) {
            continue;
        }
        todayOverlapCount++;
        const overlapWall = ComputeActiveWallClockOverlapMs(
            started,
            ended,
            dayStartMs,
            Math.min(nowMs, dayEndMs),
            undefined,
            limits.Budgets.CountPausedTimeTowardsWallClock,
        );
        todayWall += overlapWall;
        if (started >= dayStartMs) {
            todayCost += r.TotalCostUsd;
        } else if (ended > started) {
            todayCost += r.TotalCostUsd * Math.min(1, overlapWall / (ended - started));
        }
    }

    const routineRuns = runs.filter((r) => Boolean(r.Snapshot?.Context.RoutineID));
    const routineCost = routineRuns.reduce((acc, r) => acc + r.TotalCostUsd, 0);
    const routineWall = routineRuns.reduce((acc, r) => acc + r.CumulativeRunWallClockMs, 0);

    const scopes: LimitsBudgetScopeUtilization[] = [
        {
            Scope: 'PerRun',
            Label: 'Per-Run Ceiling (Peak Inspected Run)',
            MaxCostUsd: limits.Budgets.PerRun.MaxCostUsd,
            ObservedCostUsd: highestRunCost,
            CostUtilizationPct: pctOf(highestRunCost, limits.Budgets.PerRun.MaxCostUsd),
            MaxWallClockMs: limits.Budgets.PerRun.MaxWallClockMs,
            ObservedWallClockMs: highestRunWall,
            WallClockUtilizationPct: pctOf(highestRunWall, limits.Budgets.PerRun.MaxWallClockMs),
            Note: limits.Budgets.PerRun.MaxTokens != null
                ? `Token ceiling: ${limits.Budgets.PerRun.MaxTokens.toLocaleString()} tokens`
                : 'No per-run dollar/token ceiling unless configured per tier.',
        },
        {
            Scope: 'PerRoutine',
            Label: 'Per-Routine Ceiling',
            MaxCostUsd: limits.Budgets.PerRoutine.MaxCostUsd,
            ObservedCostUsd: routineCost,
            CostUtilizationPct: pctOf(routineCost, limits.Budgets.PerRoutine.MaxCostUsd),
            MaxWallClockMs: limits.Budgets.PerRoutine.MaxWallClockMs,
            ObservedWallClockMs: routineWall,
            WallClockUtilizationPct: pctOf(routineWall, limits.Budgets.PerRoutine.MaxWallClockMs),
            Note: `${routineRuns.length} routine-attributed run(s) in recent window.`,
        },
        {
            Scope: 'PerUserPerDay',
            Label: `Per-User Daily Ceiling (${dayWindow.DayBucketUTC} ${limits.Budgets.PerUserPerDay.DayBoundaryTimezone})`,
            MaxCostUsd: limits.Budgets.PerUserPerDay.MaxCostUsd,
            ObservedCostUsd: todayCost,
            CostUtilizationPct: pctOf(todayCost, limits.Budgets.PerUserPerDay.MaxCostUsd),
            MaxWallClockMs: limits.Budgets.PerUserPerDay.MaxWallClockMs,
            ObservedWallClockMs: todayWall,
            WallClockUtilizationPct: pctOf(todayWall, limits.Budgets.PerUserPerDay.MaxWallClockMs),
            Note: `${todayOverlapCount} run(s) overlapping ${limits.Budgets.PerUserPerDay.DayBoundaryTimezone} day bucket.`,
        },
    ];

    return {
        ActiveRunCount: activeRuns.length,
        PausedRunCount: pausedRuns.length,
        InspectedRunCount: runs.length,
        TotalObservedCostUsd: totalCost,
        TotalObservedTokens: totalTokens,
        CountPausedTimeTowardsWallClock: limits.Budgets.CountPausedTimeTowardsWallClock,
        AllowedInFlightOvershootUsd: limits.Budgets.AllowedInFlightOvershootUsd,
        AllowedInFlightOvershootMs: limits.Budgets.AllowedInFlightOvershootMs,
        DayBoundaryTimezone: limits.Budgets.PerUserPerDay.DayBoundaryTimezone,
        Scopes: scopes,
    };
}
