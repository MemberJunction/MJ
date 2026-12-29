import { describe, it, expect } from 'vitest';
import type {
    BindingValidationIssue, DatabasePublishOptions, ITransportConsumer, ITransportDriver, ITransportOperator,
    PublishResult, SubscriptionBinding, TopicBinding, WorkJson, WorkMessage,
} from '@memberjunction/work-queue-core';
import { ResolveTopic } from '@memberjunction/work-queue-base';
import type { TopicRow, TransportRow } from '@memberjunction/work-queue-base';
import {
    SUBSCRIPTION_ROW_FIXTURE as SUBSCRIPTION_ROW, TOPIC_ROW_FIXTURE as TOPIC_ROW, TRANSPORT_ROW_FIXTURE as TRANSPORT_ROW,
} from '@memberjunction/work-queue-base/testing';
import { WorkQueuePublishCoordinator } from '../publish/WorkQueuePublishCoordinator';
import type { LedgerOperations, PublishCoordinatorDeps } from '../publish/WorkQueuePublishCoordinator';
import { DeduplicationLedger } from '../dedup/DeduplicationLedger';
import type { LedgerReservation } from '../dedup/DeduplicationLedger';
import { Accepted, Rejected } from '../publish/publishResults';
import { DATABASE_TRANSPORT_CAPABILITIES } from '../transports/database/databaseCapabilities';
import { DatabaseTransportDriver, IsDatabaseTransportPublishOptions } from '../transports/database/DatabaseTransportDriver';
import type { WorkQueueSqlExecutor, WorkQueueTransactionalExecutor } from '../sql/WorkQueueSqlExecutor';
import { RecordingExecutor, RecordingLogger, TEST_USER, TestDeps } from './fakes';

class FakeDriver implements ITransportDriver {
    public readonly Name = 'Fake';
    public readonly Capabilities = DATABASE_TRANSPORT_CAPABILITIES;
    public readonly Calls: { Messages: WorkMessage[]; Options?: DatabasePublishOptions }[] = [];
    public readonly LockCalls: { Keys: (string | undefined)[]; Executor: WorkQueueTransactionalExecutor }[] = [];
    public readonly Timeline: string[] = [];
    public NextResults: PublishResult[] | Error | null = null;

    /** Satisfies PublishOrderLocker, like the Database driver. */
    public async AcquirePublishOrderLocks(_topic: TopicBinding, messages: WorkMessage[], _subscriptions: SubscriptionBinding[],
                                          executor: WorkQueueTransactionalExecutor): Promise<void> {
        this.LockCalls.push({ Keys: messages.map(m => m.PartitionKey), Executor: executor });
        this.Timeline.push(`lock:${messages.map(m => m.PartitionKey ?? '').join(',')}`);
    }

    public async Publish(_topic: TopicBinding, messages: WorkMessage[], _subscriptions: SubscriptionBinding[], opts?: DatabasePublishOptions): Promise<PublishResult[]> {
        this.Calls.push({ Messages: messages, Options: opts });
        this.Timeline.push('publish');
        const next = this.NextResults;
        this.NextResults = null;
        if (next instanceof Error) {
            throw next;
        }
        return next ?? messages.map(m => Accepted(m.MessageID));
    }
    public OpenConsumer<TPayload extends WorkJson>(): ITransportConsumer<TPayload> { throw new Error('not used'); }
    public Operator(): ITransportOperator { throw new Error('not used'); }
    public async ValidateBindings(): Promise<BindingValidationIssue[]> { return []; }
}

class FakeLedger implements LedgerOperations {
    public readonly Events: string[] = [];
    public readonly Owners = new Map<string, string>();
    /** Keys another publish has Reserved but not Confirmed (F1). */
    public readonly PendingOwners = new Map<string, string>();
    public ConfirmResult = true;
    public Timeline: string[] | null = null;

