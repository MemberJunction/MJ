import { BaseSingleton } from '@memberjunction/global';
import { Metadata, RegisterForStartup, type IMetadataProvider, type IStartupSink, type UserInfo } from '@memberjunction/core';
import { ReadEnvironmentConsent, TelemetryConsentStore } from './TelemetryConsentStore';
import { ResolveTelemetrySystemUser } from './TelemetrySystemUser';

/**
 * At server start, applies the telemetry consent that MJ Central sets through environment variables:
 * the tier on the config row, the start of each newly included section, and the send job status, as
 * the system user. Does nothing when the variables are not set.
 */
@RegisterForStartup({ description: 'Applies the telemetry consent that MJ Central sets', severity: 'error' })
export class TelemetryConsentStartup extends BaseSingleton<TelemetryConsentStartup> implements IStartupSink {
    protected constructor() {
        super();
    }

    public static get Instance(): TelemetryConsentStartup {
        return super.getInstance<TelemetryConsentStartup>();
    }

    public async HandleStartup(_contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (!ReadEnvironmentConsent(process.env)) return;
        const md = provider ?? Metadata.Provider;
        await TelemetryConsentStore.Instance.ApplyEnvironmentConsent(await ResolveTelemetrySystemUser(md), md);
    }
}
