import type { PromptUsagePolicy, PromptUsageReceipt, PromptUsageRequest, PromptUsageReservation } from '@memberjunction/ai-agents';
import { EvaluateRecipientPolicy, type MessageSendPolicy, type MessageSendRequest, type MessageSendReservation } from '@memberjunction/core-actions';
import { LimitsConfigResolver, LogStatusEx, MarkClientSafeRefusal, type IMetadataProvider, type MJLimitsBudgetsConfig, type UserInfo } from '@memberjunction/core';
import { AIEngineBase, BasePriceUnitType } from '@memberjunction/ai-engine-base';
import { MJGlobal, NormalizeUUID, UUIDsEqual, UserScopedCacheKey } from '@memberjunction/global';

/** Minimal Redis eval contract matching ioredis for atomic multi-key reservation scripts. */
export interface RedisEvalClient {
    readonly status?: string;
    eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** Optional historical ledger evaluator (used when a deployment plugs in a persisted ledger). */
export interface UsageLedgerSnapshot {
    readonly UserDailyCostUsd: number;
    readonly UserDailyWallClockMs: number;
    readonly RoutineCostUsd: number;
    readonly RoutineWallClockMs: number;
}

export interface UsageBudgetEvaluationInput {
    readonly Budgets: MJLimitsBudgetsConfig;
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly UserID: string;
    readonly RoutineID?: string;
    readonly CurrentRunCostUsd: number;
    readonly CurrentRunStartedAtMs: number;
    readonly NowMs: number;
}

export interface UsageBudgetEvaluationResult {
    readonly Exceeded: boolean;
    readonly LedgerUnavailable?: boolean;
    readonly Ledger: UsageLedgerSnapshot;
}

export interface UsageBudgetEvaluator {
    Evaluate(input: UsageBudgetEvaluationInput): Promise<UsageBudgetEvaluationResult>;
}

const DEFAULT_LEDGER: UsageLedgerSnapshot = {
    UserDailyCostUsd: 0,
    UserDailyWallClockMs: 0,
    RoutineCostUsd: 0,
    RoutineWallClockMs: 0,
};

const DEFAULT_BUDGET_EVALUATOR: UsageBudgetEvaluator = {
    async Evaluate(): Promise<UsageBudgetEvaluationResult> {
        return { Exceeded: false, LedgerUnavailable: false, Ledger: DEFAULT_LEDGER };
    },
};

export interface DayBoundaryWindow {
    readonly DayBucketUTC: string;
    readonly DayStartISO: string;
    readonly DayEndISO: string;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000; // Standard UTC day duration in milliseconds.
const MAX_LOCAL_DAY_BRACKET_MS = 30 * 60 * 60 * 1000; // Safely brackets any 23h-25h DST day around nowMs.

/** Compute the active calendar day window in UTC (or exact local day boundaries for an IANA timezone, monotonic across DST transitions including midnight spring-forward). */
export function ComputeDayBoundaryWindow(nowMs: number, timeZone?: string): DayBoundaryWindow {
    const tz = timeZone?.trim() || 'UTC';
    if (tz.toUpperCase() === 'UTC' || tz.toUpperCase() === 'ETC/UTC') {
        const d = new Date(nowMs);
        const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
        const endMs = startMs + ONE_DAY_MS;
        const startISO = new Date(startMs).toISOString();
        return {
            DayBucketUTC: startISO.slice(0, 10),
            DayStartISO: startISO,
            DayEndISO: new Date(endMs).toISOString(),
        };
    }
    try {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const localDate = (ms: number): string => formatter.format(new Date(ms));
        const anchor = Math.floor(nowMs);
        const bucket = localDate(anchor);

        // Find exact first UTC millisecond whose local calendar date equals bucket:
        // invariant: localDate(lo) !== bucket, localDate(hi) === bucket.
        let lo = anchor - MAX_LOCAL_DAY_BRACKET_MS;
        let hi = anchor;
        while (localDate(lo) === bucket) lo -= ONE_DAY_MS;
        while (lo + 1 < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (localDate(mid) === bucket) hi = mid;
            else lo = mid;
        }
        const startMs = hi;

        // Find exact first UTC millisecond whose local calendar date leaves bucket:
        // invariant: localDate(endLo) === bucket, localDate(endHi) !== bucket.
        let endLo = anchor;
        let endHi = anchor + MAX_LOCAL_DAY_BRACKET_MS;
        while (localDate(endHi) === bucket) endHi += ONE_DAY_MS;
        while (endLo + 1 < endHi) {
            const mid = Math.floor((endLo + endHi) / 2);
            if (localDate(mid) === bucket) endLo = mid;
            else endHi = mid;
        }
        const endMs = endHi;

        return {
            DayBucketUTC: bucket,
            DayStartISO: new Date(startMs).toISOString(),
            DayEndISO: new Date(endMs).toISOString(),
        };
    } catch {
        const d = new Date(nowMs);
        const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
        const startISO = new Date(startMs).toISOString();
        return {
            DayBucketUTC: startISO.slice(0, 10),
            DayStartISO: startISO,
            DayEndISO: new Date(startMs + ONE_DAY_MS).toISOString(),
        };
    }
}

// The host accepts stored prompts in addition to the shared agent request kinds.
export interface ServerPromptRequest extends Omit<PromptUsageRequest, 'Kind'> {
    readonly Kind: PromptUsageRequest['Kind'] | 'StoredPrompt' | 'EmbedText' | 'TemplatePrompt';
    readonly VendorID?: string;
    readonly InputBytes?: number;
    readonly MaxTokens?: number;
}

export interface UsageSettings {
    readonly DailyRecipients: number;
    readonly DailyCostUsd: number;
    readonly EstimatedCostUsd: number;
    readonly RequireRedis: boolean;
    readonly AllowedDomains: readonly string[];
    readonly AllowedRecipients: readonly string[];
}

interface Adjustment {
    Key: string;
    Delta: number;
    Limit?: number;
    Expires: number;
    Label?: string;
}

// Integer millionths preserve sub-cent model pricing without floating-point Redis increments.
const MICRO_USD = 1_000_000;
const EMBEDDING_ITEM_USD = 0.001; // A full 500-input batch holds fifty cents.
// Expire abandoned Redis counters after a full day of inactivity, independently of the daily budget reset.
const IN_FLIGHT_IDLE_MS = 24 * 60 * 60 * 1000;
const MAX_IN_FLIGHT = 10; // Bound simultaneous vendor calls per user across all prompt kinds.
const BYTES_PER_TOKEN = 4; // Approximate UTF-8 bytes per LLM token for pre-call budget holds.
const DEFAULT_ESTIMATED_OUTPUT_TOKENS = 4_096; // Default output-token estimate when MaxTokens is omitted.
const FALLBACK_INPUT_USD_PER_MILLION = 3; // Conservative fallback input rate ($/1M tokens) when model pricing is unavailable.
const FALLBACK_OUTPUT_USD_PER_MILLION = 15; // Conservative fallback output rate ($/1M tokens) when model pricing is unavailable.
const TOKENS_PER_MILLION = 1_000_000; // Per-million token divisor matching AI model pricing tables.
const MIN_TOKEN_ESTIMATE_USD = 0.0001; // Minimum strictly positive hold for tiny sized prompts.
const unavailable = () => new Error('Usage accounting is unavailable.');
const denied = (limitName?: string) => MarkClientSafeRefusal(
    new Error(limitName ? `Usage limit exceeded: ${limitName}.` : 'Usage limit exceeded.')
);

// Check every dimension first. All keys share a user hash tag for Redis Cluster.
// Each argument triple holds the increment, remaining ceiling (blank for reconciliation), and expiry.
// Returns 1 on success, or negative 1-based key index (-i) when that key's limit would be exceeded.
const applyUsage = `
for i,key in ipairs(KEYS) do
    local n = i*3
    local limit = tonumber(ARGV[n-1])
    local used = tonumber(redis.call('GET', key) or '0')
    if limit and used + tonumber(ARGV[n-2]) > limit then return -i end
end
for i,key in ipairs(KEYS) do
    local n = i*3
    if string.sub(key, -9) ~= ':inflight' or tonumber(ARGV[n-2]) > 0 or tonumber(redis.call('GET', key) or '0') > 0 then
        redis.call('INCRBY', key, ARGV[n-2])
    end
    if tonumber(ARGV[n]) > 0 then redis.call('PEXPIREAT', key, ARGV[n]) end
end
return 1`;

/** One accounting authority per host. A configured shared store never degrades to local counters. */
export class UsageReservations implements PromptUsagePolicy, MessageSendPolicy {
    private nextSweep = Infinity;
    private readonly local = new Map<string, { Value: number; Expires: number }>();

