/**
 * Non-secret runtime configuration stored in `MJ: Notetaker Types.DefaultConfiguration`
 * and `MJ: Notetaker Sessions.ConfigurationJSON`.
 */
export interface INotetakerConfiguration {
    /**
     * Optional organization-level allow-list of permitted `DisclosureMethod` values.
     * Organizations may disallow weaker methods (e.g. `Spoken Notice Confirmed By Owner`),
     * but disclosure itself can NEVER be disabled.
     */
    allowedDisclosureMethods?: Array<
        | 'Posted To Meeting'
        | 'Calendar Invite Notice'
        | 'In-Person Written Notice'
        | 'Spoken Notice Confirmed By Owner'
        | 'Automated Call Announcement'
    >;

    /** Default number of hours failed recording shards are retained for retry before janitor purge (default 24). */
    failedShardRetryHours?: number;

    /** Maximum shard payload size in bytes (cannot exceed the 2,097,152-byte / 2 MiB schema ceiling). */
    maxShardBytes?: number;

    /** Whether dual-track (Mic + System) capture is enabled when supported by the surface. */
    enableDualTrackCapture?: boolean;

    /** Whether live email/PII redaction runs before publishing enhanced notes. */
    redactEmailAddresses?: boolean;

    /** Optional domain-specific configuration keys consumed by `BaseNotetaker` subclasses. */
    domainOptions?: Record<string, string | number | boolean | null>;
}
