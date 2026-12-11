import { ShareLayerPackager, StartOfCurrentUTCHour, SectionRowCounts, type TelemetryPackage, type TelemetryPackagePayload } from './ShareLayerPackager';
import type { BaseTelemetrySink, ConsentTier, SinkAckResult } from './BaseTelemetrySink';
import type { TelemetryConsentState } from './TelemetryConsentStore';
import type { MJTelemetryOutboundQueueEntity } from '@memberjunction/core-entities';

export const CORE_SECTION_KEY = 'Core';
/** Attempts before a package is dead-lettered; with the backoff below this covers about two days of receiver outage. */
export const MAX_DELIVERY_ATTEMPTS = 10;
/** First retry wait, doubled after each failed attempt. */
const BASE_BACKOFF_MS = 5 * 60_000;
/** Longest retry wait: one day, so a package is retried at least daily until dead-lettered. */
const MAX_BACKOFF_MS = 24 * 60 * 60_000;

/** One queued package waiting for delivery. */
export interface TelemetryQueueItem {
    ID: string;
    ConsentTier: MJTelemetryOutboundQueueEntity['ConsentTier'];
    PayloadJSON: string;
    PayloadHash: string;
    AttemptCount: number;
}

/** The queue state after one delivery attempt. */
export interface QueueAttemptResult {
    Status: MJTelemetryOutboundQueueEntity['Status'];
    NextAttemptAt: Date;
    AttemptCount: number;
}

/** Everything the send job reads and writes. The database version is `DatabaseTelemetrySendPorts`. */
export interface TelemetrySendPorts {
    GetConsent(): Promise<TelemetryConsentState>;
    GetSigningKeyHex(): Promise<string>;
    GetWatermarks(): Promise<Record<string, Date | null>>;
    BuildPackage(tier: ConsentTier, request: { ToExclusive: Date; FromExclusiveBySection: Record<string, Date | null> }): Promise<TelemetryPackage>;
    /** Queues the package and moves the watermarks of its sections to windowEnd, in one transaction. */
    Enqueue(pkg: TelemetryPackage, windowEnd: Date, sinkKey: string, sectionKeys: string[]): Promise<void>;
    DueItems(now: Date): Promise<TelemetryQueueItem[]>;
    RecordAttempt(item: TelemetryQueueItem, ack: SinkAckResult, result: QueueAttemptResult, manifestJSON: string, now: Date): Promise<void>;
    MarkKeyRegistered(): Promise<void>;
    Sink: BaseTelemetrySink;
}

/** The result of one run of the send job. */
export interface TelemetrySendSummary {
    Skipped: boolean;
    Queued: boolean;
    Delivered: number;
    Failed: number;
}

/** The queue state after an attempt: delivered, retried later with backoff, or dead-lettered after the last attempt. */
export function NextQueueAttempt(item: TelemetryQueueItem, ack: SinkAckResult, now: Date): QueueAttemptResult {
    const attemptCount = item.AttemptCount + 1;
    if (ack.Success) return { Status: 'Delivered', AttemptCount: attemptCount, NextAttemptAt: now };
    if (attemptCount >= MAX_DELIVERY_ATTEMPTS) return { Status: 'DeadLetter', AttemptCount: attemptCount, NextAttemptAt: now };
    const waitMs = ack.RetryAfterSeconds !== undefined
        ? ack.RetryAfterSeconds * 1000
        : Math.min(BASE_BACKOFF_MS * 2 ** (attemptCount - 1), MAX_BACKOFF_MS);
    return { Status: 'Pending', AttemptCount: attemptCount, NextAttemptAt: new Date(now.getTime() + waitMs) };
}

interface PackageManifest {
    ConsentTier: ConsentTier;
    HealthSignals: number;
    AggregatedUsage: number;
    FeatureUsage: number;
    Sections: Record<string, number>;
}

