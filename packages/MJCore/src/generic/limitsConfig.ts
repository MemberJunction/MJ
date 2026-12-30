import { BaseSingleton } from '@memberjunction/global';

/** Deployment ceilings shared by read providers and vector processing. */
export interface ReadLimitPolicy {
    readonly MaxViewRows: number;
    readonly MaxQueryRows: number;
    readonly MaxResultBytes: number;
    readonly MaxBatchItems: number;
    readonly MaxBatchBytes: number;
    readonly MaxVectorBatchSize: number;
}

/** Bounded resource guard ceilings for read, batch, and vector operations. */
export interface MJLimitsResourceGuardsConfig extends ReadLimitPolicy {}

/** Budget ceilings applied to a scope (run, routine, or daily user spend). */
export interface MJLimitsScopeBudget {
    MaxCostUsd: number | null;
    MaxWallClockMs: number | null;
    MaxTokens: number | null;
}

/** Daily per-user budget ceilings with configurable day-boundary timezone. */
export interface MJLimitsUserDailyScopeBudget extends MJLimitsScopeBudget {
    DayBoundaryTimezone: string;
}

/** Budget configuration section consumed by host-level usage reservations. */
export interface MJLimitsBudgetsConfig {
    PerRun: MJLimitsScopeBudget;
    PerRoutine: MJLimitsScopeBudget;
    PerUserPerDay: MJLimitsUserDailyScopeBudget;
}

/** Full resolved limits configuration for read resource guards and usage budgets. */
export interface MJLimitsConfig {
    ResourceGuards: MJLimitsResourceGuardsConfig;
    Budgets: MJLimitsBudgetsConfig;
}

/** Partial override shape accepted from mj.config.cjs or per-call overrides. */
export interface MJLimitsOverride {
    ResourceGuards?: Partial<MJLimitsResourceGuardsConfig>;
    Budgets?: {
        PerRun?: Partial<MJLimitsScopeBudget>;
        PerRoutine?: Partial<MJLimitsScopeBudget>;
        PerUserPerDay?: Partial<MJLimitsUserDailyScopeBudget>;
    };
}

/** Loose camelCase or PascalCase input object accepted from mj.config.cjs. */
export type LimitsInputObject = Record<string, unknown>;

export interface LimitsFieldProvenance {
    SourceTier: 'CodeFallback' | 'MjConfig' | 'RunOverride';
}

export interface ResolvedLimitsResult {
    Limits: MJLimitsConfig;
    Provenance: Record<string, LimitsFieldProvenance>;
}

export interface LimitsValidationResult {
    Valid: boolean;
    Errors: string[];
}

export const CODE_FALLBACK_LIMITS: Readonly<MJLimitsConfig> = {
    ResourceGuards: {
        // Allow substantial interactive pages while bounding entity materialization.
        MaxViewRows: 10_000,
        // Give saved and ad-hoc queries the same ordinary page allowance.
        MaxQueryRows: 10_000,
        // Bound wide rows to a 16 MiB serialized response.
        MaxResultBytes: 16 * 1024 * 1024,
        // Core metadata engines load dozens of entities in one RunViews batch; allow room to grow while bounding amplification.
        MaxBatchItems: 100,
        // Allow two full-size responses per batch to bound aggregate memory.
        MaxBatchBytes: 32 * 1024 * 1024,
        // Limit vector processing bursts to ten ordinary batches.
        MaxVectorBatchSize: 500,
    },
    Budgets: {
        PerRun: { MaxCostUsd: null, MaxWallClockMs: null, MaxTokens: null },
        PerRoutine: { MaxCostUsd: null, MaxWallClockMs: null, MaxTokens: null },
        PerUserPerDay: { MaxCostUsd: null, MaxWallClockMs: null, MaxTokens: null, DayBoundaryTimezone: 'UTC' },
    },
};

const RESOURCE_GUARD_KEYS: ReadonlyArray<keyof ReadLimitPolicy> = [
    'MaxViewRows',
    'MaxQueryRows',
    'MaxResultBytes',
    'MaxBatchItems',
    'MaxBatchBytes',
    'MaxVectorBatchSize',
];

