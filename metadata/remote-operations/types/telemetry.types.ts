export type TelemetryConsentTier = 'Off' | 'HealthOnly' | 'HealthAndAggregatedUsage' | 'HealthAndMetadataEvents';

/** The operation takes no input: it reads the consent of this install. */
export interface TelemetryGetConsentInput {}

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
