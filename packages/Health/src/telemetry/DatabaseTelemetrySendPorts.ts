import { RunInEntityTransaction, RunView, type BaseEntity, type IEntityDataProvider, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTelemetryAuditLogEntity, MJTelemetryOutboundQueueEntity, MJTelemetryWatermarkEntity } from '@memberjunction/core-entities';
import type { BaseTelemetrySink, ConsentTier, SinkAckResult } from './BaseTelemetrySink';
import { BlueCypressProductSink } from './BlueCypressProductSink';
import { LocalTelemetrySignalBridge } from './LocalTelemetrySignalBridge';
import { ShareLayerPackager, type TelemetryPackage } from './ShareLayerPackager';
import { TelemetryConsentStore, type TelemetryConsentState } from './TelemetryConsentStore';
import { CORE_SECTION_KEY, CoreWatermarkDate, type QueueAttemptResult, type TelemetryQueueItem, type TelemetrySendPorts } from './TelemetrySendRunner';

const WATERMARK_ENTITY = 'MJ: Telemetry Watermarks';
const QUEUE_ENTITY = 'MJ: Telemetry Outbound Queues';
const AUDIT_ENTITY = 'MJ: Telemetry Audit Logs';
/** Queue rows delivered per run; the rest wait for the next hourly run. */
const DUE_BATCH_SIZE = 50;
/** Longest error text kept in the local LastError column. */
const MAX_ERROR_LENGTH = 1000;

type TransactableProvider = IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>;

