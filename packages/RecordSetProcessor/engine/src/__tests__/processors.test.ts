/**
 * Unit tests for the Action/Agent record processors' pure mapping + extraction helpers (the
 * record -> work-input mapping and work-output -> result-payload extraction). The engine-invoking
 * ProcessRecord paths are covered by integration tests; here we verify the deterministic logic, plus
 * how ActionRecordProcessor hands the log-row promise to the tracker, against a stubbed engine.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity, CompositeKey, EntityFieldRules, EntityInfo, UserInfo, type EntityFieldRulesResult } from '@memberjunction/core';
import { EntitiesOnlyProvider } from '@memberjunction/unit-testing';
import { ArraySource, IProcessRunTracker, RecordRef, RecordResult, RunHandle } from '@memberjunction/record-set-processor-base';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionRecordProcessor, AgentRecordProcessor, FieldRulesProcessor, RecordSetProcessor, WatermarkService, WriteBackProcessor } from '../index';
import { TemplateEngineServer } from '@memberjunction/templates';

const record: RecordRef = { EntityID: 'ENT-1', RecordID: 'c1', Record: { ID: 'c1', Name: 'Ada', Tier: 3 } };

describe('ActionRecordProcessor', () => {
    it('builds action input params from the input mapping', () => {
        const params = ActionRecordProcessor.buildActionParams(
            { CustomerID: 'record.ID', Tier: 'record.Tier', Label: 'static:VIP' },
            record,
        );
        expect(params).toEqual([
            { Name: 'CustomerID', Value: 'c1', Type: 'Input' },
            { Name: 'Tier', Value: 3, Type: 'Input' },
            { Name: 'Label', Value: 'VIP', Type: 'Input' },
        ]);
    });

    it('returns no params when there is no input mapping', () => {
        expect(ActionRecordProcessor.buildActionParams(undefined, record)).toEqual([]);
    });

    it('exposes recordId / entityId as mapping sources', () => {
        const params = ActionRecordProcessor.buildActionParams({ rid: 'recordId', eid: 'entityId' }, record);
        expect(params).toEqual([
            { Name: 'rid', Value: 'c1', Type: 'Input' },
            { Name: 'eid', Value: 'ENT-1', Type: 'Input' },
        ]);
    });

    it('extracts only Output / Both params into the result payload', () => {
        const out = ActionRecordProcessor.extractOutputs([
            { Name: 'In1', Value: 'x', Type: 'Input' },
            { Name: 'Out1', Value: 42, Type: 'Output' },
            { Name: 'Both1', Value: true, Type: 'Both' },
        ]);
        expect(out).toEqual({ Out1: 42, Both1: true });
    });

    it('handles missing output params gracefully', () => {
        expect(ActionRecordProcessor.extractOutputs(undefined)).toEqual({});
    });
});

describe('ActionRecordProcessor.ProcessRecord — hands the log-row wait to the tracker (#6014, #6045)', () => {
    const ctx = { ContextUser: {} as never, Provider: {} as never };
    afterEach(() => vi.restoreAllMocks());

    /** Stubs the engine singleton so ProcessRecord finds action A-1 and RunAction returns `result`. */
    function stubEngine(result: Record<string, unknown>) {
        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ ID: 'A-1' }] as never);
        vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
        vi.spyOn(engine, 'RunAction').mockResolvedValue(result as never);
    }

    it('denies before mapping record values', async () => {
        stubEngine({});
        const engine = ActionEngineServer.Instance;
        vi.mocked(engine.CheckRunAuthorization).mockResolvedValueOnce({ ActionID: 'A-1', Reason: 'denied' });
        const prepare = vi.spyOn(ActionRecordProcessor, 'BuildActionParams');
        expect(await new ActionRecordProcessor('A-1').ProcessRecord(record, ctx)).toMatchObject({ Status: 'Failed' });
        expect(prepare).not.toHaveBeenCalled();
        expect(engine.RunAction).not.toHaveBeenCalled();
    });

    it('resolves while LogEntryPersisted is still pending, and hands it to the tracker as ActionExecutionLogPersisted', async () => {
        const LogEntryPersisted = new Promise<void>(() => { /* the log row never lands in this test */ });
        stubEngine({ Success: true, Params: [], LogEntry: { ID: 'log-1' }, LogEntryPersisted });

        const out = await new ActionRecordProcessor('A-1').ProcessRecord(record, ctx);
        expect(out).toMatchObject({ Status: 'Succeeded', ActionExecutionLogID: 'log-1' });
        expect(out.ActionExecutionLogPersisted).toBe(LogEntryPersisted);
    });

    it('resolves normally when LogEntryPersisted is absent', async () => {
        stubEngine({ Success: false, Message: 'nope', Params: [] });

        const out = await new ActionRecordProcessor('A-1').ProcessRecord(record, ctx);
        expect(out).toMatchObject({ Status: 'Failed', ErrorMessage: 'nope', ActionExecutionLogID: undefined });
        expect(out.ActionExecutionLogPersisted).toBeUndefined();
    });
});

