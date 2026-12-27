import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentRunner } from '@memberjunction/ai-agents';
import { AgentRunScopeAndAudienceHelper } from '@memberjunction/ai-agents/dist/helpers/actions/AgentRunScopeAndAudienceHelper.js';
import type { MJAIAgentEntityExtended, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import {
    ArraySource,
    RecordProcessorRegistry,
    type IRecordProcessor,
    type OutputMappingConfig,
    type RecordRef,
    type RecordResult,
} from '@memberjunction/record-set-processor-base';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { CheckAggregateExpression } from '@memberjunction/sql-parser';
import { RecordProcessExecutor, SPEND_CEILING_AGGREGATE_EXPRESSION } from '../RecordProcessExecutor';
import { RecordSetProcessor } from '../RecordSetProcessor';
import { AgentRecordProcessor } from '../processors/AgentRecordProcessor';
import { WriteBackProcessor } from '../processors/WriteBackProcessor';
import { NoOpTracker } from '../trackers/NoOpTracker';
import * as writeBackModule from '../writeBack';

class FakeInferProcessor implements IRecordProcessor {
    constructor(
        private readonly hasUnmappedWrites: boolean,
        private readonly enrichedFields?: Record<string, string>,
    ) {}

    public async ProcessRecord() {
        return { Status: 'Succeeded' as const };
    }

    public PrepareOutputMapping(rawMapping: OutputMappingConfig | undefined): {
        OutputMapping: OutputMappingConfig | undefined;
        HasUnmappedWrites: boolean;
    } {
        if (!this.enrichedFields) {
            return { OutputMapping: rawMapping, HasUnmappedWrites: this.hasUnmappedWrites };
        }
        return {
            OutputMapping: {
                ...(rawMapping ?? {}),
                fields: { ...(rawMapping?.fields ?? {}), ...this.enrichedFields },
            },
            HasUnmappedWrites: this.hasUnmappedWrites,
        };
    }
}

function inferProcess(outputMapping: string | null): MJRecordProcessEntity {
    const rp: Pick<MJRecordProcessEntity, 'ID' | 'Name' | 'WorkType' | 'PromptID' | 'InputMapping' | 'OutputMapping' | 'Configuration'> = {
        ID: 'rp-1', Name: 'P', WorkType: 'Infer', PromptID: 'prompt-1', InputMapping: null, OutputMapping: outputMapping, Configuration: '{}',
    };
    return rp as MJRecordProcessEntity;
}

describe('RecordProcessExecutor.BuildProcessor write-back wrapping', () => {
    afterEach(() => RecordProcessorRegistry.Instance.Unregister('Infer'));

    const build = (rp: MJRecordProcessEntity) => new RecordProcessExecutor().BuildProcessor(rp, false);

    it('wraps a processor that reports HasUnmappedWrites even with no OutputMapping, so previews and outcomes flow', () => {
        RecordProcessorRegistry.Instance.Register('Infer', () => new FakeInferProcessor(true));
        expect(build(inferProcess(null))).toBeInstanceOf(WriteBackProcessor);
    });

    it('does not wrap a processor with HasUnmappedWrites=false and no OutputMapping', () => {
        RecordProcessorRegistry.Instance.Register('Infer', () => new FakeInferProcessor(false));
        expect(build(inferProcess(null))).toBeInstanceOf(FakeInferProcessor);
    });

    it('still wraps a processor with an (empty) fields mapping', () => {
        RecordProcessorRegistry.Instance.Register('Infer', () => new FakeInferProcessor(false));
        expect(build(inferProcess('{"fields":{}}'))).toBeInstanceOf(WriteBackProcessor);
    });
});

class CountingProcessor implements IRecordProcessor {
    public readonly ProcessedIDs: string[] = [];
    public readonly OnRecord?: (record: RecordRef) => void;

    constructor(onRecord?: (record: RecordRef) => void) {
        this.OnRecord = onRecord;
    }

    public async ProcessRecord(record: RecordRef): Promise<RecordResult> {
        this.ProcessedIDs.push(record.RecordID);
        this.OnRecord?.(record);
        return { Status: 'Succeeded', AIAgentRunID: `agent-run-${record.RecordID}` };
    }
}

function makeUser(id: string, name: string): UserInfo {
    return new UserInfo(undefined, { ID: id, Name: name, Email: `${name.toLowerCase()}@example.com`, UserRoles: [] });
}

const CALLER_USER = makeUser('11111111-1111-4111-8111-111111111111', 'Alice');
const SYSTEM_USER = makeUser('99999999-9999-4999-8999-999999999999', 'System');
const SCOPE_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const SCOPE_RECORD_ID = '33333333-3333-4333-8333-333333333333';
const TARGET_ENTITY_ID = '44444444-4444-4444-8444-444444444444';
const AGENT_ID = '55555555-5555-4555-8555-555555555555';

function makeFakeProvider(
    runViewHandler: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult<Record<string, unknown>>>,
): IMetadataProvider {
    const provider = {
        EntityByName: (name: string) => (name === 'Workspaces' ? { ID: SCOPE_ENTITY_ID, Name: 'Workspaces' } : undefined),
        EntityByID: (id: string) => {
            if (id === TARGET_ENTITY_ID) return { ID: TARGET_ENTITY_ID, Name: 'Accounts' };
            if (id === SCOPE_ENTITY_ID) return { ID: SCOPE_ENTITY_ID, Name: 'Workspaces' };
            return undefined;
        },
        RunView: runViewHandler,
        RunViews: vi.fn(),
    };
    return provider as unknown as IMetadataProvider;
}

function makeSpendAggregateResult(
    value: number | string | null,
    error?: string,
): RunViewResult<Record<string, unknown>> {
    return {
        Success: true,
        Results: [],
        UserViewObject: undefined,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: '',
        AggregateResults: [{ expression: SPEND_CEILING_AGGREGATE_EXPRESSION, alias: 'TotalUsd', value, error }],
    };
}

function makeRecordProcess(overrides: Partial<MJRecordProcessEntity> = {}): MJRecordProcessEntity {
    const base: Partial<MJRecordProcessEntity> = {
        ID: '66666666-6666-4666-8666-666666666666',
        Name: 'Test Process',
        WorkType: 'CustomSpendTest',
        EntityID: TARGET_ENTITY_ID,
        ScopeType: 'Filter',
        ScopeFilter: null,
        BatchSize: 2,
        MaxConcurrency: 1,
        SkipUnchanged: false,
        WatermarkStrategy: 'None',
        AgentID: AGENT_ID,
        InputMapping: null,
        OutputMapping: null,
        Configuration: null,
        ...overrides,
    };
    return base as MJRecordProcessEntity;
}

function registerSystemUserSource(systemUser: UserInfo | null): () => void {
    const original = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
    const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key, ...args) => {
        if (baseClass === WellKnownUserSource) {
            return {
                IsSystemUser: (u: UserInfo | null | undefined) => Boolean(systemUser && u && u.ID === systemUser.ID),
                GetSystemUser: async () => systemUser,
            } as unknown as WellKnownUserSource;
        }
        return original(baseClass, key, ...args);
    });
    WellKnownUserSource.ResetInstance();
    return () => {
        spy.mockRestore();
        WellKnownUserSource.ResetInstance();
    };
}

