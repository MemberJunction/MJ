import { describe, expect, it, vi } from 'vitest';
import { CoreWatermarkDate, NextQueueAttempt, RunTelemetrySend, type TelemetrySendPorts, type TelemetryQueueItem } from '../../telemetry/TelemetrySendRunner';
import { NoopTelemetrySink } from '../../telemetry/BaseTelemetrySink';
import type { TelemetryPackage } from '../../telemetry/ShareLayerPackager';

const NOW = new Date('2026-12-11T10:23:00.000Z');
const KEY = 'ab'.repeat(32);
const PKG: TelemetryPackage = {
    Payload: { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: NOW.toISOString(), Sections: { ConnectorRuns: { SchemaVersion: 1, WindowEndIso: '2026-12-11T10:00:00.000Z', Tables: { Runs: [{ RunNumber: 1 }] }, DroppedRowCount: 0 } } },
    PayloadJson: '{}', PayloadHashHex: 'cd'.repeat(32),
};
const ITEM: TelemetryQueueItem = { ID: 'Q1', ConsentTier: 'HealthAndAggregatedUsage', PayloadJSON: JSON.stringify(PKG.Payload), PayloadHash: PKG.PayloadHashHex, AttemptCount: 0 };

function ports(overrides: Partial<TelemetrySendPorts> = {}): TelemetrySendPorts {
    return {
        GetConsent: vi.fn(async () => ({ ConsentTier: 'HealthAndAggregatedUsage' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: false, KeyRegistered: false, ConsentChangedAt: null })),
        GetSigningKeyHex: vi.fn(async () => KEY),
        GetWatermarks: vi.fn(async () => ({ ConnectorRuns: new Date('2026-12-11T09:00:00.000Z') })),
        BuildPackage: vi.fn(async () => PKG),
        Enqueue: vi.fn(async () => undefined),
        DueItems: vi.fn(async () => [ITEM]),
        RecordAttempt: vi.fn(async () => undefined),
        MarkKeyRegistered: vi.fn(async () => undefined),
        Sink: new NoopTelemetrySink(),
        ...overrides,
    };
}

describe('RunTelemetrySend', () => {
    it('does nothing at tier Off', async () => {
        const p = ports({ GetConsent: vi.fn(async () => ({ ConsentTier: 'Off' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: false, KeyRegistered: false, ConsentChangedAt: null })) });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        expect(await RunTelemetrySend(p, NOW)).toEqual({ Skipped: true, Queued: false, Delivered: 0, Failed: 0 });
        expect(p.BuildPackage).not.toHaveBeenCalled();
        expect(p.GetSigningKeyHex).not.toHaveBeenCalled();
        expect(deliver).not.toHaveBeenCalled();
    });

    it('builds up to the start of the hour, queues with the section keys, delivers and registers the key', async () => {
        const p = ports();
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(p.BuildPackage).toHaveBeenCalledWith('HealthAndAggregatedUsage', expect.objectContaining({ ToExclusive: new Date('2026-12-11T10:00:00.000Z') }));
        expect(p.Enqueue).toHaveBeenCalledWith(PKG, new Date('2026-12-11T10:00:00.000Z'), 'noop', ['Core', 'ConnectorRuns']);
        expect(deliver.mock.calls[0][1].KeyRegistrationHex).toBe(KEY);
        expect(p.MarkKeyRegistered).toHaveBeenCalledTimes(1);
        expect(summary).toEqual({ Skipped: false, Queued: true, Delivered: 1, Failed: 0 });
    });

    it('does not send the key when the receiver already knows it', async () => {
        const p = ports({
            GetConsent: vi.fn(async () => ({ ConsentTier: 'HealthOnly' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: true, KeyRegistered: true, ConsentChangedAt: null })),
            DueItems: vi.fn(async () => [{ ...ITEM, ConsentTier: 'HealthOnly' as const }]),
        });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        await RunTelemetrySend(p, NOW);
        expect(deliver.mock.calls[0][1].KeyRegistrationHex).toBeUndefined();
        expect(p.MarkKeyRegistered).not.toHaveBeenCalled();
    });
});

describe('RunTelemetrySend failures', () => {
    it('goes on to the next item when recording an attempt throws', async () => {
        const p = ports({
            DueItems: vi.fn(async () => [ITEM, { ...ITEM, ID: 'Q2' }]),
            RecordAttempt: vi.fn(async (item: TelemetryQueueItem) => { if (item.ID === 'Q1') throw new Error('db down'); }),
        });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(deliver).toHaveBeenCalledTimes(2);
        expect(summary).toEqual({ Skipped: false, Queued: true, Delivered: 1, Failed: 1 });
    });

    it('dead-letters a stored package that cannot be read, without a network call', async () => {
        const p = ports({ DueItems: vi.fn(async () => [{ ...ITEM, ID: 'Q3', PayloadJSON: 'not json' }]) });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(deliver).not.toHaveBeenCalled();
        expect(p.RecordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({ ID: 'Q3' }),
            expect.objectContaining({ Success: false, StatusCode: 0 }),
            expect.objectContaining({ Status: 'DeadLetter' }),
            expect.any(String),
            NOW,
        );
        expect(summary.Failed).toBe(1);
    });

    it('still delivers due items when building the new package throws', async () => {
        const p = ports({ BuildPackage: vi.fn(async () => { throw new Error('build failed'); }) });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(deliver).toHaveBeenCalledTimes(1);
        expect(summary).toEqual({ Skipped: false, Queued: false, Delivered: 1, Failed: 0 });
    });

    it('dead-letters a package queued at a tier above the current consent', async () => {
        const p = ports({ GetConsent: vi.fn(async () => ({ ConsentTier: 'HealthOnly' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: false, KeyRegistered: true, ConsentChangedAt: null })) });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(deliver).not.toHaveBeenCalled();
        expect(p.RecordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({ ID: 'Q1' }),
            expect.objectContaining({ Success: false, StatusCode: 0 }),
            expect.objectContaining({ Status: 'DeadLetter' }),
            expect.any(String),
            NOW,
        );
        expect(summary.Failed).toBe(1);
    });
});

describe('CoreWatermarkDate', () => {
    it('gives the day before the watermark day, the last full day already sent', () => {
        expect(CoreWatermarkDate(new Date('2026-12-11T10:00:00.000Z'))).toBe('2026-12-10');
        expect(CoreWatermarkDate(new Date('2026-12-12T00:00:00.000Z'))).toBe('2026-12-11');
    });
    it('gives undefined before the first send', () => {
        expect(CoreWatermarkDate(null)).toBeUndefined();
    });
});

describe('NextQueueAttempt', () => {
    it('marks a delivered package', () => {
        expect(NextQueueAttempt(ITEM, { Success: true, StatusCode: 202 }, NOW).Status).toBe('Delivered');
    });
    it('waits for Retry-After', () => {
        const r = NextQueueAttempt(ITEM, { Success: false, StatusCode: 429, RetryAfterSeconds: 120 }, NOW);
        expect(r).toEqual({ Status: 'Pending', AttemptCount: 1, NextAttemptAt: new Date(NOW.getTime() + 120_000) });
    });
    it('backs off and stops after ten attempts', () => {
        expect(NextQueueAttempt({ ...ITEM, AttemptCount: 2 }, { Success: false, StatusCode: 503 }, NOW).NextAttemptAt)
            .toEqual(new Date(NOW.getTime() + 20 * 60_000));
        expect(NextQueueAttempt({ ...ITEM, AttemptCount: 9 }, { Success: false, StatusCode: 503 }, NOW).Status).toBe('DeadLetter');
    });
});
