/**
 * @fileoverview The subset of Telnyx API v2 wire shapes the provider reads. Fields are optional because the provider
 * treats every carrier payload as untrusted input.
 *
 * @module @memberjunction/communication-telnyx
 */

/** A phone-number endpoint inside a Telnyx message (`from`, `to[]`, `cc[]`). */
export interface TelnyxMessageEndpoint {
    phone_number?: string;
    carrier?: string;
    line_type?: string;
    status?: string;
}

/** One MMS media item. */
export interface TelnyxMessageMedia {
    url?: string;
    content_type?: string | null;
    size?: number | null;
    hash_sha256?: string | null;
}

/** A Telnyx message record (send response `data`, retrieve response `data`, webhook `data.payload`). */
export interface TelnyxMessageRecord {
    id?: string;
    record_type?: string;
    direction?: 'inbound' | 'outbound' | string;
    type?: 'SMS' | 'MMS' | string;
    messaging_profile_id?: string | null;
    from?: TelnyxMessageEndpoint;
    to?: TelnyxMessageEndpoint[];
    cc?: TelnyxMessageEndpoint[];
    text?: string | null;
    subject?: string | null;
    media?: TelnyxMessageMedia[];
    received_at?: string | null;
    sent_at?: string | null;
    completed_at?: string | null;
}

/** A Telnyx webhook envelope (API v2). */
export interface TelnyxWebhookEnvelope {
    data?: {
        record_type?: string;
        id?: string;
        event_type?: string;
        occurred_at?: string;
        payload?: TelnyxMessageRecord;
    };
    meta?: {
        attempt?: number;
        delivered_to?: string;
    };
}

/** A Telnyx API error item. */
export interface TelnyxApiError {
    code?: string;
    title?: string;
    detail?: string;
}

/** Telnyx's `{ data }` / `{ errors }` response envelope. */
export interface TelnyxApiResponse<T> {
    data?: T;
    errors?: TelnyxApiError[];
}

/** A phone number record from `GET /v2/phone_numbers`. */
export interface TelnyxPhoneNumberRecord {
    id?: string;
    phone_number?: string;
    messaging_profile_id?: string | null;
}

/** A messaging profile record from `PATCH /v2/messaging_profiles/{id}`. */
export interface TelnyxMessagingProfileRecord {
    id?: string;
    name?: string;
    webhook_url?: string | null;
    webhook_api_version?: string | null;
}

/** One inbound MMS attachment, normalized. */
export interface TelnyxInboundMedia {
    Url: string;
    ContentType: string | null;
    SizeBytes: number | null;
}

/** What {@link NormalizedNotification.RawData} carries for a Telnyx inbound message. */
export interface TelnyxInboundNotificationData {
    EventType: string;
    EventID: string | null;
    MessageType: string | null;
    MessagingProfileID: string | null;
    Media: TelnyxInboundMedia[];
    Payload: TelnyxMessageRecord;
}
