import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, type RunViewResult, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    FatalStageError,
    FinalizeGraphOverlayConfig,
    Outcome,
    StageContext,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import type { RecordProcessorContext } from '@memberjunction/record-set-processor-base';
import { BuildMediaBlockFromBytes, ContentMediaLoader } from '../ContentMediaLoader.js';
import { LoadChunksForGraphRecord } from '../graph/GraphStageSectionLoader.js';
import { KNOWN_GRAPH_EDGE_TYPES, ManagedPromptConceptSynthesizer } from '../ManagedPromptConceptSynthesizer.js';
import { PipelineProcessor, PipelineProcessorConfig, ResolvePipelineRunScope } from '../PipelineProcessor.js';
import { ResolveLiveExtractionPromptFingerprint } from '../stages/GraphStagePromptFingerprint.js';
import type { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import type { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';

/** Whatever the current test wants the stage to do. Reset per test. */
let behaviour: (record: WorkingRecord, context: StageContext) => Promise<StageOutcome> = async () =>
    Outcome.Complete();

@RegisterClass(BasePipelineStage, 'ProcTestStage')
class ProcTestStage extends BasePipelineStage {
    public readonly Name = 'ProcTestStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'ExtractionStatus';
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return behaviour(record, context);
    }
}

/** Like the Delete stages: a record it cannot finish stays ready rather than failing. */
@RegisterClass(BasePipelineStage, 'ProcTestKeepsReady')
class ProcTestKeepsReadyStage extends BasePipelineStage {
    public readonly Name = 'ProcTestKeepsReady';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'DeleteStatus';
    public override StatusForOutcome(): string | null {
        return null;
    }
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return behaviour(record, context);
    }
}

@RegisterClass(BasePipelineStage, 'ProcTestSecond')
class ProcTestSecondStage extends BasePipelineStage {
    public readonly Name = 'ProcTestSecond';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'SegmentationStatus';
    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        record.Propose('Decorator', 'second ran', 5, 'ProcTestSecond');
        return Outcome.Complete();
    }
}

const commit = vi.fn(async () => ({ RecordID: 'ID-1', ColumnsWritten: ['Text'], Created: false }));
const hydrate = vi.fn(
    async () => new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x/a', 'ID-1')),
);

const storage = {
    Hydrator: () => ({ Hydrate: hydrate }) as unknown as WorkingRecordHydrator,
    Committer: () => ({ Commit: commit }) as unknown as WorkingRecordCommitter,
};

function build(config: Partial<PipelineProcessorConfig> = {}): PipelineProcessor {
    return new PipelineProcessor(
        { Stages: ['ProcTestStage'], IsTest: false, Configuration: {}, ...config },
        storage,
    );
}

const rsContext = { ContextUser: {}, Provider: {} } as never;
const DEFAULT_BACKOFF = { RetryBackoffBaseMs: 60_000, RetryBackoffMaxMs: 3_600_000 };
function ref() {
    return { EntityID: 'E1', RecordID: 'ID-1' } as never;
}

beforeEach(() => {
    behaviour = async () => Outcome.Complete();
    commit.mockClear();
    hydrate.mockClear();
});

describe('PipelineProcessor construction', () => {
    it('refuses an unregistered stage name rather than silently doing nothing', () => {
        expect(() => build({ Stages: ['NoSuchStage'] })).toThrow(/is not registered/);
    });

    it('refuses an empty stage list', () => {
        expect(() => build({ Stages: [] })).toThrow(/at least one stage/);
    });

    it('resolves its stages once, up front', () => {
        expect(build().Stages.map((s) => s.Name)).toEqual(['ProcTestStage']);
    });
});

describe('PipelineProcessor happy path', () => {
    it('hydrates, runs the stage and commits Complete', async () => {
        const result = await build().ProcessRecord(ref(), rsContext);
        expect(hydrate).toHaveBeenCalledWith('Content Item', 'ID-1');
        expect(result.Status).toBe('Succeeded');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Complete', true, undefined);
    });

    it('commits Skipped when a stage genuinely declines a record', async () => {
        behaviour = async () => Outcome.Skipped('nothing to do');
        const result = await build().ProcessRecord(ref(), rsContext);
        expect(result.Status).toBe('Skipped');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Skipped', false, undefined);
    });
});

describe('PipelineProcessor test mode', () => {
    it('withholds the commit entirely', async () => {
        const result = await build({ IsTest: true }).ProcessRecord(ref(), rsContext);
        expect(result.Status).toBe('Succeeded');
        expect(commit).not.toHaveBeenCalled();
    });

    it('still tells the stage it is a test, so it can record more detail', async () => {
        let sawTest: boolean | null = null;
        behaviour = async (_r, context) => {
            sawTest = context.IsTest;
            return Outcome.Complete();
        };
        await build({ IsTest: true }).ProcessRecord(ref(), rsContext);
        expect(sawTest).toBe(true);
    });
});