describe('RecordSetProcessor OnBeforeBatch hook', () => {
    it('pauses before batch 1 when OnBeforeBatch returns Continue: false', async () => {
        const processor = new CountingProcessor();
        const source = new ArraySource(
            [
                { EntityID: TARGET_ENTITY_ID, RecordID: 'r1' },
                { EntityID: TARGET_ENTITY_ID, RecordID: 'r2' },
            ],
            TARGET_ENTITY_ID,
            'Array',
        );
        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: new NoOpTracker(),
            ContextUser: CALLER_USER,
            BatchSize: 1,
            OnBeforeBatch: async () => ({ Continue: false, Reason: 'Daily budget already reached' }),
        });

        expect(result.Status).toBe('Paused');
        expect(result.Processed).toBe(0);
        expect(result.ErrorMessage).toBe('Auto-paused: Daily budget already reached');
        expect(processor.ProcessedIDs).toEqual([]);
    });

    it('fails closed (pauses) when OnBeforeBatch throws instead of continuing', async () => {
        const processor = new CountingProcessor();
        const source = new ArraySource([{ EntityID: TARGET_ENTITY_ID, RecordID: 'r1' }], TARGET_ENTITY_ID, 'Array');
        const result = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: new NoOpTracker(),
            ContextUser: CALLER_USER,
            BatchSize: 1,
            OnBeforeBatch: async () => {
                throw new Error('database unavailable');
            },
        });

        expect(result.Status).toBe('Paused');
        expect(result.Processed).toBe(0);
        expect(result.ErrorMessage).toContain('Auto-paused: Pre-batch hook failed: database unavailable');
        expect(processor.ProcessedIDs).toEqual([]);
    });
});

