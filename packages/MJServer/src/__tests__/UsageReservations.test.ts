import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LimitsConfigResolver, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import type { PromptUsageRequest } from '@memberjunction/ai-agents';
import { ComputeDayBoundaryWindow, UsageReservations, type UsageBudgetEvaluator, type UsageSettings } from '../services/UsageReservations.js';

const settings: UsageSettings = {
    DailyRecipients: 2, EstimatedCostUsd: 0.25, DailyCostUsd: 1, RequireRedis: false,
    AllowedDomains: ['example.org'], AllowedRecipients: [],
};
const principal = {
    User: new UserInfo(undefined, { ID: '37e01ae1-958e-45af-bc65-49ca09228233' }),
    Provider: new SQLServerDataProvider(),
};
const message = { ...principal, MessageType: 'Email', Recipients: ['one@example.org', 'two@example.org'] };
const prompt: PromptUsageRequest = { ...principal, Kind: 'SimplePrompt' };

describe('Usage reservations', () => {
    beforeEach(() => vi.stubEnv('REDIS_URL', ''));
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('counts recipients atomically and settles only once across racing releases', async () => {
        const store = new UsageReservations(null, settings);
        const [a, b] = await Promise.allSettled([store.Reserve(message), store.Reserve(message)]);
        expect(b.status).toBe('rejected');
        if (a.status !== 'fulfilled') throw a.reason;
        await Promise.all([a.value.Release(), a.value.Release()]);
        const second = await store.Reserve(message);
        await second.Complete();
        await second.Release();
        await expect(store.Reserve(message)).rejects.toThrow('limit');
    });

    it('resets daily and keeps an old release out of the next bucket', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2025-04-03T23:59:59Z'));
        const store = new UsageReservations(null, settings);
        const first = await store.Reserve(message);
        vi.setSystemTime(new Date('2025-04-04T00:00:00Z'));
        await store.Reserve(message);
        await first.Release();
        await expect(store.Reserve(message)).rejects.toThrow('limit');
    });

    it('requires all recipients to pass both configured lists before charging', async () => {
        const store = new UsageReservations(null, { ...settings, AllowedRecipients: ['one@example.org', 'other@example.net'] });
        await expect(store.Reserve(message)).rejects.toThrow('Recipient policy');
        await expect(store.Reserve({ ...message, Recipients: ['other@example.net'] })).rejects.toThrow('Recipient policy');
        await store.Reserve({ ...message, Recipients: ['One@Example.org'] });
    });

    it('rejects malformed addresses and embedded lists even with unrestricted domains', async () => {
        const store = new UsageReservations(null, { ...settings, AllowedDomains: [] });
        for (const value of ['malformed', 'one@example.org,two@example.org']) {
            await expect(store.Reserve({ ...message, Recipients: [value] })).rejects.toThrow('Recipient policy');
        }
        await store.Reserve({ ...message, MessageType: 'SMS', Recipients: ['+12025550123'] });
    });

    it('sends a single atomic change to Redis and refunds the same daily key once', async () => {
        const client = { eval: vi.fn().mockResolvedValue(1) };
        const store = new UsageReservations(client, settings);
        const hold = await store.Reserve(message);
        await hold.Release();
        await hold.Release();
        expect(client.eval).toHaveBeenCalledTimes(2);
        const [, keyCount, key, units, limit, expiry] = client.eval.mock.calls[0];
        expect([keyCount, units, limit]).toEqual([1, 2, 2]);
        expect(client.eval.mock.calls[1].slice(1)).toEqual([1, key, -2, '', expiry]);
    });

    it('never falls back to local counters on a shared store failure', async () => {
        const strict = { ...settings, RequireRedis: true };
        await expect(new UsageReservations(null, strict).Reserve(message)).rejects.toThrow('unavailable');
        const client = { eval: vi.fn().mockRejectedValue(new Error('private Redis details')) };
        await expect(new UsageReservations(client, settings).Reserve(message)).rejects.toThrow('unavailable');
        expect(client.eval).toHaveBeenCalledTimes(1);
    });

    function directStore() {
        const guard: UsageBudgetEvaluator = {
            Evaluate: vi.fn(async () => ({
                Exceeded: false,
                Ledger: { UserDailyCostUsd: 0, UserDailyWallClockMs: 0, RoutineCostUsd: 0, RoutineWallClockMs: 0 },
            })),
        };
        return new UsageReservations(null, { ...settings, DailyCostUsd: 10, EstimatedCostUsd: 0.1 }, guard);
    }

    it('reserves fifty cents for 500 embeddings under the default budget', async () => {
        const store = directStore();
        const batch = await store.Reserve({ ...prompt, Kind: 'Embedding', Units: 500 });
        await batch.Complete({ TokensUsed: 500, DurationMs: 1, CostUsd: 0 });
        await store.Reserve({ ...prompt, EstimatedCostUsd: 9.5 });
        await expect(store.Reserve(prompt)).rejects.toThrow('limit');
    });

    it('rejects the eleventh concurrent reservation and restores capacity on settlement', async () => {
        const store = directStore();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2025-04-03T23:59:59Z'));
        const pending = await Promise.all(Array.from({ length: 10 }, () => store.Reserve(prompt)));
        vi.setSystemTime(new Date('2025-04-04T00:00:01Z'));
        await expect(store.Reserve({ ...prompt, Kind: 'StoredPrompt' })).rejects.toThrow('limit');
        await pending[0].Release();
        await pending[0].Release();
        await store.Reserve(prompt);
        await expect(store.Reserve(prompt)).rejects.toThrow('limit');
        await pending[1].Complete({ TokensUsed: 5, DurationMs: 1, CostUsd: 0.1 });
        await store.Reserve(prompt);
    });

    it('scales holds realistically from tokens/model prices without refusing normal large prompts', async () => {
        const store = directStore();
        // A 410 KiB prompt (e.g. desktop screenshot) must succeed on the first call of the day
        const first = await store.Reserve({ ...prompt, InputBytes: 419_840 });
        await first.Complete({ TokensUsed: 12_000, DurationMs: 500, CostUsd: 0.02 });
        // Twelve consecutive 390 KiB prompts with $0.02 actual spend must all succeed
        for (let i = 0; i < 12; i++) {
            const hold = await store.Reserve({ ...prompt, InputBytes: 399_360 });
            await hold.Complete({ TokensUsed: 10_000, DurationMs: 400, CostUsd: 0.02 });
        }
        // Extreme sizes still scale and enforce the daily budget, naming the limit hit
        await store.Reserve({ ...prompt, InputBytes: 12_000_000 });
        await expect(store.Reserve({ ...prompt, Kind: 'StoredPrompt', MaxTokens: 204_800 })).rejects.toThrow(/daily AI cost budget/);
    });

    it('enforces per-run and daily cost limits explicitly', async () => {
        const resolved = LimitsConfigResolver.Resolve();
        vi.spyOn(LimitsConfigResolver, 'Resolve').mockReturnValue({
            ...resolved,
            Limits: {
                ...resolved.Limits,
                Budgets: {
                    ...resolved.Limits.Budgets,
                    PerRun: { ...resolved.Limits.Budgets.PerRun, MaxCostUsd: 0.5 },
                    PerUserPerDay: { ...resolved.Limits.Budgets.PerUserPerDay, MaxCostUsd: 1.0 },
                },
            },
        });
        const store = directStore();
        // Estimate above per-run MaxCostUsd (0.5) is refused before hitting daily budget
        await expect(store.Reserve({ ...prompt, EstimatedCostUsd: 0.75 })).rejects.toThrow(/per-run AI cost limit/);
        // Estimates within per-run limit accumulate against the daily budget (1.0)
        const first = await store.Reserve({ ...prompt, EstimatedCostUsd: 0.45 });
        await first.Complete({ TokensUsed: 100, DurationMs: 10, CostUsd: 0.45 });
        const second = await store.Reserve({ ...prompt, EstimatedCostUsd: 0.45 });
        await second.Complete({ TokensUsed: 100, DurationMs: 10, CostUsd: 0.45 });
        await expect(store.Reserve({ ...prompt, EstimatedCostUsd: 0.2 })).rejects.toThrow(/daily AI cost budget/);
    });

    it('combines agent history with concurrent direct and routine usage and reconciles partial work', async () => {
        const history = vi.fn(async () => ({
            Exceeded: false,
            Ledger: { UserDailyCostUsd: 0.5, UserDailyWallClockMs: 0, RoutineCostUsd: 0, RoutineWallClockMs: 0 },
        }));
        const guard: UsageBudgetEvaluator = { Evaluate: history };
        const store = new UsageReservations(null, settings, guard);
        const reservation = await store.Reserve({ ...prompt, Kind: 'Embedding', Units: 2, EstimatedCostUsd: 0.5 });
        expect(history).toHaveBeenCalledWith(expect.objectContaining({ ContextUser: principal.User, Provider: principal.Provider }));
        await expect(store.Reserve(prompt)).rejects.toThrow('limit');
        await reservation.Complete({ TokensUsed: 9, DurationMs: 50, CostUsd: 0.25 });
        await reservation.Release();
        await store.Reserve({ ...prompt, Kind: 'RoutinePrompt', RoutineID: 'ce1cafd2-c698-44dc-b82c-ffbfa479c46a' });
        await expect(store.Reserve(prompt)).rejects.toThrow('limit');
    });
});