    public async Reserve(_topicID: string, key: string, messageID: string): Promise<LedgerReservation> {
        this.Events.push(`reserve:${key}`);
        this.Timeline?.push(`reserve:${key}`);
        const pending = this.PendingOwners.get(key);
        if (pending && pending !== messageID) {
            return { Kind: 'Pending', OwnerMessageID: pending };
        }
        const owner = this.Owners.get(key);
        if (owner && owner !== messageID) {
            return { Kind: 'Duplicate', OwnerMessageID: owner };
        }
        this.PendingOwners.set(key, messageID);
        return { Kind: 'Reserved' };
    }
    public async FindConfirmedOwner(_topicID: string, key: string): Promise<string | null> {
        return this.Owners.get(key) ?? null;
    }
    public async Confirm(_topicID: string, key: string, messageID: string): Promise<boolean> {
        this.Events.push(`confirm:${key}`);
        this.Timeline?.push(`confirm:${key}`);
        if (this.ConfirmResult) {
            this.PendingOwners.delete(key);
            this.Owners.set(key, messageID);
        }
        return this.ConfirmResult;
    }
    public async Release(_topicID: string, key: string): Promise<boolean> {
        this.Events.push(`release:${key}`);
        this.Timeline?.push(`release:${key}`);
        return this.PendingOwners.delete(key);
    }
}

class CapturingLogger extends RecordingLogger {
    public readonly Warnings: { Message: string; Data?: Record<string, WorkJson> }[] = [];
    public override Warn(message: string, data?: Record<string, WorkJson>): void {
        super.Warn(message);
        this.Warnings.push({ Message: message, Data: data });
    }
}

const AWS_TRANSPORT = { ...TRANSPORT_ROW, ID: 'A0000000-0000-0000-0000-000000000001', Name: 'AWS-dev', DriverClass: 'AWS' };

function Setup(topicOverrides: Partial<TopicRow> = {}, transport: TransportRow = TRANSPORT_ROW) {
    const executor = new RecordingExecutor();
    const driver = new FakeDriver();
    const ledger = new FakeLedger();
    ledger.Timeline = driver.Timeline;
    const log = new CapturingLogger();
    const notified: string[] = [];
    const ledgerExecutors: WorkQueueSqlExecutor[] = [];
    let id = 0;
    const topic = { ...TOPIC_ROW, TransportID: transport.ID, ...topicOverrides };
    const snapshot = { Transports: [TRANSPORT_ROW, AWS_TRANSPORT], Topics: [topic], Subscriptions: [{ ...SUBSCRIPTION_ROW, PartitionMode: 'None' as const }] };
    const deps: PublishCoordinatorDeps = {
        ResolveTopic: name => ResolveTopic(snapshot, name),
        GetDriver: async () => driver,
        Executor: executor,
        CreateLedger: ledgerExecutor => { ledgerExecutors.push(ledgerExecutor); return ledger; },
        NewID: () => `00000000-0000-0000-0000-00000000000${++id}`,
        Now: () => new Date('2026-01-01T00:00:00Z'),
        NotifyPublished: name => notified.push(name),
        Log: log,
    };
    return { coordinator: new WorkQueuePublishCoordinator(deps), driver, ledger, executor, notified, ledgerExecutors, log };
}

const INTERNAL = { UserID: 'U1', External: false, CallerExecutor: null };

describe('WorkQueuePublishCoordinator topic rejections', () => {
    it('rejects every request for an unknown topic', async () => {
        const { coordinator } = Setup();
        const results = await coordinator.Publish('missing', [{}, {}], INTERNAL);
        expect(results.map(r => r.Error?.Code)).toEqual(['TopicNotFound', 'TopicNotFound']);
    });

    it('rejects disabled topics', async () => {
        const { coordinator } = Setup({ Status: 'Disabled' });
        expect((await coordinator.Publish('import.ready', [{}], INTERNAL))[0].Error?.Code).toBe('TopicDisabled');
    });

    it('rejects external publishes to topics that do not allow them', async () => {
        const { coordinator } = Setup();
        const external = await coordinator.Publish('import.ready', [{}], { ...INTERNAL, External: true });
        expect(external[0].Error?.Code).toBe('TopicNotExternallyPublishable');
        const internal = await coordinator.Publish('import.ready', [{}], INTERNAL);
        expect(internal[0].Status).toBe('Accepted');
    });

    it('rejects cloud topics that have no imported binding, as retryable', async () => {
        const { coordinator } = Setup({}, AWS_TRANSPORT);
        const [result] = await coordinator.Publish('import.ready', [{}], INTERNAL);
        expect(result.Error).toMatchObject({ Code: 'TopicUnbound', Retryable: true });
    });
});

