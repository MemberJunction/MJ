import { describe, expect, it } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    TransactionVariable,
} from '../index';

class DeferredSubmitTransactionGroup extends TransactionGroupBase {
    public OnHandleSubmitStarted: (() => void) | null = null;
    public ReleaseHandleSubmit: (() => void) | null = null;
    public ExecutedCount = 0;

    protected override async HandleSubmit(): Promise<TransactionResult[]> {
        this.ExecutedCount = this.PendingTransactions.length;
        this.OnHandleSubmitStarted?.();
        if (this.ReleaseHandleSubmit) {
            await new Promise<void>(resolve => {
                const prev = this.ReleaseHandleSubmit;
                this.ReleaseHandleSubmit = () => {
                    prev?.();
                    resolve();
                };
            });
        }
        return this.PendingTransactions.map(item => new TransactionResult(item, { ID: 'ok' }, true));
    }
}

function makeDummyEntity(name: string): BaseEntity {
    const info = new EntityInfo({
        ID: `entity-${name}`,
        Name: name,
        SchemaName: 'dbo',
        BaseTable: name,
        BaseView: `vw${name}`,
        Fields: [{ ID: `f-${name}`, EntityID: `entity-${name}`, Sequence: 1, Name: 'ID', Entity: name, Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
    return new BaseEntity(info);
}

function makeItem(entity: BaseEntity): TransactionItem {
    return new TransactionItem(entity, 'Create', 'INSERT', null, {}, async () => {});
}

describe('TransactionGroupBase status enrollment guards', () => {
    it('rejects AddTransaction, AddVariable, RegisterPreprocessing, and RegisterInTransactionAfterSave while In Progress and after Complete', async () => {
        const group = new DeferredSubmitTransactionGroup();
        const e1 = makeDummyEntity('Alpha');
        const e2 = makeDummyEntity('Beta');

        group.AddTransaction(makeItem(e1));

        let releaseSubmit!: () => void;
        let inHandleSubmit!: () => void;
        const reachedHandleSubmit = new Promise<void>(resolve => {
            inHandleSubmit = resolve;
        });

        group.OnHandleSubmitStarted = () => inHandleSubmit();
        group.ReleaseHandleSubmit = () => {};
        const submitPromise = group.Submit();
        await reachedHandleSubmit;

        expect(group.Status).toBe('In Progress');
        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/In Progress/i);
        expect(() => group.AddVariable(new TransactionVariable('v1', e2, 'ID', 'Define'))).toThrow(/In Progress/i);
        expect(() => group.RegisterPreprocessing(e2)).toThrow(/In Progress/i);
        expect(() => group.RegisterInTransactionAfterSave(e2, async () => {})).toThrow(/In Progress/i);

        releaseSubmit = group.ReleaseHandleSubmit!;
        releaseSubmit();
        const ok = await submitPromise;
        expect(ok).toBe(true);
        expect(group.Status).toBe('Complete');
        expect(group.ExecutedCount).toBe(1);

        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/Complete/i);
        expect(() => group.AddVariable(new TransactionVariable('v2', e2, 'ID', 'Define'))).toThrow(/Complete/i);
        expect(() => group.RegisterPreprocessing(e2)).toThrow(/Complete/i);
        expect(() => group.RegisterInTransactionAfterSave(e2, async () => {})).toThrow(/Complete/i);
    });

    it('still allows an entity registered for preprocessing before Submit() to finish adding its transaction during waitForPreprocessing', async () => {
        const group = new DeferredSubmitTransactionGroup();
        const e1 = makeDummyEntity('PreRegistered');
        const e2 = makeDummyEntity('Unregistered');

        group.RegisterPreprocessing(e1);
        const submitPromise = group.Submit();

        // Unregistered entity must be rejected even while waiting for preprocessing
        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/In Progress/i);

        // Pre-registered entity completes preprocessing and enqueues before policy/submit phases
        group.AddTransaction(makeItem(e1));
        e1.RaiseReadyForTransaction();

        const ok = await submitPromise;
        expect(ok).toBe(true);
        expect(group.ExecutedCount).toBe(1);
    });
});