describe('AgentRecordProcessor', () => {
    it('builds agent data from the input mapping', () => {
        const data = AgentRecordProcessor.buildData({ name: 'record.Name', tier: 'record.Tier' }, record);
        expect(data).toEqual({ name: 'Ada', tier: 3 });
    });

    it('passes the whole record as data when there is no mapping', () => {
        const data = AgentRecordProcessor.buildData(undefined, record);
        expect(data).toEqual({ record: { ID: 'c1', Name: 'Ada', Tier: 3 }, recordId: 'c1', entityId: 'ENT-1' });
    });
});

describe('WriteBackProcessor — run-level Preflight forwarding', () => {
    const ctx = { ContextUser: {} as never, Provider: {} as never };

    it('forwards Preflight to the wrapped processor so its refusal reaches the engine', async () => {
        const inner = {
            ProcessRecord: async () => ({ Status: 'Succeeded' as const }),
            Preflight: async () => { throw new Error('needs training'); },
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });
        await expect(wrapped.Preflight(ctx)).rejects.toThrow('needs training');
    });

    it('is a no-op when the wrapped processor declares no Preflight', async () => {
        const inner = { ProcessRecord: async () => ({ Status: 'Succeeded' as const }) };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });
        await expect(wrapped.Preflight(ctx)).resolves.toBeUndefined();
    });
});

describe('WriteBackProcessor.ProcessBatch — inner result shapes', () => {
    const ctx = { ContextUser: {} as never, Provider: {} as never };
    const recordsIn: RecordRef[] = [
        { EntityID: 'E', RecordID: 'a' },
        { EntityID: 'E', RecordID: 'b' },
    ];

    it('accepts a positionally-aligned array from the inner processor (as the ML scorer returns)', async () => {
        const inner = {
            ProcessRecord: async () => ({ Status: 'Failed' as const }),
            ProcessBatch: async () => [
                { Status: 'Failed' as const, ErrorMessage: 'first' },
                { Status: 'Failed' as const, ErrorMessage: 'second' },
            ],
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });
        const out = await wrapped.ProcessBatch(recordsIn, ctx);
        expect(out.get('a')?.ErrorMessage).toBe('first');
        expect(out.get('b')?.ErrorMessage).toBe('second');
    });

    it('still accepts a RecordID-keyed Map', async () => {
        const inner = {
            ProcessRecord: async () => ({ Status: 'Failed' as const }),
            ProcessBatch: async () => new Map([['b', { Status: 'Failed' as const, ErrorMessage: 'only-b' }]]),
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });
        const out = await wrapped.ProcessBatch(recordsIn, ctx);
        expect(out.get('a')?.ErrorMessage).toBe('No result returned from batch processor');
        expect(out.get('b')?.ErrorMessage).toBe('only-b');
    });
});

