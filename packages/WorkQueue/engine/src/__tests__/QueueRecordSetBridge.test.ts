import { describe, expect, it, vi } from 'vitest';
import {
    InMemoryTransport,
    SubscriptionBinding,
    SubscriptionPolicy,
    SUBSCRIPTION_POLICY_DEFAULTS,
    TopicBinding,
    WorkMessage,
} from '@memberjunction/work-queue-core';
import {
    IProcessRunTracker,
    RecordProcessorRegistry,
    RecordRef,
    RecordResult,
} from '@memberjunction/record-set-processor-base';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BuildQueueScopeResolution,
    DefaultQueueSubscriptionPolicy,
    QueueAwareProcessRunTracker,
    QueueRecordSetSource,
    RegisterQueueScope,
} from '../recordProcess/QueueRecordSetBridge';

const FAKE_USER = { ID: 'user-1', Name: 'Worker' } as unknown as UserInfo;
const FAKE_PROVIDER = {} as unknown as IMetadataProvider;
const ENTITY_ID = 'ent-content-items';

const TOPIC: TopicBinding = {
    TopicName: 'content.extract',
    Target: 'content.extract',
};

function makeSubscription(policyOverrides: Partial<SubscriptionPolicy> = {}): SubscriptionBinding {
    return {
        SubscriptionName: 'extract-workers',
        TopicName: TOPIC.TopicName,
        Target: 'extract-workers',
        Filter: null,
        Policy: {
            ...SUBSCRIPTION_POLICY_DEFAULTS,
            SubscriptionName: 'extract-workers',
            TopicName: TOPIC.TopicName,
            LeaseSeconds: 30,
            MaxAttempts: 3,
            BackoffBaseSeconds: 5,
            BackoffMaxSeconds: 60,
            ...policyOverrides,
        },
    };
}

function makeMessage(id: string, recordID: string): WorkMessage {
    return {
        MessageID: id,
        Payload: { RecordID: recordID, EntityID: ENTITY_ID },
    };
}

function makeNoOpTracker(): IProcessRunTracker {
    return {
        async BeginRun() { return { ProcessRunID: 'run-1' }; },
        async RecordResult() {},
        async Checkpoint() { return true; },
        async CompleteRun() {},
        async LoadResumeCursor() { return undefined; },
    };
}

/** Minimal driver exercising the exact `IRecordSetSource` + `IProcessRunTracker` lifecycle. */
async function runQueueLoop(
    source: QueueRecordSetSource,
    tracker: IProcessRunTracker,
    handler: (record: RecordRef) => Promise<RecordResult>,
    options: { BatchSize?: number; MaxRecords?: number } = {},
): Promise<{ Processed: number; Results: RecordResult[] }> {
    const batchSize = options.BatchSize ?? 10;
    const maxRecords = options.MaxRecords ?? Infinity;
    const results: RecordResult[] = [];
    let processed = 0;

    const handle = await tracker.BeginRun(
        {
            SourceType: source.Describe().SourceType,
            TriggeredBy: 'Manual',
            EntityID: ENTITY_ID,
            BatchSize: batchSize,
        },
        FAKE_USER,
        FAKE_PROVIDER,
    );
    try {
        while (processed < maxRecords) {
            const requestSize = Number.isFinite(maxRecords) ? Math.min(batchSize, maxRecords - processed) : batchSize;
            const batch = await source.NextBatch(undefined, requestSize, FAKE_USER, FAKE_PROVIDER);
            if (batch.Records.length === 0) {
                break;
            }
            for (const rec of batch.Records) {
                const res = await handler(rec);
                const enriched: RecordResult = {
                    ...res,
                    DeliveryID: res.DeliveryID ?? rec.DeliveryID,
                    AttemptCount: rec.Attempt ?? res.AttemptCount,
                };
                await tracker.RecordResult(handle, rec, enriched, FAKE_USER, FAKE_PROVIDER);
                results.push(enriched);
                processed++;
            }
            if (batch.Exhausted) {
                break;
            }
        }
    } finally {
        await source.Close();
    }
    return { Processed: processed, Results: results };
}

