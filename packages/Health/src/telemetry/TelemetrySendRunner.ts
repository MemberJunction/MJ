import { ShareLayerPackager, StartOfCurrentUTCHour, SectionRowCounts, type TelemetryPackage } from './ShareLayerPackager';
import { LogError } from '@memberjunction/core';
import { ConsentTierSatisfies, type BaseTelemetrySink, type ConsentTier, type SinkAckResult } from './BaseTelemetrySink';
import type { BaseTelemetryPayloadProvider } from './BaseTelemetryPayloadProvider';
import { CheckStoredPackage } from './StoredPackageCheck';
import type { TelemetryConsentState } from './TelemetryConsentStore';
import type { MJTelemetryOutboundQueueEntity } from '@memberjunction/core-entities';

export const CORE_SECTION_KEY = 'Core';
/** Attempts before a package is dead-lettered; with the backoff below this covers about two days of receiver outage. */
export const MAX_DELIVERY_ATTEMPTS = 10;
/** First retry wait, doubled after each failed attempt. */
const BASE_BACKOFF_MS = 5 * 60_000;
/** Longest retry wait: one day, so a package is retried at least daily until dead-lettered. */
const MAX_BACKOFF_MS = 24 * 60 * 60_000;
/** The error text on a queued package that the current consent tier no longer covers. */
export const TIER_LOWERED_ERROR = 'Consent tier was lowered before delivery.';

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
    BuildPackage(tier: ConsentTier, request: { ToExclusive: Date; FromBySection: Record<string, Date | null> }): Promise<TelemetryPackage>;
    /** Sets the watermark of each listed section to its time, never moving one backward. */
    StartSections(starts: ReadonlyMap<string, Date>): Promise<void>;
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

/**
 * The start of each registered provider section that `tier` includes and that has no watermark yet: `buildAt`.
 * Gives no entries at tier Off.
 */
export function MissingSectionStarts(
    tier: ConsentTier,
    watermarks: Readonly<Record<string, Date | null>>,
    buildAt: Date,
    providers: readonly BaseTelemetryPayloadProvider[],
): Map<string, Date> {
    const starts = new Map<string, Date>();
    if (tier === 'Off') return starts;
    for (const provider of providers) {
        if (ConsentTierSatisfies(tier, provider.RequiredConsentTier) && !watermarks[provider.SectionKey]) starts.set(provider.SectionKey, buildAt);
    }
    return starts;
}

/** The watermarks with each target time applied. A watermark never moves backward. */
export function WatermarksMovedForward(
    watermarks: Readonly<Record<string, Date | null>>,
    targets: ReadonlyMap<string, Date>,
): Record<string, Date | null> {
    const moved: Record<string, Date | null> = { ...watermarks };
    for (const [key, at] of targets) {
        const current = moved[key];
        if (!current || current.getTime() < at.getTime()) moved[key] = at;
    }
    return moved;
}

async function queueNewPackage(ports: TelemetrySendPorts, tier: ConsentTier, now: Date): Promise<boolean> {
    const windowEnd = StartOfCurrentUTCHour(now);
    const stored = await ports.GetWatermarks();
    const starts = MissingSectionStarts(tier, stored, now, ShareLayerPackager.Instance.GetPayloadProviders());
    if (starts.size > 0) await ports.StartSections(starts);
    const pkg = await ports.BuildPackage(tier, { ToExclusive: windowEnd, FromBySection: WatermarksMovedForward(stored, starts) });
    if (!PackageHasRows(pkg)) return false;
    await ports.Enqueue(pkg, windowEnd, ports.Sink.SinkKey, [CORE_SECTION_KEY, ...Object.keys(pkg.Payload.Sections ?? {})]);
    return true;
}