describe('WriteBackProcessor — per-record isolation, abort checks, and DeliveryID keying', () => {
    afterEach(() => vi.restoreAllMocks());

    /** A minimal provider whose single entity loads via InnerLoad and records committed saves by RecordID. */
    function writeBackProvider(committed: string[]) {
        const entity = new EntityInfo({
            ID: 'E',
            Name: 'Widgets',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'nvarchar', TSType: 'string' },
                { Name: 'Score', Type: 'int', TSType: 'number' },
            ],
        });
        class TestWidget extends BaseEntity {
            private readonly values: Record<string, unknown> = { ID: '', Score: null };
            public override async InnerLoad(key: CompositeKey): Promise<boolean> {
                this.values.ID = String(key.KeyValuePairs[0]?.Value ?? '');
                this.values.Score = null;
                return true;
            }
            public override Get(field: string): unknown {
                return this.values[field];
            }
            public override Set(field: string, value: unknown): void {
                this.values[field] = value;
            }
            public override async Save(): Promise<boolean> {
                committed.push(String(this.values.ID));
                return true;
            }
        }
        const provider = new EntitiesOnlyProvider([entity]);
        vi.spyOn(provider, 'GetEntityObject').mockImplementation(async () => new TestWidget(entity));
        return provider;
    }

    it('never marks an already-committed record as Failed when a later per-record inner.ProcessRecord throws', async () => {
        const committed: string[] = [];
        const provider = writeBackProvider(committed);
        const watermarkUpdated: string[] = [];

        vi.spyOn(WatermarkService.Instance, 'CheckBatchWatermarks').mockResolvedValue(
            new Map([
                ['r0', { ShouldSkip: false, BasisHash: 'h0' }],
                ['r1', { ShouldSkip: false, BasisHash: 'h1' }],
            ]),
        );
        vi.spyOn(WatermarkService.Instance, 'UpdateWatermark').mockImplementation(async (p) => {
            watermarkUpdated.push(p.RecordID);
        });

        // Per-record inner processor (no ProcessBatch): r0 succeeds and commits write-back, r1 throws uncaught
        const inner = {
            ProcessRecord: async (r: RecordRef): Promise<RecordResult> => {
                if (r.RecordID === 'r1') {
                    throw new Error('inner blew up on r1');
                }
                return { Status: 'Succeeded', ResultPayload: { score: 42 } };
            },
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });

        const settled: Array<{ recordID: string; status: string }> = [];
        const tracker: IProcessRunTracker = {
            BeginRun: async () => ({ ProcessRunID: 'run-wb-1' } as RunHandle),
            RecordResult: async (_h, rec, res) => {
                settled.push({ recordID: rec.RecordID, status: res.Status });
            },
            Checkpoint: async () => true,
            CompleteRun: async () => undefined,
            LoadResumeCursor: async () => undefined,
        };

        const runResult = await RecordSetProcessor.Instance.Process({
            Source: new ArraySource([{ EntityID: 'E', RecordID: 'r0' }, { EntityID: 'E', RecordID: 'r1' }], 'E'),
            Processor: wrapped,
            Tracker: tracker,
            ContextUser: new UserInfo(),
            Provider: provider,
            RecordProcessID: 'RP-WB',
            EntityID: 'E',
            BatchSize: 2,
            ErrorThresholdPercent: 100,
        });

        expect(committed).toEqual(['r0']);
        expect(settled).toEqual([
            { recordID: 'r0', status: 'Succeeded' },
            { recordID: 'r1', status: 'Failed' },
        ]);
        expect(runResult.Success).toBe(1);
        expect(runResult.Error).toBe(1);
        expect(watermarkUpdated).toEqual(['r0']);
    });

    it('isolates per-record throws, honors context/record Signals, and keys by DeliveryID in direct ProcessBatch fallback', async () => {
        const committed: string[] = [];
        const provider = writeBackProvider(committed);
        const runCtrl = new AbortController();
        const recAbortCtrl = new AbortController();
        recAbortCtrl.abort('lease lost');

        const innerCalls: string[] = [];
        const inner = {
            ProcessRecord: async (r: RecordRef): Promise<RecordResult> => {
                innerCalls.push(`${r.RecordID}:${r.DeliveryID ?? ''}`);
                if (r.DeliveryID === 'del-throw') {
                    throw new Error('boom on second delivery');
                }
                if (r.DeliveryID === 'del-stop') {
                    runCtrl.abort('shutdown');
                }
                return { Status: 'Succeeded', ResultPayload: { score: 7 } };
            },
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });
        const batch: RecordRef[] = [
            { EntityID: 'E', RecordID: 'same', DeliveryID: 'del-ok' },
            { EntityID: 'E', RecordID: 'same', DeliveryID: 'del-throw' },
            { EntityID: 'E', RecordID: 'r-aborted', DeliveryID: 'del-aborted', Signal: recAbortCtrl.signal },
            { EntityID: 'E', RecordID: 'r-stop', DeliveryID: 'del-stop' },
            { EntityID: 'E', RecordID: 'r-unreached', DeliveryID: 'del-unreached' },
        ];

        const out = await wrapped.ProcessBatch(batch, {
            ContextUser: new UserInfo(),
            Provider: provider,
            Signal: runCtrl.signal,
        });

        expect(out.get('del-ok')?.Status).toBe('Succeeded');
        expect(out.get('del-throw')?.Status).toBe('Failed');
        expect(out.get('del-throw')?.ErrorMessage).toContain('boom on second delivery');
        expect(out.get('del-aborted')?.Status).toBe('Skipped');
        expect(out.get('del-stop')?.Status).toBe('Succeeded');
        expect(out.has('del-unreached')).toBe(false);
        expect(innerCalls).toEqual(['same:del-ok', 'same:del-throw', 'r-stop:del-stop']);
        expect(committed).toEqual(['same', 'r-stop']);
    });

    it('uses per-record concurrency and per-record context in RecordSetProcessor when wrapping a non-batch processor', async () => {
        const committed: string[] = [];
        const provider = writeBackProvider(committed);
        let inFlight = 0;
        let peakInFlight = 0;
        const observedDeliveryIDs: Array<string | undefined> = [];

        const inner = {
            ProcessRecord: async (_r: RecordRef, ctx: { DeliveryID?: string }): Promise<RecordResult> => {
                inFlight++;
                peakInFlight = Math.max(peakInFlight, inFlight);
                observedDeliveryIDs.push(ctx.DeliveryID);
                await new Promise((res) => setTimeout(res, 15));
                inFlight--;
                return { Status: 'Succeeded', ResultPayload: { score: 9 } };
            },
        };
        const wrapped = new WriteBackProcessor(inner, { fields: { Score: '$.score' } });

        await RecordSetProcessor.Instance.Process({
            Source: new ArraySource(
                [
                    { EntityID: 'E', RecordID: 'r0', DeliveryID: 'd0' },
                    { EntityID: 'E', RecordID: 'r1', DeliveryID: 'd1' },
                ],
                'E',
            ),
            Processor: wrapped,
            Tracker: {
                BeginRun: async () => ({ ProcessRunID: 'run-conc' }),
                RecordResult: async () => undefined,
                Checkpoint: async () => true,
                CompleteRun: async () => undefined,
                LoadResumeCursor: async () => undefined,
            },
            ContextUser: new UserInfo(),
            Provider: provider,
            BatchSize: 2,
            MaxConcurrency: 2,
        });

        expect(peakInFlight).toBe(2);
        expect(observedDeliveryIDs.sort()).toEqual(['d0', 'd1']);
    });
});

