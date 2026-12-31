/**
 * @fileoverview Centralized deployment limits configuration and singleton resolver.
 *
 * Provides read ceilings (`ReadLimitPolicy`), budget defaults, and tuning defaults
 * configurable through `mj.config.cjs` without introducing circular package dependencies.
 *
 * @module @memberjunction/core
 */

import { BaseSingleton } from '@memberjunction/global';

function IsPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deployment ceilings shared by read providers and vector processing. */
export interface ReadLimitPolicy {
    readonly MaxViewRows: number;
    readonly MaxQueryRows: number;
    readonly MaxResultBytes: number;
    readonly MaxBatchItems: number;
    readonly MaxBatchBytes: number;
    readonly MaxVectorBatchSize: number;
}

export interface MJLimitsResourceGuardsConfig extends ReadLimitPolicy {}

export interface MJLimitsBudgetScopeConfig {
    MaxCostUsd: number | null;
    MaxWallClockMs: number | null;
    MaxTokens: number | null;
}

export interface MJLimitsDailyBudgetScopeConfig extends MJLimitsBudgetScopeConfig {
    DayBoundaryTimezone: string;
}

export interface MJLimitsBudgetsConfig {
    PerRun: MJLimitsBudgetScopeConfig;
    PerRoutine: MJLimitsBudgetScopeConfig;
    PerUserPerDay: MJLimitsDailyBudgetScopeConfig;
}

export interface MJLimitsTuningConfig {
    MaxPerAgentCacheEntries: number;
}

export interface MJLimitsConfig {
    ResourceGuards: MJLimitsResourceGuardsConfig;
    Budgets: MJLimitsBudgetsConfig;
    Tuning: MJLimitsTuningConfig;
}

export interface MJLimitsOverride {
    ResourceGuards?: Partial<MJLimitsResourceGuardsConfig>;
    Budgets?: {
        PerRun?: Partial<MJLimitsBudgetScopeConfig>;
        PerRoutine?: Partial<MJLimitsBudgetScopeConfig>;
        PerUserPerDay?: Partial<MJLimitsDailyBudgetScopeConfig>;
    };
    Tuning?: Partial<MJLimitsTuningConfig>;
}

/** Loose input object accepted from `mj.config.cjs` (supports camelCase or PascalCase keys). */
export type LimitsInputObject = Record<string, unknown>;

export interface ResolvedLimitsResult {
    readonly Limits: MJLimitsConfig;
}

export const CODE_FALLBACK_LIMITS: Readonly<MJLimitsConfig> = {
    ResourceGuards: {
        // Allow substantial interactive pages while bounding entity materialization.
        MaxViewRows: 10_000,
        // Give saved and ad-hoc queries the same ordinary page allowance.
        MaxQueryRows: 10_000,
        // Bound wide rows to a 16 MiB serialized response.
        MaxResultBytes: 16 * 1024 * 1024,
        // BaseAIEngine loads 52 metadata entities in one RunViews batch. Allow core engines
        // room to grow while bounding request amplification.
        MaxBatchItems: 100,
        // Allow two full-size responses per batch to bound aggregate memory.
        MaxBatchBytes: 32 * 1024 * 1024,
        // Limit vector processing bursts to ten ordinary batches.
        MaxVectorBatchSize: 500,
    },
    Budgets: {
        PerRun: {
            MaxCostUsd: null,
            MaxWallClockMs: null,
            MaxTokens: null,
        },
        PerRoutine: {
            MaxCostUsd: null,
            MaxWallClockMs: null,
            MaxTokens: null,
        },
        PerUserPerDay: {
            MaxCostUsd: null,
            MaxWallClockMs: null,
            MaxTokens: null,
            DayBoundaryTimezone: 'UTC',
        },
    },
    Tuning: {
        // Upper bound on per-agent preloaded cache entries per provider before LRU eviction.
        MaxPerAgentCacheEntries: 500,
    },
};

function readPositiveInt(obj: Record<string, unknown> | undefined, pascalKey: string, camelKey: string): number | undefined {
    if (!obj) return undefined;
    const raw = obj[pascalKey] !== undefined ? obj[pascalKey] : obj[camelKey];
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
}

