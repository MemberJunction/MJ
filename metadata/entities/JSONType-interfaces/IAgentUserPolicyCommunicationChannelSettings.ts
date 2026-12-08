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

    /**
     * Outbound reply identity for channels that distinguish between sending on behalf of the agent
     * versus sending as the owning user (e.g. legacy EmailChannelMode SendAsAgent vs SendAsUser).
     */
    replyIdentity?: 'Agent' | 'User';

    /**
     * Enables non-destructive inbox organization on the Email channel (create folders/labels,
     * move/file messages, archive, mark read/unread). Orthogonal to outbound `EmailChannelMode`
     * so an agent can organize an inbox even while outbound email remains `DraftOnly` or `ReadOnly`.
     * Fails closed to `false` when unset.
     */
    allowInboxOrganization?: boolean;

    /**
     * Enables moving messages to Trash (`DeleteMessage`, soft-delete only; never permanent delete)
     * on the Email channel. Subject to `RequireApprovalForDestructiveActions` unless explicitly
     * disabled on the user's policy. Fails closed to `false` when unset.
     */
    allowInboxDelete?: boolean;

    /** Optional provider-specific non-secret channel toggles. */
    channelOptions?: Record<string, string | number | boolean | null>;
}
