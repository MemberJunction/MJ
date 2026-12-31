import env from 'env-var';
import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config({ quiet: true });

// Telnyx credentials are optional at the environment level so per-request credentials
// (MJ Credential Engine / Communication Senders) can supply them instead.

/** Telnyx API v2 key (`KEY...`), sent as a Bearer token. Secret. */
export const TELNYX_API_KEY = env.get('TELNYX_API_KEY').default('').asString();

/** Default sending number (E.164). Optional when a messaging profile with a number pool is configured. */
export const TELNYX_PHONE_NUMBER = env.get('TELNYX_PHONE_NUMBER').default('').asString();

/** Messaging profile used to send (number pool / alphanumeric sender) and whose webhook CreateSubscription manages. */
export const TELNYX_MESSAGING_PROFILE_ID = env.get('TELNYX_MESSAGING_PROFILE_ID').default('').asString();

/** The account's webhook signing public key (base64 Ed25519, from the Telnyx portal: Account Settings > Keys & Credentials > Public Key). */
export const TELNYX_PUBLIC_KEY = env.get('TELNYX_PUBLIC_KEY').default('').asString();

/** Country calling code (digits, e.g. `1`) applied to stored numbers that carry no `+` country code. */
export const TELNYX_DEFAULT_COUNTRY_CODE = env.get('TELNYX_DEFAULT_COUNTRY_CODE').default('').asString();

/** Telnyx REST API base URL. Overridable for regional endpoints and tests. */
export const TELNYX_API_BASE_URL = env.get('TELNYX_API_BASE_URL').default('https://api.telnyx.com/v2').asString();

/**
 * Seconds a webhook's `telnyx-timestamp` may differ from the server clock before the delivery is treated as a replay.
 * 300s matches the tolerance Telnyx's own SDKs use.
 */
export const TELNYX_WEBHOOK_TOLERANCE_SECONDS = env.get('TELNYX_WEBHOOK_TOLERANCE_SECONDS').default('300').asIntPositive();
