import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTelemetryWatermarkEntity } from '@memberjunction/core-entities';
import { CONSENT_TIER_RANK, ConsentTierSatisfies, type ConsentTier } from './BaseTelemetrySink';
import type { BaseTelemetryPayloadProvider } from './BaseTelemetryPayloadProvider';
import { SaveOrThrow } from './TelemetryDbSupport';
import { CORE_SECTION_KEY, MissingSectionStarts, WatermarksMovedForward } from './TelemetrySendRunner';

const WATERMARK_ENTITY = 'MJ: Telemetry Watermarks';

/** Midnight UTC at the start of the day after `at`. */
export function StartOfNextUTCDay(at: Date): Date {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
}

/**
 * Where sending starts for each section that a rise in the consent tier newly includes. Sending
 * starts at consent time; nothing from before it is sent.
 * - A provider section that the new tier includes and the old tier did not starts at `consentAt`.
 * - The core health and usage section is sent as whole UTC days, and each rise adds detail to it,
 *   so it starts at the next UTC day.
 * Gives no entries when the tier does not rise.
 */
export function ConsentStartWatermarks(
    oldTier: ConsentTier,
    newTier: ConsentTier,
    consentAt: Date,
    providers: readonly BaseTelemetryPayloadProvider[],
): Map<string, Date> {
    const starts = new Map<string, Date>();
    if (CONSENT_TIER_RANK[newTier] <= CONSENT_TIER_RANK[oldTier]) return starts;
    starts.set(CORE_SECTION_KEY, StartOfNextUTCDay(consentAt));
    for (const provider of providers) {
        if (ConsentTierSatisfies(newTier, provider.RequiredConsentTier) && !ConsentTierSatisfies(oldTier, provider.RequiredConsentTier)) {
            starts.set(provider.SectionKey, consentAt);
        }
    }
    return starts;
}

/**
 * The watermarks the send job uses after consent at `previewTier`, built at `buildAt`. Each section the
 * preview tier newly includes starts at `buildAt` (core: the next UTC day), and each provider section
 * with no watermark starts at `buildAt`. A stored watermark never moves backward. Writes nothing.
 */
export function PreviewWatermarks(
    savedTier: ConsentTier,
    previewTier: ConsentTier,
    stored: Readonly<Record<string, Date | null>>,
    buildAt: Date,
    providers: readonly BaseTelemetryPayloadProvider[],
): Record<string, Date | null> {
    const afterConsent = WatermarksMovedForward(stored, ConsentStartWatermarks(savedTier, previewTier, buildAt, providers));
    return WatermarksMovedForward(afterConsent, MissingSectionStarts(previewTier, afterConsent, buildAt, providers));
}

/** The stored watermark rows by section key, read from the database. */
export async function LoadWatermarkRows(user: UserInfo, provider: IMetadataProvider): Promise<Map<string, MJTelemetryWatermarkEntity>> {
    const result = await RunView.FromMetadataProvider(provider).RunView<MJTelemetryWatermarkEntity>({
        EntityName: WATERMARK_ENTITY,
        ResultType: 'entity_object',
        BypassCache: true,
    }, user);
    if (!result.Success) throw new Error(`Could not load the telemetry watermarks: ${result.ErrorMessage}`);
    return new Map(result.Results.map((row) => [row.SectionKey, row]));
}

/** Sets the watermark of a section to `at`, creating the row when needed. A watermark never moves backward. */
export async function SaveWatermarkForward(
    existing: MJTelemetryWatermarkEntity | undefined,
    sectionKey: string,
    at: Date,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (existing?.LastSentThrough && new Date(existing.LastSentThrough).getTime() >= at.getTime()) return;
    const row = existing ?? await provider.GetEntityObject<MJTelemetryWatermarkEntity>(WATERMARK_ENTITY, user);
    if (!existing) {
        row.NewRecord();
        row.SectionKey = sectionKey;
    }
    row.LastSentThrough = at;
    await SaveOrThrow(row, 'telemetry watermark');
}

/** Moves each listed section's watermark forward to its time. */
export async function MoveWatermarksForward(targets: ReadonlyMap<string, Date>, user: UserInfo, provider: IMetadataProvider): Promise<void> {
    if (targets.size === 0) return;
    const existing = await LoadWatermarkRows(user, provider);
    for (const [key, at] of targets) await SaveWatermarkForward(existing.get(key), key, at, user, provider);
}