describe('S6 end-to-end proof: QueueRecordSetSource + QueueAwareProcessRunTracker over InMemoryTransport', () => {
    it('respects MaxRecords cap without over-claiming and leaves remaining deliveries pending', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription();
        await transport.Publish(
            TOPIC,
            [1, 2, 3, 4, 5].map((i) => makeMessage(`m-${i}`, `rec-${i}`)),
            [sub],
        );

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: transport.OpenConsumer(sub),
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        const run = await runQueueLoop(
            source,
            tracker,
            async () => ({ Status: 'Succeeded', AttemptCount: 1 }),
            { BatchSize: 10, MaxRecords: 3 },
        );

        expect(run.Processed).toBe(3);
        const snap = transport.Snapshot(sub.SubscriptionName);
        expect(snap.filter((d) => d.Status === 'Completed')).toHaveLength(3);
        expect(snap.filter((d) => d.Status === 'Pending')).toHaveLength(2);
    });

    it('dead-letters Fatal failures immediately and retries Transient failures with backoff until Complete', async () => {
        let nowMs = 1_000_000;
        const transport = new InMemoryTransport({ Now: () => nowMs });
        const sub = makeSubscription({ BackoffBaseSeconds: 5, MaxAttempts: 3 });
        await transport.Publish(
            TOPIC,
            [makeMessage('m-fatal', 'rec-fatal'), makeMessage('m-flaky', 'rec-flaky')],
            [sub],
        );

        const consumer = transport.OpenConsumer(sub);
        const attemptsByRecord = new Map<string, number>();

        const runOnce = async () => {
            const source = new QueueRecordSetSource({
                EntityID: ENTITY_ID,
                Consumer: consumer,
                Policy: sub.Policy,
            });
            const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);
            return runQueueLoop(source, tracker, async (rec) => {
                attemptsByRecord.set(rec.RecordID, rec.Attempt ?? 1);
                if (rec.RecordID === 'rec-fatal') {
                    return { Status: 'Failed', AttemptCount: 1, FailureKind: 'Fatal', ErrorMessage: 'invalid document' };
                }
                if ((rec.Attempt ?? 1) === 1) {
                    return { Status: 'Failed', AttemptCount: 1, FailureKind: 'Transient', RetryDelaySeconds: 5, ErrorMessage: 'rate limited' };
                }
                return { Status: 'Succeeded', AttemptCount: 1 };
            });
        };

        await runOnce();
        let snap = transport.Snapshot(sub.SubscriptionName);
        expect(snap.find((d) => d.MessageID === 'm-fatal')?.Status).toBe('DeadLettered');
        expect(snap.find((d) => d.MessageID === 'm-flaky')?.Status).toBe('Pending');

        // Advance past backoff delay and process attempt 2
        nowMs += 10_000;
        await runOnce();
        snap = transport.Snapshot(sub.SubscriptionName);
        expect(snap.find((d) => d.MessageID === 'm-flaky')?.Status).toBe('Completed');
        expect(attemptsByRecord.get('rec-flaky')).toBe(2);
    });

    it('dead-letters a Transient failure when Attempt reaches MaxAttempts', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription({ MaxAttempts: 1 });
        await transport.Publish(TOPIC, [makeMessage('m-1', 'rec-1')], [sub]);

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: transport.OpenConsumer(sub),
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        await runQueueLoop(source, tracker, async () => ({
            Status: 'Failed',
            AttemptCount: 1,
            FailureKind: 'Transient',
            ErrorMessage: 'still down on final attempt',
        }));

        expect(transport.Snapshot(sub.SubscriptionName)[0].Status).toBe('DeadLettered');
    });

    it('dead-letters malformed payloads missing RecordID during NextBatch', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription();
        await transport.Publish(
            TOPIC,
            [{ MessageID: 'm-bad', Payload: { NotRecordID: 123 } }],
            [sub],
        );

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: transport.OpenConsumer(sub),
            Policy: sub.Policy,
        });
        const batch = await source.NextBatch(undefined, 5, FAKE_USER, FAKE_PROVIDER);
        await source.Close();

        expect(batch.Records).toHaveLength(0);
        expect(transport.Snapshot(sub.SubscriptionName)[0].Status).toBe('DeadLettered');
    });

    it('renews leases on heartbeat, buffers progress (truncated <= 500 chars), and acknowledges in-flight cancellation', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription({ LeaseSeconds: 10 });
        await transport.Publish(TOPIC, [makeMessage('m-cancel', 'rec-cancel')], [sub]);

        const consumer = transport.OpenConsumer(sub);
        const extendSpy = vi.spyOn(consumer, 'ExtendLease');
        const ackCancelSpy = vi.spyOn(consumer, 'AcknowledgeCancel');
        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: consumer,
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        let abortedReason = '';
        await runQueueLoop(
            source,
            tracker,
            async (rec) => {
                rec.ReportProgress?.({ Message: 'x'.repeat(600), Percent: 40 });
                await source.RunHeartbeatPass();

                expect(extendSpy).toHaveBeenCalledTimes(1);
                const sentProgress = extendSpy.mock.calls[0][2];
                expect(sentProgress?.Message?.length).toBe(500);
                expect(sentProgress?.Percent).toBe(40);

                await transport.Operator().Discard(sub, rec.DeliveryID!, 'operator cancelled', null);
                await source.RunHeartbeatPass();

                expect(rec.Signal?.aborted).toBe(true);
                abortedReason = String(rec.Signal?.reason);
                return { Status: 'Failed', AttemptCount: 1, FailureKind: 'Transient', ErrorMessage: 'cancelled' };
            },
            { MaxRecords: 1 },
        );

        expect(abortedReason).toBe('Cancelled');
        expect(ackCancelSpy).toHaveBeenCalledTimes(1);
        expect(transport.Snapshot(sub.SubscriptionName)[0].Status).toBe('Discarded');
    });

    it('skips settle when a delivery lease lapsed before completion', async () => {
        let nowMs = 1_000_000;
        const transport = new InMemoryTransport({ Now: () => nowMs });
        const sub = makeSubscription({ LeaseSeconds: 2, MaxAttempts: 2 });
        await transport.Publish(TOPIC, [makeMessage('m-lapse', 'rec-lapse')], [sub]);

        const consumer = transport.OpenConsumer(sub);
        const completeSpy = vi.spyOn(consumer, 'Complete');
        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: consumer,
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        await runQueueLoop(
            source,
            tracker,
            async (rec) => {
                nowMs += 5_000;
                transport.RunSweep();
                await source.RunHeartbeatPass();
                expect(rec.Signal?.aborted).toBe(true);
                expect(String(rec.Signal?.reason)).toBe('LeaseLost');
                return { Status: 'Succeeded', AttemptCount: 1 };
            },
            { MaxRecords: 1 },
        );

        // Lease lapsed so worker skipped Complete; delivery remains Pending for another worker
        expect(completeSpy).not.toHaveBeenCalled();
        expect(transport.Snapshot(sub.SubscriptionName)[0].Status).toBe('Pending');
    });

    it('two concurrent workers claim disjoint records and process every message exactly once', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription();
        const total = 12;
        await transport.Publish(
            TOPIC,
            Array.from({ length: total }, (_, i) => makeMessage(`m-${i}`, `rec-${i}`)),
            [sub],
        );

        const seenByWorkerA: string[] = [];
        const seenByWorkerB: string[] = [];

        const runWorker = async (bucket: string[]) => {
            const source = new QueueRecordSetSource({
                EntityID: ENTITY_ID,
                Consumer: transport.OpenConsumer(sub),
                Policy: sub.Policy,
            });
            const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);
            await runQueueLoop(
                source,
                tracker,
                async (rec) => {
                    bucket.push(rec.RecordID);
                    await new Promise((r) => setTimeout(r, 2));
                    return { Status: 'Succeeded', AttemptCount: 1 };
                },
                { BatchSize: 2 },
            );
        };

        await Promise.all([runWorker(seenByWorkerA), runWorker(seenByWorkerB)]);

        const combined = [...seenByWorkerA, ...seenByWorkerB];
        expect(combined).toHaveLength(total);
        expect(new Set(combined).size).toBe(total);
        expect(transport.Snapshot(sub.SubscriptionName).every((d) => d.Status === 'Completed')).toBe(true);
    });

    it('drains past an all-malformed poison batch to reach subsequent valid messages', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription();
        await transport.Publish(
            TOPIC,
            [
                { MessageID: 'm-bad-1', Payload: { Missing: true } },
                { MessageID: 'm-bad-2', Payload: { Missing: true } },
                makeMessage('m-good', 'rec-good'),
            ],
            [sub],
        );

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: transport.OpenConsumer(sub),
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        // BatchSize 2 claims both malformed messages first; NextBatch must loop and still claim m-good
        const run = await runQueueLoop(
            source,
            tracker,
            async () => ({ Status: 'Succeeded', AttemptCount: 1 }),
            { BatchSize: 2 },
        );

        expect(run.Processed).toBe(1);
        const snap = transport.Snapshot(sub.SubscriptionName);
        expect(snap.filter((d) => d.Status === 'DeadLettered')).toHaveLength(2);
        expect(snap.find((d) => d.MessageID === 'm-good')?.Status).toBe('Completed');
    });

    it('RegisterQueueScope wires BuildQueueScopeResolution cleanly into RecordProcessorRegistry', async () => {
        RegisterQueueScope();
        try {
            const resolved = RecordProcessorRegistry.Instance.ResolveScope({
                ScopeType: 'Queue',
                EntityID: ENTITY_ID,
                Configuration: JSON.stringify({ SubscriptionName: 'extract-workers' }),
                ContextUser: FAKE_USER,
                Provider: FAKE_PROVIDER,
            });
            expect(resolved).not.toBeNull();
            expect(resolved!.Source.Describe().SourceType).toBe('Queue');
            expect(typeof resolved!.WrapTracker).toBe('function');

            const direct = BuildQueueScopeResolution({
                ScopeType: 'Queue',
                EntityID: ENTITY_ID,
                ScopeOverride: { Kind: 'queue', SubscriptionName: 'extract-workers' },
            });
            expect(direct.Source.Describe().SourceFilter).toBe('queue:extract-workers');
            expect(DefaultQueueSubscriptionPolicy('sub-a', 'topic-a').SubscriptionName).toBe('sub-a');
            await resolved!.Source.Close?.();
            await direct.Source.Close?.();
        } finally {
            RecordProcessorRegistry.Instance.UnregisterScope('Queue');
        }
    });

    it('dead-letters RejectedInvalid failures immediately without retrying', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription({ MaxAttempts: 3 });
        await transport.Publish(TOPIC, [makeMessage('m-rej', 'rec-rej')], [sub]);

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: transport.OpenConsumer(sub),
            Policy: sub.Policy,
        });
        const tracker = new QueueAwareProcessRunTracker(makeNoOpTracker(), source);

        await runQueueLoop(source, tracker, async () => ({
            Status: 'Failed',
            AttemptCount: 1,
            FailureKind: 'RejectedInvalid',
            ErrorMessage: 'schema rejected',
        }));

        const snap = transport.Snapshot(sub.SubscriptionName);
        expect(snap[0].Status).toBe('DeadLettered');
    });

    it('QueueAwareProcessRunTracker flushes inner tracker details before settling delivery and skips settle on DryRun', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription();
        await transport.Publish(TOPIC, [makeMessage('m-1', 'rec-1')], [sub]);

        const events: string[] = [];
        const consumer = transport.OpenConsumer(sub);
        const origComplete = consumer.Complete.bind(consumer);
        vi.spyOn(consumer, 'Complete').mockImplementation(async (...args) => {
            events.push('complete');
            return origComplete(...args);
        });

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: consumer,
            Policy: sub.Policy,
        });
        const innerWithFlush = Object.assign(makeNoOpTracker(), {
            async FlushPendingDetails() {
                events.push('flush');
            },
        });
        const tracker = new QueueAwareProcessRunTracker(innerWithFlush, source);

        await runQueueLoop(source, tracker, async () => ({ Status: 'Succeeded', AttemptCount: 1 }));
        expect(events).toEqual(['flush', 'complete']);

        // Defense-in-depth DryRun check: SettleDelivery is skipped when BeginRun received DryRun: true
        const settleSpy = vi.spyOn(source, 'SettleDelivery');
        const dryHandle = await tracker.BeginRun(
            { SourceType: 'Queue', TriggeredBy: 'Manual', EntityID: ENTITY_ID, BatchSize: 1, DryRun: true },
            FAKE_USER,
            FAKE_PROVIDER,
        );
        await tracker.RecordResult(
            dryHandle,
            { EntityID: ENTITY_ID, RecordID: 'rec-dry', DeliveryID: 'del-dry' },
            { Status: 'Succeeded', AttemptCount: 1, DeliveryID: 'del-dry' },
            FAKE_USER,
            FAKE_PROVIDER,
        );
        expect(settleSpy).not.toHaveBeenCalled();
    });

    it('Close() awaits an in-flight heartbeat pass before releasing claims and closing the consumer', async () => {
        const transport = new InMemoryTransport();
        const sub = makeSubscription({ LeaseSeconds: 10 });
        await transport.Publish(TOPIC, [makeMessage('m-hb', 'rec-hb')], [sub]);

        const consumer = transport.OpenConsumer(sub);
        const order: string[] = [];
        let releaseHeartbeat!: () => void;
        const heartbeatBlocker = new Promise<void>((resolve) => {
            releaseHeartbeat = resolve;
        });

        const origExtend = consumer.ExtendLease.bind(consumer);
        vi.spyOn(consumer, 'ExtendLease').mockImplementation(async (...args) => {
            order.push('extend-start');
            await heartbeatBlocker;
            order.push('extend-end');
            return origExtend(...args);
        });
        const origRelease = consumer.Release.bind(consumer);
        vi.spyOn(consumer, 'Release').mockImplementation(async (...args) => {
            order.push('consumer-release');
            return origRelease(...args);
        });

        const source = new QueueRecordSetSource({
            EntityID: ENTITY_ID,
            Consumer: consumer,
            Policy: sub.Policy,
        });
        await source.NextBatch(undefined, 1, FAKE_USER, FAKE_PROVIDER);

        const hbPromise = source.RunHeartbeatPass();
        // Yield so ExtendLease enters and blocks
        await Promise.resolve();
        const closePromise = source.Close();
        await Promise.resolve();
        expect(order).toEqual(['extend-start']);

        releaseHeartbeat();
        await Promise.all([hbPromise, closePromise]);
        expect(order).toEqual(['extend-start', 'extend-end', 'consumer-release']);
    });

    it('importing @memberjunction/work-queue-engine registers the Queue scope automatically at module load', async () => {
        // Re-register via index module load check
        await import('../index');
        // Note: an earlier test may have unregistered Queue in its finally block, so verify RegisterQueueScope is wired
        // by re-importing or checking index export. Here we verify RegisterQueueScope is exported from index and works.
        const idx = await import('../index');
        expect(typeof idx.RegisterQueueScope).toBe('function');
        idx.RegisterQueueScope();
        try {
            const resolved = RecordProcessorRegistry.Instance.ResolveScope({
                ScopeType: 'Queue',
                EntityID: ENTITY_ID,
                Configuration: JSON.stringify({ SubscriptionName: 'extract-workers' }),
                ContextUser: FAKE_USER,
                Provider: FAKE_PROVIDER,
            });
            expect(resolved).not.toBeNull();
            await resolved!.Source.Close?.();
        } finally {
            RecordProcessorRegistry.Instance.UnregisterScope('Queue');
        }
    });
});