/** A Widgets record that loads any key (the processor only loads it before applying the rules). */
class LoadedWidget extends BaseEntity {
    public override async InnerLoad(): Promise<boolean> {
        return true;
    }
}

describe('FieldRulesProcessor on a dry run', () => {
    afterEach(() => vi.restoreAllMocks());

    it('previews when the run is a dry run, whatever it was built with', async () => {
        const preview: Pick<EntityFieldRulesResult, 'DryRun' | 'Changes' | 'AppliedFields' | 'Errors'> = { DryRun: true, Changes: [], AppliedFields: [], Errors: [] };
        const apply = vi.spyOn(EntityFieldRules.prototype, 'ApplyToEntity').mockResolvedValue(preview as EntityFieldRulesResult);
        const widgets = new EntityInfo({ ID: 'E', Name: 'Widgets', Fields: [{ Name: 'ID', IsPrimaryKey: true, TSType: 'string' }] });
        const provider = new EntitiesOnlyProvider([widgets]);
        vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(new LoadedWidget(widgets));
        const processor = new FieldRulesProcessor({ RuleSet: { Rules: [] } });
        const result = await processor.ProcessRecord({ EntityID: 'E', RecordID: 'w1' }, { ContextUser: new UserInfo(), Provider: provider, DryRun: true });
        expect(result.Status).toBe('Succeeded');
        expect(apply.mock.calls[0][2]).toEqual({ DryRun: true });
    });
});

describe('FieldRulesProcessor entity-document source', () => {
    afterEach(() => vi.restoreAllMocks());

    /** Exposes the protected resolver an `entityDocument` rule source calls. */
    class ResolverProbe extends FieldRulesProcessor {
        public Resolver(context: Parameters<FieldRulesProcessor['ProcessRecord']>[1]) {
            return (this as unknown as { buildEntityDocumentResolver(c: typeof context): (a: { EntityDocumentID: string; Record: Record<string, unknown> }) => Promise<string> })
                .buildEntityDocumentResolver(context);
        }
    }

    it('renders the document as the run user, never as whoever configured the shared template engine', async () => {
        const engine = TemplateEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        const render = vi.spyOn(engine, 'RenderTemplateSimple').mockResolvedValue({ Success: true, Output: 'doc', Message: undefined });
        const user = new UserInfo();
        const provider = new EntitiesOnlyProvider([]);
        vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({ Load: async () => true, TemplateText: 'Name {{ Name }}' } as never);

        const text = await new ResolverProbe({ RuleSet: { Rules: [] } }).Resolver({ ContextUser: user, Provider: provider })({ EntityDocumentID: 'doc-1', Record: { Name: 'Ada' } });

        expect(text).toBe('doc');
        expect(render.mock.calls[0][2]).toEqual({ autoescape: false, ContextUser: user });
    });
});