describe('WorkQueuePublishCoordinator on the Database transport', () => {
    it('reserves, publishes on the transaction executor, confirms and commits', async () => {
        const { coordinator, driver, ledger, executor, notified } = Setup();
        const [result] = await coordinator.Publish('import.ready', [{ DeduplicationKey: ' k1 ', Payload: { a: 1 } }], INTERNAL);
        expect(result).toEqual({ MessageID: '00000000-0000-0000-0000-000000000001', Status: 'Accepted' });
        expect(ledger.Events).toEqual(['reserve:k1', 'confirm:k1']);
        const options = driver.Calls[0].Options;
        expect(IsDatabaseTransportPublishOptions(options) && options.Executor?.constructor === RecordingExecutor).toBe(true);
        expect(IsDatabaseTransportPublishOptions(options) && options.UserID).toBe('U1');
        expect(executor.Events).toEqual(['independent', 'begin', 'commit', 'release']);
        expect(notified).toEqual(['import.ready']);
    });

    it('returns Duplicate with the owning message and rolls back without publishing', async () => {
        const { coordinator, driver, ledger, executor, notified } = Setup();
        ledger.Owners.set('k1', 'OWNER');
        const [result] = await coordinator.Publish('import.ready', [{ DeduplicationKey: 'k1' }], INTERNAL);
        expect(result).toEqual({ MessageID: 'OWNER', Status: 'Duplicate' });
        expect(driver.Calls).toHaveLength(0);
        expect(executor.Events).toContain('rollback');
        expect(notified).toEqual([]);
    });

    it('rejects as retryable DeduplicationPending when another publish holds the key unconfirmed (F1)', async () => {
        const { coordinator, driver, ledger, executor } = Setup();
        ledger.PendingOwners.set('k1', 'OTHER');
        const [result] = await coordinator.Publish('import.ready', [{ DeduplicationKey: 'k1' }], INTERNAL);
        expect(result.Status).toBe('Rejected');
        expect(result.Error).toMatchObject({ Code: 'DeduplicationPending', Retryable: true });
        expect(driver.Calls).toHaveLength(0);
        expect(executor.Events).toContain('rollback');
    });

    it('rolls back when the driver rejects and keeps results aligned with invalid requests', async () => {
        const { coordinator, driver, executor } = Setup();
        driver.NextResults = [Rejected('x', 'MessageIDConflict', 'conflict', false)];
        const results = await coordinator.Publish('import.ready', [{ PartitionKey: '' }, { Payload: 1 }], INTERNAL);
        expect(results[0].Status).toBe('Rejected');
        expect(results[0].Error?.Code).toBe('InvalidPartitionKey');
        expect(results[1].Error?.Code).toBe('MessageIDConflict');
        expect(executor.Events).toContain('rollback');
    });

    it("uses the caller's executor when one is provided", async () => {
        const { coordinator, driver, executor, notified } = Setup();
        const caller = new RecordingExecutor();
        await coordinator.Publish('import.ready', [{}], { ...INTERNAL, CallerExecutor: caller });
        const options = driver.Calls[0].Options;
        expect(IsDatabaseTransportPublishOptions(options) && options.Executor).toBe(caller);
        expect(executor.Events).toEqual([]);
        expect(caller.Events).toEqual(['begin', 'begin', 'commit', 'commit']);
        expect(notified).toEqual(['import.ready']);
    });

    it('defers NotifyPublished until the caller outer transaction commits, and drops it on rollback', async () => {
        const { coordinator, notified } = Setup();
        const caller = new RecordingExecutor();

        // Case 1: Outer transaction commits -> NotifyPublished fires only after outer.Commit()
        const outerCommit = await caller.BeginEntityTransaction();
        await coordinator.Publish('import.ready', [{ Payload: { step: 1 } }], { ...INTERNAL, CallerExecutor: caller });
        expect(notified).toEqual([]);
        await outerCommit.Commit();
        expect(notified).toEqual(['import.ready']);

        // Case 2: Outer transaction rolls back -> NotifyPublished is discarded
        notified.length = 0;
        const outerRollback = await caller.BeginEntityTransaction();
        await coordinator.Publish('import.ready', [{ Payload: { step: 2 } }], { ...INTERNAL, CallerExecutor: caller });
        expect(notified).toEqual([]);
        await outerRollback.Rollback();
        expect(notified).toEqual([]);
    });

    it("asks the driver for the whole batch's publish-order locks before the first enlisted message", async () => {
        const { coordinator, driver } = Setup();
        const caller = new RecordingExecutor();
        await coordinator.Publish('import.ready', [{ PartitionKey: 'b' }, { PartitionKey: 'a' }], { ...INTERNAL, CallerExecutor: caller });
        expect(driver.LockCalls).toEqual([{ Keys: ['b', 'a'], Executor: caller }]);
        expect(driver.Calls).toHaveLength(2);
    });

    it('takes the publish-order locks inside a transaction when the caller has none open', async () => {
        const { coordinator, driver } = Setup();
        const caller = new RecordingExecutor();
        const eventsAtLock: string[][] = [];
        const acquire = driver.AcquirePublishOrderLocks.bind(driver);
        driver.AcquirePublishOrderLocks = async (...args) => {
            eventsAtLock.push([...caller.Events]);
            return acquire(...args);
        };
        await coordinator.Publish('import.ready', [{ PartitionKey: 'p1', DeduplicationKey: 'k1' }], { ...INTERNAL, CallerExecutor: caller });
        expect(eventsAtLock).toEqual([['begin']]);
        expect(driver.Timeline).toEqual(['lock:p1', 'reserve:k1', 'publish', 'confirm:k1']);
    });

    it('rolls back the whole enlisted batch when a later message fails', async () => {
        const { coordinator, driver } = Setup();
        const caller = new RecordingExecutor();
        const publish = driver.Publish.bind(driver);
        driver.Publish = async (...args) => {
            if (driver.Calls.length === 1) {
                throw new Error('connection reset');
            }
            return publish(...args);
        };
        await expect(coordinator.Publish('import.ready', [{}, {}], { ...INTERNAL, CallerExecutor: caller })).rejects.toThrow('connection reset');
        expect(caller.Events).toEqual(['begin', 'begin', 'commit', 'begin', 'rollback', 'rollback']);
    });

    it('reserves the deduplication keys of an enlisted batch in sorted order and publishes in request order', async () => {
        const { coordinator, driver } = Setup();
        const caller = new RecordingExecutor();
        await coordinator.Publish('import.ready', [{ DeduplicationKey: 'b' }, { DeduplicationKey: 'a' }], { ...INTERNAL, CallerExecutor: caller });
        expect(driver.Timeline.filter(e => e.startsWith('reserve')).slice(0, 2)).toEqual(['reserve:a', 'reserve:b']);
        expect(driver.Timeline.filter(e => e.startsWith('confirm'))).toEqual(['confirm:b', 'confirm:a']);
    });

    it('releases the key of an enlisted message that the driver rejects, and keeps the other message', async () => {
        const { coordinator, driver, ledger } = Setup();
        const caller = new RecordingExecutor();
        driver.NextResults = [Rejected('x', 'MessageIDConflict', 'conflict', false)];
        const results = await coordinator.Publish(
            'import.ready', [{ DeduplicationKey: 'b' }, { DeduplicationKey: 'a' }], { ...INTERNAL, CallerExecutor: caller });
        expect(results.map(r => r.Status)).toEqual(['Rejected', 'Accepted']);
        expect(ledger.Events.filter(e => e.startsWith('release'))).toEqual(['release:b']);
    });

    it('takes no batch locks when it manages its own per-message transactions', async () => {
        const { coordinator, driver } = Setup();
        await coordinator.Publish('import.ready', [{ PartitionKey: 'b' }, { PartitionKey: 'a' }], INTERNAL);
        expect(driver.LockCalls).toEqual([]);
    });

    it('acquires the publish-order lock before reserving deduplication on non-enlisted Database publishes', async () => {
        const { coordinator, driver, executor } = Setup();
        const [result] = await coordinator.Publish(
            'import.ready',
            [{ PartitionKey: 'p1', DeduplicationKey: 'k1' }],
            INTERNAL,
        );
        expect(result.Status).toBe('Accepted');
        expect(driver.Timeline).toEqual(['lock:p1', 'reserve:k1', 'publish', 'confirm:k1']);
        expect(driver.LockCalls).toHaveLength(1);
        expect(driver.LockCalls[0].Keys).toEqual(['p1']);
        const publishOpts = driver.Calls[0].Options;
        expect(IsDatabaseTransportPublishOptions(publishOpts) && driver.LockCalls[0].Executor === publishOpts.Executor).toBe(true);
        expect(driver.LockCalls[0].Executor).not.toBe(executor);
    });

    it('returns Duplicate for a confirmed key without waiting for the publish-order lock', async () => {
        const { coordinator, driver, ledger } = Setup();
        ledger.Owners.set('k1', 'owner-1');
        const [result] = await coordinator.Publish('import.ready', [{ PartitionKey: 'p1', DeduplicationKey: 'k1' }], INTERNAL);
        expect(result).toMatchObject({ MessageID: 'owner-1', Status: 'Duplicate' });
        expect(driver.LockCalls).toEqual([]);
        expect(driver.Calls).toEqual([]);
    });

    it('issues spWorkQueueAcquirePublishOrderLock before spWorkQueueReserveDeduplication with the real Database driver', async () => {
        const messageID = '00000000-0000-0000-0000-000000000001';
        const executor = new RecordingExecutor()
            .QueueRows([])                                          // ledger.FindConfirmedOwner
            .QueueRows([{ LockResult: 0 }])                         // coordinator pre-dedup lock
            .QueueRows([{ MessageID: messageID, Status: 'Reserved' }]) // ledger.Reserve
            .QueueRows([{ LockResult: 0 }])                         // driver.Publish AcquirePublishOrderLocks
            .QueueRows([{ LockResult: 0 }])                         // driver.writeMessage lockKey
            .QueueRows([{ ID: messageID, PublishOrdinal: '1' }])    // InsertMessage
            .QueueRows([{ AffectedRows: 1 }])                       // InsertDeliveries
            .QueueRows([{ AffectedRows: 1 }]);                      // ledger.Confirm
        const driver = new DatabaseTransportDriver(executor, TestDeps(executor));
        const snapshot = {
            Transports: [TRANSPORT_ROW],
            Topics: [TOPIC_ROW],
            Subscriptions: [{ ...SUBSCRIPTION_ROW, PartitionMode: 'Ordered' as const }],
        };
        const coordinator = new WorkQueuePublishCoordinator({
            ResolveTopic: name => ResolveTopic(snapshot, name),
            GetDriver: async () => driver,
            Executor: executor,
            CreateLedger: tx => new DeduplicationLedger(tx, TEST_USER),
            NewID: () => messageID,
            Now: () => new Date('2026-01-01T00:00:00Z'),
            NotifyPublished: () => undefined,
            Log: new RecordingLogger(),
        });

        const [result] = await coordinator.Publish(
            'import.ready',
            [{ PartitionKey: 'venue-42', DeduplicationKey: 'k1' }],
            INTERNAL,
        );
        expect(result).toEqual({ MessageID: messageID, Status: 'Accepted' });
        const sqls = executor.Calls.map(c => c.SQL);
        const firstLockIdx = sqls.findIndex(s => s.includes('[spWorkQueueAcquirePublishOrderLock]'));
        const reserveIdx = sqls.findIndex(s => s.includes('[spWorkQueueReserveDeduplication]'));
        const insertIdx = sqls.findIndex(s => s.includes('[spWorkQueueInsertMessage]'));
        expect(firstLockIdx).toBeGreaterThanOrEqual(0);
        expect(reserveIdx).toBeGreaterThan(firstLockIdx);
        expect(insertIdx).toBeGreaterThan(reserveIdx);
    });

    it('gives a repeated key of an enlisted batch to the first message that uses it', async () => {
        const { coordinator } = Setup();
        const [m1, m2, m3] = ['1', '2', '3'].map(n => `00000000-0000-0000-0000-00000000010${n}`);
        const results = await coordinator.Publish(
            'import.ready',
            [{ MessageID: m1, DeduplicationKey: 'b' }, { MessageID: m2, DeduplicationKey: 'a' }, { MessageID: m3, DeduplicationKey: 'b' }],
            { ...INTERNAL, CallerExecutor: new RecordingExecutor() });
        expect(results).toEqual([
            { MessageID: m1, Status: 'Accepted' }, { MessageID: m2, Status: 'Accepted' }, { MessageID: m1, Status: 'Duplicate' },
        ]);
    });

    it('retries an enlisted batch after a deadlock when the caller has no transaction open', async () => {
        const { coordinator, driver, notified } = Setup();
        const caller = new RecordingExecutor();
        driver.NextResults = Object.assign(new Error('Transaction was deadlocked'), { number: 1205 });
        const results = await coordinator.Publish('import.ready', [{}, {}], { ...INTERNAL, CallerExecutor: caller });
        expect(results.map(r => r.Status)).toEqual(['Accepted', 'Accepted']);
        expect(caller.Events).toEqual(['begin', 'begin', 'rollback', 'rollback', 'begin', 'begin', 'commit', 'begin', 'commit', 'commit']);
        expect(notified).toEqual(['import.ready']);
    });

    it('lets a deadlock propagate without a retry when the caller has a transaction open', async () => {
        const { coordinator, driver } = Setup();
        const caller = new RecordingExecutor();
        await caller.BeginEntityTransaction();
        driver.NextResults = Object.assign(new Error('Transaction was deadlocked'), { number: 1205 });
        await expect(coordinator.Publish('import.ready', [{}], { ...INTERNAL, CallerExecutor: caller })).rejects.toThrow('deadlocked');
        expect(caller.Events).toEqual(['begin', 'begin', 'begin', 'rollback', 'rollback']);
        expect(driver.Calls).toHaveLength(1);
    });

    it('reports a retryable rejection when its own transaction fails', async () => {
        const { coordinator, driver } = Setup();
        driver.NextResults = new Error('connection reset');
        const [result] = await coordinator.Publish('import.ready', [{}], INTERNAL);
        expect(result.Error).toEqual({ Code: 'TransportUnavailable', Message: 'connection reset', Retryable: true });
    });
});

