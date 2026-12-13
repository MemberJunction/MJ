/**
 * Provider-specific configuration stored in `MJ: Communication Subscriptions.Configuration`.
 * Never stores secrets or raw webhook tokens (verification hashes live in `ClientStateHash`,
 * and provider credentials are referenced via `CredentialID`).
 */
export interface ICommunicationSubscriptionConfiguration {
    /** Provider resource path or folder watched (e.g. Graph `me/mailFolders('Inbox')/messages` or Gmail label IDs). */
    resourcePath?: string;

    /** Event / change types subscribed to (e.g. `['created']`, `['sms.inbound']`). */
    changeTypes?: string[];

    /** Optional Pub/Sub topic or queue ARN for push-based providers (e.g. Gmail Watch topicName). */
    pushTopic?: string;

    /** Provider cursor / history ID for incremental delta catch-up after reconnects. */
    historyCursor?: string;

    /** Renewal lead time in minutes prior to `ExpiresAt` (default 60). */
    renewBeforeMinutes?: number;

    /** Optional provider-specific non-secret key/value options. */
    providerOptions?: Record<string, string | number | boolean | null>;
}
