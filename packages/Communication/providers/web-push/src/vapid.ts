import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Canonical browser Web Push service host suffixes permitted by default (SSRF defense-in-depth). */
export const DEFAULT_ALLOWED_WEB_PUSH_HOST_SUFFIXES: readonly string[] = [
  '.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
  '.webpush.apple.com',
];

const UNCOMPRESSED_P256_PUBLIC_KEY_BYTES = 65; // 0x04 prefix + 32-byte X + 32-byte Y (SEC 1 uncompressed P-256 point)
const P256_COORDINATE_BYTES = 32; // 256-bit NIST P-256 scalar/coordinate length in bytes
const AUTH_SECRET_BYTES = 16; // RFC 8291 §3.3 128-bit authentication secret
const AES_GCM_KEY_BYTES = 16; // RFC 8291 §3.4 AES-128-GCM content encryption key length
const AES_GCM_NONCE_BYTES = 12; // RFC 8291 §3.4 96-bit AES-GCM nonce length
const AES_GCM_SALT_BYTES = 16; // RFC 8188 §2.1 128-bit random salt length
const RECORD_SIZE_BYTES = 4096; // RFC 8188 record size (4 KiB push service payload ceiling)
const MAX_PLAINTEXT_BYTES = 3993; // 4096 - 86 byte RFC 8188 header - 16 byte GCM tag - 1 byte 0x02 delimiter
const DEFAULT_VAPID_JWT_EXPIRY_SECONDS = 12 * 3600; // RFC 8292 §2 recommends <= 24h; 12h balances clock skew and replay risk
const MAX_VAPID_JWT_EXPIRY_SECONDS = 24 * 3600; // RFC 8292 §2 hard upper bound (24 hours)

export interface WebPushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Decodes a base64url string (with or without padding) into a Buffer. */
export function DecodeBase64Url(input: string): Buffer {
  const trimmed = input.trim();
  const base64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (base64.length % 4)) % 4;
  return Buffer.from(base64 + '='.repeat(padLen), 'base64');
}

/** Encodes a Buffer/Uint8Array into unpadded base64url. */
export function EncodeBase64Url(bytes: Uint8Array): string {
  const s = Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 61) end--;
  return s.slice(0, end);
}

/**
 * Validates that a Web Push subscription endpoint is a public HTTPS URL targeting an allowlisted
 * browser push service host (SSRF protection). Rejects non-HTTPS schemes, embedded credentials,
 * localhost, private/reserved IP literals, and non-allowlisted domains.
 */
export function ValidateWebPushEndpointUrl(
  endpoint: string,
  allowedHostSuffixes: readonly string[] = DEFAULT_ALLOWED_WEB_PUSH_HOST_SUFFIXES,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error('Invalid Web Push endpoint URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Web Push endpoint must use https.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Web Push endpoint must not contain embedded credentials.');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error(`Web Push endpoint host '${hostname}' is not permitted.`);
  }
  const ipVersion = isIP(hostname);
  if (ipVersion === 4 && isPrivateOrReservedIpv4(hostname)) {
    throw new Error(`Web Push endpoint IP '${hostname}' is not permitted.`);
  }
  if (ipVersion === 6 && isPrivateOrReservedIpv6(hostname)) {
    throw new Error(`Web Push endpoint IP '${hostname}' is not permitted.`);
  }
  if (ipVersion !== 0) {
    throw new Error('Web Push endpoint must use a push service domain name, not a raw IP literal.');
  }
  if (!matchesAllowedHostSuffix(hostname, allowedHostSuffixes)) {
    throw new Error(`Web Push endpoint host '${hostname}' is not an allowed push service domain.`);
  }
  return parsed;
}

/**
 * Resolves the endpoint hostname via DNS and verifies that every returned IP address is
 * public (defense against DNS rebinding and internal split-horizon redirects).
 */
export async function AssertPublicResolvedPushHost(
  hostname: string,
  lookupFn: typeof dnsLookup = dnsLookup,
): Promise<void> {
  const records = await lookupFn(hostname, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`Web Push endpoint host '${hostname}' did not resolve to any IP address.`);
  }
  for (const record of records) {
    const addr = record.address.trim();
    const version = isIP(addr);
    if (version === 4 && isPrivateOrReservedIpv4(addr)) {
      throw new Error(`Web Push endpoint host '${hostname}' resolved to a non-public IPv4 address.`);
    }
    if (version === 6 && isPrivateOrReservedIpv6(addr)) {
      throw new Error(`Web Push endpoint host '${hostname}' resolved to a non-public IPv6 address.`);
    }
  }
}