describe('ComputeDayBoundaryWindow DST transitions', () => {
    it('computes exact monotonic 23-hour day window across Africa/Cairo midnight spring-forward (2026-04-24)', () => {
        const midday = Date.parse('2026-04-24T10:00:00.000Z');
        const win = ComputeDayBoundaryWindow(midday, 'Africa/Cairo');
        expect(win.DayBucketUTC).toBe('2026-04-24');
        expect(win.DayStartISO).toBe('2026-04-23T22:00:00.000Z');
        expect(win.DayEndISO).toBe('2026-04-24T21:00:00.000Z');
        const startMs = Date.parse(win.DayStartISO);
        const endMs = Date.parse(win.DayEndISO);
        expect(endMs - startMs).toBe(23 * 60 * 60 * 1000);
        expect(startMs).toBeLessThanOrEqual(midday);
        expect(midday).toBeLessThan(endMs);
        // One millisecond before start belongs to previous day; end belongs to next day.
        expect(ComputeDayBoundaryWindow(startMs - 1, 'Africa/Cairo').DayBucketUTC).toBe('2026-04-23');
        expect(ComputeDayBoundaryWindow(endMs, 'Africa/Cairo').DayBucketUTC).toBe('2026-04-25');
    });

    it('computes exact 25-hour fall-back day window in America/Chicago', () => {
        const midday = Date.parse('2026-11-01T18:00:00.000Z');
        const win = ComputeDayBoundaryWindow(midday, 'America/Chicago');
        expect(win.DayBucketUTC).toBe('2026-11-01');
        expect(Date.parse(win.DayEndISO) - Date.parse(win.DayStartISO)).toBe(25 * 60 * 60 * 1000);
    });
});
