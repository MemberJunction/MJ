/**
 * Channel-specific runtime settings stored in
 * `MJ: AI Agent User Policy Communication Channels.SettingsJSON`.
 */
export interface IAgentUserPolicyCommunicationChannelSettings {
    /** Optional allow-list of trusted external sender addresses or E.164 phone numbers for this channel. */
    allowedSenders?: string[];

    /** Optional quiet-hours window during which autonomous replies defer or require approval. */
    quietHours?: {
        startTime?: string;
        endTime?: string;
        timezone?: string;
    };

    /** Optional maximum outbound messages per rolling 24-hour period before requiring approval. */
    maxDailyOutboundCount?: number;

    /** When true, outbound messages on this channel send on behalf of the agent identity rather than the user identity. */
    sendAsAgentIdentity?: boolean;

    /** Optional provider-specific non-secret channel toggles. */
    channelOptions?: Record<string, string | number | boolean | null>;
}