describe('WorkQueuePublishCoordinator on a cloud transport', () => {
    it('reserves keyed requests, sends one batch, confirms accepted and releases rejected keys', async () => {
        const { coordinator, driver, ledger } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        driver.NextResults = [Accepted('m1'), Rejected('m2', 'TransportUnavailable', 'throttled', true), Accepted('m3')];
        const results = await coordinator.Publish('import.ready', [
            { MessageID: '11111111-1111-1111-1111-111111111111', DeduplicationKey: 'a' },
            { MessageID: '22222222-2222-2222-2222-222222222222', DeduplicationKey: 'b' },
            { MessageID: '33333333-3333-3333-3333-333333333333' },
        ], INTERNAL);
        expect(results.map(r => r.Status)).toEqual(['Accepted', 'Rejected', 'Accepted']);
        expect(driver.Calls).toHaveLength(1);
        expect(driver.Calls[0].Messages).toHaveLength(3);
        expect(driver.Calls[0].Options).toBeUndefined();
        expect(ledger.Events).toEqual(['reserve:a', 'reserve:b', 'confirm:a', 'release:b']);
    });

    it('runs the ledger on an independent executor it owns, and releases it on Close (F8)', async () => {
        const { coordinator, executor, ledgerExecutors } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        await coordinator.Publish('import.ready', [{ DeduplicationKey: 'a' }], INTERNAL);
        await coordinator.Publish('import.ready', [{ DeduplicationKey: 'b' }], INTERNAL);
        expect(ledgerExecutors).toHaveLength(2);
        expect(ledgerExecutors[0]).not.toBe(executor);
        expect(ledgerExecutors[1]).toBe(ledgerExecutors[0]);
        expect(executor.Events).toEqual(['independent']);
        await coordinator.Close();
        expect(executor.Events).toEqual(['independent', 'release']);
    });

    it('rejects a key another publish holds unconfirmed, and still sends the rest of the batch', async () => {
        const { coordinator, driver, ledger } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        ledger.PendingOwners.set('a', 'OTHER');
        const results = await coordinator.Publish('import.ready', [{ DeduplicationKey: 'a' }, { DeduplicationKey: 'b' }], INTERNAL);
        expect(results[0].Error).toMatchObject({ Code: 'DeduplicationPending', Retryable: true });
        expect(results[1].Status).toBe('Accepted');
        expect(driver.Calls[0].Messages).toHaveLength(1);
    });

    it('rejects and releases everything when the transport throws', async () => {
        const { coordinator, driver, ledger } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        driver.NextResults = new Error('network down');
        const results = await coordinator.Publish('import.ready', [{ DeduplicationKey: 'a' }], INTERNAL);
        expect(results[0].Error).toEqual({ Code: 'TransportUnavailable', Message: 'network down', Retryable: true });
        expect(ledger.Events).toEqual(['reserve:a', 'release:a']);
    });

    it('refuses a second entry with the same (DeduplicationKey, MessageID) in one cloud batch as DeduplicationPending', async () => {
        const { coordinator, driver, ledger } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        const sameID = '11111111-1111-1111-1111-111111111111';
        const otherID = '22222222-2222-2222-2222-222222222222';
        const results = await coordinator.Publish('import.ready', [
            { MessageID: sameID, DeduplicationKey: 'dup-key' },
            { MessageID: sameID, DeduplicationKey: 'dup-key' },
            { MessageID: otherID, DeduplicationKey: 'other-key' },
        ], INTERNAL);
        expect(results[0]).toEqual({ MessageID: sameID, Status: 'Accepted' });
        expect(results[1].Status).toBe('Rejected');
        expect(results[1].Error).toMatchObject({ Code: 'DeduplicationPending', Retryable: true });
        expect(results[1].Error?.Message).toContain(sameID);
        expect(results[2]).toEqual({ MessageID: otherID, Status: 'Accepted' });
        expect(driver.Calls).toHaveLength(1);
        expect(driver.Calls[0].Messages.map(m => m.MessageID)).toEqual([sameID, otherID]);
        expect(ledger.Events).toEqual(['reserve:dup-key', 'reserve:other-key', 'confirm:dup-key', 'confirm:other-key']);
    });

    it('refuses a second entry with the same DeduplicationKey and a different MessageID in one cloud batch as DeduplicationPending', async () => {
        const { coordinator, driver, ledger } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        const firstID = '11111111-1111-1111-1111-111111111111';
        const secondID = '22222222-2222-2222-2222-222222222222';
        const results = await coordinator.Publish('import.ready', [
            { MessageID: firstID, DeduplicationKey: 'dup-key' },
            { MessageID: secondID, DeduplicationKey: 'dup-key' },
        ], INTERNAL);
        expect(results[0]).toEqual({ MessageID: firstID, Status: 'Accepted' });
        expect(results[1].Status).toBe('Rejected');
        expect(results[1].Error).toMatchObject({ Code: 'DeduplicationPending', Retryable: true });
        expect(results[1].Error?.Message).toContain(firstID);
        expect(driver.Calls).toHaveLength(1);
        expect(driver.Calls[0].Messages.map(m => m.MessageID)).toEqual([firstID]);
        expect(ledger.Events).toEqual(['reserve:dup-key', 'confirm:dup-key']);
    });

    it('logs structured context when cloud deduplication confirm returns false', async () => {
        const { coordinator, ledger, log } = Setup({ BindingConfig: '{"SnsTopicArn":"arn"}' }, AWS_TRANSPORT);
        const msgID = '11111111-1111-1111-1111-111111111111';
        ledger.ConfirmResult = false;
        const [result] = await coordinator.Publish('import.ready', [
            { MessageID: msgID, DeduplicationKey: 'k-expired' },
        ], INTERNAL);
        expect(result).toEqual({ MessageID: msgID, Status: 'Accepted' });
        expect(log.Warnings).toHaveLength(1);
        expect(log.Warnings[0].Message).toContain('k-expired');
        expect(log.Warnings[0].Message).toContain(msgID);
        expect(log.Warnings[0].Data).toEqual({
            TopicID: TOPIC_ROW.ID,
            DeduplicationKey: 'k-expired',
            MessageID: msgID,
        });
    });
});