    public constructor(
        private readonly client: RedisEvalClient | null | undefined,
        private readonly settings: UsageSettings,
        private readonly guard: UsageBudgetEvaluator = DEFAULT_BUDGET_EVALUATOR
    ) {}

    public Reserve(request: ServerPromptRequest): Promise<PromptUsageReservation>;
    public Reserve(request: MessageSendRequest): Promise<MessageSendReservation>;
    public async Reserve(request: ServerPromptRequest | MessageSendRequest): Promise<PromptUsageReservation | MessageSendReservation> {
        const user = NormalizeUUID(request.User?.ID);
        if (!user || !request.Provider) throw unavailable();
        const scope = UserScopedCacheKey(user);
        const prefix = `${process.env.REDIS_KEY_PREFIX || 'mj'}:usage:{${scope}}`;
        const now = Date.now();
        const budgets = LimitsConfigResolver.Resolve().Limits.Budgets;
        const daily = budgets.PerUserPerDay;
        const day = ComputeDayBoundaryWindow(now, daily.DayBoundaryTimezone);
        const key = `${prefix}:${day.DayBucketUTC}`;
        const expires = Date.parse(day.DayEndISO);
        if ('Recipients' in request) return this.reserveMessage(request, key, expires);

        const units = request.Units ?? 1;
        const estimate = this.estimate(request, units, budgets.PerRun.MaxTokens);
        const ceiling = Math.min(daily.MaxCostUsd ?? Infinity, this.settings.DailyCostUsd);
        if (!Number.isSafeInteger(units) || units <= 0 || !Number.isFinite(estimate) || estimate <= 0 ||
            !Number.isFinite(ceiling) || ceiling <= 0 || (request.Kind === 'RoutinePrompt' && !request.RoutineID?.trim())) throw unavailable();

        const result = await this.guard.Evaluate({
            Budgets: { ...budgets, PerUserPerDay: { ...daily, MaxCostUsd: ceiling } },
            Provider: request.Provider, ContextUser: request.User, UserID: user, RoutineID: request.RoutineID,
            CurrentRunCostUsd: 0, CurrentRunStartedAtMs: now, NowMs: now,
        });
        if (result.LedgerUnavailable) throw unavailable();
        if (result.Exceeded) throw denied('daily AI budget reached');
        if (budgets.PerRun.MaxCostUsd != null && estimate > budgets.PerRun.MaxCostUsd) throw denied('per-run AI cost limit');
        const ledger = result.Ledger;
        const holds = this.holds(key, expires, estimate, ceiling - ledger.UserDailyCostUsd,
            daily.MaxWallClockMs == null ? null : daily.MaxWallClockMs - ledger.UserDailyWallClockMs, 'daily');
        holds.push({ Key: prefix + ':inflight', Expires: now + IN_FLIGHT_IDLE_MS, Delta: 1, Limit: MAX_IN_FLIGHT, Label: `maximum concurrent AI requests (${MAX_IN_FLIGHT})` });
        const routine = budgets.PerRoutine;
        if (request.RoutineID && (routine.MaxCostUsd != null || routine.MaxWallClockMs != null)) {
            // Routine budgets span the lifetime of the routine, independently of the daily reset.
            holds.push(...this.holds(`${prefix}:routine:${NormalizeUUID(request.RoutineID)}`, 0, estimate,
                routine.MaxCostUsd == null ? null : routine.MaxCostUsd - ledger.RoutineCostUsd,
                routine.MaxWallClockMs == null ? null : routine.MaxWallClockMs - ledger.RoutineWallClockMs, 'routine'));
        }
        await this.apply(holds);
        return this.promptReservation(holds, units, estimate);
    }