/** Validates VAPID subject (`mailto:...` or `https://...`) and P-256 key lengths. */
export function ValidateVapidKeys(subject: string, publicKey: string, privateKey: string): void {
  const trimmedSubject = subject.trim();
  if (!trimmedSubject.startsWith('mailto:') && !trimmedSubject.startsWith('https://')) {
    throw new Error('VAPID subject must start with "mailto:" or "https://".');
  }
  const pubBytes = DecodeBase64Url(publicKey);
  if (pubBytes.length !== UNCOMPRESSED_P256_PUBLIC_KEY_BYTES || pubBytes[0] !== 0x04) {
    throw new Error('VAPID public key must be a 65-byte uncompressed P-256 key in base64url.');
  }
  const privBytes = DecodeBase64Url(privateKey);
  if (privBytes.length !== P256_COORDINATE_BYTES) {
    throw new Error('VAPID private key must be a 32-byte P-256 scalar in base64url.');
  }
}

/**
 * Builds an RFC 8292 VAPID `Authorization` header (`vapid t=<es256-jwt>, k=<publicKey>`)
 * scoped to the push endpoint's origin (`aud`).
 */
export function BuildVapidAuthorizationHeader(
  endpointUrl: URL,
  subject: string,
  publicKeyBase64Url: string,
  privateKeyBase64Url: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  expirySeconds: number = DEFAULT_VAPID_JWT_EXPIRY_SECONDS,
): string {
  ValidateVapidKeys(subject, publicKeyBase64Url, privateKeyBase64Url);
  const clampedExpiry = Math.min(MAX_VAPID_JWT_EXPIRY_SECONDS, Math.max(60, Math.floor(expirySeconds)));

  const headerB64 = EncodeBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'));
  const payloadB64 = EncodeBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: endpointUrl.origin,
        exp: nowSeconds + clampedExpiry,
        sub: subject.trim(),
      }),
      'utf8',
    ),
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const pubBytes = DecodeBase64Url(publicKeyBase64Url);
  const privBytes = DecodeBase64Url(privateKeyBase64Url);
  const privateKeyObj = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: EncodeBase64Url(pubBytes.subarray(1, 1 + P256_COORDINATE_BYTES)),
      y: EncodeBase64Url(pubBytes.subarray(1 + P256_COORDINATE_BYTES, UNCOMPRESSED_P256_PUBLIC_KEY_BYTES)),
      d: EncodeBase64Url(privBytes),
    },
    format: 'jwk',
  });

  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363',
  });

  const jwt = `${signingInput}.${EncodeBase64Url(signature)}`;
  return `vapid t=${jwt}, k=${publicKeyBase64Url.trim()}`;
}

/**
 * Encrypts a UTF-8 Web Push payload using RFC 8291 (`aes128gcm`) content encryption
 * for the subscriber's P-256 `p256dh` public key and `auth` secret.
 */
export function EncryptWebPushPayload(
  plaintext: string,
  subscriberPublicKeyBase64Url: string,
  authSecretBase64Url: string,
): Buffer {
  const plaintextBuf = Buffer.from(plaintext, 'utf8');
  if (plaintextBuf.length > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Web Push payload (${plaintextBuf.length} bytes) exceeds RFC 8291 limit (${MAX_PLAINTEXT_BYTES} bytes).`);
  }

  const uaPublic = DecodeBase64Url(subscriberPublicKeyBase64Url);
  if (uaPublic.length !== UNCOMPRESSED_P256_PUBLIC_KEY_BYTES || uaPublic[0] !== 0x04) {
    throw new Error('Subscriber p256dh key must be a 65-byte uncompressed P-256 public key.');
  }
  const authSecret = DecodeBase64Url(authSecretBase64Url);
  if (authSecret.length !== AUTH_SECRET_BYTES) {
    throw new Error('Subscriber auth secret must be 16 bytes.');
  }

  const asEcdh = createECDH('prime256v1');
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey();
  const ecdhSecret = asEcdh.computeSecret(uaPublic);

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, P256_COORDINATE_BYTES));

  // RFC 8291 §3.4: CEK (16 bytes) and Nonce (12 bytes) from IKM + 16-byte random salt
  const salt = randomBytes(AES_GCM_SALT_BYTES);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), AES_GCM_KEY_BYTES));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), AES_GCM_NONCE_BYTES));

  const paddedPlaintext = Buffer.concat([plaintextBuf, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(paddedPlaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // RFC 8188 §2.1 header: salt (16) || rs (4 BE) || idlen (1) || keyid (asPublic, 65)
  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(RECORD_SIZE_BYTES, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic]);

  return Buffer.concat([header, ciphertext, authTag]);
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function matchesAllowedHostSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const lowerHost = hostname.toLowerCase();
  return suffixes.some((rawSuffix) => {
    const suffix = rawSuffix.trim().toLowerCase();
    if (!suffix) return false;
    if (suffix.startsWith('.')) {
      return lowerHost.endsWith(suffix) && lowerHost.length > suffix.length;
    }
    return lowerHost === suffix || lowerHost.endsWith(`.${suffix}`);
  });
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb') ||
    lower.startsWith('fec') ||
    lower.startsWith('fed') ||
    lower.startsWith('fee') ||
    lower.startsWith('fef') ||
    lower.startsWith('ff') ||
    lower.startsWith('64:ff9b:') ||
    lower.startsWith('::ffff:') ||
    lower.startsWith('0:0:0:0:0:ffff:')
  ) {
    return true;
  }
  return false;
}
