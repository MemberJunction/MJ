import env from 'env-var';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

/** VAPID subject URI (`mailto:...` or `https://...`) identifying the application server. */
export const VAPID_SUBJECT = env.get('VAPID_SUBJECT').default('').asString();

/** Base64url-encoded uncompressed P-256 VAPID public key (65 bytes decoded). */
export const VAPID_PUBLIC_KEY = env.get('VAPID_PUBLIC_KEY').default('').asString();

/** Base64url-encoded P-256 VAPID private key scalar (32 bytes decoded). */
export const VAPID_PRIVATE_KEY = env.get('VAPID_PRIVATE_KEY').default('').asString();

/** Default Web Push message Time-To-Live in seconds (24 hours). */
export const WEB_PUSH_DEFAULT_TTL_SECONDS = env.get('WEB_PUSH_DEFAULT_TTL_SECONDS').default('86400').asIntPositive();
