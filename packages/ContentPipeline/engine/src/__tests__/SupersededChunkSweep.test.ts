import { describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
    BasePipelineStage, Outcome, StageOutcome, WorkingRecord, WorkingRecordEntity, WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { PipelineProcessor } from '../PipelineProcessor.js';
import type { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';
import type { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';

@RegisterClass(BasePipelineStage, 'SweepTestSegmentStage')
class SweepTestSegmentStage extends BasePipelineStage {
    public readonly Name = 'SweepTestSegmentStage';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'SegmentationStatus';
    public async Run(record: WorkingRecord): Promise<StageOutcome> {
        record.AddChild(new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://x.test/item#0')));
        return Outcome.Complete();
    }
}

interface Chunk { ID: string; DeleteStatus: string | null; __mj_CreatedAt: Date }

/** One item, its chunks and a clock; every write moves the clock and the row's timestamp. */
function environment(onChunkCommit?: (item: { UpdatedAt: Date }, tick: () => Date) => void | Promise<void>, holdFirstHydration = false) {
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let hydrated!: () => void;
    const secondHydrated = new Promise<void>((r) => { hydrated = r; });
    let hydrations = 0;
    let clock = 1_000;
    const tick = (): Date => new Date((clock += 10));
    const item = { UpdatedAt: tick() };
    const chunks: Chunk[] = [{ ID: 'OLD', DeleteStatus: null, __mj_CreatedAt: tick() }];
    let next = 0;
    const storage = {
        Hydrator: () => ({
            Hydrate: async () => {
                const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/item', 'ITEM-1'));
                rec.SetExtension('Pipeline', 'hydratedUpdatedAt', item.UpdatedAt.getTime());
                if (++hydrations === 1 && holdFirstHydration) { hydrated(); await released; }
                return rec;
            },
        }) as unknown as WorkingRecordHydrator,
        Committer: () => ({
            Commit: async () => { item.UpdatedAt = tick(); return { RecordID: 'ITEM-1', ColumnsWritten: ['SegmentationStatus'], Created: false }; },
            CommitChild: async (child: WorkingRecord) => {
                const ID = `NEW-${++next}`;
                child.Identity.RecordID = ID;
                chunks.push({ ID, DeleteStatus: null, __mj_CreatedAt: tick() });
                await onChunkCommit?.(item, tick);
                return { RecordID: ID, ColumnsWritten: ['Text'], Created: true };
            },
        }) as unknown as WorkingRecordCommitter,
    };
    const provider = {
        EntityByName: () => ({ ID: 'E' }),
        RunView: async (p: { EntityName: string }) => p.EntityName === 'MJ: Content Items'
            ? { Success: true, Results: [{ ID: 'ITEM-1', __mj_UpdatedAt: item.UpdatedAt }] }
            : { Success: true, Results: chunks.filter((c) => c.DeleteStatus === null).map((c) => ({ ...c })) },
        GetEntityObject: async () => {
            let id = '';
            const row = {
                DeleteStatus: null as string | null,
                InnerLoad: async (ck: { KeyValuePairs: { Value: string }[] }) => { id = ck.KeyValuePairs[0].Value; return true; },
                Save: async () => { const c = chunks.find((x) => x.ID === id); if (c) c.DeleteStatus = row.DeleteStatus; return true; },
            };
            return row;
        },
    };
    const live = (): string[] => chunks.filter((c) => c.DeleteStatus === null).map((c) => c.ID);
    const processor = new PipelineProcessor({ Stages: ['SweepTestSegmentStage'], IsTest: false, Configuration: {} }, storage);
    return { processor, context: { Provider: provider as never, ContextUser: {} as never }, live, release, secondHydrated };
}

describe('superseded chunk sweep', () => {
    it('one delivery leaves only its own chunk live', async () => {
        const e = environment();
        await e.processor.ProcessRecord({ EntityID: 'E', RecordID: 'ITEM-1', DeliveryID: 'd1' }, e.context);
        expect(e.live()).toEqual(['NEW-1']);
    });

    it('two workers of one item that both hydrated before either finished leave only one chunk set live', async () => {
        const e = environment(undefined, true);
        const deliver = (DeliveryID: string) => e.processor.ProcessRecord({ EntityID: 'E', RecordID: 'ITEM-1', DeliveryID }, e.context);
        const second = deliver('d2');
        await e.secondHydrated;
        await deliver('d1');
        e.release();
        await second;
        expect(e.live()).toEqual(['NEW-2']);
    });

    it('an unrelated edit of the item during the run does not keep the replaced chunk live', async () => {
        const e = environment((item, tick) => { item.UpdatedAt = tick(); });
        const r = await e.processor.ProcessRecord({ EntityID: 'E', RecordID: 'ITEM-1' }, e.context);
        expect(r.Status).toBe('Succeeded');
        expect(e.live()).toEqual(['NEW-1']);
    });

    it('a worker that loses its lease withdraws its own chunk, also one created after the new owner\'s first chunk', async () => {
        const lostLease = new AbortController();
        const chunkDone: Array<() => void> = [];
        const commits = [0, 1].map(() => new Promise<void>((resolve) => chunkDone.push(resolve)));
        let commit = 0;
        // Both workers wait right after their chunk is stored; the lost worker's chunk is stored second.
        const e = environment(() => commits[commit++]);
        const deliver = (DeliveryID: string, Signal?: AbortSignal) =>
            e.processor.ProcessRecord({ EntityID: 'E', RecordID: 'ITEM-1', DeliveryID }, { ...e.context, DeliveryID, Signal });
        const owner = deliver('owner');
        const lost = deliver('lost', lostLease.signal);
        await vi.waitFor(() => expect(e.live()).toEqual(['OLD', 'NEW-1', 'NEW-2']));
        lostLease.abort('LeaseLost');
        chunkDone[0]();
        expect((await owner).Status).toBe('Succeeded');
        chunkDone[1]();
        expect((await lost).Status).toBe('Failed');
        expect(e.live()).toEqual(['NEW-1']);
    });
});