describe('RecordProcessExecutor runtime configuration (spendCeiling, rateLimit, scope)', () => {
    let restoreWellKnown: (() => void) | undefined;

    afterEach(() => {
        RecordProcessorRegistry.Instance.Unregister('CustomSpendTest');
        restoreWellKnown?.();
        restoreWellKnown = undefined;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('pauses before batch 1 when UTC-day spend already meets ceiling using uncapped DB-side SUM aggregate under System user (independent of local timezone)', async () => {
        const prevTz = process.env.TZ;
        process.env.TZ = 'America/Los_Angeles';
        try {
            vi.useFakeTimers();
            // 2026-12-09T02:30:00Z is Dec 8 18:30 in America/Los_Angeles (UTC-8), so local midnight != UTC midnight.
            vi.setSystemTime(new Date('2026-12-09T02:30:00.000Z'));
            expect(new Date().getDate()).toBe(8);
            expect(new Date().getUTCDate()).toBe(9);
            restoreWellKnown = registerSystemUserSource(SYSTEM_USER);

            const processor = new CountingProcessor();
            RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);

            const observedCalls: Array<{ params: RunViewParams; user?: UserInfo }> = [];
            // Simulates runs created by a different user that are only visible when queried as SYSTEM_USER.
            // Also returns string numeric value (PostgreSQL NUMERIC SUM shape) to prove cross-dialect parsing.
            const provider = makeFakeProvider(async (params, user) => {
                observedCalls.push({ params, user });
                if (user?.ID !== SYSTEM_USER.ID) {
                    return makeSpendAggregateResult(null);
                }
                return makeSpendAggregateResult('10.25');
            });

            const rp = makeRecordProcess({
                Configuration: JSON.stringify({
                    runtime: {
                        spendCeiling: {
                            maxUsdPerDay: 10,
                            window: 'utc-day',
                            scope: { kind: 'primary-scope', entityName: 'Workspaces', recordId: SCOPE_RECORD_ID },
                        },
                    },
                }),
            });

            const result = await new RecordProcessExecutor().Run(rp, {
                ContextUser: CALLER_USER,
                Provider: provider,
                Tracker: new NoOpTracker(),
                Scope: { Kind: 'records', RecordIDs: ['r1', 'r2', 'r3'] },
            });

            expect(result.Status).toBe('Paused');
            expect(result.Processed).toBe(0);
            expect(result.ErrorMessage).toContain('Daily spend ceiling reached ($10.25 / $10.00 UTC day)');
            expect(processor.ProcessedIDs).toEqual([]);
            expect(observedCalls).toHaveLength(1);
            expect(observedCalls[0].user?.ID).toBe(SYSTEM_USER.ID);
            expect(observedCalls[0].params.EntityName).toBe('MJ: AI Agent Runs');
            expect(observedCalls[0].params.ResultType).toBe('count_only');
            expect(observedCalls[0].params.Aggregates).toEqual([
                { expression: SPEND_CEILING_AGGREGATE_EXPRESSION, alias: 'TotalUsd' },
            ]);
            expect(observedCalls[0].params.ExtraFilter).toContain('ParentRunID IS NULL');
            expect(observedCalls[0].params.ExtraFilter).toContain("StartedAt >= '2026-12-09T00:00:00.000Z'");
            expect(observedCalls[0].params.ExtraFilter).not.toContain('2026-12-08');
            expect(observedCalls[0].params.ExtraFilter).toContain(`PrimaryScopeEntityID = '${SCOPE_ENTITY_ID}'`);
            expect(observedCalls[0].params.ExtraFilter).toContain(`PrimaryScopeRecordID = '${SCOPE_RECORD_ID}'`);
        } finally {
            if (prevTz === undefined) {
                delete process.env.TZ;
            } else {
                process.env.TZ = prevTz;
            }
        }
    });

    it('passes CheckAggregateExpression on both SQL Server and PostgreSQL dialects', () => {
        const columns = ['TotalCostRollup', 'TotalCost'];
        const ssCheck = CheckAggregateExpression(SPEND_CEILING_AGGREGATE_EXPRESSION, new SQLServerDialect(), columns);
        expect(ssCheck.IsAllowed, ssCheck.Reason ?? '').toBe(true);
        expect(ssCheck.SQL).toBe('SUM(COALESCE(NULLIF([TotalCostRollup], 0), [TotalCost], 0))');

        const pgCheck = CheckAggregateExpression(SPEND_CEILING_AGGREGATE_EXPRESSION, new PostgreSQLDialect(), columns);
        expect(pgCheck.IsAllowed, pgCheck.Reason ?? '').toBe(true);
        expect(pgCheck.SQL).toBe('SUM(COALESCE(NULLIF("TotalCostRollup", 0), "TotalCost", 0))');
    });

    it('enforces exact >= boundary ($10.00 pauses, $9.99 and null=$0.00 continue) and filters agent scope by AgentID', async () => {
        restoreWellKnown = registerSystemUserSource(SYSTEM_USER);
        const processor = new CountingProcessor();
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);

        const observedFilters: string[] = [];
        let currentSum: number | null = 9.99;
        const provider = makeFakeProvider(async (params) => {
            observedFilters.push(params.ExtraFilter ?? '');
            return makeSpendAggregateResult(currentSum);
        });

        const rp = makeRecordProcess({
            Configuration: JSON.stringify({
                runtime: {
                    spendCeiling: {
                        maxUsdPerDay: 10,
                        window: 'utc-day',
                        scope: { kind: 'agent' },
                    },
                },
            }),
        });

        // 1. $9.99 < $10.00 -> allowed
        const underRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(underRes.Status).toBe('Completed');
        expect(underRes.Processed).toBe(1);
        expect(observedFilters[0]).toContain(`AgentID = '${AGENT_ID}'`);

        // 2. NULL (0 rows today) -> $0.00 -> allowed
        currentSum = null;
        const nullRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r2'] },
        });
        expect(nullRes.Status).toBe('Completed');
        expect(nullRes.Processed).toBe(1);

        // 3. Exact equality $10.00 === $10.00 -> paused before batch 1
        currentSum = 10.0;
        const exactRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r3'] },
        });
        expect(exactRes.Status).toBe('Paused');
        expect(exactRes.Processed).toBe(0);
        expect(exactRes.ErrorMessage).toContain('Daily spend ceiling reached ($10.00 / $10.00 UTC day)');
    });

    it('pauses mid-run via OnAfterBatch once batch 1 crosses the daily spend ceiling (batch 2 never runs)', async () => {
        restoreWellKnown = registerSystemUserSource(SYSTEM_USER);

        let spendSoFar = 2.0;
        const processor = new CountingProcessor(() => {
            spendSoFar += 4.5;
        });
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);

        const provider = makeFakeProvider(async () => makeSpendAggregateResult(spendSoFar));

        const rp = makeRecordProcess({
            BatchSize: 2,
            Configuration: JSON.stringify({
                runtime: {
                    spendCeiling: {
                        maxUsdPerDay: 10,
                        window: 'utc-day',
                        scope: { kind: 'agent' },
                    },
                },
            }),
        });

        const result = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1', 'r2', 'r3', 'r4'] },
        });

        expect(result.Status).toBe('Paused');
        expect(result.Processed).toBe(2);
        expect(processor.ProcessedIDs).toEqual(['r1', 'r2']);
        expect(result.ErrorMessage).toContain('Daily spend ceiling reached ($11.00 / $10.00 UTC day)');
    });

    it('keeps spend ceiling active during DryRun', async () => {
        restoreWellKnown = registerSystemUserSource(SYSTEM_USER);
        const processor = new CountingProcessor();
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);

        const provider = makeFakeProvider(async () => makeSpendAggregateResult(15.0));

        const rp = makeRecordProcess({
            Configuration: JSON.stringify({
                runtime: {
                    spendCeiling: {
                        maxUsdPerDay: 10,
                        window: 'utc-day',
                        scope: { kind: 'agent', agentId: AGENT_ID },
                    },
                },
            }),
        });

        const result = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            DryRun: true,
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });

        expect(result.Status).toBe('Paused');
        expect(result.Processed).toBe(0);
        expect(processor.ProcessedIDs).toEqual([]);
    });

    it('fails closed when RunView fails, throws, omits AggregateResults, returns an aggregate error, or System user is unavailable', async () => {
        const processor = new CountingProcessor();
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);

        const rp = makeRecordProcess({
            Configuration: JSON.stringify({
                runtime: {
                    spendCeiling: {
                        maxUsdPerDay: 10,
                        window: 'utc-day',
                        scope: { kind: 'agent' },
                    },
                },
            }),
        });

        // 1. System user unavailable
        restoreWellKnown = registerSystemUserSource(null);
        const providerOk = makeFakeProvider(async () => makeSpendAggregateResult(0));
        const noSystemRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: providerOk,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(noSystemRes.Status).toBe('Paused');
        expect(noSystemRes.Processed).toBe(0);
        expect(noSystemRes.ErrorMessage).toContain('system user unavailable');
        restoreWellKnown();

        // 2. RunView returns Success: false
        restoreWellKnown = registerSystemUserSource(SYSTEM_USER);
        const providerFailed = makeFakeProvider(async () => ({
            Success: false,
            Results: [],
            UserViewObject: undefined,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: 'SQL timeout',
        }));
        const failedRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: providerFailed,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(failedRes.Status).toBe('Paused');
        expect(failedRes.Processed).toBe(0);
        expect(failedRes.ErrorMessage).toContain('SQL timeout');

        // 3. AggregateResults omitted
        const providerNoAgg = makeFakeProvider(async () => ({
            Success: true,
            Results: [],
            UserViewObject: undefined,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));
        const noAggRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: providerNoAgg,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(noAggRes.Status).toBe('Paused');
        expect(noAggRes.Processed).toBe(0);
        expect(noAggRes.ErrorMessage).toContain(SPEND_CEILING_AGGREGATE_EXPRESSION);
        expect(noAggRes.ErrorMessage).toContain('aggregate result');

        // 4. Aggregate returns error
        const providerAggErr = makeFakeProvider(async () => makeSpendAggregateResult(null, 'Aggregate blocked'));
        const aggErrRes = await new RecordProcessExecutor().Run(rp, {
            ContextUser: CALLER_USER,
            Provider: providerAggErr,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(aggErrRes.Status).toBe('Paused');
        expect(aggErrRes.Processed).toBe(0);
        expect(aggErrRes.ErrorMessage).toContain('Aggregate blocked');

        // 5. RunView throws an exception mid-run
        let callCount = 0;
        const providerThrowsMidRun = makeFakeProvider(async () => {
            callCount++;
            if (callCount === 1) {
                return makeSpendAggregateResult(1.0);
            }
            throw new Error('transient connection reset');
        });
        const thrownRes = await new RecordProcessExecutor().Run(makeRecordProcess({ ...rp, BatchSize: 1 }), {
            ContextUser: CALLER_USER,
            Provider: providerThrowsMidRun,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1', 'r2'] },
        });
        expect(thrownRes.Status).toBe('Paused');
        expect(thrownRes.Processed).toBe(1);
        expect(thrownRes.ErrorMessage).toContain('transient connection reset');
    });

    it('rejects malformed Configuration.runtime JSON, unsupported tokensPerMinute, and invalid spendCeiling/rateLimit/scope configs fail-closed', async () => {
        const provider = makeFakeProvider(async () => makeSpendAggregateResult(0));
        const executor = new RecordProcessExecutor();
        const runWithConfig = (cfg: string) =>
            executor.Run(makeRecordProcess({ Configuration: cfg }), {
                ContextUser: CALLER_USER,
                Provider: provider,
                Tracker: new NoOpTracker(),
                Scope: { Kind: 'records', RecordIDs: ['r1'] },
            });

        await expect(runWithConfig('{"runtime": {not-json')).rejects.toThrow(/invalid JSON in Configuration\.runtime/i);
        await expect(runWithConfig(JSON.stringify({ runtime: 'not-an-object' }))).rejects.toThrow(/Configuration\.runtime must be a JSON object/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { spendCeiling: { maxUsdPerDay: 0, window: 'utc-day', scope: { kind: 'agent' } } } })),
        ).rejects.toThrow(/maxUsdPerDay/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { spendCeiling: { maxUsdPerDay: 10, window: 'rolling-24h', scope: { kind: 'agent' } } } })),
        ).rejects.toThrow(/window/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { spendCeiling: { maxUsdPerDay: 10, window: 'utc-day' } } })),
        ).rejects.toThrow(/scope is required/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { rateLimit: { requestsPerMinute: -5 } } })),
        ).rejects.toThrow(/requestsPerMinute/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { rateLimit: { tokensPerMinute: 60000 } } })),
        ).rejects.toThrow(/tokensPerMinute is not supported/i);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { rateLimit: { requestsPerMinute: 30, tokensPerMinute: 60000 } } })),
        ).rejects.toThrow(/tokensPerMinute is not supported/i);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { scope: { entityName: 'NonExistent', recordId: 'r1' } } })),
        ).rejects.toThrow(/not found in metadata/);
        await expect(
            runWithConfig(JSON.stringify({ runtime: { scope: { entityId: '00000000-0000-0000-0000-000000000000', recordId: 'r1' } } })),
        ).rejects.toThrow(/not found in metadata/);

        // WorkType='Agent' with primary-scope spendCeiling requires a matching Configuration.runtime.scope
        const runAgentWithConfig = (cfg: string) =>
            executor.Run(makeRecordProcess({ WorkType: 'Agent', AgentID: AGENT_ID, Configuration: cfg }), {
                ContextUser: CALLER_USER,
                Provider: provider,
                Tracker: new NoOpTracker(),
                Scope: { Kind: 'records', RecordIDs: ['r1'] },
            });
        await expect(
            runAgentWithConfig(
                JSON.stringify({
                    runtime: {
                        spendCeiling: {
                            maxUsdPerDay: 10,
                            window: 'utc-day',
                            scope: { kind: 'primary-scope', entityName: 'Workspaces', recordId: SCOPE_RECORD_ID },
                        },
                    },
                }),
            ),
        ).rejects.toThrow(/requires a matching Configuration\.runtime\.scope/i);
        await expect(
            runAgentWithConfig(
                JSON.stringify({
                    runtime: {
                        scope: { entityName: 'Workspaces', recordId: '88888888-8888-4888-8888-888888888888' },
                        spendCeiling: {
                            maxUsdPerDay: 10,
                            window: 'utc-day',
                            scope: { kind: 'primary-scope', entityName: 'Workspaces', recordId: SCOPE_RECORD_ID },
                        },
                    },
                }),
            ),
        ).rejects.toThrow(/must match Configuration\.runtime\.scope/i);
    });

    it('leaves sibling work-type Configuration keys (including top-level scope/rateLimit or non-JSON payloads) untouched when runtime is absent', async () => {
        const processor = new CountingProcessor();
        let receivedConfiguration: string | null | undefined;
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', (ctx) => {
            receivedConfiguration = ctx.Configuration;
            return processor;
        });

        const provider = makeFakeProvider(async () => ({
            Success: true,
            Results: [],
            UserViewObject: undefined,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));

        // 1. Registry work type with its own top-level `scope` and `modelId` keys
        const registryJson = JSON.stringify({ modelId: 'model-42', scope: 'global', rateLimit: 'custom-string' });
        const res1 = await new RecordProcessExecutor().Run(makeRecordProcess({ Configuration: registryJson }), {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(res1.Status).toBe('Completed');
        expect(res1.Processed).toBe(1);
        expect(receivedConfiguration).toBe(registryJson);

        // 2. Registry work type with unparseable non-runtime Configuration string (tolerated by its own processor)
        const unparseableRegistryCfg = '{legacy-non-json-config';
        const res2 = await new RecordProcessExecutor().Run(makeRecordProcess({ Configuration: unparseableRegistryCfg }), {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r2'] },
        });
        expect(res2.Status).toBe('Completed');
        expect(res2.Processed).toBe(1);
        expect(receivedConfiguration).toBe(unparseableRegistryCfg);
    });

    it('forwards Configuration.runtime.rateLimit to RecordSetProcessor.Process and leaves legacy empty Configuration unchanged', async () => {
        const processor = new CountingProcessor();
        RecordProcessorRegistry.Instance.Register('CustomSpendTest', () => processor);
        const processSpy = vi.spyOn(RecordSetProcessor.Instance, 'Process');

        const provider = makeFakeProvider(async () => ({
            Success: true,
            Results: [],
            UserViewObject: undefined,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));

        await new RecordProcessExecutor().Run(
            makeRecordProcess({
                Configuration: JSON.stringify({ runtime: { rateLimit: { requestsPerMinute: 30 } } }),
            }),
            {
                ContextUser: CALLER_USER,
                Provider: provider,
                Tracker: new NoOpTracker(),
                Scope: { Kind: 'records', RecordIDs: ['r1'] },
            },
        );
        expect(processSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                RateLimit: { RequestsPerMinute: 30 },
                OnBeforeBatch: undefined,
                OnAfterBatch: undefined,
            }),
        );

        processSpy.mockClear();
        await new RecordProcessExecutor().Run(makeRecordProcess({ Configuration: null }), {
            ContextUser: CALLER_USER,
            Provider: provider,
            Tracker: new NoOpTracker(),
            Scope: { Kind: 'records', RecordIDs: ['r1'] },
        });
        expect(processSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                RateLimit: undefined,
                OnBeforeBatch: undefined,
                OnAfterBatch: undefined,
            }),
        );
    });

    it('merges Configuration.runtime.scope defaults into AgentRecordProcessor data without clobbering explicit InputMapping overrides', () => {
        const defaultData = {
            PrimaryScopeEntityName: 'Workspaces',
            PrimaryScopeRecordID: SCOPE_RECORD_ID,
        };
        const record: RecordRef = {
            EntityID: TARGET_ENTITY_ID,
            RecordID: 'rec-1',
            Record: { ID: 'rec-1', OverrideScope: 'override-999', Name: 'Example Corp' },
        };

        const mergedWithoutMapping = AgentRecordProcessor.BuildData(undefined, record, defaultData);
        expect(mergedWithoutMapping).toMatchObject({
            PrimaryScopeEntityName: 'Workspaces',
            PrimaryScopeRecordID: SCOPE_RECORD_ID,
            recordId: 'rec-1',
        });

        const mergedWithOverride = AgentRecordProcessor.BuildData(
            { PrimaryScopeRecordID: 'record.OverrideScope', SubjectName: 'record.Name' },
            record,
            defaultData,
        );
        expect(mergedWithOverride).toEqual({
            PrimaryScopeEntityName: 'Workspaces',
            PrimaryScopeRecordID: 'override-999',
            SubjectName: 'Example Corp',
        });
    });

    it('carries Configuration.runtime.scope (by entityId or entityName) through AgentRecordProcessor into AgentRunScopeAndAudienceHelper so PrimaryScopeEntityID and PrimaryScopeRecordID land on the agent run', async () => {
        const fakeAgent = { ID: AGENT_ID, Name: 'Test Scope Agent' } as unknown as MJAIAgentEntityExtended;
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([fakeAgent]);

        const capturedParams: ExecuteAgentParams[] = [];
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockImplementation(async (params: ExecuteAgentParams) => {
            capturedParams.push(params);
            return { success: true, payload: { ok: true }, agentRun: { ID: 'run-scope-1' } } as Awaited<ReturnType<AgentRunner['RunAgent']>>;
        });

        const observedFilters: string[] = [];
        const provider = makeFakeProvider(async (params) => {
            observedFilters.push(params.ExtraFilter ?? '');
            return makeSpendAggregateResult(0);
        });
        const helper = new AgentRunScopeAndAudienceHelper();
        restoreWellKnown = registerSystemUserSource(SYSTEM_USER);
        const mixedCaseScopeRecordId = '33333333-abcd-4333-8333-abcdef333333';

        for (const scopeCfg of [
            { entityId: SCOPE_ENTITY_ID, recordId: mixedCaseScopeRecordId },
            { entityName: 'Workspaces', recordId: mixedCaseScopeRecordId },
        ]) {
            capturedParams.length = 0;
            observedFilters.length = 0;
            const rp = makeRecordProcess({
                WorkType: 'Agent',
                AgentID: AGENT_ID,
                Configuration: JSON.stringify({
                    runtime: {
                        scope: scopeCfg,
                        spendCeiling: {
                            maxUsdPerDay: 10,
                            window: 'utc-day',
                            scope: { kind: 'primary-scope', entityName: 'Workspaces', recordId: mixedCaseScopeRecordId.toUpperCase() },
                        },
                    },
                }),
            });

            const res = await new RecordProcessExecutor().Run(rp, {
                ContextUser: CALLER_USER,
                Provider: provider,
                Tracker: new NoOpTracker(),
                Scope: { Kind: 'records', RecordIDs: ['rec-1'] },
            });
            expect(res.Status).toBe('Completed');
            expect(capturedParams).toHaveLength(1);
            expect(capturedParams[0].TrustReservedRunData).toBe(true);

            // Spend ceiling SQL filter must use runtime.scope's exact casing (so PostgreSQL exact-case matching hits stamped runs)
            expect(observedFilters.length).toBeGreaterThan(0);
            expect(observedFilters[0]).toContain(`PrimaryScopeRecordID = '${mixedCaseScopeRecordId}'`);
            expect(observedFilters[0]).not.toContain(mixedCaseScopeRecordId.toUpperCase());

            // Feed the real ExecuteAgentParams emitted by AgentRecordProcessor into the real agent scope reader + writer
            const agentRunRow: { PrimaryScopeEntityID?: string; PrimaryScopeRecordID?: string } = {};
            const ctx = { ProviderToUse: provider, AgentRun: agentRunRow } as unknown as Parameters<AgentRunScopeAndAudienceHelper['ValidatedRunScope']>[0];
            const validated = helper.ValidatedRunScope(ctx, capturedParams[0]);
            helper.WriteRunScope(ctx, capturedParams[0], validated);

            expect(validated.PrimaryScopeEntityName).toBe('Workspaces');
            expect(validated.PrimaryScopeRecordID).toBe(mixedCaseScopeRecordId);
            expect(agentRunRow.PrimaryScopeEntityID).toBe(SCOPE_ENTITY_ID);
            expect(agentRunRow.PrimaryScopeRecordID).toBe(mixedCaseScopeRecordId);
        }
    });

    it('forwards AIAgentRunID into RunProvenance ($run.AIAgentRunID) in WriteBackProcessor', async () => {
        const applySpy = vi.spyOn(writeBackModule, 'ApplyOutputMapping').mockResolvedValue({
            updatedRecord: false,
            changed: true,
        });
        const inner: IRecordProcessor = {
            ProcessRecord: async () => ({
                Status: 'Succeeded',
                ResultPayload: { score: 92 },
                AIAgentRunID: '77777777-7777-4777-8777-777777777777',
            }),
        };
        const wb = new WriteBackProcessor(
            inner,
            { childRecord: { entityName: 'Run Logs', fields: { AgentRunID: '$run.AIAgentRunID' } } },
            false,
            { RecordProcessID: 'rp-1' },
        );
        const provider = makeFakeProvider(async () => ({
            Success: true,
            Results: [],
            UserViewObject: undefined,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));

        await wb.ProcessRecord(
            { EntityID: TARGET_ENTITY_ID, RecordID: 'rec-1', Record: { ID: 'rec-1' } },
            { ContextUser: CALLER_USER, Provider: provider, ProcessRunID: 'pr-1', DryRun: false },
        );

        expect(applySpy).toHaveBeenCalledWith(
            expect.objectContaining({
                run: expect.objectContaining({
                    ProcessRunID: 'pr-1',
                    RecordProcessID: 'rp-1',
                    AIAgentRunID: '77777777-7777-4777-8777-777777777777',
                }),
            }),
        );
    });
});
