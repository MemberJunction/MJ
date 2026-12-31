/**
 * @fileoverview Pure Ed25519 verification of Telnyx webhook signatures (API v2), using Node's built-in `node:crypto`.
 *
 * Telnyx signs every webhook with the account's Ed25519 key pair and sends:
 * - `telnyx-signature-ed25519`: base64 signature over `${telnyx-timestamp}|${raw request body}`;
 * - `telnyx-timestamp`: Unix seconds at signing.
 *
 * The receiver verifies with the account's public key (base64 of the raw 32-byte key, as shown in the Telnyx portal)
 * and rejects deliveries whose timestamp is outside a tolerance window, so a captured webhook cannot be replayed later.
 *
 * @module @memberjunction/communication-telnyx
 */

import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/** Ed25519 public keys are 32 bytes (RFC 8032 §5.1.5). */
const ED25519_PUBLIC_KEY_BYTES = 32;
/** Ed25519 signatures are 64 bytes (RFC 8032 §5.1.6). */
const ED25519_SIGNATURE_BYTES = 64;
/** DER SubjectPublicKeyInfo header for an Ed25519 key (RFC 8410 §4): SEQUENCE { AlgorithmIdentifier id-Ed25519, BIT STRING }. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Lower-cased header names Telnyx uses for webhook signing. */
export const TELNYX_SIGNATURE_HEADER = 'telnyx-signature-ed25519';
export const TELNYX_TIMESTAMP_HEADER = 'telnyx-timestamp';

/** Why a signature check failed (never includes key material). */
export type TelnyxSignatureFailureReason =
    | 'missing-public-key'
    | 'invalid-public-key'
    | 'missing-signature'
    | 'invalid-signature-encoding'
    | 'missing-timestamp'
    | 'invalid-timestamp'
    | 'stale-timestamp'
    | 'invalid-tolerance'
    | 'signature-mismatch';

/** Outcome of {@link VerifyTelnyxWebhookSignature}. */
export interface TelnyxSignatureVerification {
    Valid: boolean;
    /** Present when `Valid` is false. */
    Reason?: TelnyxSignatureFailureReason;
}

/** Inputs to {@link VerifyTelnyxWebhookSignature}. */
export interface TelnyxSignatureInput {
    /** The exact raw request body. Prefer `RawBodyBuffer` when the transport kept the bytes. */
    RawBody: string;
    RawBodyBuffer?: Uint8Array;
    /** `telnyx-signature-ed25519` header value. */
    Signature: string | null | undefined;
    /** `telnyx-timestamp` header value (Unix seconds). */
    Timestamp: string | null | undefined;
    /** The account's public key: base64 raw 32 bytes, base64 DER SPKI, or a PEM `PUBLIC KEY` block. */
    PublicKey: string | null | undefined;
    /** Allowed clock difference, in seconds, before the delivery is treated as a replay. */
    ToleranceSeconds: number;
    /** Current Unix time in seconds (injectable for tests). */
    NowSeconds?: number;
}

/**
 * Verifies a Telnyx webhook's Ed25519 signature and replay window. Pure and total: never throws, never logs.
 */
export function VerifyTelnyxWebhookSignature(input: TelnyxSignatureInput): TelnyxSignatureVerification {
    const key = parseTelnyxPublicKey(input.PublicKey);
    if (key === 'missing' || key === 'invalid') {
        return { Valid: false, Reason: key === 'missing' ? 'missing-public-key' : 'invalid-public-key' };
    }
    const timestampCheck = checkTimestamp(input.Timestamp, input.ToleranceSeconds, input.NowSeconds ?? Math.floor(Date.now() / 1000));
    if (timestampCheck) {
        return { Valid: false, Reason: timestampCheck };
    }
    const signature = decodeSignature(input.Signature);
    if (signature === 'missing' || signature === 'invalid') {
        return { Valid: false, Reason: signature === 'missing' ? 'missing-signature' : 'invalid-signature-encoding' };
    }
    const signedPayload = buildSignedPayload(String(input.Timestamp).trim(), input.RawBody, input.RawBodyBuffer);
    let matches = false;
    try {
        matches = verify(null, signedPayload, key, signature);
    } catch {
        matches = false;
    }
    return matches ? { Valid: true } : { Valid: false, Reason: 'signature-mismatch' };
}

/** `${timestamp}|${body}` as bytes; uses the raw body bytes when available so non-UTF-8 payloads verify exactly. */
function buildSignedPayload(timestamp: string, rawBody: string, rawBodyBuffer?: Uint8Array): Buffer {
    const body = rawBodyBuffer ? Buffer.from(rawBodyBuffer) : Buffer.from(rawBody ?? '', 'utf8');
    return Buffer.concat([Buffer.from(`${timestamp}|`, 'utf8'), body]);
}

/**
 * Replay-window check. Fails closed unless the tolerance is a finite, non-negative number and the clock is finite: a
 * `NaN`/`Infinity` on either side would otherwise make the `>` comparison false and accept any old delivery.
 */
function checkTimestamp(raw: string | null | undefined, toleranceSeconds: number, nowSeconds: number): TelnyxSignatureFailureReason | null {
    if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0 || !Number.isFinite(nowSeconds)) {
        return 'invalid-tolerance';
    }
    const value = (raw ?? '').trim();
    if (value.length === 0) {
        return 'missing-timestamp';
    }
    if (!/^\d+$/.test(value)) {
        return 'invalid-timestamp';
    }
    const timestamp = Number(value);
    if (!Number.isSafeInteger(timestamp)) {
        return 'invalid-timestamp';
    }
    return Math.abs(nowSeconds - timestamp) > toleranceSeconds ? 'stale-timestamp' : null;
}

function decodeSignature(raw: string | null | undefined): Buffer | 'missing' | 'invalid' {
    const value = (raw ?? '').trim();
    if (value.length === 0) {
        return 'missing';
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        return 'invalid';
    }
    const bytes = Buffer.from(value, 'base64');
    return bytes.length === ED25519_SIGNATURE_BYTES ? bytes : 'invalid';
}

/** Accepts the raw base64 key Telnyx shows, a base64 DER SPKI, or a PEM block. */
function parseTelnyxPublicKey(raw: string | null | undefined): KeyObject | 'missing' | 'invalid' {
    const value = (raw ?? '').trim();
    if (value.length === 0) {
        return 'missing';
    }
    try {
        if (value.includes('-----BEGIN')) {
            return requireEd25519(createPublicKey({ key: value, format: 'pem' }));
        }
        const bytes = Buffer.from(value, 'base64');
        if (bytes.length === ED25519_PUBLIC_KEY_BYTES) {
            return requireEd25519(createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, bytes]), format: 'der', type: 'spki' }));
        }
        return requireEd25519(createPublicKey({ key: bytes, format: 'der', type: 'spki' }));
    } catch {
        return 'invalid';
    }
}

function requireEd25519(key: KeyObject): KeyObject | 'invalid' {
    return key.asymmetricKeyType === 'ed25519' ? key : 'invalid';
}
