export type TelemetryConsentTier = 'Off' | 'HealthOnly' | 'HealthAndAggregatedUsage' | 'HealthAndMetadataEvents';

export interface TelemetryGetConsentInput {
    /** Unused. The operation reads the consent of this install. */
    IncludeQueue?: boolean;
}

export interface TelemetrySetConsentInput {
    ConsentTier: TelemetryConsentTier;
}

export interface TelemetryConsentOutput {
    ConsentTier: TelemetryConsentTier;
    InstallID: string;
    EndpointURL: string;
    /** True when MJ Central set the tier. The tier cannot be changed here. */
    ManagedByEnvironment: boolean;
    KeyRegistered: boolean;
    ConsentChangedAt: string | null;
    /** True when this server runs scheduled jobs. Without it nothing is sent. */
    SchedulerRunning: boolean;
    PendingCount: number;
    DeadLetterCount: number;
    LastDeliveredAt: string | null;
}
