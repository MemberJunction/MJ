import { BaseTelemetrySink, DefaultTelemetryHttpTransport, type SinkAckResult, type SinkExecutionContext, type TelemetryHttpTransport } from './BaseTelemetrySink';
import type { TelemetryPackage } from './ShareLayerPackager';
import { AssertTelemetryEndpointURL } from './TelemetryEndpoint';

/** Configuration options for {@link BlueCypressProductSink}. */
export interface BlueCypressProductSinkOptions {
    EndpointUrl: string;
    Transport?: TelemetryHttpTransport;
    TimeoutMs?: number;
}

/**
 * Sends packages to the MJ telemetry receiver, the one address for all MJ telemetry.
 * The address must be https; http is allowed only for a loopback host.
 */
export class BlueCypressProductSink extends BaseTelemetrySink {
    public readonly SinkKey = 'bluecypress-product';
    public readonly DisplayName = 'MemberJunction Telemetry Receiver';
    public readonly RequiredConsentTier = 'HealthOnly' as const;
    public readonly BatchCadenceMinutes = 60;

    private readonly endpointUrl: string;
    private readonly transport: TelemetryHttpTransport;
    private readonly timeoutMs: number;

    constructor(options: BlueCypressProductSinkOptions) {
        super();
        if (!options?.EndpointUrl) throw new Error('BlueCypressProductSink: EndpointUrl is required.');
        this.endpointUrl = AssertTelemetryEndpointURL(options.EndpointUrl);
        this.transport = options.Transport ?? DefaultTelemetryHttpTransport;
        this.timeoutMs = options.TimeoutMs ?? 30_000;
    }

    /** Posts the package JSON with the signature headers. Adds the key registration header only when the context has one. */
    public async DeliverPackage(pkg: TelemetryPackage, context: SinkExecutionContext): Promise<SinkAckResult> {
        const headers: Record<string, string> = {
            'content-type': 'application/json',
            'x-mj-install-id': context.InstallId,
            'x-mj-consent-tier': pkg.Payload.ConsentTier,
            'x-mj-payload-sha256': pkg.PayloadHashHex,
            'x-mj-signature': context.SignatureHeader ?? '',
        };
        if (context.KeyRegistrationHex) headers['x-mj-key-registration'] = context.KeyRegistrationHex;
        return this.PostJson(this.transport, this.endpointUrl, headers, pkg.PayloadJson, this.timeoutMs);
    }
}