function readObject(source: unknown, ...keys: string[]): Record<string, unknown> | undefined {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return undefined;
    }
    const record = source as Record<string, unknown>;
    for (const key of keys) {
        const candidate = record[key];
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            return candidate as Record<string, unknown>;
        }
    }
    return undefined;
}

function readPositiveSafeInt(source: Record<string, unknown>, pascalKey: string): number | undefined {
    const camelKey = pascalKey[0].toLowerCase() + pascalKey.slice(1);
    const raw = source[pascalKey] !== undefined ? source[pascalKey] : source[camelKey];
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
        return raw;
    }
    return undefined;
}

function readNullablePositiveNumber(source: Record<string, unknown>, pascalKey: string): number | null | undefined {
    const camelKey = pascalKey[0].toLowerCase() + pascalKey.slice(1);
    const raw = source[pascalKey] !== undefined ? source[pascalKey] : source[camelKey];
    if (raw === null) {
        return null;
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        return raw;
    }
    return undefined;
}

function readNonEmptyString(source: Record<string, unknown>, pascalKey: string): string | undefined {
    const camelKey = pascalKey[0].toLowerCase() + pascalKey.slice(1);
    const raw = source[pascalKey] !== undefined ? source[pascalKey] : source[camelKey];
    if (typeof raw === 'string' && raw.trim().length > 0) {
        return raw.trim();
    }
    return undefined;
}

function normalizeScopeBudget(raw: Record<string, unknown> | undefined): Partial<MJLimitsScopeBudget> | undefined {
    if (!raw) {
        return undefined;
    }
    const out: Partial<MJLimitsScopeBudget> = {};
    const cost = readNullablePositiveNumber(raw, 'MaxCostUsd');
    if (cost !== undefined) out.MaxCostUsd = cost;
    const ms = readNullablePositiveNumber(raw, 'MaxWallClockMs');
    if (ms !== undefined) out.MaxWallClockMs = ms;
    const tokens = readNullablePositiveNumber(raw, 'MaxTokens');
    if (tokens !== undefined) out.MaxTokens = tokens;
    return Object.keys(out).length > 0 ? out : undefined;
}

/** Normalizes a camelCase or PascalCase limits config input into a typed override, dropping invalid non-positive values. */
export function NormalizeLimitsInput(input: MJLimitsOverride | LimitsInputObject | null | undefined): MJLimitsOverride {
    if (!input || typeof input !== 'object') {
        return {};
    }
    const result: MJLimitsOverride = {};
    const rawGuards = readObject(input, 'ResourceGuards', 'resourceGuards');
    if (rawGuards) {
        const guards: Record<string, number> = {};
        for (const key of RESOURCE_GUARD_KEYS) {
            const val = readPositiveSafeInt(rawGuards, key);
            if (val !== undefined) {
                guards[key] = val;
            }
        }
        if (Object.keys(guards).length > 0) {
            result.ResourceGuards = guards as Partial<MJLimitsResourceGuardsConfig>;
        }
    }
    const rawBudgets = readObject(input, 'Budgets', 'budgets');
    if (rawBudgets) {
        const budgets: NonNullable<MJLimitsOverride['Budgets']> = {};
        const perRun = normalizeScopeBudget(readObject(rawBudgets, 'PerRun', 'perRun'));
        if (perRun) budgets.PerRun = perRun;
        const perRoutine = normalizeScopeBudget(readObject(rawBudgets, 'PerRoutine', 'perRoutine'));
        if (perRoutine) budgets.PerRoutine = perRoutine;
        const rawDaily = readObject(rawBudgets, 'PerUserPerDay', 'perUserPerDay');
        if (rawDaily) {
            const daily: Partial<MJLimitsUserDailyScopeBudget> = { ...(normalizeScopeBudget(rawDaily) ?? {}) };
            const tz = readNonEmptyString(rawDaily, 'DayBoundaryTimezone');
            if (tz) daily.DayBoundaryTimezone = tz;
            if (Object.keys(daily).length > 0) budgets.PerUserPerDay = daily;
        }
        if (Object.keys(budgets).length > 0) {
            result.Budgets = budgets;
        }
    }
    return result;
}