function readNullablePositiveNumber(obj: Record<string, unknown> | undefined, pascalKey: string, camelKey: string): number | null | undefined {
    if (!obj) return undefined;
    const raw = obj[pascalKey] !== undefined ? obj[pascalKey] : obj[camelKey];
    if (raw === null) return null;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function readSection(root: Record<string, unknown>, pascalKey: string, camelKey: string): Record<string, unknown> | undefined {
    const raw = root[pascalKey] !== undefined ? root[pascalKey] : root[camelKey];
    return IsPlainObject(raw) ? (raw as Record<string, unknown>) : undefined;
}

function normalizeLimitsInput(input: MJLimitsOverride | LimitsInputObject): MJLimitsOverride {
    const root = input as Record<string, unknown>;
    const out: MJLimitsOverride = {};

    const rg = readSection(root, 'ResourceGuards', 'resourceGuards');
    if (rg) {
        const parsed: Partial<Record<keyof MJLimitsResourceGuardsConfig, number>> = {};
        const pairs: ReadonlyArray<[keyof MJLimitsResourceGuardsConfig, string]> = [
            ['MaxViewRows', 'maxViewRows'],
            ['MaxQueryRows', 'maxQueryRows'],
            ['MaxResultBytes', 'maxResultBytes'],
            ['MaxBatchItems', 'maxBatchItems'],
            ['MaxBatchBytes', 'maxBatchBytes'],
            ['MaxVectorBatchSize', 'maxVectorBatchSize'],
        ];
        for (const [pascalKey, camelKey] of pairs) {
            const val = readPositiveInt(rg, pascalKey, camelKey);
            if (val !== undefined) parsed[pascalKey] = val;
        }
        if (Object.keys(parsed).length > 0) out.ResourceGuards = parsed;
    }

    const budgets = readSection(root, 'Budgets', 'budgets');
    if (budgets) {
        const parsedBudgets: NonNullable<MJLimitsOverride['Budgets']> = {};
        const parseScope = (sec: Record<string, unknown> | undefined): Partial<MJLimitsBudgetScopeConfig> | undefined => {
            if (!sec) return undefined;
            const s: Partial<MJLimitsBudgetScopeConfig> = {};
            const cost = readNullablePositiveNumber(sec, 'MaxCostUsd', 'maxCostUsd');
            const wall = readNullablePositiveNumber(sec, 'MaxWallClockMs', 'maxWallClockMs');
            const tokens = readNullablePositiveNumber(sec, 'MaxTokens', 'maxTokens');
            if (cost !== undefined) s.MaxCostUsd = cost;
            if (wall !== undefined) s.MaxWallClockMs = wall;
            if (tokens !== undefined) s.MaxTokens = tokens;
            return Object.keys(s).length > 0 ? s : undefined;
        };
        const perRun = parseScope(readSection(budgets, 'PerRun', 'perRun'));
        if (perRun) parsedBudgets.PerRun = perRun;
        const perRoutine = parseScope(readSection(budgets, 'PerRoutine', 'perRoutine'));
        if (perRoutine) parsedBudgets.PerRoutine = perRoutine;
        const dailySec = readSection(budgets, 'PerUserPerDay', 'perUserPerDay');
        const perDaily = parseScope(dailySec);
        const tzRaw = dailySec?.DayBoundaryTimezone ?? dailySec?.dayBoundaryTimezone;
        if (perDaily || (typeof tzRaw === 'string' && tzRaw.trim().length > 0)) {
            parsedBudgets.PerUserPerDay = {
                ...(perDaily ?? {}),
                ...(typeof tzRaw === 'string' && tzRaw.trim().length > 0 ? { DayBoundaryTimezone: tzRaw.trim() } : {}),
            };
        }
        if (Object.keys(parsedBudgets).length > 0) out.Budgets = parsedBudgets;
    }

    const tuning = readSection(root, 'Tuning', 'tuning');
    if (tuning) {
        const maxCache = readPositiveInt(tuning, 'MaxPerAgentCacheEntries', 'maxPerAgentCacheEntries');
        if (maxCache !== undefined) {
            out.Tuning = { MaxPerAgentCacheEntries: maxCache };
        }
    }

    return out;
}

/**
 * Process-wide limits resolver singleton. Host servers register `mj.config.cjs` limits
 * at startup via {@link RegisterMjConfigLimits}.
 */
export class LimitsConfigResolver extends BaseSingleton<LimitsConfigResolver> {
    private readPolicy?: ReadLimitPolicy;
    private registeredMjConfigLimits: MJLimitsOverride | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): LimitsConfigResolver {
        return super.getInstance<LimitsConfigResolver>();
    }

    public static Resolve(): ResolvedLimitsResult {
        return LimitsConfigResolver.Instance.Resolve();
    }

    public RegisterMjConfigLimits(limits: MJLimitsOverride | LimitsInputObject | null | undefined): void {
        this.readPolicy = undefined;
        if (limits == null) {
            this.registeredMjConfigLimits = null;
            return;
        }
        this.registeredMjConfigLimits = normalizeLimitsInput(limits);
    }

    public ClearMjConfigLimits(): void {
        this.RegisterMjConfigLimits(null);
    }

    /** Read the deployment policy without rebuilding all tiers for every page. */
    public get ReadPolicy(): ReadLimitPolicy {
        return (this.readPolicy ??= Object.freeze({ ...this.Resolve().Limits.ResourceGuards }));
    }

    public Resolve(): ResolvedLimitsResult {
        const override = this.registeredMjConfigLimits;
        const limits: MJLimitsConfig = {
            ResourceGuards: {
                ...CODE_FALLBACK_LIMITS.ResourceGuards,
                ...(override?.ResourceGuards ?? {}),
            },
            Budgets: {
                PerRun: {
                    ...CODE_FALLBACK_LIMITS.Budgets.PerRun,
                    ...(override?.Budgets?.PerRun ?? {}),
                },
                PerRoutine: {
                    ...CODE_FALLBACK_LIMITS.Budgets.PerRoutine,
                    ...(override?.Budgets?.PerRoutine ?? {}),
                },
                PerUserPerDay: {
                    ...CODE_FALLBACK_LIMITS.Budgets.PerUserPerDay,
                    ...(override?.Budgets?.PerUserPerDay ?? {}),
                },
            },
            Tuning: {
                ...CODE_FALLBACK_LIMITS.Tuning,
                ...(override?.Tuning ?? {}),
            },
        };
        return { Limits: limits };
    }
}
