import { ModelUsage } from '@memberjunction/ai';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { PromptUsagePolicy, PromptUsageReceipt, PromptUsageRequest, PromptUsageReservation } from '@memberjunction/ai-agents';
import { EvaluateRecipientPolicy, type MessageSendPolicy, type MessageSendRequest, type MessageSendReservation } from '@memberjunction/core-actions';
import { LimitsConfigResolver, MarkClientSafeRefusal } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual, UserScopedCacheKey } from '@memberjunction/global';

/** Minimal Redis client contract matching ioredis for atomic Lua usage accounting. */
export interface RedisEvalClient {
    status?: string; // case-violation-ok-legacy-back-compat
    eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>; // case-violation-ok-legacy-back-compat
    del?(...keys: string[]): Promise<unknown>; // case-violation-ok-legacy-back-compat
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
const DAY_MS = 86_400_000; // Milliseconds in a standard 24-hour UTC day.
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

function getLocalDateParts(ms: number, timezone: string): { Year: number; Month: number; Day: number; Hour: number; Minute: number; Second: number } {
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(new Date(ms));
    const read = (type: string): number => Number.parseInt(parts.find(p => p.type === type)?.value ?? '0', 10);
    return { Year: read('year'), Month: read('month'), Day: read('day'), Hour: read('hour'), Minute: read('minute'), Second: read('second') };
}

const MAX_TIMEZONE_OFFSET_MS = 18 * 60 * 60 * 1000; // Covers all IANA UTC offsets (-12h to +14h) with DST margin.
const SECOND_MS = 1000; // IANA timezone transitions occur on whole-second boundaries.

function localDateKey(year: number, month: number, day: number): number {
    return year * 10000 + month * 100 + day;
}

function findUtcMsForLocalMidnight(year: number, month: number, day: number, timezone: string): number {
    const targetKey = localDateKey(year, month, day);
    const nominal = Date.UTC(year, month - 1, day, 0, 0, 0);
    // Binary search finds the exact earliest UTC second belonging to targetKey, avoiding fixed-point
    // oscillation when DST springs forward across midnight (e.g. Africa/Cairo jumping 00:00 -> 01:00).
    let low = Math.floor((nominal - MAX_TIMEZONE_OFFSET_MS) / SECOND_MS);
    let high = Math.ceil((nominal + MAX_TIMEZONE_OFFSET_MS) / SECOND_MS);
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        const parts = getLocalDateParts(mid * SECOND_MS, timezone);
        if (localDateKey(parts.Year, parts.Month, parts.Day) < targetKey) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low * SECOND_MS;
}

export function ComputeDayBoundaryWindow(nowMs: number, timezone = 'UTC'): { DayBucketUTC: string; DayStartISO: string; DayEndISO: string } {
    const date = new Date(nowMs);
    const utcBucket = date.toISOString().slice(0, 10);
    if (!timezone || timezone.toUpperCase() === 'UTC') {
        const start = new Date(`${utcBucket}T00:00:00.000Z`);
        const end = new Date(start.getTime() + DAY_MS);
        return { DayBucketUTC: utcBucket, DayStartISO: start.toISOString(), DayEndISO: end.toISOString() };
    }
    try {
        const local = getLocalDateParts(nowMs, timezone);
        const localDate = `${String(local.Year).padStart(4, '0')}-${String(local.Month).padStart(2, '0')}-${String(local.Day).padStart(2, '0')}`;
        const startUtcMs = findUtcMsForLocalMidnight(local.Year, local.Month, local.Day, timezone);
        const nextUtc = new Date(Date.UTC(local.Year, local.Month - 1, local.Day + 1));
        const endUtcMs = findUtcMsForLocalMidnight(nextUtc.getUTCFullYear(), nextUtc.getUTCMonth() + 1, nextUtc.getUTCDate(), timezone);
        return { DayBucketUTC: localDate, DayStartISO: new Date(startUtcMs).toISOString(), DayEndISO: new Date(endUtcMs).toISOString() };
    } catch {
        const start = new Date(`${utcBucket}T00:00:00.000Z`);
        const end = new Date(start.getTime() + DAY_MS);
        return { DayBucketUTC: utcBucket, DayStartISO: start.toISOString(), DayEndISO: end.toISOString() };
    }
}

/** One accounting authority per host. A configured shared store never degrades to local counters. */
export class UsageReservations implements PromptUsagePolicy, MessageSendPolicy {
    private nextSweep = Infinity;
    private readonly local = new Map<string, { Value: number; Expires: number }>();

    public constructor(private readonly client: RedisEvalClient | null | undefined, private readonly settings: UsageSettings) {}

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

        if (budgets.PerRun.MaxCostUsd != null && estimate > budgets.PerRun.MaxCostUsd) throw denied('per-run AI cost limit');
        const holds = this.holds(key, expires, estimate, ceiling, daily.MaxWallClockMs ?? null, 'daily');
        holds.push({ Key: prefix + ':inflight', Expires: now + IN_FLIGHT_IDLE_MS, Delta: 1, Limit: MAX_IN_FLIGHT, Label: `maximum concurrent AI requests (${MAX_IN_FLIGHT})` });
        const routine = budgets.PerRoutine;
        if (request.RoutineID && (routine.MaxCostUsd != null || routine.MaxWallClockMs != null)) {
            // Routine budgets span the lifetime of the routine, independently of the daily reset.
            holds.push(...this.holds(`${prefix}:routine:${NormalizeUUID(request.RoutineID)}`, 0, estimate,
                routine.MaxCostUsd ?? null, routine.MaxWallClockMs ?? null, 'routine'));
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
        const outputTokens = output;
        const catalogUsd = this.estimateCatalogCost(request.ModelID, request.VendorID, inputTokens, outputTokens);
        const fallbackUsd = (inputTokens * FALLBACK_INPUT_USD_PER_MILLION + outputTokens * FALLBACK_OUTPUT_USD_PER_MILLION) / TOKENS_PER_MILLION;
        const perUnit = Math.max(catalogUsd ?? fallbackUsd, MIN_TOKEN_ESTIMATE_USD);
        const scaled = perUnit * units;
        return request.EstimatedCostUsd == null ? scaled : Math.max(scaled, request.EstimatedCostUsd);
    }

    private estimateCatalogCost(modelID: string | undefined, vendorID: string | undefined, inputTokens: number, outputTokens: number): number | undefined {
        if (!modelID?.trim()) return undefined;
        try {
            const engine = AIEngineBase.Instance;
            const resolvedVendor = vendorID?.trim() || engine.ModelCosts?.find(
                c => c.Status === 'Active' && UUIDsEqual(c.ModelID, modelID) && c.VendorID
            )?.VendorID;
            if (!resolvedVendor) return undefined;
            const price = engine.CalculateModelCost(modelID, resolvedVendor, new ModelUsage(inputTokens, outputTokens));
            if (price?.currency?.toUpperCase() === 'USD' && Number.isFinite(price.cost) && price.cost > 0) {
                return price.cost;
            }
        } catch {
            // Fall back to token-rate estimate when AI pricing metadata is not yet loaded.
        }
        return undefined;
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
