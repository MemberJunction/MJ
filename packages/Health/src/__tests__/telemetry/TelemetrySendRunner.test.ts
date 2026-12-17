import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { CoreWatermarkDate, NextQueueAttempt, RunTelemetrySend, type TelemetrySendPorts, type TelemetryQueueItem } from '../../telemetry/TelemetrySendRunner';
import { NoopTelemetrySink } from '../../telemetry/BaseTelemetrySink';
import { BaseTelemetryPayloadProvider, type TelemetryRow } from '../../telemetry/BaseTelemetryPayloadProvider';
import type { TelemetryPackage, TelemetryPackagePayload } from '../../telemetry/ShareLayerPackager';

@RegisterClass(BaseTelemetryPayloadProvider, 'RunnerSection')
class _RunnerSectionProvider extends BaseTelemetryPayloadProvider {
    public readonly SectionKey = 'RunnerSection';
    public readonly SchemaVersion = 1;
    public readonly RequiredConsentTier = 'HealthAndAggregatedUsage' as const;
    public readonly Tables = { Runs: { RunNumber: { kind: 'count' } } } as const;
    public async CollectRows(): Promise<Record<string, TelemetryRow[]>> {
        return { Runs: [] };
    }
}

const NOW = new Date('2026-12-11T10:23:00.000Z');
const KEY = 'ab'.repeat(32);
const SECTION = { SchemaVersion: 1, WindowEndIso: '2026-12-11T10:00:00.000Z', Tables: { Runs: [{ RunNumber: 1 }] }, DroppedRowCount: 0 };

/** A package as the packager builds it: the JSON and its SHA-256. */
function packageOf(payload: TelemetryPackagePayload): TelemetryPackage {
    const json = JSON.stringify(payload);
    return { Payload: payload, PayloadJson: json, PayloadHashHex: createHash('sha256').update(json).digest('hex') };
}

/** A queue row that stores the package. */
function itemOf(pkg: TelemetryPackage, id = 'Q1'): TelemetryQueueItem {
    return { ID: id, ConsentTier: pkg.Payload.ConsentTier === 'Off' ? 'HealthOnly' : pkg.Payload.ConsentTier, PayloadJSON: pkg.PayloadJson, PayloadHash: pkg.PayloadHashHex, AttemptCount: 0 };
}

/** A queue row whose JSON is the given text, with a matching hash. */
function itemOfJSON(json: string, id: string): TelemetryQueueItem {
    return { ID: id, ConsentTier: 'HealthAndAggregatedUsage', PayloadJSON: json, PayloadHash: createHash('sha256').update(json).digest('hex'), AttemptCount: 0 };
}

const PKG = packageOf({ ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: NOW.toISOString(), Sections: { RunnerSection: SECTION } });
const ITEM = itemOf(PKG);
const HEALTH_ONLY_ITEM = itemOf(packageOf({ ConsentTier: 'HealthOnly', GeneratedAtIso: NOW.toISOString(), HealthSignals: { Buckets: [{ BucketStartIso: '2026-12-10', Green: 1, Yellow: 0, Red: 0 }] } }), 'Q9');