/** Validates a resolved limits configuration. */
export function ValidateLimitsConfig(config: MJLimitsConfig): LimitsValidationResult {
    const errors: string[] = [];
    for (const key of RESOURCE_GUARD_KEYS) {
        const val = config.ResourceGuards[key];
        if (!Number.isSafeInteger(val) || val <= 0) {
            errors.push(`ResourceGuards.${key} must be a positive safe integer.`);
        }
    }
    return { Valid: errors.length === 0, Errors: errors };
}

/**
 * Resolves deployment limits from mj.config.cjs and code fallback defaults without introducing
 * upward dependencies from `@memberjunction/core`.
 */
export class LimitsConfigResolver extends BaseSingleton<LimitsConfigResolver> {
    private readPolicy?: ReadLimitPolicy;
    private registeredMjConfigLimits: MJLimitsOverride | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): LimitsConfigResolver {
        return LimitsConfigResolver.getInstance<LimitsConfigResolver>();
    }

    public static Resolve(options?: { RunOverride?: MJLimitsOverride }): ResolvedLimitsResult {
        return LimitsConfigResolver.Instance.Resolve(options);
    }

    /** Registers Tier 2 (`mj.config.cjs`) limits overrides. Pass `null` to clear. */
    public RegisterMjConfigLimits(limits: MJLimitsOverride | LimitsInputObject | null): void {
        this.readPolicy = undefined;
        if (limits === null) {
            this.registeredMjConfigLimits = null;
            return;
        }
        this.registeredMjConfigLimits = NormalizeLimitsInput(limits);
    }

    /** Clears any registered Tier 2 (`MjConfig`) override (primarily for unit test isolation). */
    public ClearMjConfigLimits(): void {
        this.RegisterMjConfigLimits(null);
    }

    /** Read the deployment policy without rebuilding all tiers and their provenance for every page. */
    public get ReadPolicy(): ReadLimitPolicy {
        return this.readPolicy ??= Object.freeze(this.Resolve().Limits.ResourceGuards);
    }

    /** Resolves effective limits by layering CodeFallback < MjConfig < RunOverride. */
    public Resolve(options?: { RunOverride?: MJLimitsOverride }): ResolvedLimitsResult {
        const limits: MJLimitsConfig = {
            ResourceGuards: { ...CODE_FALLBACK_LIMITS.ResourceGuards },
            Budgets: {
                PerRun: { ...CODE_FALLBACK_LIMITS.Budgets.PerRun },
                PerRoutine: { ...CODE_FALLBACK_LIMITS.Budgets.PerRoutine },
                PerUserPerDay: { ...CODE_FALLBACK_LIMITS.Budgets.PerUserPerDay },
            },
        };
        const provenance: Record<string, LimitsFieldProvenance> = {};
        for (const key of RESOURCE_GUARD_KEYS) {
            provenance[`ResourceGuards.${key}`] = { SourceTier: 'CodeFallback' };
        }

        const layers: Array<{ Tier: 'MjConfig' | 'RunOverride'; Data: MJLimitsOverride | null | undefined }> = [
            { Tier: 'MjConfig', Data: this.registeredMjConfigLimits },
            { Tier: 'RunOverride', Data: options?.RunOverride },
        ];

        for (const layer of layers) {
            if (!layer.Data) continue;
            const guards = layer.Data.ResourceGuards;
            if (guards) {
                for (const key of RESOURCE_GUARD_KEYS) {
                    const value = guards[key];
                    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
                        Object.assign(limits.ResourceGuards, { [key]: value });
                        provenance[`ResourceGuards.${key}`] = { SourceTier: layer.Tier };
                    }
                }
            }
            const budgets = layer.Data.Budgets;
            if (budgets?.PerRun) {
                Object.assign(limits.Budgets.PerRun, budgets.PerRun);
            }
            if (budgets?.PerRoutine) {
                Object.assign(limits.Budgets.PerRoutine, budgets.PerRoutine);
            }
            if (budgets?.PerUserPerDay) {
                Object.assign(limits.Budgets.PerUserPerDay, budgets.PerUserPerDay);
            }
        }

        return { Limits: limits, Provenance: provenance };
    }
}