describe('PipelineProcessor failure finality', () => {
    it('commits Failed for a fatal failure', async () => {
        behaviour = async () => Outcome.Fatal('permanent 404');
        const result = await build().ProcessRecord(ref(), rsContext);
        expect(result.Status).toBe('Failed');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Failed', false, undefined);
    });

    it('leaves a Retry ready, with a wait before its next attempt, instead of committing Failed', async () => {
        behaviour = async () => Outcome.Retry('timeout');
        const result = await build().ProcessRecord(ref(), rsContext);
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', null, false, DEFAULT_BACKOFF);
        expect((result.ResultPayload as { IsTransient: boolean }).IsTransient).toBe(true);
        expect((result.ResultPayload as { Outcome: string }).Outcome).toBe('Retry');
    });

    it("takes the wait from the run configuration's tuning", async () => {
        behaviour = async () => Outcome.Retry('rate limited');
        await build({ Configuration: { Tuning: { RetryBackoffBaseMs: 5_000, RetryBackoffMaxMs: 600_000 } } }).ProcessRecord(ref(), rsContext);
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', null, false, {
            RetryBackoffBaseMs: 5_000,
            RetryBackoffMaxMs: 600_000,
        });
    });

    it('classifies thrown stage errors: transient retries, fatal and a bare Error fail', async () => {
        for (const [error, transient] of [
            [new TransientStageError('socket hang up'), true],
            [new FatalStageError('malformed'), false],
            [new Error('who knows'), false],
        ] as const) {
            commit.mockClear();
            behaviour = async () => {
                throw error;
            };
            const result = await build().ProcessRecord(ref(), rsContext);
            expect(result.Status).toBe('Failed');
            expect((result.ResultPayload as { IsTransient: boolean }).IsTransient).toBe(transient);
            if (transient) {
                expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', null, false, DEFAULT_BACKOFF);
            } else {
                expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Failed', false, undefined);
            }
        }
    });

    it('gives a wait to a failure that keeps the record ready, as a delete that could not finish does', async () => {
        behaviour = async () => Outcome.Fatal('vector store unreachable');
        await build({ Stages: ['ProcTestKeepsReady'] }).ProcessRecord(ref(), rsContext);
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'DeleteStatus', null, false, DEFAULT_BACKOFF);
    });
});

describe('PipelineProcessor stop signal', () => {
    it("hands the run's stop signal to the stage", async () => {
        const controller = new AbortController();
        let stageSignal: AbortSignal | null = null;
        behaviour = async (_r, context) => {
            stageSignal = context.Signal;
            controller.abort(new Error('lease lost'));
            return Outcome.Complete();
        };
        await build().ProcessRecord(ref(), { ...rsContext, Signal: controller.signal });
        expect(stageSignal!.aborted).toBe(true);
    });

    it('commits nothing for a record the run was stopped on, whatever the stage threw', async () => {
        const controller = new AbortController();
        behaviour = async () => {
            controller.abort(new Error('lease lost'));
            throw new Error('aborted mid-request');
        };
        const result = await build().ProcessRecord(ref(), { ...rsContext, Signal: controller.signal });
        expect(commit).not.toHaveBeenCalled();
        expect((result.ResultPayload as { Outcome: string }).Outcome).toBe('Retry');
        expect(result.ErrorMessage).toContain('ProcTestStage stopped: lease lost');
    });

    it('still commits a record the stage completed before the stop', async () => {
        const controller = new AbortController();
        behaviour = async () => {
            controller.abort('shutting down');
            return Outcome.Complete();
        };
        const result = await build().ProcessRecord(ref(), { ...rsContext, Signal: controller.signal });
        expect(result.Status).toBe('Succeeded');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Complete', true, undefined);
    });

    it('starts no record of a batch once stopped, and leaves those records out of the results', async () => {
        const controller = new AbortController();
        controller.abort('cancelled');
        const results = await build({ Stages: ['ProcTestBatchStage'] }).ProcessBatch!(
            [{ EntityID: 'E1', RecordID: 'C1' } as never],
            { ...rsContext, Signal: controller.signal },
        );
        expect(hydrate).not.toHaveBeenCalled();
        expect(results.size).toBe(0);
    });
});

describe('PipelineProcessor chained stages', () => {
    it('runs them in order on ONE working record, with no reload between', async () => {
        const processor = build({ Stages: ['ProcTestStage', 'ProcTestSecond'] });
        await processor.ProcessRecord(ref(), rsContext);
        expect(hydrate).toHaveBeenCalledTimes(1);
        const committedRecord = commit.mock.calls[0]?.[0] as WorkingRecord | undefined;
        expect(committedRecord?.Get('Decorator')).toBe('second ran');
    });

    it('commits against the LAST stage status field', async () => {
        await build({ Stages: ['ProcTestStage', 'ProcTestSecond'] }).ProcessRecord(ref(), rsContext);
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'SegmentationStatus', 'Complete', true, undefined);
    });

    it('stops at the first stage that does not complete', async () => {
        behaviour = async () => Outcome.Fatal('stop here');
        await build({ Stages: ['ProcTestStage', 'ProcTestSecond'] }).ProcessRecord(ref(), rsContext);
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'SegmentationStatus', 'Failed', false, undefined);
    });
});

@RegisterClass(BasePipelineStage, 'ProcTestSourceStage')
class ProcTestSourceStage extends BasePipelineStage {
    public readonly Name = 'ProcTestSourceStage';
    public readonly Entity: WorkingRecordEntity = 'Content Source';
    public readonly StatusField = null;
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return behaviour(record, context);
    }
}

