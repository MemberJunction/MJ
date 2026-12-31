import env from 'env-var';
import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config({ quiet: true });

// SignalWire credentials are optional at the environment level so per-request credentials
// (MJ Credential Engine / Communication Senders) can supply them instead.

/** SignalWire Project ID (used as the Compatibility API AccountSid and Basic-auth username). */
export const SIGNALWIRE_PROJECT_ID = env.get('SIGNALWIRE_PROJECT_ID').default('').asString();

/** SignalWire API token (Basic-auth password). Secret. */
export const SIGNALWIRE_API_TOKEN = env.get('SIGNALWIRE_API_TOKEN').default('').asString();

/** The Space URL, e.g. `example.signalwire.com` (scheme optional). */
export const SIGNALWIRE_SPACE_URL = env.get('SIGNALWIRE_SPACE_URL').default('').asString();

/** Default sending number (E.164). */
export const SIGNALWIRE_PHONE_NUMBER = env.get('SIGNALWIRE_PHONE_NUMBER').default('').asString();

/** The space's webhook Signing Key, used to verify `X-SignalWire-Signature`. Secret. */
export const SIGNALWIRE_SIGNING_KEY = env.get('SIGNALWIRE_SIGNING_KEY').default('').asString();

/** Country calling code (digits, e.g. `1`) applied to stored numbers that carry no `+` country code. */
export const SIGNALWIRE_DEFAULT_COUNTRY_CODE = env.get('SIGNALWIRE_DEFAULT_COUNTRY_CODE').default('').asString();
