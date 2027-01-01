/**
 * @fileoverview The subset of SignalWire Compatibility (LaML) REST API wire shapes the provider reads. Fields are
 * optional because every carrier payload is treated as untrusted input.
 *
 * @module @memberjunction/communication-signalwire
 */

/** A message resource (`/Messages/{Sid}.json`, items of `/Messages.json`). */
export interface SignalWireMessageRecord {
    sid?: string;
    account_sid?: string;
    from?: string | null;
    to?: string | null;
    body?: string | null;
    direction?: 'inbound' | 'outbound-api' | 'outbound-call' | 'outbound-reply' | string;
    status?: string;
    num_media?: string | number | null;
    num_segments?: string | number | null;
    date_created?: string | null;
    date_sent?: string | null;
    error_code?: number | string | null;
    error_message?: string | null;
}

/** `GET /Messages.json` page. */
export interface SignalWireMessageList {
    messages?: SignalWireMessageRecord[];
}

/** An incoming phone number resource. */
export interface SignalWireIncomingPhoneNumber {
    sid?: string;
    phone_number?: string;
    sms_url?: string | null;
    sms_method?: string | null;
}

/** `GET /IncomingPhoneNumbers.json` page. */
export interface SignalWireIncomingPhoneNumberList {
    incoming_phone_numbers?: SignalWireIncomingPhoneNumber[];
}

/** Compatibility API error body. */
export interface SignalWireApiError {
    code?: number | string;
    message?: string;
    more_info?: string;
    status?: number;
}

/** One inbound MMS attachment, normalized. */
export interface SignalWireInboundMedia {
    Url: string;
    ContentType: string | null;
}

/** What {@link NormalizedNotification.RawData} carries for a SignalWire inbound message. */
export interface SignalWireInboundNotificationData {
    MessageSid: string | null;
    AccountSid: string | null;
    Media: SignalWireInboundMedia[];
    /** Every form field SignalWire posted (cXML webhook parameters). */
    Params: Record<string, string>;
}
