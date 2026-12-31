import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { AIEngine } from '@memberjunction/aiengine';
import { ModelUsage } from '@memberjunction/ai';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { UsageReservations, type UsageBudgetEvaluator } from '../services/UsageReservations.js';
import type { AppContext } from '../types.js';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { SetPromptUsagePolicy } from '@memberjunction/ai-agents';
import type { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { RunAIPromptResolver } from '../resolvers/RunAIPromptResolver.js';

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop, Mutation: noop, Query: noop, Subscription: noop, ObjectType: noop,
        InputType: noop, Field: noop, Arg: noop, Args: noop, Ctx: noop, PubSub: noop, Root: noop,
        Directive: noop, Authorized: noop, UseMiddleware: noop, createUnionType: () => class {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

function setup() {
    const user = new UserInfo(undefined, { ID: 'ace0d032-0f29-43d0-ad14-185eefecd506' });
    const provider = new SQLServerDataProvider();
    const context = {
        userPayload: { userRecord: user, email: 'example@example.org', sessionId: 'test' },
        providers: [{ type: 'Read-Write' as const, provider }],
    };
    const model = { ID: 'e25223be-9712-4494-a57c-9bf55829c496', Name: 'Embedding', ModelVendors: [] } as Partial<MJAIModelEntityExtended>;
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue();
    vi.spyOn(AIEngine.Instance, 'LocalEmbeddingModels', 'get').mockReturnValue([model as MJAIModelEntityExtended]);
    const embed = vi.spyOn(AIEngine.Instance, 'EmbedText');
    const reservation = { Complete: vi.fn(), Release: vi.fn() };
    const reserve = vi.fn(async () => reservation);
    SetPromptUsagePolicy({ Reserve: reserve });
    return { context, embed, reserve, reservation, user, provider, resolver: new RunAIPromptResolver() };
}

describe('Direct model usage', () => {
    afterEach(() => {
        SetPromptUsagePolicy(undefined);
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    function storedPrompt() {
        const state = setup();
        vi.spyOn(state.provider, 'GetEntityObject').mockResolvedValue({
            IsSaved: true, Name: 'Test', Status: 'Active', Load: async () => true,
        } as unknown as MJAIPromptEntityExtended);
        const execute = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt');
        const run = () => state.resolver.RunAIPrompt('prompt', state.context as unknown as AppContext, '{"value":1}');
        return { ...state, execute, run };
    }

    function installBudget() {
        vi.stubEnv('REDIS_URL', '');
        const guard: UsageBudgetEvaluator = {
            Evaluate: vi.fn(async () => ({
                Exceeded: false,
                Ledger: { UserDailyCostUsd: 0, UserDailyWallClockMs: 0, RoutineCostUsd: 0, RoutineWallClockMs: 0 },
            })),
        };
        const store = new UsageReservations(null, {
            DailyRecipients: 1, DailyCostUsd: 10, EstimatedCostUsd: 0.1, RequireRedis: false,
            AllowedDomains: [], AllowedRecipients: [],
        }, guard);
        SetPromptUsagePolicy(store);
        return store;
    }

    it('embeds a full 500-item batch with the default budget', async () => {
        const { context, embed, resolver } = setup();
        installBudget();
        embed.mockResolvedValue({ object: 'object', model: 'Embedding', vector: [1], ModelUsage: new ModelUsage(1, 0) });
        const result = await resolver.EmbedText(Array.from({ length: 500 }, () => 'text'), 'default', context);
        expect(result.error).toBeUndefined();
        expect(result.embeddings).toHaveLength(500);
        expect(embed).toHaveBeenCalledTimes(500);
    });

    it('blocks stored prompt dispatch after simple prompts exhaust the shared daily budget', async () => {
        const { user, provider, run, execute } = storedPrompt();
        const store = installBudget();
        const first = await store.Reserve({ User: user, Provider: provider, Kind: 'SimplePrompt' });
        await first.Complete({ CostUsd: 10, DurationMs: 1, TokensUsed: 1000 });
        const reserve = vi.spyOn(store, 'Reserve');
        expect((await run()).success).toBe(false);
        expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'StoredPrompt', Provider: provider, User: user }));
        expect(execute).not.toHaveBeenCalled();
    });

    it('settles recorded usage and keeps the estimate on thrown calls', async () => {
        const { run, execute, reservation } = storedPrompt();
        execute.mockResolvedValueOnce({
            success: true, promptRun: { Cost: 0.3, CostCurrency: 'USD', TokensUsed: 42 },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>).mockRejectedValueOnce(new Error('failed'));
        expect((await run()).success).toBe(true);
        expect(reservation.Complete).toHaveBeenCalledWith(expect.objectContaining({ CostUsd: 0.3, TokensUsed: 42 }));
        expect((await run()).success).toBe(false);
        expect(reservation.Complete).toHaveBeenLastCalledWith(expect.objectContaining({ CostUsd: 0, TokensUsed: 0, UnpricedUnits: 1 }));
        expect(reservation.Release).not.toHaveBeenCalled();
    });

    it('charges cumulative usage on failed runs against the daily budget', async () => {
        const { run, execute } = storedPrompt();
        const store = installBudget();
        const complete = vi.fn();
        SetPromptUsagePolicy({
            async Reserve(request) {
                const reservation = await store.Reserve(request);
                return {
                    Release: reservation.Release,
                    async Complete(receipt) {
                        complete(receipt);
                        await reservation.Complete(receipt);
                    },
                };
            },
        });
        execute.mockResolvedValueOnce({
            success: false, promptRun: { Cost: 1, TotalCost: 10, TokensUsed: 5, TokensUsedRollup: 42 },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);
        expect((await run()).success).toBe(false);
        expect(complete).toHaveBeenCalledWith(expect.objectContaining({ CostUsd: 10, TokensUsed: 42, UnpricedUnits: 0 }));
        expect((await run()).success).toBe(false);
        expect(execute).toHaveBeenCalledOnce();
    });

    it('settles a failed run with a known zero cost without charging an estimate', async () => {
        const { run, execute, reservation } = storedPrompt();
        execute.mockResolvedValueOnce({
            success: false, promptRun: { Cost: 0, TokensUsed: 5 },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);
        expect((await run()).success).toBe(false);
        expect(reservation.Complete).toHaveBeenCalledWith(expect.objectContaining({ CostUsd: 0, TokensUsed: 5, UnpricedUnits: 0 }));
        expect(reservation.Release).not.toHaveBeenCalled();
    });

    it('keeps the estimate for unpriced runs and releases preflight failures', async () => {
        const { run, execute, reservation } = storedPrompt();
        execute.mockResolvedValueOnce({ success: true, promptRun: { Cost: 1, CostCurrency: 'EUR' }, tokensUsed: 12 } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>)
            .mockResolvedValueOnce({ success: false } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);
        expect((await run()).success).toBe(true);
        expect(reservation.Complete).toHaveBeenCalledWith(expect.objectContaining({ TokensUsed: 12, UnpricedUnits: 1 }));
        expect((await run()).success).toBe(false);
        expect(reservation.Release).toHaveBeenCalledOnce();
        expect(reservation.Complete).toHaveBeenCalledOnce();
    });

    it('reserves every nonempty input with the request provider and settles partial completion without disclosing input', async () => {
        const { context, embed, reserve, reservation, resolver, user, provider } = setup();
        embed.mockResolvedValueOnce({ object: 'object', model: 'Embedding', vector: [1], ModelUsage: new ModelUsage(7, 0, 0.01, 'USD') })
            .mockRejectedValueOnce(new Error('private text'));
        const result = await resolver.EmbedTextSystemUser(['first', '', 'private text'], 'default', context);
        expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ Units: 2, User: user, Provider: provider }));
        expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(embed.mock.invocationCallOrder[0]);
        expect(result.error).toBe('Embedding generation failed.');
        expect(reservation.Complete).toHaveBeenCalledWith(expect.objectContaining({ TokensUsed: 7, CostUsd: 0.01 }));
        expect(reservation.Release).not.toHaveBeenCalled();
    });

    it('does not dispatch on refusal and releases wholly unused reservations', async () => {
        const { context, embed, reserve, reservation, resolver } = setup();
        reserve.mockRejectedValueOnce(new Error('refused'));
        await resolver.EmbedText(['text'], 'default', context);
        expect(embed).not.toHaveBeenCalled();
        embed.mockResolvedValueOnce(null);
        await resolver.EmbedText(['text'], 'default', context);
        expect(reservation.Release).toHaveBeenCalledOnce();
        expect(reservation.Complete).not.toHaveBeenCalled();
    });
});