    private estimate(request: ServerPromptRequest, units: number, tokenLimit: number | null): number {
        if (request.Kind === 'Embedding' || request.Kind === 'EmbedText') {
            return request.EstimatedCostUsd ?? EMBEDDING_ITEM_USD * units;
        }
        const hasInput = request.InputBytes !== undefined;
        const hasOutput = request.MaxTokens !== undefined;
        const input = request.InputBytes ?? 0;
        const defaultOutput = request.Kind === 'RoutinePrompt'
            ? 0
            : Math.min(tokenLimit ?? DEFAULT_ESTIMATED_OUTPUT_TOKENS, DEFAULT_ESTIMATED_OUTPUT_TOKENS);
        const output = request.MaxTokens ?? (hasInput ? defaultOutput : 0);
        if (![input, output].every(value => Number.isSafeInteger(value) && value >= 0)) throw unavailable();
        if (!hasInput && !hasOutput) {
            const baseline = this.settings.EstimatedCostUsd * units;
            return request.EstimatedCostUsd == null ? baseline : Math.max(baseline, request.EstimatedCostUsd);
        }
        const inputTokens = Math.ceil(input / BYTES_PER_TOKEN);
        const catalogUsd = this.estimateCatalogCost(request.ModelID, request.VendorID, inputTokens, output);
        const fallbackUsd = (inputTokens * FALLBACK_INPUT_USD_PER_MILLION + output * FALLBACK_OUTPUT_USD_PER_MILLION) / TOKENS_PER_MILLION;
        const scaled = Math.max(catalogUsd ?? fallbackUsd, MIN_TOKEN_ESTIMATE_USD) * units;
        return request.EstimatedCostUsd == null ? scaled : Math.max(scaled, request.EstimatedCostUsd);
    }

