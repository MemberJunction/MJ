import { afterEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { DatabaseTelemetrySendPorts, RunTelemetrySendJob } from '../../telemetry/DatabaseTelemetrySendPorts';
import { TELEMETRY_ENDPOINT_ENV } from '../../telemetry/TelemetryEndpoint';
import type { TelemetryPackage } from '../../telemetry/ShareLayerPackager';
import { FakeTelemetryDB } from './fake-telemetry-db';

const SYSTEM = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;
const CONFIG = 'MJ: Telemetry Configs';
const WATERMARK = 'MJ: Telemetry Watermarks';

function seededDB(): FakeTelemetryDB {
    const db = new FakeTelemetryDB();
    db.Seed(CONFIG, [{
        ID: 'C1', InstallID: '3F2504E0-4F89-11D3-9A0C-0305E82C3301', ConsentTier: 'HealthAndAggregatedUsage',
        EndpointURL: 'https://telemetry.memberjunction.org/v1/package', BatchCadenceMinutes: 60, KeyRegisteredAt: null, ConsentChangedAt: null,
    }]);
    return db;
}

describe('DatabaseTelemetrySendPorts endpoint', () => {
    afterEach(() => { delete process.env[TELEMETRY_ENDPOINT_ENV]; });

    it('builds no sink for an endpoint override that is not https', async () => {
        process.env[TELEMETRY_ENDPOINT_ENV] = 'http://receiver.example.test/v1/package';
        const ports = new DatabaseTelemetrySendPorts(SYSTEM, seededDB().Provider);
        await ports.GetConsent();
        expect(() => ports.Sink).toThrow(/https/);
    });
});

describe('RunTelemetrySendJob', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reads and writes as the system user, not the user the scheduler runs jobs as', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM);
        const db = seededDB();
        db.Seed(CONFIG, [{ ...db.Table(CONFIG)[0], ConsentTier: 'Off' }]);
        expect(await RunTelemetrySendJob(db.Provider, new Date('2026-12-11T10:23:00.000Z'))).toMatchObject({ Skipped: true });
        expect(db.RunViews.length).toBeGreaterThan(0);
        expect(new Set(db.RunViews.map((r) => r.UserID))).toEqual(new Set([SYSTEM.ID]));
    });

    it('sends nothing when this server has no system user', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const db = seededDB();
        await expect(RunTelemetrySendJob(db.Provider, new Date('2026-12-11T10:23:00.000Z'))).rejects.toThrow(/system user/);
        expect(db.RunViews).toEqual([]);
    });
});

describe('DatabaseTelemetrySendPorts Enqueue', () => {
    it('never moves a watermark backward', async () => {
        const db = seededDB();
        const consentAt = new Date('2026-12-11T10:23:00.000Z');
        db.Seed(WATERMARK, [{ ID: 'W1', SectionKey: 'ConnectorRuns', LastSentThrough: consentAt }, { ID: 'W2', SectionKey: 'Core', LastSentThrough: new Date('2026-12-10T00:00:00.000Z') }]);
        const windowEnd = new Date('2026-12-11T10:00:00.000Z');
        const pkg = { Payload: { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: windowEnd.toISOString() }, PayloadJson: '{}', PayloadHashHex: 'aa' } as unknown as TelemetryPackage;
        await new DatabaseTelemetrySendPorts(SYSTEM, db.Provider).Enqueue(pkg, windowEnd, 'mj', ['Core', 'ConnectorRuns']);
        const marks = Object.fromEntries(db.Table(WATERMARK).map((r) => [r.SectionKey, (r.LastSentThrough as Date).toISOString()]));
        expect(marks).toEqual({ ConnectorRuns: consentAt.toISOString(), Core: windowEnd.toISOString() });
    });
});

describe('DatabaseTelemetrySendPorts StartSections', () => {
    it('writes the start of each new section as the system user and never moves a watermark backward', async () => {
        const db = seededDB();
        const later = new Date('2026-12-11T11:00:00.000Z');
        db.Seed(WATERMARK, [{ ID: 'W1', SectionKey: 'ConnectorRuns', LastSentThrough: later }]);
        const at = new Date('2026-12-11T10:23:00.000Z');
        await new DatabaseTelemetrySendPorts(SYSTEM, db.Provider).StartSections(new Map([['ConnectorRuns', at], ['NewSection', at]]));
        const marks = Object.fromEntries(db.Table(WATERMARK).map((r) => [r.SectionKey, (r.LastSentThrough as Date).toISOString()]));
        expect(marks).toEqual({ ConnectorRuns: later.toISOString(), NewSection: at.toISOString() });
        expect(db.Saves.map((s) => s.UserID)).toEqual([SYSTEM.ID]);
    });
});