/** Queues the new window. A failure is logged and gives false, so delivery of older items still runs. */
async function tryQueueNewPackage(ports: TelemetrySendPorts, tier: ConsentTier, now: Date): Promise<boolean> {
    try {
        return await queueNewPackage(ports, tier, now);
    } catch (error) {
        LogError(`Telemetry send: could not queue the new package: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}

/** The signing key, whether the receiver knows it, and the registered providers, shared by all items of one run. */
interface DeliveryState {
    Consent: TelemetryConsentState;
    Key: string;
    KeyRegistered: boolean;
    Providers: readonly BaseTelemetryPayloadProvider[];
}

/** Records the item as DeadLetter without a network call. */
async function deadLetter(ports: TelemetrySendPorts, item: TelemetryQueueItem, reason: string, now: Date): Promise<void> {
    const ack: SinkAckResult = { Success: false, StatusCode: 0, ErrorMessage: reason };
    const result: QueueAttemptResult = { Status: 'DeadLetter', AttemptCount: item.AttemptCount + 1, NextAttemptAt: now };
    await ports.RecordAttempt(item, ack, result, '{}', now);
}

/** Records that the receiver accepted the key. A failure is logged; the key is not sent again in this run. */
async function markKeyRegistered(ports: TelemetrySendPorts, state: DeliveryState): Promise<void> {
    state.KeyRegistered = true;
    try {
        await ports.MarkKeyRegistered();
    } catch {
        LogError('Telemetry send: could not record that the receiver accepted the signing key.');
    }
}

/**
 * Sends one queued package and records the attempt. True when the receiver accepted it.
 * A package above the current tier, or one that fails the stored package check, is dead-lettered with no network call.
 */
async function deliverOneItem(ports: TelemetrySendPorts, item: TelemetryQueueItem, state: DeliveryState, now: Date): Promise<boolean> {
    if (!ConsentTierSatisfies(state.Consent.ConsentTier, item.ConsentTier)) {
        await deadLetter(ports, item, TIER_LOWERED_ERROR, now);
        return false;
    }
    const check = CheckStoredPackage(item, state.Providers);
    if ('Reason' in check) {
        await deadLetter(ports, item, check.Reason, now);
        return false;
    }
    const pkg = check.Package;
    const ack = await ports.Sink.DeliverPackage(pkg, {
        InstallId: state.Consent.InstallID,
        SigningKeyHex: state.Key,
        SignatureHeader: ShareLayerPackager.Instance.SignPackage(pkg, state.Key),
        KeyRegistrationHex: state.KeyRegistered ? undefined : state.Key,
    });
    if (ack.Success && !state.KeyRegistered) await markKeyRegistered(ports, state);
    await ports.RecordAttempt(item, ack, NextQueueAttempt(item, ack, now), BuildManifestJSON(pkg), now);
    return ack.Success;
}

/** Delivers every due item, oldest first. An item that throws counts as failed and the loop goes on. */
async function deliverDueItems(ports: TelemetrySendPorts, consent: TelemetryConsentState, now: Date): Promise<{ Delivered: number; Failed: number }> {
    const state: DeliveryState = {
        Consent: consent,
        Key: await ports.GetSigningKeyHex(),
        KeyRegistered: consent.KeyRegistered,
        Providers: ShareLayerPackager.Instance.GetPayloadProviders(),
    };
    let delivered = 0;
    let failed = 0;
    for (const item of await ports.DueItems(now)) {
        try {
            if (await deliverOneItem(ports, item, state, now)) delivered++;
            else failed++;
        } catch {
            failed++;
            LogError(`Telemetry send: delivery of queue item ${item.ID} failed.`);
        }
    }
    return { Delivered: delivered, Failed: failed };
}

/** One run of the send job: build and queue the new window, then deliver what is due. Nothing at tier Off. */
export async function RunTelemetrySend(ports: TelemetrySendPorts, now: Date): Promise<TelemetrySendSummary> {
    const consent = await ports.GetConsent();
    if (consent.ConsentTier === 'Off') return { Skipped: true, Queued: false, Delivered: 0, Failed: 0 };
    const queued = await tryQueueNewPackage(ports, consent.ConsentTier, now);
    const result = await deliverDueItems(ports, consent, now);
    return { Skipped: false, Queued: queued, ...result };
}