    /** The model's catalog price for these token counts, or undefined when no USD price is loaded. */
    private estimateCatalogCost(modelID: string | undefined, vendorID: string | undefined, inputTokens: number, outputTokens: number): number | undefined {
        if (!modelID?.trim()) return undefined;
        try {
            const engine = AIEngineBase.Instance;
            const resolvedVendor = vendorID?.trim() || engine.ModelCosts?.find(
                c => c.Status === 'Active' && UUIDsEqual(c.ModelID, modelID) && c.VendorID
            )?.VendorID;
            if (!resolvedVendor) return undefined;
            const activeCost = engine.GetActiveModelCost(modelID, resolvedVendor);
            if (!activeCost || activeCost.Currency?.toUpperCase() !== 'USD') return undefined;
            const unitType = engine.ModelPriceUnitTypes.find(type => UUIDsEqual(type.ID, activeCost.UnitTypeID));
            if (!unitType) return undefined;
            const calculator = MJGlobal.Instance.ClassFactory.CreateInstance<BasePriceUnitType>(BasePriceUnitType, unitType.DriverClass);
            const cost = calculator?.CalculateNormalizedCost(activeCost, inputTokens, outputTokens);
            return cost != null && Number.isFinite(cost) && cost > 0 ? cost : undefined;
        } catch (error) {
            // Pricing metadata is not loaded yet; the caller uses the fallback token rates.
            LogStatusEx({ message: `Usage hold uses fallback rates: model price lookup failed (${error instanceof Error ? error.message : String(error)})`, verboseOnly: true });
            return undefined;
        }
    }

    private holds(key: string, expires: number, estimate: number, remainingUsd: number | null, remainingMs: number | null, scopeLabel: string): Adjustment[] {
        // Reserve the smallest measurable duration until the driver reports elapsed time.
        return [
            { Key: key + ':usd', Expires: expires, Delta: Math.ceil(estimate * MICRO_USD),
                Limit: remainingUsd == null ? undefined : Math.floor(remainingUsd * MICRO_USD),
                Label: `${scopeLabel} AI cost budget` },
            { Key: key + ':ms', Expires: expires, Delta: 1, Limit: remainingMs ?? undefined,
                Label: `${scopeLabel} AI wall-clock budget` },
            { Key: key + ':tokens', Expires: expires, Delta: 0 },
        ];
    }