function ports(overrides: Partial<TelemetrySendPorts> = {}): TelemetrySendPorts {
    return {
        GetConsent: vi.fn(async () => ({ ConsentTier: 'HealthAndAggregatedUsage' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: false, KeyRegistered: false, ConsentChangedAt: null })),
        GetSigningKeyHex: vi.fn(async () => KEY),
        GetWatermarks: vi.fn(async () => ({ ConnectorRuns: new Date('2026-12-11T09:00:00.000Z') })),
        BuildPackage: vi.fn(async () => PKG),
        Enqueue: vi.fn(async () => undefined),
        StartSections: vi.fn(async () => undefined),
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
        expect(p.Enqueue).toHaveBeenCalledWith(PKG, new Date('2026-12-11T10:00:00.000Z'), 'noop', ['Core', 'RunnerSection']);
        expect(deliver.mock.calls[0][1].KeyRegistrationHex).toBe(KEY);
        expect(p.MarkKeyRegistered).toHaveBeenCalledTimes(1);
        expect(summary).toEqual({ Skipped: false, Queued: true, Delivered: 1, Failed: 0 });
    });

    it('starts a provider section with no watermark at the build time, written before the window is built', async () => {
        const p = ports({ GetWatermarks: vi.fn(async () => ({ Core: new Date('2026-12-11T00:00:00.000Z') })) });
        await RunTelemetrySend(p, NOW);
        expect(p.StartSections).toHaveBeenCalledWith(new Map([['RunnerSection', NOW]]));
        expect(vi.mocked(p.StartSections).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(p.BuildPackage).mock.invocationCallOrder[0]);
        expect(vi.mocked(p.BuildPackage).mock.calls[0][1].FromBySection).toEqual({ Core: new Date('2026-12-11T00:00:00.000Z'), RunnerSection: NOW });
    });

    it('does not send the key when the receiver already knows it', async () => {
        const p = ports({
            GetConsent: vi.fn(async () => ({ ConsentTier: 'HealthOnly' as const, InstallID: 'I1', EndpointURL: 'x', BatchCadenceMinutes: 60, ManagedByEnvironment: true, KeyRegistered: true, ConsentChangedAt: null })),
            DueItems: vi.fn(async () => [HEALTH_ONLY_ITEM]),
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

describe('RunTelemetrySend stored package checks', () => {
    async function expectDeadLetterWithoutSend(item: TelemetryQueueItem): Promise<void> {
        const p = ports({ DueItems: vi.fn(async () => [item]) });
        const deliver = vi.spyOn(p.Sink, 'DeliverPackage');
        const summary = await RunTelemetrySend(p, NOW);
        expect(deliver).not.toHaveBeenCalled();
        expect(p.RecordAttempt).toHaveBeenCalledWith(
            expect.objectContaining({ ID: item.ID }),
            expect.objectContaining({ Success: false, StatusCode: 0 }),
            expect.objectContaining({ Status: 'DeadLetter' }),
            expect.any(String),
            NOW,
        );
        expect(summary.Failed).toBe(1);
    }

    it('dead-letters a package whose JSON does not match the stored hash', async () => {
        await expectDeadLetterWithoutSend({ ...ITEM, ID: 'H1', PayloadHash: 'cd'.repeat(32) });
    });

    it('dead-letters a package with a row outside its table schema', async () => {
        const bad = { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: NOW.toISOString(), Sections: { RunnerSection: { ...SECTION, Tables: { Runs: [{ RunNumber: 1, Email: 'a@b.c' }] } } } };
        await expectDeadLetterWithoutSend(itemOfJSON(JSON.stringify(bad), 'H2'));
    });

    it('dead-letters a package with a section no registered provider declares', async () => {
        const bad = { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: NOW.toISOString(), Sections: { Unknown: SECTION } };
        await expectDeadLetterWithoutSend(itemOfJSON(JSON.stringify(bad), 'H3'));
    });

    it('dead-letters a package with a field the payload does not declare', async () => {
        const bad = { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: NOW.toISOString(), Hostname: 'db01' };
        await expectDeadLetterWithoutSend(itemOfJSON(JSON.stringify(bad), 'H4'));
    });

    it('dead-letters a package whose tier is not the tier of its queue row', async () => {
        const bad = { ConsentTier: 'HealthAndMetadataEvents', GeneratedAtIso: NOW.toISOString() };
        await expectDeadLetterWithoutSend(itemOfJSON(JSON.stringify(bad), 'H5'));
    });

    it('dead-letters a package whose build time is not an exact ISO time', async () => {
        const bad = { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: 'customer john smith 2026' };
        await expectDeadLetterWithoutSend(itemOfJSON(JSON.stringify(bad), 'H7'));
    });

    it('dead-letters a package with usage rows at a tier that does not include usage', async () => {
        const bad = { ConsentTier: 'HealthOnly', GeneratedAtIso: NOW.toISOString(), AggregatedUsage: { Buckets: [] } };
        await expectDeadLetterWithoutSend({ ...itemOfJSON(JSON.stringify(bad), 'H6'), ConsentTier: 'HealthOnly' });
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