/** True when the provider can begin an entity transaction. */
function isTransactable(provider: IMetadataProvider): provider is TransactableProvider {
    return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

async function saveOrThrow(entity: BaseEntity, what: string): Promise<void> {
    if (!(await entity.Save())) throw new Error(`Could not save the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
}

/** The send job ports backed by the telemetry config, watermark, queue and audit tables. */
export class DatabaseTelemetrySendPorts implements TelemetrySendPorts {
    private consent: TelemetryConsentState | null = null;
    private sink: BaseTelemetrySink | null = null;

    constructor(private readonly user: UserInfo, private readonly provider: IMetadataProvider) {}

    /** The sink for the consent read by `GetConsent`. Throws when read before `GetConsent`. */
    public get Sink(): BaseTelemetrySink {
        if (!this.consent) throw new Error('DatabaseTelemetrySendPorts: call GetConsent before reading Sink.');
        if (!this.sink) this.sink = new BlueCypressProductSink({ EndpointUrl: this.consent.EndpointURL });
        return this.sink;
    }

    public async GetConsent(): Promise<TelemetryConsentState> {
        this.consent = await TelemetryConsentStore.Instance.GetState(this.user, this.provider);
        this.sink = null;
        return this.consent;
    }

    public async GetSigningKeyHex(): Promise<string> {
        return TelemetryConsentStore.Instance.GetSigningKeyHex(this.user, this.provider);
    }

    public async MarkKeyRegistered(): Promise<void> {
        await TelemetryConsentStore.Instance.MarkKeyRegistered(this.user, this.provider);
    }

    public async GetWatermarks(): Promise<Record<string, Date | null>> {
        const rv = RunView.FromMetadataProvider(this.provider);
        const result = await rv.RunView<{ SectionKey: MJTelemetryWatermarkEntity['SectionKey']; LastSentThrough: MJTelemetryWatermarkEntity['LastSentThrough'] }>({
            EntityName: WATERMARK_ENTITY,
            Fields: ['SectionKey', 'LastSentThrough'],
            ResultType: 'simple',
            BypassCache: true,
        }, this.user);
        if (!result.Success) throw new Error(`Could not load the telemetry watermarks: ${result.ErrorMessage}`);
        const watermarks: Record<string, Date | null> = {};
        for (const row of result.Results) watermarks[row.SectionKey] = row.LastSentThrough ? new Date(row.LastSentThrough) : null;
        return watermarks;
    }

    public async BuildPackage(tier: ConsentTier, request: { ToExclusive: Date; FromExclusiveBySection: Record<string, Date | null> }): Promise<TelemetryPackage> {
        return ShareLayerPackager.Instance.BuildPackageWithSectionsAsync(
            tier,
            { ...request, ContextUser: this.user, Provider: this.provider },
            LocalTelemetrySignalBridge.Instance,
            { CompletedDaysOnly: true, WatermarkDate: CoreWatermarkDate(request.FromExclusiveBySection[CORE_SECTION_KEY] ?? null), Now: request.ToExclusive },
        );
    }

    public async Enqueue(pkg: TelemetryPackage, windowEnd: Date, sinkKey: string, sectionKeys: string[]): Promise<void> {
        const tier = pkg.Payload.ConsentTier;
        if (tier === 'Off') throw new Error('A telemetry package at tier Off cannot be queued.');
        const existing = await this.loadWatermarkRows();
        await RunInEntityTransaction(isTransactable(this.provider) ? this.provider : null, async () => {
            const row = await this.provider.GetEntityObject<MJTelemetryOutboundQueueEntity>(QUEUE_ENTITY, this.user);
            row.NewRecord();
            row.SinkKey = sinkKey;
            row.ConsentTier = tier;
            row.PayloadJSON = pkg.PayloadJson;
            row.PayloadHash = pkg.PayloadHashHex;
            row.WindowEnd = windowEnd;
            row.Status = 'Pending';
            row.AttemptCount = 0;
            row.NextAttemptAt = windowEnd;
            await saveOrThrow(row, 'telemetry queue item');
            for (const key of sectionKeys) await this.saveWatermark(existing.get(key), key, windowEnd);
        });
    }

    public async DueItems(now: Date): Promise<TelemetryQueueItem[]> {
        const rv = RunView.FromMetadataProvider(this.provider);
        const result = await rv.RunView<MJTelemetryOutboundQueueEntity>({
            EntityName: QUEUE_ENTITY,
            ExtraFilter: `Status = 'Pending' AND NextAttemptAt <= '${now.toISOString()}'`,
            OrderBy: 'WindowEnd ASC',
            MaxRows: DUE_BATCH_SIZE,
            ResultType: 'entity_object',
            BypassCache: true,
        }, this.user);
        if (!result.Success) throw new Error(`Could not load the telemetry queue: ${result.ErrorMessage}`);
        return result.Results.map((row) => ({
            ID: row.ID,
            ConsentTier: row.ConsentTier,
            PayloadJSON: row.PayloadJSON,
            PayloadHash: row.PayloadHash,
            AttemptCount: row.AttemptCount,
        }));
    }

    public async RecordAttempt(item: TelemetryQueueItem, ack: SinkAckResult, result: QueueAttemptResult, manifestJSON: string, now: Date): Promise<void> {
        const row = await this.provider.GetEntityObject<MJTelemetryOutboundQueueEntity>(QUEUE_ENTITY, this.user);
        if (!(await row.Load(item.ID))) throw new Error('Could not load the telemetry queue item.');
        row.Status = result.Status;
        row.AttemptCount = result.AttemptCount;
        row.NextAttemptAt = result.NextAttemptAt;
        if (result.Status === 'Delivered') row.DeliveredAt = now;
        row.LastError = ack.Success ? null : (ack.ErrorMessage ?? `HTTP ${ack.StatusCode}`).slice(0, MAX_ERROR_LENGTH);
        await saveOrThrow(row, 'telemetry queue item');
        await this.saveAuditRow(row, ack, manifestJSON, now);
    }

    private async saveAuditRow(queueRow: MJTelemetryOutboundQueueEntity, ack: SinkAckResult, manifestJSON: string, now: Date): Promise<void> {
        const audit = await this.provider.GetEntityObject<MJTelemetryAuditLogEntity>(AUDIT_ENTITY, this.user);
        audit.NewRecord();
        audit.OutboundQueueID = queueRow.ID;
        audit.SinkKey = queueRow.SinkKey;
        audit.ConsentTier = queueRow.ConsentTier;
        audit.PayloadHash = queueRow.PayloadHash;
        audit.ManifestJSON = manifestJSON;
        audit.DispatchedAt = now;
        audit.StatusCode = ack.StatusCode;
        audit.Success = ack.Success;
        await saveOrThrow(audit, 'telemetry audit log');
    }

    private async loadWatermarkRows(): Promise<Map<string, MJTelemetryWatermarkEntity>> {
        const rv = RunView.FromMetadataProvider(this.provider);
        const result = await rv.RunView<MJTelemetryWatermarkEntity>({
            EntityName: WATERMARK_ENTITY,
            ResultType: 'entity_object',
            BypassCache: true,
        }, this.user);
        if (!result.Success) throw new Error(`Could not load the telemetry watermarks: ${result.ErrorMessage}`);
        return new Map(result.Results.map((row) => [row.SectionKey, row]));
    }

    private async saveWatermark(existing: MJTelemetryWatermarkEntity | undefined, sectionKey: string, windowEnd: Date): Promise<void> {
        const row = existing ?? await this.provider.GetEntityObject<MJTelemetryWatermarkEntity>(WATERMARK_ENTITY, this.user);
        if (!existing) {
            row.NewRecord();
            row.SectionKey = sectionKey;
        }
        row.LastSentThrough = windowEnd;
        await saveOrThrow(row, 'telemetry watermark');
    }
}