    private promptReservation(holds: Adjustment[], units: number, estimate: number): PromptUsageReservation {
        let settled = false;
        const settle = async (receipt?: PromptUsageReceipt) => {
            if (settled) return;
            // A lost Redis acknowledgement must never cause a second refund from an outer catch.
            settled = true;
            const unpriced = receipt?.UnpricedUnits ?? (receipt?.CostUsd === 0 ? units : 0);
            if (!Number.isSafeInteger(unpriced) || unpriced < 0 || unpriced > units ||
                (receipt && [receipt.CostUsd, receipt.DurationMs, receipt.TokensUsed].some(n => !Number.isFinite(n) || n < 0))) {
                throw unavailable();
            }
            const cost = Math.ceil(((receipt?.CostUsd ?? 0) + unpriced * estimate / units) * MICRO_USD);
            await this.apply(holds.map(({ Key, Delta, Expires }) => {
                if (Key.endsWith(':inflight')) return { Key, Expires: Date.now() + IN_FLIGHT_IDLE_MS, Delta: -1 };
                const actual = Key.endsWith(':usd') ? cost : Key.endsWith(':ms') ? receipt?.DurationMs : receipt?.TokensUsed;
                return { Key, Expires, Delta: Math.ceil(actual ?? 0) - Delta };
            }));
        };
        return { Complete: settle, Release: () => settle() };
    }

    private async reserveMessage(request: MessageSendRequest, key: string, expires: number): Promise<MessageSendReservation> {
        if (!request.Recipients.length || !request.Recipients.every(address => this.allowed(address, request.MessageType))) {
            throw new Error('Recipient policy refused this message.');
        }
        const count = request.Recipients.length;
        const counter = { Key: key + ':recipients', Expires: expires, Label: 'daily message recipient limit' };
        await this.apply([{ ...counter, Delta: count, Limit: this.settings.DailyRecipients }]);
        let settled = false;
        return {
            Complete: async () => { settled = true; },
            Release: async () => {
                if (settled) return;
                settled = true;
                await this.apply([{ ...counter, Delta: -count }]);
            },
        };
    }

    private allowed(address: string, messageType: string): boolean {
        // Each array entry must consume exactly one unit, even when the action accepts delimited lists.
        return !!messageType?.trim() && EvaluateRecipientPolicy(address, messageType, this.settings)?.length === 1;
    }

    private async apply(changes: Adjustment[]): Promise<void> {
        if (changes.some(c => !Number.isSafeInteger(c.Delta) || (c.Limit != null && !Number.isSafeInteger(c.Limit)))) throw unavailable();
        if (!this.client) {
            if (this.settings.RequireRedis || process.env.REDIS_URL) throw unavailable();
            return this.applyLocal(changes);
        }
        if (this.client.status && this.client.status !== 'ready') throw unavailable();
        const args = changes.flatMap(c => [c.Delta, c.Limit ?? '', c.Expires]);
        let evalResult: unknown;
        try {
            evalResult = await this.client.eval(applyUsage, changes.length, ...changes.map(c => c.Key), ...args);
        } catch {
            throw unavailable();
        }
        if (evalResult !== 1) {
            const index = typeof evalResult === 'number' && evalResult < 0 ? -evalResult - 1 : -1;
            throw denied(changes[index]?.Label);
        }
    }

    /** Single-process deployments only. Check and increment synchronously without an await boundary. */
    private applyLocal(changes: Adjustment[]): void {
        const now = Date.now();
        if (now >= this.nextSweep) {
            this.nextSweep = Infinity;
            for (const [key, value] of this.local) {
                if (value.Expires && value.Expires <= now) this.local.delete(key);
                else if (value.Expires) this.nextSweep = Math.min(this.nextSweep, value.Expires);
            }
        }
        const updates = changes.map(c => ({ ...c, Value: (this.local.get(c.Key)?.Value ?? 0) + c.Delta }));
        const exceeded = updates.find(c => c.Limit != null && c.Value > c.Limit);
        if (exceeded) throw denied(exceeded.Label);
        for (const update of updates) {
            if (update.Expires && update.Expires <= now) continue;
            if (update.Key.endsWith(':inflight') && update.Value <= 0) {
                this.local.delete(update.Key);
                continue;
            }
            this.local.set(update.Key, update);
            if (update.Expires) this.nextSweep = Math.min(this.nextSweep, update.Expires);
        }
    }
}
