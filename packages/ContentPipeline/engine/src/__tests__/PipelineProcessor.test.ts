import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage,
    FatalStageError,
    Outcome,
    StageContext,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { PipelineProcessor, PipelineProcessorConfig } from '../PipelineProcessor.js';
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