function buildManifest(pkg: TelemetryPackage): PackageManifest {
    return {
        ConsentTier: pkg.Payload.ConsentTier,
        HealthSignals: pkg.Payload.HealthSignals?.Buckets.length ?? 0,
        AggregatedUsage: pkg.Payload.AggregatedUsage?.Buckets.length ?? 0,
        FeatureUsage: pkg.Payload.FeatureUsage?.DailyBuckets.length ?? 0,
        Sections: SectionRowCounts(pkg),
    };
}

/** The audit manifest of a package: the tier and row counts only. */
export function BuildManifestJSON(pkg: TelemetryPackage): string {
    return JSON.stringify(buildManifest(pkg));
}

/** True when the package holds at least one row. */
export function PackageHasRows(pkg: TelemetryPackage): boolean {
    const manifest = buildManifest(pkg);
    const sectionRows = Object.values(manifest.Sections).reduce((a, b) => a + b, 0);
    return manifest.HealthSignals + manifest.AggregatedUsage + manifest.FeatureUsage + sectionRows > 0;
}

/** The last full UTC day already sent, given the Core watermark. Undefined before the first send. */
export function CoreWatermarkDate(core: Date | null): string | undefined {
    if (!core) return undefined;
    const d = new Date(Date.UTC(core.getUTCFullYear(), core.getUTCMonth(), core.getUTCDate() - 1));
    return d.toISOString().slice(0, 10);
}

async function queueNewPackage(ports: TelemetrySendPorts, tier: ConsentTier, now: Date): Promise<boolean> {
    const windowEnd = StartOfCurrentUTCHour(now);
    const pkg = await ports.BuildPackage(tier, { ToExclusive: windowEnd, FromExclusiveBySection: await ports.GetWatermarks() });
    if (!PackageHasRows(pkg)) return false;
    await ports.Enqueue(pkg, windowEnd, ports.Sink.SinkKey, [CORE_SECTION_KEY, ...Object.keys(pkg.Payload.Sections ?? {})]);
    return true;
}

function packageFromQueueItem(item: TelemetryQueueItem): TelemetryPackage {
    const payload: TelemetryPackagePayload = JSON.parse(item.PayloadJSON);
    return { Payload: payload, PayloadJson: item.PayloadJSON, PayloadHashHex: item.PayloadHash };
}

async function deliverDueItems(ports: TelemetrySendPorts, consent: TelemetryConsentState, now: Date): Promise<{ Delivered: number; Failed: number }> {
    const key = await ports.GetSigningKeyHex();
    let keyRegistered = consent.KeyRegistered;
    let delivered = 0;
    let failed = 0;
    for (const item of await ports.DueItems(now)) {
        const pkg = packageFromQueueItem(item);
        const ack = await ports.Sink.DeliverPackage(pkg, {
            InstallId: consent.InstallID,
            SigningKeyHex: key,
            SignatureHeader: ShareLayerPackager.Instance.SignPackage(pkg, key),
            KeyRegistrationHex: keyRegistered ? undefined : key,
        });
        await ports.RecordAttempt(item, ack, NextQueueAttempt(item, ack, now), BuildManifestJSON(pkg), now);
        if (ack.Success) delivered++;
        else failed++;
        if (ack.Success && !keyRegistered) {
            await ports.MarkKeyRegistered();
            keyRegistered = true;
        }
    }
    return { Delivered: delivered, Failed: failed };
}

/** One run of the send job: build and queue the new window, then deliver what is due. Nothing at tier Off. */
export async function RunTelemetrySend(ports: TelemetrySendPorts, now: Date): Promise<TelemetrySendSummary> {
    const consent = await ports.GetConsent();
    if (consent.ConsentTier === 'Off') return { Skipped: true, Queued: false, Delivered: 0, Failed: 0 };
    const queued = await queueNewPackage(ports, consent.ConsentTier, now);
    const result = await deliverDueItems(ports, consent, now);
    return { Skipped: false, Queued: queued, ...result };
}