describe('PipelineProcessor Sync mode reconciliation and safeguards', () => {
    const commitChild = vi.fn(async () => ({ RecordID: 'C-1', ColumnsWritten: [], Created: false }));
    const syncStorage = {
        Hydrator: () =>
            ({
                Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Source', 'https://x.test', 'SRC-1')),
            }) as unknown as WorkingRecordHydrator,
        Committer: () => ({ Commit: commit, CommitChild: commitChild }) as unknown as WorkingRecordCommitter,
    };

    function syncContext(liveRows: { ID: string; URL: string; __mj_CreatedAt?: Date }[], markedIDs: string[]) {
        return {
            ContextUser: {},
            Provider: {
                EntityByName: () => ({ ID: 'E-ITEM' }),
                RunView: async () => ({ Success: true, Results: liveRows }),
                GetEntityObject: async () => ({
                    InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                        markedIDs.push(ck.KeyValuePairs[0].Value);
                        return true;
                    },
                    Set: () => {},
                    Save: async () => true,
                }),
            },
        } as never;
    }

    it('fails the source on a zero-yield Sync walk when live items exist', async () => {
        const marked: string[] = [];
        behaviour = async (r) => {
            r.SetExtension('Discover', 'walkStartedAt', new Date('2026-10-15T12:00:00Z'));
            return Outcome.Complete();
        };
        const proc = new PipelineProcessor(
            { Stages: ['ProcTestSourceStage'], IsTest: false, Configuration: { Mode: 'Sync' } },
            syncStorage,
        );
        const result = await proc.ProcessRecord(
            ref(),
            syncContext([{ ID: 'I1', URL: 'https://x.test/a', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') }], marked),
        );
        expect(result.Status).toBe('Failed');
        expect(result.ErrorMessage).toMatch(/0 items/);
        expect(marked).toEqual([]);
    });

    it('fails the source when a Sync walk would remove more than MaxSyncRemovalShare of live items', async () => {
        const marked: string[] = [];
        behaviour = async (r) => {
            r.SetExtension('Discover', 'walkStartedAt', new Date('2026-10-15T12:00:00Z'));
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/a')));
            return Outcome.Complete();
        };
        const proc = new PipelineProcessor(
            { Stages: ['ProcTestSourceStage'], IsTest: false, Configuration: { Mode: 'Sync' } },
            syncStorage,
        );
        // 1 of 3 yielded -> 2 of 3 (66.7%) missing > default 50% MaxSyncRemovalShare
        const result = await proc.ProcessRecord(
            ref(),
            syncContext(
                [
                    { ID: 'I1', URL: 'https://x.test/a', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I2', URL: 'https://x.test/b', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I3', URL: 'https://x.test/c', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                ],
                marked,
            ),
        );
        expect(result.Status).toBe('Failed');
        expect(result.ErrorMessage).toMatch(/MaxSyncRemovalShare/);
        expect(marked).toEqual([]);
    });

    it('marks missing pre-walk items for deletion when within MaxSyncRemovalShare and spares items created after walkStartedAt', async () => {
        const marked: string[] = [];
        behaviour = async (r) => {
            r.SetExtension('Discover', 'walkStartedAt', new Date('2026-10-15T12:00:00Z'));
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/a')));
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/b')));
            return Outcome.Complete();
        };
        const proc = new PipelineProcessor(
            { Stages: ['ProcTestSourceStage'], IsTest: false, Configuration: { Mode: 'Sync' } },
            syncStorage,
        );
        // 2 of 3 pre-walk items yielded -> 1 of 3 (33.3%) missing <= 50%; I4 was created after walkStartedAt so spared.
        const result = await proc.ProcessRecord(
            ref(),
            syncContext(
                [
                    { ID: 'I1', URL: 'https://x.test/a', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I2', URL: 'https://x.test/b', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I3', URL: 'https://x.test/c', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I4', URL: 'https://x.test/d', __mj_CreatedAt: new Date('2026-10-15T13:00:00Z') },
                ],
                marked,
            ),
        );
        expect(result.Status).toBe('Succeeded');
        expect(marked).toEqual(['I3']);
    });
});

@RegisterClass(BasePipelineStage, 'ProcTestBatchStage')
class ProcTestBatchStage extends BasePipelineStage {
    public readonly Name = 'ProcTestBatchStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item Chunk';
    public readonly StatusField = 'EmbeddingStatus';
    public async Run(): Promise<StageOutcome> {
        return Outcome.Complete();
    }
    public override async Finalize(records: readonly WorkingRecord[]) {
        return records.map((r) => ({ Key: r.Identity.Key, Outcome: Outcome.Complete() }));
    }
}

describe('PipelineProcessor — finalizeBatch per-record commit isolation', () => {
    it('isolates a single record commit failure inside finalizeBatch without downgrading already-committed siblings or skipping remaining items', async () => {
        const saves: string[] = [];
        const batchStorage = {
            Hydrator: () =>
                ({
                    Hydrate: async (_entity: WorkingRecordEntity, id: string) =>
                        new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `u/${id}`, id)),
                }) as unknown as WorkingRecordHydrator,
            Committer: () =>
                ({
                    Commit: async (record: WorkingRecord, _statusField: string | null, statusValue: string | null) => {
                        const id = record.Identity.RecordID!;
                        if (id === 'C2' && statusValue === 'Complete') {
                            throw new Error('db down');
                        }
                        saves.push(`${id}=${statusValue}`);
                        return { RecordID: id, ColumnsWritten: [], Created: false };
                    },
                }) as unknown as WorkingRecordCommitter,
        };

        const proc = new PipelineProcessor(
            { Stages: ['ProcTestBatchStage'], IsTest: false, Configuration: {} },
            batchStorage,
        );
        const results = await proc.ProcessBatch!(
            [
                { EntityID: 'E1', RecordID: 'C1' } as never,
                { EntityID: 'E1', RecordID: 'C2' } as never,
                { EntityID: 'E1', RecordID: 'C3' } as never,
            ],
            rsContext,
        );

        expect(results.get('C1')?.Status).toBe('Succeeded');
        expect(results.get('C2')?.Status).toBe('Failed');
        expect(results.get('C2')?.ErrorMessage).toContain('db down');
        expect(results.get('C3')?.Status).toBe('Succeeded');
        expect(saves).toEqual(['C1=Complete', 'C2=Failed', 'C3=Complete']);
    });
});

let isolatedBehaviour: (record: WorkingRecord, context: StageContext) => Promise<StageOutcome> = async () =>
    Outcome.Complete();

@RegisterClass(BasePipelineStage, 'ProcTestIsolatedStage')
class ProcTestIsolatedStage extends BasePipelineStage {
    public readonly Name = 'ProcTestIsolatedStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = null;
    public override get IsolatesRetryState(): boolean {
        return true;
    }
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return isolatedBehaviour(record, context);
    }
}

describe('PipelineProcessor — IsolatesRetryState in mixed stage chains (Finding 133)', () => {
    beforeEach(() => {
        isolatedBehaviour = async () => Outcome.Complete();
    });

    it('persists a normal stage Retry/Fatal even when followed by an IsolatesRetryState stage', async () => {
        behaviour = async () => Outcome.Retry('extract timed out');
        const retryRes = await build({ Stages: ['ProcTestStage', 'ProcTestIsolatedStage'] }).ProcessRecord(ref(), rsContext);
        expect(retryRes.Status).toBe('Failed');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', null, false, DEFAULT_BACKOFF);

        commit.mockClear();
        behaviour = async () => Outcome.Fatal('extract permanent 404');
        const fatalRes = await build({ Stages: ['ProcTestStage', 'ProcTestIsolatedStage'] }).ProcessRecord(ref(), rsContext);
        expect(fatalRes.Status).toBe('Failed');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Failed', false, undefined);
    });

    it('does NOT commit RetryCount/RetryAfter when the IsolatesRetryState stage produces the outcome (whether first or last)', async () => {
        // Isolated stage is last and runs after normal stage succeeds
        isolatedBehaviour = async () => Outcome.Retry('graph budget hit');
        const resLast = await build({ Stages: ['ProcTestStage', 'ProcTestIsolatedStage'] }).ProcessRecord(ref(), rsContext);
        expect(resLast.Status).toBe('Failed');
        expect(commit).not.toHaveBeenCalled();

        // Isolated stage is first and returns Retry
        commit.mockClear();
        isolatedBehaviour = async () => Outcome.Retry('isolated first retry');
        const resFirst = await build({ Stages: ['ProcTestIsolatedStage', 'ProcTestStage'] }).ProcessRecord(ref(), rsContext);
        expect(resFirst.Status).toBe('Failed');
        expect(commit).not.toHaveBeenCalled();
    });

    it('persists normally when an IsolatesRetryState stage succeeds and a following normal stage produces the outcome', async () => {
        isolatedBehaviour = async () => Outcome.Complete();
        behaviour = async () => Outcome.Complete();
        const res = await build({ Stages: ['ProcTestIsolatedStage', 'ProcTestStage'] }).ProcessRecord(ref(), rsContext);
        expect(res.Status).toBe('Succeeded');
        expect(commit).toHaveBeenCalledWith(expect.anything(), 'ExtractionStatus', 'Complete', true, undefined);
    });

    it('Preflight refuses Graph stage on PostgreSQL < 16 with clear message while allowing PG 16+, unknown version, SQL Server, and non-Graph stages (Finding 170)', async () => {
        const graphStage = new (class extends BasePipelineStage {
            public readonly Name = 'Graph';
            public readonly Entity = 'Content Item' as const;
            public readonly StatusColumn = 'ExtractionStatus';
            public async Run() { return Outcome.Complete(); }
        })();
        const prevResolve = BasePipelineStage.Resolve;
        vi.spyOn(BasePipelineStage, 'Resolve').mockImplementation((name: string) => (name === 'Graph' ? graphStage : prevResolve(name)));
        try {
            const graphProc = build({ Stages: ['Graph'] });
            await expect(
                graphProc.Preflight({ ...rsContext, Provider: { PlatformKey: 'postgresql', ServerMajorVersion: 15 } as unknown as RecordProcessorContext['Provider'] }),
            ).rejects.toThrow(/graph building needs PostgreSQL 16 or later/i);
            await expect(
                graphProc.Preflight({ ...rsContext, Provider: { PlatformKey: 'postgresql', ServerMajorVersion: 16 } as unknown as RecordProcessorContext['Provider'] }),
            ).resolves.toBeUndefined();
            await expect(
                graphProc.Preflight({ ...rsContext, Provider: { PlatformKey: 'postgresql', ServerMajorVersion: null } as unknown as RecordProcessorContext['Provider'] }),
            ).resolves.toBeUndefined();
            await expect(
                graphProc.Preflight({ ...rsContext, Provider: { PlatformKey: 'sqlserver' } as unknown as RecordProcessorContext['Provider'] }),
            ).resolves.toBeUndefined();

            const nonGraphProc = build({ Stages: ['ProcTestStage'] });
            await expect(
                nonGraphProc.Preflight({ ...rsContext, Provider: { PlatformKey: 'postgresql', ServerMajorVersion: 14 } as unknown as RecordProcessorContext['Provider'] }),
            ).resolves.toBeUndefined();
        } finally {
            vi.restoreAllMocks();
        }
    });
});

describe('PipelineProcessor — true per-run scope token across multiple records (Findings 137 & 139)', () => {
    it('shares one run scope across all records in run 1 despite per-record budget AbortSignals, and refreshes on run 2 even with the same input Configuration', async () => {
        let modelPowerRank = 10;
        const queryCounts = new Map<string, number>();
        const user = new UserInfo(undefined, { ID: 'u-proc-run', Name: 'ProcRun', Email: 'pr@test.mj' });
        const okRes = (results: unknown[]): RunViewResult => ({
            Success: true,
            Results: results,
            RowCount: results.length,
            TotalRowCount: results.length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
        const provider = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                queryCounts.set(params.EntityName, (queryCounts.get(params.EntityName) ?? 0) + 1);
                if (params.EntityName === 'MJ: AI Prompts') {
                    return okRes([{ ID: 'p-pr', Name: 'Graph Concept Extraction', TemplateID: 't-pr', SelectionStrategy: 'Default', AIModelTypeID: 'type-llm', Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                }
                if (params.EntityName === 'MJ: Template Contents') {
                    return okRes([{ ID: 'tc-pr', TemplateText: 'Extract.', Priority: 1, IsActive: true, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                }
                if (params.EntityName === 'MJ: AI Prompt Models') return okRes([]);
                if (params.EntityName === 'MJ: AI Models') {
                    return okRes([{ ID: 'm-pr', AIModelTypeID: 'type-llm', DriverClass: 'FallbackRunScopeDriver', IsActive: true, PowerRank: modelPowerRank, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                }
                if (params.EntityName === 'MJ: AI Model Vendors') {
                    return okRes([{ ID: 'mv-pr', ModelID: 'm-pr', VendorID: 'v-pr', TypeID: 't-inf', DriverClass: 'FallbackRunScopeDriver', Priority: 1, Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                }
                return okRes([]);
            },
        } as unknown as IMetadataProvider;

        const imgBlock = BuildMediaBlockFromBytes(Uint8Array.from([1, 2, 3, 4]), 'image/png', { FileName: 'pic.png' });
        const makeMediaWorkingRecord = (id: string) => {
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://test.mj/${id}`, id));
            rec.Propose('Title', id);
            rec.Propose('Modality', 'image');
            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `https://test.mj/${id}#0`, `${id}-c0`));
            chunk.Propose('Text', '');
            chunk.Propose('Modality', 'image');
            chunk.SetExtension('Pipeline', 'columns', { Sequence: 0 });
            chunk.SetExtension('Pipeline', 'mediaBlocks', [imgBlock]);
            rec.AddChild(chunk);
            return rec;
        };

        const aiLoadedSpy = vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        const appLoadedSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const appGetSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockReturnValue(undefined);
        const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const prompt = { ID: 'p-pr', Name: 'Graph Concept Extraction', Status: 'Active', TemplateID: null, SelectionStrategy: 'Specific' };
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([prompt as never]);
        vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([{ ID: 'm-pr', Name: 'FallbackModel', DriverClass: 'FallbackRunScopeDriver', ModelVendors: [] } as never]);
        vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'PromptModelsByPromptID', 'get').mockReturnValue(
            new Map([['p-pr', [{ ID: 'pm-pr', PromptID: 'p-pr', ModelID: 'm-pr', Status: 'Active', Priority: 1, ConfigurationID: null, VendorID: null } as never]]]),
        );
        vi.spyOn(AIPromptRunner, 'InspectDriverFileCapabilities').mockReturnValue({
            DriverResolved: true,
            SupportsFiles: true,
            SupportedMimeTypes: ['image/png'],
            MaxFileSize: 0,
            MaxFilesPerRequest: 0,
            HasFileAPI: false,
        });

        class ExposedSynth extends ManagedPromptConceptSynthesizer {
            public EvalSupport(req: Parameters<ManagedPromptConceptSynthesizer['ExtractSection']>[0]) {
                return this.EvaluateMultimodalModelSupport(AIEngine.Instance, prompt as never, req);
            }
        }
        const synth = new ExposedSynth();
        const seenSignals: AbortSignal[] = [];
        const seenScopes: Array<object | null> = [];
        const fingerprints: string[] = [];

        try {
            behaviour = async (rec, ctx) => {
                seenSignals.push(ctx.Signal);
                seenScopes.push(ResolvePipelineRunScope(ctx.Signal, ctx.Configuration));
                fingerprints.push(
                    await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, ctx, (b) => b),
                );
                // 1. GraphStageSectionLoader fallback warning (AIEngine.Loaded === false)
                aiLoadedSpy.mockReturnValue(false);
                await LoadChunksForGraphRecord(rec, 'src-1', [], { Name: null, ID: null }, null, ctx);
                // 2. Direct ContentMediaLoader fallback warning (no configured limits)
                await new ContentMediaLoader().LoadForWorkingRecord(rec.Children[0], ctx);
                // 3. ManagedPromptConceptSynthesizer driver fallback warning (passes only Signal, just like GraphStage.ts!)
                aiLoadedSpy.mockReturnValue(true);
                synth.EvalSupport({
                    GraphID: '00000000-0000-0000-0000-000000000001',
                    OverlayConfig: FinalizeGraphOverlayConfig({ Enabled: true, GraphID: '00000000-0000-0000-0000-000000000001', GroundingMode: 'none' }, { GraphType: null, AuthorityTiers: [] }),
                    Section: {
                        SectionID: `${rec.Identity.RecordID}-sec`,
                        ContentItemID: rec.Identity.RecordID ?? 'item',
                        ContentSourceID: 'src-1',
                        Text: '',
                        Hints: { Title: 'T', HeadingPath: null, Tags: [], URL: null, FileType: 'png', AuthorityTier: null },
                        ContentHash: 'h',
                        Sequence: 0,
                        Modality: 'image',
                        MediaBlocks: [imgBlock],
                    },
                    ExistingConcepts: [],
                    ConceptTypes: [],
                    GroundingTargets: [],
                    EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES,
                    AuthorityTiers: [],
                    ContextUser: user,
                    Provider: provider,
                    Signal: ctx.Signal,
                    ReportProgress: () => {},
                });
                return Outcome.Complete();
            };

            const runStorage = {
                Hydrator: () => ({ Hydrate: async (_e: WorkingRecordEntity, id: string) => makeMediaWorkingRecord(id) }) as unknown as WorkingRecordHydrator,
                Committer: () => ({ Commit: commit, CommitChild: vi.fn(async () => ({ RecordID: 'C-1', ColumnsWritten: [], Created: false })) }) as unknown as WorkingRecordCommitter,
            };
            const procContext = { ContextUser: user, Provider: provider } as unknown as RecordProcessorContext;
            const sharedInputConfig: Record<string, unknown> = { GraphOverlay: { Enabled: true } };

            const countLogsContaining = (needle: string) =>
                consoleSpy.mock.calls.filter((args) => args.some((a) => typeof a === 'string' && a.includes(needle))).length;

            // Run 1: process 2 separate records through ONE PipelineProcessor instance.
            const run1 = new PipelineProcessor({ Stages: ['ProcTestStage'], IsTest: false, Configuration: sharedInputConfig }, runStorage);
            expect((await run1.ProcessRecord({ EntityID: 'E1', RecordID: 'R1' } as never, procContext)).Status).toBe('Succeeded');
            expect((await run1.ProcessRecord({ EntityID: 'E1', RecordID: 'R2' } as never, procContext)).Status).toBe('Succeeded');

            // PipelineProcessor creates a distinct per-record budget AbortSignal, yet resolves ONE shared run scope!
            expect(seenSignals[0]).not.toBe(seenSignals[1]);
            expect(seenScopes[0]).not.toBeNull();
            expect(seenScopes[0]).toBe(seenScopes[1]);
            expect(fingerprints[0]).toBe(fingerprints[1]);
            // Finding 137: Active AI Models & AI Model Vendors queried ONCE across both records in Run 1.
            expect(queryCounts.get('MJ: AI Models')).toBe(1);
            expect(queryCounts.get('MJ: AI Model Vendors')).toBe(1);
            // Findings 139 & 195: One shared fallback media-limit notice across GraphStageSectionLoader,
            // ContentMediaLoader, and ManagedPromptConceptSynthesizer per run scope (1 total in Run 1, 2 total after Run 2).
            const countAllFallbackNotices = () =>
                countLogsContaining('[GraphStageSectionLoader] Driver and canon.media.* limits unavailable') +
                countLogsContaining('[ContentMediaLoader] Driver/configured media limits unavailable') +
                countLogsContaining('FallbackRunScopeDriver');
            expect(countAllFallbackNotices()).toBe(1);

            // Mutate underlying model row, then execute Run 2 (new PipelineProcessor passing the SAME sharedInputConfig object!).
            modelPowerRank = 99;
            const run2 = new PipelineProcessor({ Stages: ['ProcTestStage'], IsTest: false, Configuration: sharedInputConfig }, runStorage);
            expect((await run2.ProcessRecord({ EntityID: 'E1', RecordID: 'R3' } as never, procContext)).Status).toBe('Succeeded');
            expect((await run2.ProcessRecord({ EntityID: 'E1', RecordID: 'R4' } as never, procContext)).Status).toBe('Succeeded');

            expect(seenScopes[2]).not.toBe(seenScopes[0]);
            expect(seenScopes[2]).toBe(seenScopes[3]);
            expect(fingerprints[2]).not.toBe(fingerprints[0]);
            expect(fingerprints[3]).toBe(fingerprints[2]);
            // Finding 137: Refreshed ONCE on Run 2 (total = 2 across 4 records in 2 runs).
            expect(queryCounts.get('MJ: AI Models')).toBe(2);
            expect(queryCounts.get('MJ: AI Model Vendors')).toBe(2);
            // Findings 139 & 195: Logged again ONCE on Run 2 (total = 2 across 4 records in 2 runs).
            expect(countAllFallbackNotices()).toBe(2);
        } finally {
            aiLoadedSpy.mockRestore();
            appLoadedSpy.mockRestore();
            appGetSpy.mockRestore();
            consoleSpy.mockRestore();
            vi.restoreAllMocks();
        }
    });
});

@RegisterClass(BasePipelineStage, 'ProcTestSegmentStage')
class ProcTestSegmentStage extends BasePipelineStage {
    public readonly Name = 'ProcTestSegmentStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'SegmentationStatus';
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        return behaviour(record, context);
    }
}

describe('PipelineProcessor — lease loss and concurrent owner fencing in persistChildren and sweepOrphans', () => {
    it('prevents a lost-lease worker from sweeping a new owner live chunks after lease reassignment mid-commit', async () => {
        const chunks = new Map<string, { ID: string; DeleteStatus: string | null; __mj_CreatedAt?: Date }>();
        const parentSaves: Array<{ worker: string; status: string | null }> = [];
        let activeWorker = 'w1';
        let w1ChunksCommitted = 0;

        const w1Controller = new AbortController();
        const w2Controller = new AbortController();
        let releaseW1BeforeSweep!: () => void;
        const w1PauseBeforeSweep = new Promise<void>((resolve) => {
            releaseW1BeforeSweep = resolve;
        });

        let w2ReadyToCommitSecond!: () => void;
        const w2PauseAfterFirstChunk = new Promise<void>((resolve) => {
            w2ReadyToCommitSecond = resolve;
        });

        let w1ReachedPause!: () => void;
        const w1Paused = new Promise<void>((resolve) => {
            w1ReachedPause = resolve;
        });

        let w2CommittedFirst!: () => void;
        const w2FirstDone = new Promise<void>((resolve) => {
            w2CommittedFirst = resolve;
        });

        const makeChunk = (id: string) => new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `https://x.test/item#${id}`));

        behaviour = async (rec, ctx) => {
            const tag = ctx.Configuration.WorkerTag as string;
            rec.AddChild(makeChunk(`${tag}-a`));
            rec.AddChild(makeChunk(`${tag}-b`));
            return Outcome.Complete();
        };

        let chunkTick = 1_000;
        const makeStorageFor = (workerTag: string) => ({
            Hydrator: () =>
                ({
                    Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/item', 'ITEM-1')),
                }) as unknown as WorkingRecordHydrator,
            Committer: () =>
                ({
                    Commit: async (_rec: WorkingRecord, _field: string | null, status: string | null) => {
                        parentSaves.push({ worker: workerTag, status });
                        return { RecordID: 'ITEM-1', ColumnsWritten: ['SegmentationStatus'], Created: false };
                    },
                    CommitChild: async (child: WorkingRecord) => {
                        const id = child.Identity.EphemeralID.split('#')[1];
                        child.Identity.RecordID = id;
                        chunks.set(id, { ID: id, DeleteStatus: null, __mj_CreatedAt: new Date(chunkTick++) });
                        if (workerTag === 'w1') {
                            w1ChunksCommitted++;
                            if (w1ChunksCommitted === 2) {
                                w1ReachedPause();
                                await w1PauseBeforeSweep;
                            }
                        } else if (workerTag === 'w2' && id === 'w2-a') {
                            w2CommittedFirst();
                            await w2PauseAfterFirstChunk;
                        }
                        return { RecordID: id, ColumnsWritten: ['Text'], Created: true };
                    },
                }) as unknown as WorkingRecordCommitter,
        });

        const provider = {
            EntityByName: () => ({ ID: 'E-CHUNK' }),
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    return {
                        Success: true,
                        Results: [...chunks.values()].filter((c) => c.DeleteStatus === null).map((c) => ({ ...c })),
                    };
                }
                return { Success: true, Results: [] };
            },
            GetEntityObject: async () => {
                let loadedId = '';
                const obj = {
                    DeleteStatus: null as string | null,
                    InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                        loadedId = ck.KeyValuePairs[0].Value;
                        return chunks.has(loadedId);
                    },
                    Save: async () => {
                        const row = chunks.get(loadedId);
                        if (row) {
                            row.DeleteStatus = obj.DeleteStatus;
                        }
                        return true;
                    },
                };
                return obj;
            },
        };

        const procW1 = new PipelineProcessor({ Stages: ['ProcTestSegmentStage'], IsTest: false, Configuration: { WorkerTag: 'w1' } }, makeStorageFor('w1'));
        const procW2 = new PipelineProcessor({ Stages: ['ProcTestSegmentStage'], IsTest: false, Configuration: { WorkerTag: 'w2' } }, makeStorageFor('w2'));

        // W1 starts and commits both c1a and c1b, then pauses right before sweepOrphans.
        const w1Promise = procW1.ProcessRecord(
            { EntityID: 'E1', RecordID: 'ITEM-1', DeliveryID: 'del-w1' },
            { Provider: provider as never, ContextUser: {} as never, DeliveryID: 'del-w1', Signal: w1Controller.signal },
        );
        await w1Paused;

        // Lease reassigned to W2 -> W1's signal aborts; W2 commits its first chunk c2a.
        activeWorker = 'w2';
        w1Controller.abort('LeaseLost');
        const w2Promise = procW2.ProcessRecord(
            { EntityID: 'E1', RecordID: 'ITEM-1', DeliveryID: 'del-w2' },
            { Provider: provider as never, ContextUser: {} as never, DeliveryID: 'del-w2', Signal: w2Controller.signal },
        );
        await w2FirstDone;

        // Resume W1 while W2 holds c2a live: W1 must NOT sweep c2a or commit parent.
        releaseW1BeforeSweep();
        const w1Result = await w1Promise;
        expect(w1Result.Status).toBe('Failed');
        expect(chunks.get('w2-a')?.DeleteStatus).toBeNull();

        // Resume W2 to commit c2b, sweep W1's superseded chunks, and complete the parent item.
        w2ReadyToCommitSecond();
        const w2Result = await w2Promise;
        expect(w2Result.Status).toBe('Succeeded');
        expect(activeWorker).toBe('w2');

        // Completed item must retain W2's complete live chunk set (both w2-a and w2-b live).
        expect(chunks.get('w2-a')?.DeleteStatus).toBeNull();
        expect(chunks.get('w2-b')?.DeleteStatus).toBeNull();
        expect(chunks.get('w1-a')?.DeleteStatus).toBe('Pending');
        expect(chunks.get('w1-b')?.DeleteStatus).toBe('Pending');
        expect(parentSaves).toEqual([{ worker: 'w2', status: 'Complete' }]);
    });

    it('halts remaining child commits and Sync orphan deletion when lease is lost mid-persistChildren', async () => {
        const controller = new AbortController();
        const committedChildren: string[] = [];
        const markedForDelete: string[] = [];

        behaviour = async (r) => {
            r.SetExtension('Discover', 'walkStartedAt', new Date('2026-10-15T12:00:00Z'));
            r.SetExtension('Discover', 'removed', ['https://x.test/removed']);
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/a')));
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/b')));
            r.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/c')));
            return Outcome.Complete();
        };

        const midAbortStorage = {
            Hydrator: () =>
                ({
                    Hydrate: async () => new WorkingRecord(new WorkingRecordIdentity('Content Source', 'https://x.test', 'SRC-1')),
                }) as unknown as WorkingRecordHydrator,
            Committer: () =>
                ({
                    Commit: commit,
                    CommitChild: async (child: WorkingRecord) => {
                        committedChildren.push(child.Identity.EphemeralID);
                        if (committedChildren.length === 1) {
                            controller.abort('LeaseLost');
                        }
                        return { RecordID: `ID-${committedChildren.length}`, ColumnsWritten: ['URL'], Created: true };
                    },
                }) as unknown as WorkingRecordCommitter,
        };

        const provider = {
            EntityByName: () => ({ ID: 'E-ITEM' }),
            RunView: async () => ({
                Success: true,
                Results: [
                    { ID: 'I1', URL: 'https://x.test/a', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I2', URL: 'https://x.test/b', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I3', URL: 'https://x.test/c', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                    { ID: 'I4', URL: 'https://x.test/orphan', __mj_CreatedAt: new Date('2026-10-15T10:00:00Z') },
                ],
            }),
            GetEntityObject: async () => ({
                InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                    markedForDelete.push(ck.KeyValuePairs[0].Value);
                    return true;
                },
                Save: async () => true,
            }),
        };

        const proc = new PipelineProcessor(
            { Stages: ['ProcTestSourceStage'], IsTest: false, Configuration: { Mode: 'Sync' } },
            midAbortStorage,
        );
        const result = await proc.ProcessRecord(
            { EntityID: 'E1', RecordID: 'SRC-1', DeliveryID: 'del-sync' },
            { Provider: provider as never, ContextUser: {} as never, DeliveryID: 'del-sync', Signal: controller.signal },
        );

        expect(result.Status).toBe('Failed');
        expect(committedChildren).toEqual(['https://x.test/a']);
        expect(markedForDelete).toEqual([]);
        expect(commit).not.toHaveBeenCalled();
    });

    it('fences supersededChunks against concurrent newer chunks, whatever the parent row version', async () => {
        const marked: string[] = [];
        const liveChunks = [
            { ID: 'OLD-1', __mj_CreatedAt: new Date('2026-10-15T10:00:00.000Z') },
            { ID: 'W1-1', __mj_CreatedAt: new Date('2026-10-15T12:00:00.000Z') },
            { ID: 'W2-NEWER', __mj_CreatedAt: new Date('2026-10-15T12:00:01.000Z') },
        ];
        let parentUpdatedAt = new Date('2026-10-15T11:00:00.000Z');

        behaviour = async (rec) => {
            rec.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://x.test/item#0')));
            return Outcome.Complete();
        };

        const makeEnv = (hydratedUpdatedAt: Date) => ({
            storage: {
                Hydrator: () =>
                    ({
                        Hydrate: async () => {
                            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/item', 'ITEM-FENCE'));
                            rec.SetExtension('Pipeline', 'hydratedUpdatedAt', hydratedUpdatedAt.getTime());
                            return rec;
                        },
                    }) as unknown as WorkingRecordHydrator,
                Committer: () =>
                    ({
                        Commit: async () => ({ RecordID: 'ITEM-FENCE', ColumnsWritten: ['SegmentationStatus'], Created: false }),
                        CommitChild: async (child: WorkingRecord) => {
                            child.Identity.RecordID = 'W1-1';
                            return { RecordID: 'W1-1', ColumnsWritten: ['Text'], Created: true };
                        },
                    }) as unknown as WorkingRecordCommitter,
            },
            provider: {
                EntityByName: () => ({ ID: 'E-CHUNK' }),
                RunView: async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Content Items') {
                        return { Success: true, Results: [{ ID: 'ITEM-FENCE', __mj_UpdatedAt: parentUpdatedAt }] };
                    }
                    return { Success: true, Results: liveChunks };
                },
                GetEntityObject: async () => ({
                    DeleteStatus: null as string | null,
                    InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => {
                        marked.push(ck.KeyValuePairs[0].Value);
                        return true;
                    },
                    Save: async () => true,
                }),
            },
        });

        // 1. Parent row still matches hydratedUpdatedAt: OLD-1 is swept, W2-NEWER is spared by timestamp fence.
        const env1 = makeEnv(new Date('2026-10-15T11:00:00.000Z'));
        const proc1 = new PipelineProcessor({ Stages: ['ProcTestSegmentStage'], IsTest: false, Configuration: {} }, env1.storage);
        await proc1.ProcessRecord(ref(), { Provider: env1.provider as never, ContextUser: {} as never });
        expect(marked).toEqual(['OLD-1']);

        // 2. The parent row was updated since hydration: the replaced chunk is still swept, the newer one still spared.
        marked.length = 0;
        parentUpdatedAt = new Date('2026-10-15T12:05:00.000Z');
        const env2 = makeEnv(new Date('2026-10-15T11:00:00.000Z'));
        const proc2 = new PipelineProcessor({ Stages: ['ProcTestSegmentStage'], IsTest: false, Configuration: {} }, env2.storage);
        await proc2.ProcessRecord(ref(), { Provider: env2.provider as never, ContextUser: {} as never });
        expect(marked).toEqual(['OLD-1']);
    });
});
