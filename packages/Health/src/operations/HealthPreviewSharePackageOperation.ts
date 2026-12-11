import { RegisterClass } from '@memberjunction/global';
import { BaseRemotableOperation, RemoteOperationError, type IMetadataProvider, type RemoteOpServerContext, type UserInfo } from '@memberjunction/core';
import { ShareLayerPackager, SectionRowCounts, StartOfCurrentUTCHour } from '../telemetry/ShareLayerPackager';
import { ValidateTelemetrySchemaAllowlist } from '../telemetry/TelemetrySchemaDsl';
import { DatabaseTelemetrySendPorts } from '../telemetry/DatabaseTelemetrySendPorts';
import type { ConsentTier } from '../telemetry/BaseTelemetrySink';
import type { HealthPreviewSharePackageInput, HealthPreviewSharePackageOutput } from './types';
import { AuthorizeHealthOperation } from './auth-helper';
import { AuthorizeTelemetryConsent } from './telemetry-auth';
import { ResolveTelemetrySystemUser } from '../telemetry/TelemetrySystemUser';
import { PreviewWatermarks } from '../telemetry/TelemetryWatermarks';

@RegisterClass(BaseRemotableOperation, 'Health.PreviewSharePackage')
export class HealthPreviewSharePackageOperation extends BaseRemotableOperation<HealthPreviewSharePackageInput, HealthPreviewSharePackageOutput> {
    public readonly OperationKey = 'Health.PreviewSharePackage';
    public readonly RequiredScope = 'health:read';
    public readonly ExposeAsAgentTool = true;
    public readonly ExposeAsMCPTool = true;
    public readonly ToolDescription = 'Generates a deterministic dry-run preview of a Zero-Trust Opt-In Share Layer telemetry package without network transmission.';
    public readonly ToolInputSchema = {
        type: 'object',
        required: ['ConsentTier'],
        properties: {
            ConsentTier: {
                type: 'string',
                enum: ['Off', 'HealthOnly', 'HealthAndAggregatedUsage', 'HealthAndMetadataEvents'],
                description: 'Consent tier to preview',
            },
        },
    };

    /** Allowed for a user who passes the health rule or who may change the telemetry consent. */
    protected override async Authorize(_input: HealthPreviewSharePackageInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return (await AuthorizeHealthOperation(user, context?.provider)) || AuthorizeTelemetryConsent(user, context?.provider);
    }

    protected override async InternalExecute(
        input: HealthPreviewSharePackageInput,
        provider: IMetadataProvider,
        _user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<HealthPreviewSharePackageOutput> {
        if (!input?.ConsentTier || input.ConsentTier === 'Off') {
            throw new RemoteOperationError('INVALID_CONSENT_TIER', 'Cannot preview share package for consent tier "Off".');
        }

        // Builds what the hourly send would send after consent at this tier: same user, window end and watermarks.
        const tier = input.ConsentTier as ConsentTier;
        const ports = new DatabaseTelemetrySendPorts(await ResolveTelemetrySystemUser(provider), provider);
        const packager = ShareLayerPackager.Instance;
        const savedTier = (await ports.GetConsent()).ConsentTier;
        const buildAt = new Date();
        const pkg = await ports.BuildPackage(tier, {
            ToExclusive: StartOfCurrentUTCHour(buildAt),
            FromBySection: PreviewWatermarks(savedTier, tier, await ports.GetWatermarks(), buildAt, packager.GetPayloadProviders()),
        });
        const allowlistCompliant = packager
            .GetPayloadProviders()
            .every((p) => Object.values(p.Tables).every((t) => ValidateTelemetrySchemaAllowlist(t).Valid));

        return {
            ConsentTier: pkg.Payload.ConsentTier,
            GeneratedAtIso: pkg.Payload.GeneratedAtIso,
            PayloadHashHex: pkg.PayloadHashHex,
            PayloadJson: pkg.PayloadJson,
            HealthSignalsCount: pkg.Payload.HealthSignals?.Buckets?.length ?? 0,
            AggregatedUsageCount: pkg.Payload.AggregatedUsage?.Buckets?.length ?? 0,
            FeatureUsageCount: pkg.Payload.FeatureUsage?.DailyBuckets?.length ?? 0,
            SectionRowCounts: SectionRowCounts(pkg),
            AllowlistCompliant: allowlistCompliant,
        };
    }
}
